import { newGame, forkHeight } from './game.js';
import { newEndless, endlessSnapshot, restoreEndless } from './endless.js';
import { MAX_H, MAX_LAYERS } from './forklift.js';
import { FORK_CLEARANCE } from './geom.js';
import { bots, laneAt, makeBot, makeHatch, currentInspection, ensureBotSerials } from './bot.js';
import { HARD_PHYSICS_VERSION } from './hard-physics.js';
import { setStation } from './repair.js';
import { recordBoxFindings } from './inspection-findings.js';
import { normalizeShift, normalizeHitches } from './shiftreport.js';

const SAVE_VERSION = 1;
const LEVEL_LAYOUT_VERSION = 5;
const INSPECTION_VERSION = 4;
const HATCH_VERSION = 2;
export class HardPhysicsVersionError extends Error {
  constructor() { super('Saved normal-mode physics is no longer compatible'); }
}

const clone = (v) => JSON.parse(JSON.stringify(v));
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const arr = (a, n, ok) => Array.isArray(a) && a.length === n && a.every(ok);
const okRot = num;
const okOff = (o) => !!o && num(o.x) && num(o.y);
const okPen = (p) => !!p && num(p.crash) && num(p.sq) &&
  (p.shift === undefined || num(p.shift) && p.shift >= 0 && p.shift <= 50) &&
  (p.tip === undefined || p.tip === 1 || p.tip === 2) &&
  (p.loose === undefined || !!p.loose && num(p.loose.x) && num(p.loose.y) && num(p.loose.a)) &&
  (p.inspected === undefined || typeof p.inspected === 'boolean') &&
  (p.reportedDamage === undefined || typeof p.reportedDamage === 'boolean') &&
  (p.reportedWonky === undefined || typeof p.reportedWonky === 'boolean') &&
  (p.knownCrash === undefined || num(p.knownCrash) && p.knownCrash >= 0 && p.knownCrash <= 50) &&
  (p.knownOil === undefined || num(p.knownOil) && p.knownOil >= 0 && p.knownOil <= 50) &&
  (p.playerTouched === undefined || typeof p.playerTouched === 'boolean') &&
  (p.oilDropped === undefined || Number.isInteger(p.oilDropped) && p.oilDropped >= 0 && p.oilDropped <= 50) &&
  (p.oilFraction === undefined || num(p.oilFraction) && p.oilFraction >= 0 && p.oilFraction < 1) &&
  (p.dentSeed === undefined || num(p.dentSeed));
const OLD_BOT_FIELDS = ['activity', 'scared', 'curiosity', 'observing', 'lastView', 'yieldFor', 'yieldPath', 'calmHome'];
// Saves from before the unified bot state machine: drop the legacy fields and let each bot re-evaluate its jobs fresh.
function migrateBots(g) {
  // Bot activity levels are gone (bots always run at the old Normal):
  // a save carrying the old setting loads with it simply dropped.
  delete g.botLevel;
  delete g.calmBots;
  for (const b of bots(g)) {
    if (!b) continue;
    for (const f of OLD_BOT_FIELDS) delete b[f];
    if (!b.state) b.state = 'loiter';
    const end = Array.isArray(b.path) ? b.path.at(-1) : null;
    if (b.state === 'going-to-work' && b.stuckCount > 0 && b.recoveryUntil != null && b.goal && end && !b.routeLoiter
      && Math.hypot(end.x - b.goal.x, end.y - b.goal.y) > Math.hypot(b.x - b.goal.x, b.y - b.goal.y) + 0.5) {
      b.path = []; b.passing = null; b.repath = 0;
    }
  }
}

function migrateHatch(g, data) {
  if (data.hatchVersion === HATCH_VERSION || !g.hatch) return;
  for (const b of bots(g)) {
    if (!b) continue;
    b.path = [];
    b.repath = 0;
    if (b.show < 1) {
      Object.assign(b, laneAt(g.hatch, b.show));
      b.a = g.hatch.a + (b.leaving ? Math.PI : 0);
    }
  }
}

