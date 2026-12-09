import { repairable } from '../repair.js';
import { FL_SPEED, SPEED, turnTo, botHome, botDrawPos, bots, truckCircles, clearOfTrucks, beaconState } from './common.js';
import { buildGrid, plan, pathLength, REPLAN, KEEP_ROUTE, blockedAhead, followPath, pushOut, watchStuck, skipped, reachableWithoutTrucks, startTruckWait, reachableWithoutBots, yieldToBots } from './nav.js';
import { stepHead, settle, beaconPulse } from './state.js';
import { capturePhotoScene } from '../photo-scene.js';
import { BOX_HALF_X, BOX_H, PAL, halfY, pointRectDist } from '../geom.js';
import { addBotShape, addLightbar } from './mesh.js';
import { routeReady, routeResult } from './recovery.js';
import { playerOf } from './companion.js';
import { sightHits } from './loiter.js';

// ============================================================================
// 1. CONSTANTS & FACTORY
// ============================================================================

// Extra cost used by job selection to favour approach corners around a target stack.
export const CORNER_WEIGHT = 12;
// Preferred clearance from the camera to the stack, and maximum range from its centre.
export const PHOTO_CLEARANCE = 1, PHOTO_MAX_DIST = 3.5;
// Time, in seconds, to scan a stack from bottom to top.
export const BOX_SECS = 1.2;
// Duration of the inspection flash after a photo is taken.
export const FLASH_SECS = 0.35;
// Radius of the inspection bot's wheels, used to convert travel into wheel rotation.
export const WHEEL_R = 0.12;
// Maximum distance from a job target considered close enough to begin inspection.
export const AT_JOB = 0.35;
const LAMP_JOINT = [-0.12, 0.09, 0.65], LAMP_LENGTH = 0.23, LAMP_FRONT = LAMP_LENGTH * 2 / 3;
export const LAMP_MAX_SPEED = 3;
const LAMP_SPRING = 8;

// The inspection bot photographs every completed drop point once.
export function makeInspector(g) {
  if (!g.hatch) return null;
  const home = botHome(g.hatch);
  return {
    x: home.x, y: home.y, a: g.hatch.a, show: 0, mode: 'hidden',
    shooting: 0, flash: 0, roll: 0, state: 'loiter',
    task: null, job: null, debugTask: null, path: [], repath: 0, seen: [],
  };
}

// ============================================================================
// 2. SHAPE & MESH
// ============================================================================

export function inspectorBotShape(bot, boxH, pal, beacon = null, lit = true, g = null) {
  if (!bot || bot.show <= 0) return null;
  const sc = scanBeam(bot);
  const face = bot.a + Math.PI / 2;
  const spin = -(bot.roll || 0);
  const wheels = [];
  const cuboids = [
    [0, 0, 0.24, 0.2, 0.1, 0.45, '#f6f6f4'],
    [0.2, 0, 0.05, 0.18, 0.16, 0.4, '#111317'],
  ];
  const lenses = addLightbar(cuboids, { u: 0.09, hl: 0.045, hw: 0.2, midHw: 0.03, z0: 0.45, z1: 0.51, body: '#f6f6f4' }, beacon, lit);
  const lamp = inspectorLampPose(bot, g);
  const joint = LAMP_JOINT;
  const start = joint.map((v, i) => v - lamp.localDir[i] * (LAMP_LENGTH - LAMP_FRONT));
  const end = joint.map((v, i) => v + lamp.localDir[i] * LAMP_FRONT);
  const collar = joint.map((v, i) => v + lamp.localDir[i] * (LAMP_FRONT - 0.07));
  const links = [
    [[joint[0], joint[1], 0.45], joint, 0.035, '#555e60'],
    [start, end, 0.055, '#30383b'],
    [collar, end, 0.065, '#586363'],
  ];

  for (const v of [-0.25, 0.25]) {
    wheels.push([0, v, 0.12, 0.12, 0.05, '#1d2024', 12, spin]);
    const zc = 0.12 + 0.075 * Math.sin(spin);
    cuboids.push([
      0.075 * Math.cos(spin),
      v + Math.sign(v) * 0.052,
      0.02,
      0.003,
      zc - 0.02,
      zc + 0.02,
      '#8a929a',
    ]);
  }

  for (const v of [-0.085, 0.085]) {
    wheels.push([0.255, v, 0.3, 0.055, 0.004, '#ffffff', 14, 0, face]);
    wheels.push([0.257, v, 0.3, 0.04, 0.004, '#111317', 14, 0, face]);
  }

  const lensColor = sc ? '#ff3b3b' : bot.state === 'flee' ? '#ff6a4a' : '#2a3a52';
  wheels.push([0.26, 0, 0.24, 0.03, 0.006, lensColor, 12, 0, face]);

  let scan = null;
  if (sc) {
    const unitH = boxH + pal;
    const lens = [sc.lens.x, sc.lens.y, 0.24];
    const to = [sc.sx, sc.sy, 0.05 + sc.z * unitH];
    const cx = sc.aim.x + sc.fx * sc.sheet;
    const cy = sc.aim.y + sc.fy * sc.sheet;
    const top = sc.h * unitH;
    const edge = [-sc.fy * 0.6, sc.fx * 0.6];
    scan = { lens, to, cx, cy, top, edge };
  }

  return { cuboids, wheels, links, lamp, scan, lenses };
}

