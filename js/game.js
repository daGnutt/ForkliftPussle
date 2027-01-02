import { boxDecalKind } from './decals.js';
import { rectPoly, sat, overlapArea, intersection, intersectionCenter, BOX_HALF_X, halfY, palletRunnerDims, zoneExt, FORK_CLEARANCE, TINE_H, LEVEL_H, BOX_H, PAL } from './geom.js';
import { makeBody, stepBodies, bodyAsleep, bodyUp, bodyVertices, impactDamage, contactClass, quatAxisAngle, quatMul, quatYaw } from './falling.js';
export { zoneExt } from './geom.js';
import { FL, MAX_H, MAX_LAYERS, MAX_PLAYERS, makeForklift, drive, toWorld, toLocal, wheelPoints, maxSteerFor, topSpeed } from './forklift.js';
import { addDent, dentIndex, toLocalDir } from './dents.js';
import { BARREL_COLOR, OIL_DRAIN_SIZE, generateLevel } from './level.js';
import { makeStation, stepRepair, repairable, recordDropAngle, REPAIR_MAST_H } from './repair.js';
import { clearReportedWonky } from './inspection-findings.js';
import { BOT_R, botDrawPos, botHeight, bots, botKey, ensureBotSerials, circlesOf, makeHatch, makeBot, makeInspector, makeConeBot, makeTapeBot, makeFixBot, makeSorterBot, makeSorterPads, scaleCleaners, stepBot, stepInspector, stepConeBot, stepTapeBot, stepTapeFireworks, tapeFireworksArmed, stepFixBot, stepSorterBot, hornGreeting, stepConeCollisions, stepTapeCollisions, stackSig, makePhoto, currentInspection, currentAreaPhoto } from './bot.js';
import { newShiftStats, newHitchStats, ensureShift, shiftBump, shiftTruckBump, shiftKindBump, botKindForKey, noteShiftContact, noteWrongWay } from './shiftreport.js';
import { closingSpeed, cogMargin, contactCorrection, solveContacts, supportHull, tinesInPallet, supported } from './hard-physics.js';
import { capturePhotoScene } from './photo-scene.js';
import { explodeBot, stepBotExplosions, stepBotImpacts } from './bot/recovery.js';
import { beginRouteTick, endRouteTick } from './bot/nav.js';
import { stepCompanions, markPlayerPens, playerOf, forgetTruck } from './bot/companion.js';
import { updateMotionSpeed, recordTruckMotion, areaMarkKey, zonesInArea } from './bot/common.js';
import { stepDoorFireworks } from './doorbeacons.js';

const FORKLIFT_MASS = 6;
const MIN_SUPPORT = 0.5; // fraction of a box that must rest on the box below, else it falls off the stack
// Every box is worth BOX_POINTS: up to CRASH_POINTS lost to crashes and up to
// SQUARE_POINTS lost for being placed crooked. Points are only ever deducted.
const BOX_POINTS = 100;
const CRASH_POINTS = 50;
const HARD_PALLET_DAMAGE_FACTOR = 0.75;
const HARD_PALLET_CRASH_MIN_SPEED = 1.5;
const SQUARE_POINTS = 50;
// An oil barrel is one scoring unit (its two layers are one barrel): 100 points
// full and straight, 50 empty and straight, up to 50 more lost to placement.
// The level is what is left of the 50 drops a barrel can leak (stepOil).
export const OIL_DROPS = 50;
const OIL_POINTS = 50;
export const barrelOilLevel = (base) => Math.max(0, Math.min(1,
  1 - ((base?.oilDropped || 0) + (base?.oilFraction || 0)) / OIL_DROPS));
const isBarrelBase = (pens, i) => pens?.[i]?.barrelPart === 'base' && pens?.[i + 1]?.barrelPart === 'top';
// The level that counts for the score: locked with scoreTime once solved (the
// barrel keeps leaking physically; a poke that moves scoreTime re-locks it).
const scoringOilLevel = (g, base) => {
  const locked = !g.endless && base?.barrelId ? g.root?.scoreOil?.[base.barrelId] : undefined;
  return locked === undefined ? barrelOilLevel(base) : locked;
};
function snapshotScoreOil(root) {
  const out = {};
  const add = (pens) => { for (let i = 0; i + 1 < (pens?.length || 0); i++) if (isBarrelBase(pens, i) && pens[i].barrelId) out[pens[i].barrelId] = barrelOilLevel(pens[i]); };
  for (const st of root.stacks) { ensure(st); add(st.pen); }
  for (const t of root.trucks) add(t.carriedPen);
  root.scoreOil = out;
}
const SQUARE_ALLOWANCE = (5 * Math.PI) / 180;
const SHIFT_MAX = 0.35;
const CRASH_MIN_SPEED = 0.8;
const CRASH_COOLDOWN = 0.4;
const BONK_MIN_SPEED = 1.2;
const BONK_LOSS = 0.4; // fraction of forward motion lost in one step that counts as a bonk
const BONK_COOLDOWN = 0.2;
const SCRAPE_MIN_SPEED = 0.3; // speed while touching a wall that scrapes
const FORK_BLOCK_POINTS = 10;
export const TAP_S = 0.2; // hard mode: a fork key released within this many seconds is a tap (next level); held longer it moves the forks fluidly
export const FORK_RATE = 1; // levels per second while a fork key is held (hard mode)
const FORK_DOWN_SNAP = 0.21;
const CEILING_LEVELS = MAX_H + 1; // the carried stack's top (H + boxes) may not go above this many box heights
const CEILING_POINTS = 10; // crash points per box on the forks each time they hit the ceiling
const PALLET_INERTIA = 0.17; // radius of gyration squared of a unit box
const ALIGN_MIN_SPEED = 0.05;
const ALIGN_RATE = 1.2; // rad/s a nudged stack turns square to the forklift

// `deco` is the box's decal kind and `dentSeed` seeds its crumple pattern; both live in the pen
// entry so they travel with the box instead of being redrawn from its stack position.
// `open` marks an open-top box: nothing can be stacked on it, so it only ever sits on top of a stack.
// `wide` marks a wide box (1×2 tiles, long side across the forks): only forks that have both tines under it can lift it, and it only
// stacks on (and under) other wide boxes.
const newPen = (col = 0, seed = 0, open = false, wide = false) => ({ crash: 0, sq: 0, deco: open ? 4 : boxDecalKind(col, seed), dentSeed: seed * 17 + col * 7, ...(open && { open: true }), ...(wide && { wide: true }) });
export const topOpen = (pens) => !!pens?.[pens.length - 1]?.open;
const blocksStacking = (pens) => topOpen(pens) || pens?.[pens.length - 1]?.barrelPart === 'top' || isToppled(pens?.[pens.length - 1]) || isToppled(pens?.[0]);
// A box that toppled lies on its side (`pen.tip` 1) or upside down (2): it cannot be stacked on, lifted or count for a drop point.
// There is no way to right it yet (a future bot will), so it is a deliberate soft-lock.
export const isToppled = (pen) => !!pen?.tip || !!pen?.loose;
const TIP_ANGLE = [0, Math.PI / 2, Math.PI];
// Deterministic per landing spot and fall height: taller falls tumble more often and further.
function tipOnLanding(x, y, startZ) {
  const r = Math.abs(Math.sin(x * 12.9898 + y * 78.233 + startZ * 37.719) * 43758.5453) % 1;
  if (r > Math.min(0.9, 0.35 + 0.2 * startZ)) return 0;
  return r < 0.55 * Math.min(0.9, 0.35 + 0.2 * startZ) ? 1 : 2;
}
const wideBox = (pens) => !!pens?.[0]?.wide;
const boxPoly = (x, y, a, pen) => rectPoly(x, y, BOX_HALF_X, halfY(pen), a);
const boxArea = (pen) => 4 * BOX_HALF_X * halfY(pen);
const reach = (s) => Math.hypot(BOX_HALF_X, halfY(s.pen?.[0]));
const boxMass = (s) => (wideBox(s.pen) ? 2 : 1);
const WIDE_ALIGN = 0.45; // max |sin| of the angle between truck heading and a wide box's local x axis for the tines to get under it
const boxPoints = (pen) => (pen?.wide ? 2 * BOX_POINTS : BOX_POINTS);

// Trucks. Every player drives one entry of `g.trucks`; the fields below belong to a truck. `g` itself is the view of
// the local truck (`g.self`): g.fl, g.H, g.carried... forward to `g.trucks[g.self]`, so single-player code and
// tests just use `g`. `truckView(g, i)` gives the same view for another truck (a Proxy), which every per-truck
// function (update steps, forkUp/forkDown, resolve) accepts in place of `g`.
const TRUCK_KEYS = ['fl', 'carried', 'carriedRel', 'carriedRots', 'carriedPen', 'carriedOffs', 'carriedRest', 'bonks', 'bonkPower', 'bonkAt', 'scrape', 'leanSkid', 'wallPush', 'contact', 'slip', 'H', 'hy', 'hf', 'dropH', 'ef', 'fk', 'hitAt', 'horn', 'lifting', 'liftedBy', 'liftRel', 'perchZ', 'rideLv', 'rideOff'];
const TRUCK_SET = new Set(TRUCK_KEYS);

export function makeTruck(start, id = 0, name = '') {
  return {
    id, color: id, name, gone: false, input: {},
    fl: makeForklift(start.x, start.y, start.a),
    carried: null, carriedRel: 0, carriedRots: [], carriedPen: [], carriedOffs: [], carriedRest: 0,
    bonks: 0, bonkPower: 0, bonkAt: -1, scrape: 0, leanSkid: 0, wallPush: null,
    contact: null, // last wall hit: { x, y, nx, ny } = point on the truck and the direction the wall pushed it (for sparks)
    slip: 0, // 0..1, how much the tyres are spinning (driving into something that does not give, or being shoved); drives tyre smoke
    H: 0, hy: 0, hf: 0, dropH: null, ef: 0, // hard-mode hy is physical tine height; H is the logical load/pallet level
    fk: { dir: 0, t: 0, fluid: false, hit: false, last: 0, n: 0, ev: null }, // hard mode fork key state: held direction, time held, last direction moved, last event
    horn: false, // the horn key is held
    lifting: -1, // id of the truck riding on this truck's tines (-1 none)
    liftedBy: -1, // id of the truck whose tines carry this one (it cannot move by itself meanwhile)
    perchZ: 0, // > 0: the truck sits on top of stacks this many box levels up and cannot move until lifted off
    rideLv: 0, // > 0: it sits on top of the stack of this many boxes its carrier carries (instead of on the tines)
    rideOff: null, // pose of a truck riding on a carried stack, in the carrier's frame { x, y, a }
    liftRel: 0, // heading of a lifted truck relative to its carrier (+-PI/2: it rides sideways on the tines)
  };
}

export function bindTrucks(g) {
  Object.defineProperty(g, 'root', { value: g });
  Object.defineProperty(g, 'truck', { get() { return this.trucks[this.self]; } });
  for (const k of TRUCK_KEYS) {
    Object.defineProperty(g, k, { get() { return this.trucks[this.self][k]; }, set(v) { this.trucks[this.self][k] = v; }, configurable: true });
  }
}

const views = new WeakMap();
// The game seen from truck i: `g` itself for the local truck, otherwise a Proxy that redirects the truck fields.
export function truckView(g, i) {
  const root = g.root;
  if (i === root.self) return root;
  const t = root.trucks[i];
  let v = views.get(t);
  if (!v) {
    v = new Proxy(root, {
      get: (_, k) => (k === 'truck' ? t : TRUCK_SET.has(k) ? t[k] : root[k]),
      set: (_, k, val) => { if (TRUCK_SET.has(k)) t[k] = val; else root[k] = val; return true; },
    });
    views.set(t, v);
  }
  return v;
}

// The live truck objects.
export const liveTrucks = (g) => g.root.trucks.filter((t) => !t.gone);
// Views of the live trucks other than the one `g` is the view of.
export function truckPopChanges(g, previous) {
  const root = g.root, changes = [];
  root.trucks.forEach((t, i) => {
    if (i === root.self) return;
    const prev = previous.get(i);
    if (prev && prev.gone !== !!t.gone) {
      const at = t.gone ? prev : t.fl;
      changes.push({ i, kind: t.gone ? 'out' : 'in', x: at.x, y: at.y });
    }
    previous.set(i, { gone: !!t.gone, x: t.fl.x, y: t.fl.y });
  });
  for (let i = root.trucks.length; i < MAX_PLAYERS; i++) {
    if (!previous.has(i)) previous.set(i, { gone: true });
  }
  return changes;
}
// View-only pop timing (set by main.js `watchPops`): arrivals scale in and departures linger for the smoke to build
// before scaling out. Renderers use this; it does not affect the simulation.
export const POP_DELAY = 0.8;
const POP_OUT_HOLD = POP_DELAY * 0.5;
const POP_MIN_SCALE = 0.03;
export function truckPopScale(g, i) {
  const root = g.root, pop = root.popVis?.[i];
  if (!pop) return 1;
  const elapsed = Math.max(0, root.clock - pop.t);
  if (elapsed >= POP_DELAY) return 1;
  const progress = pop.kind === 'out'
    ? Math.max(0, Math.min(1, (elapsed - POP_OUT_HOLD) / (POP_DELAY - POP_OUT_HOLD)))
    : Math.max(0, Math.min(1, elapsed / POP_DELAY));
  const eased = progress * progress * (3 - 2 * progress);
  return pop.kind === 'out' ? 1 - (1 - POP_MIN_SCALE) * eased : POP_MIN_SCALE + (1 - POP_MIN_SCALE) * eased;
}
export const otherTrucksShown = (g) => g.root.trucks.map((t, i) => {
  if (t === g.truck) return null;
  const pv = g.root.popVis?.[i], busy = pv && g.root.clock - pv.t < POP_DELAY;
  return (busy ? pv.kind === 'out' || pv.kind === 'in' : !t.gone) ? truckView(g.root, i) : null;
}).filter(Boolean);
export const otherTrucks = (g) => g.root.trucks.map((t, i) => (t.gone || t === g.truck ? null : truckView(g.root, i))).filter(Boolean);

const bodyPoly = (t) => {
  const c = toWorld(t.fl, (FL.back + FL.front) / 2, 0);
  return rectPoly(c.x, c.y, (FL.front - FL.back) / 2, FL.halfW, t.fl.a);
};
// A truck riding on another's tines sits sideways across them: body centre at the carry point.
const LIFT_GRIP = 0.7; // how far (along its body) the carry point may be off the middle of a truck for the tines to get under its side
const LIFT_SIDEWAYS = 0.5; // max |cos| of the angle between a truck's heading and the lifter's for the lifter to be at its side
const BODY_MID = (FL.back + FL.front) / 2;
function liftedPose(carrier, liftRel) {
  const a = carrier.fl.a + liftRel, p = toWorld(carrier.fl, FL.carryX, 0);
  return { x: p.x - BODY_MID * Math.cos(a), y: p.y - BODY_MID * Math.sin(a), a };
}
// Where a lifted truck is: on the tines, or (rideLv > 0) fixed relative to the carrier on top of its carried stack.
function riderPose(carrier, v) {
  if (!(v.rideLv > 0 && v.rideOff)) return liftedPose(carrier, v.liftRel);
  const p = toWorld(carrier.fl, v.rideOff.x, v.rideOff.y);
  return { x: p.x, y: p.y, a: carrier.fl.a + v.rideOff.a };
}
// Height (box levels, incl. the tine thickness) a lifted or perched truck's wheels are at, or null when the truck is on the floor.
const LIFT_OFF = TINE_H / LEVEL_H;
export const liftedHf = (g) => {
  if (g.truck.liftedBy >= 0) {
    const carrier = g.root.trucks[g.truck.liftedBy];
    const height = carrier?.hf ?? 0;
    const base = g.truck.rideLv > 0 && carrier?.carried ? Math.max(height - FORK_CLEARANCE, carrier.carriedRest || 0) : height;
    return base + g.truck.rideLv + LIFT_OFF;
  }
  return g.truck.perchZ > 0 ? g.truck.perchZ + LIFT_OFF : null;
};
// A truck that cannot drive or work its forks: on another's tines or perched on stacks.
const stuck = (g) => g.liftedBy >= 0 || g.perchZ > 0;
// Box levels of the highest stack top under a truck body at pose p.
function supportLevels(root, p) {
  const body = rectPoly(toWorld(p, BODY_MID, 0).x, toWorld(p, BODY_MID, 0).y, (FL.front - FL.back) / 2, FL.halfW, p.a);
  let n = 0;
  for (const s of root.stacks) if (sat(body, stackPoly(s))) n = Math.max(n, s.layers.length);
  return n;
}
function syncLifted(root, carrier) {
  const v = root.trucks[carrier.lifting];
  if (!v) return;
  if (v.rideLv > 0 && !carrier.carried) return releaseLifted(root, carrier); // the stack it sat on is gone from the forks
  Object.assign(v.fl, riderPose(carrier, v), { speed: 0, steer: 0 });
}
function releaseLifted(root, carrier) {
  const v = root.trucks[carrier.lifting];
  if (v) {
    v.liftedBy = -1; v.liftRel = 0;
    if (v.rideLv > 0) { v.perchZ = supportLevels(root, v.fl); v.rideLv = 0; v.rideOff = null; } // set down with the stack: perched on it
  }
  carrier.lifting = -1;
}
const carriedCenter = (t, i = 0) => {
  const o = t.carriedOffs?.[i];
  return toWorld(t.fl, FL.carryX + (o?.x || 0), o?.y || 0);
};
const carriedPoly = (t, i = 0) => {
  if (!t.carried) return null;
  const c = carriedCenter(t, i);
  return boxPoly(c.x, c.y, t.fl.a + (t.carriedRots?.[i] ?? t.carriedRel), t.carriedPen?.[i]);
};
export const solidPolys = (t) => [bodyPoly(t), carriedPoly(t)].filter(Boolean);
const trucksOverlap = (a, b) => {
  if (Math.hypot(a.fl.x - b.fl.x, a.fl.y - b.fl.y) > 6) return false;
  const parts = (t) => [
    { poly: bodyPoly(t), layer: null },
    ...(t.carried ? [{ poly: carriedPoly(t), layer: 0 }] : []),
  ];
  return parts(a).some((p) => parts(b).some((q) =>
    truckHeightsOverlap(a, p.layer, b, q.layer) && sat(p.poly, q.poly)));
};

// Two trucks that are inside each other when one spawns are ghosts to each other (drawn translucent, no collision) until they separate.
export const ghostBetween = (g, i, j) => g.root.ghostPairs.some(([a, b]) => (a === i && b === j) || (a === j && b === i));
export const isGhost = (g, i) => g.root.ghostPairs.some((p) => p.includes(i));

// Stacks under a truck that spawns carry `ghost` = [truck ids]: those trucks pass through them (drawn translucent) until clear.
const stackUnder = (t, s) => sat(bodyPoly(t), boxPoly(s.x, s.y, s.a || 0, s.pen?.[0]));
function markSpawnStacks(g, i) {
  const t = g.trucks[i];
  for (const s of g.stacks) {
    if (s.ghost) s.ghost = s.ghost.filter((j) => j !== i);
    if (stackUnder(t, s)) (s.ghost ||= []).push(i);
    if (s.ghost && !s.ghost.length) delete s.ghost;
  }
}

function updateGhosts(g) {
  for (const s of g.stacks) {
    if (!s.ghost) continue;
    s.ghost = s.ghost.filter((j) => g.trucks[j] && !g.trucks[j].gone && stackUnder(g.trucks[j], s));
    if (!s.ghost.length) delete s.ghost;
  }
  g.ghostPairs = g.ghostPairs.filter(([a, b]) => {
    const ta = g.trucks[a], tb = g.trucks[b];
    return ta && tb && !ta.gone && !tb.gone && trucksOverlap(ta, tb);
  });
}

// Adds a player's truck in the parking spot (first free slot); returns its index, or -1 when the game is full.
// A given `slot` is used when it is free (a rebuilt level keeps every player's colour).
export function addTruck(g, name = '', slot = -1) {
  let i = slot;
  if (i < 0) {
    i = g.trucks.findIndex((t) => t.gone);
    if (i < 0) { if (g.trucks.length >= MAX_PLAYERS) return -1; i = g.trucks.length; }
  } else if (i >= MAX_PLAYERS || (g.trucks[i] && !g.trucks[i].gone)) return -1;
  forgetTruck(g, i);
  while (g.trucks.length < i) g.trucks.push({ ...makeTruck(g.start, g.trucks.length), gone: true });
  const t = makeTruck(g.start, i, name);
  g.trucks[i] = t;
  g.ghostPairs = g.ghostPairs.filter((p) => !p.includes(i));
  g.trucks.forEach((o, j) => { if (j !== i && !o.gone && trucksOverlap(t, o)) g.ghostPairs.push([j, i]); });
  markSpawnStacks(g, i);
  return i;
}

// A leaving player's truck disappears; boxes on its forks are put down in front of it so the level stays solvable.
export function removeTruck(g, i) {
  const t = g.trucks[i];
  if (!t || t.gone) return;
  if (t.carried) {
    const v = truckView(g, i);
    const n = t.carried.length;
    while (t.carriedPen.length < n) t.carriedPen.push(newPen(t.carried[t.carriedPen.length], t.carriedPen.length));
    while (t.carriedRots.length < n) t.carriedRots.push(t.carriedRel);
    while (t.carriedOffs.length < n) t.carriedOffs.push({ x: 0, y: 0 });
    const p = carriedCenter(t), world = carriedWorldOffs(t), base = world[0];
    g.stacks.push({
      x: p.x, y: p.y, layers: t.carried, rots: t.carriedRots.map((r) => r + t.fl.a), pen: t.carriedPen,
      offs: world.map((o) => ({ x: o.x - base.x, y: o.y - base.y })), a: t.fl.a + t.carriedRel,
    });
    Object.assign(v, { carried: null, carriedRots: [], carriedPen: [], carriedOffs: [], carriedRest: 0 });
  }
  if (t.lifting >= 0) releaseLifted(g, t);
  if (t.liftedBy >= 0) { const c = g.trucks[t.liftedBy]; if (c) c.lifting = -1; t.liftedBy = -1; }
  t.gone = true;
  forgetTruck(g, i);
  g.ghostPairs = g.ghostPairs.filter((pr) => !pr.includes(i));
  for (const s of g.stacks) if (s.dropFrom != null && (s.dropTruck ?? 0) === i) delete s.dropFrom;
}

// Visual lowering (in box heights) of a just-released stack: it follows the forks of the truck that put it down.
export const dropLift = (g, st) => (st.dropFrom != null ? Math.max(0, (g.root.trucks[st.dropTruck ?? 0]?.hf ?? 0) - FORK_CLEARANCE - st.dropFrom - stackZ(st)) : 0);

// Proximity alert (any gear but R, occupied forks only, even when coasting or standing still): the area the carried stack sweeps in the next ALERT_AHEAD seconds along the current steering arc,
// plus a close probe reaching at least ALERT_MIN_REACH tiles beyond the fork tips. Returns the probe polygons (also drawn in debug mode).
const ALERT_AHEAD = 1, ALERT_STEP = 0.2, ALERT_MIN_REACH = 1, ALERT_MAX_TURN = Math.PI / 4; // the sweep stops once the heading has turned 45° either way (90° in total)
// The probe polygons for a load of half width `hy` carried at offset `o`, turned `rel` against the truck.
function sensorProbes(g, hy, o, rel) {
  const f = g.fl;
  const x0 = FL.carryX - BOX_HALF_X + o.x, x1 = FL.tineX1 + ALERT_MIN_REACH + o.x;
  const m = toWorld(f, (x0 + x1) / 2, o.y), probes = [rectPoly(m.x, m.y, (x1 - x0) / 2, hy, f.a)];
  const v = Math.max(0, f.speed);
  let { x, y, a } = f;
  for (let t = 0; t < ALERT_AHEAD; t += ALERT_STEP) {
    x += Math.cos(a) * v * ALERT_STEP; y += Math.sin(a) * v * ALERT_STEP;
    a += (v * Math.tan(f.steer) / FL.L) * ALERT_STEP;
    if (Math.abs(a - f.a) > ALERT_MAX_TURN) break;
    const c = toWorld({ x, y, a }, FL.carryX + o.x, o.y);
    probes.push(rectPoly(c.x, c.y, 0.5, hy, a + rel));
  }
  return probes;
}

export function crashProbes(g) {
  if (!g.carried || g.status === 'over' || g.fl.gear === 'R') return [];
  return sensorProbes(g, halfY(g.carriedPen?.[0]), g.carriedOffs?.[0] || { x: 0, y: 0 }, g.carriedRel);
}

// Roof height display: layers of the tallest stack in the sensor zone, 0 when the zone is empty. Same probe
// geometry as the proximity alert, but the display also lives with empty forks (probe width then a standard
// box, halfY 0.5) and reports stacks below the carried level / fork height too. The carried stack itself is
// not in g.stacks, so it never counts; a barrel counts as its two layers.
export function sensorStack(g) {
  const f = g.fl;
  if (g.status === 'over' || f.gear === 'R') return null;
  const probes = g.carried
    ? sensorProbes(g, halfY(g.carriedPen?.[0]), g.carriedOffs?.[0] || { x: 0, y: 0 }, g.carriedRel)
    : sensorProbes(g, halfY(null), { x: 0, y: 0 }, 0);
  const reach = 4.2 + Math.max(0, f.speed); // bounds every probe (incl. carried offset) plus a stack's half diagonal
  let best = null;
  for (const s of g.stacks) {
    if (s.body || (best && s.layers.length <= best.layers.length)) continue;
    const dx = s.x - f.x, dy = s.y - f.y;
    if (dx * dx + dy * dy > reach * reach) continue;
    if (probes.some((p) => sat(p, stackPoly(s)))) best = s;
  }
  return best;
}

export const roofDisplayHeight = (g) => sensorStack(g)?.layers.length || 0;

// The stacks the alert's probes currently hit (at an overlapping height).
export function alertTriggers(g) {
  const probes = crashProbes(g);
  if (!probes.length) return hoverStack(g) ? [hoverStack(g)] : [];
  const hit = g.stacks.filter((s) => !s.body && s.layers.length > carriedLevel(g) && probes.some((p) => sat(p, stackPoly(s))));
  const low = hoverStack(g);
  return low && !hit.includes(low) ? [...hit, low] : hit;
}

// Hard mode: standing still after lowering, less than one level above a stack, the alert says a tap on fork down sets the load on it.
function hoverStack(g) {
  if (!g.hard || !g.carried || g.fk.last >= 0 || Math.abs(g.fl.speed) > 0.05) return null;
  const S = stackInZone(g);
  const height = forkHeight(g);
  return S && S.layers.length > 0 && height > S.layers.length && height - S.layers.length < 1 - 1e-6 ? S : null;
}

export const crashAlert = (g) => alertTriggers(g).length > 0;

// True during the lit half of the alert's blink (the headlights flash red).
export const crashBlink = (g) => crashAlert(g) && Math.floor((g.clock || 0) * 6) % 2 === 0;

// Drawing-only height on copies made by fallView; floor stacks have no logical elevation.
export const stackZ = (s) => s.body ? Math.max(0, (s.body.z - s.body.hz) / LEVEL_H) : s.pose ? s.pose.z / LEVEL_H : s.fallZ || 0;
// Exact resting pose is upright enough to treat as a normal stack.
export const poseUpright = (s) => !s.pose || (s.pose.z < 0.12 && bodyUp({ q: s.pose.q }).z > 0.92);

function ensure(S) {
  if (!S.rots) S.rots = S.layers.map(() => S.a || 0);
  if (!S.pen) S.pen = S.layers.map((c, i) => newPen(c, i));
  if (!S.offs) S.offs = [];
  while (S.offs.length < S.layers.length) S.offs.push({ x: 0, y: 0 });
}

const touchStack = (s) => { s.touched = true; };
const markTapeNear = (g, p, truck) => {
  for (const tape of g.tapes || []) {
    if (p.x >= tape.x - 0.5 && p.x <= tape.x + tape.w + 0.5
      && p.y >= tape.y - 0.5 && p.y <= tape.y + tape.h + 0.5) tape.sourceTruck = truck;
  }
};
const touchBarrel = (pens, index) => {
  const i = pens?.[index]?.barrelPart === 'top' ? index - 1 : index;
  if (pens?.[i]?.barrelPart === 'base') pens[i].playerTouched = true;
};

