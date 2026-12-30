import { repairable } from '../repair.js';
import { FL, toWorld } from '../forklift.js';
import { recordBoxFindings } from '../inspection-findings.js';
import { BOT_R, CELL, FL_SPEED, SPEED, turnTo, botHome, botDrawPos, bots, truckCircles, clearOfTrucks, beaconState, areaMarkKey, zonesInArea, boostFactor } from './common.js';
import { buildGrid, plan, pathLength, roomWaypoint, REPLAN, KEEP_ROUTE, blockedAhead, followPath, pushOut, watchStuck, skipped, reachableWithoutTrucks, startTruckWait, yieldToBots, clearBotSpot, requestRouteTicket, reachableCells, cellOf, costFieldPath } from './nav.js';
import { stepHead, settle, beaconPulse, threatOf, stepGreetPause } from './state.js';
import { capturePhotoScene } from '../photo-scene.js';
import { photoFraming } from '../photo-framing.js';
import { BOX_HALF_X, BOX_H, PAL, halfY, pointRectDist } from '../geom.js';
import { addBotShape, addLightbar } from './mesh.js';
import { routeReady, routeResult } from './recovery.js';
import { playerOf } from './companion.js';
import { shiftBump } from '../shiftreport.js';
import { sightHits, photoPoseAlmostReady, truckPoseInFrame } from './loiter.js';

// ============================================================================
// 1. CONSTANTS & FACTORY
// ============================================================================

// Extra cost used by job selection to favour approach corners around a target stack.
export const CORNER_WEIGHT = 12;
// Preferred clearance from the camera to the stack, and maximum range from its centre.
export const PHOTO_CLEARANCE = 1, PHOTO_MAX_DIST = 3.5;
// Time, in seconds, to scan a stack from bottom to top.
export const BOX_SECS = 1.2;
// Grouped area photos take twice as long as an individual stack scan.
export const AREA_SECS = BOX_SECS * 2;
export const AREA_MAX_SECS = 5;
// A viewpoint whose sight lines to the area are blocked for more than this
// share of sample points is obscured: the pick rejects it while a clearer
// one exists, and the shoot revalidates and aborts rather than photograph
// through the stacks in between (level 129: 28/28 sample points blocked by
// the row in front, photo still ok=true). Zero, matching the old wall-only
// corner check: every corner must be visible when a viewpoint allows it,
// and the starvation guard below covers the cases where none does.
export const PHOTO_OBSCURED_MAX_SHARE = 0;
// Starvation guard: after this many obscured aborts for the same photo, or
// this long trying, the least-bad viewpoint is accepted and the photo is
// taken anyway. An obscured photo beats no photo and an inspector looping
// between approach goals forever.
export const PHOTO_OBSCURED_MAX_ATTEMPTS = 3;
export const PHOTO_OBSCURED_STARVE_SECS = 45;
export const PHOTO_OBSCURED_SKIP_SECS = 2;
// Duration of the inspection flash after a photo is taken.
export const FLASH_SECS = 0.35;
// Radius of the inspection bot's wheels, used to convert travel into wheel rotation.
export const WHEEL_R = 0.12;
// Maximum distance from a job target considered close enough to begin inspection.
export const AT_JOB = 0.35;
// Lowest-priority truck portrait: a truck still for this long earns a job,
// then that truck cools down before the next one, so a parked truck gets a
// fresh group photo about once a minute (20 s still + 40 s cooldown).
export const TRUCK_PHOTO_IDLE_SECS = 20;
export const TRUCK_PHOTO_COOLDOWN_SECS = 40;
export const TRUCK_PHOTO_MAX = 4;
// The portrait is the group picture, so the Inspector is far more patient
// with posing bots than for an area photo: up to twelve seconds from scan
// start (area photos cap at AREA_MAX_SECS), and a poser still up to sixteen
// route tiles away counts as on its way (area photos: two). At posing speed
// sixteen tiles is about four seconds of travel, so the cap is only reached
// by a bot that keeps replanning without arriving, and the truck driving
// off abandons the portrait at once, so the wait cannot stall a level end.
export const TRUCK_PHOTO_MAX_SECS = 12;
export const TRUCK_PHOTO_POSE_ROUTE = 16;
// During the portrait scan the subject driver turns to face the Inspector:
// a visual-only pose override (scene.js), easing over this long from scan
// start, clamped to a believable head turn. It never writes the truck's
// synced cameraLook; every client derives it from the synced task, clock
// and positions, and the flash (or an abort) releases it with the task.
export const TRUCK_PHOTO_DRIVER_TURN_SECS = 0.8;
export const TRUCK_PHOTO_DRIVER_TURN_MAX = 2 * Math.PI / 3; // 120 degrees
// The photo frame is 1.6 tiles: photoFraming adds a 0.95 margin per side
// for posing bots, so a wider frame's near corners land behind the lens at
// portrait distance. Posers stand close inside this frame (loiter.js
// truckPosePoints), beside or in front of the truck.
const TRUCK_FRAME = 1.6; // matches TRUCK_POSE_FRAME in loiter.js
export const TRUCK_PHOTO_CAPTIONS = [
  'THE TRUCK HAS NOT MOVED. WE HAVE.',
  'STILL LIFE, WITH FORKLIFT.',
  'WE POSED. THE TRUCK PRETENDED NOT TO NOTICE.',
  'GROUP PHOTO. THE TRUCK IS THE TALL ONE.',
  'WE CAME. WE SAW. WE POSED WITH THE TRUCK.',
  'THE TRUCK LOOKED AT US. PROBABLY.',
  'AUTOGRAPHS LATER. PHOTO FIRST.',
  'WE PRACTISED THIS POSE ALL SHIFT.',
  'THE FORKS. THE WHEELS. THE PRESENCE.',
  'CLOSE ENOUGH TO HEAR THE BEEP.',
  'OUR FAVOURITE TRUCK. DO NOT TELL THE OTHERS.',
  'WE ARE NOT FOLLOWING THE TRUCK. WE ARE ESCORTING IT.',
];

// The portrait serial lives in inspections, not on the inspector bot: a
// replaced inspector must not restart the caption/camera rotation, and
// seeding it from level+seed means the first portrait of a level is not
// always caption zero. Inspections are saved and snapshotted, so the
// rotation survives saves, replacement and guests.
export function truckPhotoSerial(g, bot) {
  const insp = (g.inspections ||= {});
  if (!Number.isFinite(insp.truckPhotoSerial)) {
    insp.truckPhotoSerial = Number.isFinite(bot?.truckPhotoSerial)
      ? bot.truckPhotoSerial : (g.level || 0) + (g.seed || 0);
  }
  return insp.truckPhotoSerial;
}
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
    task: null, job: null, debugTask: null, path: [], repath: 0,
  };
}

// ============================================================================
// 2. SHAPE & MESH
// ============================================================================

