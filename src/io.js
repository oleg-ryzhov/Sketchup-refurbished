// io.js: saving and opening models, importing and exporting, autosave, and the built-in sample pieces.
// ───────────────────────── files ─────────────────────────
// The .refurb format. Each definition is stored once, with numbers instead of object links:
// v  x, y, z of every vertex in one list      e  five numbers an edge: from, to, flags, curve, layer
// f  [front, back, hidden, layer, loop, …]    i  instances    g  guides    a  annotations    u
// textures
function toJSON(top = M.root) { return settled(() => writeJSON(top)); }
// Live previews change the real model. settled runs fn on the model as it was before the unfinished
// step, then puts the preview back, so that a file never holds something that was not accepted.
function settled(fn) { const c = J.cur; if (!c?.length) return fn(); for (let i = c.length - 1; i >= 0; i--) apply(c[i], false); J.cur = null; try { return fn(); } finally { for (const o of c) apply(o, true); J.cur = c; } }
function writeJSON(top) {
  const defs = [], seen = new Map(), curves = [], cid = new Map(); const R = x => Math.round(x * 1e7) / 1e7;
  const cv = c => { if (!c) return -1; if (!cid.has(c)) { cid.set(c, curves.length); curves.push([c.c ? c.c.map(R) : 0, R(c.r || 0)]); } return cid.get(c); };
  const go = d => {
    if (seen.has(d)) return seen.get(d); const id = defs.length, o = { name: d.name, comp: d.comp ? 1 : 0, face: d.face ? 1 : undefined, dyn: d.dyn }; seen.set(d, id); defs.push(o); const ix = new Map([...d.V].map((v, i) => [v, i]));
    o.v = [...d.V].flatMap(v => v.p.map(R)); o.e = [...d.E].flatMap(e => [ix.get(e.a), ix.get(e.b), (e.soft ? 1 : 0) | (e.smooth ? 2 : 0) | (e.hid ? 4 : 0), cv(e.curve), e.layer]);
    o.f = [...d.F].map(f => [f.mat, f.back, f.hid ? 1 : 0, f.layer, ...f.loops.map(L => L.map(v => ix.get(v)))]);
    const uv = [...d.F].flatMap((f, i) => (f.uv ? [[i, f.uv]] : [])); if (uv.length) o.u = uv;
    o.i = [...d.I].map(i => ({ lock: i.lock ? 1 : undefined, d: go(i.def), m: i.m.map(R), name: i.name, mat: i.mat, layer: i.layer, hid: i.hid })); o.g = [...d.G].map(({ p, dir, layer, hid }) => ({ p, dir, layer, hid })); o.a = [...d.A].map(a => ({ ...a, on: a === M.section })); return id;
  };
  go(top);
  return JSON.stringify({ app: 'Sketch Up Refurbished', v: 1, units: M.units, prec: M.prec, snap: M.snapLen, defs, curves, layers: M.layers, mats: M.mats.slice(1).map(m => ({ name: m.name, rgb: m.rgb, a: m.a, tex: m.src ? 0 : m.tex, src: m.src, size: m.size })), scenes: M.scenes, play, ax: M.ax, geo: M.geo, photo: M.photo && { ...M.photo, tex: undefined }, cam: camCopy(), style: M.style, shadows: M.shadows, sun: M.sun });
}
// The reverse. Values are converted to the expected type, because a file may come from anywhere.
function readDefs(j) {
  const curves = (j.curves || []).map(([c, r]) => ({ c: c || null, r })), D = j.defs.map(o => { const d = new Def(String(o.name || ''), !!o.comp); if (o.face) d.face = true; if (o.dyn && DYN[o.dyn.kind]) d.dyn = { kind: o.dyn.kind, v: Object.fromEntries(Object.keys(DYN[o.dyn.kind].v).map(k => [k, +o.dyn.v?.[k] || 0])) }; return d; });
  j.defs.forEach((o, k) => {
    const d = D[k], V = []; for (let i = 0; i < o.v.length; i += 3) { const v = { k: 'v', p: [o.v[i], o.v[i + 1], o.v[i + 2]], e: new Set() }; rec(['V', d, v, 1]); V.push(v); }
    for (let i = 0; i < o.e.length; i += 5) { const f = o.e[i + 2]; addE(d, V[o.e[i]], V[o.e[i + 1]], { soft: !!(f & 1), smooth: !!(f & 2), hid: !!(f & 4), curve: curves[o.e[i + 3]] || null, layer: o.e[i + 4] | 0 }); }
    for (const [mat, back, hid, layer, ...L] of o.f) addF(d, L.map(l => l.map(i => V[i])), { mat, back, hid: !!hid, layer });
    if (o.u) { const F = [...d.F]; for (const [i, u] of o.u) if (F[i]) F[i].uv = { x: +u.x || 0, y: +u.y || 0, r: +u.r || 0, s: +u.s || 1 }; }
    for (const i of o.i || []) if (D[i.d]) d.I.add(mkInst(D[i.d], i.m, { name: String(i.name || ''), mat: i.mat | 0, layer: i.layer | 0, hid: !!i.hid, lock: !!i.lock }));
    for (const g of o.g || []) d.G.add({ k: 'g', ...g }); for (const a of o.a || []) { const on = a.on; delete a.on; if (a.s != null) a.s = String(a.s); d.A.add(a); if (on && a.t === 'sec') secIn = a; } d.ver++;
  });
  return D;
}
let secIn = null;
// A camera from a file is used only when it is complete.
const okCam = c => !!c && ['eye', 'target', 'up'].every(k => Array.isArray(c[k]) && c[k].length === 3 && c[k].every(Number.isFinite)) && c.fov > 0;
// Replace the open model with a saved one. Everything is read and checked first, so a damaged file
// leaves the open model as it is.
async function fromJSON(txt) {
  const j = JSON.parse(txt); if (!['Sketch Up Refurbished', 'Boxwood'].includes(j.app) || !Array.isArray(j.defs)) throw new Error('This is not a Sketch Up Refurbished file.');
  abort(); secIn = null; const D = readDefs(j); try { defBB(D[0]); } catch { throw new Error('That file is damaged: its groups cannot be put together.'); }
  const mats = (j.mats || []).map(m => ({ name: String(m?.name ?? 'Material'), rgb: Array.isArray(m?.rgb) && m.rgb.length === 3 ? m.rgb.map(x => +x || 0) : [200, 200, 200], a: +m?.a || 1, tex: m?.tex | 0, src: m?.src, size: +m?.size || 0 })), layers = (j.layers || []).map(l => ({ name: String(l.name), vis: !!l.vis }));
  const scenes = (j.scenes || []).filter(s => okCam(s?.cam)).map(s => ({ ...s, name: String(s.name), style: cleanStyle(s.style), sun: cleanSun(s.sun) })), ax = Array.isArray(j.ax) && j.ax.length === 4 ? j.ax.map(v => v.map(Number)) : null;
  const sec = secIn; reset(); M.section = D[0].A.has(sec) ? sec : null; M.root = D[0]; if (UNITS[j.units]) M.units = j.units; M.prec = [0, 1, 2, 3].includes(j.prec) ? j.prec : 1; M.snapLen = j.snap !== false;
  resetMats(); M.mats.length = 1; for (const m of mats) { if (m.src) { try { await addTexture(m.name, m.src, m.size || 1000); M.mats.at(-1).a = m.a; continue; } catch { /* unreadable picture: keep the colour */ } } const tex = TEXTURES[m.tex - 1] ? m.tex : 0; M.mats.push({ name: m.name, rgb: m.rgb, a: m.a, tex, ...(tex && m.size > 0 && { size: M.texSizes[tex * 2] = M.texSizes[tex * 2 + 1] = m.size }) }); }
  if (layers.length) M.layers = layers; M.scenes = scenes; if (okCam(j.cam)) Object.assign(cam, j.cam); M.ax = ax; if (j.geo) Object.assign(M.geo, { lat: +j.geo.lat || 0, lon: +j.geo.lon || 0, city: String(j.geo.city || '') }); if (j.photo?.src) try { await usePhoto(j.photo); } catch { M.photo = null; toast('The matched photo in this file could not be read.'); } Object.assign(M.style, cleanStyle(j.style)); inkStyle(); syncAxes(); seeFaces(); M.shadows = !!j.shadows; Object.assign(M.sun, cleanSun(j.sun)); if (j.play) Object.assign(play, { move: +j.play.move || 0, hold: +j.play.hold || 0 }); J.ver++; J.base++; relook();
}
// Empty everything: undo history, graphics buffers, model, selection, scenes and photo. The link to the
// saved file goes too, so that Save can never write a different model over it.
function reset() { abort(); J.done.length = J.undone.length = 0; J.base++; J.ver++; bufs.forEach(b => { gl.deleteBuffer(b.fb); gl.deleteBuffer(b.eb); gl.deleteVertexArray(b.fv); gl.deleteVertexArray(b.ev); }); bufs.clear(); M.root = new Def('Model'); M.path = []; M.sel.clear(); M.hover = null; M.section = null; M.scenes = []; M.sceneAt = undefined; M.layers = [{ name: 'Layer 0', vis: true }]; M.ax = null; M.photo = null; M.faceMe = false; stopShow(); syncAxes(); cam.up = [0, 0, 1]; camPast.length = 0; M.dirty = false; M.file = ''; M.handle = null; M.shadows = false; }