export function addInspectorMeshes(om, tm, g) {
  const b = g.inspector;
  if (!b || !g.hatch) return;
  const shape = inspectorBotShape(b, BOX_H, PAL, beaconState(b), beaconPulse(g), g);
  if (!shape) return;
  addBotShape(om, b, g.hatch, shape, tm);
  const { x, y, z, dir, active } = shape.lamp;
  const horizontal = Math.hypot(dir[0], dir[1]);
  const side = horizontal > 1e-6 ? [-dir[1] / horizontal * 0.052, dir[0] / horizontal * 0.052, 0] : [0.052, 0, 0];
  const up = [-dir[2] * side[1], dir[2] * side[0], horizontal * 0.052];
  const p = (a, c) => [x + a * side[0] + c * up[0], y + a * side[1] + c * up[1], z + c * up[2]];
  om.quad(p(-1, -1), p(1, -1), p(1, 1), p(-1, 1), active ? [0, 0, 0] : dir,
    active ? [1, 0.96, 0.81, 1] : [0.35, 0.35, 0.31, 1]);
  const sc = shape.scan;
  if (!sc) return;
  const [lx, ly, lz] = sc.lens, [tx, ty, tz] = sc.to, w = 0.012;
  const dx = tx - lx, dy = ty - ly, d = Math.hypot(dx, dy) || 1, px = -dy / d * w, py = dx / d * w;
  for (const [ox, oy, oz] of [[px, py, 0], [0, 0, w]]) {
    om.quad([lx - ox, ly - oy, lz - oz], [lx + ox, ly + oy, lz + oz], [tx + ox, ty + oy, tz + oz], [tx - ox, ty - oy, tz - oz], [0, 0, 0], [1, 48 / 255, 48 / 255, 1]);
  }
  om.disc(tx, ty, tz, 0.03, '#ff6060', 8);
  tm.quad([sc.cx + sc.edge[0], sc.cy + sc.edge[1], 0], [sc.cx - sc.edge[0], sc.cy - sc.edge[1], 0],
    [sc.cx - sc.edge[0], sc.cy - sc.edge[1], sc.top], [sc.cx + sc.edge[0], sc.cy + sc.edge[1], sc.top], [0, 0, 0], [1, 0.2, 0.2, 0.28]);
  om.quad([sc.cx + sc.edge[0], sc.cy + sc.edge[1], sc.top], [sc.cx - sc.edge[0], sc.cy - sc.edge[1], sc.top],
    [sc.cx - sc.edge[0], sc.cy - sc.edge[1], sc.top + 0.015], [sc.cx + sc.edge[0], sc.cy + sc.edge[1], sc.top + 0.015], [0, 0, 0], [1, 0.35, 0.35, 1]);
}

// ============================================================================
// 3. JOB LOGIC
// ============================================================================

