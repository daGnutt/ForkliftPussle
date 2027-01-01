// Doorway beacon signals and the solved door salute.
//
// Amber is proximity-based, not path-based: a truck or bot near a doorway
// is a movable obstacle, so the beacons on the FAR side flash amber to
// warn whoever is over there, whether it is moving or parked. Red is
// narrower: only the beacons on the truck's own side flash, and only when
// the truck is actually on its way through a one-way door against the
// flow (velocity toward the door, against the paired-door direction).
// Position and rhythm carry the distinction, not hue alone: amber is the
// far pair in a slow double-blink, red is the near pair in a fast strobe.
//
// Signals are derived from synced truck/bot positions and the clock, so
// every multiplayer client agrees without new sync. The salute fireworks
// are simulation events (fireworkEvents, already synced), launched by the
// host.

import { doorwayFrame, pairedDoorDirections } from './doorways.js';
import { FL, toWorld } from './forklift.js';
import { bots } from './bot/common.js';

export const DOOR_SIGNAL_RANGE = 4; // tiles from truck centre to the doorway span
const WRONG_WAY_MIN_SPEED = 0.5; // tiles/s toward the door before red warns
export const DOOR_FIREWORK_RISE = 0.55; // rocket flight time to starburst (particles.js)
const SALUTE_PAIR_STAGGER = 0.12; // near pair bursts this long before the far pair

const directionCache = new WeakMap();
export function doorDirections(g) {
  if (!g.doors?.length || !g.rooms?.length) return new Map();
  let hit = directionCache.get(g.doors);
  if (!hit || hit.rooms !== g.rooms)
    directionCache.set(g.doors, (hit = { rooms: g.rooms, map: pairedDoorDirections(g.rooms, g.doors) }));
  return hit.map;
}

export function truckCentre(t) {
  return toWorld(t.fl, (FL.back + FL.front) / 2, 0);
}

function truckVelocity(t) {
  const f = t.fl;
  return {
    x: Math.cos(f.a) * (f.speed || 0) + (f.sx || 0),
    y: Math.sin(f.a) * (f.speed || 0) + (f.sy || 0),
  };
}

// Per-door signal sides: { amber: [-1|1...], red: [-1|1...] }, where a side
// is the sign of the doorway frame's along axis. Red wins over amber on
// the same pair.
export function doorBeaconSignals(g) {
  const doors = g.doors || [];
  const signals = doors.map(() => ({ amber: new Set(), red: new Set() }));
  if (!doors.length) return signals;
  const directions = doorDirections(g);
  // Amber for any movable obstacle in the detection area: trucks and
  // fully-out bots alike. Returns the frame coordinates when in range.
  const amberFor = (pos, index, frame) => {
    const along = frame.along(pos), across = frame.across(pos);
    // Distance to the doorway span segment, not just its centre, so an
    // obstacle beside a jamb of a wide door still counts as near.
    const clampedAcross = Math.max(-frame.span / 2, Math.min(frame.span / 2, across));
    if (Math.hypot(along, across - clampedAcross) > DOOR_SIGNAL_RANGE) return null;
    const side = Math.sign(along);
    // Far side warns of the obstacle. Centred in the doorway is an
    // obstacle to both sides, so both pairs flash.
    if (side === 0) { signals[index].amber.add(-1); signals[index].amber.add(1); }
    else signals[index].amber.add(-side);
    return { along, across, side };
  };
  for (const bot of bots(g)) {
    if (bot.show !== 1 || bot.floorTile || bot.routeFailed) continue;
    doors.forEach((door, index) => amberFor(bot, index, doorwayFrame(door)));
  }
  for (const t of g.trucks || []) {
    if (t.gone || !t.fl) continue;
    const centre = truckCentre(t), vel = truckVelocity(t);
    doors.forEach((door, index) => {
      const frame = doorwayFrame(door);
      const near = amberFor(centre, index, frame);
      if (!near) return;
      const { along, across, side } = near;
      // Red: truck-side pair only, when heading through against the flow.
      // The entry side is the side opposite the flow's destination; while
      // the truck is in the doorway that pair stays red behind it.
      const direction = directions.get(index);
      if (!direction) return;
      const velAlong = frame.direction(vel);
      // Flow direction `direction` means crossing with along-sign ==
      // direction, i.e. entering from the -direction side. Going wrong
      // means entering from the +direction side moving at -direction.
      const wrongEntrySide = direction;
      const inDoorway = Math.abs(along) <= frame.depth / 2 + 0.6;
      const onWrongSide = side === wrongEntrySide || inDoorway;
      if (onWrongSide && Math.abs(across) <= frame.span / 2 + 0.4
        && velAlong * direction < -WRONG_WAY_MIN_SPEED)
        signals[index].red.add(wrongEntrySide);
    });
  }
  return signals.map(({ amber, red }) => ({
    amber: [...amber].filter((s) => !red.has(s)).sort(),
    red: [...red].sort(),
  }));
}

