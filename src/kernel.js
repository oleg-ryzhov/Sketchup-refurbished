// kernel.js: the geometry engine.
// It knows nothing about the screen, the mouse or the page, so test/kernel.test.mjs can run it alone
// in Node. Everything else is built on top of it.
// Reading order: vector math, triangulation, the model and its undo journal, edges that split each
// other, faces found from edges, erasing, moving, sweeps (push/pull and follow me), copy and group.
// Names used throughout: d = a definition (Def), v = vertex, e = edge, f = face, i = instance (a
// placed group or component), n = plane normal, D = plane distance (dot(n, p) = D), L = one loop of
// vertices, m = a 4×4 matrix.
// ───────────────────────── math ─────────────────────────
// Everything internal is in millimetres. Points are plain [x,y,z] arrays.
const EPS = 1e-3;      // two points closer than this are the same point
const PTOL = 4e-3;     // distance from a plane that still counts as "on" it
// Vector helpers. They return new arrays and never change what they are given. mad = a + b·s
// ("multiply-add"), the workhorse for "go this far in that direction".
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const mad = (a, b, s) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const norm = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const neg = a => [-a[0], -a[1], -a[2]];
// a right-handed frame on a plane: u × w = n
const basis = n => {
  const u = Math.abs(n[2]) > 0.99999 ? [1, 0, 0] : norm(cross([0, 0, 1], n));
  return [u, cross(n, u)];
};
// 4×4 matrices, column-major, affine
const M4 = {
  // mul(a, b) applies b first, then a.
  id: () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  mul(a, b) {
    const r = new Array(16);
    for (let c = 0; c < 4; c++) for (let i = 0; i < 4; i++)
      r[c * 4 + i] = a[i] * b[c * 4] + a[4 + i] * b[c * 4 + 1] + a[8 + i] * b[c * 4 + 2] + a[12 + i] * b[c * 4 + 3];
    return r;
  },
  // pt moves a point; dir turns a direction (no translation).
  pt: (m, p) => [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]],
  dir: (m, p) => [m[0] * p[0] + m[4] * p[1] + m[8] * p[2], m[1] * p[0] + m[5] * p[1] + m[9] * p[2], m[2] * p[0] + m[6] * p[1] + m[10] * p[2]],
  // A negative determinant means the matrix mirrors, which flips the winding of faces.
  det: m => m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]),
  // Inverse of an affine matrix. The tiny fallback avoids dividing by zero for a flattened group.
  inv(m) {
    const d = M4.det(m) || 1e-30, a = m;
    const r = [(a[5] * a[10] - a[9] * a[6]) / d, (a[9] * a[2] - a[1] * a[10]) / d, (a[1] * a[6] - a[5] * a[2]) / d, 0,
      (a[8] * a[6] - a[4] * a[10]) / d, (a[0] * a[10] - a[8] * a[2]) / d, (a[4] * a[2] - a[0] * a[6]) / d, 0,
      (a[4] * a[9] - a[8] * a[5]) / d, (a[8] * a[1] - a[0] * a[9]) / d, (a[0] * a[5] - a[4] * a[1]) / d, 0, 0, 0, 0, 1];
    const t = M4.dir(r, [a[12], a[13], a[14]]);
    r[12] = -t[0]; r[13] = -t[1]; r[14] = -t[2];
    return r;
  },
  // normal under a (possibly non-uniform) transform
  nrm(m, n) {
    const i = M4.inv(m), s = M4.det(m) < 0 ? -1 : 1;
    return norm([s * (i[0] * n[0] + i[1] * n[1] + i[2] * n[2]), s * (i[4] * n[0] + i[5] * n[1] + i[6] * n[2]), s * (i[8] * n[0] + i[9] * n[1] + i[10] * n[2])]);
  },
  // Builders: translation, rotation by angle a about an axis through c, scaling by s about c.
  move: t => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, t[0], t[1], t[2], 1],
  rot(c, axis, a) {
    const [x, y, z] = norm(axis), s = Math.sin(a), k = Math.cos(a), t = 1 - k;
    const r = [t * x * x + k, t * x * y + s * z, t * x * z - s * y, 0, t * x * y - s * z, t * y * y + k, t * y * z + s * x, 0,
      t * x * z + s * y, t * y * z - s * x, t * z * z + k, 0, 0, 0, 0, 1];
    const q = M4.dir(r, c); r[12] = c[0] - q[0]; r[13] = c[1] - q[1]; r[14] = c[2] - q[2];
    return r;
  },
  scale: (c, s) => [s[0], 0, 0, 0, 0, s[1], 0, 0, 0, 0, s[2], 0, c[0] * (1 - s[0]), c[1] * (1 - s[1]), c[2] * (1 - s[2]), 1],
};
// Bounding boxes are [minX, minY, minZ, maxX, maxY, maxZ]. An empty box has min > max, which is how
// the rest of the code tests for "nothing there".
const mkBB = () => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
const bbAdd = (b, p) => { for (let i = 0; i < 3; i++) { if (p[i] < b[i]) b[i] = p[i]; if (p[i] > b[i + 3]) b[i + 3] = p[i]; } return b; };
const bbHit = (a, b, t = EPS) => a[0] <= b[3] + t && b[0] <= a[3] + t && a[1] <= b[4] + t && b[1] <= a[4] + t && a[2] <= b[5] + t && b[2] <= a[5] + t;

// 2-D helpers. area2 is signed: positive for a counter-clockwise loop.
const area2 = L => { let a = 0; for (let i = 0, j = L.length - 1; i < L.length; j = i++) a += L[j][0] * L[i][1] - L[i][0] * L[j][1]; return a / 2; };
// Even-odd test: count how many sides a ray from the point crosses.
const inLoop = (x, y, L) => {
  let c = false;
  for (let i = 0, j = L.length - 1; i < L.length; j = i++)
    if ((L[i][1] > y) !== (L[j][1] > y) && x < (L[j][0] - L[i][0]) * (y - L[i][1]) / (L[j][1] - L[i][1]) + L[i][0]) c = !c;
  return c;
};
// The same for an outline with holes: being inside a hole cancels being inside the outline.
const inLoops = (x, y, Ls) => { let c = false; for (const L of Ls) if (inLoop(x, y, L)) c = !c; return c; };

// Ear-clipping with hole bridging. loops[0] is the outline, the rest are holes.
// Returns index triples into the concatenated point list.
function triangulate(loops) {
  const P = [], tri = [], orient = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  // Outline counter-clockwise, holes clockwise, whatever way round they came in.
  const idx = loops.map((L, k) => {
    const o = P.length, r = L.map((p, i) => (P.push(p), o + i));
    return (area2(L) > 0) === (k === 0) ? r : r.reverse();
  });
  let poly = idx[0];
  if (poly.length === 3 && idx.length === 1) return poly.slice();
  // Each hole is joined to the outline by a zero-width bridge from its rightmost point, starting with
  // the hole furthest to the right, so that one simple polygon remains.
  const holes = idx.slice(1).map(h => {
    let m = 0; for (let i = 1; i < h.length; i++) if (P[h[i]][0] > P[h[m]][0]) m = i;
    return h.slice(m).concat(h.slice(0, m));
  }).sort((a, b) => P[b[0]][0] - P[a[0]][0]);
  for (const h of holes) {
    const M = P[h[0]], n = poly.length; let best = Infinity, at = -1;
    for (let i = 0; i < n; i++) {
      const a = P[poly[i]], b = P[poly[(i + 1) % n]];
      if (a[1] <= M[1] && b[1] >= M[1] && a[1] !== b[1]) {
        const x = a[0] + (M[1] - a[1]) / (b[1] - a[1]) * (b[0] - a[0]);
        if (x >= M[0] - 1e-9 && x < best) { best = x; at = a[0] > b[0] ? i : (i + 1) % n; }
      }
    }
    if (at < 0) continue;
    // anything reflex inside the triangle M–hit–P blocks the view: take the flattest one
    const I = [best, M[1]], Q = P[poly[at]]; let bt = Infinity, bd = Infinity;
    const [t0, t1] = Q[1] > M[1] ? [I, Q] : [Q, I];
    if (Math.abs(Q[1] - M[1]) > 1e-9) for (let i = 0; i < n; i++) {
      const p = P[poly[i]];
      if (p[0] < M[0] || (p[0] === Q[0] && p[1] === Q[1])) continue;
      if (orient(M, t0, p) >= 0 && orient(t0, t1, p) >= 0 && orient(t1, M, p) >= 0) {
        const a = P[poly[(i + n - 1) % n]], b = P[poly[(i + 1) % n]];
        if (orient(a, p, b) > 0 && p[0] !== M[0]) continue;
        const t = Math.abs(p[1] - M[1]) / (p[0] - M[0] || 1e-12), d = p[0] - M[0];
        if (t < bt - 1e-12 || (Math.abs(t - bt) <= 1e-12 && d < bd)) { bt = t; bd = d; at = i; }
      }
    }
    poly = [...poly.slice(0, at + 1), ...h, h[0], ...poly.slice(at)];
  }
  // Ear clipping on a linked list (nx = next, pv = previous). mode relaxes the rules when no clean ear
  // is left, which happens with collinear points and bridges: 0 strict, 1 accept flat ears, 2 accept
  // anything.
  const n = poly.length, nx = new Int32Array(n), pv = new Int32Array(n);
  for (let i = 0; i < n; i++) { nx[i] = (i + 1) % n; pv[i] = (i + n - 1) % n; }
  let left = n, i = 0, stall = 0, mode = 0;
  const same = (a, b) => a[0] === b[0] && a[1] === b[1];
  while (left > 3) {
    const a = P[poly[pv[i]]], b = P[poly[i]], c = P[poly[nx[i]]], ar = orient(a, b, c);
    const tiny = 1e-9 * (Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]) + Math.abs(c[0] - b[0]) + Math.abs(c[1] - b[1]));
    let ear = mode === 2 ? true : mode === 1 ? ar > -tiny : ar > tiny;
    if (ear && mode < 2) for (let k = nx[nx[i]]; k !== pv[i]; k = nx[k]) {
      const p = P[poly[k]];
      if (same(p, a) || same(p, b) || same(p, c)) continue;
      if (orient(a, b, p) >= 0 && orient(b, c, p) >= 0 && orient(c, a, p) >= 0 && (mode === 0 || ar > tiny)) { ear = false; break; }
    }
    if (ear) {
      if (ar > 0) tri.push(poly[pv[i]], poly[i], poly[nx[i]]);
      nx[pv[i]] = nx[i]; pv[nx[i]] = pv[i]; left--; stall = 0; mode = 0; i = nx[nx[i]];
    } else { i = nx[i]; if (++stall > left) { stall = 0; mode++; } }
  }
  if (left === 3) tri.push(poly[pv[i]], poly[i], poly[nx[i]]);
  return tri;
}