// Laser scan of the stack being inspected, or null: `lens` the beam's origin (in front of the bot), `aim` the stack, `h` its height in boxes,
// `u` scan progress 0..1, `sx, sy` the beam's current target on the floor, `z` its height in boxes (0..h) and `sheet` the offset of the scan sheet.
export function scanBeam(b) {
  if (!b || !b.aim || b.show <= 0 || b.shooting <= 0) return null;
  const n = Math.max(1, b.aim.h), u = Math.min(1, b.shooting / BOX_SECS), dx = b.aim.x - b.x, dy = b.aim.y - b.y, d = Math.hypot(dx, dy) || 1;
  // the scan climbs one box at a time (w 0..1 within box i), bottom to top
  const i = Math.min(n - 1, Math.floor(u * n)), w = Math.min(1, u * n - i);
  const fx = dx / d, fy = dy / d, sw = 0.5 * Math.sin(w * Math.PI * 2), depth = 0.45 * Math.sin(w * Math.PI);
  return {
    lens: { x: b.x + Math.cos(b.a) * 0.3, y: b.y + Math.sin(b.a) * 0.3 }, aim: b.aim, h: b.aim.h, u, fx, fy,
    sx: b.aim.x - fy * sw + fx * depth, sy: b.aim.y + fx * sw + fy * depth, z: i + 0.5 + 0.35 * Math.sin(w * Math.PI * 2), sheet: depth,
  };
}

function idleLampTarget(g, b) {
  if (!g || b.state !== 'loiter' || b.task || b.show <= 0) return null;
  const targets = [
    ...(g.stacks || []).filter((s) => s.layers?.length).map((s) => ({ x: s.x, y: s.y, z: s.layers.length * (BOX_H + PAL) / 2 })),
    ...bots(g).filter((other) => other !== b && other.show > 0).map((other) => ({ x: other.x, y: other.y, z: 0.35 })),
  ].map((target) => ({ ...target, d: Math.hypot(target.x - b.x, target.y - b.y) }))
    .filter((target) => target.d > 0.1 && target.d <= 4)
    .sort((a, c) => a.d - c.d).slice(0, 4);
  if (!targets.length) return null;
  const time = Math.max(0, g.clock || 0), index = Math.floor(time / 3), t = Math.min(1, (time % 3) / 0.6);
  const smooth = t * t * (3 - 2 * t), from = targets[(index + targets.length - 1) % targets.length], to = targets[index % targets.length];
  const a = Math.atan2(from.y - b.y, from.x - b.x), next = Math.atan2(to.y - b.y, to.x - b.x);
  const angle = a + Math.atan2(Math.sin(next - a), Math.cos(next - a)) * smooth, d = from.d + (to.d - from.d) * smooth;
  return { x: b.x + Math.cos(angle) * d, y: b.y + Math.sin(angle) * d, z: from.z + (to.z - from.z) * smooth };
}

export function inspectorLampPose(b, g = null, useSpring = true) {
  const sc = scanBeam(b), target = sc ? { x: sc.aim.x, y: sc.aim.y, z: sc.h * (BOX_H + PAL) / 2 } : idleLampTarget(g, b);
  const c = Math.cos(b.a), s = Math.sin(b.a), pos = botDrawPos(b, g?.hatch);
  const joint = [pos.x + LAMP_JOINT[0] * c - LAMP_JOINT[1] * s, pos.y + LAMP_JOINT[0] * s + LAMP_JOINT[1] * c, (pos.z || 0) + LAMP_JOINT[2]];
  const delta = target ? [target.x - joint[0], target.y - joint[1], target.z - joint[2]] : [c, s, 0];
  const length = Math.hypot(...delta) || 1;
  let dir = delta.map((v) => v / length);
  const pose = useSpring && b.lampPose;
  if (pose && Number.isFinite(pose.yaw) && Number.isFinite(pose.pitch)) {
    const cp = Math.cos(pose.pitch);
    dir = [Math.cos(pose.yaw) * cp, Math.sin(pose.yaw) * cp, Math.sin(pose.pitch)];
  }
  const localDir = [dir[0] * c + dir[1] * s, -dir[0] * s + dir[1] * c, dir[2]];
  return { x: joint[0] + dir[0] * LAMP_FRONT, y: joint[1] + dir[1] * LAMP_FRONT, z: joint[2] + dir[2] * LAMP_FRONT, dir, localDir, target, active: !!sc };
}

