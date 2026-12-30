// infer.js: what is under the cursor, and what the person probably means by it.
// raycast finds faces, nearEdge finds edges, infer() turns the cursor into a useful 3-D point
// (endpoint, midpoint, on axis, and so on) and pick() decides what a click selects.
// ───────────────────────── picking & inference ─────────────────────────
// Colors of the snapping marks, and the names and directions of the axes.
const COL = { end: '#1f8a3b', mid: '#1597a5', edge: '#c0392b', face: '#2d5fb3', axis: ['#c62f2a', '#23913a', '#2b51c9'], par: '#b0279b', pt: '#33352f' };
const AXN = ['Red', 'Green', 'Blue'], AX = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
let ORG = [0, 0, 0]; // the drawing axes can be moved; M.ax holds [origin, red, green, blue], or null for the default
function syncAxes() { const a = M.ax || [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]]; ORG = a[0]; for (let i = 0; i < 3; i++) AX[i] = a[i + 1]; }
const axb = n => { const u = Math.abs(dot(n, AX[2])) > .99999 ? AX[0] : norm(cross(AX[2], n)); return [u, cross(n, u)]; }; // like basis(), but square to the axes
// Coordinates measured on the drawing axes, into world space: a point, then a direction.
const fromAx = p => add(ORG, add(mul(AX[0], p[0]), add(mul(AX[1], p[1]), mul(AX[2], p[2])))), dirAx = p => add(mul(AX[0], p[0]), add(mul(AX[1], p[1]), mul(AX[2], p[2])));
// Points cut away by the section plane cannot be snapped to.
const clipped = p => { const c = clipPlane(); return (c[0] || c[1] || c[2]) && dot(c, p) > c[3] + EPS; };
// Quick test whether a ray meets a box, to skip whole groups.
const slab = (o, d, b, tmax) => { let a = 0, z = tmax; for (let i = 0; i < 3; i++) { if (Math.abs(d[i]) < 1e-15) { if (o[i] < b[i] - 1e-3 || o[i] > b[i + 3] + 1e-3) return false; continue; } let s = (b[i] - 1e-3 - o[i]) / d[i], t = (b[i + 3] + 1e-3 - o[i]) / d[i]; if (s > t) [s, t] = [t, s]; if (s > a) a = s; if (t < z) z = t; if (a > z) return false; } return true; };
// nearest visible face along a ray. act: hit belongs to the group being edited; child: the instance to select
function raycast(o, dir, tmax = Infinity) {
  let best = null; if (M.style.face < 0) return null;
  const go = (d, m, depth, on, child) => {
    // m is the matrix into world space; on and act tell whether this is the group being edited; child
    // is the outermost group that a click here would select.
    const inv = M4.inv(m), O = M4.pt(inv, o), D = M4.dir(inv, dir), lim = best ? best.t : tmax, bb = defBB(d); if (bb[0] > bb[3] || !slab(O, D, bb, lim)) return;
    const act = on && depth === M.path.length;
    for (const f of d.F) {
      if (!visible(f)) continue; const c = plane(f), T0 = best ? best.t : tmax; const k = dot(c.n, D); if (Math.abs(k) < 1e-12) continue;
      const t = (c.d - dot(c.n, O)) / k; if (t <= 1e-6 || t >= T0) continue;
      const p = mad(O, D, t), b = c.bb; if (p[0] < b[0] - .01 || p[0] > b[3] + .01 || p[1] < b[1] - .01 || p[1] > b[4] + .01 || p[2] < b[2] - .01 || p[2] > b[5] + .01) continue;
      const a = Math.abs(c.n[0]), e = Math.abs(c.n[1]), g = Math.abs(c.n[2]), i = a > e && a > g ? 1 : 0, j = g >= a && g >= e ? 1 : 2; // drop the dominant axis
      let inside = false; for (const L of f.loops) for (let q = 0, r = L.length - 1; q < L.length; r = q++) { const A = L[q].p, B = L[r].p; if ((A[j] > p[j]) !== (B[j] > p[j]) && p[i] < (B[i] - A[i]) * (p[j] - A[j]) / (B[j] - A[j]) + A[i]) inside = !inside; }
      if (!inside) continue; const wp = mad(o, dir, t); if (clipped(wp)) continue;
      best = { t, p: wp, f, m, act, child };
    }
    for (const i of d.I) if (visible(i)) go(i.def, M4.mul(m, instM(i, m)), depth + 1, on && (depth >= M.path.length || M.path[depth] === i), child || (act ? i : null));
  };
  go(M.root, M4.id(), 0, true, null);
  if (best) best.n = M4.nrm(best.m, plane(best.f).n);
  return best;
}
// flat list of every visible point and edge in world space, rebuilt only when a step is finished
const snap = { key: '', P: null, vs: [], es: [], cs: [], S: null, camKey: '' };
// P holds world positions and S screen positions (x, y, depth) in flat arrays. S is recomputed only
// when the camera moves, which keeps snapping fast in large models.
function snapData() {
  const key = J.base + ':' + M.look + ':' + M.path.length + ':' + (M.path.at(-1)?.def.id || 0) + (M.faceMe ? cam.eye.map(Math.round).join() : '');
  if (key !== snap.key) {
    snap.key = key; snap.camKey = ''; const P = [], vs = [], es = [], cs = [];
    const go = (d, m, depth, on, child) => {
      const act = on && depth === M.path.length, at = new Map(), cur = new Set();
      for (const e of d.E) {
        if (!visible(e)) continue;
        for (const v of [e.a, e.b]) if (!at.has(v)) { at.set(v, vs.length); vs.push({ v, m, act, child }); P.push(...M4.pt(m, v.p)); }
        es.push({ e, a: at.get(e.a), b: at.get(e.b), m, act, child });
        if (e.curve?.c && !cur.has(e.curve)) { cur.add(e.curve); cs.push({ p: M4.pt(m, e.curve.c), curve: e.curve }); }
      }
      for (const g of d.G) if (!g.dir && visible(g)) cs.push({ p: M4.pt(m, g.p), guide: true });
      for (const i of d.I) if (visible(i)) go(i.def, M4.mul(m, instM(i, m)), depth + 1, on && (depth >= M.path.length || M.path[depth] === i), child || (act ? i : null));
    };
    go(M.root, M4.id(), 0, true, null);
    Object.assign(snap, { P: new Float64Array(P), vs, es, cs, S: new Float64Array(P.length) });
  }
  const ck = cam.eye.join() + cam.target.join() + cam.ortho + cam.fov + view.w + view.h;
  if (ck !== snap.camKey) { snap.camKey = ck; const { P, S } = snap; for (let i = 0; i < P.length; i += 3) { const s = toScreen([P[i], P[i + 1], P[i + 2]]); S[i] = s[0]; S[i + 1] = s[1]; S[i + 2] = s[2]; } }
  return snap;
}
const wpt = i => [snap.P[i * 3], snap.P[i * 3 + 1], snap.P[i * 3 + 2]];
function seen(p) { // not hidden behind a face
  if (clipped(p)) return false; if (M.style.xray || M.style.face < 0) return true;
  const s = toScreen(p); if (s[2] <= 0 && !cam.ortho) return false;
  const o = cam.ortho ? mad(p, mats.f, Math.min(mats.lo, 0) - s[2] - mats.d * 6) : cam.eye, L = dist(o, p), h = raycast(o, norm(sub(p, o)), L); return !h || h.t > L - (cam.ortho ? mats.d * 6 : L) * 1e-4 - .05;
}
function lineRay(p, d, r) { // point on line p+d nearest a ray
  const w = sub(p, r.o), a = dot(d, d), b = dot(d, r.d), c = dot(r.d, r.d), e = dot(d, w), f = dot(r.d, w), D = a * c - b * b; if (D < 1e-10 * a * c) return null;
  const s = (b * f - c * e) / D, t = (a * f - b * e) / D; return t < 0 && !cam.ortho ? null : mad(p, d, s);
}
// Where a ray meets a plane, or null when it runs along it or away from it.
const planeRay = (p, n, r) => { const k = dot(n, r.d); if (Math.abs(k) < 1e-6) return null; const t = dot(n, sub(p, r.o)) / k; return t > 0 && (cam.ortho || t < mats.far * 3) ? mad(r.o, r.d, t) : null; };
function lineScreen(p, d, x, y) { // pixel distance from the cursor to a 3-D line
  const q = lineRay(p, d, rayAt(x, y)); if (!q) return Infinity; const s = toScreen(q); return s[2] <= 0 && !cam.ortho ? Infinity : Math.hypot(s[0] - x, s[1] - y);
}
function nearEdge(x, y, R, pred) { // closest visible edge under the cursor
  const { S, es } = snapData(), hits = [];
  for (const e of es) {
    if (e.e.soft && !M.showHidden || pred && !pred(e)) continue; const a = e.a * 3, b = e.b * 3; let ax = S[a], ay = S[a + 1], bx = S[b], by = S[b + 1];
    // An end behind the camera has no place on the screen: use the point where the edge comes into view.
    if (!cam.ortho && (S[a + 2] <= 1 || S[b + 2] <= 1)) { const za = S[a + 2], zb = S[b + 2]; if (za <= 1 && zb <= 1) continue; const q = toScreen(lerp(wpt(e.a), wpt(e.b), (1 - za) / (zb - za))); if (za <= 1) { ax = q[0]; ay = q[1]; } else { bx = q[0]; by = q[1]; } }
    if (Math.min(ax, bx) > x + R || Math.max(ax, bx) < x - R || Math.min(ay, by) > y + R || Math.max(ay, by) < y - R) continue;
    const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l)) : 0, d = Math.hypot(ax + dx * t - x, ay + dy * t - y); if (d < R) hits.push([d, e]);
  }
  hits.sort((p, q) => p[0] - q[0]);
  for (const [d, e] of hits.slice(0, 6)) {
    const A = wpt(e.a), B = wpt(e.b), D = sub(B, A), L = dot(D, D); let p = lineRay(A, D, rayAt(x, y)) || A; const t = Math.max(0, Math.min(1, dot(sub(p, A), D) / L)); p = mad(A, D, t);
    if (seen(p)) return { ...e, d, p, A, B };
  }
  return null;
}
// ── inference memory ──
// lock: the direction or plane held by Shift or an arrow key. refPt and refEdge: the point and edge
// the cursor last rested on, used for "From point" and "Parallel to edge".
const inf = { lock: null, refPt: null, refEdge: null, hoverAt: 0, hoverPt: null };
const resetInf = () => { inf.lock = null; inf.refPt = null; inf.refEdge = null; inf.hoverPt = null; };
// The heart of the program: turn a cursor position into a meaningful 3-D point.
// o.from  start of the current operation     o.plane {p,n}  plane to fall back on
// o.dirs  extra directions [{d,label,col}]   o.plain  geometry only, no axis guessing
function infer(x, y, o = {}) {
  const { S, vs, es, cs } = snapData(), r = rayAt(x, y), from = o.from; let g = null;
  // 1. Points: endpoints, midpoints, centers, guide points and the origin, nearest first. Corners get
  //   a small head start over midpoints.
  const pts = [], tryPt = (sx, sy, z, R, pr, mk) => { if (!cam.ortho && z <= 0) return; const d = Math.hypot(sx - x, sy - y); if (d < R) pts.push([pr + d, mk]); };
  for (let i = 0; i < vs.length; i++) { const j = i * 3; if (Math.abs(S[j] - x) < 10 && Math.abs(S[j + 1] - y) < 10) tryPt(S[j], S[j + 1], S[j + 2], 10, 0, () => ({ p: wpt(i), t: 'end', label: 'Endpoint', v: vs[i] })); }
  for (const e of es) {
    if (e.e.soft) continue; const a = e.a * 3, b = e.b * 3, mx = (S[a] + S[b]) / 2, my = (S[a + 1] + S[b + 1]) / 2; if (Math.abs(mx - x) > 60 || Math.abs(my - y) > 60 || Math.hypot(S[a] - S[b], S[a + 1] - S[b + 1]) < 26) continue;
    const p = lerp(wpt(e.a), wpt(e.b), .5), s = toScreen(p); tryPt(s[0], s[1], s[2], 9, 6, () => ({ p, t: 'mid', label: 'Midpoint', e }));
  }
  for (const c of cs) { const s = toScreen(c.p); tryPt(s[0], s[1], s[2], 9, c.guide ? 2 : 7, () => ({ p: c.p, t: c.guide ? 'pt' : 'end', label: c.guide ? 'Guide point' : 'Center', free: true })); }
  { const s = toScreen(ORG); tryPt(s[0], s[1], s[2], 9, 5, () => ({ p: ORG, t: 'pt', label: 'Origin' })); }
  pts.sort((a, b) => a[0] - b[0]);
  for (const [, mk] of pts.slice(0, 5)) { const c = mk(); if (o.skip?.(c)) continue; if (c.free || seen(c.p)) { g = c; break; } }
  // 2. Otherwise edges, then guide lines. 3. Whatever face lies behind.
  const ne = !g && nearEdge(x, y, 8, e => !o.skip?.({ e })); if (ne) g = { p: ne.p, t: 'edge', label: 'On edge', e: ne, line: { p: ne.A, d: norm(sub(ne.B, ne.A)) } };
  if (!g) for (const [p, d] of guideLines()) { if (lineScreen(p, d, x, y) < 7) { g = { p: lineRay(p, d, r), t: 'edge', label: 'On guide', line: { p, d } }; break; } }
  const hit = raycast(r.o, r.d);
  // remember what the cursor rested on, so it can be lined up with later
  if (!o.quiet) {
    const now = performance.now();
    if (g && (g.t === 'end' || g.t === 'mid' || g.t === 'pt')) { if (!inf.hoverPt || dist(inf.hoverPt, g.p) > EPS) { inf.hoverPt = g.p; inf.hoverAt = now; } else if (now - inf.hoverAt > 250) inf.refPt = g.p; } else inf.hoverPt = null;
    if (g?.e?.A && g.t === 'edge') { if (inf.pend !== g.e.e) { inf.pend = g.e.e; inf.pendAt = now; } else if (now - inf.pendAt > 250) inf.refEdge = { d: norm(sub(g.e.B, g.e.A)) }; } else inf.pend = null;
  }
  // 4. A lock wins over everything: the snapped point is projected onto the locked line or plane.
  const L = inf.lock;
  if (L) {
    if (L.d) { const at = from && L.follow ? from : L.p; let p = g ? mad(at, L.d, dot(sub(g.p, at), L.d)) : null; if (!p && hit && !L.follow) p = null; p ||= lineRay(at, L.d, r) || at; if (!g && from) { const v = dot(sub(p, from), L.d); if (dist(at, from) < EPS) p = mad(from, L.d, niceLen(v, pxAt(p))); } return { p, t: 'lock', label: g ? 'Constrained to ' + L.label + ', from ' + g.label.toLowerCase() : 'Constrained to ' + L.label, col: L.col, line: { p: at, d: L.d }, src: g?.p, hit }; }
    const p = g ? mad(g.p, L.n, dot(sub(L.p, g.p), L.n)) : planeRay(L.p, L.n, r); if (p) return { p, t: 'lock', label: 'Constrained to ' + L.label, col: L.col, n: L.n, src: g?.p, hit };
  }
  if (g && g.t !== 'edge') return { ...g, col: COL[g.t], hit, n: hit?.n };
  // 5. Directions from the start of the line: the axes, plus parallel and perpendicular to the edge
  //   the cursor rested on. The closest one within 8 pixels wins.
  if (from && !o.plain) {
    let best = 8, a = null; const s0 = toScreen(from), away = Math.hypot(s0[0] - x, s0[1] - y);
    const dirs = [...(o.dirs || []), ...AX.map((d, i) => ({ d, label: `On ${AXN[i].toLowerCase()} axis`, col: COL.axis[i] }))];
    if (inf.refEdge) { const e = inf.refEdge.d; dirs.push({ d: e, label: 'Parallel to edge', col: COL.par, w: 2 }); if (o.plane || hit) { const q = cross(e, (o.plane || hit).n); if (len(q) > .1) dirs.push({ d: norm(q), label: 'Perpendicular to edge', col: COL.par, w: 2 }); } }
    if (away > 10) for (const c of dirs) { const k = lineScreen(from, c.d, x, y) + (c.w || 0); if (k < best) { best = k; a = c; } }
    if (a) {
      let p = lineRay(from, a.d, r); const line = { p: from, d: a.d };
      if (g?.line) { const c = segSeg(from, mad(from, a.d, 1), g.line.p, mad(g.line.p, g.line.d, 1)); if (c && dist(c.p, c.q) < EPS * 5) { const s = toScreen(c.p); if (Math.hypot(s[0] - x, s[1] - y) < 12) return { p: c.q, t: 'pt', label: 'Intersection', col: COL.pt, line, hit }; } }
      if (inf.refPt && dist(inf.refPt, from) > EPS) { const q = mad(from, a.d, dot(sub(inf.refPt, from), a.d)), s = toScreen(q); if (dist(q, from) > EPS && dist(q, inf.refPt) > EPS && Math.hypot(s[0] - x, s[1] - y) < 9) return { p: q, t: 'pt', label: a.label + ', from point', col: a.col, line, src: inf.refPt, hit }; }
      if (p && (!g || best < 4)) { const v = dot(sub(p, from), a.d); p = mad(from, a.d, niceLen(v, pxAt(p))); return { p, t: 'axis', label: a.label, col: a.col, line, hit, n: hit?.n }; }
    }
  }
  if (g) return { ...g, col: g.label === 'On guide' ? COL.pt : COL.edge, hit, n: hit?.n };
  // 6. In line with the remembered point.
  if (inf.refPt && !o.plain) for (let i = 0; i < 3; i++) if (dist(inf.refPt, from || [1e9, 0, 0]) > EPS && lineScreen(inf.refPt, AX[i], x, y) < 6) {
    const s = toScreen(inf.refPt); if (Math.hypot(s[0] - x, s[1] - y) < 14) continue; const p = lineRay(inf.refPt, AX[i], r), v = dot(sub(p, inf.refPt), AX[i]);
    return { p: mad(inf.refPt, AX[i], niceLen(v, pxAt(p))), t: 'pt', label: 'From point', col: COL.axis[i], src: inf.refPt, hit, n: hit?.n };
  }
  // 7. On a face; 8. failing all that, on the given plane, the ground, or an upright plane when the
  //   ground is seen edge-on.
  if (hit && !o.offFace) return { p: hit.p, t: 'face', label: 'On face', col: COL.face, hit, n: hit.n };
  let p = null, n = null;
  if (o.plane) { p = planeRay(o.plane.p, o.plane.n, r); n = o.plane.n; }
  if (!p) { const b = from || ORG; n = AX[2]; if (Math.abs(dot(mats.f, n)) > .06) p = planeRay(b, n, r); if (!p) { n = Math.abs(dot(mats.f, AX[0])) > Math.abs(dot(mats.f, AX[1])) ? AX[0] : AX[1]; p = planeRay(b, n, r); } }
  if (!p) p = mad(r.o, r.d, mats.d);
  return { p, t: '', label: '', n, hit };
}
function guideLines() { const r = []; if (M.showGuides) eachInstance((d, m) => { for (const g of d.G) if (g.dir && visible(g)) r.push([M4.pt(m, g.p), norm(M4.dir(m, g.dir))]); }); return r; }
// what a click selects: edges first, then notes and guides, then faces
function pick(x, y, o = {}) {
  const own = e => (e.act || e.child) && !(e.child && o.raw);
  const ne = !o.face && nearEdge(x, y, 7, own);
  if (ne) return { ent: ne.child || ne.e, e: ne };
  if (!o.face) {
    for (const h of labelHits) if (x > h.x && x < h.x + h.w && y > h.y && y < h.y + h.h && ctxD().A.has(h.a)) return { ent: h.a };
    const w = ctxM(); for (const g of ctxD().G) if (visible(g) && M.showGuides) { const p = M4.pt(w, g.p); if (g.dir ? lineScreen(p, M4.dir(w, g.dir), x, y) < 6 : Math.hypot(toScreen(p)[0] - x, toScreen(p)[1] - y) < 7) return { ent: g }; }
    if (!M.path.length && M.showSec) for (const s of M.root.A) if (s.t === 'sec') { const q = secFrame(s).map(toScreen); for (let i = 0; i < 4; i++) { const a = q[i], b = q[(i + 1) % 4], dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1))); if (Math.hypot(a[0] + dx * t - x, a[1] + dy * t - y) < 6) return { ent: s }; } }
  }
  const r = rayAt(x, y), h = raycast(r.o, r.d); if (!h) return { ent: null };
  if (h.act) return { ent: h.f, hit: h }; return { ent: h.child || null, hit: h, outside: !h.child };
}
