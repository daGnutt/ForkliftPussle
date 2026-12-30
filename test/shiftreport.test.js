import assert from 'node:assert/strict';
import { newGame, update, stepSkidMarks } from '../js/game.js';
import { serializeGame, deserializeGame, serializeEndless, deserializeEndless } from '../js/savestate.js';
import { newEndless } from '../js/endless.js';
import { snapshot, applySnapshot } from '../js/net/protocol.js';
import { drawResults, wrapBalanced } from '../js/render.js';
import {
  POOL, newShiftStats, normalizeShift, newHitchStats, normalizeHitches, ensureHitches,
  noteShiftContact, shiftKindBump,
  buildShiftContext, renderTemplate, buildShiftReport, noteWrongWay,
  readShiftMemory, recordShiftReport, PLAYER_THRESHOLD,
} from '../js/shiftreport.js';

// Pool shape and lint: 207 templates (199 approved + 8 wrongway), 29 categories, short, punctuated,
// observational (no judgement phrases), known placeholders only. Note the
// pool's observational "should" ("where it should be") is allowed; the ban
// is on verdicts ("you should", failed/bad/poor).
{
  const cats = Object.keys(POOL);
  const all = Object.values(POOL).flat();
  assert.equal(cats.length, 29);
  assert.equal(all.length, 207);
  assert.equal(POOL.wrongway.length, 8);
  for (const cat of cats) assert.ok(POOL[cat].length >= 4, `${cat} has variants`);
  const known = new Set(['n', 'km', 'secs', 'mins', 'bot', 'colour']);
  for (const tpl of all) {
    for (const text of [tpl.t, tpl.one, ...Object.values(tpl.exact || {})].filter(Boolean)) {
      assert.ok(text.length <= 90, `${tpl.id} too long (${text.length}): ${text}`);
      assert.match(text, /[.!]$/, `${tpl.id} ends with punctuation`);
      assert.doesNotMatch(text, /\byou should\b|\bfailed\b|\bbad\b|\bpoor\b/i, `${tpl.id} judgement-free`);
      for (const [, name] of text.matchAll(/\{(\w+)\}/g)) {
        assert.ok(known.has(name), `${tpl.id} placeholder {${name}} known`);
      }
    }
  }
}

// Every template renders with placeholders filled, singular and plural.
{
  const shift = newShiftStats();
  shift.hornCount = [9]; shift.hornSecs = [12]; shift.skidTiles = 180;
  const ctx = buildShiftContext(shift, {
    photos: 6, timeSecs: 1200, tapeColour: 'red', parking: 'neat',
  });
  for (const tpl of Object.values(POOL).flat()) {
    for (const n of [1, 3]) {
      if (n === 1 && /photos>=2|n>=2/.test(tpl.when || '')) continue; // gated to plural counts
      if (tpl.nFrom) ctx[tpl.nFrom] = n;
      const text = renderTemplate(tpl, ctx, { n, km: 1.8, botKind: 'cone' });
      assert.doesNotMatch(text, /\{\w+\}/, `${tpl.id} n=${n} filled: ${text}`);
      assert.doesNotMatch(text,
        /\b1 (photographs|barrels|spills|boxes|cones|times|impacts|stacks|intruders|skid marks|seconds|minutes)\b/,
        `${tpl.id} singular grammar: ${text}`);
    }
  }
  // Exact-count wordings from the pool.
  const byId = Object.fromEntries(Object.values(POOL).flat().map((t) => [t.id, t]));
  ctx.photos = 17; ctx.barrelsLeaked = 3;
  assert.equal(renderTemplate(byId['work.perfect.4'], ctx, { n: 17 }),
    'Seventeen photographs, all of them sharp.');
  assert.equal(renderTemplate(byId['barrels.0'], ctx, { n: 3 }),
    'Three barrels leaked. All three were taped, filled, and forgiven.');
  assert.equal(renderTemplate(byId['work.time.5'], ctx, { n: 20 }),
    'Twenty minutes, give or take a second shift.');
  assert.match(renderTemplate(byId['work.time.5'], ctx, { n: 25 }), /^20 minutes\./);
}

