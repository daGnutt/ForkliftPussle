import { BOX_HALF_X, halfY } from '../geom.js';
import { BOT_R, CELL, SPEED, FLEE_SPEED, BOT_DECELERATION, TURN_RATE, TURN_FIRST, FLEE_TURN_RATE, truckCalmDistance, approachingTrucks, botHeight, circlesOf, angDiff, turnTo, motionDistance, BOT_SPACE, BOT_WORK_SPACE, HATCH_CLEARANCE, hatchGap, rectDist, truckCircles, truckGap, inEndlessTruck, STACK_R, bots, botKey, botsCollide, outranks, tapeDeploying, boostFactor } from './common.js';
import { routeResult, MAX_ROUTE_FAILURES } from './recovery.js';
import { inHallway, hallwayParkingCost, preferHallwayClear } from '../hallways.js';
import { DOOR_APPROACH, adjacentRoomIndices, doorwayConnections, doorwayFrame, doorwayLane, pairedDoorDirections, roomAtPoint } from '../doorways.js';
// Drawing tape also requests passage from higher-priority bots.
export const canYield = (g, me, other) => other.show === 1 && (me === g.tapeBot && tapeDeploying(me) || outranks(g, me, other));

// Ordinary workers keep their working clearance unless a higher-priority worker displaces them.
const workingClearance = (g, me, other) => g.hard && !(me === g.tapeBot && tapeDeploying(me)) && other.state === 'working'
  && !(me.state === 'working' && outranks(g, me, other)) ? BOT_WORK_SPACE + 0.04 : 0;
const sorterReservations = (g, bot) => bot && bot !== g.sorterBot
  ? (g.sorterBot?.jobs || []).filter((job) => job.plan).map((job) => ({
    ...job.plan.center,
    r: Math.max(...[job.plan.anchor, ...job.plan.slots].map((p) => Math.hypot(p.x - job.plan.center.x, p.y - job.plan.center.y)))
      + Math.max(STACK_R, job.plan.cargoRadius || 0) + BOT_R,
  })) : [];
export const outsideSorterZones = (g, bot, p) => sorterReservations(g, bot).every((z) => Math.hypot(p.x - z.x, p.y - z.y) >= z.r);
export const clearWorkingSpot = (g, bot, p) => outsideSorterZones(g, bot, p) && bots(g).every((b) => {
  const space = workingClearance(g, bot, b);
  return b === bot || !(b.show > 0) || !space || Math.hypot(p.x - b.x, p.y - b.y) >= space;
});

export function nearBox(s, x, y, margin) {
  return s.layers.some((_, i) => {
    const off = s.offs?.[i] || { x: 0, y: 0 }, a = s.rots?.[i] ?? s.a ?? 0;
    const dx = x - s.x - off.x, dy = y - s.y - off.y, c = Math.cos(a), sn = Math.sin(a);
    return Math.abs(dx * c + dy * sn) < BOX_HALF_X + margin
      && Math.abs(-dx * sn + dy * c) < halfY(s.pen?.[i]) + margin;
  });
}

// Coarse room-to-room guidance: the centre of the first door on the room
// graph route from `from` to `goal`, or null when same room / no route.
// Lets a capped local A* aim at the next door (e.g. head south first)
// instead of exhausting its budget against the wrong wall.
// A point in the wall band between rooms belongs to no room; resolve it to
// the nearest room instead of giving up. Returning null there dropped the
// door guidance exactly where a truncated approach leg ends (level 126:
// the inspector ping-ponged between a door approach ending in the band and
// a partial viewpoint route back, forever). Nearest room keeps the route
// going: nearer the far side routes onward, nearer the near side re-aims
// at the same door.
export function roomWaypoint(g, from, goal) {
  if (!g.rooms?.length || !g.doors?.length) return null;
  const roomOf = (p) => {
    const room = roomAtPoint(g.rooms, p);
    if (room >= 0) return room;
    let best = -1, bestDist = Infinity;
    for (const [i, r] of g.rooms.entries()) {
      const d = rectDist(p.x, p.y, r);
      if (d < bestDist) { bestDist = d; best = i; }
    }
    return best;
  };
  const start = roomOf(from), target = roomOf(goal);
  if (start < 0 || target < 0 || start === target) return null;
  const conns = doorwayConnections(g.rooms, g.doors);
  const directions = pairedDoorDirections(g.rooms, g.doors);
  const centre = (door) => ({ x: door.x + door.w / 2, y: door.y + door.h / 2 });
  // Dijkstra over rooms, weighted by door-to-door travel distance, so the
  // first door is on the shortest room route, not just the fewest rooms.
  const dist = new Map([[start, 0]]), prev = new Map(), at = new Map([[start, from]]);
  const queue = [start];
  while (queue.length) {
    queue.sort((a, b) => dist.get(a) - dist.get(b));
    const room = queue.shift();
    for (const c of conns) {
      const next = c.a === room ? c.b : c.b === room ? c.a : null;
      if (next == null) continue;
      const dc = centre(c.door), fromPoint = at.get(room);
      // One-way doors: crossing against the flow costs the same 25 tiles
      // the local A* charges, so the waypoint is the entry door, not the
      // nearer exit door the bot would then trek to inside the room.
      const dir = directions.get(c.index);
      const vertical = c.door.h > c.door.w;
      const travel = Math.sign(vertical
        ? (g.rooms[next].x + g.rooms[next].w / 2) - (g.rooms[room].x + g.rooms[room].w / 2)
        : (g.rooms[next].y + g.rooms[next].h / 2) - (g.rooms[room].y + g.rooms[room].h / 2));
      const wrongWay = dir && travel && dir !== travel ? 25 : 0;
      const cost = dist.get(room) + wrongWay + Math.hypot(dc.x - fromPoint.x, dc.y - fromPoint.y)
        + (next === target ? Math.hypot(goal.x - dc.x, goal.y - dc.y) : 0);
      if (cost >= (dist.get(next) ?? Infinity)) continue;
      dist.set(next, cost); prev.set(next, { room, door: c.door }); at.set(next, dc);
      queue.push(next);
    }
  }
  if (!prev.has(target)) return null;
  let room = target, door = null, nextRoom = null;
  while (room !== start) { const step = prev.get(room); door = step.door; nextRoom = room; room = step.room; }
  if (!door) return null;
  // Aim past the door into the next room: stopping at its centre leaves the
  // bot on the threshold, where the next plan can turn it back.
  const c = centre(door), nr = g.rooms[nextRoom];
  const dx = nr.x + nr.w / 2 - c.x, dy = nr.y + nr.h / 2 - c.y;
  return door.w > door.h
    ? { x: c.x, y: c.y + Math.sign(dy || 1) * (door.h / 2 + 0.4) }
    : { x: c.x + Math.sign(dx || 1) * (door.w / 2 + 0.4), y: c.y };
}

export function buildGrid(g, margin, slim = false, avoidBots = null, ignoreTrucks = false, ignoreBots = false) {
  const radius = avoidBots?.navRadius ?? BOT_R;
  const nx = Math.ceil(g.w / CELL), ny = Math.ceil(g.h / CELL), blocked = new Uint8Array(nx * ny);
  const stamp = (x0, y0, x1, y1, hit) => {
    for (let j = Math.max(0, Math.floor(y0 / CELL)); j <= Math.min(ny - 1, Math.floor(y1 / CELL)); j++) {
      for (let i = Math.max(0, Math.floor(x0 / CELL)); i <= Math.min(nx - 1, Math.floor(x1 / CELL)); i++) {
        if (hit((i + 0.5) * CELL, (j + 0.5) * CELL)) blocked[j * nx + i] = 1;
      }
    }
  };
  const circle = (c, r) => stamp(c.x - r, c.y - r, c.x + r, c.y + r, (x, y) => Math.hypot(x - c.x, y - c.y) < r);
  for (const w of g.walls) {
    const m = slim ? 0.25 : radius + 0.05;
    stamp(w.x - m, w.y - m, w.x + w.w + m, w.y + w.h + m, (x, y) => rectDist(x, y, w) < m);
  }
  for (const s of g.stacks) {
    if (!slim) circle(s, STACK_R + radius);
    else {
      const r = 2 + Math.max(0, ...(s.offs || []).map((o) => Math.hypot(o.x, o.y)));
      stamp(s.x - r, s.y - r, s.x + r, s.y + r, (x, y) => nearBox(s, x, y, 0.2));
    }
  }
  for (const zone of sorterReservations(g, avoidBots)) circle(zone, zone.r);
  const fixed = blocked.slice(); // cells blocked by walls and boxes only (forklifts move away on their own)
  if (!ignoreTrucks) for (const c of truckCircles(g, false, avoidBots)) circle(c, c.r + radius + margin);
  if (avoidBots && !ignoreBots) for (const b of bots(g)) {
    if (b === avoidBots || b.show <= 0) continue;
    const workSpace = workingClearance(g, avoidBots, b);
    if (workSpace) circle(b, workSpace + 0.1);
    else if (botsCollide(g, avoidBots, b) && !canYield(g, avoidBots, b)) circle(b, BOT_SPACE + 0.1 + radius - BOT_R);
  }
  const doors = g.doors || [];
  return { nx, ny, blocked, fixed, doors, doorDirections: pairedDoorDirections(g.rooms || [], doors), radius };
}

export const cellOf = (grid, p) => ({ i: Math.max(0, Math.min(grid.nx - 1, Math.floor(p.x / CELL))), j: Math.max(0, Math.min(grid.ny - 1, Math.floor(p.y / CELL))) });
export const NB = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];

// Cells connected to the bot, ignoring the route's maximum distance.
// With stopIds, the BFS stops once every listed cell has been seen; cells
// beyond that stay 0, so a partial result must not be cached as complete.
export function reachableCells(grid, bot, stopIds = null) {
  const { nx, ny, blocked } = grid, s = cellOf(grid, bot);
  let start = s.j * nx + s.i;
  if (grid.fixed?.[start]) {
    const escape = nearestFree(grid, s);
    if (escape >= 0) start = escape;
  }
  const seen = new Uint8Array(nx * ny), queue = new Int32Array(nx * ny);
  let head = 0, tail = 0;
  seen[start] = 1; queue[tail++] = start;
  let unseen = stopIds ? new Set(stopIds) : null;
  if (unseen) { unseen.delete(start); if (!unseen.size) return seen; }
  while (head < tail) {
    const id = queue[head++], i = id % nx, j = (id - i) / nx;
    for (let d = 0; d < 8; d++) {
      const di = NB[d][0], dj = NB[d][1];
      const x = i + di, y = j + dj;
      if (x < 0 || y < 0 || x >= nx || y >= ny) continue;
      const next = y * nx + x;
      if (seen[next] || blocked[next]) continue;
      if (di && dj && (blocked[j * nx + x] || blocked[y * nx + i])) continue;
      seen[next] = 1; queue[tail++] = next;
      if (unseen && unseen.delete(next) && !unseen.size) return seen;
    }
  }
  return seen;
}

