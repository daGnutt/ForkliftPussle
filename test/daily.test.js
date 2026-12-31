import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { DAILY_BOARD, DAILY_LEVEL, dailyDate, dailySeed, dailyAttempt, dailyStreak, mergeDailyStreak, startDaily, saveDaily } from '../js/daily.js';
import { generateLevel } from '../js/level.js';
import { fetchDailyPositions, pullScores } from '../js/globalscores.js';
import { restoreHardPlayed, rememberLevel, rememberGame, splashMode } from '../js/splash-mode.js';

const makeStore = () => ({
  data: new Map(),
  getItem(key) { return this.data.get(key) ?? null; },
  setItem(key, value) { this.data.set(key, value); },
  removeItem(key) { this.data.delete(key); },
  key(index) { return [...this.data.keys()][index] ?? null; },
  get length() { return this.data.size; },
});
const store = makeStore();
{
  const prefs = makeStore();
  const selection = (hard = false, dailyCompleted = false, party = false, continuing = {}) =>
    splashMode(prefs, { hard, dailyCompleted, party, ...continuing });
  assert.deepEqual(selection(), { mode: 'normal', hardHint: false });
  rememberLevel(prefs, 9);
  assert.equal(selection().hardHint, false);
  rememberLevel(prefs, 10);
  assert.equal(selection().hardHint, true);
  rememberGame(prefs, { level: 2, hard: false, endless: {} });
  assert.deepEqual(selection(), { mode: 'endless', hardHint: true });
  rememberGame(prefs, { level: 2, hard: true, endless: {} });
  assert.equal(selection().hardHint, false);
  rememberLevel(prefs, 25);
  assert.equal(selection(true).mode, 'endless');
  rememberLevel(prefs, 26);
  rememberLevel(prefs, 1);
  assert.equal(selection(true).mode, 'daily');
  assert.equal(selection(false).mode, 'endless');
  assert.equal(selection(true, true).mode, 'endless');
  assert.equal(selection(true, false, true).mode, 'endless');
  rememberGame(prefs, { daily: '2026-11-30', hard: true });
  assert.equal(selection(false).mode, 'daily');
  assert.equal(selection(true, true).mode, 'normal');
  assert.equal(selection(true, false, true).mode, 'normal');
  assert.equal(selection(true, false, false, { normalContinue: true }).mode, 'normal', 'a saved normal level takes priority over recommendations');
  assert.equal(selection(false, false, false, { dailyContinue: true }).mode, 'daily', 'an unfinished daily attempt is recommended');
  assert.equal(selection(true, false, false, { normalContinue: true, dailyContinue: true }).mode, 'daily', 'daily takes priority when both modes can continue');
  assert.equal(selection(true, false, true, { normalContinue: true, dailyContinue: true }).mode, 'normal', 'continuation recommendations are suppressed in a party');
}
{
  const prefs = makeStore();
  prefs.setItem('forklift-level', '10');
  prefs.setItem('forklift-state', '{');
  prefs.setItem('forklift-daily', JSON.stringify([{ save: { hard: true, state: {} } }]));
  restoreHardPlayed(prefs);
  assert.equal(splashMode(prefs, { hard: false }).hardHint, false, 'existing hard saves count as having tried hard mode');
}
const date = dailyDate(new Date('2026-11-30T23:59:59Z'));
assert.equal(date, '2026-11-30');
assert.equal(dailyDate(new Date('2026-12-01T00:00:00Z')), '2026-12-01');
assert.equal(dailySeed(date), 20261130);
assert.equal(DAILY_BOARD, -1);
assert.equal(DAILY_LEVEL, 22);
assert.equal(dailyAttempt(store, date), null);

