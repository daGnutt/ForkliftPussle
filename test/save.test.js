import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { generateLevel, parseSeed, isReachable } from '../js/level.js';
import { pointRectDist } from '../js/geom.js';
import { FL, toLocal, toWorld, maxSteerFor } from '../js/forklift.js';
import { reverseLight, REV_RADIUS } from '../js/revlight.js';
import { serializeGame, deserializeGame, encodeState, decodeState, serializeEndless, deserializeEndless, slimSaveForStorage, writeSaveToStorage, slimStoredSaves, stripVerifiedPhotoScenes, verifiedSceneKey, photoSceneSlots, SAVE_STORAGE_BUDGET } from '../js/savestate.js';
import { createStateHistory } from '../js/state-history.js';
import { chaseOrbit } from '../js/gl/camera.js';
import { chaseDrift, povCamera, overviewCamera, chaseCamera, chaseRig, chaseTiles, chaseZoom, clearChaseTilt, groundFootprint, CHASE_TILT } from '../js/gl/camera.js';
import { staticMeshes, dynamicMeshes } from '../js/gl/scene.js';
import { projectPoint } from '../js/gl/mat.js';
import { setThemeMode } from '../js/theme.js';
import { laneAt, scaleCleaners, stackSig } from '../js/bot.js';
import { createDemo } from '../js/demo.js';
import { createHost } from '../js/net/host.js';
import { createGuest } from '../js/net/guest.js';
import { createPredictor } from '../js/net/predict.js';
import { applySnapshot, createInterpolator, snapshot } from '../js/net/protocol.js';
import { rectPoly, sat, FORK_CLEARANCE } from '../js/geom.js';
import { TRUCK_BONUS, lorryHonks, newEndless, stepEndless, endEndless, rampDecals, truckRoofs, numberRects, dockWaits, truckGeom, unloadRate, interval, endlessScore, animatedDoors } from '../js/endless.js';
import { newGame, update, addTruck, removeTruck, truckView, isGhost, ghostBetween, forkUp, forkDown, stackInZone, isParked, isFinished, score, maxScore, lostBreakdown, zoneWonky, zoneDone, zonePoints, zoneLabelPos, stackZ, wonkyStack, fallView } from '../js/game.js';

import { NONE, pts, run, faceStack, flatWorld, driveUntil } from './common.js';
import { ensurePhotoRun } from '../js/photoreel.js';

// Browser checkpoints discard short attempts; daily saves retain their single-attempt protection.
{
  const source = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  const save = source.match(/function saveState\(\) \{[\s\S]*?\n\}/)[0];
  const load = source.match(/function loadSaved\(\) \{[\s\S]*?\n\}/)[0];
  const minTime = source.match(/const MIN_SAVE_TIME = \d+;/)[0];
  for (const endless of [false, true]) {
    const key = endless ? 'forklift-endless-state' : 'forklift-state';
    const game = endless ? newEndless(1) : newGame(1, 1);
    const data = new Map([[key, 'stale checkpoint']]);
    const context = {
      game, mp: null, seedText: '', ENDLESS_KEY: 'forklift-endless-state',
      localStorage: { setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k) },
      serializeGame, serializeEndless, writeSaveToStorage, slimStoredSaves,
      photoArchive: { verifiedSceneKeys: new Set() },
    };
    runInNewContext(`${minTime}\n${save}`, context);
    game.time = 9.99;
    context.saveState();
    assert.equal(data.has(key), false, 'a short attempt clears the previous checkpoint');
    game.time = 10;
    context.saveState();
    assert.equal(JSON.parse(data.get(key)).state.time, 10, 'exactly ten seconds is saved');
    game.time = 20;
    context.mp = { role: 'host' };
    context.saveState();
    assert.equal(JSON.parse(data.get(key)).state.time, 10, 'online parties never overwrite solo checkpoints');
  }
  let dailySaves = 0;
  const dailyContext = { game: { daily: '2026-12-08', time: 0 }, mp: null, dailySaveFailed: false, localStorage: {}, photoArchive: { verifiedSceneKeys: new Set() }, saveDaily() { dailySaves++; } };
  runInNewContext(`${minTime}\n${save}\nsaveState();`, dailyContext);
  assert.equal(dailySaves, 1, 'daily attempts save immediately');

  for (const time of [0, 9.99, 10, 30]) {
    let restored = false, removed = false;
    const context = {
      game: { time: 0 }, level: 1, seed: 1, hard: false, waitingForInput: false,
      localStorage: {
        getItem: () => JSON.stringify({ level: 1, seed: 1, hard: false, state: { time } }),
        removeItem() { removed = true; },
      },
      deserializeGame(data) { restored = true; return { time: data.state.time }; },
    };
    runInNewContext(`${minTime}\n${load}\nloadSaved();`, context);
    assert.equal(restored, time >= 10, 'only established normal checkpoints resume');
    assert.equal(removed, time < 10, 'legacy short checkpoints are removed');
    assert.equal(context.waitingForInput, time >= 10, 'restored solo levels still wait for input');
  }
  const loadEndless = source.match(/function loadEndless\(fresh = false\) \{[\s\S]*?\n\}/)[0];
  for (const time of [9.99, 10]) {
    const context = {
      game: {}, mp: null, stateHistory: null, easyOpt: { checked: true }, hard: false,
      recordOpen: false, recorded: false, manualEnd: false, splashOn: true,
      waitingForInput: false, gameplayInputSeen: false, seed: 1, ENDLESS_KEY: 'forklift-endless-state',
      localStorage: { getItem: () => JSON.stringify({ seed: 1, hard: false, state: { time } }) },
      deserializeEndless: (data) => ({ time: data.state.time, seed: 1, endless: {} }), newEndless: () => ({ time: 0, seed: 1, endless: {} }),
      partyGameChanged() {}, refreshBest() {}, saveState() {}, doneSet: () => new Set(), ensurePhotoRun,
      photoArchive: { reattachGame() {} },
      doneZones: null, hitCount: 0, bonkCount: 0, otherBonks: new Map(), otherH: new Map(),
    };
    runInNewContext(`${minTime}\n${loadEndless}\nloadEndless();`, context);
    assert.equal(context.game.time, time >= 10 ? time : 0, 'short endless checkpoints start a fresh run');
    assert.equal(context.waitingForInput, time >= 10);
    assert.match(context.game.photoRunId, /^(legacy:)?endless:/, 'endless load carries a photo run id');
  }
}

