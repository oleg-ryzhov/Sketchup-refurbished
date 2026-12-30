// photo.js: Match Photo.
// ───────────────────────── matching the camera to a photograph ─────────────────────────
// Two red lines and two green lines are laid along edges that are parallel in reality. Where each
// pair meets gives a vanishing point, and two of those fix the lens and the direction of the camera.
let photoTexture = null;
// Load a photo (at most 2048 pixels wide or high) and set up M.photo:
// w, h   size in pixels      eye   height of the camera above the ground, which sets the scale
// pts    nine points in pixels from the middle of the photo: red line 1 (0, 1), red line 2 (2, 3),
// green line 1 (4, 5), green line 2 (6, 7), and the ground point (8), which becomes the origin
async function usePhoto(j) {
  const im = await loadImg(String(j.src)), k = Math.min(1, 2048 / Math.max(im.width, im.height)), c = document.createElement('canvas'); c.width = Math.round(im.width * k); c.height = Math.round(im.height * k); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
  if (photoTexture) gl.deleteTexture(photoTexture); photoTexture = gl.createTexture(); gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, photoTexture); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c); for (const [a, b] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, a, b); gl.activeTexture(gl.TEXTURE0);
  const w = c.width, h = c.height, P = (x, y) => [(x - .5) * w, (.5 - y) * h]; // photo pixels from its middle, y up
  M.photo = { src: j.src.length < 3e6 && j.src.startsWith('data:') ? j.src : c.toDataURL('image/jpeg', .85), w, h, eye: +j.eye || 1650, pts: Array.isArray(j.pts) && j.pts.length === 9 ? j.pts.map(p => p.map(Number)) : [P(.52, .3), P(.85, .38), P(.52, .74), P(.85, .66), P(.48, .3), P(.15, .38), P(.48, .74), P(.15, .66), P(.5, .72)], cam: null };
  return photoSolve();
}
// Where two lines cross. Nearly parallel lines meet very far away instead of nowhere.
const meet = (a, b, c, d) => { const x1 = b[0] - a[0], y1 = b[1] - a[1], x2 = d[0] - c[0], y2 = d[1] - c[1], z = x1 * y2 - y1 * x2; if (Math.abs(z) < 1e-6 * Math.hypot(x1, y1) * Math.hypot(x2, y2)) return [a[0] + x1 * 1e6, a[1] + y1 * 1e6]; const t = ((c[0] - a[0]) * y2 - (c[1] - a[1]) * x2) / z; return [a[0] + x1 * t, a[1] + y1 * t]; };
// R and G are the vanishing points. For edges at right angles, R·G + f² = 0, which gives the focal
// length f. X, Y and Z are then the red, green and blue directions as the camera sees them.
function photoSolve() { // → true when the lines describe a possible camera
  const p = M.photo; if (!p) return false; const q = p.pts, R = meet(q[0], q[1], q[2], q[3]), G = meet(q[4], q[5], q[6], q[7]), f2 = -(R[0] * G[0] + R[1] * G[1]); p.ok = false; if (!(f2 > (p.w * .15) ** 2) || f2 > (p.w * 60) ** 2) return false; const f = Math.sqrt(f2);
  let X = norm([R[0], R[1], -f]), Y = norm([G[0], G[1], -f]), Z = cross(X, Y); if (Z[1] < 0) { Y = neg(Y); Z = neg(Z); } const o = norm([q[8][0], q[8][1], -f]), D = [dot(X, o), dot(Y, o), dot(Z, o)]; if (D[2] > -.01) return false; // the ground point must lie below the horizon
  const d = p.eye / -D[2], eye = mul(D, -d), fwd = [-X[2], -Y[2], -Z[2]], s = Math.min(view.w / p.w, view.h / p.h); p.ok = true;
  p.cam = { eye, target: mad(eye, fwd, d), up: [X[1], Y[1], Z[1]], fov: 2 * Math.atan(view.h / s / 2 / f) * 180 / Math.PI, ortho: false }; p.sc = [p.w * s / view.w, p.h * s / view.h]; return true;
}
// The photo is shown only while the camera stands exactly where it was taken from.
const photoLive = () => { const c = M.photo?.cam; return !!c && !cam.ortho && !anim && dist(c.eye, cam.eye) < 1e-3 && dist(c.target, cam.target) < 1e-3 && dist(c.up, cam.up) < 1e-6; };
const photoOn = () => (photoTexture && photoLive() ? { tex: photoTexture, sc: M.photo.sc } : null);
function photoView(ms) { if (!M.photo) return toast('Choose Camera > Match new photo first.'); photoSolve(); const c = M.photo.cam; if (c) flyTo({ eye: c.eye.slice(), target: c.target.slice(), up: c.up.slice(), fov: c.fov, ortho: false }, ms ?? 400); }
// Keep photo and model aligned when the window changes size.
const photoResize = () => { if (photoLive()) { photoSolve(); const c = M.photo.cam; cam.eye = c.eye.slice(); cam.target = c.target.slice(); cam.up = c.up.slice(); cam.fov = c.fov; } };
async function matchPhoto() { const f = await openPicker('image/*'); if (!f) return; const u = URL.createObjectURL(f); try { await usePhoto({ src: u }); M.dirty = true; setTool('match'); } catch { toast('That picture could not be read.'); } URL.revokeObjectURL(u); }
// The tool that drags the lines. h is the point being dragged, hv the one under the cursor.
T.match = {
  name: 'Match photo', label: 'Eye height', cursor: 'default', drag: true, always: true, hint: 'Drag the ends of the red lines along edges that run one way, the green lines along edges at a right angle to them, and the yellow dot to a corner on the ground. Type the height the photo was taken from to set the scale.',
  on() { this.h = null; if (!M.photo) return setTool('select'); photoView(0); setVcb('Eye height', fmt(M.photo.eye)); syncUI(); }, cancel() { setTool('line'); },
  xy(p) { const s = Math.min(view.w / M.photo.w, view.h / M.photo.h); return [view.w / 2 + p[0] * s, view.h / 2 - p[1] * s, s]; },
  near(e) { let b = 12, r = null; M.photo.pts.forEach((p, i) => { const [x, y] = this.xy(p), d = Math.hypot(x - e.x, y - e.y); if (d < b) { b = d; r = i; } }); return r; },
  down(e) { this.h = this.near(e); }, up() { this.h = null; },
  move(e) { if (this.h === null) { this.hv = this.near(e); over.style.cursor = this.hv === null ? 'default' : 'move'; return; } const s = this.xy([0, 0])[2]; M.photo.pts[this.h] = [(e.x - view.w / 2) / s, (view.h / 2 - e.y) / s]; M.dirty = true; if (photoSolve()) photoView(0); else setHint('These lines do not describe a view the camera could have. Check that the red pair and the green pair follow edges at right angles.'); if (M.photo.ok) setHint(this.hint); redraw(); reover(); },
  enter(s) { const l = parseLen(s); if (!(l > 0)) return false; M.photo.eye = l; if (photoSolve()) photoView(0); setVcb('Eye height', fmt(l)); return true; },
  draw() {
    const p = M.photo; if (!p) return; const q = p.pts.map(v => this.xy(v)); for (let i = 0; i < 8; i += 2) { const [a, b] = [q[i], q[i + 1]], dx = b[0] - a[0], dy = b[1] - a[1], c = i < 4 ? COL.axis[0] : COL.axis[1]; ov.strokeStyle = c; ov.lineWidth = 1; ov.setLineDash([3, 4]); ov.beginPath(); ov.moveTo(a[0] - dx * 6, a[1] - dy * 6); ov.lineTo(b[0] + dx * 6, b[1] + dy * 6); ov.stroke(); ov.setLineDash([]); ov.lineWidth = 2.5; ov.beginPath(); ov.moveTo(a[0], a[1]); ov.lineTo(b[0], b[1]); ov.stroke(); for (const e of [a, b]) { ov.fillStyle = '#fff'; ov.lineWidth = 1.5; ov.fillRect(e[0] - 4.5, e[1] - 4.5, 9, 9); ov.strokeRect(e[0] - 4.5, e[1] - 4.5, 9, 9); } }
    ov.fillStyle = '#f2c531'; ov.strokeStyle = '#222'; ov.lineWidth = 1.5; ov.beginPath(); ov.arc(q[8][0], q[8][1], 6.5, 0, 7); ov.fill(); ov.stroke();
  },
};