const game = startDaily(store, date);
assert.equal(game.level, DAILY_LEVEL);
assert.equal(game.seed, dailySeed(date));
assert.equal(game.hard, true);
assert.equal(game.daily, date);
assert.equal(game.bot.serialNo, 0, 'daily bot serials start at 0');
assert.deepEqual([...JSON.parse(store.getItem('forklift-daily'))].map(({ date: savedDate }) => savedDate), [date]);
assert.equal(store.data.has(`forklift-daily-${date}`), false);
const layout = generateLevel(DAILY_LEVEL, dailySeed(date));
assert.equal(layout.w, 44);
assert.equal(layout.h, 31);
assert.deepEqual(game.zones.map(({ x, y, color, count }) => ({ x, y, color, count })),
  layout.zones.map(({ x, y, color, count }) => ({ x, y, color, count })));
game.time = 123;
game.fl.x += 0.1;
saveDaily(store, game);
const resumed = startDaily(store, date);
assert.equal(resumed.time, 123);
assert.equal(resumed.fl.x, game.fl.x);
resumed.status = 'won';
saveDaily(store, resumed);
const legacyWonSave = JSON.parse(store.getItem('forklift-daily')).find((entry) => entry.date === date).save;
assert.equal(startDaily(store, date).status, 'won', 'a completed attempt cannot be restarted');
assert.equal(dailyAttempt(store, '2026-12-01'), null, 'a new UTC date has a separate attempt');
startDaily(store, '2026-12-01');
assert.deepEqual(JSON.parse(store.getItem('forklift-daily')).map(({ date: savedDate }) => savedDate), [date, '2026-12-01']);
startDaily(store, '2026-12-02');
assert.deepEqual(JSON.parse(store.getItem('forklift-daily')).map(({ date: savedDate }) => savedDate), ['2026-12-01', '2026-12-02']);

const obsolete = makeStore();
obsolete.data.set(`forklift-daily-${date}`, JSON.stringify(legacyWonSave));
obsolete.data.set('forklift-daily-2026-11-20', '{}');
assert.notEqual(startDaily(obsolete, date).status, 'won', 'old per-date saves are discarded rather than migrated');
assert.deepEqual(JSON.parse(obsolete.getItem('forklift-daily')).map(({ date: savedDate }) => savedDate), [date]);
assert.equal(obsolete.length, 1, 'old per-date keys are removed');
{
  // Regression: the menu reads today's attempt, then yesterday's, on every
  // open (refreshMenuDaily). Reading yesterday must not prune today's
  // in-progress attempt from storage — that restarted the daily whenever
  // the menu was opened outside the daily (e.g. to apply an update).
  const menu = makeStore();
  const yesterdayGame = startDaily(menu, '2026-12-23');
  yesterdayGame.status = 'won';
  yesterdayGame.time = 500;
  saveDaily(menu, yesterdayGame);
  const todayGame = startDaily(menu, '2026-12-24');
  todayGame.time = 321;
  saveDaily(menu, todayGame);
  assert.equal(dailyAttempt(menu, '2026-12-24').time, 321);
  assert.equal(dailyAttempt(menu, '2026-12-23').status, 'won');
  assert.equal(dailyAttempt(menu, '2026-12-24').time, 321, 'reading yesterday must not delete today\'s attempt');
  assert.deepEqual(JSON.parse(menu.getItem('forklift-daily')).map(({ date: savedDate }) => savedDate), ['2026-12-23', '2026-12-24']);
  saveDaily(menu, yesterdayGame);
  assert.equal(dailyAttempt(menu, '2026-12-24').time, 321, 'saving yesterday\'s game must not delete today\'s attempt');
  const solo = makeStore();
  const soloGame = startDaily(solo, '2026-12-24');
  soloGame.time = 99;
  saveDaily(solo, soloGame);
  assert.equal(dailyAttempt(solo, '2026-12-23'), null);
  assert.equal(dailyAttempt(solo, '2026-12-24').time, 99, 'reading a missing yesterday must not delete today\'s attempt');
}
store.setItem('forklift-daily', '{');
assert.throws(() => startDaily(store, '2026-12-01'), SyntaxError, 'a corrupt attempt must not restart');
assert.throws(() => startDaily({ getItem: () => null, setItem: () => { throw new Error('storage unavailable'); } }, date), /storage unavailable/);

