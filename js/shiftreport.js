// Shift report: end-of-level caption (variant A) assembled from per-shift
// counters (g.shift, host-counted, saved and snapshotted) plus derived final
// state. Dry bureaucrat voice: the inspector observes, never judges. Pure
// data in, plain lines out; main.js owns localStorage and the gallery.
//
import { doorwayFrame, pairedDoorDirections } from './doorways.js';

// Selection: candidate events (stat + severity bucket) scored by
// base x severity x novelty; one work line, one bot line, and a player line
// only over a threshold. Seeded from level seed + scoreTime + stats hash so
// a party reads the same report and reopening the gallery never rerolls.

export const BOT_KINDS = ['cone', 'cleaner', 'inspector', 'tape', 'sorter', 'fix'];
export const BOT_NAMES = {
  cone: 'cone bot', cleaner: 'cleaner', inspector: 'inspector',
  tape: 'tape bot', sorter: 'sorter', fix: 'fix bot',
};
// Zone colour indices (level.js COLORS): red, blue, green, yellow, purple,
// gray (wide), barrel blue-gray.
export const COLOUR_NAMES = ['red', 'blue', 'green', 'yellow', 'purple', 'gray', 'barrel'];
export const PLAYER_THRESHOLD = 0.85;
export const SHIFT_MEMORY_KEY = 'forklift-shift-report';
const TILE_KM = 0.01; // absurd scale: 1 tile = 10 m, a busy shift reads 1-3 km

const kindMap = () => Object.fromEntries(BOT_KINDS.map((k) => [k, 0]));

export function newShiftStats() {
  return {
    runOver: kindMap(), flees: kindMap(), botExplosions: kindMap(),
    skidTiles: 0, skidCleaned: 0,
    oilCleaned: 0, oilDropsCleaned: 0, oilSpilledDrops: 0,
    barrelsLeaked: 0, barrelsRepaired: 0, barrelsRefilled: 0, oilLostDrops: 0,
    barrelRepairCounts: {}, boxesRepaired: 0,
    photosTaken: 0, retakes: 0,
    hornCount: [], hornSecs: [], reverseSecs: [], driveSecs: [], reverseTiles: [],
    truckTiles: [], wallCrashes: [], stackCrashes: [], parkedReverse: [],
    wrongWayCount: [], wrongWaySecs: [], wrongWayTiles: [],
    cleanerReinforcements: 0, fleesFromTruck: 0, fleesFromBot: 0,
    tapeDetours: 0, tapeHeals: 0, tapeRefusals: 0,
    conesPlaced: 0, conesLasered: 0, conesRetrieved: 0,
    sorterJobs: 0, sorterChases: 0, fixRights: 0, fixBarrelRights: 0,
    inspectorTiles: 0, splits: 0, boxesCarried: 0,
    greetings: 0, firstGreetings: 0, boostsGiven: 0, botsBoosted: 0, idleEvacuated: 0,
  };
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

// Tolerates old saves (no g.shift), partial snapshots and junk: anything
// missing or malformed defaults to zero.
export function normalizeShift(raw) {
  const out = newShiftStats();
  if (!raw || typeof raw !== 'object') return out;
  for (const k of Object.keys(out)) {
    const v = raw[k];
    if (k === 'runOver' || k === 'flees' || k === 'botExplosions') {
      if (v && typeof v === 'object') for (const kind of BOT_KINDS) out[k][kind] = num(v[kind]);
    } else if (k === 'barrelRepairCounts') {
      if (v && typeof v === 'object') {
        for (const [id, n] of Object.entries(v)) if (typeof id === 'string' && num(n)) out[k][id] = num(n);
      }
    } else if (Array.isArray(out[k])) {
      if (Array.isArray(v)) out[k] = v.slice(0, 16).map(num);
    } else out[k] = num(v);
  }
  return out;
}

// The accumulator for a game (root), created/normalised on first touch so
// hooks can bump counters without checking for old saves.
export function ensureShift(g) {
  const root = g?.root || g;
  if (!root.shift || typeof root.shift !== 'object') root.shift = newShiftStats();
  return root.shift;
}

// Whole-level hitch totals for the end-of-level statistics, counted by the
// simulating client in main.js (never by update(): they measure how long
// update() took on this device). They live on the game like g.shift so a
// mid-level save/reload/update resumes the totals with the progress they
// cover -- rolling both back to the same snapshot when a reload happens
// without a fresh save. Unlike g.shift they are NOT snapshotted to guests:
// a guest never sends statistics, and the host's device is the one measured.
// `partial` means the totals do not cover the whole level (resumed from a
// save written before they were persisted, or an imported state), so the
// summary can say so instead of looking implausibly hitch-free.
export function newHitchStats() {
  return { over25: 0, over50: 0, over100: 0, worst: 0, ticks: 0, partial: false };
}

const HITCH_FIELDS = ['over25', 'over50', 'over100', 'worst', 'ticks'];
const hitchFieldOk = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

// Tolerates old saves (no g.hitches), partial snapshots and junk: anything
// missing or malformed defaults to zero and marks the totals partial, since
// the missing segment's hitches are unknown. A wholly absent accumulator is
// only partial when `progress` says the level had already been played.
export function normalizeHitches(raw, progress = false) {
  const out = newHitchStats();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    out.partial = !!progress;
    return out;
  }
  for (const k of HITCH_FIELDS) {
    if (!hitchFieldOk(raw[k])) out.partial = true;
    else out[k] = k === 'worst' ? raw[k] : Math.floor(raw[k]);
  }
  if (raw.partial === true) out.partial = true;
  else if (raw.partial !== undefined && raw.partial !== false) out.partial = true;
  return out;
}

// The accumulator for a game (root), created/normalised on first touch so
// the frame loop can count without checking for old saves or guests.
export function ensureHitches(g) {
  const root = g?.root || g;
  const h = root.hitches;
  if (!h || typeof h !== 'object' || HITCH_FIELDS.some((k) => !hitchFieldOk(h[k]))) {
    root.hitches = normalizeHitches(h, root.time > 0 || root.clock > 0 || !!root.started);
  } else if (typeof h.partial !== 'boolean') h.partial = h.partial === true;
  return root.hitches;
}

export function shiftBump(g, field, by = 1) {
  const s = ensureShift(g);
  s[field] = num(s[field]) + by;
  return s[field];
}

export function shiftTruckBump(g, field, truckIndex, by = 1) {
  const s = ensureShift(g);
  if (!Array.isArray(s[field])) s[field] = [];
  s[field][truckIndex] = num(s[field][truckIndex]) + by;
  return s[field][truckIndex];
}

export function shiftKindBump(g, field, kind, by = 1) {
  const s = ensureShift(g);
  if (!s[field] || typeof s[field] !== 'object') s[field] = kindMap();
  s[field][kind] = num(s[field][kind]) + by;
  return s[field][kind];
}

// Bot object key (bot/common.js BOT_KEYS, extraCleaners.N) -> report kind.
export function botKindForKey(key) {
  return { bot: 'cleaner', inspector: 'inspector', coneBot: 'cone', tapeBot: 'tape',
    fixBot: 'fix', sorterBot: 'sorter' }[key]
    || (typeof key === 'string' && key.startsWith('extraCleaners.') ? 'cleaner' : null);
}

// Episodic latch (run-over contacts): true only on the rising edge, so one
// long scrape is one event. Latch state is runtime-only, never saved.
const latches = new WeakMap();
export function noteShiftContact(g, key, active) {
  const root = g?.root || g;
  let set = latches.get(root);
  if (!set) latches.set(root, (set = new Set()));
  if (!active) { set.delete(key); return false; }
  if (set.has(key)) return false;
  set.add(key);
  return true;
}

