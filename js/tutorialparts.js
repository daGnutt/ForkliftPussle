// The tutorial as flagged parts: first the bit-by-bit step tutorial
// (drive / forks / zone / ...), then event-driven parts that run the first
// time their event happens. Each part has its own completion flag; a part
// that has not run yet runs when its event occurs, however long ago the
// other parts finished.
//
// CHECKBOX POLARITY (one-line flip): the splash checkbox keeps its
// "Show tutorial" meaning — checked = tutorial parts remain to run,
// unchecked = every existing part is completed. To flip it to
// "checked = all parts completed", invert tutorialCheckboxChecked below.
export const TUTORIAL_PARTS = [
  { id: 'steps', label: 'Step-by-step basics (drive, forks, zones)' },
  { id: 'box-damage', label: 'First damaged box' },
  { id: 'barrel', label: 'Damaged oil barrel: leak, repair, refill' },
  { id: 'ceiling', label: 'Lifting cargo into the ceiling' },
  { id: 'forkbox', label: 'Lowering the forks through a box' },
  { id: 'open-top', label: 'Open-top box' },
  { id: 'repair', label: 'Repair station' },
  { id: 'tumbled', label: 'Tumbled box' },
];
export const TUTORIAL_PARTS_KEY = 'forklift-tutorial-parts';

// Pre-parts storage: each part's old one-off key. Migration reads these
// once, the first time the parts key is absent, so current players keep
// the parts they already completed. The barrel part needs both halves.
const LEGACY_KEYS = {
  steps: ['forklift-tutorial-done'],
  ceiling: ['forklift-ceiling-tip'],
  forkbox: ['forklift-forkbox-tip'],
  'open-top': ['forklift-opentop-tip'],
  repair: ['forklift-repaired'],
};
const LEGACY_BARREL_KEYS = ['forklift-barrel-leak-tutorial', 'forklift-barrel-refill-tutorial'];

export const partDone = (flags, id) => !!flags?.[id];
export const allTutorialPartsDone = (flags, parts = TUTORIAL_PARTS) => parts.every((p) => partDone(flags, p.id));
// Checked = "Show tutorial": some part still has to run. (See polarity note.)
export const tutorialCheckboxChecked = (flags) => !allTutorialPartsDone(flags);

function save(storage, flags) {
  try { storage.setItem(TUTORIAL_PARTS_KEY, JSON.stringify(flags)); } catch { /* storage unavailable: flags live for the session */ }
  return flags;
}

// Flags are a plain { partId: true } object. Unknown ids are preserved:
// they belong to parts from a newer build, and a manual toggle in this
// build must not touch them (future parts are unaffected by past toggles).
export function loadTutorialParts(storage) {
  let raw = null;
  try { raw = storage.getItem(TUTORIAL_PARTS_KEY); } catch { /* fall through to migration */ }
  if (raw != null) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch { /* corrupted: re-migrate from legacy keys */ }
  }
  const flags = {};
  for (const [id, keys] of Object.entries(LEGACY_KEYS)) {
    if (keys.some((k) => storage.getItem(k))) flags[id] = true;
  }
  if (LEGACY_BARREL_KEYS.every((k) => storage.getItem(k) === 'done')) flags.barrel = true;
  return save(storage, flags);
}

export function markTutorialPart(storage, flags, id, done = true) {
  const next = { ...flags };
  if (done) next[id] = true; else delete next[id];
  return save(storage, next);
}

// Manual splash/menu toggle: applies to the parts that exist in this
// build only. Flags for future parts (unknown ids) pass through untouched,
// and a part added later starts uncompleted whatever was toggled before.
export function setExistingTutorialParts(storage, flags, done) {
  const next = { ...flags };
  for (const { id } of TUTORIAL_PARTS) {
    if (done) next[id] = true; else delete next[id];
  }
  return save(storage, next);
}

// Event detectors for the parts main.js watches for. Pens are box/barrel
// layers; barrels are excluded from both (they have their own part).
export const hasDamagedBox = (pens = []) => pens.some((p) => p && !p.barrelPart && (p.crash || 0) > 0);
export const hasTumbledBox = (stacks = []) => stacks.some((s) => {
  const p = s?.pen?.[0];
  return !!p && !p.barrelPart && (!!p.tip || !!p.loose);
});
