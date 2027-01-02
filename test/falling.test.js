import assert from 'node:assert/strict';
import { newGame, update, forkUp, forkDown, zoneDone } from '../js/game.js';
import { makeBody, stepBodies, bodyAsleep, bodyUp, bodySpin, impactDamage, quatAxisAngle } from '../js/falling.js';
import { Mesh } from '../js/gl/mesh.js';
import { addStack, addPallet } from '../js/gl/models.js';
import { serializeGame, deserializeGame } from '../js/savestate.js';
import { snapshot, applySnapshot, createInterpolator } from '../js/net/protocol.js';
import { FL } from '../js/forklift.js';
import { flatWorld, settleFalling, run } from './common.js';

const oneTine = (hard = true) => {
  const g = newGame(1, 0, hard);
  flatWorld(g);
  g.stacks = [{ x: 10, y: 5, layers: [0], rots: [0], a: 0, pen: [{ crash: 0, sq: 0 }] }];
  Object.assign(g.fl, { x: 9, y: 5.5, a: 0, speed: 0 });
  return g;
};

// Slow deliberate floor topple: rigid body, exact side pose, cheap damage.
{
  const g = oneTine(true);
  forkUp(g);
  assert.ok(g.stacks[0].body, 'topple spawns a rigid body');
  const t0 = g.clock;
  settleFalling(g);
  const s = g.stacks[0];
  assert.ok(!s.body && s.pose, 'body sleeps into an exact resting pose');
  assert.equal(s.pen[0].tip, 1, 'lands on its side');
  assert.ok(s.pen[0].crash > 0 && s.pen[0].crash <= 12,
    `slow topple is cheap, got ${s.pen[0].crash}`);
  assert.ok(g.clock - t0 < 4, 'comes to rest promptly');
  assert.ok(Math.abs(bodyUp({ q: s.pose.q }).z) < 0.55, 'pose is not snapped upright');
}

// Double topple with a single tap still works, both as rigid bodies.
{
  const g = newGame(1, 0, true);
  flatWorld(g);
  g.stacks = [
    { x: 10, y: 4.5, layers: [0], a: 0, pen: [{ crash: 0, sq: 0 }] },
    { x: 10, y: 5.5, layers: [1], a: 0, pen: [{ crash: 0, sq: 0 }] },
  ];
  Object.assign(g.fl, { x: 9, y: 5, a: 0, speed: 0 });
  forkUp(g);
  assert.ok(g.stacks.every((s) => s.body), 'one tap spawns both bodies');
  settleFalling(g);
  assert.ok(g.stacks[0].y < 4.5 && g.stacks[1].y > 5.5, 'both topple away from their tine');
}

// Impact damage scales with drop height; Easy is kinder for the same impact.
{
  const drop = (z) => {
    const b = makeBody({ x: 5, y: 5, z, hx: 0.5, hy: 0.5, hz: 0.3 });
    const ev = [];
    for (let i = 0; i < 900 && !bodyAsleep(b); i++) stepBodies([b], 1 / 120, () => [], (e) => ev.push(e));
    return ev.sort((a, c) => c.deltaV - a.deltaV)[0];
  };
  const low = drop(0.9), high = drop(3.0);
  assert.ok(high.deltaV > low.deltaV, 'higher drop hits harder');
  assert.ok(impactDamage({ ...high, corner: true }) > impactDamage({ ...low, corner: true }));
  assert.ok(impactDamage({ ...high, corner: true }, true) < impactDamage({ ...high, corner: true }),
    'Easy damage is kinder');
  assert.equal(impactDamage({ deltaV: 0.1 }), 0, 'gentle contact is free');
}

