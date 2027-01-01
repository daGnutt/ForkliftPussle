import { BOT_R, CELL, FL_SPEED, SPEED, WORK_SPEED, TURN_FIRST, turnAfterPath, botKey, tapeDeploying, truckCircles, boostFactor } from './common.js';
import { buildGrid, plan, roomWaypoint, routeMaxCost, simplifyTapePath, REPLAN, KEEP_ROUTE, blockedAhead, moveBot, followPath, pushOut, watchStuck, reachableWithoutTrucks, startTruckWait, yieldToBots, requestRouteTicket, cancelRouteRequest } from './nav.js';
import { stepHead, settle, yellIfBlocked } from './state.js';
import { routeReady, routeResult } from './recovery.js';

function trafficAroundGoal(grid, target) {
  const ci = Math.floor(target.x / CELL), cj = Math.floor(target.y / CELL);
  for (let j = cj - 1; j <= cj + 1; j++) for (let i = ci - 1; i <= ci + 1; i++) {
    if (i < 0 || j < 0 || i >= grid.nx || j >= grid.ny) continue;
    const id = j * grid.nx + i;
    if (grid.blocked[id] && !grid.fixed[id]) return true;
  }
  return false;
}

export const AT_JOB = 0.35; // within this of the goal (with the route finished) the bot is at its job

function tapeTruckAhead(g, bot, goal) {
  const trucks = truckCircles(g, false, bot);
  let from = bot, left = 1;
  const heading = bot.seq?.heading ?? bot.a;
  const fallback = goal || { x: bot.x + Math.cos(heading), y: bot.y + Math.sin(heading) };
  for (const point of bot.path.length ? bot.path : [fallback]) {
    const dx = point.x - from.x, dy = point.y - from.y, distance = Math.hypot(dx, dy);
    if (distance < 1e-8) continue;
    const length = Math.min(left, distance), x = from.x + dx * length / distance, y = from.y + dy * length / distance;
    const sx = x - from.x, sy = y - from.y, len2 = sx * sx + sy * sy;
    if (trucks.some((c) => {
      const t = Math.max(0, Math.min(1, ((c.x - from.x) * sx + (c.y - from.y) * sy) / len2));
      return Math.hypot(c.x - from.x - t * sx, c.y - from.y - t * sy) < c.r + (bot.navRadius ?? BOT_R) + 0.1;
    })) return true;
    left -= length;
    if (left <= 1e-8) break;
    from = point;
  }
  return false;
}