// ───────────────────────── model & journal ─────────────────────────
// Every change goes through rec(), which stores a reversible step. Undo, redo and the
// live drag previews are all just this journal played backwards or forwards.
let defSeq = 0;
// A definition is a container of geometry: the model itself, or the inside of a group or component.
// V vertices, E edges, F faces, I instances of other definitions, G guides, A annotations (dimensions,
// text, section planes). H is a spatial hash of the vertices for quick lookup, ver goes up with every
// change so that caches know when they are stale, comp is true for components.
class Def {
  constructor(name = '', comp = false) {
    this.id = ++defSeq; this.name = name; this.comp = comp;
    this.V = new Set(); this.E = new Set(); this.F = new Set();
    this.I = new Set(); this.G = new Set(); this.A = new Set();
    this.H = new Map(); this.ver = 1;
  }
  get empty() { return !this.E.size && !this.I.size; }
}
// J is the journal. cur = the step being recorded (null when none is open), done and undone = the undo
// and redo stacks, ver = changes on every edit, even live previews.
const J = { cur: null, done: [], undone: [], ver: 1, base: 1 }; // base changes only when a step is finished
// Spatial hash with 1 mm cells: vertices are filed under the cell they fall in.
const hkey = (x, y, z) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) | 0;
const hOf = p => hkey(Math.floor(p[0]), Math.floor(p[1]), Math.floor(p[2]));
const hAdd = (d, v) => { const k = hOf(v.p), l = d.H.get(k); l ? l.push(v) : d.H.set(k, [v]); };
const hDel = (d, v) => { const k = hOf(v.p), l = d.H.get(k); if (!l) return; const i = l.indexOf(v); if (i >= 0) l.splice(i, 1); if (!l.length) d.H.delete(k); };
// A face keeps its plane and triangles in f.c. Moving a vertex makes those stale.
const uncache = v => { for (const e of v.e) for (const f of e.f) f.c = null; };
const findEdge = (a, b) => { for (const e of a.e) if (e.a === b || e.b === b) return e; return null; };
// The edges that run round a set of vertex loops.
function edgesOf(loops) {
  const r = [];
  for (const L of loops) for (let i = 0, j = L.length - 1; i < L.length; j = i++) {
    const e = findEdge(L[j], L[i]);
    if (!e) throw new Error('face refers to a missing edge');
    r.push(e);
  }
  return r;
}
// Play one journal entry forwards (fw) or backwards. An entry is [kind, definition, object, …]:
// V, E, F: add (+1) or remove (-1) a vertex, edge or face     L: change the loops of a face
// P: move a vertex     S: set a property, [.., key, old, new]     X: add or remove in I, G or A
function apply(op, fw) {
  const [k, d, o] = op, on = (op[3] > 0) === fw;
  if (d) d.ver++; J.ver++;
  switch (k) {
    case 'V': on ? (d.V.add(o), hAdd(d, o)) : (d.V.delete(o), hDel(d, o)); break;
    case 'E':
      if (on) { d.E.add(o); o.a.e.add(o); o.b.e.add(o); } else { d.E.delete(o); o.a.e.delete(o); o.b.e.delete(o); }
      break;
    case 'F':
      if (on) { d.F.add(o); o.es = edgesOf(o.loops); for (const e of o.es) e.f.add(o); o.c = null; } else { d.F.delete(o); for (const e of o.es) e.f.delete(o); }
      break;
    case 'L':
      for (const e of o.es) e.f.delete(o);
      o.loops = fw ? op[4] : op[3]; o.es = edgesOf(o.loops); for (const e of o.es) e.f.add(o); o.c = null;
      break;
    case 'P': hDel(d, o); uncache(o); o.p = fw ? op[4] : op[3]; hAdd(d, o); break;
    case 'S': o[op[3]] = fw ? op[5] : op[4]; if (op[3] === 'loops') o.c = null; break;
    case 'X': on ? d[op[4]].add(o) : d[op[4]].delete(o); break;
  }
}
// rec applies a change and remembers it. begin opens a step, commit closes it as one undo step, abort
// cancels it, and rollback undoes the work so far but leaves the step open (used by live previews on
// each mouse move).
const rec = op => { apply(op, true); if (J.cur) J.cur.push(op); };
const begin = () => { if (J.cur) abort(); J.cur = []; };
const rollback = () => { const c = J.cur; for (let i = c.length - 1; i >= 0; i--) apply(c[i], false); c.length = 0; };
const abort = () => { if (J.cur) { rollback(); J.cur = null; } };
const commit = (name = '') => {
  const c = J.cur; J.cur = null;
  if (c && c.length) { c.label = name; J.done.push(c); J.undone.length = 0; if (J.done.length > 200) J.done.shift(); J.base++; return true; }
  return false;
};
const undo = () => { abort(); const c = J.done.pop(); if (!c) return false; for (let i = c.length - 1; i >= 0; i--) apply(c[i], false); J.undone.push(c); J.base++; return true; };
const redo = () => { abort(); const c = J.undone.pop(); if (!c) return false; for (const o of c) apply(o, true); J.done.push(c); J.base++; return true; };

// Recorded edits used by everything outside the kernel.
const setP = (d, o, key, v) => { if (o[key] !== v) rec(['S', d, o, key, o[key], v]); };
const addX = (d, set, o) => { rec(['X', d, o, 1, set]); return o; };
const delX = (d, set, o) => rec(['X', d, o, -1, set]);
const moveV = (d, v, p) => rec(['P', d, v, v.p, p]);
const setLoops = (d, f, L) => rec(['L', d, f, f.loops, L]);
const other = (e, v) => e.a === v ? e.b : e.a;

// The vertex at a point, if there is one. Looks in every hash cell the tolerance reaches.
function findV(d, p, not) {
  const x0 = Math.floor(p[0] - EPS), x1 = Math.floor(p[0] + EPS), y0 = Math.floor(p[1] - EPS), y1 = Math.floor(p[1] + EPS), z0 = Math.floor(p[2] - EPS), z1 = Math.floor(p[2] + EPS);
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
    const l = d.H.get(hkey(x, y, z));
    if (l) for (const v of l) if (v !== not && dist(v.p, p) < EPS) return v;
  }
  return null;
}
// addV reuses an existing vertex at that point, which is what makes separate lines join up.
const addV = (d, p) => { const v = findV(d, p); if (v) return v; const n = { k: 'v', p: p.slice(), e: new Set() }; rec(['V', d, n, 1]); return n; };
// Edge properties that survive when an edge is split: soft (not drawn), smooth (shaded as one
// surface), hid (hidden), curve (shared by all segments of one circle or arc), layer.
const EP = ['soft', 'smooth', 'hid', 'curve', 'layer'];
function addE(d, a, b, props) {
  const x = findEdge(a, b); if (x) return x;
  const e = { k: 'e', a, b, f: new Set(), soft: false, smooth: false, hid: false, curve: null, layer: 0 };
  if (props) for (const k of EP) if (props[k]) e[k] = props[k];
  rec(['E', d, e, 1]); return e;
}
// loops[0] is the outline and the rest are holes. t is a face to copy the paint from. mat and back are
// the materials of the front and the back; uv is a texture position.
function addF(d, loops, t) {
  const f = { k: 'f', loops, es: [], mat: t?.mat ?? 0, back: t?.back ?? 0, hid: t?.hid || false, layer: t?.layer || 0, uv: t?.uv || null, c: null };
  rec(['F', d, f, 1]); return f;
}
// Removing an edge removes the faces it bounds. A vertex goes only when nothing uses it.
const delF = (d, f) => { if (d.F.has(f)) rec(['F', d, f, -1]); };
const delE = (d, e) => { if (!d.E.has(e)) return; for (const f of [...e.f]) delF(d, f); rec(['E', d, e, -1]); };
const delV = (d, v) => { if (d.V.has(v) && !v.e.size) rec(['V', d, v, -1]); };

