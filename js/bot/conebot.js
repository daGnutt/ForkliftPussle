import { repairable } from '../repair.js';
import { BOX_HALF_X, halfY, zoneExt } from '../geom.js';
import { BOT_R, CELL, hash, turnTo, botHome, place, rectDist, circlesOf, truckCircles, clearOfTrucks, JOB_TRUCK_CLEARANCE, STACK_R, zoneMarkKey, areaMarkKey, zonesInArea, bots, botKey, beaconState, boostFactor } from './common.js';
import { nearBox, buildGrid, plan, routeMaxCost, reachableCells, waitPlan, SKIP_SECS, REPLAN, preferLive, clearWorkingSpot, requestRouteTicket } from './nav.js';
import { sightHits } from './loiter.js';
import { playerOf } from './companion.js';
import { tapeCorners } from './tapebot.js';
import { stepWorker } from './worker.js';
import { startSpawn, startDespawn, stepSeq, registerCommit } from './spawn.js';
import { addBotShape, addLightbar } from './mesh.js';
import { beaconColor, beaconPulse, proximityBeaconOn, stepGreetPause } from './state.js';
import { shiftBump } from '../shiftreport.js';

// ============================================================================
// 1. CONSTANTS & FACTORY
// ============================================================================

export const CONE_RETRY_SECS = 10, CONE_FORKLIFT_RETRY_SECS = 5, CONE_PLAN_SECS = 3, CONE_R = 0.13;
export const CONE_TRUCK_CLEARANCE = JOB_TRUCK_CLEARANCE;
const TARGET_RADIUS = 0.25, PHOTO_POSE_NEAR = 4, PHOTO_POSE_RECHECK = 0.5;
const CONE_ATTEMPT_INTERVAL = 0.1, CONE_HOLD_RETRY = 5;
export const LASER_OPEN = 0.4, LASER_BURN = 0.5, LASER_CLOSE = 0.35, LASER_MIN = 0.5, LASER_MAX = 5;
const deferred = new WeakMap();
const navigation = new WeakMap();

function coneCache(bot) {
  let cache = deferred.get(bot);
  if (!cache) {
    cache = { holds: new Map(), forkliftCooldowns: new Map(), idleUntil: 0, idleLimit: 0 };
    deferred.set(bot, cache);
  }
  return cache;
}

function nearbyPhotoArea(g, bot) {
  const task = g.inspector?.task;
  if (bot.show !== 1 || !['zone-photo', 'truck-photo'].includes(task?.type)) return null;
  const area = task.area || (g.areas || []).find((candidate) => areaMarkKey(candidate) === task.key);
  if (!area) return null;
  const dx = Math.max(area.x - bot.x, 0, bot.x - area.x - area.w);
  const dy = Math.max(area.y - bot.y, 0, bot.y - area.y - area.h);
  return Math.hypot(dx, dy) <= (task.type === 'truck-photo' ? 12 : PHOTO_POSE_NEAR) ? task.key : null;
}

function cleanerAtSpill(g, spill) {
  return [g.bot, ...(g.extraCleaners || [])].some((cleaner) => cleaner?.cleaning
    && cleaner.task?.type === 'spill' && cleaner.task.id === spill.id);
}

export function makeConeBot(g) {
  if (!g.hatch) return null;
  const home = botHome(g.hatch);
  return { x: home.x, y: home.y, a: g.hatch.a, show: 0, mode: 'hidden', state: 'loiter', task: null, path: [], repath: 0 };
}

// ============================================================================
// 2. SHAPE & MESH
// ============================================================================

export const coneDoorsOpen = (bot) => !!bot?.laser && bot.laser.phase !== 'turn' || bot?.state === 'working' && bot.seq?.commit === 'cone'
  && (bot.seq.kind === 'spawn' && ['wait', 'free', 'leave'].includes(bot.seq.phase)
    || bot.seq.kind === 'despawn' && ['reverse', 'rest'].includes(bot.seq.phase));

// 0..1 extension of the articulated laser gun that unfolds from the open rear doors.
const laserExtension = (laser) => !laser ? 0 : laser.phase === 'open' ? Math.min(1, laser.t / LASER_OPEN)
  : laser.phase === 'close' ? Math.max(0, 1 - laser.t / LASER_CLOSE) : laser.phase === 'burn' ? 1 : 0;

function laserLinks(laser) {
  const ext = laserExtension(laser);
  if (ext <= 0) return [];
  const S = [-0.30, 0, 0.45], E = [S[0] - 0.16 * ext, 0.10 * ext, 0.52 * ext + 0.45 * (1 - ext)], M = [E[0] - 0.16 * ext, 0, 0.45];
  const links = [[S, E, 0.022, '#6c7478'], [E, M, 0.02, '#c6cbca'], [M, [M[0] - 0.05, 0, 0.45], 0.032, '#a62c2b']];
  if (laser.phase === 'burn') links.push([M, [M[0] - laser.dist, 0, 0.15], 0.012 + 0.006 * Math.sin(laser.t * 90), '#ff3b2a', true]);
  return links;
}

// Cuboids use local centre, half sizes, height range, colour and optional emissive flag.
export function coneBotShape(bot, beacon = null, lit = true) {
  if (!bot || bot.show <= 0) return null;
  const cuboids = [
    // Chassis and lower red trim
    [0, 0, 0.34, 0.21, 0.10, 0.20, '#aeb4b6'],
    [0, 0, 0.32, 0.215, 0.10, 0.13, '#a62c2b'],

    // Rear cargo bay: a dark interior between the white side walls and roof
    [-0.17, 0, 0.165, 0.18, 0.01, 0.66, '#111317'],
    [-0.17, -0.19, 0.17, 0.01, 0.20, 0.69, '#e3e5e2'],
    [-0.17, 0.19, 0.17, 0.01, 0.20, 0.69, '#e3e5e2'],
    [-0.17, -0.2025, 0.17, 0.0025, 0.22, 0.26, '#ad3431'],
    [-0.17, 0.2025, 0.17, 0.0025, 0.22, 0.26, '#ad3431'],
    [-0.17, -0.206, 0.15, 0.001, 0.49, 0.53, '#b33832'],
    [-0.17, 0.206, 0.15, 0.001, 0.49, 0.53, '#b33832'],
    [-0.17, 0, 0.17, 0.20, 0.66, 0.70, '#c6cbca'],

    // Front red cab, roof and dark side panel
    [0.17, 0, 0.17, 0.19, 0.19, 0.58, '#b53630'],
    [0.17, 0, 0.16, 0.20, 0.53, 0.60, '#e4e6e2'],
    [0.17, 0, 0.11, 0.203, 0.33, 0.49, '#20292d'],

    // Front visor and two warm eyes with dark pupils and highlights
    [0.335, 0, 0.008, 0.155, 0.28, 0.52, '#172125'],
    [0.345, -0.075, 0.004, 0.038, 0.35, 0.44, '#ffb768', true],
    [0.345, 0.075, 0.004, 0.038, 0.35, 0.44, '#ffb768', true],
    [0.350, -0.075, 0.003, 0.021, 0.37, 0.425, '#252322'],
    [0.350, 0.075, 0.003, 0.021, 0.37, 0.425, '#252322'],
    [0.354, -0.08, 0.002, 0.007, 0.402, 0.417, '#fff3d4', true],
    [0.354, 0.07, 0.002, 0.007, 0.402, 0.417, '#fff3d4', true],

  ];
  const lenses = addLightbar(cuboids, { u: 0.17, hl: 0.06, hw: 0.2, midHw: 0.029, z0: 0.60, z1: 0.67, body: '#b53630' }, beacon, lit);

  // Rear doors swing out while placing or collecting a cone.
  const open = coneDoorsOpen(bot);
  for (const side of [-1, 1]) {
    cuboids.push([open ? -0.44 : -0.34, side * (open ? 0.20 : 0.10), 0.01, 0.10, 0.10, 0.66, '#e3e5e2',
      false, { angleOffset: open ? -side * Math.PI / 2 : 0 }]);
  }

  // Two rear wheels and a central front wheel, each with a red hub
  const wheels = [];
  for (const [u, v] of [[-0.20, -0.22], [-0.20, 0.22], [0.22, 0]]) {
    wheels.push([u, v, 0.1, 0.1, 0.045, '#24292c']);
    wheels.push([u, v, 0.1, 0.045, 0.047, '#a63b34']);
  }
  return { cuboids, wheels, lenses, links: laserLinks(bot.laser) };
}

