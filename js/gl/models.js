import { COLORS } from '../level.js';
import { theme } from '../theme.js';
import { FL, MAX_LAYERS, toWorld, truckColor, truckSegmentColor, truckAltSegmentColor, truckGhostColor } from '../forklift.js';
import { topShapes, dentSeedFor, DENT_FILL } from '../dents.js';
import { tapeShapes, TAPE_FILL } from '../repair.js';
import { decalsEnabled, boxDeco, boxDecalShapes, OPEN_BOX_DECAL_EDGES } from '../decals.js';
import { carriedDrawH, carriedWorldOffs, carriedJoltZ, liftedHf, crashBlink } from '../game.js';
import { roofGlyphs } from '../repairhint.js';
import { Mesh, parseColor, shade, mix } from './mesh.js';
import { BOX_SCALE, BOX_HALF_X, halfY, palletRunnerDims, BOX_H, PAL, LEVEL_H, TINE_H, PALLET_DECK_H } from '../geom.js';

// Geometry of the movable things (forklift, pallets, boxes). Heights in tiles; a box is BOX_H tall, a pallet PAL.
export { BOX_H, PAL } from '../geom.js';
export const WALL_H = MAX_LAYERS * LEVEL_H + 1; // clears a full-height stack carried at the top fork level
export const PALLET_COLOR = '#9a7040';
const WHITE = [1, 1, 1, 1];

// Dark-mode lamps in the forklift frame: low headlights on the chassis front (below a load carried at level 1, so they
// cast shadows from boxes), fill lamps high on the A-pillars, tail lamps on the counterweight.
export const TAIL_Z = 0.7, LAMP_Y = 0.38, TAIL_X = FL.back - 0.03;
// Headlights sit on the outer front corners of the overhead guard; an unseen low lamp rides on the fork carriage.
const CAB_RAISE = 0.2;
export const ROOF_LAMP_X = 0.05, ROOF_LAMP_Y = 0.5, ROOF_LAMP_Z = 1.4 + CAB_RAISE, CARRIAGE_LAMP_UP = 0.88;

const SLATS = [-0.42, -0.21, 0, 0.21, 0.42];

export function addFilmWrap(tm, x, y, r, z0, hx = BOX_HALF_X, hy = BOX_HALF_X, height = BOX_H) {
  const c = Math.cos(r), s = Math.sin(r);
  const corners = [[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]]
    .map(([u, v]) => [x + u * c - v * s, y + u * s + v * c]);
  for (let i = 0; i < 4; i++) {
    const a = corners[i], b = corners[(i + 1) % 4], dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    const at = (u, v, offset) => [a[0] + dx * u + dy / len * offset, a[1] + dy * u - dx / len * offset, z0 + height * v];
    const strip = (u0, u1, v0, v1, offset, color) =>
      tm.quad(at(u0, v0, offset), at(u1, v0, offset), at(u1, v1, offset), at(u0, v1, offset), [0, 0, 0], color);
    strip(0, 1, 0.12, 1, 0.002, [0.8, 0.92, 1, 0.08]);
    for (let row = 0; row < 4; row++) {
      const v = 0.22 + row * 0.18, shift = row % 2 * 0.12;
      for (let k = 0; k < 3; k++) {
        const u = 0.05 + k * 0.3 + shift;
        strip(u, Math.min(0.98, u + 0.18), v, v + 0.012, 0.003, [0.86, 0.96, 1, 0.16]);
      }
    }
  }
}

// Tape stripes around a repaired barrel: short pale dashes in rows, following
// the cylinder instead of a square film wrap. Drawn on the transparent mesh.
function addBarrelTapeStripes(tm, x, y, r, z0, height) {
  const color = [...parseColor(TAPE_FILL).slice(0, 3), 0.55], radius = 0.387, n = 16;
  for (const [row, v] of [0.14, 0.34, 0.64, 0.86].entries()) {
    const z = z0 + v * height, offset = row % 2 * 0.5;
    for (let i = 0; i < n; i++) {
      const a0 = r + ((i + offset) / n) * Math.PI * 2 + 0.04;
      const a1 = a0 + (Math.PI * 2 / n) * 0.62, am = (a0 + a1) / 2;
      const at = (a, zz) => [x + Math.cos(a) * radius, y + Math.sin(a) * radius, zz];
      tm.quad(at(a0, z), at(a1, z), at(a1, z + 0.022), at(a0, z + 0.022),
        [Math.cos(am), Math.sin(am), 0], color);
    }
  }
}

function addBarrelDecals(m, x, y, z0, r, rot) {
  const ink = '#20292b', n = 16;
  const mark = [[0, 0.12], [0.055, 0.035], [0.065, -0.015], [0, -0.12], [-0.065, -0.015], [-0.055, 0.035]];
  const radius = r * Math.cos(Math.PI / n) + 0.003;
  for (let i = 0; i < 4; i++) {
    const a = rot + Math.PI / n + i * Math.PI / 2, nx = Math.cos(a), ny = Math.sin(a);
    const tx = -ny, ty = nx, z = z0 + (2 * (BOX_H + PAL) - PAL) / 2;
    const pts = mark.map(([u, v]) => [x + nx * radius + tx * u, y + ny * radius + ty * u, z + v]);
    const mid = [x + nx * radius, y + ny * radius, z];
    for (let j = 0; j < pts.length; j++) m.tri(mid, pts[j], pts[(j + 1) % pts.length], [nx, ny, 0], ink);
  }
  const top = mark.map(([u, v]) => [x + u * Math.cos(rot) - v * Math.sin(rot), y + u * Math.sin(rot) + v * Math.cos(rot)]);
  m.poly(top, z0 + 2 * (BOX_H + PAL) - PAL + 0.01, ink);
}

// Pallet with box on top: three runners, five deck slats, a taped cardboard box with a lid.
// `dent`/`deco` decals go to the transparent mesh `tm` (drawn after, blended over the box top).
export function addPallet(m, x, y, r, z, pen, sink = 0) {
  const co = Math.cos(r), si = Math.sin(r), wood = parseColor(PALLET_COLOR), scale = BOX_SCALE, hx = BOX_HALF_X, hy = halfY(pen), z0 = z + PAL;
  for (const [off, hw] of palletRunnerDims(pen)) m.cuboid(x - si * off, y + co * off, r, hx, hw, z, z0 - 0.025, shade(wood, 0.82), {});
  SLATS.forEach((u, i) => m.cuboid(x + co * u * scale, y + si * u * scale, r, 0.075 * scale, hy, z0 - PALLET_DECK_H - sink, z0 - sink, shade(wood, i & 1 ? 1 : 0.92)));
}