export function inspectorBotShape(bot, boxH, pal, beacon = null, lit = true, g = null) {
  if (!bot || bot.show <= 0) return null;
  const sc = ['zone-photo', 'truck-photo'].includes(bot.task?.type) ? null : scanBeam(bot);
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
  const shape = inspectorBotShape(b, BOX_H, PAL, beaconState(b, undefined, g.clock), beaconPulse(g), g);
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

// Beam width follows the picture the scan is about to take: the shader's
// smoothstep(cone, cone + 0.2, dot) reaches half strength at cone + 0.1, so
// cone = cos(hfov / 2) - 0.1 puts the half-strength edge exactly on the
// photo's frame edge. A one-layer stack gets a narrow beam, a tall stack or
// a wide area frame a wider one, instead of one fixed cone for every subject.
function flashlightCone(b, g) {
  const lens = { x: b.x + Math.cos(b.a) * 0.3, y: b.y + Math.sin(b.a) * 0.3 };
  const task = b.task;
  let photo;
  if ((task?.type === 'zone-photo' || task?.type === 'truck-photo') && task.area && task.center) {
    const { area, center } = task;
    const layers = Math.max(b.aim?.h || 1,
      ...(task.zones || []).map((zone) => g?.stacks?.find((stack) =>
        Math.hypot(stack.x - zone.x, stack.y - zone.y) < 0.5)?.layers.length || 0));
    photo = {
      layers, scene: true,
      dist: Math.hypot(center.x - lens.x, center.y - lens.y),
      view: Math.atan2(center.y - lens.y, center.x - lens.x),
      frameRadius: Math.hypot(area.w / 2 + 0.3 + BOT_R, area.h / 2 + 0.3 + BOT_R) + 0.75,
      frameArea: task.type === 'truck-photo'
        ? { w: TRUCK_FRAME, h: TRUCK_FRAME, layers }
        : { w: area.w, h: area.h, layers },
    };
  } else {
    photo = { layers: b.aim.h, scene: true, dist: Math.hypot(b.aim.x - lens.x, b.aim.y - lens.y) };
  }
  return Math.cos(photoFraming(photo).hfov / 2) - 0.1;
}

export function inspectorFlashlight(b, g = null) {
  if (!b || b.show <= 0) return null;
  const pose = inspectorLampPose(b, g);
  if (!pose.active) return null;
  const { x, y, z, target } = pose;
  const distance = Math.hypot(target.x - x, target.y - y, target.z - z);
  const dir = pose.dir.map((v) => v * distance);
  return { x, y, z, dir, r: Math.hypot(...dir) + 3, col: [1.4, 1.32, 1.1], cone: flashlightCone(b, g), decay: 1.1, lowShadow: true };
}

// Fingerprint of a floor stack's exact arrangement: any nudge changes it.
const sigCache = new WeakMap();
export const stackSig = (s) => {
  if (!s) return '';
  const hit = sigCache.get(s);
  if (hit && hit.x === s.x && hit.y === s.y
      && hit.layers.every((v, i) => v === s.layers[i]) && hit.layers.length === s.layers.length
      && hit.rots.length === (s.rots?.length || 0) && hit.rots.every((v, i) => v === s.rots[i])
      && hit.offs.length === (s.offs?.length || 0) * 2
      && hit.offs.every((v, i) => v === (i % 2 ? s.offs[i >> 1].y : s.offs[i >> 1].x))) return hit.sig;
  const sig = [s.x, s.y, ...s.layers, ...(s.rots || []), ...(s.offs || []).flatMap((o) => [o.x, o.y])]
    .map((v) => (typeof v === 'number' ? Math.round(v * 1000) : v)).join(',');
  sigCache.set(s, { x: s.x, y: s.y, layers: [...s.layers], rots: [...(s.rots || [])], offs: (s.offs || []).flatMap((o) => [o.x, o.y]), sig });
  return sig;
};

export const zoneKey = (z) => `${z.x},${z.y},${z.color}`;

export function currentInspection(g, z, stack) {
  const inspections = g.inspections, key = zoneKey(z), photo = inspections?.photos?.[key];
  if (!stack || stack.touched || !inspections?.seen?.includes(key) || inspections.sigs?.[key] !== stackSig(stack)
      || typeof photo?.ok !== 'boolean' || (g.hard && photo.pens?.[0]?.shift === undefined)) return null;
  return photo;
}

// Completed drop points that have not been photographed yet.
export function pendingZones(g, done, stackAt = (z) => g.stacks.find((s) => Math.hypot(s.x - z.x, s.y - z.y) < 0.5)) {
  const insp = g.inspections;
  if (!insp) return [];
  const doneKeys = new Set(done.map(zoneKey));
  // a stack that was touched since its photo (nudged, straightened, re-placed) is inspected again
  const changed = new Set(done.filter((z) => {
    const key = zoneKey(z), q = stackAt(z);
    const photo = insp.photos?.[key];
    const outdated = insp.seen.includes(key) && (typeof photo?.ok !== 'boolean' || (g.hard && photo.pens?.[0]?.shift === undefined));
    return outdated || q?.touched || insp.sigs?.[key] !== stackSig(q);
  }).map(zoneKey));
  insp.seen = insp.seen.filter((k) => doneKeys.has(k) && !changed.has(k)); // a drop point that was undone is inspected again once it is completed anew
  if (insp.photos) for (const k of Object.keys(insp.photos)) if (!insp.seen.includes(k)) delete insp.photos[k];
  return done.filter((z) => !insp.seen.includes(zoneKey(z)));
}

const areaCenter = (area) => ({ x: area.x + area.w / 2, y: area.y + area.h / 2 });
const areaZones = (g, area) => zonesInArea(g, area);

export function currentAreaPhoto(g, area, stackAt = (z) => g.stacks.find((s) => Math.hypot(s.x - z.x, s.y - z.y) < 0.5)) {
  const key = areaMarkKey(area), photo = g.inspections?.areaPhotos?.[key], tape = g.tapes?.find((t) => t.key === key);
  const zones = areaZones(g, area);
  return photo && tape && zones.length
    && photo.postRevision === (tape.postRevision || 0)
    && zones.every((z) => {
      const stack = stackAt(z);
      return currentInspection(g, z, stack)?.ok === true && photo.stackSigs?.[zoneKey(z)] === stackSig(stack);
    }) ? photo : null;
}

// Sight obstacles near a photo subject: walls, stack layers and trucks, as
// rects. Stacks whose centre lies in `exclude` (the area being photographed,
// or the stack itself) are the subject, not obstacles. Bots are left out:
// posing bots belong in the frame. Trucks are obstacles (level 2: a parked
// truck broadside between lens and area filled the whole frame with one
// solid colour, and the shoot revalidation never saw it); the truck being
// photographed itself is passed as `excludeTruck`.
function sightObstacles(g, center, range, exclude = null, excludeTruck = null) {
  const out = [];
  for (const w of g.walls) {
    const cx = w.x + w.w / 2, cy = w.y + w.h / 2;
    if (Math.hypot(cx - center.x, cy - center.y) <= range + Math.hypot(w.w / 2, w.h / 2))
      out.push({ cx, cy, hx: w.w / 2, hy: w.h / 2, rot: 0 });
  }
  for (const s of g.stacks) {
    if (exclude && (s === exclude || (exclude.w != null
      && s.x >= exclude.x - 0.75 && s.x <= exclude.x + exclude.w + 0.75
      && s.y >= exclude.y - 0.75 && s.y <= exclude.y + exclude.h + 0.75))) continue;
    for (let i = 0; i < s.layers.length; i++) {
      const off = s.offs?.[i] || { x: 0, y: 0 }, hy = halfY(s.pen?.[i]);
      const cx = s.x + off.x, cy = s.y + off.y;
      if (Math.hypot(cx - center.x, cy - center.y) <= range + Math.hypot(BOX_HALF_X, hy))
        out.push({ cx, cy, hx: BOX_HALF_X, hy, rot: s.rots?.[i] ?? s.a ?? 0 });
    }
  }
  for (const t of g.trucks || []) {
    if (t.gone || t === excludeTruck) continue;
    const body = toWorld(t.fl, (FL.back + FL.front) / 2, 0);
    const hx = (FL.front - FL.back) / 2;
    if (Math.hypot(body.x - center.x, body.y - center.y) <= range + Math.hypot(hx, FL.halfW))
      out.push({ cx: body.x, cy: body.y, hx, hy: FL.halfW, rot: t.fl.a, truck: true });
    if (t.carried) {
      const off = t.carriedOffs?.[0] || { x: 0, y: 0 };
      const load = toWorld(t.fl, FL.carryX + off.x, off.y), hy = halfY(t.carriedPen?.[0]);
      if (Math.hypot(load.x - center.x, load.y - center.y) <= range + Math.hypot(BOX_HALF_X, hy))
        out.push({ cx: load.x, cy: load.y, hx: BOX_HALF_X, hy,
          rot: t.fl.a + (t.carriedRots?.[0] ?? t.carriedRel ?? 0), truck: true });
    }
  }
  return out;
}

// The photo camera's eye sits 0.3 behind the bot (lens at bot + 0.3 facing,
// eye at subject - view * lens distance), so sight lines are measured from
// the eye: an obstacle the eye is inside fills the frame solid even when
// the lens point itself is clear of it.
const photoEye = (bot, center) => {
  const d = Math.hypot(center.x - bot.x, center.y - bot.y) || 1;
  return { x: bot.x - (center.x - bot.x) / d * 0.3, y: bot.y - (center.y - bot.y) / d * 0.3 };
};

// Share of sample points whose sight line from `p` is blocked. Counting
// stops once the share exceeds `cap`, so a fully blocked viewpoint costs
// only enough samples to prove it.
function obscuredShare(obstacles, p, points, cap = 1) {
  let blocked = 0;
  for (const point of points) {
    if (obstacles.some((o) => sightHits(p, point, o.cx, o.cy, o.hx, o.hy, o.rot))) blocked++;
    if (blocked / points.length > cap) return blocked / points.length;
  }
  return blocked / points.length;
}

function areaSamplePoints(area) {
  const nx = Math.max(2, Math.min(8, Math.round(area.w / 0.5)));
  const ny = Math.max(2, Math.min(8, Math.round(area.h / 0.5)));
  const points = [{ x: area.x + area.w / 2, y: area.y + area.h / 2 },
    { x: area.x, y: area.y }, { x: area.x + area.w, y: area.y },
    { x: area.x + area.w, y: area.y + area.h }, { x: area.x, y: area.y + area.h }];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++)
    points.push({ x: area.x + (i + 0.5) * area.w / nx, y: area.y + (j + 0.5) * area.h / ny });
  return points;
}

const photoObscuredAttempts = (bot, key) => bot.photoObscured?.[key] || 0;

function photoStarved(g, bot, key) {
  return photoObscuredAttempts(bot, key) >= PHOTO_OBSCURED_MAX_ATTEMPTS
    || (bot.photoWait?.key === key && g.clock - bot.photoWait.since >= PHOTO_OBSCURED_STARVE_SECS);
}

function notePhotoWait(g, bot, key) {
  if (bot.photoWait?.key !== key) bot.photoWait = { key, since: g.clock };
}

function clearPhotoObscured(bot, key) {
  if (bot.photoObscured) delete bot.photoObscured[key];
  if (bot.photoWait?.key === key) bot.photoWait = null;
}

// The shoot moment found the sight blocked: count the attempt and skip the
// job briefly so the re-pick starts from a fresh base angle (and stack
// photos can proceed meanwhile) instead of looping on the same goal.
function abortObscuredPhoto(g, bot, key, count = true) {
  if (count) (bot.photoObscured ||= {})[key] = photoObscuredAttempts(bot, key) + 1;
  notePhotoWait(g, bot, key);
  abortInspectorJob(g, bot, PHOTO_OBSCURED_SKIP_SECS);
  settle(g, bot, false, false);
  return false;
}