export function addConeBotMeshes(om, tm, g, beaconKeys) {
  for (const [i, c] of (g.cones || []).entries()) {
    if (c.squished) om.cuboid(c.x, c.y, c.a || 0, 0.15, 0.1, 0.01, 0.04, '#874a27');
    else if (c.tipped) om.cuboid(c.x, c.y, c.a || 0, 0.16, 0.06, 0.02, 0.12, '#f07822');
    else om.cylinder(c.x, c.y, 0.01, 0.27, 0.12, '#f07822', 8);
    om.cylinder(c.x, c.y, c.tipped || c.squished ? 0.11 : 0.25, c.tipped || c.squished ? 0.13 : 0.27, 0.06, '#fff0d0', 8);
    if (!c.tipped && !c.squished) {
      const on = proximityBeaconOn(g, c, JSON.stringify(['cone', c.id ?? i]), beaconKeys);
      om.cylinder(c.x, c.y, 0.27, 0.33, 0.035, beaconColor('#ef941f', on), 8, 0, { emissive: on });
    }
  }
  addBotShape(om, g.coneBot, g.hatch, coneBotShape(g.coneBot, beaconState(g.coneBot, undefined, g.clock), beaconPulse(g)), tm);
}

// ============================================================================
// 3. JOB LOGIC
// ============================================================================

// impact leaves one tipped or crushed for the cone bot to restore.
export function stepConeCollisions(g) {
  for (const cone of g.cones || []) {
    if (cone.squished) continue;
    for (const t of g.trucks) {
      if (t.gone) continue;
      for (const c of circlesOf(t)) {
        const dx = cone.x - c.x, dy = cone.y - c.y, d = Math.hypot(dx, dy), min = c.r + 0.13;
        if (d >= min) continue;
        const a = d > 1e-6 ? Math.atan2(dy, dx) : hash((cone.id || '').length + t.id * 17) * Math.PI * 2;
        cone.x = c.x + Math.cos(a) * min; cone.y = c.y + Math.sin(a) * min;
        if (Math.abs(t.fl.speed) > 2.6) cone.squished = true;
        else if (Math.abs(t.fl.speed) > 0.25) cone.tipped = true;
        if (Math.abs(t.fl.speed) > 0.25) cone.damageBy = t.id;
      }
    }
    for (const bot of bots(g)) {
      if (!bot.show) continue;
      if (bot === g.coneBot) {
        if (bot.task?.type === 'retrieve' && bot.task.id === cone.id) continue;
        if (bot.seq?.kind === 'despawn' && bot.seq.commit === 'cone' && bot.seq.data.id === cone.id) continue;
        if (cone.placedX != null && Math.hypot(cone.x - cone.placedX, cone.y - cone.placedY) < 0.22) continue;
      }
      const dx = cone.x - bot.x, dy = cone.y - bot.y, d = Math.hypot(dx, dy), min = BOT_R * 0.8 + 0.13;
      if (d >= min) continue;
      if (bot === g.sorterBot) { cone.squished = true; break; }
      const a = d > 1e-6 ? Math.atan2(dy, dx) : hash((cone.id || '').length + bot.x * 7 + bot.y * 11) * Math.PI * 2;
      cone.x = bot.x + Math.cos(a) * min;
      cone.y = bot.y + Math.sin(a) * min;
      cone.tipped = true;
    }
    for (const s of g.stacks) {
      const dx = cone.x - s.x, dy = cone.y - s.y, d = Math.hypot(dx, dy), min = STACK_R + 0.13;
      if (d >= min) continue;
      const a = d > 1e-6 ? Math.atan2(dy, dx) : 0;
      cone.x = s.x + Math.cos(a) * min; cone.y = s.y + Math.sin(a) * min;
      cone.tipped = true;
    }
    for (const w of g.walls) {
      const d = rectDist(cone.x, cone.y, w);
      if (d >= 0.13) continue;
      if (d > 1e-6) {
        const x = Math.max(w.x, Math.min(cone.x, w.x + w.w)), y = Math.max(w.y, Math.min(cone.y, w.y + w.h));
        cone.x = x + (cone.x - x) / d * 0.13; cone.y = y + (cone.y - y) / d * 0.13;
      } else {
        const sides = [[cone.x - w.x, -1, 0], [w.x + w.w - cone.x, 1, 0], [cone.y - w.y, 0, -1], [w.y + w.h - cone.y, 0, 1]].sort((a, b) => a[0] - b[0]);
        cone.x += sides[0][1] * (sides[0][0] + 0.13); cone.y += sides[0][2] * (sides[0][0] + 0.13);
      }
    }
  }
}
function crashSites(g) {
  const fix = g.fixBot?.fix, carried = g.fixBot?.carry;
  const stacks = [...g.stacks, ...(carried ? [carried] : [])];
  const bot = g.fixBot;
  const fixing = bot && (bot.state !== 'loiter' || bot.fix || bot.carry || bot.fixLeave);
  const damaged = (s) => !!(s.pen?.[0]?.tip || s.pen?.[0]?.loose);
  const hazards = [];
  for (const stack of stacks) {
    const pen = stack.pen?.[0];
    if (!pen || stack.roll || stack.fall || stack.body) continue;
    if (stack.crashHandled && !damaged(stack)) {
      delete stack.crashGroup; delete stack.crashItem; delete stack.crashHandled;
    }
    if (damaged(stack) && !stack.crashItem && g.coneBot) {
      const id = stack.crashGroup || `${g.clock},${g.coneBot.crashSeq = (g.coneBot.crashSeq || 0) + 1}`;
      stack.crashGroup = id; stack.crashItem = `${id},${stack.x.toFixed(2)},${stack.y.toFixed(2)}`;
    }
    if (!damaged(stack) && !stack.crashItem) continue;
    const carrying = stack === carried && fix?.kind === 'box';
    const x = carrying ? fix.sx ?? stack.x : stack.x, y = carrying ? fix.sy ?? stack.y : stack.y;
    const key = stack.crashItem || `${x.toFixed(2)},${y.toFixed(2)}`;
    const r = 1 + Math.hypot(BOX_HALF_X, halfY(pen));
    const circles = [{ x, y, r, owner: key }];
    if (pen.loose) {
      const moving = fix?.kind === 'pallet' && fix.sx === stack.x && fix.sy === stack.y && fix.ox != null;
      const l = carrying && fix.pallet ? fix.pallet : moving ? { x: fix.ox, y: fix.oy, a: fix.oa } : pen.loose;
      circles.push({ x: l.x, y: l.y, r, owner: key });
    }
    hazards.push({ key, legacyKey: `${x.toFixed(2)},${y.toFixed(2)}`, circles, group: stack.crashGroup, sourceTruck: pen.sourceTruck ?? null });
  }
  hazards.sort((a, b) => a.key.localeCompare(b.key));
  const active = new Set(hazards.flatMap((h) => [h.key, h.legacyKey]));
  const sites = (g.coneBot?.crashSites || []).filter((s) => s.members.some((key) => active.has(key)));
  const next = new Map(sites.map((s) => [s, { circles: [], members: [], groups: [] }]));
  const close = (a, b) => a.some((c) => b.some((d) => Math.hypot(c.x - d.x, c.y - d.y) < c.r + d.r - 1e-8));
  for (const h of hazards) {
    let site = sites.find((s) => s.members.includes(h.key) || s.members.includes(h.legacyKey) || h.group && (s.groups || []).includes(h.group))
      || sites.find((s) => close(next.get(s).circles, h.circles));
    if (!site) {
      site = { id: h.key, members: [], groups: [], circles: [] };
      sites.push(site);
      next.set(site, { circles: [], members: [], groups: [] });
    }
    const n = next.get(site);
    n.members.push(h.key);
    const old = (site.circles || []).filter((c) => c.owner === h.key);
    if (fixing && old.length) n.circles.push(...old);
    else for (const circle of h.circles) {
      n.circles.push(old.find((c) => Math.hypot(c.x - circle.x, c.y - circle.y) < 0.1 && c.r >= circle.r) || circle);
    }
    if (h.group && !n.groups.includes(h.group)) n.groups.push(h.group);
  }
  for (let i = 0; i < sites.length; i++) {
    for (let j = i + 1; j < sites.length;) {
      const a = next.get(sites[i]), b = next.get(sites[j]);
      if (!close(a.circles, b.circles) && !a.groups.some((group) => b.groups.includes(group))) { j++; continue; }
      a.circles.push(...b.circles); a.members.push(...b.members); a.groups.push(...b.groups);
      sites.splice(j, 1);
      j = i + 1;
    }
    const n = next.get(sites[i]);
    if (n.members.length) Object.assign(sites[i], n);
  }
  if (g.coneBot) g.coneBot.crashSites = sites;
  return sites.map((site) => ({ site, sourceTruck: hazards.find((h) => site.members.includes(h.key) && h.sourceTruck != null)?.sourceTruck ?? null }));
}

