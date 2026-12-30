// sandbox.js: the terrain tools.
// Most of them work on a "tin" (triangulated irregular network): { P: points, T: triangles [{ v: [a,
// b, c], mat, back }], soft: set of edge keys }. tinOf reads one from a group, tinDef builds a group
// from one.
// ───────────────────────── sandbox: terrain made of triangles ─────────────────────────
// A terrain is an ordinary group whose faces are all triangles. Tools that reshape its mesh
// build a fresh definition and swap it in, which keeps every step a single undo.
// One number for an edge between two point numbers, the same in either direction.
const ekey = (a, b) => (a < b ? a * 1e7 + b : b * 1e7 + a), upAx = [0, 0, 1];
function tinOf(d) { // → points, triangles and which edges are softened
  const P = [], ix = new Map(), T3 = [], soft = new Set(), hard = new Set(), id = v => { let i = ix.get(v); if (i === undefined) { ix.set(v, i = P.length); P.push(v.p); } return i; };
  for (const e of d.E) if (e.f.size) { const k = ekey(id(e.a), id(e.b)); e.soft ? soft.add(k) : hard.add(k); }
  for (const f of d.F) { const t = tris(f); for (let i = 0; i < t.length; i += 3) { const v = [id(t[i]), id(t[i + 1]), id(t[i + 2])]; T3.push({ v, mat: f.mat, back: f.back }); for (let j = 0; j < 3; j++) { const k = ekey(v[j], v[(j + 1) % 3]); if (!hard.has(k)) soft.add(k); } } }
  return { P, T: T3, soft };
}
// from is the definition being replaced: whatever is in it besides the surface moves over.
function tinDef(name, { P, T: T3, soft }, from) {
  const D = new Def(name, !!from?.comp), hold = J.cur; J.cur = null;
  try {
    const V = P.map(p => addV(D, p)); for (const t of T3) { const [a, b, c] = t.v.map(i => V[i]); if (a === b || b === c || a === c || len(cross(sub(b.p, a.p), sub(c.p, a.p))) < 1e-3) continue; for (let j = 0; j < 3; j++) { const s = soft === true || soft.has(ekey(t.v[j], t.v[(j + 1) % 3])); addE(D, V[t.v[j]], V[t.v[(j + 1) % 3]], { soft: s, smooth: s }); } addF(D, [[a, b, c]], t); }
    for (const v of [...D.V]) delV(D, v);
    if (from) { for (const e of from.E) if (!e.f.size) addE(D, addV(D, e.a.p), addV(D, e.b.p), e); for (const k of ['I', 'G', 'A']) for (const x of from[k]) D[k].add(x); }
  } finally { J.cur = hold; } return D;
}
// Joins scattered points into well-shaped triangles: no point lies inside the circle round any
// triangle. Sweeping from left to right means finished triangles need no more testing.
function delaunay(P) { // plan view, sweeping by x; returns counter-clockwise index triples
  const n = P.length; if (n < 3) return []; const bb = mkBB(); P.forEach(p => bbAdd(bb, p)); const m = Math.max(bb[3] - bb[0], bb[4] - bb[1]) || 1, cx = (bb[0] + bb[3]) / 2, cy = (bb[1] + bb[4]) / 2;
  // a hair of jitter keeps regular grids from being ambiguous
  const Q = P.map((p, i) => [(p[0] - cx) / m + Math.sin(i * 12.9898) * 1e-7, (p[1] - cy) / m + Math.sin(i * 78.233) * 1e-7]); Q.push([-30, -20], [0, 30], [30, -20]);
  const circ = (a, b, c) => { const [ax, ay] = Q[a], bx = Q[b][0] - ax, by = Q[b][1] - ay, dx = Q[c][0] - ax, dy = Q[c][1] - ay, D = 2 * (bx * dy - by * dx); if (Math.abs(D) < 1e-18) return null; const B = bx * bx + by * by, C = dx * dx + dy * dy, ux = (dy * B - by * C) / D, uy = (bx * C - dx * B) / D; return { a, b, c, x: ax + ux, y: ay + uy, r: ux * ux + uy * uy }; };
  let open = [circ(n, n + 1, n + 2)]; const done = [], ord = P.map((_, i) => i).sort((i, j) => Q[i][0] - Q[j][0]);
  for (const i of ord) {
    const [x, y] = Q[i], ed = new Map(), keep = [], put = (a, b) => { const k = ekey(a, b); ed.has(k) ? ed.set(k, null) : ed.set(k, [a, b]); };
    for (const t of open) { const dx = x - t.x; if (dx > 0 && dx * dx > t.r) { done.push(t); continue; } if (dx * dx + (y - t.y) ** 2 <= t.r) { put(t.a, t.b); put(t.b, t.c); put(t.c, t.a); } else keep.push(t); }
    open = keep; for (const e of ed.values()) if (e) { const t = circ(e[0], e[1], i); if (t) open.push(t); }
  }
  return [...done, ...open].filter(t => t.a < n && t.b < n && t.c < n).map(t => { const a = P[t.a], b = P[t.b], c = P[t.c], s = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]); return Math.abs(s) < 1e-3 ? null : s > 0 ? [t.a, t.b, t.c] : [t.a, t.c, t.b]; }).filter(Boolean);
}
function heightAt(tin, x, y) { // top surface above a point in plan
  let best = null; for (const { v } of tin.T) { const a = tin.P[v[0]], b = tin.P[v[1]], c = tin.P[v[2]]; if (x < Math.min(a[0], b[0], c[0]) - EPS || x > Math.max(a[0], b[0], c[0]) + EPS || y < Math.min(a[1], b[1], c[1]) - EPS || y > Math.max(a[1], b[1], c[1]) + EPS) continue; const D = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]); if (Math.abs(D) < 1e-9) continue; const s = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / D, t = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / D, r = 1 - s - t; if (s < -1e-6 || t < -1e-6 || r < -1e-6) continue; const z = s * a[2] + t * b[2] + r * c[2]; if (best === null || z > best) best = z; }
  return best;
}
// Outline of a set of points in plan, as if a rubber band were put round them.
const hull = P => { const S = [...P].sort((a, b) => a[0] - b[0] || a[1] - b[1]), half = L => { const h = []; for (const p of L) { while (h.length > 1) { const a = h.at(-2), b = h.at(-1); if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) <= 1e-6) h.pop(); else break; } h.push(p); } h.pop(); return h; }; return [...half(S), ...half(S.reverse())]; };
// Adds points along a line so that no gap is longer than g.
const dense = (L, g, close = true) => { const r = []; L.forEach((a, i) => { r.push(a); if (!close && i === L.length - 1) return; const b = L[(i + 1) % L.length], n = Math.ceil(dist(a, b) / g); for (let k = 1; k < n; k++) r.push(lerp(a, b, k / n)); }); return r; };
// the terrain under the cursor: a group (or component) that is not itself made of groups
function terrainAt(e) { const r = rayAt(e.x, e.y), h = raycast(r.o, r.d); if (!h) return null; if (!h.child || !h.child.def.F.has(h.f)) return { loose: true }; if (h.child.lock) return { loose: true, lock: true }; const m = M4.mul(ctxM(), h.child.m); return { i: h.child, p: h.p, m, inv: M4.inv(m), hit: h }; }
// Give a terrain a new mesh, in every copy when it is a component.
const setTin = (i, D) => { const old = i.def, c = ctxD(); if (!old.comp) return setP(c, i, 'def', D); for (const d of new Set([M.root, ...usedDefs().keys()])) for (const x of d.I) if (x.def === old) setP(d, x, 'def', D); };
// The definition to edit in place, inside an open step: a plain group that has copies gets its own first.
const ownDef = i => { if (isShared(i)) setP(ctxD(), i, 'def', cloneDef(i.def)); return i.def; };
const needTerrain = t => t?.loose && toast(t.lock ? LOCKED : 'Terrain tools work on a group. Select the surface and choose Edit > Make group first.');
const triOnly = d => { for (const f of d.F) if (f.loops.length > 1 || f.loops[0].length > 3) return false; return true; };
function worldSegs(ents) { // every edge of a selection, groups included, in world space
  const out = [], C = ctxM(), go = (d, m) => { for (const e of d.E) out.push([M4.pt(m, e.a.p), M4.pt(m, e.b.p)]); for (const i of d.I) go(i.def, M4.mul(m, i.m)); }, c = closure(ents);
  for (const e of c.E) out.push([M4.pt(C, e.a.p), M4.pt(C, e.b.p)]); for (const i of c.I) go(i.def, M4.mul(C, i.m)); return out;
}
// placeTin adds a new terrain to the model; swapTin replaces the mesh of an existing one.
function placeTin(label, tin) { let i; attempt(label, d => { i = addX(d, 'I', mkInst(tinDef('Terrain', tin), M4.inv(ctxM()), { name: 'Terrain' })); }); if (i) { select([i]); setTool('select'); } return i; }
const swapTin = (label, t, tin) => attempt(label, d => { setTin(t.i, tinDef(t.i.def.name, tin, t.i.def)); });

