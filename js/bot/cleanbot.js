import { CELL, FL_SPEED, SPEED, WORK_SPEED, TURN_FIRST, turnAfterPath, motionDistance, botHome, truckCircles, truckGap, clearOfTrucks, REACH, underStack, beaconState, updateTracks, boostFactor, assignBotSerial } from './common.js';
import { REPLAN, KEEP_ROUTE, preferLive, blockedAhead, goalPlan, hasPendingGoalPlan, moveBot, followPath, pushOut, buildGrid, routeDistances, reachableCells, watchStuck, outsideSorterZones, clearBotSpot, requestRouteTicket, cancelRouteRequest } from './nav.js';
import { stepHead, settle, beaconPulse } from './state.js';
import { addBotShape, addLightbar, addTrackTreads } from './mesh.js';
import { routeReady } from './recovery.js';
import { goHome } from './loiter.js';
import { OIL_DROP_AREA } from '../game.js';
import { ensureShift, shiftBump } from '../shiftreport.js';

export const CLEAN_SECS = 5; // seconds per oil drop
export const SOLVED_CLEAN_MULT = 3; // oil cleaning speed-up once every zone is filled
export const SKID_CLEAN_SECS = 0.3;
export const SKID_TRUCK_CLEARANCE = 1.5;
const BRUSH_OFFSET = 0.36, BRUSH_RADIUS = 0.17, MIN_SWEEP_HALF_LENGTH = 0.15, SWEEP_PASSES = 4;

export function makeBot(g) {
  if (!g.hatch) return null;
  const home = botHome(g.hatch);
  return { x: home.x, y: home.y, a: g.hatch.a, show: 0, mode: 'hidden', cleaning: false, state: 'loiter', task: null, path: [], repath: 0, clean: 0, brushAngle: 0, brushSpeed: 0 };
}

export function cleanBotShape(bot, g, beacon = null, lit = true) {
  if (!bot || bot.show <= 0) return null;
  const cuboids = [
    [0, -0.25, 0.2, 0.05, 0, 0.12, '#4a4d52'],
    [0, 0.25, 0.2, 0.05, 0, 0.12, '#4a4d52'],
    [0, 0, 0.22, 0.2, 0.1, 0.4, '#f2f2ee'],
    [0.2, 0, 0.04, 0.15, 0.2, 0.36, '#20262c'],
    [0.245, 0, 0.005, 0.06, 0.25, 0.31, bot.state === 'flee' ? '#ff6a4a' : '#4ec3ff', true],
    [0.28, -0.17, 0.08, 0.02, 0.1, 0.14, '#4a4d52'],
    [0.28, 0.17, 0.08, 0.02, 0.1, 0.14, '#4a4d52'],
  ];
  for (const side of [-1, 1]) addTrackTreads(cuboids, bot, side, 0.25, 0.2, 0.05, 0.12);
  const lenses = addLightbar(cuboids, { u: -0.08, hl: 0.045, hw: 0.2, midHw: 0.03, z0: 0.4, z1: 0.46, body: '#f2f2ee' }, beacon, lit);
  // Covered spill: show the telescopic brush arm reaching in under the stack.
  if (bot.cleaning && bot.task?.covered && bot.task.goal) {
    const dist = Math.hypot(bot.task.goal.x - bot.x, bot.task.goal.y - bot.y);
    if (dist > 0.4) {
      cuboids.push([(0.36 + dist) / 2, 0, (dist - 0.36) / 2, 0.03, 0.03, 0.09, '#4a4d52']);
      cuboids.push([dist, 0, 0.05, 0.17, 0, 0.1, '#e8c52e']);
    }
  }
  const wheels = [
    [0.36, 0, 0.05, 0.05, 0.17, '#e8c52e', 4, bot.brushAngle || 0],
  ];
  return { cuboids, wheels, lenses };
}

export function addCleanBotMeshes(om, tm, g) {
  if (!g.hatch) return;
  for (const bot of [g.bot, ...(g.extraCleaners || [])]) {
    addBotShape(om, bot, g.hatch, cleanBotShape(bot, g, beaconState(bot, undefined, g.clock), beaconPulse(g)), tm);
  }
}