// World-frame offsets of the carried boxes relative to the fork carry point.
export function carriedWorldOffs(g) {
  const c = Math.cos(g.fl.a), sn = Math.sin(g.fl.a);
  return (g.carriedOffs || []).map((o) => ({ x: o.x * c - o.y * sn, y: o.x * sn + o.y * c }));
}

export const forkHeight = (g) => g.hy - (g.hard && g.carried ? FORK_CLEARANCE : 0);
const carriedBase = (g) => {
  const height = forkHeight(g);
  const hy = Math.floor(height + 1e-6) === g.H ? height : g.H;
  return g.hard ? hy : g.H;
};
const TRUCK_BODY_HEIGHT = 2.5; // box levels; clears the overhead guard
const truckHeightRange = (g, layer) => {
  if (layer == null) return [0, TRUCK_BODY_HEIGHT];
  const low = carriedBase(g) + layer;
  return [low, low + (g.hard ? 1 : Math.max(1, g.carried?.length || 0))];
};
const truckHeightsOverlap = (a, aLayer, b, bLayer) => {
  const [aLow, aHigh] = truckHeightRange(a, aLayer), [bLow, bHigh] = truckHeightRange(b, bLayer);
  return aLow < bHigh - 1e-6 && bLow < aHigh - 1e-6;
};
const truckClearanceHeight = (g) => {
  let height = 0;
  for (const o of otherTrucks(g)) {
    if (o.truck.liftedBy === g.truck.id) continue;
    const body = bodyPoly(o.truck);
    for (let i = 0; i < g.carried.length; i++) {
      if (sat(carriedPoly(g, i), body)) height = Math.max(height, TRUCK_BODY_HEIGHT - i);
    }
  }
  return Math.max(0, height);
};
const carriedLevel = (g) => Math.floor(carriedBase(g) + 1e-6);
export const carriedDrawH = (g) => g.carried ? Math.max(g.hf - FORK_CLEARANCE, g.carriedRest || 0) + (liftedHf(g) ?? 0) : null;

// World position of box i of a stack: the stack position plus that box's own offset (boxes may sit crooked on each other).
function boxPos(S, i) {
  ensure(S);
  return { x: S.x + S.offs[i].x, y: S.y + S.offs[i].y };
}

// Moves boxes i and above together; box 0 is the stack position itself, so moving it moves the whole stack.
function shiftBoxes(S, i, dx, dy) {
  if (S.pen?.[i]?.barrelPart === 'top') i--;
  if (i === 0) { S.x += dx; S.y += dy; return; }
  for (let j = i; j < S.layers.length; j++) { S.offs[j].x += dx; S.offs[j].y += dy; }
}

// Where fallen boxes land: 1.45 from the stack along (dx, dy), but never in or beyond a wall (e.g. the sides of a delivery trailer, which
// would leave them unreachable outside the map): walks outwards and stops at the first wall, then tries other directions if too close.
function fallSpot(g, S, dx, dy, a, pen) {
  const free = (x, y) => { const p = boxPoly(x, y, a, pen); return !g.walls.some((w) => sat(p, w.poly)); };
  const reach = (ux, uy) => { let d = 0; while (d < 1.45 - 1e-9 && free(S.x + ux * Math.min(1.45, d + 0.05), S.y + uy * Math.min(1.45, d + 0.05))) d += 0.05; return d; };
  let best = { d: reach(dx, dy), ux: dx, uy: dy };
  for (let k = 1; best.d < 1.0 && k <= 7; k++) {
    const a = Math.atan2(dy, dx) + (k * Math.PI) / 4, ux = Math.cos(a), uy = Math.sin(a), d = reach(ux, uy);
    if (d > best.d + 1e-9) best = { d, ux, uy };
  }
  return { x: S.x + best.ux * best.d, y: S.y + best.uy * best.d };
}

function hardFallSpot(g, S, from, dx, dy, floorOnly = false) {
  const start = boxPos(S, from);
  const boxes = S.layers.slice(from).map((_, j) => {
    const i = from + j, p = boxPos(S, i);
    return { x: p.x - start.x, y: p.y - start.y, a: S.rots[i], pen: S.pen[i] };
  });
  const polysAt = (x, y) => boxes.map((b) => boxPoly(x + b.x, y + b.y, b.a, b.pen));
  const wallFree = (polys) => polys.every((p) => p.every((v) => v.x >= 0 && v.x <= g.w && v.y >= 0 && v.y <= g.h) && g.walls.every((w) => !sat(p, w.poly)));
  const clearPath = (x, y) => {
    const steps = Math.ceil(Math.hypot(x - start.x, y - start.y) / 0.1);
    for (let k = 1; k <= steps; k++) {
      const t = k / steps;
      if (!wallFree(polysAt(start.x + (x - start.x) * t, start.y + (y - start.y) * t))) return false;
    }
    return true;
  };
  const angle = Math.atan2(dy, dx);
  for (const distance of [1, 1.15, 1.3, 1.45]) {
    for (const turn of [0, 1, -1, 2, -2, 3, -3, 4]) {
      const a = angle + turn * Math.PI / 4;
      const x = S.x + Math.cos(a) * distance, y = S.y + Math.sin(a) * distance;
      const polys = polysAt(x, y);
      if (!wallFree(polys)) continue;
      const supports = floorOnly ? [] : g.stacks.filter((s) => {
        if (s === S || s.leaving || s.layers.length > from || s.layers.length + boxes.length > MAX_LAYERS) return false;
        ensure(s);
        if (blocksStacking(s.pen) || wideBox(s.pen) !== !!boxes[0].pen?.wide) return false;
        const p = boxPos(s, s.layers.length - 1);
        const top = boxPoly(p.x, p.y, s.rots[s.layers.length - 1], s.pen[s.layers.length - 1]);
        return supported([top, ...polys], [s.pen[s.layers.length - 1], ...boxes.map((b) => b.pen)], 1);
      });
      for (const under of [...supports, null]) {
        const height = under?.layers.length || 0;
        const obstructed = g.stacks.some((s) => {
          ensure(s);
          for (let j = 0; j < boxes.length; j++) {
            const k = height + j;
            if (k >= s.layers.length || (s === S && k >= from)) continue;
            const p = boxPos(s, k);
            if (sat(polys[j], boxPoly(p.x, p.y, s.rots[k], s.pen[k]))) return true;
          }
          return false;
        });
        if (obstructed || g.root.trucks.some((t, i) => {
          if (t.gone) return false;
          if (polys.some((p) => sat(p, bodyPoly(t)))) return true;
          const base = Math.floor(carriedBase(truckView(g.root, i)) + 1e-6);
          return polys.some((p, j) => {
            const k = height + j - base;
            return t.carried && k >= 0 && k < t.carried.length &&
              !S.pen.includes(t.carriedPen[k]) && sat(p, carriedPoly(t, k));
          });
        })) continue;
        if (clearPath(x, y)) return { x, y, under };
      }
    }
  }
  return null;
}

const FALL_TIME = 0.5; // seconds a toppled box takes to tumble to the floor (drawing only; the stack is at its landing spot at once)

function recordLanding(g, x, y, z, barrel, stack) {
  const events = g.cargoLandings ||= [];
  const event = { n: g.cargoLandingSeq = (g.cargoLandingSeq || 0) + 1, t: g.clock + FALL_TIME, x, y, z, barrel };
  Object.defineProperty(event, 'follow', { value: { stack, dx: x - stack.x, dy: y - stack.y } });
  events.push(event);
  if (events.length > 96) events.shift();
}

// The stack as it should be drawn: while boxes are still tumbling off a stack (`s.fall`), they slide in from where they
// toppled, turn and drop; the logical position, rotations and heights are always the final ones.
export function fallView(g, s0, leanOffset = true) {
  const s = fallBase(g, s0, leanOffset), hop = joltHop((g.root || g).clock, s0.jolt);
  return hop > 0 ? { ...s, fallZ: (s.fallZ || 0) + hop } : s;
}

function fallBase(g, s, leanOffset = true) {
  if (s.body) return { ...s, x: s.body.x, y: s.body.y, fallZ: Math.max(0, (s.body.z - s.body.hz) / LEVEL_H) };
  if (s.pose) return { ...s, fallZ: s.pose.z / LEVEL_H };
  const f = s.fall;
  if (!f) {
    const lean = s.forkLean;
    if (!lean?.angle || !leanOffset) return s; // GL tilts about the pivot instead of offsetting
    return { ...s, offs: s.offs.map((o, i) => i >= lean.from
      ? { x: o.x + lean.dx * Math.tan(lean.angle) * (i - lean.from + 0.5), y: o.y + lean.dy * Math.tan(lean.angle) * (i - lean.from + 0.5) }
      : o) };
  }
  const p = Math.min(1, ((g.root || g).clock - f.t0) / FALL_TIME);
  if (p >= 1) return s;
  const e = 1 - (1 - p) ** 2, k = 1 - e;
  const v = { ...s, pen: s.pen.map((q, i) => (i >= f.from && q.tip ? { ...q, tipShow: TIP_ANGLE[q.tip] * Math.min(1, p * 1.25) } : q)), rots: s.rots.map((r, i) => (i >= f.from ? r + f.dr * (1 - p) * Math.sin(Math.PI * Math.min(1, p * 1.3)) : r)) };
  if (f.from === 0) {
    v.x = s.x + f.dx * k; v.y = s.y + f.dy * k;
    v.fallZ = Math.max(0, f.z * (1 - p * p) + 0.25 * Math.sin(Math.PI * p));
  } else {
    v.offs = s.offs.map((o, i) => (i >= f.from ? { x: o.x + f.dx * k, y: o.y + f.dy * k } : o));
  }
  return v;
}

// Pallets a tumbled box lost lie on the floor as solid obstacles shaped like walls (`of`: the stack they came off).
function solids(g) {
  const out = g.walls.slice();
  for (const s of g.stacks) {
    const l = s.pen?.[0]?.loose;
    if (!l || l.lift) continue;
    const poly = rectPoly(l.x, l.y, BOX_HALF_X, halfY(s.pen[0]), l.a), xs = poly.map((p) => p.x), ys = poly.map((p) => p.y);
    const x = Math.min(...xs), y = Math.min(...ys);
    out.push({ x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y, poly, of: s, pallet: true });
  }
  return out;
}

const ROLL_SPEED = 1.6, ROLL_DECEL = 1.2; // tiles/s a toppled barrel starts rolling at, and how fast it slows
// Where the pallet of a tumbled box ends up beside it (a pose relative to the box), or null when the box keeps its pallet.
function looseOnLanding(x, y, startZ, tip) {
  const r = Math.abs(Math.sin(x * 4.1414 + y * 9.2653 + startZ * 5.8979) * 12345.6789) % 1;
  if (r > (tip ? 0.6 : 0.12 * startZ)) return null;
  const a = r * 40;
  return { x: Math.cos(a) * 0.85, y: Math.sin(a) * 0.85, a };
}

// A free floor spot 1.1..1.8 tiles around (x, y) for a box of a toppled group: clear of walls, floor boxes and the group's other boxes.
function scatterSpot(g, x, y, a, pen, taken) {
  const turn = Math.abs(Math.sin(x * 91.7 + y * 13.3)) * Math.PI;
  for (const r of [1.1, 1.4, 1.8]) {
    for (let k = 0; k < 8; k++) {
      const ang = turn + (k * Math.PI) / 4, cx = x + Math.cos(ang) * r, cy = y + Math.sin(ang) * r;
      const clear = (t) => !g.walls.some((w) => sat(boxPoly(x + (cx - x) * t, y + (cy - y) * t, a, pen), w.poly));
      if (![0.25, 0.5, 0.75].every(clear)) continue; // never past a wall
      const poly = boxPoly(cx, cy, a, pen);
      if (poly.some((v) => v.x < 0 || v.x > g.w || v.y < 0 || v.y > g.h) || g.walls.some((w) => sat(poly, w.poly))) continue;
      if (taken.some((t) => sat(poly, t)) || g.stacks.some((s) => { ensure(s); return sat(poly, boxPoly(s.x, s.y, s.rots[0], s.pen[0])); })) continue;
      return { x: cx, y: cy };
    }
  }
  return null;
}

// Unsupported boxes fall together, taking maximum damage.
function settle(g, S) {
  if (S.body) return;
  ensure(S);
  for (let level = 1; level < S.layers.length; level++) {
    const i = g.hard ? S.layers.length - level : level;
    if (S.pen[i]?.barrelPart === 'top') continue;
    const a = boxPos(S, i), b = boxPos(S, i - 1);
    const stable = g.hard
      ? supported(S.layers.map((_, j) => { const p = boxPos(S, j); return boxPoly(p.x, p.y, S.rots[j], S.pen[j]); }), S.pen, i)
      : overlapArea(boxPoly(a.x, a.y, S.rots[i], S.pen[i]), boxPoly(b.x, b.y, S.rots[i - 1], S.pen[i - 1])) >= MIN_SUPPORT * boxArea(S.pen[i]);
    if (stable) continue;
    if (catchFallingBoxes(g, S, i)) {
      if (g.hard && S.layers.length > 1) settle(g, S);
      return;
    }
    let dx = a.x - b.x, dy = a.y - b.y;
    if (g.hard && Math.hypot(dx, dy) < 1e-9) {
      for (let j = i + 1; j < S.layers.length; j++) {
        const p = boxPos(S, j);
        dx += p.x - b.x; dy += p.y - b.y;
      }
    }
    const len = Math.hypot(dx, dy) || 1;
    dx /= len; dy /= len;
    if (fallOff(g, S, i, dx, dy) === false) return;
    break;
  }
}


// Hybrid falling physics: a toppled/dropped unit leaves the logical stack
// and becomes a rigid body (still carried in g.stacks, so identity, score,
// save and host snapshots travel with it). Physics decides where it lands,
// how it lies and what each impact costs; on sleep it converts back to a
// logical stack with its exact resting pose (s.pose).
let fallingSeq = 0;
function spawnFalling(g, S, i, dx, dy, startHeight = null, floorOnly = false, cause = 'topple', opts = {}) {
  ensure(S);
  const len = Math.hypot(dx, dy) || 1; dx /= len; dy /= len;
  if (i > 0) clearReportedWonky(S.pen);
  const lean = opts.lean || (S.forkLean?.from <= i ? S.forkLean : null);
  const pen = S.pen.splice(i), offs = S.offs.splice(i), rots = S.rots.splice(i), layers = S.layers.splice(i);
  const fallen = [];
  // The group pivots on its downhill bottom edge. Every layer starts on
  // that same arc (centres along the leaning stack axis, not stacked in
  // world z through each other), with the centre velocity that rotation
  // about the pivot implies. Upper layers leave faster and spin harder:
  // a toppling stack peels and tumbles, it does not drop as a flat slab.
  const baseX = S.x + (offs[0]?.x || 0), baseY = S.y + (offs[0]?.y || 0);
  const baseYaw = rots[0] || 0;
  const extent = BOX_HALF_X * Math.abs(Math.cos(baseYaw) * dx + Math.sin(baseYaw) * dy)
    + halfY(pen[0]) * Math.abs(-Math.sin(baseYaw) * dx + Math.cos(baseYaw) * dy);
  const pivot = {
    x: opts.pivotX ?? lean?.pivotX ?? baseX + dx * extent,
    y: opts.pivotY ?? lean?.pivotY ?? baseY + dy * extent,
    z: (startHeight ?? i) * LEVEL_H,
  };
  for (let j = 0; j < layers.length; j += pen[j].barrelPart === 'base' ? 2 : 1) {
    const n = pen[j].barrelPart === 'base' ? 2 : 1;
    const ps = pen.slice(j, j + n), ls = layers.slice(j, j + n), rs = rots.slice(j, j + n);
    const x = S.x + offs[j].x, y = S.y + offs[j].y;
    const hz = n * LEVEL_H / 2;
    const baseZ = (startHeight ?? i) + j;
    const topple = cause === 'topple' || cause === 'chain';
    const axis = { x: -dy, y: dx, z: 0 };
    const leanAngle = topple
      ? Math.max(0.32, Math.min(0.58, (opts.angle ?? lean?.angle ?? 0.32) + 0.05))
      : Math.min(0.3, 0.14 + Math.max(0, startHeight || 0) * 0.035 + j * 0.04);
    const q = quatMul(quatAxisAngle(axis, leanAngle), quatYaw(rs[0] || 0));
    const spin = topple ? 2.78 + j * 0.34 : Math.min(2.9, 1.45 + Math.max(0, startHeight || 0) * 0.22 + j * 0.32);
    const yawSpin = (j % 2 ? -1 : 1) * (0.28 + j * 0.14) * (dx * dy >= 0 ? 1 : -1);
    const w = { x: axis.x * spin, y: axis.y * spin, z: yawSpin };
    // Rotate this unit's centre about the pivot edge by the lean angle.
    const r0 = { x: x - pivot.x, y: y - pivot.y, z: hz + j * LEVEL_H };
    const c = Math.cos(leanAngle), sn = Math.sin(leanAngle);
    const cross = { x: axis.y * r0.z - axis.z * r0.y, y: axis.z * r0.x - axis.x * r0.z, z: axis.x * r0.y - axis.y * r0.x };
    const along = axis.x * r0.x + axis.y * r0.y + axis.z * r0.z;
    const r = {
      x: r0.x * c + cross.x * sn + axis.x * along * (1 - c),
      y: r0.y * c + cross.y * sn + axis.y * along * (1 - c),
      z: r0.z * c + cross.z * sn + axis.z * along * (1 - c),
    };
    // A dropped unit starts exactly at its carried height (its bottom is
    // the fallZ the renderer/tests read); only a topple starts on the
    // pivot arc. Both tumble from there.
    const centre = topple
      ? { x: pivot.x + r.x, y: pivot.y + r.y, z: pivot.z + r.z }
      : { x, y, z: baseZ * LEVEL_H + hz };
    // Centre velocity from tumbling about the pivot, plus a small shove in
    // the fall direction so the group clears the edge it pivoted on.
    const shove = topple ? 0.14 + j * 0.1 : 0.14 + j * 0.08;
    const velK = 0.58 / (1 + j * 0.3);
    const vel = {
      x: (w.y * r.z - w.z * r.y) * velK + dx * shove,
      y: (w.z * r.x - w.x * r.z) * velK + dy * shove,
      z: (w.x * r.y - w.y * r.x) * velK + (topple ? 0.04 : -0.05),
    };
    const st = { x: centre.x, y: centre.y, layers: ls, rots: rs, pen: ps, a: rs[0] || 0,
      offs: ps.map(() => ({ x: 0, y: 0 })), fall: { t0: g.clock, from: 0, physics: true } };
    st.body = makeBody({ x: centre.x, y: centre.y, z: centre.z, hx: BOX_HALF_X, hy: halfY(ps[0]), hz,
      q, vx: vel.x, vy: vel.y, vz: vel.z, wx: w.x, wy: w.y, wz: w.z,
      mass: (ps[0]?.wide ? 2 : 1) * (n === 2 ? 1.6 : 1), kind: n === 2 ? 'barrel' : 'box' });
    // Never spawn interpenetrating the surface it toppled from.
    const minZ = Math.min(...bodyVertices(st.body).map((v) => v.z));
    if (topple && minZ < pivot.z + 0.004) st.body.z += pivot.z + 0.004 - minZ;
    // A wonky logical offset must not teleport the body far from its stack.
    {
      const ox = st.body.x - S.x, oy = st.body.y - S.y, ol = Math.hypot(ox, oy);
      if (ol > 0.9 && cause !== 'drop') { st.body.x = S.x + ox / ol * 0.9; st.body.y = S.y + oy / ol * 0.9; st.x = st.body.x; st.y = st.body.y; }
    }
    // A wonky logical offset must not spawn the body inside/past a wall.
    for (const w of g.walls) {
      if (st.body.x > w.x - st.body.hx && st.body.x < w.x + w.w + st.body.hx &&
          st.body.y > w.y - st.body.hy && st.body.y < w.y + w.h + st.body.hy) {
        if (Math.abs(dx) >= Math.abs(dy)) st.body.x = dx > 0 ? w.x - st.body.hx - 0.01 : w.x + w.w + st.body.hx + 0.01;
        else st.body.y = dy > 0 ? w.y - st.body.hy - 0.01 : w.y + w.h + st.body.hy + 0.01;
        st.x = st.body.x; st.y = st.body.y;
      }
    }
    st.body.id = `fall:${g.clock}:${fallingSeq++}`;
    st.body.floorOnly = floorOnly;
    if (cause === 'topple') st.body.ignoreTinesUntil = g.clock + 9999; // leaving the tines: they must not catch it back
    st.body.cause = cause;
    for (const qpen of ps) { delete qpen.tip; delete qpen.loose; delete qpen.tipShow; }
    g.stacks.push(st); fallen.push(st);
  }
  if (g.coneBot && fallen.length) {
    const id = `${g.clock},${g.coneBot.crashSeq = (g.coneBot.crashSeq || 0) + 1}`;
    fallen.forEach((st, k) => { st.crashGroup = id; st.crashItem = `${id},${k}`; });
  }
  if (!S.layers.length) { const k = g.stacks.indexOf(S); if (k >= 0) g.stacks.splice(k, 1); }
  else if (g.hard && S.layers.length > 1 && cause !== 'chain') settle(g, S);
  return fallen;
}

function fallOff(g, S, i, dx, dy, startHeight = null, floorOnly = false, opts = {}) {
  spawnFalling(g, S, i, dx, dy, startHeight, floorOnly, startHeight == null ? 'topple' : 'drop', opts);
  return true;
}

function fallingColliders(g, owner) {
  const out = [];
  for (const w of g.walls) {
    // Thin walls get a thicker physics hull so depenetration cannot
    // push a body out the far side; the face stays where it is drawn
    // only approximately, which beats tunnelling.
    out.push({ kind: 'wall', id: `wall:${w.x},${w.y},${w.w},${w.h}`,
      x: w.x + w.w / 2, y: w.y + w.h / 2, z: 1.5,
      hx: w.w <= w.h ? Math.max(w.w / 2, 0.4) : Math.max(w.w / 2, 0.02),
      hy: w.h < w.w ? Math.max(w.h / 2, 0.4) : Math.max(w.h / 2, 0.02), hz: 1.5,
      q: quatYaw(0), friction: 0.55 });
  }
  // Map bounds as walls so physics can never lose a box outside.
  out.push(
    { kind: 'wall', id: 'bound:w', x: -0.25, y: g.h / 2, z: 1.5, hx: 0.25, hy: g.h / 2, hz: 1.5, q: quatYaw(0) },
    { kind: 'wall', id: 'bound:e', x: g.w + 0.25, y: g.h / 2, z: 1.5, hx: 0.25, hy: g.h / 2, hz: 1.5, q: quatYaw(0) },
    { kind: 'wall', id: 'bound:s', x: g.w / 2, y: -0.25, z: 1.5, hx: g.w / 2, hy: 0.25, hz: 1.5, q: quatYaw(0) },
    { kind: 'wall', id: 'bound:n', x: g.w / 2, y: g.h + 0.25, z: 1.5, hx: g.w / 2, hy: 0.25, hz: 1.5, q: quatYaw(0) });
  for (const s of g.stacks) {
    if (s === owner || s.body || s.leaving) continue;
    ensure(s);
    const base = s.pose ? s.pose.z : 0;
    for (let i = 0; i < s.layers.length; i++) {
      if (s.pen[i]?.barrelPart === 'top') continue;
      const n = s.pen[i]?.barrelPart === 'base' ? 2 : 1;
      const c = boxPos(s, i);
      out.push({ kind: 'stack', id: `stack:${g.stacks.indexOf(s)}:${i}`, stack: s, layer: i,
        x: c.x, y: c.y, z: base + (i + n / 2) * LEVEL_H,
        hx: BOX_HALF_X, hy: halfY(s.pen[i]), hz: n * LEVEL_H / 2,
        q: s.pose?.q || quatYaw(s.rots[i] || 0), friction: 0.8 });
    }
    const loose = s.pen?.[0]?.loose;
    if (loose && !loose.lift && !loose.body) {
      out.push({ kind: 'pallet', id: `loose:${g.stacks.indexOf(s)}`, stack: s,
        x: loose.x, y: loose.y, z: PAL / 2, hx: BOX_HALF_X, hy: halfY(s.pen[0]), hz: PAL / 2,
        q: quatYaw(loose.a || 0), friction: 0.85 });
    }
  }
  g.trucks.forEach((t, ti) => {
    if (t.gone) return;
    const v = truckView(g, ti), f = t.fl;
    const vel = { vx: Math.cos(f.a) * f.speed, vy: Math.sin(f.a) * f.speed, vz: 0 };
    const c = toWorld(f, (FL.back + FL.front) / 2, 0);
    out.push({ kind: 'truck', id: `truck:${ti}`, truck: t, truckIndex: ti, ...vel,
      x: c.x, y: c.y, z: 0.75, hx: (FL.front - FL.back) / 2, hy: FL.halfW, hz: 0.75, q: quatYaw(f.a), friction: 0.65 });
    // Tines as two catch rails (not a filled platform: a box toppling
    // off one tine must not be propped by the gap between them).
    const forkZ = (v.hf ?? t.hf ?? 0) * LEVEL_H;
    for (const side of [-1, 1]) {
      if (owner?.body?.ignoreTinesUntil > g.clock) break;
      const tc = toWorld(f, (FL.tineX0 + FL.tineX1) / 2, side * FL.tineOff);
      out.push({ kind: 'tines', id: `tines:${ti}`, truck: t, truckIndex: ti, ...vel,
        x: tc.x, y: tc.y, z: forkZ + TINE_H / 2, hx: (FL.tineX1 - FL.tineX0) / 2, hy: FL.tineHalf,
        hz: TINE_H / 2, q: quatYaw(f.a), friction: 0.9 });
    }
    if (t.carried) for (let i = 0; i < t.carried.length; i++) {
      if (t.carriedPen?.[i]?.barrelPart === 'top') continue;
      const n = t.carriedPen?.[i]?.barrelPart === 'base' ? 2 : 1;
      const cc = carriedCenter(t, i);
      out.push({ kind: 'carried', id: `carried:${ti}:${i}`, truck: t, truckIndex: ti, layer: i, ...vel,
        x: cc.x, y: cc.y, z: ((v.hf ?? 0) + i + n / 2) * LEVEL_H,
        hx: BOX_HALF_X, hy: halfY(t.carriedPen?.[i]), hz: n * LEVEL_H / 2,
        q: quatYaw(f.a + (t.carriedRots?.[i] ?? t.carriedRel ?? 0)), friction: 0.8 });
    }
  });
  for (const bot of bots(g)) {
    if (!bot || bot.show !== 1 || bot.floorTile) continue;
    out.push({ kind: 'bot', id: `bot:${botKey(g, bot)}`, bot,
      x: bot.x, y: bot.y, z: 0.28, hx: 0.24, hy: 0.24, hz: 0.28, q: quatYaw(bot.a || 0), friction: 0.4 });
  }
  return out;
}

function separatePallet(g, st, event) {
  const body = st.body;
  if (!body || body.palletLoose || st.pen[0]?.barrelPart || st.pen[0]?.loose) return;
  if (event.deltaV < (g.hard ? 2.05 : 2.6)) return;
  body.palletLoose = true;
  const pallet = makeBody({ x: body.x, y: body.y, z: Math.max(PAL / 2, body.z - body.hz + PAL / 2),
    hx: BOX_HALF_X, hy: halfY(st.pen[0]), hz: PAL / 2, q: body.q,
    vx: body.vx * 0.55 - event.normal.x * 0.35, vy: body.vy * 0.55 - event.normal.y * 0.35, vz: 0.25,
    wx: body.wx * 0.4, wy: body.wy * 0.4, wz: body.wz + 0.7, mass: 0.35, kind: 'pallet' });
  pallet.id = `${body.id}:pallet`;
  pallet.ownerPen = st.pen[0];
  (g.palletBodies ||= []).push(pallet);
  st.pen[0].loose = { x: pallet.x, y: pallet.y, a: st.rots[0] || 0, body: true };
}