// Wrong-way driving (mot enkelriktat): paired doors between the same rooms
// carry a one-way flow (doorways.js pairedDoorDirections, the same flow bot
// routing prefers). An episode is a truck centre crossing a one-way door's
// centre line, within its span, against the flow -- movement direction, so
// reversing through the exit counts too. Latched per truck+door until the
// truck leaves the door's approach zone; duration/distance accumulate while
// latched and still moving against the flow.
const wrongWayLatches = new WeakMap();
const doorDirectionCache = new WeakMap();
export function noteWrongWay(g, truckIndex, prev, pos, dt) {
  const root = g?.root || g;
  if (!root.doors?.length || !root.rooms?.length) return false;
  let directions = doorDirectionCache.get(root.doors);
  if (!directions) doorDirectionCache.set(root.doors, (directions = pairedDoorDirections(root.rooms, root.doors)));
  if (!directions.size) return false;
  let latched = wrongWayLatches.get(root);
  if (!latched) wrongWayLatches.set(root, (latched = new Set()));
  let started = false;
  for (const [index, direction] of directions) {
    const frame = doorwayFrame(root.doors[index]);
    const alongPrev = frame.along(prev), alongNow = frame.along(pos);
    const acrossNow = frame.across(pos);
    const key = `${truckIndex}:${index}`;
    if (Math.abs(alongNow) > frame.depth / 2 + 1.8 || Math.abs(acrossNow) > frame.span / 2 + 0.5) {
      latched.delete(key);
      continue;
    }
    const crossing = alongPrev < 0 && alongNow >= 0 ? 1
      : alongPrev > 0 && alongNow <= 0 ? -1 : 0;
    if (crossing && crossing !== direction) {
      const t = Math.max(0, Math.min(1, -alongPrev / (alongNow - alongPrev || 1)));
      const across = frame.across(prev) * (1 - t) + acrossNow * t;
      if (Math.abs(across) < frame.span / 2 && !latched.has(key)) {
        latched.add(key);
        shiftTruckBump(root, 'wrongWayCount', truckIndex);
        started = true;
      }
    }
    if (latched.has(key)) {
      const moveAlong = alongNow - alongPrev;
      if (moveAlong * direction < 0) {
        shiftTruckBump(root, 'wrongWaySecs', truckIndex, dt);
        shiftTruckBump(root, 'wrongWayTiles', truckIndex, Math.hypot(pos.x - prev.x, pos.y - prev.y));
      }
    }
  }
  return started;
}