function findAreaPhotoJobs(g, done, stackAt) {
  const doneKeys = new Set(done.map(zoneKey)), trucks = truckCircles(g);
  return (g.areas || []).flatMap((area) => {
    const key = areaMarkKey(area), zones = areaZones(g, area), tape = g.tapes?.find((t) => t.key === key);
    if (skipped(g, g.inspector, key)) return [];
    const tapeBot = g.tapeBot;
    if (!zones.length || !tape || zones.some((z) => !doneKeys.has(zoneKey(z))
      || currentInspection(g, z, stackAt(z))?.ok !== true)) return [];
    if (tapeBot?.workKey === key || tapeBot?.tapeJob?.key === key || tapeBot?.task?.areaKey === key || tapeBot?.seq?.data?.key === key) return [];
    if (currentAreaPhoto(g, area, stackAt)) return [];
    const center = areaCenter(area);
    if (!clearOfTrucks(center, trucks)) return [];
    return [{ key, area, zones, center, stack: stackAt(zones[0]) }];
  });
}

// An obstacle intersects a ray to the area iff it intersects this convex hull.
function viewHull(lens, area) {
  const points = [lens, { x: area.x, y: area.y }, { x: area.x + area.w, y: area.y },
    { x: area.x + area.w, y: area.y + area.h }, { x: area.x, y: area.y + area.h }]
    .sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const half = (items) => {
    const result = [];
    for (const p of items) {
      while (result.length > 1 && cross(result.at(-2), result.at(-1), p) <= 0) result.pop();
      result.push(p);
    }
    return result;
  };
  const lower = half(points), upper = half([...points].reverse());
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

function polygonsOverlap(a, b) {
  for (const poly of [a, b]) for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length], nx = p.y - q.y, ny = q.x - p.x;
    const project = (v) => v.x * nx + v.y * ny;
    const pa = a.map(project), pb = b.map(project);
    if (Math.max(...pa) < Math.min(...pb) || Math.max(...pb) < Math.min(...pa)) return false;
  }
  return true;
}

// Announced framing: the inspector picks a cheap viewpoint on a ring around
// the area (a handful of candidates, one sight check each) and announces it
// via task.goal; posing bots then route themselves into that frame
// (tapePhotoPath in loiter.js) instead of the inspector searching thousands
// of cells while scoring every obstacle on the map (daily 22: 1750 ms ticks).
function pickAreaPhotoJob(g, bot, jobs) {
  const grid = buildGrid(g, 0.45, false, bot);
  let best = null;
  // Travel toward a target (next door, or the area centre) as an approach
  // task, re-picking the viewpoint on arrival. A budget-truncated plan that
  // still ends over a tile closer counts: each leg makes progress, where
  // discarding it retried the same full search every 0.4 s forever.
  const approachBest = (job, target, goalRadius, acceptDist) => {
    const approach = plan(grid, bot, 80, (x, y, c) => Math.hypot(x - target.x, y - target.y) * 10 + c * 0.02,
      { ...target, radius: goalRadius }, null, { maxNodes: 2500 });
    const aEnd = approach.at(-1);
    if (!aEnd) return null;
    const remaining = Math.hypot(aEnd.x - target.x, aEnd.y - target.y);
    const progress = Math.hypot(bot.x - target.x, bot.y - target.y) - remaining;
    if (remaining >= acceptDist && !(progress > 1 && pathLength(bot, approach) > 1)) return null;
    return { ...job, path: approach, goal: aEnd, length: pathLength(bot, approach), quality: 2000, approach: true };
  };
  for (const job of jobs) {
    if (!job.stack) continue;
    const center = job.center, area = job.area;
    const perimeter = Math.hypot(area.w / 2 + 0.3 + BOT_R, area.h / 2 + 0.3 + BOT_R);
    const radius = perimeter + 4.5; // back up so posing bots around the area fit in frame
    // Far area in another room: travel to the zone's room before deciding
    // the photo position. A viewpoint plan across the map only truncates
    // (level 124: end 10.6 tiles short) and the job was discarded, starving
    // every stack photo behind it. Near areas plan the viewpoint directly.
    const door = roomWaypoint(g, bot, center);
    if (door && !best && Math.hypot(bot.x - center.x, bot.y - center.y) > radius + 6) {
      best = approachBest(job, door, 0.75, 1);
      if (best) continue;
    }
    notePhotoWait(g, bot, job.key);
    // Sight is measured against walls, the stacks in between and trucks,
    // not walls alone: a viewpoint behind another row photographs that row
    // (level 129), and one behind a parked truck photographs the truck
    // (level 2). The least-obscured candidate is kept as the starvation
    // fallback, but a truck-blocked candidate never becomes the fallback:
    // a truck is transient, so starvation must not accept photographing it.
    const obstacles = sightObstacles(g, center, radius + 12, area);
    const samples = areaSamplePoints(area);
    const starved = photoStarved(g, bot, job.key);
    const base = Math.atan2(bot.y - center.y, bot.x - center.x);
    let viewpoint = null, fallback = null, fallbackShare = Infinity;
    // Ring size outer, angle inner: every angle at full radius is tried
    // before the ring shrinks. Angle-outer let a pocket at the base angle
    // shrink straight to the smallest ring (level 125: viewpoint 1.46 tiles
    // out, photo dist/frameRadius 0.41) while a full-radius viewpoint at
    // another angle was never tried. Base-angle preference holds within
    // each ring size; the smallest ring stays the small-map last resort.
    for (const extra of [0, 1, -1, -2.5, -4, -5.5]) {
      for (let k = 0; k < 16 && !viewpoint; k++) {
        const angle = base + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * Math.PI / 8;
        const p = { x: center.x + Math.cos(angle) * (radius + extra), y: center.y + Math.sin(angle) * (radius + extra) };
        if (!clearBotSpot(g, bot, p)) continue;
        const eye = photoEye(p, center);
        const share = obscuredShare(obstacles, eye, samples,
          Math.max(PHOTO_OBSCURED_MAX_SHARE, Math.min(fallbackShare, 1)));
        if (share <= PHOTO_OBSCURED_MAX_SHARE) viewpoint = p;
        else if (share < fallbackShare
          && !obscuredShare(obstacles.filter((o) => o.truck), eye, samples, 0)) {
          fallback = p; fallbackShare = share;
        }
      }
      if (viewpoint) break;
    }
    if (!viewpoint && starved && fallback) viewpoint = fallback;
    if (!viewpoint) {
      const target = door || center;
      // Already inside the ring with no viewpoint: approach has nowhere to
      // go, so step back out to the ring edge and re-pick from there instead
      // of waiting (or exploding) in place.
      if (!door && Math.hypot(bot.x - center.x, bot.y - center.y) < radius) {
        const a = Math.atan2(bot.y - center.y, bot.x - center.x);
        let planned = 0;
    for (let k = 0; k < 16 && !best && planned < 4; k++) {
          const ang = a + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * Math.PI / 8;
          const p = { x: center.x + Math.cos(ang) * radius, y: center.y + Math.sin(ang) * radius };
          if (!clearBotSpot(g, bot, p)) continue;
          const path = plan(grid, bot, 80, (x, y, c) => Math.hypot(x - p.x, y - p.y) * 10 + c * 0.02,
            { ...p, radius: 0.35 }, null, { maxNodes: 2500 });
          const end = path.at(-1);
          if (end && Math.hypot(end.x - p.x, end.y - p.y) <= 1)
            best = { ...job, path, goal: end, length: pathLength(bot, path), quality: 2000, approach: true };
        }
        if (best) continue;
      }
      if (!best) best = approachBest(job, target, door ? 0.75 : radius, door ? 1 : radius + 1);
      continue;
    }
    const path = plan(grid, bot, 80, (x, y, c) => Math.hypot(x - viewpoint.x, y - viewpoint.y) * 10 + c * 0.02,
      { ...viewpoint, radius: 0.35 }, null, { maxNodes: 2500 });
    const end = path.at(-1) || (Math.hypot(bot.x - viewpoint.x, bot.y - viewpoint.y) <= 1 ? bot : null);
    if (!end || Math.hypot(end.x - viewpoint.x, end.y - viewpoint.y) > 1) {
      // Truncated viewpoint plan (obstacles, same room): head for the next
      // door, or take the partial route toward the viewpoint when it makes
      // progress, instead of discarding the job and retrying in place.
      if (!best) best = door ? approachBest(job, door, 0.75, 1)
        : end && Math.hypot(bot.x - viewpoint.x, bot.y - viewpoint.y)
            - Math.hypot(end.x - viewpoint.x, end.y - viewpoint.y) > 1 && pathLength(bot, path) > 1
          ? { ...job, path, goal: end, length: pathLength(bot, path), quality: 2000, approach: true } : null;
      continue;
    }
    const length = pathLength(bot, path);
    if (!best || length < best.length) best = { ...job, path, goal: end, length, quality: length };
  }
  return best;
}

function findInspectorJobs(g, bot, done, stackAt) {
  const trucks = truckCircles(g);
  return pendingZones(g, done, stackAt)
    .filter((z) => clearOfTrucks(z, trucks))
    .filter((z) => !skipped(g, bot, zoneKey(z)))
    .map((zone) => ({ key: zoneKey(zone), zone, stack: stackAt(zone) }));
}

