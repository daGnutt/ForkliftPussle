import { toWorld, FL } from '../forklift.js';
import { photoFraming } from '../photo-framing.js';
import { zoneDone } from '../game.js';
import { BOX_HALF_X, halfY } from '../geom.js';
import { BOT_R, FL_SPEED, SPEED, CELL, TURN_FIRST, turnTo, turnAfterPath, truckGap, endlessTruckAt, inEndlessTruck, rectDist, STACK_R, BOT_SPACE, bots, botLane, retract, requestHatch, areaMarkKey, zoneMarkKey, zonesInArea, tapeDeploying, boostFactor } from './common.js';
import { buildGrid, plan, routeMaxCost, pathLength, pathDistance, botAhead, REPLAN, KEEP_ROUTE, blockedAhead, clearBotSpot, followPath, pushOut, moveBot, watchStuck, reachableWithoutTrucks, startTruckWait, waitPlan, waitingPenalty, yieldToBots, requestRouteTicket } from './nav.js';
import { roomAt, reserveCompanionAttempt } from './companion.js';
import { adjacentRoomIndices, doorwayConnections } from '../doorways.js';
import { routeReady, routeResult, hatchBlocked } from './recovery.js';
import { inHallway, hallwayParkingCost, preferHallwayClear } from '../hallways.js';
import { parkingGoalPlan, betterHallwayWait } from './nav.js';

export function sightHits(p, end, x, y, hx, hy, a = 0) {
  const c = Math.cos(a), s = Math.sin(a), dx = end.x - p.x, dy = end.y - p.y;
  let lo = 0, hi = 1;
  for (const [v, d, h] of [
    [(p.x - x) * c + (p.y - y) * s, dx * c + dy * s, hx],
    [-(p.x - x) * s + (p.y - y) * c, -dx * s + dy * c, hy],
  ]) {
    if (Math.abs(d) < 1e-9) { if (Math.abs(v) > h) return false; }
    else {
      const t0 = (-h - v) / d, t1 = (h - v) / d;
      lo = Math.max(lo, Math.min(t0, t1)); hi = Math.min(hi, Math.max(t0, t1));
      if (lo > hi) return false;
    }
  }
  return true;
}

export function truckSight(g, p, truck) {
  const aim = toWorld(truck.fl, -0.7, 0);
  return !g.walls.some((w) => sightHits(p, aim, w.x + w.w / 2, w.y + w.h / 2, w.w / 2, w.h / 2))
    && !g.stacks.some((s) => s.layers.some((_, i) => {
      const off = s.offs?.[i] || { x: 0, y: 0 };
      return sightHits(p, aim, s.x + off.x, s.y + off.y, BOX_HALF_X, halfY(s.pen?.[i]), s.rots?.[i] ?? s.a ?? 0);
    }));
}

export function viewingSpot(g, bot, p, truck) {
  return !inEndlessTruck(g, p, 0.35) && waitingPenalty(g, bot, p) === 0
    && truckGap(g, p, false, bot) >= 2.5
    && Math.hypot(p.x - truck.fl.x, p.y - truck.fl.y) < 8
    && truckSight(g, p, truck);
}

const parkingSpot = (g, bot, p, allowHallway = true) => (allowHallway || !inHallway(g, p, bot.navRadius ?? BOT_R))
  && !inEndlessTruck(g, p, 0.35)
  && clearBotSpot(g, bot, p)
  && truckGap(g, p, false, bot) >= 2.5 && waitingPenalty(g, bot, p) === 0
  && !bots(g).some((other) => other !== bot && other.show > 0 && other.loiter && other.path?.length
    && Math.hypot(p.x - other.path.at(-1).x, p.y - other.path.at(-1).y) < BOT_SPACE + 0.6);

// A truck-portrait pose spot stands beside the subject truck by design, so
// the parking rules cannot apply: every spot on the posing ring is within
// the 2.5-tile truck clearance, and neighbouring posers trip the waiting
// penalty, which left every poser goalless and standing wherever it was.
// Clear of walls/stacks/truck body (clearBotSpot) and of the next poser's
// goal by one bot width is enough.
const poseSpot = (g, bot, p, allowHallway = true) => (allowHallway || !inHallway(g, p, bot.navRadius ?? BOT_R))
  && clearBotSpot(g, bot, p)
  && !bots(g).some((other) => other !== bot && other.show > 0 && other.loiter && other.path?.length
    && Math.hypot(p.x - other.path.at(-1).x, p.y - other.path.at(-1).y) < BOT_SPACE);

function companionPath(g, bot, request, allowHallway) {
  const room = g.rooms?.[request.room], door = g.doors?.[request.door];
  if (!room || !door || roomAt(g, bot) === request.room && parkingSpot(g, bot, bot, allowHallway)) return null;
  const vertical = door.w < door.h, center = { x: door.x + door.w / 2, y: door.y + door.h / 2 };
  const side = vertical ? Math.sign(room.x + room.w / 2 - center.x) : Math.sign(room.y + room.h / 2 - center.y);
  const candidates = [];
  for (const distance of [2.4, 3.2, 4.2, 5.2]) for (const offset of [0, -1.1, 1.1, -2.2, 2.2, -3.3, 3.3]) {
    let p = vertical ? { x: center.x + side * distance, y: center.y + offset }
      : { x: center.x + offset, y: center.y + side * distance };
    p = { x: (Math.floor(p.x / CELL) + 0.5) * CELL, y: (Math.floor(p.y / CELL) + 0.5) * CELL };
    if (roomAt(g, p) === request.room && parkingSpot(g, bot, p, allowHallway)) candidates.push(p);
  }
  if (!candidates.length) return null;
  const grid = buildGrid(g, 0.45, bot === g.tapeBot, bot);
  const path = parkingGoalPlan(g, bot, grid, candidates, allowHallway);
  const end = path.at(-1) || bot;
  return path.length && candidates.some((p) => Math.hypot(end.x - p.x, end.y - p.y) < 0.01)
    && roomAt(g, end) === request.room && parkingSpot(g, bot, end) ? path : null;
}

function postFleeParkingOption(g, bot, origin, targetRoom = null) {
  let best = null;
  for (const { a, b, index: door } of doorwayConnections(g.rooms || [], g.doors || [])) {
    const room = a === origin ? b : b === origin ? a : -1;
    if (room < 0 || targetRoom != null && room !== targetRoom) continue;
    const path = preferHallwayClear(g, bot, (allow) => companionPath(g, bot, { room, door }, allow));
    if (!path) continue;
    const distance = pathLength(bot, path);
    if (!best || distance < best.distance) best = { room, path, distance };
  }
  return best;
}

