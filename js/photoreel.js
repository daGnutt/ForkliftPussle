import { drawPhoto, drawCleanPhoto, stripHeight } from './photo.js';
import { photoSceneSlots, stripVerifiedPhotoScenes, verifiedSceneKey } from './savestate.js';

// Photo reel: a local archive of inspector photos, separate from gameplay
// state. Gameplay photos stay in `game.inspections` (popups, recall, scoring
// and multiplayer read them synchronously); this module write-through copies
// each capture into IndexedDB with a small preview Blob, the frozen scene and
// metadata, retaining exactly the last two runs per mode (a resumable save's
// run counts as one of the two). Nothing here is
// synchronised: every client archives the photos it already holds locally.
// Phase 3: a scene leaves localStorage only once that exact capture is
// verified in this archive, and is reattached from here on load. When the
// archive is unavailable or a write fails, scenes stay in the save.
export const PHOTO_DB_NAME = 'pallet-polka-photos';
export const PHOTO_DB_VERSION = 1;
export const PHOTO_SCENE_VERSION = 1;
export const PHOTO_RUNS_PER_MODE = 2;
export const PHOTO_MAX_PER_RUN = 64;
export const PHOTO_MAX_BYTES = 16 * 1024 * 1024;
export const PHOTO_MODES = ['normal', 'daily', 'endless'];

const clone = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const finite = (value) => typeof value === 'number' && Number.isFinite(value);

export function photoRunMode(game) {
  return game?.daily ? 'daily' : game?.endless ? 'endless' : 'normal';
}

export function mintPhotoRunId(mode = 'normal', now = Date.now(), random = Math.random) {
  const rand = Math.floor(Math.max(0, Math.min(0.999999999, random())) * 0xffffffff)
    .toString(16).padStart(8, '0');
  return `${mode}:${Math.floor(now).toString(36)}:${rand}`;
}

// A fresh level mints a run id; a resumed save keeps the one stored in it.
// Daily attempts are one per date, so their id is deterministic and a resume
// after upgrade lands in the same archive run as the import of its save.
// Run id for a save written before photoRunId existed. Migration assigns
// the same id, so a resumed legacy save reattaches its migrated scenes.
export function legacyPhotoRunId(mode, level, seed, dailyDate = null) {
  if (mode === 'daily') return `daily:${dailyDate}`;
  if (mode === 'endless') return `legacy:endless:null:${seed}`;
  return `legacy:normal:${level}:${seed}`;
}

export function ensurePhotoRun(game, { fresh = false, now = Date.now(), random = Math.random } = {}) {
  if (!game) return null;
  const mode = photoRunMode(game);
  if (fresh || typeof game.photoRunId !== 'string' || !game.photoRunId) {
    game.photoRunId = mode === 'daily' && game.daily
      ? `daily:${game.daily}`
      : fresh ? mintPhotoRunId(mode, now, random)
        : legacyPhotoRunId(mode, finite(game.level) ? game.level : null,
          finite(game.seed) ? game.seed : null, game.daily);
    game.photoRunStartedAt = now;
    // A fresh run's start is real. A legacy resume only learns about the
    // run now, so its start stays unknown rather than becoming "now" in
    // the reel subtitle; the timestamp still orders retention.
    game.photoRunStartedAtKnown = fresh;
  } else if (!finite(game.photoRunStartedAt)) {
    game.photoRunStartedAt = now;
    game.photoRunStartedAtKnown = false;
  }
  return game.photoRunId;
}

export function photoRunContext(game, now = Date.now()) {
  if (!game) return null;
  ensurePhotoRun(game, { now });
  const mode = photoRunMode(game);
  return {
    runId: game.photoRunId,
    mode,
    level: finite(game.level) ? game.level : null,
    seed: finite(game.seed) ? game.seed : null,
    hard: !!game.hard,
    dailyDate: mode === 'daily' ? game.daily : null,
    startedAt: finite(game.photoRunStartedAt) ? game.photoRunStartedAt : now,
    startedAtKnown: game.photoRunStartedAtKnown !== false,
    finishedAt: game.status === 'won' || game.status === 'over' ? now : null,
    // An imported save that is already won/over finished at some unknown
    // earlier time; migration time is not its end time.
    finishedAtKnown: game.photoRunFinishedAtKnown !== false,
  };
}

const sameCapture = (a, b) => a && b && a.n === b.n && Math.abs((a.t || 0) - (b.t || 0)) < 1e-9;

// Stack photos an area (zone) photo later replaced: the end-of-level
// gallery groups those zones under the area picture and never shows the
// individual stack pictures, so the reel purges them too. An area photo
// records the zones it covers in `stackSigs`; a stack retaken after the
// area picture (newer `t`, e.g. it failed and the area expanded) is a
// genuine gallery candidate again and survives. Works on archive records
// ({ runId, key, kind, t, photo }) so existing archives clean themselves.
export function supersededStackPhotoIds(photos) {
  const areas = (photos || []).filter((photo) => photo?.kind === 'area' && photo.photo?.stackSigs);
  return (photos || []).filter((photo) => photo?.kind === 'stack' && !photo.recall && areas.some((area) =>
    area.runId === photo.runId && (area.t || 0) >= (photo.t || 0)
    && Object.hasOwn(area.photo.stackSigs, photo.key))).map((photo) => photo.id);
}

// Every archivable photo currently held by a game, keyed the way the net
// code keys them: stack photos by drop-point key, area photos `area:<key>`,
// truck portraits `truck:<n>:<t>`. A perfect stack photo's scene lives only
// on `game.photo` (its inspections entry is a scene-less stub), so the latest
// picture is merged in and wins over its stub. Retakes reuse the key and
// overwrite in the archive.
export function collectGamePhotos(game) {
  const insp = game?.inspections || {};
  const byKey = new Map();
  const add = (key, kind, photo, recall = false) => {
    if (!photo || typeof photo !== 'object') return;
    const old = byKey.get(key);
    if (!old || (photo.scene && !old.photo.scene) || (photo.n || 0) > (old.photo.n || 0))
      byKey.set(key, { key, kind, photo, recall: recall || !!old?.recall });
    else if (recall) old.recall = true;
  };
  // Recall may hold the only copy: inspections.photos is deleted when the
  // stack is touched, the remembered picture is not.
  for (const [key, entry] of Object.entries(insp.recall || {})) add(key, 'stack', entry?.photo, true);
  for (const [key, photo] of Object.entries(insp.photos || {})) add(key, 'stack', photo);
  for (const [key, photo] of Object.entries(insp.areaPhotos || {})) add(`area:${key}`, 'area', photo);
  for (const photo of insp.truckPhotos || []) add(`truck:${photo.n}:${photo.t}`, 'truck', photo);
  const latest = game?.photo;
  if (latest) {
    if (latest.truckPhoto) add(`truck:${latest.n}:${latest.t}`, 'truck', latest);
    else if (latest.areaKey) add(`area:${latest.areaKey}`, 'area', latest);
    else {
      const stub = [...byKey.entries()].find(([, entry]) => entry.kind === 'stack' && sameCapture(entry.photo, latest));
      add(stub ? stub[0] : `stack:${latest.n}:${latest.t}`, 'stack', latest);
    }
  }
  const entries = [...byKey.values()];
  const superseded = new Set(supersededStackPhotoIds(entries.map((entry) => ({
    id: entry.key, runId: '', key: entry.key, kind: entry.kind, recall: entry.recall,
    t: entry.photo.t || 0, photo: entry.photo,
  }))));
  return entries.filter((entry) => !superseded.has(entry.key))
    .sort((a, b) => (a.photo.t || 0) - (b.photo.t || 0) || (a.photo.n || 0) - (b.photo.n || 0));
}