let dlCap; // file saving when the page is hosted inside Claude rather than opened from disk
const hosted = !!window.claude?.use; if (hosted) window.claude.use('downloads').then(d => { dlCap = d; }).catch(() => {});
// Three ways to save: through Claude when hosted, a real save dialog where the browser offers one
// (Chrome and Edge, models only), otherwise an ordinary download.
async function saveFile(name, data, type = 'application/json') {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  if (hosted) { if (!dlCap) { toast('Saving files is not available in this view. Download the page and open it from your computer.'); return false; } try { await dlCap.save({ filename: name, data: blob }); return true; } catch { toast('The file was not saved.'); return false; } }
  if (window.showSaveFilePicker && name.endsWith('.refurb')) try { const h = await showSaveFilePicker({ suggestedName: name, types: [{ description: 'Sketch Up Refurbished model', accept: { 'application/json': ['.refurb'] } }] }), w = await h.createWritable(); await w.write(blob); await w.close(); M.handle = h; M.file = h.name.replace(/\.refurb$/, ''); return true; } catch (e) { if (e.name === 'AbortError') return false; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); return true;
}
const baseName = () => M.file || 'Untitled';
async function save(as) {
  if (!as && M.handle) try { const w = await M.handle.createWritable(); await w.write(toJSON()); await w.close(); M.dirty = false; title(); return toast('Saved'); } catch { M.handle = null; }
  if (await saveFile(baseName() + (hosted ? '.refurb.json' : '.refurb'), toJSON())) { M.dirty = false; title(); toast('Saved'); }
}
const openPicker = accept => new Promise(ok => { const i = document.createElement('input'); i.type = 'file'; i.accept = accept; i.onchange = () => ok(i.files[0]); i.click(); });
// Decide by the file name ending what to do with a picked or dropped file.
async function openFile(f) {
  if (!f) return; const ext = f.name.split('.').pop().toLowerCase();
  try {
    if (ext === 'obj') importMesh(f.name, parseOBJ(await f.text())); else if (ext === 'stl') importMesh(f.name, parseSTL(await f.arrayBuffer())); else if (ext === 'dae') importMesh(f.name, parseDAE(await f.text())); else if (ext === '3ds') importMesh(f.name, parse3DS(await f.arrayBuffer())); else if (ext === 'dxf') importDXF(f.name, await f.text());
    else if (ext === 'skp') return toast('.skp is a closed format. In the program that made it, export Collada, OBJ or STL, then import that.');
    else if (/^(png|jpe?g|gif|webp)$/.test(ext)) { const u = URL.createObjectURL(f); T.paint.mat = await addTexture(f.name.replace(/\.\w+$/, ''), u); URL.revokeObjectURL(u); setTool('paint'); return toast('Added as a material. Click a face to apply it.'); }
    else { if (M.dirty && !await ask({ title: 'Open another model?', text: 'Changes since your last save will be lost.', ok: 'Open without saving' })) return; const t = await f.text(); JSON.parse(t); await fromJSON(t); M.handle = null; M.file = f.name.replace(/(\.refurb|\.boxwood)?(\.json)?$/, ''); setTool('select'); drawScenes(); changed(); M.dirty = false; title(); }
  } catch (e) { console.error(e); toast(e instanceof SyntaxError ? 'That file could not be read as a Sketch Up Refurbished model.' : e.message || 'That file could not be read.'); }
}
// Parsers return { P: points, F: faces as point numbers, C: colors, k: millimetres per unit }. OBJ
// files are Y-up, so the axes are turned.
function parseOBJ(t) { const P = [], F = []; for (const l of t.split('\n')) { const w = l.trim().split(/\s+/); if (w[0] === 'v') P.push([+w[1], -w[3], +w[2]]); else if (w[0] === 'f') F.push(w.slice(1).map(s => { const i = parseInt(s); return i < 0 ? P.length + i : i - 1; })); } return { P, F, k: UNITS[M.units].k }; }
// STL comes in a binary and a text form.
function parseSTL(buf) {
  const v = new DataView(buf), n = buf.byteLength > 84 ? v.getUint32(80, true) : 0, P = [], F = [];
  if (n && 84 + n * 50 === buf.byteLength) for (let i = 0; i < n; i++) { const o = 96 + i * 50; for (let k = 0; k < 3; k++) P.push([v.getFloat32(o + k * 12, true), v.getFloat32(o + k * 12 + 4, true), v.getFloat32(o + k * 12 + 8, true)]); F.push([i * 3, i * 3 + 1, i * 3 + 2]); }
  else { for (const m of new TextDecoder().decode(buf).matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) P.push([+m[1], +m[2], +m[3]]); for (let i = 0; i + 2 < P.length; i += 3) F.push([i, i + 1, i + 2]); }
  return { P, F, k: 1 };
}
// Build one group from a mesh: weld points, split bent faces, and soften edges between faces that are
// nearly in line.
function importMesh(name, { P, F, k, C }) {
  if (!F.length) throw new Error('No faces were found in that file.'); if (F.length > 150000) throw new Error('That mesh has ' + F.length + ' faces, too many to edit comfortably. Simplify it first.');
  const D = new Def(name.replace(/\.\w+$/, '')), hold = J.cur; J.cur = null; const V = P.map(p => addV(D, mul(p, k)));
  const paints = new Map(); F.forEach((f, fi) => { const skin = C?.[fi] ? { mat: paintBy(C[fi], paints), back: paintBy(C[fi], paints) } : null;
    const L = f.map(i => V[i]).filter((v, i, a) => v && v !== a[(i + 1) % a.length]); if (L.length < 3 || new Set(L).size < L.length || !(len(newell(L)) >= 1e-9)) return;
    const c = norm(newell(L)), q = dot(c, L[0].p), parts = L.length > 3 && L.some(v => Math.abs(dot(c, v.p) - q) > PTOL) ? L.slice(2).map((v, i) => [L[0], L[i + 1], v]) : [L];
    for (const T3 of parts) { if (len(newell(T3)) < 1e-9) continue; for (let i = 0; i < T3.length; i++) addE(D, T3[i], T3[(i + 1) % T3.length]); addF(D, [T3], skin); }
  });
  for (const e of D.E) if (e.f.size === 2) { const [a, b] = e.f, c = dot(plane(a).n, plane(b).n); if (c > .94) { e.soft = true; e.smooth = c < .99999; } }
  for (const v of [...D.V]) delV(D, v); J.cur = hold; let i; attempt('Import', d => { i = addX(d, 'I', mkInst(D, M4.id(), { name: D.name })); }); select([i]); fitView(); toast(`Imported ${D.F.size} faces as a group`);
}
// every visible triangle in world space: cb(points, normal, material index)
function eachTri(cb) { eachInstance((d, m, act, im) => { const flip = M4.det(m) < 0; for (const f of d.F) { if (!visible(f)) continue; const T3 = tris(f), n = M4.nrm(m, plane(f).n), mat = f.mat || im || 0; for (let i = 0; i < T3.length; i += 3) { const t = [T3[i], T3[i + 1], T3[i + 2]].map(v => M4.pt(m, v.p)); if (flip) t.reverse(); cb(t, n, mat); } } }); }
// Each function writes one format and offers it as a file.
const Export = {
  stl() { const t = []; eachTri((p, n) => t.push(p, n)); if (!t.length) return toast('There are no faces to export.'); const N = t.length / 2, b = new DataView(new ArrayBuffer(84 + N * 50)); b.setUint32(80, N, true); for (let i = 0; i < N; i++) { let o = 84 + i * 50; for (const v of [t[i * 2 + 1], ...t[i * 2]]) for (const x of v) { b.setFloat32(o, x, true); o += 4; } } return saveFile(baseName() + '.stl', new Blob([b.buffer], { type: 'model/stl' })); },
  obj() { const o = ['# Sketch Up Refurbished'], u = UNITS[M.units].k, R = x => +(x / u).toFixed(6); let n = 1, k = 0; eachInstance((d, m) => { const F = [...d.F].filter(visible); if (!F.length) return; o.push('g ' + (d.name || 'part').replace(/\s+/g, '_') + '_' + k++); const ix = new Map(), flip = M4.det(m) < 0; for (const f of F) for (const v of f.loops.flat()) if (!ix.has(v)) { const p = M4.pt(m, v.p); ix.set(v, n++); o.push(`v ${R(p[0])} ${R(p[2])} ${R(-p[1])}`); } for (const f of F) { const L = []; if (f.loops.length === 1) L.push(f.loops[0].slice()); else { const T3 = tris(f); for (let i = 0; i < T3.length; i += 3) L.push([T3[i], T3[i + 1], T3[i + 2]]); } for (const l of L) { if (flip) l.reverse(); o.push('f ' + l.map(v => ix.get(v)).join(' ')); } } }); if (n === 1) return toast('There are no faces to export.'); return saveFile(baseName() + '.obj', o.join('\n'), 'text/plain'); },
  dae() { const t = Export.daeText(); return t && saveFile(baseName() + '.dae', t, 'model/vnd.collada+xml'); },
  // One mesh for each material. Also used inside the Google Earth file.
  daeText() {
    const by = new Map(); eachTri((p, n, m) => { if (!by.has(m)) by.set(m, { p: [], n: [] }); const b = by.get(m); for (const q of p) b.p.push(...q.map(x => +x.toFixed(4))); b.n.push(...n.map(x => +x.toFixed(5))); }); if (!by.size) return toast('There are no faces to export.');
    let fx = '', mt = '', ge = '', nd = ''; for (const [m, b] of by) { const M1 = M.mats[m] || M.mats[0], c = M1.rgb.map(x => (x / 255).toFixed(4)).join(' '), N = b.p.length / 3; let ix = ''; for (let i = 0; i < N; i++) ix += i + ' ' + (i / 3 | 0) + ' ';
      fx += `<effect id="e${m}"><profile_COMMON><technique sid="t"><lambert><diffuse><color>${c} 1</color></diffuse>${M1.a < 1 ? `<transparent opaque="A_ONE"><color>1 1 1 ${M1.a}</color></transparent><transparency><float>1</float></transparency>` : ''}</lambert></technique></profile_COMMON></effect>`; mt += `<material id="m${m}" name="${esc(M1.name)}"><instance_effect url="#e${m}"/></material>`;
      const src = (id, a) => `<source id="${id}"><float_array id="${id}a" count="${a.length}">${a.join(' ')}</float_array><technique_common><accessor source="#${id}a" count="${a.length / 3}" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source>`;
      ge += `<geometry id="g${m}"><mesh>${src('p' + m, b.p)}${src('n' + m, b.n)}<vertices id="v${m}"><input semantic="POSITION" source="#p${m}"/></vertices><triangles count="${N / 3}" material="s"><input semantic="VERTEX" source="#v${m}" offset="0"/><input semantic="NORMAL" source="#n${m}" offset="1"/><p>${ix}</p></triangles></mesh></geometry>`; nd += `<node><instance_geometry url="#g${m}"><bind_material><technique_common><instance_material symbol="s" target="#m${m}"/></technique_common></bind_material></instance_geometry></node>`; }
    const now = new Date().toISOString(); return `<?xml version="1.0" encoding="utf-8"?><COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1"><asset><contributor><authoring_tool>Sketch Up Refurbished</authoring_tool></contributor><created>${now}</created><modified>${now}</modified><unit name="millimeter" meter="0.001"/><up_axis>Z_UP</up_axis></asset><library_effects>${fx}</library_effects><library_materials>${mt}</library_materials><library_geometries>${ge}</library_geometries><library_visual_scenes><visual_scene id="s">${nd}</visual_scene></library_visual_scenes><scene><instance_visual_scene url="#s"/></scene></COLLADA>`;
  },
  png() { const c = shotCanvas(); return new Promise(ok => c.toBlob(b => ok(saveFile(baseName() + '.png', b)), 'image/png')); },
};
for (const k of ['stl', 'obj', 'daeText', 'png']) { const f = Export[k]; Export[k] = () => settled(f); }
// ── autosave ──
let saveT = 0; const KEY = 'refurb.autosave';
// A copy goes into the browser's storage 1.5 seconds after the last change. When it does not fit, the
// last copy that did is kept and marked as old, and the person is told once.
let saveOff = false; const OLD = KEY + '.old';
const autosave = () => { clearTimeout(saveT); saveT = setTimeout(() => { if (J.cur) return autosave(); try { localStorage.removeItem('boxwood.autosave'); M.root.empty ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, JSON.stringify({ file: M.file, m: toJSON() })); localStorage.removeItem(OLD); saveOff = false; } catch (e) { if (!/quota/i.test(e.name) || saveOff) return; /* storage blocked: files still work */ saveOff = true; try { if (localStorage.getItem(KEY)) localStorage.setItem(OLD, '1'); } catch { /* full to the last byte */ } toast('This model is too big for automatic saving. Save it to a file.'); } }, 1500); };