// Extra cleaner state survives normal and endless saves and reaches multiplayer guests.
{
  for (const endless of [false, true]) {
    const g = endless ? newEndless(7) : newGame(3, 7);
    g.skidMarks = Array.from({ length: 401 }, (_, i) => ({ id: `m${i}`, x: 4, y: 4, a: 0, left: 1 }));
    scaleCleaners(g);
    Object.assign(g.extraCleaners[0], { show: 0.5, mode: 'out', leaving: true, enabled: false });
    const data = endless ? serializeEndless(g) : serializeGame(g);
    const restored = endless ? deserializeEndless(data) : deserializeGame(data);
    assert.deepEqual(restored.extraCleaners, g.extraCleaners);
    const guest = endless ? newEndless(7) : newGame(3, 7);
    applySnapshot(guest, structuredClone(snapshot(g)));
    assert.deepEqual(guest.extraCleaners, g.extraCleaners);
    data.state.extraCleaners[0].enabled = 'yes';
    assert.throws(() => endless ? deserializeEndless(data) : deserializeGame(data), /Corrupt state/);
  }
}

// Saves from when bot activity levels existed load fine: the saved level
// and per-bot calm-home flags are dropped, bots run at the old Normal.
{
  for (const endless of [false, true]) {
    const g = endless ? newEndless(7) : newGame(4, 0);
    const data = endless ? serializeEndless(g) : serializeGame(g);
    data.state.botLevel = 'minimal';
    data.state.calmBots = true;
    data.state.bot.calmHome = true;
    data.state.coneBot.calmHome = true;
    const restored = endless ? deserializeEndless(JSON.parse(JSON.stringify(data)))
      : deserializeGame(JSON.parse(JSON.stringify(data)));
    assert.equal(restored.botLevel, undefined, 'saved bot level is dropped');
    assert.equal(restored.calmBots, undefined);
    assert.equal(restored.bot.calmHome, undefined, 'saved calm-home flag is dropped');
    assert.equal(restored.coneBot.calmHome, undefined);
  }
}

// Restored legacy recovery routes that head away from the job are replanned.
{
  for (const endless of [false, true]) {
    const g = endless ? newEndless(7) : newGame(3, 7);
    Object.assign(g.bot, { x: 9, y: 9, show: 1, mode: 'out', state: 'going-to-work',
      goal: { x: 30, y: 20 }, stuckCount: 1, recoveryUntil: 100,
      path: [{ x: 8, y: 8 }, { x: 0.375, y: 0.375 }], passing: { x: 8, y: 8 }, repath: 1e9 });
    Object.assign(g.inspector, { x: 9, y: 9, show: 1, mode: 'out', state: 'going-to-work',
      goal: { x: 12, y: 12 }, stuckCount: 1, recoveryUntil: 100, path: [{ x: 12, y: 12 }], repath: 1e9 });
    const data = endless ? serializeEndless(g) : serializeGame(g);
    const restored = endless ? deserializeEndless(data) : deserializeGame(data);
    assert.deepEqual(restored.bot.path, []);
    assert.equal(restored.bot.passing, null);
    assert.equal(restored.bot.repath, 0);
    assert.deepEqual(restored.inspector.path, [{ x: 12, y: 12 }], 'a route toward its goal is preserved');
  }
}

// A barrel's player-contact history is saved and synced with the barrel.
{
  const g = newGame(4, 0), stack = g.stacks.find((s) => s.pen.some((p) => p.barrelPart === 'base'));
  const base = stack.pen.find((p) => p.barrelPart === 'base');
  base.playerTouched = true;
  const saved = serializeGame(g);
  const restored = deserializeGame(saved);
  assert.equal(restored.stacks.flatMap((s) => s.pen).find((p) => p.barrelId === base.barrelId && p.barrelPart === 'base').playerTouched, true);
  const guest = newGame(4, 0);
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(g))));
  assert.equal(guest.stacks.flatMap((s) => s.pen).find((p) => p.barrelId === base.barrelId && p.barrelPart === 'base').playerTouched, true);
  const index = stack.pen.indexOf(base);
  g.carried = stack.layers.splice(index);
  g.carriedPen = stack.pen.splice(index);
  g.carriedRots = stack.rots.splice(index);
  g.carriedOffs = stack.offs.splice(index);
  if (!stack.layers.length) g.stacks.splice(g.stacks.indexOf(stack), 1);
  g.H = 1; g.hy = 1;
  assert.equal(deserializeGame(serializeGame(g)).carriedPen[0].playerTouched, true, 'the history survives saving while carried');
  const invalid = serializeGame(g);
  invalid.state.carriedPen[0].playerTouched = 'yes';
  assert.throws(() => deserializeGame(invalid), /Corrupt state/);
}

