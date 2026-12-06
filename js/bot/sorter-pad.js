import { BOT_R, rectDist } from './common.js';
import { buildGrid, nearBox, routeDistances } from './nav.js';
import { planSorterFan } from './sorter-plan.js';

export const SORTER_PAD_RADIUS = 0.8;
export const SORTER_PAD_AREA_STEP = 450;
export const SORTER_PAD_MAX = 3;
export const sorterPadCount = (g) => Math.min(SORTER_PAD_MAX, 1 + Math.floor(g.w * g.h / SORTER_PAD_AREA_STEP));

export function makeSorterPads(g, { enabled = true, bounds = null, count = g.hard ? sorterPadCount(g) : 1 } = {}) {
  if (!enabled || !g.hatch) return [];
  const area = bounds || { x0: 1.5, y0: 1.5, x1: g.w - 1, y1: g.h - 1 };
  const candidates = [];
  for (let y = area.y0; y < area.y1; y += 1) for (let x = area.x0; x < area.x1; x += 1) {
    const p = { x, y };
    if (g.walls.some((w) => rectDist(x, y, w) < SORTER_PAD_RADIUS + 0.4)
      || g.doors?.some((d) => rectDist(x, y, d) < SORTER_PAD_RADIUS + 1.2)
      || g.stacks.some((s) => nearBox(s, x, y, SORTER_PAD_RADIUS + 0.4))
      || (g.zones || []).some((z) => Math.hypot(x - z.x, y - z.y) < 2)
      || Math.hypot(x - g.start.x, y - g.start.y) < 3
      || Math.hypot(x - g.hatch.x, y - g.hatch.y) < 3
      || g.repair && Math.hypot(x - g.repair.x, y - g.repair.y) < 2.5) continue;
    candidates.push(p);
  }
  const routes = routeDistances(buildGrid(g, 0.45, false, null, true), g.start, candidates, BOT_R);
  const reachable = candidates.filter((_, i) => Number.isFinite(routes[i]));
  const pads = [];
  const empty = { ...g, stacks: [], trucks: [], bot: null, inspector: null, coneBot: null, tapeBot: null, fixBot: null, sorterBot: null };
  while (pads.length < count && reachable.length) {
    let best = -1, score = -Infinity;
    for (const [i, p] of reachable.entries()) {
      const gap = Math.min(...pads.map((q) => Math.hypot(p.x - q.x, p.y - q.y)), 12);
      if (pads.length && gap < 5) continue;
      const wall = Math.min(...g.walls.map((w) => rectDist(p.x, p.y, w)), 6);
      const stack = Math.min(...g.stacks.map((s) => Math.hypot(p.x - s.x, p.y - s.y)), 6);
      const candidateScore = gap + wall + stack;
      if (candidateScore > score) { score = candidateScore; best = i; }
    }
    if (best < 0) break;
    const [p] = reachable.splice(best, 1);
    const source = { ...p, layers: [0, 1, 2, 3, 4], pen: [] };
    empty.stacks = [source];
    if (!planSorterFan(empty, source)) continue;
    pads.push({ id: `sorter-pad:${pads.length}`, ...p });
  }
  return pads;
}