// ───────────────────────── sample pieces ─────────────────────────
// Small helpers for building pieces in code: closed loops, rectangles, boxes, finding a face or a
// material.
const upV = { view: [0, 0, -1] }, loopS = (P, o = {}) => P.map((p, i) => ({ p, q: P[(i + 1) % P.length], ...o })), rectS = (x, y, z, w, d) => loopS([[x, y, z], [x + w, y, z], [x + w, y + d, z], [x, y + d, z]]);
const faceAt = (d, n, p) => [...d.F].filter(f => dot(plane(f).n, n) > .999 && Math.abs(plane(f).d - dot(n, p)) < .01).find(f => { const [u, w] = basis(plane(f).n); return inLoops(dot(u, p), dot(w, p), f.loops.map(L => L.map(v => [dot(u, v.p), dot(w, v.p)]))); });
const block = (d, x, y, z, w, l, h, mat = 0) => { const r = drawSegs(d, rectS(x, y, z, w, l), upV); const n0 = new Set(d.F); pushPull(d, r.made[0], h); for (const f of d.F) if (mat && (!n0.has(f) || r.made.includes(f))) f.mat = mat; };
const mat = n => M.mats.findIndex(m => m.name === n);
// Recipes for the fixed pieces in the library. More are added in dynamic.js.
const PARTS = {
  Table(d) { block(d, 0, 0, 700, 1600, 800, 40, mat('Oak')); for (const [x, y] of [[60, 60], [1470, 60], [60, 670], [1470, 670]]) block(d, x, y, 0, 70, 70, 700, mat('Walnut')); },
  Chair(d) { block(d, 0, 0, 430, 440, 440, 30, mat('Oak')); for (const [x, y] of [[20, 20], [380, 20]]) block(d, x, y, 0, 40, 40, 430, mat('Walnut')); for (const x of [20, 380]) block(d, x, 380, 0, 40, 40, 430, mat('Walnut')); block(d, 0, 410, 460, 440, 30, 440, mat('Oak')); },
  Tree(d) { const g = ring([0, 0, 0], [1, 0, 0], [0, 1, 0], 110, 10), r = drawSegs(d, loopS(g, { curve: { c: [0, 0, 0], r: 110 } }), upV); pushPull(d, r.made[0], 1400); for (const f of d.F) f.mat = mat('Walnut'); for (const [z, R, h] of [[1100, 1250, 1500], [1950, 1000, 1400], [2750, 720, 1350]]) { const P = ring([0, 0, z], [1, 0, 0], [0, 1, 0], R, 12), V = P.map(p => addV(d, p)), t = addV(d, [0, 0, z + h]); V.forEach((v, i) => { const w = V[(i + 1) % 12]; addE(d, v, w); addE(d, v, t, { soft: true, smooth: true }); }); V.forEach((v, i) => { addE(d, V[(i + 1) % 12], t, { soft: true, smooth: true }); addF(d, [[v, V[(i + 1) % 12], t]], { mat: mat('Pine') }); }); addF(d, [V.slice().reverse()], { mat: mat('Pine') }); } },
  Window(d) { block(d, 0, 0, 0, 1200, 80, 1200, mat('White')); for (const x of [70, 635]) { drawSegs(d, loopS([[x, 0, 70], [x + 495, 0, 70], [x + 495, 0, 1130], [x, 0, 1130]]), { view: [0, 1, 0] }); const f = faceAt(d, [0, -1, 0], [x + 200, 0, 500]); pushPull(d, f, -50); const g = faceAt(d, [0, -1, 0], [x + 200, 50, 500]); if (g) g.mat = mat('Sky'); } },
};
const partDefs = {};
// Built the first time it is needed and then kept. The model gets a copy, so that editing it leaves the
// library as it is. A piece already in the model is used again.
const partDef = n => findDef(n) || cloneDef(libPart(n));
function libPart(n) { if (partDefs[n]) return partDefs[n]; const d = new Def(n, true), h = J.cur; J.cur = null; PARTS[n](d); J.cur = h; d.ver++; return partDefs[n] = d; }
// All definitions in the model with the number of times each is placed.
function usedDefs() { const s = new Map(), go = d => { for (const i of d.I) { s.set(i.def, (s.get(i.def) || 0) + 1); go(i.def); } }; go(M.root); return s; }
const findDef = n => [...usedDefs().keys()].find(d => d.comp && d.name === n);
function sampleHouse() { // built with the same operations the tools use
  const d = M.root, W = 7200, D = 5400, H = 2700; attempt('Sample house', () => {
    const paint = (p, n, m) => { const f = faceAt(d, n, p); if (f) setP(d, f, 'mat', mat(m)); return f; };
    const r = drawSegs(d, rectS(0, 0, 0, W, D), upV); pushPull(d, r.made[0], H);
    const e = drawSegs(d, [{ p: [0, D / 2, H], q: [W, D / 2, H] }], upV); const mv = new Map(); for (const x of e.fresh) for (const v of [x.a, x.b]) mv.set(v, [v.p[0], v.p[1], H + 1900]); moveVerts(d, mv);
    for (const f of [...d.F]) { const n = plane(f).n; setP(d, f, 'mat', Math.abs(n[2]) > .3 && n[2] > 0 ? mat('Roof tiles') : Math.abs(n[2]) < .01 ? mat('Brick') : 0); }
    const hole = (P, n, deep, m) => { drawSegs(d, loopS(P), { view: neg(n) }); const c = lerp(P[0], P[2], .5), f = faceAt(d, n, c); pushPull(d, f, -deep); paint(mad(c, n, -deep), n, m); return c; };
    hole([[3000, 0, 0], [4000, 0, 0], [4000, 0, 2100], [3000, 0, 2100]], [0, -1, 0], 160, 'Pine');
    for (const x of [900, 5100]) hole([[x, 0, 900], [x + 1200, 0, 900], [x + 1200, 0, 2100], [x, 0, 2100]], [0, -1, 0], 120, 'Sky');
    for (const y of [1000, 3200]) hole([[W, y, 900], [W, y + 1200, 900], [W, y + 1200, 2100], [W, y, 2100]], [1, 0, 0], 120, 'Sky');
    const T1 = new Def('Chimney'), T2 = new Def('Cap'), R1 = new Def('Porch'), R2 = new Def('Porch roof'), h = J.cur; J.cur = null; block(T1, 0, 0, 0, 600, 600, 2400, mat('Brick')); block(T2, -60, -60, 2400, 720, 720, 120, mat('Concrete')); T1.I.add(mkInst(T2)); block(R1, 0, 0, 0, 2200, 1100, 150, mat('Concrete')); for (const x of [100, 1980]) block(R1, x, 100, 150, 120, 120, 2150, mat('White')); block(R2, -100, -100, 2300, 2400, 1200, 120, mat('Slate')); R1.I.add(mkInst(R2)); J.cur = h;
    addX(d, 'I', mkInst(T1, M4.move([5400, 3500, 2900]), { name: 'Chimney' })); addX(d, 'I', mkInst(partDef('Robin'), M4.move([1300, -1900, 0]), { name: 'Robin' })); addX(d, 'I', mkInst(R1, M4.move([2400, -1100, 0]), { name: 'Porch' }));
    for (const [x, y, s] of [[-2600, 900, 1], [-1300, 4300, 1.25], [9800, 4600, 1.1]]) addX(d, 'I', mkInst(partDef('Tree'), M4.mul(M4.move([x, y, 0]), M4.scale([0, 0, 0], [s, s, s]))));
  });
}