// Area-weighted normal of a loop (Newell's method). Stays reliable for slightly uneven outlines.
function newell(L) {
  let x = 0, y = 0, z = 0;
  const o = L[0].p;
  for (let i = 0, j = L.length - 1; i < L.length; j = i++) {
    const ax = L[j].p[0] - o[0], ay = L[j].p[1] - o[1], az = L[j].p[2] - o[2], bx = L[i].p[0] - o[0], by = L[i].p[1] - o[1], bz = L[i].p[2] - o[2];
    x += ay * bz - az * by; y += az * bx - ax * bz; z += ax * by - ay * bx;
  }
  return [x, y, z];
}
// Plane and size of a face, computed once and kept until it changes: n normal, d distance, a area of the outline, bb bounding box, t triangles (made on demand).
function plane(f) {
  if (f.c) return f.c;
  const nn = newell(f.loops[0]), n = norm(nn);
  let d = 0; for (const v of f.loops[0]) d += dot(n, v.p); d /= f.loops[0].length;
  const bb = mkBB(); for (const v of f.loops[0]) bbAdd(bb, v.p);
  return f.c = { n, d, a: len(nn) / 2, bb, t: null };
}
function tris(f) {
  const c = plane(f); if (c.t) return c.t;
  const [u, w] = basis(c.n), P = [];
  const L2 = f.loops.map(L => L.map(v => { P.push(v); return [dot(u, v.p), dot(w, v.p)]; }));
  return c.t = triangulate(L2).map(i => P[i]);
}
// Area under a transform: scaling by different amounts along the axes changes each direction differently.
const areaIn = (f, m) => { const [u, w] = basis(plane(f).n); return faceArea(f) * len(cross(M4.dir(m, u), M4.dir(m, w))); };
const faceArea = f => { let a = plane(f).a; for (let i = 1; i < f.loops.length; i++) a -= len(newell(f.loops[i])) / 2; return a; };
// True when the whole outline lies in the plane, facing either way.
const onPlane = (f, n, d) => { const c = plane(f); if (Math.abs(dot(c.n, n)) < 0.999) return false; for (const v of f.loops[0]) if (Math.abs(dot(n, v.p) - d) > PTOL) return false; return true; };
const coplanar = (f, g) => { const c = plane(f); return onPlane(g, c.n, c.d); };

// ───────────────────────── edges that split each other ─────────────────────────
const segBB = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2]), Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])];
function onSeg(p, a, b) { // strictly inside a–b
  const ab = sub(b, a), l2 = dot(ab, ab); if (l2 < EPS * EPS) return false;
  const t = dot(sub(p, a), ab) / l2; if (t <= 0 || t >= 1) return false;
  return dist(p, mad(a, ab, t)) < EPS && dist(p, a) >= EPS && dist(p, b) >= EPS;
}
function segSeg(p, q, a, b) { // closest approach of two segments' lines, or null when parallel
  const d1 = sub(q, p), d2 = sub(b, a), r = sub(p, a), A = dot(d1, d1), E = dot(d2, d2), F = dot(d2, r), B = dot(d1, d2), C = dot(d1, r), D = A * E - B * B;
  if (D < 1e-12 * A * E) return null;
  const s = (B * F - C * E) / D, t = (A * F - B * C) / D;
  return { s, t, p: mad(p, d1, s), q: mad(a, d2, t) };
}
// Replace edge e by two edges that meet at v, and thread v into the faces on both sides.
function splitEdge(d, e, v) {
  const e1 = addE(d, e.a, v, e), e2 = addE(d, v, e.b, e);
  for (const f of [...e.f]) setLoops(d, f, f.loops.map(L => {
    const r = [];
    for (let i = 0; i < L.length; i++) { const a = L[i], b = L[(i + 1) % L.length]; r.push(a); if ((a === e.a && b === e.b) || (a === e.b && b === e.a)) r.push(v); }
    return r;
  }));
  rec(['E', d, e, -1]);
  return [e1, e2];
}
// Edges whose own box comes near bb: a cheap first pass before exact tests.
const candidates = (d, bb) => { const r = []; for (const e of d.E) { const a = e.a.p, b = e.b.p; if (Math.min(a[0], b[0]) <= bb[3] + EPS && Math.max(a[0], b[0]) >= bb[0] - EPS && Math.min(a[1], b[1]) <= bb[4] + EPS && Math.max(a[1], b[1]) >= bb[1] - EPS && Math.min(a[2], b[2]) <= bb[5] + EPS && Math.max(a[2], b[2]) >= bb[2] - EPS) r.push(e); } return r; };
// The same edges sorted into slices along the longest side of bb. near(a, b) gives those in the slices
// that a–b reaches, so that a large move does not compare every edge with every other. more(list) adds
// the edges that splitting has made.
function edgeIndex(list, bb) {
  const ax = [0, 1, 2].reduce((m, i) => bb[i + 3] - bb[i] > bb[m + 3] - bb[m] ? i : m, 0), n = Math.max(1, Math.min(256, Math.ceil(Math.sqrt(list.length)))), o = bb[ax], w = (bb[ax + 3] - o) / n || 1;
  const S = Array.from({ length: n }, () => []), has = new Set(), at = x => Math.max(0, Math.min(n - 1, Math.floor((x - o) / w))), lo = (a, b) => at(Math.min(a[ax], b[ax]) - EPS), hi = (a, b) => at(Math.max(a[ax], b[ax]) + EPS);
  const more = l => { for (const e of l) if (!has.has(e)) { has.add(e); for (let i = lo(e.a.p, e.b.p), k = hi(e.a.p, e.b.p); i <= k; i++) S[i].push(e); } }; more(list);
  // An edge that lies in several slices is taken from the first one that both share.
  return { more, near(a, b) { const r = [], l = lo(a, b), h = hi(a, b); for (let i = l; i <= h; i++) for (const e of S[i]) if (i === Math.max(l, lo(e.a.p, e.b.p))) r.push(e); return r; } };
}
function pinVertex(d, v, cand, changed) { // a vertex landing on an edge splits it
  for (let i = 0; i < cand.length; i++) {
    const e = cand[i]; if (!d.E.has(e) || e.a === v || e.b === v) continue;
    if (onSeg(v.p, e.a.p, e.b.p)) { const s = splitEdge(d, e, v); cand[i] = s[0]; cand.push(s[1]); changed?.add(s[0]).add(s[1]); }
  }
}
function cutPoints(d, a, b, cand, changed) { // vertices along a–b, splitting whatever crosses it
  const p = a.p, q = b.p, bb = segBB(p, q), hit = new Set();
  for (let i = 0; i < cand.length; i++) {
    const e = cand[i], x = e.a.p, y = e.b.p;
    if (Math.min(x[0], y[0]) > bb[3] + EPS || Math.max(x[0], y[0]) < bb[0] - EPS || Math.min(x[1], y[1]) > bb[4] + EPS || Math.max(x[1], y[1]) < bb[1] - EPS || Math.min(x[2], y[2]) > bb[5] + EPS || Math.max(x[2], y[2]) < bb[2] - EPS) continue;
    if (!d.E.has(e) || (e.a === a && e.b === b) || (e.a === b && e.b === a)) continue;
    const h1 = e.a !== a && e.a !== b && onSeg(x, p, q), h2 = e.b !== a && e.b !== b && onSeg(y, p, q);
    if (h1) hit.add(e.a); if (h2) hit.add(e.b);
    if (h1 || h2 || e.a === a || e.a === b || e.b === a || e.b === b) continue;
    const c = segSeg(p, q, x, y);
    if (c && c.s > 0 && c.s < 1 && c.t > 0 && c.t < 1 && dist(c.p, c.q) < EPS && dist(c.q, x) >= EPS && dist(c.q, y) >= EPS && dist(c.p, p) >= EPS && dist(c.p, q) >= EPS) {
      const v = addV(d, c.q), s = splitEdge(d, e, v); cand[i] = s[0]; cand.push(s[1]); hit.add(v); changed?.add(s[0]).add(s[1]);
    }
  }
  const dir = sub(q, p);
  return [...hit].sort((m, n) => dot(sub(m.p, p), dir) - dot(sub(n.p, p), dir));
}
// segs: [{p,q,soft,smooth,curve}] → every edge that now covers them
function addEdges(d, segs) {
  const bb = mkBB(); for (const s of segs) { bbAdd(bb, s.p); bbAdd(bb, s.q); }
  const cand = candidates(d, bb), touched = new Set(), fresh = new Set(), per = [];
  for (const s of segs) {
    const a = addV(d, s.p), b = addV(d, s.q), mine = []; per.push(mine);
    if (a === b) { continue; }
    if (!a.e.size) pinVertex(d, a, cand); if (!b.e.size) pinVertex(d, b, cand);
    let prev = a;
    for (const v of [...cutPoints(d, a, b, cand), b]) {
      if (v === prev) continue;
      const was = findEdge(prev, v), e = was || addE(d, prev, v, s);
      if (!was) { cand.push(e); fresh.add(e); }
      touched.add(e); mine.push(e); prev = v;
    }
  }
  return { touched, fresh, per };
}
// all planes in which one of these edges could bound a face
// Any two edges that meet at an angle span a plane, so looking at the neighbors of the changed edges
// gives every plane worth rebuilding. Straight runs are followed to their next corner. put()
// normalizes the sign and rounds, so each plane is listed once.
function planesOf(edges) {
  const out = new Map();
  const put = (n, p) => {
    const s = n[2] < -1e-9 || (Math.abs(n[2]) <= 1e-9 && (n[1] < -1e-9 || (Math.abs(n[1]) <= 1e-9 && n[0] < 0))) ? -1 : 1;
    n = mul(n, s); const d = dot(n, p), k = Math.round(n[0] * 2000) + ',' + Math.round(n[1] * 2000) + ',' + Math.round(n[2] * 2000) + ',' + Math.round(d * 20);
    if (!out.has(k)) out.set(k, { n, d });
  };
  for (const e of edges) for (let v of [e.a, e.b]) {
    let from = e, guard = 0;
    const dir = norm(sub(v.p, other(e, v).p));
    walk: while (guard++ < 500) {
      let on = null;
      for (const g of v.e) if (g !== from) {
        const dg = norm(sub(other(g, v).p, v.p)), c = cross(dir, dg), l = len(c);
        if (l > 1e-5) put(mul(c, 1 / l), v.p); else if (dot(dir, dg) > 0) on = g;
      }
      if (!on) break walk;
      v = other(on, v); from = on;
    }
  }
  return [...out.values()];
}

