import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { generateLevel, parseSeed, isReachable } from '../js/level.js';
import { pointRectDist } from '../js/geom.js';
import { FL, toLocal, toWorld, maxSteerFor } from '../js/forklift.js';
import { reverseLight, REV_RADIUS } from '../js/revlight.js';
import { observerPartyScore } from '../js/globalscores.js';
import { stepRepair } from '../js/repair.js';
import { onDropOffLoaded } from '../js/bot/sorterbot.js';
import { serializeGame, deserializeGame, encodeState, decodeState, serializeEndless, deserializeEndless } from '../js/savestate.js';
import { chaseOrbit } from '../js/gl/camera.js';
import { chaseDrift, povCamera, overviewCamera, chaseCamera, chaseRig, chaseTiles, chaseZoom, clearChaseTilt, groundFootprint, CHASE_TILT } from '../js/gl/camera.js';
import { staticMeshes, dynamicMeshes } from '../js/gl/scene.js';
import { projectPoint } from '../js/gl/mat.js';
import { setThemeMode } from '../js/theme.js';
import { createDemo } from '../js/demo.js';
import { createHost } from '../js/net/host.js';
import { createGuest } from '../js/net/guest.js';
import { createPredictor } from '../js/net/predict.js';
import { applySnapshot, createInterpolator, snapshot } from '../js/net/protocol.js';
import { rectPoly, sat } from '../js/geom.js';
import { TRUCK_BONUS, lorryHonks, newEndless, stepEndless, endEndless, rampDecals, truckRoofs, numberRects, dockWaits, truckGeom, unloadRate, interval, endlessScore, animatedDoors } from '../js/endless.js';
import { newGame, update, addTruck, removeTruck, truckView, isGhost, ghostBetween, forkUp, forkDown, stackInZone, isParked, isFinished, score, maxScore, lostBreakdown, zoneWonky, zoneDone, zonePoints, zoneLabelPos, stackZ, wonkyStack, fallView } from '../js/game.js';

import { NONE, pts, run, faceStack, flatWorld, driveUntil } from './common.js';
import { stackSig } from '../js/bot/inspector.js';
import { ensureHitches } from '../js/shiftreport.js';

// Submitting and ending shows the rotating end photos first; the press after
// that returns to the splash (or closes the installed PWA), with the next
// level already persisted.
{
  const source = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  const submit = source.match(/document\.getElementById\('recordForm'\)\.addEventListener\('submit', \(e\) => \{[\s\S]*?\n\}\);/)[0];
  const splash = source.match(/function returnToSplash\(clearLevel = false\) \{[\s\S]*?\n\}/)[0];
  for (const [daily, pwa] of [[false, false], [true, false], [false, true]]) {
    const data = new Map([['forklift-level', '4'], ['forklift-state', 'old save']]);
    const localStorage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: (key) => data.delete(key) };
    const location = { href: 'https://example.test/?level=4&seed=abc&skip', reload() { this.reloaded = true; } };
    let submitHandler, nextCalls = 0, galleries = 0, saves = 0, galleryAction = null, galleryEnding = null, closes = 0, fallback = null, statsChances = 0;
    const context = {
      document: { getElementById: () => ({ addEventListener: (_, fn) => { submitHandler = fn; } }) },
      localStorage, location, URL,
      history: { replaceState: (_, __, url) => { location.href = url.href; } },
      game: daily ? { daily: '2026-12-08', status: 'won' } : { status: 'won' }, level: 4, seed: 1,
      pending: { seed: 1, level: daily ? -1 : 4, result: {}, needsName: true }, recordName: { value: 'Player' },
      mp: null, gallerySeen: null, installedPwa: () => pwa,
      window: { close: () => { closes++; } }, setTimeout: (fn) => { fallback = fn; },
      savePlayerName() {}, addTop() {}, saveBest() { saves++; }, boardLevel: () => daily ? -1 : 4,
      getBest() {}, getTop() {}, view: {}, closeRecord() {}, sendShiftStats() { statsChances++; },
      syncScores: () => Promise.resolve(), refreshGlobal() {}, refreshDailyPositions() {},
      nextLevel: () => { nextCalls++; },
      beginGallery: (action, ending) => { galleries++; galleryAction = action; galleryEnding = ending; },
    };
    runInNewContext(`${splash}\n${submit}`, context);
    submitHandler({ preventDefault() {}, submitter: { dataset: { afterSave: 'end' } } });
    assert.equal(statsChances, 1, 'submit gives the statistics their second chance');
    assert.equal(galleries, 1, 'saving and ending enters the photo gallery first');
    assert.equal(galleryEnding, true);
    assert.ok(!location.reloaded && closes === 0, 'nothing closes before the dismissing press');
    assert.equal(data.get('forklift-level'), daily ? '4' : '5', 'next level persists before the gallery');
    assert.equal(data.has('forklift-state'), daily);
    galleryAction();
    if (pwa) {
      assert.equal(closes, 1, 'the dismissing press closes the installed PWA');
      assert.ok(!location.reloaded, 'splash fallback waits in case the close is refused');
      fallback();
    }
    assert.ok(location.reloaded, 'the dismissing press returns to the splash');
    const url = new URL(location.href);
    assert.equal(url.searchParams.get('seed'), 'abc');
    assert.equal(url.searchParams.has('skip'), false);
    assert.equal(url.searchParams.get('level'), daily ? '4' : null);
    const nextStart = Number(url.searchParams.get('level')) || Number(localStorage.getItem('forklift-level')) || 1;
    assert.equal(nextStart, daily ? 4 : 5);
    assert.equal(nextCalls, 0);
    location.reloaded = false;
    submitHandler({ preventDefault() {}, submitter: { dataset: { afterSave: 'continue' } } });
    assert.equal(nextCalls, 0, 'saving does not immediately continue');
    assert.equal(galleries, 2, 'saving and continuing enters the timed gallery');
    assert.equal(galleryEnding, undefined, 'continue gallery is not an ending gallery');
    assert.equal(location.reloaded, false);
    context.pending.needsName = false;
    submitHandler({ preventDefault() {}, submitter: { dataset: { afterSave: 'continue' } } });
    assert.equal(saves, 2, 'a non-record completion does not overwrite the best');
    assert.equal(galleries, 3);
  }
}

// Party completion uses the existing ready protocol; an online host cannot end the party here.
{
  const source = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  const submit = source.match(/document\.getElementById\('recordForm'\)\.addEventListener\('submit', \(e\) => \{[\s\S]*?\n\}\);/)[0];
  const actions = source.match(/function showRecordActions\(level, needsName = true\) \{[\s\S]*?\n\}/)[0];
  let handler, ready = 0, gallery = 0, left = 0, galleryAction = null;
  const context = {
    document: { getElementById: () => ({ addEventListener: (_, fn) => { handler = fn; } }) },
    game: { status: 'won' }, mp: { role: 'guest', hostObserver: true }, pending: { needsName: false },
    roundDisplay: { eligible: true }, roundReadyButton: { click: () => ready++ }, galleryReadyGame: null,
    closeRecord() {}, sendShiftStats() {}, beginGallery: (action) => { gallery++; galleryAction = action; }, leaveParty: () => left++,
    recordSave: {}, recordSaveEnd: {}, recordSaveContinue: {}, recordNameLabel: {}, recordScores: {}, recordTitle: {},
  };
  runInNewContext(`${actions}\n${submit}`, context);
  context.showRecordActions(true, false);
  assert.equal(context.recordSaveEnd.hidden, false, 'a guest can leave');
  assert.equal(context.recordNameLabel.hidden, true, 'party scores do not prompt for a name');
  handler({ preventDefault() {}, submitter: { dataset: { afterSave: 'continue' } } });
  assert.equal(ready, 1, 'Continue immediately sends readiness');
  assert.equal(gallery, 1);
  context.roundDisplay = null;
  handler({ preventDefault() {}, submitter: { dataset: { afterSave: 'continue' } } });
  assert.equal(context.galleryReadyGame, context.game, 'readiness is deferred if the round message has not arrived');
  handler({ preventDefault() {}, submitter: { dataset: { afterSave: 'end' } } });
  assert.equal(left, 0, 'a guest ending also sees the end photos before leaving');
  galleryAction();
  assert.equal(left, 1, 'the dismissing press leaves the party');
  context.mp = { role: 'host' };
  context.showRecordActions(true, false);
  assert.equal(context.recordSaveEnd.hidden, true, 'the host cannot end the party from this screen');
}

// Party leaderboards use the party board and ignore stale completion fetches.
{
  const source = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  const setup = source.slice(source.indexOf('function completionLists()'), source.indexOf('function openCompletion('));
  const requests = [], game = { status: 'won' };
  const context = {
    game, gallerySeen: game, completionFetchId: 0, completionBoard: null, mp: { role: 'guest', hostObserver: true },
    seed: 7, level: 4, localStorage: {}, view: {}, recordLocal: {}, recordGlobal: {},
    liveTrucks: () => [{}, {}], partyBoard: (seed, level, count) => `${seed}:${level}:p${count}`,
    getTop: () => { throw new Error('party must not read solo scores'); },
    fetchTopList: (board) => new Promise((resolve) => requests.push({ board, resolve })),
    formatTime: (time) => `${time}s`,
  };
  runInNewContext(setup, context);
  context.refreshCompletionScores();
  context.refreshCompletionScores();
  assert.equal(requests[0].board, '7:4:p2');
  assert.equal(context.view.localList, null);
  requests[1].resolve([{ name: 'Latest', points: 2, time: 1 }]);
  await Promise.resolve();
  requests[0].resolve([{ name: 'Stale', points: 1, time: 1 }]);
  await Promise.resolve();
  assert.equal(context.view.globalList[0].name, 'Latest');
  context.refreshCompletionScores();
  context.game = { status: 'won' };
  requests[2].resolve([{ name: 'Old game', points: 3, time: 1 }]);
  await Promise.resolve();
  assert.equal(context.view.globalList, undefined, 'a previous game cannot update the new one');
}

