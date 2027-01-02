import { COLORS } from '../level.js';
import { theme } from '../theme.js';
import { FL, toWorld, wheelPoints } from '../forklift.js';
import { zoneDone, zoneExt, otherTrucks, isGhost } from '../game.js';
import { parseColor } from './mesh.js';
import { BOX_H, PAL } from './models.js';
import { bots, botKey, botSpeedAtLeast } from '../bot/common.js';
import { LEVEL_H } from '../geom.js';

// Purely visual particles for the GL views (no DOM, nothing here feeds back into the game). The system watches the game
// state between frames and spawns: sparks (wall bonks, scraping), tyre smoke (`slip`: wheels spinning against something
// that does not give), box damage smoke and cardboard chips (new `hits`), dust when a stack is set down, and confetti
// when a zone is completed. State lives per game in a WeakMap and is stepped once per `g.clock` change, so the
// several views drawn in one frame (cabin + minimap) share it. Emissive sparks go in the opaque mesh, soft puffs in
// the transparent one.

const MAX = 700, FAR = 45, MAX_STEP = 0.1;
const rnd = (a = 0, b = 1) => a + Math.random() * (b - a);

const states = new WeakMap();
let particlesEnabled = true;
export function setParticlesEnabled(on) { particlesEnabled = !!on; }
export function effectsEnabled() { return particlesEnabled; }

function stateFor(g) {
  let s = states.get(g.root);
  if (!s) states.set(g.root, (s = { ps: [], flashes: [], clock: null, bonks: new Map(), carried: new Map(), hitCount: g.root.hitCount || 0, popN: Math.max(0, ...(g.root.pops || []).map((p) => p.n)), tapeBreakN: Math.max(0, ...(g.root.tapeBreaks || []).map((p) => p.n)), landingN: Math.max(0, ...(g.root.cargoLandings || []).filter((p) => p.t <= g.root.clock).map((p) => p.n)), fireN: Math.max(0, ...(g.root.fires || []).map((p) => p.n)), flareN: Math.max(0, ...(g.root.flareEvents || []).map((p) => p.n)), fireworkN: Math.max(0, ...(g.root.fireworkEvents || []).map((p) => p.n)), zones: null, acc: new Map() }));
  return s;
}

function emit(s, p) {
  if (s.ps.length >= MAX) s.ps.shift();
  s.ps.push({ age: 0, drag: 0, grav: 0, ...p });
}

const sparks = (s, x, y, z, nx, ny, n, speed) => {
  for (let i = 0; i < n; i++) {
    const a = Math.atan2(ny, nx) + rnd(-1.2, 1.2), v = rnd(0.4, 1) * speed;
    emit(s, { kind: 'spark', x, y, z, vx: Math.cos(a) * v, vy: Math.sin(a) * v, vz: rnd(0.3, 2.2), life: rnd(0.25, 0.6), size: rnd(0.025, 0.045), grav: 7, drag: 0.8 });
  }
};

const puff = (s, x, y, z, o = {}) => {
  const a = rnd(0, Math.PI * 2), v = rnd(0.05, 0.3) * (o.spread ?? 1);
  emit(s, { kind: 'smoke', x, y, z, vx: Math.cos(a) * v + (o.vx || 0), vy: Math.sin(a) * v + (o.vy || 0), vz: rnd(0.2, 0.6), life: rnd(0.7, 1.2) * (o.life ?? 1), size: o.size ?? 0.12, grow: o.grow ?? 0.35, drag: 1.2, col: o.col || [0.86, 0.86, 0.88], a0: o.a0 ?? 0.55 });
};

// Hit height: `z` of a popup is in box heights.
const hitZ = (z) => PAL + Math.max(0, z - 0.5) * BOX_H;

export function shouldSpawnSetdownDust(p, zones) {
  return !zones.some((z) => {
    const e = zoneExt(z);
    return Math.abs(p.x - z.x) <= e.x + 1e-9 && Math.abs(p.y - z.y) <= e.y + 1e-9;
  });
}