// Run-over latching: one contact episode is one count, in the latch helper
// and through a real update step with the cone bot held under the truck.
{
  const g = newGame(1, 0);
  assert.equal(noteShiftContact(g, 'k', true), true);
  assert.equal(noteShiftContact(g, 'k', true), false);
  assert.equal(noteShiftContact(g, 'k', false), false);
  assert.equal(noteShiftContact(g, 'k', true), true);

  g.started = true; g.zones = []; g.walls = g.walls.slice(0, 4);
  const bot = g.coneBot;
  g.fl.speed = 1;
  for (let i = 0; i < 30; i++) {
    bot.show = 1; bot.x = g.fl.x + 0.5; bot.y = g.fl.y; bot.state = 'loiter'; bot.path = [];
    update(g, { up: true }, 1 / 60);
  }
  assert.equal(g.shift.runOver.cone, 1, 'one episode, one run-over');
}

// Horn edge/duration per truck.
{
  const g = newGame(1, 0);
  g.started = true;
  for (let i = 0; i < 30; i++) update(g, { horn: true }, 1 / 60);
  for (let i = 0; i < 10; i++) update(g, {}, 1 / 60);
  for (let i = 0; i < 15; i++) update(g, { horn: true }, 1 / 60);
  assert.equal(g.shift.hornCount[0], 2);
  assert.ok(Math.abs(g.shift.hornSecs[0] - 0.75) < 0.03, `horn secs ${g.shift.hornSecs[0]}`);
}

// Skid accumulation survives the marks being cleaned away.
{
  const g = newGame(1, 0);
  const t = g.trucks[0];
  t.slip = 1; t.fl.speed = 2;
  stepSkidMarks(g);
  g.clock += 0.2; t.skidAt = -Infinity;
  t.fl.x += 1;
  stepSkidMarks(g);
  const tiles = g.shift.skidTiles;
  assert.ok(tiles > 0, 'skid tiles accumulated');
  g.skidMarks = []; // cleaner finished
  assert.equal(g.shift.skidTiles, tiles, 'counter survives cleaning');
}

// Savestate round-trip, old-save defaults, snapshot carries the counters.
{
  const g = newGame(2, 0);
  g.shift.runOver.cone = 3;
  g.shift.hornCount = [4]; g.shift.hornSecs = [2.5];
  g.shift.barrelRepairCounts = { 'barrel:1:2:0': 2 };
  const data = JSON.parse(JSON.stringify(serializeGame(g)));
  const restored = deserializeGame(data);
  assert.equal(restored.shift.runOver.cone, 3);
  assert.deepEqual(restored.shift.hornCount, [4]);
  assert.equal(restored.shift.barrelRepairCounts['barrel:1:2:0'], 2);

  const old = JSON.parse(JSON.stringify(serializeGame(g)));
  delete old.state.shift; // save from before the accumulator existed
  const fromOld = deserializeGame(old);
  assert.deepEqual(fromOld.shift, newShiftStats(), 'old save defaults to zeros');
  assert.deepEqual(normalizeShift({ runOver: { cone: 'x' }, hornCount: [1, -2] }).hornCount, [1, 0]);

  const guest = newGame(2, 0);
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(g))));
  assert.equal(guest.shift.runOver.cone, 3, 'host-counted stats reach guests');
}