// An observer-hosted submission failure remains visible on the completion form.
{
  const source = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  const check = source.match(/function checkRecord\(\) \{[\s\S]*?\n\}/)[0];
  const game = { status: 'won', time: 10 }; let statsSent = 0;
  const context = {
    game, recorded: false, gallerySeen: game, seed: 1, level: 2,
    mp: { observer: true, host: { roundPlayers: () => ['Alice'], startRound() {}, roundState: () => ({ id: 1 }), token: 'token' }, code: 'code' },
    score: () => 100, finalScore: (points) => points, observerPartyScore: () => ({ board: 'board', entry: {} }),
    submitPartyScore: async () => null, isTesting: () => false, refreshCompletionScores() {},
    recordScoreMessage: {}, roundScoreMessage: {}, sendShiftStats() { statsSent++; },
  };
  runInNewContext(check, context);
  context.checkRecord();
  await Promise.resolve();
  assert.equal(context.recordScoreMessage.textContent, 'Could not submit the party score.');
  assert.equal(statsSent, 1, 'observer sends end-of-level statistics once');
}

// Observer scores retain the full round roster and use the mode's party board.
{
  const players = ['Anna', 'Bob'];
  const result = observerPartyScore(7, 0, players, 120, 45, 'ABCDE', 'token');
  assert.equal(result.board, '7:0:p2');
  assert.equal(result.entry.name, 'Anna', 'the score is attributed to a participant, not the observer host');
  assert.deepEqual(result.entry.party, { players, partyCode: 'ABCDE', hostToken: 'token' });
  players.push('Cy');
  assert.equal(result.entry.party.players.length, 2, 'submission keeps the completed roster');
  assert.equal(observerPartyScore(0, 3, [], 0, 0, 'ABCDE', 'token'), null);
  const five = observerPartyScore(0, 3, ['a', 'b', 'c', 'd', 'e'], 0, 0, 'ABCDE', 'token');
  assert.equal(five.board, '0:3:p5');
  assert.deepEqual(five.entry.party.players, ['a', 'b', 'c', 'd', 'e'], 'all participants are sent, including players who left');
  assert.equal(observerPartyScore(0, 1, ['Observer'], 10, 2, 'ABCDE', 'token').entry.name, 'Observer', 'a guest named Observer remains eligible');
}


// End-of-level statistics gating: ask/no stay silent, yes sends once per game.
{
  const source = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  const send = source.match(/let statsSentGame = null;[\s\S]*?\n}\n/)[0];
  for (const consent of ['ask', 'no', 'yes']) {
    const game = { status: 'won', level: 5, seed: 7, time: 100, scoreTime: 90, shift: {},
      hitches: { over25: 1, over50: 0, over100: 0, worst: 30, ticks: 5400, partial: false } };
    let built = 0, sentStats = 0;
    const context = { game, mp: null, localOpt: { checked: false }, local: { players: 0 },
      getConsent: () => consent, localStorage: {}, ensureShiftReport() {},
      derivedShift: () => ({ party: false, camera: { cab: 10 } }),
      endlessScore: () => 0, finalScore: (points) => points, score: () => 500,
      ensureHitches,
      shiftReportLines: [{ text: 'A quiet shift.', templateId: 'work.clean.0' }],
      buildShiftStats: (info, meta) => { built++; assert.equal(info.score, 500); assert.equal(meta.level, 5); assert.deepEqual({ ...info.hitches }, game.hitches, 'statistics carry the game hitch totals'); return { category: 'shift_stats' }; },
      reportShiftStats: () => { sentStats++; return true; }, crashMode: () => 'solo-hard' };
    runInNewContext(send, context);
    context.sendShiftStats(); context.sendShiftStats();
    assert.equal(sentStats, consent === 'yes' ? 1 : 0, `${consent}: statistics ${consent === 'yes' ? 'send once' : 'stay silent'}`);
    assert.equal(built, consent === 'yes' ? 1 : 0);
  }
  // Consent granted after the win (prompt answered late, menu ticked on the
  // end screen) still sends: no latch is burned before the consent gate.
  {
    const game = { status: 'won', level: 5, seed: 7, time: 100, scoreTime: 90, shift: {},
      hitches: { over25: 0, over50: 0, over100: 0, worst: 0, ticks: 5400, partial: true } };
    let consent = 'ask', sentStats = 0;
    const context = { game, mp: null, localOpt: { checked: false }, local: { players: 0 },
      getConsent: () => consent, localStorage: {}, ensureShiftReport() {},
      derivedShift: () => ({ party: false }), endlessScore: () => 0,
      finalScore: (points) => points, score: () => 500,
      ensureHitches,
      shiftReportLines: [], buildShiftStats: () => ({ category: 'shift_stats' }),
      reportShiftStats: () => { sentStats++; return true; }, crashMode: () => 'solo-hard' };
    runInNewContext(send, context);
    assert.equal(context.sendShiftStats(), false, 'ask at the win sends nothing');
    consent = 'yes';
    assert.equal(context.sendShiftStats(), true, 'consent granted after the win sends at the second chance');
    context.sendShiftStats();
    assert.equal(sentStats, 1, 'and only once');
  }
  assert.match(source, /if \(mp\?\.role === 'guest'\) return;[^\n]*\n  sendShiftStats\(\);/,
    'guests never send statistics; the simulating client does');
  assert.match(source, /sendShiftStats\(\); \/\/ second chance if consent arrived after the win\n  closeRecord\(\);/,
    'record submit is a second chance');
  assert.match(source, /function beginGallery[^}]*sendShiftStats\(\);/,
    'gallery entry is a second chance');
  assert.doesNotMatch(source, /levelHitches|hitchGame/,
    'no in-memory hitch counter to reset on reload: totals live on the saved game');
  assert.match(source, /const hitches = ensureHitches\(game\);[\s\S]*?hitches\.ticks\+\+;/,
    'the frame loop counts ticks onto game.hitches');
  assert.doesNotMatch(source.match(/slowCounts\.over25 = slowCounts\.over50[^;]*;/)[0], /hitches/,
    'slowdown reports do not reset whole-level hitch totals');
  assert.match(source, /ensureHitches\(game\)\.partial = true;/,
    'an imported state marks its hitch totals partial');
}

// Damage to a loose stack lowers the score right away (negative before anything is on a drop point).
{
  const g = newGame(1);
  assert.equal(score(g), 0);
  g.stacks[0].pen[0].crash = 30;
  assert.equal(score(g), -30, 'damage shows before the stack is dropped');
}

// A stack assigned to a sorter job keeps its boxes and damage in live score totals.
{
  const g = newGame(27, 0, false), stack = g.stacks.find((s) => s.layers.length === 3);
  assert.ok(stack);
  stack.layers = [0, 1, 0];
  stack.pen[1].crash = 3;
  const before = { score: score(g), max: maxScore(g), lost: lostBreakdown(g) };
  onDropOffLoaded(g, g.sorterBot, null, stack);
  assert.deepEqual({ score: score(g), max: maxScore(g), lost: lostBreakdown(g) }, before);
}

// Damage on all floor and carried boxes is split by repair eligibility, without changing scoring.
{
  const g = newGame(1);
  flatWorld(g);
  g.zones = [{ x: 10, y: 5, color: 0, count: 1 }];
  g.stacks = [
    { x: 10, y: 5, layers: [0], rots: [Math.PI / 4], pen: [{ crash: 3, sq: 0 }] },
    { x: 4, y: 4, layers: [0], rots: [0], pen: [{ crash: 10, sq: 0 }] },
    { x: 6, y: 4, layers: [0], pen: [{ crash: 7, sq: 0, wide: true }] },
    { x: 8, y: 4, layers: [0, 0], pen: [{ crash: 4, sq: 0, barrelPart: 'base' }, { crash: 5, sq: 0, barrelPart: 'top' }] },
  ];
  const other = truckView(g, addTruck(g, 'Other'));
  other.carried = [0, 0];
  other.carriedPen = [{ crash: 6, sq: 0 }, { crash: 8, sq: 0, wide: true }];
  g.repair = { x: 4, y: 4, acc: 0, ang: 0 };
  Object.assign(g.fl, { x: 18, y: 10 });
  Object.assign(other.fl, { x: 18, y: 10 });

  const before = lostBreakdown(g), beforeScore = score(g);
  // Barrel crash damage is not a score loss any more (leaked oil is), so the
  // barrel pair's 4 + 5 crash points are in none of the crash figures.
  assert.deepEqual([before.repairableCrash, before.permanentCrash, before.crash, before.oil], [19, 15, 34, 0]);
  assert.ok(before.square > 0, 'placement is a separate deduction');
  assert.equal(beforeScore, 100 - before.crash - before.square);
  stepRepair(g, 3, [g.fl, other.fl]);
  const after = lostBreakdown(g);
  assert.deepEqual([after.repairableCrash, after.permanentCrash, after.crash], [16, 15, 31]);
  assert.equal(after.square, before.square);
  assert.equal(score(g), beforeScore + 3);
}


