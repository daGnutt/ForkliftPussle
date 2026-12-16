import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { generateLevel, parseSeed, isReachable } from '../js/level.js';
import { pointRectDist } from '../js/geom.js';
import { FL, toLocal, toWorld, maxSteerFor } from '../js/forklift.js';
import { reverseLight, REV_RADIUS } from '../js/revlight.js';
import { serializeGame, deserializeGame, encodeState, decodeState, serializeEndless, deserializeEndless } from '../js/savestate.js';
import { chaseOrbit } from '../js/gl/camera.js';
import { chaseDrift, povCamera, overviewCamera, chaseCamera, chaseRig, chaseTiles, chaseZoom, clearChaseTilt, groundFootprint, CHASE_TILT } from '../js/gl/camera.js';
import { staticMeshes, dynamicMeshes } from '../js/gl/scene.js';
import { projectPoint } from '../js/gl/mat.js';
import { setThemeMode } from '../js/theme.js';
import { setDiscoEnabled } from '../js/disco.js';
import { createDemo } from '../js/demo.js';
import { drawSplashDebug, stepSplashChase } from '../js/splash3d.js';
import { createHost } from '../js/net/host.js';
import { createGuest } from '../js/net/guest.js';
import { createPredictor } from '../js/net/predict.js';
import { applySnapshot, createInterpolator, snapshot } from '../js/net/protocol.js';
import { FORK_CLEARANCE, palletRunnerDims, rectPoly, sat } from '../js/geom.js';
import { TRUCK_BONUS, lorryHonks, newEndless, stepEndless, endEndless, rampDecals, truckRoofs, numberRects, dockWaits, truckGeom, unloadRate, interval, endlessScore, animatedDoors } from '../js/endless.js';
import { newGame, update, addTruck, removeTruck, truckView, isGhost, ghostBetween, forkUp, forkDown, stackInZone, isParked, isFinished, score, maxScore, lostBreakdown, zoneWonky, zoneDone, zonePoints, zoneLabelPos, stackZ, wonkyStack, fallView } from '../js/game.js';

import { NONE, pts, run, faceStack, flatWorld, driveUntil } from './common.js';

// The splash debug counter follows the diorama's cleaning jobs and stays hidden otherwise.
{
  const { g } = createDemo(() => 0.5), labels = [];
  const ctx = { save() {}, restore() {}, measureText: (s) => ({ width: s.length * 7 }), fillRect() {}, fillText: (s) => labels.push(s) };
  g.oil = [{}, {}]; g.skidMarks = [{}];
  drawSplashDebug(ctx, g, false);
  assert.deepEqual(labels, []);
  drawSplashDebug(ctx, g, true);
  g.oil.pop();
  drawSplashDebug(ctx, g, true);
  assert.deepEqual(labels, ['cleaning jobs 3', 'cleaning jobs 2']);
}

// Autostart hides splash controls before the module and stylesheet load, but join links still need them.
{
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const script = html.match(/<script id="autostartSplash">([\s\S]*?)<\/script>/)[1];
  for (const [search, expected] of [
    ['', false], ['?skip', true], ['?observer', true], ['?endless', false],
    ['?skip&endless', true], ['?observer&skip', true],
    ['?multiplayer=ABCDE&skip', false], ['?multiplayer=ABCDE&observer', false],
    ['?multiplayer=&skip', false], ['?multiplayer=&observer', true],
  ]) {
    let active = false;
    runInNewContext(script, {
      URLSearchParams, location: { search },
      document: { documentElement: { classList: { add: (name) => { active = name === 'autostart'; } } } },
    });
    assert.equal(active, expected, search);
  }
}

