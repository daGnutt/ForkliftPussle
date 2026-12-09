import { toWorld, FL } from '../forklift.js';
import { BOX_H, PAL } from '../geom.js';
import { liftedHf } from '../game.js';
import { perspective, viewBasis, mul, projectPoint } from './mat.js';
import { WALL_H } from './models.js';
import { REPAIR_MAST_H } from '../repair.js';

// Camera maths for the WebGL renderer (pure, no DOM). A camera is { vp, eye: [x, y, z], w, h } (w, h in css px).

const EYE_X = -0.75; // seat position, local x (origin at the front axle)
const EYE_Z = 1.05; // eye height with the fork on the floor
const LEAN_ARM = 0.75, LEAN_RATE = 1.2, LEAN_MAX = 0.85;
const GL_HFOV = (100 * Math.PI) / 180; 
const POV_NEAR = 0.06, POV_FAR = 90;
const LOW_LIFT = 0.22; // radians the view is raised above the fork-tip line when the forks are low (fades out by level 2)

// The driver looks into the turn: a small yaw proportional to the steering angle, regardless of speed or direction.
const HEAD_TURN = 0.3;
export function headTurn(f) {
  return HEAD_TURN * (f.steer / FL.maxSteer);
}

export function lookYawDelta(delta, cabinView) {
  return cabinView ? delta : -delta;
}

export const autoCabinHead = (view) => !view.manualCab && !view.gamepadCab && !view.touchManualCab;

export function cameraLook(view, autoHead = autoCabinHead(view)) {
  if (view.mode === 'chase') return view.chaseLook || null;
  return view.mode === 'cabin'
    ? { yaw: view.look?.yaw || 0, pitch: view.look?.pitch || 0, autoHead }
    : null;
}

export function toggleCabinView(view) {
  if (view.mode === 'cabin') {
    view.mode = view.cabReturnMode || 'overview';
    view.cabReturnMode = null;
  } else {
    view.cabReturnMode = view.mode;
    view.mode = 'cabin';
  }
  view.look = null;
  view.chaseLook = null;
  view.manualCab = false;
  view.touchManualCab = false;
  return view.mode;
}

// Cabin view follows the fork tips (smoothed level g.ef); looking away from the floor-fork view leans forward and down.
// `look` ({ yaw, pitch } radians) turns the head; the lean follows the resulting view direction.
export function povCamera(g, w, h, look = null, autoHead = true) {
  const yaw = (look ? look.yaw : 0) + (autoHead ? headTurn(g.fl) : 0), a = g.fl.a + yaw;
  const tip = FL.tineX1 - EYE_X, pitch = Math.atan2(g.ef * (BOX_H + PAL) - EYE_Z, tip) + LOW_LIFT * Math.max(0, 1 - g.ef / 2) + (look ? look.pitch : 0);
  const floorPitch = Math.atan2(-EYE_Z, tip) + LOW_LIFT;
  let lean = Math.min(LEAN_MAX, Math.abs(pitch - floorPitch) * LEAN_RATE);
  if (pitch < floorPitch) {
    const angle = Math.abs(Math.atan2(Math.sin(yaw), Math.cos(yaw)));
    const t = Math.min(1, angle / (Math.PI / 2));
    const reachScale = 0.5 + 0.5 * t * t * (3 - 2 * t);
    lean = Math.asin(Math.sin(lean) * reachScale);
  }
  const seat = toWorld(g.fl, EYE_X, 0), reach = LEAN_ARM * Math.sin(lean);
  const e = { x: seat.x + Math.cos(a) * reach, y: seat.y + Math.sin(a) * reach };
  const cp = Math.cos(pitch), sp = Math.sin(pitch), c = Math.cos(a), s = Math.sin(a);
  const f2w = 1 / Math.tan(GL_HFOV / 2);
  const proj = perspective(f2w, (f2w * w) / h, 0, POV_NEAR, POV_FAR);
  const eye = [e.x, e.y, EYE_Z - LEAN_ARM * (1 - Math.cos(lean)) + (liftedHf(g) ?? 0) * (BOX_H + PAL)];
  const r = [-s, c, 0], u = [-c * sp, -s * sp, cp], f = [c * cp, s * cp, sp];
  const view = viewBasis(eye, r, u, f);
  const f2h = (f2w * w) / h;
  return { vp: mul(proj, view), eye, w, h, pose: { r, u, f, near: POV_NEAR, far: POV_FAR, f2h } };
}