// Scoring: starts at full points, crashes cost up to 50 per box, crooked placement costs up to 50.
{
  const g = newGame(1);
  flatWorld(g);
  g.stacks = [{ x: 8, y: 5, layers: [0] }];
  const f = g.fl;
  f.x = 5; f.y = 5; f.a = 0; f.speed = 0;
  assert.equal(pts(g), 100);
  run(g, { up: true }, 3);
  assert.ok(pts(g) < 100 && pts(g) >= 50, 'crash costs points but not below 50');
  for (let i = 0; i < 20; i++) { g.clock += 1; g.fl.speed = 4; run(g, { up: true }, 0.01); }
  assert.ok(pts(g) >= 50, 'crash loss capped at 50 per box');
}
{
  const g = newGame(1);
  flatWorld(g);
  g.zones = [{ x: 10, y: 5, color: 0, count: 1 }];
  g.stacks = [{ x: 10, y: 5, layers: [0], rots: [Math.PI / 4], a: Math.PI / 4 }];
  const f = g.fl;
  f.x = 6; f.y = 5; f.a = 0; f.speed = 0;
  driveUntil(g, 10, 8);
  faceStack(g, Math.PI / 4);
  forkUp(g);
  const before = pts(g);
  forkDown(g);
  assert.ok(before - pts(g) > 0 && pts(g) <= 100 - 30, 'diagonal box loses ~50 for squareness');
  g.stacks = [{ x: 10, y: 5, layers: [0], rots: [0], a: 0 }];
  assert.equal(pts(g), 100, 'square box keeps full points');
}

// Re-placing a crooked box squarely recovers its squareness points.
{
  const g = newGame(1);
  flatWorld(g);
  g.zones = [{ x: 10, y: 5, color: 0, count: 1 }];
  g.stacks = [{ x: 10, y: 5, layers: [0], rots: [Math.PI / 4], a: Math.PI / 4 }];
  const f = g.fl;
  f.x = 6; f.y = 5; f.a = 0; f.speed = 0;
  driveUntil(g, 10, 8);
  faceStack(g, Math.PI / 4);
  forkUp(g);
  forkDown(g);
  assert.ok(pts(g) <= 70, 'crooked placement');
  forkUp(g);
  f.a -= Math.PI / 4;
  forkDown(g);
  assert.equal(lostBreakdown(g).square, 0, 're-placed square recovers points');
}

// Small angle errors are free and deductions come in steps of 5.
{
  const place = (ang) => {
    const g = newGame(1);
    flatWorld(g);
    g.zones = [{ x: 10, y: 5, color: 0, count: 1 }];
    g.stacks = [{ x: 10, y: 5, layers: [0], rots: [ang], a: ang }];
    const f = g.fl;
    f.x = 6; f.y = 5; f.a = 0; f.speed = 0;
    driveUntil(g, 10, 8);
    faceStack(g, ang);
    forkUp(g);
    forkDown(g);
    return lostBreakdown(g).square;
  };
  assert.equal(place(0.05), 0, 'within allowance');
  for (const a of [0.2, 0.4, 0.6, 0.78]) assert.equal(place(a) % 5, 0, 'multiple of 5');
  assert.ok(place(0.4) > 0 && place(0.4) < place(0.78));
}

// Boxes only score once their stack sits in its correct zone.
{
  const g = newGame(1);
  flatWorld(g);
  g.zones = [{ x: 12, y: 5, color: 0, count: 1 }];
  g.stacks = [{ x: 8, y: 5, layers: [0] }];
  assert.equal(score(g), 0, 'not in zone yet');
  g.stacks[0].x = 12;
  assert.equal(score(g), 100, 'in zone');
  g.stacks[0].pen = [{ crash: 15, sq: 0 }];
  assert.equal(score(g), 85);
}


// Scored time stops when the last zone is filled; a later poke that forces
// reinspection moves it, but looking at photos and parking do not.
{
  const g = newGame(1, 0);
  g.started = true;
  g.trucks[0].fl.y += 3; // not parked, so the level does not finish
  g.stacks = g.zones.map((z) => ({ x: z.x, y: z.y, a: z.a || 0, layers: Array(z.count).fill(z.color),
    rots: Array(z.count).fill(0), offs: Array(z.count).fill({ x: 0, y: 0 }),
    pen: Array.from({ length: z.count }, () => ({ crash: 0, sq: 0 })) }));
  const step = (secs) => { for (let t = 0; t < secs; t += 1 / 30) update(g, NONE, 1 / 30); };
  step(1);
  const solvedAt = g.scoreTime;
  assert.ok(solvedAt > 0 && solvedAt <= g.time, 'scored time is set when solved');
  step(5);
  assert.equal(g.scoreTime, solvedAt, 'scored time stays stopped while solved');
  assert.ok(g.time > solvedAt + 4, 'the level clock itself keeps running');
  g.stacks[0].touched = true; // a poke that forces reinspection
  step(1);
  assert.ok(g.scoreTime > solvedAt, 'a reinspection poke moves the scored time');
  const pokedAt = g.scoreTime;
  g.stacks[0].touched = false; // inspector rephotographs and clears it
  step(5);
  assert.equal(g.scoreTime, pokedAt, 'reinspection itself does not move the scored time');
}

// high scores
{
  const { getBest, beats, saveBest, finalScore, formatTime } = await import('../js/highscores.js');
  assert.deepEqual([0, 59.9, 60, 3599, 3600, 7500, 359999, 360000].map(formatTime), ['0s', '59s', '1m 00s', '59m 59s', '1h 00m', '2h 05m', '99h 59m', '100+ h']);
  const mem = new Map();
  const store = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  assert.equal(getBest(store, 5, 1), null);
  assert.ok(beats({ score: 1, time: 9 }, null));
  saveBest(store, 5, 1, { score: 500, time: 30.4, name: 'Ann' });
  assert.deepEqual(getBest(store, 5, 1), { score: 500, time: 30, name: 'Ann' });
  assert.equal(getBest(store, 6, 1), null);
  assert.equal(getBest(store, 5, 2), null);
  assert.ok(!beats({ score: 400, time: 1 }, getBest(store, 5, 1)));
  assert.ok(beats({ score: 500, time: 20 }, getBest(store, 5, 1)));
  assert.ok(!beats({ score: 500, time: 40 }, getBest(store, 5, 1)));
  assert.equal(finalScore(500, 9.9), 500);
  assert.equal(finalScore(500, 100), 490);
  assert.equal(finalScore(5, 1000), 0);
  const { getTop, addTop } = await import('../js/highscores.js');
  assert.deepEqual(getTop(store, 5, 1).map((e) => e.name), ['Ann'], 'legacy best seeds the list');
  for (let i = 0; i < 12; i++) addTop(store, 5, 1, { score: 100 + i, time: 5, name: `P${i}` });
  const top = getTop(store, 5, 1);
  assert.equal(top.length, 10);
  assert.equal(top[0].name, 'Ann');
  assert.equal(top[9].score, 103);
  assert.ok(!addTop(store, 5, 1, { score: 1, time: 1, name: 'Low' }), 'too low for top 10');
  assert.deepEqual(getTop(store, 5, 2), []);
  const { lowestUnscored } = await import('../js/highscores.js');
  const st2 = { d: {}, getItem(k) { return this.d[k] ?? null; }, setItem(k, v) { this.d[k] = v; } };
  assert.strictEqual(lowestUnscored(st2, 5), 1);
  saveBest(st2, 5, 1, { score: 10, time: 5, name: 'a' });
  saveBest(st2, 5, 3, { score: 10, time: 5, name: 'a' });
  saveBest(st2, 6, 2, { score: 10, time: 5, name: 'a' });
  assert.strictEqual(lowestUnscored(st2, 5), 2);
  assert.strictEqual(lowestUnscored(st2, 6), 1);
  const { unsynced, markSynced } = await import('../js/highscores.js');
  const { syncScores } = await import('../js/globalscores.js');
  const st3 = { d: {}, getItem(k) { return this.d[k] ?? null; }, setItem(k, v) { this.d[k] = v; } };
  saveBest(st3, 7, 1, { score: 10, time: 5, name: 'a' });
  saveBest(st3, 7, 2, { score: 20, time: 6, name: 'b' });
  assert.deepEqual(unsynced(st3).map((u) => [u.board, u.level]), [['7:1', 1], ['7:2', 2]]);
  const calls = [];
  const n = await syncScores(st3, async (board, p) => { calls.push([board, p.points, p.time, p.level]); return board === '7:2' ? null : 1; });
  assert.equal(n, 1);
  assert.deepEqual(unsynced(st3).map((u) => u.board), ['7:2']);
  assert.deepEqual(getBest(st3, 7, 1), { score: 10, time: 5, name: 'a', synced: true });
  markSynced(st3, '7:2', { score: 1, time: 6 }); // stale: better score replaced it
  assert.equal(unsynced(st3).length, 1);
  saveBest(st3, 7, 1, { score: 11, time: 5, name: 'a' }); // new best is unsynced again
  assert.equal(unsynced(st3).length, 2);
  const { pullScores } = await import('../js/globalscores.js');
  const st4 = { d: {}, getItem(k) { return this.d[k] ?? null; }, setItem(k, v) { this.d[k] = v; } };
  saveBest(st4, 7, 1, { score: 50, time: 5, name: 'me' });
  const remote = [{ board: '7:1', name: 'me', points: 30, time: 9 }, { board: '7:2', name: 'me', points: 20, time: 6 }, { board: 'default', name: 'me', points: 1, time: 1 }];
  const fetchPage = async () => ({ data: remote, total: 3 });
  assert.deepEqual(await pullScores(st4, 'me', fetchPage), { fetched: 3, added: 2 });
  assert.deepEqual(getBest(st4, 7, 1), { score: 50, time: 5, name: 'me' }, 'a worse remote score keeps the local best');
  assert.deepEqual(getBest(st4, 7, 2), { score: 20, time: 6, name: 'me', synced: true }, 'a pulled best counts as synced');
  assert.equal(getTop(st4, 7, 1).length, 2, 'the pulled run joins the local top list');
  assert.deepEqual(await pullScores(st4, 'me', fetchPage), { fetched: 3, added: 0 }, 'pulling twice adds nothing');
  saveBest(st4, 20261130, -1, { score: 100, time: 20, name: 'daily' });
  const dailyCalls = [];
  await syncScores(st4, async (board, entry) => { dailyCalls.push([board, entry]); return 1; });
  const daily = dailyCalls.find(([board]) => board === '20261130:-1');
  assert.ok(daily, 'daily board is submitted');
  assert.equal('level' in daily[1], false, 'server does not accept a negative level');
  const { mergeRemote } = await import('../js/highscores.js');
  assert.ok(mergeRemote(st4, '20261201:-1', { score: 120, time: 10, name: 'daily' }));
  assert.equal(getBest(st4, 20261201, -1).score, 120);
  assert.equal(await pullScores(st4, 'me', async () => null), null, 'offline');
  const offsets = [];
  await pullScores(st4, 'me', async (n, o) => { offsets.push(o); return { data: [remote[0]], total: 150 }; });
  assert.deepEqual(offsets, [0, 100], 'pages through all scores');
  console.log('highscores ok');
}


