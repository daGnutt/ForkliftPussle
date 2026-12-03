import { botDrawPos } from './common.js';
import { parseColor } from '../gl/mesh.js';

export function addBotShape(mesh, bot, hatch, shape) {
  if (!shape) return;
  const { x, y, z = 0 } = botDrawPos(bot, hatch), c = Math.cos(bot.a), s = Math.sin(bot.a);
  const at = (u, v) => [x + u * c - v * s, y + u * s + v * c];
  for (const [u, v, hl, hw, z0, z1, color, emissive, opts] of shape.cuboids || shape.parts || []) {
    mesh.cuboid(...at(u, v), bot.a + (opts?.angleOffset || 0), hl, hw, z0 + z, z1 + z, color, { emissive });
  }
  for (const [u, v, height, r, thick, color, segs = 12, spin = 0, angle = bot.a] of shape.wheels || []) {
    mesh.wheel(...at(u, v), height + z, angle, r, thick, color, segs, spin);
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
      const normal = (angle) => u.map((value, j) => value * Math.cos(angle) + v[j] * Math.sin(angle));
      const n0 = normal(i * Math.PI * 2 / segments), n1 = normal((i + 1) * Math.PI * 2 / segments);
      const point = (center, n) => center.map((value, j) => value + radius * n[j]);
      const mid = normal((i + 0.5) * Math.PI * 2 / segments);
      mesh.quad(point(a, n0), point(a, n1), point(b, n1), point(b, n0), emissive ? [0, 0, 0] : mid, col);
    }
  }
}
