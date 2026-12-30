// render.js: everything drawn in 3-D, plus the camera.
// A frame is drawn in this order: shadow map, sky or photo, shadows on the ground, axes and guides,
// faces, selection, edges, section cut, selected edges. The 2-D overlay (labels, snapping dots, tool
// previews) is drawn separately in tools.js.
// ───────────────────────── WebGL2 renderer ─────────────────────────
// Draws only when something changed. Faces are one buffer per definition, edges are
// instanced screen-space quads, so silhouettes ("profiles") are decided on the GPU.
const canvas = document.getElementById('gl');
const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'low-power' });
// Textures are TEX × TEX pixels; one array texture holds all LAYERS of them.
const TEX = 128, LAYERS = 32;
// The shaders, kept short on purpose. Suffix V = vertex shader, F = fragment shader. Shared names: M
// model matrix, VP view × projection, L light matrix, N normal matrix, clip the section plane (points
// with dot(clip.xyz, p) > clip.w are cut away), paper the background color.
const GLSL = {
  head: `#version 300 es
precision highp float;precision highp int;precision highp sampler2DArray;precision highp sampler2DShadow;
`,
  // Faces. lay carries the texture layers and flags for "unpainted", so that a painted group (inst)
  // can color the unpainted faces inside it.
  faceV: `layout(location=0) in vec3 p;layout(location=1) in vec3 n;layout(location=2) in vec2 uv;layout(location=3) in vec4 cf;layout(location=4) in vec4 cb;layout(location=5) in vec4 lay;
uniform mat4 M,VP,L;uniform mat3 N;uniform vec4 inst;uniform float instLay;
out vec3 vn,vw;out vec2 vuv;out vec4 vf,vb;out vec4 vs;flat out vec2 vl;
void main(){vec4 w=M*vec4(p,1.);vw=w.xyz;vn=N*n;vuv=uv;vf=cf;vb=cb;vl=lay.xy*255.;
if(inst.a>0.){if(lay.z>.5){vf=inst;vl.x=instLay;}if(lay.w>.5){vb=inst;vl.y=instLay;}}
vs=L*w;gl_Position=VP*w;}`,
  // mode is the face style: 0 hidden line, 1 shaded, 1.3 monochrome, 2 textured. fade dims what is
  // outside the group being edited. fog = [start, end, on].
  faceF: `in vec3 vn,vw;in vec2 vuv;in vec4 vf,vb;in vec4 vs;flat in vec2 vl;
uniform vec3 eye,sun;uniform vec4 clip;uniform float ortho;uniform vec3 fwd;uniform float mode,fade,flipF,shOn,sh1,sh2;uniform sampler2DArray tex;uniform sampler2DShadow shm;uniform vec2 sizes[${LAYERS}];uniform vec3 paper;uniform vec3 fog;
out vec4 o;
void main(){if(dot(clip.xyz,vw)>clip.w)discard;
bool f=gl_FrontFacing==(flipF<.5);vec4 c=f?vf:vb;int l=int((f?vl.x:vl.y)+.5);
if(mode>1.5&&l>0){vec4 t=texture(tex,vec3(vuv/sizes[l],float(l)));c=vec4(t.rgb,c.a);}
if(mode<.5)c=vec4(paper,1.);if(mode>1.2&&mode<1.4)c=f?vec4(.98,.97,.933,1.):vec4(.588,.659,.557,1.);
vec3 n=normalize(vn);vec3 v=ortho>.5?-fwd:normalize(eye-vw);if(dot(n,v)<0.)n=-n;
if(mode>.5){float k=.70+.21*max(dot(n,normalize(v+vec3(0.,0.,.35))),0.)+.13*max(dot(n,sun),0.);
if(shOn>.5){float d=dot(n,sun),s=0.;if(d>0.){vec3 q=vs.xyz*.5+.5;float b=.0008+.002*(1.-d);for(int i=0;i<4;i++)s+=texture(shm,vec3(q.xy+(vec2(i&1,i>>1)-.5)/2048.,q.z-b));s*=.25;}
k=mix(sh2,sh1,s*smoothstep(0.,.25,d))*(.88+.12*max(dot(n,v),0.));}
c.rgb*=k;}
c.rgb=mix(c.rgb,paper,fade);if(fog.z>0.)c.rgb=mix(c.rgb,paper,clamp((dot(vw-eye,fwd)-fog.x)/(fog.y-fog.x),0.,1.));o=c;}`,
  // Edges. Each is an instanced quad widened to w pixels on screen. n1 and n2 are the normals of the
  // two faces: when one faces the eye and the other does not, the edge is a silhouette and gets the
  // profile width. jit, ext, ends and seed make the sketchy styles; cue makes near lines thicker; axc
  // colors lines by axis; pull moves lines a hair towards the eye so that faces do not swallow them.
  edgeV: `layout(location=0) in vec3 a;layout(location=1) in vec3 b;layout(location=2) in vec3 n1;layout(location=3) in vec3 n2;layout(location=4) in vec4 k;
uniform mat4 M,V,P;uniform mat3 N;uniform vec3 eye,fwd;uniform float ortho,wE,wP,only,pull,jit,ext,ends,seed,axc;uniform vec2 vpt;uniform vec3 cue;out vec3 vw;out float hid;out vec3 ac;
vec2 rnd(vec3 p,float s){vec3 q=fract(p*vec3(.01031,.0103,.00973)+s*.137);q+=dot(q,q.yzx+33.33);return fract((q.xx+q.yz)*q.zy)*2.-1.;}
void main(){vec3 A=(M*vec4(a,1.)).xyz,B=(M*vec4(b,1.)).xyz;vec3 v=ortho>.5?-fwd:eye-A;
float faces=k.x*255.;bool soft=k.y>.5;hid=k.z;
bool prof=faces<1.5&&faces>.5||faces>1.5&&faces<2.5&&dot(N*n1,v)*dot(N*n2,v)<0.;
float w=prof?wP:wE;if(only>0.)w=only;if(soft&&!prof&&only<=0.)w=0.;if(faces>2.5&&soft&&only<=0.)w=0.;
vec4 p=V*vec4(A,1.),q=V*vec4(B,1.);
if(ortho<.5){p.xyz*=pull;q.xyz*=pull;float z=-.5;if(p.z>z&&q.z>z)w=0.;else if(p.z>z)p=mix(q,p,(z-q.z)/(p.z-q.z));else if(q.z>z)q=mix(p,q,(z-p.z)/(q.z-p.z));}else{p.z+=(1.-pull)*4000.;q.z+=(1.-pull)*4000.;}
if(cue.z>0.&&only<=0.)w*=mix(1.7,.45,clamp((-p.z-cue.x)/(cue.y-cue.x),0.,1.));
vec4 cp=P*p,cq=P*q;vec2 s=cp.xy/cp.w*vpt,t=cq.xy/cq.w*vpt,d=t-s;float l=length(d);d=l>1e-4?d/l:vec2(1.,0.);
if(jit+ext+ends>0.){if(l>6.){float g=min(1.,l/110.);s+=(rnd(a+b*.37,seed)*jit-d*ext)*g;t+=(rnd(b+a*.37,seed+3.)*jit+d*ext)*g;}if(ends>0.){if(seed<.5)t=s+d*min(ends,l*.4);else s=t-d*min(ends,l*.4);w*=1.9;}d=normalize(t-s+vec2(1e-5,0.));cp.xy=s/vpt*cp.w;cq.xy=t/vpt*cq.w;}
vec3 wd=abs(normalize(B-A+vec3(1e-9)));ac=axc>.5?(wd.x>.9995?vec3(.78,.2,.18):wd.y>.9995?vec3(.16,.55,.22):wd.z>.9995?vec3(.18,.32,.8):vec3(-1.)):vec3(-1.);
int i=gl_VertexID;bool e=i==1||i==4||i==5;float sd=(i==2||i==3||i==5)?1.:-1.;
vec4 c=e?cq:cp;vw=e?B:A;vec2 off=(vec2(-d.y,d.x)*sd+d*(e?.5:-.5)*min(w-1.,1.))*w;
c.xy+=off/vpt*c.w;if(w<=0.)c=vec4(2.,2.,2.,1.);gl_Position=c;}`,
  edgeF: `in vec3 vw;in float hid;in vec3 ac;uniform vec4 clip,col;uniform vec3 eye,fwd,fog,paper;out vec4 o;void main(){if(dot(clip.xyz,vw)>clip.w)discard;if(hid>.5&&mod(floor(gl_FragCoord.x)+floor(gl_FragCoord.y),6.)>2.)discard;o=ac.x>=0.?vec4(ac,1.):col;if(fog.z>0.)o.rgb=mix(o.rgb,paper,clamp((dot(vw-eye,fwd)-fog.x)/(fog.y-fog.x),0.,1.));}`,
  // The matched photo as a backdrop, then plain colored lines (axes and guides, d carries the dashes),
  // then the sky and ground gradient.
  phF: `in vec2 q;uniform sampler2D ph;uniform vec2 sc;uniform vec3 paper;out vec4 o;void main(){vec2 p=q/sc;o=abs(p.x)>1.||abs(p.y)>1.?vec4(paper,1.):vec4(texture(ph,p*vec2(.5,-.5)+.5).rgb,1.);}`,
  lineV: `layout(location=0) in vec3 p;layout(location=1) in vec4 c;layout(location=2) in float d;uniform mat4 VP;out vec4 vc;out float vd;void main(){vc=c;vd=d;gl_Position=VP*vec4(p,1.);}`,
  lineF: `in vec4 vc;in float vd;out vec4 o;void main(){if(vd>0.&&fract(vd)>.55)discard;o=vc;}`,
  skyV: `out vec2 q;void main(){q=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);gl_Position=vec4(q,.99999,1.);}`,
  skyF: `in vec2 q;uniform vec3 fwd,rt,up,sky,gnd,paper;uniform float on;out vec4 o;void main(){if(on<.5){o=vec4(paper,1.);return;}float z=normalize(fwd+rt*q.x+up*q.y).z;vec3 a=mix(paper,sky,smoothstep(0.,.55,z)),b=mix(mix(gnd,paper,.55),gnd,smoothstep(0.,.35,-z));o=vec4(mix(b,a,smoothstep(-.002,.002,z)),1.);}`,
  // sh writes the shadow map; gs draws the shadow that falls on the ground.
  shV: `layout(location=0) in vec3 p;uniform mat4 M,L;out vec3 vw;void main(){vec4 w=M*vec4(p,1.);vw=w.xyz;gl_Position=L*w;}`,
  shF: `in vec3 vw;uniform vec4 clip;void main(){if(dot(clip.xyz,vw)>clip.w)discard;}`,
  gsV: `uniform mat4 VP,L;uniform vec4 box;out vec4 vs;void main(){vec2 c=vec2(gl_VertexID&1,gl_VertexID>>1);vec4 w=vec4(mix(box.xy,box.zw,c),0.,1.);vs=L*w;gl_Position=VP*w;}`,
  gsF: `in vec4 vs;uniform sampler2DShadow shm;uniform float dark;out vec4 o;void main(){vec3 q=vs.xyz*.5+.5;float s=0.;if(q.x<0.||q.x>1.||q.y<0.||q.y>1.)discard;for(int i=0;i<4;i++)s+=texture(shm,vec3(q.xy+(vec2(i&1,i>>1)-.5)/2048.,q.z-.0006));o=vec4(.12,.12,.16,dark*(1.-s*.25));}`,
  // Selected faces get a dot pattern; the hovered face gets a light tint.
  selV: `layout(location=0) in vec3 p;uniform mat4 M,VP;out vec3 vw;void main(){vec4 w=M*vec4(p,1.);vw=w.xyz;gl_Position=VP*w;}`,
  selF: `in vec3 vw;uniform vec4 clip,col;uniform float dots;out vec4 o;void main(){if(dot(clip.xyz,vw)>clip.w)discard;ivec2 g=ivec2(gl_FragCoord.xy/dots);if(((g.x&3)!=0||(g.y&1)!=0||((g.y>>1&1)*2+g.x&3)!=0)&&col.a>.99)discard;o=col;}`,
};
// Compile and link a pair of shaders and look up all their uniforms.
function program(v, f) {
  const p = gl.createProgram();
  for (const [t, s] of [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]]) {
    const h = gl.createShader(t); gl.shaderSource(h, GLSL.head + GLSL[s]); gl.compileShader(h);
    if (!gl.getShaderParameter(h, gl.COMPILE_STATUS)) throw new Error(s + ': ' + gl.getShaderInfoLog(h));
    gl.attachShader(p, h);
  }
  gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {}; for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) { const a = gl.getActiveUniform(p, i), k = a.name.replace('[0]', ''); u[k] = gl.getUniformLocation(p, a.name); }
  return { p, u };
}
let PR, texArr, shTex, shFbo, dynBuf, emptyVao, bufs = new Map();

