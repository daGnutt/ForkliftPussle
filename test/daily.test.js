import assert from 'node:assert/strict';
import { DAILY_BOARD, DAILY_LEVEL, dailyDate, dailySeed, dailyAttempt, startDaily, saveDaily } from '../js/daily.js';
import { generateLevel } from '../js/level.js';
import { fetchDailyPositions } from '../js/globalscores.js';

const store = {
  data: new Map(),
  getItem(key) { return this.data.get(key) ?? null; },
  setItem(key, value) { this.data.set(key, value); },
};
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
assert.equal(startDaily(store, date).status, 'won', 'a completed attempt cannot be restarted');
assert.equal(dailyAttempt(store, '2026-12-01'), null, 'a new UTC date has a separate attempt');
store.setItem('forklift-daily-2026-12-01', '{');
assert.throws(() => startDaily(store, '2026-12-01'), SyntaxError, 'a corrupt attempt must not restart');
assert.throws(() => startDaily({ getItem: () => null, setItem: () => { throw new Error('storage unavailable'); } }, date), /storage unavailable/);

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
console.log('daily challenge ok');
