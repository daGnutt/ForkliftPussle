// Online high score server (https://gameapi.gnutt.se). Every call fails soft: offline keeps the local score.
import { unsynced, markSynced, mergeRemote } from './highscores.js';
import { mergeDailyStreak } from './daily.js';
import { isTesting } from './testing.js';

const API = 'https://gameapi.gnutt.se/api/games';
const GAME = 'forklift';
const MAX_PER_SYNC = 25; // server allows 30 writes/min per IP

// Returns [{name, points, time, level, meta, created}] or null when offline.
async function fetchScores(board, limit = 10) {
  try {
    const res = await fetch(`${API}/${GAME}/boards/${encodeURIComponent(board)}?limit=${limit}`);
    const json = await res.json();
    return json.status === 'success' ? json.data : null;
  } catch { return null; }
}

// Returns the rank (1 = best) or null on failure. Never throws.
// `party` ({ players, partyCode, hostToken }) marks a co-op score from a verified party.
async function submitScore(board, { name, points, time, level, party }) {
  if (isTesting()) return null; // only the official host posts scores
  try {
    // Plain-text body: no CORS preflight.
    const res = await fetch(`${API}/${GAME}/boards/${encodeURIComponent(board)}/scores`, {
      method: 'POST',
      body: JSON.stringify({ name, points, time, level, ...party }),
    });
    const json = await res.json();
    return res.ok ? json.rank : null;
  } catch { return null; }
}

// Co-op score of a party; the board id carries the player count so solo and co-op rankings stay apart.
export const partyBoard = (seed, level, players) => `${seed || 0}:${level}:p${players}`;
export const submitPartyScore = (board, entry) => submitScore(board, entry);
export function observerPartyScore(seed, level, players, points, time, partyCode, hostToken) {
  if (!players.length) return null;
  return {
    board: partyBoard(seed, level, players.length),
    entry: { name: players[0], points, time, level, party: { players: [...players], partyCode, hostToken } },
  };
}

// Uploads the local bests not yet on the global list and flags the accepted ones as synced.
export async function syncScores(store, submit = submitScore) {
  let sent = 0;
  for (const { board, level, entry } of unsynced(store).slice(0, MAX_PER_SYNC)) {
    const rank = await submit(board, { name: entry.name, points: entry.score, time: entry.time, ...(level >= 0 && { level }) });
    if (rank == null) continue;
    markSynced(store, board, entry);
    sent++;
  }
  return sent;
}

// One page of a player's scores across all boards ({data, total}), or null when offline.
async function fetchPlayerPage(name, offset, limit) {
  try {
    const res = await fetch(`${API}/${GAME}/players/${encodeURIComponent(name)}/scores?limit=${limit}&offset=${offset}`);
    const json = await res.json();
    return json.status === 'success' ? json : null;
  } catch { return null; }
}

const PAGE = 100, MAX_PAGES = 20;
const cleanName = (name) => name.replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 20);
const asciiLower = (s) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

// Downloads a player's global scores and reconciles daily streaks. Returns null when offline.
export async function pullScores(store, name, fetchPage = fetchPlayerPage) {
  let fetched = 0, added = 0, incomplete = false;
  const dates = [], player = asciiLower(cleanName(name));
  for (let page = 0, offset = 0; page < MAX_PAGES; page++, offset += PAGE) {
    const res = await fetchPage(name, offset, PAGE);
    if (!res || !Array.isArray(res.data) || !Number.isInteger(res.total)) return null;
    for (const e of res.data) {
      fetched++;
      if (mergeRemote(store, e.board, { score: e.points, time: e.time ?? 0, name: e.name })) added++;
      const match = typeof e.board === 'string' && e.board.match(/^(\d{4})(\d{2})(\d{2}):-1$/);
      if (match && typeof e.name === 'string' && asciiLower(cleanName(e.name)) === player) {
        dates.push(`${match[1]}-${match[2]}-${match[3]}`);
      }
    }
    if (res.data.length < PAGE && offset + res.data.length < res.total) incomplete = true;
    if (!res.data.length || offset + PAGE >= res.total) break;
    if (page === MAX_PAGES - 1) incomplete = true;
  }
  let streakError = false;
  try { mergeDailyStreak(store, dates); } catch { streakError = true; }
  return { fetched, added, ...(incomplete && { incomplete: true }), ...(streakError && { streakError: true }) };
}

// Resolves to the top 10 entries, or null when offline.
export const fetchTopList = (board) => fetchScores(board, 10);

// The board endpoint is capped at 100 and has no offset; the player endpoint can confirm scores beyond it.
export async function fetchDailyPositions(name, boards, fetchPage = fetchPlayerPage, fetchBoard = fetchScores) {
  const clean = cleanName(name);
  if (!clean) return [];
  const lists = await Promise.all(boards.map((board) => fetchBoard(board, 100)));
  const results = lists.map((list) => {
    if (!Array.isArray(list)) return { status: 'offline' };
    const index = list.findIndex((entry) => asciiLower(entry.name) === asciiLower(clean));
    return index < 0 ? { status: 'searching' } : { status: 'ranked', rank: index + 1, points: list[index].points, time: list[index].time };
  });
  if (!results.some((r) => r.status === 'searching')) return results;
  for (let page = 0, offset = 0; page < MAX_PAGES; page++, offset += PAGE) {
    const response = await fetchPage(clean, offset, PAGE);
    if (!response || !Array.isArray(response.data) || !Number.isInteger(response.total)) {
      return results.map((r) => r.status === 'searching' ? { status: 'offline' } : r);
    }
    for (const entry of response.data) {
      boards.forEach((board, i) => {
        if (entry.board === board && asciiLower(entry.name) === asciiLower(clean) && results[i].status === 'searching') results[i] = { status: 'outside' };
      });
    }
    if (!results.some((r) => r.status === 'searching')) return results;
    if (!response.data.length && offset < response.total) {
      return results.map((r) => r.status === 'searching' ? { status: 'incomplete' } : r);
    }
    if (offset + response.data.length >= response.total) {
      return results.map((r) => r.status === 'searching' ? { status: 'none' } : r);
    }
  }
  return results.map((r) => r.status === 'searching' ? { status: 'incomplete' } : r);
}