function watchTruck(s, t, dt) {
  const f = t.fl, id = t.truck.id, c = t.contact;
  const was = s.bonks.get(id);
  s.bonks.set(id, t.bonks);
  if (was !== undefined && t.bonks > was && c) {
    const pw = t.bonkPower || 0.5;
    sparks(s, c.x, c.y, 0.25, c.nx, c.ny, 8 + Math.round(pw * 26), 1.5 + pw * 3.5);
    for (let i = 0; i < 3; i++) puff(s, c.x, c.y, 0.2, { size: 0.1, grow: 0.5, col: [0.7, 0.68, 0.64], a0: 0.4, vx: c.nx * 0.4, vy: c.ny * 0.4 });
    s.flashes.push({ x: c.x, y: c.y, z: 0.6, age: 0, life: 0.16, k: 0.7 + pw });
  }
  const acc = (key, rate) => {
    const n = (s.acc.get(key) || 0) + rate * dt;
    s.acc.set(key, n % 1);
    return Math.floor(n);
  };
  if (t.scrape > 0 && c) {
    const k = acc(`sc${id}`, 18 + 16 * Math.min(t.scrape, 4));
    sparks(s, c.x, c.y, 0.2, c.nx, c.ny, k, 0.8 + t.scrape * 0.5);
  }
  if ((t.slip || 0) > 0.05) {
    const wheels = wheelPoints(f);
    for (let k = acc(`sl${id}`, 55 * t.slip); k > 0; k--) {
      const w = wheels[Math.random() < 0.75 ? (Math.random() < 0.5 ? 0 : 1) : 2 + ((Math.random() * 2) | 0)];
      puff(s, w.x, w.y, 0.08, { size: 0.09 + 0.05 * t.slip, grow: 0.55, a0: 0.35 + 0.3 * t.slip, life: 0.9, spread: 0.7 });
    }
  }
  // set down a stack: dust where it lands
  const had = s.carried.get(id);
  const has = !!t.carried;
  s.carried.set(id, has);
  if (had && !has) {
    const p = toWorld(f, FL.carryX, 0);
    if (shouldSpawnSetdownDust(p, t.zones)) {
      for (let i = 0; i < 7; i++) puff(s, p.x, p.y, 0.05, { size: 0.1, grow: 0.5, spread: 2.2, col: [0.76, 0.7, 0.62], a0: 0.4, life: 0.8 });
    }
  }
}

function watchHits(s, g) {
  const r = g.root, n = r.hitCount || 0;
  if (n > s.hitCount) {
    const h = (r.hits || []).filter((q) => !q.score && !q.check && !q.repaired).sort((a, b) => b.t - a.t)[0];
    if (h) {
      const z = hitZ(h.z), amount = Math.min(1, 0.3 + (h.pts || 1) / 8);
      for (let i = 0; i < 4 + Math.round(amount * 6); i++) puff(s, h.x + rnd(-0.3, 0.3), h.y + rnd(-0.3, 0.3), z + rnd(-0.1, 0.2), { size: 0.12, grow: 0.5, col: [0.42, 0.4, 0.38], a0: 0.5, life: 1.3 });
      for (let i = 0; i < 3 + Math.round(amount * 8); i++) {
        const a = rnd(0, Math.PI * 2), v = rnd(0.5, 1.8);
        emit(s, { kind: 'chip', x: h.x, y: h.y, z: z + 0.1, vx: Math.cos(a) * v, vy: Math.sin(a) * v, vz: rnd(1, 3), life: rnd(0.6, 1.2), size: rnd(0.03, 0.07), grav: 9, col: Math.random() < 0.5 ? [0.72, 0.55, 0.32, 1] : [0.58, 0.42, 0.24, 1] });
      }
    }
  }
  s.hitCount = n;
}

