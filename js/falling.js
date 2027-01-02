// Hybrid falling-box physics.
//
// Normal stacks stay logical. Only a unit that has toppled/dropped becomes a
// rigid body (an oriented box, or a barrel approximated by its box hull) until
// it sleeps, when game.js converts it back to a logical stack with the exact
// resting pose. The solver is deliberately small: sequential impulses,
// friction, a little restitution, positional depenetration, fixed substeps.
// Bodies and colliders are plain JSON data so saves and host snapshots carry
// a fall in progress exactly.

export const FALL_GRAVITY = 6.2; // tiles/s^2, tuned to the game's scale
const RESTITUTION = 0.13;
const FRICTION = 0.7;
const SLOP = 0.002;
const MAX_SPEED = 9;

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const vec = (x = 0, y = 0, z = 0) => ({ x, y, z });
const add = (a, b) => vec(a.x + b.x, a.y + b.y, a.z + b.z);
const sub = (a, b) => vec(a.x - b.x, a.y - b.y, a.z - b.z);
const scale = (a, k) => vec(a.x * k, a.y * k, a.z * k);
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a, b) => vec(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const len = (a) => Math.hypot(a.x, a.y, a.z);
const norm = (a, fallback = vec(0, 0, 1)) => {
  const l = len(a);
  return l > 1e-9 ? scale(a, 1 / l) : { ...fallback };
};

export function quatAxisAngle(axis, angle) {
  const a = norm(axis, vec(1, 0, 0)), s = Math.sin(angle / 2);
  return [a.x * s, a.y * s, a.z * s, Math.cos(angle / 2)];
}
export function quatMul(a, b) {
  const [ax, ay, az, aw] = a, [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}
export function quatNorm(q) {
  const l = Math.hypot(...q) || 1;
  return q.map((v) => v / l);
}
export function quatRotate(q, v) {
  const [x, y, z, w] = quatNorm(q);
  const uv = cross(vec(x, y, z), v);
  const uuv = cross(vec(x, y, z), uv);
  return add(v, scale(add(scale(uv, w), uuv), 2));
}
export const quatYaw = (yaw) => [0, 0, Math.sin(yaw / 2), Math.cos(yaw / 2)];
export function quatSlerp(a, b, t) {
  let bb = b;
  let d = a.reduce((s, v, i) => s + v * b[i], 0);
  if (d < 0) { bb = b.map((v) => -v); d = -d; }
  if (d > 0.9995) return quatNorm(a.map((v, i) => v + (bb[i] - v) * t));
  const theta = Math.acos(clamp(d, -1, 1)), s = Math.sin(theta);
  return quatNorm(a.map((v, i) => (Math.sin((1 - t) * theta) * v + Math.sin(t * theta) * bb[i]) / s));
}

export function makeBody({ x, y, z, hx, hy, hz, yaw = 0, q = null, vx = 0, vy = 0, vz = 0,
  wx = 0, wy = 0, wz = 0, mass = 1, kind = 'box' }) {
  return {
    kind, x, y, z, hx, hy, hz, vx, vy, vz, wx, wy, wz,
    q: quatNorm(q || quatYaw(yaw)), mass,
    age: 0, rest: 0, support: null, supportKind: null, supportId: null,
    impacts: {}, palletLoose: false,
  };
}

export function bodyAxes(body) {
  return [quatRotate(body.q, vec(1, 0, 0)), quatRotate(body.q, vec(0, 1, 0)), quatRotate(body.q, vec(0, 0, 1))];
}
export function bodyVertices(body) {
  const axes = bodyAxes(body), out = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    out.push(add(vec(body.x, body.y, body.z),
      add(scale(axes[0], sx * body.hx), add(scale(axes[1], sy * body.hy), scale(axes[2], sz * body.hz)))));
  }
  return out;
}
export const bodyUp = (body) => bodyAxes(body)[2];
export const bodySpeed = (body) => Math.hypot(body.vx, body.vy, body.vz);
export const bodySpin = (body) => Math.hypot(body.wx, body.wy, body.wz);

function inertia(body) {
  const m = body.mass;
  return [
    m * (body.hy * body.hy + body.hz * body.hz) / 3,
    m * (body.hx * body.hx + body.hz * body.hz) / 3,
    m * (body.hx * body.hx + body.hy * body.hy) / 3,
  ];
}
function inverseInertiaWorld(body, v) {
  const axes = bodyAxes(body), inv = inertia(body).map((i) => 1 / Math.max(i, 1e-6));
  let out = vec();
  for (let i = 0; i < 3; i++) out = add(out, scale(axes[i], dot(v, axes[i]) * inv[i]));
  return out;
}
function velocityAt(body, point) {
  const r = sub(point, vec(body.x, body.y, body.z));
  return add(vec(body.vx, body.vy, body.vz), cross(vec(body.wx, body.wy, body.wz), r));
}
function applyImpulse(body, impulse, point) {
  body.vx += impulse.x / body.mass; body.vy += impulse.y / body.mass; body.vz += impulse.z / body.mass;
  const r = sub(point, vec(body.x, body.y, body.z));
  const dw = inverseInertiaWorld(body, cross(r, impulse));
  body.wx += dw.x; body.wy += dw.y; body.wz += dw.z;
}
function effectiveMass(body, point, normal) {
  const r = sub(point, vec(body.x, body.y, body.z));
  const rn = cross(r, normal);
  return 1 / body.mass + dot(normal, cross(inverseInertiaWorld(body, rn), r));
}

// OBB vs OBB SAT. Colliders use the same shape fields as bodies; a collider
// may carry velocity (truck/bot) and metadata for the impact callback.
function obbContact(a, b) {
  const axesA = bodyAxes(a), axesB = bodyAxes(b);
  const d = vec(b.x - a.x, b.y - a.y, b.z - a.z);
  const candidates = [...axesA, ...axesB];
  for (const u of axesA) for (const v of axesB) {
    const c = cross(u, v);
    if (len(c) > 1e-6) candidates.push(norm(c));
  }
  let best = null;
  for (const raw of candidates) {
    const axis = norm(raw);
    const ra = Math.abs(dot(axesA[0], axis)) * a.hx + Math.abs(dot(axesA[1], axis)) * a.hy + Math.abs(dot(axesA[2], axis)) * a.hz;
    const rb = Math.abs(dot(axesB[0], axis)) * b.hx + Math.abs(dot(axesB[1], axis)) * b.hy + Math.abs(dot(axesB[2], axis)) * b.hz;
    const dist = dot(d, axis), overlap = ra + rb - Math.abs(dist);
    if (overlap <= 0) return null;
    if (!best || overlap < best.depth) best = { depth: overlap, normal: scale(axis, dist >= 0 ? 1 : -1) }; // a -> b
  }
  // Contact point: deepest vertex of each box toward the other, averaged.
  const deepest = (body, dir) => bodyVertices(body).reduce((p, v) => (dot(v, dir) > dot(p, dir) ? v : p));
  const pa = deepest(a, best.normal), pb = deepest(b, scale(best.normal, -1));
  return { ...best, point: scale(add(pa, pb), 0.5) };
}

function solveContact(body, other, contact, dt, events, applyFriction = true) {
  // Normal points body -> other; impulse on body is along -normal.
  const n = contact.normal, point = contact.point;
  const otherVel = other.body ? velocityAt(other.body, point) : vec(other.vx || 0, other.vy || 0, other.vz || 0);
  const rel = sub(velocityAt(body, point), otherVel);
  const vn = dot(rel, n); // >0 closing into other
  const invMass = effectiveMass(body, point, n) + (other.body ? effectiveMass(other.body, point, n) : 0);
  let impulseMag = 0;
  if (vn > -0.02) {
    const restitution = vn > 0.55 ? RESTITUTION : 0;
    impulseMag = vn * (1 + restitution) / invMass;
    impulseMag = Math.max(0, impulseMag);
    const impulse = scale(n, -impulseMag);
    applyImpulse(body, impulse, point);
    if (other.body) applyImpulse(other.body, scale(impulse, -1), point);
    // Friction: oppose tangential relative velocity, capped by normal impulse.
    const rel2 = sub(velocityAt(body, point), other.body ? velocityAt(other.body, point) : otherVel);
    const tangent = sub(rel2, scale(n, dot(rel2, n)));
    const tl = len(tangent);
    if (applyFriction && tl > 1e-6 && impulseMag > 0) {
      const tImpulse = Math.min(tl / invMass, impulseMag * (other.friction ?? FRICTION));
      const f = scale(tangent, -tImpulse / tl);
      applyImpulse(body, f, point);
      if (other.body) applyImpulse(other.body, scale(f, -1), point);
    }
  }
  // Positional depenetration, split with a dynamic other body.
  const corr = Math.max(0, contact.depth - SLOP) * 0.72;
  if (corr > 0) {
    const share = other.body ? other.body.mass / (body.mass + other.body.mass) : 1;
    body.x -= n.x * corr * share; body.y -= n.y * corr * share; body.z -= n.z * corr * share;
    if (other.body) {
      const s2 = 1 - share;
      other.body.x += n.x * corr * s2; other.body.y += n.y * corr * s2; other.body.z += n.z * corr * s2;
    }
  }
  if (n.z < -0.45) { // other is below body: support
    body.support = other.id || other.kind || 'floor';
    body.supportKind = other.kind || 'floor';
    body.supportId = other.id ?? null;
  }
  if (impulseMag > 0.012 && vn > 0.08) {
    events.push({
      body, other, point, normal: scale(n, -1), // normal into body
      impulse: impulseMag, deltaV: Math.max(impulseMag / body.mass, vn * 0.72), closing: vn,
      contactSpeed: len(rel),
    });
  }
  return impulseMag;
}

// Step all bodies. `collidersFor(body)` returns static/kinematic colliders;
// dynamic-vs-dynamic is handled pairwise. onImpact(event) may mutate game
// state (damage, chain topples, pallet separation) but must not remove the
// body being stepped; game.js queues such conversions for after the step.
export function stepBodies(bodies, dt, collidersFor, onImpact = () => {}) {
  if (!bodies.length || dt <= 0) return;
  const steps = Math.max(1, Math.ceil(dt / (1 / 240)));
  const h = dt / steps;
  for (let step = 0; step < steps; step++) {
    for (const body of bodies) {
      body.age += h;
      // A leaning body on a support keeps toppling (or settling back):
      // contact friction alone can freeze it mid-lean. Uses last substep's
      // support, before it is reset below.
      if (body.supportKind && body.age > 0.08) {
        const up = bodyUp(body);
        if (up.z > 0.15 && up.z < 0.985) {
          const k = 40 * (1 - up.z) * h;
          body.wx += -up.y * k; body.wy += up.x * k;
        }
      }
      body.support = null; body.supportKind = null; body.supportId = null;
      body.vz -= FALL_GRAVITY * h;
      const damp = Math.exp(-0.08 * h), spinDamp = Math.exp(-0.12 * h);
      body.vx *= damp; body.vy *= damp; body.vz *= Math.exp(-0.02 * h);
      body.wx *= spinDamp; body.wy *= spinDamp; body.wz *= spinDamp;
      const sp = bodySpeed(body);
      if (sp > MAX_SPEED) { const k = MAX_SPEED / sp; body.vx *= k; body.vy *= k; body.vz *= k; }
      const spinNow = bodySpin(body);
      if (spinNow > 5.2) { const k = 5.2 / spinNow; body.wx *= k; body.wy *= k; body.wz *= k; }
      body.x += body.vx * h; body.y += body.vy * h; body.z += body.vz * h;
      const w = vec(body.wx, body.wy, body.wz), wl = len(w);
      if (wl > 1e-9) body.q = quatNorm(quatMul(quatAxisAngle(w, wl * h), body.q));
    }
    const events = [];
    for (let iter = 0; iter < 5; iter++) {
      for (const body of bodies) {
        // Floor plane z=0.
        for (const v of bodyVertices(body)) if (v.z < 0.004) {
          solveContact(body, { kind: 'floor', id: 'floor' },
            { depth: Math.max(0, -v.z), normal: vec(0, 0, -1), point: v }, h, iter === 0 ? events : [], iter === 0);
        }
        for (const collider of collidersFor(body)) {
          if (Math.abs(collider.x - body.x) > 3 || Math.abs(collider.y - body.y) > 3 || Math.abs(collider.z - body.z) > 3) continue;
          const contact = obbContact(body, collider);
          if (contact) solveContact(body, collider, contact, h, iter === 0 ? events : [], iter === 0);
        }
      }
      for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i], b = bodies[j];
        if (Math.abs(a.x - b.x) > 3 || Math.abs(a.y - b.y) > 3 || Math.abs(a.z - b.z) > 3) continue;
        const contact = obbContact(a, b);
        if (contact) solveContact(a, b === a ? b : { body: b, kind: b.kind, id: b.id }, contact, h, iter === 0 ? events : [], iter === 0);
      }
    }
    for (const event of events) onImpact(event);
    for (const body of bodies) {
      const calm = body.support && bodySpeed(body) < 0.13 && bodySpin(body) < 0.28;
      body.rest = calm ? body.rest + h : 0;
      if (body.rest > 0.12) { // settle damping so sleep is reachable
        body.vx *= 0.82; body.vy *= 0.82; body.vz *= 0.82;
        body.wx *= 0.78; body.wy *= 0.78; body.wz *= 0.78;
      }
    }
  }
}

