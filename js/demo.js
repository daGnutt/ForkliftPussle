import { newGame, forkUp, forkDown, stepDrawForks, stepSkidMarks, OIL_DROP_AREA, wonkyStack, zoneDone } from './game.js';
import { rectPoly, FORK_CLEARANCE } from './geom.js';
import { FL } from './forklift.js';
import { makeBot, makeInspector, makeConeBot, makeTapeBot, stepBot, stepInspector, stepConeBot, stepTapeBot, stepConeCollisions, stepTapeCollisions, zoneMarkKey, circlesOf } from './bot.js';

// Scripted forklift for the GL splash diorama (pure, DOM-free). The forklift moves completed stacks to a central
// staging spot and back. Its pose follows Hermite paths, with the heading and steering derived from the path.

const ROOM = { w: 18, h: 14 };
const T = 3;
const SPOTS = [{ x: 4, y: 3, a: Math.PI }, { x: 14, y: 3, a: 0 }, { x: 14, y: 7, a: 0 }, { x: 4, y: 7, a: Math.PI }];
const STAGING_X = 1.5;
const OUT = 2.6; // tiles the truck backs away from a spot
const V_FWD = 3, V_APPROACH = 2.2, V_BACK = 1.8; // approximate peak speeds, tiles/s

const spotPose = (s) => ({ x: s.x - Math.cos(s.a) * FL.carryX, y: s.y - Math.sin(s.a) * FL.carryX, h: s.a });
const backed = (p, d = OUT) => ({ x: p.x - Math.cos(p.h) * d, y: p.y - Math.sin(p.h) * d, h: p.h });

// Hermite path p0 -> p1, driving forwards (dir 1) or backwards (dir -1); k scales the end tangents.
function leg(p0, p1, dir, vmax, k, startSpeed = 0, endSpeed = 0) {
  const m0 = [dir * Math.cos(p0.h) * k, dir * Math.sin(p0.h) * k], m1 = [dir * Math.cos(p1.h) * k, dir * Math.sin(p1.h) * k];
  const a = [p0.x, p0.y], b = [p1.x, p1.y];
  const eval_ = (t) => {
    const t2 = t * t, t3 = t2 * t;
    const c = [2 * t3 - 3 * t2 + 1, t3 - 2 * t2 + t, -2 * t3 + 3 * t2, t3 - t2];
    const d1 = [6 * t2 - 6 * t, 3 * t2 - 4 * t + 1, -6 * t2 + 6 * t, 3 * t2 - 2 * t];
    const d2 = [12 * t - 6, 6 * t - 4, -12 * t + 6, 6 * t - 2];
    const at = (w, i) => w[0] * a[i] + w[1] * m0[i] + w[2] * b[i] + w[3] * m1[i];
    return { x: at(c, 0), y: at(c, 1), dx: at(d1, 0), dy: at(d1, 1), ddx: at(d2, 0), ddy: at(d2, 1) };
  };
  const N = 64, cum = [0];
  let prev = eval_(0);
  for (let i = 1; i <= N; i++) {
    const q = eval_(i / N);
    cum.push(cum[i - 1] + Math.hypot(q.x - prev.x, q.y - prev.y));
    prev = q;
  }
  const len = cum[N];
  const tAt = (sigma) => {
    const target = sigma * len;
    let lo = 0, hi = N;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= target) lo = mid; else hi = mid; }
    return (lo + (cum[hi] > cum[lo] ? (target - cum[lo]) / (cum[hi] - cum[lo]) : 0)) / N;
  };
  const at = (sigma) => {
    const e = eval_(tAt(sigma)), v = Math.hypot(e.dx, e.dy) || 1;
    return { x: e.x, y: e.y, h: Math.atan2(e.dy, e.dx) + (dir < 0 ? Math.PI : 0), kappa: (e.dx * e.ddy - e.dy * e.ddx) / (v * v * v) };
  };
  const dur = Math.max(0.5, (1.5 * len) / vmax);
  const v0 = startSpeed * dur / len, v1 = endSpeed * dur / len;
  const progress = (x) => x * (v0 + x * (3 - 2 * v0 - v1 + x * (v0 + v1 - 2)));
  const velocity = (x) => (v0 + x * (2 * (3 - 2 * v0 - v1) + 3 * x * (v0 + v1 - 2))) * len / dur;
  return { type: 'leg', dir, len, dur, at, progress, velocity };
}

