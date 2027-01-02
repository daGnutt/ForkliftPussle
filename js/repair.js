import { LEVEL_H, pointRectDist, rectPoly, sat } from './geom.js';
import { FL, toLocal, toWorld } from './forklift.js';
import { ensureShift, shiftBump } from './shiftreport.js';

// The repair station, a pallet turntable wrapping machine: a round turntable with a film mast (a solid post, `r.mast`) beside it. A turntable is next to the parking spot that holds one single box at a time. A box on it spins and is repaired at
// RATE crash points per second; while a truck is within PAUSE_DIST of the pad the box stands still and nothing is repaired.
const PAD_HALF = 0.65, PAUSE_DIST = 1.5, SPIN = 2, RATE = 1, MAX_TAPE = 6, TAPE_EVERY = 8;
export const REPAIR_MAST_H = 1.5 * LEVEL_H;
const SIDE = 2.4, MAST_AT = 1.05, MAST_HALF = 0.18;
const BOX_SWEEP_RADIUS = Math.SQRT1_2;
const TINE_RECTS = [-1, 1].map((side) => ({ x: FL.tineX0, y: side * FL.tineOff - FL.tineHalf, w: FL.tineX1 - FL.tineX0, h: 2 * FL.tineHalf }));

const WALL_GAP = 0.35; // a mast this close to a wall (edge to edge, beyond its own half-width) counts as standing against it
const DOOR_GAP = 1;
const rectGap = (a, b) => Math.hypot(
  Math.max(a.x - b.x - b.w, b.x - a.x - a.w, 0),
  Math.max(a.y - b.y - b.h, b.y - a.y - a.h, 0));

// A pad at (x, y) with its mast in direction (dx, dy) away from it, or null when something is in the way. `wall`: the mast stands against a wall.
function tryPad(g, x, y, dx, dy) {
  const pad = { x: x - PAD_HALF, y: y - PAD_HALF, w: 2 * PAD_HALF, h: 2 * PAD_HALF };
  if ((g.doors || []).some((door) => rectGap(pad, door) < DOOR_GAP)) return null;
  if (g.walls.some((w) => pointRectDist(x, y, w) < PAD_HALF + 0.5)) return null;
  if (g.stacks.some((s) => Math.hypot(s.x - x, s.y - y) < PAD_HALF + 1)) return null;
  if (g.zones.some((z) => Math.hypot(z.x - x, z.y - y) < PAD_HALF + 1.6)) return null;
  const mx = x + dx * MAST_AT, my = y + dy * MAST_AT;
  const gap = Math.min(...g.walls.map((w) => pointRectDist(mx, my, w))) - MAST_HALF;
  if (gap < 0.02 || (gap > WALL_GAP && gap < 0.6)) return null;
  if (g.zones.some((z) => Math.hypot(z.x - mx, z.y - my) < 1.3)) return null; // keeps the mast off the drop points' "×count" labels
  const mast = { x: mx - MAST_HALF, y: my - MAST_HALF, w: 2 * MAST_HALF, h: 2 * MAST_HALF };
  if ((g.doors || []).some((door) => rectGap(mast, door) < DOOR_GAP)) return null;
  return { x, y, on: false, acc: 0, ang: 0, dropA: null, wall: gap <= WALL_GAP, mast };
}

// Places the pad, with its mast on the wall side, against a wall (outer or inner) at the free spot closest to the parking spot (at least SIDE away from it). Without any wall-backed spot, the closest free spot with the mast clear of walls; null only when nothing fits.
export function makeStation(g) {
  const p = g.parking;
  let best = null, bd = Infinity;
  for (let x = 1; x < g.w; x += 0.25) for (let y = 1; y < g.h; y += 0.25) {
    const d = Math.hypot(x - p.x, y - p.y);
    if (d < SIDE - 1e-9) continue;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const r = tryPad(g, x, y, dx, dy);
      if (r && (!best || (r.wall && !best.wall) || (r.wall === best.wall && d < bd))) { best = r; bd = d; }
    }
  }
  if (best) delete best.wall;
  return best;
}

// Keep the solid mast in sync when a saved or networked station differs from the generated one.
export function setStation(g, station) {
  const previous = g.repair, old = previous?.mast, m = station?.mast;
  const mastChanged = (!old) !== (!m) || !!(old && m && ['x', 'y', 'w', 'h'].some((key) => old[key] !== m[key]));
  const changed = mastChanged || (!previous) !== (!station) ||
    !!(previous && station && (previous.x !== station.x || previous.y !== station.y));
  if (mastChanged) {
    const index = g.walls.findIndex((wall) => wall.mast);
    if (index >= 0) g.walls.splice(index, 1);
    if (m) g.walls.push({ ...m, poly: rectPoly(m.x + m.w / 2, m.y + m.h / 2, m.w / 2, m.h / 2), mast: true });
  }
  if (changed) g.layoutVersion = (g.layoutVersion || 0) + 1;
  g.repair = station;
  return changed;
}