// Idle bots keep a local parking spot until traffic or a companion request changes it.
export const LOITER_RETRY = 1;
const TAPE_ROOM_MIN_AREA = 12 * 12;
function tapeWorkArea(g) {
  const tape = g.tapeBot;
  if (!tape || tape.show <= 0 || !tapeDeploying(tape)) return null;
  return tape.tapeJob.key;
}

function tapePosePending(g, key) {
  const area = (g.areas || []).find((candidate) => areaMarkKey(candidate) === key);
  const tape = g.tapes?.find((candidate) => candidate.key === key), inspections = g.inspections;
  if (!area || !tape || !inspections) return false;
  const zones = zonesInArea(g, area), photo = inspections.areaPhotos?.[key];
  if (!zones.length || zones.some((zone) => !zoneDone(g, zone))) return false;
  if (zones.some((zone) => inspections.seen?.includes(zoneMarkKey(zone))
      && inspections.photos?.[zoneMarkKey(zone)]?.ok === false)) return false;
  return !photo || photo.postRevision !== (tape.postRevision || 0) || zones.some((zone) => {
    const zoneKey = zoneMarkKey(zone), stack = g.stacks.find((s) => Math.hypot(s.x - zone.x, s.y - zone.y) < 0.5);
    return !inspections.seen?.includes(zoneKey) || inspections.photos?.[zoneKey]?.ok !== true
      || photo.stackSigs?.[zoneKey] !== inspections.sigs?.[zoneKey] || stack?.touched;
  });
}

function tapeFollowPath(g, bot, areaKey, allowHallway) {
  const tape = g.tapeBot, area = (g.areas || []).find((candidate) => areaMarkKey(candidate) === areaKey);
  if (!area) return null;
  const center = { x: area.x + area.w / 2, y: area.y + area.h / 2 };
  const workRoom = roomAt(g, center);
  let targetRoom = workRoom, door = null;
  const room = g.rooms?.[workRoom];
  if (room && room.w * room.h < TAPE_ROOM_MIN_AREA) {
    const links = (g.doors || []).flatMap((candidate) => {
      const vertical = candidate.w < candidate.h, x = candidate.x + candidate.w / 2, y = candidate.y + candidate.h / 2;
      const first = roomAt(g, vertical ? { x: candidate.x - 0.01, y } : { x, y: candidate.y - 0.01 });
      const second = roomAt(g, vertical ? { x: candidate.x + candidate.w + 0.01, y } : { x, y: candidate.y + candidate.h + 0.01 });
      if (first === workRoom && second >= 0 && second !== workRoom) return [{ room: second, door: candidate }];
      if (second === workRoom && first >= 0 && first !== workRoom) return [{ room: first, door: candidate }];
      return [];
    }).sort((a, b) => {
      const distance = (d) => Math.hypot(d.x + d.w / 2 - center.x, d.y + d.h / 2 - center.y);
      return distance(a.door) - distance(b.door);
    });
    if (links.length) ({ room: targetRoom, door } = links[0]);
  }
  const grid = buildGrid(g, 0.45, false, bot);
  const forward = { x: Math.cos(tape.a), y: Math.sin(tape.a) };
  const side = { x: -forward.y, y: forward.x };
  const points = [];
  const distances = door ? [2.4, 3.2, 4.2, 5.2] : [2.2, 2.8, 3.4, Math.hypot(area.w, area.h) / 2 + 1.5];
  const perimeterClearance = 0.3 + BOT_R + 0.05;
  for (const distance of distances) for (const offset of [0, -0.9, 0.9, -1.7, 1.7]) {
    let p0;
    if (door) {
      const vertical = door.w < door.h, center = { x: door.x + door.w / 2, y: door.y + door.h / 2 };
      const work = g.rooms[workRoom], wait = g.rooms[targetRoom];
      const workSide = vertical
        ? Math.sign(wait.x + wait.w / 2 - work.x - work.w / 2)
        : Math.sign(wait.y + wait.h / 2 - work.y - work.h / 2);
      p0 = vertical
        ? { x: center.x + workSide * distance, y: center.y + offset }
        : { x: center.x + offset, y: center.y + workSide * distance };
    } else {
      p0 = { x: tape.x - forward.x * distance + side.x * offset, y: tape.y - forward.y * distance + side.y * offset };
    }
    const p = { x: (Math.floor(p0.x / CELL) + 0.5) * CELL, y: (Math.floor(p0.y / CELL) + 0.5) * CELL };
    if (roomAt(g, p) !== targetRoom) continue;
    if (!door && (p.x >= area.x - perimeterClearance && p.x <= area.x + area.w + perimeterClearance
      && p.y >= area.y - perimeterClearance && p.y <= area.y + area.h + perimeterClearance)) continue;
    if (!parkingSpot(g, bot, p, allowHallway) || !door && Math.hypot(p.x - tape.x, p.y - tape.y) < 1.6) continue;
    if (!points.some((other) => other.x === p.x && other.y === p.y)) points.push(p);
  }
  if (!points.length || !parkingInReach(bot, points)) return null;
  // One capped search toward every candidate, not one plan per candidate:
  // idle bots following the tape bot from across the map ran up to twenty
  // 3000-node plans (twice, for the hallway preference) every retry second
  // and still arrived nowhere (level 124: cone/sorter 140-307 ms ticks).
  // Following is decorative; a truncated search just means waiting here.
  const path = parkingGoalPlan(g, bot, grid, points, allowHallway);
  const end = path.at(-1) || bot;
  const goal = points.find((p) => Math.hypot(end.x - p.x, end.y - p.y) < 0.2);
  if (!goal) return null;
  const length = pathLength(bot, path) + (allowHallway ? hallwayParkingCost(g, goal, bot.navRadius ?? BOT_R) : 0);
  return { path, goal, length };
}

const photoFollowers = (g, areaKey) => bots(g).filter((other) => other !== g.inspector
  && other.show > 0 && other.state === 'loiter' && other.tapeFollowArea === areaKey);
const photoFollowerIndex = (g, bot, areaKey) => photoFollowers(g, areaKey).indexOf(bot);

function photoTravelLeader(g, bot, areaKey) {
  const followers = photoFollowers(g, areaKey), index = followers.indexOf(bot);
  return index < 0 ? null : index ? followers[index - 1] : g.inspector;
}

// The capped parking search (2500 nodes) cannot reach a pose/travel spot
// across the map; a far follower retrying it every second only burns ticks
// and still stands still. Skip the search until the spot is plausibly in
// reach, then plan as before.
const parkingInReach = (bot, points, reach = 12) => points.some((p) => Math.hypot(p.x - bot.x, p.y - bot.y) < reach);