function fallingImpact(g, queue) {
  return (event) => {
    const owner = g.stacks.find((s) => s.body === event.body) ||
      (g.palletBodies || []).find((b) => b === event.body);
    const cls = contactClass(event.body, event.point);
    event.corner = cls.corner; event.edge = cls.edge;
    const key = `${event.other.kind}:${event.other.id || ''}`;
    const last = event.body.impacts[key] ?? -9;
    const cooled = g.clock - last < 0.16; // damage cooldown only; chain/bonk/landing still see hard hits
    if (!cooled) event.body.impacts[key] = g.clock;
    const pts = impactDamage(event, !g.hard);
    if (!cooled && owner?.pen && pts > 0) {
      hurt(g, owner.pen, pts, event.point.x, event.point.y, Math.max(1, event.point.z / LEVEL_H), owner);
      if (owner.pen[0]?.barrelPart === 'base') {
        owner.pen[0].oilFraction = (owner.pen[0].oilFraction || 0) + pts / 18;
      } else if (pts >= 3) {
        dentBoxes(owner.pen, 1, { kind: cls.corner ? 'c' : 's',
          dx: -event.normal.x, dy: -event.normal.y, rots: [owner.rots[0] || 0] });
      }
      separatePallet(g, owner, event);
    }
    if (!cooled && (event.other.kind === 'floor' || event.other.kind === 'stack') && event.deltaV > 0.35) {
      recordLanding(g, event.point.x, event.point.y, Math.max(0, event.point.z),
        event.body.kind === 'barrel', owner?.pen ? owner : g.stacks[0]);
      const ev = g.cargoLandings.at(-1); if (ev) ev.t = g.clock;
    }
    if (event.other.kind === 'stack' && event.other.stack) {
      const under = event.other.stack;
      under.jolt = g.clock;
      if (!cooled && event.deltaV > 0.7) hurt(g, under.pen.slice(event.other.layer), Math.min(18, Math.round(pts * 0.55)),
        event.point.x, event.point.y, under.layers.length, under);
      // Chain reaction: a hard hit can knock the struck stack's upper boxes
      // over. Queued so the solver's body list is not mutated mid-step.
      if (event.deltaV > 0.4 && under.layers.length > 1 && !under.body) {
        // Chain reaction: the hit shoves the struck stack's upper boxes;
        // settle() then decides whether they topple. Queued so the
        // solver's body list is not mutated mid-step.
        const layer = Math.min(under.layers.length - 1, Math.max(1, event.other.layer));
        let dx = event.body.vx, dy = event.body.vy;
        if (Math.hypot(dx, dy) < 0.15) { dx = -event.normal.x; dy = -event.normal.y; }
        const dl = Math.hypot(dx, dy) || 1, shove = Math.min(0.2, event.deltaV * 0.09);
        ensure(under);
        for (let i = layer; i < under.layers.length; i++) {
          under.offs[i].x += dx / dl * shove; under.offs[i].y += dy / dl * shove;
        }
        if (!queue.some((q) => q.stack === under)) {
          // A really hard hit knocks the upper boxes straight over;
          // a lesser one only shoves them and settle() judges.
          if (event.deltaV > 0.65) queue.push({ stack: under, layer, dx: dx / dl, dy: dy / dl });
          else queue.push({ stack: under, settle: true });
        }
      }
    }
    if (event.other.kind === 'bot' && event.other.bot && !(bot => bot.fallThreatUntil > g.clock)(event.other.bot)) {
      const bot = event.other.bot;
      bot.spookedUntil = g.clock + 2.5;
      bot.fallThreatUntil = g.clock + 1.6;
      bot.x -= event.normal.x * 0.08; bot.y -= event.normal.y * 0.08; // bonk, no injury
    }
    if ((event.other.kind === 'truck' || event.other.kind === 'carried') && event.other.truck &&
        g.clock - (event.other.truck.bonkAt ?? -9) > 0.25) {
      const t = event.other.truck;
      t.fl.speed *= Math.max(0.35, 1 - event.deltaV * 0.16);
      t.bonks = (t.bonks || 0) + 1; t.bonkPower = Math.min(1, event.deltaV / 3); t.bonkAt = g.clock;
    }
  };
}

function restFalling(g, st) {
  const body = st.body, up = bodyUp(body);
  st.x = body.x; st.y = body.y;
  st.pose = { q: [...body.q], z: Math.max(0, body.z - body.hz), support: body.supportKind };
  // Logical tip class for cone/fix bots, from the exact pose's up vector.
  const tip = up.z < -0.55 ? 2 : up.z < 0.55 ? 1 : 0;
  for (const p of st.pen) { if (tip) p.tip = tip; else delete p.tip; delete p.tipShow; }
  if (tip === 1 && st.pen[0]?.barrelPart === 'base') {
    // A side-landed barrel rolls on: keep its residual velocity, or roll
    // perpendicular to its axis if the solver already damped it to sleep.
    const sp = Math.hypot(body.vx, body.vy);
    if (sp > 0.18) st.roll = { vx: body.vx, vy: body.vy };
    else {
      const px = -up.y, py = up.x, pl = Math.hypot(px, py) || 1;
      const sign = (body.vx * px + body.vy * py) < 0 ? -1 : 1;
      st.roll = { vx: sign * px / pl * 0.65, vy: sign * py / pl * 0.65 };
    }
  }
  // Caught on empty tines, upright enough: it becomes the carried load.
  if (body.supportKind === 'tines' && tip === 0) {
    const ti = Number(String(body.supportId || '').split(':')[1]);
    const t = g.trucks[ti], v = Number.isInteger(ti) ? truckView(g, ti) : null;
    const local0 = t ? toLocal(t.fl, body.x, body.y) : null;
    if (t && v && !t.carried && !t.gone && up.z > 0.86 &&
        Math.abs(local0.x - FL.carryX) < 0.45 && Math.abs(local0.y) < 0.38) {
      const local = local0;
      v.carried = st.layers; v.carriedPen = st.pen;
      v.carriedRots = st.rots.map((r) => r - t.fl.a);
      v.carriedRel = v.carriedRots[0] || 0;
      v.carriedOffs = st.layers.map(() => ({ x: local.x - FL.carryX, y: local.y }));
      v.carriedRest = Math.round((v.hf || 0));
      g.stacks.splice(g.stacks.indexOf(st), 1);
      return;
    }
  }
  // Upright on a stack top, supported: merge back into that stack.
  if (body.supportKind === 'stack' && tip === 0 && !body.floorOnly) {
    const under = g.stacks.find((s) => s !== st && !s.body && !s.leaving &&
      s.layers.length + st.layers.length <= MAX_LAYERS && !blocksStacking(s.pen) &&
      wideBox(s.pen) === wideBox(st.pen) &&
      Math.abs(boxPos(s, s.layers.length - 1).x - body.x) < 0.58 &&
      Math.abs(boxPos(s, s.layers.length - 1).y - body.y) < 0.58 &&
      Math.abs((s.pose?.z || 0) + s.layers.length * LEVEL_H - st.pose.z) < 0.22);
    if (under) {
      const from = under.layers.length;
      under.layers.push(...st.layers); under.pen.push(...st.pen); under.rots.push(...st.rots);
      under.offs.push(...st.layers.map(() => ({ x: body.x - under.x, y: body.y - under.y })));
      delete under.pose; under.jolt = g.clock;
      g.stacks.splice(g.stacks.indexOf(st), 1);
      settle(g, under);
      return;
    }
  }
  delete st.body; delete st.fall;
  if (st.pen[0]?.loose?.body) { /* pallet body keeps updating pen.loose */ }
  settle(g, st);
}

function stepFalling(g, dt) {
  const falling = g.stacks.filter((s) => s.body);
  const pallets = g.palletBodies || [];
  if (!falling.length && !pallets.length) return;
  const queue = [];
  const bodies = [...falling.map((s) => s.body), ...pallets];
  const ownerOf = new Map(falling.map((s) => [s.body, s]));
  stepBodies(bodies, dt, (body) => fallingColliders(g, ownerOf.get(body)), fallingImpact(g, queue));
  for (const st of falling) { st.x = st.body.x; st.y = st.body.y; }
  for (const pallet of [...pallets]) {
    const pen = pallet.ownerPen;
    if (pen?.loose) Object.assign(pen.loose, { x: pallet.x, y: pallet.y, z: Math.max(0, pallet.z - pallet.hz), q: [...pallet.q] });
    if (bodyAsleep(pallet)) {
      if (pen?.loose) { delete pen.loose.body; delete pen.loose.q; delete pen.loose.z; }
      g.palletBodies.splice(g.palletBodies.indexOf(pallet), 1);
    }
  }
  for (const st of [...falling]) if (g.stacks.includes(st) && bodyAsleep(st.body)) restFalling(g, st);
  for (const item of queue) {
    if (!g.stacks.includes(item.stack) || item.stack.body) continue;
    if (item.settle) settle(g, item.stack);
    else if (item.stack.layers.length > item.layer) {
      spawnFalling(g, item.stack, item.layer, item.dx, item.dy, null, false, 'chain');
    }
  }
}

export function dropSorterCargo(g, bot) {
  const cargo = bot.carry;
  if (!cargo) return;
  const height = Math.max(0, bot.carryZ || 0) / LEVEL_H;
  bot.carry = null; bot.carryZ = 0;
  delete cargo.sorterToken; delete cargo.safe;
  g.stacks.push(cargo);
  ensure(cargo);
  fallOff(g, cargo, 0, Math.cos(bot.a), Math.sin(bot.a), height, true);
}


const HIT_LIFE = 1.2; // seconds a damage popup lives
const SCORE_LIFE = 2.2; // finished-stack score popups stay longer so they can be read
export const hitLife = (h) => (h.score || h.check || h.repaired ? SCORE_LIFE : HIT_LIFE); // `check`: the inspection bot's "inspected" label
const HIT_MERGE = 0.6; // further damage to the same stack within this time adds to its popup

// Applies crash points and records the actual loss as a floating popup (x, y, z in box heights).
function hurt(g, pens, pts, x, y, z, owner = null) {
  let lost = 0;
  for (let i = 0; i < pens.length; i++) {
    const p = pens[i], n = Math.min(CRASH_POINTS, p.crash + (Array.isArray(pts) ? pts[i] : pts));
    lost += n - p.crash; p.crash = n;
  }
  lost = Math.round(lost);
  if (lost <= 0) return;
  g.hits ||= [];
  // The floating damage indicator shows at the moment of damage in every
  // mode. In Normal mode (internal `hard`) it does not make the deduction
  // "known": the live score overview still hides it until the inspector
  // photographs the stack (see showDeductions / knownCrash).
  const prev = owner && g.hits.find((h) => h.owner === owner && g.clock - h.t < HIT_MERGE);
  if (prev) { prev.pts += lost; prev.x = x; prev.y = y; prev.z = z; prev.t = g.clock; }
  else g.hits.push({ x, y, z, pts: lost, t: g.clock, owner });
  g.hitCount = (g.hitCount || 0) + 1;
}

// Crumples the boxes in `pens` where they were hit. `dent` = {kind: 's'|'c', dx, dy (world direction from the boxes
// towards what they hit), rots (world angle of each box)}.
function dentBoxes(pens, count, dent) {
  for (let i = 0; i < count; i++) {
    const [lx, ly] = toLocalDir(dent.dx, dent.dy, dent.rots[i] || 0);
    addDent(pens[i], dent.kind, dentIndex(dent.kind, lx, ly));
  }
}

function crash(g, pens, owner, count = pens.length, dent = null, speed = Math.abs(g.fl.speed)) {
  const hardPallet = g.hard && g.stacks.includes(owner);
  if (speed < (hardPallet ? HARD_PALLET_CRASH_MIN_SPEED : CRASH_MIN_SPEED) || g.clock - (owner.hitAt ?? -1) < CRASH_COOLDOWN) return;
  owner.hitAt = g.clock;
  if (g.stacks.includes(owner)) shiftTruckBump(g.root, 'stackCrashes', g.root.trucks.indexOf(g.truck));
  let pts = Math.min(5, Math.max(1, Math.round(speed)));
  if (hardPallet) pts = Math.max(1, Math.round(pts * HARD_PALLET_DAMAGE_FACTOR));
  const c = owner === g ? carriedCenter(g) : owner;
  hurt(g, pens.slice(0, count), pts, c.x, c.y, owner === g ? g.H + pens.length : pens.length, owner);
  if (dent) dentBoxes(pens, Math.min(count, pens.length), dent);
}

const carriedRotsWorld = (g) => g.carriedRots.map((r) => r + g.fl.a);

// Deduction (0..SQUARE_POINTS) for a box whose world angle is a: free within
// SQUARE_ALLOWANCE of square, then scaled and floored to steps of 5 points.
export function squareLoss(a) {
  const q = Math.PI / 2;
  const m = ((a % q) + q) % q;
  const dev = Math.min(m, q - m);
  if (dev <= SQUARE_ALLOWANCE) return 0;
  const t = (dev - SQUARE_ALLOWANCE) / (q / 2 - SQUARE_ALLOWANCE);
  return Math.floor((t * SQUARE_POINTS) / 5) * 5;
}

// Square and shift deductions for one box placed at (x, y) with world angle a on
// drop point z, exactly as refreshPlacement scores it. Sideways placement is allowed
// while every corner of the box stays inside the drop point. Exported so the parking
// guide's rotation light can ask whether this placement would actually lose points
// instead of re-deriving the thresholds and drifting from the scoring.
export function boxPlacementLoss(x, y, a, pen, z) {
  const e = zoneExt(z);
  const outside = pen?.barrelPart === 'top' ? 0 : Math.max(0, ...boxPoly(x, y, a, pen).flatMap((v) =>
    [Math.abs(v.x - z.x) - e.x, Math.abs(v.y - z.y) - e.y]));
  return {
    sq: squareLoss(a),
    shift: outside <= 1e-9 ? 0 : Math.min(SQUARE_POINTS, 5 * Math.ceil(10 * outside / SHIFT_MAX)),
  };
}

function refreshPlacement(g, S, z) {
  ensure(S);
  S.pen.forEach((p, i) => {
    const c = boxPos(S, i), loss = boxPlacementLoss(c.x, c.y, S.rots[i], p, z);
    p.sq = loss.sq;
    if (g.hard) p.shift = loss.shift;
  });
}

const placementLoss = (g, p) => Math.min(SQUARE_POINTS, p.sq + (g.hard ? p.shift || 0 : 0));
const inspectionKey = (z) => `${z.x},${z.y},${z.color}`;
function hasReport(g, s, z) {
  const key = inspectionKey(z), inspections = g.inspections;
  return !s.touched && inspections?.seen?.includes(key) && inspections.sigs?.[key] === stackSig(s) && inspections.photos?.[key]?.pens?.[0]?.shift !== undefined;
}
export function isInspectedStack(g, s) {
  const z = g.zones.find((zone) => stackFillsZone(s, zone));
  return !!z && !!currentInspection(g, z, s);
}
// Deductions (crash, oil, placement) are revealed in the live score only
// once the inspector has photographed the stack in Normal mode (internal
// `hard`); Easy mode (and the final score) shows them immediately.
const showDeductions = (g, s, z, reportedOnly) => !g.hard || !reportedOnly || g.status === 'won' || hasReport(g, s, z);
const showLooseDeductions = (g, reportedOnly) => !g.hard || !reportedOnly || g.status === 'won';

// Points of one stack's pens: `base` (max), minus crash damage (plain boxes
// and wide boxes), minus leaked oil (barrels, one unit per pair), minus
// crooked placement `square` — all deductions only when revealed. A barrel's placement loss is the
// pair's combined loss capped at SQUARE_POINTS, like a single box.
function penPoints(g, pens, reveal) {
  let base = 0, crash = 0, oil = 0, square = 0;
  for (let i = 0; i < pens.length; i++) {
    const p = pens[i];
    if (isBarrelBase(pens, i)) {
      base += BOX_POINTS;
      const oilLost = OIL_POINTS * (1 - scoringOilLevel(g, p));
      oil += reveal ? oilLost : Math.min(p.knownOil || 0, oilLost); // unrevealed: only the inspector-reported part shows
      if (reveal) square += Math.min(SQUARE_POINTS, placementLoss(g, p) + placementLoss(g, pens[i + 1]));
      i++;
    } else if (p?.barrelPart === 'top') {
      // A barrel top without its base (should not happen) scores nothing.
    } else {
      base += boxPoints(p);
      crash += reveal ? p?.crash || 0 : Math.min(p?.knownCrash || 0, p?.crash || 0);
      if (reveal) square += placementLoss(g, p);
    }
  }
  return { base, crash, oil, square, total: base - crash - oil - square };
}

export function maxScore(g) {
  const sum = (layers, pens) => penPoints(g, layers.map((_, i) => pens?.[i] || {}), false).base;
  return g.stacks.reduce((n, s) => n + sum(s.layers, s.pen), 0)
    + g.root.trucks.reduce((n, t) => n + (t.carried ? sum(t.carried, t.carriedPen) : 0), 0);
}

// Points lost to crashes, leaked oil and crooked placement. Barrel crash
// damage is not a score loss any more (the leaked oil is), so it is excluded
// from the crash figures.
export function lostBreakdown(g, reportedOnly = false) {
  let crashLost = 0, repairableLost = 0, squareLost = 0, oilLost = 0;
  const addPens = (pens, reveal) => {
    for (let i = 0; i < pens.length; i++) {
      const p = pens[i];
      if (isBarrelBase(pens, i)) {
        const lost = OIL_POINTS * (1 - scoringOilLevel(g, p));
        oilLost += reveal ? lost : Math.min(p.knownOil || 0, lost);
        i++;
      } else if (p?.barrelPart !== 'top') {
        const lost = reveal ? p.crash || 0 : Math.min(p.knownCrash || 0, p.crash || 0);
        crashLost += lost;
        if (repairable(p)) repairableLost += lost;
      }
    }
  };
  for (const S of g.stacks) {
    ensure(S);
    const z = g.zones.find((z) => stackFillsZone(S, z));
    const reveal = z ? showDeductions(g, S, z, reportedOnly) : showLooseDeductions(g, reportedOnly);
    addPens(S.pen, reveal);
    if (z && reveal) {
      refreshPlacement(g, S, z);
      squareLost += penPoints(g, S.pen, true).square;
    }
  }
  for (const t of g.root.trucks) addPens(t.carriedPen || [], showLooseDeductions(g, reportedOnly));
  const crash = Math.round(crashLost), repairableCrash = Math.round(repairableLost);
  return { crash, repairableCrash, permanentCrash: crash - repairableCrash, square: Math.round(squareLost), oil: Math.round(oilLost) };
}

// Points earned: only boxes in a stack that completes a zone count. Crash
// damage and leaked oil anywhere (loose stacks, carried boxes) are deducted
// too — immediately in Easy mode and in the final score; in Normal mode's
// live score (`reportedOnly`) only once the inspector has photographed the
// stack, so loose/carried deductions stay hidden until then.
export function score(g, reportedOnly = false) {
  let pts = 0;
  const counted = new Set();
  for (const z of g.zones) {
    const S = stackForZone(g, z);
    if (!S || counted.has(S)) continue;
    counted.add(S);
    const reveal = showDeductions(g, S, z, reportedOnly);
    refreshPlacement(g, S, z);
    pts += penPoints(g, S.pen, reveal).total;
  }
  const deduct = (pens) => { const p = penPoints(g, pens || [], showLooseDeductions(g, reportedOnly)); pts -= p.crash + p.oil; };
  for (const S of g.stacks) if (!counted.has(S)) { ensure(S); deduct(S.pen); }
  for (const t of g.root.trucks) deduct(t.carriedPen);
  return Math.round(pts);
}

// Fresh stacks get a little deterministic wonkiness: each box is turned up to WONK_ROT and shifted up to WONK_OFF.
const WONK_ROT = 15 * Math.PI / 180, WONK_OFF = 0.06;
export function wonkyStack(s) {
  const base = Math.floor(s.x * 31 + s.y * 17);
  const pen = s.layers.map((c, i) => newPen(c, base + i, !!s.open && i === s.layers.length - 1, !!s.wide));
  if (Number.isInteger(s.barrelAt) && s.barrelAt >= 0 && s.barrelAt + 1 < s.layers.length) {
    const barrelId = `barrel:${s.x}:${s.y}:${s.barrelAt}`;
    pen[s.barrelAt] = { ...pen[s.barrelAt], barrelPart: 'base', barrelId };
    pen[s.barrelAt + 1] = { ...pen[s.barrelAt + 1], barrelPart: 'top', barrelId };
  }
  if (s.wide) return { x: s.x, y: s.y, layers: [...s.layers], rots: s.layers.map(() => s.a || 0), pen, offs: s.layers.map(() => ({ x: 0, y: 0 })), a: s.a || 0 };
  const r = (i, k) => { const t = Math.sin((base + i * 7.13 + k * 3.7) * 12.9898) * 43758.5453; return (t - Math.floor(t)) * 2 - 1; };
  const rots = s.layers.map((_, i) => (s.a || 0) + r(i, 1) * WONK_ROT);
  const offs = s.layers.map((_, i) => (i === 0 ? { x: 0, y: 0 } : { x: r(i, 2) * WONK_OFF, y: r(i, 3) * WONK_OFF }));
  if (Number.isInteger(s.barrelAt)) {
    rots[s.barrelAt + 1] = rots[s.barrelAt];
    offs[s.barrelAt + 1] = { ...offs[s.barrelAt] };
  }
  return { x: s.x, y: s.y, layers: [...s.layers], rots, pen, offs, a: rots[0] };
}

export function newGame(levelNumber, seed = 0, hard = false, serialBase = undefined) {
  return gameFromLayout(generateLevel(levelNumber, seed), levelNumber, seed, hard, serialBase);
}

// Builds the game state from a layout (including optional hatchWalls restricting the hatch to specific wall spans).
export function gameFromLayout(lvl, levelNumber, seed = 0, hard = false, serialBase = levelNumber > 0 ? levelNumber : 0) {
  const walls = [];
  const T = 3;
  const add = (x, y, w, h, charger) => walls.push({ x, y, w, h, poly: rectPoly(x + w / 2, y + h / 2, w / 2, h / 2), ...(charger && { charger }) });
  add(-T, -T, lvl.w + 2 * T, T);
  add(-T, lvl.h, lvl.w + 2 * T, T);
  add(-T, 0, T, lvl.h);
  add(lvl.w, 0, T, lvl.h);
  for (const r of lvl.walls) add(r.x, r.y, r.w, r.h, r === lvl.charger);
  const g = {
    level: levelNumber,
    seed,
    hard,
    w: lvl.w,
    h: lvl.h,
    walls,
    pillars: lvl.walls,
    charger: lvl.charger,
    zones: lvl.zones,
    areas: lvl.areas,
    bays: lvl.bays,
    doors: lvl.doors,
    rooms: lvl.rooms,
    stacks: lvl.stacks.map((s) => wonkyStack(s)),
    inspections: { seen: [], sigs: {}, photos: {}, areaPhotos: {}, truckPhotos: [], truckPhotoSerial: serialBase + seed, checkedAreas: [], recall: {} },
    shift: newShiftStats(), // shift-report counters (host-counted, saved/snapshotted)
    hitches: newHitchStats(), // whole-level hitch totals (simulating client, saved, not snapshotted)
    parking: { ...toWorld(lvl.start, (FL.back + FL.front) / 2, 0), a: lvl.start.a },
    start: { x: lvl.start.x, y: lvl.start.y, a: lvl.start.a },
    trucks: [makeTruck(lvl.start)],
    oil: [],
    skidMarks: [],
    cones: [],
    tapes: [],
    self: 0, // index of the local player's truck
    ghostPairs: [], // [i, j] truck pairs that spawned inside each other and pass through each other until they separate
    hits: [],
    hitCount: 0,
    status: 'play',
    time: 0,
    scoreTime: 0, // time counted for the score: stops once solved, moves to any later poke that forces reinspection
    scoreSigs: null,
    scoreOil: null, // barrel oil levels locked with scoreTime
    started: false,
    clock: 0,
  };
  g.repair = makeStation(g);
  if (g.repair) { const m = g.repair.mast; walls.push({ ...m, poly: rectPoly(m.x + m.w / 2, m.y + m.h / 2, m.w / 2, m.h / 2), mast: true }); }
  g.hatch = makeHatch(g, lvl.hatchWalls);
  g.bot = makeBot(g);
  g.inspector = makeInspector(g);
  g.coneBot = makeConeBot(g);
  g.tapeBot = makeTapeBot(g);
  g.fixBot = makeFixBot(g);
  g.sorterBot = levelNumber > 0 ? makeSorterBot(g) : null;
  g.sorterPads = makeSorterPads(g);
  ensureBotSerials(g, serialBase); // first of each type carries the base number
  bindTrucks(g);
  markSpawnStacks(g, 0);
  return g;
}

const stackPoly = (s) => boxPoly(s.x, s.y, s.a || 0, s.pen?.[0]);

// Boxes above the fork level that have slid more than SLID_MIN off the box below them: the truck body and the fork plate hit these
// (the tines never touch them, even offset), so such a box can be pushed back into line.
const SLID_MIN = 0.2;
const BODY_REACH = 3; // boxes the body/fork plate reaches above the fork level's own box; higher ones need the forks raised
function slidBoxes(g, s) {
  ensure(s);
  const out = [];
  for (let i = g.H + 1; i < Math.min(s.layers.length, g.H + BODY_REACH); i++) {
    if (Math.hypot(s.offs[i].x - s.offs[i - 1].x, s.offs[i].y - s.offs[i - 1].y) <= SLID_MIN) continue;
    const c = boxPos(s, i);
    out.push({ poly: boxPoly(c.x, c.y, s.rots[i], s.pen?.[i]), from: i });
  }
  return out;
}

function forkShapes(g) {
  const f = g.fl;
  const mk = (lx, ly, hx, hy, stackFilter, targets) => {
    const c = toWorld(f, lx, ly);
    return { poly: rectPoly(c.x, c.y, hx, hy, f.a), stackFilter, targets };
  };
  const boxes = (from, to = Infinity) => (s) => {
    ensure(s);
    const out = [];
    for (let i = from; i < Math.min(to, s.layers.length); i++) { const c = boxPos(s, i); out.push({ poly: boxPoly(c.x, c.y, s.rots[i], s.pen?.[i]), from: i }); }
    return out;
  };
  const shapes = [
    mk((FL.back + FL.front) / 2, 0, (FL.front - FL.back) / 2, FL.halfW, () => true, (s) => [{ poly: stackPoly(s), from: 0 }, ...slidBoxes(g, s)]),
  ];
  const tx = (FL.tineX0 + FL.tineX1) / 2, thx = (FL.tineX1 - FL.tineX0) / 2;
  if (g.lifting >= 0) { // the truck on the tines is part of this one: walls, trucks and stacks stop it too
    const v = g.root.trucks[g.lifting], p = riderPose(g.truck, v), c = toWorld(p, BODY_MID, 0);
    shapes.push({ poly: rectPoly(c.x, c.y, (FL.front - FL.back) / 2, FL.halfW, p.a), wallLevel: carriedBase(g) + v.rideLv, stackFilter: (s) => s.layers.length > g.H + v.rideLv, targets: (s) => [{ poly: stackPoly(s), from: 0 }] });
    const vc = carriedPoly({ ...v, fl: p });
    if (vc) shapes.push({ poly: vc, wallLevel: carriedBase(g) + v.rideLv + v.H, stackFilter: (s) => s.layers.length > g.H + v.rideLv + v.H, targets: (s) => [{ poly: stackPoly(s), from: 0 }] });
  }
  if (g.carried) {
    const level = carriedLevel(g);
    if (g.hard) {
      for (let i = 0; i < g.carried.length; i++) {
        const base = carriedBase(g) + i, low = Math.floor(base + 1e-6), high = Math.ceil(base + 1 - 1e-6);
        shapes.push({
          poly: carriedPoly(g, i), carried: true, layer: i,
          stackFilter: (s) => s.layers.length > low,
          targets: boxes(low, high),
        });
      }
    } else {
      const c = carriedCenter(g);
      shapes.push({ poly: boxPoly(c.x, c.y, f.a + g.carriedRel, g.carriedPen?.[0]), stackFilter: (s) => s.layers.length > level, carried: true, targets: boxes(level) });
    }
  }
  const blocks = (s) => s.layers.length > g.H && s.pen?.[g.H]?.barrelPart !== 'top' && g.hard && !s.forkLean; // a leaning group is on the tines, not pushed by them
  // Tines above the pallet's clearance hit its deck rather than entering the slots.
  const raised = g.hy - g.H > FORK_CLEARANCE + 1e-6;
  const tineTargets = (s) => raised ? [{ poly: boxPoly(boxPos(s, g.H).x, boxPos(s, g.H).y, s.rots[g.H], s.pen?.[g.H]), from: g.H }] : palletRunners(g, s).map((poly) => ({ poly, from: g.H }));
  for (const side of [-1, 1]) shapes.push({ ...mk(tx, side * FL.tineOff, thx, FL.tineHalf, blocks, tineTargets), tine: true });
  return shapes;
}