// --- Phrase pool -----------------------------------------------------------
// Transcribed from the approved design pool; `when` is a truth gate over the
// report context (flags/comparisons joined by &), `one` the singular variant,
// `exact` wording for one specific count, `nFrom` which count {n} means.
export const POOL = {
  "work.perfect": [
    {"t": "All zones approved. The inspector did not raise his voice once.", "id": "work.perfect.0"},
    {"t": "Every stack photographed, every photograph acceptable. A quiet shift.", "id": "work.perfect.1"},
    {"t": "Nothing was damaged. The repair station was not consulted.", "when": "noDamage", "id": "work.perfect.2"},
    {"t": "The warehouse is as it should be. This has been noted.", "id": "work.perfect.3"},
    {"t": "{n} photographs, all of them sharp.", "exact": {"17": "Seventeen photographs, all of them sharp."}, "nFrom": "photos", "one": "One photograph, and it is sharp.", "id": "work.perfect.4"},
    {"t": "A clean shift. The cones were placed out of habit, not need.", "when": "conesPlaced>0", "id": "work.perfect.5"},
    {"t": "No deductions. The form has been filed under 'uneventful', approvingly.", "id": "work.perfect.6"},
    {"t": "Everything stands where it belongs. The bots have been stood down.", "id": "work.perfect.7"},
  ],
  "work.clean": [
    {"t": "All zones filled. The remaining deductions have been accepted by all parties.", "id": "work.clean.0"},
    {"t": "The shift is complete. A few boxes carry their history with them.", "when": "lostCrash>0", "id": "work.clean.1"},
    {"t": "Everything is in place, more or less where the tape says it should be.", "id": "work.clean.2"},
    {"t": "Zones approved, with remarks. The remarks are minor and already fading.", "id": "work.clean.3"},
    {"t": "The warehouse is tidy enough that the inspector only sighed once.", "id": "work.clean.4"},
    {"t": "Complete. What could be better has been photographed and forgiven.", "when": "photosBad>0", "id": "work.clean.5"},
  ],
  "work.messy": [
    {"t": "It was that kind of shift. Everything stands where it should, in the end.", "id": "work.messy.0"},
    {"t": "All zones filled. The route there will not be examined further.", "id": "work.messy.1"},
    {"t": "The shift is complete. The floor has seen things.", "id": "work.messy.2"},
    {"t": "Everything arrived. Some of it arrived differently than it left.", "id": "work.messy.3"},
    {"t": "Zones filled, dignity intact. That is the whole report.", "id": "work.messy.4"},
    {"t": "The warehouse survived the shift. The shift survived the warehouse.", "id": "work.messy.5"},
  ],
  "work.time": [
    {"t": "All zones filled in {mins} minutes. The bots are still catching up.", "tag": "fast", "id": "work.time.0"},
    {"t": "A brisk shift. The inspector's camera barely cooled down.", "tag": "fast", "id": "work.time.1"},
    {"t": "Done before the coffee. There is no coffee, but still.", "tag": "fast", "id": "work.time.2"},
    {"t": "The shift took {mins} minutes. Thoroughness has been recorded.", "tag": "slow", "id": "work.time.3"},
    {"t": "A long shift. The warehouse was considered from every angle.", "tag": "slow", "id": "work.time.4"},
    {"t": "{mins} minutes. The bots took turns resting, briefly.", "tag": "slow", "exact": {"20": "Twenty minutes, give or take a second shift."}, "id": "work.time.5"},
    {"t": "No one hurried. The boxes appreciated it.", "tag": "slow", "id": "work.time.6"},
  ],
  "photos": [
    {"t": "{n} photographs taken. The inspector has opinions about two of them.", "nFrom": "photos", "when": "photosBad==2&photos>=2", "id": "photos.0"},
    {"t": "One photograph could be better. It has been kept anyway, for honesty.", "when": "photosBad==1", "id": "photos.1"},
    {"t": "The inspector retook {n} photographs. Perfection was approached, then accepted.", "nFrom": "retakes", "when": "retakes>0", "one": "The inspector retook one photograph. Perfection was approached, then accepted.", "id": "photos.2"},
    {"t": "Every zone posed. Some posed better than others.", "id": "photos.3"},
    {"t": "The group photographs are in. The bots look professional.", "when": "areaPhotos>0", "id": "photos.4"},
    {"t": "No photograph needed retaking. The inspector checked twice.", "when": "retakes==0&photos>0", "id": "photos.5"},
    {"t": "The final photograph took some arranging. The bots arranged.", "id": "photos.6"},
    {"t": "All areas photographed. The album is complete.", "when": "areaPhotos>0", "id": "photos.7"},
  ],
  "oil": [
    {"t": "The cleaner cleaned {n} spills and has said nothing, but we know.", "nFrom": "oilCleaned", "when": "oilCleaned>0", "one": "The cleaner cleaned one spill and has said nothing, but we know.", "id": "oil.0"},
    {"t": "Oil was spilled. Oil was cleaned. The floor remembers.", "when": "oilCleaned>0&oilLeft==0", "id": "oil.1"},
    {"t": "{n} spills, all cleaned. The cleaner has been thanked in writing.", "nFrom": "oilCleaned", "when": "oilCleaned>0&oilLeft==0", "one": "One spill, all cleaned. The cleaner has been thanked in writing.", "id": "oil.2"},
    {"t": "The floor is clean again. The cleaner made sure of it personally.", "when": "oilCleaned>0&oilLeft==0", "id": "oil.3"},
    {"t": "Oil reached places oil should not reach. The cleaner reached them too.", "when": "oilSpilled>0", "id": "oil.4"},
    {"t": "No oil was spilled. The cleaner had a quiet shift and is suspicious.", "when": "oilSpilled==0", "id": "oil.5"},
    {"t": "Extra cleaners were called in. They came. They cleaned. They left.", "when": "reinforcements>0", "id": "oil.6"},
    {"t": "The spill was large. The response was larger.", "when": "oilDropsCleaned>=20", "id": "oil.7"},
    {"t": "Some oil remains, in the manner of a signature.", "when": "oilLeft>0", "id": "oil.8"},
    {"t": "The cleaner cleaned around the truck. The truck did not move. It worked out.", "when": "oilCleaned>0", "weight": 0.4, "id": "oil.9"},
  ],
  "barrels": [
    {"t": "{n} barrels leaked. Each was taped, filled, and forgiven.", "exact": {"3": "Three barrels leaked. All three were taped, filled, and forgiven."}, "nFrom": "barrelsLeaked", "when": "barrelsLeaked>0&partFull==0", "one": "One barrel leaked. It was taped, filled, and forgiven.", "id": "barrels.0"},
    {"t": "One barrel is still part-full. It knows. We know.", "when": "partFull==1", "id": "barrels.1"},
    {"t": "No barrels were harmed.", "when": "barrelsLeaked==0", "id": "barrels.2"},
    {"t": "The sorter refilled {n} barrels, one patient minute at a time.", "nFrom": "barrelsRefilled", "when": "barrelsRefilled>0", "one": "The sorter refilled one barrel, one patient minute at a time.", "id": "barrels.3"},
    {"t": "A barrel leaked for most of the shift. It has been stopped and refilled.", "when": "barrelsLeaked>0&partFull==0", "id": "barrels.4"},
    {"t": "The barrels are full. The tape is holding. The report is satisfied.", "when": "barrels>0&partFull==0", "id": "barrels.5"},
    {"t": "One barrel was repaired twice. It has had a day.", "when": "barrelRepairedTwice", "id": "barrels.6"},
    {"t": "Oil left a barrel and returned to it. The circle is closed.", "when": "barrelsLeaked>0&barrelsRefilled>0", "id": "barrels.7"},
  ],
  "boxes": [
    {"t": "{n} boxes were repaired. The repair station earned its corner.", "nFrom": "boxesRepaired", "when": "boxesRepaired>0", "one": "One box was repaired. The repair station earned its corner.", "id": "boxes.0"},
    {"t": "One box remains damaged. It stands anyway.", "when": "stillDamaged==1", "id": "boxes.1"},
    {"t": "No boxes were damaged. The cones stood down early.", "when": "boxesDamagedEver==0", "id": "boxes.2"},
    {"t": "The repair station ran most of the shift. It does not complain.", "when": "boxesRepaired>=3", "id": "boxes.3"},
    {"t": "Every damaged box was repaired. The tape budget has been noted.", "when": "boxesRepaired>0&stillDamaged==0", "id": "boxes.4"},
    {"t": "A box was damaged, repaired, and damaged again. Persistence, recorded.", "when": "boxesRepaired>0&stillDamaged>0", "weight": 0.4, "id": "boxes.5"},
    {"t": "The boxes that could be fixed were fixed.", "when": "boxesRepaired>0", "id": "boxes.6"},
    {"t": "Damage was done and undone. Net: a shift.", "when": "boxesRepaired>0", "id": "boxes.7"},
  ],
  "cleaner": [
    {"t": "The cleaner cleaned {n} skid marks. The floor is almost innocent again.", "nFrom": "skidCleaned", "when": "skidCleaned>0", "one": "The cleaner cleaned one skid mark. The floor is almost innocent again.", "id": "cleaner.0"},
    {"t": "Reinforcements were called. The cleaners divided the floor without discussion.", "when": "reinforcements>0", "id": "cleaner.1"},
    {"t": "The cleaner worked the whole shift and asked for nothing.", "when": "cleanerWorked", "id": "cleaner.2"},
    {"t": "By the end, the cleaner was cleaning places that were already clean. Habit.", "when": "skidCleaned>=10", "weight": 0.5, "id": "cleaner.3"},
    {"t": "The cleaner finished early and waited, brush down, for something to happen.", "when": "!cleanerWorked", "id": "cleaner.4"},
    {"t": "Oil, skid marks, and one mysterious stain: all handled.", "when": "oilCleaned>0&skidCleaned>0", "id": "cleaner.5"},
    {"t": "The cleaner has seen the underside of every stack. It says nothing.", "when": "cleanerWorked", "id": "cleaner.6"},
    {"t": "A second cleaner arrived, looked at the floor, and understood.", "when": "reinforcements>0", "id": "cleaner.7"},
  ],
  "cone.runover": [
    {"t": "The cone bot was run over. It has forgiven. It does not forget.", "when": "n>=1", "id": "cone.runover.0"},
    {"t": "The cone bot was run over {n} times. A pattern has been noted, gently.", "when": "n>=2", "id": "cone.runover.1"},
    {"t": "The cone bot spent part of the shift under a truck. It is fine now.", "when": "n>=1", "id": "cone.runover.2"},
    {"t": "The cone bot was flattened once. It recovered with dignity.", "when": "n==1", "id": "cone.runover.3"},
    {"t": "Nobody ran over the cone bot. A personal best for everyone.", "when": "n==0", "id": "cone.runover.4"},
    {"t": "The cone bot was run over and got up and placed another cone. Professional.", "when": "n>=1&conesPlaced>0", "id": "cone.runover.5"},
    {"t": "The cone bot has requested a wider aisle. The request is pending.", "when": "n>=2", "id": "cone.runover.6"},
    {"t": "Twice under the wheels, twice back on duty. The cone bot endures.", "when": "n==2", "id": "cone.runover.7"},
  ],
  "cone.work": [
    {"t": "The cone bot placed {n} cones. Each one meant.", "nFrom": "conesPlaced", "when": "conesPlaced>0", "one": "The cone bot placed one cone. Each one meant.", "id": "cone.work.0"},
    {"t": "A cone was beyond reach and was lasered. It did not suffer.", "when": "conesLasered>=1", "id": "cone.work.1"},
    {"t": "{n} cones were lasered. The cone bot does not discuss it.", "nFrom": "conesLasered", "when": "conesLasered>0", "one": "One cone was lasered. The cone bot does not discuss it.", "id": "cone.work.2"},
    {"t": "Every cone was retrieved. The floor is cone-free, briefly.", "when": "conesRetrieved>0&conesPresent==0", "id": "cone.work.3"},
    {"t": "The cone bot guarded a damaged box for most of the shift. Vigilant.", "when": "stillDamaged>0&conesPlaced>0", "weight": 0.5, "id": "cone.work.4"},
    {"t": "Cones were placed, cones were collected. The cycle continues.", "when": "conesPlaced>0&conesRetrieved>0", "id": "cone.work.5"},
  ],
  "bots.runover": [
    {"t": "The {bot} was run over once. The incident has been logged and closed.", "when": "n==1", "id": "bots.runover.0"},
    {"t": "The {bot} was run over {n} times. It now checks both ways, twice.", "when": "n>=2", "id": "bots.runover.1"},
    {"t": "No bots were run over. The warehouse exhales.", "when": "runOverTotal==0", "id": "bots.runover.2"},
    {"t": "The {bot} and the truck occupied the same place. Briefly.", "when": "n>=1", "id": "bots.runover.3"},
    {"t": "The {bot} was flattened and recovered. No hard feelings were recorded.", "when": "n>=1", "id": "bots.runover.4"},
    {"t": "Bots were run over. Bots got up. The shift continued.", "when": "runOverTotal>=2", "id": "bots.runover.5"},
    {"t": "The inspector was nearly run over. The photograph was still taken.", "when": "inspectorFled&inspectorRunOver==0", "id": "bots.runover.6"},
    {"t": "The tape bot was run over mid-line. The line survived.", "when": "tapeRunOver>0", "id": "bots.runover.7"},
  ],
  "bots.exploded": [
    {"t": "The {bot} exploded. It was replaced. The shift continued.", "when": "exploded>0", "id": "bots.exploded.0"},
    {"t": "One bot did not finish the shift. It has been remembered in the report.", "when": "exploded==1", "id": "bots.exploded.1"},
    {"t": "The {bot} exploded and returned, as is tradition.", "when": "exploded>0", "id": "bots.exploded.2"},
    {"t": "An explosion occurred. Nobody was blamed. The {bot} is back.", "when": "exploded>0", "id": "bots.exploded.3"},
  ],
  "flees": [
    {"t": "Bots fled the truck {n} times. The truck was, perhaps, enthusiastic.", "nFrom": "fleesFromTruck", "when": "fleesFromTruck>0", "one": "Bots fled the truck once. The truck was, perhaps, enthusiastic.", "id": "flees.0"},
    {"t": "The {bot} fled {n} times. It has strong survival instincts.", "when": "n>0", "one": "The {bot} fled once. It has strong survival instincts.", "id": "flees.1"},
    {"t": "No bot needed to flee. A calm warehouse.", "when": "fleesTotal==0", "id": "flees.2"},
    {"t": "The bots scattered often and regrouped every time.", "when": "fleesTotal>=5", "id": "flees.3"},
    {"t": "The {bot} fled into a corner and thought about things.", "when": "n>0", "weight": 0.5, "id": "flees.4"},
    {"t": "Fleeing was frequent. Catching was not attempted.", "when": "fleesTotal>=8", "id": "flees.5"},
    {"t": "The warehouse parted before the truck, repeatedly.", "when": "fleesFromTruck>=5", "id": "flees.6"},
    {"t": "The {bot} has learned the sound of the truck. It leaves early now.", "when": "n>=3", "id": "flees.7"},
  ],
  "horn": [
    {"t": "The horn was used for {secs} seconds. The bots have heard.", "when": "hornSecs>=1", "id": "horn.0"},
    {"t": "The horn sounded {n} times. Each time, the warehouse listened.", "nFrom": "hornCount", "when": "hornCount>0", "one": "The horn sounded once. The warehouse listened.", "id": "horn.1"},
    {"t": "The horn was not used. The bots worked in peace.", "when": "hornCount==0", "id": "horn.2"},
    {"t": "One long honk was recorded. Its meaning remains with the driver.", "when": "hornCount==1&hornSecs>=2", "id": "horn.3"},
    {"t": "The horn sounded {n} times. The bots worked faster each time.", "nFrom": "boostsGiven", "when": "boostsGiven>0", "one": "The horn sounded once. The bots worked faster.", "id": "horn.4"},
    {"t": "Horn usage was extensive. The report makes no judgement, only notes.", "when": "hornSecs>=10", "id": "horn.5"},
    {"t": "{n} bots were greeted. Morale, presumably.", "nFrom": "greetings", "when": "greetings>=3", "one": "One bot was greeted. Morale, presumably.", "id": "horn.6"},
    {"t": "A short honk, once. Restraint has been recorded.", "when": "hornCount==1&hornSecs<2", "id": "horn.7"},
  ],
  "skid": [
    {"t": "{km} km of skid marks were laid down. The floor is a diary.", "when": "skidKm>=0.3", "id": "skid.0"},
    {"t": "Skid marks: {km} km. The cleaner has read them all.", "when": "skidKm>=0.3", "id": "skid.1"},
    {"t": "Hardly any skid marks. The driving was, dare we say, smooth.", "when": "skidKm<0.3", "id": "skid.2"},
    {"t": "The truck wrote {km} km on the floor. The cleaner erased it.", "when": "skidKm>=0.3", "id": "skid.3"},
    {"t": "Corners were taken with commitment. {km} km of evidence.", "when": "skidKm>=0.3", "id": "skid.4"},
    {"t": "The skid marks formed patterns. The patterns were cleaned.", "when": "skidKm>=0.3&skidCleaned>0", "id": "skid.5"},
    {"t": "Braking was frequent and late. {km} km of it.", "when": "skidKm>=0.3", "id": "skid.6"},
    {"t": "The floor kept the receipts: {km} km.", "when": "skidKm>=0.3", "id": "skid.7"},
  ],
  "reverse": [
    {"t": "A third of the shift was in reverse. The driver sees the world backwards, confidently.", "when": "reverseThird", "id": "reverse.0"},
    {"t": "Reverse was used extensively. The beeping is still echoing.", "when": "reverseShare>=0.3", "id": "reverse.1"},
    {"t": "Hardly any reversing. Forward, mostly, as intended.", "when": "reverseShare<0.05&driveSecs>30", "id": "reverse.2"},
    {"t": "The truck reversed {km} km. The bots learned to watch the back.", "when": "reverseKm>=0.2", "id": "reverse.3"},
    {"t": "Much of the shift happened backwards. It worked.", "when": "reverseShare>=0.4", "id": "reverse.4"},
    {"t": "The driver reversed into the parking spot. Style has been noted.", "when": "parkingReverse", "id": "reverse.5"},
  ],
  "crashes": [
    {"t": "The walls were touched {n} times. They remain walls.", "nFrom": "wallCrashes", "when": "wallCrashes>0", "one": "The walls were touched once. They remain walls.", "id": "crashes.0"},
    {"t": "Stacks were bumped {n} times. Most forgave.", "nFrom": "stackCrashes", "when": "stackCrashes>0", "one": "A stack was bumped once. It forgave.", "id": "crashes.1"},
    {"t": "No crashes were recorded. The warehouse is impressed, quietly.", "when": "crashTotal==0", "id": "crashes.2"},
    {"t": "One solid crash. The cones arrived promptly.", "when": "crashTotal==1", "id": "crashes.3"},
    {"t": "The truck met a wall. The wall won, as usual.", "when": "wallCrashes>0", "id": "crashes.4"},
    {"t": "Crashing was minimal. The insurance form stayed blank.", "when": "crashTotal>=1&crashTotal<=2", "id": "crashes.5"},
    {"t": "Several stacks were nudged into new arrangements.", "when": "stackCrashes>=3", "id": "crashes.6"},
    {"t": "The building absorbed {n} impacts without comment.", "nFrom": "wallCrashes", "when": "wallCrashes>0", "one": "The building absorbed one impact without comment.", "id": "crashes.7"},
  ],
  "tape": [
    {"t": "The tape around {colour} took a detour through the zone. The tape bot has been informed.", "when": "tapeSurviving", "weight": 3, "id": "tape.0"},
    {"t": "A tape line wandered and was redrawn. Order restored.", "when": "tapeHeals>0", "id": "tape.1"},
    {"t": "The tape bot drew every line straight. It is proud, quietly.", "when": "tapeDetours==0&tapeHeals==0&tapesComplete>0", "id": "tape.2"},
    {"t": "One tape boundary was creative. It has been corrected.", "when": "tapeDetours>0", "id": "tape.3"},
    {"t": "The tape bot refused to move once, loudly. The line was finished.", "when": "tapeRefusals>0", "id": "tape.4"},
    {"t": "All zones were taped. The boundaries are where boundaries should be.", "when": "tapesComplete>0", "id": "tape.5"},
    {"t": "The tape ran through a stack's personal space. Apologies were made.", "when": "tapeDetours>0", "id": "tape.6"},
    {"t": "The tape bot's lines were inspected. They pass.", "when": "tapesComplete>0", "id": "tape.7"},
  ],
  "sorter": [
    {"t": "The sorter sorted {n} stacks into order. Order is its whole thing.", "nFrom": "sorterJobs", "when": "sorterJobs>0", "one": "The sorter sorted one stack into order. Order is its whole thing.", "id": "sorter.0"},
    {"t": "The sorter chased {n} intruders from its station. The station is sacred.", "nFrom": "sorterChases", "when": "sorterChases>0", "one": "The sorter chased one intruder from its station. The station is sacred.", "id": "sorter.1"},
    {"t": "A stack was rebuilt in the correct order. The sorter insists on this.", "when": "sorterJobs>0", "id": "sorter.2"},
    {"t": "The sorter refilled a barrel and sorted a stack, in that order, correctly.", "when": "barrelsRefilled>0&sorterJobs>0", "id": "sorter.3"},
    {"t": "Nobody entered the sorter's station. Lessons have been learned.", "when": "sorterJobs>0&sorterChases==0", "id": "sorter.4"},
    {"t": "The sorter worked without interruption. Rare. Noted.", "when": "sorterJobs>0&sorterChases==0", "id": "sorter.5"},
  ],
  "fixbot": [
    {"t": "The fix bot stood {n} tumbled boxes upright. Gravity was negotiated with.", "nFrom": "fixRights", "when": "fixRights>0", "one": "The fix bot stood one tumbled box upright. Gravity was negotiated with.", "id": "fixbot.0"},
    {"t": "One box fell over. The fix bot had opinions and tools.", "when": "fixRights==1", "id": "fixbot.1"},
    {"t": "Nothing tumbled. The fix bot waited, ready, all shift.", "when": "fixRights==0", "id": "fixbot.2"},
    {"t": "The fix bot righted a barrel. Carefully. It remembers the oil.", "when": "fixBarrelRights>0", "id": "fixbot.3"},
    {"t": "Tumbled boxes: {n}. Standing boxes now: all of them.", "nFrom": "fixRights", "when": "fixRights>0", "one": "Tumbled boxes: one. Standing boxes now: all of them.", "id": "fixbot.4"},
    {"t": "The fix bot unfolded, worked, and folded away. A complete performance.", "when": "fixRights>0", "id": "fixbot.5"},
  ],
  "inspector": [
    {"t": "The inspector walked {km} km taking photographs. The album is full.", "when": "inspectorKm>=0.2", "id": "inspector.0"},
    {"t": "The inspector waited for the last zone with professional patience.", "when": "photos>0", "id": "inspector.1"},
    {"t": "Photographs were taken from every angle the warehouse allows.", "when": "photos>=3", "id": "inspector.2"},
    {"t": "The inspector posed the bots and the bots posed.", "when": "areaPhotos>0", "id": "inspector.3"},
    {"t": "One zone was photographed late. It was worth the wait.", "when": "photos>0", "weight": 0.4, "id": "inspector.4"},
    {"t": "The inspector has seen everything. The report is his.", "when": "photos>0", "id": "inspector.5"},
  ],
  "parking": [
    {"t": "The truck was parked neatly. The shift ends as it should.", "when": "parkingNeat", "id": "parking.0"},
    {"t": "The truck is parked at an angle. It stands there confidently.", "when": "parkingCrooked", "id": "parking.1"},
    {"t": "Parking was achieved. Precision is a separate matter.", "when": "parkingCrooked", "id": "parking.2"},
    {"t": "The truck reversed into the spot in one motion. Showmanship, recorded.", "when": "parkingReverse", "id": "parking.3"},
    {"t": "The truck stands where it stands. The shift is over either way.", "when": "parkingWhere", "id": "parking.4"},
    {"t": "A perfect park. The inspector considered photographing it.", "when": "parkingPerfect", "id": "parking.5"},
  ],
  "camera": [
    {"t": "The driver worked mostly from the cab today.", "when": "cameraCab", "id": "camera.0"},
    {"t": "The shift was driven from above, like weather.", "when": "cameraOv", "id": "camera.1"},
    {"t": "The chase camera did most of the work. The driver likes a view.", "when": "cameraChase", "id": "camera.2"},
    {"t": "Cab and overview shared the shift. Both were used well.", "when": "cameraShared", "id": "camera.3"},
    {"t": "The driver never left the cab. The warehouse came to him.", "when": "cameraCabOnly", "id": "camera.4"},
    {"t": "Mostly overview. The driver prefers the whole picture.", "when": "cameraOv", "id": "camera.5"},
  ],
  "player": [
    {"t": "The driver and the warehouse reached an understanding.", "id": "player.0"},
    {"t": "It was a shift. The boxes are stacked, the bots are standing.", "id": "player.1"},
    {"t": "The driver left the warehouse better than the middle of the shift suggested.", "when": "lostTotal>0", "id": "player.2"},
    {"t": "Everyone did their job. Some did it twice.", "id": "player.3"},
    {"t": "The shift had a middle that will not be discussed. The end was fine.", "id": "player.4"},
    {"t": "The warehouse is ready for the next shift. So, presumably, is the driver.", "id": "player.5"},
    {"t": "Work was done. Photographs were taken. That is a shift.", "id": "player.6"},
    {"t": "The driver has clocked out. The bots remain, tidying.", "id": "player.7"},
  ],
  "rare": [
    {"t": "The cone bot was run over, lasered a cone, and placed another. A full day.", "when": "coneRunOver>0&conesLasered>0&conesPlaced>0", "id": "rare.0"},
    {"t": "At one point every bot was fleeing something. It resolved.", "when": "fleesTotal>=10&fleeKinds>=4", "id": "rare.1"},
    {"t": "The horn, the skid marks, and the oil tell the same story.", "when": "hornSecs>=5&skidKm>=0.5&oilSpilled>0", "id": "rare.2"},
    {"t": "A barrel, a cone, and a tape line walk into a zone. All were photographed.", "when": "barrelsLeaked>0&conesPlaced>0&tapesComplete>0&photos>0", "id": "rare.3"},
    {"t": "The cleaner cleaned a skid mark that spelled something. It is gone now.", "when": "skidCleaned>=5", "id": "rare.4"},
    {"t": "The inspector photographed a zone twice because the bots posed better the second time.", "when": "retakes>0&areaPhotos>0", "id": "rare.5"},
    {"t": "Somewhere in the warehouse, a cone stands where no cone is needed. It stands proudly.", "when": "conesPresent>0", "id": "rare.6"},
    {"t": "The shift contained multitudes. The report contains three sentences.", "when": "busy", "id": "rare.7"},
    {"t": "The tape bot and the sorter disagreed about a boundary. The tape won.", "when": "tapeDetours>0&sorterJobs>0", "id": "rare.8"},
    {"t": "Nothing exploded, nobody was flattened, the oil stayed in the barrels. Frame it.", "when": "exploded==0&runOverTotal==0&barrelsLeaked==0", "id": "rare.9"},
  ],
  "wrongway": [
    {"t": "The driver entered through the exit. The doors have been informed.", "when": "n==1", "id": "wrongway.0"},
    {"t": "The one-way doors were used the other way {n} times. Noted.", "when": "n>=2", "id": "wrongway.1"},
    {"t": "No door was entered against the flow. The arrows approve.", "when": "n==0", "id": "wrongway.2"},
    {"t": "Wrong way for {secs} seconds. The bots stepped aside.", "when": "wrongWaySecs>=1", "id": "wrongway.3"},
    {"t": "The exit was used as an entrance. Twice.", "when": "n==2", "id": "wrongway.4"},
    {"t": "One-way signs were treated as suggestions {n} times.", "when": "n>=1", "one": "One-way signs were treated as suggestions once.", "id": "wrongway.5"},
    {"t": "The driver came through the wrong door and kept going.", "when": "n>=1", "id": "wrongway.6"},
    {"t": "Every door was entered the right way round.", "when": "n==0", "id": "wrongway.7"},
  ],
  "multiplayer": [
    {"t": "Four drivers, one warehouse. The warehouse coped.", "when": "players==4", "id": "multiplayer.0"},
    {"t": "The drivers shared the aisles and mostly shared the credit.", "when": "players>=2", "id": "multiplayer.1"},
    {"t": "One truck honked. All trucks were blamed equally.", "when": "players>=2&hornTotal>0", "id": "multiplayer.2"},
    {"t": "The party finished the shift together. The bots noticed the teamwork.", "when": "players>=2&finished", "id": "multiplayer.3"},
    {"t": "Trucks were parked. Plural. Neatly, mostly.", "when": "players>=2&finished", "id": "multiplayer.4"},
    {"t": "The warehouse survived being helped by everyone at once.", "when": "players>=3", "id": "multiplayer.5"},
  ],
  "daily": [
    {"t": "The daily shift is filed. Same warehouse tomorrow, different mess.", "tag": "daily", "id": "daily.0"},
    {"t": "Today's warehouse has been dealt with. Tomorrow's is already loading.", "tag": "daily", "id": "daily.1"},
    {"t": "The bays keep coming. The report keeps up.", "tag": "endless", "id": "daily.2"},
    {"t": "Another bay banked. The bots do not ask how many are left.", "tag": "endless", "id": "daily.3"},
  ],
};