// Hitch totals: saved with the game so a mid-level update/reload resumes
// them, old saves marked partial, never snapshotted to guests.
{
  const g = newGame(2, 0);
  assert.deepEqual(g.hitches, newHitchStats(), 'a fresh level starts complete at zero');
  g.time = 600; g.clock = 650; g.started = true;
  g.hitches = { over25: 12, over50: 3, over100: 1, worst: 141.6, ticks: 39_000, partial: false };
  const data = JSON.parse(JSON.stringify(serializeGame(g)));
  assert.deepEqual(data.state.hitches, g.hitches, 'hitch totals are in the savestate');
  const restored = deserializeGame(data);
  assert.deepEqual(restored.hitches, g.hitches, 'a reload resumes the totals with the progress');
  // A second save/reload cycle keeps them (and a partial flag) intact.
  restored.hitches.ticks += 60;
  assert.equal(deserializeGame(JSON.parse(JSON.stringify(serializeGame(restored)))).hitches.ticks, 39_060);

  const old = JSON.parse(JSON.stringify(serializeGame(g)));
  delete old.state.hitches; // save from before hitch totals were persisted
  const fromOld = deserializeGame(old);
  assert.deepEqual(fromOld.hitches, { ...newHitchStats(), partial: true },
    'an old save mid-level defaults to zeros marked partial');
  const oldFresh = JSON.parse(JSON.stringify(serializeGame(newGame(2, 0))));
  delete oldFresh.state.hitches;
  assert.deepEqual(deserializeGame(oldFresh).hitches, newHitchStats(),
    'an old save with no progress yet is not partial: nothing was missed');
  const junk = JSON.parse(JSON.stringify(serializeGame(g)));
  junk.state.hitches = { over25: 'many', ticks: -5 };
  assert.deepEqual(deserializeGame(junk).hitches, { ...newHitchStats(), partial: true },
    'junk hitch totals sanitise instead of failing the load, marked partial');
  const partial = JSON.parse(JSON.stringify(serializeGame(g)));
  partial.state.hitches.partial = true;
  assert.equal(deserializeGame(partial).hitches.partial, true, 'partial survives further reloads');

  // Guests never send statistics and the host device is the one measured:
  // hitch totals stay off the wire, unlike the host-counted shift counters.
  const guest = newGame(2, 0);
  const snap = JSON.parse(JSON.stringify(snapshot(g)));
  assert.equal(snap.hitches, undefined, 'hitch totals are not snapshotted');
  applySnapshot(guest, snap);
  assert.deepEqual(guest.hitches, newHitchStats(), 'a guest keeps its own (unused) totals');

  // Endless carries them the same way, old endless saves included.
  const e = newEndless(7);
  e.time = 300; e.clock = 320; e.started = true;
  e.hitches = { over25: 4, over50: 1, over100: 0, worst: 80, ticks: 19_200, partial: false };
  assert.deepEqual(deserializeEndless(JSON.parse(JSON.stringify(serializeEndless(e)))).hitches,
    e.hitches, 'endless hitch totals round-trip');
  const oldEndless = JSON.parse(JSON.stringify(serializeEndless(e)));
  delete oldEndless.state.hitches;
  assert.deepEqual(deserializeEndless(oldEndless).hitches, { ...newHitchStats(), partial: true },
    'an old endless save mid-run is partial');

  assert.deepEqual(normalizeHitches(null), newHitchStats());
  assert.deepEqual(normalizeHitches(null, true), { ...newHitchStats(), partial: true });
  assert.deepEqual(normalizeHitches({ over25: 2.9, over50: 1, over100: 0, worst: 55.5, ticks: 100 }),
    { over25: 2, over50: 1, over100: 0, worst: 55.5, ticks: 100, partial: false },
    'counts floor, worst keeps its fraction');
  const bare = { time: 10 };
  assert.equal(ensureHitches(bare).partial, true, 'ensure on a played game without totals marks partial');
  assert.equal(ensureHitches(bare), bare.hitches, 'ensure is stable once created');
  assert.equal(ensureHitches({}).partial, false, 'ensure on a fresh game is complete');
}

const derivedBase = { photos: 4, timeSecs: 300, parking: 'neat', players: 1, localTruck: 0 };

// Selection: deterministic per seed, at most 3 lines, slot order, no stat
// repeated, player line only over the threshold.
{
  const shift = newShiftStats();
  shift.runOver.cone = 3; shift.flees.cone = 6; shift.fleesFromTruck = 6;
  shift.hornCount = [8]; shift.hornSecs = [12]; shift.skidTiles = 180;
  const input = { shift, derived: { ...derivedBase, lostTotal: 100, parking: 'crooked' }, seed: 7, scoreTime: 300 };
  const a = buildShiftReport(input);
  const b = buildShiftReport(input);
  assert.deepEqual(a, b, 'same seed, same report (no reroll)');
  assert.ok(a.lines.length <= 3);
  assert.deepEqual(a.lines.map((l) => l.slot), ['work', 'bot', 'player']);
  assert.equal(new Set(a.lines.map((l) => l.stat)).size, a.lines.length, 'no stat repeated');
  assert.ok(a.lines[2].score >= PLAYER_THRESHOLD);

  const quiet = buildShiftReport({ shift: newShiftStats(), derived: derivedBase, seed: 7, scoreTime: 300 });
  assert.equal(quiet.lines.length, 2, 'quiet shift gets two lines');
  assert.ok(!quiet.lines.some((l) => l.slot === 'player'), 'player line under threshold withheld');

  // Fallback: zeroed stats (old save) still produce a dignified report.
  const fallback = buildShiftReport({ shift: null, derived: {}, seed: 1, scoreTime: 0 });
  assert.ok(fallback.lines.length >= 2 && fallback.text.length > 0);
}