// A box that tumbled lies on its side or upside down (`pen.tip`, `tipShow` while it rolls over) and may have lost its pallet
// (`pen.loose`, the pallet's own floor pose; `loose.bare` draws only the box, e.g. while the righting bot carries it). A toppled box is built upright, rolled about its pallet axis (local x) and set on the floor again.
// Upright boxes are rebuilt every frame; cache each distinct box (colour,
// damage, tape, decals, level) as a template mesh and stamp it out. The dent
// pattern is seeded from the pen (dentSeed, inside the key's pen JSON), not
// the level, so a box keeps its crumples wherever it sits; level stays in
// the key only because decals are seeded by level.
const boxCache = new Map();
function addBox(m, tm, x, y, r, z, col, pen, level) {
  const loose = pen?.loose, tilt = pen?.tipShow ?? [0, Math.PI / 2, Math.PI][pen?.tip || 0];
  if (!loose && !tilt && !m.tilt && m.append && tm.append) {
    // A leaking/refilling barrel changes oilFraction every frame; quantise
    // its level to 1/20 steps in the key so the template cache survives.
    let keyPen = pen;
    if (pen?.barrelPart === 'base') {
      const dropped = Math.max(0, Math.min(50, (pen.oilDropped || 0) + (pen.oilFraction || 0)));
      keyPen = { ...pen, barrelId: undefined, oilDropped: Math.round(dropped / 2.5) * 2.5, oilFraction: undefined };
    }
    const key = `${col}|${level}|${decalsEnabled() ? 1 : 0}|${JSON.stringify(keyPen ?? null)}`;
    let template = boxCache.get(key);
    if (!template) {
      if (boxCache.size > 512) boxCache.clear();
      template = { om: new Mesh(), tm: new Mesh() };
      addParts(template.om, template.tm, 0, 0, 0, 0, col, pen, level, true);
      boxCache.set(key, template);
    }
    m.append(template.om, x, y, z, r);
    tm.append(template.tm, x, y, z, r);
    return;
  }
  if (loose && !loose.bare && !loose.body) {
    // A separated pallet has its own floor/body pose. Never put it through
    // the box's rigid-body pose: while it is a pallet body scene.js draws it
    // separately; at rest it lies flat where physics left it.
    const pose = m.pose, tilt = m.tilt;
    m.pose = null; m.tilt = undefined;
    addPallet(m, loose.x, loose.y, loose.a, loose.lift || 0, pen);
    m.pose = pose; m.tilt = tilt;
  }
  if (!tilt) { addParts(m, tm, x, y, r, z, col, pen, level, !loose); return; }
  const barrel = pen?.barrelPart === 'base', zb = z;
  const full = barrel ? 2 * (BOX_H + PAL) : BOX_H + PAL, ht = loose ? full - PAL : full, half = ht / 2;
  const dz = Math.abs(Math.cos(tilt)) * half + Math.abs(Math.sin(tilt)) * (barrel && loose ? 0.4 : halfY(pen));
  m.tilt = tm.tilt = { x, y, z: zb + half, r, c: Math.cos(tilt), s: Math.sin(tilt), dz: dz - half };
  addParts(m, tm, x, y, r, z, col, { ...pen, tip: 0, tipShow: undefined, loose: undefined }, level, !loose);
  m.tilt = tm.tilt = null;
}

// Fork-entry tape on a box lid: white with a dark edge, readable on every
// color. Shared by closed and open-top boxes.
function addLidTape(m, x, y, r, halfLength, zBottom, zTop) {
  const scale = BOX_SCALE;
  m.cuboid(x, y, r, 0.095 * scale, halfLength - 0.002 * scale, zBottom - 0.001, zTop - 0.002, '#2b2b2b');
  m.cuboid(x, y, r, 0.07 * scale, halfLength + 0.002 * scale, zBottom - 0.002, zTop, '#f5f5f5');
}

function addParts(m, tm, x, y, r, z, col, pen, level, withPallet) {
  const co = Math.cos(r), si = Math.sin(r);
  const scale = BOX_SCALE, hx = BOX_HALF_X, hy = halfY(pen);
  const z0 = withPallet ? z + PAL : z, z1 = z0 + BOX_H;
  if (withPallet) addPallet(m, x, y, r, z, pen, m.tilt ? 0.004 : 0); // tumbled: deck sinks a hair so it does not z-fight the box face it rests against
  const dented = !!pen?.dent;
  const base = parseColor(COLORS[col]);
  const body = dented ? shade(base, 0.82) : base;
  if (pen?.barrelPart === 'base') {
    const top = z0 + 2 * BOX_H + PAL;
    // The barrel is really transparent: the dark part is the oil itself, and
    // the empty upper part shows as a light grey shell. Sharp boundary at
    // the quantised level (matching the template cache key).
    const dropped = Math.max(0, Math.min(50, (pen.oilDropped || 0) + (pen.oilFraction || 0)));
    const levelFrac = 1 - Math.round(dropped / 2.5) * 2.5 / 50;
    const fillZ = z0 + levelFrac * (top - z0);
    // A repaired (taped) barrel reads lighter all over, with tape stripes
    // around the cylinder instead of a square film wrap. The fill is only
    // lightened partway so the dark-oil / light-shell level stays readable.
    const taped = !!pen.tape;
    const fill = taped ? mix(body, WHITE, 0.3) : body;
    const shell = taped ? mix(parseColor('#c9ced1'), WHITE, 0.22) : '#c9ced1';
    const ring = taped ? mix(parseColor('#a8afb0'), WHITE, 0.25) : '#a8afb0';
    if (levelFrac > 0) m.cylinder(x, y, z0, fillZ, 0.38, fill, 16, r);
    if (levelFrac < 1) m.cylinder(x, y, Math.max(z0, fillZ), top, 0.38, shell, 16, r);
    for (const h of [0.26, 0.74]) {
      const rz = z0 + h * (top - z0);
      m.cylinder(x, y, rz, rz + 0.035, 0.395, ring, 16, r);
      m.poly(Array.from({ length: 16 }, (_, i) => [x + Math.cos(r + i * Math.PI / 8) * 0.395, y + Math.sin(r + i * Math.PI / 8) * 0.395]), rz, ring, false);
    }
    m.disc(x, y, top + 0.008, 0.13, ring, 12);
    m.poly(Array.from({ length: 16 }, (_, i) => [x + Math.cos(r + i * Math.PI / 8) * 0.38, y + Math.sin(r + i * Math.PI / 8) * 0.38]), z0, levelFrac > 0 ? fill : shell, false); // solid base, tumbling or palletless
    if (taped) addBarrelTapeStripes(tm, x, y, r, z0, top - z0);
    if (decalsEnabled()) addBarrelDecals(m, x, y, z0, 0.38, r);
    return;
  }
  m.cuboid(x, y, r, hx, hy, z0, z1, body); // solid bottom in every pose: tumbling, resting, carried, photographed
  if (pen?.open) {
    m.cuboid(x, y, r, 0.4 * scale, 0.4 * scale, z1, z1 + 0.012, shade(body, 0.2), { bottom: false });
  } else {
    m.cuboid(x, y, r, 0.46 * scale, hy - 0.04 * scale, z1, z1 + 0.012, shade(mix(body, WHITE, 0.18), 1), { bottom: false });
    if (pen?.wide) m.cuboid(x, y, r, 0.505 * scale, 0.012 * scale, z0 - 0.001, z1 + 0.016, shade(body, 0.55)); // seam between the two pallets, across the underside too
  }
  addLidTape(m, x, y, r, hy + 0.004 * scale, z0, z1 + 0.018);
  const top = z1 + (pen?.open ? 0.03 : 0.02);
  const place = (u, v) => [x + (u * co - v * si) * scale, y + (u * si + v * co) * scale];
  if (pen?.tape && !pen.wide && !pen.barrelPart) addFilmWrap(tm, x, y, r, z0, hx, hy);
  if (dented) for (const poly of topShapes(pen, dentSeedFor(pen, col))) tm.poly(poly.map(([u, v]) => place(u, v)), top, [...parseColor(DENT_FILL).slice(0, 3), 0.6]);
  if (pen?.tape) for (const poly of tapeShapes(pen)) tm.poly(poly.map(([u, v]) => place(u, v)), top + 0.002, [...parseColor(TAPE_FILL).slice(0, 3), 0.9]);
  if (pen?.open && decalsEnabled()) {
    // The "do not stack" sign appears only on the two pallet-entry sides.
    const corners = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
    for (const k of OPEN_BOX_DECAL_EDGES) {
      const [a, b] = [place(...corners[k]), place(...corners[(k + 1) % 4])];
      const du = corners[(k + 1) % 4][0] - corners[k][0], dv = corners[(k + 1) % 4][1] - corners[k][1];
      const nx = dv * co + du * si, ny = dv * si - du * co;
      for (const d of boxDecalShapes(4)) tm.vpoly(a[0], a[1], b[0], b[1], nx, ny, 0.008, d.pts.map(([u, v]) => [0.5 - u * 0.46, (z0 + z1) / 2 + v * BOX_H * 0.92]), d.fill);
    }
  }
  if (decalsEnabled()) {
    for (const d of boxDecalShapes(boxDeco(pen, col, level))) tm.poly(d.pts.map(([u, v]) => place(u * 0.4, -v * 0.4)), top - 0.006, d.fill); // below a tine tip at the next fork height
  }
}

