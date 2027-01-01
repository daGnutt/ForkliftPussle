import { toWorld } from '../forklift.js';
import { rectPoly, sat } from '../geom.js';
import { BOT_R, CELL, SPEED, WORK_SPEED, MOVING_SPEED, botHome, zoneMarkKey, areaMarkKey, zonesInArea, truckCircles, circlesOf, botHeight, clearOfTrucks, beaconState, updateTracks, tapeDeploying } from './common.js';
import { currentInspection, currentAreaPhoto } from './inspector.js';
import { stepWorker } from './worker.js';
import { startSpawn, startDespawn, stepSeq, registerCommit } from './spawn.js';
import { buildGrid, routeDistance, plan, cellOf, skipped, SKIP_SECS, requestRouteTicket } from './nav.js';
import { LEVEL_H } from '../geom.js';
import { addBotShape, addLightbar, addTrackTreads } from './mesh.js';
import { beaconColor, beaconPulse, proximityBeaconOn, stepGreetPause } from './state.js';
import { playerOf } from './companion.js';
import { shiftBump } from '../shiftreport.js';

// ============================================================================
// 1. CONSTANTS & FACTORY
// ============================================================================

export function makeTapeBot(g) {
  if (!g.hatch) return null;
  const home = botHome(g.hatch);
  return { x: home.x, y: home.y, a: g.hatch.a, show: 0, mode: 'hidden', state: 'loiter', task: null, path: [], repath: 0 };
}

// ============================================================================
// 2. SHAPE & MESH
// ============================================================================

export { tapeDeploying };

export function tapeBotShape(bot, beacon = null, lit = true) {
  if (!bot || bot.show <= 0) return null;
  const cuboids = [];

  // Paired lower runners form the tracked base.
  cuboids.push(
    [0, -0.16, 0.28, 0.04, 0.03, 0.18, '#303538'],
    [0, 0.16, 0.28, 0.04, 0.03, 0.18, '#303538'],
  );
  for (const side of [-1, 1]) addTrackTreads(cuboids, bot, side, 0.16, 0.28, 0.04, 0.18);

  // Upright white housing, yellow side rails, and dark rear panel.
  cuboids.push(
    [0, 0, 0.21, 0.15, 0.12, 1.12, '#e8eae6'],
    [0, -0.15, 0.20, 0.012, 0.14, 1.1, '#e3b82a'],
    [0, 0.15, 0.20, 0.012, 0.14, 1.1, '#e3b82a'],
    [-0.215, 0, 0.012, 0.13, 0.17, 1.0, '#363b3e'],
  );

  // Bot head, face and antenna
  cuboids.push(
    [0, 0, 0.16, 0.14, 1.12, 1.35, '#e8eae6'],
    [0.16, 0, 0.02, 0.13, 1.16, 1.31, '#172126'],
    [0.182, 0, 0.005, 0.07, 1.22, 1.25, '#42d8f4', true],
    [-0.08, -0.12, 0.012, 0.012, 1.32, 1.55, '#343b3e'],
    [-0.08, 0.12, 0.012, 0.012, 1.32, 1.55, '#343b3e'],
  );

  const lenses = addLightbar(cuboids, { u: 0.02, hl: 0.055, hw: 0.14, midHw: 0.022, z0: 1.35, z1: 1.43, body: '#e8eae6' }, beacon, lit);
  const open = tapeDeploying(bot);
  // The paired tape guides fold inward except while the bot is drawing tape.
  for (const side of [-1, 1]) {
    cuboids.push([
      open ? -0.3 : -0.23,
      side * (open ? 0.18 : 0.065),
      0.025,
      open ? 0.12 : 0.065,
      0.17,
      1.0,
      '#d6d9d5',
      false,
      { angleOffset: open ? side * 0.6 : 0 },
    ]);
  }
  return { cuboids, wheels: [], lenses };
}

export function addTapeBotMeshes(om, tm, g, beaconKeys) {
  for (const [a, b] of tapeLines(g)) {
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy), n = Math.ceil(len / 0.22);
    for (let i = 0; i < n; i++) {
      const u = (i + 0.5) / n;
      om.cuboid(a.x + dx * u, a.y + dy * u, Math.atan2(dy, dx), len / n / 2, 0.015, LEVEL_H - 0.05, LEVEL_H + 0.05, i % 2 ? '#202327' : '#e8be26');
    }
  }
  for (const [tapeIndex, t] of (g.tapes || []).entries()) {
    const corners = tapeCorners(t);
    const posts = [];
    for (const [i, p] of corners.entries()) {
      if (!t.posts || t.posts[i]) posts.push([p, JSON.stringify(['tape', t.key ?? tapeIndex, 'corner', i])]);
    }
    for (const [i, route] of (t.detours || []).entries()) for (const p of route?.points || []) {
      if (p.present) posts.push([p, JSON.stringify(['tape', t.key ?? tapeIndex, 'detour', i, p.x, p.y])]);
    }
    for (const [p, key] of posts) {
      const on = proximityBeaconOn(g, p, key, beaconKeys);
      om.cylinder(p.x, p.y, 0, 0.04, 0.12, '#525b5e', 8);
      om.cylinder(p.x, p.y, 0.04, 1.5 * LEVEL_H, 0.035, '#737e80', 8);
      om.cylinder(p.x, p.y, 1.5 * LEVEL_H - 0.08, 1.5 * LEVEL_H + 0.04, 0.065, beaconColor('#78e5f4', on), 8, 0, { emissive: on });
    }
  }
  addBotShape(om, g.tapeBot, g.hatch, tapeBotShape(g.tapeBot, beaconState(g.tapeBot, undefined, g.clock), beaconPulse(g)), tm);
}

// ============================================================================
// 3. JOB LOGIC
// ============================================================================