// A truck popped in or out (`pops`, queued by main.js): a big smoke cloud with a bright flash, sparks, a ring of dust,
// confetti and rising stars where it stood.
function watchPops(s, g) {
  const CONF = [[1, 0.3, 0.3], [1, 0.85, 0.2], [0.3, 0.6, 1], [0.4, 0.9, 0.4], [1, 0.5, 0.9]];
  for (const p of g.pops || []) {
    if (p.n <= s.popN) continue;
    s.popN = p.n;
    for (let i = 0; i < 26; i++) puff(s, p.x + rnd(-1, 1), p.y + rnd(-1, 1), rnd(0.1, 0.6), { size: 0.35, grow: 0.9, spread: 3, a0: 0.8, life: 1.6, col: [0.95, 0.95, 0.97] });
    for (let i = 0; i < 16; i++) { // dust ring
      const a = (i / 16) * Math.PI * 2;
      puff(s, p.x, p.y, 0.1, { size: 0.2, grow: 0.8, spread: 0, vx: Math.cos(a) * 2.2, vy: Math.sin(a) * 2.2, a0: 0.5, life: 1.2, col: [0.8, 0.76, 0.7] });
    }
    sparks(s, p.x, p.y, 0.5, 0, 0, 40, 5);
    for (let i = 0; i < 40; i++) {
      const a = rnd(0, Math.PI * 2), v = rnd(0.5, 2.6), c = CONF[i % CONF.length];
      emit(s, { kind: 'chip', x: p.x, y: p.y, z: 0.5, vx: Math.cos(a) * v, vy: Math.sin(a) * v, vz: rnd(3, 6.5), life: rnd(1.2, 2.2), size: rnd(0.04, 0.07), grav: 6, drag: 0.5, col: [c[0], c[1], c[2], 1], lit: true });
    }
    for (let i = 0; i < 8; i++) { // rising yellow stars
      const a = rnd(0, Math.PI * 2);
      emit(s, { kind: 'chip', x: p.x, y: p.y, z: 0.6, vx: Math.cos(a) * 0.6, vy: Math.sin(a) * 0.6, vz: rnd(1.5, 3), life: rnd(0.9, 1.5), size: 0.09, grav: -1, drag: 0.6, col: [1, 0.95, 0.4, 1], lit: true });
    }
    s.flashes.push({ x: p.x, y: p.y, z: 0.8, age: 0, life: 0.3, k: 2 });
  }
}

// A cone under the laser (0.5 s) burns: flames and dark smoke rise from it, the smoke lingering afterwards.
function watchFires(s, g, dt) {
  for (const f of g.fires || []) {
    const age = g.clock - f.t;
    if (age < 0 || age > 2.5) continue;
    const id = `fire-${f.n}`, n = (s.acc.get(id) || 0) + (age < 0.5 ? 60 : 4) * dt;
    s.acc.set(id, n % 1);
    for (let i = Math.floor(n); i > 0; i--) {
      if (age < 0.6) {
        const a = rnd(0, Math.PI * 2), r = rnd(0, 0.08), hot = Math.random();
        emit(s, { kind: 'chip', x: f.x + Math.cos(a) * r, y: f.y + Math.sin(a) * r, z: 0.08, vx: Math.cos(a) * 0.1, vy: Math.sin(a) * 0.1, vz: rnd(0.8, 1.8), life: rnd(0.25, 0.5), size: rnd(0.05, 0.1), grav: -1, drag: 1, col: [1, 0.35 + hot * 0.55, 0.05, 1], lit: true });
      }
      puff(s, f.x, f.y, 0.2, { size: 0.04, grow: 0.3, life: 0.9, a0: 0.4, col: [0.18, 0.17, 0.17] });
    }
  }
}

function watchTapeBreaks(s, g) {
  for (const event of g.tapeBreaks || []) {
    if (event.n <= s.tapeBreakN) continue;
    s.tapeBreakN = event.n;
    if (g.clock - event.t >= 1) continue;
    const { a, b } = event;
    if (event.kind === 'tape' && b) {
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
      const count = Math.min(40, Math.max(1, Math.ceil(len / 0.22)));
      for (let i = 0; i < count; i++) {
        const u = (i + 0.5) / count, x = a.x + dx * u, y = a.y + dy * u;
        emit(s, { kind: 'chip', x, y, z: LEVEL_H, vx: 0, vy: 0, vz: 0, life: 0.14, size: 0.07, col: [1, 0.9, 0.45, 1], lit: true });
        if (i % 2 === 0) {
          const angle = rnd(0, Math.PI * 2), speed = rnd(0.15, 0.7);
          emit(s, { kind: 'ribbon', x, y, z: LEVEL_H, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, vz: rnd(0.3, 0.9), life: rnd(0.7, 1.1), size: rnd(0.035, 0.055), grav: 1.5, drag: 0.8, col: i % 4 ? [0.12, 0.13, 0.15] : [0.91, 0.75, 0.15], phase: rnd(0, 6.28) });
        }
        if (i % 5 === 0) puff(s, x, y, LEVEL_H, { size: 0.06, grow: 0.2, a0: 0.22, life: 0.6, col: [0.68, 0.67, 0.64] });
      }
    } else if (event.kind === 'post') {
      for (let i = 0; i < 5; i++) puff(s, a.x, a.y, 0.06, { size: 0.08, grow: 0.35, spread: 1.5, a0: 0.35, life: 0.7, col: [0.76, 0.7, 0.62] });
      for (let i = 0; i < 8; i++) {
        const angle = rnd(0, Math.PI * 2), speed = rnd(0.4, 1.3);
        emit(s, { kind: 'chip', x: a.x, y: a.y, z: rnd(0.1, 0.5), vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, vz: rnd(0.8, 2), life: rnd(0.5, 0.9), size: rnd(0.025, 0.05), grav: 7, col: i % 3 ? [0.45, 0.49, 0.5, 1] : [0.47, 0.85, 0.9, 1] });
      }
    }
  }
}

