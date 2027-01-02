import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

// Minimal browser stubs so js/input.js loads in Node
const stub = () => ({ addEventListener() {}, querySelectorAll: () => [], getElementById: () => null });
globalThis.document = stub();
globalThis.window = stub();
let pad = null;
Object.defineProperty(globalThis, 'navigator', { value: { getGamepads: () => [pad] }, configurable: true });
const { createInput, createCameraPointerInput, hasGameplayInput } = await import('../js/input.js');

import { drive } from '../js/forklift.js';
import { newGame, update, forkDown } from '../js/game.js';
import { ensureHitches } from '../js/shiftreport.js';
import { createLocal } from '../js/local.js';
import { CHASE_TILT, CHASE_TILES, CHASE_DEFAULT, chaseTiles, chaseZoom, overviewRotation } from '../js/gl/camera.js';
import { repairArrowWanted, repairHintWanted, setRepairForce, setRepairTip, setSorterHint, gpsTargets, repairForceOn, repairTipVisible } from '../js/repairhint.js';
import { barrelTutorialStep, nearestSorterPad, BARREL_LEAK_KEY, BARREL_REFILL_KEY, BARREL_REFILL_WATCH_KEY } from '../js/barreltutorial.js';
import { hitRows } from '../js/gl/overlay.js';
import { runUnfocusedEnabled, setRunUnfocusedEnabled, RUN_UNFOCUSED_KEY, shouldAutopause, pauseBannerRect, pauseBannerHit } from '../js/autopause.js';
import { createRepairBanner, repairBannerWanted, REPAIR_BANNER_SECS } from '../js/repairbanner.js';
import { TUTORIAL_PARTS, loadTutorialParts, partDone, allTutorialPartsDone, tutorialCheckboxChecked, markTutorialPart, setExistingTutorialParts, hasDamagedBox, hasTumbledBox } from '../js/tutorialparts.js';
const mkPad = ({ axes = [0, 0, 0, 0], pressed = [] } = {}) => ({
  connected: true, mapping: 'standard', axes,
  buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i) })),
});

assert.equal(hasGameplayInput({ lookL: true }), false, 'camera input does not resume a saved game');
assert.equal(hasGameplayInput({ thr: 0.1 }), true, 'driving input resumes a saved game');
assert.equal(hasGameplayInput({ forkUp: true }), true, 'fork input resumes a saved game');

// Gallery dismissal consumes one fresh input and waits for held controller buttons to be released.
{
  const source = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  const setup = source.slice(source.indexOf('function continueAfterGallery()'), source.indexOf('function toggleChase()'));
  const listeners = {}, calls = [];
  let pads = [];
  const context = {
    window: { addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); } },
    game: { status: 'won' }, view: {}, mp: null, roundDisplay: null,
    galleryPhase: null, gallerySeen: null, galleryReadyGame: null, galleryPadPrev: new Map(), galleryPadBlocked: false,
    splashOn: false, recordOpen: false, crashOpen: false,
    roundPanel: {}, roundReadyButton: { click: () => calls.push('ready') },
    input: { clear() {}, setPadBlocked: (blocked) => calls.push(blocked ? 'blocked' : 'unblocked') },
    standardPads: () => pads, nextLevel: () => calls.push('next'), setTimeout: (fn) => fn(),
    performance: { now: () => 0 }, roundScoreMessage: {}, updateRoundDisplay() {}, sendShiftStats() {},
  };
  runInNewContext(setup, context);
  const event = (extra = {}) => ({ preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; }, ...extra });
  context.beginGallery();
  assert.equal(context.view.gallery, 'scores', 'continue begins with the timed score display');
  const advance = source.match(/  if \(galleryPhase && now >= galleryPhase\.until\) view\.gallery = 'photos';/)[0];
  context.now = 2999;
  runInNewContext(advance, context);
  assert.equal(context.view.gallery, 'scores');
  context.now = 3000;
  runInNewContext(advance, context);
  assert.equal(context.view.gallery, 'photos', 'scores give way to photos after three seconds');
  const repeat = event({ repeat: true });
  listeners.keydown[0](repeat);
  assert.equal(context.view.gallery, 'photos');
  const key = event();
  listeners.keydown[0](key);
  assert.ok(key.prevented && key.stopped);
  assert.equal(calls.filter((c) => c === 'next').length, 1);
  listeners.keydown[0](event());
  assert.equal(calls.filter((c) => c === 'next').length, 1, 'a second event cannot repeat the action');

  context.beginGallery();
  const touch = event({ pointerType: 'touch' });
  listeners.pointerdown[0](touch);
  assert.ok(touch.prevented && touch.stopped, 'a touch on a photo or control is consumed');
  const touchStart = event({ cancelable: true, touches: [{}] });
  listeners.touchstart[0](touchStart);
  assert.ok(touchStart.stopped, 'the same touch does not reach on-screen controls');
  listeners.touchend[0](event({ cancelable: true, touches: [] }));

  pads = [{ index: 1, gp: mkPad({ pressed: [3] }) }];
  context.beginGallery();
  context.pollGalleryPads();
  assert.equal(context.view.gallery, 'scores', 'a button held before the gallery cannot dismiss it');
  pads = [{ index: 1, gp: mkPad() }];
  context.pollGalleryPads();
  pads = [{ index: 1, gp: mkPad({ pressed: [3] }) }];
  context.pollGalleryPads();
  assert.equal(context.view.gallery, false);
  assert.equal(context.galleryPadBlocked, true, 'the dismissing controller remains blocked while held');
  pads = [{ index: 1, gp: mkPad() }];
  context.pollGalleryPads();
  assert.equal(context.galleryPadBlocked, false);

  context.mp = { role: 'guest', hostObserver: true };
  context.beginGallery();
  context.dismissGallery();
  assert.equal(context.view.gallery, 'waiting', 'guests wait for the host after dismissing the heap');
  context.galleryReadyGame = context.game;
  context.mp.guest = { ready: (id) => calls.push(id) };
  const showRound = source.match(/function showRound\(state\) \{[\s\S]*?\n\}/)[0];
  runInNewContext(showRound, context);
  context.showRound({ id: 17, remaining: 10, eligible: true, ready: false });
  assert.equal(calls.at(-1), 17, 'the pending ready is sent when the round arrives');
  assert.equal(context.roundReadyButton.disabled, true);
}

// Gallery blocking suppresses held gamepad controls until the main loop permits them again.
{
  const inp = createInput({});
  pad = mkPad({ pressed: [0, 7] });
  inp.setPadBlocked(true);
  assert.equal(inp.state().forkUp, false);
  assert.equal(inp.state().thr, 0);
  pad = mkPad();
  inp.state();
  inp.setPadBlocked(false);
  pad = mkPad({ pressed: [0] });
  assert.equal(inp.state().forkUp, true);
  pad = null;
}

// Camera-menu overview rotation is available to observers, persisted, and restored independently of game state.
{
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const mainPage = html.split('<div class="page" data-page="main">')[1].split('<div class="page"')[0];
  const cameraPage = html.split('<div class="page" data-page="camera" hidden>')[1].split('<div class="page"')[0];
  assert.ok(!mainPage.includes('id="overviewRotation"'));
  assert.match(mainPage, /<button[^>]*data-go="camera"[^>]*data-observer/);
  assert.match(cameraPage, /<label[^>]*data-observer[^>]*>[^<]*<span>Overview rotation<\/span>[\s\S]*?id="overviewRotation"/);
  const source = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  const setup = source.slice(source.indexOf("const overviewRotationSel ="), source.indexOf("setBareForks(", source.indexOf("const overviewRotationSel =")));
  const data = new Map(), listeners = {};
  const slider = { addEventListener: (type, fn) => { listeners[type] = fn; } };
  const output = {};
  const context = {
    document: { getElementById: (id) => id === 'overviewRotation' ? slider : output },
    localStorage: { setItem: (key, value) => data.set(key, value), getItem: (key) => data.get(key) ?? null },
    view: { overviewYaw: overviewRotation(null) }, overviewRotation,
  };
  runInNewContext(setup, context);
  assert.equal(slider.value, 5);
  assert.equal(output.textContent, '5°');
  for (const degrees of [-45, 0, 45]) {
    slider.value = String(degrees);
    listeners.input();
    assert.equal(data.get('forklift-overview-rotation'), String(degrees));
    assert.equal(context.view.overviewYaw, overviewRotation(data.get('forklift-overview-rotation')));
    assert.equal(output.textContent, `${degrees}°`);
  }
}

// The repair GPS checkbox is gone with the old repair arrow (roof alternative arrow,
// always on); both old GPS keys are dropped at startup.
{
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const camera = html.split('<div class="page" data-page="camera" hidden>')[1].split('<div class="page"')[0];
  assert.doesNotMatch(camera, /repairGpsOpt/, 'no repair GPS checkbox any more');
  assert.doesNotMatch(camera, /zoneGpsOpt/, 'no drop-zone GPS checkbox any more');
  const source = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /repairGpsOpt|zoneGpsOpt/, 'main no longer wires a GPS option');
  const setup = source.slice(source.indexOf('// Navigation has no option'), source.indexOf('const chaseZoomSel ='));
  const data = new Map([['forklift-zone-gps', '0'], ['forklift-repair-gps', '0']]);
  runInNewContext(setup, {
    localStorage: {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => data.set(key, value),
      removeItem: (key) => data.delete(key),
    },
  });
  assert.equal(data.has('forklift-zone-gps'), false, 'the old zone GPS key is dropped');
  assert.equal(data.has('forklift-repair-gps'), false, 'the old repair GPS key is dropped');
}