const DYNAMIC = ['stacks', 'fl', 'carried', 'carriedRel', 'carriedRots', 'carriedPen', 'carriedOffs', 'carriedRest', 'oil', 'skidMarks', 'cones', 'tapes', 'repair', 'bot', 'extraCleaners', 'botSerialNext', 'inspector', 'inspections', 'shift', 'hitches', 'coneBot', 'tapeBot', 'fixBot', 'sorterBot', 'sorterPads', 'botArrivalTile', 'tapeFireworks', 'doorFireworks', 'palletBodies', 'cargoLandingSeq', 'fireworkSeq', 'photo', 'photoRunId', 'photoRunStartedAt', 'photoRunStartedAtKnown', 'bonks', 'H', 'hy', 'hf', 'dropH', 'status', 'time', 'scoreTime', 'scoreSigs', 'scoreOil', 'started', 'clock'];

// Plain-JSON snapshot of a level in progress; the static layout is regenerated from (level, seed, hard).
export function serializeGame(g, seedText = '') {
  const state = {};
  for (const k of DYNAMIC) if (g[k] !== undefined) state[k] = clone(g[k]);
  for (const st of state.stacks || []) delete st.forkLean; // transient lean visual; fk.lean is not saved
  return { version: SAVE_VERSION, layoutVersion: LEVEL_LAYOUT_VERSION, inspectionVersion: INSPECTION_VERSION, hatchVersion: HATCH_VERSION, ...(g.hard && { hardPhysicsVersion: HARD_PHYSICS_VERSION }), level: g.level, seed: g.seed, seedText, hard: g.hard, state };
}

// Move inspection records out of legacy bot state and discard per-box inspection markers.
function restoreInspections(g, data) {
  const legacy = g.inspector || {};
  if (!data.state.inspections) {
    g.inspections = {
      seen: legacy.seen || [],
      sigs: legacy.sigs || {},
      photos: legacy.photos || {},
      areaPhotos: legacy.areaPhotos || {},
      truckPhotos: legacy.truckPhotos || [],
      truckPhotoSerial: legacy.truckPhotoSerial,
      checkedAreas: legacy.checkedAreas || [],
    };
  }
  if (g.inspections) {
    g.inspections.areaPhotos ||= {};
    g.inspections.truckPhotos = Array.isArray(g.inspections.truckPhotos)
      ? g.inspections.truckPhotos.slice(-4) : [];
    if (!Number.isFinite(g.inspections.truckPhotoSerial)) delete g.inspections.truckPhotoSerial;
  }
  // Perfect stack photos are forgotten after showing: prune scenes/recall
  // from saves written before that rule (the verdict stub stays).
  if (g.inspections?.photos) for (const photo of Object.values(g.inspections.photos)) if (photo?.ok) delete photo.scene;
  if (g.inspections?.recall) for (const [key, entry] of Object.entries(g.inspections.recall)) if (entry?.photo?.ok) delete g.inspections.recall[key];
  // Storage saves strip recall scenes (they duplicate the photos copy);
  // reattach by photo number when that copy kept its scene.
  if (g.inspections?.recall) {
    const scenes = new Map();
    for (const photo of [...Object.values(g.inspections.photos || {}), ...Object.values(g.inspections.areaPhotos || {}), g.photo]) {
      if (photo?.scene && Number.isFinite(photo.n)) scenes.set(photo.n, photo.scene);
    }
    for (const entry of Object.values(g.inspections.recall)) {
      if (entry?.photo && !entry.photo.scene && scenes.has(entry.photo.n)) entry.photo.scene = scenes.get(entry.photo.n);
    }
  }
  if (g.inspector) {
    delete g.inspector.seen;
    delete g.inspector.sigs;
    delete g.inspector.photos;
    delete g.inspector.checkedAreas;
  }
  for (const pens of [...g.stacks.map((s) => s.pen || []), g.carriedPen || []]) {
    for (const p of pens) delete p.inspected;
  }
  if (g.hard && ![2, 3, INSPECTION_VERSION].includes(data.inspectionVersion)) {
    g.inspections = { seen: [], sigs: {}, photos: {}, areaPhotos: {}, truckPhotos: [], truckPhotoSerial: (g.level || 0) + (g.seed || 0), checkedAreas: [], recall: {} };
    g.photo = null;
    return;
  }
  if (data.inspectionVersion !== INSPECTION_VERSION) {
    for (const zone of g.zones) for (const stack of g.stacks) {
      const photo = currentInspection(g, zone, stack);
      if (photo?.pens?.length === stack.pen?.length) recordBoxFindings(stack, photo);
    }
  }
}