const SEVERITY = { zero: 0.55, low: 0.8, high: 1.25, extreme: 1.8 };
const bucketOf = (v, low, high, extreme) =>
  v <= 0 ? 'zero' : v >= extreme ? 'extreme' : v >= high ? 'high' : 'low';
const sumKinds = (m) => BOT_KINDS.reduce((n, k) => n + num(m?.[k]), 0);
const topKind = (m, exclude = null) => BOT_KINDS
  .filter((k) => k !== exclude)
  .sort((a, b) => num(m?.[b]) - num(m?.[a]) || BOT_KINDS.indexOf(a) - BOT_KINDS.indexOf(b))[0];

// Flatten stats + derived final state into the context templates gate on.
// derived: {zones, lostTotal, lostCrash, photos, photosBad, areaPhotos,
// timeSecs, stillDamaged, barrels, partFull, oilLeft, conesPresent,
// tapesComplete, tapeColour, parking, parkingPerfect, daily, endless,
// players, finished, localTruck, party, camera:{cab,ov,chase}, sorterPresent,
// fixPresent}. In a party the player line aggregates every truck (and the
// camera is left out) so the whole party reads the same report; solo it is
// the local truck's counters.
export function buildShiftContext(shift, derived = {}) {
  const s = normalizeShift(shift);
  const d = derived;
  const party = !!d.party;
  const truck = party ? null : (d.localTruck ?? 0);
  const per = (arr) => party
    ? (arr || []).reduce((n, v) => n + num(v), 0)
    : num(arr?.[truck]);
  const hornCount = per(s.hornCount), hornSecs = per(s.hornSecs);
  const driveSecs = per(s.driveSecs), reverseSecs = per(s.reverseSecs);
  const reverseShare = driveSecs > 0 ? reverseSecs / driveSecs : 0;
  const wallCrashes = per(s.wallCrashes), stackCrashes = per(s.stackCrashes);
  const runOverTotal = sumKinds(s.runOver), exploded = sumKinds(s.botExplosions);
  const fleesTotal = sumKinds(s.flees);
  const boxesDamagedEver = s.boxesRepaired + num(d.stillDamaged);
  const cam = !party && d.camera ? d.camera : null;
  const camTotal = cam ? num(cam.cab) + num(cam.ov) + num(cam.chase) : 0;
  const camShare = (v) => (camTotal > 0 ? num(v) / camTotal : 0);
  const parking = d.parking || null;
  const ctx = {
    shift: s, derived: d, party,
    photos: num(d.photos) || s.photosTaken, photosBad: num(d.photosBad),
    areaPhotos: num(d.areaPhotos), retakes: s.retakes,
    lostTotal: num(d.lostTotal), lostCrash: num(d.lostCrash),
    timeSecs: num(d.timeSecs), mins: Math.max(1, Math.round(num(d.timeSecs) / 60)),
    oilCleaned: s.oilCleaned, oilDropsCleaned: s.oilDropsCleaned,
    oilSpilled: s.oilSpilledDrops, oilLeft: num(d.oilLeft),
    reinforcements: s.cleanerReinforcements,
    barrels: num(d.barrels), partFull: num(d.partFull),
    barrelsLeaked: s.barrelsLeaked, barrelsRefilled: s.barrelsRefilled,
    barrelRepairedTwice: Object.values(s.barrelRepairCounts).some((n) => n >= 2) ? 1 : 0,
    boxesRepaired: s.boxesRepaired, stillDamaged: num(d.stillDamaged), boxesDamagedEver,
    noDamage: boxesDamagedEver === 0 && s.barrelsLeaked === 0 && num(d.lostCrash) === 0 ? 1 : 0,
    skidCleaned: s.skidCleaned, skidKm: s.skidTiles * TILE_KM,
    cleanerWorked: s.oilCleaned + s.skidCleaned > 0 ? 1 : 0,
    coneRunOver: s.runOver.cone, runOverTotal,
    tapeRunOver: s.runOver.tape, inspectorRunOver: s.runOver.inspector,
    inspectorFled: s.flees.inspector > 0 ? 1 : 0,
    conesPlaced: s.conesPlaced, conesLasered: s.conesLasered,
    conesRetrieved: s.conesRetrieved, conesPresent: num(d.conesPresent),
    exploded, fleesTotal, fleesFromTruck: s.fleesFromTruck,
    fleeKinds: BOT_KINDS.filter((k) => s.flees[k] > 0).length,
    greetings: s.greetings, firstGreetings: s.firstGreetings, boostsGiven: s.boostsGiven,
    botsBoosted: s.botsBoosted, idleEvacuated: s.idleEvacuated,
    hornCount, hornSecs, hornTotal: (s.hornCount || []).reduce((n, v) => n + num(v), 0),
    reverseShare, reverseThird: reverseShare >= 0.25 && reverseShare <= 0.45 ? 1 : 0,
    reverseKm: per(s.reverseTiles) * TILE_KM, driveSecs,
    truckKm: per(s.truckTiles) * TILE_KM,
    wallCrashes, stackCrashes, crashTotal: wallCrashes + stackCrashes,
    wrongWay: per(s.wrongWayCount), wrongWaySecs: per(s.wrongWaySecs),
    wrongWayKm: per(s.wrongWayTiles) * TILE_KM,
    tapeDetours: s.tapeDetours, tapeHeals: s.tapeHeals, tapeRefusals: s.tapeRefusals,
    tapesComplete: num(d.tapesComplete), tapeSurviving: d.tapeColour ? 1 : 0,
    colour: d.tapeColour || 'red',
    sorterJobs: s.sorterJobs, sorterChases: s.sorterChases,
    fixRights: s.fixRights, fixBarrelRights: s.fixBarrelRights,
    inspectorKm: s.inspectorTiles * TILE_KM,
    parkingNeat: parking === 'neat' ? 1 : 0,
    parkingCrooked: parking === 'crooked' ? 1 : 0,
    parkingWhere: parking === 'where' ? 1 : 0,
    parkingPerfect: d.parkingPerfect ? 1 : 0,
    parkingReverse: (party ? (s.parkedReverse || []).some((v) => num(v) > 0)
      : num(s.parkedReverse?.[truck]) > 0) && parking !== 'where' && parking ? 1 : 0,
    cameraCab: camShare(cam?.cab) >= 0.6 ? 1 : 0,
    cameraOv: camShare(cam?.ov) >= 0.6 ? 1 : 0,
    cameraChase: camShare(cam?.chase) >= 0.6 ? 1 : 0,
    cameraShared: camShare(cam?.cab) >= 0.25 && camShare(cam?.ov) >= 0.25 ? 1 : 0,
    cameraCabOnly: camShare(cam?.cab) >= 0.95 ? 1 : 0,
    cameraTotal: camTotal,
    players: Math.max(1, num(d.players) || 1), finished: d.finished === false ? 0 : 1,
    daily: d.daily ? 1 : 0, endless: d.endless ? 1 : 0,
  };
  ctx.busy = (runOverTotal + fleesTotal + s.conesPlaced + s.oilCleaned + s.skidCleaned
    + ctx.crashTotal + hornCount + s.sorterJobs + s.fixRights) >= 25 ? 1 : 0;
  return ctx;
}