function stepLamp(g, b, dt) {
  if (b.show <= 0) { delete b.lampPose; return; }
  const { dir } = inspectorLampPose(b, g, false);
  const yaw = Math.atan2(dir[1], dir[0]), pitch = Math.atan2(dir[2], Math.hypot(dir[0], dir[1]));
  if (!Number.isFinite(b.lampPose?.yaw) || !Number.isFinite(b.lampPose?.pitch)) {
    b.lampPose = { yaw, pitch, vyaw: 0, vpitch: 0 };
  }
  const pose = b.lampPose;
  if (dt <= 0) return;
  const decay = Math.exp(-LAMP_SPRING * dt), next = {};
  for (const [axis, goal] of [['yaw', yaw], ['pitch', pitch]]) {
    const velocity = `v${axis}`, offset = axis === 'yaw'
      ? Math.atan2(Math.sin(pose[axis] - goal), Math.cos(pose[axis] - goal)) : pose[axis] - goal;
    const v = Number.isFinite(pose[velocity]) ? pose[velocity] : 0, k = v + LAMP_SPRING * offset;
    next[axis] = goal + (offset + k * dt) * decay;
    next[velocity] = (v - LAMP_SPRING * k * dt) * decay;
  }
  const dyaw = Math.atan2(Math.sin(next.yaw - pose.yaw), Math.cos(next.yaw - pose.yaw)), dpitch = next.pitch - pose.pitch;
  const distance = Math.hypot(dyaw, dpitch), limit = Math.min(1, LAMP_MAX_SPEED * dt / (distance || 1));
  pose.yaw += dyaw * limit;
  pose.pitch += dpitch * limit;
  const speed = Math.hypot(next.vyaw, next.vpitch), speedLimit = Math.min(1, LAMP_MAX_SPEED / (speed || 1));
  pose.vyaw = next.vyaw * speedLimit;
  pose.vpitch = next.vpitch * speedLimit;
  if (Math.abs(pose.pitch) > Math.PI / 2) {
    pose.pitch = Math.sign(pose.pitch) * Math.PI / 2;
    pose.vpitch = 0;
  }
}

export function inspectorFlashlight(b, g = null) {
  if (!b || b.show <= 0) return null;
  const pose = inspectorLampPose(b, g);
  if (!pose.active) return null;
  const { x, y, z, target } = pose;
  const distance = Math.hypot(target.x - x, target.y - y, target.z - z);
  const dir = pose.dir.map((v) => v * distance);
  return { x, y, z, dir, r: Math.hypot(...dir) + 3, col: [1.4, 1.32, 1.1], cone: 0.35, decay: 1.1, lowShadow: true };
}

// Fingerprint of a floor stack's exact arrangement: any nudge changes it.
export const stackSig = (s) => (s ? [s.x, s.y, ...s.layers, ...(s.rots || []), ...(s.offs || []).flatMap((o) => [o.x, o.y])].map((v) => (typeof v === 'number' ? Math.round(v * 1000) : v)).join(',') : '');

export const zoneKey = (z) => `${z.x},${z.y},${z.color}`;

export function currentInspection(g, z, stack) {
  const bot = g.inspector, key = zoneKey(z), photo = bot?.photos?.[key];
  if (!stack || stack.touched || !bot?.seen?.includes(key) || bot.sigs?.[key] !== stackSig(stack)
      || typeof photo?.ok !== 'boolean' || (g.hard && photo.pens?.[0]?.shift === undefined)) return null;
  return photo;
}

// Completed drop points that have not been photographed yet.
export function pendingZones(g, done, stackAt = (z) => g.stacks.find((s) => Math.hypot(s.x - z.x, s.y - z.y) < 0.5)) {
  const insp = g.inspector;
  if (!insp) return [];
  const doneKeys = new Set(done.map(zoneKey));
  // a stack that was touched since its photo (nudged, straightened, re-placed) is inspected again
  const changed = new Set(done.filter((z) => {
    const key = zoneKey(z), q = stackAt(z);
    const photo = insp.photos?.[key];
    const outdated = insp.seen.includes(key) && (typeof photo?.ok !== 'boolean' || (g.hard && photo.pens?.[0]?.shift === undefined));
    if (outdated) for (const p of q?.pen || []) delete p.inspected;
    return outdated || q?.touched || insp.sigs?.[key] !== stackSig(q);
  }).map(zoneKey));
  insp.seen = insp.seen.filter((k) => doneKeys.has(k) && !changed.has(k)); // a drop point that was undone is inspected again once it is completed anew
  if (insp.photos) for (const k of Object.keys(insp.photos)) if (!insp.seen.includes(k)) delete insp.photos[k];
  return done.filter((z) => !insp.seen.includes(zoneKey(z)));
}