const OV_TILT = 0.35; // radians off vertical
export const OVERVIEW_YAW = 5 * Math.PI / 180;
export function overviewRotation(value) {
  const degrees = value == null || String(value).trim() === '' ? NaN : Number(value);
  return Number.isFinite(degrees) ? Math.max(-45, Math.min(45, degrees)) * Math.PI / 180 : OVERVIEW_YAW;
}
export const overviewUp = (yaw) => [Math.sin(yaw), -Math.cos(yaw)];
const OV_VFOV = (30 * Math.PI) / 180;

// Fit the floor corners with a little space beyond the walls, accounting for perspective.
export function overviewFitScale(mapW, mapH, w, h, yaw = OVERVIEW_YAW, tilt = OV_TILT) {
  const co = Math.cos(yaw), si = Math.sin(yaw), st = Math.sin(tilt), ct = Math.cos(tilt);
  const f2h = 1 / Math.tan(OV_VFOV / 2);
  let dist = 0;
  for (const x of [-mapW / 2 - 0.25, mapW / 2 + 0.25]) {
    for (const y of [-mapH / 2 - 0.25, mapH / 2 + 0.25]) {
      const right = x * co + y * si, up = x * si - y * co;
      dist = Math.max(dist, f2h * Math.abs(right) * h / w - st * up, f2h * ct * Math.abs(up) - st * up);
    }
  }
  return h * f2h / (2 * dist);
}

// Top-down view: looks at world (cx, cy), `tilesH` tiles visible vertically at that point, `up` = world direction
// that points up the screen (default: -y rotated 5 degrees). Leans back by OV_TILT so walls and stacks show their sides.
export function overviewCamera(cx, cy, tilesH, w, h, up = overviewUp(OVERVIEW_YAW), tilt = OV_TILT) {
  const dist = tilesH / 2 / Math.tan(OV_VFOV / 2), st = Math.sin(tilt), ct = Math.cos(tilt);
  const [ux, uy] = up;
  const eye = [cx - ux * st * dist, cy - uy * st * dist, ct * dist];
  const f2h = 1 / Math.tan(OV_VFOV / 2);
  const proj = perspective((f2h * h) / w, f2h, 0, dist * 0.15, dist * 3);
  const view = viewBasis(eye, [-uy, ux, 0], [ux * ct, uy * ct, st], [ux * st, uy * st, -ct]);
  return { vp: mul(proj, view), eye, w, h, pose: { r: [-uy, ux, 0], u: [ux * ct, uy * ct, st], f: [ux * st, uy * st, -ct], near: dist * 0.15, far: dist * 3, f2h } };
}

// Camera between `a` and `b` (k 0..1): eye and orientation interpolated, for swooping from one view to the other.
export function blendCameras(a, b, k) {
  const lerp = (p, q) => p.map((v, i) => v + (q[i] - v) * k), norm = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };
  const A = a.pose, B = b.pose, eye = lerp(a.eye, b.eye);
  const f = norm(lerp(A.f, B.f));
  let u = lerp(A.u, B.u);
  const d = u[0] * f[0] + u[1] * f[1] + u[2] * f[2];
  u = norm(u.map((x, i) => x - d * f[i]));
  const r = [u[1] * f[2] - u[2] * f[1], u[2] * f[0] - u[0] * f[2], u[0] * f[1] - u[1] * f[0]];
  const near = A.near + (B.near - A.near) * k, far = A.far + (B.far - A.far) * k, f2h = A.f2h + (B.f2h - A.f2h) * k;
  const proj = perspective((f2h * b.h) / b.w, f2h, 0, near, far);
  return { ...b, vp: mul(proj, viewBasis(eye, r, u, f)), eye, pose: { r, u, f, near, far, f2h } };
}

