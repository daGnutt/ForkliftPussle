import { BOT_R, SPEED, SCARE, CALM, botHome, turnTo, angDiff, clearOfTrucks, truckCircles, beaconState, rectDist, bots, botKey, outranks, boostFactor } from './common.js';
import { stepWorker } from './worker.js';
import { playerOf } from './companion.js';
import { nearBox } from './nav.js';
import { beaconPulse, threatOf, YELL_SECS, stepGreetPause } from './state.js';
import { speak } from './speech.js';
import { addBotShape, addLightbar } from './mesh.js';
import { BOX_HALF_X, LEVEL_H, halfY, rectPoly, sat } from '../geom.js';
import { clearSorterPoint, clearSorterSweep, planSorterFan, planSorterAlignment, sorterDistance, SORTER_FAN_RADIUS, SORTER_SLOT_RADIUS } from './sorter-plan.js';
import { RESPAWN_SECS } from './recovery.js';
import { BARREL_COLOR } from '../level.js';
import { dropSorterCargo } from '../game.js';
import { REPAIR_MAST_H, repairable, repairPadStack, isBarrelPair, truckNearPad } from '../repair.js';
import { clearReportedWonky } from '../inspection-findings.js';
import { shiftBump } from '../shiftreport.js';

export const SORTER_SCAN_SECS = 1;
export const SORTER_SCARE_DISTANCE = SCARE;
export const SORTER_CALM_DISTANCE = CALM;
export const SORTER_WORK_SECS = 0.5;
export const SORTER_HOVER = 4 * LEVEL_H;
export const SORTER_RELOCATE_RADIUS = 8;
export const SORTER_TRANSPORT_REACH = 0.9;
export const SORTER_REFILL_SECS = 60; // empty barrel to full at the workplace
const SORTER_TRANSPORT_Z = 0.16;
const ARM_REST_X = 0.34, ARM_REST_Z = 0.76;
const ALIGN_EPS = 1e-8;
const PICKUP_REACH = 1.8, PICKUP_ROUTE_REACH = 1.65;

const event = (g, bot, type, job) => {
  bot.event = { type, time: g.clock, job: job?.id ?? null, pad: job?.pad ?? null };
  (bot.events ||= []).push(bot.event);
  if (bot.events.length > 16) bot.events.shift();
};
const signature = (s) => JSON.stringify(s.layers);
const tagged = (g, token) => g.stacks.find((s) => s.sorterToken === token);
function placeCargo(g, cargo) {
  // The wall-tunnelling guard must not compare a carried stack with its old floor position.
  delete cargo.safe;
  g.stacks.push(cargo);
}
function clearPickup(g, target, from, reach) {
  const d = sorterDistance(from, target);
  if (d >= reach) return false;
  const steps = Math.max(1, Math.ceil(d / 0.1));
  for (let i = 0; i <= steps; i++) {
    const x = from.x + (target.x - from.x) * i / steps, y = from.y + (target.y - from.y) * i / steps;
    if (g.walls.some((w) => rectDist(x, y, w) < 0.05)
      || g.stacks.some((s) => s !== target && nearBox(s, x, y, 0.05))) return false;
  }
  return true;
}
const mixed = (s) => s.layers.length > 1 && new Set(s.layers).size > 1;
// Barrel damage is the repair station's job, never a reason to split a stack.
const repairablyDamaged = (pen) => (pen?.crash || 0) > 0 && repairable(pen) && !pen?.barrelPart;
const baseAngle = (angle) => (Math.round(angle / (Math.PI / 2)) || 0) * (Math.PI / 2);
const alignedAngle = (angle, base, index) => index === 0 ? base
  : base + (Math.round((angle - base) / Math.PI) || 0) * Math.PI;
function needsAlignment(s) {
  const base = baseAngle(s.rots?.[0] ?? s.a ?? 0);
  return s.layers.some((_, i) => {
    const angle = s.rots?.[i] ?? s.a ?? 0;
    return Math.abs(angDiff(angle, alignedAngle(angle, base, i))) > ALIGN_EPS
      || Math.hypot(s.offs?.[i]?.x || 0, s.offs?.[i]?.y || 0) > ALIGN_EPS;
  });
}
function sortOrder(g, stack) {
  const counts = new Map();
  const add = (color, count = 1) => counts.set(color, (counts.get(color) || 0) + count);
  if (!g.endless && g.zones?.length) {
    for (const zone of g.zones) add(zone.color, zone.count * (zone.color === BARREL_COLOR ? 2 : 1));
  } else {
    for (const s of g.stacks) for (const color of s.layers) add(color);
    for (const t of g.trucks || []) for (const color of t.carried || []) add(color);
    for (const s of [g.fixBot?.carry, g.sorterBot?.carry]) for (const color of s?.layers || []) add(color);
  }
  const open = stack.pen?.at(-1)?.open ? stack.layers.at(-1) : null;
  const priority = (c) => c === BARREL_COLOR ? 2 : c === open ? 1 : 0;
  return [...new Set(stack.layers)].sort((a, b) =>
    priority(a) - priority(b) || (counts.get(b) || 0) - (counts.get(a) || 0) || a - b);
}
function needsSorting(g, s, padOnly = false) {
  if (!mixed(s) || s.sorterSorted === signature(s) || s.pen?.some((p) => p?.wide)) return false;
  if (padOnly) {
    const groups = s.layers.filter((color, i) => i === 0 || color !== s.layers[i - 1]);
    return new Set(groups).size !== groups.length;
  }
  const order = sortOrder(g, s);
  return s.layers.some((color, i) => i > 0 && order.indexOf(color) < order.indexOf(s.layers[i - 1]));
}
function soundStack(stack) {
  const sound = [];
  for (let i = 0; i < stack.layers.length; i++) {
    if (repairablyDamaged(stack.pen?.[i])) continue;
    sound.push(i);
  }
  return {
    ...stack,
    layers: sound.map((i) => stack.layers[i]),
    rots: sound.map((i) => stack.rots?.[i] ?? stack.a ?? 0),
    offs: sound.map((i) => stack.offs?.[i] ?? { x: 0, y: 0 }),
    pen: sound.map((i) => stack.pen?.[i] ?? {}),
  };
}
const separatesDamage = (stack) => !!(stack.pen?.some(repairablyDamaged)
  && stack.pen.some((p) => !repairablyDamaged(p)));
function eligible(g, s, padOnly) {
  if (!s.layers.length || s.layers.length > 5 || s.roll || s.fall || s.body || s.pose || s.leaving || s.ghost?.length
    || s.pen?.some((p, i) => p?.tip || p?.loose || p?.open && i !== s.layers.length - 1)) return false;
  const parts = (s.pen || []).filter((p) => p?.barrelPart);
  if (parts.length) {
    const n = s.layers.length;
    if (!(parts.length === 2 && s.pen[n - 2]?.barrelPart === 'base' && s.pen[n - 1]?.barrelPart === 'top'
      && s.pen[n - 2].barrelId === s.pen[n - 1].barrelId && s.layers[n - 2] === s.layers[n - 1])) return false;
  }
  const damage = separatesDamage(s) && !s.pen.some((p) => p?.wide);
  const sortable = damage ? soundStack(s) : s;
  return needsSorting(g, sortable, padOnly) || padOnly && needsAlignment(sortable) || damage;
}
const sourceKey = (s) => `sorter-stack:${s.x.toFixed(2)},${s.y.toFixed(2)}`;

export function makeSorterBot(g) {
  if (!g.hatch) return null;
  const home = botHome(g.hatch);
  return {
    x: home.x, y: home.y, a: g.hatch.a, show: 0, mode: 'hidden', state: 'loiter',
    path: [], repath: 0, task: null, jobs: [], active: null, serial: 0, arm: 0, carry: null,
    scareDistance: SORTER_SCARE_DISTANCE, calmDistance: SORTER_CALM_DISTANCE,
  };
}

function createJob(g, bot, stack, pad = null) {
  const separateDamage = separatesDamage(stack) && !stack.pen.some((p) => p?.wide);
  const sortSource = separateDamage ? soundStack(stack) : stack;
  const id = `sorter:${++bot.serial}`;
  stack.sorterToken = `${id}:source`;
  const order = sortOrder(g, sortSource);
  let keepBottom = 0;
  while (!separateDamage && stack.layers[keepBottom] === order[0]) keepBottom++;
  const job = {
    id, pad: pad?.id ?? null, source: stack.sorterToken, sourceAt: { x: stack.x, y: stack.y },
    sourceTruck: playerOf(stack.pen)?.id ?? null,
    origin: { x: stack.x, y: stack.y }, expected: signature(stack), plan: null,
    phase: 'plan', slots: [], sourceGone: false,
    order, orderIndex: 0, keepBottom, separateDamage,
    alignOnly: !separateDamage && !needsSorting(g, stack, !!pad),
    baseAngle: baseAngle(sortSource.rots?.[0] ?? stack.a ?? 0),
    assembled: null, assembledAt: null, assembledExpected: null,
  };
  bot.jobs.push(job);
  return job;
}

export function onDropOffLoaded(g, bot, pad, stack) {
  const job = createJob(g, bot, stack, pad);
  event(g, bot, 'onDropOffLoaded', job);
  return job;
}

// A lone, already-sorted barrel at a workplace that is not full and not
// leaking (no crash damage) gets refilled: sort first, then fill. A broken
// barrel is never refilled; it belongs at the repair station first.
const barrelDropped = (base) => (base?.oilDropped || 0) + (base?.oilFraction || 0);
function refillable(g, s, pad, ownToken = null) {
  if (!s || (s.sorterToken && s.sorterToken !== ownToken) || s.roll || s.fall || s.body || s.pose || s.leaving || s.ghost?.length) return false;
  if (s.layers.length !== 2 || s.layers[0] !== BARREL_COLOR || s.layers[1] !== BARREL_COLOR) return false;
  const [base, top] = s.pen || [];
  if (base?.barrelPart !== 'base' || top?.barrelPart !== 'top' || base.barrelId !== top.barrelId) return false;
  if (base.tip || base.loose || top.tip || top.loose) return false;
  if ((base.crash || 0) + (top.crash || 0) > 0) return false; // leaking/broken
  if (barrelDropped(base) <= 0) return false; // already full
  if (sorterDistance(s, pad) >= 0.45) return false;
  if (needsAlignment(s)) return false; // alignment is sorting; it goes first
  // Lone stack at the workplace: nothing else standing on the pad.
  return !g.stacks.some((o) => o !== s && sorterDistance(o, pad) < 1);
}
function createRefillJob(g, bot, stack, pad) {
  const id = `sorter:${++bot.serial}`;
  stack.sorterToken = `${id}:source`;
  const job = {
    id, kind: 'refill', pad: pad.id, source: stack.sorterToken,
    sourceAt: { x: stack.x, y: stack.y }, sourceTruck: playerOf(stack.pen)?.id ?? null,
    origin: { x: stack.x, y: stack.y }, expected: signature(stack), plan: null,
    phase: 'plan', slots: [], sourceGone: false,
    order: [BARREL_COLOR], orderIndex: 0, keepBottom: 0, separateDamage: false,
    alignOnly: true, baseAngle: baseAngle(stack.rots?.[0] ?? stack.a ?? 0),
    assembled: null, assembledAt: null, assembledExpected: null,
  };
  bot.jobs.push(job);
  event(g, bot, 'refill-queued', job);
  return job;
}

// A damaged stack of plain boxes centred on the repair turntable is the
// sorter's highest-priority job: it strips every layer but the bottom to a
// queue slot, lets the turntable repair the lone bottom, then feeds each
// queued layer through the station alone and restacks it sloppily on the
// assembled slot, preserving the original layer order. An open top layer
// (any height) is set aside in its own buffer slot instead of the queue —
// nothing may be stacked into it — and is fed and collected last, so it
// ends the stack open-side up as it started. The finished stack is
// returned to the turntable for the player to straighten or sort.
function repairStackCandidate(g) {
  if (!g.repair) return null;
  return g.stacks.find((s) => !s.sorterToken && s.layers.length >= 2 && s.layers.length <= 5
    && !s.roll && !s.fall && !s.leaving && !s.ghost?.length
    && Math.hypot(s.x - g.repair.x, s.y - g.repair.y) < 0.5
    && s.pen?.length === s.layers.length
    && s.pen.every((pen, i) => pen && !pen.wide && !pen.barrelPart && !pen.tip && !pen.loose
      && (!pen.open || i === s.pen.length - 1))
    && s.pen.some((pen) => (pen.crash || 0) > 0)) || null;
}