export function tapeCorners(t) {
  const walls = t.wallSides || [];
  const x0 = walls[3] == null ? t.x - 0.3 : walls[3] + 0.08;
  const x1 = walls[1] == null ? t.x + t.w + 0.3 : walls[1] - 0.08;
  const y0 = walls[0] == null ? t.y - 0.3 : walls[0] + 0.08;
  const y1 = walls[2] == null ? t.y + t.h + 0.3 : walls[2] - 0.08;
  const corners = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
  return corners.map((p, i) => t.postPoints?.[i] || p);
}

export function tapeSegment(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
  return len < 1e-6 ? null : rectPoly((a.x + b.x) / 2, (a.y + b.y) / 2, len / 2, 0.025, Math.atan2(dy, dx));
}

export function tapeWallSides(g, t) {
  const sides = [null, null, null, null], clearance = 0.45;
  const set = (i, face, gap) => {
    if (gap < 0 || gap >= clearance) return;
    if (sides[i] === null || (i === 0 || i === 3 ? face > sides[i] : face < sides[i])) sides[i] = face;
  };
  for (const w of g.walls) {
    if (w.x < t.x + t.w && w.x + w.w > t.x) {
      set(0, w.y + w.h, t.y - w.y - w.h);
      set(2, w.y, w.y - t.y - t.h);
    }
    if (w.y < t.y + t.h && w.y + w.h > t.y) {
      set(1, w.x, w.x - t.x - t.w);
      set(3, w.x + w.w, t.x - w.x - w.w);
    }
  }
  return sides;
}

export function initTape(t, g) {
  if (!Array.isArray(t.posts)) t.posts = [true, true, true, true];
  if (!Array.isArray(t.postBorn)) t.postBorn = [null, null, null, null]; // install clock per corner post (firework age order)
  if (!Array.isArray(t.edges)) t.edges = Array(4).fill(!t.broken);
  t.postRevision ??= 0;
  t.wallSides = tapeWallSides(g, t);
  for (let i = 0; i < 4; i++) if (t.wallSides[i] !== null) t.edges[i] = false;
}

// The band must stay on the perimeter: a detour segment cutting through the
// area interior (inset past wall-hugging edges, which sit at most 0.08 inside)
// is never acceptable, however the bot happened to walk while drawing.
const INTERIOR_INSET = 0.12;
const interiorPoly = (t) => rectPoly(t.x + t.w / 2, t.y + t.h / 2,
  Math.max(0.01, t.w / 2 - INTERIOR_INSET), Math.max(0.01, t.h / 2 - INTERIOR_INSET));
export const tapeCrossesInterior = (t, a, b) => {
  const poly = tapeSegment(a, b);
  return !!poly && sat(poly, interiorPoly(t));
};
const pointInInterior = (t, p) => p.x > t.x + INTERIOR_INSET && p.x < t.x + t.w - INTERIOR_INSET
  && p.y > t.y + INTERIOR_INSET && p.y < t.y + t.h - INTERIOR_INSET;
export function tapeDetourCrossesInterior(t, edge) {
  const route = t.detours?.[edge];
  if (!route?.points?.some((p) => p.present)) return false;
  return edgeSegments(t, edge).some((segment) => tapeCrossesInterior(t, segment.a, segment.b));
}
export const tapeComplete = (t) => t.posts.every(Boolean)
  && t.edges.every((edge, i) => (edge && !tapeDetourCrossesInterior(t, i)) || t.wallSides[i] !== null);
const postChanged = (t) => { t.postRevision = (t.postRevision || 0) + 1; };
export const touching = (poly, shapes) => poly && shapes.some((shape) => sat(poly, shape));
export const POST_R = 0.08;
export const postPoly = (p) => rectPoly(p.x, p.y, POST_R, POST_R);
const obstructedTape = (g, poly, shapes) => touching(poly, shapes) || poly && g.walls.some((w) =>
  sat(poly, rectPoly(w.x + w.w / 2, w.y + w.h / 2, w.w / 2, w.h / 2)));

function edgeSegments(t, edge) {
  const corners = tapeCorners(t), route = t.detours?.[edge];
  if (!route) return [{ a: corners[edge], b: corners[(edge + 1) % 4], on: t.edges ? !!t.edges[edge] : !t.broken, index: 0 }];
  const points = [corners[route.from], ...route.points, corners[(route.from === edge ? edge + 1 : edge) % 4]];
  return points.slice(1).map((b, i) => ({
    a: points[i], b, on: i < route.points.length ? route.points[i].link : route.endLink, index: i,
  }));
}

function drawAnchor(t, job) {
  return t.detours?.[job.edge]?.points.at(-1) || tapeCorners(t)[job.from];
}

function nearestReachable(g, grid, bot, target) {
  if (!requestRouteTicket(g, bot)) return undefined;
  const route = plan(grid, bot, 80, (x, y, cost) => Math.hypot(x - target.x, y - target.y) * 10 + cost * 0.02,
    { ...target, radius: 0.5, maxNodes: 1500 });
  if (route.length) return route.at(-1);
  const { i, j } = cellOf(grid, bot), id = j * grid.nx + i;
  return grid.blocked[id] ? null : { x: (i + 0.5) * CELL, y: (j + 0.5) * CELL };
}

function recordTapeBreak(g, kind, a, b) {
  const events = g.tapeBreaks ||= [];
  events.push({ n: g.tapeBreakSeq = (g.tapeBreakSeq || 0) + 1, t: g.clock, kind,
    a: { x: a.x, y: a.y }, ...(b && { b: { x: b.x, y: b.y } }) });
  if (events.length > 96) events.shift();
}

// Cut the tape being drawn: break event along the trailing segment, job back
// to its start post, edge skipped for 10 s. Used when a shape crosses the
// trailing tape, when its anchor post goes, when the drawing bot itself is
// run over (contact, not mere approach -- approach never makes it flee), and
// before it explodes, so the tape visibly breaks instead of vanishing.
export function breakTrailingTape(g, sourceTruck = null) {
  const bot = g.tapeBot, job = bot?.tapeJob;
  const tape = job?.phase === 'draw' && (g.tapes || []).find((q) => q.key === job.key);
  if (!tape) return false;
  const trailing = trailingTape(g);
  if (trailing) recordTapeBreak(g, 'tape', trailing[0], trailing[1]);
  if (sourceTruck != null) tape.sourceTruck = sourceTruck;
  job.phase = 'start';
  if (job.edge != null) (bot.skip ||= {})[`${job.key}:draw:${job.edge}`] = g.clock + 10;
  return true;
}