function whenOk(when, ctx, n) {
  if (!when) return true;
  return when.split('&').every((term) => {
    const m = term.match(/^(!?)([A-Za-z]+)(>=|<=|==|>|<)?(-?[\d.]+)?$/);
    if (!m) return false;
    const [, not, field, op, raw] = m;
    const v = field === 'n' ? n : num(ctx[field]);
    if (!op) return not ? v <= 0 : v > 0;
    const target = Number(raw);
    return op === '>=' ? v >= target : op === '<=' ? v <= target
      : op === '==' ? v === target : op === '>' ? v > target : v < target;
  });
}

export function templateEligible(tpl, ctx, n = ctx.n ?? 0) {
  return whenOk(tpl.when, ctx, n);
}

const fmtKm = (km) => (km >= 1 ? String(Math.round(km * 10) / 10) : String(Math.round(km * 100) / 100));
const fmtSecs = (secs) => (secs >= 10 ? String(Math.round(secs)) : String(Math.round(secs * 10) / 10));

// Renders one template; event supplies {n, km, bot} when they differ from ctx.
export function renderTemplate(tpl, ctx, event = {}) {
  const n = tpl.nFrom ? num(ctx[tpl.nFrom]) : (event.n ?? num(ctx.n));
  let text = tpl.exact?.[String(n)] || (n === 1 && tpl.one) || tpl.t;
  const values = {
    n: String(n), km: fmtKm(event.km ?? ctx.skidKm ?? 0),
    secs: fmtSecs(event.secs ?? ctx.hornSecs ?? 0), mins: String(ctx.mins || 1),
    bot: BOT_NAMES[event.botKind] || event.bot || 'cleaner', colour: ctx.colour || 'red',
  };
  text = text.replace(/\{(\w+)\}/g, (whole, k) => values[k] ?? whole);
  if (values.secs === '1') text = text.replace('1 seconds', '1 second');
  if (values.mins === '1') text = text.replace('1 minutes', '1 minute');
  return text;
}