// Hard impact separates the pallet into its own body; gentle topple does not.
{
  const g = newGame(1, 0, true);
  flatWorld(g);
  g.stacks = [{ x: 10, y: 5, layers: [0, 1, 2], rots: [0, 0, 0], a: 0,
    pen: [{ crash: 0, sq: 0 }, { crash: 0, sq: 0 }, { crash: 0, sq: 0 }] }];
  g.carried = [3]; g.carriedRots = [0]; g.carriedPen = [{ crash: 0, sq: 0 }];
  g.carriedOffs = [{ x: 0.54, y: 0 }]; g.carriedRel = 0;
  g.fl.a = 0; g.fl.x = 10 - FL.carryX; g.fl.y = 5; g.H = 4; g.hy = 4; g.hf = 4;
  forkDown(g);
  assert.ok(g.stacks.some((s) => s.body), 'unsupported drop becomes a body');
  g.fl.x -= 4;
  settleFalling(g);
  const s = g.stacks.find((x) => x.layers[0] === 3);
  assert.ok(s.pen[0].crash >= 20, `height impact hurts, got ${s.pen[0].crash}`);
  assert.ok(s.pen[0].loose, 'hard impact separates the pallet');
  const gentle = oneTine(true);
  forkUp(gentle);
  settleFalling(gentle);
  assert.ok(!gentle.stacks[0].pen[0].loose, 'slow topple keeps its pallet');
}

// Chain reaction: a falling box knocks the neighbouring stack's top over.
{
  const g = newGame(1, 0, true);
  flatWorld(g);
  g.stacks = [
    { x: 10, y: 5, layers: [0], rots: [0], a: 0, pen: [{ crash: 0, sq: 0 }] },
    { x: 10, y: 3.4, layers: [1, 2], rots: [0, 0], a: 0, pen: [{ crash: 0, sq: 0 }, { crash: 0, sq: 0 }] },
  ];
  Object.assign(g.fl, { x: 9, y: 5.5, a: 0, speed: 0 });
  forkUp(g);
  settleFalling(g);
  assert.deepEqual(g.stacks.flatMap((s) => s.layers).sort(), [0, 1, 2], 'no cargo lost');
  assert.ok(g.stacks.some((s) => s.layers.length === 1 && s.layers[0] === 2),
    'struck stack loses its top box to the chain reaction');
}

// Bots bonk and flee from a falling box, but are never injured by it.
{
  const g = oneTine(true);
  if (g.bot) { g.bot.show = 1; g.bot.x = 10; g.bot.y = 4.15; g.bot.state = 'loiter'; }
  forkUp(g);
  run(g, {}, 1);
  assert.ok(g.bot.fallThreatUntil > 0 || g.bot.spookedUntil > g.clock, 'bot is spooked by the fall');
  settleFalling(g);
  assert.ok(g.bot && g.bot.show === 1, 'bot survives the falling box');
}

// Trucks collide with / shove falling bodies and take a bonk.
{
  const g = oneTine(true);
  forkUp(g);
  g.fl.x = 8; g.fl.y = 4.3; g.fl.a = 0;
  for (let i = 0; i < 240; i++) { g.fl.speed = 2.5; update(g, { up: true }, 1 / 120); }
  g.fl.speed = 0;
  settleFalling(g);
  assert.ok(g.stacks[0].x > 11, 'truck shoves the fallen box along');
  assert.ok((g.truck.bonks || 0) > 0, 'truck registers the bonk');
}

// A falling/airborne stack does not fill a drop point.
{
  const g = oneTine(true);
  g.zones = [{ x: 10, y: 5, w: 1.38, h: 1.38, color: 0, count: 1, a: 0 }];
  forkUp(g);
  assert.ok(g.stacks[0].body);
  assert.ok(!zoneDone(g, g.zones[0]), 'airborne box does not complete the zone');
  settleFalling(g);
  assert.ok(!zoneDone(g, g.zones[0]), 'side-landed box does not complete the zone');
}