// Archive ids a game/save still references: inspections and recall photos
// (superseded stack pictures excluded, as in collectGamePhotos), the truck
// portrait ring (latest four in gameplay) and the latest popup picture.
// Retention caps may only delete archive-only photos, never these: after
// phase 3 their scenes may exist only in this archive.
export function referencedPhotoIds(game) {
  if (!game) return [];
  const runId = ensurePhotoRun(game);
  return collectGamePhotos(game).map((entry) => `${runId}\u0000${entry.key}`);
}

export function photoRecordBytes(record) {
  if (!record) return 0;
  let bytes = record.preview?.size || 0;
  try { bytes += JSON.stringify(record.photo || {}).length; } catch { /* unserialisable metadata counts as preview only */ }
  try { if (record.scene) bytes += JSON.stringify(record.scene).length; } catch { /* as above */ }
  return bytes;
}

// Retention plan: exactly the last PHOTO_RUNS_PER_MODE runs per mode. A
// protected run (the run being archived, or a resumable save's run) counts
// as one of those two instead of being kept on top of them; only if more
// than two runs per mode are simultaneously protected (today + yesterday +
// a future-dated daily, say) does safety keep the extra, since their scenes
// may exist only here. The per-run and total-byte caps then delete oldest
// archive-only photos first and never a save-referenced photo, so a long
// endless run self-cleans its old truck portraits while inspections, recall
// and the latest truck ring survive. Pure, so the policy is testable
// without IndexedDB.
export function retentionPlan(runs, photos, { protectRunId = null, protectRunIds = null,
  referencedPhotoIds: referenced = null, runsPerMode = PHOTO_RUNS_PER_MODE,
  maxPerRun = PHOTO_MAX_PER_RUN, maxBytes = PHOTO_MAX_BYTES } = {}) {
  const protectedRuns = new Set(protectRunIds || []);
  if (protectRunId) protectedRuns.add(protectRunId);
  const referencedIds = new Set(referenced || []);
  const byMode = new Map();
  for (const run of runs) {
    if (!byMode.has(run.mode)) byMode.set(run.mode, []);
    byMode.get(run.mode).push(run);
  }
  const keepRuns = new Set();
  for (const list of byMode.values()) {
    list.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0)
      || String(b.runId).localeCompare(String(a.runId)));
    // Protected runs first: a resumable save is one of the last two, so an
    // older previous run goes instead of accumulating beside it.
    for (const run of list) if (protectedRuns.has(run.runId)) keepRuns.add(run.runId);
    let keptInMode = list.filter((run) => keepRuns.has(run.runId)).length;
    for (const run of list) {
      if (keptInMode >= runsPerMode) break;
      if (!keepRuns.has(run.runId)) { keepRuns.add(run.runId); keptInMode++; }
    }
  }
  const deleteRuns = runs.filter((run) => !keepRuns.has(run.runId)).map((run) => run.runId);
  const deleteRunSet = new Set(deleteRuns);
  let kept = photos.filter((photo) => !deleteRunSet.has(photo.runId));
  const deletePhotos = new Set(photos.filter((photo) => deleteRunSet.has(photo.runId)).map((photo) => photo.id));

  // Per-run cap binds every run, protected and endless included; it just
  // may not touch a referenced photo. If referenced photos alone exceed
  // the cap they all stay: safety over the number.
  const byRun = new Map();
  for (const photo of kept) {
    if (!byRun.has(photo.runId)) byRun.set(photo.runId, []);
    byRun.get(photo.runId).push(photo);
  }
  for (const list of byRun.values()) {
    const archiveOnly = list.filter((photo) => !referencedIds.has(photo.id))
      .sort((a, b) => (a.t || 0) - (b.t || 0) || (a.capturedAt || 0) - (b.capturedAt || 0));
    let excess = list.length - maxPerRun;
    while (excess > 0 && archiveOnly.length) { deletePhotos.add(archiveOnly.shift().id); excess--; }
  }
  kept = kept.filter((photo) => !deletePhotos.has(photo.id));

  let bytes = kept.reduce((sum, photo) => sum + photoRecordBytes(photo), 0);
  if (bytes > maxBytes) {
    // Oldest previous (unprotected, not newest-in-mode) runs go whole
    // first, unless a referenced photo lives there; then oldest
    // archive-only photos anywhere. Referenced photos are never deleted
    // for bytes, so the cap can remain exceeded by referenced scenes alone.
    const newestPerMode = new Set([...byMode.values()].map((list) => list[0]?.runId));
    const previousRuns = runs.filter((run) => keepRuns.has(run.runId)
      && !protectedRuns.has(run.runId) && !newestPerMode.has(run.runId)
      && !kept.some((photo) => photo.runId === run.runId && referencedIds.has(photo.id)))
      .sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0));
    for (const run of previousRuns) {
      if (bytes <= maxBytes) break;
      deleteRuns.push(run.runId);
      for (const photo of kept.filter((p) => p.runId === run.runId)) {
        deletePhotos.add(photo.id);
        bytes -= photoRecordBytes(photo);
      }
      kept = kept.filter((p) => p.runId !== run.runId);
    }
    const oldest = kept.filter((photo) => !referencedIds.has(photo.id)).sort((a, b) =>
      (a.capturedAt || 0) - (b.capturedAt || 0) || (a.t || 0) - (b.t || 0));
    for (const photo of oldest) {
      if (bytes <= maxBytes) break;
      deletePhotos.add(photo.id);
      bytes -= photoRecordBytes(photo);
    }
  }
  return { deleteRuns, deletePhotos: [...deletePhotos] };
}