function findInspectorJobs(g, bot, done, stackAt) {
  const trucks = truckCircles(g);
  return pendingZones(g, done, stackAt)
    .filter((z) => clearOfTrucks(z, trucks))
    .filter((z) => !skipped(g, bot, zoneKey(z)))
    .map((zone) => ({ key: zoneKey(zone), zone, stack: stackAt(zone) }));
}

function cameraClearance(stack, p) {
  return Math.min(...stack.layers.map((_, i) => {
    const off = stack.offs?.[i] || { x: 0, y: 0 }, a = stack.rots?.[i] ?? stack.a ?? 0;
    const dx = p.x - stack.x - off.x, dy = p.y - stack.y - off.y, c = Math.cos(a), s = Math.sin(a);
    return pointRectDist(dx * c + dy * s, -dx * s + dy * c,
      { x: -BOX_HALF_X, y: -halfY(stack.pen?.[i]), w: 2 * BOX_HALF_X, h: 2 * halfY(stack.pen?.[i]) });
  }));
}

function pickInspectorJob(g, bot, jobs) {
  if (!jobs.length) return { best: null, truckBlocked: false };
  const grid = buildGrid(g, 0.45, false, bot);
  let best = null, truckBlocked = null, botBlocked = null;
  for (const { zone, stack } of jobs) {
    if (!stack) continue;
    const turn = (stack?.rots?.[0] ?? stack?.a ?? 0) + Math.PI / 4;
    const corner = (x, y) => (stack
      ? Math.abs(Math.atan2(Math.sin(2 * (Math.atan2(y - zone.y, x - zone.x) - turn)),
        Math.cos(2 * (Math.atan2(y - zone.y, x - zone.x) - turn)))) / 2 * CORNER_WEIGHT
      : 0);
    const reached = (p) => Math.hypot(p.x - zone.x, p.y - zone.y) < PHOTO_MAX_DIST;
    const score = (x, y, cost) => {
      if (!reached({ x, y })) return 100000 + Math.hypot(x - zone.x, y - zone.y);
      const a = Math.atan2(zone.y - y, zone.x - x);
      const lens = { x: x + Math.cos(a) * 0.3, y: y + Math.sin(a) * 0.3 };
      const clearance = cameraClearance(stack, lens), preferred = PHOTO_CLEARANCE + 0.05;
      const blocked = g.walls.some((w) => sightHits(lens, stack, w.x + w.w / 2, w.y + w.h / 2, w.w / 2, w.h / 2))
        || g.stacks.some((s) => s !== stack && s.layers.some((_, i) => {
          const off = s.offs?.[i] || { x: 0, y: 0 };
          return sightHits(lens, stack, s.x + off.x, s.y + off.y, BOX_HALF_X, halfY(s.pen?.[i]), s.rots?.[i] ?? s.a ?? 0);
        }));
      return (blocked ? 10000 : 0) + (clearance < preferred ? 1000 + (preferred - clearance) * 100 : (clearance - preferred) * 10)
        + corner(x, y) + cost * 0.02;
    };
    const path = plan(grid, bot, 80, score);
    const end = path.at(-1) || bot;
    if (!reached(end)) {
      if (!truckBlocked && reachableWithoutTrucks(g, bot, score, reached)) truckBlocked = { score, reached };
      if (!botBlocked && reachableWithoutBots(g, bot, score, reached)) botBlocked = { score, reached };
      continue;
    }
    const length = pathLength(bot, path);
    if (!best || length < best.length) best = { key: zoneKey(zone), zone, path, length };
  }
  return { best, truckBlocked, botBlocked, grid };
}

function clearInspectorJob(bot) {
  bot.job = null;
  bot.task = null;
  bot.debugTask = null;
  bot.target = null;
  bot.aim = null;
  bot.shooting = 0;
  bot.repath = 0;
}

function abortInspectorJob(g, bot, skipSecs = 0) {
  if (skipSecs > 0 && bot.job) (bot.skip ||= {})[bot.job.key] = g.clock + skipSecs;
  clearInspectorJob(bot);
}