const contourCache = new WeakMap(), TAU = Math.PI * 2;
const wrap = (a) => (a % TAU + TAU) % TAU;

// Trace the exposed arcs of the circle union; negative-area loops are interior holes.
export function crashSiteContours(site) {
  const circles = site.circles || [], signature = JSON.stringify(circles), cached = contourCache.get(site);
  if (cached?.signature === signature) return cached.contours;
  const arcs = [], point = (c, a) => ({ x: c.x + c.r * Math.cos(a), y: c.y + c.r * Math.sin(a) });
  circles.forEach((c, i) => {
    const angles = [0, TAU];
    let covered = false;
    circles.forEach((o, j) => {
      if (i === j) return;
      const dx = o.x - c.x, dy = o.y - c.y, d = Math.hypot(dx, dy);
      if (d + c.r <= o.r + 1e-9) {
        if (d + c.r < o.r - 1e-9 || j < i) covered = true;
      } else if (d < c.r + o.r && d > Math.abs(c.r - o.r)) {
        const center = Math.atan2(dy, dx), span = Math.acos(Math.max(-1, Math.min(1, (d * d + c.r * c.r - o.r * o.r) / (2 * d * c.r))));
        angles.push(wrap(center - span), wrap(center + span));
      }
    });
    if (covered) return;
    angles.sort((a, b) => a - b);
    for (let k = 0; k + 1 < angles.length; k++) {
      const start = angles[k], end = angles[k + 1];
      if (end - start < 1e-9) continue;
      const mid = point(c, (start + end) / 2);
      if (circles.some((o, j) => j !== i && Math.hypot(mid.x - o.x, mid.y - o.y) < o.r - 1e-8)) continue;
      arcs.push({ c, start, end, a: point(c, start), b: point(c, end) });
    }
  });
  const contours = [], used = new Set();
  for (let i = 0; i < arcs.length; i++) {
    if (used.has(i)) continue;
    const contour = [];
    let current = i, closed = false;
    while (current >= 0 && !used.has(current)) {
      used.add(current);
      const arc = arcs[current], steps = Math.max(1, Math.ceil((arc.end - arc.start) * arc.c.r / 0.1));
      for (let n = 0; n < steps; n++) contour.push(point(arc.c, arc.start + (arc.end - arc.start) * n / steps));
      if (Math.hypot(arc.b.x - arcs[i].a.x, arc.b.y - arcs[i].a.y) < 1e-6) { closed = true; break; }
      current = arcs.findIndex((next, j) => !used.has(j) && Math.hypot(arc.b.x - next.a.x, arc.b.y - next.a.y) < 1e-6);
    }
    const area = contour.reduce((sum, p, n) => {
      const q = contour[(n + 1) % contour.length];
      return sum + p.x * q.y - q.x * p.y;
    }, 0);
    if (closed && area > 1e-8) contours.push(contour);
  }
  contourCache.set(site, { signature, contours });
  return contours;
}

function crashSitePoints(site) {
  return crashSiteContours(site).flatMap((contour, loop) => {
    const lengths = contour.map((p, i) => {
      const q = contour[(i + 1) % contour.length];
      return Math.hypot(q.x - p.x, q.y - p.y);
    });
    const length = lengths.reduce((a, b) => a + b, 0), count = Math.max(3, Math.ceil(length));
    let edge = 0, traveled = 0;
    return Array.from({ length: count }, (_, n) => {
      const distance = n * length / count;
      while (edge < lengths.length - 1 && traveled + lengths[edge] < distance) traveled += lengths[edge++];
      const a = contour[edge], b = contour[(edge + 1) % contour.length], t = (distance - traveled) / lengths[edge];
      return { id: `crash:${site.id}:c${loop}-${n}`, x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    });
  });
}

// Targets are reconciled against stable IDs as hazards change.
export function coneTargets(g, doneZones, stackAt = (z) => g.stacks.find((s) => Math.hypot(s.x - z.x, s.y - z.y) < 0.5), markedZones = doneZones, onlyId = null) {
  const targets = new Map();
  const addTarget = (id, target) => { if (!onlyId || id === onlyId) targets.set(id, target); };
  const tapedAreas = (g.tapes || []).filter((t) => !t.broken).map((t) => {
    const corners = tapeCorners(t);
    return { x0: corners[0].x, x1: corners[1].x, y0: corners[0].y, y1: corners[2].y };
  });
  for (const spill of g.oil || []) {
    if (onlyId && !onlyId.startsWith(`spill:${spill.id}:`)) continue;
    const activeCleaner = cleanerAtSpill(g, spill);
    const placedRadii = activeCleaner ? (g.cones || [])
      .filter((cone) => cone.goalId?.startsWith(`spill:${spill.id}:`))
      .map((cone) => Math.hypot((cone.placedX ?? cone.x) - spill.x, (cone.placedY ?? cone.y) - spill.y) - 0.35) : [];
    const radius = activeCleaner
      ? Math.max(spill.r, g.coneBot?.spillRadii?.[spill.id] ?? spill.r, ...placedRadii)
      : spill.r;
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2;
      const id = `spill:${spill.id}:${i}`;
      addTarget(id, { id, x: spill.x + Math.cos(a) * (radius + 0.35), y: spill.y + Math.sin(a) * (radius + 0.35), sourceTruck: spill.sourceTruck ?? null });
    }
  }
  for (const z of markedZones) {
    if (onlyId && !onlyId.startsWith(`stack:${zoneMarkKey(z)}:`)) continue;
    const stack = stackAt(z);
    if (!stack) continue;
    const angle = stack.rots?.[0] ?? stack.a ?? 0;
    const hx = BOX_HALF_X + 0.18, hy = halfY(stack.pen?.[0]) + 0.18;
    const add = (id, x, y) => {
      const d = Math.hypot(x - stack.x, y - stack.y) || 1, standR = STACK_R + BOT_R + 0.5;
      addTarget(id, { id, x, y, sourceTruck: playerOf(stack.pen)?.id ?? null, stackCenter: { x: stack.x, y: stack.y }, approach: { x: stack.x + (x - stack.x) / d * standR, y: stack.y + (y - stack.y) / d * standR } });
    };
    for (let i = 0; i < 4; i++) {
      const sx = i & 1 ? 1 : -1, sy = i & 2 ? 1 : -1;
      const x = stack.x + sx * hx * Math.cos(angle) - sy * hy * Math.sin(angle);
      const y = stack.y + sx * hx * Math.sin(angle) + sy * hy * Math.cos(angle);
      add(`stack:${zoneMarkKey(z)}:${i}`, x, y);
    }
  }
  for (const { site, sourceTruck } of crashSites(g)) {
    const points = crashSitePoints(site);
    points.forEach((point, lapIndex) => addTarget(point.id, { ...point, sourceTruck, lapIndex, lapLength: points.length }));
  }
  // Touched upright barrels retain their individual corner markers.
  const hazard = (id, x, y, angle, pen) => {
    const hx = BOX_HALF_X + 0.18, hy = halfY(pen) + 0.18;
    for (let i = 0; i < 4; i++) {
      const sx = i & 1 ? 1 : -1, sy = i & 2 ? 1 : -1;
      const cx = x + sx * hx * Math.cos(angle) - sy * hy * Math.sin(angle), cy = y + sx * hx * Math.sin(angle) + sy * hy * Math.cos(angle);
      const d = Math.hypot(cx - x, cy - y) || 1, standR = STACK_R + BOT_R + 0.5;
      addTarget(`${id}:${i}`, { id: `${id}:${i}`, x: cx, y: cy, sourceTruck: pen.sourceTruck ?? null, stackCenter: { x, y }, approach: { x: x + (cx - x) / d * standR, y: y + (cy - y) / d * standR } });
    }
  };
  for (const stack of g.stacks) {
    const pen = stack.pen?.[0];
    if (!pen || stack.roll || stack.fall || stack.body) continue;
    const barrelId = `barrel:${pen.barrelId || ''}:${stack.x.toFixed(1)},${stack.y.toFixed(1)}`;
    if (pen.barrelPart === 'base' && pen.playerTouched && !pen.tip && !pen.loose
        && !doneZones.some((z) => stackAt(z) === stack)
        && (!onlyId || onlyId.startsWith(`${barrelId}:`))) {
      hazard(barrelId, stack.x, stack.y, stack.rots?.[0] ?? stack.a ?? 0, pen);
    }
  }
  return [...targets.values()].filter((target) =>
    !tapedAreas.some((a) => target.x >= a.x0 && target.x <= a.x1 && target.y >= a.y0 && target.y <= a.y1)
    && !g.walls.some((w) => !w.mast && target.x >= w.x && target.x <= w.x + w.w
      && target.y >= w.y && target.y <= w.y + w.h));
}

