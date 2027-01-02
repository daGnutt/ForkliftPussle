import { BOT_R, SPEED, angDiff, turnTo, turnAfterPath, motionDistance, rectDist, truckCircles, clearOfTrucks, beaconState, botDrawPos, botHome, updateTracks, boostFactor } from './common.js';
import { buildGrid, plan, routeDistance, nearBox, moveBot, SKIP_SECS, skipped, requestRouteTicket } from './nav.js';
import { stepWorker } from './worker.js';
import { playerOf } from './companion.js';
import { BOX_H, BOX_HALF_X, halfY, PAL } from '../geom.js';
import { addBotShape, addLightbar, addTrackTreads } from './mesh.js';
import { beaconPulse, stepGreetPause } from './state.js';
import { shiftBump } from '../shiftreport.js';
import { quatAxisAngle, quatMul, quatSlerp, quatYaw } from '../falling.js';

export const FIX_HOVER = 0.4, FIX_H_FOLDED = 0.5, FIX_H_OPEN = 2.2;
export const FIX_BEAM_SECS = 0.9, FIX_UNFOLD_SECS = 0.7, FIX_GIVE_UP = 90, FIX_REACH = 2.1;
export const FIX_LEAVE_DIST = BOX_HALF_X + 0.42 + 0.05;
export const smooth = (p) => p * p * (3 - 2 * p);
export const lerp = (a, b, t) => a + (b - a) * t;
export const toppled = (p) => !!p?.tip || !!p?.loose;
export const TIP_ANGLE = [0, Math.PI / 2, Math.PI];

// The pose the tractor beam starts from. Physics-rested stacks carry their
// exact quaternion; legacy tip-only stacks get the equivalent side/inverted
// quaternion so pickup still begins from the state the player sees.
export function fixPickupPose(s) {
  if (s.pose?.q) return { q: [...s.pose.q], z: s.pose.z || 0 };
  const tip = s.pen?.[0]?.tip || 0, yaw = s.rots?.[0] ?? s.a ?? 0;
  return { q: quatMul(quatYaw(yaw), quatAxisAngle({ x: 1, y: 0, z: 0 }, TIP_ANGLE[tip] || 0)), z: 0 };
}

function fixLegSpacing(bot, f) {
  const normal = lerp(0.12, 0.7, f), leave = bot?.fixLeave;
  if (!leave || f < 1) return normal;
  const angle = bot.a - leave.a, c = Math.cos(bot.a), sn = Math.sin(bot.a);
  const side = Math.abs(-(bot.x - leave.x) * sn + (bot.y - leave.y) * c);
  return Math.max(normal, side + BOX_HALF_X * Math.abs(Math.sin(angle))
    + leave.halfWidth * Math.abs(Math.cos(angle)) + 0.1);
}

export function makeFixBot(g) {
  if (!g.hatch) return null;
  const home = botHome(g.hatch);
  return {
    x: home.x, y: home.y, a: g.hatch.a, show: 0, mode: 'hidden', state: 'loiter',
    task: null, path: [], repath: 0, unfold: 0, fix: null, carry: null, carryZ: 0, beam: null,
  };
}

// Geometry of the arch for an unfold amount `f` (0 = folded, 1 = open):
// returns leg spacing (`vl`), total height (`h`), tractor beam height (`beamZ`),
// and cuboid parts [u, v, halfLen, halfWidth, z0, z1, color, emissive, tag].
export function fixBotShape(f, beacon = null, lit = true, bot = null) {
  const h = lerp(FIX_H_FOLDED, FIX_H_OPEN, f), vl = fixLegSpacing(bot, f), parts = [];

  // Left and right telescoping gantry legs (tracks, lower white housing, upper green struts)
  for (const side of [-1, 1]) {
    parts.push([0, side * (vl + 0.03), 0.42, 0.1, 0, 0.22, '#2d3234']);                 // Crawler track base
    addTrackTreads(parts, bot, side, vl + 0.03, 0.42, 0.1, 0.22);
    parts.push([0, side * vl, 0.1, 0.09, 0.22, lerp(0.42, 1.0, f), '#e4e7e3']);        // Lower leg casing
    parts.push([0, side * vl, 0.08, 0.07, lerp(0.42, 1.0, f), h - 0.25, '#4f9a62']);   // Telescoping upper leg
  }

  // Overhead crossbeam / head bridge spanning between the two legs, plus underside emitter & front dark visor bezel
  parts.push([0, 0, 0.2, vl + 0.1, h - 0.27, h - 0.05, '#e4e7e3']);                    // Main white head housing
  parts.push([0, 0, 0.13, 0.13, h - 0.3, h - 0.27, '#a5ffc4', true]);                  // Underside tractor beam emitter
  parts.push([0.204, 0, 0.004, lerp(0.13, 0.29, f), h - 0.25, h - 0.07, '#171c1e']);   // Front visor screen

  // Glowing cyan accents: two front "eyes" on the visor and two rear top vents/indicators
  for (const side of [-1, 1]) {
    parts.push([0.214, side * lerp(0.065, 0.2, f), 0.006, lerp(0.04, 0.06, f), h - 0.23, h - 0.09, '#78e5f4', true]); // Front visor eyes
    parts.push([-0.13, side * lerp(0.14, 0.55, f), 0.045, 0.035, h - 0.05, h - 0.04, '#78e5f4', true]);             // Rear top status strips
  }

  const lenses = addLightbar(parts, {
    u: 0, hl: lerp(0.055, 0.075, f), hw: vl + 0.1, midHw: lerp(0.14, 0.42, f) * 0.2,
    z0: h - 0.05, z1: h + lerp(0.02, 0.04, f), body: '#e4e7e3',
  }, beacon, lit);

  return { h, vl, parts, lenses, beamZ: h - 0.3 };
}