// ── camera ──
// eye and target are points in mm, up is a direction, fov is the vertical angle in degrees, ortho =
// parallel projection.
const cam = { eye: [6000, -8000, 5000], target: [0, 0, 0], up: [0, 0, 1], fov: 35, ortho: false };
const view = { w: 1, h: 1, dpr: 1 };
let mats; // V, P, VP and the frame vectors of the last camera update
// Forward, right, up and distance. Falls back to another "up" when looking straight down.
function camFrame() {
  const f = norm(sub(cam.target, cam.eye)); let r = cross(f, cam.up);
  if (len(r) < 1e-6) r = cross(f, [0, 1, 0]); r = norm(r);
  return { f, r, u: cross(r, f), d: dist(cam.eye, cam.target) };
}
// Rebuild the matrices. Near and far planes are fitted to the model, which keeps depth precision good
// for both a watch and a town.
function updateCamera() {
  const { f, r, u, d } = camFrame(), asp = view.w / view.h, th = Math.tan(cam.fov * Math.PI / 360), e = cam.eye;
  const bb = defBB(M.root).slice(); bbAdd(bb, [0, 0, 0]);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < 8; i++) { const z = dot(sub([bb[i & 1 ? 3 : 0], bb[i & 2 ? 4 : 1], bb[i & 4 ? 5 : 2]], e), f); lo = Math.min(lo, z); hi = Math.max(hi, z); }
  const V = [r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, -dot(r, e), -dot(u, e), dot(f, e), 1];
  let P, far = Math.max(hi, d) * 1.6 + 1000, near;
  if (cam.ortho) {
    const h = th * d, w = h * asp; near = Math.min(lo, -d * 4) - 1000;
    P = [1 / w, 0, 0, 0, 0, 1 / h, 0, 0, 0, 0, -2 / (far - near), 0, 0, 0, -(far + near) / (far - near), 1];
  } else {
    near = Math.max(lo * 0.8, far / 20000, 0.6); near = Math.min(near, d * 0.2 + 1);
    P = [1 / th / asp, 0, 0, 0, 0, 1 / th, 0, 0, 0, 0, -(far + near) / (far - near), -1, 0, 0, -2 * far * near / (far - near), 0];
  }
  mats = { V, P, VP: M4.mul(P, V), f, r, u, d, th, asp, far, near, lo, hi };
}
// world → css pixels; z is the distance in front of the eye
function toScreen(p) {
  const s = sub(p, cam.eye), z = dot(s, mats.f), k = cam.ortho ? mats.th * mats.d : mats.th * z;
  return [view.w / 2 * (1 + dot(s, mats.r) / (k * mats.asp)), view.h / 2 * (1 - dot(s, mats.u) / k), z];
}
// A pixel becomes a ray: o origin, d direction.
function rayAt(x, y) {
  const a = (x / view.w * 2 - 1) * mats.th * mats.asp, b = (1 - y / view.h * 2) * mats.th;
  // In parallel projection the ray starts behind the nearest corner of the model, since everything
  // there is drawn too.
  if (cam.ortho) return { o: add(mad(cam.eye, mats.f, Math.min(mats.lo, -mats.d * 4) - 1000), add(mul(mats.r, a * mats.d), mul(mats.u, b * mats.d))), d: mats.f };
  return { o: cam.eye, d: norm(add(mats.f, add(mul(mats.r, a), mul(mats.u, b)))) };
}
const pxAt = p => 2 * mats.th * (cam.ortho ? mats.d : Math.max(1, dot(sub(p, cam.eye), mats.f))) / view.h; // mm per pixel there