// Stack with a pallet under every box; level h sits at height h * (BOX_H + PAL).
// Boxes from index `from` up are drawn `extra` levels higher (a stack still being lowered).
export function addStack(m, tm, x0, y0, rots, layers, level, offs = [], from = 0, extra = 0, pens = [], lean = null, pose = null) {
  layers.forEach((col, i) => {
    if (pens[i]?.barrelPart === 'top') return;
    const x = x0 + (offs[i]?.x || 0), y = y0 + (offs[i]?.y || 0);
    const z = (level + i + (i >= from ? extra : 0)) * (BOX_H + PAL);
    if (pose) {
      // Geometry built centred on the body, then exact quaternion pose.
      const hz = layers.length * (BOX_H + PAL) / 2;
      m.pose = tm.pose = { x: x0, y: y0, z: pose.z + hz, q: pose.q };
      addBox(m, tm, x0, y0, 0, pose.z + i * (BOX_H + PAL), col, { ...pens[i], tip: 0, tipShow: undefined }, i);
      m.pose = tm.pose = null;
    } else if (lean?.angle && i >= lean.from) {
      // Edge lift: rotate the propped group about its downhill pivot edge,
      // raised side opposite the fall direction. Mesh tilt rolls about the
      // horizontal axis (cos r, sin r); r chosen so +lateral is uphill.
      m.tilt = tm.tilt = { x: lean.pivotX ?? x, y: lean.pivotY ?? y, z: lean.from * (BOX_H + PAL),
        r: Math.atan2(lean.dx, -lean.dy), c: Math.cos(lean.angle), s: Math.sin(lean.angle), dz: 0 };
      addBox(m, tm, x, y, rots[i] ?? 0, z, col, pens[i], i);
      m.tilt = tm.tilt = null;
    } else addBox(m, tm, x, y, rots[i] ?? 0, z, col, pens[i], i);
  });
}

let bareForks = false; // cabin view only: draw just the carriage and tines
export function setBareForks(on) { bareForks = !!on; }
export function bareForksEnabled() { return bareForks; }

const driverMotion = new WeakMap();

// Draw a small square-section limb between two world-space joints.
function driverLimb(m, a, b, width, color, twist = null, cap = false) {
  const d = b.map((v, i) => v - a[i]), len = Math.hypot(...d);
  if (len < 1e-6) return;
  const n = d.map(v => v / len), h = Math.hypot(n[0], n[1]);
  let u = h > 1e-6 ? [-n[1] / h, n[0] / h, 0] : [1, 0, 0];
  if (twist !== null) {
    const facing = [Math.cos(twist), Math.sin(twist), 0], dot = facing[0] * n[0] + facing[1] * n[1];
    const projected = facing.map((v, i) => v - dot * n[i]), len = Math.hypot(...projected);
    if (len > 1e-6) u = projected.map(v => v / len);
  }
  const v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
  const at = (p, s, t) => p.map((x, i) => x + width * (s * u[i] + t * v[i]));
  const c = parseColor(color), signs = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (let i = 0; i < 4; i++) {
    const [s, t] = signs[i], [s1, t1] = signs[(i + 1) % 4];
    const normal = u.map((x, j) => x * (s + s1) / 2 + v[j] * (t + t1) / 2);
    m.quad(at(a, s, t), at(b, s, t), at(b, s1, t1), at(a, s1, t1), normal, c);
  }
  if (cap) m.quad(at(b, -1, -1), at(b, 1, -1), at(b, 1, 1), at(b, -1, 1), n, c);
}

