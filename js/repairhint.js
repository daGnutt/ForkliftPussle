import { repairable } from './repair.js';
import { COLORS } from './level.js';
import { zoneDone, carriedDrawH, carriedWorldOffs } from './game.js';
import { FL, toWorld } from './forklift.js';
import { BOX_HALF_X, halfY, LEVEL_H } from './geom.js';

// GPS guidance for repairable cargo and matching-colour drop zones. Pure view state, never part of `g`.
export const REPAIRED_KEY = 'forklift-repaired';

// Any carried box the station can repair (plain 1×1: no big boxes or oil barrels).
export const repairArrowWanted = (g) => !!g.repair && g.status === 'play' && !!g.carried?.length
  && g.carriedPen?.some((pen) => pen?.crash > 0 && repairable(pen));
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
  for (let door = 0; door < g.doors.length; door++) {
    const d = g.doors[door], vertical = d.w < d.h, p = center(d);
    const a = roomAt(g, vertical ? { x: d.x - 0.01, y: p.y } : { x: p.x, y: d.y - 0.01 });
    const b = roomAt(g, vertical ? { x: d.x + d.w + 0.01, y: p.y } : { x: p.x, y: d.y + d.h + 0.01 });
    if (a < 0 || b < 0 || a === b) continue;
    links[a].push({ room: b, door }); links[b].push({ room: a, door });
  }
  return links;
}

function doorRoute(links, start, end) {
  const parent = new Map([[start, null]]), queue = [start];
  for (let i = 0; i < queue.length && !parent.has(end); i++) {
    for (const link of links[queue[i]]) {
      if (parent.has(link.room)) continue;
      parent.set(link.room, { room: queue[i], door: link.door });
      queue.push(link.room);
    }
  }
  if (!parent.has(end)) return null;
  const doors = [];
  for (let room = end; room !== start;) {
    const prev = parent.get(room);
    doors.push(prev.door);
    room = prev.room;
  }
  return doors.reverse();
}

// Return the next doorway on the room-graph route, switching targets within three tiles, or the goal after the last doorway.
function routeTarget(g, destination) {
  if (!destination || dist(g.fl, destination) <= 3) return null;
  if (!g.rooms?.length || !g.doors?.length) return destination;
  const goal = roomAt(g, destination), at = roomAt(g, g.fl);
  if (goal < 0) return destination;
  const starts = at >= 0 ? [at] : g.rooms.map((r, i) => ({ i, d: roomDistance(g.fl, r) }))
    .sort((a, b) => a.d - b.d).filter((r, _, all) => r.d <= all[0].d + 0.01).map((r) => r.i);
  const links = doorLinks(g);
  const routes = starts.map((start) => doorRoute(links, start, goal)).filter((route) => route);
  if (!routes.length) return destination;
  const nextDoor = (route) => route.find((i) => dist(g.fl, center(g.doors[i])) > DOOR_SWITCH_DISTANCE);
  const nextDistance = (route) => {
    const door = nextDoor(route);
    return dist(g.fl, door === undefined ? destination : center(g.doors[door]));
  };
  routes.sort((a, b) => a.length - b.length || nextDistance(a) - nextDistance(b));
  const door = nextDoor(routes[0]);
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
  zones.sort((a, b) => dist(g.fl, routeTarget(g, a) || a) - dist(g.fl, routeTarget(g, b) || b));
  return routeTarget(g, zones[0]);
}

const hint = { on: false, tip: false, repairGps: true, zoneGps: true };
export const setRepairHint = (on) => { hint.on = on; };
export const repairHintOn = () => hint.on;
export const setRepairTip = (on) => { hint.tip = on; };
export const repairTipVisible = () => hint.tip;
export const setGpsOptions = (repair, zone) => { hint.repairGps = repair; hint.zoneGps = zone; };
export const gpsTargets = (g) => ({
  repair: hint.repairGps && hint.on && repairArrowWanted(g) ? repairRouteTarget(g) : null,
  zone: hint.zoneGps ? colorRouteTarget(g) : null,
});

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
export function drawGpsStackArrow(ctx, bounds, target, size, clock, color, wrench = false) {
  const cx = (bounds.left + bounds.right) / 2, cy = (bounds.top + bounds.bottom) / 2;
  const angle = Math.atan2(target[1] - cy, target[0] - cx), dx = Math.cos(angle), dy = Math.sin(angle);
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

// Cabin fallback for cargo outside the view: retain the route direction even when the arrows overlap.
export function drawGpsEdgeArrows(ctx, g, x, y, w, h) {
  const { repair, zone } = gpsTargets(g);
  if (!repair && !zone) return;
  const size = Math.max(14, Math.min(w, h) * 0.07), ex = w / 2 - size * 1.6, ey = h / 2 - size * 1.6;
  const atEdge = (dx, dy) => {
    const k = Math.min(ex / (Math.abs(dx) || 1e-9), ey / (Math.abs(dy) || 1e-9));
    return { x: x + w / 2 + dx * k, y: y + h / 2 + dy * k };
  };
  const direction = (target) => {
    const rel = Math.atan2(target.y - g.fl.y, target.x - g.fl.x) - g.fl.a;
    return { dx: Math.sin(rel), dy: -Math.cos(rel) };
  };
  const repairDir = repair ? direction(repair) : null, zoneDir = zone ? direction(zone) : null;
  const repairPos = repairDir && atEdge(repairDir.dx, repairDir.dy);
  const zonePos = zoneDir && atEdge(zoneDir.dx, zoneDir.dy);
  if (repairPos) {
    drawHintArrow(ctx, repairPos.x, repairPos.y, Math.atan2(repairDir.dy, repairDir.dx), size, g.clock, '#f57c00');
    drawHintWrench(ctx, repairPos.x - repairDir.dx * size * 1.25, repairPos.y - repairDir.dy * size * 1.25, size);
  }
  if (zonePos) {
    drawHintArrow(ctx, zonePos.x, zonePos.y, Math.atan2(zoneDir.dy, zoneDir.dx), size, g.clock, COLORS[g.carried[0]]);
  }
}