// Mast beacon state for the repair station, derived from synced state
// so guests and saves agree:
//   green        single box / barrel pair / wide box, nothing to repair
//   blue-flash   manual repair running (or settling to drop orientation)
//   blue-breathe manual repair paused by a nearby truck
//   amber        sorter queued/travelling/working, or called over for a
//                blocker that can move (bot or truck: chase / glare)
//   red          a stack the sorter will not work on for a static reason
//                (undamaged, ineligible, no space), or a damaged wide box
//   null         pad empty, beacon dark
// Patterns differ by rhythm, not only colour: green and blue-breathe are
// slow sines, red is a double-beat, blue-flash is hard, and the wedge
// counter-rotates against the turntable while a box is being repaired.
export function repairBeaconState(g) {
  if (!g.repair?.mast) return null;
  const bot = g.sorterBot;
  const job = bot?.jobs?.find((item) => item.kind === 'repair-stack');
  if (job) return job.plan && !jobClearStatic(g, job) ? 'red' : 'amber';
  const stack = repairPadStack(g);
  if (!stack) return null;
  const single = stack.layers.length === 1 || isBarrelPair(stack);
  if (!single) {
    if (!bot || bot.repairBlocked || repairAbandoned(g, bot, stack)) return 'red';
    return repairStackCandidate(g) === stack ? 'amber' : 'red';
  }
  const damage = (stack.pen || []).reduce((n, pen) => n + (pen?.crash || 0), 0);
  const settling = !!g.repair.on && damage <= 0;
  if (damage <= 0 && !settling) return 'green';
  if (stack.pen?.[0]?.wide) return 'red'; // wide boxes are unrepairable
  const frames = (g.trucks?.length ? g.trucks.filter((t) => !t.gone).map((t) => t.fl) : [g.fl]).filter(Boolean);
  return truckNearPad(g.repair, frames) ? 'blue-breathe' : 'blue-flash';
}

// Beacon glow for a state at a clock time: colour, 0..1 intensity, and
// whether the rotating wedge rides the dome. The wedge shows while a
// box is being repaired (blue-flash manual, amber sorter job) and
// counter-rotates against the turntable; red's double-beat and the
// breathing states must not read as rotation.
export function repairBeaconGlow(state, clock = 0) {
  const breathe = 0.35 + 0.6 * (0.5 + 0.5 * Math.sin(clock * Math.PI)); // 0.5 Hz
  switch (state) {
    case 'green': return { color: '#2ecc71', intensity: breathe, wedge: false };
    case 'blue-breathe': return { color: '#2f7bff', intensity: breathe, wedge: false };
    case 'blue-flash': return { color: '#2f7bff', intensity: Math.floor(clock * 2) % 2 === 0 ? 1 : 0.08, wedge: true };
    case 'amber': return { color: '#f5ab18', intensity: 0.78 + 0.22 * (0.5 + 0.5 * Math.sin(clock * Math.PI * 2)), wedge: true };
    case 'red': {
      const phase = clock % 1.6;
      const beat = (at) => Math.exp(-((phase - at) ** 2) / 0.02);
      return { color: '#ff2020', intensity: 0.15 + 0.85 * Math.max(beat(0.1), beat(0.45)), wedge: false };
    }
    default: return { color: '#6b5636', intensity: 0, wedge: false };
  }
}

const repairAbandoned = (g, bot, stack) => {
  const a = bot?.repairAbandoned;
  return !!a && g.clock < a.until && Math.hypot(stack.x - a.x, stack.y - a.y) < 0.5
    && JSON.stringify(stack.layers) === a.layers;
};

// The world with bots and trucks removed: what remains blocking a plan
// is static (walls, zones, stacks) and only the player can change it.
const withoutDynamic = (g) => ({ ...g, trucks: [], bot: null, inspector: null,
  coneBot: null, tapeBot: null, fixBot: null, extraCleaners: [] });

function planRepairStack(g, bot, stack, ignoreDynamic = false) {
  if (ignoreDynamic) g = withoutDynamic(g);
  const anchor = { x: g.repair.x, y: g.repair.y };
  const angles = Array.from({ length: 16 }, (_, i) => i * Math.PI / 8).sort((a, b) => {
    const d = (angle) => Math.hypot(anchor.x - Math.cos(angle) * SORTER_FAN_RADIUS - bot.x,
      anchor.y - Math.sin(angle) * SORTER_FAN_RADIUS - bot.y);
    return d(a) - d(b);
  });
  for (const a of angles) {
    const center = { x: anchor.x - Math.cos(a) * SORTER_FAN_RADIUS,
      y: anchor.y - Math.sin(a) * SORTER_FAN_RADIUS };
    const slotAt = (offset) => ({ x: center.x + Math.cos(a + offset) * SORTER_FAN_RADIUS,
      y: center.y + Math.sin(a + offset) * SORTER_FAN_RADIUS });
    if (!clearSorterPoint(g, anchor, SORTER_SLOT_RADIUS, [stack])
      || !clearSorterPoint(g, center, BOT_R + 0.1, [stack])) continue;
    // Queue and assembled slots sit at ±60° on the fan circle; an open top
    // layer needs a third, buffer slot at ±120° (either side), and the
    // swept arc extends to it. The carried layer sweeps that sector over
    // the turntable; it must be clear of everything but the stack itself.
    const bufferSigns = stack.pen?.at(-1)?.open ? [1, -1] : [0];
    for (const sign of bufferSigns) {
      const slots = [slotAt(Math.PI / 3), slotAt(-Math.PI / 3),
        ...(sign ? [slotAt(sign * 2 * Math.PI / 3)] : [])];
      if (slots.some((slot) => !clearSorterPoint(g, slot, SORTER_SLOT_RADIUS, [stack]))) continue;
      let arcClear = true;
      for (let k = sign > 0 ? -4 : -8; k <= (sign < 0 ? 4 : 8) && arcClear; k++) {
        if (!sign && (k < -4 || k > 4)) continue;
        const p = slotAt(k * Math.PI / 12);
        arcClear = clearSorterPoint(g, p, SORTER_SLOT_RADIUS, [stack]);
      }
      if (arcClear) return { center, anchor, slots, cargoRadius: SORTER_SLOT_RADIUS };
    }
  }
  return null;
}

function createRepairJob(g, bot, stack, plan) {
  const id = `sorter:${++bot.serial}`;
  stack.sorterToken = `${id}:source`;
  const job = {
    id, kind: 'repair-stack', pad: null, source: stack.sorterToken,
    sourceAt: { ...plan.anchor }, sourceTruck: playerOf(stack.pen)?.id ?? null,
    origin: { ...plan.anchor }, expected: signature(stack), plan,
    phase: 'repair-go', slots: plan.slots.map((slot) => ({ ...slot, token: null, height: 0 })),
    sourceGone: false, order: [...stack.layers], orderIndex: 0, keepBottom: 0,
    separateDamage: false, alignOnly: true,
    baseAngle: baseAngle(stack.rots?.[0] ?? stack.a ?? 0),
    assembled: null, assembledAt: null, assembledExpected: null,
    stage: 'strip', afterWait: null, total: stack.layers.length, collected: 0,
    pickFrom: null, pickWhole: false, dropTo: null,
  };
  job.slots[0].damageBuffer = true; // queue slot: mixed colours, no colour check
  bot.jobs.push(job);
  event(g, bot, 'repair-stack-queued', job);
  bot.lastJobType = 'repair';
  speak(g, bot, 'work');
  return job;
}

function releaseTokens(g, job) {
  for (const s of g.stacks) if (s.sorterToken === job.source || s.sorterToken === job.assembled
    || job.slots.some((slot) => slot.token === s.sorterToken)) delete s.sorterToken;
}

function putPieceBack(g, bot, job) {
  const piece = bot.carry;
  if (!piece) return true;
  let source = tagged(g, job.source);
  if (!source && job.sourceGone && clearSorterPoint(g, job.sourceAt, SORTER_SLOT_RADIUS)) {
    source = { x: job.sourceAt.x, y: job.sourceAt.y, a: piece.a, layers: [], rots: [], offs: [], pen: [], sorterToken: job.source };
    g.stacks.push(source);
  }
  const restored = !!source && !source.pen?.at(-1)?.open
    && sorterDistance(source, job.sourceAt) < 0.2 && source.layers.length + piece.layers.length <= 5;
  if (restored) {
    for (const k of ['layers', 'rots', 'offs', 'pen']) source[k].push(...piece[k]);
    job.expected = signature(source); job.sourceGone = false;
    if (job.assembled === job.source) {
      job.assembled = null; job.assembledAt = null; job.assembledExpected = null; job.orderIndex = 0;
    }
  } else {
    const spot = findClearFloor(g, piece, bot, job.sourceAt);
    Object.assign(piece, spot);
    placeCargo(g, piece);
  }
  bot.carry = null; bot.carryZ = 0; bot.arm = 0; bot.navRadius = BOT_R;
  return restored;
}

function putOpenBack(g, bot, job) {
  const slot = job.slots[job.openSlot], piece = bot.carry;
  if (piece && slot && clearSorterPoint(g, slot, SORTER_SLOT_RADIUS)) {
    slot.token = `${job.id}:slot:${job.openSlot}`; slot.height = piece.layers.length;
    Object.assign(piece, { x: slot.x, y: slot.y, sorterToken: slot.token });
    placeCargo(g, piece);
    bot.carry = null; bot.carryZ = 0; bot.arm = 0; bot.navRadius = BOT_R; job.phase = 'open-face';
    return true;
  }
  if (putPieceBack(g, bot, job)) { job.phase = 'face'; return true; }
  return false;
}

function findClearFloor(g, cargo, bot, preferred) {
  for (const origin of [preferred, bot]) for (let r = 0; r <= 4; r += 0.5) {
    for (let i = 0; i < (r ? 16 : 1); i++) {
      const a = i * Math.PI / 8, p = { x: origin.x + r * Math.cos(a), y: origin.y + r * Math.sin(a) };
      if (clearSorterPoint(g, p, SORTER_SLOT_RADIUS)) return p;
    }
  }
  return { x: cargo.x, y: cargo.y };
}

function putWholeBack(g, bot, job) {
  const cargo = bot.carry;
  if (!cargo) return;
  const slot = job.carryKind === 'restack' ? job.slots[job.returnSlot] : job.slots.find((s) => s.token === cargo.sorterToken);
  const remaining = slot && job.carryKind === 'restack' && tagged(g, slot.token);
  if (remaining) {
    for (const k of ['layers', 'rots', 'offs', 'pen']) remaining[k].push(...cargo[k]);
    slot.height = remaining.layers.length; job.phase = 'restack-select';
    bot.carry = null; bot.carryZ = 0; bot.arm = 0; bot.navRadius = BOT_R;
    return;
  }
  if (slot && job.carryKind === 'restack') cargo.sorterToken = slot.token;
  const preferred = job.carryKind === 'restack' && slot ? slot : { x: cargo.x, y: cargo.y };
  const spot = findClearFloor(g, cargo, bot, preferred);
  Object.assign(cargo, spot);
  placeCargo(g, cargo);
  job.dropProgress = 0;
  if (job.carryKind === 'relocate') {
    job.sourceAt = { ...spot }; job.expected = signature(cargo); job.plan = null; job.phase = 'plan';
  } else if (job.carryKind === 'return') {
    job.assembledAt = { ...spot }; job.phase = 'recover-return';
  } else {
    if (slot) { slot.x = spot.x; slot.y = spot.y; }
    job.phase = 'restack-select';
  }
  bot.carry = null; bot.carryZ = 0; bot.arm = 0; bot.navRadius = BOT_R;
}

// Put a carried repair-stack layer back where it was picked from, recreating
// that stack when the pick emptied it. Used on abort, suspension and flee
// recovery so the split stack is never scattered.
function putRepairPieceBack(g, bot, job) {
  const piece = bot.carry;
  if (!piece) return true;
  const queue = job.slots[0], buffer = job.slots[2];
  const target = job.pickFrom === 'queue' ? queue.token && tagged(g, queue.token)
    : job.pickFrom === 'buffer' ? buffer?.token && tagged(g, buffer.token)
    : job.pickFrom === 'assembled' ? job.assembled && tagged(g, job.assembled)
      : tagged(g, job.source);
  if (target) {
    for (const k of ['layers', 'rots', 'offs', 'pen']) target[k].push(...piece[k]);
    if (job.pickFrom === 'queue') queue.height = target.layers.length;
    else if (job.pickFrom === 'buffer') buffer.height = target.layers.length;
    else if (job.pickFrom === 'assembled') job.assembledExpected = signature(target);
    else job.expected = signature(target);
  } else {
    const at = job.pickFrom === 'queue' ? queue
      : job.pickFrom === 'buffer' ? buffer
      : job.pickFrom === 'assembled' ? job.slots[1] : job.sourceAt;
    Object.assign(piece, { x: at.x, y: at.y });
    if (job.pickFrom === 'queue') {
      queue.token = `${job.id}:queue`; queue.height = piece.layers.length;
      piece.sorterToken = queue.token;
    } else if (job.pickFrom === 'buffer') {
      buffer.token = `${job.id}:buffer`; buffer.height = piece.layers.length;
      piece.sorterToken = buffer.token;
    } else if (job.pickFrom === 'assembled') {
      job.assembled = `${job.id}:assembled`; job.assembledAt = { x: at.x, y: at.y };
      job.assembledExpected = signature(piece); piece.sorterToken = job.assembled;
    } else {
      piece.sorterToken = job.source; job.sourceGone = false; job.expected = signature(piece);
    }
    placeCargo(g, piece);
  }
  bot.carry = null; bot.carryZ = 0; bot.arm = 0; bot.navRadius = BOT_R;
  return true;
}

const repairQueue = (g, job) => job.slots[0].token ? tagged(g, job.slots[0].token) : null;
const repairBuffer = (g, job) => job.slots[2]?.token ? tagged(g, job.slots[2].token) : null;