function catchFallingBoxes(g, S, from) {
  const count = S.layers.length - from;
  if (!g.hard || g.carried || g.lifting >= 0 || g.H !== from || g.H + count >= CEILING_LEVELS) return false;
  const c = boxPos(S, from);
  const candidate = tineGuideCandidates(g).find((x) => x.stack === S && x.level === from);
  if (candidate?.outcome !== 'lift') return false;

  liftBoxes(g, S, from);
  return true;
}

function releaseCrashBox(s) {
  if (s.fall || s.roll) return;
  if (s.pen?.[0]?.tip || s.pen?.[0]?.loose) s.crashHandled = true;
  else {
    delete s.crashGroup; delete s.crashItem; delete s.crashHandled;
  }
}

function liftBoxes(g, S, from) {
  if (from === 0) delete S.pose;
  if (from > 0) { clearReportedWonky(S.pen); shiftBump(g.root, 'splits'); }
  shiftBump(g.root, 'boxesCarried', S.layers.length - from);
  markPlayerPens(S.pen, g.truck.id, g.clock);
  if (from === 0) { delete S.crashGroup; delete S.crashItem; delete S.crashHandled; }
  markTapeNear(g, S, g.truck.id);
  for (let i = from; i < S.pen.length; i++) touchBarrel(S.pen, i);
  g.carriedOffs = S.offs.splice(from).map((o) => {
    const l = toLocal(g.fl, S.x + o.x, S.y + o.y);
    return { x: l.x - FL.carryX, y: l.y };
  });
  g.carried = S.layers.splice(from);
  g.dropH = null;
  if (g.hard) g.hy += FORK_CLEARANCE;
  g.carriedRots = S.rots.splice(from).map((r) => r - g.fl.a);
  g.carriedPen = S.pen.splice(from);
  g.carriedRel = g.carriedRots[0];
  g.carriedRest = from;
  if (!S.layers.length) g.stacks.splice(g.stacks.indexOf(S), 1);
}

// A pallet is three runners along the box's local x axis (perpendicular to its tape) with a slot for each tine between them,
// so tines only fit when driving along that axis (either way); from the sides they hit the runners.
function palletRunners(g, s, k = g.H) {
  ensure(s);
  const ang = s.rots[k], c = boxPos(s, k);
  const ux = Math.cos(ang), uy = Math.sin(ang);
  return palletRunnerDims(s.pen[k]).map(([off, hw]) => rectPoly(c.x - uy * off, c.y + ux * off, BOX_HALF_X, hw, ang));
}

// Pushing a stack off its centre turns it by the lever arm of the push (the boxes from `from` upward).
// `tip` is the pushing shape's vertex deepest into the stack, (nx, ny) the push direction, (sx, sy) how far it moved the stack.
function spinStack(s, from, tip, nx, ny, sx, sy) {
  if (s.pen?.[from]?.barrelPart === 'top') from--;
  const c = boxPos(s, from);
  const rx = tip.x - c.x, ry = tip.y - c.y;
  const raw = ((rx * ny - ry * nx) * Math.hypot(sx, sy)) / (rx * rx + ry * ry + PALLET_INERTIA * (wideBox(s.pen) ? 2.5 : 1));
  const da = Math.max(-0.01, Math.min(0.01, raw));
  s.rots = s.rots.map((r, i) => (i >= from ? r + da : r));
  if (from === 0) s.a = (s.a || 0) + da;
}

// A hard hit shoves the upper boxes of a stack further than the bottom one (they have more lever arm and nothing
// holds them), nudging them off the boxes below; settle() then drops the ones left without enough support.
const NUDGE_K = 0.06; // tiles per squared box height per tile/s of impact speed
function nudgeStack(g, s, from, dx, dy, speed) {
  if (speed < CRASH_MIN_SPEED || s.layers.length < 2 || g.clock - (s.nudgeAt ?? -1) < CRASH_COOLDOWN) return;
  s.nudgeAt = g.clock;
  ensure(s);
  const len = Math.hypot(dx, dy) || 1;
  for (let j = Math.max(1, from + 1); j < s.layers.length; j++) {
    if (s.pen[j]?.barrelPart === 'top') continue;
    const n = NUDGE_K * speed * (j - from) ** 2;
    s.offs[j].x += (dx / len) * n; s.offs[j].y += (dy / len) * n;
    if (s.pen[j]?.barrelPart === 'base' && s.pen[j + 1]?.barrelPart === 'top') s.offs[j + 1] = { ...s.offs[j] };
  }
  settle(g, s);
}

const deepest = (poly, nx, ny) => poly.reduce((t, p) => (p.x * nx + p.y * ny > t.x * nx + t.y * ny ? p : t), poly[0]);

function shiftPoly(poly, dx, dy) {
  for (const p of poly) { p.x += dx; p.y += dy; }
}

const CARRIED_TURN_MAX = 0.35; // rad a carried stack can twist on the forks away from square to them

// Turns the carried stack about its centre by the lever arm of a wall's push (tip = contact point, (m.x, m.y) = push-out normal).
function turnCarried(g, tip, m) {
  const c = carriedCenter(g);
  const rx = tip.x - c.x, ry = tip.y - c.y;
  const raw = (rx * m.y - ry * m.x) * m.depth / (rx * rx + ry * ry + PALLET_INERTIA);
  twistCarried(g, Math.max(-0.01, Math.min(0.01, raw)));
}

function twistCarried(g, da) {
  const q = Math.PI / 2, wrap = (a) => ((a + q / 2) % q + q) % q - q / 2;
  const rel0 = wrap(g.carriedRel);
  const rel = Math.max(-CARRIED_TURN_MAX, Math.min(CARRIED_TURN_MAX, rel0 + da));
  const d = rel - rel0;
  const before = g.carried.map((_, i) => {
    const o = g.carriedOffs[i] || { x: 0, y: 0 };
    return boxPoly(FL.carryX + o.x, o.y, g.carriedRots[i] ?? g.carriedRel, g.carriedPen[i]);
  });
  const after = g.carried.map((_, i) => {
    const o = g.carriedOffs[i] || { x: 0, y: 0 };
    return boxPoly(FL.carryX + o.x, o.y, (g.carriedRots[i] ?? g.carriedRel) + d, g.carriedPen[i]);
  });
  for (let i = 0; i < after.length; i++) {
    const back = Math.min(FL.front, ...before[i].map((v) => v.x));
    if (after[i].some((v) => v.x < back - 1e-9)) return;
    if (i > 0) {
      if (g.hard && supported(before, g.carriedPen, i)) {
        if (!supported(after, g.carriedPen, i)) return;
      } else if (overlapArea(after[i], after[i - 1]) < Math.min(MIN_SUPPORT * boxArea(g.carriedPen[i]), overlapArea(before[i], before[i - 1])) - 1e-9) return;
    }
  }
  g.carriedRel += d;
  g.carriedRots = g.carriedRots.map((r) => r + d);
}

const WALL_GAP = 1e-7;
const wallAtLevel = (w, level) => !w.mast || level * LEVEL_H < REPAIR_MAST_H - 1e-6;
const shapeHitsWallHeight = (g, shape, w) => wallAtLevel(w, shape.carried ? carriedBase(g) + (shape.layer || 0) : shape.tine ? (g.hard ? g.hy : g.H) : shape.wallLevel ?? 0);

function recordImpact(g, impact) {
  const prior = g.hard && g.impacts.find((p) => p.nx * impact.nx + p.ny * impact.ny > 0.999 &&
    Math.hypot(p.x - impact.x, p.y - impact.y) < 0.2);
  if (prior) prior.w = Math.max(prior.w, impact.w);
  else g.impacts.push(impact);
}

function supportedShift(polys, pens, from, dx, dy, hard = false) {
  if (from === 0) return true;
  const p = polys[from], below = polys[from - 1];
  if (hard && supported(polys, pens, from)) {
    const shifted = polys.map((poly, i) => i >= from ? poly.map((v) => ({ x: v.x + dx, y: v.y + dy })) : poly);
    return supported(shifted, pens, from);
  }
  const need = Math.min(MIN_SUPPORT * boxArea(pens[from]), overlapArea(p, below));
  return overlapArea(p.map((v) => ({ x: v.x + dx, y: v.y + dy })), below) >= need - 1e-9;
}

// Only the bottom pallet slides along the tines; upper boxes can slide across their support.
function slideCarried(g, from, m) {
  if (g.carriedPen[from]?.barrelPart === 'top') from--;
  const c = Math.cos(g.fl.a), sn = Math.sin(g.fl.a), nx = m.x * c + m.y * sn;
  let dx = nx * (m.depth + WALL_GAP), dy = (-m.x * sn + m.y * c) * (m.depth + WALL_GAP);
  if (from === 0) {
    if (nx >= -1e-6) return;
    dx = (m.depth + WALL_GAP) / nx; dy = 0;
  }
  while (g.carriedOffs.length < g.carried.length) g.carriedOffs.push({ x: 0, y: 0 });
  const local = g.carried.map((_, i) => {
    const o = g.carriedOffs[i];
    return boxPoly(FL.carryX + o.x, o.y, g.carriedRots[i] ?? g.carriedRel, g.carriedPen[i]);
  });
  const world = g.carried.map((_, i) => carriedPoly(g, i));
  const obstacles = world.map((_, i) => {
    const out = solids(g).filter((w) => wallAtLevel(w, carriedBase(g) + i)).map((w) => w.poly);
    for (const s of g.stacks) {
      const k = carriedLevel(g) + i;
      if (s.ghost?.includes(g.truck.id) || k < 0 || k >= s.layers.length) continue;
      const p = boxPos(s, k);
      out.push(boxPoly(p.x, p.y, s.rots[k], s.pen[k]));
    }
    for (const o of otherTrucks(g)) {
      if (ghostBetween(g, g.truck.id, o.truck.id) || o.liftedBy === g.truck.id) continue;
      out.push(bodyPoly(o));
      const k = carriedLevel(g) + i - carriedLevel(o);
      if (o.carried && k >= 0 && k < o.carried.length) out.push(carriedPoly(o, k));
    }
    return out.map((poly) => ({ poly, depth: sat(world[i], poly)?.depth || 0 }));
  });
  const safe = (fraction) => {
    const x = dx * fraction, y = dy * fraction;
    if (!supportedShift(local, g.carriedPen, from, x, y, g.hard)) return false;
    for (let i = from; i < local.length; i++) {
      const p = local[i].map((v) => ({ x: v.x + x, y: v.y + y }));
      const back = Math.min(...local[i].map((v) => v.x));
      if (Math.min(...p.map((v) => v.x)) < Math.min(FL.front + WALL_GAP, back) - 1e-9) return false;
      if (i === 0 && ![-1, 1].every((side) => sat(p, rectPoly((FL.tineX0 + FL.tineX1) / 2, side * FL.tineOff, (FL.tineX1 - FL.tineX0) / 2, FL.tineHalf)))) return false;
      const wp = world[i].map((v) => ({ x: v.x + x * c - y * sn, y: v.y + x * sn + y * c }));
      if (obstacles[i].some((o) => (sat(wp, o.poly)?.depth || 0) > o.depth + 1e-9)) return false;
    }
    return true;
  };
  let fraction = 1;
  if (!safe(1)) {
    let lo = 0, hi = 1;
    for (let i = 0; i < 16; i++) {
      const mid = (lo + hi) / 2;
      if (safe(mid)) lo = mid; else hi = mid;
    }
    fraction = lo;
  }
  for (let i = from; i < g.carried.length; i++) {
    g.carriedOffs[i].x += dx * fraction; g.carriedOffs[i].y += dy * fraction;
  }
}

function resolveTruckWalls(g, shapes, moveF, effects = true) {
  let changed = false;
  const hit = (poly, m, dx, dy) => {
    if (!effects) return;
    const tip = deepest(poly, -m.x, -m.y);
    g.contact = { x: tip.x, y: tip.y, nx: m.x, ny: m.y };
    if (dx || dy) {
      recordImpact(g, { x: tip.x, y: tip.y, nx: m.x, ny: m.y, w: 1 });
      const wp = g.wallPush || (g.wallPush = { x: 0, y: 0 });
      wp.x += dx; wp.y += dy;
    }
  };
  const solid = solids(g);
  for (const sh of shapes) {
    if (sh.carried) continue;
    for (const w of solid) {
      if (!shapeHitsWallHeight(g, sh, w)) continue;
      const m = sat(sh.poly, w.poly);
      if (!m) continue;
      changed = true;
      const dx = m.x * (m.depth + WALL_GAP), dy = m.y * (m.depth + WALL_GAP);
      hit(sh.poly, m, dx, dy);
      moveF(dx, dy);
      if (effects && g.carried && sh.tine) {
        if (!g.hard && Math.abs(g.fl.speed) < CRASH_MIN_SPEED) g.carriedAligning = true;
        else turnCarried(g, deepest(sh.poly, -m.x, -m.y), m);
      }
    }
  }
  for (let i = 0; i < (g.carried?.length || 0); i++) {
    for (const w of solid) {
      if (!wallAtLevel(w, carriedBase(g) + i)) continue;
      const poly = carriedPoly(g, i), m = sat(poly, w.poly);
      if (!m) continue;
      changed = true;
      slideCarried(g, i, m);
      const remaining = sat(carriedPoly(g, i), w.poly);
      const dx = remaining ? remaining.x * (remaining.depth + WALL_GAP) : 0;
      const dy = remaining ? remaining.y * (remaining.depth + WALL_GAP) : 0;
      hit(poly, m, dx, dy);
      moveF(dx, dy);
      if (effects) {
        crash(g, g.carriedPen, g, g.carriedPen.length, { kind: 'c', dx: -m.x, dy: -m.y, rots: carriedRotsWorld(g) });
        if (!g.hard && Math.abs(g.fl.speed) < CRASH_MIN_SPEED) g.carriedAligning = true;
        else turnCarried(g, deepest(poly, -m.x, -m.y), m);
      }
    }
  }
  for (const sh of shapes) if (sh.carried) sh.poly = carriedPoly(g, sh.layer || 0);
  return changed;
}

function resolveStackWalls(g, effects = true) {
  let changed = false;
  const solid = solids(g);
  for (const s of g.stacks) {
    if (s.leaving) continue;
    ensure(s);
    for (let i = 0; i < s.layers.length; i++) {
      for (const w of solid) {
        if (w.of === s || !wallAtLevel(w, i)) continue;
        const c = boxPos(s, i), r = Math.hypot(BOX_HALF_X, halfY(s.pen[i]));
        if (c.x + r < w.x || c.x - r > w.x + w.w || c.y + r < w.y || c.y - r > w.y + w.h) continue;
        const poly = boxPoly(c.x, c.y, s.rots[i], s.pen[i]), m = sat(poly, w.poly);
        if (!m) continue;
        changed = true;
        touchStack(s);
        const sp = Math.abs(g.fl.speed);
        const dx = m.x * (m.depth + WALL_GAP), dy = m.y * (m.depth + WALL_GAP);
        const from = s.pen[i]?.barrelPart === 'top' ? i - 1 : i;
        const polys = s.layers.map((_, j) => { const p = boxPos(s, j); return boxPoly(p.x, p.y, s.rots[j], s.pen[j]); });
        shiftBoxes(s, supportedShift(polys, s.pen, from, dx, dy, g.hard) ? from : 0, dx, dy);
        if (!effects) continue;
        if (!g.hard && sp < CRASH_MIN_SPEED) g.wallAligning?.add(s);
        else spinStack(s, from, deepest(poly, -m.x, -m.y), m.x, m.y, dx, dy);
        if (!g.hard && sp >= CRASH_MIN_SPEED && g.clock - (s.wallHitAt ?? -1) >= CRASH_COOLDOWN) {
          s.wallHitAt = g.clock;
          dentBoxes(s.pen, s.pen.length, { kind: 'c', dx: -m.x, dy: -m.y, rots: s.rots });
        }
      }
    }
  }
  return changed;
}

// Alignment can swing a corner into a wall after the main collision pass.
function clearWallOverlaps(g) {
  for (let it = 0; it < 8; it++) {
    const shapes = forkShapes(g);
    const moved = resolveTruckWalls(g, shapes, (dx, dy) => {
      g.fl.x += dx; g.fl.y += dy;
      for (const sh of shapes) shiftPoly(sh.poly, dx, dy);
    }, false);
    const shifted = resolveStackWalls(g, false);
    if (!moved && !shifted) break;
  }
}

// Last line of defence against tunnelling: a box pushed (or knocked) deep enough into the 3-tile outer wall can be resolved out the far side,
// so after every step any box poking outside the level rectangle is shifted back in, whatever the wall solver decided.
// The same goes for inner walls: a box whose centre travelled through a wall rectangle since the last step is put back where it was.
const crossesWall = (a, b, w) => {
  if (a.x > w.x && a.x < w.x + w.w && a.y > w.y && a.y < w.y + w.h) return false;
  let t0 = 0, t1 = 1;
  for (let axis = 0; axis < 2; axis++) {
    const o = axis ? a.y : a.x, d = (axis ? b.y : b.x) - o;
    const lo = axis ? w.y : w.x, hi = lo + (axis ? w.h : w.w);
    if (Math.abs(d) < 1e-12) { if (o <= lo || o >= hi) return false; continue; }
    let u = (lo - o) / d, v = (hi - o) / d;
    if (u > v) { const t = u; u = v; v = t; }
    t0 = Math.max(t0, u); t1 = Math.min(t1, v);
    if (t0 >= t1) return false;
  }
  return true;
};

function containStacks(g) {
  for (const s of g.stacks) {
    if (s.leaving || s.body) continue;
    ensure(s);
    const safe = s.safe;
    if (safe && safe.offs.length === s.layers.length && safe.rots.length === s.rots.length) {
      const tunnelled = s.layers.some((_, i) => {
        const a = { x: safe.x + safe.offs[i].x, y: safe.y + safe.offs[i].y }, b = boxPos(s, i);
        return g.walls.some((w) => wallAtLevel(w, i) && crossesWall(a, b, w));
      });
      if (tunnelled) {
        touchStack(s);
        s.x = safe.x; s.y = safe.y;
        s.offs = safe.offs.map((o) => ({ ...o })); s.rots = [...safe.rots];
      }
    }
    for (let i = 0; i < s.layers.length; i++) {
      const c = boxPos(s, i), r = Math.hypot(BOX_HALF_X, halfY(s.pen[i]));
      if (c.x - r >= 0 && c.x + r <= g.w && c.y - r >= 0 && c.y + r <= g.h) continue;
      const p = boxPoly(c.x, c.y, s.rots[i], s.pen[i]);
      let dx = 0, dy = 0;
      const lo = (k) => Math.min(...p.map((v) => v[k])), hi = (k) => Math.max(...p.map((v) => v[k]));
      if (lo('x') < 0) dx = -lo('x'); else if (hi('x') > g.w) dx = g.w - hi('x');
      if (lo('y') < 0) dy = -lo('y'); else if (hi('y') > g.h) dy = g.h - hi('y');
      if (!dx && !dy) continue;
      touchStack(s);
      shiftBoxes(s, s.pen[i]?.barrelPart === 'top' ? i - 1 : i, dx, dy);
    }
    // Reuse the snapshot in place: rebuilding it for every stack every tick
    // was pure allocation churn in the physics pass.
    if (safe && safe.offs.length === s.offs.length && safe.rots.length === s.rots.length) {
      safe.x = s.x; safe.y = s.y;
      for (let i = 0; i < s.offs.length; i++) { safe.offs[i].x = s.offs[i].x; safe.offs[i].y = s.offs[i].y; }
      for (let i = 0; i < s.rots.length; i++) safe.rots[i] = s.rots[i];
    } else {
      s.safe = { x: s.x, y: s.y, offs: s.offs.map((o) => ({ ...o })), rots: [...s.rots] };
    }
  }
}

function noteHardImpact(events, s, k, speed, dx, dy, kind = 's') {
  const pen = s.pen[k], old = events.get(pen);
  if (!old || speed > old.speed) events.set(pen, { owner: s, pen, speed, dx, dy, kind, rot: s.rots[k] });
}

function resolveHardTines(g, s, shapes, moveF, wf, motion, events, moving, unstable) {
  const contacts = [];
  for (const sh of shapes) {
    if (!sh.tine || !sh.stackFilter(s)) continue;
    for (const target of sh.targets(s)) {
      const m = sat(sh.poly, target.poly);
      if (m) contacts.push({ m, point: intersectionCenter(sh.poly, target.poly) });
    }
  }
  if (!contacts.length) return false;
  ensure(s);
  touchStack(s);
  if (Math.abs(g.fl.speed) > 0.05) { markPlayerPens(s.pen, g.truck.id, g.clock); markTapeNear(g, s, g.truck.id); releaseCrashBox(s); }
  touchBarrel(s.pen, g.H);
  const from = g.H, ws = 1 / ((s.layers.length - from) * boxMass(s));
  for (const { m, point } of contacts) {
    const speed = closingSpeed(motion, point || g.fl, m);
    if (speed > 1e-9) moving.add(s);
    noteHardImpact(events, s, from, speed, m.x, m.y);
  }
  const correction = contactCorrection(contacts.map(({ m }) => m));
  moveF(correction.x * wf / (wf + ws), correction.y * wf / (wf + ws));
  const sx = -correction.x * ws / (wf + ws), sy = -correction.y * ws / (wf + ws);
  shiftBoxes(s, from, sx, sy);
  for (const { m, point } of contacts) {
    const tip = point && { x: point.x + sx, y: point.y + sy };
    if (tip) spinStack(s, from, tip, -m.x, -m.y, -m.x * m.depth / contacts.length, -m.y * m.depth / contacts.length);
  }
  if (from > 0) unstable.add(s);
  return true;
}

function applyHardImpacts(g, hardImpacts) {
  const impactsByOwner = new Map();
  for (const impact of hardImpacts.values()) {
    if (impact.speed < HARD_PALLET_CRASH_MIN_SPEED) continue;
    const impacts = impactsByOwner.get(impact.owner) || [];
    impacts.push(impact);
    impactsByOwner.set(impact.owner, impacts);
  }
  for (const [owner, impacts] of impactsByOwner) {
    if (g.clock - (owner.hitAt ?? -1) < CRASH_COOLDOWN) continue;
    owner.hitAt = g.clock;
    shiftTruckBump(g.root, 'stackCrashes', g.root.trucks.indexOf(g.truck));
    const points = impacts.map(({ speed }) => Math.max(1, Math.round(Math.min(5, Math.max(1, Math.round(speed))) * HARD_PALLET_DAMAGE_FACTOR)));
    hurt(g, impacts.map(({ pen }) => pen), points, owner.x, owner.y, owner.pen.length, owner);
    for (const { pen, dx, dy, kind, rot } of impacts) dentBoxes([pen], 1, { kind, dx, dy, rots: [rot] });
  }
}

