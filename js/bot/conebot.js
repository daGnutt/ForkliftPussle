import { repairable } from '../repair.js';
import { BOX_HALF_X, halfY, zoneExt } from '../geom.js';
import { BOT_R, hash, botHome, place, rectDist, circlesOf, truckCircles, clearOfTrucks, JOB_TRUCK_CLEARANCE, STACK_R, zoneMarkKey, areaMarkKey, zonesInArea, bots, beaconState } from './common.js';
import { nearBox, buildGrid, plan, routeDistances, SKIP_SECS, REPLAN, skipped, preferLive, clearWorkingSpot } from './nav.js';
import { sightHits } from './loiter.js';
import { playerOf } from './companion.js';
import { tapeCorners } from './tapebot.js';
import { stepWorker } from './worker.js';
import { startSpawn, startDespawn, stepSeq, registerCommit } from './spawn.js';
import { addBotShape, addLightbar } from './mesh.js';
import { beaconColor, beaconPulse, proximityBeaconOn } from './state.js';

// ============================================================================
// 1. CONSTANTS & FACTORY
// ============================================================================

export const CONE_RETRY_SECS = 10, CONE_PLAN_SECS = 3, CONE_R = 0.13;
export const CONE_TRUCK_CLEARANCE = JOB_TRUCK_CLEARANCE;

export function makeConeBot(g) {
  if (!g.hatch) return null;
  const home = botHome(g.hatch);
  return { x: home.x, y: home.y, a: g.hatch.a, show: 0, mode: 'hidden', state: 'loiter', task: null, path: [], repath: 0 };
}

// ============================================================================
// 2. SHAPE & MESH
// ============================================================================

export const coneDoorsOpen = (bot) => bot?.state === 'working' && bot.seq?.commit === 'cone'
  && (bot.seq.kind === 'spawn' && ['wait', 'free', 'leave'].includes(bot.seq.phase)
    || bot.seq.kind === 'despawn' && ['reverse', 'rest'].includes(bot.seq.phase));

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
  return { cuboids, wheels, lenses };
}