function watchCargoLandings(s, g) {
  for (const event of g.cargoLandings || []) {
    if (event.n <= s.landingN || event.t > g.clock) continue;
    s.landingN = event.n;
    if (g.clock - event.t >= 1) continue;
    for (let i = 0; i < 6; i++) puff(s, event.x, event.y, event.z + 0.05, { size: 0.09, grow: 0.4, spread: 2, col: [0.76, 0.7, 0.62], a0: 0.38, life: 0.7 });
    if (!event.barrel) for (let i = 0; i < 5; i++) {
      const a = rnd(0, Math.PI * 2), v = rnd(0.35, 1.2);
      emit(s, { kind: 'chip', x: event.x, y: event.y, z: event.z + 0.1, vx: Math.cos(a) * v, vy: Math.sin(a) * v, vz: rnd(0.6, 1.5), life: rnd(0.45, 0.8), size: rnd(0.025, 0.05), grav: 7, col: [0.72, 0.55, 0.32, 1] });
    }
  }
}

// Distress flares from a fleeing bot (`flareEvents`, queued one per
// launch by followFleePath as the bot covers ground): each classic
// white/amber flare rises fast from the bot, trailing smoke that
// vanishes in well under a second (emitted in `step`). The old flare
// burned out after 1-1.3 s while still rising (launch 4.5-6, gravity
// 2.5); that burnout point is now the top of the arc, so launch speed
// and gravity are retuned to put the apex at the same height and time.
// The flare then falls back to the ground and keeps burning there for
// a random 0.2-1.2 s.
export function flareFlight(oldVz, rise) {
  const z0 = 0.55, apex = z0 + oldVz * rise - 1.25 * rise * rise;
  const grav = 2 * (apex - z0) / (rise * rise), vz = grav * rise;
  const fall = Math.sqrt(2 * apex / grav);
  return { z0, apex, grav, vz, rise, fall, flight: rise + fall };
}

function watchFlares(s, g) {
  for (const event of g.flareEvents || []) {
    if (event.n <= s.flareN) continue;
    s.flareN = event.n;
    if (g.clock - event.t >= 1) continue;
    const count = Math.max(1, Math.min(7, event.count || 1));
    for (let i = 0; i < count; i++) {
      const a = rnd(0, Math.PI * 2), v = rnd(0.1, 0.45);
      const flight = flareFlight(rnd(4.5, 6), rnd(1, 1.3));
      const groundBurn = rnd(0.2, 1.2);
      emit(s, { kind: 'flare', x: event.x, y: event.y, z: flight.z0,
        vx: Math.cos(a) * v, vy: Math.sin(a) * v, vz: flight.vz,
        life: flight.flight + groundBurn, size: 0.07, grav: flight.grav,
        drag: 0.15, delay: 0, trail: 0, rise: flight.rise,
        groundBurn, landed: false, landedAge: 0 });
    }
    s.flashes.push({ x: event.x, y: event.y, z: 0.8, age: 0, life: 0.25, k: 0.9 });
  }
}

