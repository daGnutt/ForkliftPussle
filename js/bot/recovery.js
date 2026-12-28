import { BOT_R, BOT_SPACE, bots, botKey, botHeight, circlesOf, laneAt, rectDist, truckCircles, assignBotSerial } from './common.js';
import { nearBox, REPLAN } from './nav.js';
import { viewingSpot } from './loiter.js';
import { makeBot } from './cleanbot.js';
import { makeInspector } from './inspector.js';
import { makeConeBot } from './conebot.js';
import { makeTapeBot, breakTrailingTape } from './tapebot.js';
import { makeFixBot, fixAbort } from './fixbot.js';
import { makeSorterBot, abortSorterBot } from './sorterbot.js';
import { dropSorterCargo } from '../game.js';
import { shiftKindBump, botKindForKey } from '../shiftreport.js';

export const MAX_ROUTE_FAILURES = 5, BOT_OIL_RADIUS = 0.65, RESPAWN_SECS = 1;
const BOT_IMPACT_SPEED = 2.6;
export const TILE_OPEN_SECS = 0.4, TILE_RISE_SECS = 0.8, TILE_SECS = TILE_OPEN_SECS * 2 + TILE_RISE_SECS;
const factories = { bot: makeBot, inspector: makeInspector, coneBot: makeConeBot, tapeBot: makeTapeBot, fixBot: makeFixBot, sorterBot: makeSorterBot };
const explosionQueues = new WeakMap();

export function spawnAllBots(g) {
  for (const bot of bots(g)) {
    if (bot.show < 1) {
      bot.debugSpawn = true;
      bot.lastJobTruck = g.trucks[0]?.id ?? null;
    }
  }
}

export function startBotExplosions(g) {
  explosionQueues.set(g, {
    pending: bots(g).map((bot) => ({ bot, generation: bot.generation || 0 })),
    next: g.clock + 1,
  });
}

export function stepBotExplosions(g) {
  const queue = explosionQueues.get(g);
  if (!queue || g.clock < queue.next) return;
  while (queue.pending.length) {
    const { bot, generation } = queue.pending.shift();
    if (!bots(g).includes(bot) || (bot.generation || 0) !== generation) continue;
    explodeBot(g, bot);
    queue.next = g.clock + 1;
    break;
  }
  if (!queue.pending.length) explosionQueues.delete(g);
}

export function routeResult(g, bot, reached) {
  bot.routeRetryAt = g.clock + REPLAN;
  bot.routeFailures = reached ? 0 : (bot.routeFailures || 0) + 1;
  if (reached) bot.botWaitSince = null;
  if (bot.routeFailures >= MAX_ROUTE_FAILURES) bot.routeFailed = true;
}

export const routeReady = (g, bot) => !bot.routeFailed && !(bot.routeRetryAt > g.clock);

function clearArrival(g, bot, p, radius, bounds = true, checkBots = true, ignoreTrucks = false) {
  return (!bounds || p.x >= radius && p.y >= radius && p.x <= g.w - radius && p.y <= g.h - radius)
    && !g.walls.some((w) => rectDist(p.x, p.y, w) < radius)
    && !g.stacks.some((s) => nearBox(s, p.x, p.y, radius))
    && (ignoreTrucks || !truckCircles(g, false, bot).some((c) => Math.hypot(p.x - c.x, p.y - c.y) < c.r + radius))
    && (!checkBots || !bots(g).some((b) => b !== bot && (b.show > 0 || b.floorTile)
      && Math.hypot(p.x - b.x, p.y - b.y) < radius + BOT_SPACE));
}

export function hatchBlocked(g, bot, ignoreTrucks = false) {
  // The wall itself is intentional; check from the first exposed body position to the lane.
  for (let show = 0; show <= 1.001; show += 0.2) {
    if (!clearArrival(g, bot, laneAt(g.hatch, show), BOT_R, false, false, ignoreTrucks)) return true;
  }
  return false;
}

export function floorArrivalSpot(g, bot) {
  if (g.botArrivalTile) return clearArrival(g, bot, g.botArrivalTile, 0.8) ? g.botArrivalTile : null;
  const nx = Math.floor(g.w), ny = Math.floor(g.h), n = nx * ny;
  const start = Math.floor(Math.random() * n);
  let fallback = null;
  for (let i = 0; i < n; i++) {
    const id = (start + i) % n, p = { x: id % nx + 0.5, y: Math.floor(id / nx) + 0.5 };
    if (!clearArrival(g, bot, p, 0.8)) continue;
    fallback ||= p;
    if (g.trucks.some((t) => !t.gone && viewingSpot(g, bot, p, t))) return p;
  }
  return fallback;
}