// The repair tip and its highlight follow the visible banner, independently of the route.
{
  const source = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  const setup = source.slice(source.indexOf('let repairTipOn = false;'), source.indexOf('function showTutorial()'));
  const data = new Map(), classes = new Set(['hide']);
  const context = {
    mp: null, game: { status: 'play', repair: {}, carried: [1], carriedPen: [{ crash: 1 }] },
    splashOn: false, view: { menuOpen: false }, tipUntil: 0, tutStep: 0, tutorialOn: true, barrelTutStep: 0,
    localStorage: { getItem: (key) => data.get(key), setItem: (key, value) => data.set(key, value) },
    REPAIRED_KEY: 'repaired', repairArrowWanted, repairHintWanted, setRepairForce, setRepairTip,
    tutorialParts: {}, partDone, markTutorialPartDone: (id) => { context.tutorialParts[id] = true; },
    tutorialEl: { classList: { remove: (c) => classes.delete(c) }, innerHTML: '' },
    showTutorial: () => classes.add('hide'),
  };
  runInNewContext(setup, context);
  context.checkRepairTip();
  assert.equal(repairForceOn(), false, 'no tutorial force outside the barrel sequence');
  assert.equal(repairTipVisible(), true);
  assert.equal(classes.has('hide'), false);
  context.tipUntil = 1;
  context.checkRepairTip();
  assert.equal(repairTipVisible(), false, 'another tip hides the station highlight');
  assert.equal(repairForceOn(), false, 'another tip does not force the roof arrow');
  context.tipUntil = 0;
  context.tutorialParts = { repair: true };
  context.checkRepairTip();
  assert.equal(repairTipVisible(), false, 'the station is not highlighted after the first repair');
  assert.equal(repairForceOn(), false, 'no force after the first repair either');
  context.mp = { observer: true };
  context.checkRepairTip();
  assert.equal(repairForceOn(), false);
  assert.equal(repairTipVisible(), false);
  // Tips are locked behind the tutorial toggle; the roof route arrow is not a tip.
  context.mp = null; context.tutorialParts = {}; context.tutorialOn = false;
  context.checkRepairTip();
  assert.equal(repairTipVisible(), false, 'no repair tip or highlight with the tutorial off');
  assert.equal(repairForceOn(), false, 'roof repair arrow keeps its own gating, tutorial off');
  // Barrel tutorial step 1 forces roof arrow + highlight even for uninspected
  // damage in Normal, and owns the banner.
  context.game = { status: 'play', hard: true, repair: { x: 9, y: 9 }, carried: [6], carriedPen: [{ crash: 5, barrelPart: 'base' }] };
  context.barrelTutStep = 1;
  context.tutorialEl.innerHTML = 'barrel box';
  context.checkRepairTip();
  assert.equal(repairForceOn(), true, 'barrel tutorial forces the roof repair arrow');
  assert.equal(repairTipVisible(), true, 'barrel tutorial highlights the station');
  assert.equal(context.tutorialEl.innerHTML, 'barrel box', 'generic repair tip does not overwrite the barrel box');
  context.barrelTutStep = 0;
}

// Barrel leak/refill tutorial sequence state machine.
{
  const barrel = (id, crash, dropped, tape = 0) => [
    { barrelPart: 'base', barrelId: id, crash, oilDropped: Math.floor(dropped), oilFraction: dropped % 1, tape },
    { barrelPart: 'top', barrelId: id, crash: 0 },
  ];
  const damaged = barrel('b1', 10, 5), repairedPart = barrel('b1', 0, 20, 2), repairedFull = barrel('b1', 0, 0, 2);
  let r = barrelTutorialStep({ tutorialOn: false, carriedPens: damaged, allPens: damaged });
  assert.deepEqual([r.step, r.leakState], [0, ''], 'nothing advances with the tutorial off');
  r = barrelTutorialStep({ tutorialOn: true, carriedPens: [], allPens: damaged });
  assert.deepEqual([r.step, r.leakState], [0, 'seen'], 'damage seen; box waits for the barrel on the forks');
  r = barrelTutorialStep({ tutorialOn: true, leakState: r.leakState, carriedPens: damaged, allPens: damaged });
  assert.equal(r.step, 1, 'leak box up while the damaged barrel is carried');
  r = barrelTutorialStep({ tutorialOn: true, leakState: r.leakState, carriedPens: repairedPart, allPens: repairedPart });
  assert.deepEqual([r.step, r.leakState, r.refillState], [2, 'done', 'seen'], 'repaired barrel carried completes step 1 and starts refill step');
  assert.deepEqual(r.watchIds, ['b1']);
  r = barrelTutorialStep({ tutorialOn: true, leakState: r.leakState, refillState: r.refillState, watchIds: r.watchIds, carriedPens: [], allPens: repairedPart });
  assert.equal(r.step, 0, 'refill box down while the barrel sits at the sorter');
  r = barrelTutorialStep({ tutorialOn: true, leakState: r.leakState, refillState: r.refillState, watchIds: r.watchIds, carriedPens: [], allPens: repairedFull });
  assert.deepEqual([r.step, r.refillState, r.watchIds], [0, 'done', []], 'full refill completes the sequence');
  // Regression: holding a damaged, uninspected barrel starts step 1 even
  // after the step tutorial has finished (tutStep -1) as long as the
  // tutorial toggle is still on; with the toggle off nothing starts.
  {
    const mainSrc = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
    const setup = mainSrc.slice(mainSrc.indexOf('let barrelTutStep = 0;'),
      mainSrc.indexOf('// Called with the result of every fork action'));
    const run = (tutorialOn) => {
      const data = new Map();
      const context = {
        mp: null, splashOn: false, view: { menuOpen: false }, tutStep: -1, tutorialOn, tipUntil: 0,
        game: { carriedPen: damaged, stacks: [], fl: { x: 0, y: 0 }, sorterPads: [] },
        localStorage: { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) },
        BARREL_LEAK_KEY, BARREL_REFILL_KEY, BARREL_REFILL_WATCH_KEY,
        barrelTutorialStep, nearestSorterPad, setSorterHint: () => {}, showTutorial: () => {},
        tutorialParts: {}, partDone, markTutorialPartDone: () => {},
        tutorialEl: { classList: { remove: () => {} }, innerHTML: '' },
      };
      runInNewContext(setup, context);
      return [context.checkBarrelTutorial(), context.tutorialEl.innerHTML];
    };
    const [step, banner] = run(true);
    assert.equal(step, 1, 'damaged barrel on the forks starts the repair tutorial, inspected or not');
    assert.ok(banner.includes('leaks oil'), 'leak box is shown');
    assert.deepEqual(run(false), [0, ''], 'tutorial toggle off: no barrel tutorial');
  }
  const g = { fl: { x: 0, y: 0 }, sorterPads: [{ id: 'far', x: 20, y: 0 }, { id: 'near', x: 8, y: 0 }] };
  assert.equal(nearestSorterPad(g).id, 'near', 'sorter arrow aims at the nearest workplace');
  setSorterHint(nearestSorterPad(g));
  assert.deepEqual(gpsTargets(g).sorter, { id: 'near', x: 8, y: 0 }, 'sorter GPS target is the nearest pad');
  setSorterHint(null);
  assert.equal(gpsTargets(g).sorter, null);
  const main = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  assert.ok(main.includes("repairBanner.show('✔ Repair finished'"), 'manual repair completion is a banner, not a toast');
  assert.ok(main.includes("repairBanner.show('✔ Sorter repair finished'"), 'sorter repair completion reuses the banner');
  assert.ok(main.includes('!h.repairedBySorter'), 'sorter layers do not banner one by one');
  assert.ok(!main.includes("showReportToast('✔ Repaired')"), 'the repair toast is gone');
  const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
  const toast = css.match(/#reportToast \{[^}]*\}/)[0];
  assert.ok(toast.includes('var(--splash1)') && toast.includes('var(--border)') && toast.includes('border-radius: 10px'), 'toast uses the end-of-level panel language');
  assert.ok(!toast.includes('999px'), 'toast is no longer a pill');
  const views = readFileSync(new URL('../js/gl/views.js', import.meta.url), 'utf8');
  assert.ok(views.includes('if (h.repaired) continue') && !views.includes('h.hidden'), 'damage indicators draw in Normal; no repaired label at the station');
  // Regression: repair completion showed '-undefined' over the station.
  for (const h of [{ repaired: true }, {}, { pts: undefined }, { pts: NaN }]) {
    assert.deepEqual(hitRows(h), [], 'hits without an amount render no label');
    assert.ok(!JSON.stringify(hitRows(h)).includes('undefined'));
  }
  assert.equal(hitRows({ pts: 5 })[0][0].text, '−5', 'real damage still labels');
}

