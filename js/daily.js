import { newGame } from './game.js';
import { serializeGame, deserializeGame } from './savestate.js';

export const DAILY_LEVEL = 22;
export const DAILY_BOARD = -1;
const PREFIX = 'forklift-daily-';

export const dailyDate = (date = new Date()) => date.toISOString().slice(0, 10);
export const dailySeed = (date) => Number(date.replaceAll('-', ''));

export function dailyAttempt(store, date) {
  const saved = store.getItem(PREFIX + date);
  if (saved === null) return null;
  const data = JSON.parse(saved);
  if (data.level !== DAILY_LEVEL || data.seed !== dailySeed(date) || data.hard !== true) throw new Error('Invalid daily challenge save');
  const game = deserializeGame(data);
  game.daily = date;
  return game;
}

export function saveDaily(store, game) {
  store.setItem(PREFIX + game.daily, JSON.stringify(serializeGame(game, game.daily)));
}

export function startDaily(store, date) {
  const saved = dailyAttempt(store, date);
  if (saved) return saved;
  const game = newGame(DAILY_LEVEL, dailySeed(date), true);
  game.daily = date;
  saveDaily(store, game);
  return game;
}
