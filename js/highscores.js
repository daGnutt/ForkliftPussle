// Local high scores per (seed, level), stored as { score, time, name } under one localStorage key.
const KEY = 'forklift-highscores';

const read = (store) => {
  try { return JSON.parse(store.getItem(KEY)) || {}; } catch { return {}; }
};
const keyOf = (seed, level) => `${seed || 0}:${level}`;

export function getBest(store, seed, level) {
  return read(store)[keyOf(seed, level)] || null;
}

// Lowest level number (from 1) with no saved score for this seed.
export function lowestUnscored(store, seed) {
  const all = read(store);
  let n = 1;
  while (all[keyOf(seed, n)]) n++;
  return n;
}

// Higher score wins; on equal score, less time wins.
export function beats(result, best) {
  return !best || result.score > best.score || (result.score === best.score && result.time < best.time);
}

export function saveBest(store, seed, level, result) {
  const all = read(store);
  all[keyOf(seed, level)] = { score: result.score, time: Math.round(result.time), name: result.name };
  write(store, all);
}

const TOP_KEY = 'forklift-top';
const TOP_N = 10;
const better = (a, b) => b.score - a.score || a.time - b.time;

// Local top 10 for a level, best first; falls back to the single best saved before lists existed.
export function getTop(store, seed, level) {
  let all = {};
  try { all = JSON.parse(store.getItem(TOP_KEY)) || {}; } catch { /* ignore */ }
  const list = all[keyOf(seed, level)];
  if (list) return list;
  const best = getBest(store, seed, level);
  return best ? [{ score: best.score, time: best.time, name: best.name }] : [];
}

// Adds a finished run to the level's top 10; returns false when it did not make the list.
export function addTop(store, seed, level, result) {
  const list = getTop(store, seed, level);
  const entry = { score: result.score, time: Math.round(result.time), name: result.name };
  const next = [...list, entry].sort(better).slice(0, TOP_N);
  if (!next.includes(entry)) return false;
  let all = {};
  try { all = JSON.parse(store.getItem(TOP_KEY)) || {}; } catch { /* ignore */ }
  all[keyOf(seed, level)] = next;
  try { store.setItem(TOP_KEY, JSON.stringify(all)); } catch { /* storage unavailable */ }
  return true;
}

// Adds a score downloaded from the global list (board "seed:level"). It is flagged synced since the server already has it.
// Returns true if it changed the local data (new top-10 entry or new best); an identical entry is never added twice.
export function mergeRemote(store, board, r) {
  const m = /^(-?\d+):(-?\d+)$/.exec(board);
  if (!m) return false;
  const seed = Number(m[1]), level = Number(m[2]);
  const result = { score: r.score, time: Math.round(r.time), name: r.name };
  let changed = false;
  if (!getTop(store, seed, level).some((e) => e.score === result.score && e.time === result.time && e.name === result.name)) changed = addTop(store, seed, level, result);
  if (beats(result, getBest(store, seed, level))) {
    saveBest(store, seed, level, result);
    markSynced(store, board, result);
    changed = true;
  }
  return changed;
}

const write = (store, all) => {
  try { store.setItem(KEY, JSON.stringify(all)); } catch { /* storage unavailable */ }
};

// Entries not yet uploaded to the global list (no `synced` flag; includes scores saved before online scores existed).
export function unsynced(store) {
  return Object.entries(read(store))
    .filter(([, e]) => !e.synced)
    .map(([board, e]) => ({ board, level: Number(board.slice(board.lastIndexOf(':') + 1)), entry: e }));
}

// Flags the entry synced, unless a better score replaced it while the upload was in flight.
export function markSynced(store, board, sent) {
  const all = read(store), e = all[board];
  if (!e || e.score !== sent.score || e.time !== sent.time) return;
  e.synced = true;
  write(store, all);
}

// 1 point off per 10 seconds; only applied to the submitted score, never to level completion.
export const timePenalty = (time) => Math.floor(time / 10);
export const finalScore = (points, time) => Math.max(0, points - timePenalty(time));

export function formatTime(time) {
  const t = Math.floor(time);
  if (t < 60) return `${t}s`;
  if (t < 3600) return `${Math.floor(t / 60)}m ${String(t % 60).padStart(2, '0')}s`;
  const h = Math.floor(t / 3600);
  if (h >= 100) return '100+ h';
  return `${h}h ${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}m`;
}
