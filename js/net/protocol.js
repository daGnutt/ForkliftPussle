// Wire format and state sync of a party. The host runs the simulation and sends snapshots; guests send their inputs.
//
//   guest -> host (reliable): { t: 'hello', name, playerId? } | { t: 'in', up, down, left, right, horn, fu, fd (held fork keys, hard mode), cameraLook? } | { t: 'fork', dir: 'up' | 'down' } (easy mode) | { t: 'gping', n } | { t: 'ready', id }
//   host -> guest (reliable): { t: 'welcome', slot, started, ...level } | { t: 'level', ...level } | { t: 'bye' } | { t: 'round', id, remaining, eligible, ready }
//     where level = { level, seed, hard, seedText, endless, snap } (snap is a full snapshot)
//   host -> guest (fast):     { t: 'snap', ...snapshot }
import { makeTruck } from '../game.js';
import { endlessSnapshot, restoreEndless } from '../endless.js';
import { setStation } from '../repair.js';
import { BOT_KEYS } from '../bot/common.js';
import { normalizeShift } from '../shiftreport.js';
import { quatSlerp } from '../falling.js';

const TRUCK_FIELDS = ['id', 'color', 'name', 'gone', 'fl', 'carried', 'carriedRel', 'carriedRots', 'carriedPen', 'carriedOffs', 'carriedRest', 'bonks', 'bonkPower', 'bonkAt', 'scrape', 'leanSkid', 'contact', 'slip', 'H', 'hy', 'hf', 'dropH', 'ef', 'hitAt', 'horn', 'lifting', 'liftedBy', 'liftRel', 'perchZ', 'rideLv', 'rideOff', 'cameraLook'];
export const SNAPSHOT_HZ = 30;
const STACK_RESEND = 5; // snapshots are unreliable, so changed stacks are repeated this many times
const STACK_REFRESH = 2; // seconds between full stack refreshes while nothing changes