// Truck portraits frame a 1.6-tile square (photoFraming adds its posing
// margin), far tighter than the 3.4-tile synthetic area the pose machinery
// fans around. Posers therefore stand close, beside or in front of the
// truck, partly obscuring it: it is big, and a bot at the old area-photo
// ring radius posed outside the picture entirely (feedback 154754bf).
export const TRUCK_POSE_FRAME = 1.6;
export function truckPoseInFrame(g, p) {
  const task = g.inspector?.task;
  if (task?.type !== 'truck-photo' || !task.center) return true;
  const camera = task.goal || g.inspector, center = task.center;
  const toCenter = Math.atan2(center.y - camera.y, center.x - camera.x);
  const lens = { x: camera.x + Math.cos(toCenter) * 0.3, y: camera.y + Math.sin(toCenter) * 0.3 };
  const dist = Math.hypot(center.x - lens.x, center.y - lens.y);
  const view = Math.atan2(center.y - lens.y, center.x - lens.x);
  const { pitch, vfov, hfov } = photoFraming({ scene: true, dist, view, frameRadius: 2.6,
    frameArea: { w: TRUCK_POSE_FRAME, h: TRUCK_POSE_FRAME, layers: 3 } });
  const dx = p.x - lens.x, dy = p.y - lens.y;
  const forward = dx * Math.cos(view) + dy * Math.sin(view);
  const side = -dx * Math.sin(view) + dy * Math.cos(view);
  const z = 0.45 - 0.2; // bot mid-height over the lens height
  const f2 = forward * Math.cos(pitch) + z * Math.sin(pitch);
  const up = z * Math.cos(pitch) - forward * Math.sin(pitch);
  return forward > 0.5 && f2 > 0
    && Math.abs(Math.atan2(side, f2)) < hfov / 2 - 0.04
    && Math.abs(Math.atan2(up, f2)) < vfov / 2 - 0.04;
}

// Snap offsets, nearest first: a pose candidate whose cell the nav grid
// blocks (the grid stamps truck circles with a clearance margin the close
// pose ring deliberately stands inside) shifts to the nearest free cell
// within two cells instead of becoming an exact goal no route can reach.
const SNAP_OFFSETS = [];
for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++)
  if (di * di + dj * dj <= 4) SNAP_OFFSETS.push([di, dj]);
SNAP_OFFSETS.sort((a, b) => (a[0] ** 2 + a[1] ** 2) - (b[0] ** 2 + b[1] ** 2));

function truckPosePoints(g, bot, task, center, camera, poseIndex, allowHallway, grid) {
  const toward = Math.atan2(camera.y - center.y, camera.x - center.x);
  const u = { x: Math.cos(toward), y: Math.sin(toward) }; // centre -> camera
  const v = { x: -u.y, y: u.x };
  const truck = (g.trucks || []).find((t) => t.id === task.truckId);
  const lens = { x: camera.x - u.x * 0.3, y: camera.y - u.y * 0.3 };
  const rank = Math.floor(poseIndex / 2), side = poseIndex % 2 ? 1 : -1;
  const idealU = [0.95, 1.25, 0.55, 1.45][rank % 4];
  const idealV = [0.8, 0.55, 1.1, 0.95][rank % 4];
  const seen = new Set(), primary = [], fallback = [];
  let hallwayExcluded = false;
  for (const sgn of [side, -side]) {
    const list = [];
    for (const du of [1.45, 1.15, 0.85, 0.55, 0.25, -0.05, -0.45, -0.85])
      for (const dv of [0.45, 0.75, 1.05, 1.35]) {
        const p0 = { x: center.x + u.x * du + v.x * sgn * dv,
          y: center.y + u.y * du + v.y * sgn * dv };
        const ci = Math.floor(p0.x / CELL), cj = Math.floor(p0.y / CELL);
        for (const [di, dj] of SNAP_OFFSETS) {
          const i = ci + di, j = cj + dj;
          if (i < 0 || j < 0 || i >= grid.nx || j >= grid.ny || grid.blocked[j * grid.nx + i]) continue;
          const p = { x: (i + 0.5) * CELL, y: (j + 0.5) * CELL };
          const key = `${p.x},${p.y}`;
          if (seen.has(key)) break;
          if (!poseSpot(g, bot, p, allowHallway) || !truckPoseInFrame(g, p)) {
            // Remember whether the hallway rule alone removed a candidate,
            // so a failed hallway-clear search is not repeated identically
            // with hallways allowed when it excluded nothing.
            if (!allowHallway && poseSpot(g, bot, p, true) && truckPoseInFrame(g, p)) hallwayExcluded = true;
            continue;
          }
          // Close and obscuring is welcome; hidden behind the truck is not.
          if (truck && sightHits(lens, p, center.x, center.y,
            (FL.front - FL.back) / 2, FL.halfW, truck.fl.a)) continue;
          seen.add(key);
          list.push({ p, score: Math.hypot(du - idealU, dv - idealV)
            + Math.hypot(di, dj) * CELL * 0.5 });
          break;
        }
      }
    list.sort((a, b) => a.score - b.score);
    if (sgn === side) primary.push(...list.slice(0, 8)),
      fallback.push(...list.slice(8));
    else fallback.push(...list);
  }
  return { primary, fallback, hallwayExcluded };
}