// Nearest unblocked cell (index) to cell `s`, ignoring obstacles on the way; -1 if the grid is full.
export function nearestFree(grid, s) {
  const { nx, ny, blocked } = grid, seen = new Uint8Array(nx * ny), q = [s.j * nx + s.i];
  seen[q[0]] = 1;
  for (let k = 0; k < q.length; k++) {
    const id = q[k];
    if (!blocked[id]) return id;
    const i = id % nx, j = (id - i) / nx;
    for (const [di, dj] of NB) {
      const ni = i + di, nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= nx || nj >= ny || seen[nj * nx + ni]) continue;
      seen[nj * nx + ni] = 1; q.push(nj * nx + ni);
    }
  }
  return -1;
}

// Dijkstra over free cells from `from`. `score(x, y, cost)` ranks cells (lower is better); the best cell within `maxCost` wins.
// Returns the waypoint list (world coordinates) to that cell, or []; score also receives the best score so far for pruning expensive checks.
export const pathLength = (from, path) => path.reduce((n, w, i) => n + Math.hypot(w.x - (i ? path[i - 1].x : from.x), w.y - (i ? path[i - 1].y : from.y)), 0);

function walkRoutes(grid, bot, maxCost, visit, cap = null) {
  const { nx, ny, blocked } = grid, n = nx * ny;
  const s = cellOf(grid, bot);
  let start = s.j * nx + s.i;
  const escape = grid.fixed?.[start] ? nearestFree(grid, s) : -1;
  if (escape >= 0) start = escape;
  const cost = new Float64Array(n).fill(Infinity);
  cost[start] = 0;
  const open = [[0, start]];
  const push = (item) => {
    let k = open.push(item) - 1;
    while (k > 0 && open[(k - 1) >> 1][0] > item[0]) {
      open[k] = open[(k - 1) >> 1]; k = (k - 1) >> 1;
    }
    open[k] = item;
  };
  const pop = () => {
    const top = open[0], last = open.pop();
    if (open.length) {
      let k = 0;
      for (;;) {
        let c = 2 * k + 1;
        if (c >= open.length) break;
        if (c + 1 < open.length && open[c + 1][0] < open[c][0]) c++;
        if (open[c][0] >= last[0]) break;
        open[k] = open[c]; k = c;
      }
      open[k] = last;
    }
    return top;
  };
  while (open.length) {
    const [c, id] = pop();
    if (c > cost[id]) continue;
    if (cap && c > cap()) return;
    const i = id % nx, j = (id - i) / nx;
    if (!blocked[id] && visit(id, i, j, c)) return;
    for (const [di, dj, w] of NB) {
      const ni = i + di, nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= nx || nj >= ny || blocked[nj * nx + ni]) continue;
      if (di && dj && (blocked[j * nx + ni] || blocked[nj * nx + i])) continue;
      const nc = c + w * CELL;
      if (nc > maxCost || nc >= cost[nj * nx + ni]) continue;
      cost[nj * nx + ni] = nc; push([nc, nj * nx + ni]);
    }
  }
}

// Shortest navigable route distance to a point (or to a free cell within `radius`).
// Unlike Euclidean distance, this follows walls and other moving obstacles on the bot grid.
export function routeDistance(grid, bot, point, radius = 1.5, maxCost = 80) {
  let best = Infinity;
  walkRoutes(grid, bot, maxCost, (_id, i, j, cost) => {
    if (Math.hypot((i + 0.5) * CELL - point.x, (j + 0.5) * CELL - point.y) > radius) return false;
    best = cost;
    return true;
  });
  return best;
}

// Search once for many targets instead of repeating Dijkstra for each one.
// onFound(index, cost) may return a cost cap: the walk stops once popped
// costs pass it, leaving farther points at Infinity. Callers that only need
// the argmin (cleaner skid pick) use it as exact branch-and-bound.
export function routeDistances(grid, bot, points, radius = 1.5, maxCost = 80, accept = null, onFound = null) {
  if (!points.length) return [];
  if (points.length === 1 && !accept) return [routeDistance(grid, bot, points[0], radius, maxCost)];
  if (onFound && !accept && radius > 0) {
    // Branch-and-bound callers stop the walk early, so building every
    // point's target disc up front (160 skid marks x ~113 cells) cost more
    // than the walk. Bucket the points and test the neighbourhood of each
    // popped cell instead; distances and the cap are unchanged.
    const distances = points.map(() => Infinity), buckets = new Map();
    for (const [index, point] of points.entries()) {
      const key = Math.floor(point.x / radius) + Math.floor(point.y / radius) * 4096;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(index);
    }
    let cap = Infinity, remaining = points.length;
    walkRoutes(grid, bot, maxCost, (_id, i, j, cost) => {
      const x = (i + 0.5) * CELL, y = (j + 0.5) * CELL;
      const bx = Math.floor(x / radius), by = Math.floor(y / radius);
      for (let bj = by - 1; bj <= by + 1; bj++) for (let bi = bx - 1; bi <= bx + 1; bi++) {
        const bucket = buckets.get(bi + bj * 4096);
        if (!bucket) continue;
        for (const index of bucket) {
          if (distances[index] !== Infinity) continue;
          const point = points[index];
          if (Math.hypot(x - point.x, y - point.y) > radius) continue;
          distances[index] = cost;
          remaining--;
          cap = Math.min(cap, onFound(index, cost) ?? Infinity);
        }
      }
      return remaining === 0;
    }, () => cap);
    return distances;
  }
  const { nx, ny, blocked } = grid, targets = new Map(), distances = points.map(() => Infinity);
  let remaining = 0;
  for (const [index, point] of points.entries()) {
    let hasCell = false;
    const minI = Math.max(0, Math.ceil((point.x - radius) / CELL - 0.5));
    const maxI = Math.min(nx - 1, Math.floor((point.x + radius) / CELL - 0.5));
    const minJ = Math.max(0, Math.ceil((point.y - radius) / CELL - 0.5));
    const maxJ = Math.min(ny - 1, Math.floor((point.y + radius) / CELL - 0.5));
    for (let j = minJ; j <= maxJ; j++) for (let i = minI; i <= maxI; i++) {
      const id = j * nx + i;
      const x = (i + 0.5) * CELL, y = (j + 0.5) * CELL;
      if (blocked[id] || Math.hypot(x - point.x, y - point.y) > radius || accept && !accept(x, y, index)) continue;
      if (!targets.has(id)) targets.set(id, []);
      targets.get(id).push(index);
      hasCell = true;
    }
    if (hasCell) remaining++;
  }
  if (!remaining) return distances;
  let cap = Infinity;
  walkRoutes(grid, bot, maxCost, (id, _i, _j, cost) => {
    const candidates = targets.get(id);
    if (!candidates) return false;
    for (const index of candidates) {
      if (distances[index] !== Infinity) continue;
      distances[index] = cost;
      remaining--;
      if (onFound) cap = Math.min(cap, onFound(index, cost) ?? Infinity);
    }
    return remaining === 0;
  }, onFound ? () => cap : null);
  return distances;
}

const DOOR_ROUTE_APPROACH = 3.5;
const DOOR_FLOW_PREFERENCE = 25;
const doorwayFrames = new WeakMap();

function cachedDoorwayFrame(door) {
  const cached = doorwayFrames.get(door);
  if (cached && cached.x === door.x && cached.y === door.y && cached.w === door.w && cached.h === door.h) return cached.frame;
  const frame = doorwayFrame(door);
  doorwayFrames.set(door, { x: door.x, y: door.y, w: door.w, h: door.h, frame });
  return frame;
}

function routeDoorways(grid, from, path) {
  const points = [from, ...path], crossings = [];
  for (const [index, door] of (grid.doors || []).entries()) {
    const frame = doorwayFrame(door), offset = doorwayLane(frame, grid.radius ?? BOT_R);
    if (offset <= 0.1 || frame.span < 2 * (grid.radius ?? BOT_R) + 0.4) continue;
    if (Math.abs(frame.along(points.at(-1))) <= frame.depth / 2 + DOOR_APPROACH
      && Math.abs(frame.across(points.at(-1))) < frame.span / 2) continue;
    for (let i = 1; i < points.length; i++) {
      const a = frame.along(points[i - 1]), b = frame.along(points[i]);
      if (a === b || a * b > 0) continue;
      const t = -a / (b - a);
      const across = frame.across(points[i - 1]) * (1 - t) + frame.across(points[i]) * t;
      if (Math.abs(across) >= frame.span / 2) continue;
      crossings.push({ door, frame, offset, sign: Math.sign(b - a), direction: grid.doorDirections?.get(index) });
      break;
    }
  }
  return crossings;
}

function doorwayRoutePenalty(doors, point, distance) {
  let penalty = 0;
  for (const { frame, offset, sign, direction } of doors) {
    if (direction === sign) continue; // one-way door travelled with the flow: full width, no keep-right
    const along = frame.along(point) * sign, across = frame.across(point) * sign;
    if (along < -DOOR_ROUTE_APPROACH || along > frame.depth / 2 || Math.abs(across) > frame.span / 2 + 2) continue;
    penalty += 2 * distance * Math.max(0, Math.min(1, (offset - across) / offset));
  }
  return penalty;
}

function doorwayDirectionPenalty(rules, fx, fy, tx, ty) {
  if (!rules.length) return 0;
  let penalty = 0;
  for (const [frame, direction] of rules) {
    // Cheap reject: a crossing edge starts within one cell of the door centre
    // line and within the span; most A* edges are nowhere near a door.
    if (frame.vertical ? Math.abs(fx - frame.x) > CELL || Math.abs(fy - frame.y) > frame.span / 2 + CELL
      : Math.abs(fy - frame.y) > CELL || Math.abs(fx - frame.x) > frame.span / 2 + CELL) continue;
    const from = { x: fx, y: fy }, to = { x: tx, y: ty };
    const a = frame.along(from), b = frame.along(to);
    const crossing = a < 0 && b >= 0 || a === 0 && b > 0 ? 1
      : a > 0 && b <= 0 || a === 0 && b < 0 ? -1 : 0;
    if (!crossing) continue;
    const t = Math.max(0, Math.min(1, -a / (b - a)));
    const across = frame.across(from) * (1 - t) + frame.across(to) * t;
    if (Math.abs(across) < frame.span / 2 && crossing !== direction) penalty += DOOR_FLOW_PREFERENCE;
  }
  return penalty;
}

// Travel budget for a directed route: a winding route across a 44x31 map can
// legitimately exceed 80 tiles, and each wrong-way paired door adds a 25
// preference penalty to the same cost. The node cap remains the spike bound.
export const routeMaxCost = (g) => Math.max(80, 2 * (g.w + g.h) + DOOR_FLOW_PREFERENCE * (g.doors?.length || 0));