// ───────────────────────── faces from edges ─────────────────────────
// Rebuild every face lying in one plane from the edges in it. A region stays a face when
// an old face covered it; new regions appear where a just-drawn edge closes a loop, and
// swept polygons (push/pull, follow me) flip whatever they cover.
//   o.touched  edges that may close new faces      o.extra  covers not in the model any more
//   o.xor      polygons {pts:[loops], n, mat…}     o.view   direction the camera looks
function replan(d, n, D, o = {}) {
  // 1. Collect the edges lying in this plane as pairs of half-edges, one for each direction. h.t is
  //   the twin that runs the other way.
  const [u, w] = basis(n), nodes = new Map(), H = [];
  const node = v => { let x = nodes.get(v); if (!x) nodes.set(v, x = { v, x: dot(u, v.p), y: dot(w, v.p), out: [], num: -1, low: 0, comp: -1 }); return x; };
  for (const e of d.E) {
    const p = e.a.p, q = e.b.p;
    if (Math.abs(n[0] * p[0] + n[1] * p[1] + n[2] * p[2] - D) > PTOL || Math.abs(n[0] * q[0] + n[1] * q[1] + n[2] * q[2] - D) > PTOL) continue;
    const a = node(e.a), b = node(e.b), h = { a, b, e, t: null, dead: false, seen: false, i: 0 }, t = { a: b, b: a, e, t: h, dead: false, seen: false, i: 0 };
    h.t = t; H.push(h, t); a.out.push(h); b.out.push(t);
  }
  // 2. Edges that dangle or merely connect two loops never bound a face: find these "bridges" with
  //   Tarjan's algorithm (an explicit stack instead of recursion) and drop them.
  let num = 0;
  for (const r of nodes.values()) {
    if (r.num >= 0) continue;
    const st = [[r, null, 0]]; r.num = r.low = num++;
    while (st.length) {
      const top = st[st.length - 1], [x, via] = top;
      if (top[2] < x.out.length) {
        const h = x.out[top[2]++]; if (h === via) continue;
        if (h.b.num < 0) { h.b.num = h.b.low = num++; st.push([h.b, h.t, 0]); } else x.low = Math.min(x.low, h.b.num);
      } else {
        st.pop();
        if (via) { const p = via.b; p.low = Math.min(p.low, x.low); if (x.low > p.num) via.dead = via.t.dead = true; }
      }
    }
  }
  // 3. Sort the edges round each vertex by angle and label the connected pieces.
  let comp = 0;
  for (const x of nodes.values()) {
    x.out = x.out.filter(h => !h.dead); for (const h of x.out) h.ang = Math.atan2(h.b.y - x.y, h.b.x - x.x);
    x.out.sort((p, q) => p.ang - q.ang); x.out.forEach((h, i) => { h.i = i; });
  }
  for (const r of nodes.values()) if (r.comp < 0 && r.out.length) { const st = [r]; r.comp = comp; while (st.length) for (const h of st.pop().out) if (h.b.comp < 0) { h.b.comp = comp; st.push(h.b); } comp++; }
  // 4. Walk the half-edges. A walk that touches itself at a vertex is cut into simple loops.
  //   Turning as sharply as possible at each vertex traces the smallest regions. Counter-clockwise
  //   loops are regions; clockwise ones are the outer rims of islands, so possible holes.
  const pos = [], holes = [];
  for (const s of H) {
    if (s.dead || s.seen) continue;
    const walk = []; let h = s;
    do { h.seen = true; walk.push(h); const o2 = h.b.out; h = o2[(h.t.i + o2.length - 1) % o2.length]; } while (h !== s);
    const st = [], at = new Map(), simple = [];
    for (const g of walk) {
      if (at.has(g.a)) { const k = at.get(g.a), cut = st.splice(k); for (const c of cut) at.delete(c.a); simple.push(cut); }
      at.set(g.a, st.length); st.push(g);
    }
    if (st.length) simple.push(st);
    let own = null; const mine = [];
    for (const c of simple) {
      if (c.length < 3) continue;
      const pts = c.map(g => [g.a.x, g.a.y]), a = area2(pts), r = { hs: c, pts, a, comp: c[0].a.comp, holes: [] };
      if (a > 1e-7) { own = r; pos.push(r); } else if (a < -1e-7) mine.push(r);
    }
    for (const m of mine) own ? own.holes.push(m) : holes.push(m);
  }
  for (const r of pos) { r.bb = [Infinity, Infinity, -Infinity, -Infinity]; for (const p of r.pts) { r.bb[0] = Math.min(r.bb[0], p[0]); r.bb[1] = Math.min(r.bb[1], p[1]); r.bb[2] = Math.max(r.bb[2], p[0]); r.bb[3] = Math.max(r.bb[3], p[1]); } }
  for (const h of holes) {
    // 5. Give this island to the smallest region that contains it.
    let best = null; const [x, y] = h.pts[0];
    for (const r of pos) if (r.comp !== h.comp && r.a > -h.a && (!best || r.a < best.a) && x > r.bb[0] && x < r.bb[2] && y > r.bb[1] && y < r.bb[3] && inLoop(x, y, r.pts)) best = r;
    best?.holes.push(h);
  }
  const to2 = L => L.map(p => [dot(u, p), dot(w, p)]);
  // 6. cov lists what covered this plane before: existing faces plus any extra outlines handed in.
  const cov = [];
  for (const f of d.F) if (onPlane(f, n, D)) cov.push({ f, live: true, n: plane(f).n, L: f.loops.map(L => to2(L.map(v => v.p))) });
  for (const c of o.extra || []) cov.push({ f: c.f, t: c.t, live: false, n: c.n, L: c.pts.map(to2) });
  if (!cov.length && !o.touched && !o.xor) return [];
  const xor = (o.xor || []).map(x => ({ x, L: x.pts.map(to2) }));
  // 7. Decide for each region whether it should be a face. A point in its biggest triangle is tested
  //   against the old covers.
  const keep = new Set(), want = [], made = [];
  for (const r of pos) {
    const es = r.hs.map(h => h.e); for (const h of r.holes) for (const g of h.hs) es.push(g.e);
    let same = null; for (const f of es[0].f) if (f.es.length === es.length && !keep.has(f) && es.every(e => e.f.has(f)) && onPlane(f, n, D)) { same = f; break; }
    if (same && !xor.length) { keep.add(same); continue; }
    let c = null, x = null, flips = 0;
    if (cov.length || xor.length) {
      const Ls = [r.pts, ...r.holes.map(h => h.pts)], P = Ls.flat(), T = triangulate(Ls); let ba = -1, sx = 0, sy = 0;
      for (let i = 0; i < T.length; i += 3) {
        const a = P[T[i]], b = P[T[i + 1]], q = P[T[i + 2]], ar = Math.abs((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]));
        if (ar > ba) { ba = ar; sx = (a[0] + b[0] + q[0]) / 3; sy = (a[1] + b[1] + q[1]) / 3; }
      }
      c = cov.find(k => inLoops(sx, sy, k.L));
      for (const k of xor) if (inLoops(sx, sy, k.L)) { flips++; x = k.x; }
    }
    const yes = c ? flips % 2 === 0 : flips % 2 === 1 || (o.touched && r.hs.some(h => o.touched.has(h.e)));
    if (!yes) continue;
    if (same && c && c.f === same) { keep.add(same); continue; }
    want.push({ r, c, x });
  }
  // 8. Build the faces: reuse the old face object where possible, so that its paint and the selection
  //   survive, then delete old faces that no longer match a region.
  const used = new Set();
  for (const { r, c, x } of want) {
    let loops = [r.hs.map(h => h.a.v), ...r.holes.map(h => h.hs.map(g => g.a.v))];
    let up = c ? c.n : x?.n;
    if (!up) { // match a neighbour if there is one, otherwise face the viewer
      for (const h of r.hs) if (h.e.f.size === 1) {
        const [g] = h.e.f; let same = false;
        for (const L of g.loops) for (let i = 0; i < L.length; i++) if (L[i] === h.a.v && L[(i + 1) % L.length] === h.b.v) same = true;
        up = same ? neg(n) : n; break;
      }
      if (!up) up = o.view && dot(o.view, n) > 1e-6 ? neg(n) : n;
    }
    if (dot(up, n) < 0) loops = loops.map(L => L.slice().reverse());
    if (c?.f && !used.has(c.f) && !keep.has(c.f)) {
      used.add(c.f);
      if (c.live) setLoops(d, c.f, loops); else { rec(['S', d, c.f, 'loops', c.f.loops, loops]); rec(['F', d, c.f, 1]); }
      if (!c.live) made.push(c.f);
    } else { const f = addF(d, loops, c ? c.f || c.t : x || o); made.push(f); }
  }
  for (const c of cov) if (c.live && !keep.has(c.f) && !used.has(c.f)) delF(d, c.f);
  return made;
}
// draw edges into the model, forming and splitting faces as needed
// This is the main entry point for every drawing tool.
function drawSegs(d, segs, o = {}) {
  const r = addEdges(d, segs), made = [];
  for (const p of planesOf(r.touched)) made.push(...replan(d, p.n, p.d, { touched: r.touched, ...o }));
  return { ...r, made: made.filter(f => d.F.has(f)) };
}