export function coneWorkKey(target) {
  const i = target.id.lastIndexOf(':');
  return i < 0 ? target.id : target.id.slice(0, i);
}

export function clearConeSpot(g, p, ignored, trucks = truckCircles(g)) {
  return p.x >= CONE_R && p.y >= CONE_R && p.x <= g.w - CONE_R && p.y <= g.h - CONE_R
    && !g.walls.some((w) => rectDist(p.x, p.y, w) < CONE_R)
    && !g.stacks.some((s) => Math.hypot(p.x - s.x, p.y - s.y) < STACK_R + CONE_R || nearBox(s, p.x, p.y, CONE_R))
    && !trucks.some((c) => Math.hypot(p.x - c.x, p.y - c.y) < c.r + CONE_R)
    && !(g.cones || []).some((c) => c !== ignored && Math.hypot(p.x - c.x, p.y - c.y) < CONE_R * 2);
}

function validConeTargetSpot(g, bot, target, point, trucks) {
  return Math.hypot(point.x - target.x, point.y - target.y) <= TARGET_RADIUS
    && clearOfTrucks(point, trucks) && clearConeSpot(g, point, null, trucks)
    && clearWorkingSpot(g, bot, point)
    && !g.walls.some((w) => sightHits(point, target, w.x + w.w / 2, w.y + w.h / 2, w.w / 2 + CONE_R, w.h / 2 + CONE_R));
}

function coneGrid(g, bot, ignoreTrucks) {
  const signature = JSON.stringify([
    g.w, g.h, g.hard, bot.state, bot.navRadius,
    Math.floor(bot.x / CELL), Math.floor(bot.y / CELL),
    g.walls.map((w) => [w.x, w.y, w.w, w.h]),
    g.stacks.map((s) => [s.x, s.y]),
    g.sorterBot?.jobs?.map((job) => job.plan),
    bots(g).filter((b) => b !== bot && b.show > 0).map((b) => [botKey(g, b), b.x, b.y, b.show, b.state, b.tapeJob?.phase]),
    ignoreTrucks ? null : truckCircles(g, false, bot),
  ]);
  let cache = navigation.get(bot);
  if (!cache) { cache = {}; navigation.set(bot, cache); }
  const key = ignoreTrucks ? 'open' : 'live';
  if (cache[key]?.signature !== signature) cache[key] = { signature, grid: buildGrid(g, 0.45, false, bot, ignoreTrucks) };
  return cache[key];
}

// The cone is spawned under the bot at a reachable clear spot within the target.
export function conePlacement(g, bot, target, areas = [], ignoreTrucks = false) {
  if (bot.show !== 1) return null;
  const nav = coneGrid(g, bot, ignoreTrucks), grid = nav.grid;
  const trucks = ignoreTrucks ? [] : truckCircles(g);
  const points = [], projected = [], placements = new Map();
  const reach = TARGET_RADIUS + 0.19;
  const minI = Math.max(0, Math.ceil((target.x - reach) / CELL - 0.5));
  const maxI = Math.min(grid.nx - 1, Math.floor((target.x + reach) / CELL - 0.5));
  const minJ = Math.max(0, Math.ceil((target.y - reach) / CELL - 0.5));
  const maxJ = Math.min(grid.ny - 1, Math.floor((target.y + reach) / CELL - 0.5));
  for (let j = minJ; j <= maxJ; j++) for (let i = minI; i <= maxI; i++) {
    if (grid.blocked[j * grid.nx + i]) continue;
    const anchor = { x: (i + 0.5) * CELL, y: (j + 0.5) * CELL };
    const distance = Math.hypot(anchor.x - target.x, anchor.y - target.y);
    const scale = distance > TARGET_RADIUS ? (TARGET_RADIUS - 0.01) / distance : 1;
    const point = { x: target.x + (anchor.x - target.x) * scale, y: target.y + (anchor.y - target.y) * scale };
    if (Math.floor(point.x / CELL) !== i || Math.floor(point.y / CELL) !== j
        || !validConeTargetSpot(g, bot, target, point, trucks)) continue;
    const steps = Math.ceil(Math.hypot(point.x - anchor.x, point.y - anchor.y) / 0.025);
    let clear = true;
    for (let k = 1; k <= steps; k++) {
      const p = { x: anchor.x + (point.x - anchor.x) * k / steps, y: anchor.y + (point.y - anchor.y) * k / steps };
      if (p.x < BOT_R || p.y < BOT_R || p.x > g.w - BOT_R || p.y > g.h - BOT_R
          || g.walls.some((w) => rectDist(p.x, p.y, w) < BOT_R)
          || g.stacks.some((s) => Math.hypot(p.x - s.x, p.y - s.y) < STACK_R + BOT_R)
          || trucks.some((c) => Math.hypot(p.x - c.x, p.y - c.y) < c.r + BOT_R + 0.45)
          || !clearWorkingSpot(g, bot, p)) { clear = false; break; }
    }
    if (clear) {
      (scale === 1 ? points : projected).push(anchor);
      placements.set(`${anchor.x},${anchor.y}`, point);
    }
  }
  if (validConeTargetSpot(g, bot, target, bot, trucks)) {
    return { goal: { x: bot.x, y: bot.y }, spot: { x: bot.x, y: bot.y }, misplaced: false };
  }
  // Cheap BFS first: an unreachable candidate otherwise makes plan()
  // explore the whole reachable map (16k+ cells on level 119, twice
  // per attempt with the ignoreTrucks classification call) before
  // giving up. The grid cache signature changes as bots/trucks move,
  // so the old after-the-fact reachable cache rarely survived. The BFS
  // stops once every candidate cell is seen; that partial result is
  // used locally only, never cached as the complete reachable set
  // (firingSpot needs the full one).
  const candidateIds = [...points, ...projected]
    .map((p) => Math.floor(p.y / CELL) * grid.nx + Math.floor(p.x / CELL));
  const seenCells = nav.reachable || (candidateIds.length ? reachableCells(grid, bot, candidateIds) : null);
  for (const candidates of [points, projected]) {
    const reachable = seenCells ? candidates.filter((p) => seenCells[Math.floor(p.y / CELL) * grid.nx + Math.floor(p.x / CELL)]) : candidates;
    if (!reachable.length) continue;
    const path = plan(grid, bot, routeMaxCost(g), () => Infinity, { points: reachable, radius: 0.01 });
    let end = path.at(-1);
    if (!end) {
      const i = Math.floor(bot.x / CELL), j = Math.floor(bot.y / CELL);
      if (!grid.fixed[j * grid.nx + i]) end = candidates.find((p) => Math.floor(p.x / CELL) === i && Math.floor(p.y / CELL) === j);
    }
    if (!end || !reachable.some((p) => Math.hypot(end.x - p.x, end.y - p.y) < 0.01)) continue;
    const spot = placements.get(`${end.x},${end.y}`);
    return { goal: spot, spot, approach: Math.hypot(spot.x - end.x, spot.y - end.y) > 1e-6 ? end : null, misplaced: false, path };
  }
  return null;
}