export const FAR_CAP = 8, FAR_WEIGHT = 2, CLEAN_FAR_WEIGHT = 6; // the cleaner weighs distance from forklifts well above its own travel distance
// A bot that had to flee from a forklift keeps SPOOK_SECS of extra caution: its far-from-forklift preference is multiplied by SPOOK_MULT.
export const SPOOK_SECS = 25, SPOOK_MULT = 4;
export const farWeight = (g, bot, base) => base * (bot.spookedUntil > g.clock ? SPOOK_MULT : 1);
export function farFromTrucks(g, p) {
  let d = FAR_CAP;
  for (const c of truckCircles(g)) d = Math.min(d, Math.hypot(p.x - c.x, p.y - c.y) - c.r);
  return Math.max(0, d);
}

export const spillDrops = (sp, dropArea) => sp.drops ?? (Number.isFinite(sp.r) ? sp.r * sp.r / dropArea : 1);

function orbitSpill(g, bot, task, dt) {
  const goal = task.goal, dx = bot.x - goal.x, dy = bot.y - goal.y;
  const radius = Math.hypot(dx, dy);
  if (radius < 1e-6) return;
  const distance = Math.min(motionDistance(bot, WORK_SPEED * boostFactor(g, bot), dt), radius * 0.25);
  const direction = task.orbitDirection === -1 ? -1 : 1;
  const attempt = (dir) => {
    const radial = Math.max(-distance * 0.5, Math.min(distance * 0.5, goal.r - radius));
    const around = Math.sqrt(Math.max(0, distance * distance - radial * radial));
    const angle = Math.atan2(dy, dx) + dir * around / radius;
    const nextRadius = radius + radial;
    const next = { x: goal.x + Math.cos(angle) * nextRadius, y: goal.y + Math.sin(angle) * nextRadius };
    if (!clearBotSpot(g, bot, next) || !moveBot(g, bot, next.x, next.y)) return false;
    turnAfterPath(bot, angle + dir * Math.PI / 2, dt);
    return true;
  };
  if (task.orbitBlocked) {
    if (attempt(direction)) task.orbitBlocked = false;
    return;
  }
  if (!attempt(direction)) {
    task.orbitDirection = -direction;
    task.orbitBlocked = true;
    if (attempt(-direction)) task.orbitBlocked = false;
  }
}

function sweepSpill(g, bot, task, dt) {
  const goal = task.goal;
  if (!Number.isFinite(task.sweepAngle)) {
    task.sweepAngle = Math.hypot(goal.x - bot.x, goal.y - bot.y) > 1e-6
      ? Math.atan2(goal.y - bot.y, goal.x - bot.x) : bot.a;
    task.sweepDirection = 1; // head through the centre first instead of backing away
    task.sweepSide = 0;
    task.sweepPasses = 0;
  }
  if (task.sweepDwell > 0) { task.sweepDwell -= dt; return; }
  if (Math.abs(turnAfterPath(bot, task.sweepAngle, dt)) > 0.05) return;
  const ux = Math.cos(task.sweepAngle), uy = Math.sin(task.sweepAngle);
  const position = (bot.x - goal.x) * ux + (bot.y - goal.y) * uy;
  const direction = task.sweepDirection === 1 ? 1 : -1;
  const limit = -BRUSH_OFFSET + direction * Math.max(MIN_SWEEP_HALF_LENGTH, goal.r - BRUSH_RADIUS);
  const remaining = Math.max(0, (limit - position) * direction);
  // Ease into the pass ends so reversals have some weight.
  const speed = WORK_SPEED * boostFactor(g, bot) * Math.max(0.35, Math.min(1, remaining / 0.25));
  const distance = Math.min(motionDistance(bot, speed, dt, remaining), remaining);
  // Steer toward the pass endpoint on the line through the spill centre, so a
  // pass started off-centre (e.g. after an axis change) recentres instead of
  // scrubbing along a line through wherever the bot happened to be.
  const target = { x: goal.x + ux * limit, y: goal.y + uy * limit };
  const tx = target.x - bot.x, ty = target.y - bot.y, td = Math.hypot(tx, ty) || 1;
  const step = Math.min(distance, td);
  const next = { x: bot.x + tx / td * step, y: bot.y + ty / td * step };
  if (distance < 1e-8) {
    task.sweepDirection = -direction;
    task.sweepDwell = 0.25;
    task.sweepPasses = (task.sweepPasses || 0) + 1;
    if (task.sweepPasses >= SWEEP_PASSES) {
      task.sweepAngle = Math.atan2(goal.y - bot.y, goal.x - bot.x) + Math.PI / 4;
      task.sweepSide = -(bot.x - goal.x) * Math.sin(task.sweepAngle) + (bot.y - goal.y) * Math.cos(task.sweepAngle);
      const pos = (bot.x - goal.x) * Math.cos(task.sweepAngle) + (bot.y - goal.y) * Math.sin(task.sweepAngle);
      task.sweepDirection = pos < 0 ? 1 : -1;
      task.sweepPasses = 0;
    }
  } else if (!clearBotSpot(g, bot, next) || !moveBot(g, bot, next.x, next.y)) {
    task.sweepDirection = -direction;
  }
}

