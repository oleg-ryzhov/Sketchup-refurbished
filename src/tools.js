// tools.js: the drawing and editing tools, camera moves and commands.
// Each tool is an object in T. The parts it may have:
// name, key, cursor, label (the word beside the measurements box), hint (help in the status bar)
// on(arg), off()   called when the tool is picked up and put down
// move(e), click(e)   the mouse; tools with drag: true get down(e) and up(e) instead of click(e)
// enter(text)   a typed value; returns false when it makes no sense now
// cancel()   Esc      toggle()   Ctrl or Option      arrow(i)   an arrow key, i = 0 red, 1 green, 2
// blue
// from()   the point that direction locks start from      draw()   preview on the overlay canvas
// e = { x, y, shift, ctrl, opt, cmd, n }, in page pixels; n counts clicks (2 = double-click).
// Fields most tools use: a = first point, b = second, q = the latest result of infer(), last = the
// finished step, kept so that a value typed afterwards can redo it.
// ───────────────────────── shared tool helpers ─────────────────────────
const over = document.getElementById('over'), ov = over.getContext('2d');
let tool = null, toolName = '', mouse = { x: 0, y: 0, in: false }, labelHits = [], overDirty = true;
const reover = () => { overDirty = true; wake(); };
// World space to the group being edited, and back.
const loc = p => M4.pt(M4.inv(ctxM()), p), wld = p => M4.pt(ctxM(), p), locDir = v => M4.dir(M4.inv(ctxM()), v);
// Tells the kernel where the viewer is, so that new faces turn their front to them.
const vdir = () => ({ view: locDir(mats.f) });
const alive = x => { const d = ctxD(); return d.E.has(x) || d.F.has(x) || d.I.has(x) || d.G.has(x) || d.A.has(x); };
function cleanState() { // after undo etc: drop references to things that no longer exist
  let d = M.root; for (let i = 0; i < M.path.length; i++) { if (!d.I.has(M.path[i])) { M.path.length = i; break; } d = M.path[i].def; }
  for (const x of M.sel) if (!alive(x)) M.sel.delete(x); if (M.hover && !alive(M.hover)) M.hover = null;
  if (M.section && !M.root.A.has(M.section)) M.section = null; syncAxes();
}
function finish(name) { // close a step: dimensions follow the points they were attached to
  if (J.cur) {
    const mv = new Map(); for (const op of J.cur) if (op[0] === 'P') { const k = op[2], m = mv.get(k); m ? m.b = op[4] : mv.set(k, { d: op[1], a: op[3], b: op[4] }); }
    const byDef = new Map(); for (const m of mv.values()) if (m.d.A.size) byDef.has(m.d) ? byDef.get(m.d).push(m) : byDef.set(m.d, [m]);
    for (const [d, l] of byDef) for (const a of d.A) for (const k of ['p', 'q']) if (a[k] && a.t !== 'sec') { const h = l.find(m => dist(m.a, a[k]) < EPS); if (h) setP(d, a, k, h.b); }
  }
  if (J.cur?.length) for (const i of M.path) if (i.def.dyn) { setP(i.def, i.def, 'dyn', null); toast('Edited by hand, so this component is no longer dynamic.'); }
  const ok = commit(name); cleanState(); if (ok) M.dirty = true; changed(); return ok;
}
// An unfinished paste is itself the last step, so cancelling it is all that Undo should do then.
function doUndo() { const held = tool === T.move && T.move.fresh; tool.cancel?.(); if (held) return toast('Paste cancelled'); if (undo()) toast('Undo ' + (J.undone.at(-1).label || '').toLowerCase()); cleanState(); M.dirty = true; changed(); }
function doRedo() { tool.cancel?.(); if (redo()) toast('Redo ' + (J.done.at(-1).label || '').toLowerCase()); cleanState(); M.dirty = true; changed(); }
function attempt(name, fn) { // run one modelling step; any failure leaves the model untouched
  begin(); try { const r = fn(ctxD()); if (typeof r === 'string') { abort(); toast(r); changed(); return null; } finish(name); return r ?? true; }
  catch (err) { console.error(err); abort(); cleanState(); changed(); toast('That could not be built here. The model is unchanged.'); return null; }
}
// Run a change inside an open step without finishing it. Tools roll it back and run it again on every
// mouse move, so what you see while dragging is the real result.
function preview(fn) { try { if (!J.cur) begin(); fn(ctxD()); } catch (e) { if (J.cur) rollback(); } redraw(); }
// transform entities by a world matrix; k copies when mats is a list
function xfEnts(d, ents, m, final = true) {
  const C = ctxM(), l = M4.mul(M4.inv(C), M4.mul(m, C)), to = new Map(), cm = new Map(), E = new Set();
  for (const x of ents) { if (x.k === 'v') to.set(x, 0); if (x.k === 'e') E.add(x); if (x.k === 'f') for (const e of x.es) E.add(e); }
  for (const e of E) { to.set(e.a, 0); to.set(e.b, 0); }
  for (const v of to.keys()) to.set(v, M4.pt(l, v.p));
  if (final) for (const v of to.keys()) for (const e of v.e) if (e.curve && to.has(e.a) && to.has(e.b) && !cm.has(e)) { cm.set(e, 1); setP(d, e, 'curve', moveCurve(e.curve, l, cm)); }
  if (to.size) moveVerts(d, to, final);
  if (final && M4.det(l) < 0) for (const x of [...ents]) if (x.k === 'f' && d.F.has(x)) setLoops(d, x, x.loops.map(L => L.slice().reverse()));
  for (const x of ents) if (x.k === 'i') { if (!x.lock) setP(d, x, 'm', M4.mul(l, x.m)); } else if (x.k === 'g' || x.k === 'a') { const n = (x.k === 'g' ? xfG : xfA)(x, l); for (const k of ['p', 'q', 'o', 'dir', 'n']) if (n[k]) setP(d, x, k, n[k]); }
}
function copyEnts(d, ents, ms) { const s = snapshot(ents), C = ctxM(), I = M4.inv(C), out = []; for (const m of ms) out.push(...paste(d, s, M4.mul(I, M4.mul(m, C)))); return out; }
const select = l => { M.sel = new Set(l); redraw(); changedSel(); };

// ── overlay drawing ──
// A 3-D line on the overlay, trimmed where it passes behind the camera.
function line2(a, b, col = '#222', w = 1, dash) {
  const s = toScreen(a), t = toScreen(b); if (!cam.ortho) { const n = 1; if (s[2] < n && t[2] < n) return; if (s[2] < n || t[2] < n) { const k = (n - s[2]) / (t[2] - s[2]), c = lerp(a, b, k); return line2(s[2] < n ? mad(c, sub(b, a), 1e-6) : a, s[2] < n ? b : mad(c, sub(b, a), -1e-6), col, w, dash); } }
  ov.strokeStyle = col; ov.lineWidth = w; ov.setLineDash(dash || []); ov.beginPath(); ov.moveTo(s[0], s[1]); ov.lineTo(t[0], t[1]); ov.stroke(); ov.setLineDash([]);
}
const poly2 = (P, col, w, close = true, dash) => { for (let i = 0; i < P.length - (close ? 0 : 1); i++) line2(P[i], P[(i + 1) % P.length], col, w, dash); };
function mark(q) { // inference dot and its label
  if (!q?.p) return; const [x, y] = toScreen(q.p), c = q.col || COL.pt;
  if (q.src) { line2(q.src, q.p, c, 1, [2, 3]); }
  if (q.t && q.t !== 'axis') {
    ov.fillStyle = c; ov.strokeStyle = '#fff'; ov.lineWidth = 1.5; ov.beginPath();
    if (q.t === 'edge') ov.rect(x - 3.5, y - 3.5, 7, 7); else if (q.t === 'face') { ov.moveTo(x, y - 5); ov.lineTo(x + 5, y); ov.lineTo(x, y + 5); ov.lineTo(x - 5, y); ov.closePath(); } else ov.arc(x, y, 4.5, 0, 7);
    ov.stroke(); ov.fill();
  }
  if (q.label && performance.now() - mouse.t > 260) tip(q.label, mouse.x + 16, mouse.y + 22);
}
// A small yellow label.
function tip(s, x, y) { ov.font = '12px Tahoma, "Segoe UI", Verdana, sans-serif'; const w = ov.measureText(s).width + 10; x = Math.min(x, view.w - w - 4); y = Math.min(y, view.h - 22); ov.fillStyle = '#fffde8'; ov.strokeStyle = '#6b6654'; ov.lineWidth = 1; ov.fillRect(x + .5, y + .5, w, 18); ov.strokeRect(x + .5, y + .5, w, 18); ov.fillStyle = '#222'; ov.textBaseline = 'middle'; ov.textAlign = 'left'; ov.fillText(s, x + 5, y + 10); }
// Red, green or blue for a direction along an axis, dark for any other.
const axCol = d => { for (let i = 0; i < 3; i++) if (Math.abs(Math.abs(dot(d, AX[i])) - 1) < 1e-6) return COL.axis[i]; return '#222'; };
function protractor(c, n, u, r) { const w = cross(n, u), col = axCol(n), P = (a, k) => add(c, add(mul(u, Math.cos(a) * r * k), mul(w, Math.sin(a) * r * k))); for (const k of [1, .72]) { const L = []; for (let i = 0; i < 48; i++) L.push(P(i * Math.PI / 24, k)); poly2(L, col, 1); } for (let i = 0; i < 24; i++) line2(P(i * Math.PI / 12, i % 6 ? .88 : .72), P(i * Math.PI / 12, 1), col, 1); }
function drawNotes() { // dimensions, text labels, guide points
  labelHits = []; const font = '12px Tahoma, "Segoe UI", Verdana, sans-serif';
  eachInstance((d, m, act) => {
    if (M.showGuides) for (const g of d.G) if (!g.dir && visible(g)) { const s = toScreen(M4.pt(m, g.p)); if (s[2] > 0 || cam.ortho) { ov.strokeStyle = M.sel.has(g) ? '#008f99' : '#444'; ov.lineWidth = 1; ov.beginPath(); ov.moveTo(s[0] - 4, s[1]); ov.lineTo(s[0] + 5, s[1]); ov.moveTo(s[0], s[1] - 4); ov.lineTo(s[0], s[1] + 5); ov.stroke(); } }
    for (const a of d.A) {
      if (a.t === 'sec' || !visible(a)) continue; const c = M.sel.has(a) ? '#008f99' : act ? '#2b2d2a' : '#999', p = M4.pt(m, a.p), o = M4.dir(m, a.o); let at, s;
      if (a.t === 'dim') { const q = M4.pt(m, a.q), p2 = add(p, o), q2 = add(q, o), k = norm(o), g = pxAt(p) * 5; line2(mad(p, k, g), mad(p2, k, g), c, 1); line2(mad(q, k, g), mad(q2, k, g), c, 1); line2(p2, q2, c, 1); for (const e of [p2, q2]) { const z = toScreen(e); ov.strokeStyle = c; ov.lineWidth = 1.6; ov.beginPath(); ov.moveTo(z[0] - 4, z[1] + 4); ov.lineTo(z[0] + 4, z[1] - 4); ov.stroke(); } at = lerp(p2, q2, .5); s = a.s || fmt(dist(p, q)); }
      else { at = add(p, o); line2(p, at, c, 1); const z = toScreen(p); ov.fillStyle = c; ov.beginPath(); ov.arc(z[0], z[1], 2.5, 0, 7); ov.fill(); s = a.s; }
      const z = toScreen(at); if (z[2] <= 0 && !cam.ortho) continue; ov.font = font; const L = String(s).split('\n'), w = Math.max(...L.map(t => ov.measureText(t).width)) + 8, h = L.length * 15 + 3, x = z[0] - (a.t === 'dim' ? w / 2 : 0), y = z[1] - h / 2;
      ov.fillStyle = 'rgba(252,250,244,.9)'; ov.fillRect(x, y, w, h); ov.fillStyle = c; ov.textAlign = 'left'; ov.textBaseline = 'middle'; L.forEach((t, i) => ov.fillText(t, x + 4, y + 9 + i * 15)); if (act) labelHits.push({ a, x, y, w, h });
    }
  });
}
// Redraw the overlay canvas: notes first, then the preview of the current tool.
function drawOver() { overDirty = false; ov.setTransform(view.dpr, 0, 0, view.dpr, 0, 0); ov.clearRect(0, 0, view.w, view.h); drawNotes(); if (mouse.in || tool.always) tool.draw?.(); }