// ───────────────────────── erasing & healing ─────────────────────────
function dissolve(d, v) { // drop a vertex that merely sits in the middle of a straight edge
  if (!d.V.has(v)) return;
  if (!v.e.size) return delV(d, v);
  if (v.e.size !== 2) return;
  const [e, g] = v.e, a = other(e, v), b = other(g, v);
  if (a === b || e.curve || g.curve || e.soft !== g.soft || e.hid !== g.hid || e.layer !== g.layer || findEdge(a, b) || !onSeg(v.p, a.p, b.p)) return;
  addE(d, a, b, e);
  for (const f of new Set([...e.f, ...g.f])) setLoops(d, f, f.loops.map(L => L.filter(x => x !== v)));
  rec(['E', d, e, -1]); rec(['E', d, g, -1]); delV(d, v);
}
// Erase edges the way the program should feel: two flat faces that shared the edge become one, while a
// face that loses part of its outline disappears.
function eraseEdges(d, list) {
  const S = new Set(list.filter(e => d.E.has(e))), live = new Set(), vs = new Set();
  for (const e of S) { vs.add(e.a).add(e.b); for (const f of e.f) live.add(f); }
  const all = [...live];
  for (let again = true; again;) {
    again = false;
    for (const f of live) {
      const outer = new Set(edgesOf([f.loops[0]]));
      for (const e of f.es) if (S.has(e) && outer.has(e) && ![...e.f].some(g => g !== f && live.has(g) && coplanar(f, g))) { live.delete(f); again = true; break; }
    }
  }
  // Surviving faces are remembered as plain outlines, deleted, and rebuilt without the edges.
  const planes = [];
  for (const f of all) if (live.has(f)) {
    const c = plane(f), pts = f.loops.filter((L, i) => !i || !edgesOf([L]).some(e => S.has(e))).map(L => L.map(v => v.p));
    let p = planes.find(q => Math.abs(dot(q.n, c.n)) > 0.999 && onPlane(f, q.n, q.d));
    if (!p) planes.push(p = { n: c.n, d: c.d, extra: [] });
    p.extra.push({ f, n: c.n, pts });
  }
  for (const f of all) delF(d, f);
  for (const e of S) rec(['E', d, e, -1]);
  for (const v of vs) delV(d, v);
  for (const p of planes) replan(d, p.n, p.d, { extra: p.extra });
  for (const v of vs) dissolve(d, v);
}
// after a sweep: drop edges that no longer bound anything, merge across flat ones
function tidy(d, edges, vs) {
  const gone = [], flat = [];
  for (const e of edges) if (d.E.has(e)) {
    if (!e.f.size) gone.push(e);
    else if (e.f.size === 2) { const [f, g] = e.f; if (coplanar(f, g)) flat.push(e); }
  }
  const ends = new Set(vs); for (const e of [...gone, ...flat]) ends.add(e.a).add(e.b);
  if (gone.length) for (const e of gone) rec(['E', d, e, -1]);
  if (flat.length) eraseEdges(d, flat);
  for (const v of ends) dissolve(d, v);
}

// ───────────────────────── moving vertices, with auto-fold ─────────────────────────
// Vertex v has landed on w: hand all its edges and faces over to w.
function mergeV(d, v, w) {
  const fs = new Set(); for (const e of v.e) for (const f of e.f) fs.add(f);
  for (const e of [...v.e]) { const x = other(e, v); if (x !== w) addE(d, w, x, e); }
  for (const f of fs) {
    const loops = [];
    for (const L0 of f.loops) {
      let L = L0.map(x => x === v ? w : x);
      for (let ch = true; ch && L.length > 2;) { // squeeze out repeats and there-and-back spikes
        ch = false;
        for (let i = 0; i < L.length && L.length > 2; i++) {
          const n = L.length;
          if (L[i] === L[(i + 1) % n]) { L = L.filter((_, k) => k !== i); ch = true; break; }
          if (L[i] === L[(i + 2) % n]) { const k1 = (i + 1) % n, k2 = (i + 2) % n; L = L.filter((_, k) => k !== k1 && k !== k2); ch = true; break; }
        }
      }
      if (L.length > 2) loops.push(L); else if (L0 === f.loops[0]) { loops.length = 0; break; }
    }
    if (loops.length) setLoops(d, f, loops); else delF(d, f);
  }
  for (const e of [...v.e]) delE(d, e);
  delV(d, v);
}
// A face that is no longer flat is folded: moved corners are cut off as triangles, and whatever is
// still not flat after that is triangulated. L2 is its shape before the move. Creases that turn out
// to be flat are erased again.
function foldFace(d, f, moved, L2) {
  const t = { mat: f.mat, back: f.back, hid: f.hid, layer: f.layer, uv: f.uv }, parts = [];
  const P = f.loops.flat(), Q = L2.flat(), ix = new Map(P.map((v, i) => [v, i])), OR = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const flat = L => { const n = newell(L); if (len(n) < 1e-6) return false; const m = norm(n), q = dot(m, L[0].p); return L.every(v => Math.abs(dot(m, v.p) - q) < PTOL); };
  let L = f.loops[0].slice();
  if (f.loops.length === 1) for (let go = true; go && L.length > 3 && !flat(L);) {
    go = false;
    for (let i = 0; i < L.length; i++) if (moved.has(L[i])) {
      const a = L[(i + L.length - 1) % L.length], b = L[i], c = L[(i + 1) % L.length], A = Q[ix.get(a)], B = Q[ix.get(b)], C = Q[ix.get(c)];
      if (OR(A, B, C) <= 1e-9 || L.some(v => { if (v === a || v === b || v === c) return false; const p = Q[ix.get(v)]; return OR(A, B, p) >= 0 && OR(B, C, p) >= 0 && OR(C, A, p) >= 0; })) continue;
      parts.push([a, b, c]); L.splice(i, 1); go = true; break;
    }
  }
  if (f.loops.length === 1 && (L.length === 3 || flat(L))) parts.push(L);
  else {
    const loops = f.loops.length === 1 ? [L] : f.loops, R = loops.flat(), T = triangulate(loops.map(l => l.map(v => Q[ix.get(v)])));
    for (let i = 0; i < T.length; i += 3) parts.push([R[T[i]], R[T[i + 1]], R[T[i + 2]]]);
  }
  const had = new Set(f.es), creases = new Set(); delF(d, f);
  for (const p of parts) {
    for (let i = 0; i < p.length; i++) { const e = addE(d, p[i], p[(i + 1) % p.length]); if (!had.has(e)) creases.add(e); }
    if (len(newell(p)) > 1e-6) addF(d, [p], t);
  }
  const fl = [...creases].filter(e => e.f.size === 2 && coplanar(...e.f));
  if (fl.length) eraseEdges(d, fl);
}
// to: Map(vertex → new position). final=false skips the (slower) re-merge, for live drags.
function moveVerts(d, to, final = true) {
  const fs = new Set(), es = new Set(), old = new Map();
  for (const v of to.keys()) for (const e of v.e) { es.add(e); for (const f of e.f) fs.add(f); }
  for (const f of fs) if (f.es.some(e => !to.has(e.a) || !to.has(e.b))) { const [u, w] = basis(plane(f).n); old.set(f, f.loops.map(L => L.map(v => [dot(u, v.p), dot(w, v.p)]))); }
  for (const [v, p] of to) moveV(d, v, p);
  for (const [f, L2] of old) { const c = plane(f); if (c.a < 1e-6 || f.loops.some(L => L.some(v => Math.abs(dot(c.n, v.p) - c.d) > PTOL))) foldFace(d, f, to, L2); }
  if (!final) return;
  // The final pass: merge vertices that meet, split edges that now touch or cross, drop collapsed
  // faces and rebuild the planes involved.
  const changed = new Set(), bb = mkBB();
  for (const v of [...to.keys()]) if (d.V.has(v)) { bbAdd(bb, v.p); const w = findV(d, v.p, v); if (w) { mergeV(d, v, w); for (const e of w.e) changed.add(e); } }
  const mine = new Set(); for (const v of to.keys()) if (d.V.has(v)) for (const e of v.e) mine.add(e);
  for (const e of mine) { bbAdd(bb, e.a.p); bbAdd(bb, e.b.p); }
  const cand = candidates(d, bb);
  if (cand.some(e => !mine.has(e))) {
    const ix = edgeIndex(cand, bb);
    for (const v of to.keys()) if (d.V.has(v)) { const l = ix.near(v.p, v.p); pinVertex(d, v, l, changed); ix.more(l); }
    for (let e of [...mine]) if (d.E.has(e)) {
      const l = ix.near(e.a.p, e.b.p), cuts = cutPoints(d, e.a, e.b, l, changed); ix.more(l);
      for (const v of cuts) { if (!d.E.has(e)) break; const b = e.b, s = splitEdge(d, e, v); changed.add(s[0]).add(s[1]); ix.more(s); e = findEdge(v, b); }
    }
  }
  // A moved face may now lie in one plane with a face that stayed, and join it. For faces that moved as
  // a whole each plane is rebuilt once, however many there are; stretched ones are looked at one by one.
  const still = [...d.F].filter(g => !fs.has(g)), near = still.filter(g => bbHit(plane(g).bb, bb)), done = new Map();
  for (const f of [...fs]) if (d.F.has(f)) {
    const c = plane(f); if (c.a < 1e-6) { delF(d, f); continue; }
    if (old.has(f)) { if (still.some(g => d.F.has(g) && onPlane(g, c.n, c.d))) replan(d, c.n, c.d); continue; }
    const s = c.n.find(x => Math.abs(x) > 1e-3) < 0 ? -1 : 1, k = [...c.n.map(x => Math.round(x * s * 2000) || 0), Math.round(c.d * s * 2)].join(), l = done.get(k) || done.set(k, []).get(k);
    let q = l.find(q => onPlane(f, q.n, q.d)); if (!q) l.push(q = { n: c.n, d: c.d, ok: false, R: near.filter(g => d.F.has(g) && onPlane(g, c.n, c.d)) });
    if (!q.ok && q.R.some(g => d.F.has(g) && bbHit(plane(g).bb, c.bb))) { q.ok = true; replan(d, c.n, c.d); }
  }
  if (changed.size) for (const p of planesOf([...changed].filter(e => d.E.has(e)))) replan(d, p.n, p.d);
}