export function runLabel(run) {
  if (!run) return 'Photos';
  if (run.mode === 'daily') return `Daily ${run.dailyDate || ''}`.trim();
  if (run.mode === 'endless') return 'Endless';
  return `Level ${run.level ?? '?'}`;
}

// Run subtitle for the reel grid: local Swedish-style date/time
// (2026-12-31 17:03–17:28), so the photos can be placed roughly in time.
// Imported/legacy runs may only have a synthesized ordering timestamp
// (migration time, or a daily date at UTC midnight); those are shown as
// unknown instead of pretending to be the real start/end. An unfinished
// run simply has no end yet.
export function photoRunTimeLabel(run, { timeZone = undefined } = {}) {
  const valid = (value) => finite(value) && value > 0 ? value : null;
  let startedAt = run?.startedAtKnown === false ? null : valid(run?.startedAt);
  if (startedAt && run.startedAtKnown === undefined
    && (String(run.runId || '').startsWith('legacy:')
      || (run.mode === 'daily' && startedAt === Date.parse(`${run.dailyDate}T00:00:00Z`))))
    startedAt = null;
  let finishedAt = run?.finishedAtKnown === false ? null : valid(run?.finishedAt);
  if (startedAt && finishedAt && finishedAt < startedAt) finishedAt = null;
  const dateFormat = new Intl.DateTimeFormat('sv-SE', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const timeFormat = new Intl.DateTimeFormat('sv-SE', {
    timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const stamp = (value) => `${dateFormat.format(value)} ${timeFormat.format(value)}`;
  if (startedAt && finishedAt) {
    return dateFormat.format(startedAt) === dateFormat.format(finishedAt)
      ? `${stamp(startedAt)}–${timeFormat.format(finishedAt)}`
      : `${stamp(startedAt)} – ${stamp(finishedAt)}`;
  }
  if (startedAt) return `Started ${stamp(startedAt)}`;
  if (finishedAt) return `Finished ${stamp(finishedAt)}`;
  return 'Time unknown';
}

export function photoLabel(record) {
  const photo = record?.photo || {};
  if (record?.kind === 'truck') return photo.caption || 'Truck portrait';
  if (record?.kind === 'area') return 'Area photo';
  return photo.ok ? 'Stack photo — good job' : 'Stack photo — could be better';
}

export function photoFilename(run, record, polaroid = true) {
  const where = run?.mode === 'daily' ? `daily-${run.dailyDate || 'challenge'}`
    : run?.mode === 'endless' ? 'endless' : `level-${run?.level ?? 'x'}`;
  const kind = record?.kind || 'photo';
  const n = Number.isFinite(record?.n) ? `-${record.n}` : '';
  return `pallet-polka-${where}-${kind}${n}${polaroid ? '' : '-clean'}.png`;
}

// Saved games already on this device, as pseudo-games the archive can import
// and migrate: normal, endless, the retained daily records, and any legacy
// per-date daily keys still around. Each entry says whether the game can
// still resume it (`resumable`): normal/endless saves and daily records the
// daily code retains (today, yesterday, future-dated) can; older daily
// records and legacy per-date keys are migration sources only, so they do
// not pin a third daily run in the reel forever. The snapshot is taken synchronously by
// the caller, before load code can delete or prune a save; rewriting after
// verification re-reads the store, so a save written meanwhile is never
// overwritten with this older snapshot.
export function extractSavedPhotoGames(store, now = Date.now()) {
  const out = [];
  const add = (save, mode, dailyDate = null, resumable = true) => {
    const state = save?.state;
    if (!state?.inspections) return;
    const level = finite(save.level) ? save.level : mode === 'daily' ? 22 : null;
    const seed = finite(save.seed) ? save.seed : null;
    const dailyStart = dailyDate ? Date.parse(`${dailyDate}T00:00:00Z`) : NaN;
    out.push({
      game: {
        level, seed, hard: !!save.hard, daily: dailyDate, endless: mode === 'endless' ? {} : null,
        status: state.status, inspections: state.inspections, photo: state.photo || null,
        photoRunId: typeof state.photoRunId === 'string' && state.photoRunId ? state.photoRunId
          : legacyPhotoRunId(mode, level, seed, dailyDate),
        // A stored save is that mode's resumable run: without a stored start
        // it counts as current for retention, not as the oldest run ever.
        photoRunStartedAt: finite(state.photoRunStartedAt) ? state.photoRunStartedAt
          : finite(dailyStart) ? dailyStart : now,
        // Saves from before the known flag: a legacy id, or a daily start
        // exactly at UTC midnight, is a synthesized ordering time.
        photoRunStartedAtKnown: typeof state.photoRunStartedAtKnown === 'boolean'
          ? state.photoRunStartedAtKnown
          : finite(state.photoRunStartedAt)
            && !(typeof state.photoRunId === 'string' && state.photoRunId.startsWith('legacy:'))
            && state.photoRunStartedAt !== dailyStart,
        photoRunFinishedAtKnown: false,
      },
      imported: true, resumable,
    });
  };
  try { add(JSON.parse(store.getItem('forklift-state')), 'normal'); } catch { /* unreadable save: skip */ }
  try { add(JSON.parse(store.getItem('forklift-endless-state')), 'endless'); } catch { /* as above */ }
  try {
    const daily = JSON.parse(store.getItem('forklift-daily'));
    const today = new Date(now).toISOString().slice(0, 10);
    const yesterday = new Date(now - 86400000).toISOString().slice(0, 10);
    if (Array.isArray(daily)) for (const entry of daily)
      add(entry?.save, 'daily', entry?.date || null,
        !!entry?.date && (entry.date >= yesterday || entry.date > today));
  } catch { /* as above */ }
  try {
    for (let i = 0; i < (store.length || 0); i++) {
      const key = store.key?.(i);
      const date = key?.match(/^forklift-daily-(\d{4}-\d{2}-\d{2})$/)?.[1];
      if (!date) continue;
      try { add(JSON.parse(store.getItem(key)), 'daily', date, false); } catch { /* as above */ }
    }
  } catch { /* store cannot be enumerated: the list above still migrates */ }
  return out;
}

const requestDone = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
});
const transactionDone = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
  tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
});