function resolveHard(g, motion) {
  const f = g.fl, starts = new WeakMap(), events = new Map(), moving = new Set(), unstable = new Set();
  const maxSpeed = Math.hypot(motion.x, motion.y) + 6 * Math.abs(motion.turn);
  const wf = 1 / FORKLIFT_MASS;
  let loadImpact = null;
  g.wallPush = null; g.contact = null; g.impacts = [];
  for (const s of g.stacks) {
    ensure(s);
    starts.set(s, s.layers.map((_, i) => boxPos(s, i)));
  }
  const moveF = (dx, dy) => { f.x += dx; f.y += dy; };
  const noteLoad = (speed, dx, dy, kind) => {
    if (!loadImpact || speed > loadImpact.speed) loadImpact = { speed, dx, dy, kind };
  };
  const wallHit = (poly, m, dx, dy) => {
    const tip = deepest(poly, -m.x, -m.y);
    g.contact = { x: tip.x, y: tip.y, nx: m.x, ny: m.y };
    if (dx || dy) {
      recordImpact(g, { x: tip.x, y: tip.y, nx: m.x, ny: m.y, w: 1 });
      const wp = g.wallPush || (g.wallPush = { x: 0, y: 0 });
      wp.x += dx; wp.y += dy;
    }
  };
  const boxAt = (s, i) => {
    const c = boxPos(s, i);
    return boxPoly(c.x, c.y, s.rots[i], s.pen[i]);
  };
  const truckPart = (o, layer) => layer == null ? bodyPoly(o.truck) : carriedPoly(o.truck, layer);
  const overlapsHeight = (sh, o, layer) => {
    return truckHeightsOverlap(g, sh.carried ? sh.layer : null, o, layer);
  };

  const collect = (iteration) => {
    const contacts = [], shapes = forkShapes(g), solid = solids(g);
    for (let i = 0; i < shapes.length; i++) {
      for (const w of solid) if (shapeHitsWallHeight(g, shapes[i], w) && sat(shapes[i].poly, w.poly)) contacts.push({ kind: 'wall', shape: i, wall: w });
    }
    for (const o of otherTrucks(g)) {
      if (Math.hypot(o.fl.x - f.x, o.fl.y - f.y) > 6 || ghostBetween(g, g.truck.id, o.truck.id) || o.truck.liftedBy === g.truck.id) continue;
      const parts = [null, ...(o.carried || []).map((_, i) => i)];
      for (let i = 0; i < shapes.length; i++) {
        const sh = shapes[i];
        if (sh.tine) continue;
        for (const layer of parts) {
          if (overlapsHeight(sh, o, layer) && sat(sh.poly, truckPart(o, layer))) contacts.push({ kind: 'truck', shape: i, other: o, layer });
        }
      }
    }
    for (const s of g.stacks) {
      if (s.body || Math.abs(s.x - f.x) > 5 || Math.abs(s.y - f.y) > 5 || s.ghost?.includes(g.truck.id)) continue;
      let tine = false;
      for (let i = 0; i < shapes.length; i++) {
        const sh = shapes[i];
        if (!sh.stackFilter || !sh.stackFilter(s)) continue;
        for (const target of sh.targets(s)) {
          const m = sat(sh.poly, target.poly);
          if (!m) continue;
          if (sh.tine) { tine = true; continue; }
          contacts.push({ kind: 'pallet', shape: i, stack: s, layer: target.from });
          if (iteration === 0 && sh.carried) {
            const speed = closingSpeed(motion, intersectionCenter(sh.poly, target.poly) || f, m);
            if (speed > 1e-9) moving.add(s);
            noteHardImpact(events, s, target.from, speed, m.x, m.y);
          }
        }
      }
      if (tine) contacts.push({ kind: 'tines', stack: s });
    }
    for (const s of g.stacks) {
      if (s.leaving || s.body) continue;
      for (let i = 0; i < s.layers.length; i++) {
        const c = boxPos(s, i), r = Math.hypot(BOX_HALF_X, halfY(s.pen[i]));
        for (const w of solid) {
          if (w.of === s || !wallAtLevel(w, i)) continue;
          if (c.x + r < w.x || c.x - r > w.x + w.w || c.y + r < w.y || c.y - r > w.y + w.h) continue;
          if (sat(boxAt(s, i), w.poly)) contacts.push({ kind: 'stackWall', stack: s, layer: i, wall: w });
        }
      }
    }
    const extents = new Map();
    for (const s of g.stacks) {
      let x = 0, y = 0;
      for (const o of s.offs) { x = Math.max(x, Math.abs(o.x)); y = Math.max(y, Math.abs(o.y)); }
      extents.set(s, { x, y, reach: reach(s) });
    }
    for (let i = 0; i < g.stacks.length; i++) for (let j = i + 1; j < g.stacks.length; j++) {
      const a = g.stacks[i], b = g.stacks[j]; if (a.body || b.body) continue; const ea = extents.get(a), eb = extents.get(b), r = ea.reach + eb.reach;
      if (Math.abs(a.x - b.x) >= r + ea.x + eb.x || Math.abs(a.y - b.y) >= r + ea.y + eb.y) continue;
      for (let k = 0; k < Math.min(a.layers.length, b.layers.length); k++) {
        const ac = boxPos(a, k), bc = boxPos(b, k);
        const rr = Math.hypot(BOX_HALF_X, halfY(a.pen[k])) + Math.hypot(BOX_HALF_X, halfY(b.pen[k]));
        if (Math.abs(ac.x - bc.x) < rr && Math.abs(ac.y - bc.y) < rr && sat(boxAt(a, k), boxAt(b, k))) {
          contacts.push({ kind: 'stacks', a, b, layer: k });
        }
      }
    }
    return contacts;
  };

  const resolveContact = (c) => {
    if (c.kind === 'wall') {
      const sh = forkShapes(g)[c.shape], poly = sh.poly, m = sat(poly, c.wall.poly);
      if (!m) return;
      if (!sh.carried) {
        const dx = m.x * (m.depth + WALL_GAP), dy = m.y * (m.depth + WALL_GAP);
        wallHit(poly, m, dx, dy); moveF(dx, dy);
        if (g.carried && sh.tine) turnCarried(g, deepest(poly, -m.x, -m.y), m);
      } else {
        slideCarried(g, sh.layer, m);
        const remaining = sat(carriedPoly(g, sh.layer), c.wall.poly);
        const dx = remaining ? remaining.x * (remaining.depth + WALL_GAP) : 0;
        const dy = remaining ? remaining.y * (remaining.depth + WALL_GAP) : 0;
        wallHit(poly, m, dx, dy); moveF(dx, dy);
        noteLoad(closingSpeed(motion, intersectionCenter(poly, c.wall.poly) || f, m), -m.x, -m.y, 'c');
        turnCarried(g, deepest(poly, -m.x, -m.y), m);
      }
    } else if (c.kind === 'truck') {
      const sh = forkShapes(g)[c.shape], o = c.other, q = truckPart(o, c.layer);
      if (!overlapsHeight(sh, o, c.layer)) return;
      const m = sat(sh.poly, q);
      if (!m) return;
      const point = sh.carried ? intersectionCenter(sh.poly, q) : null;
      const d = m.depth * 0.5005;
      moveF(m.x * d, m.y * d); o.fl.x -= m.x * d; o.fl.y -= m.y * d;
      o.slip = 1; o.fl.steerDrift = false;
      const wp = g.wallPush || (g.wallPush = { x: 0, y: 0 });
      wp.x += m.x * d; wp.y += m.y * d;
      if (sh.carried) {
        const relative = { ...motion, x: motion.x - Math.cos(o.fl.a) * o.fl.speed, y: motion.y - Math.sin(o.fl.a) * o.fl.speed };
        noteLoad(closingSpeed(relative, point || f, m), -m.x, -m.y, 'c');
      }
    } else if (c.kind === 'pallet') {
      const s = c.stack, sh = forkShapes(g)[c.shape];
      if (!sh.stackFilter(s)) return;
      const target = sh.targets(s).find((t) => t.from === c.layer);
      if (!target) return;
      const m = sat(sh.poly, target.poly);
      if (!m) return;
      const from = c.layer, ws = 1 / ((s.layers.length - from) * boxMass(s));
      touchStack(s);
      if (Math.abs(g.fl.speed) > 0.05) { markPlayerPens(s.pen, g.truck.id, g.clock); markTapeNear(g, s, g.truck.id); releaseCrashBox(s); }
      touchBarrel(s.pen, from);
      const p = boxPos(s, from), start = starts.get(s)?.[from] || p;
      const relative = { ...motion, x: motion.x - (p.x - start.x) * motion.invDt, y: motion.y - (p.y - start.y) * motion.invDt };
      const point = intersectionCenter(sh.poly, target.poly) || f;
      const driven = Math.hypot(motion.x, motion.y) + Math.abs(motion.turn) * Math.hypot(point.x - motion.x0, point.y - motion.y0);
      const speed = Math.min(driven, closingSpeed(relative, point, m));
      if (speed > 1e-9) moving.add(s);
      noteHardImpact(events, s, from, speed, m.x, m.y);
      if (sh.carried) noteLoad(speed, -m.x, -m.y, 's');
      const d = m.depth * 1.001, fx = m.x * d * wf / (wf + ws), fy = m.y * d * wf / (wf + ws);
      moveF(fx, fy); shiftPoly(sh.poly, fx, fy);
      if (Math.abs(f.speed) >= CRASH_MIN_SPEED) {
        const tip = deepest(sh.poly, -m.x, -m.y);
        recordImpact(g, { x: tip.x, y: tip.y, nx: m.x, ny: m.y, w: wf / (wf + ws) });
      }
      const sx = -m.x * d * ws / (wf + ws), sy = -m.y * d * ws / (wf + ws);
      shiftBoxes(s, from, sx, sy);
      spinStack(s, from, deepest(sh.poly, -m.x, -m.y), -m.x, -m.y, sx, sy);
      if (from > 0) unstable.add(s);
    } else if (c.kind === 'tines') {
      const shapes = forkShapes(g);
      resolveHardTines(g, c.stack, shapes, (dx, dy) => {
        moveF(dx, dy);
        for (const sh of shapes) shiftPoly(sh.poly, dx, dy);
      }, wf, motion, events, moving, unstable);
    } else if (c.kind === 'stackWall') {
      const s = c.stack, i = c.layer, poly = boxAt(s, i), m = sat(poly, c.wall.poly);
      if (!m) return;
      const p = boxPos(s, i), start = starts.get(s)?.[i] || p;
      const speed = moving.has(s) ? Math.min(maxSpeed, Math.max(0, -((p.x - start.x) * m.x + (p.y - start.y) * m.y) * motion.invDt)) : 0;
      touchStack(s); noteHardImpact(events, s, i, speed, -m.x, -m.y, 'c');
      const dx = m.x * (m.depth + WALL_GAP), dy = m.y * (m.depth + WALL_GAP);
      const from = s.pen[i]?.barrelPart === 'top' ? i - 1 : i;
      const polys = s.layers.map((_, j) => boxAt(s, j));
      shiftBoxes(s, supportedShift(polys, s.pen, from, dx, dy, true) ? from : 0, dx, dy);
      spinStack(s, from, deepest(poly, -m.x, -m.y), m.x, m.y, dx, dy);
      if (from > 0) unstable.add(s);
    } else {
      const { a, b, layer: k } = c, ac = boxPos(a, k), bc = boxPos(b, k);
      const ap = boxAt(a, k), bp = boxAt(b, k), m = sat(ap, bp);
      if (!m) return;
      const fromA = a.pen[k]?.barrelPart === 'top' ? k - 1 : k;
      const fromB = b.pen[k]?.barrelPart === 'top' ? k - 1 : k;
      const pa = starts.get(a)?.[k] || ac, pb = starts.get(b)?.[k] || bc;
      const speed = moving.has(a) || moving.has(b)
        ? Math.min(maxSpeed, Math.max(0, -((ac.x - pa.x - bc.x + pb.x) * m.x + (ac.y - pa.y - bc.y + pb.y) * m.y) * motion.invDt)) : 0;
      if (speed > 1e-9) { moving.add(a); moving.add(b); }
      touchStack(a); touchStack(b);
      noteHardImpact(events, a, k, speed, -m.x, -m.y); noteHardImpact(events, b, k, speed, m.x, m.y);
      const wa = 1 / ((a.layers.length - fromA) * boxMass(a)), wb = 1 / ((b.layers.length - fromB) * boxMass(b)), d = m.depth * 1.001;
      const ax = m.x * d * wa / (wa + wb), ay = m.y * d * wa / (wa + wb);
      const bx = -m.x * d * wb / (wa + wb), by = -m.y * d * wb / (wa + wb);
      spinStack(a, fromA, deepest(bp, m.x, m.y), m.x, m.y, ax, ay);
      spinStack(b, fromB, deepest(ap, -m.x, -m.y), -m.x, -m.y, bx, by);
      shiftBoxes(a, fromA, ax, ay); shiftBoxes(b, fromB, bx, by);
      if (fromA > 0) unstable.add(a);
      if (fromB > 0) unstable.add(b);
    }
  };

  solveContacts(collect, resolveContact);
  for (const s of unstable) if (g.stacks.includes(s)) settle(g, s);
  applyHardImpacts(g, events);
  if (loadImpact && g.carried) crash(g, g.carriedPen, g, g.carriedPen.length,
    { kind: loadImpact.kind, dx: loadImpact.dx, dy: loadImpact.dy, rots: carriedRotsWorld(g) }, loadImpact.speed);
}

// A loose pallet is shoved (and turned) by the truck body and low tines; walls stop it, and a jammed pallet then blocks the truck.
function pushPallets(g) {
  const pallets = g.stacks.filter((s) => s.pen?.[0]?.loose && !s.pen[0].loose.lift);
  if (!pallets.length) return;
  const shapes = forkShapes(g).filter((sh) => !sh.carried && !(sh.tine && g.hy > 0.2));
  for (const s of pallets) {
    for (let it = 0; it < 4; it++) {
      const l = s.pen[0].loose, hy = halfY(s.pen[0]);
      let poly = rectPoly(l.x, l.y, BOX_HALF_X, hy, l.a), moved = false;
      for (const sh of shapes) {
        const m = sat(sh.poly, poly);
        if (!m) continue;
        if (Math.abs(g.fl.speed) > 0.05) releaseCrashBox(s);
        const at = intersectionCenter(sh.poly, poly) || l, turn = ((at.x - l.x) * -m.y - (at.y - l.y) * -m.x) * m.depth * 0.8;
        const a = l.a + Math.max(-0.1, Math.min(0.1, turn)), x = l.x - m.x * (m.depth + WALL_GAP), y = l.y - m.y * (m.depth + WALL_GAP);
        for (const q of s.pen) q.loose = { ...q.loose, x, y, a };
        poly = rectPoly(x, y, BOX_HALF_X, hy, a); moved = true;
      }
      for (const w of g.walls) {
        const m = sat(poly, w.poly);
        if (!m) continue;
        const x = s.pen[0].loose.x + m.x * (m.depth + WALL_GAP), y = s.pen[0].loose.y + m.y * (m.depth + WALL_GAP);
        for (const q of s.pen) q.loose = { ...q.loose, x, y };
        poly = rectPoly(x, y, BOX_HALF_X, hy, s.pen[0].loose.a);
      }
      if (!moved) break;
    }
  }
}

function resolve(g, motion) {
  pushPallets(g);
  if (g.hard) return resolveHard(g, motion);
  const f = g.fl;
  g.wallPush = null;
  g.contact = null;
  g.impacts = [];
  for (let it = 0; it < 8; it++) {
    const shapes = forkShapes(g);
    const moveF = (dx, dy) => {
      f.x += dx; f.y += dy;
      for (const sh of shapes) shiftPoly(sh.poly, dx, dy);
    };

    resolveTruckWalls(g, shapes, moveF);

    // Other trucks are solid (body and carried stack, not their tines) unless they are ghosts to this one; each moves half the overlap.
    for (const o of otherTrucks(g)) {
      if (Math.hypot(o.fl.x - f.x, o.fl.y - f.y) > 6 || ghostBetween(g, g.truck.id, o.truck.id) || o.truck.liftedBy === g.truck.id) continue;
      const theirCarried = carriedPoly(o.truck);
      const theirs = [bodyPoly(o.truck), theirCarried].filter(Boolean).map((poly) => ({ poly, layer: poly === theirCarried ? 0 : null }));
      for (const sh of shapes) {
        if (sh.tine) continue;
        for (const part of theirs) {
          const q = part.poly;
          if (!truckHeightsOverlap(g, sh.carried ? (sh.layer ?? 0) : null, o, part.layer)) continue;
          const m = sat(sh.poly, q);
          if (!m) continue;
          const d = m.depth * 0.5005;
          moveF(m.x * d, m.y * d);
          o.fl.x -= m.x * d; o.fl.y -= m.y * d;
          o.slip = 1; o.fl.steerDrift = false;
          shiftPoly(q, -m.x * d, -m.y * d);
          const wp = g.wallPush || (g.wallPush = { x: 0, y: 0 });
          wp.x += m.x * d; wp.y += m.y * d;
          if (sh.carried) crash(g, g.carriedPen, g, g.carriedPen.length, { kind: 'c', dx: -m.x, dy: -m.y, rots: carriedRotsWorld(g) });
        }
      }
    }

    for (const s of g.stacks) {
      if (s.body || Math.abs(s.x - f.x) > 5 || Math.abs(s.y - f.y) > 5 || s.ghost?.includes(g.truck.id)) continue;
      const wf = 1 / FORKLIFT_MASS;
      for (const sh of shapes) {
        if (!sh.stackFilter || !sh.stackFilter(s)) continue;
        let m = null, from = 0, target;
        for (const t of sh.targets(s)) { m = sat(sh.poly, t.poly); if (m) { from = t.from; target = t.poly; break; } }
        if (!m) continue;
        ensure(s);
        touchStack(s);
        if (Math.abs(g.fl.speed) > 0.05) { markPlayerPens(s.pen, g.truck.id, g.clock); markTapeNear(g, s, g.truck.id); releaseCrashBox(s); }
        touchBarrel(s.pen, from);
        const ws = 1 / ((s.layers.length - from) * boxMass(s));
        if (!(f.speed > ALIGN_MIN_SPEED && f.speed < CRASH_MIN_SPEED && !sh.carried)) {
          const hit = sh.tine ? g.H : 0;
          crash(g, sh.tine ? s.pen.slice(hit, hit + 1) : s.pen, s, sh.tine ? 1 : s.pen.length,
            { kind: 's', dx: m.x, dy: m.y, rots: sh.tine ? s.rots.slice(hit, hit + 1) : s.rots });
        }
        if (sh.carried) crash(g, g.carriedPen, g, g.carriedPen.length, { kind: 's', dx: -m.x, dy: -m.y, rots: carriedRotsWorld(g) });
        if (!sh.carried && !sh.tine && f.speed > ALIGN_MIN_SPEED && f.speed < CRASH_MIN_SPEED) {
          const from = 0, to = Math.min(s.layers.length - 1, g.H + 1);
          if (from <= to) {
            const range = g.aligning?.get(s);
            g.aligning?.set(s, { from: Math.min(range?.from ?? from, from), to: Math.max(range?.to ?? to, to) });
          }
        }
        const contact = sh.tine ? intersectionCenter(sh.poly, target) : null;
        const d = m.depth * 1.001;
        moveF(m.x * d * (wf / (wf + ws)), m.y * d * (wf / (wf + ws)));
        if (!sh.tine && Math.abs(f.speed) >= CRASH_MIN_SPEED) {
          let tip = sh.poly[0];
          for (const p of sh.poly) if (p.x * m.x + p.y * m.y < tip.x * m.x + tip.y * m.y) tip = p;
          recordImpact(g, { x: tip.x, y: tip.y, nx: m.x, ny: m.y, w: wf / (wf + ws) });
        }
        const sx = -m.x * d * (ws / (wf + ws)), sy = -m.y * d * (ws / (wf + ws));
        shiftBoxes(s, from, sx, sy);
        if (sh.tine || Math.abs(f.speed) >= CRASH_MIN_SPEED) {
          const tip = contact ? { x: contact.x + sx, y: contact.y + sy } : deepest(sh.poly, -m.x, -m.y);
          spinStack(s, from, tip, -m.x, -m.y, sx, sy);
        }
        if (!sh.tine) nudgeStack(g, s, from, -m.x, -m.y, Math.abs(f.speed));
        if (from > 0) settle(g, s);
      }
    }

    resolveStackWalls(g);
    for (let i = 0; i < g.stacks.length; i++) {
      for (let j = i + 1; j < g.stacks.length; j++) {
        const a = g.stacks[i], b = g.stacks[j]; if (a.body || b.body) continue;
        const rr = reach(a) + reach(b);
        if (Math.abs(a.x - b.x) >= rr || Math.abs(a.y - b.y) >= rr) continue;
        const m = sat(stackPoly(a), stackPoly(b));
        if (!m) continue;
        ensure(a); ensure(b);
        touchStack(a); touchStack(b);
        crash(g, a.pen, a, a.pen.length, { kind: 's', dx: -m.x, dy: -m.y, rots: a.rots });
        crash(g, b.pen, b, b.pen.length, { kind: 's', dx: m.x, dy: m.y, rots: b.rots });
        const wa = 1 / (a.layers.length * boxMass(a)), wb = 1 / (b.layers.length * boxMass(b));
        const d = m.depth * 1.001;
        const ax = m.x * d * (wa / (wa + wb)), ay = m.y * d * (wa / (wa + wb));
        const bx = -m.x * d * (wb / (wa + wb)), by = -m.y * d * (wb / (wa + wb));
        const pa = stackPoly(a), pb = stackPoly(b);
        spinStack(a, 0, deepest(pb, m.x, m.y), m.x, m.y, ax, ay);
        spinStack(b, 0, deepest(pa, -m.x, -m.y), -m.x, -m.y, bx, by);
        a.x += ax; a.y += ay;
        b.x += bx; b.y += by;
        const sp = Math.abs(f.speed);
        nudgeStack(g, a, 0, m.x, m.y, sp);
        nudgeStack(g, b, 0, -m.x, -m.y, sp);
      }
    }
  }
}

// A gentle contact squares only the stack boxes reached by the pushing forklift part.
function alignStack(g, s, dt, heading = g.fl.a, from = 0, to = s.layers.length - 1) {
  const q = Math.PI / 2, step = ALIGN_RATE * dt;
  const turn = (a) => {
    const diff = ((heading - a) % q + q * 1.5) % q - q / 2; // signed distance to nearest square angle
    return Math.max(-step, Math.min(step, diff));
  };
  ensure(s);
  const topTurn = turn(s.rots[to]);
  for (let i = from; i <= to; i++) s.rots[i] += turn(s.rots[i]);
  for (let i = to + 1; i < s.rots.length; i++) s.rots[i] += topTurn;
  if (from === 0) s.a = (s.a || 0) + turn(s.a || 0);
}

// Classifies this step's wall contact for sound. `kept` is the fraction of the intended forward motion that survived
// the collision: a big loss of speed counts a bonk (g.bonks, g.bonkPower 0..1), otherwise touching a wall while
// moving sets g.scrape (speed in tiles/s, 0 when not touching).
function wallContact(g, speed, kept) {
  g.scrape = 0;
  if (!g.wallPush) return;
  const v = Math.abs(speed), lost = 1 - kept;
  if (lost > BONK_LOSS && v > BONK_MIN_SPEED) {
    if (g.clock - g.bonkAt > BONK_COOLDOWN) {
      g.bonkAt = g.clock;
      g.bonks++;
      shiftTruckBump(g.root, 'wallCrashes', g.root.trucks.indexOf(g.truck));
      g.bonkPower = Math.min(1, v * lost / 4);
    }
  } else if (v > SCRAPE_MIN_SPEED) {
    g.scrape = v;
  }
}

const SLIP_DECAY = 2.5; // per second
const SLIP_MIN_PUSH = 0.15; // tiles/s a wall must shove a driven truck back for its tyres to spin
// Tyre spin (0..1) when a wall or truck pushes back against the driver's throttle or steering.
function tireSlip(g, input, dt) {
  const wp = g.wallPush;
  const throttle = input.thr ?? (input.up ? 1 : 0) - (input.down ? 1 : 0);
  const steering = input.str ?? (input.right ? 1 : 0) - (input.left ? 1 : 0);
  if (!wp || (!throttle && !steering)) return 0;
  const push = Math.hypot(wp.x, wp.y) / dt;
  return push < SLIP_MIN_PUSH ? 0 : Math.min(1, 0.4 + push / 1.5);
}

const SPIN_K = 3; // yaw kick per unit of off-centre impact
const SKID_K = 2.7; // bounce kick away from the obstacle
const SPIN_DECAY = 3.5, SKID_DECAY = 2.2; // per second (tyre grip bleeds the motion off)
const MAX_SPIN = 2.5, MAX_SKID = 2;
const IMPACT_MIN_SPEED = 0.3;
const CENTRE_X = -0.7; // local x of the truck's centre of mass

// Hitting something off-centre while moving makes the truck pivot around the contact point (spin) and
// its tail/nose slide sideways away from the obstacle (skid); both fade quickly through tyre grip.
function impactKick(g, speed, dt) {
  const f = g.fl;
  if (!g.impacts.length) return;
  const c = toWorld(f, CENTRE_X, 0), vx = Math.cos(f.a) * speed, vy = Math.sin(f.a) * speed;
  for (const im of g.impacts) {
    const vn = -(vx * im.nx + vy * im.ny);
    if (vn < IMPACT_MIN_SPEED) continue;
    const arm = (im.x - c.x) * im.ny - (im.y - c.y) * im.nx;
    f.spin = clamp((f.spin || 0) + arm * vn * im.w * SPIN_K * dt, -MAX_SPIN, MAX_SPIN);
    f.sx = clamp((f.sx || 0) + im.nx * vn * im.w * SKID_K * dt, -MAX_SKID, MAX_SKID);
    f.sy = clamp((f.sy || 0) + im.ny * vn * im.w * SKID_K * dt, -MAX_SKID, MAX_SKID);
  }
}

function skidStep(f, dt, steering) {
  if (!f.spin && !f.sx && !f.sy) return;
  f.a += (f.spin || 0) * dt;
  f.x += (f.sx || 0) * dt;
  f.y += (f.sy || 0) * dt;
  f.spin = (f.spin || 0) * Math.exp(-SPIN_DECAY * dt);
  f.sx = (f.sx || 0) * Math.exp(-SKID_DECAY * dt); f.sy = (f.sy || 0) * Math.exp(-SKID_DECAY * dt);
  // keeps saved states compact; small values snap to 0 (rounding alone would freeze them, as one step's decay is below the rounding)
  const q = (v, min = 0.03) => (Math.abs(v) < min ? 0 : Math.round(v * 1e3) / 1e3);
  f.spin = q(f.spin); f.sx = q(f.sx, steering ? 0.0005 : 0.03); f.sy = q(f.sy, steering ? 0.0005 : 0.03);
}

function steeringSkid(f, steerInput, height, dt) {
  const limit = topSpeed(height, f.speed < 0);
  if (Math.abs(f.speed) < limit * 0.98 || Math.abs(steerInput) < 0.95
    || Math.abs(f.steer) < maxSteerFor(f.speed) * 0.95 || f.steer * steerInput <= 0) return false;
  const speed = Math.abs(f.speed) / limit * topSpeed(0);
  const force = speed * speed * Math.tan(f.steer) / FL.L;
  const side = -Math.sign(force) * Math.max(0, Math.abs(force) - 1.4) * 0.4 * dt;
  if (!side) return;
  f.sx = clamp((f.sx || 0) - Math.sin(f.a) * side, -MAX_SKID, MAX_SKID);
  f.sy = clamp((f.sy || 0) + Math.cos(f.a) * side, -MAX_SKID, MAX_SKID);
  return true;
}