function cameraClearance(stack, p) {
  let best = Infinity;
  for (let i = 0; i < stack.layers.length; i++) {
    const off = stack.offs?.[i] || { x: 0, y: 0 }, a = stack.rots?.[i] ?? stack.a ?? 0;
    const dx = p.x - stack.x - off.x, dy = p.y - stack.y - off.y, c = Math.cos(a), s = Math.sin(a);
    const d = pointRectDist(dx * c + dy * s, -dx * s + dy * c,
      { x: -BOX_HALF_X, y: -halfY(stack.pen?.[i]), w: 2 * BOX_HALF_X, h: 2 * halfY(stack.pen?.[i]) });
    if (d < best) best = d;
  }
  return best;
}

// Any reachable free cell centre within `radius` of `centre` in a BFS
// result. The BFS is heap-free, so proving a disc sealed costs one sweep
// instead of a capped A* plus an uncapped fallback per zone (level 134:
// truck in the doorway sealed an edge room, three zones in a cluster each
// ran the full chain, 105141 heap nodes in one tick).
function discReachable(grid, seen, centre, radius) {
  const i0 = Math.max(0, Math.floor((centre.x - radius) / CELL)), i1 = Math.min(grid.nx - 1, Math.floor((centre.x + radius) / CELL));
  const j0 = Math.max(0, Math.floor((centre.y - radius) / CELL)), j1 = Math.min(grid.ny - 1, Math.floor((centre.y + radius) / CELL));
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const id = j * grid.nx + i;
    if (seen[id] && !grid.blocked[id]
      && Math.hypot((i + 0.5) * CELL - centre.x, (j + 0.5) * CELL - centre.y) < radius) return true;
  }
  return false;
}

function pickInspectorJob(g, bot, jobs) {
  if (!jobs.length) return { best: null, truckBlocked: false };
  const grid = buildGrid(g, 0.45, false, bot);
  // One BFS decides disc reachability for every zone in this pick; the
  // viewpoint is chosen among reachable disc cells only, so a sealed disc
  // runs no A* and no fallback at all. Truck/bot diagnostics are the same
  // BFS on the corresponding grid, computed once on first need instead of
  // a Dijkstra per failed zone.
  const reachable = reachableCells(grid, bot);
  let noTrucks = null, noBots = null;
  const diag = (kind) => {
    if (kind === 'trucks') return noTrucks ??= (() => { const dg = buildGrid(g, 0.45, false, bot, true); return { grid: dg, seen: reachableCells(dg, bot) }; })();
    return noBots ??= (() => { const dg = buildGrid(g, 0.45, false, bot, false, true); return { grid: dg, seen: reachableCells(dg, bot) }; })();
  };
  let best = null, truckBlocked = null, botBlocked = null;
  // Nearest first, so a job whose zone is farther than the best route found
  // (minus the photo disc it can end in) cannot win and is not planned at all.
  const ordered = jobs.filter((job) => job.stack)
    .sort((a, b) => Math.hypot(a.zone.x - bot.x, a.zone.y - bot.y) - Math.hypot(b.zone.x - bot.x, b.zone.y - bot.y));
  const plannedZones = [];
  for (const { zone, stack } of ordered) {
    if (best && Math.hypot(zone.x - bot.x, zone.y - bot.y) - PHOTO_MAX_DIST >= best.length) continue;
    // Adjacent zones share almost the whole route; planning every zone in a
    // cluster re-ran the same cross-map search per zone (level 126: two
    // zones 1.6 apart, two full searches). The nearest of a cluster is
    // photographed first and the rest are picked next time.
    if (best && plannedZones.some((z) => Math.hypot(z.x - zone.x, z.y - zone.y) < 2)) continue;
    const turn = (stack?.rots?.[0] ?? stack?.a ?? 0) + Math.PI / 4;
    const corner = (x, y) => {
      const d = Math.atan2(y - zone.y, x - zone.x) - turn;
      return Math.abs(Math.atan2(Math.sin(2 * d), Math.cos(2 * d))) / 2 * CORNER_WEIGHT;
    };
    const reached = (p) => Math.hypot(p.x - zone.x, p.y - zone.y) < PHOTO_MAX_DIST;
    // Exact prefilter for the per-node sight check: the lens-to-stack segment
    // stays within PHOTO_MAX_DIST of the zone (stack centre within 0.5), so an
    // obstacle can only intersect it if its centre is within its own
    // half-diagonal of that disc. Everything farther away is sightHits-false
    // for every node; skipping it changes no score.
    const sightRange = PHOTO_MAX_DIST + 0.5;
    const nearWalls = [];
    for (const w of g.walls) {
      const cx = w.x + w.w / 2, cy = w.y + w.h / 2;
      if (Math.hypot(cx - zone.x, cy - zone.y) <= sightRange + Math.hypot(w.w / 2, w.h / 2))
        nearWalls.push({ cx, cy, hw: w.w / 2, hh: w.h / 2 });
    }
    const nearLayers = [];
    for (const s of g.stacks) {
      if (s === stack) continue;
      for (let i = 0; i < s.layers.length; i++) {
        const off = s.offs?.[i] || { x: 0, y: 0 }, hy = halfY(s.pen?.[i]);
        const cx = s.x + off.x, cy = s.y + off.y;
        if (Math.hypot(cx - zone.x, cy - zone.y) <= sightRange + Math.hypot(BOX_HALF_X, hy))
          nearLayers.push({ cx, cy, hy, rot: s.rots?.[i] ?? s.a ?? 0 });
      }
    }
    // Viewpoint quality without travel: sight, clearance and corner terms.
    const nearTrucks = sightObstacles(g, zone, sightRange, stack).filter((o) => o.truck);
    const quality = (x, y) => {
      const a = Math.atan2(zone.y - y, zone.x - x);
      const lens = { x: x + Math.cos(a) * 0.3, y: y + Math.sin(a) * 0.3 };
      const eye = photoEye({ x, y }, zone);
      const clearance = cameraClearance(stack, lens), preferred = PHOTO_CLEARANCE + 0.05;
      const blocked = nearWalls.some((w) => sightHits(eye, stack, w.cx, w.cy, w.hw, w.hh))
        || nearLayers.some((l) => sightHits(eye, stack, l.cx, l.cy, BOX_HALF_X, l.hy, l.rot))
        || nearTrucks.some((o) => sightHits(eye, stack, o.cx, o.cy, o.hx, o.hy, o.rot));
      return (blocked ? 10000 : 0) + (clearance < preferred ? 1000 + (preferred - clearance) * 100 : (clearance - preferred) * 10)
        + corner(x, y);
    };
    const score = (x, y, cost) => reached({ x, y }) ? quality(x, y) + cost * 0.02
      : 100000 + Math.hypot(x - zone.x, y - zone.y);
    const scoreBound = (cost) => cost * 0.02;
    // A score-only plan is a Dijkstra over the whole reachable map:
    // scoreBound (cost * 0.02) cannot break before maxCost on a big map, so
    // every pending job cost a full-map search (level 126: 2 jobs, 33944
    // nodes, 133 ms). The viewpoint only depends on cells in the photo
    // disc, so pick the best disc cell first and A* straight to it. When
    // the capped A* cannot reach it (edge zone across a maze: level 144,
    // 6001 capped nodes, then the Dijkstra fallback explored all 16599
    // reachable cells, 75.8 ms in one tick), the heap-free cost field
    // routes to the same viewpoint at BFS-sweep cost instead.
    let viewpoint = null, viewpointRank = Infinity;
    const i0 = Math.max(0, Math.floor((zone.x - PHOTO_MAX_DIST) / CELL)), i1 = Math.min(grid.nx - 1, Math.floor((zone.x + PHOTO_MAX_DIST) / CELL));
    const j0 = Math.max(0, Math.floor((zone.y - PHOTO_MAX_DIST) / CELL)), j1 = Math.min(grid.ny - 1, Math.floor((zone.y + PHOTO_MAX_DIST) / CELL));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const x = (i + 0.5) * CELL, y = (j + 0.5) * CELL;
      if (!reached({ x, y }) || grid.blocked[j * grid.nx + i] || !reachable[j * grid.nx + i]) continue;
      const rank = quality(x, y) + Math.hypot(x - bot.x, y - bot.y) * 0.02;
      if (rank < viewpointRank) { viewpointRank = rank; viewpoint = { x, y }; }
    }
    let path = viewpoint ? plan(grid, bot, 80, (x, y) => Math.hypot(x - viewpoint.x, y - viewpoint.y),
      { ...viewpoint, radius: 0.01 }, null, { maxNodes: 1200 }) : [];
    const attemptEnd = path.at(-1) || bot;
    // No reachable viewpoint means the BFS proved the disc sealed: the
    // fallback would only re-prove it at full-map cost, per zone. A field
    // route over the cost cap keeps a capped A* path that already ends in
    // the disc, the one case the old Dijkstra could still salvage.
    if (viewpoint && (!reached(attemptEnd) || Math.hypot(attemptEnd.x - viewpoint.x, attemptEnd.y - viewpoint.y) > 0.5)) {
      const field = costFieldPath(grid, bot, viewpoint, 80);
      if (field.length || !reached(attemptEnd)) path = field;
    }
    const end = path.at(-1) || bot;
    if (!reached(end)) {
      if (!truckBlocked) {
        const d = diag('trucks');
        if (discReachable(d.grid, d.seen, zone, PHOTO_MAX_DIST)) {
          // Hand startTruckWait the open route as well: left to itself it
          // re-plans it with the score-only Dijkstra, which is the same
          // full-map search this pick just avoided. A* to the best
          // no-trucks disc cell is capped and reaches by construction.
          let openView = null, openRank = Infinity;
          for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
            const x = (i + 0.5) * CELL, y = (j + 0.5) * CELL, id = j * d.grid.nx + i;
            if (!reached({ x, y }) || d.grid.blocked[id] || !d.seen[id]) continue;
            const rank = quality(x, y) + Math.hypot(x - bot.x, y - bot.y) * 0.02;
            if (rank < openRank) { openRank = rank; openView = { x, y }; }
          }
          let openPath = openView ? plan(d.grid, bot, 80, (x, y) => Math.hypot(x - openView.x, y - openView.y),
            { ...openView, radius: 0.01 }, null, { maxNodes: 1200 }) : [];
          if (openView && Math.hypot((openPath.at(-1) || bot).x - openView.x, (openPath.at(-1) || bot).y - openView.y) > 0.5) {
            const field = costFieldPath(d.grid, bot, openView, 80);
            if (field.length) openPath = field;
          }
          truckBlocked = { score, reached, scoreBound, openPath: reached(openPath.at(-1) || bot) ? openPath : null };
        }
      }
      if (!botBlocked) { const d = diag('bots'); if (discReachable(d.grid, d.seen, zone, PHOTO_MAX_DIST)) botBlocked = { score, reached, scoreBound }; }
      continue;
    }
    const length = pathLength(bot, path);
    plannedZones.push(zone);
    if (!best || length < best.length) best = { key: zoneKey(zone), zone, path, length };
  }
  return { best, truckBlocked, botBlocked, grid };
}