export function fixBotBeam(bot, shape, g) {
  if (!bot?.beam) return;
  const { x, y } = botDrawPos(bot, g.hatch), target = bot.beam;
  return {
    x0: x,
    y0: y,
    z0: shape.beamZ,
    r: 0.12,
    x1: target.x,
    y1: target.y,
    z1: target.z + 0.05,
    r1: 0.55,
    segs: 10,
    color: [0.35, 1, 0.55, 0.16],
  };
}

export function addFixBotMeshes(om, tm, g, { addPallet, addStack }) {
  const b = g.fixBot;
  if (!b || b.show <= 0) return;
  const shape = fixBotShape(b.unfold ?? 0, beaconState(b, undefined, g.clock), beaconPulse(g), b);
  addBotShape(om, b, g.hatch, shape, tm);
  if (b.carry) {
    const k = b.carry, pens = k.pen.map((p) => ({ ...p, loose: p.loose && { ...p.loose, bare: true } }));
    const l = k.pen[0].loose;
    if (l) addPallet(om, l.x, l.y, l.a, 0, k.pen[0], true);
    // Exact fallen pose is the pickup state: the beam rights that quaternion
    // itself, rather than snapping to a generic side/upside-down tip drawing.
    addStack(om, tm, k.x, k.y, k.rots || [], k.layers, (b.carryZ || 0) / (BOX_H + PAL), k.offs, 0, 0, pens,
      null, k.pose || null);
  }
  const beam = fixBotBeam(b, shape, g);
  if (!beam) return;
  for (let i = 0; i < beam.segs; i++) {
    const a0 = i / beam.segs * Math.PI * 2, a1 = (i + 1) / beam.segs * Math.PI * 2;
    tm.quad([beam.x0 + Math.cos(a0) * beam.r, beam.y0 + Math.sin(a0) * beam.r, beam.z0],
      [beam.x0 + Math.cos(a1) * beam.r, beam.y0 + Math.sin(a1) * beam.r, beam.z0],
      [beam.x1 + Math.cos(a1) * beam.r1, beam.y1 + Math.sin(a1) * beam.r1, beam.z1],
      [beam.x1 + Math.cos(a0) * beam.r1, beam.y1 + Math.sin(a0) * beam.r1, beam.z1], [0, 0, 1], beam.color);
  }
}

export function fixTargets(g, bot) {
  const out = [];
  for (const s of g.stacks) {
    const p = s.pen?.[0];
    if (!toppled(p) || s.roll || s.fall || s.body) continue;
    const kind = p.loose && !p.loose.set ? 'pallet' : 'box';
    const at = kind === 'pallet' ? p.loose : s, key = `${kind}:${s.x.toFixed(2)},${s.y.toFixed(2)}`;
    if (!skipped(g, bot, key) && clearOfTrucks(at, truckCircles(g))) out.push({ kind, key, sx: s.x, sy: s.y, x: at.x, y: at.y });
  }
  return out;
}
export const fixStack = (g, job) => g.stacks.find((s) => s.x === job.sx && s.y === job.sy);

