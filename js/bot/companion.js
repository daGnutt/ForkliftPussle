import { bots } from './common.js';
import { FL, toWorld } from '../forklift.js';
import { roomAtPoint } from '../doorways.js';

const crossings = new WeakMap();
const nextAttempt = new WeakMap();
const nextCatchup = new WeakMap();
const inside = (p, r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;

export const roomAt = (g, p) => roomAtPoint(g.rooms || [], p);

function clearPostFleeLoiter(bot) {
  const active = bot.loiterAfterFleeFrom != null || bot.loiterTargetRoom != null;
  delete bot.loiterAfterFleeFrom;
  delete bot.loiterTargetRoom;
  if (active) { bot.path = []; bot.passing = null; bot.loiter = null; bot.repath = 0; }
}

export function markPlayerPens(pens, truck, clock) {
  for (const pen of pens || []) {
    pen.sourceTruck = truck;
    pen.sourceAt = clock;
  }
}

export function playerOf(pens) {
  let latest = null, ambiguous = false;
  for (const pen of pens || []) {
    if (!Number.isInteger(pen.sourceTruck)) continue;
    const time = pen.sourceAt ?? 0;
    if (!latest || time > latest.time) { latest = { id: pen.sourceTruck, time }; ambiguous = false; }
    else if (time === latest.time && pen.sourceTruck !== latest.id) ambiguous = true;
  }
  return ambiguous ? null : latest;
}

export function forgetTruck(g, id) {
  crossings.get(g)?.delete(id);
  const clear = (object) => {
    if (object?.sourceTruck === id) object.sourceTruck = null;
    if (object?.damageBy === id) object.damageBy = null;
  };
  for (const stack of g.stacks || []) for (const pen of stack.pen || []) clear(pen);
  for (const truck of g.trucks || []) for (const pen of truck.carriedPen || []) clear(pen);
  for (const group of [g.oil, g.skidMarks, g.cones, g.tapes]) for (const item of group || []) clear(item);
  for (const bot of bots(g)) {
    if ((bot.lastJobTruck ?? bot.fallbackTruck) === id && bot.companionRoute) {
      bot.path = []; bot.passing = null; bot.loiter = null; bot.repath = 0;
    }
    if (bot.lastJobTruck === id) { bot.lastJobTruck = null; bot.companion = null; bot.companionRoute = null; }
    if (bot.fallbackTruck === id) {
      bot.fallbackTruck = null;
      if (bot.lastJobTruck == null) { bot.companion = null; bot.companionRoute = null; }
    }
    for (const item of [bot.task, bot.fix, bot.job, bot.seq?.data, ...(bot.jobs || [])]) clear(item);
    for (const pen of bot.carry?.pen || []) clear(pen);
  }
}

export function reserveCompanionAttempt(g) {
  const next = nextAttempt.get(g) || 0;
  if (g.clock < next) return next;
  nextAttempt.set(g, g.clock + 0.25);
  return null;
}

function roomLinks(g) {
  const links = g.rooms.map(() => []);
  for (const [door, d] of g.doors.entries()) {
    const vertical = d.w < d.h, x = d.x + d.w / 2, y = d.y + d.h / 2;
    const a = roomAt(g, vertical ? { x: d.x - 0.01, y } : { x, y: d.y - 0.01 });
    const b = roomAt(g, vertical ? { x: d.x + d.w + 0.01, y } : { x, y: d.y + d.h + 0.01 });
    if (a < 0 || b < 0 || a === b) continue;
    links[a].push({ room: b, door }); links[b].push({ room: a, door });
  }
  return links;
}

function catchUp(g, observed) {
  if (g.clock < (nextCatchup.get(g) ?? 0)) return;
  nextCatchup.set(g, g.clock + 1);
  const links = roomLinks(g), routes = new Map();
  for (const truck of g.trucks) {
    if (truck.gone) continue;
    const seen = observed.get(truck.id);
    const current = roomAt(g, truck.fl);
    const room = current >= 0 ? current : seen?.room >= 0 ? seen.room
      : roomAt(g, toWorld(truck.fl, (FL.back + FL.front) / 2, 0));
    if (room < 0) continue;
    const parent = new Map([[room, null]]), queue = [room];
    for (let i = 0; i < queue.length; i++) for (const link of links[queue[i]]) {
      if (parent.has(link.room)) continue;
      parent.set(link.room, { room: queue[i], door: link.door }); queue.push(link.room);
    }
    routes.set(truck.id, { room, parent, previous: seen?.previous });
  }
  for (const bot of bots(g)) {
    if (bot.show !== 1 || bot.state !== 'loiter' || bot.seq || bot.routeLoiter) continue;
    const route = routes.get(bot.lastJobTruck ?? bot.fallbackTruck), room = roomAt(g, bot);
    if (!route || room < 0) continue;
    if (room === route.room) {
      if (bot.companionRoute) { bot.path = []; bot.passing = null; bot.loiter = null; bot.repath = 0; }
      if (bot.companion || bot.companionRoute) { bot.companion = null; bot.companionRoute = null; }
      continue;
    }
    if (bot.companion || bot.companionRoute || g.clock < (bot.companionNext || 0)) continue;
    let behind = route.previous;
    if (!behind) {
      let next = room;
      if (!route.parent.has(next)) continue;
      while (route.parent.get(next)?.room !== route.room) {
        next = route.parent.get(next)?.room;
        if (next == null) break;
      }
      if (next == null || next === room) continue;
      behind = { room: next, door: route.parent.get(next).door };
    }
    if (behind.room === room) continue;
    bot.companion = { ...behind, at: g.clock + 1 };
  }
}

// Door crossings are tracked independently for each truck; restoring a save starts a fresh observation.
export function stepCompanions(g) {
  if (!g.rooms?.length || !g.doors?.length) return;
  const live = g.trucks.filter((truck) => !truck.gone);
  for (const bot of bots(g)) {
    if (bot.show !== 1 || bot.lastJobTruck != null || bot.fallbackTruck != null || !live.length) continue;
    bot.fallbackTruck = live[Math.floor(Math.random() * live.length)].id;
  }
  let trucks = crossings.get(g);
  if (!trucks) crossings.set(g, trucks = new Map());
  for (const truck of g.trucks) {
    if (truck.gone) { trucks.delete(truck.id); continue; }
    const p = truck.fl, room = roomAt(g, p);
    let seen = trucks.get(truck.id);
    if (!seen) {
      const bodyRoom = roomAt(g, toWorld(p, (FL.back + FL.front) / 2, 0));
      trucks.set(truck.id, { room: room >= 0 ? room : bodyRoom, door: g.doors.findIndex((d) => inside(p, d)) });
      continue;
    }
    const door = g.doors.findIndex((d) => inside(p, d));
    if (door >= 0) seen.door = door;
    if (room < 0) continue;
    if (seen.room >= 0 && room !== seen.room && seen.door >= 0) {
      seen.previous = { room: seen.room, door: seen.door };
      for (const bot of bots(g)) {
        if (bot.show !== 1 || bot.seq || (bot.lastJobTruck ?? bot.fallbackTruck) !== truck.id) continue;
        if (bot.state === 'flee') {
          bot.fleeCompanion = { room: seen.room, door: seen.door };
          continue;
        }
        if (bot.state !== 'loiter') continue;
        clearPostFleeLoiter(bot);
        if (roomAt(g, bot) === room) {
          if (bot.companionRoute) { bot.path = []; bot.passing = null; bot.loiter = null; bot.repath = 0; }
          bot.companion = null; bot.companionRoute = null;
          continue;
        }
        if (bot.routeLoiter) continue;
        if (bot.companionRoute) { bot.path = []; bot.passing = null; bot.loiter = null; bot.repath = 0; }
        bot.companion = { room: seen.room, door: seen.door, at: Math.max(g.clock + 1, bot.companionNext || 0) };
        bot.companionRoute = null;
      }
    }
    if (room !== seen.room || door < 0) seen.door = -1;
    seen.room = room;
  }
  catchUp(g, trucks);
}