// ───────────────────────── sweeps ─────────────────────────
// Lay swept polygons into the model. Polygons in the same plane are handled together, and each flips
// what it covers: solid becomes open and open becomes solid. That is how pushing a shape through a
// wall cuts a hole.
function applyPolys(d, polys, segs) {
  const r = addEdges(d, segs), groups = [];
  for (const p of polys) {
    let g = groups.find(q => Math.abs(dot(q.n, p.n)) > 0.99999 && p.pts[0].every(x => Math.abs(dot(q.n, x) - q.d) < PTOL));
    if (!g) groups.push(g = { n: p.n, d: dot(p.n, p.pts[0][0]), xor: [] });
    g.xor.push(p);
  }
  for (const g of groups) replan(d, g.n, g.d, { xor: g.xor });
  return r;
}
// True when the corner sits in the middle of a curve, so its riser should be soft.
const loopCurve = (L, i) => { const a = findEdge(L[(i + L.length - 1) % L.length], L[i]), b = findEdge(L[i], L[(i + 1) % L.length]); return a.curve && a.curve === b.curve; };
// Curve data under a transform. The map keeps all segments of one curve sharing one object.
const moveCurve = (c, m, map) => { if (!c) return null; let n = map.get(c); if (!n) map.set(c, n = { c: c.c && M4.pt(m, c.c), r: c.r }); return n; };
// how far a face can be pushed in before it meets the opposite side
function pushLimit(d, f) {
  const c = plane(f), [u, w] = basis(c.n); let best = Infinity;
  if (!f.es.some(e => e.f.size > 1)) return best;
  const L = f.loops.map(l => l.map(v => [dot(u, v.p), dot(w, v.p)])), T = tris(f), s2 = [];
  for (let i = 0; i < T.length; i += 3) { const p = mul(add(add(T[i].p, T[i + 1].p), T[i + 2].p), 1 / 3); s2.push([dot(u, p), dot(w, p)]); }
  for (const g of d.F) if (g !== f) {
    const q = plane(g); if (dot(q.n, c.n) > -0.9999) continue;
    const depth = c.d + q.d; if (depth < EPS || depth >= best) continue;
    const G = g.loops.map(l => l.map(v => [dot(u, v.p), dot(w, v.p)]));
    if (s2.some(p => inLoops(p[0], p[1], G)) || G[0].some(p => inLoops(p[0], p[1], L))) best = depth;
  }
  return best;
}
// Push or pull face f by h along its normal. keepBase leaves the starting face behind (the Ctrl or
// Option variant). Returns the moved face, or null when nothing is left of it.
function pushPull(d, f, h, keepBase = false) {
  if (Math.abs(h) < EPS) return f;
  const n = plane(f).n, mv = mul(n, h), F = new Set([f]), adj = f.es.some(e => e.f.size > 1), base = keepBase || !adj;
  const vs = new Set(f.loops.flat());
  if (!base) { // plain stretch: every wall already runs along the normal
    let ok = true, room = Infinity;
    for (const v of vs) for (const e of v.e) {
      if (!F.has([...e.f].find(x => x === f))) { const g = sub(other(e, v).p, v.p); if (len(cross(norm(g), n)) > 1e-6) ok = false; else if (dot(g, mv) > 0) room = Math.min(room, len(g)); }
      for (const g of e.f) if (g !== f && Math.abs(dot(plane(g).n, n)) > 1e-6) ok = false;
    }
    if (ok) for (const v of vs) if (![...v.e].some(e => !e.f.has(f))) { ok = false; break; } // needs a wall edge at each corner
    if (ok && Math.abs(h) < room - EPS) { moveVerts(d, new Map([...vs].map(v => [v, add(v.p, mv)]))); return d.F.has(f) ? f : null; }
  }
  // The general case: build side walls (risers), the far outline (rims) and the end face, then lay
  // them into the model.
  const polys = [], segs = [], risers = [], rims = [], top = [], m = M4.move(mv), cm = new Map(), t = { mat: f.mat, back: f.back, layer: f.layer, uv: f.uv };
  const flip = !base && h < 0 ? -1 : 1;
  for (const L of f.loops) {
    const up = L.map(v => add(v.p, mv)); top.push(up);
    L.forEach((v, i) => {
      const j = (i + 1) % L.length, s = loopCurve(L, i), e = findEdge(v, L[j]);
      risers.push({ p: v.p, q: up[i], soft: s, smooth: s, layer: f.layer });
      rims.push({ p: up[i], q: up[j], soft: e.soft, smooth: e.smooth, curve: moveCurve(e.curve, m, cm), layer: e.layer });
      polys.push({ pts: [[v.p, L[j].p, up[j], up[i]]], n: mul(norm(cross(sub(L[j].p, v.p), n)), flip), ...t });
    });
  }
  segs.push(...risers, ...rims);
  polys.push({ pts: top, n: base && h < 0 ? neg(n) : n, ...t });
  // A lone flat face keeps its base and turns it over so that the solid's outside faces out.
  const orig = f.es.slice(), ends = [...vs], op = [...vs].map(v => v.p);
  if (!base) delF(d, f); else if (!adj && h > 0) setLoops(d, f, f.loops.map(L => L.slice().reverse()));
  const r = applyPolys(d, polys, segs), k = risers.length, cand = new Set(orig);
  for (let i = 0; i < k; i++) for (const e of r.per[i]) cand.add(e);
  for (let i = k; i < segs.length; i++) for (const e of r.per[i]) if (d.E.has(e) && !e.f.size) cand.add(e);
  if (!keepBase) tidy(d, cand, ends);
  else tidy(d, [...cand].filter(e => !e.f.size), ends);
  const N = norm(mv), D = dot(N, top[0][0]);
  for (const v of op.map(p => findV(d, add(p, mv)))) if (v) for (const e of v.e) for (const g of e.f) if (onPlane(g, N, D)) return g;
  return null;
}
// order loose edges into one run of points; closed when it returns to the start
function chain(edges) {
  const S = new Set(edges), deg = new Map();
  for (const e of S) for (const v of [e.a, e.b]) deg.set(v, (deg.get(v) || 0) + 1);
  if ([...deg.values()].some(x => x > 2)) return null;
  let v = [...deg].find(([, n]) => n === 1)?.[0]; const closed = !v; v ||= edges[0].a;
  const vs = [v], es = [];
  while (S.size) { const e = [...v.e].find(x => S.has(x)); if (!e) return null; S.delete(e); es.push(e); v = other(e, v); vs.push(v); }
  if (closed) vs.pop();
  return { vs, es, closed };
}
// Sweep face f along a run of edges. Returns null, or a message for the person when it cannot.
function followMe(d, f, edges) {
  edges = edges.filter(e => !f.es.includes(e)); if (!edges.length) return 'Pick a path that is not part of the profile.';
  const c = chain(edges); if (!c) return 'The path must be one continuous run of edges.';
  let P = c.vs.map(v => v.p), E = c.es, nf = plane(f).n, N = P.length;
  const cen = mul(f.loops[0].reduce((s, v) => add(s, v.p), [0, 0, 0]), 1 / f.loops[0].length);
  const adj = f.es.some(e => e.f.size > 1);
  if (c.closed) { // start on the segment that runs most squarely through the profile
    let best = -Infinity, at = 0;
    for (let i = 0; i < N; i++) {
      const a = P[i], b = P[(i + 1) % N], D = norm(sub(b, a)), t = Math.max(0, Math.min(1, dot(sub(cen, a), sub(b, a)) / dot(sub(b, a), sub(b, a))));
      const s = Math.abs(dot(D, nf)) * 4 - dist(cen, mad(a, sub(b, a), t)) / (1 + dist(a, b));
      if (s > best) { best = s; at = i; }
    }
    P = [...P.slice(at), ...P.slice(0, at)]; E = [...E.slice(at), ...E.slice(0, at)];
  } else if (dist(cen, P[0]) > dist(cen, P[N - 1])) { P.reverse(); E = E.slice().reverse(); }
  // At each corner of the path the profile is projected onto the plane that halves the angle, which
  // gives clean mitres. secs holds the profile at every stop.
  const S = c.closed ? N : N - 1, dir = i => norm(sub(P[(i + 1) % N], P[i])), D = Array.from({ length: S }, (_, i) => dir(i));
  if (Math.abs(dot(D[0], nf)) < 0.02) return 'The profile must cross the path, not lie along it.';
  const proj = (p, dr, n, o) => { const k = dot(n, dr); return Math.abs(k) < 1e-9 ? p : mad(p, dr, dot(n, sub(o, p)) / k); };
  const joint = i => { const a = D[(i - 1 + S) % S], b = D[i % S]; return { n: norm(add(a, b)), o: P[i % N], a: Math.acos(Math.max(-1, Math.min(1, dot(a, b)))), cv: E[(i - 1 + S) % S].curve && E[(i - 1 + S) % S].curve === E[i % S].curve }; };
  const loops = f.loops.map(L => L.map(v => v.p)), secs = [], J2 = []; let cur = loops;
  if (c.closed) for (let i = 1; i <= S; i++) { const j = joint(i); cur = cur.map(L => L.map(p => proj(p, D[i - 1], j.n, j.o))); secs.push(cur); J2.push(j); }
  else {
    const pf = plane(f), touch = Math.abs(dot(pf.n, P[0]) - pf.d) < PTOL;
    if (!touch) cur = cur.map(L => L.map(p => proj(p, D[0], D[0], P[0])));
    secs.push(cur); J2.push({ a: 9 });
    for (let i = 1; i <= S; i++) { const j = i < S ? joint(i) : { n: D[S - 1], o: P[S], a: 9 }; cur = cur.map(L => L.map(p => proj(p, D[i - 1], j.n, j.o))); secs.push(cur); J2.push(j); }
  }
  // Join neighboring stops with side faces.
  const t = { mat: f.mat, back: f.back, layer: f.layer }, fw = dot(D[0], nf) > 0 ? 1 : -1, segs = [], polys = [];
  const flags = f.loops.map(L => L.map((v, i) => ({ s: !!loopCurve(L, i), c: !!findEdge(v, L[(i + 1) % L.length]).curve })));
  const K = secs.length, cvs = secs.map(() => new Map());
  secs.forEach((sec, k) => sec.forEach((L, l) => L.forEach((p, i) => {
    const q = L[(i + 1) % L.length], soft = J2[k].cv && J2[k].a < 0.7;
    segs.push({ p, q, soft, smooth: soft });
    if (k + 1 < K || c.closed) {
      const M = secs[(k + 1) % K][l], a = M[i], b = M[(i + 1) % L.length], s = flags[l][i].s;
      segs.push({ p, q: a, soft: s, smooth: s });
      const pts = [p, q, b, a].filter((x, z, A) => dist(x, A[(z + 1) % 4]) >= EPS);
      if (pts.length < 3) return;
      const nn = newell(pts.map(p => ({ p }))); if (len(nn) < 1e-6) return;
      const N1 = mul(norm(nn), fw), D1 = dot(N1, pts[0]);
      if (pts.length === 4 && Math.abs(dot(N1, pts[2]) - D1) + Math.abs(dot(N1, pts[1]) - D1) + Math.abs(dot(N1, pts[3]) - D1) > PTOL) { // twisted: use two triangles
        segs.push({ p: pts[0], q: pts[2], soft: true, smooth: true });
        for (const T of [[pts[0], pts[1], pts[2]], [pts[0], pts[2], pts[3]]]) polys.push({ pts: [T], n: mul(norm(newell(T.map(p => ({ p })))), fw), ...t });
      } else polys.push({ pts: [pts], n: N1, ...t });
    }
  })));
  // Cap both ends of an open path, then clean up.
  const orig = f.es.slice(), ends = f.loops.flat(); delF(d, f);
  if (!c.closed) {
    const cap = (s, n) => { const q = norm(newell(s[0].map(p => ({ p })))); return { pts: s, n: dot(q, n) < 0 ? neg(q) : q, ...t }; };
    if (!adj) polys.push(cap(secs[0], neg(D[0])));
    polys.push(cap(secs[K - 1], D[S - 1]));
  }
  const r = applyPolys(d, polys, segs), own = new Set(orig);
  // On a round path the profile itself may lie on one of the softened joints: soften its lines too, or
  // they would stay behind as a seam.
  segs.forEach((s, i) => { if (s.soft) for (const e of r.per[i]) if (own.has(e) && d.E.has(e)) { setP(d, e, 'soft', true); setP(d, e, 'smooth', true); } });
  tidy(d, new Set([...orig, ...r.touched]), ends);
  return null;
}
// Offset an outline by dst in its plane. Each side is moved sideways and neighboring sides are
// intersected again. Returns { pts, src }, where src says which original side each new one came from,
// or null when nothing is left.
function offsetLoop(pts, n, dst, closed = true) { // pts CCW about n; positive grows
  const [u, w] = basis(n), o = pts[0]; let ls = [];
  const N = pts.length, Q = pts.map(p => [dot(u, sub(p, o)), dot(w, sub(p, o))]);
  for (let i = 0; i < (closed ? N : N - 1); i++) { const a = Q[i], b = Q[(i + 1) % N], l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l < EPS) continue; const dx = (b[0] - a[0]) / l, dy = (b[1] - a[1]) / l; ls.push({ i, x: a[0] + dy * dst, y: a[1] - dx * dst, dx, dy, bx: b[0] + dy * dst, by: b[1] - dx * dst }); }
  const back = p => add(o, add(mul(u, p[0]), mul(w, p[1])));
  for (;;) {
    const m = ls.length; if (m < (closed ? 3 : 1)) return null;
    const hit = (a, b) => { const k = a.dx * b.dy - a.dy * b.dx; if (Math.abs(k) < 1e-9) return [b.x, b.y]; const t = ((b.x - a.x) * b.dy - (b.y - a.y) * b.dx) / k; return [a.x + a.dx * t, a.y + a.dy * t]; };
    const R = [];
    for (let i = 0; i < (closed ? m : m + 1); i++) R.push(!closed && i === 0 ? [ls[0].x, ls[0].y] : !closed && i === m ? [ls[m - 1].bx, ls[m - 1].by] : hit(ls[(i + m - 1) % m], ls[i % m]));
    let bad = -1, worst = -1e-9; // an edge that turned round has been swallowed: drop it and retry
    for (let i = 0; i < m; i++) { const a = R[i], b = R[(i + 1) % R.length], k = (b[0] - a[0]) * ls[i].dx + (b[1] - a[1]) * ls[i].dy; if (k < worst) { worst = k; bad = i; } }
    if (bad < 0) return { pts: R.map(back), src: ls.map(l => l.i) };
    ls.splice(bad, 1);
  }
}
// lines where faces of A pass through faces of B
function crossSegs(A, B) {
  const segs = [];
  // Where a line in the plane of f enters and leaves the face, as sorted distances.
  const spans = (f, p, dir) => {
    const [u, w] = basis(plane(f).n), o = [dot(u, p), dot(w, p)], d2 = [dot(u, dir), dot(w, dir)], ts = [];
    for (const L of f.loops) for (let i = 0, j = L.length - 1; i < L.length; j = i++) {
      const a = [dot(u, L[j].p) - o[0], dot(w, L[j].p) - o[1]], b = [dot(u, L[i].p) - o[0], dot(w, L[i].p) - o[1]];
      let sa = a[0] * d2[1] - a[1] * d2[0], sb = b[0] * d2[1] - b[1] * d2[0]; if (Math.abs(sa) < 1e-7) sa = 0; if (Math.abs(sb) < 1e-7) sb = 0;
      if ((sa >= 0) === (sb >= 0)) continue;
      const t = sa / (sa - sb), q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; ts.push(q[0] * d2[0] + q[1] * d2[1]);
    }
    ts.sort((a, b) => a - b); return ts;
  };
  for (const f of A) for (const g of B) {
    if (f === g) continue;
    const a = plane(f), b = plane(g); if (!bbHit(a.bb, b.bb)) continue;
    let dir = cross(a.n, b.n); const l = len(dir); if (l < 1e-6) continue; dir = mul(dir, 1 / l);
    const k = dot(a.n, b.n), D = 1 - k * k, p = add(mul(a.n, (a.d - b.d * k) / D), mul(b.n, (b.d - a.d * k) / D));
    const s = spans(f, p, dir), t = spans(g, p, dir);
    for (let i = 0; i + 1 < s.length; i += 2) for (let j = 0; j + 1 < t.length; j += 2) {
      const lo = Math.max(s[i], t[j]), hi = Math.min(s[i + 1], t[j + 1]);
      if (hi - lo > EPS) segs.push({ p: mad(p, dir, lo), q: mad(p, dir, hi) });
    }
  }
  return segs;
}