// The archive. IndexedDB when available; an in-memory store with the same
// shape when it is not (private mode, blocked, old browser), so the reel
// still shows this session's photos and save/share still works. All writes
// run through one queue off the frame loop and never throw into gameplay.
// A capture counts as verified only after a read-back from a persistent
// IndexedDB shows its scene stored; only then may localStorage drop it.
export function createPhotoArchive({ indexedDB = globalThis.indexedDB, dbName = PHOTO_DB_NAME,
  store = null, now = () => Date.now(), makePreview = null, synthesizeScene = null, onVerified = null } = {}) {
  // The save store (localStorage in the game) is re-read before every prune
  // so protection follows the saves that exist now, not a stale list from
  // startup: hopping levels or restarting endless must not leave yesterday's
  // protected runs pinned in the reel. migrateSaved also sets it.
  let saveStore = store;
  let dbPromise = null;
  let memory = null; // { runs: Map, photos: Map, meta: Map } when IndexedDB is unavailable
  let queue = Promise.resolve();
  let verified = new Set(); // verifiedSceneKey() of every scene read back from IndexedDB
  let sceneCache = new Map(); // verifiedSceneKey() -> scene, for synchronous reattachment
  const seen = new Map(); // photo id -> { signature, retryAt } last archived this session
  const registered = new Map(); // runId -> finishedAt last written, so idle frames enqueue nothing

  const open = () => {
    if (memory) return Promise.resolve(null);
    if (!indexedDB) { memory = { runs: new Map(), photos: new Map(), meta: new Map() }; return Promise.resolve(null); }
    dbPromise ||= new Promise((resolve, reject) => {
      let request;
      try { request = indexedDB.open(dbName, PHOTO_DB_VERSION); }
      catch (err) { reject(err); return; }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('runs')) db.createObjectStore('runs', { keyPath: 'runId' });
        if (!db.objectStoreNames.contains('photos')) {
          const photos = db.createObjectStore('photos', { keyPath: 'id' });
          photos.createIndex('runId', 'runId', { unique: false });
        }
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('IndexedDB open failed'));
      request.onblocked = () => reject(new Error('IndexedDB open blocked'));
    }).catch(() => {
      memory = { runs: new Map(), photos: new Map(), meta: new Map() };
      return null;
    });
    return dbPromise;
  };

  async function readAll() {
    const db = await open();
    if (!db) return {
      persistent: false,
      runs: [...memory.runs.values()], photos: [...memory.photos.values()],
      meta: Object.fromEntries(memory.meta),
    };
    const tx = db.transaction(['runs', 'photos', 'meta'], 'readonly');
    const [runs, photos, meta] = await Promise.all([
      requestDone(tx.objectStore('runs').getAll()),
      requestDone(tx.objectStore('photos').getAll()),
      requestDone(tx.objectStore('meta').getAll()),
    ]);
    return { persistent: true, runs, photos, meta: Object.fromEntries(meta.map((entry) => [entry.key, entry.value])) };
  }

  async function write({ runs = [], photos = [], deleteRuns = [], deletePhotos = [], meta = {} }) {
    const db = await open();
    if (!db) {
      for (const run of runs) memory.runs.set(run.runId, run);
      for (const photo of photos) memory.photos.set(photo.id, photo);
      for (const id of deletePhotos) memory.photos.delete(id);
      for (const runId of deleteRuns) {
        memory.runs.delete(runId);
        for (const [id, photo] of memory.photos) if (photo.runId === runId) memory.photos.delete(id);
      }
      for (const [key, value] of Object.entries(meta)) memory.meta.set(key, value);
      return false;
    }
    const tx = db.transaction(['runs', 'photos', 'meta'], 'readwrite');
    const done = transactionDone(tx);
    for (const run of runs) tx.objectStore('runs').put(run);
    for (const photo of photos) tx.objectStore('photos').put(photo);
    for (const id of deletePhotos) tx.objectStore('photos').delete(id);
    for (const runId of deleteRuns) {
      tx.objectStore('runs').delete(runId);
      const index = tx.objectStore('photos').index('runId');
      const keysRequest = index.getAllKeys(runId);
      keysRequest.onsuccess = () => {
        for (const key of keysRequest.result) tx.objectStore('photos').delete(key);
      };
    }
    for (const [key, value] of Object.entries(meta)) tx.objectStore('meta').put({ key, value });
    await done;
    return true;
  }

  // Rebuild the verified set from a read-back. The in-memory fallback never
  // verifies: its scenes must stay in localStorage.
  function rebuildVerified({ persistent, photos }) {
    sceneCache = new Map(photos
      .filter((record) => record.scene && record.sceneVersion === PHOTO_SCENE_VERSION)
      .map((record) => [verifiedSceneKey(record.runId, record.key, record), record.scene]));
    const next = persistent ? new Set(sceneCache.keys()) : new Set();
    const changed = next.size !== verified.size || [...next].some((key) => !verified.has(key));
    verified = next;
    if (changed) { try { onVerified?.(new Set(verified)); } catch { /* listener errors stay out of the queue */ } }
    return verified;
  }

  const enqueue = (job) => {
    const result = queue.then(job, job);
    queue = result.catch(() => { /* archive failures stay silent */ });
    return result.catch(() => null);
  };

  // What the saves currently in the store protect: each resumable save's
  // run (counting toward its mode's last two) and the exact photos it
  // references. Refreshed on every prune, never cached in meta.
  function savedProtection() {
    if (!saveStore) return { runIds: [], photoIds: [] };
    try {
      const resumable = extractSavedPhotoGames(saveStore, now()).filter((entry) => entry.resumable);
      return {
        runIds: resumable.map(({ game }) => game.photoRunId),
        photoIds: resumable.flatMap(({ game }) => referencedPhotoIds(game)),
      };
    } catch { return { runIds: [], photoIds: [] }; }
  }

  async function prune(protectRunId = null, protectRunIds = null, protectPhotoIds = null) {
    const all = await readAll();
    const { runs, photos } = all;
    const saved = savedProtection();
    const plan = retentionPlan(runs, photos, {
      protectRunId,
      protectRunIds: [...saved.runIds, ...(protectRunIds || [])],
      referencedPhotoIds: [...saved.photoIds, ...(protectPhotoIds || [])],
    });
    // Stack photos an area photo later replaced never reach the end
    // gallery; purge ones archived before the area picture existed (or
    // before this rule did) from existing archives too. Recall records are
    // exempt inside supersededStackPhotoIds.
    plan.deletePhotos = [...new Set([...plan.deletePhotos, ...supersededStackPhotoIds(photos)])];
    if (plan.deleteRuns.length || plan.deletePhotos.length) {
      const gonePhotos = new Set(plan.deletePhotos);
      const goneRuns = new Set(plan.deleteRuns);
      const keptRuns = runs.filter((run) => !goneRuns.has(run.runId)).map((run) => ({
        ...run,
        photoCount: photos.filter((photo) => photo.runId === run.runId && !gonePhotos.has(photo.id)).length,
      }));
      await write({ ...plan, runs: keptRuns });
      verified = new Set(); // until the read-back lands, nothing is verified
      rebuildVerified(await readAll());
    } else rebuildVerified(all);
    return plan;
  }

  // One archive record for a capture. A perfect stack photo's inspections
  // entry is a scene-less verdict stub (the scene lives only on the popup
  // picture), so re-archiving the stub must never downgrade a stored scene
  // to the synthetic room: keep the existing scene/preview for the same
  // capture, or re-synthesise from the stack still standing on its zone
  // (what the end gallery does) when no scene was ever stored.
  async function buildRecord(context, { key, kind, photo, recall = false }, existing, game = null) {
    const { scene: ownScene, ...rest } = photo;
    const metadata = clone(rest);
    const sameCapture = existing && existing.n === (finite(photo.n) ? photo.n : null)
      && Math.abs((existing.t || 0) - (photo.t || 0)) < 1e-9;
    let scene = ownScene || (sameCapture ? existing.scene : null);
    if (!scene && kind === 'stack' && photo.ok && synthesizeScene && game) {
      try { scene = synthesizeScene(game, key, clone(photo)) || null; } catch { scene = null; }
    }
    let preview = sameCapture && !ownScene && existing.scene ? existing.preview : null;
    if (!preview && makePreview) {
      try { preview = await makePreview(clone(scene ? { ...photo, scene } : photo)); }
      catch { preview = null; }
    }
    return {
      id: `${context.runId}\u0000${key}`, runId: context.runId, key, kind,
      n: finite(photo.n) ? photo.n : null,
      t: finite(photo.t) ? photo.t : 0,
      ok: !!photo.ok, caption: photo.caption || null,
      score: photo.score ? clone(photo.score) : null,
      photo: metadata, scene: scene ? clone(scene) : null, ...(recall ? { recall: true } : {}),
      sceneVersion: PHOTO_SCENE_VERSION, preview, capturedAt: now(),
    };
  }

  async function archiveEntries(context, entries, game = null, protectRunIds = null, protectPhotoIds = null,
    protectCurrent = true) {
    const { runs, photos } = await readAll();
    const existingById = new Map(photos.map((photo) => [photo.id, photo]));
    const records = [];
    for (const entry of entries) {
      const existing = existingById.get(`${context.runId}\u0000${entry.key}`);
      // Never downgrade a newer archived retake with an older snapshot of
      // the same run (imported save, guest rejoining an older host state).
      if (existing && ((existing.t || 0) > (entry.photo.t || 0)
        || (existing.t || 0) === (entry.photo.t || 0) && (existing.n || 0) > (entry.photo.n || 0)))
        continue;
      records.push(await buildRecord(context, entry, existing, game));
    }
    const oldRun = runs.find((run) => run.runId === context.runId);
    const combined = [...photos.filter((photo) => !records.some((record) => record.id === photo.id)), ...records];
    const superseded = new Set(supersededStackPhotoIds(combined));
    const photoCount = combined.filter((photo) =>
      photo.runId === context.runId && !superseded.has(photo.id)).length;
    const startedAt = oldRun?.startedAt || context.startedAt || now();
    const startedAtKnown = oldRun?.startedAt
      ? oldRun.startedAtKnown ?? (context.startedAt === oldRun.startedAt
        ? context.startedAtKnown : undefined)
      : context.startedAtKnown;
    // The first genuine finish wins: re-archiving a won/over game later
    // (reload, reel open, a late photo) must not move its end time. An
    // imported finish is unknown and never overwrites a genuine one.
    const finishedAt = oldRun?.finishedAt
      && !(oldRun.finishedAtKnown === false && context.finishedAt && context.finishedAtKnown)
      ? oldRun.finishedAt
      : context.finishedAtKnown ? context.finishedAt || oldRun?.finishedAt || null
        : oldRun?.finishedAt || null;
    const finishedAtKnown = !finishedAt ? null
      : finishedAt === oldRun?.finishedAt
        ? oldRun.finishedAtKnown ?? context.finishedAtKnown
        : context.finishedAtKnown;
    const run = {
      ...oldRun, ...context, startedAt, startedAtKnown, finishedAt, finishedAtKnown,
      photoCount,
    };
    const persistent = await write({ runs: [run], photos: records });
    // A non-resumable migration source (legacy daily) does not get
    // current-run protection: it must not evict a newer daily run merely
    // because migration touched it last. It survives only if it is
    // genuinely one of the last two.
    await prune(protectCurrent ? context.runId : null, protectRunIds,
      [...(protectPhotoIds || []), ...(protectCurrent && game ? referencedPhotoIds(game) : [])]);
    return { persistent, records };
  }

  // Archive every new/changed photo of a game. Changed means a retake under
  // the same key, or a scene arriving late (guest scene chunks). This runs
  // every rendered frame, so signatures filter first and only new/changed
  // photos are cloned (synchronously, before the queue; preview rendering
  // happens there). Cloning every archived scene first cost milliseconds
  // per frame late in a level, when area photos have accumulated. A failed
  // write is retried after a pause, not every frame; until it lands and
  // reads back, the scene stays in localStorage.
  function archiveGame(game, { imported = false } = {}) {
    if (!game) return Promise.resolve(null);
    const context = photoRunContext(game, now());
    const at = now();
    const entries = collectGamePhotos(game).map(({ key, kind, photo, recall }) => {
      const id = `${context.runId}\u0000${key}`;
      const signature = `${photo.n}:${photo.t}:${photo.scene ? 1 : 0}:${photo.caption || ''}:${photo.ok ? 1 : 0}`;
      return { id, key, kind, recall, signature, photo };
    }).filter((entry) => {
      const last = seen.get(entry.id);
      return !last || last.signature !== entry.signature || at >= last.retryAt;
    }).map((entry) => ({ ...entry, photo: clone(entry.photo) }));
    const register = game.started || entries.length > 0 || imported;
    if (!register && !entries.length) return Promise.resolve(null);
    if (!entries.length && registered.has(context.runId)
      && registered.get(context.runId) === context.finishedAt) return Promise.resolve(null);
    registered.set(context.runId, context.finishedAt);
    for (const entry of entries) seen.set(entry.id, { signature: entry.signature, retryAt: Infinity });
    return enqueue(async () => {
      try {
        const result = await archiveEntries(context, entries, game);
        return { ...result, verifiedSceneKeys: new Set(verified) };
      } catch (err) {
        registered.delete(context.runId);
        for (const entry of entries) {
          const last = seen.get(entry.id);
          if (last?.signature === entry.signature) last.retryAt = now() + 30000;
        }
        throw err;
      }
    });
  }

  // Reattach archived scenes to a loaded game's scene-less photos (recall,
  // popups and the end gallery read them synchronously). Exact capture
  // match only; a missing or drifted record leaves the synthetic room.
  // Scenes already read back this session attach synchronously (guest
  // snapshots replace inspections often); otherwise the queue reads them.
  function attachScenes(game, runId, sceneFor) {
    const insp = game.inspections || {};
    const targets = [];
    for (const [key, entry] of Object.entries(insp.recall || {})) targets.push([key, entry?.photo]);
    for (const [key, photo] of Object.entries(insp.photos || {})) targets.push([key, photo]);
    for (const [key, photo] of Object.entries(insp.areaPhotos || {})) targets.push([`area:${key}`, photo]);
    for (const photo of insp.truckPhotos || []) targets.push([`truck:${photo?.n}:${photo?.t}`, photo]);
    const latest = game.photo;
    if (latest) {
      if (latest.truckPhoto) targets.push([`truck:${latest.n}:${latest.t}`, latest]);
      else if (latest.areaKey) targets.push([`area:${latest.areaKey}`, latest]);
      else {
        const match = targets.find(([, photo]) => photo && photo.n === latest.n
          && Math.abs((photo.t || 0) - (latest.t || 0)) < 1e-9);
        targets.push([match ? match[0] : `stack:${latest.n}:${latest.t}`, latest]);
      }
    }
    let attached = 0;
    for (const [key, photo] of targets) {
      if (!photo || photo.scene) continue;
      const scene = sceneFor(key, photo);
      if (!scene) continue;
      photo.scene = clone(scene);
      attached++;
    }
    return attached;
  }

  function reattachGame(game) {
    if (!game) return Promise.resolve(0);
    const runId = ensurePhotoRun(game, { now: now() });
    const cached = attachScenes(game, runId,
      (key, photo) => sceneCache.get(verifiedSceneKey(runId, key, photo)));
    if (cached) return Promise.resolve(cached);
    return enqueue(async () => {
      const all = await readAll();
      rebuildVerified(all);
      if (game.photoRunId !== runId) return 0;
      const byKey = new Map(all.photos.filter((record) => record.runId === runId)
        .map((record) => [record.key, record]));
      return attachScenes(game, runId, (key, photo) => {
        const record = byKey.get(key);
        return record?.scene && record.sceneVersion === PHOTO_SCENE_VERSION
          && record.n === (finite(photo.n) ? photo.n : null)
          && Math.abs((record.t || 0) - (photo.t || 0)) < 1e-9 ? record.scene : null;
      });
    });
  }

  // Rewrite the saves currently in the store, dropping verified scenes.
  // Re-reads the store: a save written since the migration snapshot (the
  // player started playing) keeps its progress and any unverified scenes.
  function stripStoredSaves(store) {
    let stripped = 0, remaining = 0;
    const stripSave = (save, runId) => {
      stripped += stripVerifiedPhotoScenes(save, verified, runId);
      remaining += photoSceneSlots(save?.state).length;
    };
    for (const key of ['forklift-state', 'forklift-endless-state']) {
      try {
        const text = store.getItem(key);
        if (!text) continue;
        const data = JSON.parse(text);
        const before = stripped;
        stripSave(data, data.state?.photoRunId || (key.includes('endless')
          ? `legacy:endless:null:${data.seed}` : `legacy:normal:${data.level}:${data.seed}`));
        if (stripped > before) store.setItem(key, JSON.stringify(data));
      } catch { /* unreadable or unwritable: leave it for normal handling */ }
    }
    try {
      const text = store.getItem('forklift-daily');
      const daily = text ? JSON.parse(text) : null;
      if (Array.isArray(daily)) {
        const before = stripped;
        for (const entry of daily) if (entry?.save) stripSave(entry.save,
          entry.save.state?.photoRunId || (entry.date ? `daily:${entry.date}` : undefined));
        if (stripped > before) store.setItem('forklift-daily', JSON.stringify(daily));
      }
    } catch { /* as above */ }
    try {
      for (let i = 0; i < (store.length || 0); i++) {
        const key = store.key?.(i);
        if (!/^forklift-daily-\d{4}-\d{2}-\d{2}$/.test(key || '')) continue;
        try {
          const data = JSON.parse(store.getItem(key));
          const before = stripped;
          stripSave(data, data.state?.photoRunId || `daily:${key.slice('forklift-daily-'.length)}`);
          if (stripped > before) store.setItem(key, JSON.stringify(data));
        } catch { /* as above */ }
      }
    } catch { /* store cannot be enumerated */ }
    return { stripped, remaining };
  }

  // Phase-3 migration, run at startup and safe to run again: import the
  // photos localStorage saves still hold (once, meta flag), archive any
  // scene a stored save carries that the archive cannot yet verify, then —
  // only for captures read back from IndexedDB — remove those scenes from
  // the stored saves. Existing archive photos are untouched; an unavailable
  // or failing archive leaves every scene where it was.
  function migrateSaved(store) {
    saveStore = store;
    const saved = extractSavedPhotoGames(store, now()); // snapshot before load code prunes saves
    return enqueue(async () => {
      const before = await readAll();
      rebuildVerified(before);
      const firstImport = !before.meta.importedV1;
      const resumable = saved.filter((entry) => entry.resumable);
      const protectRunIds = resumable.map(({ game }) => game.photoRunId);
      const protectPhotoIds = resumable.flatMap(({ game }) => referencedPhotoIds(game));
      let archived = 0;
      for (const { game, resumable: entryResumable } of saved) {
        const context = photoRunContext(game, now());
        const { photos } = await readAll();
        const existingById = new Map(photos.map((photo) => [photo.id, photo]));
        const entries = collectGamePhotos(game).filter(({ key, photo }) => {
          const existing = existingById.get(`${context.runId}\u0000${key}`);
          const exact = existing && existing.n === (finite(photo.n) ? photo.n : null)
            && Math.abs((existing.t || 0) - (photo.t || 0)) < 1e-9;
          if (exact && existing.scene && existing.sceneVersion === PHOTO_SCENE_VERSION && existing.preview
            && (!photo.scene || JSON.stringify(existing.scene) === JSON.stringify(photo.scene)))
            return false; // already archived and verified; nothing to redo
          if (existing && !exact && ((existing.t || 0) > (photo.t || 0)
            || (existing.t || 0) === (photo.t || 0) && (existing.n || 0) > (photo.n || 0)))
            return false; // the archive holds a newer retake; do not downgrade it
          // After the first import, only scenes still in a save (or a
          // record missing its scene/preview) need work; scene-less
          // metadata already imported stays as it is.
          return firstImport || !!photo.scene
            || (exact && !!existing.scene && !existing.preview);
        });
        if (!entries.length && !firstImport) continue;
        registered.set(context.runId, context.finishedAt);
        const result = await archiveEntries(context, entries, game, protectRunIds, protectPhotoIds, entryResumable);
        archived += result.records.length;
      }
      // Record the currently resumable runs for diagnostics; prune itself
      // re-reads the store every time and never trusts this list.
      await write({ meta: {
        ...(firstImport && before.persistent ? { importedV1: true } : {}),
        protectedRunIds: protectRunIds,
      } });
      await prune(null, protectRunIds, protectPhotoIds);
      const after = await readAll();
      rebuildVerified(after);
      const { stripped, remaining } = after.persistent
        ? stripStoredSaves(store) : { stripped: 0, remaining: null };
      try { await navigator.storage?.persist?.(); } catch { /* best effort */ }
      return {
        persistent: after.persistent, firstImport, archived, stripped,
        remainingScenes: remaining, verifiedSceneKeys: new Set(verified),
      };
    });
  }

  function list() {
    return enqueue(listNow).then((groups) => groups || []);
  }

  async function listNow() {
    // Retention runs on reel open too, not only on archive/startup:
    // exact last-two per mode, caps, and superseded stack purge, with
    // protection refreshed from the saves that exist right now.
    await prune();
    const { runs, photos, persistent } = await readAll();
    rebuildVerified({ persistent, photos });
    const grouped = runs.map((run) => ({
      run,
      photos: photos.filter((photo) => photo.runId === run.runId)
        .sort((a, b) => (a.t || 0) - (b.t || 0) || (a.capturedAt || 0) - (b.capturedAt || 0)),
    })).filter((group) => group.photos.length);
    const modeOrder = (mode) => PHOTO_MODES.indexOf(mode);
    return grouped.sort((a, b) =>
      modeOrder(a.run.mode) - modeOrder(b.run.mode)
      || (b.run.startedAt || 0) - (a.run.startedAt || 0));
  }

  // Whether the reel has anything to show, after retention. Async and
  // queued behind migration/archiving, so callers (the splash button) can
  // ask without delaying first paint; unavailable storage reads as empty.
  function hasPhotos() {
    return enqueue(async () => {
      await prune();
      const { photos } = await readAll();
      return photos.length > 0;
    }).then((found) => !!found);
  }

  return {
    archiveGame, reattachGame, migrateSaved, importSaved: migrateSaved, list, hasPhotos,
    prune: (protectRunId = null) => enqueue(() => prune(protectRunId)),
    get persistent() { return !memory; },
    get verifiedSceneKeys() { return new Set(verified); },
    get settled() { return queue; },
  };
}