export function stepWorker(g, bot, dt, hasWork, goal, goalKey, speed = SPEED, atJob = null, goalRegion = null, onTurn = null, preplanned = null) {
  if (!bot || !g.hatch) return;
  if (bot === g.tapeBot && tapeDeploying(bot) && !bot.tapeJob.staticRoute) {
    bot.tapeJob.staticRoute = true;
    bot.path = []; bot.passing = null; bot.routeLoiter = null; bot.waiting = false; bot.planKey = null; bot.repath = 0;
  }
  bot.goal = null;
  if (stepHead(g, bot, dt, hasWork)) return;
  const layingTape = bot === g.tapeBot && tapeDeploying(bot);
  if (bot === g.tapeBot) speed = layingTape ? WORK_SPEED : SPEED;
  if (bot.state === 'right-of-way' && !layingTape) speed = FL_SPEED;
  else speed *= boostFactor(g, bot); // horn morale: transport + tape draw; right-of-way exempt
  if (!goal) {
    if (!hasWork) cancelRouteRequest(g, bot);
    if (layingTape) {
      yellIfBlocked(g, bot);
      bot.waiting = !!bot.seq && tapeTruckAhead(g, bot, null);
    }
    settle(g, bot, hasWork, atJob);
    return;
  }
  bot.goal = { x: goal.x, y: goal.y };
  const newGoal = bot.planKey !== goalKey;
  if (newGoal) bot.repath = 0;
  const ready = routeReady(g, bot) || (newGoal && !bot.routeFailures && !bot.routeFailed && bot.botWaitSince == null);
  const blocked = ready && blockedAhead(g, bot, layingTape);
  if (blocked) bot.repath = 0;
  if (newGoal && !ready) { cancelRouteRequest(g, bot); bot.path = []; bot.repath = REPLAN + 1; return; }
  const routeDue = bot.repath <= 0 && ready;
  if (routeDue && !requestRouteTicket(g, bot)) {
    if (newGoal || blocked || !bot.path.length) {
      if (newGoal || blocked) { bot.path = []; bot.passing = null; }
      bot.waiting = true;
      pushOut(g, bot);
      return;
    }
  }
  // A truck in the doorway: wait instead of replanning around it. The room
  // graph ignores trucks, so every bot heading for the same door would
  // otherwise burn a full search against the blocked doorway, one per tick.
  if (routeDue && bot.viaDoor && Math.hypot(bot.x - bot.viaDoor.x, bot.y - bot.viaDoor.y) > 1.2
      && truckCircles(g, false, bot).some((c) => Math.hypot(c.x - bot.viaDoor.x, c.y - bot.viaDoor.y) < c.r + 1)) {
    bot.waiting = true; bot.repath = 0.25;
    pushOut(g, bot);
    return;
  }
  if (routeDue && requestRouteTicket(g, bot)) {
    bot.planKey = goalKey;
    const approach = bot === g.coneBot && bot.task?.approach;
    const reachedGoal = (p) => goalRegion ? goalRegion(p) : approach
      ? Math.hypot(p.x - approach.x, p.y - approach.y) < 0.01 : Math.hypot(p.x - goal.x, p.y - goal.y) < 0.5;
    const score = (x, y, c) => goalRegion
      ? (reachedGoal({ x, y }) ? 0 : 1000 + Math.hypot(x - goal.x, y - goal.y) * 10) + c * 0.02
      : Math.hypot(x - goal.x, y - goal.y) * 10 + c * 0.02;
    const scoreBound = (cost) => cost * 0.02;
    // Worker routes are directed (and node-capped) so starting a job does not
    // run an undirected full-map search in one tick. A counted failure doubles
    // the next cap, so a reachable goal is proven reachable (cap past the
    // whole grid) long before the five-failure replacement budget runs out.
    const directed = !goalRegion
      ? { ...(approach || goal), radius: approach ? 0.01 : bot === g.tapeBot ? 0.5 : 0.2,
        maxNodes: (bot === g.tapeBot ? 1500 : 6000) << Math.min(bot.routeFailures || 0, 3) } : null;
    const maxCost = directed ? routeMaxCost(g) : 80;
    const stats = {};
    const reuse = preplanned && newGoal && preplanned.x === bot.x && preplanned.y === bot.y
      && (preplanned.state === bot.state || preplanned.state === 'loiter' && bot.state === 'going-to-work')
      && reachedGoal(preplanned.path.at(-1));
    const grid = reuse ? null : buildGrid(g, 0.45, bot === g.tapeBot, bot, layingTape, layingTape);
    // Primary room navigation: a goal in another room, far away or without a
    // clear sight line, goes door-to-door on the room graph immediately
    // instead of first exhausting a detail search against the wrong wall.
    // Near goals with clear sight keep the local search (genuine shortcut
    // through a doorway), same-room goals get no door (roomWaypoint null),
    // and flee/yield never come through here.
    let primaryDoor = null;
    if (!reuse && !layingTape && directed) {
      const target = approach || goal;
      const door = roomWaypoint(g, bot, target);
      if (door && Math.hypot(door.x - bot.x, door.y - bot.y) > 0.6) {
        const dist = Math.hypot(target.x - bot.x, target.y - bot.y);
        let sightClear = true;
        if (dist <= 6) {
          const steps = Math.max(1, Math.ceil(dist / (CELL / 2)));
          for (let i = 1; i < steps && sightClear; i++) {
            const x = bot.x + (target.x - bot.x) * i / steps, y = bot.y + (target.y - bot.y) * i / steps;
            if (grid.blocked[Math.floor(y / CELL) * grid.nx + Math.floor(x / CELL)]) sightClear = false;
          }
        }
        const doorKey = `${goalKey}@${door.x.toFixed(1)},${door.y.toFixed(1)}`;
        const continuing = bot.viaDoor && Math.hypot(bot.viaDoor.x - door.x, bot.viaDoor.y - door.y) < 0.1;
        if ((dist > 6 || !sightClear) && (bot.roomDoorKey !== doorKey || continuing)) {
          const doorPath = plan(grid, bot, maxCost,
            (x, y, c) => Math.hypot(x - door.x, y - door.y) * 10 + c * 0.02,
            { ...door, radius: 0.5, maxNodes: directed.maxNodes }, null, { scoreBound, stats });
          const doorEnd = doorPath.at(-1);
          if (doorEnd && Math.hypot(doorEnd.x - door.x, doorEnd.y - door.y) < 0.6) primaryDoor = { door, doorKey, doorPath };
        }
      }
    }
    bot.path = reuse ? preplanned.path : primaryDoor ? primaryDoor.doorPath
      : plan(grid, bot, maxCost, score, directed, null, { scoreBound, stats });
    if (approach && !bot.path.length && Math.floor(bot.x / CELL) === Math.floor(approach.x / CELL)
        && Math.floor(bot.y / CELL) === Math.floor(approach.y / CELL)
        && !grid.blocked[Math.floor(approach.y / CELL) * grid.nx + Math.floor(approach.x / CELL)]) {
      bot.path.push({ ...approach });
    }
    if (layingTape) bot.path = simplifyTapePath(grid, bot, bot.path, goal);
    // Detail navigation failed early: budget exhausted without reaching the
    // goal. Euclidean "progress" along a wall is not progress (level 107:
    // the tape bot oscillated along a wall 7 tiles from its goal), so when
    // the goal is in another room, aim the same capped search at the next
    // door on the room graph; arriving there replans for the following door.
    // roomWaypoint returns null for a same-room goal, and flee/yield never
    // come through here. A capped search that did make progress keeps the
    // partial-route behaviour below, a door route that also fails falls
    // through to normal failure counting/escalation, and the same door is
    // never chosen twice in a row for one goal (that would loop; escalation
    // with a doubled cap is the right answer then).
    let viaDoor = !!primaryDoor;
    if (primaryDoor) { bot.roomDoorKey = primaryDoor.doorKey; bot.viaDoor = primaryDoor.door; }
    const cappedEnd = bot.path.at(-1) || bot;
    if (!primaryDoor && (!stats.capped || reachedGoal(cappedEnd))) bot.viaDoor = null;
    if (!primaryDoor && !layingTape && directed && (stats.capped || stats.costPruned) && !reachedGoal(cappedEnd)) {
      const door = roomWaypoint(g, bot, approach || goal);
      const doorKey = door && `${goalKey}@${door.x.toFixed(1)},${door.y.toFixed(1)}`;
      const continuing = bot.viaDoor && Math.hypot(bot.viaDoor.x - door?.x, bot.viaDoor.y - door?.y) < 0.1;
      if (door && Math.hypot(door.x - bot.x, door.y - bot.y) > 0.6 && (bot.roomDoorKey !== doorKey || continuing)) {
        const doorPath = plan(grid, bot, maxCost,
          (x, y, c) => Math.hypot(x - door.x, y - door.y) * 10 + c * 0.02,
          { ...door, radius: 0.5, maxNodes: directed.maxNodes }, null, { scoreBound });
        if (doorPath.length) { bot.path = doorPath; viaDoor = true; bot.roomDoorKey = doorKey; bot.viaDoor = door; }
      }
    }
    const end = bot.path.at(-1) || bot;
    const reached = reachedGoal(end);
    // Running out of search budget on a large map is not a failed route: the
    // best cell found is usually most of the way there, so follow that partial
    // route and replan closer instead of counting a failure (five of those
    // explode the bot). A reached door is likewise a successful route. The
    // yield/truck fallbacks only diagnose a route that failed outright:
    // yieldToBots merely proves a bot-free route exists, so running it on a
    // partial/door route whose first half tile is "blocked" by the stack the
    // bot is standing beside (level 149 coneBot) replaced a good door route
    // with a traffic wait, every retry, until the failure budget exploded it.
    // Traffic genuinely ahead on a partial route is handled by following it:
    // blockedAhead replans, moveBot/pushOut and watchStuck cover the rest.
    const target = approach || goal;
    const partial = viaDoor || !reached && !layingTape && (stats.capped || stats.costPruned)
      && bot.path.length && Math.hypot(end.x - target.x, end.y - target.y)
        < Math.hypot(bot.x - target.x, bot.y - target.y) - 1;
    const skipFallbacks = partial;
    // A draw route already ignores bots and trucks, so the yield/truck-wait
    // fallback searches cannot help it; skip their chained full searches.
    if (!skipFallbacks && !reached && !layingTape && yieldToBots(g, bot, score, reachedGoal, grid, bot === g.tapeBot, directed, scoreBound, maxCost)) return;
    const truckBlocked = !skipFallbacks && !reached && !layingTape && reachableWithoutTrucks(g, bot, score, reachedGoal, bot === g.tapeBot, directed, scoreBound, maxCost);
    if (truckBlocked) {
      if (bot === g.tapeBot && bot.task) bot.routeRetryAt = g.clock + REPLAN;
      startTruckWait(g, bot, grid, score, bot === g.tapeBot, directed, scoreBound, null, maxCost);
      return;
    }
    if (primaryDoor) routeResult(g, bot, true); // a reached door is a successful route
    else if (bot === g.tapeBot && bot.task && !reached) bot.routeRetryAt = g.clock + REPLAN;
    else if (partial) { bot.routeFailures = 0; bot.routeRetryAt = g.clock + REPLAN; } // progress is not a failed route; stale failures from earlier goals must not explode a bot that is getting somewhere
    else if (!reached && grid && directed && trafficAroundGoal(grid, target)) {
      // The goal cell (or its immediate approach ring) is only blocked by a
      // truck or another bot standing there (level 111/121 coneBot): that is
      // traffic, not a failed route, and must not count toward exploding.
      bot.routeRetryAt = g.clock + REPLAN;
    }
    else routeResult(g, bot, reached);
    if (bot.routeFailed) return;
    bot.waiting = false;
    bot.repath = bot.path.length ? KEEP_ROUTE : REPLAN;
    if (g.debugBots && newGoal) console.debug('[worker bot] route planned', {
      bot: botKey(g, bot), goalKey, goal: { x: goal.x, y: goal.y }, waypoints: bot.path.length,
    });
  }
  if (layingTape) yellIfBlocked(g, bot);
  if (layingTape && tapeTruckAhead(g, bot, goal)) {
    bot.waiting = true;
    settle(g, bot, hasWork, false);
    return;
  }
  if (layingTape) bot.waiting = false;
  const start = { x: bot.x, y: bot.y };
  // Placement goals are exact spots, not work vicinities: stopping AT_JOB
  // short leaves the cone unplaced, and for a fixBot carry it can strand the
  // bot at a point spotFree rejects while the free spot sits 0.15 away with
  // no route left to close the gap (level 143, feedback fda51093).
  const stopDistance = (bot === g.coneBot && bot.task?.type === 'place')
    || (bot === g.fixBot && bot.task?.type === 'fix:carry') ? 0 : AT_JOB;
  const brakingDistance = !goalRegion && !bot.path.length && !bot.passing
    ? Math.max(0, Math.hypot(goal.x - bot.x, goal.y - bot.y) - stopDistance) : Infinity;
  const left = followPath(g, bot, speed * dt, dt, onTurn, onTurn ? goal : null, brakingDistance);
  const recoveryUntil = g.debugBots ? bot.recoveryUntil : null;
  if (!bot.waiting) watchStuck(g, bot, dt, start, (bot.motionSpeed || 0) * dt);
  if (g.debugBots && bot.recoveryUntil !== recoveryUntil) console.debug('[worker bot] stuck recovery', {
    bot: botKey(g, bot), goalKey, position: { x: bot.x, y: bot.y },
    action: bot.stuckCount === 0 ? 'temporarily skipped job' : 'escape route',
    waypoints: bot.path.length,
  });
  if (!bot.path.length && left > 0) {
    const dx = goal.x - bot.x, dy = goal.y - bot.y, d = Math.hypot(dx, dy);
    if (!goalRegion && d > 1e-6 && d < 0.5) {
      const step = Math.min(left, d), a = Math.atan2(dy, dx);
      if (Math.abs(turnAfterPath(bot, a, dt)) < TURN_FIRST) moveBot(g, bot, bot.x + dx / d * step, bot.y + dy / d * step);
    } else if (d >= 0.5 && bot.repath > REPLAN) bot.repath = REPLAN;
  }
  pushOut(g, bot);
  settle(g, bot, hasWork, atJob ?? (!bot.path.length && Math.hypot(goal.x - bot.x, goal.y - bot.y) < AT_JOB));
}