function repairNext(g, bot, job) {
  const source = tagged(g, job.source);
  if (job.stage === 'strip') {
    if (source && source.layers.length > 1) {
      // The open top layer goes to its buffer slot, never into the queue
      // where the next stripped layer would land inside it.
      job.pickFrom = 'source'; job.pickWhole = false;
      job.dropTo = source.pen?.at(-1)?.open && job.slots[2] && !job.slots[2].token ? 'buffer' : 'queue';
      job.phase = 'repair-pick';
    } else {
      job.stage = 'wait'; job.afterWait = 'collect'; job.phase = 'repair-wait';
    }
  } else if (job.stage === 'collect') {
    job.pickFrom = 'source'; job.pickWhole = true; job.dropTo = 'assembled';
    job.phase = 'repair-pick';
  } else if (job.stage === 'feed') {
    // Queue first; the buffered open layer is fed last, once the queue is
    // empty, so it is collected onto the assembled stack's top.
    job.pickFrom = repairQueue(g, job) ? 'queue' : 'buffer';
    job.pickWhole = false; job.dropTo = 'pad';
    job.phase = 'repair-pick';
  } else if (job.stage === 'return') {
    job.pickFrom = 'assembled'; job.pickWhole = true; job.dropTo = 'pad-return';
    job.phase = 'repair-pick';
  }
}

function deliverRepairPiece(g, bot, job) {
  const piece = bot.carry, queue = job.slots[0];
  bot.carry = null; bot.carryZ = 0; job.carryKind = null;
  if (job.dropTo === 'queue') {
    let target = repairQueue(g, job);
    if (!target) {
      queue.token = `${job.id}:queue`;
      target = { x: queue.x, y: queue.y, a: piece.a, layers: [], rots: [], offs: [], pen: [], sorterToken: queue.token };
      placeCargo(g, target);
    }
    for (const k of ['layers', 'rots', 'offs', 'pen']) target[k].push(...piece[k]);
    queue.height = target.layers.length;
    job.stage = 'strip';
  } else if (job.dropTo === 'buffer') {
    const buffer = job.slots[2];
    buffer.token = `${job.id}:buffer`; buffer.height = piece.layers.length;
    Object.assign(piece, { x: buffer.x, y: buffer.y, sorterToken: buffer.token });
    placeCargo(g, piece);
    job.stage = 'strip';
  } else if (job.dropTo === 'assembled') {
    const assembled = job.assembled && tagged(g, job.assembled);
    if (!assembled) {
      // The repaired bottom stands straight; sloppiness starts above it.
      Object.assign(piece, { x: job.slots[1].x, y: job.slots[1].y, sorterToken: `${job.id}:assembled` });
      piece.offs[0] = { x: 0, y: 0 }; piece.a = piece.rots[0];
      job.assembled = piece.sorterToken;
      job.assembledAt = { x: piece.x, y: piece.y };
      job.assembledExpected = signature(piece);
      placeCargo(g, piece);
    } else {
      const below = assembled.offs.at(-1) || { x: 0, y: 0 };
      const magnitude = 0.10 + Math.random() * 0.08, angle = Math.random() * Math.PI * 2;
      piece.offs[0] = { x: below.x + Math.cos(angle) * magnitude, y: below.y + Math.sin(angle) * magnitude };
      piece.rots[0] = assembled.rots.at(-1)
        + (5 + Math.random() * 7) * Math.PI / 180 * (Math.random() < 0.5 ? -1 : 1);
      for (const k of ['layers', 'rots', 'offs', 'pen']) assembled[k].push(...piece[k]);
      job.assembledExpected = signature(assembled);
    }
    job.collected++;
    job.stage = job.collected >= job.total ? 'return' : 'feed';
  } else if (job.dropTo === 'pad') {
    Object.assign(piece, { x: job.sourceAt.x, y: job.sourceAt.y, sorterToken: job.source });
    piece.offs[0] = { x: 0, y: 0 }; piece.a = piece.rots[0];
    job.sourceGone = false; job.expected = signature(piece);
    if (g.repair) g.repair.dropA = piece.rots[0];
    placeCargo(g, piece);
    job.stage = 'wait'; job.afterWait = 'collect';
    job.phase = 'repair-wait';
    return;
  } else { // pad-return: the whole sloppy stack goes back on the turntable
    Object.assign(piece, { x: job.sourceAt.x, y: job.sourceAt.y });
    delete piece.sorterToken;
    placeCargo(g, piece);
    finishJob(g, bot, job);
    return;
  }
  repairNext(g, bot, job);
}

export function abortSorterJob(g, bot, job, reason = 'cargo-stolen') {
  if (!job) return;
  if (bot.carry && bot.active === job.id) {
    if (job.fleeCarry || job.fleeSpring || bot.state === 'flee' || threatOf(g, bot).kind) dropSorterCargo(g, bot);
    else if (job.carryKind === 'piece' || job.carryKind === 'open' || job.carryKind === 'damage') putPieceBack(g, bot, job);
    else if (job.carryKind === 'repair-piece') putRepairPieceBack(g, bot, job);
    else putWholeBack(g, bot, job);
  }
  releaseTokens(g, job);
  bot.jobs = bot.jobs.filter((item) => item !== job);
  if (bot.active === job.id) bot.active = null;
  bot.path = []; bot.repath = 0; bot.arm = 0; bot.navRadius = BOT_R;
  if (reason === 'cargo-stolen') bot.confusedUntil = g.clock + 3;
  event(g, bot, reason, job);
}

export function abortSorterBot(g, bot) {
  for (const job of [...(bot.jobs || [])]) abortSorterJob(g, bot, job, 'disabled');
}

function validJob(g, bot, job) {
  if (job.kind === 'repair-stack') {
    // The lone layer on the turntable orbits the pad centre while it spins,
    // so the source may sit up to the trigger radius from the anchor.
    if (!job.sourceGone) {
      const source = tagged(g, job.source);
      if (!source || sorterDistance(source, job.sourceAt) > 0.55 || signature(source) !== job.expected) return false;
    }
    if (job.assembled) {
      const assembled = tagged(g, job.assembled);
      if (!assembled || sorterDistance(assembled, job.assembledAt) > 0.2
        || signature(assembled) !== job.assembledExpected) return false;
    }
    const queue = job.slots[0];
    if (queue.token) {
      const queued = tagged(g, queue.token);
      if (!queued || sorterDistance(queued, queue) > 0.2 || queued.layers.length !== queue.height) return false;
    }
    const buffer = job.slots[2];
    if (buffer?.token) {
      const buffered = tagged(g, buffer.token);
      if (!buffered || sorterDistance(buffered, buffer) > 0.2 || buffered.layers.length !== buffer.height) return false;
    }
    return true;
  }
  if (job.carryKind === 'relocate' && bot.active === job.id && bot.carry) return true;
  if (!job.sourceGone) {
    const source = tagged(g, job.source);
    if (!source || sorterDistance(source, job.sourceAt) > 0.2 || signature(source) !== job.expected) return false;
  }
  if (job.assembled && !(bot.active === job.id && job.carryKind === 'return' && bot.carry?.sorterToken === job.assembled)) {
    const assembled = tagged(g, job.assembled);
    if (!assembled || sorterDistance(assembled, job.assembledAt) > 0.2 || signature(assembled) !== job.assembledExpected) return false;
  }
  return job.slots.every((slot) => {
    if (!slot.token) return true;
    if (bot.active === job.id && (job.carryKind === 'return' || job.carryKind === 'restack')
      && bot.carry?.sorterToken === slot.token) return true;
    const s = tagged(g, slot.token);
    return !!s && sorterDistance(s, slot) < 0.2 && s.layers.length === slot.height
      && (slot.damageBuffer || s.layers.every((c) => c === slot.color));
  });
}

function jobClear(g, job) {
  if (!job.plan) return false;
  const owned = g.stacks.filter((s) => s.sorterToken === job.source || s.sorterToken === job.assembled
    || job.slots.some((slot) => s.sorterToken === slot.token));
  return [job.plan.center, job.plan.anchor, ...job.slots].every((p, i) =>
    clearSorterPoint(g, p, i === 0 ? BOT_R + 0.1 : i === 1 ? job.plan.cargoRadius || SORTER_SLOT_RADIUS : SORTER_SLOT_RADIUS, owned))
    && (job.alignOnly || clearSorterSweep(g, job.plan.center, job.plan.anchor, owned));
}

const jobClearStatic = (g, job) => jobClear(withoutDynamic(g), job);

// Chase other bots out of the sorting station: the fan sweep needs the whole
// disc around the centre clear, and a loitering bot in it suspends the job
// forever. Yell at anyone inside (except higher-priority workers and the
// tape bot mid-draw, who outrank the sorter anyway).
function chaseStation(g, bot, job) {
  if ((!g.hard && job?.kind !== 'repair-stack') || !job?.plan) return;
  for (const o of bots(g)) {
    if (o === bot || o.show !== 1 || o.state === 'flee') continue;
    if (o.state === 'working' && outranks(g, o, bot)) continue;
    if (sorterDistance(o, job.plan.center) >= SORTER_FAN_RADIUS + SORTER_SLOT_RADIUS + BOT_R) continue;
    if (!(o.yelledUntil > g.clock)) shiftBump(g, 'sorterChases');
    o.yelledBy = botKey(g, bot); o.yelledUntil = g.clock + YELL_SECS;
    if (!(bot.say?.until > g.clock)) speak(g, bot, 'yell');
  }
}

function forkliftWait(g, job) {
  if (!job.plan || job.phase === 'plan' || !g.trucks.some((t) => !t.gone)
    || !jobClearStatic(g, job)) return null;
  const source = tagged(g, job.source) || tagged(g, job.assembled) || job.sourceAt;
  const truck = g.trucks.filter((t) => !t.gone && !jobClear({ ...g, trucks: [t] }, job))
    .sort((a, b) => sorterDistance(source, a.fl) - sorterDistance(source, b.fl))[0];
  if (!truck) return null;
  const dx = truck.fl.x - source.x, dy = truck.fl.y - source.y, distance = Math.hypot(dx, dy);
  let goal = null;
  for (let d = 1.25; d < distance; d += 0.1) {
    const p = { x: source.x + dx * d / distance, y: source.y + dy * d / distance };
    if (clearSorterPoint(g, p, BOT_R + 0.15)) { goal = p; break; }
  }
  return { truck, goal };
}

// Where the sorter waits out a dynamic blocker on a repair job: a clear
// point near its fan centre, so it is visibly on station chasing bots
// (chaseStation) instead of loitering at home. Truck blockers use the
// glare point from forkliftWait instead.
function repairWaitGoal(g, bot, job) {
  if (job.kind !== 'repair-stack' || !job.plan || jobClear(g, job) || !jobClearStatic(g, job)) return null;
  const c = job.plan.center;
  if (clearSorterPoint(g, c, BOT_R + 0.15)) return c;
  for (let r = 0.5; r <= 2.5; r += 0.5) for (let i = 0; i < 16; i++) {
    const a = i * Math.PI / 8, p = { x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r };
    if (clearSorterPoint(g, p, BOT_R + 0.15)) return p;
  }
  return null;
}

function planSorterJob(g, source, job, anchor = source) {
  if (job.alignOnly && !job.separateDamage) return planSorterAlignment(g, source);
  const sound = job.separateDamage ? soundStack(source) : source;
  const damageColor = job.separateDamage
    ? source.layers.find((_, i) => repairablyDamaged(source.pen?.[i])) : undefined;
  const damageOpen = job.separateDamage && source.pen?.at(-1)?.open
    && repairablyDamaged(source.pen.at(-1)) && source.pen.slice(0, -1).some(repairablyDamaged);
  const plan = planSorterFan(g, source, anchor, job.separateDamage
    ? { layers: sound.layers, pen: sound.pen, extraSlots: damageOpen ? 2 : 1, damageColor }
    : undefined);
  if (plan && damageOpen) plan.slots.at(-1).buffer = true;
  return plan;
}

function relocationPlan(g, source, job) {
  for (let r = 2; r <= SORTER_RELOCATE_RADIUS; r += 1) for (let i = 0; i < 16; i++) {
    const a = i * Math.PI / 8, anchor = { x: source.x + Math.cos(a) * r, y: source.y + Math.sin(a) * r };
    const plan = planSorterJob(g, source, job, anchor);
    if (plan) return plan;
  }
  return null;
}