// --- Rendering / saving ----------------------------------------------------

// A photo record back into the shape drawPhoto expects.
export const recordPhoto = (record) => ({ ...(record?.photo || {}), ...(record?.scene ? { scene: record.scene } : {}) });

const canvasBlob = (canvas, type, quality) => new Promise((resolve) => {
  try { canvas.toBlob((blob) => resolve(blob || null), type, quality); }
  catch { resolve(null); }
});

// 200px preview Blob (WebP, JPEG fallback) rendered from the frozen scene.
export async function makePhotoPreview(photo, createCanvas = () => document.createElement('canvas')) {
  const canvas = createCanvas();
  canvas.width = 200;
  canvas.height = 150 + Math.round(stripHeight(photo) / 2);
  drawPhoto(canvas.getContext('2d'), photo, 200, 150);
  return await canvasBlob(canvas, 'image/webp', 0.8) || await canvasBlob(canvas, 'image/jpeg', 0.82);
}

// Full-size export at 3x: 1200x900 picture, polaroid strip included or clean.
export async function renderPhotoExport(record, polaroid = true,
  createCanvas = () => document.createElement('canvas')) {
  const photo = recordPhoto(record);
  const canvas = createCanvas();
  canvas.width = 1200;
  canvas.height = polaroid ? 900 + Math.round(stripHeight(photo) * 3) : 900;
  const ctx = canvas.getContext('2d');
  if (polaroid) drawPhoto(ctx, photo, 1200, 900);
  else drawCleanPhoto(ctx, photo, 1200, 900);
  return canvasBlob(canvas, 'image/png');
}