// Tape-post fireworks (`fireworkEvents`, queued by stepTapeFireworks): a
// rocket rises from the post top and bursts half a second later as an
// emissive starburst with a light flash. Burst particles carry the delay.
// The burst reads by shape and brightness, never red-vs-green: white-hot
// rays alternate Okabe–Ito blue and orange, with the tape colour only as
// an accent, and the flash alternates blue/orange per launch.
function watchFireworks(s, g) {
  for (const event of g.fireworkEvents || []) {
    if (event.n <= s.fireworkN) continue;
    s.fireworkN = event.n;
    if (g.clock - event.t >= 1) continue;
    const z0 = 1.5 * LEVEL_H + 0.04, rise = 0.55; // DOOR_FIREWORK_RISE in doorbeacons.js
    emit(s, { kind: 'chip', x: event.x, y: event.y, z: z0, vx: rnd(-0.08, 0.08), vy: rnd(-0.08, 0.08),
      vz: 4, life: rise, size: 0.055, grav: 3, col: [1, 0.85, 0.45, 1], lit: true });
    for (let i = 0; i < 5; i++)
      puff(s, event.x, event.y, z0 + i * 0.35, { size: 0.05, grow: 0.2, a0: 0.35, life: 0.5,
        spread: 0.2, col: [0.78, 0.76, 0.72] });
    const c = parseColor(COLORS[event.color] || '#ffffff'), bz = z0 + 4 * rise - 1.5 * rise * rise;
    const BLUE = [0.35, 0.65, 1.6, 1], ORANGE = [1.6, 0.85, 0.2, 1], WHITE = [1.6, 1.55, 1.4, 1];
    // Starburst rays: even golden-angle directions over a sphere, drawn as
    // emissive velocity streaks so the star shape carries the burst.
    for (let i = 0; i < 16; i++) {
      const a = i * 2.39996, zz = 1 - (i + 0.5) / 8, rr = Math.sqrt(Math.max(0, 1 - zz * zz)), v = rnd(1.6, 2.4);
      const col = i % 4 === 0 ? WHITE : i % 4 === 1 ? BLUE : i % 4 === 2 ? ORANGE : [c[0] * 1.3, c[1] * 1.3, c[2] * 1.3, 1];
      emit(s, { kind: 'star', x: event.x, y: event.y, z: bz,
        vx: Math.cos(a) * rr * v, vy: Math.sin(a) * rr * v, vz: zz * v * 0.7,
        life: rnd(0.45, 0.7), size: rnd(0.045, 0.065), grav: 1.2, drag: 1.1,
        col, delay: rise });
    }
    for (let i = 0; i < 18; i++) {
      const a = rnd(0, Math.PI * 2), v = rnd(0.7, 2.1);
      const col = i % 3 === 0 ? [1, 1, 1, 1] : i % 3 === 1 ? [c[0], c[1], c[2], 1] : [1, 0.8, 0.3, 1];
      emit(s, { kind: 'chip', x: event.x, y: event.y, z: bz,
        vx: Math.cos(a) * v, vy: Math.sin(a) * v, vz: rnd(-0.4, 1.1),
        life: rnd(0.7, 1.15), size: rnd(0.035, 0.06), grav: 2.6, drag: 0.7,
        col, lit: true, delay: rise });
    }
    // Emissive light flash at the burst, in both themes: blue and orange
    // alternate per launch, so no burst is told apart by red vs green.
    const flashCol = event.n % 2 ? [0.45, 0.8, 1.9] : [1.9, 1.0, 0.25];
    s.flashes.push({ x: event.x, y: event.y, z: bz, age: -rise, life: 0.38, k: 1, r: 6, col: flashCol, always: true });
  }
}

function watchZones(s, g) {
  const done = g.zones.map((z) => zoneDone(g, z));
  if (s.zones && s.zones.length === done.length) {
    done.forEach((d, i) => {
      if (!d || s.zones[i]) return;
      const z = g.zones[i], c = parseColor(COLORS[z.color]);
      for (let k = 0; k < 40; k++) {
        const a = rnd(0, Math.PI * 2), v = rnd(0.4, 1.8);
        const col = k & 1 ? c : [1, 1, 1, 1];
        emit(s, { kind: 'chip', x: z.x, y: z.y, z: 0.5, vx: Math.cos(a) * v, vy: Math.sin(a) * v, vz: rnd(2.5, 5), life: rnd(1, 1.8), size: rnd(0.035, 0.06), grav: 6, drag: 0.5, col: [col[0], col[1], col[2], 1], lit: true });
      }
    });
  }
  s.zones = done;
}