export function addConeBotMeshes(om, tm, g) {
  for (const c of g.cones || []) {
    if (c.squished) om.cuboid(c.x, c.y, c.a || 0, 0.15, 0.1, 0.01, 0.04, '#874a27');
    else if (c.tipped) om.cuboid(c.x, c.y, c.a || 0, 0.16, 0.06, 0.02, 0.12, '#f07822');
    else om.cylinder(c.x, c.y, 0.01, 0.27, 0.12, '#f07822', 8);
    om.cylinder(c.x, c.y, c.tipped || c.squished ? 0.11 : 0.25, c.tipped || c.squished ? 0.13 : 0.27, 0.06, '#fff0d0', 8);
    if (!c.tipped && !c.squished) {
      const on = proximityBeaconOn(g, c);
      om.cylinder(c.x, c.y, 0.27, 0.33, 0.035, beaconColor('#ef941f', on), 8, 0, { emissive: on });
    }
  }
  addBotShape(om, g.coneBot, g.hatch, coneBotShape(g.coneBot, beaconState(g.coneBot), beaconPulse(g)), tm);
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
  const hazards = [];
  for (const stack of [...g.stacks, ...(carried ? [carried] : [])]) {
    const pen = stack.pen?.[0];
    if (!pen || (!pen.tip && !pen.loose) || stack.roll || stack.fall) continue;
    const carrying = stack === carried && fix?.kind === 'box';
    const x = carrying ? fix.sx ?? stack.x : stack.x, y = carrying ? fix.sy ?? stack.y : stack.y;
    const angle = carrying ? fix.oa ?? stack.a ?? 0 : stack.rots?.[0] ?? stack.a ?? 0;
    const bounds = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    const include = (px, py, a) => {
      const hx = Math.abs(Math.cos(a)) * BOX_HALF_X + Math.abs(Math.sin(a)) * halfY(pen);
      const hy = Math.abs(Math.sin(a)) * BOX_HALF_X + Math.abs(Math.cos(a)) * halfY(pen);
      bounds.x0 = Math.min(bounds.x0, px - hx); bounds.x1 = Math.max(bounds.x1, px + hx);
      bounds.y0 = Math.min(bounds.y0, py - hy); bounds.y1 = Math.max(bounds.y1, py + hy);
    };
    include(x, y, angle ?? 0);
    if (pen.loose) {
      const moving = fix?.kind === 'pallet' && fix.sx === stack.x && fix.sy === stack.y && fix.ox != null;
      const l = carrying && fix.pallet ? fix.pallet : moving ? { x: fix.ox, y: fix.oy, a: fix.oa } : pen.loose;
      include(l.x, l.y, l.a ?? 0);
    }
    hazards.push({ key: `${x.toFixed(2)},${y.toFixed(2)}`, ...bounds, sourceTruck: pen.sourceTruck ?? null });
  }
  hazards.sort((a, b) => a.key.localeCompare(b.key));
  const active = new Set(hazards.map((h) => h.key));
  const fixBot = g.fixBot;
  const busy = fixBot && (fixBot.state !== 'loiter' || fixBot.fix || fixBot.carry || fixBot.fixLeave);
  const sites = (g.coneBot?.crashSites || []).filter((s) => busy || s.members.some((key) => active.has(key)));
  const close = (a, b) => Math.hypot(Math.max(a.x0 - b.x1, b.x0 - a.x1, 0), Math.max(a.y0 - b.y1, b.y0 - a.y1, 0)) <= 1.5;
  const extend = (s, h) => {
    s.x0 = Math.min(s.x0, h.x0); s.y0 = Math.min(s.y0, h.y0);
    s.x1 = Math.max(s.x1, h.x1); s.y1 = Math.max(s.y1, h.y1);
  };
  for (const h of hazards) {
    let site = sites.find((s) => s.members.includes(h.key)) || sites.find((s) => close(s, h));
    if (!site) {
      site = { id: h.key, members: [], x0: h.x0, y0: h.y0, x1: h.x1, y1: h.y1 };
      sites.push(site);
    }
    if (!site.members.includes(h.key)) site.members.push(h.key);
    extend(site, h);
  }
  for (let i = 0; i < sites.length; i++) {
    for (let j = i + 1; j < sites.length;) {
      if (!close(sites[i], sites[j])) { j++; continue; }
      extend(sites[i], sites[j]);
      sites[i].members.push(...sites[j].members);
      sites.splice(j, 1);
      j = i + 1;
    }
    sites[i].members = sites[i].members.filter((key) => active.has(key));
  }
  if (g.coneBot) g.coneBot.crashSites = sites;
  return sites.map((site) => ({ ...site, sourceTruck: hazards.find((h) => site.members.includes(h.key) && h.sourceTruck != null)?.sourceTruck ?? null }));
}