// ───────────────────────── camera moves ─────────────────────────
// camPast remembers earlier views for Camera > Previous view.
const camCopy = () => ({ eye: cam.eye.slice(), target: cam.target.slice(), up: cam.up.slice(), fov: cam.fov, ortho: cam.ortho }), camPast = []; let anim = null;
const saveCam = () => { camPast.push(camCopy()); if (camPast.length > 30) camPast.shift(); };
const camMoved = () => { redraw(); reover(); };
// Move the camera smoothly. ms = 0, or a system set to reduced motion, jumps straight there.
function flyTo(c, ms = 260) {
  saveCam(); const a = camCopy(); cam.up = c.up || [0, 0, 1]; if (c.fov) cam.fov = c.fov; if (c.ortho !== undefined) cam.ortho = c.ortho; if (matchMedia('(prefers-reduced-motion: reduce)').matches) ms = 0;
  anim = null; if (!ms) { cam.eye = c.eye; cam.target = c.target; photoResize(); return camMoved(); }
  // travel on an arc round the target so that views swing instead of cutting through the model
  const va = sub(a.eye, a.target), vb = sub(c.eye, c.target), la = len(va), lb = len(vb), sph = v => [Math.atan2(v[1], v[0]), Math.asin(Math.max(-1, Math.min(1, v[2] / len(v))))], A = sph(va), B = sph(vb); let dy = B[0] - A[0]; dy -= Math.round(dy / 2 / Math.PI) * 2 * Math.PI;
  const t0 = performance.now(); anim = () => { const k = Math.min(1, (performance.now() - t0) / ms), t = k * k * (3 - 2 * k), y = A[0] + dy * t, p = A[1] + (B[1] - A[1]) * t, l = la * (lb / la) ** t; cam.target = lerp(a.target, c.target, t); cam.eye = k === 1 ? c.eye : add(cam.target, [l * Math.cos(p) * Math.cos(y), l * Math.cos(p) * Math.sin(y), l * Math.sin(p)]); if (k === 1) { anim = null; photoResize(); } camMoved(); }; wake();
}
// Turn round point pv by a mouse movement. free also lets the horizon tilt.
function orbit(dx, dy, pv, free) {
  if (free) { updateCamera(); const R = M4.mul(M4.rot(pv, mats.u, -dx * .008), M4.rot(pv, mats.r, -dy * .008)); cam.up = M4.dir(R, mats.u); cam.eye = M4.pt(R, cam.eye); cam.target = M4.pt(R, cam.target); return camMoved(); }
  if (cam.up[2] !== 1) { cam.up = [0, 0, 1]; updateCamera(); }
  const yaw = -dx * .008; let pit = -dy * .008; updateCamera(); const el = Math.asin(Math.max(-1, Math.min(1, -mats.f[2]))), lim = Math.PI / 2 - 1e-4;
  const ne = Math.max(-lim, Math.min(lim, el - pit)); pit = el - ne; const R = M4.mul(M4.rot(pv, [0, 0, 1], yaw), M4.rot(pv, mats.r, pit)); cam.eye = M4.pt(R, cam.eye); cam.target = M4.pt(R, cam.target); camMoved();
}
// Slide so that the point "at" stays under the cursor.
function pan(dx, dy, at) { const k = pxAt(at || cam.target), v = add(mul(mats.r, -dx * k), mul(mats.u, dy * k)); cam.eye = add(cam.eye, v); cam.target = add(cam.target, v); camMoved(); }
// Scale the distance to whatever is under the cursor by k, so that spot stays put.
function zoomAt(x, y, k) {
  const r = rayAt(x, y), h = raycast(r.o, r.d); let P = h ? h.p : planeRay(cam.target, mats.f, r) || cam.target; const g = !h && mats.f[2] < -.05 && planeRay([0, 0, 0], [0, 0, 1], r); if (g && dist(g, cam.eye) < mats.d * 3) P = g;
  const d = dist(cam.eye, P); if (k < 1 && d * k < 2 || k > 1 && mats.d > 5e8) return; const s = q => add(P, mul(sub(q, P), k)); const t = s(cam.target); cam.eye = s(cam.eye); cam.target = t; camMoved();
}
// What to orbit round: the face under the cursor, else the middle of the model.
function pivot() { const r = rayAt(mouse.x, mouse.y), h = raycast(r.o, r.d); if (h) return h.p; const b = defBB(M.root); return b[0] <= b[3] ? lerp(b.slice(0, 3), b.slice(3), .5) : cam.target; }
function fitView(dir, bb = defBB(M.root), ms) { // frame a box from a direction (or from where we are)
  if (bb[0] > bb[3]) bb = [-1500, -1500, 0, 1500, 1500, 1500]; updateCamera(); const c = lerp(bb.slice(0, 3), bb.slice(3), .5), f = dir ? norm(Object.values(VIEWS).includes(dir) ? dirAx(dir) : dir) : mats.f; let r = norm(cross(f, [0, 0, 1])); if (len(cross(f, [0, 0, 1])) < 1e-6) r = [1, 0, 0]; const u = cross(r, f), th = mats.th; let D = 0;
  for (let i = 0; i < 8; i++) { const p = sub([bb[i & 1 ? 3 : 0], bb[i & 2 ? 4 : 1], bb[i & 4 ? 5 : 2]], c), z = dot(p, f), w = Math.max(Math.abs(dot(p, r)) / mats.asp, Math.abs(dot(p, u))) / th; D = Math.max(D, cam.ortho ? w : w - z); }
  D = Math.max(D * 1.12, 10); flyTo({ eye: mad(c, f, -D), target: c }, ms);
}
// Viewing directions of the standard views.
const VIEWS = { iso: [-.55, .75, -.5], top: [0, 1e-4, -1], bottom: [0, 1e-4, 1], front: [0, 1, 0], back: [0, -1, 0], left: [1, 0, 0], right: [-1, 0, 0] };

// ───────────────────────── tools ─────────────────────────
const T = {};
// Put the current tool away (dropping any unfinished step) and pick up another.
function setTool(n, arg) {
  if (!T[n]) return; tool?.off?.(); abort(); tool = T[n]; toolName = n; resetInf(); M.hover = null; setVcb(tool.label || '', ''); tool.on?.(arg); over.style.cursor = tool.cursor || 'crosshair'; setHint(hintOf()); toolChanged(); redraw(); reover();
}
const hintOf = () => typeof tool.hint === 'function' ? tool.hint() : tool.hint || '';
const setN = (t, i) => { t.n = t.n === AX[i] ? null : AX[i]; toast(t.n ? `Drawing plane locked across the ${AXN[i].toLowerCase()} axis` : 'Drawing plane unlocked'); };
// drawing plane for flat shapes: locked by arrow key, else the face under the first click, else the ground (or the wall facing us)
const autoN = q => q?.n && (q.hit || q.t === 'face') ? q.n : Math.abs(dot(mats.f, AX[2])) > .12 ? AX[2] : Math.abs(dot(mats.f, AX[0])) > Math.abs(dot(mats.f, AX[1])) ? AX[0] : AX[1];
const SNAPPED = new Set(['end', 'mid', 'pt', 'edge', 'lock']);
function onPlaneAt(e, a, n) { // cursor → point in the plane through a, honouring snaps
  const q = infer(e.x, e.y, { from: a, plane: { p: a, n }, plain: true, offFace: true }); const snapd = SNAPPED.has(q.t);
  return { q, snapd, p: snapd ? mad(q.p, n, dot(sub(a, q.p), n)) : planeRay(a, n, rayAt(e.x, e.y)) || a };
}

T.select = {
  name: 'Select', key: 'Space', cursor: 'default', hint: 'Click to select. Shift adds or removes, Ctrl or Option only adds, both together only remove. Drag right for a window, left for a crossing box. Double-click a group to go inside.',
  down(e) { this.a = e; this.box = null; },
  move(e) { if (this.a) { this.box = Math.hypot(e.x - this.a.x, e.y - this.a.y) > 5 ? e : null; reover(); } },
  up(e) {
    const a = this.a; this.a = null; if (!a) return; const add_ = e.shift || e.ctrl, mix = l => { const s = new Set(M.sel); for (const x of l) e.ctrl ? (e.shift ? s.delete(x) : s.add(x)) : s.has(x) ? s.delete(x) : s.add(x); select(s); };
    if (this.box) { const l = this.inBox(a, e); this.box = null; return add_ ? mix(l) : select(l); }
    const { ent, outside } = pick(e.x, e.y);
    if (!ent) { if (M.path.length && !add_ && (outside || !M.sel.size)) return leaveGroup(); return add_ || select([]); }
    if (e.n === 2 && !(e.shift && e.ctrl)) {
      if (ent.k === 'i') return enterGroup(ent); if (ent.k === 'a' && ent.t !== 'sec') return editNote(ent); if (ent.k === 'a') { M.section = M.section === ent ? null : ent; return redraw(); }
      if (ent.k === 'f') return select([...(add_ ? M.sel : []), ent, ...ent.es]); if (ent.k === 'e') return select([...(add_ ? M.sel : []), ent, ...ent.f]);
    }
    if (e.n >= 3 && (ent.k === 'f' || ent.k === 'e')) return select(connected(ent));
    const l = ent.k === 'e' && ent.curve ? [...ctxD().E].filter(x => x.curve === ent.curve) : [ent];
    add_ ? mix(l) : select(l);
  },
  inBox(a, b) {
    const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y), win = b.x > a.x, { S, es } = snapData(), front = i => cam.ortho || S[i * 3 + 2] > 1, inn = i => front(i) && S[i * 3] >= x0 && S[i * 3] <= x1 && S[i * 3 + 1] >= y0 && S[i * 3 + 1] <= y1;
    // Where the end i of an edge shows on screen. An end behind the camera is first brought forward along
    // the edge; in parallel projection nothing is behind.
    const end = (i, j) => { if (front(i)) return [S[i * 3], S[i * 3 + 1]]; const a = S[i * 3 + 2], b = S[j * 3 + 2]; return toScreen(lerp(wpt(i), wpt(j), (1 - a) / (b - a))); };
    const cut = (i, j) => { if (!front(i) && !front(j)) return false; let t0 = 0, t1 = 1; const p = end(i, j), q = end(j, i), d = [q[0] - p[0], q[1] - p[1]]; for (const [k, lo, hi] of [[0, x0, x1], [1, y0, y1]]) { if (Math.abs(d[k]) < 1e-9) { if (p[k] < lo || p[k] > hi) return false; continue; } let s = (lo - p[k]) / d[k], t = (hi - p[k]) / d[k]; if (s > t) [s, t] = [t, s]; t0 = Math.max(t0, s); t1 = Math.min(t1, t); } return t0 <= t1; };
    const ok = new Set(), part = new Set(), kids = new Map();
    for (const e of es) { const all = inn(e.a) && inn(e.b), any = all || cut(e.a, e.b); if (e.act) { if (all) ok.add(e.e); if (any) part.add(e.e); } else if (e.child) { const k = kids.get(e.child) || { all: true, any: false }; k.all &&= all; k.any ||= any; kids.set(e.child, k); } }
    const out = [...(win ? ok : part)]; for (const f of ctxD().F) if (visible(f) && (win ? f.es.every(e => ok.has(e)) : f.es.some(e => part.has(e)))) out.push(f); for (const [i, k] of kids) if (win ? k.all : k.any) out.push(i);
    const w = ctxM(); for (const g of [...ctxD().G, ...ctxD().A]) if (visible(g) && !g.dir && g.t !== 'sec') { const s = toScreen(M4.pt(w, g.p)); if ((cam.ortho || s[2] > 0) && s[0] >= x0 && s[0] <= x1 && s[1] >= y0 && s[1] <= y1) out.push(g); }
    return out;
  },
  draw() { if (!this.box) return; const a = this.a, b = this.box, win = b.x > a.x; ov.strokeStyle = '#008f99'; ov.fillStyle = 'rgba(0,143,153,.08)'; ov.lineWidth = 1; ov.setLineDash(win ? [] : [5, 4]); ov.fillRect(a.x, a.y, b.x - a.x, b.y - a.y); ov.strokeRect(a.x + .5, a.y + .5, b.x - a.x, b.y - a.y); ov.setLineDash([]); },
  cancel() { this.a = this.box = null; if (!M.sel.size && M.path.length) leaveGroup(); else select([]); },
};
// Everything reachable from an edge or face through shared edges and corners.
function connected(x) { const seenE = new Set(), st = x.k === 'e' ? [x] : [...x.es], F = new Set(); while (st.length) { const e = st.pop(); if (seenE.has(e)) continue; seenE.add(e); for (const f of e.f) { F.add(f); st.push(...f.es); } st.push(...e.a.e, ...e.b.e); } return [...seenE, ...F].filter(visible); }