// A goal enables A* and early completion; unreachable goals retain the best-scored fallback.
// For score-only searches, scoreBound(cost) must bound every score at or beyond that route cost.
// options.stats, when given, receives { visited, capped, costPruned }: capped/costPruned
// mean the search ran out of budget, which is not evidence that the goal is unreachable.
// options.acceptScore stops the search once a popped cell scores at most that:
// a ranked goal whose score-0 disc is blocked (cleaner skid mark against a
// stack) otherwise explores the whole map proving no cell scores 0, even
// though the caller accepts a cell well outside the disc.
export function plan(grid, from, maxCost, score, goal = null, traffic = null, options = null) {
  const { nx, ny, blocked } = grid, n = nx * ny;
  const directionRules = [];
  if (!grid.fleeing) for (const [index, direction] of grid.doorDirections || []) {
    const door = grid.doors[index];
    if (door) directionRules.push([cachedDoorwayFrame(door), direction]);
  }
  const s = cellOf(grid, from);
  let start = s.j * nx + s.i;
  const escape = grid.fixed?.[start] ? nearestFree(grid, s) : -1; // a bot stuck inside a wall or box (e.g. by a repair mast built on top of it) first walks to the nearest free cell
  const first = escape >= 0 ? { x: ((escape % nx) + 0.5) * CELL, y: (Math.floor(escape / nx) + 0.5) * CELL } : null;
  if (first) start = escape;
  const cost = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1);
  cost[start] = 0;
  const goals = goal?.points || (goal ? [goal] : []);
  const targets = [];
  for (const point of goals) for (let j = Math.max(0, Math.floor((point.y - goal.radius) / CELL)); j <= Math.min(ny - 1, Math.floor((point.y + goal.radius) / CELL)); j++) {
    for (let i = Math.max(0, Math.floor((point.x - goal.radius) / CELL)); i <= Math.min(nx - 1, Math.floor((point.x + goal.radius) / CELL)); i++) {
      if (!blocked[j * nx + i] && Math.hypot((i + 0.5) * CELL - point.x, (j + 0.5) * CELL - point.y) < goal.radius) targets.push({ i, j });
    }
  }
  const heuristic = (i, j) => {
    let best = Infinity;
    for (const target of targets) {
      const dx = Math.abs(i - target.i), dy = Math.abs(j - target.j);
      best = Math.min(best, (Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy)) * CELL);
    }
    return best === Infinity ? 0 : best * (goal?.weight || 1);
  };
  const penalised = directionRules.length > 0 || !!traffic;
  const before = (a, b) => a[0] < b[0] || goal && a[0] === b[0] && a[2] > b[2];
  const open = [[heuristic(start % nx, Math.floor(start / nx)), start, 0]]; // binary min-heap on estimated total cost
  const push = (item) => {
    let k = open.push(item) - 1;
    while (k > 0 && before(item, open[(k - 1) >> 1])) { open[k] = open[(k - 1) >> 1]; k = (k - 1) >> 1; }
    open[k] = item;
  };
  const pop = () => {
    const top = open[0], last = open.pop();
    if (open.length) {
      let k = 0;
      for (;;) {
        let c = 2 * k + 1;
        if (c >= open.length) break;
        if (c + 1 < open.length && before(open[c + 1], open[c])) c++;
        if (!before(open[c], last)) break;
        open[k] = open[c]; k = c;
      }
      open[k] = last;
    }
    return top;
  };
  let best = start, bestScore = Infinity, visited = 0, capped = false, costPruned = false;
  const nodeCap = goal?.maxNodes || options?.maxNodes;
  while (open.length) {
    if (options?.scoreBound && options.scoreBound(open[0][2]) >= bestScore) break;
    const [, id, c] = pop();
    if (c > cost[id]) continue;
    if (++visited > (nodeCap || Infinity)) { capped = true; break; }
    const i = id % nx, j = (id - i) / nx;
    const sc = score((i + 0.5) * CELL, (j + 0.5) * CELL, c, bestScore);
    if (sc < bestScore) { bestScore = sc; best = id; }
    if (options?.acceptScore != null && bestScore <= options.acceptScore) break;
    if (goal && !goal.ranked && !blocked[id] && goals.some((p) => Math.hypot((i + 0.5) * CELL - p.x, (j + 0.5) * CELL - p.y) < goal.radius)) {
      best = id;
      break;
    }
    for (const [di, dj, w] of NB) {
      const ni = i + di, nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= nx || nj >= ny || blocked[nj * nx + ni]) continue;
      if (di && dj && (blocked[j * nx + ni] || blocked[nj * nx + i])) continue;
      const distance = w * CELL;
      let nc = c + distance;
      if (penalised) {
        nc += doorwayDirectionPenalty(directionRules, (i + 0.5) * CELL, (j + 0.5) * CELL, (ni + 0.5) * CELL, (nj + 0.5) * CELL)
          + (traffic ? doorwayRoutePenalty(traffic, { x: (ni + 0.5) * CELL, y: (nj + 0.5) * CELL }, distance) : 0);
      }
      if (nc > maxCost) { if (nc < cost[nj * nx + ni]) costPruned = true; continue; }
      if (nc >= cost[nj * nx + ni]) continue;
      cost[nj * nx + ni] = nc; prev[nj * nx + ni] = id;
      push([nc + heuristic(ni, nj), nj * nx + ni, nc]);
    }
  }
  if (options?.stats) Object.assign(options.stats, { visited, capped, costPruned });
  const path = [];
  for (let id = best; id !== start && id >= 0; id = prev[id]) path.push({ x: ((id % nx) + 0.5) * CELL, y: (Math.floor(id / nx) + 0.5) * CELL });
  path.reverse();
  const original = first ? [first, ...path] : path;
  if (traffic || grid.fleeing) return original;
  const doors = routeDoorways(grid, from, original);
  if (doors.length) {
    const end = original.at(-1), limit = Math.min(maxCost, pathLength(from, original) + 4);
    const preferred = plan(grid, from, maxCost + doors.length * DOOR_ROUTE_APPROACH,
      (x, y) => Math.hypot(x - end.x, y - end.y), { ...end, radius: 0.01, maxNodes: Math.min(goal?.maxNodes || 3000, 3000), weight: 2 }, doors);
    const preferredDoors = routeDoorways(grid, from, preferred);
    const adjusted = biasRightDoorways(grid, from, preferred, DOOR_ROUTE_APPROACH);
    if (preferred.length && Math.hypot(preferred.at(-1).x - end.x, preferred.at(-1).y - end.y) < 0.01
      && pathLength(from, adjusted) <= limit + 1e-8
      && preferredDoors.length === doors.length
      && doors.every((d, i) => preferredDoors[i].door === d.door && preferredDoors[i].sign === d.sign)) {
      return adjusted;
    }
  }
  const biased = biasRightDoorways(grid, from, original);
  return pathLength(from, biased) <= maxCost + 1e-8 ? biased : original;
}

// Route to an exact point via a reverse cost field, for when the capped A*
// above cannot reach it: the score-only Dijkstra fallback explores the whole
// reachable map through a binary heap (level 144: 16599 heap nodes after a
// 6001-node capped A*, 75.8 ms of inspector time in one tick), while the
// field is a heap-free Dial bucket sweep over the same cells, like
// reachableCells. Edge costs are plan()'s, scaled by 20 (orthogonal 5,
// diagonal 7 for 7.07, wrong-way paired door 500), so the descent keeps the
// door-flow preference a plain BFS tree would drop. Returns [] when the
// point is unreachable within maxCost.
export function costFieldPath(grid, from, goal, maxCost = 80) {
  const { nx, ny, blocked } = grid, n = nx * ny, cap = Math.round(maxCost * 20);
  const directionRules = [];
  if (!grid.fleeing) for (const [index, direction] of grid.doorDirections || []) {
    const door = grid.doors[index];
    if (door) directionRules.push([cachedDoorwayFrame(door), direction]);
  }
  // The door penalty is nonzero only for an edge crossing a paired door's
  // centre line, so flag the cells around those doors once instead of
  // testing every rule on every relaxation.
  const nearDoor = new Uint8Array(n);
  if (directionRules.length) for (const [index] of grid.doorDirections) {
    const door = grid.doors[index];
    if (!door) continue;
    for (let j = Math.max(0, Math.floor((door.y - CELL) / CELL)); j <= Math.min(ny - 1, Math.floor((door.y + door.h + CELL) / CELL)); j++) {
      for (let i = Math.max(0, Math.floor((door.x - CELL) / CELL)); i <= Math.min(nx - 1, Math.floor((door.x + door.w + CELL) / CELL)); i++) {
        nearDoor[j * nx + i] = 1;
      }
    }
  }
  const edge = (fromId, fx, fy, toId, tx, ty, diag) => (diag ? 7 : 5)
    + (nearDoor[fromId] || nearDoor[toId]
      ? Math.round(doorwayDirectionPenalty(directionRules, fx, fy, tx, ty) * 20) : 0);
  const goalCell = cellOf(grid, goal), goalId = goalCell.j * nx + goalCell.i;
  const dist = new Int32Array(n).fill(-1);
  // Circular Dial buckets: the largest edge is 507, so 1024 buckets can
  // never alias two live distances. Entries are pooled because a cell can
  // be queued again at a lower distance before its stale entry pops.
  const heads = new Int32Array(1024).fill(-1), entryId = [], entryNext = [];
  const push = (id, d) => {
    const bucket = d & 1023;
    entryNext.push(heads[bucket]); entryId.push(id); heads[bucket] = entryId.length - 1;
  };
  dist[goalId] = 0; push(goalId, 0);
  for (let d = 0; d <= cap; d++) {
    for (let entry = heads[d & 1023]; entry >= 0; entry = entryNext[entry]) {
      const id = entryId[entry];
      if (dist[id] !== d) continue;
      const i = id % nx, j = (id - i) / nx;
      for (let k = 0; k < 8; k++) {
        const di = NB[k][0], dj = NB[k][1], ni = i + di, nj = j + dj;
        if (ni < 0 || nj < 0 || ni >= nx || nj >= ny) continue;
        const next = nj * nx + ni;
        if (blocked[next] || dist[next] >= 0 && dist[next] <= d + 5) continue;
        if (di && dj && (blocked[j * nx + ni] || blocked[nj * nx + i])) continue;
        // Reverse sweep: the edge is travelled next -> id, so its door
        // penalty is charged in that direction.
        const nd = d + edge(next, (ni + 0.5) * CELL, (nj + 0.5) * CELL, id, (i + 0.5) * CELL, (j + 0.5) * CELL, di && dj);
        if (nd > cap || dist[next] >= 0 && dist[next] <= nd) continue;
        dist[next] = nd; push(next, nd);
      }
    }
    heads[d & 1023] = -1;
  }
  const s = cellOf(grid, from);
  let start = s.j * nx + s.i, first = null;
  if (grid.fixed?.[start]) {
    const escape = nearestFree(grid, s);
    if (escape >= 0) {
      first = { x: ((escape % nx) + 0.5) * CELL, y: (Math.floor(escape / nx) + 0.5) * CELL };
      start = escape;
    }
  }
  if (start === goalId) return first ? [first] : [];
  // A start cell blocked only dynamically (a bot or truck on it) has no
  // field value; descend from its best neighbour instead, as plan() expands
  // out of such a start.
  const path = [];
  let id = start;
  for (let guard = 0; guard <= n; guard++) {
    const i = id % nx, j = (id - i) / nx;
    let bestNext = -1, bestTotal = Infinity;
    for (const [di, dj] of NB) {
      const ni = i + di, nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= nx || nj >= ny) continue;
      const next = nj * nx + ni;
      if (dist[next] < 0 || next !== goalId && blocked[next]) continue;
      if (di && dj && (blocked[j * nx + ni] || blocked[nj * nx + i])) continue;
      const total = dist[next] + edge(id, (i + 0.5) * CELL, (j + 0.5) * CELL, next, (ni + 0.5) * CELL, (nj + 0.5) * CELL, di && dj);
      if (total < bestTotal) { bestTotal = total; bestNext = next; }
    }
    if (bestNext < 0 || bestTotal > cap) return [];
    id = bestNext;
    path.push({ x: ((id % nx) + 0.5) * CELL, y: (Math.floor(id / nx) + 0.5) * CELL });
    if (id === goalId) break;
  }
  if (id !== goalId) return [];
  const original = first ? [first, ...path] : path;
  const biased = biasRightDoorways(grid, from, original);
  return pathLength(from, biased) <= maxCost + 1e-8 ? biased : original;
}