// Tape and posts are deliberately breakable rather than solid obstacles.
export function stepTapeCollisions(g, shapes, sources = []) {
  if (g.tapeBreaks?.length) g.tapeBreaks = g.tapeBreaks.filter((event) => g.clock - event.t < 1);
  const record = (kind, a, b) => recordTapeBreak(g, kind, a, b);
  // Broadphase: most tape is nowhere near the truck, so skip whole zones
  // whose bounds (posts and detours included) miss every truck shape.
  const shapeBounds = shapes.map((shape) => ({
    x0: Math.min(...shape.map((p) => p.x)), x1: Math.max(...shape.map((p) => p.x)),
    y0: Math.min(...shape.map((p) => p.y)), y1: Math.max(...shape.map((p) => p.y)),
  }));
  for (const t of g.tapes || []) {
    initTape(t, g);
    const corners = tapeCorners(t);
    const pts = [...corners, ...(t.detours || []).flatMap((r) => r?.points || [])];
    const tb = {
      x0: Math.min(...pts.map((p) => p.x)) - 0.1, x1: Math.max(...pts.map((p) => p.x)) + 0.1,
      y0: Math.min(...pts.map((p) => p.y)) - 0.1, y1: Math.max(...pts.map((p) => p.y)) + 0.1,
    };
    const nearIndex = shapeBounds.flatMap((b, i) =>
      b.x0 <= tb.x1 && b.x1 >= tb.x0 && b.y0 <= tb.y1 && b.y1 >= tb.y0 ? [i] : []);
    if (!nearIndex.length) continue;
    const nearShapes = nearIndex.map((i) => shapes[i]);
    const breakSegment = (edge, segment) => {
      if (!segment.on) return;
      record('tape', segment.a, segment.b);
      const route = t.detours?.[edge];
      if (route) {
        if (segment.index < route.points.length) route.points[segment.index].link = false;
        else route.endLink = false;
      }
      t.edges[edge] = false;
    };
    const breakAt = (p) => {
      for (let edge = 0; edge < 4; edge++) for (const segment of edgeSegments(t, edge)) {
        if (Math.hypot(segment.a.x - p.x, segment.a.y - p.y) < 1e-6
            || Math.hypot(segment.b.x - p.x, segment.b.y - p.y) < 1e-6) breakSegment(edge, segment);
      }
    };
    for (let i = 0; i < 4; i++) {
      const hit = t.posts[i] && nearShapes.findIndex((shape) => sat(postPoly(corners[i]), shape));
      if (hit !== false && hit >= 0) {
        t.sourceTruck = sources[nearIndex[hit]] ?? null;
        record('post', corners[i]);
        t.posts[i] = false;
        if (t.postBorn) t.postBorn[i] = null;
        postChanged(t);
        if (t.postPoints?.[i]) (t.recheckPosts ||= [false, false, false, false])[i] = true;
        breakAt(corners[i]);
      }
    }
    for (const route of t.detours || []) for (const p of route?.points || []) {
      const hit = p.present && nearShapes.findIndex((shape) => sat(postPoly(p), shape));
      if (hit !== false && hit >= 0) {
        t.sourceTruck = sources[nearIndex[hit]] ?? null;
        record('post', p);
        p.present = false; p.born = null;
        postChanged(t);
        breakAt(p);
      }
    }
    for (let edge = 0; edge < 4; edge++) for (const segment of edgeSegments(t, edge)) {
      const poly = segment.on && tapeSegment(segment.a, segment.b);
      const hit = poly ? nearShapes.findIndex((shape) => sat(poly, shape)) : -1;
      if (hit !== false && hit >= 0) { t.sourceTruck = sources[nearIndex[hit]] ?? null; breakSegment(edge, segment); }
    }
    t.broken = !tapeComplete(t);
  }
  const bot = g.tapeBot, job = bot?.tapeJob;
  const t = job && g.tapes.find((q) => q.key === job.key);
  if (job?.phase === 'draw' && t) {
    // Run over while drawing: same contact definition as the run-over
    // statistic (moving truck body circles overlapping the bot). The tape
    // cuts here; with the job back at 'start' the bot is no longer working
    // and flees on its next step. Faster than the impact threshold it
    // explodes instead (stepBotImpacts cuts the tape first there).
    const contact = bot.show === 1 && !bot.floorTile && (g.trucks || []).find((truck) => !truck.gone
      && Math.abs(truck.fl.speed) > MOVING_SPEED
      && circlesOf(truck, botHeight(g, bot)).some((c) => Math.hypot(bot.x - c.x, bot.y - c.y) < c.r + BOT_R));
    if (contact) breakTrailingTape(g, contact.id);
    else {
      const end = toWorld(bot, -0.25, 0);
      const anchor = drawAnchor(t, job);
      if (!t.posts[job.from] || anchor.present === false || touching(tapeSegment(anchor, end), shapes))
        breakTrailingTape(g);
    }
  }
}

export function trailingTape(g) {
  const b = g.tapeBot, job = b?.tapeJob;
  const t = tapeDeploying(b) && (g.tapes || []).find((q) => q.key === job.key);
  const anchor = t && drawAnchor(t, job);
  return t && t.posts?.[job.from] && anchor.present !== false ? [anchor, toWorld(b, -0.25, 0)] : null;
}

export function tapeLines(g) {
  const lines = [];
  for (const t of g.tapes || []) {
    for (let i = 0; i < 4; i++) for (const segment of edgeSegments(t, i)) {
      if (segment.on) lines.push([segment.a, segment.b]);
    }
  }
  const trailing = trailingTape(g);
  if (trailing) lines.push(trailing);
  return lines;
}