// Endgame spread: when the extra cleaners pour in, prefer jobs far from
// the other cleaners' current targets. Cheap: one distance per colleague
// per candidate, no extra routing. Penalty fades out at SPREAD_R tiles.
const SPREAD_R = 10, SPREAD_W = 1.5;
export function spreadPenalty(g, bot, x, y) {
  if (!g.solvedCleanBoost) return 0;
  let nearest = Infinity;
  for (const other of [g.bot, ...(g.extraCleaners || [])]) {
    if (!other || other === bot || !other.enabled && other !== g.bot) continue;
    const t = other.task?.goal || other;
    nearest = Math.min(nearest, Math.hypot(x - t.x, y - t.y));
  }
  return nearest < SPREAD_R ? (SPREAD_R - nearest) * SPREAD_W : 0;
}

export function pickSpill(g, bot, dropArea, canRoute = () => true) {
  const claimed = new Set([g.bot, ...(g.extraCleaners || [])].filter((b) => b && b !== bot && b.task?.type === 'spill').map((b) => b.task.id));
  const spills = preferLive(g, bot, g.oil || [], (o) => o.id).filter((sp) => !claimed.has(sp.id) && outsideSorterZones(g, bot, sp));
  if (!spills.length) return null;
  const trucks = truckCircles(g), clear = spills.filter((sp) => clearOfTrucks(sp, trucks));
  if (!clear.length || bot.spillRetryAt > g.clock || !canRoute()) return null;
  // Reachability is judged at the at-job acceptance radius, not the
  // routeDistances disc: oil sealed in a pocket between wall and stacks
  // (daily 2026-12-28) sat 1.50 tiles from the nearest reachable cell,
  // inside the 1.5 disc yet far outside goal.r + 0.12, so it was picked,
  // blocked all skid work, and looped on partial routes. One BFS decides
  // every candidate; an unreachable spill is simply not picked and is
  // re-evaluated at the next pick, so it is cleaned if a stack moves.
  const grid = buildGrid(g, 0.45, false, bot);
  const reachable = reachableCells(grid, bot);
  const acceptOf = (sp) => {
    const covered = underStack(g, sp);
    const r = Math.max(0.08, Math.sqrt(spillDrops(sp, dropArea) * dropArea) * (covered ? 0.5 : 1));
    return covered ? REACH - 0.05 : r + 0.12;
  };
  let candidates = clear.filter((sp) => Math.hypot(sp.x - bot.x, sp.y - bot.y) <= acceptOf(sp)
    || discReachable(grid, reachable, sp, acceptOf(sp)));
  if (candidates.length < clear.length) {
    // A spill sealed only by a forklift is still picked: goalPlan's
    // truck-wait owns that case. Only wall/stack-sealed oil is refused.
    const noTrucks = buildGrid(g, 0.45, false, bot, true);
    const seen = reachableCells(noTrucks, bot);
    candidates = clear.filter((sp) => candidates.includes(sp) || discReachable(noTrucks, seen, sp, acceptOf(sp)));
  }
  if (!candidates.length) { bot.spillRetryAt = g.clock + 1; return null; }
  const distances = routeDistances(grid, bot, candidates);
  let best = null, bs = Infinity;
  for (const [index, sp] of candidates.entries()) {
    const found = distances[index];
    const route = Number.isFinite(found) ? found : Math.hypot(sp.x - bot.x, sp.y - bot.y);
    const sc = (underStack(g, sp) ? 1e6 : 0) + Math.round(spillDrops(sp, dropArea) * 4) * 100 + route + spreadPenalty(g, bot, sp.x, sp.y) - (bot.spookedUntil > g.clock ? farWeight(g, bot, CLEAN_FAR_WEIGHT) * farFromTrucks(g, sp) : 0); // only a spooked cleaner goes for far-away spills
    if (sc < bs) { bs = sc; best = sp; }
  }
  return best;
}