function biasRightDoorways(grid, from, path, approach = DOOR_APPROACH) {
  if (!path.length || !grid.doors?.length) return path;
  const { nx, ny, blocked } = grid;
  const points = [from, ...path];
  const free = (p) => {
    const i = Math.floor(p.x / CELL), j = Math.floor(p.y / CELL);
    return i >= 0 && j >= 0 && i < nx && j < ny && !blocked[j * nx + i];
  };
  const clear = (a, b) => {
    const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (CELL / 4));
    for (let i = 1; i <= steps; i++) {
      const p = { x: a.x + (b.x - a.x) * i / steps, y: a.y + (b.y - a.y) * i / steps };
      const previous = { x: a.x + (b.x - a.x) * (i - 1) / steps, y: a.y + (b.y - a.y) * (i - 1) / steps };
      if (!free(p) || !free({ x: p.x, y: previous.y }) || !free({ x: previous.x, y: p.y })) return false;
    }
    return true;
  };
  for (const [index, door] of grid.doors.entries()) {
    const frame = doorwayFrame(door), offset = doorwayLane(frame, grid.radius ?? BOT_R);
    if (offset <= 0.1 || frame.span < 2 * (grid.radius ?? BOT_R) + 0.4) continue;
    let crossing = 0, crossingIndex = -1;
    for (let i = 1; i < points.length; i++) {
      const a = frame.along(points[i - 1]), b = frame.along(points[i]);
      if (a === b || a * b > 0) continue;
      const t = -a / (b - a);
      const across = frame.across(points[i - 1]) * (1 - t) + frame.across(points[i]) * t;
      if (Math.abs(across) >= frame.span / 2) continue;
      crossing = Math.sign(b - a); crossingIndex = i; break;
    }
    if (!crossing) continue;
    if (grid.doorDirections?.get(index) === crossing) continue; // with the one-way flow: no keep-right
    const inside = (p) => Math.abs(frame.along(p)) <= frame.depth / 2 + approach
      && Math.abs(frame.across(p)) < frame.span / 2;
    if (Math.abs(frame.along(points.at(-1))) <= frame.depth / 2 + DOOR_APPROACH
      && Math.abs(frame.across(points.at(-1))) < frame.span / 2) continue;
    let start = -1, end = -1;
    for (let i = 1; i < points.length - 1; i++) {
      if (inside(points[i])) {
        if (start < 0) start = i;
        end = i;
      } else if (start >= 0) break;
    }
    if (start < 0) {
      const lane = frame.at(0, crossing * offset);
      if (free(lane) && clear(points[crossingIndex - 1], lane) && clear(lane, points[crossingIndex])) {
        points.splice(crossingIndex, 0, lane);
      }
      continue;
    }
    const candidate = points.slice();
    for (let i = start; i <= end; i++) {
      candidate[i] = frame.at(frame.along(points[i]), crossing * offset);
    }
    if (candidate.slice(start, end + 1).every(free)
      && candidate.slice(start, end + 1).every((p, i) => clear(candidate[start + i - 1], p))
      && clear(candidate[end], candidate[end + 1])) {
      for (let i = start; i <= end; i++) points[i] = candidate[i];
    }
  }
  return points.slice(1);
}

// Collapse grid steps into the longest clear segments while keeping obstacle clearance.
export function simplifyTapePath(grid, from, path, goal) {
  const { nx, blocked } = grid;
  const clear = (a, b) => {
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (CELL / 4)));
    let prev = cellOf(grid, a);
    if (blocked[prev.j * nx + prev.i]) return false;
    for (let k = 1; k <= steps; k++) {
      const p = cellOf(grid, { x: a.x + (b.x - a.x) * k / steps, y: a.y + (b.y - a.y) * k / steps });
      if (blocked[p.j * nx + p.i] || (p.i !== prev.i && p.j !== prev.j
          && (blocked[prev.j * nx + p.i] || blocked[p.j * nx + prev.i]))) return false;
      prev = p;
    }
    return true;
  };
  if (!path.length) return path;
  const points = [...path];
  if (goal && Math.hypot(goal.x - points.at(-1).x, goal.y - points.at(-1).y) < 0.5 && clear(points.at(-1), goal)) points.push(goal);
  const milestones = [];
  for (const { frame, sign } of routeDoorways(grid, from, points)) {
    for (const along of [-2.5, 0]) {
      let best = -1, distance = Infinity;
      for (let k = 0; k < points.length; k++) {
        const d = Math.abs(frame.along(points[k]) * sign - along);
        if (d < distance && frame.across(points[k]) * sign > 0) { best = k; distance = d; }
      }
      if (best >= 0 && distance < 0.3) milestones.push(best);
    }
  }
  milestones.sort((a, b) => a - b);
  const result = [];
  let start = from, i = 0;
  while (i < points.length) {
    let end = milestones.find((index) => index >= i) ?? points.length - 1;
    while (end > i && !clear(start, points[end])) end--;
    result.push(points[end]);
    start = points[end]; i = end + 1;
  }
  return result;
}

// How far (capped at 8 tiles) a point is from the nearest forklift; bots prefer goals far from the forklifts.
// ---- Blocked routes ----
// Targets the bot gave up on for a while (`bot.skip`: key -> g.clock until which it is ignored).
export const SKIP_SECS = 10, GIVE_UP_SECS = 3, REPLAN = 0.4, KEEP_ROUTE = 1e9; // KEEP_ROUTE: no periodic replanning (survives JSON, unlike Infinity)
const ROUTE_REQUEST_TTL = 0.5;
const routeCycles = new WeakMap();
const goalPlanPending = new WeakMap();

function routeCycle(g) {
  let state = routeCycles.get(g);
  if (!state) {
    state = { active: false, used: false, owner: null, pending: new Map(), lastRouted: new Map(), sequence: 0, urgentStreak: 0 };
    routeCycles.set(g, state);
  }
  return state;
}

export function beginRouteTick(g) {
  const state = routeCycle(g), live = new Set(bots(g));
  state.active = true; state.used = false; state.owner = null;
  for (const [bot, request] of state.pending) {
    if (!live.has(bot) || g.clock - request.lastSeen > ROUTE_REQUEST_TTL) state.pending.delete(bot);
  }
  for (const bot of state.lastRouted.keys()) if (!live.has(bot)) state.lastRouted.delete(bot);
}

export function endRouteTick(g) {
  const state = routeCycles.get(g);
  if (state) state.active = false;
}

export function requestRouteTicket(g, bot) {
  const state = routeCycles.get(g);
  if (!state?.active) return true;
  if (state.used && state.owner === bot) return true;

  const now = g.clock;
  let request = state.pending.get(bot);
  if (!request) {
    request = { requestedAt: now, lastSeen: now, sequence: state.sequence++ };
    state.pending.set(bot, request);
  } else request.lastSeen = now;
  if (state.used) return false;

  const first = [...state.pending.entries()].sort(([a, ar], [b, br]) => {
    if (state.urgentStreak < 4 && (a.state === 'flee') !== (b.state === 'flee')) return a.state === 'flee' ? -1 : 1;
    const at = state.lastRouted.get(a) ?? -Infinity, bt = state.lastRouted.get(b) ?? -Infinity;
    if (at !== bt) return at < bt ? -1 : 1;
    return ar.requestedAt - br.requestedAt || ar.sequence - br.sequence;
  })[0]?.[0];
  if (first !== bot) return false;
  state.pending.delete(bot);
  state.used = true; state.owner = bot; state.lastRouted.set(bot, now);
  state.urgentStreak = bot.state === 'flee' ? state.urgentStreak + 1 : 0;
  return true;
}

export function cancelRouteRequest(g, bot) {
  routeCycles.get(g)?.pending.delete(bot);
  goalPlanPending.delete(bot);
}

export const skipped = (g, bot, key) => (bot.skip?.[key] ?? 0) > g.clock;
export function preferLive(g, bot, items, keyOf) {
  return items.filter((o) => !skipped(g, bot, keyOf(o)));
}

// Check only the next half tile of the route, so distant obstacles are dealt with when reached.
export function blockedAhead(g, bot, ignoreTrucks = false, path = bot.path) {
  if (!path.length) return false;
  const radius = bot.navRadius ?? BOT_R;
  const limit = 0.5;
  const trucks = ignoreTrucks ? [] : truckCircles(g, false, bot);
  const reservations = sorterReservations(g, bot), otherBots = bots(g);
  const blockedAt = (x, y) => g.walls.some((w) => rectDist(x, y, w) < (bot === g.tapeBot ? 0.25 : radius))
    || reservations.some((z) => Math.hypot(x - z.x, y - z.y)
      < Math.min(z.r, Math.hypot(bot.x - z.x, bot.y - z.y)) - 1e-8)
    || trucks.some((c) => Math.hypot(x - c.x, y - c.y) < c.r + radius * 0.9)
    || otherBots.some((b) => b !== bot && b.show > 0 && Math.hypot(x - b.x, y - b.y)
      < (workingClearance(g, bot, b) || (!bot.passing && botsCollide(g, bot, b) && !canYield(g, bot, b) ? BOT_SPACE : 0)))
    || g.stacks.some((s) => bot === g.tapeBot ? nearBox(s, x, y, 0.2) : Math.hypot(x - s.x, y - s.y) < STACK_R + radius * 0.9);
  let from = bot, left = limit;
  for (const w of path) {
    const d = Math.hypot(w.x - from.x, w.y - from.y);
    if (d < 1e-8) continue;
    const length = Math.min(d, left), steps = Math.ceil(length / 0.1);
    for (let i = 1; i <= steps; i++) {
      const x = from.x + (w.x - from.x) * length * i / steps / d;
      const y = from.y + (w.y - from.y) * length * i / steps / d;
      if (blockedAt(x, y)) return true;
    }
    left -= length;
    if (left <= 1e-8) break;
    from = w;
  }
  return false;
}

export function waitingPenalty(g, bot, p) {
  let penalty = Math.max(0, HATCH_CLEARANCE - hatchGap(g, p)) * 20;
  for (const b of bots(g)) {
    if (b === bot || b.show <= 0) continue;
    penalty += Math.max(0, BOT_SPACE + 0.6 - Math.hypot(p.x - b.x, p.y - b.y)) * 12;
    penalty += Math.max(0, BOT_SPACE + 0.3 - pathDistance(p, b, b.path || [])) * 8;
  }
  return penalty;
}