function tapeAction(g, area, tape, doneZones, stackAt) {
  const done = new Set(doneZones.map(zoneMarkKey)), zones = zonesInArea(g, area);
  const valid = zones.length > 0 && zones.every((z) => done.has(zoneMarkKey(z)) && stackAt(z));
  const reports = valid ? zones.map((z) => currentInspection(g, z, stackAt(z))) : [];
  if (tape && (!valid || reports.some((p) => p?.ok === false))) return 'remove';
  if (valid && reports.every((p) => p?.ok === true)) {
    if (tape?.broken) return 'repair';
    if (!tape) return 'install';
  }
  return null;
}

function findTapeJobs(g, bot, doneZones, stackAt) {
  const liveAreas = new Map(g.areas.map((area) => [areaMarkKey(area), area]));
  g.tapes = g.tapes.filter((tape) => liveAreas.has(tape.key));
  for (const tape of g.tapes) initTape(tape, g);

  const jobs = [];
  const trucks = truckCircles(g);
  for (const [key, area] of liveAreas) {
    const point = { x: area.x + area.w / 2, y: area.y + area.h / 2 };
    if (!clearOfTrucks(point, trucks) && !(bot.tapeJob?.key === key && tapeDeploying(bot))) continue;
    const tape = g.tapes.find((item) => item.key === key);
    // A finished edge whose detour cuts through the area is broken, not done:
    // its bend posts are stale and the edge gets collected and redrawn.
    if (tape && tape.detours?.some((route, edge) => tapeDetourCrossesInterior(tape, edge))) tape.broken = true;
    const action = tapeAction(g, area, tape, doneZones, stackAt);
    const stale = tape?.detours?.flatMap((route, edge) => {
      if (!route || (action !== 'remove' && ((tape.edges[edge] && !tapeDetourCrossesInterior(tape, edge))
          || bot.tapeJob?.key === key && bot.tapeJob.edge === edge && bot.tapeJob.phase === 'draw'))) return [];
      return route.points.flatMap((p, index) => p.present ? [{ edge, index }] : []);
    }) || [];
    const available = stale.length
      ? stale.some(({ edge, index }) => !skipped(g, bot, `${key}:bend:${edge}:${index}`))
      : !tape || (action === 'remove'
      ? !tape.posts.some(Boolean) || tape.posts.some((value, i) => value && !skipped(g, bot, `remove:${key}:${i}`))
      : tape.edges.some((value, i) => !value && tape.wallSides[i] === null && !skipped(g, bot, `${key}:draw:${i}`))
        || tape.posts.some((value, i) => !value && !skipped(g, bot, `${key}:post:${i}`)));
    if (action && available) {
      const pens = zonesInArea(g, area).flatMap((zone) => stackAt(zone)?.pen || []);
      jobs.push({ key, area, action, sourceTruck: tape ? tape.sourceTruck ?? null : playerOf(pens)?.id ?? null });
    }
  }
  return jobs;
}

function pickTapeJob(g, bot, jobs) {
  const currentKey = bot.workKey || bot.tapeJob?.key;
  const current = jobs.find((job) => job.key === currentKey);
  if (current) return current;

  let grid, best = null;
  for (const job of jobs) {
    const point = { x: job.area.x + job.area.w / 2, y: job.area.y + job.area.h / 2 };
    const found = routeDistance(grid ||= buildGrid(g, 0.45, true, bot), bot, point);
    const distance = Number.isFinite(found) ? found : Math.hypot(point.x - bot.x, point.y - bot.y);
    if (!best || distance < best.distance) best = { job, distance };
  }
  return best?.job || null;
}

