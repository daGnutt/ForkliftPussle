// Crash reports to the game API (https://gameapi.gnutt.se): fire-and-forget, never throws, consent stored in localStorage.
import { encodeState } from './savestate.js';

const API = 'https://gameapi.gnutt.se/api/games';
const GAME = 'forklift';
export const CONSENT_KEY = 'forklift-crash-reports';
export const MAX_STATE = 512 * 1024, MAX_DETAIL = 4 * 1024; // stay under proxy body limits
const PER_MINUTE = 10; // server limit per IP

// 'yes' (✓), 'ask' (?, default) or 'no' (✗).
export function getConsent(storage) {
  const v = storage?.getItem(CONSENT_KEY);
  return v === 'yes' || v === 'no' ? v : 'ask';
}
export function setConsent(storage, v) {
  storage?.setItem(CONSENT_KEY, v === 'yes' || v === 'no' ? v : 'ask');
}

// Popup answer → whether to send the pending reports and the setting afterwards.
export function resolveAnswer(answer, current = 'ask') {
  switch (answer) {
    case 'yes': return { send: true, consent: 'yes' };
    case 'no': return { send: false, consent: 'no' };
    case 'yesOnce': return { send: true, consent: current };
    default: return { send: false, consent: current };
  }
}

const bytes = (v) => new TextEncoder().encode(JSON.stringify(v)).length;

// Photo scenes are render snapshots for the photo cards, not simulation
// state, and duplicated across photos/recall/areaPhotos they dwarf everything
// else in a long level. They are also the evidence when a weird photo is
// being reported, so they go one at a time, oldest first: the newest photo
// (usually the one being reported) keeps its scene longest. A recall copy of
// a photo goes before the photos copy of the same age, and the latest
// picture (state.photo) goes last of all.
function photoSceneSlots(st) {
  const insp = st.inspections || {}, slots = [];
  let order = 0;
  const add = (photo, rank) => {
    if (photo && typeof photo === 'object' && 'scene' in photo)
      slots.push({ photo, rank, order: order++, t: Number.isFinite(photo.t) ? photo.t : -Infinity,
        n: Number.isFinite(photo.n) ? photo.n : 0 });
  };
  for (const entry of Object.values(insp.recall || {})) add(entry?.photo, 0);
  for (const photo of Object.values(insp.photos || {})) add(photo, 1);
  for (const photo of Object.values(insp.areaPhotos || {})) add(photo, 1);
  add(st.photo, 2);
  return slots.sort((a, b) => a.t - b.t || a.n - b.n || a.rank - b.rank || a.order - b.order);
}

// Preserve oversized snapshots with gzip before falling back to trimming; null when still too big.
export async function fitState(snapshot) {
  if (!snapshot) return null;
  const gzipped = async (v) => {
    try {
      const compressed = { encoding: 'gzip', data: await encodeState(v, 'gzip') };
      return bytes(compressed) <= MAX_STATE ? compressed : null;
    } catch { return null; } // compression unavailable: trimming fallback below
  };
  const full = await gzipped(snapshot);
  if (full) return full;
  if (bytes(snapshot) <= MAX_STATE) return snapshot;
  const s = JSON.parse(JSON.stringify(snapshot)), st = s.state || {};
  for (const slot of photoSceneSlots(st)) {
    delete slot.photo.scene;
    const fitted = await gzipped(s);
    if (fitted) return fitted;
    if (bytes(s) <= MAX_STATE) return s;
  }
  delete st.skidMarks;
  if (bytes(s) <= MAX_STATE) return s;
  for (const k of ['bot', 'inspector', 'coneBot', 'tapeBot', 'fixBot', 'sorterBot']) if (st[k]) st[k].path = [];
  for (const bot of st.extraCleaners || []) bot.path = [];
  if (bytes(s) <= MAX_STATE) return s;
  return gzipped(s);
}

const round = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : v);