// Splash demo: the forklift stages completed stacks and returns them without changing drop zones or losing boxes.
{
  let seed = 12345;
  const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  const { g, step } = createDemo(random);
  const layers = () => g.stacks.reduce((n, s) => n + s.layers.length, 0) + (g.carried ? g.carried.length : 0);
  assert.equal(g.hard, true, 'demo uses hard-mode physics');
  assert.equal(g.hatch.y, 0, 'hatch is mounted on the demo wall');
  assert.ok(g.hatch.x > 0 && g.hatch.x < g.w, 'hatch is within the wall');
  assert.equal(g.repair, null, 'no inherited repair station');
  assert.ok(g.parking.x < 4 && g.parking.y > 12, 'parking is away from the driving lane and work area');
  const demoBots = [g.bot, g.inspector, g.coneBot, g.tapeBot];
  assert.equal(g.fixBot, null, 'fix bot is not in the demo');
  assert.ok(g.areas.some((area) => g.zones.filter((z) => z.color === area.color && z.x >= area.x && z.x <= area.x + area.w && z.y >= area.y && z.y <= area.y + area.h).length >= 2), 'demo has a multi-point area');
  const zones = g.zones.map((z) => ({ ...z }));
  assert.ok(demoBots.every(Boolean), 'demo bots are present');
  for (const bot of demoBots) {
    const originalShow = bot.show;
    bot.show = 1;
    const withBot = dynamicMeshes(g, 'ov', [9, 5]).opaque.count;
    bot.show = originalShow;
    assert.ok(dynamicMeshes(g, 'ov', [9, 5]).opaque.count < withBot, 'visible bot contributes to the scene');
  }
  let carriedSeen = false, conePlaced = false, coneCollected = false, skidSeen = false, skidCleaned = false, inspected = false, tapeWorking = false, tapeCompleted = false;
  let pickupCount = 0, dropCount = 0, wasCarrying = false, fastest = 0;
  const pickedColors = [];
  const visited = new Set();
  const coneIds = new Set(), marks = new Map(), conedZones = new Set(), movedConed = new Set(), staged = new Set(), returned = new Set();
  let chase = { heading: g.fl.a, eye2: null, tilt: CHASE_TILT }, previousEye = null;
  let previousMotion = null, abruptSpeedChanges = 0, movingFrames = 0;
  for (let i = 0; i < 60 * 240; i++) {
    step(1 / 60);
    assert.deepEqual(g.zones, zones, 'drop-zone definitions remain fixed');
    for (const stack of g.stacks) {
      if (stack.x > 19 && stack.x < 21 && zones.slice(0, 3).some((z) => z.color === stack.layers[0] && Math.abs(z.y - stack.y) < 0.5)) staged.add(stack.layers[0]);
      if (staged.has(stack.layers[0]) && zones.some((z) => Math.hypot(z.x - stack.x, z.y - stack.y) < 0.5 && z.color === stack.layers[0] && z.count === stack.layers.length)) returned.add(stack.layers[0]);
    }
    const yaw = Math.sin(g.clock * 0.9) * 0.8, oldTilt = chase.tilt;
    chase = stepSplashChase(g, chase, 1 / 60, yaw);
    const eye = chaseCamera(g, 1280, 720, 8, chase.heading, { yaw, tilt: chase.tilt }, chase.eye2).eye;
    assert.ok(Math.abs(chase.tilt - oldTilt) < 0.04, 'wall clearance tilt changes smoothly');
    if (previousEye) assert.ok(Math.hypot(...eye.map((v, j) => v - previousEye[j])) < 0.3, 'chase camera moves smoothly');
    previousEye = eye;
    for (const cone of g.cones) {
      if (cone.goalId?.startsWith('stack:')) {
        conePlaced = true;
      }
      coneIds.add(cone.id);
    }
    for (const z of g.zones) {
      const key = `stack:${z.x},${z.y},${z.color}:`;
      if (new Set(g.cones.filter((c) => c.goalId?.startsWith(key) && !c.retire).map((c) => c.goalId)).size >= 4) {
        conedZones.add(`${z.x},${z.y}`);
      }
    }
    if (g.coneBot.seq?.kind === 'despawn' && g.coneBot.seq.phase === 'rest' && coneIds.has(g.coneBot.seq.data.id)) coneCollected = true;
    for (const m of g.skidMarks) {
      skidSeen = true;
      if (m.left < (marks.get(m.id) ?? 1)) skidCleaned = true;
      marks.set(m.id, m.left);
    }
    if (g.inspections.seen.length) inspected = true;
    if (g.tapeBot.show > 0 && g.tapeBot.task) tapeWorking = true;
    if (g.tapes.some((t) => t.posts.every(Boolean) && t.edges.every((edge, i) => edge || t.wallSides[i] !== null))) tapeCompleted = true;
    for (const key of conedZones) {
      const [x, y] = key.split(',').map(Number);
      if (!g.stacks.some((s) => Math.hypot(s.x - x, s.y - y) < 0.5)) movedConed.add(key);
    }
    const f = g.fl, c = toWorld(f, (FL.back + FL.front) / 2, 0);
    fastest = Math.max(fastest, Math.abs(f.speed));
    if (f.x < 12 && f.y < 9) visited.add('northwest');
    if (f.x >= 12 && f.y < 9) visited.add('northeast');
    if (f.x < 12 && f.y >= 9) visited.add('southwest');
    if (f.x >= 12 && f.y >= 9) visited.add('southeast');
    if (g.carried && !wasCarrying) {
      pickupCount++;
      if (g.fl.x > 23) pickedColors.push(g.carried[0]);
    }
    if (!g.carried && wasCarrying) dropCount++;
    wasCarrying = !!g.carried;
    if (previousMotion) {
      assert.ok(Math.abs(f.steer - previousMotion.steer) < 0.07, 'steering changes smoothly');
      if (Math.abs(f.speed - previousMotion.speed) > 0.25) abruptSpeedChanges++;
      if (Math.abs(f.speed) > 0.3) movingFrames++;
    }
    previousMotion = { speed: f.speed, steer: f.steer };
    const body = rectPoly(c.x, c.y, (FL.front - FL.back) / 2, FL.halfW, f.a);
    for (const side of [-1, 1]) {
      const tineCenter = toWorld(f, (FL.tineX0 + FL.tineX1) / 2, side * FL.tineOff);
      const tine = rectPoly(tineCenter.x, tineCenter.y, (FL.tineX1 - FL.tineX0) / 2, FL.tineHalf, f.a);
      for (const s of g.stacks.filter((s) => s.layers.length > g.H)) {
        const k = g.H, a = s.rots[k], x = s.x + s.offs[k].x, y = s.y + s.offs[k].y;
        const targets = g.hy - g.H > FORK_CLEARANCE + 1e-6
          ? [rectPoly(x, y, 0.5, 0.5, a)]
          : palletRunnerDims(s.pen[k]).map(([off, hw]) => rectPoly(x - Math.sin(a) * off, y + Math.cos(a) * off, 0.5, hw, a));
        assert.ok(targets.every((p) => (sat(tine, p)?.depth || 0) < 0.001), 'tines do not penetrate pallet runners or raised decks');
      }
    }
    assert.equal(layers(), 8, 'no box lost');
    if (g.H > 0) assert.ok(g.stacks.every((s) => s.dropFrom == null || g.hf <= s.dropFrom + 1e-3), 'a placed stack rises with the forks');
    assert.ok(Math.abs(f.steer) <= FL.maxSteer + 1e-9, 'steering within lock');
    const shapes = [body];
    if (g.carried) { carriedSeen = true; const k = toWorld(f, FL.carryX, 0); shapes.push(rectPoly(k.x, k.y, 0.5, 0.5, f.a)); }
    for (const p of shapes) {
      assert.ok(!g.walls.some((w) => sat(p, w.poly)), 'demo hits a wall');
      assert.ok(g.stacks.every((s) => (sat(p, rectPoly(s.x, s.y, 0.5, 0.5, s.rots[0]))?.depth || 0) < 0.02), 'physics resolves pallet contacts');
    }
  }
  assert.ok(skidSeen && skidCleaned, 'forklift leaves skid marks and cleaner removes them');
  assert.ok(fastest > 3.9 && visited.size === 4, 'reckless driving reaches full speed and explores the map');
  assert.ok(movingFrames > 1000 && abruptSpeedChanges < movingFrames / 100, 'speed changes are smooth except for emergency stops');
  assert.ok(inspected, 'inspector inspects stacks');
  assert.ok(conePlaced, 'cone bot places cones');
  assert.ok(coneCollected, 'cone bot collects cones');
  assert.ok(tapeWorking && tapeCompleted, 'tape bot marks the completed multi-point area');
  assert.ok(movedConed.size > 0, 'forklift moves a coned-off stack');
  assert.equal(new Set(pickedColors.slice(0, 3)).size, 3, 'available demo jobs are selected before any repeat');
  assert.ok([2, 3].every((color) => staged.has(color)), 'both additional coned-off stacks reach the central staging area');
  assert.ok([2, 3].every((color) => returned.has(color)), 'both additional stacks return to their matching drop zones');
  assert.ok(carriedSeen && pickupCount >= 4 && dropCount >= 4, 'hard-mode pickup and set-down repeat');
  assert.ok(g.stacks.length === 5 || g.carried, 'stacks conserved');
  console.log('splash demo ok');
}