// Template cooldown excludes recently used templates; rare lines respect
// their longer cooldown strictly.
{
  const fresh = POOL['work.perfect'][3];
  const memory = {
    shift: 1, events: {},
    templates: Object.fromEntries(POOL['work.perfect'].filter((t) => t !== fresh).map((t) => [t.id, 0])),
  };
  const report = buildShiftReport({ shift: newShiftStats(), derived: derivedBase, seed: 3, scoreTime: 300, memory });
  assert.equal(report.lines[0].templateId, fresh.id, 'cooled templates excluded');

  const rareMemory = {
    shift: 10, events: {},
    templates: Object.fromEntries(POOL.rare.map((t) => [t.id, 0])), // 9 shifts ago < 20
  };
  let rareSeen = 0;
  for (let seed = 0; seed < 40; seed++) {
    const withMemory = buildShiftReport({ shift: newShiftStats(), derived: derivedBase, seed, scoreTime: 300, memory: rareMemory });
    assert.ok(!withMemory.lines.some((l) => l.stat === 'rare'), 'rare still cooling down');
    const without = buildShiftReport({ shift: newShiftStats(), derived: derivedBase, seed, scoreTime: 300 });
    if (without.lines.some((l) => l.stat === 'rare')) rareSeen++;
  }
  assert.ok(rareSeen > 0, 'rare conjunction sometimes seasons the bot line');
}

// Event novelty decay changes the pick when a stat was remarked last shift.
{
  const shift = newShiftStats();
  shift.oilCleaned = 10; shift.oilDropsCleaned = 60; shift.oilSpilledDrops = 60;
  const derived = { ...derivedBase, lostTotal: 300 };
  const fresh = buildShiftReport({ shift, derived, seed: 5, scoreTime: 300 });
  assert.equal(fresh.lines[0].stat, 'oil');
  const memory = { shift: 1, templates: {}, events: { oil: 0 } }; // remarked last shift: x0.4
  const decayed = buildShiftReport({ shift, derived, seed: 5, scoreTime: 300, memory });
  assert.equal(decayed.lines[0].stat, 'work', 'novelty decay yields to another event');
}

// Anti-repeat memory round-trips through storage with a shift counter.
{
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const report = buildShiftReport({ shift: newShiftStats(), derived: derivedBase, seed: 2, scoreTime: 300 });
  recordShiftReport(storage, report);
  const memory = readShiftMemory(storage);
  assert.equal(memory.shift, 1);
  for (const line of report.lines) {
    assert.equal(memory.templates[line.templateId], 0);
    assert.equal(memory.events[line.stat], 0);
  }
  assert.deepEqual(readShiftMemory(null), { shift: 0, templates: {}, events: {} });
}

// Party: aggregated player stats + no camera, so every client builds the
// same report from the host's counters.
{
  const shift = newShiftStats();
  shift.hornCount = [1, 9]; shift.hornSecs = [0.5, 15];
  const derived = { ...derivedBase, players: 2, party: true, camera: { cab: 500, ov: 0, chase: 0 } };
  const a = buildShiftReport({ shift, derived: { ...derived, localTruck: 0 }, seed: 4, scoreTime: 300 });
  const b = buildShiftReport({ shift, derived: { ...derived, localTruck: 1, camera: { cab: 0, ov: 500, chase: 0 } }, seed: 4, scoreTime: 300 });
  assert.deepEqual(a, b, 'same report for the whole party');
}

