// Local forklift frame: x forward, y right, origin at the (fixed) front axle.
// Steering happens at the rear axle, so the tail swings out when turning.
export const FL = {
  L: 1.5,
  back: -1.9,
  front: 0.35,
  halfW: 0.55,
  frontWheelX: -0.15, // drawn position of the front wheels (the physical axle stays at x = 0)
  tineX0: 0.35,
  tineX1: 1.55,
  tineOff: 0.3,
  tineHalf: 0.07,
  carryX: 1.0,
  // Full steering lock: tight enough that the rear wheels swing past the
  // front axle, letting the forklift all but pivot in place when crawling
  // with empty forks. Actual available lock is tapered by speed
  // below (see maxSteerFor).
  maxSteer: 1.2,
};

export const WHEEL_R = 0.17; // rear wheel radius; the larger front wheels are 25% bigger
const ACC = 3.2;
const ROLL = 1.4;
const MAX_FWD = 4;
const MAX_REV = 2.5;
const STEER_RATE = 2.0;

// Raised forks make the forklift top-heavy: top speed and acceleration taper
// off linearly with fork level H, down to MIN_SPEED_FACTOR from SPEED_FALLOFF_H up.
// The one height limit: the tallest stack, the highest fork level, the mast and the warehouse ceiling (gl/models.js) all derive from it.
export const MAX_LAYERS = 5;
export const MAX_H = MAX_LAYERS;
const MIN_SPEED_FACTOR = 0.45;
const SPEED_FALLOFF_H = 5; // fork levels over which the slowdown builds; higher levels stay at MIN_SPEED_FACTOR

function heightSpeedFactor(h) {
  return 1 - (1 - MIN_SPEED_FACTOR) * Math.max(0, Math.min(1, h / SPEED_FALLOFF_H));
}

export function topSpeed(h, reverse = false) {
  return (reverse ? MAX_REV : MAX_FWD) * heightSpeedFactor(h);
}

// Steering lock tapers off with road speed only (not fork height): the full,
// near-pivot lock is only available standing still; at top speed it's clamped
// to a much shallower angle, like a real forklift's speed-sensitive steering.
const MIN_STEER_SPEED_FACTOR = 0.4;

function steerSpeedFactor(speed) {
  const s = Math.max(0, Math.min(1, Math.abs(speed) / MAX_FWD));
  return 1 - (1 - MIN_STEER_SPEED_FACTOR) * s;
}

const idleR = new WeakMap(); // per-forklift idle time in R (kept out of the serialised state)
const IDLE_TO_D = 3; // s idling in gear R before it switches to D

export function maxSteerFor(speed) {
  return FL.maxSteer * steerSpeedFactor(speed);
}


// Multiplayer: up to MAX_PLAYERS trucks, one primary colour each (slot i uses TRUCK_COLORS[i]).
// `dark` is a deep shade of the colour, used behind the fork gauge.
export const MAX_PLAYERS = 4;
const TRUCK_COLORS = [
  { name: 'Yellow', body: '#f9a825', roof: '#a1730f', counter: '#6d4c00', dark: '#3d2c06' },
  { name: 'Red', body: '#e53935', roof: '#8e1b18', counter: '#5a1210', dark: '#3d1210' },
  { name: 'Blue', body: '#1e88e5', roof: '#0d4f8f', counter: '#0a3560', dark: '#0e2740' },
  { name: 'Green', body: '#43a047', roof: '#256b29', counter: '#173f19', dark: '#12301a' },
];
export const truckColor = (i) => TRUCK_COLORS[i] || TRUCK_COLORS[0];