// Random high-speed driving completes a circuit and creates marks only through physical tyre slip.
{
  let seed = 1;
  const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  const { g, step } = createDemo(random);
  const marks = new Set();
  let angle = null, winding = 0, minWinding = 0, maxWinding = 0, topSpeed = 0;
  for (let i = 0; i < 120 * 25; i++) {
    step(1 / 120);
    const a = Math.atan2(g.fl.y - 9, g.fl.x - 12);
    if (angle != null) winding += Math.atan2(Math.sin(a - angle), Math.cos(a - angle));
    angle = a;
    minWinding = Math.min(minWinding, winding);
    maxWinding = Math.max(maxWinding, winding);
    topSpeed = Math.max(topSpeed, Math.abs(g.fl.speed));
    for (const mark of g.skidMarks) {
      if (!marks.has(mark.id)) assert.ok(g.slip > 0.05, 'new skid marks are generated by simulated tyre slip');
      marks.add(mark.id);
    }
  }
  assert.ok(topSpeed > 3.9 && maxWinding - minWinding >= 2 * Math.PI, 'the driver completes a fast circuit');
  assert.ok(marks.size > 0, 'fast driving produces skid marks');
}

// Different random decisions produce different routes, without teleporting the forklift.
{
  const a = createDemo(() => 0.1), b = createDemo(() => 0.9);
  for (let i = 0; i < 120 * 4; i++) {
    a.step(1 / 120); b.step(1 / 120);
  }
  assert.ok(Math.hypot(a.g.fl.x - b.g.fl.x, a.g.fl.y - b.g.fl.y) > 3, 'roaming decisions change the route');
}