// Placement loss follows the resting angle and only counts stacks sitting in a complete zone.
{
  const g = newGame(1);
  flatWorld(g);
  g.zones = [{ x: 12, y: 5, color: 0, count: 1 }];
  g.stacks = [{ x: 8, y: 5, layers: [0], rots: [Math.PI / 4], a: Math.PI / 4 }];
  assert.equal(lostBreakdown(g).square, 0, 'outside a zone does not count');
  g.stacks[0].x = 12;
  assert.ok(lostBreakdown(g).square > 0, 'nudged into the zone, crooked');
  g.stacks[0].rots = [0];
  assert.equal(lostBreakdown(g).square, 0, 'straightened');
  g.stacks[0].rots = [Math.PI / 4];
  g.stacks[0].x = 8;
  assert.equal(lostBreakdown(g).square, 0, 'nudged out of the zone');
}

{
  const g = newGame(3);
  const all = g.stacks.flatMap((s) => s.rots);
  assert.ok(all.every((r) => Math.abs(r) <= 15 * Math.PI / 180 + 1e-9), 'rotation within 15 degrees');
  assert.ok(all.some((r) => r !== 0), 'boxes are crooked');
  assert.ok(g.stacks.every((s) => s.offs.every((o) => Math.hypot(o.x, o.y) < 0.1)), 'small offsets');
  assert.deepEqual(newGame(3).stacks.map((s) => s.rots), g.stacks.map((s) => s.rots), 'deterministic');
  console.log('wonky stacks ok');
}

// Score popups: separate popups for the stack's points (completed / moved off) and its wonkiness (placed / nudged).
{
  const drop = (x, rot, crash = 0, hard = false) => {
    const g = newGame(1, 0, hard);
    flatWorld(g);
    g.zones = [{ x: 12, y: 5, color: 0, count: 2 }];
    g.stacks = [];
    g.fl.x = x - FL.carryX; g.fl.y = 5; g.fl.a = 0;
    g.carried = [0, 0]; g.carriedRots = [rot, rot]; g.carriedRel = rot;
    g.carriedPen = [{ crash, sq: 0 }, { crash: 0, sq: 0 }]; g.carriedOffs = [{ x: 0, y: 0 }, { x: 0, y: 0 }];
    g.H = 0;
    update(g, {}, 1 / 120);
    forkDown(g);
    update(g, {}, 1 / 120);
    return g;
  };
  const g = drop(12, Math.PI / 4);
  const pts = zonePoints(g, g.zones[0]);
  const scores = (h) => h.hits.filter((x) => !x.check).map((x) => x.score); // ignore the inspector's verdict popups
  assert.equal(pts.square, g.stacks[0].pen[0].sq + g.stacks[0].pen[1].sq);
  assert.ok(pts.square > 0 && pts.crash === 0 && g.hitCount === 0, 'wonky, not a crash');
  assert.deepEqual(scores(g), [{ total: 200 }, { wonky: -pts.square }], 'separate stack and wonkiness popups, no damage row');
  assert.deepEqual(scores(drop(12, Math.PI / 4, 10)), [{ total: 200 }, { wonky: -pts.square }], 'damage was already deducted, popup shows full points');
  assert.deepEqual(scores(drop(12, 0)), [{ total: 200 }], 'no wonkiness popup for a straight stack');
  assert.equal(drop(8, 0).hits.length, 0, 'no popup off a drop point');
  update(g, {}, 1 / 120);
  assert.equal(g.hits.length, 2, 'no repeat while the zone stays complete');

  // nudging: the stack popup fades while the wonkiness popup keeps re-popping
  const n = drop(12, Math.PI / 4);
  run(n, {}, 1.5);
  assert.equal(n.hits.length, 2, 'both popups still showing');
  n.stacks[0].rots = n.stacks[0].rots.map(() => Math.PI / 8); // nudged less crooked: merged and refreshed
  update(n, {}, 1 / 120);
  const left = 200 - zonePoints(n, n.zones[0]).total;
  assert.deepEqual(scores(n), [{ total: 200 }, { wonky: -left }], 'merged into one wonkiness popup');
  run(n, {}, 1);
  assert.deepEqual(scores(n), [{ wonky: -left }], 'stack popup gone, wonkiness popup refreshed');
  n.stacks[0].rots = n.stacks[0].rots.map(() => 0); // nudged straight: cancels out
  update(n, {}, 1 / 120);
  assert.equal(n.hits.length, 0);
  n.stacks[0].rots = n.stacks[0].rots.map(() => Math.PI / 4); // nudged crooked
  update(n, {}, 1 / 120);
  const lost = 200 - zonePoints(n, n.zones[0]).total;
  assert.deepEqual(scores(n), [{ wonky: -lost }], 'wonkiness deduction only');
  run(n, {}, 2.3);
  update(n, {}, 1 / 120);
  n.stacks[0].x += 3; // pushed off the drop point
  update(n, {}, 1 / 120);
  assert.deepEqual(scores(n), [{ total: -200 }], 'negative points when moved off');
  assert.equal(pts.total, 200 - pts.square);
  assert.equal(pts.total, score(g), 'matches the score');
  g.stacks[0].pen[0].crash = 10;
  const hurt = zonePoints(g, g.zones[0]);
  assert.deepEqual([hurt.crash, hurt.total], [10, 200 - 10 - pts.square]);
  assert.equal(hurt.total, score(g));

  const hard = drop(12, Math.PI / 4, 0, true);
  assert.deepEqual(scores(hard), [{ total: 200 }], 'Hard mode keeps delivery points but hides placement popups');
  Object.assign(hard.fl, { x: 2, y: 2 });
  Object.assign(hard.stacks[0], { x: 12, y: 5, a: 0 });
  hard.stacks[0].rots = [0, 0];
  hard.stacks[0].offs[1].y = 0.22;
  update(hard, {}, 1 / 120);
  const shifted = zonePoints(hard, hard.zones[0]);
  assert.ok(shifted.square > 0 && zoneWonky(hard, hard.zones[0]), 'sideways shift alone is wonky');
  assert.equal(shifted.total, score(hard));
  assert.equal(shifted.square, lostBreakdown(hard).square);
  assert.equal(score(hard, true), 200, 'live score does not leak unreported losses');
  assert.equal(lostBreakdown(hard, true).square, 0);
  assert.deepEqual(scores(hard), [{ total: 200 }], 'nudging does not spawn a placement popup either');
  Object.assign(hard.stacks[0], { x: 12.1, y: 5, offs: [{ x: 0, y: 0 }, { x: 0, y: 0.1 }] });
  assert.equal(zonePoints(hard, hard.zones[0]).square, 0, 'the extra clearance forgives a 0.1 tile shift at both levels');
  hard.stacks[0].x += 0.15;
  assert.ok(zonePoints(hard, hard.zones[0]).square > 0, 'a bottom box extending beyond the drop point is wonky');
  hard.status = 'won';
  assert.equal(score(hard, true), score(hard), 'final score counts all placement losses');
  const normal = drop(12, 0);
  normal.stacks[0].offs[1].y = 0.18;
  assert.equal(zonePoints(normal, normal.zones[0]).square, 0, 'Normal mode still scores rotation only');
  assert.equal(hurt.base, 200, 'popup shows full points; the crash was deducted when it happened');
  assert.ok(zoneWonky(g, g.zones[0]));
  assert.equal(zonePoints(drop(12, 0), { x: 12, y: 5, color: 0, count: 2 }).total, 200, 'straight stack is worth full points');
  assert.equal(zonePoints(drop(8, 0), g.zones[0]), null, 'open zone has no points');
  assert.ok(!zoneWonky(drop(12, 0), { x: 12, y: 5, color: 0, count: 2 }));
  console.log('stack points ok');
}