// Report body for a bot that exploded on its own; `snapshot` is the serialized game from just before.
export async function buildBotCrash(info, { level, seed, mode, snapshot }) {
  const state = await fitState(snapshot);
  let detail = {
    bot: info.bot, reason: info.reason, routeFailures: info.routeFailures, stuckFailures: info.stuckFailures,
    clock: round(info.clock), x: round(info.x), y: round(info.y), a: round(info.a), botState: info.state,
    planKey: info.planKey, task: info.task, goal: info.goal && { x: round(info.goal.x), y: round(info.goal.y) },
    ...(snapshot && !state && { stateDropped: true }),
  };
  if (bytes(detail) > MAX_DETAIL) detail = { bot: info.bot, reason: info.reason, truncated: true };
  return {
    category: info.reason === 'stuck' ? 'bot_stuck' : 'bot_navigation',
    message: `${info.bot} ${info.reason === 'stuck' ? 'stuck' : 'route failed'} ${Math.max(info.routeFailures || 0, info.stuckFailures || 0)}x, exploded`.slice(0, 300),
    ...(Number.isInteger(level) && { level }),
    ...(Number.isInteger(seed) && { seed }),
    ...(mode && { mode: String(mode).slice(0, 32) }),
    ...(state && { state }),
    detail,
  };
}

export async function buildSlowTick(info, { level, seed, mode, snapshot }) {
  const state = await fitState(snapshot);
  return {
    category: 'slowdown',
    message: `Sim tick took ${Math.round(info.ms)} ms`.slice(0, 300),
    ...(Number.isInteger(level) && { level }),
    ...(Number.isInteger(seed) && { seed }),
    ...(mode && { mode: String(mode).slice(0, 32) }),
    ...(state && { state }),
    detail: { ms: round(info.ms), clock: round(info.clock), botsOut: info.botsOut, botLevel: info.botLevel, botMs: info.botMs, planKeys: info.planKeys, counts: info.counts, ...(snapshot && !state && { stateDropped: true }) },
  };
}

export async function buildUserReport({ category, message, level, seed, mode, snapshot }) {
  const report = {
    category: category === 'slowdown' ? 'slowdown' : 'feedback',
    message: String(message).trim().slice(0, MAX_DETAIL),
  };
  if (snapshot) {
    const state = await fitState(snapshot);
    Object.assign(report, {
      ...(Number.isInteger(level) && { level }),
      ...(Number.isInteger(seed) && { seed }),
      ...(mode && { mode: String(mode).slice(0, 32) }),
      // The message is the valuable part: never lose it over an oversized state.
      ...(state ? { state } : { detail: { stateDropped: true } }),
    });
    if (!state) report.message = `${report.message} (game state too large to attach)`.slice(0, MAX_DETAIL);
  }
  return report;
}

const sent = [];
function reserveReport(now) {
  while (sent.length && now - sent[0] > 60_000) sent.shift();
  if (sent.length >= PER_MINUTE) return false;
  sent.push(now);
  return true;
}

// Fire-and-forget POST; returns false when skipped by the client-side rate limit.
export function reportCrash(report, { fetchFn = globalThis.fetch, now = Date.now() } = {}) {
  if (!reserveReport(now)) return false;
  try {
    // Plain-text body: no CORS preflight. Browsers reject keepalive bodies over 64 KiB, so only small ones get it.
    const body = JSON.stringify(report);
    fetchFn(`${API}/${GAME}/crashes`, { method: 'POST', body, keepalive: body.length < 60_000 })?.catch?.(() => {});
  } catch { /* offline or blocked: drop it */ }
  return true;
}

export async function submitUserReport(report, { fetchFn = globalThis.fetch, now = Date.now() } = {}) {
  if (!reserveReport(now)) return false;
  const body = JSON.stringify(report);
  const response = await fetchFn(`${API}/${GAME}/crashes`, {
    method: 'POST',
    body,
    keepalive: body.length < 60_000,
  });
  return !!response?.ok;
}
