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
import { stepSplashChase } from '../js/splash3d.js';
import { createHost } from '../js/net/host.js';
import { createGuest } from '../js/net/guest.js';
import { createPredictor } from '../js/net/predict.js';
import { applySnapshot, createInterpolator, snapshot } from '../js/net/protocol.js';
import { rectPoly, sat } from '../js/geom.js';
import { TRUCK_BONUS, lorryHonks, newEndless, stepEndless, endEndless, rampDecals, truckRoofs, numberRects, dockWaits, truckGeom, unloadRate, interval, endlessScore, animatedDoors } from '../js/endless.js';
import { newGame, update, addTruck, removeTruck, truckView, isGhost, ghostBetween, forkUp, forkDown, stackInZone, isParked, isFinished, score, maxScore, lostBreakdown, zoneWonky, zoneDone, zonePoints, zoneLabelPos, stackZ, wonkyStack, fallView } from '../js/game.js';

import { NONE, pts, run, faceStack, flatWorld, driveUntil } from './common.js';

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
  const { g, step } = createDemo(() => 0.5);
  const layers = () => g.stacks.reduce((n, s) => n + s.layers.length, 0) + (g.carried ? g.carried.length : 0);
  assert.equal(g.hatch.y, 0, 'hatch is mounted on the demo wall');
  assert.ok(g.hatch.x > 0 && g.hatch.x < g.w, 'hatch is within the wall');
  assert.equal(g.repair, null, 'no inherited repair station');
  const demoBots = [g.bot, g.inspector, g.coneBot, g.tapeBot];
  assert.equal(g.fixBot, null, 'fix bot is not in the demo');
  assert.ok(g.areas.some((area) => g.zones.filter((z) => z.color === area.color && z.x >= area.x && z.x <= area.x + area.w && z.y >= area.y && z.y <= area.y + area.h).length >= 2), 'demo has a multi-point area');
  const zones = g.zones.map((z) => ({ ...z }));
  assert.ok(demoBots.every(Boolean), 'demo bots are present');
  for (const bot of demoBots) {
    bot.show = 1;
    const withBot = dynamicMeshes(g, 'ov', [9, 5]).opaque.count;
    bot.show = 0;
    assert.ok(dynamicMeshes(g, 'ov', [9, 5]).opaque.count < withBot, 'visible bot contributes to the scene');
  }
  let carriedSeen = false, conePlaced = false, coneCollected = false, skidSeen = false, skidCleaned = false, inspected = false, tapeWorking = false, tapeCompleted = false;
  const coneIds = new Set(), marks = new Map(), conedZones = new Set(), movedConed = new Set(), staged = new Set(), returned = new Set();
  let chase = { heading: g.fl.a, eye2: null, tilt: CHASE_TILT }, previousEye = null;
  for (let i = 0; i < 60 * 200; i++) {
    step(1 / 60);
    assert.deepEqual(g.zones, zones, 'drop-zone definitions remain fixed');
    for (const stack of g.stacks) {
      if (stack.x > 6 && stack.x < 12 && stack.y < 10) staged.add(stack.layers[0]);
      if (staged.has(stack.layers[0]) && zones.some((z) => Math.hypot(z.x - stack.x, z.y - stack.y) < 0.05 && z.color === stack.layers[0] && z.count === stack.layers.length)) returned.add(stack.layers[0]);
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
    if (g.inspector.seen.length) inspected = true;
    if (g.tapeBot.show > 0 && g.tapeBot.task) tapeWorking = true;
    if (g.tapes.some((t) => t.posts.every(Boolean) && t.edges.every((edge, i) => edge || t.wallSides[i] !== null))) tapeCompleted = true;
    for (const key of conedZones) {
      const [x, y] = key.split(',').map(Number);
      if (!g.stacks.some((s) => Math.hypot(s.x - x, s.y - y) < 0.5)) movedConed.add(key);
    }
    const f = g.fl, c = toWorld(f, (FL.back + FL.front) / 2, 0);
    const body = rectPoly(c.x, c.y, (FL.front - FL.back) / 2, FL.halfW, f.a);
    assert.equal(layers(), 8, 'no box lost');
    if (g.H > 0) assert.ok(g.stacks.every((s) => s.dropFrom == null || g.hf <= s.dropFrom + 1e-3), 'a placed stack rises with the forks');
    assert.ok(Math.abs(f.steer) <= FL.maxSteer + 1e-9, 'steering within lock');
    const shapes = [body];
    if (g.carried) { carriedSeen = true; const k = toWorld(f, FL.carryX, 0); shapes.push(rectPoly(k.x, k.y, 0.5, 0.5, f.a)); }
    for (const p of shapes) {
      assert.ok(!g.walls.some((w) => sat(p, w.poly)), 'demo hits a wall');
      assert.ok(!g.stacks.some((s) => sat(p, rectPoly(s.x, s.y, 0.5, 0.5))), 'demo hits a stack');
      assert.ok(!demoBots.some((b) => b.show === 1 && sat(p, rectPoly(b.x, b.y, 0.3, 0.3))), 'demo hits a bot');
    }
  }
  assert.ok(skidSeen && skidCleaned, 'forklift leaves skid marks and cleaner removes them');
  assert.ok(inspected && conePlaced && coneCollected, 'bots inspect stacks and place and collect cones');
  assert.ok(tapeWorking && tapeCompleted, 'tape bot marks the completed multi-point area');
  assert.ok(movedConed.size > 0, 'forklift moves a coned-off stack');
  assert.deepEqual([...staged].sort(), [0, 2, 3], 'all three stacks reach the central staging area');
  assert.deepEqual([...returned].sort(), [0, 2, 3], 'each staged stack returns to its matching drop zone');
  assert.ok(carriedSeen, 'demo carries stacks');
  assert.ok(g.stacks.length === 5 || g.carried, 'stacks conserved');
  console.log('splash demo ok');
}


console.log('demo tests passed');