export const CHASE_TILES = 7, CHASE_DEFAULT = 0.5, CHASE_TILT = 1.1, CHASE_OUT = 0.8; // CHASE_DEFAULT: the default chase view shows this fraction of the overview's tiles

const ROTATE_CHASE_RETURN_RATE = 0.2, ROTATE_CHASE_SPRING_RATE = 7, ROTATE_CHASE_HOLD = 3;

const chaseTarget = (fl) => toWorld(fl, (FL.tineX0 + FL.tineX1) / 2, 0);
const cameraTruckPosition = (fl) => ({ x: fl.x, y: fl.y, target: chaseTarget(fl) });
export const holdingRotatedChase = (view) => view.rotateReturn &&
  (view.rotateReturnSpring || view.rotateReturnDistance < ROTATE_CHASE_HOLD);

export function enterRotatedChase(view, yaw, fl) {
  view.mode = 'chase';
  view.cabReturnMode = null;
  view.orbit = { yaw, tilt: CHASE_TILT };
  view.look = null;
  view.chaseLook = null;
  view.camP = null;
  view.chaseGoal = null;
  view.rotateReturn = true;
  view.rotateReturnProgress = 0;
  view.rotateReturnSpring = false;
  view.rotateReturnDistance = 0;
  view.rotateReturnLast = cameraTruckPosition(fl);
  view.snap = false;
}

export function springRotatedChase(view) {
  if (view.rotateReturn) { view.rotateReturnSpring = true; view.rotateReturnDistance = 0; }
}

export function advanceRotatedChase(view, dt, fl) {
  if (!view.rotateReturn) return false;
  const pos = cameraTruckPosition(fl), last = view.rotateReturnLast;
  if (last) {
    if (holdingRotatedChase(view) && view.camP) {
      view.camP = [view.camP[0] + pos.target.x - last.target.x, view.camP[1] + pos.target.y - last.target.y];
    }
    view.rotateReturnDistance += Math.hypot(pos.x - last.x, pos.y - last.y);
  }
  view.rotateReturnLast = pos;
  if (view.rotateReturnSpring) {
    view.rotateReturnProgress *= Math.exp(-ROTATE_CHASE_SPRING_RATE * dt);
    if (view.rotateReturnProgress < 0.003) {
      view.rotateReturnProgress = 0;
      view.rotateReturnSpring = false;
    }
  } else if (view.rotateReturnDistance >= ROTATE_CHASE_HOLD && Math.abs(fl.speed) > 0.08) {
    view.rotateReturnProgress = Math.min(1, view.rotateReturnProgress + dt * ROTATE_CHASE_RETURN_RATE);
  }
  return view.rotateReturnProgress >= 1;
}

// Chase zoom 0..100: 100 = fully zoomed in (CHASE_TILES tiles visible vertically), 0 = zoomed out by CHASE_OUT (80%).
export function chaseTiles(zoom) {
  return CHASE_TILES / (1 - CHASE_OUT * (1 - Math.min(100, Math.max(0, zoom)) / 100));
}
export function chaseZoom(tiles) {
  return Math.min(100, Math.max(0, Math.round(100 - ((1 - CHASE_TILES / tiles) / CHASE_OUT) * 100)));
}

const CHASE_REACH = 0.5; // the floor distance the camera may trail the truck, as a fraction of the distance that frames `tiles` (height unchanged)
const ZOOM_OUT = 0.2, ZOOM_SPEED = 3; // the view zooms out by up to 20% as the truck approaches ZOOM_SPEED tiles/s
const TARGET_LIFT = 0.6; // the camera looks this fraction of the fork height above the floor, so raised stacks stay in frame
const CHASE_MIN = 0.35; // closest the chase camera may get to the truck, as a fraction of its maximum distance

