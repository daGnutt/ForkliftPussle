import { BARREL_COLOR } from '../level.js';
import { FL, toWorld, topSpeed } from '../forklift.js';
import { BOX_HALF_X, halfY, LEVEL_H, FORK_CLEARANCE } from '../geom.js';
import { DOOR_APPROACH, doorwayFrame } from '../doorways.js';

export const BOT_R = 0.3; // about a quarter of a forklift's footprint
// every bot's speed is a fraction of the forklift's top speed
export const FL_SPEED = topSpeed(0), SPEED = FL_SPEED * 0.75, WORK_SPEED = FL_SPEED * 0.25;
export const FLEE_SPEED = FL_SPEED * 1.2, FLEE_BOT_SPEED = FL_SPEED * 1.25; // fleeing a moving forklift / a bot in right-of-way or a yelling worker
// Horn greeting morale boost: +50% transport and work rates for a minute,
// then a short cooldown before the bot can be greeted again. Flee and
// right-of-way speeds are never boosted (see the explicit call sites).
export const BOOST_FACTOR = 1.5, BOOST_SECS = 60, BOOST_COOLDOWN_SECS = 15;
export const boostFactor = (g, bot) => (bot?.boostUntil > (g?.clock ?? 0) ? BOOST_FACTOR : 1);
export const BOT_ACCELERATION = FL_SPEED * 4, BOT_DECELERATION = FL_SPEED * 6;
export function motionDistance(bot, speed, dt, stopDistance = Infinity) {
  if (dt <= 0) return 0;
  const target = Math.min(Math.max(0, speed), Math.sqrt(2 * BOT_DECELERATION * Math.max(0, stopDistance)));
  const current = Math.min(FLEE_BOT_SPEED, Math.max(0, bot.motionSpeed ?? bot.travelSpeed ?? 0));
  const change = Math.min(BOT_ACCELERATION * dt, Math.max(-BOT_DECELERATION * dt, target - current));
  bot.motionSpeed = Math.max(0, current + change);
  return bot.motionSpeed * dt;
}

export function updateMotionSpeed(bot, actualSpeed, dt) {
  bot.travelSpeed = actualSpeed;
  // Clamp: a push/teleport must not feed an unbounded speed back into motionDistance.
  bot.motionSpeed = actualSpeed > 1e-8
    ? Math.min(actualSpeed, FLEE_BOT_SPEED) : Math.max(0, (bot.motionSpeed ?? 0) - BOT_DECELERATION * dt);
}
export const botSpeedAtLeast = (bot, factor) => (bot.travelSpeed || 0) >= FL_SPEED * factor - 1e-6;
export const CELL = 0.25, SCARE = 1.3, CALM = 2.0, SHOW_SECS = 0.6;
export const TURN_RATE = 5, TURN_FIRST = 0.6; // max turning speed (rad/s; a tracked bot spins on the spot) and the heading error above which it turns before driving on
export const FLEE_TURN_RATE = 16;
export const angDiff = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
export function updateTracks(bot, start, halfWidth) {
  const travel = (bot.x - start.x) * Math.cos(bot.a) + (bot.y - start.y) * Math.sin(bot.a);
  const turn = angDiff(start.a, bot.a) * halfWidth;
  bot.trackLeft = ((bot.trackLeft || 0) + travel - turn) % 0.16;
  bot.trackRight = ((bot.trackRight || 0) + travel + turn) % 0.16;
}
// Turns the bot towards heading `ang` at no more than TURN_RATE; returns the heading error left.
export function turnTo(bot, ang, dt, rate = TURN_RATE) {
  const da = angDiff(bot.a, ang), step = Math.max(-rate * dt, Math.min(rate * dt, da));
  bot.a += step;
  return da - step;
}
// Turn for a follow-up move in the same step: followPath already used this step's turn budget if it turned.
export const turnAfterPath = (bot, ang, dt) => bot.didTurn ? angDiff(bot.a, ang) : turnTo(bot, ang, dt);
export const hash = (n) => { const t = Math.sin(n * 12.9898) * 43758.5453; return t - Math.floor(t); };

const HATCH_REPAIR_CLEARANCE = 2.5;

