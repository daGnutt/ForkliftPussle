// Crash reports to the game API (https://gameapi.gnutt.se): fire-and-forget, never throws, consent stored in localStorage.
import { encodeState, photoSceneSlots } from './savestate.js';
import { normalizeShift, normalizeHitches } from './shiftreport.js';
import './version.js';

const API = 'https://gameapi.gnutt.se/api/games';
const GAME = 'forklift';
export const CONSENT_KEY = 'forklift-crash-reports';
// Shared with sw.js CACHE via js/version.js; reports carry it as `version`.
export const VERSION = globalThis.PALLET_POLKA_VERSION;
export const MAX_STATE = 512 * 1024, MAX_DETAIL = 4 * 1024; // stay under proxy body limits
const PER_MINUTE = 10; // server limit per IP

// 'yes' (✓), 'ask' (?, default) or 'no' (✗). The stored 'yes' is versioned:
// consent scope grew (end-of-level statistics joined explosion/stutter
// reports), so a pre-statistics 'yes' reads back as 'ask' once and the
// player re-approves with the updated text. 'no' needs no re-asking.
export function getConsent(storage) {
  const v = storage?.getItem(CONSENT_KEY);
  return v === 'yes2' ? 'yes' : v === 'no' ? 'no' : 'ask';
}
export function setConsent(storage, v) {
  storage?.setItem(CONSENT_KEY, v === 'yes' ? 'yes2' : v === 'no' ? 'no' : 'ask');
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
    version: VERSION,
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
    version: VERSION,
    ...(Number.isInteger(level) && { level }),
    ...(Number.isInteger(seed) && { seed }),
    ...(mode && { mode: String(mode).slice(0, 32) }),
    ...(state && { state }),
    detail: { ms: round(info.ms), clock: round(info.clock), botsOut: info.botsOut, botMs: info.botMs, planKeys: info.planKeys, counts: info.counts, ...(snapshot && !state && { stateDropped: true }) },
  };
}

