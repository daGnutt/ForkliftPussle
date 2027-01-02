import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inHallway } from '../js/hallways.js';
import { startTruckWait, stepRouteLoiter, roomWaypoint } from '../js/bot/nav.js';
import { parkingGoalPlan } from '../js/bot/nav.js';
import { safeDoorwayPassing } from '../js/bot/common.js';
import { doorwayFrame, pairedDoorDirections, doorwayArrows, doorwayFlowArrow } from '../js/doorways.js';
import { hallwayOverlap } from '../js/hallways.js';
import { drive, maxSteerFor } from '../js/forklift.js';
import { newGame, update, addTruck, removeTruck, truckView, forkUp, forkDown, zoneDone, zoneWonky, flaggedStacks, flagSymbol, endPhotos, stackPhotoScene, score, OIL_DROP_AREA } from '../js/game.js';
import { issues } from '../js/photo.js';
import { buildGrid, plan, simplifyTapePath, fleePlan, pathLength, blockedAhead, routeDistance, routeDistances, reachableCells, costFieldPath, moveBot, followPath, pushOut, watchStuck, STUCK_SECS, waitPlan, hatchExitPlan, pathDistance, BOT_TRAFFIC_SECS, beginRouteTick, endRouteTick, requestRouteTicket, goalPlan, hasPendingGoalPlan } from '../js/bot/nav.js';
import { BOT_R, CLEAN_SECS, JOB_TRUCK_CLEARANCE, clearOfTrucks, truckGap, botDrawPos, TURN_RATE, scaleCleaners, pickSpill, stepBot, stepInspector, stepConeBot, stepFixBot, coneTargets, areaComplete, areaMarkKey, stackSig, stepConeCollisions, stepTapeBot, stepTapeFireworks, tapeFireworksArmed, tapeFireworkPosts, setFireworkRandom, stepTapeCollisions, tapeCorners, tapeLines, tapeSegment, tapeCrossesInterior, tapeDetourCrossesInterior, trailingTape, stepSeq, startSpawn, startDespawn, addTapeBotMeshes } from '../js/bot.js';
import { serializeGame, deserializeGame } from '../js/savestate.js';
import { BOX_HALF_X, halfY, zoneExt, rectPoly, sat } from '../js/geom.js';
import { FL } from '../js/forklift.js';
import { run, NONE, flatWorld, driveUntil, settleFalling } from './common.js';
import { floorDecals } from '../js/decals.js';
import { BOT_WORK_SPACE, WORK_SPEED, FLEE_TURN_RATE, SCARE, CALM, approachGap, motionDistance, botSpeedAtLeast, botKey, botByKey, outranks, laneAt, makeHatch, rectDist, truckCircles, hatchGap, HATCH_CLEARANCE, requestHatch } from '../js/bot/common.js';
import { laserAllCones, clearConeSpot, conePlacement, coneDoorsOpen, crashSiteContours, CONE_FORKLIFT_RETRY_SECS } from '../js/bot/conebot.js';
import { FIX_LEAVE_DIST, spotFree } from '../js/bot/fixbot.js';
import { MAX_ROUTE_FAILURES, BOT_OIL_RADIUS, TILE_SECS, hatchBlocked, floorArrivalSpot, routeResult, explodeBot, stepBotImpacts, truckImpactNormalSpeed, stepRecovery, startBotExplosions, stepBotExplosions, spawnAllBots, setBotCrashHook } from '../js/bot/recovery.js';
import { stepHead, threatOf, settle, setState, yellIfBlocked, FLARE_CHANCE, FLARE_FIRST_DISTANCE, FLARE_SPACING, setFlareRandom } from '../js/bot/state.js';
import { goHome, sightHits, viewingSpot, stepLoiter, truckPoseInFrame } from '../js/bot/loiter.js';
import { stepWorker } from '../js/bot/worker.js';
import { stepCompanions, roomAt, markPlayerPens, playerOf } from '../js/bot/companion.js';
import { BOX_SECS, AREA_SECS, AREA_MAX_SECS, LAMP_MAX_SPEED, PHOTO_OBSCURED_MAX_ATTEMPTS, TRUCK_PHOTO_IDLE_SECS, TRUCK_PHOTO_COOLDOWN_SECS, TRUCK_PHOTO_MAX_SECS, TRUCK_PHOTO_POSE_ROUTE, TRUCK_PHOTO_CAPTIONS, TRUCK_PHOTO_DRIVER_TURN_SECS, TRUCK_PHOTO_DRIVER_TURN_MAX, findTruckPhotoJobs, truckPhotoDriverTurn, inspectorFlashlight, inspectorLampPose, scanBeam, pendingZones } from '../js/bot/inspector.js';
import { snapshot, applySnapshot } from '../js/net/protocol.js';
import { SPEED, boostFactor, BOOST_SECS, BOOST_COOLDOWN_SECS } from '../js/bot/common.js';
import { hornGreeting, stepGreetPause } from '../js/bot/state.js';
import { BOTSPEAK, speak, maybeWorkSpeak, maybeIdleSpeak } from '../js/bot/speech.js';

const hasBarrel = (g) => g.stacks.some((s) => s.layers.includes(6));
const botGame = () => {
  const g = newGame(4, 0);
  assert.ok(hasBarrel(g) && g.hatch && g.bot, 'barrel levels get a hatch and a hidden bot');
  assert.equal(g.bot.show, 0);
  return g;
};
const mid = (g) => ({ x: g.w / 2, y: g.h / 2 });
const clearOf = (g, p) => { g.fl.x = p.x < g.w / 2 ? g.w - 1 : 1; g.fl.y = p.y < g.h / 2 ? g.h - 1 : 1; };
const botKinds = ['bot', 'inspector', 'coneBot', 'tapeBot'];
const fillTapeAreas = (g, areas) => {
  g.zones = areas.map((a) => ({ x: a.x + a.w / 2, y: a.y + a.h / 2, color: a.color, count: 1 }));
  g.stacks = g.zones.map((z) => ({ x: z.x, y: z.y, layers: [z.color], rots: [0], pen: [{ crash: 0, sq: 0 }] }));
  return (z) => g.stacks.find((s) => s.x === z.x && s.y === z.y);
};
const scanTapeZone = (g, z, stack, ok = true) => {
  const key = `${z.x},${z.y},${z.color}`;
  if (!g.inspections.seen.includes(key)) g.inspections.seen.push(key);
  g.inspections.sigs[key] = stackSig(stack);
  g.inspections.photos[key] = { ok, pens: [{ shift: 0 }] };
};
const idleStep = (g, kind, dt) => {
  if (kind === 'bot') stepBot(g, dt, 1.15 ** 2 / 50);
  else if (kind === 'inspector') stepInspector(g, dt, [], () => null, () => false);
  else if (kind === 'coneBot') stepConeBot(g, dt, []);
  else stepTapeBot(g, dt, [], () => null, () => false);
};

{
  const first = {}, second = {}, g = { clock: 0, bot: first, sorterBot: second, extraCleaners: [] };
  beginRouteTick(g);
  assert.equal(requestRouteTicket(g, first), true, 'the first due bot gets the ticket for this tick');
  assert.equal(requestRouteTicket(g, second), false, 'a second bot cannot route in the same tick');
  assert.equal(requestRouteTicket(g, first), true, 'the ticket owner can complete nested route planning');
  endRouteTick(g);

  g.clock += 1 / 120;
  beginRouteTick(g);
  assert.equal(requestRouteTicket(g, first), false, 'a recent route yields to a bot that has not routed');
  assert.equal(requestRouteTicket(g, second), true, 'the longest-waiting bot gets the next ticket');
  endRouteTick(g);

  g.clock += 1 / 120;
  beginRouteTick(g);
  assert.equal(requestRouteTicket(g, second), false, 'the most recent route does not take another ticket');
  assert.equal(requestRouteTicket(g, first), true, 'waiting bots are served without starvation');
  endRouteTick(g);
}

{
  const worker = { state: 'working' }, fleeing = { state: 'flee' };
  const g = { clock: 0, bot: worker, sorterBot: fleeing, extraCleaners: [] };
  beginRouteTick(g);
  assert.equal(requestRouteTicket(g, worker), true);
  assert.equal(requestRouteTicket(g, fleeing), false);
  endRouteTick(g);
  g.clock += 1 / 120;
  beginRouteTick(g);
  assert.equal(requestRouteTicket(g, worker), false, 'a pending flee request takes priority next tick');
  assert.equal(requestRouteTicket(g, fleeing), true);
  endRouteTick(g);
  for (let i = 0; i < 3; i++) {
    g.clock += 1 / 120;
    beginRouteTick(g);
    assert.equal(requestRouteTicket(g, fleeing), true);
    endRouteTick(g);
  }
  g.clock += 1 / 120;
  beginRouteTick(g);
  assert.equal(requestRouteTicket(g, fleeing), false, 'normal work gets a turn after repeated emergency routes');
  assert.equal(requestRouteTicket(g, worker), true);
  endRouteTick(g);
}

{
  const grid = { nx: 64, ny: 48, blocked: new Uint8Array(64 * 48), doors: [], doorDirections: [] };
  const from = { x: 1.125, y: 1.125 }, target = { x: 6.125, y: 6.125 };
  let fullVisits = 0, boundedVisits = 0;
  const score = (x, y, cost) => {
    fullVisits++;
    return Math.hypot(x - target.x, y - target.y) * 10 + cost * 0.02;
  };
  const baseline = plan(grid, from, 80, score);
  const bounded = plan(grid, from, 80, (x, y, cost) => {
    boundedVisits++;
    return Math.hypot(x - target.x, y - target.y) * 10 + cost * 0.02;
  }, null, null, { scoreBound: (cost) => cost * 0.02 });
  assert.deepEqual(bounded, baseline, 'a proven score bound keeps the selected route');
  assert.ok(boundedVisits < fullVisits, 'a proven score bound stops the flood once no cell can improve the score');
}

{
  const g = botGame(), bot = g.bot;
  flatWorld(g); g.stacks = []; g.doors = [];
  g.inspector = null; g.sorterBot = null; g.coneBot = null; g.tapeBot = null; g.fixBot = null; g.extraCleaners = [];
  Object.assign(bot, { show: 1, mode: 'out', state: 'working', path: [], waiting: false, routeFailed: false });
  let visits = 0;
  const score = (x, y, cost) => { visits++; return cost; };
  const reached = () => false;
  assert.deepEqual(goalPlan(g, bot, 'blocked-goal', score, reached, (cost) => cost), []);
  assert.ok(hasPendingGoalPlan(bot, 'blocked-goal'), 'a failed main search queues staged diagnosis');
  const afterMain = visits;
  g.clock += 1 / 120;
  goalPlan(g, bot, 'blocked-goal', score, reached, (cost) => cost);
  assert.equal(visits, afterMain, 'bot-blocker diagnosis runs on a later ticket');
  assert.ok(hasPendingGoalPlan(bot, 'blocked-goal'));
  g.clock += 1 / 120;
  goalPlan(g, bot, 'blocked-goal', score, reached, (cost) => cost);
  assert.ok(visits > afterMain, 'truck reachability is checked on its own ticket');
  assert.ok(!hasPendingGoalPlan(bot, 'blocked-goal'));
}

{
  // Oil sealed in a pocket between wall and stacks (daily 2026-12-28):
  // nearest reachable cell 1.50 tiles away, outside the at-job radius.
  // pickSpill must not choose it (it blocked all skid work), and must
  // choose it once the stacks move and it is reachable again.
  const g = botGame(), bot = g.bot;
  flatWorld(g); g.doors = [];
  g.inspector = null; g.sorterBot = null; g.coneBot = null; g.tapeBot = null; g.fixBot = null; g.extraCleaners = [];
  Object.assign(bot, { x: 5, y: 5.375, show: 1, mode: 'out', state: 'loiter', task: null, path: [] });
  clearOf(g, { x: 0.375, y: 5.375 });
  const stack = (x, y) => ({ x, y, layers: [1], rots: [0], pen: [{ crash: 0, sq: 0 }] });
  g.stacks = [stack(1.153, 4.649), stack(1.097, 6.228)];
  const sealed = { id: 'sealed-oil', x: 0.375, y: 5.375, drops: 16, r: 0.65 };
  g.oil = [sealed];
  assert.equal(pickSpill(g, bot, OIL_DROP_AREA), null, 'sealed oil outside the at-job radius is not picked');
  g.stacks = []; g.clock += 2; // past the re-evaluation gate
  assert.equal(pickSpill(g, bot, OIL_DROP_AREA), sealed, 'the same spill is picked once reachable');
}

{
  // A partial route whose endpoint never improves must not reset the
  // give-up timer: repeat endpoints count as failures until the task is
  // skipped, instead of looping on shuffles toward a sealed goal.
  const g = botGame(), bot = g.bot;
  flatWorld(g); g.stacks = []; g.doors = [];
  g.inspector = null; g.sorterBot = null; g.coneBot = null; g.tapeBot = null; g.fixBot = null; g.extraCleaners = [];
  Object.assign(bot, { x: 2, y: 5, show: 1, mode: 'out', state: 'working', path: [], waiting: false, routeFailed: false, waitT: 0, partialBest: null, skip: {} });
  clearOf(g, { x: 22, y: 5 });
  bot.task = { type: 'spill', key: 'sealed-goal', id: 'sealed-goal', goal: { x: 22, y: 5, r: 0.65 } };
  const goal = { x: 22, y: 5, radius: 0.77, ranked: true, maxNodes: 200, acceptScore: 1.2 };
  const score = (x, y) => Math.max(0, Math.hypot(x - 22, y - 5) - 0.65) * 10;
  const reached = (e) => Math.hypot(e.x - 22, e.y - 5) <= 0.77;
  const first = goalPlan(g, bot, 'sealed-goal', score, reached, () => 0, goal);
  assert.ok(first.length && bot.goalPlanPartial, 'first capped route is a partial route with progress');
  assert.equal(bot.waitT, 0);
  for (let i = 0; i < 60 && bot.task; i++) { g.clock += 0.5; goalPlan(g, bot, 'sealed-goal', score, reached, () => 0, goal); }
  assert.equal(bot.task, null, 'repeat partial endpoints give up instead of looping');
  assert.ok(bot.skip['sealed-goal'] > g.clock, 'the sealed task is skipped');
}

{
  const g = newGame(22, 20261214, true), first = g.bot, second = g.sorterBot;
  assert.ok(first && second);
  for (const [bot, x] of [[first, 6], [second, 35]]) {
    Object.assign(bot, { x, y: 8, show: 1, mode: 'out', state: 'going-to-work',
      path: [], passing: null, planKey: null, repath: 0, routeFailures: 0, stuckFailures: 0 });
  }
  beginRouteTick(g);
  stepWorker(g, first, 1 / 120, true, { x: 10, y: 8 }, 'first-goal');
  stepWorker(g, second, 1 / 120, true, { x: 30, y: 8 }, 'second-goal');
  assert.equal(first.planKey, 'first-goal', 'the granted bot plans its movement route');
  assert.equal(second.planKey, null, 'the queued bot does not plan a competing route');
  assert.equal(second.routeFailures, 0, 'waiting for a ticket does not count as a route failure');
  endRouteTick(g);

  g.clock += 1 / 120;
  beginRouteTick(g);
  stepWorker(g, first, 1 / 120, true, { x: 10, y: 8 }, 'first-goal');
  stepWorker(g, second, 1 / 120, true, { x: 30, y: 8 }, 'second-goal');
  assert.equal(second.planKey, 'second-goal', 'the queued route is planned on the next available tick');
  endRouteTick(g);
}

{
  const g = newGame(22, 20261214, true), first = g.bot, second = g.sorterBot;
  flatWorld(g); g.stacks = [];
  Object.assign(first, { show: 1, mode: 'out', state: 'going-to-work', path: [], repath: 1e9 });
  Object.assign(second, { x: 35, y: 8, show: 1, mode: 'out', state: 'going-to-work',
    path: [{ x: 34.8, y: 8 }, { x: 30, y: 8 }], planKey: 'existing-goal', repath: 0 });
  const path = second.path.slice();
  beginRouteTick(g);
  assert.equal(requestRouteTicket(g, first), true);
  stepWorker(g, second, 1 / 120, true, { x: 30, y: 8 }, 'existing-goal');
  assert.deepEqual(second.path, path, 'a queued replan keeps its still-valid route moving');
  assert.ok(!second.waiting, 'the bot does not pause while its current route remains valid');
  endRouteTick(g);
}

// Stuck recovery stays local instead of sending a bot to the opposite map corner.
{
  const g = newGame(22);
  flatWorld(g); g.stacks = [];
  Object.assign(g.fl, { x: 40, y: 28, speed: 0 });
  const bot = g.bot, start = { x: 12.125, y: 9.125 }, goal = { x: 40, y: 28 };
  Object.assign(bot, start, { show: 1, mode: 'out', state: 'going-to-work', path: [],
    goal, planKey: 'job', stuckTime: STUCK_SECS, a: -Math.PI * 0.75 });
  watchStuck(g, bot, 1 / 120, start, 0.1);
  assert.ok(bot.path.length && pathLength(bot, bot.path) <= 3 + 1e-8, 'escape is a short navigable route');
  const end = bot.path.at(-1);
  assert.ok(Math.hypot(end.x - goal.x, end.y - goal.y) > Math.hypot(start.x - goal.x, start.y - goal.y),
    'escape moves away from the blocked goal');
  for (let i = 0; i < 200 && bot.path.length; i++) followPath(g, bot, 0.05, 0.05);
  assert.ok(!bot.path.length && Math.hypot(bot.x - start.x, bot.y - start.y) <= 3 + 1e-8,
    'the bot follows the local escape without travelling to the corner');
}

// Doorway crossings favor the traveler's right-hand side in either direction.
{
  const g = newGame(1, 0);
  g.w = 12; g.h = 10;
  g.walls = [{ x: 6, y: 0, w: 0.25, h: 4 }, { x: 6, y: 6, w: 0.25, h: 4 }];
  g.doors = [{ x: 6, y: 4, w: 0.25, h: 2 }];
  g.stacks = []; g.areas = []; g.zones = [];
  Object.assign(g.fl, { x: 10, y: 9 });
  const route = (x0, x1) => {
    const bot = { x: x0, y: 5, show: 1, state: 'going-to-work', path: [] };
    return plan(buildGrid(g, 0.45, false, bot), bot, 80,
      (x, y, cost) => Math.hypot(x - x1, y - 5) * 10 + cost * 0.02,
      { x: x1, y: 5, radius: 0.2 });
  };
  const east = route(4, 8).find((p) => p.x > 6 && p.x < 6.25);
  const west = route(8, 4).find((p) => p.x > 6 && p.x < 6.25);
  assert.ok(east && east.y > 5, 'eastbound bots use the south/right half');
  assert.ok(west && west.y < 5, 'westbound bots use the north/right half');
  const eastLane = route(4, 8).filter((p) => p.x >= 6 && p.x <= 6.25);
  const westLane = route(8, 4).filter((p) => p.x >= 6 && p.x <= 6.25);
  assert.ok(eastLane.length && eastLane.every((p) => p.y > 5), 'the whole eastbound crossing stays right of the centerline');
  assert.ok(westLane.length && westLane.every((p) => p.y < 5), 'the whole westbound crossing stays right of the centerline');
  assert.ok(route(4, 10).filter((p) => p.x > 4.5 && p.x < 7.5).every((p) => p.y > 5),
    'approach and exit points also stay right');

  const horizontal = newGame(1, 0);
  horizontal.w = 10; horizontal.h = 12;
  horizontal.walls = [{ x: 0, y: 5, w: 4, h: 0.25 }, { x: 6, y: 5, w: 4, h: 0.25 }];
  horizontal.doors = [{ x: 4, y: 5, w: 2, h: 0.25 }];
  horizontal.stacks = []; horizontal.areas = []; horizontal.zones = [];
  Object.assign(horizontal.fl, { x: 9, y: 11 });
  const verticalRoute = (y0, y1) => {
    const bot = { x: 5, y: y0, show: 1, state: 'going-to-work', path: [] };
    return plan(buildGrid(horizontal, 0.45, false, bot), bot, 80,
      (x, y, cost) => Math.hypot(x - 5, y - y1) * 10 + cost * 0.02,
      { x: 5, y: y1, radius: 0.2 }).filter((p) => p.y >= 5 && p.y <= 5.25);
  };
  const north = verticalRoute(8, 2), south = verticalRoute(2, 8);
  assert.ok(north.length && north.every((p) => p.x > 5), 'northbound bots use the east/right half');
  assert.ok(south.length && south.every((p) => p.x < 5), 'southbound bots use the west/right half');

  g.doors[0].w = 0.02;
  const thin = route(4, 10);
  assert.ok(thin.some((p) => p.x > 5.5 && p.x < 6.5 && p.y > 5), 'thin doors still guide the crossing');
  g.walls.push({ x: 4.5, y: 5.2, w: 3, h: 0.8 });
  const blocked = route(4, 10);
  assert.ok(blocked.some((p) => p.x > 6 && p.x < 6.25 && p.y < 5), 'blocked right lane retains safe opposing-lane fallback');
}

// Two doorways between the same rooms carry opposing normal traffic; fleeing may use either direction and lane.
{
  const g = newGame(4, 0);
  Object.assign(g, {
    w: 20, h: 16,
    rooms: [{ x: 0, y: 0, w: 9, h: 16 }, { x: 10, y: 0, w: 10, h: 16 }],
    doors: [{ x: 9, y: 2, w: 1, h: 3.6 }, { x: 9, y: 10, w: 1, h: 3.6 }],
    walls: [{ x: 9, y: 0, w: 1, h: 2 }, { x: 9, y: 5.6, w: 1, h: 4.4 }, { x: 9, y: 13.6, w: 1, h: 2.4 }],
    stacks: [], zones: [], areas: [], bays: [], sorterPads: [],
  });
  Object.assign(g.fl, { x: 18, y: 15, speed: 0 });
  const directions = pairedDoorDirections(g.rooms, g.doors);
  assert.equal(directions.get(0), -1, 'the north doorway carries westbound traffic');
  assert.equal(directions.get(1), 1, 'the south/right-hand doorway carries eastbound traffic');
  const decals = floorDecals(g);
  const bounds = (pts) => {
    const xs = pts.map(([x]) => x), ys = pts.map(([, y]) => y);
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  };
  const overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  const isHazardStripe = (decal) => g.doors.some((door) => {
    const n = Math.floor(door.h / 0.3), actual = bounds(decal.pts);
    return [0, door.w - 0.3].some((xOffset) => Array.from({ length: n }, (_, i) => ({
      x: door.x + xOffset, y: door.y + i * 0.3, w: 0.3, h: 0.3,
    })).some((expected) => ['x', 'y', 'w', 'h'].every((key) => Math.abs(actual[key] - expected[key]) < 1e-9)));
  });
  const hasCenterlineSample = (list, door) => {
    const mid = door.h / 2 - 0.07, expected = [door.x - 1.8, door.x - 1.4, door.y + mid, door.y + mid + 0.14];
    return list.some(({ pts }) => {
      if (pts.length !== 4) return false;
      const xs = pts.map(([x]) => x), ys = pts.map(([, y]) => y);
      const actual = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      return actual.every((value, i) => Math.abs(value - expected[i]) < 1e-9);
    });
  };
  for (const [index, door] of g.doors.entries()) {
    const direction = directions.get(index), arrow = doorwayFlowArrow(door, direction);
    const opposing = doorwayFlowArrow(door, -direction);
    const center = { x: door.x + door.w / 2, y: door.y + door.h / 2 };
    const xs = arrow.map(([x]) => x), ys = arrow.map(([, y]) => y);
    const arrowBounds = bounds(arrow);
    const quiet = { x: arrowBounds.x - 0.1, y: arrowBounds.y - 0.1,
      w: arrowBounds.w + 0.2, h: arrowBounds.h + 0.2 };
    assert.ok(decals.some((decal) => JSON.stringify(decal.pts) === JSON.stringify(arrow)), 'the decal shows the assigned flow');
    assert.ok(!decals.some((decal) => JSON.stringify(decal.pts) === JSON.stringify(opposing)), 'the decal omits the opposing arrow');
    assert.ok(Math.abs((Math.min(...xs) + Math.max(...xs)) / 2 - center.x) < 1e-9
      && Math.abs((Math.min(...ys) + Math.max(...ys)) / 2 - center.y) < 1e-9, 'the arrow is centered in the opening');
    assert.ok(doorwayFrame(door).along({ x: arrow[3][0], y: arrow[3][1] }) * direction > 0, 'the arrowhead points with traffic');
    assert.ok(!decals.some((decal) => doorwayArrows(door, [direction]).some((points) =>
      JSON.stringify(points) === JSON.stringify(decal.pts))), 'paired doors omit approach arrows');
    assert.equal(hasCenterlineSample(decals, door), false, 'paired doors omit the centerline');
    assert.ok(!decals.some((decal) => isHazardStripe(decal) && overlaps(bounds(decal.pts), quiet)),
      'hazard stripes break around the arrow');
    const stripe = [[door.x, door.y + 0.6], [door.x + 0.3, door.y + 0.6],
      [door.x + 0.3, door.y + 0.9], [door.x, door.y + 0.9]];
    assert.ok(decals.some((decal) => JSON.stringify(decal.pts) === JSON.stringify(stripe)), 'hazard stripes remain at the threshold');
  }
  const singleDoor = { ...g, doors: [g.doors[0]] }, singleDecals = floorDecals(singleDoor);
  assert.ok(doorwayArrows(g.doors[0]).every((arrow) => singleDecals.some((decal) =>
    JSON.stringify(decal.pts) === JSON.stringify(arrow))), 'unpaired doors retain both approach arrows');
  assert.equal(hasCenterlineSample(singleDecals, g.doors[0]), true, 'unpaired doors retain the centerline');
  const singleArrowBounds = bounds(doorwayFlowArrow(g.doors[0], 1));
  const singleQuiet = { x: singleArrowBounds.x - 0.1, y: singleArrowBounds.y - 0.1,
    w: singleArrowBounds.w + 0.2, h: singleArrowBounds.h + 0.2 };
  assert.ok(singleDecals.some((decal) => isHazardStripe(decal) && overlaps(bounds(decal.pts), singleQuiet)),
    'unpaired doors keep hazard stripes through the arrow area');

  const crossings = (from, path) => {
    const out = [];
    for (const [index, door] of g.doors.entries()) {
      const frame = doorwayFrame(door);
      let a = from;
      for (const b of path) {
        const aa = frame.along(a), bb = frame.along(b);
        if ((aa < 0 && bb >= 0) || (aa > 0 && bb <= 0)) {
          const t = -aa / (bb - aa), across = frame.across(a) * (1 - t) + frame.across(b) * t;
          if (Math.abs(across) < frame.span / 2) out.push({ index, sign: Math.sign(bb - aa), across });
        }
        a = b;
      }
    }
    return out;
  };
  const normalRoute = (from, target) => {
    const bot = { ...from, show: 1, state: 'going-to-work', path: [] };
    const path = plan(buildGrid(g, 0.2, false, bot), bot, 80,
      (x, y, cost) => Math.hypot(x - target.x, y - target.y) * 10 + cost * 0.02,
      { ...target, radius: 0.2 });
    return crossings(from, path);
  };
  assert.deepEqual(normalRoute({ x: 4, y: 8 }, { x: 16, y: 8 }).map(({ index, sign }) => ({ index, sign })), [{ index: 1, sign: 1 }],
    'eastbound normal traffic uses only its assigned doorway');
  assert.deepEqual(normalRoute({ x: 16, y: 8 }, { x: 4, y: 8 }).map(({ index, sign }) => ({ index, sign })), [{ index: 0, sign: -1 }],
    'westbound normal traffic uses the other doorway');
  assert.deepEqual(normalRoute({ x: 4, y: 3.8 }, { x: 16, y: 3.8 }).map(({ index, sign }) => ({ index, sign })), [{ index: 1, sign: 1 }],
    'eastbound traffic detours to its doorway even when starting beside the wrong one');
  const withFlow = normalRoute({ x: 4, y: 11.8 }, { x: 16, y: 11.8 });
  assert.ok(withFlow.length === 1 && Math.abs(withFlow[0].across) < 0.3,
    'with the one-way flow the full door width is used, no keep-right lane');
  g.walls.push({ x: 9, y: 2, w: 1, h: 3.6 }); // north door blocked: westbound must go wrong-way through the south door
  const wrongWay = normalRoute({ x: 16, y: 11.8 }, { x: 4, y: 11.8 });
  assert.ok(wrongWay.some(({ index, sign, across }) => index === 1 && sign === -1 && across * sign > 0.3),
    'wrong-way one-way traversal still keeps right');
  g.walls.pop();

  const bot = Object.assign(g.bot, { x: 10.8, y: 11.8, show: 1, mode: 'out', state: 'loiter', path: [], repath: 0 });
  Object.assign(g.fl, { x: 12.3, y: 11.8, a: Math.PI, speed: 2 });
  stepHead(g, bot, 0.05, false);
  assert.equal(bot.state, 'flee');
  assert.equal(bot.fleeFromLoiter, true, 'the flee route remembers that the bot was loitering');
  assert.equal(bot.fleeFromRoom, 1, 'the flee route keeps its origin room while crossing');
  const saveGame = newGame(4, 0);
  Object.assign(saveGame.bot, bot);
  const saved = deserializeGame(JSON.parse(JSON.stringify(serializeGame(saveGame))));
  assert.equal(saved.bot.fleeFromRoom, 1, 'the refuge room survives a save');
  const guest = newGame(4, 0);
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(g))));
  assert.equal(guest.bot.fleeFromRoom, 1, 'the refuge room survives a party snapshot');
  Object.assign(g.fl, { x: 18, y: 11.8, speed: 0 });
  const fleePath = fleePlan(g, bot);
  const fleeCrossing = crossings({ x: bot.x, y: bot.y }, fleePath);
  assert.ok(fleeCrossing.some(({ index, sign }) => index === 1 && sign === -1),
    'a loitering bot flees into the adjacent room against the assigned one-way direction');
  assert.ok(fleeCrossing.some(({ index, across }) => index === 1 && Math.abs(across) < 0.3),
    'fleeing does not bias the doorway crossing to the right-hand lane');
}

// Routes anticipate the right lane before reaching the immediate doorway approach.
for (const vertical of [true, false]) for (const sign of [-1, 1]) for (const directed of [false, true]) {
  const g = newGame(1, 0);
  g.w = g.h = 16;
  g.walls = vertical
    ? [{ x: 8, y: 0, w: 0.25, h: 7 }, { x: 8, y: 9, w: 0.25, h: 7 }]
    : [{ x: 0, y: 8, w: 7, h: 0.25 }, { x: 9, y: 8, w: 7, h: 0.25 }];
  g.doors = [vertical ? { x: 8, y: 7, w: 0.25, h: 2 } : { x: 7, y: 8, w: 2, h: 0.25 }];
  g.stacks = []; g.zones = []; g.areas = [];
  Object.assign(g.fl, { x: 15, y: 15 });
  const frame = doorwayFrame(g.doors[0]), start = frame.at(-sign * 6, -sign * 2);
  const target = frame.at(sign * 6, 0), bot = { ...start, a: vertical ? 0 : Math.PI / 2,
    show: 1, state: 'going-to-work', path: [] };
  const grid = buildGrid(g, 0.45, false, bot);
  const score = (x, y, cost) => Math.hypot(x - target.x, y - target.y) * 10 + cost * 0.02;
  bot.path = plan(grid, bot, 80, score, directed ? { ...target, radius: 0.2 } : null);
  const early = bot.path.find((p) => Math.abs(frame.along(p) + sign * 2.75) < 0.2);
  assert.ok(early && frame.across(early) * sign > 0, 'route reaches its right lane well before the door');
  for (let i = 0; i < 1000 && bot.path.length && frame.along(bot) * sign < -2.4; i++) followPath(g, bot, 0.05, 0.05);
  assert.ok(frame.along(bot) * sign >= -2.4 && frame.across(bot) * sign > 0,
    'the bot follows the early right-hand approach');
}

// Multi-door routes and tape simplification retain their early right-hand waypoints.
{
  const g = newGame(1, 0);
  Object.assign(g, { w: 20, h: 16, stacks: [], zones: [], areas: [],
    walls: [6, 12].flatMap((x) => [{ x, y: 0, w: 0.25, h: 7 }, { x, y: 9, w: 0.25, h: 7 }]),
    doors: [6, 12].map((x) => ({ x, y: 7, w: 0.25, h: 2 })) });
  Object.assign(g.fl, { x: 19, y: 15 });
  const bot = { x: 1.125, y: 6, show: 1, state: 'going-to-work', path: [] }, goal = { x: 18, y: 8 };
  const grid = buildGrid(g, 0.45, false, bot);
  const route = plan(grid, bot, 80, (x, y, cost) => Math.hypot(x - goal.x, y - goal.y) * 10 + cost * 0.02,
    { ...goal, radius: 0.2 });
  const simplified = simplifyTapePath(grid, bot, route, goal);
  for (const door of g.doors) {
    const frame = doorwayFrame(door);
    for (const path of [route, simplified]) {
      assert.ok(path.some((p) => Math.abs(frame.along(p) + 2.5) < 0.3 && frame.across(p) > 0),
        'each door keeps an early right-lane approach');
      assert.ok(path.some((p) => Math.abs(frame.along(p)) < 0.3 && frame.across(p) > 0),
        'each door keeps its right-hand crossing');
    }
  }
}

// A lane preference cannot make a reachable route exceed its distance budget.
{
  const g = newGame(1, 0);
  Object.assign(g, { w: 16, h: 16, stacks: [], zones: [], areas: [],
    walls: [{ x: 8, y: 0, w: 0.25, h: 7 }, { x: 8, y: 9, w: 0.25, h: 7 }],
    doors: [{ x: 8, y: 7, w: 0.25, h: 2 }] });
  Object.assign(g.fl, { x: 15, y: 15 });
  const bot = { x: 2.125, y: 6.125, show: 1, state: 'going-to-work', path: [] }, target = { x: 14.125, y: 8.125 };
  const grid = buildGrid(g, 0.45, false, bot);
  const score = (x, y, cost) => Math.hypot(x - target.x, y - target.y) * 10 + cost * 0.02;
  const goal = { ...target, radius: 0.1 }, shortest = plan({ ...grid, doors: [] }, bot, 80, score, goal);
  const limit = pathLength(bot, shortest), route = plan(grid, bot, limit, score, goal);
  assert.deepEqual(route.at(-1), shortest.at(-1), 'the original reachable endpoint is preserved');
  assert.ok(pathLength(bot, route) <= limit + 1e-8, 'lane preference respects the distance limit');
  const preferred = plan(grid, bot, 80, score, goal);
  assert.ok(pathLength(bot, preferred) <= limit + 2 + 1e-8, 'lane detours remain bounded');
}

// A cleaner retries its original job after escaping rather than parking at the escape endpoint.
{
  const g = newGame(22);
  flatWorld(g); g.stacks = []; g.repair = null;
  g.inspector = g.coneBot = g.tapeBot = g.fixBot = g.sorterBot = null;
  Object.assign(g.fl, { x: 41, y: 29, speed: 0 });
  const bot = g.bot, start = { x: 12.125, y: 9.125 }, goal = { x: 35, y: 24 };
  g.skidMarks = [{ id: 'target', ...goal, a: 0, left: 1 }];
  Object.assign(bot, start, { show: 1, mode: 'out', state: 'going-to-work', path: [],
    task: { type: 'skid', key: 'target', id: 'target', goal: { ...goal, r: 0.35 }, covered: false },
    goal, planKey: 'target', stuckTime: STUCK_SECS, a: -Math.PI * 0.75 });
  watchStuck(g, bot, 1 / 120, start, 0.1);
  for (let i = 0; i < 600 && (!bot.path.length || Math.hypot(bot.path.at(-1).x - goal.x, bot.path.at(-1).y - goal.y) > 1); i++) {
    update(g, NONE, 1 / 120);
  }
  assert.ok(bot.path.length && Math.hypot(bot.path.at(-1).x - goal.x, bot.path.at(-1).y - goal.y) < 1,
    'the original job is replanned after the short escape');
}

assert.ok(newGame(1, 0).hatch && newGame(1, 0).bot && newGame(1, 0).inspector, 'levels without barrels also have a cleaning bot');
assert.deepEqual(newGame(4, 0).hatch, newGame(4, 0).hatch, 'the hatch is deterministic');

// Additional cleaners use independent 400/200 hysteresis bands for all outstanding jobs.
{
  const g = botGame();
  const setJobs = (n) => {
    g.oil = Array.from({ length: Math.min(n, 2) }, (_, i) => ({ id: `oil${i}`, x: 5, y: 5, r: 0.1, drops: 1 }));
    g.skidMarks = Array.from({ length: Math.max(0, n - 2) }, (_, i) => ({ id: `skid${i}`, x: 6, y: 6, a: 0, left: 1 }));
    scaleCleaners(g);
    return g.extraCleaners.map((b) => b.enabled);
  };
  assert.deepEqual(setJobs(400), []);
  assert.deepEqual(setJobs(401), [true]);
  assert.deepEqual(setJobs(800), [true]);
  assert.deepEqual(setJobs(801), [true, true]);
  assert.deepEqual(setJobs(1201), [true, true, true]);
  assert.deepEqual(setJobs(1000), [true, true, true]);
  assert.deepEqual(setJobs(999), [true, true, false]);
  assert.deepEqual(setJobs(600), [true, true, false]);
  assert.deepEqual(setJobs(599), [true, false, false]);
  assert.deepEqual(setJobs(200), [true, false, false]);
  assert.deepEqual(setJobs(199), [false, false, false]);
  assert.deepEqual(setJobs(801), [true, true, false], 'hidden cleaners are reused when demand returns');
}

// Bot serial numbers are per type, starting at the level number: the
// replacement cleaner on level 136 is Cleaner 137 however the old one
// died, extra cleaners consume numbers and keep theirs when they return.
{
  const g = newGame(136, 0, true);
  for (const key of ['bot', 'inspector', 'coneBot', 'tapeBot', 'fixBot', 'sorterBot'])
    assert.equal(g[key].serialNo, 136, `${key} starts at the level number`);
  explodeBot(g, g.bot);
  assert.equal(g.bot.serialNo, 137, 'run-over replacement takes the next number');
  // Route failure counts the same as a run-over.
  for (let i = 0; i < MAX_ROUTE_FAILURES; i++) routeResult(g, g.bot, false);
  assert.equal(stepRecovery(g, g.bot, 1 / 60), true);
  assert.equal(g.bot.serialNo, 138, 'route-failure replacement takes the next number');
  // An extra cleaner consumes the next number, keeps it when it leaves
  // and returns, and its replacement continues the sequence.
  g.skidMarks = Array.from({ length: 401 }, (_, i) => ({ id: `m${i}`, x: 1, y: 1, a: 0, left: 1 }));
  scaleCleaners(g);
  assert.equal(g.extraCleaners[0].serialNo, 139, 'extra cleaner consumes a number');
  g.skidMarks = [];
  scaleCleaners(g);
  assert.equal(g.extraCleaners[0].enabled, false);
  g.skidMarks = Array.from({ length: 401 }, (_, i) => ({ id: `m${i}`, x: 1, y: 1, a: 0, left: 1 }));
  scaleCleaners(g);
  assert.equal(g.extraCleaners[0].serialNo, 139, 'returning extra cleaner keeps its number');
  explodeBot(g, g.extraCleaners[0]);
  assert.equal(g.extraCleaners[0].serialNo, 140, 'extra replacement continues the sequence');
  assert.equal(g.inspector.serialNo, 136, 'other types keep their own counter');
  // Counter and serials survive a save round-trip; old saves without
  // them fall back to base + generation, extras taking the next free.
  const restored = deserializeGame(JSON.parse(JSON.stringify(serializeGame(g))));
  assert.equal(restored.bot.serialNo, 138);
  assert.equal(restored.botSerialNext.cleaner, 141);
  explodeBot(restored, restored.bot);
  assert.equal(restored.bot.serialNo, 141, 'no number reuse after loading');
  const old = JSON.parse(JSON.stringify(serializeGame(g)));
  delete old.state.botSerialNext;
  for (const key of ['bot', 'inspector', 'coneBot', 'tapeBot', 'fixBot', 'sorterBot']) delete old.state[key].serialNo;
  for (const bot of old.state.extraCleaners) delete bot.serialNo;
  old.state.bot.generation = 2;
  const legacy = deserializeGame(old);
  assert.equal(legacy.bot.serialNo, 138, 'old save: base + generation');
  assert.equal(legacy.inspector.serialNo, 136);
  assert.ok(legacy.extraCleaners[0].serialNo > legacy.bot.serialNo, 'old save extra takes a free number');
  assert.equal(newGame(1, 0).bot.serialNo, 1, 'tutorial serials start at 1');
}

// Once solved, extras arrive per 40 dirt and leave per 20 cleaned, FIFO.
{
  const g = botGame();
  const setJobs = (n) => {
    g.oil = []; g.skidMarks = Array.from({ length: n }, (_, i) => ({ id: `s${i}`, x: 6, y: 6, a: 0, left: 1 }));
    scaleCleaners(g, true);
    return g.extraCleaners.map((b) => b.enabled);
  };
  assert.deepEqual(setJobs(39), []);
  assert.deepEqual(setJobs(40), [true]);
  assert.deepEqual(setJobs(100), [true, true]);
  assert.deepEqual(setJobs(60), [true, true]);
  assert.deepEqual(setJobs(59), [false, true], 'first spawned leaves first');
  assert.deepEqual(setJobs(20), [false, true]);
  assert.deepEqual(setJobs(19), [false, false]);
  // A busy cleaner finishes its current job before going home, one at a time.
  setJobs(100);
  g.extraCleaners[0].task = { type: 'skid', id: 'busy', goal: { x: 6, y: 6 } };
  g.extraCleaners[1].task = { type: 'skid', id: 'busy2', goal: { x: 6, y: 6 } };
  setJobs(0);
  assert.equal(g.extraCleaners[0].retiring, true, 'first busy cleaner retires after its job');
  assert.equal(g.extraCleaners[1].retiring, undefined, 'only one leaves at a time');
  // Re-solving before it finishes cancels the retirement.
  setJobs(100);
  assert.equal(g.extraCleaners[0].retiring, false, 're-solving cancels a pending retirement');
  setJobs(0);
  assert.equal(g.extraCleaners[0].retiring, true);
  g.extraCleaners[0].task = null;
  stepBot(g, 1 / 120, OIL_DROP_AREA, g.extraCleaners[0]);
  assert.equal(g.extraCleaners[0].enabled, false, 'retired cleaner heads home once idle');
}

// Merged spills count their remaining drops, including legacy spills without an explicit drop count.
{
  const g = botGame();
  g.oil = [{ id: 'merged', x: 5, y: 5, r: Math.sqrt(399 * OIL_DROP_AREA), drops: 399 },
    { id: 'legacy', x: 8, y: 5, r: Math.sqrt(2 * OIL_DROP_AREA) }];
  scaleCleaners(g);
  assert.deepEqual(g.extraCleaners.map((b) => b.enabled), [true]);
  g.oil[0].drops = 197.5;
  scaleCleaners(g);
  assert.equal(g.extraCleaners[0].enabled, true, 'partially cleaned drops still count');
  g.oil[0].drops = 196;
  scaleCleaners(g);
  assert.equal(g.extraCleaners[0].enabled, false, 'cleaners return below the lower threshold');
}

// Fast forklift impacts destroy every exposed bot, while slow contacts and arrivals remain safe.
for (const kind of ['bot', 'inspector', 'coneBot', 'tapeBot', 'fixBot', 'sorterBot', 'extraCleaners']) {
  for (const hard of [false, true]) {
    const g = botGame();
    flatWorld(g); g.stacks = []; g.oil = []; g.skidMarks = [];
    if (kind === 'extraCleaners') {
      g.skidMarks = Array.from({ length: 401 }, (_, i) => ({ id: `m${i}`, x: 1, y: 1, a: 0, left: 1 }));
      scaleCleaners(g);
    }
    const bot = kind === 'extraCleaners' ? g.extraCleaners[0] : g[kind];
    g.hard = hard;
    Object.assign(bot, { x: 9.1, y: 8, show: 1, mode: 'out', state: 'loiter', path: [] });
    Object.assign(g.fl, { x: 8.5, y: 8, a: 0, speed: 3 });
    update(g, { up: true }, 1 / 120);
    assert.equal(bot.generation, 1, `${kind} explodes on impact in ${hard ? 'hard' : 'easy'} mode`);
    assert.ok(bot.burst && g.oil.some((o) => o.id.startsWith(`bot:${kind === 'extraCleaners' ? 'extraCleaners.0' : kind}:`)), `${kind} leaves oil`);
  }
}

{
  const g = botGame(), bot = g.bot;
  Object.assign(bot, { x: 10, y: 8, show: 1, mode: 'out' });
  Object.assign(g.fl, { x: 8.5, y: 8, a: 0, speed: 2.3 });
  stepBotImpacts(g);
  assert.equal(bot.generation || 0, 0, 'head-on contact at the 2.3 threshold is not destructive');
  g.fl.speed = 3;
  bot.show = 0.5;
  stepBotImpacts(g);
  bot.show = 1; bot.floorTile = { x: 10, y: 8, t: 1 };
  stepBotImpacts(g);
  assert.equal(bot.generation || 0, 0, 'hatch and floor arrivals are protected');
  delete bot.floorTile;
  Object.assign(g.fl, { x: 8.6, y: 8 });
  Object.assign(g.truck, { H: 3, hy: 3, hf: 3 });
  stepBotImpacts(g);
  assert.equal(bot.generation || 0, 0, 'raised forks pass above the bot');
  const other = g.trucks[addTruck(g, 'other')];
  Object.assign(other.fl, { x: 11.5, y: 8, a: 0, speed: -2.5 });
  stepBotImpacts(g);
  assert.equal(bot.generation, 1, 'another forklift can run the bot over in reverse');
}

// Impact lethality is truck point velocity along the footprint contact
// normal, not absolute drive speed: sideswipes and dry tail sweeps
// survive (rotation discounted), oil drift kills.
{
  const scenario = (botAt, fl, truck = {}) => {
    const g = botGame(), bot = g.bot;
    Object.assign(bot, { ...botAt, show: 1, mode: 'out' });
    Object.assign(g.fl, { x: 10, y: 8, a: 0, speed: 0, steer: 0, sx: 0, sy: 0, spin: 0, ...fl });
    Object.assign(g.truck, truck);
    const normal = truckImpactNormalSpeed(g, g.truck, bot);
    stepBotImpacts(g);
    return { normal, exploded: (bot.generation || 0) > 0 };
  };
  // Tangential sideswipe at full speed: zero normal velocity.
  let r = scenario({ x: 9.5, y: 8.8 }, { speed: 4 });
  assert.ok(Math.abs(r.normal) < 1e-9 && !r.exploded, 'full-speed sideswipe survives');
  // Fleeing into the side of a moving truck: bot motion never counts.
  r = scenario({ x: 9.5, y: 8.8 }, { speed: 3 });
  assert.ok(!r.exploded, 'bot fleeing into the side survives');
  // Head-on at and just over the 2.3 threshold; reverse needs a committed
  // run (its 2.5 maximum explodes, 2.3 does not).
  r = scenario({ x: 10.6, y: 8 }, { speed: 2.3 });
  assert.ok(Math.abs(r.normal - 2.3) < 1e-9 && !r.exploded, 'head-on at 2.3 survives');
  r = scenario({ x: 10.6, y: 8 }, { speed: 2.31 });
  assert.ok(r.normal > 2.3 && r.exploded, 'head-on over 2.3 explodes');
  r = scenario({ x: 7.9, y: 8 }, { speed: -2.5 });
  assert.ok(Math.abs(r.normal - 2.5) < 1e-9 && r.exploded, 'reversing at maximum into a bot explodes');
  r = scenario({ x: 7.9, y: 8 }, { speed: -2.3 });
  assert.ok(!r.exploded, 'reversing at the threshold survives');
  // Oil drift: skid counts in full, so a full-steer drift sideways into
  // the bot explodes with no drive speed at all; a gentler drift survives.
  r = scenario({ x: 9.5, y: 8.8 }, { sy: 2.9 });
  assert.ok(Math.abs(r.normal - 2.9) < 1e-9 && r.exploded, 'oil skid into a bot explodes');
  r = scenario({ x: 9.5, y: 8.8 }, { speed: 3, sy: 1.9 });
  assert.ok(!r.exploded, 'sideways drift under the threshold survives despite drive speed');
  // Rotation is discounted: a dry full-lock tail sweep brushes at every
  // drive speed, while oil skid plus spin at the tail still strikes.
  for (const v of [1, 2, 3, 4]) {
    r = scenario({ x: 8.3, y: 7.2 }, { speed: v, steer: maxSteerFor(v) });
    assert.ok(r.normal < 2.3 && !r.exploded, `dry full-lock tail sweep at ${v} survives`);
  }
  r = scenario({ x: 8.3, y: 7.2 }, { speed: 1, spin: 1.6 });
  assert.ok(!r.exploded, 'discounted spin alone at the tail survives');
  r = scenario({ x: 8.3, y: 7.2 }, { speed: 2, sy: -1.5, spin: 1.6 });
  assert.ok(r.normal > 2.3 && r.exploded, 'oil skid plus spin tail sweep explodes');
  // Forks and carried load use their own footprint normals.
  r = scenario({ x: 11.8, y: 8.3 }, { speed: 4 });
  assert.ok(r.exploded, 'driving a tine into a bot explodes');
  r = scenario({ x: 11, y: 8.75 }, { speed: 4 }, { carried: [0], carriedPen: [{}], carriedOffs: [{ x: 0, y: 0 }], carriedRots: [0], H: 0, hy: 0, hf: 0 });
  assert.ok(Math.abs(r.normal) < 1e-9 && !r.exploded, 'sideswiping the carried load survives');
  r = scenario({ x: 11.7, y: 8 }, { speed: 2.5 }, { carried: [0], carriedPen: [{}], carriedOffs: [{ x: 0, y: 0 }], carriedRots: [0], H: 0, hy: 0, hf: 0 });
  assert.ok(r.exploded, 'driving the carried load into a bot explodes');
}

// Extra cleaners choose separate work and return through the normal hatch when demand falls.
{
  const g = newGame(1, 0);
  flatWorld(g); g.stacks = []; g.inspector = null; g.coneBot = null; g.tapeBot = null; g.fixBot = null; g.sorterBot = null; g.repair = null;
  g.hatch = { x: 4, y: 0, nx: 0, ny: 1, a: Math.PI / 2 };
  Object.assign(g.fl, { x: g.w - 2, y: g.h - 2, speed: 0 });
  g.skidMarks = Array.from({ length: 401 }, (_, i) => ({ id: `m${i}`, x: 7 + i % 2 * 3, y: 5, a: 0, left: 1 }));
  update(g, NONE, 1 / 120);
  assert.equal(g.extraCleaners.length, 1, 'normal simulation creates an extra cleaner');
  const extra = g.extraCleaners[0];
  assert.ok(g.bot.task && extra.task, 'both cleaners select work');
  assert.notEqual(g.bot.task?.id, extra.task?.id, 'cleaners do not choose the same target');
  let emerged = false;
  for (let i = 0; i < 120 * 20 && !emerged; i++) {
    update(g, NONE, 1 / 120);
    emerged = extra.show === 1;
  }
  assert.ok(emerged, 'extra cleaner emerges through the hatch');
  g.skidMarks = [];
  let returned = false;
  for (let i = 0; i < 120 * 40 && !returned; i++) {
    update(g, NONE, 1 / 120);
    returned = extra.mode === 'hidden' && extra.show === 0;
  }
  assert.ok(returned, 'extra cleaner returns through the hatch');
  assert.ok(g.bot, 'original cleaner remains available');
  Object.assign(g.bot, { show: 0, mode: 'hidden' });
  Object.assign(extra, laneAt(g.hatch, 0.5), { show: 0.5, mode: 'out', leaving: true, enabled: true, path: [] });
  g.skidMarks = [{ id: 'renewed', x: 8, y: 5, a: 0, left: 1 }];
  let closed = false, reopened = false;
  for (let i = 0; i < 120 * 20 && !reopened; i++) {
    g.clock += 1 / 120;
    stepBot(g, 1 / 120, 1.15 ** 2 / 50, extra);
    closed ||= extra.mode === 'hidden';
    reopened = closed && extra.show === 1;
  }
  assert.ok(reopened, 'renewed demand finishes the return slide before the cleaner re-emerges');
}

// Additional cleaners clean normally and keep their identity through replacement.
{
  const g = newGame(1, 0, true);
  flatWorld(g); g.stacks = []; g.inspector = null; g.coneBot = null; g.tapeBot = null; g.fixBot = null; g.sorterBot = null; g.repair = null;
  Object.assign(g.fl, { x: g.w - 2, y: g.h - 2, speed: 0 });
  g.skidMarks = Array.from({ length: 401 }, (_, i) => ({ id: `m${i}`, x: 5, y: 5, a: 0, left: 1 }));
  scaleCleaners(g);
  const extra = g.extraCleaners[0], key = botKey(g, extra);
  assert.equal(botByKey(g, key), extra);
  assert.ok(outranks(g, g.bot, extra), 'cleaners have stable distinct priorities');
  g.skidMarks = [{ id: 'target', x: 5.1, y: 5, a: 0, left: 1 }];
  Object.assign(extra, { x: 5, y: 5, a: 0, show: 1, mode: 'out', state: 'working', debugSpawn: false });
  for (let i = 0; i < 120 && g.skidMarks.length; i++) {
    g.clock += 1 / 120;
    stepBot(g, 1 / 120, 1.15 ** 2 / 50, extra);
  }
  assert.equal(g.skidMarks.length, 0, 'extra cleaner removes marks');
  explodeBot(g, extra);
  assert.equal(extra.enabled, true);
  assert.equal(extra.replacement, true);
  assert.equal(botByKey(g, key), extra, 'replacement retains its identity');
}

// Choose the nearest clear point, including positions between the old fixed wall samples.
{
  const g = {
    w: 20, h: 20, parking: { x: 10, y: 1 }, start: { x: 10, y: 2 },
    stacks: [], zones: [{ x: 18, y: 18 }], walls: [{}, {}, {}, {}],
  };
  const h = makeHatch(g), offset = Math.sqrt(2.5 ** 2 - 1.5 ** 2);
  assert.equal(h.y, 0);
  assert.ok(Math.abs(Math.abs(h.x - g.parking.x) - offset) < 1e-9, 'closest point clears the parked forklift');

  g.walls.push({ x: h.x - 0.1, y: 0, w: 0.2, h: 1 });
  const other = makeHatch(g);
  assert.equal(other.y, 0);
  assert.ok(Math.abs(Math.abs(other.x - g.parking.x) - offset) < 1e-9 && other.x !== h.x, 'a wall obstruction selects the other equally close point');

  g.walls.pop();
  g.repair = { x: 10, y: 1 };
  const awayFromRepair = makeHatch(g);
  const p = { x: awayFromRepair.x + awayFromRepair.nx * 0.5, y: awayFromRepair.y + awayFromRepair.ny * 0.5 };
  assert.ok(Math.hypot(p.x - g.repair.x, p.y - g.repair.y) >= 2.5, 'hatch exit stays clear of the repair pad');
}

// Generated levels choose no farther than any clear sampled point on the perimeter.
{
  for (const n of [1, 4, 12, 25]) for (const seed of [0, 7, 42]) {
    const g = newGame(n, seed), h = g.hatch;
    const distance = Math.hypot(h.x - g.parking.x, h.y - g.parking.y);
    for (const [length, at] of [
      [g.w, (t) => ({ x: t, y: 0, nx: 0, ny: 1 })],
      [g.w, (t) => ({ x: t, y: g.h, nx: 0, ny: -1 })],
      [g.h, (t) => ({ x: 0, y: t, nx: 1, ny: 0 })],
      [g.h, (t) => ({ x: g.w, y: t, nx: -1, ny: 0 })],
    ]) for (let t = 0.45; t <= length - 0.45; t += 0.1) {
      const q = at(t), p = { x: q.x + q.nx * 0.5, y: q.y + q.ny * 0.5 };
      if (Math.hypot(p.x - g.start.x, p.y - g.start.y) < 2.5 ||
          g.stacks.some((s) => Math.hypot(p.x - s.x, p.y - s.y) < 1.5) ||
          g.zones.some((z) => Math.hypot(p.x - z.x, p.y - z.y) < 1.2) ||
          g.repair && Math.hypot(p.x - g.repair.x, p.y - g.repair.y) < 2.5 ||
          g.walls.slice(4).some((w) => rectDist(p.x, p.y, w) < 1)) continue;
      assert.ok(distance <= Math.hypot(q.x - g.parking.x, q.y - g.parking.y) + 1e-8, `level ${n}, seed ${seed}: nearest clear hatch`);
    }
    if (g.repair) {
      const p = { x: h.x + h.nx * 0.5, y: h.y + h.ny * 0.5 };
      assert.ok(Math.hypot(p.x - g.repair.x, p.y - g.repair.y) >= 2.5, `level ${n}, seed ${seed}: hatch avoids repair pad`);
    }
  }
}

// Wheel smoke leaves fresh marks, which the cleaner removes without touching permanent decals.
{
  const g = newGame(1, 0);
  flatWorld(g); g.stacks = []; g.inspector = null; g.coneBot = null; g.tapeBot = null; g.repair = null;
  const oldDecals = structuredClone(floorDecals(g));
  Object.assign(g.fl, { x: 2.5, y: g.h / 2, a: Math.PI, speed: 0 });
  let slipped = false;
  for (let i = 0; i < 360; i++) { update(g, { up: true }, 1 / 120); slipped ||= g.slip > 0.05; }
  assert.ok(slipped && g.skidMarks.length, 'wheel slip produces fresh marks even without barrels');
  const marks = g.skidMarks.map((m) => ({ ...m }));
  assert.ok(marks.every((m) => m.left === 1), 'new marks begin uncleaned');
  Object.assign(g.fl, { x: g.w - 2, y: 1, speed: 0 });
  g.slip = 0;
  let seen = false, fading = false;
  for (let i = 0; g.skidMarks.length && i < 120 * 120; i++) {
    update(g, NONE, 1 / 120);
    seen ||= g.bot.show > 0;
    fading ||= g.skidMarks.some((m) => m.left < 1);
  }
  assert.ok(seen && fading && !g.skidMarks.length, 'cleaner emerges and scrubs the marks away');
  assert.deepEqual(floorDecals(g), oldDecals, 'old factory decals are unchanged');
}

// The bot stays hidden while there is no oil.
{
  const g = botGame();
  run(g, NONE, 2);
  assert.equal(g.bot.show, 0);
  assert.equal(g.skidMarks.length, 0, 'stationary wheels leave no marks');
}

// Job selection uses the navigable route rather than straight-line distance.
{
  const g = botGame(); flatWorld(g);
  g.walls.push({ x: 6, y: 0, w: 0.5, h: 9, poly: null });
  const bot = { x: 2, y: 8, show: 1 };
  const grid = buildGrid(g, 0.45, false, bot);
  const across = routeDistance(grid, bot, { x: 10, y: 8 });
  const direct = routeDistance(grid, bot, { x: 4, y: 8 });
  assert.ok(across > direct, 'a wall makes the farther route lose despite its job position');
}

// A shared search gives the same distances as independent searches, including unreachable targets.
{
  const nx = 12, ny = 12, blocked = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++) blocked[j * nx + 6] = 1;
  const grid = { nx, ny, blocked, fixed: blocked.slice() };
  const points = [{ x: 0.625, y: 1.125 }, { x: 0.625, y: 1.125 }, { x: 2.625, y: 1.125 }, { x: 10, y: 10 }];
  for (const bot of [{ x: 0.375, y: 1.125 }, { x: 1.625, y: 1.125 }]) {
    for (const [radius, maxCost] of [[0, 80], [0.5, 80], [0.5, 0.5]]) {
      assert.deepEqual(routeDistances(grid, bot, points, radius, maxCost),
        points.map((point) => routeDistance(grid, bot, point, radius, maxCost)));
    }
  }
  assert.deepEqual(routeDistances(grid, { x: 0, y: 0 }, []), []);
  assert.equal(routeDistances(grid, { x: 0.375, y: 1.125 }, points, 0)[2], Infinity);
}

// Branch-and-bound cap: onFound stops the walk once costs pass the best
// found, leaving farther points Infinity, but the argmin is unchanged.
{
  const nx = 40, ny = 12, blocked = new Uint8Array(nx * ny);
  const grid = { nx, ny, blocked, fixed: blocked.slice() };
  const bot = { x: 0.375, y: 1.125 };
  const points = [{ x: 2.625, y: 1.125 }, { x: 9.625, y: 1.125 }, { x: 5.625, y: 1.125 }];
  const full = routeDistances(grid, bot, points, 0, 80);
  let best = Infinity;
  const capped = routeDistances(grid, bot, points, 0, 80, null, (index, cost) => {
    best = Math.min(best, cost);
    return best;
  });
  assert.equal(capped[0], full[0], 'nearest point found exactly');
  assert.equal(capped[1], Infinity, 'farther point pruned by the cap');
  assert.equal(Math.min(...capped), Math.min(...full), 'argmin distance unchanged');
}

// reachableCells with stopIds stops once every listed cell is seen, and
// still reports unreachable listed cells as unseen after a full walk.
{
  const nx = 12, ny = 12, blocked = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++) blocked[j * nx + 6] = 1;
  const grid = { nx, ny, blocked, fixed: blocked.slice() };
  const bot = { x: 0.375, y: 1.125 };
  const near = 4 * nx + 2, far = 4 * nx + 10;
  const partial = reachableCells(grid, bot, [near]);
  assert.equal(partial[near], 1, 'listed reachable cell seen');
  assert.equal(partial[far], 0, 'walk stopped before the far side');
  assert.equal(partial[4 * nx + 5], 0, 'walk stopped early on the near side too');
  const full = reachableCells(grid, bot, [near, far]);
  assert.equal(full[near], 1);
  assert.equal(full[far], 0, 'unreachable listed cell stays unseen');
}

// The cost-field fallback routes to the exact point at BFS-sweep cost,
// keeps the wrong-way paired-door preference plan() charges, and returns
// [] when the point is sealed or beyond the cost cap (level 144: the
// score-Dijkstra fallback it replaces explored all 16599 reachable cells).
{
  const nx = 80, ny = 40, blocked = new Uint8Array(nx * ny);
  for (let j = 19; j <= 20; j++) for (let i = 0; i < nx; i++) {
    if ((i >= 10 && i <= 13) || (i >= 60 && i <= 63)) continue;
    blocked[j * nx + i] = 1;
  }
  // West door flows south, east door flows north.
  const grid = { nx, ny, blocked, fixed: blocked.slice(),
    doors: [{ x: 2.5, y: 4.75, w: 1, h: 0.5 }, { x: 15, y: 4.75, w: 1, h: 0.5 }],
    doorDirections: new Map([[0, 1], [1, -1]]) };
  const south = { x: 2.875, y: 7.875 }, north = { x: 2.875, y: 2.125 };
  const withFlow = costFieldPath(grid, north, south, 80);
  assert.deepEqual(withFlow.at(-1), south, 'field route ends on the exact point');
  assert.ok(pathLength(north, withFlow) < 6, 'southbound takes the west door with the flow');
  const againstFlow = costFieldPath(grid, south, north, 80);
  assert.deepEqual(againstFlow.at(-1), north);
  assert.ok(Math.max(...againstFlow.map((p) => p.x)) > 14,
    'northbound detours to the east door instead of crossing the west door wrong-way');
  assert.deepEqual(costFieldPath(grid, south, north, 5), [], 'over the cost cap returns no route');
  for (let j = 19; j <= 20; j++) for (let i = 0; i < nx; i++) blocked[j * nx + i] = 1;
  assert.deepEqual(costFieldPath(grid, south, north, 80), [], 'sealed point returns no route');
}

// Goal-directed home routes stop early, take shortest detours, and retain unreachable fallbacks.
{
  const nx = 176, ny = 124, blocked = new Uint8Array(nx * ny);
  const grid = { nx, ny, blocked, fixed: blocked.slice() };
  const from = { x: 2.125, y: 3.125 }, goal = { x: 8.125, y: 3.125, radius: 0.2 };
  const score = (x, y, cost) => Math.hypot(x - goal.x, y - goal.y) * 10 + cost * 0.02;
  let visits = 0;
  const path = plan(grid, from, 80, (...args) => { visits++; return score(...args); }, goal);
  assert.ok(Math.hypot(path.at(-1).x - goal.x, path.at(-1).y - goal.y) < goal.radius);
  assert.ok(visits < nx * ny / 10, 'a nearby home route does not scan the warehouse');
  for (let j = 0; j < 20; j++) blocked[j * nx + 20] = 1;
  const detour = plan(grid, from, 80, score, goal);
  assert.ok(Math.abs(pathLength(from, detour) - routeDistance(grid, from, goal, goal.radius)) < 1e-8, 'detour is shortest and never cuts blocked corners');
  for (let j = 20; j < ny; j++) blocked[j * nx + 20] = 1;
  assert.deepEqual(plan(grid, from, 80, score, goal).at(-1), plan(grid, from, 80, score).at(-1), 'unreachable home retains the closest scored fallback');
}

// Skid selection still prefers a navigable route over a closer mark across a wall.
{
  const g = botGame(); flatWorld(g); g.stacks = [];
  g.walls.push({ x: 6, y: 0, w: 0.5, h: 9, poly: null });
  Object.assign(g.fl, { x: 12, y: 1, speed: 0 });
  Object.assign(g.bot, { x: 5, y: 8, show: 1, mode: 'out', state: 'going-to-work' });
  g.skidMarks = [
    { id: 'across', x: 8, y: 8, a: 0, left: 1 },
    { id: 'direct', x: 1, y: 8, a: 0, left: 1 },
  ];
  stepBot(g, 1 / 120, 1.15 ** 2 / 50);
  assert.ok(g.bot.debugTask.startsWith('skid direct '));
}

// Spawned cones must not pin any bot against a tape corner.
{
  const g = botGame(); flatWorld(g); g.stacks = [];
  g.cones = [{ id: 'blocking-cone', goalId: 'other', x: 4, y: 6, a: 0, tipped: false, squished: false, misplaced: true }];
  const tape = g.tapeBot;
  Object.assign(tape, { x: 4, y: 6.5, show: 1, mode: 'out', state: 'working', path: [] });
  assert.ok(moveBot(g, tape, 4, 6.02), 'the tape bot can continue through a cone blocking its tape corner');

  const cone = g.coneBot;
  Object.assign(cone, { x: 4, y: 6.5, show: 1, mode: 'out', state: 'working', path: [] });
  g.cones = [{ id: 'blocking-cone', goalId: 'other', x: 4.2, y: 6.5, a: 0, tipped: false, squished: false, misplaced: true }];
  assert.ok(moveBot(g, cone, 4.2, 6.5), 'no bot avoids or fears toppling a cone');
}

// Stuck bots escape from their route, then temporarily skip a repeatedly unreachable job.
{
  const g = botGame(); flatWorld(g); g.stacks = [];
  const bot = g.bot;
  Object.assign(bot, { mode: 'out', show: 1, x: 5, y: 5, a: 0, state: 'going-to-work', path: [], planKey: 'test:job', goal: { x: 5, y: 8 }, stuckCount: 2, stuckTime: STUCK_SECS, recoveryUntil: 0 });
  bot.task = { key: 'test:job', goal: { x: 5, y: 8 } };
  bot.path = [{ x: 5, y: 5 }];
  watchStuck(g, bot, 1 / 120, { x: bot.x, y: bot.y }, 0.1);
  assert.equal(bot.stuckCount, 0, 'the third stuck episode abandons the repeated job');
  assert.equal(bot.skip['test:job'], g.clock + 10, 'the blocked job is temporarily skipped');
  assert.equal(bot.planKey, null, 'the abandoned job key is cleared');
  assert.equal(bot.task, null, 'the abandoned task is cleared');
}

// Oil takes priority over fresh skid marks; marks are not safety-cone spill targets.
{
  const g = botGame();
  flatWorld(g); g.stacks = [];
  g.oil = [{ id: 'oil', x: 8, y: 6, r: 0.163, drops: 1 }];
  g.skidMarks = [{ id: 'skid:test', x: 6, y: 6, a: 0, left: 1 }];
  stepBot(g, 1 / 120, 1.15 ** 2 / 50);
  assert.ok(g.bot.debugTask.startsWith('spill oil'));
  const withMarks = coneTargets(g, []);
  g.skidMarks = [];
  assert.deepEqual(coneTargets(g, []), withMarks, 'skid marks do not create cone jobs');
}

// Skid jobs and grouped scrubbing stay outside every live forklift's safety perimeter.
{
  const g = newGame(1);
  flatWorld(g); g.stacks = []; g.inspector = null; g.coneBot = null; g.tapeBot = null;
  Object.assign(g.fl, { x: 5, y: 4, a: 0, speed: 0 });
  const near = { id: 'near', x: 5.1, y: 6, a: 0, left: 1 };
  const far = { id: 'far', x: 8, y: 6, a: 0, left: 1 };
  g.skidMarks = [near, far];
  Object.assign(g.bot, { x: far.x, y: far.y, show: 1, mode: 'out' });
  stepBot(g, 0.1, 1.15 ** 2 / 50);
  assert.ok(g.bot.debugTask.startsWith('skid far '), 'a parked forklift excludes the nearer mark');
  assert.ok(far.left < 1, 'a mark outside the perimeter is cleaned');
  assert.equal(near.left, 1, 'grouped cleaning does not touch an unsafe mark');

  Object.assign(g.fl, { x: 5, y: 4.3 });
  stepBot(g, 0.1, 1.15 ** 2 / 50);
  assert.equal(g.bot.debugTask, null, 'a moving perimeter cancels an existing skid job');
  assert.equal(near.left, 1);
  const remaining = far.left;
  stepBot(g, 0.1, 1.15 ** 2 / 50);
  assert.equal(far.left, remaining, 'unsafe marks remain untouched');

  Object.assign(g.fl, { x: 12, y: 1 });
  const other = g.trucks[addTruck(g, 'Other', 1)];
  Object.assign(other.fl, { x: 5, y: 4, a: 0, speed: 0 });
  stepBot(g, 0.1, 1.15 ** 2 / 50);
  assert.ok(g.bot.debugTask.startsWith('skid far '), 'another parked player also protects nearby marks');
  other.gone = true;
  Object.assign(g.bot, { x: near.x, y: near.y });
  stepBot(g, 0.1, 1.15 ** 2 / 50);
  assert.ok(g.bot.debugTask.startsWith('skid far '), 'the cleaner keeps its current job when another mark becomes eligible');
  g.bot.task = null;
  for (let i = 0; i < 100 && g.skidMarks.includes(near); i++) stepBot(g, 0.1, 1.15 ** 2 / 50);
  assert.ok(!g.skidMarks.includes(near), 'marks become eligible when the truck leaves');
}

// A skid mark at a wall face: the nearest route cell is just over half a tile away,
// outside cleaning range, so the straight-line finish must cover the plan's arrival radius.
{
  const g = newGame(1);
  flatWorld(g); g.stacks = []; g.inspector = null; g.coneBot = null; g.tapeBot = null;
  g.walls.push({ x: 4, y: 6.4, w: 4, h: 1, poly: rectPoly(6, 6.9, 2, 0.5) });
  Object.assign(g.fl, { x: 12, y: 1, a: 0, speed: 0 });
  g.skidMarks = [{ id: 'wall-face', x: 6, y: 6.378, a: 0, left: 1 }];
  Object.assign(g.bot, { x: 6.125, y: 5.875, a: Math.PI / 2, show: 1, mode: 'out' });
  run(g, NONE, 3);
  assert.ok(!g.skidMarks.length, 'the wall-face mark is cleaned instead of trapping the cleaner');
  assert.equal(g.bot.stuckFailures || 0, 0, 'no stuck failures at the wall face');
}

// Nearby skid marks and oil do not summon a hidden cleaner within the two-tile forklift clearance.
{
  const g = newGame(1);
  flatWorld(g); g.stacks = [];
  Object.assign(g.fl, { x: 5, y: 4, a: 0, speed: 0 });
  g.skidMarks = [{ id: 'near', x: 5.1, y: 6.1, a: 0, left: 1 }];
  stepBot(g, 1 / 120, 1.15 ** 2 / 50);
  assert.equal(g.bot.mode, 'hidden', 'a mark at the perimeter boundary is not a job');
  g.oil = [{ id: 'oil', x: 5.1, y: 6.1, r: 0.163, drops: 1 }];
  stepBot(g, 1 / 120, 1.15 ** 2 / 50);
  assert.equal(g.bot.debugTask, null, 'nearby oil is also outside the bot job clearance');
  assert.equal(g.bot.mode, 'hidden');
}

// Other players leave marks too, while stationary wheelspin does not create unlimited duplicates.
{
  const g = newGame(1);
  flatWorld(g); g.stacks = []; g.bot = null; g.inspector = null; g.coneBot = null; g.tapeBot = null;
  const other = g.trucks[addTruck(g, 'Other', 1)];
  Object.assign(g.fl, { x: 2, y: 2 });
  Object.assign(other.fl, { x: 8, y: 7, a: 0, speed: 0 });
  other.slip = 1;
  update(g, NONE, 1 / 120);
  assert.equal(g.skidMarks.length, 4, 'the remote truck leaves marks at its wheels');
  assert.ok(g.skidMarks.every((mark) => mark.sourceTruck === other.id), 'marks retain their player source');
  for (let i = 0; i < 120; i++) { other.slip = 1; update(g, NONE, 1 / 120); }
  assert.equal(g.skidMarks.length, 4, 'repeated wheelspin at the same spot does not pile up marks');
}

// New oil waits until the cleaner finishes its committed skid job.
{
  const g = newGame(1);
  flatWorld(g); g.stacks = []; g.inspector = null; g.coneBot = null; g.tapeBot = null;
  const spot = mid(g);
  clearOf(g, spot);
  Object.assign(g.bot, { x: spot.x, y: spot.y, show: 1, mode: 'out' });
  g.skidMarks = [{ id: 'skid:test', x: spot.x, y: spot.y, a: 0, left: 1 }];
  run(g, NONE, 0.1);
  const remaining = g.skidMarks[0].left;
  assert.ok(remaining < 1 && remaining > 0, 'skid cleaning has started');
  g.oil = [{ id: 'new-oil', x: spot.x, y: spot.y, r: 0.163, drops: 1 }];
  let elapsed = 0;
  while (g.skidMarks.length && elapsed < 1) { update(g, NONE, 1 / 120); elapsed += 1 / 120; }
  assert.ok(!g.skidMarks.length && elapsed < 0.3, 'the partly cleaned mark is finished before switching');
  assert.equal(g.oil[0].drops, 1, 'new oil does not interrupt the active job');
  elapsed = 0;
  while (g.oil.length && elapsed < 10) {
    update(g, NONE, 1 / 120); elapsed += 1 / 120;
  }
  assert.ok(!g.oil.length && elapsed >= CLEAN_SECS - 0.1, 'oil is then cleaned at its normal rate');
}

// It drives out and removes one drop in about CLEAN_SECS.
{
  const g = botGame();
  const spot = mid(g);
  g.stacks = [];
  clearOf(g, g.hatch);
  g.oil = [{ id: 't', x: spot.x, y: spot.y, r: 0.163, drops: 1 }];
  stepBot(g, 1 / 120, 1.15 ** 2 / 50);
  assert.ok(g.bot.debugTask.startsWith('spill t at '), 'cleaner reports its selected spill as it emerges');
  let seen = 0, cleanStart = null, cleanRadius = null, t = 0;
  while (g.oil.length && t < 60) {
    update(g, NONE, 1 / 120); t += 1 / 120;
    if (g.bot.show > 0) seen++;
    if (g.bot.cleaning && cleanStart === null) {
      cleanStart = t;
      cleanRadius = Math.hypot(g.bot.x - spot.x, g.bot.y - spot.y) - g.oil[0].r;
    }
  }
  assert.ok(seen > 0 && !g.oil.length, 'the bot emerged and removed the spill');
  assert.ok(Math.abs(t - cleanStart - CLEAN_SECS) < 0.3, `one drop takes ~${CLEAN_SECS}s of cleaning (${(t - cleanStart).toFixed(2)})`);
  assert.ok(Math.abs(cleanRadius) < 0.15, 'the cleaner works at the open spill circumference');
  g.bot.idle = 600;
  run(g, NONE, 2);
  assert.equal(g.bot.mode, 'out', 'it remains out while idle');
}

// The cleaner starts scrubbing early and occasionally changes its pass direction.
{
  const g = botGame();
  flatWorld(g); g.stacks = []; g.repair = null;
  g.inspector = g.coneBot = g.tapeBot = g.fixBot = g.sorterBot = null;
  const spot = mid(g), radius = 0.5;
  clearOf(g, spot);
  g.oil = [{ id: 'sweep', ...spot, r: radius, drops: radius ** 2 / OIL_DROP_AREA }];
  const bot = g.bot;
  Object.assign(bot, {
    x: spot.x + radius, y: spot.y, a: Math.PI / 2, show: 1, mode: 'out', state: 'working',
    path: [], repath: 1e9, planKey: 'sweep',
    task: { type: 'spill', key: 'sweep', id: 'sweep', goal: { ...spot, r: radius }, covered: false },
  });
  let axis = null, side = null, minBrush = Infinity, maxBrush = -Infinity, forward = false, backward = false, changes = 0, movedAfterChange = false;
  for (let i = 0; i < 3000 && g.oil.length; i++) {
    const before = { x: bot.x, y: bot.y };
    g.clock += 1 / 120;
    stepBot(g, 1 / 120, OIL_DROP_AREA);
    if (!Number.isFinite(bot.task?.sweepAngle)) continue;
    if (axis !== bot.task.sweepAngle) {
      if (axis !== null) changes++;
      axis = bot.task.sweepAngle;
      side = null;
    }
    const ux = Math.cos(axis), uy = Math.sin(axis);
    const lateral = (bot.x - spot.x) * -uy + (bot.y - spot.y) * ux;
    side ??= lateral;
    assert.ok(Math.abs(lateral) <= Math.abs(side) + 1e-6, 'brush passes recentre on the spill instead of drifting beside it');
    const travel = (bot.x - before.x) * ux + (bot.y - before.y) * uy;
    forward ||= travel > 1e-6;
    backward ||= travel < -1e-6;
    movedAfterChange ||= changes > 0 && Math.abs(travel) > 1e-6;
    const brush = (bot.x - spot.x) * ux + (bot.y - spot.y) * uy + 0.36;
    minBrush = Math.min(minBrush, brush);
    maxBrush = Math.max(maxBrush, brush);
  }
  assert.notEqual(axis, null, 'the cleaner starts sweeping before the spill fits the brush');
  assert.ok(forward && backward, 'the cleaner drives forward and backward');
  assert.ok(minBrush < -0.1 && maxBrush > 0.1, 'the rotating brush passes over the spill center');
  assert.ok(changes >= 1 && movedAfterChange, 'the cleaner changes angle and continues scrubbing on a new path');
}

// A blocked small-spill pass reverses instead of driving through an obstacle.
{
  const g = botGame();
  flatWorld(g); g.stacks = []; g.repair = null;
  const spot = mid(g);
  clearOf(g, spot);
  g.oil = [{ id: 'blocked-sweep', ...spot, r: 0.2, drops: 0.2 ** 2 / OIL_DROP_AREA }];
  const bot = g.bot;
  Object.assign(bot, {
    x: spot.x + 0.36, y: spot.y, a: Math.PI, show: 1, mode: 'out', state: 'working',
    path: [], repath: 1e9, planKey: 'blocked-sweep',
    task: { type: 'spill', key: 'blocked-sweep', id: 'blocked-sweep', goal: { ...spot, r: 0.2 },
      covered: false, sweepAngle: Math.PI, sweepDirection: -1 },
  });
  g.walls.push({ x: bot.x + 0.301, y: bot.y - 0.2, w: 0.2, h: 0.4 });
  const start = bot.x;
  stepBot(g, 1 / 120, OIL_DROP_AREA);
  assert.equal(bot.task.sweepDirection, 1, 'the blocked pass reverses');
  stepBot(g, 1 / 120, OIL_DROP_AREA);
  assert.ok(bot.x < start, 'the cleaner backs away from the obstacle on its next pass');
}

// The cleaner follows the edge of a large spill and reverses if blocked.
{
  const g = botGame();
  flatWorld(g); g.stacks = [];
  const spot = mid(g), radius = Math.sqrt(20 * OIL_DROP_AREA);
  clearOf(g, spot);
  g.oil = [{ id: 'orbit', ...spot, r: radius, drops: 20 }];
  const bot = g.bot;
  Object.assign(bot, {
    x: spot.x + radius, y: spot.y, a: Math.PI / 2, show: 1, mode: 'out', state: 'working',
    path: [], repath: 1e9, planKey: 'orbit',
    task: { type: 'spill', key: 'orbit', id: 'orbit', goal: { ...spot, r: radius }, covered: false, orbitDirection: 1 },
  });
  g.walls.push({ x: bot.x - 0.1, y: bot.y + 0.301, w: 0.2, h: 0.2 });
  const start = { x: bot.x, y: bot.y };
  stepBot(g, 1 / 120, OIL_DROP_AREA);
  assert.equal(bot.task.orbitDirection, -1, 'a blocked perimeter step reverses the orbit direction');
  assert.ok(bot.y < start.y, 'the cleaner moves in the reverse direction around the spill');
  for (let i = 0; i < 60; i++) {
    g.clock += 1 / 120;
    stepBot(g, 1 / 120, OIL_DROP_AREA);
  }
  const travelled = Math.hypot(bot.x - start.x, bot.y - start.y);
  assert.ok(travelled > 0.1 && travelled <= WORK_SPEED * 0.5 + 1e-4, 'the cleaner follows the edge at work speed');
  assert.ok(!Number.isFinite(bot.task.sweepAngle), 'large spills retain perimeter travel');
  assert.ok(Math.abs(Math.hypot(bot.x - spot.x, bot.y - spot.y) - g.oil[0].r) < 0.1,
    'the cleaner stays close to the shrinking oil edge');
}

// Arriving at a large spill hands over from route following to orbiting: the leftover
// route must not keep steering the bot (and feeding its speed) while it cleans.
{
  const g = botGame();
  flatWorld(g); g.stacks = []; g.repair = null;
  g.inspector = g.coneBot = g.tapeBot = g.fixBot = g.sorterBot = null;
  const spot = mid(g), radius = Math.sqrt(20 * OIL_DROP_AREA);
  clearOf(g, spot);
  g.oil = [{ id: 'arrival', ...spot, r: radius, drops: 20 }];
  let prev = { x: g.bot.x, y: g.bot.y }, cleaned = false, maxCleanSpeed = 0;
  for (let i = 0; i < 120 * 20 && g.oil.length; i++) {
    update(g, NONE, 1 / 120);
    if (g.bot.cleaning) {
      cleaned = true;
      maxCleanSpeed = Math.max(maxCleanSpeed, Math.hypot(g.bot.x - prev.x, g.bot.y - prev.y) * 120);
      assert.equal(g.bot.path.length, 0, 'route following stops once orbiting starts');
    }
    prev = { x: g.bot.x, y: g.bot.y };
  }
  assert.ok(cleaned, 'the cleaner reaches the spill and starts cleaning');
  assert.ok(maxCleanSpeed <= SPEED * 1.5, `cleaning speed stays bounded (${maxCleanSpeed.toFixed(2)})`);
}

// An orbit transitions to scrubbing while the spill is still wider than the brush.
{
  const g = botGame();
  flatWorld(g); g.stacks = []; g.repair = null;
  const spot = mid(g), radius = 0.54;
  clearOf(g, spot);
  g.oil = [{ id: 'transition', ...spot, r: radius, drops: radius ** 2 / OIL_DROP_AREA }];
  const bot = g.bot;
  Object.assign(bot, {
    x: spot.x + radius, y: spot.y, a: Math.PI / 2, show: 1, mode: 'out', state: 'working',
    path: [], repath: 1e9, planKey: 'transition',
    task: { type: 'spill', key: 'transition', id: 'transition', goal: { ...spot, r: radius }, covered: false, orbitDirection: 1 },
  });
  stepBot(g, 1 / 120, OIL_DROP_AREA);
  assert.ok(!Number.isFinite(bot.task.sweepAngle), 'the cleaner initially follows the perimeter');
  g.oil[0].drops = 0.52 ** 2 / OIL_DROP_AREA;
  stepBot(g, 1 / 120, OIL_DROP_AREA);
  assert.ok(Number.isFinite(bot.task.sweepAngle), 'the cleaner switches to scrubbing at the earlier radius');
  assert.ok(bot.cleaning, 'the transition continues cleaning');
}

// Large spills shrink while being cleaned.
{
  const g = botGame();
  g.stacks = [];
  const spot = mid(g);
  g.oil = [{ id: 't', x: spot.x, y: spot.y, r: Math.sqrt(10 * 1.15 ** 2 / 50), drops: 10 }];
  clearOf(g, g.hatch);
  let t = 0;
  while (!g.bot.cleaning && t++ < 120 * 60) update(g, NONE, 1 / 120);
  const r0 = g.oil[0].r;
  run(g, NONE, 3);
  assert.ok(g.oil[0].r < r0 && Math.abs(g.oil[0].drops - (10 - 3 / CLEAN_SECS)) < 0.1);
}

// It runs away from a forklift that approaches, and never ends up inside it.
{
  const g = botGame();
  g.stacks = [];
  flatWorld(g);
  const spot = mid(g);
  g.oil = [{ id: 't', x: spot.x, y: spot.y, r: 0.4, drops: 8 }];
  clearOf(g, g.hatch);
  let t = 0;
  while (!g.bot.cleaning && t++ < 120 * 60) update(g, NONE, 1 / 120);
  assert.ok(g.bot.cleaning);
  g.fl.x = g.bot.x - 1.5; g.fl.y = g.bot.y; g.fl.a = 0;
  run(g, NONE, 0.2);
  assert.ok(g.bot.state !== 'flee' && g.bot.cleaning, 'a standing forklift does not scare the bot');
  g.fl.x = g.bot.x - 1.5;
  g.fl.speed = 1;
  run(g, { up: true }, 0.2);
  assert.ok(g.bot.state === 'flee' && !g.bot.cleaning, 'a close moving forklift scares the bot off the spill');
  g.fl.x += 0.8;
  let min = Infinity;
  for (let i = 0; i < 360; i++) {
    g.fl.speed = 1;
    update(g, { up: true }, 1 / 120);
    min = Math.min(min, truckGap(g, g.bot));
  }
  assert.ok(min > -BOT_R * 0.5 && !g.bot.burst, `slow contact pushes the bot aside (${min.toFixed(2)})`);
}

// Open spills come first (small ones before big puddles); oil under a barrel is reached from beside it once the rest is done.
{
  const g = botGame();
  const s = g.stacks.find((q) => q.layers.includes(6));
  g.oil = [{ id: 'big', x: 9.5, y: 9, r: 0.6, drops: 4 }, { id: 'small', x: 13, y: 9, r: 0.2, drops: 1 }, { id: 'under', x: s.x, y: s.y, r: 0.2, drops: 1 }];
  clearOf(g, g.hatch);
  const order = [];
  let t = 0;
  while (g.oil.length && t++ < 120 * 120) {
    update(g, NONE, 1 / 120);
    for (const id of ['small', 'big', 'under']) if (!order.includes(id) && !g.oil.some((o) => o.id === id)) order.push(id);
    if (!g.oil.some((o) => o.id === 'under') && g.stacks.some((q) => Math.hypot(g.bot.x - q.x, g.bot.y - q.y) < 0.5)) assert.fail('the bot drove into a barrel');
  }
  assert.deepEqual(order, ['small', 'big', 'under'], 'small open drop, then the puddle, then the oil under the barrel');
}

// It drives around stacks and walls on the way to the spill.
{
  const g = botGame();
  const s = g.stacks.find((q) => !q.layers.includes(6));
  g.oil = [{ id: 't', x: s.x + 1.3, y: s.y, r: 0.3, drops: 2 }];
  clearOf(g, g.hatch);
  let min = Infinity, t = 0;
  while (g.oil.length && t++ < 120 * 90) {
    update(g, NONE, 1 / 120);
    if (g.bot.show > 0) for (const q of g.stacks) min = Math.min(min, Math.hypot(g.bot.x - q.x, g.bot.y - q.y));
  }
  assert.ok(!g.oil.length && min > 0.5 + BOT_R * 0.8, `the bot keeps clear of stacks (${min.toFixed(2)})`);
}

// The bot is saved with the game.
{
  const g = botGame();
  g.oil = [{ id: 't', x: g.w / 2, y: g.h / 2, r: 0.3, drops: 3 }];
  run(g, NONE, 2);
  const g2 = deserializeGame(JSON.parse(JSON.stringify(serializeGame(g))));
  assert.equal(g2.bot.show, g.bot.show);
  assert.equal(g2.bot.x, g.bot.x);
  assert.deepEqual(g2.bot.task, g.bot.task, 'the committed destination survives saving');
}

// Bot state machine: priority order, speeds and beacons per state.
const { PRIORITY, beaconState, beaconPartStyle, beaconPulse, BEACON_COLORS, FL_SPEED } = await import('../js/bot.js');
const solo = (...kinds) => {
  const g = botGame();
  g.stacks = []; flatWorld(g); g.areas = [];
  for (const k of ['bot', 'inspector', 'coneBot', 'tapeBot', 'fixBot', 'sorterBot']) if (!kinds.includes(k)) g[k] = null;
  Object.assign(g.fl, { x: 17, y: 12, a: 0, speed: 0 });
  g.clock = 0;
  return g;
};
const out = (b, p) => Object.assign(b, { mode: 'out', show: 1, a: 0, path: [], repath: 1e9, ...p });
const work = (g, kind, dt, goal = { x: 14, y: 6 }) => stepWorker(g, g[kind], dt, true, goal, 'job');
const loiterStep = (g, kind, dt) => stepWorker(g, g[kind], dt, false, null, null);
for (const blocked of [false, true]) {
  const g = solo('bot', 'coneBot'), b = out(g.bot, { x: 10, y: 6, a: Math.PI / 2, state: 'loiter' });
  Object.assign(g.fl, { x: 5.35, y: 6, a: 0, speed: 4 });
  if (blocked) g.walls.push({ x: 0, y: 5.4, w: 18, h: 0.3 }, { x: 0, y: 6.3, w: 18, h: 0.3 });
  beginRouteTick(g);
  assert.ok(requestRouteTicket(g, g.coneBot));
  stepHead(g, b, 0.05, false);
  endRouteTick(g);
  assert.equal(b.state, 'flee');
  assert.equal(b.fleePath, false, 'the emergency step does not consume another route ticket');
  if (blocked) assert.ok(Math.abs(b.y - 6) < 1e-8 && b.waiting, 'the bot waits when both sidesteps are blocked');
  else assert.ok(b.y > 6 && !b.waiting, 'the bot starts a clear sidestep while waiting for a ticket');
}
{
  const g = solo('bot', 'coneBot', 'inspector'), group = [g.bot, g.coneBot, g.inspector];
  g.zones = [];
  group.forEach((bot, i) => out(bot, { x: 10, y: 5.4 + i * 0.6, a: Math.PI / 2, state: 'loiter' }));
  Object.assign(g.fl, { x: 5.7, y: 6, a: 0, speed: 4 });
  for (let i = 0; i < 3; i++) update(g, { up: true }, 1 / 120);
  group.forEach((bot, i) => {
    assert.equal(bot.state, 'flee');
    assert.ok(Math.abs(bot.y - (5.4 + i * 0.6)) > 0, 'each threatened bot starts moving within a few ticks');
  });
}
const threeRoomWorld = (g) => {
  g.w = 32; g.h = 12;
  g.rooms = [{ x: 0, y: 0, w: 9, h: 12 }, { x: 10, y: 0, w: 9, h: 12 }, { x: 20, y: 0, w: 12, h: 12 }];
  g.doors = [{ x: 9, y: 4.2, w: 1, h: 3.6 }, { x: 19, y: 4.2, w: 1, h: 3.6 }];
  g.walls = [9, 19].flatMap((x) => [{ x, y: 0, w: 1, h: 4.2 }, { x, y: 7.8, w: 1, h: 4.2 }]);
  g.stacks = [];
  return g;
};

// Safely separated opposing doorway traffic is calm in either orientation and mode.
{
  for (const hard of [false, true]) for (const vertical of [false, true]) for (const sign of [-1, 1]) {
    const g = solo('coneBot'), d = vertical ? { x: 8, y: 5, w: 1, h: 3.6 } : { x: 5, y: 8, w: 3.6, h: 1 };
    g.hard = hard; g.doors = [d]; g.walls = [];
    const frame = doorwayFrame(d), heading = (vertical ? 0 : Math.PI / 2) + (sign < 0 ? Math.PI : 0);
    Object.assign(g.fl, frame.at(-sign * 0.4, sign * 0.9), { a: heading, speed: 1, steer: 0 });
    const b = out(g.coneBot, { ...frame.at(sign * 0.6, -sign * 0.9),
      a: heading + Math.PI, state: 'going-to-work', travelSpeed: 1, path: [frame.at(-sign * 3, -sign * 0.9)] });
    assert.ok(safeDoorwayPassing(g, b, g.trucks[0]));
    assert.equal(threatOf(g, b).kind, null);
    stepHead(g, b, 0.05, true);
    assert.notEqual(b.state, 'flee', 'a safe pass does not enter fleeing');
    g.fl.a += Math.PI; g.fl.speed = -1;
    assert.ok(safeDoorwayPassing(g, b, g.trucks[0]), 'reverse uses travel direction, not cabin facing');
    g.fl.a = heading; g.fl.speed = 1;
    b.travelSpeed = 0;
    assert.equal(threatOf(g, b).kind, 'truck', 'stationary bots retain normal safety');
    b.travelSpeed = 1;
    g.fl.steer = 0.2;
    assert.equal(threatOf(g, b).kind, 'truck', 'turning and tail swing retain normal safety');
    g.fl.steer = 0;
    const path = b.path;
    b.path = [frame.at(-sign * 3, sign * 0.8)];
    assert.equal(threatOf(g, b).kind, 'truck', 'converging routes remain threats');
    b.path = path;
    b.a = heading; b.path = [frame.at(sign * 3, -sign * 0.9)];
    assert.equal(threatOf(g, b).kind, 'truck', 'same-direction overtaking is not exempt');
    b.a = heading + Math.PI; b.path = path;
    const position = { x: b.x, y: b.y };
    Object.assign(b, frame.at(sign * 0.6, sign * 0.9));
    assert.equal(threatOf(g, b).kind, 'truck', 'wrong-side bots remain threatened');
    Object.assign(b, position);
    Object.assign(g.fl, frame.at(-sign * 0.4, -sign * 0.9));
    assert.equal(threatOf(g, b).kind, 'truck', 'wrong-side forklifts remain threats');
  }
}

// A moving forklift and worker complete an opposing doorway pass without fleeing.
{
  const g = solo('coneBot');
  g.doors = [{ x: 8, y: 5, w: 1, h: 3.6 }]; g.walls = [];
  Object.assign(g.fl, { x: 7.5, y: 7.7, a: 0, speed: 1, steer: 0 });
  const b = out(g.coneBot, { x: 9.5, y: 5.9, a: Math.PI, state: 'going-to-work', travelSpeed: 1,
    path: [{ x: 5.5, y: 5.9 }] });
  for (let i = 0; i < 200; i++) {
    g.clock += 1 / 120;
    stepHead(g, b, 1 / 120, true);
    assert.notEqual(b.state, 'flee');
    followPath(g, b, 1 / 120, 1 / 120);
    drive(g.fl, { up: true }, 1 / 120, 0);
  }
  assert.ok(g.fl.x > b.x && b.x < 8, 'both have passed through the doorway');
}

// Safe doorway traffic does not hide another forklift or a low load in the bot's lane.
{
  const g = solo('coneBot');
  g.doors = [{ x: 8, y: 5, w: 1, h: 3.6 }]; g.walls = [];
  Object.assign(g.fl, { x: 8.1, y: 7.7, a: 0, speed: 1, steer: 0 });
  const b = out(g.coneBot, { x: 9.1, y: 5.9, a: Math.PI, state: 'going-to-work', travelSpeed: 1,
    path: [{ x: 5.5, y: 5.9 }] });
  assert.equal(threatOf(g, b).kind, null);
  const second = g.trucks[addTruck(g)];
  Object.assign(second.fl, { x: 8.1, y: 5.9, a: 0, speed: 1 });
  assert.equal(threatOf(g, b).kind, 'truck', 'an unsafe second truck is still counted');
  removeTruck(g, second.id);
  g.carried = [0]; g.carriedPen = [{}]; g.carriedOffs = [{ x: 0, y: -0.9 }]; g.H = g.hy = g.hf = 0;
  assert.equal(threatOf(g, b).kind, 'truck', 'low cargo crossing the middle line is unsafe');
  g.H = g.hy = g.hf = 5;
  assert.equal(threatOf(g, b).kind, null, 'cargo above the bot does not block a safe pass');
  g.carried = null; g.H = g.hy = g.hf = 0;
  g.doors[0].y = 5.8; g.doors[0].h = 2;
  assert.equal(threatOf(g, b).kind, 'truck', 'a narrow opening cannot guarantee safe passing');
}

// Hallway fallback uses overlap as a soft cost, not a hard lowest-count requirement.
{
  const g = solo('coneBot'); g.walls = []; g.w = g.h = 12;
  g.rooms = [{ x: 0, y: 0, w: 10, h: 10 }];
  g.doors = [{ x: -1, y: 0, w: 1, h: 4 }, { x: -1, y: 6, w: 1, h: 4 }, { x: 10, y: 0, w: 1, h: 10 }];
  Object.assign(g.fl, { x: 11, y: 11 });
  const crowded = { x: 2.125, y: 5.125 }, quiet = { x: 2.125, y: 3.125 };
  assert.equal(hallwayOverlap(g, crowded), 2);
  assert.equal(hallwayOverlap(g, quiet), 1);
  const b = out(g.coneBot, { x: 2.125, y: 4.625 });
  let path = parkingGoalPlan(g, b, buildGrid(g, 0.45, false, b), [crowded, quiet], true);
  assert.deepEqual(path.at(-1), quiet, 'a comparable quieter spot wins');
  Object.assign(b, crowded);
  path = parkingGoalPlan(g, b, buildGrid(g, 0.45, false, b), [crowded, quiet], true);
  assert.deepEqual(path.at(-1) || b, b, 'enough extra travel can outweigh one overlap');
  Object.assign(b, { x: 2.125, y: 4.625 });
  g.walls.push({ x: 2, y: 3, w: 0.3, h: 0.3 });
  path = parkingGoalPlan(g, b, buildGrid(g, 0.45, false, b), [crowded, quiet], true);
  assert.deepEqual(path.at(-1), crowded, 'unreachable quieter parking is not selected');
  // A point in a blocked cell can never be the exact goal; with every
  // point blocked the answer is immediate, not a capped full-map search.
  assert.deepEqual(parkingGoalPlan(g, b, buildGrid(g, 0.45, false, b), [quiet], true), [],
    'all-blocked parking points return no route at once');
}

// Tread phases follow real travel and turn in opposite directions, then stay still when parked.
{
  for (const kind of ['bot', 'tapeBot', 'fixBot']) {
    const g = solo(kind), b = out(g[kind], {
      x: 8, y: 6, state: 'going-to-work', debugSpawn: true,
      routeLoiter: { x: 8, y: 6, time: 0, elapsed: 0 }, path: [{ x: 12, y: 6 }],
    });
    const step = () => {
      g.clock += 0.05;
      if (kind === 'bot') stepBot(g, 0.05, 1.15 ** 2 / 50);
      else if (kind === 'tapeBot') stepTapeBot(g, 0.05, [], () => null, () => false);
      else stepFixBot(g, 0.05);
    };
    step();
    assert.ok(b.x > 8, `${kind} drives forward`);
    assert.ok(b.trackLeft > 0 && Math.abs(b.trackLeft - b.trackRight) < 1e-9, `${kind} advances both tracks`);
    b.trackLeft = b.trackRight = 0;
    b.path = [{ x: b.x, y: b.y + 4 }];
    step();
    assert.ok(b.a > 0, `${kind} turns`);
    assert.ok(b.trackLeft < 0 && b.trackRight > 0, `${kind} turns the tracks in opposite directions`);
    b.path = []; b.passing = null;
    const phases = [b.trackLeft, b.trackRight];
    step();
    assert.deepEqual([b.trackLeft, b.trackRight], phases, `${kind} keeps the treads still at rest`);
  }
  const g = solo('fixBot'), b = out(g.fixBot, {
    x: 8, y: 6, state: 'working',
    fixLeave: { x: 8, y: 6, a: 0, dir: -1, halfWidth: 0.5, kind: 'box' },
  });
  stepFixBot(g, 0.05);
  assert.ok(b.x < 8 && b.trackLeft < 0 && b.trackRight < 0, 'reversing moves both repair bot tracks backward');
}

// Failed routes are rate-limited across changing goals and replace every bot kind after five attempts.
{
  for (const kind of [...botKinds, 'fixBot']) {
    const g = solo(kind), b = out(g[kind], { x: 3, y: 6, state: 'going-to-work', repath: 0 });
    g.walls.push({ x: 6, y: 0, w: 1, h: g.h });
    for (let attempt = 1; attempt <= MAX_ROUTE_FAILURES; attempt++) {
      g.clock = attempt;
      b.repath = 0;
      stepWorker(g, b, 1 / 120, true, { x: 12, y: 6 }, `blocked:${attempt}`);
      assert.equal(b.routeFailures, attempt, `${kind}: counts failures even when the goal changes`);
      assert.equal(!!b.routeFailed, attempt === MAX_ROUTE_FAILURES);
      if (attempt < MAX_ROUTE_FAILURES) {
        b.repath = 0;
        stepWorker(g, b, 1 / 120, true, { x: 13, y: 6 }, `churn:${attempt}`);
        assert.equal(b.routeFailures, attempt, 'does not search again before the retry delay');
        assert.equal(g.oil.length, 0, 'does not explode early');
      }
    }
    const at = { x: b.x, y: b.y };
    stepHead(g, b, 1 / 120, false);
    assert.equal(b.generation, 1);
    assert.equal(b.show, 0);
    assert.equal(b.task, null);
    assert.equal(g.oil.length, 1);
    assert.equal(g.oil[0].r, BOT_OIL_RADIUS);
    assert.deepEqual({ x: g.oil[0].x, y: g.oil[0].y }, at);
    for (let i = 0; i < 360; i++) {
      g.clock += 1 / 120;
      stepHead(g, b, 1 / 120, false);
    }
    assert.equal(b.show, 0, 'replacement waits until work is available');
    for (let i = 0; i < 360 && b.show < 1; i++) {
      g.clock += 1 / 120;
      stepHead(g, b, 1 / 120, true);
    }
    assert.equal(b.show, 1, 'replacement arrives for a waiting job');
    assert.equal(g.oil.length, 1, 'one stain per explosion');
  }
}

// Destroyed bots, including legacy replacements, stay hidden until work returns.
for (const kind of [...botKinds, 'fixBot', 'sorterBot']) {
  const g = solo(kind), b = out(g[kind], { x: 8, y: 6 });
  explodeBot(g, b);
  b.replacement = true;
  for (let i = 0; i < 360; i++) {
    g.clock += 1 / 120;
    stepHead(g, b, 1 / 120, false);
  }
  assert.equal(b.show, 0, `${kind} stays hidden without work`);
  assert.equal(b.replacement, undefined, `${kind} discards legacy forced replacement`);
  for (let i = 0; i < 360 && b.show < 1; i++) {
    g.clock += 1 / 120;
    stepHead(g, b, 1 / 120, true);
  }
  assert.equal(b.show, 1, `${kind} emerges for work`);
}

// The explosion's oil is itself a cleaning job.
{
  const g = solo('bot'), b = out(g.bot, { x: 8, y: 6 });
  explodeBot(g, b);
  for (let i = 0; i < 360 && b.show < 1; i++) {
    g.clock += 1 / 120;
    stepBot(g, 1 / 120, 1.15 ** 2 / 50);
  }
  assert.equal(b.show, 1, 'cleaner emerges to clean the explosion');
  assert.ok(b.task);
}

// A successful route clears past pathfinding failures.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 3, y: 6, state: 'going-to-work', repath: 0 });
  routeResult(g, b, false);
  g.clock = 1;
  work(g, 'coneBot', 1 / 120);
  assert.equal(b.routeFailures, 0);
  assert.ok(b.path.length);
}

// Search-budget exhaustion on a large map is not a failed route: this level-102
// route (~73 tiles) exceeds the 6000-node cap, so the bot follows the partial
// route and replans closer; a counted failure doubles the cap, so a reachable
// goal is found long before five failures could explode the bot.
{
  const g = newGame(102, 0, true), b = g.coneBot;
  for (const kind of ['bot', 'inspector', 'tapeBot', 'fixBot', 'sorterBot']) g[kind] = null;
  g.trucks = [];
  out(b, { x: 1.375, y: 1.375, state: 'going-to-work', repath: 0, task: { type: 'retrieve', key: 'cone:x' } });
  const goal = { x: 23.375, y: 1.375 };
  let reached = false;
  for (let attempt = 1; attempt <= 8 && !reached; attempt++) {
    g.clock = attempt * 10;
    b.repath = 0;
    stepWorker(g, b, 1 / 120, true, goal, 'cone:x');
    assert.ok(!b.routeFailed, 'budget exhaustion does not explode the cone bot');
    assert.ok((b.routeFailures || 0) < MAX_ROUTE_FAILURES);
    if (attempt === 1) assert.equal(b.routeFailures || 0, 0, 'a partial route with progress does not count as a failure');
    const end = b.path.at(-1) || b;
    reached = Math.hypot(end.x - goal.x, end.y - goal.y) < 0.5;
    if (!reached && b.path.length) Object.assign(b, { x: end.x, y: end.y, path: [], passing: null });
  }
  assert.ok(reached, 'the cone bot eventually routes across the large map');
  assert.equal(b.routeFailures, 0);
}

// Forklift-blocked routes approach the blocker, then wait for it to move one tile without consuming failures.
{
  const g = solo('coneBot'), mx = g.w / 2, cy = g.h / 2, gap = 1.6;
  g.rooms = []; g.doors = []; // isolate truck-wait from room-graph routing around the artificial wall
  const b = out(g.coneBot, { x: mx - 4.5, y: cy, state: 'going-to-work', repath: 0 });
  const wall = (y, h) => g.walls.push({ x: mx - 0.1, y, w: 0.2, h });
  wall(0, cy - gap / 2);
  wall(cy + gap / 2, g.h - (cy + gap / 2));
  Object.assign(g.fl, { x: mx - 1, y: cy, a: 0, speed: 0 });
  const dt = 1 / 120;
  for (let i = 0; i < 120; i++) {
    g.clock += dt;
    work(g, 'coneBot', dt, { x: mx + 5, y: cy });
  }
  assert.equal(b.routeFailures || 0, 0, 'a forklift blockage does not count as a route failure');
  assert.ok(b.routeLoiter?.truckWait, 'the bot waits for the blocking forklift');
  assert.ok(Math.hypot(b.x - g.fl.x, b.y - g.fl.y) < 4, 'the bot approaches the forklift before waiting');
  assert.ok(truckGap(g, b) >= 0, 'the bot waits outside forklift clearance');

  const wait = b.routeLoiter, blockedAt = { x: g.fl.x, y: g.fl.y };
  Object.assign(g.fl, { x: blockedAt.x + 0.99, y: blockedAt.y });
  for (let i = 0; i < 12; i++) {
    g.clock += dt;
    work(g, 'coneBot', dt, { x: mx + 5, y: cy });
  }
  assert.equal(b.routeLoiter, wait, 'movement under one tile does not trigger a retry');
  assert.equal(b.routeFailures || 0, 0);

  Object.assign(g.fl, { x: mx - 5, y: 2, a: 0, speed: 0 });
  for (let i = 0; i < 120 * 25 && b.x < mx + 4; i++) {
    g.clock += dt;
    work(g, 'coneBot', dt, { x: mx + 5, y: cy });
  }
  assert.ok(b.x > mx + 4, 'the bot retries and reaches the original goal once the forklift moves');
  assert.equal(b.routeFailures, 0, 'a successful job route clears the failures');
  assert.equal(b.routeFailed, undefined);
}

// Returning bots give up on an inaccessible hatch instead of endlessly searching for home.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 10, y: 6, state: 'loiter', idle: 60, repath: 0 });
  g.hatch = { x: 0, y: 6, nx: 1, ny: 0, a: 0 };
  g.walls.push({ x: 6, y: 0, w: 1, h: g.h });
  for (let i = 0; i < 2400 && !b.generation; i++) {
    g.clock += 1 / 120;
    b.repath -= 1 / 120;
    goHome(g, b, 1 / 120);
    if (b.routeFailed) stepHead(g, b, 1 / 120, false);
  }
  assert.equal(b.generation, 1);
  assert.equal(g.oil.length, 1);
}

// Bot-only congestion yields first, has a bounded grace period, and resumes when the worker moves.
{
  const g = solo('coneBot', 'inspector'), mx = g.w / 2, cy = g.h / 2;
  g.hard = true;
  const b = out(g.coneBot, { x: mx - 4.5, y: cy, state: 'going-to-work', repath: 0 });
  const blocker = out(g.inspector, { x: mx, y: cy, state: 'working' });
  g.walls.push({ x: mx - 0.1, y: 0, w: 0.2, h: cy - 0.8 });
  g.walls.push({ x: mx - 0.1, y: cy + 0.8, w: 0.2, h: g.h - cy - 0.8 });
  const goal = { x: mx + 5, y: cy };
  const tick = () => { g.clock += 0.05; work(g, 'coneBot', 0.05, goal); };
  for (let i = 0; i < 100; i++) tick();
  assert.equal(b.routeFailures || 0, 0, 'temporary bot traffic is not a failed route');
  assert.equal(b.stuckFailures || 0, 0, 'yielding does not consume the stuck budget');
  assert.ok(b.x < mx, 'does not pass through the working bot');
  for (let i = 0; i < (BOT_TRAFFIC_SECS + 4) * 20 - 100; i++) tick();
  assert.equal(b.routeFailures, 1, 'a persistent blockage eventually counts, rather than waiting forever');
  assert.equal(b.routeFailed, undefined);
  Object.assign(blocker, { x: 2, y: 2 });
  for (let i = 0; i < 600 && b.x < mx + 4; i++) tick();
  assert.ok(b.x > mx + 4, 'resumes the original job once the route opens');
  assert.equal(b.routeFailures, 0);
  assert.equal(b.botWaitSince, null);
}

// Persistent bot traffic defers a tape task instead of exhausting the replacement budget.
{
  const g = solo('tapeBot', 'inspector'), mx = g.w / 2, cy = g.h / 2;
  g.rooms = []; g.doors = []; // isolate traffic deferral from room-graph routing
  g.hard = true;
  const b = out(g.tapeBot, { x: mx - 4.5, y: cy, state: 'going-to-work', repath: 0,
    task: { key: 'tape-traffic', skipKey: 'tape-edge' } });
  out(g.inspector, { x: mx, y: cy, state: 'working' });
  g.walls.push({ x: mx - 0.1, y: 0, w: 0.2, h: cy - 0.8 });
  g.walls.push({ x: mx - 0.1, y: cy + 0.8, w: 0.2, h: g.h - cy - 0.8 });
  for (let i = 0; i < 400 && b.task; i++) {
    g.clock += 0.05;
    work(g, 'tapeBot', 0.05, { x: mx + 5, y: cy });
  }
  assert.equal(b.task, null, 'the obstructed edge is deferred');
  assert.ok(b.skip['tape-edge'] > g.clock);
  assert.ok(!b.routeFailed && !(b.routeFailures > 0));
}

// A door route starting beside a stack is not bot traffic (level 149 ec2d0fc):
// blockedAhead reads the neighbouring stack as an obstruction, and the yield
// fallback used to replace the good door route with a traffic wait on every
// retry, counting a failure every BOT_TRAFFIC_SECS until the bot exploded,
// although no other bot was anywhere near its route.
{
  const g = threeRoomWorld(solo('coneBot', 'inspector'));
  g.stacks = [{ x: 1.6, y: 6.82, layers: [3], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ crash: 0, sq: 0 }] }];
  Object.assign(g.fl, { x: 28, y: 2, speed: 0 });
  const b = out(g.coneBot, { x: 2, y: 6, state: 'going-to-work', repath: 0 });
  out(g.inspector, { x: 2, y: 2, state: 'loiter' });
  let yielded = false;
  for (let i = 0; i < 600 && b.x < 25; i++) {
    g.clock += 0.05;
    work(g, 'coneBot', 0.05, { x: 26, y: 6 });
    yielded ||= !!b.routeLoiter;
  }
  assert.ok(b.x >= 25, 'the bot follows the door route to the far room');
  assert.equal(yielded, false, 'no traffic wait hijacks the door route');
  assert.equal(b.routeFailures || 0, 0);
  assert.equal(b.botWaitSince, null);
}

// A cone retrieve deferred with a skip has handled its route failure (level
// 149 c32ef15): sealed in a stack pocket, the bot aborted+skipped every retry
// as designed, but the accumulated generic budget still exploded it.
{
  const g = solo('coneBot');
  g.rooms = []; g.doors = []; g.zones = []; g.areas = []; g.oil = []; g.tapes = [];
  g.walls = [{ x: 3, y: 5, w: 4, h: 0.5 }, { x: 3, y: 8.5, w: 4, h: 0.5 },
    { x: 3, y: 5, w: 0.5, h: 4 }, { x: 6.5, y: 5, w: 0.5, h: 4 }];
  g.cones = [{ id: 'cone:old:1', goalId: 'spill:x:0', x: 12, y: 7, a: 0,
    tipped: true, squished: false, placedX: 12, placedY: 7 }];
  const b = out(g.coneBot, { x: 5, y: 7, state: 'going-to-work', repath: 0,
    routeFailures: MAX_ROUTE_FAILURES - 1, task: null, coneStatus: {}, crashSites: [], spillRadii: {} });
  for (let i = 0; i < 10; i++) {
    g.clock += 1 / 120;
    stepConeBot(g, 1 / 120, [], () => null);
  }
  assert.equal(b.task, null, 'the unreachable retrieve is deferred');
  assert.ok(b.skip['cone:cone:old:1'] > g.clock, 'the cone is skipped for a later retry');
  assert.equal(b.routeFailures, 0, 'the handled failure leaves the explosion budget');
  assert.ok(!b.routeFailed && !b.generation, 'the bot does not explode');
  assert.ok(Math.hypot(b.x - 5, b.y - 7) < 0.5, 'the bot stays in its pocket, ready to retry');
}

// Waiting locations leave room for the hatch, other bots, and their immediate travel paths.
{
  const g = solo('coneBot', 'inspector');
  g.hard = true;
  g.hatch = { x: 0, y: 6, nx: 1, ny: 0, a: 0 };
  const b = out(g.coneBot, { x: 1.1, y: 6, state: 'loiter' });
  const other = out(g.inspector, { x: 3.125, y: 5.125, state: 'going-to-work',
    path: [{ x: 3.125, y: 9.125 }] });
  const path = waitPlan(g, b, buildGrid(g, 0.45, false, b));
  assert.ok(path.length, 'moves out of the hatch approach');
  const end = path.at(-1);
  assert.ok(hatchGap(g, end) >= HATCH_CLEARANCE);
  assert.ok(Math.hypot(end.x - other.x, end.y - other.y) >= 1.24);
  assert.ok(pathDistance(end, other, other.path) >= 0.94);
}

// Queued returners retain a clear route or parking spot, but react to new obstructions and hatch access.
{
  const g = solo('coneBot', 'inspector');
  g.hard = true;
  g.hatch = { x: 0, y: 6, nx: 1, ny: 0, a: 0 };
  const owner = out(g.inspector, { x: 3, y: 6, state: 'loiter', planKey: 'home' });
  const b = out(g.coneBot, { x: 5.125, y: 9.125, state: 'loiter', planKey: 'home', waiting: true });
  assert.equal(requestHatch(g, owner), true);
  const path = b.path = [{ x: 7.125, y: 9.125 }];
  for (let i = 0; i < 3; i++) {
    b.repath = 0;
    goHome(g, b, 0);
    assert.equal(b.path, path, 'timer expiry keeps a valid queued route');
  }
  Object.assign(b, path[0], { path: [], repath: 0 });
  const parked = b.path;
  goHome(g, b, 0);
  assert.equal(b.path, parked, 'a suitable parking spot does not trigger a new search');
  owner.path = [{ x: b.x, y: b.y }];
  b.repath = 0;
  goHome(g, b, 0);
  assert.notEqual(b.path, parked, 'new traffic through the parking spot triggers a replan');
  owner.path = [];
  b.path = parked;
  g.stacks = [{ x: b.x, y: b.y, layers: [0] }];
  b.repath = 0;
  goHome(g, b, 0);
  assert.notEqual(b.path, parked, 'new cargo at the waiting spot triggers a replan');
  assert.ok(b.path.length);
  assert.equal(b.routeFailures || 0, 0, 'queuing never counts as a route failure');
  g.stacks = [];
  owner.mode = 'hidden';
  b.repath = 0;
  goHome(g, b, 0);
  assert.equal(b.waiting, false);
  assert.ok(Math.hypot(b.path.at(-1).x - 1.1, b.path.at(-1).y - 6) < 0.2, 'released hatch ownership resumes the trip home');
}

// Inspector waits and retries rather than exhausting its replacement budget when forklifts block every inspection route.
{
  const g = solo('inspector'), mx = g.w / 2, cy = g.h / 2;
  const b = out(g.inspector, { x: mx - 4.5, y: cy, state: 'going-to-work', repath: 0 });
  g.walls.push({ x: mx - 0.1, y: 0, w: 0.2, h: cy - 0.8 });
  g.walls.push({ x: mx - 0.1, y: cy + 0.8, w: 0.2, h: g.h - cy - 0.8 });
  Object.assign(g.fl, { x: mx - 1, y: cy, a: 0, speed: 0 });
  const zone = { x: mx + 5, y: cy, color: 0, count: 1 };
  const stack = { x: zone.x, y: zone.y, layers: [0], rots: [0], pen: [{ crash: 0, sq: 0 }] };
  g.zones = [zone]; g.stacks = [stack];
  const tick = () => { g.clock += 1 / 120; stepInspector(g, 1 / 120, [zone], () => stack, () => false); };
  for (let i = 0; i < 120; i++) tick();
  assert.equal(b.routeFailures || 0, 0, 'a forklift-blocked route does not count as a bot route failure');
  assert.ok(b.routeLoiter, 'no task is committed while the inspector relocates');
  for (let i = 0; i < 120 * 12; i++) tick();
  assert.equal(b.routeFailures || 0, 0, 'repeated retries do not exhaust the replacement budget');
  assert.equal(b.routeFailed, undefined);
  assert.equal(b.generation || 0, 0, 'the inspector is not replaced while waiting for the truck to move');
  Object.assign(g.fl, { x: mx - 5, y: 2, a: 0, speed: 0 });
  for (let i = 0; i < 120 * 30 && !g.inspections.seen.length; i++) tick();
  assert.equal(g.inspections.seen.length, 1, 'the inspector resumes once the route opens');
  assert.equal(b.routeFailures, 0);
}

// Sealed edge-room cluster (level 134): the truck in the doorway seals three
// zones at once. One BFS proves every disc sealed, so the pick truck-waits
// without a heap search per zone and without counting route failures.
{
  const g = solo('inspector'), mx = g.w / 2, cy = g.h / 2;
  const b = out(g.inspector, { x: mx - 4.5, y: cy, state: 'going-to-work', repath: 0 });
  g.walls.push({ x: mx - 0.1, y: 0, w: 0.2, h: cy - 0.8 });
  g.walls.push({ x: mx - 0.1, y: cy + 0.8, w: 0.2, h: g.h - cy - 0.8 });
  Object.assign(g.fl, { x: mx - 1, y: cy, a: 0, speed: 0 });
  const zones = [-1.6, 0, 1.6].map((dy) => ({ x: mx + 5, y: cy + dy, color: 0, count: 1 }));
  const stacks = zones.map((z) => ({ x: z.x, y: z.y, layers: [0], rots: [0], pen: [{ crash: 0, sq: 0 }] }));
  g.zones = zones; g.stacks = stacks;
  const stackAt = (z) => stacks.find((st) => st.x === z.x && st.y === z.y);
  const t0 = performance.now();
  for (let i = 0; i < 120; i++) { g.clock += 1 / 120; stepInspector(g, 1 / 120, zones, stackAt, () => false); }
  assert.ok(performance.now() - t0 < 2000, 'sealed cluster pick stays cheap');
  assert.equal(b.routeFailures || 0, 0, 'sealed cluster counts no route failure');
  assert.ok(b.routeLoiter?.truckWait, 'sealed cluster truck-waits');
}

// Dead goal (level 133): a stack placed after the pick seals the exact
// viewpoint cell. Travel replan aborts for a fresh pick instead of counting
// route failures toward explosion.
{
  const g = solo('inspector'), mx = g.w / 2, cy = g.h / 2;
  const zone = { x: mx + 5, y: cy, color: 0, count: 1 };
  const stack = { x: zone.x, y: zone.y, layers: [0], rots: [0], pen: [{ crash: 0, sq: 0 }] };
  g.zones = [zone]; g.stacks = [stack, { x: mx + 2, y: cy, layers: [1], rots: [0], pen: [{ crash: 0, sq: 0 }] }];
  Object.assign(g.fl, { x: 2, y: 2, a: 0, speed: 0 });
  const key = `${zone.x},${zone.y},0`;
  const b = out(g.inspector, { x: mx - 4.5, y: cy, state: 'going-to-work', repath: 0, routeFailures: 4,
    job: { key, zone, phase: 'inspect' },
    task: { type: 'inspect', key, id: key, target: { x: zone.x, y: zone.y, color: 0 }, goal: { x: mx + 2, y: cy } } });
  for (let i = 0; i < 240 && !g.inspections.seen.length; i++) { g.clock += 1 / 120; stepInspector(g, 1 / 120, [zone], () => stack, () => false); }
  assert.ok(b.routeFailures < 5, 'dead goal re-picks without counting toward explosion');
  assert.equal(b.routeFailed, undefined, 'dead goal does not explode the inspector');
  assert.ok(b.task?.goal && Math.hypot(b.task.goal.x - (mx + 2), b.task.goal.y - cy) > 0.35,
    're-pick chooses a live viewpoint');
}

// Blocked arrivals open a safe random floor tile, preferably visible to a forklift, then close it.
{
  for (const kind of [...botKinds, 'fixBot']) {
    const g = solo(kind), b = g[kind];
    g.hatch = { x: 0, y: 6, nx: 1, ny: 0, a: 0 };
    g.stacks = [{ x: 1.1, y: 6, layers: [0] }];
    assert.ok(hatchBlocked(g, b));
    const spot = floorArrivalSpot(g, b);
    assert.ok(spot && g.trucks.some((t) => viewingSpot(g, b, spot, t)));
    stepHead(g, b, 1 / 120, true);
    assert.ok(b.floorTile);
    assert.equal(b.show, 0);
    assert.ok(Math.hypot(b.x - 1.1, b.y - 6) > 1);
    assert.deepEqual(botDrawPos(b, g.hatch), { x: b.x, y: b.y, z: -1.6 });
    for (let i = 0; i < Math.ceil(TILE_SECS * 120) + 2; i++) {
      g.clock += 1 / 120;
      stepHead(g, b, 1 / 120, true);
    }
    assert.equal(b.show, 1);
    assert.equal(b.floorTile, undefined);
    assert.ok(truckGap(g, b) >= 0);
  }
}

// Hatch departures must actually clear the lane, even when a closer waiting spot almost does.
{
  const g = solo('coneBot'), b = g.coneBot;
  g.w = 42; g.h = 31;
  g.hatch = { x: 30.408499301284063, y: 0, nx: 0, ny: 1, a: Math.PI / 2 };
  clearOf(g, g.hatch);
  for (let i = 0; i < 120 * 5 && b.show < 1; i++) { g.clock += 1 / 120; stepHead(g, b, 1 / 120, true); }
  assert.equal(b.show, 1);
  Object.assign(b, { x: 31.625, y: 2.125, path: [] });
  assert.ok(hatchGap(g, b) < HATCH_CLEARANCE);
  for (let i = 0; i < 120 * 8 && hatchGap(g, b) < HATCH_CLEARANCE; i++) {
    g.clock += 1 / 120; stepHead(g, b, 1 / 120, true);
  }
  assert.ok(hatchGap(g, b) >= HATCH_CLEARANCE, 'the bot leaves the hatch clearance zone');
  assert.equal(b.generation || 0, 0, 'the bot is not repeatedly replaced');
}

// A cell center beyond the clearance does not mean a bot inside the same cell has cleared it.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 5.3, y: 1.9 });
  g.hatch = { x: 4.1, y: 0, nx: 0, ny: 1, a: Math.PI / 2 };
  assert.ok(hatchGap(g, b) < HATCH_CLEARANCE);
  const path = hatchExitPlan(g, b, buildGrid(g, 0.45, false, b));
  assert.ok(path.length && hatchGap(g, path.at(-1)) >= HATCH_CLEARANCE, 'the bot moves beyond its current cell');
}

// An inaccessible exit uses a floor tile; a newly obstructed exit waits without exploding.
{
  const g = solo('coneBot'), b = g.coneBot;
  g.hatch = { x: 4, y: 0, nx: 0, ny: 1, a: Math.PI / 2 };
  const enclosure = [
    { x: 3, y: 0, w: 0.2, h: 2.3 },
    { x: 5, y: 0, w: 0.2, h: 2.3 },
    { x: 3, y: 2.1, w: 2.2, h: 0.2 },
  ];
  g.walls.push(...enclosure);
  assert.equal(hatchBlocked(g, b), false, 'the slide itself is clear');
  stepHead(g, b, 1 / 120, true);
  assert.ok(b.floorTile, 'an unreachable exit uses a floor arrival');

  const truckBlocked = solo('coneBot'), tb = truckBlocked.coneBot;
  truckBlocked.hatch = { ...g.hatch };
  truckBlocked.walls.push({ ...enclosure[0], h: 6 }, { ...enclosure[1], h: 6 });
  Object.assign(truckBlocked.fl, { x: 4, y: 4, a: Math.PI / 2, speed: 0 });
  assert.equal(hatchBlocked(truckBlocked, tb), false, 'the forklift is beyond the slide');
  stepHead(truckBlocked, tb, 1 / 120, true);
  assert.ok(tb.floorTile, 'a forklift blocking the exit route triggers a floor arrival');

  const h = solo('coneBot'), c = h.coneBot;
  h.hatch = { ...g.hatch };
  for (let i = 0; i < 120 * 5 && c.show < 1; i++) { h.clock += 1 / 120; stepHead(h, c, 1 / 120, true); }
  assert.equal(c.show, 1);
  h.walls.push(...enclosure);
  for (let i = 0; i < 120 * 5; i++) { h.clock += 1 / 120; stepHead(h, c, 1 / 120, true); }
  assert.equal(c.generation || 0, 0, 'a blocked exit does not replace the bot');
  assert.equal(c.routeFailures || 0, 0, 'waiting does not count as a failed route');
  h.walls.splice(-enclosure.length);
  for (let i = 0; i < 120 * 8 && hatchGap(h, c) < HATCH_CLEARANCE; i++) {
    h.clock += 1 / 120; stepHead(h, c, 1 / 120, true);
  }
  assert.ok(hatchGap(h, c) >= HATCH_CLEARANCE, 'the bot leaves once the exit opens');
}

// All bot kinds queue for one floor lid and reuse it once the preceding bot moves away.
{
  const kinds = [...botKinds, 'fixBot'], g = solo(...kinds);
  g.hatch = { x: 0, y: 6, nx: 1, ny: 0, a: 0 };
  g.stacks = [{ x: 1.1, y: 6, layers: [0] }];
  const arriving = () => kinds.filter((kind) => g[kind].floorTile);
  let spot;
  for (const [index, kind] of kinds.entries()) {
    const b = g[kind];
    g.clock += 2;
    for (const pending of kinds.slice(index)) stepHead(g, g[pending], 1 / 120, true);
    assert.deepEqual(arriving(), [kind], 'only one bot can open a floor tile');
    spot ||= { x: b.floorTile.x, y: b.floorTile.y };
    assert.deepEqual(g.botArrivalTile, spot);
    assert.deepEqual({ x: b.x, y: b.y }, spot, 'every bot reuses the first tile');
    for (let i = 0; i < Math.ceil(TILE_SECS * 120) + 2; i++) {
      g.clock += 1 / 120;
      for (const pending of kinds.slice(index)) stepHead(g, g[pending], 1 / 120, true);
      assert.ok(arriving().length <= 1, 'no second lid opens during emergence or closing');
    }
    assert.equal(b.show, 1);
    assert.equal(b.floorTile, undefined);
    g.clock += 2;
    for (const pending of kinds.slice(index + 1)) {
      stepHead(g, g[pending], 1 / 120, true);
      assert.equal(g[pending].floorTile, undefined, 'the emerged bot blocks reuse until it moves away');
      assert.equal(g[pending].show, 0);
    }
    assert.deepEqual(g.botArrivalTile, spot, 'waiting does not pick another tile');
    Object.assign(b, { x: spot.x < g.w / 2 ? g.w - 2 : 2, y: spot.y < g.h / 2 ? g.h - 2 : 2 });
  }
}

// An arrival pauses in place if another bot steps onto its open floor tile.
{
  const g = solo('bot', 'coneBot'), b = g.bot;
  g.hatch = { x: 0, y: 6, nx: 1, ny: 0, a: 0 };
  g.stacks = [{ x: 1.1, y: 6, layers: [0] }];
  stepHead(g, b, 1 / 120, true);
  stepHead(g, b, 0.6, true);
  const tile = b.floorTile, t = tile.t, show = b.show;
  out(g.coneBot, { x: tile.x, y: tile.y });
  stepHead(g, b, 0.5, true);
  assert.equal(b.floorTile, tile);
  assert.equal(tile.t, t);
  assert.equal(b.show, show, 'blocked emergence waits without advancing');
  g.coneBot.show = 0;
  stepHead(g, b, 0.1, true);
  assert.equal(b.floorTile, tile, 'emergence resumes through the same lid');
  assert.ok(tile.t > t && b.show > show);
}

// With no free floor tile, arrivals wait safely and can retry once space is available.
{
  const g = solo('bot'), b = g.bot;
  g.walls.push({ x: 0, y: 0, w: g.w, h: g.h });
  stepHead(g, b, 1 / 120, true);
  assert.equal(b.show, 0);
  assert.equal(b.floorTile, undefined);
  g.walls.pop();
  g.clock = 2;
  stepHead(g, b, 1 / 120, true);
  assert.ok(b.show > 0);
}

// Other bots in the hatch lane delay emergence but do not trigger a floor-tile arrival.
{
  const g = solo('bot', 'coneBot'), b = g.coneBot;
  g.hatch = { x: 0, y: 6, nx: 1, ny: 0, a: 0 };
  out(g.bot, { x: 1.1, y: 6 });
  assert.equal(hatchBlocked(g, b), false);
  stepHead(g, b, 1 / 120, true);
  assert.equal(b.floorTile, undefined);
  assert.equal(b.show, 0, 'the occupied hatch lane simply waits for the other bot');
}

// Idle replacements do not use floor tiles just because their hatch is blocked.
{
  const g = solo('coneBot'), b = g.coneBot;
  g.hatch = { x: 0, y: 6, nx: 1, ny: 0, a: 0 };
  g.stacks = [{ x: 1.1, y: 6, layers: [0] }];
  explodeBot(g, b);
  for (let i = 0; i < 360; i++) {
    g.clock += 1 / 120;
    stepHead(g, b, 1 / 120, false);
  }
  assert.equal(b.show, 0);
  assert.equal(b.floorTile, undefined);
  stepHead(g, b, 1 / 120, true);
  assert.ok(b.floorTile, 'a real job enables the floor arrival');
}

// Exploding a righting bot returns its carried boxes rather than losing level inventory.
{
  const g = solo('fixBot'), b = out(g.fixBot, { x: 5, y: 6 });
  const stack = { x: 5, y: 6, a: 0, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ crash: 0, sq: 0, tip: 1 }] };
  b.carry = stack;
  b.routeFailed = true;
  stepFixBot(g, 1 / 120);
  assert.equal(g.stacks[0], stack);
  assert.equal(stack.pen[0].tip, undefined);
  assert.equal(b.carry, null);
}

// Resetting a righting bot mid-pallet lift must not abort the old job twice at the replacement's hatch.
{
  const g = solo('fixBot'), b = out(g.fixBot, { x: 5, y: 6, state: 'working', routeFailed: true });
  const stack = { x: 8, y: 6, layers: [0], pen: [{ loose: { x: 5, y: 6, a: 0, lift: 0.4 } }] };
  g.stacks = [stack];
  b.fix = { kind: 'pallet', key: 'pallet:reset', sx: 8, sy: 6, phase: 'up', t: 0, age: 0 };
  stepFixBot(g, 1 / 120);
  assert.deepEqual(stack.pen[0].loose, { x: 5, y: 6, a: 0, set: true });
  assert.equal(b.generation, 1);
}

// Debug spawning brings every hidden bot out without disturbing a bot already working.
{
  const kinds = ['bot', 'inspector', 'coneBot', 'tapeBot', 'fixBot', 'sorterBot'];
  const activeGame = solo('bot'), active = out(activeGame.bot, { x: 8, y: 6, state: 'working', lastJobTruck: 1, task: { key: 'existing' } });
  spawnAllBots(activeGame);
  assert.equal(active.debugSpawn, undefined);
  assert.equal(active.lastJobTruck, 1, 'already active bots keep their ownership');
  assert.deepEqual(active.task, { key: 'existing' });
  const g = solo(...kinds);
  g.inspector.lastJobTruck = 1;
  spawnAllBots(g);
  assert.ok(kinds.every((kind) => g[kind].debugSpawn));
  assert.ok(kinds.every((kind) => g[kind].lastJobTruck === g.trucks[0].id), 'debug-spawned bots belong to the default truck');
  const data = serializeGame(g);
  data.state.stacks = newGame(g.level, g.seed, g.hard).stacks;
  const saved = deserializeGame(JSON.parse(JSON.stringify(data)));
  assert.ok(kinds.every((kind) => saved[kind].debugSpawn), 'pending requests survive saving');
  assert.ok(kinds.every((kind) => saved[kind].lastJobTruck === 0), 'debug attribution survives saving');
  for (let i = 0; i < 120 * 90 && kinds.some((kind) => g[kind].show < 1 || g[kind].debugSpawn); i++) {
    update(g, NONE, 1 / 120);
  }
  assert.ok(kinds.every((kind) => g[kind].show === 1 && !g[kind].debugSpawn), 'all hidden bots emerge and clear their requests');
}

// Debug-spawned bots respond to the default truck, even when another truck is local.
{
  const g = solo('coneBot'), b = g.coneBot;
  assert.equal(addTruck(g, 'other'), 1);
  g.self = 1;
  spawnAllBots(g);
  assert.equal(b.lastJobTruck, 0);
  g.self = 0;
  out(b, { x: 5, y: 3, state: 'loiter' });
  g.rooms = [{ x: 0, y: 0, w: 9, h: 12 }, { x: 10, y: 0, w: g.w - 10, h: 12 }];
  g.doors = [{ x: 9, y: 4.2, w: 1, h: 3.6 }];
  Object.assign(g.trucks[0].fl, { x: 8, y: 6 });
  Object.assign(g.trucks[1].fl, { x: 15, y: 10 });
  stepCompanions(g); g.trucks[0].fl.x = 9.5; stepCompanions(g); g.trucks[0].fl.x = 10.1; stepCompanions(g);
  assert.equal(b.companion?.room, 0, 'the default player crossing invites the bot');
}

// Debug arrivals use a floor tile when the hatch is obstructed.
{
  const g = solo('coneBot'), b = g.coneBot;
  g.hatch = { x: 0, y: 6, nx: 1, ny: 0, a: 0 };
  g.stacks = [{ x: 1.1, y: 6, layers: [0] }];
  spawnAllBots(g);
  stepHead(g, b, 1 / 120, false);
  assert.ok(b.floorTile);
  for (let i = 0; i < 300 && b.floorTile; i++) { g.clock += 1 / 120; stepHead(g, b, 1 / 120, false); }
  assert.equal(b.show, 1);
  assert.equal(b.debugSpawn, undefined);
}

// The debug sequence targets the initial generation once per second, never its replacements.
{
  const g = solo('bot', 'coneBot', 'fixBot');
  startBotExplosions(g);
  g.clock = 0.99; stepBotExplosions(g);
  assert.equal(g.oil.length, 0);
  for (let second = 1; second <= 3; second++) {
    g.clock = second; stepBotExplosions(g);
    assert.equal(g.oil.length, second);
    stepBotExplosions(g);
    assert.equal(g.oil.length, second, 'cannot explode twice during one second');
  }
  g.clock = 20; stepBotExplosions(g);
  assert.equal(g.oil.length, 3, 'stops after the original bots');
  startBotExplosions(g);
  explodeBot(g, g.coneBot);
  for (let second = 21; second <= 24; second++) { g.clock = second; stepBotExplosions(g); }
  assert.equal(g.oil.length, 6, 'an independently exploded bot is skipped, not exploded again');
}

// A bot exploding on its own reports its pre-explosion state; debug explosions do not report.
{
  const calls = [];
  setBotCrashHook((g, bot, info) => calls.push({ info, x: bot.x, gen: bot.generation || 0, oil: g.oil?.length || 0, snap: serializeGame(g) }));
  try {
    const g = solo('fixBot'), b = out(g.fixBot, { x: 5, y: 6, routeFailed: true, routeFailures: MAX_ROUTE_FAILURES });
    stepFixBot(g, 1 / 120);
    assert.equal(calls.length, 1);
    const [c] = calls;
    assert.equal(c.info.bot, 'fixBot');
    assert.equal(c.info.reason, 'route');
    assert.equal(c.info.routeFailures, MAX_ROUTE_FAILURES);
    assert.equal(c.x, 5);
    assert.equal(c.gen, 0, 'hook runs before the replacement is built');
    assert.equal(c.oil, 0, 'no oil splat yet');
    assert.equal(c.snap.state.fixBot.routeFailed, true);
    assert.equal(b.generation, 1);

    const s = solo('fixBot'), cb = out(s.fixBot, { x: 5, y: 6, routeFailed: true, stuckFailures: MAX_ROUTE_FAILURES });
    stepFixBot(s, 1 / 120);
    assert.equal(calls.at(-1).info.reason, 'stuck');
    assert.equal(cb.generation, 1);

    const d = solo('bot', 'coneBot');
    startBotExplosions(d);
    for (let second = 1; second <= 3; second++) { d.clock = second; stepBotExplosions(d); }
    assert.equal(d.oil.length, 2);
    assert.equal(calls.length, 2, 'debug explosions are not crashes');

    setBotCrashHook(() => { throw new Error('boom'); });
    const t = solo('fixBot');
    out(t.fixBot, { x: 5, y: 6, routeFailed: true });
    stepFixBot(t, 1 / 120);
    assert.equal(t.fixBot.generation, 1, 'a throwing hook never breaks the simulation');
  } finally {
    setBotCrashHook(null);
  }
}

// Floor emergence, retry counters and replacement generations survive saving mid-animation.
{
  const g = botGame();
  g.botArrivalTile = { x: 5.5, y: 6.5 };
  g.bot.floorTile = { x: 5.5, y: 6.5, t: 0.7 };
  Object.assign(g.bot, { x: 5.5, y: 6.5, mode: 'out', show: 0.375, routeFailures: 3, generation: 2,
    botWaitSince: 0, routeLoiter: { x: 5, y: 6, time: 0.5, elapsed: 1.5 } });
  const loaded = deserializeGame(serializeGame(g));
  assert.deepEqual(loaded.bot, g.bot);
  assert.deepEqual(loaded.botArrivalTile, g.botArrivalTile);
  const guest = botGame();
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(g))));
  assert.deepEqual(guest.bot, g.bot, 'party snapshots retain the recovery and emergence state');
  assert.deepEqual(guest.botArrivalTile, g.botArrivalTile, 'party snapshots retain the shared tile');
  delete g.bot.floorTile;
  const closed = deserializeGame(serializeGame(g));
  assert.deepEqual(closed.botArrivalTile, g.botArrivalTile, 'the tile location survives saving after the lid closes');
  const invalid = serializeGame(g);
  invalid.state.botArrivalTile.x = 'bad';
  assert.throws(() => deserializeGame(invalid), /Corrupt state/);
}

// Cone placement chooses a reachable spot within the target radius.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 3, y: 6, state: 'going-to-work' });
  g.stacks = [{ x: 9, y: 6, layers: [0], rots: [0], pen: [{ tip: 1 }] }];
  g.walls.push({ x: 6, y: 0, w: 0.5, h: 9 });
  g.cones = [{ x: 4.125, y: 6.125 }];
  for (const target of [{ x: 4.125, y: 6.125 }, { x: 9, y: 6 }, { x: 10, y: 3 }, { x: 4.125, y: 4.125 }]) {
    const grid = buildGrid(g, 0.45, false, b), trucks = truckCircles(g);
    const path = plan(grid, b, 80, (x, y, cost) => Math.hypot(x - target.x, y - target.y) <= 0.25 && clearConeSpot(g, { x, y }, null, trucks)
      ? Math.hypot(x - target.x, y - target.y) * 10 + cost * 0.02 : Infinity);
    const end = path.at(-1) || { x: b.x, y: b.y };
    const placement = conePlacement(g, b, target);
    if (Math.hypot(end.x - target.x, end.y - target.y) <= 0.25 && clearConeSpot(g, end, null, trucks)) {
      assert.ok(placement && Math.hypot(placement.goal.x - target.x, placement.goal.y - target.y) <= 0.25,
        'a reachable target gets a valid nearby destination');
    } else assert.equal(placement, null, 'blocked targets do not get distant fallback cones');
  }
}

// The bot can move within its current grid cell to reach a valid placement.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 4.001, y: 4.001 });
  const target = { x: 4.25, y: 4.125 };
  assert.ok(Math.hypot(b.x - target.x, b.y - target.y) > 0.25);
  assert.deepEqual(conePlacement(g, b, target)?.goal, { x: 4.125, y: 4.125 });
}

// Barrel targets can be reached between grid-cell centers.
for (const { x, y, a, cones } of [
  { x: 5.951888255914186, y: 9.199122686946454, a: -0.9809465659316725,
    cones: [[4.875, 9.375], [5.864713375488796, 8.074882412810462], [6.125, 10.375]] },
  { x: 4.1956720815940916, y: 4.589882334727834, a: -1.2647992800416126,
    cones: [[3.125, 5.125], [3.625, 3.625], [4.625, 5.625]] },
]) {
  const g = solo('coneBot'), b = out(g.coneBot, { x: 3.875, y: 2.375, state: 'loiter' });
  g.zones = []; g.oil = [];
  g.stacks = [{ x, y, a, layers: [6, 6], rots: [a, a],
    pen: [{ barrelPart: 'base', barrelId: 'regression', playerTouched: true }, { barrelPart: 'top', barrelId: 'regression' }] }];
  const targets = coneTargets(g, []), target = targets[3];
  g.cones = cones.map(([cx, cy], i) => ({ id: `existing-${i}`, goalId: targets[i].id, x: cx, y: cy }));
  b.coneStatus = { [target.id]: { status: 'blocked', x: target.x, y: target.y } };
  let savedApproach = false;
  for (let i = 0; i < 2400 && !g.cones.some((c) => c.goalId === target.id); i++) {
    g.clock += 0.05;
    stepConeBot(g, 0.05, []);
    if (b.task?.approach && !savedApproach) {
      const saveGame = newGame(4, 0);
      saveGame.coneBot.task = b.task;
      const restored = deserializeGame(JSON.parse(JSON.stringify(serializeGame(saveGame))));
      assert.deepEqual(restored.coneBot.task.approach, b.task.approach, 'the placement approach survives saving');
      savedApproach = true;
    }
    assert.ok(Math.hypot(b.x - x, b.y - y) >= 1.05 - 1e-8, 'the bot stays clear of the barrel while approaching');
  }
  const cone = g.cones.find((c) => c.goalId === target.id);
  assert.ok(savedApproach, 'the bot uses an intermediate grid-cell approach');
  assert.ok(cone, 'the bot places a cone for the previously blocked target');
  assert.ok(Math.hypot(cone.x - target.x, cone.y - target.y) <= 0.25, 'the cone satisfies the target');
  assert.ok(Math.hypot(cone.x - x, cone.y - y) >= 1.05, 'the bot retains barrel clearance');
}

// Multiple hazard targets must not cause route searches every tick while the cone bot emerges.
{
  const g = solo('coneBot'), b = g.coneBot;
  g.stacks = [{ x: 9, y: 6, layers: [0], rots: [0], pen: [{ tip: 1 }] }];
  clearOf(g, g.hatch);
  const width = g.w;
  let gridReads = 0;
  Object.defineProperty(g, 'w', { configurable: true, get() { gridReads++; return width; } });
  for (let i = 0; i < 120 && b.show < 1; i++) {
    g.clock += 1 / 120;
    stepConeBot(g, 1 / 120, []);
  }
  assert.equal(b.show, 1, 'the cone bot emerges for the toppled box');
  assert.equal(gridReads, 1, 'only the exit check builds a grid before emergence');
  stepConeBot(g, 1 / 120, []);
  assert.ok(gridReads > 0 && b.task, 'navigation and job commitment start once fully outside');
}

// Tape posts neither block planning nor movement for any bot, and remain intact.
{
  for (const kind of [...botKinds, 'fixBot']) {
    const g = solo(kind), b = out(g[kind], { x: 4, y: 6, state: 'going-to-work' });
    const empty = buildGrid(g, 0.45, kind === 'tapeBot', b);
    g.tapes = [{ x: 5.3, y: 6.3, w: 2, h: 2, posts: [true, false, false, false], edges: [false, false, false, false] }];
    const grid = buildGrid(g, 0.45, kind === 'tapeBot', b);
    assert.deepEqual(grid.blocked, empty.blocked, `${kind} plans through tape posts`);
    assert.deepEqual(grid.fixed, empty.fixed);
    b.path = [{ x: 5, y: 6 }];
    b.x = 4.7;
    assert.equal(blockedAhead(g, b), false, `${kind} does not replan around the post`);
    for (let i = 0; i < 10; i++) assert.ok(moveBot(g, b, b.x + 0.1, b.y), `${kind} can pass through the post`);
    assert.equal(g.tapes[0].posts[0], true, 'bot movement does not break the post');
  }
  for (const kind of ['coneBot', 'tapeBot']) {
    const g = solo(kind), b = out(g[kind], { x: 3, y: 6.125, state: 'going-to-work', repath: 0 });
    g.tapes = [{ x: 5.3, y: 6.425, w: 2, h: 2, posts: [true, false, false, false], edges: [false, false, false, false] }];
    let nearest = Infinity;
    for (let i = 0; i < 1200 && b.x < 6; i++) {
      g.clock += 1 / 120;
      stepWorker(g, b, 1 / 120, true, { x: 8, y: 6.125 }, 'cross-post');
      nearest = Math.min(nearest, Math.hypot(b.x - 5, b.y - 6.125));
    }
    assert.ok(b.x >= 6 && nearest < 0.2, `${kind} drives through the post during a job`);
    assert.equal(g.tapes[0].posts[0], true);
  }
}

// Debug logging reports new routes and recoveries without logging every replan.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 3, y: 6, state: 'going-to-work', repath: 0 });
  const messages = [], original = console.debug;
  console.debug = (...args) => messages.push(args);
  try {
    work(g, 'coneBot', 0.05);
    assert.equal(messages.length, 0, 'normal games do not log');
    g.debugBots = true;
    g.clock += 0.4;
    stepWorker(g, b, 0.05, true, { x: 14, y: 6 }, 'new-job');
    assert.equal(messages.length, 1);
    assert.equal(messages[0][0], '[worker bot] route planned');
    assert.equal(messages[0][1].bot, 'coneBot');
    assert.equal(messages[0][1].goalKey, 'new-job');
    assert.ok(messages[0][1].waypoints > 0);
    b.repath = 0;
    stepWorker(g, b, 0.05, true, { x: 14, y: 6 }, 'new-job');
    assert.equal(messages.length, 1, 'replanning the same goal does not spam the console');
    Object.assign(b, { stuckTime: STUCK_SECS, stuckCount: 0, recoveryUntil: 0, motionSpeed: 0 });
    g.clock = 10;
    stepWorker(g, b, 0.05, true, { x: 14, y: 6 }, 'new-job', 0);
    assert.equal(messages[1][0], '[worker bot] stuck recovery');
    assert.equal(messages[1][1].action, 'escape route');
    Object.assign(b, { stuckTime: STUCK_SECS, stuckCount: 2, recoveryUntil: 0, motionSpeed: 0 });
    g.clock = 20;
    stepWorker(g, b, 0.05, true, { x: 14, y: 6 }, 'new-job', 0);
    assert.equal(messages[2][1].action, 'temporarily skipped job');
    assert.equal(messages.length, 3);
  } finally {
    console.debug = original;
  }
}

// Moving or removing a target cannot redirect a committed bot before it arrives.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 3, y: 6, state: 'going-to-work', repath: 0 });
  g.rooms = []; g.doors = []; // isolate committed-target behaviour from room routing
  g.zones = []; g.oil = [];
  const old = { id: 'old', goalId: 'obsolete:0', x: 12, y: 6 };
  g.cones = [old];
  stepConeBot(g, 0.05, []);
  const task = b.task, goal = { ...task.goal };
  let oilReads = 0;
  Object.defineProperty(g, 'oil', { configurable: true, get: () => { oilReads++; return []; } });
  old.x += 1;
  g.cones.push({ id: 'near', goalId: 'obsolete:1', x: 5, y: 8 });
  for (let i = 0; i < 400 && b.task; i++) {
    g.clock += 0.05;
    stepConeBot(g, 0.05, []);
    if (b.task) { assert.equal(b.task, task); assert.deepEqual(b.task.goal, goal); assert.equal(oilReads, 0, 'travel does not discover cone targets'); }
  }
  assert.equal(b.task, null, 'the moved cone is rejected at the committed location');
  assert.ok(Math.hypot(b.x - goal.x, b.y - goal.y) < 0.7);
  assert.equal(b.seq, undefined, 'no remote retrieval is started');
  stepConeBot(g, 0.05, []);
  assert.ok(b.task || b.seq || b.skip?.['cone:old'] > g.clock, 'the cone bot searches again on the next tick');
}

// A skipped job is not reacquired until its retry timer expires, even if it is the only one.
{
  const g = solo('bot'), b = out(g.bot, { x: 3, y: 6, state: 'going-to-work', repath: 0 });
  g.oil = [{ id: 'blocked', x: 12, y: 6, r: 0.16, drops: 1 }];
  b.skip = { blocked: 10 };
  stepBot(g, 0.05, 1.15 ** 2 / 50);
  assert.equal(b.task, null);
  g.clock = 10;
  stepBot(g, 0.05, 1.15 ** 2 / 50);
  assert.equal(b.task?.id, 'blocked');
}

// Sorting reservations defer both new and committed cleaning jobs, including neighboring brush marks.
{
  for (const type of ['spill', 'skid']) {
    const g = solo('bot', 'sorterBot'), b = out(g.bot, { x: 10, y: 6, state: 'going-to-work', repath: 0 });
    const field = type === 'spill' ? 'oil' : 'skidMarks';
    const item = (id, x) => ({ id, x, y: 6, r: 0.163, drops: 1, a: 0, left: 1 });
    const busy = item('sorting', 8.6), open = item('open', 8.9);
    g[field] = [busy];
    const tick = () => { g.clock += 0.025; stepBot(g, 0.025, 1.15 ** 2 / 50); };
    tick();
    assert.equal(b.task?.id, busy.id, `${type}: commits before sorting begins`);
    g.sorterBot.jobs = [{ plan: {
      center: { x: 6, y: 6 }, anchor: { x: 7.7, y: 6 },
      slots: [{ x: 6.85, y: 7.472 }, { x: 6.85, y: 4.528 }],
    } }];
    g[field].push(open);
    tick();
    assert.equal(b.task?.id, open.id, `${type}: releases the reserved target and takes an available job`);
    for (let i = 0; i < 1600 && g[field].includes(open); i++) tick();
    assert.ok(!g[field].includes(open), `${type}: cleans outside the sorting area`);
    assert.ok(g[field].includes(busy), `${type}: leaves the reserved target untouched`);
    assert.equal(type === 'spill' ? busy.drops : busy.left, 1, `${type}: nearby brushes do not clean inside the reservation`);
    for (let i = 0; i < 200; i++) tick();
    assert.equal(b.task, null, `${type}: does not repeatedly select the reserved job`);
    assert.equal(b.routeFailures || 0, 0);
    assert.equal(b.generation || 0, 0);
    g.sorterBot.jobs = [];
    for (let i = 0; i < 2400 && g[field].includes(busy); i++) tick();
    assert.ok(!g[field].includes(busy), `${type}: resumes after the sorting area is released`);
    assert.equal(b.generation || 0, 0);
  }
}

// Cargo covering or uncovering a committed mark changes brush reach without breaking the route.
{
  for (const initiallyCovered of [false, true]) {
    const g = solo('bot'), b = out(g.bot, { x: 9, y: 6, state: 'going-to-work', repath: 0 });
    const box = { x: 6, y: 6, layers: [0] };
    const mark = { id: 'moving-cargo', x: 6, y: 6, a: 0, left: 1 };
    g.skidMarks = [mark];
    g.stacks = initiallyCovered ? [box] : [];
    const tick = () => { g.clock += 0.025; stepBot(g, 0.025, 1.15 ** 2 / 50); };
    tick();
    assert.equal(b.task?.covered, initiallyCovered);
    g.stacks = initiallyCovered ? [] : [box];
    tick();
    assert.equal(b.task?.covered, !initiallyCovered, 'refreshes coverage before retrying the route');
    let closest = Infinity;
    for (let i = 0; i < 1200 && g.skidMarks.length; i++) {
      tick();
      closest = Math.min(closest, Math.hypot(b.x - box.x, b.y - box.y));
    }
    assert.equal(g.skidMarks.length, 0, 'cleans at the distance appropriate to the new coverage');
    if (!initiallyCovered) assert.ok(closest >= 1, 'reaches under the new box without driving into it');
    assert.equal(b.routeFailures || 0, 0);
    assert.equal(b.generation || 0, 0);
  }
}

// Inaccessible cleaning jobs cool down before consuming the explosion budget, then retry later.
{
  for (const type of ['spill', 'skid']) {
    const g = solo('bot'), b = out(g.bot, { x: 3, y: 6, state: 'going-to-work', repath: 0 });
    const field = type === 'spill' ? 'oil' : 'skidMarks';
    const blocked = { id: 'inaccessible', x: 12, y: 6, r: 0.163, drops: 1, a: 0, left: 1 };
    g[field] = [blocked];
    g.walls.push({ x: 6, y: 0, w: 1, h: g.h });
    const tick = () => { g.clock += 0.025; stepBot(g, 0.025, 1.15 ** 2 / 50); };
    for (let i = 0; i < 1000 && !b.skip?.[blocked.id]; i++) tick();
    // Spills are reachability-filtered at pick time, so an inaccessible
    // spill is never tasked and needs no skip; skid marks still cool down.
    if (type === 'spill') assert.ok(!b.skip?.[blocked.id], 'spill: inaccessible target is not picked at all');
    else assert.ok(b.skip?.[blocked.id] > g.clock, `${type}: temporarily skips an inaccessible target`);
    assert.equal(b.task, null);
    assert.equal(b.routeFailures || 0, 0, 'an unavailable cleaning target is not a broken bot');
    assert.equal(b.generation || 0, 0);
    const open = { ...blocked, id: 'available', x: b.x, y: b.y };
    g[field].push(open);
    for (let i = 0; i < 600 && g[field].includes(open); i++) tick();
    assert.ok(!g[field].includes(open), `${type}: services another job during the cooldown`);
    assert.ok(g[field].includes(blocked));
    g.walls.pop();
    if (b.skip?.[blocked.id]) g.clock = b.skip[blocked.id];
    for (let i = 0; i < 1600 && g[field].includes(blocked); i++) tick();
    assert.ok(!g[field].includes(blocked), `${type}: retries and cleans after the route opens`);
    assert.equal(b.generation || 0, 0);
  }
}

// Fleeing does not discover work until the following tick, then chooses afresh.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 3, y: 6, state: 'going-to-work', repath: 0 });
  g.zones = []; g.oil = [];
  g.cones = [{ id: 'old', goalId: 'old:0', x: 12, y: 6 }];
  stepConeBot(g, 0.05, []);
  assert.equal(b.task.id, 'old');
  g.cones.push({ id: 'new', goalId: 'new:0', x: 5, y: 6 });
  b.state = 'flee';
  Object.defineProperty(g, 'oil', { configurable: true, get: () => { throw new Error('searched while fleeing'); } });
  stepConeBot(g, 0.05, []);
  assert.equal(b.task, null);
  assert.equal(b.workKey, null);
  assert.equal(b.debugTask, null, 'fleeing clears the active cone task display');
  Object.defineProperty(g, 'oil', { configurable: true, writable: true, value: [] });
  stepConeBot(g, 0.05, []);
  assert.equal(b.task?.id ?? b.seq?.data.id, 'new', 'the old work preference is not retained');
}

{
  const g = solo('bot'), b = out(g.bot, { x: 3, y: 6, state: 'going-to-work', repath: 0 });
  const area = 1.15 ** 2 / 50;
  const spill = { id: 'old', x: 12, y: 6, r: 0.16, drops: 1 };
  g.oil = [spill];
  stepBot(g, 0.05, area);
  const task = b.task, goal = { ...task.goal };
  spill.x += 1;
  g.oil.push({ id: 'near', x: 5, y: 8, r: 0.16, drops: 0.1 });
  for (let i = 0; i < 400 && b.task; i++) {
    g.clock += 0.05;
    stepBot(g, 0.05, area);
    if (b.task) { assert.equal(b.task, task); assert.deepEqual(b.task.goal, goal); }
  }
  assert.equal(b.task, null);
  assert.ok(Math.hypot(b.x - goal.x, b.y - goal.y) < goal.r + 0.12);
  assert.equal(spill.drops, 1, 'a moved spill is not cleaned remotely');
  stepBot(g, 0.05, area);
  assert.ok(b.task, 'the cleaner searches again after rejecting the old job');
}

{
  const g = solo('inspector'), b = out(g.inspector, { x: 3, y: 6, state: 'going-to-work', repath: 0 });
  const zone = { x: 12, y: 6, color: 0, count: 1 };
  const stack = { x: 12, y: 6, layers: [0], rots: [0], pen: [{}] };
  g.zones = [zone]; g.stacks = [stack];
  const stackAt = (z) => g.stacks.find((s) => Math.hypot(s.x - z.x, s.y - z.y) < 0.5);
  stepInspector(g, 0.05, [zone], stackAt, () => false);
  const task = b.task, goal = { ...task.goal };
  g.stacks = [];
  for (let i = 0; i < 400 && b.task; i++) {
    g.clock += 0.05;
    stepInspector(g, 0.05, [], stackAt, () => false);
    if (b.task) { assert.equal(b.task, task); assert.deepEqual(b.task.goal, goal); }
  }
  assert.equal(b.task, null);
  assert.ok(Math.hypot(b.x - goal.x, b.y - goal.y) < 0.35);
  assert.equal(g.inspections.seen.length, 0, 'an absent stack is not photographed');
}

// Level 124: a far area-photo job whose viewpoint plan truncates must not
// starve stack photos. The inspector approaches the area, photographs it,
// and still gets to the pending stack instead of loitering forever.
{
  const g = solo('inspector'), b = out(g.inspector, { x: 31.8, y: 2.9, state: 'going-to-work', repath: 0 });
  const area = { color: 3, x: 0.41, y: 26.27, w: 2.98, h: 1.38 };
  g.w = 44; g.h = 31; g.walls = []; g.rooms = []; g.doors = []; g.areas = [area];
  const stackAt = fillTapeAreas(g, [area]), areaZone = g.zones[0];
  const stackZone = { x: 32.49, y: 1.1, color: 4, count: 1 };
  g.zones.push(stackZone);
  g.stacks.push({ x: stackZone.x, y: stackZone.y, layers: [4], rots: [0], pen: [{ crash: 0, sq: 0 }] });
  scanTapeZone(g, areaZone, stackAt(areaZone));
  g.tapes = [{ key: areaMarkKey(area), ...area, postRevision: 1 }];
  g.inspections.areaPhotos = {};
  Object.assign(g.fl, { x: 43, y: 15, a: 0, speed: 0 });
  const stackKey = `${stackZone.x},${stackZone.y},${stackZone.color}`;
  for (let i = 0; i < 6000 && !(g.inspections.seen.includes(stackKey)
      && g.inspections.areaPhotos[areaMarkKey(area)]); i++) {
    g.clock += 0.05;
    stepInspector(g, 0.05, g.zones, stackAt, () => false);
  }
  assert.ok(g.inspections.areaPhotos[areaMarkKey(area)], 'the far area is approached and photographed');
  assert.ok(g.inspections.seen.includes(stackKey), 'the pending stack is photographed, not starved');
  assert.equal(b.routeFailures, 0, 'approach legs are not route failures');
}

// Stack photos before area photos: the pending stack over its drop point is
// the actionable subject, the area photo the group picture. An unreachable
// stack falls through to the area, a stack completed during area travel
// preempts the trip, and a started scan/pose finishes.
{
  const setup = (pendingStack = true) => {
    const g = solo('inspector'), b = out(g.inspector, { x: 3, y: 6, state: 'going-to-work', repath: 0 });
    const area = { color: 0, x: 5, y: 5, w: 5, h: 2 };
    const stackAt = fillTapeAreas(g, [area]);
    g.areas = [area];
    scanTapeZone(g, g.zones[0], stackAt(g.zones[0]));
    g.tapes = [{ key: areaMarkKey(area), ...area, postRevision: 1 }];
    g.inspections.areaPhotos = {};
    const stackZone = { x: 15, y: 6, color: 1, count: 1 };
    const addStack = () => {
      g.zones.push(stackZone);
      g.stacks.push({ x: stackZone.x, y: stackZone.y, layers: [1], rots: [0], pen: [{ crash: 0, sq: 0 }] });
    };
    if (pendingStack) addStack();
    const step = () => { g.clock += 0.05; stepInspector(g, 0.05, g.zones, stackAt, () => false); };
    return { g, b, area, stackZone, addStack, step };
  };

  { // pick: stack first even though the area is ready and nearer
    const { b, stackZone, step } = setup();
    for (let i = 0; i < 40 && !b.task; i++) step();
    assert.equal(b.task?.type, 'inspect', 'the pending stack is picked before the area photo');
    assert.equal(b.task?.key, `${stackZone.x},${stackZone.y},${stackZone.color}`);
  }

  { // fallthrough: a stack sealed beyond photo-disc reach does not block the area
    const { g, b, step } = setup(false);
    g.w = 30; g.h = 20;
    Object.assign(g.fl, { x: 28, y: 18, speed: 0 });
    const stackZone = { x: 22, y: 10, color: 1, count: 1 };
    g.zones.push(stackZone);
    g.stacks.push({ x: stackZone.x, y: stackZone.y, layers: [1], rots: [0], pen: [{ crash: 0, sq: 0 }] });
    g.walls.push(
      { x: 17.5, y: 5, w: 0.5, h: 10 }, { x: 26, y: 5, w: 0.5, h: 10 },
      { x: 17.5, y: 5, w: 9, h: 0.5 }, { x: 17.5, y: 14.5, w: 9, h: 0.5 });
    for (let i = 0; i < 40 && !b.task; i++) step();
    assert.equal(b.task?.type, 'zone-photo', 'the unreachable stack falls through to the area photo');
    for (let i = 0; i < 20; i++) step();
    assert.equal(b.task?.type, 'zone-photo', 'the same unreachable stack does not cancel the area trip');
  }

  { // interrupt: a stack completed during area travel (or an approach leg) preempts
    for (const approach of [false, true]) {
      const { b, addStack, step } = setup(false);
      for (let i = 0; i < 40 && !b.task; i++) step();
      assert.equal(b.task?.type, 'zone-photo', 'the area trip starts with no stack pending');
      if (approach) {
        b.task.approach = true;
        b.task.goal = { x: b.x + 4, y: b.y };
        b.path = [{ x: b.x + 4, y: b.y }];
      }
      addStack();
      for (let i = 0; i < 20 && b.task?.type !== 'inspect'; i++) step();
      assert.equal(b.task?.type, 'inspect',
        `a newly completed stack preempts area ${approach ? 'approach' : 'travel'}`);
    }
  }

  { // finish: a started scan, or standing at the viewpoint posing, completes
    for (const started of ['scan', 'pose']) {
      const { g, b, addStack, step } = setup(false);
      for (let i = 0; i < 40 && !b.task; i++) step();
      assert.equal(b.task?.type, 'zone-photo');
      Object.assign(b, { x: b.task.goal.x, y: b.task.goal.y, path: [], repath: 1e9 });
      b.a = Math.atan2(b.task.center.y - b.y, b.task.center.x - b.x);
      b.task.approach = false;
      if (started === 'scan') { b.task.photoScanStartedAt = g.clock; b.shooting = 0.5; }
      addStack();
      for (let i = 0; i < 5; i++) step();
      assert.equal(b.task?.type, 'zone-photo', `a started ${started} finishes despite the pending stack`);
    }
  }
}


// Truck portrait: lowest priority, 20 s still, 40 s cooldown, latest four.
{
  const setup = () => {
    const g = solo('inspector'), b = out(g.inspector, { x: 3, y: 6, state: 'loiter', repath: 0 });
    Object.assign(g.fl, { x: 10, y: 6, a: 0, speed: 0 });
    g.trucks[0].input = {};
    const step = (dt = 0.05) => { g.clock += dt; stepInspector(g, dt, g.zones, () => null, () => false); };
    return { g, b, step };
  };

  { // idle threshold, completion, caption, gallery, cooldown cadence
    const { g, b, step } = setup();
    g.inspections.truckPhotos = [0, 1, 2, 3].map((n) => ({ n: -4 + n, t: -4 + n, truckPhoto: true, caption: 'OLD' }));
    for (let i = 0; i < TRUCK_PHOTO_IDLE_SECS - 1; i++) step(1);
    assert.equal(b.task, null, 'no truck job before 20 s still');
    assert.equal(findTruckPhotoJobs(g, b).length, 0);
    step(1);
    assert.equal(b.task?.type, 'truck-photo', '20 s still generates the lowest-priority job');
    for (let i = 0; i < 2000 && g.inspections.truckPhotos.at(-1)?.caption === 'OLD'; i++) step();
    const photo = g.inspections.truckPhotos.at(-1);
    assert.equal(TRUCK_PHOTO_CAPTIONS.length, 12, 'four originals plus eight fangirl captions');
    assert.equal(new Set(TRUCK_PHOTO_CAPTIONS).size, TRUCK_PHOTO_CAPTIONS.length, 'captions are unique');
    assert.ok(TRUCK_PHOTO_CAPTIONS.every((c) => typeof c === 'string' && c.length > 0), 'caption pool is dense');
    assert.equal(photo.caption, TRUCK_PHOTO_CAPTIONS[4], 'first portrait is seeded by level, not always caption zero');
    assert.equal(g.photo, photo, 'the portrait pops up like other inspector photos');
    assert.equal(g.inspections.truckPhotos.length, 4, 'only the latest four truck photos are kept');
    assert.ok(endPhotos(g).includes(photo), 'truck portraits join the end gallery');
    const takenAt = photo.t;
    for (let i = 0; i < TRUCK_PHOTO_COOLDOWN_SECS - 1; i++) step(1);
    assert.equal(b.task, null, 'cooldown holds the next portrait back');
    for (let i = 0; i < 10 && !b.task; i++) step(1);
    assert.equal(b.task?.type, 'truck-photo', 'a still truck earns another portrait after cooldown');
    assert.ok(g.clock - takenAt >= TRUCK_PHOTO_COOLDOWN_SECS - 1e-9, 'about once a minute while parked');
    assert.equal(b.task.poseSeed, 5, 'the next portrait rotates camera/pose seed');
    b.truckPhotoSerial = 0; // a replaced inspector must not restart rotation
    for (let i = 0; i < 2000 && g.inspections.truckPhotos.at(-1) === photo; i++) step();
    const second = g.inspections.truckPhotos.at(-1);
    assert.notEqual(second, photo, 'second portrait completes');
    assert.equal(second.caption, TRUCK_PHOTO_CAPTIONS[5], 'consecutive portraits rotate captions');
    assert.notEqual(second.caption, photo.caption, 'consecutive captions differ');
    assert.equal(g.inspections.truckPhotoSerial, 6, 'serial persists in inspections, not on the bot');
  }

  { // stack and area jobs both outrank the truck portrait
    const { g, b, step } = setup();
    b.truckPhotoIdle = { 0: TRUCK_PHOTO_IDLE_SECS };
    const zone = { x: 15, y: 6, color: 1, count: 1 };
    g.zones = [zone];
    g.stacks = [{ x: zone.x, y: zone.y, layers: [1], rots: [0], pen: [{ crash: 0, sq: 0 }] }];
    const stackAt = (z) => g.stacks.find((s) => s.x === z.x && s.y === z.y);
    g.clock += 0.05; stepInspector(g, 0.05, g.zones, stackAt, () => false);
    assert.equal(b.task?.type, 'inspect', 'a pending stack is picked before the truck portrait');
    // A stack completed during truck travel preempts the trip.
    const again = setup();
    again.b.truckPhotoIdle = { 0: TRUCK_PHOTO_IDLE_SECS };
    again.step();
    assert.equal(again.b.task?.type, 'truck-photo');
    again.g.zones = [zone]; again.g.stacks = g.stacks;
    for (let i = 0; i < 20 && again.b.task?.type !== 'inspect'; i++) {
      again.g.clock += 0.05;
      stepInspector(again.g, 0.05, again.g.zones, stackAt, () => false);
    }
    assert.equal(again.b.task?.type, 'inspect', 'a real job interrupts truck-photo travel');
  }

  { // idle bots join the pose through the area-photo machinery
    const g = solo('inspector', 'bot');
    Object.assign(g.fl, { x: 10, y: 6, a: 0, speed: 0 });
    const key = 'truck-photo:0';
    g.inspector.task = { type: 'truck-photo', key, truckId: 0, center: { x: 9.2, y: 6 },
      area: { x: 7.5, y: 4.3, w: 3.4, h: 3.4 }, goal: { x: 13, y: 6 }, poseSeed: 0 };
    out(g.bot, { x: 8, y: 8, state: 'loiter', repath: 0 });
    g.clock += 0.05; stepLoiter(g, g.bot, 0.05);
    assert.equal(g.bot.tapeFollowArea, key, 'an idle bot poses with the truck');
    // Regression: every pose spot beside the truck is inside the parking
    // truck clearance, so posers used to get no goal and never move.
    assert.ok(g.bot.photoPoseGoal, 'the poser gets a spot beside the truck');
    for (let i = 0; i < 400 && Math.hypot(g.bot.x - g.bot.photoPoseGoal.x, g.bot.y - g.bot.photoPoseGoal.y) >= 0.2; i++) {
      g.clock += 0.05; stepLoiter(g, g.bot, 0.05);
    }
    assert.ok(Math.hypot(g.bot.x - g.bot.photoPoseGoal.x, g.bot.y - g.bot.photoPoseGoal.y) < 0.2,
      'the poser reaches its spot beside the truck');
  }

  { // a poser far across the map is recruited, not gated at twelve tiles
    const g = solo('inspector', 'bot');
    Object.assign(g.fl, { x: 10, y: 6, a: 0, speed: 0 });
    const key = 'truck-photo:0';
    g.inspector.task = { type: 'truck-photo', key, truckId: 0, center: { x: 9.2, y: 6 },
      area: { x: 7.5, y: 4.3, w: 3.4, h: 3.4 }, goal: { x: 13, y: 6 }, poseSeed: 0 };
    out(g.bot, { x: 1, y: 11, state: 'loiter', repath: 0 });
    g.clock += 0.05; stepLoiter(g, g.bot, 0.05);
    assert.ok(g.bot.photoPoseGoal && g.bot.path.length,
      'a distant idle bot routes to the portrait');
  }

  { // feedback 154754bf: posers stood on the area-photo ring, outside the
    // 1.6-tile portrait frame, and the cone bot got no goal at all. Close
    // frame-aware spots beside/in front of the truck fix both.
    const g = solo('inspector', 'bot', 'coneBot');
    const center = { x: 9.47, y: 5.128 }, camera = { x: 5.375, y: 3.625 };
    Object.assign(g.fl, { x: center.x + 0.775, y: center.y, a: 0, speed: 0 });
    g.stacks = [{ x: 6.28, y: 6.34, layers: [1], rots: [0], pen: [{ crash: 0, sq: 0 }] }];
    const key = 'truck-photo:0';
    g.inspector.task = { type: 'truck-photo', key, truckId: 0, center,
      area: { x: center.x - 1.7, y: center.y - 1.7, w: 3.4, h: 3.4 }, goal: camera, poseSeed: 0 };
    assert.equal(truckPoseInFrame(g, { x: 7.875, y: 2.375 }), false,
      'the old ring spot projects outside the portrait frame');
    out(g.bot, { x: 7.875, y: 2.375, state: 'loiter', repath: 0 });
    out(g.coneBot, { x: 5.375, y: 10.625, state: 'loiter', repath: 0 });
    for (const bot of [g.bot, g.coneBot]) {
      g.clock += 0.05; stepLoiter(g, bot, 0.05);
      assert.ok(bot.photoPoseGoal, 'every poser gets a close pose goal');
      assert.ok(truckPoseInFrame(g, bot.photoPoseGoal), 'the pose goal is inside the frame');
      assert.ok(Math.hypot(bot.photoPoseGoal.x - center.x, bot.photoPoseGoal.y - center.y) < 1.9,
        'the poser stands close to the truck, obscuring it if need be');
    }
    // Level 149: pose spots inside the nav grid's truck margin made every
    // search explore to its 8000-node cap, repeated each retry second.
    // A still-valid pose path is not replanned on the retry tick.
    const path = g.bot.path;
    g.bot.repath = 0; g.clock += 0.05; stepLoiter(g, g.bot, 0.05);
    assert.equal(g.bot.path, path, 'a valid pose path is kept, not replanned every second');
  }

  { // a failed truck-pose search is cached, not retried every second
    const g = solo('inspector', 'bot');
    g.w = 60; g.h = 40;
    const center = { x: g.w - 3, y: g.h - 3 };
    Object.assign(g.fl, { x: center.x + 0.775, y: center.y, a: 0, speed: 0 });
    const key = 'truck-photo:0';
    g.inspector.task = { type: 'truck-photo', key, truckId: 0, center,
      area: { x: center.x - 1.7, y: center.y - 1.7, w: 3.4, h: 3.4 },
      goal: { x: center.x + 3, y: center.y }, poseSeed: 0 };
    out(g.inspector, { x: center.x + 3, y: center.y, state: 'working' });
    out(g.bot, { x: 1, y: 1, state: 'loiter', repath: 0 });
    g.clock += 0.05; stepLoiter(g, g.bot, 0.05);
    assert.equal(g.bot.photoPoseGoal, null, 'an out-of-reach poser gets no goal');
    const until = Object.values(g.bot.truckPoseFails || {})[0];
    assert.ok(until > g.clock, 'the failed pose search is cached');
    g.bot.repath = 0; g.clock += 0.05; stepLoiter(g, g.bot, 0.05);
    assert.equal(Object.values(g.bot.truckPoseFails)[0], until,
      'the cached failure is not re-searched on the next retry');
  }

  { // the portrait waits far longer for posers than an area photo does
    assert.ok(TRUCK_PHOTO_MAX_SECS > AREA_MAX_SECS, 'truck portraits get a longer pose wait');
    assert.ok(TRUCK_PHOTO_POSE_ROUTE > 2, 'truck posers count from farther away');
    const poseWait = () => {
      const g = solo('inspector', 'bot'), key = 'truck-photo:0';
      Object.assign(g.fl, { x: 10, y: 6, a: 0, speed: 0 });
      g.trucks[0].input = {};
      out(g.inspector, { x: 13, y: 6, a: Math.PI, state: 'working', shooting: 0,
        task: { type: 'truck-photo', key, truckId: 0, center: { x: 9.225, y: 6 },
          area: { x: 7.525, y: 4.3, w: 3.4, h: 3.4 }, target: { x: 9.225, y: 6 },
          goal: { x: 13, y: 6 }, poseSeed: 0 },
        job: { key, phase: 'truck-photo', truckId: 0 } });
      // Six route tiles from its pose: too far to hold an area photo, but a
      // truck portrait waits for this bot.
      out(g.bot, { x: 0.375, y: 8.375, state: 'loiter', tapeFollowArea: key,
        photoPoseArea: key, photoPoseView: { x: 13, y: 6 },
        photoPoseGoal: { x: 6.375, y: 8.375 }, path: [{ x: 6.375, y: 8.375 }] });
      const step = (dt = 0.05) => {
        g.clock += dt;
        stepInspector(g, dt, g.zones, () => null, () => false);
      };
      return { g, step };
    };
    { // a distant poser holds the portrait past the area-photo cap, to its own cap
      const { g, step } = poseWait();
      for (let i = 0; i < AREA_MAX_SECS / 0.05; i++) step();
      assert.equal(g.inspections.truckPhotos?.length || 0, 0,
        'a poser six route tiles away holds the portrait past five seconds');
      for (let i = 0; i < (TRUCK_PHOTO_MAX_SECS - AREA_MAX_SECS) / 0.05 + 2
        && !g.inspections.truckPhotos?.length; i++) step();
      assert.equal(g.inspections.truckPhotos?.length, 1, 'the portrait is eventually taken');
      assert.ok(Math.abs(g.inspections.truckPhotos[0].t - TRUCK_PHOTO_MAX_SECS) < 0.1,
        'the longer wait still ends at its cap');
    }
    { // fewer than two posers in place: hold for a busy bot that may join
      const g = solo('inspector', 'bot', 'coneBot'), key = 'truck-photo:0';
      Object.assign(g.fl, { x: 10, y: 6, a: 0, speed: 0 });
      g.trucks[0].input = {};
      out(g.inspector, { x: 13, y: 6, a: Math.PI, state: 'working', shooting: 0,
        task: { type: 'truck-photo', key, truckId: 0, center: { x: 9.225, y: 6 },
          area: { x: 7.525, y: 4.3, w: 3.4, h: 3.4 }, target: { x: 9.225, y: 6 },
          goal: { x: 13, y: 6 }, poseSeed: 0 },
        job: { key, phase: 'truck-photo', truckId: 0 } });
      out(g.bot, { x: 11.9, y: 4.2, state: 'loiter', tapeFollowArea: key,
        photoPoseArea: key, photoPoseView: { x: 13, y: 6 },
        photoPoseGoal: { x: 11.9, y: 4.2 }, path: [],
        a: Math.atan2(6 - 4.2, 13 - 11.9) + Math.PI / 6 });
      out(g.coneBot, { x: 3, y: 3, state: 'working' });
      const step = (dt = 0.05) => {
        g.clock += dt;
        stepInspector(g, dt, g.zones, () => null, () => false);
      };
      for (let i = 0; i < (AREA_SECS + 1) / 0.05; i++) step();
      assert.equal(g.inspections.truckPhotos?.length || 0, 0,
        'one poser in place holds the portrait for a second to join');
      for (let i = 0; i < TRUCK_PHOTO_MAX_SECS / 0.05 && !g.inspections.truckPhotos?.length; i++) step();
      assert.equal(g.inspections.truckPhotos?.length, 1,
        'the joiner wait still ends at the cap');
    }
    { // arriving and facing the Inspector releases the portrait early
      const { g, step } = poseWait();
      for (let i = 0; i < AREA_MAX_SECS / 0.05; i++) step();
      Object.assign(g.bot, { x: 6.375, y: 8.375, path: [],
        a: Math.atan2(6 - 8.375, 13 - 6.375) - Math.PI / 6 });
      step();
      assert.equal(g.inspections.truckPhotos?.length, 1,
        'the portrait is taken as soon as the poser is ready');
      assert.ok(g.inspections.truckPhotos[0].t < TRUCK_PHOTO_MAX_SECS,
        'a ready poser does not wait out the cap');
    }
  }

  { // summon: fewer than two bots out calls the cleaner, then the cone bot
    const summonSetup = (...kinds) => {
      const g = solo('inspector', 'bot', 'coneBot', ...kinds);
      out(g.inspector, { x: 3, y: 6, state: 'loiter', repath: 0 });
      Object.assign(g.fl, { x: 10, y: 6, a: 0, speed: 0 });
      g.trucks[0].input = {};
      g.inspector.truckPhotoIdle = { 0: TRUCK_PHOTO_IDLE_SECS };
      const step = (dt = 0.05) => {
        g.clock += dt;
        stepInspector(g, dt, g.zones, () => null, () => false);
      };
      return { g, step };
    };
    { // nobody out: both are summoned at pick time, and both emerge
      const { g, step } = summonSetup();
      assert.equal(g.bot.show, 0, 'the cleaner starts hidden on a clean map');
      assert.equal(g.coneBot.show, 0, 'the cone bot starts hidden too');
      step();
      assert.equal(g.inspector.task?.type, 'truck-photo');
      assert.ok(g.bot.debugSpawn, 'the cleaner is summoned for the portrait');
      assert.ok(g.coneBot.debugSpawn, 'the cone bot is summoned second');
      for (let i = 0; i < 400 && (g.bot.show < 1 || g.coneBot.show < 1); i++) {
        g.clock += 0.05;
        stepBot(g, 0.05, OIL_DROP_AREA);
        stepConeBot(g, 0.05, [], () => null);
      }
      assert.equal(g.bot.show, 1, 'the summoned cleaner emerges');
      assert.equal(g.coneBot.show, 1, 'the summoned cone bot emerges');
    }
    { // one bot already out: only the cleaner is called, to reach two
      const { g, step } = summonSetup('tapeBot');
      out(g.tapeBot, { x: 3, y: 10, state: 'loiter' });
      step();
      assert.equal(g.inspector.task?.type, 'truck-photo');
      assert.ok(g.bot.debugSpawn, 'one more bot is summoned to reach two out');
      assert.ok(!g.coneBot.debugSpawn, 'the cone bot is not summoned past two');
    }
    { // two bots already out: nobody is summoned
      const { g, step } = summonSetup('tapeBot', 'fixBot');
      out(g.tapeBot, { x: 3, y: 10, state: 'loiter' });
      out(g.fixBot, { x: 3, y: 3, state: 'loiter' });
      step();
      assert.equal(g.inspector.task?.type, 'truck-photo');
      assert.ok(!g.bot.debugSpawn && !g.coneBot.debugSpawn,
        'two bots out is enough; the hatch stays shut');
    }
    { // oil waiting claims the cleaner: it is not summoned, the cone bot is
      const { g, step } = summonSetup();
      g.oil = [{ id: 1, x: 5, y: 5, r: 0.3, drops: 5 }];
      step();
      assert.equal(g.inspector.task?.type, 'truck-photo');
      assert.ok(!g.bot.debugSpawn, 'oil work guards the cleaner from summoning');
      assert.ok(g.coneBot.debugSpawn, 'the cone bot is still summoned');
    }
    { // a known cone placement guards the cone bot; the cleaner still comes
      const { g, step } = summonSetup();
      g.coneBot.coneStatus = { 'zone:1': { status: 'blocked', x: 5, y: 5 } };
      step();
      assert.equal(g.inspector.task?.type, 'truck-photo');
      assert.ok(g.bot.debugSpawn, 'the cleaner is summoned');
      assert.ok(!g.coneBot.debugSpawn,
        'cone placement work guards the cone bot from summoning');
    }
    { // the hold counts a summoned bot still in the hatch as a potential poser
      const g = solo('inspector', 'bot'), key = 'truck-photo:0';
      Object.assign(g.fl, { x: 10, y: 6, a: 0, speed: 0 });
      g.trucks[0].input = {};
      out(g.inspector, { x: 13, y: 6, a: Math.PI, state: 'working', shooting: 0,
        task: { type: 'truck-photo', key, truckId: 0, center: { x: 9.225, y: 6 },
          area: { x: 7.525, y: 4.3, w: 3.4, h: 3.4 }, target: { x: 9.225, y: 6 },
          goal: { x: 13, y: 6 }, poseSeed: 0 },
        job: { key, phase: 'truck-photo', truckId: 0 } });
      g.bot.debugSpawn = true; // summoned, not yet emerged
      const step = (dt = 0.05) => {
        g.clock += dt;
        stepInspector(g, dt, g.zones, () => null, () => false);
      };
      for (let i = 0; i < (AREA_SECS + 1) / 0.05; i++) step();
      assert.equal(g.inspections.truckPhotos?.length || 0, 0,
        'a summoned poser still emerging holds the portrait');
      for (let i = 0; i < TRUCK_PHOTO_MAX_SECS / 0.05 && !g.inspections.truckPhotos?.length; i++) step();
      assert.equal(g.inspections.truckPhotos?.length, 1,
        'the summoned-poser wait still ends at the cap');
    }
  }

  { // driver turn: eases toward the Inspector during the scan, clamped,
    // released with the task, and baked into the captured scene only
    const { g, b, step } = setup();
    b.truckPhotoIdle = { 0: TRUCK_PHOTO_IDLE_SECS };
    g.truck.cameraLook = { yaw: 0.3, pitch: 0.1, autoHead: false };
    step();
    assert.equal(b.task?.type, 'truck-photo');
    assert.equal(truckPhotoDriverTurn(g, 0), null,
      'no turn while the Inspector is still travelling');
    // Park the Inspector behind the truck: the turn clamps at 120 degrees.
    Object.assign(b, { x: 4, y: 6, a: 0, path: [], repath: 1e9, shooting: 0 });
    b.task.goal = { x: 4, y: 6 };
    b.task.approach = false;
    b.task.photoScanStartedAt = g.clock;
    let turn = truckPhotoDriverTurn(g, 0);
    assert.ok(turn && Math.abs(Math.abs(turn.targetYaw) - TRUCK_PHOTO_DRIVER_TURN_MAX) < 1e-9,
      'a viewpoint behind the truck clamps the head turn');
    assert.equal(turn.ease, 0, 'the turn eases in from scan start');
    g.clock += TRUCK_PHOTO_DRIVER_TURN_SECS / 2;
    turn = truckPhotoDriverTurn(g, 0);
    assert.ok(Math.abs(turn.ease - 0.5) < 1e-9, 'halfway through the ease at half time');
    g.clock += TRUCK_PHOTO_DRIVER_TURN_SECS;
    assert.equal(truckPhotoDriverTurn(g, 0).ease, 1, 'the turn completes');
    assert.equal(truckPhotoDriverTurn(g, 99), null, 'only the subject driver turns');
    // Finish the portrait: the scene bakes the turn, the live synced
    // cameraLook is never overwritten, and the flash releases the pose.
    for (let i = 0; i < 2000 && !g.inspections.truckPhotos?.length; i++) step();
    const photo = g.inspections.truckPhotos.at(-1);
    assert.ok(photo, 'the portrait is taken');
    const baked = photo.scene.state.trucks.find((t) => t.id === 0).cameraLook;
    assert.ok(Math.abs(Math.abs(baked.yaw) - TRUCK_PHOTO_DRIVER_TURN_MAX) < 1e-9
      && baked.pitch === 0 && baked.autoHead === false,
      'the captured scene bakes the clamped driver turn');
    assert.deepEqual(g.truck.cameraLook, { yaw: 0.3, pitch: 0.1, autoHead: false },
      'the live synced cameraLook is not overwritten');
    assert.equal(truckPhotoDriverTurn(g, 0), null, 'the flash releases the turn');
    assert.equal(photo.scene.state.inspector.task, undefined,
      'the scene carries no task to re-derive the turn from');
  }
}

// Level 125: an area in a pocket at the south map edge (wall north, wall
// east) where only a far angle at full ring radius has a clear viewpoint.
// Ring size is tried before angle, so the full-radius viewpoint wins over
// the shrunk ring at the inspector's base angle inside the pocket, which
// used to shoot at dist/frameRadius 0.41.
{
  const g = solo('inspector'), b = out(g.inspector, { x: 14.375, y: 2.375, state: 'going-to-work', repath: 0 });
  const area = { color: 1, x: 13.89, y: 0.41, w: 2.98, h: 1.38 };
  g.w = 24; g.h = 18; g.rooms = []; g.doors = []; g.areas = [area];
  g.walls = [
    { x: -3, y: -3, w: 30, h: 3 }, { x: -3, y: 0, w: 3, h: 18 },
    { x: 24, y: 0, w: 3, h: 18 }, { x: -3, y: 18, w: 30, h: 3 },
    { x: 12.6, y: 3.4, w: 8, h: 1 }, { x: 20.6, y: 0, w: 1, h: 15.5 },
  ];
  const stackAt = fillTapeAreas(g, [area]);
  scanTapeZone(g, g.zones[0], stackAt(g.zones[0]));
  g.tapes = [{ key: areaMarkKey(area), ...area, postRevision: 1 }];
  g.inspections.areaPhotos = {};
  Object.assign(g.fl, { x: 22.5, y: 16.5, a: 0, speed: 0 });
  const center = { x: area.x + area.w / 2, y: area.y + area.h / 2 };
  const radius = Math.hypot(area.w / 2 + 0.3 + BOT_R, area.h / 2 + 0.3 + BOT_R) + 4.5;
  for (let i = 0; i < 40 && !b.task; i++) {
    g.clock += 0.05;
    stepInspector(g, 0.05, g.zones, stackAt, () => false);
  }
  assert.equal(b.task?.type, 'zone-photo', 'the pocket area gets a photo task');
  assert.ok(Math.hypot(b.task.goal.x - center.x, b.task.goal.y - center.y) > radius - 1,
    'the viewpoint is on the full ring, not the shrunk ring at the base angle');
  assert.ok(b.task.goal.x < center.x - 4, 'the full-radius viewpoint is the clear one to the west');
  for (let i = 0; i < 6000 && !g.inspections.areaPhotos[areaMarkKey(area)]; i++) {
    g.clock += 0.05;
    stepInspector(g, 0.05, g.zones, stackAt, () => false);
  }
  const photo = g.inspections.areaPhotos[areaMarkKey(area)];
  assert.ok(photo && photo.dist >= photo.frameRadius, 'the pocket area photo frames the whole area');
  assert.equal(b.routeFailures, 0, 'the full-radius viewpoint is not a route failure');
}

// Level 126: a door approach leg ended in the 1-tile wall band between
// rooms, where roomAtPoint is -1 and roomWaypoint returned null. The pick
// fell back to a partial viewpoint route back into the previous room, the
// door existed again there, and the inspector ping-ponged between the two
// approach goals forever without taking the last area photo. Geometry
// mirrors the level: area in the south-west room, inspector starting in
// the band north of the south-east room, route NE -> NW -> SW.
{
  const g = solo('inspector'), b = out(g.inspector, { x: 22.38, y: 14.13, state: 'going-to-work', repath: 0 });
  const area = { color: 5, x: 8.28, y: 15.3, w: 1.38, h: 2.53 };
  g.w = 44; g.h = 31; g.areas = [area];
  g.rooms = [
    { x: 16, y: 0, w: 16, h: 14 }, { x: 0, y: 0, w: 15, h: 13 },
    { x: 0, y: 14, w: 15, h: 12.6 }, { x: 16, y: 15, w: 16, h: 7.2 },
  ];
  g.doors = [{ x: 22, y: 14, w: 2, h: 1 }, { x: 15, y: 5, w: 1, h: 2 }, { x: 7, y: 13, w: 2, h: 1 }];
  g.walls = [
    { x: -3, y: -3, w: 50, h: 3 }, { x: -3, y: 0, w: 3, h: 31 },
    { x: 44, y: 0, w: 3, h: 31 }, { x: -3, y: 31, w: 50, h: 3 },
    { x: 15, y: 0, w: 1, h: 5 }, { x: 15, y: 7, w: 1, h: 19.6 },
    { x: 16, y: 14, w: 6, h: 1 }, { x: 24, y: 14, w: 8, h: 1 },
    { x: 0, y: 13, w: 7, h: 1 }, { x: 9, y: 13, w: 6, h: 1 },
    { x: 16, y: 22.2, w: 16, h: 1 }, { x: 0, y: 26.6, w: 15, h: 1 },
    { x: 32, y: 0, w: 1, h: 22.2 },
  ];
  const stackAt = fillTapeAreas(g, [area]);
  scanTapeZone(g, g.zones[0], stackAt(g.zones[0]));
  g.tapes = [{ key: areaMarkKey(area), ...area, postRevision: 1 }];
  g.inspections.areaPhotos = {};
  Object.assign(g.fl, { x: 30, y: 2, a: 0, speed: 0 });
  for (let i = 0; i < 6000 && !g.inspections.areaPhotos[areaMarkKey(area)]; i++) {
    g.clock += 0.05;
    stepInspector(g, 0.05, g.zones, stackAt, () => false);
  }
  assert.ok(g.inspections.areaPhotos[areaMarkKey(area)],
    'the inspector leaves the wall band and photographs the far area instead of ping-ponging');
  assert.equal(b.routeFailures, 0, 'band approach legs are not route failures');
  const center = { x: area.x + area.w / 2, y: area.y + area.h / 2 };
  const door = roomWaypoint(g, { x: 22.38, y: 14.13 }, center);
  assert.ok(door && door.x < 16, 'a point in the wall band resolves to the nearest room and routes onward');
  assert.equal(roomWaypoint(g, { x: 20, y: 7 }, { x: 24, y: 7 }), null, 'same-room goals still get no door');
}

// Level 129: the last area photo was taken from north through the row of
// stacks in front of the barrel area — every sample point blocked, photo
// still ok. The pick measured sight against walls only, and the shoot never
// revalidated. Now the pick rejects obscured viewpoints, the shoot aborts
// and re-picks when the sight is blocked, and starvation eventually accepts
// the least-bad viewpoint instead of waiting forever.
{
  const setup = () => {
    const g = solo('inspector'), b = out(g.inspector, { x: 4.625, y: 13.875, state: 'going-to-work', repath: 0 });
    const area = { color: 6, x: 1.26, y: 6.81, w: 2.73, h: 1.38 };
    g.w = 16; g.h = 18; g.rooms = []; g.doors = []; g.areas = [area];
    g.walls = [
      { x: -3, y: -3, w: 22, h: 3 }, { x: -3, y: 0, w: 3, h: 18 },
      { x: 16, y: 0, w: 3, h: 18 }, { x: -3, y: 18, w: 22, h: 3 },
    ];
    const stackAt = fillTapeAreas(g, [area]);
    scanTapeZone(g, g.zones[0], stackAt(g.zones[0]));
    g.tapes = [{ key: areaMarkKey(area), ...area, postRevision: 1 }];
    g.inspections.areaPhotos = {};
    // The colour-1 row between the north viewpoint and the barrels.
    g.stacks.push(
      { x: 2.64, y: 11.56, layers: [1, 1], rots: [0, 0], pen: [{ crash: 0, sq: 0 }, { crash: 0, sq: 0 }] },
      { x: 4.25, y: 11.66, layers: [1], rots: [0], pen: [{ crash: 0, sq: 0 }] },
    );
    Object.assign(g.fl, { x: 14, y: 16, a: 0, speed: 0 });
    return { g, b, area, stackAt };
  };
  const step = ({ g, stackAt }) => {
    g.clock += 0.05;
    stepInspector(g, 0.05, g.zones, stackAt, () => false);
  };

  // Pick + travel: the photo is taken from a clear side, not through the row.
  {
    const ctx = setup(), { g, b, area } = ctx;
    for (let i = 0; i < 6000 && !g.inspections.areaPhotos[areaMarkKey(area)]; i++) step(ctx);
    assert.ok(g.inspections.areaPhotos[areaMarkKey(area)], 'the barrel area is photographed');
    assert.ok(b.x > 5, `the photo is taken from the clear east side, not through the row (x=${b.x})`);
    assert.equal(b.routeFailures, 0, 'obscured viewpoints are not route failures');
  }

  // Shoot revalidation: already standing at the blocked north goal when the
  // scan finishes, the inspector aborts instead of photographing the row,
  // then re-picks and shoots clean once the transient blockage clears.
  {
    const ctx = setup(), { g, b, area } = ctx, key = areaMarkKey(area);
    const center = { x: area.x + area.w / 2, y: area.y + area.h / 2 };
    Object.assign(b, { state: 'working', shooting: 0, repath: 1e9,
      task: { type: 'zone-photo', key, area, zones: g.zones, center, target: center, goal: { x: b.x, y: b.y } },
      job: { key, area, phase: 'zone-photo' } });
    for (let i = 0; i < 200 && b.task; i++) step(ctx);
    assert.equal(g.inspections.areaPhotos[key], undefined, 'no photo is taken through the blocking row');
    assert.equal(b.photoObscured?.[key], 1, 'the obscured abort is counted');
    g.stacks = g.stacks.filter((s) => s.y < 10); // the row is moved away
    b.repath = 0;
    for (let i = 0; i < 6000 && !g.inspections.areaPhotos[key]; i++) step(ctx);
    assert.ok(g.inspections.areaPhotos[key], 'the photo is taken once the blockage clears');
  }

  // Starvation: every side blocked, the least-bad viewpoint is eventually
  // accepted and the photo taken rather than waited on forever.
  {
    const ctx = setup(), { g, b, area } = ctx, key = areaMarkKey(area);
    for (const [x, y] of [[2.6, 3.9], [6.6, 7.5], [2.6, 11.56], [-0.5, 7.5]])
      g.stacks.push({ x, y, layers: [1, 1, 1], rots: [0, 0, 0],
        pen: [{ crash: 0, sq: 0 }, { crash: 0, sq: 0 }, { crash: 0, sq: 0 }] });
    b.photoObscured = { [key]: PHOTO_OBSCURED_MAX_ATTEMPTS };
    for (let i = 0; i < 6000 && !g.inspections.areaPhotos[key]; i++) step(ctx);
    assert.ok(g.inspections.areaPhotos[key], 'starvation accepts the least-bad viewpoint');
  }

  // Level 2: a parked truck broadside between lens and area filled the
  // frame with one solid colour. Trucks are sight obstacles now, and a
  // truck blockage never counts toward (or is accepted by) starvation.
  {
    const ctx = setup(), { g, b, area } = ctx, key = areaMarkKey(area);
    const center = { x: area.x + area.w / 2, y: area.y + area.h / 2 };
    g.stacks = g.stacks.filter((s) => s.y < 10); // no stack row, only the truck
    Object.assign(g.fl, { x: center.x + 0.775, y: 10.5, a: 0, speed: 0 });
    b.photoObscured = { [key]: PHOTO_OBSCURED_MAX_ATTEMPTS };
    Object.assign(b, { state: 'working', shooting: 0, repath: 1e9,
      task: { type: 'zone-photo', key, area, zones: g.zones, center, target: center, goal: { x: b.x, y: b.y } },
      job: { key, area, phase: 'zone-photo' } });
    for (let i = 0; i < 200 && b.task; i++) step(ctx);
    assert.equal(g.inspections.areaPhotos[key], undefined,
      'no area photo is taken through a parked truck, even when starved');
    assert.equal(b.photoObscured?.[key], PHOTO_OBSCURED_MAX_ATTEMPTS,
      'a truck blockage does not count toward starvation');
    Object.assign(g.fl, { x: 14, y: 16 }); // the truck moves away
    b.repath = 0;
    for (let i = 0; i < 6000 && !g.inspections.areaPhotos[key]; i++) step(ctx);
    assert.ok(g.inspections.areaPhotos[key], 'the area photo is taken once the truck moves');
  }
}

// Level 126: the stack pick ran a score-only Dijkstra over the whole
// reachable map per pending job (scoreBound cost * 0.02 cannot break before
// maxCost), 33944 nodes and 133 ms for two adjacent zones. The viewpoint is
// now chosen from the photo disc and routed to with A*, adjacent zones are
// planned once per cluster, and both stacks are still photographed.
{
  const g = solo('inspector'), b = out(g.inspector, { x: 40, y: 28, state: 'going-to-work', repath: 0 });
  g.w = 44; g.h = 31; g.walls = []; g.rooms = []; g.doors = []; g.areas = [];
  const zones = [{ x: 2.7, y: 5.1, color: 0, count: 1 }, { x: 1.1, y: 5.1, color: 0, count: 1 }];
  g.zones = zones;
  g.stacks = zones.map((z) => ({ x: z.x, y: z.y, layers: [0], rots: [0], pen: [{ crash: 0, sq: 0 }] }));
  const stackAt = (z) => g.stacks.find((s) => Math.hypot(s.x - z.x, s.y - z.y) < 0.5);
  Object.assign(g.fl, { x: 43, y: 2, a: 0, speed: 0 });
  for (let i = 0; i < 40 && !b.task; i++) {
    g.clock += 0.05;
    stepInspector(g, 0.05, g.zones, stackAt, () => false);
  }
  assert.equal(b.task?.key, '2.7,5.1,0', 'the nearest zone of the far cluster is picked first');
  const goalDist = Math.hypot(b.task.goal.x - 2.7, b.task.goal.y - 5.1);
  assert.ok(goalDist > 1 && goalDist < 3.5, 'the viewpoint sits in the photo disc at a sane clearance');
  for (let i = 0; i < 6000 && g.inspections.seen.length < 2; i++) {
    g.clock += 0.05;
    stepInspector(g, 0.05, g.zones, stackAt, () => false);
  }
  assert.equal(g.inspections.seen.length, 2, 'both clustered stacks are photographed, neither starved');
  assert.equal(b.routeFailures, 0, 'the A* viewpoint route is not a route failure');
}

// Level 124: idle bots following the tape bot from across the map ran one
// 3000-node plan per candidate spot, twice for the hallway preference,
// every retry second. One capped parking search toward all candidates,
// skipped entirely while the spots are out of reach.
{
  const source = readFileSync(new URL('../js/bot/loiter.js', import.meta.url), 'utf8');
  const follow = source.slice(source.indexOf('function tapeFollowPath'), source.indexOf('const photoFollowers'));
  assert.ok(follow.includes('parkingGoalPlan'), 'tape follow uses one capped parking search');
  assert.ok(!follow.includes('maxNodes: 3000'), 'tape follow does not plan per candidate');
  assert.ok(follow.includes('parkingInReach'), 'far tape follow spots are not searched');
}

{
  const g = solo('fixBot'), b = out(g.fixBot, { x: 3, y: 6, state: 'going-to-work', repath: 0 });
  const stack = { x: 12, y: 6, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ tip: 1 }] };
  g.stacks = [stack];
  stepFixBot(g, 0.05);
  const task = b.task, goal = { ...task.goal };
  stack.x += 1;
  for (let i = 0; i < 400 && b.task; i++) {
    g.clock += 0.05;
    stepFixBot(g, 0.05);
    if (b.task) { assert.equal(b.task, task); assert.deepEqual(b.task.goal, goal); }
  }
  assert.equal(b.task, null);
  assert.ok(Math.hypot(b.x - goal.x, b.y - goal.y) < 0.6);
  assert.ok(g.stacks.includes(stack) && stack.pen[0].tip, 'a moved stack is not picked up remotely');
}

// Fleeing during a lift puts the carried box down rather than teleporting it to the planned destination.
{
  const g = solo('fixBot'), b = out(g.fixBot, { x: 4, y: 6, state: 'going-to-work', repath: 0 });
  const stack = { x: 10, y: 6, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ tip: 1 }] };
  g.stacks = [stack];
  for (let i = 0; i < 400 && b.fix?.phase !== 'carry'; i++) {
    g.clock += 0.05; stepFixBot(g, 0.05);
  }
  assert.equal(b.fix?.phase, 'carry');
  assert.equal(b.carry, stack);
  Object.assign(g.fl, { x: b.x - 2, y: b.y, a: 0, speed: 3 });
  stepFixBot(g, 0.05);
  assert.equal(b.state, 'flee');
  assert.equal(b.task, null);
  assert.equal(b.carry, null);
  assert.ok(g.stacks.includes(stack));
  assert.ok(Math.hypot(stack.x - b.x, stack.y - b.y) < 0.01, 'the box is dropped where the bot fled');
}

// Level 143 (feedback fda51093): the carry spot was free, but the bot stopped
// AT_JOB short of it at a point that was not free (a neighbouring stack 1.49
// away, inside spotFree's 1.5), so carry never handed over to align and the
// bot stood still until the 90 s give-up. A carry goal is a placement spot,
// so the final approach must drive onto it, not stop at work distance.
{
  const g = solo('fixBot'), b = out(g.fixBot, { x: 8, y: 6, a: -Math.PI / 2, unfold: 1, state: 'working' });
  const stack = { x: 12, y: 9, a: 0, layers: [1], rots: [0], offs: [{ x: 0, y: 0 }],
    pen: [{ tip: 1, loose: { x: 8, y: 6, a: -Math.PI / 2, lift: 0.4 } }] };
  const neighbour = { x: 6.6, y: 6.35, a: 0, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{}] };
  g.stacks = [neighbour, stack];
  const spot = { x: 8.15, y: 6.05, a: Math.PI };
  assert.equal(spotFree(g, b.x, b.y, stack), false, 'the stopped-short point is not a free placement');
  assert.equal(spotFree(g, spot.x, spot.y, stack), true, 'the carry spot itself is free');
  b.fix = { kind: 'pallet', key: 'pallet:carry-spot', sx: 12, sy: 9, x: 8, y: 6, ax: 8, ay: 6, tier: 0,
    phase: 'carry', t: 0, age: 0, stuck: 0, spot };
  b.task = { type: 'fix:carry', key: b.fix.key, id: b.fix.key, goal: { x: spot.x, y: spot.y } };
  b.planKey = `carry:${b.fix.key}`;
  for (let i = 0; i < 400 && b.fix; i++) { g.clock += 0.05; stepFixBot(g, 0.05); }
  assert.equal(b.fix, null, 'the bot drives onto the spot and finishes the carry instead of standing still');
  assert.equal(stack.pen[0].loose.set, true, 'the pallet is set down');
  assert.ok(Math.hypot(stack.pen[0].loose.x - spot.x, stack.pen[0].loose.y - spot.y) < 0.1,
    'the pallet lands on the free spot');
}

// The bot faces the actual pickup before lifting either a box or a loose pallet.
for (const kind of ['box', 'pallet']) {
  const g = solo('fixBot'), b = out(g.fixBot, { x: 8, y: 6, a: -Math.PI / 2, unfold: 0, state: 'going-to-work' });
  const stack = { x: kind === 'box' ? 10 : 12, y: 6, a: 0, layers: [1], rots: [0], offs: [{ x: 0, y: 0 }],
    pen: [{ tip: 1, ...(kind === 'pallet' ? { loose: { x: 10, y: 6, a: 0.3 } } : {}) }] };
  g.stacks = [stack];
  b.fix = { kind, key: `${kind}:face`, sx: stack.x, sy: stack.y, x: 10, y: 6, ax: 8, ay: 6, phase: 'go', age: 0, stuck: 0 };
  b.task = { type: 'fix:go', key: b.fix.key, id: b.fix.key, goal: { x: b.x, y: b.y } };
  b.planKey = `go:${b.fix.key}`;
  g.clock += 0.05; stepFixBot(g, 0.05);
  assert.equal(b.fix.phase, 'face');
  b.fix = JSON.parse(JSON.stringify(b.fix));
  for (let i = 0; i < 50 && b.fix?.phase === 'face'; i++) {
    const previous = b.a;
    g.clock += 0.05; stepFixBot(g, 0.05);
    assert.ok(Math.abs(Math.atan2(Math.sin(b.a - previous), Math.cos(b.a - previous))) <= TURN_RATE * 0.05 + 1e-9, 'the turn respects the bot turn rate');
    assert.equal(b.x, 8); assert.equal(b.y, 6);
    if (b.fix?.phase === 'face') {
      assert.equal(b.carry, null, 'the box is not picked up before facing it');
      assert.ok(!stack.pen[0].loose?.lift, 'the pallet is not lifted before facing it');
    }
  }
  assert.equal(b.fix.phase, 'up');
  assert.ok(Math.abs(Math.atan2(Math.sin(b.a), Math.cos(b.a))) < 1e-9, 'the bot faces the pickup');
  for (let i = 0; i < 100 && b.fix?.phase === 'up'; i++) { g.clock += 0.05; stepFixBot(g, 0.05); }
  assert.equal(b.fix?.phase, 'carry', 'the bot proceeds to the drop point after lifting');
}

// Facing does not invoke navigation even when the pickup is at the bot's location.
{
  const g = solo('fixBot'), b = out(g.fixBot, { x: 8, y: 6, a: 1.2, state: 'working', repath: 0 });
  const stack = { x: 8, y: 6, a: 0, layers: [1], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ tip: 1 }] };
  g.stacks = [stack];
  b.fix = { kind: 'box', key: 'box:here', sx: 8, sy: 6, x: 8, y: 6, phase: 'face', age: 0, stuck: 0 };
  g.clock += 0.05; stepFixBot(g, 0.05);
  assert.equal(b.fix.phase, 'up');
  assert.equal(b.x, 8); assert.equal(b.y, 6); assert.equal(b.a, 1.2, 'a coincident pickup keeps the existing heading');
}

// A pickup moved or interrupted while the bot is facing it is left where it was.
for (const interruption of ['moved', 'flee']) {
  const g = solo('fixBot'), b = out(g.fixBot, { x: 8, y: 6, a: -Math.PI / 2, state: 'working' });
  const stack = { x: 12, y: 6, a: 0, layers: [1], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ tip: 1, loose: { x: 10, y: 6, a: 0.3 } }] };
  g.stacks = [stack];
  b.fix = { kind: 'pallet', key: 'pallet:face', sx: 12, sy: 6, x: 10, y: 6, phase: 'face', age: 0, stuck: 0 };
  if (interruption === 'moved') stack.pen[0].loose.x += 1;
  else Object.assign(g.fl, { x: 6, y: 6, a: 0, speed: 3 });
  const pallet = { ...stack.pen[0].loose };
  g.clock += 0.05; stepFixBot(g, 0.05);
  assert.equal(b.fix, null, 'the interrupted pickup is abandoned');
  assert.deepEqual(stack.pen[0].loose, pallet, 'an unlifted pallet is not moved or set down');
}

{
  assert.deepEqual(PRIORITY, ['fixBot', 'inspector', 'sorterBot', 'tapeBot', 'bot', 'coneBot'], 'priority order, highest first');
  const g = botGame();
  assert.ok(['bot', 'inspector', 'coneBot', 'tapeBot', 'fixBot', 'sorterBot'].every((k) => !g[k] || g[k].state === 'loiter'), 'every bot starts out loitering');
}

// Bot travel accelerates to its mode speed instead of jumping to it.
{
  const bot = { motionSpeed: 0 };
  const firstStep = motionDistance(bot, FL_SPEED, 0.05);
  assert.ok(firstStep > 0 && firstStep < FL_SPEED * 0.05, 'acceleration limits distance from rest');
  for (let i = 0; i < 3; i++) motionDistance(bot, FL_SPEED, 0.05);
  const beforeBrake = bot.motionSpeed;
  const brakingStep = motionDistance(bot, 0, 0.05);
  assert.ok(brakingStep > 0 && bot.motionSpeed < beforeBrake, 'deceleration is gradual');
  const savedGame = newGame(1, 0);
  savedGame.bot.motionSpeed = FL_SPEED * 0.4;
  assert.equal(deserializeGame(JSON.parse(JSON.stringify(serializeGame(savedGame)))).bot.motionSpeed,
    savedGame.bot.motionSpeed, 'motion speed survives saves');
  const guest = newGame(1, 0);
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(savedGame))));
  assert.equal(guest.bot.motionSpeed, savedGame.bot.motionSpeed, 'motion speed is synchronized with guests');

  for (const kind of ['bot', 'inspector', 'coneBot', 'tapeBot', 'fixBot']) {
    const g = solo(kind);
    g.rooms = []; g.doors = []; // straight-line speed test, no room routing
    const b = out(g[kind], { x: 5, y: 6, state: 'loiter', path: [{ x: 14, y: 6 }] });
    work(g, kind, 0.05);
    b.task = { key: 'job', goal: { x: 14, y: 6 } };
    assert.equal(b.state, 'going-to-work', `${kind} goes to work`);
    const firstMove = Math.hypot(b.x - 5, b.y - 6);
    assert.ok(firstMove > 0 && firstMove < FL_SPEED * 0.75 * 0.05, `${kind} accelerates from rest`);
    for (let i = 0; i < 30; i++) work(g, kind, 0.05);
    const beforeCruise = { x: b.x, y: b.y };
    work(g, kind, 0.05);
    assert.ok(Math.abs(Math.hypot(b.x - beforeCruise.x, b.y - beforeCruise.y) - FL_SPEED * 0.75 * 0.05) < 1e-3,
      `${kind} reaches its normal travel speed`);
    g.clock = 1;
    Object.assign(g.fl, { x: b.x - 2.2, y: 6, a: 0, speed: 3 });
    const x0 = b.x, y0 = b.y;
    work(g, kind, 0.05);
    assert.equal(b.state, 'flee', `${kind} flees from a moving forklift`);
    assert.equal(b.task, null, `${kind} drops its task on fleeing`);
    const run1 = Math.hypot(b.x - x0, b.y - y0);
    assert.ok(run1 < FL_SPEED * 1.2 * 0.05, `${kind} does not jump instantly to flee speed`);
    let maxMotion = 0;
    for (let i = 0; i < 20; i++) { g.clock += 0.05; work(g, kind, 0.05); maxMotion = Math.max(maxMotion, b.motionSpeed || 0); }
    assert.ok(maxMotion > FL_SPEED * 0.75, `${kind} accelerates toward flee speed`);
  }
}

// A parked forklift, and one driving away, do not scare a bot.
{
  const g = solo('coneBot');
  const b = out(g.coneBot, { x: 8, y: 6, state: 'going-to-work', path: [{ x: 14, y: 6 }] });
  Object.assign(g.fl, { x: 6.4, y: 6, a: 0, speed: 0 });
  work(g, 'coneBot', 0.05);
  assert.notEqual(b.state, 'flee', 'a parked forklift is ignored');
  Object.assign(g.fl, { x: 6.4, y: 6, a: Math.PI, speed: 2 });
  work(g, 'coneBot', 0.05);
  assert.notEqual(b.state, 'flee', 'a forklift driving away is ignored');
}

// Entering flee does not speak while the bot is still turning or moving slowly.
{
  const g = solo('bot'), b = out(g.bot, { x: 10, y: 6, a: 0, state: 'loiter', motionSpeed: 0 });
  Object.assign(g.fl, { x: 5.35, y: 6, a: 0, speed: 4 });
  stepHead(g, b, 1 / 120, false);
  assert.equal(b.state, 'flee');
  assert.notEqual(b.say?.reason, 'flee-truck', 'flee speech waits for actual fast movement');
}

for (const kind of ['truck', 'bot']) {
  const g = solo('bot', 'coneBot'), b = out(g.coneBot, { x: 10, y: 6, a: 0, state: 'flee',
    fleePath: true, fleeKind: kind, fleeSpeechAttempted: false, path: [{ x: 18, y: 6 }], repath: 1e9 });
  g.clock = 1;
  if (kind === 'truck') Object.assign(g.fl, { x: 5.35, y: 6, a: 0, speed: 4 });
  else {
    g.hard = true;
    out(g.bot, { x: 9, y: 6, state: 'right-of-way', rowUntil: 100 });
  }
  const threshold = (kind === 'truck' ? 4.8 : 5) * 0.9, dt = 1 / 120;
  b.motionSpeed = threshold - 0.3;
  stepHead(g, b, dt, false);
  assert.notEqual(b.say?.reason, `flee-${kind}`, `${kind}: below the speed threshold stays silent`);
  b.motionSpeed = threshold - 0.05;
  g.clock += dt;
  stepHead(g, b, dt, false);
  assert.equal(b.say?.reason, `flee-${kind}`, `${kind}: fast actual movement triggers speech`);
  assert.equal(b.fleeSpeechAttempted, true);
  const utterance = b.say, count = g.speechN;
  b.motionSpeed = threshold;
  g.clock += 6;
  stepHead(g, b, dt, false);
  assert.equal(b.say, utterance, `${kind}: a continuing escape speaks only once`);
  assert.equal(g.speechN, count);
}

// A push is not self-propelled fleeing, even if the stored motion speed is high.
{
  const g = solo('bot'), b = out(g.bot, { x: 8.1, y: 6, a: 0, state: 'flee',
    fleePath: true, fleeKind: 'truck', fleeSpeechAttempted: false, path: [], repath: 10, motionSpeed: 5 });
  Object.assign(g.fl, { x: 6.6, y: 6, a: 0, speed: 4 });
  const before = { x: b.x, y: b.y };
  stepHead(g, b, 1 / 120, false);
  assert.ok(Math.hypot(b.x - before.x, b.y - before.y) > 0, 'the truck pushes the bot');
  assert.notEqual(b.say?.reason, 'flee-truck', 'being pushed does not trigger flee speech');
}

// Turning or waiting for a route cannot use a stale motion speed to speak.
{
  const g = solo('bot', 'coneBot'), b = out(g.coneBot, { x: 10, y: 6, a: Math.PI / 2, state: 'flee',
    fleePath: true, fleeKind: 'truck', fleeSpeechAttempted: false, path: [{ x: 18, y: 6 }],
    repath: 1e9, motionSpeed: 4.8 });
  Object.assign(g.fl, { x: 5.35, y: 6, a: 0, speed: 4 });
  stepHead(g, b, 1 / 120, false);
  assert.notEqual(b.say?.reason, 'flee-truck', 'turning in place stays silent');

  g.hard = true;
  g.fl.speed = 0;
  const other = out(g.bot, { x: 9, y: 6, state: 'right-of-way', rowUntil: 100 });
  Object.assign(b, { state: 'loiter', fleePath: false, motionSpeed: 5, say: null });
  beginRouteTick(g);
  assert.equal(requestRouteTicket(g, other), true);
  stepHead(g, b, 1 / 120, false);
  endRouteTick(g);
  assert.equal(b.state, 'flee');
  assert.equal(b.waiting, true);
  assert.notEqual(b.say?.reason, 'flee-bot', 'waiting for a route stays silent');
}

// A blocked route cannot turn a stale high motion speed into an utterance.
{
  const g = solo('bot', 'coneBot'), b = out(g.coneBot, { x: 10, y: 6, a: 0, state: 'flee',
    fleePath: true, fleeKind: 'truck', fleeSpeechAttempted: false, path: [{ x: 18, y: 6 }],
    repath: 1e9, motionSpeed: 4.8 });
  g.hard = true;
  out(g.bot, { x: 10.5, y: 6, state: 'working' });
  Object.assign(g.fl, { x: 5.35, y: 6, a: 0, speed: 4 });
  const x = b.x;
  stepHead(g, b, 1 / 120, false);
  assert.ok(b.x <= x, 'the bot ahead blocks forward motion');
  assert.notEqual(b.say?.reason, 'flee-truck');
}

// A cooldown-suppressed utterance is not retried during the same escape.
{
  const g = solo('bot'), b = out(g.bot, { x: 10, y: 6, a: 0, state: 'flee',
    fleePath: true, fleeKind: 'truck', fleeSpeechAttempted: false, path: [{ x: 18, y: 6 }],
    repath: 1e9, motionSpeed: 4.8, canSpeakAt: 5 });
  Object.assign(g.fl, { x: 5.35, y: 6, a: 0, speed: 4 });
  stepHead(g, b, 1 / 120, false);
  assert.equal(b.fleeSpeechAttempted, true);
  assert.notEqual(b.say?.reason, 'flee-truck');
  g.clock = 6;
  b.motionSpeed = 4.8;
  stepHead(g, b, 1 / 120, false);
  assert.notEqual(b.say?.reason, 'flee-truck', 'cooldown expiry does not replay the same escape');
  setState(b, 'loiter');
  assert.equal(b.fleeSpeechAttempted, undefined, 'leaving flee clears the episode marker');
  stepHead(g, b, 1 / 120, false);
  assert.equal(b.state, 'flee');
  assert.equal(b.fleeSpeechAttempted, false, 'a new escape can speak again');
}

// Saves and snapshots preserve whether this escape has already tried to speak.
for (const attempted of [false, true]) {
  const source = newGame(4, 0);
  Object.assign(source.bot, { state: 'flee', fleeSpeechAttempted: attempted });
  const restored = deserializeGame(JSON.parse(JSON.stringify(serializeGame(source))));
  const guest = newGame(4, 0);
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(source))));
  for (const copy of [restored, guest]) {
    assert.equal(copy.bot.fleeSpeechAttempted, attempted);
    const g = solo('bot'), b = g.bot;
    Object.assign(b, copy.bot, { x: 10, y: 6, a: 0, mode: 'out', show: 1, state: 'flee',
      fleePath: true, path: [{ x: 18, y: 6 }], repath: 1e9, motionSpeed: 4.8, canSpeakAt: 0 });
    Object.assign(g.fl, { x: 5.35, y: 6, a: 0, speed: 4 });
    stepHead(g, b, 1 / 120, false);
    assert.equal(b.say?.reason === 'flee-truck', !attempted, 'restored escapes speak only if not attempted');
  }
}

// Old saves have no episode marker: an existing flee utterance counts as attempted.
{
  const g = solo('bot'), b = out(g.bot, { x: 10, y: 6, a: 0, state: 'flee',
    fleePath: true, path: [{ x: 18, y: 6 }], repath: 1e9, motionSpeed: 4.8,
    say: { reason: 'flee-truck', text: 'old', until: 1 } });
  Object.assign(g.fl, { x: 5.35, y: 6, a: 0, speed: 4 });
  g.clock = 10;
  stepHead(g, b, 1 / 120, false);
  assert.equal(b.fleeSpeechAttempted, true);
  assert.equal(b.say.text, 'old', 'legacy escape does not repeat its existing utterance');
}
{
  const g = solo('bot'), b = out(g.bot, { x: 10, y: 6, a: 0, state: 'flee',
    fleePath: true, path: [{ x: 18, y: 6 }], repath: 1e9, motionSpeed: 4.8 });
  delete b.fleeSpeechAttempted;
  Object.assign(g.fl, { x: 5.35, y: 6, a: 0, speed: 4 });
  stepHead(g, b, 1 / 120, false);
  assert.equal(b.say?.reason, 'flee-truck', 'legacy escapes without prior speech remain eligible');
}

// Faster forklifts are noticed earlier, independently for each approaching truck.
{
  const g = solo('bot'), b = out(g.bot, { x: 8, y: 6, state: 'loiter' });
  Object.assign(g.fl, { x: 3, y: 6, a: 0, speed: 4 });
  const gap = (distance) => { g.fl.x += approachGap(g, b) - distance; };
  gap(2.8);
  assert.equal(threatOf(g, b, true).kind, null);
  gap(2.6);
  assert.equal(threatOf(g, b, true).kind, 'truck', 'full speed scares before the old threshold');
  g.fl.speed = 1;
  gap(1.7);
  assert.equal(threatOf(g, b, true).kind, null);
  gap(1.6);
  assert.equal(threatOf(g, b, true).kind, 'truck', 'slow speed has a smaller scare distance');
  g.fl.speed = 4;
  gap(2.6);
  const other = g.trucks[addTruck(g, 'Slow')];
  Object.assign(other.fl, { x: 4.05, y: 6, a: 0, speed: 1 });
  assert.equal(threatOf(g, b, true).kind, 'truck', 'a nearer slow truck does not hide a fast threat');
}

// Personal space: a bot right up against a moving truck always moves, even
// beside it (where the approaching gate misses it) or just outside its lane
// with re-scare protection active (where the flee plan used to score
// staying put best, freezing it blinking red in the tail's swing).
{
  const g = solo('bot'), b = out(g.bot, { x: 8, y: 7, state: 'flee', fleeKind: 'truck', fleePath: true });
  b.fleeSafeFrom = { [g.trucks[0].id]: 3 };
  Object.assign(g.fl, { x: 8, y: 6, a: 0, speed: -2 });
  assert.equal(threatOf(g, b, true).kind, 'truck', 'beside a reversing truck is still a threat');
  assert.ok(fleePlan(g, b).at(-1)?.y > 7.3, 'beside the truck, the flee plan steps away');
  Object.assign(b, { x: 6.4, y: 7.3 });
  assert.equal(threatOf(g, b, true).kind, 'truck', 'personal space overrides re-scare protection');
  assert.ok(fleePlan(g, b).at(-1)?.y > 7.5, 'just outside the lane, the flee plan does not freeze in place');
}

// Distress flares: a rare truck flee fires 2-7 flares with guaranteed
// speech and runs at least to another room, even after the truck threat
// is gone. The roll is injected (setFlareRandom) so this and every other
// flee test stay deterministic.
{
  assert.equal(FLARE_CHANCE, 0.05);
  const flareGame = (rolls) => {
    const g = solo('bot'), b = out(g.bot, { x: 8, y: 6, state: 'loiter' });
    g.rooms = [{ x: 0, y: 0, w: 9, h: 12 }, { x: 10, y: 0, w: 9, h: 12 }];
    g.doors = [{ x: 9, y: 5, w: 1, h: 2 }];
    Object.assign(g.fl, { x: 5.35, y: 6, a: 0, speed: 4 });
    let i = 0;
    setFlareRandom(() => rolls[Math.min(i++, rolls.length - 1)]);
    return { g, b };
  };
  try {
    const { g, b } = flareGame([0.01, 0.99]);
    stepHead(g, b, 1 / 60, false);
    assert.equal(b.state, 'flee');
    assert.equal(b.flareFlee, true, 'the 5% roll fires');
    assert.equal(b.flareFleeRoom, 0);
    // Launches are on distance, not time: nothing fires until the bot
    // has actually covered ground, however long it stands there.
    assert.equal(b.flarePending, 7, 'the salvo of 2-7 flares is pending');
    assert.equal(g.flareEvents?.length ?? 0, 0, 'no flare before the bot moves');
    assert.notEqual(b.say?.reason, 'flee-flare', 'no flare speech before the first launch');
    const startX = b.x, startY = b.y;
    let travelled = 0, px = b.x, py = b.y, firstAt = null;
    for (let i = 0; i < 60 * 5 && !(g.flareEvents?.length); i++) {
      g.clock += 1 / 60; stepHead(g, b, 1 / 60, false);
      travelled += Math.hypot(b.x - px, b.y - py); px = b.x; py = b.y;
      if (g.flareEvents?.length && firstAt === null) firstAt = travelled;
    }
    assert.ok(firstAt >= FLARE_FIRST_DISTANCE - 0.05,
      `the first flare waits for ${FLARE_FIRST_DISTANCE} tiles of travel (got ${firstAt})`);
    assert.equal(g.flareEvents[0].count, 1, 'flares launch one at a time');
    assert.equal(b.say?.reason, 'flee-flare', 'speech is guaranteed with the first flare');
    assert.equal(b.say?.bubble, true, 'the bubble is forced, so the chat sees it');
    assert.ok(BOTSPEAK['flee-flare'].includes(b.say.text));
    assert.ok(Math.hypot(b.x - startX, b.y - startY) > 0, 'the bot had started moving');
    // The truck vanishes; the bot still runs to the other room.
    Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
    setFlareRandom(() => 0.99);
    for (let i = 0; i < 60 * 20 && b.x < 10; i++) { g.clock += 1 / 60; stepHead(g, b, 1 / 60, false); }
    assert.ok(b.x >= 10, `the flare bot reaches another room (x=${b.x})`);
    for (let i = 0; i < 60 * 5 && b.state === 'flee'; i++) { g.clock += 1 / 60; stepHead(g, b, 1 / 60, false); }
    assert.notEqual(b.state, 'flee', 'the long flee ends in the other room');
    assert.equal(g.flareSeq, 7, 'all seven flares launched over the run, spaced by distance');
    assert.equal(b.flarePending, undefined, 'no flares left pending');
    assert.equal(b.flareFlee, undefined, 'the flare flag clears');
    assert.ok(b.flareCooldownUntil > g.clock, 'the per-bot cooldown is running');
  } finally { setFlareRandom(() => 0.99); }
  // No flare on a missed roll or during cooldown; a legacy saved bot
  // level does not suppress one either.
  for (const [rolls, setup, flares] of [
    [[0.5, 0.5], () => {}, false],
    [[0, 0], (g, b) => { b.flareCooldownUntil = 100; }, false],
    [[0, 0], (g) => { g.calmBots = true; g.botLevel = 'minimal'; }, true],
  ]) {
    const { g, b } = flareGame(rolls);
    setup(g, b);
    try { stepHead(g, b, 1 / 60, false); } finally { setFlareRandom(() => 0.99); }
    assert.equal(b.state, 'flee');
    assert.equal(b.flareFlee, flares ? true : undefined,
      flares ? 'legacy minimal/calm fields do not suppress flares' : 'no flares without the roll or on cooldown');
    assert.equal(g.flareEvents?.length ?? 0, 0);
  }
}

// A fast head-on truck triggers an early sidestep in the full simulation.
{
  const g = solo('bot'), b = out(g.bot, { x: 10, y: 6, state: 'loiter' });
  g.zones = [];
  Object.assign(g.fl, { x: 5.35, y: 6, a: 0, speed: 4 });
  update(g, { up: true }, 1 / 120);
  assert.equal(b.state, 'flee');
  assert.ok(approachGap(g, b) > 2.5, 'fleeing starts while the fast truck is still distant');
  const end = b.path.at(-1);
  assert.ok(end && Math.hypot(end.x - 10, end.y - 6) < 2.5);
  for (let i = 0; i < 239; i++) update(g, { up: true }, 1 / 120);
  assert.ok(!b.generation, 'the bot survives the approaching truck');
  assert.ok(Math.abs(b.y - 6) >= 1.2, 'the bot clears the projected lane');
}
for (const y of [5.5, 6.5]) {
  const g = solo('bot'), b = out(g.bot, { x: 10, y, state: 'loiter' });
  g.zones = [];
  Object.assign(g.fl, { x: 5.35, y: 6, a: 0, speed: 4 });
  update(g, { up: true }, 1 / 120);
  assert.ok((b.path.at(-1).y - 6) * (y - 6) > 0, 'a safe escape stays on the current side');
  for (let i = 1; i < 240; i++) update(g, { up: true }, 1 / 120);
  assert.ok(!b.generation, 'the bot survives its same-side escape');
}

// Rear-wheel steering can sweep the tail toward a bot behind the front axle.
{
  const g = solo('bot'), b = out(g.bot, { x: 8.4, y: 4.5, state: 'loiter' });
  g.zones = [];
  Object.assign(g.fl, { x: 10, y: 6, a: 0, speed: 2.8, steer: 0.7 });
  update(g, { up: true, right: true }, 1 / 120);
  assert.equal(b.state, 'flee', 'the bot reacts to the approaching rear swing');
  for (let i = 1; i < 240; i++) update(g, { up: true, right: true }, 1 / 120);
  assert.ok(!b.generation, 'the bot survives the turning truck');
}
for (const [steer, input, shouldFlee] of [[0.7, { up: true, right: true }, false], [-0.7, { up: true, left: true }, true]]) {
  const g = solo('bot'), b = out(g.bot, { x: 8.4, y: 7.5, state: 'loiter' });
  g.zones = [];
  Object.assign(g.fl, { x: 10, y: 6, a: 0, speed: 2.8, steer });
  update(g, input, 1 / 120);
  assert.equal(b.state === 'flee', shouldFlee, 'only a tail swing toward the bot triggers fleeing');
}

// An accelerating forklift is detected before its speed crosses the moving threshold.
{
  const g = solo('bot'), b = out(g.bot, { x: 8.4, y: 6.5, state: 'loiter' });
  g.zones = [];
  Object.assign(g.fl, { x: 6, y: 6, a: 0, speed: 0 });
  update(g, NONE, 1 / 120);
  assert.notEqual(b.state, 'flee', 'a genuinely parked forklift is ignored');
  update(g, { up: true }, 1 / 120);
  assert.ok(g.fl.speed < 0.15);
  assert.equal(b.state, 'flee', 'acceleration from rest is detected immediately');
  for (let i = 1; i < 240; i++) update(g, { up: true }, 1 / 120);
  assert.ok(!b.generation, 'the bot survives the accelerating truck');
}
{
  const g = solo('bot'), b = out(g.bot, { x: 8.4, y: 6.5, state: 'loiter' });
  g.zones = [];
  const other = g.trucks[addTruck(g, 'Other')];
  Object.assign(other.fl, { x: 6, y: 6, a: 0, speed: 0 });
  other.input = { up: true };
  update(g, NONE, 1 / 120);
  assert.equal(b.state, 'flee', 'a remote truck accelerating from rest is also detected');
}

// A late threat near a wall must not send the bot across the truck's path.
for (const wallGap of [0.9, 1.2]) {
  const g = solo('bot'), b = out(g.bot, { x: 10, y: 5.7, state: 'loiter' });
  g.zones = [];
  const wall = { x: 0, y: 6 - wallGap - 0.25, w: g.w, h: 0.25 };
  wall.poly = rectPoly(wall);
  g.walls.push(wall);
  Object.assign(g.fl, { x: 6.45, y: 6, a: 0, speed: 4 });
  update(g, { up: true }, 1 / 120);
  assert.ok(b.path.at(-1)?.y < 6, 'the first escape remains on the near side');
  for (let i = 1; i < 240; i++) {
    update(g, { up: true }, 1 / 120);
    assert.ok(!b.generation, `the bot survives the late approach ${wallGap} tiles from the wall`);
  }
}

// When neither side clears the lane, a confined bot runs ahead rather than toward the truck.
{
  const g = solo('bot'), b = out(g.bot, { x: 10, y: 6, state: 'loiter' });
  g.zones = [];
  for (const y of [4.8, 7]) {
    const wall = { x: 0, y, w: g.w, h: 0.2 };
    wall.poly = rectPoly(wall);
    g.walls.push(wall);
  }
  Object.assign(g.fl, { x: 5.35, y: 6, a: 0, speed: 4 });
  update(g, { up: true }, 1 / 120);
  assert.ok(b.path.at(-1)?.x > b.x, 'the first escape destination is ahead of the bot');
  for (let i = 1; i < 240; i++) {
    update(g, { up: true }, 1 / 120);
    assert.ok(!b.generation, 'the bot survives the confined approach');
  }
}

// Recovery stays red and suspends work for 0.75 seconds, with new threats taking effect immediately.
{
  for (const kind of ['bot', 'inspector', 'coneBot', 'tapeBot', 'fixBot', 'sorterBot']) {
    const g = solo(kind), b = out(g[kind], { x: 8, y: 6, state: 'working' });
    Object.assign(g.fl, { x: 6, y: 6, a: 0, speed: 3 });
    work(g, kind, 0.05);
    assert.equal(b.state, 'flee', `${kind} immediately flees`);
    assert.equal(beaconState(b).color, BEACON_COLORS.flee);
    if (kind === 'bot') {
      const saveGame = newGame(1, 0);
      Object.assign(saveGame.bot, { state: b.state, fleeCalmAt: b.fleeCalmAt });
      const restored = deserializeGame(JSON.parse(JSON.stringify(serializeGame(saveGame))));
      assert.equal(restored.bot.fleeCalmAt, 0.75, 'recovery deadline survives saving');
      const guest = newGame(1, 0);
      applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(g))));
      assert.equal(guest.bot.fleeCalmAt, 0.75, 'recovery deadline reaches party guests');
    }
    Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
    g.clock = 0.7;
    work(g, kind, 0.05);
    assert.equal(b.state, 'flee', `${kind} stays in recovery`);
    assert.equal(beaconState(b).color, BEACON_COLORS.flee);
    Object.assign(g.fl, { x: b.x - 2, y: b.y, a: 0, speed: 3 });
    work(g, kind, 0.05);
    assert.equal(b.fleeCalmAt, 1.45, `${kind} restarts recovery when threatened`);
    Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
    g.clock = 1.44;
    work(g, kind, 0.05);
    assert.equal(b.state, 'flee');
    g.clock = 1.45;
    work(g, kind, 0.05);
    assert.equal(b.state, 'loiter');
    work(g, kind, 0.05);
    assert.equal(b.state, 'going-to-work');
  }
}

// A fleeing bot stops at the calm distance and only restarts at the nearer scare distance.
{
  const g = solo('bot');
  g.walls.push({ x: 0, y: 4.7, w: 18, h: 0.5 }, { x: 0, y: 6.8, w: 18, h: 0.5 });
  const b = out(g.bot, { x: 8, y: 6, state: 'loiter' });
  Object.assign(g.fl, { x: 6, y: 6, a: 0, speed: 2 });
  const dt = 0.05;
  let runningWhileSlowing = 0;
  for (let i = 0; i < 30 && (b.state !== 'flee' || b.fleePath); i++) {
    g.fl.speed = Math.max(0.5, 2 - i * 0.05);
    g.clock += dt; g.fl.x += g.fl.speed * dt;
    const before = { x: b.x, y: b.y };
    stepHead(g, b, dt, false);
    if (i >= 5 && b.fleePath) {
      assert.ok(Math.hypot(b.x - before.x, b.y - before.y) > FL_SPEED * 1.15 * dt, 'the bot runs at flee speed while the truck slows');
      runningWhileSlowing++;
    }
  }
  assert.ok(runningWhileSlowing >= 3);
  assert.equal(b.state, 'flee');
  assert.equal(b.fleePath, false, 'the bot stops fleeing after opening the calm gap');
  assert.ok(approachGap(g, b) >= CALM);

  const speedMargin = Math.abs(g.fl.speed) * 0.35;
  g.fl.x += approachGap(g, b) - ((SCARE + CALM) / 2 + speedMargin);
  const stopped = { x: b.x, y: b.y }, deadline = b.fleeCalmAt;
  g.clock += dt;
  stepHead(g, b, dt, false);
  assert.deepEqual({ x: b.x, y: b.y }, stopped, 'the bot stays stopped while the truck is between the thresholds');
  assert.equal(b.fleeCalmAt, deadline, 'the cooldown is not restarted at the calm threshold');

  const saveGame = newGame(1, 0);
  Object.assign(saveGame.bot, b);
  Object.assign(saveGame.fl, g.fl);
  saveGame.clock = g.clock;
  const restored = deserializeGame(JSON.parse(JSON.stringify(serializeGame(saveGame))));
  assert.equal(threatOf(restored, restored.bot).kind, null, 'the stopped phase survives saving');
  const guest = newGame(1, 0);
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(g))));
  assert.equal(threatOf(guest, guest.bot).kind, null, 'the stopped phase survives a party snapshot');

  g.fl.x += approachGap(g, b) - (SCARE + speedMargin - 0.1);
  g.clock += dt;
  stepHead(g, b, dt, false);
  assert.equal(b.fleePath, true, 'the bot resumes fleeing at the scare threshold');
  assert.ok(Math.hypot(b.x - stopped.x, b.y - stopped.y) > 0, 'the bot moves again');
}

// A fleeing bot keeps moving while a nearby truck is approaching in the same lane.
{
  const g = solo('bot'), b = out(g.bot, { x: 10, y: 6, state: 'flee', fleePath: true,
    fleeKind: 'truck', fleeCalmAt: 1, path: [{ x: 16, y: 6 }], repath: 10 });
  Object.assign(g.fl, { x: 4.95, y: 6, a: 0, speed: 2 });
  assert.ok(approachGap(g, b) > CALM + g.fl.speed * 0.35);
  assert.equal(threatOf(g, b, true).kind, 'truck', 'an approaching lane remains a threat beyond the calm gap');
  g.clock += 0.05;
  stepHead(g, b, 0.05, false);
  assert.ok(b.x > 10 && b.fleePath, 'the bot continues its escape rather than stopping in the lane');
  g.fl.a = Math.PI;
  g.clock += 0.05;
  stepHead(g, b, 0.05, false);
  assert.equal(b.fleePath, false, 'cooldown starts when the truck is driving away');
}
{
  const g = solo('bot'), b = out(g.bot, { x: 10, y: 6, state: 'flee', fleePath: true,
    fleeKind: 'truck', fleeCalmAt: 1, path: [], repath: 0 });
  Object.assign(g.fl, { x: 4.95, y: 6, a: 0, speed: 2 });
  g.clock += 0.05;
  stepHead(g, b, 0.05, false);
  assert.ok(b.fleePath && b.path.length, 'an exhausted route is replanned while the truck is still approaching');
}
{
  const g = solo('bot'), b = out(g.bot, { x: 10, y: 6, state: 'flee', fleePath: true,
    fleeKind: 'truck', fleeCalmAt: 1, path: [], repath: 0 });
  g.walls.push({ x: 9, y: 5.3, w: 2, h: 0.3 }, { x: 9, y: 6.4, w: 2, h: 0.3 },
    { x: 9.3, y: 5.3, w: 0.3, h: 1.4 }, { x: 10.4, y: 5.3, w: 0.3, h: 1.4 });
  Object.assign(g.fl, { x: 4.95, y: 6, a: 0, speed: 2 });
  for (let i = 0; i < 15; i++) { g.clock += 0.1; stepHead(g, b, 0.1, false); }
  assert.equal(b.fleePath, false, 'an inescapably trapped bot eventually leaves the lane-hold phase');
}

// Fleeing bots leave approaching forklifts' lanes, taking openings or running ahead when confined.
{
  const scenario = (reverse = false) => {
    const g = solo('bot');
    const b = out(g.bot, { x: 8, y: 6, state: 'loiter' });
    Object.assign(g.fl, { x: 6, y: 6, a: reverse ? Math.PI : 0, speed: reverse ? -2 : 2 });
    return { g, b };
  };
  const advance = (g, b, steps, other = null) => {
    for (let i = 0; i < steps; i++) {
      g.clock += 0.05; g.fl.x += 0.1;
      if (other) other.fl.y += 0.1;
      stepHead(g, b, 0.05, false);
    }
  };
  {
    const { g, b } = scenario();
    b.state = 'flee';
    g.fl.speed = FL_SPEED;
    const end = fleePlan(g, b).at(-1);
    assert.ok(end && Math.hypot(end.x - b.x, end.y - b.y) < 2.5, 'open-floor escape chooses a nearby destination');
    assert.ok(Math.abs(end.y - g.fl.y) >= 1.2, 'the nearby destination clears the forklift lane');
  }
  for (const reverse of [false, true]) {
    const { g, b } = scenario(reverse);
    advance(g, b, 20);
    assert.ok(Math.abs(b.y - 6) >= 1.2, `${reverse ? 'reversing' : 'forward'} forklift: bot leaves the driving lane`);
  }
  {
    const g = solo('bot'), b = out(g.bot, { x: 8, y: 6, a: 0, state: 'flee', path: [{ x: 7, y: 6 }] });
    followPath(g, b, FL_SPEED * 1.2 * 0.05, 0.05);
    assert.ok(b.x < 8 && Math.abs(b.a) < 1e-8, 'a fleeing bot backs toward a waypoint behind it without turning around');
    const ordinary = out({ ...b }, { x: 8, y: 6, a: 0, state: 'going-to-work', path: [{ x: 7, y: 6 }] });
    followPath(g, ordinary, FL_SPEED * 0.75 * 0.05, 0.05);
    assert.equal(ordinary.x, 8, 'ordinary travel still turns to face its path instead of reversing');
  }
  {
    const { g, b } = scenario();
    g.fl.speed = FL_SPEED;
    for (let i = 0; i < 40; i++) {
      const dt = 0.05;
      g.clock += dt; g.fl.x += g.fl.speed * dt;
      stepHead(g, b, dt, false);
    }
    assert.ok(Math.abs(b.y - 6) >= 1.2, 'at full speed the bot escapes laterally instead of relying on running ahead');
  }
  {
    const { g, b } = scenario();
    Object.assign(b, { state: 'flee', fleePath: true, path: [{ x: 11, y: 3 }] });
    assert.ok(fleePlan(g, b).at(-1).y < 6, 'replanning favors the previously chosen side');
    g.walls.push({ x: 0, y: 4.7, w: 16, h: 0.5 });
    assert.ok(fleePlan(g, b).at(-1).y > 6, 'a blocked side can be abandoned');
  }
  {
    const { g, b } = scenario();
    Object.assign(g.fl, { x: 4.1, speed: 1 });
    Object.assign(b, { y: 6.3, state: 'flee', fleePath: true, path: [{ x: 9, y: 3 }] });
    assert.ok(fleePlan(g, b).at(-1).y < 6, 'a safe previous side beats a slightly nearer opposite side');
  }
  {
    const { g, b } = scenario();
    Object.assign(g.fl, { x: 6.45, speed: 4 });
    Object.assign(b, { x: 10, y: 5.7, state: 'flee', fleePath: true, path: [{ x: 10, y: 7.3 }] });
    g.walls.push({ x: 0, y: 4.85, w: 18, h: 0.25 });
    assert.ok(fleePlan(g, b).at(-1).y < 6, 'a predicted unsafe crossing overrides previous-side retention');
  }
  {
    const { g, b } = scenario();
    g.walls.push({ x: 0, y: 4.7, w: 18, h: 0.5 },
      { x: 0, y: 6.8, w: 9.5, h: 0.5 }, { x: 12, y: 6.8, w: 6, h: 0.5 });
    advance(g, b, 21);
    assert.ok(b.y > 7.3 && b.x > 9.5 && b.x < 12, 'bot takes a reachable corridor opening');
  }
  {
    const { g, b } = scenario();
    g.walls.push({ x: 0, y: 4.7, w: 16, h: 0.5 }, { x: 0, y: 6.8, w: 16, h: 0.5 });
    advance(g, b, 20);
    assert.ok(b.x > 10 && b.y > 5.2 && b.y < 6.8, 'bot runs ahead when no side exit is reachable');
  }
  {
    const { g, b } = scenario();
    const other = g.trucks[addTruck(g, 'Other')];
    Object.assign(other.fl, { x: 8, y: 3.8, a: Math.PI / 2, speed: 2 });
    advance(g, b, 20, other);
    assert.ok(b.x > 9.3 && b.y > 7.3, 'bot escapes the lanes of both approaching forklifts');
  }
}

// Right of way is entered only from going-to-work when a bot is in the way; lower-priority bots flee from it.
{
  const g = solo('coneBot', 'bot', 'inspector');
  g.hard = true; g.rooms = [{ x: 0, y: 0, w: g.w, h: g.h }]; g.doors = [];
  const asker = out(g.bot, { x: 6, y: 6, state: 'going-to-work', path: [{ x: 14, y: 6 }] });
  const lower = out(g.coneBot, { x: 7.1, y: 6, state: 'loiter' });
  const higher = out(g.inspector, { x: 7.1, y: 7.6, state: 'loiter' });
  asker.task = { key: 'priority', goal: { x: 14, y: 6 } };
  lower.task = { key: 'yielding', goal: { x: 14, y: 6 } };
  work(g, 'bot', 0.05);
  assert.equal(asker.state, 'right-of-way', 'blocked on the way to work');
  assert.equal(beaconState(asker).color, BEACON_COLORS.rightOfWay);
  loiterStep(g, 'inspector', 0.05);
  assert.notEqual(higher.state, 'flee', 'a higher-priority bot ignores the request');
  loiterStep(g, 'coneBot', 0.05);
  assert.equal(lower.state, 'flee', 'a lower-priority bot flees from the request');
  assert.equal(lower.task, null, 'yielding abandons its task');
  assert.equal(beaconState(lower).color, BEACON_COLORS.flee);
  const x = lower.x, y = lower.y;
  loiterStep(g, 'coneBot', 0.05);
  assert.ok(Math.hypot(lower.x - x, lower.y - y) <= FL_SPEED * 1.25 * 0.05 + 1e-6, 'flees at 1.25x');
  work(g, 'bot', 0.05);
  assert.equal(asker.state, 'right-of-way', 'it remains in right-of-way during the burst');
  assert.equal(asker.task.key, 'priority', 'the bot with right of way keeps its task');
}

// A right-of-way burst is faster, expires after three seconds, and cannot immediately restart.
{
  const g = solo('bot', 'coneBot');
  g.rooms = []; g.doors = []; // straight-line burst test, no room routing
  g.hard = true;
  const b = out(g.bot, { x: 5, y: 6, state: 'going-to-work', path: [{ x: 14, y: 6 }] });
  const blocker = out(g.coneBot, { x: 6.1, y: 6, state: 'loiter' });
  work(g, 'bot', 0.05);
  assert.equal(b.state, 'right-of-way');
  const start = { x: b.x, y: b.y };
  work(g, 'bot', 0.05);
  const firstBurst = Math.hypot(b.x - start.x, b.y - start.y);
  assert.ok(firstBurst > 0 && firstBurst < FL_SPEED * 0.05, 'the burst accelerates instead of jumping to top speed');
  for (let i = 0; i < 15; i++) { g.clock += 0.05; work(g, 'bot', 0.05); }
  assert.ok(b.motionSpeed > FL_SPEED * 0.9, 'the burst reaches forklift top speed');
  g.clock = b.rowUntil;
  blocker.x = b.x + 1.1;
  work(g, 'bot', 0.05);
  assert.equal(b.state, 'going-to-work', 'burst ends at three seconds');
  work(g, 'bot', 0.05);
  assert.equal(b.state, 'going-to-work', 'cooldown prevents an immediate new burst');
  g.clock = b.rowRetryAt;
  blocker.x = b.x + 1.1;
  work(g, 'bot', 0.05);
  assert.equal(b.state, 'right-of-way', 'a blocked bot can request another burst after cooldown');
}

{
  const b = { travelSpeed: FL_SPEED * 0.99 };
  assert.equal(botSpeedAtLeast(b, 1), false);
  b.travelSpeed = FL_SPEED;
  assert.equal(botSpeedAtLeast(b, 1), true);
  assert.equal(botSpeedAtLeast(b, 1.2), false);
  b.travelSpeed = FL_SPEED * 1.2;
  assert.equal(botSpeedAtLeast(b, 1.2), true);
}

{
  const g = botGame();
  Object.assign(g.bot, { state: 'right-of-way', rowUntil: 3, rowRetryAt: 4, travelSpeed: FL_SPEED });
  const saved = deserializeGame(JSON.parse(JSON.stringify(serializeGame(g))));
  assert.equal(saved.bot.rowUntil, 3);
  assert.equal(saved.bot.rowRetryAt, 4);
  assert.equal(saved.bot.travelSpeed, FL_SPEED);
}

// Cleaner and inspector have their own movement loops; both use the burst speed.
for (const kind of ['bot', 'inspector']) {
  const g = solo(kind), dt = 1 / 120;
  g.hard = true;
  const b = out(g[kind], { x: 5, y: 6, state: 'right-of-way', rowUntil: 3, planKey: 'job', path: [{ x: 14, y: 6 }] });
  if (kind === 'bot') {
    g.oil = [{ id: 'job', x: 14, y: 6, r: 0.5 }];
    b.task = { type: 'spill', key: 'job', id: 'job', goal: { x: 14, y: 6, r: 0.2 }, covered: false };
  } else {
    b.task = { type: 'inspect', key: 'job', goal: { x: 14, y: 6 }, target: null };
  }
  for (let i = 0; i < 40; i++) update(g, NONE, dt);
  assert.ok(Math.abs(b.travelSpeed - FL_SPEED) < 1e-6, `${kind} records actual burst speed`);
  assert.ok(botSpeedAtLeast(b, 1), `${kind} qualifies for fast effects`);
  const beforeBrake = b.motionSpeed;
  b.path = []; b.waiting = true;
  b.repath = 1e9;
  update(g, NONE, dt);
  assert.equal(b.travelSpeed, 0, `${kind} stops emitting effects when stationary`);
  assert.ok(b.motionSpeed > 0 && b.motionSpeed < beforeBrake, `${kind} decelerates after its route ends`);
}

// A first-time loiterer does not enter right of way (only going-to-work does).
{
  const g = solo('coneBot', 'inspector');
  g.hard = true;
  const b = out(g.coneBot, { x: 6, y: 6, state: 'loiter', path: [{ x: 14, y: 6 }] });
  out(g.inspector, { x: 7.1, y: 6, state: 'loiter' });
  work(g, 'coneBot', 0.05);
  assert.equal(b.state, 'going-to-work', 'right of way is only entered from going-to-work');
}

// Right-of-way bots pass through other bots in either direction, without changing ordinary collision behavior.
{
  for (const otherKind of ['bot', 'coneBot', 'tapeBot', 'fixBot']) {
    const g = solo('inspector', otherKind);
    g.hard = true;
    const b = out(g.inspector, { x: 5, y: 6, state: 'right-of-way', path: [{ x: 8, y: 6 }] });
    const other = out(g[otherKind], { x: 5.5, y: 6, state: 'flee' });
    const gridWithBot = buildGrid(g, 0.45, false, b);
    other.show = 0;
    assert.deepEqual(gridWithBot.blocked, buildGrid(g, 0.45, false, b).blocked, `${otherKind} does not block right-of-way planning`);
    other.show = 1;
    assert.equal(blockedAhead(g, b), false);
    other.path = [{ x: 4, y: 6 }];
    assert.equal(blockedAhead(g, other), false, 'a right-of-way bot does not block another bot\'s route');
    const gridWithPriority = buildGrid(g, 0.45, otherKind === 'tapeBot', other);
    b.show = 0;
    assert.deepEqual(gridWithPriority.blocked, buildGrid(g, 0.45, otherKind === 'tapeBot', other).blocked, 'other bots plan through a right-of-way bot');
    b.show = 1;
    assert.ok(moveBot(g, b, 5.5, 6), `${otherKind} does not block right-of-way movement`);
    pushOut(g, b); pushOut(g, other);
    assert.equal(b.x, 5.5);
    assert.equal(other.x, 5.5, 'neither bot is pushed out while overlapping');
    assert.ok(moveBot(g, other, 5.4, 6), 'the exception also applies when the other bot moves');
    b.state = 'going-to-work';
    assert.equal(moveBot(g, other, 5.5, 6), false, 'ordinary bots still collide');
  }
}

// In easy mode even working bots do not block routes or push each other, and do not request right of way.
for (const otherState of ['loiter', 'working', 'right-of-way']) {
  const g = solo('inspector', 'coneBot');
  const b = out(g.inspector, { x: 5, y: 6, state: 'going-to-work', path: [{ x: 8, y: 6 }] });
  const other = out(g.coneBot, { x: 5.5, y: 6, state: otherState });
  const grid = buildGrid(g, 0.45, false, b);
  other.show = 0;
  assert.deepEqual(grid.blocked, buildGrid(g, 0.45, false, b).blocked, `${otherState} does not block easy-mode planning`);
  other.show = 1;
  assert.equal(blockedAhead(g, b), false);
  work(g, 'inspector', 0.05, { x: 8, y: 6 });
  assert.equal(b.state, 'going-to-work', 'no right-of-way request');
  assert.ok(moveBot(g, b, other.x, other.y), 'bots can overlap');
  pushOut(g, b); pushOut(g, other);
  assert.equal(b.x, other.x, 'overlapping bots are not separated');
  loiterStep(g, 'coneBot', 0.05);
  assert.notEqual(other.state, 'flee', 'bots do not flee from each other');
}
{
  const g = solo('tapeBot', 'coneBot');
  const worker = out(g.tapeBot, { x: 8, y: 6, state: 'working' });
  const other = out(g.coneBot, { x: 8.3, y: 6, state: 'loiter' });
  work(g, 'tapeBot', 0.05, { x: 8, y: 6 });
  assert.notEqual(worker.say?.reason, 'yell');
  loiterStep(g, 'coneBot', 0.05);
  assert.notEqual(other.state, 'flee', 'working bots do not make nearby bots flee');
}

// A right-of-way inspector can cross a blocked route and reach its job instead of taking a stuck escape detour.
{
  const g = solo('inspector', 'tapeBot', 'coneBot');
  g.hard = true;
  const b = out(g.inspector, { x: 5, y: 6, state: 'right-of-way', planKey: 'job', path: [{ x: 9, y: 6 }] });
  out(g.tapeBot, { x: 5.5, y: 6, state: 'flee' });
  out(g.coneBot, { x: 6.2, y: 6, state: 'loiter' });
  b.task = { key: 'job', goal: { x: 9, y: 6 } };
  let nearest = Infinity;
  for (let i = 0; i < 240 && b.state !== 'working'; i++) {
    g.clock += 1 / 120;
    stepWorker(g, b, 1 / 120, true, b.task.goal, 'job');
    nearest = Math.min(nearest, Math.hypot(b.x - g.tapeBot.x, b.y - g.tapeBot.y));
  }
  assert.ok(nearest < 0.1, 'the inspector crosses the blocking bot');
  assert.equal(b.state, 'working', 'the inspector reaches its job promptly');
  assert.ok(!b.stuckCount, 'crossing the bots does not trigger stuck recovery');
}

// A working bot that is blocked yells in botspeak (speech bubble) and forces the blocker to flee, at 1.25x.
{
  const g = solo('tapeBot', 'coneBot');
  g.hard = true;
  const worker = out(g.tapeBot, { x: 8, y: 6, state: 'working' });
  const blocker = out(g.coneBot, { x: 8.35, y: 6, state: 'loiter' });
  work(g, 'tapeBot', 0.05, { x: 8, y: 6 });
  assert.equal(worker.state, 'working');
  assert.ok(worker.say && worker.say.until > g.clock && worker.say.text.length > 5 && worker.say.reason === 'yell', 'the worker speaks');
  loiterStep(g, 'coneBot', 0.05);
  assert.equal(blocker.state, 'flee', 'the blocker is forced to flee');
  assert.equal(blocker.fleeKind, 'bot');
  assert.equal(beaconState(blocker).color, BEACON_COLORS.flee);
}

// While laying tape, the bot keeps its route and scares blockers of any priority instead of passing them.
for (const [kind, state] of [['inspector', 'working'], ['fixBot', 'right-of-way'], ['coneBot', 'loiter']]) {
  const g = solo('tapeBot', kind);
  g.hard = true;
  const tape = out(g.tapeBot, { x: 5, y: 6, state: 'going-to-work', repath: 0,
    tapeJob: { key: 'tape', edge: 0, from: 0, to: 1, phase: 'draw' } });
  const blocker = out(g[kind], { x: 6.3, y: 6, state, rowUntil: 100 });
  const grid = buildGrid(g, 0.45, true, tape);
  blocker.show = 0;
  assert.deepEqual(grid.blocked, buildGrid(g, 0.45, true, tape).blocked, `${kind} is not a tape-routing obstacle`);
  blocker.show = 1;
  work(g, 'tapeBot', 0.05, { x: 10, y: 6 });
  assert.equal(tape.state, 'right-of-way', 'drawing requests right of way from the blocker');
  assert.equal(beaconState(tape).color, BEACON_COLORS.rightOfWay);
  assert.equal(blocker.yelledBy, 'tapeBot', `${kind} is warned immediately`);
  stepHead(g, blocker, 0.05, true);
  assert.equal(blocker.state, 'flee', `${kind} flees even if normally higher priority`);
  assert.equal(blocker.fleeKind, 'bot');
  assert.equal(tape.passing, null, 'the tape bot does not steer around the blocker');
  for (let i = 0; i < 400 && tape.x < 7; i++) {
    g.clock += 0.05;
    const before = { x: tape.x, y: tape.y };
    work(g, 'tapeBot', 0.05, { x: 10, y: 6 });
    stepHead(g, blocker, 0.05, true);
    assert.ok(Math.hypot(tape.x - before.x, tape.y - before.y) <= 0.05 + 1e-6, 'drawing stays at tape speed');
    assert.notEqual(tape.state, 'flee', 'the drawing bot does not flee from bot traffic');
    assert.equal(tape.passing, null, 'the original route is retained');
  }
  assert.ok(tape.x >= 7, 'the tape bot continues after the blocker moves');
}

// Other bots still obstruct normal travel; easy-mode bots do not frighten one another.
{
  const g = solo('tapeBot', 'inspector');
  g.hard = true;
  const tape = out(g.tapeBot, { x: 5, y: 6, state: 'going-to-work',
    tapeJob: { key: 'tape', edge: 0, from: 0, to: 1, phase: 'start' } });
  const other = out(g.inspector, { x: 6.3, y: 6, state: 'working' });
  const blocked = buildGrid(g, 0.45, true, tape);
  other.show = 0;
  assert.notDeepEqual(blocked.blocked, buildGrid(g, 0.45, true, tape).blocked, 'ordinary travel still avoids the inspector');
  other.show = 1;
  g.hard = false;
  tape.tapeJob.phase = 'draw';
  work(g, 'tapeBot', 0.05, { x: 10, y: 6 });
  stepHead(g, other, 0.05, true);
  assert.notEqual(other.state, 'flee', 'easy-mode bots still pass one another');
}

// A restored drawing route planned around traffic is replaced with a static-obstacle route.
{
  const g = solo('tapeBot', 'inspector');
  g.hard = true;
  const bot = out(g.tapeBot, { x: 5, y: 6, state: 'going-to-work', planKey: 'job', repath: 1e9,
    tapeJob: { key: 'tape', edge: 0, from: 0, to: 1, phase: 'draw' },
    path: [{ x: 5, y: 8 }, { x: 10, y: 8 }],
    routeLoiter: { x: 5, y: 6, time: 0, elapsed: 0 }, passing: { x: 5, y: 7 } });
  out(g.inspector, { x: 7, y: 6, state: 'working' });
  work(g, 'tapeBot', 0.05, { x: 10, y: 6 });
  assert.equal(bot.tapeJob.staticRoute, true);
  assert.equal(bot.routeLoiter, null);
  assert.equal(bot.passing, null);
  assert.deepEqual(bot.path, [{ x: 10, y: 6 }], 'restored bot-avoidance detours are discarded');
}

// An unreachable draw goal still routes toward it without yield/truck-wait fallback searches.
{
  const g = solo('tapeBot');
  const bot = out(g.tapeBot, { x: 5, y: 6, state: 'going-to-work', repath: 0,
    tapeJob: { key: 'tape', edge: 0, from: 0, to: 1, phase: 'draw' } });
  g.walls.push({ x: 9.4, y: 5.4, w: 1.2, h: 0.2 }, { x: 9.4, y: 6.4, w: 1.2, h: 0.2 },
    { x: 9.4, y: 5.4, w: 0.2, h: 1.2 }, { x: 10.4, y: 5.4, w: 0.2, h: 1.2 });
  work(g, 'tapeBot', 0.05, { x: 10, y: 6 });
  assert.ok(bot.path.length, 'the draw route still heads toward the unreachable corner');
  assert.equal(bot.routeLoiter, null, 'drawing does not enter a truck-wait loiter');
  assert.notEqual(bot.waiting, true, 'drawing does not wait on fallback searches');
}

// A real tape job completes the same edge after a higher-priority working bot leaves its path.
{
  const g = solo('tapeBot', 'inspector'), z = { x: 9, y: 8, color: 0, count: 1 }, area = { x: 7, y: 7, w: 4, h: 2, color: 0 };
  g.hard = true;
  const stack = { x: 9, y: 8, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ crash: 0, sq: 0 }] };
  g.zones = [z]; g.areas = [area]; g.stacks = [stack];
  scanTapeZone(g, z, stack);
  const key = areaMarkKey(area);
  g.tapes = [{ ...area, key, sig: '', broken: true, posts: [true, false, false, false], edges: [false, false, false, false] }];
  const tape = out(g.tapeBot, { x: 6.7, y: 6.7, state: 'going-to-work', repath: 0,
    tapeJob: { key, edge: 0, from: 0, to: 1, phase: 'draw' } });
  const inspector = out(g.inspector, { x: 8, y: 6.7, state: 'working' });
  let fled = false;
  for (let i = 0; i < 1800 && !g.tapes[0].edges[0]; i++) {
    g.clock += 0.05;
    stepTapeBot(g, 0.05, [z], () => stack, () => false, [rectPoly(stack.x, stack.y, 0.5, 0.5)]);
    stepHead(g, inspector, 0.05, true);
    fled ||= inspector.state === 'flee';
    assert.notEqual(tape.state, 'flee');
    assert.equal(tape.passing, null, 'the bot does not steer around the inspector');
  }
  assert.ok(fled && g.tapes[0].edges[0], 'the inspector flees and the edge is completed');
  assert.ok(!g.tapes[0].detours?.[0]?.points.length, 'bot traffic does not add turn posts to an unobstructed edge');
}

// A stationary forklift blocks the tape path without causing a detour, timeout, or extra posts.
{
  const g = solo('tapeBot'), z = { x: 9, y: 8, color: 0, count: 1 }, area = { x: 7, y: 7, w: 4, h: 2, color: 0 };
  g.hard = true;
  const stack = { x: 9, y: 8, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ crash: 0, sq: 0 }] };
  g.zones = [z]; g.areas = [area]; g.stacks = [stack];
  scanTapeZone(g, z, stack);
  const key = areaMarkKey(area);
  g.tapes = [{ ...area, key, sig: '', broken: true, posts: [true, false, false, false], edges: [false, false, false, false] }];
  const bot = out(g.tapeBot, { x: 6.7, y: 6.7, state: 'going-to-work', repath: 0,
    tapeJob: { key, edge: 0, from: 0, to: 1, phase: 'draw' } });
  Object.assign(g.fl, { x: 9.5, y: 6.7, a: 0, speed: 0 });
  const step = () => { g.clock += 0.05; stepTapeBot(g, 0.05, [z], () => stack, () => false, [rectPoly(stack.x, stack.y, 0.5, 0.5)]); };
  for (let i = 0; i < 400; i++) step();
  assert.equal(bot.waiting, true, 'the bot patiently waits for the forklift');
  assert.equal(bot.state, 'going-to-work');
  assert.equal(bot.tapeJob?.phase, 'draw', 'waiting does not abandon the tape job');
  assert.ok(!bot.routeFailed && !(bot.generation > 0) && !g.tapes[0].detours?.[0], 'waiting causes neither explosion nor poles');
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  for (let i = 0; i < 1200 && !g.tapes[0].edges[0]; i++) step();
  assert.equal(g.tapes[0].edges[0], true, 'the bot resumes when the forklift moves');
  assert.ok(!g.tapes[0].detours?.[0]?.points.length, 'the cleared straight edge needs no extra posts');
}

// A waiting tape bot with tape out never flees an approaching forklift; only
// actual run-over contact cuts the tape, and then it flees as a bot on its
// way to work. A honk greeting pause still ends on the raw truck threat.
{
  const g = solo('tapeBot'), bot = out(g.tapeBot, { x: 5, y: 6, state: 'going-to-work', repath: 0,
    tapeJob: { key: 'tape', edge: 0, from: 0, to: 1, phase: 'draw' } });
  Object.assign(g.fl, { x: 8, y: 6, a: 0, speed: 0 });
  work(g, 'tapeBot', 0.05, { x: 10, y: 6 });
  assert.equal(bot.waiting, true);
  Object.assign(g.fl, { x: 7, y: 6, a: Math.PI, speed: 2 });
  g.clock += 0.05;
  work(g, 'tapeBot', 0.05, { x: 10, y: 6 });
  assert.notEqual(bot.state, 'flee', 'an approaching forklift does not interrupt drawing');
  assert.equal(bot.tapeJob?.phase, 'draw', 'the tape stays out while the truck only approaches');
  assert.equal(threatOf(g, bot).kind, null, 'truck threat is suppressed while drawing');
  assert.equal(threatOf(g, bot, true, true).kind, 'truck', 'the raw threat is still visible to the greeting pause');
  bot.greetPauseUntil = g.clock + 2; bot.greetBlinkUntil = g.clock + 2;
  assert.equal(stepGreetPause(g, bot, 0.05), false, 'the greeting pause ends when a truck bears down');
  assert.equal(bot.greetPauseUntil, undefined, 'the pause is cancelled, not resumed later');
  assert.notEqual(bot.state, 'flee', 'cancelling the pause does not make the drawing bot flee');
}
{
  const g = solo('tapeBot'), area = { x: 7, y: 7, w: 2, h: 2, color: 0 }, key = areaMarkKey(area);
  g.areas = [area]; g.zones = [{ x: 8, y: 8, color: 0, count: 1 }];
  g.tapes = [{ ...area, key, sig: '', broken: true, posts: [true, false, false, false],
    edges: [false, false, false, false] }];
  const bot = out(g.tapeBot, { x: 5, y: 6, a: 0, state: 'going-to-work', repath: 0,
    tapeJob: { key, edge: 0, from: 0, to: 1, phase: 'draw' },
    task: { type: 'draw', key: `${key}:draw:1`, areaKey: key, edge: 0, from: 0, to: 1,
      goal: { x: 9.3, y: 6.7 }, corner: { x: 9.3, y: 6.7 }, exists: false, skipKey: `${key}:draw:0` } });
  const anchor = tapeCorners(g.tapes[0])[0];
  Object.assign(g.fl, { x: 3.8, y: 6, a: 0, speed: 0.15 });
  stepTapeCollisions(g, []);
  assert.equal(bot.tapeJob.phase, 'draw', 'contact at the moving threshold does not cut the tape');
  g.fl.speed = 1;
  stepTapeCollisions(g, []);
  assert.equal(bot.tapeJob.phase, 'start', 'run over while drawing: the job goes back to its start post');
  assert.equal(bot.skip[`${key}:draw:0`], g.clock + 10, 'the cut edge is skipped for 10 s');
  assert.equal(g.tapes[0].sourceTruck, g.truck.id, 'the break is credited to the truck that ran it over');
  assert.equal(g.tapeBreaks.length, 1, 'one break event for the cut trailing tape');
  assert.deepEqual([g.tapeBreaks[0].a, g.tapeBreaks[0].b], [anchor, { x: 4.75, y: 6 }],
    'the break event runs from the anchor to the bot');
  stepTapeBot(g, 0.05, [], () => null, () => false, []);
  assert.equal(bot.state, 'flee', 'with the tape cut it flees like a bot on its way to work');
  assert.equal(bot.tapeJob, null, 'fleeing abandons the restarted job');
}
{
  const g = solo('tapeBot'), area = { x: 7, y: 7, w: 2, h: 2, color: 0 }, key = areaMarkKey(area);
  g.areas = [area];
  g.tapes = [{ ...area, key, sig: '', broken: true, posts: [true, false, false, false],
    edges: [false, false, false, false] }];
  const bot = out(g.tapeBot, { x: 5, y: 6, a: 0, state: 'going-to-work',
    tapeJob: { key, edge: 0, from: 0, to: 1, phase: 'draw' } });
  Object.assign(g.fl, { x: 4.5, y: 6, a: 0, speed: 3 });
  stepBotImpacts(g);
  assert.equal(bot.generation, 1, 'hit harder than the impact threshold, the drawing bot explodes');
  assert.equal(g.tapeBreaks?.length, 1, 'its tape breaks before it explodes');
  assert.equal(g.tapes[0].sourceTruck, g.truck.id, 'the explosion break is credited to the hitting truck');
}

// The full simulation keeps the trailing tape intact while waiting for an actual forklift body.
{
  const g = solo('tapeBot'), z = { x: 8, y: 8, color: 0, count: 1 }, area = { x: 7, y: 7, w: 2, h: 2, color: 0 };
  g.hard = true; g.repair = null;
  const stack = { x: 8, y: 8, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ crash: 0, sq: 0 }] };
  g.zones = [z]; g.areas = [area]; g.stacks = [stack];
  scanTapeZone(g, z, stack);
  const key = areaMarkKey(area);
  g.tapes = [{ ...area, key, sig: '', broken: true, posts: [true, false, false, false], edges: [false, false, false, false] }];
  const bot = out(g.tapeBot, { x: 6.7, y: 6.7, state: 'going-to-work', repath: 0,
    tapeJob: { key, edge: 0, from: 0, to: 1, phase: 'draw' } });
  Object.assign(g.fl, { x: 10.5, y: 6.7, a: 0, speed: 0 });
  for (let i = 0; i < 1200; i++) update(g, NONE, 1 / 120);
  assert.equal(bot.waiting, true);
  assert.equal(bot.tapeJob?.phase, 'draw');
  assert.equal(g.tapes[0].posts[0], true, 'the starting post remains intact');
  assert.equal(g.tapeBreaks?.length || 0, 0, 'waiting does not break the trailing tape');
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  for (let i = 0; i < 3600 && !g.tapes[0].edges[0]; i++) update(g, NONE, 1 / 120);
  assert.equal(g.tapes[0].edges[0], true, 'the same edge completes after the forklift moves');
  assert.ok(!g.tapes[0].detours?.[0]?.points.length, 'the forklift caused no detour posts');
}

// A turn-post deployment pauses for a parked forklift and resumes once its exit is clear.
{
  const g = solo('tapeBot'), bot = out(g.tapeBot, { x: 5, y: 6, state: 'working', a: 0,
    tapeJob: { key: 'tape', edge: 0, from: 0, to: 1, phase: 'draw' } });
  g.tapes = [{ key: 'tape', x: 5, y: 6, w: 2, h: 2, broken: true,
    posts: [true, false, false, false], edges: [false, false, false, false] }];
  Object.assign(g.fl, { x: 8, y: 6, a: 0, speed: 0 });
  startSpawn(bot, { at: bot, size: 0.16, commit: 'post', data: { key: 'tape', mode: 'bend', from: 0, edge: 0 } });
  for (let i = 0; i < 80; i++) { g.clock += 0.05; stepSeq(g, bot, 0.05); }
  assert.equal(bot.seq?.phase, 'aim', 'the deployment remains paused');
  assert.equal(g.tapes[0].detours, undefined);
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  for (let i = 0; i < 100 && !g.tapes[0].detours; i++) { g.clock += 0.05; stepSeq(g, bot, 0.05); }
  assert.equal(g.tapes[0].detours?.[0]?.points.length, 1, 'deployment resumes when the forklift leaves');
}

// The saved cleaner/cone loop: a 0.75-tile cone goal is outside body clearance but inside yelling range.
{
  const g = solo('bot', 'coneBot');
  g.hard = true;
  const cleaner = out(g.bot, { x: 1.875, y: 8.125, state: 'working', cleaning: true });
  const cone = out(g.coneBot, { x: 5.625, y: 10.875, state: 'going-to-work', repath: 0 });
  g.oil = [{ id: 'loop-spill', x: cleaner.x, y: cleaner.y, r: 0.5 }];
  const target = coneTargets(g, [])[0];
  cone.task = { type: 'place', key: `place:${target.id}`, id: target.id,
    target: { x: target.x, y: target.y }, goal: { x: 2.625, y: 8.125 }, old: null, misplaced: true };
  let nearest = Infinity, placements = 0;
  for (let i = 0; i < 120 * 20; i++) {
    g.clock += 1 / 120;
    work(g, 'bot', 1 / 120, cleaner);
    stepConeBot(g, 1 / 120, []);
    assert.notEqual(cone.state, 'flee', 'cone work never re-enters the cleaner\'s yelling radius');
    assert.notEqual(cleaner.say?.reason, 'yell');
    assert.ok(!cone.generation, 'avoiding the cleaner must not exhaust the route budget');
    nearest = Math.min(nearest, Math.hypot(cone.x - cleaner.x, cone.y - cleaner.y));
    placements = Math.max(placements, g.cones.length);
  }
  assert.ok(nearest > BOT_WORK_SPACE, `passes outside yelling range (${nearest})`);
  assert.ok(placements > 0, 'the cone bot still completes placement work around the spill');
}

// Working bots remain obstacles even to higher-priority or right-of-way traffic.
{
  for (const kind of ['coneBot', 'inspector']) for (const state of ['going-to-work', 'right-of-way']) {
    const g = solo('bot', kind);
    g.hard = true;
    const cleaner = out(g.bot, { x: 6, y: 6, state: 'working' });
    const b = out(g[kind], { x: 4, y: 6, state, repath: 0 });
    b.path = [{ x: 8, y: 6 }];
    const grid = buildGrid(g, 0.45, false, b);
    const id = Math.floor(cleaner.y / 0.25) * grid.nx + Math.floor(cleaner.x / 0.25);
    assert.equal(grid.blocked[id], 1, `${kind} (${state}) plans around working bots`);
    b.x = 5.1;
    b.passing = { x: 7, y: 6 };
    assert.ok(blockedAhead(g, b), 'a passing shortcut cannot bypass worker clearance');
    assert.equal(moveBot(g, b, 5.25, 6), false, 'a direct approach cannot enter yelling range');
    b.x = 5.5;
    assert.ok(moveBot(g, b, 5.4, 6), 'a bot already inside the clearance can escape');
    Object.assign(b, { x: 3, y: 6, path: [], passing: null, repath: 0 });
    let nearest = Infinity;
    for (let i = 0; i < 1200 && b.state !== 'working'; i++) {
      g.clock += 1 / 120;
      stepWorker(g, b, 1 / 120, true, { x: 9, y: 6 }, 'past-cleaner');
      nearest = Math.min(nearest, Math.hypot(b.x - cleaner.x, b.y - cleaner.y));
    }
    assert.equal(b.state, 'working', 'detouring traffic still reaches its job');
    assert.ok(nearest > BOT_WORK_SPACE, `the whole detour clears the worker (${nearest})`);
  }
}

// Retrieval cannot relocate its goal, so a cone under a working bot waits while other jobs proceed.
{
  const g = solo('bot', 'coneBot');
  g.hard = true;
  out(g.bot, { x: 6, y: 6, state: 'working' });
  const b = out(g.coneBot, { x: 3, y: 6, state: 'going-to-work', repath: 0 });
  g.cones = [
    { id: 'busy', goalId: 'old:0', x: 6.5, y: 6 },
    { id: 'free', goalId: 'old:1', x: 10, y: 6 },
  ];
  b.task = { type: 'retrieve', key: 'cone:busy', id: 'busy', target: { x: 6.5, y: 6 }, goal: { x: 6.5, y: 6 } };
  stepConeBot(g, 1 / 120, []);
  assert.equal(b.skip['cone:busy'], g.clock + 10);
  assert.equal(b.task?.id, 'free', 'works on another cone instead of repeatedly approaching the worker');
}

// Drawing tape, the bot does not flee a truck at all; travelling to the
// start post (no tape out yet) it flees and abandons the job as before.
{
  const g = solo('tapeBot');
  const b = out(g.tapeBot, { x: 6, y: 6, state: 'working', tapeJob: { key: 'k', edge: 0, from: 0, to: 1, phase: 'draw' } });
  Object.assign(g.fl, { x: 3.8, y: 6, a: 0, speed: 3 });
  work(g, 'tapeBot', 0.05);
  assert.notEqual(b.state, 'flee', 'tape out: no fleeing, however fast the truck approaches');
  assert.equal(b.tapeJob?.phase, 'draw');
  b.tapeJob.phase = 'start';
  g.clock += 0.05;
  work(g, 'tapeBot', 0.05);
  assert.equal(b.state, 'flee', 'no tape out: the approaching truck scares it off');
  assert.equal(b.tapeJob, null, 'fleeing aborts the tape job');
}

// Beacons: blinking red (flee), blue (right-of-way), amber (going to work / working), off while loitering.
{
  const g = solo('inspector');
  g.clock = 0;
  for (const [state, color, on] of [
    ['flee', BEACON_COLORS.flee, true], ['right-of-way', BEACON_COLORS.rightOfWay, true],
    ['going-to-work', BEACON_COLORS.work, true], ['working', BEACON_COLORS.work, true], ['loiter', BEACON_COLORS.off, false],
  ]) {
    out(g.inspector, { state });
    assert.deepEqual(beaconPartStyle(beaconState(g.inspector), beaconPulse(g)), [color, on], `${state} beacon`);
  }
  g.clock = 0.3;
  out(g.inspector, { state: 'working' });
  assert.deepEqual(beaconPartStyle(beaconState(g.inspector), beaconPulse(g)), [BEACON_COLORS.off, false], 'the beacon blinks');
  assert.equal(beaconState({ state: 'working', requestingRightOfWay: true }).color, BEACON_COLORS.work);
  assert.equal(beaconState({ state: 'flee', requestingRightOfWay: true }).color, BEACON_COLORS.flee);
  assert.equal(beaconState(null).mode, 'off');
}

// Bot jobs require at least two tiles of clear space outside a forklift's circle.
{
  const truck = { x: 10, y: 6, r: 1 };
  assert.equal(JOB_TRUCK_CLEARANCE, 2);
  assert.equal(clearOfTrucks({ x: 12.9, y: 6 }, [truck]), false, 'a point inside the clearance is rejected');
  assert.equal(clearOfTrucks({ x: 13, y: 6 }, [truck]), true, 'a point exactly two tiles outside is accepted');
}

// Raised tines and cargo clear bots that fit underneath.
{
  const g = solo('bot', 'inspector', 'coneBot', 'tapeBot', 'fixBot');
  Object.assign(g.fl, { x: 8, y: 6, a: 0, speed: 0 });
  const truck = g.trucks[0], p = { x: 9.625, y: 6.125 };
  const blocked = (bot) => {
    const grid = buildGrid(g, 0.45, bot === g.tapeBot, bot);
    return grid.blocked[Math.floor(p.y / 0.25) * grid.nx + Math.floor(p.x / 0.25)];
  };
  for (const kind of ['bot', 'inspector', 'coneBot', 'tapeBot', 'fixBot']) g[kind].show = 0;
  truck.hy = truck.hf = 0;
  assert.equal(blocked(g.bot), 1, 'low forks block the cleaner');
  truck.hy = truck.hf = 1;
  assert.equal(blocked(g.bot), 0, 'the cleaner fits under one raised level');
  assert.equal(blocked(g.inspector), 0, 'the inspector fits under one raised level');
  assert.equal(blocked(g.coneBot), 1, 'the cone bot is too tall for one raised level');
  assert.equal(blocked(g.tapeBot), 1, 'the tape bot is too tall for one raised level');
  assert.equal(blocked(g.fixBot), 0, 'the folded righting bot fits underneath');
  g.fixBot.unfold = 1;
  assert.equal(blocked(g.fixBot), 1, 'the unfolded righting bot remains blocked');
  truck.hy = truck.hf = 3;
  assert.equal(blocked(g.tapeBot), 0, 'the tape bot fits under three raised levels');
  assert.equal(blocked(g.fixBot), 1, 'the open arch remains taller than three levels');
  truck.hy = truck.hf = 0.46 / 0.6;
  assert.equal(blocked(g.bot), 1, 'tines exactly at the bot height still block it');
  truck.hy = 3; truck.hf = 0;
  assert.equal(blocked(g.bot), 1, 'the bot waits for the visible forks to rise');
  truck.hy = truck.hf = 3;
  const b = out(g.bot, { ...p, state: 'going-to-work', path: [{ x: 9.875, y: p.y }] });
  const before = { x: b.x, y: b.y };
  assert.equal(blockedAhead(g, b), false, 'raised forks do not trigger replanning');
  pushOut(g, b);
  assert.deepEqual({ x: b.x, y: b.y }, before, 'raised forks do not push the bot away');
  truck.carried = [0]; truck.carriedPen = [{}]; truck.carriedOffs = [{ x: 0, y: 0 }];
  assert.equal(blocked(g.bot), 0, 'raised cargo does not block the cleaner');
  truck.hy = truck.hf = 1;
  assert.equal(blocked(g.coneBot), 1, 'cargo too low for the cone bot still blocks it');
  truck.hy = truck.hf = 3;
  const other = g.trucks[addTruck(g, 'Other')];
  Object.assign(other.fl, { x: 8, y: 6, a: 0 });
  other.hy = other.hf = 0;
  assert.equal(blocked(g.bot), 1, 'another forklift with low tines still blocks the route');
  other.hy = other.hf = 3;
  assert.equal(blocked(g.bot), 0, 'each forklift uses its own fork and cargo height');
  Object.assign(b, { x: 9.625, y: 4, a: Math.PI / 2, path: [], repath: 0, planKey: null });
  let crossed = false;
  for (let i = 0; i < 400 && !crossed; i++) {
    g.clock += 0.025;
    work(g, 'bot', 0.025, { x: 9.625, y: 8 });
    if (b.y >= 6) {
      crossed = true;
      assert.ok(Math.abs(b.x - 9.625) < 0.3, 'the bot drives under raised cargo instead of detouring');
    }
  }
  assert.ok(crossed);
}

// Lowering cargo onto a bot explodes it, including a discrete drop and a hard-mode continuous descent.
{
  const setup = (kind, hard = false) => {
    const g = solo(kind), b = out(g[kind], { x: 9.4, y: 6, state: 'going-to-work' });
    g.hard = hard;
    Object.assign(g.fl, { x: 8, y: 6, a: 0, speed: 0 });
    Object.assign(g.trucks[0], { H: 2, hy: 2 + (hard ? 0.075 : 0), hf: 2.075,
      carried: [0], carriedPen: [{}], carriedRots: [0], carriedOffs: [{ x: 0, y: 0 }], carriedRest: 0 });
    return { g, b };
  };
  for (const kind of ['bot', 'inspector', 'coneBot', 'tapeBot', 'fixBot']) {
    const { g, b } = setup(kind);
    if (kind === 'tapeBot') {
      g.H = 3; g.hy = 3; g.hf = 3.075;
      forkDown(g);
    } else {
      forkDown(g);
      if (kind !== 'coneBot') {
        assert.equal(b.generation || 0, 0, `${kind} fits below the first level`);
        forkDown(g);
      }
    }
    assert.equal(b.generation, 1, `${kind} explodes when the load descends onto it`);
    assert.equal(g.oil.length, 1, 'the normal explosion leaves one oil spill');
  }
  {
    const { g, b } = setup('bot', true);
    for (let i = 0; i < 600 && !b.generation; i++) {
      b.x = 9.4; b.y = 6;
      update(g, { forkDown: true }, 1 / 120);
    }
    assert.equal(b.generation, 1, 'continuous fork movement can crush a bot');
  }
  {
    const { g, b } = setup('bot');
    b.y = 7.1;
    forkDown(g); forkDown(g);
    assert.equal(b.generation || 0, 0, 'a bot outside the cargo footprint is safe');
  }
  {
    const { g, b } = setup('bot');
    b.x = 10.1; b.y = 6.7;
    g.carriedOffs = [{ x: 1, y: 0 }];
    g.carriedPen = [{ wide: true }];
    g.carriedRots = [Math.PI / 2];
    forkDown(g); forkDown(g);
    assert.equal(b.generation, 1, 'a rotated, offset wide load crushes within its actual footprint');
  }
  {
    const { g, b } = setup('tapeBot');
    b.x = 10.4;
    g.carried = [0, 0];
    g.carriedOffs = [{ x: 0, y: 0 }, { x: 1, y: 0 }];
    g.carriedRots = [0, 0];
    g.carriedPen = [{}, {}];
    forkDown(g);
    assert.equal(b.generation, 1, 'a protruding upper box can crush independently of the bottom box');
  }
  {
    const { g, b } = setup('bot');
    forkUp(g);
    assert.equal(b.generation || 0, 0, 'raising cargo does not crush a bot underneath');
  }
  {
    const { g, b } = setup('bot');
    const remote = truckView(g, addTruck(g, 'Other'));
    Object.assign(remote.fl, { x: 8, y: 6, a: 0 });
    Object.assign(remote.truck, { H: 1, hy: 1, hf: 1.075, carried: [0],
      carriedPen: [{}], carriedRots: [0], carriedOffs: [{ x: 0, y: 0 }] });
    g.carried = null;
    forkDown(remote);
    assert.equal(b.generation, 1, 'another player can lower cargo onto a bot');
  }
}

// Idle and queued bots clear door-to-door hallways, but retain cramped-room fallback.
{
  const g = solo('coneBot');
  g.rooms = [{ x: 1, y: 1, w: 14, h: 10 }];
  g.doors = [{ x: 0, y: 4, w: 1, h: 3 }, { x: 15, y: 4, w: 1, h: 3 }];
  g.hatch = { x: 0, y: 10, nx: 1, ny: 0, a: 0 };
  Object.assign(g.fl, { x: 14, y: 10, speed: 0 });
  const b = out(g.coneBot, { x: 6.125, y: 5.625, state: 'loiter', loiter: true, repath: 0 });
  assert.ok(inHallway(g, b));
  stepLoiter(g, b, 0.05);
  assert.ok(b.path.length && !inHallway(g, b.path.at(-1), BOT_R), 'park outside the hallway');
  const wait = waitPlan(g, b, buildGrid(g, 0.45, false, b));
  assert.ok(wait.length && !inHallway(g, wait.at(-1), BOT_R), 'waiting also prefers clear floor');
  for (let i = 0; i < 200; i++) loiterStep(g, 'coneBot', 0.05);
  assert.ok(!inHallway(g, b, BOT_R), 'bot actually leaves the hallway');

  g.doors = [{ x: 0, y: 1, w: 1, h: 10 }, { x: 15, y: 1, w: 1, h: 10 }];
  const at = { x: b.x, y: b.y };
  for (let i = 0; i < 160; i++) loiterStep(g, 'coneBot', 0.05);
  assert.ok(Math.hypot(b.x - at.x, b.y - at.y) < 0.01, 'all-hallway room does not cause pacing');
  assert.ok(waitPlan(g, b, buildGrid(g, 0.45, false, b), 1).length, 'waiting retains reachable fallback');
}

// Forklift-blocked waits step aside and reconsider hallway fallback when cargo clears.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 6.125, y: 5.625, state: 'going-to-work' });
  g.rooms = [{ x: 0, y: 0, w: g.w, h: g.h }];
  g.doors = [{ x: -1, y: 4, w: 1, h: 3 }, { x: g.w, y: 4, w: 1, h: 3 }];
  Object.assign(g.fl, { x: 11, y: 5.625, speed: 0 });
  const score = (x, y, cost) => Math.hypot(x - 13, y - 5.625) * 10 + cost * 0.02;
  startTruckWait(g, b, buildGrid(g, 0.45, false, b), score);
  assert.ok(b.path.length && !inHallway(g, b.path.at(-1), BOT_R));
  const blockers = structuredClone(b.routeLoiter.truckWait.blockers);
  const count = g.walls.length;
  g.walls.push({ x: 0, y: 0, w: g.w, h: 4 }, { x: 0, y: 7, w: g.w, h: g.h - 7 });
  startTruckWait(g, b, buildGrid(g, 0.45, false, b), score);
  assert.ok(inHallway(g, b.path.at(-1) || b, BOT_R), 'blocked room allows hallway fallback');
  g.walls.length = count;
  stepRouteLoiter(g, b, 1.05);
  assert.ok(!inHallway(g, b.path.at(-1) || b, BOT_R), 'cleared floor permits stepping aside');
  assert.deepEqual(b.routeLoiter.truckWait.blockers, blockers, 'original blocker/retry tracking is retained');
}

// Companion trips may cross hallways but reserve parking outside them.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 15, y: 3, state: 'loiter', repath: 0 });
  g.rooms = [{ x: 0, y: 0, w: 9, h: 12 }, { x: 10, y: 0, w: g.w - 10, h: 12 }];
  g.doors = [{ x: 9, y: 4.2, w: 1, h: 3.6 }, { x: -1, y: 4.2, w: 1, h: 3.6 }];
  g.walls.push({ x: 9, y: 0, w: 1, h: 4.2 }, { x: 9, y: 7.8, w: 1, h: g.h - 7.8 });
  Object.assign(g.fl, { x: 17, y: 12, speed: 0 });
  b.companion = { room: 0, door: 0, at: 0 };
  stepLoiter(g, b, 0.025);
  assert.ok(b.path.length && !inHallway(g, b.path.at(-1), BOT_R));
  assert.ok(b.path.some((p) => inHallway(g, p)), 'the hallway remains traversable');
  assert.equal(roomAt(g, b.path.at(-1)), 0);
}

// Idle bots leave the hatch lane, keep their distance and remain parked.
{
  for (const kind of ['bot', 'inspector', 'coneBot', 'tapeBot', 'fixBot']) {
    const g = solo(kind);
    g.hatch = { x: 0, y: 6, nx: 1, ny: 0, a: 0 };
    const b = out(g[kind], { x: 4, y: 6, state: 'loiter', repath: 0, idle: 0 });
    Object.assign(g.fl, { x: 12, y: 6, a: 0, speed: 0 });
    assert.equal(viewingSpot(g, b, { x: 1.1, y: 6 }, g.trucks[0]), false, `${kind} cannot loiter in the hatch lane`);
    Object.assign(b, { x: 1.1, y: 6, repath: 0 });
    const start = { x: b.x, y: b.y };
    let first = true;
    for (let i = 0; i < 800; i++) {
      loiterStep(g, kind, 0.05);
      if (first && b.path.length) { first = false; assert.ok(Math.hypot(b.x - start.x, b.y - start.y) <= FL_SPEED * 0.75 * 0.05 * 2 + 1e-6); }
    }
    assert.ok(Math.hypot(b.x - start.x, b.y - start.y) >= 0.64, `${kind} leaves the hatch lane`);
    assert.equal(b.state, 'loiter');
    assert.equal(beaconState(b).mode, 'off', 'no beacon while loitering');
    assert.ok(truckGap(g, b) >= 2.5, `${kind} keeps its distance`);
    const facing = Math.atan2(g.fl.y - b.y, g.fl.x - 0.7 - b.x);
    assert.ok(Math.abs(Math.atan2(Math.sin(b.a - facing), Math.cos(b.a - facing))) < 0.2, `${kind} watches the forklift`);
    const at = { x: b.x, y: b.y };
    for (let i = 0; i < 80; i++) loiterStep(g, kind, 0.05);
    assert.ok(Math.hypot(b.x - at.x, b.y - at.y) < 0.01, `${kind} stays at a good spot`);
  }
}

// An idle bot relocates when another bot's route crosses its previously safe parking spot.
{
  const g = solo('coneBot', 'inspector');
  g.hard = true;
  g.hatch = { x: 0, y: 6, nx: 1, ny: 0, a: 0 };
  Object.assign(g.fl, { x: 12, y: 6, a: 0, speed: 0 });
  const b = out(g.coneBot, { x: 6, y: 6, state: 'loiter', repath: 0 });
  const other = out(g.inspector, { x: 6, y: 8, state: 'going-to-work' });
  assert.ok(viewingSpot(g, b, b, g.trucks[0]));
  loiterStep(g, 'coneBot', 0.025);
  assert.equal(b.x, 6);
  assert.equal(b.y, 6);
  other.path = [{ x: 6, y: 4 }];
  for (let i = 0; i < 240; i++) {
    g.clock += 0.025;
    loiterStep(g, 'coneBot', 0.025);
  }
  assert.ok(Math.hypot(b.x - 6, b.y - 6) > 0.5, 'moves aside before the worker reaches it');
  assert.ok(pathDistance(b, other, other.path) >= 1, 'settles clear of the worker route');
}

// Parking searches locally and does not require a view of the forklift.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 7, y: 6, state: 'loiter', repath: 0 });
  g.hatch = { x: 0, y: 6, nx: 1, ny: 0, a: 0 };
  g.walls.push({ x: 9, y: 1, w: 0.5, h: 10 });
  Object.assign(g.fl, { x: 14, y: 6, a: 0, speed: 0 });
  assert.equal(viewingSpot(g, b, b, g.trucks[0]), false);
  loiterStep(g, 'coneBot', 0.025);
  assert.ok(pathLength({ x: 7, y: 6 }, b.path) <= 3.1, 'parking route is local');
  const saved = serializeGame(g);
  saved.state.stacks = newGame(g.level, g.seed, g.hard).stacks;
  const restored = deserializeGame(JSON.parse(JSON.stringify(saved)));
  assert.equal(restored.coneBot.loiter, true, 'the parking decision survives a save');
  assert.deepEqual(restored.coneBot.path, b.path, 'the parking route survives a save');
  for (let i = 0; i < 400; i++) loiterStep(g, 'coneBot', 0.025);
  assert.ok(b.x < 9 && b.x > 7, 'parks beside the nearby wall without chasing a sightline');
  const parked = { x: b.x, y: b.y };
  Object.assign(g.fl, { x: 16, y: 8 });
  for (let i = 0; i < 160; i++) loiterStep(g, 'coneBot', 0.025);
  assert.ok(Math.hypot(b.x - parked.x, b.y - parked.y) < 0.01, 'forklift movement does not disturb a safe spot');
}

// If no safe local spot exists, an idle bot waits instead of making an unsafe trip.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 7, y: 6, state: 'loiter', repath: 0 });
  g.hatch = { x: 0, y: 6, nx: 1, ny: 0, a: 0 };
  Object.assign(g.fl, { x: 7, y: 6, a: 0, speed: 0 });
  loiterStep(g, 'coneBot', 0.025);
  assert.equal(b.path.length, 0);
  assert.ok(b.repath > 1, 'failed parking searches are rate limited');
}

// Old saved lookout routes are replaced with a local parking route.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 7, y: 6, state: 'loiter', repath: 0,
    path: [{ x: 14, y: 6 }] });
  g.hatch = { x: 0, y: 6, nx: 1, ny: 0, a: 0 };
  Object.assign(g.fl, { x: 17, y: 12, a: 0, speed: 0 });
  loiterStep(g, 'coneBot', 0.025);
  assert.ok(pathLength(b, b.path) <= 3.1, 'long lookout route is discarded');
}

// Idle bots remain out beyond the old timeout and resume work when a job appears.
{
  for (const kind of ['bot', 'inspector', 'coneBot', 'tapeBot', 'fixBot']) {
    const g = solo(kind);
    const b = out(g[kind], { x: 4, y: 6, state: 'loiter', idle: 59.9 });
    Object.assign(g.fl, { x: 17, y: 12, a: 0, speed: 0 });
    loiterStep(g, kind, 0.05);
    assert.equal(b.mode, 'out', `${kind} stays out before one minute`);
    loiterStep(g, kind, 0.1);
    for (let i = 0; i < 200; i++) loiterStep(g, kind, 0.05);
    assert.equal(b.mode, 'out', `${kind} remains out after one minute`);
    stepWorker(g, b, 0.05, true, { x: 10, y: 6 }, 'job');
    assert.equal(b.mode, 'out', `${kind} remains out for a new job`);
    assert.equal(b.show, 1);
    assert.equal(b.idle, 0, 'work resets the idle timer');
  }
}

// Doorway crossings keep bots behind their player and are coalesced.
{
  const g = solo('coneBot', 'inspector');
  g.w = 32; g.h = 12;
  g.rooms = [{ x: 0, y: 0, w: 9, h: 12 }, { x: 10, y: 0, w: 9, h: 12 }, { x: 20, y: 0, w: 12, h: 12 }];
  g.doors = [{ x: 9, y: 4.2, w: 1, h: 3.6 }, { x: 19, y: 4.2, w: 1, h: 3.6 }];
  g.walls = [9, 19].flatMap((x) => [{ x, y: 0, w: 1, h: 4.2 }, { x, y: 7.8, w: 1, h: 4.2 }]);
  g.hatch = { x: 0, y: 2, nx: 1, ny: 0, a: 0 };
  Object.assign(g.fl, { x: 8, y: 6, a: 0, speed: 0 });
  const friend = out(g.coneBot, { x: 3, y: 3, state: 'loiter', lastJobTruck: 0 });
  const other = out(g.inspector, { x: 16, y: 9, state: 'loiter', lastJobTruck: 1 });
  stepCompanions(g);
  g.fl.x = 9.5; stepCompanions(g);
  assert.equal(friend.companion, undefined, 'entering the doorway is not a crossing');
  g.fl.x = 8; stepCompanions(g);
  assert.equal(friend.companion, undefined, 'backing out on the same side is not a crossing');
  g.fl.x = 9.5; stepCompanions(g);
  g.fl.x = 10.1; stepCompanions(g);
  assert.equal(friend.companion.room, 0);
  assert.equal(other.companion, undefined, 'another player’s bot does not follow');
  assert.equal(friend.companion.at, 1, 'crossings settle before triggering a search');
  g.fl.x = 9.5; stepCompanions(g);
  g.fl.x = 8; stepCompanions(g);
  assert.equal(friend.companion, null, 'entering the bot’s room cancels the invitation');
  g.fl.x = 9.5; stepCompanions(g);
  g.fl.x = 10.1; stepCompanions(g);
  g.fl.x = 19.5; stepCompanions(g);
  g.fl.x = 20.1; stepCompanions(g);
  assert.equal(friend.companion.room, 1, 'the latest crossing targets the previous room');
  Object.assign(g.fl, { x: 28, y: 10 });
  for (let i = 0; i < 2400 && roomAt(g, friend) !== 1; i++) {
    g.clock += 0.025;
    loiterStep(g, 'coneBot', 0.025);
  }
  assert.equal(roomAt(g, friend), 1, 'friend travels from A to B after the player moves to C');
  for (let i = 0; i < 200; i++) { g.clock += 0.025; loiterStep(g, 'coneBot', 0.025); }
  assert.ok(Math.hypot(friend.x - 19.5, friend.y - 6) > 2, 'parks clear of the doorway');
  const parked = { x: friend.x, y: friend.y };
  for (let i = 0; i < 200; i++) { g.clock += 0.025; loiterStep(g, 'coneBot', 0.025); }
  assert.ok(Math.hypot(friend.x - parked.x, friend.y - parked.y) < 0.01, 'stays at a suitable spot');
}

// Jobless loiterers park in a reachable adjacent room after fleeing.
{
  const g = threeRoomWorld(solo('coneBot'));
  const b = out(g.coneBot, { x: 14, y: 6, state: 'loiter', lastJobTruck: 0 });
  const unrelated = g.trucks[addTruck(g, 'Other')];
  Object.assign(g.fl, { x: 12, y: 6, a: 0, speed: 2 });
  Object.assign(unrelated.fl, { x: 8, y: 6, a: 0, speed: 0 });
  stepCompanions(g);
  stepHead(g, b, 0.05, false);
  assert.equal(b.state, 'flee');
  Object.assign(g.fl, { x: 18, y: 10, speed: 0 });
  unrelated.fl.x = 9.5;
  stepCompanions(g);
  unrelated.fl.x = 10.1;
  stepCompanions(g);
  assert.equal(b.fleeCompanion, undefined, 'an unrelated truck crossing does not change the flee destination');
  b.fleeCalmAt = -1;
  g.clock = 2;
  stepCompanions(g);
  stepHead(g, b, 0.05, false);
  assert.equal(b.loiterAfterFleeFrom, 1, 'remembers the room that triggered the flee');
  const savedState = serializeGame(g);
  savedState.state.stacks = newGame(g.level, g.seed, g.hard).stacks;
  const saved = deserializeGame(JSON.parse(JSON.stringify(savedState)));
  assert.equal(saved.coneBot.loiterAfterFleeFrom, 1, 'the post-flee destination survives a save');
  const guest = newGame(g.level, g.seed, g.hard);
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(g))));
  assert.equal(guest.coneBot.loiterAfterFleeFrom, 1, 'the post-flee destination reaches party guests');
  for (let i = 0; i < 2400 && ![0, 2].includes(roomAt(g, b)); i++) {
    g.clock += 0.025;
    stepCompanions(g);
    loiterStep(g, 'coneBot', 0.025);
  }
  assert.notEqual(roomAt(g, b), 1, 'leaves the trigger room to park');
  assert.ok([0, 2].includes(roomAt(g, b)), 'parks in an adjacent room');
}

// A crossing by the forklift attributed to the bot's last job takes priority over post-flee parking.
{
  const g = threeRoomWorld(solo('coneBot'));
  const b = out(g.coneBot, { x: 14, y: 6, state: 'loiter', lastJobTruck: 0 });
  Object.assign(g.fl, { x: 12, y: 6, a: 0, speed: 2 });
  stepCompanions(g);
  stepHead(g, b, 0.05, false);
  Object.assign(g.fl, { x: 19.5, y: 6, speed: 0 });
  stepCompanions(g);
  g.fl.x = 20.1;
  stepCompanions(g);
  assert.deepEqual(b.fleeCompanion, { room: 1, door: 1 }, 'records the attributed crossing while fleeing');
  Object.assign(g.fl, { x: 28, y: 10 });
  Object.assign(b, { x: 4, y: 6, fleeCalmAt: -1 });
  g.clock = 2;
  stepHead(g, b, 0.05, false);
  assert.equal(b.companion?.room, 1, 'follows the attributed forklift into the room it left');
  assert.equal(b.loiterAfterFleeFrom, undefined, 'does not use the unrelated adjacent-room destination');
  for (let i = 0; i < 2400 && roomAt(g, b) !== 1; i++) {
    g.clock += 0.025;
    stepCompanions(g);
    loiterStep(g, 'coneBot', 0.025);
  }
  assert.equal(roomAt(g, b), 1, 'reaches the attributed forklift’s trailing room');
}

// A restored bot catches up without requiring another doorway crossing.
{
  const g = solo('inspector');
  Object.assign(g, {
    w: 42, h: 12,
    rooms: [0, 10, 20, 30].map((x) => ({ x, y: 0, w: x === 30 ? 12 : 9, h: 12 })),
    doors: [9, 19, 29].map((x) => ({ x, y: 4.2, w: 1, h: 3.6 })),
    walls: [9, 19, 29].flatMap((x) => [{ x, y: 0, w: 1, h: 4.2 }, { x, y: 7.8, w: 1, h: 4.2 }]),
  });
  g.hatch = { x: 0, y: 2, nx: 1, ny: 0, a: 0 };
  out(g.inspector, { x: 3, y: 3, state: 'loiter', lastJobTruck: 0 });
  Object.assign(g.fl, { x: 38, y: 6, a: 0, speed: 0 });
  const saved = serializeGame(g);
  saved.state.stacks = newGame(g.level, g.seed, g.hard).stacks;
  const restored = deserializeGame(JSON.parse(JSON.stringify(saved))), b = restored.inspector;
  Object.assign(restored, { w: g.w, h: g.h, rooms: g.rooms, doors: g.doors, walls: g.walls, hatch: g.hatch, stacks: [] });
  stepCompanions(restored);
  assert.equal(b.companion?.room, 2, 'targets the room next to the stationary forklift');
  assert.equal(b.companion?.door, 2, 'uses the doorway into the forklift room');
  for (let i = 0; i < 2400 && roomAt(restored, b) !== 2; i++) {
    restored.clock += 0.025;
    stepCompanions(restored);
    loiterStep(restored, 'inspector', 0.025);
  }
  assert.equal(roomAt(restored, b), 2, 'reaches the trailing room from three rooms away');
}

// A restored forklift stopped in a doorway uses its body to identify its room.
{
  const g = solo('inspector');
  g.rooms = [0, 10, 20, 30].map((x) => ({ x, y: 0, w: x === 30 ? 12 : 9, h: 12 }));
  g.doors = [9, 19, 29].map((x) => ({ x, y: 4.2, w: 1, h: 3.6 }));
  const b = out(g.inspector, { x: 3, y: 3, state: 'loiter', lastJobTruck: 0 });
  Object.assign(g.fl, { x: 29.5, y: 6, a: 0, speed: 0 });
  stepCompanions(g);
  assert.equal(b.companion?.room, 1, 'trails the room containing the forklift body');
  g.fl.x = 30.1;
  stepCompanions(g);
  assert.equal(b.companion?.room, 2, 'entering the next room updates the destination');
}

// A player entering an en-route bot's room stops its companion trip.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 3, y: 3, state: 'loiter', lastJobTruck: 0 });
  g.rooms = [0, 10, 20].map((x) => ({ x, y: 0, w: x === 20 ? 12 : 9, h: 12 }));
  g.doors = [9, 19].map((x) => ({ x, y: 4.2, w: 1, h: 3.6 }));
  Object.assign(g.fl, { x: 28, y: 6, speed: 0 });
  stepCompanions(g);
  b.companion = null;
  b.companionRoute = { room: 1, door: 1, until: 60 };
  b.path = [{ x: 15, y: 6 }];
  for (const x of [19.5, 15, 9.5, 5]) { g.fl.x = x; stepCompanions(g); }
  assert.equal(b.companion, null);
  assert.equal(b.companionRoute, null);
  assert.deepEqual(b.path, [], 'stops traveling as the player enters its room');
}

// Cleaner ownership is assigned only when an attributable job is completed.
{
  const g = solo('bot'), b = out(g.bot, { x: 7, y: 6, state: 'working', repath: 0 });
  Object.assign(g.fl, { x: 17, y: 12, a: 0, speed: 0 });
  g.skidMarks = [{ id: 'mark', x: 7, y: 6, a: 0, left: 0.01, sourceTruck: 0 }];
  for (let i = 0; i < 120 && g.skidMarks.length; i++) { g.clock += 1 / 120; stepBot(g, 1 / 120, 1.15 ** 2 / 50); }
  assert.equal(b.lastJobTruck, 0, 'completed player-created work identifies its player');
  g.oil = [{ id: 'unowned', x: b.x, y: b.y, r: 0.163, drops: 0.01 }];
  for (let i = 0; i < 120 && g.oil.length; i++) { g.clock += 1 / 120; stepBot(g, 1 / 120, 1.15 ** 2 / 50); }
  assert.equal(b.lastJobTruck, null, 'unowned work clears the previous player association');
}

// Unattributed bots pick and retain a random live forklift until it leaves.
{
  const g = solo('bot', 'sorterBot');
  g.rooms = [{ x: 0, y: 0, w: 9, h: 12 }, { x: 10, y: 0, w: g.w - 10, h: 12 }];
  g.doors = [{ x: 9, y: 4, w: 1, h: 4 }];
  const second = g.trucks[addTruck(g, 'Other')];
  const sorter = out(g.sorterBot, { x: 5, y: 3, state: 'loiter' });
  const cleaner = out(g.bot, { x: 6, y: 8, state: 'loiter', lastJobTruck: 0 });
  Object.assign(g.fl, { x: 8, y: 6, speed: 0 });
  Object.assign(second.fl, { x: 8, y: 7, speed: 0 });
  const random = Math.random;
  try {
    Math.random = () => 0.99;
    stepCompanions(g);
    assert.equal(sorter.fallbackTruck, second.id, 'random selection includes the second forklift');
    assert.equal(sorter.lastJobTruck, undefined, 'fallback does not invent a job source');
    Math.random = () => 0;
    stepCompanions(g);
    assert.equal(sorter.fallbackTruck, second.id, 'selection remains stable across updates');
    g.fl.x = 9.5; stepCompanions(g);
    g.fl.x = 10.1; stepCompanions(g);
    assert.equal(sorter.companion, undefined, 'unselected forklift does not invite the sorter');
    assert.equal(cleaner.companion.room, 0, 'attributed player still invites the cleaner');
    second.fl.x = 9.5; stepCompanions(g);
    second.fl.x = 10.1; stepCompanions(g);
    assert.equal(sorter.companion.room, 0, 'selected forklift invites the sorter');
    Object.assign(g.fl, { x: 17, y: 11 });
    Object.assign(second.fl, { x: 17, y: 10 });
    for (let i = 0; i < 1200 && roomAt(g, sorter) !== 0; i++) {
      g.clock += 0.025;
      loiterStep(g, 'sorterBot', 0.025);
    }
    assert.equal(roomAt(g, sorter), 0, 'sorter travels to the room its chosen forklift left');

    cleaner.lastJobTruck = null;
    cleaner.fallbackTruck = second.id;
    cleaner.companionRoute = { room: 0, door: 0, until: 60 };
    cleaner.path = [{ x: 8, y: 6 }];
    sorter.lastJobTruck = 0;
    sorter.companion = null;
    sorter.x = 15;
    g.fl.y = 6;
    g.fl.x = 9.5; stepCompanions(g);
    g.fl.x = 8; stepCompanions(g);
    assert.equal(sorter.companion.room, 1, 'a later attributed job takes priority over the fallback');
    removeTruck(g, second.id);
    assert.equal(sorter.fallbackTruck, null, 'departed fallback is forgotten');
    assert.equal(sorter.companion.room, 1, 'removing an unused fallback keeps the attributed route');
    assert.equal(cleaner.companionRoute, null, 'departed fallback cancels its route');
    assert.deepEqual(cleaner.path, [], 'bot stops travelling toward the departed player');
    removeTruck(g, 0);
    stepCompanions(g);
    assert.equal(sorter.lastJobTruck, null);
    assert.equal(sorter.fallbackTruck, null, 'no selection is made without live forklifts');
    const replacement = addTruck(g, 'Replacement');
    stepCompanions(g);
    assert.equal(sorter.fallbackTruck, replacement, 'a live replacement can be selected');
  } finally {
    Math.random = random;
  }
}

// Simultaneous companion routes reserve distinct distant destinations and survive traffic.
{
  const g = solo('coneBot', 'inspector', 'tapeBot');
  Object.assign(g, { w: 46, h: 24, rooms: [{ x: 0, y: 0, w: 14, h: 24 }, { x: 15, y: 0, w: 14, h: 24 }, { x: 30, y: 0, w: 16, h: 24 }],
    doors: [{ x: 14, y: 8.2, w: 1, h: 3.6 }, { x: 29, y: 8.2, w: 1, h: 3.6 }],
    walls: [14, 29].flatMap((x) => [{ x, y: 0, w: 1, h: 8.2 }, { x, y: 11.8, w: 1, h: 12.2 }]) });
  g.hatch = { x: 0, y: 1, nx: 1, ny: 0, a: 0 };
  const friends = [g.coneBot, g.inspector, g.tapeBot];
  friends.forEach((b, i) => out(b, { x: 6, y: 6 + i * 4, state: 'loiter', lastJobTruck: 0 }));
  Object.assign(g.fl, { x: 28, y: 10, speed: 0 });
  stepCompanions(g); g.fl.x = 29.5; stepCompanions(g); g.fl.x = 30.1; stepCompanions(g);
  Object.assign(g.fl, { x: 43, y: 21 });
  for (let i = 0; i < 240; i++) {
    g.clock += 1 / 120;
    for (const kind of ['coneBot', 'inspector', 'tapeBot']) loiterStep(g, kind, 1 / 120);
  }
  const goals = friends.map((b) => b.path.at(-1));
  assert.ok(goals.every(Boolean), 'all three bots acquire a route');
  for (let i = 0; i < goals.length; i++) for (let j = i + 1; j < goals.length; j++) {
    assert.ok(Math.hypot(goals[i].x - goals[j].x, goals[i].y - goals[j].y) >= BOT_R * 2 + 0.64,
      'distant destinations do not overlap');
  }
  for (let i = 0; i < 120 * 50 && friends.some((b) => roomAt(g, b) !== 1); i++) {
    g.clock += 1 / 120;
    for (const kind of ['coneBot', 'inspector', 'tapeBot']) loiterStep(g, kind, 1 / 120);
  }
  assert.ok(friends.every((b) => roomAt(g, b) === 1), 'all reach the previous room despite sharing a doorway');
}

// An established companion route retries after a temporary blockage.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 15, y: 3, state: 'loiter', repath: 0 });
  g.rooms = [{ x: 0, y: 0, w: 9, h: 12 }, { x: 10, y: 0, w: g.w - 10, h: 12 }];
  g.doors = [{ x: 9, y: 4.2, w: 1, h: 3.6 }];
  g.walls.push({ x: 9, y: 0, w: 1, h: 4.2 }, { x: 9, y: 7.8, w: 1, h: g.h - 7.8 });
  Object.assign(g.fl, { x: 17, y: 12, speed: 0 });
  b.companion = { room: 0, door: 0, at: 0 };
  loiterStep(g, 'coneBot', 0.025);
  assert.ok(b.companionRoute && b.path.length > 3);
  const point = b.path[0], obstacle = { x: point.x - 0.1, y: point.y - 0.1, w: 0.2, h: 0.2 };
  g.walls.push(obstacle); b.repath = 0;
  g.clock += 0.025; loiterStep(g, 'coneBot', 0.025);
  assert.equal(b.path.length, 0, 'the blocked route is dropped');
  g.walls.pop();
  for (let i = 0; i < 1200 && roomAt(g, b) !== 0; i++) { g.clock += 0.025; loiterStep(g, 'coneBot', 0.025); }
  assert.equal(roomAt(g, b), 0, 'the bot replans and reaches the room');
  work(g, 'coneBot', 0.025, { x: 14, y: 3 });
  assert.equal(b.companionRoute, null, 'a real job cancels the relocation');
}

// Doorway observations use the actual fixed-step vehicle movement.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 3, y: 3, state: 'loiter', lastJobTruck: 0 });
  g.rooms = [{ x: 0, y: 0, w: 9, h: 12 }, { x: 10, y: 0, w: g.w - 10, h: 12 }];
  g.doors = [{ x: 9, y: 4.2, w: 1, h: 3.6 }];
  for (const w of [{ x: 9, y: 0, w: 1, h: 4.2 }, { x: 9, y: 7.8, w: 1, h: g.h - 7.8 }]) {
    g.walls.push({ ...w, poly: rectPoly(w.x + w.w / 2, w.y + w.h / 2, w.w / 2, w.h / 2) });
  }
  Object.assign(g.fl, { x: 6, y: 6, a: 0, speed: 0 });
  for (let i = 0; i < 120 * 10 && !b.companion; i++) update(g, { up: true }, 1 / 120);
  assert.equal(b.companion?.room, 0, 'driving through a door targets the room left');
}

// Goal-directed parking planning stops at a hard search budget even when unreachable.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 3, y: 3 });
  g.walls.push({ x: 9, y: 0, w: 1, h: g.h });
  const grid = buildGrid(g, 0.45, false, b), goal = { x: 12, y: 3 };
  let visits = 0;
  const path = plan(grid, b, 30, (x, y) => { visits++; return Math.hypot(x - goal.x, y - goal.y); },
    { ...goal, radius: 0.35, maxNodes: 200 });
  assert.ok(visits <= 200, 'unreachable relocation does not exhaust the whole grid');
  assert.ok(Math.hypot((path.at(-1) || b).x - goal.x, (path.at(-1) || b).y - goal.y) > 0.35);
}

// A pending request is discarded by a new job, and an unavailable room is not retried.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 15, y: 3, state: 'loiter', lastJobTruck: 0 });
  g.rooms = [{ x: 0, y: 0, w: 9, h: 12 }, { x: 10, y: 0, w: g.w - 10, h: 12 }];
  g.doors = [{ x: 9, y: 4.2, w: 1, h: 3.6 }];
  g.walls.push({ x: 9, y: 0, w: 1, h: g.h });
  Object.assign(g.fl, { x: 17, y: 12, speed: 0 });
  b.companion = { room: 0, door: 0, at: 0 };
  loiterStep(g, 'coneBot', 0.025);
  assert.equal(b.companion, null, 'the unreachable invitation is consumed');
  assert.ok(b.companionNext >= 4, 'failed invitations are rate limited');
  b.companion = { room: 0, door: 0, at: g.clock + 1 };
  work(g, 'coneBot', 0.025, { x: 14, y: 3 });
  assert.equal(b.companion, null, 'a real job takes precedence');
}

// Several eligible bots do not all launch their searches on the same simulation tick.
{
  const g = solo('coneBot', 'inspector');
  g.rooms = [{ x: 0, y: 0, w: 9, h: 12 }, { x: 10, y: 0, w: g.w - 10, h: 12 }];
  g.doors = [{ x: 9, y: 4.2, w: 1, h: 3.6 }];
  const request = { room: 0, door: 0, at: 0 };
  const a = out(g.coneBot, { x: 14, y: 3, state: 'loiter', companion: { ...request } });
  const b = out(g.inspector, { x: 15, y: 9, state: 'loiter', companion: { ...request } });
  loiterStep(g, 'coneBot', 0.025);
  loiterStep(g, 'inspector', 0.025);
  assert.equal(a.companion, null);
  assert.equal(b.companion.at, 0.25, 'the second search waits for the shared budget');
  g.clock = 0.25;
  loiterStep(g, 'inspector', 0.025);
  assert.equal(b.companion, null, 'the deferred request is eventually handled');
}

// Inspection retains the source player of the actual stack, not the closest truck.
{
  const g = solo('inspector'), b = out(g.inspector, { x: 5, y: 6, state: 'going-to-work', repath: 0 });
  const zone = { x: 9, y: 6, color: 0, count: 1 };
  const stack = { x: 9, y: 6, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ crash: 0, sq: 0 }] };
  markPlayerPens(stack.pen, 1, g.clock);
  g.zones = [zone]; g.stacks = [stack];
  for (let i = 0; i < 120 * 20 && !g.inspections.seen.length; i++) {
    g.clock += 1 / 120;
    stepInspector(g, 1 / 120, [zone], () => stack, () => false);
  }
  assert.equal(g.inspections.seen.length, 1);
  assert.equal(b.lastJobTruck, 1, 'the player who last handled the stack gets the companion');
  assert.equal(playerOf([{ sourceTruck: 0, sourceAt: 1 }, { sourceTruck: 1, sourceAt: 1 }]), null,
    'simultaneous conflicting sources do not guess an owner');
}

// Companion requests and source metadata survive saves and party snapshots.
{
  const g = newGame(4, 0), b = g.bot;
  b.lastJobTruck = 0;
  b.fallbackTruck = 1;
  b.companion = { room: 0, door: 0, at: g.clock + 1 };
  b.companionRoute = { room: 0, door: 0, until: g.clock + 60 };
  markPlayerPens(g.stacks[0].pen, 0, g.clock);
  const saved = deserializeGame(JSON.parse(JSON.stringify(serializeGame(g))));
  assert.deepEqual(saved.rooms, g.rooms);
  assert.deepEqual(saved.bot.companion, b.companion);
  assert.deepEqual(saved.bot.companionRoute, b.companionRoute);
  assert.equal(saved.bot.fallbackTruck, 1);
  assert.equal(saved.stacks[0].pen[0].sourceTruck, 0);
  const guest = newGame(4, 0);
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(g))));
  assert.deepEqual(guest.bot.companion, b.companion);
  assert.deepEqual(guest.bot.companionRoute, b.companionRoute);
  assert.equal(guest.bot.fallbackTruck, 1);
  assert.equal(guest.stacks[0].pen[0].sourceTruck, 0);
}

// A new player in a reused multiplayer slot cannot inherit another player's bot.
{
  const g = newGame(4, 0), slot = addTruck(g, 'first');
  g.bot.lastJobTruck = slot;
  g.bot.companion = { room: 0, door: 0, at: 1 };
  markPlayerPens(g.stacks[0].pen, slot, g.clock);
  g.skidMarks = [{ id: 'old', x: 2, y: 2, a: 0, left: 1, sourceTruck: slot }];
  removeTruck(g, slot);
  assert.equal(addTruck(g, 'second'), slot);
  assert.equal(g.bot.lastJobTruck, null);
  assert.equal(g.bot.companion, null);
  assert.equal(g.stacks[0].pen[0].sourceTruck, null);
  assert.equal(g.skidMarks[0].sourceTruck, null);
}

// Bots finish passing: lower-priority bots give way (right of way / flee) rather than deadlock.
{
  for (let i = 0; i < botKinds.length; i++) for (let j = i + 1; j < botKinds.length; j++) {
    const g = solo(...[botKinds[i], botKinds[j]]);
    g.hard = true;
    const kinds = [botKinds[i], botKinds[j]];
    const [east, west] = kinds.map((kind) => g[kind]);
    out(east, { x: 7, y: 6, state: 'going-to-work' });
    out(west, { x: 13, y: 6, a: Math.PI, state: 'going-to-work' });
    let crossedEast = false, crossedWest = false;
    for (let n = 0; n < 1200 && !(crossedEast && crossedWest); n++) {
      g.clock += 0.05;
      work(g, kinds[0], 0.05, { x: 14, y: 6 }); work(g, kinds[1], 0.05, { x: 6, y: 6 });
      crossedEast ||= east.x > 12;
      crossedWest ||= west.x < 8;
    }
    assert.ok(crossedEast && crossedWest, `${kinds} get past each other`);
  }
}


// The shared hatch serialises departures instead of spawning bots in the same space.
{
  const g = botGame();
  g.hard = true;
  g.stacks = []; flatWorld(g);
  clearOf(g, g.hatch);
  g.oil = [{ id: 'queue', x: 10, y: 6, r: 0.3, drops: 20 }];
  let cleanerOut = false, coneOut = false;
  for (let n = 0; n < 600; n++) {
    stepBot(g, 0.025, 1.15 ** 2 / 50); stepConeBot(g, 0.025, []);
    cleanerOut ||= g.bot.show === 1;
    coneOut ||= g.coneBot.show === 1;
    if (g.bot.show > 0 && g.coneBot.show > 0) {
      const a = botDrawPos(g.bot, g.hatch), b = botDrawPos(g.coneBot, g.hatch);
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= BOT_R * 2, 'emerging bots keep their spacing');
    }
  }
  assert.ok(cleanerOut && coneOut, 'both queued bots eventually emerge');
}

// Idle bots clear the approach for a half-emerged fix bot instead of returning home.
{
  for (const order of [['sorterBot', 'tapeBot', 'fixBot'], ['fixBot', 'tapeBot', 'sorterBot']]) {
    const g = solo(...order);
    g.hard = true;
    g.hatch = { x: 0, y: 6, nx: 1, ny: 0, a: 0 };
    out(g.sorterBot, { x: 1.269, y: 5.336, state: 'loiter', idle: 61, planKey: 'home', repath: 0 });
    out(g.tapeBot, { x: 1.375, y: 5.98, state: 'loiter', idle: 61, planKey: 'home', repath: 0 });
    out(g.fixBot, { x: 0.731, y: 6, show: 17 / 36, state: 'going-to-work' });
    let emerged = false;
    for (let i = 0; i < 1200 && !emerged; i++) {
      g.clock += 0.025;
      for (const kind of order) {
        if (kind === 'fixBot') work(g, kind, 0.025, { x: 8, y: 6 });
        else loiterStep(g, kind, 0.025);
      }
      emerged ||= g.fixBot.show === 1;
      for (const kind of order) {
        assert.equal(g[kind].generation || 0, 0, `${kind} does not explode in hatch traffic`);
        assert.equal(g[kind].routeFailures || 0, 0, `${kind} does not count queuing as a broken route`);
      }
    }
    assert.ok(emerged, 'the bot already emerging finishes first');
    assert.equal(g.tapeBot.mode, 'out');
    assert.equal(g.sorterBot.mode, 'out');
    assert.equal(g.oil.length, 0);
  }
}

// Hatch reservations serve queued requests in order and release cancelled requests even near the entry.
{
  const g = solo('coneBot', 'tapeBot', 'fixBot');
  g.hatch = { x: 0, y: 6, nx: 1, ny: 0, a: 0 };
  const first = out(g.coneBot, { x: 4, y: 6, state: 'loiter', planKey: 'home' });
  const second = out(g.tapeBot, { x: 5, y: 6, state: 'loiter', planKey: 'home' });
  const third = out(g.fixBot, { x: 6, y: 6, state: 'loiter', planKey: 'home' });
  assert.ok(requestHatch(g, first));
  assert.equal(requestHatch(g, second), false);
  assert.equal(requestHatch(g, third), false);
  Object.assign(first, { mode: 'hidden', show: 0 });
  assert.ok(requestHatch(g, second), 'arrival order wins over bot priority');
  Object.assign(second, { x: 1.1, state: 'going-to-work', planKey: 'job' });
  assert.ok(requestHatch(g, third), 'a cancelled return releases its reservation');
}

// Both bots turn sharply when fleeing and persist their idle timer in a save.
{
  for (const kind of ['bot', 'inspector']) {
    const g = botGame();
    g.stacks = []; flatWorld(g);
    const b = g[kind];
    g[kind === 'bot' ? 'inspector' : 'bot'] = null;
    Object.assign(b, { mode: 'out', show: 1, x: 8, y: 6, a: 0, idle: 42 });
    Object.assign(g.fl, { x: 6, y: 6, a: 0, speed: 2 });
    if (kind === 'bot') stepBot(g, 0.1, 1.15 ** 2 / 50);
    else stepInspector(g, 0.1, [], () => null, () => false);
    assert.ok(b.state === 'flee', `${kind} is scared`);
    assert.ok(Math.abs(Math.atan2(Math.sin(b.a - Math.PI), Math.cos(b.a - Math.PI))) > TURN_RATE * 0.1, `${kind} turns faster when fleeing`);
    const original = botGame();
    original[kind] = b;
    const saved = deserializeGame(JSON.parse(JSON.stringify(serializeGame(original))));
    assert.equal(saved[kind].idle, b.idle, `${kind} idle timer survives saving`);
  }
}

// The flashlight keeps its world heading briefly when the inspector turns, then catches up.
{
  const g = solo('inspector'), b = out(g.inspector, { x: 5, y: 6, state: 'loiter' });
  const dt = 1 / 120, step = () => { g.clock += dt; stepInspector(g, dt, [], () => null, () => false); };
  step();
  const initial = b.lampPose.yaw;
  b.a = initial + Math.PI / 2;
  step();
  const turn = Math.atan2(Math.sin(b.lampPose.yaw - initial), Math.cos(b.lampPose.yaw - initial));
  assert.ok(Math.abs(turn) <= LAMP_MAX_SPEED * dt + 1e-9, 'the lamp rotation is speed-limited');
  assert.ok(Math.abs(turn) < 0.1, 'the lamp lags behind a sudden body turn');
  const direction = inspectorLampPose(b, g).dir;
  assert.ok(Math.abs(Math.atan2(direction[1], direction[0]) - b.lampPose.yaw) < 1e-9, 'the model uses the spring pose');
  for (let i = 0; i < 360; i++) {
    b.a = initial + Math.PI / 2;
    const previous = b.lampPose.yaw;
    step();
    const delta = Math.atan2(Math.sin(b.lampPose.yaw - previous), Math.cos(b.lampPose.yaw - previous));
    assert.ok(Math.abs(delta) <= LAMP_MAX_SPEED * dt + 1e-9, 'the speed limit holds while catching up');
  }
  assert.ok(Math.abs(Math.atan2(Math.sin(b.lampPose.yaw - b.a), Math.cos(b.lampPose.yaw - b.a))) < 0.02, 'the damped lamp settles toward the body');
  const saveGame = newGame(4, 0);
  saveGame.inspector.lampPose = { ...b.lampPose };
  const saved = deserializeGame(JSON.parse(JSON.stringify(serializeGame(saveGame))));
  assert.deepEqual(saved.inspector.lampPose, b.lampPose, 'the visual spring survives saving');
  assert.deepEqual(snapshot(g).inspector.lampPose, b.lampPose, 'the visual spring is included in network snapshots');
}

// Scanning takes the same time and traverses the whole stack at every height.
for (const height of [1, 3, 5]) {
  const g = solo('inspector'), zone = { x: 12, y: 6, color: 0, count: height };
  const stack = { x: 12, y: 6.2, layers: Array(height).fill(0), rots: Array(height).fill(0),
    pen: Array.from({ length: height }, () => ({ crash: 0, sq: 0 })) };
  stack.pen[0].crash = 5; stack.pen[0].sq = 5;
  g.zones = [zone]; g.stacks = [stack];
  const key = '12,6,0', b = out(g.inspector, { x: 10.6, y: 6, state: 'working' });
  b.task = { type: 'inspect', key, id: key, target: { x: 12, y: 6 }, goal: { x: b.x, y: b.y } };
  const step = (dt) => { g.clock += dt; stepInspector(g, dt, [zone], () => stack, () => false); };
  assert.equal(stack.pen[0].reportedDamage, undefined, 'damage is unknown before the scan completes');
  assert.equal(inspectorFlashlight(b), null, 'the flashlight is off before scanning');
  step(BOX_SECS / 2);
  assert.equal(b.shooting, BOX_SECS / 2);
  const beam = scanBeam(b);
  assert.deepEqual(b.aim, { x: stack.x, y: stack.y, h: height }, 'the scan targets the actual stack');
  assert.ok(inspectorFlashlight(b), 'the flashlight is on during the scan');
  assert.equal(beam.u, 0.5);
  assert.ok(Math.abs(beam.z - height / 2) <= 0.5, 'the beam reaches the middle of the stack halfway through');
  step(BOX_SECS / 2 - 0.01);
  assert.ok(!g.inspections.seen.includes(key), 'inspection does not finish early');
  const light = inspectorFlashlight(b);
  assert.ok(light, 'the flashlight stays on until the photo');
  step(0.02);
  assert.ok(g.inspections.seen.includes(key), 'inspection finishes after the same scan duration');
  assert.equal(inspectorFlashlight(b), null, 'the flashlight turns off when the photo is taken');
  assert.deepEqual(g.photo.scene.state.photoLight, light, 'the photo freezes the flashlight before it switches off');
  assert.ok(g.inspections.photos[key] && g.inspections.sigs[key] === stackSig(stack));
  assert.equal(stack.pen[0].reportedDamage, true, 'the scan reports repairable damage on the box');
  assert.equal(stack.pen[0].reportedWonky, true, 'the scan reports box placement');
  if (height === 1) {
    stack.pen[0].sq = 0;
    stack.touched = true;
    out(b, { x: 10.6, y: 6, state: 'working', shooting: 0 });
    b.task = { type: 'inspect', key, id: key, target: { x: 12, y: 6 }, goal: { x: b.x, y: b.y } };
    step(BOX_SECS + 0.01);
    assert.equal(stack.pen[0].reportedWonky, undefined, 'a clean reinspection replaces the wonky finding');
    assert.equal(stack.pen[0].reportedDamage, true, 'a reinspection retains still-present damage');
  }
}


// A perfect stack photo is shown first, then forgotten: g.photo keeps its
// scene for the card, the retained record is a scene-less verdict stub, and
// no recall memory is created for it.
{
  const g = solo('inspector'), zone = { x: 12, y: 6, color: 0, count: 1 };
  const stack = { x: 12, y: 6, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ crash: 0, sq: 0, shift: 0 }] };
  g.zones = [zone]; g.stacks = [stack];
  const key = '12,6,0', b = out(g.inspector, { x: 10.6, y: 6, state: 'working' });
  b.task = { type: 'inspect', key, id: key, target: { x: 12, y: 6 }, goal: { x: b.x, y: b.y } };
  g.clock += BOX_SECS + 0.01;
  stepInspector(g, BOX_SECS + 0.01, [zone], () => stack, () => false);
  assert.equal(g.photo.ok, true, 'the stack is perfect');
  assert.ok(g.photo.scene, 'the shown card keeps its scene');
  assert.equal(g.inspections.photos[key].ok, true, 'the verdict stub is retained');
  assert.equal(g.inspections.photos[key].scene, undefined, 'the retained stub has no scene');
  assert.equal(g.inspections.photos[key].pens[0].shift, 0, 'the stub keeps the shift finding');
  assert.ok(g.inspections.seen.includes(key), 'the inspection still counts as done');
}

// Inspect from at least one tile beyond the box footprint when a clear viewpoint is reachable.
for (const [label, pen, rotation, off] of [
  ['ordinary', {}, 0, { x: 0, y: 0 }],
  ['rotated wide', { wide: true }, Math.PI / 4, { x: 0.15, y: -0.1 }],
]) {
  const g = solo('inspector'), zone = { x: 12, y: 6, color: 0, count: 1 };
  const stack = { x: 12, y: 6, layers: [0], rots: [rotation], offs: [off], pen: [{ ...pen, crash: 0, sq: 0 }] };
  g.zones = [zone]; g.stacks = [stack];
  const b = out(g.inspector, { x: 8, y: 6, state: 'going-to-work', repath: 0 });
  for (let i = 0; i < 1600 && !g.photo; i++) {
    g.clock += 0.05;
    stepInspector(g, 0.05, [zone], () => stack, () => false);
  }
  assert.ok(g.photo, `${label} stack is photographed`);
  const camera = { x: stack.x - Math.cos(g.photo.view) * g.photo.dist, y: stack.y - Math.sin(g.photo.view) * g.photo.dist };
  const dx = camera.x - stack.x - off.x, dy = camera.y - stack.y - off.y;
  const x = dx * Math.cos(rotation) + dy * Math.sin(rotation), y = -dx * Math.sin(rotation) + dy * Math.cos(rotation);
  const clearance = Math.hypot(Math.max(0, Math.abs(x) - BOX_HALF_X), Math.max(0, Math.abs(y) - halfY(pen)));
  assert.ok(clearance >= 1, `${label} camera clearance ${clearance} is at least one tile`);
  assert.equal(b.shooting, 0, 'the scan finished');
}

// Do not choose a distant viewpoint on the other side of a wall or another stack.
for (const kind of ['wall', 'stack']) {
  const g = solo('inspector'), zone = { x: 12, y: 6, color: 0, count: 1 };
  const stack = { x: 12, y: 6, layers: [0], rots: [0], pen: [{ crash: 0, sq: 0 }] };
  g.zones = [zone]; g.stacks = [stack];
  if (kind === 'wall') g.walls.push({ x: 10.25, y: 4.5, w: 0.2, h: 3 });
  else g.stacks.push({ x: 10.5, y: 6, layers: [1], rots: [0], pen: [{}] });
  out(g.inspector, { x: 8, y: 6, state: 'going-to-work', repath: 0 });
  for (let i = 0; i < 1600 && !g.photo; i++) {
    g.clock += 0.05;
    stepInspector(g, 0.05, [zone], () => stack, () => false);
  }
  assert.ok(g.photo, `the inspector photographs the stack despite the ${kind}`);
  const camera = { x: stack.x - Math.cos(g.photo.view) * g.photo.dist, y: stack.y - Math.sin(g.photo.view) * g.photo.dist };
  const obstacle = kind === 'wall' ? [10.35, 6, 0.1, 1.5] : [10.5, 6, 0.5, 0.5];
  assert.equal(sightHits(camera, stack, ...obstacle), false, `the ${kind} does not block the camera`);
}

// A confined stack is still inspected when no viewpoint has a full tile of clearance.
{
  const g = solo('inspector'), zone = { x: 12, y: 6, color: 0, count: 1 };
  const stack = { x: 12, y: 6, layers: [0], rots: [0], pen: [{ crash: 0, sq: 0 }] };
  g.zones = [zone]; g.stacks = [stack];
  g.walls.push({ x: 10, y: 4, w: 0.15, h: 4 }, { x: 13.85, y: 4, w: 0.15, h: 4 },
    { x: 10, y: 4, w: 4, h: 0.15 }, { x: 10, y: 7.85, w: 4, h: 0.15 });
  out(g.inspector, { x: 10.7, y: 6, state: 'going-to-work', repath: 0 });
  for (let i = 0; i < 1600 && !g.photo; i++) {
    g.clock += 0.05;
    stepInspector(g, 0.05, [zone], () => stack, () => false);
  }
  assert.ok(g.photo, 'the inspector uses a closer fallback instead of abandoning the job');
  const x = stack.x - Math.cos(g.photo.view) * g.photo.dist;
  const y = stack.y - Math.sin(g.photo.view) * g.photo.dist;
  assert.ok(Math.hypot(Math.max(0, Math.abs(x - stack.x) - 0.5), Math.max(0, Math.abs(y - stack.y) - 0.5)) < 1);
}

{
  const g = solo('inspector'), zone = { x: 12, y: 6, color: 0, count: 1 };
  const stack = { x: 12, y: 6, layers: [0], rots: [0], pen: [{}] }, key = '12,6,0';
  g.zones = [zone]; g.stacks = [stack];
  const b = out(g.inspector, { x: 10.6, y: 6, state: 'working' });
  b.task = { type: 'inspect', key, target: { x: 12, y: 6 }, goal: { x: b.x, y: b.y } };
  stepInspector(g, 0.1, [zone], () => stack, () => false);
  assert.ok(inspectorFlashlight(b));
  stepInspector(g, 0.1, [], () => null, () => false);
  assert.equal(inspectorFlashlight(b), null, 'cancelling an inspection switches off the flashlight');
}

// The inspector photographs each completed drop point once, then stays nearby.
{
  const g = newGame(1, 0);
  g.stacks = [];
  const zs = g.zones.slice(0, 2);
  assert.equal(zs.length, 2);
  run(g, NONE, 2);
  assert.equal(g.inspector.show, 0, 'nothing is inspected while no drop point is done');
  g.stacks = zs.map((z) => ({ x: z.x, y: z.y, layers: Array(z.count).fill(z.color), pen: Array.from({ length: z.count }, () => ({ crash: 0, sq: 0 })), rots: Array(z.count).fill(0) }));
  const spots = [[1, 1], [g.w - 1, 1], [1, g.h - 1], [g.w - 1, g.h - 1]].map(([x, y]) => ({ x, y, d: Math.min(Math.hypot(x - g.hatch.x, y - g.hatch.y), ...g.zones.map((z) => Math.hypot(x - z.x, y - z.y))) }));
  Object.assign(g.fl, spots.sort((a, b) => b.d - a.d)[0]);
  const done = g.zones.filter((z) => zoneDone(g, z));
  assert.ok(done.length >= 1, 'drop points are done');
  assert.equal(flaggedStacks(g).length, 0, 'nothing is flagged before the inspector has looked');
  let t = 0, flashes = 0, prev = 0;
  while (g.inspections.seen.length < done.length && t < 120) {
    update(g, NONE, 1 / 120); t += 1 / 120;
    if (g.inspector.flash > prev) {
      flashes++;
      assert.ok(g.hits.some((h) => h.check === 'perfect' || h.check === 'warn'), 'each photo produces a verdict label');
      const dv = Math.atan2(Math.sin(2 * (g.photo.view - (g.photo.rots[0] ?? 0) - Math.PI / 4)), Math.cos(2 * (g.photo.view - (g.photo.rots[0] ?? 0) - Math.PI / 4))) / 2;
      assert.ok(Math.abs(dv) < 0.5, 'photographed from a corner, so two sides of the stack show');
    }
    prev = g.inspector.flash;
  }
  assert.equal(g.inspections.seen.length, done.length, 'all completed drop points were photographed');
  assert.equal(flashes, done.length, 'one photo each');
  assert.ok(g.photo && g.photo.n === done.length && typeof g.photo.ok === 'boolean' && g.photo.layers.length > 0, 'each photo leaves a snapshot for the popup');
  assert.ok(g.stacks.every((s) => g.inspections.sigs[`${s.x},${s.y},${s.layers[0]}`] === stackSig(s)), 'inspection fingerprints every photographed stack');
  assert.equal(flaggedStacks(g).length, done.filter((z) => zoneWonky(g, z)).length, 'every inspected crooked stack is flagged with a "!"');
  if (g.stacks.length) { // touching a photographed stack invalidates its report and sends the inspector back
    const st = g.stacks[0];
    Object.assign(g.fl, { x: st.x, y: st.y - 2, a: Math.PI / 2, speed: 0 });
    update(g, { horn: true }, 1 / 120);
    assert.ok(st.pen.every((p) => p.sourceTruck === g.truck.id), 'the player who disturbed the stack is recorded');
    Object.assign(g.fl, spots[0]);
    assert.ok(g.inspections.seen.length < done.length, 'a nudged stack is inspected again');
    assert.ok(!flaggedStacks(g).some((f) => f.x === st.x && f.y === st.y), 'its warning sign is gone');
    assert.ok(!g.inspections.seen.includes(`${st.x},${st.y},${st.layers[0]}`), 'a nudge invalidates the level-wide inspection record');
  }
  assert.ok(g.inspector.roll !== 0, 'the wheels turned while driving');
  run(g, NONE, 60);
  assert.ok(g.inspections.seen.length === done.length, 'reinspection restores the level-wide inspection records');
  g.inspector.idle = 600;
  run(g, NONE, 2);
  assert.equal(g.inspector.mode, 'out', 'it remains out while idle');
  const g3 = newGame(1, 0);
  g3.inspections.seen = ['1,2,0'];
  assert.deepEqual(deserializeGame(JSON.parse(JSON.stringify(serializeGame(g3)))).inspections.seen, ['1,2,0'], 'inspection history is saved with the level');
}

// Replacing the inspector bot does not reset the level's inspection history.
{
  const g = newGame(1, 0), zone = { x: 12, y: 6, color: 0, count: 1 };
  const stack = { x: 12, y: 6, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ crash: 0, sq: 0 }] };
  const key = '12,6,0';
  g.zones = [zone]; g.stacks = [stack];
  g.inspections = { seen: [key], sigs: { [key]: stackSig(stack) }, photos: { [key]: { ok: true } } };
  const oldPhoto = g.inspections.photos[key];
  explodeBot(g, g.inspector);
  assert.equal(g.inspector.seen, undefined, 'replacement bot has no copy of inspection history');
  assert.deepEqual(g.inspections.seen, [key]);
  assert.equal(g.inspections.photos[key], oldPhoto);
  assert.deepEqual(pendingZones(g, [zone], () => stack), [], 'the completed stack is not queued for another scan');
}

{
  const g = solo('inspector');
  out(g.inspector, { x: 3, y: 6, state: 'going-to-work', repath: 0 });
  const zone = { x: 12, y: 6, color: 5, count: 1, wide: true, hx: 0.6, hy: 1.1, a: 0 };
  const stack = { x: zone.x, y: zone.y, layers: [5], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ wide: true, crash: 0, sq: 0, shift: 0 }] };
  const key = `${zone.x},${zone.y},${zone.color}`;
  g.zones = [zone]; g.stacks = [stack];
  let checkedZone = false;
  for (let i = 0; i < 2400 && !g.inspections.seen.includes(key); i++) {
    g.clock += 0.05;
    stepInspector(g, 0.05, [zone], () => stack, (_s, inspectedZone) => {
      checkedZone = true;
      assert.equal(zoneExt(inspectedZone).y, 1.265, 'placement inspection uses the wide zone depth');
      return false;
    });
  }
  assert.ok(checkedZone && g.inspections.seen.includes(key), 'the wide stack was inspected');
  assert.equal(g.inspections.photos[key].pens[0].shift, 0, 'a wide box inside its actual zone is not reported shifted');
}

// Driving into a stack marks it touched (which sends the inspector round again); a stack left alone is not.
{
  const g = newGame(1, 0);
  flatWorld(g);
  g.stacks = [{ x: 10, y: 5, layers: [0], pen: [{ crash: 1, sq: 0 }], rots: [0] }, { x: 3, y: 9, layers: [1], pen: [{ crash: 1, sq: 0 }], rots: [0] }];
  g.fl.x = 5; g.fl.y = 5; g.fl.a = 0; g.H = 3;
  for (let i = 0; i < 6 * 120; i++) update(g, { up: true }, 1 / 120);
  assert.ok(g.stacks[0].touched, 'the forklift hit the stack');
  assert.ok(!g.stacks[1].touched, 'a stack that was left alone is untouched');
  assert.equal(g.stacks[0].pen[0].inspected, undefined, 'inspection is not stored on stack boxes');
  assert.equal(g.stacks[1].pen[0].inspected, undefined, 'untouched boxes also carry no inspection field');
  g.stacks[0].touched = false;
  g.fl.x = g.stacks[0].x - 2; g.fl.a = 0;
  run(g, { horn: true }, 0.1);
  assert.ok(g.stacks[0].touched, 'a honk nudge touches the stacks in range');
  assert.equal(g.stacks[0].pen[0].inspected, undefined, 'a honk does not store inspection status on boxes');
}

// Inspector targeting: nearest reachable drop point; threats are only forklifts driving towards it; route obstacles are ignored until met.
{
  const setup = () => {
    const g = newGame(1, 0);
    g.stacks = g.zones.slice(0, 2).map((z) => ({ x: z.x, y: z.y, layers: Array(z.count).fill(z.color), pen: [], rots: [] }));
    Object.assign(g.fl, { x: 1, y: 1 });
    return g;
  };
  const g = setup(), [z0, z1] = g.zones.slice(0, 2), ins = g.inspector;
  const near = z1; // put the bot beside the second drop point
  Object.assign(ins, { x: near.x + 2.5, y: near.y, mode: 'out', show: 1 });
  update(g, NONE, 1 / 120);
  const keyOf = (z) => `${z.x},${z.y},${z.color}`;
  const nearer = Math.hypot(z0.x - ins.x, z0.y - ins.y) < Math.hypot(z1.x - ins.x, z1.y - ins.y) ? z0 : z1;
  assert.equal(ins.target, keyOf(nearer), 'it goes for the closest reachable drop point');
  const before = ins.path.length, tgt = ins.target, mid = ins.path[Math.floor(before / 2)];
  if (before > 8) { // a parked forklift appears far along the route: ignored until the bot meets it
    Object.assign(g.fl, { x: mid.x, y: mid.y, speed: 0 });
    update(g, NONE, 1 / 120);
    assert.equal(ins.target, tgt, 'an obstacle on the route is ignored until it is met');
    assert.ok(ins.path.length >= before - 2, 'the route is kept');
  }
  const g2 = setup(), i2 = g2.inspector;
  Object.assign(i2, { x: 6, y: 6, mode: 'out', show: 1 });
  Object.assign(g2.fl, { x: 4.5, y: 6, a: 0, speed: 2 });
  update(g2, NONE, 1 / 120);
  assert.ok(i2.state === 'flee', 'a forklift driving towards it scares it');
  const g3 = setup(), i3 = g3.inspector;
  Object.assign(i3, { x: 6, y: 6, mode: 'out', show: 1 });
  Object.assign(g3.fl, { x: 4.5, y: 6, a: Math.PI, speed: 2 });
  update(g3, NONE, 1 / 120);
  assert.ok(i3.state !== 'flee', 'a forklift driving away is ignored');
  const g4 = setup(), i4 = g4.inspector;
  Object.assign(i4, { x: 6, y: 6, mode: 'out', show: 1 });
  Object.assign(g4.fl, { x: 4.5, y: 6, a: 0, speed: 0 });
  update(g4, NONE, 1 / 120);
  assert.ok(i4.state !== 'flee', 'a stationary forklift is ignored');
}

// A wall splits the room: with a forklift in the only gap the bot waits safely until it moves; with a second gap it takes the detour.
{
  const room = (gapsOf) => {
    const g = botGame();
    g.stacks = [];
    g.inspector = null; g.coneBot = null; g.tapeBot = null; g.fixBot = null;
    g.walls = g.walls.slice(0, 4);
    const mx = g.w / 2;
    const wall = (x, y, w, h) => g.walls.push({ x, y, w, h, poly: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] });
    let y0 = 0;
    for (const [a, b] of gapsOf(g.h)) { if (a > y0) wall(mx - 0.1, y0, 0.2, a - y0); y0 = b; }
    wall(mx - 0.1, y0, 0.2, g.h - y0);
    const far = g.hatch.x < mx ? g.w - 2 : 2;
    g.oil = [{ id: 't', x: far, y: g.h / 2, r: 0.163, drops: 1 }];
    return { g, mx, farSide: (x) => (far > mx ? x > mx + 0.5 : x < mx - 0.5) };
  };
  {
    const { g, mx, farSide } = room((h) => [[h / 2 - 0.9, h / 2 + 0.9]]);
    // The forklift stands in the gap, nose through it.
    g.fl.x = mx - 1.0; g.fl.y = g.h / 2; g.fl.a = 0;
    let crossed = false, waited = false;
    for (let i = 0; i < 120 * 25; i++) {
      g.fl.x = mx - 1.0; g.fl.y = g.h / 2; g.fl.a = 0;
      update(g, NONE, 1 / 120);
      if (g.bot.show > 0 && farSide(g.bot.x)) crossed = true;
      if (g.bot.waiting) waited = true;
    }
    assert.ok(waited && !crossed && g.oil.length, 'the bot waits while the only way is blocked');
    assert.equal(g.bot.generation || 0, 0, 'a forklift blockage does not replace the cleaner');
    assert.equal(g.bot.routeFailures || 0, 0, 'waiting does not consume route failures');
    assert.ok(g.bot.routeLoiter?.truckWait, 'the cleaner waits for forklift movement instead of retrying');
    assert.ok(Math.hypot(g.bot.x - g.fl.x, g.bot.y - g.fl.y) < 4, 'the cleaner waits close to the blocking forklift');
    assert.ok(truckGap(g, g.bot) > -BOT_R * 0.5, 'and is not run over');
    g.fl.x = mx; g.fl.y = 1;
    let t = 0;
    while (g.oil.some((o) => o.id === 't') && t++ < 120 * 90) update(g, NONE, 1 / 120);
    assert.ok(!g.oil.some((o) => o.id === 't'), 'it gets through and cleans the original spill once the way is free');
  }
  {
    const { g, mx } = room((h) => [[1.2, 3.2], [h - 3.2, h - 1.2]]);
    let t = 0;
    while (g.oil.length && t++ < 120 * 90) {
      g.fl.x = mx - 1.0; g.fl.y = 2.2; g.fl.a = 0; g.fl.speed = 0; // blocks the upper gap
      update(g, NONE, 1 / 120);
    }
    assert.ok(!g.oil.length, 'the bot finds the other gap');
  }
}

// A bot that had to flee from a forklift afterwards favours spills far from forklifts over nearby ones.
{
  const pick = (spooked) => {
    const g = botGame();
    clearOf(g, g.hatch);
    flatWorld(g); // both spills reachable; only forklift distance decides
    g.stacks = [];
    g.fl.x = 1; g.fl.y = 6; g.fl.a = 0;
    // the 'far' spill is a slightly bigger puddle (cleaned later), so only the forklift distance can make a bot prefer it
    g.oil = [{ id: 'near', x: 3, y: 6, r: 0.2, drops: 1 }, { id: 'far', x: 8, y: 6, r: 0.2, drops: 1.25 }];
    Object.assign(g.bot, { mode: 'out', show: 1, x: 5.5, y: 6 });
    if (spooked) g.bot.spookedUntil = g.clock + 10;
    update(g, NONE, 1 / 120);
    return g.bot.goal && g.oil.find((o) => o.x === g.bot.goal.x && o.y === g.bot.goal.y)?.id;
  };
  assert.equal(pick(false), 'far', 'a calm bot rejects a spill within the forklift clearance');
  assert.equal(pick(true), 'far', 'a spooked bot goes for the one far from the forklift');
}

// A damaged stack is never "perfect": the inspector's photo says so and lists the damage.
{
  const g = newGame(1, 0);
  const z = g.zones[0];
  g.stacks = [{ x: z.x, y: z.y, layers: Array(z.count).fill(z.color), rots: Array(z.count).fill(0), offs: Array(z.count).fill(0).map(() => ({ x: 0, y: 0 })), a: 0, pen: Array(z.count).fill(0).map(() => ({ crash: 0, sq: 0 })) }];
  g.stacks[0].pen[0].crash = 12;
  const spots = [[1, 1], [g.w - 1, 1], [1, g.h - 1], [g.w - 1, g.h - 1]].map(([x, y]) => ({ x, y, d: Math.min(Math.hypot(x - g.hatch.x, y - g.hatch.y), ...g.zones.map((q) => Math.hypot(x - q.x, y - q.y))) }));
  Object.assign(g.fl, spots.sort((a, b) => b.d - a.d)[0]);
  for (let t = 0; t < 120 && !g.photo; t += 1 / 120) update(g, NONE, 1 / 120);
  assert.ok(g.photo, 'the stack was photographed');
  assert.equal(g.photo.ok, false, 'damage means no GOOD JOB');
  assert.equal(g.photo.pens[0].crash, 12);
  assert.ok(g.photo.scene?.state.stacks.some((s) => s.x === z.x && s.y === z.y), 'the real warehouse scene is captured');
  const camX = g.photo.scene.origin.x - Math.cos(g.photo.view) * g.photo.dist;
  const camY = g.photo.scene.origin.y - Math.sin(g.photo.view) * g.photo.dist;
  assert.ok(Math.hypot(camX - (g.inspector.x + Math.cos(g.inspector.a) * 0.3), camY - (g.inspector.y + Math.sin(g.inspector.a) * 0.3)) < 1e-8, 'the camera is at the inspector lens');
  assert.equal(flaggedStacks(g).length, 1, 'a photographed damaged stack gets the floating "!"');
  const fl = flaggedStacks(g)[0];
  assert.ok(fl.damaged && !fl.wonky, 'damage only');
  assert.equal(flagSymbol(fl, 0), 'damaged');
  assert.equal(flagSymbol({ wonky: true, damaged: false }, 0), 'wonky');
  assert.deepEqual([0, 1, 2, 3].map((t) => flagSymbol({ wonky: true, damaged: true }, t + 0.5)), ['wonky', 'damaged', 'wonky', 'damaged'], 'both problems alternate');
  g.stacks[0].pen[0].wide = true;
  assert.equal(flaggedStacks(g).length, 0, 'damage that cannot be repaired is not flagged');
  g.stacks[0].pen[0].wide = false;
  const fresh = newGame(1, 0);
  fresh.photo = g.photo;
  const back = deserializeGame(JSON.parse(JSON.stringify(serializeGame(fresh))));
  assert.deepEqual(back.photo, JSON.parse(JSON.stringify(g.photo)), 'the last picture survives save and load');
}

// In Hard mode the inspector reveals whether each box is turned, shifted, or both.
{
  const g = newGame(1, 0, true);
  const z = g.zones[0];
  const s = { x: z.x, y: z.y, layers: [z.color, z.color], a: Math.PI / 8,
    rots: [Math.PI / 8, 0], offs: [{ x: 0, y: 0 }, { x: 0, y: 0.22 }] };
  z.count = 2;
  g.stacks = [s];
  clearOf(g, z);
  assert.equal(flaggedStacks(g).length, 0);
  assert.equal(score(g, true), 200);
  for (let t = 0; t < 120 && !g.photo; t += 1 / 120) update(g, NONE, 1 / 120);
  assert.ok(g.photo, 'hard stack was photographed');
  assert.equal(g.photo.ok, false);
  assert.deepEqual(issues(g.photo), ['Box 1 is rotated', 'Box 2 is shifted sidewise']);
  const fresh = newGame(1, 0, true);
  fresh.photo = g.photo;
  const restored = deserializeGame(JSON.parse(JSON.stringify(serializeGame(fresh))));
  assert.deepEqual(issues(restored.photo), issues(g.photo), 'inspector direction details survive save and load');
  assert.equal(score(g, true), score(g), 'reported placement losses now show in the live score');
  assert.equal(flaggedStacks(g)[0].wonky, true);

  s.rots[1] = Math.PI / 8;
  update(g, NONE, 1 / 120);
  assert.equal(g.photo, null, 'the old report no longer applies');
  assert.equal(score(g, true), 200);
  for (let t = 0; t < 120 && !g.photo; t += 1 / 120) update(g, NONE, 1 / 120);
  assert.ok(g.photo, 'changed stack was photographed again');
  assert.equal(issues(g.photo)[1], 'Box 2 is rotated and shifted lengthwise and sidewise');

  s.rots[1] = Math.PI / 2;
  update(g, NONE, 1 / 120);
  for (let t = 0; t < 120 && !g.photo; t += 1 / 120) update(g, NONE, 1 / 120);
  assert.ok(g.photo, 'the stack is re-inspected after turning');
  assert.equal(issues(g.photo)[1], 'Box 2 is shifted lengthwise', 'the same world displacement follows the turned box axis');
  delete g.inspections.photos;
  assert.equal(issues(endPhotos(g)[0])[1], 'Box 2 is shifted lengthwise', 'a generated gallery report uses the same box-relative directions');
}

// End of level: every stack gets a picture with the points it contributed, longest-dormant stack first; a missing photo is faked from the stack.
{
  const g = newGame(1, 0);
  const [z0, z1] = g.zones;
  g.stacks = [z0, z1].map((z, i) => ({ x: z.x, y: z.y, layers: Array(z.count).fill(z.color), rots: Array(z.count).fill(0), offs: Array(z.count).fill(0).map(() => ({ x: 0, y: 0 })), a: 0, pen: Array(z.count).fill(0).map((_, j) => ({ crash: i || j ? 0 : 10, sq: 0 })) }));
  const mk = (t) => ({ n: 1, t, ok: true, layers: [0], pens: [{ crash: 0 }], at: { x: 0, y: 0 } });
  g.inspections.photos = { [`${z1.x},${z1.y},${z1.color}`]: mk(20) };
  g.clock = 50;
  const list = endPhotos(g);
  assert.equal(list.length, 2, 'a stack without a photo gets a faked one');
  assert.deepEqual(list.map((p) => p.t), [20, 50], 'the stack dormant longest comes first');
  const fake = list[1];
  assert.equal(fake.score.crash, 10);
  assert.equal(fake.score.total, fake.score.base - 10, 'damage is deducted from the stack points');
  assert.equal(fake.ok, false, 'a faked picture of a damaged stack is not perfect');
  assert.equal(fake.pens[0].crash, 10);
  assert.equal(fake.layers.length, g.stacks[0].layers.length);
  assert.equal(list[0].score.total, list[0].score.base, 'a perfect stack scores its full points');
  assert.equal(endPhotos(g)[0], list[0], 'one stable object per picture');

  // The reel re-synthesises a perfect stack photo's scene from the stack
  // still on its zone (its inspections entry is only a verdict stub).
  const key = `${z1.x},${z1.y},${z1.color}`;
  g.inspections.seen = [key];
  g.inspections.sigs = { [key]: stackSig(g.stacks[1]) };
  const stub = { ...g.inspections.photos[key], view: 0.5, dist: 2 };
  assert.ok(stackPhotoScene(g, key, stub)?.state, 'current perfect stub gets a real scene');
  assert.equal(stackPhotoScene(g, key, { ...stub, t: 21 }), null, 'a different capture gets none');
  g.stacks[1].touched = true;
  assert.equal(stackPhotoScene(g, key, stub), null, 'a touched stack gets none');
}

// Emergence is a straight line square to the hatch wall.
{
  const g = botGame(), h = g.hatch;
  g.stacks = []; clearOf(g, h);
  g.oil = [{ id: 't', x: h.x + h.nx * 4, y: h.y + h.ny * 4, r: 0.163, drops: 1 }];
  let sliding = 0, t = 0, prev = null;
  while (g.bot.show < 1 || !sliding) {
    if (g.bot.show === 0 || g.bot.show === 1) prev = null;
    update(g, NONE, 1 / 120); t += 1 / 120;
    if (g.bot.show > 0 && g.bot.show < 1) {
      sliding++;
      assert.ok(Math.abs(Math.sin(g.bot.a - h.a)) < 0.06, 'square to the wall while sliding');
      if (prev) assert.ok((g.bot.x - prev.x) * Math.cos(g.bot.a) + (g.bot.y - prev.y) * Math.sin(g.bot.a) > 0, 'drives forwards, in and out');
      prev = { x: g.bot.x, y: g.bot.y };
      assert.ok(Math.abs((g.bot.x - h.x) * h.ny - (g.bot.y - h.y) * h.nx) < 1e-6, 'stays on the straight line out of the hatch while sliding');
    }
    assert.ok(t < 90, 'bot emerges');
  }
}

// Bots turn at a limited speed, whatever they are doing.
{
  const g = botGame();
  g.stacks = []; clearOf(g, g.hatch);
  g.oil = [{ id: 't', x: g.hatch.x + g.hatch.nx * 4 + 3, y: g.hatch.y + g.hatch.ny * 4, r: 0.163, drops: 1 }];
  let prev = null, maxTurn = 0;
  for (let i = 0; i < 120 * 30; i++) {
    update(g, NONE, 1 / 120);
    const b = g.bot;
    if (prev !== null && b.show === 1) {
      const turn = Math.abs(Math.atan2(Math.sin(b.a - prev), Math.cos(b.a - prev)));
      const limit = b.state === 'flee' ? FLEE_TURN_RATE : TURN_RATE;
      assert.ok(turn <= limit / 120 + 1e-9, `turns at most ${limit} rad/s`);
      maxTurn = Math.max(maxTurn, turn);
    }
    prev = b.show === 1 ? b.a : null;
  }
  assert.ok(maxTurn > 0, 'the bot turns');
}

// Bots keep their size when they appear: they slide out of the wall through the hatch instead of scaling up.
{
  const g = botGame(), h = g.hatch, b = { x: 5 + h.nx, y: 5 + h.ny, show: 1 };
  const d = (show) => { const p = botDrawPos({ ...b, show }, h); return (p.x - b.x) * h.nx + (p.y - b.y) * h.ny; };
  assert.equal(d(1), 0, 'fully out: at its real position');
  assert.ok(d(0.5) < 0 && d(0) < d(0.5), 'part way: further into the wall (behind the hatch line)');
  assert.ok(-d(0) >= BOT_R + 0.1, 'hidden: at least from its home position back to the wall face');
}

// An inspector boxed in by a solid obstacle (e.g. a repair mast) walks out of it instead of sitting stuck.
{
  const g = newGame(2, 0);
  const m = g.repair.mast;
  g.inspector.show = 1; g.inspector.mode = 'out';
  g.inspector.x = m.x + m.w / 2; g.inspector.y = m.y + m.h / 2;
  run(g, NONE, 20);
  assert.ok(Math.hypot(g.inspector.x - (m.x + m.w / 2), g.inspector.y - (m.y + m.h / 2)) > 1, 'the inspector got out from inside the mast');
}

// A forklift running over the inspector next to a wall never leaves it inside the wall.
{
  const g = newGame(2, 0);
  const m = g.repair.mast;
  g.inspector.show = 1; g.inspector.mode = 'out';
  g.inspector.x = m.x - BOT_R - 0.05; g.inspector.y = m.y + m.h / 2;
  g.fl.x = g.inspector.x - 1.2; g.fl.y = g.inspector.y; g.fl.a = 0;
  for (let i = 0; i < 240; i++) {
    update(g, { up: true }, 1 / 120);
    const dx = Math.max(m.x - g.inspector.x, 0, g.inspector.x - m.x - m.w), dy = Math.max(m.y - g.inspector.y, 0, g.inspector.y - m.y - m.h);
    assert.ok(Math.hypot(dx, dy) > 0.01, 'the inspector is never inside the mast');
  }
}

// Stack targets retain their corners even beside other drop points.
{
  const g = newGame(1, 0);
  const a = { color: 0, x: 4, y: 4, w: 4, h: 2 };
  const left = { x: 5, y: 5, color: 0, count: 1 }, right = { x: 6.6, y: 5, color: 0, count: 1 };
  const stack = (z, pen = { crash: 0, sq: 0 }) => ({ x: z.x, y: z.y, layers: [z.color], rots: [0], offs: [{ x: 0, y: 0 }], pen: [pen] });
  g.zones = [left, right]; g.areas = [a]; g.stacks = [stack(left), stack(right)];
  const onlyLeft = coneTargets(g, [left]);
  assert.equal(onlyLeft.length, 4, 'the first stack gets all four corner targets');
  const both = coneTargets(g, [left, right]);
  assert.equal(both.filter((c) => c.id.startsWith('stack:')).length, 8, 'neighbouring stacks keep their own targets');
  assert.equal(new Set(both.map((c) => c.id)).size, both.length);
  const third = { x: 8.2, y: 5, color: 0, count: 1 };
  g.zones.push(third);
  const middle = coneTargets(g, [right]);
  assert.equal(middle.length, 4, 'a stack between adjacent points retains its targets');
  g.zones = [left, { ...right, x: 7 }];
  assert.equal(coneTargets(g, [left]).length, 4, 'a separated point does not block corners');
  g.zones = [left, { ...right, x: 5, y: 6.6 }];
  assert.equal(coneTargets(g, [left]).length, 4, 'vertical neighbours retain all targets');
  g.zones = [left, { ...right, x: 6.6, y: 6.6 }];
  assert.equal(coneTargets(g, [left]).length, 4, 'diagonal neighbours retain all targets');
  g.zones = [left, right];
  g.stacks[0].rots[0] = Math.PI / 4;
  for (const c of coneTargets(g, [left])) {
    const dx = c.x - left.x, dy = c.y - left.y;
    const localX = (dx + dy) / Math.SQRT2, localY = (dy - dx) / Math.SQRT2;
    assert.ok(Math.abs(Math.abs(localX) - (BOX_HALF_X + 0.18)) < 1e-9 && Math.abs(Math.abs(localY) - (halfY(g.stacks[0].pen[0]) + 0.18)) < 1e-9, 'rotated markers remain at the stack corners');
  }
  g.stacks[0].rots[0] = 0;
  g.stacks[0].pen[0].wide = true;
  g.zones = [left, { ...right, x: 5, y: 7 }];
  const wide = coneTargets(g, [left]);
  assert.equal(wide.length, 4, 'wide stacks also retain adjacent targets');
  assert.ok(wide.every((c) => Math.abs(Math.abs(c.y - left.y) - 1.18) < 1e-9), 'wide stack corners use the full footprint');
  delete g.stacks[0].pen[0].wide;
  g.zones = [left]; g.areas = [{ color: 0, x: 4, y: 4, w: 2, h: 2 }];
  g.oil = [{ id: 'spill-1', x: 10, y: 10, r: 0.4, drops: 1 }];
  const solo = coneTargets(g, [left]);
  assert.equal(solo.filter((c) => c.id.startsWith('spill:')).length, 4);
  assert.equal(solo.filter((c) => c.id.startsWith('stack:')).length, 4, 'wonky or damaged completed stacks still get marked');
  // A saved bot activity level from before they were removed changes
  // nothing: stack/spill cones are targeted exactly as at Normal.
  g.botLevel = 'minimal'; g.calmBots = true;
  assert.deepEqual(coneTargets(g, [left]), solo, 'legacy minimal/calm fields do not suppress cones');
}

// Inspected stack targets inside drop points need no cones.
{
  const g = newGame(1, 0);
  flatWorld(g);
  const left = { x: 5, y: 5, color: 0, count: 1 }, right = { x: 6.6, y: 5, color: 0, count: 1 };
  const stack = (z) => ({ x: z.x, y: z.y, layers: [0], pen: [{ crash: 1, sq: 0 }], rots: [0] });
  g.zones = [left, right]; g.areas = [{ color: 0, x: 4, y: 4, w: 4, h: 2 }];
  g.stacks = [stack(left)]; g.bot = null; g.tapeBot = null; g.oil = [];
  Object.assign(g.fl, { x: 2, y: 2, a: 0, speed: 0 });
  stepConeBot(g, 0.05, [left]);
  assert.equal(g.coneBot.mode, 'hidden', 'a filled but uninspected point does not start the cone bot');
  for (let i = 0; i < 120 * 90 && !g.inspections.seen.includes('5,5,0'); i++) update(g, NONE, 1 / 120);
  assert.ok(g.inspections.seen.includes('5,5,0'), 'the inspector photographs the first stack');
  for (let i = 0; i < 120; i++) update(g, NONE, 1 / 120);
  assert.equal(g.cones.length, 0, 'targets inside the drop point need no cones');
  assert.equal(zoneDone(g, right), false, 'the neighbouring point is still unfinished');
  g.stacks.push(stack(right));
  stepConeBot(g, 0.05, [left, right]);
  assert.ok(!g.cones.some((c) => c.goalId.startsWith('stack:6.6,5,0:')), 'a newly filled point waits for its own inspection');
  for (let i = 0; i < 120 * 90 && !g.inspections.seen.includes('6.6,5,0'); i++) update(g, NONE, 1 / 120);
  assert.ok(g.inspections.seen.includes('6.6,5,0'));
  assert.ok(!g.cones.some((c) => c.goalId.startsWith('stack:6.6,5,0:')), 'a complete area gets no new stack cones');
  assert.equal(g.cones.length, 0, 'drop-point targets remain satisfied');
}

// Completed areas retain existing undisturbed cones until taping is complete.
{
  const g = newGame(1, 0), b = g.coneBot;
  flatWorld(g);
  const area = { color: 0, x: 4, y: 4, w: 4, h: 2 };
  const left = { x: 5, y: 5, color: 0, count: 1 }, right = { x: 7, y: 5, color: 0, count: 1 };
  g.areas = [area]; g.zones = [left, right];
  g.stacks = [left, right].map((z) => ({ x: z.x, y: z.y, layers: [0], rots: [0], pen: [{}] }));
  g.oil = []; g.tapes = []; g.bot = null; g.tapeBot = null;
  g.inspector = { seen: ['5,5,0', '7,5,0'] };
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  Object.assign(b, { x: 3, y: 3, a: 0, show: 1, mode: 'out', path: [], repath: 0 });
  const makeCone = (id, x, extra = {}) => ({ id, goalId: `old:${id}`, x, y: 4.2,
    placedX: x, placedY: 4.2, tipped: false, squished: false, ...extra });
  g.cones = [makeCone('keep', 4.3), makeCone('crushed', 5.3, { squished: true }),
    makeCone('tipped', 6.3, { tipped: true }), makeCone('moved', 7.3, { placedX: 7 })];
  const step = (done = [left, right]) => { g.clock += 0.05; stepConeBot(g, 0.05, done); };
  for (let i = 0; i < 2400 && g.cones.length > 1; i++) step();
  assert.deepEqual(g.cones.map((c) => c.id), ['keep'], 'damaged and moved cones are collected, but the intact cone waits');
  for (let i = 0; i < 100; i++) step();
  assert.deepEqual(g.cones.map((c) => c.id), ['keep'], 'a completed area gets no replacement cones before tape');
  g.tapes = [{ key: areaMarkKey(area), ...area, broken: true }];
  for (let i = 0; i < 100; i++) step();
  assert.equal(g.cones.length, 1, 'partial tape does not release the cone');
  g.tapes[0].broken = false;
  for (let i = 0; i < 2400 && g.cones.length; i++) step();
  assert.equal(g.cones.length, 0, 'completed tape releases the old cone for collection');
  g.tapes = [];
  for (let i = 0; i < 100; i++) step([left]);
  assert.equal(g.cones.length, 0, 'targets inside the drop point remain satisfied');
}

// Cone collection follows the tape bot's actual installation progress.
{
  const g = newGame(1, 0), area = { color: 0, x: 4, y: 4, w: 4, h: 4 };
  flatWorld(g);
  g.areas = [area];
  const stackAt = fillTapeAreas(g, [area]), z = g.zones[0];
  g.oil = []; g.cones = [{ id: 'handoff', goalId: 'old:0', x: 4.5, y: 4.5, placedX: 4.5, placedY: 4.5 }];
  g.tapes = []; g.bot = null;
  scanTapeZone(g, z, stackAt(z));
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  Object.assign(g.coneBot, { x: 3, y: 3, show: 1, mode: 'out', path: [], repath: 0 });
  Object.assign(g.tapeBot, { x: 9, y: 9, show: 1, mode: 'out', path: [], repath: 0 });
  for (let i = 0; i < 6000 && !g.tapes.some((t) => !t.broken); i++) {
    g.clock += 0.05;
    stepConeBot(g, 0.05, [z], stackAt);
    stepTapeBot(g, 0.05, [z], stackAt, () => false);
    assert.ok(g.cones.some((c) => c.id === 'handoff'), 'the cone remains while tape is incomplete');
  }
  assert.ok(g.tapes.some((t) => !t.broken), 'the tape bot completes the outline');
  for (let i = 0; i < 2400 && g.cones.length; i++) {
    g.clock += 0.05;
    stepConeBot(g, 0.05, [z], stackAt);
    stepTapeBot(g, 0.05, [z], stackAt, () => false);
  }
  assert.equal(g.cones.length, 0, 'the cone bot collects the cone after installation');
}

// Cone replacement pauses in the active tape area, but fallen cones are still collected.
{
  const g = solo('coneBot', 'tapeBot'), area = { color: 0, x: 4, y: 4, w: 4, h: 4 }, key = areaMarkKey(area);
  g.areas = [area];
  const stackAt = fillTapeAreas(g, [area]), zone = g.zones[0];
  g.inspector = null; g.tapes = []; g.cones = [];
  scanTapeZone(g, zone, stackAt(zone));
  g.zones = [];
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  Object.assign(g.coneBot, { x: 3, y: 3, show: 1, mode: 'out', state: 'loiter', path: [], repath: 0 });
  Object.assign(g.tapeBot, { show: 1, state: 'working', workKey: null, tapeJob: null });
  const step = () => { g.clock += 0.05; stepConeBot(g, 0.05, [zone], stackAt); };
  step();
  assert.equal(g.coneBot.task?.type, 'place', 'a missing cone is normally replaced before tape starts');

  g.tapes = [{ ...area, key, broken: true }];
  g.tapeBot.workKey = key;
  g.tapeBot.tapeJob = { key, phase: 'draw' };
  step();
  assert.notEqual(g.coneBot.task?.type, 'place', 'an in-progress replacement is cancelled when taping starts');

  const target = coneTargets(g, [zone], stackAt, [zone]).find((candidate) => candidate.stackCenter);
  assert.ok(target, 'the zone has a cone target');
  g.cones.push({ id: 'fallen-during-taping', goalId: target.id, x: target.x, y: target.y,
    placedX: target.x, placedY: target.y, tipped: true, squished: false });
  for (let i = 0; i < 2400 && g.cones.length; i++) step();
  assert.equal(g.cones.length, 0, 'fallen cones remain collectible while the area is being taped');
  for (let i = 0; i < 100; i++) {
    step();
    assert.notEqual(g.coneBot.task?.type, 'place', 'no replacement starts while the tape job is active');
  }
  g.tapeBot.workKey = null; g.tapeBot.tapeJob = null;
  for (let i = 0; i < 300 && g.coneBot.task?.type !== 'place'; i++) step();
  assert.equal(g.coneBot.task?.type, 'place', 'replacement resumes after the tape job releases the area');
}

// Drop-point targets cancel pending spawns; completed areas still protect pickups.
{
  const g = newGame(1, 0), b = g.coneBot;
  flatWorld(g);
  const area = { color: 0, x: 4, y: 4, w: 2, h: 2 };
  const z = { x: 5, y: 5, color: 0, count: 1 };
  g.areas = [area]; g.zones = [z]; g.stacks = []; g.oil = []; g.tapes = [];
  g.bot = null; g.inspector = null; g.tapeBot = null;
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  Object.assign(b, { x: 4.2, y: 4.2, a: 0, show: 1, mode: 'out', state: 'working', path: [], repath: 0 });
  startSpawn(b, { commit: 'cone', size: 0.26, at: b,
    data: { id: 'pending', goalId: 'old:0', target: { x: 5, y: 5 } } });
  b.seq.phase = 'free'; b.seq.t = 0;
  stepConeBot(g, 0.05, [z]);
  assert.ok(!g.cones.some((c) => c.id === 'pending'), 'a spawn for a drop-point target is cancelled');

  const cone = { id: 'pending-pickup', goalId: 'old:1', x: 4.2, y: 4.2, placedX: 4.2, placedY: 4.2 };
  g.cones = [cone];
  b.seq = { kind: 'despawn', phase: 'reverse', commit: 'cone', at: { x: cone.x, y: cone.y },
    data: { id: cone.id }, speed: 2, stuck: 0 };
  stepConeBot(g, 0.05, [z]);
  assert.ok(g.cones.includes(cone), 'a pending pickup is cancelled');
}

// Area tape requires all points, square placement, no repairable damage and full barrels.
{
  const g = newGame(1, 0);
  const z = { x: 5, y: 5, color: 0, count: 1 }, area = { color: 0, x: 4, y: 4, w: 2, h: 2 };
  const s = { x: 5, y: 5, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ crash: 0, sq: 0 }] };
  g.zones = [z]; g.areas = [area]; g.stacks = [s];
  const stackAt = () => s, done = [z], clean = () => false;
  assert.equal(areaComplete(g, area, stackAt, done, clean), true);
  assert.equal(areaComplete(g, area, stackAt, [], clean), false, 'an empty point is not complete');
  assert.equal(areaComplete(g, area, stackAt, done, () => true), false, 'wonkiness blocks tape');
  const second = { x: 7, y: 5, color: 0, count: 1 }, s2 = { ...s, x: second.x, y: second.y };
  g.zones.push(second); g.areas = [{ color: 0, x: 4, y: 4, w: 4, h: 2 }]; g.stacks.push(s2);
  assert.equal(areaComplete(g, g.areas[0], (q) => q === z ? s : s2, [z], clean), false, 'every point in a multi-point area must be complete');
  g.zones = [z]; g.areas = [area]; g.stacks = [s];
  s.pen[0].crash = 1;
  assert.equal(areaComplete(g, area, stackAt, done, clean), false, 'repairable damage blocks tape');
  z.color = 6; z.count = 1;
  const barrel = { x: 5, y: 5, layers: [6, 6], rots: [0, 0], offs: [{ x: 0, y: 0 }, { x: 0, y: 0 }],
    pen: [{ crash: 2, barrelPart: 'base' }, { crash: 2, barrelPart: 'top' }] };
  g.stacks = [barrel]; g.areas = [{ color: 6, x: 4, y: 4, w: 2, h: 2 }];
  assert.equal(areaComplete(g, g.areas[0], () => barrel, [z], clean), false, 'barrel damage blocks tape now that barrels can be repaired');
  barrel.pen.forEach((pen) => { pen.crash = 0; });
  barrel.pen[0].oilDropped = 10;
  assert.equal(areaComplete(g, g.areas[0], () => barrel, [z], clean), false, 'a part-empty barrel blocks tape');
  barrel.pen[0].oilDropped = 0;
  assert.equal(areaComplete(g, g.areas[0], () => barrel, [z], clean), true, 'a full undamaged barrel completes the area');
}

// Spill cones hold their outer positions while a cleaner is working, then adapt once it leaves.
{
  const g = newGame(1, 0), center = mid(g), spill = { id: 'shrinking', ...center, r: 0.2, drops: 1 };
  flatWorld(g); g.stacks = []; g.zones = []; g.areas = []; g.inspector = null; g.oil = [spill];
  const oldRadius = 0.5 + 0.35;
  g.cones = Array.from({ length: 4 }, (_, i) => {
    const a = i * Math.PI / 2, x = spill.x + Math.cos(a) * oldRadius, y = spill.y + Math.sin(a) * oldRadius;
    return { id: `cone:${i}`, goalId: `spill:${spill.id}:${i}`, x, y, placedX: x, placedY: y, tipped: false, squished: false };
  });
  Object.assign(g.bot, { show: 1, mode: 'out', cleaning: true, task: { type: 'spill', id: spill.id } });
  Object.assign(g.coneBot, { show: 1, mode: 'out' });
  stepConeBot(g, 1 / 120, []);
  const heldTargets = coneTargets(g, []).filter((target) => target.id.startsWith(`spill:${spill.id}:`));
  assert.ok(heldTargets.every((target) => Math.abs(Math.hypot(target.x - spill.x, target.y - spill.y) - oldRadius) < 1e-9),
    'targets keep the radius of already placed cones while cleaning');
  assert.equal(g.coneBot.task, null, 'the cone bot does not retrieve the outer cones while cleaning');

  Object.assign(g.bot, { x: 1, y: 1, cleaning: false, task: null });
  stepConeBot(g, 1 / 120, []);
  const movedTargets = coneTargets(g, []).filter((target) => target.id.startsWith(`spill:${spill.id}:`));
  assert.ok(movedTargets.every((target) => Math.abs(Math.hypot(target.x - spill.x, target.y - spill.y) - (spill.r + 0.35)) < 1e-9),
    'targets return to the smaller spill radius once the cleaner leaves');
  for (let i = 0; i < 100 && !g.coneBot.task; i++) {
    g.clock += 0.05;
    stepConeBot(g, 0.05, []);
  }
  assert.equal(g.coneBot.task?.type, 'retrieve', 'the cone bot starts rearranging the outer cones');
}

// An obsolete cone the cone bot cannot reach is burned down with the laser from a spot that sees it, taking 0.5 s.
{
  const g = newGame(1, 0);
  g.stacks = []; g.zones = []; g.areas = []; g.bot = null; g.inspector = null; g.oil = [];
  const cx = g.w / 2, cy = g.h / 2, gap = 0.4, t = 0.2, h = 1.5;
  g.walls.push({ x: cx - h, y: cy - h, w: 2 * h, h: t }, { x: cx - h, y: cy + h - t, w: 2 * h, h: t },
    { x: cx - h, y: cy - h, w: t, h: 2 * h },
    { x: cx + h - t, y: cy - h, w: t, h: h - gap / 2 }, { x: cx + h - t, y: cy + gap / 2, w: t, h: h - gap / 2 });
  g.cones = [{ id: 'trapped', goalId: 'obsolete:1', x: cx, y: cy, a: 0, tipped: false, squished: false }];
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  Object.assign(g.coneBot, { x: cx + 6, y: cy + 6, show: 1, mode: 'out', path: [], repath: 0, state: 'loiter' });
  let doors = false, burnStart = null, burnEnd = null;
  for (let i = 0; i < 120 * 120 && g.cones.length; i++) {
    g.clock += 1 / 120; stepConeBot(g, 1 / 120, []);
    const L = g.coneBot.laser;
    if (L?.phase === 'burn' && burnStart == null) { burnStart = g.clock; doors = coneDoorsOpen(g.coneBot); }
    burnEnd = g.clock;
  }
  assert.equal(g.cones.length, 0, 'the unreachable cone is burned');
  assert.ok(doors, 'the rear doors are open while burning');
  assert.ok(Math.abs(burnEnd - burnStart - 0.5) < 0.02, 'burning takes half a second');
  assert.equal(g.fires.length, 1, 'a fire event is queued for smoke, flames and sound');
}

// A cone shoved into a wall (centre unreachable) is lasered even at close range instead of
// reversing onto it and sliding along the wall; a despawn reverse that makes no progress
// toward its object commits promptly instead of sliding to the corner.
{
  const g = newGame(1, 0);
  flatWorld(g); g.stacks = []; g.areas = []; g.bot = null; g.inspector = null; g.oil = [];
  g.cones = [{ id: 'wall', goalId: 'obsolete:wall', x: 0.13, y: 5.72, a: 0, tipped: true, squished: false }];
  Object.assign(g.fl, { x: 14, y: 1, speed: 0 });
  Object.assign(g.coneBot, { x: 0.375, y: 5.875, a: 0, show: 1, mode: 'out', path: [], repath: 0, state: 'loiter' });
  let laser = false, despawn = false, minY = Infinity;
  const t0 = g.clock;
  for (let i = 0; i < 120 * 30 && g.cones.length; i++) {
    g.clock += 1 / 120; stepConeBot(g, 1 / 120, []);
    laser ||= !!g.coneBot.laser; despawn ||= g.coneBot.seq?.kind === 'despawn';
    minY = Math.min(minY, g.coneBot.y);
  }
  assert.equal(g.cones.length, 0, 'the wall-shoved cone is removed');
  assert.ok(laser && !despawn, 'an unreachable cone centre is lasered, not reversed onto');
  assert.ok(g.clock - t0 < 5 && minY > 5, 'no long wall slide toward the corner');

  g.cones = [{ id: 'wall2', goalId: 'obsolete:wall2', x: 0.13, y: 5.72, a: 0, tipped: true, squished: false }];
  const b = g.coneBot;
  Object.assign(b, { x: 0.375, y: 5.875, a: Math.atan2(5.875 - 5.72, 0.375 - 0.13), show: 1, mode: 'out', path: [], repath: 0, state: 'working', laser: null, task: null });
  startDespawn(b, { commit: 'cone', data: { id: 'wall2' }, at: g.cones[0] });
  minY = Infinity;
  const t1 = g.clock;
  for (let i = 0; i < 120 * 30 && g.cones.length; i++) {
    g.clock += 1 / 120; stepSeq(g, b, 1 / 120);
    minY = Math.min(minY, b.y);
  }
  assert.equal(g.cones.length, 0, 'the despawn commits despite the unreachable centre');
  assert.ok(g.clock - t1 < 3 && minY > 3.5, 'no-progress reverse gives up promptly instead of sliding to the corner');
}

// A tipped stack cone in its corner is retrieved by approach + reverse, not lasered:
// stacks no longer make the centre "unreachable" (only walls and the map edge do).
{
  const g = newGame(1, 0);
  flatWorld(g); g.areas = []; g.bot = null; g.inspector = null; g.oil = []; g.zones = [];
  g.stacks = [{ x: 8, y: 8, layers: [0], a: 0 }];
  g.cones = [{ id: 'stack', goalId: 'obsolete:stack', x: 8.68, y: 8.68, a: 0, tipped: true, squished: false }];
  Object.assign(g.fl, { x: 14, y: 1, speed: 0 });
  Object.assign(g.coneBot, { x: 5, y: 8.68, a: 0, show: 1, mode: 'out', path: [], repath: 0, state: 'loiter' });
  let laser = false, despawn = false;
  for (let i = 0; i < 120 * 60 && g.cones.length; i++) {
    g.clock += 1 / 120; stepConeBot(g, 1 / 120, []);
    laser ||= !!g.coneBot.laser; despawn ||= g.coneBot.seq?.kind === 'despawn';
  }
  assert.equal(g.cones.length, 0, 'the stack cone is removed');
  assert.ok(despawn && !laser, 'the stack cone is retrieved, not lasered');
}

// A reachable cone whose route fails once is skipped and retried, not burned; only
// repeated route failures convert the retrieve into a laser job.
{
  const g = newGame(1, 0);
  g.stacks = []; g.zones = []; g.areas = []; g.bot = null; g.inspector = null; g.oil = [];
  const cx = g.w / 2, cy = g.h / 2, gap = 0.4, t = 0.2, h = 1.5;
  g.walls.push({ x: cx - h, y: cy - h, w: 2 * h, h: t }, { x: cx - h, y: cy + h - t, w: 2 * h, h: t },
    { x: cx - h, y: cy - h, w: t, h: 2 * h },
    { x: cx + h - t, y: cy - h, w: t, h: h - gap / 2 }, { x: cx + h - t, y: cy + gap / 2, w: t, h: h - gap / 2 });
  g.cones = [{ id: 'trapped', goalId: 'obsolete:1', x: cx, y: cy, a: 0, tipped: false, squished: false }];
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  Object.assign(g.coneBot, { x: cx + 6, y: cy + 6, show: 1, mode: 'out', path: [], repath: 0, state: 'loiter' });
  let laserAt = null;
  for (let i = 0; i < 120 * 180 && g.cones.length; i++) {
    g.clock += 1 / 120; stepConeBot(g, 1 / 120, []);
    if (g.coneBot.task?.type === 'laser' && laserAt == null) laserAt = g.clock;
  }
  assert.equal(g.cones.length, 0, 'the repeatedly unroutable cone is eventually burned');
  assert.ok(laserAt > 15, 'the first route failures skip and retry instead of lasering at once');
}

// The debug command makes the cone bot laser every existing cone, even useful ones.
{
  const g = newGame(1, 0);
  g.stacks = []; g.zones = []; g.areas = []; g.bot = null; g.inspector = null;
  g.oil = [{ id: 's', x: g.w / 2, y: g.h / 2, r: 0.3, drops: 1 }];
  g.coneBot.show = 1; g.coneBot.mode = 'out';
  for (let i = 0; i < 120 * 90 && g.cones.length < 4; i++) { g.clock += 1 / 120; update(g, NONE, 1 / 120); }
  assert.equal(g.cones.length, 4);
  laserAllCones(g);
  let fires = 0;
  for (let i = 0; i < 120 * 60 && g.cones.length; i++) { g.clock += 1 / 120; stepConeBot(g, 1 / 120, []); fires = Math.max(fires, g.fires?.length || 0); }
  assert.equal(g.cones.length, 0, 'all cones are lasered');
  assert.ok(fires >= 1);
}

// The cone bot physically places cones, retrieves them when their reason disappears, and restores tipped cones.
{
  const g = newGame(1, 0);
  g.stacks = []; g.zones = []; g.areas = []; g.bot = null; g.inspector = null;
  g.oil = [{ id: 'temporary', x: g.w / 2, y: g.h / 2, r: 0.3, drops: 1, sourceTruck: 1 }];
  g.coneBot.show = 1; g.coneBot.mode = 'out';
  for (let i = 0; i < 120 * 90 && g.cones.length < 4; i++) { g.clock += 1 / 120; update(g, NONE, 1 / 120); }
  assert.equal(g.cones.length, 4, 'cones are placed around a live slick');
  assert.equal(g.coneBot.lastJobTruck, 1, 'cone placement belongs to the spill creator');
  g.oil = [];
  for (let i = 0; i < 120 * 90 && g.cones.length; i++) { g.clock += 1 / 120; update(g, NONE, 1 / 120); }
  assert.equal(g.cones.length, 0, 'the bot stores obsolete cones');
  for (let i = 0; i < 60; i++) update(g, NONE, 1 / 120); // the 0.25 s wait after despawning
  assert.equal(g.coneBot.state, 'loiter', 'after storing its last cone the bot watches the forklift');
  assert.equal(g.coneBot.mode, 'out', 'storing its last cone does not send it straight into the hatch');

  const area = { color: 0, x: 4, y: 4, w: 4, h: 4 };
  const spill = { id: 'inside-tape', x: 6, y: 6, r: 0.2, drops: 1 };
  const tapedTarget = { id: 'spill:inside-tape:0', x: spill.x + spill.r + 0.35, y: spill.y };
  g.zones = []; g.stacks = []; g.areas = [area]; g.oil = [spill];
  g.tapes = [{ key: areaMarkKey(area), ...area, broken: false }];
  g.cones = [{ id: 'taped-cone', goalId: tapedTarget.id, ...tapedTarget, a: 0, tipped: false, squished: false }];
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  Object.assign(g.coneBot, { x: tapedTarget.x, y: tapedTarget.y, show: 1, mode: 'out', path: [], repath: 0 });
  assert.ok(!coneTargets(g, []).some((target) => target.id === tapedTarget.id), 'an intact tape outline suppresses spill markers inside its zone');
  for (let i = 0; i < 120 * 90 && g.cones.length; i++) { g.clock += 1 / 120; stepConeBot(g, 1 / 120, []); }
  assert.equal(g.cones.length, 0, 'the cone bot retrieves cones from a taped-off zone even while the spill remains');

  g.tapes = [];
  const target = { id: 'spill:repair:0', x: g.w / 2, y: g.h / 2 };
  g.oil = [{ id: 'repair', x: target.x, y: target.y, r: 0.2, drops: 1 }];
  g.cones = [{ id: 'damaged-cone', goalId: target.id, x: target.x, y: target.y, a: 0, tipped: true, squished: false }];
  Object.assign(g.coneBot, { x: target.x, y: target.y, show: 1, mode: 'out', path: [], repath: 0 });
  for (let i = 0; i < 120 * 30 && !g.cones.some((c) => c.goalId === target.id && !c.tipped); i++) { g.clock += 1 / 120; update(g, NONE, 1 / 120); }
  assert.ok(g.cones.some((c) => c.goalId === target.id && !c.tipped), 'the bot retrieves and restores a displaced cone');
  const restored = g.cones.find((c) => c.goalId === target.id);
  restored.squished = true;
  for (let i = 0; i < 120 * 30 && !g.cones.some((c) => c.goalId === target.id && !c.squished); i++) { g.clock += 1 / 120; update(g, NONE, 1 / 120); }
  assert.ok(g.cones.some((c) => c.goalId === target.id && !c.squished && c.id !== restored.id), 'the bot replaces a crushed cone where it is still needed');
}

// Obsolete cones go straight into unlimited onboard storage, including a cone from an old save.
{
  const g = newGame(1, 0), b = g.coneBot;
  flatWorld(g); g.stacks = []; g.zones = []; g.areas = []; g.oil = [];
  g.bot = null; g.inspector = null; g.tapeBot = null;
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  Object.assign(b, { x: 8, y: 8, a: 0, mode: 'out', show: 1, path: [], repath: 0,
    carried: { id: 'legacy', goalId: 'old:0' } });
  g.cones = [0, 1, 2].map((i) => ({ id: `old-${i}`, goalId: `old:${i}`, x: 8.1 + i * 0.05, y: 8, a: 0 }));
  for (let i = 0; i < 400 && g.cones.length; i++) stepConeBot(g, 0.05, []);
  assert.equal(g.cones.length, 0, 'several cones are collected without a hatch trip');
  assert.equal(b.carried, null, 'a legacy carried cone is put into storage');
  assert.ok(Math.hypot(b.x - 8, b.y - 8) < 1, 'the bot stays near the collected cones');
  for (let i = 0; i < 10; i++) stepConeBot(g, 0.05, []);
  assert.equal(b.state, 'loiter', 'the bot loiters once collection is finished');
}

// Retrieval must not push its own cone away while approaching or reversing onto it.
for (const corner of [false, true]) {
  const g = newGame(1, 0), b = g.coneBot;
  flatWorld(g); g.stacks = []; g.zones = []; g.areas = []; g.oil = [];
  g.bot = null; g.inspector = null; g.tapeBot = null; g.fixBot = null;
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  const at = corner ? { x: 8.8, y: 8.8 } : { x: 8, y: 8 };
  if (corner) {
    for (const wall of [{ x: 9, y: 5, w: 0.5, h: 4.5 }, { x: 5, y: 9, w: 4.5, h: 0.5 }]) {
      wall.poly = rectPoly(wall.x + wall.w / 2, wall.y + wall.h / 2, wall.w / 2, wall.h / 2);
      g.walls.push(wall);
    }
  }
  const cone = { id: 'pickup', goalId: 'obsolete:0', ...at, a: 0, tipped: true, squished: false,
    placedX: 6, placedY: 6 };
  g.cones = [cone];
  Object.assign(b, { x: 6, y: at.y, a: 0, mode: 'out', show: 1, path: [], repath: 0 });
  let reversing = false, lasering = false;
  for (let i = 0; i < 120 * 10 && g.cones.includes(cone); i++) {
    update(g, NONE, 1 / 120);
    reversing ||= b.seq?.kind === 'despawn' && b.seq.phase === 'reverse';
    lasering ||= !!b.laser;
    assert.equal(cone.x, at.x, 'pickup leaves the cone at its original x');
    assert.equal(cone.y, at.y, 'pickup leaves the cone at its original y');
  }
  // Near a corner the centre is unreachable, so the cone is burned instead of reversed onto.
  assert.ok(corner ? lasering && !reversing : reversing, 'the bot reverses onto the cone to collect it');
  assert.ok(!g.cones.includes(cone), 'the bot collects a displaced cone, including near a corner');
}

// An unreachable target is held until the blocking wall changes.
{
  const g = newGame(1, 0);
  flatWorld(g); g.stacks = []; g.zones = []; g.areas = [];
  g.bot = null; g.inspector = null; g.tapeBot = null;
  g.oil = [{ id: 'blocked', x: 10, y: 8, r: 0.2, drops: 1 }];
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  Object.assign(g.coneBot, { x: 6, y: 8, a: 0, mode: 'out', show: 1, path: [], repath: 0 });
  const wall = { x: 8, y: 0, w: 0.5, h: g.h };
  g.walls.push(wall);
  const [target, ...others] = coneTargets(g, []);
  g.cones = others.map((t) => ({ id: t.id, goalId: t.id, x: t.x, y: t.y, a: 0, tipped: false, squished: false }));
  const step = () => { g.clock += 0.05; stepConeBot(g, 0.05, []); };
  for (let i = 0; i < 300; i++) step();
  assert.ok(!g.cones.some((c) => c.goalId === target.id), 'the unreachable target gets no distant fallback');
  assert.equal(g.coneBot.state, 'loiter', 'the bot idles while all missing targets are held');
  let travel = 0;
  for (let i = 0; i < 160; i++) {
    const before = { x: g.coneBot.x, y: g.coneBot.y };
    step();
    travel += Math.hypot(g.coneBot.x - before.x, g.coneBot.y - before.y);
  }
  assert.ok(travel < 0.1, 'the bot stays parked instead of pacing while the target remains blocked');
  g.walls.splice(g.walls.indexOf(wall), 1);
  for (let i = 0; i < 1200 && !g.cones.some((c) => c.goalId === target.id); i++) step();
  const placed = g.cones.find((c) => c.goalId === target.id);
  assert.ok(placed && Math.hypot(placed.x - target.x, placed.y - target.y) <= 0.25, 'the target is filled after the wall is removed');
}

// Targets inside permanent walls are omitted, but nearby targets and movable masts remain eligible.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 4, y: 6, state: 'loiter' });
  g.zones = []; g.oil = [{ id: 'wall', x: 8, y: 6, r: 0.2 }];
  const [inside, outside, ...others] = coneTargets(g, []);
  const wall = { x: inside.x, y: inside.y - 0.1, w: 0.2, h: 0.2 };
  g.walls.push(wall);
  assert.ok(!coneTargets(g, []).some((t) => t.id === inside.id), 'a target on a wall edge is removed');
  assert.deepEqual(coneTargets(g, [], undefined, [], inside.id), [], 'single-target validation also omits it');
  assert.ok(coneTargets(g, []).some((t) => t.id === outside.id), 'targets outside the wall remain');
  g.cones = [outside, ...others].map((t) => ({ id: t.id, goalId: t.id, x: t.x, y: t.y }));
  b.coneStatus = { [inside.id]: { status: 'blocked', x: inside.x, y: inside.y } };
  stepConeBot(g, 0.05, []);
  assert.equal(b.task, null, 'the bot does not attempt a wall target');
  assert.equal(b.coneStatus[inside.id], undefined, 'a previous wall-target status is discarded');
  wall.mast = true;
  assert.ok(coneTargets(g, []).some((t) => t.id === inside.id), 'a removable repair mast is not permanent geometry');
  delete wall.mast;
  wall.x = inside.x + 0.01;
  assert.ok(coneTargets(g, []).some((t) => t.id === inside.id), 'a target just outside a wall remains eligible');

  g.oil = [];
  g.stacks = [{ x: 8, y: 6, a: 0, layers: [6, 6], rots: [0, 0],
    pen: [{ barrelPart: 'base', barrelId: 'wall', playerTouched: true }, { barrelPart: 'top', barrelId: 'wall' }] }];
  const barrel = coneTargets(g, [])[0];
  Object.assign(wall, { x: barrel.x - 0.1, y: barrel.y - 0.1, w: 0.2, h: 0.2 });
  assert.ok(!coneTargets(g, []).some((t) => t.id === barrel.id), 'barrel targets inside walls are also removed');
}

// Multiple unreachable markers do not receive distant fallback cones.
{
  const g = newGame(1, 0);
  flatWorld(g); g.stacks = []; g.zones = []; g.areas = [];
  g.bot = null; g.inspector = null; g.tapeBot = null;
  g.oil = [{ id: 'isolated', x: 10, y: 8, r: 0.2, drops: 1 }];
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  Object.assign(g.coneBot, { x: 6, y: 8, a: 0, mode: 'out', show: 1, path: [], repath: 0 });
  g.walls.push({ x: 8, y: 0, w: 0.5, h: g.h });
  for (let i = 0; i < 300; i++) { g.clock += 0.05; stepConeBot(g, 0.05, []); }
  assert.equal(g.cones.length, 0, 'unreachable targets remain on hold');
}

// Unreachable placements share navigation data, invalidated when the wall opens.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 6, y: 8 });
  g.zones = []; g.areas = []; g.stacks = [];
  g.oil = [{ id: 'cache', x: 14, y: 8, r: 0.2 }];
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  g.walls.push({ x: 10, y: 0, w: 0.5, h: g.h });
  const targets = coneTargets(g, []);
  let gridBuilds = 0;
  const iterator = g.walls[Symbol.iterator];
  g.walls[Symbol.iterator] = function () {
    if (new Error().stack.includes('at buildGrid ')) gridBuilds++;
    return iterator.call(this);
  };
  assert.equal(conePlacement(g, b, targets[0]), null);
  assert.equal(conePlacement(g, b, targets[1]), null);
  assert.equal(gridBuilds, 1, 'a second target reuses the unchanged navigation grid');
  g.walls.pop();
  assert.ok(conePlacement(g, b, targets[0]), 'opening the wall makes the target reachable');
  assert.equal(gridBuilds, 2, 'changed obstacles invalidate the cached grid');
  Object.assign(g.fl, { x: targets[0].x, y: targets[0].y });
  assert.equal(conePlacement(g, b, targets[0]), null, 'a forklift can block the previously reachable target');
  assert.equal(gridBuilds, 3, 'moving the forklift invalidates the cached grid');
  delete g.walls[Symbol.iterator];
}

// A successful placement route is reused by the worker.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 6, y: 8 });
  g.zones = []; g.areas = []; g.stacks = [];
  g.oil = [{ id: 'route', x: 10, y: 8, r: 0.2 }];
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  const targets = coneTargets(g, []), target = targets[2];
  g.cones = targets.filter((t) => t !== target).map((t) => ({ id: t.id, goalId: t.id, x: t.x, y: t.y }));
  let gridBuilds = 0;
  const iterator = g.walls[Symbol.iterator];
  g.walls[Symbol.iterator] = function () {
    if (new Error().stack.includes('at buildGrid ')) gridBuilds++;
    return iterator.call(this);
  };
  stepConeBot(g, 1 / 120, []);
  assert.equal(b.task?.id, target.id);
  assert.ok(b.path.length, 'the bot follows the placement route');
  assert.equal(gridBuilds, 1, 'the worker does not rebuild the grid for the same route');
  delete g.walls[Symbol.iterator];
}

// Cones satisfy nearby targets independently of their original IDs, including shared targets.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 4, y: 6 });
  g.zones = []; g.areas = []; g.stacks = [];
  g.oil = [{ id: 'a', x: 8, y: 6, r: 0.2 }, { id: 'b', x: 8.2, y: 6, r: 0.2 }];
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  const targets = coneTargets(g, []);
  g.cones = targets.slice(0, 4).map((t, i) => ({
    id: `shared:${i}`, goalId: `unrelated:${i}`, x: t.x + 0.1, y: t.y, tipped: false, squished: false,
  }));
  g.cones[1].retire = true;
  for (let i = 0; i < 200; i++) { g.clock += 0.05; stepConeBot(g, 0.05, []); }
  assert.equal(g.cones.length, 4, 'one cone can serve both spills, including a cone previously marked for retirement');
  assert.equal(b.task, null);
  const first = targets[0];
  g.cones[0].x = first.x + 0.25;
  for (let i = 0; i < 80; i++) { g.clock += 0.05; stepConeBot(g, 0.05, []); }
  assert.equal(g.cones.length, 4, 'a cone exactly 0.25 tiles away still satisfies the target');
  g.cones[0].x = first.x + 0.251;
  for (let i = 0; i < 200 && !b.task && !b.seq; i++) { g.clock += 0.05; stepConeBot(g, 0.05, []); }
  assert.ok(b.task || b.seq, 'a target outside the tolerance needs attention');
}

// Only the drop-point footprint, not its surrounding drop zone, satisfies targets.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 4, y: 6 });
  g.stacks = [];
  g.oil = [{ id: 'zone', x: 8, y: 6, r: 0.2 }];
  const targets = coneTargets(g, []), inside = targets[0], outside = targets[2];
  g.zones = [{ x: inside.x, y: inside.y, color: 0, count: 1 }];
  g.areas = [{ x: 5, y: 4, w: 5, h: 4, color: 0 }];
  g.cones = [targets[1], targets[3]].map((t) => ({ id: t.id, goalId: t.id, x: t.x, y: t.y }));
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  for (let i = 0; i < 1200 && !g.cones.some((c) => c.goalId === outside.id); i++) {
    g.clock += 0.05; stepConeBot(g, 0.05, g.zones);
  }
  assert.ok(g.cones.some((c) => c.goalId === outside.id), 'the surrounding completed drop zone permits cone placement');
  assert.ok(!g.cones.some((c) => c.goalId === inside.id), 'the drop point itself needs no cone');
  assert.notEqual(b.task?.id, inside.id);
}

// Moving a stack releases a held target; the bot first makes an idle move.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 5, y: 8 });
  g.zones = []; g.areas = []; g.oil = [{ id: 'stack-blocked', x: 10, y: 8, r: 0.2 }];
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  const [target, ...others] = coneTargets(g, []);
  const blocker = { x: target.x, y: target.y, layers: [0], rots: [0], pen: [{}] };
  g.stacks = [blocker];
  g.cones = others.map((t) => ({ id: t.id, goalId: t.id, x: t.x, y: t.y }));
  const start = { x: b.x, y: b.y };
  for (let i = 0; i < 120; i++) { g.clock += 0.05; stepConeBot(g, 0.05, []); }
  assert.ok(Math.hypot(b.x - start.x, b.y - start.y) > 0.2, 'the bot moves while waiting');
  assert.ok(!g.cones.some((c) => c.goalId === target.id), 'the stack-blocked target stays on hold');
  Object.assign(blocker, { x: 13, y: 3 });
  for (let i = 0; i < 1200 && !g.cones.some((c) => c.goalId === target.id); i++) {
    g.clock += 0.05; stepConeBot(g, 0.05, []);
  }
  assert.ok(g.cones.some((c) => c.goalId === target.id), 'moving the stack reactivates the target');
}

// A forklift-blocked target loses priority to other reachable work.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 6, y: 5 });
  g.zones = []; g.areas = []; g.stacks = [];
  g.oil = [{ id: 'truck-blocked', x: 10, y: 8, r: 0.2 }, { id: 'free', x: 5, y: 5, r: 0.2 }];
  const blocked = coneTargets(g, []).filter((t) => t.id.startsWith('spill:truck-blocked:'));
  Object.assign(g.fl, { x: blocked[0].x, y: blocked[0].y, a: 0, speed: 0 });
  g.cones = blocked.slice(1).map((t) => ({ id: t.id, goalId: t.id, x: t.x, y: t.y }));
  b.workKey = 'spill:truck-blocked';
  stepConeBot(g, 0.05, []);
  assert.equal(b.task, null, 'the first attempted target is blocked');
  for (let i = 0; i < 10 && !b.task; i++) {
    g.clock += 0.05;
    stepConeBot(g, 0.05, []);
  }
  assert.ok(b.task?.id.startsWith('spill:free:'), 'other targets are chosen ahead of the blocked current target');
}

// A distant moving bot does not repeatedly invalidate an unrelated blocked target.
{
  const g = solo('bot', 'coneBot'), b = out(g.coneBot, { x: 5, y: 8 });
  g.zones = []; g.areas = []; g.oil = [{ id: 'held', x: 10, y: 8, r: 0.2 }];
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  out(g.bot, { x: 16, y: 2, state: 'loiter' });
  const [target, ...others] = coneTargets(g, []);
  g.stacks = [{ x: target.x, y: target.y, layers: [0], rots: [0], pen: [{}] }];
  g.cones = others.map((t) => ({ id: t.id, goalId: t.id, x: t.x, y: t.y }));
  stepConeBot(g, 0.05, []);
  const record = b.coneStatus[target.id];
  assert.equal(record.status, 'blocked');
  for (let i = 0; i < 60; i++) {
    g.clock += 0.05; g.bot.x += 0.001; b.path = [];
    stepConeBot(g, 0.05, []);
  }
  assert.equal(b.coneStatus[target.id], record, 'distant bot movement leaves the hold intact');
  for (let i = 0; i < 50; i++) {
    g.clock += 0.05; b.path = [];
    stepConeBot(g, 0.05, []);
  }
  assert.notEqual(b.coneStatus[target.id], record, 'the hold is eventually retried even without a local change');
}

// A target blocked by a forklift is not retried until its five-second cooldown expires.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 6, y: 5 });
  g.zones = []; g.areas = []; g.stacks = [];
  g.oil = [{ id: 'cooldown', x: 10, y: 8, r: 0.2 }];
  const targets = coneTargets(g, []).filter((target) => target.id.startsWith('spill:cooldown:'));
  const blocked = targets[0];
  g.cones = targets.slice(1).map((target) => ({ id: target.id, goalId: target.id, x: target.x, y: target.y }));
  Object.assign(g.fl, { x: blocked.x, y: blocked.y, a: 0, speed: 0 });
  b.workKey = 'spill:cooldown';
  stepConeBot(g, 0.05, []);
  assert.equal(b.coneStatus[blocked.id].status, 'forklift');
  Object.assign(g.fl, { x: 1, y: 1 });
  for (let i = 0; i < (CONE_FORKLIFT_RETRY_SECS - 0.1) / 0.05; i++) {
    g.clock += 0.05;
    stepConeBot(g, 0.05, []);
    assert.equal(b.task, null, 'the target remains deferred even after the forklift moves');
  }
  for (let i = 0; i < 30 && !b.task; i++) {
    g.clock += 0.05;
    stepConeBot(g, 0.05, []);
  }
  assert.equal(b.task?.id, blocked.id, 'the cone bot retries the target after five seconds');
}

// Closely packed barrels do not trap the cone bot in repeated placement attempts.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 4, y: 6 });
  g.zones = []; g.areas = []; g.oil = [];
  g.stacks = [7, 8, 9].map((x, i) => ({
    x, y: 6, layers: [6, 6], rots: [0, 0],
    pen: [{ barrelPart: 'base', barrelId: `packed-${i}`, playerTouched: true },
      { barrelPart: 'top', barrelId: `packed-${i}` }],
  }));
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  for (let i = 0; i < 1800; i++) { g.clock += 0.05; stepConeBot(g, 0.05, []); }
  const targets = coneTargets(g, []);
  assert.ok(g.cones.length > 0, 'reachable barrel corners receive cones');
  assert.ok(g.cones.every((c) => targets.some((t) => Math.hypot(c.x - t.x, c.y - t.y) <= 0.25)),
    'existing cones remain useful rather than being repeatedly misplaced');
  assert.equal(b.state, 'loiter', 'the bot idles once remaining corners are blocked');
  assert.ok((b.routeFailures || 0) < MAX_ROUTE_FAILURES, 'blocked corners do not exhaust the replacement budget');
}

// Blocked targets are checked one at a time with a bounded attempt rate.
{
  const g = newGame(15, 0), b = g.coneBot;
  flatWorld(g); g.stacks = []; g.oil = []; g.cones = [];
  g.bot = null; g.inspector = null; g.tapeBot = null; g.fixBot = null; g.sorterBot = null;
  Object.assign(g.fl, { x: 10, y: 10, a: 0, speed: 0 });
  for (let i = 0; i < 3; i++) g.stacks.push({
    x: 8.4, y: 10, a: 0, layers: [6, 6], rots: [0, 0],
    pen: [{ barrelPart: 'base', barrelId: `batch-${i}`, playerTouched: true },
      { barrelPart: 'top', barrelId: `batch-${i}` }],
  });
  Object.assign(b, { x: 4, y: 10, show: 1, mode: 'out', state: 'loiter', path: [], repath: 0 });
  stepConeBot(g, 1 / 120, []);
  assert.equal(b.task, null, 'the nearby forklift blocks the attempted target');
  assert.equal(Object.keys(b.coneStatus).length, 1, 'only one target was checked');
  for (let i = 0; i < 6; i++) { g.clock += 1 / 120; stepConeBot(g, 1 / 120, []); }
  assert.equal(Object.keys(b.coneStatus).length, 1, 'failed attempts are not repeated every simulation tick');
  g.clock += 0.1;
  stepConeBot(g, 1 / 120, []);
  assert.equal(Object.keys(b.coneStatus).length, 2, 'another target is checked after the attempt interval');
  const saveGame = newGame(1, 0);
  saveGame.coneBot.coneStatus = JSON.parse(JSON.stringify(b.coneStatus));
  const restored = deserializeGame(JSON.parse(JSON.stringify(serializeGame(saveGame))));
  assert.deepEqual(restored.coneBot.coneStatus, b.coneStatus, 'attempted statuses survive saving');
  const guest = newGame(15, 0);
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(g))));
  assert.deepEqual(guest.coneBot.coneStatus, b.coneStatus, 'attempted statuses synchronize to guests');
}

// A parked forklift delays placement until it moves away.
{
  const g = newGame(1, 0);
  flatWorld(g); g.stacks = []; g.zones = []; g.areas = [];
  g.bot = null; g.inspector = null; g.tapeBot = null;
  g.oil = [{ id: 'truck', x: 10, y: 8, r: 0.2, drops: 1 }];
  const [target, ...others] = coneTargets(g, []);
  Object.assign(g.fl, { x: target.x, y: target.y, a: 0, speed: 0 });
  Object.assign(g.coneBot, { x: 6, y: 8, a: 0, mode: 'out', show: 1, path: [], repath: 0 });
  g.cones = others.map((t) => ({ id: t.id, goalId: t.id, x: t.x, y: t.y, a: 0, tipped: false, squished: false }));
  const step = () => { g.clock += 0.05; stepConeBot(g, 0.05, []); };
  for (let i = 0; i < 1200 && !g.cones.some((c) => c.goalId === target.id); i++) step();
  assert.ok(!g.cones.some((c) => c.goalId === target.id), 'the bot does not start a job near the parked forklift');
  Object.assign(g.fl, { x: 1, y: 1 });
  for (let i = 0; i < 1200 && !g.cones.some((c) => c.goalId === target.id && !c.misplaced && !c.retire); i++) step();
  assert.ok(g.cones.some((c) => c.goalId === target.id && !c.misplaced && !c.retire), 'the target is used after the forklift moves');
}

// Both parked and remote forklifts defer nearby pickups without starving other jobs.
{
  const g = newGame(1, 0), b = g.coneBot;
  flatWorld(g); g.stacks = []; g.zones = []; g.areas = []; g.oil = [];
  g.bot = null; g.inspector = null; g.tapeBot = null;
  Object.assign(g.fl, { x: 1, y: 1, a: 0, speed: 0 });
  const other = g.trucks[addTruck(g, 'remote')];
  Object.assign(other.fl, { x: 10, y: 10, a: 0, speed: 0 });
  Object.assign(b, { x: 16, y: 10, a: 0, mode: 'out', show: 1, path: [], repath: 0 });
  const cone = (id, x) => ({ id, goalId: `old:${id}`, x, y: 10, a: 0, tipped: false, squished: false });
  const near = cone('near', 13.74), far = cone('far', 16);
  g.cones = [near, far];
  stepConeBot(g, 0.05, []);
  assert.equal(b.task?.id, 'far', 'a safe job proceeds while another is too close to a remote forklift');
  g.cones = [near]; b.task = null; b.seq = null; b.path = []; b.workKey = null;
  stepConeBot(g, 0.05, []);
  assert.equal(b.task, null, 'a cone just inside the two-tile clearance is deferred');
  near.x = 13.76;
  for (let i = 0; i < 120 && !b.task; i++) { g.clock += 0.05; stepConeBot(g, 0.05, []); }
  assert.equal(b.task?.id, 'near', 'a cone just outside the two-tile clearance can be collected');
}

// An unreachable obsolete cone does not prevent new warnings from being delivered.
{
  const g = newGame(1, 0);
  flatWorld(g); g.stacks = []; g.zones = []; g.areas = [];
  g.bot = null; g.inspector = null; g.tapeBot = null;
  g.oil = [{ id: 'new', x: 4, y: 8, r: 0.2, drops: 1 }];
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  Object.assign(g.coneBot, { x: 7, y: 8, a: 0, mode: 'out', show: 1, path: [], repath: 0 });
  g.walls.push({ x: 8, y: 0, w: 0.5, h: g.h });
  g.cones = [{ id: 'old', goalId: 'old:0', x: 8.8, y: 8, a: 0, tipped: false, squished: false }];
  for (let i = 0; i < 1200 && !g.cones.some((c) => c.goalId.startsWith('spill:new:')); i++) {
    g.clock += 0.05; stepConeBot(g, 0.05, []);
  }
  assert.ok(g.cones.some((c) => c.id === 'old'), 'the unreachable cone remains for later retrieval');
  assert.ok(g.cones.some((c) => c.goalId.startsWith('spill:new:')), 'other cone work proceeds');
}

// Cone work stays on its current spill/stack point until finished, then selects the nearest point.
{
  const g = newGame(1, 0);
  flatWorld(g); g.stacks = []; g.zones = []; g.areas = []; g.bot = null; g.inspector = null; g.tapeBot = null;
  g.oil = [{ id: 'far', x: 5, y: 5, r: 0.2, drops: 1 }, { id: 'near', x: 11, y: 8, r: 0.2, drops: 1 }];
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  const b = g.coneBot;
  Object.assign(b, { x: 10, y: 8, a: 0, mode: 'out', show: 1, path: [], repath: 0 });
  stepConeBot(g, 0.05, []);
  assert.ok(b.planKey.startsWith('place:spill:near:'), 'without a current point, the cone bot picks the nearest reachable job');
  assert.equal(b.debugTask, 'placing cone', 'cone task omits the target identifier');

  const farTargets = coneTargets(g, []).filter((t) => t.id.startsWith('spill:far:'));
  g.cones = farTargets.slice(1).map((t) => ({ id: `cone:${t.id}`, goalId: t.id, x: t.x, y: t.y, tipped: false, squished: false }));
  b.workKey = 'spill:far';
  b.task = null; b.planKey = null; b.path = []; b.repath = 0;
  stepConeBot(g, 0.05, []);
  assert.ok(b.planKey.startsWith('place:spill:far:'), 'it finishes the current point before moving to a closer one');
  g.oil = [];
  stepConeBot(g, 0.05, []);
  assert.equal(b.debugTask, 'placing cone', 'the committed destination is retained after its target disappears');
  const goal = b.task.goal;
  Object.assign(b, { x: goal.x, y: goal.y, path: [], repath: 1 });
  stepConeBot(g, 0.05, []);
  assert.equal(b.task, null, 'the obsolete placement is abandoned on arrival');
  stepConeBot(g, 0.05, []);
  assert.equal(b.debugTask, 'retrieving cone', 'obsolete cones are identified on the next search');
}

// Tape work stays on its current area, or otherwise starts with the nearest area.
{
  const setup = () => {
    const g = newGame(1, 0), far = { color: 0, x: 12, y: 12, w: 2, h: 2 }, near = { color: 0, x: 5, y: 5, w: 2, h: 2 };
    flatWorld(g); g.areas = [far, near]; g.bot = null; g.inspector = null; g.coneBot = null;
    const stackAt = fillTapeAreas(g, g.areas);
    for (const z of g.zones) scanTapeZone(g, z, stackAt(z));
    g.tapes = [far, near].map((area) => ({ ...area, key: areaMarkKey(area), broken: true,
      posts: [false, false, false, false], edges: [false, false, false, false] }));
    Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
    Object.assign(g.tapeBot, { x: 7, y: 7, a: 0, mode: 'out', show: 1, path: [], repath: 0 });
    return { g, stackAt, farKey: areaMarkKey(far), nearKey: areaMarkKey(near) };
  };
  {
    const { g, stackAt, farKey } = setup();
    g.tapeBot.workKey = farKey;
    g.tapeBot.tapeJob = { key: farKey, edge: 0, from: 0, to: 1, phase: 'start' };
    stepTapeBot(g, 0.05, g.zones, stackAt, () => false);
    assert.equal(g.tapeBot.workKey, farKey, 'the active area remains the priority over a closer area');
    assert.equal(g.tapeBot.debugTask, 'taping zone 1');
  }
  {
    const { g, stackAt, nearKey } = setup();
    stepTapeBot(g, 0.05, g.zones, stackAt, () => false);
    assert.equal(g.tapeBot.workKey, nearKey, 'without active work, the tape bot selects the nearest area');
    assert.equal(g.tapeBot.debugTask, 'taping zone 2', 'tape task uses the selected area\'s one-based number');
  }
}

// Cone physics responds to forklift contact with displacement and damage.
{
  const g = newGame(1, 0);
  const before = { x: g.fl.x, y: g.fl.y };
  g.cones = [{ id: 'hit', goalId: 'target', x: before.x - 0.5, y: before.y, a: 0, tipped: false, squished: false }];
  g.fl.speed = 3;
  stepConeCollisions(g);
  assert.ok(g.cones[0].squished && Math.hypot(g.cones[0].x - before.x, g.cones[0].y - before.y) > 0.1);
  g.fl.x = 1; g.fl.y = 1; g.fl.speed = 0;
  g.stacks = [{ x: 8, y: 8, layers: [0], pen: [{ crash: 0, sq: 0 }] }];
  g.cones = [{ id: 'box-hit', goalId: 'target', x: 8.5, y: 8, a: 0, tipped: false, squished: false }];
  stepConeCollisions(g);
  assert.ok(g.cones[0].tipped && Math.hypot(g.cones[0].x - 8.5, g.cones[0].y - 8) > 0.1, 'a moving box stack can tip and displace a cone');

  g.stacks = [];
  g.fl.x = 1; g.fl.y = 1;
  g.bot = { x: 8, y: 8, show: 1 };
  g.cones = [{ id: 'bot-hit', goalId: 'target', x: 8.1, y: 8, a: 0, tipped: false, squished: false }];
  stepConeCollisions(g);
  assert.ok(g.cones[0].tipped && Math.hypot(g.cones[0].x - 8.1, g.cones[0].y - 8) > 0.05, 'bot contact tips and displaces a cone');

  g.bot = null;
  Object.assign(g.coneBot, { x: 8, y: 8, show: 1, task: { type: 'retrieve', id: 'pickup-target' } });
  const target = { id: 'pickup-target', goalId: 'old', x: 8.1, y: 8, a: 0, tipped: false };
  const other = { id: 'other-cone', goalId: 'old', x: 8, y: 8.1, a: 0, tipped: false };
  g.cones = [target, other];
  stepConeCollisions(g);
  assert.equal(target.x, 8.1, 'the cone bot does not push its retrieval target');
  assert.equal(target.tipped, false, 'retrieval does not tip the target');
  assert.ok(other.tipped && other.y > 8.1, 'the cone bot still pushes unrelated cones');
  g.bot = { x: 8, y: 8, show: 1 };
  stepConeCollisions(g);
  assert.ok(target.tipped && target.x > 8.1, 'other bots still collide with the retrieval target');
}

// Worker bots expose their current work destination and clear it when fleeing.
{
  for (const kind of ['coneBot', 'tapeBot']) {
    const g = newGame(1, 0), b = g[kind];
    flatWorld(g); g.stacks = []; g.zones = [];
    g.bot = null; g.inspector = null;
    let stackAt = () => null;
    if (kind === 'coneBot') {
      g.tapeBot = null; g.areas = [];
      g.oil = [{ id: 'debug', x: 8, y: 8, r: 0.3, drops: 1 }];
    } else {
      g.coneBot = null;
      const area = { x: 7, y: 7, w: 2, h: 2, color: 0 }, key = areaMarkKey(area);
      g.areas = [area];
      stackAt = fillTapeAreas(g, g.areas);
      scanTapeZone(g, g.zones[0], stackAt(g.zones[0]));
      g.tapes = [{ ...area, key, sig: '', broken: true, posts: [true, false, false, false], edges: [false, false, false, false] }];
    }
    Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
    Object.assign(b, { x: 5, y: 5, a: 0, mode: 'out', show: 1, path: [], repath: 0 });
    const step = () => kind === 'coneBot' ? stepConeBot(g, 0.05, []) : stepTapeBot(g, 0.05, g.zones, stackAt, () => false);
    step();
    assert.ok(b.goal && Number.isFinite(b.goal.x) && Number.isFinite(b.goal.y), `${kind} exposes its work goal`);
    const route = b.path;
    assert.ok(route.length, `${kind} has a route to its work`);
    for (let i = 0; i < 12; i++) step();
    assert.ok(b.path === route || b.path.length === 0, `${kind} keeps an unobstructed route or finishes it instead of replanning periodically`);
    Object.assign(g.fl, { x: b.x - 2.5, y: b.y, a: 0, speed: 1 });
    step();
    assert.ok(b.state === 'flee', `${kind} is fleeing`);
    assert.equal(b.goal, null, `${kind} clears its obsolete goal while fleeing`);
  }
}

// Inspected valid tape is repaired; an incomplete area is dismantled without inspection.
{
  const g = newGame(1, 0);
  const z = { x: 5, y: 5, color: 0, count: 1 }, area = { color: 0, x: 4, y: 4, w: 2, h: 2 };
  const stack = { x: 5, y: 5, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ crash: 0, sq: 0 }] };
  g.zones = [z]; g.areas = [area]; g.stacks = [stack]; g.inspector = null;
  scanTapeZone(g, z, stack);
  const key = areaMarkKey(area), stackAt = () => g.stacks[0], wonky = () => false;
  g.tapes = [{ key, color: 0, x: area.x, y: area.y, w: area.w, h: area.h, sig: 'old', broken: true,
    posts: [true, true, true, true], edges: [true, false, true, true] }];
  clearOf(g, area);
  Object.assign(g.tapeBot, { x: 5, y: 5, show: 1, mode: 'out', path: [], repath: 0 });
  for (let i = 0; i < 1200 && g.tapes[0].broken; i++) stepTapeBot(g, 0.05, [z], stackAt, wonky);
  assert.equal(g.tapes[0].broken, false, 'the tape bot repairs after a successful scan');
  g.inspector = null;
  g.stacks = [];
  stepTapeBot(g, 0.05, [], stackAt, wonky);
  assert.equal(g.tapeBot.debugTask, 'removing tape from zone 1', 'an incomplete area immediately starts removal');
  let sawPartialRemoval = false;
  for (let i = 0; i < 1200 && g.tapes.length; i++) {
    stepTapeBot(g, 0.05, [], stackAt, wonky);
    if (g.tapes.length && g.tapes[0].posts.some((v) => !v) && g.tapes[0].posts.some(Boolean)) {
      sawPartialRemoval = true;
      for (let post = 0; post < 4; post++) if (!g.tapes[0].posts[post]) {
        assert.equal(g.tapes[0].edges[post], false, 'removing a pole removes the tape leaving it');
        assert.equal(g.tapes[0].edges[(post + 3) % 4], false, 'removing a pole removes the tape approaching it');
      }
    }
  }
  assert.ok(sawPartialRemoval, 'the bot dismantles the outline one pole at a time');
  assert.equal(g.tapes.length, 0, 'the incomplete area is dismantled without an inspector');
  assert.equal(g.tapeBreaks?.length || 0, 0, 'normal removal does not emit collision effects');
  g.stacks = [stack];
  assert.ok(areaComplete(g, area, () => stack, [z], wonky));
}

// Posts and tape are installed in stages, and each impact only damages the pieces it touches.
{
  const g = newGame(1, 0);
  flatWorld(g);
  const z = { x: 8, y: 8, color: 0, count: 1 }, area = { x: 7, y: 7, w: 2, h: 2, color: 0 };
  g.zones = [z]; g.areas = [area];
  g.stacks = [{ x: 8, y: 8, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ crash: 0, sq: 0 }] }];
  markPlayerPens(g.stacks[0].pen, 0, g.clock);
  Object.assign(g.fl, { x: 1, y: 1, a: 0, speed: 0 });
  let sawPost = false, sawTrailing = false, sawPartial = false;
  for (let i = 0; i < 120 * 60; i++) {
    update(g, NONE, 1 / 120);
    const t = g.tapes[0];
    if (!t) continue;
    sawPost ||= t.posts.some(Boolean);
    sawTrailing ||= !!trailingTape(g);
    sawPartial ||= t.edges.some(Boolean) && !t.edges.every(Boolean);
    if (!t.broken) break;
  }
  const t = g.tapes[0];
  assert.ok(sawPost && sawTrailing && sawPartial && t && !t.broken, 'bot drops posts and pulls each edge before closing the loop');
  assert.equal(g.tapeBot.lastJobTruck, 0, 'tape installation belongs to the player who placed the cargo');
  const corners = tapeCorners(t), midpoint = { x: (corners[0].x + corners[1].x) / 2, y: corners[0].y };
  stepTapeCollisions(g, [rectPoly(midpoint.x, midpoint.y, 0.1, 0.1)], [1]);
  assert.deepEqual(t.edges, [false, true, true, true], 'a tape impact breaks only the contacted edge');
  assert.ok(t.posts.every(Boolean), 'tape impact leaves the posts intact');
  for (let i = 0; i < 120 * 45 && t.broken; i++) update(g, NONE, 1 / 120);
  assert.ok(!t.broken, 'bot returns to replace the broken edge');
  assert.equal(g.tapeBot.lastJobTruck, 1, 'tape repair belongs to the player who broke it');
  stepTapeCollisions(g, [rectPoly(corners[1].x, corners[1].y, 0.1, 0.1)]);
  assert.deepEqual(t.posts, [true, false, true, true], 'post impact removes the post');
  assert.deepEqual(t.edges, [false, false, true, true], 'post impact removes both attached edges');
  for (let i = 0; i < 120 * 60 && t.broken; i++) update(g, NONE, 1 / 120);
  assert.ok(!t.broken, 'bot replaces the post and both edges');
}

// A detour ending exactly on its moved corner post leaves a zero-length segment that collisions skip.
{
  const g = newGame(1, 0);
  flatWorld(g);
  const t = { key: 'zero', x: 7, y: 7, w: 2, h: 2, posts: [true, true, true, true], edges: [true, true, true, true],
    postPoints: [{ x: 6.5, y: 6.5 }, null, null, null],
    detours: [null, null, null, { from: 3, points: [{ x: 6.5, y: 8 }, { x: 6.5, y: 6.5 }].map((p) => ({ ...p, present: true, link: true })), endLink: true }] };
  g.tapes = [t];
  stepTapeCollisions(g, [rectPoly(12, 12, 0.1, 0.1)]);
  assert.ok(t.detours[3].endLink, 'the zero-length segment is not broken');
}

// Impact effects identify every damaged piece, including tape being deployed.
{
  const g = newGame(1, 0);
  flatWorld(g);
  const t = { key: 'effects', x: 7, y: 7, w: 2, h: 2, posts: [true, true, true, true], edges: [true, true, true, true] };
  g.tapes = [t];
  const corners = tapeCorners(t);
  stepTapeCollisions(g, [rectPoly(corners[0].x, corners[0].y, 0.05, 0.05)]);
  assert.deepEqual(g.tapeBreaks.map((e) => e.kind), ['post', 'tape', 'tape']);
  assert.deepEqual(g.tapeBreaks[1].a, corners[0]);
  assert.deepEqual(g.tapeBreaks[1].b, corners[1]);
  stepTapeCollisions(g, [rectPoly(corners[0].x, corners[0].y, 0.05, 0.05)]);
  assert.equal(g.tapeBreaks.length, 3, 'already broken pieces do not emit again');
  assert.equal(serializeGame(g).state.tapeBreaks, undefined, 'cosmetic events are not saved');
  const guest = newGame(1, 0);
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(g))));
  assert.deepEqual(guest.tapeBreaks, g.tapeBreaks, 'collision effects reach party guests');
  g.clock += 1;
  stepTapeCollisions(g, []);
  assert.equal(g.tapeBreaks.length, 0, 'collision events expire');

  t.posts[1] = true;
  g.tapeBot = { x: 9, y: 6, a: 0, state: 'working', tapeJob: { key: t.key, phase: 'draw', from: 1, edge: 1 } };
  const line = trailingTape(g), middle = { x: (line[0].x + line[1].x) / 2, y: (line[0].y + line[1].y) / 2 };
  stepTapeCollisions(g, [rectPoly(middle.x, middle.y, 0.03, 0.03)]);
  assert.ok(g.tapeBreaks.some((e) => e.kind === 'tape' && e.a.x === line[0].x && e.b.y === line[1].y), 'interrupted trailing tape emits along its actual length');
}

// Reverse-drawn detours retain unaffected posts and segments after a tape-only impact.
{
  const g = solo('tapeBot');
  const route = { from: 1, points: [
    { x: 8.4, y: 6.3, present: true, link: true },
    { x: 7.4, y: 6.3, present: true, link: true },
  ], endLink: true };
  const tape = { key: 'reverse', x: 7, y: 7, w: 2, h: 2, broken: false,
    posts: [true, true, true, true], edges: [true, true, true, true], detours: [route, null, null, null] };
  g.tapes = [tape];
  const posts = [];
  addTapeBotMeshes({ cuboid() {}, cylinder(x, y) { posts.push({ x, y }); } }, null, g);
  assert.ok(route.points.every((p) => posts.some((q) => p.x === q.x && p.y === q.y)), 'turn posts are rendered');
  stepTapeCollisions(g, [rectPoly(7.9, 6.3, 0.03, 0.03)]);
  assert.equal(tape.edges[0], false);
  assert.equal(route.points[1].link, false);
  assert.ok(route.points.every((p) => p.present) && route.points[0].link && route.endLink);
  assert.deepEqual(g.tapeBreaks.map((e) => e.kind), ['tape']);
  assert.equal(tapeLines(g).length, 5, 'only the impacted segment disappears');
}

// A post whose corner is physically blocked is relocated to the nearest reachable point after a bounded wait.
{
  const g = newGame(1, 0), z = { x: 8, y: 8, color: 0, count: 1 }, area = { x: 7, y: 7, w: 2, h: 2, color: 0 };
  flatWorld(g); g.zones = [z]; g.areas = [area];
  g.stacks = [{ x: 8, y: 8, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ crash: 0, sq: 0 }] }];
  g.walls.push({ x: 6.6, y: 6.6, w: 0.2, h: 0.2 });
  scanTapeZone(g, z, g.stacks[0]);
  Object.assign(g.fl, { x: 15, y: 11, speed: 0 });
  Object.assign(g.tapeBot, { x: 5.5, y: 7.5, show: 1, mode: 'out', state: 'working', path: [], repath: 0 });
  const stackAt = () => g.stacks[0];
  for (let i = 0; i < 100 && !g.tapes[0]?.postPoints?.[0]; i++) {
    g.clock += 0.05;
    stepTapeBot(g, 0.05, g.zones, stackAt, () => false);
  }
  const tape = g.tapes[0], moved = tape?.postPoints?.[0], original = { x: area.x - 0.3, y: area.y - 0.3 };
  assert.ok(moved && Math.hypot(moved.x - original.x, moved.y - original.y) <= 0.75, 'the blocked post moves only as far as needed');
  assert.deepEqual(tapeCorners(tape)[0], moved, 'the visible tape outline follows its relocated post');
}

// An inaccessible existing post is deferred rather than repeatedly failing the same route.
{
  const g = solo('tapeBot'), area = { x: 7, y: 7, w: 2, h: 2, color: 0 };
  g.areas = [area]; g.zones = [];
  g.tapes = [{ ...area, key: areaMarkKey(area), sig: '', broken: true,
    posts: [true, false, false, false], edges: [false, false, false, false] }];
  g.walls.push({ x: 5.8, y: 5.8, w: 1.8, h: 1.8 });
  const b = out(g.tapeBot, { x: 4, y: 6.5, state: 'loiter' });
  let deferred = false;
  for (let i = 0; i < 200; i++) {
    g.clock += 0.05;
    stepTapeBot(g, 0.05, [], () => null, () => false);
    deferred ||= (b.skip?.[`remove:${areaMarkKey(area)}:0`] || 0) > g.clock;
  }
  assert.ok(deferred, 'the unreachable post is retried later');
  assert.equal(b.generation || 0, 0, 'the tape bot does not explode');
  assert.equal(g.tapes[0].posts[0], true, 'the inaccessible post is not removed remotely');
}

// A tape bot that cannot move skips the job after its escape attempts, without exploding.
{
  const g = solo('tapeBot'), b = out(g.tapeBot, { x: 5, y: 6, state: 'working',
    goal: { x: 12, y: 6 }, task: { key: 'blocked-tape', skipKey: 'blocked-edge' } });
  for (let i = 0; i < 200 && b.task; i++) {
    g.clock += 0.1;
    b.path = [{ x: 12, y: 6 }];
    watchStuck(g, b, 0.1, { x: b.x, y: b.y }, 0.3);
  }
  assert.equal(b.task, null);
  assert.ok(b.skip['blocked-edge'] > g.clock);
  assert.ok(!b.routeFailed && !(b.routeFailures > 0) && !(b.stuckFailures > 0));
}

// A blocked edge follows navigation turns; broken detours are collected before a tighter redraw.
{
  const g = solo('tapeBot'), z = { x: 9, y: 8, color: 0, count: 1 }, area = { x: 7, y: 7, w: 4, h: 2, color: 0 };
  const stack = { x: 9, y: 8, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ crash: 0, sq: 0 }] };
  g.zones = [z]; g.areas = [area]; g.stacks = [stack];
  const obstacle = { x: 8.3, y: 6.25, w: 0.6, h: 0.8 };
  g.walls.push(obstacle);
  scanTapeZone(g, z, stack);
  const b = out(g.tapeBot, { x: 6, y: 6, state: 'loiter' });
  const cargo = rectPoly(stack.x, stack.y, 0.5, 0.5);
  const step = () => {
    g.clock += 0.05;
    stepTapeCollisions(g, [cargo]);
    stepTapeBot(g, 0.05, [z], () => stack, () => false, [cargo]);
  };
  let partial = null;
  for (let i = 0; i < 5000 && (!g.tapes[0] || g.tapes[0].broken || b.seq); i++) {
    step();
    if (!partial && g.tapes[0]?.detours?.[0]?.points.length >= 2 && b.tapeJob?.phase === 'draw')
      partial = JSON.parse(JSON.stringify(snapshot(g)));
  }
  const tape = g.tapes[0], route = tape?.detours?.[0];
  assert.ok(tape && !tape.broken && route?.points.length > 1, 'the bot completes a routed perimeter with turn posts');
  assert.equal(route.points.length, 2, 'a single obstruction uses only its two necessary turn posts');
  assert.equal(b.generation || 0, 0, 'the blocked edge does not destroy the bot');
  const wall = rectPoly(obstacle.x + obstacle.w / 2, obstacle.y + obstacle.h / 2, obstacle.w / 2, obstacle.h / 2);
  assert.ok(tapeLines(g).every(([a, c]) => !sat(tapeSegment(a, c), wall)), 'the installed tape avoids the obstacle');
  const oldLength = tapeLines(g).reduce((n, [a, c]) => n + Math.hypot(c.x - a.x, c.y - a.y), 0);

  const saveGame = newGame(1, 0);
  saveGame.tapes = JSON.parse(JSON.stringify(g.tapes));
  assert.deepEqual(deserializeGame(JSON.parse(JSON.stringify(serializeGame(saveGame)))).tapes, saveGame.tapes, 'detours survive saves');
  const guest = newGame(1, 0);
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(g))));
  assert.deepEqual(guest.tapes, g.tapes, 'detours reach party guests');
  assert.ok(partial, 'a partly drawn detour can be snapshotted');
  const resumed = newGame(1, 0);
  flatWorld(resumed); resumed.zones = [z]; resumed.areas = [area]; resumed.walls.push(obstacle);
  applySnapshot(resumed, JSON.parse(JSON.stringify(partial)));
  for (let i = 0; i < 5000 && (resumed.tapes[0].broken || resumed.tapeBot.seq); i++) {
    resumed.clock += 0.05;
    stepTapeCollisions(resumed, [cargo]);
    stepTapeBot(resumed, 0.05, [z], () => resumed.stacks[0], () => false, [cargo]);
  }
  assert.equal(resumed.tapes[0].broken, false, 'a partially drawn saved route resumes and completes');
  assert.equal(resumed.tapeBot.generation || 0, 0);

  const interrupted = newGame(1, 0);
  flatWorld(interrupted); interrupted.zones = [z]; interrupted.areas = [area]; interrupted.walls.push(obstacle);
  applySnapshot(interrupted, JSON.parse(JSON.stringify(partial)));
  const oldRoute = interrupted.tapes[0].detours[0], fleeing = interrupted.tapeBot;
  // Run over mid-draw: contact cuts the trailing tape, then the bot flees.
  Object.assign(interrupted.fl, { x: fleeing.x - 1.8, y: fleeing.y, a: 0, speed: 1 });
  interrupted.clock += 0.05;
  stepTapeCollisions(interrupted, [cargo]);
  assert.equal(fleeing.tapeJob?.phase, 'start', 'run over mid-draw: the tape cuts back to the start post');
  stepTapeBot(interrupted, 0.05, [z], () => interrupted.stacks[0], () => false, [cargo]);
  assert.equal(fleeing.state, 'flee', 'a run-over interrupts the routed edge');
  Object.assign(interrupted.fl, { x: 1, y: 1, speed: 0 });
  let restarted = false;
  for (let i = 0; i < 5000 && (interrupted.tapes[0].broken || fleeing.seq); i++) {
    interrupted.clock += 0.05;
    stepTapeCollisions(interrupted, [cargo]);
    stepTapeBot(interrupted, 0.05, [z], () => interrupted.stacks[0], () => false, [cargo]);
    if (fleeing.tapeJob?.edge === 0 && fleeing.tapeJob.phase === 'draw') {
      restarted = true;
      assert.ok(oldRoute.points.every((p) => !p.present), 'interrupted posts are collected before the new tape');
    }
  }
  assert.ok(restarted && !interrupted.tapes[0].broken, 'an interrupted detour is collected and redrawn');

  const broken = route.points[Math.floor(route.points.length / 2)];
  stepTapeCollisions(g, [rectPoly(broken.x, broken.y, 0.03, 0.03)]);
  assert.equal(broken.present, false, 'impact breaks the turn post');
  assert.equal(tape.edges[0], false, 'the affected edge needs repair');
  g.walls = g.walls.filter((w) => w !== obstacle);
  let redrawing = false;
  for (let i = 0; i < 5000 && (tape.broken || b.seq); i++) {
    step();
    if (b.tapeJob?.edge === 0 && b.tapeJob.phase === 'draw') {
      redrawing = true;
      assert.ok(route.points.every((p) => !p.present), 'all old turn posts are collected before redrawing');
    }
  }
  assert.ok(redrawing && !tape.broken, 'the bot redraws the edge after cleanup');
  const newLength = tapeLines(g).reduce((n, [a, c]) => n + Math.hypot(c.x - a.x, c.y - a.y), 0);
  assert.ok(newLength < oldLength - 0.1, 'the repaired perimeter tightens when the blockage is gone');

  const remainingRoutes = (tape.detours || []).filter(Boolean);
  g.tapeBreaks = [];
  for (let i = 0; i < 5000 && g.tapes.length; i++) {
    g.clock += 0.05;
    stepTapeBot(g, 0.05, [], () => stack, () => false, [cargo]);
    if (tape.posts.some((p) => !p)) assert.ok(remainingRoutes.every((r) => r.points.every((p) => !p.present)),
      'detour posts are retrieved before corner posts');
  }
  assert.equal(g.tapes.length, 0, 'removing an invalid perimeter retrieves its turn posts too');
  assert.equal(g.tapeBreaks.length, 0, 'normal collection does not emit break effects');
}


// A finished detour cutting through the area interior is collected and redrawn
// on the perimeter (daily 2026-12-26: band straight between the red stacks).
{
  const g = solo('tapeBot'), area = { x: 0.41, y: 3.69, w: 4.58, h: 1.38, color: 0 };
  const z = { x: 2.7, y: 4.38, color: 0, count: 1 };
  const stack = { x: z.x, y: z.y, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ crash: 0, sq: 0 }] };
  g.zones = [z]; g.areas = [area]; g.stacks = [stack];
  scanTapeZone(g, z, stack);
  const bends = [{ x: 3.625, y: 3.625 }, { x: 3.625, y: 5.375 }]
    .map((p) => ({ ...p, present: true, link: true }));
  const tape = { ...area, key: areaMarkKey(area), sig: '', broken: false,
    posts: [true, true, true, true], edges: [true, true, true, true],
    detours: [null, { from: 1, points: bends, endLink: true }, null, null] };
  g.tapes = [tape];
  assert.ok(tapeCrossesInterior(tape, bends[0], bends[1]), 'the bend-to-bend segment cuts the interior');
  assert.ok(tapeDetourCrossesInterior(tape, 1), 'the finished edge is recognised as interior');
  const b = out(g.tapeBot, { x: 7, y: 4.4, state: 'loiter' });
  for (let i = 0; i < 8000 && (tape.broken || bends.some((p) => p.present) || b.seq); i++) {
    g.clock += 0.05;
    stepTapeBot(g, 0.05, [z], () => stack, () => false, [rectPoly(stack.x, stack.y, 0.5, 0.5)]);
  }
  assert.ok(bends.every((p) => !p.present), 'interior bend posts are collected');
  assert.ok(!tape.broken && tape.edges[1], 'the edge is redrawn and the tape completes');
  assert.ok(tapeLines(g).every(([a, c]) => !tapeCrossesInterior(tape, a, c)),
    'no installed segment crosses the area interior');
  assert.equal(b.generation || 0, 0, 'healing the band does not destroy the bot');
}

// A previously relocated corner is reconsidered when its post is broken.
{
  const g = solo('tapeBot'), z = { x: 8, y: 8, color: 0, count: 1 }, area = { x: 7, y: 7, w: 2, h: 2, color: 0 };
  const stack = { x: 8, y: 8, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ crash: 0, sq: 0 }] };
  g.zones = [z]; g.areas = [area]; g.stacks = [stack];
  scanTapeZone(g, z, stack);
  const tape = { ...area, key: areaMarkKey(area), sig: '', broken: false, posts: [true, true, true, true],
    edges: [true, true, true, true], postPoints: [{ x: 6.2, y: 6.7 }, null, null, null] };
  g.tapes = [tape];
  out(g.tapeBot, { x: 5, y: 6, state: 'loiter' });
  stepTapeCollisions(g, [rectPoly(6.2, 6.7, 0.03, 0.03)]);
  assert.equal(tape.recheckPosts[0], true);
  for (let i = 0; i < 5000 && tape.broken; i++) {
    g.clock += 0.05;
    stepTapeBot(g, 0.05, [z], () => stack, () => false);
  }
  assert.equal(tape.broken, false);
  assert.equal(tape.postPoints[0], null, 'the repaired corner returns to its original position');
  assert.deepEqual(tapeCorners(tape)[0], { x: 6.7, y: 6.7 });
}

// Travelling to a post is faster than drawing an edge (normal 0.75 vs work 0.25 of the forklift's speed).
{
  const move = (phase) => {
    const g = newGame(1, 0), area = { x: 7, y: 7, w: 2, h: 2, color: 0 };
    flatWorld(g); g.stacks = []; g.zones = []; g.areas = [area];
    const stackAt = fillTapeAreas(g, g.areas);
    g.bot = null; g.inspector = null; g.coneBot = null;
    scanTapeZone(g, g.zones[0], stackAt(g.zones[0]));
    Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
    const key = areaMarkKey(area);
    g.tapes = [{ ...area, key, sig: '', broken: true, posts: [true, false, false, false], edges: [false, false, false, false] }];
    const b = g.tapeBot;
    Object.assign(b, { x: 5, y: 5, a: 0, show: 1, mode: 'out', state: 'working',
      tapeJob: { key, edge: 0, from: 0, to: 1, phase, staticRoute: true },
      planKey: `${key}:${phase}:${phase === 'start' ? 0 : 1}`, path: [{ x: 6, y: 5 }], repath: 10 });
    let distance = 0;
    for (let i = 0; i < 2; i++) {
      const x = b.x;
      stepTapeBot(g, 0.05, g.zones, stackAt, () => false);
      distance += b.x - x;
    }
    return distance;
  };
  const drawing = move('draw'), travelling = move('start');
  assert.ok(drawing > 0 && travelling > drawing, 'travelling to a post remains faster than drawing an edge');
}

// The tape bot also flees at the common fleeing speed and uses the hatch in half the time.
{
  const g = newGame(1, 0), area = { x: 7, y: 7, w: 2, h: 2, color: 0 };
  flatWorld(g); g.stacks = []; g.zones = []; g.areas = [area];
  const stackAt = fillTapeAreas(g, g.areas);
  g.bot = null; g.inspector = null; g.coneBot = null;
  scanTapeZone(g, g.zones[0], stackAt(g.zones[0]));
  const key = areaMarkKey(area);
  g.tapes = [{ ...area, key, sig: '', broken: true, posts: [true, false, false, false], edges: [false, false, false, false] }];
  const b = g.tapeBot;
  Object.assign(g.fl, { x: 2.5, y: 5, a: 0, speed: 1 });
  Object.assign(b, { x: 5, y: 5, a: 0, show: 1, mode: 'out', state: 'flee',
    tapeJob: { key, edge: 0, from: 0, to: 1, phase: 'draw' }, path: [{ x: 7, y: 5 }], repath: 10 });
  stepTapeBot(g, 0.05, g.zones, stackAt, () => false);
  const firstFleeStep = Math.hypot(b.x - 5, b.y - 5);
  assert.ok(b.state === 'flee' && firstFleeStep < 0.24,
    'fleeing interrupts deployment without a speed jump');
  let moved = firstFleeStep > 0;
  for (let i = 0; i < 5; i++) {
    g.clock += 0.05;
    stepTapeBot(g, 0.05, g.zones, stackAt, () => false);
    moved ||= Math.hypot(b.x - 5, b.y - 5) > 0;
  }
  assert.ok(moved, 'the bot starts moving after turning toward its escape');
  assert.equal(b.tapeJob, null, 'fleeing abandons the tape job');
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  Object.assign(b, { show: 0, leaving: false, mode: 'hidden', state: 'loiter', path: [] });
  stepTapeBot(g, 0.1, g.zones, stackAt, () => false);
  assert.ok(Math.abs(b.show - 1 / 3) < 1e-8, 'the tape bot emerges in half the usual time');
  g.areas = [];
  Object.assign(b, { show: 0.8, leaving: true, mode: 'out', task: null });
  stepTapeBot(g, 0.1, [], () => null, () => false);
  assert.ok(Math.abs(b.show - (0.8 - 1 / 3)) < 1e-8, 'the tape bot retracts in half the usual time');
}

// Physical footprints, including low tines and boxes, break tape even without crossing its height.
{
  const g = newGame(1, 0);
  flatWorld(g);
  g.zones = []; g.stacks = []; g.tapeBot = null; g.inspector = null; g.coneBot = null;
  const area = { x: 7, y: 7, w: 2, h: 2, color: 0 };
  g.areas = [area];
  const tape = { ...area, key: areaMarkKey(area), sig: '', broken: false, posts: [true, true, true, true], edges: [true, true, true, true] };
  g.tapes = [tape];
  Object.assign(g.fl, { x: 8, y: 6.2, a: Math.PI / 2, speed: 0 });
  update(g, NONE, 1 / 120);
  assert.deepEqual(tape.edges, [false, true, true, true], 'floor-level forklift tines break the edge they touch');
  Object.assign(g.fl, { x: 1, y: 1, a: 0, speed: 0 });
  tape.edges = [true, true, true, true]; tape.broken = false;
  g.stacks = [{ x: 9.3, y: 8, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ crash: 0, sq: 0 }] }];
  update(g, NONE, 1 / 120);
  assert.deepEqual(tape.edges, [true, false, true, true], 'a box touching the tape breaks its edge');
}

// The bot omits a side when the drop area leaves no clearance against a wall.
{
  const g = newGame(1, 0);
  flatWorld(g);
  const z = { x: 1.1, y: 5, color: 0, count: 1 }, area = { x: 0.41, y: 4.31, w: 1.38, h: 1.38, color: 0 };
  g.zones = [z]; g.areas = [area];
  g.stacks = [{ x: z.x, y: z.y, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ crash: 0, sq: 0 }] }];
  Object.assign(g.fl, { x: 12, y: 1, a: 0, speed: 0 });
  for (let i = 0; i < 120 * 60 && (!g.tapes[0] || g.tapes[0].broken); i++) update(g, NONE, 1 / 120);
  const tape = g.tapes[0];
  assert.ok(tape && !tape.broken && tape.posts.every(Boolean), 'all posts are placed and accessible sides are taped');
  assert.deepEqual(tape.edges, [true, true, true, false], 'the wall side has no tape');
  assert.equal(tape.wallSides[3], 0);
  assert.ok(Math.abs(tapeCorners(tape)[0].x - 0.08) < 1e-9, 'the wall-side posts are placed against the wall');
  stepTapeCollisions(g, [rectPoly(0.08, tapeCorners(tape)[0].y, 0.1, 0.1)]);
  assert.deepEqual(tape.edges, [false, true, true, false], 'breaking a wall-side post only removes its installed neighbour');
  for (let i = 0; i < 120 * 45 && tape.broken; i++) update(g, NONE, 1 / 120);
  assert.ok(!tape.broken && !tape.edges[3], 'the bot repairs the post without adding tape along the wall');
}

// A corner bordered by two walls still gets its otherwise-unconnected post.
{
  const g = newGame(1, 0);
  flatWorld(g);
  const z = { x: 1.1, y: 1.1, color: 0, count: 1 }, area = { x: 0.41, y: 0.41, w: 1.38, h: 1.38, color: 0 };
  g.zones = [z]; g.areas = [area];
  g.stacks = [{ x: z.x, y: z.y, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ crash: 0, sq: 0 }] }];
  Object.assign(g.fl, { x: 12, y: 8, a: 0, speed: 0 });
  for (let i = 0; i < 120 * 60 && (!g.tapes[0] || g.tapes[0].broken); i++) update(g, NONE, 1 / 120);
  const tape = g.tapes[0];
  assert.ok(tape && !tape.broken && tape.posts.every(Boolean), 'the standalone corner post is installed');
  assert.deepEqual(tape.edges, [false, true, true, false], 'both wall sides are omitted');
  stepTapeCollisions(g, [rectPoly(0.08, 0.08, 0.05, 0.05)]);
  assert.equal(tape.posts[0], false);
  for (let i = 0; i < 120 * 45 && tape.broken; i++) update(g, NONE, 1 / 120);
  assert.ok(!tape.broken && tape.posts[0], 'the standalone post is replaced without adding tape to either wall');
}

// Interior walls use the same gap rule; an area with enough clearance keeps its tape.
{
  const g = newGame(1, 0);
  g.walls = [{ x: 3, y: 3, w: 1, h: 4 }];
  const tape = { key: 'interior', color: 0, x: 4.41, y: 4, w: 2, h: 2, sig: '', broken: false,
    posts: [true, true, true, true], edges: [true, true, true, true] };
  g.tapes = [tape];
  stepTapeCollisions(g, []);
  assert.equal(tape.wallSides[3], 4);
  assert.equal(tape.edges[3], false);
  assert.ok(Math.abs(tapeCorners(tape)[0].x - 4.08) < 1e-9);
  assert.equal(tape.broken, false, 'a skipped wall side is complete');
  tape.x = 4.55; tape.edges = [true, true, true, true];
  stepTapeCollisions(g, []);
  assert.equal(tape.wallSides[3], null);
  assert.equal(tape.edges[3], true, 'a sufficiently wide gap keeps the tape');
}

// Interrupted tape is discarded and starts again from its post.
{
  const g = newGame(1, 0), area = { x: 7, y: 7, w: 2, h: 2, color: 0 };
  const key = areaMarkKey(area);
  const tape = { ...area, key, sig: '', broken: true, posts: [true, false, false, false], edges: [false, false, false, false] };
  g.tapes = [tape];
  Object.assign(g.tapeBot, { x: 8, y: 6.7, a: 0, show: 1, tapeJob: { key, edge: 0, from: 0, to: 1, phase: 'draw' } });
  assert.ok(trailingTape(g), 'the unfinished tape is visible behind the bot');
  stepTapeCollisions(g, [rectPoly(7.2, 6.7, 0.1, 0.1)]);
  assert.equal(g.tapeBot.tapeJob.phase, 'start');
  assert.equal(trailingTape(g), null, 'the interrupted segment is discarded');
  assert.ok(g.tapeBot.skip[`${key}:draw:0`] > g.clock, 'an interrupted edge is cooled down instead of retried immediately');
  g.tapeBot.tapeJob = null;
  g.tapes = [{ ...area, key, sig: '', broken: false }];
  stepTapeCollisions(g, []);
  assert.deepEqual(g.tapes[0].posts, [true, true, true, true], 'legacy outlines restore their four posts');
  assert.deepEqual(g.tapes[0].edges, [true, true, true, true], 'legacy intact outlines restore their four segments');
}

// Incomplete areas and inspected problems trigger removal even when tape is broken.
{
  for (const reason of ['missing', 'wonky', 'damaged']) {
    const g = newGame(1, 0), area = { color: 0, x: 7, y: 7, w: 2, h: 2 };
    flatWorld(g); g.areas = [area];
    const stackAt = fillTapeAreas(g, g.areas), z = g.zones[0];
    if (reason === 'missing') g.stacks = [];
    if (reason === 'damaged') g.stacks[0].pen[0].crash = 1;
    g.inspector = null;
    if (reason !== 'missing') scanTapeZone(g, z, stackAt(z), false);
    g.tapes = [{ ...area, key: areaMarkKey(area), sig: 'old', broken: true, posts: [true, true, true, true], edges: [false, true, true, true] }];
    Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
    Object.assign(g.tapeBot, { mode: 'out', show: 1, x: 5, y: 5, a: 0 });
    stepTapeBot(g, 0.05, reason === 'missing' ? [] : [z], stackAt, () => reason === 'wonky');
    assert.equal(g.tapeBot.debugTask, 'removing tape from zone 1', `${reason} starts removal`);
  }
}

// Legacy area jobs do not send the inspector to empty drop points.
{
  const g = newGame(1, 0), b = g.inspector;
  const z = { x: 8, y: 8, color: 0, count: 1 }, area = { color: 0, x: 7, y: 7, w: 2, h: 2 }, key = areaMarkKey(area);
  flatWorld(g); g.zones = [z]; g.areas = [area]; g.stacks = [];
  g.tapes = [{ ...area, key, sig: 'old', broken: false }];
  Object.assign(b, { mode: 'hidden', show: 0, target: '8,8,0', areaJobs: [{ key, sig: 'old', pending: ['8,8,0'] }] });
  stepInspector(g, 0.05, [], () => null, () => false);
  assert.equal(b.mode, 'hidden', 'an empty taped area no longer creates an inspection job');
  assert.equal(b.target, null, 'a legacy area target is discarded');
}

// A nudge keeps tape in place until the inspector confirms whether the stack is still suitable.
{
  for (const reason of ['clean', 'wonky', 'damaged']) {
    const g = newGame(1, 0), area = { color: 0, x: 7, y: 7, w: 2, h: 2 };
    flatWorld(g); g.areas = [area]; g.bot = null; g.coneBot = null;
    const stackAt = fillTapeAreas(g, g.areas), z = g.zones[0], stack = stackAt(z);
    const wonky = () => reason === 'wonky';
    scanTapeZone(g, z, stack);
    Object.assign(g.inspector, { mode: 'out', show: 1, x: 6.5, y: 8, a: 0 });
    Object.assign(g.tapeBot, { mode: 'out', show: 1, x: 4, y: 5, a: 0 });
    Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
    const tape = { ...area, key: areaMarkKey(area), sig: '', broken: true,
      posts: [true, true, true, true], edges: [false, true, true, true] };
    g.tapes = [tape];
    stack.touched = true;
    if (reason === 'damaged') stack.pen[0].crash = 1;
    stepTapeBot(g, 0.05, [z], stackAt, wonky);
    assert.equal(g.tapeBot.debugTask, null, `${reason}: no removal or repair while the scan is stale`);
    assert.deepEqual(tape.posts, [true, true, true, true], 'the existing posts stay up');
    assert.equal(tape.edges[0], false, 'broken tape is not repaired before the scan');
    for (let i = 0; i < 1000 && stack.touched; i++) {
      g.clock += 0.05;
      stepInspector(g, 0.05, [z], stackAt, wonky);
    }
    assert.equal(stack.touched, false, `${reason}: the inspector rescans the stack`);
    stepTapeBot(g, 0.05, [z], stackAt, wonky);
    assert.equal(g.tapeBot.debugTask, reason === 'clean' ? 'taping zone 1' : 'removing tape from zone 1',
      `${reason}: the tape bot follows the new verdict`);
  }
}

// A real horn nudge inside the drop point leaves the existing tape up while inspection is pending.
{
  const g = newGame(1, 0), area = { color: 0, x: 7, y: 7, w: 2, h: 2 };
  flatWorld(g); g.areas = [area]; g.bot = null; g.coneBot = null;
  const stackAt = fillTapeAreas(g, g.areas), z = g.zones[0], stack = stackAt(z);
  scanTapeZone(g, z, stack);
  Object.assign(g.fl, { x: 4.8, y: 8, a: 0, speed: 0 });
  Object.assign(g.tapeBot, { mode: 'out', show: 1, x: 3, y: 5, a: 0 });
  const tape = { ...area, key: areaMarkKey(area), sig: '', broken: false,
    posts: [true, true, true, true], edges: [true, true, true, true] };
  g.tapes = [tape];
  run(g, { horn: true }, 1 / 120);
  assert.ok(stack.touched && zoneDone(g, z), 'the horn nudges the stack without invalidating the drop point');
  assert.deepEqual(tape.posts, [true, true, true, true], 'the tape stays up');
  assert.notEqual(g.tapeBot.debugTask, 'removing tape from zone 1', 'the nudge does not dispatch removal');
}

// Replacing a stack cancels removal on arrival and delays repairs until its new inspection.
{
  const g = newGame(1, 0), area = { color: 0, x: 7, y: 7, w: 2, h: 2 };
  flatWorld(g); g.areas = [area]; g.bot = null; g.coneBot = null;
  const stackAt = fillTapeAreas(g, g.areas), z = g.zones[0], stack = stackAt(z);
  scanTapeZone(g, z, stack);
  Object.assign(g.inspector, { mode: 'out', show: 1, x: 6.5, y: 8, a: 0 });
  Object.assign(g.tapeBot, { mode: 'out', show: 1, x: 3, y: 4, a: 0 });
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  const tape = { ...area, key: areaMarkKey(area), sig: '', broken: true,
    posts: [true, true, true, true], edges: [false, true, true, true] };
  g.tapes = [tape]; g.stacks = [];
  stepTapeBot(g, 0.05, [], stackAt, () => false);
  assert.equal(g.tapeBot.debugTask, 'removing tape from zone 1', 'a missing stack dispatches removal');
  g.stacks = [stack]; stack.touched = true;
  for (let i = 0; i < 10; i++) stepTapeBot(g, 0.05, [z], stackAt, () => false);
  assert.equal(g.tapeBot.debugTask, 'removing tape from zone 1', 'removal stays committed while travelling');
  Object.assign(g.tapeBot, { x: g.tapeBot.task.goal.x, y: g.tapeBot.task.goal.y, path: [], repath: 1 });
  stepTapeBot(g, 0.05, [z], stackAt, () => false);
  assert.equal(g.tapeBot.task, null, 'restoring the stack cancels removal on arrival');
  assert.deepEqual(tape.posts, [true, true, true, true], 'no posts are removed');
  assert.equal(tape.edges[0], false, 'repair waits for inspection');
  for (let i = 0; i < 1000 && stack.touched; i++) {
    g.clock += 0.05;
    stepInspector(g, 0.05, [z], stackAt, () => false);
  }
  assert.equal(stack.touched, false, 'the replacement stack is inspected');
  stepTapeBot(g, 0.05, [z], stackAt, () => false);
  assert.equal(g.tapeBot.debugTask, 'taping zone 1', 'a successful inspection permits repair');
}

// A confirmed bad stack is enough to remove tape even if another stack still needs inspection.
{
  const g = newGame(1, 0), area = { color: 0, x: 7, y: 7, w: 4, h: 2 };
  flatWorld(g); g.areas = [area]; g.bot = null; g.coneBot = null;
  g.zones = [{ x: 8, y: 8, color: 0, count: 1 }, { x: 10, y: 8, color: 0, count: 1 }];
  g.stacks = g.zones.map((z) => ({ x: z.x, y: z.y, layers: [0], rots: [0], pen: [{ crash: 0, sq: 0 }] }));
  const stackAt = (z) => g.stacks.find((s) => s.x === z.x && s.y === z.y);
  g.stacks[0].pen[0].crash = 1;
  scanTapeZone(g, g.zones[0], g.stacks[0], false);
  g.stacks[1].touched = true;
  g.tapes = [{ ...area, key: areaMarkKey(area), sig: '', broken: false, posts: [true, true, true, true], edges: [true, true, true, true] }];
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  Object.assign(g.tapeBot, { mode: 'out', show: 1, x: 4, y: 5, a: 0 });
  stepTapeBot(g, 0.05, g.zones, stackAt, () => false);
  assert.equal(g.tapeBot.debugTask, 'removing tape from zone 1', 'a confirmed failure does not wait for other scans');
}

// Installation waits for every current individual scan before the Tape bot starts.
{
  const g = newGame(1, 0), b = g.inspector;
  const first = { x: 6, y: 6, color: 0, count: 1 }, second = { x: 9, y: 6, color: 0, count: 1 };
  const area = { color: 0, x: 5, y: 5, w: 5, h: 2 };
  flatWorld(g); g.zones = [first, second]; g.areas = [area];
  g.stacks = g.zones.map((z) => ({ x: z.x, y: z.y, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ crash: 0, sq: 0 }] }));
  g.tapes = [];
  const stackAt = (z) => g.stacks.find((s) => s.x === z.x && s.y === z.y), wonky = () => false;
  const firstKey = '6,6,0', secondKey = '9,6,0';
  Object.assign(b, { mode: 'out', show: 1, x: 3, y: 6, a: 0 });
  Object.assign(g.inspections, { seen: [firstKey], sigs: { [firstKey]: stackSig(g.stacks[0]) }, photos: { [firstKey]: { ok: true } } });

  Object.assign(g.fl, { x: 16, y: 11, a: 0, speed: 0 });
  for (let i = 0; i < 6000 && !g.tapes.length; i++) {
    g.clock += 0.05;
    stepInspector(g, 0.05, g.zones, stackAt, wonky);
    if (!g.inspections.seen.includes(secondKey)) assert.equal(g.tapes.length, 0, 'the unscanned stack blocks installation');
    stepTapeBot(g, 0.05, g.zones, stackAt, wonky);
  }
  assert.ok(g.inspections.seen.includes(secondKey), 'the inspector scans the remaining stack');
  assert.equal(g.inspections.photos[secondKey].n, 1, 'the already scanned stack is not rescanned');
  assert.equal(g.tapes.length, 1, 'the tape bot is dispatched immediately after the final stack scan');
}

// Old scan records cannot approve a touched or changed stack, and unsuitable stacks cannot be taped.
{
  const g = newGame(1, 0), area = { color: 0, x: 7, y: 7, w: 2, h: 2 };
  flatWorld(g); g.areas = [area]; g.tapes = [];
  const stackAt = fillTapeAreas(g, g.areas), z = g.zones[0], stack = g.stacks[0], key = `${z.x},${z.y},${z.color}`;
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  Object.assign(g.inspections, { seen: [key], sigs: { [key]: stackSig(stack) }, photos: { [key]: { ok: true } } });
  const step = (wonky = () => false) => stepTapeBot(g, 0.05, [z], stackAt, wonky);
  delete g.inspections.sigs[key]; step();
  assert.equal(g.tapes.length, 0, 'a legacy scan without a fingerprint needs a fresh scan');
  stepInspector(g, 0.05, [z], stackAt, () => false);
  assert.ok(!g.inspections.seen.includes(key), 'the inspector rechecks an unverifiable legacy scan');
  g.inspections.seen = [key];
  g.inspections.sigs[key] = stackSig(stack);
  delete g.inspections.photos[key]; step();
  assert.equal(g.tapes.length, 0, 'a legacy scan without a verdict cannot approve tape');
  stepInspector(g, 0.05, [z], stackAt, () => false);
  assert.ok(!g.inspections.seen.includes(key), 'the inspector rechecks a scan without a verdict');
  g.inspections.seen = [key];
  g.inspections.photos = { [key]: { ok: true } };
  stack.touched = true; step();
  assert.equal(g.tapes.length, 0, 'a touched stack needs a fresh scan');
  stack.touched = false; stack.rots[0] = 0.2; step();
  assert.equal(g.tapes.length, 0, 'a changed stack needs a fresh scan');
  g.inspections.sigs[key] = stackSig(stack);
  g.inspections.photos[key].ok = false;
  stack.pen[0].crash = 1; step();
  assert.equal(g.tapes.length, 0, 'repairable damage prevents installation');
  stack.pen[0].crash = 0; step(() => true);
  assert.equal(g.tapes.length, 0, 'wonkiness prevents installation');
  g.inspections.photos[key].ok = true;
  step();
  assert.equal(g.tapes.length, 1, 'a current scan and suitable stack allow installation');
  g.tapes = []; g.hard = true; g.tapeBot.task = null; g.tapeBot.tapeJob = null;
  step();
  assert.equal(g.tapes.length, 0, 'an old hard-mode scan without placement information is not current');
  g.inspections.photos = { [key]: { ok: true, pens: [{ shift: 0 }] } };
  step();
  assert.equal(g.tapes.length, 1, 'a current hard-mode scan permits installation');
}

// Tape and photo followers select off-hallway poses without changing the work target.
{
  const g = newGame(1, 0), area = { color: 0, x: 8, y: 4, w: 4, h: 4 }, key = areaMarkKey(area);
  flatWorld(g);
  Object.assign(g, { w: 24, h: 18, walls: [], rooms: [{ x: 0, y: 0, w: 24, h: 18 }],
    doors: [{ x: -1, y: 5, w: 1, h: 2 }, { x: 24, y: 5, w: 1, h: 2 }] });
  g.areas = [area];
  g.zones = [{ x: 10, y: 6, color: 0, count: 1 }];
  g.stacks = [{ x: 10, y: 6, layers: [0], rots: [0], pen: [{ crash: 0, sq: 0 }] }];
  g.tapes = [{ ...area, key, postRevision: 0 }];
  Object.assign(g.fl, { x: 18, y: 13, speed: 0 });
  Object.assign(g.tapeBot, { mode: 'out', show: 1, state: 'working', x: 10, y: 6, a: 0, workKey: key,
    tapeJob: { key, phase: 'draw' } });
  const b = out(g.bot, { x: 5, y: 6, state: 'loiter', repath: 0 });
  g.botLevel = 'calm'; g.calmBots = true; // legacy fields: posing/following stay Normal
  stepLoiter(g, b, 0.05);
  assert.ok(b.tapeFollow && b.goal && !inHallway(g, b.goal, BOT_R), 'tape waiting goal clears the hallway');
  Object.assign(g.inspector, { x: 4, y: 6, task: { type: 'zone-photo', key, goal: { x: 4, y: 6 } } });
  b.repath = 0;
  stepLoiter(g, b, 0.05);
  assert.ok(b.photoPoseGoal && !inHallway(g, b.photoPoseGoal, BOT_R), 'photo pose clears the hallway');
  assert.deepEqual(g.inspector.task.goal, { x: 4, y: 6 }, 'active work position is unchanged');
}

// Idle bots trail an active Tape bot without crowding its work position.
{
  const g = newGame(1, 0), area = { color: 0, x: 8, y: 4, w: 4, h: 4 }, key = areaMarkKey(area);
  flatWorld(g);
  Object.assign(g, { w: 24, h: 18, walls: [], rooms: [{ x: 0, y: 0, w: 24, h: 18 }], doors: [] });
  g.zones = [{ x: 10, y: 6, color: 0, count: 1 }];
  g.stacks = [{ x: 10, y: 6, layers: [0], rots: [0], pen: [{ crash: 0, sq: 0 }] }];
  scanTapeZone(g, g.zones[0], g.stacks[0]);
  g.areas = [area];
  g.tapes = [{ ...area, key, postRevision: 0 }];
  Object.assign(g.fl, { x: 18, y: 13, speed: 0 });
  Object.assign(g.tapeBot, { mode: 'out', show: 1, state: 'working', x: 10, y: 6, a: 0, workKey: key,
    tapeJob: { key, phase: 'start' } });
  Object.assign(g.bot, { mode: 'out', show: 1, state: 'loiter', x: 5, y: 6, repath: 0 });
  stepLoiter(g, g.bot, 0.05);
  assert.equal(g.bot.tapeFollowArea, undefined, 'bots do not move toward the work area before tape drawing starts');
  g.tapeBot.tapeJob.phase = 'draw';
  g.bot.path = []; g.bot.passing = null; g.bot.repath = 0;
  for (let i = 0; i < 300; i++) { g.clock += 0.05; stepLoiter(g, g.bot, 0.05); }
  assert.ok(g.bot.tapeFollow, 'the idle bot follows the active tape job');
  assert.ok(Math.hypot(g.bot.x - g.tapeBot.x, g.bot.y - g.tapeBot.y) >= 1.6, 'it keeps a respectful gap');
  assert.ok(g.bot.x < area.x - 0.65 || g.bot.x > area.x + area.w + 0.65
    || g.bot.y < area.y - 0.65 || g.bot.y > area.y + area.h + 0.65, 'it poses outside the taped perimeter');
  assert.equal(roomAt(g, g.bot), 0, 'in a large work room, the follower finds a calm spot inside that room');
  g.tapeBot.workKey = null;
  g.tapeBot.tapeJob = null;
  stepLoiter(g, g.bot, 0.05);
  assert.equal(g.bot.tapeFollowArea, key, 'it waits for the Inspector to prepare the area photo');
  const nextArea = { color: 1, x: 16, y: 3, w: 3, h: 3 }, nextKey = areaMarkKey(nextArea);
  g.areas.push(nextArea);
  Object.assign(g.tapeBot, { workKey: nextKey, tapeJob: { key: nextKey, phase: 'draw' } });
  g.clock += 0.3;
  stepLoiter(g, g.bot, 0.05);
  assert.equal(g.bot.tapeFollowArea, key, 'a new tape job cannot replace the pending photo');
  Object.assign(g.inspector, { x: 4, y: 6 });
  g.inspector.task = { type: 'zone-photo', key, goal: { x: 4, y: 6 }, center: { x: 10, y: 6 } };
  const companion = structuredClone(g.bot);
  Object.assign(companion, { x: 5, y: 7, path: [], passing: null, repath: 0, tapeFollowArea: null, photoPoseArea: null });
  g.extraCleaners = [companion];
  for (let i = 0; i < 400; i++) {
    g.clock += 0.05;
    stepLoiter(g, g.bot, 0.05);
    stepLoiter(g, companion, 0.05);
  }
  assert.equal(companion.tapeFollowArea, key, 'an idle bot that did not follow the tape joins the photo');
  const posingBots = [g.bot, companion];
  assert.ok(posingBots.every((bot) => bot.x > 4 && bot.x < 10),
    'the followers and Tape bot pose between the Inspector and the zone');
  assert.ok(posingBots.every((bot) => Math.abs(bot.y - 6) > 0.8)
    && posingBots.some((bot) => bot.y > 6) && posingBots.some((bot) => bot.y < 6),
  'they fan to both sides and leave the photo centerline clear');
  for (const bot of posingBots) {
    const towardInspector = Math.atan2(g.inspector.y - bot.y, g.inspector.x - bot.x);
    const offset = Math.atan2(Math.sin(bot.a - towardInspector), Math.cos(bot.a - towardInspector));
    assert.ok(Math.abs(Math.abs(offset) - Math.PI / 6) < 0.08, 'each posing bot faces the Inspector at plus or minus 30 degrees');
  }
  Object.assign(g.bot, { x: 5, y: 3, a: 0, path: [{ x: 6, y: 3 }], passing: null,
    photoPoseArea: key, photoPoseView: { x: 4, y: 6 }, repath: 1 });
  const startX = g.bot.x;
  stepLoiter(g, g.bot, 0.1);
  assert.ok(g.bot.x - startX > SPEED * 0.1 && g.bot.x - startX <= FL_SPEED * 0.1 + 1e-6,
    'traveling to its photo pose uses right-of-way speed');
  g.inspections.areaPhotos[key] = { postRevision: 0,
    stackSigs: { [`${g.zones[0].x},${g.zones[0].y},${g.zones[0].color}`]: g.inspections.sigs[`${g.zones[0].x},${g.zones[0].y},${g.zones[0].color}`] } };
  g.inspector.task = null;
  g.clock += 0.3;
  stepLoiter(g, g.bot, 0.05);
  stepLoiter(g, companion, 0.05);
  assert.equal(g.bot.tapeFollowArea, nextKey, 'it follows the next tape job after the photo');
  g.inspector.task = { type: 'zone-photo', key, goal: { x: 4, y: 6 }, center: { x: 10, y: 6 } };
  stepLoiter(g, g.bot, 0.05);
  work(g, 'bot', 0.05, { x: 4, y: 3 });
  assert.notEqual(g.bot.state, 'loiter', 'a real job preempts the photo pose');
  g.inspector.task = null;
  delete g.inspections.areaPhotos[key];
  g.stacks = [];
  Object.assign(g.bot, { state: 'loiter', tapeFollowArea: key, tapePoseUntil: 0, path: [], passing: null, repath: 0 });
  stepLoiter(g, g.bot, 0.05);
  assert.equal(g.bot.tapeFollowArea, nextKey, 'an invalidated area does not hold a pending pose');
}

const poseWaitGame = () => {
  const g = solo('inspector', 'bot'), area = { color: 0, x: 8, y: 4, w: 4, h: 4 }, key = areaMarkKey(area);
  const zone = { x: 10, y: 6, color: 0, count: 1 };
  const stack = { x: 10, y: 6, layers: [0], rots: [0], pen: [{ crash: 0, sq: 0 }] };
  Object.assign(g, { w: 24, h: 18, walls: [], rooms: [{ x: 0, y: 0, w: 24, h: 18 }], doors: [],
    areas: [area], zones: [zone], stacks: [stack],
    tapes: [{ ...area, key, sig: '', broken: false, posts: [true, true, true, true],
      edges: [true, true, true, true], postRevision: 0 }] });
  Object.assign(g.fl, { x: 18, y: 13, speed: 0 });
  scanTapeZone(g, zone, stack);
  out(g.inspector, { x: 4, y: 6, state: 'working', shooting: 0,
    task: { type: 'zone-photo', key, area, zones: [zone], center: { x: 10, y: 6 },
      target: { x: 10, y: 6 }, goal: { x: 4, y: 6 } }, job: { key, area, phase: 'zone-photo' } });
  out(g.bot, { x: 5.5, y: 8.375, state: 'loiter', tapeFollowArea: key, photoPoseArea: key,
    photoPoseView: { x: 4, y: 6 }, photoPoseGoal: { x: 6.375, y: 8.375 }, path: [{ x: 6.375, y: 8.375 }] });
  return g;
};
const poseWaitStep = (g, dt = 0.05) => {
  g.clock += dt;
  stepInspector(g, dt, g.zones, (zone) => g.stacks.find((s) => s.x === zone.x && s.y === zone.y), () => false);
};

// A clean bot pauses skid work for a group photo, then resumes it; oil work still takes precedence.
{
  const g = poseWaitGame(), b = g.bot, key = g.inspector.task.key;
  const mark = { id: 'skid:photo', x: 6, y: 8, a: 0, left: 1 };
  g.skidMarks = [mark];
  Object.assign(b, { state: 'working', task: { type: 'skid', key: mark.id, id: mark.id,
    goal: { x: mark.x, y: mark.y, r: 0.35 }, covered: false },
    tapeFollowArea: null, photoPoseArea: null, photoPoseView: null, photoPoseGoal: undefined, repath: 0 });
  stepBot(g, 0.05, OIL_DROP_AREA);
  assert.equal(b.task, null, 'the active skid job is suspended for the photo');
  assert.equal(b.photoSkidTask.id, mark.id, 'the skid job is retained for resumption');
  assert.equal(b.state, 'loiter', 'the cleaner joins the photo participants');
  assert.equal(b.photoPoseArea, key, 'the cleaner plans a pose for the active photo');
  assert.ok(b.photoPoseGoal, 'the cleaner receives a photo pose goal');
  const savedGame = newGame(4, 0);
  savedGame.bot.photoSkidTask = b.photoSkidTask;
  const saved = deserializeGame(JSON.parse(JSON.stringify(serializeGame(savedGame))));
  assert.equal(saved.bot.photoSkidTask.id, mark.id, 'the paused task survives save and restore');
  assert.equal(snapshot(g).bot.photoSkidTask.id, mark.id, 'the paused task is synchronized');

  g.inspector.task = null;
  stepBot(g, 0.05, OIL_DROP_AREA);
  assert.equal(b.task.id, mark.id, 'the cleaner resumes the skid job after the photo');
  assert.equal(b.photoSkidTask, undefined, 'the paused job is removed after resumption');

  const oilGame = poseWaitGame(), oilBot = oilGame.bot;
  const oilMark = { id: 'skid:oil-photo', x: 6, y: 8, a: 0, left: 1 };
  oilGame.skidMarks = [oilMark];
  oilGame.oil = [{ id: 'oil:photo', x: 7, y: 8, r: 0.163, drops: 1 }];
  Object.assign(oilBot, { state: 'working', task: { type: 'skid', key: oilMark.id, id: oilMark.id,
    goal: { x: oilMark.x, y: oilMark.y, r: 0.35 }, covered: false },
    tapeFollowArea: null, photoPoseArea: null, photoPoseView: null, photoPoseGoal: undefined, repath: 0 });
  stepBot(oilGame, 0.05, OIL_DROP_AREA);
  assert.equal(oilBot.task.type, 'spill', 'oil work takes precedence over joining the photo');
  assert.equal(oilBot.photoSkidTask.id, oilMark.id, 'the paused skid job remains queued behind oil');
  assert.notEqual(oilBot.state, 'loiter', 'the cleaner keeps working instead of posing');
}

// A nearby participant reaches its genuine planned pose and turns before the group photo.
{
  const g = poseWaitGame(), b = g.bot, key = g.inspector.task.key;
  b.repath = 0;
  stepLoiter(g, b, 0.05);
  assert.ok(b.photoPoseGoal && pathLength(b, b.path) <= 2, 'the bot has a reachable nearby pose');
  for (let i = 0; i < 49; i++) poseWaitStep(g);
  assert.equal(g.inspections.areaPhotos[key], undefined, 'the Inspector waits past the normal scan');
  const start = { x: b.x, y: b.y };
  for (let i = 0; i < 50 && !g.inspections.areaPhotos[key]; i++) {
    stepWorker(g, b, 0.05, false, null, null);
    poseWaitStep(g);
  }
  const photo = g.inspections.areaPhotos[key];
  assert.ok(photo && photo.t < 5, 'the photo is taken as soon as the participant is ready');
  assert.ok(Math.hypot(b.x - start.x, b.y - start.y) > 0.1, 'the participant moved into its pose');
  assert.equal(photo.scene.state.bot.x, b.x, 'the frozen photo contains the arriving bot');
  assert.equal(b.photoPoseGoal, null, 'the completed photo clears its pose assignment');
  const target = Math.atan2(g.inspector.y - b.y, g.inspector.x - b.x) - Math.PI / 6;
  assert.ok(Math.abs(Math.atan2(Math.sin(target - b.a), Math.cos(target - b.a))) <= 0.1, 'the participant faces the Inspector');
}

// Ineligible or unreachable bots cannot extend the ordinary scan.
for (const [label, change] of [
  ['hidden', (g) => { g.bot.show = 0; }],
  ['busy', (g) => { g.bot.state = 'working'; }],
  ['assigned work', (g) => { g.bot.task = { type: 'clean' }; }],
  ['fleeing', (g) => { g.bot.state = 'flee'; }],
  ['distant', (g) => { g.bot.x = 2; }],
  ['failed planning', (g) => { g.bot.photoPoseGoal = null; g.bot.path = []; }],
  ['unfinished route', (g) => { g.bot.path = [{ x: 6, y: 8.375 }]; }],
  ['blocked route', (g) => { g.walls.push({ x: 5.9, y: 8, w: 0.1, h: 1 }); }],
  ['blocked detour', (g) => {
    g.bot.passing = { x: 5.5, y: 8.875, next: { x: 6, y: 8.875 } };
    g.walls.push({ x: 5.25, y: 8.8, w: 0.4, h: 0.2 });
  }],
  ['yielding', (g) => { g.bot.planKey = 'photo-yield'; }],
  ['changed viewpoint', (g) => { g.bot.photoPoseView.x = 2; }],
]) {
  const g = poseWaitGame(), key = g.inspector.task.key;
  change(g);
  for (let i = 0; i < 50 && !g.inspections.areaPhotos[key]; i++) poseWaitStep(g);
  assert.ok(g.inspections.areaPhotos[key]?.t <= 2.45 + 1e-8, `${label} does not delay the photo`);
}

// A real right-of-way threat disqualifies a participant without changing its threat state.
{
  const g = poseWaitGame(), key = g.inspector.task.key;
  g.hard = true;
  g.fixBot = structuredClone(g.bot);
  Object.assign(g.fixBot, { x: 5.5, y: 7.2, state: 'right-of-way', path: [] });
  assert.equal(threatOf(g, g.bot, true).kind, 'bot');
  for (let i = 0; i < 50 && !g.inspections.areaPhotos[key]; i++) poseWaitStep(g);
  assert.ok(g.inspections.areaPhotos[key]?.t <= 2.45 + 1e-8, 'a threatened participant cannot delay the photo');
  assert.equal(g.bot.fleeUntil, undefined, 'checking readiness has no threat-state side effects');
}

// Older pose state is replanned even when its retry timer has not expired.
{
  const g = poseWaitGame(), b = g.bot;
  delete b.photoPoseGoal;
  b.repath = 1e9;
  stepLoiter(g, b, 0.05);
  assert.ok(b.photoPoseGoal, 'legacy pose state gets a genuine assigned goal');
  work(g, 'bot', 0.05);
  assert.equal(b.photoPoseGoal, null, 'a new job clears the pose assignment');
}

// Several candidates can hold the photo, but leaving or becoming busy ends their wait.
{
  const g = poseWaitGame(), key = g.inspector.task.key, b = g.bot;
  const extra = structuredClone(b);
  Object.assign(extra, { x: 5.5, y: 3.625, photoPoseGoal: { x: 6.375, y: 3.625 },
    path: [{ x: 6.375, y: 3.625 }] });
  g.extraCleaners = [extra];
  for (let i = 0; i < 49; i++) poseWaitStep(g);
  Object.assign(b, b.photoPoseGoal, { path: [], a: Math.atan2(6 - b.photoPoseGoal.y, 4 - b.photoPoseGoal.x) - Math.PI / 6 });
  poseWaitStep(g);
  assert.equal(g.inspections.areaPhotos[key], undefined, 'another nearby participant still holds the photo');
  extra.state = 'working';
  poseWaitStep(g);
  assert.ok(g.inspections.areaPhotos[key], 'the photo proceeds when the remaining participant gets a job');
}

// A participant at its pose can finish turning, but late arrivals cannot restart the deadline.
{
  const g = poseWaitGame(), key = g.inspector.task.key, b = g.bot;
  Object.assign(b, b.photoPoseGoal, { path: [], a: 0 });
  for (let i = 0; i < 49; i++) poseWaitStep(g);
  assert.equal(g.inspections.areaPhotos[key], undefined, 'turning in place holds the photo');
  const extra = structuredClone(b);
  Object.assign(extra, { x: 5.5, y: 3.625, photoPoseGoal: { x: 6.375, y: 3.625 },
    path: [{ x: 6.375, y: 3.625 }] });
  g.extraCleaners = [extra];
  b.state = 'flee';
  for (let i = 0; i < 60 && !g.inspections.areaPhotos[key]; i++) poseWaitStep(g);
  assert.ok(Math.abs(g.inspections.areaPhotos[key].t - 5) < 1e-7, 'a later candidate cannot extend the five-second cap');
}

// An aiming interruption cannot restart the scan or extend its deadline.
{
  const g = poseWaitGame(), key = g.inspector.task.key;
  for (let i = 0; i < 98; i++) poseWaitStep(g);
  g.inspector.a = Math.PI;
  for (let i = 0; i < 3 && !g.inspections.areaPhotos[key]; i++) poseWaitStep(g);
  assert.ok(Math.abs(g.inspections.areaPhotos[key].t - 5) < 1e-7, 'the original deadline survives interrupted aiming');
}

// Being displaced from the viewpoint does not postpone an already-started scan indefinitely.
{
  const g = poseWaitGame(), key = g.inspector.task.key;
  for (let i = 0; i < 98; i++) poseWaitStep(g);
  g.inspector.x = 2;
  g.inspector.path = [{ x: 4, y: 6 }];
  for (let i = 0; i < 3 && !g.inspections.areaPhotos[key]; i++) poseWaitStep(g);
  assert.ok(Math.abs(g.inspections.areaPhotos[key].t - 5) < 1e-7, 'displacement cannot extend the scan deadline');
}

// Route waiting also respects the original deadline instead of trapping an active scan.
{
  const g = poseWaitGame(), key = g.inspector.task.key;
  for (let i = 0; i < 99; i++) poseWaitStep(g);
  g.inspector.routeLoiter = { x: 4, y: 6, time: 0, elapsed: 0, truckWait: {} };
  poseWaitStep(g);
  assert.ok(Math.abs(g.inspections.areaPhotos[key].t - 5) < 1e-7, 'route waiting cannot extend the scan deadline');
  assert.equal(g.inspector.routeLoiter, null, 'the completed job releases its route wait');
}

// An individual stack scan retains its original timing even when a poser is nearby.
{
  const g = poseWaitGame(), zone = g.zones[0], key = `${zone.x},${zone.y},${zone.color}`;
  g.inspections.seen = []; g.inspections.sigs = {}; g.inspections.photos = {};
  Object.assign(g.inspector, { x: 7.5, y: 6, task: { type: 'inspect', key,
    target: { x: zone.x, y: zone.y, color: zone.color }, goal: { x: 7.5, y: 6 } },
    job: { key, zone, phase: 'inspect' } });
  for (let i = 0; i < 26 && !g.inspections.photos[key]; i++) poseWaitStep(g);
  assert.ok(g.inspections.photos[key]?.t <= 1.25 + 1e-8, 'individual scans do not wait for posers');
}

// The fixed scan start and assigned pose survive saves and party snapshots.
{
  const g = poseWaitGame(), key = g.inspector.task.key;
  for (let i = 0; i < 64; i++) poseWaitStep(g);
  const saveGame = newGame(4, 0);
  Object.assign(saveGame, { clock: g.clock, bot: structuredClone(g.bot), inspector: structuredClone(g.inspector),
    inspections: structuredClone(g.inspections), tapes: structuredClone(g.tapes) });
  const restored = deserializeGame(JSON.parse(JSON.stringify(serializeGame(saveGame))));
  Object.assign(restored, { w: g.w, h: g.h, walls: g.walls, rooms: g.rooms, doors: g.doors,
    areas: g.areas, zones: g.zones, stacks: g.stacks });
  Object.assign(restored.fl, { x: 18, y: 13, speed: 0 });
  const guest = poseWaitGame();
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(g))));
  for (const copy of [restored, guest]) {
    assert.deepEqual(copy.bot.photoPoseGoal, g.bot.photoPoseGoal, 'the pose assignment survives serialization');
    assert.equal(copy.inspector.task.photoScanStartedAt, g.inspector.task.photoScanStartedAt, 'the scan start survives serialization');
    for (let i = 0; i < 40 && !copy.inspections.areaPhotos[key]; i++) poseWaitStep(copy);
    assert.ok(Math.abs(copy.inspections.areaPhotos[key].t - 5) < 1e-7, 'restoring cannot extend the original deadline');
  }
}

// A photo job invalidated during the extension is abandoned.
{
  const g = poseWaitGame(), key = g.inspector.task.key;
  for (let i = 0; i < 49; i++) poseWaitStep(g);
  g.stacks[0].touched = true;
  poseWaitStep(g);
  assert.equal(g.inspector.task, null);
  assert.equal(g.inspections.areaPhotos[key], undefined);
  assert.equal(g.bot.photoPoseGoal, null, 'an invalidated photo clears its pose assignment');
}

// The photo group cooperates with the Inspector without ignoring real threats.
{
  const g = solo('inspector', 'bot', 'fixBot');
  g.hard = true;
  Object.assign(g.fl, { x: 18, y: 12, speed: 0 });
  const b = out(g.bot, { x: 6, y: 6, state: 'loiter', repath: 0 });
  const inspector = out(g.inspector, { x: 5, y: 6, state: 'right-of-way',
    path: [{ x: 10, y: 6 }], task: { type: 'zone-photo', key: 'photo', goal: { x: 10, y: 6 } } });
  b.yelledBy = 'inspector'; b.yelledUntil = g.clock + 1;
  assert.equal(threatOf(g, b).kind, null, 'the photo group ignores the Inspector’s right of way and yield requests');
  settle(g, inspector, true, false);
  assert.equal(inspector.state, 'going-to-work', 'the Inspector does not use right of way for an area photo');
  b.yelledUntil = 0;
  inspector.state = 'working';
  yellIfBlocked(g, inspector);
  assert.equal(b.yelledUntil, 0, 'the photographing Inspector does not yell at its group');
  const other = out(g.fixBot, { x: 6, y: 7, state: 'right-of-way', path: [] });
  assert.equal(threatOf(g, b).kind, 'bot', 'another worker can still request right of way');
  other.show = 0;
  Object.assign(g.fl, { x: 5, y: 6, a: 0, speed: FL_SPEED });
  assert.equal(threatOf(g, b).kind, 'truck', 'an approaching forklift is still a threat');
}

// Photo participants move aside calmly if they block the Inspector's route.
{
  const g = solo('inspector', 'bot');
  g.hard = true;
  Object.assign(g.fl, { x: 18, y: 12, speed: 0 });
  const area = { color: 0, x: 12, y: 4, w: 4, h: 4 }, key = areaMarkKey(area);
  g.areas = [area];
  const inspector = out(g.inspector, { x: 5, y: 6, state: 'going-to-work',
    path: [{ x: 10, y: 6 }], task: { type: 'zone-photo', key, goal: { x: 10, y: 6 } } });
  const b = out(g.bot, { x: 6, y: 6, state: 'loiter', repath: 0 });
  for (let i = 0; i < 30; i++) { g.clock += 0.05; stepWorker(g, b, 0.05, false, null, null); }
  assert.notEqual(b.state, 'flee', 'the blocking poser does not flee');
  assert.ok(Math.abs(b.y - inspector.y) > 0.7, 'the poser clears the route at normal speed');
}

// In a narrow corridor the blocker can move forward when there is no room to step aside.
{
  const g = solo('inspector', 'bot');
  Object.assign(g, { hard: true, w: 24, h: 12, walls: [
    { x: 3, y: 0, w: 12, h: 5.5 }, { x: 3, y: 6.5, w: 12, h: 5.5 },
  ] });
  Object.assign(g.fl, { x: 22, y: 10, speed: 0 });
  const area = { color: 0, x: 17, y: 4, w: 4, h: 4 }, key = areaMarkKey(area);
  g.areas = [area];
  out(g.inspector, { x: 5, y: 6, state: 'going-to-work',
    path: [{ x: 15, y: 6 }], task: { type: 'zone-photo', key, goal: { x: 15, y: 6 } } });
  const b = out(g.bot, { x: 6, y: 6, state: 'loiter', repath: 0 });
  for (let i = 0; i < 30; i++) { g.clock += 0.05; stepWorker(g, b, 0.05, false, null, null); }
  assert.ok(b.x > 6.5 && b.state !== 'flee', 'the bot advances along the corridor without fleeing');
}

// Idle photo participants follow the Inspector through a doorway before fanning out.
for (const startsAhead of [false, true]) {
  const g = solo('inspector', 'bot'), area = { color: 0, x: 18, y: 4, w: 4, h: 4 }, key = areaMarkKey(area);
  const zone = { x: 20, y: 6, color: 0, count: 1 };
  const stack = { x: 20, y: 6, layers: [0], rots: [0], pen: [{ crash: 0, sq: 0 }] };
  Object.assign(g, { hard: true, w: 26, h: 12, areas: [area], zones: [zone], stacks: [stack],
    walls: [{ x: 10, y: 0, w: 1, h: 5.5 }, { x: 10, y: 6.5, w: 1, h: 5.5 }],
    doors: [{ x: 10, y: 5.5, w: 1, h: 1 }],
    rooms: [{ x: 0, y: 0, w: 10, h: 12 }, { x: 11, y: 0, w: 15, h: 12 }],
    tapes: [{ ...area, key, posts: [true, true, true, true], edges: [true, true, true, true], postRevision: 0 }] });
  Object.assign(g.fl, { x: 24, y: 10, speed: 0 });
  scanTapeZone(g, zone, stack);
  const inspector = out(g.inspector, { x: 5, y: 6, state: 'going-to-work', repath: 1e9,
    task: { type: 'zone-photo', key, area, zones: [zone], center: { x: 20, y: 6 },
      target: { x: 20, y: 6 }, goal: { x: 15, y: 6 } },
    job: { key, area, phase: 'zone-photo' } });
  const b = out(g.bot, { x: startsAhead ? 6.2 : 3, y: 6, state: 'loiter', repath: 0 });
  const extra = structuredClone(b);
  Object.assign(extra, { x: startsAhead ? 3 : 1.6, y: 6, path: [], repath: 0 });
  g.extraCleaners = [extra];
  inspector.path = plan(buildGrid(g, 0.45, false, inspector), inspector, 80,
    (x, y, cost) => Math.hypot(x - 15, y - 6) * 10 + cost * 0.02, { x: 15, y: 6, radius: 0.2 });
  let followed = false, chained = false, yielded = false, fled = false, rushed = false, overlap = false;
  for (let i = 0; i < 700 && inspector.task; i++) {
    g.clock += 0.05;
    stepInspector(g, 0.05, [zone], () => stack, () => false);
    for (const follower of [b, extra]) stepWorker(g, follower, 0.05, false, null, null);
    if (inspector.x < 10 && b.goal && b.photoPoseArea !== key && b.goal.x < inspector.x) followed = true;
    if (inspector.x < 10 && extra.goal && extra.photoPoseArea !== key && extra.photoPoseView
      && Math.hypot(extra.photoPoseView.x - b.x, extra.photoPoseView.y - b.y) < 1) chained = true;
    if (b.planKey === 'photo-yield') yielded = true;
    if ([b, extra].some((follower) => follower.state === 'flee')) fled = true;
    if (inspector.state === 'right-of-way') rushed = true;
    if (Math.hypot(b.x - extra.x, b.y - extra.y) < BOT_R * 2 - 1e-6) overlap = true;
  }
  if (startsAhead) assert.ok(yielded, 'a follower initially in the Inspector’s way yields calmly');
  else {
    assert.ok(followed, 'a follower travels behind the Inspector instead of directly to a pose');
    assert.ok(chained, 'additional followers trail the bot immediately ahead');
  }
  assert.ok(!fled && !rushed, 'the group travels without the Inspector scattering it');
  assert.ok(!overlap, 'the followers retain collision spacing through the narrow doorway');
  assert.ok(b.x > 11 && extra.x > 11, 'both followers pass through the doorway');
  assert.ok(g.inspections.areaPhotos[key], 'the Inspector completes the photo without waiting indefinitely');
}

// Tape followers wait in an adjacent room when the work room is too small.
{
  const g = newGame(1, 0), area = { color: 0, x: 2, y: 4, w: 4, h: 4 }, key = areaMarkKey(area);
  flatWorld(g);
  Object.assign(g, { w: 20, h: 12, walls: [], rooms: [
    { x: 0, y: 0, w: 8, h: 12 }, { x: 9, y: 0, w: 11, h: 12 },
  ], doors: [{ x: 8, y: 4, w: 1, h: 4 }] });
  g.stacks = []; g.areas = [area]; g.tapes = [{ ...area, key, postRevision: 0 }];
  Object.assign(g.fl, { x: 18, y: 10, speed: 0 });
  Object.assign(g.tapeBot, { mode: 'out', show: 1, state: 'working', x: 5.5, y: 6, a: 0,
    tapeJob: { key, phase: 'draw' } });
  Object.assign(g.bot, { mode: 'out', show: 1, state: 'loiter', x: 3, y: 6, repath: 0 });
  g.clock += 0.05; stepLoiter(g, g.bot, 0.05);
  assert.equal(roomAt(g, g.bot.path.at(-1)), 1, 'the selected calm waiting spot is in the adjacent room');
  for (let i = 1; i < 400; i++) { g.clock += 0.05; stepLoiter(g, g.bot, 0.05); }
  assert.equal(roomAt(g, g.bot), 1, 'the idle bot routes into the adjacent room');
}

// A nearby cone bot poses instead of retrieving obsolete cones, but keeps priority on placing missing cones.
{
  const g = newGame(1, 0), area = { color: 0, x: 8, y: 4, w: 4, h: 4 }, key = areaMarkKey(area);
  flatWorld(g);
  g.stacks = []; g.areas = [area]; g.tapes = [{ ...area, key, broken: false, postRevision: 0 }];
  g.cones = [{ id: 'old-cone', goalId: 'obsolete', x: 6.5, y: 6, placedX: 6.5, placedY: 6 }];
  Object.assign(g.fl, { x: g.w - 2, y: g.h - 2, speed: 0 });
  Object.assign(g.coneBot, { mode: 'out', show: 1, state: 'going-to-work', x: 7, y: 6,
    task: { type: 'retrieve', key: 'retrieve:old-cone', id: 'old-cone', goal: { x: 6.5, y: 6 } }, path: [], repath: 0 });
  g.inspector.task = { type: 'zone-photo', key, area, goal: { x: 4, y: 6 }, center: { x: 10, y: 6 } };
  stepConeBot(g, 0.05, []);
  assert.equal(g.coneBot.task, null, 'the nearby bot interrupts a retrieval job for the photo pose');
  assert.equal(g.coneBot.tapeFollowArea, key, 'it joins the area-photo pose');
  assert.equal(g.cones.length, 1, 'posing does not remove the cleanup cone');

  g.coneBot.tapeFollowArea = null;
  g.coneBot.photoPoseArea = null;
  g.coneBot.path = [];
  g.coneBot.state = 'loiter';
  g.cones = [];
  g.oil = [{ id: 'spill', x: 4, y: 3, r: 1 }];
  g.clock += 0.6;
  stepConeBot(g, 0.05, []);
  assert.equal(g.coneBot.task?.type, 'place', 'placing a new cone takes priority over posing');
}

// A settled taped area gets one group photo; post replacement refreshes it, and a failed rescan restores individual coverage.
{
  const g = newGame(1, 0), area = { color: 0, x: 5, y: 5, w: 5, h: 2 }, key = areaMarkKey(area);
  flatWorld(g);
  g.areas = [area];
  g.zones = [{ x: 6, y: 6, color: 0, count: 1 }, { x: 9, y: 6, color: 0, count: 1 }];
  g.stacks = g.zones.map((z) => ({ x: z.x, y: z.y, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }],
    pen: [{ crash: 0, sq: 0, shift: 0 }] }));
  g.tapes = [{ ...area, key, posts: [true, true, true, true], edges: [true, true, true, true], postRevision: 3 }];
  Object.assign(g.fl, { x: 18, y: 13, speed: 0 });
  Object.assign(g.inspector, { mode: 'out', show: 1, x: 3, y: 6, state: 'loiter' });
  const stackAt = (z) => g.stacks.find((s) => s.x === z.x && s.y === z.y);
  const zoneKeys = g.zones.map((z) => `${z.x},${z.y},${z.color}`);
  for (let i = 0; i < g.zones.length; i++) scanTapeZone(g, g.zones[i], g.stacks[i]);
  const step = (wonky = () => false) => { g.clock += 0.05; stepInspector(g, 0.05, g.zones, stackAt, wonky); };
  for (let i = 0; i < 6000 && !(g.inspector.task?.type === 'zone-photo' && g.inspector.shooting > 0); i++) step();
  const shootingStarted = g.clock - g.inspector.shooting;
  for (let i = 0; i < Math.round(BOX_SECS / 0.05); i++) step();
  assert.equal(g.inspections.areaPhotos?.[key], undefined, 'an area photo takes longer than an individual stack scan');
  for (let i = 0; i < 6000 && !g.inspections.areaPhotos?.[key]; i++) step();
  const first = g.inspections.areaPhotos[key];
  assert.ok(first.t - shootingStarted >= AREA_SECS - 0.05, 'the area scan takes twice as long as a stack scan');
  assert.ok(first.dist > Math.hypot(area.w, area.h) / 2 + 2.2, 'the Inspector takes the area photo from farther back');
  assert.ok(first?.scene?.state.stacks.length === 2, 'the group photo includes both zone stacks');
  const gallery = endPhotos(g);
  assert.equal(gallery.length, 1, 'one area photo replaces the individual stack photos in the gallery');
  assert.equal(gallery[0].areaKey, key);

  const corner = tapeCorners(g.tapes[0])[0];
  stepTapeCollisions(g, [rectPoly(corner.x, corner.y, 0.2, 0.2, 0)]);
  assert.equal(g.tapes[0].postRevision, 4, 'breaking a post marks the group photo stale');
  g.tapeBot.workKey = key;
  for (let i = 0; i < 40; i++) step();
  assert.equal(g.inspections.areaPhotos[key], first, 'the Inspector waits for the active tape job to finish');
  g.tapeBot.workKey = null;
  for (let i = 0; i < 6000 && g.inspections.areaPhotos[key] === first; i++) step();
  const refreshed = g.inspections.areaPhotos[key];
  assert.ok(refreshed && refreshed !== first && refreshed.postRevision === 4, 'the zone photo is retaken after the post is replaced');

  g.stacks[0].touched = true;
  for (let i = 0; i < 6000 && g.inspections.areaPhotos[key]; i++) step(() => true);
  assert.equal(g.inspections.areaPhotos[key], undefined, 'a failed rescan removes the group photo');
  assert.ok(g.inspections.seen.includes(zoneKeys[0]), 'the failed stack keeps its rescan');
  assert.ok(!g.inspections.seen.includes(zoneKeys[1]), 'the other stacks in the area are queued for individual photos');
  assert.equal(g.inspections.photos[zoneKeys[1]], undefined, 'the old group-covered stack picture is discarded');
}

// A zone photo uses a closer clear viewpoint when a surrounding wall blocks the usual distant spots.
{
  const g = solo('inspector'), area = { color: 0, x: 10, y: 4, w: 4, h: 4 }, key = areaMarkKey(area);
  const zone = { x: 12, y: 6, color: 0, count: 1 };
  const stack = { x: 12, y: 6, layers: [0], rots: [0], pen: [{ crash: 0, sq: 0 }] };
  Object.assign(g, { w: 24, h: 18, areas: [area], zones: [zone], stacks: [stack], walls: [
    { x: 6.5, y: 0, w: 0.2, h: 4.5 }, { x: 6.5, y: 5.6, w: 0.2, h: 12.4 },
    { x: 17.3, y: 0, w: 0.2, h: 18 }, { x: 6.5, y: 0, w: 11, h: 0.2 }, { x: 6.5, y: 11.5, w: 11, h: 0.2 },
    ], tapes: [{ ...area, key, posts: [true, true, true, true], edges: [true, true, true, true], postRevision: 0 }] });
  Object.assign(g.fl, { x: 22, y: 16, speed: 0 });
  scanTapeZone(g, zone, stack);
  out(g.inspector, { x: 3, y: 6, state: 'loiter', repath: 0 });
  const stackAt = () => stack;
  for (let i = 0; i < 6000 && !g.inspections.areaPhotos?.[key]; i++) {
    g.clock += 0.05;
    stepInspector(g, 0.05, [zone], stackAt, () => false);
  }
  const photo = g.inspections.areaPhotos[key], view = { x: area.x + area.w / 2, y: area.y + area.h / 2 };
  assert.ok(photo, 'the Inspector completes the obstructed zone photo');
  const lens = { x: view.x - Math.cos(photo.view) * photo.dist, y: view.y - Math.sin(photo.view) * photo.dist };
  assert.ok(!g.walls.some((w) => sightHits(lens, view, w.x + w.w / 2, w.y + w.h / 2, w.w / 2, w.h / 2)),
    'the Inspector has line of sight to the zone');
  const usualDistance = Math.hypot(area.w / 2 + 0.3 + BOT_R, area.h / 2 + 0.3 + BOT_R) + 4.5;
  assert.ok(photo.dist < usualDistance, 'the Inspector moves closer when distant viewpoints are blocked');
}

// A clear centerline is not enough when a wall hides an edge of the area.
for (const partialOnly of [false, true]) {
  const g = solo('inspector'), area = { color: 0, x: 10, y: 4, w: 4, h: 4 }, key = areaMarkKey(area);
  const zone = { x: 12, y: 6, color: 0, count: 1 };
  const stack = { x: 12, y: 6, layers: [0], rots: [0], pen: [{ crash: 0, sq: 0 }] };
  const wall = partialOnly ? { x: 10.8, y: 3.5, w: 0.2, h: 5 }
    : { x: 8, y: 0, w: 0.2, h: 5.2 };
  if (!partialOnly) {
    const hits = (p) => sightHits({ x: 5, y: 6 }, p, wall.x + wall.w / 2, wall.y + wall.h / 2, wall.w / 2, wall.h / 2);
    assert.ok(!hits({ x: 12, y: 6 }) && hits({ x: 10, y: 4 }), 'the old centerline test misses the obstruction');
  }
  Object.assign(g, { w: 24, h: 18, areas: [area], zones: [zone], stacks: [stack], walls: [wall],
    tapes: [{ ...area, key, posts: [true, true, true, true], edges: [true, true, true, true], postRevision: 0 }] });
  Object.assign(g.fl, { x: 22, y: 16, speed: 0 });
  scanTapeZone(g, zone, stack);
  out(g.inspector, { x: 5, y: 6, state: 'loiter', repath: 0 });
  for (let i = 0; i < 6000 && !g.inspections.areaPhotos?.[key]; i++) {
    g.clock += 0.05;
    stepInspector(g, 0.05, [zone], () => stack, () => false);
  }
  const photo = g.inspections.areaPhotos[key];
  assert.ok(photo, 'a photo is still taken when a full view is impossible');
  const center = { x: 12, y: 6 };
  const lens = { x: center.x - Math.cos(photo.view) * photo.dist, y: center.y - Math.sin(photo.view) * photo.dist };
  const blocked = (p) => sightHits(lens, p, wall.x + wall.w / 2, wall.y + wall.h / 2, wall.w / 2, wall.h / 2);
  const corners = [[10, 4], [14, 4], [10, 8], [14, 8]].map(([x, y]) => ({ x, y }));
  if (partialOnly) assert.ok(blocked({ x: 10.9, y: 6 }), 'the partial-view fallback is used only when necessary');
  else assert.ok(corners.every((p) => !blocked(p)), 'all area corners are visible, not just the center');
}

// Righting bot: reachable pallet first (set down on a free spot), then the box onto it, upright; unreachable ones are beamed from a distance.
{
  const mk = (x, y, lx, ly) => ({ x, y, a: 0, layers: [1], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ crash: 0, sq: 0, tip: 1, loose: { x: lx, y: ly, a: 0.3 } }] });
  const g = newGame(1, 0);
  flatWorld(g); g.stacks = []; g.bot = null; g.inspector = null; g.coneBot = null; g.tapeBot = null;
  Object.assign(g.fl, { x: 2, y: 2, speed: 0 });
  assert.ok(g.fixBot && g.fixBot.show === 0, 'a righting bot waits behind the hatch');
  const box = mk(g.w / 2, g.h / 2, g.w / 2 + 2, g.h / 2 + 1);
  markPlayerPens(box.pen, 1, g.clock);
  g.stacks.push(box);
  const start = { x: box.x, y: box.y };
  let palletFirst = false, lifted = false, carried = null, lastBot = null, palletAngle = null, aligned = false, palletAligned = false, palletLeft = false;
  for (let i = 0; i < 120 * 90 && (g.fixBot.carry || g.stacks.some((s) => s.pen[0].tip || s.pen[0].loose)); i++) {
    update(g, NONE, 1 / 120);
    const l = box.pen[0].loose;
    lifted ||= !!l?.lift;
    if (g.fixBot.carry) lastBot = { x: g.fixBot.x, y: g.fixBot.y };
    if (g.fixBot.carry && g.fixBot.unfold > 0 && !carried) carried = structuredClone(JSON.parse(JSON.stringify(g.fixBot)));
    palletFirst ||= !!l?.set && box.pen[0].tip === 1;
    if (l?.set) {
      if (palletAngle === null) palletAngle = l.a;
      assert.equal(l.a, palletAngle, 'the set pallet does not rotate during the box job');
    }
    aligned ||= g.fixBot.fix?.phase === 'align' && g.fixBot.fix.kind === 'box';
    palletAligned ||= g.fixBot.fix?.phase === 'align' && g.fixBot.fix.kind === 'pallet';
    palletLeft ||= g.fixBot.fixLeave?.kind === 'pallet';
    if (g.fixBot.fix?.kind === 'pallet' && ['align', 'down'].includes(g.fixBot.fix.phase)) {
      assert.ok(Math.hypot(l.x - g.fixBot.x, l.y - g.fixBot.y) < 1e-9, 'the pallet stays beneath the bot while it is placed');
    }
  }
  assert.ok(lifted && palletFirst && palletAligned && palletLeft, 'the pallet is lifted, aligned and set down before the box is touched');
  assert.ok(carried?.carry?.layers.length === 1 && carried.unfold > 0, 'a box in the beam is plain JSON (saved with the bot) and the bot is unfolded');
  const fixed = g.stacks[0];
  assert.ok(g.stacks.length === 1 && !fixed.pen[0].tip && !fixed.pen[0].loose && !g.fixBot.carry, 'the box ends upright on a pallet');
  assert.equal(g.fixBot.lastJobTruck, 1, 'the righting job belongs to the player who moved the box');
  assert.ok(aligned && Math.abs(Math.atan2(Math.sin(fixed.a - palletAngle), Math.cos(fixed.a - palletAngle))) < 1e-9, 'the box is placed at the pallet angle after alignment');
  assert.ok(Math.hypot(fixed.x - start.x, fixed.y - start.y) > 0.5, 'the box was moved to the pallet');
  assert.ok(Math.hypot(fixed.x - lastBot.x, fixed.y - lastBot.y) < 0.05, 'the box is set down right beneath the bot');
  assert.equal(g.fixBot.fixLeave?.kind, 'box', 'the bot starts leaving the repaired box');
  for (let i = 0; i < 120 * 10 && g.fixBot.fixLeave; i++) {
    update(g, NONE, 1 / 120);
    if (g.fixBot.fixLeave) assert.equal(g.fixBot.unfold, 1, 'the bot stays extended while leaving');
  }
  assert.equal(g.fixBot.fixLeave, null, 'the bot drives clear of the repaired box');
  g.fixBot.idle = 660;
  for (let i = 0; i < 120; i++) update(g, NONE, 1 / 120);
  assert.equal(g.fixBot.mode, 'out', 'the bot stays out after the old idle timeout');
}
{
  const g = newGame(1, 0);
  flatWorld(g); g.stacks = []; g.bot = null; g.inspector = null; g.coneBot = null; g.tapeBot = null;
  Object.assign(g.fl, { x: g.w - 2, y: g.h - 2, speed: 0 });
  const wall = { layers: [1, 1], rots: [0, 0], offs: [{ x: 0, y: 0 }, { x: 0, y: 0 }], pen: [{ crash: 0, sq: 0 }, { crash: 0, sq: 0 }] };
  const boxed = { ...wall, x: g.w / 2, y: g.h / 2, a: 0, layers: [1], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ crash: 0, sq: 0, tip: 2 }] };
  g.stacks.push(boxed);
  for (let i = 0; i < 120 * 60 && (g.fixBot.carry || g.stacks[0].pen[0].tip); i++) update(g, NONE, 1 / 120);
  assert.ok(!g.stacks[0].pen[0].tip, 'a box that kept its pallet is turned upright');
}

// A loose pallet is turned with the bot and lowered at the bot's position, not the nearby planned spot.
{
  const g = solo('fixBot'), b = out(g.fixBot, { x: 8, y: 6, a: 0.4, unfold: 1, state: 'working' });
  const stack = { x: 4, y: 6, layers: [1], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ tip: 1, loose: { x: b.x, y: b.y, a: b.a, lift: 0.4 } }] };
  g.stacks = [stack];
  const spot = { x: b.x + 0.4, y: b.y, a: Math.PI / 2 };
  b.fix = { kind: 'pallet', key: 'pallet:test', sx: stack.x, sy: stack.y, phase: 'carry', age: 0, stuck: 0, spot };
  b.task = { type: 'fix:carry', key: b.fix.key, id: b.fix.key, goal: { x: spot.x, y: spot.y } };
  b.planKey = `carry:${b.fix.key}`;
  const angleDiff = (a, c) => Math.atan2(Math.sin(c - a), Math.cos(c - a));
  g.clock += 0.05; stepFixBot(g, 0.05);
  assert.equal(b.fix.phase, 'align');
  let sawTurning = false, sawLowering = false;
  for (let i = 0; i < 100 && b.fix; i++) {
    const previous = b.a;
    g.clock += 0.05; stepFixBot(g, 0.05);
    const l = stack.pen[0].loose;
    assert.ok(Math.abs(angleDiff(previous, b.a)) <= TURN_RATE * 0.05 + 1e-9, 'turning respects the bot turn rate');
    sawTurning ||= Math.abs(angleDiff(previous, b.a)) > 1e-6;
    assert.ok(Math.hypot(l.x - b.x, l.y - b.y) < 1e-9, 'the pallet stays directly underneath the bot');
    assert.ok(Math.abs(angleDiff(l.a, b.a)) < 1e-9, 'the pallet keeps the bot heading');
    if (l.lift !== undefined && l.lift < 0.4) {
      sawLowering = true;
      assert.ok(Math.abs(angleDiff(b.a, spot.a)) < 1e-9, 'lowering starts after alignment');
    }
  }
  assert.ok(sawTurning && sawLowering && !b.fix, 'the bot aligns and finishes placing the pallet');
  assert.ok(stack.pen[0].loose.set, 'the pallet is set down');
}

// Being close to the planned free spot is not enough if the bot itself is too close to a stack.
{
  const g = solo('fixBot'), b = out(g.fixBot, { x: 8, y: 6, unfold: 1, state: 'working' });
  const stack = { x: 6.6, y: 6, layers: [1], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ tip: 1, loose: { x: b.x, y: b.y, a: 0, lift: 0.4 } }] };
  g.stacks = [stack];
  const spot = { x: 8.5, y: 6, a: 0 };
  b.fix = { kind: 'pallet', key: 'pallet:clearance', sx: stack.x, sy: stack.y, phase: 'carry', age: 0, stuck: 0, spot };
  b.task = { type: 'fix:carry', key: b.fix.key, id: b.fix.key, goal: { x: spot.x, y: spot.y } };
  b.planKey = `carry:${b.fix.key}`;
  g.clock += 0.01; stepFixBot(g, 0.01);
  assert.equal(b.fix.phase, 'carry', 'the bot does not lower from an unsafe position');
  for (let i = 0; i < 100 && b.fix?.phase === 'carry'; i++) {
    g.clock += 0.01; stepFixBot(g, 0.01);
  }
  assert.equal(b.fix?.phase, 'align', 'the bot proceeds once its own position is clear');
  assert.ok(Math.hypot(b.x - stack.x, b.y - stack.y) >= 1.5, 'the pallet has the required stack clearance');
}

// After placing either object the bot stays extended and drives straight until its arch is clear.
for (const kind of ['pallet', 'box']) {
  const g = solo('fixBot'), b = out(g.fixBot, { x: 8, y: 6, a: 0, unfold: 1, state: 'working' });
  const stack = { x: kind === 'pallet' ? 5 : 8, y: 6, a: 0, layers: [1], rots: [0], offs: [{ x: 0, y: 0 }],
    pen: [{ tip: 1, loose: { x: 8, y: 6, a: 0, lift: 0.4 } }] };
  if (kind === 'pallet') g.stacks = [stack];
  else { delete stack.pen[0].loose; b.carry = stack; }
  b.fix = { kind, key: `${kind}:leave`, sx: stack.x, sy: stack.y, phase: 'down', age: 0, t: 0.9,
    dx: b.x, dy: b.y, da: b.a, spot: { x: b.x, y: b.y, a: b.a } };
  g.clock += 0.01; stepFixBot(g, 0.01);
  assert.equal(b.fixLeave?.kind, kind, 'placement begins a departure');
  const origin = { x: b.x, y: b.y, a: b.a };
  b.fixLeave = JSON.parse(JSON.stringify(b.fixLeave));
  for (let i = 0; i < 100 && b.fixLeave; i++) {
    g.clock += 0.01; stepFixBot(g, 0.01);
    assert.equal(b.unfold, 1, 'the arch remains extended throughout departure');
    assert.equal(b.a, origin.a, 'the bot does not turn while departing');
    assert.ok(Math.abs(b.y - origin.y) < 1e-9, 'the departure is straight');
  }
  assert.equal(b.fixLeave, null, 'the departure finishes');
  assert.ok(b.x - origin.x >= FIX_LEAVE_DIST - 1e-9, 'the full arch clears the object');
  assert.equal(b.fix, null, 'the bot has not started its next job while clearing');
}

// A blocked forward exit reverses straight out; a fully blocked exit waits extended.
{
  const g = solo('fixBot'), b = out(g.fixBot, { x: 8, y: 6, a: 0, unfold: 1, state: 'working' });
  const east = { x: 8.7, y: 5, w: 0.2, h: 2 }, west = { x: 7.1, y: 5, w: 0.2, h: 2 };
  const north = { x: 7, y: 5.1, w: 2, h: 0.2 }, south = { x: 7, y: 6.7, w: 2, h: 0.2 };
  g.walls.push(east, west, north, south);
  b.fixLeave = { x: b.x, y: b.y, a: b.a, kind: 'pallet', halfWidth: 0.5 };
  g.clock += 0.05; stepFixBot(g, 0.05);
  assert.equal(b.x, 8, 'the bot waits when neither straight exit is clear');
  assert.equal(b.unfold, 1, 'the blocked bot stays extended');
  g.walls.splice(g.walls.indexOf(west), 1);
  for (let i = 0; i < 100 && b.fixLeave; i++) { g.clock += 0.05; stepFixBot(g, 0.05); }
  assert.equal(b.fixLeave, null);
  assert.ok(b.x <= 8 - FIX_LEAVE_DIST + 1e-9, 'the bot reverses until clear');
  assert.equal(b.a, 0, 'reversing does not turn the bot');
}

// If both ends are blocked, either side can be used after turning over the load.
for (const kind of ['pallet', 'box']) for (const dir of [-1, 1]) for (const halfWidth of [0.5, 1]) {
  const g = solo('fixBot'), b = out(g.fixBot, { x: 8, y: 6, a: 0, unfold: 1, state: 'working' });
  g.stacks = [{ x: kind === 'box' ? 8 : 4, y: kind === 'box' ? 6 : 4, a: 0, layers: [1], rots: [0],
    offs: [{ x: 0, y: 0 }], pen: [{ wide: halfWidth === 1,
      ...(kind === 'pallet' ? { tip: 1, loose: { x: 8, y: 6, a: 0, set: true } } : {}) }] }];
  g.walls.push({ x: 8.7, y: 5, w: 0.2, h: 2 }, { x: 7.1, y: 5, w: 0.2, h: 2 });
  g.walls.push(dir === 1 ? { x: 7, y: 5.1, w: 2, h: 0.2 } : { x: 7, y: 6.7, w: 2, h: 0.2 });
  b.fixLeave = { x: b.x, y: b.y, a: b.a, kind, halfWidth };
  let turned = false;
  for (let i = 0; i < 100 && b.fixLeave; i++) {
    g.clock += 0.05; stepFixBot(g, 0.05);
    turned ||= Math.abs(b.a) > 0.01;
    if (b.fixLeave) assert.equal(b.unfold, 1, 'the bot stays extended while turning and leaving');
  }
  assert.ok(turned && !b.fixLeave, `${kind} departure turns and clears`);
  assert.ok(dir * (b.y - 6) >= halfWidth + 0.42 + 0.05 - 1e-9, 'the bot exits through the open side');
}

// An exit blocked after departure starts is reconsidered rather than waited on.
{
  const g = solo('fixBot'), b = out(g.fixBot, { x: 8, y: 6, a: 0, unfold: 1, state: 'working' });
  b.fixLeave = { x: b.x, y: b.y, a: b.a, kind: 'box', halfWidth: 0.5 };
  g.clock += 0.05; stepFixBot(g, 0.05);
  assert.ok(b.x > 8, 'the bot starts forward');
  g.walls.push({ x: 8.8, y: 5, w: 0.2, h: 2 });
  for (let i = 0; i < 100 && b.fixLeave; i++) { g.clock += 0.05; stepFixBot(g, 0.05); }
  assert.equal(b.fixLeave, null, 'the bot finds another exit');
  assert.ok(b.x <= 8 - FIX_LEAVE_DIST + 1e-9, 'the bot reverses to clear the load');
}

// Departure survives saving, and a forklift threat still takes precedence.
{
  const saved = newGame(1, 0), b = saved.fixBot;
  b.fixLeave = { x: b.x, y: b.y, a: b.a, kind: 'box', halfWidth: 0.5, dir: 1, heading: Math.PI / 2 };
  const restored = deserializeGame(JSON.parse(JSON.stringify(serializeGame(saved))));
  assert.deepEqual(restored.fixBot.fixLeave, b.fixLeave, 'departure state survives saving');

  const g = solo('fixBot'), bot = out(g.fixBot, { x: 8, y: 6, a: 0, unfold: 1, state: 'working' });
  bot.fixLeave = { x: bot.x, y: bot.y, a: bot.a, kind: 'pallet', halfWidth: 0.5 };
  Object.assign(g.fl, { x: 6, y: 6, a: 0, speed: 3 });
  g.clock += 0.05; stepFixBot(g, 0.05);
  assert.equal(bot.state, 'flee', 'a moving forklift interrupts departure');
  if (bot.fixLeave) assert.equal(bot.unfold, 1, 'the bot stays extended while still over the object');
  Object.assign(g.fl, { x: 17, y: 12, speed: 0 });
  for (let i = 0; i < 400 && bot.fixLeave; i++) {
    g.clock += 0.05; stepFixBot(g, 0.05);
    if (bot.fixLeave) assert.equal(bot.unfold, 1, 'the bot remains extended until clear after fleeing');
  }
  assert.equal(bot.fixLeave, null, 'the interrupted departure eventually clears');
}

// A carried box and the bot turn to the pallet before lowering; the pallet never turns.
for (const { start, target, offset } of [
  { start: 0, target: Math.PI / 2, offset: 0 },
  { start: Math.PI - 0.1, target: -Math.PI + 0.2, offset: 2 },
]) {
  const g = solo('fixBot'), b = out(g.fixBot, { x: 8, y: 6, a: start, unfold: 1, state: 'working' });
  const pallet = { x: b.x + offset, y: b.y, a: target, set: true };
  b.carry = { x: b.x, y: b.y, a: start, layers: [1], rots: [start], offs: [{ x: 0, y: 0 }], pen: [{ tip: 1, loose: { ...pallet } }] };
  b.fix = { kind: 'box', key: 'box:test', phase: 'carry', age: 0, stuck: 0, spot: { ...pallet } };
  b.task = { type: 'fix:carry', key: b.fix.key, id: b.fix.key, goal: { x: b.x, y: b.y } };
  b.planKey = `carry:${b.fix.key}`;
  const angleDiff = (a, c) => Math.atan2(Math.sin(c - a), Math.cos(c - a));
  g.clock += 0.05; stepFixBot(g, 0.05);
  assert.equal(b.fix.phase, 'align');
  let sawTurning = false, sawLowering = false;
  for (let i = 0; i < 100 && b.fix; i++) {
    const previous = b.a;
    g.clock += 0.05; stepFixBot(g, 0.05);
    assert.ok(Math.abs(angleDiff(previous, b.a)) <= TURN_RATE * 0.05 + 1e-9, 'turning respects the bot turn rate');
    sawTurning ||= Math.abs(angleDiff(previous, b.a)) > 1e-6;
    if (b.carry) {
      assert.equal(b.carry.pen[0].loose.a, target, 'the pallet keeps its original angle');
      if (b.fix.phase === 'align') {
        assert.equal(b.carryZ, 0.4, 'the box stays raised while aligning');
        assert.ok(Math.abs(angleDiff(b.carry.a, b.a)) < 1e-9, 'the box turns with the bot');
      }
      if (b.carryZ < 0.4) {
        sawLowering = true;
        assert.ok(Math.abs(angleDiff(b.a, target)) < 1e-9, 'lowering starts only after alignment');
      }
    }
  }
  assert.ok(sawTurning && sawLowering && !b.fix, 'the bot aligns and finishes the job');
  assert.ok(Math.abs(angleDiff(g.stacks[0].a, target)) < 1e-9, 'the finished box matches the pallet orientation');
  assert.ok(Math.hypot(g.stacks[0].x - b.x, g.stacks[0].y - b.y) < 0.05, 'the box is placed beneath the bot');
}

// A wide box without a loose pallet rides across the gantry all the way down:
// the bot aligns while the box is raised instead of rotating it back through
// the legs during the lowering.
{
  const g = solo('fixBot'), b = out(g.fixBot, { x: 8, y: 6, unfold: 0, state: 'loiter' });
  g.stacks = [{ x: 10, y: 6, a: 0, layers: [1], rots: [0], offs: [{ x: 0, y: 0 }],
    pen: [{ wide: true, tip: 1, crash: 0, sq: 0 }] }];
  let maxSide = 0, phases = [];
  for (let i = 0; i < 120 * 60 && (i < 120 || b.fix || b.carry); i++) {
    update(g, {}, 1 / 120);
    if (b.carry && b.fix) {
      if (!phases.includes(b.fix.phase)) phases.push(b.fix.phase);
      // Sideways extent only matters once the box centre is within the legs'
      // span; during the lift it first turns across, then is pulled in.
      const dx = b.carry.x - b.x, dy = b.carry.y - b.y;
      if (Math.abs(dx * Math.cos(b.a) + dy * Math.sin(b.a)) < 0.42) {
        const rel = b.carry.a - b.a;
        maxSide = Math.max(maxSide, 0.5 * Math.abs(Math.sin(rel)) + Math.abs(Math.cos(rel)));
      }
    }
  }
  assert.deepEqual(phases, ['up', 'carry', 'align', 'down'], 'the wide box aligns before lowering');
  assert.ok(maxSide <= 0.51, `the wide box stays between the legs (sideways extent ${maxSide})`);
  assert.equal(g.stacks.length, 1, 'the wide box is placed back down');
  assert.ok(!g.stacks[0].pen[0].tip, 'the wide box is repaired');
}

// Overlapping circles have one exposed outer boundary; interior holes do not create extra laps.
{
  const radius = 1.7;
  for (const circles of [
    [{ x: 0, y: 0, r: radius }, { x: 0, y: 0, r: radius }],
    [{ x: 0, y: 0, r: radius }, { x: 2, y: 0, r: radius }],
    [{ x: 0, y: 0, r: radius }, { x: 3, y: 0, r: radius }, { x: 1.5, y: 2.6, r: radius }],
  ]) {
    const contours = crashSiteContours({ circles });
    assert.equal(contours.length, 1, 'overlapping circles produce one outer contour');
    assert.ok(contours[0].every((p) => circles.every((c) => Math.hypot(p.x - c.x, p.y - c.y) >= c.r - 1e-7)), 'no contour point lies inside another circle');
  }
}

// Nearby crash debris shares a stable perimeter until the entire site is repaired.
{
  const g = solo('coneBot', 'fixBot');
  const stack = (x, y, pen) => ({ x, y, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], a: 0, pen: [pen] });
  const first = stack(7, 7, { tip: 1, sourceTruck: 0, loose: { x: 9, y: 7, a: 0 } });
  const second = stack(10.5, 7, { tip: 1 });
  const distant = stack(16, 11, { tip: 1 });
  g.stacks = [first, second, distant];
  const initial = coneTargets(g, []);
  const keys = [...new Set(initial.map((t) => t.id.slice(0, t.id.lastIndexOf(':'))))];
  assert.equal(keys.length, 2, 'nearby debris shares a site, but a distant crash is separate');
  const near = initial.filter((t) => t.id.startsWith(`${keys[0]}:`));
  assert.ok(near.length > 4 && near.every((t) => t.sourceTruck === 0), 'the larger perimeter has intermediate markers and source attribution');
  const circles = g.coneBot.crashSites.find((s) => `crash:${s.id}` === keys[0]).circles;
  assert.equal(circles.length, 3, 'both boxes and the lost pallet contribute circles');
  assert.ok(near.every((t) => circles.every((c) => Math.hypot(t.x - c.x, t.y - c.y) >= c.r - 0.002)), 'markers stay outside every clearance circle');
  assert.ok(near.some((t) => t.x > 7.5 && t.x < 8.5 && t.y < 6 && t.y > 5.3), 'the outline follows the rounded join between boxes');
  for (let i = 0; i < near.length; i++) {
    const a = near[i], b = near[(i + 1) % near.length];
    assert.ok(Math.hypot(a.x - b.x, a.y - b.y) <= 1.001, 'adjacent markers are at most one tile apart');
  }
  const signedArea = near.reduce((sum, a, i) => {
    const b = near[(i + 1) % near.length];
    return sum + a.x * b.y - b.x * a.y;
  }, 0);
  assert.ok(signedArea > 0, 'targets proceed clockwise in the overhead view');
  assert.deepEqual(coneTargets(g, [], undefined, [], near[0].id), [near[0]], 'single-target validation finds the same marker');

  delete second.pen[0].tip;
  assert.deepEqual(coneTargets(g, []).filter((t) => t.id.startsWith(`${keys[0]}:`)), near, 'repairing one box does not shrink the active site');
  g.fixBot.fix = { kind: 'pallet', sx: 7, sy: 7, ox: 9, oy: 7, oa: 0 };
  Object.assign(first.pen[0].loose, { x: 8, y: 9, lift: 0.4 });
  assert.deepEqual(coneTargets(g, []).filter((t) => t.id.startsWith(`${keys[0]}:`)), near, 'the lifted pallet does not drag the perimeter along');
  Object.assign(first.pen[0].loose, { x: 9, y: 7 }); delete first.pen[0].loose.lift;
  g.stacks.splice(g.stacks.indexOf(first), 1);
  g.fixBot.carry = first;
  g.fixBot.fix = { kind: 'box', sx: 7, sy: 7, oa: 0 };
  first.x = 8; first.y = 9;
  assert.deepEqual(coneTargets(g, []).filter((t) => t.id.startsWith(`${keys[0]}:`)), near, 'the site stays in place while the fix bot carries the box');
  g.fixBot.carry = null; g.fixBot.fix = null;
  assert.ok(coneTargets(g, []).some((t) => t.id.startsWith(`${keys[0]}:`)), 'a repaired but untouched box keeps its site');
  delete second.crashGroup; delete second.crashItem;
  assert.ok(coneTargets(g, []).every((t) => !t.id.startsWith(`${keys[0]}:`)), 'the cleared site disappears independently');
  g.stacks.splice(g.stacks.indexOf(distant), 1);
  assert.equal(coneTargets(g, []).length, 0, 'no crash targets remain after all repairs');
}

// Fallen boxes participate in the same crash site and remain until handled by a truck.
{
  const g = solo('coneBot'), y = 3;
  g.stacks = [{ x: 10, y, layers: [0, 1, 2, 3], rots: [0, 0, 0, 0], a: 0,
    pen: Array.from({ length: 4 }, () => ({ crash: 0, sq: 0 })),
    offs: [{ x: 0, y: 0 }, { x: 0.45, y: 0 }, { x: 0.45, y: 0 }, { x: 0.45, y: 0 }] }];
  Object.assign(g.fl, { x: 8, y, a: 0, speed: 0 });
  for (let i = 0; i < 600 && !g.stacks.some((s) => s.fall); i++) { g.fl.speed = 2; update(g, { up: true }, 1 / 120); }
  const fallen = g.stacks.filter((s) => s.fall);
  Object.assign(g.fl, { x: 1, y: 10, speed: 0 });
  settleFalling(g);
  const upright = fallen[0];
  assert.ok(fallen.length >= 2 && fallen.some((s) => s.pen[0].tip || s.pen[0].loose), 'the collision scatters damaged boxes');
  assert.ok(fallen.every((s) => s.crashGroup === upright.crashGroup), 'the whole fall shares an incident');
  Object.assign(g.fl, { x: 1, y: 10, speed: 0 });
  run(g, NONE, 0.7);
  coneTargets(g, []);
  const site = g.coneBot.crashSites.find((s) => s.groups.includes(upright.crashGroup));
  assert.ok(site?.circles.some((c) => Math.hypot(c.x - upright.x, c.y - upright.y) < 0.1), 'the fallen box contributes to the site');
  for (const s of fallen) { delete s.pen[0].tip; delete s.pen[0].loose; }
  assert.ok(coneTargets(g, []).some((t) => t.id.startsWith('crash:')), 'repaired and upright boxes retain their site');
  g.stacks = g.stacks.filter((s) => !fallen.includes(s));
  assert.equal(coneTargets(g, []).filter((t) => t.id.startsWith('crash:')).length, 0, 'the site disappears after the boxes leave');
}

// A fall still creates a crash site whatever pose physics leaves the boxes in.
{
  const g = solo('coneBot'), y = 4.12;
  g.stacks = [{ x: 10, y, layers: [0, 1, 2, 3], rots: [0, 0, 0, 0], a: 0,
    pen: Array.from({ length: 4 }, () => ({ crash: 0, sq: 0 })),
    offs: [{ x: 0, y: 0 }, { x: 0.45, y: 0 }, { x: 0.45, y: 0 }, { x: 0.45, y: 0 }] }];
  Object.assign(g.fl, { x: 8, y, a: 0, speed: 0 });
  for (let i = 0; i < 600 && !g.stacks.some((s) => s.fall); i++) { g.fl.speed = 2; update(g, { up: true }, 1 / 120); }
  const fallen = g.stacks.filter((s) => s.fall);
  Object.assign(g.fl, { x: 1, y: 10, speed: 0 });
  settleFalling(g);
  assert.ok(fallen.length >= 2, 'boxes fell as rigid bodies');
  Object.assign(g.fl, { x: 1, y: 10, speed: 0 });
  run(g, NONE, 0.7);
  assert.ok(coneTargets(g, []).some((t) => t.id.startsWith('crash:')), 'the upright boxes still get a perimeter');
  assert.equal(g.coneBot.crashSites[0].members.length, fallen.length, 'all fallen boxes belong to the site');
}

// The cone bot places and retrieves the shared perimeter.
{
  const g = solo('coneBot', 'fixBot'), b = out(g.coneBot, { x: 5, y: 7 });
  const fix = g.fixBot; g.fixBot = null;
  g.zones = []; g.oil = [];
  g.stacks = [7, 9].map((x) => ({ x, y: 7, a: 0, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ tip: 1 }] }));
  const targets = coneTargets(g, []);
  const step = () => { g.clock += 0.05; stepConeBot(g, 0.05, []); };
  let interrupted = false;
  for (let i = 0; i < 18000 && g.cones.length < targets.length; i++) {
    step();
    if (!interrupted && g.cones.length >= 3) { b.workKey = null; interrupted = true; }
  }
  assert.equal(g.cones.length, targets.length, 'the bot places the full crash-site perimeter');
  const order = g.cones.map((cone) => targets.findIndex((t) => t.id === cone.goalId));
  for (let i = 1; i < order.length; i++) {
    assert.equal(order[i], (order[i - 1] + 1) % targets.length, 'each placement follows the previous one clockwise');
  }
  g.fixBot = out(fix, { x: 6, y: 9, state: 'working' });
  let carried = false, partial = false;
  for (let i = 0; i < 6000 && (g.stacks.some((s) => s.pen[0].tip) || fix.carry); i++) {
    g.clock += 0.05; stepFixBot(g, 0.05);
    carried ||= !!fix.carry;
    if (g.stacks.some((s) => !s.pen[0].tip) && (g.stacks.some((s) => s.pen[0].tip) || fix.carry)) {
      partial = true;
      assert.deepEqual(coneTargets(g, []), targets, 'the perimeter stays fixed while the remaining box is repaired');
    }
    stepConeBot(g, 0.05, []);
  }
  assert.ok(carried && partial && !g.stacks.some((s) => s.pen[0].tip) && !fix.carry, 'the fix bot repairs both boxes');
  assert.ok(fix.fixLeave && coneTargets(g, []).length, 'the perimeter remains while the fix bot leaves the repaired stack');
  assert.equal(g.cones.length, targets.length, 'the placed cones stay up while the fix bot leaves');
  for (let i = 0; i < 1200 && fix.state !== 'loiter'; i++) { g.clock += 0.05; stepFixBot(g, 0.05); }
  assert.equal(fix.state, 'loiter', 'the fix bot becomes idle');
  assert.ok(coneTargets(g, []).length, 'the repaired boxes remain marked after the fix bot is idle');
  g.fixBot = null;
  const bumped = g.stacks[0], untouched = g.stacks[1], site = g.coneBot.crashSites[0];
  const before = site.circles.length;
  Object.assign(g.fl, { x: bumped.x - 2, y: bumped.y, a: 0, speed: 1 });
  for (let i = 0; i < 600 && bumped.crashItem; i++) update(g, { up: true }, 1 / 120);
  assert.ok(!bumped.crashItem && untouched.crashItem, 'a moving forklift bump releases only the touched box');
  const smaller = coneTargets(g, []);
  assert.ok(g.coneBot.crashSites[0].circles.length < before, 'the site shrinks after the bump');
  Object.assign(g.fl, { x: 17, y: 12, speed: 0 });
  const settled = () => smaller.every((target) => Math.hypot(target.x - bumped.x, target.y - bumped.y) < 1
    || g.cones.some((c) => !c.retire && !c.tipped && !c.squished && Math.hypot(c.x - target.x, c.y - target.y) <= 0.25))
    && g.cones.every((c) => smaller.some((target) => Math.hypot(c.x - target.x, c.y - target.y) <= 0.25));
  for (let i = 0; i < 18000 && !settled(); i++) step();
  assert.ok(settled(), 'the bot rearranges reachable cones and holds targets blocked by the bumped stack');
  Object.assign(g.fl, { x: untouched.x - FL.carryX, y: untouched.y, a: 0, speed: 0 });
  g.H = 0;
  forkUp(g);
  assert.ok(g.carried, 'the remaining repaired box can be picked up');
  assert.equal(coneTargets(g, []).length, 0, 'the final pickup clears the site');
  Object.assign(g.fl, { x: 17, y: 12, speed: 0 });
  for (let i = 0; i < 18000 && g.cones.length; i++) step();
  assert.equal(g.cones.length, 0, 'the bot collects the perimeter once the boxes are handled');
  assert.ok(b.crashSites.length === 0, 'the site state is cleared');
}

// Crash-site outlines persist through saves and party snapshots.
{
  const g = newGame(1, 0);
  g.stacks[0].pen[0].tip = 1;
  coneTargets(g, []);
  delete g.stacks[0].pen[0].tip;
  const targets = coneTargets(g, []);
  const marker = targets.find((t) => t.id.startsWith('crash:'));
  g.coneBot.crashLap = { key: marker.id.slice(0, marker.id.lastIndexOf(':')), id: marker.id };
  const restored = deserializeGame(JSON.parse(JSON.stringify(serializeGame(g))));
  assert.deepEqual(coneTargets(restored, []), targets, 'saved site targets remain stable');
  assert.deepEqual(restored.coneBot.crashLap, g.coneBot.crashLap, 'the saved lap resumes at the last marker');
  const guest = newGame(1, 0);
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(g))));
  assert.deepEqual(coneTargets(guest, []), targets, 'the party snapshot preserves the site');
  assert.deepEqual(guest.coneBot.crashLap, g.coneBot.crashLap, 'the party snapshot preserves lap progress');
}

// Bumping a still-toppled box marks it handled, but leaves its warning until fixed.
for (const hard of [false, true]) {
  const g = newGame(1, 0, hard);
  flatWorld(g); g.zones = []; g.areas = []; g.oil = [];
  g.bot = null; g.inspector = null; g.tapeBot = null; g.fixBot = null; g.sorterBot = null;
  const box = { x: 8, y: 7, a: 0, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ crash: 0, sq: 0, tip: 1 }] };
  g.stacks = [box];
  coneTargets(g, []);
  Object.assign(g.fl, { x: 6, y: 7, a: 0, speed: 1 });
  for (let i = 0; i < 600 && !box.crashHandled; i++) update(g, { up: true }, 1 / 120);
  assert.ok(box.crashHandled, `${hard ? 'hard' : 'easy'} mode records a bump`);
  assert.ok(coneTargets(g, []).some((t) => t.id.startsWith('crash:')), 'the still-toppled box remains marked');
  delete box.pen[0].tip; delete box.pen[0].loose;
  assert.equal(coneTargets(g, []).filter((t) => t.id.startsWith('crash:')).length, 0, 'the handled box leaves the site after repair');
}

// A floor-level barrel gets cones only after player contact, and its markers follow it.
{
  for (const hard of [false, true]) {
    const g = newGame(1, 0, hard);
    flatWorld(g); g.areas = []; g.oil = []; g.bot = null; g.inspector = null; g.tapeBot = null; g.fixBot = null;
    const base = { crash: 0, sq: 0, barrelPart: 'base', barrelId: 'contact-test' };
    const barrel = { x: 10, y: 5, layers: [6, 6], rots: [0, 0], a: 0,
      pen: [base, { crash: 0, sq: 0, barrelPart: 'top', barrelId: 'contact-test' }] };
    g.stacks = [barrel];
    Object.assign(g.fl, { x: 6, y: 5, a: 0, speed: 0 });
    run(g, NONE, 0.1);
    assert.equal(coneTargets(g, []).length, 0, 'an untouched barrel has no targets');
    driveUntil(g, 10.8, 8.5);
    g.oil = [];
    assert.equal(base.playerTouched, true, 'driving into the barrel records player contact');
    assert.equal(coneTargets(g, []).filter((t) => t.id.startsWith('barrel:')).length, 4);
    barrel.touched = false;
    assert.equal(coneTargets(g, []).length, 4, 'inspection state does not erase the contact');
    const higher = { ...barrel, layers: [0, ...barrel.layers], pen: [{ crash: 0, sq: 0 }, ...barrel.pen], rots: [0, ...barrel.rots] };
    g.stacks = [higher];
    assert.equal(coneTargets(g, []).length, 0, 'a barrel on top of another box is not a floor-level job');
    g.stacks = [barrel];
    const before = coneTargets(g, []).map((t) => t.id);
    barrel.x += 1;
    assert.ok(coneTargets(g, []).every((t) => !before.includes(t.id)), 'moving the barrel retires its old markers');
    const z = { x: barrel.x, y: barrel.y, color: 6, count: 1 };
    g.zones = [z];
    assert.equal(coneTargets(g, [z], undefined, []).length, 0, 'completed drop points still wait for their inspection');
    g.zones = [];
    base.tip = 1;
    assert.ok(coneTargets(g, []).every((t) => t.id.startsWith('crash:')), 'the crash-site job takes over');
    delete base.tip;
    g.stacks = [];
    assert.equal(coneTargets(g, []).length, 0, 'no targets remain while the barrel is lifted');
  }
}

// Lifting and lowering a barrel records contact even without a collision.
{
  const g = newGame(1, 0);
  flatWorld(g); g.areas = []; g.oil = [];
  const base = { crash: 0, sq: 0, barrelPart: 'base', barrelId: 'lift-test' };
  g.stacks = [{ x: 10, y: 5, layers: [6, 6], rots: [0, 0], a: 0,
    pen: [base, { crash: 0, sq: 0, barrelPart: 'top', barrelId: 'lift-test' }] }];
  Object.assign(g.fl, { x: 6, y: 5, a: 0, speed: 0 });
  driveUntil(g, 10, 8);
  assert.equal(base.playerTouched, undefined, 'approaching without contact does not mark the barrel');
  forkUp(g);
  assert.equal(base.playerTouched, true, 'lifting marks the barrel itself');
  assert.equal(coneTargets(g, []).length, 0, 'a carried barrel is not coned');
  forkDown(g);
  assert.equal(coneTargets(g, []).filter((t) => t.id.startsWith('barrel:')).length, 4, 'putting it on the floor creates targets');
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  Object.assign(g.coneBot, { x: 7, y: 8, a: 0, show: 1, mode: 'out', path: [], repath: 0 });
  for (let i = 0; i < 2400 && !g.cones.some((c) => c.goalId.startsWith('barrel:')); i++) {
    g.clock += 0.05; stepConeBot(g, 0.05, []);
  }
  assert.ok(g.cones.some((c) => c.goalId.startsWith('barrel:')), 'the bot physically places a barrel cone');
  g.stacks = [];
  for (let i = 0; i < 2400 && g.cones.length; i++) {
    g.clock += 0.05; stepConeBot(g, 0.05, []);
  }
  assert.equal(g.cones.length, 0, 'the bot collects obsolete barrel cones');
}

// Spawning and despawning: the bot stops 0.25 s, the object appears under it and the bot drives on;
// removal backs onto the object, removes it and waits 0.25 s.
{
  const g = newGame(1, 0), b = g.coneBot;
  flatWorld(g); g.stacks = []; g.zones = []; g.areas = [];
  g.bot = null; g.inspector = null; g.tapeBot = null;
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  g.oil = [{ id: 'spawnspill', x: 8, y: 8, r: 0.3, drops: 1 }];
  Object.assign(b, { x: 6, y: 8, a: 0, mode: 'out', show: 1, path: [], repath: 0 });
  let spawnedAt = null, waited = 0, left = 0, ghostCleared = false, cone = null, sawSpawnLeave = false;
  for (let i = 0; i < 120 * 60 && !ghostCleared; i++) {
    g.clock += 1 / 120; update(g, NONE, 1 / 120);
    if (!b.seq || b.seq.kind !== 'spawn') continue;
    if (['wait', 'free', 'leave'].includes(b.seq.phase)) assert.ok(coneDoorsOpen(b), `doors open during spawn ${b.seq.phase}`);
    if (!cone && g.cones.length) {
      cone = g.cones[0]; spawnedAt = { x: b.x, y: b.y };
      assert.ok(Math.hypot(cone.x - b.x, cone.y - b.y) < 1e-6, 'the cone spawns directly under the bot');
      assert.ok(b.ghost && Math.hypot(b.ghost.x - cone.x, b.ghost.y - cone.y) < 0.03, 'the saved sequence records the new cone position');
      assert.ok(b.say?.reason === 'spawn', 'the bot says something when spawning');
    }
    if (!cone) { waited += b.seq.phase === 'wait' ? 1 / 120 : 0; }
    else if (b.seq.phase === 'leave') { left = Math.hypot(b.x - spawnedAt.x, b.y - spawnedAt.y); sawSpawnLeave = true; }
    ghostCleared = !!cone && !b.ghost;
  }
  assert.ok(cone && waited >= 0.24, 'the bot stands still for 0.25 s before spawning');
  assert.ok(sawSpawnLeave, 'doors stay open while the cone emerges');
  assert.ok(left >= 0.26 * 0.9, 'the bot drives on at least the cone size');
  g.oil = [];
  let removedAt = -1, freeAt = -1, t = 0, sawReverse = false, sawRest = false;
  for (let i = 0; i < 120 * 90 && freeAt < 0; i++) {
    g.clock += 1 / 120; t += 1 / 120; update(g, NONE, 1 / 120);
    if (b.seq?.kind === 'despawn' && b.seq.phase === 'reverse') { sawReverse = true; assert.ok(coneDoorsOpen(b), 'doors open while reversing onto a cone'); }
    if (b.seq?.kind === 'despawn' && b.seq.phase === 'rest') { sawRest = true; assert.ok(coneDoorsOpen(b), 'doors stay open after collecting a cone'); }
    if (removedAt < 0 && !g.cones.length) {
      removedAt = t;
      assert.ok(b.seq?.kind === 'despawn' && !b.ghost, 'the cone is removed and the bot waits');
    }
    if (removedAt >= 0 && !b.seq) freeAt = t;
  }
  assert.ok(removedAt > 0 && freeAt - removedAt >= 0.24 && freeAt - removedAt < 0.4, 'the bot waits 0.25 s after despawning before moving on');
  assert.ok(sawReverse && sawRest, 'the retrieval passed through reverse and rest');
  assert.equal(coneDoorsOpen(b), false, 'doors close when retrieval finishes');
}

// A constrained spawn heading stays fixed while the tape bot turns, so it can finish aiming instead of chasing a rotating target.
{
  const g = newGame(3, 0, true), b = g.tapeBot, dt = 1 / 120;
  g.bot = null; g.inspector = null; g.coneBot = null; g.fixBot = null;
  g.stacks = [
    { x: 1.9422523832968517, y: 11.859860839874617, layers: [0, 0], rots: [-1.635, -1.508], offs: [{ x: 0, y: 0 }, { x: -0.0229, y: -0.102 }], pen: [{}, {}] },
    { x: 3.569696916505103, y: 11.885816945354053, layers: [0, 0], rots: [-1.635, -1.508], offs: [{ x: 0, y: 0 }, { x: 0, y: 0 }], pen: [{}, {}] },
  ];
  Object.assign(g.fl, { x: 13.038, y: 10.087, speed: 0 });
  Object.assign(b, { x: 0.875, y: 12.625, a: -5.414453810448859, mode: 'out', show: 1, state: 'working', path: [], repath: 0,
    tapeJob: { key: 'corner', phase: 'draw' } });
  startSpawn(b, { commit: 'post', data: {}, size: 0.16, speed: 1, at: { x: 0.874, y: 12.92 } });
  for (let i = 0; i < 8 * 120 && b.seq?.phase === 'aim'; i++) {
    g.clock += dt;
    stepSeq(g, b, dt);
  }
  assert.notEqual(b.seq?.phase, 'aim', 'the bot reaches its spawn heading instead of oscillating at the map edge');
}


// Bot activity levels are gone: a scared idle bot flees normally and
// stays out, even if legacy minimal/low/calm fields ride along.
{
  const g = solo('coneBot'), b = out(g.coneBot, { x: 8, y: 6, state: 'loiter' });
  g.botLevel = 'low'; g.calmBots = true;
  Object.assign(g.fl, { x: 5.35, y: 6, a: 0, speed: 4 });
  stepHead(g, b, 1 / 60, false);
  assert.equal(b.state, 'flee', 'the scared idle bot flees');
  assert.equal(b.calmHome, undefined, 'no flee-home trip is started');
  assert.notEqual(b.planKey, 'home');
  assert.equal(b.show, 1, 'the bot stays out instead of retiring through the hatch');
}

// The stackSig cache must notice every change the fingerprint covers,
// including a y-only offset nudge and rots/offs growing.
{
  const s = { x: 5, y: 5, layers: [1, 2], rots: [0, 0], offs: [{ x: 0.1, y: 0.2 }, { x: 0, y: 0 }] };
  const before = stackSig(s);
  assert.equal(stackSig(s), before, 'unchanged stack keeps its signature');
  s.offs[0].y = 0.35;
  assert.notEqual(stackSig(s), before, 'a y-only offset nudge changes the signature');
  const grown = { x: 5, y: 5, layers: [1, 2], rots: [0], offs: [{ x: 0, y: 0 }] };
  const short = stackSig(grown);
  grown.rots.push(0.5); grown.offs.push({ x: 0.1, y: 0.2 });
  assert.notEqual(stackSig(grown), short, 'added rots/offs change the signature');
}

// Per-bot slowdown timing covers the whole 60 Hz tick: hard mode splits it
// into two 120 Hz substeps, and the first half must not be overwritten by
// the second. Fake clock: every bot takes 100 ms in the first substep and
// 0 ms in the second, so each total must read 100, not 0.
{
  const g = newGame(1, 0, true);
  const realNow = performance.now.bind(performance);
  let calls = 0, t = 0;
  performance.now = () => { calls++; if (calls <= 12) t += 100; return t; };
  try { update(g, NONE, 1 / 60); } finally { performance.now = realNow; }
  for (const name of ['cleaner', 'inspector', 'coneBot', 'tapeBot', 'fixBot', 'sorterBot'])
    assert.equal(g.botTickMs[name], 100, `${name} timing accumulates over both substeps`);
}

// Cleaner skid goal against a stack (level 127): every score-0 cell of the
// ranked goal disc is blocked, so the search explored the whole map
// (16894 nodes) although arrival accepts goal.r + 0.5. acceptScore stops
// at the at-job radius instead.
{
  const nx = 176, ny = 124, blocked = new Uint8Array(nx * ny);
  const goal = { x: 31.06, y: 11.52 }, bot = { x: 29.58, y: 11.88 };
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++)
    if (Math.hypot((i + 0.5) * 0.25 - goal.x, (j + 0.5) * 0.25 - goal.y) < 0.4) blocked[j * nx + i] = 1;
  const grid = { nx, ny, blocked, doors: [], doorDirections: new Map(), radius: 0.35 };
  const score = (x, y) => Math.max(0, Math.hypot(x - goal.x, y - goal.y) - 0.35) * 10;
  const stats = {};
  const path = plan(grid, bot, 80, score, { ...goal, radius: 0.85, ranked: true, maxNodes: 6000 },
    null, { scoreBound: () => 0, acceptScore: 1.2, stats });
  assert.ok(stats.visited < 200, `acceptScore stops early, visited ${stats.visited}`);
  assert.ok(path.length && Math.hypot(path.at(-1).x - goal.x, path.at(-1).y - goal.y) <= 0.47 + 0.25,
    'path ends within the at-job radius');
  const whole = {};
  plan(grid, bot, 80, score, { ...goal, radius: 0.35, ranked: true }, null, { scoreBound: () => 0, stats: whole });
  assert.ok(whole.visited > 10000, `without acceptScore the blocked disc explores the map, visited ${whole.visited}`);
}

// Bucketed routeDistances (branch-and-bound path) returns the same
// distances as one routeDistance per point for every point it finds.
{
  const g = newGame(22);
  flatWorld(g); g.stacks = [];
  const bot = { x: 5, y: 5, show: 1 };
  const grid = buildGrid(g, 0.45, false, bot);
  const points = Array.from({ length: 60 }, (_, i) => ({ x: 3 + (i % 10) * 4, y: 3 + Math.floor(i / 10) * 5 }));
  let bestD = Infinity;
  const distances = routeDistances(grid, bot, points, 1.5, 80, null, (index, cost) => {
    bestD = Math.min(bestD, cost);
    return bestD;
  });
  assert.ok(distances.some(Number.isFinite), 'bucket walk finds the nearest point');
  distances.forEach((d, index) => {
    if (Number.isFinite(d)) assert.equal(d, routeDistance(grid, bot, points[index], 1.5, 80),
      'bucket distance matches the disc search');
  });
}

// A skid mark against a stack is still picked and cleaned, no route failures.
{
  const g = newGame(22);
  flatWorld(g);
  g.inspector = g.coneBot = g.tapeBot = g.fixBot = g.sorterBot = null;
  g.stacks = [{ x: 20, y: 15, layers: [1], rots: [0], pen: [{ crash: 0, sq: 0 }] }];
  g.oil = [];
  g.skidMarks = [{ id: 'against-stack', x: 20.9, y: 15, a: 0, left: 1 }];
  Object.assign(g.fl, { x: 41, y: 29, speed: 0 });
  Object.assign(g.bot, { x: 15, y: 15, show: 1, mode: 'out', state: 'loiter', path: [], task: null });
  for (let i = 0; i < 120 * 60 && g.skidMarks.length; i++) update(g, NONE, 1 / 120);
  assert.equal(g.skidMarks.length, 0, 'cleaner scrubs the mark against the stack');
  assert.equal(g.bot.routeFailures || 0, 0, 'no route failures reaching it');
}


// Horn greeting: bots in the truck's room answer, pause/evacuate by state,
// and work +50% for a minute (non-stackable, cooldown after it ends).
{
  for (const kind of ['cleaner', 'inspector', 'cone', 'tape', 'sorter', 'fix']) {
    assert.ok(Object.entries(BOTSPEAK).filter(([n]) => n === `greet-${kind}` || n.startsWith(`greet-${kind}-`)).flatMap(([,l]) => l).length >= 5, `several greeting lines for ${kind}`);
  }
  assert.ok(BOTSPEAK['greet-first'].length >= 5 && BOTSPEAK['greet-irritated'].length >= 5,
    'first-greeting and irritated pools');
  const g = newGame(4, 0);
  Object.assign(g.fl, { x: 4, y: 6, a: 0, speed: 0 });
  const place = (b, x, y, state) => Object.assign(b,
    { x, y, a: 0, show: 1, mode: 'out', state, path: [], passing: null });
  place(g.bot, 2, 2, 'working');
  place(g.inspector, 2, 4, 'working');
  place(g.coneBot, 2, 8, 'loiter');
  place(g.tapeBot, 6, 2, 'working'); g.tapeBot.tapeJob = { phase: 'draw' };
  place(g.fixBot, 6, 10, 'going-to-work');
  place(g.sorterBot, 12, 6, 'working'); // other room
  assert.equal(hornGreeting(g, g.trucks[0]), 5, 'five bots in the room greeted');
  for (const b of [g.bot, g.inspector, g.coneBot, g.tapeBot, g.fixBot]) {
    assert.equal(b.boostUntil, g.clock + BOOST_SECS, 'boost lasts 60 s');
    assert.equal(b.boostCooldownUntil, b.boostUntil + BOOST_COOLDOWN_SECS, 'cooldown after boost ends');
    assert.equal(boostFactor(g, b), 1.5);
    assert.ok(b.say?.reason === 'greet-first', 'first greeting line');
    assert.equal(b.say.bubble, true, 'greeting bubble always shown');
    const beacon = beaconState(b, undefined, g.clock);
    assert.equal(beacon.mode, 'greet', 'double-blink beacon');
    assert.equal(beacon.color, BEACON_COLORS.greet, 'greeting blink is purple, not work amber');
    const pauseSecs = b.greetPauseUntil - g.clock;
    assert.ok(pauseSecs >= 1 && pauseSecs <= 3, `every greeted bot pauses 1-3 s, got ${pauseSecs}`);
    assert.equal(b.greetBlinkUntil, b.greetPauseUntil, 'purple blink lasts the whole pause');
  }
  assert.equal(g.sorterBot.boostUntil, undefined, 'other room not greeted');
  assert.ok(g.inspector.greetPauseUntil > g.clock, 'inspector mid-scan pauses too');
  assert.ok(g.tapeBot.greetPauseUntil > g.clock, 'tape mid-draw pauses too');
  assert.ok(g.fixBot.greetPauseUntil > g.clock, 'going-to-work pauses too');
  assert.ok(g.coneBot.greetPauseUntil > g.clock, 'loitering bot pauses before evacuating');
  assert.equal(g.coneBot.loiterAfterFleeFrom, 1, 'idle bot leaves the room after its pause');
  // Purple greet blink outranks blue right-of-way, red flee still wins.
  assert.equal(beaconState({ state: 'right-of-way', greetAt: 0, greetBlinkUntil: 2 }, undefined, 0).color,
    BEACON_COLORS.greet, 'greet blink over right-of-way');
  assert.equal(beaconState({ state: 'flee', greetAt: 0, greetBlinkUntil: 2 }, undefined, 0).color,
    BEACON_COLORS.flee, 'flee blink over greet');
  for (const state of ['working', 'going-to-work', 'right-of-way', 'loiter']) {
    const b = { x: 2, y: 2, a: 0, show: 1, state, greetPauseUntil: g.clock + 2, greetFace: 0 };
    assert.equal(stepGreetPause(g, b, 1 / 60), true, `greeting pause holds in ${state}`);
    assert.equal(b.state, state, 'pause leaves the state untouched');
  }
  assert.equal(stepGreetPause(g, { x: 2, y: 2, a: 0, show: 1, state: 'flee', greetPauseUntil: g.clock + 2 }, 1 / 60),
    false, 'fleeing bot never pauses');
  assert.deepEqual([g.shift.greetings, g.shift.firstGreetings, g.shift.boostsGiven,
    g.shift.botsBoosted, g.shift.idleEvacuated], [5, 5, 1, 5, 1], 'greeting stats');
  // Honk during boost: irritated, no refresh, no new greeting counted.
  const until = g.bot.boostUntil, pauseUntil = g.bot.greetPauseUntil;
  g.bot.canSpeakAt = 0;
  assert.equal(hornGreeting(g, g.trucks[0]), 0);
  assert.equal(g.bot.boostUntil, until, 'boost does not refresh or stack');
  assert.equal(g.bot.greetPauseUntil, pauseUntil, 'irritated honk does not re-pause');
  assert.equal(g.bot.say.reason, 'greet-irritated');
  assert.equal(g.bot.say.bubble, true, 'irritated bubble always shown');
  assert.equal(g.shift.greetings, 5);
  // After boost + cooldown the bot can be greeted again, kind line this time.
  g.clock = g.bot.boostCooldownUntil + 0.1;
  g.bot.canSpeakAt = 0;
  assert.ok(hornGreeting(g, g.trucks[0]) >= 1, 'greeted again after cooldown');
  assert.equal(g.bot.say.reason, 'greet-cleaner');
  assert.equal(g.shift.botsBoosted, 5, 'botsBoosted counts distinct bots');
  // Legacy saved level fields change nothing: the idle bot is greeted,
  // boosted and still evacuates the room as at Normal.
  const legacy = newGame(4, 0);
  legacy.calmBots = true; legacy.botLevel = 'calm';
  Object.assign(legacy.fl, { x: 4, y: 6, a: 0, speed: 0 });
  place(legacy.coneBot, 2, 8, 'loiter');
  for (const k of ['bot', 'inspector', 'tapeBot', 'fixBot', 'sorterBot']) legacy[k].show = 0;
  hornGreeting(legacy, legacy.trucks[0]);
  assert.ok(legacy.coneBot.boostUntil > legacy.clock, 'idle bot boosted');
  assert.ok(legacy.coneBot.greetPauseUntil > legacy.clock, 'idle bot pauses for the greeting');
  assert.notEqual(legacy.coneBot.loiterAfterFleeFrom, undefined, 'idle bot evacuates despite legacy calm fields');
  assert.equal(legacy.shift.idleEvacuated, 1);
}

// Horn greeting range is a union: same room at any distance, plus within
// 6 tiles of the body centre with a wall-free line of sight.
{
  const setup = (botX, botY, state = 'loiter') => {
    const g = newGame(4, 0);
    g.rooms = [{ x: 0, y: 0, w: 9, h: 20 }, { x: 11, y: 0, w: 12, h: 20 }];
    g.walls = [{ x: 9, y: 0, w: 2, h: 8 }, { x: 9, y: 12, w: 2, h: 8 }]; // doorway gap y 8-12
    Object.assign(g.fl, { x: 5.775, y: 10, a: 0, speed: 0 }); // body centre (5, 10), room 0
    for (const k of ['bot', 'inspector', 'tapeBot', 'fixBot', 'sorterBot']) g[k].show = 0;
    Object.assign(g.coneBot, { x: botX, y: botY, a: 0, show: 1, mode: 'out', state, path: [], passing: null });
    return g;
  };
  // Same room, far beyond 6 tiles: greeted, and idle evacuation applies.
  let g = setup(1, 19);
  assert.equal(hornGreeting(g, g.trucks[0]), 1, 'same room greeted at any distance');
  assert.equal(g.coneBot.loiterAfterFleeFrom, 0, 'same-room idle bot evacuates');
  // Through the doorway at exactly 6 tiles from the body centre: greeted,
  // pauses and boosts, but does not evacuate its own room.
  g = setup(11, 10);
  assert.equal(hornGreeting(g, g.trucks[0]), 1, 'through-door bot at exactly 6 tiles greeted');
  assert.ok(g.coneBot.greetPauseUntil > g.clock, 'through-door bot pauses');
  assert.ok(g.coneBot.boostUntil > g.clock, 'through-door bot boosted');
  assert.equal(g.coneBot.loiterAfterFleeFrom, undefined, 'through-door idle bot stays');
  assert.equal(g.shift.idleEvacuated || 0, 0, 'no evacuation through the door');
  // The irritated blink follows the same union set.
  g.coneBot.canSpeakAt = 0;
  assert.equal(hornGreeting(g, g.trucks[0]), 0, 'second honk greets nobody new');
  assert.equal(g.coneBot.say.reason, 'greet-irritated', 'through-door bot answers irritated');
  // A wall across the sight line blocks the near part.
  g = setup(11, 10);
  g.walls.push({ x: 7.5, y: 9, w: 1, h: 2 });
  assert.equal(hornGreeting(g, g.trucks[0]), 0, 'wall blocks the near greeting');
  assert.equal(g.coneBot.boostUntil, undefined, 'blocked bot not boosted');
  // Just beyond 6 tiles through the door: not greeted.
  g = setup(11.1, 10);
  assert.equal(hornGreeting(g, g.trucks[0]), 0, '6.1 tiles through the door not greeted');
  // Truck standing in the doorway, no room decidable: the near part still
  // greets through sight, the far bot gets nothing.
  g = setup(15, 10);
  Object.assign(g.fl, { x: 10.775, y: 10, a: 0, speed: 0 }); // body centre (10, 10), in the gap
  Object.assign(g.bot, { x: 1, y: 10, a: 0, show: 1, mode: 'out', state: 'working', path: [], passing: null });
  assert.equal(hornGreeting(g, g.trucks[0]), 1, 'doorway truck greets by sight alone');
  assert.ok(g.coneBot.boostUntil > g.clock, 'near bot greeted from the doorway');
  assert.equal(g.bot.boostUntil, undefined, 'far bot not greeted without a room');
}

// Horn greeting in the post-flee cooldown: threat, not state, is the
// gate. Active flee ignores the honk; a recovering bot answers, and a
// returning threat cancels the pause instead of deferring it.
{
  const setup = () => {
    const g = newGame(4, 0);
    g.rooms = [{ x: 0, y: 0, w: 20, h: 20 }];
    Object.assign(g.fl, { x: 4, y: 6, a: 0, speed: 0 });
    for (const k of ['inspector', 'coneBot', 'tapeBot', 'fixBot', 'sorterBot']) g[k].show = 0;
    Object.assign(g.bot, { x: 2, y: 2, a: 0, show: 1, mode: 'out', state: 'flee',
      path: [], passing: null, fleePath: false, fleeKind: 'truck',
      fleeCalmAt: g.clock + 0.5, task: null });
    return g;
  };
  // Cooldown (threat gone, calm timer running): greeted like anyone.
  let g = setup();
  assert.equal(hornGreeting(g, g.trucks[0]), 1, 'cooldown bot greeted');
  assert.ok(g.bot.greetPauseUntil > g.clock + 1, 'cooldown bot pauses past the cooldown');
  assert.ok(g.bot.boostUntil > g.clock, 'cooldown bot boosted');
  assert.equal(g.bot.say.bubble, true, 'cooldown greeting bubble shown');
  assert.equal(beaconState(g.bot, undefined, g.clock).color, BEACON_COLORS.greet,
    'purple over the fading recovering red');
  // Irritated answer in the cooldown follows the same rule.
  g.bot.canSpeakAt = 0;
  assert.equal(hornGreeting(g, g.trucks[0]), 0, 'second honk greets nobody new');
  assert.equal(g.bot.say.reason, 'greet-irritated', 'cooldown bot answers irritated');
  assert.equal(beaconState(g.bot, undefined, g.clock).color, BEACON_COLORS.greet,
    'irritated purple over recovering red');
  // The pause holds once the cooldown lapses into loiter.
  g.clock = g.bot.fleeCalmAt + 0.1;
  update(g, NONE, 1 / 60);
  assert.equal(g.bot.state, 'loiter', 'cooldown lapses into loiter');
  assert.ok(g.bot.greetPauseUntil > g.clock, 'greeting pause survives into loiter');
  assert.equal(stepGreetPause(g, g.bot, 1 / 60), true, 'pause holds in loiter');
  // Active flee (threat present) ignores the honk entirely.
  g = setup();
  g.hard = true;
  g.bot.fleeKind = 'bot'; g.bot.fleeUntil = g.clock + 2; // bot-flee hold = live threat
  assert.equal(hornGreeting(g, g.trucks[0]), 0, 'actively fleeing bot ignores the honk');
  assert.equal(g.bot.boostUntil, undefined, 'actively fleeing bot not boosted');
  assert.equal(g.bot.greetPauseUntil, undefined, 'actively fleeing bot does not pause');
  // Threat returning during a cooldown greeting cancels pause and blink.
  g = setup();
  hornGreeting(g, g.trucks[0]);
  assert.ok(g.bot.greetPauseUntil > g.clock, 'greeted in cooldown before the threat returns');
  g.hard = true;
  g.bot.fleeKind = 'bot'; g.bot.fleeUntil = g.clock + 2;
  update(g, NONE, 1 / 60);
  assert.equal(g.bot.greetPauseUntil, undefined, 'returning threat clears the greeting pause');
  assert.equal(g.bot.greetBlinkUntil, undefined, 'returning threat clears the greeting blink');
  // Beacon priority: purple over recovering, red over greet while fleeing.
  assert.equal(beaconState({ state: 'flee', fleePath: false, fleeCalmAt: 1,
    greetAt: 0, greetBlinkUntil: 2 }, undefined, 0).color, BEACON_COLORS.greet,
    'greet over recovering');
  assert.equal(beaconState({ state: 'flee', fleePath: true, fleeCalmAt: 1,
    greetAt: 0, greetBlinkUntil: 2 }, undefined, 0).color, BEACON_COLORS.flee,
    'active flee over greet');
  const recovering = beaconState({ state: 'flee', fleePath: false, fleeCalmAt: 0.375 }, undefined, 0);
  assert.equal(recovering.color, BEACON_COLORS.flee, 'recovering without greeting stays red');
  assert.equal(recovering.intensity, 0.5, 'recovering red fades');
}

// Bot-specific job-related speech lines: pool sizes, format, kind selection.
{
  const kinds = ['cleaner', 'inspector', 'cone', 'tape', 'sorter', 'fix'];
  for (const kind of kinds) {
    assert.ok(BOTSPEAK[`greet-${kind}`].length >= 3, `greet-${kind} neutral lines`);
    assert.ok(BOTSPEAK[`work-${kind}`].length >= 1, `work-${kind} neutral lines`);
    assert.equal(BOTSPEAK[`idle-${kind}`].length, 4, `idle-${kind} 4 lines`);
    assert.ok(BOTSPEAK[`yell-${kind}`].length >= 2, `yell-${kind} neutral lines`);
    assert.equal(BOTSPEAK[`flee-truck-${kind}`].length, 3, `flee-truck-${kind} 3 lines`);
    assert.ok(BOTSPEAK[`right-of-way-${kind}`].length >= 1, `right-of-way-${kind} neutral lines`);
  }
  // Context pools: job-specific lines live apart from the neutral kind
  // pool, so they can only be picked for the job they describe.
  for (const name of ['work-cleaner-spill', 'work-cleaner-skid', 'greet-cleaner-spill',
    'greet-cleaner-skid', 'yell-cleaner-spill', 'yell-cleaner-skid',
    'right-of-way-cleaner-spill', 'right-of-way-cleaner-skid',
    'work-sorter-sort', 'work-sorter-refill', 'greet-sorter-sort', 'greet-sorter-refill',
    'work-sorter-repair', 'greet-sorter-repair',
    'work-inspector-stack', 'work-inspector-area', 'work-cone-place',
    'work-cone-retrieve', 'work-cone-laser', 'work-tape-draw', 'work-tape-remove']) {
    assert.ok(BOTSPEAK[name]?.length >= 1, `${name} context pool exists`);
  }
  assert.ok(!BOTSPEAK['work-cleaner'].some((line) => /SPILL|OIL/.test(line)),
    'neutral cleaner work pool has no spill lines');
  assert.ok(!BOTSPEAK['work-cleaner-skid'].some((line) => /SPILL|OIL/.test(line)),
    'skid pool has no spill lines');
  for (const kind of ['cone', 'tape']) {
    assert.equal(BOTSPEAK[`spawn-${kind}`].length, 4, `spawn-${kind} 4 lines`);
    assert.equal(BOTSPEAK[`despawn-${kind}`].length, 4, `despawn-${kind} 4 lines`);
  }
  const all = Object.values(BOTSPEAK).flat();
  assert.equal(new Set(all).size, all.length, 'no duplicate speech lines anywhere');
  const fresh = Object.entries(BOTSPEAK)
    .filter(([name]) => /^(work|idle|yell|flee-truck|right-of-way|spawn|despawn)-/.test(name)
      || (name.startsWith('greet-') && kinds.includes(name.slice(6))))
    .flatMap(([, lines]) => lines);
  for (const line of fresh) {
    assert.ok(line.length <= 55, `line fits a bubble: ${line}`);
    assert.equal(line, line.toUpperCase(), `all caps: ${line}`);
  }
  // Kind selection: 50% kind pool, else generic; reason stays the base.
  const g = newGame(4, 0);
  Object.assign(g.bot, { x: 2, y: 2, show: 1, state: 'working', canSpeakAt: 0, lastJobType: 'skid' });
  const realRandom = Math.random;
  try {
    Math.random = () => 0.1;
    speak(g, g.bot, 'yell');
    assert.ok(BOTSPEAK['yell-cleaner'].includes(g.bot.say.text), 'kind pool below 50%');
    assert.equal(g.bot.say.reason, 'yell', 'base reason kept for voice mapping');
    g.bot.canSpeakAt = 0;
    Math.random = () => 0.9;
    speak(g, g.bot, 'yell');
    assert.ok(BOTSPEAK.yell.includes(g.bot.say.text), 'generic pool above 50%');
    // Work/idle always resolve to the kind pool.
    g.bot.canSpeakAt = 0;
    speak(g, g.bot, 'work');
    assert.ok([...BOTSPEAK['work-cleaner'], ...BOTSPEAK['work-cleaner-skid']].includes(g.bot.say.text), 'work line is kind-specific');
    assert.equal(g.bot.say.reason, 'work');
    // Work trigger chance gate.
    g.bot.say = null; g.bot.canSpeakAt = 0;
    Math.random = () => 0.99;
    maybeWorkSpeak(g, g.bot);
    assert.equal(g.bot.say, null, 'work chatter usually silent');
    Math.random = () => 0.01;
    maybeWorkSpeak(g, g.bot);
    assert.ok([...BOTSPEAK['work-cleaner'], ...BOTSPEAK['work-cleaner-skid']].includes(g.bot.say.text), 'work chatter fires under chance');
    // Idle trigger: timer-gated; legacy calm fields do not silence it.
    g.bot.say = null; g.bot.canSpeakAt = 0; g.bot.idleSayAt = g.clock;
    maybeIdleSpeak(g, g.bot);
    assert.ok(BOTSPEAK['idle-cleaner'].includes(g.bot.say.text), 'idle line when timer due');
    assert.ok(g.bot.idleSayAt > g.clock + 40, 'idle timer rescheduled far out');
    g.calmBots = true; g.botLevel = 'minimal';
    g.bot.say = null; g.bot.canSpeakAt = 0; g.bot.idleSayAt = g.clock;
    maybeIdleSpeak(g, g.bot);
    assert.ok(BOTSPEAK['idle-cleaner'].includes(g.bot.say?.text), 'idle chatter despite legacy minimal/calm fields');
  } finally { Math.random = realRandom; }
  // Job-completion edge: settle working -> loiter can speak, working -> working cannot.
  const g2 = newGame(4, 0);
  Object.assign(g2.bot, { x: 2, y: 2, show: 1, state: 'working', path: [], canSpeakAt: 0, say: null, lastJobType: 'skid' });
  try {
    Math.random = () => 0.01;
    settle(g2, g2.bot, false, false);
    assert.equal(g2.bot.state, 'loiter');
    assert.ok([...BOTSPEAK['work-cleaner'], ...BOTSPEAK['work-cleaner-skid']].includes(g2.bot.say?.text), 'work line on job completion');
  } finally { Math.random = realRandom; }
  // Context selection: many draws, never a line for the wrong job.
  {
    const cases = [
      ['bot', 'work', { lastJobType: 'skid' }, ['work-cleaner', 'work-cleaner-skid']],
      ['bot', 'work', { lastJobType: 'spill' }, ['work-cleaner', 'work-cleaner-spill']],
      ['bot', 'greet-cleaner', { task: { type: 'skid' } }, ['greet-cleaner', 'greet-cleaner-skid']],
      ['sorterBot', 'work', { lastJobType: 'refill' }, ['work-sorter', 'work-sorter-refill']],
      ['sorterBot', 'work', { lastJobType: 'sort' }, ['work-sorter', 'work-sorter-sort']],
      ['sorterBot', 'work', { lastJobType: 'repair' }, ['work-sorter', 'work-sorter-repair']],
      ['inspector', 'work', { lastJobType: 'area' }, ['work-inspector', 'work-inspector-area']],
      ['inspector', 'work', { lastJobType: 'stack' }, ['work-inspector', 'work-inspector-stack']],
      ['coneBot', 'work', { lastJobType: 'laser' }, ['work-cone', 'work-cone-laser']],
      ['coneBot', 'work', { lastJobType: 'retrieve' }, ['work-cone', 'work-cone-retrieve']],
      ['tapeBot', 'work', { lastJobType: 'remove' }, ['work-tape', 'work-tape-remove']],
      ['tapeBot', 'work', { lastJobType: 'draw' }, ['work-tape', 'work-tape-draw']],
    ];
    for (const [key, reason, fields, pools] of cases) {
      const gg = newGame(4, 0), bot = gg[key];
      Object.assign(bot, { x: 2, y: 2, show: 1, canSpeakAt: 0, task: null, ...fields });
      const allowed = new Set(pools.flatMap((name) => BOTSPEAK[name]));
      for (let i = 0; i < 200; i++) {
        bot.canSpeakAt = 0; speak(gg, bot, reason, true);
        assert.ok(allowed.has(bot.say.text), `${key} ${reason} ${JSON.stringify(fields)}: ${bot.say.text}`);
      }
    }
  }
}
// Greeting pause and idle evacuation through the real update loop; boosted
// transport speed measured on a straight path.
{
  const g = newGame(4, 0);
  Object.assign(g.fl, { x: 4, y: 6, a: 0, speed: 0 });
  for (const k of ['inspector', 'tapeBot', 'fixBot', 'sorterBot']) g[k].show = 0;
  Object.assign(g.bot, { x: 2, y: 2, a: 0, show: 1, mode: 'out', state: 'working', path: [], passing: null });
  Object.assign(g.coneBot, { x: 2, y: 8, a: 0, show: 1, mode: 'out', state: 'loiter', path: [], passing: null });
  update(g, { horn: true }, 1 / 120);
  const bx = g.bot.x, by = g.bot.y;
  for (let i = 0; i < 60; i++) update(g, NONE, 1 / 120);
  assert.equal(g.bot.x, bx, 'working cleaner pauses for the greeting');
  assert.equal(g.bot.y, by);
  assert.ok(g.coneBot.hopZ >= 0, 'hop field maintained');
  for (let i = 0; i < 120 * 30 && g.coneBot.x <= 9; i++) update(g, NONE, 1 / 120);
  assert.ok(g.coneBot.x > 9, `idle cone bot evacuated to the next room, x=${g.coneBot.x}`);
  const measure = (boosted) => {
    const gg = newGame(4, 0), b = gg.bot;
    Object.assign(b, { x: 1, y: 6, a: 0, show: 1, mode: 'out', state: 'loiter',
      path: [{ x: 18, y: 6 }], passing: null, motionSpeed: SPEED, travelSpeed: SPEED });
    if (boosted) b.boostUntil = gg.clock + BOOST_SECS;
    for (let i = 0; i < 120; i++) { b.path = [{ x: 18, y: 6 }]; followPath(gg, b, SPEED * boostFactor(gg, b) / 120, 1 / 120); }
    return b.x - 1;
  };
  const plain = measure(false), boosted = measure(true);
  assert.ok(boosted > plain * 1.4, `boosted transport ${boosted.toFixed(2)} vs plain ${plain.toFixed(2)} tiles/s`);
}

// Tape-post fireworks: once every area is taped complete and currently
// photographed, one firework per post in three rounds, oldest post first
// each round, ten launches a second.
{
  const area = { color: 0, x: 8, y: 4, w: 4, h: 4 }, key = areaMarkKey(area);
  const zone = { x: 10, y: 6, color: 0, count: 1 };
  const stack = { x: 10, y: 6, layers: [0], rots: [0], pen: [{ crash: 0, sq: 0 }] };
  const tape = { ...area, key, sig: '', broken: false, posts: [true, true, true, true],
    postBorn: [30, 10, 20, 40], edges: [true, true, true, true], wallSides: [null, null, null, null],
    postRevision: 7, detours: [{ from: 0, endLink: true,
      points: [{ x: 9, y: 3.7, present: true, link: true, born: 15 }] }, null, null, null] };
  const g = { clock: 100, areas: [area], zones: [zone], stacks: [stack], tapes: [tape],
    inspections: { seen: ['10,6,0'], sigs: { '10,6,0': stackSig(stack) },
      photos: { '10,6,0': { ok: true } }, areaPhotos: {} } };
  g.root = g;
  const stackAt = () => stack;
  stepTapeFireworks(g, stackAt);
  assert.equal(g.tapeFireworks, undefined, 'no show before the area photo exists');
  g.inspections.areaPhotos[key] = { postRevision: 7, stackSigs: { '10,6,0': stackSig(stack) } };
  // Oldest first: corner1 (10), detour (15), corner2 (20), corner0 (30), corner3 (40).
  assert.deepEqual(tapeFireworkPosts(g).map((p) => p.born), [10, 15, 20, 30, 40]);
  const launches = [];
  for (let i = 0; i <= 200 && !g.tapeFireworks?.done; i++) {
    g.clock = 100 + i * 0.01;
    const before = g.fireworkEvents?.length || 0;
    stepTapeFireworks(g, stackAt);
    for (const e of (g.fireworkEvents || []).slice(before)) launches.push(e);
  }
  assert.equal(launches.length, 15, 'three rounds of five posts');
  assert.deepEqual(launches.map((e) => e.round), [0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2]);
  const round0 = launches.slice(0, 5).map((e) => `${e.x},${e.y}`);
  assert.deepEqual(launches.slice(5, 10).map((e) => `${e.x},${e.y}`), round0, 'round two repeats age order');
  assert.deepEqual(launches.slice(10).map((e) => `${e.x},${e.y}`), round0, 'round three repeats age order');
  for (let i = 1; i < launches.length; i++)
    assert.ok(Math.abs(launches[i].t - launches[i - 1].t - 0.1) < 0.011,
      `ten launches a second (${launches[i].t - launches[i - 1].t})`);
  const total = launches.length;
  g.clock += 5;
  stepTapeFireworks(g, stackAt);
  assert.equal(g.tapeFireworks.done, true, 'show latched once');
  assert.equal((g.fireworkEvents || []).length <= total, true, 'no relaunch after the show');
}

// Fireworks continuation: solved and unparked, the show keeps going at
// five launches a second in shuffle bags — every live post exactly once
// per bag, no post repeating until three other fireworks have launched —
// until parking ends it. No time cap.
{
  let seed = 123456789;
  setFireworkRandom(() => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const makeShow = (posts) => {
    const area = { color: 0, x: 8, y: 4, w: 4, h: 4 }, key = areaMarkKey(area);
    const stack = { x: 10, y: 6, layers: [0], rots: [0], pen: [{ crash: 0, sq: 0 }] };
    const tape = { ...area, key, sig: '', broken: false, posts,
      postBorn: [30, 10, 20, 40], edges: [true, true, true, true],
      wallSides: [null, null, null, null], postRevision: 7,
      detours: [{ from: 0, endLink: true,
        points: [{ x: 9, y: 3.7, present: true, link: true, born: 15 }] }, null, null, null] };
    const g = { clock: 100, areas: [area], zones: [{ x: 10, y: 6, color: 0, count: 1 }],
      stacks: [stack], tapes: [tape],
      inspections: { seen: ['10,6,0'], sigs: { '10,6,0': stackSig(stack) },
        photos: { '10,6,0': { ok: true } },
        areaPhotos: { [key]: { postRevision: 7, stackSigs: { '10,6,0': stackSig(stack) } } } } };
    g.root = g;
    return { g, tape, stackAt: () => stack };
  };
  const run = (g, stackAt, opts, until) => {
    const launches = [];
    let lastN = g.tapeFireworks?.n || 0;
    while (g.clock < until) {
      g.clock = Math.round((g.clock + 0.01) * 100) / 100;
      stepTapeFireworks(g, stackAt, opts);
      for (const e of g.fireworkEvents || [])
        if (e.n > lastN) { launches.push(e); lastN = e.n; }
    }
    return launches;
  };

  const { g, tape, stackAt } = makeShow([true, true, true, true]);
  const launches = run(g, stackAt, { continuation: true }, 112);
  assert.ok(launches.length > 15 + 25, `continuation launches (${launches.length})`);
  assert.deepEqual(launches.slice(0, 15).map((e) => e.order),
    [1, 10, 2, 0, 3, 1, 10, 2, 0, 3, 1, 10, 2, 0, 3], 'initial rounds stay age-ordered');
  const cont = launches.slice(15);
  for (let i = 1; i < cont.length; i++)
    assert.ok(Math.abs(cont[i].t - cont[i - 1].t - 0.2) < 0.011,
      `five launches a second (${cont[i].t - cont[i - 1].t})`);
  assert.ok(Math.abs(cont[0].t - launches[14].t - 0.2) < 0.011, 'handover at continuation spacing');
  for (let bag = 0; bag + 5 <= cont.length; bag += 5)
    assert.deepEqual([...cont.slice(bag, bag + 5).map((e) => e.order)].sort((a, b) => a - b),
      [0, 1, 2, 3, 10], 'every post exactly once per bag');
  for (let i = 15; i < launches.length; i++) {
    const prev = launches.slice(0, i).map((e) => e.order).lastIndexOf(launches[i].order);
    assert.ok(prev < 0 || i - prev >= 4,
      `gate: post ${launches[i].order} repeats after ${i - prev} launches`);
  }

  // A post broken mid-bag drops out of the next bag (re-snapshot per bag).
  const queueAtBreak = g.tapeFireworks.queue.length;
  tape.posts[3] = false; // corner3, order 3
  tape.detours[0].points[0].present = false; // detour, order 10
  const afterBreak = run(g, stackAt, { continuation: true }, g.clock + 4);
  const nextBag = afterBreak.slice(queueAtBreak, queueAtBreak + 3);
  assert.deepEqual([...nextBag.map((e) => e.order)].sort((a, b) => a - b), [0, 1, 2],
    'broken posts drop out of the next bag');

  // Unsolving drops the queued continuation; solving again resumes with
  // one launch, not a catch-up burst for the idle time.
  stepTapeFireworks(g, stackAt, { continuation: false });
  assert.equal(g.tapeFireworks.queue.length, 0, 'unsolved drops the queue');
  const idle = run(g, stackAt, { continuation: false }, g.clock + 3);
  assert.equal(idle.length, 0, 'no launches while unsolved');
  g.clock += 100;
  const beforeResume = g.tapeFireworks.n;
  stepTapeFireworks(g, stackAt, { continuation: true });
  assert.equal(g.tapeFireworks.n - beforeResume, 1, 'resume launches once, no burst');

  // Parking ends the show for good, even if continuation is offered again.
  run(g, stackAt, { continuation: true }, g.clock + 1);
  stepTapeFireworks(g, stackAt, { terminal: true });
  assert.equal(g.tapeFireworks.finished, true, 'parked finishes the show');
  const afterPark = run(g, stackAt, { continuation: true }, g.clock + 3);
  assert.equal(afterPark.length, 0, 'no launches after parking');

  // No cap: ten simulated minutes of continuation keep launching.
  const long = makeShow([true, true, true, true]);
  run(long.g, long.stackAt, { continuation: true }, 100 + 600);
  assert.ok(long.g.tapeFireworks.n > 2900, `still firing after 600 s (${long.g.tapeFireworks.n})`);
  assert.equal(long.g.tapeFireworks.done, false, 'continuation never latches done');

  // Small post counts shrink the gate instead of stalling: two posts
  // strictly alternate, one post fires every launch.
  const two = makeShow([true, true, true, true]);
  two.tape.detours[0].points[0].present = false;
  run(two.g, two.stackAt, { continuation: false }, 101.3); // initial rounds
  two.tape.posts = [true, true, false, false];
  const twoCont = run(two.g, two.stackAt, { continuation: true }, 108).map((e) => e.order);
  assert.ok(twoCont.length >= 8, 'two-post continuation launches');
  for (let i = 1; i < twoCont.length; i++)
    assert.notEqual(twoCont[i], twoCont[i - 1], 'two posts alternate');
  const one = makeShow([true, true, true, true]);
  one.tape.detours[0].points[0].present = false;
  run(one.g, one.stackAt, { continuation: false }, 101.3);
  one.tape.posts = [true, false, false, false];
  const oneLaunches = run(one.g, one.stackAt, { continuation: true }, 106);
  assert.ok(oneLaunches.length > 8, 'one post keeps firing');
  assert.ok(oneLaunches.every((e) => e.order === 0), 'the one post is the only launcher');
  setFireworkRandom(null);
}

// Door-salute tape gate: armed only once the initial three rounds have
// finished bursting and every area is tape-complete and currently
// photographed. A broken tape disarms; repair rearms (rephoto too when
// a replaced post invalidated it) without rerunning the three laps.
{
  assert.equal(tapeFireworksArmed({ clock: 0, areas: [] }), true,
    'no areas: no tape show to wait for');
  const area = { color: 0, x: 8, y: 4, w: 4, h: 4 }, key = areaMarkKey(area);
  const stack = { x: 10, y: 6, layers: [0], rots: [0], pen: [{ crash: 0, sq: 0 }] };
  const tape = { ...area, key, sig: '', broken: false, posts: [true, true, true, true],
    postBorn: [30, 10, 20, 40], edges: [true, true, true, true],
    wallSides: [null, null, null, null], postRevision: 7, detours: [null, null, null, null] };
  const g = { clock: 100, areas: [area], zones: [{ x: 10, y: 6, color: 0, count: 1 }],
    stacks: [stack], tapes: [tape],
    inspections: { seen: ['10,6,0'], sigs: { '10,6,0': stackSig(stack) },
      photos: { '10,6,0': { ok: true } },
      areaPhotos: { [key]: { postRevision: 7, stackSigs: { '10,6,0': stackSig(stack) } } } } };
  g.root = g;
  const stackAt = () => stack;
  assert.equal(tapeFireworksArmed(g, stackAt), false, 'no show yet: disarmed');
  stepTapeFireworks(g, stackAt);
  assert.equal(tapeFireworksArmed(g, stackAt), false, 'initial rounds running: disarmed');
  while (g.tapeFireworks.queue.length) {
    g.clock = Math.round((g.clock + 0.01) * 100) / 100;
    stepTapeFireworks(g, stackAt);
  }
  const burstAt = g.tapeFireworks.initialBurstAt;
  assert.ok(burstAt > g.clock, 'last initial rocket still rising');
  g.clock = burstAt - 0.01;
  stepTapeFireworks(g, stackAt);
  assert.equal(tapeFireworksArmed(g, stackAt), false, 'launched is not burst: disarmed');
  g.clock = burstAt + 0.01;
  assert.equal(tapeFireworksArmed(g, stackAt), true, 'three laps burst, tape+photo current: armed');
  // Broken segment disarms; repairing it rearms on the existing photo.
  tape.edges[0] = false;
  assert.equal(tapeFireworksArmed(g, stackAt), false, 'broken tape: disarmed');
  tape.edges[0] = true;
  assert.equal(tapeFireworksArmed(g, stackAt), true, 'segment repaired: rearmed');
  // A replaced post bumps postRevision and invalidates the area photo:
  // retape alone does not rearm, rephoto does, and laps do not rerun.
  tape.posts[0] = false;
  assert.equal(tapeFireworksArmed(g, stackAt), false, 'post down: disarmed');
  tape.posts[0] = true;
  tape.postRevision = 8;
  assert.equal(tapeFireworksArmed(g, stackAt), false, 'retaped but photo stale: disarmed');
  g.inspections.areaPhotos[key].postRevision = 8;
  assert.equal(tapeFireworksArmed(g, stackAt), true, 'rephotographed: rearmed');
  const n = g.tapeFireworks.n;
  g.clock += 5;
  stepTapeFireworks(g, stackAt);
  assert.equal(g.tapeFireworks.n, n, 'repair does not rerun the three laps');
}

console.log('bot tests passed');