{
  const streakStore = makeStore();
  const win = (day) => {
    const attempt = startDaily(streakStore, day);
    attempt.status = 'won';
    saveDaily(streakStore, attempt);
    return attempt;
  };
  assert.deepEqual(dailyStreak(streakStore, '2026-12-30'), { current: 0, max: 0 });
  const first = win('2026-12-30');
  saveDaily(streakStore, first);
  assert.deepEqual(dailyStreak(streakStore, '2026-12-31'), { current: 1, max: 1 }, 'yesterday remains active');
  win('2026-12-31');
  streakStore.removeItem('forklift-dailyStreak');
  dailyAttempt(streakStore, '2027-01-01');
  assert.deepEqual(dailyStreak(streakStore, '2027-01-01'), { current: 2, max: 2 }, 'recover retained completed attempts');
  win('2027-01-01');
  assert.deepEqual(dailyStreak(streakStore, '2027-01-01'), { current: 3, max: 3 }, 'consecutive UTC dates cross years');
  assert.deepEqual(dailyStreak(streakStore, '2027-01-03'), { current: 0, max: 3 }, 'a missed day breaks the streak');
  startDaily(streakStore, '2027-01-03');
  assert.deepEqual(dailyStreak(streakStore, '2027-01-03'), { current: 0, max: 3 }, 'unfinished attempts do not count');
  win('2027-01-03');
  assert.deepEqual(dailyStreak(streakStore, '2027-01-03'), { current: 1, max: 3 }, 'a new streak preserves the record');
  saveDaily(streakStore, first);
  assert.deepEqual(dailyStreak(streakStore, '2027-01-03'), { current: 1, max: 3 }, 'older completions cannot count twice');
}
{
  const recover = makeStore();
  const attempt = startDaily(recover, '2026-11-30');
  attempt.status = 'won';
  const setItem = recover.setItem;
  recover.setItem = function (key, value) {
    if (key === 'forklift-dailyStreak') throw new Error('storage unavailable');
    setItem.call(this, key, value);
  };
  assert.throws(() => saveDaily(recover, attempt), /storage unavailable/);
  recover.setItem = setItem;
  assert.deepEqual(dailyStreak(recover, '2026-12-01'), { current: 1, max: 1 }, 'recover a win if the streak write failed');
}

{
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<div id="dailyStreak"[^>]*\shidden/);
  const source = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  const refresh = source.match(/function refreshSplashMode\(\) \{[\s\S]*?\n\}/)[0];
  const prefs = makeStore();
  const streakEl = { hidden: true };
  const button = () => ({ classList: { toggle() {} } });
  const modeButtons = { normal: button(), endless: button(), daily: button() };
  let today = '2026-12-01', boardDone = false;
  const context = {
    document: { getElementById: () => streakEl }, localStorage: prefs,
    dailyDate: () => today, dailyAttempt, dailyStreak, splashMode, modeButtons,
    boardDoneToday: () => boardDone,
    easyOpt: { checked: true, closest: () => button() }, startBtn: modeButtons.normal,
    waitingForInput: false, game: {}, level: 7, mp: null,
  };
  runInNewContext(refresh, context);
  context.refreshSplashMode();
  assert.equal(modeButtons.normal.textContent, 'Start level 7');
  assert.equal(streakEl.hidden, true, 'new players do not see a streak');
  context.waitingForInput = true;
  context.game = { daily: false, endless: false, status: 'play', hard: false };
  context.refreshSplashMode();
  assert.equal(modeButtons.normal.textContent, 'Continue level 7');
  context.level = 8;
  context.refreshSplashMode();
  assert.equal(modeButtons.normal.textContent, 'Continue level 8', 'the button reflects the selected level');
  context.waitingForInput = false;
  context.game = {};
  context.level = 7;
  const attempt = startDaily(prefs, today);
  context.refreshSplashMode();
  assert.equal(streakEl.hidden, true, 'an unfinished attempt does not show a streak');
  assert.equal(modeButtons.daily.disabled, false, 'an unfinished attempt can be continued');
  boardDone = true;
  context.refreshSplashMode();
  assert.equal(modeButtons.daily.disabled, true, 'a score on the board means done, even if this attempt never won');
  assert.equal(modeButtons.daily.textContent, 'Daily challenge', 'no Continue once the board has a score');
  boardDone = false;
  attempt.status = 'won';
  saveDaily(prefs, attempt);
  context.refreshSplashMode();
  assert.equal(streakEl.hidden, false);
  assert.equal(streakEl.textContent, 'Daily streak: 1 · Best: 1');
  today = '2026-12-03';
  context.refreshSplashMode();
  assert.equal(streakEl.hidden, false, 'a previous win remains visible after a missed day');
  assert.equal(streakEl.textContent, 'Daily streak: 0 · Best: 1');
  prefs.setItem('forklift-daily', '{');
  context.refreshSplashMode();
  assert.equal(streakEl.hidden, true, 'unreadable streak data is not shown');
}