// Forward drive between two poses; a U-turn gets a via point beside the chord (towards the room's middle) so the path loops.
function drive(p0, p1, vmax) {
  const turn = Math.abs(Math.atan2(Math.sin(p1.h - p0.h), Math.cos(p1.h - p0.h)));
  const chord = Math.hypot(p1.x - p0.x, p1.y - p0.y);
  if (turn < 2.2 || chord < 1) return [leg(p0, p1, 1, vmax, chord * 1.2 + 1.5)];
  const ux = (p1.x - p0.x) / chord, uy = (p1.y - p0.y) / chord;
  let nx = -uy, ny = ux;
  const mx = (p0.x + p1.x) / 2, my = (p0.y + p1.y) / 2;
  if (nx * (9 - mx) + ny * (5 - my) < 0) { nx = -nx; ny = -ny; }
  const off = 4;
  const via = { x: mx + nx * off, y: my + ny * off, h: Math.atan2(uy, ux) };
  const k = chord * 0.7 + 3.5;
  const joinSpeed = Math.min(vmax * 0.6, 1.2);
  return [leg(p0, via, 1, vmax, k, 0, joinSpeed), leg(via, p1, 1, vmax, k, joinSpeed, 0)];
}

export function createDemo(random = Math.random) {
  const g = newGame(1);
  const wall = (x, y, w, h) => ({ x, y, w, h, poly: rectPoly(x + w / 2, y + h / 2, w / 2, h / 2) });
  g.w = ROOM.w;
  g.h = ROOM.h;
  g.walls = [wall(-T, -T, ROOM.w + 2 * T, T), wall(-T, ROOM.h, ROOM.w + 2 * T, T), wall(-T, 0, T, ROOM.h), wall(ROOM.w, 0, T, ROOM.h)];
  g.pillars = [];
  g.charger = null;
  g.areas = [{ x: 5, y: 10.4, w: 5, h: 2, color: 1 }];
  g.bays = [];
  g.doors = [];
  g.repair = null;
  g.level = 1;
  g.seed = 0;
  g.zones = [
    { x: 4, y: 3, color: 4, count: 1 },
    { x: 14, y: 3, color: 0, count: 2 },
    { x: 14, y: 7, color: 2, count: 1 },
    { x: 4, y: 7, color: 3, count: 3 },
    { x: 6, y: 11.4, color: 1, count: 1 },
    { x: 9, y: 11.4, color: 1, count: 1 },
  ];
  g.stacks = [{ x: SPOTS[1].x, y: SPOTS[1].y, layers: [0, 0] }, { x: SPOTS[2].x, y: SPOTS[2].y, layers: [2] }, { x: SPOTS[3].x, y: SPOTS[3].y, layers: [3, 3, 3] },
    { x: 6, y: 11.4, layers: [1] }, { x: 9, y: 11.4, layers: [1] }].map(wonkyStack);
  g.parking = { x: ROOM.w / 2, y: ROOM.h - 1.2, a: 0 };
  const start = { x: ROOM.w / 2, y: ROOM.h / 2, h: 0 };
  g.start = { x: start.x, y: start.y, a: start.h };
  Object.assign(g.fl, { x: start.x, y: start.y, a: start.h, speed: 0, steer: 0 });
  g.hatch = { x: ROOM.w / 2, y: 0, nx: 0, ny: 1, a: Math.PI / 2 };
  g.bot = makeBot(g);
  g.inspector = makeInspector(g);
  g.coneBot = makeConeBot(g);
  g.tapeBot = makeTapeBot(g);
  g.fixBot = null;

  const q = [];
  let source = 1, cur = start;
  const wait = (t) => q.push({ type: 'wait', dur: t });
  const act = (fn) => q.push({ type: 'act', fn });
  function plan() {
    const src = source, spot = SPOTS[src], from = spotPose(spot);
    const stageX = ROOM.w / 2 + Math.cos(spot.a) * STAGING_X;
    const to = spotPose({ x: stageX, y: spot.y, a: spot.a });
    q.push({ type: 'ready', zone: g.zones[src] });
    q.push(...drive(cur, from, V_APPROACH));
    wait(0.2);
    act(() => forkUp(g));
    wait(0.7);
    q.push(leg(from, to, -1, V_BACK, Math.abs(spot.x - stageX)));
    wait(0.2);
    act(() => forkDown(g));
    wait(0.7);
    q.push(leg(to, backed(to), -1, V_BACK, OUT));
    wait(0.5);
    q.push(leg(backed(to), to, 1, V_APPROACH, OUT));
    wait(0.2);
    act(() => forkUp(g));
    wait(0.7);
    q.push(leg(to, from, 1, V_FWD, Math.abs(spot.x - stageX)));
    wait(0.2);
    act(() => forkDown(g));
    wait(0.7);
    q.push(leg(from, backed(from), -1, V_BACK, OUT));
    cur = backed(from);
    source = src === 3 ? 1 : src + 1;
  }

  let el = 0, skidAt = 0;
  const demoBots = [g.bot, g.inspector, g.coneBot, g.tapeBot];
  function botInWay(t, elapsed) {
    if (t.type !== 'leg') return false;
    for (const ahead of [0, 0.35, 0.7]) {
      const p = t.at(t.progress(Math.min(1, (elapsed + ahead) / t.dur)));
      const truck = { fl: { x: p.x, y: p.y, a: p.h }, carried: g.carried };
      if (circlesOf(truck).some((c) => demoBots.some((b) =>
        b.show > 0 && Math.hypot(b.x - c.x, b.y - c.y) < c.r + 0.55))) return true;
    }
    return false;
  }
  function apply(t, x) {
    const f = g.fl;
    if (t.type === 'wait') { f.speed = 0; f.brake = false; return; }
    const p = t.at(t.progress(x));
    f.x = p.x; f.y = p.y; f.a = p.h;
    f.speed = t.dir * t.velocity(x);
    f.steer = Math.atan(t.dir * FL.L * p.kappa);
    f.gear = t.dir < 0 ? 'R' : 'D';
    f.brake = x > 0.8;
  }

  function step(dt) {
    g.clock += dt;
    let rest = dt;
    for (;;) {
      if (!q.length) plan();
      const t = q[0];
      if (t.type === 'ready') {
        const key = `stack:${zoneMarkKey(t.zone)}:`;
        if (new Set(g.cones.filter((c) => c.goalId?.startsWith(key) && !c.retire).map((c) => c.goalId)).size < 4) {
          g.fl.speed = 0;
          break;
        }
        q.shift();
        continue;
      }
      if (t.type === 'act') { t.fn(); q.shift(); continue; }
      if (botInWay(t, el + rest)) {
        g.fl.speed = t.dir * 0.16;
        break;
      }
      el += rest;
      rest = 0;
      apply(t, Math.min(1, el / t.dur));
      if (el < t.dur) break;
      rest = el - t.dur;
      el = 0;
      q.shift();
    }
    stepDrawForks(g, dt);
    g.ef += (g.hf - g.ef) * (1 - Math.exp(-dt / 0.22));
    // a released stack is drawn lowering with the forks until they reach it; without this it keeps following them up
    for (const s of g.stacks) if (s.dropFrom != null && (g.hf <= s.dropFrom + FORK_CLEARANCE + 1e-3 || g.H > s.dropFrom)) delete s.dropFrom;
    if (Math.abs(g.fl.speed) > 0.5 && g.clock >= skidAt) {
      g.truck.slip = 0.1;
      stepSkidMarks(g);
      g.truck.slip = 0;
      skidAt = g.clock + 2 + random() * 3;
    }
    const done = g.zones.filter((z) => zoneDone(g, z));
    const stackAt = (z) => g.stacks.find((s) => Math.hypot(s.x - z.x, s.y - z.y) < 0.5);
    stepConeCollisions(g);
    stepBot(g, dt, OIL_DROP_AREA);
    stepInspector(g, dt, done, stackAt, () => false);
    stepConeBot(g, dt, done, stackAt);
    const f = g.fl, center = { x: f.x + Math.cos(f.a) * (FL.back + FL.front) / 2, y: f.y + Math.sin(f.a) * (FL.back + FL.front) / 2 };
    const shapes = [rectPoly(center.x, center.y, (FL.front - FL.back) / 2, FL.halfW, f.a)];
    if (g.carried) shapes.push(rectPoly(f.x + Math.cos(f.a) * FL.carryX, f.y + Math.sin(f.a) * FL.carryX, 0.5, 0.5, f.a));
    stepTapeCollisions(g, shapes);
    stepTapeBot(g, dt, done, stackAt, () => false, shapes);
  }
  return { g, step };
}