// Tutorial parts: per-part flags, checkbox derivation, manual toggle scope,
// legacy migration, and the new box-damage / tumbled detectors.
{
  const store = (init = {}) => {
    const data = new Map(Object.entries(init));
    return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k) };
  };
  // Fresh player: nothing completed, checkbox checked (parts remain).
  let st = store();
  let flags = loadTutorialParts(st);
  assert.deepEqual(flags, {});
  assert.equal(tutorialCheckboxChecked(flags), true, 'checked while parts remain');
  assert.equal(allTutorialPartsDone(flags), false);
  // Completing parts one by one; checkbox unchecks only when all are done.
  for (const { id } of TUTORIAL_PARTS) {
    assert.equal(tutorialCheckboxChecked(flags), true, `still checked before ${id}`);
    flags = markTutorialPart(st, flags, id, true);
  }
  assert.equal(allTutorialPartsDone(flags), true);
  assert.equal(tutorialCheckboxChecked(flags), false, 'unchecked once every part has run');
  assert.deepEqual(loadTutorialParts(st), flags, 'flags persist');
  // Manual toggle affects existing parts only: a future part's flag
  // (unknown id) survives both marking done and resetting.
  flags = { ...flags, 'future-part': true };
  flags = setExistingTutorialParts(st, flags, false);
  assert.equal(partDone(flags, 'steps'), false, 'manual check resets existing parts');
  assert.equal(flags['future-part'], true, 'future part unaffected by manual reset');
  assert.equal(tutorialCheckboxChecked(flags), true);
  flags = setExistingTutorialParts(st, flags, true);
  assert.equal(allTutorialPartsDone(flags), true, 'manual uncheck marks existing parts done');
  assert.equal(flags['future-part'], true, 'future part unaffected by manual completion');
  // A part added later starts uncompleted even after a manual all-done:
  // simulate by checking a flags object missing the newest part.
  const beforeTumbled = { ...flags }; delete beforeTumbled.tumbled;
  assert.equal(tutorialCheckboxChecked(beforeTumbled), true, 'new part makes the checkbox checked again');
  // Migration from pre-parts keys keeps completed parts.
  st = store({
    'forklift-tutorial-done': '1', 'forklift-ceiling-tip': '1', 'forklift-repaired': '1',
    'forklift-barrel-leak-tutorial': 'done', 'forklift-barrel-refill-tutorial': 'seen',
  });
  flags = loadTutorialParts(st);
  assert.deepEqual(Object.keys(flags).sort(), ['ceiling', 'repair', 'steps'],
    'legacy keys migrate; barrel needs both halves done');
  st = store({ 'forklift-barrel-leak-tutorial': 'done', 'forklift-barrel-refill-tutorial': 'done' });
  assert.equal(loadTutorialParts(st).barrel, true, 'barrel part migrates when leak+refill done');
  // Once the parts key exists, legacy keys no longer re-migrate (a manual
  // reset is not undone by stale legacy keys).
  st = store({ 'forklift-tutorial-parts': '{}', 'forklift-tutorial-done': '1' });
  assert.deepEqual(loadTutorialParts(st), {}, 'parts key wins over legacy keys');
  // Detectors: barrels excluded from both new parts.
  assert.equal(hasDamagedBox([{ crash: 3 }]), true);
  assert.equal(hasDamagedBox([{ crash: 3, barrelPart: 'base' }, { crash: 0 }]), false, 'barrel damage is the barrel part');
  assert.equal(hasTumbledBox([{ pen: [{ tip: 1 }] }]), true);
  assert.equal(hasTumbledBox([{ pen: [{ loose: {} }] }]), true, 'lost pallet counts as tumbled');
  assert.equal(hasTumbledBox([{ pen: [{ tip: 1, barrelPart: 'base' }] }]), false, 'tumbled barrel is not the tumbled-box part');
  assert.equal(hasTumbledBox([{ pen: [{}] }, { pen: [] }]), false);
  const main = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  assert.ok(main.includes("showTip('tumbled'"), 'tumbled part is wired in main');
  assert.ok(main.includes("showTip('box-damage'"), 'box-damage part is wired in main');
  assert.ok(main.includes('setAllTutorialParts(!tutorialOpt.checked)'), 'splash toggle applies to existing parts');
}