// The pose is visual-only and keyed by truck so multiple views share the same lever motion.
export function addDriver(m, g, camera, hideHead = false) {
  const f = g.fl, dz = liftDz(g), clock = g.clock ?? 0;
  let motion = driverMotion.get(g.truck);
  if (!motion || clock < motion.clock) motion = { clock, height: g.hf, lever: 0 };
  else if (clock > motion.clock) {
    motion.lever = Math.sign(g.hf - motion.height);
    motion.clock = clock;
    motion.height = g.hf;
  }
  driverMotion.set(g.truck, motion);
  const lever = motion.lever || Math.sign((g.hy ?? g.hf) - g.hf);
  const world = ([x, y, z]) => { const p = toWorld(f, x, y); return [p.x, p.y, z + dz]; };
  const limb = (a, b, w, c, twist, cap) => driverLimb(m, world(a), world(b), w, c, twist, cap);
  const box = (p, hx, hy, z0, z1, color, angle = 0) => {
    const q = toWorld(f, p[0], p[1]);
    m.cuboid(q.x, q.y, f.a + angle, hx, hy, z0 + dz, z1 + dz, color);
  };
  const eye = camera?.eye;
  const dx = eye ? eye[0] - f.x : 0, dy = eye ? eye[1] - f.y : 0;
  const co = Math.cos(f.a), si = Math.sin(f.a);
  const ex = eye ? dx * co + dy * si : -0.75, ey = eye ? -dx * si + dy * co : 0;
  const ez = eye ? eye[2] - dz : 1.05;
  const pose = camera?.pose;
  const yaw = pose?.r ? Math.atan2(-pose.r[0], pose.r[1]) - f.a : 0;
  const headBox = (hx, hy, z0, z1, color, face = false) => {
    const c = Math.cos(f.a), s = Math.sin(f.a);
    const axes = pose?.f && pose.r && pose.u ? [pose.f, pose.r, pose.u] : [[c, s, 0], [-s, c, 0], [0, 0, 1]];
    const origin = world([ex, ey, ez]), colorValue = parseColor(color);
    const at = (x, y, z) => origin.map((v, i) => v + x * axes[0][i] + y * axes[1][i] + z * axes[2][i]);
    const corners = [[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]];
    for (let i = 0; i < 4; i++) {
      const [x0, y0] = corners[i], [x1, y1] = corners[(i + 1) % 4];
      const normal = i === 0 ? axes[1].map(v => -v) : i === 1 ? axes[0] : i === 2 ? axes[1] : axes[0].map(v => -v);
      m.quad(at(x0, y0, z0), at(x1, y1, z0), at(x1, y1, z1), at(x0, y0, z1), normal, colorValue);
    }
    m.quad(at(-hx, -hy, z1), at(hx, -hy, z1), at(hx, hy, z1), at(-hx, hy, z1), axes[2], colorValue);
    m.quad(at(-hx, -hy, z0), at(hx, -hy, z0), at(hx, hy, z0), at(-hx, hy, z0), axes[2].map(v => -v), colorValue);
    if (face) {
      const ink = parseColor('#30211b'), x = hx + 0.001;
      const mark = (y0, y1, low, high) => m.quad(at(x, y0, low), at(x, y1, low), at(x, y1, high), at(x, y0, high), axes[0], ink);
      for (const y of [-0.045, 0.045]) mark(y - 0.012, y + 0.012, 0.025, 0.048);
      mark(-0.027, 0.027, -0.035, -0.026);
    }
  };
  const shoulder = (side) => [ex - Math.sin(yaw) * side * 0.17, ey + Math.cos(yaw) * side * 0.17, ez - 0.16];
  const hip = [-0.75, 0, 0.65], shirt = '#e8932d', skin = '#d4a074', pants = '#344b60';
  limb(hip, [ex, ey, ez - 0.15], 0.14, shirt, yaw + f.a, true);
  if (!hideHead) {
    headBox(0.105, 0.105, -0.08, 0.11, skin, true);
    headBox(0.12, 0.12, 0.10, 0.14, '#e8be43');
  }
  for (const s of [-1, 1]) {
    limb([-0.75, s * 0.11, 0.64], [-0.43, s * 0.11, 0.52], 0.065, pants);
    limb([-0.43, s * 0.11, 0.52], [-0.31, s * 0.11, 0.25], 0.055, pants);
  }
  // Wheel lies in the driver's Y/Z plane; several wheel revolutions span full steering lock.
  const center = [-0.75 + (0.20 + 0.75) * 2 / 3, -0.08 * 2 / 3, 0.70], radius = 0.13, spin = f.steer / FL.maxSteer * Math.PI * 4;
  const rim = (angle) => [center[0], center[1] + radius * Math.cos(angle), center[2] + radius * Math.sin(angle)];
  limb([center[0] + 0.04, center[1], 0.58], center, 0.025, '#444a50');
  const rimColor = parseColor('#262b30'), half = 0.012;
  const ringPoint = (angle, rad, x) => world([center[0] + x, center[1] + rad * Math.cos(angle), center[2] + rad * Math.sin(angle)]);
  const axis = [co, si, 0];
  for (let i = 0; i < 12; i++) {
    const a0 = i * Math.PI / 6, a1 = (i + 1) * Math.PI / 6, mid = (a0 + a1) / 2;
    const radial = [-si * Math.cos(mid), co * Math.cos(mid), Math.sin(mid)];
    for (const side of [-1, 1]) {
      m.quad(ringPoint(a0, radius - half, side * half), ringPoint(a1, radius - half, side * half),
        ringPoint(a1, radius + half, side * half), ringPoint(a0, radius + half, side * half), axis.map(v => v * side), rimColor);
      m.quad(ringPoint(a0, radius + side * half, -half), ringPoint(a1, radius + side * half, -half),
        ringPoint(a1, radius + side * half, half), ringPoint(a0, radius + side * half, half), radial.map(v => v * side), rimColor);
    }
  }
  for (let i = 0; i < 3; i++) {
    const angle = spin + i * Math.PI * 2 / 3;
    limb(center, [center[0], center[1] + (radius - half) * Math.cos(angle), center[2] + (radius - half) * Math.sin(angle)], 0.009, '#737a7e');
  }
  const leftHand = rim(spin + Math.PI / 2);
  const leverBase = [center[0], 0.34 * 2 / 3, 0.50], rightHand = [center[0] - lever * 0.07, leverBase[1], 0.68];
  limb(leverBase, rightHand, 0.015, '#53595d');
  box(rightHand, 0.025, 0.025, rightHand[2] - 0.04, rightHand[2] + 0.04, '#25292c');
  for (const [s, hand] of [[-1, leftHand], [1, rightHand]]) {
    const sh = shoulder(s), elbow = [(sh[0] + hand[0]) / 2 - 0.08, (sh[1] + hand[1]) / 2 + s * 0.06, (sh[2] + hand[2]) / 2 - 0.08];
    limb(sh, elbow, 0.035, shirt);
    limb(elbow, hand, 0.028, skin);
    box(hand, 0.035, 0.035, hand[2] - 0.03, hand[2] + 0.03, skin);
  }
}