registerCommit('cone', (g, bot, s, phase) => {
  const d = s.data;
  if (phase === 'despawn') {
    const i = g.cones.findIndex((c) => c.id === d.id && Math.hypot(c.x - s.at.x, c.y - s.at.y) < 0.22);
    if (i >= 0) { bot.lastJobTruck = d.sourceTruck ?? null; bot.lastJobType = 'retrieve'; g.cones.splice(i, 1); shiftBump(g, 'conesRetrieved'); if (bot.coneRouteFails) delete bot.coneRouteFails[d.id]; }
    return;
  }
  if (!clearConeSpot(g, s.at)) return;
  bot.lastJobTruck = d.sourceTruck ?? null; bot.lastJobType = 'place';
  if (d.goalId?.startsWith('crash:')) bot.crashLap = { key: coneWorkKey({ id: d.goalId }), id: d.goalId };
  const old = d.old && g.cones.find((c) => c.id === d.old);
  if (old) old.retire = true;
  shiftBump(g, 'conesPlaced');
  g.cones.push({ id: d.id, goalId: d.goalId, x: s.at.x, y: s.at.y, a: 0, tipped: false, squished: false,
    misplaced: d.misplaced, placedX: s.at.x, placedY: s.at.y, retryAt: d.misplaced ? g.clock + CONE_RETRY_SECS : 0 });
});

export function areaComplete(g, area, stackAt, doneZones, wonky) {
  const done = new Set(doneZones.map(zoneMarkKey));
  const zones = zonesInArea(g, area);
  return zones.length > 0 && zones.every((z) => {
    const s = stackAt(z);
    return done.has(zoneMarkKey(z)) && !!s && !wonky(s, z)
      && !s.pen?.some((p) => (p?.crash > 0 && repairable(p))
        || (p?.barrelPart === 'base' && (p.oilDropped || 0) + (p.oilFraction || 0) > 0));
  });
}

function completedAreas(g, doneZones) {
  const done = new Set(doneZones.map(zoneMarkKey));
  return (g.areas || []).filter((area) => {
    const zones = zonesInArea(g, area);
    return zones.length > 0 && zones.every((z) => done.has(zoneMarkKey(z)));
  });
}

function inCompletedArea(point, areas) {
  return areas.some((area) => {
    const corners = tapeCorners(area);
    return point.x >= corners[0].x && point.x <= corners[1].x
      && point.y >= corners[0].y && point.y <= corners[2].y;
  });
}

function activeTapeArea(g) {
  const bot = g.tapeBot;
  if (!bot || bot.show <= 0 || bot.state === 'flee') return null;
  const key = bot.workKey || bot.tapeJob?.key || bot.task?.areaKey || bot.seq?.data?.key;
  return (g.areas || []).find((area) => areaMarkKey(area) === key) || null;
}

function protectedCone(g, cone, areas) {
  if (cone.tipped || cone.squished || (cone.placedX != null
    && Math.hypot(cone.x - cone.placedX, cone.y - cone.placedY) >= 0.22)) return false;
  return areas.some((area) => inCompletedArea(cone, [area])
    && !(g.tapes || []).some((t) => t.key === areaMarkKey(area) && !t.broken));
}

function coneApproach(target, cone = target) {
  if (!target.stackCenter) return cone === target ? target : cone;
  const dx = cone.x - target.stackCenter.x, dy = cone.y - target.stackCenter.y;
  const distance = Math.hypot(dx, dy) || 1;
  if (distance >= STACK_R + BOT_R + 0.5) return cone === target ? target.approach : cone;
  const reach = STACK_R + BOT_R + 0.5;
  return { x: target.stackCenter.x + dx / distance * reach, y: target.stackCenter.y + dy / distance * reach };
}

function coneJobKey(job) {
  return job.type === 'retrieve' ? `cone:${job.item.id}` : `place:${job.item.id}`;
}

const coneCovers = (cone, target) => !cone.tipped && !cone.squished
  && Math.hypot(cone.x - target.x, cone.y - target.y) <= TARGET_RADIUS;
const inDropPoint = (g, point) => g.zones.some((z) => {
  const e = zoneExt(z);
  return Math.abs(point.x - z.x) <= e.x && Math.abs(point.y - z.y) <= e.y;
});

// Target discovery mutates crash-site bookkeeping during simulation, so debug discovery uses copies.
export function coneDebugTargets(g, doneZones, stackAt) {
  const bot = g.coneBot;
  if (!bot) return [];
  const stacks = g.stacks.map((s) => ({ ...s }));
  const copies = new Map(g.stacks.map((s, i) => [s, stacks[i]]));
  const targetWorld = {
    stacks, zones: g.zones, walls: g.walls, oil: g.oil, tapes: g.tapes, clock: g.clock,
    coneBot: { ...bot, crashSites: (bot.crashSites || []).map((s) => ({ ...s })) },
    fixBot: g.fixBot && { ...g.fixBot, carry: g.fixBot.carry && { ...g.fixBot.carry } },
  };
  const seen = new Set(g.inspections?.seen || []);
  const targets = coneTargets(targetWorld, doneZones, (z) => copies.get(stackAt(z)),
    doneZones.filter((z) => seen.has(zoneMarkKey(z))));
  return targets.map((target) => {
    const record = bot.coneStatus?.[target.id];
    const done = inDropPoint(g, target) || (g.cones || []).some((cone) => coneCovers(cone, target));
    const status = done ? 'done' : record?.x === target.x && record.y === target.y ? record.status : 'available';
    return { ...target, status };
  });
}

function findConeJobs(g, bot, doneZones, stackAt) {
  const seen = new Set(g.inspections?.seen || []);
  const areas = completedAreas(g, doneZones);
  const tapingArea = activeTapeArea(g);
  const targets = coneTargets(g, doneZones, stackAt, doneZones.filter((z) => seen.has(zoneMarkKey(z))));
  const byId = new Map(targets.map((target) => [target.id, target]));
  const accepted = new Set();
  for (const cone of g.cones) {
    const target = byId.get(cone.goalId);
    if (target && cone.misplaced && coneCovers(cone, target)) cone.misplaced = false;
    const unmoved = cone.placedX == null || Math.hypot(cone.x - cone.placedX, cone.y - cone.placedY) < 0.22;
    if (targets.some((t) => coneCovers(cone, t))
      || target && cone.misplaced && unmoved && !cone.retire && !cone.tipped && !cone.squished
        && !inDropPoint(g, target)
        && !g.cones.some((other) => other !== cone && coneCovers(other, target))) accepted.add(cone);
  }

  const invalid = g.cones.filter((cone) => !accepted.has(cone) && !protectedCone(g, cone, areas));
  const missing = targets.filter((target) => !inDropPoint(g, target) && !g.cones.some((cone) => coneCovers(cone, target))
    && !(tapingArea && inCompletedArea(target, [tapingArea])));
  const cursor = byId.get(bot.crashLap?.id);
  const trucks = truckCircles(g);
  const safe = (job) => clearOfTrucks(job.item, trucks) && (!job.cone || clearOfTrucks(job.cone, trucks));
  const jobs = [
    ...invalid.map((cone) => {
      const target = byId.get(cone.goalId);
      return { type: 'retrieve', item: cone, key: coneWorkKey({ id: cone.goalId }), point: target ? coneApproach(target, cone) : cone };
    }),
    ...missing.map((target) => ({ type: 'place', item: target, key: coneWorkKey(target), point: coneApproach(target),
      lapDistance: cursor && coneWorkKey(target) === bot.crashLap.key
        ? (target.lapIndex - cursor.lapIndex + target.lapLength) % target.lapLength : null })),
  ].filter((job) => job.type !== 'retrieve' || safe(job));
  return preferLive(g, bot, jobs, coneJobKey);
}