// Compact JSON: numbers are rounded to 1/10000.
export const encode = (msg) => JSON.stringify(msg, (k, v) => (typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v));
export const photoId = (photo) => JSON.stringify([photo.n, Math.round(photo.t * 1e4), photo.sig]);
export function normalizeCameraLook(look) {
  if (look?.chase === true) {
    const normalize = (v) => {
      if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) return null;
      const length = Math.hypot(...v);
      return Number.isFinite(length) && length > 1e-6 ? v.map((n) => n / length) : null;
    };
    const forward = normalize(look.forward), right = normalize(look.right);
    if (!forward || !right) return null;
    const dot = forward.reduce((sum, n, i) => sum + n * right[i], 0);
    const orthogonal = normalize(right.map((n, i) => n - dot * forward[i]));
    return orthogonal ? { chase: true, forward, right: orthogonal } : null;
  }
  if (!look || !Number.isFinite(look.yaw) || !Number.isFinite(look.pitch)) return null;
  const yaw = ((look.yaw + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  return { yaw, pitch: Math.max(-0.7, Math.min(0.7, look.pitch)), autoHead: look.autoHead !== false };
}

// Plain-data snapshot of the whole game state a guest needs; `stacks` is left out when `withStacks` is false.
export function snapshot(g, withStacks = true, withPhotoScenes = true) {
  const r = g.root;
  const withoutScenes = (photos = {}) => Object.fromEntries(Object.entries(photos).map(([key, { scene, ...photo }]) => [key, photo]));
  const inspections = r.inspections && !withPhotoScenes
    ? {
      ...r.inspections, photos: withoutScenes(r.inspections.photos), areaPhotos: withoutScenes(r.inspections.areaPhotos),
      truckPhotos: (r.inspections.truckPhotos || []).map(({ scene, ...photo }) => photo),
      recall: Object.fromEntries(Object.entries(r.inspections.recall || {}).map(([key, entry]) => {
        const { scene, ...photo } = entry.photo;
        return [key, { ...entry, photo }];
      })),
    }
    : r.inspections;
  const s = {
    trucks: r.trucks.map((t) => Object.fromEntries(TRUCK_FIELDS.map((k) => [k, t[k]]))),
    ghostPairs: r.ghostPairs,
    hits: r.hits.map(({ owner, ...h }) => h),
    oil: r.oil,
    skidMarks: r.skidMarks,
    cones: r.cones,
    tapes: r.tapes,
    tapeBreaks: r.tapeBreaks || [],
    fires: r.fires || [],
    cargoLandings: r.cargoLandings || [], cargoLandingSeq: r.cargoLandingSeq || 0, palletBodies: r.palletBodies || [],
    flareEvents: r.flareEvents || [],
    fireworkEvents: r.fireworkEvents || [],
    tapeFireworks: r.tapeFireworks || null,
    doorFireworks: r.doorFireworks || null, fireworkSeq: r.fireworkSeq || 0,
    photoRunId: r.photoRunId || null, photoRunStartedAt: r.photoRunStartedAt || null,
    photoRunStartedAtKnown: r.photoRunStartedAtKnown ?? null,
    repair: r.repair,
    hatch: r.hatch,
    bot: r.bot,
    extraCleaners: r.extraCleaners || [],
    botSerialNext: r.botSerialNext,
    inspections,
    shift: r.shift,
    inspector: r.inspector,
    coneBot: r.coneBot,
    tapeBot: r.tapeBot,
    fixBot: r.fixBot,
    sorterBot: r.sorterBot,
    sorterPads: r.sorterPads,
    botArrivalTile: r.botArrivalTile,
    hitCount: r.hitCount,
    status: r.status, time: r.time, scoreTime: r.scoreTime, scoreOil: r.scoreOil, started: r.started, clock: r.clock,
  };
  if (withStacks) s.stacks = r.stacks;
  if (r.endless) s.endless = endlessSnapshot(r); // the trucks' positions and gates; the cargo is indices into `stacks`
  return s;
}

// Decides when the host sends the stacks: when they changed (a few times, since packets can be lost) and every STACK_REFRESH seconds.
export function createSnapshotter() {
  let last = '', left = 0, lastAt = -Infinity;
  return {
    reset() { last = ''; left = 0; lastAt = -Infinity; },
    next(g, now) {
      const cur = encode(g.root.stacks);
      if (cur !== last) { last = cur; left = STACK_RESEND; }
      const withStacks = left > 0 || now - lastAt >= STACK_REFRESH;
      if (left > 0) left--;
      if (withStacks) lastAt = now;
      return { t: 'snap', ...snapshot(g, withStacks, false) };
    },
  };
}

// Copies a snapshot into a (guest) game. The level layout is the same; only dynamic state is replaced.
export function applySnapshot(g, s) {
  s.trucks.forEach((d, i) => {
    const t = g.trucks[i] || (g.trucks[i] = makeTruck(g.start, i));
    Object.assign(t, d);
    t.fl = { ...d.fl };
    t.cameraLook = normalizeCameraLook(d.cameraLook);
  });
  g.trucks.length = s.trucks.length;
  if (s.stacks) g.stacks = s.stacks;
  if (s.oil) g.oil = s.oil;
  if (s.skidMarks) g.skidMarks = s.skidMarks;
  if (s.cones) g.cones = s.cones;
  if (s.tapes) g.tapes = s.tapes;
  g.tapeBreaks = s.tapeBreaks || [];
  g.fires = s.fires || [];
  g.cargoLandings = s.cargoLandings || []; g.cargoLandingSeq = s.cargoLandingSeq || 0; g.palletBodies = s.palletBodies || [];
  g.flareEvents = s.flareEvents || [];
  g.fireworkEvents = s.fireworkEvents || [];
  g.tapeFireworks = s.tapeFireworks || null;
  g.doorFireworks = s.doorFireworks || null;
  g.fireworkSeq = s.fireworkSeq || 0;
  if (s.photoRunId) g.photoRunId = s.photoRunId;
  if (s.photoRunStartedAt) g.photoRunStartedAt = s.photoRunStartedAt;
  if (s.photoRunStartedAtKnown !== undefined && s.photoRunStartedAtKnown !== null)
    g.photoRunStartedAtKnown = !!s.photoRunStartedAtKnown;
  if (s.repair !== undefined) setStation(g, s.repair);
  if (s.hatch !== undefined) g.hatch = s.hatch;
  if (s.bot !== undefined) g.bot = s.bot;
  if (s.extraCleaners !== undefined) g.extraCleaners = s.extraCleaners;
  if (s.botSerialNext !== undefined) g.botSerialNext = s.botSerialNext;
  if (s.inspector !== undefined) g.inspector = s.inspector;
  if (s.inspections !== undefined) g.inspections = s.inspections;
  if (s.shift !== undefined) g.shift = normalizeShift(s.shift);
  if (s.coneBot !== undefined) g.coneBot = s.coneBot;
  if (s.tapeBot !== undefined) g.tapeBot = s.tapeBot;
  if (s.fixBot !== undefined) g.fixBot = s.fixBot;
  if (s.sorterBot !== undefined) g.sorterBot = s.sorterBot;
  if (s.sorterPads !== undefined) g.sorterPads = s.sorterPads;
  if (s.botArrivalTile !== undefined) g.botArrivalTile = s.botArrivalTile;
  if (s.endless && g.endless && g.endlessSrc !== s.endless) { restoreEndless(g, s.endless); g.endlessSrc = s.endless; }
  Object.assign(g, { ghostPairs: s.ghostPairs, hits: s.hits, hitCount: s.hitCount, status: s.status, time: s.time, scoreTime: s.scoreTime, scoreOil: s.scoreOil, started: s.started, clock: s.clock });
}

const lerp = (a, b, k) => a + (b - a) * k;
const lerpAngle = (a, b, k) => a + (((b - a + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI) * k;

function interpolateBot(a, b, k) {
  if (!a || !b || !(a.show > 0) || !(b.show > 0) || (a.generation || 0) !== (b.generation || 0)) return a;
  const out = { ...a, x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), a: lerpAngle(a.a, b.a, k) };
  if (a.carry && b.carry) {
    out.carryZ = lerp(a.carryZ || 0, b.carryZ || 0, k);
    out.carry = { ...a.carry, x: lerp(a.carry.x, b.carry.x, k), y: lerp(a.carry.y, b.carry.y, k),
      a: lerpAngle(a.carry.a || 0, b.carry.a || 0, k),
      ...(a.carry.pose && b.carry.pose && { pose: { ...a.carry.pose,
        q: quatSlerp(a.carry.pose.q, b.carry.pose.q, k), z: lerp(a.carry.pose.z, b.carry.pose.z, k) } }) };
  }
  return out;
}

// Guests render slightly in the past, blending between the two snapshots around that time.
export function createInterpolator(delay = 0.1) {
  const scenes = new Map();
  let buf = [], stacks = null;
  return {
    reset(initialStacks = null) { buf = []; stacks = initialStacks; scenes.clear(); }, // the welcome/level snapshot's stacks stand in until the next full refresh
    setPhotoScene(key, id, scene) { scenes.set(`${key}:${id}`, scene); },
    get ready() { return buf.length > 0; },
    push(snap, now) {
      if (snap.stacks) stacks = snap.stacks; else snap.stacks = stacks;
      buf.push({ t: now, snap });
      if (buf.length > 40) buf.shift();
    },
    // Writes the state for time `now` into `g`; false until something has arrived.
    apply(g, now) {
      if (!buf.length) return false;
      const rt = now - delay;
      let i = buf.length - 1;
      while (i > 0 && buf[i].t > rt) i--;
      const a = buf[i], b = buf[i + 1];
      applySnapshot(g, a.snap);
      for (const [kind, photos] of [['', g.inspections?.photos], ['area:', g.inspections?.areaPhotos],
        ['truck:', Object.fromEntries((g.inspections?.truckPhotos || []).map((photo) => [`${photo.n}:${photo.t}`, photo]))],
        ['recall:', Object.fromEntries(Object.entries(g.inspections?.recall || {}).map(([key, entry]) => [key, entry.photo]))]]) {
        for (const [key, photo] of Object.entries(photos || {})) {
          const scene = scenes.get(`${kind}${key}:${photoId(photo)}`);
          if (scene) photo.scene = scene;
        }
      }
      if (b && rt > a.t) {
        const k = Math.min(1, (rt - a.t) / Math.max(1e-3, b.t - a.t));
        g.trucks.forEach((t, j) => {
          const u = b.snap.trucks[j];
          if (!u || u.gone || t.gone) return;
          const f = t.fl, v = u.fl;
          f.x = lerp(f.x, v.x, k); f.y = lerp(f.y, v.y, k); f.a = lerpAngle(f.a, v.a, k);
          f.speed = lerp(f.speed, v.speed, k); f.steer = lerp(f.steer, v.steer, k); f.roll = v.roll ?? f.roll;
          t.hf = lerp(t.hf, u.hf, k); t.ef = lerp(t.ef, u.ef, k);
        });
        for (const key of BOT_KEYS) if (a.snap[key]) g[key] = interpolateBot(a.snap[key], b.snap[key], k);
        if (a.snap.extraCleaners) g.extraCleaners = a.snap.extraCleaners.map((bot, j) => interpolateBot(bot, b.snap.extraCleaners?.[j], k));
        const sa = a.snap.stacks, sb = b.snap.stacks;
        if (sa && sb && sa.length === sb.length) {
          g.stacks = sa.map((s, j) => {
            if (sb[j].layers.length !== s.layers.length) return s;
            const out = { ...s, x: lerp(s.x, sb[j].x, k), y: lerp(s.y, sb[j].y, k),
              a: lerpAngle(s.a || 0, sb[j].a || 0, k),
              rots: (s.rots || []).map((r, i) => lerpAngle(r, sb[j].rots?.[i] ?? r, k)) };
            if (s.body && sb[j].body) out.body = { ...s.body, x: out.x, y: out.y, z: lerp(s.body.z, sb[j].body.z, k),
              q: quatSlerp(s.body.q, sb[j].body.q, k) };
            if (s.pose && sb[j].pose) out.pose = { ...s.pose, q: quatSlerp(s.pose.q, sb[j].pose.q, k), z: lerp(s.pose.z, sb[j].pose.z, k) };
            return out;
          });
        }
      }
      while (buf.length > 2 && buf[1].t <= rt) buf.shift();
      return true;
    },
  };
}