// --- Truck portraits (lowest priority) -------------------------------------
// A truck counts as still only with no drive/fork input and no speed: a
// driver holding the throttle against a wall is working, not posing. The
// idle clock lives on the inspector (saved/snapshotted with it); cooldowns
// are per truck id, so each parked truck earns its own portrait cadence.
const truckStill = (t) => {
  if (!t || t.gone || Math.abs(t.fl.speed) > 0.05) return false;
  const input = t.input || {};
  const thr = input.thr ?? (input.up ? 1 : 0) - (input.down ? 1 : 0);
  const str = input.str ?? (input.right ? 1 : 0) - (input.left ? 1 : 0);
  return !thr && !str && !input.fu && !input.fd && !input.forkUp && !input.forkDown;
};
const truckCenter = (t) => toWorld(t.fl, (FL.back + FL.front) / 2, 0);

function trackTruckIdle(g, bot, dt) {
  bot.truckPhotoIdle ||= {};
  for (const t of g.trucks || []) {
    if (truckStill(t)) bot.truckPhotoIdle[t.id] = (bot.truckPhotoIdle[t.id] || 0) + dt;
    else bot.truckPhotoIdle[t.id] = 0;
  }
}

export function findTruckPhotoJobs(g, bot) {
  return (g.trucks || []).filter((t) => truckStill(t)
    && (bot.truckPhotoIdle?.[t.id] || 0) >= TRUCK_PHOTO_IDLE_SECS
    && g.clock >= (bot.truckPhotoCooldownUntil?.[t.id] || 0))
    .map((truck) => {
      const center = truckCenter(truck);
      // Synthetic posing frame around the truck: the area-photo pose
      // machinery fans idle bots around this rect, clear of the truck.
      const area = { x: center.x - 1.7, y: center.y - 1.7, w: 3.4, h: 3.4 };
      return { key: `truck-photo:${truck.id}`, truck, truckId: truck.id, center, area };
    });
}

// Viewpoint on a ring around the truck, front three-quarter preferred. The
// preferred angle rotates with every portrait taken, and the pose seed
// rotates which side each bot fans to, so repeat portraits of a parked
// truck vary in camera and in who stands where.
function pickTruckPhotoJob(g, bot, jobs) {
  const grid = buildGrid(g, 0.45, false, bot);
  const serial = truckPhotoSerial(g, bot);
  let best = null;
  for (const job of jobs) {
    const { center, truck } = job;
    const obstacles = sightObstacles(g, center, 7, null, truck);
    const preferred = truck.fl.a + Math.PI / 4 + serial * Math.PI / 6;
    let planned = 0;
    for (let k = 0; k < 16 && !best && planned < 4; k++) {
      const angle = preferred + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * Math.PI / 8;
      for (const radius of [4.4, 3.8, 5.2]) {
        const p = { x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius };
        if (!clearBotSpot(g, bot, p)) continue;
        if (obstacles.some((o) => sightHits(photoEye(p, center), center, o.cx, o.cy, o.hx, o.hy, o.rot))) continue;
        planned++;
        const path = plan(grid, bot, 80, (x, y) => Math.hypot(x - p.x, y - p.y),
          { ...p, radius: AT_JOB }, null, { maxNodes: 6000 });
        const end = path.at(-1);
        if (!end) continue;
        const remaining = Math.hypot(end.x - p.x, end.y - p.y);
        const progress = Math.hypot(bot.x - p.x, bot.y - p.y) - remaining;
        if (remaining < AT_JOB) {
          best = { ...job, path, goal: end, length: pathLength(bot, path), poseSeed: serial };
          break;
        }
        // Far truck: take the partial route as an approach leg and re-pick
        // the viewpoint on arrival, like a far area photo.
        if (progress > 1 && pathLength(bot, path) > 1) {
          best = { ...job, path, goal: end, length: pathLength(bot, path), approach: true, poseSeed: serial };
          break;
        }
      }
    }
    if (best) break;
  }
  return best;
}

// A portrait with nobody in it is a missed group picture, and on a clean
// map the cleaner and cone bot stay in the hatch for want of work. At pick
// time (so they travel while the Inspector travels) call them out, cleaner
// first, only until two non-Inspector bots are out or on their way. They
// are the existing roster bots, so no serial numbers are consumed; after
// the photo they stay out loitering like normal traffic. A candidate with
// real work waiting is not summoned: oil would claim the cleaner instead
// of posing, and a known cone placement (a coneStatus record, a task, or
// a work key) outranks posing for the cone bot. A hidden cone bot with
// none of those has no placement job its own step would emerge for.
export function summonTruckPhotoPosers(g, bot) {
  const outOrComing = () => bots(g).filter((other) => other !== bot
    && (other.show > 0 && !other.leaving || other.debugSpawn)).length;
  if (outOrComing() >= 2) return;
  const cleaner = g.bot;
  if (cleaner && cleaner.show < 1 && !cleaner.debugSpawn && !cleaner.task
    && !(g.oil || []).length) {
    cleaner.debugSpawn = true;
    if (outOrComing() >= 2) return;
  }
  const cone = g.coneBot;
  if (cone && cone.show < 1 && !cone.debugSpawn && !cone.task && !cone.workKey
    && !Object.keys(cone.coneStatus || {}).length) cone.debugSpawn = true;
}

// The subject driver's portrait turn, or null when no scan is running for
// this truck (travelling, flashed, aborted: the pose is released). Yaw is
// relative to the truck heading, from the seat toward the Inspector,
// clamped; ease is the smoothstepped 0..1 progress since scan start, so
// renderers blend from whatever pose the driver already had.
export function truckPhotoDriverTurn(g, truckId) {
  const inspector = g.inspector, task = inspector?.task;
  if (task?.type !== 'truck-photo' || task.truckId !== truckId
    || task.photoScanStartedAt == null || inspector.show !== 1
    || inspector.state === 'flee') return null;
  const truck = (g.trucks || []).find((t) => t.id === truckId);
  if (!truck || truck.gone) return null;
  const seat = toWorld(truck.fl, -0.75, 0);
  const bearing = Math.atan2(inspector.y - seat.y, inspector.x - seat.x) - truck.fl.a;
  const wrapped = Math.atan2(Math.sin(bearing), Math.cos(bearing));
  const targetYaw = Math.max(-TRUCK_PHOTO_DRIVER_TURN_MAX,
    Math.min(TRUCK_PHOTO_DRIVER_TURN_MAX, wrapped));
  const k = Math.max(0, Math.min(1,
    (g.clock - task.photoScanStartedAt) / TRUCK_PHOTO_DRIVER_TURN_SECS));
  return { targetYaw, ease: k * k * (3 - 2 * k) };
}

function truckPhotoTruck(g, task) {
  const truck = (g.trucks || []).find((t) => t.id === task.truckId);
  if (!truckStill(truck)) return null;
  // The portrait is of where the truck parked; if it crept away from the
  // frozen centre the job is stale even at walking speed.
  return Math.hypot(truckCenter(truck).x - task.center.x, truckCenter(truck).y - task.center.y) <= 0.35
    ? truck : null;
}