function startTapeTask(g, bot, job) {
  let tape = g.tapes.find((item) => item.key === job.key);
  if (tape?.detours) {
    let pending = false;
    for (let edge = 0; edge < 4; edge++) {
      const route = tape.detours[edge];
      if (!route || (job.action !== 'remove' && ((tape.edges[edge] && !tapeDetourCrossesInterior(tape, edge))
          || bot.tapeJob?.key === job.key && bot.tapeJob.edge === edge && bot.tapeJob.phase === 'draw'))) continue;
      if (!route.points.some((p) => p.present)) { tape.detours[edge] = null; continue; }
      pending = true;
      const index = route.points.findIndex((p, i) => p.present && !skipped(g, bot, `${job.key}:bend:${edge}:${i}`));
      if (index < 0) continue;
      const corner = route.points[index], dx = corner.x - (tape.x + tape.w / 2), dy = corner.y - (tape.y + tape.h / 2);
      const dist = Math.hypot(dx, dy) || 1;
      const limit = (v, max) => Math.max(BOT_R + 0.1, Math.min(max - BOT_R - 0.1, v));
      const goal = { x: limit(corner.x + dx / dist * 0.55, g.w), y: limit(corner.y + dy / dist * 0.55, g.h) };
      bot.tapeJob = { key: job.key, phase: 'remove-bend', edge, index };
      bot.task = { type: 'remove-bend', key: `${job.key}:bend:${edge}:${index}`, areaKey: job.key,
        edge, index, goal, corner: { x: corner.x, y: corner.y }, exists: true, sourceTruck: job.sourceTruck };
      return true;
    }
    if (pending) { bot.tapeJob = null; return false; }
  }
  if (tape && job.action === 'repair' && tape.recheckPosts) {
    for (let i = 0; i < 4; i++) if (tape.recheckPosts[i] && !tape.posts[i]) {
      if (tape.postPoints) tape.postPoints[i] = null;
      tape.recheckPosts[i] = false;
    }
  }
  if (job.action === 'remove') {
    const active = bot.tapeJob;
    const post = active?.phase === 'remove' && active.key === job.key && tape.posts[active.from]
      && !skipped(g, bot, `remove:${job.key}:${active.from}`)
      ? active.from : tape.posts.findIndex((value, i) => value && !skipped(g, bot, `remove:${job.key}:${i}`));
    if (post < 0) {
      if (!tape.posts.some(Boolean)) g.tapes = g.tapes.filter((item) => item !== tape);
      bot.tapeJob = null;
      return false;
    }
    bot.tapeJob = { key: job.key, edge: null, from: post, to: post, phase: 'remove' };
    const corners = tapeCorners(tape), corner = corners[post];
    const dx = corner.x - (tape.x + tape.w / 2), dy = corner.y - (tape.y + tape.h / 2), dist = Math.hypot(dx, dy) || 1;
    const goal = {
      x: Math.max(BOT_R + 0.1, Math.min(g.w - BOT_R - 0.1, corner.x + dx / dist * 0.55)),
      y: Math.max(BOT_R + 0.1, Math.min(g.h - BOT_R - 0.1, corner.y + dy / dist * 0.55)),
    };
    bot.task = { type: 'remove', key: `remove:${job.key}:${post}`, areaKey: job.key, id: post, goal, corner: { ...corner }, exists: true, sourceTruck: job.sourceTruck };
    return true;
  }

  if (!tape) {
    tape = { key: job.key, color: job.area.color, x: job.area.x, y: job.area.y, w: job.area.w, h: job.area.h,
      sig: '', broken: true, posts: [false, false, false, false], edges: [false, false, false, false], sourceTruck: job.sourceTruck }; // sig is retained for save compatibility
    initTape(tape, g);
    g.tapes.push(tape);
  }
  const corners = tapeCorners(tape);
  let active = bot.tapeJob;
  if (!active || active.key !== job.key || (active.edge != null && (tape.edges[active.edge]
      || tape.wallSides[active.edge] !== null
      || skipped(g, bot, `${job.key}:draw:${active.edge}`)))) {
    const edge = tape.edges.findIndex((value, i) => !value && tape.wallSides[i] === null
      && !skipped(g, bot, `${job.key}:draw:${i}`));
    if (edge < 0) {
      const post = tape.posts.findIndex((value, i) => !value && !skipped(g, bot, `${job.key}:post:${i}`));
      if (post < 0) { tape.broken = !tapeComplete(tape); bot.tapeJob = null; return false; }
      active = bot.tapeJob = { key: job.key, edge: null, from: post, to: post, phase: 'post' };
    } else {
      const from = tape.posts[edge] ? edge : tape.posts[(edge + 1) % 4] ? (edge + 1) % 4 : edge;
      const to = from === edge ? (edge + 1) % 4 : edge;
      active = bot.tapeJob = { key: job.key, edge, from, to, phase: 'start' };
    }
  }
  const index = active.phase === 'start' || active.phase === 'post' ? active.from : active.to;
  const corner = corners[index];
  const exists = tape.posts[index];
  const limit = (value, max) => Math.max(BOT_R + 0.1, Math.min(max - BOT_R - 0.1, value));
  const goal = { x: limit(corner.x, g.w), y: limit(corner.y, g.h) };
  bot.task = { type: active.phase, key: `${job.key}:${active.phase}:${index}`, areaKey: job.key,
    skipKey: active.edge == null ? `${job.key}:post:${index}` : `${job.key}:draw:${active.edge}`,
    action: job.action, id: index, goal, corner: { ...corner }, exists, from: active.from, to: active.to, edge: active.edge, sourceTruck: job.sourceTruck };
  return true;
}

// Posts are spawned and removed by the bot itself (see spawn.js); this applies the result to the tape.
registerCommit('post', (g, bot, s, phase) => {
  const d = s.data, tape = g.tapes.find((t) => t.key === d.key);
  if (!tape) return;
  bot.lastJobTruck = d.sourceTruck ?? null;
  bot.lastJobType = d.mode?.startsWith('remove') || phase === 'despawn' ? 'remove' : 'draw';
  if (d.mode === 'bend') {
    const routes = tape.detours ||= [null, null, null, null];
    const route = routes[d.edge] ||= { from: d.from, points: [], endLink: false };
    route.points.push({ x: s.at.x, y: s.at.y, present: true, link: true, born: g.clock });
    shiftBump(g, 'tapeDetours');
    postChanged(tape);
    bot.path = []; bot.planKey = null; bot.repath = 0;
    return;
  }
  if (d.mode === 'remove-bend') {
    const route = tape.detours?.[d.edge], point = route?.points[d.index];
    if (!point) return;
    point.present = false; point.link = false; point.born = null;
    shiftBump(g, 'tapeHeals');
    postChanged(tape);
    if (route.points[d.index + 1]) route.points[d.index + 1].link = false;
    else route.endLink = false;
    tape.edges[d.edge] = false; tape.broken = true;
    bot.tapeJob = null;
    return;
  }
  if (phase === 'despawn') {
    tape.posts[d.from] = false;
    if (tape.postBorn) tape.postBorn[d.from] = null;
    postChanged(tape);
    tape.edges[d.from] = false;
    tape.edges[(d.from + 3) % 4] = false;
    tape.broken = !tapeComplete(tape);
    bot.tapeJob = null;
    if (!tape.posts.some(Boolean)) g.tapes = g.tapes.filter((t) => t !== tape);
    return;
  }
  if (d.mode === 'start') {
    tape.posts[d.from] = true;
    (tape.postBorn ||= [null, null, null, null])[d.from] = g.clock;
    postChanged(tape);
    if (bot.tapeJob?.key === d.key) bot.tapeJob.phase = 'draw';
    return;
  }
  tape.posts[d.mode === 'end' ? d.to : d.from] = true;
  (tape.postBorn ||= [null, null, null, null])[d.mode === 'end' ? d.to : d.from] = g.clock;
  postChanged(tape);
  if (d.mode === 'end') {
    tape.edges[d.edge] = true;
    if (tape.detours?.[d.edge]) tape.detours[d.edge].endLink = true;
  }
  tape.broken = !tapeComplete(tape);
  bot.tapeJob = null;
});

