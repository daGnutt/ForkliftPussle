import { bots } from './common.js';

const crossings = new WeakMap();
const nextAttempt = new WeakMap();
const inside = (p, r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;

export const roomAt = (g, p) => (g.rooms || []).findIndex((room) => inside(p, room));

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
    if (!seen) { trucks.set(truck.id, { room, door: -1 }); continue; }
    const door = g.doors.findIndex((d) => inside(p, d));
    if (door >= 0) seen.door = door;
    if (room < 0) continue;
    if (seen.room >= 0 && room !== seen.room && seen.door >= 0) {
      for (const bot of bots(g)) {
        if (bot.show !== 1 || bot.state !== 'loiter' || bot.seq || bot.routeLoiter
          || (bot.lastJobTruck ?? bot.fallbackTruck) !== truck.id) continue;
        bot.companion = { room: seen.room, door: seen.door, at: Math.max(g.clock + 1, bot.companionNext || 0) };
        bot.companionRoute = null;
      }
    }
    if (room !== seen.room || door < 0) seen.door = -1;
    seen.room = room;
  }
}
