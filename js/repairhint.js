import { repairable } from './repair.js';
import { COLORS } from './level.js';
import { zoneDone, carriedDrawH, carriedWorldOffs } from './game.js';
import { FL, toWorld } from './forklift.js';
import { BOX_HALF_X, halfY, LEVEL_H } from './geom.js';
import { pairedDoorDirections } from './doorways.js';

// GPS guidance for repairable cargo and matching-colour drop zones. Pure view state, never part of `g`.
export const REPAIRED_KEY = 'forklift-repaired';

// Any carried cargo the station can repair (plain 1×1 boxes and oil barrels; no big boxes).
export const repairArrowWanted = (g) => !!g.repair && g.status === 'play' && !!g.carried?.length
  && g.carriedPen?.some((pen) => pen?.crash > 0 && repairable(pen) && (!g.hard || pen.reportedDamage));
export const repairHintWanted = (g, repaired) => !repaired && repairArrowWanted(g);

const inside = (p, r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
const roomAt = (g, p) => (g.rooms || []).findIndex((room) => inside(p, room));
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const DOOR_SWITCH_DISTANCE = 3;
const roomDistance = (p, room) => Math.hypot(
  Math.max(room.x - p.x, 0, p.x - room.x - room.w),
  Math.max(room.y - p.y, 0, p.y - room.y - room.h),
);
const center = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

function doorLinks(g) {
  const links = g.rooms.map(() => []);
  const directions = pairedDoorDirections(g.rooms || [], g.doors || []);
  for (let door = 0; door < g.doors.length; door++) {
    const d = g.doors[door], vertical = d.w < d.h, p = center(d);
    const a = roomAt(g, vertical ? { x: d.x - 0.01, y: p.y } : { x: p.x, y: d.y - 0.01 });
    const b = roomAt(g, vertical ? { x: d.x + d.w + 0.01, y: p.y } : { x: p.x, y: d.y + d.h + 0.01 });
    if (a < 0 || b < 0 || a === b) continue;
    const direction = directions.get(door);
    if (direction === undefined) {
      links[a].push({ room: b, door }); links[b].push({ room: a, door });
      continue;
    }
    const ca = center(g.rooms[a]), cb = center(g.rooms[b]);
    const forward = vertical ? ca.x < cb.x : ca.y < cb.y;
    if (direction === (forward ? 1 : -1)) links[a].push({ room: b, door });
    else links[b].push({ room: a, door });
  }
  return links;
}

function doorRoute(g, links, starts, end, destination) {
  const queue = starts.map((room) => ({ room, point: g.fl, doors: [], distance: 0 }));
  const costs = new Map();
  let best = null;
  while (queue.length) {
    queue.sort((a, b) => a.distance - b.distance);
    const step = queue.shift();
    if (best && step.distance >= best.distance) continue;
    if (step.room === end) {
      const distance = step.distance + dist(step.point, destination);
      if (!best || distance < best.distance) best = { doors: step.doors, distance };
      continue;
    }
    for (const link of links[step.room]) {
      const point = center(g.doors[link.door]), distance = step.distance + dist(step.point, point);
      const key = `${link.room}:${link.door}`;
      if (distance >= (costs.get(key) ?? Infinity)) continue;
      costs.set(key, distance);
      queue.push({ room: link.room, point, doors: [...step.doors, link.door], distance });
    }
  }
  return best;
}

function routeInfo(g, destination) {
  const direct = { doors: [], distance: dist(g.fl, destination) };
  if (!g.rooms?.length || !g.doors?.length) return direct;
  const goal = roomAt(g, destination), at = roomAt(g, g.fl);
  if (goal < 0) return direct;
  const starts = at >= 0 ? [at] : g.rooms.map((r, i) => ({ i, d: roomDistance(g.fl, r) }))
    .sort((a, b) => a.d - b.d).filter((r, _, all) => r.d <= all[0].d + 0.01).map((r) => r.i);
  return doorRoute(g, doorLinks(g), starts, goal, destination) || direct;
}

// Switch waypoints within three tiles along the shortest doorway-centre route.
function routeTarget(g, destination, route) {
  if (!destination || dist(g.fl, destination) <= 3) return null;
  const door = (route || routeInfo(g, destination)).doors.find((i) => dist(g.fl, center(g.doors[i])) > DOOR_SWITCH_DISTANCE);
  return door === undefined ? destination : center(g.doors[door]);
}

// Return the next doorway toward the repair station, or the station after the last doorway.
export const repairRouteTarget = (g) => routeTarget(g, g.repair);

// Route same-colour cargo toward the nearest unfinished matching drop zone.
export function colorRouteTarget(g) {
  if (g.status !== 'play' || !g.carried?.length || !g.carried.every((color) => color === g.carried[0])) return null;
  const color = g.carried[0];
  const zones = (g.zones || []).filter((zone) => zone.color === color && !zoneDone(g, zone));
  if (!zones.length) return null;
  const routes = zones.map((zone) => ({ zone, route: routeInfo(g, zone) }));
  routes.sort((a, b) => a.route.distance - b.route.distance);
  return routeTarget(g, routes[0].zone, routes[0].route);
}

const hint = { on: false, force: false, sorter: null, tip: false, repairGps: true, zoneGps: true };
// `force` is the barrel tutorial: arrow even for uninspected damage in Normal.
export const setRepairHint = (on, force = false) => { hint.on = on; hint.force = on && force; };
export const setSorterHint = (pad) => { hint.sorter = pad || null; };
export const repairHintOn = () => hint.on;
export const setRepairTip = (on) => { hint.tip = on; };
export const repairTipVisible = () => hint.tip;
export const setGpsOptions = (repair, zone) => { hint.repairGps = repair; hint.zoneGps = zone; };
export const gpsTargets = (g) => ({
  repair: hint.repairGps && hint.on && (hint.force || repairArrowWanted(g)) ? repairRouteTarget(g) : null,
  sorter: hint.sorter ? routeTarget(g, hint.sorter) : null,
  zone: hint.zoneGps ? colorRouteTarget(g) : null,
});

const arrowPoses = new WeakMap();
const angleDelta = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// Exact underdamped spring step; view-only poses stay independent per truck and arrow.
export function gpsArrowAngle(g, channel, target) {
  const owner = g.truck || g.fl;
  let poses = arrowPoses.get(owner);
  if (!poses) { poses = new Map(); arrowPoses.set(owner, poses); }
  let pose = poses.get(channel);
  const dt = pose ? g.clock - pose.clock : 0;
  if (!pose || dt < 0 || dt > 1) {
    pose = { angle: target, velocity: 0, clock: g.clock };
    poses.set(channel, pose);
  } else if (dt > 0) {
    const error = angleDelta(pose.angle - target), decay = Math.exp(-6 * dt);
    const co = Math.cos(8 * dt), si = Math.sin(8 * dt);
    pose.angle = pose.angle - error + decay * (error * co + (pose.velocity + 6 * error) * si / 8);
    pose.velocity = decay * (pose.velocity * co - (6 * pose.velocity + 100 * error) * si / 8);
    pose.clock = g.clock;
  }
  return pose.angle;
}

const BLINK = 0.5; // seconds per phase of the blinking minimap marker
export const repairBlink = (clock) => Math.floor(clock / BLINK) % 2 === 0;

// Small outlined arrow at (x, y) pointing along screen angle `ang`, `size` px (or world units) long.
export function drawHintArrow(ctx, x, y, ang, size, clock, color = '#42a5f5') {
  const k = size * (1 + 0.12 * Math.sin(clock * 6));
  ctx.save();
  ctx.translate(x, y); ctx.rotate(ang);
  ctx.beginPath();
  ctx.moveTo(k * 0.6, 0); ctx.lineTo(-k * 0.1, -k * 0.5); ctx.lineTo(-k * 0.1, -k * 0.2); ctx.lineTo(-k * 0.6, -k * 0.2);
  ctx.lineTo(-k * 0.6, k * 0.2); ctx.lineTo(-k * 0.1, k * 0.2); ctx.lineTo(-k * 0.1, k * 0.5); ctx.closePath();
  ctx.fillStyle = color; ctx.fill();
  ctx.strokeStyle = '#111'; ctx.lineWidth = size / 8; ctx.lineJoin = 'round'; ctx.stroke();
  ctx.restore();
}

export function drawHintWrench(ctx, x, y, size) {
  ctx.save();
  ctx.font = `${Math.max(12, size)}px sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('🔧', x, y);
  ctx.restore();
}

export function carriedGpsBounds(g, proj) {
  if (!g.carried?.length) return null;
  const base = toWorld(g.fl, FL.carryX, 0), offsets = carriedWorldOffs(g), points = [];
  const height = carriedDrawH(g) ?? 0;
  for (let i = 0; i < g.carried.length; i++) {
    const off = offsets[i] || { x: 0, y: 0 };
    const pose = { x: base.x + off.x, y: base.y + off.y, a: g.fl.a + (g.carriedRots?.[i] ?? g.carriedRel ?? 0) };
    for (const x of [-BOX_HALF_X, BOX_HALF_X]) for (const y of [-halfY(g.carriedPen?.[i]), halfY(g.carriedPen?.[i])]) {
      const corner = toWorld(pose, x, y);
      for (const z of [(height + i) * LEVEL_H, (height + i + 1) * LEVEL_H]) {
        const p = proj(corner.x, corner.y, z);
        if (p && p[2] > 0.1) points.push(p);
      }
    }
  }
  if (!points.length) return null;
  return {
    left: Math.min(...points.map((p) => p[0])), right: Math.max(...points.map((p) => p[0])),
    top: Math.min(...points.map((p) => p[1])), bottom: Math.max(...points.map((p) => p[1])),
  };
}

// Both virtual arrow tails start at the stack centre; only the markers outside its outline are drawn.
export function drawGpsStackArrow(ctx, bounds, target, size, clock, color, wrench = false, g = null) {
  const cx = (bounds.left + bounds.right) / 2, cy = (bounds.top + bounds.bottom) / 2;
  const targetAngle = Math.atan2(target[1] - cy, target[0] - cx);
  const angle = g ? gpsArrowAngle(g, wrench ? 'stack-repair' : 'stack-zone', targetAngle) : targetAngle;
  const dx = Math.cos(angle), dy = Math.sin(angle);
  const edge = Math.min((bounds.right - bounds.left) / 2 / (Math.abs(dx) || 1e-9),
    (bounds.bottom - bounds.top) / 2 / (Math.abs(dy) || 1e-9));
  const distance = edge + size * (wrench ? 1.85 : 0.75);
  drawHintArrow(ctx, cx + dx * distance, cy + dy * distance, angle, size, clock, color);
  if (wrench) drawHintWrench(ctx, cx + dx * (distance - size * 1.25), cy + dy * (distance - size * 1.25), size);
}

// Pulsing blue halo of radius r around (x, y).
export function drawHintGlow(ctx, x, y, r, clock) {
  const k = 0.75 + 0.25 * Math.sin(clock * 5), gr = ctx.createRadialGradient(x, y, r * 0.3, x, y, r * k);
  gr.addColorStop(0, 'rgba(66,165,245,0.55)'); gr.addColorStop(1, 'rgba(66,165,245,0)');
  ctx.fillStyle = gr;
  ctx.beginPath(); ctx.arc(x, y, r * k, 0, Math.PI * 2); ctx.fill();
}

// Dashboard directions stay truck-relative; only changes in world bearing are sprung.
export function drawGpsDashboard(ctx, g, x, y, w, h) {
  const { repair, sorter, zone } = gpsTargets(g);
  if (g.truck?.gone || (!repair && !sorter && !zone)) return;
  const size = Math.max(14, Math.min(32, Math.min(w, h) * 0.055));
  const cx = x + w / 2, cy = y + h * 0.7;
  const direction = (target, channel) => {
    const bearing = Math.atan2(target.y - g.fl.y, target.x - g.fl.x);
    return gpsArrowAngle(g, channel, bearing) - g.fl.a - Math.PI / 2;
  };
  if (repair) {
    const rx = cx - size * 1.8;
    drawHintArrow(ctx, rx, cy, direction(repair, 'dashboard-repair'), size, g.clock, '#f57c00');
    drawHintWrench(ctx, rx, cy + size * 1.25, size);
  }
  if (sorter) {
    drawHintArrow(ctx, cx, cy - size * 1.8, direction(sorter, 'dashboard-sorter'), size, g.clock, '#42a5f5');
  }
  if (zone) {
    drawHintArrow(ctx, cx + size * 1.8, cy, direction(zone, 'dashboard-zone'), size, g.clock, COLORS[g.carried[0]]);
  }
}
