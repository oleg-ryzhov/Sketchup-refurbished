// state.js: the one object that holds the open model and its settings (M), plus units, lengths and
// materials.
// ───────────────────────── application state ─────────────────────────
// What the main fields mean:
// root is the model itself. path lists the groups that have been double-clicked into, outermost first.
// sel is the selection, hover the face under the cursor.
// mats is the material list (0 = unpainted). layers, scenes and style are what the matching windows
// show. look goes up whenever colors or visibility change, so that buffers are rebuilt.
// section is the active cut. ax holds moved drawing axes, or null. photo is a matched photograph. geo
// is the place on earth. faceMe is true when the model contains figures that turn to the camera.
// units, prec (decimals) and snapLen (round while dragging) control how lengths are shown and picked.
const M = {
  root: new Def('Model'), path: [], sel: new Set(), hover: null,
  mats: [], layers: [{ name: 'Layer 0', vis: true }], look: 1, texSizes: new Float32Array(LAYERS_N() * 2).fill(1000),
  style: { face: 2, edges: true, profiles: true, xray: false, axes: true, sky: true, fog: { on: false, a: 0, b: 1 } },
  shadows: false, sun: { month: 9, day: 15, hour: 14.5, lat: 48, light: 1, dark: .62 },
  section: null, cutOn: true, showSec: true, showGuides: true, showHidden: false,
  paper: [.985, .98, .965], sky: [.68, .8, .86], gnd: [.85, .84, .76], edge: [.12, .13, .15], ax: null, photo: null, geo: { lat: 48, lon: 11.6, city: '' }, faceMe: false, front: [250, 247, 238], back: [150, 168, 142], selCol: [0, .56, .6, 1],
  units: 'mm', prec: 1, snapLen: true, scenes: [], file: '', dirty: false,
};
// A function, not a constant, because M above needs it before constants further down exist.
function LAYERS_N() { return 32; }
// The definition being edited, and its matrix into world space.
const ctxD = () => M.path.length ? M.path[M.path.length - 1].def : M.root;
const ctxM = () => M.path.reduce((m, i) => M4.mul(m, i.m), M4.id());
const relook = () => { M.look++; redraw(); };