// Anti-repeat memory: {shift: reports so far, templates:{id:lastShift},
// events:{stat:lastShift}} in localStorage under SHIFT_MEMORY_KEY.
export function readShiftMemory(storage) {
  try {
    const raw = storage?.getItem(SHIFT_MEMORY_KEY);
    const m = raw ? JSON.parse(raw) : null;
    if (m && typeof m === 'object') {
      return { shift: num(m.shift), templates: m.templates || {}, events: m.events || {} };
    }
  } catch { /* a broken memory must never break the report */ }
  return { shift: 0, templates: {}, events: {} };
}

export function recordShiftReport(storage, report) {
  const memory = readShiftMemory(storage);
  const idx = memory.shift;
  for (const line of report.lines) {
    memory.templates[line.templateId] = idx;
    memory.events[line.stat] = idx;
  }
  memory.shift = idx + 1;
  // Prune long-cooled entries so the object stays small.
  for (const map of [memory.templates, memory.events]) {
    for (const [k, v] of Object.entries(map)) if (idx - v > 25) delete map[k];
  }
  try { storage?.setItem(SHIFT_MEMORY_KEY, JSON.stringify(memory)); } catch { /* private mode */ }
  return memory;
}

const novelty = (memory, stat) => {
  if (!memory) return 1;
  const last = memory.events?.[stat];
  if (typeof last !== 'number') return 1;
  const age = memory.shift - 1 - last; // 0 = remarked on the previous shift
  return age <= 0 ? 0.4 : age === 1 ? 0.7 : 1;
};

