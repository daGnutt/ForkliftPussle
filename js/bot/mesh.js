import { beaconPartStyle, botDrawPos } from './common.js';
import { Mesh, parseColor } from '../gl/mesh.js';

export function addTrackTreads(parts, bot, side, center, halfLength, halfWidth, top) {
  const phase = ((side < 0 ? bot?.trackLeft : bot?.trackRight) || 0) % 0.16;
  for (let x = -halfLength + 0.02; x <= halfLength - 0.02; x += 0.16) {
    const u = x + phase;
    if (u >= -halfLength + 0.015 && u <= halfLength - 0.015) {
      parts.push([u, side * center, 0.015, halfWidth - 0.003, top, top + 0.01, '#555b5b', false, 'track-tread']);
    }
  }
}

export function addLightbar(parts, { u, hl, hw, midHw, z0, z1, body }, beacon, phase) {
  const sideHw = (hw - midHw) / 2, sideOff = midHw + sideHw;
  const lenses = [];
  parts.push([u, 0, hl, midHw, z0, z1, body, false, 'beacon-housing']);
  for (const t of [0.3, 0.5, 0.7]) {
    const z = z0 + (z1 - z0) * t;
    parts.push([u + hl + 0.001, 0, 0.001, midHw * 0.7, z - 0.002, z + 0.002, '#43494a', false, 'beacon-grille']);
  }
  for (const side of [-1, 1]) {
    const [color, emissive] = beaconPartStyle(beacon?.mode === 'greet' || side === (phase ? -1 : 1) ? beacon : null);
    parts.push([u, side * sideOff, hl * 0.45, sideHw * 0.45,
      z0 + (z1 - z0) * 0.25, z0 + (z1 - z0) * 0.75, color, emissive, 'beacon-emitter']);
    lenses.push([u, side * sideOff, hl, sideHw, z0, z1, `${color}99`, emissive, 'beacon-lens']);
  }
  return lenses;
}

// Bot bodies are rebuilt every frame from part lists; the geometry only
// changes when the part list does (beacon phase, brush spin, unfolding...),
// so cache the built mesh per distinct shape and stamp it out rotated.
const shapeCache = new Map();
function buildShape(mesh, shape, x, y, z, angle) {
  const c = Math.cos(angle), s = Math.sin(angle);
  const at = (u, v) => [x + u * c - v * s, y + u * s + v * c];
  for (const [u, v, hl, hw, z0, z1, color, emissive, opts] of shape.cuboids || shape.parts || []) {
    mesh.cuboid(...at(u, v), angle + (opts?.angleOffset || 0), hl, hw, z0 + z, z1 + z, color, { emissive });
  }
  for (const [u, v, height, r, thick, color, segs = 12, spin = 0, wheelAngle = angle] of shape.wheels || []) {
    mesh.wheel(...at(u, v), height + z, wheelAngle, r, thick, color, segs, spin);
  }
  for (const [from, to, radius, color, emissive] of shape.links || []) {
    const world = (p) => [...at(p[0], p[1]), p[2] + z];
    const a = world(from), b = world(to), d = b.map((v, i) => v - a[i]), len = Math.hypot(...d);
    if (len < 1e-6) continue;
    const axis = d.map((v) => v / len);
    const h = Math.hypot(axis[0], axis[1]);
    const u = h > 1e-6 ? [-axis[1] / h, axis[0] / h, 0] : [1, 0, 0];
    const v = [axis[1] * u[2] - axis[2] * u[1], axis[2] * u[0] - axis[0] * u[2], axis[0] * u[1] - axis[1] * u[0]];
    const col = parseColor(color), segments = 8;
    for (let i = 0; i < segments; i++) {
      const normal = (ang) => u.map((value, j) => value * Math.cos(ang) + v[j] * Math.sin(ang));
      const n0 = normal(i * Math.PI * 2 / segments), n1 = normal((i + 1) * Math.PI * 2 / segments);
      const point = (center, n) => center.map((value, j) => value + radius * n[j]);
      const mid = normal((i + 0.5) * Math.PI * 2 / segments);
      mesh.quad(point(a, n0), point(a, n1), point(b, n1), point(b, n0), emissive ? [0, 0, 0] : mid, col);
    }
  }
}

export function addBotShape(mesh, bot, hatch, shape, trans = null) {
  if (!shape) return;
  const { x, y, z = 0 } = botDrawPos(bot, hatch);
  // Wheel angles default to the bot heading; normalise them relative to it
  // so the cached template is heading-independent.
  const local = { ...shape, wheels: (shape.wheels || []).map((w) => {
    const copy = [...w];
    if (copy[8] != null) copy[8] -= bot.a;
    return copy;
  }) };
  const key = JSON.stringify(local, (k, v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v));
  let template = shapeCache.get(key);
  if (!template) {
    if (shapeCache.size > 512) shapeCache.clear();
    template = new Mesh();
    buildShape(template, local, 0, 0, 0, 0);
    shapeCache.set(key, template);
  }
  mesh.append(template, x, y, z, bot.a);
  if (trans && shape.lenses) addBotShape(trans, bot, hatch, { parts: shape.lenses });
}