// Multiplayer starts without input and keeps simulating while the host's menu is open.
{
  const source = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  const pause = source.match(/function applyPause\(\) \{[\s\S]*?\n\}/)[0];
  const frameStart = source.match(/function frame\(now\) \{([\s\S]*?)  const t0 =/)[1];
  const stepping = source.slice(source.indexOf('  if (!mp && !splashOn && !view.paused && !waitingForInput'), source.indexOf('  if (game.daily && !splashOn && now - dailySavedAt'));
  for (const mode of ['solo', 'local', 'host', 'observer', 'guest']) {
    for (const menuOpen of [false, true]) {
      const game = newGame(1, 1);
      game.hitches = { over25: 2, over50: 1, over100: 0, worst: 60, ticks: 41, partial: false }; // resumed totals
      let polls = 0;
      const context = {
        game, view: { menuOpen }, localOpt: { checked: mode === 'local' },
        mp: ['solo', 'local'].includes(mode) ? null : { role: mode === 'guest' ? 'guest' : 'host', observer: mode === 'observer' },
        dailySaveFailed: false, crashOpen: false, splashOn: false,
        waitingForInput: true, rafPending: false, debug: null, debugOverlays: {},
        galleryPhase: null, gallerySeen: null, galleryReadyGame: null, galleryPadBlocked: false, galleryInput: 'keyboard', recordOpen: false, pollGalleryPads() {},
        last: 0, acc: 0, STEP: 1 / 120, START_BOARD_SECS: 10,
        performance: { now: () => 100 }, setSilenced() {}, scheduleFrame() {},
        local: { players: 1, step() { polls++; } }, input: { state: () => ({}) },
        update, stepEndless() {}, stateHistory: null, cameraStep() {}, followStep() {},
        ensureHitches,
      };
      runInNewContext(`${pause}\napplyPause();\nfunction step(now) {${frameStart}\nlet steps = 0;\n${stepping}\n}\nstep(100);`, context);
      assert.equal(context.view.paused, mode === 'solo' && menuOpen, `${mode}: menu pause policy`);
      assert.equal(game.time > 0, mode !== 'solo' && mode !== 'guest', `${mode}: authoritative timer runs without movement`);
      assert.equal(game.clock > 0, mode !== 'solo' && mode !== 'guest', `${mode}: authoritative simulation runs without input`);
      assert.equal(polls, mode === 'local' ? 1 : 0, `${mode}: local controllers keep polling in menus`);
      assert.equal(game.hitches.ticks > 41, mode !== 'solo' && mode !== 'guest', `${mode}: hitch totals count simulated ticks onto the resumed total, never reset`);
      assert.equal(game.hitches.over25 >= 2, true, `${mode}: resumed hitch counts survive the frame loop`);
      assert.equal(context.waitingForInput, mode === 'solo', `${mode}: only solo waits for gameplay input`);
      if (mode === 'guest') assert.equal(game.started, false, 'guests leave timer authority to host snapshots');
    }
  }
}

// Holding the local join press never raises forks, but a later press still does.
{
  for (const hard of [false, true]) {
    const game = newGame(1, 1, hard);
    game.stacks = [];
    const local = createLocal();
    pad = { ...mkPad({ pressed: [0] }), index: 0 };
    local.step(game, 0);
    const truck = game.trucks[1];
    for (let i = 1; i <= 60; i++) {
      local.step(game, i / 120);
      update(game, {}, 1 / 120);
    }
    assert.equal(truck.H, 0, 'joining A does not change the logical fork level');
    assert.equal(truck.hy, 0, 'holding the joining A does not move hard-mode forks');
    assert.equal(truck.input.forkUp, false);
    pad = { ...mkPad(), index: 0 };
    local.step(game, 0.6);
    update(game, {}, 1 / 120);
    pad = { ...mkPad({ pressed: [0] }), index: 0 };
    for (let i = 1; i <= 60; i++) {
      local.step(game, 0.6 + i / 120);
      update(game, {}, 1 / 120);
    }
    assert.equal(truck.input.forkUp, true, 'a fresh A press raises forks');
    assert.ok(truck.hy > 0 || truck.H > 0, 'forks work normally after releasing the join press');
    pad = null;
  }
}

// Camera gestures distinguish a tap from a drag, cancellation, and the two-finger horn.
{
  const listeners = {};
  const canvas = { addEventListener: (type, f) => { listeners[type] = f; } };
  const calls = [];
  const dragging = createCameraPointerInput(canvas, {
    allowed: (e) => !e.blocked,
    move: (dx, dy, e) => calls.push(['move', dx, dy, e.pointerType]),
    tap: (e) => calls.push(['tap', e.pointerType]),
  });
  const event = (type, id, x, y, extra = {}) => listeners[type]({ type, pointerId: id, pointerType: 'touch', clientX: x, clientY: y, ...extra });
  event('pointerdown', 1, 50, 50);
  event('pointermove', 1, 53, 50);
  event('pointerup', 1, 53, 50);
  assert.deepEqual(calls, [['tap', 'touch']], 'small movements still tap');
  calls.length = 0;
  event('pointerdown', 1, 50, 50);
  event('pointermove', 1, 60, 55);
  assert.equal(dragging(), true);
  event('pointerup', 1, 60, 55);
  assert.deepEqual(calls, [['move', 10, 5, 'touch']], 'a drag never taps');
  assert.equal(dragging(), false);
  calls.length = 0;
  event('pointerdown', 1, 50, 50);
  event('pointerdown', 2, 70, 50);
  event('pointerup', 1, 50, 50);
  event('pointerup', 2, 70, 50);
  event('pointerdown', 3, 50, 50);
  event('pointercancel', 3, 50, 50);
  event('pointerdown', 4, 50, 50, { blocked: true });
  event('pointerup', 4, 50, 50);
  assert.deepEqual(calls, [], 'multitouch, cancellation and excluded areas do not tap');
  event('pointerdown', 5, 50, 50, { pointerType: 'mouse' });
  event('pointerup', 5, 50, 50, { pointerType: 'mouse' });
  assert.deepEqual(calls, [['tap', 'mouse']], 'mouse clicks remain available for double-clicking');
}

// Two-finger arbiter: pinch wins on distance change, resting fingers honk
// after the delay, a latched horn converts on a larger change, and pad or
// menu touches never take part. Timers are driven by hand.
{
  const setup = (allowed = () => true) => {
    const listeners = {}, calls = [], timers = [];
    const canvas = { addEventListener: (type, f) => { listeners[type] = f; } };
    createCameraPointerInput(canvas, {
      allowed,
      move: (dx, dy) => calls.push(['move', dx, dy]),
      tap: () => calls.push(['tap']),
      horn: (on) => calls.push(['horn', on]),
      pinch: (ratio) => calls.push(['pinch', Math.round(ratio * 100) / 100]),
      pinchEnd: () => calls.push(['pinchEnd']),
      schedule: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
      cancelSchedule: (h) => { timers[h - 1] = null; },
    });
    const event = (type, id, x, y, extra = {}) => listeners[type]({ type, pointerId: id, pointerType: 'touch', clientX: x, clientY: y, ...extra });
    const fireTimers = () => timers.splice(0).forEach((t) => t?.fn());
    return { calls, timers, event, fireTimers };
  };
  // Resting fingers: no horn before the delay, horn after, off on release;
  // the remaining finger is dead, then a fresh tap works again.
  {
    const { calls, timers, event, fireTimers } = setup();
    event('pointerdown', 1, 50, 50);
    event('pointerdown', 2, 150, 50);
    assert.deepEqual(calls, [], 'two fingers down: nothing yet');
    assert.equal(timers[0].ms, 180, 'horn delay is 180 ms');
    event('pointermove', 2, 158, 50); // 8 px shaky honk: still resting
    fireTimers();
    assert.deepEqual(calls, [['horn', true]], 'still fingers honk after the delay');
    event('pointerup', 1, 50, 50);
    assert.deepEqual(calls, [['horn', true], ['horn', false]], 'releasing one finger ends the horn');
    event('pointermove', 2, 200, 50);
    event('pointerup', 2, 200, 50);
    assert.deepEqual(calls, [['horn', true], ['horn', false]], 'remaining finger neither orbits nor taps');
    event('pointerdown', 3, 50, 50);
    event('pointerup', 3, 50, 50);
    assert.deepEqual(calls.at(-1), ['tap'], 'gestures reset once all fingers are up');
  }
  // Pinch before the delay: horn never fires, ratio tracks finger distance.
  {
    const { calls, event, fireTimers } = setup();
    event('pointerdown', 1, 50, 50);
    event('pointerdown', 2, 150, 50);
    event('pointermove', 2, 163, 50); // 13 px: not yet a pinch
    assert.deepEqual(calls, [], 'under the pinch threshold nothing happens');
    event('pointermove', 2, 170, 50); // 20 px: pinch
    fireTimers();
    assert.deepEqual(calls, [['pinch', 1.2]], 'distance change pinches, horn never fires');
    event('pointermove', 2, 200, 50);
    event('pointerup', 2, 200, 50);
    assert.deepEqual(calls, [['pinch', 1.2], ['pinch', 1.5], ['pinchEnd']], 'pinch ratio follows, ends on release');
    event('pointermove', 1, 90, 50);
    event('pointerup', 1, 90, 50);
    assert.equal(calls.length, 3, 'remaining finger is dead after pinch');
  }
  // Two-finger tap does nothing.
  {
    const { calls, event, fireTimers } = setup();
    event('pointerdown', 1, 50, 50);
    event('pointerdown', 2, 150, 50);
    event('pointerup', 1, 50, 50);
    event('pointerup', 2, 150, 50);
    fireTimers();
    assert.deepEqual(calls, [], 'a two-finger tap neither honks, pinches nor taps');
  }
  // Slow pinch start: horn latches, a larger change converts and rebases.
  {
    const { calls, event, fireTimers } = setup();
    event('pointerdown', 1, 50, 50);
    event('pointerdown', 2, 150, 50);
    fireTimers();
    event('pointermove', 2, 170, 50); // 20 px: under the conversion threshold
    assert.deepEqual(calls, [['horn', true]], 'small movement keeps the latched horn');
    event('pointermove', 2, 185, 50); // 35 px: convert, zoom rebases to 1
    assert.deepEqual(calls, [['horn', true], ['horn', false], ['pinch', 1]], 'large change converts horn to pinch');
    event('pointermove', 2, 220, 50);
    assert.deepEqual(calls.at(-1), ['pinch', 1.26], 'pinch ratio counts from the conversion point');
    event('pointerup', 1, 50, 50);
    event('pointerup', 2, 220, 50);
    assert.deepEqual(calls.at(-1), ['pinchEnd']);
  }
  // A third canvas finger kills a latched horn until all fingers are up.
  {
    const { calls, event, fireTimers } = setup();
    event('pointerdown', 1, 50, 50);
    event('pointerdown', 2, 150, 50);
    fireTimers();
    event('pointerdown', 3, 250, 50);
    assert.deepEqual(calls, [['horn', true], ['horn', false]], 'third finger ends the horn');
    event('pointerup', 1, 50, 50);
    event('pointerup', 2, 150, 50);
    event('pointermove', 3, 300, 50);
    event('pointerup', 3, 300, 50);
    assert.equal(calls.length, 2, 'surviving fingers stay dead');
  }
  // Pad touch (not allowed) plus one canvas finger: no horn, no pinch;
  // pad thumb plus two canvas fingers still pinches (zoom while driving).
  {
    const { calls, event, fireTimers } = setup((e) => e.clientX >= 100);
    event('pointerdown', 1, 20, 50); // pad
    event('pointerdown', 2, 150, 50); // canvas
    fireTimers();
    assert.deepEqual(calls, [], 'pad + canvas finger does not honk');
    event('pointerdown', 3, 250, 50); // second canvas finger
    event('pointermove', 3, 290, 50);
    assert.deepEqual(calls, [['pinch', 1.4]], 'two canvas fingers pinch beside a pad thumb');
    event('pointerup', 3, 290, 50);
    event('pointerup', 2, 150, 50);
    event('pointerup', 1, 20, 50);
  }
  // Menu open (nothing allowed): no gesture at all.
  {
    const { calls, event, fireTimers } = setup(() => false);
    event('pointerdown', 1, 50, 50);
    event('pointerdown', 2, 150, 50);
    event('pointermove', 2, 220, 50);
    fireTimers();
    event('pointerup', 1, 50, 50);
    event('pointerup', 2, 220, 50);
    assert.deepEqual(calls, [], 'no pinch, horn or tap while the menu is open');
  }
}

// Main's pinch handler writes the active mode's zoom, clamped, persisted on
// release; the cabin ignores pinch movement.
{
  const source = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  const pinchAt = source.indexOf('let pinchZoom = null;');
  const setup = source.slice(pinchAt, source.indexOf('  move: (dx, dy, e) => {', pinchAt));
  const store = new Map();
  let opts = null;
  const context = {
    canvas: {}, mp: null, splashOn: false, specialTouch: new WeakSet(), game: { trucks: [{}] },
    view: { mode: 'overview', zoom: null, chaseZoom: null, ovTiles: 14, menuOpen: false, shared: false },
    document: { querySelectorAll: () => [] },
    matchMedia: () => ({ matches: true }),
    inTouchControlZone: () => false,
    glAvailable: () => true,
    createCameraPointerInput: (c, o) => { opts = o; return () => false; },
    chaseTilesOf: chaseTiles, chaseZoomOf: chaseZoom, CHASE_TILES, CHASE_DEFAULT,
    localStorage: { setItem: (k, v) => store.set(k, v) },
    touchHorn: false,
  };
  context.canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 400 });
  runInNewContext(setup + 'move: () => {}, tap: () => {}, cancel: () => {} });', context);
  opts.pinch(2); // fingers twice as far apart: half the tiles, zoomed in
  assert.equal(context.view.zoom, chaseZoom(7), 'overview pinch zooms from the current tiles');
  assert.equal(store.size, 0, 'nothing persisted mid-pinch');
  opts.pinch(100);
  assert.equal(context.view.zoom, 100, 'zoom clamps at 100');
  opts.pinch(0.01);
  assert.equal(context.view.zoom, 0, 'zoom clamps at 0');
  opts.pinchEnd();
  assert.equal(store.get('forklift-ov-zoom'), '0', 'overview zoom persists on release');
  context.view.mode = 'chase';
  context.view.chaseZoom = 50;
  opts.pinch(2);
  assert.equal(context.view.chaseZoom, chaseZoom(chaseTiles(50) / 2), 'chase pinch zooms from the chase tiles');
  opts.pinchEnd();
  assert.equal(store.get('forklift-chase-zoom'), String(context.view.chaseZoom), 'chase zoom persists on release');
  context.view.mode = 'cabin';
  const zoomBefore = context.view.zoom, chaseBefore = context.view.chaseZoom;
  opts.pinch(3);
  opts.pinchEnd();
  assert.equal(context.view.zoom, zoomBefore, 'cabin pinch does not zoom the overview');
  assert.equal(context.view.chaseZoom, chaseBefore, 'cabin pinch does not zoom the chase camera');
  opts.horn(true);
  assert.equal(context.touchHorn, true, 'horn callback drives the touch horn state');
}

