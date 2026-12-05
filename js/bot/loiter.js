import { toWorld } from '../forklift.js';
import { BOX_HALF_X, halfY } from '../geom.js';
import { SPEED, TURN_FIRST, turnTo, turnAfterPath, truckGap, rectDist, STACK_R, botLane, retract, requestHatch } from './common.js';
import { buildGrid, plan, pathLength, REPLAN, KEEP_ROUTE, blockedAhead, clearBotSpot, followPath, pushOut, moveBot, watchStuck, reachableWithoutTrucks, startRouteLoiter, waitPlan, waitingPenalty, yieldToBots } from './nav.js';
import { IDLE_SECS } from './state.js';
import { routeReady, routeResult, hatchBlocked } from './recovery.js';

export function sightHits(p, end, x, y, hx, hy, a = 0) {
  const c = Math.cos(a), s = Math.sin(a), dx = end.x - p.x, dy = end.y - p.y;
  let lo = 0, hi = 1;
  for (const [v, d, h] of [
    [(p.x - x) * c + (p.y - y) * s, dx * c + dy * s, hx],
    [-(p.x - x) * s + (p.y - y) * c, -dx * s + dy * c, hy],
  ]) {
    if (Math.abs(d) < 1e-9) { if (Math.abs(v) > h) return false; }
    else {
      const t0 = (-h - v) / d, t1 = (h - v) / d;
      lo = Math.max(lo, Math.min(t0, t1)); hi = Math.min(hi, Math.max(t0, t1));
      if (lo > hi) return false;
    }
  }
  return true;
}

export function truckSight(g, p, truck) {
  const aim = toWorld(truck.fl, -0.7, 0);
  return !g.walls.some((w) => sightHits(p, aim, w.x + w.w / 2, w.y + w.h / 2, w.w / 2, w.h / 2))
    && !g.stacks.some((s) => s.layers.some((_, i) => {
      const off = s.offs?.[i] || { x: 0, y: 0 };
      return sightHits(p, aim, s.x + off.x, s.y + off.y, BOX_HALF_X, halfY(s.pen?.[i]), s.rots?.[i] ?? s.a ?? 0);
    }));
}

export function viewingSpot(g, bot, p, truck) {
  return waitingPenalty(g, bot, p) === 0
    && truckGap(g, p, false, bot) >= 2.5
    && Math.hypot(p.x - truck.fl.x, p.y - truck.fl.y) < 8
    && truckSight(g, p, truck);
}

const parkingSpot = (g, bot, p) => clearBotSpot(g, bot, p)
  && truckGap(g, p, false, bot) >= 2.5 && waitingPenalty(g, bot, p) === 0;

// Idle bots park locally until traffic makes their spot unsuitable, then return home after IDLE_SECS.
export const LOITER_RETRY = 1;
export function stepLoiter(g, bot, dt) {
  bot.goal = null;
  if ((bot.idle || 0) >= IDLE_SECS) { goHome(g, bot, dt); return; }
  const trucks = g.trucks.filter((t) => !t.gone);
  pushOut(g, bot);
  if (bot.repath <= 0) {
    if (bot.path.length && ((!bot.loiter && pathLength(bot, bot.path) > 3.5)
      || blockedAhead(g, bot) || !parkingSpot(g, bot, bot.path.at(-1)))) {
      bot.path = []; bot.passing = null; bot.loiter = null;
    }
    if (!bot.path.length && !bot.passing && (!bot.loiter || !parkingSpot(g, bot, bot))) {
      const grid = buildGrid(g, 0.45, bot === g.tapeBot, bot);
      bot.path = plan(grid, bot, 3, (x, y, cost, best) => {
        if (cost * 0.4 >= best) return Infinity;
        const p = { x, y };
        if (!parkingSpot(g, bot, p)) return Infinity;
        let edge = 2;
        for (const w of g.walls) edge = Math.min(edge, rectDist(x, y, w));
        for (const s of g.stacks) edge = Math.min(edge, Math.hypot(x - s.x, y - s.y) - STACK_R);
        return cost * 0.4 + Math.max(0, edge);
      });
      bot.loiter = true;
      bot.repath = bot.path.length ? LOITER_RETRY : 3;
    } else {
      bot.repath = LOITER_RETRY;
    }
  }
  if (bot.path.length || bot.passing) { followPath(g, bot, SPEED * dt, dt); pushOut(g, bot); }
  else if (trucks.length) {
    const truck = trucks.reduce((best, t) => Math.hypot(t.fl.x - bot.x, t.fl.y - bot.y) < Math.hypot(best.fl.x - bot.x, best.fl.y - bot.y) ? t : best);
    const aim = toWorld(truck.fl, -0.7, 0);
    turnTo(bot, Math.atan2(aim.y - bot.y, aim.x - bot.x), dt);
  }
}