function tapePhotoPath(g, bot, areaKey, allowHallway) {
  const task = g.inspector?.task;
  const area = task?.type === 'truck-photo' ? task.area
    : (g.areas || []).find((candidate) => areaMarkKey(candidate) === areaKey);
  if (!['zone-photo', 'truck-photo'].includes(task?.type) || task.key !== areaKey || !area) return null;
  const index = photoFollowerIndex(g, bot, areaKey);
  if (index < 0) return null;
  const truckPhoto = task.type === 'truck-photo';
  if (truckPhoto) {
    const center = task.center || { x: area.x + area.w / 2, y: area.y + area.h / 2 };
    const camera = task.goal || g.inspector;
    // The pose ring stands beside the truck by design, inside the usual
    // 0.45 truck margin: with that margin every exact pose cell is blocked
    // and the search explores to its cap proving no goal exists (level
    // 149). A slim margin keeps close spots reachable; poseSpot still
    // enforces physical clearance from the truck body.
    const grid = buildGrid(g, 0.1, false, bot);
    const { primary, fallback, hallwayExcluded } = truckPosePoints(g, bot, task, center, camera,
      index + (task.poseSeed || 0), allowHallway, grid);
    // A failed pose search is cached per task/camera/truck/bot cell: the
    // scan holds posers for up to twelve seconds, and retrying an identical
    // unreachable search every retry second is what burned the ticks on
    // level 149. When the hallway rule excluded nothing, the hallway-allowed
    // repeat is the identical search, so it shares the cache entry.
    const truck = (g.trucks || []).find((t) => t.id === task.truckId);
    const failKey = [areaKey, center.x.toFixed(2), center.y.toFixed(2),
      camera.x.toFixed(2), camera.y.toFixed(2), index + (task.poseSeed || 0),
      truck ? `${Math.round(truck.fl.x * 4)},${Math.round(truck.fl.y * 4)}` : '-',
      `${Math.round(bot.x)},${Math.round(bot.y)}`,
      !allowHallway && hallwayExcluded ? 'clear-only' : 'all'].join('|');
    if (g.clock < (bot.truckPoseFails?.[failKey] || 0)) return null;
    // Assigned side first for the lineup; the wider fallback (other side,
    // more angles/radii) only when no primary spot is reachable, so one
    // stack on the assigned side cannot leave a poser goalless.
    for (const entries of [primary, fallback]) {
      const points = entries.map((e) => e.p);
      if (!points.length || !parkingInReach(bot, points, 30)) continue;
      const path = parkingGoalPlan(g, bot, grid, points, allowHallway, 8000,
        entries.map((e) => e.score * 1.5));
      const end = path.at(-1) || bot, goal = points.find((p) => Math.hypot(end.x - p.x, end.y - p.y) < 0.01);
      if (goal) { bot.truckPoseFails = null; return { path, goal }; }
    }
    bot.truckPoseFails ||= {};
    for (const key of Object.keys(bot.truckPoseFails))
      if (bot.truckPoseFails[key] <= g.clock) delete bot.truckPoseFails[key];
    bot.truckPoseFails[failKey] = g.clock + 4;
    return null;
  }
  // Pose seed rotates who fans to which side, so repeat truck portraits
  // shuffle the lineup even with the same bots present.
  const poseIndex = index + (task.poseSeed || 0);
  const center = task.center || { x: area.x + area.w / 2, y: area.y + area.h / 2 };
  const camera = task.goal || g.inspector;
  const cameraAngle = Math.atan2(camera.y - center.y, camera.x - center.x);
  const rank = Math.floor(poseIndex / 2), side = poseIndex % 2 ? 1 : -1;
  const spread = (34 + rank % 4 * 12) * Math.PI / 180;
  const tier = Math.floor(rank / 4);
  const radius = Math.hypot(area.w / 2 + 0.3 + BOT_R, area.h / 2 + 0.3 + BOT_R) + tier * 0.5;
  const clearance = 0.3 + BOT_R + 0.05, points = [];
  for (const angleOffset of [0, -0.12, 0.12]) for (const extra of [0, 0.5]) {
    const angle = cameraAngle + side * spread + angleOffset;
    const p0 = { x: center.x + Math.cos(angle) * (radius + extra), y: center.y + Math.sin(angle) * (radius + extra) };
    const p = { x: (Math.floor(p0.x / CELL) + 0.5) * CELL, y: (Math.floor(p0.y / CELL) + 0.5) * CELL };
    const forward = Math.cos(angle - cameraAngle);
    if (p.x >= area.x - clearance && p.x <= area.x + area.w + clearance
      && p.y >= area.y - clearance && p.y <= area.y + area.h + clearance) continue;
    if (forward <= 0.1 || !(truckPhoto ? poseSpot(g, bot, p, allowHallway) : parkingSpot(g, bot, p, allowHallway)) || points.some((other) => Math.hypot(p.x - other.x, p.y - other.y) < 0.1)) continue;
    points.push(p);
  }
  // The portrait is the group picture: posers are recruited from across the
  // map, not just the twelve tiles a decorative parking search allows, and
  // the search cap rises with the reach so a far poser actually gets a route.
  if (!points.length || !parkingInReach(bot, points, truckPhoto ? 30 : 12)) return null;
  const grid = buildGrid(g, 0.45, false, bot);
  const path = parkingGoalPlan(g, bot, grid, points, allowHallway, truckPhoto ? 8000 : 2500);
  const end = path.at(-1) || bot, goal = points.find((p) => Math.hypot(end.x - p.x, end.y - p.y) < 0.01);
  return goal ? { path, goal } : null;
}

function photoPoseAngle(g, bot, areaKey) {
  const inspector = g.inspector, index = photoFollowerIndex(g, bot, areaKey);
  if (!inspector || index < 0) return null;
  const towardInspector = Math.atan2(inspector.y - bot.y, inspector.x - bot.x);
  return towardInspector + ((index + (inspector.task?.poseSeed || 0)) % 2 ? 1 : -1) * Math.PI / 6;
}

export function photoPoseAlmostReady(g, areaKey, threatened, maxRoute = 2) {
  const camera = g.inspector?.task?.goal || g.inspector;
  return photoFollowers(g, areaKey).some((bot) => {
    const goal = bot.photoPoseGoal, view = bot.photoPoseView;
    if (bot.show !== 1 || bot.task || bot.workKey || bot.tapeJob || threatened(bot)
      || bot.photoPoseArea !== areaKey || !goal || !view || !camera
      || Math.hypot(view.x - camera.x, view.y - camera.y) > 0.1 || bot.planKey === 'photo-yield'
      || !truckPoseInFrame(g, goal)) return false;
    const route = [...(bot.passing ? [bot.passing, ...(bot.passing.next ? [bot.passing.next] : [])] : []), ...(bot.path || [])];
    if (route.length) {
      const end = route.at(-1);
      return Math.hypot(end.x - goal.x, end.y - goal.y) < 0.2
        && pathLength(bot, route) <= maxRoute && clearBotSpot(g, bot, goal) && !blockedAhead(g, bot, false, route);
    }
    if (Math.hypot(bot.x - goal.x, bot.y - goal.y) >= 0.2) return false;
    const angle = photoPoseAngle(g, bot, areaKey);
    return angle != null && Math.abs(Math.atan2(Math.sin(angle - bot.a), Math.cos(angle - bot.a))) > 0.1;
  });
}