function sidewaysSlip(f) {
  const sideways = Math.abs(-(f.sx || 0) * Math.sin(f.a) + (f.sy || 0) * Math.cos(f.a));
  return clamp((sideways - 0.15) / 0.9, 0, 1);
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// The stack that appears in the fork gauge (tines in front of it): if it carries the inspector's "!" (see flaggedStacks), the picture the
// inspector took of it is shown again (`g.forkPhoto`, picked up by main.js).
function watchForkedStack(g) {
  const inArea = (area, x, y) => !!area && x >= area.x && x <= area.x + area.w && y >= area.y && y <= area.y + area.h;
  // Once a flagged stack's photo has been shown, remember which boxes it was
  // of (`forkPhotoHolds`, by pen identity): splitting the stack ends its
  // flagged state (neither half fills the zone, and it counts as touched),
  // so without this the card could never come back for either half. A hold
  // lasts until the inspector takes a newer photo of that zone (undoing the
  // zone deletes the stored photo, so a missing one does not end the hold).
  const holdFor = (s) => s && (g.forkPhotoHolds || []).find((h) => (!g.inspections.photos?.[h.key] || g.inspections.photos[h.key] === h.photo)
    && inArea(h.area, s.x, s.y) && s.pen?.some((p) => h.pens.has(p)));
  // A shown fork photo stays up while the stack is nudged or lifted within
  // its drop zone area; carrying it out of the area dismisses it.
  if (g.forkPhoto && g.carried) {
    const c = toWorld(g.fl, FL.carryX, 0);
    if (!inArea(g.forkPhoto.area, c.x, c.y)) g.forkPhoto = null;
  }
  // Forks anywhere in the stack count, not only at the current fork height:
  // raising/lowering through the stack keeps (and shows) the photo.
  let S = null;
  if (!g.carried) {
    const f = g.fl;
    let bd = Infinity;
    for (const s of g.stacks) {
      ensure(s);
      for (let i = 0; i < s.layers.length; i++) {
        const c = boxPos(s, i), l = toLocal(f, c.x, c.y);
        const dx = Math.abs(l.x - FL.carryX), dy = Math.abs(l.y);
        if (dx < 0.55 && dy < (s.pen?.[i]?.wide ? 0.6 : 0.5) && dx + dy < bd) { S = s; bd = dx + dy; }
      }
    }
  }
  // Forks out of it (or into an unrelated stack) and not carrying it: the
  // adjustment is over. Either half of a split stack still counts.
  if (g.forkPhoto && !g.carried && holdFor(S)?.photo !== g.forkPhoto.photo) g.forkPhoto = null;
  if (S === g.forkStack) return;
  g.forkStack = S;
  if (!S) return;
  const hold = holdFor(S);
  if (hold) {
    if (g.forkPhoto?.photo !== hold.photo) g.forkPhoto = { photo: hold.photo, area: hold.area, stack: S };
    return;
  }
  const f = flaggedStacks(g).find((q) => q.x === S.x && q.y === S.y);
  const ph = f && g.inspections.photos?.[f.key];
  if (ph) {
    const area = (g.areas || []).find((a) => f.zone.x >= a.x && f.zone.x < a.x + a.w && f.zone.y >= a.y && f.zone.y < a.y + a.h)
      || { x: f.zone.x - 0.5, y: f.zone.y - 0.5, w: 1, h: 1 };
    g.forkPhotoHolds = [...(g.forkPhotoHolds || []).filter((h) => h.key !== f.key),
      { photo: ph, area, key: f.key, pens: new Set(S.pen) }];
    g.forkPhoto = { photo: ph, area, stack: S };
  }
}

// Inspection-photo recall: approaching a photographed stack with empty forks
// re-shows the inspector's last picture of it. The memory lives in
// `inspections.recall` (keyed by drop point, like `inspections.photos`), so
// it syncs to guests and survives a save; the host maintains it here and
// every client computes its own trigger with recallPhotoFor. A picture is
// remembered until the stack's composition changes (split, merged, rebuilt —
// by anyone), the inspector photographs it again (the new picture replaces
// it), the whole stack leaves its drop area, or an area photo covers it.
// Damage or a poke does not forget it: the old picture stays honest-old
// until the re-inspection picture arrives. `inspections.photos` cannot
// serve as the memory: pendingZones deletes it the moment the stack is
// touched.
const inRect = (r, x, y) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
const sameLayers = (a, b) => a.length === b.length && a.every((c, i) => c === b[i]);

function maintainPhotoRecall(g) {
  const insp = g.inspections;
  if (!insp) return;
  const recall = insp.recall ||= {};
  // An area photo forgets the member stacks' pictures (it is only taken
  // when nothing can be improved). Only a newly taken one clears: a stack
  // re-photographed after an area photo keeps its picture, and area photos
  // restored from a save or snapshot are not news.
  const seenArea = g.recallAreaSeen ||= new Map(Object.entries(insp.areaPhotos || {}));
  for (const [key, photo] of Object.entries(insp.areaPhotos || {})) {
    if (seenArea.get(key) === photo) continue;
    seenArea.set(key, photo);
    const area = (g.areas || []).find((a) => areaMarkKey(a) === key);
    if (area) for (const z of zonesInArea(g, area)) delete recall[inspectionKey(z)];
  }
  // A fresh stack picture (first photo or re-inspection) replaces the memory.
  for (const [key, photo] of Object.entries(insp.photos || {})) {
    if (photo?.ok) { delete recall[key]; continue; } // perfect: shown, then forgotten, never recalled
    if (recall[key]?.photo === photo) continue;
    const zone = g.zones.find((z) => inspectionKey(z) === key);
    if (!zone) continue;
    // The stack may already have been poked out of zone-filling position in
    // the tick since the picture; fall back to the nearest stack matching it.
    const stack = stackForZone(g, zone)
      || g.stacks.filter((s) => sameLayers(s.layers, photo.layers || []))
        .sort((a, b) => Math.hypot(a.x - zone.x, a.y - zone.y) - Math.hypot(b.x - zone.x, b.y - zone.y))[0];
    if (!stack) continue;
    const area = (g.areas || []).find((a) => zone.x >= a.x && zone.x < a.x + a.w && zone.y >= a.y && zone.y < a.y + a.h)
      || { x: zone.x - 0.5, y: zone.y - 0.5, w: 1, h: 1 };
    recall[key] = { key, photo, layers: [...stack.layers], x: stack.x, y: stack.y, area: { x: area.x, y: area.y, w: area.w, h: area.h } };
  }
  // Forget a picture whose stack no longer exists whole inside its drop
  // area: split or rebuilt (no stack with the same layers), carried or
  // pushed out of the area. While a truck carries it whole inside the area
  // the memory survives; the fork-photo rules govern the card meanwhile.
  for (const [key, entry] of Object.entries(recall)) {
    let best = null, bd = Infinity;
    for (const s of g.stacks) {
      if (!sameLayers(s.layers, entry.layers) || !inRect(entry.area, s.x, s.y)) continue;
      const d = Math.hypot(s.x - entry.x, s.y - entry.y);
      if (d < bd) { best = s; bd = d; }
    }
    if (!best) {
      for (const t of g.trucks) {
        if (t.gone || !t.carried || !sameLayers(t.carried, entry.layers)) continue;
        const c = carriedCenter(t);
        if (inRect(entry.area, c.x, c.y)) { best = c; break; }
      }
    }
    if (!best) delete recall[key];
    else { entry.x = best.x; entry.y = best.y; }
  }
}

// The remembered picture to show the local player right now, or null: empty
// forks and the governing (tallest) stack in the roof display's sensor zone
// is a photographed stack still remembered. No fall-through to a lower
// photographed stack — the roof digit and the card name the same stack.
// Driving away only hides the card; the memory lasts per maintainPhotoRecall.
export function recallPhotoFor(g) {
  if (g.carried) return null;
  const s = sensorStack(g);
  if (!s) return null;
  for (const entry of Object.values(g.inspections?.recall || {})) {
    if (sameLayers(s.layers, entry.layers) && inRect(entry.area, s.x, s.y)
      && Math.hypot(s.x - entry.x, s.y - entry.y) < 0.6) return entry;
  }
  return null;
}

// Steps the game. `input` drives the local truck; the other trucks use their `input` field (set by the host from the network).
export function update(g, input, dt) {
  // Per-bot timing for slowdown reports accumulates over the whole tick:
  // hard mode splits a 60 Hz tick into two 120 Hz substeps, and resetting
  // per substep would report only the second half.
  g.root.botTickMs = {};
  if (g.hard && dt > 1 / 120 + 1e-9) {
    const steps = Math.ceil(dt * 120);
    for (let i = 0; i < steps; i++) updateStep(g, input, dt / steps);
    return;
  }
  updateStep(g, input, dt);
}

// A toppled barrel rolls on after landing, slowing down until it stops or meets a wall or another stack.
function stepRoll(g, s, dt) {
  const v = Math.hypot(s.roll.vx, s.roll.vy), k = Math.max(0, v - ROLL_DECEL * dt) / (v || 1);
  s.roll.vx *= k; s.roll.vy *= k;
  if (v < 0.05 || k === 0) { delete s.roll; return; }
  const nx = s.x + s.roll.vx * dt, ny = s.y + s.roll.vy * dt, poly = boxPoly(nx, ny, s.rots[0], s.pen[0]);
  const blocked = poly.some((p) => p.x < 0 || p.x > g.w || p.y < 0 || p.y > g.h) || g.walls.some((w) => sat(poly, w.poly)) ||
    g.stacks.some((o) => o !== s && sat(poly, boxPoly(o.x, o.y, o.rots[0], o.pen?.[0])));
  if (blocked) delete s.roll; else { s.x = nx; s.y = ny; }
}

function updateStep(g, input, dt) {
  const root = g.root;
  root.clock += dt;
  beginRouteTick(root);
  if (root.cargoLandings?.length) root.cargoLandings = root.cargoLandings.filter((event) => root.clock - event.t < 1);
  stepBotExplosions(root);
  for (const s of root.stacks) {
    if (s.fall && !s.body && root.clock - s.fall.t0 >= FALL_TIME) delete s.fall;
    if (s.jolt != null && root.clock - s.jolt >= JOLT_TIME) delete s.jolt;
    if (s.roll) stepRoll(root, s, dt);
  }
  for (const event of root.cargoLandings || []) if (root.clock - dt < event.t && event.follow) {
    event.x = event.follow.stack.x + event.follow.dx;
    event.y = event.follow.stack.y + event.follow.dy;
  }
  if (root.hits) root.hits = root.hits.filter((h) => root.clock - h.t < hitLife(h));
  // Bot positions before anything moves them this tick, for the solved
  // door salute below (every truck/bot doorway crossing salutes).
  const doorBotStarts = new Map(bots(root).map((b) => [b,
    { x: b.x, y: b.y, show: b.show, floorTile: !!b.floorTile, routeFailed: !!b.routeFailed }]));
  const truckMoves = [];
  root.trucks.forEach((t, i) => {
    if (t.gone) return;
    const previousSpeed = t.fl.speed;
    const prevCentre = toWorld(t.fl, (FL.back + FL.front) / 2, 0);
    stepTruck(truckView(root, i), i === root.self && input != null ? input : t.input, dt);
    const centre = toWorld(t.fl, (FL.back + FL.front) / 2, 0);
    truckMoves.push({ id: `truck:${t.id ?? i}`, kind: 'truck', prev: prevCentre, pos: centre,
      vel: { x: (centre.x - prevCentre.x) / dt, y: (centre.y - prevCentre.y) / dt } });
    noteWrongWay(root, i, prevCentre, centre, dt);
    recordTruckMotion(t, previousSpeed, root.clock, dt);
    const speed = t.fl.speed;
    if (Math.abs(speed) > 0.05) {
      shiftTruckBump(root, 'driveSecs', i, dt);
      shiftTruckBump(root, 'truckTiles', i, Math.abs(speed) * dt);
      if (speed < -0.05) {
        shiftTruckBump(root, 'reverseSecs', i, dt);
        shiftTruckBump(root, 'reverseTiles', i, Math.abs(speed) * dt);
        if (root.parking && Math.hypot(t.fl.x - root.parking.x, t.fl.y - root.parking.y) < 1.2) {
          ensureShift(root).parkedReverse[i] = 1;
        }
      }
    }
  });
  stepFalling(root, dt);
  // Bots run over: truck/body contact while moving, latched per episode.
  bots(root).forEach((bot, bi) => {
    const kind = botKindForKey(botKey(root, bot));
    if (!kind) return;
    root.trucks.forEach((t, i) => {
      const active = !t.gone && bot.show === 1 && !bot.floorTile && Math.abs(t.fl.speed) > 0.15
        && circlesOf(t, botHeight(root, bot)).some((c) => Math.hypot(bot.x - c.x, bot.y - c.y) < c.r + BOT_R);
      if (noteShiftContact(root, `runover:${i}:${bi}`, active)) shiftKindBump(root, 'runOver', kind);
    });
  });
  if (root.trucks.length > 1) root.trucks.forEach((t, i) => {
    if (!t.gone && t.liftedBy < 0) clearWallOverlaps(truckView(root, i));
  });
  stepCompanions(root);
  stepSkidMarks(root);
  stepConeCollisions(root);
  stepOil(root, dt);
  if (!root.truck.gone) watchForkedStack(root);
  maintainPhotoRecall(root);
  stepRepair(root, dt, root.trucks.flatMap((t, i) => (t.gone ? [] : [truckView(root, i).fl])));
  stepBotImpacts(root);
  scaleCleaners(root, root.zones.length > 0 && isSolved(root));
  const botStarts = new Map(bots(root).map((b) => [b, { x: b.x, y: b.y, show: b.show }]));
  const timedBot = (name, fn) => { const t = performance.now(); fn(); root.botTickMs[name] = Math.round(((root.botTickMs[name] || 0) + performance.now() - t) * 10) / 10; };
  timedBot('cleaner', () => {
    stepBot(root, dt, OIL_DROP_AREA);
    for (const bot of root.extraCleaners || []) stepBot(root, dt, OIL_DROP_AREA, bot);
  });
  const doneZones = root.zones.filter((z) => zoneDone(root, z));
  const stackAt = (z) => stackForZone(root, z);
  const wonky = (s, z) => {
    refreshPlacement(root, s, z);
    return s.pen.some((p) => placementLoss(root, p) > 0);
  };
  const tapeShapes = [], tapeSources = [];
  if (root.tapes?.length) {
    for (const [i, t] of root.trucks.entries()) {
      if (t.gone) continue;
      const v = truckView(root, i);
      const shapes = forkShapes(v).map((s) => s.poly);
      tapeShapes.push(...shapes); tapeSources.push(...shapes.map(() => t.id));
      for (let j = 0; j < (t.carried?.length || 0); j++) { tapeShapes.push(carriedPoly(t, j)); tapeSources.push(t.id); }
    }
    for (const s of root.stacks) for (let i = 0; i < s.layers.length; i++) {
      const p = boxPos(s, i);
      tapeShapes.push(boxPoly(p.x, p.y, s.rots[i], s.pen[i]));
      tapeSources.push(playerOf(s.pen)?.id ?? null);
    }
  }
  stepTapeCollisions(root, tapeShapes, tapeSources);
  timedBot('inspector', () => stepInspector(root, dt, doneZones, stackAt, wonky));
  timedBot('coneBot', () => stepConeBot(root, dt, doneZones, stackAt));
  timedBot('tapeBot', () => stepTapeBot(root, dt, doneZones, stackAt, wonky, tapeShapes));
  // Fireworks continue while the level is solved and nobody has parked
  // yet (the drive home); parking or winning ends the show. Endless has
  // no parking finish, so it gets the initial rounds only.
  stepTapeFireworks(root, stackAt, {
    continuation: !root.endless && root.status === 'play' && isSolved(root) && !isFinished(root),
    terminal: root.status === 'won' || (!root.endless && isFinished(root)),
  });
  timedBot('fixBot', () => stepFixBot(root, dt));
  timedBot('sorterBot', () => stepSorterBot(root, dt));
  // Solved door salute: every truck or bot doorway crossing pre-fires
  // beacon fireworks so they burst between the beacons (doorbeacons.js),
  // once the tape gate arms them — initial tape rounds burst, every
  // area tape-complete and currently photographed. Unsolving or a
  // broken tape disarms and cancels queued rockets. Bots count only
  // when fully out at both ends of the tick, so hatch/respawn
  // teleports never salute.
  const botMoves = bots(root).flatMap((b) => {
    const start = doorBotStarts.get(b);
    if (!start || start.show !== 1 || b.show !== 1 || start.floorTile || b.floorTile
      || start.routeFailed || b.routeFailed) return [];
    return [{ id: `bot:${botKey(root, b)}:${b.serialNo ?? ''}`, kind: 'bot',
      prev: { x: start.x, y: start.y }, pos: { x: b.x, y: b.y },
      vel: { x: (b.x - start.x) / dt, y: (b.y - start.y) / dt } }];
  });
  stepDoorFireworks(root, [...truckMoves, ...botMoves],
    !root.endless && root.status === 'play' && isSolved(root) && !isFinished(root)
      && tapeFireworksArmed(root, stackAt));
  root.botPlanKeys = { cleaner: root.bot?.planKey, inspector: root.inspector?.planKey, coneBot: root.coneBot?.planKey, tapeBot: root.tapeBot?.planKey, fixBot: root.fixBot?.planKey, sorterBot: root.sorterBot?.planKey };
  if (root.inspector?.show === 1 && botStarts.get(root.inspector)?.show === 1) {
    const start = botStarts.get(root.inspector);
    shiftBump(root, 'inspectorTiles', Math.hypot(root.inspector.x - start.x, root.inspector.y - start.y));
  }
  for (const b of bots(root)) {
    const hopAge = root.clock - (b.greetAt ?? -1e9);
    b.hopZ = hopAge >= 0 && hopAge < 0.35 ? 0.09 * Math.sin(Math.PI * hopAge / 0.35) : 0;
    const start = botStarts.get(b);
    const speed = dt > 0 && start?.show === 1 && b.show === 1 ? Math.hypot(b.x - start.x, b.y - start.y) / dt : 0;
    updateMotionSpeed(b, speed, dt);
  }
  updateGhosts(root);
  if (root.status === 'play' && root.started) root.time += dt; // the level timer runs from the first move
  // The scored time stops when the last box/barrel lands, so photos can be
  // studied and the truck parked without a time penalty. A later poke that
  // forces reinspection (touched stack or changed signature in a filled
  // zone) moves the scored time to that poke; unsolving resumes it.
  if (!root.endless && root.status === 'play') {
    const sigs = root.zones.map((z) => { const st = stackForZone(root, z); return st ? [stackSig(st), !!st.touched] : ['', false]; });
    // A poke is a filled-zone stack becoming touched or changing while touched;
    // the inspector clearing `touched` after a photo is not a poke.
    const poked = root.scoreSigs && sigs.some(([sig, touched], i) => touched && (!root.scoreSigs[i][1] || sig !== root.scoreSigs[i][0]));
    if (!isSolved(root) || poked || !root.scoreSigs) { root.scoreTime = root.time; snapshotScoreOil(root); }
    else if (!root.scoreOil) snapshotScoreOil(root); // a save from before oil locking: lock at load
    root.scoreSigs = sigs;
  }
  scorePopups(root);
  if (root.status === 'play' && !root.endless && isFinished(root)) root.status = 'won';
  endRouteTick(root);
}

export function stepSkidMarks(g) {
  for (const t of g.trucks) {
    if (t.gone || t.liftedBy >= 0 || t.perchZ > 0 || t.slip <= 0.05) continue;
    if (g.clock - (t.skidAt ?? -Infinity) < 0.12) continue;
    t.skidAt = g.clock;
    wheelPoints(t.fl).forEach((p, i) => {
      if (p.x < 0 || p.y < 0 || p.x > g.w || p.y > g.h) return;
      if (g.skidMarks.some((m) => Math.hypot(m.x - p.x, m.y - p.y) < 0.2)) return;
      g.skidMarks.push({ id: `skid:${t.id}:${i}:${g.clock}`, x: p.x, y: p.y, a: t.fl.a, left: 1, sourceTruck: t.id });
      shiftBump(g, 'skidTiles', Math.abs(t.fl.speed) * 0.12 / 4); // one mark per wheel per 0.12 s
    });
  }
}

// Honking sends out a shockwave from the truck's nose: every stack within WAVE_RADIUS (including the ones on any
// truck's forks) gets a "jump scare": the boxes shift and turn a little for real (`wiggleBoxes`) while the stack hops
// for a moment (`jolt` = clock of the honk, drawing only). The wiggle is bounded so that a box never leaves the box below.
const WAVE_RADIUS = 3.5, WAVE_COOLDOWN = 0.4, JOLT_TIME = 0.35;
const WIGGLE_MOVE = 0.05, WIGGLE_TURN = 0.06, WIGGLE_MAX_OFF = 0.12, WIGGLE_MAX_TURN = 0.12, WIGGLE_BOTTOM = 0.03, WIGGLE_SUPPORT = 0.8;
const noise = (i, k) => { const v = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453; return 2 * (v - Math.floor(v)) - 1; };

// Randomly shifts and turns boxes 1.. of a stack given as arrays (`offs` relative to any common origin, `rots` angles),
// keeping every box within WIGGLE_MAX_OFF / WIGGLE_MAX_TURN of the one below and on at least WIGGLE_SUPPORT of its
// area; if the result would break that the stack is left as it was.
function wiggleBoxes(offs, rots, pens, seed, k) {
  const o0 = offs.map((o) => ({ ...o })), r0 = rots.slice();
  for (let j = 1; j < offs.length; j++) {
    offs[j].x += WIGGLE_MOVE * k * noise(j, seed + 1); offs[j].y += WIGGLE_MOVE * k * noise(j, seed + 2);
    rots[j] += WIGGLE_TURN * k * noise(j, seed + 3);
    const dx = offs[j].x - offs[j - 1].x, dy = offs[j].y - offs[j - 1].y, m = Math.hypot(dx, dy);
    if (m > WIGGLE_MAX_OFF) { offs[j].x = offs[j - 1].x + (dx / m) * WIGGLE_MAX_OFF; offs[j].y = offs[j - 1].y + (dy / m) * WIGGLE_MAX_OFF; }
    rots[j] = rots[j - 1] + Math.max(-WIGGLE_MAX_TURN, Math.min(WIGGLE_MAX_TURN, rots[j] - rots[j - 1]));
  }
  for (let j = 1; j < offs.length; j++) {
    const a = boxPoly(offs[j].x, offs[j].y, rots[j], pens[j]), b = boxPoly(offs[j - 1].x, offs[j - 1].y, rots[j - 1], pens[j - 1]);
    if (overlapArea(a, b) < WIGGLE_SUPPORT * boxArea(pens[j])) { offs.forEach((o, i) => Object.assign(o, o0[i])); rots.splice(0, rots.length, ...r0); return; }
  }
}

function keepBarrelsRigid(pens, offs, rots) {
  for (let i = 0; i + 1 < pens.length; i++) {
    if (pens[i]?.barrelPart !== 'base' || pens[i + 1]?.barrelPart !== 'top') continue;
    offs[i + 1] = { ...offs[i] };
    rots[i + 1] = rots[i];
  }
}

function hornWave(root, t) {
  const o = toWorld(t.fl, 0.6, 0), seed = Math.round(root.clock * 1000);
  root.stacks.forEach((s, n) => {
    const d = Math.hypot(s.x - o.x, s.y - o.y);
    if (d >= WAVE_RADIUS) return;
    s.jolt = root.clock;
    ensure(s);
    touchStack(s);
    markPlayerPens(s.pen, t.id, root.clock);
    markTapeNear(root, s, t.id);
    s.x += WIGGLE_BOTTOM * noise(n, seed + 4); s.y += WIGGLE_BOTTOM * noise(n, seed + 5);
    const da = WIGGLE_BOTTOM * noise(n, seed + 6);
    s.rots[0] += da; s.a = (s.a || 0) + da;
    wiggleBoxes(s.offs, s.rots, s.pen, seed + n * 7, 1);
    keepBarrelsRigid(s.pen, s.offs, s.rots);
  });
  for (const u of root.trucks) {
    if (u.gone || !u.carried) continue;
    const c = carriedCenter(u);
    if (Math.hypot(c.x - o.x, c.y - o.y) >= WAVE_RADIUS) continue;
    u.jolt = root.clock;
    while (u.carriedOffs.length < u.carried.length) u.carriedOffs.push({ x: 0, y: 0 });
    while (u.carriedRots.length < u.carried.length) u.carriedRots.push(u.carriedRel);
    wiggleBoxes(u.carriedOffs, u.carriedRots, u.carriedPen, seed + u.id * 11, 1);
    keepBarrelsRigid(u.carriedPen, u.carriedOffs, u.carriedRots);
  }
}

function wheelOilGrip(g, x, side) {
  const p = toWorld(g.fl, x, side * (FL.halfW - 0.08));
  return (g.oil || []).some((spill) => Math.hypot(p.x - spill.x, p.y - spill.y) <= spill.r + 0.18) ? 0.3 : 1;
}

function axleOilGrip(g, x) {
  const left = wheelOilGrip(g, x, -1), right = wheelOilGrip(g, x, 1);
  return { grip: (left + right) / 2, imbalance: right - left };
}

function oilDrift(f, rear, dt) {
  const slip = 1 - rear.grip, speed = Math.abs(f.speed);
  if (!slip || speed < 0.25) return;
  const turn = f.speed * f.steer, turnSlip = slip * Math.min(1, Math.abs(turn) / 0.6);
  const yaw = -rear.imbalance * speed * 1.4 + Math.sign(turn) * turnSlip * speed * 2.2;
  f.spin = clamp((f.spin || 0) + yaw * dt, -MAX_SPIN, MAX_SPIN);
  const side = -Math.sign(turn) * turnSlip * Math.min(speed, 3) * 5 * dt;
  f.sx = clamp((f.sx || 0) - Math.sin(f.a) * side, -MAX_SKID, MAX_SKID);
  f.sy = clamp((f.sy || 0) + Math.cos(f.a) * side, -MAX_SKID, MAX_SKID);
}

const OIL_FULL_R = 1.15;
export const OIL_DROP_AREA = OIL_FULL_R ** 2 / OIL_DROPS;

function oilTouchesDrain(root, oil) {
  const half = OIL_DRAIN_SIZE / 2;
  const touches = (x, y, h) => Math.hypot(Math.max(Math.abs(oil.x - x) - h, 0), Math.max(Math.abs(oil.y - y) - h, 0)) <= oil.r;
  // Barrel drop zones and the repair station both have a drain grate: a
  // leaking barrel standing there drips into the grate, not onto the floor.
  // The sorter workplace deliberately has none.
  return (root.zones || []).some((z) => z.color === BARREL_COLOR && touches(z.x, z.y, half))
    || (!!root.repair && touches(root.repair.x, root.repair.y, REPAIR_GRATE_HALF));
}
export const REPAIR_GRATE_HALF = 0.7;

function dropOil(root, barrel) {
  const spill = { id: `${barrel.id}:${barrel.base.oilDropped}`, x: barrel.x, y: barrel.y, r: Math.sqrt(OIL_DROP_AREA), drops: 1, sourceTruck: barrel.base.sourceTruck ?? null };
  if (oilTouchesDrain(root, spill)) return false;
  // Radius squared measures area, so merging conserves oil volume.
  for (let i = 0; i < root.oil.length;) {
    const other = root.oil[i];
    if (Math.hypot(spill.x - other.x, spill.y - other.y) > spill.r + other.r) { i++; continue; }
    const a = spill.r ** 2, b = other.r ** 2;
    spill.x = (spill.x * a + other.x * b) / (a + b);
    spill.y = (spill.y * a + other.y * b) / (a + b);
    spill.r = Math.sqrt(a + b);
    spill.drops += other.drops ?? b / OIL_DROP_AREA;
    if (spill.sourceTruck !== (other.sourceTruck ?? null)) spill.sourceTruck = null;
    root.oil.splice(i, 1);
    i = 0;
  }
  if (oilTouchesDrain(root, spill)) return false;
  root.oil.push(spill);
  return true;
}

function stepOil(root, dt) {
  const barrels = [];
  const add = (pens, position) => {
    for (let i = 0; i + 1 < pens.length; i++) {
      const base = pens[i];
      if (base?.barrelPart !== 'base' || pens[i + 1]?.barrelPart !== 'top' || !base.barrelId) continue;
      const damage = Math.min(100, (base.crash || 0) + (pens[i + 1].crash || 0));
      if (damage > 0) barrels.push({ id: base.barrelId, base, damage, ...position(i) });
      i++;
    }
  };
  for (const s of root.stacks) {
    ensure(s);
    add(s.pen, (i) => boxPos(s, i));
  }
  for (const t of root.trucks) {
    if (!t.carried) continue;
    add(t.carriedPen || [], (i) => {
      const o = t.carriedOffs?.[i] || { x: 0, y: 0 };
      return toWorld(t.fl, FL.carryX + o.x, o.y);
    });
  }
  root.oil ||= [];
  for (let i = root.oil.length - 1; i >= 0; i--) {
    if (oilTouchesDrain(root, root.oil[i])) root.oil.splice(i, 1);
  }
  if (!barrels.length) return;
  for (const barrel of barrels) {
    const base = barrel.base;
    base.oilDropped ??= 0;
    if (base.oilDropped >= OIL_DROPS) continue;
    base.oilFraction = (base.oilFraction || 0) + barrel.damage * dt / 10;
    const wasDry = base.oilDropped === 0;
    while (base.oilFraction >= 1 - 1e-9 && base.oilDropped < OIL_DROPS) {
      base.oilFraction = Math.max(0, base.oilFraction - 1);
      base.oilDropped++;
      shiftBump(root, 'oilLostDrops');
      if (dropOil(root, barrel)) shiftBump(root, 'oilSpilledDrops');
    }
    if (wasDry && base.oilDropped > 0) shiftBump(root, 'barrelsLeaked');
    if (base.oilDropped === OIL_DROPS) base.oilFraction = 0;
  }
}

// Extra height (box heights, whole stack) `clock - t0` seconds after a jolt, or 0.
const joltHop = (clock, t0) => { const p = t0 == null ? 1 : (clock - t0) / JOLT_TIME; return p >= 0 && p < 1 ? 0.12 * Math.sin(Math.PI * p) : 0; };
export const carriedJoltZ = (g) => (g.carried ? joltHop(g.root.clock, g.truck.jolt) : 0);

export function stepDrawForks(g, dt) {
  const target = g.hy + (!g.hard && g.carried ? FORK_CLEARANCE : 0);
  g.hf += Math.max(-6 * dt, Math.min(6 * dt, target - g.hf));
  if (g.carriedRest && g.hf >= g.carriedRest + FORK_CLEARANCE - 1e-6) g.carriedRest = 0;
  else if (g.carriedRest && forkHeight(g) < g.carriedRest) g.carriedRest = Math.max(forkHeight(g), g.carriedRest - 6 * dt);
}

function stepTruck(g, input, dt) {
  const f = g.fl;
  const hornOn = !!input.horn;
  if (hornOn && !g.horn) hornGreeting(g.root, g.truck); // same room, or near with sight; per-bot cooldown inside
  if (hornOn && !g.horn && g.root.clock - (g.truck.waveAt ?? -1e9) >= WAVE_COOLDOWN) { g.truck.waveAt = g.root.clock; hornWave(g.root, g.truck); }
  if (hornOn) {
    const i = g.root.trucks.indexOf(g.truck);
    if (!g.horn) shiftTruckBump(g.root, 'hornCount', i);
    shiftTruckBump(g.root, 'hornSecs', i, dt);
  }
  g.horn = hornOn;
  syncHy(g);
  stepForks(g, input, dt);
  stepForkLean(g, input, dt);
  if (g.liftedBy >= 0) { // riding on another truck's tines: no driving until it is put down
    const c = g.root.trucks[g.liftedBy];
    if (c && !c.gone) syncLifted(g.root, c);
    f.speed = 0;
    g.slip = 0;
    stepDrawForks(g, dt);
    return;
  }
  if (g.perchZ > 0) { // sitting on stacks: stays until lifted off; drops to the floor if the stacks are taken away
    g.perchZ = supportLevels(g.root, f);
    if (g.perchZ > 0) {
      f.speed = 0;
      g.slip = 0;
      stepDrawForks(g, dt);
      return;
    }
  }
  const prevA = f.a;
  const prevX = f.x, prevY = f.y;
  const frontGrip = axleOilGrip(g, FL.frontWheelX), rearGrip = axleOilGrip(g, -FL.L);
  const th = input.thr ?? (input.up ? 1 : 0) - (input.down ? 1 : 0);
  const str = input.str ?? (input.right ? 1 : 0) - (input.left ? 1 : 0);
  const affected = frontGrip.grip < 1 || rearGrip.grip < 1;
  drive(f, affected
    ? { ...input, thr: th * (0.35 + frontGrip.grip * 0.65), str: str * rearGrip.grip }
    : input, dt, forkHeight(g));
  const steering = steeringSkid(f, str, forkHeight(g), dt);
  oilDrift(f, rearGrip, dt);
  skidStep(f, dt, steering);
  if (f.speed !== 0) g.started = true; // the level timer starts when a truck first moves
  const driven = { x: f.x, y: f.y };
  const intended = f.speed * dt;
  g.aligning = new Map();
  g.wallAligning = new Set();
  g.carriedAligning = false;
  const speed0 = f.speed;
  const invDt = dt > 0 ? 1 / dt : 0;
  const motion = { x: (f.x - prevX) * invDt, y: (f.y - prevY) * invDt, turn: (f.a - prevA) * invDt, x0: f.x, y0: f.y, invDt };
  resolve(g, motion);
  impactKick(g, speed0, dt);
  for (const [s, range] of g.aligning) alignStack(g, s, dt, g.fl.a, range.from, range.to);
  for (const s of g.wallAligning) alignStack(g, s, dt, 0); // walls are axis-aligned
  if (g.carried && g.carriedAligning) {
    const q = Math.PI / 2, diff = ((0 - g.carriedRel - f.a) % q + q * 1.5) % q - q / 2;
    twistCarried(g, Math.max(-ALIGN_RATE * dt, Math.min(ALIGN_RATE * dt, diff)));
  }
  clearWallOverlaps(g);
  containStacks(g);
  if (Math.hypot(f.x - prevX, f.y - prevY) > 1e-6 || Math.abs(f.a - prevA) > 1e-6) g.dropH = null;

  if (Math.abs(intended) > 1e-6) {
    const actual = (f.x - driven.x) * Math.cos(f.a) + (f.y - driven.y) * Math.sin(f.a) + intended;
    const r = Math.max(0, Math.min(1, actual / intended));
    wallContact(g, f.speed, r);
    f.speed *= 1 - (1 - r) * Math.min(1, dt / 0.15);
  } else {
    g.scrape = 0;
  }

  const sideways = sidewaysSlip(f);
  const resistance = Math.max(tireSlip(g, input, dt), 1 - frontGrip.grip, 1 - rearGrip.grip);
  // Keep the tail's physical momentum after steering is released, but stop its tyre smoke unless a collision or oil caused it.
  if (g.wallPush || g.impacts.length || affected) f.steerDrift = false;
  else if (steering && sideways >= (g.slip || 0)) f.steerDrift = true;
  const stoppedTurning = f.steerDrift && !steering;
  g.slip = Math.max(resistance, stoppedTurning ? 0 : sideways, stoppedTurning ? 0 : (g.slip || 0) - SLIP_DECAY * dt);
  if (stoppedTurning && !sideways) f.steerDrift = false;
  if (g.lifting >= 0) syncLifted(g.root, g.truck);

  stepDrawForks(g, dt);
  g.ef += (g.hf - g.ef) * (1 - Math.exp(-dt / 0.22)); // cabin eye trails the forks
  // visual lowering of a just-released stack ends when the forks reach it
  for (const s of g.stacks) if (s.dropFrom != null && (s.dropTruck ?? 0) === g.truck.id && (g.hf <= s.dropFrom + FORK_CLEARANCE + 1e-3 || g.H > s.dropFrom)) delete s.dropFrom;
}

// Score popups are hits with `score` = { total } (points of the drop point's stack before wonkiness: shown when it is completed, negative when
// it is moved off) or { wonky } (signed score change from crooked placement or from nudging the stack more or less crooked). The two kinds pop
// up separately, so the stack score can fade while nudging keeps refreshing the wonkiness. A wonkiness popup still showing for the same drop
// point is merged into and refreshed. Zones already complete on the first call stay quiet.
function scorePopups(g) {
  const prev = g.zonePts;
  g.zonePts = g.zones.map((z) => zonePoints(g, z));
  if (!prev) return;
  const popup = (i, kind) => g.hits.find((h) => h.zone === i && h.score && kind in h.score);
  const drop = (h) => h && g.hits.splice(g.hits.indexOf(h), 1);
  g.zones.forEach((z, i) => {
    const was = prev[i], now = g.zonePts[i];
    const add = (n, score) => g.hits.push({ x: z.x, y: z.y, z: n, t: g.clock, owner: null, zone: i, score });
    if (was && !now) {
      drop(popup(i, 'total')); drop(popup(i, 'wonky'));
      add(was.n, { total: -was.base });
    } else if (!was && now) {
      add(now.n, { total: now.base });
      if (!g.hard && now.square) add(now.n, { wonky: -now.square });
    } else if (!g.hard && was && now && was.square !== now.square) {
      const old = popup(i, 'wonky');
      const change = was.square - now.square + (old ? old.score.wonky : 0);
      drop(old);
      if (change) add(now.n, { wonky: change });
    }
  });
}

export function stackInZone(g) {
  const f = g.fl;
  const o = g.carried ? g.carriedOffs?.[0] : null;
  let best = null, bd = Infinity;
  for (const s of g.stacks) {
    if (s.body || !poseUpright(s)) continue;
    ensure(s);
    const i = g.carried ? s.layers.length - 1 : Math.min(g.H, s.layers.length - 1);
    const c = boxPos(s, i);
    const l = toLocal(f, c.x, c.y);
    const dx = Math.abs(l.x - FL.carryX - (o?.x || 0)), dy = Math.abs(l.y - (o?.y || 0));
    // a wide box is found while both tines are under it (centre within 0.6 of the middle of the forks)
    if (dx < 0.55 && dy < (s.pen?.[i]?.wide && !g.carried ? 0.6 : 0.5) && dx + dy < bd) { best = s; bd = dx + dy; }
  }
  return best;
}


const COG_LEAN_MARGIN = 0.08; // CoG this close to the support edge reads as lean, not a clean lift
export const LEAN_SLIP_ANGLE = Math.PI / 12; // 15 degrees: friction holds until here, only upper boxes slip past it
export const LEAN_SKID_ANGLE = LEAN_SLIP_ANGLE; // old name, kept for callers/tests
// Hybrid support transfer (settled design C): while propped, combined
// floor/box-below + tine support holds the group; once the forks pass pallet
// clearance the support edge that matters is the tine edge. The critical
// lean angle is derived from how far the CoG already sits past that edge, so
// a centred short-tip box still topples at a playable angle, and only when
// lean (plus upper-box slip) carries its CoG past the edge.
const edgeCritAngle = (margin) => Math.max(0.16, Math.min(0.50, 0.42 + margin * 0.55));
// Pivot = downhill edge of the bottom box; lever = pivot to tine-contact
// centroid along the downhill direction. Fork travel over this lever is
// what makes the lean angle: sin(theta) = fork rise / lever.
const edgeGeometry = (box, center, support, dx, dy) => {
  if (!support?.length) return { pivotX: center.x + dx * 0.5, pivotY: center.y + dy * 0.5, lever: 0.8 };
  const centroid = support.reduce((a, p) => ({ x: a.x + p.x / support.length, y: a.y + p.y / support.length }), { x: 0, y: 0 });
  const pivotProj = Math.max(...box.map((p) => p.x * dx + p.y * dy));
  const centerProj = center.x * dx + center.y * dy;
  const lever = Math.max(0.35, Math.min(1.4, pivotProj - (centroid.x * dx + centroid.y * dy)));
  return { pivotX: center.x + dx * (pivotProj - centerProj), pivotY: center.y + dy * (pivotProj - centerProj), lever };
};
const tinePolys = (g) => forkShapes(g).filter((shape) => shape.tine).map((shape) => shape.poly);
const groupCog = (centers, pens) => {
  let x = 0, y = 0, mass = 0, height = 0;
  centers.forEach((c, i) => {
    const m = pens[i]?.wide ? 2 : 1;
    x += c.x * m; y += c.y * m; mass += m; height += (i + 0.5) * m;
  });
  return { x: x / mass, y: y / mass, height: height / mass };
};

// Every box the tines could interact with, at every height, judged by the
// same geometry the fork action uses. Hard mode: support hull of the tine
// contact patches versus the lifted group's centre of gravity. Outcomes:
// lift (CoG over support), lean (near the edge), topple (CoG outside),
// blocked (runner/tip contact only). Easy mode never topples or blocks:
// centre pickup is lift, tine contact alone is a dotted contact.
export function tineGuideCandidates(g) {
  if (g.lifting >= 0) return [];
  const tines = tinePolys(g), out = [];
  const local = (c) => toLocal(g.fl, c.x, c.y);
  if (g.carried) {
    const bottom = carriedPoly(g, 0), cog = groupCog(g.carried.map((_, i) => carriedCenter(g, i)), g.carriedPen || []);
    for (const s of g.stacks) {
      if (s.ghost?.includes(g.truck.id) || s.leaving || s.body) continue;
      ensure(s);
      const level = s.layers.length - 1, c = boxPos(s, level);
      if (Math.abs(c.x - g.fl.x) > 3 || Math.abs(c.y - g.fl.y) > 3) continue;
      const box = boxPoly(c.x, c.y, s.rots[level], s.pen[level]);
      const patch = intersection(bottom, box);
      if (!patch.length || overlapArea(bottom, box) < 0.01) continue;
      const support = supportHull(patch), m = cogMargin(support, cog);
      const mergeable = s.layers.length === g.H && s.layers.length + g.carried.length <= MAX_LAYERS &&
        !blocksStacking(s.pen) && wideBox(s.pen) === wideBox(g.carriedPen) && poseUpright(s);
      out.push({ stack: s, level, color: s.layers[level], pen: s.pen[level], center: c, angle: s.rots[level],
        outcome: mergeable ? 'lift' : 'blocked', margin: m.margin, cog, support, dx: m.dx, dy: m.dy,
        current: level === g.H - 1 || s.layers.length === g.H, side: local(c).y, carriedSupport: true });
    }
  } else {
    for (const s of g.stacks) {
      if (s.ghost?.includes(g.truck.id) || s.leaving || s.body || !poseUpright(s)) continue;
      ensure(s);
      for (let level = 0; level < s.layers.length; level++) {
        if (s.pen[level]?.barrelPart === 'top' || isToppled(s.pen[level])) continue;
        const c = boxPos(s, level);
        if (Math.abs(c.x - g.fl.x) > 3 || Math.abs(c.y - g.fl.y) > 3) continue;
        const box = boxPoly(c.x, c.y, s.rots[level], s.pen[level]);
        const patches = tines.map((tine) => intersection(tine, box));
        const overlaps = patches.map((patch, i) => overlapArea(tines[i], box));
        if (!overlaps.some((a) => a > 1e-9)) continue;
        const cog = groupCog(s.layers.slice(level).map((_, j) => boxPos(s, level + j)), s.pen.slice(level));
        let outcome, support = [], m = { margin: -Infinity, dx: 0, dy: 1 };
        if (!g.hard) {
          const l = local(c);
          const centred = Math.abs(l.x - FL.carryX) < 0.55 && Math.abs(l.y) < (s.pen[level]?.wide ? 0.6 : 0.5);
          outcome = centred && level === g.H ? 'lift' : 'contact';
          support = supportHull(patches.flat());
          if (support.length >= 3) m = cogMargin(support, cog);
        } else {
          const runners = palletRunners(g, s, level);
          const inside = tinesInPallet(tines, box, runners);
          const runnerHit = tines.some((tine) => runners.some((runner) => (sat(tine, runner)?.depth || 0) > 1e-4));
          if (!inside.some(Boolean) || runnerHit) outcome = 'blocked';
          else {
            support = supportHull(patches.filter((_, i) => inside[i]).flat());
            m = cogMargin(support, cog);
            outcome = m.margin < 0 ? 'topple' : m.margin <= COG_LEAN_MARGIN ? 'lean' : 'lift';
          }
          if (outcome === 'blocked') {
            support = supportHull(patches.flat());
            if (support.length >= 3) m = cogMargin(support, cog);
          }
        }
        // Individual layers above the tines: each subgroup's CoG against the
        // footprint of the box below it. A subgroup already past that support
        // topples on a slow lift even when the whole group is tine-supported;
        // a subgroup still inside gives the lean angle at which its CoG
        // reaches the support edge (atan(margin / CoG height)).
        const layerChecks = [];
        if (g.hard) for (let j = level + 1; j < s.layers.length; j++) {
          if (s.pen[j]?.barrelPart === 'top' || isToppled(s.pen[j])) continue;
          const upper = boxPos(s, j), lower = boxPos(s, j - 1);
          const upperPoly = boxPoly(upper.x, upper.y, s.rots[j], s.pen[j]);
          const patch = intersection(upperPoly,
            boxPoly(lower.x, lower.y, s.rots[j - 1], s.pen[j - 1]));
          const subCog = groupCog(s.layers.slice(j).map((_, q) => boxPos(s, j + q)), s.pen.slice(j));
          const lm = patch.length >= 3 ? cogMargin(supportHull(patch), subCog)
            : { margin: -Infinity, dx: upper.x - lower.x, dy: upper.y - lower.y };
          const len = Math.hypot(lm.dx, lm.dy) || 1;
          const dx = lm.dx / len, dy = lm.dy / len;
          layerChecks.push({ level: j, margin: lm.margin, dx, dy,
            cogHeight: subCog.height, criticalAngle: Math.atan2(lm.margin, subCog.height),
            critAngle: edgeCritAngle(lm.margin), ...edgeGeometry(upperPoly, upper, patch, dx, dy) });
        }
        const unstableLayers = layerChecks.filter((x) => x.margin < 0);
        const positiveCritical = layerChecks.filter((x) => x.margin > 0).map((x) => x.criticalAngle);
        // Whole-group critical angle: hybrid transfer angle, capped by any
        // stacked layer whose own CoG reaches its support edge sooner.
        const critAngle = Math.min(edgeCritAngle(m.margin), ...(positiveCritical.length ? positiveCritical : [Infinity]));
        out.push({ stack: s, level, color: s.layers[level], pen: s.pen[level], center: c, angle: s.rots[level],
          outcome, margin: m.margin, cog, support, dx: m.dx, dy: m.dy, current: level === g.H,
          layerChecks, unstableLayers, critAngle, toppleAngle: critAngle,
          ...edgeGeometry(box, c, support, m.dx, m.dy),
          side: local(c).y, leanAngle: s.forkLean?.from >= level ? s.forkLean.angle : 0,
          skidSpeed: s.forkLean?.from >= level ? (s.forkLean.skidSpeed || 0) : 0,
          slipSpeed: s.forkLean?.from >= level ? (s.forkLean.skidSpeed || 0) : 0,
          distance: Math.hypot(local(c).x - FL.carryX, local(c).y) });
      }
    }
  }
  // Priority at the current height matches the real action: a lift wins,
  // then every topple, then blocked. Other heights are faint potential.
  const current = out.filter((x) => x.current);
  const lift = current.filter((x) => x.outcome === 'lift' || x.outcome === 'lean')
    .sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0))[0];
  for (const x of out) x.chosen = x === lift || (!lift && x.current && x.outcome === 'topple');
  return out.sort((a, b) => a.level - b.level || a.side - b.side);
}