function scanJobs(g, bot) {
  const padOnly = g.hard || !!g.endless;
  const pads = g.sorterPads || [];
  // A damaged stack on the repair turntable outranks refills and pad jobs.
  if (!bot.jobs.some((job) => job.kind === 'repair-stack')) {
    const stack = repairStackCandidate(g);
    bot.repairBlocked = false;
    if (stack && repairAbandoned(g, bot, stack)) bot.repairBlocked = true;
    else if (stack) {
      // A plan blocked only by bots/trucks still queues: the sorter
      // comes over, chases bots and glares at trucks until it clears.
      const plan = planRepairStack(g, bot, stack) || planRepairStack(g, bot, stack, true);
      if (plan) createRepairJob(g, bot, stack, plan);
      else {
        bot.repairBlocked = true;
        if (g.clock >= (bot.repairStackBlockedAt || 0)) {
          bot.repairStackBlockedAt = g.clock + 30;
          bot.lastJobType = 'repair';
          speak(g, bot, 'work');
        }
      }
    }
  } else bot.repairBlocked = false;
  // Refills queue before sorting jobs, and job selection prefers them: an
  // unfilled barrel outranks an unsorted stack at another workplace.
  for (const pad of pads) {
    if (bot.jobs.some((job) => job.pad === pad.id)) continue;
    const stack = g.stacks.find((s) => refillable(g, s, pad));
    if (stack) createRefillJob(g, bot, stack, pad);
  }
  for (const pad of pads) {
    if (bot.jobs.some((job) => job.pad === pad.id)) continue;
    const stack = g.stacks.find((s) => eligible(g, s, true) && !s.sorterToken && sorterDistance(s, pad) < 0.45);
    if (stack) onDropOffLoaded(g, bot, pad, stack);
  }
  if (!padOnly && !bot.jobs.length) {
    const trucks = truckCircles(g);
    const candidates = g.stacks.filter((s) => eligible(g, s, false) && !s.sorterToken
      && !pads.some((pad) => sorterDistance(s, pad) < 0.45) && clearOfTrucks(s, trucks)
      && !((bot.skip || {})[sourceKey(s)] > g.clock));
    candidates.sort((a, b) => {
      const gap = (s) => Math.min(20, ...trucks.map((c) => sorterDistance(s, c) - c.r));
      return gap(b) - gap(a) || sorterDistance(a, bot) - sorterDistance(b, bot);
    });
    if (candidates.length) createJob(g, bot, candidates[0]);
  }
  for (const job of [...bot.jobs]) {
    if (job.phase !== 'plan') continue;
    const source = tagged(g, job.source);
    if (!source) continue;
    const padOnlyJob = padOnly || !!job.pad;
    if (job.kind === 'refill') {
      if (!refillable(g, source, (g.sorterPads || []).find((p) => p.id === job.pad) || source, job.source)) {
        abortSorterJob(g, bot, job, 'no-work');
        continue;
      }
      job.plan = planSorterAlignment(g, source);
      const pad = (g.sorterPads || []).find((p) => p.id === job.pad);
      if (!job.plan) {
        if (pad) pad.blocked = !planSorterAlignment({ ...g, trucks: [] }, source);
        continue;
      }
      if (pad) { pad.blocked = false; pad.call = { id: job.id, time: g.clock }; }
      job.slots = [];
      job.phase = 'go';
      continue;
    }
    if (job.pad) {
      const sortable = job.separateDamage ? soundStack(source) : source;
      job.alignOnly = !job.separateDamage && !needsSorting(g, sortable, true);
      if (job.alignOnly && !needsAlignment(sortable)) {
        abortSorterJob(g, bot, job, 'no-work');
        const pad = (g.sorterPads || []).find((p) => p.id === job.pad);
        if (pad) pad.blocked = false;
        continue;
      }
    }
    job.plan = planSorterJob(g, source, job);
    if (!job.plan && !padOnlyJob) job.plan = relocationPlan(g, source, job);
    const pad = job.pad && (g.sorterPads || []).find((p) => p.id === job.pad);
    if (!job.plan) {
      if (pad) {
        const withoutTrucks = { ...g, trucks: [] };
        pad.blocked = !planSorterJob(withoutTrucks, source, job);
      }
      if (!padOnlyJob) {
        (bot.skip ||= {})[sourceKey(source)] = g.clock + 10;
        abortSorterJob(g, bot, job, 'no-space');
      }
      continue;
    }
    if (pad) {
      pad.blocked = false;
      pad.call = { id: job.id, time: g.clock };
    }
    job.slots = job.plan.slots.map((slot) => ({ ...slot, token: null, height: 0 }));
    job.phase = sorterDistance(job.plan.anchor, source) > 0.2 ? 'pickup' : 'go';
  }
}

function sourcePickupIndex(source, job) {
  let i = source.layers.length - 1;
  if (source.pen[i]?.barrelPart === 'top') return i - 1;
  const damaged = job.separateDamage && repairablyDamaged(source.pen[i]);
  while (i > (job.keepBottom || 0) && source.layers[i - 1] === source.layers[i]
    && !source.pen[i - 1]?.barrelPart
    && (job.separateDamage && repairablyDamaged(source.pen[i - 1])) === damaged) i--;
  return i;
}

function detachPiece(g, bot, job) {
  const source = tagged(g, job.source), i = sourcePickupIndex(source, job);
  if (i > 0) clearReportedWonky(source.pen);
  const piece = { x: source.x, y: source.y, a: source.a || 0, layers: [], rots: [], offs: [], pen: [] };
  for (const k of ['layers', 'rots', 'offs', 'pen']) piece[k].push(...source[k].splice(i));
  if (!source.layers.length) { g.stacks.splice(g.stacks.indexOf(source), 1); job.sourceGone = true; }
  else if (job.keepBottom && source.layers.length === job.keepBottom) {
    job.sourceGone = true; job.assembled = job.source; job.assembledAt = { ...job.sourceAt };
    job.assembledExpected = signature(source);
  }
  else job.expected = signature(source);
  const damaged = job.separateDamage && repairablyDamaged(piece.pen[0]);
  bot.carry = piece; bot.carryZ = i * LEVEL_H; job.carryKind = damaged ? 'damage' : 'piece';
  job.destination = damaged ? job.slots.findIndex((slot) => slot.damageBuffer
    && !!slot.buffer === !!(piece.pen.at(-1)?.open && job.slots.some((s) => s.damageBuffer && s.buffer)))
    : job.slots.findIndex((slot) => !slot.damageBuffer && slot.color === piece.layers[0]
    && !!slot.buffer === !!(piece.pen.at(-1)?.open && job.slots.some((s) => s.buffer)));
  if (job.slots[job.destination].buffer) job.slots[job.destination].count = piece.layers.length;
  job.phase = 'lift';
}

function nextSortPhase(g, job) {
  const source = job.sourceGone ? null : tagged(g, job.source);
  while (job.orderIndex < job.order.length) {
    const color = job.order[job.orderIndex];
    if (job.slots.some((slot) => slot.token && slot.color === color && !slot.buffer && !slot.damageBuffer)) return 'restack-select';
    if (source?.layers.some((layer, i) => layer === color
      && (!job.separateDamage || !repairablyDamaged(source.pen?.[i])))) return 'face';
    if (job.slots.some((slot) => slot.token && slot.color === color && !slot.damageBuffer)) return 'restack-select';
    job.orderIndex++;
  }
  return source?.layers.length ? 'face' : 'complete';
}

function pieceAssembly(g, job) {
  const slot = job.slots[job.destination];
  return job.assembled && job.assembled !== job.source && !slot.buffer && !slot.damageBuffer
    && slot.color === job.order[job.orderIndex] ? tagged(g, job.assembled) : null;
}

function deliverPiece(g, bot, job) {
  const slot = job.slots[job.destination], piece = bot.carry;
  if (slot.damageBuffer) {
    let target = slot.token && tagged(g, slot.token);
    if (target?.pen.at(-1)?.open) { abortSorterJob(g, bot, job, 'obstructed'); return; }
    if (!target) {
      slot.token = `${job.id}:damaged${slot.buffer ? ':open' : ''}`;
      target = { x: slot.x, y: slot.y, a: piece.a, layers: [], rots: [], offs: [], pen: [], sorterToken: slot.token };
      placeCargo(g, target);
    }
    for (const k of ['layers', 'rots', 'offs', 'pen']) target[k].push(...piece[k]);
    slot.height = target.layers.length;
    bot.carry = null; bot.carryZ = 0;
    const next = job.sourceGone ? nextSortPhase(g, job) : 'face';
    if (next === 'complete') beginAlignment(g, job, 'complete');
    else job.phase = next;
    return;
  }
  const base = pieceAssembly(g, job);
  let target = base || slot.token && tagged(g, slot.token);
  if (target?.pen.at(-1)?.open) { abortSorterJob(g, bot, job, 'obstructed'); return; }
  const start = target?.layers.length || 0;
  if (!target) {
    slot.token = `${job.id}:slot:${job.destination}`;
    target = { x: slot.x, y: slot.y, a: piece.a, layers: [], rots: [], offs: [], pen: [], sorterToken: slot.token };
    g.stacks.push(target);
  }
  for (const k of ['layers', 'rots', 'offs', 'pen']) target[k].push(...piece[k]);
  if (!base) slot.height = target.layers.length;
  bot.carry = null; bot.carryZ = 0;
  if (base || !job.keepBottom && !job.assembled && !slot.buffer && slot.color === job.order[0]) {
    if (!base) {
      job.assembled = slot.token; job.assembledAt = { x: slot.x, y: slot.y };
      slot.token = null; job.baseAligned = true;
    }
    job.assembledExpected = signature(target);
    beginAlignment(g, job, nextSortPhase(g, job), start, true);
    return;
  }
  if (job.assembled && job.assembled !== job.source) {
    job.phase = nextSortPhase(g, job);
    return;
  }
  if (job.sourceGone && job.assembled === job.source && job.orderIndex === 0
    && !job.slots.some((s) => !s.buffer && s.token && s.color === job.order[0])) job.orderIndex = 1;
  if (!job.sourceGone) job.phase = 'face';
  else if (job.assembled && !job.baseAligned) {
    job.baseAligned = true; beginAlignment(g, job, 'restack-select');
  } else job.phase = 'restack-select';
}

function extendArm(bot, dt) {
  bot.arm = Math.min(1, bot.arm + dt / SORTER_WORK_SECS);
  const target = armTarget(bot);
  return bot.arm === 1 && (!bot.armPose || Math.abs(bot.armPose.x - target.x) < 0.06
    && Math.abs(bot.armPose.z - target.z) < 0.06);
}

function moveCargo(bot, p, z) {
  Object.assign(bot.carry, { x: p.x, y: p.y });
  bot.carryZ = z;
}

function pickUpTransport(g, bot, job, target, kind) {
  g.stacks.splice(g.stacks.indexOf(target), 1);
  bot.carry = target; bot.carryZ = 0; bot.armZ = 0;
  job.carryKind = kind; job.phase = 'transport-pickup'; job.dropProgress = 0;
}

function finishJob(g, bot, job) {
  bot.lastJobTruck = job.sourceTruck ?? null;
  bot.lastJobType = job.kind === 'refill' ? 'refill' : job.kind === 'repair-stack' ? 'repair' : 'sort';
  const assembled = tagged(g, job.assembled);
  // A repair-stack result is deliberately sloppy, never marked sorted.
  if (assembled && job.kind !== 'repair-stack') assembled.sorterSorted = signature(assembled);
  const damageSlot = job.slots.find((slot) => slot.damageBuffer && slot.token);
  const damaged = damageSlot && tagged(g, damageSlot.token);
  releaseTokens(g, job);
  bot.jobs = bot.jobs.filter((item) => item !== job);
  bot.active = null; bot.arm = 0; bot.navRadius = BOT_R; bot.path = []; bot.repath = 0;
  if (job.kind !== 'repair-stack') shiftBump(g, job.kind === 'refill' ? 'barrelsRefilled' : 'sorterJobs');
  event(g, bot, job.kind === 'refill' ? 'refill-complete'
    : job.kind === 'repair-stack' ? 'repair-stack-complete' : 'sort-complete', job);
  if (damaged && (needsSorting(g, damaged, g.hard || !!g.endless || !!job.pad) || needsAlignment(damaged))) {
    const pad = (g.sorterPads || []).find((p) => p.id === job.pad);
    createJob(g, bot, damaged, pad);
  }
}

function beginAlignment(g, job, next = 'complete', start = 0, contact = false) {
  const stack = tagged(g, job.assembled);
  stack.rots ||= stack.layers.map(() => stack.a || 0);
  stack.offs ||= stack.layers.map(() => ({ x: 0, y: 0 }));
  job.alignAngle = alignedAngle(stack.rots[start], job.baseAngle, start);
  job.alignTargetIndex = start; job.alignIndex = start; job.alignNext = next;
  job.alignGrip = contact ? start : null; job.phase = 'align';
}

function alignLayers(stack, i, angle, x, y) {
  const off = stack.offs[i], da = angle - stack.rots[i], c = Math.cos(da), s = Math.sin(da);
  for (let j = i + 1; j < stack.layers.length; j++) {
    const upper = stack.offs[j], dx = upper.x - off.x, dy = upper.y - off.y;
    upper.x = x + c * dx - s * dy;
    upper.y = y + s * dx + c * dy;
    stack.rots[j] += da;
  }
  stack.rots[i] = angle; off.x = x; off.y = y;
  if (i === 0) stack.a = angle;
}