// Gamepad drives, steers and fires one-shot actions on the press edge
{
  const calls = [];
  let blocked = false;
  const inp = createInput({ up: () => calls.push('up'), menuNav: (d) => calls.push(d), menuSelect: () => calls.push('select'), menuBack: () => calls.push('back'), menuToggle: () => calls.push('menu'), blocked: () => blocked });
  pad = mkPad({ axes: [0.8, 0, 0, 0], pressed: [7] });
  let s = inp.state();
  assert.ok(s.up && s.right && !s.left && !s.down && s.motionSource === 'gamepad');
  pad = mkPad({ pressed: [0] });
  inp.state(); inp.state();
  assert.deepEqual(calls, ['up'], 'A fires fork up once per press');
  pad = mkPad({ axes: [0, -1, 0, 0] });
  assert.ok(!inp.state().up, 'the stick does not drive');
  pad = mkPad({ pressed: [9] });
  inp.state();
  assert.deepEqual(calls, ['up', 'menu']);
  blocked = true;
  pad = mkPad({ pressed: [7] });
  assert.ok(!inp.state().up, 'no driving while the menu is open');
  pad = mkPad({ pressed: [13] }); inp.state();
  pad = mkPad({ pressed: [0] }); inp.state();
  pad = mkPad({ pressed: [1] }); inp.state();
  assert.deepEqual(calls.slice(2), ['down', 'select', 'back'], 'd-pad navigates, A selects, B goes back in the menu');
  pad = null;
  s = inp.state();
  assert.ok(!s.up && s.motionSource === 'gamepad', 'unplugging releases controls without changing the last motion source');
}

// Rapid fork-down presses remain single steps on the primary and joined local pads.
{
  const game = newGame(1, 1, false);
  game.stacks = [];
  game.H = game.hy = 4;
  const inp = createInput({ down: () => forkDown(game) });
  pad = mkPad({ pressed: [1] }); inp.state();
  pad = mkPad(); inp.state(); update(game, {}, 0.1);
  pad = mkPad({ pressed: [1] }); inp.state();
  assert.equal(game.H, 2, 'primary gamepad lowers two levels for two presses');

  const local = createLocal();
  const joined = newGame(1, 1, false);
  joined.stacks = [];
  pad = { ...mkPad({ pressed: [0] }), index: 0 };
  local.step(joined, 0);
  joined.trucks[1].H = joined.trucks[1].hy = 4;
  pad = { ...mkPad({ pressed: [1] }), index: 0 }; local.step(joined, 0.1);
  pad = { ...mkPad(), index: 0 }; local.step(joined, 0.2); update(joined, {}, 0.1);
  pad = { ...mkPad({ pressed: [1] }), index: 0 }; local.step(joined, 0.3);
  assert.equal(joined.trucks[1].H, 2, 'joined gamepad lowers its own forks two levels');
  pad = null;
}

// Touches on overlays take precedence over controls underneath, while pad touches can still slide.
{
  const listeners = {};
  const savedDocument = globalThis.document, savedWindow = globalThis.window;
  const button = (key, left) => ({
    dataset: { key }, addEventListener() {}, contains(target) { return target === this; },
    getBoundingClientRect: () => ({ left, right: left + 40, top: 0, bottom: 40, width: 40 }),
    classList: { toggle() {}, remove() {} },
  });
  const left = button('ArrowLeft', 0), right = button('ArrowRight', 40);
  const knob = { style: {} };
  const stick = {
    addEventListener() {}, contains(target) { return target === this; }, querySelector: () => knob,
    getBoundingClientRect: () => ({ left: 100, right: 200, top: 0, bottom: 100, width: 100 }),
    classList: { add() {}, remove() {} },
  };
  globalThis.document = { querySelectorAll: () => [left, right], getElementById: () => stick };
  globalThis.window = { addEventListener: (type, f) => { (listeners[type] ??= []).push(f); } };
  const inp = createInput({});
  const touch = (id, x, target) => ({ identifier: id, clientX: x, clientY: 20, target });
  const emit = (type, touches, changedTouches) => {
    let prevented = false;
    for (const f of listeners[type]) f({ type, touches, changedTouches, cancelable: true, preventDefault() { prevented = true; } });
    return prevented;
  };
  const overlay = {};
  let t = touch(1, 20, overlay);
  assert.equal(emit('touchstart', [t], [t]), false, 'overlay over a button keeps its tap');
  assert.equal(inp.state().left, false);
  emit('touchend', [], [t]);
  t = touch(2, 180, overlay);
  assert.equal(emit('touchstart', [t], [t]), false, 'overlay over the joystick keeps its tap');
  assert.equal(inp.state().str, 0);
  emit('touchend', [], [t]);
  t = touch(3, 20, left);
  assert.equal(emit('touchstart', [t], [t]), true);
  assert.equal(inp.state().left, true);
  t = touch(3, 60, left);
  emit('touchmove', [t], [t]);
  assert.equal(inp.state().right, true, 'a touch starting on a button can slide to another');
  emit('touchend', [], [t]);
  assert.equal(inp.state().right, true, 'a tap shorter than a frame still registers');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120);
  assert.equal(inp.state().right, false, 'the minimum hold expires');
  t = touch(4, 180, stick);
  assert.equal(emit('touchstart', [t], [t]), true);
  assert.ok(inp.state().str > 0, 'a touch on the joystick still steers');
  emit('touchend', [], [t]);
  assert.equal(inp.state().str, 0);
  globalThis.document = savedDocument;
  globalThis.window = savedWindow;
}

// Fork buttons take no slide: direct press only, slide-off locks the touch out until release.
// Drive/steer buttons keep sliding between themselves, and other fingers are unaffected.
{
  const listeners = {};
  const savedDocument = globalThis.document, savedWindow = globalThis.window;
  const button = (key, left) => ({
    dataset: { key }, addEventListener() {}, contains(target) { return target === this; },
    getBoundingClientRect: () => ({ left, right: left + 40, top: 0, bottom: 40, width: 40 }),
    classList: { on: false, toggle(c, on) { this.on = on; }, remove() { this.on = false; } },
  });
  const left = button('ArrowLeft', 0), right = button('ArrowRight', 40);
  const forkDown = button('KeyZ', 80), forkUp = button('KeyA', 120), forward = button('ArrowUp', 160);
  globalThis.document = { querySelectorAll: () => [left, right, forkDown, forkUp, forward], getElementById: () => null };
  globalThis.window = { addEventListener: (type, f) => { (listeners[type] ??= []).push(f); } };
  const calls = [];
  const inp = createInput({ up: () => calls.push('up'), down: () => calls.push('down') });
  const touch = (id, x, target) => ({ identifier: id, clientX: x, clientY: 20, target });
  const emit = (type, touches, changedTouches) => {
    for (const f of listeners[type]) f({ type, touches, changedTouches, cancelable: true, preventDefault() {} });
  };
  const wait = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120); // outlast the minimum hold
  // Direct fork press works; sliding off ends it and locks the touch out of steering and of the fork itself.
  let t = touch(1, 140, forkUp);
  emit('touchstart', [t], [t]);
  assert.deepEqual(calls, ['up'], 'a direct fork press activates');
  assert.ok(inp.state().forkUp && forkUp.classList.on);
  t = touch(1, 20, forkUp);
  emit('touchmove', [t], [t]);
  wait();
  assert.equal(inp.state().forkUp, false, 'sliding off the fork button ends it');
  assert.equal(inp.state().left, false, 'the slid-off touch cannot activate steering');
  assert.ok(!forkUp.classList.on && !left.classList.on, 'no stuck highlight after slide-off');
  t = touch(1, 140, forkUp);
  emit('touchmove', [t], [t]);
  assert.deepEqual(calls, ['up'], 'sliding back in does not re-activate the fork');
  assert.equal(inp.state().forkUp, false);
  emit('touchend', [], [t]);
  // Steering slides between drive buttons, but sliding onto a fork button does not activate it,
  // and the same touch can slide back to steering (it never started on a fork button).
  t = touch(2, 20, left);
  emit('touchstart', [t], [t]);
  t = touch(2, 60, left);
  emit('touchmove', [t], [t]);
  assert.ok(inp.state().right, 'steering still slides across');
  wait();
  assert.equal(inp.state().left, false, 'the slid-off steering key releases after the minimum hold');
  t = touch(2, 140, left);
  emit('touchmove', [t], [t]);
  assert.deepEqual(calls, ['up'], 'sliding onto fork up does not activate it');
  assert.equal(inp.state().forkUp, false);
  assert.ok(!forkUp.classList.on, 'fork button does not light up on slide-in');
  wait();
  assert.equal(inp.state().right, false);
  t = touch(2, 180, left);
  emit('touchmove', [t], [t]);
  assert.ok(inp.state().up, 'the touch can still slide onto forward after passing the fork button');
  emit('touchend', [], [t]);
  wait();
  // Fork down to fork up directly: the second fork button does not activate.
  t = touch(3, 100, forkDown);
  emit('touchstart', [t], [t]);
  assert.deepEqual(calls, ['up', 'down'], 'a direct fork-down press activates');
  assert.ok(inp.state().forkDown);
  t = touch(3, 140, forkDown);
  emit('touchmove', [t], [t]);
  wait();
  assert.equal(inp.state().forkDown, false, 'sliding off fork down ends it');
  assert.equal(inp.state().forkUp, false, 'fork up does not activate by sliding across');
  assert.deepEqual(calls, ['up', 'down']);
  emit('touchend', [], [t]);
  // Multi-touch: locking one finger out leaves the other steering; after release the fork works again.
  const f = touch(4, 140, forkUp), s = touch(5, 20, left);
  emit('touchstart', [f], [f]);
  emit('touchstart', [f, s], [s]);
  assert.ok(inp.state().forkUp && inp.state().left, 'fork and steering held by two fingers');
  const f2 = touch(4, 60, forkUp);
  emit('touchmove', [f2, s], [f2]);
  wait();
  assert.equal(inp.state().forkUp, false);
  assert.equal(inp.state().right, false, 'the locked finger does not steer');
  assert.ok(inp.state().left, 'the other finger keeps steering');
  emit('touchend', [s], [f2]);
  assert.ok(inp.state().left, 'releasing the locked finger leaves steering held');
  emit('touchend', [], [s]);
  wait();
  t = touch(6, 140, forkUp);
  emit('touchstart', [t], [t]);
  assert.ok(inp.state().forkUp, 'a fresh direct press works after release');
  emit('touchend', [], [t]);
  globalThis.document = savedDocument;
  globalThis.window = savedWindow;
}