// ============================================================================
// 4. ABORT & WORK EXECUTION
// ============================================================================

function abortTapeJob(bot) {
  bot.task = null;
  bot.tapeJob = null;
  bot.debugTask = null;
}

function stepTapeWork(g, bot, dt, doneZones, stackAt, shapes, grid) {
  const task = bot.task, goal = task.goal;
  if (bot.routeLoiter) { stepWorker(g, bot, dt, true, goal, task.key); return; }
  const distance = Math.hypot(bot.x - goal.x, bot.y - goal.y);
  // Heading door-to-door through other rooms moves away from the goal first;
  // that is progress, not blockage, so do not skip the task mid-detour.
  if (bot.viaDoor && Math.hypot(bot.x - bot.viaDoor.x, bot.y - bot.viaDoor.y) > 0.6) task.blocked = 0;
  else if (distance > 0.2 && distance < (task.bestDist ?? Infinity) - 0.02) {
    task.bestDist = distance; task.blocked = 0;
  } else if (distance > 0.2) task.blocked = (task.blocked || 0) + dt;
  else task.blocked = 0;
  const onTurn = task.type === 'draw' ? (p) => {
    const tape = g.tapes.find((t) => t.key === task.areaKey), job = bot.tapeJob;
    if (!tape || !job || Math.hypot(p.x - drawAnchor(tape, job).x, p.y - drawAnchor(tape, job).y) < 0.08) return false;
    if (pointInInterior(tape, p) || tapeCrossesInterior(tape, drawAnchor(tape, job), p)
        || touching(postPoly(p), shapes) || obstructedTape(g, tapeSegment(drawAnchor(tape, job), p), shapes)) {
      (bot.skip ||= {})[task.skipKey] = g.clock + SKIP_SECS;
      abortTapeJob(bot);
      bot.path = []; bot.planKey = null; bot.repath = 0;
      return true;
    }
    startSpawn(bot, { at: p, size: POST_R * 2, commit: 'post', speed: WORK_SPEED,
      data: { key: task.areaKey, mode: 'bend', from: task.from, edge: task.edge, sourceTruck: task.sourceTruck } });
    const next = bot.path[0] || goal;
    if (Math.hypot(next.x - p.x, next.y - p.y) > 0.5) bot.seq.heading = Math.atan2(next.y - p.y, next.x - p.x);
    return true;
  } : null;
  stepWorker(g, bot, dt, true, goal, task.key, SPEED, null, null, onTurn);
  if (bot.seq) return;
  if (tapeDeploying(bot) && bot.waiting) { task.blocked = 0; return; }
  if (bot.routeLoiter) return;
  if (bot.task !== task || bot.state === 'flee') {
    if (!bot.task || bot.state === 'flee') abortTapeJob(bot);
    return;
  }
  if (task.blocked > 3 && !bot.passing && !(bot.blockWait > 0)) {
    if (task.exists) {
      (bot.skip ||= {})[task.skipKey ?? task.key] = g.clock + SKIP_SECS;
      abortTapeJob(bot);
      bot.path = []; bot.planKey = null; bot.repath = 0;
      return;
    }
    const safe = nearestReachable(g, grid(), bot, goal);
    if (safe === undefined) return;
    const tape = g.tapes.find((t) => t.key === task.areaKey);
    // The capped search can end far from the corner on large maps; only
    // settle for a spot actually beside it, never plant the post elsewhere.
    if (safe && tape && Math.hypot(safe.x - goal.x, safe.y - goal.y) <= 1) {
      bot.task = null;
      const points = tape.postPoints ||= [null, null, null, null], old = points[task.id];
      points[task.id] = safe;
      if (!old || Math.hypot(old.x - safe.x, old.y - safe.y) > 1e-6) postChanged(tape);
      bot.path = []; bot.planKey = null; bot.repath = 0;
      return;
    }
    (bot.skip ||= {})[task.skipKey ?? task.key] = g.clock + SKIP_SECS;
    abortTapeJob(bot);
    bot.path = []; bot.planKey = null; bot.repath = 0;
    return;
  }
  // Something (e.g. a cone) can keep the bot off a corner; after standing still for a second it settles for a spot beside it.
  const still = bot.still?.x === bot.x && bot.still?.y === bot.y ? bot.still.t + dt : 0;
  bot.still = { x: bot.x, y: bot.y, t: still };
  const reach = task.exists ? 0.35 : still > 1 ? 0.75 : 0.2;
  if (bot.show !== 1 || Math.hypot(bot.x - goal.x, bot.y - goal.y) >= reach || bot.path.length) return;
  const tape = g.tapes.find((t) => t.key === task.areaKey), area = g.areas.find((a) => areaMarkKey(a) === task.areaKey);
  const action = area && tapeAction(g, area, tape, doneZones, stackAt);
  const corner = task.type === 'remove-bend' ? tape?.detours?.[task.edge]?.points[task.index] : tape && tapeCorners(tape)[task.id];
  if (!tape || !area || !corner || Math.hypot(corner.x - task.corner.x, corner.y - task.corner.y) >= 0.22
      || (task.type === 'remove-bend' ? !corner.present || !['remove', 'repair'].includes(action)
        : task.type === 'remove' ? action !== 'remove' || !tape.posts[task.id]
        : !['install', 'repair'].includes(action) || tape.posts[task.id] !== task.exists
          || bot.tapeJob?.phase !== task.type || (task.edge != null && (tape.edges[task.edge] || tape.wallSides[task.edge] !== null || skipped(g, bot, `${task.areaKey}:draw:${task.edge}`))))) {
    abortTapeJob(bot);
    return;
  }
  if (touching(postPoly(task.corner), shapes)) return;
  if (task.type === 'remove' || task.type === 'remove-bend') {
    bot.task = null;
    startDespawn(bot, { commit: 'post', data: { key: task.areaKey, from: task.id, mode: task.type,
      edge: task.edge, index: task.index, sourceTruck: task.sourceTruck }, at: task.corner });
    return;
  }
  const spawn = (mode) => startSpawn(bot, { at: task.corner, size: POST_R * 2, commit: 'post', speed: tapeDeploying(bot) ? WORK_SPEED : SPEED,
    data: { key: task.areaKey, mode, from: task.from, to: task.to, edge: task.edge, sourceTruck: task.sourceTruck } });
  if (task.type === 'post') { bot.task = null; spawn('post'); }
  else if (task.type === 'start') { bot.task = null; if (task.exists) bot.tapeJob.phase = 'draw'; else spawn('start'); }
  else if (tape.posts[task.from]) {
    if (tapeCrossesInterior(tape, drawAnchor(tape, bot.tapeJob), corner)
        || obstructedTape(g, tapeSegment(drawAnchor(tape, bot.tapeJob), corner), shapes)) {
      (bot.skip ||= {})[task.skipKey] = g.clock + SKIP_SECS;
      abortTapeJob(bot);
      return;
    }
    bot.task = null;
    if (!task.exists) spawn('end');
    else {
      bot.lastJobTruck = task.sourceTruck ?? null; bot.lastJobType = 'draw';
      tape.edges[task.edge] = true;
      if (tape.detours?.[task.edge]) tape.detours[task.edge].endLink = true;
      tape.broken = !tapeComplete(tape);
      bot.tapeJob = null;
    }
  }
}

