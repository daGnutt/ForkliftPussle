import { newGame } from './game.js';
import { serializeGame, deserializeGame, slimSaveForStorage, stripPhotoScenes, stripSaveExtras } from './savestate.js';

export const DAILY_LEVEL = 22;
export const DAILY_BOARD = -1;
const STORAGE_KEY = 'forklift-daily';
const STREAK_KEY = 'forklift-dailyStreak';
const LEGACY_PREFIX = `${STORAGE_KEY}-`;

export const dailyDate = (date = new Date()) => date.toISOString().slice(0, 10);
export const dailySeed = (date) => Number(date.replaceAll('-', ''));

function retainedDates(date) {
  const previous = new Date(`${date}T00:00:00Z`);
  previous.setUTCDate(previous.getUTCDate() - 1);
  return new Set([date, dailyDate(previous)]);
}

function previousDate(date) {
  const previous = new Date(`${date}T00:00:00Z`);
  previous.setUTCDate(previous.getUTCDate() - 1);
  return dailyDate(previous);
}

function readStreak(store) {
  try {
    const streak = JSON.parse(store.getItem(STREAK_KEY));
    if (streak && /^\d{4}-\d{2}-\d{2}$/.test(streak.last)
      && Number.isSafeInteger(streak.current) && streak.current > 0
      && Number.isSafeInteger(streak.max) && streak.max >= streak.current) return streak;
  } catch { /* Ignore damaged streak data. */ }
  return { last: '', current: 0, max: 0 };
}

function recordCompletion(streak, date) {
  if (date <= streak.last) return streak;
  const current = streak.last === previousDate(date) ? streak.current + 1 : 1;
  return { last: date, current, max: Math.max(streak.max, current) };
}

function reconcileStreak(store, records, date) {
  let streak = readStreak(store);
  const original = streak;
  for (const [savedDate, save] of [...records].sort(([a], [b]) => a.localeCompare(b))) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(savedDate)
      || !Number.isFinite(Date.parse(`${savedDate}T00:00:00Z`))
      || dailyDate(new Date(`${savedDate}T00:00:00Z`)) !== savedDate
      || savedDate <= streak.last || savedDate > date || save.state?.status !== 'won'
      || save.level !== DAILY_LEVEL || save.seed !== dailySeed(savedDate) || save.hard !== true) continue;
    try { deserializeGame(save); } catch { continue; }
    streak = recordCompletion(streak, savedDate);
  }
  if (streak !== original) store.setItem(STREAK_KEY, JSON.stringify(streak));
  return streak;
}

function legacyKeys(store) {
  const keys = [];
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (key?.startsWith(LEGACY_PREFIX)) keys.push(key);
  }
  return keys;
}

function readDailySaves(store, date) {
  const saved = store.getItem(STORAGE_KEY);
  const parsed = saved === null ? [] : JSON.parse(saved);
  if (!Array.isArray(parsed) || parsed.some((entry) => !entry || typeof entry.date !== 'string'
    || !entry.save || typeof entry.save !== 'object' || Array.isArray(entry.save))) {
    throw new Error('Invalid daily challenge save list');
  }

  const keep = retainedDates(date);
  const records = new Map();
  const allRecords = new Map();
  for (const entry of parsed) {
    if (!allRecords.has(entry.date)) allRecords.set(entry.date, entry.save);
    // Never prune records newer than the requested date: reading yesterday's
    // attempt (the menu does this on every open) must not delete today's
    // in-progress attempt, and saving yesterday's game after midnight must
    // not delete today's either.
    if ((keep.has(entry.date) || entry.date > date) && !records.has(entry.date)) records.set(entry.date, entry.save);
  }
  const oldKeys = legacyKeys(store);
  const changed = records.size !== parsed.length || oldKeys.length > 0;
  return { records, allRecords, oldKeys, changed, hadSavedList: saved !== null };
}