// ── buffers ──
// Shown unless hidden or on a layer that is switched off.
const visible = x => !(x.hid && !M.showHidden) && M.layers[x.layer]?.vis !== false;
const packN = (A, o, n) => { A[o] = n[0]; A[o + 1] = n[1]; A[o + 2] = n[2]; };
const hex = c => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
function cornerNormal(f, v) { // average across smooth edges only
  let hit = false; for (const e of v.e) if (e.smooth && e.f.has(f)) { hit = true; break; }
  const n0 = plane(f).n; if (!hit) return n0;
  const seen = new Set([f]), st = [f]; let s = [0, 0, 0];
  while (st.length) {
    const g = st.pop(), n = plane(g).n; s = add(s, dot(n, n0) < -0.2 ? neg(n) : n);
    for (const e of v.e) if (e.smooth && e.f.has(g)) for (const h of e.f) if (!seen.has(h)) { seen.add(h); st.push(h); }
  }
  return len(s) > 1e-3 ? norm(s) : n0;
}
// Upload one definition to the GPU. Rebuilt only when the definition changed (ver) or a color or layer
// did (M.look). Instances share the buffers of their definition.
function buildDef(d) {
  let b = bufs.get(d); const key = d.ver + ':' + M.look;
  if (b && b.key === key) return b;
  if (!b) { bufs.set(d, b = { fv: gl.createVertexArray(), fb: gl.createBuffer(), ev: gl.createVertexArray(), eb: gl.createBuffer() }); }
  b.key = key;
  // faces, opaque first then see-through
  const op = [], tr = []; let n = 0;
  for (const f of d.F) { if (!visible(f)) continue; const T = tris(f); n += T.length; ((M.mats[f.mat]?.a ?? 1) < 1 || (M.mats[f.back]?.a ?? 1) < 1 ? tr : op).push(f); }
  // 44 bytes per corner: position 12, normal 12, texture coordinates 8, front color 4, back color 4,
  // flags 4.
  const ST = 44, buf = new ArrayBuffer(n * ST), F = new Float32Array(buf), B = new Uint8Array(buf); let o = 0;
  // Texture coordinates are plain millimetres in the plane of the face, turned and scaled by f.uv when
  // the texture has been repositioned.
  const put = f => {
    const T = tris(f), c = plane(f), uv = f.uv, [u0, w0] = basis(c.n), ca = uv ? Math.cos(uv.r) / uv.s : 1, sa = uv ? Math.sin(uv.r) / uv.s : 0, u = uv ? add(mul(u0, ca), mul(w0, sa)) : u0, w = uv ? add(mul(w0, ca), mul(u0, -sa)) : w0, mf = M.mats[f.mat] || M.mats[0], mb = M.mats[f.back] || M.mats[0];
    const cf = f.mat ? mf.rgb : M.front, cb = f.back ? mb.rgb : M.back;
    for (const v of T) {
      const q = o / 4, p = v.p, N = cornerNormal(f, v);
      F[q] = p[0]; F[q + 1] = p[1]; F[q + 2] = p[2]; F[q + 3] = N[0]; F[q + 4] = N[1]; F[q + 5] = N[2]; F[q + 6] = dot(u, p) - (uv ? uv.x : 0); F[q + 7] = dot(w, p) - (uv ? uv.y : 0);
      B[o + 32] = cf[0]; B[o + 33] = cf[1]; B[o + 34] = cf[2]; B[o + 35] = (f.mat ? mf.a : 1) * 255; B[o + 36] = cb[0]; B[o + 37] = cb[1]; B[o + 38] = cb[2]; B[o + 39] = (f.back ? mb.a : 1) * 255;
      B[o + 40] = f.mat ? mf.tex | 0 : 0; B[o + 41] = f.back ? mb.tex | 0 : 0; B[o + 42] = f.mat ? 0 : 255; B[o + 43] = f.back ? 0 : 255; o += ST;
    }
  };
  op.forEach(put); b.nOp = o / ST; tr.forEach(put); b.nAll = o / ST;
  gl.bindVertexArray(b.fv); gl.bindBuffer(gl.ARRAY_BUFFER, b.fb); gl.bufferData(gl.ARRAY_BUFFER, B, gl.DYNAMIC_DRAW);
  [[0, 3, gl.FLOAT, 0, 0], [1, 3, gl.FLOAT, 0, 12], [2, 2, gl.FLOAT, 0, 24], [3, 4, gl.UNSIGNED_BYTE, 1, 32], [4, 4, gl.UNSIGNED_BYTE, 1, 36], [5, 4, gl.UNSIGNED_BYTE, 1, 40]].forEach(([l, s, t, m, off]) => { gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, s, t, !!m, ST, off); });
  b.ne = fillEdges(b.ev, b.eb, [...d.E].filter(visible));
  gl.bindVertexArray(null);
  return b;
}
// 52 bytes per edge: two points, two face normals, then the number of faces, soft and hidden.
function fillEdges(vao, vb, edges) {
  const ES = 52, eb = new ArrayBuffer(edges.length * ES), E = new Float32Array(eb), K = new Uint8Array(eb);
  edges.forEach((e, i) => {
    const q = i * 13, [f, g] = e.f; packN(E, q, e.a.p); packN(E, q + 3, e.b.p);
    if (f) packN(E, q + 6, plane(f).n);
    if (g) { let n = plane(g).n; if (runs(f, e) === runs(g, e)) n = neg(n); packN(E, q + 9, n); }
    K[i * ES + 48] = Math.min(3, e.f.size); K[i * ES + 49] = e.soft ? 255 : 0; K[i * ES + 50] = e.hid ? 255 : 0;
  });
  gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, eb, gl.DYNAMIC_DRAW);
  [[0, 3, gl.FLOAT, 0, 0], [1, 3, gl.FLOAT, 0, 12], [2, 3, gl.FLOAT, 0, 24], [3, 3, gl.FLOAT, 0, 36], [4, 4, gl.UNSIGNED_BYTE, 1, 48]].forEach(([l, s, t, m, off]) => { gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, s, t, !!m, ES, off); gl.vertexAttribDivisor(l, 1); });
  return edges.length;
}
// Whether face f runs along edge e from a to b. Two well-oriented neighbors run opposite ways.
const runs = (f, e) => { for (const L of f.loops) for (let i = 0, j = L.length - 1; i < L.length; j = i++) if (L[j] === e.a && L[i] === e.b) return true; return false; };