export function parkingGoalPlan(g, bot, grid, points, allowHallway, maxNodes = 2500, rankCosts = null) {
  // Loiter parking is decorative: cap the search hard. At 8000 nodes a
  // failed parking plan on a big map cost ~50 ms, and several idle bots
  // retrying each second made the whole game crawl (level 111 report).
  // A point whose own cell is blocked can never be the exact goal, yet
  // plan() still explores to the cap proving it (level 149: truck-portrait
  // pose spots beside the truck, all inside the grid's truck margin, cost
  // repeated 8000-node searches). Drop blocked points up front; with none
  // left the answer is no route, immediately.
  const free = points.map((p) => {
    const i = Math.floor(p.x / CELL), j = Math.floor(p.y / CELL);
    return i >= 0 && j >= 0 && i < grid.nx && j < grid.ny && !grid.blocked[j * grid.nx + i];
  });
  points = points.filter((_, i) => free[i]);
  if (!points.length) return [];
  // Optional per-point rank costs (a pose lineup's ideal-spot preference)
  // add to the hallway cost, so route-nearest does not beat the lineup.
  const ranks = rankCosts ? rankCosts.filter((_, i) => free[i]) : null;
  const costs = points.map((p, i) => (allowHallway ? hallwayParkingCost(g, p, bot.navRadius ?? BOT_R) : 0)
    + (ranks ? ranks[i] || 0 : 0));
  const ranked = Math.max(...costs) > Math.min(...costs);
  return plan(grid, bot, 80, (x, y, cost) => {
    let best = Infinity;
    for (let i = 0; i < points.length; i++) {
      const dx = x - points[i].x, dy = y - points[i].y, d2 = dx * dx + dy * dy;
      if (ranked) { if (d2 < 0.0001) return cost * 0.4 + costs[i]; }
      else if (d2 < best) best = d2;
    }
    return ranked ? Infinity : Math.sqrt(best) * 10 + cost * 0.02;
  }, { points, radius: 0.01, maxNodes, ranked }, null,
  ranked ? { scoreBound: (cost) => cost * 0.4 + Math.min(...costs) } : null);
}

export function betterHallwayWait(g, bot, previous, path) {
  const radius = bot.navRadius ?? BOT_R;
  return hallwayParkingCost(g, path.at(-1) || bot, radius) + pathLength(bot, path) * 0.6 + 0.25
    < hallwayParkingCost(g, previous.at(-1) || bot, radius) + pathLength(bot, previous) * 0.6;
}

export function hatchExitPlan(g, bot, grid, from = bot) {
  const start = cellOf(grid, from), inside = hatchGap(g, from) < HATCH_CLEARANCE;
  return plan(grid, from, 6, (x, y, cost) => {
    const p = { x, y };
    if (inside && Math.floor(x / CELL) === start.i && Math.floor(y / CELL) === start.j) return Infinity;
    return hatchGap(g, p) >= HATCH_CLEARANCE ? cost + waitingPenalty(g, bot, p) : Infinity;
  }, null, null, { scoreBound: (cost) => cost });
}

// Spacing is a preference, not a hard obstacle: cramped rooms must still offer a waiting spot.
export function waitPlan(g, bot, grid, minTravel = 0) {
  const trucks = truckCircles(g, false, bot);
  const maxClear = 3, maxRoom = 1.2;
  const score = (minimum, allowHallway) => (x, y, c, best) => {
    if (inEndlessTruck(g, { x, y }, 0.35)) return Infinity; // never wait inside an endless trailer
    if (!allowHallway && inHallway(g, { x, y }, bot.navRadius ?? BOT_R)) return Infinity;
    // Clearance and room have capped rewards; all spacing penalties are nonnegative.
    if (c < minimum || c * 0.6 - maxClear * 3 - maxRoom * 2 >= best) return Infinity;
    let clear = maxClear;
    for (const t of trucks) clear = Math.min(clear, Math.hypot(x - t.x, y - t.y) - t.r);
    if (-Math.max(0, clear) * 3 - maxRoom * 2 + c * 0.6 >= best) return Infinity;
    let room = maxRoom;
    for (const w of g.walls) room = Math.min(room, rectDist(x, y, w));
    for (const s of g.stacks) room = Math.min(room, Math.hypot(x - s.x, y - s.y) - STACK_R);
    const base = -Math.max(0, clear) * 3 - Math.max(0, room) * 2 + c * 0.6;
    return base >= best ? Infinity : base + waitingPenalty(g, bot, { x, y })
      + (allowHallway ? hallwayParkingCost(g, { x, y }, bot.navRadius ?? BOT_R) : 0);
  };
  return preferHallwayClear(g, bot, (allowHallway) => {
    const path = plan(grid, bot, 6, score(minTravel, allowHallway));
    return path.length || !minTravel ? path : plan(grid, bot, 6, score(0, allowHallway));
  }, () => !minTravel && !inEndlessTruck(g, bot, 0.35) && !grid.blocked[Math.floor(bot.y / CELL) * grid.nx + Math.floor(bot.x / CELL)]
    && Number.isFinite(score(0, false)(bot.x, bot.y, 0, Infinity)));
}

function planWithoutTrucks(g, bot, score, reached, slim, goal, scoreBound, maxCost = 80) {
  const grid = buildGrid(g, 0.45, slim, bot, true);
  const path = plan(grid, bot, maxCost, score, goal, null, { scoreBound, acceptScore: goal?.acceptScore });
  return { path, reachable: reached(path.at(-1) || bot) };
}

export function reachableWithoutTrucks(g, bot, score, reached, slim = false, goal = null, scoreBound = null, maxCost = 80) {
  return planWithoutTrucks(g, bot, score, reached, slim, goal, scoreBound, maxCost).reachable;
}

export const BOT_TRAFFIC_SECS = 10;
export function reachableWithoutBots(g, bot, score, reached, slim = false, scoreBound = null) {
  const path = plan(buildGrid(g, 0.45, slim, bot, false, true), bot, 80, score, null, null, { scoreBound });
  return reached(path.at(-1) || bot);
}

export function yieldToBots(g, bot, score, reached, grid, slim = bot === g.tapeBot, goal = null, scoreBound = null, maxCost = 80) {
  if (!bots(g).some((b) => b !== bot && b.show > 0)) { bot.botWaitSince = null; return false; }
  const path = plan(buildGrid(g, 0.45, slim, bot, false, true), bot, maxCost, score, goal, null, { scoreBound, acceptScore: goal?.acceptScore });
  if (!reached(path.at(-1) || bot)) { bot.botWaitSince = null; return false; }
  bot.botWaitSince ??= g.clock;
  bot.routeRetryAt = g.clock + REPLAN;
  // A persistent blockage still consumes the normal failure budget, but not on every retry.
  if (g.clock - bot.botWaitSince >= BOT_TRAFFIC_SECS) {
    if (bot === g.tapeBot && bot.task) {
      (bot.skip ||= {})[bot.task.skipKey ?? bot.task.key] = g.clock + SKIP_SECS;
      bot.task = null; bot.botWaitSince = null; bot.path = []; bot.planKey = null;
      return true;
    }
    routeResult(g, bot, false);
    bot.botWaitSince = g.clock;
  }
  for (const b of bots(g)) {
    if (b === bot || b.show !== 1 || b.state !== 'loiter' || b.planKey === 'home') continue;
    if (pathDistance(b, bot, path) < BOT_SPACE + 0.2) {
      b.yelledBy = botKey(g, bot); b.yelledUntil = g.clock + REPLAN * 2;
    }
  }
  if (!bot.routeFailed) startRouteLoiter(g, bot, grid);
  return true;
}

export function startRouteLoiter(g, bot, grid) {
  bot.waiting = true;
  bot.path = waitPlan(g, bot, grid, 1);
  bot.passing = null;
  bot.routeLoiter = { x: bot.x, y: bot.y, time: 0, elapsed: 0 };
}

function truckWaitAside(g, bot, grid, approach) {
  return preferHallwayClear(g, bot, (allow) => plan(grid, bot, 6, (x, y, cost) => {
    const p = { x, y };
    return (allow || !inHallway(g, p, bot.navRadius ?? BOT_R)) && !inEndlessTruck(g, p, 0.35) && clearBotSpot(g, bot, p)
      ? Math.hypot(x - approach.x, y - approach.y) * 10 + cost * 0.4 + waitingPenalty(g, bot, p)
        + (allow ? hallwayParkingCost(g, p, bot.navRadius ?? BOT_R) : 0) : Infinity;
  }), () => !inHallway(g, bot, bot.navRadius ?? BOT_R) && !inEndlessTruck(g, bot, 0.35) && clearBotSpot(g, bot, bot));
}

export function startTruckWait(g, bot, grid, score, slim = false, goal = null, scoreBound = null, knownOpenPath = null, maxCost = 80) {
  const openGrid = buildGrid(g, 0.45, slim, bot, true);
  const openPath = knownOpenPath ?? plan(openGrid, bot, maxCost, score, goal, null, { scoreBound });
  const radius = bot.navRadius ?? BOT_R;
  const circles = g.trucks.flatMap((truck, index) => truck.gone ? []
    : circlesOf(truck, botHeight(g, bot)).map((circle) => ({ ...circle, index })));
  const blockers = new Set();
  let approach = { x: bot.x, y: bot.y };
  let from = bot, blocked = false;
  for (const waypoint of openPath) {
    const distance = Math.hypot(waypoint.x - from.x, waypoint.y - from.y);
    const steps = Math.ceil(distance / 0.1);
    for (let i = 1; i <= steps; i++) {
      const point = { x: from.x + (waypoint.x - from.x) * i / steps, y: from.y + (waypoint.y - from.y) * i / steps };
      const hits = circles.filter((circle) => Math.hypot(point.x - circle.x, point.y - circle.y) < circle.r + radius + 0.45);
      if (hits.length) {
        hits.forEach((circle) => blockers.add(circle.index));
        blocked = true;
        break;
      }
      approach = point;
    }
    if (blocked) break;
    from = waypoint;
  }
  if (!blockers.size) {
    const nearest = g.trucks.reduce((best, truck, index) => !truck.gone
      && Math.hypot(truck.fl.x - bot.x, truck.fl.y - bot.y) < (best?.distance ?? Infinity)
      ? { index, distance: Math.hypot(truck.fl.x - bot.x, truck.fl.y - bot.y) } : best, null);
    if (nearest) blockers.add(nearest.index);
  }

  const approachGoal = { ...approach, radius: 0.3, maxNodes: 3000 };
  const approachScore = (x, y, cost) => Math.hypot(x - approach.x, y - approach.y) * 10 + cost * 0.02;
  const path = plan(grid, bot, maxCost, approachScore, approachGoal, null, { acceptScore: 4 });
  const end = path.at(-1) || bot;
  bot.path = Math.hypot(end.x - approach.x, end.y - approach.y) <= 0.4 ? path : [];
  if (inHallway(g, bot.path.at(-1) || bot, radius)) {
    const aside = truckWaitAside(g, bot, grid, approach);
    const spot = aside.at(-1) || bot;
    if (!inHallway(g, spot, radius) && clearBotSpot(g, bot, spot)
      || aside.length && betterHallwayWait(g, bot, bot.path, aside)) bot.path = aside;
  }
  bot.passing = null;
  bot.routeRetryAt = g.clock + REPLAN;
  bot.waiting = true;
  bot.routeLoiter = {
    x: bot.x, y: bot.y, time: 0, elapsed: 0,
    truckWait: { point: approach, blockers: [...blockers].map((index) => {
      const truck = g.trucks[index];
      return { index, id: truck.id, x: truck.fl.x, y: truck.fl.y };
    }) },
  };
}

