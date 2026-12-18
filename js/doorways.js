export const DOOR_APPROACH = 1.8;

export function roomAtPoint(rooms, p) {
  return rooms.findIndex((room) => p.x >= room.x && p.x <= room.x + room.w && p.y >= room.y && p.y <= room.y + room.h);
}

export function doorwayConnections(rooms, doors) {
  const connections = [];
  for (const [index, door] of doors.entries()) {
    const vertical = door.h > door.w, x = door.x + door.w / 2, y = door.y + door.h / 2;
    const a = roomAtPoint(rooms, vertical ? { x: door.x - 0.01, y } : { x, y: door.y - 0.01 });
    const b = roomAtPoint(rooms, vertical ? { x: door.x + door.w + 0.01, y } : { x, y: door.y + door.h + 0.01 });
    if (a >= 0 && b >= 0 && a !== b) connections.push({ a, b, door, index });
  }
  return connections;
}

export function adjacentRoomIndices(rooms, doors, room) {
  const adjacent = new Set();
  for (const { a, b } of doorwayConnections(rooms, doors)) {
    if (a === room) adjacent.add(b);
    else if (b === room) adjacent.add(a);
  }
  return adjacent;
}

export function pairedDoorDirections(rooms, doors) {
  const pairs = new Map(), directions = new Map();
  for (const connection of doorwayConnections(rooms, doors)) {
    const a = Math.min(connection.a, connection.b), b = Math.max(connection.a, connection.b);
    const key = `${a}:${b}`;
    if (!pairs.has(key)) pairs.set(key, []);
    pairs.get(key).push({ ...connection, a, b });
  }
  for (const pair of pairs.values()) {
    if (pair.length !== 2) continue;
    const [first, second] = pair;
    const from = rooms[first.a], to = rooms[first.b];
    const dx = to.x + to.w / 2 - from.x - from.w / 2;
    const dy = to.y + to.h / 2 - from.y - from.h / 2;
    const midpoint = { x: (from.x + from.w / 2 + to.x + to.w / 2) / 2,
      y: (from.y + from.h / 2 + to.y + to.h / 2) / 2 };
    const rightX = -dy, rightY = dx;
    const side = ({ door }) => (door.x + door.w / 2 - midpoint.x) * rightX
      + (door.y + door.h / 2 - midpoint.y) * rightY;
    const firstIsRight = side(first) >= side(second);
    const rightDoor = firstIsRight ? first : second;
    for (const connection of pair) {
      const vertical = connection.door.h > connection.door.w;
      const sign = Math.sign(vertical ? dx : dy);
      if (sign) directions.set(connection.index, connection === rightDoor ? sign : -sign);
    }
  }
  return directions;
}

export function doorwayFrame(d) {
  const vertical = d.h > d.w;
  const x = d.x + d.w / 2, y = d.y + d.h / 2;
  return {
    x, y, vertical,
    span: vertical ? d.h : d.w,
    depth: vertical ? d.w : d.h,
    along: (p) => vertical ? p.x - x : p.y - y,
    across: (p) => vertical ? p.y - y : x - p.x,
    at: (along, right) => vertical ? { x: x + along, y: y + right } : { x: x - right, y: y + along },
    direction: (v) => vertical ? v.x : v.y,
  };
}

export const doorwayLane = (frame, radius = 0) => Math.max(0, Math.min(frame.span / 4, frame.span / 2 - radius - 0.1));

const ARROW_POINTS = [[-0.35, -0.09], [0.05, -0.09], [0.05, -0.2], [0.4, 0],
  [0.05, 0.2], [0.05, 0.09], [-0.35, 0.09]];

export function doorwayFlowArrow(d, direction) {
  const frame = doorwayFrame(d), sign = Math.sign(direction);
  if (!sign || frame.span < 1.6) return null;
  const scale = Math.min(1, frame.depth / 0.75);
  return ARROW_POINTS.map(([along, across]) => {
    const p = frame.at((along - 0.025) * scale * sign, across);
    return [p.x, p.y];
  });
}

export function doorwayArrows(d, directions = [-1, 1]) {
  const frame = doorwayFrame(d);
  if (frame.span < 1.6) return [];
  const arrows = [];
  for (const direction of directions) {
    arrows.push(ARROW_POINTS.map(([along, across]) => {
      const p = frame.at(-direction * (frame.depth / 2 + 0.9) + along * direction,
        doorwayLane(frame) * direction + across);
      return [p.x, p.y];
    }));
  }
  return arrows;
}