function photoTravelPath(g, bot, areaKey, allowHallway) {
  const leader = photoTravelLeader(g, bot, areaKey);
  if (!leader) return null;
  const forward = { x: Math.cos(leader.a), y: Math.sin(leader.a) };
  const side = { x: -forward.y, y: forward.x }, points = [];
  for (const distance of [1.5, 2, 2.5]) for (const offset of [0, -0.5, 0.5]) {
    const x = leader.x - forward.x * distance + side.x * offset;
    const y = leader.y - forward.y * distance + side.y * offset;
    const p = { x: (Math.floor(x / CELL) + 0.5) * CELL, y: (Math.floor(y / CELL) + 0.5) * CELL };
    if (parkingSpot(g, bot, p, allowHallway) && !points.some((other) => other.x === p.x && other.y === p.y)) points.push(p);
  }
  if (!points.length || !parkingInReach(bot, points)) return null;
  const grid = buildGrid(g, 0.45, false, bot);
  const path = parkingGoalPlan(g, bot, grid, points, allowHallway);
  const end = path.at(-1) || bot;
  const goal = points.find((p) => Math.hypot(end.x - p.x, end.y - p.y) < 0.2);
  return goal ? { path, goal } : null;
}

function photoYieldPath(g, bot, allowHallway) {
  const inspector = g.inspector, route = inspector.path?.length ? inspector.path : [inspector.task.goal || inspector];
  const grid = buildGrid(g, 0.45, false, bot);
  const aside = plan(grid, bot, 3, (x, y, cost) => {
    const p = { x, y };
    if (cost < 0.5 || pathDistance(p, inspector, route) < BOT_SPACE + 0.4
      || Math.hypot(x - inspector.x, y - inspector.y) < 1.2 || !parkingSpot(g, bot, p, allowHallway)) return Infinity;
    return cost + waitingPenalty(g, bot, p) + (allowHallway ? hallwayParkingCost(g, p, bot.navRadius ?? BOT_R) : 0);
  });
  if (aside.length) return aside;
  const goal = inspector.task.goal || route.at(-1), remaining = Math.hypot(bot.x - goal.x, bot.y - goal.y);
  const gap = Math.hypot(bot.x - inspector.x, bot.y - inspector.y);
  return plan(grid, bot, 3, (x, y, cost) => {
    const p = { x, y };
    if (cost < 0.5 || Math.hypot(x - goal.x, y - goal.y) > remaining - 0.5
      || Math.hypot(x - inspector.x, y - inspector.y) < gap + 0.5
      || pathDistance(p, inspector, route) > BOT_SPACE + 0.4 || !clearBotSpot(g, bot, p)
      || truckGap(g, p, false, bot) < 2.5 || !allowHallway && inHallway(g, p, bot.navRadius ?? BOT_R)) return Infinity;
    return cost + waitingPenalty(g, bot, p) + (allowHallway ? hallwayParkingCost(g, p, bot.navRadius ?? BOT_R) : 0);
  });
}

// A bot that became idle deep inside an endless trailer (six tiles from
// the gate) is beyond the ordinary three-tile parking search, so aim it
// straight out of the gate first; the generic search below is the fallback.
function endlessTruckExitPath(g, bot, grid) {
  const truck = endlessTruckAt(g, bot, 0.35);
  if (!truck) return null;
  const points = [];
  for (const depth of [0, 0.5]) for (const lateral of [0, -1, 1]) {
    const raw = truck.axis === 'y'
      ? { x: truck.exit.x + lateral, y: truck.exit.y - depth }
      : { x: truck.exit.x + Math.sign(truck.exit.x - (truck.area.x + truck.area.w / 2)) * depth, y: truck.exit.y + lateral };
    const p = { x: (Math.floor(raw.x / CELL) + 0.5) * CELL, y: (Math.floor(raw.y / CELL) + 0.5) * CELL };
    if (parkingSpot(g, bot, p) && !points.some((o) => o.x === p.x && o.y === p.y)) points.push(p);
  }
  if (!points.length) return null;
  const path = parkingGoalPlan(g, bot, grid, points, true, 8000);
  const end = path.at(-1);
  return end && points.some((p) => Math.hypot(end.x - p.x, end.y - p.y) < 0.01) ? path : null;
}

