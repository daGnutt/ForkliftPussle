import { drawPhoto, drawCleanPhoto, stripHeight } from './photo.js';

// Photo reel: a local archive of inspector photos, separate from gameplay
// state. Gameplay photos stay in `game.inspections` (popups, recall, scoring
// and multiplayer read them synchronously); this module write-through copies
// each capture into IndexedDB with a small preview Blob, the frozen scene and
// metadata, retaining the current and previous run per mode. Nothing here is
// synchronised: every client archives the photos it already holds locally.
// Phase 3 (stripping scenes from localStorage saves) is deliberately not
// done: saves keep their scenes exactly as before.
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
export function ensurePhotoRun(game, { fresh = false, now = Date.now(), random = Math.random } = {}) {
  if (!game) return null;
  const mode = photoRunMode(game);
  if (fresh || typeof game.photoRunId !== 'string' || !game.photoRunId) {
    game.photoRunId = mode === 'daily' && game.daily
      ? `daily:${game.daily}` : mintPhotoRunId(mode, now, random);
    game.photoRunStartedAt = now;
  } else if (!finite(game.photoRunStartedAt)) {
    game.photoRunStartedAt = now;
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
    finishedAt: game.status === 'won' || game.status === 'over' ? now : null,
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
  return (photos || []).filter((photo) => photo?.kind === 'stack' && areas.some((area) =>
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
  const add = (key, kind, photo) => {
    if (!photo || typeof photo !== 'object') return;
    const old = byKey.get(key);
    if (!old || (photo.scene && !old.photo.scene) || (photo.n || 0) > (old.photo.n || 0))
      byKey.set(key, { key, kind, photo });
  };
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
    id: entry.key, runId: '', key: entry.key, kind: entry.kind,
    t: entry.photo.t || 0, photo: entry.photo,
  }))));
  return entries.filter((entry) => !superseded.has(entry.key))
    .sort((a, b) => (a.photo.t || 0) - (b.photo.t || 0) || (a.photo.n || 0) - (b.photo.n || 0));
}

export function photoRecordBytes(record) {
  if (!record) return 0;
  let bytes = record.preview?.size || 0;
  try { bytes += JSON.stringify(record.photo || {}).length; } catch { /* unserialisable metadata counts as preview only */ }
  try { if (record.scene) bytes += JSON.stringify(record.scene).length; } catch { /* as above */ }
  return bytes;
}