// Old saves keep active bots but relocate bots in the old hatch and replan their routes.
{
  for (const endless of [false, true]) {
    const g = endless ? newEndless(7) : newGame(3, 7);
    const data = endless ? serializeEndless(g) : serializeGame(g);
    delete data.hatchVersion;
    Object.assign(data.state.bot, { x: -5, y: -5, show: 0.5, leaving: true, path: [{ x: -5, y: -5 }], repath: 10 });
    Object.assign(data.state.inspector, { x: 5, y: 6, show: 1, path: [{ x: -5, y: -5 }], repath: 10 });
    const restored = endless ? deserializeEndless(data) : deserializeGame(data);
    assert.deepEqual({ x: restored.bot.x, y: restored.bot.y }, laneAt(restored.hatch, 0.5));
    assert.equal(restored.bot.a, restored.hatch.a + Math.PI);
    assert.deepEqual([restored.inspector.x, restored.inspector.y], [5, 6], 'active bots remain in place');
    assert.deepEqual(restored.inspector.path, []);
    assert.equal(restored.inspector.repath, 0);
  }
}

// Restoring a legacy station retains its location and rebuilds the matching mast collision.
{
  const g = newGame(74, 0), data = serializeGame(g);
  const old = { x: 26.25, y: 3.25, on: false, acc: 0, ang: 0, dropA: null,
    mast: { x: 26.07, y: 2.02, w: 0.36, h: 0.36 } };
  data.state.repair = old;
  const restored = deserializeGame(data), walls = restored.walls.filter((wall) => wall.mast);
  assert.deepEqual(restored.repair, old, 'existing stations are not moved underneath saved cargo');
  assert.equal(walls.length, 1, 'there is exactly one repair mast collision');
  for (const key of ['x', 'y', 'w', 'h']) assert.equal(walls[0][key], old.mast[key], `mast ${key} matches saved station`);
  assert.deepEqual(deserializeGame(serializeGame(restored)).repair, old, 'the legacy position remains stable across saves');
  const guest = newGame(74, 0), version = guest.layoutVersion || 0;
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(restored))));
  assert.deepEqual(guest.repair, old, 'a guest sees the saved station');
  assert.deepEqual(guest.hatch, restored.hatch, 'a guest sees the host hatch');
  assert.ok(guest.layoutVersion > version, 'changed mast invalidates static meshes');
  const guestMast = guest.walls.filter((wall) => wall.mast);
  assert.equal(guestMast.length, 1);
  for (const key of ['x', 'y', 'w', 'h']) assert.equal(guestMast[0][key], old.mast[key], `guest mast ${key} matches host`);
  const updatedVersion = guest.layoutVersion;
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(restored))));
  assert.equal(guest.layoutVersion, updatedVersion, 'unchanged snapshots retain static meshes');
}

// Rolling history is detached, bounded and based on active simulation time.
{
  for (const endless of [false, true]) {
    const g = endless ? newEndless(7) : newGame(3, 7);
    const history = createStateHistory();
    const snap = () => endless ? serializeEndless(g) : serializeGame(g, 'seed');
    let calls = 0;
    for (let i = 0; i < 600; i++) {
      g.fl.x = i / 120;
      history.step(1 / 120, () => { calls++; return snap(); });
    }
    const saved = history.earlier();
    assert.ok(saved, 'five seconds of active time makes a snapshot available');
    const oldX = saved.state.fl.x;
    g.fl.x = 100;
    assert.equal(saved.state.fl.x, oldX, 'later changes do not mutate a snapshot');
    const restored = endless ? deserializeEndless(saved) : deserializeGame(saved);
    assert.equal(restored.fl.x, oldX, 'historical save remains importable');
    assert.ok(calls <= 52, 'snapshot cadence is approximately ten per second');
    const frozen = history.earlier();
    assert.equal(history.earlier(), frozen, 'without simulation steps history does not advance');
    for (let i = 0; i < 240; i++) { g.fl.x = 5 + i / 120; history.step(1 / 120, snap); }
    assert.ok(Math.abs(history.earlier().state.fl.x - 2) < 0.15, 'export is about five active seconds old');
    history.clear();
    assert.equal(history.earlier(), null, 'reset discards prior snapshots');
  }
  const history = createStateHistory();
  for (let i = 0; i < 599; i++) history.step(1 / 120, () => ({}));
  assert.equal(history.earlier(), null, 'short histories are unavailable');
}