export function pickFixJob(g, bot) {
  const ts = fixTargets(g, bot);
  if (!ts.length) return null;
  const grid = buildGrid(g, 0.45, false, bot), best = [];
  for (const kind of ['pallet', 'box']) {
    ts.filter((t) => t.kind === kind).forEach((t) => {
      const path = plan(grid, bot, 80, (x, y, c) => Math.hypot(x - t.x, y - t.y) * 10 + c * 0.02,
        { x: t.x, y: t.y, radius: FIX_REACH, maxNodes: 3000 });
      const end = path.length ? path[path.length - 1] : { x: bot.x, y: bot.y }, d = Math.hypot(end.x - t.x, end.y - t.y);
      const found = routeDistance(grid, bot, t);
      best.push({ ...t, tier: (kind === 'pallet' ? 0 : 1) + (d <= FIX_REACH ? 0 : 2), ax: end.x, ay: end.y,
        d: Number.isFinite(found) ? found : Math.hypot(t.x - bot.x, t.y - bot.y) });
    });
  }
  best.sort((a, b) => a.tier - b.tier || a.d - b.d);
  const t = best[0];
  return { kind: t.kind, key: t.key, sx: t.sx, sy: t.sy, x: t.x, y: t.y, ax: t.ax, ay: t.ay, tier: t.tier, phase: 'go', t: 0, age: 0, stuck: 0,
    sourceTruck: playerOf(fixStack(g, t)?.pen)?.id ?? null };
}

export function spotFree(g, x, y, self) {
  if (x < 1 || y < 1 || x > g.w - 1 || y > g.h - 1) return false;
  if (g.walls.some((w) => rectDist(x, y, w) < 0.8)) return false;
  if (g.hatch && Math.hypot(g.hatch.x - x, g.hatch.y - y) < 2.5) return false; // never block the bot's own way home
  for (const s of g.stacks) {
    if (Math.hypot(s.x - x, s.y - y) < 1.5) return false;
    const l = s !== self && s.pen?.[0]?.loose;
    if (l && Math.hypot(l.x - x, l.y - y) < 1.3) return false;
  }
  return !truckCircles(g).some((c) => Math.hypot(c.x - x, c.y - y) < c.r + 1);
}
export function freeSpot(g, bot, self) {
  const a = Math.round(bot.a / (Math.PI / 2)) * Math.PI / 2;
  if (spotFree(g, bot.x, bot.y, self)) return { x: bot.x, y: bot.y, a };
  for (let r = 0.6; r <= 4; r += 0.4) {
    for (let k = 0; k < 16; k++) {
      const t = bot.a + k * Math.PI / 8, x = bot.x + Math.cos(t) * r, y = bot.y + Math.sin(t) * r;
      if (spotFree(g, x, y, self)) return { x, y, a };
    }
  }
  return { x: bot.x, y: bot.y, a };
}

export const setLoose = (s, patch) => { for (const p of s.pen) p.loose = { ...p.loose, ...patch }; };
export function placeBox(g, s, spot) {
  delete s.body; delete s.pose; delete s.fall;
  for (const p of s.pen) { delete p.tip; delete p.loose; delete p.tipShow; }
  s.x = spot.x; s.y = spot.y; s.a = spot.a;
  s.rots = s.rots.map(() => spot.a);
  s.offs = s.offs.map(() => ({ x: 0, y: 0 }));
  g.stacks.push(s);
}

// Puts whatever is in the beam down where it is, ending the job.
export function fixAbort(g, bot, job) {
  const spot = { x: bot.x, y: bot.y, a: Math.round(bot.a / (Math.PI / 2)) * Math.PI / 2 };
  if (bot.carry) {
    placeBox(g, bot.carry, spot);
    bot.carry = null;
  } else if (job?.kind === 'pallet' && job.phase !== 'go' && job.phase !== 'face') {
    const s = fixStack(g, job);
    if (s) { setLoose(s, { x: spot.x, y: spot.y, a: spot.a, set: true }); for (const p of s.pen) delete p.loose.lift; }
  }
  bot.carryZ = 0; bot.beam = null; bot.fix = null; bot.task = null;
}

export function fixValid(g, bot, job) {
  if (bot.carry) return true;
  const s = fixStack(g, job), p = s?.pen?.[0];
  if (!toppled(p)) return false;
  return job.kind === 'pallet' ? !!p.loose && !p.loose.set : !p.loose || !!p.loose.set;
}