export const crashSiteBounds = (site) => ({
  x0: Math.floor(site.x0 - 2), y0: Math.floor(site.y0 - 2),
  x1: Math.ceil(site.x1 + 2), y1: Math.ceil(site.y1 + 2),
});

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
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2;
      const id = `spill:${spill.id}:${i}`;
      addTarget(id, { id, x: spill.x + Math.cos(a) * (spill.r + 0.35), y: spill.y + Math.sin(a) * (spill.r + 0.35), sourceTruck: spill.sourceTruck ?? null });
    }
  }
  for (const z of markedZones) {
    if (onlyId && !onlyId.startsWith(`stack:${zoneMarkKey(z)}:`)) continue;
    const stack = stackAt(z);
    if (!stack) continue;
    const angle = stack.rots?.[0] ?? stack.a ?? 0;
    const hx = BOX_HALF_X + 0.18, hy = halfY(stack.pen?.[0]) + 0.18;
    const neighbours = g.zones.filter((other) => other !== z);
    const add = (id, x, y) => {
      const d = Math.hypot(x - stack.x, y - stack.y) || 1, standR = STACK_R + BOT_R + 0.5;
      addTarget(id, { id, x, y, sourceTruck: playerOf(stack.pen)?.id ?? null, stackCenter: { x: stack.x, y: stack.y }, approach: { x: stack.x + (x - stack.x) / d * standR, y: stack.y + (y - stack.y) / d * standR } });
    };
    for (let i = 0; i < 4; i++) {
      const sx = i & 1 ? 1 : -1, sy = i & 2 ? 1 : -1;
      const x = stack.x + sx * hx * Math.cos(angle) - sy * hy * Math.sin(angle);
      const y = stack.y + sx * hx * Math.sin(angle) + sy * hy * Math.cos(angle);
      const nearNeighbourCorner = neighbours.some((other) => {
        const e = zoneExt(other);
        return [-1, 1].some((dx) => [-1, 1].some((dy) =>
          Math.hypot(x - (other.x + dx * e.x), y - (other.y + dy * e.y)) < 0.5));
      });
      if (!nearNeighbourCorner) add(`stack:${zoneMarkKey(z)}:${i}`, x, y);
    }
  }
  for (const site of crashSites(g)) {
    const { x0, y0, x1, y1 } = crashSiteBounds(site);
    const points = [];
    const add = (edge, coordinate, x, y) => {
      points.push({ id: `crash:${site.id}:${edge}${coordinate}`, x, y });
    };
    for (let x = x0; x < x1; x++) add('top', x, x, y0);
    for (let y = y0; y < y1; y++) add('right', y, x1, y);
    for (let x = x1; x > x0; x--) add('bottom', x, x, y1);
    for (let y = y1; y > y0; y--) add('left', y, x0, y);
    points.forEach((point, lapIndex) => addTarget(point.id, { ...point, sourceTruck: site.sourceTruck, lapIndex, lapLength: points.length }));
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
    if (!pen || stack.roll || stack.fall) continue;
    const barrelId = `barrel:${pen.barrelId || ''}:${stack.x.toFixed(1)},${stack.y.toFixed(1)}`;
    if (pen.barrelPart === 'base' && pen.playerTouched && !pen.tip && !pen.loose
        && !doneZones.some((z) => stackAt(z) === stack)
        && (!onlyId || onlyId.startsWith(`${barrelId}:`))) {
      hazard(barrelId, stack.x, stack.y, stack.rots?.[0] ?? stack.a ?? 0, pen);
    }
  }
  const unique = [];
  for (const target of targets.values()) {
    if (tapedAreas.some((a) => target.x >= a.x0 && target.x <= a.x1 && target.y >= a.y0 && target.y <= a.y1)) continue;
    if (!unique.some((o) => Math.hypot(o.x - target.x, o.y - target.y) < 0.16)) unique.push(target);
  }
  return unique;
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

// The cone is spawned under the bot, so the bot drives to the reachable clear spot closest to the target and the cone appears there.
export function conePlacement(g, bot, target, areas = []) {
  const grid = buildGrid(g, 0.45, false, bot);
  const trucks = truckCircles(g);
  const path = plan(grid, bot, 80, (x, y, cost, bestScore) => {
    const score = Math.hypot(x - target.x, y - target.y) * 10 + cost * 0.02;
    if (score >= bestScore) return Infinity;
    return !inCompletedArea({ x, y }, areas) && clearOfTrucks({ x, y }, trucks)
      && clearConeSpot(g, { x, y }, null, trucks) ? score : Infinity;
  });
  const end = path.at(-1) || { x: bot.x, y: bot.y };
  if (bot.show !== 1) return null; // still in the hatch
  const clearLine = !g.walls.some((w) => sightHits(end, target, w.x + w.w / 2, w.y + w.h / 2, w.w / 2 + CONE_R, w.h / 2 + CONE_R));
  if (!clearOfTrucks(end, trucks) || !clearConeSpot(g, end) || !clearWorkingSpot(g, bot, end)) return null;
  return { goal: end, spot: end, misplaced: Math.hypot(end.x - target.x, end.y - target.y) >= 0.22 || !clearLine };
}

registerCommit('cone', (g, bot, s, phase) => {
  const d = s.data;
  if (phase === 'despawn') {
    const i = g.cones.findIndex((c) => c.id === d.id && Math.hypot(c.x - s.at.x, c.y - s.at.y) < 0.22);
    if (i >= 0) { bot.lastJobTruck = d.sourceTruck ?? null; g.cones.splice(i, 1); }
    return;
  }
  if (!clearConeSpot(g, s.at)) return;
  bot.lastJobTruck = d.sourceTruck ?? null;
  if (d.goalId?.startsWith('crash:')) bot.crashLap = { key: coneWorkKey({ id: d.goalId }), id: d.goalId };
  const old = d.old && g.cones.find((c) => c.id === d.old);
  if (old) old.retire = true;
  g.cones.push({ id: d.id, goalId: d.goalId, x: s.at.x, y: s.at.y, a: 0, tipped: false, squished: false,
    misplaced: d.misplaced, placedX: s.at.x, placedY: s.at.y, retryAt: d.misplaced ? g.clock + CONE_RETRY_SECS : 0 });
});