// Hard-mode sideways placement checks every box corner against the enlarged drop point.
{
  const g = newGame(1, 0, true), z = { x: 10, y: 5, color: 0, count: 2 };
  flatWorld(g);
  g.zones = [z];
  const s = { x: 10.18, y: 5.18, layers: [0, 0], rots: [0, 0], a: 0,
    offs: [{ x: 0, y: 0 }, { x: -0.28, y: -0.28 }] };
  g.stacks = [s];
  assert.equal(zonePoints(g, z).square, 0, 'diagonally offset boxes inside the zone have no sideways penalty');
  s.x = 10.19; s.y = 5.19; s.offs[1] = { x: 0, y: 0 };
  assert.equal(zonePoints(g, z).square, 0, 'touching the drop-point edges is allowed');
  s.offs[1].x = 0.001;
  assert.ok(zonePoints(g, z).square > 0, 'an upper box poking outside is penalized');
  assert.equal(s.pen[0].shift, 0, 'the bottom box still fits');
  s.x = 10.15; s.y = 5; s.offs[1] = { x: 0.15, y: 0 };
  zonePoints(g, z);
  assert.ok(s.pen[1].shift > 0, 'upper offsets are measured from the drop point, not just the supporting box');
  s.x = 10.17; s.offs[1] = { x: 0, y: 0 }; s.rots = [4 * Math.PI / 180, 0];
  zonePoints(g, z);
  assert.equal(s.pen[0].sq, 0, 'rotation within the existing allowance remains free');
  assert.ok(s.pen[0].shift > 0, 'a rotated corner outside the zone counts as overhang');
  s.x = 10; s.rots = [Math.PI / 8, 0];
  zonePoints(g, z);
  assert.equal(s.pen[0].shift, 0, 'a rotated box fully inside has no sideways penalty');
  assert.ok(s.pen[0].sq > 0, 'rotation penalties remain independent of containment');
}

// Wide drop points use their world-axis extents in both orientations.
{
  for (const a of [0, Math.PI / 2]) {
    const g = newGame(1, 0, true), vertical = a !== 0;
    const z = { x: 10, y: 5, color: 5, count: 1, wide: true, a,
      hx: vertical ? 1.1 : 0.6, hy: vertical ? 0.6 : 1.1 };
    const s = { x: 10 + (vertical ? 0.25 : 0.18), y: 5 + (vertical ? 0.18 : 0.25),
      layers: [5], rots: [a], a, pen: [{ wide: true, crash: 0, sq: 0 }] };
    g.stacks = [s]; g.zones = [z];
    assert.equal(zonePoints(g, z).square, 0, 'a wide box inside its enlarged drop point is not shifted');
    s.x += vertical ? 0.02 : 0;
    s.y += vertical ? 0 : 0.02;
    assert.ok(zonePoints(g, z).square > 0, 'overhang along the long axis is penalized');
  }
}

{
  for (let n = 1; n <= 40; n++) assert.ok(isReachable(generateLevel(n)), `level ${n} reachable`);
  const room = { w: 20, h: 12, start: { x: 3, y: 6, a: 0 }, stacks: [{ x: 6, y: 6, layers: [0] }], zones: [{ x: 8, y: 6, color: 0, count: 1 }] };
  assert.ok(isReachable({ ...room, walls: [] }), 'open room reachable');
  const wall = { x: 12, y: 0, w: 1, h: 12 };
  assert.ok(!isReachable({ ...room, walls: [wall], zones: [{ x: 17, y: 6, color: 0, count: 1 }] }), 'walled-off zone rejected');
  const door = [{ x: 12, y: 0, w: 1, h: 4 }, { x: 12, y: 7.6, w: 1, h: 4.4 }];
  assert.ok(isReachable({ ...room, walls: door, zones: [{ x: 17, y: 6, color: 0, count: 1 }] }), 'zone behind a door reachable');
  console.log('reachability ok');
}

{
  for (let seed = -5; seed < 40; seed++) {
    for (const n of [1, 3, 8, 15, 30, 60]) {
      const l = generateLevel(n, seed);
      assert.equal(l.n, n, `level ${n} seed ${seed} keeps its number`);
      assert.ok(isReachable(l), `level ${n} seed ${seed} reachable`);
    }
  }
  console.log('seed sweep ok');
}


console.log('score tests passed');