function step(s, g, dt) {
  const root = g.root;
  const trucks = [g, ...otherTrucks(g).filter((t) => !isGhost(g, t.truck.id))];
  for (const t of trucks) watchTruck(s, t, dt);
  for (const b of bots(root)) {
    if (b.show !== 1 || !botSpeedAtLeast(b, 1)) continue;
    const key = botKey(root, b), x = b.x - Math.cos(b.a) * 0.2, y = b.y - Math.sin(b.a) * 0.2;
    const accumulate = (kind, rate) => {
      const id = `bot-${kind}-${key}`, n = (s.acc.get(id) || 0) + rate * dt;
      s.acc.set(id, n % 1);
      return Math.floor(n);
    };
    for (let n = accumulate('dust', 12); n > 0; n--) puff(s, x, y, 0.05, { size: 0.08, grow: 0.35, col: [0.76, 0.7, 0.62], a0: 0.35, life: 0.7 });
    if (botSpeedAtLeast(b, 1.2)) sparks(s, x, y, 0.05, -Math.cos(b.a), -Math.sin(b.a), accumulate('spark', 10), 1.4);
  }
  // Upper-box slip past 15 degrees: cardboard dust at the slipping
  // interface, kicked back against the slip. forkLean syncs with stacks,
  // so guests see the same dust without a separate event stream.
  for (const stack of root.stacks || []) {
    const lean = stack.forkLean;
    if (!lean?.skidSpeed) continue;
    const intensity = Math.min(1, lean.skidSpeed / 0.06);
    const off = stack.offs?.[lean.slipFrom ?? lean.from] || { x: 0, y: 0 };
    const x = stack.x + off.x, y = stack.y + off.y, z = (lean.slipFrom ?? lean.from) * LEVEL_H + 0.08;
    const id = `lean-skid-${root.stacks.indexOf(stack)}-${lean.from}`;
    const n = (s.acc.get(id) || 0) + (6 + 18 * intensity) * dt;
    s.acc.set(id, n % 1);
    for (let i = Math.floor(n); i > 0; i--) {
      puff(s, x + rnd(-0.35, 0.35), y + rnd(-0.35, 0.35), z,
        { size: 0.07, grow: 0.35, spread: 0.7, a0: 0.28 + 0.25 * intensity, life: 0.65,
          vx: -lean.dx * 0.3, vy: -lean.dy * 0.3, col: [0.76, 0.7, 0.62] });
    }
  }
  watchHits(s, g);
  watchPops(s, g.root);
  watchTapeBreaks(s, root);
  watchFires(s, root, dt);
  watchCargoLandings(s, root);
  watchFlares(s, root);
  watchFireworks(s, root);
  watchZones(s, root);
  for (const p of [...s.ps]) {
    if (p.delay > 0) { p.delay -= dt; continue; }
    p.age += dt;
    const k = Math.exp(-p.drag * dt);
    p.vx *= k; p.vy *= k;
    if (p.kind === 'smoke') p.vz *= k;
    else if (!(p.kind === 'flare' && p.landed)) p.vz -= p.grav * dt;
    p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
    if (p.kind === 'flare') {
      if (!p.landed && p.vz < 0 && p.z <= 0.01) {
        // Touchdown: stay where it fell and burn for the rolled
        // ground time, whatever the integration step did to the
        // predicted flight time. A brief ground flash marks the hit
        // in dark mode; the launch pop/whistle is unchanged.
        p.z = 0.01; p.vx = 0; p.vy = 0; p.vz = 0;
        p.landed = true; p.landedAge = p.age;
        p.life = p.age + p.groundBurn;
        s.flashes.push({ x: p.x, y: p.y, z: 0.25, age: 0,
          life: Math.min(0.35, p.groundBurn), k: 0.55, r: 2.2 });
      }
      // Fast-vanishing smoke while airborne; sparser once grounded so
      // a seven-flare salvo cannot flood the 700-particle cap.
      p.trail -= dt;
      if (p.trail <= 0) {
        p.trail = p.landed ? 0.12 : p.vz > 0 ? 0.03 : 0.06;
        puff(s, p.x, p.y, Math.max(0.05, p.z), { size: 0.05, grow: 0.25, a0: 0.45, life: 0.45,
          spread: 0.3, vx: p.vx * 0.3, vy: p.vy * 0.3, col: [0.75, 0.73, 0.7] });
      }
    }
    if (p.kind !== 'smoke' && p.kind !== 'flare' && p.z < 0.01) { p.z = 0.01; p.vz = Math.abs(p.vz) * 0.35; p.vx *= 0.6; p.vy *= 0.6; }
    if (p.grow) p.size += p.grow * dt;
  }
  s.ps = s.ps.filter((p) => p.age < p.life);
  for (const fl of s.flashes) fl.age += dt;
  s.flashes = s.flashes.filter((fl) => fl.age < fl.life); // negative age = delayed burst flash
}