export async function shareOrDownload(blob, filename, nav = globalThis.navigator, doc = globalThis.document) {
  if (!blob) return false;
  try {
    const file = new File([blob], filename, { type: blob.type || 'image/png' });
    if (nav?.canShare?.({ files: [file] }) && nav.share) {
      await nav.share({ files: [file], title: filename });
      return true;
    }
  } catch (err) {
    if (err?.name === 'AbortError') return true; // user closed the share sheet
  }
  const url = URL.createObjectURL(blob);
  const a = doc.createElement('a');
  a.href = url;
  a.download = filename;
  doc.body.append(a);
  a.click();
  a.remove();
  const timer = setTimeout(() => URL.revokeObjectURL(url), 4000);
  timer.unref?.(); // Node tests: do not hold the process for a browser revoke
  return true;
}

// Splash Photo reel button: hidden until the archive asynchronously
// confirms photos exist, so first paint never waits on IndexedDB and an
// empty or unavailable archive simply never shows it. Returns the check
// promise (resolves to visibility) for tests.
export function refreshSplashPhotoButton(button, archive) {
  if (!button) return Promise.resolve(false);
  button.hidden = true;
  return Promise.resolve()
    .then(() => archive.hasPhotos())
    .then((found) => { button.hidden = !found; return !!found; })
    .catch(() => { button.hidden = true; return false; });
}