// Candidate events for a context, scored base x severity x novelty.
export function shiftEvents(ctx, memory = null) {
  const s = ctx.shift, d = ctx.derived;
  const events = [];
  const add = (stat, slots, cat, base, bucket, opts = {}) => {
    events.push({ stat, slots, cat, bucket, base, botKind: opts.botKind || null,
      bot: opts.bot, n: opts.n ?? 0, km: opts.km, secs: opts.secs, tag: opts.tag || null,
      score: base * SEVERITY[bucket] * novelty(memory, stat) });
  };
  // Work line.
  if (ctx.endless) add('endless', ['work'], 'daily', 1.1, 'low', { tag: 'endless' });
  else if (ctx.lostTotal <= 0) add('work', ['work'], 'work.perfect', 1.3, 'zero', { n: ctx.photos });
  else if (ctx.lostTotal >= 250) add('work', ['work'], 'work.messy', 1.2, 'high');
  else add('work', ['work'], 'work.clean', 1.1, 'low');
  if (ctx.daily) add('daily', ['work'], 'daily', 1.15, 'low', { tag: 'daily' });
  if (!ctx.endless && ctx.timeSecs > 0 && ctx.timeSecs <= 180) {
    add('time', ['work'], 'work.time', 0.8, ctx.timeSecs <= 90 ? 'extreme' : 'high', { tag: 'fast' });
  } else if (!ctx.endless && ctx.timeSecs >= 600) {
    add('time', ['work'], 'work.time', 0.8, ctx.timeSecs >= 1200 ? 'extreme' : 'high', { tag: 'slow' });
  }
  if (ctx.photos > 0 || ctx.retakes > 0) {
    add('photos', ['work'], 'photos', 0.85, bucketOf(ctx.photosBad + ctx.retakes, 1, 3, 6),
      { botKind: 'inspector', n: ctx.photos });
  }
  add('oil', ['work'], 'oil', ctx.oilSpilled > 0 ? 1.05 : 0.55,
    bucketOf(ctx.oilDropsCleaned + ctx.oilLeft, 1, 20, 50), { botKind: 'cleaner', n: ctx.oilCleaned });
  if (ctx.barrels > 0 || ctx.barrelsLeaked > 0) {
    add('barrels', ['work'], 'barrels', 0.95,
      bucketOf(ctx.barrelsLeaked + ctx.barrelsRefilled + ctx.partFull, 1, 3, 6), { n: ctx.barrelsLeaked });
  }
  add('boxes', ['work'], 'boxes', ctx.boxesDamagedEver > 0 ? 0.9 : 0.5,
    bucketOf(ctx.boxesRepaired + ctx.stillDamaged, 1, 4, 8), { n: ctx.boxesRepaired });
  add('tape', ['work', 'bot'], 'tape',
    ctx.tapeSurviving ? 1.35 : ctx.tapeHeals > 0 || ctx.tapeDetours > 0 ? 1.15 : 0.6,
    bucketOf(ctx.tapeDetours + ctx.tapeHeals + ctx.tapeSurviving, 1, 2, 4), { botKind: 'tape' });
  // Bot line.
  add('coneRunOver', ['bot'], 'cone.runover', 1.5, bucketOf(ctx.coneRunOver, 1, 2, 4),
    { botKind: 'cone', n: ctx.coneRunOver });
  const otherKind = topKind(s.runOver, 'cone');
  add('runOver', ['bot'], 'bots.runover', s.runOver[otherKind] > 0 ? 1.45 : 0.7,
    bucketOf(s.runOver[otherKind], 1, 2, 4), { botKind: otherKind, n: s.runOver[otherKind] });
  if (ctx.exploded > 0) {
    const kind = topKind(s.botExplosions);
    add('exploded', ['bot'], 'bots.exploded', 1.9, bucketOf(ctx.exploded, 1, 2, 3),
      { botKind: kind, n: ctx.exploded });
  }
  const fleeKind = topKind(s.flees);
  add('flees', ['bot'], 'flees', 1.1, bucketOf(ctx.fleesTotal, 1, 5, 12),
    { botKind: fleeKind, n: s.flees[fleeKind] });
  add('cleaner', ['bot'], 'cleaner', 0.95,
    bucketOf(ctx.oilCleaned + ctx.skidCleaned, 1, 10, 30), { botKind: 'cleaner', n: ctx.skidCleaned });
  if (ctx.conesPlaced + ctx.conesLasered + ctx.conesRetrieved > 0) {
    add('coneWork', ['bot'], 'cone.work', 0.85,
      bucketOf(ctx.conesPlaced + ctx.conesLasered, 1, 6, 14), { botKind: 'cone', n: ctx.conesPlaced });
  }
  if (d.sorterPresent !== false && (ctx.sorterJobs + ctx.sorterChases > 0 || ctx.barrelsRefilled > 0)) {
    add('sorter', ['bot'], 'sorter', 0.85, bucketOf(ctx.sorterJobs + ctx.sorterChases, 1, 3, 6),
      { botKind: 'sorter', n: ctx.sorterJobs });
  }
  if (d.fixPresent !== false) {
    add('fixbot', ['bot'], 'fixbot', ctx.fixRights > 0 ? 0.9 : 0.55,
      bucketOf(ctx.fixRights, 1, 3, 6), { botKind: 'fix', n: ctx.fixRights });
  }
  if (ctx.photos > 0) {
    add('inspector', ['bot'], 'inspector', 0.75, bucketOf(ctx.inspectorKm, 0.01, 0.5, 1.5),
      { botKind: 'inspector', km: ctx.inspectorKm });
  }
  if ((POOL.rare || []).some((t) => templateEligible(t, ctx))) {
    add('rare', ['bot'], 'rare', 0.85, 'low');
  }
  // Player line (optional, over threshold only).
  if (d.localTruck !== null || ctx.players >= 2) {
    add('horn', ['player'], 'horn', 1.2,
      ctx.hornSecs >= 20 || ctx.hornCount >= 15 ? 'extreme'
        : ctx.hornSecs >= 5 || ctx.hornCount >= 5 ? 'high'
          : bucketOf(ctx.hornCount, 1, 99, 999), { n: ctx.hornCount });
    add('skid', ['player'], 'skid', 1.15,
      ctx.skidKm < 0.1 ? 'zero' : ctx.skidKm < 0.5 ? 'low' : ctx.skidKm < 1.5 ? 'high' : 'extreme',
      { km: ctx.skidKm });
    if (ctx.parkingReverse || ctx.reverseShare >= 0.25 || (ctx.reverseShare < 0.05 && ctx.driveSecs > 60)) {
      add('reverse', ['player'], 'reverse', ctx.parkingReverse ? 1.1 : 1.0,
        ctx.reverseShare >= 0.45 ? 'extreme' : ctx.reverseShare >= 0.25 || ctx.parkingReverse ? 'high' : 'low',
        { km: ctx.reverseKm });
    }
    add('crashes', ['player'], 'crashes', 1.15, bucketOf(ctx.crashTotal, 1, 3, 7),
      { n: ctx.crashTotal });
    add('wrongWay', ['player'], 'wrongway', 1.25, bucketOf(ctx.wrongWay, 1, 2, 4),
      { n: ctx.wrongWay, secs: ctx.wrongWaySecs, km: ctx.wrongWayKm });
    if (ctx.parkingNeat || ctx.parkingCrooked || ctx.parkingWhere) {
      add('parking', ['player'], 'parking', 0.85,
        ctx.parkingCrooked || ctx.parkingWhere ? 'high' : 'low');
    }
    if (ctx.cameraTotal >= 60 && (ctx.cameraCab || ctx.cameraOv || ctx.cameraChase || ctx.cameraShared)) {
      add('camera', ['player'], 'camera', 1.1, ctx.cameraCabOnly ? 'high' : 'low');
    }
    if (ctx.players >= 2) {
      add('multiplayer', ['player'], 'multiplayer', 1.0, ctx.players >= 3 ? 'high' : 'low');
    }
  }
  return events.sort((a, b) => b.score - a.score || (a.stat < b.stat ? -1 : 1));
}