function fleeCargoImpact(g, bot, job, before) {
  const cargo = bot.carry, da = angDiff(before.rots[0], cargo.rots[0]);
  const distance = Math.hypot(cargo.x - before.x, cargo.y - before.y);
  const radius = Math.max(...before.offs.map((o, i) => Math.hypot(o.x, o.y) + Math.hypot(BOX_HALF_X, halfY(cargo.pen?.[i]))));
  const steps = Math.max(1, Math.ceil((distance + Math.abs(da) * radius) / 0.05));
  const obstacles = [];
  for (const w of g.walls) {
    const poly = w.poly || rectPoly(w.x + w.w / 2, w.y + w.h / 2, w.w / 2, w.h / 2);
    obstacles.push({ poly, low: 0, high: w.mast ? REPAIR_MAST_H : Infinity });
  }
  for (const stack of g.stacks) {
    if (stack.leaving) continue;
    for (let i = 0; i < stack.layers.length; i++) {
      const off = stack.offs?.[i] || { x: 0, y: 0 };
      obstacles.push({ poly: rectPoly(stack.x + off.x, stack.y + off.y, BOX_HALF_X, halfY(stack.pen?.[i]),
        stack.rots?.[i] ?? stack.a ?? 0), low: i * LEVEL_H, high: (i + 1) * LEVEL_H,
      pickup: !!stack.sorterToken && (stack.sorterToken === job.source || stack.sorterToken === job.assembled
        || job.slots.some((slot) => slot.token === stack.sorterToken)) });
    }
  }
  const contacts = (t) => {
    const c = Math.cos(da * t), s = Math.sin(da * t), found = new Set();
    for (let i = 0; i < cargo.layers.length; i++) {
      const off = before.offs[i], x = before.x + (cargo.x - before.x) * t + c * off.x - s * off.y;
      const y = before.y + (cargo.y - before.y) * t + s * off.x + c * off.y;
      const poly = rectPoly(x, y, BOX_HALF_X, halfY(cargo.pen?.[i]), before.rots[i] + da * t);
      const low = bot.carryZ + i * LEVEL_H, high = low + LEVEL_H;
      obstacles.forEach((o, j) => {
        if (low < o.high - 1e-8 && high > o.low + 1e-8 && sat(poly, o.poly)) found.add(`${i}:${j}`);
      });
    }
    return found;
  };
  // Existing pickup contacts are allowed until the boxes separate from them.
  const existing = contacts(0);
  if ([...existing].some((key) => !obstacles[Number(key.split(':')[1])].pickup)) return 0;
  for (let n = 1; n <= steps; n++) {
    const t = n / steps, current = contacts(t);
    for (const key of existing) if (!current.has(key)) existing.delete(key);
    if ([...current].some((key) => !existing.has(key))) return (n - 1) / steps;
  }
  return null;
}

function stepFleeCarry(g, bot, job, dt, holdBlocked = false) {
  const clear = jobClear(g, job);
  const returnPiece = clear && !job.fleeDrop && ['piece', 'open', 'restack', 'repair-piece'].includes(job.carryKind);
  const goal = returnPiece && sorterDistance(bot, job.plan.center) >= 0.35 ? job.plan.center : null;
  const dx = bot.carry.x - bot.x, dy = bot.carry.y - bot.y, c = Math.cos(bot.a), s = Math.sin(bot.a);
  // Keep the intended grip in bot-local coordinates while the load catches up to turns.
  const spring = job.fleeSpring ||= { x: c * dx + s * dy, y: -s * dx + c * dy, vx: 0, vy: 0 };
  spring.a ??= angDiff(bot.a, bot.carry.rots?.[0] ?? bot.carry.a ?? 0);
  bot.carry.rots ||= bot.carry.layers.map(() => bot.carry.a || 0);
  bot.carry.offs ||= bot.carry.layers.map(() => ({ x: 0, y: 0 }));
  const before = { x: bot.carry.x, y: bot.carry.y, a: bot.carry.a || 0,
    rots: [...bot.carry.rots], offs: bot.carry.offs.map((o) => ({ ...o })) };
  const wasFleeing = bot.state === 'flee';
  const routeFailures = bot.routeFailures || 0, stuckFailures = bot.stuckFailures || 0, routeFailed = bot.routeFailed;
  stepWorker(g, bot, dt, true, goal, `${job.id}:flee-carry`, SPEED, goal ? null : true);
  if (!bot.carry || !bot.jobs.includes(job)) return;
  if (goal && !routeFailed && ((bot.routeFailures || 0) > routeFailures || (bot.stuckFailures || 0) > stuckFailures)) {
    bot.routeFailures = routeFailures; bot.stuckFailures = stuckFailures; bot.routeFailed = false;
    job.fleeDrop = true;
  }
  if (bot.state !== 'working' || bot.routeLoiter || goal || holdBlocked) {
    const c = Math.cos(bot.a), s = Math.sin(bot.a), omega = bot.state === 'flee' ? 10 : 60, decay = Math.exp(-omega * dt);
    const target = { x: bot.x + c * spring.x - s * spring.y, y: bot.y + s * spring.x + c * spring.y };
    if (bot.state === 'flee') {
      for (const axis of ['x', 'y']) {
        const velocity = `v${axis}`, offset = bot.carry[axis] - target[axis];
        const term = spring[velocity] + omega * offset;
        bot.carry[axis] = target[axis] + (offset + term * dt) * decay;
        spring[velocity] = (spring[velocity] - omega * term * dt) * decay;
      }
    } else {
      bot.carry.x = target.x;
      bot.carry.y = target.y;
      spring.vx = spring.vy = 0;
    }
    const angle = bot.carry.rots?.[0] ?? bot.carry.a ?? 0, targetAngle = bot.a + spring.a;
    const da = angDiff(angle, targetAngle);
    bot.carry.a = (bot.carry.a || 0) + da;
    for (let i = 0; i < bot.carry.layers.length; i++) {
      bot.carry.rots[i] += da;
      const off = bot.carry.offs[i], x = off.x, y = off.y;
      off.x = Math.cos(da) * x - Math.sin(da) * y;
      off.y = Math.sin(da) * x + Math.cos(da) * y;
    }
  } else delete job.fleeSpring;
  if (bot.state === 'flee') {
    const impact = fleeCargoImpact(g, bot, job, before);
    if (impact !== null) {
      const cargo = bot.carry, da = angDiff(before.rots[0], cargo.rots[0]) * impact, c = Math.cos(da), s = Math.sin(da);
      cargo.x = before.x + (cargo.x - before.x) * impact;
      cargo.y = before.y + (cargo.y - before.y) * impact;
      cargo.a = before.a + da;
      for (let i = 0; i < cargo.layers.length; i++) {
        cargo.rots[i] = before.rots[i] + da;
        cargo.offs[i] = { x: c * before.offs[i].x - s * before.offs[i].y, y: s * before.offs[i].x + c * before.offs[i].y };
      }
      dropSorterCargo(g, bot);
      abortSorterJob(g, bot, job, 'obstructed');
      return;
    }
  }
  bot.arm = 1; bot.armReach = sorterDistance(bot, bot.carry); bot.armZ = bot.carryZ;
  if (bot.state === 'flee') {
    job.fleeCarry = true;
    if (!wasFleeing) event(g, bot, 'scare-flee', job);
    return;
  }
  if (holdBlocked) return;
  if (bot.show !== 1 || bot.state !== 'working' || bot.routeLoiter || goal) return;

  let target, height = 0;
  if (returnPiece) {
    const slot = job.carryKind === 'open' ? job.slots[job.openSlot]
      : job.carryKind === 'restack' ? job.slots[job.returnSlot]
        : job.carryKind === 'repair-piece' && job.pickFrom === 'queue' ? job.slots[0]
        : job.carryKind === 'repair-piece' && job.pickFrom === 'buffer' ? job.slots[2] : null;
    const stack = job.carryKind === 'repair-piece'
      ? job.pickFrom === 'queue' ? repairQueue(g, job)
        : job.pickFrom === 'buffer' ? repairBuffer(g, job)
        : job.pickFrom === 'assembled' ? job.assembled && tagged(g, job.assembled)
          : tagged(g, job.source)
      : slot ? tagged(g, slot.token) : tagged(g, job.source);
    target = stack || slot || job.sourceAt;
    height = (stack?.layers.length || 0) * LEVEL_H;
  } else {
    target = bot.carry;
    if (!clearSorterPoint(g, target, SORTER_SLOT_RADIUS)) target = findClearFloor(g, bot.carry, bot, job.sourceAt);
  }
  const desired = Math.atan2(target.y - bot.y, target.x - bot.x);
  if (Math.abs(turnTo(bot, desired, dt)) >= 0.05) return;
  const distance = sorterDistance(bot.carry, target);
  const fraction = bot.carryZ + 1e-8 < height ? 0 : distance ? Math.min(1, dt * 2 / distance) : 1;
  const z = fraction === 1 || bot.carryZ < height
    ? bot.carryZ + Math.max(-dt * 2, Math.min(dt * 2, height - bot.carryZ)) : bot.carryZ;
  moveCargo(bot, { x: bot.carry.x + (target.x - bot.carry.x) * fraction,
    y: bot.carry.y + (target.y - bot.carry.y) * fraction }, z);
  bot.armReach = sorterDistance(bot, bot.carry); bot.armZ = bot.carryZ;
  if (fraction < 1 || Math.abs(bot.carryZ - height) > 1e-8) return;
  delete job.fleeCarry;
  if (returnPiece && job.carryKind === 'repair-piece') {
    putRepairPieceBack(g, bot, job);
    job.phase = 'repair-pick';
  } else if (returnPiece && (job.carryKind === 'piece' || job.carryKind === 'damage')) {
    if (putPieceBack(g, bot, job)) job.phase = 'face';
    else abortSorterJob(g, bot, job, 'obstructed');
  } else if (returnPiece && job.carryKind === 'open') {
    if (!putOpenBack(g, bot, job)) abortSorterJob(g, bot, job, 'obstructed');
  } else if ((returnPiece && job.carryKind === 'restack') || job.carryKind === 'return' || job.carryKind === 'relocate') {
    putWholeBack(g, bot, job);
  } else {
    delete bot.carry.sorterToken;
    placeCargo(g, bot.carry);
    bot.carry = null; bot.carryZ = 0;
    abortSorterJob(g, bot, job, 'obstructed');
  }
}