// Camera-facing quad at (x, y, z) with half-size `r` (`stretch` lengthens it along the screen-space direction of motion).
function billboard(m, p, eye, r, color, emissive, vel, ribbonAngle) {
  let vx = eye[0] - p.x, vy = eye[1] - p.y, vz = eye[2] - p.z;
  const l = Math.hypot(vx, vy, vz) || 1;
  vx /= l; vy /= l; vz /= l;
  let rx = -vy, ry = vx, rz = 0; // right = up(z) x toEye
  const rl = Math.hypot(rx, ry) || 1;
  rx /= rl; ry /= rl;
  let ux = vy * rz - vz * ry, uy = vz * rx - vx * rz, uz = vx * ry - vy * rx;
  if (ribbonAngle !== undefined) {
    const c = Math.cos(ribbonAngle), s = Math.sin(ribbonAngle);
    const x = rx * c + ux * s, y = ry * c + uy * s, z = rz * c + uz * s;
    ux = (ux * c - rx * s) * 2.5; uy = (uy * c - ry * s) * 2.5; uz = (uz * c - rz * s) * 2.5;
    rx = x; ry = y; rz = z;
  }
  if (vel) { // streak: the quad's long axis follows the velocity
    const sp = Math.hypot(vel[0], vel[1], vel[2]);
    if (sp > 0.01) {
      const k = Math.min(3, 1 + sp * 0.35);
      ux = vel[0] / sp; uy = vel[1] / sp; uz = vel[2] / sp;
      const dx = uy * vz - uz * vy, dy = uz * vx - ux * vz, dz = ux * vy - uy * vx, dl = Math.hypot(dx, dy, dz) || 1;
      rx = dx / dl; ry = dy / dl; rz = dz / dl;
      const a = [p.x - ux * r * k - rx * r * 0.5, p.y - uy * r * k - ry * r * 0.5, p.z - uz * r * k - rz * r * 0.5];
      quad(m, a, [rx * r, ry * r, rz * r], [ux * r * 2 * k, uy * r * 2 * k, uz * r * 2 * k], color, emissive);
      return;
    }
  }
  quad(m, [p.x - rx * r - ux * r, p.y - ry * r - uy * r, p.z - rz * r - uz * r], [rx * 2 * r, ry * 2 * r, rz * 2 * r], [ux * 2 * r, uy * 2 * r, uz * 2 * r], color, emissive);
}

function quad(m, o, a, b, color, emissive) {
  const n = emissive ? [0, 0, 0] : [0, 0, 1];
  const P = (i, j) => [o[0] + a[0] * i + b[0] * j, o[1] + a[1] * i + b[1] * j, o[2] + a[2] * i + b[2] * j];
  m.quad(P(0, 0), P(1, 0), P(1, 1), P(0, 1), n, color);
}