// Terrain from selected contour lines: take points along them, one height for each spot, and join
// them.
function fromContours() {
  const S = worldSegs([...M.sel]); if (S.length < 2) return toast('Select the contour lines first, then choose From contours.');
  const L = S.map(([a, b]) => dist(a, b)).sort((a, b) => a - b), bb = mkBB(); S.forEach(s => s.forEach(p => bbAdd(bb, p))); const g = Math.max(L[L.length >> 1] * 1.5, dist(bb.slice(0, 3), bb.slice(3)) / 60), seen_ = new Map();
  for (const [a, b] of S) for (const p of [...dense([a, b], g, false)]) { const k = Math.round(p[0] * 10) + ',' + Math.round(p[1] * 10), q = seen_.get(k); if (!q || p[2] > q[2]) seen_.set(k, p); }
  const P = [...seen_.values()]; if (P.length > 20000) return toast('That is too many points. Select fewer contours.'); const t = delaunay(P); if (!t.length) return toast('Those lines do not cover any ground.');
  if (placeTin('From contours', { P, T: t.map(v => ({ v })), soft: true })) toast(`Terrain with ${t.length} triangles`);
}
// From scratch: g is the grid spacing, a the first corner, u and L the first side, W the depth with
// its sign.
T.scratch = {
  name: 'From scratch', label: 'Grid spacing', g: 500, hint() { return !this.a ? 'Click a corner of the new terrain. Type a grid spacing first if you like.' : !this.b ? 'Click the end of the first side, or type its length.' : 'Click to set the depth, or type it.'; },
  on() { this.a = this.b = this.u = null; setVcb('Grid spacing', fmt(this.g)); }, cancel() { this.on(); }, from() { return this.b ? null : this.a; },
  move(e) {
    if (!this.a) { this.q = infer(e.x, e.y); return; } const g = this.g, F = { from: this.a, plane: { p: this.a, n: upAx }, offFace: true }; this.q = infer(e.x, e.y, F); const v = sub(this.q.p, this.a); v[2] = 0;
    if (!this.b) { const l = Math.max(1, Math.round(len(v) / g)) * g; this.u = len(v) > EPS ? norm(v) : [1, 0, 0]; this.L = l; setVcb('Length', fmt(l)); } else { const w = cross(upAx, this.u), h = dot(v, w); this.W = (Math.sign(h) || 1) * Math.max(1, Math.round(Math.abs(h) / g)) * g; setVcb('Depth', fmt(Math.abs(this.W))); }
  },
  click() { if (!this.a) this.a = this.q.p; else if (!this.b) { this.b = mad(this.a, this.u, this.L); this.W = this.g; } else this.put(); setHint(hintOf()); },
  put() {
    const { a, u, L, W, g } = this, nx = Math.round(L / g), ny = Math.round(Math.abs(W) / g); if (nx * ny > 10000) return toast('That is over 10,000 squares. Use a wider grid spacing.'); const w = mul(cross(upAx, u), Math.sign(W)), P = [], t = [], soft = new Set(), id = (i, j) => j * (nx + 1) + i;
    for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) P.push(mad(mad(a, u, i * g), w, j * g)); const f = W < 0;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const A = id(i, j), B = id(i + 1, j), C = id(i + 1, j + 1), D = id(i, j + 1); soft.add(ekey(A, C)); t.push({ v: f ? [A, C, B] : [A, B, C] }, { v: f ? [A, D, C] : [A, C, D] }); }
    this.a = this.b = this.u = null; if (placeTin('From scratch', { P, T: t, soft })) { setTool('smoove'); toast('Now pull hills up out of the grid with Smoove'); }
  },
  enter(s) { const l = parseLen(s); if (!(l > 0)) return false; if (!this.a) { this.g = l; setVcb('Grid spacing', fmt(l)); return true; } if (!this.b) { this.L = Math.max(1, Math.round(l / this.g)) * this.g; this.b = mad(this.a, this.u, this.L); this.W = this.g; setHint(hintOf()); return true; } this.W = Math.sign(this.W) * Math.max(1, Math.round(l / this.g)) * this.g; this.put(); return true; },
  draw() { mark(this.q); if (!this.a || !this.u) return; const { a, u, L, g } = this, w = cross(upAx, u); if (!this.b) { line2(a, mad(a, u, L), '#222', 1.5); for (let i = 0; i <= L / g && i < 200; i++) line2(mad(mad(a, u, i * g), w, -g * .15), mad(mad(a, u, i * g), w, g * .15), '#666', 1); } else { const W = this.W, n = Math.round(L / g), m = Math.round(Math.abs(W) / g); for (let i = 0; i <= n; i += Math.ceil(n / 60)) line2(mad(a, u, i * g), mad(mad(a, u, i * g), w, W), '#777', 1); for (let j = 0; j <= m; j += Math.ceil(m / 60)) { const p = mad(a, w, j * Math.sign(W) * g); line2(p, mad(p, u, L), '#777', 1); } } },
};
// The circle of influence, drawn lying on the ground.
const ringOn = (tin, m, c, r, col) => { let prev = null; const inv = M4.inv(m); for (let i = 0; i <= 48; i++) { const p = [c[0] + Math.cos(i * Math.PI / 24) * r, c[1] + Math.sin(i * Math.PI / 24) * r, c[2]], l = M4.pt(inv, p), z = tin && heightAt(tin, l[0], l[1]), q = z == null ? null : M4.pt(m, [l[0], l[1], z]); if (prev && q) line2(prev, q, col, 1.6); prev = q; } };
// Smoove: r is the radius. W lists the vertices inside it with a weight from 1 in the middle to 0 at
// the rim, along a cosine curve. That is what makes the hill smooth.
T.smoove = {
  name: 'Smoove', label: 'Radius', cursor: 'crosshair', r: 1500, hint() { return this.c ? 'Move up or down and click, or type a height. The edge of the circle stays put.' : 'Click a terrain to pull up a smooth hill or press a hollow. Type a radius first.'; },
  on() { this.c = this.t = null; setVcb('Radius', fmt(this.r)); }, off() { this.drop(); this.c = null; }, cancel() { this.drop(); this.on(); redraw(); },
  // Take back the triangles made for a hill that was never finished.
  drop() { abort(); if (this.merged && J.done.at(-1) === this.merged) { undo(); J.undone.pop(); cleanState(); changed(); } this.merged = null; }, tin(d) { if (this.td !== d || this.tv !== d.ver) { this.td = d; this.tv = d.ver; this.tn = tinOf(d); } return this.tn; },
  move(e) {
    if (!this.c) { const t = terrainAt(e); this.t = t?.i ? t : null; this.lo = t; return; }
    const p = lineRay(this.c, upAx, rayAt(e.x, e.y)); if (!p) return; this.apply(niceLen(p[2] - this.c[2], pxAt(p)));
  },
  apply(h) { this.h = h; setVcb('Offset', fmt(h)); if (J.cur) rollback(); preview(() => this.lift(h)); reover(); },
  lift(h) { const { D, m, inv, W } = this; for (const [v, k] of W) moveV(D, v, M4.pt(inv, add(M4.pt(m, v.p), [0, 0, h * k]))); },
  click(e) {
    if (this.c) return this.put(this.h || 0); if (!this.t) return needTerrain(this.lo); const t = this.t; this.merged = null;
    if (!triOnly(t.i.def)) { if (swapTin('Triangulate', t, tinOf(t.i.def))) this.merged = J.done.at(-1); } else if (isShared(t.i) && attempt('Separate group', () => { ownDef(t.i); })) this.merged = J.done.at(-1);
    const D = this.D = t.i.def; this.m = t.m; this.inv = t.inv; let b = Infinity, c = t.p; for (const v of D.V) { const p = M4.pt(t.m, v.p), l = dist(p, t.p); if (l < b) { b = l; c = p; } } this.W = [];
    for (const v of D.V) { const p = M4.pt(t.m, v.p), l = Math.hypot(p[0] - c[0], p[1] - c[1]) / this.r; if (l < 1) this.W.push([v, (Math.cos(Math.PI * l) + 1) / 2]); } this.c = c; this.h = 0; setHint(hintOf()); reover();
  },
  put(h) { abort(); const c = this.c; this.c = null; if (Math.abs(h) > EPS && attempt('Smoove', () => { this.lift(h); })) { if (this.merged) mergeSteps(2, 'Smoove'); this.merged = null; this.last = { c, h }; } else this.drop(); this.t = null; setVcb('Radius', fmt(this.r)); setHint(hintOf()); reover(); },
  enter(s) { const l = parseLen(s); if (!isFinite(l)) return false; if (this.c) { this.put(this.h < 0 && l > 0 ? -l : l); return true; } if (!(l > 0)) return false; this.r = l; setVcb('Radius', fmt(l)); reover(); return true; },
  draw() { if (this.c) { for (const [v, k] of this.W) if (k > .02) { const s = toScreen(M4.pt(this.m, v.p)); ov.fillStyle = `rgba(200,104,26,${.25 + k * .75})`; ov.fillRect(s[0] - 2, s[1] - 2, 4, 4); } line2(this.c, add(this.c, [0, 0, this.h]), COL.axis[2], 1.5, [4, 3]); } else if (this.t) ringOn(this.tin(this.t.i.def), this.t.m, this.t.p, this.r, '#c8681a'); },
};
// Stamp: obj is the object, skirt the width of the slope round it, k the prepared mesh: points from
// number n on are the platform, and only those change height while the mouse moves.
T.stamp = {
  name: 'Stamp', label: 'Offset', skirt: 1000, hint() { return !this.obj ? 'Click the building or object to stamp. Type how wide the sloping skirt should be.' : !this.k ? 'Now click the terrain under it.' : 'Move up or down to set the height of the platform, then click.'; },
  on() { const i = [...M.sel].filter(x => x.k === 'i'); this.obj = i.length === 1 && !triOnly(i[0].def) ? i[0] : null; this.k = null; setVcb('Offset', fmt(this.skirt)); setHint(hintOf()); }, cancel() { abort(); M.sel.clear(); this.on(); redraw(); }, off() { abort(); this.k = null; },
  move(e) { if (!this.k) { this.t = terrainAt(e); return; } const p = lineRay(this.k.c, upAx, rayAt(e.x, e.y)); if (!p) return; let z = p[2]; if (Math.abs(z - this.k.z0) < pxAt(p) * 9) z = this.k.z0; this.z = z; setVcb('Height', fmt(z)); preview0(() => this.build(z)); },
  click(e) {
    if (this.k) { const z = this.z; abort(); attempt('Stamp', () => { this.build(z); }); this.k = null; this.obj = null; setTool('select'); return; }
    const t = terrainAt(e); if (!this.obj) { const { ent } = pick(e.x, e.y); if (ent?.k !== 'i') return toast('Click a group or component to stamp with.'); this.obj = ent; select([ent]); setHint(hintOf()); return; }
    if (!t?.i) return needTerrain(t); if (t.i === this.obj) return toast('Click the terrain, not the object.'); this.prep(t);
  },
  // Footprint of the object, a ring round it at ground height, and the terrain outside it, joined
  // again.
  prep(t) {
    const W = worldSegs([this.obj]).flat(), z0 = Math.min(...W.map(p => p[2])), tin = tinOf(t.i.def); tin.P = tin.P.map(p => M4.pt(t.m, p)); let H = hull(W.map(p => [p[0], p[1], 0])); if (H.length < 3) return toast('That object has no footprint.');
    const O = offsetLoop(H, upAx, Math.max(this.skirt, 1)); const g = Math.max(this.skirt, 300); H = dense(H, g); const o3 = dense(O ? O.pts : H.map(p => p), g).map(p => { const z = heightAt(tin, p[0], p[1]); return z === null ? null : [p[0], p[1], z]; }).filter(Boolean); if (!H.some(p => heightAt(tin, p[0], p[1]) !== null)) return toast('The object is not above that terrain.');
    // Points on the rim of the terrain stay even within the skirt, so that its outline is not cut off.
    const cnt = new Map(), rimP = new Set(); for (const { v } of tin.T) for (let j = 0; j < 3; j++) { const k = ekey(v[j], v[(j + 1) % 3]); cnt.set(k, (cnt.get(k) || 0) + 1); } for (const { v } of tin.T) for (let j = 0; j < 3; j++) if (cnt.get(ekey(v[j], v[(j + 1) % 3])) === 1) rimP.add(v[j]).add(v[(j + 1) % 3]);
    const oh = O ? O.pts : H, P = tin.P.filter((p, i) => !inLoop(p[0], p[1], oh) || rimP.has(i) && !inLoop(p[0], p[1], H)), n = P.length + o3.length; P.push(...o3, ...H.map(p => [p[0], p[1], z0])); const T3 = delaunay(P).filter(v => { const c = mul(add(P[v[0]], add(P[v[1]], P[v[2]])), 1 / 3); return heightAt(tin, c[0], c[1]) !== null; }).map(v => ({ v, mat: tin.T[0].mat, back: tin.T[0].back }));
    const hard = new Set(), rim = (a, c) => { for (let i = 0; i < c; i++) hard.add(ekey(a + i, a + (i + 1) % c)); }; rim(n, H.length);
    this.k = { hard, t, P, T: T3, n, z0, c: [...H[0].slice(0, 2), z0] }; this.z = z0; setHint(hintOf()); preview0(() => this.build(z0));
  },
  build(z) { const { t, P, T: T3, n, hard } = this.k, D = tinDef(t.i.def.name, { P: P.map((p, i) => M4.pt(t.inv, i < n ? p : [p[0], p[1], z])), T: T3, soft: { has: k => !hard.has(k) } }, t.i.def); setTin(t.i, D); },
  enter(s) { const l = parseLen(s); if (!isFinite(l)) return false; if (this.k) { this.z = l; this.click(); return true; } if (l < 0) return false; this.skirt = l; setVcb('Offset', fmt(l)); return true; },
  draw() { if (this.k) line2(this.k.c, [this.k.c[0], this.k.c[1], this.z], COL.axis[2], 1.5, [4, 3]); },
};
// Preview that first undoes the previous one.
const preview0 = fn => { if (J.cur) rollback(); preview(fn); reover(); };
// Drape: cut every selected line against every triangle in plan, then lift the pieces onto the
// surface. Where a line falls on a softened edge of the terrain, that edge is made visible.
T.drape = {
  name: 'Drape', cursor: 'pointer', hint() { return this.S?.length ? 'Now click the terrain that the lines should fall on.' : 'Select the lines (or a group) to drape first, then click the terrain.'; },
  on() { this.S = worldSegs([...M.sel]); setHint(hintOf()); }, move(e) { this.q = infer(e.x, e.y, { quiet: true, plain: true }); },
  click(e) {
    const t = terrainAt(e); if (!this.S.length) { const { ent } = pick(e.x, e.y); if (ent) { select([ent]); this.on(); } return; } if (!t?.i) return needTerrain(t);
    const { P, T: T3 } = tinOf(t.i.def), out = []; for (const s of this.S) { const [a, b] = s.map(p => M4.pt(t.inv, p)), dx = b[0] - a[0], dy = b[1] - a[1]; if (Math.hypot(dx, dy) < EPS) continue;
      for (const { v } of T3) { const q = v.map(i => P[i]); let t0 = 0, t1 = 1; const w = (q[1][0] - q[0][0]) * (q[2][1] - q[0][1]) - (q[1][1] - q[0][1]) * (q[2][0] - q[0][0]); if (Math.abs(w) < 1e-6) continue; for (let i = 0; i < 3 && t0 < t1; i++) { const c = q[i], d = q[(i + 1) % 3], ex = (d[0] - c[0]) * Math.sign(w), ey = (d[1] - c[1]) * Math.sign(w), s0 = ex * (a[1] - c[1]) - ey * (a[0] - c[0]), sd = ex * dy - ey * dx; if (Math.abs(sd) < 1e-9) { if (s0 < -1e-6) t1 = -1; } else { const u = -s0 / sd; sd > 0 ? t0 = Math.max(t0, u) : t1 = Math.min(t1, u); } }
        if (t1 - t0 < 1e-7) continue; const n = cross(sub(q[1], q[0]), sub(q[2], q[0])), k = dot(n, q[0]), at_ = u => { const x = a[0] + dx * u, y = a[1] + dy * u; return [x, y, (k - n[0] * x - n[1] * y) / n[2]]; }, A = at_(t0), B = at_(t1); if (dist(A, B) > EPS * 2) out.push({ p: A, q: B }); } }
    if (!out.length) return toast('Those lines are not above that terrain.'); if (attempt('Drape', () => { const D = ownDef(t.i); for (const e of new Set(drawSegs(D, out).per.flat())) if (e.soft && D.E.has(e)) { setP(D, e, 'soft', false); setP(D, e, 'smooth', false); } })) { select([]); setTool('select'); toast('Draped. Double-click the terrain to paint or edit the new shapes.'); }
  }, draw() { mark(this.q); },
};
function refine(tin, hit) { // split chosen triangles in four, and their neighbours as needed to stay watertight
  const mid = new Map(), P = tin.P, soft = new Set(tin.soft), T3 = [], M_ = (a, b) => { const k = ekey(a, b); let m = mid.get(k); if (m === undefined) { m = P.length; P.push(lerp(P[a], P[b], .5)); mid.set(k, m); if (soft.has(k)) { soft.add(ekey(a, m)); soft.add(ekey(m, b)); } } return m; };
  tin.T.forEach((t, i) => { if (hit(t, i)) for (let j = 0; j < 3; j++) M_(t.v[j], t.v[(j + 1) % 3]); });
  for (const t of tin.T) { const v = t.v, m = [0, 1, 2].map(j => mid.get(ekey(v[j], v[(j + 1) % 3]))), n = m.filter(x => x !== undefined).length, put = (...q) => T3.push({ ...t, v: q }), inn = (a, b) => soft.add(ekey(a, b)); if (!n) { T3.push(t); continue; }
    if (n === 3) { put(v[0], m[0], m[2]); put(m[0], v[1], m[1]); put(m[2], m[1], v[2]); put(m[0], m[1], m[2]); if (tin.soft.size) { inn(m[0], m[1]); inn(m[1], m[2]); inn(m[2], m[0]); } continue; }
    if (n === 1) { const j = m.findIndex(x => x !== undefined), a = v[j], b = v[(j + 1) % 3], c = v[(j + 2) % 3]; put(a, m[j], c); put(m[j], b, c); inn(m[j], c); continue; }
    const j = m.findIndex(x => x === undefined), a = v[j], b = v[(j + 1) % 3], c = v[(j + 2) % 3], p = m[(j + 1) % 3], q = m[(j + 2) % 3]; put(p, c, q); put(a, b, p); put(a, p, q); inn(p, q); inn(a, p); }
  return { P, T: T3, soft };
}
// Add detail: shares its radius with Smoove.
T.detail = {
  name: 'Add detail', cursor: 'crosshair', label: 'Radius', hint: 'Click a terrain to make its triangles finer inside the circle. Type a radius. With a terrain selected first, a click refines all of it.', on() { setVcb('Radius', fmt(T.smoove.r)); }, tin: T.smoove.tin,
  move(e) { const t = terrainAt(e); this.t = t?.i ? t : null; }, enter(s) { const l = parseLen(s); if (!(l > 0)) return false; T.smoove.r = l; setVcb('Radius', fmt(l)); return true; },
  click(e) { const t = terrainAt(e); if (!t?.i) return needTerrain(t); const tin = tinOf(t.i.def), all = M.sel.has(t.i), c = M4.pt(t.inv, t.p), k = len(t.m.slice(0, 3)), r = T.smoove.r / k, hit = q => { if (all) return true; const g = mul(q.v.reduce((s, i) => add(s, tin.P[i]), [0, 0, 0]), 1 / 3); return Math.hypot(g[0] - c[0], g[1] - c[1]) < r || q.v.some(i => Math.hypot(tin.P[i][0] - c[0], tin.P[i][1] - c[1]) < r * .5) || inLoop(c[0], c[1], q.v.map(i => tin.P[i])); }; if (tin.T.length > 30000) return toast('This terrain is already very fine.'); const s = all; swapTin('Add detail', t, refine(tin, hit)); if (s) select([t.i]); },
  draw() { if (this.t && !M.sel.has(this.t.i)) ringOn(this.tin(this.t.i.def), this.t.m, this.t.p, T.smoove.r, '#c8681a'); },
};
// Flip edge: two triangles form a four-sided shape; run the dividing line along its other diagonal.
T.flipedge = {
  name: 'Flip edge', cursor: 'pointer', hint: 'Click a line between two terrain triangles to run it the other way. Turn on View > Hidden geometry to see softened lines.', move(e) { this.e = nearEdge(e.x, e.y, 12, x => (x.child || x.act) && x.e.f.size === 2); },
  click() { const x = this.e; if (x?.child?.lock) return toast(LOCKED); if (!x) return toast('No line between two triangles here. View > Hidden geometry shows the softened ones.'); const e = x.e, d = x.child ? x.child.def : ctxD(), [f, g] = e.f; if (!d.E.has(e) || f.loops[0].length !== 3 || g.loops[0].length !== 3) return toast('Flip edge works between two triangles of a terrain.'); const c = f.loops[0].find(v => v !== e.a && v !== e.b), h = g.loops[0].find(v => v !== e.a && v !== e.b), s = (p, q, r) => (q.p[0] - p.p[0]) * (r.p[1] - p.p[1]) - (q.p[1] - p.p[1]) * (r.p[0] - p.p[0]);
    if (findEdge(c, h) || s(c, h, e.a) * s(c, h, e.b) >= 0) return toast('This line cannot be flipped without folding the terrain.'); attempt('Flip edge', () => { const D = x.child ? ownDef(x.child) : d; if (D !== d) return this.turn(D, findEdge(findV(D, e.a.p), findV(D, e.b.p))); this.turn(d, e); }); this.e = null; },
  // Replace the line e and its two triangles in d.
  turn(d, e) { const [f, g] = e.f, c = f.loops[0].find(v => v !== e.a && v !== e.b), h = g.loops[0].find(v => v !== e.a && v !== e.b), L = f.loops[0], i = L.indexOf(e.a), up = L[(i + 1) % 3] === e.b, P = { soft: e.soft, smooth: e.smooth }, t = { mat: f.mat, back: f.back, layer: f.layer }; delE(d, e); addE(d, c, h, P); addF(d, [up ? [e.a, h, c] : [e.a, c, h]], t); addF(d, [up ? [h, e.b, c] : [h, c, e.b]], t); },
  draw() { if (this.e) line2(this.e.A, this.e.B, '#c8681a', 3); },
};