function sorterStep(g, dt) {
  const bot = g.sorterBot;
  if (!bot) return;
  if (stepGreetPause(g, bot, dt)) return;
  bot.jobs ||= [];
  for (const job of [...bot.jobs]) if (!validJob(g, bot, job)) abortSorterJob(g, bot, job);
  for (const pad of g.sorterPads || []) {
    if (pad.blocked && !bot.jobs.some((job) => job.pad === pad.id && job.phase === 'plan')) pad.blocked = false;
  }
  for (const job of bot.jobs) if (job.baseAngle === undefined) {
    const stack = tagged(g, job.source) || tagged(g, job.assembled) || bot.carry;
    job.baseAngle = baseAngle(stack?.rots?.[0] ?? stack?.a ?? 0);
    if (job.phase === 'align') {
      job.alignIndex = 0; job.alignTargetIndex = undefined; job.alignGrip = null;
    }
  }
  if (g.clock >= (bot.nextScan || 0) && bot.state !== 'flee') {
    bot.nextScan = g.clock + SORTER_SCAN_SECS;
    scanJobs(g, bot);
  }
  // A static blocker mid-job (a stack dropped on a slot or in the arc)
  // ends the repair job: the sorter leaves and the mess is the player's
  // to manage. One second of grace so a landing stack does not abort
  // the job on a transient frame. Carried cargo is put back first by
  // abortSorterJob; a lone box left on the pad falls back to manual.
  for (const item of [...bot.jobs]) {
    if (item.kind !== 'repair-stack' || !item.plan) continue;
    if (jobClearStatic(g, item)) { delete item.staticBlockedSince; continue; }
    item.staticBlockedSince ??= g.clock;
    if (g.clock - item.staticBlockedSince < 1) continue;
    const pad = repairPadStack(g);
    if (pad) bot.repairAbandoned = { until: g.clock + 30, x: pad.x, y: pad.y, layers: JSON.stringify(pad.layers) };
    abortSorterJob(g, bot, item, 'repair-obstructed');
  }
  let job = bot.jobs.find((item) => item.id === bot.active), suspended = null;
  // Highest priority: a ready repair-stack job preempts any other job the
  // sorter is not physically carrying cargo for; the other job resumes later.
  if (job && job.kind !== 'repair-stack' && !bot.carry && bot.state !== 'flee'
    && bot.jobs.some((item) => item.kind === 'repair-stack' && item.phase !== 'plan' && jobClear(g, item))) {
    if (job.phase === 'align') job.alignGrip = null;
    bot.active = null; job = null; bot.arm = 0; bot.path = []; bot.repath = 0;
  }
  const traveling = (j) => ['pickup', 'transport-pickup', 'relocate', 'return-carry', 'return-drop', 'recover-return'].includes(j.phase);
  if (job && bot.carry) {
    const threatened = !!threatOf(g, bot).kind;
    const blocked = !traveling(job) && !jobClear(g, job);
    if (job.fleeCarry || threatened || blocked) {
      if (threatened) job.fleeCarry = true;
      if (blocked && !job.fleeCarry) bot.debugTask = 'waiting for a clear sorting station';
      stepFleeCarry(g, bot, job, dt, blocked && !job.fleeCarry);
      return;
    }
    delete job.fleeSpring;
  }
  if (job && !traveling(job) && !jobClear(g, job)) {
    if (job.phase === 'align') job.alignGrip = null;
    if (bot.carry && (job.carryKind === 'piece' || job.carryKind === 'damage')) {
      if (putPieceBack(g, bot, job)) job.phase = 'face';
      else abortSorterJob(g, bot, job, 'obstructed');
    } else if (bot.carry && job.carryKind === 'open') {
      if (!putOpenBack(g, bot, job)) abortSorterJob(g, bot, job, 'obstructed');
    } else if (bot.carry && job.carryKind === 'repair-piece') {
      putRepairPieceBack(g, bot, job);
      job.phase = 'repair-pick';
    } else if (bot.carry) putWholeBack(g, bot, job);
    suspended = job; bot.active = null; job = null; bot.arm = 0;
    bot.path = []; bot.repath = 0;
  }
  if (!job && bot.state !== 'flee') {
    const ready = bot.jobs.filter((item) => item.phase !== 'plan' && (traveling(item) || jobClear(g, item)));
    job = ready.find((item) => item.kind === 'repair-stack') || ready.find((item) => item.kind === 'refill') || ready[0];
    if (job) bot.active = job.id;
  }
  if (!job) {
    for (const item of bot.jobs) chaseStation(g, bot, item);
    const waiting = bot.jobs.map((item) => forkliftWait(g, item)).find(Boolean);
    const repairWait = !waiting && bot.jobs.map((item) => repairWaitGoal(g, bot, item)).find(Boolean);
    bot.debugTask = bot.jobs.length ? 'waiting for a clear sorting station' : null;
    const wasFleeing = bot.state === 'flee';
    const goal = waiting?.goal && sorterDistance(bot, waiting.goal) >= 0.35 ? waiting.goal
      : repairWait && sorterDistance(bot, repairWait) >= 0.35 ? repairWait : null;
    const routeFailures = bot.routeFailures || 0, stuckFailures = bot.stuckFailures || 0, routeFailed = bot.routeFailed;
    stepWorker(g, bot, dt, !!waiting || !!repairWait, goal, waiting ? 'sorter-forklift-wait' : repairWait ? 'sorter-repair-wait' : null, SPEED, goal ? null : true);
    if (waiting && bot.planKey === 'sorter-forklift-wait' && !routeFailed) {
      if ((bot.routeFailures || 0) > routeFailures) bot.routeFailures = routeFailures;
      if ((bot.stuckFailures || 0) > stuckFailures) bot.stuckFailures = stuckFailures;
      bot.routeFailed = false;
    }
    if (waiting && !goal && bot.show === 1 && bot.state === 'working' && !bot.routeLoiter) {
      turnTo(bot, Math.atan2(waiting.truck.fl.y - bot.y, waiting.truck.fl.x - bot.x), dt);
    }
    if (!wasFleeing && bot.state === 'flee') event(g, bot, 'scare-flee', suspended);
    return;
  }
  chaseStation(g, bot, job);
  bot.debugTask = job.kind === 'refill' ? `refilling barrel: ${job.phase}`
    : job.kind === 'repair-stack' ? `repairing stack: ${job.phase}` : `sorting: ${job.phase}`;

  const source = tagged(g, job.source);
  let goal = null, goalRegion = null;
  if (!traveling(job) && sorterDistance(bot, job.plan.center) >= 0.35) goal = job.plan.center;
  if (job.phase === 'go') goal = job.plan.center;
  const pickup = job.phase === 'pickup' ? source : job.phase === 'recover-return' ? tagged(g, job.assembled) : null;
  if (pickup) {
    if (clearPickup(g, pickup, bot, PICKUP_REACH)) {
      if (bot.state !== 'flee') bot.path = [];
    }
    else {
      goal = { x: pickup.x, y: pickup.y };
      goalRegion = (p) => clearPickup(g, pickup, p, PICKUP_ROUTE_REACH);
    }
  }
  if (job.phase === 'relocate') goal = job.plan.center;
  if (job.phase === 'return-carry') {
    const dx = job.origin.x - bot.x, dy = job.origin.y - bot.y, d = Math.hypot(dx, dy) || 1;
    if (d <= SORTER_TRANSPORT_REACH + 0.25) job.phase = 'return-drop';
    else goal = { x: job.origin.x - dx / d * SORTER_TRANSPORT_REACH, y: job.origin.y - dy / d * SORTER_TRANSPORT_REACH };
  }
  const wasFleeing = bot.state === 'flee';
  bot.navRadius = bot.carry && (job.carryKind === 'return' || job.carryKind === 'relocate')
    ? SORTER_SLOT_RADIUS + BOT_R : BOT_R;
  stepWorker(g, bot, dt, true, goal, `${job.id}:${job.phase}`, SPEED, goal ? null : true, goalRegion);
  if (bot.state === 'flee') {
    if (job.phase === 'align') job.alignGrip = null;
    if (bot.carry) job.fleeCarry = true;
    else { bot.arm = 0; bot.navRadius = BOT_R; }
    if (!wasFleeing) event(g, bot, 'scare-flee', job);
    return;
  }
  if (bot.carry && (['relocate', 'return-carry'].includes(job.phase)
    || ['relocate-drop', 'return-drop'].includes(job.phase) && !job.dropProgress)) {
    bot.arm = 1; bot.armReach = SORTER_TRANSPORT_REACH; bot.armZ = SORTER_TRANSPORT_Z;
    moveCargo(bot, { x: bot.x + Math.cos(bot.a) * SORTER_TRANSPORT_REACH,
      y: bot.y + Math.sin(bot.a) * SORTER_TRANSPORT_REACH }, SORTER_TRANSPORT_Z);
  }
  if (bot.show !== 1 || bot.routeLoiter || bot.replacement || bot.state !== 'working') return;

  if (job.kind === 'repair-stack') {
    const queue = job.slots[0];
    const pickTarget = () => job.pickFrom === 'queue' ? repairQueue(g, job)
      : job.pickFrom === 'buffer' ? repairBuffer(g, job)
      : job.pickFrom === 'assembled' ? job.assembled && tagged(g, job.assembled)
        : tagged(g, job.source);
    const dropPoint = () => job.dropTo === 'queue' ? queue
      : job.dropTo === 'buffer' ? job.slots[2]
      : job.dropTo === 'assembled' ? job.slots[1] : job.sourceAt;
    const dropHeight = () => (job.dropTo === 'queue' ? repairQueue(g, job)?.layers.length || 0
      : job.dropTo === 'assembled' ? (job.assembled && tagged(g, job.assembled)?.layers.length) || 0
        : 0) * LEVEL_H;
    if (job.phase === 'repair-go') {
      if (sorterDistance(bot, job.plan.center) < 0.35) repairNext(g, bot, job);
    } else if (job.phase === 'repair-wait') {
      bot.arm = Math.max(0, bot.arm - dt / SORTER_WORK_SECS);
      const lone = tagged(g, job.source);
      if (!lone) abortSorterJob(g, bot, job);
      else if ((lone.pen[0]?.crash || 0) <= 0 && !g.repair?.on) {
        job.stage = job.afterWait; job.afterWait = null;
        repairNext(g, bot, job);
      }
    } else if (job.phase === 'repair-pick') {
      const target = pickTarget();
      if (!target) { abortSorterJob(g, bot, job); return; }
      bot.armReach = sorterDistance(bot, target);
      bot.armZ = (target.layers.length - 1) * LEVEL_H;
      const desired = Math.atan2(target.y - bot.y, target.x - bot.x);
      if (Math.abs(turnTo(bot, desired, dt)) < 0.05 && extendArm(bot, dt)) {
        if (job.pickWhole) {
          g.stacks.splice(g.stacks.indexOf(target), 1);
          bot.carry = target; bot.carryZ = 0;
          if (job.pickFrom === 'source') job.sourceGone = true;
          else if (job.pickFrom === 'assembled') {
            job.assembled = null; job.assembledAt = null; job.assembledExpected = null;
          }
        } else {
          const index = target.layers.length - 1;
          if (index > 0) clearReportedWonky(target.pen);
          const piece = { x: target.x, y: target.y, a: target.a || 0, layers: [], rots: [], offs: [], pen: [] };
          for (const k of ['layers', 'rots', 'offs', 'pen']) piece[k].push(...target[k].splice(index));
          bot.carry = piece; bot.carryZ = index * LEVEL_H;
          if (job.pickFrom === 'source') job.expected = signature(target);
          else if (job.pickFrom === 'queue' || job.pickFrom === 'buffer') {
            const slot = job.pickFrom === 'queue' ? queue : job.slots[2];
            slot.height = target.layers.length;
            if (!target.layers.length) {
              g.stacks.splice(g.stacks.indexOf(target), 1);
              slot.token = null; slot.height = 0;
            }
          }
        }
        bot.carry.rots ||= bot.carry.layers.map(() => bot.carry.a || 0);
        bot.carry.offs ||= bot.carry.layers.map(() => ({ x: 0, y: 0 }));
        job.carryKind = 'repair-piece';
        job.liftZ = Math.max(SORTER_HOVER, dropHeight() + 0.1);
        job.phase = 'repair-lift';
      }
    } else if (job.phase === 'repair-lift' && bot.carry) {
      bot.carryZ = Math.min(job.liftZ, bot.carryZ + dt * 2);
      bot.armZ = bot.carryZ;
      if (bot.carryZ >= job.liftZ) job.phase = 'repair-pivot';
    } else if (job.phase === 'repair-pivot' && bot.carry) {
      const dest = dropPoint();
      const desired = Math.atan2(dest.y - job.plan.center.y, dest.x - job.plan.center.x);
      const left = turnTo(bot, desired, dt);
      moveCargo(bot, { x: job.plan.center.x + Math.cos(bot.a) * SORTER_FAN_RADIUS,
        y: job.plan.center.y + Math.sin(bot.a) * SORTER_FAN_RADIUS }, job.liftZ);
      bot.armReach = SORTER_FAN_RADIUS; bot.armZ = bot.carryZ;
      if (Math.abs(left) < 0.02) { moveCargo(bot, dest, job.liftZ); job.phase = 'repair-lower'; }
    } else if (job.phase === 'repair-lower' && bot.carry) {
      const height = dropHeight();
      bot.carryZ = Math.max(height, bot.carryZ - dt * 2);
      bot.armZ = bot.carryZ;
      if (bot.carryZ <= height) deliverRepairPiece(g, bot, job);
    }
  } else if (job.phase === 'go') {
    if (sorterDistance(bot, job.plan.center) < 0.35) {
      if (job.kind === 'refill') job.phase = 'refill';
      else if (job.alignOnly) {
        job.sourceGone = true; job.assembled = job.source; job.assembledAt = { ...job.sourceAt };
        job.assembledExpected = signature(source); beginAlignment(g, job);
      } else job.phase = 'face';
    }
  } else if (job.phase === 'pickup' && source && clearPickup(g, source, bot, PICKUP_REACH)) {
    bot.armReach = sorterDistance(bot, source);
    const desired = Math.atan2(source.y - bot.y, source.x - bot.x);
    if (Math.abs(turnTo(bot, desired, dt)) < 0.05) {
      if (extendArm(bot, dt)) {
        pickUpTransport(g, bot, job, source, 'relocate');
      }
    }
  } else if (job.phase === 'transport-pickup' && bot.carry) {
    job.dropProgress = Math.min(1, (job.dropProgress || 0) + dt / SORTER_WORK_SECS);
    const t = job.dropProgress * job.dropProgress * (3 - 2 * job.dropProgress);
    const from = job.carryKind === 'return' ? job.assembledAt : job.sourceAt;
    const x = bot.x + Math.cos(bot.a) * SORTER_TRANSPORT_REACH;
    const y = bot.y + Math.sin(bot.a) * SORTER_TRANSPORT_REACH;
    moveCargo(bot, { x: from.x + (x - from.x) * t, y: from.y + (y - from.y) * t }, SORTER_TRANSPORT_Z * t);
    bot.armReach = sorterDistance(bot, bot.carry); bot.armZ = bot.carryZ;
    if (job.dropProgress === 1) {
      job.phase = job.carryKind === 'return' ? 'return-carry' : 'relocate';
      job.dropProgress = 0;
    }
  } else if (job.phase === 'relocate' && bot.carry) {
    if (sorterDistance(bot, job.plan.center) < 0.35 && clearSorterPoint(g, job.plan.anchor, SORTER_SLOT_RADIUS)) {
      job.phase = 'relocate-drop';
    }
  } else if (job.phase === 'relocate-drop' && bot.carry) {
    const anchor = job.plan.anchor;
    bot.armReach = sorterDistance(bot, anchor);
    const desired = Math.atan2(anchor.y - bot.y, anchor.x - bot.x);
    if (Math.abs(turnTo(bot, desired, dt)) < 0.05) {
      job.dropProgress = Math.min(1, (job.dropProgress || 0) + dt / SORTER_WORK_SECS);
      const start = { x: bot.x + Math.cos(bot.a) * SORTER_TRANSPORT_REACH, y: bot.y + Math.sin(bot.a) * SORTER_TRANSPORT_REACH };
      moveCargo(bot, { x: start.x + (anchor.x - start.x) * job.dropProgress,
        y: start.y + (anchor.y - start.y) * job.dropProgress }, SORTER_TRANSPORT_Z * (1 - job.dropProgress));
      bot.armReach = sorterDistance(bot, bot.carry); bot.armZ = bot.carryZ;
      if (job.dropProgress < 1) return;
      Object.assign(bot.carry, job.plan.anchor);
      placeCargo(g, bot.carry); job.sourceAt = { ...job.plan.anchor }; job.expected = signature(bot.carry);
      bot.carry = null; bot.carryZ = 0;
      job.carryKind = null; job.dropProgress = 0; job.phase = 'face';
    }
  } else if (job.phase === 'face' && source) {
    bot.armReach = sorterDistance(bot, source);
    bot.armZ = sourcePickupIndex(source, job) * LEVEL_H;
    const desired = Math.atan2(source.y - bot.y, source.x - bot.x);
    if (Math.abs(turnTo(bot, desired, dt)) < 0.05) {
      if (extendArm(bot, dt)) detachPiece(g, bot, job);
    }
  } else if (job.phase === 'lift' && bot.carry) {
    bot.carryZ = Math.min(SORTER_HOVER, bot.carryZ + dt * 2);
    bot.armZ = bot.carryZ;
    if (bot.carryZ >= SORTER_HOVER) job.phase = job.carryKind === 'open' ? 'pivot-anchor' : 'pivot';
  } else if (job.phase === 'pivot-anchor' && bot.carry) {
    const anchor = job.plan.anchor;
    const desired = Math.atan2(anchor.y - job.plan.center.y, anchor.x - job.plan.center.x);
    const left = turnTo(bot, desired, dt);
    moveCargo(bot, { x: job.plan.center.x + Math.cos(bot.a) * SORTER_FAN_RADIUS,
      y: job.plan.center.y + Math.sin(bot.a) * SORTER_FAN_RADIUS }, SORTER_HOVER);
    if (Math.abs(left) < 0.02) job.phase = 'pivot';
  } else if (job.phase === 'pivot' && bot.carry) {
    const target = pieceAssembly(g, job) || job.slots[job.destination];
    const desired = Math.atan2(target.y - job.plan.center.y, target.x - job.plan.center.x);
    const left = turnTo(bot, desired, dt);
    const a = bot.a;
    moveCargo(bot, { x: job.plan.center.x + Math.cos(a) * SORTER_FAN_RADIUS, y: job.plan.center.y + Math.sin(a) * SORTER_FAN_RADIUS }, SORTER_HOVER);
    if (Math.abs(left) < 0.02) { moveCargo(bot, target, SORTER_HOVER); job.phase = 'lower'; }
  } else if (job.phase === 'lower' && bot.carry) {
    const base = pieceAssembly(g, job);
    // Older saves may already be lowering over the color slot.
    if (base && sorterDistance(bot.carry, base) > 0.02) {
      job.phase = 'lift';
      return;
    }
    const z = (base ? base.layers.length : job.slots[job.destination].height) * LEVEL_H;
    bot.carryZ = Math.max(z, bot.carryZ - dt * 2);
    bot.armZ = bot.carryZ;
    if (bot.carryZ <= z) deliverPiece(g, bot, job);
  } else if (job.phase === 'open-face') {
    const index = job.slots.findIndex((slot) => slot.buffer && slot.token);
    const slot = job.slots[index], target = slot && tagged(g, slot.token);
    if (!target) { abortSorterJob(g, bot, job); return; }
    bot.armReach = sorterDistance(bot, slot);
    const desired = Math.atan2(slot.y - bot.y, slot.x - bot.x);
    if (Math.abs(turnTo(bot, desired, dt)) < 0.05) {
      bot.armZ = 0;
      if (extendArm(bot, dt)) {
        g.stacks.splice(g.stacks.indexOf(target), 1);
        bot.carry = target; bot.carryZ = 0; delete target.sorterToken;
        slot.token = null; slot.height = 0; job.openSlot = index;
        job.destination = slot.damageBuffer
          ? job.slots.findIndex((s) => s.damageBuffer && !s.buffer)
          : job.slots.findIndex((s) => !s.buffer && !s.damageBuffer && s.color === target.layers[0]);
        job.carryKind = 'open'; job.phase = 'lift';
      }
    }
  } else if (job.phase === 'restack-select') {
    const color = job.order[job.orderIndex];
    const slot = job.slots.find((s) => !s.buffer && !s.damageBuffer && s.token && s.color === color)
      || job.slots.find((s) => s.buffer && !s.damageBuffer && s.token && s.color === color);
    if (!slot) { abortSorterJob(g, bot, job); return; }
    const target = tagged(g, slot.token);
    const assembled = job.assembled && tagged(g, job.assembled);
    if (!assembled) {
      job.assembled = slot.token; job.assembledAt = { x: slot.x, y: slot.y };
      job.assembledExpected = signature(target);
      slot.token = null; slot.height = 0;
      if (!job.slots.some((s) => s.token && s.color === color && !s.damageBuffer)) job.orderIndex++;
      beginAlignment(g, job, job.orderIndex < job.order.length ? 'restack-select' : 'complete');
      return;
    }
    const owned = g.stacks.filter((s) => s.sorterToken === job.assembled || s.sorterToken === job.source || job.slots.some((item) => item.token === s.sorterToken));
    if (!clearSorterPoint(g, job.assembledAt, SORTER_SLOT_RADIUS, owned)) return;
    bot.armReach = sorterDistance(bot, slot);
    const desired = Math.atan2(slot.y - bot.y, slot.x - bot.x);
    if (Math.abs(turnTo(bot, desired, dt)) < 0.05) {
      const count = slot.buffer ? target.layers.length : target.pen.at(-1)?.barrelPart === 'top' ? 2 : 1;
      bot.armZ = (target.layers.length - count) * LEVEL_H;
      if (extendArm(bot, dt)) {
        const index = target.layers.length - count;
        if (index) {
          clearReportedWonky(target.pen);
          bot.carry = { x: target.x, y: target.y, a: target.a, layers: [], rots: [], offs: [], pen: [], sorterToken: `${slot.token}:carry` };
          for (const k of ['layers', 'rots', 'offs', 'pen']) bot.carry[k].push(...target[k].splice(index));
          slot.height = target.layers.length;
        } else {
          g.stacks.splice(g.stacks.indexOf(target), 1); bot.carry = target;
        }
        bot.carryZ = index * LEVEL_H;
        job.carryKind = 'restack'; job.returnSlot = job.slots.indexOf(slot);
        job.returnRadius = sorterDistance(slot, job.plan.center);
        job.returnAngle = bot.a;
        job.returnHeight = Math.max(assembled?.layers.length || 0, ...job.slots.map((s) => s.height)) * LEVEL_H + 0.05;
        job.phase = 'restack-lift';
      }
    }
  } else if (job.phase === 'restack-lift' && bot.carry) {
    bot.carryZ = Math.min(job.returnHeight, bot.carryZ + dt * 2);
    bot.armZ = bot.carryZ;
    if (bot.carryZ >= job.returnHeight) job.phase = 'restack-pivot';
  } else if (job.phase === 'restack-pivot' && bot.carry) {
    const anchor = job.assembledAt || job.plan.anchor;
    const desired = Math.atan2(anchor.y - job.plan.center.y, anchor.x - job.plan.center.x);
    const left = turnTo(bot, desired, dt);
    const total = Math.abs(angDiff(job.returnAngle, desired));
    const progress = total > 1e-6 ? 1 - Math.abs(left) / total : 1;
    const targetRadius = sorterDistance(anchor, job.plan.center);
    const radius = job.returnRadius + (targetRadius - job.returnRadius) * Math.max(0, Math.min(1, progress));
    bot.armReach = radius;
    moveCargo(bot, { x: job.plan.center.x + Math.cos(bot.a) * radius,
      y: job.plan.center.y + Math.sin(bot.a) * radius }, job.returnHeight);
    if (Math.abs(left) < 0.02) { moveCargo(bot, anchor, job.returnHeight); job.phase = 'restack-lower'; }
  } else if (job.phase === 'restack-lower' && bot.carry) {
    let assembled = job.assembled && tagged(g, job.assembled);
    const height = (assembled?.layers.length || 0) * LEVEL_H;
    bot.carryZ = Math.max(height, bot.carryZ - dt * 2);
    bot.armZ = bot.carryZ;
    if (bot.carryZ === height) {
      const slot = job.slots[job.returnSlot];
      const last = bot.carry.sorterToken === slot.token, start = assembled?.layers.length || 0;
      if (assembled?.pen.at(-1)?.open) { abortSorterJob(g, bot, job, 'obstructed'); return; }
      if (!assembled) {
        job.assembled = `${job.id}:assembled`; job.assembledAt = { ...job.plan.anchor };
        assembled = { ...bot.carry, ...job.plan.anchor, sorterToken: job.assembled };
        placeCargo(g, assembled);
      } else {
        for (const k of ['layers', 'rots', 'offs', 'pen']) assembled[k].push(...bot.carry[k]);
      }
      job.assembledExpected = signature(assembled);
      if (last) {
        slot.token = null; slot.height = 0;
        if (job.assembled === job.source && !job.slots.some((s) => s.token && s.color === job.order[job.orderIndex])) job.orderIndex++;
      }
      bot.carry = null; bot.carryZ = 0; job.carryKind = null;
      const next = job.assembled === job.source
        ? job.orderIndex < job.order.length ? 'restack-select' : 'complete'
        : nextSortPhase(g, job);
      beginAlignment(g, job, next, start, true);
    }
  } else if (job.phase === 'align') {
    const stack = tagged(g, job.assembled);
    while (job.alignIndex < stack.layers.length) {
      const i = job.alignIndex, off = stack.offs[i];
      const target = job.alignTargetIndex === i ? job.alignAngle : alignedAngle(stack.rots[i], job.baseAngle, i);
      if (Math.abs(angDiff(stack.rots[i], target)) > ALIGN_EPS || Math.hypot(off.x, off.y) > ALIGN_EPS) break;
      alignLayers(stack, i, target, 0, 0);
      job.alignIndex++;
    }
    if (job.alignIndex >= stack.layers.length) {
      if (job.alignNext === 'restack-select' || job.alignNext === 'face') job.phase = job.alignNext;
      else if (job.slots.some((s) => s.damageBuffer && s.buffer && s.token)
        && job.slots.some((s) => s.damageBuffer && !s.buffer && s.token)) job.phase = 'open-face';
      else if (sorterDistance(job.assembledAt, job.origin) < 0.2) finishJob(g, bot, job);
      else job.phase = 'pickup-return';
      return;
    }
    const i = job.alignIndex, off = stack.offs[i];
    if (job.alignTargetIndex !== i) {
      job.alignTargetIndex = i; job.alignAngle = alignedAngle(stack.rots[i], job.baseAngle, i);
    }
    const angle = job.alignAngle;
    bot.armReach = sorterDistance(bot, stack); bot.armZ = i * LEVEL_H;
    const desired = Math.atan2(stack.y - bot.y, stack.x - bot.x);
    if (Math.abs(turnTo(bot, desired, dt)) < 0.05 && (job.alignGrip === i || extendArm(bot, dt))) {
      job.alignGrip = i;
      const da = angDiff(stack.rots[i], angle), step = Math.min(Math.abs(da), dt * 1.5);
      let nextAngle = Math.abs(da) <= step + 1e-8 ? angle : stack.rots[i] + Math.sign(da) * step;
      const d = Math.hypot(off.x, off.y), scale = d > 0 ? Math.max(0, 1 - dt * 0.3 / d) : 0;
      let x = off.x * scale, y = off.y * scale;
      const done = Math.abs(angDiff(nextAngle, angle)) <= ALIGN_EPS && Math.hypot(x, y) <= ALIGN_EPS;
      if (done) { nextAngle = angle; x = 0; y = 0; }
      alignLayers(stack, i, nextAngle, x, y);
      if (done) {
        job.alignIndex++; job.alignGrip = null;
      }
    }
  } else if (job.phase === 'refill' && source) {
    const [base, top] = source.pen || [];
    if (!base || (base.crash || 0) + (top?.crash || 0) > 0) { abortSorterJob(g, bot, job, 'damaged'); return; }
    bot.armReach = sorterDistance(bot, source);
    bot.armZ = LEVEL_H;
    const desired = Math.atan2(source.y - bot.y, source.x - bot.x);
    if (Math.abs(turnTo(bot, desired, dt)) < 0.05 && extendArm(bot, dt)) {
      // Empty to full in SORTER_REFILL_SECS; oilDropped/oilFraction together
      // are the exact dropped amount, so refill just runs it backwards at a
      // steady rate while the pump arm holds still over the barrel.
      const dropped = Math.max(0, barrelDropped(base) - 50 * dt * boostFactor(g, bot) / SORTER_REFILL_SECS);
      base.oilDropped = Math.floor(dropped);
      base.oilFraction = dropped - base.oilDropped;
      if (dropped <= 0) { base.oilDropped = 0; base.oilFraction = 0; finishJob(g, bot, job); }
    }
  } else if (job.phase === 'pickup-return') {
    const target = tagged(g, job.assembled);
    if (!clearSorterPoint(g, job.origin, SORTER_SLOT_RADIUS)) return;
    bot.armReach = sorterDistance(bot, target);
    const desired = Math.atan2(target.y - bot.y, target.x - bot.x);
    if (Math.abs(turnTo(bot, desired, dt)) < 0.05) {
      bot.armZ = 0;
      if (extendArm(bot, dt)) {
        pickUpTransport(g, bot, job, target, 'return');
      }
    }
  } else if (job.phase === 'recover-return') {
    const target = tagged(g, job.assembled);
    if (target && clearPickup(g, target, bot, PICKUP_REACH) && clearSorterPoint(g, job.origin, SORTER_SLOT_RADIUS, [target])) {
      bot.armReach = sorterDistance(bot, target);
      const desired = Math.atan2(target.y - bot.y, target.x - bot.x);
      if (Math.abs(turnTo(bot, desired, dt)) < 0.05) {
        bot.armZ = 0;
        if (extendArm(bot, dt)) {
          pickUpTransport(g, bot, job, target, 'return');
        }
      }
    }
  } else if (job.phase === 'return-drop' && bot.carry) {
    const desired = Math.atan2(job.origin.y - bot.y, job.origin.x - bot.x);
    if (clearSorterPoint(g, job.origin, SORTER_SLOT_RADIUS) && Math.abs(turnTo(bot, desired, dt)) < 0.05) {
      job.dropProgress = Math.min(1, (job.dropProgress || 0) + dt / SORTER_WORK_SECS);
      const start = { x: bot.x + Math.cos(bot.a) * SORTER_TRANSPORT_REACH, y: bot.y + Math.sin(bot.a) * SORTER_TRANSPORT_REACH };
      moveCargo(bot, { x: start.x + (job.origin.x - start.x) * job.dropProgress,
        y: start.y + (job.origin.y - start.y) * job.dropProgress }, SORTER_TRANSPORT_Z * (1 - job.dropProgress));
      bot.armReach = sorterDistance(bot, bot.carry); bot.armZ = bot.carryZ;
      if (job.dropProgress < 1) return;
      Object.assign(bot.carry, job.origin); placeCargo(g, bot.carry);
      bot.carry = null; bot.carryZ = 0; finishJob(g, bot, job);
    }
  }
}