// Crash reports: consent answers, payload shape, 512 KB state limit and the client-side rate limit.
{
  const { getConsent, setConsent, resolveAnswer, buildBotCrash, buildSlowTick, buildUserReport, buildShiftStats, fitState, reportCrash, reportShiftStats, submitUserReport, CONSENT_KEY, MAX_STATE, MAX_DETAIL, VERSION } = await import('../js/crashreport.js');
  const store = new Map(), storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  assert.equal(getConsent(storage), 'ask', '? is the default');
  store.set(CONSENT_KEY, 'yes');
  assert.equal(getConsent(storage), 'ask', 'pre-statistics yes re-asks once under the wider scope');
  setConsent(storage, 'yes'); assert.equal(getConsent(storage), 'yes');
  assert.equal(store.get(CONSENT_KEY), 'yes2', 'yes is stored versioned');
  setConsent(storage, 'no'); assert.equal(getConsent(storage), 'no', 'no needs no re-asking');
  setConsent(storage, 'bogus'); assert.equal(store.get(CONSENT_KEY), 'ask');
  assert.deepEqual(resolveAnswer('yes'), { send: true, consent: 'yes' });
  assert.deepEqual(resolveAnswer('no'), { send: false, consent: 'no' });
  assert.deepEqual(resolveAnswer('yesOnce'), { send: true, consent: 'ask' });
  assert.deepEqual(resolveAnswer('noOnce'), { send: false, consent: 'ask' });

  const g = newGame(3, 7, true);
  const info = { bot: 'inspector', reason: 'route', routeFailures: 5, stuckFailures: 0, clock: 83.21234, x: 1.5, y: 2.5, a: 0, state: 'working', planKey: 'k', task: null, goal: { x: 3, y: 4 } };
  const r = await buildBotCrash(info, { level: g.level, seed: g.seed, mode: 'solo-hard', snapshot: serializeGame(g) });
  assert.equal(r.category, 'bot_navigation');
  assert.match(r.category, /^[a-z][a-z0-9_]{1,31}$/);
  assert.ok(r.message.length <= 300 && r.message.includes('inspector'));
  assert.equal(r.level, 3); assert.equal(r.seed, 7); assert.equal(r.mode, 'solo-hard'); assert.equal(r.version, VERSION);
  assert.equal(r.detail.clock, 83.212);
  assert.equal(r.state.encoding, 'gzip', 'state is always gzipped for proxy body limits');
  assert.ok(deserializeGame(await decodeState(JSON.stringify(r.state))), 'the state reloads as a level save');
  assert.equal((await buildBotCrash({ ...info, reason: 'stuck' }, {})).category, 'bot_stuck');
  const feedback = await buildUserReport({ category: 'feedback', message: '  Hello  ' });
  assert.deepEqual(feedback, { category: 'feedback', message: 'Hello', version: VERSION });
  const slowdown = await buildUserReport({ category: 'slowdown', message: 'Slow frame rate', level: 3, seed: 7, mode: 'solo-hard', snapshot: serializeGame(g) });
  assert.equal(slowdown.category, 'slowdown');
  assert.ok(deserializeGame(await decodeState(JSON.stringify(slowdown.state))));
  assert.equal(slowdown.level, 3);
  assert.equal(slowdown.seed, 7);
  assert.equal(slowdown.mode, 'solo-hard');

  const big = serializeGame(g);
  big.state.skidMarks = Array.from({ length: 20_000 }, (_, i) => ({ id: `s${i}`, x: 1.123456, y: 2.123456, a: 0.5, left: 1 }));
  assert.ok(new TextEncoder().encode(JSON.stringify(big)).length > MAX_STATE);
  const fitted = await fitState(big);
  assert.equal(fitted.encoding, 'gzip');
  assert.deepEqual(await decodeState(JSON.stringify(fitted)), big, 'compression preserves skid marks and bot routes');
  assert.ok(new TextEncoder().encode(JSON.stringify(fitted)).length <= MAX_STATE);

  for (const endless of [false, true]) {
    const game = endless ? newEndless(20261202, true) : newGame(22, 20261202, true);
    game.clock = 873.983;
    game.oil = Array.from({ length: 20_000 }, (_, i) => ({ id: `bot:inspector:${i}`, x: 13.375, y: 9.125, r: 0.65 }));
    const snapshot = endless ? serializeEndless(game) : serializeGame(game);
    assert.ok(new TextEncoder().encode(JSON.stringify(snapshot)).length > MAX_STATE);
    const report = await buildBotCrash(info, { level: game.level, seed: game.seed, snapshot });
    assert.equal(report.state.encoding, 'gzip', 'large snapshots are attached rather than dropped');
    assert.equal(report.detail.stateDropped, undefined);
    assert.ok(new TextEncoder().encode(JSON.stringify(report.state)).length <= MAX_STATE);
    const downloaded = await decodeState(JSON.stringify(report.state, null, 2));
    assert.deepEqual(downloaded, snapshot, 'the downloaded state imports without losing simulation data');
    const restored = endless ? deserializeEndless(downloaded) : deserializeGame(downloaded);
    assert.deepEqual(restored.oil, game.oil);
    assert.equal(restored.clock, game.clock);
  }

  const compression = globalThis.CompressionStream;
  try {
    globalThis.CompressionStream = class { constructor() { throw new Error('unavailable'); } };
    const trimmed = await fitState(big);
    assert.equal(trimmed.state.skidMarks, undefined, 'skid marks go first when compression is unavailable');
    assert.equal(big.state.skidMarks.length, 20_000, 'trimming leaves the original snapshot unchanged');
    assert.ok(deserializeGame(trimmed), 'the trimming fallback remains importable');
    big.state.stacks = Array.from({ length: 40_000 }, () => ({ x: 1, y: 1, layers: [0, 1, 2] }));
    const dropped = await buildBotCrash(info, { snapshot: big });
    assert.equal(dropped.state, undefined);
    assert.equal(dropped.detail.stateDropped, true);
  } finally {
    globalThis.CompressionStream = compression;
  }
  const { randomBytes } = await import('node:crypto');
  const largeValue = `${'x'.repeat(950 * 1024)}${randomBytes(100 * 1024).toString('base64')}`;
  const aboveOldLimit = serializeGame(g);
  aboveOldLimit.state.diagnostic = largeValue;
  assert.ok(new TextEncoder().encode(JSON.stringify(aboveOldLimit)).length > MAX_STATE);
  const largeFitted = await fitState(aboveOldLimit);
  const largeFittedBytes = new TextEncoder().encode(JSON.stringify(largeFitted)).length;
  assert.equal(largeFitted.encoding, 'gzip', 'snapshots above the limit are compressed');
  assert.ok(largeFittedBytes > 64 * 1024 && largeFittedBytes <= MAX_STATE, 'compressed snapshots can exceed the old cap');
  const largeDecoded = await decodeState(JSON.stringify(largeFitted));
  assert.equal(largeDecoded.state.diagnostic, largeValue);

  const uncompressible = serializeGame(g);
  uncompressible.state.inspector.planKey = randomBytes(MAX_STATE).toString('base64');
  const dropped = await buildBotCrash(info, { snapshot: uncompressible });
  assert.equal(dropped.state, undefined);
  assert.equal(dropped.detail.stateDropped, true);

  // Photo scenes strip one at a time, oldest first, so a reported weird
  // (newest) photo keeps its scene; recall copies go before photos copies.
  {
    const snap = serializeGame(g);
    const scene = () => ({ blob: randomBytes(45 * 1024).toString('base64') });
    snap.state.inspections = { seen: [], sigs: {}, photos: {}, areaPhotos: {}, recall: {} };
    for (let i = 0; i < 7; i++) {
      snap.state.inspections.photos[`z${i}`] = { n: i + 1, t: 100 + i * 10, ok: true, scene: scene() };
      snap.state.inspections.recall[`z${i}`] = { key: `z${i}`, photo: { n: i + 1, t: 100 + i * 10, ok: true, scene: scene() } };
    }
    snap.state.inspections.areaPhotos.a0 = { n: 3, t: 125, ok: true, scene: scene() };
    snap.state.photo = { n: 7, t: 160, ok: false, scene: scene() };
    assert.ok(new TextEncoder().encode(JSON.stringify(snap)).length > MAX_STATE);
    const fitted = await fitState(snap);
    assert.equal(fitted.encoding, 'gzip');
    assert.ok(new TextEncoder().encode(JSON.stringify(fitted)).length <= MAX_STATE);
    const decoded = await decodeState(JSON.stringify(fitted));
    const insp = decoded.state.inspections;
    assert.equal(insp.recall.z0.photo.scene, undefined, 'the oldest recall copy strips first');
    assert.ok(insp.photos.z6.scene && insp.recall.z6.photo.scene && decoded.state.photo.scene,
      'the newest photo keeps every scene copy');
    const stripped = [...Object.values(insp.photos), ...Object.values(insp.recall).map((e) => e.photo),
      ...Object.values(insp.areaPhotos)].filter((photo) => !photo.scene);
    assert.ok(stripped.length >= 1 && stripped.length < 15, 'only as many scenes strip as needed');
    assert.ok(stripped.every((photo) => photo.t < 160), 'stripping stops before the newest photo');
    assert.ok(snap.state.inspections.photos.z0.scene, 'the original snapshot is unchanged');
    assert.ok(deserializeGame(decoded), 'the stripped state remains importable');
  }

  // A manual report whose state cannot fit still sends the message.
  {
    const huge = serializeGame(g);
    huge.state.diagnostic = randomBytes(MAX_STATE).toString('base64');
    const report = await buildUserReport({ category: 'feedback', message: 'Band through the red zone',
      level: 22, seed: 7, mode: 'daily', snapshot: huge });
    assert.equal(report.state, undefined);
    assert.equal(report.detail.stateDropped, true);
    assert.match(report.message, /Band through the red zone \(game state too large to attach\)/);
    assert.equal(report.level, 22);
    const slow = await buildSlowTick({ ms: 40, clock: 10 }, { level: 22, snapshot: huge });
    assert.equal(slow.state, undefined);
    assert.equal(slow.detail.stateDropped, true, 'slowdowns flag a dropped state like bot crashes');
  }


  // End-of-level statistics: compact state, headline detail, dedupe-stable.
  {
    const shift = { runOver: { cone: 2 }, skidTiles: 123.4567, hornCount: [3, 4], hornSecs: [1.23456, 2],
      wrongWayCount: [1, 0], barrelRepairCounts: Object.fromEntries(
        Array.from({ length: 10_000 }, (_, i) => [`barrel:${i}`, i % 3])) };
    const info = { shift, derived: { party: true, players: 2, zones: 17, photos: 19,
        camera: { cab: 100, ov: 0, chase: 0 }, parking: 'neat' },
      score: 4368, timeSecs: 1224, hitches: { over25: 12, over50: 0, over100: 0, worst: 31.4, ticks: 73_440 },
      lines: [{ text: 'The tape bot has been informed.', templateId: 'tape.1' }] };
    const stats = buildShiftStats(info, { level: 128, seed: 7, mode: 'host-hard' });
    assert.equal(stats.category, 'shift_stats');
    assert.match(stats.category, /^[a-z][a-z0-9_]{1,31}$/);
    assert.equal(stats.version, VERSION);
    assert.equal(stats.message, 'Level 128 complete: 4368 pts, 20m24s, 12 hitches over 25 ms');
    assert.equal(stats.state.shift.barrelRepairCounts, undefined, 'unbounded id map never ships');
    assert.ok(stats.state.shift.barrelsRepairedTwice > 3000);
    assert.equal(stats.state.shift.hornCount, 7, 'party per-truck arrays aggregate');
    assert.equal(stats.state.botLevel, undefined, 'no bot level in shift statistics');
    assert.equal(stats.detail.botLevel, undefined);
    assert.equal(stats.state.derived.camera, undefined, 'camera time is solo-only');
    assert.deepEqual(stats.state.hitches, { over25: 12, over50: 0, over100: 0, worst: 31, ticks: 73_440 },
      'complete hitch totals keep the pre-existing payload shape');
    assert.deepEqual(stats.detail.hitches, stats.state.hitches);
    const partial = buildShiftStats({ ...info, hitches: { ...info.hitches, partial: true } },
      { level: 128, seed: 7, mode: 'host-hard' });
    assert.equal(partial.state.hitches.partial, true, 'partial hitch totals are flagged in state');
    assert.equal(partial.detail.hitches.partial, true, 'and in detail');
    assert.equal(partial.message, 'Level 128 complete: 4368 pts, 20m24s, 12 hitches over 25 ms (partial)',
      'and in the headline');
    const missing = buildShiftStats({ shift: {}, derived: {}, score: 1, timeSecs: 60 },
      { level: 1, seed: 1, mode: 'solo' });
    assert.equal(missing.state.hitches.partial, true, 'no hitch totals at all reads as partial, not hitch-free');
    assert.equal(missing.state.hitches.ticks, 0);
    const junk = buildShiftStats({ shift: {}, derived: {}, score: 1, timeSecs: 60,
      hitches: { over25: -3, over50: 'x', worst: NaN, ticks: 12.9 } }, { level: 1, seed: 1, mode: 'solo' });
    assert.deepEqual(junk.state.hitches, { over25: 0, over50: 0, over100: 0, worst: 0, ticks: 12, partial: true },
      'junk hitch fields sanitise to zeros and mark partial');
    assert.equal(stats.state.shift.skidTiles, 123.457, 'floats round to 3 decimals');
    assert.ok(new TextEncoder().encode(JSON.stringify(stats.detail)).length <= MAX_DETAIL,
      'detail stays under 4 KB with extreme statistics');
    assert.deepEqual(buildShiftStats(info, { level: 128, seed: 7, mode: 'host-hard' }), stats,
      'identical shift builds an identical payload for server dedupe');
    const solo = buildShiftStats({ ...info, derived: { party: false, camera: { cab: 100, ov: 20, chase: 0 } } },
      { level: 128, seed: 7, mode: 'solo-hard' });
    assert.deepEqual(solo.state.shift.hornCount, [3, 4], 'solo keeps per-truck arrays');
    assert.equal(solo.state.derived.camera.cab, 100, 'solo keeps camera time');
    const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
    const versionFile = readFileSync(new URL('../js/version.js', import.meta.url), 'utf8');
    assert.equal(versionFile.match(/PALLET_POLKA_VERSION = '([^']+)'/)[1], VERSION, 'VERSION comes from js/version.js');
    assert.ok(sw.includes("importScripts('js/version.js')"), 'sw.js imports the shared version');
    assert.ok(sw.includes('const CACHE = self.PALLET_POLKA_VERSION;'), 'sw.js CACHE uses the shared version');
    assert.ok(!/const CACHE = '[^']+';/.test(sw), 'sw.js has no second version literal');
  }

  const posts = [];
  const fetchFn = (url, opts) => { posts.push({ url, opts }); return Promise.reject(new Error('offline')); };
  for (let i = 0; i < 12; i++) reportCrash(r, { fetchFn, now: 1000 + i });
  assert.equal(posts.length, 10, 'at most 10 per minute');
  assert.equal(posts[0].url, 'https://gameapi.gnutt.se/api/games/forklift/crashes');
  assert.equal(posts[0].opts.method, 'POST');
  assert.equal(typeof posts[0].opts.body, 'string', 'plain-text body avoids a CORS preflight');
  assert.equal(reportCrash(r, { fetchFn, now: 70_000 }), true, 'the window slides');
  assert.equal(reportCrash(r, { fetchFn: () => { throw new Error('x'); }, now: 200_000 }), true, 'never throws');
  let userPost;
  assert.equal(await submitUserReport(feedback, {
    fetchFn: async (url, opts) => { userPost = { url, opts }; return { ok: true }; },
    now: 300_000,
  }), true);
  assert.equal(userPost.url, 'https://gameapi.gnutt.se/api/games/forklift/crashes');
  assert.deepEqual(JSON.parse(userPost.opts.body), feedback);
  assert.equal(await submitUserReport(feedback, { fetchFn: async () => ({ ok: false }), now: 300_001, retryDelayMs: 0 }), false);
  // A rejected fetch ("Failed to fetch") retries with the state, then falls
  // back to the message alone rather than losing a hand-typed report.
  {
    const bodies = [];
    let calls = 0;
    const flaky = async (url, opts) => {
      bodies.push(JSON.parse(opts.body));
      if (++calls < 3) throw new Error('Failed to fetch');
      return { ok: true };
    };
    assert.equal(await submitUserReport(slowdown, { fetchFn: flaky, now: 300_002, retryDelayMs: 0 }), true,
      'the stateless fallback lands after two fetch failures');
    assert.equal(bodies.length, 3);
    assert.ok(bodies[0].state && bodies[1].state, 'the retry keeps the state');
    assert.equal(bodies[2].state, undefined, 'the fallback drops the state');
    assert.match(bodies[2].message, /Slow frame rate.*state could not be attached/);
    assert.equal(bodies[2].detail.stateDropped, true);
    let recovered = 0;
    assert.equal(await submitUserReport(slowdown, {
      fetchFn: async () => { if (++recovered === 1) throw new Error('Failed to fetch'); return { ok: true }; },
      now: 300_003, retryDelayMs: 0,
    }), true, 'one hiccup recovers on the retry, state intact');
    assert.equal(recovered, 2);
  }
  // Statistics queue behind the shared rate limit instead of dropping.
  {
    const sentBodies = [];
    const fetchFn = (url, opts) => { sentBodies.push(JSON.parse(opts.body)); return Promise.resolve({ ok: true }); };
    for (let i = 0; i < 10; i++) reportCrash(r, { fetchFn, now: 400_000 + i });
    let timer = null;
    const stats = buildShiftStats({ shift: {}, derived: {}, score: 1, timeSecs: 60,
      hitches: { over25: 0, ticks: 3600 } }, { level: 1, seed: 1, mode: 'solo' });
    assert.equal(reportShiftStats(stats, { fetchFn, now: 400_100,
      setTimeoutFn: (fn, wait) => { timer = { fn, wait }; return { unref() {} }; } }), 'queued',
      'rate-limited statistics queue instead of dropping');
    assert.ok(timer && timer.wait > 59_000 && timer.wait <= 60_001, 'retry waits out the window');
    timer.fn();
    assert.equal(sentBodies.at(-1).category, 'shift_stats', 'queued statistics send on retry');
  }
  // A failed fetch retries instead of silently losing the summary.
  {
    const bodies = [];
    let calls = 0;
    const fetchFn = (url, opts) => {
      calls++;
      if (calls === 1) return Promise.reject(new Error('offline'));
      bodies.push(JSON.parse(opts.body));
      return Promise.resolve({ ok: true });
    };
    const stats = buildShiftStats({ shift: {}, derived: {}, score: 2, timeSecs: 61,
      hitches: { over25: 0, ticks: 3660 } }, { level: 1, seed: 1, mode: 'solo' });
    let timer = null;
    assert.equal(reportShiftStats(stats, { fetchFn, now: 500_000,
      setTimeoutFn: (fn, wait) => { timer = { fn, wait }; return { unref() {} }; } }), true);
    await Promise.resolve(); await Promise.resolve();
    assert.ok(timer, 'fetch failure schedules a retry');
    timer.fn();
    assert.equal(bodies.at(-1)?.category, 'shift_stats', 'summary lands on the retry');
  }
}