// Independent random runs select coned pallets and return them to their original zones.
{
  for (const initialSeed of [1, 12345]) {
    let seed = initialSeed;
    const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
    const { g, step } = createDemo(random);
    const coned = new Set(), zones = g.zones.map((z) => ({ ...z }));
    let color = null, staged = false, returned = false, previousCarry = false;
    let loadedForward = 0, loadedReverse = 0;
    for (let i = 0; i < 120 * 90; i++) {
      step(1 / 120);
      for (const z of zones.slice(0, 3)) {
        const key = `stack:${z.x},${z.y},${z.color}:`;
        if (new Set(g.cones.filter((c) => c.goalId?.startsWith(key) && !c.retire).map((c) => c.goalId)).size >= 4) coned.add(z.color);
      }
      if (color == null && g.carried) {
        color = g.carried[0];
        assert.ok(coned.has(color), 'selected pallet was coned off');
      }
      if (g.carried) {
        loadedForward = Math.max(loadedForward, g.fl.speed);
        loadedReverse = Math.max(loadedReverse, -g.fl.speed);
      }
      if (color != null && previousCarry && !g.carried) {
        const z = zones.find((zone) => zone.color === color);
        const stack = g.stacks.find((s) => s.layers[0] === color);
        if (stack && Math.abs(stack.x - 20) < 1 && Math.abs(stack.y - z.y) < 0.5) staged = true;
        if (staged && stack && Math.abs(stack.x - z.x) < 0.5 && Math.abs(stack.y - z.y) < 0.5) returned = true;
      }
      previousCarry = !!g.carried;
      if (returned) break;
    }
    assert.ok(staged && returned, `seed ${initialSeed} stages and returns its chosen pallet`);
    assert.ok(loadedForward > 2.1 && loadedReverse > 2.1, `seed ${initialSeed} drives assertively in both directions while carrying`);
  }
}

// An inaccessible pickup is abandoned rather than leaving the AI stuck with raised forks.
{
  let seed = 1;
  const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  const { g, step } = createDemo(random);
  let obstructedAt = null, recovered = false;
  for (let i = 0; i < 120 * 100; i++) {
    step(1 / 120);
    if (obstructedAt == null && g.clock > 20 && g.fl.x > 23 && g.fl.y < 3.5 && g.fl.speed > 0) {
      const stack = g.stacks.find((s) => s.layers[0] === 0);
      stack.a = stack.rots[0] = Math.PI / 2;
      obstructedAt = g.clock;
    }
    if (obstructedAt != null && g.clock > obstructedAt + 5 && g.fl.x < 18 && g.hy < 0.01) {
      recovered = true;
      break;
    }
  }
  assert.ok(obstructedAt != null && recovered, 'driver backs away and resumes roaming after a blocked job');
}

// A sideways pallet in the work lane is pushed by real hard-mode tine contacts, not passed through by a scripted pose.
{
  let seed = 1;
  const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  const { g, step } = createDemo(random);
  let obstacle = null;
  for (let i = 0; i < 60 * 75; i++) {
    step(1 / 60);
    const lane = g.zones.slice(0, 3).find((z) => Math.abs(g.fl.y - z.y) < 0.5);
    if (!obstacle && lane && g.fl.x > 18 && g.fl.x < 20 && Math.cos(g.fl.a) > 0.9 && g.fl.speed > 0) {
      obstacle = wonkyStack({ x: 22, y: lane.y, a: Math.PI / 2, layers: [5] });
      obstacle.a = obstacle.rots[0] = Math.PI / 2;
      g.stacks.push(obstacle);
    }
    if (obstacle && obstacle.x > 22.1) break;
  }
  assert.ok(obstacle && obstacle.x > 22.1, 'a perpendicular pallet is physically pushed by the forklift');
  assert.ok(g.fl.x < obstacle.x, 'the forklift has not passed through the obstacle');
}


console.log('demo tests passed');