// ============================================================================
// 5. TAPE-POST FIREWORKS
// ============================================================================

// When every area is taped complete and currently photographed, the tape
// posts celebrate: one firework per post in three rounds, oldest post
// first in every round, ten launches a second (three per post in total).
// The initial show is latched once per level; its queue snapshots post
// positions, so a post broken mid-show still gets its rounds. Once the
// level is solved but no truck is parked yet, the show continues at five
// launches a second until parking: shuffle bags in which every live post
// fires exactly once, re-snapshotted per bag so broken posts drop out.
// A gate keeps any post from repeating until at least three other
// fireworks have launched (repeat distance four), repaired across bag
// boundaries and seeded from the initial rounds' last launches; with
// fewer posts the gate shrinks to posts-1 so the show never stalls.
// Unsolving drops the queued continuation; parking (or winning) ends the
// show for good. There is no time cap. Events are synced like
// flareEvents and rendered as particles; main.js plays the sound.
//
// The tape posts also gate the door-beacon salutes (doorbeacons.js):
// they arm only once the initial three rounds have finished bursting
// and every area is currently tape-complete and currently photographed.
// Breaking tape disarms them again until repair (and rephoto, when a
// replaced post invalidated it); the three laps never rerun.
export const FIREWORK_ROUNDS = 3;
export const FIREWORK_RATE = 10; // initial launches per second
export const FIREWORK_CONTINUE_RATE = 5; // continuation launches per second
export const FIREWORK_GATE = 3; // other launches before a post may repeat
const FIREWORK_RISE = 0.55; // rocket flight to starburst (particles.js)
let fireworkRandom = Math.random;
export const setFireworkRandom = (fn) => { fireworkRandom = fn ?? Math.random; };
export function tapeFireworkPosts(g) {
  const posts = [];
  (g.tapes || []).forEach((t, tapeIndex) => {
    const corners = tapeCorners(t);
    corners.forEach((p, i) => {
      if (!t.posts || t.posts[i]) posts.push({ x: p.x, y: p.y, color: t.color,
        born: t.postBorn?.[i] ?? -Infinity, order: tapeIndex * 100 + i });
    });
    (t.detours || []).forEach((route, edge) => (route?.points || []).forEach((p, i) => {
      if (p.present) posts.push({ x: p.x, y: p.y, color: t.color,
        born: p.born ?? -Infinity, order: tapeIndex * 100 + 10 + edge * 10 + i });
    }));
  });
  return posts.sort((a, b) => a.born - b.born || a.order - b.order);
}
// One shuffle bag: every post exactly once, order random, with the first
// `gate` positions constrained so no post repeats within the gate of its
// previous launch. `recent` is the launch history (post orders, oldest
// first); position i may not use any of the last gate-i of them.
function fireworkBag(posts, recent, round) {
  const gate = Math.min(FIREWORK_GATE, posts.length - 1);
  const shuffled = (list) => {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(fireworkRandom() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };
  const head = [];
  const rest = [...posts];
  const pickHead = (i) => {
    if (i >= gate) return true;
    const forbidden = new Set(recent.slice(-(gate - i)));
    for (const p of shuffled(rest)) {
      if (forbidden.has(p.order)) continue;
      head.push(p);
      rest.splice(rest.indexOf(p), 1);
      if (pickHead(i + 1)) return true;
      head.pop();
      rest.push(p);
    }
    return false;
  };
  pickHead(0);
  return [...head, ...shuffled(rest)]
    .map((p) => ({ x: p.x, y: p.y, color: p.color, round, order: p.order, cont: true }));
}

// Door salutes armed? The initial three rounds must have finished
// bursting (not merely launched), and every area must currently be
// tape-complete and currently photographed — so a broken tape disarms
// the doors until it is repaired and, when a replaced post bumped
// postRevision, rephotographed. No areas means no tape show to wait
// for, so the gate is satisfied. A show saved before initialBurstAt
// existed has no burst time; its rounds launched before the save, so
// only the tape/photo predicate gates it.
export function tapeFireworksArmed(g, stackAt) {
  const root = g.root || g;
  const areas = root.areas || [];
  if (!areas.length) return true;
  const show = root.tapeFireworks;
  if (!show) return false;
  if (show.phase === 'initial' || (!show.phase && !show.done && show.queue?.length))
    return false;
  if (show.initialBurstAt != null && root.clock < show.initialBurstAt) return false;
  return areas.every((area) => {
    const tape = (root.tapes || []).find((t) => t.key === areaMarkKey(area));
    return tape && tapeComplete(tape) && currentAreaPhoto(root, area, stackAt);
  });
}

// `opts.continuation`: the level is solved and no truck is parked yet, so
// the show may continue past the initial rounds. `opts.terminal`: a truck
// has parked or the level is won; launching stops for good. Endless mode
// passes neither, so it gets the initial show only.
export function stepTapeFireworks(g, stackAt, opts = {}) {
  const root = g.root || g;
  if (root.fireworkEvents?.length)
    root.fireworkEvents = root.fireworkEvents.filter((e) => root.clock - e.t < 2);
  let show = root.tapeFireworks;
  if (!show) {
    const areas = root.areas || [];
    if (!areas.length) return;
    const ready = areas.every((area) => {
      const tape = (root.tapes || []).find((t) => t.key === areaMarkKey(area));
      return tape && tapeComplete(tape) && currentAreaPhoto(root, area, stackAt);
    });
    if (!ready) return;
    const posts = tapeFireworkPosts(root);
    if (!posts.length) return;
    const queue = [];
    for (let round = 0; round < FIREWORK_ROUNDS; round++)
      for (const p of posts)
        queue.push({ x: p.x, y: p.y, color: p.color, round, order: p.order });
    show = root.tapeFireworks = { queue, nextAt: root.clock, n: 0, done: false,
      phase: 'initial', recent: [], bagRound: FIREWORK_ROUNDS };
  }
  // Migrate a show saved before the continuation existed: its queue items
  // carry no post order, so recover it by position for the gate history,
  // and a latched-done show may still resume into the continuation.
  show.queue ||= [];
  show.recent ||= [];
  show.bagRound ??= FIREWORK_ROUNDS;
  if (show.queue.some((p) => p.order === undefined)) {
    const posts = tapeFireworkPosts(root);
    for (const p of show.queue)
      p.order = posts.find((q) => q.x === p.x && q.y === p.y && q.color === p.color)?.order;
  }
  if (show.finished) return;
  if (opts.terminal) {
    show.queue = [];
    show.done = true;
    show.finished = true;
    return;
  }
  if (!show.phase) show.phase = show.done ? 'waiting' : 'initial';
  if (!opts.continuation && show.phase === 'continue') {
    // Unsolved (or endless): drop the queued continuation. The initial
    // rounds already fired are history; solving again resumes the show.
    show.queue = [];
    show.phase = 'waiting';
  }
  for (;;) {
    if (!show.queue.length) {
      if (show.phase === 'initial') show.phase = 'waiting';
      if (!opts.continuation) { show.done = true; return; }
      const posts = tapeFireworkPosts(root);
      if (!posts.length) { show.done = true; return; }
      show.queue = fireworkBag(posts, show.recent, show.bagRound++);
      show.phase = 'continue';
      show.done = false;
      // Resuming after a pause launches now, never a catch-up burst.
      if (show.nextAt < root.clock) show.nextAt = root.clock;
    }
    if (root.clock < show.nextAt) return;
    const p = show.queue.shift();
    show.n = Math.max(show.n, root.fireworkSeq || 0) + 1;
    root.fireworkSeq = show.n;
    (root.fireworkEvents ||= []).push({ n: show.n, x: p.x, y: p.y, t: root.clock,
      round: p.round, color: p.color, order: p.order });
    if (p.order !== undefined) show.recent = [...show.recent, p.order].slice(-FIREWORK_GATE);
    show.nextAt += 1 / (p.cont ? FIREWORK_CONTINUE_RATE : FIREWORK_RATE);
    // The launch that empties the initial rounds stamps when they have
    // finished bursting (the door-salute gate) and hands over at the
    // slower continuation spacing, not the initial 10/s spacing.
    if (!show.queue.length && show.phase === 'initial') {
      show.initialBurstAt = root.clock + FIREWORK_RISE;
      if (opts.continuation)
        show.nextAt += 1 / FIREWORK_CONTINUE_RATE - 1 / FIREWORK_RATE;
    }
  }
}

// ============================================================================
// 6. MAIN LOOP
// ============================================================================

export function stepTapeBot(g, dt, doneZones, stackAt, wonky, shapes = []) {
  const bot = g.tapeBot;
  if (!bot) return;
  const start = { x: bot.x, y: bot.y, a: bot.a };
  tapeBotStep(g, dt, doneZones, stackAt, wonky, shapes);
  updateTracks(bot, start, 0.16);
}

function tapeBotStep(g, dt, doneZones, stackAt, wonky, shapes) {
  const bot = g.tapeBot;
  if (!bot) return;
  if (stepGreetPause(g, bot, dt)) return;
  if (stepSeq(g, bot, dt)) {
    if (bot.state === 'flee') abortTapeJob(bot);
    return;
  }
  g.tapes ||= [];
  if (bot.state === 'flee') {
    abortTapeJob(bot);
    stepWorker(g, bot, dt, false, null, null);
    return;
  }

  const grid = () => buildGrid(g, 0.45, true, bot);
  if (!bot.task) {
    const jobs = findTapeJobs(g, bot, doneZones, stackAt);
    const currentKey = bot.workKey || bot.tapeJob?.key;
    if (jobs.length && !jobs.some((job) => job.key === currentKey) && !requestRouteTicket(g, bot)) {
      stepWorker(g, bot, dt, true, null, null);
      return;
    }
    const job = pickTapeJob(g, bot, jobs);
    if (!job) {
      abortTapeJob(bot);
      bot.workKey = null;
      stepWorker(g, bot, dt, false, null, null);
      return;
    }
    bot.workKey = job.key;
    bot.debugTask = `${job.action === 'remove' ? 'removing tape from' : 'taping'} zone ${g.areas.indexOf(job.area) + 1}`;
    if (!startTapeTask(g, bot, job)) {
      bot.debugTask = null;
      stepWorker(g, bot, dt, false, null, null);
      return;
    }
  }

  stepTapeWork(g, bot, dt, doneZones, stackAt, shapes, grid);
}