// ───────────────────────── copy, group, explode ─────────────────────────
function closure(ents) { // selection → full sets of what it needs
  const E = new Set(), F = new Set(), I = [], G = [], A = [], V = new Set();
  for (const x of ents) { if (x.k === 'e') E.add(x); else if (x.k === 'f') { F.add(x); for (const e of x.es) E.add(e); } else if (x.k === 'i') I.push(x); else if (x.k === 'g') G.push(x); else if (x.k === 'a') A.push(x); }
  for (const e of E) V.add(e.a).add(e.b);
  return { V, E, F, I, G, A };
}
// A self-contained copy of entities with numbers instead of object links. Used for copy, paste,
// groups, explode and cloning.
function snapshot(ents) {
  const c = closure(ents), ix = new Map([...c.V].map((v, i) => [v, i]));
  return {
    v: [...c.V].map(v => v.p), e: [...c.E].map(e => ({ a: ix.get(e.a), b: ix.get(e.b), soft: e.soft, smooth: e.smooth, hid: e.hid, curve: e.curve, layer: e.layer })),
    f: [...c.F].map(f => ({ l: f.loops.map(L => L.map(v => ix.get(v))), mat: f.mat, back: f.back, hid: f.hid, layer: f.layer, uv: f.uv })),
    i: c.I.map(i => ({ ...i, lock: false })), g: c.G.map(g => ({ ...g })), a: c.A.map(a => ({ ...a, sid: undefined })), // a copied section plane is a new one
  };
}
// Guides and annotations under a transform.
const xfG = (g, m) => ({ ...g, p: M4.pt(m, g.p), dir: g.dir && norm(M4.dir(m, g.dir)), n: g.n && M4.nrm(m, g.n) });
const xfA = (a, m) => ({ ...a, p: M4.pt(m, a.p), q: a.q && M4.pt(m, a.q), o: a.o && M4.dir(m, a.o), n: a.n && M4.nrm(m, a.n) });
// put a snapshot into d under transform m; merges with whatever it touches
// When nothing is near, the copy goes in as it is (quick). Otherwise its edges are drawn in and its
// faces are rebuilt, so that it joins what it touches.
function paste(d, s, m = M4.id()) {
  const P = s.v.map(p => M4.pt(m, p)), cm = new Map(), out = [], flip = M4.det(m) < 0, bb = mkBB(); P.forEach(p => bbAdd(bb, p));
  if (P.length && !candidates(d, bb).length) {
    const V = P.map(p => addV(d, p));
    for (const e of s.e) if (V[e.a] !== V[e.b]) out.push(addE(d, V[e.a], V[e.b], { ...e, curve: moveCurve(e.curve, m, cm) }));
    for (const f of s.f) { const L = f.l.map(l => l.map(i => V[i])); if (flip) L.forEach(l => l.reverse()); try { out.push(addF(d, L, f)); } catch { /* collapsed by scaling */ } }
  } else if (P.length) {
    const r = addEdges(d, s.e.map(e => ({ ...e, p: P[e.a], q: P[e.b], curve: moveCurve(e.curve, m, cm) }))), planes = [];
    out.push(...r.touched);
    for (const f of s.f) {
      const pts = f.l.map(l => l.map(i => P[i])), nn = newell(pts[0].map(p => ({ p }))); if (len(nn) < 1e-6) continue;
      const n = mul(norm(nn), flip ? -1 : 1), D = dot(n, pts[0][0]);
      let g = planes.find(q => Math.abs(dot(q.n, n)) > 0.99999 && pts[0].every(x => Math.abs(dot(q.n, x) - q.d) < PTOL));
      if (!g) planes.push(g = { n, d: D, extra: [] });
      g.extra.push({ t: f, n, pts });
    }
    for (const g of planes) replan(d, g.n, g.d, { extra: g.extra });
    for (const p of planesOf(r.touched)) replan(d, p.n, p.d);
    for (const f of d.F) if (f.es.every(e => r.touched.has(e))) out.push(f);
  }
  for (const i of s.i) out.push(addX(d, 'I', { ...i, m: M4.mul(m, i.m) }));
  for (const g of s.g) out.push(addX(d, 'G', xfG(g, m)));
  for (const a of s.a) out.push(addX(d, 'A', xfA(a, m)));
  return out.filter(x => d.E.has(x) || d.F.has(x) || d.I.has(x) || d.G.has(x) || d.A.has(x));
}
// Delete a mixed selection. Locked groups are left alone.
function eraseEnts(d, ents) {
  const E = [], c = { i: 'I', g: 'G', a: 'A' };
  for (const x of ents) if (x.k === 'f') delF(d, x); else if (x.k === 'e') E.push(x); else if (c[x.k] && !x.lock && d[c[x.k]].has(x)) delX(d, c[x.k], x);
  if (E.length) eraseEdges(d, E);
}
// lift entities out of d (edges still used by other faces stay behind)
function removeEnts(d, ents) {
  const c = closure(ents);
  for (const f of c.F) delF(d, f);
  for (const e of c.E) if (d.E.has(e) && !e.f.size) rec(['E', d, e, -1]);
  for (const v of c.V) delV(d, v);
  for (const i of c.I) delX(d, 'I', i); for (const g of c.G) delX(d, 'G', g); for (const a of c.A) delX(d, 'A', a);
}
// An instance places a definition with a matrix. Many instances can share one definition.
const mkInst = (def, m = M4.id(), o = {}) => ({ k: 'i', def, m, name: '', mat: 0, layer: 0, hid: false, ...o });
// Move entities into a new definition whose origin is the corner of their bounding box.
function makeInstance(d, ents, name, comp) {
  const s = snapshot(ents), bb = mkBB(), D = new Def(name, comp);
  s.v.forEach(p => bbAdd(bb, p)); s.i.forEach(i => { const b = xfBB(defBB(i.def), i.m); if (b[0] <= b[3]) { bbAdd(bb, b.slice(0, 3)); bbAdd(bb, b.slice(3)); } });
  const o = bb[0] <= bb[3] ? bb.slice(0, 3) : [0, 0, 0];
  removeEnts(d, ents); paste(D, s, M4.move(neg(o)));
  return addX(d, 'I', mkInst(D, M4.move(o), { name: comp ? '' : name }));
}
const everything = d => [...d.E, ...d.F, ...d.I, ...d.G, ...d.A];
// Put a group's contents back into its parent. Unpainted faces and unpainted groups inside
// take the group's own material.
function explode(d, inst) {
  const s = snapshot(everything(inst.def));
  if (inst.mat) for (const x of [...s.f, ...s.i]) x.mat ||= inst.mat;
  delX(d, 'I', inst); return paste(d, s, inst.m);
}
// Not recorded in the journal: the new definition is not part of the model yet.
const cloneDef = D => { const n = new Def(D.name, D.comp), hold = J.cur; J.cur = null; paste(n, snapshot(everything(D))); n.face = D.face; n.dyn = D.dyn; J.cur = hold; return n; };
// Bounding box of a definition with everything nested in it. Cached until the model changes.
function defBB(d) {
  if (d.bbv === J.ver) return d.bb;
  const b = mkBB(); for (const v of d.V) bbAdd(b, v.p);
  for (const i of d.I) { const c = xfBB(defBB(i.def), i.m); if (c[0] <= c[3]) { bbAdd(b, c.slice(0, 3)); bbAdd(b, c.slice(3)); } }
  d.bbv = J.ver; return d.bb = b;
}
// Box around a transformed box.
function xfBB(b, m) {
  const r = mkBB(); if (b[0] > b[3]) return r;
  for (let i = 0; i < 8; i++) bbAdd(r, M4.pt(m, [b[i & 1 ? 3 : 0], b[i & 2 ? 4 : 1], b[i & 4 ? 5 : 2]]));
  return r;
}
// Sum of signed tetrahedra. Needs every edge to have exactly two faces.
function volume(d, m = M4.id()) { // null when it is not a closed solid
  let v = 0; if (!d.F.size || d.I.size) return null;
  for (const e of d.E) if (e.f.size !== 2) return null;
  for (const f of d.F) { const T = tris(f); for (let i = 0; i < T.length; i += 3) v += dot(T[i].p, cross(T[i + 1].p, T[i + 2].p)); }
  return Math.abs(v / 6 * M4.det(m));
}
// consistency check used by the tests
// Lists broken links, bent or empty faces and duplicate vertices.
function audit(d) {
  const bad = [];
  for (const e of d.E) { if (!d.V.has(e.a) || !d.V.has(e.b)) bad.push('edge without vertex'); if (e.a === e.b) bad.push('zero edge'); for (const f of e.f) if (!d.F.has(f)) bad.push('stale face link'); }
  for (const f of d.F) { for (const e of f.es) if (!d.E.has(e) || !e.f.has(f)) bad.push('face without edge'); const c = plane(f); for (const L of f.loops) for (const v of L) if (Math.abs(dot(c.n, v.p) - c.d) > PTOL * 2) bad.push('bent face'); if (c.a < 1e-6) bad.push('empty face'); }
  for (const v of d.V) { if (!v.e.size) bad.push('loose vertex'); if (findV(d, v.p, v)) bad.push('double vertex'); }
  return bad;
}
