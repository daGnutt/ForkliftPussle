import { toWorld } from '../forklift.js';
import { BOX_HALF_X, halfY } from '../geom.js';
import { SPEED, CELL, TURN_FIRST, turnTo, turnAfterPath, truckGap, rectDist, STACK_R, BOT_SPACE, bots, botLane, retract, requestHatch } from './common.js';
import { buildGrid, plan, pathLength, REPLAN, KEEP_ROUTE, blockedAhead, clearBotSpot, followPath, pushOut, moveBot, watchStuck, reachableWithoutTrucks, startTruckWait, waitPlan, waitingPenalty, yieldToBots } from './nav.js';
import { roomAt, reserveCompanionAttempt } from './companion.js';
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
  && truckGap(g, p, false, bot) >= 2.5 && waitingPenalty(g, bot, p) === 0
  && !bots(g).some((other) => other !== bot && other.show > 0 && other.loiter && other.path?.length
    && Math.hypot(p.x - other.path.at(-1).x, p.y - other.path.at(-1).y) < BOT_SPACE + 0.6);

function companionPath(g, bot, request) {
  const room = g.rooms?.[request.room], door = g.doors?.[request.door];
  if (!room || !door || roomAt(g, bot) === request.room && parkingSpot(g, bot, bot)) return null;
  const vertical = door.w < door.h, center = { x: door.x + door.w / 2, y: door.y + door.h / 2 };
  const side = vertical ? Math.sign(room.x + room.w / 2 - center.x) : Math.sign(room.y + room.h / 2 - center.y);
  const candidates = [];
  for (const distance of [2.4, 3.2, 4.2, 5.2]) for (const offset of [0, -1.1, 1.1, -2.2, 2.2, -3.3, 3.3]) {
    let p = vertical ? { x: center.x + side * distance, y: center.y + offset }
      : { x: center.x + offset, y: center.y + side * distance };
    p = { x: (Math.floor(p.x / CELL) + 0.5) * CELL, y: (Math.floor(p.y / CELL) + 0.5) * CELL };
    if (roomAt(g, p) === request.room && parkingSpot(g, bot, p)) candidates.push(p);
  }
  if (!candidates.length) return null;
  const grid = buildGrid(g, 0.45, bot === g.tapeBot, bot);
  const path = plan(grid, bot, 80, (x, y, cost) => Math.min(...candidates.map((p) => Math.hypot(x - p.x, y - p.y))) * 10 + cost * 0.02,
    { points: candidates, radius: 0.01, maxNodes: 8000 });
  const end = path.at(-1) || bot;
  return path.length && candidates.some((p) => Math.hypot(end.x - p.x, end.y - p.y) < 0.01)
    && roomAt(g, end) === request.room && parkingSpot(g, bot, end) ? path : null;
}

// Idle bots keep a local parking spot until traffic or a companion request changes it.
export const LOITER_RETRY = 1;
export function stepLoiter(g, bot, dt) {
  bot.goal = null;
  const trucks = g.trucks.filter((t) => !t.gone);
  pushOut(g, bot);
  if (bot.companionRoute && !bot.companion && !bot.path.length && !bot.passing) {
    const route = bot.companionRoute;
    if (g.clock >= route.until || roomAt(g, bot) === route.room && parkingSpot(g, bot, bot)) bot.companionRoute = null;
    else bot.companion = { room: route.room, door: route.door, at: g.clock + 1 };
  }
  if (bot.companion && g.clock >= bot.companion.at) {
    const later = reserveCompanionAttempt(g);
    if (later != null) bot.companion.at = later;
    else {
      const request = bot.companion, path = companionPath(g, bot, request);
      bot.companion = null;
      bot.companionNext = g.clock + 4;
      if (path) {
        bot.companionRoute ||= { room: request.room, door: request.door, until: g.clock + 60 };
        bot.path = path; bot.passing = null; bot.loiter = true; bot.repath = LOITER_RETRY;
      } else if (bot.companionRoute && g.clock < bot.companionRoute.until
        && !(roomAt(g, bot) === request.room && parkingSpot(g, bot, bot))) {
        bot.companion = { ...request, at: g.clock + 2 };
      } else {
        bot.companionRoute = null;
      }
    }
  }
  if (bot.repath <= 0) {
    const room = roomAt(g, bot);
    if (bot.path.length && ((!bot.loiter && pathLength(bot, bot.path) > 3.5)
      || !bot.companionRoute && room >= 0 && roomAt(g, bot.path.at(-1)) !== room
      || blockedAhead(g, bot) || !parkingSpot(g, bot, bot.path.at(-1)))) {
      bot.path = []; bot.passing = null; bot.loiter = null;
    }
    if (!bot.path.length && !bot.passing && !bot.companionRoute && (!bot.loiter || !parkingSpot(g, bot, bot))) {
      const grid = buildGrid(g, 0.45, bot === g.tapeBot, bot);
      if (room >= 0) {
        const r = g.rooms[room];
        for (let j = 0; j < grid.ny; j++) for (let i = 0; i < grid.nx; i++) {
          const x = (i + 0.5) * CELL, y = (j + 0.5) * CELL;
          if (x < r.x || x > r.x + r.w || y < r.y || y > r.y + r.h) grid.blocked[j * grid.nx + i] = 1;
        }
      }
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
    if (bot.companionRoute && bot.path.length) bot.goal = bot.path.at(-1);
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
    if (truckBlocked) {
      startTruckWait(g, bot, grid, score, bot === g.tapeBot, goal);
      return;
    }
    routeResult(g, bot, reached);
    if (bot.routeFailed) return;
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
        if (!hatchBlocked(g, bot, true)) {
          const grid = buildGrid(g, 0.45, bot === g.tapeBot, bot);
          startTruckWait(g, bot, grid, (x, y, cost) => Math.hypot(x - lane.x, y - lane.y) * 10 + cost * 0.02,
            bot === g.tapeBot, { ...lane, radius: 0.2 });
        } else routeResult(g, bot, false);
      }
    } else retract(g, bot, dt);
  }
}
