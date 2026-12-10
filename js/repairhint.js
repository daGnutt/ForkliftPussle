import { repairable } from './repair.js';

// Onboarding hint for the repair station: carrying one damaged box shows a one-time pop-up plus a persistent route arrow, station glow,
// and blinking minimap marker. Pure view state, never part of `g`.
export const REPAIRED_KEY = 'forklift-repaired';

// Carrying exactly one damaged box that the station can repair (a plain 1×1: no big boxes, no oil barrels) on a level with a station.
export const repairArrowWanted = (g) => !!g.repair && g.status === 'play' && g.carried?.length === 1
  && g.carriedPen?.[0]?.crash > 0 && repairable(g.carriedPen[0]);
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

// Return the next doorway on the room-graph route, switching targets within three tiles, or the repair station after the last doorway.
export function repairRouteTarget(g) {
  if (!g.repair) return null;
  if (!g.rooms?.length || !g.doors?.length) return g.repair;
  const goal = roomAt(g, g.repair), at = roomAt(g, g.fl);
  if (goal < 0) return g.repair;
  const starts = at >= 0 ? [at] : g.rooms.map((r, i) => ({ i, d: roomDistance(g.fl, r) }))
    .sort((a, b) => a.d - b.d).filter((r, _, all) => r.d <= all[0].d + 0.01).map((r) => r.i);
  const links = doorLinks(g);
  const routes = starts.map((start) => doorRoute(links, start, goal)).filter((route) => route);
  if (!routes.length) return g.repair;
  const nextDoor = (route) => route.find((i) => dist(g.fl, center(g.doors[i])) > DOOR_SWITCH_DISTANCE);
  const nextDistance = (route) => {
    const door = nextDoor(route);
    return dist(g.fl, door === undefined ? g.repair : center(g.doors[door]));
  };
  routes.sort((a, b) => a.length - b.length || nextDistance(a) - nextDistance(b));
  const door = nextDoor(routes[0]);
  return door === undefined ? g.repair : center(g.doors[door]);
}

const hint = { on: false };
export const setRepairHint = (on) => { hint.on = on; };
export const repairHintOn = () => hint.on;

const BLINK = 0.5; // seconds per phase of the blinking minimap marker
export const repairBlink = (clock) => Math.floor(clock / BLINK) % 2 === 0;

// Small outlined arrow at (x, y) pointing along screen angle `ang`, `size` px (or world units) long.
export function drawHintArrow(ctx, x, y, ang, size, clock) {
  const k = size * (1 + 0.12 * Math.sin(clock * 6));
  ctx.save();
  ctx.translate(x, y); ctx.rotate(ang);
  ctx.beginPath();
  ctx.moveTo(k * 0.6, 0); ctx.lineTo(-k * 0.1, -k * 0.5); ctx.lineTo(-k * 0.1, -k * 0.2); ctx.lineTo(-k * 0.6, -k * 0.2);
  ctx.lineTo(-k * 0.6, k * 0.2); ctx.lineTo(-k * 0.1, k * 0.2); ctx.lineTo(-k * 0.1, k * 0.5); ctx.closePath();
  ctx.fillStyle = '#42a5f5'; ctx.fill();
  ctx.strokeStyle = '#111'; ctx.lineWidth = size / 8; ctx.lineJoin = 'round'; ctx.stroke();
  ctx.restore();
}

// Pulsing blue halo of radius r around (x, y).
export function drawHintGlow(ctx, x, y, r, clock) {
  const k = 0.75 + 0.25 * Math.sin(clock * 5), gr = ctx.createRadialGradient(x, y, r * 0.3, x, y, r * k);
  gr.addColorStop(0, 'rgba(66,165,245,0.55)'); gr.addColorStop(1, 'rgba(66,165,245,0)');
  ctx.fillStyle = gr;
  ctx.beginPath(); ctx.arc(x, y, r * k, 0, Math.PI * 2); ctx.fill();
}

// Cabin views: the arrow sits on the edge of the box (x, y, w, h), toward the next route waypoint relative to the truck.
export function drawRepairEdgeArrow(ctx, g, x, y, w, h) {
  const target = repairRouteTarget(g);
  if (!hint.on || !target) return;
  const rel = Math.atan2(target.y - g.fl.y, target.x - g.fl.x) - g.fl.a, dx = Math.sin(rel), dy = -Math.cos(rel);
  const size = Math.max(14, Math.min(w, h) * 0.07), ex = w / 2 - size * 1.6, ey = h / 2 - size * 1.6;
  const k = Math.min(ex / (Math.abs(dx) || 1e-9), ey / (Math.abs(dy) || 1e-9));
  drawHintArrow(ctx, x + w / 2 + dx * k, y + h / 2 + dy * k, Math.atan2(dy, dx), size, g.clock);
}