// Forklift: wheels, chassis, counterweight, mast, and overhead guard.
// Height of the tines' top (world z) under a lifted truck, 0 for a truck on the floor.
const liftDz = (g) => { const h = liftedHf(g); return h == null ? 0 : h * (BOX_H + PAL); };

let forkliftGeometry;
function rigidForklift() {
  if (forkliftGeometry) return forkliftGeometry;
  const parts = Object.fromEntries(['body', 'counter', 'seat', 'mast0', 'posts0', 'mast1', 'posts1', 'roof', 'roofDetail'].map(k => [k, new Mesh()]));
  const W = FL.halfW;
  const box = (part, x0, y0, x1, y1, z0, z1, color = WHITE) =>
    parts[part].cuboid((x0 + x1) / 2, (y0 + y1) / 2, 0, Math.abs(x1 - x0) / 2, Math.abs(y1 - y0) / 2, z0, z1, color);
  const prism = (part, points, z0, z1) => {
    const mesh = parts[part];
    mesh.poly(points, z1, WHITE);
    mesh.poly(points, z0, WHITE, false);
    for (let i = 0; i < points.length; i++) {
      const [x0, y0] = points[i], [x1, y1] = points[(i + 1) % points.length];
      const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy);
      mesh.quad([x0, y0, z0], [x1, y1, z0], [x1, y1, z1], [x0, y0, z1], [dy / len, -dx / len, 0], WHITE);
    }
  };
  prism('body', [[FL.back, -0.27], [-1.25, -0.27], [-1.05, -W], [FL.front, -W],
    [FL.front, W], [-1.05, W], [-1.25, 0.27], [FL.back, 0.27]], 0.15, 0.5);
  prism('counter', [[FL.back, -0.39], [FL.back + 0.55, -W], [FL.back + 0.55, W], [FL.back, 0.39]], 0.5, 0.85);
  box('seat', -0.9, -0.3, -0.2, 0.3, 0.5, 0.6, '#2b2e33');
  box('seat', -1.0, -0.3, -0.85, 0.3, 0.6, 1.05, '#2b2e33');
  const pw = 0.04, mw = 0.06;
  for (const [i, s] of [-1, 1].entries()) {
    box(`mast${i}`, FL.front - 0.115, s * 0.38 - mw * 0.9, FL.front + 0.015, s * 0.38 + mw * 0.9, 0.5, 1.5, '#555');
    for (const px of [-1.1, -0.05]) box(`posts${i}`, px - pw, s * 0.42 - pw, px + pw, s * 0.42 + pw, 0.5, 1.15 + CAB_RAISE, '#37474f');
  }
  box('roof', -1.2, -0.5, 0.05, 0.5, 1.15 + CAB_RAISE, 1.25 + CAB_RAISE);
  // Cream roof detail, restored as the height display's backdrop (addRoofDisplay): the old detail
  // panel, widened a touch so the whole digit fits on it. No red triangle — the digit owns the area.
  box('roofDetail', -1.14, -0.42, -0.01, 0.42, 1.25 + CAB_RAISE, 1.27 + CAB_RAISE, '#fff3c4');
  forkliftGeometry = parts;
  return parts;
}

// Roof display: 14-segment glyphs on the cream roof detail, three channels at once plus a
// parking-assist mode (any load hovering over a drop point, zone-centre guide, full strength, digit and
// alternative arrow suppressed, weak arrival X kept — see parkingAssist in repairhint.js) — the height
// digit (1-5, tallest stack in the sensor zone) at full strength, and under it two navigation
// arrows (one lit inner segment each pointing the way, or an X inside the arrival radius)
// dimmed to ROOF_NAV_STRENGTH: the ordinary zone/parking arrow in the truck's shifted segment
// hue, and the alternative repair/sorter arrow in the mirrored hue. Close-quarters height
// reads first and guidance stays present as a pale layer in the digit's cavities. Each segment
// is one lamp: navigation always drives it to ROOF_NAV_STRENGTH (40%), with or without a digit,
// the height digit drives it to full, and a segment lit by several channels shows the
// strongest — never above full — so navigation is visible only where the digit does not light,
// and less visible while the height warning is on. Where both arrows want one segment the
// alternative channel carries the colour. roofGlyphs in repairhint.js decides all channels. Lit segments use the truck's
// shifted segment hue (see forklift.js), each with a thin dark outline so the form reads even
// where segment/cream luminance contrast is weak (cyan on cream); the navigation outline is
// the same full dark — outline carries form, fill carries strength. All fourteen segments ghost when unlit,
// paler and thinner than the lit ones, so off reads as an unlit 14-segment display. Glyph top
// points at the truck front, glyph right is the truck's right; templates cached per digit/nav/alt
// combination as submeshes per strength level, white and tinted per truck at append.
// Segment names follow the 14-segment diagram: A top, B/C right outer, D bottom, E/F left outer,
// N/J middle split, G/L centre verticals, P/H/M/K diagonals (upper-left, upper-right, lower-left,
// lower-right). Digit forms are Gnutt's font chart, not the standard ones (1 = H B C, 3 has N off).
export const ROOF_GLYPHS = {
  off: '', 0: 'ABCDEFHM', 1: 'HBC', 2: 'ABNJED', 3: 'ABJCD', 4: 'FBNJC',
  5: 'AFNJCD', 6: 'AFNJECD', 7: 'ABC', 8: 'AFBNJECD', 9: 'AFBNJCD',
  N: 'G', NE: 'H', E: 'J', SE: 'K', S: 'L', SW: 'M', W: 'N', NW: 'P',
  X: 'PHMK', // arrival: all four inner diagonals — X marks the spot
};
// Navigation lamp strength (1 = digit strength): navigation lights its segment to 40%, the
// height digit to 100%, and no segment ever exceeds 100%.
export const ROOF_NAV_STRENGTH = 0.40;
const ROOF_CREAM = parseColor('#fff3c4'), ROOF_OUTLINE = parseColor('#1c2126');
// Emissive strength over the cream backdrop: 0 = cream, 1 = the colour itself. One lamp per
// segment, so strength caps at 1 however many channels light it.
export const roofStrengthColor = (color, strength) => {
  const k = Math.min(1, Math.max(0, strength));
  return [0, 1, 2].map((i) => ROOF_CREAM[i] + k * (color[i] - ROOF_CREAM[i])).concat(1);
};
// Segment centrelines in glyph coords: t across (glyph right = +t), s up (glyph top = +s),
// as [t0, s0, t1, s1] tip to tip. One table drives both displays: the roof glyph lies flat
// (s toward the truck front, t toward the truck's right) and the cabin box stands on the
// left A-pillar facing the driver (s up, t toward the truck's right as the driver sees it),
// so a digit reads the same way in both places and never mirrored.
function segmentLines(halfH, halfW, inset) {
  const top = halfH, mid = 0, bot = -halfH;
  const k = halfH / 0.52; // the small offsets below were tuned at the roof's halfH
  return {
    A: [-halfW + inset, top - inset, halfW - inset, top - inset],
    D: [-halfW + inset, bot + inset, halfW - inset, bot + inset],
    F: [-halfW + inset, mid + inset, -halfW + inset, top - inset],
    B: [halfW - inset, mid + inset, halfW - inset, top - inset],
    E: [-halfW + inset, bot + inset, -halfW + inset, mid - inset],
    C: [halfW - inset, bot + inset, halfW - inset, mid - inset],
    N: [-halfW + 0.03 * k, mid, -0.025 * k, mid],
    J: [0.025 * k, mid, halfW - 0.03 * k, mid],
    G: [0, mid + inset, 0, top - inset],
    L: [0, bot + inset, 0, mid - inset],
    P: [-halfW + 0.09 * k, top - 0.09 * k, -0.05 * k, mid + 0.05 * k],
    H: [halfW - 0.09 * k, top - 0.09 * k, 0.05 * k, mid + 0.05 * k],
    M: [-halfW + 0.09 * k, bot + 0.09 * k, -0.05 * k, mid - 0.05 * k],
    K: [halfW - 0.09 * k, bot + 0.09 * k, 0.05 * k, mid - 0.05 * k],
  };
}

