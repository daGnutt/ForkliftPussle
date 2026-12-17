import { BOT_R, bots, rectDist, truckCircles } from './common.js';
import { nearBox } from './nav.js';

export const SORTER_FAN_RADIUS = 1.7;
export const SORTER_FAN_SPACING = Math.PI / 3;
export const SORTER_SLOT_RADIUS = Math.SQRT1_2 + 0.06;

export const sorterDistance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function clearSorterPoint(g, p, radius, ignored = [], cache = null) {
  return p.x >= radius && p.y >= radius && p.x <= g.w - radius && p.y <= g.h - radius
    && !g.walls.some((w) => rectDist(p.x, p.y, w) < radius)
    && !(cache?.stacks || g.stacks).some((s) => !ignored.includes(s) && nearBox(s, p.x, p.y, radius))
    && !(cache?.trucks || truckCircles(g)).some((c) => sorterDistance(p, c) < c.r + radius)
    && !(cache?.bots || bots(g)).some((bot) => bot !== g.sorterBot && bot.show > 0 && sorterDistance(p, bot) < radius + BOT_R)
    && !(cache?.zones || g.zones || []).some((z) => sorterDistance(p, z) < radius + 0.8);
}

export function clearSorterSweep(g, center, anchor, ignored, cache = null) {
  const a = Math.atan2(anchor.y - center.y, anchor.x - center.x);
  for (let k = -12; k <= 12; k++) {
    const angle = a + k * Math.PI / 12;
    const p = { x: center.x + Math.cos(angle) * SORTER_FAN_RADIUS, y: center.y + Math.sin(angle) * SORTER_FAN_RADIUS };
    if (!clearSorterPoint(g, p, SORTER_SLOT_RADIUS, ignored, cache)) return false;
  }
  return true;
}

const sorterPlanCache = (g) => ({
  stacks: g.stacks || [],
  trucks: truckCircles(g),
  bots: bots(g),
  zones: g.zones || [],
});

// Try fan orientations nearest the bot first, not west first.
const fanAngles = (g, anchor) => Array.from({ length: 16 }, (_, i) => i * Math.PI / 8)
  .sort((a, b) => {
    const bot = g.sorterBot;
    if (!bot) return a - b;
    const d = (angle) => Math.hypot(anchor.x - Math.cos(angle) * SORTER_FAN_RADIUS - bot.x,
      anchor.y - Math.sin(angle) * SORTER_FAN_RADIUS - bot.y);
    return d(a) - d(b);
  });

export function planSorterAlignment(g, source) {
  const cache = sorterPlanCache(g);
  const radius = source.pen?.some((p) => p?.wide) ? Math.hypot(0.5, 1) + 0.06 : SORTER_SLOT_RADIUS;
  for (const a of fanAngles(g, source)) {
    const center = { x: source.x - Math.cos(a) * SORTER_FAN_RADIUS, y: source.y - Math.sin(a) * SORTER_FAN_RADIUS };
    if (nearBox(source, center.x, center.y, BOT_R + 0.1)
      || !clearSorterPoint(g, source, radius, [source], cache)
      || !clearSorterPoint(g, center, BOT_R + 0.1, [source], cache)) continue;
    return { center, anchor: { x: source.x, y: source.y }, slots: [], cargoRadius: radius };
  }
  return null;
}

// The source occupies the first radial position; other positions hold colors and optional buffers.
export function planSorterFan(g, source, anchor = source, { layers = source?.layers, pen = source?.pen,
  extraSlots = 0, damageColor } = {}) {
  if (!source || !g.stacks.includes(source) || layers.length > 5) return null;
  const cache = sorterPlanCache(g);
  const counts = new Map();
  for (const color of layers) counts.set(color, (counts.get(color) || 0) + 1);
  if (counts.size < (extraSlots ? 1 : 2)) return null;
  const colors = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const top = layers.at(-1);
  const buffer = !!pen?.at(-1)?.open && counts.get(top) > 1;
  const offsets = [1, -1, 2, -2, 3];
  if (colors.length + Number(buffer) + extraSlots > offsets.length) return null;
  for (const a of fanAngles(g, anchor)) {
    const center = { x: anchor.x - Math.cos(a) * SORTER_FAN_RADIUS, y: anchor.y - Math.sin(a) * SORTER_FAN_RADIUS };
    if (!clearSorterPoint(g, anchor, SORTER_SLOT_RADIUS, [source], cache)
      || !clearSorterPoint(g, center, BOT_R + 0.1, [source], cache)) continue;
    const slots = offsets.slice(0, colors.length + Number(buffer) + extraSlots).map((offset) => ({
      x: center.x + Math.cos(a + offset * SORTER_FAN_SPACING) * SORTER_FAN_RADIUS,
      y: center.y + Math.sin(a + offset * SORTER_FAN_SPACING) * SORTER_FAN_RADIUS,
    }));
    if (slots.some((p) => !clearSorterPoint(g, p, SORTER_SLOT_RADIUS, [source], cache))) continue;
    if (!clearSorterSweep(g, center, anchor, [source], cache)) continue;
    const points = [anchor, ...slots];
    if (points.some((p, index) => points.slice(index + 1).some((q) => sorterDistance(p, q) < SORTER_SLOT_RADIUS * 2))) continue;
    slots.sort((p, q) => sorterDistance(p, anchor) - sorterDistance(q, anchor));
    const colorSlots = slots.slice(0, colors.length).map((slot, index) =>
      ({ ...slot, color: colors[index][0], count: colors[index][1] }));
    const openSlot = buffer ? [{ ...slots[colors.length], color: top, count: 1, buffer: true }] : [];
    const damageSlots = slots.slice(colors.length + Number(buffer)).map((slot) =>
      ({ ...slot, color: damageColor ?? colors[0][0], count: 0, damageBuffer: true }));
    return { center, anchor: { x: anchor.x, y: anchor.y }, slots: [...colorSlots, ...openSlot, ...damageSlots] };
  }
  return null;
}