// The cargo on the pad: a lone 1×1 box, or a lone oil barrel (base+top),
// resting on its middle.
export const isBarrelPair = (s) => s.layers.length === 2 && s.pen?.[0]?.barrelPart === 'base' && s.pen?.[1]?.barrelPart === 'top'
  && !s.pen.some((q) => q.tip || q.loose);
export const boxOnPad = (g) => g.stacks.find((s) => s.pen?.[0] && !s.pen[0].wide
  && !s.body && !s.pose && (s.layers.length === 1 || isBarrelPair(s)) && Math.hypot(s.x - g.repair.x, s.y - g.repair.y) < 0.5);

// Whatever stack is centred on the pad, serviceable or not: the beacon
// reads it. Falling/rolling/ghosted cargo is transient and ignored, so
// the beacon does not flicker while something lands.
export function repairPadStack(g) {
  if (!g.repair) return null;
  let best = null, bd = 0.5;
  for (const s of g.stacks || []) {
    if (!s.layers?.length || s.roll || s.fall || s.body || s.leaving || s.ghost?.length) continue;
    const d = Math.hypot(s.x - g.repair.x, s.y - g.repair.y);
    if (d < bd) { best = s; bd = d; }
  }
  return best;
}

export function recordDropAngle(g, x, y, a) {
  if (g.repair && Math.hypot(x - g.repair.x, y - g.repair.y) < 0.5) g.repair.dropA = a;
}

// `fls`: the forklift frames of all trucks in play.
export const truckNearPad = (r, fls) => fls.some((f) => {
  const p = toLocal(f, r.x, r.y);
  return TINE_RECTS.some((t) => pointRectDist(p.x, p.y, t) <= BOX_SWEEP_RADIUS)
    || [-1.9, -1.4, -0.9, -0.4, 0, 0.35].some((u) => { const q = toWorld(f, u, 0); return Math.hypot(q.x - r.x, q.y - r.y) < PAUSE_DIST; });
});

// Plain 1×1 boxes and oil barrels can be repaired at the station (a barrel
// is plastic-and-taped shut, which stops its leak); wide boxes keep their
// damage, so the inspector ignores it.
export const repairable = (pen) => !pen?.wide;

const tapeCount = (pen) => (pen.fix > 0 ? Math.min(MAX_TAPE, 1 + Math.floor(pen.fix / TAPE_EVERY)) : 0);
const remainingRotation = (a, dropA) => ((dropA - a) % Math.PI + Math.PI) % Math.PI;