// Glyph layers for one digit/nav combination on one display. `place(t, s, w)` maps glyph
// coords plus an out-of-plane offset to a truck-local point; `normal` is the display's
// outward face normal (ghost/outline shading; lit segments are emissive). Thicknesses are
// in glyph units. Submeshes are white, tinted per truck and strength level at append.
function glyphLayers(digit, nav, alt, park, seg, place, normal, th, outline, w) {
  const build = (names, thick, grow, off, shaded) => {
    const mesh = new Mesh();
    for (const name of names) {
      const [t0, s0, t1, s1] = seg[name];
      const dt = t1 - t0, ds = s1 - s0, base = Math.hypot(dt, ds);
      const len = base + grow * 2, t = thick + grow * 2;
      const ut = dt / base, us = ds / base; // length axis in glyph coords
      const mt = (t0 + t1) / 2, ms = (s0 + s1) / 2;
      // Pointed-end hexagon along the segment, thickness axis perpendicular.
      const pts = [[-len / 2, 0], [-len / 2 + t / 2, t / 2], [len / 2 - t / 2, t / 2],
        [len / 2, 0], [len / 2 - t / 2, -t / 2], [-len / 2 + t / 2, -t / 2]]
        .map(([u, v]) => place(mt + u * ut + v * us, ms + u * us - v * ut, off));
      for (let i = 1; i + 1 < pts.length; i++)
        mesh.tri(pts[0], pts[i], pts[i + 1], shaded ? normal : [0, 0, 0], WHITE);
    }
    return mesh;
  };
  const digitSegs = digit ? ROOF_GLYPHS[digit] : '';
  const navSegs = nav ? ROOF_GLYPHS[nav] : '';
  const altSegs = alt ? ROOF_GLYPHS[alt] : '';
  const parkSegs = park || ''; // parking assist names its segments directly, at digit strength
  const only = (names, other) => names.split('').filter((n) => !other.includes(n)).join('');
  const unlit = 'ABCDEFGHJKLMNP'.split('')
    .filter((n) => !digitSegs.includes(n) && !navSegs.includes(n) && !altSegs.includes(n) && !parkSegs.includes(n)).join('');
  // Ghost sits on the cream, outlines and lit segments above the ghost, the navigation layer
  // a hair below the digit layer where their geometry crosses. Ghost segments are thinner
  // than lit ones so the full ghost stays texture, not ornament; navigation segments are
  // bolder than digit segments, as the lone arrow was.
  const layer = (names, thick, ow, sw) => ({
    outline: build(names, thick, outline, ow, true),
    segment: build(names, thick, 0, sw, false), // emissive: readable in dark mode too
  });
  return {
    ghost: build(unlit, th.ghost, 0, w.ghost, true), // shaded, not emissive
    // A segment lit by both channels is the digit's lamp at full strength, geometry included:
    // it belongs to the digit layer, and navigation shows only in the segments left over.
    digit: layer(digitSegs, th.digit, w.digitOutline, w.digit),
    // Parking assist replaces the digit outright, at the digit's thickness and full
    // strength; the weak arrival X rides under it on its own diagonals.
    park: layer(parkSegs, th.digit, w.digitOutline, w.digit),
    // On a segment both arrows want, the alternative channel carries the colour (same
    // direction, the exception is the information); the ordinary arrow shows elsewhere.
    alt: layer(only(altSegs, digitSegs + parkSegs), th.nav, w.navOutline, w.nav),
    nav: layer(only(navSegs, digitSegs + altSegs + parkSegs), th.nav, w.navOutline, w.nav),
  };
}

const glyphMeshes = new Map();
function glyphMesh(digit, nav, alt, park) {
  const key = `${digit || ''}|${nav || ''}|${alt || ''}|${park || ''}`;
  let hit = glyphMeshes.get(key);
  if (hit) return hit;
  const cx = -0.575, roofZ = 1.25 + CAB_RAISE;
  // Cream detail top is roofZ + 0.02; the glyph layers sit just above it.
  hit = glyphLayers(digit, nav, alt, park, segmentLines(0.52, 0.36, 0.07),
    (t, s, w) => [cx + s, t, roofZ + w], [0, 0, 1],
    { ghost: 0.07, digit: 0.135, nav: 0.17 }, 0.022,
    { ghost: 0.024, navOutline: 0.0265, nav: 0.029, digitOutline: 0.027, digit: 0.03 });
  glyphMeshes.set(key, hit);
  return hit;
}

function appendGlyph(m, g, dz, mesh, digit, nav, alt, park) {
  const at = (sub, color) => m.append(sub, g.fl.x, g.fl.y, dz, g.fl.a, color);
  at(mesh.ghost, truckGhostColor(g.truck.color));
  if (!digit && !nav && !alt && !park) return;
  const seg = truckSegmentColor(g.truck.color);
  // Navigation always lights its lamp to ROOF_NAV_STRENGTH, digit or not; its outline stays
  // full dark like the digit's — the outline carries the form, the fill carries the strength,
  // so a 40% arrow (teal on cream especially) still reads. Ghost segments get no outline:
  // the off display stays texture, not a decorated plate. A segment lit by both channels is
  // in the digit layer at full strength — one lamp, capped at 100%.
  at(mesh.nav.outline, ROOF_OUTLINE);
  at(mesh.nav.segment, roofStrengthColor(seg, ROOF_NAV_STRENGTH));
  // The alternative arrow lights its lamp to the same 40%, in the mirrored segment hue.
  at(mesh.alt.outline, ROOF_OUTLINE);
  at(mesh.alt.segment, roofStrengthColor(truckAltSegmentColor(g.truck.color), ROOF_NAV_STRENGTH));
  at(mesh.digit.outline, ROOF_OUTLINE);
  at(mesh.digit.segment, seg);
  at(mesh.park.outline, ROOF_OUTLINE);
  at(mesh.park.segment, seg); // full strength, like the digit it replaces
}