function checkState(s) {
  const okFl = s.fl && ['x', 'y', 'a', 'speed', 'steer'].every((k) => num(s.fl[k]));
  const opt = (a, n, ok) => a === undefined || arr(a, n, ok); // stacks' rots/offs/pen are rebuilt by ensure() when absent
  const okStack = (st) => !!st && num(st.x) && num(st.y) && Array.isArray(st.layers) && st.layers.length > 0 && st.layers.length <= MAX_LAYERS && st.layers.every(Number.isInteger)
    && opt(st.rots, st.layers.length, okRot) && opt(st.offs, st.layers.length, okOff) && opt(st.pen, st.layers.length, okPen);
  const okStacks = Array.isArray(s.stacks) && s.stacks.every(okStack);
  const okCarried = s.carried === null || (Array.isArray(s.carried) && s.carried.length > 0 && s.carried.length <= MAX_LAYERS && s.carried.every(Number.isInteger)
    && arr(s.carriedRots, s.carried.length, okRot) && arr(s.carriedOffs, s.carried.length, okOff) && arr(s.carriedPen, s.carried.length, okPen));
  const okOil = s.oil === undefined || (Array.isArray(s.oil) && s.oil.every((o) => o && typeof o.id === 'string' && num(o.x) && num(o.y) && num(o.r) && o.r > 0 &&
    (o.drops === undefined || num(o.drops) && o.drops > 0) &&
    (o.barrelId === undefined || typeof o.barrelId === 'string') && (o.seq === undefined || Number.isInteger(o.seq) && o.seq >= 0) &&
    (o.anchorX === undefined || num(o.anchorX)) && (o.anchorY === undefined || num(o.anchorY)) &&
    (o.leaking === undefined || typeof o.leaking === 'boolean')));
  const okSkids = s.skidMarks === undefined || (Array.isArray(s.skidMarks) && s.skidMarks.every((m) =>
    m && typeof m.id === 'string' && num(m.x) && num(m.y) && num(m.a) && num(m.left) && m.left > 0 && m.left <= 1));
  const okCones = s.cones === undefined || (Array.isArray(s.cones) && s.cones.every((c) => c && typeof c.id === 'string' && typeof c.goalId === 'string'
    && num(c.x) && num(c.y) && num(c.a) && typeof c.tipped === 'boolean' && typeof c.squished === 'boolean'));
  const okTapes = s.tapes === undefined || (Array.isArray(s.tapes) && s.tapes.every((t) => t && typeof t.key === 'string' && Number.isInteger(t.color)
    && num(t.x) && num(t.y) && num(t.w) && num(t.h) && typeof t.sig === 'string' && typeof t.broken === 'boolean'
    && (t.posts === undefined || arr(t.posts, 4, (v) => typeof v === 'boolean'))
    && (t.postBorn === undefined || arr(t.postBorn, 4, (v) => v === null || num(v)))
    && (t.edges === undefined || arr(t.edges, 4, (v) => typeof v === 'boolean'))
    && (t.wallSides === undefined || arr(t.wallSides, 4, (v) => v === null || num(v)))
    && (t.postPoints === undefined || arr(t.postPoints, 4, (p) => p === null || p && num(p.x) && num(p.y)))
    && (t.recheckPosts === undefined || arr(t.recheckPosts, 4, (v) => typeof v === 'boolean'))
    && (t.detours === undefined || arr(t.detours, 4, (route, edge) => route === null || route
      && (route.from === edge || route.from === (edge + 1) % 4) && typeof route.endLink === 'boolean' && Array.isArray(route.points)
      && route.points.every((p) => p && num(p.x) && num(p.y) && typeof p.present === 'boolean' && typeof p.link === 'boolean'
        && (p.born === undefined || p.born === null || num(p.born)))))));
  const okBotArrivalTile = s.botArrivalTile === undefined || okOff(s.botArrivalTile);
  const okBotSerialNext = s.botSerialNext === undefined || (!!s.botSerialNext && typeof s.botSerialNext === 'object' && !Array.isArray(s.botSerialNext)
    && Object.values(s.botSerialNext).every((n) => Number.isInteger(n) && n >= 0));
  const okExtraCleaners = s.extraCleaners === undefined || Array.isArray(s.extraCleaners) && s.extraCleaners.every((b) =>
    b && okOff(b) && num(b.a) && num(b.show) && b.show >= 0 && b.show <= 1 && typeof b.enabled === 'boolean' && Array.isArray(b.path));
  const okSorterSlot = (slot) => !!slot && okOff(slot) && Number.isInteger(slot.color) && Number.isInteger(slot.height) && slot.height >= 0
    && (slot.damageBuffer === undefined || typeof slot.damageBuffer === 'boolean')
    && (slot.token === null || typeof slot.token === 'string');
  const phases = ['plan', 'pickup', 'transport-pickup', 'relocate', 'relocate-drop', 'go', 'face', 'lift', 'pivot', 'pivot-anchor', 'lower', 'open-face', 'restack-select', 'align',
    'restack-lift', 'restack-pivot', 'restack-lower', 'pickup-return', 'return-carry', 'return-drop', 'recover-return', 'refill'];
  const okSorterJob = (job) => !!job && typeof job.id === 'string' && typeof job.source === 'string'
    && okOff(job.sourceAt) && okOff(job.origin) && typeof job.expected === 'string' && phases.includes(job.phase)
    && Array.isArray(job.order) && job.order.length > 0 && job.order.length <= 5 && job.order.every(Number.isInteger)
    && Number.isInteger(job.orderIndex) && job.orderIndex >= 0 && job.orderIndex <= job.order.length
    && (job.keepBottom === undefined || Number.isInteger(job.keepBottom) && job.keepBottom >= 0 && job.keepBottom <= 5)
    && (job.kind === undefined || job.kind === 'refill')
    && (job.alignOnly === undefined || typeof job.alignOnly === 'boolean')
    && (job.separateDamage === undefined || typeof job.separateDamage === 'boolean')
    && (job.fleeCarry === undefined || typeof job.fleeCarry === 'boolean')
    && (job.fleeDrop === undefined || typeof job.fleeDrop === 'boolean')
    && (job.fleeSpring === undefined || !!job.fleeSpring
      && ['x', 'y', 'vx', 'vy'].every((k) => num(job.fleeSpring[k]))
      && (job.fleeSpring.a === undefined || num(job.fleeSpring.a)))
    && (job.baseAngle === undefined || num(job.baseAngle))
    && (job.dropProgress === undefined || num(job.dropProgress) && job.dropProgress >= 0 && job.dropProgress <= 1)
    && (job.alignNext === undefined || ['face', 'restack-select', 'complete'].includes(job.alignNext))
    && (job.alignGrip == null || Number.isInteger(job.alignGrip) && job.alignGrip >= 0 && job.alignGrip < 5)
    && (job.alignTargetIndex === undefined || Number.isInteger(job.alignTargetIndex) && job.alignTargetIndex >= 0 && job.alignTargetIndex < 5)
    && (job.phase !== 'align' || Number.isInteger(job.alignIndex) && job.alignIndex >= 0 && job.alignIndex <= 5 && num(job.alignAngle))
    && (job.assembled === null || typeof job.assembled === 'string' && okOff(job.assembledAt) && typeof job.assembledExpected === 'string')
    && Array.isArray(job.slots) && job.slots.length <= 6 && job.slots.every(okSorterSlot)
    && (job.plan === null || !!job.plan && okOff(job.plan.center) && okOff(job.plan.anchor) && Array.isArray(job.plan.slots));
  const sorter = s.sorterBot;
  const okSorter = sorter == null || typeof sorter === 'object'
    && (sorter.carry == null || okStack(sorter.carry))
    && (sorter.armPose == null || ['x', 'y', 'z', 'vx', 'vy', 'vz'].every((k) => num(sorter.armPose[k]))
      && ['grip', 'load', 'wrist'].every((k) => sorter.armPose[k] === undefined || num(sorter.armPose[k])))
    && (sorter.jobs === undefined || Array.isArray(sorter.jobs) && sorter.jobs.every(okSorterJob));
  const okSorterPads = s.sorterPads === undefined || Array.isArray(s.sorterPads)
    && s.sorterPads.length <= 3 && s.sorterPads.every((p) => okOff(p) && typeof p.id === 'string');
  if (!okFl || !okStacks || !okCarried || !okOil || !okSkids || !okCones || !okTapes || !okBotArrivalTile || !okBotSerialNext || !okExtraCleaners || !okSorter || !okSorterPads || !Number.isInteger(s.H) || s.H < 0 || s.H > MAX_H ||
      !(s.dropH == null || num(s.dropH) && s.dropH >= 0 && s.dropH <= MAX_H + FORK_CLEARANCE)) throw new Error('Corrupt state');
  if (s.scoreOil !== undefined && s.scoreOil !== null
    && (typeof s.scoreOil !== 'object' || Array.isArray(s.scoreOil)
      || !Object.values(s.scoreOil).every((v) => num(v) && v >= 0 && v <= 1))) throw new Error('Corrupt state');
  if (s.status !== 'play' && s.status !== 'won') throw new Error('Corrupt state');
}