function hashSeed(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Builds the report: {lines: [{text, stat, slot, templateId}], text}.
// memory may be null (party: identical report for everyone, anti-repeat
// still recorded by the caller afterwards).
export function buildShiftReport({ shift, derived = {}, seed = 0, scoreTime = 0, memory = null } = {}) {
  const ctx = buildShiftContext(shift, derived);
  const statsHash = hashSeed(JSON.stringify([ctx.shift, ctx.photos, ctx.photosBad,
    ctx.lostTotal, ctx.partFull, ctx.oilLeft, ctx.tapeColour, ctx.parkingNeat,
    ctx.parkingCrooked, ctx.players, ctx.daily, ctx.endless,
    ctx.party ? 0 : Math.round(ctx.cameraTotal)]));
  const rng = mulberry32(hashSeed(`${seed}|${Math.round(scoreTime * 10)}|${statsHash}`));
  const candidates = shiftEvents(ctx, memory);
  const usedStats = new Set(), usedBots = new Set(), lines = [];

  const pickTemplate = (event) => {
    const pool = (POOL[event.cat] || []).filter((t) =>
      (!event.tag || t.tag === event.tag)
      && templateEligible(t, ctx, t.nFrom ? num(ctx[t.nFrom]) : event.n));
    if (!pool.length) return null;
    const cooldown = event.cat === 'rare' ? 20 : 5;
    const fresh = memory ? pool.filter((t) => {
      const last = memory.templates?.[t.id];
      return typeof last !== 'number' || memory.shift - 1 - last >= cooldown;
    }) : pool;
    // Rare lines respect their long cooldown strictly (seasoning can wait);
    // ordinary lines fall back to the full pool rather than go missing.
    if (!fresh.length && event.cat === 'rare') return null;
    const choices = fresh.length ? fresh : pool;
    let total = choices.reduce((n, t) => n + (t.weight || 1), 0);
    let roll = rng() * total;
    for (const t of choices) { roll -= t.weight || 1; if (roll <= 0) return t; }
    return choices[choices.length - 1];
  };

  const pickSlot = (slot, threshold = 0) => {
    for (const event of candidates) {
      if (!event.slots.includes(slot) || event.score < threshold) continue;
      if (usedStats.has(event.stat)) continue;
      if (event.botKind && usedBots.has(event.botKind)) continue;
      const tpl = pickTemplate(event);
      if (!tpl) continue;
      usedStats.add(event.stat);
      if (event.botKind) usedBots.add(event.botKind);
      lines.push({ text: renderTemplate(tpl, ctx, event), stat: event.stat,
        slot, templateId: tpl.id, score: event.score });
      return true;
    }
    return false;
  };

  pickSlot('work');
  // Rare conjunctions are seasoning: a seeded one-in-four chance to take
  // the bot line (scaled by novelty), rather than outscoring real events.
  const rare = candidates.find((e) => e.stat === 'rare');
  let rarePicked = false;
  if (rare && rng() < 0.25 * novelty(memory, 'rare')) {
    const tpl = pickTemplate(rare);
    if (tpl) {
      usedStats.add('rare');
      lines.push({ text: renderTemplate(tpl, ctx, rare), stat: 'rare',
        slot: 'bot', templateId: tpl.id, score: rare.score });
      rarePicked = true;
    }
  }
  if (!rarePicked) pickSlot('bot');
  pickSlot('player', PLAYER_THRESHOLD);
  if (lines.length < 2) {
    // Fallback dignity: work.clean + player.generic always produce a report,
    // even for an old save with zeroed stats.
    if (!lines.length) {
      const event = { stat: 'work', cat: 'work.clean', n: 0 };
      const tpl = pickTemplate(event) || POOL['work.clean'][0];
      lines.push({ text: renderTemplate(tpl, ctx, event), stat: 'work',
        slot: 'work', templateId: tpl.id, score: 0 });
    }
    const event = { stat: 'player', cat: 'player', n: 0 };
    const tpl = pickTemplate(event) || POOL.player[0];
    lines.push({ text: renderTemplate(tpl, ctx, event), stat: 'player',
      slot: 'player', templateId: tpl.id, score: 0 });
  }
  return { lines: lines.slice(0, 3), text: lines.slice(0, 3).map((l) => l.text).join(' ') };
}