export function stepRepair(g, dt, fls) {
  const r = g.repair;
  if (!r) return;
  const s = boxOnPad(g), pen = s?.pen[0];
  if (!s) r.dropA = null;
  else if (!Number.isFinite(r.dropA)) r.dropA = s.rots?.[0] ?? s.a ?? 0;
  if (!pen || truckNearPad(r, fls)) { r.on = false; r.acc = 0; return; }
  s.rots ||= s.layers.map(() => s.a || 0);
  // A barrel's damage is the pair's total; repairing it tapes the leak shut.
  const pens = isBarrelPair(s) ? s.pen : [pen];
  const damage = pens.reduce((n, q) => n + (q.crash || 0), 0);
  const remaining = remainingRotation(s.rots[0], r.dropA);
  const settling = damage <= 0 && remaining > 1e-9;
  r.on = damage > 0 || settling;
  if (!r.on) { r.acc = 0; return; }
  const turn = damage > 0 ? SPIN * dt : Math.min(SPIN * dt, remaining);
  r.ang = ((r.ang || 0) + turn) % (2 * Math.PI);
  s.a = (s.a || 0) + turn;
  for (let i = 0; i < pens.length; i++) s.rots[i] = (s.rots[i] ?? s.rots[0]) + turn;
  // The box rides the turntable: an off-centre box orbits the pad centre
  // instead of spinning in place. If the orbit swings it into the mast,
  // the mast shoves it toward the centre until it clears.
  const dx = s.x - r.x, dy = s.y - r.y, c = Math.cos(turn), sn = Math.sin(turn);
  s.x = r.x + dx * c - dy * sn; s.y = r.y + dx * sn + dy * c;
  if (r.mast) {
    const m = r.mast, mastPoly = rectPoly(m.x + m.w / 2, m.y + m.h / 2, m.w / 2, m.h / 2);
    // SAT, not just box corners in the mast: a box edge can slice through
    // the mast long before any corner lands inside it.
    const hits = () => sat(rectPoly(s.x, s.y, 0.5, 0.5, s.rots[0]), mastPoly);
    for (let i = 0; i < 50 && hits(); i++) { s.x += (r.x - s.x) * 0.05; s.y += (r.y - s.y) * 0.05; }
  }
  r.acc += RATE * dt;
  // One crash point per second per pen: a barrel's halves are taped in
  // parallel, so a fully damaged barrel (50 + 50) also takes 50 seconds.
  while (r.acc >= 1 && pens.some((q) => q.crash > 0)) {
    r.acc -= 1;
    for (const q of pens) if (q.crash > 0) q.crash -= 1;
    pen.fix = (pen.fix || 0) + 1;
  }
  pen.tape = tapeCount(pen);
  if (pens.every((q) => q.crash <= 0)) { // Keep the repaired cargo turning until its saved orientation is reached.
    if (damage > 0) { // the ongoing repair just finished: small popup at the station
      // A layer finished inside a sorter repair-stack job is not news on
      // its own: the banner fires once when the whole job completes.
      const bySorter = !!g.sorterBot?.jobs?.some((job) => job.kind === 'repair-stack');
      (g.hits ||= []).push({ x: s.x, y: s.y, z: s.layers.length, t: g.clock, owner: null, repaired: true, ...(bySorter ? { repairedBySorter: true } : {}) });
      if (isBarrelPair(s)) {
        shiftBump(g, 'barrelsRepaired');
        const id = s.pen[0].barrelId;
        if (id) { const counts = ensureShift(g).barrelRepairCounts; counts[id] = (counts[id] || 0) + 1; }
      } else shiftBump(g, 'boxesRepaired');
    }
    for (const q of pens) { q.crash = 0; delete q.dent; delete q.reportedDamage; delete q.knownCrash; }
    r.acc = 0;
    const left = remainingRotation(s.rots[0], r.dropA);
    if (left <= 1e-9) r.on = false;
  }
}

// Floor art of the turntable in world coordinates: `{ pts, hex, alpha }` polygons (dark platform, rim, four spokes turning with the box).
export function padPolys(r) {
  const h = PAD_HALF, N = 24, ang = r.ang || 0, hot = r.on ? '#fff176' : '#ffca28';
  const ring = (rad, k) => [r.x + Math.cos((k * 2 * Math.PI) / N) * rad, r.y + Math.sin((k * 2 * Math.PI) / N) * rad];
  const out = [{ pts: Array.from({ length: N }, (_, k) => ring(h, k)), hex: '#455a64', alpha: 0.85 }];
  for (let k = 0; k < N; k++) out.push({ pts: [ring(h, k), ring(h, k + 1), ring(h - 0.06, k + 1), ring(h - 0.06, k)], hex: k % 2 ? '#212121' : '#ffca28', alpha: 1 });
  for (let k = 0; k < 4; k++) {
    const a = ang + (k * Math.PI) / 2, c = Math.cos(a), s = Math.sin(a), at = (u, v) => [r.x + u * c - v * s, r.y + u * s + v * c];
    out.push({ pts: [at(0.1, -0.05), at(h - 0.12, -0.05), at(h - 0.12, 0.05), at(0.1, 0.05)], hex: hot, alpha: 1 });
  }
  return out;
}

// Tape on a box lid, box-local (-0.5..0.5): `tapeCount(pen)` diagonal strips, alternating direction, clipped to the lid.
export function tapeShapes(pen, w = 0.045) {
  const n = pen.tape || 0, out = [];
  for (let i = 0; i < n; i++) {
    const dir = i % 2 ? -1 : 1, c = (i - (n - 1) / 2) * 0.2, strip = [[-1, c - 1 - w], [1, c + 1 - w], [1, c + 1 + w], [-1, c - 1 + w]].map(([u, v]) => [u, dir * v]);
    let poly = strip;
    for (const [ax, ay, bound] of [[1, 0, 0.5], [-1, 0, 0.5], [0, 1, 0.5], [0, -1, 0.5]]) {
      const inside = ([u, v]) => ax * u + ay * v <= bound, next = [];
      poly.forEach((a, k) => {
        const b = poly[(k + 1) % poly.length], ia = inside(a), ib = inside(b);
        if (ia) next.push(a);
        if (ia !== ib) { const da = ax * a[0] + ay * a[1] - bound, db = ax * b[0] + ay * b[1] - bound, f = da / (da - db); next.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]); }
      });
      poly = next;
    }
    if (poly.length > 2) out.push(poly);
  }
  return out;
}
export const TAPE_FILL = '#e8d9a0';