// Retention plan: keep the newest PHOTO_RUNS_PER_MODE runs per mode (the run
// being archived is always kept), cap photos per run, then enforce the total
// byte cap by dropping oldest previous runs, then oldest photos. Pure, so
// the policy is testable without IndexedDB.
export function retentionPlan(runs, photos, { protectRunId = null, runsPerMode = PHOTO_RUNS_PER_MODE,
  maxPerRun = PHOTO_MAX_PER_RUN, maxBytes = PHOTO_MAX_BYTES } = {}) {
  const byMode = new Map();
  for (const run of runs) {
    if (!byMode.has(run.mode)) byMode.set(run.mode, []);
    byMode.get(run.mode).push(run);
  }
  const keepRuns = new Set();
  for (const list of byMode.values()) {
    list.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
    list.slice(0, runsPerMode).forEach((run) => keepRuns.add(run.runId));
  }
  if (protectRunId) keepRuns.add(protectRunId);
  const deleteRuns = runs.filter((run) => !keepRuns.has(run.runId)).map((run) => run.runId);
  const deleteRunSet = new Set(deleteRuns);
  let kept = photos.filter((photo) => !deleteRunSet.has(photo.runId));
  const deletePhotos = new Set(photos.filter((photo) => deleteRunSet.has(photo.runId)).map((photo) => photo.id));

  const byRun = new Map();
  for (const photo of kept) {
    if (!byRun.has(photo.runId)) byRun.set(photo.runId, []);
    byRun.get(photo.runId).push(photo);
  }
  for (const list of byRun.values()) {
    list.sort((a, b) => (a.t || 0) - (b.t || 0) || (a.capturedAt || 0) - (b.capturedAt || 0));
    while (list.length > maxPerRun) deletePhotos.add(list.shift().id);
  }
  kept = kept.filter((photo) => !deletePhotos.has(photo.id));

  let bytes = kept.reduce((sum, photo) => sum + photoRecordBytes(photo), 0);
  if (bytes > maxBytes) {
    const newestPerMode = new Set([...byMode.values()].map((list) => list[0]?.runId));
    const previousRuns = runs.filter((run) => keepRuns.has(run.runId)
      && run.runId !== protectRunId && !newestPerMode.has(run.runId))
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
    const oldest = [...kept].sort((a, b) =>
      (a.runId === protectRunId) - (b.runId === protectRunId)
      || (a.capturedAt || 0) - (b.capturedAt || 0) || (a.t || 0) - (b.t || 0));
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
// on first open: normal, endless and the retained daily records. Scenes the
// storage slimming already stripped import scene-less and re-render from the
// synthetic room; nothing is deleted from localStorage.
export function extractSavedPhotoGames(store) {
  const out = [];
  const add = (save, mode, dailyDate = null) => {
    const state = save?.state;
    if (!state?.inspections) return;
    const level = finite(save.level) ? save.level : mode === 'daily' ? 22 : null;
    const seed = finite(save.seed) ? save.seed : null;
    out.push({
      game: {
        level, seed, hard: !!save.hard, daily: dailyDate, endless: mode === 'endless' ? {} : null,
        status: state.status, inspections: state.inspections, photo: state.photo || null,
        photoRunId: typeof state.photoRunId === 'string' && state.photoRunId ? state.photoRunId
          : mode === 'daily' && dailyDate ? `daily:${dailyDate}` : `legacy:${mode}:${level}:${seed}`,
        photoRunStartedAt: finite(state.photoRunStartedAt) ? state.photoRunStartedAt : 0,
      },
      imported: true,
    });
  };
  try { add(JSON.parse(store.getItem('forklift-state')), 'normal'); } catch { /* unreadable save: skip */ }
  try { add(JSON.parse(store.getItem('forklift-endless-state')), 'endless'); } catch { /* as above */ }
  try {
    const daily = JSON.parse(store.getItem('forklift-daily'));
    if (Array.isArray(daily)) for (const entry of daily) add(entry?.save, 'daily', entry?.date || null);
  } catch { /* as above */ }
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
// run through one queue off the frame loop: a failed archive write loses a
// souvenir, never progress, and never throws into gameplay.
export function createPhotoArchive({ indexedDB = globalThis.indexedDB, dbName = PHOTO_DB_NAME,
  now = () => Date.now(), makePreview = null, synthesizeScene = null } = {}) {
  let dbPromise = null;
  let memory = null; // { runs: Map, photos: Map, meta: Map } when IndexedDB is unavailable
  let queue = Promise.resolve();
  const seen = new Map(); // photo id -> signature last archived this session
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
      runs: [...memory.runs.values()], photos: [...memory.photos.values()],
      meta: Object.fromEntries(memory.meta),
    };
    const tx = db.transaction(['runs', 'photos', 'meta'], 'readonly');
    const [runs, photos, meta] = await Promise.all([
      requestDone(tx.objectStore('runs').getAll()),
      requestDone(tx.objectStore('photos').getAll()),
      requestDone(tx.objectStore('meta').getAll()),
    ]);
    return { runs, photos, meta: Object.fromEntries(meta.map((entry) => [entry.key, entry.value])) };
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
      return;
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
  }

  const enqueue = (job) => {
    queue = queue.then(job, job).catch(() => { /* archive failures stay silent */ });
    return queue;
  };

  async function prune(protectRunId = null) {
    const { runs, photos } = await readAll();
    const plan = retentionPlan(runs, photos, { protectRunId });
    // Stack photos an area photo later replaced never reach the end
    // gallery; purge ones archived before the area picture existed (or
    // before this rule did) from existing archives too.
    plan.deletePhotos = [...new Set([...plan.deletePhotos, ...supersededStackPhotoIds(photos)])];
    if (plan.deleteRuns.length || plan.deletePhotos.length) await write(plan);
    return plan;
  }

  // One archive record for a capture. A perfect stack photo's inspections
  // entry is a scene-less verdict stub (the scene lives only on the popup
  // picture), so re-archiving the stub must never downgrade a stored scene
  // to the synthetic room: keep the existing scene/preview for the same
  // capture, or re-synthesise from the stack still standing on its zone
  // (what the end gallery does) when no scene was ever stored.
  async function buildRecord(context, { key, kind, photo }, existing, game = null) {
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
      photo: metadata, scene: scene ? clone(scene) : null,
      sceneVersion: PHOTO_SCENE_VERSION, preview, capturedAt: now(),
    };
  }

  // Archive every new/changed photo of a game. Changed means a retake under
  // the same key, or a scene arriving late (guest scene chunks). The photo
  // is cloned synchronously; preview rendering happens in the queue.
  function archiveGame(game, { imported = false } = {}) {
    if (!game) return queue;
    const context = photoRunContext(game, now());
    const entries = collectGamePhotos(game).map(({ key, kind, photo }) => {
      const id = `${context.runId}\u0000${key}`;
      const signature = `${photo.n}:${photo.t}:${photo.scene ? 1 : 0}:${photo.caption || ''}:${photo.ok ? 1 : 0}`;
      return { id, key, kind, signature, photo: clone(photo) };
    }).filter((entry) => seen.get(entry.id) !== entry.signature);
    const register = game.started || entries.length > 0 || imported;
    if (!register && !entries.length) return queue;
    if (!entries.length && registered.has(context.runId)
      && registered.get(context.runId) === context.finishedAt) return queue;
    registered.set(context.runId, context.finishedAt);
    for (const entry of entries) seen.set(entry.id, entry.signature);
    return enqueue(async () => {
      const { runs, photos } = await readAll();
      const existingById = new Map(photos.map((photo) => [photo.id, photo]));
      const records = [];
      for (const entry of entries)
        records.push(await buildRecord(context, entry, existingById.get(entry.id), game));
      const oldRun = runs.find((run) => run.runId === context.runId);
      const combined = [...photos.filter((photo) => !records.some((record) => record.id === photo.id)), ...records];
      const superseded = new Set(supersededStackPhotoIds(combined));
      const photoCount = combined.filter((photo) =>
        photo.runId === context.runId && !superseded.has(photo.id)).length;
      const run = {
        ...oldRun, ...context,
        startedAt: oldRun?.startedAt || context.startedAt || now(),
        finishedAt: context.finishedAt || oldRun?.finishedAt || null,
        photoCount,
      };
      await write({ runs: [run], photos: records });
      await prune(context.runId);
    });
  }

  // First-open import of photos still held by localStorage saves. Runs once
  // per archive (meta flag); importing is keyed, so a current run already
  // archived write-through merges instead of duplicating.
  function importSaved(store) {
    return enqueue(async () => {
      const { meta } = await readAll();
      if (meta.importedV1) return;
      for (const { game } of extractSavedPhotoGames(store)) {
        // Bypass the session signature cache: these may predate this session.
        const context = photoRunContext(game, now());
        const entries = collectGamePhotos(game);
        const { runs, photos } = await readAll();
        const existingById = new Map(photos.map((photo) => [photo.id, photo]));
        const records = [];
        for (const entry of entries)
          records.push(await buildRecord(context, entry,
            existingById.get(`${context.runId}\u0000${entry.key}`)));
        const oldRun = runs.find((run) => run.runId === context.runId);
        const combined = [...photos.filter((photo) => !records.some((record) => record.id === photo.id)), ...records];
        const superseded = new Set(supersededStackPhotoIds(combined));
        const photoCount = combined.filter((photo) =>
          photo.runId === context.runId && !superseded.has(photo.id)).length;
        registered.set(context.runId, context.finishedAt);
        await write({
          runs: [{ ...oldRun, ...context, startedAt: oldRun?.startedAt || context.startedAt || 0, photoCount }],
          photos: records,
        });
      }
      await write({ meta: { importedV1: true } });
      await prune();
      try { await navigator.storage?.persist?.(); } catch { /* best effort */ }
    });
  }

  async function list() {
    await queue;
    // Existing archives clean themselves on reel open: stack photos an
    // area photo replaced are deleted, not merely hidden.
    let { runs, photos } = await readAll();
    const superseded = supersededStackPhotoIds(photos);
    if (superseded.length) {
      const gone = new Set(superseded);
      photos = photos.filter((photo) => !gone.has(photo.id));
      runs = runs.map((run) => ({ ...run,
        photoCount: photos.filter((photo) => photo.runId === run.runId).length }));
      await write({ runs, deletePhotos: superseded });
    }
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

  return {
    archiveGame, importSaved, list, prune,
    get persistent() { return !memory; },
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