// --- Reel UI ---------------------------------------------------------------
// Menu page: grouped thumbnail grid (current + previous run per mode), tap
// to enlarge, touch the enlarged photo's left/right side for the previous /
// next photo of the same run (wrapping around), save/share with or without
// the polaroid. Preview Blobs are the thumbnails and the fallback when a
// scene no longer renders.
export function createPhotoReel({ archive, elements, onOpen = null, onExit = null }) {
  const { grid, detail, detailCanvas, detailImage, detailTitle, status,
    savePolaroid, saveClean, back, topBack = null, prevPhoto = null, nextPhoto = null } = elements;
  let groups = [];
  let selected = null; // { run, record, photos } — photos is the run's sequence for prev/next
  let opener = null; // thumbnail that opened the detail, refocused on Back
  let objectUrls = [];

  const clearUrls = () => { objectUrls.forEach((url) => URL.revokeObjectURL(url)); objectUrls = []; };
  const previewUrl = (record) => {
    if (!record.preview) return null;
    const url = URL.createObjectURL(record.preview);
    objectUrls.push(url);
    return url;
  };

  function showDetail(run, record, photos = null, { focus = true, opener: nextOpener = null } = {}) {
    const sequence = photos?.length ? photos
      : groups.find((group) => group.run.runId === run.runId)?.photos || [record];
    selected = { run, record, photos: sequence };
    if (nextOpener) opener = nextOpener;
    grid.hidden = true;
    if (topBack) topBack.hidden = true;
    detail.hidden = false;
    const index = sequence.indexOf(record);
    detailTitle.textContent = `${runLabel(run)} — ${photoLabel(record)}`
      + (sequence.length > 1 && index >= 0 ? ` · ${index + 1} / ${sequence.length}` : '');
    if (prevPhoto) prevPhoto.hidden = sequence.length < 2;
    if (nextPhoto) nextPhoto.hidden = sequence.length < 2;
    let rendered = false;
    if (record.sceneVersion === PHOTO_SCENE_VERSION) {
      try {
        const photo = recordPhoto(record);
        detailCanvas.width = 800;
        detailCanvas.height = 600 + Math.round(stripHeight(photo) * 2);
        drawPhoto(detailCanvas.getContext('2d'), photo, 800, 600);
        rendered = true;
      } catch { rendered = false; }
    }
    detailCanvas.hidden = !rendered;
    const url = rendered ? null : previewUrl(record);
    detailImage.hidden = !url;
    if (url) detailImage.src = url;
    status.textContent = rendered || url ? '' : 'This photo can no longer be rendered.';
    if (focus) back.focus?.();
  }

  // Back from an enlarged photo returns to the reel grid (refocusing the
  // thumbnail that opened it); Back from the grid leaves the reel. Returns
  // whether it consumed the Back, so Escape/gamepad Back can do the same.
  function handleBack() {
    if (detail.hidden) return false;
    detail.hidden = true;
    grid.hidden = false;
    if (topBack) topBack.hidden = false;
    selected = null;
    status.textContent = '';
    (opener?.isConnected === false ? topBack || back : opener || topBack || back)?.focus?.();
    opener = null;
    return true;
  }

  // Previous/next photo of the same run, wrapping at both ends. Focus stays
  // where it is (on the side button just touched, say) instead of jumping.
  function step(dir) {
    if (!selected || selected.photos.length < 2) return false;
    const { run, record, photos } = selected;
    const index = photos.indexOf(record);
    const next = photos[(index + dir + photos.length) % photos.length];
    showDetail(run, next, photos, { focus: false });
    return true;
  }

  async function refresh() {
    status.textContent = 'Loading photos…';
    detail.hidden = true;
    grid.hidden = false;
    if (topBack) topBack.hidden = false;
    selected = null;
    opener = null;
    try { groups = await archive.list(); }
    catch { groups = []; }
    clearUrls();
    grid.replaceChildren();
    if (!groups.length) {
      const empty = document.createElement('p');
      empty.className = 'photo-reel-empty';
      empty.textContent = 'No photos yet. The inspector’s pictures will collect here.';
      grid.append(empty);
      status.textContent = archive.persistent ? '' : 'Photo storage is unavailable here; showing this session only.';
      return;
    }
    for (const { run, photos } of groups) {
      const heading = document.createElement('h4');
      heading.textContent = runLabel(run);
      grid.append(heading);
      const times = document.createElement('p');
      times.className = 'photo-reel-run-times';
      times.textContent = photoRunTimeLabel(run);
      grid.append(times);
      const row = document.createElement('div');
      row.className = 'photo-reel-grid';
      for (const record of photos) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'photo-reel-thumb';
        button.setAttribute('aria-label', `${runLabel(run)}: ${photoLabel(record)}`);
        const url = previewUrl(record);
        if (url) {
          const img = document.createElement('img');
          img.src = url;
          img.alt = '';
          img.loading = 'lazy';
          button.append(img);
        } else {
          const canvas = document.createElement('canvas');
          canvas.width = 200;
          canvas.height = 150 + Math.round(stripHeight(recordPhoto(record)) / 2);
          try { drawPhoto(canvas.getContext('2d'), recordPhoto(record), 200, 150); } catch { /* blank thumb */ }
          button.append(canvas);
        }
        const label = document.createElement('span');
        label.textContent = record.kind === 'truck' ? 'Truck' : record.kind === 'area' ? 'Area' : 'Stack';
        button.append(label);
        button.addEventListener('click', () => showDetail(run, record, photos, { opener: button }));
        row.append(button);
      }
      grid.append(row);
    }
    status.textContent = archive.persistent ? '' : 'Photo storage is unavailable here; showing this session only.';
    onOpen?.(groups);
  }

  const save = async (polaroid) => {
    if (!selected) return;
    status.textContent = 'Preparing image…';
    try {
      let blob = null;
      if (selected.record.sceneVersion === PHOTO_SCENE_VERSION) {
        blob = await renderPhotoExport(selected.record, polaroid);
      }
      if (!blob && selected.record.preview) {
        // Scene drift fallback: the preview is the souvenir. Clean export
        // crops the polaroid strip off the preview's picture area.
        blob = polaroid ? selected.record.preview : await cropPreviewClean(selected.record.preview);
      }
      const filename = photoFilename(selected.run, selected.record, polaroid);
      status.textContent = await shareOrDownload(blob, filename) ? '' : 'Could not save this photo.';
    } catch {
      status.textContent = 'Could not save this photo.';
    }
  };

  prevPhoto?.addEventListener('click', () => step(-1));
  nextPhoto?.addEventListener('click', () => step(1));
  detail.addEventListener?.('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (step(e.key === 'ArrowLeft' ? -1 : 1)) { e.preventDefault(); e.stopPropagation(); }
  });
  savePolaroid.addEventListener('click', () => save(true));
  saveClean.addEventListener('click', () => save(false));
  back.addEventListener('click', () => { if (!handleBack()) onExit?.(); });

  return { refresh, showDetail, step, handleBack, get groups() { return groups; }, get selected() { return selected; } };
}

async function cropPreviewClean(preview) {
  const bitmap = await createImageBitmap(preview);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = Math.round(bitmap.width * 0.75);
  canvas.getContext('2d').drawImage(bitmap, 0, 0);
  bitmap.close?.();
  return canvasBlob(canvas, 'image/png');
}