export function stepSorterBot(g, dt) {
  const bot = g.sorterBot;
  if (!bot) return;
  const x = bot.x, y = bot.y, a = bot.a;
  sorterStep(g, dt);
  const travel = (bot.x - x) * Math.cos(bot.a) + (bot.y - y) * Math.sin(bot.a);
  const turn = angDiff(a, bot.a) * 0.24;
  bot.trackLeft = ((bot.trackLeft || 0) + travel - turn) % 0.16;
  bot.trackRight = ((bot.trackRight || 0) + travel + turn) % 0.16;
  const speed = dt > 0 ? travel / dt : 0, turnRate = dt > 0 ? turn / (0.24 * dt) : 0;
  const target = armTarget(bot);
  target.x -= Math.max(-0.1, Math.min(0.1, speed * 0.035));
  target.z += Math.min(0.06, Math.abs(speed) * 0.015);
  target.y = Math.max(-0.1, Math.min(0.1, -turnRate * 0.025));
  const pose = bot.armPose ||= { ...armTarget({}), vx: 0, vy: 0, vz: 0 };
  const job = bot.jobs.find((item) => item.id === bot.active);
  const gripping = !!bot.carry || job?.phase === 'align' && job.alignGrip != null;
  const load = Math.min(1, (bot.carry?.layers.length || 0) / 5);
  const blend = 1 - Math.exp(-dt * 12);
  pose.grip = (pose.grip || 0) + (Number(gripping) - (pose.grip || 0)) * blend;
  pose.load = (pose.load || 0) + (load - (pose.load || 0)) * blend;
  pose.wrist = (pose.wrist || 0) + ((gripping ? -0.12 : 0.18) - (pose.wrist || 0)) * blend;
  // Refill pose: one hand supports the barrel, the other holds the pump still from above.
  const pumping = job?.kind === 'refill' && job.phase === 'refill' && bot.arm > 0.9;
  pose.pump = (pose.pump || 0) + (Number(pumping) - (pose.pump || 0)) * blend;
  target.z -= pose.load * 0.04;
  target.y *= 1 + pose.load * 0.6;
  const omega = 14, damping = 0.75, decay = Math.exp(-damping * omega * dt);
  const wd = omega * Math.sqrt(1 - damping * damping), c = Math.cos(wd * dt), s = Math.sin(wd * dt);
  for (const axis of ['x', 'y', 'z']) {
    const velocity = `v${axis}`, offset = pose[axis] - target[axis], v = pose[velocity] || 0;
    pose[axis] = target[axis] + decay * (offset * c + (v + damping * omega * offset) / wd * s);
    pose[velocity] = decay * (v * c - (damping * omega * v + omega * omega * offset) / wd * s);
  }
}