// Place the hatch as close to parking as possible while leaving room in front of it.
export function makeHatch(g, hatchWalls) {
  if (!g.zones?.length && !g.stacks.some((s) => s.layers.includes(BARREL_COLOR))) return null;
  const sides = hatchWalls || [
    { axis: 'x', fixed: 0, min: 0, max: g.w, nx: 0, ny: 1 },
    { axis: 'y', fixed: g.w, min: 0, max: g.h, nx: -1, ny: 0 },
    { axis: 'x', fixed: g.h, min: 0, max: g.w, nx: 0, ny: -1 },
    { axis: 'y', fixed: 0, min: 0, max: g.h, nx: 1, ny: 0 },
  ];
  const clearance = (h) => {
    const p = { x: h.x + h.nx * 0.5, y: h.y + h.ny * 0.5 };
    let c = Math.hypot(g.start.x - p.x, g.start.y - p.y) - 2;
    for (const s of g.stacks) c = Math.min(c, Math.hypot(s.x - p.x, s.y - p.y) - 1);
    for (const z of g.zones || []) c = Math.min(c, Math.hypot(z.x - p.x, z.y - p.y) - 0.7);
    if (g.repair) c = Math.min(c, Math.hypot(g.repair.x - p.x, g.repair.y - p.y) - HATCH_REPAIR_CLEARANCE);
    for (const w of g.walls.slice(4)) c = Math.min(c, rectDist(p.x, p.y, w) - 0.5);
    return c;
  };
  let best = null, bestD = Infinity, fallback = null, bestC = -Infinity, fallbackAny = null, bestAnyC = -Infinity;
  for (const side of sides) {
    const horizontal = side.axis === 'x', cross = side.fixed + (horizontal ? side.ny : side.nx) * 0.5;
    const at = (t) => horizontal
      ? { x: t, y: side.fixed, nx: side.nx, ny: side.ny }
      : { x: side.fixed, y: t, nx: side.nx, ny: side.ny };
    let spans = [[side.min + 0.45, side.max - 0.45]];
    const exclude = (lo, hi) => {
      spans = spans.flatMap(([a, b]) => hi <= a || lo >= b ? [[a, b]]
        : [...(lo > a ? [[a, lo]] : []), ...(hi < b ? [[hi, b]] : [])]);
    };
    const circle = (p, r) => {
      const d = cross - (horizontal ? p.y : p.x);
      if (Math.abs(d) >= r) return;
      const t = horizontal ? p.x : p.y, reach = Math.sqrt(r * r - d * d);
      exclude(t - reach, t + reach);
    };
    circle(g.start, 2.5);
    for (const s of g.stacks) circle(s, 1.5);
    for (const z of g.zones || []) circle(z, 1.2);
    if (g.repair) circle(g.repair, HATCH_REPAIR_CLEARANCE);
    for (const w of g.walls.slice(4)) {
      const a = horizontal ? w.y : w.x, b = a + (horizontal ? w.h : w.w);
      const d = Math.max(a - cross, 0, cross - b);
      if (d >= 1) continue;
      const reach = Math.sqrt(1 - d * d), t = horizontal ? w.x : w.y;
      exclude(t - reach, t + (horizontal ? w.w : w.h) + reach);
    }
    for (const [a, b] of spans) {
      const t = Math.max(a, Math.min(b, horizontal ? g.parking.x : g.parking.y));
      const h = at(t), d = Math.hypot(h.x - g.parking.x, h.y - g.parking.y);
      if (d < bestD) { best = h; bestD = d; }
    }
    // Retain the old best-clearance fallback when no wall has enough space.
    for (let k = 1; k < 20; k++) {
      const h = at(side.min + (side.max - side.min) * k / 20);
      const p = { x: h.x + h.nx * 0.5, y: h.y + h.ny * 0.5 };
      const c = clearance(h);
      if (c > bestAnyC) { fallbackAny = h; bestAnyC = c; }
      if (g.repair && Math.hypot(g.repair.x - p.x, g.repair.y - p.y) < HATCH_REPAIR_CLEARANCE) continue;
      if (c > bestC) { fallback = h; bestC = c; }
    }
  }
  best ||= fallback || fallbackAny;
  return { x: best.x, y: best.y, nx: best.nx, ny: best.ny, a: Math.atan2(best.ny, best.nx) };
}

export const botHome = (h) => ({ x: h.x + h.nx * (BOT_R + 0.1), y: h.y + h.ny * (BOT_R + 0.1) });

// Where a bot is drawn: it keeps its full size and slides in/out of the hatch, so while `show` < 1 it sits (partly) inside the wall,
// which hides it; `show` is the progress of that slide.
export const BOT_SLIDE = BOT_R + 0.1 + 0.5; // from home to fully inside the wall
export function botDrawPos(b, h) {
  if (b.floorTile) return { x: b.x, y: b.y, z: -1.6 * (1 - b.show) };
  const s = (1 - b.show) * BOT_SLIDE;
  const hop = b.hopZ || 0; // greeting hop, host-updated plain field (syncs/saves)
  return h ? { x: b.x - h.nx * s, y: b.y - h.ny * s, z: hop } : { x: b.x, y: b.y, z: hop };
}