// Oil barrels score by remaining oil: one unit, 100 full/straight, 50
// empty/straight, linear in between, placement capped at another 50.
{
  const barrel = (x, y, dropped, crash = 0) => ({
    x, y, layers: [6, 6], rots: [0, 0], offs: [{ x: 0, y: 0 }, { x: 0, y: 0 }], a: 0,
    pen: [{ crash, sq: 0, barrelPart: 'base', barrelId: 'barrel:test', oilDropped: dropped, oilFraction: 0 },
      { crash, sq: 0, barrelPart: 'top', barrelId: 'barrel:test' }],
  });
  const g = newGame(3, 0, true);
  flatWorld(g);
  g.zones = [{ x: 10, y: 5, color: 6, count: 1 }];
  g.stacks = [barrel(10, 5, 0)];
  assert.equal(maxScore(g), 100, 'a barrel pair is one 100-point unit');
  assert.equal(score(g), 100, 'full barrel standing straight');
  assert.deepEqual(zonePoints(g, g.zones[0]), { n: 2, base: 100, total: 100, crash: 0, oil: 0, square: 0 });
  g.stacks = [barrel(10, 5, 50)];
  assert.equal(score(g), 50, 'empty barrel standing straight');
  assert.equal(zonePoints(g, g.zones[0]).oil, 50);
  g.stacks = [barrel(10, 5, 25)];
  assert.equal(score(g), 75, 'half-full barrel');
  const crooked = barrel(10, 5, 0);
  crooked.rots = [Math.PI / 4, Math.PI / 4]; crooked.a = Math.PI / 4;
  g.stacks = [crooked];
  assert.equal(score(g), 50, 'full but maximally crooked loses the placement 50');
  assert.equal(zonePoints(g, g.zones[0]).square, 50, 'placement loss is capped per barrel, not per layer');
  const crookedEmpty = barrel(10, 5, 50);
  crookedEmpty.rots = [Math.PI / 4, Math.PI / 4]; crookedEmpty.a = Math.PI / 4;
  g.stacks = [crookedEmpty];
  assert.equal(score(g), 0, 'empty and crooked scores nothing');
  // Crash damage alone costs nothing; only the oil that leaks out does.
  g.stacks = [barrel(10, 5, 0, 20)];
  assert.equal(score(g), 100, 'damaged but still full barrel keeps its points');
  assert.equal(lostBreakdown(g).crash, 0, 'barrel crash is not in the crash figures');
  // Leaked oil outside a zone is already deducted, like crash damage.
  g.stacks = [barrel(4, 4, 25)];
  assert.equal(score(g), -25, 'oil lost from a loose barrel is deducted live');
  assert.equal(lostBreakdown(g).oil, 25);
}

// The scoring oil level locks with scoreTime: the barrel keeps leaking
// physically, but the score holds until a poke moves scoreTime.
{
  const g = newGame(3, 0, true);
  flatWorld(g);
  g.zones = [{ x: 10, y: 5, color: 6, count: 1 }];
  const st = {
    x: 10, y: 5, layers: [6, 6], rots: [0, 0], offs: [{ x: 0, y: 0 }, { x: 0, y: 0 }], a: 0,
    pen: [{ crash: 2, sq: 0, barrelPart: 'base', barrelId: 'barrel:lock', oilDropped: 0, oilFraction: 0 },
      { crash: 2, sq: 0, barrelPart: 'top', barrelId: 'barrel:lock' }],
  };
  g.stacks = [st];
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  g.started = true;
  update(g, null, 1 / 60); // solved: scoreTime and oil lock here
  const lockedScore = score(g);
  assert.equal(lockedScore, 100);
  for (let i = 0; i < 60 * 20; i++) update(g, null, 1 / 60);
  assert.ok(st.pen[0].oilDropped > 5, 'the barrel kept leaking physically');
  assert.equal(score(g), lockedScore, 'but the locked score did not move');
  st.touched = true; st.x += 0.05; // a poke that forces reinspection
  update(g, null, 1 / 60);
  const pokedScore = score(g);
  assert.ok(pokedScore < lockedScore, 'the poke re-locks at the lower level');
  for (let i = 0; i < 60 * 20; i++) update(g, null, 1 / 60);
  assert.equal(score(g), pokedScore, 'and it locks again after the poke');
}