// "[x,y,z]" is a point on the drawing axes, "<x,y,z>" a step from the current point.
const parsePt = s => { const m = s.match(/^\s*([\[<])(.+)[\]>]\s*$/); if (!m) return null; const v = splitVals(m[2]).map(parseLen); return v.length === 3 && v.every(isFinite) ? { v: m[1] === '<' ? dirAx(v) : fromAx(v), rel: m[1] === '<' } : null; };
T.line = {
  name: 'Line', key: 'L', label: 'Length', hint: () => T.line.a ? 'Click the end point, or type a length. Hold Shift to lock the direction, arrow keys lock an axis.' : 'Click the start point.',
  on() { this.a = null; }, cancel() { this.a = null; inf.lock = null; },
  from() { return this.a; },
  move(e) { this.q = infer(e.x, e.y, { from: this.a }); if (this.a) setVcb('Length', fmt(dist(this.a, this.q.p))); },
  click() { if (!this.a) { this.a = this.q.p; inf.lock = null; } else this.put(this.q.p); setHint(hintOf()); },
  put(p) {
    const a = this.a; if (dist(a, p) < EPS) return; const was = findV(ctxD(), loc(p));
    const r = attempt('Line', d => drawSegs(d, [{ p: loc(a), q: loc(p) }], vdir())); inf.lock = null; if (!r) return; this.a = was && r.made.length ? null : p;
  },
  enter(s) { const c = parsePt(s); if (c) { const p = c.rel && this.a ? add(this.a, c.v) : c.v; if (this.a) this.put(p); else this.a = p; return true; } const l = parseLen(s); if (!this.a || !isFinite(l) || !this.q) return false; const d = sub(this.q.p, this.a); if (len(d) < EPS) return false; this.put(mad(this.a, norm(d), l)); return true; },
  draw() { const q = this.q; if (!q) return; if (this.a) line2(this.a, q.p, q.line ? q.col : axCol(norm(sub(q.p, this.a))), q.line ? 2 : 1.3); mark(q); },
};
// Rectangle: two opposite corners. f is the plane found under the first click, n a plane chosen with
// the arrow keys, r the current rectangle { a, u, w, x, y }.
T.rect = {
  name: 'Rectangle', key: 'R', label: 'Dimensions', hint: () => T.rect.a ? 'Click the opposite corner, or type width,height. Arrow keys turn the rectangle upright.' : 'Click the first corner.',
  on() { this.a = this.n = this.f = null; }, cancel() { this.a = this.n = null; }, arrow(i) { setN(this, i); },
  move(e) {
    if (!this.a) { this.q = infer(e.x, e.y); return; }
    let n = this.n || this.f || autoN(null); let { q, snapd, p } = onPlaneAt(e, this.a, n);
    // A snap outside the drawing plane tips the rectangle up to reach it.
    if (snapd && !this.n) { const d = sub(q.p, this.a); if (Math.abs(dot(d, n)) > EPS) { const i = [2, 0, 1].find(i => Math.abs(dot(d, AX[i])) < EPS); if (i !== undefined) { n = AX[i]; p = q.p; } } }
    const [u, w] = axb(n), d = sub(p, this.a), px = pxAt(p); let x = dot(d, u), y = dot(d, w), label = '';
    if (!snapd) { x = niceLen(x, px); y = niceLen(y, px); const sx = Math.sign(x) || 1, sy = Math.sign(y) || 1, X = Math.abs(x), Y = Math.abs(y), G = 1.618034; if (Math.abs(X - Y) < px * 6) { y = sy * X; label = 'Square'; } else if (Math.abs(X - Y * G) < px * 5) { y = sy * X / G; label = 'Golden section'; } else if (Math.abs(Y - X * G) < px * 5) { x = sx * Y / G; label = 'Golden section'; } }
    this.r = { a: this.a, u, w, x, y }; this.q = { ...q, p: add(this.a, add(mul(u, x), mul(w, y))), label: label || (snapd ? q.label : ''), t: snapd ? q.t : label ? 'pt' : '', src: snapd && dist(q.p, p) > EPS ? q.p : null }; setVcb('Dimensions', fmt(Math.abs(x)) + ', ' + fmt(Math.abs(y)));
  },
  click(e) { if (!this.a) { this.a = this.q.p; this.f = autoN(this.q); inf.lock = null; this.move(e); } else this.put(this.r); setHint(hintOf()); },
  put(r) { if (Math.abs(r.x) < EPS || Math.abs(r.y) < EPS) return; const c = this.pts(r); if (attempt('Rectangle', d => drawSegs(d, c.map((p, i) => ({ p: loc(p), q: loc(c[(i + 1) % 4]) })), vdir()))) this.last = r; this.a = null; },
  pts: r => [r.a, mad(r.a, r.u, r.x), add(mad(r.a, r.u, r.x), mul(r.w, r.y)), mad(r.a, r.w, r.y)],
  enter(s) { const v = splitVals(s).map(parseLen), r = this.a ? this.r : this.last; if (!r || v.some(x => !isFinite(x)) || !v.length) return false; const n = { ...r, x: (Math.sign(r.x) || 1) * v[0], y: (Math.sign(r.y) || 1) * (v[1] ?? v[0]) }; if (!this.a) { if (J.done.at(-1)?.label !== 'Rectangle') return false; doUndo(); } this.put(n); return true; },
  draw() { if (this.a && this.r) { const c = this.pts(this.r); poly2(c, '#222', 1.3); if (this.q.label === 'Square' || this.q.label === 'Golden section') line2(c[0], c[2], '#666', 1, [3, 4]); } mark(this.q); },
};
// n points on a circle round c, in the plane of u and w.
const ring = (c, u, w, r, n) => Array.from({ length: n }, (_, i) => { const a = i / n * 2 * Math.PI; return add(c, add(mul(u, Math.cos(a) * r), mul(w, Math.sin(a) * r))); });
// Circle and Polygon are the same tool; only the circle marks its edges as one soft curve.
const mkRound = (name, key, n0, soft) => ({
  name, key, n0, label: 'Radius', on() { this.a = this.n = this.f = null; }, cancel() { this.a = this.n = null; }, arrow(i) { setN(this, i); }, hint() { return this.a ? `Click to set the radius, or type it. Type ${this.n0}s to change the number of sides.` : `Click the center. Arrow keys choose the plane. ${this.n0} sides now; type e.g. 12s to change.`; },
  move(e) {
    if (!this.a) { this.q = infer(e.x, e.y); this.g = this.n || autoN(this.q); setVcb('Sides', this.n0 + 's'); return; }
    const n = this.n || this.f, { q, snapd, p } = onPlaneAt(e, this.a, n); let r = dist(p, this.a), u = r > EPS ? norm(sub(p, this.a)) : basis(n)[0]; if (!snapd) { r = niceLen(r, pxAt(p)); const [a, b] = basis(n), an = Math.round(Math.atan2(dot(u, b), dot(u, a)) / (Math.PI / 12)) * Math.PI / 12; u = add(mul(a, Math.cos(an)), mul(b, Math.sin(an))); }
    this.r = { c: this.a, n, u, r }; this.q = { ...q, p: mad(this.a, u, r), t: snapd ? q.t : '', label: snapd ? q.label : '', src: null }; setVcb('Radius', fmt(r));
  },
  click(e) { if (!this.a) { this.a = this.q.p; this.f = this.n || autoN(this.q); inf.lock = null; this.move(e); } else this.put(this.r); setHint(hintOf()); },
  put(r) { if (r.r < EPS * 5) return; const P = ring(r.c, r.u, cross(r.n, r.u), r.r, this.n0), curve = soft ? { c: loc(r.c), r: r.r } : null; if (attempt(name, d => drawSegs(d, P.map((p, i) => ({ p: loc(p), q: loc(P[(i + 1) % P.length]), curve })), vdir()))) this.last = r; this.a = null; },
  enter(s) { const m = s.match(/^\s*(\d+)\s*s\s*$/i); if (m) { this.n0 = Math.max(3, Math.min(360, +m[1])); if (!this.a && this.last && J.done.at(-1)?.label === name) { doUndo(); this.put(this.last); } setHint(hintOf()); return true; } const l = parseLen(s), r = this.a ? this.r : this.last; if (!r || !(l > 0)) return false; if (!this.a) { if (J.done.at(-1)?.label !== name) return false; doUndo(); } this.put({ ...r, r: l }); return true; },
  draw() { if (this.a && this.r) { poly2(ring(this.r.c, this.r.u, cross(this.r.n, this.r.u), Math.max(this.r.r, EPS), this.n0), axCol(this.r.n), 1.3); line2(this.a, this.q.p, '#666', 1, [3, 4]); } else if (this.q) poly2(ring(this.q.p, basis(this.g)[0], basis(this.g)[1], pxAt(this.q.p) * 14, this.n0), axCol(this.g), 1); mark(this.q); },
});
T.circle = mkRound('Circle', 'C', 24, true); T.polygon = mkRound('Polygon', 'G', 6, false);
function arcPts(a, b, n, h, k) { // k segments bulging h to the left of a→b (seen against n)
  const c = dist(a, b), m = lerp(a, b, .5), side = norm(cross(n, sub(b, a))); if (Math.abs(h) < EPS) return { P: [a, b], r: 0, c: m };
  const r = (c * c / 4 + h * h) / (2 * Math.abs(h)), s = Math.sign(h), o = mad(m, side, h - s * r), v = sub(a, o), w = sub(b, o); let t = Math.acos(Math.max(-1, Math.min(1, dot(v, w) / r / r))); if (Math.abs(h) > c / 2) t = 2 * Math.PI - t;
  const P = [a]; for (let i = 1; i < k; i++) P.push(add(o, M4.dir(M4.rot([0, 0, 0], n, -s * t * i / k), v))); P.push(b); return { P, r, c: o };
}
// Arc: two ends, then the bulge. pn is its plane, k the number of segments, and tan the bulges that
// would continue a touching edge smoothly.
T.arc = {
  name: 'Arc', key: 'A', label: 'Length', k: 12, hint: () => !T.arc.a ? 'Click one end of the arc.' : !T.arc.b ? 'Click the other end, or type the chord length.' : 'Pull out the bulge and click, or type it (add r for a radius, e.g. 500r).',
  on() { this.a = this.b = this.n = null; }, cancel() { this.a = this.b = null; }, arrow(i) { setN(this, i); }, from() { return this.b ? null : this.a; },
  move(e) {
    if (!this.a) { this.q = infer(e.x, e.y); return; }
    if (!this.b) { const n = this.n || this.f; this.q = infer(e.x, e.y, { from: this.a, plane: { p: this.a, n } }); setVcb('Length', fmt(dist(this.a, this.q.p))); return; }
    const n = this.pn, { q, snapd, p } = onPlaneAt(e, this.b, n), c = dist(this.a, this.b), side = norm(cross(n, sub(this.b, this.a))); let h = dot(sub(p, this.a), side), label = ''; const px = pxAt(p);
    if (!snapd) { h = niceLen(h, px); if (Math.abs(Math.abs(h) - c / 2) < px * 7) { h = Math.sign(h) * c / 2; label = 'Half circle'; } for (const t of this.tan) if (Math.abs(h - t) < px * 7) { h = t; label = 'Tangent to edge'; } }
    this.h = h; this.q = { ...q, p: mad(lerp(this.a, this.b, .5), side, h), label: label || q.label, t: label ? 'pt' : '', col: label ? COL.mid : q.col, src: null }; setVcb('Bulge', fmt(Math.abs(h)));
  },
  // The second end is set: choose a plane containing both ends and find tangent bulges.
  setB(p) {
    this.b = p; const ab = sub(p, this.a); let n = this.n || this.f; if (Math.abs(dot(norm(ab), n)) > 1e-6) n = Math.abs(dot(norm(ab), [0, 0, 1])) < 1e-6 ? [0, 0, 1] : norm(cross(ab, Math.abs(norm(ab)[2]) > .9 ? mats.r : cross([0, 0, 1], ab))); this.pn = n; this.tan = []; const side = norm(cross(n, ab)), c = len(ab), ud = norm(ab);
    for (const [end, s] of [[this.a, 1], [p, -1]]) { const v = findV(ctxD(), loc(end)); if (v) for (const e of v.e) { const t = norm(M4.dir(ctxM(), sub(v.p, other(e, v).p))); if (Math.abs(dot(t, n)) > 1e-4) continue; const an = Math.atan2(dot(t, side), dot(t, ud) * s); if (Math.abs(an) > .02 && Math.abs(an) < 3.1) this.tan.push(c / 2 * Math.tan(an / 2)); } }
  },
  click() { if (!this.a) { this.a = this.q.p; this.f = autoN(this.q); inf.lock = null; } else if (!this.b) { if (dist(this.a, this.q.p) > EPS) this.setB(this.q.p); } else this.put(this.h); setHint(hintOf()); },
  put(h) { const { P, r, c } = arcPts(this.a, this.b, this.pn, h, this.k), curve = { c: r ? loc(c) : null, r }, S = { a: this.a, b: this.b, pn: this.pn, h }; if (attempt('Arc', d => drawSegs(d, P.slice(1).map((p, i) => ({ p: loc(P[i]), q: loc(p), curve })), vdir()))) this.last = S; this.a = this.b = null; },
  enter(s) {
    let m = s.match(/^\s*(\d+)\s*s\s*$/i); if (m) { this.k = Math.max(2, Math.min(200, +m[1])); if (!this.a && this.last && J.done.at(-1)?.label === 'Arc') { doUndo(); Object.assign(this, this.last); this.put(this.last.h); } return true; }
    m = s.match(/^(.+)r\s*$/i); const l = parseLen(m ? m[1] : s); if (!isFinite(l)) return false; if (this.a && !this.b) { const d = sub(this.q.p, this.a); if (len(d) < EPS) return false; this.setB(mad(this.a, norm(d), l)); setHint(hintOf()); return true; }
    if (!this.a) { if (!this.last || J.done.at(-1)?.label !== 'Arc') return false; doUndo(); Object.assign(this, this.last); } const c = dist(this.a, this.b), sg = Math.sign(this.h) || 1; let h = l; if (m) { if (l < c / 2) { toast('That radius is too small for this chord.'); return true; } h = l - Math.sqrt(l * l - c * c / 4); } this.put(sg * h); return true;
  },
  draw() { if (this.a && !this.b) line2(this.a, this.q.p, this.q.line ? this.q.col : '#222', 1.3); if (this.b) { poly2(arcPts(this.a, this.b, this.pn, this.h || 0, this.k).P, '#222', 1.5, false); line2(this.a, this.b, '#888', 1, [3, 4]); } mark(this.q); },
};
// Freehand: a new point every 7 pixels, kept as one curve.
T.free = {
  name: 'Freehand', hint: 'Hold the button and draw. Finish near the start to close the shape.', drag: true, on() { this.P = null; }, cancel() { this.P = null; },
  move(e) { if (!this.P) { this.q = infer(e.x, e.y); return; } const p = planeRay(this.P[0], this.n, rayAt(e.x, e.y)); if (p && Math.hypot(e.x - this.l.x, e.y - this.l.y) > 7) { this.P.push(p); this.l = e; } reover(); },
  down(e) { this.P = [this.q.p]; this.n = autoN(this.q); this.l = e; },
  up(e) { const P = this.P; this.P = null; if (!P || P.length < 3) return; const c = Math.hypot(toScreen(P[0])[0] - e.x, toScreen(P[0])[1] - e.y) < 14, curve = { c: null, r: 0 }; if (c) P.push(P[0]); attempt('Freehand', d => drawSegs(d, P.slice(1).map((p, i) => ({ p: loc(P[i]), q: loc(p), curve })), vdir())); },
  draw() { this.P ? poly2(this.P, '#222', 1.5, false) : mark(this.q); },
};
// Eraser: collects what the cursor passes over, then acts on all of it when released.
T.erase = {
  name: 'Eraser', key: 'E', cursor: 'cell', drag: true, hint: 'Click or drag over edges to erase them. Shift hides instead, Ctrl or Option softens, both together unsoften.', on() { this.s = null; }, cancel() { this.s = null; select([]); },
  down(e) { this.s = new Set(); this.p = e; this.move(e); },
  move(e) { if (!this.s) return; const n = Math.max(1, Math.ceil(Math.hypot(e.x - this.p.x, e.y - this.p.y) / 5)); for (let i = 1; i <= n; i++) { const { ent } = pick(this.p.x + (e.x - this.p.x) * i / n, this.p.y + (e.y - this.p.y) * i / n); if (ent && ent.k !== 'f') this.s.add(ent); } this.p = e; if (this.s.size) select(this.s); },
  up(e) { const l = [...(this.s || [])]; this.s = null; M.sel.clear(); const soft = (n, on) => attempt(n, d => { l.forEach(x => { if (x.k === 'e') { setP(d, x, 'soft', on); setP(d, x, 'smooth', on); } }); }); if (l.length) e.shift && e.ctrl ? soft('Unsoften', false) : e.shift ? attempt('Hide', d => { l.forEach(x => setP(d, x, 'hid', true)); }) : e.ctrl ? soft('Soften', true) : attempt('Erase', d => eraseEnts(d, l)); redraw(); },
};
// Paint bucket: mat is the chosen material. Faces seen from behind are painted on the back.
T.paint = {
  name: 'Paint bucket', key: 'B', mat: 9, hint: () => `Click a face to paint it. Shift: every matching face. ${mac ? 'Option' : 'Ctrl'}: matching faces next to it, add Shift for the whole object. ${mac ? '⌘' : 'Alt'} picks up a color.`, on() { openWin('materials'); },
  move(e) { const h = pick(e.x, e.y, { face: true }).ent; if (h !== M.hover) { M.hover = h?.k === 'f' ? h : null; redraw(); } },
  click(e) {
    const { ent, hit } = pick(e.x, e.y, { face: true }); if (!ent) return; const back = hit && dot(hit.n, sub(hit.p, cam.eye)) > 0 && !cam.ortho || hit && cam.ortho && dot(hit.n, mats.f) > 0, k = ent.k === 'f' && back ? 'back' : 'mat', m = this.mat;
    if (e.cmd) { this.mat = ent.k === 'f' ? ent[k] : ent.mat || hit.f.mat; changedSel(); return; }
    attempt('Paint', d => { if (e.opt && ent.k === 'f') { const o = ent[k], ok = f => f[k] === o, S = new Set([ent]), st = [ent]; if (e.shift) connected(ent).forEach(f => { if (f.k === 'f' && ok(f)) S.add(f); }); else while (st.length) for (const x of st.pop().es) for (const f of x.f) if (!S.has(f) && ok(f)) { S.add(f); st.push(f); } for (const f of S) setP(d, f, k, m); } else if (e.shift && ent.k === 'f') { const o = ent[k]; for (const d of new Set([M.root, ...usedDefs().keys()])) for (const f of d.F) for (const q of ['mat', 'back']) if (f[q] === o && (q === k || o)) setP(d, f, q, m); } else if (M.sel.has(ent)) { for (const x of M.sel) if (x.k === 'f' || x.k === 'i') setP(d, x, x.k === 'f' ? k : 'mat', m); } else setP(d, ent, k, m); });
  }, off() { M.hover = null; },
};
// Push/Pull: f is the face, n and g its normal and the grabbed point, k the scale of the surrounding
// group, lim how far in it can go, keep whether the old face stays.
T.push = {
  name: 'Push/Pull', key: 'P', label: 'Distance', cursor: 'pointer', hint: () => T.push.f ? 'Move to set the depth and click, or type it. Ctrl or Option leaves the starting face in place.' : 'Click a face to push or pull it. Double-click repeats the last depth.',
  on() { this.f = null; }, off() { M.hover = null; }, cancel() { abort(); this.f = null; M.hover = null; redraw(); }, toggle() { if (this.f) { this.keep = !this.keep; toast(this.keep ? 'Keeping the starting face' : 'Not keeping the starting face'); } },
  move(e) {
    if (!this.f) { const h = pick(e.x, e.y, { face: true }), f = h.ent?.k === 'f' ? h.ent : null; this.hit = h.hit; this.q = null; if (f !== M.hover) { M.hover = f; redraw(); } this.blocked = h.ent?.k === 'i'; return; }
    if (J.cur) rollback(); const q = infer(e.x, e.y, { quiet: true, skip: c => c.v && this.own.has(c.v.v) || c.e && c.e.e && this.f.es.includes(c.e.e) }), g = q.t === 'end' || q.t === 'mid' || q.t === 'pt' || q.t === 'edge';
    let h; if (g) { h = dot(sub(q.p, this.g), this.n); this.q = { ...q }; } else { const p = lineRay(this.g, this.n, rayAt(e.x, e.y)); h = p ? niceLen(dot(sub(p, this.g), this.n), pxAt(p)) : 0; this.q = null; }
    this.apply(h);
  },
  apply(h) { const H = Math.max(h, -this.lim); this.h = H; setVcb('Distance', fmt(H)); if (H !== h) setHint('The face stops at the far side. Click to cut right through.'); if (Math.abs(H) > EPS) preview(d => { pushPull(d, this.f, H / this.k, this.keep); }); else redraw(); },
  click(e) {
    if (!this.f) {
      const f = M.hover; if (!f) { if (this.blocked) toast('That face is inside a group. Double-click it with Select to edit it.'); return; }
      if (e.n === 2 && this.lastH && this.redo) { return; }
      this.f = f; this.keep = false; const w = ctxM(), v = M4.dir(w, plane(f).n); this.k = len(v); this.n = norm(v); this.g = this.hit.p; this.lim = pushLimit(ctxD(), f) * this.k; this.own = new Set(f.loops.flat()); this.h = 0; M.hover = null; setHint(hintOf()); return;
    }
    let h = this.h; if (e.n === 2 && Math.abs(h) < EPS && this.lastH) h = Math.max(this.lastH, -this.lim); this.put(h);
  },
  put(h) { if (J.cur) abort(); const f = this.f, S = { f, k: this.k, keep: this.keep, lim: this.lim, n: this.n, g: this.g }; this.f = null; if (Math.abs(h) > EPS && attempt('Push/Pull', d => { pushPull(d, f, h / S.k, S.keep); })) { this.last = S; this.lastH = h; } setHint(hintOf()); redraw(); },
  enter(s) { const l = parseLen(s); if (!isFinite(l)) return false; if (this.f) { this.put(Math.max(this.h < 0 && l > 0 && !/^\s*\+/.test(s) ? -l : l, -this.lim)); return true; } if (!this.last || J.done.at(-1)?.label !== 'Push/Pull') return false; const h = this.lastH < 0 && l > 0 ? -l : l; doUndo(); Object.assign(this, this.last); this.put(Math.max(h, -this.lim)); return true; },
  draw() { if (this.f && this.q) mark(this.q); },
};
// Move, Rotate and Scale share picking, copying and arrays
// What to work on: the unlocked part of the selection, else whatever is under the cursor.
const grab = e => { if (M.sel.size) { const l = [...M.sel].filter(x => !x.lock); if (!l.length) toast('This is locked. Right-click it and choose Unlock first.'); return l; } const v = infer(e.x, e.y, { quiet: true }); if (v.t === 'end' && v.v?.act) return [v.v.v]; const p = pick(e.x, e.y).ent; return p ? p.k === 'e' && p.curve ? [...ctxD().E].filter(x => x.curve === p.curve) : [p] : []; };
// "x5" or "5x" makes a row; "/5" divides the distance.
const arrayOf = s => { let m = s.match(/^\s*(?:[x×*]\s*(\d+)|(\d+)\s*[x×*])\s*$/i); if (m) return { n: +(m[1] || m[2]), div: false }; m = s.match(/^\s*(?:\/\s*(\d+)|(\d+)\s*\/)\s*$/); return m ? { n: +(m[1] || m[2]), div: true } : null; };
const mover = {
  copy: false, toggle() { this.copy = !this.copy; toast(this.copy ? 'Copy on' : 'Copy off'); if (this.live) this.redo?.(); },
  stop() { abort(); this.a = null; this.ents = null; this.live = false; this.copy = false; M.hover = null; redraw(); }, cancel() { if (this.fresh) { this.stop(); this.fresh = this.unpack = null; undo(); J.undone.pop(); cleanState(); changed(); setTool('select'); return; } this.stop(); this.reset?.(); },
  run(name, mk, cnt = 1, div = false) { // mk(t) → matrix for fraction t of the motion
    const ents = this.ents, copy = this.copy; if (J.cur) abort(); let made; const ms = copy ? Array.from({ length: cnt }, (_, i) => mk(div ? (i + 1) / cnt : i + 1)) : null;
    const ok = attempt(name, d => { if (copy) made = copyEnts(d, ents, ms); else xfEnts(d, ents, mk(1)); }); if (ok) this.last = { name, mk, ents, copy, had: M.sel.size > 0 }; if (ok && copy) select(made.filter(x => x.k !== 'v')); else if (ok && this.keepSel) select(ents.filter(alive)); if (ok && this.unpack) { const i = this.unpack; let r = []; attempt('Explode', d => { r = explode(d, i); }); select(r.filter(alive)); mergeSteps(3, 'Paste'); } else if (ok && this.fresh) mergeSteps(2, 'Paste'); this.unpack = this.fresh = null; this.live = false; this.a = null; this.copy = false; return ok;
  },
  again(s) { const a = arrayOf(s), l = this.last; if (!a || !l || !l.copy || a.n < 1 || a.n > 500 || J.done.at(-1)?.label !== l.name) return false; doUndo(); this.ents = l.ents; this.copy = true; this.run(l.name, l.mk, a.n, a.div); this.stop(); return true; },
};
// Move: a is the point held, v the current movement, own the moving vertices and edges, which must not
// snap to themselves.
T.move = {
  ...mover, name: 'Move', key: 'M', label: 'Distance', cursor: 'move', hint: () => T.move.a ? 'Click where it should go, or type a distance. Ctrl or Option makes a copy.' : 'Click a point to pick up from. After a copy, type x5 or /5 for a row of them.',
  on(ents) { this.stop(); if (ents) { this.ents = ents.list; this.a = ents.at; this.fresh = ents.list; this.live = true; } }, off() { this.stop(); this.settle(); }, from() { return this.a; },
  move(e) {
    if (!this.a) { this.q = infer(e.x, e.y); if (!M.sel.size) { const g = grab(e); M.hover = g[0]?.k === 'f' ? g[0] : null; redraw(); } return; }
    if (J.cur) rollback(); this.q = infer(e.x, e.y, { from: this.a, skip: c => c.v && this.own?.has(c.v.v) || c.e && this.own?.has(c.e.e) }); this.redo();
  },
  redo() { if (J.cur) rollback(); const v = sub(this.q.p, this.a), copy = this.copy, m = M4.move(v); this.v = v; setVcb('Distance', fmt(len(v))); if (len(v) > EPS) preview(d => { copy ? copyEnts(d, this.ents, [m]) : xfEnts(d, this.ents, m, false); }); else redraw(); reover(); },
  click(e) {
    if (!this.a) { const g = grab(e); if (!g.length) return; this.keepSel = M.sel.size > 0; this.ents = g; this.a = this.q.p; this.live = true; M.hover = null; inf.lock = null; this.own = new Set(); const c = closure(g.filter(x => x.k !== 'v')); if (g[0].k === 'i' || g[0].k !== 'v') { for (const v of c.V) this.own.add(v); for (const x of c.E) this.own.add(x); } if (g[0].k === 'v') { this.own.add(g[0]); } }
    else this.put(sub(this.q.p, this.a)); setHint(hintOf());
  },
  // Something pasted was left where it is, without a final click: unpack it there, as the same undo step.
  settle() { const i = this.unpack, own = J.done.at(-1) === this.step; this.unpack = this.fresh = this.step = null; if (!i || !ctxD().I.has(i)) return; let r = []; if (attempt('Explode', d => { r = explode(d, i); })) { select(r.filter(alive)); if (own) mergeSteps(2, 'Paste'); } },
  put(v) { if (len(v) > EPS || this.fresh) this.run('Move', t => M4.move(mul(v, t))); else this.stop(); inf.lock = null; },
  enter(s) { if (!this.a) { if (this.again(s)) return true; const l = parseLen(s), p = this.last; if (!isFinite(l) || !p || !this.dir || J.done.at(-1)?.label !== 'Move') return false; doUndo(); this.ents = p.ents; this.copy = p.copy; const d = this.dir; this.run('Move', t => M4.move(mul(d, l * t))); return true; } const c = parsePt(s); if (c) { this.put(c.rel ? c.v : sub(c.v, this.a)); return true; } const l = parseLen(s); if (!isFinite(l) || !this.v || len(this.v) < EPS) return false; this.put(mul(norm(this.v), l)); return true; },
  draw() { if (!this.q) return; if (this.a) { if (this.v && len(this.v) > EPS) this.dir = norm(this.v); line2(this.a, this.q.p, this.q.line ? this.q.col : '#444', 1.3, [4, 3]); } mark(this.q); },
};
// Signed angle from u to v, seen against n.
const angleIn = (n, u, v) => Math.atan2(dot(cross(u, v), n), dot(u, v));
function spinMove(t, e, name) { // shared by Rotate and Protractor: centre → baseline → angle
  if (!t.c) { t.q = infer(e.x, e.y); t.g = t.n || autoN(t.q); return null; }
  const { q, snapd, p } = onPlaneAt(e, t.c, t.pn); t.q = { ...q, p, t: snapd ? q.t : '', label: snapd ? q.label : '', src: null }; const v = sub(p, t.c); if (len(v) < EPS) return null; const s = toScreen(t.c), far = Math.hypot(s[0] - e.x, s[1] - e.y);
  if (!t.u) { let u = norm(v); if (!snapd && far < 110) { const b = basis(t.pn), a = Math.round(angleIn(t.pn, b[0], u) / (Math.PI / 12)) * Math.PI / 12; u = add(mul(b[0], Math.cos(a)), mul(b[1], Math.sin(a))); } t.pu = u; return null; }
  let a = angleIn(t.pn, t.u, norm(v)); if (!snapd) { const st = far < 110 ? 15 : M.snapLen ? 1 : .1; a = Math.round(a * 180 / Math.PI / st) * st * Math.PI / 180; } t.ang = a; setVcb('Angle', trimN(a * 180 / Math.PI, 2) + '°'); return a;
}
// Degrees, or a slope such as 6:12 (rise : run).
const parseAng = s => { const m = s.match(/^\s*(-?[\d.]+)\s*:\s*([\d.]+)\s*$/); return m ? Math.atan2(+m[1], +m[2]) : /^\s*-?[\d.]+\s*°?\s*$/.test(s) ? parseFloat(s) * Math.PI / 180 : NaN; };
const spinDraw = t => { if (!t.q) return; const c = t.c || t.q.p, n = t.c ? t.pn : t.g, u = t.u || t.pu || basis(n)[0], r = pxAt(c) * 64; protractor(c, n, t.c ? u : basis(n)[0], r); if (t.c) { line2(c, mad(c, u, t.u ? r * 1.5 : dist(c, t.q.p)), '#444', 1, [4, 3]); if (t.u) line2(c, add(c, mul(M4.dir(M4.rot([0, 0, 0], n, t.ang || 0), u), Math.max(r * 1.5, dist(c, t.q.p)))), '#222', 1.3); } mark(t.q); };
// Rotate: c center, pn plane, u the starting direction, ang the angle so far.
T.rotate = {
  ...mover, name: 'Rotate', key: 'Q', label: 'Angle', hint: () => !T.rotate.c ? 'Click the center of rotation. Hover a face, or use arrow keys, to tilt the protractor.' : !T.rotate.u ? 'Click a point to measure the angle from.' : 'Click to set the angle, or type degrees. Ctrl or Option makes a copy.',
  on() { this.stop(); this.reset(); }, off() { this.stop(); this.reset(); }, reset() { this.c = this.u = this.n = this.pu = null; this.ang = 0; }, arrow(i) { if (!this.c) setN(this, i); },
  move(e) { if (J.cur) rollback(); if (!this.c && !M.sel.size) { const g = grab(e); M.hover = g[0]?.k === 'f' ? g[0] : null; redraw(); } if (spinMove(this, e) !== null) this.redo(); },
  redo() { if (J.cur) rollback(); const m = M4.rot(this.c, this.pn, this.ang), copy = this.copy; if (Math.abs(this.ang) > 1e-7) preview(d => { copy ? copyEnts(d, this.ents, [m]) : xfEnts(d, this.ents, m, false); }); else redraw(); reover(); },
  click(e) { if (!this.c) { const g = grab(e); if (!g.length) return toast('Select something first, or click on what you want to turn.'); this.keepSel = M.sel.size > 0; this.ents = g; this.pn = this.g; this.c = this.q.p; M.hover = null; } else if (!this.u) { if (this.pu) { this.u = this.pu; this.live = true; } } else this.put(this.ang); setHint(hintOf()); },
  put(a) { const { c, pn } = this; if (Math.abs(a) > 1e-7) this.run('Rotate', t => M4.rot(c, pn, a * t)); else this.stop(); this.reset(); this.lastA = { c, pn, sg: Math.sign(a) || 1 }; },
  enter(s) { if (!this.u) { if (this.again(s)) return true; const a = parseAng(s), l = this.last, k = this.lastA; if (!isFinite(a) || !l || !k || J.done.at(-1)?.label !== 'Rotate') return false; doUndo(); this.ents = l.ents; this.copy = l.copy; this.run('Rotate', t => M4.rot(k.c, k.pn, k.sg * a * t)); return true; } const a = parseAng(s); if (!isFinite(a)) return false; this.put((this.ang < 0 && a > 0 ? -1 : 1) * a); return true; },
  draw() { spinDraw(this); },
};
// Scale: F is the frame of the box, bb its extents, G the handles, h the one being dragged, at the
// point that stays fixed and ax the axes that change.
T.scale = {
  ...mover, name: 'Scale', key: 'S', label: 'Scale', cursor: 'default', always: true, hint: 'Drag a handle, or type a factor or a size such as 2m. Corners keep proportions; Shift releases them. Ctrl or Option scales about the center.',
  on() { this.stop(); this.h = null; this.frame(); if (!this.F) setHint('Click what you want to scale.'); }, off() { this.stop(); this.F = null; }, reset() { this.h = null; this.frame(); },
  // Set up the box. A single group is scaled along its own axes. Handles sit on a 3 × 3 × 3 grid; flat
  // selections have fewer.
  frame() {
    this.F = null; const l = [...M.sel].filter(x => (x.k !== 'a' || x.t !== 'sec') && !x.lock); if (!l.length) return; const C = ctxM(); let bb = mkBB(), F = C;
    if (l.length === 1 && l[0].k === 'i') { F = M4.mul(C, l[0].m); bb = defBB(l[0].def).slice(); } else { const c = closure(l); for (const v of c.V) bbAdd(bb, v.p); for (const i of c.I) { const b = xfBB(defBB(i.def), i.m); if (b[0] <= b[3]) { bbAdd(bb, b.slice(0, 3)); bbAdd(bb, b.slice(3)); } } }
    if (bb[0] > bb[3]) return; const sz = [0, 1, 2].map(i => bb[i + 3] - bb[i]), G = []; for (let i = 0; i < 27; i++) { const g = [i % 3, Math.floor(i / 3) % 3, Math.floor(i / 9)]; if (i === 13 || g.some((k, a) => sz[a] < EPS && k !== 1)) continue; if (g.every((k, a) => k === 1)) continue; G.push({ g, p: [0, 1, 2].map(a => bb[a] + sz[a] * g[a] / 2) }); }
    this.F = F; this.bb = bb; this.sz = sz; this.G = G; this.ents = l; this.cen = [0, 1, 2].map(a => bb[a] + sz[a] / 2);
  },
  near(e) { let b = 11, r = null; for (const h of this.G) { const s = toScreen(M4.pt(this.F, h.p)), d = Math.hypot(s[0] - e.x, s[1] - e.y); if (d < b) { b = d; r = h; } } return r; },
  move(e) {
    if (!this.F) return; if (!this.h) { const h = this.near(e); if (h !== this.hv) { this.hv = h; reover(); } return; }
    if (J.cur) rollback(); const { F, h } = this, cn = e.ctrl, at = [0, 1, 2].map(a => cn || h.g[a] === 1 ? this.cen[a] : h.g[a] ? this.bb[a] : this.bb[a + 3]), ax = [0, 1, 2].filter(a => h.g[a] !== 1), free = e.shift && ax.length > 1, W = M4.pt(F, h.p), A = M4.pt(F, at); let s = [1, 1, 1]; const I = M4.inv(F);
    if (!free) { const d = sub(W, A), L = len(d), q = infer(e.x, e.y, { quiet: true, plain: true, offFace: true, skip: c => c.v && !c.v.child && this.own.has(c.v.v) || c.e && this.own.has(c.e.e) }); let k; if (q.t === 'end' || q.t === 'mid') k = dot(sub(q.p, A), d) / L / L; else { const p = lineRay(A, d, rayAt(e.x, e.y)) || W; k = dot(sub(p, A), d) / L / L; const px = pxAt(p) / L; k = Math.round(k / .05) * .05 && px < .02 ? Math.round(k / .05) * .05 : Math.round(k * 100) / 100; } if (Math.abs(k) < .001) k = .001; for (const a of ax) s[a] = k; }
    else { const p = planeRay(W, mats.f, rayAt(e.x, e.y)) || W, l = M4.pt(I, p); for (const a of ax) { const k = Math.round((l[a] - at[a]) / (h.p[a] - at[a]) * 20) / 20; s[a] = Math.abs(k) < .001 ? .05 : k; } }
    this.s = s; this.at = at; this.ax = ax; setVcb('Scale', ax.length > 1 && free ? ax.map(a => trimN(s[a], 3)).join(', ') : trimN(s[ax[0]], 3)); const m = this.mat(s); preview(d => xfEnts(d, this.ents, m, false)); reover();
  },
  mat(s, at = this.at) { return M4.mul(this.F, M4.mul(M4.scale(at, s), M4.inv(this.F))); },
  click(e) { if (!this.F) { const { ent } = pick(e.x, e.y); if (ent) { select([ent]); this.frame(); setHint(this.hint); reover(); } return; } if (!this.h) { const h = this.near(e); if (!h) { const { ent } = pick(e.x, e.y); select(ent ? [ent] : []); this.frame(); reover(); return; } this.h = h; this.live = true; this.s = [1, 1, 1]; const c = closure(this.ents); this.own = new Set([...c.V, ...c.E]); this.at = this.cen; this.ax = [0, 1, 2].filter(a => h.g[a] !== 1); } else this.put(this.s); },
  put(s) { const m = this.mat(s); this.keepSel = true; this.lastS = { ax: this.ax, at: this.at, F: this.F, sz: this.sz }; if (s.some(k => Math.abs(k - 1) > 1e-9)) { const i = this.ents.length === 1 && this.ents[0].def?.dyn && this.ents[0]; if (this.run('Scale', () => m) && i) dynFit(i); } else this.stop(); this.h = null; this.frame(); reover(); },
  enter(s) { const len_ = /[a-z'"′″’”]/i.test(s.replace(/x/gi, '')), v = splitVals(s).map(len_ ? parseLen : Number); if (v.some(x => !isFinite(x) || !x)) return false; if (!this.h) { if (!this.lastS || J.done.at(-1)?.label !== 'Scale') return false; doUndo(); Object.assign(this, this.lastS); this.ents = this.last.ents; }
    if (len_) { const ax = v.length === 3 ? [0, 1, 2] : this.ax, L = a => this.sz[a] * len(this.F.slice(a * 4, a * 4 + 3)), one = Math.max(...ax.map(L)); v.forEach((x, i) => { const w = v.length > 1 ? L(ax[i]) : one; v[i] = w > EPS ? x / w : 1; }); } // a size such as 10m: one value sets the longest side
    const k = [1, 1, 1]; if (v.length === 3) this.ax = [0, 1, 2]; this.ax.forEach((a, i) => { k[a] = v[i] ?? v[0]; }); this.put(k); return true; },
  draw() { if (!this.F) return; const m = J.cur && this.h ? M4.mul(this.mat(this.s), this.F) : this.F, bb = this.bb; for (const l of boxLines(bb, m)) line2(l.a.p, l.b.p, '#8a7a2e', 1); for (const h of this.G) { const s = toScreen(M4.pt(m, h.p)), on = h === this.h || h === this.hv, z = on ? 5 : 3.5; ov.fillStyle = on ? '#c0392b' : '#8bb04a'; ov.strokeStyle = '#3c4a1c'; ov.lineWidth = 1; ov.fillRect(s[0] - z, s[1] - z, z * 2, z * 2); ov.strokeRect(s[0] - z, s[1] - z, z * 2, z * 2); } },
};
// Offset: h is negative inwards and positive outwards.
T.offset = {
  name: 'Offset', key: 'F', label: 'Distance', hint: () => T.offset.f ? 'Move in or out and click, or type a distance.' : 'Click a face to offset its outline. Double-click repeats the last distance.',
  on() { this.f = null; }, off() { M.hover = null; }, cancel() { this.f = null; M.hover = null; redraw(); },
  move(e) {
    if (!this.f) { const f = pick(e.x, e.y, { face: true }).ent; const h = f?.k === 'f' ? f : null; if (h !== M.hover) { M.hover = h; redraw(); } return; }
    const w = ctxM(), c = plane(this.f), n = M4.nrm(w, c.n), o = wld(this.f.loops[0][0].p), q = infer(e.x, e.y, { plain: true, offFace: true, plane: { p: o, n }, quiet: true, skip: c => c.v && this.f.loops[0].includes(c.v.v) || c.e && this.f.es.includes(c.e.e) }), sn = q.t === 'end' || q.t === 'mid', p = sn ? mad(q.p, n, dot(sub(o, q.p), n)) : planeRay(o, n, rayAt(e.x, e.y)); if (!p) return;
    const L = this.f.loops[0].map(v => wld(v.p)); let b = Infinity; for (let i = 0; i < L.length; i++) { const a = L[i], d = sub(L[(i + 1) % L.length], a), t = Math.max(0, Math.min(1, dot(sub(p, a), d) / dot(d, d))); b = Math.min(b, dist(p, mad(a, d, t))); }
    const [u, v] = basis(n), ins = inLoop(dot(u, p), dot(v, p), L.map(x => [dot(u, x), dot(v, x)])); this.h = (ins ? -1 : 1) * (sn ? b : niceLen(b, pxAt(p))); this.o = this.calc(this.h); this.q = sn ? q : null; setVcb('Distance', fmt(Math.abs(this.h)));
  },
  calc(h) { const w = ctxM(), L = this.f.loops[0].map(v => wld(v.p)); return offsetLoop(L, M4.nrm(w, plane(this.f).n), h); },
  click(e) { if (!this.f) { if (M.hover) { this.f = M.hover; M.hover = null; this.h = 0; redraw(); this.move(e); } } else { if (e.n === 2 && this.lastH) this.h = this.lastH; this.put(this.h); } setHint(hintOf()); },
  put(h) {
    const o = Math.abs(h) > EPS && this.calc(h), f = this.f; if (!o) { this.f = null; if (Math.abs(h) > EPS) toast('The shape is too small for that offset.'); return; } const L = f.loops[0], src = L.map((v, i) => findEdge(v, L[(i + 1) % L.length])), cm = new Map();
    if (attempt('Offset', d => drawSegs(d, o.pts.map((p, i) => ({ p: loc(p), q: loc(o.pts[(i + 1) % o.pts.length]), curve: src[o.src[i]].curve && moveCurve(src[o.src[i]].curve, M4.id(), cm) })), vdir()))) { this.lastH = h; this.last = f; } this.f = null;
  },
  enter(s) { const l = parseLen(s); if (!isFinite(l)) return false; if (this.f) { this.put((this.h < 0 ? -1 : 1) * l); return true; } if (!this.last || J.done.at(-1)?.label !== 'Offset') return false; const g = this.lastH < 0 ? -l : l; doUndo(); this.f = this.last; if (ctxD().F.has(this.f)) this.put(g); this.f = null; return true; },
  draw() { if (this.f && this.o) poly2(this.o.pts, '#222', 1.5); if (this.q) mark(this.q); },
};
// Follow Me: with a path (pre) selected first, one click on the profile does it. Otherwise the path is
// collected as the cursor passes over edges.
T.follow = {
  name: 'Follow Me', cursor: 'pointer', hint: () => T.follow.f ? `Move along the path, edge by edge, then click to finish. Hold ${mac ? '⌘' : 'Alt'} over a face to follow its outline.` : M.sel.size ? 'Now click the profile face to sweep along the selected edges.' : 'Click the profile face, then trace the path. Or select the path (or a face) first.',
  on() { this.f = null; this.path = []; this.pre = [...M.sel]; }, off() { M.hover = null; if (this.f) M.sel.clear(); }, cancel() { this.f = null; this.path = []; M.hover = null; select([]); this.pre = []; },
  move(e) {
    if (!this.f) { const f = pick(e.x, e.y, { face: true }).ent, h = f?.k === 'f' ? f : null; if (h !== M.hover) { M.hover = h; redraw(); } return; }
    if (e.cmd) { const f = pick(e.x, e.y, { face: true }).ent; if (f?.k === 'f' && f !== this.f) { this.path = [...edgesOf([f.loops[0]])]; select(this.path); } return; } const ne = nearEdge(e.x, e.y, 14, x => x.act && !this.f.es.includes(x.e)); if (!ne) return; const g = ne.e, i = this.path.indexOf(g); if (i >= 0) this.path.length = i + 1; else if (!this.path.length || chain([...this.path, g])) this.path.push(g); else if (this.path.length === 1) this.path = [g]; else return; select(this.path);
  },
  click() {
    if (!this.f) { const f = M.hover; if (!f) return; const E = new Set(this.pre.filter(x => x.k === 'e' && alive(x))); if (!E.size) for (const x of this.pre.filter(alive)) if (x.k === 'f' && x !== f) edgesOf([x.loops[0]]).forEach(e => E.add(e)); if (E.size) return this.put(f, [...E]); this.f = f; M.hover = null; M.sel.clear(); redraw(); setHint(hintOf()); return; }
    if (this.path.length) this.put(this.f, this.path);
  },
  put(f, p) { M.sel.clear(); M.hover = null; attempt('Follow Me', d => followMe(d, f, p) || undefined); this.f = null; this.path = []; this.pre = []; setHint(hintOf()); redraw(); },
};
// Tape measure: starting on an edge pulls out a parallel guide line (par), starting on a point
// measures. guide is false when it should only measure.
T.tape = {
  name: 'Tape measure', key: 'T', label: 'Length', hint: () => T.tape.a ? 'Click to finish, or type a distance.' : 'Click an edge to pull out a parallel guide, or a point to measure from. Ctrl or Option: measure only.', guide: true,
  on() { this.a = null; }, cancel() { this.a = null; }, toggle() { this.guide = !this.guide; toast(this.guide ? 'Tape leaves guides' : 'Tape only measures'); }, from() { return this.a?.p; },
  move(e) { this.q = infer(e.x, e.y, { from: this.a?.p }); if (this.a) { const v = this.vec(); setVcb('Length', fmt(len(v))); if (performance.now() - mouse.t > 200) reover(); } },
  vec() { const v = sub(this.q.p, this.a.p); return this.a.par ? sub(v, mul(this.a.dir, dot(v, this.a.dir))) : v; },
  click() { if (!this.a) { const q = this.q; this.a = { p: q.p, par: q.t === 'edge' && this.guide, dir: q.line?.d }; inf.lock = null; } else this.put(this.vec()); setHint(hintOf()); },
  put(v) { const a = this.a, l = len(v); this.a = null; if (l < EPS) return; this.measured = l; if (this.guide) { const on = this.q.t === 'end' && !a.par; if (!on) attempt('Guide', d => { addX(d, 'G', { k: 'g', p: loc(add(a.p, v)), dir: a.par ? norm(locDir(a.dir)) : null, layer: 0, hid: false }); }); } if (!a.par) { toast('Measured ' + fmt(l)); setVcb('Length', fmt(l)); } this.lastP = { a, v }; },
  enter(s) { const l = parseLen(s); if (!(l > 0)) return false; if (this.a) { const v = this.vec(); if (len(v) < EPS) return false; this.put(mul(norm(v), l)); return true; } if (this.lastP && J.done.at(-1)?.label === 'Guide') { const { a, v } = this.lastP; doUndo(); this.a = a; this.q = { p: add(a.p, v), t: '' }; this.put(mul(norm(v), l)); return true; } if (this.measured && !M.path.length) { const k = l / this.measured; ask({ title: 'Resize the model?', text: `You measured ${fmt(this.measured)}. Scale the whole model by ${trimN(k, 4)} so that it becomes ${fmt(l)}?`, ok: 'Resize' }).then(y => { if (y) { attempt('Resize model', d => { xfEnts(d, everything(d), M4.scale([0, 0, 0], [k, k, k])); }); this.measured = null; fitView(); } }); return true; } return false; },
  draw() { if (this.a) { const v = this.vec(), e = add(this.a.p, v); if (this.a.par) { const K = pxAt(e) * 2000; line2(mad(e, this.a.dir, -K), mad(e, this.a.dir, K), '#444', 1, [6, 5]); } line2(this.a.p, e, this.q.line && !this.a.par ? this.q.col : '#444', 1.3); const s = toScreen(lerp(this.a.p, e, .5)); if (len(v) > EPS) tip(fmt(len(v)), s[0] + 8, s[1] - 24); } mark(this.q); },
};
T.protractor = {
  name: 'Protractor', label: 'Angle', hint: () => !T.protractor.c ? 'Click the corner of the angle.' : !T.protractor.u ? 'Click along the baseline.' : 'Click to place an angled guide, or type degrees or a slope such as 6:12.',
  on() { this.c = this.u = this.n = this.pu = null; this.ang = 0; }, cancel() { this.on(); }, arrow(i) { if (!this.c) setN(this, i); }, move(e) { spinMove(this, e); },
  click() { if (!this.c) { this.c = this.q.p; this.pn = this.g; } else if (!this.u) { if (this.pu) this.u = this.pu; } else this.put(this.ang); setHint(hintOf()); },
  put(a) { const { c, pn, u } = this; attempt('Angled guide', d => { addX(d, 'G', { k: 'g', p: loc(c), dir: norm(locDir(M4.dir(M4.rot([0, 0, 0], pn, a), u))), layer: 0, hid: false }); }); this.on(); },
  enter(s) { const a = parseAng(s); if (!this.u || !isFinite(a)) return false; this.put((this.ang < 0 ? -1 : 1) * a); return true; }, draw() { spinDraw(this); },
};
// Dimension: two points (or one edge), then o, how far the dimension line stands off.
T.dim = {
  name: 'Dimension', hint: () => !T.dim.a ? 'Click an edge or a starting point.' : !T.dim.b ? 'Click the second point.' : 'Pull the dimension out and click to place it.', on() { this.a = this.b = null; }, cancel() { this.on(); }, from() { return this.b ? null : this.a; },
  move(e) {
    if (!this.b) { this.q = infer(e.x, e.y, { from: this.a, plain: true }); return; } const m = lerp(this.a, this.b, .5), d = norm(sub(this.b, this.a)), r = rayAt(e.x, e.y); let best = Infinity;
    for (const k of [...AX, cross(d, AX[2])]) { const o = sub(k, mul(d, dot(k, d))); if (len(o) < .2) continue; const u = norm(o), p = lineRay(m, u, r); if (!p) continue; const s = toScreen(p), px = Math.hypot(s[0] - e.x, s[1] - e.y); if (px < best - 1) { best = px; this.o = sub(p, m); } } this.q = null;
  },
  click(e) { if (!this.a) { const q = this.q; if (q.t === 'edge' && q.e?.A) { this.a = q.e.A; this.b = q.e.B; this.o = [0, 0, 0]; } else this.a = q.p; } else if (!this.b) { if (dist(this.a, this.q.p) > EPS) { this.b = this.q.p; this.o = [0, 0, 0]; this.move(e); } } else { const { a, b, o } = this; attempt('Dimension', d => { addX(d, 'A', { k: 'a', t: 'dim', p: loc(a), q: loc(b), o: locDir(o), s: '', layer: 0, hid: false }); }); this.on(); } setHint(hintOf()); },
  draw() { if (this.b) { const a = add(this.a, this.o), b = add(this.b, this.o); line2(this.a, a, '#444', 1); line2(this.b, b, '#444', 1); line2(a, b, '#444', 1); const s = toScreen(lerp(a, b, .5)); tip(fmt(dist(a, b)), s[0] - 20, s[1] - 10); } else { if (this.a) line2(this.a, this.q.p, '#444', 1.2); mark(this.q); } },
};
// Text label: suggests the length, area, name or coordinates of what was clicked.
T.text = {
  name: 'Text label', hint: () => T.text.a ? 'Click where the label should sit.' : 'Click what you want to label.', on() { this.a = null; }, cancel() { this.a = null; },
  move(e) { this.q = this.a ? { p: planeRay(this.a, mats.f, rayAt(e.x, e.y)) || this.a } : infer(e.x, e.y, { plain: true }); },
  click(e) { if (!this.a) { this.a = this.q.p; const { ent } = pick(e.x, e.y); const C = ctxM(); this.s = this.q.t === 'end' ? loc(this.a).map((x, i) => fmt(x * len(C.slice(i * 4, i * 4 + 3)))).join(', ') : ent?.k === 'f' ? fmtArea(areaIn(ent, C)) : ent?.k === 'e' ? fmt(dist(wld(ent.a.p), wld(ent.b.p))) : ent?.k === 'i' ? ent.name || ent.def.name : 'Label'; } else { const a = this.a, o = sub(this.q.p, a); this.a = null; if (len(o) < EPS) return; ask({ title: 'Text label', fields: [{ id: 's', label: 'Text', type: 'area', value: this.s }], ok: 'Add label' }).then(r => { if (r && r.s.trim()) attempt('Text', d => { addX(d, 'A', { k: 'a', t: 'txt', p: loc(a), o: locDir(o), s: r.s, layer: 0, hid: false }); }); }); } setHint(hintOf()); },
  draw() { if (this.a) line2(this.a, this.q.p, '#444', 1.2); mark(this.a ? { p: this.q.p } : this.q); },
};
// Section plane: always belongs to the model itself, never to a group.
T.section = {
  name: 'Section plane', hint: 'Click a face to slice the model parallel to it, then slide the plane with Move. Arrow keys choose an axis.', on() { this.n = null; }, arrow(i) { setN(this, i); },
  move(e) { this.q = infer(e.x, e.y, { plain: true }); this.g = this.n || this.q.hit?.n || (this.q.n ?? [0, 0, 1]); if (dot(this.g, mats.f) > 0) this.g = neg(this.g); },
  click() { const s = { k: 'a', t: 'sec', p: this.q.p, n: this.g, o: null, layer: 0, hid: false }; begin(); addX(M.root, 'A', s); M.section = s; M.cutOn = true; finish('Section plane'); if (!M.path.length) { select([s]); setTool('move'); } },
  draw() { if (!this.q) return; const [u, w] = basis(this.g), r = pxAt(this.q.p) * 45, P = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => add(this.q.p, add(mul(u, x * r), mul(w, y * r)))); poly2(P, '#c8681a', 2); mark(this.q); },
};
// Camera tools. p is the point being turned round or held, l the last mouse position.
T.orbit = { name: 'Orbit', key: 'O', cursor: 'grab', drag: true, hint: 'Drag to turn the view. The middle or right mouse button does this in any tool; add Shift to pan, or Ctrl or Option to roll freely.', down(e) { saveCam(); this.p = pivot(); this.l = e; }, move(e) { if (this.l) { e.shift ? pan(e.x - this.l.x, e.y - this.l.y, this.p) : orbit(e.x - this.l.x, e.y - this.l.y, this.p, e.ctrl); this.l = e; } }, up() { this.l = null; }, off() { this.l = null; } };
T.pan = { name: 'Pan', key: 'H', cursor: 'grab', drag: true, hint: 'Drag to slide the view.', down(e) { saveCam(); this.p = pivot(); this.l = e; }, move(e) { if (this.l) { pan(e.x - this.l.x, e.y - this.l.y, this.p); this.l = e; } }, up() { this.l = null; }, off() { this.l = null; } };
T.zoom = { name: 'Zoom', key: 'Z', label: 'Field of view', cursor: 'ns-resize', drag: true, hint: 'Drag up to move closer, down to back away. The wheel zooms in any tool. Shift + drag, or typed degrees, changes the lens.', on() { setVcb('Field of view', cam.fov + '°'); }, down(e) { saveCam(); this.l = e; }, move(e) { if (this.l) { if (e.shift) { cam.fov = Math.max(5, Math.min(110, Math.round((cam.fov + (e.y - this.l.y) * .15) * 10) / 10)); setVcb('Field of view', trimN(cam.fov, 1) + '°'); camMoved(); } else zoomAt(view.w / 2, view.h / 2, 1.01 ** (e.y - this.l.y)); this.l = e; } }, up() { this.l = null; }, off() { this.l = null; }, enter(s) { const f = parseFloat(s); if (!(f >= 5 && f <= 110)) return false; cam.fov = f; camMoved(); return true; } };
T.zoomwin = { name: 'Zoom window', cursor: 'zoom-in', drag: true, hint: 'Drag a box around what you want to see.', down(e) { this.a = e; }, move(e) { if (this.a) this.b = e; reover(); }, up(e) { const a = this.a; this.a = this.b = null; const w = Math.abs(e.x - a.x), h = Math.abs(e.y - a.y); if (w < 6 || h < 6) return; saveCam(); const cx = (a.x + e.x) / 2, cy = (a.y + e.y) / 2, r = rayAt(cx, cy), hit = raycast(r.o, r.d), P = hit ? hit.p : planeRay(cam.target, mats.f, r), k = Math.max(w / view.w, h / view.h), D = dot(sub(P, cam.eye), mats.f) * (cam.ortho ? 1 : 1), d = cam.ortho ? mats.d : D; flyTo({ target: P, eye: mad(P, mats.f, -d * k) }); camPast.pop(); }, draw() { if (this.a && this.b) { ov.strokeStyle = '#222'; ov.lineWidth = 1; ov.strokeRect(this.a.x + .5, this.a.y + .5, this.b.x - this.a.x, this.b.y - this.a.y); } } };
let eyeH = 1680; // eye height shared by Position camera, Look around and Walk
const setEye = s => { const l = parseLen(s); if (!(l > 0)) return false; const k = l - eyeH; eyeH = l; if (toolName !== 'stand') { cam.eye[2] += k; cam.target[2] += k; camMoved(); } setVcb('Eye height', fmt(l)); return true; };
// Bring the point under the cursor to the middle of the window (middle double-click).
function recentre(x, y) { const r = rayAt(x, y), h = raycast(r.o, r.d), P = h ? h.p : planeRay(cam.target, mats.f, r); if (!P) return; const v = sub(P, cam.eye), s = mad(v, mats.f, -dot(v, mats.f)); flyTo({ eye: add(cam.eye, s), target: add(cam.target, s), up: cam.up.slice() }); }
// Position camera, Look around and Walk put the eye at a person's height.
T.stand = {
  name: 'Position camera', label: 'Eye height', cursor: 'crosshair', drag: true, hint: 'Click where you want to stand, or drag from there towards what you want to see. Type an eye height.', on() { this.a = null; setVcb('Eye height', fmt(eyeH)); }, cancel() { this.a = null; }, enter: setEye,
  move(e) { if (this.a) { this.b = infer(e.x, e.y, { from: this.a, plain: true }).p; reover(); } else this.q = infer(e.x, e.y, { plain: true }); }, down() { this.a = this.b = this.q.p; },
  up() { const { a, b } = this; this.a = null; if (!a) return; const eye = add(a, [0, 0, eyeH]), d = sub(b, eye), f = [mats.f[0], mats.f[1], 0], far = dist(a, b) > pxAt(a) * 8 && Math.hypot(d[0], d[1]) > EPS; cam.ortho = false; flyTo({ eye, target: far ? b : mad(eye, len(f) > 1e-3 ? norm(f) : [0, 1, 0], 4000) }, 500); setTool('look'); syncUI(); },
  draw() { if (this.a) line2(this.a, this.b, '#444', 1.3, [4, 3]); mark(this.a ? { p: this.a } : this.q); },
};
T.look = { name: 'Look around', label: 'Eye height', cursor: 'all-scroll', drag: true, hint: 'Drag to turn your head without moving. Type an eye height.', on() { setVcb('Eye height', fmt(eyeH)); }, enter: setEye, down(e) { saveCam(); this.l = e; }, move(e) { if (this.l) { const k = mats.d; orbit(-(e.x - this.l.x) * .35, -(e.y - this.l.y) * .35, cam.eye); cam.target = mad(cam.eye, norm(sub(cam.target, cam.eye)), k); this.l = e; } }, up() { this.l = null; }, off() { this.l = null; } };
T.walk = { name: 'Walk', label: 'Eye height', cursor: 'all-scroll', drag: true, always: true, hint: 'Hold the button and move up to walk forward, sideways to turn. Type an eye height.', on() { cam.ortho = false; setVcb('Eye height', fmt(eyeH)); }, down(e) { saveCam(); this.a = this.b = e; this.t = performance.now(); const f = norm([mats.f[0], mats.f[1], 0.0001]); cam.eye[2] = eyeH; cam.target = mad(cam.eye, f, 4000); this.step(); }, step() { if (!this.a) return; const n = performance.now(), dt = Math.min(.05, (n - this.t) / 1000); this.t = n; const dx = this.b.x - this.a.x, dy = this.a.y - this.b.y, f = norm([mats.f[0], mats.f[1], 0]); const R = M4.rot(cam.eye, [0, 0, 1], -dx * .004 * dt), v = mul(f, dy * 30 * dt); cam.target = add(M4.pt(R, cam.target), v); cam.eye = add(cam.eye, v); camMoved(); requestAnimationFrame(() => this.step()); }, move(e) { if (this.a) this.b = e; }, up() { this.a = null; }, off() { this.a = null; }, enter: setEye, draw() { if (this.a) { ov.strokeStyle = '#222'; ov.lineWidth = 1.5; ov.beginPath(); ov.moveTo(this.a.x - 7, this.a.y); ov.lineTo(this.a.x + 7, this.a.y); ov.moveTo(this.a.x, this.a.y - 7); ov.lineTo(this.a.x, this.a.y + 7); ov.stroke(); } } };

