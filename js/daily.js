import { newGame } from './game.js';
import { serializeGame, deserializeGame } from './savestate.js';

export const DAILY_LEVEL = 22;
export const DAILY_BOARD = -1;
const STORAGE_KEY = 'forklift-daily';
const LEGACY_PREFIX = `${STORAGE_KEY}-`;

export const dailyDate = (date = new Date()) => date.toISOString().slice(0, 10);
export const dailySeed = (date) => Number(date.replaceAll('-', ''));

function retainedDates(date) {
  const previous = new Date(`${date}T00:00:00Z`);
  previous.setUTCDate(previous.getUTCDate() - 1);
  return new Set([date, dailyDate(previous)]);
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
  for (const entry of parsed) {
    if (keep.has(entry.date) && !records.has(entry.date)) records.set(entry.date, entry.save);
  }
  const oldKeys = legacyKeys(store);
  const changed = records.size !== parsed.length || oldKeys.length > 0;
  return { records, oldKeys, changed, hadSavedList: saved !== null };
}

function persistDailySaves(store, dailySaves) {
  const { records, oldKeys } = dailySaves;
  if (dailySaves.changed) {
    if (dailySaves.hadSavedList || records.size) {
      store.setItem(STORAGE_KEY, JSON.stringify([...records].map(([date, save]) => ({ date, save }))));
    } else {
      store.removeItem(STORAGE_KEY);
    }
    for (const key of oldKeys) store.removeItem(key);
  }
}

export function dailyAttempt(store, date) {
  const dailySaves = readDailySaves(store, date);
  persistDailySaves(store, dailySaves);
  const data = dailySaves.records.get(date);
  if (!data) return null;
  if (data.level !== DAILY_LEVEL || data.seed !== dailySeed(date) || data.hard !== true) throw new Error('Invalid daily challenge save');
  const game = deserializeGame(data);
  game.daily = date;
  return game;
}

export function saveDaily(store, game) {
  const dailySaves = readDailySaves(store, game.daily);
  dailySaves.records.set(game.daily, serializeGame(game, game.daily));
  store.setItem(STORAGE_KEY, JSON.stringify([...dailySaves.records].map(([date, save]) => ({ date, save }))));
  for (const key of dailySaves.oldKeys) store.removeItem(key);
}

export function startDaily(store, date) {
  const saved = dailyAttempt(store, date);
  if (saved) return saved;
  const game = newGame(DAILY_LEVEL, dailySeed(date), true);
  game.daily = date;
  saveDaily(store, game);
  return game;
}