function addRoofDisplay(m, g, dz) {
  const { digit, nav, alt, park } = roofGlyphs(g);
  appendGlyph(m, g, dz, glyphMesh(digit, nav, alt, park), digit, nav, alt, park);
}

// Cabin display: the same 14-segment glyphs and lamp model in a small box on the inside of
// the left A-pillar (local y is the truck's right, so the left pillar is at y = -0.42),
// angled to face the driver's nominal eye, so the cabin shows the same height/navigation
// information as the roof. It replaces the dashboard's zone arrow (repair and sorter
// dashboard arrows remain). The box is part of the whole truck model: every truck carries
// it in every view — readable in the cabin, technically visible (too small to use) in
// chase/overview/minimap and on other trucks, glyphs live. Drawn outside the forklift
// body branch, so it stays visible with bare forks (floating where the pillar
// was — the price of that setting); in the normal cabin a short bracket arm ties it to
// the pillar. Glyph right is the driver's right and glyph top is up: right × up points
// away from the driver, so digits read correctly, never mirrored.
const CAB_EYE = [-0.75, 0, 1.05]; // nominal driver eye, truck local (camera.js EYE_X/EYE_Z)
export const CAB_DISPLAY = (() => {
  const center = [-0.12, -0.335, 1.02]; // inside the left front pillar, cz ~1.02
  const toEye = CAB_EYE.map((v, i) => v - center[i]);
  const flat = Math.hypot(toEye[0], toEye[1]);
  const normal = [toEye[0] / flat, toEye[1] / flat, 0]; // face normal, toward the driver
  const right = [normal[1], -normal[0], 0]; // glyph right: right × up = -normal (away from driver)
  return {
    center, normal, right, up: [0, 0, 1],
    height: 0.26, width: 0.20, depth: 0.035, // the smaller box from the mockup
    glyphHalfH: 0.10, glyphHalfW: 0.10 * 0.36 / 0.52,
    pillar: [-0.05, -0.42, 1.02], // left front pillar centreline at box height
  };
})();
const cabGlyphMeshes = new Map();
let cabHousingMesh = null;
function cabGlyphMesh(digit, nav, alt, park) {
  const key = `${digit || ''}|${nav || ''}|${alt || ''}|${park || ''}`;
  let hit = cabGlyphMeshes.get(key);
  if (hit) return hit;
  const { center, normal, right } = CAB_DISPLAY;
  const scale = CAB_DISPLAY.glyphHalfH / 0.52;
  const place = (t, s, w) => [0, 1, 2].map((i) => center[i] + right[i] * t + (i === 2 ? s : 0) + normal[i] * w);
  hit = glyphLayers(digit, nav, alt, park,
    segmentLines(CAB_DISPLAY.glyphHalfH, CAB_DISPLAY.glyphHalfW, 0.07 * scale),
    place, normal,
    { ghost: 0.07 * scale, digit: 0.135 * scale, nav: 0.17 * scale }, 0.022 * scale,
    { ghost: 0.021, navOutline: 0.022, nav: 0.023, digitOutline: 0.0225, digit: 0.024 });
  cabGlyphMeshes.set(key, hit);
  return hit;
}
function cabHousing() {
  if (cabHousingMesh) return cabHousingMesh;
  const { center, normal, right, height, width, depth } = CAB_DISPLAY;
  const mesh = new Mesh();
  const at = (t, s, w) => [0, 1, 2].map((i) => center[i] + right[i] * t + (i === 2 ? s : 0) + normal[i] * w);
  const hw = width / 2, hh = height / 2, hd = depth / 2;
  const housing = parseColor('#25292c');
  // Oriented box: front/back faces along the normal, sides along right/up.
  const face = (corners, n, color) => mesh.quad(...corners, n, color);
  face([at(-hw, -hh, hd), at(hw, -hh, hd), at(hw, hh, hd), at(-hw, hh, hd)], normal, housing);
  face([at(hw, -hh, -hd), at(-hw, -hh, -hd), at(-hw, hh, -hd), at(hw, hh, -hd)],
    normal.map((v) => -v), housing);
  face([at(-hw, -hh, -hd), at(-hw, -hh, hd), at(-hw, hh, hd), at(-hw, hh, -hd)],
    right.map((v) => -v), housing);
  face([at(hw, -hh, hd), at(hw, -hh, -hd), at(hw, hh, -hd), at(hw, hh, hd)], right, housing);
  face([at(-hw, hh, hd), at(hw, hh, hd), at(hw, hh, -hd), at(-hw, hh, -hd)], [0, 0, 1], housing);
  face([at(-hw, -hh, -hd), at(hw, -hh, -hd), at(hw, -hh, hd), at(-hw, -hh, hd)], [0, 0, -1], housing);
  // Cream backdrop inset on the front face, under the glyph (ghost sits just above it).
  const cw = width / 2 - 0.015, ch = height / 2 - 0.015;
  face([at(-cw, -ch, hd + 0.001), at(cw, -ch, hd + 0.001), at(cw, ch, hd + 0.001), at(-cw, ch, hd + 0.001)],
    normal, ROOF_CREAM);
  cabHousingMesh = mesh;
  return mesh;
}

export function addCabDisplay(m, g, bracket = true) {
  const dz = liftDz(g);
  m.append(cabHousing(), g.fl.x, g.fl.y, dz, g.fl.a);
  if (bracket) {
    // Short arm from the pillar to the back of the box, so it does not float in the
    // normal cabin. Bare forks draws the box only (the pillar is hidden there).
    const { center, normal, right, pillar, depth } = CAB_DISPLAY;
    const back = [0, 1, 2].map((i) => center[i] - right[i] * 0.05 - normal[i] * depth / 2);
    const world = ([x, y, z]) => { const p = toWorld(g.fl, x, y); return [p.x, p.y, z + dz]; };
    driverLimb(m, world(pillar), world(back), 0.018, '#46525a', null, true);
  }
  const { digit, nav, alt, park } = roofGlyphs(g);
  appendGlyph(m, g, dz, cabGlyphMesh(digit, nav, alt, park), digit, nav, alt, park);
}

