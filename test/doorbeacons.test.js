import assert from 'node:assert/strict';
import { doorBeaconSignals, doorBeaconStrength, stepDoorFireworks } from '../js/doorbeacons.js';
import { pairedDoorDirections } from '../js/doorways.js';
import { FL } from '../js/forklift.js';
import { newGame } from '../js/game.js';
import { dynamicMeshes, staticMeshes } from '../js/gl/scene.js';
import { parseColor } from '../js/gl/mesh.js';
import { setDecalsEnabled } from '../js/decals.js';
import { setBeaconLightsEnabled } from '../js/beacon-lights.js';
import { setThemeMode } from '../js/theme.js';

const rooms = [{ x: 0, y: 0, w: 10, h: 12 }, { x: 11, y: 0, w: 10, h: 12 }];
const doors = [{ x: 10, y: 1.5, w: 1, h: 2 }, { x: 10, y: 8.5, w: 1, h: 2 }];
const dir = pairedDoorDirections(rooms, doors).get(0);
assert.ok(dir === 1 || dir === -1, 'paired doors carry a flow');

// Truck with its body centre at (cx, cy), driving east/west at `speed`.
const truckAt = (cx, cy, speed = 0) => ({
  gone: false,
  fl: { x: cx - (FL.back + FL.front) / 2, y: cy, a: speed < 0 ? Math.PI : 0, speed: Math.abs(speed) },
});
const gameWith = (trucks, ds = doors) => ({ rooms, doors: ds, trucks, clock: 0 });

// Amber is proximity: a parked truck near the door flashes the far pair.
{
  const side = -dir; // correct entry side
  const g = gameWith([truckAt(10.5 + side * 3, 2.5, 0)]);
  assert.deepEqual(doorBeaconSignals(g)[0], { amber: [-side], red: [] },
    'parked near a doorway: far side flashes amber');
  const far = gameWith([truckAt(10.5 + side * 6, 2.5, 0)]);
  assert.deepEqual(doorBeaconSignals(far)[0], { amber: [], red: [] }, 'beyond range: steady');
  const centred = gameWith([truckAt(10.5, 2.5, 0)]);
  assert.deepEqual(doorBeaconSignals(centred)[0].amber, [-1, 1],
    'centred in the doorway: obstacle to both sides');
  // Bots in the detection area trigger amber too; hidden ones do not.
  const botNear = { ...gameWith([]), bot: { x: 10.5 + side * 3, y: 2.5, show: 1 } };
  assert.deepEqual(doorBeaconSignals(botNear)[0], { amber: [-side], red: [] },
    'bot near a doorway: far side flashes amber');
  const botHidden = { ...gameWith([]), bot: { x: 10.5 + side * 3, y: 2.5, show: 0 } };
  assert.deepEqual(doorBeaconSignals(botHidden)[0], { amber: [], red: [] },
    'hidden bot: no amber');
  const botCentred = { ...gameWith([]), extraCleaners: [{ x: 10.5, y: 2.5, show: 1 }] };
  assert.deepEqual(doorBeaconSignals(botCentred)[0].amber, [-1, 1],
    'bot centred in the doorway: obstacle to both sides');
}

// Red is truck-side only, and only when on the way through against the flow.
{
  const wrongSide = dir;
  const heading = -dir * 2; // velocity along the door axis, against the flow
  const g = gameWith([truckAt(10.5 + wrongSide * 2.5, 2.5, heading)]);
  const sig = doorBeaconSignals(g)[0];
  assert.deepEqual(sig.red, [wrongSide], 'red on the truck side only');
  assert.deepEqual(sig.amber, [-wrongSide], 'far side still amber, red pair not amber');

  const slow = gameWith([truckAt(10.5 + wrongSide * 2.5, 2.5, -dir * 0.3)]);
  assert.deepEqual(doorBeaconSignals(slow)[0].red, [], 'creeping wrong-way: no red yet');
  const leaving = gameWith([truckAt(10.5 + wrongSide * 2.5, 2.5, dir * 2)]);
  assert.deepEqual(doorBeaconSignals(leaving)[0].red, [], 'driving away: no red');
  const correct = gameWith([truckAt(10.5 - wrongSide * 2.5, 2.5, dir * 2)]);
  assert.deepEqual(doorBeaconSignals(correct)[0].red, [], 'with the flow: no red');
  const offSpan = gameWith([truckAt(10.5 + wrongSide * 2.5, 5.5, heading)]);
  assert.deepEqual(doorBeaconSignals(offSpan)[0].red, [], 'not lined up with the span: no red');
  const unpaired = gameWith([truckAt(13, 2.5, -2)], [doors[0]]);
  assert.deepEqual(doorBeaconSignals(unpaired)[0].red, [], 'unpaired door never goes red');
}