// Wrong-way driving: crossing a paired one-way door against the flow is
// one latched episode (duration/distance accumulate), with-flow is free,
// and the event takes the player slot.
{
  const rooms = [{ x: 0, y: 0, w: 10, h: 12 }, { x: 11, y: 0, w: 10, h: 12 }];
  const doors = [{ x: 10, y: 1.5, w: 1, h: 2 }, { x: 10, y: 8.5, w: 1, h: 2 }];
  const { pairedDoorDirections } = await import('../js/doorways.js');
  const dir = pairedDoorDirections(rooms, doors).get(0);
  const g = { rooms, doors, shift: newShiftStats() };
  g.root = g;
  const from = { x: 10.5 + dir * 0.6, y: 2.5 }, to = { x: 10.5 - dir * 0.6, y: 2.5 };
  assert.equal(noteWrongWay(g, 0, from, to, 0.5), true, 'wrong-way crossing starts an episode');
  assert.deepEqual(g.shift.wrongWayCount, [1]);
  assert.ok(g.shift.wrongWaySecs[0] > 0 && g.shift.wrongWayTiles[0] > 0, 'duration/distance accumulate');
  assert.equal(noteWrongWay(g, 0, to, { x: to.x - dir * 0.4, y: 2.5 }, 0.5), false, 'latched within the episode');
  assert.deepEqual(g.shift.wrongWayCount, [1]);
  noteWrongWay(g, 0, { x: 5, y: 2.5 }, { x: 4, y: 2.5 }, 0.5); // leave the approach zone
  assert.equal(noteWrongWay(g, 0, from, to, 0.5), true, 'a later crossing is a new episode');
  assert.deepEqual(g.shift.wrongWayCount, [2]);

  const withFlow = { rooms, doors, shift: newShiftStats() };
  withFlow.root = withFlow;
  assert.equal(noteWrongWay(withFlow, 0, to, from, 0.5), false, 'with the flow does not count');
  assert.deepEqual(withFlow.shift.wrongWayCount, []);

  const shift = newShiftStats();
  shift.wrongWayCount = [2]; shift.wrongWaySecs = [3];
  const report = buildShiftReport({ shift, derived: derivedBase, seed: 1, scoreTime: 300 });
  assert.equal(report.lines.at(-1).slot, 'player');
  assert.equal(report.lines.at(-1).stat, 'wrongWay');
  assert.match(report.lines.at(-1).text, /other way 2 times|entrance\. Twice|suggestions 2 times|Wrong way for 3 seconds/);
}

// Template {n} means the count its nFrom names, not the event's headline n.
{
  const shift = newShiftStats();
  shift.barrelsRefilled = 2; shift.conesPlaced = 8; shift.conesLasered = 1;
  shift.wallCrashes = [5]; shift.stackCrashes = [4];
  const ctx = buildShiftContext(shift, derivedBase);
  const byId = Object.fromEntries(Object.values(POOL).flat().map((t) => [t.id, t]));
  assert.match(renderTemplate(byId['barrels.3'], ctx, { n: 0 }), /refilled 2 barrels/);
  assert.match(renderTemplate(byId['cone.work.2'], ctx, { n: 8 }), /One cone was lasered/);
  assert.match(renderTemplate(byId['crashes.0'], ctx, { n: 9 }), /touched 5 times/);
}

// Gallery caption: report lines + small score line + hint, in the photos
// phase (Save-and-end and Save-and-continue both land here), while waiting,
// and once on the endless end screen. Entry shows none of it.
{
  const calls = [];
  const ctx = {
    setTransform() {}, clearRect() {}, save() {}, restore() {},
    fillRect: (...args) => calls.push(['rect', ...args]),
    fillText: (...args) => calls.push(['text', ...args]),
    measureText: (t) => ({ width: t.length * 7 }),
  };
  const view = {
    width: 360, height: 640, dpr: 1, gallery: 'photos',
    galleryHint: 'Touch to continue', galleryScore: 'Final score: 1234',
    shiftReport: ['All zones approved. The inspector did not raise his voice once.',
      'Nobody ran over the cone bot. A personal best for everyone.'],
  };
  drawResults(ctx, { status: 'won' }, view);
  let texts = calls.filter(([k]) => k === 'text').map(([, t]) => t);
  assert.ok(texts.some((t) => t.includes('All zones approved')), 'report line in caption');
  assert.ok(texts.some((t) => t.includes('Nobody ran over')), 'second report line in caption');
  assert.ok(texts.includes('Final score: 1234'), 'small score line');
  assert.equal(texts[texts.length - 1], 'Touch to continue', 'hint remains last');
  const bar = calls.find(([k]) => k === 'rect');
  assert.ok(bar[4] > 44, `hint field grows for the caption (${bar[4]}px)`);

  calls.length = 0;
  drawResults(ctx, { status: 'won' }, { ...view, gallery: 'waiting' });
  texts = calls.filter(([k]) => k === 'text').map(([, t]) => t);
  assert.ok(texts.some((t) => t.includes('All zones approved')));
  assert.equal(texts[texts.length - 1], 'Waiting for the next round');

  calls.length = 0;
  drawResults(ctx, { status: 'won' }, { ...view, gallery: 'entry' });
  assert.ok(!calls.some(([k]) => k === 'text'), 'entry form carries no caption');

  calls.length = 0;
  drawResults(ctx, { status: 'over', endless: {} },
    { ...view, gallery: false, galleryScore: 'Score: 900 points', touch: true });
  texts = calls.filter(([k]) => k === 'text').map(([, t]) => t);
  assert.ok(texts.some((t) => t.includes('All zones approved')), 'endless end screen report');
  assert.ok(texts.includes('Score: 900 points'));
  assert.equal(texts[texts.length - 1], 'Tap to play again');
}