function photographTruck(g, bot, task) {
  const { center } = task;
  const lens = { x: bot.x + Math.cos(bot.a) * 0.3, y: bot.y + Math.sin(bot.a) * 0.3 };
  const view = Math.atan2(center.y - lens.y, center.x - lens.x);
  const dist = Math.hypot(center.x - lens.x, center.y - lens.y);
  const serial = truckPhotoSerial(g, bot);
  const photo = makePhoto(null, true, view, dist, (g.photo?.n || 0) + 1, g.clock);
  photo.truckPhoto = true;
  photo.truckId = task.truckId;
  photo.caption = TRUCK_PHOTO_CAPTIONS[serial % TRUCK_PHOTO_CAPTIONS.length];
  photo.frameRadius = 2.6;
  photo.frameArea = { w: TRUCK_FRAME, h: TRUCK_FRAME, layers: 3 };
  photo.scene = capturePhotoScene(g, null, view, dist, inspectorFlashlight(bot, g), center);
  // Bake the driver's turn into the frozen scene only: the live pose is a
  // visual override that never touches the synced cameraLook, and the
  // scene's Inspector carries no task to re-derive it from. This also
  // covers a subject whose local cabin view skipped the live turn.
  const turn = truckPhotoDriverTurn(g, task.truckId);
  const sceneTruck = photo.scene.state.trucks?.find((t) => t.id === task.truckId);
  if (turn && sceneTruck) {
    sceneTruck.cameraLook = { yaw: turn.targetYaw * turn.ease, pitch: 0, autoHead: false };
  }
  g.photo = photo; // popup, like every inspector picture
  const ring = (g.inspections.truckPhotos ||= []);
  ring.push(photo);
  while (ring.length > TRUCK_PHOTO_MAX) ring.shift(); // latest four only
  shiftBump(g, 'photosTaken');
  (g.hits ||= []).push({ x: bot.x, y: bot.y, z: 0.5, t: g.clock, owner: null, check: 'perfect' });
  bot.flash = 1; bot.lastJobType = 'truck';
  g.inspections.truckPhotoSerial = serial + 1;
  (bot.truckPhotoCooldownUntil ||= {})[task.truckId] = g.clock + TRUCK_PHOTO_COOLDOWN_SECS;
  if (bot.truckPhotoIdle) bot.truckPhotoIdle[task.truckId] = 0;
  abortInspectorJob(g, bot);
}

function stepTruckPhotoWork(g, bot, dt, task) {
  if (!truckPhotoTruck(g, task)) {
    abortInspectorJob(g, bot);
    settle(g, bot, false, false);
    return false;
  }
  const { center } = task;
  bot.aim = { x: center.x, y: center.y, h: 3 };
  const turning = Math.abs(turnTo(bot, Math.atan2(center.y - bot.y, center.x - bot.x), dt)) >= 0.15;
  if (turning && task.photoScanStartedAt == null) return true;
  task.photoScanStartedAt ??= g.clock - dt - bot.shooting;
  const timedOut = areaScanTimedOut(g, task);
  if (turning && !timedOut) return true;
  bot.shooting += dt * boostFactor(g, bot);
  // A group picture with nobody in it is a missed portrait: while fewer
  // than two posers are in place and other bots could still finish their
  // jobs and join, hold the shot until the cap. With nobody else around
  // (or two already posing) the portrait fires as soon as posers settle.
  const readyPosers = bots(g).filter((other) => other !== bot && other.show === 1
    && other.tapeFollowArea === task.key && other.photoPoseGoal
    && truckPoseInFrame(g, other.photoPoseGoal)
    && Math.hypot(other.x - other.photoPoseGoal.x, other.y - other.photoPoseGoal.y) < 0.4).length;
  // Summoned posers still emerging from the hatch count as potential:
  // the shot holds for them just as for a busy bot that may join.
  const potentialPosers = bots(g).filter((other) => other !== bot
    && (other.show > 0 && !other.leaving || other.debugSpawn)
    && other.state !== 'flee').length;
  if (!timedOut && (bot.shooting < AREA_SECS
    || photoPoseAlmostReady(g, task.key, (candidate) => threatOf(g, candidate, true).kind,
      TRUCK_PHOTO_POSE_ROUTE)
    || (readyPosers < 2 && potentialPosers > readyPosers))) return true;
  photographTruck(g, bot, task);
  return false;
}

function clearInspectorJob(g, bot) {
  const areaKey = ['zone-photo', 'truck-photo'].includes(bot.task?.type) ? bot.task.key
    : ['zone-photo', 'truck-photo'].includes(bot.job?.phase) ? bot.job.key : null;
  if (areaKey) for (const other of bots(g)) if (other.photoPoseArea === areaKey) other.photoPoseGoal = null;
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
  clearInspectorJob(g, bot);
}

function photographArea(g, bot, task, stack, stackAt) {
  const { area, zones, center, key } = task;
  const lens = { x: bot.x + Math.cos(bot.a) * 0.3, y: bot.y + Math.sin(bot.a) * 0.3 };
  const view = Math.atan2(center.y - lens.y, center.x - lens.x), dist = Math.hypot(center.x - lens.x, center.y - lens.y);
  const photo = makePhoto(stack, true, view, dist, (g.photo?.n || 0) + 1, g.clock, zones[0]);
  photo.areaKey = key;
  photo.frameRadius = Math.hypot(area.w / 2 + 0.3 + BOT_R, area.h / 2 + 0.3 + BOT_R) + 0.75;
  photo.frameArea = { w: area.w, h: area.h, layers: Math.max(...zones.map((zone) => stackAt(zone).layers.length)) };
  photo.postRevision = g.tapes.find((t) => t.key === key)?.postRevision || 0;
  photo.stackSigs = Object.fromEntries(zones.map((zone) => [zoneKey(zone), stackSig(stackAt(zone))]));
  photo.scene = capturePhotoScene(g, stack, view, dist, inspectorFlashlight(bot, g), center);
  g.photo = photo;
  if (g.inspections.areaPhotos?.[key]) shiftBump(g, 'retakes');
  shiftBump(g, 'photosTaken');
  (g.inspections.areaPhotos ||= {})[key] = photo;
  (g.hits ||= []).push({ x: bot.x, y: bot.y, z: 0.5, t: g.clock, owner: null, check: 'perfect' });
  bot.flash = 1; bot.lastJobType = 'area';
  abortInspectorJob(g, bot);
}

const areaScanTimedOut = (g, task) => task.photoScanStartedAt != null
  && g.clock - task.photoScanStartedAt
    >= (task.type === 'truck-photo' ? TRUCK_PHOTO_MAX_SECS : AREA_MAX_SECS) - 1e-9;

function stepAreaPhotoWork(g, bot, dt, task, done, stackAt) {
  const { center } = task, stack = stackAt(task.zones[0]);
  const ready = findAreaPhotoJobs(g, done, stackAt).some((job) => job.key === task.key);
  if (!ready || !stack) {
    abortInspectorJob(g, bot);
    settle(g, bot, false, false);
    return false;
  }
  bot.aim = { x: center.x, y: center.y, h: stack.layers.length };
  const turning = Math.abs(turnTo(bot, Math.atan2(center.y - bot.y, center.x - bot.x), dt)) >= 0.15;
  if (turning && task.photoScanStartedAt == null) return true;
  task.photoScanStartedAt ??= g.clock - dt - bot.shooting;
  const timedOut = areaScanTimedOut(g, task);
  if (turning && !timedOut) return true;
  bot.shooting += dt * boostFactor(g, bot); // scan rate
  if (!timedOut && (bot.shooting < AREA_SECS || photoPoseAlmostReady(g, task.key, (candidate) => threatOf(g, candidate, true).kind))) return true;
  // Revalidate the sight at the shoot moment: the goal was frozen at pick
  // time, and what stood between lens and area then — or moved there during
  // the travel and pose wait — would otherwise be photographed instead of
  // the area. Abort and re-pick; the starvation guard eventually accepts
  // the least-bad viewpoint so the photo is never waited on forever.
  {
    const eye = photoEye(bot, task.center);
    const obstacles = sightObstacles(g, task.center,
      Math.hypot(bot.x - task.center.x, bot.y - task.center.y) + 2, task.area);
    const samples = areaSamplePoints(task.area);
    // A truck in the sight line aborts without counting toward starvation:
    // it can move, and the re-pick finds another side. Walls/stacks keep
    // the starvation acceptance, since they may never move.
    if (obscuredShare(obstacles.filter((o) => o.truck), eye, samples, 0) > 0)
      return abortObscuredPhoto(g, bot, task.key, false);
    if (!photoStarved(g, bot, task.key)
      && obscuredShare(obstacles, eye, samples, PHOTO_OBSCURED_MAX_SHARE) > PHOTO_OBSCURED_MAX_SHARE)
      return abortObscuredPhoto(g, bot, task.key);
  }
  clearPhotoObscured(bot, task.key);
  photographArea(g, bot, task, stack, stackAt);
  return false;
}

function expandFailedAreaPhoto(g, zone, failedKey) {
  const area = (g.areas || []).find((candidate) => areaZones(g, candidate).some((member) => zoneKey(member) === failedKey));
  if (!area) return;
  const key = areaMarkKey(area), inspections = g.inspections;
  if (!inspections.areaPhotos?.[key]) return;
  delete inspections.areaPhotos[key];
  for (const member of areaZones(g, area)) {
    const memberKey = zoneKey(member);
    if (memberKey === failedKey) continue;
    inspections.seen = inspections.seen.filter((seen) => seen !== memberKey);
    if (inspections.photos) delete inspections.photos[memberKey];
  }
}