// Mid-fall save/load and host snapshot/guest interpolation carry the body.
{
  const g = newGame(1, 0, true);
  const s = g.stacks[0];
  s.body = makeBody({ x: s.x, y: s.y, z: 1.4, hx: 0.5, hy: 0.5, hz: 0.3, vy: -0.4, wx: 1.2 });
  s.body.id = 'fall:test';
  s.fall = { t0: g.clock, from: 0, physics: true };
  g.palletBodies = [makeBody({ x: s.x + 1, y: s.y, z: 0.4, hx: 0.5, hy: 0.5, hz: 0.06, kind: 'pallet' })];
  const restored = deserializeGame(JSON.parse(JSON.stringify(serializeGame(g))));
  assert.ok(restored.stacks.find((x) => x.body), 'save keeps the falling body');
  assert.equal(restored.palletBodies.length, 1, 'save keeps the pallet body');
  settleFalling(restored);
  assert.ok(!restored.stacks.some((x) => x.body), 'restored fall comes to rest');

  const guest = newGame(1, 0, true);
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(g))));
  assert.ok(guest.stacks.find((x) => x.body), 'snapshot keeps the falling body');
  assert.equal(guest.palletBodies.length, 1, 'snapshot keeps the pallet body');

  const interp = createInterpolator(0.1);
  const s1 = JSON.parse(JSON.stringify(snapshot(g)));
  run(g, {}, 0.2);
  const s2 = JSON.parse(JSON.stringify(snapshot(g)));
  interp.push(s1, 0);
  interp.push(s2, 0.2);
  const gg = newGame(1, 0, true);
  interp.apply(gg, 0.2);
  const body = gg.stacks.find((x) => x.body)?.body;
  assert.ok(body && Number.isFinite(body.z) && body.q.every(Number.isFinite),
    'guest interpolation blends the falling body');
}


// Rendered pose is the body pose at every angle. Regression: cached box
// templates were stamped through Mesh.append, which ignored pose, so a
// tumbling/resting box drew flat and upright until the fixer beamed it.
{
  const extents = (deg) => {
    const m = new Mesh(), tm = new Mesh();
    addStack(m, tm, 10, 5, [0], [0], 0, [], 0, 0, [{ crash: 0, sq: 0 }], null,
      { q: quatAxisAngle({ x: 1, y: 0, z: 0 }, deg * Math.PI / 180), z: 0.27 });
    const ys = [], zs = [];
    for (let i = 0; i < m.n; i += 10) { ys.push(m.a[i + 1]); zs.push(m.a[i + 2]); }
    return { y: Math.max(...ys) - Math.min(...ys), z: Math.max(...zs) - Math.min(...zs) };
  };
  const upright = extents(0), side = extents(90), diagonal = extents(45);
  assert.ok(Math.abs(side.y - upright.y) > 0.25, 'side pose renders narrower than upright');
  assert.ok(diagonal.z > upright.z + 0.2, 'diagonal tumble renders taller than upright');
}

// A toppling stack visibly tumbles: orientation rotates through the side,
// upper layers separate with their own spin, and the fixer starts its beam
// from the exact resting quaternion before righting the box.
{
  const g = newGame(1, 0, true);
  flatWorld(g);
  g.stacks = [{ x: 10, y: 8, layers: [0, 1, 2], rots: [0, 0, 0], a: 0,
    pen: [{ crash: 0, sq: 0 }, { crash: 0, sq: 0 }, { crash: 0, sq: 0 }] }];
  Object.assign(g.fl, { x: 9, y: 8.5, a: 0, speed: 0 });
  forkUp(g);
  assert.ok(g.stacks.every((s) => s.body && bodySpin(s.body) > 2.5), 'every layer leaves spinning');
  assert.ok(bodySpin(g.stacks[2].body) > bodySpin(g.stacks[0].body), 'upper layers tumble harder');
  let sawSide = false, sawSeparation = false;
  for (let i = 0; i < 360 && g.stacks.some((s) => s.body); i++) {
    update(g, {}, 1 / 120);
    sawSide ||= g.stacks.some((s) => s.body && Math.abs(bodyUp(s.body).z) < 0.35);
    const ys = g.stacks.map((s) => s.body?.y ?? s.y);
    sawSeparation ||= Math.max(...ys) - Math.min(...ys) > 1.2;
  }
  assert.ok(sawSide, 'bodies rotate through a side orientation');
  assert.ok(sawSeparation, 'stack layers separate while tumbling');
  settleFalling(g);
  assert.ok(g.stacks.every((s) => s.pose?.q), 'every layer rests in an exact pose');

  const single = oneTine(true);
  single.stacks[0].y = 8;
  single.fl.y = 8.5;
  forkUp(single);
  settleFalling(single);
  const restQ = [...single.stacks[0].pose.q];
  assert.ok(Math.abs(bodyUp({ q: restQ }).z) < 0.75, 'resting box is visibly fallen');
  single.fl.x = 5; single.fl.y = 12;
  let firstCarryQ = null, righted = false;
  for (let i = 0; i < 120 * 90; i++) {
    update(single, {}, 1 / 120);
    if (single.fixBot?.carry?.pose && !firstCarryQ) firstCarryQ = [...single.fixBot.carry.pose.q];
    if (firstCarryQ && single.fixBot?.carry?.pose && bodyUp({ q: single.fixBot.carry.pose.q }).z > 0.95) righted = true;
    if (firstCarryQ && !single.fixBot?.carry) break;
  }
  assert.ok(firstCarryQ, 'fixer eventually beams the fallen box');
  const dot = Math.abs(firstCarryQ.reduce((sum, v, i) => sum + v * restQ[i], 0));
  assert.ok(dot > 0.999, 'beam pickup starts from the exact resting pose');
  assert.ok(righted, 'beam rights the exact pose to upright');
}