// Balanced caption wrap: no orphaned closing word in portrait widths,
// never more lines than greedy, no line over width. Proportional fake
// measure (narrow i/l, wide m/w) so the sweep is not monospace-trivial.
{
  const charW = (c) => ('il.,\''.includes(c) ? 3 : 'mwMW'.includes(c) ? 11 : c === ' ' ? 4 : 7);
  const ctx = { measureText: (t) => ({ width: [...t].reduce((s, c) => s + charW(c), 0) }) };
  const greedy = (text, maxW) => {
    const out = []; let cur = '';
    for (const w of text.split(' ')) {
      const next = cur ? `${cur} ${w}` : w;
      if (cur && ctx.measureText(next).width > maxW) { out.push(cur); cur = w; } else cur = next;
    }
    if (cur) out.push(cur);
    return out;
  };
  const examples = [
    'Three barrels leaked. All three were taped, filled, and forgiven.',
    'Oil was spilled. Oil was cleaned. The floor remembers.',
    'A tape line wandered and was redrawn. Order restored.',
    'The sorter worked without interruption. Rare. Noted.',
  ];
  for (const text of examples) {
    const lines = wrapBalanced(ctx, text, 390 - 28);
    assert.ok(lines.length < 2 || lines.at(-1).includes(' '),
      `no widow @390: ${JSON.stringify(lines)}`);
    assert.equal(lines.length, greedy(text, 390 - 28).length, 'same line count as greedy');
    for (const line of lines) assert.ok(ctx.measureText(line).width <= 390 - 28, 'within width');
  }
  assert.deepEqual(wrapBalanced(ctx, '', 362), []);
  assert.deepEqual(wrapBalanced(ctx, 'Noted.', 362), ['Noted.']);
  assert.deepEqual(wrapBalanced(ctx, 'A quiet shift.', 362), ['A quiet shift.']);
  assert.deepEqual(wrapBalanced({}, 'A quiet shift.', 362), ['A quiet shift.'],
    'no measureText falls back unwrapped');

  // Whole pool sweep: every rendered template, four portrait widths.
  const shift = newShiftStats();
  shift.hornCount = [9]; shift.hornSecs = [12]; shift.skidTiles = 180;
  const sctx = buildShiftContext(shift, { photos: 6, timeSecs: 1200, tapeColour: 'red' });
  let checked = 0;
  for (const tpl of Object.values(POOL).flat()) {
    for (const n of [1, 3]) {
      if (tpl.nFrom) sctx[tpl.nFrom] = n;
      const text = renderTemplate(tpl, sctx, { n, km: 1.8, botKind: 'cone' });
      for (const vw of [360, 390, 412, 430]) {
        const maxW = vw - 28;
        const lines = wrapBalanced(ctx, text, maxW);
        assert.ok(lines.length <= greedy(text, maxW).length,
          `${tpl.id} @${vw} no extra lines`);
        assert.ok(lines.length < 2 || lines.at(-1).includes(' '),
          `${tpl.id} @${vw} no widow: ${JSON.stringify(lines)}`);
        for (const line of lines) {
          assert.ok(ctx.measureText(line).width <= maxW || !line.includes(' '),
            `${tpl.id} @${vw} line within width`);
        }
        checked++;
      }
    }
  }
  assert.ok(checked > 1000, `pool sweep covered ${checked} cases`);
}

console.log('shiftreport tests passed');