export function addForklift(m, g, driverCamera = null, hideDriverHead = false, roofDisplay = false) {
  const f = g.fl, a = f.a, W = FL.halfW, pal = truckColor(g.truck.color);
  const dz = liftDz(g); // a truck on another's tines rides on top of them
  const box = (x0, y0, x1, y1, z0, z1, col, opts) => {
    const c = toWorld(f, (x0 + x1) / 2, (y0 + y1) / 2);
    m.cuboid(c.x, c.y, a, Math.abs(x1 - x0) / 2, Math.abs(y1 - y0) / 2, z0 + dz, z1 + dz, col, opts);
  };
  const wheel = (lx, ly, ang, r = 0.17) => {
    const c = toWorld(f, lx, ly);
    m.wheel(c.x, c.y, r + dz, a + ang, r, 0.1, '#1c1c1c', 12, -(f.roll || 0) / r);
  };
  wheel(FL.frontWheelX, -W - 0.02, 0, 0.2125);
  wheel(FL.frontWheelX, W + 0.02, 0, 0.2125);
  wheel(-FL.L, -W + 0.08, -f.steer);
  wheel(-FL.L, W - 0.08, -f.steer);
  const rigid = rigidForklift();
  const append = (part, color) => m.append(rigid[part], f.x, f.y, dz, a, color && parseColor(color));
  append('body', pal.body);
  append('counter', pal.counter);
  append('seat');
  addDriver(m, g, driverCamera, hideDriverHead);
  const mw = 0.06;
  for (const [i, s] of [-1, 1].entries()) {
    append(`mast${i}`);
    box(FL.front - 0.1, s * 0.3 - mw * 0.66, FL.front - 0.005, s * 0.3 + mw * 0.66, 0.505, Math.max(1.505, g.hf * (BOX_H + PAL) + 0.9), '#8a8f96'); // inner mast
    append(`posts${i}`);
  }
  const alert = crashBlink(g);
  const roofLamp = (s, col) => {
    const x0 = ROOF_LAMP_X - 0.11, x1 = ROOF_LAMP_X + 0.07;
    const y0 = s * ROOF_LAMP_Y - 0.085, y1 = s * ROOF_LAMP_Y + 0.085;
    const z0 = ROOF_LAMP_Z - 0.085, z1 = ROOF_LAMP_Z + 0.085, wall = 0.025;
    box(x0, y0, x1, y1, z1 - wall, z1, pal.body);
    box(x0, y0, x1, y1, z0, z0 + wall, pal.body);
    box(x0, y0, x1, y0 + wall, z0, z1, pal.body);
    box(x0, y1 - wall, x1, y1, z0, z1, pal.body);
    box(x0, y0, x0 + wall, y1, z0, z1, pal.body);
    box(ROOF_LAMP_X - 0.02, s * ROOF_LAMP_Y - 0.06, ROOF_LAMP_X + 0.1, s * ROOF_LAMP_Y + 0.06, ROOF_LAMP_Z - 0.06, ROOF_LAMP_Z + 0.06, col, { emissive: true });
  };
  if (alert && !theme().dark) for (const s of [-1, 1]) roofLamp(s, '#ff2a1a');
  if (theme().dark) {
    const tail = g.fl.gear === 'R' ? '#ffffff' : g.fl.brake ? '#ff2a1a' : '#6a0d0a';
    for (const s of [-1, 1]) {
      roofLamp(s, alert ? '#ff2a1a' : '#fff4cf');
      box(TAIL_X - 0.02, s * LAMP_Y - 0.08, TAIL_X + 0.1, s * LAMP_Y + 0.08, TAIL_Z - 0.04, TAIL_Z + 0.04, tail, { emissive: true });
    }
  }
  append('roof', pal.roof);
  append('roofDetail');
  if (roofDisplay) addRoofDisplay(m, g, dz);
}

// Fork carriage: backrest, upright shank and a blade with a tapered, thinner tip per tine.
export function addForks(m, g, hideMast = false) {
  const tz = g.hf * (BOX_H + PAL) + liftDz(g), col = theme().tine, a = g.fl.a;
  const { tineX0: x0, tineX1: x1, tineOff: off, tineHalf: hw } = FL;
  const cub = (lx0, ly0, lx1, ly1, z0, z1, c, emissive = false) => {
    const p = toWorld(g.fl, (lx0 + lx1) / 2, (ly0 + ly1) / 2);
    m.cuboid(p.x, p.y, a, (lx1 - lx0) / 2, (ly1 - ly0) / 2, z0, z1, c, emissive ? { emissive: true } : undefined);
  };
  const tipX = x1 - 0.3;
  for (const side of [-1, 1]) {
    const y = side * off;
    cub(x0 + 0.1, y - hw, tipX, y + hw, tz, tz + TINE_H, col);
    cub(tipX, y - hw * 0.55, x1, y + hw * 0.55, tz, tz + TINE_H * 0.5, col);
    cub(x0, y - hw, x0 + 0.1, y + hw, tz, tz + 0.5, col);
  }
  cub(x0 - 0.06, -off - hw, x0, off + hw, tz + 0.3, tz + 0.4, col);
  for (const s of [-0.45, -0.15, 0.15, 0.45]) cub(x0 - 0.035, s - 0.02, x0 - 0.005, s + 0.02, tz + 0.1, tz + 0.85, col);
  cub(x0 - 0.04, -0.48, x0, 0.48, tz + 0.82, tz + 0.86, col);
  cub(x0 - 0.06, -0.47, x0, 0.47, tz, tz + 0.06, col);
  if (hideMast) return;
  const mast = '#8a8f96', chain = '#3a3d42', top = Math.max(1.5, tz + 0.9);
  for (const s of [-1, 1]) {
    cub(x0 - 0.09, s * 0.45 - 0.025, x0 + 0.03, s * 0.45 + 0.025, tz + 0.065, tz + 0.87, col); // side plates wrapping the inner mast
    cub(x0 + 0.005, s * 0.3 - 0.012, x0 + 0.02, s * 0.3 + 0.012, tz + 0.86, top, chain); // lift chains up to the mast head
  }
  cub(x0 - 0.12, -0.38, x0 + 0.025, 0.38, top - 0.1, top - 0.045, mast); // mast head cross-member
}

export function addCarried(m, tm, g) {
  if (!g.carried) return;
  const p = toWorld(g.fl, FL.carryX, 0);
  addStack(m, tm, p.x, p.y, g.carriedRots.map((r) => r + g.fl.a), g.carried, (carriedDrawH(g) ?? 0) + carriedJoltZ(g), carriedWorldOffs(g), 0, 0, g.carriedPen);
}