// How far the hatch roller door is lifted (0 shut .. 1 open), derived
// from the bots using it so guests/saves need no extra state: the door
// races ahead of an emerging bot (fully open before it is halfway out),
// stays open while a bot is in the lane or heading home to it, and
// closes behind a retracting bot in the last part of its slide.
export function hatchDoorLift(g) {
  if (!g.hatch) return 0;
  let lift = 0;
  for (const bot of bots(g)) {
    if (bot.floorTile || !(bot.show > 0)) continue;
    if (bot.show < 1) lift = Math.max(lift, Math.min(1, bot.show / 0.45));
    else if (bot.leaving || bot.planKey === 'home' || hatchGap(g, bot) < HATCH_CLEARANCE)
      lift = Math.max(lift, Math.max(0, Math.min(1, (1.7 - hatchGap(g, bot)) / 0.7)));
  }
  return lift;
}

// The bot hatch as a miniature factory roller door: dark opening, side
// rails, alternating steel slats that bunch up under the header box as
// the yellow bottom bar rises with `lift`.
export function addBotHatch(mesh, g, lift = hatchDoorLift(g)) {
  const h = g.hatch;
  if (!h) return;
  const at = (out, side = 0) => [h.x + h.nx * out - h.ny * side, h.y + h.ny * out + h.nx * side];
  const [ox, oy] = at(0.015);
  // Opening/rail tops stop below the header top plane: coplanar top
  // faces under the header z-fight in overview/chase views.
  mesh.cuboid(ox, oy, h.a, 0.015, 0.45, 0, 1.63, '#15181b'); // dark opening
  for (const side of [-1, 1]) {
    const [rx, ry] = at(0.04, side * 0.44);
    mesh.cuboid(rx, ry, h.a, 0.04, 0.035, 0, 1.64, '#3b4048'); // side rail
    mesh.cuboid(rx, ry, h.a, 0.045, 0.036, 0, 0.18, '#e8c52e'); // hazard foot
  }
  const bar = 0.12, header = 1.56, z0 = lift * (header - bar);
  const [bx, by] = at(0.045);
  mesh.cuboid(bx, by, h.a, 0.03, 0.42, z0, z0 + bar, '#f4c414'); // bottom bar
  const n = 8, slat = (header - z0 - bar) / n;
  // Fully open, the slats have bunched to nothing; drawing zero-height
  // slats stacks coplanar faces that z-fight.
  for (let i = 0; slat > 0.001 && i < n; i++)
    mesh.cuboid(bx, by, h.a, 0.025, 0.42, z0 + bar + i * slat, z0 + bar + (i + 1) * slat,
      i & 1 ? '#aeb5bd' : '#c9cfd6');
  const [hx, hy] = at(0.05);
  mesh.cuboid(hx, hy, h.a, 0.05, 0.48, header, 1.65, '#3b4048'); // header box
  // Yellow stripe stands clearly proud of the header front and top:
  // sharing either plane z-fights in overview/chase views.
  mesh.cuboid(hx, hy, h.a, 0.062, 0.48, 1.6, 1.657, '#e8c52e');
}

// A bot drives straight out of its hatch and straight back in, always forwards: `show` (0..1) is how far along that
// line from `botHome` to `botLane` it is. It goes in and out via the lane point, where it turns to face the wall before driving in.
export const LANE = 1.1; // distance of the lane point (the bot's goal when going home) from the wall
export const laneAt = (h, show) => { const d = (LANE - (BOT_R + 0.1)) * show + BOT_R + 0.1; return { x: h.x + h.nx * d, y: h.y + h.ny * d }; };
export const botLane = (h) => laneAt(h, 1);
export const BOT_SPACE = BOT_R * 2 + 0.04;
export const BOT_WORK_SPACE = BOT_SPACE + 0.12;
export const HATCH_CLEARANCE = BOT_SPACE + 0.6;
export const tapeDeploying = (bot) => bot?.tapeJob?.phase === 'draw' && bot.state !== 'flee';
export const botsCollide = (g, a, b) => g.hard
  && (a.state !== 'right-of-way' || a === g.tapeBot && tapeDeploying(a))
  && (b.state !== 'right-of-way' || b === g.tapeBot && tapeDeploying(b));
export const BOT_KEYS = ['bot', 'inspector', 'coneBot', 'tapeBot', 'fixBot', 'sorterBot'];
export const bots = (g) => [...BOT_KEYS.map((k) => g[k]), ...(g.extraCleaners || [])].filter(Boolean);
export const posingPhotoTask = (g) => ['zone-photo', 'truck-photo'].includes(g.inspector?.task?.type)
  ? g.inspector.task : null;
