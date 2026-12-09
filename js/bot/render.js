import { addCleanBotMeshes } from './cleanbot.js';
import { addInspectorMeshes } from './inspector.js';
import { addConeBotMeshes } from './conebot.js';
import { addTapeBotMeshes } from './tapebot.js';
import { addFixBotMeshes } from './fixbot.js';
import { addSorterBotMeshes } from './sorterbot.js';
import { addBotHatch, bots } from './common.js';
import { tileOpening, RESPAWN_SECS } from './recovery.js';
import { addPallet, addStack } from '../gl/models.js';
import { pruneProximityBeacons } from './state.js';

export function addBotMeshes(om, tm, g) {
  for (const bot of bots(g)) {
    const tile = bot.floorTile;
    if (tile) {
      om.cuboid(tile.x, tile.y, 0, 0.7, 0.7, -0.05, 0.005, '#15191c');
      const angle = tileOpening(tile) * Math.PI * 0.48, tilt = om.tilt;
      om.tilt = { x: tile.x, y: tile.y - 0.7, z: 0.02, r: 0, c: Math.cos(angle), s: Math.sin(angle), dz: 0 };
      om.cuboid(tile.x, tile.y, 0, 0.69, 0.69, 0.015, 0.055, '#787d80');
      om.cuboid(tile.x, tile.y + 0.48, 0, 0.16, 0.035, 0.055, 0.075, '#e8c52e');
      om.tilt = tilt;
    }
    const burst = bot.burst, age = burst && g.clock - burst.t;
    if (!burst || age < 0 || age >= RESPAWN_SECS) continue;
    tm.cylinder(burst.x, burst.y, 0.1, 0.3 + age, 0.2 + age * 0.6, [0.25, 0.27, 0.29, (1 - age) * 0.65]);
    for (let i = 0; i < 12; i++) {
      const a = i * Math.PI / 6, d = age * 1.8, z = 0.3 + Math.sin(age * Math.PI) * 0.7;
      om.cuboid(burst.x + Math.cos(a) * d, burst.y + Math.sin(a) * d, a + age * 8,
        0.07 * (1 - age), 0.04, z, z + 0.08, i % 2 ? '#ffc844' : '#f06b22', { emissive: true });
    }
  }
  const beaconKeys = new Set();
  addTapeBotMeshes(om, tm, g, beaconKeys);
  addConeBotMeshes(om, tm, g, beaconKeys);
  pruneProximityBeacons(g, beaconKeys);
  addBotHatch(om, g);
  addInspectorMeshes(om, tm, g);
  addCleanBotMeshes(om, tm, g);
  addFixBotMeshes(om, tm, g, { addPallet, addStack });
  addSorterBotMeshes(om, tm, g, addStack);
}