// Oil under a stack can't be driven to: the bot stops at the edge and reaches in with its brush arms.
export function stepBot(g, dt, dropArea, bot = g.bot) {
  if (!bot) return;
  const start = { x: bot.x, y: bot.y, a: bot.a };
  if (bot !== g.bot && !bot.enabled) {
    bot.task = null; bot.cleaning = false; bot.debugTask = null;
    delete bot.photoSkidTask;
    delete bot.debugSpawn;
    delete bot.replacement;
    if (bot.mode !== 'hidden' || bot.floorTile) {
      if (bot.show === 0 && !bot.floorTile && !bot.leaving) bot.mode = 'hidden';
      else if (bot.leaving) stepHead(g, bot, dt, false);
      else if (!stepHead(g, bot, dt, true)) goHome(g, bot, dt);
    }
  } else cleanBotStep(g, bot, dt, dropArea);
  // Brush spin ramps up/down per bot instead of snapping with the shared clock.
  const brushTarget = bot.cleaning ? 18 : 0;
  bot.brushSpeed = Math.max(0, Math.min(18, (bot.brushSpeed || 0) + Math.sign(brushTarget - (bot.brushSpeed || 0)) * 30 * dt));
  bot.brushAngle = ((bot.brushAngle || 0) + bot.brushSpeed * dt) % (Math.PI * 2);
  updateTracks(bot, start, 0.25);
}

export const cleaningJobCount = (g) => Math.ceil((g.oil || []).reduce((sum, sp) => sum + spillDrops(sp, OIL_DROP_AREA), 0) - 1e-9) + (g.skidMarks?.length || 0);

// Send at most one extra cleaner home at a time, and let it finish the
// job it is on first (retiring bots pick no new work).
function retireOne(extras, candidate) {
  if (extras.some((b) => b.retiring || (!b.enabled && b.show > 0 && b.mode !== 'hidden'))) return false;
  const bot = extras.find(candidate);
  if (!bot) return false;
  if (bot.task || bot.photoSkidTask) bot.retiring = true;
  else bot.enabled = false;
  return true;
}

export function scaleCleaners(g, solved = false) {
  g.solvedCleanBoost = solved;
  if (!g.bot || !g.hatch) return;
  const count = cleaningJobCount(g);
  const extras = g.extraCleaners ||= [];
  if (solved) {
    // All zones filled: call in an extra cleaner per 40 dirt, send one
    // home per 20 cleaned, first in first out.
    // Demand is back (level re-solved): cancel a pending retirement for
    // every cleaner the solved thresholds still want.
    let rank = 0;
    for (const bot of extras) if (bot.enabled && rank++ < Math.floor(count / 40)) bot.retiring = false;
    let enabled = extras.filter((bot) => bot.enabled).length;
    while (enabled < Math.floor(count / 40)) {
      let bot = extras.find((b) => !b.enabled);
      if (!bot) { extras.push(bot = { ...makeBot(g), enabled: false, debugSpawn: true }); assignBotSerial(g, bot, 'bot'); }
      bot.enabled = true;
      if (bot.mode === 'hidden') bot.debugSpawn = true;
      enabled++;
    }
    while (enabled > 0 && count < enabled * 40 - 20) {
      if (!retireOne(extras, (b) => b.enabled)) break;
      enabled--;
    }
    const shift = ensureShift(g);
    shift.cleanerReinforcements = Math.max(shift.cleanerReinforcements || 0, enabled);
    return;
  }
  while (count > (extras.length + 1) * 400) { const bot = { ...makeBot(g), enabled: true, debugSpawn: true }; extras.push(bot); assignBotSerial(g, bot, 'bot'); }
  extras.forEach((bot, i) => {
    if (bot.retiring && count >= i * 400 + 200) bot.retiring = false;
    if (count > (i + 1) * 400 && !bot.enabled) {
      bot.enabled = true;
      if (bot.mode === 'hidden') bot.debugSpawn = true;
    }
  });
  retireOne(extras, (b, i) => b.enabled && count < i * 400 + 200);
  const shift = ensureShift(g);
  shift.cleanerReinforcements = Math.max(shift.cleanerReinforcements || 0,
    extras.filter((b) => b.enabled).length);
}