// Steps the particle system to `g.clock` (once per clock value) and adds the particles to the meshes. Returns the extra
// point lights (spark flashes in dark mode; firework burst flashes in both themes).
export function addParticles(om, tm, g, eye) {
  const s = stateFor(g), now = g.root.clock;
  if (!particlesEnabled) {
    s.ps.length = 0;
    s.flashes.length = 0;
    s.clock = null;
    s.zones = null;
    s.tapeBreakN = Math.max(s.tapeBreakN, ...(g.root.tapeBreaks || []).map((p) => p.n));
    s.flareN = Math.max(s.flareN, ...(g.root.flareEvents || []).map((p) => p.n));
    s.fireworkN = Math.max(s.fireworkN, ...(g.root.fireworkEvents || []).map((p) => p.n));
    s.landingN = Math.max(s.landingN, ...(g.root.cargoLandings || []).filter((p) => p.t <= now).map((p) => p.n));
    return [];
  }
  if (s.clock === null || now < s.clock || now - s.clock > 1) { s.ps.length = 0; s.flashes.length = 0; s.clock = now; s.tapeBreakN = Math.max(0, ...(g.root.tapeBreaks || []).map((p) => p.n)); s.flareN = Math.max(0, ...(g.root.flareEvents || []).map((p) => p.n)); s.fireworkN = Math.max(0, ...(g.root.fireworkEvents || []).map((p) => p.n)); s.acc.clear(); s.landingN = Math.max(0, ...(g.root.cargoLandings || []).filter((p) => p.t <= now).map((p) => p.n)); if (s.zones === null) watchZones(s, g.root); }
  else if (now > s.clock) { const dt = Math.min(MAX_STEP, now - s.clock); s.clock = now; step(s, g, dt); }
  const dark = theme().dark ? 0.55 : 1;
  for (const p of s.ps) {
    if (p.delay > 0) continue;
    const d = Math.hypot(p.x - eye[0], p.y - eye[1]);
    if (d > FAR) continue;
    const t = p.age / p.life;
    if (p.kind === 'star') { // emissive starburst ray, bright then fading
      const fade = 1 - t * t;
      billboard(om, p, eye, p.size * Math.max(1, d / 7), [p.col[0] * fade, p.col[1] * fade, p.col[2] * fade, 1], true, [p.vx, p.vy, p.vz]);
    } else if (p.kind === 'flare') { // white-hot core cooling to amber
      // Colour by phase, not total life: white-hot to the apex, amber
      // on the fall, deep amber shrinking away on the ground.
      const ft = p.landed ? 0.8 + 0.2 * Math.min(1, (p.age - p.landedAge) / p.groundBurn)
        : p.age < p.rise ? 0.55 * p.age / p.rise
        : 0.55 + 0.25 * Math.min(1, (p.age - p.rise) / Math.max(0.01, p.life - p.groundBurn - p.rise));
      const shrink = p.landed ? 1 - 0.35 * Math.min(1, (p.age - p.landedAge) / p.groundBurn) : 1;
      billboard(om, p, eye, p.size * shrink * Math.max(1, d / 7), [1, 0.95 - 0.35 * ft, 0.75 - 0.65 * ft, 1], true, [p.vx, p.vy, p.vz]);
    } else if (p.kind === 'spark') {
      const hot = 1 - t;
      billboard(om, p, eye, p.size * Math.max(1, d / 7), [1, 0.4 + 0.55 * hot, 0.1 + 0.5 * hot * hot, 1], true, [p.vx, p.vy, p.vz]);
    } else if (p.kind === 'chip' || p.kind === 'ribbon') {
      billboard(p.lit ? om : tm, p, eye, p.size, [p.col[0] * dark, p.col[1] * dark, p.col[2] * dark, 1 - Math.max(0, t - 0.7) / 0.3], !!p.lit, null, p.kind === 'ribbon' ? p.phase + p.age * 8 + Math.sin(p.age * 15) * 0.4 : undefined);
    } else {
      const a = p.a0 * (1 - t) * Math.min(1, p.age / 0.08);
      billboard(tm, p, eye, p.size, [p.col[0] * dark, p.col[1] * dark, p.col[2] * dark, a], true);
    }
  }
  const darkTheme = theme().dark;
  return s.flashes.filter((f) => f.age >= 0 && (darkTheme || f.always)).map((f) => {
    const fade = 1 - f.age / f.life, base = f.col || [1.4, 0.7, 0.2];
    return { x: f.x, y: f.y, z: f.z, r: f.r || 3.2, col: base.map((v) => v * f.k * fade), d: Math.hypot(f.x - eye[0], f.y - eye[1]), noShadow: true, decay: 1.4 };
  });
}
