import { WALL_H } from './models.js';
import { theme } from '../theme.js';
import { staticMeshes, dynamicMeshes, wallClip, wallCaps, ceilingClip, renderMode, LIGHT_MAX, WALL_LIGHT_OCCLUDER_Z } from './scene.js';
import { parseColor } from './mesh.js';
import { projectPoint } from './mat.js';
import { initShadow, ensureTargets, sunMatrix, heightMatrix, shadowsEnabled, shadowConfig, shadowQuality } from './shadow.js';

// WebGL2 renderer. In the game, the GL canvas (`attachGlCanvas`) sits visibly behind the transparent 2D canvas, which
// punches holes (clearRect) where a 3D view goes, so the HUD, minimap and menus stay plain 2D without any per-frame
// GL->2D copy (slow in Firefox). Without an attached canvas (splash) it draws into one hidden canvas and copies the
// result into the given 2D context. WebGL2 is required: `drawGl` returns null only while the context is lost.

const HEIGHT_TOP = WALL_H + 1;

const VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNrm;
layout(location=2) in vec4 aCol;
uniform mat4 uVP;
out vec3 vN;
out vec4 vC;
out vec3 vW;
void main() {
  vN = aNrm; vC = aCol; vW = aPos;
  gl_Position = uVP * vec4(aPos, 1.0);
}`;

const FS = `#version 300 es
precision highp float;
in vec3 vN;
in vec4 vC;
in vec3 vW;
uniform vec4 uClip; // xy normal, z offset, w height: static geometry beyond the plane is cut above that height
uniform vec3 uEye, uSun, uSunCol, uAmbUp, uAmbDown, uFogCol;
uniform float uFogA, uFogB, uFogMax, uAdd;
const int NL = 24;
uniform int uNL;
uniform vec4 uLP[NL]; // xyz position, w radius
uniform vec3 uLC[NL];
uniform vec4 uLD[NL]; // xyz spot direction, w cone cosine (-2 = omni)
uniform float uLS[NL]; // 1: the light casts no shadows
uniform float uLE[NL]; // falloff exponent of the light's windowed distance curve (2 = steep, lower = flatter)
uniform float uTM; // > 0: ACES filmic tone mapping at this exposure (dark mode), so strong lights roll off instead of clipping
uniform mediump sampler2DShadow uSh; // sun shadow map
uniform sampler2D uHm; // top-down height map: highest surface
uniform sampler2D uUm; // lowest downward-facing surface (0 = none)
uniform mat4 uSM;
uniform vec4 uHB; // height map: level w, h; z top, z range
uniform vec2 uFX; // x: shadows/AO on (0|1), y: sun texel size
uniform vec4 uQ; // quality: sun taps, AO taps, light march steps, nearest lights that cast shadows
const float WALL_LIGHT_OCCLUDER_THRESHOLD = ${WALL_LIGHT_OCCLUDER_Z - 0.01};
out vec4 o;
float noise(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
float heightAt(vec2 q) { return uHB.z - texture(uHm, q / uHB.xy).r * uHB.w; }
float underAt(vec2 q) { float d = texture(uUm, q / uHB.xy).r; return d < 0.0005 ? -1.0 : uHB.z - d * uHB.w; }
// Soft sun shadow: 16 rotated Vogel-disc taps, each a hardware-filtered compare.
float sunShadow(vec3 p, vec3 n) {
  vec4 s = uSM * vec4(p + n * 0.04 + uSun * 0.02, 1.0);
  vec3 c = s.xyz * 0.5 + 0.5;
  if (c.x < 0.0 || c.x > 1.0 || c.y < 0.0 || c.y > 1.0 || c.z > 1.0) return 1.0;
  float rot = noise(gl_FragCoord.xy) * 6.2831853, sum = 0.0;
  for (int i = 0; i < 16; i++) {
    if (float(i) >= uQ.x) break;
    float a = float(i) * 2.3999632 + rot, r = sqrt((float(i) + 0.5) / uQ.x) * 3.5 * uFX.y;
    sum += texture(uSh, vec3(c.xy + vec2(cos(a), sin(a)) * r, c.z - 0.0004));
  }
  return sum / uQ.x;
}
// Ambient occlusion from the height map: taller neighbours within ~0.7 tiles darken the point.
float ambientOcc(vec3 p, vec3 n) {
  float side = length(n.xy), rot = noise(gl_FragCoord.xy + 17.0) * 6.2831853, occ = 0.0, tot = 0.0;
  vec2 o0 = p.xy + n.xy * 0.03;
  for (int i = 0; i < 12; i++) {
    if (float(i) >= uQ.y) break;
    float a = float(i) * 2.3999632 + rot, r = 0.08 + 0.62 * sqrt((float(i) + 0.5) / uQ.y);
    vec2 d = vec2(cos(a), sin(a));
    float w = side > 0.5 ? step(0.0, dot(d, n.xy)) : 1.0; // on a wall face only look outwards
    vec2 q = o0 + d * r;
    float h = heightAt(q);
    if (h > WALL_LIGHT_OCCLUDER_THRESHOLD) h = p.z; // wall-only blockers affect direct lights, not ambient occlusion
    float raised = underAt(q) > p.z + 0.15 ? 0.35 : 1.0; // raised cargo shades less
    occ += w * clamp((h - p.z - 0.05) / (r * 2.0 + 0.1), 0.0, 1.0) * (1.0 - 0.6 * r) * raised;
    tot += w;
  }
  float ao = 1.0 - 1.15 * occ / max(tot, 1.0);
  if (side > 0.5) ao *= mix(0.72, 1.0, smoothstep(0.0, 0.45, p.z)); // dark crease where walls and boxes meet the floor
  return clamp(ao, 0.25, 1.0);
}
// Point/spot light visibility: march the segment p -> light through the height map; taller geometry on the way blocks it.
float lightVis(vec3 p, vec3 n, vec3 lp) {
  vec3 s = p + n * 0.06, d = lp - s;
  bool clippedWallCap = n.z > 0.9 && abs(p.z - uClip.w) < 0.01 && uClip.w < WALL_LIGHT_OCCLUDER_THRESHOLD;
  float j = noise(gl_FragCoord.xy + 31.0), occ = 0.0;
  float tMax = max(0.1, 1.0 - 0.6 / max(length(d), 1e-3)); // stop short of the lamp so its own truck (roof, mast) doesn't flicker-shadow the beam
  for (int i = 0; i < 16; i++) {
    if (float(i) >= uQ.z) break;
    float t = (float(i) + 0.3 + 0.6 * j) / (uQ.z + 0.5) * tMax;
    vec3 q = s + d * t;
    vec2 uv = q.xy;
    float h = heightAt(uv);
    if (h > WALL_LIGHT_OCCLUDER_THRESHOLD) {
      if (!clippedWallCap && q.z < h) return 0.0;
      h = -0.1;
    }
    occ = max(occ, smoothstep(0.02, 0.4, h - q.z) * smoothstep(-0.2, -0.03, q.z - underAt(uv))); // inside the slab between underside and top
  }
  return 1.0 - 0.92 * occ;
}
void main() {
  if (vW.z > uClip.w && dot(vW.xy, uClip.xy) > uClip.z) discard;
  vec3 col = vC.rgb;
  if (dot(vN, vN) > 0.01) {
    vec3 n = normalize(vN);
    float sunK = max(dot(n, uSun), 0.0), aoK = 1.0;
    if (uFX.x > 0.5) {
      if (sunK > 0.0) sunK *= sunShadow(vW, n);
      aoK = ambientOcc(vW, n);
    }
    vec3 lit = mix(uAmbDown, uAmbUp, n.z * 0.5 + 0.5) * aoK + uSunCol * sunK;
    for (int i = 0; i < NL; i++) {
      if (i >= uNL) break;
      vec3 d = uLP[i].xyz - vW;
      float dist = length(d);
      float a = clamp(1.0 - dist / uLP[i].w, 0.0, 1.0);
      vec3 l = d / max(dist, 1e-3);
      float spot = uLD[i].w < -1.0 ? 1.0 : smoothstep(uLD[i].w, uLD[i].w + 0.2, dot(-l, uLD[i].xyz));
      float k = pow(a, uLE[i]) * 1.6 * spot * max(dot(n, l), 0.0);
      if (uFX.x > 0.5 && k > 0.01 && uLS[i] < 0.5 && float(i) < uQ.w) k *= lightVis(vW, n, uLP[i].xyz);
      lit += uLC[i] * k;
    }
    col *= lit;
    if (uTM > 0.0) { vec3 x = col * uTM; col = clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
  }
  float f = clamp((distance(vW, uEye) - uFogA) / (uFogB - uFogA), 0.0, 1.0) * uFogMax;
  col = uAdd > 0.5 ? col * (1.0 - f) : mix(col, uFogCol, f);
  o = vec4(col, vC.a);
}`;

const LIGHT = {
  pov: { sun: [0.35, 0.25, 0.9], sunCol: [0.5, 0.5, 0.48], up: [0.62, 0.62, 0.65], down: [0.45, 0.45, 0.47], fogA: 6, fogB: 48, fogMax: 0.8 },
  ov: { sun: [-0.4, -0.5, 0.8], sunCol: [0.42, 0.42, 0.4], up: [0.66, 0.66, 0.68], down: [0.5, 0.5, 0.52], fogA: 1e4, fogB: 2e4, fogMax: 0 },
};
// Dark mode: little ambient light; the truck's point lights do the work.
const DARK_LIGHT = {
  pov: { tm: 0.85, sun: [0.35, 0.25, 0.9], sunCol: [0.06, 0.06, 0.07], up: [0.27, 0.28, 0.33], down: [0.18, 0.18, 0.22], fogA: 6, fogB: 48, fogMax: 0.8 },
  ov: { tm: 0.85, sun: [-0.4, -0.5, 0.8], sunCol: [0.08, 0.08, 0.09], up: [0.4, 0.41, 0.46], down: [0.27, 0.27, 0.31], fogA: 1e4, fogB: 2e4, fogMax: 0 },
};


// Sky pass for the void outside the level (overview): drawn first as a fullscreen triangle, no depth. Each pixel's view
// ray picks stars (dark mode) or a blue gradient with clouds (light mode); clouds sit on planes above/below the eye.
const SKY_VS = `#version 300 es
out vec2 vP;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vP = p * 2.0 - 1.0;
  gl_Position = vec4(vP, 1.0, 1.0);
}`;

const SKY_FS = `#version 300 es
precision highp float;
in vec2 vP;
uniform mat4 uVP;
uniform vec3 uEye;
uniform float uDark;
out vec4 o;
float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vn(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * vn(p); p = p * 2.03 + 11.7; a *= 0.5; } return s; }
void main() {
  mat4 iv = inverse(uVP);
  vec4 a = iv * vec4(vP, -1.0, 1.0), b = iv * vec4(vP, 1.0, 1.0);
  vec3 d = normalize(b.xyz / b.w - a.xyz / a.w);
  vec3 col;
  if (uDark > 0.5) {
    col = mix(vec3(0.012, 0.014, 0.03), vec3(0.03, 0.035, 0.07), pow(1.0 - abs(d.z), 2.0));
    vec3 q = d / max(max(abs(d.x), abs(d.y)), abs(d.z)); // cube mapping keeps the cells square
    vec2 uv = abs(q.z) > 0.999 ? q.xy : (abs(q.x) > 0.999 ? q.yz + 7.0 : q.xz + 13.0);
    vec2 g = uv * 70.0, c = floor(g);
    float r = h21(c + 3.1);
    if (r > 0.93) {
      vec2 pos = vec2(h21(c + 9.7), h21(c + 1.3)) * 0.6 + 0.2;
      float s = smoothstep(0.16, 0.0, length(fract(g) - pos)) * (0.4 + 0.6 * h21(c + 5.5));
      col += mix(vec3(0.8, 0.85, 1.0), vec3(1.0, 0.9, 0.7), h21(c + 2.2)) * s;
    }
    col += vec3(0.02, 0.025, 0.05) * smoothstep(0.55, 0.9, fbm(uv * 3.0 + 40.0));
  } else {
    float up = clamp(abs(d.z), 0.0, 1.0);
    col = mix(vec3(0.72, 0.86, 0.98), vec3(0.16, 0.42, 0.85), pow(up, 0.6));
    float pz = d.z > 0.0 ? 45.0 : -45.0;
    vec3 hit = uEye + d * ((pz - uEye.z) / (abs(d.z) < 1e-3 ? 1e-3 : d.z));
    float n = fbm(hit.xy * 0.045 + (d.z > 0.0 ? 0.0 : 17.0));
    float cl = smoothstep(0.5, 0.68, n) * smoothstep(0.02, 0.25, up);
    col = mix(col, vec3(1.0), cl * 0.9);
    col -= vec3(0.06, 0.05, 0.03) * smoothstep(0.7, 0.9, n) * cl;
  }
  o = vec4(col, 1.0);
}`;

let R = null; // { canvas, gl, prog, u, dyn, statics } | null; undefined while untried
let D = null; // { r, ctx } for the visible GL canvas attached with attachGlCanvas
let failed = false;
let lostHandler = null;
export const onGlLost = (fn) => { lostHandler = fn; };

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
}

function init(visible) {
  const canvas = visible || document.createElement('canvas');
  if (!visible) canvas.width = canvas.height = 2;
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: true, depth: true, powerPreference: 'high-performance' });
  if (!gl) throw new Error('no webgl2');
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  const u = {};
  u.uLP = gl.getUniformLocation(prog, 'uLP[0]');
  u.uLC = gl.getUniformLocation(prog, 'uLC[0]');
  u.uLD = gl.getUniformLocation(prog, 'uLD[0]');
  u.uLS = gl.getUniformLocation(prog, 'uLS[0]');
  u.uLE = gl.getUniformLocation(prog, 'uLE[0]');
  u.uTM = gl.getUniformLocation(prog, 'uTM');
  for (const n of ['uVP', 'uEye', 'uSun', 'uSunCol', 'uAmbUp', 'uAmbDown', 'uFogCol', 'uFogA', 'uFogB', 'uFogMax', 'uAdd', 'uNL', 'uClip', 'uSM', 'uHB', 'uFX', 'uQ', 'uSh', 'uHm', 'uUm']) u[n] = gl.getUniformLocation(prog, n);
  const sky = gl.createProgram();
  gl.attachShader(sky, compile(gl, gl.VERTEX_SHADER, SKY_VS));
  gl.attachShader(sky, compile(gl, gl.FRAGMENT_SHADER, SKY_FS));
  gl.linkProgram(sky);
  if (!gl.getProgramParameter(sky, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(sky));
  const su = {};
  for (const n of ['uVP', 'uEye', 'uDark']) su[n] = gl.getUniformLocation(sky, n);
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); if (visible) D = null; else R = null; lostHandler?.(); });
  canvas.addEventListener('webglcontextrestored', () => { failed = false; });
  return { canvas, gl, prog, u, sky, su, sh: initShadow(gl, compile), dynBuf: gl.createBuffer(), capBuf: gl.createBuffer(), vao: gl.createVertexArray(), buf: gl.createBuffer(), statics: { pov: null, ov: null } };
}

function get() {
  if (R) return R;
  if (failed || typeof document === 'undefined') return null;
  try { R = init(); } catch (e) { failed = true; console.warn('WebGL unavailable:', e.message); }
  return R;
}

export function glAvailable() { return !!D || !!get(); }

// Uses `glCanvas` (visible, stacked behind the game canvas whose context is `ctx`) for drawGl calls made with `ctx`.
// Returns false if WebGL2 is unavailable.
export function attachGlCanvas(glCanvas, ctx) {
  try { D = { r: init(glCanvas), ctx, canvas: glCanvas }; } catch (e) { D = null; glCanvas.hidden = true; return false; }
  return true;
}

// Call at the start of each frame. Returns true if the GL canvas is in use: it is sized like the 2D canvas and cleared to
// `bg`, and the (transparent) 2D canvas cleared. Returns false while the context is lost.
export function beginGlFrame(ctx, bg) {
  const on = !!D && D.ctx === ctx && !D.r.gl.isContextLost();
  if (D && D.ctx === ctx) D.canvas.hidden = !on;
  if (!on) return false;
  const { canvas } = D, c = ctx.canvas;
  if (canvas.width !== c.width || canvas.height !== c.height) { canvas.width = c.width; canvas.height = c.height; }
  const { gl } = D.r, col = parseColor(bg);
  gl.disable(gl.SCISSOR_TEST);
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.clearColor(col[0], col[1], col[2], 1);
  gl.depthMask(true);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, c.width, c.height);
  ctx.restore();
  return true;
}

const fogColor = () => parseColor(theme().floorFar);

function bindAttribs(gl) {
  gl.enableVertexAttribArray(0);
  gl.enableVertexAttribArray(1);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 40, 0);
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 40, 12);
  gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 40, 24);
}

// Static meshes live in GPU buffers (one entry per mode; replaced when the level, theme or decal switch changes).
function staticBuffers(r, g, mode) {
  const meshes = staticMeshes(g, mode), { gl } = r;
  let e = r.statics[mode];
  if (e && e.meshes === meshes) return e;
  if (e) { gl.deleteBuffer(e.opaque.buf); gl.deleteBuffer(e.trans.buf); gl.deleteBuffer(e.cabs.buf); gl.deleteBuffer(e.lightOccluders.buf); }
  const up = (m) => {
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, m.floats(), gl.STATIC_DRAW);
    return { buf, count: m.count };
  };
  e = r.statics[mode] = { meshes, opaque: up(meshes.opaque), trans: up(meshes.trans), cabs: up(meshes.cabs), lightOccluders: up(meshes.lightOccluders) };
  return e;
}

function drawBuffer(r, buf, count) {
  if (!count) return;
  const { gl } = r;
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  bindAttribs(gl);
  gl.drawArrays(gl.TRIANGLES, 0, count);
}

function drawMesh(r, mesh) {
  if (!mesh.count) return;
  const { gl } = r;
  gl.bindBuffer(gl.ARRAY_BUFFER, r.buf);
  gl.bufferData(gl.ARRAY_BUFFER, mesh.floats(), gl.DYNAMIC_DRAW);
  bindAttribs(gl);
  gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
}

function uploadMesh(r, mesh, buf) {
  if (!mesh.count) return { buf, count: 0 };
  const { gl } = r;
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, mesh.floats(), gl.DYNAMIC_DRAW);
  return { buf, count: mesh.count };
}

// Depth-only passes (sun shadow map and top-down height map) over the opaque scene; leaves the default framebuffer
// unbound-state for the caller to restore (viewport, scissor).
function depthPasses(r, g, st, parts, sun, clip) {
  const { gl, sh } = r, off = [0, 0, 1e9, 1e9];
  const sl = Math.hypot(...sun), top = WALL_H - 0.2;
  gl.useProgram(sh.prog);
  gl.disable(gl.SCISSOR_TEST);
  gl.disable(gl.BLEND);
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LESS);
  gl.depthMask(true);
  gl.colorMask(false, false, false, false);
  gl.uniform1f(sh.u.uTop, top);
  const { sun: sunRes, height: heightRes } = sh.res;
  const state = (vp, under) => {
    gl.uniform1f(sh.u.uUnder, under ? 1 : 0);
    gl.depthFunc(under ? gl.GREATER : gl.LESS); // the underside map keeps the lowest face
    gl.uniformMatrix4fv(sh.u.uVP, false, vp);
  };
  // Static geometry is rendered into the map's cache twin only when it, the matrix or the clip changed, then blitted in.
  const pass = (name, vp, res, under = false) => {
    const target = sh[name], cache = sh['c' + name], key = `${res}|${clip.join()}|${vp.join()}`, old = sh.cacheKey[name];
    if (!old || old.st !== st || old.key !== key) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, cache.fbo);
      gl.viewport(0, 0, res, res);
      state(vp, under);
      gl.clearDepth(under ? 0 : 1);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.uniform4fv(sh.u.uClip, clip);
      drawBuffer(r, st.opaque.buf, st.opaque.count);
      gl.uniform4fv(sh.u.uClip, off);
      drawBuffer(r, st.cabs.buf, st.cabs.count);
      if (name === 'height') drawBuffer(r, st.lightOccluders.buf, st.lightOccluders.count);
      sh.cacheKey[name] = { st, key };
    }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, cache.fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, target.fbo);
    gl.blitFramebuffer(0, 0, res, res, 0, 0, res, res, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, res, res);
    state(vp, under);
    gl.uniform4fv(sh.u.uClip, clip);
    drawBuffer(r, parts.caps.buf, parts.caps.count);
    drawBuffer(r, parts.dyn.buf, parts.dyn.count);
  };
  const sm = sunMatrix(g, [sun[0] / sl, sun[1] / sl, sun[2] / sl]);
  const hm = heightMatrix(g, -0.1, HEIGHT_TOP);
  pass('sun', sm, sunRes);
  pass('height', hm, heightRes);
  pass('under', hm, heightRes, true);
  gl.clearDepth(1);
  gl.depthFunc(gl.LESS);
  gl.colorMask(true, true, true, true);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return sm;
}

// Renders game state `g` with `cam` (see camera.js) into the css-px rect (x, y, w, h) of `ctx`, whose transform
// must map css px (dpr already applied). mode: 'pov' | 'ov'. Returns a projector (world x, y, z) -> [sx, sy, depth]
// in ctx css px, or null if WebGL is unavailable. With the attached GL canvas the rect is punched out of `ctx` instead.
export function drawGl(ctx, g, mode, cam, x, y, dpr) {
  const direct = !!D && D.ctx === ctx && !D.r.gl.isContextLost() && !D.canvas.hidden;
  const r = direct ? D.r : get();
  if (!r) return null;
  const { gl, canvas, u } = r;
  const w = cam.w, h = cam.h;
  const pw = Math.max(1, Math.round(w * dpr)), ph = Math.max(1, Math.round(h * dpr));
  let vx = 0, vy = 0;
  if (direct) {
    vx = Math.round(x * dpr);
    vy = canvas.height - Math.round(y * dpr) - ph;
    ctx.clearRect(x, y, w, h);
  } else if (canvas.width < pw || canvas.height < ph) {
    canvas.width = Math.max(canvas.width, pw);
    canvas.height = Math.max(canvas.height, ph);
  }
  const drawMode = renderMode(mode, cam);
  const L = (theme().dark ? DARK_LIGHT : LIGHT)[drawMode];
  const bg = drawMode === 'pov' ? fogColor() : parseColor(theme().bg);

  const st = staticBuffers(r, g, mode);
  const dyn = dynamicMeshes(g, mode, cam.eye, cam.driverCamera, true);

  const off = [0, 0, 1e9, 1e9];
  const clip = (mode === 'pov' && ceilingClip(cam)) || (mode === 'ov' && wallClip(cam)) || off;
  const fx = shadowsEnabled(), cfg = shadowConfig();
  ensureTargets(gl, r.sh);
  const parts = { dyn: uploadMesh(r, dyn.opaque, r.dynBuf), caps: clip !== off ? uploadMesh(r, wallCaps(g, clip), r.capBuf) : { buf: r.capBuf, count: 0 } };

  gl.bindVertexArray(r.vao);
  const sm = fx ? depthPasses(r, g, st, parts, L.sun, clip) : null;
  gl.useProgram(r.prog);
  gl.viewport(vx, vy, pw, ph);
  gl.enable(gl.SCISSOR_TEST);
  gl.scissor(vx, vy, pw, ph);
  gl.clearColor(bg[0], bg[1], bg[2], 1);
  gl.depthMask(true);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  if (drawMode === 'ov') {
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(r.sky);
    gl.uniformMatrix4fv(r.su.uVP, false, cam.vp);
    gl.uniform3fv(r.su.uEye, cam.eye);
    gl.uniform1f(r.su.uDark, theme().dark ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.useProgram(r.prog);
  }
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  gl.disable(gl.CULL_FACE);
  gl.disable(gl.BLEND);

  gl.uniformMatrix4fv(u.uVP, false, cam.vp);
  gl.uniform3fv(u.uEye, cam.eye);
  const sl = Math.hypot(...L.sun);
  gl.uniform3f(u.uSun, L.sun[0] / sl, L.sun[1] / sl, L.sun[2] / sl);
  gl.uniform3fv(u.uSunCol, L.sunCol);
  gl.uniform3fv(u.uAmbUp, L.up);
  gl.uniform3fv(u.uAmbDown, L.down);
  gl.uniform3f(u.uFogCol, bg[0], bg[1], bg[2]);
  gl.uniform1f(u.uFogA, L.fogA);
  gl.uniform1f(u.uFogB, L.fogB);
  gl.uniform1f(u.uFogMax, g.photoScene ? 0 : L.fogMax);
  gl.uniform1f(u.uAdd, 0);
  const lp = new Float32Array(LIGHT_MAX * 4), lc = new Float32Array(LIGHT_MAX * 3), ld = new Float32Array(LIGHT_MAX * 4), ls = new Float32Array(LIGHT_MAX), le = new Float32Array(LIGHT_MAX).fill(2);
  const lowShadow = shadowQuality() === 'low';
  dyn.lights.forEach((l, i) => {
    lp.set([l.x, l.y, l.z, l.r], i * 4);
    lc.set(l.col.slice(0, 3), i * 3);
    ls[i] = l.noShadow || (lowShadow && !l.lowShadow) ? 1 : 0;
    le[i] = l.decay ?? 2;
    if (l.dir) { const n = Math.hypot(...l.dir); ld.set([l.dir[0] / n, l.dir[1] / n, l.dir[2] / n, l.cone], i * 4); } else ld[i * 4 + 3] = -2;
  });
  gl.uniform1i(u.uNL, dyn.lights.length);
  gl.uniform4fv(u.uLP, lp);
  gl.uniform3fv(u.uLC, lc);
  gl.uniform4fv(u.uLD, ld);
  gl.uniform1fv(u.uLS, ls);
  gl.uniform1fv(u.uLE, le);
  gl.uniform1f(u.uTM, L.tm || 0);

  gl.uniform1i(u.uSh, 0);
  gl.uniform1i(u.uHm, 1);
  gl.uniform1i(u.uUm, 2);
  gl.uniform2f(u.uFX, fx ? 1 : 0, 1 / cfg.sun);
  gl.uniform4f(u.uQ, cfg.sunTaps, cfg.aoTaps, cfg.lightSteps, cfg.lights);
  if (fx) {
    gl.uniformMatrix4fv(u.uSM, false, sm);
    gl.uniform4f(u.uHB, g.w, g.h, HEIGHT_TOP, HEIGHT_TOP + 0.1);
  }
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, r.sh.sun.tex); // always bound: the samplers must have a matching texture even when effects are off
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, r.sh.height.tex);
  gl.activeTexture(gl.TEXTURE2);
  gl.bindTexture(gl.TEXTURE_2D, r.sh.under.tex);
  gl.activeTexture(gl.TEXTURE0);
  gl.uniform4fv(u.uClip, clip);
  drawBuffer(r, st.opaque.buf, st.opaque.count);
  gl.uniform4fv(u.uClip, off);
  drawBuffer(r, st.cabs.buf, st.cabs.count);
  drawBuffer(r, parts.caps.buf, parts.caps.count);
  drawBuffer(r, parts.dyn.buf, parts.dyn.count);

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.depthMask(false);
  gl.enable(gl.POLYGON_OFFSET_FILL);
  gl.polygonOffset(-1, -1);
  gl.uniform4fv(u.uClip, clip);
  drawBuffer(r, st.trans.buf, st.trans.count);
  gl.uniform4fv(u.uClip, off);
  drawMesh(r, dyn.trans);
  gl.disable(gl.POLYGON_OFFSET_FILL);
  gl.depthMask(true);
  gl.disable(gl.BLEND);

  if (!direct) ctx.drawImage(canvas, 0, canvas.height - ph, pw, ph, x, y, w, h);
  return (wx, wy, wz) => {
    const p = projectPoint(cam.vp, wx, wy, wz, w, h);
    return p && [x + p[0], y + p[1], p[2]];
  };
}

const PHOTO_LIGHT = { sun: [-0.3, -0.4, 0.85], sunCol: [0.45, 0.45, 0.42], up: [0.6, 0.6, 0.62], down: [0.42, 0.42, 0.44] };

// Renders a self-contained scene (`opaque` and `trans` meshes, camera `cam` from camera maths) lit by a flash at the eye, into the
// shared offscreen context, and returns that canvas with the picture in its bottom-left w×h pixels (copy it right away with
// `ctx.drawImage(canvas, 0, canvas.height - h, w, h, ...)`). Null without WebGL or while the context is lost.
export function renderPhotoScene(opaque, trans, cam, w, h, bg) {
  const r = get();
  if (!r || r.gl.isContextLost()) return null;
  const { gl, canvas, u } = r;
  if (canvas.width < w || canvas.height < h) { canvas.width = Math.max(canvas.width, w); canvas.height = Math.max(canvas.height, h); }
  const L = PHOTO_LIGHT, c = parseColor(bg), sl = Math.hypot(...L.sun);
  gl.bindVertexArray(r.vao);
  gl.useProgram(r.prog);
  gl.viewport(0, 0, w, h);
  gl.enable(gl.SCISSOR_TEST);
  gl.scissor(0, 0, w, h);
  gl.clearColor(c[0], c[1], c[2], 1);
  gl.depthMask(true);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  gl.disable(gl.CULL_FACE);
  gl.disable(gl.BLEND);
  gl.uniformMatrix4fv(u.uVP, false, cam.vp);
  gl.uniform3fv(u.uEye, cam.eye);
  gl.uniform3f(u.uSun, L.sun[0] / sl, L.sun[1] / sl, L.sun[2] / sl);
  gl.uniform3fv(u.uSunCol, L.sunCol);
  gl.uniform3fv(u.uAmbUp, L.up);
  gl.uniform3fv(u.uAmbDown, L.down);
  gl.uniform3f(u.uFogCol, c[0], c[1], c[2]);
  gl.uniform1f(u.uFogA, 1e4);
  gl.uniform1f(u.uFogB, 2e4);
  gl.uniform1f(u.uFogMax, 0);
  gl.uniform1f(u.uAdd, 0);
  gl.uniform4fv(u.uClip, [0, 0, 1e9, 1e9]);
  const lp = new Float32Array(LIGHT_MAX * 4), lc = new Float32Array(LIGHT_MAX * 3), ld = new Float32Array(LIGHT_MAX * 4);
  lp.set([cam.eye[0], cam.eye[1], cam.eye[2], 9]);
  lc.set([0.55, 0.55, 0.5]);
  ld[3] = -2;
  gl.uniform1i(u.uNL, 1);
  gl.uniform4fv(u.uLP, lp);
  gl.uniform3fv(u.uLC, lc);
  gl.uniform4fv(u.uLD, ld);
  gl.uniform1fv(u.uLE, new Float32Array(LIGHT_MAX).fill(2));
  gl.uniform1f(u.uTM, 0);
  drawMesh(r, opaque);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.depthMask(false);
  gl.enable(gl.POLYGON_OFFSET_FILL);
  gl.polygonOffset(-1, -1);
  drawMesh(r, trans);
  gl.disable(gl.POLYGON_OFFSET_FILL);
  gl.depthMask(true);
  gl.disable(gl.BLEND);
  return canvas;
}