// Write the daily list, degrading instead of throwing on quota: scenes
// verified in the photo archive are stripped outright, the rest are
// budget-slimmed (oldest-first), then other dates lose every scene, then
// today's record too, then cosmetic extras, and only as a last resort are
// other dates dropped. Today's attempt is never sacrificed for yesterday's
// picture. Throws only when even that cannot be stored.
function writeDailyRecords(store, records, today, { verifiedSceneKeys = null } = {}) {
  const entries = () => [...records].map(([date, save]) => ({ date, save }));
  const slim = (save, date) => slimSaveForStorage(save, undefined,
    { verifiedSceneKeys, runId: save.state?.photoRunId || `daily:${date}` });
  const attempts = [
    () => entries().map(({ date, save }) => ({ date, save: slim(save, date) })),
    () => entries().map(({ date, save }) => ({ date, save: date === today ? slim(save, date) : stripPhotoScenes(slim(save, date)) })),
    () => entries().map(({ date, save }) => ({ date, save: stripPhotoScenes(slim(save, date)) })),
    () => entries().map(({ date, save }) => ({ date, save: stripSaveExtras(stripPhotoScenes(slim(save, date))) })),
    () => entries().filter(({ date }) => date === today)
      .map(({ date, save }) => ({ date, save: stripSaveExtras(stripPhotoScenes(slim(save, date))) })),
  ];
  let lastError;
  for (const attempt of attempts) {
    try { store.setItem(STORAGE_KEY, JSON.stringify(attempt())); return; }
    catch (err) { lastError = err; }
  }
  throw lastError;
}

function persistDailySaves(store, dailySaves, date) {
  const { records, oldKeys } = dailySaves;
  if (dailySaves.changed) {
    for (const key of oldKeys) store.removeItem(key); // free quota before writing
    if (dailySaves.hadSavedList || records.size) {
      writeDailyRecords(store, records, date);
    } else {
      store.removeItem(STORAGE_KEY);
    }
  }
}

export function dailyAttempt(store, date) {
  const dailySaves = readDailySaves(store, date);
  reconcileStreak(store, dailySaves.allRecords, date);
  persistDailySaves(store, dailySaves, date);
  const data = dailySaves.records.get(date);
  if (!data) return null;
  if (data.level !== DAILY_LEVEL || data.seed !== dailySeed(date) || data.hard !== true) throw new Error('Invalid daily challenge save');
  const game = deserializeGame(data, 0); // daily serials start at 0
  game.daily = date;
  return game;
}

export function dailyStreak(store, date) {
  const { allRecords } = readDailySaves(store, date);
  const streak = reconcileStreak(store, allRecords, date);
  const active = streak.last === date || streak.last === previousDate(date);
  return { current: active ? streak.current : 0, max: streak.max };
}

export function mergeDailyStreak(store, dates, date = dailyDate()) {
  const days = [...new Set(dates)].filter((day) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day > date) return false;
    const time = Date.parse(`${day}T00:00:00Z`);
    return Number.isFinite(time) && dailyDate(new Date(time)) === day;
  }).map((day) => Date.parse(`${day}T00:00:00Z`) / 86400000);
  if (!days.length) return;

  const { allRecords } = readDailySaves(store, date);
  const streak = reconcileStreak(store, allRecords, date);
  const ranges = days.map((day) => [day, day]);
  if (streak.last) {
    const last = Date.parse(`${streak.last}T00:00:00Z`) / 86400000;
    if (Number.isFinite(last)) ranges.push([last - streak.current + 1, last]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  let [start, end] = ranges[0], max = streak.max;
  for (const [from, to] of ranges.slice(1)) {
    if (from <= end + 1) end = Math.max(end, to);
    else {
      max = Math.max(max, end - start + 1);
      start = from;
      end = to;
    }
  }
  const merged = { last: dailyDate(new Date(end * 86400000)), current: end - start + 1, max: Math.max(max, end - start + 1) };
  store.setItem(STREAK_KEY, JSON.stringify(merged));
}

export function saveDaily(store, game, options = {}) {
  const dailySaves = readDailySaves(store, game.daily);
  const streak = reconcileStreak(store, dailySaves.allRecords, game.daily);
  dailySaves.records.set(game.daily, serializeGame(game, game.daily));
  for (const key of dailySaves.oldKeys) store.removeItem(key); // free quota before writing
  writeDailyRecords(store, dailySaves.records, game.daily, options);
  if (game.status === 'won') {
    const updated = recordCompletion(streak, game.daily);
    if (updated !== streak) store.setItem(STREAK_KEY, JSON.stringify(updated));
  }
}

export function startDaily(store, date) {
  const saved = dailyAttempt(store, date);
  if (saved) return saved;
  const game = newGame(DAILY_LEVEL, dailySeed(date), true, 0); // daily serials start at 0
  game.daily = date;
  saveDaily(store, game);
  return game;
}