function pickConeJob(g, bot, jobs) {
  const current = jobs.filter((job) => job.key === (bot.workKey || bot.crashLap?.key));
  const pool = current.length ? current : jobs;
  if (pool.length < 2) return pool[0] || null;
  if (current.length && !pool.some((job) => job.type === 'retrieve')) {
    const lap = pool.filter((job) => job.type === 'place' && job.lapDistance != null);
    if (lap.length) return lap.reduce((a, b) => a.lapDistance <= b.lapDistance ? a : b);
  }

  let selected = pool[0], best = Infinity;
  pool.forEach((job) => {
    const distance = Math.hypot(job.point.x - bot.x, job.point.y - bot.y);
    if (distance < best) { best = distance; selected = job; }
  });
  return selected;
}

// ============================================================================
// 3b. LASER BURN-DOWN (unreachable cones)
// ============================================================================

function laserSight(g, bot, cone) {
  return !g.walls.some((w) => sightHits(bot, cone, w.x + w.w / 2, w.y + w.h / 2, w.w / 2, w.h / 2))
    && !g.stacks.some((s) => s.layers.some((_, i) => {
      const off = s.offs?.[i] || { x: 0, y: 0 };
      return sightHits(bot, cone, s.x + off.x, s.y + off.y, BOX_HALF_X, halfY(s.pen?.[i]), s.rots?.[i] ?? s.a ?? 0);
    }));
}

// Can the bot's centre reach the cone's centre (walls and map edge only; trucks and bots
// move, and stacks do not count: stack/barrel cones sit in corners near their stack by
// design, and approach + reverse despawn retrieves them fine -- the progress-based stuck
// commit in spawn.js is what protects against sliding, not this check).
function coneCentreReachable(g, cone) {
  return cone.x >= BOT_R && cone.y >= BOT_R && cone.x <= g.w - BOT_R && cone.y <= g.h - BOT_R
    && !g.walls.some((w) => rectDist(cone.x, cone.y, w) < BOT_R);
}

// A single failed route plan (congestion, a capped search) is not a death sentence for a
// reachable cone: skip and retry, and only burn it after repeated failures.
const LASER_ROUTE_FAILS = 3;

// Nearest reachable clear floor point within laser range that sees the cone.
function firingSpot(g, bot, cone) {
  const nav = coneGrid(g, bot, false), grid = nav.grid;
  nav.reachable ||= reachableCells(grid, bot);
  let best = null, bestD = Infinity;
  for (let r = LASER_MIN; r <= LASER_MAX; r += 0.5) {
    for (let k = 0; k < 16; k++) {
      const a = k * Math.PI / 8, p = { x: cone.x + Math.cos(a) * r, y: cone.y + Math.sin(a) * r };
      if (p.x < BOT_R || p.y < BOT_R || p.x > g.w - BOT_R || p.y > g.h - BOT_R) continue;
      const cell = Math.floor(p.y / CELL) * grid.nx + Math.floor(p.x / CELL);
      if (grid.blocked[cell] || !nav.reachable[cell] || !clearWorkingSpot(g, bot, p) || !laserSight(g, p, cone)) continue;
      const d = Math.hypot(p.x - bot.x, p.y - bot.y);
      if (d < bestD) { bestD = d; best = p; }
    }
  }
  return best;
}

function stepLaser(g, bot, dt) {
  const L = bot.laser, cone = g.cones.find((c) => c.id === L.id);
  if (!cone || bot.show !== 1) { bot.laser = null; return; }
  bot.debugTask = 'burning cone';
  L.dist = Math.hypot(cone.x - bot.x, cone.y - bot.y);
  if (L.phase === 'turn') {
    if (Math.abs(turnTo(bot, Math.atan2(cone.y - bot.y, cone.x - bot.x) + Math.PI, dt)) < 0.05) { L.phase = 'open'; L.t = 0; }
    return;
  }
  L.t += dt * boostFactor(g, bot); // laser open/burn/close rate
  if (L.phase === 'open' && L.t >= LASER_OPEN) {
    L.phase = 'burn'; L.t = 0;
    const fires = g.fires = (g.fires || []).filter((f) => g.clock - f.t < 4);
    fires.push({ n: (g.fireSeq = (g.fireSeq || 0) + 1), x: cone.x, y: cone.y, t: g.clock });
  } else if (L.phase === 'burn' && L.t >= LASER_BURN) {
    g.cones.splice(g.cones.indexOf(cone), 1);
    shiftBump(g, 'conesLasered');
    bot.lastJobTruck = L.sourceTruck ?? null; bot.lastJobType = 'laser';
    L.phase = 'close'; L.t = 0;
  } else if (L.phase === 'close' && L.t >= LASER_CLOSE) {
    bot.laser = null; bot.workKey = null; bot.debugTask = null;
  }
}

// Debug: have the bot laser every existing cone, one after another.
export function laserAllCones(g) {
  if (g.coneBot && g.cones?.length) g.coneBot.laserAll = { skipped: [] };
}

function startForcedLaser(g, bot) {
  const L = bot.laserAll, left = g.cones.filter((c) => !L.skipped.includes(c.id));
  if (!left.length) { bot.laserAll = null; return false; }
  if (bot.show !== 1) { stepWorker(g, bot, 1 / 120, true, null, null); return true; }
  const cone = left.reduce((a, b) => Math.hypot(a.x - bot.x, a.y - bot.y) <= Math.hypot(b.x - bot.x, b.y - bot.y) ? a : b);
  const spot = laserSight(g, bot, cone) && Math.hypot(cone.x - bot.x, cone.y - bot.y) >= LASER_MIN && Math.hypot(cone.x - bot.x, cone.y - bot.y) <= LASER_MAX ? { x: bot.x, y: bot.y } : firingSpot(g, bot, cone);
  if (!spot) { L.skipped.push(cone.id); return true; }
  bot.task = { type: 'laser', force: true, key: `cone:${cone.id}`, id: cone.id, target: { x: cone.x, y: cone.y }, goal: spot, sourceTruck: null };
  bot.workKey = bot.task.key;
  return false;
}

// ============================================================================
// 4. ABORT & WORK EXECUTION
// ============================================================================

// A cone job deferred with a skip (or converted to a laser burn) has handled
// its route failure: the generic explosion budget must not keep counting it
// across retries and other jobs. Level 149: sealed in a stack pocket, the
// coneBot aborted+skipped the same retrieve every 10 s as designed, yet the
// accumulated routeFailures still reached five and exploded it (and the
// snapshot's coneRouteFails was only 1, so most of the budget came from
// earlier, already-handled failures). 5 is MAX_ROUTE_FAILURES in recovery.js,
// which imports this module, so it cannot be imported back here.
function handledRouteFailure(bot) {
  bot.routeFailures = 0;
  bot.botWaitSince = null;
  if (bot.routeFailed && !(bot.stuckFailures >= 5)) bot.routeFailed = false;
}

function abortConeJob(g, bot, skipSecs = 0, task = bot.task) {
  if (skipSecs > 0) {
    handledRouteFailure(bot);
    if (task?.key) (bot.skip ||= {})[task.key] = g.clock + skipSecs;
  }
  bot.task = null;
  bot.debugTask = null;
  if (bot.state === 'flee') bot.workKey = null;
  bot.carried = null;
}