// Solid undersides in every pose. Regression: box bottoms were emitted only
// for tilt/raised level-0 cargo, so a palletless tumbling/resting box (and
// upper layers, wide boxes and barrels) was hollow viewed from underneath.
{
  const faceArea = (m, nz) => {
    let area = 0, largest = 0;
    for (let i = 0; i < m.n; i += 30) {
      if (![0, 1, 2].every((k) => Math.abs(m.a[i + k * 10 + 5] - nz) < 0.01)) continue;
      const a = [m.a[i], m.a[i + 1], m.a[i + 2]], b = [m.a[i + 10], m.a[i + 11], m.a[i + 12]],
        c = [m.a[i + 20], m.a[i + 21], m.a[i + 22]];
      const u = b.map((v, k) => v - a[k]), v = c.map((x, k) => x - a[k]);
      const tri = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
      area += tri; largest = Math.max(largest, tri);
    }
    return { area, largest };
  };
  const upsideDown = (layers, pens) => {
    const m = new Mesh(), tm = new Mesh();
    addStack(m, tm, 0, 0, layers.map(() => 0), layers, 0, [], 0, 0, pens, null,
      { q: quatAxisAngle({ x: 1, y: 0, z: 0 }, Math.PI), z: 0 });
    return faceArea(m, 1); // original undersides now face up
  };
  const loose = { crash: 0, sq: 0, loose: { x: 2, y: 0, a: 0, bare: true } };
  assert.ok(upsideDown([0], [loose]).largest > 0.49, 'palletless box has a full bottom face');
  assert.ok(upsideDown([0], [{ ...loose, wide: true }]).largest > 0.99, 'wide box has a full bottom face');
  const barrel = upsideDown([6, 6], [
    { crash: 0, sq: 0, barrelPart: 'base', barrelId: 'b', loose: loose.loose },
    { crash: 0, sq: 0, barrelPart: 'top', barrelId: 'b' },
  ]);
  assert.ok(barrel.area > 0.4, 'barrel has a solid base cap');
  const pallet = new Mesh();
  addPallet(pallet, 0, 0, 0, 0, {});
  assert.ok(faceArea(pallet, -1).area > 1.0, 'pallet runners and deck slats have undersides');
  const stack = new Mesh(), stm = new Mesh();
  addStack(stack, stm, 0, 0, [0, 0], [0, 1], 0, [], 0, 0,
    [{ crash: 0, sq: 0 }, { crash: 0, sq: 0 }]);
  assert.ok(faceArea(stack, -1).area > 2.2, 'upper-layer boxes and pallets have undersides too');
}

console.log('falling ok');