// Strengths: idle sits at 25%, alerts blink 25/100; rhythms and the
// brightness step distinguish the signals without hue.
assert.equal(doorBeaconStrength('amber', 0.05), 1);
assert.equal(doorBeaconStrength('amber', 0.18), 0.25);
assert.equal(doorBeaconStrength('amber', 0.3), 1);
assert.equal(doorBeaconStrength('amber', 0.6), 0.25);
assert.equal(doorBeaconStrength('red', 0.05), 1);
assert.equal(doorBeaconStrength('red', 0.2), 0.25);
assert.equal(doorBeaconStrength('red', 0.3), 1);
assert.equal(doorBeaconStrength('steady', 0.6), 0.25);
assert.equal(doorBeaconStrength('steady', 0.05), 0.25, 'idle never reaches full');

// Solved salute, every crossing: pre-fired on the intersecting path so
// the bursts bracket the centre line — near pair first, far pair a
// stagger later, all four beacons. Every truck/bot crossing salutes,
// including repeats through the same door; a wrong-way truck gets none,
// a bot salutes either way; unsolving cancels queued rockets.
{
  const root = { rooms, doors, clock: 10, fireworkEvents: [] };
  const cross = (d, y = 2.5, id = 'truck:0', kind = 'truck') => [{
    id, kind, prev: { x: 10.5 - d * 0.4, y }, pos: { x: 10.5 + d * 0.4, y },
  }];
  // Approach at 2 tiles/s along the flow: 1.22 tiles out is exactly one
  // rise-plus-half-stagger (0.61 s) from the centre.
  const approach = (dist, speed = 2, y = 2.5, flow = dir, id = 'truck:0', kind = 'truck') => [{
    id, kind,
    prev: { x: 10.5 - flow * (dist + speed / 60), y },
    pos: { x: 10.5 - flow * dist, y },
    vel: { x: flow * speed, y: 0 },
  }];
  stepDoorFireworks(root, approach(2), true);
  assert.equal(root.fireworkEvents.length, 0, 'too far out: no pre-fire yet');
  stepDoorFireworks(root, approach(1.22), true);
  assert.equal(root.fireworkEvents.length, 2, 'near pair launches first');
  assert.ok(root.fireworkEvents.every((e) => Math.sign(e.x - 10.5) === -dir),
    'near pair is the truck-side pair');
  assert.notEqual(root.fireworkEvents[0].y, root.fireworkEvents[1].y, 'one per jamb');
  assert.equal(root.fireworkEvents.filter((e) => !e.quiet).length, 1, 'one sound per pair');
  root.clock += 0.13;
  stepDoorFireworks(root, [], true);
  assert.equal(root.fireworkEvents.length, 4, 'far pair follows a stagger later');
  assert.ok(root.fireworkEvents.slice(2).every((e) => Math.sign(e.x - 10.5) === dir),
    'far pair is the far-side pair');
  assert.ok(root.fireworkEvents[3].n > root.fireworkEvents[0].n, 'event numbers increase');
  // Burst timing: near bursts 0.06 s before the centre, far 0.06 s after.
  assert.ok(Math.abs((root.fireworkEvents[0].t + 0.55) - (10 + 1.22 / 2) + 0.06) < 1e-9, 'near burst just before centre');
  assert.ok(Math.abs((root.fireworkEvents[2].t + 0.55) - (10 + 1.22 / 2) - 0.07) < 0.02, 'far burst just after centre');
  // The crossing itself does not double-salute, and centre-line jitter
  // inside the refractory does not machine-gun.
  stepDoorFireworks(root, cross(dir), true);
  stepDoorFireworks(root, cross(-dir), true);
  root.clock += 1;
  stepDoorFireworks(root, [], true);
  assert.equal(root.fireworkEvents.length, 4, 'one salute per crossing');
  // But the next genuine crossing through the same door salutes again.
  stepDoorFireworks(root, approach(1.22), true);
  assert.equal(root.fireworkEvents.length, 6, 'repeat crossing: near pair again');
  root.clock += 0.13;
  stepDoorFireworks(root, [], true);
  assert.equal(root.fireworkEvents.length, 8, 'repeat crossing: far pair again');
  stepDoorFireworks(root, [], false); // unsolve clears latches/queue
  // Wrong-way truck approach: no pre-fire.
  const wrong = [{ id: 'truck:0', kind: 'truck',
    prev: { x: 10.5 + dir * 1.3, y: 2.5 }, pos: { x: 10.5 + dir * 1.22, y: 2.5 },
    vel: { x: -dir * 2, y: 0 } }];
  stepDoorFireworks(root, wrong, true);
  assert.equal(root.fireworkEvents.length, 8, 'wrong-way truck: no salute');
  // A bot salutes in either direction, wrong-way included.
  stepDoorFireworks(root, approach(1.22, 2, 2.5, -dir, 'bot:bot:1', 'bot'), true);
  assert.equal(root.fireworkEvents.length, 10, 'wrong-way bot: near pair salutes');
  root.clock += 0.13;
  stepDoorFireworks(root, [], true);
  assert.equal(root.fireworkEvents.length, 12, 'wrong-way bot: far pair salutes');
  // Path missing the span: no pre-fire.
  stepDoorFireworks(root, approach(1.22, 2, 5.5), true);
  assert.equal(root.fireworkEvents.length, 12, 'path misses the doorway: no salute');
  // A second door pre-fires on its own approach with no global gap
  // delaying its timing.
  stepDoorFireworks(root, approach(1.22, 2, 9.5, -dir), true); // paired door flows the other way
  assert.equal(root.fireworkEvents.length, 14, 'second door near pair at once');
  root.clock += 0.13;
  stepDoorFireworks(root, [], true);
  assert.equal(root.fireworkEvents.length, 16, 'second door far pair');
  // Disarmed (tape gate shut / broken tape): crossings are suppressed,
  // not queued, and pending rockets cancel on disarm.
  const gated = { rooms, doors, clock: 0, fireworkEvents: [] };
  stepDoorFireworks(gated, cross(dir), false);
  gated.clock += 1;
  stepDoorFireworks(gated, [], true);
  assert.equal(gated.fireworkEvents.length, 0, 'crossing while disarmed: no retroactive salute');
  stepDoorFireworks(gated, approach(1.22), true);
  assert.equal(gated.fireworkEvents.length, 2, 'armed approach pre-fires near pair');
  stepDoorFireworks(gated, [], false); // tape breaks before the far pair
  gated.clock += 1;
  stepDoorFireworks(gated, [], true);
  assert.equal(gated.fireworkEvents.length, 2, 'disarm cancels the pending far pair');
  const unsolved = { rooms, doors, clock: 0, fireworkEvents: [] };
  stepDoorFireworks(unsolved, approach(1.22), false);
  assert.equal(unsolved.fireworkEvents.length, 0, 'not solved: no salute');
  // Fallback: crossing without prediction still salutes, all four, and
  // crossing back after the refractory salutes again.
  const fallback = { rooms, doors: [doors[0]], clock: 0, fireworkEvents: [] }; // unpaired: both ways salute
  stepDoorFireworks(fallback, cross(dir), true);
  assert.equal(fallback.fireworkEvents.length, 2, 'fallback near pair at crossing');
  fallback.clock += 0.13;
  stepDoorFireworks(fallback, [], true);
  assert.equal(fallback.fireworkEvents.length, 4, 'fallback far pair');
  stepDoorFireworks(fallback, cross(-dir), true);
  assert.equal(fallback.fireworkEvents.length, 4, 'immediate recross: refractory');
  fallback.clock += 0.7;
  stepDoorFireworks(fallback, cross(-dir), true);
  assert.equal(fallback.fireworkEvents.length, 6, 'crossing back later salutes again');
  // Two movers through the same door at once each get a salute.
  const pair = { rooms, doors, clock: 0, fireworkEvents: [] };
  stepDoorFireworks(pair, [
    ...approach(1.22, 2, 2.5, dir, 'truck:0', 'truck'),
    ...approach(1.22, 2, 2.5, dir, 'bot:inspector:1', 'bot'),
  ], true);
  assert.equal(pair.fireworkEvents.length, 4, 'simultaneous movers: both near pairs');
  pair.clock += 0.13;
  stepDoorFireworks(pair, [], true);
  assert.equal(pair.fireworkEvents.length, 8, 'simultaneous movers: both far pairs');
  // A pre-fired approach that aborts clears its latch, so a fresh
  // approach pre-fires again instead of waiting for the fallback.
  const abort = { rooms, doors, clock: 0, fireworkEvents: [] };
  stepDoorFireworks(abort, approach(1.22), true);
  assert.equal(abort.fireworkEvents.length, 2, 'abort case: first pre-fire');
  stepDoorFireworks(abort, [{ id: 'truck:0', kind: 'truck',
    prev: { x: 10.5 - dir * 5, y: 2.5 }, pos: { x: 10.5 - dir * 6, y: 2.5 },
    vel: { x: -dir * 2, y: 0 } }], true);
  abort.clock += 0.13;
  stepDoorFireworks(abort, [], true);
  assert.equal(abort.fireworkEvents.length, 4, 'abort case: far pair still launches');
  stepDoorFireworks(abort, approach(1.22), true);
  assert.equal(abort.fireworkEvents.length, 6, 'fresh approach after abort pre-fires again');
  // Legacy once-per-door state migrates: a door in the old saluted list
  // salutes again under the every-crossing rule.
  const legacy = { rooms, doors, clock: 0, fireworkEvents: [],
    doorFireworks: { saluted: [0], pending: [] } };
  stepDoorFireworks(legacy, approach(1.22), true);
  assert.equal(legacy.fireworkEvents.length, 2, 'legacy saluted door salutes again');
  assert.equal(legacy.doorFireworks.saluted, undefined, 'legacy saluted list dropped');
}