export const bodyAsleep = (body) => {
  const up = bodyUp(body);
  if ((body.supportKind === 'floor' || body.supportKind === 'tines') && up.z > 0.35 && up.z < 0.97 && body.age < 4) return false;
  return body.rest > 0.55 || body.age > 7;
};

// Damage points for one impact: impulse per mass (delta-v), concentrated by
// corner/edge contact, kinder in Easy. A slow floor topple lands around
// delta-v 0.5-1.2 -> a few points; a height/crash impact saturates at 50.
export function impactDamage(event, easy = false) {
  const dv = event.deltaV;
  if (dv < 0.28) return 0;
  const concentration = event.corner ? 1.35 : event.edge ? 1.15 : 0.85;
  const pts = Math.pow(Math.max(0, dv - 0.25), 1.45) * 3.4 * concentration;
  return Math.min(50, Math.round(pts * (easy ? 0.45 : 1)));
}

// Classify contact point in body-local space for dent/damage concentration.
export function contactClass(body, point) {
  const axes = bodyAxes(body);
  const local = sub(point, vec(body.x, body.y, body.z));
  const u = Math.abs(dot(local, axes[0])) / body.hx;
  const v = Math.abs(dot(local, axes[1])) / body.hy;
  const w = Math.abs(dot(local, axes[2])) / body.hz;
  const near = [u, v, w].filter((t) => t > 0.72).length;
  return { corner: near >= 3, edge: near === 2, local: [dot(local, axes[0]), dot(local, axes[1]), dot(local, axes[2])] };
}