function leaveClear(g, bot, leave, heading, dir, distance) {
  const c = Math.cos(heading) * dir, sn = Math.sin(heading) * dir, steps = Math.ceil(distance / 0.1);
  const trucks = truckCircles(g);
  for (let i = 1; i <= steps; i++) {
    const x = bot.x + c * distance * i / steps, y = bot.y + sn * distance * i / steps;
    if (x < BOT_R || y < BOT_R || x > g.w - BOT_R || y > g.h - BOT_R
      || g.walls.some((w) => rectDist(x, y, w) < BOT_R)
      || trucks.some((t) => Math.hypot(x - t.x, y - t.y) < t.r + BOT_R)
      || g.stacks.some((s) => !(leave.kind === 'box' && s.x === leave.x && s.y === leave.y) && nearBox(s, x, y, BOT_R))) return false;
  }
  return true;
}

function stepFixLeave(g, bot, dt) {
  const leave = bot.fixLeave;
  stepWorker(g, bot, dt, true, null, null, SPEED, true);
  const dx = bot.x - leave.x, dy = bot.y - leave.y, c = Math.cos(bot.a), sn = Math.sin(bot.a);
  const along = dx * c + dy * sn, side = -dx * sn + dy * c, angle = bot.a - leave.a;
  const length = BOX_HALF_X * Math.abs(Math.cos(angle)) + leave.halfWidth * Math.abs(Math.sin(angle));
  const width = BOX_HALF_X * Math.abs(Math.sin(angle)) + leave.halfWidth * Math.abs(Math.cos(angle));
  if (Math.abs(along) >= length + 0.42 + 0.05 - 1e-9 || Math.abs(side) >= width + 0.8 + 0.05) { bot.fixLeave = null; return; }
  if (bot.state !== 'working' || bot.show !== 1) return;
  bot.unfold = 1;
  const remaining = (heading, dir) => {
    const angle = heading - leave.a, along = dx * Math.cos(heading) + dy * Math.sin(heading);
    const extent = BOX_HALF_X * Math.abs(Math.cos(angle)) + leave.halfWidth * Math.abs(Math.sin(angle));
    return Math.max(0, extent + 0.42 + 0.05 - dir * along);
  };
  let heading = leave.heading ?? leave.a;
  if (leave.dir && !leaveClear(g, bot, leave, heading, leave.dir, remaining(heading, leave.dir))) {
    delete leave.dir; delete leave.heading;
  }
  leave.t = (leave.t || 0) + dt;
  if (leave.t > 5) { bot.fixLeave = null; return; } // boxed in: give up rather than stand here forever
  if (!leave.dir) {
    for (const candidate of [leave.a, leave.a + Math.PI / 2, leave.a + Math.PI / 4, leave.a - Math.PI / 4]) {
      for (const dir of [1, -1]) {
        if (leaveClear(g, bot, leave, candidate, dir, remaining(candidate, dir))) {
          leave.heading = candidate; leave.dir = dir; break;
        }
      }
      if (leave.dir) break;
    }
    if (!leave.dir) return;
    heading = leave.heading;
  }
  if (Math.abs(angDiff(bot.a, heading)) > 1e-9) { turnTo(bot, heading, dt); return; }
  const left = remaining(heading, leave.dir);
  const distance = Math.min(motionDistance(bot, SPEED, dt, left), left);
  if (distance > 0) moveBot(g, bot, bot.x + Math.cos(heading) * leave.dir * distance, bot.y + Math.sin(heading) * leave.dir * distance);
  if (distance >= remaining(heading, leave.dir) - 1e-9) bot.fixLeave = null;
}

export function stepFixBot(g, dt) {
  const bot = g.fixBot;
  if (!bot) return;
  const start = { x: bot.x, y: bot.y, a: bot.a };
  fixBotStep(g, dt);
  updateTracks(bot, start, fixLegSpacing(bot, bot.unfold || 0) + 0.03);
}

