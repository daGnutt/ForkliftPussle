import { mul, viewBasis } from './mat.js';

// Depth-only passes feeding the main shader: a sun shadow map (soft, PCF) and top-down height maps (highest surface and
// lowest downward-facing surface per texel, so raised boxes are slabs, not columns) used for ambient occlusion and
// point-light shadows.

// Quality tiers: map resolutions, then shader sample counts (sun PCF taps, AO taps, light march steps, nearest lights that cast shadows).
export const QUALITY = {
  high: { sun: 2048, height: 1024, sunTaps: 16, aoTaps: 12, lightSteps: 16, lights: 24 },
  low: { sun: 1024, height: 512, sunTaps: 8, aoTaps: 6, lightSteps: 8, lights: 4 },
  off: { sun: 1, height: 1, sunTaps: 0, aoTaps: 0, lightSteps: 0, lights: 0 }, // 1x1 placeholders keep the samplers valid
};
let quality = typeof location !== 'undefined' && /[?&]shadows=0\b/.test(location.search) ? 'off' : 'high';
export const shadowQuality = () => quality;
export const setShadowQuality = (q) => { quality = q === 'low' || q === 'off' ? q : 'high'; };
export const shadowsEnabled = () => quality !== 'off';
export const shadowConfig = () => QUALITY[quality];

export const DEPTH_VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNrm;
uniform mat4 uVP;
out vec3 vW;
out vec3 vN;
void main() {
  vW = aPos; vN = aNrm;
  gl_Position = uVP * vec4(aPos, 1.0);
}`;

export const DEPTH_FS = `#version 300 es
precision highp float;
in vec3 vW;
in vec3 vN;
uniform float uUnder; // 1: only downward-facing faces (the underside map)
uniform vec4 uClip;
uniform float uTop; // geometry above this height (ceiling, rails) casts nothing
void main() {
  if (vW.z > uTop || (uUnder > 0.5 && vN.z > -0.5)) discard;
  if (vW.z > uClip.w && dot(vW.xy, uClip.xy) > uClip.z) discard;
}`;

function depthTarget(gl, w, h, compare) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, w, h);
  const f = compare ? gl.LINEAR : gl.NEAREST;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, compare ? gl.COMPARE_REF_TO_TEXTURE : gl.NONE);
  if (compare) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tex, 0);
  gl.drawBuffers([gl.NONE]);
  gl.readBuffer(gl.NONE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { tex, fbo, w, h };
}

export function initShadow(gl, compile) {
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, DEPTH_VS));
  gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, DEPTH_FS));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  return {
    prog,
    u: { uVP: gl.getUniformLocation(prog, 'uVP'), uClip: gl.getUniformLocation(prog, 'uClip'), uTop: gl.getUniformLocation(prog, 'uTop'), uUnder: gl.getUniformLocation(prog, 'uUnder') },
    res: null,
  };
}

// (Re)allocates the maps when the quality tier's resolutions change. Each map has a cache twin holding the static geometry's
// depth: it is re-rendered only when the static scene, view matrix or clip changes, then blitted into the working map each frame.
export function ensureTargets(gl, sh) {
  const { sun, height } = shadowConfig();
  if (sh.res && sh.res.sun === sun && sh.res.height === height) return;
  for (const k of ['sun', 'height', 'under', 'csun', 'cheight', 'cunder']) {
    if (sh[k]) { gl.deleteTexture(sh[k].tex); gl.deleteFramebuffer(sh[k].fbo); }
  }
  sh.res = { sun, height };
  sh.sun = depthTarget(gl, sun, sun, true);
  sh.height = depthTarget(gl, height, height, false);
  sh.under = depthTarget(gl, height, height, false);
  sh.csun = depthTarget(gl, sun, sun, false);
  sh.cheight = depthTarget(gl, height, height, false);
  sh.cunder = depthTarget(gl, height, height, false);
  sh.cacheKey = {};
}

// Orthographic sun view fitted around the level; returns the view-projection matrix (world -> light clip).
export function sunMatrix(g, sun) {
  const cx = g.w / 2, cy = g.h / 2, cz = 1, R = Math.hypot(g.w, g.h, 4) / 2 + 0.5;
  const f = [-sun[0], -sun[1], -sun[2]];
  const rl = Math.hypot(f[1], f[0]) || 1, r = [f[1] / rl, -f[0] / rl, 0];
  const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const eye = [cx - f[0] * R * 2, cy - f[1] * R * 2, cz - f[2] * R * 2];
  const near = R * 0.5, far = R * 3.5, p = new Float32Array(16);
  p[0] = p[5] = 1 / R;
  p[10] = -2 / (far - near);
  p[14] = -(far + near) / (far - near);
  p[15] = 1;
  return mul(p, viewBasis(eye, r, u, f));
}

// Straight-down orthographic view of the level rectangle; clip z maps the height range [zBot, zTop] to depth (higher = nearer).
export function heightMatrix(g, zBot, zTop) {
  const m = new Float32Array(16);
  m[0] = 2 / g.w; m[12] = -1;
  m[5] = 2 / g.h; m[13] = -1;
  m[10] = -2 / (zTop - zBot);
  m[14] = (2 * zTop) / (zTop - zBot) - 1;
  m[15] = 1;
  return m;
}