function restoreForkHeight(g, version) {
  if (g.hard && (version === undefined || version === 1) && g.carried && num(g.hy)) g.hy += FORK_CLEARANCE;
  const height = forkHeight(g);
  if (!num(height) || height < g.H - 1e-6 || height >= g.H + 1) g.hy = g.H + (g.hard && g.carried ? FORK_CLEARANCE : 0);
  if (!num(g.hf)) g.hf = g.hy;
}

// Returns a new game from a snapshot, or throws if the data is not a valid snapshot.
export function deserializeGame(data, serialBase = undefined) {
  if (!data || data.version !== SAVE_VERSION || !data.state) throw new Error('Unknown save format');
  const { level, seed, hard, state: s } = data;
  if (hard && data.hardPhysicsVersion !== undefined && ![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, HARD_PHYSICS_VERSION].includes(data.hardPhysicsVersion)) throw new HardPhysicsVersionError();
  if (!Number.isInteger(level) || level < 1 || !num(seed)) throw new Error('Bad level or seed');
  if (data.layoutVersion !== LEVEL_LAYOUT_VERSION) {
    throw new Error('Saved level layout is no longer compatible');
  }
  const g = newGame(level, seed, !!hard, serialBase);
  checkState(s);
  const boxes = (stacks, carried, ...extra) => stacks.reduce((n, st) => n + st.layers.length, 0) + (carried ? carried.length : 0) + extra.reduce((n, a) => n + (a?.length || 0), 0);
  if (boxes(s.stacks, s.carried, s.fixBot?.carry?.layers, s.sorterBot?.carry?.layers) !== boxes(g.stacks, null)) throw new Error('State does not match level');
  if (s.repair !== undefined && setStation(g, s.repair)) g.hatch = makeHatch(g);
  Object.assign(g, clone(s));
  for (const st of g.stacks) delete st.forkLean;
  if (!g.bot) g.bot = makeBot(g);
  if (s.botSerialNext === undefined) delete g.botSerialNext; // fresh-game counter, not the save's
  ensureBotSerials(g, serialBase ?? Math.max(0, level | 0)); // old saves: base + generation fallback
  migrateBots(g);
  migrateHatch(g, data);
  restoreInspections(g, data);
  const ph = g.photo; // the observer's last picture; a malformed one is dropped rather than failing the load
  if (ph != null && !(Array.isArray(ph.layers) && Array.isArray(ph.pens) && Array.isArray(ph.rots) && Array.isArray(ph.offs) && num(ph.at?.x) && num(ph.at?.y))) g.photo = null;
  restoreForkHeight(g, data.hardPhysicsVersion);
  g.shift = normalizeShift(g.shift); // old saves without counters default to zeros
  if (!num(g.time)) g.time = 0;
  // Saves from before `clock` was stored: start it past every stack's last-hit time so cooldowns have expired.
  if (!num(g.clock)) g.clock = Math.max(0, ...g.stacks.map((st) => st.hitAt ?? 0)) + 1;
  if (!num(g.bonks)) g.bonks = 0;
  g.started = !!g.started;
  // Old saves have no hitch totals: zeros, marked partial when the level
  // had already been played so the summary does not claim full coverage.
  g.hitches = normalizeHitches(s.hitches, g.time > 0 || g.clock > 0 || g.started);
  return g;
}