// Save / restore a level in progress through JSON (localStorage and export/import).
{
  const g = newGame(3, 7, true);
  run(g, { up: true }, 1.5);
  run(g, { left: true, up: true }, 1);
  forkUp(g);
  g.cones = [{ id: 'cone-a', goalId: 'spill:a:0', x: 2, y: 3, a: 0.2, tipped: true, squished: false }];
  g.tapes = [{ key: '0:1,2,3,4', color: 0, x: 1, y: 2, w: 3, h: 4, sig: 'sig-a', broken: true }];
  g.skidMarks = [{ id: 'skid:test', x: 3, y: 4, a: 0.2, left: 0.5 }];
  g.inspections.checkedAreas = [{ key: '0:1,2,3,4', sig: 'sig-a', complete: false }];
  g.inspections.seen = ['2,3,0'];
  g.inspections.sigs = { '2,3,0': 'stack-sig' };
  g.coneBot.carried = { id: 'cone-b', goalId: 'spill:b:1', x: 4, y: 5, a: 0, tipped: false, squished: false };
  const json = JSON.stringify(serializeGame(g, 'abc'));
  const r = deserializeGame(JSON.parse(json));
  assert.deepEqual(r.cones, g.cones, 'cone condition and targets survive saves');
  assert.deepEqual(r.tapes, g.tapes, 'tape condition and geometry survive saves');
  assert.deepEqual(r.skidMarks, g.skidMarks, 'partly cleaned skid marks survive saves');
  const withDrop = JSON.parse(json);
  withDrop.state.dropH = 1 + FORK_CLEARANCE;
  assert.equal(deserializeGame(withDrop).dropH, withDrop.state.dropH, 'drop height survives saves');
  withDrop.state.dropH = -1;
  assert.throws(() => deserializeGame(withDrop), /Corrupt state/, 'invalid drop height is rejected');
  const legacySkids = JSON.parse(json);
  delete legacySkids.state.skidMarks; legacySkids.state.bot = null;
  const restoredLegacy = deserializeGame(legacySkids);
  assert.deepEqual(restoredLegacy.skidMarks, []);
  assert.ok(restoredLegacy.bot, 'legacy saves without a cleaner get one');
  const corruptSkid = JSON.parse(json);
  corruptSkid.state.skidMarks[0].left = -1;
  assert.throws(() => deserializeGame(corruptSkid), /Corrupt state/);
  assert.deepEqual(r.inspections.checkedAreas, g.inspections.checkedAreas, 'level inspection state survives saves');
  assert.deepEqual(r.inspections.seen, g.inspections.seen, 'individual scan status survives saves');
  assert.deepEqual(r.inspections.sigs, g.inspections.sigs, 'individual scan fingerprints survive saves');
  assert.deepEqual(r.coneBot.carried, g.coneBot.carried, 'legacy carried-cone state survives loading');
  const legacyHard = JSON.parse(json);
  delete legacyHard.hardPhysicsVersion;
  assert.deepEqual(deserializeGame(legacyHard).stacks, g.stacks, 'legacy hard-mode geometry converts without discarding cargo');
  assert.throws(() => deserializeGame({ ...legacyHard, hardPhysicsVersion: 999 }), /normal-mode physics is no longer compatible/);
  const legacyEasy = serializeGame(newGame(3, 7));
  delete legacyEasy.hardPhysicsVersion;
  assert.equal(deserializeGame(legacyEasy).hard, false, 'easy-mode saves need no physics version');
  const endlessHard = serializeEndless(newEndless(7, true));
  delete endlessHard.hardPhysicsVersion;
  assert.equal(deserializeEndless(endlessHard).hard, true, 'legacy endless hard-mode geometry remains loadable');
  assert.throws(() => deserializeEndless({ ...endlessHard, hardPhysicsVersion: 999 }), /normal-mode physics is no longer compatible/);
  assert.equal(r.level, 3);
  assert.equal(r.seed, 7);
  assert.equal(r.hard, true);
  assert.deepEqual(r.fl, g.fl);
  assert.deepEqual(r.stacks, g.stacks);
  assert.equal(r.H, g.H);
  assert.equal(r.time, g.time);
  assert.equal(r.walls.length, g.walls.length);
  const c = newGame(3, 7, true);
  c.fl.x = c.stacks[0].x - 2.5; c.fl.y = c.stacks[0].y; c.fl.a = 0;
  c.carried = c.stacks.splice(0, 1)[0].layers;
  c.carriedRots = c.carried.map(() => 0); c.carriedPen = c.carried.map(() => ({ crash: 0, sq: 0 })); c.carriedOffs = c.carried.map(() => ({ x: 0, y: 0 }));
  Object.assign(c.carriedPen[0], { crash: 5, reportedDamage: true, reportedWonky: true });
  Object.assign(c.stacks[0].pen[0], { crash: 3, reportedDamage: true });
  c.inspections.seen = ['2,3,0'];
  c.inspections.sigs = { '2,3,0': 'stack-sig' };
  c.inspections.photos = { '2,3,0': { ok: true } };
  c.inspections.areaPhotos = { area: { frameArea: { w: 4, h: 2, layers: 3 } } };
  c.H = 1;
  c.hy = 1.4 + FORK_CLEARANCE;
  c.hf = c.hy;
  const oldCarried = serializeGame(c);
  delete oldCarried.hardPhysicsVersion;
  oldCarried.state.hy -= FORK_CLEARANCE;
  const converted = deserializeGame(oldCarried);
  assert.equal(converted.carriedPen[0].reportedDamage, true, 'carried damage knowledge survives saves');
  assert.equal(converted.carriedPen[0].reportedWonky, true, 'carried wonkiness knowledge survives saves');
  assert.equal(converted.stacks[0].pen[0].reportedDamage, true, 'floor damage knowledge survives saves');
  assert.ok(Math.abs(converted.hy - c.hy) < 1e-9, 'legacy carried-load height converts to physical tine height');
  assert.equal(converted.hf, c.hf, 'legacy drawing height is unchanged');
  const previousPhysics = serializeGame(c);
  previousPhysics.hardPhysicsVersion = 2;
  assert.equal(deserializeGame(previousPhysics).hy, c.hy, 'version 2 already stores physical tine height');
  previousPhysics.hardPhysicsVersion = 3;
  assert.equal(deserializeGame(previousPhysics).hy, c.hy, 'version 3 saves remain loadable');
  previousPhysics.hardPhysicsVersion = 4;
  assert.equal(deserializeGame(previousPhysics).hy, c.hy, 'version 4 saves remain loadable');
  previousPhysics.hardPhysicsVersion = 5;
  assert.equal(deserializeGame(previousPhysics).hy, c.hy, 'version 5 saves remain loadable');
  previousPhysics.hardPhysicsVersion = 6;
  assert.equal(deserializeGame(previousPhysics).hy, c.hy, 'version 6 saves remain loadable');
  endlessHard.hardPhysicsVersion = 2;
  assert.equal(deserializeEndless(endlessHard).hard, true, 'version 2 endless saves remain loadable');
  endlessHard.hardPhysicsVersion = 3;
  assert.equal(deserializeEndless(endlessHard).hard, true, 'version 3 endless saves remain loadable');
  endlessHard.hardPhysicsVersion = 4;
  assert.equal(deserializeEndless(endlessHard).hard, true, 'version 4 endless saves remain loadable');
  endlessHard.hardPhysicsVersion = 5;
  assert.equal(deserializeEndless(endlessHard).hard, true, 'version 5 endless saves remain loadable');
  endlessHard.hardPhysicsVersion = 6;
  assert.equal(deserializeEndless(endlessHard).hard, true, 'version 6 endless saves remain loadable');
  assert.deepEqual(deserializeGame(JSON.parse(JSON.stringify(serializeGame(c)))).carried, c.carried, 'carried stack restores');
  assert.deepEqual(deserializeGame(JSON.parse(JSON.stringify(serializeGame(c)))).inspections, c.inspections, 'level inspection records survive saves independently of carried boxes');
  const cGuest = newGame(3, 7, true);
  c.cones = [{ id: 'net-cone', goalId: 'stack:zone:0', x: 2, y: 3, a: 0, tipped: false, squished: false }];
  c.tapes = [{ key: 'net-area', color: 0, x: 1, y: 1, w: 2, h: 2, sig: '', broken: true,
    posts: [true, true, false, false], edges: [true, false, false, false], wallSides: [null, 3.2, null, null],
    postPoints: [null, { x: 3.4, y: 1 }, null, null] }];
  c.tapeBot.tapeJob = { key: 'net-area', edge: 1, from: 1, to: 2, phase: 'draw' };
  c.inspections.checkedAreas = [{ key: 'net-area', sig: 'net', complete: true }];
  c.inspections.seen = ['2,3,0'];
  c.inspections.sigs = { '2,3,0': 'stack-sig' };
  const tapeSave = serializeGame(c);
  const restoredTape = deserializeGame(JSON.parse(JSON.stringify(tapeSave)));
  assert.deepEqual(restoredTape.tapes, c.tapes, 'partially installed tape survives saving');
  assert.deepEqual(restoredTape.tapeBot.tapeJob, c.tapeBot.tapeJob, 'the current deployment survives saving');
  const badTape = JSON.parse(JSON.stringify(tapeSave));
  badTape.state.tapes[0].edges = [true];
  assert.throws(() => deserializeGame(badTape), /Corrupt state/, 'malformed tape state is rejected');
  const badPostPoint = JSON.parse(JSON.stringify(tapeSave));
  badPostPoint.state.tapes[0].postPoints[1].x = '3.4';
  assert.throws(() => deserializeGame(badPostPoint), /Corrupt state/, 'malformed relocated tape post is rejected');
  applySnapshot(cGuest, JSON.parse(JSON.stringify(snapshot(c))));
  assert.equal(cGuest.trucks[0].carriedPen[0].reportedDamage, true, 'carried findings sync to guests');
  assert.equal(cGuest.stacks[0].pen[0].reportedDamage, true, 'floor findings sync to guests');
  assert.deepEqual(cGuest.cones, c.cones, 'cones sync to party guests');
  assert.deepEqual(cGuest.tapes, c.tapes, 'tape syncs to party guests');
  assert.deepEqual(cGuest.tapeBot.tapeJob, c.tapeBot.tapeJob, 'deployment syncs to party guests');
  assert.deepEqual(cGuest.inspections.checkedAreas, c.inspections.checkedAreas, 'level inspection state syncs');
  assert.deepEqual(cGuest.inspections.seen, c.inspections.seen, 'individual scan status syncs');
  assert.deepEqual(cGuest.inspections.sigs, c.inspections.sigs, 'individual scan fingerprints sync');
  assert.deepEqual(cGuest.inspections.photos, c.inspections.photos, 'photos sync independently of the inspector');
  const legacyInspection = serializeGame(newGame(3, 7));
  delete legacyInspection.inspectionVersion;
  delete legacyInspection.state.inspections;
  const oldStack = legacyInspection.state.stacks[0], oldZone = newGame(3, 7, true).zones[0];
  oldStack.x = oldZone.x; oldStack.y = oldZone.y;
  const key = `${oldZone.x},${oldZone.y},${oldZone.color}`;
  legacyInspection.state.inspector.seen = [key];
  legacyInspection.state.inspector.sigs = { [key]: stackSig(oldStack) };
  const legacyRestored = deserializeGame(legacyInspection);
  assert.deepEqual(legacyRestored.inspections.seen, [key], 'legacy inspector records migrate to level inspection state');
  assert.ok(legacyRestored.stacks[0].pen.every((p) => p.inspected === undefined), 'inspection is not restored onto stack boxes');
  oldStack.touched = true;
  assert.ok(deserializeGame(legacyInspection).stacks[0].pen.every((p) => p.inspected === undefined), 'legacy touched stacks do not restore box inspection fields');
  const oldPlacement = serializeGame(newGame(3, 7, true));
  delete oldPlacement.state.inspections;
  oldPlacement.inspectionVersion = 1;
  oldPlacement.state.stacks[0].pen.forEach((p) => { p.inspected = true; });
  oldPlacement.state.inspector.seen = [key];
  oldPlacement.state.inspector.sigs = { [key]: stackSig(oldPlacement.state.stacks[0]) };
  oldPlacement.state.inspector.photos = { [key]: { pens: [{ shift: 10 }] } };
  oldPlacement.state.photo = { layers: [0], pens: [{ shift: 10 }], rots: [0], offs: [{ x: 0, y: 0 }], at: { x: 0, y: 0 } };
  const recheck = deserializeGame(oldPlacement);
  assert.deepEqual(recheck.inspections.seen, [], 'old hard-mode placement reports must be rechecked');
  assert.equal(recheck.photo, null, 'the obsolete placement photo is hidden');
  assert.ok(recheck.stacks[0].pen.every((p) => p.inspected === undefined), 'old placement badges are not retained on boxes');
  const priorInspection = serializeGame(newGame(3, 7, true));
  delete priorInspection.state.inspections;
  priorInspection.inspectionVersion = 2;
  priorInspection.state.inspector.seen = [key];
  priorInspection.state.inspector.sigs = { [key]: 'valid-fingerprint' };
  priorInspection.state.inspector.photos = { [key]: { ok: true, pens: [{ shift: 0 }] } };
  const migratedInspection = deserializeGame(priorInspection);
  assert.deepEqual(migratedInspection.inspections.seen, [key], 'current legacy inspection history migrates without being discarded');
  assert.deepEqual(migratedInspection.inspections.photos[key], priorInspection.state.inspector.photos[key]);
  const oldFindings = serializeGame(newGame(3, 7, true));
  oldFindings.inspectionVersion = 3;
  const oldBox = oldFindings.state.stacks[0], zone = newGame(3, 7, true).zones[0];
  oldBox.x = zone.x; oldBox.y = zone.y;
  oldBox.pen[0].crash = 5; oldBox.pen[0].sq = 5;
  const zoneKey = `${zone.x},${zone.y},${zone.color}`;
  oldFindings.state.inspections.seen = [zoneKey];
  oldFindings.state.inspections.sigs = { [zoneKey]: stackSig(oldBox) };
  oldFindings.state.inspections.photos = { [zoneKey]: { ok: false, pens: oldBox.pen.map((p) => ({ ...p, shift: 0 })) } };
  const migratedBox = deserializeGame(oldFindings).stacks[0].pen[0];
  assert.equal(migratedBox.reportedDamage, true, 'current legacy photos restore known damage');
  assert.equal(migratedBox.reportedWonky, true, 'current legacy photos restore known wonkiness');
  oldBox.touched = true;
  assert.equal(deserializeGame(oldFindings).stacks[0].pen[0].reportedDamage, undefined, 'stale photos do not reveal damage');
  const touchedSave = serializeGame(newGame(3, 7, true));
  touchedSave.state.stacks[0].touched = true;
  touchedSave.state.stacks[0].pen.forEach((p) => { p.inspected = true; });
  assert.ok(deserializeGame(touchedSave).stacks[0].pen.every((p) => p.inspected === undefined), 'saved stacks do not carry inspection fields');
  run(g, { up: true }, 1);
  run(r, { up: true }, 1);
  assert.deepEqual(r.fl, g.fl);
  assert.throws(() => deserializeGame({ version: 99 }));
  assert.throws(() => deserializeGame({ ...JSON.parse(json), level: 4 }));
  const legacy = JSON.parse(json); delete legacy.layoutVersion;
  assert.throws(() => deserializeGame(legacy), /layout is no longer compatible/, 'old wide-box layouts cannot restore onto changed targets');
  assert.throws(() => deserializeGame({ ...JSON.parse(json), layoutVersion: 3 }), /layout is no longer compatible/, 'old barrel zones cannot restore onto the updated layout');
  const early = serializeGame(newGame(2)); delete early.layoutVersion;
  assert.throws(() => deserializeGame(early), /layout is no longer compatible/, 'old early layouts may also have changed');
  assert.throws(() => deserializeGame({ ...early, layoutVersion: 4 }), /layout is no longer compatible/, 'old layouts cannot restore onto regenerated levels');
  assert.throws(() => deserializeGame({ ...early, layoutVersion: 999 }), /layout is no longer compatible/, 'unknown layout versions are rejected');
  assert.throws(() => deserializeGame({ ...JSON.parse(json), state: { ...JSON.parse(json).state, fl: null } }));
  const cs = JSON.parse(JSON.stringify(serializeGame(c)));
  assert.throws(() => deserializeGame({ ...cs, state: { ...cs.state, carriedRots: [] } }), 'carried rots length');
  assert.throws(() => deserializeGame({ ...cs, state: { ...cs.state, carriedOffs: [null] } }), 'carried offs type');
  assert.throws(() => deserializeGame({ ...cs, state: { ...cs.state, carriedPen: [{ crash: 'x', sq: 0 }] } }), 'carried pen type');
  const bad = JSON.parse(json); bad.state.stacks[0].rots = [];
  assert.throws(() => deserializeGame(bad), 'stack rots length');
  const snap = serializeGame(r, 'abc');
  const enc = await encodeState(snap);
  assert.match(enc, /^[A-Za-z0-9+/]+=*$/);
  assert.ok(enc.length < JSON.stringify(snap).length * 0.6, 'compressed');
  assert.deepEqual(await decodeState(enc), snap);
  assert.deepEqual(await decodeState(JSON.stringify(snap)), snap);
  const gzip = await encodeState(snap, 'gzip');
  assert.deepEqual(await decodeState(JSON.stringify({ encoding: 'gzip', data: gzip })), snap);
  await assert.rejects(decodeState('{"encoding":"gzip","data":null}'), /Invalid compressed state/);
  await assert.rejects(decodeState('{"encoding":"gzip","data":"invalid"}'));
  const hitG = newGame(3);
  hitG.clock = 300; hitG.stacks[0].hitAt = 299.9;
  const hitR = deserializeGame(JSON.parse(JSON.stringify(serializeGame(hitG))));
  assert.ok(hitR.clock - hitR.stacks[0].hitAt >= 0, 'crash cooldown does not outlive a reload');
  hitG.oil.push({ id: 'barrel:1:0', barrelId: 'barrel:1', seq: 0, x: 4, y: 5, anchorX: 3.8, anchorY: 4.9, r: 0.2, leaking: true });
  assert.deepEqual(deserializeGame(JSON.parse(JSON.stringify(serializeGame(hitG)))).oil, hitG.oil, 'oil spills survive save and restore');
  const guest = newGame(3);
  applySnapshot(guest, snapshot(hitG));
  assert.deepEqual(guest.oil, hitG.oil, 'oil spills sync to multiplayer guests');
  const leaking = newGame(3);
  leaking.fl.speed = 0;
  const barrel = leaking.stacks.find((s) => s.pen?.some((p) => p.barrelPart === 'base'));
  const base = barrel.pen.find((p) => p.barrelPart === 'base');
  base.crash = 1;
  base.oilDropped = 49;
  base.oilFraction = 0.9;
  const resumed = deserializeGame(JSON.parse(JSON.stringify(serializeGame(leaking))));
  applySnapshot(guest, snapshot(leaking));
  const resumedBase = resumed.stacks.find((s) => s.pen.some((p) => p.barrelId === base.barrelId)).pen.find((p) => p.barrelPart === 'base');
  const guestBase = guest.stacks.find((s) => s.pen.some((p) => p.barrelId === base.barrelId)).pen.find((p) => p.barrelPart === 'base');
  assert.equal(guestBase.oilDropped, 49, 'multiplayer preserves the consumed oil supply');
  assert.equal(guestBase.oilFraction, 0.9, 'multiplayer preserves drop timing');
  resumed.bot = null; // keep the cleaning bot from mopping the spill during the check
  run(resumed, NONE, 1);
  assert.equal(resumedBase.oilDropped, 50, 'saving preserves fractional progress to the last drop');
  assert.equal(resumed.oil[0].drops, 1, 'reloading does not refill the barrel');
  run(resumed, NONE, 10);
  assert.equal(resumed.oil[0].drops, 1, 'a restored empty barrel remains empty');
  const corruptOil = serializeGame(leaking);
  corruptOil.state.stacks.find((s) => s.pen.some((p) => p.barrelPart === 'base')).pen.find((p) => p.barrelPart === 'base').oilDropped = -1;
  assert.throws(() => deserializeGame(corruptOil), /Corrupt state/, 'negative consumption is rejected');
  console.log('savestate ok');
}