// Beacon strength from the game clock: idle beacons sit at 10% so
// doorways stay quiet scenery, and an alert blinks between 10% and 100%
// — amber slow double-blink (two short pulses per second), red fast
// strobe (4 flashes a second). The alert is then the only bright thing,
// never dimmer on average than an idle pair, and the brightness step
// itself carries the signal without hue.
export const DOOR_BEACON_IDLE = 0.1;
export function doorBeaconStrength(kind, clock) {
  if (kind === 'red') return (clock * 4) % 1 < 0.5 ? 1 : DOOR_BEACON_IDLE;
  if (kind === 'amber') {
    const phase = clock % 1;
    return phase < 0.12 || (phase >= 0.24 && phase < 0.36) ? 1 : DOOR_BEACON_IDLE;
  }
  return DOOR_BEACON_IDLE; // steady idle
}

function nextFireworkN(root) {
  const existing = Math.max(0, root.fireworkSeq || 0, root.tapeFireworks?.n || 0,
    ...(root.fireworkEvents || []).map((e) => e.n || 0));
  root.fireworkSeq = existing + 1;
  return root.fireworkSeq;
}

// Solved door salute, every crossing: each forklift or bot that drives
// through a doorway while solved gets a salute, every time, pre-fired on
// the intersecting path — when its velocity ray crosses the doorway span
// and the predicted time to the centre line falls to the rocket rise
// time, all four beacons shoot, the near (mover-side) pair first and the
// far pair a stagger later, so the starbursts bracket the moment the
// mover is between the beacons. If prediction never fires (teleport, a
// mover already in the doorway when solved, a turn-around too quick to
// predict), the crossing itself is the fallback trigger.
//
// A per-mover, per-door latch keeps one crossing to one salute without
// capping repeats: pre-firing latches that approach until it crosses
// (then a short refractory, so centre-line jitter in the doorway cannot
// machine-gun salutes) or the approach clearly aborts. A later genuine
// crossing — back through the same door, another truck, any bot —
// salutes again; there is no per-door or global cooldown. Bots salute in
// either direction (their routing already prefers the flow); a truck
// crossing against a one-way flow gets no salute, as before. Unsolving
// cancels queued rockets and clears the latches. `moves` is
// [{ id, kind: 'truck'|'bot', prev, pos, vel }] centres and centre
// velocities for this tick; ids must be stable per mover (truck id, bot
// key+serial) so the latch follows the right approach.
const SALUTE_REFRACTORY = 0.6; // s after a crossing before the same mover/door can salute again
export function stepDoorFireworks(root, moves, solved) {
  if (root.fireworkEvents?.length)
    root.fireworkEvents = root.fireworkEvents.filter((e) => root.clock - e.t < 2);
  const state = root.doorFireworks ||= { pending: [], approaches: {}, count: 0 };
  state.pending ||= [];
  state.approaches ||= {};
  // Migrate the old once-per-door state: its saluted list only fed the
  // colour alternation, which `count` now carries.
  if (state.count == null) state.count = state.saluted?.length || 0;
  delete state.saluted;
  if (!solved) {
    state.pending = [];
    state.approaches = {};
    return;
  }
  if (!root.doors?.length) return;
  for (const [key, latch] of Object.entries(state.approaches))
    if (root.clock > latch.until) delete state.approaches[key];
  const directions = doorDirections(root);
  const salute = (frame, crossing, farDelay) => {
    const color = ++state.count % 2;
    // Near pair first, far pair second; one sound per pair.
    for (const [pair, side] of [[0, -crossing], [1, crossing]])
      for (const [i, jamb] of [-1, 1].entries()) {
        const p = frame.at(side * (frame.depth / 2 - 0.07), jamb * (frame.span / 2 - 0.07));
        state.pending.push({ at: root.clock + pair * farDelay, x: p.x, y: p.y,
          color, quiet: i > 0 });
      }
  };
  (moves || []).forEach(({ id, kind, prev, pos, vel }, moveIndex) => {
    const mover = id ?? `move:${moveIndex}`;
    root.doors.forEach((door, index) => {
      const frame = doorwayFrame(door);
      const direction = directions.get(index);
      const wrongWay = (crossing) => kind !== 'bot' && direction && crossing !== direction;
      const alongPrev = frame.along(prev), alongNow = frame.along(pos);
      const crossed = alongPrev < 0 && alongNow >= 0 ? 1
        : alongPrev > 0 && alongNow <= 0 ? -1 : 0;
      const acrossAtCrossing = () => {
        const t = Math.max(0, Math.min(1, -alongPrev / (alongNow - alongPrev || 1)));
        return frame.across(prev) * (1 - t) + frame.across(pos) * t;
      };
      const key = `${mover}:${index}`;
      const latch = state.approaches[key];
      if (latch) {
        if (crossed && latch.phase === 'prefired' && crossed === latch.crossing
          && Math.abs(acrossAtCrossing()) < frame.span / 2) {
          // The pre-fired approach arrived: consume it into the refractory.
          state.approaches[key] = { phase: 'crossed', crossing: crossed,
            until: root.clock + SALUTE_REFRACTORY };
          return;
        }
        if (latch.phase === 'crossed') return; // refractory: jitter, not a new crossing
        // Pre-fired but not crossing (yet): keep the latch while the mover
        // is still near the doorway on the entry side; clear it when the
        // approach has clearly aborted, so a fresh approach can pre-fire.
        const across = frame.across(pos);
        const clampedAcross = Math.max(-frame.span / 2, Math.min(frame.span / 2, across));
        const nearDoor = Math.hypot(alongNow, across - clampedAcross) <= DOOR_SIGNAL_RANGE;
        if (nearDoor && Math.sign(alongNow) !== latch.crossing) return;
        delete state.approaches[key];
        // Fall through: a return approach can pre-fire, a crossing that
        // prediction missed salutes by the fallback below.
      }
      // Pre-fire: velocity ray intersects the span, centre reached in
      // about one rocket rise. The near pair launches half a stagger
      // early and the far pair half a stagger late, so their bursts
      // straddle the centre line.
      if (vel && !crossed) {
        const across = frame.across(pos);
        const velAlong = frame.direction(vel);
        const velAcross = frame.vertical ? vel.y : -vel.x;
        if (velAlong && alongNow * velAlong < 0) {
          const crossing = Math.sign(velAlong);
          const timeToCentre = -alongNow / velAlong;
          const acrossAtCentre = across + velAcross * timeToCentre;
          if (timeToCentre <= DOOR_FIREWORK_RISE + SALUTE_PAIR_STAGGER / 2 + 1e-9
            && Math.abs(acrossAtCentre) < frame.span / 2
            && !wrongWay(crossing)) {
            const farDelay = Math.max(0,
              timeToCentre - (DOOR_FIREWORK_RISE - SALUTE_PAIR_STAGGER / 2));
            salute(frame, crossing, farDelay);
            state.approaches[key] = { phase: 'prefired', crossing,
              until: root.clock + timeToCentre + 10 }; // safety expiry; aborts clear sooner
            return;
          }
        }
      }
      // Fallback: the crossing itself, if prediction never fired.
      if (!crossed) return;
      if (Math.abs(acrossAtCrossing()) >= frame.span / 2) return;
      if (wrongWay(crossed)) return; // truck against the flow: no salute
      salute(frame, crossed, SALUTE_PAIR_STAGGER);
      state.approaches[key] = { phase: 'crossed', crossing: crossed,
        until: root.clock + SALUTE_REFRACTORY };
    });
  });
  state.pending = state.pending.filter((rocket) => {
    if (rocket.at > root.clock) return true;
    (root.fireworkEvents ||= []).push({
      n: nextFireworkN(root), x: rocket.x, y: rocket.y, t: root.clock,
      round: 0, color: rocket.color, door: true, quiet: rocket.quiet,
    });
    return false;
  });
}