export function stepRouteLoiter(g, bot, dt) {
  const loiter = bot.routeLoiter;
  if (!loiter) return false;
  if (loiter.truckWait) {
    const wait = loiter.truckWait;
    const moved = wait.blockers.some(({ index, id, x, y }) => {
      const truck = g.trucks[index];
      return !truck || truck.gone || truck.id !== id || Math.hypot(truck.fl.x - x, truck.fl.y - y) >= 1;
    });
    if (moved) {
      bot.path = []; bot.passing = null; bot.routeLoiter = null;
      bot.waiting = false; bot.repath = 0; bot.routeRetryAt = g.clock;
      return true;
    }
    loiter.time += dt; loiter.elapsed += dt;
    if (Math.floor(loiter.elapsed) !== Math.floor(loiter.elapsed - dt)
      && inHallway(g, bot.path.at(-1) || bot, bot.navRadius ?? BOT_R)) {
      const aside = truckWaitAside(g, bot, buildGrid(g, 0.45, bot === g.tapeBot, bot), wait.point);
      const spot = aside.at(-1) || bot;
      if (!inHallway(g, spot, bot.navRadius ?? BOT_R) && clearBotSpot(g, bot, spot)
        || aside.length && betterHallwayWait(g, bot, bot.path, aside)) { bot.path = aside; bot.passing = null; }
    }
    if (bot.path.length && blockedAhead(g, bot)) bot.path = [];
    if (bot.path.length || bot.passing) followPath(g, bot, SPEED * boostFactor(g, bot) * dt, dt);
    pushOut(g, bot);
    // Face the truck once parked at the wait point; turning toward it while
    // still driving there fights followPath's own turning and can stall
    // the bot short of the point (level 127 cleaner wait geometry).
    const truck = wait.blockers.map(({ index }) => g.trucks[index]).find((candidate) => candidate && !candidate.gone);
    if (truck && !bot.path.length && !bot.passing) turnTo(bot, Math.atan2(truck.fl.y - bot.y, truck.fl.x - bot.x), dt);
    return true;
  }
  loiter.time += dt; loiter.elapsed += dt;
  if (bot.path.length && blockedAhead(g, bot)) bot.path = [];
  if (bot.path.length || bot.passing) followPath(g, bot, SPEED * boostFactor(g, bot) * dt, dt);
  pushOut(g, bot);
  if (loiter.time >= STUCK_SECS && Math.hypot(bot.x - loiter.x, bot.y - loiter.y) >= 0.3) {
    loiter.x = bot.x; loiter.y = bot.y; loiter.time = 0;
  }
  if ((!bot.path.length && !bot.passing && loiter.elapsed >= 2) || loiter.time >= STUCK_SECS) {
    bot.path = []; bot.passing = null; bot.routeLoiter = null; bot.repath = 0;
    bot.stuckTime = 0; bot.stuckAnchor = null;
  }
  return true;
}

// Forklift-blocked routes wait for the blocker to move; inaccessible cleaning targets cool down instead.
export const hasPendingGoalPlan = (bot, key) => goalPlanPending.get(bot)?.key === key;

function deferGoalPlan(g, bot, pending, stage, extra = {}) {
  goalPlanPending.set(bot, { ...pending, ...extra, stage });
  bot.routeRetryAt = g.clock;
  bot.waiting = true;
  bot.path = [];
  bot.passing = null;
  return [];
}

function failGoalPlan(g, bot, key, grid) {
  if (bot.routeFailed) return [];
  bot.routeRetryAt = g.clock + REPLAN;
  bot.waiting = true;
  bot.waitT = (bot.waitT || 0) + REPLAN;
  if (key != null && bot.waitT >= GIVE_UP_SECS) {
    (bot.skip ||= {})[bot.task?.skipKey ?? bot.task?.key ?? key] = g.clock + SKIP_SECS;
    bot.task = null; bot.waitT = 0; bot.partialBest = null;
  }
  return waitPlan(g, bot, grid);
}

export function goalPlan(g, bot, key, score, reached, scoreBound = null, goal = null) {
  let pending = goalPlanPending.get(bot);
  if (pending && (pending.key !== key || bot.routeFailed)) {
    goalPlanPending.delete(bot);
    pending = null;
  }
  const slim = bot === g.tapeBot;
  if (pending?.stage === 'bots') {
    const grid = buildGrid(g, 0.45, slim, bot);
    if (yieldToBots(g, bot, pending.score, pending.reached, grid, slim, pending.goal, pending.scoreBound)) {
      goalPlanPending.delete(bot);
      return bot.path;
    }
    return deferGoalPlan(g, bot, pending, 'trucks');
  }
  if (pending?.stage === 'trucks') {
    const grid = buildGrid(g, 0.45, slim, bot);
    const bypass = planWithoutTrucks(g, bot, pending.score, pending.reached, slim, pending.goal, pending.scoreBound);
    if (bypass.reachable) return deferGoalPlan(g, bot, pending, 'truck-wait', { openPath: bypass.path });
    goalPlanPending.delete(bot);
    return failGoalPlan(g, bot, key, grid);
  }
  if (pending?.stage === 'truck-wait') {
    goalPlanPending.delete(bot);
    bot.waitT = 0;
    startTruckWait(g, bot, buildGrid(g, 0.45, slim, bot), pending.score, slim, pending.goal, pending.scoreBound, pending.openPath);
    return bot.path;
  }

  const grid = buildGrid(g, 0.45, slim, bot);
  // A ranked goal only guides the search (A* heuristic toward the goal disc);
  // score still ranks cells and the first score-0 cell popped is the same
  // minimum-cost goal cell Dijkstra would have found, without exploring
  // every cheaper cell on the map first. acceptScore (in the goal) stops
  // earlier still, at a cell the caller already accepts as arrived.
  const stats = {};
  const path = plan(grid, bot, 80, score, goal, null, { scoreBound, acceptScore: goal?.acceptScore, stats });
  const end = path.length ? path[path.length - 1] : bot;
  const reachable = reached(end);
  bot.goalPlanPartial = false;
  if (reachable) {
    goalPlanPending.delete(bot);
    routeResult(g, bot, true);
    bot.waiting = false;
    bot.waitT = 0;
    bot.partialBest = null;
    return path;
  }
  // Node-capped with real progress toward the goal is a partial route, not
  // a failed one: drive it and replan from closer (caller sets the retry).
  // Progress is measured against the best partial endpoint seen for this
  // task, not against wherever the bot happens to stand: a sealed goal's
  // nearest reachable cell never improves, and resetting waitT on every
  // shuffle toward it looped a cleaner forever (daily 2026-12-28). A
  // repeat endpoint within a cell of the best counts as a failure, so
  // waitT reaches GIVE_UP_SECS and the task is skipped.
  if (stats.capped && goal && path.length
    && Math.hypot(end.x - goal.x, end.y - goal.y) < Math.hypot(bot.x - goal.x, bot.y - goal.y) - 1) {
    const endDist = Math.hypot(end.x - goal.x, end.y - goal.y);
    const best = bot.partialBest?.key === key ? bot.partialBest.dist : Infinity;
    bot.partialBest = { key, dist: Math.min(best, endDist) };
    if (endDist < best - CELL) {
      goalPlanPending.delete(bot);
      routeResult(g, bot, true);
      bot.waiting = false;
      bot.waitT = 0;
      bot.goalPlanPartial = true;
      return path;
    }
  }
  return deferGoalPlan(g, bot, { key, score, reached, scoreBound, slim, goal }, 'bots');
}

// Spills out in the open first, oil under a stack only once those are done; within each group small drops first
// (they are quick to finish), then the nearest one.
export function clearBotSpot(g, bot, p) {
  return p.x >= BOT_R && p.y >= BOT_R && p.x <= g.w - BOT_R && p.y <= g.h - BOT_R
    && !g.walls.some((w) => rectDist(p.x, p.y, w) < BOT_R)
    && !g.stacks.some((s) => bot === g.tapeBot ? nearBox(s, p.x, p.y, 0.2) : Math.hypot(p.x - s.x, p.y - s.y) < STACK_R + BOT_R)
    && clearWorkingSpot(g, bot, p)
    && truckGap(g, p, false, bot) >= 0;
}

export function moveBot(g, bot, x, y) {
  const dx = x - bot.x, dy = y - bot.y, len2 = dx * dx + dy * dy;
  for (const z of sorterReservations(g, bot)) {
    const t = len2 ? Math.max(0, Math.min(1, ((z.x - bot.x) * dx + (z.y - bot.y) * dy) / len2)) : 0;
    if (Math.hypot(bot.x + dx * t - z.x, bot.y + dy * t - z.y)
      < Math.min(z.r, Math.hypot(bot.x - z.x, bot.y - z.y)) - 1e-8) return false;
  }
  for (const o of bots(g)) {
    if (o === bot || o.show <= 0) continue;
    const min = workingClearance(g, bot, o) || (botsCollide(g, bot, o) ? BOT_SPACE : 0);
    if (!min) continue;
    const t = len2 ? Math.max(0, Math.min(1, ((o.x - bot.x) * dx + (o.y - bot.y) * dy) / len2)) : 0;
    const d = Math.hypot(bot.x + dx * t - o.x, bot.y + dy * t - o.y);
    if (d < Math.min(min, Math.hypot(bot.x - o.x, bot.y - o.y)) - 1e-8) return false;
  }
  bot.x = x; bot.y = y;
  return true;
}

// The nearest other bot ahead on the route to waypoint `w` (within 1.4 tiles and in our lane), or null.
export function botAhead(g, bot, w, collidableOnly = false) {
  if (!g.hard || !w) return null;
  const dx = w.x - bot.x, dy = w.y - bot.y, d = Math.hypot(dx, dy) || 1, ux = dx / d, uy = dy / d;
  return bots(g).filter((o) => {
    if (o === bot || o.show <= 0 || (collidableOnly && !botsCollide(g, bot, o))) return false;
    const ox = o.x - bot.x, oy = o.y - bot.y;
    return ox * ux + oy * uy > 0 && Math.hypot(ox, oy) < 1.4 && Math.abs(ox * uy - oy * ux) < BOT_SPACE;
  }).sort((a, b) => Math.hypot(a.x - bot.x, a.y - bot.y) - Math.hypot(b.x - bot.x, b.y - bot.y))[0] || null;
}

