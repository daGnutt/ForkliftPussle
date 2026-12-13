const cache = new WeakMap();
const EPS = 1e-7;
const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

function hull(points) {
  points.sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (pts) => {
    const out = [];
    for (const p of pts) {
      while (out.length > 1 && cross(out.at(-2), out.at(-1), p) <= EPS) out.pop();
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return [...half(points), ...half([...points].reverse())];
}

function openings(room, doors) {
  const out = [];
  doors.forEach((d, door) => {
    const vertical = d.w < d.h;
    const lo = Math.max(vertical ? room.y : room.x, vertical ? d.y : d.x);
    const hi = Math.min(vertical ? room.y + room.h : room.x + room.w, vertical ? d.y + d.h : d.x + d.w);
    if (hi - lo <= EPS) return;
    const sides = vertical
      ? [['left', room.x, d.x + d.w], ['right', room.x + room.w, d.x]]
      : [['top', room.y, d.y + d.h], ['bottom', room.y + room.h, d.y]];
    for (const [wall, edge, face] of sides) {
      if (Math.abs(edge - face) > EPS) continue;
      const points = vertical ? [{ x: edge, y: lo }, { x: edge, y: hi }]
        : [{ x: lo, y: edge }, { x: hi, y: edge }];
      out.push({ door, wall, points });
    }
  });
  return out;
}

export function roomHallways(g) {
  const rooms = g.rooms || [], doors = g.doors || [];
  const key = JSON.stringify([rooms, doors]);
  const previous = cache.get(g.root || g);
  if (previous?.key === key) return previous.hallways;
  const hallways = [];
  rooms.forEach((room, index) => {
    const entries = openings(room, doors);
    for (let i = 0; i < entries.length; i++) for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i], b = entries[j];
      if (a.wall === b.wall || a.door === b.door) continue;
      // Opening endpoints lie on the room boundary, so their hull is already clipped.
      const points = hull([...a.points, ...b.points]);
      if (points.length >= 3) hallways.push({ room: index, doors: [a.door, b.door], points });
    }
  });
  cache.set(g.root || g, { key, hallways });
  return hallways;
}

export function hallwayOverlap(g, p, radius = 0) {
  return roomHallways(g).filter(({ points }) => {
    let inside = true;
    for (let i = 0; i < points.length; i++) {
      const a = points[i], b = points[(i + 1) % points.length];
      if (cross(a, b, p) < -EPS) inside = false;
      const dx = b.x - a.x, dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
      if (Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy) <= radius + EPS) return true;
    }
    return inside;
  }).length;
}

export const inHallway = (g, p, radius = 0) => hallwayOverlap(g, p, radius) > 0;
export const hallwayParkingCost = (g, p, radius = 0) => hallwayOverlap(g, p, radius) * 0.75;

export function preferHallwayClear(g, bot, search, canStay = () => false) {
  if (!roomHallways(g).length) return search(true);
  const clear = search(false);
  if (Array.isArray(clear) && !clear.length && canStay()) return clear;
  return clear && (!Array.isArray(clear) || clear.length) ? clear : search(true);
}
