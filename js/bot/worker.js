import { BOT_R, CELL, FL_SPEED, SPEED, WORK_SPEED, TURN_FIRST, turnAfterPath, botKey, tapeDeploying, truckCircles } from './common.js';
import { buildGrid, plan, simplifyTapePath, REPLAN, KEEP_ROUTE, blockedAhead, moveBot, followPath, pushOut, watchStuck, reachableWithoutTrucks, startTruckWait, yieldToBots, requestRouteTicket, cancelRouteRequest } from './nav.js';
import { stepHead, settle, yellIfBlocked } from './state.js';
import { routeReady, routeResult } from './recovery.js';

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
  if (routeDue && requestRouteTicket(g, bot)) {
    bot.planKey = goalKey;
    const approach = bot === g.coneBot && bot.task?.approach;
    const reachedGoal = (p) => goalRegion ? goalRegion(p) : approach
      ? Math.hypot(p.x - approach.x, p.y - approach.y) < 0.01 : Math.hypot(p.x - goal.x, p.y - goal.y) < 0.5;
    const score = (x, y, c) => goalRegion
      ? (reachedGoal({ x, y }) ? 0 : 1000 + Math.hypot(x - goal.x, y - goal.y) * 10) + c * 0.02
      : Math.hypot(x - goal.x, y - goal.y) * 10 + c * 0.02;
    const scoreBound = (cost) => cost * 0.02;
    // Tape routes are directed (and node-capped) so starting to draw does not
    // run an undirected full-map search in one tick.
    const directed = !goalRegion && (bot === g.coneBot || bot === g.tapeBot)
      ? { ...(approach || goal), radius: approach ? 0.01 : bot === g.tapeBot ? 0.5 : 0.2,
        ...(bot === g.tapeBot ? { maxNodes: 1500 } : {}) } : null;
    const reuse = preplanned && newGoal && preplanned.x === bot.x && preplanned.y === bot.y
      && (preplanned.state === bot.state || preplanned.state === 'loiter' && bot.state === 'going-to-work')
      && reachedGoal(preplanned.path.at(-1));
    const grid = reuse ? null : buildGrid(g, 0.45, bot === g.tapeBot, bot, layingTape, layingTape);
    bot.path = reuse ? preplanned.path : plan(grid, bot, 80, score, directed, null, { scoreBound });
    if (approach && !bot.path.length && Math.floor(bot.x / CELL) === Math.floor(approach.x / CELL)
        && Math.floor(bot.y / CELL) === Math.floor(approach.y / CELL)
        && !grid.blocked[Math.floor(approach.y / CELL) * grid.nx + Math.floor(approach.x / CELL)]) {
      bot.path.push({ ...approach });
    }
    if (layingTape) bot.path = simplifyTapePath(grid, bot, bot.path, goal);
    const end = bot.path.at(-1) || bot;
    const reached = reachedGoal(end);
    // A draw route already ignores bots and trucks, so the yield/truck-wait
    // fallback searches cannot help it; skip their chained full searches.
    if (!reached && !layingTape && yieldToBots(g, bot, score, reachedGoal, grid, bot === g.tapeBot, directed, scoreBound)) return;
    const truckBlocked = !reached && !layingTape && reachableWithoutTrucks(g, bot, score, reachedGoal, bot === g.tapeBot, directed, scoreBound);
    if (truckBlocked) {
      if (bot === g.tapeBot && bot.task) bot.routeRetryAt = g.clock + REPLAN;
      startTruckWait(g, bot, grid, score, bot === g.tapeBot, directed, scoreBound);
      return;
    }
    if (bot === g.tapeBot && bot.task && !reached) bot.routeRetryAt = g.clock + REPLAN;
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
  const stopDistance = bot === g.coneBot && bot.task?.type === 'place' ? 0 : AT_JOB;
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