function startConeJob(g, bot, selected, placement) {
  // Unreachable centre (shoved against a wall): go straight for a firing spot
  // instead of approaching the cone and only then deciding to burn it.
  if (selected.type === 'retrieve' && !coneCentreReachable(g, selected.item)) {
    const spot = firingSpot(g, bot, selected.item);
    if (spot) selected = { ...selected, type: 'laser', point: spot };
  }
  const goal = placement?.goal || selected.point;
  bot.workKey = selected.key;
  bot.task = {
    type: selected.type,
    key: coneJobKey(selected),
    id: selected.item.id,
    target: { x: selected.item.x, y: selected.item.y },
    goal: { x: goal.x, y: goal.y },
    approach: placement?.approach || null,
    old: null,
    misplaced: placement?.misplaced,
    sourceTruck: selected.type === 'retrieve' ? selected.item.damageBy ?? null : selected.item.sourceTruck ?? null,
  };
}

function stepConeWork(g, bot, doneZones, stackAt, task) {
  if (bot.task !== task || bot.state === 'flee') {
    abortConeJob(g, bot, 0, task);
    return;
  }
  if (bot.show !== 1 || bot.routeLoiter) return;

  const distance = Math.hypot(bot.x - task.goal.x, bot.y - task.goal.y);
  const far = distance >= (task.type === 'retrieve' ? 0.7 : task.type === 'laser' ? 0.3 : 0.2);
  // A best-effort path toward a sealed goal is still a failed route: when it
  // exhausts the budget, handle it here (skip/laser) in the same tick rather
  // than exploding next tick before the path empties and this runs again.
  if (bot.path.length && !bot.routeFailed) return;
  if (bot.routeFailed && !far) return;
  if (far) {
    if (task.type !== 'place' && bot.repath <= REPLAN) {
      const cone = task.type !== 'place' && g.cones.find((item) => item.id === task.id);
      // Reachable centre + first route failures: skip and retry later instead of burning.
      if (task.type === 'retrieve' && cone && coneCentreReachable(g, cone)) {
        const fails = bot.coneRouteFails ||= {};
        fails[cone.id] = (fails[cone.id] || 0) + 1;
        if (fails[cone.id] < LASER_ROUTE_FAILS) { abortConeJob(g, bot, SKIP_SECS, task); return; }
        delete fails[cone.id];
      }
      const spot = cone && firingSpot(g, bot, cone);
      if (!spot) abortConeJob(g, bot, SKIP_SECS, task);
      else { // unreachable, or repeatedly unroutable: burn it from a distance instead
        handledRouteFailure(bot);
        bot.task = { ...task, type: 'laser', goal: spot };
        bot.path = []; bot.passing = null; bot.repath = 0;
      }
    }
    return;
  }

  const cone = task.type !== 'place' && g.cones.find((item) => item.id === task.id);
  const id = task.type !== 'place' ? cone?.goalId : task.id;
  const seen = new Set(g.inspections?.seen || []);
  const targets = coneTargets(g, doneZones, stackAt, doneZones.filter((z) => seen.has(zoneMarkKey(z))));
  const target = id && targets.find((item) => item.id === id);
  const useful = (item) => targets.some((t) => coneCovers(item, t));
  const firstGood = target && g.cones.find((item) => coneCovers(item, target));
  const areas = completedAreas(g, doneZones);
  const valid = task.type !== 'place'
    ? cone && (task.force || !protectedCone(g, cone, areas) && Math.hypot(cone.x - task.target.x, cone.y - task.target.y) < 0.22 && !useful(cone))
    : target && Math.hypot(target.x - task.target.x, target.y - task.target.y) < 0.22
      && !inDropPoint(g, target) && !firstGood;
  if (!valid) {
    abortConeJob(g, bot, 0, task);
    return;
  }

  // A cone shoved against a wall has a centre the bot's body can never reach:
  // reversing onto it would only slide along the obstacle, so burn it even at close range.
  if (task.type === 'retrieve' && cone && !coneCentreReachable(g, cone)) {
    const spot = firingSpot(g, bot, cone);
    if (!spot) { (bot.skip ||= {})[task.key] = g.clock + SKIP_SECS; abortConeJob(g, bot, 0, task); }
    else { bot.task = { ...task, type: 'laser', goal: spot }; bot.path = []; bot.passing = null; bot.repath = 0; }
    return;
  }

  bot.task = null;
  if (task.type === 'laser') {
    if (!laserSight(g, bot, cone)) { (bot.skip ||= {})[task.key] = g.clock + SKIP_SECS; return; }
    bot.laser = { id: cone.id, phase: 'turn', t: 0, dist: Math.hypot(cone.x - bot.x, cone.y - bot.y), sourceTruck: task.sourceTruck };
  } else if (task.type === 'retrieve') {
    startDespawn(bot, { commit: 'cone', data: { id: task.id, sourceTruck: task.sourceTruck }, at: task.target });
  } else if (clearConeSpot(g, task.goal)) {
    bot.coneSeq = (bot.coneSeq || 0) + 1;
    startSpawn(bot, {
      commit: 'cone',
      size: CONE_R * 2,
      at: task.goal,
      data: { id: `cone:${task.id}:${bot.coneSeq}`, goalId: task.id, old: task.old, misplaced: task.misplaced, target: task.target, sourceTruck: task.sourceTruck },
    });
  } else {
    (bot.skip ||= {})[task.key] = g.clock + SKIP_SECS;
    abortConeJob(g, bot, 0, task);
  }
}

// ============================================================================
// 5. MAIN LOOP
// ============================================================================

function blockerGeometry(g) {
  return JSON.stringify([
    g.w, g.h, g.walls.map((w) => [w.x, w.y, w.w, w.h]),
    g.stacks.map((s) => [s.x, s.y, s.a, s.layers.length, s.rots, s.offs, s.pen?.map((p) => p?.wide)]),
    g.sorterBot?.jobs?.map((job) => job.plan),
  ]);
}

function blockerSignature(g, bot, target, geometry) {
  return JSON.stringify([
    geometry,
    (g.cones || []).filter((c) => Math.hypot(c.x - target.x, c.y - target.y) < 2).map((c) => [c.x, c.y]),
    bots(g).filter((b) => b !== bot && b.show > 0 && Math.hypot(b.x - target.x, b.y - target.y) < 3)
      .map((b) => [b.x, b.y, b.show, b.state]),
  ]);
}

function updateSpillConeRadii(g, bot) {
  if (bot.task) return;
  const radii = bot.spillRadii ||= {};
  const spills = new Map((g.oil || []).map((spill) => [spill.id, spill]));
  for (const id of Object.keys(radii)) if (!spills.has(id)) delete radii[id];
  for (const spill of spills.values()) {
    const cleaning = cleanerAtSpill(g, spill);
    if (!cleaning) {
      radii[spill.id] = spill.r;
      continue;
    }
    const placedRadii = (g.cones || [])
      .filter((cone) => cone.goalId?.startsWith(`spill:${spill.id}:`))
      .map((cone) => Math.hypot((cone.placedX ?? cone.x) - spill.x, (cone.placedY ?? cone.y) - spill.y) - 0.35);
    radii[spill.id] = Math.max(radii[spill.id] ?? spill.r, spill.r, ...placedRadii);
  }
}