// D-pad selects GL camera modes and resets the active camera
{
  const calls = [];
  const inp = createInput({
    cameraOverview: () => calls.push('overview'),
    cameraCabin: () => calls.push('cabin'),
    cameraChase: () => calls.push('chase'),
    cameraReset: () => calls.push('reset'),
  });
  pad = mkPad({ pressed: [12] }); inp.state();
  pad = mkPad({ pressed: [14] }); inp.state();
  pad = mkPad({ pressed: [15] }); inp.state();
  pad = mkPad({ pressed: [13] }); inp.state();
  pad = mkPad({ pressed: [13] }); inp.state();
  pad = mkPad({ pressed: [11] }); inp.state();
  assert.deepEqual(calls, ['overview', 'cabin', 'chase', 'reset', 'reset'], 'd-pad down and right-stick click reset once per press');
  pad = null;
}

// Cabin steering follows the last driving or steering device, not controller connection.
{
  const listeners = {};
  globalThis.window = { addEventListener: (type, f) => { (listeners[type] ??= []).push(f); } };
  let blocked = false;
  const inp = createInput({ blocked: () => blocked });
  const key = (type, code) => listeners[type].forEach((f) => f({ code, repeat: false, preventDefault() {}, target: null }));
  pad = mkPad();
  assert.equal(inp.state().motionSource, 'keyboard', 'an idle connected controller does not change the default');
  pad = mkPad({ axes: [0, 0, 0.8, 0] });
  assert.equal(inp.state().motionSource, 'keyboard', 'camera look is not motion input');
  pad = mkPad({ axes: [0.8, 0, 0, 0] });
  assert.equal(inp.state().motionSource, 'gamepad', 'steering selects the controller');
  pad = mkPad();
  assert.equal(inp.state().motionSource, 'gamepad', 'releasing the stick retains the last source');
  key('keydown', 'ArrowUp');
  assert.equal(inp.state().motionSource, 'keyboard', 'keyboard motion wins with a controller connected');
  pad = mkPad({ pressed: [7] });
  assert.equal(inp.state().motionSource, 'gamepad', 'controller throttle switches back while a key remains held');
  key('keydown', 'ArrowLeft');
  assert.equal(inp.state().motionSource, 'keyboard', 'a new key press switches back even while the trigger is held');
  assert.equal(inp.state().motionSource, 'keyboard', 'unchanged controller input does not immediately switch back');
  pad = mkPad({ axes: [0.8, 0, 0, 0], pressed: [7] });
  assert.equal(inp.state().motionSource, 'gamepad', 'new steering movement switches back');
  key('keyup', 'ArrowUp'); key('keyup', 'ArrowLeft');
  key('keydown', 'KeyH');
  assert.equal(inp.state().motionSource, 'gamepad', 'non-motion keys do not switch the camera');
  blocked = true;
  key('keydown', 'ArrowRight');
  assert.equal(inp.state().motionSource, 'gamepad', 'menu navigation does not change the motion source');
  key('keyup', 'ArrowRight');
  blocked = false;
  inp.setLocalMode(true);
  key('keydown', 'ArrowRight');
  assert.equal(inp.state().motionSource, 'keyboard', 'local multiplayer pads do not override the keyboard truck');
  pad = null;
  globalThis.window = stub();
}

// Analog trigger and stick scale acceleration and steering
{
  const inp = createInput({ blocked: () => false });
  pad = mkPad({ axes: [0.56, 0, 0, 0] });
  pad.buttons[7] = { pressed: true, value: 0.5 };
  const s = inp.state();
  assert.equal(s.thr, 0.5);
  assert.ok(s.str > 0.4 && s.str < 0.6 && s.right);
  pad = mkPad({ axes: [0, 0, 0, -0.8] });
  assert.ok(inp.state().lookU && !inp.state().lookD, 'right stick up looks up');
  pad = mkPad({ axes: [0, 0, 0, 0.8] });
  assert.ok(inp.state().lookD && !inp.state().lookU, 'right stick down looks down');
  const mk = () => ({ x: 0, y: 0, a: 0, speed: 0, steer: 0, gear: 'D' });
  const half = mk(), full = mk();
  drive(half, { thr: 0.5, str: 0 }, 0.5);
  drive(full, { up: true }, 0.5);
  assert.ok(Math.abs(half.speed * 2 - full.speed) < 0.1 * full.speed, 'half throttle accelerates about half as fast');
  const st = mk();
  for (let i = 0; i < 100; i++) drive(st, { str: 0.5 }, 0.02);
  const stFull = mk();
  for (let i = 0; i < 100; i++) drive(stFull, { right: true }, 0.02);
  assert.ok(st.steer > 0 && st.steer < stFull.steer, 'half stick steers less than full');
}

// Local multiplayer: gamepads join with A, each drives its own truck, level reloads keep them, unplugging removes the truck
{
  const { createLocal } = await import('../js/local.js');
  const { newGame, update } = await import('../js/game.js');
  const mk = (index, pressed = [], thr = 0) => {
    const p = mkPad({ pressed });
    p.index = index;
    if (thr) p.buttons[7] = { pressed: true, value: thr };
    return p;
  };
  let pads = [];
  Object.defineProperty(globalThis.navigator, 'getGamepads', { value: () => pads, configurable: true });
  let g = newGame(1, 1, false);
  const cabSlots = [];
  const local = createLocal((slot) => cabSlots.push(slot));
  pads = [mk(0), mk(1), mk(2), mk(3)];
  local.step(g, 0);
  pads = [mk(0, [0]), mk(1, [0]), mk(2, [0]), mk(3, [0])];
  local.step(g, 0.1);
  assert.equal(local.players, 3, 'at most three pads join besides the keyboard player');
  assert.deepEqual(local.slots(), [1, 2, 3]);
  assert.equal(g.trucks.length, 4);
  pads = [mk(0), mk(1), mk(2), mk(3)];
  local.step(g, 0.11);
  pads = [mk(0, [3]), mk(1), mk(2, [3]), mk(3)];
  local.step(g, 0.12);
  local.step(g, 0.13);
  assert.deepEqual(cabSlots, [1, 3], 'Y toggles only the corresponding local cabins, once per press');
  local.beginVote();
  assert.deepEqual(local.pollVote(g).ballots, [], 'buttons held when voting starts do not cast ballots');
  pads = [mk(0), mk(1), mk(2), mk(3)];
  local.pollVote(g);
  pads = [mk(0, [0]), mk(1, [1]), mk(2), mk(3)];
  assert.deepEqual(local.pollVote(g).ballots, [{ slot: 1, choice: 'yes' }, { slot: 2, choice: 'no' }], 'each joined controller casts its own ballot');
  assert.deepEqual(local.pollVote(g).ballots, [], 'held buttons do not vote repeatedly');
  pads = [mk(0), mk(1), mk(2), mk(3)];
  local.pollVote(g, false);
  pads = [mk(0, [0]), mk(1), mk(2), mk(3)];
  assert.deepEqual(local.pollVote(g, false).ballots, [], 'gameplay button presses do not cast ballots while the menu is closed');
  pads = [mk(0, [], 1), mk(1), mk(2), mk(3)];
  local.step(g, 0.2);
  for (let i = 0; i < 120; i++) update(g, {}, 1 / 120);
  assert.ok(g.trucks[1].fl.speed > 0, 'pad 0 drives truck 1');
  assert.equal(g.trucks[2].fl.speed, 0, 'idle pads do not move their trucks');
  assert.equal(g.trucks[0].fl.speed, 0, 'the keyboard truck is not driven by pads');
  g = newGame(2, 1, false);
  local.levelLoaded(g);
  assert.deepEqual(g.trucks.map((t) => !t.gone), [true, true, true, true], 'a new level keeps every local player');
  pads = [mk(0), mk(1), mk(3)];
  local.step(g, 1);
  assert.ok(g.trucks[3].gone && !g.trucks[2].gone && local.players === 2, 'unplugging removes the truck');
  assert.equal(local.remove(g, 1), true, 'a vote can remove a joined controller');
  assert.equal(g.trucks[1].gone, true);
  local.step(g, 1.1);
  assert.equal(local.players, 1, 'a removed controller stays out until joining again');
  pads = [mk(0, [0]), mk(1), mk(3)];
  local.step(g, 1.2);
  assert.equal(local.players, 2, 'a removed local controller can join again');
  pads = [];
}
console.log('input tests passed');