function armTarget(bot) {
  const arm = Math.max(0, Math.min(1, bot.arm || 0));
  return {
    x: ARM_REST_X + ((bot.armReach || SORTER_FAN_RADIUS) + 0.05 - ARM_REST_X) * arm,
    y: 0,
    z: ARM_REST_Z + (Math.max(0.14, bot.armZ || 0) - ARM_REST_Z) * arm,
  };
}

export function sorterBotShape(bot, g) {
  if (!bot || bot.show <= 0) return null;
  const eyes = bot.state === 'disabled' ? '#556166' : bot.state === 'flee' ? '#ff795e' : bot.confusedUntil > g.clock ? '#e5c4ff' : bot.state === 'working' ? '#ffe06a' : '#8cdeff';
  const height = bot.state === 'disabled' ? 0.02 : bot.state === 'flee' ? 0.12 : bot.confusedUntil > g.clock ? 0.04 : bot.state === 'working' ? 0.045 : 0.08;
  const pose = bot.armPose || armTarget(bot);
  const parts = [
    [0, -0.24, 0.34, 0.085, 0, 0.2, '#292d30'], [0, 0.24, 0.34, 0.085, 0, 0.2, '#292d30'],
    [0, 0, 0.32, 0.22, 0.18, 0.47, '#e47a1d'],
    [-0.28, 0, 0.09, 0.20, 0.18, 0.43, '#a84e18'],
    [0.02, 0, 0.20, 0.19, 0.47, 0.78, '#ef922b'],
    [0.225, 0, 0.006, 0.16, 0.52, 0.72, '#18232a'],
    [0.233, -0.075, 0.005, 0.035, 0.62 - height / 2, 0.62 + height / 2, eyes, bot.state !== 'disabled'],
    [0.233, 0.075, 0.005, 0.035, 0.62 - height / 2, 0.62 + height / 2, eyes, bot.state !== 'disabled'],
  ];
  const lenses = addLightbar(parts, { u: 0.02, hl: 0.06, hw: 0.19, midHw: 0.03, z0: 0.78, z1: 0.85, body: '#ef922b' }, beaconState(bot, undefined, g.clock), beaconPulse(g));
  const links = [];
  const job = bot.jobs?.find((item) => item.id === bot.active);
  const cargo = bot.carry && (job?.fleeCarry || job?.fleeSpring) ? bot.carry : null;
  const off = cargo?.offs?.[0] || { x: 0, y: 0 };
  const dx = (cargo?.x ?? bot.x) + off.x - bot.x, dy = (cargo?.y ?? bot.y) + off.y - bot.y;
  const c = Math.cos(bot.a), s = Math.sin(bot.a);
  const center = { x: c * dx + s * dy, y: -s * dx + c * dy };
  const yaw = cargo ? angDiff(bot.a, cargo.rots?.[0] ?? cargo.a ?? 0) : 0;
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const grip = cargo ? 1 : pose.grip || 0, load = pose.load || 0;
  const wrist = pose.wrist || 0;
  // Refill: the +side hand is swapped for a pump handle held still over the
  // top of the barrel, the other hand supports its side.
  const pump = cargo ? 0 : Math.max(0, Math.min(1,
    pose.pump ?? (job?.kind === 'refill' && job.phase === 'refill' ? 1 : 0)));
  const barrelX = pose.x - 0.05, barrelTop = 2 * LEVEL_H;
  for (const side of [-1, 1]) {
    const start = -0.38, extension = Math.max(0, Math.min(1, (pose.x - ARM_REST_X) / (SORTER_FAN_RADIUS - ARM_REST_X)));
    const wave = Math.min(0.035, Math.abs(pose.vy || 0) * 0.025) * (1 - pump);
    const spread = 0.25 + extension * (0.37 - 0.12 * grip);
    const plainTip = cargo ? { x: center.x - 0.07 * cy - side * halfY(cargo.pen?.[0]) * sy,
      y: center.y - 0.07 * sy + side * halfY(cargo.pen?.[0]) * cy, z: Math.max(0.14, bot.carryZ || 0) }
      : { x: pose.x - 0.12 * extension, y: side * spread + pose.y, z: pose.z };
    // Pump arm holds still over the barrel top; support hand presses its side.
    const pumpTip = side > 0
      ? { x: barrelX - 0.035, y: 0.14 + pose.y, z: barrelTop + 0.18 }
      : { x: barrelX, y: -0.42 + pose.y, z: 0.78 };
    const tip = pump > 0 ? { x: plainTip.x + (pumpTip.x - plainTip.x) * pump,
      y: plainTip.y + (pumpTip.y - plainTip.y) * pump,
      z: plainTip.z + (pumpTip.z - plainTip.z) * pump } : plainTip;
    const point = (t) => [start + (tip.x - start) * t,
      side * 0.25 + (tip.y - side * 0.25) * t + side * 0.06 * extension * Math.sin(Math.PI * t)
        + wave * Math.sin((g.clock || 0) * 8 - t * 5) * Math.sin(Math.PI * t),
      0.23 + (tip.z - 0.23) * t + (0.38 + 0.27 * extension - load * 0.16) * Math.sin(Math.PI * t)];
    for (let i = 0; i < 10; i++) {
      const from = point(i / 10), to = point((i + 1) / 10);
      links.push([from, to, i % 2 ? 0.039 : 0.047, i % 2 ? '#768286' : '#bbc5c6']);
      links.push([[from[0], from[1] - 0.065, from[2]], [from[0], from[1] + 0.065, from[2]], 0.057, '#39464b']);
      links.push([[from[0], from[1] + side * 0.065, from[2]], [from[0], from[1] + side * 0.072, from[2]], 0.027, '#65d9ee', true]);
      links.push([[from[0], from[1] - side * 0.03, from[2] - 0.055],
        [to[0], to[1] - side * 0.03, to[2] - 0.055], 0.019, '#202a30']);
    }
    links.push([point(0), point(0.18), 0.055, '#414d53']);
    links.push([point(0.18), point(0.32), 0.025, '#d6dfe0']);
    const end = point(1);
    const hand = (x, y, z) => {
      const u = x * Math.cos(wrist) - z * Math.sin(wrist);
      return [end[0] + u * cy - y * sy, end[1] + u * sy + y * cy,
        end[2] + x * Math.sin(wrist) + z * Math.cos(wrist)];
    };
    if (side > 0 && pump > 0.05) {
      // No hand on the pump arm: a coupling, a stem sliding into the pump
      // body on the barrel top, and a T handle across the top.
      const stem = 0.2 * pump, bar = 0.17 * pump;
      links.push([hand(-0.05, 0, 0), hand(0.03, 0, 0), 0.06, '#414d53']);
      links.push([[end[0], end[1], end[2] + 0.02], [end[0], end[1], end[2] - stem], 0.032, '#2f7fd0']);
      links.push([[end[0], end[1] - bar, end[2] + 0.03], [end[0], end[1] + bar, end[2] + 0.03], 0.04, '#2f7fd0']);
      links.push([[barrelX, 0.14 + pose.y, barrelTop - 0.02], [barrelX, 0.14 + pose.y, barrelTop + 0.14], 0.055, '#39464b']);
    } else {
    links.push([hand(-0.04, 0, 0), hand(0.06, 0, 0), 0.075, '#e47a1d']);
    links.push([hand(0, -0.11, 0), hand(0, 0.11, 0), 0.043, '#39464b']);
    const handGrip = side < 0 ? Math.max(grip, pump * 0.7) : grip;
    for (const finger of [-1, 1]) {
      const opening = 0.14 - handGrip * 0.07;
      links.push([hand(0, finger * 0.09, 0), hand(0.13, finger * opening, -0.015), 0.035, '#bbc5c6']);
      links.push([hand(0.13, finger * opening, -0.015),
        hand(0.22, finger * opening - side * 0.055, -0.055), 0.03, '#bbc5c6']);
      links.push([hand(0.16, finger * opening - side * 0.035, -0.045),
        hand(0.23, finger * opening - side * 0.055, -0.055), 0.046, '#263438']);
    }
    }
    const phase = ((side < 0 ? bot.trackLeft : bot.trackRight) || 0) % 0.16;
    for (let x = -0.30; x <= 0.30; x += 0.16) {
      const u = x + phase;
      if (u >= -0.34 && u <= 0.34) parts.push([u, side * 0.24, 0.015, 0.082, 0.20, 0.21, '#555b5b']);
    }
  }
  return { parts, links, lenses };
}

export function addSorterBotMeshes(om, tm, g, addStack) {
  for (const p of g.sorterPads || []) {
    om.cuboid(p.x, p.y, 0, 0.72, 0.72, 0.004, 0.014, '#a95b17');
    om.cuboid(p.x, p.y, 0, 0.58, 0.58, 0.014, 0.019, '#282d30');
    om.cuboid(p.x, p.y, 0, 0.42, 0.04, 0.019, 0.022, '#ffb52e');
    om.cuboid(p.x, p.y, 0, 0.04, 0.42, 0.019, 0.022, '#ffb52e');
    const age = g.clock - (p.call?.time ?? -Infinity);
    const green = age >= 0 && age < 1.2;
    if (green || p.blocked) {
      const strength = green ? 1 - age / 1.2 : 0.45 + 0.3 * Math.sin(g.clock * 3);
      const color = green ? [0.1, 1, 0.25] : [1, 0.06, 0.04];
      tm.disc(p.x, p.y, 0.024, 1.4, [...color, strength * 0.12], 32);
      tm.disc(p.x, p.y, 0.025, 1.1, [...color, strength * 0.28], 32);
    }
  }
  const bot = g.sorterBot;
  addBotShape(om, bot, g.hatch, sorterBotShape(bot, g), tm);
  if (bot?.burst && g.clock - bot.burst.t < RESPAWN_SECS) {
    const disabled = { ...bot, x: bot.burst.x, y: bot.burst.y, show: 1, floorTile: null, state: 'disabled', arm: 0, armPose: null };
    addBotShape(om, disabled, g.hatch, sorterBotShape(disabled, g), tm);
  }
  if (bot?.carry) {
    const s = bot.carry;
    addStack(om, tm, s.x, s.y, s.rots || [], s.layers, (bot.carryZ || 0) / LEVEL_H, s.offs, 0, 0, s.pen);
  }
}