// Chase rig: the eye hangs at a fixed height (from `tilt`) and only slides over the floor when it has to, staying within `maxD` of the tines'
// middle (and not closer than CHASE_MIN * maxD); it then pitches/yaws to keep that point centred. `eye2` = [x, y] last eye position (null: behind
// `heading`); `yaw` swings the eye around the truck (user orbit). Returns { pos (the clamped floor position to keep for the next frame),
// eye, target, heading (eye -> truck, without yaw) }.
export function chaseRig(g, baseTiles, tilt, eye2, yaw = 0, heading = g.fl.a) {
  const tiles = baseTiles * (1 + ZOOM_OUT * Math.min(1, Math.abs(camState.get(g)?.speed ?? g.fl.speed) / ZOOM_SPEED));
  const p = toWorld(g.fl, (FL.tineX0 + FL.tineX1) / 2, 0);
  const dist = tiles / 2 / Math.tan(OV_VFOV / 2), maxD = Math.sin(tilt) * dist * CHASE_REACH, z = Math.cos(tilt) * dist;
  let ox = eye2 ? eye2[0] - p.x : -Math.cos(heading + yaw) * maxD, oy = eye2 ? eye2[1] - p.y : -Math.sin(heading + yaw) * maxD;
  const d = Math.hypot(ox, oy);
  if (d < 1e-6) { ox = -Math.cos(heading); oy = -Math.sin(heading); }
  const k = Math.min(maxD, Math.max(CHASE_MIN * maxD, d)) / (d < 1e-6 ? 1 : d);
  ox *= k;
  oy *= k;
  const hd = Math.atan2(-oy, -ox), c = Math.cos(yaw), s = Math.sin(yaw);
  const rx = eye2 ? ox * c - oy * s : ox, ry = eye2 ? ox * s + oy * c : oy;
  return { pos: [p.x + ox, p.y + oy], eye: [p.x + rx, p.y + ry, z], target: [p.x, p.y], heading: eye2 ? hd : heading, dist, maxD, tz: g.ef * (BOX_H + PAL) * TARGET_LIFT };
}

// Swings the camera floor position `pos` by `ang` radians around the middle of the tines (the user orbiting the chase camera); keeps its distance.
export function chaseOrbit(g, pos, ang) {
  const p = toWorld(g.fl, (FL.tineX0 + FL.tineX1) / 2, 0), c = Math.cos(ang), s = Math.sin(ang), ox = pos[0] - p.x, oy = pos[1] - p.y;
  return [p.x + ox * c - oy * s, p.y + ox * s + oy * c];
}

const DRIFT_RATE = 0.7, DRIFT_SPEED = 2, DRIFT_STEER = 2; // 1/s at DRIFT_SPEED tiles/s or more (scales down with speed); up to (1 + DRIFT_STEER)x faster at full steering lock

const SPEED_SMOOTH = 0.4, FLIP_TIME = 0.5, FLIP_DIST = 1; // s: low-pass time constant of the speed the camera reacts to; the truck must reverse this long (or this far, in tiles) before the camera changes side
const camState = new WeakMap(); // per game: { speed (low-passed signed speed), dir (side the camera drifts to: 1 = behind, -1 = in front), t, d (time/distance spent going the other way) }