// Any free reachable cell within `radius` of a point (the routeDistances
// disc for skid marks, the at-job acceptance radius for spills).
function discReachable(grid, reachable, m, radius = 1.5) {
  for (let j = Math.max(0, Math.ceil((m.y - radius) / CELL - 0.5)); j <= Math.min(grid.ny - 1, Math.floor((m.y + radius) / CELL - 0.5)); j++)
    for (let i = Math.max(0, Math.ceil((m.x - radius) / CELL - 0.5)); i <= Math.min(grid.nx - 1, Math.floor((m.x + radius) / CELL - 0.5)); i++) {
      const id = j * grid.nx + i;
      if (!grid.blocked[id] && reachable[id]
        && Math.hypot((i + 0.5) * CELL - m.x, (j + 0.5) * CELL - m.y) <= radius) return true;
    }
  return false;
}

function cleanBotStep(g, bot, dt, dropArea) {
  if (!bot || !g.hatch) return;
  if (bot.retiring && !bot.task && !bot.photoSkidTask) { bot.retiring = false; bot.enabled = false; return; }
  if (bot !== g.bot && bot.leaving && bot.show < 1) {
    stepHead(g, bot, dt, false);
    if (bot.mode === 'hidden') bot.debugSpawn = true;
    return;
  }
  const safeMark = (m) => clearOfTrucks(m, truckCircles(g)) && outsideSorterZones(g, bot, m);
  const photoActive = ['zone-photo', 'truck-photo'].includes(g.inspector?.task?.type);
  if (bot.task?.type === 'skid' && photoActive) {
    bot.photoSkidTask = bot.task;
    bot.task = null;
    bot.path = []; bot.passing = null; bot.repath = 0;
  }
  if (!photoActive && !bot.task && bot.photoSkidTask) {
    const paused = bot.photoSkidTask;
    const mark = (g.skidMarks || []).find((item) => item.id === paused.id);
    const claimed = [g.bot, ...(g.extraCleaners || [])].some((other) =>
      other && other !== bot && [other.task, other.photoSkidTask].some((task) => task?.type === 'skid' && task.id === paused.id));
    if (mark && !claimed) bot.task = paused;
    delete bot.photoSkidTask;
  }
  if (bot.task && !outsideSorterZones(g, bot, bot.task.goal)) {
    bot.task = null; bot.path = []; bot.passing = null; bot.repath = 0;
    bot.routeLoiter = null; bot.waiting = false; bot.waitT = 0; bot.botWaitSince = null;
  }
  if (!bot.task && bot.state !== 'flee') {
    const spill = pickSpill(g, bot, dropArea, () => requestRouteTicket(g, bot));
    const claimed = new Set([g.bot, ...(g.extraCleaners || [])].filter((b) => b && b !== bot)
      .flatMap((b) => [b.task, b.photoSkidTask]).filter((task) => task?.type === 'skid').map((task) => task.id));
    const marks = spill || photoActive ? [] : preferLive(g, bot, (g.skidMarks || []).filter((m) => !claimed.has(m.id) && safeMark(m)), (m) => m.id);
    // Exact branch-and-bound for the argmin below: with 100+ skid marks the
    // unbounded routeDistances walk runs until the farthest mark is found
    // (most of the map), but only the nearest by route+spread matters.
    // Unreachable marks keep their Euclidean fallback. The walk is capped
    // at the smallest Euclidean+spread: a mark found at or under that cap
    // beats every Euclidean fallback, so no reachableCells prefilter (a
    // full-map BFS per pick) is needed. Only when nothing is found under
    // the cap -- nearest mark behind a wall, or all unreachable -- does
    // the old seeded walk with the prefilter run.
    let markD = null;
    if (marks.length && requestRouteTicket(g, bot)) {
      const grid = buildGrid(g, 0.45, false, bot);
      const spreads = marks.map((m) => spreadPenalty(g, bot, m.x, m.y));
      const euclid = marks.map((m, index) => Math.hypot(m.x - bot.x, m.y - bot.y) + spreads[index]);
      const capE = Math.min(...euclid);
      let bestFound = Infinity;
      let distances = routeDistances(grid, bot, marks, 1.5, 80, null, (index, cost) => {
        bestFound = Math.min(bestFound, cost + spreads[index]);
        return Math.min(capE, bestFound);
      });
      if (bestFound <= capE) {
        markD = marks.map((m, index) => Number.isFinite(distances[index]) ? distances[index] + spreads[index] : Infinity);
        // An unreachable mark tying the winner on Euclidean fallback and
        // earlier in the list would have won the old argmin; check only
        // those (exact ties are the only case that can matter).
        const winner = markD.indexOf(Math.min(...markD));
        const tied = marks.flatMap((m, index) => index < winner && !Number.isFinite(distances[index]) && euclid[index] <= bestFound ? [index] : []);
        if (tied.length) {
          const reachable = reachableCells(grid, bot);
          for (const index of tied) if (!discReachable(grid, reachable, marks[index])) markD[index] = euclid[index];
        }
      } else {
        const reachable = reachableCells(grid, bot);
        const markReachable = marks.map((m) => discReachable(grid, reachable, m));
        let bestD = Infinity;
        marks.forEach((m, index) => { if (!markReachable[index]) bestD = Math.min(bestD, euclid[index]); });
        distances = routeDistances(grid, bot, marks, 1.5, 80, null, (index, cost) => {
          bestD = Math.min(bestD, cost + spreads[index]);
          return bestD;
        });
        markD = marks.map((m, index) => Number.isFinite(distances[index]) ? distances[index] + spreads[index]
          : markReachable[index] ? Infinity : euclid[index]);
      }
    }
    const mark = marks.reduce((best, m, index) => {
      const d = markD ? markD[index]
        : Math.hypot(m.x - bot.x, m.y - bot.y) + spreadPenalty(g, bot, m.x, m.y);
      return !best || d < best.d ? { item: m, d } : best;
    }, null)?.item;
    const target = spill || mark;
    if (target) {
      const covered = underStack(g, target);
      bot.task = { type: spill ? 'spill' : 'skid', key: target.id, id: target.id,
        goal: { x: target.x, y: target.y, r: spill ? Math.max(0.08, Math.sqrt(spillDrops(spill, dropArea) * dropArea) * (covered ? 0.5 : 1)) : 0.35 },
        covered, ...(spill ? { orbitDirection: 1 } : {}) };
    }
  }
  if (!bot.task && cleaningJobCount(g) <= 0) cancelRouteRequest(g, bot);
  const task = bot.task;
  const spill = task?.type === 'spill' ? g.oil?.find((item) => item.id === task.id) : null;
  if (task) {
    const covered = underStack(g, task.goal);
    if (task.covered !== covered) {
      task.covered = covered;
      bot.path = []; bot.passing = null; bot.repath = 0; bot.routeLoiter = null;
      delete task.sweepAngle; delete task.sweepDirection; delete task.sweepSide; delete task.sweepPasses;
    }
    if (spill) task.goal.r = Math.max(0.08, Math.sqrt(spillDrops(spill, dropArea) * dropArea) * (task.covered ? 0.5 : 1));
  }
  bot.debugTask = task ? `${task.type} ${task.id} at ${task.goal.x.toFixed(1)},${task.goal.y.toFixed(1)}` : null;
  bot.cleaning = false;
  bot.goal = null;
  if (stepHead(g, bot, dt, !!task)) return;
  if (!task) return;
  const speed = bot.state === 'right-of-way' ? FL_SPEED : SPEED * boostFactor(g, bot);
  const key = task.key;
  if (bot.planKey !== key) { bot.planKey = key; bot.repath = 0; }
  const goal = task.goal;
  const sweepSpillNow = spill && !task.covered && goal.r <= BRUSH_OFFSET + BRUSH_RADIUS;
  if (Number.isFinite(task.sweepAngle)) {
    const dx = bot.x - goal.x, dy = bot.y - goal.y;
    const sideways = Math.abs(-dx * Math.sin(task.sweepAngle) + dy * Math.cos(task.sweepAngle) - (task.sweepSide || 0));
    if (!sweepSpillNow || Math.hypot(dx, dy) > goal.r + BRUSH_OFFSET + MIN_SWEEP_HALF_LENGTH + 0.12 || sideways > 0.1 || bot.path.length) {
      delete task.sweepAngle; delete task.sweepDirection; delete task.sweepSide; delete task.sweepPasses;
      bot.repath = 0;
    }
  }
  const sweeping = sweepSpillNow && Number.isFinite(task.sweepAngle);
  bot.goal = { x: goal.x, y: goal.y }; // shown by the debug overlay
  bot.didTurn = false;
  const blocked = routeReady(g, bot) && blockedAhead(g, bot);
  if (blocked) bot.repath = 0;
  if (!sweeping && bot.repath <= 0 && routeReady(g, bot)) {
    if (requestRouteTicket(g, bot)) {
      // The goal disc is the acceptance radius, not the dirt radius: a skid
      // mark against a stack has every score-0 cell blocked, and a ranked
      // search for one explored the whole map (level 127: 16894 nodes)
      // although arrival accepts goal.r + 0.5. acceptScore stops at the
      // at-job radius; the node cap bounds a truly unreachable goal.
      const acceptR = task.covered ? REACH - 0.05 : task.type === 'spill' ? goal.r + 0.12 : goal.r + 0.5;
      const atJobR = task.covered ? REACH - 0.05 : goal.r + 0.12;
      bot.path = goalPlan(g, bot, key, (x, y) => Math.max(0, Math.hypot(x - goal.x, y - goal.y) - goal.r) * 10,
        (e) => Math.hypot(e.x - goal.x, e.y - goal.y) <= acceptR,
        () => 0, { x: goal.x, y: goal.y, radius: acceptR, ranked: true, maxNodes: 6000,
          acceptScore: Math.max(0, (atJobR - goal.r) * 10) });
      if (!bot.task || bot.routeFailed || bot.routeLoiter) return;
      bot.repath = hasPendingGoalPlan(bot, key) ? 0 : (bot.waiting || !bot.path.length || bot.goalPlanPartial ? REPLAN : KEEP_ROUTE); // a route is kept until something disturbs it
    } else if (blocked || !bot.path.length) {
      if (blocked) { bot.path = []; bot.passing = null; }
      bot.waiting = true;
    }
  }

  const start = { x: bot.x, y: bot.y };
  const workDistance = Math.hypot(goal.x - bot.x, goal.y - bot.y);
  // At the job the work motion (orbit/sweep/reach) owns the bot: drop any leftover
  // route so followPath cannot keep steering it (and feeding motionSpeed) while it cleans.
  if (workDistance <= (task.covered ? REACH : goal.r + 0.12)) { bot.path = []; bot.passing = null; }
  const atWork = !bot.path.length && (sweeping || workDistance <= goal.r + 0.12 || (task.covered && workDistance <= REACH));
  const stopRadius = task.type === 'spill' && !task.covered ? goal.r : goal.r * 0.5;
  const brakeDistance = !bot.path.length && !bot.passing ? Math.max(0, workDistance - stopRadius) : Infinity;
  const move = atWork ? 0 : followPath(g, bot, speed * dt, dt, null, null, brakeDistance);
  if (atWork) {
    bot.stuckTime = 0; bot.stuckAnchor = null;
  } else if (!bot.waiting) watchStuck(g, bot, dt, start, (bot.motionSpeed || 0) * dt);
  if (!bot.task) return;
  // The grid is coarse: finish the last few centimetres in a straight line.
  if (!sweeping && !bot.path.length && move > 0) {
    const d = Math.hypot(goal.x - bot.x, goal.y - bot.y);
    if (d > 1e-6 && d < (task.type === 'skid' ? goal.r + 0.5 : 0.5) && truckGap(g, goal, false, bot) > 0 && !underStack(g, goal)) {
      const step = Math.min(move, Math.max(0, d - stopRadius));
      const turnError = turnAfterPath(bot, Math.atan2(goal.y - bot.y, goal.x - bot.x), dt);
      if (task.type === 'spill' && !task.covered) bot.didTurn = true;
      if (Math.abs(turnError) < TURN_FIRST) moveBot(g, bot, bot.x + (goal.x - bot.x) / d * step, bot.y + (goal.y - bot.y) / d * step);
    }
  }

  pushOut(g, bot);

  let d = Math.hypot(goal.x - bot.x, goal.y - bot.y);
  const reaching = !bot.path.length && d <= REACH && task.covered;
  let atJob = d <= goal.r + 0.12 || reaching || (sweeping && !bot.path.length);
  if (atJob) { bot.path = []; bot.passing = null; }
  // If route following moved the bot into range this tick, let the work motion start next tick.
  const routeMoved = Math.hypot(bot.x - start.x, bot.y - start.y) > 1e-9;
  if (atJob && spill && !task.covered && !routeMoved) {
    if (sweepSpillNow) sweepSpill(g, bot, task, dt);
    else {
      orbitSpill(g, bot, task, dt);
      d = Math.hypot(goal.x - bot.x, goal.y - bot.y);
      atJob = d <= goal.r + 0.12;
    }
  }
  if (atJob) {
    const target = (task.type === 'spill' ? g.oil : g.skidMarks)?.find((item) => item.id === task.id);
    if (!target || Math.hypot(target.x - goal.x, target.y - goal.y) >= 0.22 || (task.type === 'skid' && !safeMark(target))) {
      bot.task = null; bot.debugTask = null; bot.path = []; bot.repath = 0;
      settle(g, bot, false, false);
      return;
    }
    bot.cleaning = true;
    if (reaching) turnAfterPath(bot, Math.atan2(goal.y - bot.y, goal.x - bot.x), dt);
    if (task.type === 'spill') {
      const before = spillDrops(target, dropArea);
      const drops = before - dt * boostFactor(g, bot) * (g.solvedCleanBoost ? SOLVED_CLEAN_MULT : 1) / CLEAN_SECS;
      shiftBump(g, 'oilDropsCleaned', Math.min(before, Math.max(0, before - drops)));
      if (drops <= 1e-9) { bot.lastJobTruck = target.sourceTruck ?? null; bot.lastJobType = 'spill'; g.oil.splice(g.oil.indexOf(target), 1); bot.task = null; shiftBump(g, 'oilCleaned'); }
      else { target.drops = drops; target.r = Math.sqrt(drops * dropArea); }
    } else {
      const marksBefore = g.skidMarks.length;
      for (const m of g.skidMarks) if (safeMark(m) && Math.hypot(m.x - goal.x, m.y - goal.y) < 0.5) m.left -= dt * boostFactor(g, bot) / SKID_CLEAN_SECS;
      g.skidMarks = g.skidMarks.filter((m) => m.left > 1e-9);
      if (g.skidMarks.length < marksBefore) shiftBump(g, 'skidCleaned', marksBefore - g.skidMarks.length);
      if (!g.skidMarks.includes(target)) { bot.lastJobTruck = target.sourceTruck ?? null; bot.lastJobType = 'skid'; bot.task = null; }
    }
  }
  settle(g, bot, true, atJob);
}