export function stepLoiter(g, bot, dt) {
  bot.goal = null;
  const trucks = g.trucks.filter((t) => !t.gone);
  const activeTapeArea = tapeWorkArea(g);
  const photoArea = bot !== g.inspector && ['zone-photo', 'truck-photo'].includes(g.inspector?.task?.type)
    ? g.inspector.task.key : null;
  if (photoArea) {
    if (bot.tapeFollowArea !== photoArea) {
      bot.photoPoseArea = null; bot.photoPoseView = null; bot.photoPoseGoal = null;
      bot.path = []; bot.passing = null; bot.repath = 0;
    }
    bot.tapeFollowArea = photoArea;
    bot.tapePoseUntil = g.clock + 0.25;
  }
  if (!photoArea) bot.photoPoseGoal = null;
  const posing = !!photoArea || !!(bot.tapeFollowArea && bot.tapeFollowArea !== activeTapeArea
    && (g.clock < (bot.tapePoseUntil || 0) || tapePosePending(g, bot.tapeFollowArea)));
  const followTape = !!activeTapeArea && !posing;
  if (!photoArea && bot.planKey === 'photo-yield') {
    bot.planKey = null; bot.path = []; bot.passing = null; bot.repath = 0;
  }
  pushOut(g, bot);
  if (posing) {
    bot.companion = null;
    bot.companionRoute = null;
    if (bot.tapeFollow) {
      bot.path = []; bot.passing = null; bot.tapeFollow = false; bot.repath = 0;
    }
    if (bot.planKey === 'photo-yield') {
      if (photoArea && bot.repath > 0 && bot.path.length && !blockedAhead(g, bot)) {
        followPath(g, bot, SPEED * boostFactor(g, bot) * dt, dt);
        pushOut(g, bot);
        return;
      }
      if (photoArea && bot.repath > 0 && !bot.path.length) return;
      bot.planKey = null; bot.path = []; bot.passing = null; bot.repath = 0;
    }
    const inspector = g.inspector;
    const requested = photoArea && g.hard && (botAhead(g, inspector, inspector.path?.[0], true) === bot
      || bot.yelledBy === 'inspector' && bot.yelledUntil > g.clock);
    if (requested) {
      if (!requestRouteTicket(g, bot)) { bot.waiting = true; return; }
      const path = preferHallwayClear(g, bot, (allow) => photoYieldPath(g, bot, allow));
      if (path.length) {
        bot.path = path; bot.passing = null; bot.planKey = 'photo-yield'; bot.repath = 2;
        bot.photoPoseArea = null; bot.photoPoseView = null; bot.photoPoseGoal = null;
        followPath(g, bot, SPEED * boostFactor(g, bot) * dt, dt);
        pushOut(g, bot);
        return;
      }
      bot.path = []; bot.passing = null; bot.planKey = 'photo-yield'; bot.repath = REPLAN;
      bot.photoPoseArea = null; bot.photoPoseView = null; bot.photoPoseGoal = null;
      return;
    }
    const destination = inspector?.task?.goal || inspector;
    const traveling = photoArea && Math.hypot(inspector.x - destination.x, inspector.y - destination.y) > 2.5;
    // A truck portrait's viewpoint is fixed at pick time, so posers near the
    // truck head straight for their spots while the Inspector is still
    // travelling, instead of trailing it in a chain and only fanning out
    // once the scan has started. An approach leg re-picks the viewpoint on
    // arrival, so followers keep trailing then.
    const earlyPose = photoArea && inspector?.task?.type === 'truck-photo' && !inspector.task.approach
      && inspector.task.center
      && Math.hypot(bot.x - inspector.task.center.x, bot.y - inspector.task.center.y) < 18;
    if (traveling && !earlyPose) {
      if (bot.photoPoseArea) {
        bot.path = []; bot.passing = null; bot.photoPoseArea = null; bot.photoPoseView = null; bot.photoPoseGoal = null; bot.repath = 0;
      }
      const leader = photoTravelLeader(g, bot, photoArea) || inspector;
      const moved = !bot.photoPoseView || Math.hypot(leader.x - bot.photoPoseView.x, leader.y - bot.photoPoseView.y) > 0.75;
      if (moved || bot.repath <= 0 || blockedAhead(g, bot)) {
        if (requestRouteTicket(g, bot)) {
          const target = preferHallwayClear(g, bot, (allow) => photoTravelPath(g, bot, photoArea, allow));
          bot.path = target?.path || []; bot.passing = null; bot.goal = target?.goal || null;
          bot.photoPoseView = { x: leader.x, y: leader.y };
          bot.loiter = true; bot.repath = LOITER_RETRY;
        } else if (!bot.path.length || blockedAhead(g, bot)) {
          bot.path = []; bot.passing = null; bot.waiting = true;
        }
      }
      if (bot.path.length || bot.passing) followPath(g, bot, FL_SPEED * boostFactor(g, bot) * dt, dt);
      pushOut(g, bot);
      return;
    }
    const camera = g.inspector?.task?.goal || g.inspector || bot;
    const viewChanged = !bot.photoPoseView || Math.hypot(camera.x - bot.photoPoseView.x, camera.y - bot.photoPoseView.y) > 0.1;
    // A pose path that still ends at a valid goal needs no replan on the
    // retry tick: far posers re-ran their whole cross-map search every
    // second while simply walking it (level 149). Arrived posers keep
    // their spot; en-route posers replan after five seconds, or at once
    // when blocked or the goal stops being a valid pose spot.
    const poseGoal = bot.photoPoseGoal;
    const poseArrived = poseGoal && !bot.path.length
      && Math.hypot(bot.x - poseGoal.x, bot.y - poseGoal.y) < 0.2;
    const posePathValid = bot.repath <= 0 && poseGoal && bot.photoPoseArea === bot.tapeFollowArea && !viewChanged
      && poseSpot(g, bot, poseGoal, true) && !blockedAhead(g, bot)
      && (poseArrived || bot.path.length
        && Math.hypot(bot.path.at(-1).x - poseGoal.x, bot.path.at(-1).y - poseGoal.y) < 0.2
        && g.clock - (bot.photoPosePlanAt || 0) < 5);
    if (posePathValid) bot.repath = LOITER_RETRY;
    else if (bot.photoPoseArea !== bot.tapeFollowArea || bot.photoPoseGoal === undefined || viewChanged || bot.repath <= 0 || blockedAhead(g, bot)) {
      if (!requestRouteTicket(g, bot)) {
        if (!bot.path.length || blockedAhead(g, bot)) { bot.path = []; bot.passing = null; bot.waiting = true; }
      } else {
      const target = preferHallwayClear(g, bot, (allow) => tapePhotoPath(g, bot, bot.tapeFollowArea, allow));
      if (target) {
        bot.path = target.path; bot.passing = null; bot.goal = target.goal;
        bot.photoPoseArea = bot.tapeFollowArea; bot.photoPoseView = { x: camera.x, y: camera.y }; bot.photoPoseGoal = target.goal;
        bot.photoPosePlanAt = g.clock;
        bot.loiter = true; bot.repath = LOITER_RETRY;
      } else {
        bot.path = []; bot.passing = null;
        bot.photoPoseArea = bot.tapeFollowArea; bot.photoPoseView = { x: camera.x, y: camera.y }; bot.photoPoseGoal = null;
        bot.repath = LOITER_RETRY;
      }
      }
    }
    if (bot.path.length || bot.passing) {
      const photoTransit = ['zone-photo', 'truck-photo'].includes(g.inspector?.task?.type)
        && g.inspector.task.key === bot.tapeFollowArea && bot.photoPoseArea === bot.tapeFollowArea;
      followPath(g, bot, (photoTransit ? FL_SPEED : SPEED) * boostFactor(g, bot) * dt, dt);
    }
    else {
      const angle = photoPoseAngle(g, bot, bot.tapeFollowArea);
      if (angle != null) turnTo(bot, angle, dt);
      else {
        const task = g.inspector?.task;
        const area = task?.type === 'truck-photo' && task.key === bot.tapeFollowArea ? task.area
          : (g.areas || []).find((candidate) => areaMarkKey(candidate) === bot.tapeFollowArea);
        if (area) turnTo(bot, Math.atan2(area.y + area.h / 2 - bot.y, area.x + area.w / 2 - bot.x), dt);
      }
    }
    pushOut(g, bot);
    return;
  } else if (followTape) {
    if (bot.tapeFollowArea !== activeTapeArea) {
      bot.path = []; bot.passing = null; bot.repath = 0;
      bot.photoPoseArea = null; bot.photoPoseView = null; bot.photoPoseGoal = null;
    }
    bot.tapeFollowArea = activeTapeArea;
    bot.tapePoseUntil = g.clock + 0.25;
    bot.companion = null;
    bot.companionRoute = null;
  } else if (bot.tapeFollowArea) {
    bot.tapeFollowArea = null;
    bot.tapePoseUntil = 0;
    bot.photoPoseArea = null; bot.photoPoseView = null; bot.photoPoseGoal = null;
    bot.tapeFollow = false;
    bot.path = []; bot.passing = null; bot.repath = 0;
  }
  if (!followTape && bot.companionRoute && !bot.companion && !bot.path.length && !bot.passing) {
    const route = bot.companionRoute;
    if (g.clock >= route.until || roomAt(g, bot) === route.room && parkingSpot(g, bot, bot)) bot.companionRoute = null;
    else bot.companion = { room: route.room, door: route.door, at: g.clock + 1 };
  }
  if (!followTape && bot.companion && g.clock >= bot.companion.at) {
    if (!requestRouteTicket(g, bot)) bot.companion.at = g.clock;
    else {
      const later = reserveCompanionAttempt(g);
      if (later != null) bot.companion.at = later;
      else {
      const request = bot.companion, path = preferHallwayClear(g, bot, (allow) => companionPath(g, bot, request, allow));
      bot.companion = null;
      bot.companionNext = g.clock + 4;
      if (path) {
        bot.companionRoute ||= { room: request.room, door: request.door, until: g.clock + 60 };
        bot.path = path; bot.passing = null; bot.loiter = true; bot.repath = LOITER_RETRY;
      } else if (bot.companionRoute && g.clock < bot.companionRoute.until
        && !(roomAt(g, bot) === request.room && parkingSpot(g, bot, bot))) {
        bot.companion = { ...request, at: g.clock + 2 };
      } else {
        bot.companionRoute = null;
      }
      }
    }
  }
  if (!followTape && (bot.companion || bot.companionRoute)) {
    delete bot.loiterAfterFleeFrom;
    delete bot.loiterTargetRoom;
  }
  if (!followTape && bot.loiterAfterFleeFrom != null && !bot.companion && !bot.companionRoute) {
    const origin = bot.loiterAfterFleeFrom;
    const room = roomAt(g, bot), adjacent = adjacentRoomIndices(g.rooms || [], g.doors || [], origin);
    if (room >= 0 && room !== origin && adjacent.has(room)) {
      delete bot.loiterAfterFleeFrom;
      delete bot.loiterTargetRoom;
      bot.path = []; bot.passing = null; bot.loiter = null; bot.repath = 0;
    } else {
      if (bot.loiterTargetRoom == null || !adjacent.has(bot.loiterTargetRoom)) {
        if (!requestRouteTicket(g, bot)) { bot.waiting = true; return; }
        const target = postFleeParkingOption(g, bot, origin);
        if (target) {
          bot.loiterTargetRoom = target.room;
          bot.path = target.path; bot.passing = null; bot.loiter = true; bot.repath = LOITER_RETRY;
        } else {
          bot.path = []; bot.passing = null; bot.loiter = true; bot.repath = LOITER_RETRY;
          return;
        }
      }
      if (room === bot.loiterTargetRoom) {
        delete bot.loiterAfterFleeFrom;
        delete bot.loiterTargetRoom;
        bot.path = []; bot.passing = null; bot.loiter = null; bot.repath = 0;
      } else {
        // An empty path means the last parking plan failed: wait out the
        // retry timer instead of replanning every tick (level 111 crawl).
        if (bot.repath <= 0 || blockedAhead(g, bot)) {
          if (!requestRouteTicket(g, bot)) { bot.waiting = true; return; }
          const target = postFleeParkingOption(g, bot, origin, bot.loiterTargetRoom);
          bot.path = target?.path || []; bot.passing = null; bot.loiter = true; bot.repath = LOITER_RETRY;
        }
        if (bot.path.length || bot.passing) followPath(g, bot, SPEED * boostFactor(g, bot) * dt, dt);
        pushOut(g, bot);
        return;
      }
    }
  }
  if (bot.repath <= 0) {
    const room = roomAt(g, bot);
    if (bot.path.length && ((!bot.loiter && pathLength(bot, bot.path) > 3.5)
      || !bot.companionRoute && !bot.tapeFollow && room >= 0 && roomAt(g, bot.path.at(-1)) !== room
      || blockedAhead(g, bot) || !parkingSpot(g, bot, bot.path.at(-1)))) {
      bot.path = []; bot.passing = null; bot.loiter = null;
    }
    if (followTape) {
      if (!requestRouteTicket(g, bot)) { bot.waiting = true; return; }
      const target = preferHallwayClear(g, bot, (allow) => tapeFollowPath(g, bot, activeTapeArea, allow));
      if (target) {
        bot.path = target.path; bot.goal = target.goal; bot.tapeFollow = true;
        bot.loiter = true; bot.repath = LOITER_RETRY;
      } else {
        bot.path = []; bot.tapeFollow = false; bot.repath = LOITER_RETRY;
      }
    } else if (!bot.passing && !bot.companionRoute && (!bot.path.length && (!bot.loiter || !parkingSpot(g, bot, bot))
      || inHallway(g, bot.path.at(-1) || bot, bot.navRadius ?? BOT_R))) {
      if (!requestRouteTicket(g, bot)) { bot.waiting = true; return; }
      const grid = buildGrid(g, 0.45, bot === g.tapeBot, bot);
      if (room >= 0) {
        const r = g.rooms[room];
        for (let j = 0; j < grid.ny; j++) for (let i = 0; i < grid.nx; i++) {
          const x = (i + 0.5) * CELL, y = (j + 0.5) * CELL;
          if (x < r.x || x > r.x + r.w || y < r.y || y > r.y + r.h) grid.blocked[j * grid.nx + i] = 1;
        }
      }
      const previous = bot.path;
      const inTruck = inEndlessTruck(g, bot, 0.35);
      // The score is the expensive part (parkingSpot + edge over every wall
      // and stack, ~17 us a cell), and the hallway preference runs the whole
      // search twice when the first finds nothing. Cache per cell across
      // both runs; nothing the score reads moves during the tick.
      const cellCache = new Map();
      const path = endlessTruckExitPath(g, bot, grid) || preferHallwayClear(g, bot, (allow) => plan(grid, bot, inTruck ? 12 : 3, (x, y, cost, best) => {
        if (cost * 0.4 >= best) return Infinity;
        const key = Math.round(x / CELL) + Math.round(y / CELL) * 4096;
        let cell = cellCache.get(key);
        if (!cell) {
          const p = { x, y };
          let edge = 2;
          for (const w of g.walls) edge = Math.min(edge, rectDist(x, y, w));
          for (const s of g.stacks) edge = Math.min(edge, Math.hypot(x - s.x, y - s.y) - STACK_R);
          cell = { spot: parkingSpot(g, bot, p, true), hallway: inHallway(g, p, bot.navRadius ?? BOT_R),
            edge: Math.max(0, edge), hallCost: hallwayParkingCost(g, p, bot.navRadius ?? BOT_R) };
          cellCache.set(key, cell);
        }
        if (!cell.spot || !allow && cell.hallway) return Infinity;
        return cost * 0.4 + cell.edge + (allow ? cell.hallCost : 0);
      }, null, null, { scoreBound: (cost) => cost * 0.4 }), () => parkingSpot(g, bot, bot, false));
      bot.path = inHallway(g, path.at(-1) || bot, bot.navRadius ?? BOT_R)
        && parkingSpot(g, bot, previous.at(-1) || bot) && !betterHallwayWait(g, bot, previous, path) ? previous : path;
      bot.loiter = true;
      bot.repath = bot.path.length || inTruck ? LOITER_RETRY : 3;
    } else {
      bot.repath = LOITER_RETRY;
    }
    if (bot.companionRoute && bot.path.length) bot.goal = bot.path.at(-1);
  }
  if (bot.path.length || bot.passing) { followPath(g, bot, SPEED * boostFactor(g, bot) * dt, dt); pushOut(g, bot); }
  else if (trucks.length) {
    const truck = trucks.reduce((best, t) => Math.hypot(t.fl.x - bot.x, t.fl.y - bot.y) < Math.hypot(best.fl.x - bot.x, best.fl.y - bot.y) ? t : best);
    const aim = toWorld(truck.fl, -0.7, 0);
    turnTo(bot, Math.atan2(aim.y - bot.y, aim.x - bot.x), dt);
  }
}