// --- localStorage-sized saves -------------------------------------------------
// Photo scenes are render snapshots duplicated across photos/recall/areaPhotos;
// a finished level's save can pass a megabyte, and normal + endless + two
// daily records together exceed the localStorage quota (the daily save then
// fails and the game pauses to protect the attempt). Phase 3 of the photo
// reel: a scene leaves localStorage once that exact capture is verified in
// the IndexedDB archive (verifiedSceneKeys, below), and is reattached from
// there on load. Scenes not yet verified stay in the save, subject only to
// the old budget slimming (oldest first) and quota degradation, so an
// unavailable or failing archive loses nothing. A stripped photo still
// renders (synthetic room) with its verdict text if reattachment misses.
// Report snapshots keep using serializeGame untouched: fitState slims those.
export const SAVE_STORAGE_BUDGET = 384 * 1024;

// Identity of one archived capture, as the photo archive verifies it:
// run, archive key, and the capture's own n/t. A retake under the same key
// is a different capture and is not covered by the old verification.
export const verifiedSceneKey = (runId, key, photo) =>
  `${runId}\u0000${key}\u0000${Number.isFinite(photo?.n) ? photo.n : ''}:${Number.isFinite(photo?.t) ? photo.t : ''}`;

// Scene slots oldest first: recall copies before photos copies of the same
// age, the latest picture (state.photo) last of all. Each slot carries the
// archive key the photo reel stores it under. Shared with crashreport.
export function photoSceneSlots(st) {
  const insp = st?.inspections || {}, slots = [];
  let order = 0;
  const add = (photo, rank, kind, key) => {
    if (photo && typeof photo === 'object' && photo.scene)
      slots.push({ photo, rank, kind, key, order: order++, t: Number.isFinite(photo.t) ? photo.t : -Infinity,
        n: Number.isFinite(photo.n) ? photo.n : 0 });
  };
  for (const [key, entry] of Object.entries(insp.recall || {})) add(entry?.photo, 0, 'recall', key);
  for (const [key, photo] of Object.entries(insp.photos || {})) add(photo, 1, 'stack', key);
  for (const [key, photo] of Object.entries(insp.areaPhotos || {})) add(photo, 1, 'area', `area:${key}`);
  for (const photo of insp.truckPhotos || []) add(photo, 1, 'truck', `truck:${photo?.n}:${photo?.t}`);
  const latest = st?.photo;
  if (latest) {
    let key = null, kind = 'latest';
    if (latest.truckPhoto) { key = `truck:${latest.n}:${latest.t}`; kind = 'truck'; }
    else if (latest.areaKey) { key = `area:${latest.areaKey}`; kind = 'area'; }
    else {
      const match = [...Object.entries(insp.photos || {}), ...Object.entries(insp.recall || {})
        .map(([k, entry]) => [k, entry?.photo])]
        .find(([, photo]) => photo && photo.n === latest.n && Math.abs((photo.t || 0) - (latest.t || 0)) < 1e-9);
      key = match ? match[0] : `stack:${latest.n}:${latest.t}`;
      kind = 'stack';
    }
    add(latest, 2, kind, key);
  }
  return slots.sort((a, b) => a.t - b.t || a.n - b.n || a.rank - b.rank || a.order - b.order);
}