// ── units ──
// k = millimetres per unit.
const UNITS = { mm: { k: 1, s: 'mm' }, cm: { k: 10, s: 'cm' }, m: { k: 1000, s: 'm' }, in: { k: 25.4, s: '"' }, ft: { k: 304.8, s: "'" } };
// Fixed decimals without trailing zeros, and never "-0".
const trimN = (v, p) => { let s = v.toFixed(p); if (p) s = s.replace(/\.?0+$/, ''); return s === '-0' ? '0' : s; };
// A length in the units of the model, as shown to the person.
function fmt(mm) {
  if (M.units === 'ft') { // feet and fractional inches
    const q = Math.round(Math.abs(mm) / 25.4 * 16), sg = mm < 0 && q ? '-' : '', ft = Math.floor(q / 192), r = q - ft * 192, i = Math.floor(r / 16); let n = r % 16, d = 16;
    while (n && n % 2 === 0) { n /= 2; d /= 2; }
    const ins = (i || !n ? i : '') + (n ? (i ? ' ' : '') + n + '/' + d : '');
    return sg + (ft ? ft + "'" + (r ? ' ' + ins + '"' : '') : ins + '"');
  }
  const u = UNITS[M.units]; return trimN(mm / u.k, M.units === 'm' ? M.prec + 2 : M.units === 'mm' ? M.prec : M.prec + 1) + (M.units === 'in' ? '' : ' ') + u.s;
}
const fmtArea = a => { const k = M.units === 'ft' || M.units === 'in' ? [92903.04, ' sq ft'] : M.units === 'mm' && a < 1e4 ? [1, ' mm²'] : a < 1e5 ? [100, ' cm²'] : [1e6, ' m²']; return trimN(a / k[0], 3) + k[1]; };
const fmtVol = a => { const k = M.units === 'ft' || M.units === 'in' ? [28316846.592, ' cu ft'] : a < 1e7 ? [1000, ' cm³'] : [1e9, ' m³']; return trimN(a / k[0], 3) + k[1]; };
// Accepts 12, .5, 3/4 and 1 3/4.
function parseNum(s) { s = s.trim(); const f = s.match(/^([+-]?)(?:(\d+)\s+)?(\d+)\/(\d+)$/); if (f) return (f[1] === '-' ? -1 : 1) * ((+f[2] || 0) + f[3] / f[4]); return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(s) ? +s : NaN; }
// Text to millimetres, or NaN when it is not a length. A plain number is in the units of the model.
function parseLen(s) { // "1200", "1.2m", 5'6", 3' 4 1/2", 3/4"
  s = s.trim().toLowerCase().replace(/[’′]/g, "'").replace(/[”″]|''/g, '"').replace(/feet|foot|ft/g, "'").replace(/inches|inch|in/g, '"');
  let m = s.match(/^([+-]?)\s*(?:([\d.]+)\s*')?\s*(?:([\d.\/ ]+?)\s*"?)?$/);
  if (/['"]/.test(s)) { if (!m) return NaN; const a = m[2] ? +m[2] : 0, b = m[3] ? parseNum(m[3]) : 0; return (m[1] === '-' ? -1 : 1) * (a * 304.8 + b * 25.4); }
  m = s.match(/^(.*?)\s*(mm|cm|m)?$/); const v = parseNum(m[1]);
  return v * (m[2] ? UNITS[m[2]].k : M.units === 'ft' ? 25.4 * (/['"]/.test(s) ? 1 : 12) : UNITS[M.units].k);
}
// Several values: "4,3", "4x3", or with semicolons where the comma is the decimal sign: "4,5;3".
const splitVals = s => s.includes(';') ? s.replace(/,/g, '.').split(';') : /[x×]/.test(s.slice(1)) && !s.includes(',') ? s.split(/[x×]/) : s.split(',');
// round to a tidy number that is still a few pixels wide on screen
function niceLen(v, px) {
  if (!M.snapLen) return v; const imp = M.units === 'in' || M.units === 'ft', want = px * 3; let st;
  if (imp) st = [.0625, .125, .25, .5, 1, 3, 6, 12, 24, 60, 120, 600].map(x => x * 25.4).find(x => x >= want) || 15240;
  else { const p = 10 ** Math.floor(Math.log10(want)); st = [1, 2, 5, 10].map(x => x * p).find(x => x >= want); st = Math.max(st, .1); }
  return Math.round(v / st) * st;
}

// ── materials ──
// Texture painters. x = canvas context, S = its size. speck scatters small squares with a fixed random
// sequence, so that a texture looks the same every time.
const speck = (x, S, n, cols, a, b) => { let r = 9; const R = () => (r = r * 16807 % 2147483647) / 2147483647; for (let i = 0; i < n; i++) { x.fillStyle = cols[i % cols.length]; x.fillRect(R() * S, R() * S, a + R() * b, a + R() * b); } };
const fillC = (x, S, c) => { x.fillStyle = c; x.fillRect(0, 0, S, S); };
const TEXTURES = [ // name, average colour, size in mm, painter
  ['Brick', '#a5563f', 480, (x, S) => { fillC(x, S, '#cbbfae'); const h = S / 8; for (let r = 0; r < 8; r++) for (let c = -1; c < 4; c++) { x.fillStyle = ['#a8553e', '#9c4c37', '#b36148', '#a14f3a'][(r * 3 + (c + 4) % 4 * 5) % 4]; x.fillRect(c * S / 4 + (r % 2 ? S / 8 : 0) + 1, r * h + 1, S / 4 - 2, h - 2); if (r % 2 && c === -1) { x.fillRect(S - S / 8 + 1, r * h + 1, S / 4 - 2, h - 2); } } }],
  ['Planks', '#b98a54', 800, (x, S) => { for (let i = 0; i < 4; i++) { x.fillStyle = ['#bf8f57', '#b3834c', '#c5975f', '#b98a54'][i]; x.fillRect(i * S / 4, 0, S / 4, S); x.fillStyle = 'rgba(90,55,20,.22)'; for (let k = 0; k < 5; k++) x.fillRect(i * S / 4 + 4 + k * 5.6, 0, 1, S); x.fillStyle = '#7d5a31'; x.fillRect(i * S / 4, 0, 1.5, S); } }],
  ['Roof tiles', '#8d4b3b', 900, (x, S) => { fillC(x, S, '#6d372b'); const h = S / 6; for (let r = 0; r < 6; r++) for (let c = -1; c < 6; c++) { x.fillStyle = ['#96503f', '#8a4838', '#9d5946'][(r * 2 + (c + 6) % 6) % 3]; const X = c * S / 6 + (r % 2 ? S / 12 : 0); x.beginPath(); x.moveTo(X + 1, r * h); x.lineTo(X + S / 6 - 1, r * h); x.lineTo(X + S / 6 - 1, r * h + h * .6); x.quadraticCurveTo(X + S / 12, r * h + h * 1.12, X + 1, r * h + h * .6); x.fill(); } }],
  ['Grass', '#7d9a50', 1500, (x, S) => { fillC(x, S, '#7f9c52'); speck(x, S, 1500, ['#6e8b43', '#8dab5f', '#74924a', '#98b46a'], 1, 2); }],
  ['Gravel', '#aaa598', 700, (x, S) => { fillC(x, S, '#a29d90'); speck(x, S, 700, ['#8f8a7e', '#bab5a8', '#c9c4b7', '#99948a'], 2, 5); }],
  ['Concrete', '#bdbab2', 2000, (x, S) => { fillC(x, S, '#bebbb3'); speck(x, S, 900, ['#b6b3ab', '#c6c3bb'], 1, 3); }],
  ['Floor tile', '#d8cfbd', 600, (x, S) => { fillC(x, S, '#a79d8a'); for (const [i, j] of [[0, 0], [0, 1], [1, 0], [1, 1]]) { x.fillStyle = (i + j) % 2 ? '#e0d8c7' : '#d3c9b5'; x.fillRect(i * S / 2 + 1, j * S / 2 + 1, S / 2 - 2, S / 2 - 2); } }],
  ['Siding', '#d9d9cf', 600, (x, S) => { for (let i = 0; i < 4; i++) { const g = x.createLinearGradient(0, i * S / 4, 0, (i + 1) * S / 4); g.addColorStop(0, '#c2c2b6'); g.addColorStop(.12, '#dedfd4'); g.addColorStop(1, '#e6e7dd'); x.fillStyle = g; x.fillRect(0, i * S / 4, S, S / 4); } }],
];
const COLORS = ['White#ffffff', 'Pebble#c9c6bd', 'Slate#7c8084', 'Ink#2c2e31', 'Sand#e3d3a8', 'Boxwood#d8bd74', 'Oak#a97c48', 'Walnut#65452c', 'Brick red#a63d2f', 'Coral#de7c62', 'Apricot#eeb072', 'Mustard#d9a928', 'Lemon#f0dc6a', 'Moss#6d7f3a', 'Leaf#7fae58', 'Pine#2f5d46', 'Mint#a9d3bd', 'Lagoon#3d9aa3', 'Sky#9cc9df', 'Denim#3f6591', 'Navy#26385c', 'Plum#6e3f63', 'Heather#a992b8', 'Blush#eec3c0'];
const swatches = [];
// The starting palette: plain colors, painted textures (one texture layer each), then glass and water.
function resetMats() {
  M.mats = [{ name: 'Default', rgb: M.front, a: 1, tex: 0 }];
  COLORS.forEach(c => M.mats.push({ name: c.slice(0, -7), rgb: hex(c.slice(-7)), a: 1, tex: 0 }));
  TEXTURES.forEach(([n, c, s, f], i) => { const cv = setLayer(i + 1, f); swatches[i + 1] ||= cv.toDataURL(); M.texSizes[2 * i + 2] = M.texSizes[2 * i + 3] = s; M.mats.push({ name: n, rgb: hex(c), a: 1, tex: i + 1 }); });
  M.mats.push({ name: 'Clear glass', rgb: hex('#a8d0d8'), a: .35, tex: 0 }, { name: 'Smoked glass', rgb: hex('#4a565c'), a: .55, tex: 0 }, { name: 'Water', rgb: hex('#5b9bb0'), a: .7, tex: 0 });
}
// Only pictures that are inside the file (data:) or were picked by the person (blob:) are loaded. A web
// address in a model from somebody else must not make the browser contact it.
const loadImg = src => new Promise((ok, no) => { if (!/^(data:image\/|blob:)/i.test(src)) return no(new Error('That picture is not stored in the file.')); const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
// Turn a picture into a material. Its average color is used where textures are switched off.
async function addTexture(name, src, size = 1000) {
  const used = Math.max(TEXTURES.length, ...M.mats.map(m => m.tex | 0)) + 1; if (used >= LAYERS_N()) throw new Error('This model already uses all 31 texture slots.');
  const cv = setLayer(used, await loadImg(src)), px = cv.getContext('2d').getImageData(0, 0, TEX, TEX).data; let r = 0, g = 0, b = 0;
  for (let i = 0; i < px.length; i += 64) { r += px[i]; g += px[i + 1]; b += px[i + 2]; } const n = px.length / 64;
  const small = cv.toDataURL('image/jpeg', .85); swatches[used] = small; M.texSizes[used * 2] = M.texSizes[used * 2 + 1] = size;
  M.mats.push({ name, rgb: [r / n | 0, g / n | 0, b / n | 0], a: 1, tex: used, src: small, size }); relook(); return M.mats.length - 1;
}