// Service worker precache lists every module, so the offline PWA has the whole game.
{
  const { readFileSync, readdirSync } = await import('node:fs');
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  const root = new URL('../js/', import.meta.url);
  const mods = readdirSync(root, { recursive: true }).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3).replaceAll('\\', '/'));
  const missing = mods.filter((m) => !sw.includes(`'${m}'`));
  assert.deepEqual(missing, [], 'modules missing from sw.js CORE');
  console.log('sw precache ok');
}

// Saves from before the bot state machine load with legacy fields dropped and the bots loitering.
{
  const g = newGame(3, 0), data = serializeGame(g);
  Object.assign(data.state.bot, { activity: 'follow', scared: true, curiosity: 3, yieldFor: 'x' });
  delete data.state.bot.state;
  const back = deserializeGame(data);
  assert.equal(back.bot.state, 'loiter');
  for (const f of ['activity', 'scared', 'curiosity', 'yieldFor']) assert.ok(!(f in back.bot), f);
  console.log('old bot save ok');
}

// Storage quota and phase-3 migration: a scene leaves localStorage only
// once that exact capture is verified in the IndexedDB archive. Unverified
// scenes stay, subject to the old budget slimming oldest-first; a quota
// throw degrades further instead of losing the save.
{
  const g = newGame(22, 20261227, true);
  g.photoRunId = 'normal:phase3';
  const scene = () => ({ blob: 'x'.repeat(30000) });
  g.inspections = { seen: [], sigs: {}, photos: {}, areaPhotos: {}, recall: {}, checkedAreas: [] };
  for (let i = 0; i < 17; i++) {
    const photo = { n: i + 1, t: i * 60, ok: i < 12, layers: [1], pens: [{ shift: 0 }],
      rots: [0], offs: [{ x: 0, y: 0 }], at: { x: 1, y: 1 }, view: 0, dist: 3, scene: scene() };
    g.inspections.photos[`z${i}`] = photo;
    g.inspections.recall[`z${i}`] = { key: `z${i}`, photo: { ...photo, scene: scene() }, layers: [1], x: 1, y: 1, area: { x: 0, y: 0, w: 2, h: 2 } };
    if (i < 7) g.inspections.areaPhotos[`a${i}`] = { ...photo, ok: true, scene: scene() };
  }
  g.skidMarks = Array.from({ length: 1000 }, (_, i) => ({ id: `s${i}`, x: i % 30, y: i % 20, a: 1, left: 0.5 }));
  const raw = serializeGame(g);
  assert.ok(JSON.stringify(raw).length > SAVE_STORAGE_BUDGET, 'the raw save is oversized');

  // Unverified: budget slimming only, newest scenes kept longest.
  const slim = slimSaveForStorage(raw);
  assert.ok(JSON.stringify(slim).length <= SAVE_STORAGE_BUDGET, 'the slimmed save fits the budget');
  assert.ok(!slim.state.inspections.photos.z0.scene, 'oldest unverified scene strips first');
  assert.ok(slim.state.inspections.photos.z16.scene, 'newest unverified scene stays in localStorage');
  assert.ok(raw.state.inspections.photos.z0.scene, 'the input save is not mutated');

  // Verified: every scene goes, whatever the budget, metadata stays.
  const verifiedSceneKeys = new Set();
  for (let i = 0; i < 17; i++)
    verifiedSceneKeys.add(verifiedSceneKey(g.photoRunId, `z${i}`, g.inspections.photos[`z${i}`]));
  for (let i = 0; i < 7; i++)
    verifiedSceneKeys.add(verifiedSceneKey(g.photoRunId, `area:a${i}`, g.inspections.areaPhotos[`a${i}`]));
  const migrated = slimSaveForStorage(raw, SAVE_STORAGE_BUDGET, { verifiedSceneKeys });
  assert.equal(photoSceneSlots(migrated.state).length, 0, 'verified scenes all leave localStorage');
  assert.equal(migrated.state.inspections.photos.z0.ok, true, 'the perfect verdict stub survives');
  assert.equal(migrated.state.inspections.photos.z0.pens[0].shift, 0, 'the stub keeps the shift finding');
  const back = deserializeGame(JSON.parse(JSON.stringify(migrated)));
  assert.ok(Object.values(back.inspections.recall).every((entry) => !entry.photo.ok),
    'perfect recall entries are pruned on load');
  assert.ok(!back.inspections.recall.z16.photo.scene,
    'scene-less recall loads clean; the archive reattaches it');

  // Exact capture only: verification of an older retake does not strip the
  // newer picture under the same key. A verified area photo does strip the
  // stack picture it replaced, and a recall duplicate of a verified capture.
  const retake = JSON.parse(JSON.stringify(raw));
  retake.state.inspections.photos.z16 = { ...retake.state.inspections.photos.z16, n: 99, t: 9999 };
  stripVerifiedPhotoScenes(retake, verifiedSceneKeys);
  assert.ok(retake.state.inspections.photos.z16.scene, 'a retake is not covered by the old verification');
  const superseded = JSON.parse(JSON.stringify(raw));
  superseded.state.inspections.areaPhotos.a0.stackSigs = { z0: 'sig' };
  delete superseded.state.inspections.recall.z0;
  const areaOnly = new Set([verifiedSceneKey(g.photoRunId, 'area:a0', g.inspections.areaPhotos.a0)]);
  stripVerifiedPhotoScenes(superseded, areaOnly);
  assert.ok(!superseded.state.inspections.photos.z0.scene,
    'stack scene replaced by a verified area photo leaves too');
  const recalled = JSON.parse(JSON.stringify(raw));
  recalled.state.inspections.areaPhotos.a0.stackSigs = { z0: 'sig' };
  stripVerifiedPhotoScenes(recalled, areaOnly);
  assert.ok(recalled.state.inspections.photos.z0.scene && recalled.state.inspections.recall.z0.photo.scene,
    'a recall-remembered stack scene stays until its own capture verifies');
  assert.ok(superseded.state.inspections.photos.z1.scene, 'unverified neighbours stay');

  const quotaStore = (limit) => ({
    data: new Map(),
    getItem(k) { return this.data.get(k) ?? null; },
    setItem(k, v) {
      let total = v.length;
      for (const [key, value] of this.data) if (key !== k) total += value.length;
      if (total > limit) throw new Error('quota exceeded');
      this.data.set(k, v);
    },
    removeItem(k) { this.data.delete(k); },
  });
  const tight = quotaStore(200000);
  assert.equal(writeSaveToStorage(tight, 'forklift-state', raw), true, 'a degraded save still writes under quota');
  assert.ok(deserializeGame(JSON.parse(tight.data.get('forklift-state'))), 'the degraded save loads');
  const hog = quotaStore(9000000);
  hog.data.set('forklift-state', JSON.stringify(raw));
  slimStoredSaves(hog, ['forklift-state']);
  assert.equal(hog.data.get('forklift-state'), JSON.stringify(raw),
    'stored saves keep unverified scenes; quota alone does not strip them here');
  slimStoredSaves(hog, ['forklift-state'], { verifiedSceneKeys });
  assert.equal(photoSceneSlots(JSON.parse(hog.data.get('forklift-state')).state).length, 0,
    'stored saves drop verified scenes in place');
  assert.ok(deserializeGame(JSON.parse(hog.data.get('forklift-state'))), 'the migrated save still loads');
}

console.log('save tests passed');

// Saves from before oil scoring load with full barrels and no locked level.
{
  const g = newGame(3);
  const saved = serializeGame(g);
  for (const st of saved.state.stacks) for (const pen of st.pen || []) { delete pen.oilDropped; delete pen.oilFraction; }
  delete saved.state.scoreOil;
  const restored = deserializeGame(JSON.parse(JSON.stringify(saved)));
  const barrel = restored.stacks.find((st) => st.pen?.some((pen) => pen.barrelPart === 'base'));
  assert.ok(barrel, 'the level has a barrel');
  assert.equal(lostBreakdown(restored).oil, 0, 'an old save loads with full barrels');
  // The locked scoring level survives a save and reaches multiplayer guests.
  const locked = newGame(3);
  locked.scoreOil = { 'barrel:locked': 0.6 };
  const resumed = deserializeGame(JSON.parse(JSON.stringify(serializeGame(locked))));
  assert.deepEqual(resumed.scoreOil, { 'barrel:locked': 0.6 }, 'locked oil levels survive saves');
  const guest = newGame(3);
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(locked))));
  assert.deepEqual(guest.scoreOil, { 'barrel:locked': 0.6 }, 'locked oil levels sync to guests');
}