const currentCandidates = (g, outcomes) => tineGuideCandidates(g)
  .filter((x) => x.current && outcomes.includes(x.outcome));

// Fork level H (0..5) is a whole number of box heights above the floor, so a
// stack on the floor spans heights 0..n (layer i is between i-1 and i). The
// tines at level H are under the box at height H: raising the forks lifts
// every box at height H and above. Level 0 is the floor.
function forkedStack(g) {
  if (g.carried || g.lifting >= 0) return null;
  if (g.hard && g.hy - g.H > FORK_CLEARANCE + 1e-6 && !g.fk.lean) return null;
  if (!g.hard) {
    const S = stackInZone(g);
    if (S) ensure(S);
    return S && S.layers.length > g.H && S.pen[g.H]?.barrelPart !== 'top' ? S : null;
  }
  return currentCandidates(g, ['lift', 'lean']).sort((a, b) => a.distance - b.distance)[0]?.stack || null;
}

function clearForkLean(g, settleWonky = false) {
  const lean = g.fk.lean;
  g.leanSkid = 0;
  if (!lean) return;
  for (const item of lean.items) {
    const s = item.stack;
    if (s.forkLean) delete s.forkLean;
    if (!settleWonky || !g.stacks.includes(s)) continue;
    // Slip already moved upper boxes physically and stays as wonkiness; the
    // bottom box was pinned to the tines and does not shift. Settling adds
    // only a small rotation from the lean it reached.
    const turn = Math.min(0.08, (lean.maxAngle || 0) * 0.25) * Math.sign(item.dx * item.dy || 1);
    if (turn) {
      s.rots = s.rots.map((r, i) => i >= item.level ? r + turn : r);
      if (item.level === 0) s.a = (s.a || 0) + turn;
    }
    // No settle(): recovering seats the stack as it was before the lift,
    // slip and rotation included, rather than re-judging its stability.
  }
  g.fk.lean = null;
}

// Edge-lift lean state. Angle is never timed: it is derived from fork
// travel past deck contact over each item's lever, so releasing the key
// holds the angle (the box is propped), lowering reverses it, and driving
// while propped recomputes support against the same fork height.
function startForkLean(g, items) {
  if (!g.fk.lean) {
    g.fk.lean = { level: g.H, contactHy: g.H + FORK_CLEARANCE, angle: 0, maxAngle: 0, items: [] };
  }
  const lean = g.fk.lean;
  for (const x of items) {
    if (lean.items.some((item) => item.stack === x.stack && item.level === x.level)) continue;
    lean.items.push({ stack: x.stack, level: x.level, dx: x.dx, dy: x.dy,
      lever: x.lever || 0.8, pivotX: x.pivotX, pivotY: x.pivotY,
      critAngle: x.critAngle ?? edgeCritAngle(x.margin), cogHeight: x.cog?.height ?? x.cogHeight ?? 0.5,
      slips: {}, slipCog: 0, slipSpeed: 0, angle: 0 });
  }
  return lean;
}

function toppleCandidates(g, candidates) {
  let toppled = false;
  for (const x of candidates) {
    if (!g.stacks.includes(x.stack)) continue;
    const pen = x.stack.pen.slice(x.level);
    if (fallOff(g, x.stack, x.level, x.dx, x.dy, null, false,
      { angle: x.angle, pivotX: x.pivotX, pivotY: x.pivotY }) === false) continue;
    touchBarrel(pen, 0);
    toppled = true;
  }
  return toppled;
}

// Tap: instant CoG outcome. Every unsupported candidate topples in the same
// action, including one tine under each of two boxes.
function toppleOffOneTine(g) {
  if (!g.hard || g.carried || g.lifting >= 0 || g.hy - g.H > FORK_CLEARANCE + 1e-6) return false;
  if (forkedStack(g)) return false;
  return toppleCandidates(g, currentCandidates(g, ['topple']));
}

function forkObstructed(g) {
  return !forkedStack(g) && currentCandidates(g, ['blocked']).length > 0 &&
    !currentCandidates(g, ['topple']).length;
}

// Moves the boxes from index `k` up of the stack on `from`'s forks onto `to`'s forks (k > 0 splits the stack), keeping their
// world positions and angles. With `onto` they are put on top of the stack `to` already carries instead.
function transferCarried(from, to, k = 0, onto = false) {
  const n = from.carried.length;
  while (from.carriedPen.length < n) from.carriedPen.push(newPen(from.carried[from.carriedPen.length], from.carriedPen.length));
  if (k > 0) clearReportedWonky(from.carriedPen);
  while (from.carriedRots.length < n) from.carriedRots.push(from.carriedRel);
  while (from.carriedOffs.length < n) from.carriedOffs.push({ x: 0, y: 0 });
  const d = from.fl.a - to.fl.a;
  const offs = from.carriedOffs.slice(k).map((_, i) => {
    const p = carriedCenter(from, k + i), l = toLocal(to.fl, p.x, p.y);
    return { x: l.x - FL.carryX, y: l.y };
  });
  const rots = from.carriedRots.slice(k).map((r) => r + d);
  const layers = from.carried.slice(k), pen = from.carriedPen.slice(k);
  to.dropH = null;
  if (onto) {
    to.carried = to.carried.concat(layers);
    to.carriedPen = to.carriedPen.concat(pen);
    to.carriedRots = to.carriedRots.concat(rots);
    while (to.carriedOffs.length < to.carried.length - layers.length) to.carriedOffs.push({ x: 0, y: 0 });
    to.carriedOffs = to.carriedOffs.concat(offs);
  } else {
    to.carried = layers;
    if (to.hard) to.hy = to.H + FORK_CLEARANCE;
    to.carriedPen = pen;
    to.carriedRots = rots;
    to.carriedOffs = offs;
    to.carriedRel = rots[0];
    to.carriedRest = from.carriedRest || 0;
  }
  if (k > 0) {
    from.carried = from.carried.slice(0, k);
    from.carriedRots = from.carriedRots.slice(0, k);
    from.carriedPen = from.carriedPen.slice(0, k);
    from.carriedOffs = from.carriedOffs.slice(0, k);
  } else {
    from.carried = null;
    from.carriedRots = [];
    from.carriedPen = [];
    from.carriedOffs = [];
    from.carriedRest = 0;
  }
}

const atCarryPoint = (g, o, from = 0, onto = -1) => {
  const p = carriedCenter(g, from), l = toLocal(o.fl, p.x, p.y), base = o.carriedOffs?.[onto];
  return Math.abs(l.x - FL.carryX - (base?.x || 0)) < 0.55 && Math.abs(l.y - (base?.y || 0)) < 0.5;
};

// Trucks hand stacks over on their tines. A truck whose empty tines are under another truck's carried stack takes it by raising
// the tines up to its height (from below) or, with the tines inside the stack, takes the boxes from that level up and leaves the
// rest on the other forks. A truck lowering a carried stack over another truck's tines gives it away, or puts it on top of the
// stack that truck carries (max 5 layers). Ghosts to each other never trade.
function stackOnMyTines(g) {
  for (const o of otherTrucks(g)) {
    if (!o.carried || wideBox(o.carriedPen) || o.H > g.H + 1 || g.H >= o.H + o.carried.length || ghostBetween(g, g.truck.id, o.truck.id)) continue;
    const k = Math.max(g.H, o.H) - o.H;
    if (o.carriedPen[k]?.barrelPart === 'top') continue;
    if (atCarryPoint(o, g, k)) return o;
  }
  return null;
}

function tinesUnderMyStack(g) {
  for (const o of otherTrucks(g)) {
    if (wideBox(g.carriedPen) || wideBox(o.carriedPen) || ghostBetween(g, g.truck.id, o.truck.id) || !atCarryPoint(g, o, 0, (o.carried?.length || 0) - 1)) continue;
    if (!o.carried && o.H <= g.H) return o;
    if (o.carried && o.H + o.carried.length <= g.H && o.carried.length + g.carried.length <= MAX_LAYERS && !blocksStacking(o.carriedPen)) return o;
  }
  return null;
}

// Raising a truck (and the stack it carries) into the ceiling is refused and damages that stack.
function liftBlocked(g, v, hit = false) {
  const extent = v.carried ? Math.max(1, v.H + v.carried.length) : 1;
  if (!hit && g.H + extent < CEILING_LEVELS) return false;
  if (v.carried) {
    while (v.carriedPen.length < v.carried.length) v.carriedPen.push(newPen(v.carried[v.carriedPen.length], v.carriedPen.length));
    const c = carriedCenter(v);
    hurt(g, v.carriedPen, CEILING_POINTS, c.x, c.y, g.H + v.H + v.carried.length, v);
    addDent(v.carriedPen[v.carriedPen.length - 1], 't');
  }
  return true;
}

// The standing truck whose side the empty tines (on the floor) are under, or null. Only from the side: the lifter must be
// roughly perpendicular to it, with the carry point under the middle of its body. Trucks that are already lifting/lifted or
// carry boxes cannot be taken.
function truckOnMyTines(g) {
  for (const o of otherTrucks(g)) {
    if (o.truck.liftedBy >= 0 || o.truck.lifting >= 0 || g.H !== (o.truck.perchZ || 0) || ghostBetween(g, g.truck.id, o.truck.id)) continue;
    if (Math.abs(Math.cos(o.fl.a - g.fl.a)) > LIFT_SIDEWAYS) continue;
    const p = toWorld(g.fl, FL.carryX, 0), l = toLocal(o.fl, p.x, p.y);
    if (Math.abs(l.x - BODY_MID) < LIFT_GRIP && Math.abs(l.y) < FL.halfW) return o;
  }
  return null;
}

// A perched truck sitting on top of stack S (the one that goes with the boxes lifted off it), or null.
function perchedOn(g, S) {
  const top = S.layers.length;
  for (const o of otherTrucks(g)) {
    if (o.truck.perchZ !== top || o.truck.liftedBy >= 0) continue;
    const c = toWorld(o.fl, BODY_MID, 0);
    if (sat(rectPoly(c.x, c.y, (FL.front - FL.back) / 2, FL.halfW, o.fl.a), stackPoly(S))) return o;
  }
  return null;
}

// Raising carried boxes into the ceiling is refused ('blocked') and damages every carried box.
function forkUpStep(g) {
  if (stuck(g)) return;
  if (!g.carried && g.lifting < 0 && !forkedStack(g)) {
    const o = truckOnMyTines(g);
    if (o) {
      if (liftBlocked(g, o)) return 'blocked';
      o.truck.liftedBy = g.truck.id;
      o.truck.perchZ = 0;
      g.truck.lifting = o.truck.id;
      o.truck.liftRel = Math.sin(o.fl.a - g.fl.a) >= 0 ? Math.PI / 2 : -Math.PI / 2;
      o.fl.speed = 0;
      g.H = Math.min(MAX_H, g.H + 1);
      syncLifted(g.root, g.truck);
      return;
    }
  }
  if (g.lifting >= 0 && !g.carried) {
    const v = truckView(g.root, g.lifting);
    return liftBlocked(g, v) ? 'blocked' : void (g.H = Math.min(MAX_H, g.H + 1));
  }
  if (!g.carried) {
    const o = stackOnMyTines(g);
    if (o) {
      g.H = Math.max(g.H, o.H);
      transferCarried(o, g, g.H - o.H);
      return;
    }
  }
  if (g.carried) {
    const rider = g.lifting >= 0 ? truckView(g.root, g.lifting) : null; // a truck sitting on the carried stack
    if (g.H + g.carried.length + (rider ? (rider.carried ? Math.max(1, rider.H + rider.carried.length) : 1) : 0) >= CEILING_LEVELS) {
      hitCeiling(g, rider);
      return 'blocked';
    }
    g.H = Math.min(MAX_H, g.H + 1);
    return;
  }
  const S = forkedStack(g);
  if (g.fk.lean) { // a tap commits: every propped group topples at once
    const items = g.fk.lean.items.map((x) => ({ stack: x.stack, level: x.level, dx: x.dx, dy: x.dy }));
    clearForkLean(g, false);
    toppleCandidates(g, items);
    g.H = Math.min(MAX_H, g.H + 1);
    return;
  }
  if (!S && toppleOffOneTine(g)) { g.H = Math.min(MAX_H, g.H + 1); return; }
  if (g.hard && !S && forkObstructed(g)) return 'blocked';
  if (S && pickUp(g, S) === 'blocked') return 'blocked';
  g.H = Math.min(MAX_H, g.H + 1);
}

// The tines under the box at the fork level lift it and everything above it. Refused ('blocked') when the tines don't both fit under a wide box.
function pickUp(g, S) {
  const k = g.H;
  if (S.body || !poseUpright(S) || isToppled(S.pen?.[k])) return 'blocked';
  if (!g.hard && S.pen?.[k]?.wide && Math.abs(Math.sin(g.fl.a - S.rots[k])) > WIDE_ALIGN) return 'blocked';
  const rider = perchedOn(g, S);
  liftBoxes(g, S, k);
  if (rider) { // a truck perched on top of the stack rides along on it
    const l = toLocal(g.fl, rider.fl.x, rider.fl.y);
    rider.truck.liftedBy = g.truck.id;
    rider.truck.perchZ = 0;
    rider.truck.rideLv = g.carried.length;
    rider.truck.rideOff = { x: l.x, y: l.y, a: rider.fl.a - g.fl.a };
    g.truck.lifting = rider.truck.id;
  }
}

// The box that empty forks at level g.H cannot be lowered through, or null (also null while carrying).
function boxUnderForks(g) {
  if (g.carried || g.H <= 0) return null;
  const S = stackInZone(g);
  return S && S.layers.length >= g.H ? S : null;
}

// Raising carried boxes into the ceiling is refused and damages every carried box.
function hitCeiling(g, rider = null) {
  if (rider?.carried) liftBlocked(g, rider, true);
  while (g.carriedPen.length < g.carried.length) g.carriedPen.push(newPen(g.carried[g.carriedPen.length], g.carriedPen.length));
  const c = carriedCenter(g);
  hurt(g, g.carriedPen, CEILING_POINTS, c.x, c.y, g.H + g.carried.length, g);
  addDent(g.carriedPen[g.carriedPen.length - 1], 't');
}