export function stepConeBot(g, dt, doneZones, stackAt) {
  const bot = g.coneBot;
  if (!bot) return;
  if (stepGreetPause(g, bot, dt)) return;
  updateSpillConeRadii(g, bot);
  if (bot.carried) bot.carried = null;
  const tapingArea = activeTapeArea(g);
  const seq = bot.seq;
  if (seq?.commit === 'cone' && (seq.kind === 'spawn' && ['aim', 'wait', 'free'].includes(seq.phase)
      || seq.kind === 'despawn' && ['face', 'reverse'].includes(seq.phase))) {
    const areas = completedAreas(g, doneZones);
    const cone = seq.kind === 'despawn' && (g.cones || []).find((item) => item.id === seq.data.id);
    const seen = new Set(g.inspections?.seen || []);
    const target = seq.kind === 'spawn' && (seq.data.target || coneTargets(g, doneZones, stackAt,
      doneZones.filter((z) => seen.has(zoneMarkKey(z))), seq.data.goalId)[0]);
    if (cone && protectedCone(g, cone, areas)
        || seq.kind === 'spawn' && target && (inDropPoint(g, target)
          || (g.cones || []).some((item) => coneCovers(item, target))
          || tapingArea && inCompletedArea(target, [tapingArea]))) {
      bot.seq = null;
      bot.ghost = null;
    }
  }
  if (stepSeq(g, bot, dt)) {
    if (bot.state === 'flee') abortConeJob(g, bot);
    return;
  }
  g.cones ||= [];

  if (bot.state === 'flee') {
    bot.laser = null;
    abortConeJob(g, bot);
    stepWorker(g, bot, dt, false, null, null);
    return;
  }
  if (bot.laser) { stepLaser(g, bot, dt); return; }

  if (tapingArea && bot.task?.type === 'place' && inCompletedArea(bot.task.target, [tapingArea])) {
    abortConeJob(g, bot);
    bot.path = []; bot.passing = null; bot.repath = 0;
  }

  const photoCache = coneCache(bot), photoArea = nearbyPhotoArea(g, bot);
  if (photoArea && bot.task?.type !== 'place') {
    if (photoCache.photoPoseKey !== photoArea || g.clock >= photoCache.photoPoseCheckAt) {
      photoCache.photoPoseKey = photoArea;
      photoCache.photoPoseCheckAt = g.clock + PHOTO_POSE_RECHECK;
      photoCache.photoPoseHasPlace = findConeJobs(g, bot, doneZones, stackAt).some((job) => job.type === 'place');
    }
    if (!photoCache.photoPoseHasPlace) {
      if (bot.task?.type === 'retrieve') abortConeJob(g, bot);
      if (bot.tapeFollowArea !== photoArea) {
        bot.tapeFollowArea = photoArea;
        bot.photoPoseArea = null; bot.photoPoseView = null;
        bot.path = []; bot.passing = null; bot.repath = 0;
      }
      bot.tapePoseUntil = g.clock + 0.25;
      bot.workKey = null; bot.goal = null;
      stepWorker(g, bot, dt, false, null, null);
      return;
    }
  } else {
    photoCache.photoPoseKey = null;
  }

  if (bot.task && !clearWorkingSpot(g, bot, bot.task.goal)) {
    abortConeJob(g, bot, bot.task.type === 'retrieve' ? SKIP_SECS : 0);
    bot.path = []; bot.passing = null; bot.repath = 0;
  }
  if (!bot.task && bot.laserAll && startForcedLaser(g, bot)) return;
  if (!bot.task) {
    let cache = deferred.get(bot);
    if (!cache) { cache = { holds: new Map(), forkliftCooldowns: new Map(), idleUntil: 0, idleLimit: 0 }; deferred.set(bot, cache); }
    if (g.clock < cache.idleUntil || g.clock < cache.idleLimit && bot.state === 'loiter' && bot.path.length) {
      stepWorker(g, bot, dt, false, null, null);
      return;
    }
    if (cache.nextAttempt > g.clock) {
      stepWorker(g, bot, dt, false, null, null);
      return;
    }
    const jobs = findConeJobs(g, bot, doneZones, stackAt);
    if (!jobs.length) cache.blockedWait = false;
    if (jobs.length && bot.show !== 1) {
      stepWorker(g, bot, dt, true, null, null);
      return;
    }

    const activeKeys = new Set(jobs.map(coneJobKey));
    let geometry;
    const signatureFor = (target) => blockerSignature(g, bot, target, geometry ??= blockerGeometry(g));
    for (const key of cache.holds.keys()) if (!activeKeys.has(key)) cache.holds.delete(key);
    for (const key of cache.forkliftCooldowns.keys()) if (!activeKeys.has(key)) cache.forkliftCooldowns.delete(key);
    for (const id of Object.keys(bot.coneStatus || {})) if (!activeKeys.has(`place:${id}`)) delete bot.coneStatus[id];
    for (const [id, record] of Object.entries(bot.coneStatus || {})) {
      const key = `place:${id}`;
      if (record?.status === 'blocked' && !cache.holds.has(key)) {
        cache.holds.set(key, { signature: signatureFor(record), x: record.x, y: record.y, until: g.clock + 1 });
      }
      if (record?.status === 'forklift' && !cache.forkliftCooldowns.has(key)) {
        cache.forkliftCooldowns.set(key, g.clock + CONE_FORKLIFT_RETRY_SECS);
      }
    }
    const candidates = jobs.filter((job) => {
      const key = coneJobKey(job), retryAt = cache.forkliftCooldowns.get(key);
      if (retryAt > g.clock) return false;
      if (retryAt != null) cache.forkliftCooldowns.delete(key);
      const hold = cache.holds.get(key);
      if (!hold) return true;
      const signature = signatureFor(job.item);
      if (hold.until > g.clock && hold.signature === signature && hold.x === job.item.x && hold.y === job.item.y) return false;
      if (hold.until != null && hold.until <= g.clock) cache.holds.delete(key);
      else if (hold.signature === signature && hold.x === job.item.x && hold.y === job.item.y) return false;
      cache.holds.delete(key);
      return true;
    });
    const forkliftBlocked = (job) => {
      const record = job.type !== 'retrieve' && bot.coneStatus?.[job.item.id];
      return record?.status === 'forklift' && record.x === job.item.x && record.y === job.item.y;
    };
    const preferred = candidates.filter((job) => !forkliftBlocked(job));
    const selected = pickConeJob(g, bot, preferred.length ? preferred : candidates);
    let placement = null;
    if (selected && selected.type !== 'retrieve') {
      if (!requestRouteTicket(g, bot)) {
        stepWorker(g, bot, dt, !!jobs.length, null, null);
        return;
      }
      placement = conePlacement(g, bot, selected.item);
      const status = placement ? 'available' : conePlacement(g, bot, selected.item, [], true) ? 'forklift' : 'blocked';
      (bot.coneStatus ||= {})[selected.item.id] = { status, x: selected.item.x, y: selected.item.y };
      if (status === 'forklift') {
        cache.forkliftCooldowns.set(coneJobKey(selected), g.clock + CONE_FORKLIFT_RETRY_SECS);
      } else if (status === 'blocked') {
        cache.holds.set(coneJobKey(selected), { signature: signatureFor(selected.item), x: selected.item.x, y: selected.item.y, until: g.clock + CONE_HOLD_RETRY });
      }
      if (!placement) cache.nextAttempt = g.clock + CONE_ATTEMPT_INTERVAL;
    }
    if (!selected || selected.type !== 'retrieve' && !placement) {
      const otherWork = candidates.some((job) => job !== selected && !forkliftBlocked(job));
      if (!otherWork) bot.workKey = null;
      bot.debugTask = null;
      stepWorker(g, bot, dt, false, null, null);
      if (!otherWork && jobs.length && bot.show === 1 && bot.state === 'loiter') {
        cache.idleUntil = g.clock + 1;
        cache.idleLimit = g.clock + 10;
        if (!cache.blockedWait) {
          if (!bot.path.length && !bot.passing) {
            if (requestRouteTicket(g, bot)) {
              bot.path = waitPlan(g, bot, buildGrid(g, 0.45, false, bot), 1);
              bot.loiter = true; bot.repath = 1;
              cache.blockedWait = true;
            }
          } else cache.blockedWait = true;
        }
      }
      return;
    }
    cache.blockedWait = false;
    startConeJob(g, bot, selected, placement);
    if (placement?.path?.length) cache.preplanned = { path: placement.path, x: bot.x, y: bot.y, state: bot.state };
  }

  const task = bot.task;
  const cache = deferred.get(bot), preplanned = cache?.preplanned;
  if (cache) cache.preplanned = null;
  bot.debugTask = task.type === 'retrieve' ? 'retrieving cone' : task.type === 'laser' ? 'seeking laser spot' : 'placing cone';
  stepWorker(g, bot, dt, true, task.goal, task.key, undefined, null, null, null, preplanned);
  stepConeWork(g, bot, doneZones, stackAt, task);
}