export function goHome(g, bot, dt) {
  const speed = SPEED * boostFactor(g, bot);
  const lane = botLane(g.hatch);
  bot.goal = { x: lane.x, y: lane.y };
  if (bot.planKey !== 'home') { bot.planKey = 'home'; bot.repath = 0; }
  if (!requestHatch(g, bot)) {
    bot.goal = null;
    const blocked = blockedAhead(g, bot);
    if (!bot.waiting || bot.repath <= 0 || blocked) {
      if (requestRouteTicket(g, bot)) {
        const end = bot.path.at(-1) || bot;
        if (!bot.waiting || blocked || !clearBotSpot(g, bot, end) || waitingPenalty(g, bot, end) > 0
          || inHallway(g, end, bot.navRadius ?? BOT_R)) {
          const path = waitPlan(g, bot, buildGrid(g, 0.45, bot === g.tapeBot, bot));
          if (!bot.waiting || blocked || !clearBotSpot(g, bot, end) || waitingPenalty(g, bot, end) > 0
            || !inHallway(g, path.at(-1) || bot, bot.navRadius ?? BOT_R)
            || betterHallwayWait(g, bot, bot.path, path)) bot.path = path;
          bot.passing = null;
        }
      } else {
        if (blocked) { bot.path = []; bot.passing = null; }
        bot.waiting = true;
      }
      bot.repath = LOITER_RETRY;
    }
    bot.waiting = true;
    followPath(g, bot, speed * dt, dt);
    pushOut(g, bot);
    bot.stuckTime = 0; bot.stuckAnchor = null;
    return;
  }
  if (bot.waiting) { bot.path = []; bot.passing = null; bot.repath = 0; }
  const blocked = routeReady(g, bot) && blockedAhead(g, bot);
  if (blocked) bot.repath = 0;
  if (bot.repath <= 0 && routeReady(g, bot) && Math.hypot(lane.x - bot.x, lane.y - bot.y) > 0.15) {
    if (!requestRouteTicket(g, bot)) {
      if (blocked || !bot.path.length) { if (blocked) { bot.path = []; bot.passing = null; } bot.waiting = true; }
    } else {
    const grid = buildGrid(g, 0.45, bot === g.tapeBot, bot);
    const score = (x, y, c) => Math.hypot(x - lane.x, y - lane.y) * 10 + c * 0.02;
    const scoreBound = (cost) => cost * 0.02;
    const goal = { ...lane, radius: 0.2, maxNodes: 3000 << Math.min(bot.routeFailures || 0, 3) };
    const maxCost = routeMaxCost(g), stats = {};
    bot.path = plan(grid, bot, maxCost, score, goal, null, { scoreBound, stats });
    const end = bot.path.at(-1) || bot;
    const reached = Math.hypot(end.x - lane.x, end.y - lane.y) < 0.2;
    // Budget exhaustion with progress toward home is not a failed route (see
    // worker.js), and the yield/truck fallbacks must not hijack the partial
    // route just because a stack beside the bot reads as blocked ahead.
    const partial = !reached && (stats.capped || stats.costPruned) && bot.path.length
      && Math.hypot(end.x - lane.x, end.y - lane.y) < Math.hypot(bot.x - lane.x, bot.y - lane.y) - 1;
    const skipFallbacks = partial;
    if (!skipFallbacks && !reached && yieldToBots(g, bot, score, (p) => Math.hypot(p.x - lane.x, p.y - lane.y) < 0.2, grid, bot === g.tapeBot, goal, scoreBound, maxCost)) return;
    const truckBlocked = !skipFallbacks && !reached && reachableWithoutTrucks(g, bot, score,
      (p) => Math.hypot(p.x - lane.x, p.y - lane.y) < 0.2, bot === g.tapeBot, goal, scoreBound, maxCost);
    if (truckBlocked) {
      startTruckWait(g, bot, grid, score, bot === g.tapeBot, goal, scoreBound, null, maxCost);
      return;
    }
    if (partial) bot.routeRetryAt = g.clock + REPLAN;
    else routeResult(g, bot, reached);
    if (bot.routeFailed) return;
    bot.waiting = false;
    bot.repath = bot.path.length ? KEEP_ROUTE : REPLAN;
    }
  }
  const start = { x: bot.x, y: bot.y };
  const left = followPath(g, bot, speed * dt, dt);
  if (!bot.path.length && left > 0) {
    const dx = lane.x - bot.x, dy = lane.y - bot.y, d = Math.hypot(dx, dy);
    if (d > 1e-6 && d < 0.5 && Math.abs(turnAfterPath(bot, Math.atan2(dy, dx), dt)) < TURN_FIRST) moveBot(g, bot, bot.x + dx / d * Math.min(left, d), bot.y + dy / d * Math.min(left, d));
    else if (d >= 0.5 && bot.repath > REPLAN) bot.repath = REPLAN;
  }
  pushOut(g, bot);
  if (!bot.waiting) watchStuck(g, bot, dt, start, (bot.motionSpeed || 0) * dt);
  if (bot.routeFailed) return;
  if (Math.hypot(lane.x - bot.x, lane.y - bot.y) < 0.2 && !bot.path.length) {
    if (hatchBlocked(g, bot)) {
      if (routeReady(g, bot)) {
        if (!hatchBlocked(g, bot, true)) {
          if (!requestRouteTicket(g, bot)) return;
          const grid = buildGrid(g, 0.45, bot === g.tapeBot, bot);
          startTruckWait(g, bot, grid, (x, y, cost) => Math.hypot(x - lane.x, y - lane.y) * 10 + cost * 0.02,
            bot === g.tapeBot, { ...lane, radius: 0.2 });
        } else routeResult(g, bot, false);
      }
    } else retract(g, bot, dt);
  }
}