// ── textures: small tiles painted once on a canvas ──
// Put a picture, or the result of a painting function, into texture layer i.
function setLayer(i, src) {
  const c = document.createElement('canvas'); c.width = c.height = TEX; const x = c.getContext('2d'); typeof src === 'function' ? src(x, TEX) : x.drawImage(src, 0, 0, TEX, TEX);
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, texArr); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, TEX, TEX, 1, gl.RGBA, gl.UNSIGNED_BYTE, c); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.generateMipmap(gl.TEXTURE_2D_ARRAY); return c;
}
// Create all GPU objects. Runs again if the browser loses and restores the graphics context.
function initGL() {
  if (!gl) return false;
  PR = { face: program('faceV', 'faceF'), edge: program('edgeV', 'edgeF'), line: program('lineV', 'lineF'), sky: program('skyV', 'skyF'), ph: program('skyV', 'phF'), sh: program('shV', 'shF'), gs: program('gsV', 'gsF'), sel: program('selV', 'selF') };
  bufs = new Map(); emptyVao = gl.createVertexArray();
  dynBuf = { lv: gl.createVertexArray(), lb: gl.createBuffer(), sv: gl.createVertexArray(), sb: gl.createBuffer(), ev: gl.createVertexArray(), eb: gl.createBuffer(), cv: gl.createVertexArray(), cb: gl.createBuffer() };
  texArr = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D_ARRAY, texArr); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 8, gl.RGBA8, TEX, TEX, LAYERS);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  const an = gl.getExtension('EXT_texture_filter_anisotropic'); if (an) gl.texParameteri(gl.TEXTURE_2D_ARRAY, an.TEXTURE_MAX_ANISOTROPY_EXT, 4);
  shTex = null;
  return true;
}
// The 2048 × 2048 shadow map, made the first time shadows are needed.
function shadowTarget() {
  if (shTex) return;
  shTex = gl.createTexture(); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, shTex); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, 2048, 2048);
  for (const [k, v] of [[gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE], [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  shFbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, shFbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shTex, 0); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.activeTexture(gl.TEXTURE0);
}
function sunDir() { // low-precision solar position, y is north
  const { month, day, hour, lat } = M.sun, N = (month - 1) * 30.44 + day, r = Math.PI / 180, dec = -23.44 * r * Math.cos(2 * Math.PI * (N + 10) / 365), h = (hour - 12) * 15 * r, la = lat * r;
  const e = [-Math.cos(dec) * Math.sin(h), Math.sin(dec) * Math.cos(la) - Math.cos(dec) * Math.cos(h) * Math.sin(la), Math.sin(dec) * Math.sin(la) + Math.cos(dec) * Math.cos(h) * Math.cos(la)];
  return norm(e);
}

// ── frame ──
// redraw() asks for a new frame; drawFrame() runs at most once per screen refresh (see loop in ui.js).
let needDraw = true, frameMs = 0, cutKey = '', cutN = 0;
const redraw = () => { needDraw = true; wake(); };
// every visible definition with its world matrix; 'dim' marks what lies outside the group being edited
const instM = (i, m) => { // a face-me component turns about its upright to look at the eye
  if (!i.def.face || M.path.includes(i)) return i.m; const e = cam.ortho ? null : M4.pt(M4.inv(m), cam.eye), a = i.m, v = e ? [e[0] - a[12], e[1] - a[13]] : [-mats.f[0], -mats.f[1]], l = Math.hypot(v[0], v[1]); if (l < 1e-6) return a;
  const [x, y] = [v[0] / l, v[1] / l], s = [len(a.slice(0, 3)), len(a.slice(4, 7)), len(a.slice(8, 11))]; return [-y * s[0], x * s[0], 0, 0, -x * s[1], -y * s[1], 0, 0, 0, 0, s[2], 0, a[12], a[13], a[14], 1];
};
// Visits the model and everything nested in it: cb(definition, world matrix, active, material).
function eachInstance(cb) {
  const ed = M.path;
  // a definition counts as active only once the whole edit path has been followed
  const go = (d, m, depth, on, mat) => {
    const act = on && depth >= ed.length; cb(d, m, act, mat);
    for (const i of d.I) { const next = on && (depth >= ed.length || ed[depth] === i); if (visible(i)) go(i.def, M4.mul(m, instM(i, m)), depth + 1, next, i.mat || mat); }
  };
  go(M.root, M4.id(), 0, true, 0);
}
// Matrix for normals (inverse transpose), so that stretched groups are still lit correctly.
const N3 = m => { const i = M4.inv(m), s = M4.det(m) < 0 ? -1 : 1; return [i[0] * s, i[4] * s, i[8] * s, i[1] * s, i[5] * s, i[9] * s, i[2] * s, i[6] * s, i[10] * s]; };
// The active section plane as [normal, distance], or one that cuts nothing.
function clipPlane() { const s = M.section && M.root.A.has(M.section) ? M.section : null; return s && M.cutOn ? [...s.n, dot(s.n, s.p) + 0.01] : [0, 0, 0, 1]; }
function drawFrame() {
  const t0 = performance.now(), W = canvas.width, H = canvas.height, st = M.style; updateCamera();
  const items = []; eachInstance((d, m, act, mat) => items.push({ b: buildDef(d), m, act, mat, n: N3(m), flip: M4.det(m) < 0, d }));
  const clip = clipPlane(), sun = sunDir(), shOn = M.shadows && sun[2] > 0.02 && st.face > 0 && !st.xray; let L = M4.id();
  gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND); gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.depthFunc(gl.LEQUAL);
  const bb = defBB(M.root);
  if (shOn && bb[0] <= bb[3]) {
    shadowTarget(); const c = [(bb[0] + bb[3]) / 2, (bb[1] + bb[4]) / 2, (bb[2] + bb[5]) / 2], R = dist(c, [bb[3], bb[4], bb[5]]) + 1, [u, w] = basis(sun);
    // fit the light box to the model plus where its shadow lands on the ground
    let hx = 1, hy = 1; for (let i = 0; i < 8; i++) { const p = sub([bb[i & 1 ? 3 : 0], bb[i & 2 ? 4 : 1], bb[i & 4 ? 5 : 2]], c); hx = Math.max(hx, Math.abs(dot(p, u))); hy = Math.max(hy, Math.abs(dot(p, w))); }
    hx *= 1.02; hy *= 1.02; const Z = R * 1.05 + Math.max(0, bb[5]) / Math.max(sun[2], .05);
    L = [u[0] / hx, w[0] / hy, -sun[0] / Z, 0, u[1] / hx, w[1] / hy, -sun[1] / Z, 0, u[2] / hx, w[2] / hy, -sun[2] / Z, 0, -dot(u, c) / hx, -dot(w, c) / hy, dot(sun, c) / Z, 1];
    gl.bindFramebuffer(gl.FRAMEBUFFER, shFbo); gl.viewport(0, 0, 2048, 2048); gl.clear(gl.DEPTH_BUFFER_BIT); gl.useProgram(PR.sh.p); gl.uniformMatrix4fv(PR.sh.u.L, false, L); gl.uniform4fv(PR.sh.u.clip, clip);
    gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 2);
    for (const i of items) if (i.b.nOp) { gl.uniformMatrix4fv(PR.sh.u.M, false, i.m); gl.bindVertexArray(i.b.fv); gl.drawArrays(gl.TRIANGLES, 0, i.b.nOp); }
    gl.disable(gl.POLYGON_OFFSET_FILL); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  // Fog and depth cue run from the nearest to the furthest corner of the model.
  const R0 = Math.max(mats.lo, 0), R1 = Math.max(mats.hi, R0 + 1), fg = st.fog, fogU = fg?.on && !cam.ortho ? [R0 + (R1 - R0) * fg.a, R0 + (R1 - R0) * Math.max(fg.b, fg.a + .01), 1] : [0, 1, 0];
  gl.viewport(0, 0, W, H); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  const { f, r, u } = mats, paper = M.paper;
  // Backdrop: the matched photo when the camera is exactly on it, otherwise sky and ground.
  const pic = photoOn(); if (pic) { const p = PR.ph; gl.useProgram(p.p); gl.disable(gl.DEPTH_TEST); gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, pic.tex); gl.uniform1i(p.u.ph, 2); gl.uniform2f(p.u.sc, ...pic.sc); gl.uniform3fv(p.u.paper, paper); gl.activeTexture(gl.TEXTURE0); gl.bindVertexArray(emptyVao); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.enable(gl.DEPTH_TEST); }
  else { const p = PR.sky; gl.useProgram(p.p); gl.disable(gl.DEPTH_TEST); gl.uniform3fv(p.u.fwd, f); const k = cam.ortho ? 0.0001 : mats.th; gl.uniform3fv(p.u.rt, mul(r, k * mats.asp)); gl.uniform3fv(p.u.up, mul(u, k)); gl.uniform3fv(p.u.sky, M.sky); gl.uniform3fv(p.u.gnd, M.gnd); gl.uniform3fv(p.u.paper, paper); gl.uniform1f(p.u.on, st.sky && !cam.ortho && st.face > 0.5 ? 1 : 0); gl.bindVertexArray(emptyVao); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.enable(gl.DEPTH_TEST); }
  // A see-through dark sheet on the ground wherever the sun does not reach.
  if (shOn && bb[0] <= bb[3] && cam.eye[2] > 0) {
    const p = PR.gs, k = Math.max(0, bb[5]) / sun[2], sx = -sun[0] * k, sy = -sun[1] * k; gl.useProgram(p.p); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
    gl.uniformMatrix4fv(p.u.VP, false, mats.VP); gl.uniformMatrix4fv(p.u.L, false, L); gl.uniform4f(p.u.box, Math.min(bb[0], bb[0] + sx) - 10, Math.min(bb[1], bb[1] + sy) - 10, Math.max(bb[3], bb[3] + sx) + 10, Math.max(bb[4], bb[4] + sy) + 10); gl.uniform1i(p.u.shm, 1); gl.uniform1f(p.u.dark, .38 * (fogU[2] ? .4 : 1)); gl.bindVertexArray(emptyVao);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, shTex); gl.activeTexture(gl.TEXTURE0); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); gl.disable(gl.BLEND); gl.depthMask(true);
  }
  drawLines();
  // faces
  if (st.face >= 0) {
    const p = PR.face, q = p.u; gl.useProgram(p.p); gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1, 1);
    gl.uniformMatrix4fv(q.VP, false, mats.VP); gl.uniformMatrix4fv(q.L, false, L); gl.uniform3fv(q.eye, cam.eye); gl.uniform3fv(q.fwd, f); gl.uniform3fv(q.sun, shOn ? sun : norm([-.35, -.55, .75])); gl.uniform4fv(q.clip, clip); gl.uniform1f(q.ortho, cam.ortho ? 1 : 0);
    gl.uniform1f(q.mode, st.face); gl.uniform1f(q.shOn, shOn ? 1 : 0); gl.uniform1f(q.sh1, M.sun.light); gl.uniform1f(q.sh2, M.sun.dark); gl.uniform3fv(q.paper, paper); gl.uniform3fv(q.fog, fogU); gl.uniform1i(q.tex, 0); gl.uniform1i(q.shm, 1); gl.uniform2fv(q.sizes, M.texSizes);
    if (!shTex) shadowTarget(); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, shTex); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, texArr);
    // pass(0) draws opaque faces, pass(1) see-through ones, blended on top without writing depth.
    const pass = tr => { for (const i of items) { const a = tr === 1 ? i.b.nOp : 0, n = tr === 1 ? i.b.nAll - i.b.nOp : i.b.nOp; const im = i.mat && M.mats[i.mat], see = im && im.a < 1; const lo = see ? (tr === 1 ? 0 : -1) : a, cnt = see ? (tr === 1 ? i.b.nAll : 0) : n; if (cnt <= 0 || lo < 0) continue; gl.uniformMatrix4fv(q.M, false, i.m); gl.uniformMatrix3fv(q.N, false, i.n); gl.uniform1f(q.flipF, i.flip ? 1 : 0); gl.uniform1f(q.fade, i.act ? 0 : .55); gl.uniform4f(q.inst, ...(im ? [im.rgb[0] / 255, im.rgb[1] / 255, im.rgb[2] / 255, im.a] : [0, 0, 0, 0])); gl.uniform1f(q.instLay, im ? im.tex | 0 : 0); gl.bindVertexArray(i.b.fv); gl.drawArrays(gl.TRIANGLES, lo, cnt); } };
    if (st.xray) { gl.enable(gl.BLEND); gl.blendColor(0, 0, 0, .5); gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA); gl.depthMask(false); pass(0); pass(1); gl.depthMask(true); gl.disable(gl.BLEND); }
    else { pass(0); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); pass(1); gl.depthMask(true); gl.disable(gl.BLEND); }
    gl.disable(gl.POLYGON_OFFSET_FILL);
  }
  drawSelFaces(clip);
  // edges
  const p = PR.edge, q = p.u, dp = view.dpr; gl.useProgram(p.p);
  gl.uniformMatrix4fv(q.V, false, mats.V); gl.uniformMatrix4fv(q.P, false, mats.P); gl.uniform3fv(q.eye, cam.eye); gl.uniform3fv(q.fwd, f); gl.uniform1f(q.ortho, cam.ortho ? 1 : 0); gl.uniform2f(q.vpt, W, H); gl.uniform4fv(q.clip, clip); gl.uniform1f(q.only, 0); gl.uniform1f(q.pull, .9994); gl.uniform3fv(q.fog, fogU); gl.uniform3fv(q.paper, paper); gl.uniform3f(q.cue, R0, R1, st.cue ? 1 : 0); gl.uniform1f(q.axc, st.byAxis ? 1 : 0);
  // Sketchy styles draw the same lines several times with different seeds.
  const sk = (j, e, n, s) => { gl.uniform1f(q.jit, j * dp * 2); gl.uniform1f(q.ext, e * dp * 2); gl.uniform1f(q.ends, n * dp * 2); gl.uniform1f(q.seed, s); }; sk(0, 0, 0, 0);
  gl.uniform1f(q.wE, st.edges ? Math.max(1, dp) : 0); gl.uniform1f(q.wP, st.profiles ? (st.pw || 2.2) * dp : st.edges ? Math.max(1, dp) : 0);
  const edges = (vao, n, m, nn, col) => { gl.uniformMatrix4fv(q.M, false, m); gl.uniformMatrix3fv(q.N, false, nn); gl.uniform4fv(q.col, col); gl.bindVertexArray(vao); gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, n); };
  const inked = () => { for (const i of items) if (i.b.ne) edges(i.b.ev, i.b.ne, i.m, i.n, i.act ? [...M.edge, 1] : [...lerp(M.edge, paper, .55), 1]); };
  if (st.edges || st.profiles) { for (let n = 0; n < (st.jit ? st.strokes || 2 : 1); n++) { sk(st.jit || 0, st.ext || 0, 0, n); inked(); } if (st.ends) for (const n of [0, 1]) { sk(0, 0, st.ends, n); inked(); } sk(0, 0, 0, 0); }
  gl.uniform1f(q.axc, 0); gl.uniform3f(q.fog, 0, 1, 0);
  // the cut outline of a section plane, then the selection on top
  if (clip[0] || clip[1] || clip[2]) { const n = cutEdges(items, clip); if (n) { gl.uniform4f(q.clip, 0, 0, 0, 1); gl.uniform1f(q.only, 3 * dp); edges(dynBuf.cv, n, M4.id(), [1, 0, 0, 0, 1, 0, 0, 0, 1], [.1, .1, .12, 1]); gl.uniform4fv(q.clip, clip); } }
  // Selected edges and the boxes round selected groups, pulled further forward to stay visible. Locked
  // groups get a red box.
  const sel = [...M.sel].filter(x => x.k === 'e'); const box = selBoxes();
  if (sel.length) { gl.uniform1f(q.only, 2.4 * dp); gl.uniform1f(q.pull, .998); const n = fillEdges(dynBuf.ev, dynBuf.eb, sel), w = ctxM(); edges(dynBuf.ev, n, w, N3(w), M.selCol); }
  if (box.length) { gl.uniform1f(q.only, 1.6 * dp); gl.uniform1f(q.pull, .998); const n = fillEdges(dynBuf.ev, dynBuf.eb, box); edges(dynBuf.ev, n, M4.id(), [1, 0, 0, 0, 1, 0, 0, 0, 1], box.every(l => l.lock) ? [.8, .15, .1, 1] : M.selCol); }
  // Free the buffers of definitions that are no longer in the model.
  if (bufs.size > items.length + 60) { const live = new Set(items.map(i => i.d)); for (const [d, b] of bufs) if (!live.has(d)) { gl.deleteBuffer(b.fb); gl.deleteBuffer(b.eb); gl.deleteVertexArray(b.fv); gl.deleteVertexArray(b.ev); bufs.delete(d); } }
  gl.bindVertexArray(null); needDraw = false; frameMs = performance.now() - t0;
}
function drawSelFaces(clip) {
  const fs = [...M.sel].filter(x => x.k === 'f'), hv = M.hover && M.hover.k === 'f' ? [M.hover] : []; if (!fs.length && !hv.length) return;
  const p = PR.sel; gl.useProgram(p.p); gl.uniformMatrix4fv(p.u.VP, false, mats.VP); gl.uniform4fv(p.u.clip, clip); gl.uniform1f(p.u.dots, Math.max(1, Math.round(view.dpr)));
  gl.uniformMatrix4fv(p.u.M, false, ctxM()); gl.depthMask(false); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  for (const [l, a] of [[fs, 1], [hv, .22]]) if (l.length) {
    const A = new Float32Array(l.reduce((s, f) => s + tris(f).length, 0) * 3); let o = 0; for (const f of l) for (const v of tris(f)) { A[o++] = v.p[0]; A[o++] = v.p[1]; A[o++] = v.p[2]; }
    gl.bindVertexArray(dynBuf.sv); gl.bindBuffer(gl.ARRAY_BUFFER, dynBuf.sb); gl.bufferData(gl.ARRAY_BUFFER, A, gl.DYNAMIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);
    gl.uniform4f(p.u.col, M.selCol[0], M.selCol[1], M.selCol[2], a); gl.drawArrays(gl.TRIANGLES, 0, o / 3);
  }
  gl.disable(gl.BLEND); gl.depthMask(true);
}
// Stand-ins that look like edges to fillEdges, for boxes and section cuts.
const lineEdge = (a, b) => ({ a: { p: a }, b: { p: b }, f: new Set() });
function boxLines(bb, m) { const c = i => M4.pt(m, [bb[i & 1 ? 3 : 0], bb[i & 2 ? 4 : 1], bb[i & 4 ? 5 : 2]]), r = []; for (let i = 0; i < 8; i++) for (const b of [1, 2, 4]) if (!(i & b)) r.push(lineEdge(c(i), c(i | b))); return r; }
function selBoxes() { const w = ctxM(), r = []; for (const x of M.sel) if (x.k === 'i' && !x.def.empty) r.push(...boxLines(defBB(x.def), M4.mul(w, instM(x, w))).map(l => (x.lock && (l.lock = true), l))); return r; }
// Where the section plane slices each triangle. Kept until the model or the plane changes.
function cutEdges(items, c) {
  const key = J.ver + ':' + M.look + ':' + c.join(); if (key === cutKey) return cutN; cutKey = key; const out = [];
  for (const i of items) for (const f of i.d.F) {
    if (!visible(f)) continue; const T = tris(f);
    for (let k = 0; k < T.length; k += 3) {
      const P = [0, 1, 2].map(j => M4.pt(i.m, T[k + j].p)), s = P.map(p => dot(c, p) - c[3]), h = [];
      for (let j = 0; j < 3; j++) { const l = (j + 1) % 3; if ((s[j] > 0) !== (s[l] > 0)) h.push(lerp(P[j], P[l], s[j] / (s[j] - s[l]))); }
      if (h.length === 2) out.push(lineEdge(h[0], h[1]));
    }
  }
  return cutN = fillEdges(dynBuf.cv, dynBuf.cb, out);
}
function drawLines() { // axes, guides, section frames
  const A = [], R = Math.max(mats.far * 2, 1e5), dash = pxAt(cam.target) * 9;
  // Cut off whatever lies behind the eye here, because some graphics drivers drop such long lines whole.
  const nz = mats.near * 1.01 + .01, deep = p => dot(sub(p, cam.eye), mats.f) - nz;
  const seg = (a, b, c, d) => {
    const s = deep(a), t = deep(b), l = d ? dist(a, b) / d : 0; if (s < 0 && t < 0) return; let u = 0, w = 1; if (s < 0) u = s / (s - t); else if (t < 0) w = s / (s - t);
    A.push(...lerp(a, b, u), ...c, l * u + (d ? 1e-6 : 0), ...lerp(a, b, w), ...c, l * w);
  };
  if (M.style.axes) { for (const [i, c] of [[0, [.78, .2, .18, 1]], [1, [.18, .58, .24, 1]], [2, [.18, .32, .8, 1]]]) { seg(ORG, mad(ORG, AX[i], R), c, 0); const K = Math.min(R, dash * 900); seg(ORG, mad(ORG, AX[i], -K), [c[0], c[1], c[2], .8], dash / 2); } }
  if (M.showGuides) eachInstance((d, m) => { for (const g of d.G) if (g.dir && visible(g)) { const p = M4.pt(m, g.p), v = norm(M4.dir(m, g.dir)), K = Math.min(R, dash * 600), on = M.sel.has(g); seg(mad(p, v, -K), mad(p, v, K), on ? M.selCol : [.25, .25, .3, 1], dash); } });
  for (const s of M.root.A) if (s.t === 'sec' && M.showSec) { const q = secFrame(s), on = M.sel.has(s) ? M.selCol : M.section === s ? [.85, .45, .1, 1] : [.5, .5, .5, 1]; for (let i = 0; i < 4; i++) seg(q[i], q[(i + 1) % 4], on, 0); }
  if (!A.length) return;
  const p = PR.line; gl.useProgram(p.p); gl.uniformMatrix4fv(p.u.VP, false, mats.VP); gl.bindVertexArray(dynBuf.lv); gl.bindBuffer(gl.ARRAY_BUFFER, dynBuf.lb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(A), gl.DYNAMIC_DRAW);
  [[0, 3, 0], [1, 4, 12], [2, 1, 28]].forEach(([l, s, o]) => { gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, s, gl.FLOAT, false, 32, o); });
  gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.drawArrays(gl.LINES, 0, A.length / 8); gl.disable(gl.BLEND);
}
function secFrame(s) { // a frame a little larger than the model, in the plane
  const [u, w] = basis(s.n), bb = defBB(M.root); let a = -500, b = 500, c = -500, d = 500;
  if (bb[0] <= bb[3]) { a = c = Infinity; b = d = -Infinity; for (let i = 0; i < 8; i++) { const p = sub([bb[i & 1 ? 3 : 0], bb[i & 2 ? 4 : 1], bb[i & 4 ? 5 : 2]], s.p), x = dot(p, u), y = dot(p, w); a = Math.min(a, x); b = Math.max(b, x); c = Math.min(c, y); d = Math.max(d, y); } const g = Math.max(b - a, d - c) * .08 + 20; a -= g; b += g; c -= g; d += g; }
  const P = (x, y) => add(s.p, add(mul(u, x), mul(w, y))); return [P(a, c), P(b, c), P(b, d), P(a, d)];
}