// Keep the route, but steer around a collidable bot in the way on our right (positive world-y when heading east).
export const ROW_PATIENCE = 2;
export function passingPoint(g, bot, w) {
  if (g.hard && bot === g.tapeBot && tapeDeploying(bot)) {
    bot.passing = null;
    if (botAhead(g, bot, w)) return bot;
    bot.blockWait = 0;
    return w || bot;
  }
  if (!g.hard || bot.state === 'right-of-way') { bot.passing = null; bot.blockWait = 0; return w || bot; }
  if (bot.passing && clearBotSpot(g, bot, bot.passing)) return bot.passing;
  bot.passing = null;
  if (!w) return bot;
  const other = botAhead(g, bot, w, true);
  if (!other) { bot.blockWait = 0; return w; }
  if (!canYield(g, bot, other)) {
    const dx = w.x - bot.x, dy = w.y - bot.y, len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((other.x - bot.x) * dx + (other.y - bot.y) * dy) / len2)) : 0;
    if (Math.hypot(bot.x + dx * t - other.x, bot.y + dy * t - other.y) >= BOT_SPACE) return w;
  }
  if (canYield(g, bot, other) && (bot.blockWait || 0) < ROW_PATIENCE) return bot;
  const dx = w.x - bot.x, dy = w.y - bot.y, d = Math.hypot(dx, dy) || 1, ux = dx / d, uy = dy / d;
  const side = BOT_SPACE + 0.15;
  const p = { x: bot.x - uy * side, y: bot.y + ux * side,
    next: { x: other.x + ux * side - uy * side, y: other.y + uy * side + ux * side } };
  const steps = Math.ceil(Math.hypot(p.x - bot.x, p.y - bot.y) / 0.1);
  for (let i = 1; i <= steps; i++) {
    if (!clearBotSpot(g, bot, { x: bot.x + (p.x - bot.x) * i / steps, y: bot.y + (p.y - bot.y) * i / steps })) return bot;
  }
  bot.passing = p;
  return p;
}

// Moves along bot.path by `move` tiles, turning towards each waypoint; returns the unused distance.
export const STUCK_SECS = 3, STUCK_ESCAPE_SECS = 2;
const STUCK_ESCAPE_DISTANCE = 3;

// Detect a route that can no longer make progress. The first two failures create a
// short escape route away from the goal; a persistent third failure temporarily
// skips that goal key so another bot job can be attempted.
export function watchStuck(g, bot, dt, start, move) {
  if (bot.state === 'loiter' && bot.planKey !== 'home') { bot.stuckTime = 0; bot.stuckAnchor = null; return; }
  const goal = bot.goal;
  const intended = bot.path.length || (goal && Math.hypot(goal.x - bot.x, goal.y - bot.y) > 0.35);
  if (!intended) { bot.stuckTime = 0; bot.stuckAnchor = null; return; }
  const moved = Math.hypot(bot.x - start.x, bot.y - start.y);
  bot.stuckAnchor ||= { x: start.x, y: start.y, t: 0 };
  bot.stuckAnchor.t += dt;
  const circling = bot.stuckAnchor.t >= STUCK_SECS && Math.hypot(bot.x - bot.stuckAnchor.x, bot.y - bot.stuckAnchor.y) < 0.3;
  if (bot.stuckAnchor.t >= STUCK_SECS) bot.stuckAnchor = { x: bot.x, y: bot.y, t: 0 };
  if (moved > Math.max(0.002, move * 0.15)) bot.stuckTime = circling ? STUCK_SECS : 0;
  else bot.stuckTime = (bot.stuckTime || 0) + dt;
  if (bot.stuckTime < STUCK_SECS || (bot.recoveryUntil || 0) > g.clock) return;
  if (!requestRouteTicket(g, bot)) { bot.waiting = true; return; }

  bot.waiting = false;
  bot.stuckTime = 0;
  bot.stuckCount = (bot.stuckCount || 0) + 1;
  if (bot !== g.tapeBot || !bot.task) {
    bot.stuckFailures = (bot.stuckFailures || 0) + 1;
    routeResult(g, bot, false);
    if (bot.stuckFailures >= MAX_ROUTE_FAILURES) bot.routeFailed = true;
  }
  if (bot.routeFailed) { bot.path = []; return; }
  bot.recoveryUntil = g.clock + STUCK_ESCAPE_SECS;
  bot.passing = null;

  if (bot.stuckCount >= 3) {
    const key = bot.task?.skipKey ?? bot.task?.key ?? bot.planKey;
    if (key) (bot.skip ||= {})[key] = g.clock + SKIP_SECS;
    bot.task = null;
    bot.planKey = null;
    bot.path = [];
    bot.repath = REPLAN;
    bot.recoveryUntil = g.clock + STUCK_ESCAPE_SECS * 2;
    bot.stuckCount = 0;
    return;
  }

  const away = goal || { x: bot.x, y: bot.y };
  const grid = buildGrid(g, 0.45, bot === g.tapeBot, bot);
  bot.path = plan(grid, bot, STUCK_ESCAPE_DISTANCE, (x, y, c) => c * 0.02 - Math.hypot(x - away.x, y - away.y) * 8);
  bot.repath = bot.path.length ? STUCK_ESCAPE_SECS : REPLAN;
}

export function followPath(g, bot, move, dt, onTurn = null, turnGoal = null, brakeDistance = Infinity) {
  const route = [bot.passing, ...(bot.path || [])].filter((point) => point && point !== bot);
  let stoppingDistance = 0, heading = bot.a;
  for (let i = 0; i < route.length; i++) {
    const point = route[i], d = Math.hypot(point.x - bot.x, point.y - bot.y);
    if (d < 1e-8) continue;
    const travelAngle = Math.atan2(point.y - bot.y, point.x - bot.x);
    const reverse = bot.state === 'flee'
      && Math.abs(angDiff(bot.a, travelAngle + Math.PI)) < Math.abs(angDiff(bot.a, travelAngle));
    const targetHeading = travelAngle + (reverse ? Math.PI : 0);
    if (Math.abs(angDiff(heading, targetHeading)) > TURN_FIRST) break;
    stoppingDistance += d;
    heading = targetHeading;
  }
  const routeDistance = route.length ? stoppingDistance : Infinity;
  move = motionDistance(bot, dt > 0 ? move / dt : 0, dt, Math.min(brakeDistance, routeDistance));
  let turned = false;
  const start = { x: bot.x, y: bot.y };
  bot.didTurn = false;
  while ((bot.path.length || bot.passing) && (move > 0 || !turned)) {
    const w = passingPoint(g, bot, bot.path[0]), d = Math.hypot(w.x - bot.x, w.y - bot.y);
    if (w === bot) { bot.blockWait = (bot.blockWait || 0) + dt; return 0; }
    if (d < 1e-6) {
      if (w === bot.passing) bot.passing = w.next || null;
      else bot.path.shift();
      continue;
    }
    const ang = Math.atan2(w.y - bot.y, w.x - bot.x);
    const reverse = bot.state === 'flee'
      && Math.abs(angDiff(bot.a, ang + Math.PI)) < Math.abs(angDiff(bot.a, ang));
    const headingGoal = ang + (reverse ? Math.PI : 0);
    if (!turned) { turned = bot.didTurn = true; if (Math.abs(turnTo(bot, headingGoal, dt, bot.state === 'flee' ? FLEE_TURN_RATE : TURN_RATE)) > TURN_FIRST) return move; }
    else if (Math.abs(angDiff(bot.a, headingGoal)) > TURN_FIRST) return move;
    const step = Math.min(d, move);
    if (!moveBot(g, bot, bot.x + Math.cos(ang) * step, bot.y + Math.sin(ang) * step)) {
      bot.passing = null; bot.repath = 0;
      return 0;
    }
    if (d <= move) {
      move -= d;
      if (w === bot.passing) { bot.passing = w.next || null; if (!bot.passing) bot.repath = 0; }
      else bot.path.shift();
      const next = bot.passing || bot.path[0] || turnGoal;
      if (onTurn && next && Math.hypot(next.x - bot.x, next.y - bot.y) > 1e-6
          && Math.abs(angDiff(ang, Math.atan2(next.y - bot.y, next.x - bot.x))) > 0.1
          && onTurn({ x: bot.x, y: bot.y })) return 0;
      continue;
    }
    move = 0;
  }
  return move;
}

// Get pushed out of a forklift that reached the bot anyway (and off the other bot).
export function pushOut(g, bot) {
  const allBots = bots(g);
  for (const c of truckCircles(g, false, bot)) {
    const d = Math.hypot(bot.x - c.x, bot.y - c.y), min = c.r + BOT_R * 0.8;
    if (d < min && d > 1e-6) { bot.x = c.x + (bot.x - c.x) / d * min; bot.y = c.y + (bot.y - c.y) / d * min; }
  }
  for (const w of g.walls) { // being pushed must never leave the bot inside a wall (or the repair mast)
    const d = rectDist(bot.x, bot.y, w);
    if (d >= BOT_R) continue;
    if (d > 1e-6) {
      const cx = Math.max(w.x, Math.min(bot.x, w.x + w.w)), cy = Math.max(w.y, Math.min(bot.y, w.y + w.h));
      bot.x = cx + (bot.x - cx) / d * BOT_R; bot.y = cy + (bot.y - cy) / d * BOT_R;
    } else { // centre inside the rectangle: leave through the nearest side
      const gaps = [[bot.x - w.x, -1, 0], [w.x + w.w - bot.x, 1, 0], [bot.y - w.y, 0, -1], [w.y + w.h - bot.y, 0, 1]].sort((a, b) => a[0] - b[0])[0];
      bot.x += gaps[1] * (gaps[0] + BOT_R); bot.y += gaps[2] * (gaps[0] + BOT_R);
    }
  }
  const p = { x: 0, y: 0 };
  for (const o of allBots) {
    if (!o || o === bot || o.show <= 0 || !botsCollide(g, bot, o)) continue;
    const d = Math.hypot(bot.x - o.x, bot.y - o.y);
    if (d >= BOT_SPACE) continue;
    const a = d > 1e-6 ? Math.atan2(bot.y - o.y, bot.x - o.x) : bot.a + Math.PI / 2;
    for (let i = 0; i < 16; i++) {
      p.x = o.x + Math.cos(a + i * Math.PI / 8) * BOT_SPACE;
      p.y = o.y + Math.sin(a + i * Math.PI / 8) * BOT_SPACE;
      if (clearBotSpot(g, bot, p) && allBots.every((b) => b === bot || b === o || b.show <= 0 || !botsCollide(g, bot, b) || Math.hypot(p.x - b.x, p.y - b.y) >= BOT_SPACE)) {
        bot.x = p.x; bot.y = p.y; break;
      }
    }
  }
}