export const tileOpening = (tile) => Math.max(0, Math.min(1, tile.t / TILE_OPEN_SECS, (TILE_SECS - tile.t) / TILE_OPEN_SECS));

export function explodeBot(g, bot) {
  const burst = { x: bot.x, y: bot.y, t: g.clock }, generation = (bot.generation || 0) + 1;
  const kind = botKindForKey(botKey(g, bot));
  if (kind) shiftKindBump(g, 'botExplosions', kind);
  if (bot === g.tapeBot) breakTrailingTape(g);
  if (bot === g.fixBot) fixAbort(g, bot, bot.fix);
  if (bot === g.sorterBot) { dropSorterCargo(g, bot); abortSorterBot(g, bot); }
  (g.oil ||= []).push({ id: `bot:${botKey(g, bot)}:${generation}:${g.clock}`, x: burst.x, y: burst.y, r: BOT_OIL_RADIUS });
  const key = botKey(g, bot), extra = key?.startsWith('extraCleaners.');
  const enabled = bot.enabled;
  const fresh = (extra ? makeBot : factories[key])(g);
  for (const key of Object.keys(bot)) delete bot[key];
  Object.assign(bot, fresh, { burst, generation, respawnAt: g.clock + RESPAWN_SECS, replacement: true }, extra ? { enabled } : {});
  assignBotSerial(g, bot, key); // the replacement carries the next number, however the old one died
}

export function stepBotImpacts(g) {
  for (const bot of bots(g)) {
    if (bot.show !== 1 || bot.floorTile) continue;
    const truck = g.trucks.find((t) => !t.gone && Math.abs(t.fl.speed) > BOT_IMPACT_SPEED &&
      circlesOf(t, botHeight(g, bot)).some((c) => Math.hypot(bot.x - c.x, bot.y - c.y) < c.r + BOT_R));
    if (truck) {
      // A drawing tape bot hit this hard explodes rather than fleeing, but
      // its tape still breaks first, credited to the truck that hit it.
      if (bot === g.tapeBot) breakTrailingTape(g, truck.id);
      explodeBot(g, bot);
    }
  }
}

let crashHook = null;
// fn(g, bot, info) runs just before a bot explodes on its own (route/stuck failure), while its state is intact.
export function setBotCrashHook(fn) { crashHook = fn; }

function reportCrash(g, bot) {
  if (!crashHook) return;
  try {
    crashHook(g, bot, {
      bot: botKey(g, bot), reason: bot.stuckFailures >= MAX_ROUTE_FAILURES ? 'stuck' : 'route',
      routeFailures: bot.routeFailures || 0, stuckFailures: bot.stuckFailures || 0, clock: g.clock,
      x: bot.x, y: bot.y, a: bot.a, state: bot.state, planKey: bot.planKey ?? null,
      task: bot.task?.key ?? null, goal: bot.goal ?? null,
    });
  } catch { /* reporting must never break the simulation */ }
}

// Returns true while a replacement or floor arrival owns this simulation step.
export function stepRecovery(g, bot, dt) {
  if (bot.routeFailed) {
    reportCrash(g, bot);
    explodeBot(g, bot);
    return true;
  }
  if (bot.burst && g.clock - bot.burst.t > RESPAWN_SECS) delete bot.burst;
  if (bot.respawnAt > g.clock) return true;
  if (bot.floorTile) {
    const tile = bot.floorTile;
    if (bot.show < 1 && !clearArrival(g, bot, tile, BOT_R)) return true;
    tile.t = Math.min(TILE_SECS, tile.t + dt);
    bot.show = Math.max(0, Math.min(1, (tile.t - TILE_OPEN_SECS) / TILE_RISE_SECS));
    if (tile.t >= TILE_SECS) { delete bot.floorTile; delete bot.replacement; delete bot.debugSpawn; }
    return true;
  }
  return false;
}

export function startFloorArrival(g, bot) {
  if (bots(g).some((b) => b.floorTile)) return;
  if (bot.arrivalRetryAt > g.clock) return;
  bot.arrivalRetryAt = g.clock + 1;
  const spot = floorArrivalSpot(g, bot);
  if (!spot) return;
  g.botArrivalTile = { ...spot };
  Object.assign(bot, spot, { a: Math.random() * Math.PI * 2, floorTile: { ...spot, t: 0 }, show: 0, path: [], passing: null });
}