// Roof height-display segment colour: the truck's body hue shifted by SEGMENT_HUE_SHIFT, so every
// multiplayer truck's digit carries its own identity. The shift is chosen so the yellow truck (body
// hue 37.1°) gets red digits (hue 0); the same shift applies to every truck. Lightness/saturation
// floors keep every segment colour readable on the cream roof detail.
const SEGMENT_HUE_SHIFT = -37.1;
// Alternative-navigation segments mirror the shift (+37.1): same truck identity, the other
// side of the body hue, so the repair/sorter arrow reads as a different channel from the
// ordinary zone/parking arrow on the same display.
const ALT_SEGMENT_HUE_SHIFT = 37.1;
const segmentColors = [], altSegmentColors = [], ghostColors = [];
function segmentHue(slot, shift = SEGMENT_HUE_SHIFT) {
  const [r, g, b] = [1, 3, 5].map((k) => parseInt(TRUCK_COLORS[slot].body.slice(k, k + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  return [(h + shift + 360) % 360, s, l];
}
function hslColor(hh, ss, ll) {
  const c = (1 - Math.abs(2 * ll - 1)) * ss, x = c * (1 - Math.abs(((hh / 60) % 2) - 1)), m = ll - c / 2;
  const rgb = hh < 60 ? [c, x, 0] : hh < 120 ? [x, c, 0] : hh < 180 ? [0, c, x]
    : hh < 240 ? [0, x, c] : hh < 300 ? [x, 0, c] : [c, 0, x];
  return [...rgb.map((v) => v + m), 1];
}
export function truckSegmentColor(i) {
  const slot = TRUCK_COLORS[i] ? i : 0;
  if (segmentColors[slot]) return segmentColors[slot];
  const [hh, s, l] = segmentHue(slot);
  return (segmentColors[slot] = hslColor(hh, Math.max(s, 0.65), Math.max(l, 0.62)));
}
export function truckAltSegmentColor(i) {
  const slot = TRUCK_COLORS[i] ? i : 0;
  if (altSegmentColors[slot]) return altSegmentColors[slot];
  const [hh, s, l] = segmentHue(slot, ALT_SEGMENT_HUE_SHIFT);
  return (altSegmentColors[slot] = hslColor(hh, Math.max(s, 0.65), Math.max(l, 0.62)));
}
// Unlit (ghost) segments: a pale tint of the same segment hue, faint against the cream roof
// detail but still tinted per truck, so the off display reads as unlit segments, not a decal.
// Paler than the old 7-segment ghost: all fourteen segments ghost now, so each must stay faint.
export function truckGhostColor(i) {
  const slot = TRUCK_COLORS[i] ? i : 0;
  if (ghostColors[slot]) return ghostColors[slot];
  const [hh] = segmentHue(slot);
  return (ghostColors[slot] = hslColor(hh, 0.38, 0.87));
}

export function makeForklift(x, y, a) {
  return { x, y, a, speed: 0, steer: 0, brake: false, gear: 'D', roll: 0 };
}

export function toWorld(f, lx, ly) {
  const c = Math.cos(f.a), s = Math.sin(f.a);
  return { x: f.x + lx * c - ly * s, y: f.y + lx * s + ly * c };
}

export function wheelPoints(f) {
  const W = FL.halfW;
  return [toWorld(f, -FL.L, -W + 0.08), toWorld(f, -FL.L, W - 0.08), toWorld(f, FL.frontWheelX, -W - 0.02), toWorld(f, FL.frontWheelX, W + 0.02)];
}

export function toLocal(f, wx, wy) {
  const c = Math.cos(f.a), s = Math.sin(f.a);
  const dx = wx - f.x, dy = wy - f.y;
  return { x: dx * c + dy * s, y: -dx * s + dy * c };
}

function approachZero(v, d) {
  return Math.abs(v) <= d ? 0 : v - Math.sign(v) * d;
}

export function drive(f, inp, dt, h = 0) {
  const hsf = heightSpeedFactor(h);
  const capFwd = topSpeed(h), capRev = topSpeed(h, true);
  const th = inp.thr ?? (inp.up ? 1 : 0) - (inp.down ? 1 : 0); // inp.thr/inp.str: optional analog -1..1 (gamepad)
  f.brake = th * f.speed < 0; // throttle opposing the motion: brake lights
  const overCap = f.speed > capFwd || f.speed < -capRev;
  if (overCap) {
    // Raising the forks past the current speed's cap bleeds speed off like releasing
    // the throttle (even while still holding it), until back within the new cap.
    if (f.speed > capFwd) f.speed = Math.max(capFwd, f.speed - ROLL * dt);
    else f.speed = Math.min(-capRev, f.speed + ROLL * dt);
  } else if (th !== 0) {
    const against = f.speed * th < 0;
    f.speed += th * (against ? ACC * 2 : ACC) * hsf * dt;
  } else if (inp.brake) {
    // Joystick let go: actively brake (brake lights on) instead of coasting.
    f.brake = Math.abs(f.speed) > 0.05;
    f.speed = approachZero(f.speed, ACC * 2 * hsf * dt);
  } else {
    f.speed = approachZero(f.speed, ROLL * dt);
  }
  f.speed -= f.speed * 0.1 * dt;
  // The gear only flips once the truck has stopped and is about to move the other way.
  if (f.gear === 'D' && th < 0 && f.speed <= 0) f.gear = 'R';
  else if (f.gear === 'R' && th > 0 && f.speed >= 0) f.gear = 'D';
  // Idling in R (stopped, no throttle) for IDLE_TO_D seconds drops back to D to silence the beeper.
  if (f.gear === 'R' && th === 0 && Math.abs(f.speed) < 0.05) {
    const t = (idleR.get(f) || 0) + dt;
    idleR.set(f, t);
    if (t > IDLE_TO_D) f.gear = 'D';
  } else idleR.delete(f);

  const steerCap = maxSteerFor(f.speed);
  const target = (inp.str ?? (inp.right ? 1 : 0) - (inp.left ? 1 : 0)) * steerCap;
  const dSteer = Math.max(-STEER_RATE * dt, Math.min(STEER_RATE * dt, target - f.steer));
  f.steer = Math.max(-steerCap, Math.min(steerCap, f.steer + dSteer));

  f.a += (f.speed * Math.tan(f.steer) / FL.L) * dt;
  f.x += Math.cos(f.a) * f.speed * dt;
  f.y += Math.sin(f.a) * f.speed * dt;
  f.roll = ((f.roll || 0) + f.speed * dt) % (2 * Math.PI * WHEEL_R);
}