// Compare the existing route and a same-side fallback using bounded motion prediction.
function fleeCollisionTime(bot, path, lanes, steps = 180) {
  const sim = { x: bot.x, y: bot.y, a: bot.a, motionSpeed: bot.motionSpeed ?? bot.travelSpeed ?? 0 };
  let index = 0;
  const dt = 1 / 120;
  for (let step = 1; step <= steps; step++) {
    let remaining = 0, heading = sim.a;
    for (let i = index; i < path.length; i++) {
      const p = path[i], d = Math.hypot(p.x - sim.x, p.y - sim.y);
      if (d < 1e-8) continue;
      const angle = Math.atan2(p.y - sim.y, p.x - sim.x);
      const target = angle + (Math.abs(angDiff(sim.a, angle + Math.PI)) < Math.abs(angDiff(sim.a, angle)) ? Math.PI : 0);
      if (Math.abs(angDiff(heading, target)) > TURN_FIRST) break;
      remaining += d;
      heading = target;
    }
    let move = motionDistance(sim, FLEE_SPEED, dt, index < path.length ? remaining : Infinity);
    let moved = 0, turned = false;
    while (index < path.length && (move > 0 || !turned)) {
      const p = path[index], dx = p.x - sim.x, dy = p.y - sim.y, d = Math.hypot(dx, dy);
      if (d < 1e-6) { index++; continue; }
      const angle = Math.atan2(dy, dx);
      const target = angle + (Math.abs(angDiff(sim.a, angle + Math.PI)) < Math.abs(angDiff(sim.a, angle)) ? Math.PI : 0);
      if (!turned) {
        turned = true;
        if (Math.abs(turnTo(sim, target, dt, FLEE_TURN_RATE)) > TURN_FIRST) break;
      } else if (Math.abs(angDiff(sim.a, target)) > TURN_FIRST) break;
      const distance = Math.min(d, move);
      sim.x += dx / d * distance; sim.y += dy / d * distance;
      moved += distance; move -= distance;
      if (distance < d) break;
      index++;
    }
    sim.motionSpeed = moved > 1e-8 ? moved / dt : Math.max(0, sim.motionSpeed - BOT_DECELERATION * dt);
    const time = step * dt;
    for (const lane of lanes) for (const c of lane.circles) {
      if (Math.hypot(sim.x - c.x - lane.vx * time, sim.y - c.y - lane.vy * time) < c.r + BOT_R + 0.05) return time;
    }
  }
  return Infinity;
}

export function emergencySidestep(g, bot) {
  const approaching = approachingTrucks(g, bot).sort((a, b) => a.gap - b.gap);
  if (!approaching.length) return null;
  const lanes = approaching.map(({ truck }) => ({
    circles: circlesOf(truck, botHeight(g, bot)),
    vx: Math.cos(truck.fl.a) * truck.fl.speed,
    vy: Math.sin(truck.fl.a) * truck.fl.speed,
  }));
  const truck = approaching[0].truck, angle = truck.fl.a + Math.PI / 2;
  const dx = Math.cos(angle), dy = Math.sin(angle);
  const side = Math.sign((bot.x - truck.fl.x) * dx + (bot.y - truck.fl.y) * dy) || 1;
  for (const sign of [side, -side]) {
    const point = { x: bot.x + dx * sign * 0.5, y: bot.y + dy * sign * 0.5 };
    if (![1, 2, 3, 4].every((n) => clearBotSpot(g, bot, {
      x: bot.x + (point.x - bot.x) * n / 4, y: bot.y + (point.y - bot.y) * n / 4,
    }))) continue;
    if (!Number.isFinite(fleeCollisionTime(bot, [point], lanes, 30))) return point;
  }
  return null;
}

// Prefer escaping an approaching truck's projected lane over simply running ahead of it.
export function fleePlan(g, bot, threats = []) {
  const trucks = truckCircles(g, false, bot);
  const previous = bot.fleePath && bot.path.at(-1);
  const lanes = [];
  for (const { truck: t, gap } of approachingTrucks(g, bot)) {
    const sign = Math.sign(t.fl.speed), dx = Math.cos(t.fl.a) * sign, dy = Math.sin(t.fl.a) * sign;
    const circles = circlesOf(t, botHeight(g, bot));
    if (gap >= truckCalmDistance(bot, t)) continue;
    const width = Math.max(...circles.map((c) => Math.abs((c.x - t.fl.x) * dy - (c.y - t.fl.y) * dx) + c.r)) + BOT_R + 0.3;
    const side = previous && (previous.x - t.fl.x) * dy - (previous.y - t.fl.y) * dx;
    lanes.push({ x: t.fl.x, y: t.fl.y, dx, dy, width, side, circles,
      vx: Math.cos(t.fl.a) * t.fl.speed, vy: Math.sin(t.fl.a) * t.fl.speed });
  }
  const grid = buildGrid(g, 0, bot === g.tapeBot, bot);
  grid.fleeing = true;
  const refugeFrom = bot.flareFlee && Number.isInteger(bot.flareFleeRoom) ? bot.flareFleeRoom
    : bot.fleeFromLoiter && Number.isInteger(bot.fleeFromRoom) ? bot.fleeFromRoom : -1;
  const adjacent = refugeFrom >= 0
    ? adjacentRoomIndices(g.rooms || [], g.doors || [], refugeFrom) : new Set();
  const reachable = adjacent.size ? reachableCells(grid, bot) : null;
  const refugeRooms = new Set();
  if (reachable) for (let id = 0; id < reachable.length; id++) {
    if (!reachable[id]) continue;
    const room = roomAtPoint(g.rooms || [], { x: ((id % grid.nx) + 0.5) * CELL, y: (Math.floor(id / grid.nx) + 0.5) * CELL });
    if (adjacent.has(room)) refugeRooms.add(room);
  }
  const refugeDistance = (x, y) => {
    let best = Infinity;
    for (const index of refugeRooms) {
      const room = g.rooms[index];
      best = Math.min(best, Math.hypot(Math.max(room.x - x, 0, x - room.x - room.w),
        Math.max(room.y - y, 0, y - room.y - room.h)));
    }
    return best;
  };
  // Right up against a truck, staying put must not score best: the nearby
  // formula's travel cost otherwise outweighs the clearance gained by
  // stepping away, so a bot just outside the lane froze in place blinking
  // red while the tail swung into it.
  const close = trucks.some((t) => Math.hypot(bot.x - t.x, bot.y - t.y) - t.r - BOT_R < 0.45);
  const score = (x, y, c, nearby = false) => {
    let clear = Infinity;
    for (const t of trucks) clear = Math.min(clear, Math.hypot(x - t.x, y - t.y) - t.r);
    for (const o of threats) clear = Math.min(clear, Math.hypot(x - o.x, y - o.y) - BOT_SPACE, pathDistance({ x, y }, o, o.path || []) - BOT_SPACE);
    let room = 1.5; // wall-hugging spots and corners are traps: a forklift can pin the bot there
    for (const w of g.walls) room = Math.min(room, rectDist(x, y, w));
    let lanePenalty = 0;
    for (const lane of lanes) {
      const rx = x - lane.x, ry = y - lane.y, lateral = rx * lane.dy - ry * lane.dx;
      if (rx * lane.dx + ry * lane.dy < -2) continue;
      lanePenalty += 9 * Math.max(0, 1 - Math.abs(lateral) / lane.width);
      if (Math.abs(lane.side) > 0.5 && lateral * lane.side < 0) lanePenalty += 10;
    }
    const refuge = refugeDistance(x, y);
    if (close && nearby) { // lateral escape only; corridor flight ahead keeps the far destination below
      return -Math.min(clear, 1.25) * 2 + (1.5 - room) + c * 1.8 + lanePenalty
        + (Number.isFinite(refuge) && refuge === 0 ? -0.5 : 0);
    }
    if (nearby && lanes.length) {
      return -Math.min(clear, 2) + (1.5 - room) + c * 1.8 + lanePenalty
        + (Number.isFinite(refuge) && refuge === 0 ? -0.5 : 0);
    }
    return -Math.min(clear, bot.flareFlee ? 6 : 4) * 3 + (1.5 - room) * 4 + c * 0.2 + lanePenalty
      + (Number.isFinite(refuge) ? refuge * 10 - (refuge === 0 ? 16 : 0) : 0);
  };
  const outsideLanes = (x, y) => lanes.every((lane) =>
    Math.abs((x - lane.x) * lane.dy - (y - lane.y) * lane.dx) >= lane.width);
  // A flare bot is running at least to another room, so its search reaches
  // further than an ordinary sidestep; the refuge bonus above aims it there.
  const budget = bot.flareFlee ? 11 : 7;
  const lateral = plan(grid, bot, budget, (x, y, c) => outsideLanes(x, y) ? score(x, y, c, true) : Infinity);
  if (!lateral.length && outsideLanes(bot.x, bot.y)) return lateral;
  const route = lateral.length ? lateral : plan(grid, bot, budget, (x, y, c) => score(x, y, c));
  if (route.length && lanes.length) {
    const collision = fleeCollisionTime(bot, route, lanes);
    if (Number.isFinite(collision)) {
      const sides = lanes.map((lane) => Math.sign((bot.x - lane.x) * lane.dy - (bot.y - lane.y) * lane.dx));
      const blocked = grid.blocked.slice();
      for (let j = 0; j < grid.ny; j++) for (let i = 0; i < grid.nx; i++) {
        const x = (i + 0.5) * CELL, y = (j + 0.5) * CELL;
        if (lanes.some((lane, k) => sides[k] && sides[k] * ((x - lane.x) * lane.dy - (y - lane.y) * lane.dx) < 0)) blocked[j * grid.nx + i] = 1;
      }
      const fallback = plan({ ...grid, blocked }, bot, budget, (x, y, c) =>
        -Math.min(...lanes.map((lane) => (x - bot.x) * lane.dx + (y - bot.y) * lane.dy)) + c * 0.1);
      if (fallback.length && fleeCollisionTime(bot, fallback, lanes) > collision) return fallback;
    }
  }
  return route;
}

// After the truck threat is gone, a flare bot keeps running until it is at
// least in another room: route to the centre of a room adjacent to the one
// it fled from (any other room when adjacency is unknown). Empty when no
// other room exists or none is reachable, which ends the long flee.
export function flareRefugePlan(g, bot) {
  const rooms = g.rooms || [];
  if (rooms.length < 2) return [];
  const from = Number.isInteger(bot.flareFleeRoom) ? bot.flareFleeRoom : -1;
  let targets = [...adjacentRoomIndices(rooms, g.doors || [], from)];
  if (!targets.length) targets = rooms.map((_, i) => i).filter((i) => i !== from);
  if (!targets.length) return [];
  const grid = buildGrid(g, 0, bot === g.tapeBot, bot);
  grid.fleeing = true;
  const centres = targets.map((i) => ({ x: rooms[i].x + rooms[i].w / 2, y: rooms[i].y + rooms[i].h / 2 }));
  const refugeDistance = (x, y) => Math.min(...targets.map((i) => rectDist(x, y, rooms[i])));
  const route = plan(grid, bot, routeMaxCost(g),
    (x, y, c) => refugeDistance(x, y) * 10 + c * 0.02,
    { points: centres, radius: 1.5 });
  const end = route.at(-1);
  return end && roomAtPoint(rooms, end) !== from && roomAtPoint(rooms, end) >= 0 ? route : [];
}

export function pathDistance(p, from, path) {
  let best = Infinity, start = from, length = 0;
  for (const end of path) {
    const dx = end.x - start.x, dy = end.y - start.y, d2 = dx * dx + dy * dy;
    const t = d2 ? Math.max(0, Math.min(1, ((p.x - start.x) * dx + (p.y - start.y) * dy) / d2)) : 0;
    best = Math.min(best, Math.hypot(p.x - start.x - t * dx, p.y - start.y - t * dy));
    length += Math.sqrt(d2);
    if (length >= 5) break;
    start = end;
  }
  return best;
}