// Discrete fork actions (easy mode keys; in hard mode a tap) move to the next whole level in that direction, also from between levels.
export function forkUp(g) {
  syncHy(g);
  const h = g.H;
  const res = forkUpStep(g);
  if (res !== 'blocked' && g.H !== h) { g.dropH = null; setHy(g, g.H); }
  return res;
}

export function forkDown(g) {
  syncHy(g);
  const frac = forkHeight(g) > g.H;
  if (g.hard && frac && forkHeight(g) - g.H <= FORK_DOWN_SNAP + 1e-6 &&
      g.lifting < 0 && (!g.carried || carriedRest(g).minH <= g.H)) {
    if (stuck(g)) return;
    const res = forkDownStep(g);
    if (res !== 'blocked') setHy(g, g.H);
    return res;
  }
  if (frac && !g.carried && g.lifting < 0) { // empty forks between levels: the level below is the one they are in
    setHy(g, g.H);
    return;
  }
  const h = frac ? g.H + 1 : g.H;
  if (frac) g.H = h; // act as if the forks were on the next level up, so one level down lands on the level below
  const res = forkDownStep(g);
  if (res === 'blocked' || (frac && g.H === h)) {
    if (frac) g.H = h - 1;
    return res;
  }
  if (g.H !== h) setHy(g, g.H);
  return res;
}

// The logical level may be assigned directly (tests, snapshots): the real height follows it.
const syncHy = (g) => { if (g.H !== Math.floor(forkHeight(g) + 1e-6)) setHy(g, g.H); };

// Sets the real fork height (box heights); the logical level is its whole part.
function setHy(g, hy) {
  const r = Math.round(hy);
  const height = Math.abs(hy - r) < 1e-6 ? r : hy;
  g.hy = height + (g.hard && g.carried ? FORK_CLEARANCE : 0);
  g.H = Math.floor(height);
  if (g.dropH != null && height < Math.floor(g.dropH) - 1e-6) g.dropH = null;
}

// Hard mode: the fork keys are read from the held state in `input.forkUp` / `input.forkDown`. A key released within TAP_S is a tap
// (next level); held longer, the forks move at FORK_RATE and stay wherever the key is released. `fk.ev` reports what happened
// ({ n, dir, res, moved }, n counts events) for sounds and hints.
function stepForks(g, input, dt) {
  const k = g.fk;
  const dir = g.hard && !stuck(g) ? (input.forkUp ? 1 : 0) - (input.forkDown ? 1 : 0) : 0;
  const event = (d, res, moved) => { k.ev = { n: ++k.n, dir: d, res, moved }; };
  if (dir !== k.dir) {
    if (k.dir && !k.fluid && k.t < TAP_S) {
      const before = g.hy, res = (k.dir > 0 ? forkUp : forkDown)(g);
      if (res !== 'blocked') k.last = k.dir;
      event(k.dir, res, g.hy !== before);
    }
    Object.assign(k, { dir, t: 0, fluid: false, hit: false, stop: false, rep: 0 });
  }
  if (!dir) return;
  k.t += dt;
  if (k.t < TAP_S || k.stop) return;
  const special = g.lifting >= 0 || (g.carried ? !!tinesUnderMyStack(g) : !!(truckOnMyTines(g) || stackOnMyTines(g)));
  if (special) { // handing over or lifting a truck stays in whole levels: the held key repeats the tap
    if (!k.fluid || (k.rep += dt) >= 0.5) {
      k.rep = 0;
      const before = g.hy, res = (dir > 0 ? forkUp : forkDown)(g);
      if (res !== 'blocked') k.last = dir;
      event(dir, res, g.hy !== before);
    }
    k.fluid = true;
    return;
  }
  const first = !k.fluid;
  k.fluid = true;
  const before = g.hy, res = dir > 0 ? fluidUp(g, k, dt) : fluidDown(g, k, dt);
  if (res === 'blocked') { if (!k.hit) { k.hit = true; event(dir, 'blocked', false); } return; }
  if (res === 'stop') { k.stop = true; k.last = dir; event(dir, null, true); return; }
  k.last = dir;
  if (first && g.hy !== before) event(dir, null, true);
}

function fluidUp(g, k, dt) {
  if (g.carried) {
    const height = forkHeight(g);
    if (height + g.carried.length >= CEILING_LEVELS - 1e-6) { // the ceiling is hit once per press
      if (k.hit) return 'blocked';
      hitCeiling(g);
      return 'blocked';
    }
    setHy(g, Math.min(CEILING_LEVELS - g.carried.length, height + FORK_RATE * dt));
    return;
  }
  const hy = Math.min(MAX_H, g.hy + FORK_RATE * dt);
  const S = forkedStack(g);
  if (hy - g.H >= FORK_CLEARANCE - 1e-6 || g.fk.lean) {
    const cand = S ? currentCandidates(g, ['lift', 'lean']).find((x) => x.stack === S) : null;
    const unstable = cand?.unstableLayers || [];
    const topples = S ? [] : currentCandidates(g, ['topple']);
    if (topples.length || unstable.length) {
      // Continuous raise: forks keep travelling and prop the unsupported
      // edge up. No cap at clearance; stepForkLean derives the angle.
      startForkLean(g, topples.length ? topples
        : unstable.map((x) => ({ stack: S, level: x.level, dx: x.dx, dy: x.dy, margin: x.margin,
            cogHeight: x.cogHeight, critAngle: x.critAngle, lever: x.lever, pivotX: x.pivotX, pivotY: x.pivotY })));
      if (hy > g.hy) g.dropH = null;
      const cap = Math.min(MAX_H, g.fk.lean.level + 0.95);
      setHy(g, Math.min(hy, cap));
      return;
    }
    if (!S && forkObstructed(g)) return 'blocked';
  }
  if (S && hy - g.H >= FORK_CLEARANCE - 1e-6) {
    if (g.fk.lean) clearForkLean(g, true); // driven back under support: rescue pickup
    if (pickUp(g, S) === 'blocked') return 'blocked';
    k.last = 1;
    setHy(g, Math.max(g.H, hy - FORK_CLEARANCE));
    return;
  }
  if (hy > g.hy) g.dropH = null;
  setHy(g, hy);
}

// Edge-lift physics for a propped unsupported group. Fork travel past deck
// contact raises one edge around the downhill pivot: sin(theta) = rise /
// lever. Releasing the key holds theta; lowering reverses it; driving while
// propped recomputes support (rescue deeper, pull out to disengage). Past
// 15 degrees upper interfaces creep downhill slowly -- the bottom box stays
// pinned to the tines and never slips. A group topples only when lean plus
// slip carries its CoG past the support edge.
function stepForkLean(g, input, dt) {
  const lean = g.fk.lean;
  if (!lean || g.carried) { g.leanSkid = 0; return; }
  const atLevel = tineGuideCandidates(g).filter((x) => x.level === lean.level);
  const lift = atLevel.find((x) => x.outcome === 'lift' || x.outcome === 'lean');
  const unstable = (lift?.unstableLayers || []).map((x) => ({ stack: lift.stack, level: x.level,
    dx: x.dx, dy: x.dy, margin: x.margin, cogHeight: x.cogHeight, critAngle: x.critAngle,
    lever: x.lever, pivotX: x.pivotX, pivotY: x.pivotY }));
  if (lift && !unstable.length) {
    // Driven back under support while propped: the edge settles onto the
    // tines and the group is simply carried from here.
    const S = lift.stack;
    clearForkLean(g, true);
    if (g.hy >= lean.contactHy - 1e-6 && g.stacks.includes(S)) {
      g.hy -= FORK_CLEARANCE; // pickUp adds it back; keep fork height continuous
      pickUp(g, S);
    }
    return;
  }
  const fresh = [...atLevel.filter((x) => x.outcome === 'topple'), ...unstable]
    .filter((x, i, all) => !all.some((y) => y !== x && y.stack === x.stack && y.level < x.level));
  if (!fresh.length) {
    // Tines withdrawn or turned out of the pallet: disengaged. The group
    // seats back where it was, keeping slip as wonkiness.
    clearForkLean(g, true);
    return;
  }
  startForkLean(g, fresh);
  // Drop items whose candidate vanished (pulled out from under one of two).
  lean.items = lean.items.filter((item) => fresh.some((x) => x.stack === item.stack && x.level === item.level));
  const rise = Math.max(0, g.hy - lean.contactHy) * LEVEL_H;
  g.leanSkid = 0;
  const fallen = [];
  for (const item of lean.items) {
    const x = fresh.find((y) => y.stack === item.stack && y.level === item.level);
    item.dx = x.dx; item.dy = x.dy; item.pivotX = x.pivotX; item.pivotY = x.pivotY;
    item.cogHeight = x.cog?.height ?? x.cogHeight ?? item.cogHeight;
    // Undo slip's own CoG shift before re-deriving the critical angle from
    // the live margin, so driving changes it but slip is counted once.
    const margin = x.margin + item.slipCog;
    const layerCrit = (x.layerChecks || []).filter((c) => c.margin > 0)
      .map((c) => Math.atan2(c.margin + item.slipCog, c.cogHeight));
    // Support improving (driving deeper) may raise the critical angle;
    // pulling out must not shrink it -- withdrawing the tines disengages
    // and seats the group instead of toppling it by a moving edge.
    item.critAngle = Math.max(item.critAngle,
      Math.min(edgeCritAngle(margin), ...(layerCrit.length ? layerCrit : [Infinity])));
    item.angle = Math.asin(Math.max(0, Math.min(Math.sin(0.6), rise / item.lever)));
    lean.maxAngle = Math.max(lean.maxAngle, item.angle);
    // Upper-box slip past 15 degrees: slow creep, bottom pinned.
    item.slipSpeed = 0;
    const s = item.stack;
    if (item.angle > LEAN_SLIP_ANGLE && g.stacks.includes(s)) {
      const speed = Math.min(0.06, (item.angle * 180 / Math.PI - 15) * 0.006);
      const totalMass = s.layers.slice(item.level).reduce((a, _, j) => a + (s.pen[item.level + j]?.wide ? 2 : 1), 0);
      for (let j = Math.max(item.level, lean.level + 1); j < s.layers.length; j++) {
        if (s.pen[j]?.barrelPart === 'top') continue; // barrel pair is one rigid unit
        const move = Math.min(speed * dt, Math.max(0, 0.25 - (item.slips[j] || 0)));
        if (move <= 0) continue;
        shiftBoxes(s, j, item.dx * move, item.dy * move);
        item.slips[j] = (item.slips[j] || 0) + move;
        const aboveMass = s.layers.slice(j).reduce((a, _, q) => a + (s.pen[j + q]?.wide ? 2 : 1), 0);
        item.slipCog += move * aboveMass / totalMass;
        item.slipSpeed = speed;
      }
    }
    g.leanSkid = Math.max(g.leanSkid, Math.min(1, item.slipSpeed / 0.06));
    const slipFrom = Math.max(item.level, lean.level + 1);
    s.forkLean = { from: item.level, angle: item.angle, dx: item.dx, dy: item.dy,
      pivotX: item.pivotX, pivotY: item.pivotY, slipFrom,
      skid: Object.values(item.slips).reduce((a, b) => a + b, 0), skidSpeed: item.slipSpeed };
    // CoG past the edge: lean shift plus slip exhausts the critical margin.
    if (Math.tan(item.angle) >= Math.tan(item.critAngle) - item.slipCog / Math.max(0.25, item.cogHeight)) {
      fallen.push(item);
    }
  }
  lean.angle = Math.max(0, ...lean.items.map((x) => x.angle));
  if (fallen.length) {
    lean.items = lean.items.filter((item) => !fallen.includes(item));
    for (const item of fallen) if (item.stack.forkLean) delete item.stack.forkLean;
    toppleCandidates(g, fallen.map((x) => ({ stack: x.stack, level: x.level, dx: x.dx, dy: x.dy,
      angle: x.angle, pivotX: x.pivotX, pivotY: x.pivotY })));
    if (!lean.items.length) {
      const level = lean.level, contactHy = lean.contactHy;
      g.fk.lean = null;
      g.leanSkid = 0;
      // Upper subgroup fell off a supported bottom: continuous raise now
      // simply picks the bottom up.
      const cand = tineGuideCandidates(g).find((x) => x.level === level &&
        (x.outcome === 'lift' || x.outcome === 'lean') && !x.unstableLayers?.length);
      if (cand && g.hy >= contactHy - 1e-6 && g.stacks.includes(cand.stack)) {
        g.hy -= FORK_CLEARANCE;
        pickUp(g, cand.stack);
      }
    }
    return;
  }
  // At exact deck contact the lean persists at angle 0 until the forks
  // travel, lower back into the slot, or drive support under the CoG.
}

function fluidDown(g, k, dt) {
  if (g.fk.lean && !g.carried) {
    // Lowering reverses the lean by the same fork-travel geometry; at deck
    // contact the group seats again, keeping any upper-box slip as wonkiness.
    const hy = Math.max(g.fk.lean.level, g.hy - FORK_RATE * dt);
    setHy(g, hy);
    if (hy <= g.fk.lean.contactHy + 0.001) clearForkLean(g, true);
    return;
  }
  if (g.carried) {
    const { S, n, minH } = carriedRest(g);
    const from = forkHeight(g), hy = from - FORK_RATE * dt;
    const truckLimit = truckClearanceHeight(g);
    if (truckLimit > 0) {
      const safeHeight = Math.min(from, truckLimit);
      if (hy < safeHeight - 1e-6) {
        setHy(g, safeHeight);
        return 'blocked';
      }
    }
    squishBots(g, from, Math.max(minH, hy));
    if (hy <= minH + 1e-6) {
      if (minH !== n) { setHy(g, Math.max(minH, hy)); return; } // cannot be merged: it rests on top
      putDown(g, S, n);
      setHy(g, n + FORK_CLEARANCE);
      return 'stop';
    }
    setHy(g, hy);
    return;
  }
  const hy = Math.max(0, g.hy - FORK_RATE * dt);
  if (hy < g.H - 1e-6) { // lowering through the box under the tines is refused and damages it
    const S = boxUnderForks(g);
    if (S) {
      if (!k.hit) {
        ensure(S);
        touchBarrel(S.pen, g.H - 1);
        hurt(g, [S.pen[g.H - 1]], FORK_BLOCK_POINTS, S.x, S.y, g.H, S);
        addDent(S.pen[g.H - 1], 't');
      }
      setHy(g, g.H);
      return 'blocked';
    }
  }
  setHy(g, hy);
}

// Lowering empty forks through a box is refused ('blocked') and damages that box.
function forkDownStep(g) {
  if (stuck(g)) return;
  if (g.lifting >= 0 && !g.carried) { // the lifted truck is set down on the floor, or on the stacks under it, when the tines reach it
    const v = g.root.trucks[g.lifting], n = supportLevels(g.root, liftedPose(g.truck, v.liftRel));
    if (g.H > n) g.H--;
    if (g.H <= n) {
      v.perchZ = n;
      releaseLifted(g.root, g.truck);
    }
    return;
  }
  if (g.carried) {
    const o = tinesUnderMyStack(g);
    const rest = o ? o.H + (o.carried ? o.carried.length : 0) : 0;
    if (o && g.H - 1 <= rest) {
      squishBots(g, forkHeight(g), rest);
      transferCarried(g, o, 0, !!o.carried);
      g.H = Math.max(0, g.H - 1);
      return;
    }
  }
  if (!g.carried) {
    const S = boxUnderForks(g);
    if (S) {
      ensure(S);
      touchBarrel(S.pen, g.H - 1);
      hurt(g, [S.pen[g.H - 1]], FORK_BLOCK_POINTS, S.x, S.y, g.H, S);
      addDent(S.pen[g.H - 1], 't');
      return 'blocked';
    }
    g.H = Math.max(0, g.H - 1);
    return;
  }
  const { S, n, minH } = carriedRest(g);
  if (g.H > minH) {
    const next = Math.max(minH, g.H - 1);
    if (next < truckClearanceHeight(g) - 1e-6) return 'blocked';
    squishBots(g, forkHeight(g), next);
    g.H = next;
  }
  // Reaching the resting height puts the boxes down.
  if (g.H === n && minH === n) {
    if (g.H < truckClearanceHeight(g) - 1e-6) return 'blocked';
    putDown(g, S, n);
  }
}

function squishBots(g, from, to) {
  if (!g.carried || to >= from) return;
  for (const bot of bots(g.root)) {
    if (!(bot.show > 0)) continue;
    const position = botDrawPos(bot, g.root.hatch);
    const height = botHeight(g.root, bot) + (position.z || 0);
    if (height <= 0) continue;
    for (let i = 0; i < g.carried.length; i++) {
      if ((from + i) * LEVEL_H <= 0 || (to + i) * LEVEL_H > height) continue;
      const centre = carriedCenter(g, i);
      const p = toLocal({ ...centre, a: g.fl.a + (g.carriedRots?.[i] ?? g.carriedRel ?? 0) }, position.x, position.y);
      const dx = Math.max(Math.abs(p.x) - BOX_HALF_X, 0);
      const dy = Math.max(Math.abs(p.y) - halfY(g.carriedPen?.[i]), 0);
      if (Math.hypot(dx, dy) >= BOT_R) continue;
      explodeBot(g.root, bot);
      break;
    }
  }
}

// The stack under the carried boxes (or null), its height n and the lowest the carried boxes can go: n, or n + 1 when they cannot be merged onto it.
function carriedRest(g) {
  const S = stackInZone(g);
  if (S) ensure(S);
  const n = S ? S.layers.length : 0;
  const minH = n + g.carried.length <= MAX_LAYERS && !(S && (blocksStacking(S.pen) || wideBox(S.pen) !== wideBox(g.carriedPen))) ? n : n + 1;
  return { S, n, minH };
}

// Puts the carried boxes down on the stack S (n boxes high) under them, or on the floor.
function putDown(g, S, n) {
  const cp = carriedCenter(g);
  while (g.carriedPen.length < g.carried.length) g.carriedPen.push(newPen(g.carried[g.carriedPen.length], g.carriedPen.length));
  while (g.carriedRots.length < g.carried.length) g.carriedRots.push(g.carriedRel);
  const worldRots = g.carriedRots.map((r) => r + g.fl.a);
  g.carriedPen.forEach((p, i) => { p.sq = squareLoss(worldRots[i]); });
  const p = toWorld(g.fl, FL.carryX, 0);
  while (g.carriedOffs.length < g.carried.length) g.carriedOffs.push({ x: 0, y: 0 });
  const world = carriedWorldOffs(g);
  markPlayerPens(g.carriedPen, g.truck.id, g.clock);
  markTapeNear(g, cp, g.truck.id);
  if (S) {
    S.layers.push(...g.carried);
    S.rots.push(...worldRots);
    S.pen.push(...g.carriedPen);
    S.offs.push(...world.map((o) => ({ x: p.x + o.x - S.x, y: p.y + o.y - S.y })));
    S.dropFrom = n;
    S.dropTruck = g.truck.id;
    settle(g, S);
  } else {
    const base = world[0], offs = world.map((o) => ({ x: o.x - base.x, y: o.y - base.y }));
    g.stacks.push({ x: cp.x, y: cp.y, layers: g.carried, rots: worldRots, pen: g.carriedPen, offs, a: g.fl.a + g.carriedRel, dropFrom: 0, dropTruck: g.truck.id });
    if ((g.carried.length === 1 && repairable(g.carriedPen[0])) || isBarrelBase(g.carriedPen, 0) && g.carried.length === 2) recordDropAngle(g, cp.x, cp.y, worldRots[0]);
  }
  g.carried = null;
  if (g.hard) g.dropH = n + FORK_CLEARANCE;
  g.carriedRots = [];
  g.carriedPen = [];
  g.carriedOffs = [];
  g.carriedRest = 0;
  if (g.lifting >= 0) releaseLifted(g.root, g.truck); // a truck that rode on the stack stays perched on it
}

const PARK_POS = 0.6, PARK_ANGLE = 0.35, PARK_SPEED = 0.5;

export function isParked(g) {
  const f = g.fl, p = g.parking;
  const c = toWorld(f, (FL.back + FL.front) / 2, 0);
  let da = (f.a - p.a) % (2 * Math.PI);
  if (da > Math.PI) da -= 2 * Math.PI;
  if (da < -Math.PI) da += 2 * Math.PI;
  return Math.hypot(c.x - p.x, c.y - p.y) < PARK_POS && Math.abs(da) < PARK_ANGLE && Math.abs(f.speed) < PARK_SPEED;
}

// A level is finished: every zone filled and a forklift (any player's) back in its parking spot.
export function isFinished(g) {
  return isSolved(g) && g.root.trucks.some((t, i) => !t.gone && isParked(truckView(g.root, i)));
}

export function isSolved(g) {
  return g.zones.every((z) => zoneDone(g, z));
}

export const stackFillsZone = (s, z) => {
  const barrel = z.color === BARREL_COLOR;
  const matchesLoad = barrel
    ? z.count === 1 && s.layers.length === 2 && s.layers.every((c) => c === BARREL_COLOR) &&
      s.pen?.[0]?.barrelPart === 'base' && s.pen?.[1]?.barrelPart === 'top'
    : s.layers.length === z.count && s.layers.every((c) => c === z.color);
  return !s.body && poseUpright(s) &&
    Math.abs(s.x - z.x) < 0.5 &&
    Math.abs(s.y - z.y) < 0.5 &&
    !s.pen?.some(isToppled) &&
    matchesLoad &&
    !!z.wide === wideBox(s.pen) &&
    (!z.wide || Math.abs(Math.sin((s.a || 0) - (z.a || 0))) < 0.4);
};

export const stackForZone = (g, z) => g.stacks.find((s) => stackFillsZone(s, z));

// A completed drop point holds a stack with placement points lost.
export function zoneWonky(g, z) {
  return (zonePoints(g, z)?.square || 0) > 0;
}

// Points of the stack completing zone z: `base` (max for the stack: what the placement popup shows), `total` (base minus crash, leaked oil and crooked placement `square` — deductions only when revealed, see showDeductions); null while the zone is open.
export function zonePoints(g, z, reportedOnly = false) {
  const S = stackForZone(g, z);
  if (!S) return null;
  const reveal = showDeductions(g, S, z, reportedOnly);
  refreshPlacement(g, S, z);
  const pts = penPoints(g, S.pen, reveal);
  return { n: S.layers.length, base: pts.base, total: Math.round(pts.total), crash: Math.round(pts.crash), oil: Math.round(pts.oil), square: Math.round(pts.square) };
}

// The pictures for the end-of-level gallery: one for every drop point's stack, each with the `score` that stack contributed
// (`zonePoints`: base minus damage, leaked oil and wonkiness), the stack that has been dormant longest (oldest picture) first. The inspector's own
// photo is used when it took one, otherwise a picture is faked from the stack (seen from a corner, like the inspector would).
const endCache = new WeakMap();
export function endPhotos(g) {
  const out = [];
  const grouped = new Set();
  for (const area of g.areas || []) {
    const photo = currentAreaPhoto(g, area);
    if (!photo) continue;
    const zones = g.zones.filter((z) => z.color === area.color
      && z.x >= area.x - 0.1 && z.x <= area.x + area.w + 0.1
      && z.y >= area.y - 0.1 && z.y <= area.y + area.h + 0.1);
    const scores = zones.map((z) => zonePoints(g, z)).filter(Boolean);
    if (!scores.length) continue;
    const score = ['base', 'crash', 'oil', 'square', 'total'].reduce((sum, key) =>
      ({ ...sum, [key]: scores.reduce((n, item) => n + item[key], 0) }), {});
    if (!endCache.has(photo)) endCache.set(photo, { ...photo, score });
    else if (photo.scene && endCache.get(photo).scene !== photo.scene) endCache.get(photo).scene = photo.scene; // exact scene reattached from the archive after load
    out.push(endCache.get(photo));
    zones.forEach((z) => grouped.add(inspectionKey(z)));
  }
  for (const z of g.zones) {
    if (grouped.has(inspectionKey(z))) continue;
    const S = stackForZone(g, z), pts = zonePoints(g, z);
    if (!S || !pts) continue;
    const photo = (!g.hard || hasReport(g, S, z)) && g.inspections?.photos?.[inspectionKey(z)], src = photo || S;
    if (!endCache.has(src)) {
      const base = photo ? { ...photo } : makePhoto(S, !pts.crash && !pts.oil && !pts.square, Math.PI / 4 + (S.rots?.[0] ?? 0), 1.4, 0, g.clock, z);
      // Perfect stack photos are forgotten after showing (verdict stub only)
      // and budget-slimmed saves may lack scenes: re-synthesise the gallery
      // picture from the final stack instead of the synthetic room.
      if (!base.scene) base.scene = capturePhotoScene(g, S, base.view, base.dist);
      endCache.set(src, { ...base, score: { base: pts.base, crash: pts.crash, oil: pts.oil, square: pts.square, total: pts.total } }); // one object per picture, so the gallery can tell which are up
    } else if (photo?.scene && endCache.get(src).scene !== photo.scene) {
      endCache.get(src).scene = photo.scene; // exact scene replaces the synthesised stand-in
    }
    out.push(endCache.get(src));
  }
  // Truck portraits join the gallery in time order with the rest.
  for (const photo of g.inspections?.truckPhotos || []) out.push(photo);
  return out.sort((a, b) => (a.t ?? 0) - (b.t ?? 0));
}

// Re-synthesise the scene of a perfect stack photo from the stack still
// standing on its zone, as the end gallery does: the inspections entry is
// only a scene-less verdict stub, so the photo reel archives this instead
// of the synthetic room. Null unless that exact capture is still current.
export function stackPhotoScene(g, key, photo) {
  const z = (g.zones || []).find((zone) => inspectionKey(zone) === key);
  const S = z && stackForZone(g, z);
  const current = S && currentInspection(g, z, S);
  if (!current?.ok || current.n !== photo?.n || Math.abs((current.t || 0) - (photo?.t || 0)) >= 1e-9)
    return null;
  return capturePhotoScene(g, S, photo.view, photo.dist);
}

// Stacks the inspector judged "could be better": photographed and still crooked or damaged. Each `{x, y, h, key, wonky, damaged}` (h = boxes high, wonky = crooked boxes, damaged = repairable crash damage, key = the drop point's key in `inspections.seen`/`inspections.photos`).
export function flaggedStacks(g) {
  const out = [];
  for (const z of g.zones) {
    const key = inspectionKey(z);
    if (!g.inspections?.seen?.includes(key)) continue;
    const s = stackForZone(g, z);
    if (!s || s.touched || (g.hard && !hasReport(g, s, z))) continue;
    if (!g.hard && g.inspections.sigs?.[key] !== undefined && g.inspections.sigs[key] !== stackSig(s)) continue; // touched since the photo
    refreshPlacement(g, s, z);
    const wonky = s.pen.some((p) => placementLoss(g, p) > 0);
    const damaged = s.pen.some((p, i) => (p.crash > 0 && repairable(p)) || (isBarrelBase(s.pen, i) && barrelOilLevel(p) < 1));
    if (wonky || damaged) out.push({ x: s.x, y: s.y, h: s.layers.length, key, wonky, damaged, zone: z });
  }
  return out;
}

// Which symbol a flagged stack shows: 'wonky' or 'damaged'; a stack with both alternates every FLAG_SWAP seconds (by the game clock, so every view agrees).
export const FLAG_SWAP = 1;
export function flagSymbol(f, clock) {
  if (f.wonky && f.damaged) return Math.floor(clock / FLAG_SWAP) % 2 ? 'damaged' : 'wonky';
  return f.damaged ? 'damaged' : 'wonky';
}

export function zoneDone(g, z) {
  return g.stacks.some((s) => stackFillsZone(s, z));
}

// Where the overview paints a zone's "×count": just below the zone, or above it when a wall (e.g. the south border) would cover that spot.
// The choice is shared by every drop point of the drop-off area, so a row of labels never mixes above and below.
export function zoneLabelPos(g, z) {
  const hit = (x, y) => g.walls.some((w) => x + 0.4 > w.x && x - 0.4 < w.x + w.w && y + 0.25 > w.y && y - 0.25 < w.y + w.h);
  const off = (o) => zoneExt(o).y + 0.32;
  const mates = g.zones.filter((o) => o.color === z.color);
  const southWall = mates.some((o) => hit(o.x, o.y + off(o)));
  const above = southWall && !hit(z.x, z.y - off(z));
  return { x: z.x, y: above ? z.y - off(z) : z.y + off(z) };
}