export function stripPhotoScenes(save) {
  for (const slot of photoSceneSlots(save?.state)) delete slot.photo.scene;
  return save;
}

// Remove exactly the scenes whose capture is verified in the IndexedDB
// archive. Two duplicates may also go without their own verification: a
// recall copy whose inspections twin (same capture) keeps or verified its
// scene, and a stack picture an area photo later replaced (the end gallery
// never shows it) once that area capture is verified. Mutates `save`;
// returns how many scenes were removed.
export function stripVerifiedPhotoScenes(save, verifiedSceneKeys = null, runId = save?.state?.photoRunId) {
  const st = save?.state;
  if (!st || !verifiedSceneKeys?.size) return 0;
  const verified = (key, photo) => verifiedSceneKeys.has(verifiedSceneKey(runId, key, photo));
  const slots = photoSceneSlots(st);
  const insp = st.inspections || {};
  const areas = Object.entries(insp.areaPhotos || {});
  let removed = 0;
  for (const slot of slots) {
    if (!slot.photo.scene) continue;
    let strip = verified(slot.key, slot.photo);
    // A stack picture an area photo replaced may go once the area capture
    // is verified — unless a recall entry still remembers it, in which
    // case its own capture must verify (the archive keeps recall records).
    if (!strip && slot.kind === 'stack' && !insp.recall?.[slot.key]) {
      strip = areas.some(([areaKey, area]) => area?.stackSigs
        && Object.hasOwn(area.stackSigs, slot.key)
        && (area.t || 0) >= (slot.photo.t || 0)
        && verified(`area:${areaKey}`, area));
    }
    if (strip) { delete slot.photo.scene; removed++; }
  }
  return removed;
}