export async function buildUserReport({ category, message, level, seed, mode, snapshot }) {
  const report = {
    category: category === 'slowdown' ? 'slowdown' : 'feedback',
    message: String(message).trim().slice(0, MAX_DETAIL),
    version: VERSION,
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

// --- End-of-level shift statistics ---------------------------------------
// One summary per completed level, sent only under 'yes' consent (ask is a
// silent no: no prompt, no toast). The statistics object rides in `state`
// so the server's (game, category, state) dedupe is content-based -- an
// identical replay within the hour bumps the count instead of duplicating.
// No warehouse snapshot: counters only, ~1-2 KB.
const compactValue = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? round(v) : undefined;
  if (Array.isArray(v)) {
    const out = v.map(compactValue);
    return out.some((x) => x) ? out.map((x) => x ?? 0) : undefined;
  }
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      const c = compactValue(x);
      if (c !== undefined && c !== 0 && c !== false && c !== null) out[k] = c;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return v || undefined;
};

// g.shift made report-sized: the unbounded barrelRepairCounts id map becomes
// a count of barrels repaired at least twice, floats round to 3 decimals,
// zeros drop out. Per-truck arrays aggregate to sums in a party (the host
// reports the shift, not a driver); solo they stay per truck. Camera time
// is client-local and only rides along solo.
export function compactShiftStats(shift, derived = {}) {
  const s = normalizeShift(shift), party = !!derived.party;
  const { barrelRepairCounts, ...rest } = s;
  const out = { ...rest,
    barrelsRepairedTwice: Object.values(barrelRepairCounts).filter((n) => n >= 2).length };
  if (party) {
    for (const [k, v] of Object.entries(out)) {
      if (Array.isArray(v)) out[k] = v.reduce((n, x) => n + (Number.isFinite(x) ? x : 0), 0);
    }
  }
  const derivedOut = { ...derived };
  if (party) delete derivedOut.camera;
  delete derivedOut.localTruck;
  delete derivedOut.party;
  return compactValue({ shift: out, derived: derivedOut }) || {};
}

const fmtDuration = (secs) => {
  const t = Math.max(0, Math.round(secs || 0));
  return `${Math.floor(t / 60)}m${String(t % 60).padStart(2, '0')}s`;
};

export function buildShiftStats(info, { level, seed, mode } = {}) {
  const score = Math.round(info.score || 0), timeSecs = round(info.timeSecs || 0);
  // Partial totals (resumed from a pre-persistence save, imported state, or
  // no totals at all) are flagged in the payload and the headline, so a
  // long level with few counted ticks is not read as hitch-free. Complete
  // totals keep the exact pre-existing payload shape.
  const counted = normalizeHitches(info.hitches, true);
  const hitches = {
    over25: counted.over25, over50: counted.over50,
    over100: counted.over100, worst: Math.round(counted.worst),
    ticks: counted.ticks, ...(counted.partial && { partial: true }),
  };
  const lines = (info.lines || []).slice(0, 3).map((l) => String(l.text ?? l).slice(0, 200));
  const templateIds = (info.lines || []).slice(0, 3).map((l) => String(l.templateId ?? '').slice(0, 64)).filter(Boolean);
  const stats = compactShiftStats(info.shift, info.derived);
  const state = { ...stats, score, timeSecs, hitches,
    ...(templateIds.length && { templateIds }) };
  let detail = { score, timeSecs, hitches,
    ...(lines.length && { lines }), ...(templateIds.length && { templateIds }) };
  if (bytes(detail) > MAX_DETAIL) detail = { score, timeSecs, hitches, truncated: true };
  const label = info.derived?.endless ? 'Endless complete'
    : info.derived?.daily ? 'Daily complete' : `Level ${level} complete`;
  return {
    category: 'shift_stats',
    message: `${label}: ${score} pts, ${fmtDuration(timeSecs)}, ${hitches.over25} hitches over 25 ms${counted.partial ? ' (partial)' : ''}`.slice(0, 300),
    version: VERSION,
    ...(Number.isInteger(level) && { level }),
    ...(Number.isInteger(seed) && { seed }),
    ...(mode && { mode: String(mode).slice(0, 32) }),
    state,
    detail,
  };
}

const sent = [];
function reserveReport(now) {
  while (sent.length && now - sent[0] > 60_000) sent.shift();
  if (sent.length >= PER_MINUTE) return false;
  sent.push(now);
  return true;
}

// Fire-and-forget POST; returns false when skipped by the client-side rate limit.
export function reportCrash(report, { fetchFn = globalThis.fetch, now = Date.now(), onFailure = null } = {}) {
  if (!reserveReport(now)) return false;
  try {
    // Plain-text body: no CORS preflight. Browsers reject keepalive bodies over 64 KiB, so only small ones get it.
    const body = JSON.stringify(report);
    const pending = fetchFn(`${API}/${GAME}/crashes`, { method: 'POST', body, keepalive: body.length < 60_000 });
    pending?.then?.((res) => { if (res && res.ok === false) onFailure?.(); }, () => onFailure?.());
  } catch { onFailure?.(); /* offline or blocked */ }
  return true;
}

// Statistics are one-per-level and small, but they share the 10/min budget
// with slowdown reports -- and a hitchy level is exactly the one whose
// summary matters. Queue behind the rate limit instead of dropping: retry
// when the oldest reserved slot leaves the window, a few attempts at most.
const statsQueue = [];
let statsTimer = null;
function queueShiftStats(item, wait) {
  if (item.attempts <= 0 || statsQueue.length >= 3) return false;
  statsQueue.push(item);
  if (!statsTimer) {
    statsTimer = item.setTimeoutFn(() => {
      statsTimer = null;
      for (const queued of statsQueue.splice(0)) reportShiftStats(queued.report, queued);
    }, wait);
    statsTimer?.unref?.();
  }
  return 'queued';
}
// Returns true when sent, 'queued' when a retry is scheduled (rate limit or
// a failed fetch -- a summary silently lost to one network hiccup is exactly
// the failure this guards), false when dropped for good.
export function reportShiftStats(report, { fetchFn = globalThis.fetch, now = Date.now(),
  setTimeoutFn = globalThis.setTimeout, attempts = 3 } = {}) {
  const retry = () => queueShiftStats(
    { report, fetchFn, setTimeoutFn, attempts: attempts - 1 }, 5_000);
  if (reportCrash(report, { fetchFn, now, onFailure: retry })) return true;
  return queueShiftStats({ report, fetchFn, setTimeoutFn, attempts: attempts - 1 },
    Math.max(0, (sent[0] ?? now) + 60_001 - now));
}

// A manual report is the one report the player typed by hand: a single
// network hiccup (fetch rejects -- "Failed to fetch" -- or the proxy drops
// the big state body) must not lose it. Retry once with the state, then
// once without it: the message is the valuable part. One rate-limit slot
// covers the attempts, so the fallback cannot be starved by its own
// retries. A duplicate is possible if the server stored a report whose
// response was lost; that beats losing the message.
export async function submitUserReport(report, { fetchFn = globalThis.fetch, now = Date.now(),
  setTimeoutFn = globalThis.setTimeout, retryDelayMs = 1_500 } = {}) {
  if (!reserveReport(now)) return false;
  const attempt = async (r) => {
    try {
      const body = JSON.stringify(r);
      const response = await fetchFn(`${API}/${GAME}/crashes`, {
        method: 'POST',
        body,
        keepalive: body.length < 60_000,
      });
      return !!response?.ok;
    } catch { return false; }
  };
  if (await attempt(report)) return true;
  await new Promise((resolve) => setTimeoutFn(resolve, retryDelayMs));
  if (await attempt(report)) return true;
  if (!report.state) return false;
  const { state, ...rest } = report;
  return attempt({
    ...rest,
    message: `${rest.message} (game state could not be attached)`.slice(0, MAX_DETAIL),
    detail: { ...(rest.detail || {}), stateDropped: true },
  });
}