{
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
  const source = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  assert.match(html, /class="splash-panel loading"/);
  assert.match(css, /\.splash-panel\.loading\s*\{\s*visibility:\s*hidden/);
  const setup = source.match(/let dailyLookup = 0, dailyLookupTimer, dailyShownDate = '';[\s\S]*?\n\}\nfunction savePlayerName/)[0].replace(/\nfunction savePlayerName$/, '');
  const create = (name) => {
    let loading = true, nextTimer = 0, resolveFetch;
    const timers = new Map();
    const panel = { classList: {
      contains: () => loading,
      remove: () => { loading = false; },
    } };
    const positions = {};
    const noted = [];
    const context = {
      noteBoardResult: (name, date, r) => noted.push([name, r?.status]),
      refreshSplashMode() {},
      splashPanel: panel, splashOn: true, partyName: { value: name },
      dailyPositions: positions, dailyDate, dailySeed, DAILY_BOARD,
      formatTime: (time) => `${time}s`,
      location: { search: '' }, URLSearchParams, document: {},
      setTimeout: (fn, delay) => { const id = ++nextTimer; timers.set(id, { fn, delay }); return id; },
      clearTimeout: (id) => timers.delete(id),
      fetchDailyPositions: () => new Promise((resolve) => { resolveFetch = resolve; }),
    };
    runInNewContext(setup, context);
    const fire = (delay) => {
      const entry = [...timers].find(([, timer]) => timer.delay === delay);
      assert.ok(entry, `timer with delay ${delay} exists`);
      timers.delete(entry[0]);
      return entry[1].fn();
    };
    return { context, positions, noted, fire, isLoading: () => loading, resolve: (value) => resolveFetch(value) };
  };
  const blank = create('');
  blank.context.refreshDailyPositions();
  assert.equal(blank.isLoading(), false, 'no saved name reveals the panel immediately');
  assert.equal(blank.positions.hidden, true);

  const lookup = create('Alice');
  lookup.context.refreshDailyPositions();
  assert.equal(lookup.isLoading(), true, 'the panel stays hidden while the lookup is pending');
  const pending = lookup.fire(400);
  assert.equal(lookup.positions.hidden, true, 'positions are hidden rather than showing a loading placeholder');
  lookup.resolve([{ status: 'ranked', rank: 2, points: 42, time: 12 }, { status: 'none' }]);
  await pending;
  assert.equal(lookup.isLoading(), false);
  assert.equal(lookup.positions.hidden, false);
  assert.match(lookup.positions.textContent, /#2 — 42 points/);
  assert.deepEqual(lookup.noted, [['Alice', 'ranked']], 'a board score is remembered as daily done');
  assert.doesNotMatch(lookup.positions.textContent, /Loading/);

  const slow = create('Alice');
  slow.context.refreshDailyPositions();
  const timed = slow.fire(400);
  slow.fire(5000);
  await timed;
  assert.equal(slow.isLoading(), false, 'a stalled lookup does not block the splash indefinitely');
  assert.match(slow.positions.textContent, /leaderboard unavailable/);

  lookup.context.refreshDailyPositions();
  assert.equal(lookup.isLoading(), false, 'later refreshes do not hide the panel');
  assert.equal(lookup.positions.hidden, true, 'later refreshes do not show stale positions or a placeholder');

  const stale = create('Alice');
  stale.context.refreshDailyPositions();
  const old = stale.fire(400);
  stale.context.partyName.value = '';
  stale.context.refreshDailyPositions();
  stale.resolve([{ status: 'ranked', rank: 1, points: 100 }]);
  await old;
  assert.equal(stale.positions.hidden, true, 'an obsolete lookup cannot overwrite a newer name');
  assert.equal(stale.positions.textContent, '');
}

{
  const prefs = makeStore();
  const today = dailyDate();
  const day = (offset) => {
    const date = new Date(`${today}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + offset);
    return dailyDate(date);
  };
  const entry = (date, name = 'Alice', suffix = ':-1') => ({
    board: `${date.replaceAll('-', '')}${suffix}`, name, points: 10, time: 1,
  });
  mergeDailyStreak(prefs, [day(0)], today);
  const firstPage = [
    entry(day(-2)), entry(day(-1)), entry(day(-1)), entry(day(0)),
    entry('2020-01-01'), entry('2020-01-02'), entry('2020-01-03'), entry('2020-01-04'),
    entry(day(-3), 'Other'), entry(day(1)), entry('2020-02-30'), entry(day(-3), 'Alice', ':-1:p2'),
    ...Array.from({ length: 88 }, () => ({ board: '1:1', name: 'Alice', points: 10, time: 1 })),
  ];
  const pages = async (name, offset) => ({ data: offset === 0 ? firstPage : [entry(day(-2))], total: 101 });
  const result = await pullScores(prefs, 'alice', pages);
  assert.equal(result.fetched, 101);
  assert.deepEqual(dailyStreak(prefs, today), { current: 3, max: 4 }, 'merge local and remote runs without counting duplicates, invalid dates or other players');
  await pullScores(prefs, 'alice', pages);
  assert.deepEqual(dailyStreak(prefs, today), { current: 3, max: 4 }, 'repeated pulls are idempotent');
  mergeDailyStreak(prefs, [day(1)], day(1));
  assert.deepEqual(dailyStreak(prefs, day(1)), { current: 4, max: 4 }, 'later completions extend the imported streak');
  const before = prefs.getItem('forklift-dailyStreak');
  assert.equal(await pullScores(prefs, 'alice', async (name, offset) => offset ? null : { data: firstPage, total: 101 }), null);
  assert.equal(prefs.getItem('forklift-dailyStreak'), before, 'failed pulls do not change streaks');
  const partial = await pullScores(prefs, 'alice', async () => ({ data: [], total: 1 }));
  assert.equal(partial.incomplete, true, 'incomplete history is reported');
  const setItem = prefs.setItem;
  prefs.setItem = function (key, value) {
    if (key === 'forklift-dailyStreak') throw new Error('storage unavailable');
    setItem.call(this, key, value);
  };
  const failed = await pullScores(prefs, 'alice', async () => ({ data: [entry(day(0))], total: 1 }));
  assert.equal(failed.streakError, true, 'streak persistence failures are reported');
}
{
  const source = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  const setup = source.match(/document\.getElementById\('menuPull'\)\.addEventListener\('click', async \(\) => \{[\s\S]*?\n\}\);/)[0];
  let handler, refreshed = false;
  const pullMsg = {};
  const context = {
    document: { getElementById: () => ({ addEventListener: (_, fn) => { handler = fn; } }) },
    pullName: { value: 'Alice' }, localStorage: {}, pullMsg, splashOn: true,
    savePlayerName() {}, refreshBest() {}, refreshSplashMode() { refreshed = true; },
    pullScores: async () => ({ fetched: 2, added: 1, incomplete: true, streakError: true }),
  };
  runInNewContext(setup, context);
  await handler();
  assert.equal(refreshed, true, 'pulling refreshes the visible splash');
  assert.match(pullMsg.textContent, /history is incomplete/);
  assert.match(pullMsg.textContent, /Could not update the daily streak/);
}

const boards = ['20261130:-1', '20261129:-1'];
const top = Array.from({ length: 100 }, (_, i) => ({ name: i === 99 ? 'Alice' : `Player${i}`, points: 1000 - i, time: i }));
let offsets = [];
const pages = async (name, offset, limit) => {
  assert.equal(name, 'ALICE');
  assert.equal(limit, 100);
  offsets.push(offset);
  return offset === 0
    ? { data: Array.from({ length: 100 }, () => ({ board: '0:1', name: 'ALICE' })), total: 101 }
    : { data: [{ board: boards[1], name: 'Alice' }], total: 101 };
};
assert.deepEqual(await fetchDailyPositions('ALICE', boards, pages, async (board) => board === boards[0] ? top : []), [
  { status: 'ranked', rank: 100, points: 901, time: 99 }, { status: 'outside' },
]);
assert.deepEqual(offsets, [0, 100]);
assert.deepEqual(await fetchDailyPositions('Alice', boards, async () => ({ data: [], total: 0 }), async () => []), [
  { status: 'none' }, { status: 'none' },
]);
assert.deepEqual(await fetchDailyPositions('Alice', boards, async () => null, async (board) => board === boards[0] ? top : []), [
  { status: 'ranked', rank: 100, points: 901, time: 99 }, { status: 'offline' },
]);
assert.deepEqual(await fetchDailyPositions('Alice', boards, async () => ({ data: [{ board: boards[1], name: 'Other' }], total: 1 }), async () => []), [
  { status: 'none' }, { status: 'none' },
], 'party roster matches do not count as scores under this name');
assert.deepEqual(await fetchDailyPositions('Alice', boards, async () => ({ data: [], total: 200 }), async () => []), [
  { status: 'incomplete' }, { status: 'incomplete' },
]);
let pageCount = 0;
const manyScores = async () => {
  pageCount++;
  return { data: Array.from({ length: 100 }, () => ({ board: '0:1', name: 'Alice' })), total: 2001 };
};
assert.deepEqual(await fetchDailyPositions('Alice', boards, manyScores, async () => []), [
  { status: 'incomplete' }, { status: 'incomplete' },
]);
assert.equal(pageCount, 20, 'player score search is bounded');
assert.deepEqual(await fetchDailyPositions('Alice', boards, async () => ({ data: [], total: 0 }), async (board) => board === boards[0] ? null : []), [
  { status: 'offline' }, { status: 'none' },
]);
assert.deepEqual(await fetchDailyPositions('  Alice   Smith  ', boards, async () => ({ data: [], total: 0 }), async () => [{ name: 'ALICE SMITH', points: 1, time: 0 }]), [
  { status: 'ranked', rank: 1, points: 1, time: 0 }, { status: 'ranked', rank: 1, points: 1, time: 0 },
]);
assert.deepEqual(await fetchDailyPositions('  ', boards), []);
// Quota: a daily save full of photo scenes, beside a hogging legacy save,
// must degrade and write instead of failing the attempt.
{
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
    key(i) { return [...this.data.keys()][i] ?? null; },
    get length() { return this.data.size; },
  });
  const store = quotaStore(900000);
  store.data.set('forklift-state', 'x'.repeat(600000)); // legacy hog
  const attempt = startDaily(store, '2026-12-27');
  const scene = () => ({ blob: 'x'.repeat(30000) });
  attempt.inspections = { seen: [], sigs: {}, photos: {}, areaPhotos: {}, recall: {}, checkedAreas: [] };
  for (let i = 0; i < 17; i++) {
    const photo = { n: i + 1, t: i * 60, ok: i < 12, layers: [1], pens: [{ shift: 0 }],
      rots: [0], offs: [{ x: 0, y: 0 }], at: { x: 1, y: 1 }, view: 0, dist: 3, scene: scene() };
    attempt.inspections.photos[`z${i}`] = photo;
    attempt.inspections.recall[`z${i}`] = { key: `z${i}`, photo: { ...photo, scene: scene() }, layers: [1], x: 1, y: 1, area: { x: 0, y: 0, w: 2, h: 2 } };
  }
  attempt.time = 1200;
  saveDaily(store, attempt); // must not throw
  assert.equal(dailyAttempt(store, '2026-12-27').time, 1200, 'the degraded daily attempt loads');
  assert.ok(store.data.get('forklift-daily').length < 400000, 'the stored daily list is slim');
}

{
  // Hitch totals ride the daily save like the rest of the attempt, so an
  // update/reload mid-daily does not restart them; a pre-persistence daily
  // save resumes marked partial.
  const hitchStore = makeStore();
  const attempt = startDaily(hitchStore, '2026-12-28');
  attempt.time = 400;
  attempt.hitches = { over25: 5, over50: 1, over100: 0, worst: 90, ticks: 24_000, partial: false };
  saveDaily(hitchStore, attempt);
  assert.deepEqual(dailyAttempt(hitchStore, '2026-12-28').hitches, attempt.hitches,
    'daily hitch totals resume with the attempt');
  const entries = JSON.parse(hitchStore.getItem('forklift-daily'));
  delete entries[0].save.state.hitches;
  hitchStore.setItem('forklift-daily', JSON.stringify(entries));
  assert.deepEqual(dailyAttempt(hitchStore, '2026-12-28').hitches,
    { over25: 0, over50: 0, over100: 0, worst: 0, ticks: 0, partial: true },
    'a pre-persistence daily save is partial');
}

{
  // Regression: the photo-archive reattach referenced `continuing` outside
  // the try block that declared it, so both daily entry points threw a
  // ReferenceError after startDaily and never left the splash/menu.
  const source = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  const menuFn = source.match(/function startDailyFromMenu\(\) \{[\s\S]*?\n\}\nmenuDailyTop/)[0]
    .replace(/\nmenuDailyTop$/, '');
  const splashHandler = source.match(/document\.getElementById\('seedForm'\)\.addEventListener\('submit', \(e\) => \{[\s\S]*?\n\}\);/)[0];
  for (const continuing of [false, true]) {
    const daily = { daily: '2026-12-31', level: 22, seed: 20261231, hitCount: 0, bonks: 0 };
    let reattached = 0, started = 0;
    const base = {
      boardDoneToday: () => false, mp: null, window: { alert() {} },
      dailyDate: () => '2026-12-31',
      dailyAttempt: () => continuing ? daily : null,
      startDaily: () => daily, localStorage: {},
      waitingForInput: false, gameplayInputSeen: true,
      stopLocal() {}, dailySaveFailed: true, ensurePhotoRun() {},
      photoArchive: { reattachGame: () => { reattached++; } },
      game: null, level: 0, seed: 0, hard: false, recorded: true,
      doneZones: null, doneSet: () => new Set(), hitCount: 9, bonkCount: 9,
      otherBonks: new Map(), otherH: new Map(),
      splashOn: true, splash: { classList: { add() {} } },
      rememberGame() {}, saveState() {}, toggleMenu() {},
      refreshMenuDaily() {}, refreshSplashMode() {}, startAudio() {},
      startGame: () => { started++; },
    };
    runInNewContext(menuFn, base);
    base.startDailyFromMenu();
    assert.equal(base.game, daily, 'menu daily start reaches the game');
    assert.equal(base.splashOn, false, 'menu daily start leaves the splash');
    assert.equal(base.waitingForInput, continuing);
    assert.equal(reattached, continuing ? 1 : 0, 'only a resumed daily reattaches scenes');

    let handler;
    const splashContext = { ...base, game: null, splashOn: true,
      document: { getElementById: () => ({ addEventListener: (_, fn) => { handler = fn; } }) } };
    runInNewContext(splashHandler, splashContext);
    handler({ preventDefault() {}, submitter: { id: 'dailyStart', disabled: false } });
    assert.equal(splashContext.game, daily, 'splash daily start reaches the game');
    assert.equal(started, 1, 'splash daily start calls startGame');
  }
}

console.log('daily challenge ok');