export function goHome(g, bot, dt) {
  const lane = botLane(g.hatch);
  bot.goal = { x: lane.x, y: lane.y };
  if (bot.planKey !== 'home') { bot.planKey = 'home'; bot.repath = 0; }
  if (!requestHatch(g, bot)) {
    bot.goal = null;
    const blocked = blockedAhead(g, bot);
    if (!bot.waiting || bot.repath <= 0 || blocked) {
      const end = bot.path.at(-1) || bot;
      if (!bot.waiting || blocked || !clearBotSpot(g, bot, end) || waitingPenalty(g, bot, end) > 0) {
        bot.path = waitPlan(g, bot, buildGrid(g, 0.45, bot === g.tapeBot, bot));
        bot.passing = null;
      }
      bot.repath = LOITER_RETRY;
    }
    bot.waiting = true;
    followPath(g, bot, SPEED * dt, dt);
    pushOut(g, bot);
    bot.stuckTime = 0; bot.stuckAnchor = null;
    return;
  }
  if (bot.waiting) { bot.path = []; bot.passing = null; bot.repath = 0; }
  if (routeReady(g, bot) && blockedAhead(g, bot)) bot.repath = 0;
  if (bot.repath <= 0 && routeReady(g, bot) && Math.hypot(lane.x - bot.x, lane.y - bot.y) > 0.15) {
    const grid = buildGrid(g, 0.45, bot === g.tapeBot, bot);
    const score = (x, y, c) => Math.hypot(x - lane.x, y - lane.y) * 10 + c * 0.02;
    const goal = { ...lane, radius: 0.2 };
    bot.path = plan(grid, bot, 80, score, goal);
    const end = bot.path.at(-1) || bot;
    const reached = Math.hypot(end.x - lane.x, end.y - lane.y) < 0.2;
    if (!reached && yieldToBots(g, bot, score, (p) => Math.hypot(p.x - lane.x, p.y - lane.y) < 0.2, grid, bot === g.tapeBot, goal)) return;
    const truckBlocked = !reached && reachableWithoutTrucks(g, bot, score,
      (p) => Math.hypot(p.x - lane.x, p.y - lane.y) < 0.2, bot === g.tapeBot, goal);
    routeResult(g, bot, reached);
    if (bot.routeFailed) return;
    if (truckBlocked) { startRouteLoiter(g, bot, grid); return; }
    bot.waiting = false;
    bot.repath = bot.path.length ? KEEP_ROUTE : REPLAN;
  }
  const start = { x: bot.x, y: bot.y };
  const left = followPath(g, bot, SPEED * dt, dt);
  if (!bot.path.length && left > 0) {
    const dx = lane.x - bot.x, dy = lane.y - bot.y, d = Math.hypot(dx, dy);
    if (d > 1e-6 && d < 0.5 && Math.abs(turnAfterPath(bot, Math.atan2(dy, dx), dt)) < TURN_FIRST) moveBot(g, bot, bot.x + dx / d * Math.min(left, d), bot.y + dy / d * Math.min(left, d));
    else if (d >= 0.5 && bot.repath > REPLAN) bot.repath = REPLAN;
  }
  pushOut(g, bot);
  watchStuck(g, bot, dt, start, SPEED * dt);
  if (bot.routeFailed) return;
  if (Math.hypot(lane.x - bot.x, lane.y - bot.y) < 0.2 && !bot.path.length) {
    if (hatchBlocked(g, bot)) {
      if (routeReady(g, bot)) {
        routeResult(g, bot, false);
        if (!bot.routeFailed && !hatchBlocked(g, bot, true))
          startRouteLoiter(g, bot, buildGrid(g, 0.45, bot === g.tapeBot, bot));
      }
    } else retract(g, bot, dt);
  }
}
