import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createPhotoArchive, createPhotoReel, collectGamePhotos, ensurePhotoRun, extractSavedPhotoGames,
  photoFilename, photoRunTimeLabel, referencedPhotoIds, refreshSplashPhotoButton, retentionPlan, renderPhotoExport,
  shareOrDownload, supersededStackPhotoIds,
} from '../js/photoreel.js';

// Minimal IndexedDB fake: enough of open/upgrade/transaction/store/index for
// the archive, with async requests like the real thing.
function fakeIndexedDB() {
  const databases = new Map();
  const request = (produce) => {
    const req = {};
    queueMicrotask(() => {
      try { req.result = produce(); req.onsuccess?.(); }
      catch (err) { req.error = err; req.onerror?.(); }
    });
    return req;
  };
  return {
    databases,
    open(name) {
      const req = {};
      queueMicrotask(() => {
        let db = databases.get(name);
        const fresh = !db;
        if (fresh) {
          db = { stores: new Map() };
          databases.set(name, db);
        }
        const facade = {
          objectStoreNames: { contains: (store) => db.stores.has(store) },
          createObjectStore(store, { keyPath }) {
            const data = { keyPath, rows: new Map(), indexes: new Map() };
            db.stores.set(store, data);
            return { createIndex: (index, field) => data.indexes.set(index, field) };
          },
          transaction(names) {
            const tx = {
              objectStore(store) {
                const data = db.stores.get(store);
                return {
                  put: (row) => { data.rows.set(row[data.keyPath], row); },
                  delete: (key) => { data.rows.delete(key); },
                  getAll: () => request(() => [...data.rows.values()]),
                  index: (index) => ({
                    getAllKeys: (value) => request(() => [...data.rows.values()]
                      .filter((row) => row[data.indexes.get(index)] === value)
                      .map((row) => row[data.keyPath])),
                  }),
                };
              },
            };
            setTimeout(() => tx.oncomplete?.(), 0);
            return tx;
          },
        };
        req.result = facade;
        if (fresh) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
}

const photo = (n, t, extra = {}) => ({
  n, t, ok: true, layers: [1], rots: [0], offs: [{ x: 0, y: 0 }],
  pens: [{ crash: 0, sq: 0 }], view: 0, dist: 2, ...extra,
});
const gameWith = (runId, photos, extra = {}) => ({
  level: 144, seed: 0, hard: true, status: 'play', started: true, clock: 100,
  photoRunId: runId, photoRunStartedAt: extra.startedAt ?? 1000,
  inspections: { photos, areaPhotos: {}, truckPhotos: [] }, photo: null, ...extra.game,
});

{ // run identity: fresh mints, resume keeps, daily is deterministic
  const g = { level: 5, seed: 0, hard: true };
  const first = ensurePhotoRun(g, { fresh: true, now: 100, random: () => 0.5 });
  assert.equal(ensurePhotoRun(g, { now: 200 }), first, 'resume keeps the stored run id');
  assert.notEqual(ensurePhotoRun(g, { fresh: true, now: 200, random: () => 0.25 }), first,
    'a fresh level mints a new run id');
  const daily = { level: 22, seed: 20261230, hard: true, daily: '2026-12-30' };
  assert.equal(ensurePhotoRun(daily, { fresh: true }), 'daily:2026-12-30');
  assert.equal(ensurePhotoRun(daily), 'daily:2026-12-30', 'daily resume lands in the same run');
  // A resumed save from before photoRunId gets the same legacy id migration
  // assigned it, so its migrated scenes reattach instead of orphaning.
  assert.equal(ensurePhotoRun({ level: 144, seed: 7, hard: true }), 'legacy:normal:144:7');
  assert.equal(ensurePhotoRun({ level: 0, seed: 7, hard: true, endless: {} }), 'legacy:endless:null:7');
  const legacy = { level: 144, seed: 7, hard: true };
  ensurePhotoRun(legacy, { now: 123456 });
  assert.equal(legacy.photoRunStartedAtKnown, false,
    'a legacy resume does not claim migration time as its start');
  const freshRun = { level: 145, seed: 7, hard: true };
  ensurePhotoRun(freshRun, { fresh: true, now: 123456, random: () => 0.5 });
  assert.equal(freshRun.photoRunStartedAtKnown, true, 'a fresh run knows its start');
}

{ // collection: perfect stack scene comes from game.photo, keys match net code
  const stub = photo(3, 30);
  const latest = photo(3, 30, { scene: { state: {} }, at: { x: 1, y: 1 } });
  const game = gameWith('normal:1:a', { '1,1': stub });
  game.inspections.areaPhotos = { 'area-key': photo(4, 40, { areaKey: 'area-key', scene: { state: {} } }) };
  game.inspections.truckPhotos = [photo(5, 50, { truckPhoto: true, caption: 'WE POSED.', scene: { state: {} } })];
  game.photo = latest;
  const entries = collectGamePhotos(game);
  assert.deepEqual(entries.map((e) => [e.key, e.kind]),
    [['1,1', 'stack'], ['area:area-key', 'area'], ['truck:5:50', 'truck']]);
  assert.equal(entries[0].photo, latest, 'the scene-bearing latest picture wins over its stub');
}

{ // retention: current + previous per mode, per-run cap, byte cap
  const runs = [
    { runId: 'n1', mode: 'normal', startedAt: 1 }, { runId: 'n2', mode: 'normal', startedAt: 2 },
    { runId: 'n3', mode: 'normal', startedAt: 3 }, { runId: 'd1', mode: 'daily', startedAt: 1 },
    { runId: 'd2', mode: 'daily', startedAt: 2 }, { runId: 'e1', mode: 'endless', startedAt: 1 },
  ];
  const photos = runs.flatMap((run) => [0, 1, 2].map((i) => ({
    id: `${run.runId}:${i}`, runId: run.runId, t: i, capturedAt: i, photo: {}, preview: { size: 10 },
  })));
  const plan = retentionPlan(runs, photos, { protectRunId: 'n3', maxPerRun: 2, maxBytes: 1000,
    referencedPhotoIds: ['n3:0'] });
  assert.deepEqual(plan.deleteRuns, ['n1'], 'only the oldest normal run goes; daily/endless untouched');
  assert.ok(!plan.deletePhotos.includes('n3:0'),
    'per-run cap never deletes a save-referenced photo, even in the protected run');
  assert.ok(plan.deletePhotos.includes('n3:1'),
    'per-run cap binds the protected run too, deleting its oldest archive-only photo');
  assert.ok(plan.deletePhotos.includes('n2:0'), 'per-run cap drops the oldest archive-only photo');
  // A resumable save counts as one of the last two: protecting the oldest
  // normal run evicts the middle one instead of keeping three.
  const resumablePlan = retentionPlan(runs, photos, { protectRunIds: ['n1'], maxPerRun: 64, maxBytes: 1000 });
  assert.deepEqual(resumablePlan.deleteRuns, ['n2'],
    'resumable run counts toward the last two, not on top of them');
  const bytePlan = retentionPlan(runs.slice(1), photos.filter((p) => p.runId !== 'n1'),
    { protectRunId: 'n3', maxPerRun: 64, maxBytes: 25 });
  assert.ok(bytePlan.deleteRuns.includes('n2'), 'byte cap drops the previous run before current photos');
  // Byte cap deletes oldest archive-only photos, never referenced ones,
  // and does not drop a previous run whole if a referenced photo lives there.
  const byteRefPlan = retentionPlan(runs.slice(1), photos.filter((p) => p.runId !== 'n1'),
    { protectRunId: 'n3', maxPerRun: 64, maxBytes: 25, referencedPhotoIds: ['n2:0', 'n3:0'] });
  assert.ok(!byteRefPlan.deleteRuns.includes('n2'), 'byte cap keeps a run holding a referenced photo');
  assert.ok(!byteRefPlan.deletePhotos.includes('n2:0') && !byteRefPlan.deletePhotos.includes('n3:0'),
    'byte cap never deletes referenced photos');
  assert.ok(byteRefPlan.deletePhotos.includes('n2:1'), 'byte cap deletes oldest archive-only photos');
}

{ // memory fallback: write-through, retake overwrite, late scene, retention
  let now = 1000;
  const archive = createPhotoArchive({
    indexedDB: null, now: () => now,
    makePreview: async () => new Blob(['preview'], { type: 'image/webp' }),
  });
  const g1 = gameWith('normal:1:a', { '1,1': photo(1, 10, { scene: { state: { a: 1 } } }) }, { startedAt: 100 });
  await archive.archiveGame(g1);
  let groups = await archive.list();
  assert.equal(groups.length, 1);
  assert.equal(groups[0].photos.length, 1);
  assert.equal(groups[0].photos[0].preview.type, 'image/webp', 'preview Blob stored');
  assert.deepEqual(groups[0].photos[0].scene, { state: { a: 1 } }, 'scene stored beside metadata');
  assert.equal(archive.persistent, false, 'memory fallback reports itself');

  // Retake under the same key overwrites; a scene arriving late updates.
  g1.inspections.photos['1,1'] = photo(2, 20);
  await archive.archiveGame(g1);
  groups = await archive.list();
  assert.equal(groups[0].photos.length, 1, 'retake overwrites, not duplicates');
  assert.equal(groups[0].photos[0].scene, null);
  g1.inspections.photos['1,1'].scene = { state: { late: true } };
  await archive.archiveGame(g1);
  groups = await archive.list();
  assert.deepEqual(groups[0].photos[0].scene, { state: { late: true } }, 'late guest scene updates the record');

  // Two newer normal runs evict the first; a daily run does not.
  now = 2000;
  await archive.archiveGame(gameWith('normal:2:b', { '1,1': photo(1, 10) }, { startedAt: 200 }));
  const daily = gameWith('daily:2026-12-30', { '1,1': photo(1, 10) }, { startedAt: 300 });
  daily.daily = '2026-12-30';
  await archive.archiveGame(daily);
  await archive.archiveGame(gameWith('normal:3:c', { '1,1': photo(1, 10) }, { startedAt: 400 }));
  groups = await archive.list();
  assert.deepEqual(groups.map((g) => g.run.runId).sort(),
    ['daily:2026-12-30', 'normal:2:b', 'normal:3:c'],
    'current + previous per mode; daily does not evict normal');
}

{ // per-frame archiveGame: unchanged photos are not cloned again
  let serialised = 0;
  const scene = { state: { a: 1 }, toJSON() { serialised++; return { state: this.state }; } };
  const archive = createPhotoArchive({
    indexedDB: null,
    makePreview: async () => new Blob(['preview'], { type: 'image/webp' }),
  });
  const game = gameWith('normal:1:a', { '1,1': photo(1, 10, { scene }) }, { startedAt: 100 });
  await archive.archiveGame(game);
  assert.ok(serialised > 0, 'a new photo is cloned for the archive queue');
  serialised = 0;
  await archive.archiveGame(game);
  await archive.archiveGame(game);
  assert.equal(serialised, 0,
    'repeat calls filter by signature before cloning: idle frames clone nothing');
  game.inspections.photos['1,1'].caption = 'CHANGED.';
  await archive.archiveGame(game);
  assert.ok(serialised > 0, 'a changed photo is cloned and re-archived');
  const groups = await archive.list();
  assert.equal(groups[0].photos[0].caption, 'CHANGED.', 'the change lands in the archive');
}

{ // IndexedDB: persists across instances, import runs once
  const idb = fakeIndexedDB();
  const makePreview = async () => new Blob(['p'], { type: 'image/webp' });
  const first = createPhotoArchive({ indexedDB: idb, dbName: 'test-photos', makePreview });
  await first.archiveGame(gameWith('normal:1:a', { '1,1': photo(1, 10, { scene: { state: {} } }) }));
  const second = createPhotoArchive({ indexedDB: idb, dbName: 'test-photos', makePreview });
  const groups = await second.list();
  assert.equal(groups[0].photos.length, 1, 'a new archive instance reads the stored reel');
  assert.equal(second.persistent, true);

  const store = {
    data: new Map([
      ['forklift-state', JSON.stringify({
        level: 9, seed: 0, hard: true,
        state: { status: 'play', inspections: { photos: { '2,2': photo(7, 70, { scene: { state: {} } }) }, areaPhotos: {}, truckPhotos: [] } },
      })],
      ['forklift-daily', JSON.stringify([{
        date: '2026-12-29',
        save: { level: 22, seed: 20261229, hard: true, state: { status: 'won', inspections: { photos: {}, areaPhotos: {}, truckPhotos: [photo(8, 80, { truckPhoto: true, caption: 'X.' })] } } },
      }])],
    ]),
    getItem(key) { return this.data.get(key) ?? null; },
  };
  assert.equal(extractSavedPhotoGames(store).length, 2, 'normal + daily saves extracted');
  const importing = createPhotoArchive({ indexedDB: idb, dbName: 'test-import', makePreview });
  await importing.importSaved(store);
  let imported = await importing.list();
  assert.deepEqual(imported.map((g) => g.run.runId).sort(), ['daily:2026-12-29', 'legacy:normal:9:0']);
  store.data.set('forklift-state', JSON.stringify({
    level: 10, seed: 0, hard: true,
    state: { status: 'play', inspections: { photos: { '3,3': photo(9, 90) }, areaPhotos: {}, truckPhotos: [] } },
  }));
  await importing.importSaved(store);
  imported = await importing.list();
  assert.equal(imported.length, 2, 'import is once-only; later saves are not re-imported');
}


{ // superseded stack photos: area photo replaces them, newer retake survives
  const area = photo(9, 90, { areaKey: 'area-key', scene: { state: {} },
    stackSigs: { '1,1,0': 'sig-a', '2,1,0': 'sig-b' } });
  const game = gameWith('normal:1:a', {
    '1,1,0': photo(3, 30), // perfect stub, grouped under the area photo
    '2,1,0': photo(12, 120, { ok: false, scene: { state: {} } }), // retaken after it failed
    '3,1,0': photo(4, 40), // genuine gallery stack photo, no area covers it
  });
  game.inspections.areaPhotos = { 'area-key': area };
  assert.deepEqual(collectGamePhotos(game).map((e) => [e.key, e.kind]),
    [['3,1,0', 'stack'], ['area:area-key', 'area'], ['2,1,0', 'stack']],
    'stack photo replaced by the zone photo is not collected; genuine and newer survive');
  assert.deepEqual(supersededStackPhotoIds([
    { id: 'r\0' + '1,1,0', runId: 'r', key: '1,1,0', kind: 'stack', t: 30, photo: {} },
    { id: 'r\0area:k', runId: 'r', key: 'area:k', kind: 'area', t: 90,
      photo: { stackSigs: { '1,1,0': 'sig-a' } } },
    { id: 'x\0' + '1,1,0', runId: 'x', key: '1,1,0', kind: 'stack', t: 30, photo: {} },
  ]), ['r\0' + '1,1,0'], 'purge rule is per run');
}

{ // archive: area arrival purges the stack photo; stub never downgrades scene
  const previews = [];
  const archive = createPhotoArchive({
    indexedDB: null,
    makePreview: async (photo) => {
      const blob = new Blob([photo.scene ? 'scene' : 'bland'], { type: 'image/webp' });
      previews.push(blob);
      return blob;
    },
    synthesizeScene: (game, key) => key === '3,1,0' ? { state: { synth: true } } : null,
  });
  const game = gameWith('normal:1:a', {
    '1,1,0': photo(3, 30), '3,1,0': photo(4, 40),
  });
  game.photo = photo(3, 30, { scene: { state: { real: true } }, at: { x: 1, y: 1 } });
  await archive.archiveGame(game);
  let groups = await archive.list();
  assert.deepEqual(groups[0].photos.map((r) => [r.key, !!r.scene]),
    [['1,1,0', true], ['3,1,0', true]],
    'latest picture scene archived; genuine perfect stack scene re-synthesised');
  assert.equal(await groups[0].photos[1].preview.text(), 'scene',
    'preview renders from the synthesised scene, not the synthetic room');

  // The popup picture moves on: only the scene-less stub remains in
  // inspections. Re-archiving it must not overwrite scene or preview.
  game.photo = photo(5, 50, { truckPhoto: true, caption: 'WE POSED.', scene: { state: {} } });
  game.inspections.truckPhotos = [game.photo];
  await archive.archiveGame(game);
  groups = await archive.list();
  const stack = groups[0].photos.find((r) => r.key === '1,1,0');
  assert.deepEqual(stack.scene, { state: { real: true } }, 'stub re-archive keeps the stored scene');
  assert.equal(await stack.preview.text(), 'scene', 'stub re-archive keeps the stored preview');

  // The zone photo arrives later and replaces the grouped stack photo.
  game.inspections.areaPhotos = { 'area-key': photo(9, 90, {
    areaKey: 'area-key', scene: { state: {} }, stackSigs: { '1,1,0': 'sig-a' } }) };
  await archive.archiveGame(game);
  groups = await archive.list();
  assert.deepEqual(groups[0].photos.map((r) => r.key),
    ['3,1,0', 'truck:5:50', 'area:area-key'],
    'replaced stack photo purged; genuine stack, truck and area photos remain');
}

{ // existing archive: list() purges superseded stack photos already stored
  const idb = fakeIndexedDB();
  const archive = createPhotoArchive({ indexedDB: idb, dbName: 'test-purge',
    makePreview: async () => new Blob(['p'], { type: 'image/webp' }) });
  await archive.archiveGame(gameWith('normal:1:a', { '1,1,0': photo(3, 30), '3,1,0': photo(4, 40) }));
  const rows = idb.databases.get('test-purge').stores.get('photos').rows;
  rows.set('normal:1:a\0area:area-key', {
    id: 'normal:1:a\0area:area-key', runId: 'normal:1:a', key: 'area:area-key', kind: 'area',
    n: 9, t: 90, ok: true, caption: null, score: null,
    photo: { stackSigs: { '1,1,0': 'sig-a' } }, scene: { state: {} },
    sceneVersion: 1, preview: null, capturedAt: 1,
  });
  const groups = await archive.list();
  assert.deepEqual(groups[0].photos.map((r) => r.key), ['3,1,0', 'area:area-key'],
    'reel open deletes the replaced stack photo from an existing archive');
  assert.equal(rows.has('normal:1:a\0' + '1,1,0'), false, 'purged record is gone from storage');
}

{ // export dimensions and filenames; share sheet preferred, download fallback
  const record = { kind: 'truck', n: 5, photo: photo(5, 50, { caption: 'WE POSED. THE TRUCK PRETENDED NOT TO NOTICE.' }) };
  const canvases = [];
  const createCanvas = () => {
    const canvas = {
      width: 0, height: 0,
      getContext: () => new Proxy({}, {
        get: (target, key) => key === 'measureText' ? () => ({ width: 100 }) : () => {},
        set: () => true,
      }),
      toBlob: (done, type) => done(new Blob(['png'], { type })),
    };
    canvases.push(canvas);
    return canvas;
  };
  const polaroid = await renderPhotoExport(record, true, createCanvas);
  assert.equal(canvases[0].width, 1200, 'polaroid export is 3x wide');
  assert.ok(canvases[0].height > 900, 'polaroid export includes the strip');
  assert.equal(polaroid.type, 'image/png');
  await renderPhotoExport(record, false, createCanvas);
  assert.deepEqual([canvases[1].width, canvases[1].height], [1200, 900], 'clean export is the picture only');
  assert.equal(photoFilename({ mode: 'normal', level: 144 }, record, true), 'pallet-polka-level-144-truck-5.png');
  assert.equal(photoFilename({ mode: 'daily', dailyDate: '2026-12-30' }, record, false),
    'pallet-polka-daily-2026-12-30-truck-5-clean.png');

  let shared = null;
  const nav = { canShare: () => true, share: async (data) => { shared = data; } };
  assert.equal(await shareOrDownload(new Blob(['x'], { type: 'image/png' }), 'a.png', nav, null), true);
  assert.equal(shared.files[0].name, 'a.png', 'share sheet receives the PNG file');

  let clicked = null;
  const doc = {
    createElement: () => ({ click() { clicked = this.download; }, remove() {} }),
    body: { append() {} },
  };
  assert.equal(await shareOrDownload(new Blob(['x'], { type: 'image/png' }), 'b.png', {}, doc), true);
  assert.equal(clicked, 'b.png', 'download fallback when file sharing is unavailable');
}

{ // reel detail: left/right sides step within the run, wrapping at both ends
  const fakeEl = () => {
    const el = {
      hidden: false, textContent: '', src: '', width: 0, height: 0, listeners: {}, children: [],
      addEventListener(type, fn) { el.listeners[type] = fn; },
      setAttribute(name, value) { el[name] = value; },
      focus() { el.focused = true; },
      replaceChildren() { el.children = []; },
      append(...children) { el.children.push(...children); },
      getContext: () => new Proxy({}, {
        get: (target, key) => key === 'measureText' ? () => ({ width: 100 }) : () => {},
        set: () => true,
      }),
    };
    return el;
  };
  const elements = {
    grid: fakeEl(), detail: fakeEl(), detailCanvas: fakeEl(), detailImage: fakeEl(),
    detailTitle: fakeEl(), status: fakeEl(), savePolaroid: fakeEl(), saveClean: fakeEl(),
    back: fakeEl(), topBack: fakeEl(), prevPhoto: fakeEl(), nextPhoto: fakeEl(),
  };
  let exits = 0;
  const reelArchive = { persistent: true, list: async () => [] };
  const reel = createPhotoReel({
    archive: reelArchive, elements, onExit: () => exits++,
  });
  const run = { runId: 'normal:1:a', mode: 'normal', level: 144 };
  const record = (n) => ({
    id: `${run.runId}\0truck:${n}`, runId: run.runId, key: `truck:${n}`, kind: 'truck', n, t: n,
    ok: true, caption: `CAPTION ${n}.`, scene: { state: {} }, sceneVersion: 1, preview: null,
    photo: { layers: [1], pens: [{}], ok: true, caption: `CAPTION ${n}.`, n, t: n },
  });
  const photos = [record(1), record(2), record(3)];
  const opener = fakeEl();
  reel.showDetail(run, photos[1], photos, { opener });
  assert.equal(elements.grid.hidden, true, 'detail replaces the grid');
  assert.equal(elements.topBack.hidden, true, 'top Back hides while a photo is enlarged');
  assert.equal(elements.back.focused, true, 'detail focus lands on Back');
  assert.match(elements.detailTitle.textContent, /2 \/ 3/, 'detail shows position in the run');
  assert.equal(elements.prevPhoto.hidden, false, 'side buttons show for a multi-photo run');
  elements.nextPhoto.listeners.click();
  assert.equal(reel.selected.record, photos[2], 'right side goes to the next photo');
  elements.nextPhoto.listeners.click();
  assert.equal(reel.selected.record, photos[0], 'next wraps to the first photo');
  elements.prevPhoto.listeners.click();
  assert.equal(reel.selected.record, photos[2], 'previous wraps to the last photo');
  let prevented = false;
  elements.detail.listeners.keydown({ key: 'ArrowLeft', preventDefault() { prevented = true; }, stopPropagation() {} });
  assert.equal(reel.selected.record, photos[1], 'arrow keys browse too');
  assert.equal(prevented, true);
  reel.showDetail(run, photos[0], [photos[0]]);
  assert.equal(elements.prevPhoto.hidden, true, 'no side buttons for a single photo');
  assert.equal(reel.step(1), false, 'single photo does not step');

  // Back from the enlarged photo returns to the reel grid, not the menu,
  // and refocuses the thumbnail that opened it; Back from the grid exits.
  elements.back.listeners.click();
  assert.equal(elements.detail.hidden, true, 'Back closes the enlarged photo');
  assert.equal(elements.grid.hidden, false, 'Back returns to all photos');
  assert.equal(elements.topBack.hidden, false, 'top Back returns with the grid');
  assert.equal(reel.selected, null);
  assert.equal(opener.focused, true, 'focus returns to the opening thumbnail');
  assert.equal(exits, 0, 'detail Back does not leave the reel');
  assert.equal(reel.handleBack(), false, 'grid Back is not consumed by the reel');
  elements.back.listeners.click();
  assert.equal(exits, 1, 'grid Back leaves the reel');

  // Escape/gamepad Back share handleBack: consumed only in detail.
  reel.showDetail(run, photos[0], photos);
  assert.equal(reel.handleBack(), true, 'detail Back is consumed');
  assert.equal(elements.grid.hidden, false);
  globalThis.document = { createElement: () => fakeEl() };
  await reel.refresh();
  assert.equal(elements.topBack.hidden, false, 'refresh shows the grid top Back');
  assert.equal(elements.detail.hidden, true);
  // Each run heading carries its start/end subtitle above the thumbnails.
  const timedRun = { ...run, startedAt: Date.parse('2026-12-31T16:03:00Z'),
    finishedAt: Date.parse('2026-12-31T16:28:00Z') };
  reelArchive.list = async () => [{ run: timedRun, photos }];
  await reel.refresh();
  delete globalThis.document;
  assert.equal(elements.grid.children[0].textContent, 'Level 144');
  assert.equal(elements.grid.children[1].className, 'photo-reel-run-times');
  assert.match(elements.grid.children[1].textContent,
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}–\d{2}:\d{2}$/,
    'run subtitle shows Swedish-style local start/end times');
  assert.equal(elements.grid.children[2].className, 'photo-reel-grid');

  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /All photos/, 'no All photos button remains');
  assert.match(html, /id="photoReelTopBack" class="back" data-go="main"/,
    'reel grid has a top Back to the menu');
  assert.match(html, /id="photoReelBack" class="back"/,
    'bottom Back is the context-aware reel Back');
}


{ // run subtitle: Swedish-style local times, no invented imported times
  const tz = { timeZone: 'Europe/Stockholm' };
  const start = Date.parse('2026-12-31T16:03:00Z'); // 17:03 in Stockholm
  const end = Date.parse('2026-12-31T16:28:00Z');
  assert.equal(photoRunTimeLabel({ startedAt: start, finishedAt: end }, tz),
    '2026-12-31 17:03–17:28', 'same-day start/end subtitle');
  assert.equal(photoRunTimeLabel({
    startedAt: Date.parse('2026-12-31T22:50:00Z'),
    finishedAt: Date.parse('2026-12-31T23:20:00Z'),
  }, tz), '2026-12-31 23:50 – 2027-01-01 00:20', 'cross-midnight subtitle');
  assert.equal(photoRunTimeLabel({ mode: 'endless', startedAt: start, finishedAt: null }, tz),
    'Started 2026-12-31 17:03', 'ongoing endless has no invented end');
  assert.equal(photoRunTimeLabel({ startedAt: null, finishedAt: end }, tz),
    'Finished 2026-12-31 17:28');
  assert.equal(photoRunTimeLabel({
    runId: 'legacy:normal:144:7', mode: 'normal', startedAt: start, finishedAt: end,
    finishedAtKnown: false,
  }, tz), 'Time unknown', 'legacy/imported synthesized times are not shown as real');
  assert.equal(photoRunTimeLabel({
    runId: 'daily:2026-12-31', mode: 'daily', dailyDate: '2026-12-31',
    startedAt: Date.parse('2026-12-31T00:00:00Z'), finishedAt: null,
  }, tz), 'Time unknown', 'an imported daily UTC-midnight start is not a real start');
  assert.equal(photoRunTimeLabel({ startedAt: end, finishedAt: start }, tz),
    'Started 2026-12-31 17:28', 'an end before the start is discarded');

  // Imported saves carry provenance: stored starts are known, synthesized
  // daily/legacy starts and already-finished imports are not.
  const importedStore = {
    length: 3,
    key: (i) => ['forklift-state', 'forklift-endless-state', 'forklift-daily'][i] ?? null,
    getItem(key) {
      if (key === 'forklift-state') return JSON.stringify({
        level: 144, seed: 7, hard: true,
        state: { status: 'won', inspections: { photos: {}, areaPhotos: {}, truckPhotos: [] } },
      });
      if (key === 'forklift-endless-state') return JSON.stringify({
        seed: 7, hard: true,
        state: { status: 'play', photoRunId: 'endless:abc', photoRunStartedAt: start,
          inspections: { photos: {}, areaPhotos: {}, truckPhotos: [] } },
      });
      if (key === 'forklift-daily') return JSON.stringify([{ date: '2026-12-31', save: {
        level: 22, seed: 20261231, hard: true,
        state: { status: 'play', inspections: { photos: {}, areaPhotos: {}, truckPhotos: [] } },
      } }]);
      return null;
    },
  };
  const imported = extractSavedPhotoGames(importedStore, end);
  const byMode = Object.fromEntries(imported.map((entry) => [
    entry.game.endless ? 'endless' : entry.game.daily ? 'daily' : 'normal', entry.game,
  ]));
  assert.equal(byMode.normal.photoRunStartedAtKnown, false, 'legacy normal import start unknown');
  assert.equal(byMode.normal.photoRunFinishedAtKnown, false, 'imported won finish unknown');
  assert.equal(byMode.endless.photoRunStartedAtKnown, true, 'stored endless start known');
  assert.equal(byMode.daily.photoRunStartedAtKnown, false, 'synthesized daily start unknown');

  // A genuine finish is written once and does not drift on later archiving;
  // an imported unknown finish never overwrites it.
  let clock = start;
  const archive = createPhotoArchive({
    indexedDB: null, now: () => clock, makePreview: async () => null,
  });
  const won = gameWith('normal:time:a', { z1: photo(1, 10) }, { startedAt: start });
  won.status = 'won';
  await archive.archiveGame(won);
  clock = end;
  won.inspections.photos.z2 = photo(2, 20);
  await archive.archiveGame(won);
  const importedWon = { ...won, photoRunFinishedAtKnown: false };
  importedWon.inspections = { photos: { z3: photo(3, 30) }, areaPhotos: {}, truckPhotos: [] };
  await archive.archiveGame(importedWon);
  const [group] = await archive.list();
  assert.equal(group.run.startedAt, start);
  assert.equal(group.run.startedAtKnown, true);
  assert.equal(group.run.finishedAt, start, 'first genuine finish wins, no drift');
  assert.equal(group.run.finishedAtKnown, true);
}

{ // phase 3 migration: scenes verified in IndexedDB leave localStorage,
  // existing photos remain, and reattachment restores them on load
  const storeFrom = (entries) => {
    const data = new Map(entries);
    return {
      data,
      get length() { return data.size; },
      key(i) { return [...data.keys()][i] ?? null; },
      getItem(key) { return data.get(key) ?? null; },
      setItem(key, value) { data.set(key, value); },
      removeItem(key) { data.delete(key); },
    };
  };
  const saveWith = (inspections, extra = {}) => JSON.stringify({
    level: 144, seed: 0, hard: true,
    state: { status: 'play', time: 100, inspections, photo: null, ...extra },
  });
  const normalInspections = {
    photos: {
      z1: photo(1, 10, { ok: false, scene: { state: { stack: 1 } } }),
      p1: photo(3, 30), // perfect stub; its scene is on the latest picture
      s1: photo(5, 50, { ok: false, scene: { state: { replaced: true } } }),
    },
    areaPhotos: {
      a0: photo(2, 20, { areaKey: 'a0', scene: { state: { area: 1 } } }),
      a1: photo(6, 60, { areaKey: 'a1', scene: { state: { area: 2 } }, stackSigs: { s1: 'sig' } }),
    },
    truckPhotos: [photo(7, 70, { truckPhoto: true, caption: 'WE POSED.', scene: { state: { truck: 1 } } })],
    recall: { r1: { key: 'r1', photo: photo(4, 40, { ok: false, scene: { state: { recallOnly: true } } }) } },
  };
  const store = storeFrom([
    ['forklift-state', saveWith(normalInspections, {
      photoRunId: 'normal:mig', photoRunStartedAt: 1000,
      photo: photo(3, 30, { scene: { state: { perfect: true } }, at: { x: 1, y: 1 } }),
    })],
    ['forklift-endless-state', JSON.stringify({
      seed: 0, hard: true,
      state: { status: 'play', time: 100, photo: null, inspections: {
        photos: { e1: photo(1, 10, { ok: false, scene: { state: { endless: true } } }) },
        areaPhotos: {}, truckPhotos: [],
      } },
    })],
    ['forklift-daily', JSON.stringify([
      { date: '2026-12-30', save: JSON.parse(saveWith({
        photos: { d1: photo(1, 10, { ok: false, scene: { state: { daily: true } } }) },
        areaPhotos: {}, truckPhotos: [],
      })) },
      { date: '2026-12-29', save: JSON.parse(saveWith({
        photos: {}, areaPhotos: {},
        truckPhotos: [photo(2, 20, { truckPhoto: true, caption: 'X.', scene: { state: { yesterday: true } } })],
      })) },
    ])],
    ['forklift-daily-2026-12-28', saveWith({
      photos: { old: photo(1, 10, { ok: false, scene: { state: { legacy: true } } }) },
      areaPhotos: {}, truckPhotos: [],
    })],
  ]);
  const idb = fakeIndexedDB();
  const makePreview = async () => new Blob(['p'], { type: 'image/webp' });
  const archive = createPhotoArchive({ indexedDB: idb, dbName: 'test-phase3', makePreview,
    now: () => Date.parse('2026-12-31T12:00:00Z') });
  const status = await archive.migrateSaved(store);
  assert.equal(status.persistent, true, 'migration used IndexedDB');
  // Exact last-two daily: 2026-12-30 + 2026-12-29 stay, the legacy
  // 2026-12-28 run is purged, so its scene is not verified and therefore
  // not stripped from its (unresumable) legacy save either.
  assert.equal(status.remainingScenes, 1, 'only the purged legacy daily scene remains in localStorage');
  assert.ok(status.stripped >= 8, 'verified scenes were stripped from resumable stored saves');
  for (const [key, value] of store.data)
    if (key !== 'forklift-daily-2026-12-28')
      assert.ok(!value.includes('"scene"'), `${key} holds no photo scene`);
  assert.ok(JSON.parse(store.getItem('forklift-state')).state.inspections.photos.z1,
    'photo metadata stays in the save for recall and scoring');

  let groups = await archive.list();
  const normal = groups.find((g) => g.run.runId === 'normal:mig');
  assert.deepEqual(normal.photos.map((r) => r.key),
    ['z1', 'area:a0', 'p1', 'r1', 'area:a1', 'truck:7:70'],
    'stack, area, perfect, recall-only and truck photos archived; replaced stack purged');
  assert.ok(normal.photos.every((r) => r.scene), 'every migrated record kept its scene in IndexedDB');
  assert.ok(groups.some((g) => g.run.mode === 'endless' && g.photos[0].scene), 'endless scene migrated');
  assert.deepEqual(groups.filter((g) => g.run.mode === 'daily').map((g) => g.run.dailyDate).sort(),
    ['2026-12-29', '2026-12-30'], 'exactly the last two daily runs are retained');

  // A fresh archive instance (next session) still has the photos, and a
  // second migration over the now scene-less saves removes nothing.
  const second = createPhotoArchive({ indexedDB: idb, dbName: 'test-phase3', makePreview,
    now: () => Date.parse('2026-12-31T12:00:00Z') });
  const again = await second.migrateSaved(store);
  assert.equal(again.remainingScenes, 1, 'second migration still strips nothing unverified');
  groups = await second.list();
  assert.ok(groups.find((g) => g.run.runId === 'normal:mig').photos.length === 6,
    'existing photos remain in IndexedDB after migration');

  // Reattachment: exact captures get their scenes back for recall, popup
  // and gallery; a retake under the same key does not inherit the old one.
  const loaded = gameWith('normal:mig', {
    z1: photo(1, 10, { ok: false }), p1: photo(3, 30),
  });
  loaded.inspections.areaPhotos = { a0: photo(2, 20, { areaKey: 'a0' }) };
  loaded.inspections.truckPhotos = [photo(7, 70, { truckPhoto: true, caption: 'WE POSED.' })];
  loaded.inspections.recall = { r1: { key: 'r1', photo: photo(4, 40, { ok: false }) } };
  loaded.photo = photo(3, 30, { at: { x: 1, y: 1 } });
  assert.equal(await second.reattachGame(loaded), 6, 'all six scenes reattach');
  assert.deepEqual(loaded.inspections.recall.r1.photo.scene, { state: { recallOnly: true } });
  assert.deepEqual(loaded.photo.scene, { state: { perfect: true } });
  const retaken = gameWith('normal:mig', { z1: photo(99, 990, { ok: false }) });
  assert.equal(await second.reattachGame(retaken), 0, 'a retake does not inherit the old scene');
  assert.ok(!retaken.inspections.photos.z1.scene, 'missing scene falls back to the synthetic room');

  // Archive unavailable: migration leaves every scene in localStorage and
  // verifies nothing, so saves keep their old behaviour.
  const offlineStore = storeFrom([['forklift-state', saveWith({
    photos: { z1: photo(1, 10, { ok: false, scene: { state: {} } }) },
    areaPhotos: {}, truckPhotos: [],
  }, { photoRunId: 'normal:offline' })]]);
  const offline = createPhotoArchive({ indexedDB: null, makePreview });
  const offlineStatus = await offline.migrateSaved(offlineStore);
  assert.equal(offlineStatus.persistent, false);
  assert.equal(offlineStatus.stripped, 0, 'nothing stripped without a persistent archive');
  assert.ok(offlineStore.getItem('forklift-state').includes('"scene"'),
    'scene stays in localStorage when IndexedDB is unavailable');
  assert.equal(offline.verifiedSceneKeys.size, 0, 'memory fallback never verifies');

  // Archive write failure (quota): same no-loss rule.
  const failingIdb = {
    open() {
      const req = {};
      queueMicrotask(() => {
        req.result = {
          objectStoreNames: { contains: () => true },
          transaction(names, mode) {
            if (mode === 'readwrite') throw new Error('quota exceeded');
            const tx = { objectStore: () => ({ getAll: () => {
              const r = {}; queueMicrotask(() => { r.result = []; r.onsuccess?.(); }); return r;
            } }) };
            return tx;
          },
        };
        req.onsuccess?.();
      });
      return req;
    },
  };
  const failingStore = storeFrom([['forklift-state', saveWith({
    photos: { z1: photo(1, 10, { ok: false, scene: { state: {} } }) },
    areaPhotos: {}, truckPhotos: [],
  }, { photoRunId: 'normal:failing' })]]);
  const failing = createPhotoArchive({ indexedDB: failingIdb, dbName: 'test-failing', makePreview });
  assert.equal(await failing.migrateSaved(failingStore), null, 'failed migration reports no success');
  assert.ok(failingStore.getItem('forklift-state').includes('"scene"'),
    'scene stays in localStorage when the archive write fails');
  assert.equal(failing.verifiedSceneKeys.size, 0);
}


{ // recall picture covered by an area photo still archives its exact scene;
  // an older snapshot never downgrades a newer archived retake
  const archive = createPhotoArchive({
    indexedDB: null, makePreview: async () => new Blob(['p'], { type: 'image/webp' }),
  });
  const game = gameWith('normal:recall', {
    s1: photo(5, 50, { ok: false, scene: { state: { stack: true } } }),
  });
  game.inspections.recall = { s1: { key: 's1', photo: game.inspections.photos.s1 } };
  game.inspections.areaPhotos = {
    a1: photo(6, 60, { areaKey: 'a1', scene: { state: {} }, stackSigs: { s1: 'sig' } }),
  };
  await archive.archiveGame(game);
  let groups = await archive.list();
  assert.deepEqual(groups[0].photos.map((r) => r.key), ['s1', 'area:a1'],
    'recall record survives the area-photo purge');
  game.inspections.photos.s1 = photo(4, 40, { ok: false, scene: { state: { older: true } } });
  game.inspections.recall.s1.photo = game.inspections.photos.s1;
  await archive.archiveGame(game);
  groups = await archive.list();
  assert.deepEqual(groups[0].photos.find((r) => r.key === 's1').scene, { state: { stack: true } },
    'older snapshot does not downgrade the archived capture');
}

{ // exact last-two: protection refreshes from actual saves, reel open prunes
  const storeFrom = (entries) => {
    const data = new Map(entries);
    return {
      data,
      get length() { return data.size; },
      key(i) { return [...data.keys()][i] ?? null; },
      getItem(key) { return data.get(key) ?? null; },
      setItem(key, value) { data.set(key, value); },
      removeItem(key) { data.delete(key); },
    };
  };
  const saveFor = (runId, startedAt) => JSON.stringify({
    level: 144, seed: 0, hard: true,
    state: { status: 'play', time: 100, photo: null, photoRunId: runId, photoRunStartedAt: startedAt,
      inspections: { photos: { z1: photo(1, 10, { scene: { state: {} } }) }, areaPhotos: {}, truckPhotos: [] } },
  });
  const store = storeFrom([['forklift-state', saveFor('normal:1:a', 100)]]);
  const archive = createPhotoArchive({ indexedDB: null, store,
    makePreview: async () => new Blob(['p'], { type: 'image/webp' }) });
  await archive.archiveGame(gameWith('normal:1:a', { z1: photo(1, 10, { scene: { state: {} } }) }, { startedAt: 100 }));
  await archive.archiveGame(gameWith('normal:2:b', { z1: photo(1, 10) }, { startedAt: 200 }));
  await archive.archiveGame(gameWith('normal:3:c', { z1: photo(1, 10) }, { startedAt: 300 }));
  let groups = await archive.list();
  assert.deepEqual(groups.map((g) => g.run.runId).sort(), ['normal:1:a', 'normal:3:c'],
    'resumable save counts as one of the last two; middle run evicted');
  // The save moves on: stale protection for normal:1:a must not pin it.
  store.data.set('forklift-state', saveFor('normal:3:c', 300));
  await archive.archiveGame(gameWith('normal:4:d', { z1: photo(1, 10) }, { startedAt: 400 }));
  groups = await archive.list();
  assert.deepEqual(groups.map((g) => g.run.runId).sort(), ['normal:3:c', 'normal:4:d'],
    'protection refreshes from the actual save before pruning');

  // Reel open runs retention even with no archive write since: insert an
  // old run directly into storage, then list().
  const idb = fakeIndexedDB();
  const stored = createPhotoArchive({ indexedDB: idb, dbName: 'test-reel-open-retention',
    makePreview: async () => new Blob(['p'], { type: 'image/webp' }) });
  await stored.archiveGame(gameWith('normal:2:b', { z1: photo(1, 10) }, { startedAt: 200 }));
  await stored.archiveGame(gameWith('normal:3:c', { z1: photo(1, 10) }, { startedAt: 300 }));
  const db = idb.databases.get('test-reel-open-retention');
  db.stores.get('runs').rows.set('normal:1:a',
    { runId: 'normal:1:a', mode: 'normal', level: 143, startedAt: 100, photoCount: 1 });
  db.stores.get('photos').rows.set('normal:1:a\0z1', {
    id: 'normal:1:a\0z1', runId: 'normal:1:a', key: 'z1', kind: 'stack', n: 1, t: 10,
    photo: {}, scene: { state: {} }, sceneVersion: 1, preview: null, capturedAt: 100,
  });
  groups = await stored.list();
  assert.deepEqual(groups.map((g) => g.run.runId).sort(), ['normal:2:b', 'normal:3:c'],
    'list() prunes to the last two per mode on reel open');
  assert.equal(db.stores.get('runs').rows.has('normal:1:a'), false,
    'reel-open retention deletes the old run from storage');
}

{ // endless self-cleaning: truck portraits cap at 64/run, referenced survive
  const storeFrom = (entries) => {
    const data = new Map(entries);
    return {
      data,
      get length() { return data.size; },
      key(i) { return [...data.keys()][i] ?? null; },
      getItem(key) { return data.get(key) ?? null; },
      setItem(key, value) { data.set(key, value); },
      removeItem(key) { data.delete(key); },
    };
  };
  const truck = (n) => photo(n, n * 10, { truckPhoto: true, caption: 'WE POSED.', scene: { state: { n } } });
  const inspectionsFor = (latest) => ({
    photos: { z1: photo(1, 10, { ok: false, scene: { state: { stack: true } } }) },
    areaPhotos: {},
    truckPhotos: [latest - 3, latest - 2, latest - 1, latest].filter((n) => n >= 1).map(truck),
    recall: { r1: { key: 'r1', photo: photo(2, 20, { ok: false, scene: { state: { recall: true } } }) } },
  });
  const store = storeFrom([]);
  const archive = createPhotoArchive({ indexedDB: null, store,
    makePreview: async () => new Blob(['p'], { type: 'image/webp' }) });
  for (let n = 1; n <= 70; n++) {
    const inspections = inspectionsFor(n);
    store.data.set('forklift-endless-state', JSON.stringify({
      seed: 0, hard: true,
      state: { status: 'play', time: 100, photo: null, photoRunId: 'endless:1:a',
        photoRunStartedAt: 100, inspections },
    }));
    const game = gameWith('endless:1:a', inspections.photos,
      { startedAt: 100, game: { endless: {}, level: 0 } });
    game.inspections = inspections;
    await archive.archiveGame(game);
  }
  const groups = await archive.list();
  assert.equal(groups.length, 1, 'one endless run');
  const keys = groups[0].photos.map((r) => r.key);
  assert.equal(keys.length, 64, 'endless run caps at 64 photos despite being protected');
  assert.ok(keys.includes('z1') && keys.includes('r1'),
    'inspections and recall photos are never cap-deleted');
  for (const n of [67, 68, 69, 70])
    assert.ok(keys.includes(`truck:${n}:${n * 10}`), `latest truck portrait ${n} survives`);
  assert.ok(!keys.includes('truck:1:10') && !keys.includes('truck:8:80'),
    'oldest archive-only truck portraits are cleaned out');
  assert.deepEqual(referencedPhotoIds({
    photoRunId: 'endless:1:a', endless: {}, inspections: inspectionsFor(70), photo: null,
  }).sort(), ['endless:1:a\0r1', 'endless:1:a\0truck:67:670', 'endless:1:a\0truck:68:680',
    'endless:1:a\0truck:69:690', 'endless:1:a\0truck:70:700', 'endless:1:a\0z1'].sort(),
    'referenced ids are inspections + recall + latest four truck portraits');
}

{ // splash button: hidden until photos confirmed, hidden when none/unavailable
  const button = { hidden: false };
  const empty = createPhotoArchive({ indexedDB: null });
  assert.equal(await empty.hasPhotos(), false, 'empty archive has no photos');
  const pending = refreshSplashPhotoButton(button, empty);
  assert.equal(button.hidden, true, 'button hides immediately, before the async check lands');
  assert.equal(await pending, false);
  assert.equal(button.hidden, true, 'no photos: splash button stays hidden');

  const withPhotos = createPhotoArchive({ indexedDB: null,
    makePreview: async () => new Blob(['p'], { type: 'image/webp' }) });
  await withPhotos.archiveGame(gameWith('normal:1:a', { z1: photo(1, 10) }));
  assert.equal(await withPhotos.hasPhotos(), true);
  assert.equal(await refreshSplashPhotoButton(button, withPhotos), true);
  assert.equal(button.hidden, false, 'photos exist: splash button shows');

  assert.equal(await refreshSplashPhotoButton(button,
    { hasPhotos: async () => { throw new Error('unavailable'); } }), false);
  assert.equal(button.hidden, true, 'unavailable archive: splash button hides');

  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /id="splashPhotoReel" class="sec" hidden>Photo reel</,
    'splash has a hidden-by-default low-priority Photo reel button');
  const main = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  assert.match(main, /refreshSplashPhotoButton\(splashPhotoBtn, photoArchive\)/,
    'splash button visibility is checked asynchronously at startup');
  assert.match(main, /photoReelFromSplash = true;\s*\n\s*openMenuFromSplash\('photos', splashPhotoBtn\)/,
    'splash button opens the reel');
  // Regression: the menu toggled open behind the splash and only appeared
  // on entering the game. Opening from the splash must hide the splash
  // (and raise the menu), closing must restore it and refocus the opener.
  assert.match(main, /function openMenuFromSplash\(page, opener\) \{[\s\S]*?menuEl\.classList\.add\('from-splash'\);\s*\n\s*splash\.classList\.add\('hide'\);\s*\n\s*toggleMenu\(true\);\s*\n\s*showPage\(page\);/,
    'splash-opened menu hides the splash before opening');
  assert.match(main, /if \(splashOn\) \{ splash\.classList\.remove\('hide'\); opener\.focus\(\); \}/,
    'closing a splash-opened menu restores the splash and refocuses the opener');
  assert.match(html, /id="splashSettings" class="sec" aria-label="Settings">/,
    'splash has a floating Settings button');
  assert.match(main, /openMenuFromSplash\('main', splashSettingsBtn\)/,
    'Settings opens the main menu from the splash');
  const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
  assert.match(css, /#splashSettings \{ position: fixed; top: max\(12px, env\(safe-area-inset-top\)\); right: max\(12px, env\(safe-area-inset-right\)\);/,
    'Settings floats at the splash top-right, clear of the safe area');
  assert.match(css, /\.photo-reel-run-times \{ margin: -4px 0 0; opacity: \.75; font-size: \.85em; \}/,
    'run time subtitle sits quietly under the heading');
  assert.match(css, /#menu\.from-splash \{ z-index: 30; \}/,
    'splash-opened menu is raised above the splash');
  assert.match(main, /if \(!splashOn \|\| view\.menuOpen \|\| e\.target === partyName/,
    'splash key handler does not swallow menu keys (Escape closes back to splash)');
  assert.match(main, /if \(view\.menuOpen\) document\.activeElement\?\.click\?\.\(\); else if \(splashOn/,
    'gamepad select clicks the focused menu control, not Start, while the splash menu is open');
  assert.match(main, /if \(menuEl\.dataset\.page === 'photos' && photoReelFromSplash\) \{ closePhotoReelToSplash\(\); return; \}/,
    'Back from a splash-opened reel returns to the splash');
  assert.match(main, /if \(open && !view\.menuOpen && !splashOn\) saveState\(\);/,
    'opening the reel from splash does not save or delete the resumable game');
}


console.log('photoreel tests passed');