// The snapshot of stack `st` that the photo popup draws (js/photo.js): `ok` is the verdict, `view` the angle it is seen from and `dist` the distance. Also used to fake a picture at the end of a level.
export const makePhoto = (st, ok, view, dist, n, t, zone) => ({
  n, t, ok, layers: st ? [...st.layers] : [], rots: st?.rots ? [...st.rots] : [], offs: st?.offs ? st.offs.map((o) => ({ ...o })) : [],
  pens: st?.pen ? st.pen.map((q, i) => {
    const pen = { barrelPart: q?.barrelPart, wide: !!q?.wide, crash: q?.crash || 0, sq: q?.sq || 0, shift: q?.shift, tape: q?.tape || 0 };
    if (zone && q?.shift > 0) {
      const dx = st.x + (st.offs?.[i]?.x || 0) - zone.x, dy = st.y + (st.offs?.[i]?.y || 0) - zone.y;
      const a = st.rots?.[i] ?? st.a ?? 0, c = Math.cos(a), s = Math.sin(a);
      pen.shiftLengthwise = Math.abs(dx * c + dy * s) > 0.001;
      pen.shiftSidewise = Math.abs(-dx * s + dy * c) > 0.001;
    }
    return pen;
  }) : [], view, dist,
});

// Has the stack in the observer's last picture (`photo.at`, `photo.sig`) been touched, changed or taken away since?
export function photoTampered(g) {
  const p = g.photo;
  if (!p?.at) return false;
  const q = g.stacks.find((o) => Math.hypot(o.x - p.at.x, o.y - p.at.y) < 0.5);
  return !q || q.touched || stackSig(q) !== p.sig;
}

// ============================================================================
// 4. ABORT & WORK EXECUTION
// ============================================================================

function stepInspectorWork(g, bot, dt, task, done, stackAt, wonky) {
  const key = task.key;
  const zone = done.find((z) => zoneKey(z) === key);
  const stack = zone && stackAt(zone);
  const complete = !!zone && !!stack && !currentInspection(g, zone, stack);
  if (!complete) {
    abortInspectorJob(g, bot);
    settle(g, bot, false, false);
    return false;
  }

  if (bot.seen.includes(key)) {
    bot.seen = bot.seen.filter((k) => k !== key);
    if (bot.photos) delete bot.photos[key];
  }
  bot.aim = { x: stack.x, y: stack.y, h: stack.layers.length };
  if (Math.abs(turnTo(bot, Math.atan2(task.target.y - bot.y, task.target.x - bot.x), dt)) >= 0.15) return true;
  bot.shooting += dt;
  if (bot.shooting < BOX_SECS) return true;

  const lens = { x: bot.x + Math.cos(bot.a) * 0.3, y: bot.y + Math.sin(bot.a) * 0.3 };
  const photo = stack && complete && makePhoto(
    stack,
    !wonky(stack, zone) && !stack.pen.some((q) => q?.crash > 0 && repairable(q)),
    Math.atan2(stack.y - lens.y, stack.x - lens.x),
    Math.hypot(stack.x - lens.x, stack.y - lens.y),
    (g.photo?.n || 0) + 1,
    g.clock,
    zone,
  );
  if (photo) {
    bot.lastJobTruck = playerOf(stack.pen)?.id ?? null;
    photo.scene = capturePhotoScene(g, stack, photo.view, photo.dist, inspectorFlashlight(bot));
    g.photo = photo;
    (bot.sigs ||= {})[key] = stackSig(stack);
    for (const pen of stack.pen || []) pen.inspected = true;
    stack.touched = false;
    g.photo.at = { x: stack.x, y: stack.y };
    g.photo.sig = stackSig(stack);
    (bot.photos ||= {})[key] = g.photo;
    bot.seen.push(key);
    (g.hits ||= []).push({
      x: bot.x, y: bot.y, z: 0.5, t: g.clock, owner: null,
      check: !photo.ok ? 'warn' : 'perfect',
    });
  }
  bot.flash = 1;
  abortInspectorJob(g, bot);
  return false;
}

// ============================================================================
// 5. MAIN LOOP
// ============================================================================

// Steps the inspector and turns its wheels (`roll`, radians) by the distance it drove.
export function stepInspector(g, dt, done, stackAt, wonky) {
  const bot = g.inspector;
  if (!bot) return;
  const x = bot.x, y = bot.y;
  if (g.photo && (photoTampered(g) || (g.hard && g.photo.pens?.[0]?.shift === undefined))) g.photo = null;
  inspectorStep(g, dt, done, stackAt, wonky);
  bot.roll = ((bot.roll || 0) + ((bot.x - x) * Math.cos(bot.a) + (bot.y - y) * Math.sin(bot.a)) / WHEEL_R) % (Math.PI * 2);
  stepLamp(g, bot, dt);
}