// Joined controllers independently select and aim their own cameras.
{
  const mk = (index, pressed = [], axes = [0, 0, 0, 0]) => ({ ...mkPad({ pressed, axes }), index });
  let pads = [mk(0), mk(1)];
  Object.defineProperty(globalThis.navigator, 'getGamepads', { value: () => pads, configurable: true });
  const g = newGame(1), local = createLocal();
  local.step(g, 0);
  pads = [mk(0, [0]), mk(1, [0])]; local.step(g, 0.1);
  pads = [mk(0), mk(1)]; local.step(g, 0.2);
  pads = [mk(0, [14]), mk(1, [15])]; local.step(g, 0.3);
  const first = local.cameras.get(1), second = local.cameras.get(2);
  assert.equal(first.mode, 'cabin');
  assert.equal(second.mode, 'chase');
  pads = [mk(0, [], [0, 0, 1, -1]), mk(1)]; local.step(g, 0.4);
  assert.ok(first.look.yaw > 0 && first.look.pitch > 0, 'right stick aims the first cabin');
  assert.equal(second.orbit, null, 'the other camera is unchanged');
  pads = [mk(0), mk(1, [], [0, 0, -1, 1])]; local.step(g, 0.5);
  assert.ok(second.orbit.yaw > 0 && second.orbit.tilt < CHASE_TILT, 'the other pad orbits its chase view');
  assert.ok(first.look.yaw > 0, 'aiming the second view leaves the first unchanged');
  pads = [mk(0, [13]), mk(1, [12])]; local.step(g, 0.6);
  assert.equal(first.mode, 'cabin');
  assert.equal(first.look, null, 'reset affects only the active view');
  assert.equal(second.mode, 'overview');
  pads = [mk(0), mk(1)]; local.step(g, 0.7);
  pads = [mk(0, [3]), mk(1)]; local.step(g, 0.8);
  assert.equal(first.mode, 'overview', 'Y returns the first player to overview');
  pads = [mk(1)]; local.step(g, 0.9);
  assert.equal(local.cameras.has(1), false, 'unplugging removes the camera');
  pads = [mk(0), mk(1)]; local.step(g, 1);
  pads = [mk(0, [0]), mk(1)]; local.step(g, 1.1);
  assert.equal(local.cameras.get(1).mode, 'overview', 'a rejoining player gets a fresh camera');
  local.clear(g);
  assert.equal(local.cameras.size, 0);
  pads = [];
}

// Keyboard schemes: WASD drives, Q/E work the forks, Z/X look and V resets the camera; arrows only drive in the arrows scheme
{
  const listeners = {};
  globalThis.window = { addEventListener: (t, f) => { (listeners[t] ??= []).push(f); } };
  const { createInput: mk } = await import('../js/input.js?keys');
  const calls = [];
  const inp = mk({ up: () => calls.push('up'), down: () => calls.push('down'), cameraReset: () => calls.push('reset') });
  const key = (type, code) => listeners[type].forEach((f) => f({ code, repeat: false, preventDefault() {}, target: null }));
  key('keydown', 'KeyW');
  assert.ok(!inp.state().up, 'W does not drive in the arrows scheme');
  assert.ok(!inp.state().lookL, 'W no longer looks left in the arrows scheme');
  key('keyup', 'KeyW');
  inp.setScheme('wasd');
  key('keydown', 'KeyW'); key('keydown', 'KeyD');
  let s = inp.state();
  assert.ok(s.up && s.right && !s.lookL, 'W/D drive and steer in the WASD scheme');
  key('keyup', 'KeyW'); key('keyup', 'KeyD');
  key('keydown', 'KeyE'); key('keydown', 'KeyQ');
  assert.deepEqual(calls, ['up', 'down'], 'E raises and Q lowers the forks');
  key('keyup', 'KeyQ');
  key('keydown', 'KeyZ');
  assert.ok(inp.state().lookL && !inp.state().forkDown, 'Z rotates the camera left instead of lowering the forks in WASD');
  key('keyup', 'KeyZ');
  key('keydown', 'KeyX');
  assert.ok(inp.state().lookR, 'X rotates the camera right in WASD');
  key('keyup', 'KeyX');
  key('keydown', 'KeyV');
  assert.deepEqual(calls, ['up', 'down', 'reset'], 'V resets the camera');
  key('keyup', 'KeyV');
  key('keydown', 'Comma');
  assert.ok(inp.state().lookL, 'comma looks left');
  key('keydown', 'ArrowUp');
  assert.ok(!inp.state().up, 'arrow keys do not drive in the WASD scheme');
  key('keyup', 'ArrowUp');
  inp.setScheme('arrows');
  key('keydown', 'ArrowUp');
  assert.ok(inp.state().up, 'arrow keys drive in the arrows scheme');
  globalThis.window = stub();
}

// Touch joystick: analog throttle/steering from the knob offset (dead zone 0.12 rescaled)
{
  const listeners = {};
  const stickEl = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
    querySelector: () => ({ style: {} }), classList: { add() {}, remove() {} },
    addEventListener(t, f) { (listeners[t] ??= []).push(f); },
  };
  globalThis.document = { querySelectorAll: () => [], getElementById: (id) => (id === 'stick' ? stickEl : null), addEventListener() {} };
  globalThis.window = { addEventListener() {} };
  const { createInput: mk } = await import('../js/input.js?stick');
  const inp = mk({});
  const ev = (type, x, y) => listeners[type].forEach((f) => f({ pointerType: 'mouse', pointerId: 1, clientX: x, clientY: y, preventDefault() {} }));
  ev('pointerdown', 50, 50);
  ev('pointermove', 50 + 25, 50); // dx/R = 0.5
  let s = inp.state();
  assert.ok(Math.abs(s.str - 0.38 / 0.88) < 0.03 && s.thr === 0, 'half deflection steers partially');
  ev('pointermove', 50, 50 - 50); // full forward
  s = inp.state();
  assert.equal(s.thr, 1);
  ev('pointermove', 100, 0); // corner: both axes full at once
  s = inp.state();
  assert.ok(s.thr === 1 && s.str === 1, 'the square corner gives full throttle and full steering');
  ev('pointermove', 50, 50 + 4); // inside the dead zone
  assert.equal(inp.state().thr, 0);
  ev('pointerup', 0, 0);
  globalThis.document = stub();
  globalThis.window = stub();
}

// Joystick scheme: letting go of the stick brakes
{
  const stickEl = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
    querySelector: () => ({ style: {} }), classList: { add() {}, remove() {} }, addEventListener() {},
  };
  globalThis.document = { querySelectorAll: () => [], getElementById: (id) => (id === 'stick' ? stickEl : null), addEventListener() {} };
  const { createInput: mk } = await import('../js/input.js?brake');
  assert.equal(mk({}).state().brake, true, 'untouched visible stick brakes');
  globalThis.document = stub();
  assert.equal(mk({}).state().brake, false, 'no stick (other schemes): coast as before');
  const f = { x: 0, y: 0, a: 0, speed: 3, steer: 0, brake: false, gear: 'D', roll: 0 };
  const g2 = { ...f };
  drive(f, { thr: 0, str: 0, brake: true }, 0.5);
  drive(g2, { thr: 0, str: 0 }, 0.5);
  assert.ok(f.speed < g2.speed && f.brake, 'braking slows faster than coasting and lights the brake lamps');
}

// Touch camera drag ignores the control zones (pad strip + fork gauge)
{
  const { inTouchControlZone: z } = await import('../js/input.js');
  assert.ok(z(400, 700, 800, 800, false), 'portrait: bottom 208px is a control zone');
  assert.ok(!z(400, 500, 800, 800, false), 'portrait: open area above it is free');
  assert.ok(z(400, 660, 900, 800, true), 'landscape: bottom 144px');
  assert.ok(!z(400, 640, 900, 800, true), 'landscape: free above 144px');
  assert.ok(z(850, 100, 900, 800, true), 'fork gauge column');
  assert.ok(!z(500, 100, 900, 800, true), 'free area beside the gauge');
}

// Phone vibration: the rumble mix goes to navigator.vibrate as buzz lengths; silent below a threshold, no-op without the API
{
  const { createRumble, vibrateSupported, vibrateMs } = await import('../js/rumble.js');
  const calls = [];
  const nav = { vibrate: (v) => { calls.push(v); return true; } };
  assert.ok(vibrateSupported(nav) && !vibrateSupported({}));
  assert.equal(vibrateMs({ strong: 0.05, weak: 0.05 }), 0);
  assert.ok(vibrateMs({ strong: 1, weak: 0 }) > vibrateMs({ strong: 0.3, weak: 0 }));
  const r = createRumble();
  r.strength = 1;
  r.pulse('bonk', 1, 0.5, 0.2);
  assert.ok(r.frameVibrate(0.01, true, nav) > 0);
  r.frameVibrate(0.01, true, nav);
  assert.equal(calls.length, 1, 'throttled to the refresh interval');
  for (let i = 0; i < 40; i++) r.frameVibrate(0.01, true, nav);
  assert.equal(calls.at(-1), 0, 'vibrate(0) once the pulse faded');
  r.pulse('bonk', 1, 1, 1);
  r.frameVibrate(0.01, true, nav);
  r.frameVibrate(0.01, false, nav);
  assert.equal(calls.at(-1), 0, 'disabling stops it');
  assert.equal(r.frameVibrate(0.01, true, {}), 0, 'no API: no-op');
}