// ───────────────────────── commands ─────────────────────────
// Put down whatever a tool is holding before a command changes the model: otherwise the tool would go on
// moving things that are no longer there. A paste stays where it is; anything else goes back.
function letGo() {
  if (tool === T.move && T.move.fresh) return T.move.off();
  if (J.cur || tool.live || [T.push, T.offset, T.follow].includes(tool) && tool.f || tool === T.rotate && tool.c || tool === T.smoove && tool.c || tool === T.stamp && tool.k) tool.cancel?.();
}
// Join the last n undo steps into one.
function mergeSteps(n, label) { const l = J.done.splice(-n).flat(); l.label = label; J.done.push(l); }
// Step into a group. A plain group that has been copied is separated from its copies first; components
// stay linked.
function enterGroup(i) { if (i.lock) return toast(LOCKED); letGo(); separate(i); M.path.push(i); M.sel.clear(); changed(); }
const LOCKED = 'This is locked. Right-click it and choose Unlock first.';
// i must be in the group being edited. Each instance counts once, however often its parent is placed.
const isShared = i => { let n = 0; if (!i.def.comp) for (const d of new Set([M.root, ...usedDefs().keys()])) for (const x of d.I) if (x.def === i.def) n++; return n > 1; };
function separate(i) { if (isShared(i)) { begin(); setP(ctxD(), i, 'def', cloneDef(i.def)); finish('Separate group'); } }
// Open the groups in path one by one, as double-clicking would, and return what leaf has become: a
// separated group holds new copies of its contents, in the same order.
function stepInto(path, leaf) { if (path.some(i => i.lock)) return toast(LOCKED); letGo(); const L = [...path, leaf]; M.path = []; path.forEach((_, n) => { const i = L[n], k = [...i.def.I].indexOf(L[n + 1]); separate(i); L[n + 1] = [...i.def.I][k]; M.path.push(i); }); return L.at(-1); }
function leaveGroup() { const i = M.path.pop(); if (!i) return; if (i.def.empty && ctxD().I.has(i)) { begin(); delX(ctxD(), 'I', i); finish('Remove empty group'); M.sel.clear(); } else M.sel = new Set([i]); changed(); }
const selOf = k => [...M.sel].filter(x => k.includes(x.k));
let clip_ = null;
// True when a definition in a snapshot is, or contains, a group that is open now. Putting it there would
// make the group contain itself.
const holdsOpen = s => { const seen = new Set(), go = d => { if (M.path.some(i => i.def === d)) return true; if (seen.has(d)) return false; seen.add(d); return [...d.I].some(i => go(i.def)); }; return s.i.some(i => go(i.def)) && (toast('A group cannot be placed inside itself. Close it first.'), true); };
// Commands from the menus and the right-click menu. All work on the current selection.
const Cmd = {
  del() { if (M.sel.size) { const l = [...M.sel]; M.sel.clear(); attempt('Delete', d => eraseEnts(d, l)); } },
  all() { const d = ctxD(); select(everything(d).filter(x => visible(x) && x.t !== 'sec')); }, none() { select([]); },
  copy() { if (!M.sel.size) return false; const s = snapshot([...M.sel]); clip_ = { s, m: ctxM() }; toast('Copied'); return true; },
  cut() { if (Cmd.copy()) { const l = [...M.sel].filter(x => !x.lock); M.sel.clear(); attempt('Cut', d => removeEnts(d, l)); } },
  paste(inPlace) { if (!clip_) return toast('Nothing has been copied yet.'); if (holdsOpen(clip_.s)) return; const m = M4.mul(M4.inv(ctxM()), clip_.m); let r; if (inPlace === true) { if (attempt('Paste', d => { r = paste(d, clip_.s, m); })) select(r); return; } const b = mkBB(); clip_.s.v.forEach(p => bbAdd(b, M4.pt(clip_.m, p))); clip_.s.i.forEach(i => { const c = xfBB(defBB(i.def), M4.mul(clip_.m, i.m)); if (c[0] <= c[3]) { bbAdd(b, c.slice(0, 3)); bbAdd(b, c.slice(3)); } }); Cmd.place(clip_.s, m, b[0] <= b[3] ? b.slice(0, 3) : [0, 0, 0]); },
  place(s, m, at) { // drop something in and carry it with the Move tool; Esc removes it again
    if (holdsOpen(s)) return; if (T.move.fresh) { T.move.stop(); T.move.settle(); } const D = new Def(''), hold = J.cur; J.cur = null; paste(D, s, M4.id()); J.cur = hold; const one = s.i.length === 1 && !s.v.length; let r; if (!attempt('Paste', d => { r = one ? [addX(d, 'I', { ...s.i[0], m: M4.mul(m, s.i[0].m) })] : [addX(d, 'I', mkInst(D, m, { name: 'Pasted' }))]; })) return; select(r); setTool('move', { list: r, at }); T.move.step = J.done.at(-1); if (!one) T.move.unpack = r[0]; },
  group(comp) { const l = [...M.sel]; if (!l.length) return toast('Select something to group first.'); const go = name => { let i; if (attempt(comp ? 'Make component' : 'Make group', d => { i = makeInstance(d, l, name, !!comp); })) { select([i]); setTool('select'); } }; comp ? ask({ title: 'Make component', text: 'Edits to one copy of a component change all of them.', fields: [{ id: 'n', label: 'Name', value: 'Component ' + (defSeq + 1) }], ok: 'Make component' }).then(r => r && go(r.n || 'Component')) : go('Group'); },
  explode() { const l = selOf('i').filter(i => !i.lock); if (!l.length) return toast('Select an unlocked group or component to explode.'); const r = []; attempt('Explode', d => { for (const i of l) r.push(...explode(d, i)); }); select(r.filter(alive)); },
  unique() { const l = selOf('i').filter(i => i.def.comp); if (l.length) attempt('Make unique', d => { for (const i of l) { const D = cloneDef(i.def); D.name += ' copy'; setP(d, i, 'def', D); } }); },
  reverse() { const l = selOf('f'); if (!l.length) return toast('Select the faces to reverse.'); attempt('Reverse faces', d => { for (const f of l) { setLoops(d, f, f.loops.map(L => L.slice().reverse())); const m = f.mat; setP(d, f, 'mat', f.back); setP(d, f, 'back', m); } }); },
  // Spread the direction of one face to every face connected to it.
  orient() { const l = selOf('f')[0]; if (!l) return toast('Select one face that is the right way round.'); attempt('Orient faces', d => { const seen = new Set([l]), st = [l]; while (st.length) { const f = st.pop(); for (const e of f.es) if (e.f.size === 2) for (const g of e.f) if (!seen.has(g)) { seen.add(g); if (runs(f, e) === runs(g, e)) setLoops(d, g, g.loops.map(L => L.slice().reverse())); st.push(g); } } }); },
  hide() { const l = [...M.sel]; M.sel.clear(); attempt('Hide', d => { for (const x of l) setP(d, x, 'hid', true); }); relook(); }, unhide() { attempt('Unhide all', () => { const go = d => { for (const x of everything(d)) if (x.hid) setP(d, x, 'hid', false); for (const i of d.I) go(i.def); }; go(M.root); }); relook(); },
  soften(on) { const l = new Set(selOf('e')); if (!l.size) for (const f of selOf('f')) for (const e of f.es) if (e.f.size === 2 && [...e.f].every(g => M.sel.has(g))) l.add(e); if (!l.size) return toast('Select the edges to change.'); attempt(on ? 'Soften edges' : 'Unsoften edges', d => { for (const e of l) { setP(d, e, 'soft', on); setP(d, e, 'smooth', on); } }); },
  flip(a) { const l = [...M.sel]; if (!l.length) return toast('Select something to flip.'); const c = closure(l), b = mkBB(), C = ctxM(); for (const v of c.V) bbAdd(b, wld(v.p)); for (const i of c.I) { const q = xfBB(defBB(i.def), M4.mul(C, i.m)); if (q[0] <= q[3]) { bbAdd(b, q.slice(0, 3)); bbAdd(b, q.slice(3)); } } const s = [1, 1, 1]; s[a] = -1; const o = lerp(b.slice(0, 3), b.slice(3), .5); attempt('Flip', d => { xfEnts(d, l, M4.scale(o, s)); }); select(l.filter(alive)); },
  // Draw lines wherever the selected faces (or all of them) pass through other faces, including faces
  // inside groups.
  intersect() { const F = selOf('f'), all = [...ctxD().F], A = F.length ? F : all; if (!all.length) return toast('There are no faces here to intersect.'); if (A.length * all.length > 4e7) return toast('Select fewer faces first.'); const s = crossSegs(A, all); const near = []; const W = M4.inv(ctxM()); eachInstance((d, m, act) => { if (d === ctxD() || !d.F.size) return; const l = M4.mul(W, m), t = new Def(), h = J.cur; J.cur = null; paste(t, snapshot(everything(d).filter(x => x.k !== 'i')), l); J.cur = h; near.push(...t.F); }); s.push(...crossSegs(A, near)); if (!s.length) return toast('Nothing here crosses.'); attempt('Intersect', d => { drawSegs(d, s, vdir()); }); },
  noguides() { attempt('Erase guides', d => { for (const g of [...d.G]) delX(d, 'G', g); }); },
};
// Scale keeps handles round the selection, so it looks again once a command has changed things.
for (const k of ['del', 'cut', 'group', 'explode', 'unique', 'reverse', 'orient', 'hide', 'unhide', 'soften', 'flip', 'intersect', 'noguides']) { const f = Cmd[k]; Cmd[k] = (...a) => { letGo(); const r = f(...a); if (tool === T.scale) T.scale.reset(); return r; }; }
// 3D text: draw the words big on a hidden canvas, trace the outlines, then push them up like any other face
function traceText(text, font, bold) {
  const H = 200, c = document.createElement('canvas'), g = c.getContext('2d', { willReadFrequently: true }), f = `${bold ? 'bold ' : ''}${H}px ${font}`, L = text.split('\n'); g.font = f; const W = c.width = Math.min(8000, Math.ceil(Math.max(...L.map(s => g.measureText(s).width))) + 60), h = c.height = Math.min(4000, L.length * H * 1.2 + 80);
  g.font = f; g.textBaseline = 'alphabetic'; g.fillStyle = '#000'; L.forEach((s, i) => g.fillText(s, 30, 30 + H + i * H * 1.2)); const px = g.getImageData(0, 0, W, h).data, A = (x, y) => px[(y * W + x) * 4 + 3], next = new Map(), pts = new Map();
  // Marching squares: the exact spot between two pixels where the ink begins.
  const cut = (x, y, X, Y) => { const k = x < X || y < Y ? `${x},${y},${X > x ? 0 : 1}` : `${X},${Y},${x > X ? 0 : 1}`; if (!pts.has(k)) { const a = A(x, y), t = (127.5 - a) / (A(X, Y) - a); pts.set(k, [x + (X - x) * t, y + (Y - y) * t]); } return k; };
  for (let y = 0; y + 1 < h; y++) for (let x = 0; x + 1 < W; x++) { // walk round each cell; ink on the same side throughout
    const q = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]], on = q.map(p => A(...p) > 127); if (on.every(Boolean) || !on.some(Boolean)) continue; const out = [], into = []; for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; if (on[i] && !on[j]) out.push([i, cut(...q[i], ...q[j])]); else if (!on[i] && on[j]) into.push([i, cut(...q[i], ...q[j])]); }
    for (const [i, k] of out) { const m = into.reduce((b, e) => ((i - e[0] + 4) % 4 < (i - b[0] + 4) % 4 ? e : b)); next.set(k, m[1]); }
  }
  // Join the pieces into closed outlines.
  const rings = []; while (next.size) { let k = next.keys().next().value; const R = []; while (next.has(k)) { R.push(pts.get(k)); const n = next.get(k); next.delete(k); k = n; } if (R.length > 7) rings.push(R); }
  // Drop points that hardly matter (Douglas-Peucker).
  const thin = (P, a, b, keep) => { let m = 0, at = 0; const p = P[a], q = P[b], dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy); for (let i = a + 1; i < b; i++) { const d = l ? Math.abs((P[i][0] - p[0]) * dy - (P[i][1] - p[1]) * dx) / l : Math.hypot(P[i][0] - p[0], P[i][1] - p[1]); if (d > m) { m = d; at = i; } } if (m > .7) { thin(P, a, at, keep); keep.add(at); thin(P, at, b, keep); } };
  const base = 30 + H; return rings.map(R => {
    let far = 0; R.forEach((p, i) => { if (p[0] + p[1] < R[far][0] + R[far][1]) far = i; }); R = [...R.slice(far), ...R.slice(0, far)]; const P = [...R, R[0]], keep = new Set([0]); thin(P, 0, P.length - 1, keep); let Q = [...keep].sort((a, b) => a - b).map(i => R[i]);
    for (let i = 0; i < Q.length && Q.length > 4; i++) { // square off corners that the pixels rounded
      const n = Q.length, [a, b, c, d] = [0, 1, 2, 3].map(k => Q[(i + k) % n]), D = (p, q) => Math.hypot(q[0] - p[0], q[1] - p[1]); if (D(b, c) > 3 || D(a, b) < 8 || D(c, d) < 8) continue; const u = [b[0] - a[0], b[1] - a[1]], v = [d[0] - c[0], d[1] - c[1]], z = u[0] * v[1] - u[1] * v[0]; if (Math.abs(z) < .3 * D(a, b) * D(c, d)) continue; const t = ((c[0] - a[0]) * v[1] - (c[1] - a[1]) * v[0]) / z, w = [a[0] + u[0] * t, a[1] + u[1] * t], j = (i + 2) % n; Q[(i + 1) % n] = w; Q.splice(j, 1); if (j <= i) i--;
    }
    return Q.map(([x, y]) => [(x - 30) / H, (base - y) / H]);
  }).filter(Q => Q.length > 2);
}
// Build a component from the outlines. The height is measured on a capital H of the same font.
function textDef(text, font, bold, height, deep) {
  let R = traceText(text, font, bold); if (!R.length) return null; const area = Q => Q.reduce((s, p, i) => { const q = Q[(i + 1) % Q.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0), cap = traceText('H', font, bold)[0], k = height / Math.max(...cap.map(p => p[1])), big = R.reduce((a, b) => (Math.abs(area(b)) > Math.abs(area(a)) ? b : a)), sg = Math.sign(area(big));
  const x0 = Math.min(...R.flat().map(p => p[0])), D = new Def(text.replace(/\s+/g, ' ').slice(0, 24), true), hold = J.cur, solid = new Set(), key = p => p.map(x => x.toFixed(2)).join(); J.cur = null;
  try {
    const segs = []; for (const Q of R) { const P = Q.map(p => [(p[0] - x0) * k, p[1] * k, 0]), n = P.length, turn = i => { const a = sub(P[i], P[(i + n - 1) % n]), b = sub(P[(i + 1) % n], P[i]); return Math.acos(Math.max(-1, Math.min(1, dot(norm(a), norm(b))))); }; if (Math.sign(area(Q)) === sg) P.forEach(p => solid.add(key(p))); let cv = { c: null, r: 0 }; const s0 = Math.max(0, P.findIndex((_, i) => turn(i) > .6)); for (let j = 0; j < n; j++) { const i = (s0 + j) % n; if (turn(i) > .6) cv = { c: null, r: 0 }; segs.push({ p: P[i], q: P[(i + 1) % n], curve: cv }); } }
    drawSegs(D, segs, { view: [0, 0, -1] }); for (const f of [...D.F]) if (!f.loops[0].some(v => solid.has(key(v.p)))) delF(D, f); if (deep > EPS) for (const f of [...D.F]) pushPull(D, f, deep);
  } finally { J.cur = hold; } return D.F.size ? D : null;
}
async function text3D() {
  const l = text3D.last ||= { s: 'Text', font: 'Sans-serif', w: 'Bold', h: fmt(300), d: fmt(50), up: 'Lying flat' }, r = await ask({ title: '3D text', fields: [{ id: 's', label: 'Text', type: 'area', value: l.s }, { id: 'font', label: 'Font', value: l.font, opts: ['Sans-serif', 'Serif', 'Monospace'] }, { id: 'w', label: 'Weight', value: l.w, opts: ['Regular', 'Bold'] }, { id: 'h', label: 'Height of capitals', value: l.h }, { id: 'd', label: 'Thickness (0 for flat)', value: l.d }, { id: 'up', label: 'Position', value: l.up, opts: ['Lying flat', 'Standing up'] }], ok: 'Place text' }); if (!r) return;
  const h = parseLen(r.h), d = parseLen(r.d); if (!r.s.trim()) return toast('Type some text first.'); if (!(h > 0) || !(d >= 0)) return toast('The height or thickness is not a length.'); text3D.last = r;
  let D; try { D = textDef(r.s, r.font.toLowerCase(), r.w === 'Bold', h, d); } catch (e) { console.error(e); } if (!D) return toast('That text could not be turned into a shape.');
  Cmd.place(snapshot([mkInst(D, r.up === 'Lying flat' ? M4.id() : M4.rot([0, 0, 0], [1, 0, 0], Math.PI / 2))]), M4.inv(ctxM()), [0, 0, 0]);
}
async function editNote(a) { const r = await ask({ title: a.t === 'dim' ? 'Dimension text' : 'Text label', text: a.t === 'dim' ? 'Leave empty to show the measured length.' : '', fields: [{ id: 's', label: 'Text', type: 'area', value: a.s }], ok: 'Save text' }); if (r) attempt('Edit text', d => setP(d, a, 's', r.s)); }