// While the truck moves, the camera floor position `pos` slowly drifts towards the spot at distance `maxD` behind it (driving forwards) or in
// front of it (reversing); within the distance limits the rig leaves it alone otherwise. Returns the new [x, y].
// Short back-and-forth moves (shuffling) neither zoom nor flip the camera: it reacts to a low-passed speed and only changes side after a sustained reversal.
export function chaseDrift(g, pos, maxD, dt) {
  const f = g.fl;
  let s = camState.get(g);
  if (!s) camState.set(g, (s = { speed: f.speed, dir: f.speed < 0 ? -1 : 1, t: 0, d: 0 }));
  s.speed += (f.speed - s.speed) * (1 - Math.exp(-dt / SPEED_SMOOTH));
  const want = f.speed < 0 ? -1 : 1;
  if (Math.abs(f.speed) > 1e-3 && want !== s.dir) {
    s.t += dt;
    s.d += Math.abs(f.speed) * dt;
    if (s.t >= FLIP_TIME || s.d >= FLIP_DIST) { s.dir = want; s.t = s.d = 0; }
  } else if (Math.abs(f.speed) > 1e-3) s.t = s.d = 0;
  const sp = Math.min(1, Math.abs(s.speed) / DRIFT_SPEED);
  if (sp < 1e-3) return pos;
  const p = toWorld(f, (FL.tineX0 + FL.tineX1) / 2, 0), dir = s.dir;
  const k = 1 - Math.exp(-DRIFT_RATE * (1 + DRIFT_STEER * Math.abs(f.steer) / FL.maxSteer) * sp * dt);
  return [pos[0] + (p.x - dir * Math.cos(f.a) * maxD - pos[0]) * k, pos[1] + (p.y - dir * Math.sin(f.a) * maxD - pos[1]) * k];
}

// Third-person view: raised behind the forklift, looking at the middle of the tines (kept centred). `eye2` = the sprung floor position of the
// camera (see chaseRig; null = behind `heading`). `orbit` ({ yaw, tilt }, set by dragging/Q/W) swings the camera around the truck.
// `tiles` = tiles visible vertically at the truck when the camera is at its maximum distance.
export function chaseCamera(g, w, h, tiles = CHASE_TILES, heading = g.fl.a, orbit = null, eye2 = null) {
  const r = chaseRig(g, tiles, orbit ? orbit.tilt : CHASE_TILT, eye2, orbit ? orbit.yaw : 0, heading);
  const [ex, ey, ez] = r.eye, dx = r.target[0] - ex, dy = r.target[1] - ey, d = Math.hypot(dx, dy) || 1e-6, tz = r.tz, rr = Math.hypot(d, ez - tz);
  const ux = dx / d, uy = dy / d, st = d / rr, ct = (ez - tz) / rr;
  const f2h = 1 / Math.tan(OV_VFOV / 2);
  const proj = perspective((f2h * h) / w, f2h, 0, r.dist * 0.15, r.dist * 3);
  const view = viewBasis(r.eye, [-uy, ux, 0], [ux * ct, uy * ct, st], [ux * st, uy * st, -ct]);
  return { vp: mul(proj, view), eye: r.eye, w, h, chase: true, pos: r.pos, heading: r.heading, pose: { r: [-uy, ux, 0], u: [ux * ct, uy * ct, st], f: [ux * st, uy * st, -ct], near: r.dist * 0.15, far: r.dist * 3, f2h } };
}

export function chaseDriverCamera(g) {
  return povCamera(g, 1, 1);
}

export function chaseCameraLook(cam) {
  return { chase: true, forward: [...cam.pose.f], right: [...cam.pose.r] };
}

export function syncedChaseDriverCamera(g, look) {
  const f = look.forward, r = look.right;
  const h = Math.hypot(f[0], f[1]);
  const yaw = h > 1e-6 ? Math.atan2(f[1], f[0]) : Math.atan2(-r[0], r[1]);
  const pitch = Math.atan2(f[2], h) * 0.65;
  const c = Math.cos(yaw), s = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  return {
    eye: povCamera(g, 1, 1, null, false).eye,
    pose: { f: [c * cp, s * cp, sp], r: [-s, c, 0], u: [-c * sp, -s * sp, cp] },
  };
}

const FOOT_MAX = 40; // tiles from the eye; floor points further away (or above the horizon) are pulled in

