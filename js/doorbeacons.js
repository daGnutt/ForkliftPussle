// Doorway beacon signals and the solved drive-home door salute.
//
// Amber is proximity-based, not path-based: a truck near a doorway is a
// movable obstacle, so the beacons on the FAR side flash amber to warn
// whoever is over there, whether the truck is moving or parked. Red is
// narrower: only the beacons on the truck's own side flash, and only when
// the truck is actually on its way through a one-way door against the
// flow (velocity toward the door, against the paired-door direction).
// Position and rhythm carry the distinction, not hue alone: amber is the
// far pair in a slow double-blink, red is the near pair in a fast strobe.
//
// Signals are derived from synced truck positions and the clock, so every
// multiplayer client agrees without new sync. The salute fireworks are
// simulation events (fireworkEvents, already synced), launched by the host.

import { doorwayFrame, pairedDoorDirections } from './doorways.js';
import { FL, toWorld } from './forklift.js';

export const DOOR_SIGNAL_RANGE = 4; // tiles from truck centre to the doorway span
const WRONG_WAY_MIN_SPEED = 0.5; // tiles/s toward the door before red warns
const SALUTE_GAP = 0.5; // minimum seconds between door salutes
const SALUTE_STAGGER = 0.12; // seconds between the two rockets of a salute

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
  for (const t of g.trucks || []) {
    if (t.gone || !t.fl) continue;
    const centre = truckCentre(t), vel = truckVelocity(t);
    doors.forEach((door, index) => {
      const frame = doorwayFrame(door);
      const along = frame.along(centre), across = frame.across(centre);
      // Distance to the doorway span segment, not just its centre, so a
      // truck beside a jamb of a wide door still counts as near.
      const clampedAcross = Math.max(-frame.span / 2, Math.min(frame.span / 2, across));
      if (Math.hypot(along, across - clampedAcross) > DOOR_SIGNAL_RANGE) return;
      const side = Math.sign(along);
      // Amber: far side warns of the obstacle. A truck centred in the
      // doorway is an obstacle to both sides, so both pairs flash.
      if (side === 0) { signals[index].amber.add(-1); signals[index].amber.add(1); }
      else signals[index].amber.add(-side);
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

// Flash phases from the game clock: amber slow double-blink (two short
// pulses per second), red fast strobe (4 flashes a second).
export function doorBeaconLit(kind, clock) {
  if (kind === 'red') return (clock * 4) % 1 < 0.5;
  if (kind === 'amber') {
    const phase = clock % 1;
    return phase < 0.12 || (phase >= 0.24 && phase < 0.36);
  }
  return true; // steady
}

function nextFireworkN(root) {
  const existing = Math.max(0, root.fireworkSeq || 0, root.tapeFireworks?.n || 0,
    ...(root.fireworkEvents || []).map((e) => e.n || 0));
  root.fireworkSeq = existing + 1;
  return root.fireworkSeq;
}

// Solved drive-home salute: crossing a doorway centre line while solved
// launches two rockets from the far-side beacon pair, staggered, once per
// door per solved episode. Unsolving resets the episode and cancels any
// queued salute. A wrong-way crossing gets no salute and does not consume
// the door's once. `moves` is [{ prev, pos }] truck centres for this tick.
export function stepDoorFireworks(root, moves, solved) {
  if (root.fireworkEvents?.length)
    root.fireworkEvents = root.fireworkEvents.filter((e) => root.clock - e.t < 2);
  const state = root.doorFireworks ||= { saluted: [], pending: [], lastAt: -Infinity };
  state.saluted ||= []; state.pending ||= []; state.lastAt ??= -Infinity;
  if (!solved) {
    state.saluted = [];
    state.pending = [];
    return;
  }
  if (!root.doors?.length) return;
  const directions = doorDirections(root);
  for (const { prev, pos } of moves || []) {
    root.doors.forEach((door, index) => {
      if (state.saluted.includes(index)) return;
      const frame = doorwayFrame(door);
      const alongPrev = frame.along(prev), alongNow = frame.along(pos);
      const crossing = alongPrev < 0 && alongNow >= 0 ? 1
        : alongPrev > 0 && alongNow <= 0 ? -1 : 0;
      if (!crossing) return;
      const t = Math.max(0, Math.min(1, -alongPrev / (alongNow - alongPrev || 1)));
      const across = frame.across(prev) * (1 - t) + frame.across(pos) * t;
      if (Math.abs(across) >= frame.span / 2) return;
      const direction = directions.get(index);
      if (direction && crossing !== direction) return; // wrong way: no salute
      state.saluted.push(index);
      const at = Math.max(root.clock, state.lastAt + SALUTE_GAP);
      state.lastAt = at;
      const color = state.saluted.length % 2;
      for (const [i, jamb] of [-1, 1].entries()) {
        const p = frame.at(crossing * (frame.depth / 2 - 0.07), jamb * (frame.span / 2 - 0.07));
        state.pending.push({ at: at + i * SALUTE_STAGGER, x: p.x, y: p.y, color });
      }
    });
  }
  state.pending = state.pending.filter((rocket) => {
    if (rocket.at > root.clock) return true;
    (root.fireworkEvents ||= []).push({
      n: nextFireworkN(root), x: rocket.x, y: rocket.y, t: root.clock,
      round: 0, color: rocket.color, door: true,
    });
    return false;
  });
}