export function areaComplete(g, area, stackAt, doneZones, wonky) {
  const done = new Set(doneZones.map(zoneMarkKey));
  const zones = zonesInArea(g, area);
  return zones.length > 0 && zones.every((z) => {
    const s = stackAt(z);
    return done.has(zoneMarkKey(z)) && !!s && !wonky(s, z)
      && !s.pen?.some((p) => p?.crash > 0 && repairable(p));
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

function findConeJobs(g, bot, doneZones, stackAt) {
  const seen = new Set(g.inspector?.seen || []);
  const areas = completedAreas(g, doneZones);
  const targets = coneTargets(g, doneZones, stackAt, doneZones.filter((z) => seen.has(zoneMarkKey(z))))
    .filter((target) => !inCompletedArea(target, areas));
  const byId = new Map(targets.map((target) => [target.id, target]));
  const good = new Set();
  const accepted = new Set();
  for (const cone of g.cones) {
    const target = byId.get(cone.goalId);
    if (target && cone.misplaced && Math.hypot(cone.x - target.x, cone.y - target.y) < 0.22) cone.misplaced = false;
    const unmoved = cone.placedX == null || Math.hypot(cone.x - cone.placedX, cone.y - cone.placedY) < 0.22;
    if (target && !cone.retire && !cone.tipped && !cone.squished
      && ((cone.misplaced && unmoved) || Math.hypot(cone.x - target.x, cone.y - target.y) < 0.22)
      && !good.has(cone.goalId)) {
      good.add(cone.goalId);
      accepted.add(cone);
    }
  }

  const invalid = g.cones.filter((cone) => !accepted.has(cone) && !protectedCone(g, cone, areas));
  const missing = targets.filter((target) => !good.has(target.id));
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
  ].filter(safe);

  if (!jobs.some((job) => !skipped(g, bot, coneJobKey(job)))) {
    for (const cone of accepted) {
      if (!cone.misplaced || (cone.retryAt ?? 0) > g.clock) continue;
      const target = byId.get(cone.goalId);
      const job = { type: 'improve', item: target, cone, key: coneWorkKey(target), point: coneApproach(target) };
      if (safe(job)) jobs.push(job);
    }
  }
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

  const points = pool.map((job) => job.point);
  const distances = routeDistances(buildGrid(g, 0.45, false, bot), bot, points);
  let selected = pool[0], best = Infinity;
  pool.forEach((job, i) => {
    const point = points[i];
    const distance = Number.isFinite(distances[i])
      ? distances[i]
      : Math.hypot(point.x - bot.x, point.y - bot.y);
    if (distance < best) { best = distance; selected = job; }
  });
  return selected;
}

// ============================================================================
// 4. ABORT & WORK EXECUTION
// ============================================================================

function abortConeJob(g, bot, skipSecs = 0, task = bot.task) {
  if (skipSecs > 0 && task?.key) (bot.skip ||= {})[task.key] = g.clock + skipSecs;
  bot.task = null;
  bot.debugTask = null;
  if (bot.state === 'flee') bot.workKey = null;
  bot.carried = null;
}

function startConeJob(g, bot, selected, areas) {
  const placement = selected.type === 'retrieve' ? null : conePlacement(g, bot, selected.item, areas);
  if (selected.cone && (!placement
    || Math.hypot(placement.spot.x - selected.cone.x, placement.spot.y - selected.cone.y) < CONE_R * 2
    || Math.hypot(placement.spot.x - selected.item.x, placement.spot.y - selected.item.y)
      >= Math.hypot(selected.cone.x - selected.item.x, selected.cone.y - selected.item.y) - 0.22)) {
    selected.cone.retryAt = g.clock + CONE_RETRY_SECS;
    return false;
  }
  if ((!placement || inCompletedArea(placement.spot, areas)) && selected.type !== 'retrieve') {
    (bot.skip ||= {})[coneJobKey(selected)] = g.clock + SKIP_SECS;
    return false;
  }

  const goal = placement?.goal || selected.point;
  bot.workKey = selected.key;
  bot.task = {
    type: selected.type,
    key: coneJobKey(selected),
    id: selected.item.id,
    target: { x: selected.item.x, y: selected.item.y },
    goal: { x: goal.x, y: goal.y },
    old: selected.cone?.id || null,
    misplaced: placement?.misplaced,
    sourceTruck: selected.type === 'retrieve' ? selected.item.damageBy ?? null : selected.item.sourceTruck ?? null,
  };
  return true;
}

function stepConeWork(g, bot, doneZones, stackAt, task) {
  if (bot.task !== task || bot.state === 'flee') {
    abortConeJob(g, bot, 0, task);
    return;
  }
  if (bot.show !== 1 || bot.path.length || bot.routeLoiter) return;

  const distance = Math.hypot(bot.x - task.goal.x, bot.y - task.goal.y);
  if (distance >= (task.type === 'retrieve' ? 0.7 : 0.2)) {
    if (task.type === 'retrieve' && bot.repath <= REPLAN) abortConeJob(g, bot, SKIP_SECS, task);
    return;
  }

  const cone = task.type === 'retrieve' && g.cones.find((item) => item.id === task.id);
  const id = task.type === 'retrieve' ? cone?.goalId : task.id;
  const seen = new Set(g.inspector?.seen || []);
  const target = id && coneTargets(g, doneZones, stackAt, doneZones.filter((z) => seen.has(zoneMarkKey(z))), id)[0];
  const good = (item) => target && !item.retire && !item.tipped && !item.squished
    && ((item.misplaced && (item.placedX == null || Math.hypot(item.x - item.placedX, item.y - item.placedY) < 0.22))
      || Math.hypot(item.x - target.x, item.y - target.y) < 0.22);
  const firstGood = g.cones.find((item) => item.goalId === id && good(item));
  const areas = completedAreas(g, doneZones);
  const valid = task.type === 'retrieve'
    ? cone && !protectedCone(g, cone, areas) && Math.hypot(cone.x - task.target.x, cone.y - task.target.y) < 0.22 && firstGood !== cone
    : target && Math.hypot(target.x - task.target.x, target.y - task.target.y) < 0.22
      && !inCompletedArea(target, areas) && !inCompletedArea(task.goal, areas)
      && (task.type === 'improve' ? firstGood?.id === task.old : !firstGood);
  if (!valid) {
    abortConeJob(g, bot, 0, task);
    return;
  }

  bot.task = null;
  if (task.type === 'retrieve') {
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

export function stepConeBot(g, dt, doneZones, stackAt) {
  const bot = g.coneBot;
  if (!bot) return;
  if (bot.carried) bot.carried = null;
  const seq = bot.seq;
  if (seq?.commit === 'cone' && (seq.kind === 'spawn' && ['aim', 'wait', 'free'].includes(seq.phase)
      || seq.kind === 'despawn' && ['face', 'reverse'].includes(seq.phase))) {
    const areas = completedAreas(g, doneZones);
    const cone = seq.kind === 'despawn' && (g.cones || []).find((item) => item.id === seq.data.id);
    const seen = new Set(g.inspector?.seen || []);
    const target = seq.kind === 'spawn' && (seq.data.target || coneTargets(g, doneZones, stackAt,
      doneZones.filter((z) => seen.has(zoneMarkKey(z))), seq.data.goalId)[0]);
    if (cone && protectedCone(g, cone, areas)
        || seq.kind === 'spawn' && (inCompletedArea(seq.at, areas) || target && inCompletedArea(target, areas))) {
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
    abortConeJob(g, bot);
    stepWorker(g, bot, dt, false, null, null);
    return;
  }

  if (bot.task && !clearWorkingSpot(g, bot, bot.task.goal)) {
    abortConeJob(g, bot, bot.task.type === 'retrieve' ? SKIP_SECS : 0);
    bot.path = []; bot.passing = null; bot.repath = 0;
  }
  if (!bot.task) {
    const jobs = findConeJobs(g, bot, doneZones, stackAt);
    if (jobs.length && bot.show !== 1) {
      stepWorker(g, bot, dt, true, null, null);
      return;
    }

    const selected = pickConeJob(g, bot, jobs);
    if (!selected) {
      bot.workKey = null;
      bot.debugTask = null;
      stepWorker(g, bot, dt, false, null, null);
      return;
    }
    if (!startConeJob(g, bot, selected, completedAreas(g, doneZones))) {
      bot.debugTask = null;
      stepWorker(g, bot, dt, false, null, null);
      return;
    }
  }

  const task = bot.task;
  bot.debugTask = task.type === 'retrieve' ? 'retrieving cone' : 'placing cone';
  stepWorker(g, bot, dt, true, task.goal, task.key);
  stepConeWork(g, bot, doneZones, stackAt, task);
}