export const photoGroupMember = (g, bot) => !!posingPhotoTask(g)
  && bot !== g.inspector && bot.show === 1 && bot.state === 'loiter';
export const botKey = (g, bot) => BOT_KEYS.find((key) => g[key] === bot)
  ?? (g.extraCleaners?.includes(bot) ? `extraCleaners.${g.extraCleaners.indexOf(bot)}` : undefined);
export const botByKey = (g, key) => key?.startsWith('extraCleaners.')
  ? g.extraCleaners?.[Number(key.slice('extraCleaners.'.length))] : g[key];

// Bot serial numbers, per type: the first cleaner on level 136 is Cleaner
// 136, its replacement Cleaner 137, however it died (run over, route
// failure, stuck). Extra cleaners consume numbers as they are created and
// keep theirs when they leave and return. Daily and endless start at 0.
// The counter lives on the game state (saved and snapshotted); each bot
// carries its own serialNo so guests see the same names (serialNo, not
// serial: the sorter bot's `serial` is its job counter).
export const BOT_SERIAL_KINDS = { bot: 'cleaner', inspector: 'inspector', coneBot: 'cone', tapeBot: 'tape', fixBot: 'fix', sorterBot: 'sorter' };
export const botSerialKind = (key) => BOT_SERIAL_KINDS[key] || (key?.startsWith('extraCleaners.') ? 'cleaner' : null);
const okSerial = (n) => Number.isInteger(n) && n >= 0;
// Fill in any missing serials/counter (fresh games, old saves without the
// fields) without renumbering bots that already have one. Old saves fall
// back to base + generation per slot, extras taking the next free number,
// so numbers stay unique going forward even if the history is approximate.
export function ensureBotSerials(g, base = g.daily || g.endless ? 0 : Math.max(0, g.level | 0)) {
  const next = {};
  for (const kind of Object.values(BOT_SERIAL_KINDS)) {
    const saved = g.botSerialNext?.[kind];
    next[kind] = Math.max(base, okSerial(saved) ? saved : base);
  }
  for (const key of BOT_KEYS) {
    const bot = g[key], kind = BOT_SERIAL_KINDS[key];
    if (bot && okSerial(bot.serialNo)) next[kind] = Math.max(next[kind], bot.serialNo + 1);
  }
  for (const bot of g.extraCleaners || [])
    if (bot && okSerial(bot.serialNo)) next.cleaner = Math.max(next.cleaner, bot.serialNo + 1);
  const assign = (bot, kind) => {
    if (!bot || okSerial(bot.serialNo)) return;
    const fallback = base + (bot.generation || 0);
    bot.serialNo = fallback >= next[kind] ? fallback : next[kind];
    next[kind] = bot.serialNo + 1;
  };
  for (const key of BOT_KEYS) assign(g[key], BOT_SERIAL_KINDS[key]);
  for (const bot of g.extraCleaners || []) assign(bot, 'cleaner');
  g.botSerialNext = next;
  return g;
}
// Give a newly created bot (extra cleaner, explosion replacement, the
// endless sorter) the next serial for its type.
export function assignBotSerial(g, bot, key) {
  const kind = botSerialKind(key);
  if (!bot || !kind) return bot;
  const had = okSerial(bot.serialNo);
  ensureBotSerials(g);
  if (!had && okSerial(bot.serialNo)) return bot; // already in place: ensure assigned it
  bot.serialNo = g.botSerialNext[kind]++;
  return bot;
}
// Priority, highest first: box resetter, inspector, tape bot, cleaner, cone bot.
export const PRIORITY = ['fixBot', 'inspector', 'sorterBot', 'tapeBot', 'bot', 'coneBot'];
export const outranks = (g, a, b) => {
  const rank = (bot) => {
    const key = botKey(g, bot);
    return key?.startsWith('extraCleaners.')
      ? [PRIORITY.indexOf('bot'), Number(key.slice('extraCleaners.'.length)) + 1] : [PRIORITY.indexOf(key), 0];
  };
  const [ar, ai] = rank(a), [br, bi] = rank(b);
  return ar < br || ar === br && ai < bi;
};
const hatchTraffic = new WeakMap();
export function hatchGap(g, p) {
  if (!g.hatch) return Infinity;
  const start = laneAt(g.hatch, 0), lane = botLane(g.hatch);
  const dx = lane.x + g.hatch.nx * 0.8 - start.x, dy = lane.y + g.hatch.ny * 0.8 - start.y;
  const t = Math.max(0, Math.min(1, ((p.x - start.x) * dx + (p.y - start.y) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(p.x - start.x - t * dx, p.y - start.y - t * dy);
}

export function requestHatch(g, bot) {
  let traffic = hatchTraffic.get(g.hatch);
  if (!traffic) { traffic = { owner: null, queue: [], exiting: false }; hatchTraffic.set(g.hatch, traffic); }
  const live = bots(g).filter((b) => !b.floorTile && b.mode !== 'hidden' && !b.routeFailed && !(b.respawnAt > g.clock));
  const requesting = (b) => live.includes(b) && (b.show < 1 || b.planKey === 'home');
  traffic.queue = traffic.queue.filter(requesting);
  if (requesting(bot) && !traffic.queue.includes(bot)) traffic.queue.push(bot);
  const active = live.find((b) => b.show > 0 && b.show < 1);
  // Recover a saved mid-slide before granting any new entry or exit.
  if (active) { traffic.owner = active; traffic.exiting = !active.leaving; }
  else if (!live.includes(traffic.owner)
    || traffic.exiting && traffic.owner.show === 1 && hatchGap(g, traffic.owner) >= HATCH_CLEARANCE
    || !requesting(traffic.owner) && (!traffic.exiting || hatchGap(g, traffic.owner) >= HATCH_CLEARANCE)) traffic.owner = null;
  if (!traffic.owner) {
    traffic.owner = traffic.queue[0] || null;
    traffic.exiting = traffic.owner?.show < 1 && !traffic.owner.leaving;
  }
  traffic.queue = traffic.queue.filter((b) => b !== traffic.owner);
  return traffic.owner === bot;
}

export const hatchExitPending = (g, bot) => {
  const traffic = hatchTraffic.get(g.hatch);
  if (traffic?.owner !== bot || !traffic.exiting || bot.show !== 1) return false;
  if (hatchGap(g, bot) < HATCH_CLEARANCE) return true;
  traffic.owner = null;
  traffic.exiting = false;
  return false;
};

export function hatchBusy(g, bot) {
  if (!requestHatch(g, bot)) return true;
  const lane = botLane(g.hatch);
  return bots(g).some((o) => o !== bot && !o.floorTile && o.show > 0
    && (o.show < 1 || Math.hypot(o.x - lane.x, o.y - lane.y) < BOT_SPACE));
}
export function place(g, bot, a) { const p = laneAt(g.hatch, bot.show); bot.x = p.x; bot.y = p.y; bot.a = a; }
export function emerge(g, bot, dt) {
  if (hatchBusy(g, bot)) return;
  bot.show = Math.min(1, bot.show + dt / SHOW_SECS * (bot === g.tapeBot ? 2 : 1));
  place(g, bot, g.hatch.a);
}
export function retract(g, bot, dt) {
  if (hatchBusy(g, bot)) return;
  bot.path = [];
  if (!bot.leaving) {
    const lane = botLane(g.hatch);
    bot.x = lane.x; bot.y = lane.y;
    if (Math.abs(turnTo(bot, g.hatch.a + Math.PI, dt)) > 0.05) return;
    bot.leaving = true;
  }
  bot.show = Math.max(0, bot.show - dt / SHOW_SECS * (bot === g.tapeBot ? 2 : 1));
  place(g, bot, g.hatch.a + Math.PI);
  if (bot.show === 0) { bot.mode = 'hidden'; bot.leaving = false; }
}
export function rectDist(x, y, w) {
  const dx = Math.max(w.x - x, 0, x - (w.x + w.w)), dy = Math.max(w.y - y, 0, y - (w.y + w.h));
  return Math.hypot(dx, dy);
}

// Circles approximating each forklift (and its carried stack): { x, y, r }.
// A forklift rolling faster than MOVING_SPEED (tiles/s) counts as moving; only moving ones scare a bot.
export const MOVING_SPEED = 0.15;
export function botHeight(g, bot) {
  if (bot === g.tapeBot) return 1.55;
  if (bot === g.coneBot) return 0.70;
  if (bot === g.inspector) return 0.51;
  if (bot === g.fixBot) return 0.52 + 1.72 * Math.max(0, Math.min(1, bot.unfold || 0));
  if (bot === g.sorterBot) return 0.83;
  return 0.46;
}

export function carriedBottom(t) {
  const physical = t.hy ?? t.H ?? 0;
  const drawn = Math.max((t.hf ?? physical) - FORK_CLEARANCE, t.carriedRest || 0);
  return Math.max(0, Math.min(physical, drawn)) * LEVEL_H;
}

export const circlesOf = (t, height = Infinity) => {
  const out = [];
  const forkHeight = Math.min(t.hy ?? t.H ?? 0, t.hf ?? t.hy ?? t.H ?? 0) * LEVEL_H;
  const circles = [[-1.7, 0.6], [-1.1, 0.6], [-0.5, 0.6], [0.1, 0.6]];
  if (forkHeight <= height) circles.push([0.9, 0.35], [1.4, 0.35]);
  for (const [x, r] of circles) out.push({ ...toWorld(t.fl, x, 0), r });
  if (t.carried) {
    if (height === Infinity) out.push({ ...toWorld(t.fl, FL.carryX, 0), r: 0.75 });
    else for (let i = 0; i < t.carried.length; i++) {
      if (carriedBottom(t) + i * LEVEL_H > height) continue;
      const off = t.carriedOffs?.[i] || { x: 0, y: 0 };
      out.push({ ...toWorld(t.fl, FL.carryX + off.x, off.y),
        r: Math.max(0.75, Math.hypot(BOX_HALF_X, halfY(t.carriedPen?.[i]))) });
    }
  }
  return out;
};
export function truckCircles(g, movingOnly = false, bot = null) {
  const out = [];
  for (const t of g.trucks) {
    if (t.gone || (movingOnly && Math.abs(t.fl.speed) <= MOVING_SPEED)) continue;
    out.push(...circlesOf(t, bot ? botHeight(g, bot) : Infinity));
  }
  return out;
}

export const JOB_TRUCK_CLEARANCE = 2;
export const clearOfTrucks = (point, trucks) => trucks.every((c) =>
  Math.hypot(point.x - c.x, point.y - c.y) >= c.r + JOB_TRUCK_CLEARANCE);

// Smallest gap between the bot and a forklift that is moving towards it (stationary ones and ones driving away are no threat).
export function safeDoorwayPassing(g, bot, truck) {
  if (!(bot.travelSpeed > MOVING_SPEED) || bot.state === 'flee' || Math.abs(truck.fl.steer || 0) > 0.03) return false;
  const next = bot.passing || bot.path?.find((p) => Math.hypot(p.x - bot.x, p.y - bot.y) > 0.05);
  if (!next) return false;
  const length = Math.hypot(next.x - bot.x, next.y - bot.y);
  if (length < 0.05) return false;
  const direction = { x: (next.x - bot.x) / length, y: (next.y - bot.y) / length };
  if (direction.x * Math.cos(bot.a) + direction.y * Math.sin(bot.a) < 0.98) return false;
  const velocity = { x: Math.cos(truck.fl.a) * truck.fl.speed, y: Math.sin(truck.fl.a) * truck.fl.speed };
  const botVelocity = { x: direction.x * bot.travelSpeed, y: direction.y * bot.travelSpeed };
  const radius = bot.navRadius ?? BOT_R, circles = circlesOf(truck, botHeight(g, bot));
  return (g.doors || []).some((d) => {
    const frame = doorwayFrame(d), sign = Math.sign(frame.direction(velocity));
    if (Math.abs(frame.direction(velocity)) < Math.abs(truck.fl.speed) * 0.98
      || frame.direction(direction) * sign > -0.98) return false;
    const near = (p) => Math.abs(frame.along(p)) <= frame.depth / 2 + DOOR_APPROACH;
    if (!near(bot) || !near(truck.fl)) return false;
    const fits = (p, r, side) => frame.across(p) * side >= r + 0.08
      && frame.across(p) * side <= frame.span / 2 - r - 0.05;
    if (!fits(bot, radius, -sign) || !circles.every((c) => fits(c, c.r, sign))) return false;
    const route = [bot.passing, bot.passing?.next, ...(bot.path || [])].filter(Boolean);
    if (!route.filter(near).every((p) => fits(p, radius, -sign))) return false;
    const relative = { x: botVelocity.x - velocity.x, y: botVelocity.y - velocity.y };
    const speed2 = relative.x ** 2 + relative.y ** 2;
    const horizon = Math.min(3, (frame.depth + DOOR_APPROACH * 2 + 2) / Math.sqrt(speed2));
    const yaw = Math.abs(truck.fl.speed * Math.tan(truck.fl.steer || 0) / FL.L);
    if (yaw * (Math.abs(truck.fl.speed) * horizon ** 2 / 2 + 2 * horizon) > 0.05) return false;
    if (!fits({ x: bot.x + botVelocity.x * horizon, y: bot.y + botVelocity.y * horizon }, radius, -sign)
      || !circles.every((c) => fits({ x: c.x + velocity.x * horizon, y: c.y + velocity.y * horizon }, c.r, sign))) return false;
    return circles.every((c) => {
      const dx = bot.x - c.x, dy = bot.y - c.y;
      const time = Math.max(0, Math.min(horizon, -(dx * relative.x + dy * relative.y) / speed2));
      return Math.hypot(dx + relative.x * time, dy + relative.y * time) > radius + c.r + 0.15;
    });
  });
}

const truckMotion = new WeakMap();
export function recordTruckMotion(truck, previousSpeed, clock, dt) {
  truckMotion.set(truck, { clock, acceleration: dt > 0 ? (truck.fl.speed - previousSpeed) / dt : 0 });
}

export function approachingTrucks(g, p) {
  const out = [];
  for (const t of g.trucks) {
    if (t.gone) continue;
    const motion = truckMotion.get(t);
    const acceleration = motion?.clock === g.clock && motion.acceleration * t.fl.speed > 0 ? motion.acceleration : 0;
    const starting = Math.abs(t.fl.speed) <= MOVING_SPEED && !!acceleration;
    if (Math.abs(t.fl.speed) <= MOVING_SPEED && !starting) continue;
    const vx = Math.cos(t.fl.a) * t.fl.speed, vy = Math.sin(t.fl.a) * t.fl.speed;
    const ahead = vx * (p.x - t.fl.x) + vy * (p.y - t.fl.y) > 0;
    if (!ahead && !starting && Math.abs(t.fl.steer || 0) <= 0.03) continue;
    if (safeDoorwayPassing(g, p, t)) continue;
    const height = botHeight(g, p);
    const currentCircles = circlesOf(t, height);
    const gapAt = (circles) => Math.min(...circles.map((c) => Math.hypot(p.x - c.x, p.y - c.y) - c.r - BOT_R));
    const currentGap = gapAt(currentCircles);
    let gap = currentGap;
    const speed = Math.abs(t.fl.speed) + (starting ? Math.abs(acceleration) * 0.6 : 0);
    const yaw = speed * Math.abs(Math.tan(t.fl.steer || 0)) / FL.L;
    const radius = Math.max(...currentCircles.map((c) => Math.hypot(c.x - t.fl.x, c.y - t.fl.y)));
    const reach = speed * 0.6 + 2 * radius * Math.min(1, yaw * 0.3);
    if ((starting || Math.abs(t.fl.steer || 0) > 0.03) && currentGap < truckCalmDistance(p, t) + reach) {
      const fl = { ...t.fl }, projected = { ...t, fl };
      for (let i = 0; i < 6; i++) {
        if (starting) fl.speed += acceleration * 0.1;
        fl.a += fl.speed * Math.tan(fl.steer || 0) / FL.L * 0.1;
        fl.x += Math.cos(fl.a) * fl.speed * 0.1;
        fl.y += Math.sin(fl.a) * fl.speed * 0.1;
        gap = Math.min(gap, gapAt(circlesOf(projected, height)));
      }
    }
    if (!ahead && gap >= currentGap - 0.01) continue;
    out.push({ truck: t, gap, currentGap });
  }
  return out;
}
export const approachGap = (g, p) => Math.min(Infinity, ...approachingTrucks(g, p).map(({ currentGap }) => currentGap));
export const truckScareDistance = (bot, truck) => (bot.scareDistance ?? SCARE) + Math.abs(truck.fl.speed) * 0.35;
export const truckCalmDistance = (bot, truck) => Math.max(bot.calmDistance ?? CALM, (bot.scareDistance ?? SCARE) + CALM - SCARE)
  + Math.abs(truck.fl.speed) * 0.35;
export function inTruckLane(g, bot, truck) {
  const sign = Math.sign(truck.fl.speed), dx = Math.cos(truck.fl.a) * sign, dy = Math.sin(truck.fl.a) * sign;
  const circles = circlesOf(truck, botHeight(g, bot));
  const width = Math.max(...circles.map((c) => Math.abs((c.x - truck.fl.x) * dy - (c.y - truck.fl.y) * dx) + c.r)) + BOT_R + 0.3;
  return Math.abs((bot.x - truck.fl.x) * dy - (bot.y - truck.fl.y) * dx) < width;
}

// The endless-mode lorry (delivery bay or incoming dock) whose trailer
// interior contains `p`, expanded by `margin`, with a point just outside
// its gate. Idle bots must never park in there: the trailer is a workplace
// that closes and drives off, not a waiting room. Null outside endless.
export function endlessTruckAt(g, p, margin = 0) {
  const e = g?.endless;
  if (!e) return null;
  const inside = (a) => p.x >= a.x - margin && p.x <= a.x + a.w + margin
    && p.y >= a.y - margin && p.y <= a.y + a.h + margin;
  for (const b of e.bays || []) {
    if (b.state !== 'away' && inside(b.area))
      return { area: b.area, axis: 'y', exit: { x: b.area.x + b.area.w / 2, y: b.area.y - margin - 0.75 } };
  }
  for (const d of e.docks || []) {
    if (d.state !== 'free' && inside(d.area))
      return { area: d.area, axis: 'x', exit: { x: d.side < 0 ? d.area.x + d.area.w + margin + 0.75 : d.area.x - margin - 0.75, y: d.area.y + d.area.h / 2 } };
  }
  return null;
}
export const inEndlessTruck = (g, p, margin = 0) => !!endlessTruckAt(g, p, margin);

// Smallest gap between the bot and any forklift.
export function truckGap(g, p, movingOnly = false, bot = null) {
  let best = Infinity;
  for (const c of truckCircles(g, movingOnly, bot)) best = Math.min(best, Math.hypot(p.x - c.x, p.y - c.y) - c.r - BOT_R);
  return best;
}

export const STACK_R = 0.75, REACH = 1.25;
export const underStack = (g, p) => g.stacks.some((s) => Math.hypot(s.x - p.x, s.y - p.y) < STACK_R);
export const zoneMarkKey = (z) => `${z.x},${z.y},${z.color}`;
export const areaMarkKey = (a) => `${a.color}:${a.x},${a.y},${a.w},${a.h}`;
export const zonesInArea = (g, a) => g.zones.filter((z) => z.color === a.color
  && z.x >= a.x - 0.1 && z.x <= a.x + a.w + 0.1
  && z.y >= a.y - 0.1 && z.y <= a.y + a.h + 0.1);

// Cones frame slicks and the actual footprint of inspected stacks. Existing cones are


export const BEACON_COLORS = {
  work: '#f5ab18',       // amber: going to work or actively working
  rightOfWay: '#3f42ff', // blue: requesting / holding right-of-way
  greet: '#b04dff',      // purple: answering a honk (greeting pause)
  flee: '#ff0d00',       // red: fleeing
  off: '#3a4044',        // unlit housing when no work
};

export function beaconState(bot, hasWork = bot?.state === 'working' || bot?.state === 'going-to-work', clock = null) {
  if (!bot) return { mode: 'off', color: BEACON_COLORS.off, flash: false, emissive: false };
  // Sitting out the post-flee cooldown: red blink, fading intensity, so
  // the player can see the bot recovering rather than stuck.
  const recovering = bot.state === 'flee'
    && clock !== null && !bot.fleePath && bot.fleeCalmAt > clock;
  if (bot.state === 'flee' && !recovering) {
    return { mode: 'flee', color: BEACON_COLORS.flee, flash: true, emissive: true, intensity: 1 };
  }
  if (clock !== null && bot.greetBlinkUntil > clock) {
    // Greeting double-blink: two short bursts, both lenses (mesh.js),
    // repeating for the whole greeting pause, in purple so it cannot be
    // mistaken for the amber work blink. Active flee (above) still wins,
    // so red always means "fleeing now"; purple outranks the fading
    // recovering blink and the blue right-of-way blink.
    const phase = (clock - (bot.greetAt ?? clock)) % 0.36;
    return { mode: 'greet', color: BEACON_COLORS.greet, flash: false, emissive: true,
      intensity: phase < 0.12 || (phase >= 0.18 && phase < 0.3) ? 1 : 0.08 };
  }
  if (recovering) {
    const intensity = Math.max(0.1, Math.min(1, (bot.fleeCalmAt - clock) / 0.75));
    return { mode: 'flee', color: BEACON_COLORS.flee, flash: true, emissive: true, intensity };
  }
  if (bot.state === 'right-of-way') {
    return { mode: 'right-of-way', color: BEACON_COLORS.rightOfWay, flash: true, emissive: true };
  }
  if (hasWork) {
    return { mode: 'work', color: BEACON_COLORS.work, flash: true, emissive: true };
  }
  return { mode: 'off', color: BEACON_COLORS.off, flash: false, emissive: false };
}

// Resolves the part's [color, emissive] tuple for a given beacon + blink phase (`lit` defaults to true).
export function beaconPartStyle(beacon, lit = true) {
  if (!beacon || beacon.mode === 'off' || !beacon.emissive) {
    return [BEACON_COLORS.off, false];
  }
  const on = !beacon.flash || lit;
  if (!on) return [BEACON_COLORS.off, false];
  const intensity = beacon.intensity ?? 1;
  if (intensity >= 1) return [beacon.color, true];
  const mix = (a, b) => Math.round(parseInt(a, 16) * intensity + parseInt(b, 16) * (1 - intensity))
    .toString(16).padStart(2, '0');
  const c = beacon.color, o = BEACON_COLORS.off;
  return [`#${mix(c.slice(1, 3), o.slice(1, 3))}${mix(c.slice(3, 5), o.slice(3, 5))}${mix(c.slice(5, 7), o.slice(5, 7))}`, true];
}