function fixBotStep(g, dt) {
  const bot = g.fixBot;
  if (!bot) return;
  if (stepGreetPause(g, bot, dt)) return;
  bot.beam = null;
  if (bot.fixLeave) { stepFixLeave(g, bot, dt); return; }
  let job = bot.fix;
  if (bot.state === 'flee') {
    if (job) fixAbort(g, bot, job);
    stepWorker(g, bot, dt, false, null, null);
    return;
  }
  if (!job && bot.show === 1 && bot.state !== 'loiter' && fixTargets(g, bot).length
    && requestRouteTicket(g, bot)) job = bot.fix = pickFixJob(g, bot);
  if (job?.phase === 'go' && job.x == null) {
    const stack = fixStack(g, job), at = job.kind === 'pallet' ? stack?.pen?.[0]?.loose : stack;
    if (at) { job.x = at.x; job.y = at.y; }
  }
  if (!job) bot.planKey = null;
  if (job && (job.age += dt) > FIX_GIVE_UP) { (bot.skip ||= {})[job.key] = g.clock + SKIP_SECS * 6; fixAbort(g, bot, job); job = null; }
  const hasWork = !!job || fixTargets(g, bot).length > 0 || !!bot.carry;
  bot.debugTask = job ? `${job.phase} ${job.kind}${job.tier > 1 ? ' (cheat)' : ''}` : null;
  let s = job && !bot.carry && job.phase !== 'go' ? fixStack(g, job) : null;
  let goal = null;
  if (job) goal = job.phase === 'go' ? { x: job.ax, y: job.ay } : job.phase === 'carry' ? job.spot : { x: bot.x, y: bot.y };
  if (job && !bot.task) bot.task = { type: `fix:${job.phase}`, key: job.key, id: job.key, goal: { x: goal.x, y: goal.y } };
  const task = bot.task;
  if (task) goal = task.goal;
  stepWorker(g, bot, dt, hasWork, job?.phase === 'face' ? null : goal, job ? `${job.phase}:${job.key}` : null, SPEED, !!job && job.phase !== 'go');
  if (bot.replacement || bot.routeLoiter) return;
  if (job && bot.task !== task) { fixAbort(g, bot, job); return; }
  // It drives collapsed, and only unfolds to pick something up and to move with it.
  const working = !!job && job.phase !== 'go' && job.phase !== 'face' && bot.show === 1 && bot.state !== 'loiter';
  bot.unfold = Math.max(0, Math.min(1, bot.unfold + (working ? 1 : -1) * dt / FIX_UNFOLD_SECS));
  if (!job) return;
  const move = (x, y, a, z, pose = null) => {
    if (bot.carry) {
      Object.assign(bot.carry, { x, y, a }); bot.carry.rots = bot.carry.rots.map(() => a); bot.carryZ = z;
      bot.carry.pose = pose || { q: quatYaw(a), z };
    } else if (s) setLoose(s, { x, y, a, lift: z });
    bot.beam = { x, y, z };
  };
  if (job.phase === 'carry') { job.stuck = bot.path.length ? 0 : job.stuck + dt; }
  else if (job.phase === 'go') job.stuck = bot.path.length ? 0 : job.stuck + dt;
  const arrived = bot.state !== 'flee' && (job.phase === 'go' || bot.unfold >= 1) && !bot.path.length && goal && Math.hypot(bot.x - goal.x, bot.y - goal.y) < 0.6;
  if ((job.phase === 'go' && arrived) || job.phase === 'face') {
    s = fixStack(g, job);
    const at = job.kind === 'pallet' ? s?.pen?.[0]?.loose : s;
    if (!fixValid(g, bot, job) || !at || Math.hypot(at.x - job.x, at.y - job.y) >= 0.22) { fixAbort(g, bot, job); return; }
  }
  const obj = bot.carry || s;
  if (job.phase === 'go' && arrived && obj) {
    job.phase = 'face'; bot.task = null;
  } else if (job.phase === 'face' && bot.state === 'working' && bot.show === 1 && !bot.path.length && obj) {
    const at = job.kind === 'pallet' ? s.pen[0].loose : s;
    const dx = at.x - bot.x, dy = at.y - bot.y;
    const remaining = Math.hypot(dx, dy) < 1e-6 ? 0 : turnTo(bot, Math.atan2(dy, dx), dt);
    if (Math.abs(remaining) > 1e-9) return;
    job.phase = 'up'; job.t = 0; bot.task = null;
    // Wide (double) boxes ride across the gantry, between the legs.
    job.carryOff = (bot.carry || s)?.pen?.[0]?.wide ? Math.PI / 2 : 0;
    if (job.kind === 'box') {
      g.stacks.splice(g.stacks.indexOf(s), 1);
      delete s.roll; delete s.fall;
      bot.carry = s; job.ox = s.x; job.oy = s.y; job.oa = s.a || 0;
      job.fromPose = fixPickupPose(s); s.pose = { ...job.fromPose, q: [...job.fromPose.q] };
    } else { const l = s.pen[0].loose; job.ox = l.x; job.oy = l.y; job.oa = l.a; }
  } else if (job.phase === 'up') {
    if (bot.state !== 'flee' && bot.unfold >= 1) job.t += dt * boostFactor(g, bot); // beam lift/lower rate
    const p = Math.min(1, job.t / FIX_BEAM_SECS), e = smooth(p), c = bot.carry || s;
    if (c) {
      // A wide box turns across the gantry before it is pulled in between the
      // legs: rotating while translating sweeps its corners through the legs.
      const turn = job.carryOff ? smooth(Math.min(1, p * 1.7)) : e;
      const pull = job.carryOff ? smooth(Math.max(0, (p - 0.45) / 0.55)) : e;
      const targetA = bot.a + (job.carryOff || 0);
      const from = job.fromPose || (bot.carry ? fixPickupPose(bot.carry) : null);
      const pose = from ? { q: quatSlerp(from.q, quatYaw(targetA), e), z: lerp(from.z || 0, FIX_HOVER, e) } : null;
      move(lerp(job.ox, bot.x, pull), lerp(job.oy, bot.y, pull),
        job.oa + angDiff(job.oa, targetA) * turn, FIX_HOVER * e, pose);
      if (bot.carry) for (const q of bot.carry.pen) delete q.tipShow;
    }
    if (p >= 1) {
      job.phase = 'carry'; job.t = 0;
      const l = bot.carry ? bot.carry.pen[0].loose : null;
      job.spot = job.kind === 'pallet' ? freeSpot(g, bot, s) : l ? { x: l.x, y: l.y, a: l.a } : { x: job.sx, y: job.sy, a: job.oa };
      bot.task = null;
    }
  } else if (job.phase === 'carry') {
    move(bot.x, bot.y, bot.a + (job.carryOff || 0), FIX_HOVER);
    if (arrived && (job.kind !== 'pallet' || spotFree(g, bot.x, bot.y, s))) {
      const l = job.kind === 'box' && bot.carry?.pen[0].loose;
      // A wide box carried across the gantry also aligns first: the bot turns
      // so the box reaches its final angle while still raised, instead of
      // rotating back through the legs during the lowering itself.
      job.phase = job.kind === 'pallet' || l || job.carryOff ? 'align' : 'down'; job.t = 0; job.dx = bot.x; job.dy = bot.y; job.da = bot.a + (job.carryOff || 0); bot.task = null;
      if (job.kind === 'box') { job.pallet = l && { x: l.x, y: l.y, a: l.a }; job.spot = { x: bot.x, y: bot.y, a: l ? l.a : bot.a }; }
    }
  } else if (job.phase === 'align') {
    const remaining = turnAfterPath(bot, job.spot.a - (job.carryOff || 0), dt);
    move(bot.x, bot.y, bot.a + (job.carryOff || 0), FIX_HOVER);
    if (remaining === 0) {
      job.phase = 'down'; job.dx = bot.x; job.dy = bot.y; job.da = bot.a + (job.carryOff || 0);
      job.spot.x = bot.x; job.spot.y = bot.y; bot.task = null;
    }
  } else if (job.phase === 'down') {
    if (bot.state !== 'flee' && bot.unfold >= 1) job.t += dt * boostFactor(g, bot); // beam lift/lower rate
    const p = Math.min(1, job.t / FIX_BEAM_SECS), e = smooth(p), sp = job.spot;
    move(lerp(job.dx, sp.x, e), lerp(job.dy, sp.y, e), job.da + angDiff(job.da, sp.a) * e, FIX_HOVER * (1 - e));
    // A box's lost pallet slides in beneath the bot without turning.
    if (job.pallet && bot.carry) {
      const q = job.pallet, pose = { x: lerp(q.x, sp.x, e), y: lerp(q.y, sp.y, e), a: q.a };
      for (const p of bot.carry.pen) p.loose = { ...p.loose, ...pose };
    }
    if (p >= 1) {
      const halfWidth = halfY((bot.carry || s)?.pen?.[0]);
      shiftBump(g, 'fixRights');
      if ((bot.carry || s)?.pen?.[0]?.barrelPart) shiftBump(g, 'fixBarrelRights');
      if (bot.carry) { placeBox(g, bot.carry, sp); bot.carry = null; }
      else if (s) { setLoose(s, { x: sp.x, y: sp.y, a: sp.a, set: true }); for (const q of s.pen) delete q.loose.lift; }
      bot.fixLeave = { x: sp.x, y: sp.y, a: bot.a, kind: job.kind, halfWidth };
      bot.lastJobTruck = job.sourceTruck ?? null; bot.lastJobType = 'right';
      bot.carryZ = 0; bot.fix = null; bot.task = null; bot.beam = null;
    }
  }
}