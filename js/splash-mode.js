const LEVEL_KEY = 'forklift-highest-level';
const HARD_KEY = 'forklift-hard-played';
const MODE_KEY = 'forklift-last-mode';

export function restoreHardPlayed(store) {
  if (store.getItem(HARD_KEY) === '1') return;
  for (const key of ['forklift-state', 'forklift-endless-state', 'forklift-daily']) {
    try {
      const data = JSON.parse(store.getItem(key));
      const saves = Array.isArray(data) ? data.map((entry) => entry?.save) : [data];
      if (saves.some((save) => save?.hard === true && save.state)) {
        store.setItem(HARD_KEY, '1');
        return;
      }
    } catch { /* Leave invalid saves to their normal error handling. */ }
  }
}

export function rememberLevel(store, level) {
  const highest = Math.max(Number(store.getItem(LEVEL_KEY)) || 1, Number(level) || 1);
  store.setItem(LEVEL_KEY, String(highest));
}

export function rememberGame(store, game) {
  if (!game.daily && !game.endless) rememberLevel(store, game.level);
  if (game.hard) store.setItem(HARD_KEY, '1');
  store.setItem(MODE_KEY, game.daily ? 'daily' : game.endless ? 'endless' : 'normal');
}

export function splashMode(store, { hard, dailyCompleted, party = false, normalContinue = false, dailyContinue = false }) {
  const level = Math.max(Number(store.getItem(LEVEL_KEY)) || 1, Number(store.getItem('forklift-level')) || 1);
  const last = store.getItem(MODE_KEY);
  const fallback = last === 'endless' ? 'endless' : 'normal';
  const continuation = !party && dailyContinue && !dailyCompleted ? 'daily'
    : !party && normalContinue ? 'normal' : null;
  const mode = continuation || (!party && !dailyCompleted && hard && level >= 26 ? 'daily'
    : last === 'daily' && !party && !dailyCompleted ? 'daily' : fallback);
  return { mode, hardHint: level >= 10 && store.getItem(HARD_KEY) !== '1' };
}