// Rumble: dual-rumble where available, Firefox hapticActuators otherwise; pulses fade, throttled sends, stop when disabled
{
  const { createRumble, sendRumble, rumbleSupport } = await import('../js/rumble.js');
  const dual = [], pulses = [[], []];
  const chromePad = { vibrationActuator: { effects: ['dual-rumble'], playEffect: (t, o) => { dual.push([t, o.strongMagnitude, o.weakMagnitude]); return Promise.resolve(); } } };
  const act = (i) => ({ pulse: (v, ms) => { pulses[i].push([v, ms]); return Promise.resolve(true); } });
  assert.equal(sendRumble(chromePad, 0.5, 0.2), 'dual');
  assert.deepEqual(dual[0], ['dual-rumble', 0.5, 0.2]);
  assert.equal(sendRumble({ hapticActuators: [act(0)] }, 0.2, 1), 'pulse');
  assert.equal(pulses[0][0][0], 0.6, 'one actuator: max(strong, weak × 0.6)');
  sendRumble({ hapticActuators: [act(0), act(1)] }, 0.3, 0.7);
  assert.deepEqual([pulses[0][1][0], pulses[1][0][0]], [0.3, 0.7], 'two actuators: strong and weak motors');
  assert.equal(sendRumble({ vibrationActuator: null, hapticActuators: [] }, 1, 1), null);
  const trig = [];
  const xboxPad = { vibrationActuator: { effects: ['dual-rumble', 'trigger-rumble'], playEffect: (t, o) => { trig.push([t, o.strongMagnitude, o.leftTrigger]); return Promise.resolve(); } } };
  assert.deepEqual(rumbleSupport(xboxPad), ['dual', 'trigger', 'triggers']);
  assert.equal(sendRumble(xboxPad, 0.4, 0.2, 100, 'triggers'), 'triggers');
  assert.deepEqual(trig[0], ['trigger-rumble', 0, 0.4], 'triggers only: motors off, triggers at the stronger value');
  assert.equal(sendRumble(chromePad, 0.4, 0.2, 100, 'pulse'), null, 'a chosen effect the pad lacks plays nothing');

  const r = createRumble();
  r.strength = 1;
  r.pulse('bonk', 1, 0.5, 0.2);
  dual.length = 0;
  assert.equal(r.frame(0.01, chromePad).strong, 0.95);
  r.frame(0.01, chromePad);
  assert.equal(dual.length, 1, 'no resend before the refresh interval');
  for (let i = 0; i < 30; i++) r.frame(0.01, chromePad);
  assert.deepEqual(r.mix(), { strong: 0, weak: 0 }, 'pulse faded out');
  assert.deepEqual(dual.at(-1).slice(1), [0, 0], 'stopped once it faded');
  r.pulse('bonk', 1, 1, 1);
  r.frame(0.01, chromePad, false);
  assert.deepEqual(r.mix(), { strong: 0, weak: 0 }, 'disabled drops pending pulses');
  r.setFeature('damage', false);
  r.pulse('damage', 1, 1, 1);
  assert.deepEqual(r.mix(), { strong: 0, weak: 0 }, 'a switched-off feature does not rumble');
  r.strength = 0.5;
  r.pulse('bonk', 1, 1, 1);
  assert.deepEqual(r.mix(), { strong: 0.5, weak: 0.5 }, 'strength scales the mix');
  r.clear(); r.strength = 1;

  // Truck feed: the held horn buzzes, scraping and tyre slip rumble, a quiet truck does not
  const t = { fl: { speed: 2 }, scrape: 0, slip: 0, horn: false };
  r.feedTruck(t);
  assert.deepEqual(r.mix(), { strong: 0, weak: 0 }, 'driving alone is quiet');
  t.horn = true; r.feedTruck(t);
  assert.ok(r.mix().weak > 0.3, 'honking buzzes');
  r.setFeature('horn', false); r.feedTruck(t);
  assert.deepEqual(r.mix(), { strong: 0, weak: 0 }, 'horn rumble can be switched off');
  t.scrape = 1; t.slip = 0.5; r.feedTruck(t);
  assert.ok(r.mix().weak > 0.3, 'scrape and slip rumble');
  t.scrape = 0; t.slip = 0; t.leanSkid = 0.8; r.feedTruck(t);
  assert.ok(r.mix().weak > 0.1, 'lean skid rumbles through the scrape layer');
}

// Y on the keyboard player's pad does not swap the camera view
{
  const calls = [];
  const inp = createInput({ swapView: () => calls.push('swap') });
  pad = mkPad({ pressed: [3] });
  inp.state();
  pad = null;
  inp.state();
  assert.deepEqual(calls, []);
}

// Autopause: losing focus pauses behind the banner, not the menu; running
// without focus is opt-in; the banner press resumes standing still.
{
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  assert.equal(runUnfocusedEnabled(storage), false, 'running without focus is opt-in, default off');
  setRunUnfocusedEnabled(storage, true);
  assert.equal(store.get(RUN_UNFOCUSED_KEY), '1');
  assert.equal(runUnfocusedEnabled(storage), true);
  setRunUnfocusedEnabled(storage, false);
  assert.equal(runUnfocusedEnabled(storage), false);

  const live = { runUnfocused: false, splash: false, recordOpen: false, crashOpen: false, menuOpen: false, gallery: false, multiplayer: false, localMultiplayer: false, status: 'play', lostFocus: true };
  assert.equal(shouldAutopause(live), true, 'tabbing out of a live solo game autopauses');
  assert.equal(shouldAutopause({ ...live, runUnfocused: true }), false, 'opt-in keeps running without focus');
  assert.equal(shouldAutopause({ ...live, lostFocus: false }), false, 'focused game never autopauses');
  for (const key of ['splash', 'recordOpen', 'crashOpen', 'menuOpen', 'gallery', 'multiplayer', 'localMultiplayer'])
    assert.equal(shouldAutopause({ ...live, [key]: true }), false, `no autopause over ${key}`);
  assert.equal(shouldAutopause({ ...live, status: 'won' }), false, 'no autopause over the gallery-bound win');

  const r = pauseBannerRect(800, 600);
  assert.deepEqual(r, { x: 220, y: 372, w: 360, h: 52 }, 'banner rect matches the drawn banner');
  assert.equal(pauseBannerHit(800, 600, 400, 398), true, 'pressing the banner centre resumes');
  assert.equal(pauseBannerHit(800, 600, 400, 100), false, 'pressing above the banner does not resume');
  assert.equal(pauseBannerHit(800, 600, 100, 398), false, 'pressing beside the banner does not resume');
  const small = pauseBannerRect(320, 480);
  assert.equal(small.w, 280, 'banner shrinks to fit a narrow phone');
  assert.equal(pauseBannerHit(320, 480, 160, small.y + 26), true);
}


// Repair banner: far-only, 5 s auto-dismiss, touch dismiss, queue behind
// the pause banner, newer completion replaces and restarts the clock.
{
  assert.equal(REPAIR_BANNER_SECS, 5, 'banner auto-dismisses after five seconds');
  assert.equal(repairBannerWanted(4), false, 'at the station you see it finish');
  assert.equal(repairBannerWanted(4.1), true, 'far away the banner tells you');
  const b = createRepairBanner();
  b.show('✔ Repair finished', 1000, false);
  assert.equal(b.frame(1000, false), '✔ Repair finished');
  assert.equal(b.frame(1000 + REPAIR_BANNER_SECS * 1000 - 1, false), '✔ Repair finished', 'still up just before timeout');
  assert.equal(b.frame(1000 + REPAIR_BANNER_SECS * 1000, false), null, 'disappears by itself');
  b.show('✔ Repair finished', 20000, false);
  b.dismiss();
  assert.equal(b.frame(20000, false), null, 'touch dismisses at once');
  b.show('✔ Sorter repair finished', 30000, true); // pause banner owns the screen
  assert.equal(b.frame(30000, true), null, 'queued behind autopause, not drawn over it');
  assert.equal(b.frame(45000, true), null, 'queued banner does not expire unseen');
  assert.equal(b.frame(45000, false), '✔ Sorter repair finished', 'shows once the screen is free');
  b.show('✔ Repair finished', 46000, false);
  assert.equal(b.frame(46000 + REPAIR_BANNER_SECS * 1000 - 1, false), '✔ Repair finished', 'newer completion restarts the clock');
  // Pad latch: removing the finished stack, or putting a new stack on the
  // pad, clears the banner instead of greeting the next stack with it.
  const finished = {}, next = {};
  b.pad(finished);
  b.show('✔ Sorter repair finished', 50000, false);
  assert.equal(b.frame(50000, false), '✔ Sorter repair finished');
  b.pad(null);
  assert.equal(b.frame(50000, false), null, 'pad emptied: banner clears');
  b.show('✔ Sorter repair finished', 51000, false);
  b.pad(next);
  assert.equal(b.frame(51000, false), null, 'new stack on the pad: stale banner clears');
  b.show('✔ Sorter repair finished', 60000, true);
  assert.equal(b.pending, '✔ Sorter repair finished', 'queued banner is poke-dismissable before promotion');
  b.dismiss();
  assert.equal(b.frame(60000, false), null, 'dismissed queued banner never resurrects');
  const main = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  const dismiss = main.slice(main.indexOf('Pressing the repair banner'), main.indexOf('Pressing the pause banner'));
  assert.ok(dismiss.includes('stopImmediatePropagation') && dismiss.includes('pauseBannerHit'), 'banner press is consumed, no gameplay leak');
  assert.ok(dismiss.includes("window.addEventListener('pointerdown'"), 'poke handler on window: no overlay can swallow it');
  assert.ok(dismiss.includes('waitingForInput'), 'poke never steals the pause banner resume press');
  // Resurrection regression: bot.events persists in saves, so the seen set
  // must not expire by age, and a stale event first seen after a reload is
  // history, not news. Loaded games also dismiss any banner outright.
  assert.ok(!main.includes('sorterRepairSeen.delete'), 'seen set never pruned: completion cannot replay');
  assert.ok(main.includes('game.clock - e.time <= 10'), 'stale completion event does not banner');
  assert.ok(main.includes('repairBanner.dismiss()'), 'loading a game clears any stuck banner');
  assert.ok(main.indexOf('repairBanner.pad(') < main.indexOf('watchBots();'),
    'pad latch runs before completion events, so a fresh finish is not cleared by its own stack arriving');
  const render = readFileSync(new URL('../js/render.js', import.meta.url), 'utf8');
  assert.ok(render.includes('view.repairBannerText && !view.waitingForInput'), 'pause banner wins the shared rect');
}