// Last-resort trims that cost cosmetics/navigation, never progress.
export function stripSaveExtras(save) {
  const st = save?.state;
  if (!st) return save;
  delete st.skidMarks;
  for (const k of ['bot', 'inspector', 'coneBot', 'tapeBot', 'fixBot', 'sorterBot']) if (st[k]) st[k].path = [];
  for (const bot of st.extraCleaners || []) bot.path = [];
  return save;
}

// A storage-bound copy of `save`: verified scenes stripped outright, the
// rest budget-slimmed oldest-first to `budget` JSON chars when scenes alone
// can get it there. The input is not mutated.
export function slimSaveForStorage(save, budget = SAVE_STORAGE_BUDGET, { verifiedSceneKeys = null, runId = undefined } = {}) {
  const slim = clone(save), st = slim?.state;
  if (!st) return slim;
  stripVerifiedPhotoScenes(slim, verifiedSceneKeys, runId);
  const slots = photoSceneSlots(st);
  let size = JSON.stringify(slim).length;
  for (const slot of slots) {
    if (size <= budget) break;
    if (!slot.photo.scene) continue;
    size -= JSON.stringify(slot.photo.scene).length + 9; // ,"scene": overhead, near enough
    delete slot.photo.scene;
  }
  return slim;
}

// Write one save, degrading instead of throwing: verified scenes stripped
// and budget-slimmed, then all scenes stripped, then cosmetic extras too.
// Returns false only when even the fully degraded save cannot be stored.
export function writeSaveToStorage(store, key, save, { verifiedSceneKeys = null } = {}) {
  const attempts = [() => slimSaveForStorage(save, SAVE_STORAGE_BUDGET, { verifiedSceneKeys }),
    () => stripPhotoScenes(clone(save)),
    () => stripSaveExtras(stripPhotoScenes(clone(save)))];
  for (const attempt of attempts) {
    try { store.setItem(key, JSON.stringify(attempt())); return true; }
    catch { /* quota: degrade further */ }
  }
  return false;
}