// Repairing a barrel at the station tapes it shut over time and the drain
// grate there swallows the spill while it leaks.
{
  const g = newGame(3, 0, true);
  flatWorld(g);
  g.zones = [];
  const st = {
    x: g.repair.x, y: g.repair.y, layers: [6, 6], rots: [0, 0], offs: [{ x: 0, y: 0 }, { x: 0, y: 0 }], a: 0,
    pen: [{ crash: 10, sq: 0, barrelPart: 'base', barrelId: 'barrel:repair', oilDropped: 10, oilFraction: 0 },
      { crash: 10, sq: 0, barrelPart: 'top', barrelId: 'barrel:repair' }],
  };
  g.stacks = [st];
  Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
  for (let i = 0; i < 60 * 15; i++) update(g, null, 1 / 60);
  assert.deepEqual(st.pen.map((p) => p.crash), [0, 0], 'barrel repaired like a box, halves in parallel');
  assert.equal(g.oil.length, 0, 'the repair-station grate swallowed the spill');
  const dropped = st.pen[0].oilDropped + st.pen[0].oilFraction;
  assert.ok(dropped > 10, 'it leaked while being repaired');
  for (let i = 0; i < 60 * 10; i++) update(g, null, 1 / 60);
  assert.equal(st.pen[0].oilDropped + st.pen[0].oilFraction, dropped, 'the leak stopped after repair');
}


// Normal mode (internal hard) hides damage/oil deductions until the inspector
// photographs the stack; Easy mode shows them immediately. Placement points
// show at once in both.
{
  const setup = (hard) => {
    const g = newGame(1, 0, hard);
    flatWorld(g);
    g.zones = [{ x: 12, y: 5, color: 0, count: 1 }, { x: 14, y: 5, color: 6, count: 1 }];
    const box = { x: 12, y: 5, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], a: 0, pen: [{ crash: 20, sq: 0 }] };
    const barrel = { x: 14, y: 5, layers: [6, 6], rots: [0, 0], offs: [{ x: 0, y: 0 }, { x: 0, y: 0 }], a: 0,
      pen: [{ crash: 0, sq: 0, barrelPart: 'base', barrelId: 'b:hidden', oilDropped: 25, oilFraction: 0 },
        { crash: 0, sq: 0, barrelPart: 'top', barrelId: 'b:hidden' }] };
    g.stacks = [box, barrel];
    Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
    return { g, box, barrel };
  };
  const normal = setup(true);
  assert.equal(score(normal.g, true), 200, 'Normal live score: placement points only, deductions hidden');
  assert.deepEqual([lostBreakdown(normal.g, true).crash, lostBreakdown(normal.g, true).oil], [0, 0], 'Normal HUD breakdown hides crash and oil');
  assert.equal(score(normal.g), 155, 'final score counts every deduction');
  // Inspector photographs the box stack: its crash deduction appears, oil stays hidden.
  const key = '12,5,0';
  normal.g.inspections = { seen: [key], sigs: { [key]: stackSig(normal.box) }, photos: { [key]: { pens: [{ shift: 0 }] } } };
  assert.equal(score(normal.g, true), 180, 'photographed stack deduction revealed');
  assert.equal(lostBreakdown(normal.g, true).crash, 20);
  assert.equal(lostBreakdown(normal.g, true).oil, 0, 'unphotographed barrel oil still hidden');
  const easy = setup(false);
  assert.equal(score(easy.g, true), 155, 'Easy live score deducts immediately');
  assert.deepEqual([lostBreakdown(easy.g, true).crash, lostBreakdown(easy.g, true).oil], [20, 25]);
}

// Normal mode: the floating damage indicator still shows at the moment of
// damage (box and barrel), but it does not make the deduction known — the
// live score overview hides it until the inspector photographs the stack.
{
  const damageRun = (zone, stack) => {
    const g = newGame(1, 0, true);
    flatWorld(g);
    g.zones = [zone];
    g.stacks = [stack];
    const f = g.fl;
    f.x = 6; f.y = 5; f.a = 0; f.speed = 0;
    const before = score(g, true);
    driveUntil(g, 10, 8);
    g.H = 2;
    assert.equal(forkDown(g), 'blocked', 'forks lowered through the stack damage it');
    return { g, stack, before };
  };
  const box = damageRun({ x: 10, y: 5, color: 0, count: 2 },
    { x: 10, y: 5, layers: [0, 0], rots: [0, 0], offs: [{ x: 0, y: 0 }, { x: 0, y: 0 }], a: 0 });
  const boxHit = box.g.hits.find((h) => h.pts);
  assert.ok(boxHit && boxHit.pts === 10 && !boxHit.hidden, 'Normal box damage floats up at once');
  assert.equal(score(box.g, true), box.before, 'live score unchanged by unphotographed damage');
  assert.equal(lostBreakdown(box.g, true).crash, 0, 'HUD breakdown still hides the crash');
  assert.equal(box.stack.pen[1].knownCrash, undefined, 'floating indicator does not make the deduction known');
  const key = '10,5,0';
  box.g.inspections = { seen: [key], sigs: { [key]: stackSig(box.stack) }, photos: { [key]: { pens: [{ shift: 0 }] } } };
  assert.equal(score(box.g, true), box.before - 10, 'deduction enters the overview at the inspector photo');
  const barrel = damageRun({ x: 10, y: 5, color: 6, count: 1 },
    { x: 10, y: 5, layers: [6, 6], rots: [0, 0], offs: [{ x: 0, y: 0 }, { x: 0, y: 0 }], a: 0,
      pen: [{ crash: 0, sq: 0, barrelPart: 'base', barrelId: 'b:indicator', oilDropped: 0, oilFraction: 0 },
        { crash: 0, sq: 0, barrelPart: 'top', barrelId: 'b:indicator' }] });
  const barrelHit = barrel.g.hits.find((h) => h.pts);
  assert.ok(barrelHit && barrelHit.pts === 10 && !barrelHit.hidden, 'Normal barrel damage floats up at once');
  assert.equal(score(barrel.g, true), barrel.before, 'live score unchanged by unphotographed barrel damage');
}

// Repair completion: small popup, and a known deduction comes back; an
// unknown one stays hidden with the final score still correct.
{
  const repairRun = (hard, pen) => {
    const g = newGame(3, 0, hard);
    flatWorld(g);
    g.zones = [];
    const st = { x: g.repair.x, y: g.repair.y, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], a: 0, pen: [pen] };
    g.stacks = [st];
    Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
    const before = score(g, true);
    for (let i = 0; i < 60 * 15 && pen.crash > 0; i++) update(g, null, 1 / 60);
    return { g, st, pen, before };
  };
  const known = repairRun(true, { crash: 10, sq: 0, reportedDamage: true, knownCrash: 10 });
  assert.equal(known.before, -10, 'known deduction stays visible while the box is at the station');
  assert.equal(known.pen.crash, 0);
  assert.equal(score(known.g, true), 0, 'known deduction removed when repair completes');
  assert.equal(score(known.g), 0, 'final score correct, no phantom deduction');
  assert.ok(known.g.hits.some((h) => h.repaired), 'repair-done popup triggered');
  const unknown = repairRun(true, { crash: 10, sq: 0 });
  assert.equal(unknown.before, 0, 'unknown deduction hidden in Normal');
  assert.equal(score(unknown.g, true), 0, 'nothing visible changes when an unknown deduction is repaired');
  assert.equal(score(unknown.g), 0, 'final score correct');
  assert.ok(unknown.g.hits.some((h) => h.repaired), 'popup still shows for unknown damage');
  const easy = repairRun(false, { crash: 10, sq: 0 });
  assert.equal(easy.before, -10, 'Easy deduction visible immediately');
  assert.equal(score(easy.g, true), 0, 'Easy deduction removed when repair completes');
  assert.ok(easy.g.hits.some((h) => h.repaired));
}

// Mode rename: Easy checkbox checked = Easy, unchecked = Normal; the stored
// forklift-hard value is unchanged so old settings migrate as-is.
{
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const source = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  assert.match(html, /id="easyOpt"> Easy mode/, 'splash checkbox is Easy mode');
  assert.match(html, /id="menuEasyOpt"> Easy mode/, 'menu checkbox is Easy mode');
  assert.doesNotMatch(html, /Hard mode/, 'no Hard mode label remains');
  assert.match(source, /easyOpt\.checked = !hard;/, 'checked means Easy (internal hard off)');
  assert.match(source, /localStorage\.setItem\('forklift-hard', easyOpt\.checked \? '0' : '1'\)/, 'storage value unchanged: 1 = Normal');
  assert.match(source, /let hard = localStorage\.getItem\('forklift-hard'\) === '1';/, 'old setting read as before; fresh player defaults to Easy');
}