// Floor (z = 0) points seen at the screen corners of `cam`, as world [x, y] pairs: top-left, top-right, bottom-right, bottom-left.
// Top corners that look past the horizon or beyond FOOT_MAX tiles slide down the screen edge until they hit the floor in range.
export function groundFootprint(cam) {
  const v = cam.vp;
  const [a, b, c, d, e, f, g, h, i] = [v[0], v[4], v[12], v[1], v[5], v[13], v[3], v[7], v[15]]; // (x, y, 1) -> clip (cx, cy, cw)
  const A = e * i - f * h, B = c * h - b * i, C = b * f - c * e;
  const D = f * g - d * i, E = a * i - c * g, F = c * d - a * f;
  const G = d * h - e * g, H = b * g - a * h, I = a * e - b * d;
  const at = (nx, ny) => {
    const X = A * nx + B * ny + C, Y = D * nx + E * ny + F, W = G * nx + H * ny + I;
    if (Math.abs(W) < 1e-9) return null;
    const x = X / W, y = Y / W, p = projectPoint(v, x, y, 0, 1, 1);
    return p && Math.hypot(x - cam.eye[0], y - cam.eye[1]) <= FOOT_MAX ? [x, y] : null;
  };
  const corner = (nx, ny) => {
    const direct = at(nx, ny);
    if (direct) return direct;
    let lo = ny, hi = -1, best = at(nx, -1); // ny = -1 is the bottom of the screen
    if (!best) return [cam.eye[0], cam.eye[1]];
    for (let k = 0; k < 24; k++) {
      const mid = (lo + hi) / 2, p = at(nx, mid);
      if (p) { best = p; hi = mid; } else lo = mid;
    }
    return best;
  };
  return [corner(-1, 1), corner(1, 1), corner(1, -1), corner(-1, -1)];
}

const OCC_MIN_VISIBLE = 0.5, OCC_STEP = 0.05, OCC_MIN_TILT = 0.05;
const OCC_PTS = [];
for (const x of [FL.back, (FL.back + FL.front) / 2, FL.front]) for (const y of [-FL.halfW, 0, FL.halfW]) for (const z of [0.3, 1.2]) OCC_PTS.push([x, y, z]);

// Does the segment a -> b pass through the wall box (full height WALL_H)? Slab test.
function segHitsWall(a, b, w, wallH) {
  let t0 = 0, t1 = 1;
  const lo = [w.x, w.y, 0], hi = [w.x + w.w, w.y + w.h, wallH];
  for (let i = 0; i < 3; i++) {
    const d = b[i] - a[i];
    if (Math.abs(d) < 1e-9) { if (a[i] < lo[i] || a[i] > hi[i]) return false; continue; }
    let ta = (lo[i] - a[i]) / d, tb = (hi[i] - a[i]) / d;
    if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta);
    t1 = Math.min(t1, tb);
    if (t0 > t1) return false;
  }
  return true;
}

// Fraction (0..1) of sample points on the forklift body that the chase camera eye sees past the walls.
function truckVisibility(g, eye, wallH = WALL_H) {
  let seen = 0;
  for (const [x, y, z] of OCC_PTS) {
    const p = toWorld(g.fl, x, y), q = [p.x, p.y, z];
    if (!g.walls.some((w) => segHitsWall(eye, q, w, w.mast ? Math.min(wallH, REPAIR_MAST_H) : wallH))) seen++;
  }
  return seen / OCC_PTS.length;
}

// Smallest tilt <= `tilt` (the camera orbits upwards, towards top-down) at which at least half of the forklift is visible
// from the chase camera (at floor position `eye2`, or behind heading + orbit yaw) with `tiles` visible; `tilt` itself when nothing obstructs it.
export function clearChaseTilt(g, tiles, heading, yaw, tilt, eye2 = null, wallH = WALL_H) {
  for (let t = tilt; ; t -= OCC_STEP) {
    t = Math.max(OCC_MIN_TILT, t);
    const eye = chaseRig(g, tiles, t, eye2, yaw, heading).eye;
    if (truckVisibility(g, eye, wallH) >= OCC_MIN_VISIBLE || t <= OCC_MIN_TILT) return t;
  }
}