// Inspector targeting: commit to the nearest reachable pending drop point and its viewing position.
export function inspectorStep(g, dt, done, stackAt, wonky) {
  const bot = g.inspector;
  if (!bot || !g.hatch) return;
  if (!bot.task) {
    if (bot.job) clearInspectorJob(bot);
    bot.target = null;
    bot.shooting = 0;
  }
  bot.flash = Math.max(0, bot.flash - dt / FLASH_SECS);
  bot.goal = null;
  const jobs = bot.task || bot.state === 'flee' ? [] : findInspectorJobs(g, bot, done, stackAt);
  if (stepHead(g, bot, dt, !!bot.task || jobs.length > 0)) {
    if (bot.state === 'flee') abortInspectorJob(g, bot);
    return;
  }
  if (!bot.task && bot.repath <= 0) {
    const { best, truckBlocked, botBlocked, grid } = pickInspectorJob(g, bot, jobs);
    if (!best && botBlocked && yieldToBots(g, bot, botBlocked.score, botBlocked.reached, grid)) return;
    if (jobs.length && (best || !truckBlocked)) routeResult(g, bot, !!best);
    if (bot.routeFailed) return;
    if (best) {
      bot.waiting = false;
      const end = best.path.at(-1) || bot, { zone, key } = best;
      bot.job = { key, zone, phase: 'inspect' };
      bot.task = { type: 'inspect', key, id: key,
        target: { x: zone.x, y: zone.y, color: zone.color },
        goal: { x: end.x, y: end.y } };
      bot.target = bot.task.key; bot.planKey = bot.task.key; bot.path = best.path; bot.shooting = 0;
    } else if (truckBlocked) {
      startTruckWait(g, bot, grid, truckBlocked.score);
      return;
    }
    bot.repath = best ? KEEP_ROUTE : REPLAN;
  }
  const task = bot.task;
  if (!task) { settle(g, bot, false, false); return; }
  bot.debugTask = `inspect:${task.key}`;
  bot.goal = { ...task.goal };
  if (routeReady(g, bot) && blockedAhead(g, bot)) bot.repath = 0;
  if (bot.repath <= 0 && routeReady(g, bot)) {
    const grid = buildGrid(g, 0.45, false, bot);
    const score = (x, y, c) => Math.hypot(x - task.goal.x, y - task.goal.y) * 10 + c * 0.02;
    bot.path = plan(grid, bot, 80, score);
    const end = bot.path.at(-1) || bot;
    const reached = Math.hypot(end.x - task.goal.x, end.y - task.goal.y) < AT_JOB;
    if (!reached && yieldToBots(g, bot, score,
      (p) => Math.hypot(p.x - task.goal.x, p.y - task.goal.y) < AT_JOB, grid)) return;
    const truckBlocked = !reached && reachableWithoutTrucks(g, bot, score,
      (p) => Math.hypot(p.x - task.goal.x, p.y - task.goal.y) < AT_JOB);
    if (truckBlocked) {
      startTruckWait(g, bot, grid, score);
      return;
    }
    routeResult(g, bot, reached);
    if (bot.routeFailed) return;
    bot.waiting = false;
    bot.repath = bot.path.length ? KEEP_ROUTE : REPLAN;
  }
  const start = { x: bot.x, y: bot.y };
  const speed = bot.state === 'right-of-way' ? FL_SPEED : SPEED;
  followPath(g, bot, speed * dt, dt);
  if (!bot.waiting) watchStuck(g, bot, dt, start, speed * dt);
  if (bot.task !== task) { abortInspectorJob(g, bot); return; }
  pushOut(g, bot);

  let atJob = false;
  const target = task.target;
  if (target) {
    const d = Math.hypot(target.x - bot.x, target.y - bot.y);
    if (!bot.path.length && Math.hypot(task.goal.x - bot.x, task.goal.y - bot.y) < 0.35 && d < PHOTO_MAX_DIST) {
      atJob = true;
      if (!stepInspectorWork(g, bot, dt, task, done, stackAt, wonky)) return;
    }
  }
  settle(g, bot, true, atJob);
}