// The snapshot of stack `st` that the photo popup draws (js/photo.js): `ok` is the verdict, `view` the angle it is seen from and `dist` the distance. Also used to fake a picture at the end of a level.
export const makePhoto = (st, ok, view, dist, n, t, zone) => ({
  n, t, ok, layers: st ? [...st.layers] : [], rots: st?.rots ? [...st.rots] : [], offs: st?.offs ? st.offs.map((o) => ({ ...o })) : [],
  pens: st?.pen ? st.pen.map((q, i) => {
    const pen = { barrelPart: q?.barrelPart, wide: !!q?.wide, crash: q?.crash || 0, sq: q?.sq || 0, shift: q?.shift, tape: q?.tape || 0 };
    if (q?.barrelPart === 'base' && st.pen[i + 1]?.barrelPart === 'top') {
      // Exact oil state is inspector knowledge, as of the photo moment.
      const dropped = Math.max(0, Math.min(50, (q.oilDropped || 0) + (q.oilFraction || 0)));
      pen.oilPct = Math.round((1 - dropped / 50) * 100);
      const damage = Math.min(100, (q.crash || 0) + (st.pen[i + 1].crash || 0));
      // Leak model: damage/10 drops per second of 50 total, each drop 2 %,
      // so the rate is damage * 0.2 percent per second (damage 10 -> 2 %/s).
      pen.leakPctPerSec = dropped >= 50 ? 0 : Math.round(damage * 2) / 10;
    }
    if (zone && q?.shift > 0) {
      const dx = st.x + (st.offs?.[i]?.x || 0) - zone.x, dy = st.y + (st.offs?.[i]?.y || 0) - zone.y;
      const a = st.rots?.[i] ?? st.a ?? 0, c = Math.cos(a), s = Math.sin(a);
      const along = Math.abs(dx * c + dy * s), side = Math.abs(-dx * s + dy * c), mag = Math.hypot(along, side);
      pen.shiftLengthwise = along > 0.02 && along > mag * 0.3;
      pen.shiftSidewise = side > 0.02 && side > mag * 0.3;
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
  if (task.type === 'zone-photo') return stepAreaPhotoWork(g, bot, dt, task, done, stackAt);
  if (task.type === 'truck-photo') return stepTruckPhotoWork(g, bot, dt, task);
  const key = task.key;
  const zone = done.find((z) => zoneKey(z) === key);
  const stack = zone && stackAt(zone);
  const complete = !!zone && !!stack && !currentInspection(g, zone, stack);
  if (!complete) {
    abortInspectorJob(g, bot);
    settle(g, bot, false, false);
    return false;
  }

  if (g.inspections.seen.includes(key)) {
    shiftBump(g, 'retakes');
    g.inspections.seen = g.inspections.seen.filter((k) => k !== key);
    if (g.inspections.photos) delete g.inspections.photos[key];
  }
  bot.aim = { x: stack.x, y: stack.y, h: stack.layers.length };
  if (Math.abs(turnTo(bot, Math.atan2(task.target.y - bot.y, task.target.x - bot.x), dt)) >= 0.15) return true;
  bot.shooting += dt * boostFactor(g, bot); // scan rate
  if (bot.shooting < BOX_SECS) return true;

  const lens = { x: bot.x + Math.cos(bot.a) * 0.3, y: bot.y + Math.sin(bot.a) * 0.3 };
  // Same shoot-moment revalidation as area photos: the pick penalised a
  // blocked sight line but never rejected it, and the goal froze at pick
  // time. Abort and re-pick from a fresh angle; starvation accepts anyway.
  notePhotoWait(g, bot, key);
  {
    const eye = photoEye(bot, stack);
    const obstacles = sightObstacles(g, stack, PHOTO_MAX_DIST + 1, stack);
    const hits = (list) => list.some((o) => sightHits(eye, stack, o.cx, o.cy, o.hx, o.hy, o.rot));
    if (hits(obstacles.filter((o) => o.truck))) return abortObscuredPhoto(g, bot, key, false);
    if (!photoStarved(g, bot, key) && hits(obstacles)) return abortObscuredPhoto(g, bot, key);
  }
  clearPhotoObscured(bot, key);
  const photo = stack && complete && makePhoto(
    stack,
    !wonky(stack, zone) && !stack.pen.some((q) => q?.crash > 0 && repairable(q))
      && !stack.pen.some((q) => q?.barrelPart === 'base' && (q.oilDropped || 0) + (q.oilFraction || 0) > 0),
    Math.atan2(stack.y - lens.y, stack.x - lens.x),
    Math.hypot(stack.x - lens.x, stack.y - lens.y),
    (g.photo?.n || 0) + 1,
    g.clock,
    zone,
  );
  if (photo) {
    recordBoxFindings(stack, photo);
    if (!photo.ok) expandFailedAreaPhoto(g, zone, key);
    bot.lastJobTruck = playerOf(stack.pen)?.id ?? null; bot.lastJobType = 'stack';
    photo.scene = capturePhotoScene(g, stack, photo.view, photo.dist, inspectorFlashlight(bot, g));
    g.photo = photo;
    (g.inspections.sigs ||= {})[key] = stackSig(stack);
    stack.touched = false;
    g.photo.at = { x: stack.x, y: stack.y };
    g.photo.sig = stackSig(stack);
    shiftBump(g, 'photosTaken');
    // A perfect stack photo is shown (g.photo keeps its scene for the card)
    // and then forgotten: only the verdict stub is retained, so scenes do
    // not accumulate for stacks with no improvement potential. The stub
    // still proves the inspection for area photos, tape and deduction
    // reveal; the end gallery re-synthesises its picture from the stack.
    (g.inspections.photos ||= {})[key] = photo.ok ? { ...photo, scene: undefined } : g.photo;
    if (photo.ok) delete g.inspections.photos[key].scene;
    g.inspections.seen.push(key);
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
  if (g.photo && !g.photo.truckPhoto && (photoTampered(g) || (g.hard && g.photo.pens?.[0]?.shift === undefined))) g.photo = null;
  if (g.photo?.areaKey) {
    const area = (g.areas || []).find((item) => areaMarkKey(item) === g.photo.areaKey);
    if (!area || currentAreaPhoto(g, area, stackAt) !== g.photo) g.photo = null;
  }
  inspectorStep(g, dt, done, stackAt, wonky);
  bot.roll = ((bot.roll || 0) + ((bot.x - x) * Math.cos(bot.a) + (bot.y - y) * Math.sin(bot.a)) / WHEEL_R) % (Math.PI * 2);
  stepLamp(g, bot, dt);
}

function assignInspectorPick(bot, best) {
  bot.waiting = false;
  const end = best.path.at(-1) || bot, { zone, key, area } = best;
  if (best.truckId !== undefined) {
    bot.job = { key, phase: 'truck-photo', truckId: best.truckId };
    bot.task = { type: 'truck-photo', key, truckId: best.truckId, area: best.area, center: best.center,
      target: best.center, goal: { x: end.x, y: end.y }, approach: !!best.approach, poseSeed: best.poseSeed || 0 };
  } else if (area) {
    bot.job = { key, area, phase: 'zone-photo' };
    bot.task = { type: 'zone-photo', key, area, zones: best.zones, center: best.center,
      target: best.center, goal: { x: end.x, y: end.y }, approach: !!best.approach };
  } else {
    bot.job = { key, zone, phase: 'inspect' };
    bot.task = { type: 'inspect', key, id: key,
      target: { x: zone.x, y: zone.y, color: zone.color },
      goal: { x: end.x, y: end.y } };
  }
  bot.target = bot.task.key; bot.planKey = bot.task.key; bot.path = best.path; bot.shooting = 0;
}

// Inspector targeting: commit to the nearest reachable pending drop point and its viewing position.
export function inspectorStep(g, dt, done, stackAt, wonky) {
  const bot = g.inspector;
  if (!bot || !g.hatch) return;
  if (!bot.task) {
    if (bot.job) clearInspectorJob(g, bot);
    bot.target = null;
    bot.shooting = 0;
  }
  bot.flash = Math.max(0, bot.flash - dt / FLASH_SECS);
  bot.goal = null;
  trackTruckIdle(g, bot, dt);
  // A truck portrait whose truck drove off is stale wherever it is in the
  // trip; abandon it without a cooldown penalty.
  if (bot.task?.type === 'truck-photo' && !truckPhotoTruck(g, bot.task)) {
    abortInspectorJob(g, bot);
    bot.path = []; bot.passing = null; bot.routeLoiter = null; bot.waiting = false; bot.repath = 0;
  }
  const stackJobs = bot.task || bot.state === 'flee' ? [] : findInspectorJobs(g, bot, done, stackAt);
  const areaJobs = bot.task || bot.state === 'flee' ? [] : findAreaPhotoJobs(g, done, stackAt);
  const truckJobs = bot.task || bot.state === 'flee' ? [] : findTruckPhotoJobs(g, bot);
  const jobs = stackJobs.length ? stackJobs : areaJobs.length ? areaJobs : truckJobs;
  if (stepGreetPause(g, bot, dt)) return;
  if (['zone-photo', 'truck-photo'].includes(bot.task?.type) && areaScanTimedOut(g, bot.task) && bot.show === 1
    && bot.state !== 'flee' && !threatOf(g, bot, true).kind) {
    stepInspectorWork(g, bot, dt, bot.task, done, stackAt, wonky);
    if (!bot.task) { bot.path = []; bot.passing = null; bot.routeLoiter = null; bot.waiting = false; }
    return;
  }
  if (stepHead(g, bot, dt, !!bot.task || jobs.length > 0)) {
    if (bot.state === 'flee') abortInspectorJob(g, bot);
    return;
  }
  // routeReady gates the pick as well as travel replans: a failed pick sets
  // routeRetryAt, but settle()->setState('loiter') resets repath to 0, so
  // repath alone would rerun the full pick plan every substep while the
  // inspector waits (daily 22 endgame: ~25 ms/tick sustained).
  if (!bot.task && bot.repath <= 0 && routeReady(g, bot) && jobs.length) {
    if (!requestRouteTicket(g, bot)) {
      bot.waiting = true;
    } else {
    // Stack photos first: a pending stack over its drop point is the one
    // that may need action, the area photo is the group picture. The area
    // pick is the fallthrough when no stack can be reached right now, so an
    // unreachable stack does not block area photos either.
    let picked = stackJobs.length ? pickInspectorJob(g, bot, stackJobs)
      : { best: null, truckBlocked: false, botBlocked: null, grid: null };
    let areaPicked = false;
    if (!picked.best && areaJobs.length) {
      const areaBest = pickAreaPhotoJob(g, bot, areaJobs);
      if (areaBest) {
        picked = { best: areaBest, truckBlocked: false, botBlocked: null, grid: null };
        areaPicked = true;
      }
    }
    // Truck portraits last: only when no stack can be reached and no area
    // photo is pending. Framing failure cools down like an area photo.
    if (!picked.best && !areaJobs.length && truckJobs.length) {
      const truckBest = pickTruckPhotoJob(g, bot, truckJobs);
      if (truckBest) {
        picked = { best: truckBest, truckBlocked: false, botBlocked: null, grid: null };
        areaPicked = true; // framing pick, not a route-failure candidate
      }
    }
    const { best, truckBlocked, botBlocked, grid } = picked;
    if (!best && botBlocked && yieldToBots(g, bot, botBlocked.score, botBlocked.reached, grid, false, null, botBlocked.scoreBound)) { bot.repath = REPLAN; return; }
    // Area-photo framing failure is not a navigation failure: no viewpoint
    // passing the ring checks says nothing about reachability, and exploding
    // does not create one. Only stack-inspection picks count here; travel to
    // a chosen goal still counts below.
    if (areaPicked) { bot.routeFailures = 0; bot.botWaitSince = null; }
    else if (stackJobs.length && (best || !truckBlocked)) routeResult(g, bot, !!best);
    // Framing failure still cools down before the next pick attempt; it is
    // not a route failure, so no failure count, just the retry gate above.
    else if ((areaJobs.length || truckJobs.length) && !best) bot.routeRetryAt = g.clock + REPLAN;
    if (bot.routeFailed) return;
    if (best) {
      assignInspectorPick(bot, best);
      // Summon posers at pick time, not scan start, so they emerge and
      // travel while the Inspector does. An approach leg re-picks on
      // arrival; the count then already includes anyone summoned.
      if (best.truckId !== undefined) summonTruckPhotoPosers(g, bot);
    } else if (truckBlocked) {
      startTruckWait(g, bot, grid, truckBlocked.score, false, null, truckBlocked.scoreBound, truckBlocked.openPath);
      bot.repath = REPLAN;
      return;
    }
    bot.repath = best ? KEEP_ROUTE : REPLAN;
    }
  }
  // A stack completed while the inspector travels to an area photo preempts
  // the trip: the stack is the actionable subject. Once the scan/pose has
  // started (scan clock running, or standing at the viewpoint lining up) the
  // area photo finishes instead. The re-pick is throttled and only preempts
  // for a stack that is actually reachable, so the unreachable stack an area
  // photo fell through from does not cancel it every tick.
  if (['zone-photo', 'truck-photo'].includes(bot.task?.type) && bot.state !== 'flee' && routeReady(g, bot)
      && bot.task.photoScanStartedAt == null && !(bot.shooting > 0)
      && (bot.task.approach || bot.path?.length
        || Math.hypot(bot.task.goal.x - bot.x, bot.task.goal.y - bot.y) >= 0.35)
      && !(bot.stackPreemptAt > g.clock)) {
    const pending = findInspectorJobs(g, bot, done, stackAt);
    // A truck portrait is lowest priority: a pending area photo preempts
    // its trip too, not just a stack.
    const pendingArea = bot.task.type === 'truck-photo' && !pending.length
      ? findAreaPhotoJobs(g, done, stackAt) : [];
    if (!pending.length && !pendingArea.length) bot.stackPreemptAt = g.clock + REPLAN;
    else if (requestRouteTicket(g, bot)) {
      const best = pending.length ? pickInspectorJob(g, bot, pending).best
        : pickAreaPhotoJob(g, bot, pendingArea);
      if (best) {
        clearInspectorJob(g, bot);
        assignInspectorPick(bot, best);
        bot.repath = KEEP_ROUTE;
        bot.routeFailures = 0; bot.botWaitSince = null;
      } else {
        bot.stackPreemptAt = g.clock + REPLAN;
      }
    }
  }
  const task = bot.task;
  if (!task) { settle(g, bot, false, false); return; }
  bot.debugTask = `inspect:${task.key}`;
  bot.goal = { ...task.goal };
  const blocked = routeReady(g, bot) && blockedAhead(g, bot);
  if (blocked) bot.repath = 0;
  if (bot.repath <= 0 && routeReady(g, bot)) {
    if (requestRouteTicket(g, bot)) {
      const grid = buildGrid(g, 0.45, false, bot);
      // Dead-goal validation: the goal froze at pick time, and a stack
      // placed since can seal the exact cell (level 133: viewpoint in the
      // strip between stack row and wall, replan aimed at the dead cell
      // five times, 57904 nodes each, then explosion). A fixed-blocked
      // goal, or one no BFS cell near it can reach, aborts the task for a
      // fresh viewpoint pick instead of counting a route failure; the
      // pick's own BFS then chooses a reachable viewpoint or truck-waits.
      const goalCell = cellOf(grid, task.goal);
      if (grid.fixed[goalCell.j * grid.nx + goalCell.i]
        && Math.hypot(bot.x - task.goal.x, bot.y - task.goal.y) >= AT_JOB) {
        abortInspectorJob(g, bot); bot.repath = 0; settle(g, bot, false, false); return;
      }
      const score = (x, y, c) => Math.hypot(x - task.goal.x, y - task.goal.y) * 10 + c * 0.02;
      const scoreBound = (cost) => cost * 0.02;
      // A* straight to the goal first, the heap-free cost field as the
      // fallback when it caps out: the score-only plan is a full-map
      // Dijkstra whose bound cannot break early (see pickInspectorJob), and
      // a blocked-ahead replan on a big map cost as much as a job pick.
      bot.path = plan(grid, bot, 80, (x, y) => Math.hypot(x - task.goal.x, y - task.goal.y),
        { ...task.goal, radius: AT_JOB }, null, { maxNodes: 1200 });
      const attemptEnd = bot.path.at(-1) || bot;
      if (Math.hypot(attemptEnd.x - task.goal.x, attemptEnd.y - task.goal.y) >= AT_JOB) {
        // A* could not reach the goal: if no cell near it is BFS-reachable
        // either, the goal is dead (sealed room, truck on it), not a route
        // failure. Abort for a re-pick instead of the fallback chain.
        if (!discReachable(grid, reachableCells(grid, bot), task.goal, AT_JOB)) {
          abortInspectorJob(g, bot); bot.repath = 0; settle(g, bot, false, false); return;
        }
        const field = costFieldPath(grid, bot, task.goal, 80);
        if (field.length) bot.path = field;
      }
      const end = bot.path.at(-1) || bot;
      const reached = Math.hypot(end.x - task.goal.x, end.y - task.goal.y) < AT_JOB;
      if (!reached && yieldToBots(g, bot, score,
        (p) => Math.hypot(p.x - task.goal.x, p.y - task.goal.y) < AT_JOB, grid, false, null, scoreBound)) return;
      const truckBlocked = !reached && reachableWithoutTrucks(g, bot, score,
        (p) => Math.hypot(p.x - task.goal.x, p.y - task.goal.y) < AT_JOB, false, null, scoreBound);
      if (truckBlocked) {
        startTruckWait(g, bot, grid, score, false, null, scoreBound);
        return;
      }
      routeResult(g, bot, reached);
      if (bot.routeFailed) return;
      bot.waiting = false;
      bot.repath = bot.path.length ? KEEP_ROUTE : REPLAN;
    } else if (blocked || !bot.path.length) {
      if (blocked) { bot.path = []; bot.passing = null; }
      bot.waiting = true;
    }
  }
  const start = { x: bot.x, y: bot.y };
  const speed = bot.state === 'right-of-way' ? FL_SPEED : SPEED * boostFactor(g, bot);
  followPath(g, bot, speed * dt, dt);
  if (!bot.waiting) watchStuck(g, bot, dt, start, (bot.motionSpeed || 0) * dt);
  if (bot.task !== task) { abortInspectorJob(g, bot); return; }
  pushOut(g, bot);

  let atJob = false;
  const target = task.target;
  if (target) {
    const d = Math.hypot(target.x - bot.x, target.y - bot.y);
    const close = ['zone-photo', 'truck-photo'].includes(task.type) || d < PHOTO_MAX_DIST;
    if (!bot.path.length && Math.hypot(task.goal.x - bot.x, task.goal.y - bot.y) < 0.35 && close) {
      if (task.approach) { abortInspectorJob(g, bot); bot.repath = 0; settle(g, bot, true, false); return; }
      atJob = true;
      if (!stepInspectorWork(g, bot, dt, task, done, stackAt, wonky)) return;
    }
  }
  settle(g, bot, true, atJob);
}