// Shrink already-stored saves in place to free quota for the save that
// matters now: only scenes verified in the archive are removed, progress
// and unverified scenes untouched. Handles the daily list shape.
export function slimStoredSaves(store, keys, { verifiedSceneKeys = null } = {}) {
  if (!verifiedSceneKeys?.size) return;
  for (const key of keys) {
    try {
      const text = store.getItem(key);
      if (!text) continue;
      const data = JSON.parse(text);
      let removed = 0;
      if (Array.isArray(data)) {
        for (const entry of data) if (entry?.save)
          removed += stripVerifiedPhotoScenes(entry.save, verifiedSceneKeys,
            entry.save.state?.photoRunId || (entry.date ? `daily:${entry.date}` : undefined));
      } else {
        const legacyRunId = key.includes('endless')
          ? `legacy:endless:null:${data.seed}` : `legacy:normal:${data.level}:${data.seed}`;
        removed = stripVerifiedPhotoScenes(data, verifiedSceneKeys,
          data.state?.photoRunId || legacyRunId);
      }
      if (removed) store.setItem(key, JSON.stringify(data));
    } catch { /* leave unreadable saves to their normal handling */ }
  }
}

async function pipe(bytes, stream) {
  const out = new Blob([bytes]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

// Snapshot -> deflate-compressed, base64 text for sharing.
export async function encodeState(data, format = 'deflate-raw') {
  const bytes = await pipe(new TextEncoder().encode(JSON.stringify(data)), new CompressionStream(format));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

// Inverse of encodeState; plain JSON and gzip crash-report envelopes are accepted too.
export async function decodeState(text) {
  let t = text.trim(), format = 'deflate-raw';
  if (t.startsWith('{')) {
    const data = JSON.parse(t);
    if (data.encoding !== 'gzip') return data;
    if (typeof data.data !== 'string') throw new Error('Invalid compressed state');
    t = data.data;
    format = 'gzip';
  }
  const bin = atob(t.replace(/\s+/g, ''));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(await pipe(bytes, new DecompressionStream(format))));
}

const ENDLESS_VERSION = 1;

// Snapshot of an endless game in progress (the static layout is rebuilt by newEndless).
export function serializeEndless(g) {
  const state = {};
  for (const k of DYNAMIC) if (g[k] !== undefined) state[k] = clone(g[k]);
  for (const st of state.stacks || []) delete st.forkLean; // transient lean visual; fk.lean is not saved
  return { version: ENDLESS_VERSION, inspectionVersion: INSPECTION_VERSION, hatchVersion: HATCH_VERSION, ...(g.hard && { hardPhysicsVersion: HARD_PHYSICS_VERSION }), seed: g.seed, hard: g.hard, state, endless: clone(endlessSnapshot(g)) };
}

// Returns the resumed endless game, or throws if the data is not a valid snapshot.
export function deserializeEndless(data) {
  if (!data || data.version !== ENDLESS_VERSION || !data.state || !data.endless || !num(data.seed)) throw new Error('Unknown save format');
  if (data.hard && data.hardPhysicsVersion !== undefined && ![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, HARD_PHYSICS_VERSION].includes(data.hardPhysicsVersion)) throw new HardPhysicsVersionError();
  const s = data.state;
  checkState(s);
  if (s.status !== 'play') throw new Error('Corrupt state');
  const g = newEndless(data.seed, !!data.hard);
  Object.assign(g, clone(s));
  for (const st of g.stacks) delete st.forkLean;
  if (!g.bot) g.bot = makeBot(g);
  if (s.botSerialNext === undefined) delete g.botSerialNext;
  ensureBotSerials(g, 0); // endless serials start at 0; old saves fall back to generation
  migrateBots(g);
  migrateHatch(g, data);
  restoreForkHeight(g, data.hardPhysicsVersion);
  g.shift = normalizeShift(g.shift);
  if (!num(g.time)) g.time = 0;
  if (!num(g.bonks)) g.bonks = 0;
  g.hitches = normalizeHitches(s.hitches, g.time > 0 || g.clock > 0 || !!g.started);
  g.started = false; // the start board (with the high scores) shows until the truck moves again
  restoreEndless(g, clone(data.endless));
  restoreInspections(g, data);
  return g;
}