// Rendered beacons: red pair on the truck side, amber far side, decals off hides them.
{
  const g = newGame(1, 0);
  Object.assign(g, { rooms, doors, clock: 0.05 });
  const t = truckAt(10.5 + dir * 2.5, 2.5, -dir * 2);
  Object.assign(g.trucks[0].fl, t.fl);
  const countColor = (mesh, color) => {
    const rgb = parseColor(color);
    let n = 0;
    for (let i = 0; i < mesh.n; i += 10)
      if (rgb.slice(0, 3).every((v, j) => Math.abs(mesh.a[i + 6 + j] - v) < 1e-6)) n++;
    return n;
  };
  setDecalsEnabled(true);
  const mesh = dynamicMeshes(g, 'ov', [10.5, 2.5]).opaque;
  assert.ok(countColor(mesh, '#ff3030') > 0, 'red beacons rendered at 100%');
  assert.ok(countColor(mesh, '#ffa000') > 0, 'amber beacons rendered at 100%');
  // Idle pairs sit at the 25% floor, never steady full brightness.
  assert.ok(countColor(mesh, '#402800') > 0, 'idle beacons at 25% amber');
  g.clock = 0.2; // red 25% phase, amber between pulses
  const dim = dynamicMeshes(g, 'ov', [10.5, 2.5]).opaque;
  assert.equal(countColor(dim, '#ff3030'), 0, 'red drops to 25%, not off');
  assert.ok(countColor(dim, '#400c0c') > 0, 'red 25% floor rendered');
  assert.equal(countColor(dim, '#ffa000'), 0, 'amber drops to 25% between pulses');
  g.clock = 0.05;
  // The cabin header lamp sits at the same 25% floor, never full amber.
  const header = staticMeshes(g, 'pov').opaque;
  assert.ok(countColor(header, '#402800') > 0, 'header lamp at 25%');
  assert.equal(countColor(header, '#ffa000'), 0, 'header lamp never full amber');
  // The red strobe casts one merged point light on the truck side, in
  // sync with the lit phase, in light and dark themes alike.
  const redLights = (game) => dynamicMeshes(game, 'ov', [10.5, 2.5]).lights
    .filter((l) => l.col[0] > 1 && l.col[1] < 0.1 && l.r === 4.2);
  setBeaconLightsEnabled(true);
  for (const theme of ['light', 'dark']) {
    setThemeMode(theme);
    const lights = redLights(g);
    assert.equal(lights.length, 1, `${theme}: one merged red door light`);
    assert.equal(Math.sign(lights[0].x - 10.5), dir, `${theme}: light on the truck side`);
    assert.ok(dynamicMeshes(g, 'ov', [10.5, 2.5]).lights.length <= 24, `${theme}: within light budget`);
  }
  setThemeMode('light');
  g.clock = 0.2; // red strobe off phase
  assert.equal(redLights(g).length, 0, 'light pulses with the strobe');
  g.clock = 0.05;
  setBeaconLightsEnabled(false);
  assert.equal(redLights(g).length, 0, 'beacon-lights preference governs the door light');
  setBeaconLightsEnabled(true);
  setDecalsEnabled(false);
  const bare = dynamicMeshes(g, 'ov', [10.5, 2.5]).opaque;
  assert.equal(countColor(bare, '#ff3030'), 0, 'decals off hides door beacons');
  assert.equal(redLights(g).length, 0, 'decals off hides the door light');
  setDecalsEnabled(true);
}

console.log('doorbeacons tests passed');
