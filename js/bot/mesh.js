import { botDrawPos } from './common.js';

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
}
