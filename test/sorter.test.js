import assert from 'node:assert/strict';
import { newGame, update, wonkyStack, forkUp, fallView } from '../js/game.js';
import { FL } from '../js/forklift.js';
import { makeSorterPads, sorterPadCount } from '../js/bot/sorter-pad.js';
import { planSorterFan, SORTER_FAN_RADIUS, SORTER_SLOT_RADIUS } from '../js/bot/sorter-plan.js';
import { stepSorterBot, onDropOffLoaded, abortSorterJob, sorterBotShape, addSorterBotMeshes, SORTER_TRANSPORT_REACH, repairBeaconState, repairBeaconGlow } from '../js/bot/sorterbot.js';
import { coneTargets, makeConeBot, stepConeCollisions } from '../js/bot/conebot.js';
import { buildGrid, cellOf, moveBot, blockedAhead } from '../js/bot/nav.js';
import { drawBotDebug } from '../js/debug.js';
import { rectPoly, sat, LEVEL_H, halfY } from '../js/geom.js';
import { Mesh } from '../js/gl/mesh.js';
import { addBotShape } from '../js/bot/mesh.js';
import { explodeBot } from '../js/bot/recovery.js';
import { serializeGame, deserializeGame } from '../js/savestate.js';
import { snapshot, applySnapshot } from '../js/net/protocol.js';
import { newEndless } from '../js/endless.js';
import { floorDecals } from '../js/decals.js';
import { angDiff, beaconState } from '../js/bot/common.js';
import { setStation } from '../js/repair.js';
import { setFlareRandom } from '../js/bot/state.js';

setFlareRandom(() => 0.99); // flee timing must not depend on the 5% flare roll (see test/common.js)

const source = { x: 10, y: 10, layers: [1, 2, 1, 3, 4], rots: [0, 0, 0, 0, 0], pen: [{}, {}, {}, {}, {}] };
const g = { w: 20, h: 20, walls: [], stacks: [source], zones: [], trucks: [] };
const plan = planSorterFan(g, source);
assert.ok(plan);
g.sorterBot = { x: 16, y: 10, show: 1 };
assert.ok(planSorterFan(g, source).center.x > source.x, 'the fan opens on the side nearest the bot, not always west');
delete g.sorterBot;
assert.ok(Math.abs(Math.hypot(plan.anchor.x - plan.center.x, plan.anchor.y - plan.center.y) - SORTER_FAN_RADIUS) < 1e-9);
assert.equal(plan.slots.length, 4);
assert.equal(plan.slots[0].color, 1);
assert.equal(plan.slots[0].count, 2);
assert.ok(plan.slots.every((p) => Math.hypot(p.x - source.x, p.y - source.y)
  >= Math.hypot(plan.slots[0].x - source.x, plan.slots[0].y - source.y) - 1e-9));
for (const [i, p] of [source, ...plan.slots].entries()) {
  for (const q of [source, ...plan.slots].slice(i + 1)) {
    assert.ok(Math.hypot(p.x - q.x, p.y - q.y) >= 2 * SORTER_SLOT_RADIUS);
  }
}

source.layers = [0, 1, 2, 3, 4];
assert.equal(planSorterFan(g, source)?.slots.length, 5, 'five colors reserve five slots plus the source');
const withDamageBuffer = planSorterFan(g, source, source, {
  layers: [0, 1, 2, 3], pen: source.pen.slice(0, 4), extraSlots: 1, damageColor: 4,
});
assert.equal(withDamageBuffer?.slots.length, 5, 'sound colors and a damage stack share the five available slots');
assert.equal(withDamageBuffer?.slots.filter((slot) => slot.damageBuffer).length, 1);
assert.equal(planSorterFan(g, source, source, { extraSlots: 1 }), null, 'the fan cannot reserve a sixth slot');
g.walls.push({ x: 0, y: 0, w: 20, h: 20 });
assert.equal(planSorterFan(g, source), null, 'blocked work areas are rejected');
g.walls.pop();
g.zones.push({ x: plan.slots[0].x, y: plan.slots[0].y });
const aroundZone = planSorterFan(g, source);
assert.ok(!aroundZone || aroundZone.slots.every((p) =>
  Math.hypot(p.x - g.zones[0].x, p.y - g.zones[0].y) >= SORTER_SLOT_RADIUS + 0.8),
'reserved slots must avoid drop zones');
g.zones.pop();
source.layers = [1, 1];
assert.equal(planSorterFan(g, source), null, 'already-sorted stacks are ignored');
source.layers = [0, 1, 2, 3, 4, 5];
assert.equal(planSorterFan(g, source), null, 'oversized stacks are rejected');

for (const n of [1, 4, 5, 12, 16, 22]) {
  const game = newGame(n, 0, true), pads = makeSorterPads(game);
  assert.equal(pads.length, sorterPadCount(game));
  assert.deepEqual(pads, makeSorterPads(game), 'pad layout is deterministic');
  for (const [i, p] of pads.entries()) for (const q of pads.slice(i + 1)) {
    assert.ok(Math.hypot(p.x - q.x, p.y - q.y) >= 5);
  }
  for (const p of pads) {
    const stack = boxAt(p.x, p.y, [4, 3, 2, 1, 0]);
    const empty = { ...game, stacks: [stack], trucks: [], bot: null, inspector: null,
      coneBot: null, tapeBot: null, fixBot: null, sorterBot: null };
    assert.ok(planSorterFan(empty, stack), 'each pad fits a five-color fan after movable obstructions are cleared');
  }
}
for (const n of [1, 4, 12, 22]) {
  const easy = newGame(n, 0, false), easyPads = makeSorterPads(easy);
  assert.equal(easyPads.length, 1, 'easy mode has an alignment sorting spot');
  assert.deepEqual(easyPads, makeSorterPads(easy), 'easy pad layout is deterministic');
  for (const d of floorDecals(easy)) {
    const xs = d.pts.map((p) => p[0]), ys = d.pts.map((p) => p[1]);
    const bx = Math.min(...xs), by = Math.min(...ys), bw = Math.max(...xs) - bx, bh = Math.max(...ys) - by;
    for (const pad of easyPads) assert.ok(
      bx >= pad.x + 1.2 || bx + bw <= pad.x - 1.2 || by >= pad.y + 1.2 || by + bh <= pad.y - 1.2,
      'other decals stay clear on and adjacent to easy sorting spots');
    const station = easy.repair;
    assert.ok(station, 'generated levels have a repair station');
    for (const r of [{ x: station.x - 0.65, y: station.y - 0.65, w: 1.3, h: 1.3 }, station.mast]) {
      assert.ok(bx >= r.x + r.w || bx + bw <= r.x || by >= r.y + r.h || by + bh <= r.y,
        'floor decals stay off the repair station pad and mast');
    }
  }
}

// Cached floor decals are recomputed when a restored station has a different position.
{
  const game = newGame(1), decals = floorDecals(game);
  const target = decals[0], xs = target.pts.map((p) => p[0]), ys = target.pts.map((p) => p[1]);
  const x = (Math.min(...xs) + Math.max(...xs)) / 2, y = (Math.min(...ys) + Math.max(...ys)) / 2;
  const dx = x - game.repair.x, dy = y - game.repair.y;
  setStation(game, { ...game.repair, x, y, mast: { ...game.repair.mast, x: game.repair.mast.x + dx, y: game.repair.mast.y + dy } });
  assert.ok(!floorDecals(game).some((d) => {
    const px = d.pts.map((p) => p[0]), py = d.pts.map((p) => p[1]);
    return Math.min(...px) < x + 0.65 && Math.max(...px) > x - 0.65
      && Math.min(...py) < y + 0.65 && Math.max(...py) > y - 0.65;
  }), 'repositioning the repair station refreshes its floor decal clearance');
}

for (const hard of [false, true]) {
  const game = newEndless(1, hard, 1);
  assert.ok(game.sorterBot && game.sorterPads.length > 0);
  assert.ok(game.sorterPads.every((p) => p.x > 8.3 && p.x < 34.3 && p.y < 19), 'endless pads are inside the warehouse');
  Object.assign(game.fl, { x: 9, y: 1, speed: 0 });
  game.stacks = [boxAt(20, 10, [1, 0])];
  for (let i = 0; i < 10; i++) { game.clock += 0.1; stepSorterBot(game, 0.1); }
  assert.equal(game.sorterBot.jobs.length, 0, 'endless never hunts arbitrary stacks');
  Object.assign(game.stacks[0], game.sorterPads[0]);
  for (let i = 0; i < 20 && !game.sorterBot.jobs.length; i++) { game.clock += 0.1; stepSorterBot(game, 0.1); }
  assert.equal(game.sorterBot.jobs[0]?.pad, game.sorterPads[0].id);
}

function boxAt(x, y, layers) { return wonkyStack({ x, y, layers }); }

function world(hard = false) {
  const game = newGame(1, 0, hard);
  Object.assign(game, { w: 32, h: 24, walls: [], zones: [], stacks: [], sorterPads: [], repair: null,
    bot: null, inspector: null, coneBot: null, tapeBot: null, fixBot: null });
  Object.assign(game.fl, { x: 1, y: 1, a: 0, speed: 0 });
  Object.assign(game.sorterBot, { x: 7, y: 12, a: 0, show: 1, mode: 'out', state: 'loiter' });
  return game;
}
function advance(game, until, limit = 1000) {
  for (let i = 0; i < limit; i++) {
    game.clock += 0.1;
    stepSorterBot(game, 0.1);
    if (until()) return true;
  }
  return false;
}
const box = (x, y, layers) => wonkyStack({ x, y, layers });
const total = (game) => game.stacks.reduce((n, s) => n + s.layers.length, 0)
  + (game.sorterBot.carry?.layers.length || 0);

// A damaged box in the middle stays visible while sound boxes are processed.
{
  const game = world(true), bot = game.sorterBot, pad = { id: 'pad:0', x: 12, y: 12 };
  const stack = box(12, 12, [0, 1, 0]), original = [...stack.layers];
  stack.pen[1].crash = 1;
  stack.pen.forEach((p) => { p.reportedWonky = true; });
  stack.pen[1].reportedDamage = true;
  const pens = [...stack.pen];
  stack.rots.fill(0); stack.offs = stack.layers.map(() => ({ x: 0, y: 0 }));
  game.sorterPads = [pad]; game.stacks = [stack];
  assert.ok(advance(game, () => bot.jobs[0]?.separateDamage));
  const job = bot.jobs[0];
  assert.deepEqual(stack.layers, original, 'planning does not remove sound boxes from the source');
  assert.ok(advance(game, () => job.slots.some((slot) => slot.damageBuffer)));
  const slot = job.slots.find((item) => item.damageBuffer);
  assert.ok(advance(game, () => !!slot.token));
  assert.ok(pens.every((p) => !p.reportedWonky), 'sorter splits clear wonkiness on both parts');
  assert.equal(pens[1].reportedDamage, true, 'sorting preserves reported damage');
  const staged = game.stacks.find((s) => s.sorterToken === slot.token);
  assert.ok(staged && staged.layers.length === 1);
  assert.ok(game.stacks.includes(stack), 'the remaining sound box stays on the source while damage is staged');
  assert.deepEqual(stack.layers, [0]);
  assert.equal(total(game), 3);
  assert.ok(advance(game, () => !bot.jobs.includes(job) && bot.event?.job === job.id, 5000));
  assert.equal(game.stacks.length, 2);
  const sound = game.stacks.find((s) => !s.pen.some((p) => p.crash > 0));
  assert.deepEqual(sound.layers, [0, 0]);
  assert.ok(Math.hypot(sound.x - pad.x, sound.y - pad.y) < 0.2);
  assert.equal(game.stacks.find((s) => s.pen.some((p) => p.crash > 0)), staged);
}

// After sound cargo is assembled, a mixed damaged pile is sorted if the fan has room.
{
  const game = world(true), bot = game.sorterBot, pad = { id: 'pad:0', x: 12, y: 12 };
  const stack = box(12, 12, [1, 0, 0, 1, 0]);
  stack.pen[1].crash = 1; stack.pen[3].crash = 1; stack.pen[4].crash = 1;
  stack.rots.fill(0); stack.offs = stack.layers.map(() => ({ x: 0, y: 0 }));
  game.sorterPads = [pad]; game.stacks = [stack];
  assert.ok(advance(game, () => bot.jobs[0]?.separateDamage));
  const first = bot.jobs[0];
  assert.ok(advance(game, () => bot.events.some((e) => e.type === 'sort-complete' && e.job === first.id), 5000));
  assert.ok(bot.jobs.length, 'the damaged stack receives the next job only after the sound stack');
  const damageJob = bot.jobs[0], damaged = game.stacks.find((s) => s.sorterToken === damageJob.source);
  assert.ok(damaged && damaged.pen.every((p) => p.crash > 0));
  assert.ok(advance(game, () => !bot.jobs.includes(damageJob), 5000));
  assert.equal(total(game), 5);
  assert.equal(game.stacks.length, 2, 'the second pass rebuilds one damaged stack rather than leaving fan piles');
  const damageResult = game.stacks.find((s) => s.pen.every((p) => p.crash > 0));
  assert.deepEqual(damageResult.layers, [0, 0, 1]);
  const sound = game.stacks.find((s) => !s.pen.some((p) => p.crash > 0));
  assert.deepEqual(sound.layers, [0, 1]);
  assert.ok(Math.hypot(sound.x - pad.x, sound.y - pad.y) < 0.2);
}

// Damaged open tops stay above all other damaged boxes throughout staging.
{
  const game = world(true), bot = game.sorterBot, pad = { id: 'pad:0', x: 12, y: 12 };
  const stack = box(12, 12, [1, 0, 2]);
  stack.pen[0].crash = 1; stack.pen[2].crash = 1; stack.pen[2].open = true;
  game.sorterPads = [pad]; game.stacks = [stack, box(27, 20, [3, 3, 3])];
  const check = (g) => {
    for (const s of [...g.stacks, ...(g.sorterBot.carry ? [g.sorterBot.carry] : [])]) {
      assert.ok(s.pen.every((p, i) => !p.open || i === s.layers.length - 1), 'no box covers an open top');
    }
  };
  assert.ok(advance(game, () => { check(game); return bot.jobs[0]?.phase === 'open-face'; }, 5000));
  const saved = deserializeGame(serializeGame(game)), guest = world(true);
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(game))));
  Object.assign(saved, { w: 32, h: 24, walls: [], zones: [], repair: null });
  for (const g of [game, saved, guest]) {
    assert.ok(advance(g, () => { check(g); return g.sorterBot.event?.type === 'sort-complete'; }, 5000),
      'staged cargo completes after restoration');
    assert.equal(total(g), 6);
    const damaged = g.stacks.find((s) => s.pen.some((p) => p.open));
    assert.deepEqual(damaged.layers, [1, 2]);
    assert.ok(damaged.pen.every((p) => p.crash > 0));
  }
}

// A pad job waits until its expanded fan has safe space, then completes.
{
  const game = world(true), bot = game.sorterBot, pad = { id: 'pad:0', x: 12, y: 12 };
  const stack = box(12, 12, [1, 0, 2]);
  stack.pen[0].crash = 1; stack.pen[2].crash = 1; stack.pen[2].open = true;
  game.sorterPads = [pad]; game.stacks = [stack];
  game.walls = [{ x: 0, y: 0, w: 32, h: 24 }];
  assert.ok(advance(game, () => pad.blocked));
  assert.equal(bot.jobs[0].phase, 'plan');
  assert.equal(total(game), 3);
  game.walls = [];
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete', 5000));
  assert.equal(game.stacks.find((s) => s.pen.some((p) => p.open)).pen.at(-1).open, true);
}

// A damaged open-topped group needs no merge when it contains all damaged boxes.
{
  const game = world(true), stack = box(12, 12, [1, 0, 2, 2]);
  stack.pen[2].crash = stack.pen[3].crash = 1; stack.pen[3].open = true;
  game.sorterPads = [{ id: 'pad:0', x: 12, y: 12 }]; game.stacks = [stack];
  assert.ok(advance(game, () => game.sorterBot.event?.type === 'sort-complete', 5000));
  assert.deepEqual(game.stacks.find((s) => s.pen.some((p) => p.open)).layers, [2, 2]);
  assert.equal(total(game), 4);
}

// A resumed legacy job must not append to an already open damaged buffer.
{
  const game = world(true), bot = game.sorterBot, stack = box(12, 12, [1, 0, 2]);
  stack.pen[0].crash = 1; stack.pen[2].crash = 1; stack.pen[2].open = true;
  game.sorterPads = [{ id: 'pad:0', x: 12, y: 12 }]; game.stacks = [stack];
  assert.ok(advance(game, () => bot.jobs[0]?.slots.some((s) => s.damageBuffer && s.buffer && s.token)));
  const job = bot.jobs[0], open = job.slots.pop(), damage = job.slots.find((s) => s.damageBuffer);
  const staged = game.stacks.find((s) => s.sorterToken === open.token);
  Object.assign(staged, { x: damage.x, y: damage.y, sorterToken: `${job.id}:damaged` });
  Object.assign(damage, { token: staged.sorterToken, height: staged.layers.length });
  job.plan.slots.pop();
  assert.ok(advance(game, () => bot.event?.type === 'obstructed', 5000));
  assert.equal(total(game), 3);
  assert.ok(game.stacks.every((s) => s.pen.every((p, i) => !p.open || i === s.layers.length - 1)));
}

// A scare during the damaged open-top transfer restores it to its separate slot.
{
  const game = world(true), bot = game.sorterBot, stack = box(12, 12, [1, 0, 2]);
  stack.pen[0].crash = 1; stack.pen[2].crash = 1; stack.pen[2].open = true;
  game.sorterPads = [{ id: 'pad:0', x: 12, y: 12 }]; game.stacks = [stack];
  assert.ok(advance(game, () => bot.jobs[0]?.carryKind === 'open' && !!bot.carry, 5000));
  Object.assign(game.fl, { x: bot.x - 3, y: bot.y, a: 0, speed: 2 });
  for (let i = 0; i < 30 && bot.state !== 'flee'; i++) update(game, { up: true }, 1 / 120);
  assert.equal(bot.state, 'flee');
  Object.assign(game.fl, { x: 1, y: 1, speed: 0 });
  assert.ok(advance(game, () => {
    for (const s of [...game.stacks, ...(bot.carry ? [bot.carry] : [])]) {
      assert.ok(s.pen.every((p, i) => !p.open || i === s.layers.length - 1));
    }
    return bot.event?.type === 'sort-complete';
  }, 5000));
  assert.deepEqual(game.stacks.find((s) => s.pen.some((p) => p.open)).layers, [1, 2]);
}

// Damage-buffer metadata and ordinary staged layers survive save validation.
{
  const game = newGame(27, 0, false), stack = game.stacks.find((s) => s.layers.length === 3);
  stack.layers = [0, 1, 0]; stack.pen[1].crash = 1;
  const job = onDropOffLoaded(game, game.sorterBot, null, stack);
  job.slots = [{ x: stack.x + 1, y: stack.y + 1, color: 1, count: 0, height: 0, token: null, damageBuffer: true }];
  const save = serializeGame(game), restored = deserializeGame(save);
  assert.equal(restored.sorterBot.jobs[0].separateDamage, true);
  assert.equal(restored.sorterBot.jobs[0].slots[0].damageBuffer, true);
  save.state.sorterBot.jobs[0].slots[0].damageBuffer = 'invalid';
  assert.throws(() => deserializeGame(save), /Corrupt state/);
}

// Pad feedback follows actual planning, not job creation or forklift-only obstructions.
for (const alignOnly of [false, true]) {
  const game = world(true), pad = { id: 'pad:0', x: 12, y: 12 };
  const stack = box(12, 12, alignOnly ? [0, 0] : [1, 0, 1]);
  if (alignOnly) stack.rots[1] = 0.3;
  game.sorterPads = [pad];
  game.stacks = [stack];
  Object.assign(game.fl, { x: 12, y: 12 });
  assert.ok(advance(game, () => game.sorterBot.jobs.length > 0));
  assert.equal(game.sorterBot.jobs[0].phase, 'plan');
  assert.equal(pad.blocked, false, 'a forklift-only obstruction stays neutral');
  assert.equal(pad.call, undefined, 'a waiting job has not called the sorter');
  game.walls.push({ x: 0, y: 0, w: 32, h: 24 });
  assert.ok(advance(game, () => pad.blocked));
  assert.equal(pad.call, undefined);
  const red = [];
  addSorterBotMeshes(new Mesh(), { disc: (...args) => red.push(args) }, { ...game, sorterBot: null }, () => {});
  assert.equal(red.length, 2);
  assert.ok(red[0][4][0] > red[0][4][1], 'blocked pad draws a red glow');
  const guest = world(true);
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(game))));
  assert.equal(guest.sorterPads[0].blocked, true, 'blocked feedback reaches party guests');
  game.walls = [];
  assert.ok(advance(game, () => !pad.blocked));
  assert.equal(pad.call, undefined, 'the forklift still prevents a call');
  Object.assign(game.fl, { x: 1, y: 1 });
  assert.ok(advance(game, () => !!pad.call));
  assert.equal(pad.call.id, game.sorterBot.jobs[0].id);
  const call = { ...pad.call }, green = [];
  addSorterBotMeshes(new Mesh(), { disc: (...args) => green.push(args) }, { ...game, sorterBot: null }, () => {});
  assert.ok(green[0][4][1] > green[0][4][0], 'accepted plan draws a green glow');
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(game))));
  assert.deepEqual(guest.sorterPads[0].call, call, 'call feedback reaches party guests');
  game.clock += 0.2; stepSorterBot(game, 0.1);
  assert.deepEqual(pad.call, call, 'an accepted job does not repeat the call');
  const faded = [];
  addSorterBotMeshes(new Mesh(), { disc: (...args) => faded.push(args) },
    { ...game, clock: call.time + 1.3, sorterBot: null }, () => {});
  assert.equal(faded.length, 0, 'green glow fades out');
}
{
  const game = world(true), pad = { id: 'pad:0', x: 12, y: 12 };
  game.sorterPads = [pad]; game.stacks = [box(12, 12, [0, 0])];
  game.stacks[0].rots = [0, 0];
  game.stacks[0].offs = [{ x: 0, y: 0 }, { x: 0, y: 0 }];
  game.walls.push({ x: 0, y: 0, w: 32, h: 24 });
  game.clock += 1; stepSorterBot(game, 0.1);
  assert.ok(!pad.blocked && !pad.call, 'a stack needing no work stays neutral');
  game.stacks = [box(12, 12, [1, 0, 1])];
  assert.ok(advance(game, () => pad.blocked));
  game.stacks = [];
  game.clock += 0.1; stepSorterBot(game, 0.1);
  assert.equal(pad.blocked, false, 'removing a blocked stack clears the warning');
}
{
  const game = newGame(1, 0, true), pad = game.sorterPads[0];
  pad.blocked = true;
  pad.call = { id: 'sorter:1', time: 12 };
  const restored = deserializeGame(serializeGame(game));
  assert.equal(restored.sorterPads[0].blocked, true);
  assert.deepEqual(restored.sorterPads[0].call, pad.call, 'pad feedback survives saves');
}

// Grouped, tidy cargo on a pad is already unscrambled, regardless of color priority.
for (const mode of ['easy', 'hard', 'endless']) {
  const game = world(mode !== 'easy'), pad = { id: 'pad:0', x: 12, y: 12 };
  if (mode === 'endless') game.endless = {};
  game.sorterPads = [pad];
  game.zones = [{ x: 28, y: 20, color: 0, count: 5 }, { x: 29, y: 20, color: 1, count: 2 }];
  const stack = box(12, 12, [1, 1, 0]);
  stack.pen[0].sourceTruck = 1;
  stack.pen[0].sourceAt = game.clock;
  stack.rots = [0, Math.PI, 0];
  stack.offs = stack.layers.map(() => ({ x: 0, y: 0 }));
  game.stacks = [stack];
  assert.ok(!advance(game, () => game.sorterBot.jobs.length > 0, 30));
  assert.ok(!pad.call && !pad.blocked, 'no call or glow for grouped, tidy cargo');
  stack.offs[1].x = 0.1;
  assert.ok(advance(game, () => !!pad.call));
  assert.equal(game.sorterBot.jobs[0].alignOnly, true, 'crooked grouped cargo is only straightened');
  assert.ok(advance(game, () => game.sorterBot.event?.type === 'sort-complete'));
  assert.equal(game.sorterBot.lastJobTruck, 1, 'sorting belongs to the player who placed the cargo');
  assert.deepEqual(stack.layers, [1, 1, 0], 'straightening preserves the grouped color order');
}
{
  const game = world(true), pad = { id: 'pad:0', x: 12, y: 12 };
  const stack = box(12, 12, [0, 0]);
  stack.rots = [0, 0.2];
  stack.offs = stack.layers.map(() => ({ x: 0, y: 0 }));
  game.sorterPads = [pad]; game.stacks = [stack];
  game.walls.push({ x: 0, y: 0, w: 32, h: 24 });
  assert.ok(advance(game, () => pad.blocked));
  stack.rots[1] = 0;
  game.walls = [];
  assert.ok(advance(game, () => game.sorterBot.jobs.length === 0));
  assert.ok(!pad.call && !pad.blocked, 'a stack straightened while waiting never calls the bot');
}

// Pick up the full top run of matching boxes, gripping its bottom and preserving each layer's data.
for (const count of [2, 3]) {
  const game = world(), bot = game.sorterBot;
  const stack = box(12, 12, [2, 0, ...Array(count).fill(1)]);
  stack.pen.forEach((p, i) => { p.testId = i; });
  const expected = Object.fromEntries(['layers', 'rots', 'offs', 'pen'].map((k) => [k, stack[k].slice(2)]));
  game.zones = [{ x: 28, y: 20, color: 0, count: 5 }, { x: 29, y: 20, color: 1, count: 4 },
    { x: 30, y: 20, color: 2, count: 1 }];
  game.stacks = [stack];
  assert.ok(advance(game, () => !!bot.carry));
  assert.deepEqual(stack.layers, [2, 0], 'the pickup stops at the next color');
  for (const k of ['layers', 'rots', 'offs', 'pen']) assert.deepEqual(bot.carry[k], expected[k]);
  assert.equal(bot.armZ, 2 * LEVEL_H, 'the arms grip below the whole matching group');
  assert.equal(bot.carryZ, 2 * LEVEL_H);
  assert.ok(advance(game, () => !bot.carry));
  const job = bot.jobs[0], slot = job.slots.find((s) => s.color === 1);
  assert.equal(slot.height, count, 'the whole run is staged in one delivery');
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete'));
  const sorted = game.stacks[0];
  assert.deepEqual(sorted.layers, [0, ...Array(count).fill(1), 2]);
  assert.deepEqual(sorted.pen.map((p) => p.testId).sort((a, b) => a - b),
    Array.from({ length: count + 2 }, (_, i) => i));
}

// Grouped source pickups leave the already-correct bottom group untouched.
{
  const game = world(), bot = game.sorterBot, stack = box(12, 12, [0, 0, 1, 1, 0]);
  const kept = stack.pen.slice(0, 2);
  game.stacks = [stack];
  assert.ok(advance(game, () => bot.carry?.layers.length === 2));
  assert.deepEqual(bot.carry.layers, [1, 1]);
  assert.deepEqual(stack.layers, [0, 0]);
  assert.equal(stack.pen[0], kept[0]); assert.equal(stack.pen[1], kept[1]);
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete'));
  assert.equal(game.stacks[0], stack);
  assert.deepEqual(stack.layers, [0, 0, 0, 1, 1]);
  assert.equal(stack.pen[0], kept[0]); assert.equal(stack.pen[1], kept[1]);
}

// A scared sorter restores the entire picked group to its source before resuming.
{
  const game = world(), bot = game.sorterBot, stack = box(12, 12, [2, 0, 1, 1]);
  const original = JSON.stringify([stack.layers, stack.pen]);
  const angleGap = angDiff(stack.rots[2], stack.rots[3]);
  game.stacks = [stack];
  assert.ok(advance(game, () => bot.carry?.layers.length === 2));
  Object.assign(game.fl, { x: bot.x - 3, y: bot.y, a: 0, speed: 2 });
  for (let i = 0; i < 30 && bot.state !== 'flee'; i++) update(game, { up: true }, 1 / 120);
  assert.equal(bot.state, 'flee');
  assert.ok(bot.carry);
  assert.equal(total(game), 4);
  Object.assign(game.fl, { x: 1, y: 1, speed: 0 });
  assert.ok(advance(game, () => !bot.carry));
  assert.equal(JSON.stringify([stack.layers, stack.pen]), original);
  assert.ok(Math.abs(angDiff(stack.rots[2], stack.rots[3]) - angleGap) < 1e-8);
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete'));
  assert.deepEqual(game.stacks[0].layers, [1, 1, 0, 2]);
}

// A fast fleeing turn should pull the held boxes smoothly rather than rotating them rigidly.
{
  const game = world(), bot = game.sorterBot;
  game.stacks = [box(12, 12, [1, 0, 0])];
  assert.ok(advance(game, () => bot.carry?.layers.length === 2));
  Object.assign(game.fl, { x: bot.x - 3, y: bot.y, a: 0, speed: 2 });
  const boxAngle = bot.carry.rots[0], relativeAngle = angDiff(bot.carry.rots[0], bot.carry.rots[1]);
  const ox = bot.carry.offs[1].x - bot.carry.offs[0].x, oy = bot.carry.offs[1].y - bot.carry.offs[0].y;
  const offsetDistance = Math.hypot(ox, oy), offsetAngle = angDiff(boxAngle, Math.atan2(oy, ox));
  const error = () => {
    const spring = bot.jobs[0].fleeSpring, c = Math.cos(bot.a), s = Math.sin(bot.a);
    return Math.hypot(bot.carry.x - bot.x - c * spring.x + s * spring.y,
      bot.carry.y - bot.y - s * spring.x - c * spring.y);
  };
  let fleeing = 0, turned = false, rotated = false;
  for (let i = 0; i < 120; i++) {
    const before = { x: bot.carry.x, y: bot.carry.y, a: bot.a };
    update(game, { up: true }, 1 / 120);
    assert.ok(bot.carry);
    if (bot.state !== 'flee') continue;
    fleeing++;
    turned ||= Math.abs(angDiff(before.a, bot.a)) > 0.05;
    rotated ||= Math.abs(angDiff(boxAngle, bot.carry.rots[0])) > 0.1;
    assert.ok(Math.abs(angDiff(bot.jobs[0].fleeSpring.a, angDiff(bot.a, bot.carry.rots[0]))) < 1e-8,
      'cargo keeps its grip rotation as the bot turns');
    assert.ok(Math.abs(angDiff(bot.carry.rots[0], bot.carry.rots[1]) - relativeAngle) < 1e-8,
      'the carried boxes retain their relative rotations');
    const dx = bot.carry.offs[1].x - bot.carry.offs[0].x, dy = bot.carry.offs[1].y - bot.carry.offs[0].y;
    assert.ok(Math.abs(Math.hypot(dx, dy) - offsetDistance) < 1e-8);
    assert.ok(Math.abs(angDiff(bot.carry.rots[0], Math.atan2(dy, dx)) - offsetAngle) < 1e-8,
      'layer offsets rotate with the cargo');
    assert.ok(Math.hypot(bot.carry.x - before.x, bot.carry.y - before.y) < 0.1,
      'cargo follows a rapid turn without a large per-frame jump');
    const shape = sorterBotShape(bot, game), tips = [shape.links[36][1], shape.links[86][1]];
    const c = Math.cos(bot.a), s = Math.sin(bot.a), angle = bot.carry.rots[0];
    const worldTips = tips.map(([x, y, z]) => [bot.x + c * x - s * y, bot.y + s * x + c * y, z]);
    const center = { x: bot.carry.x + bot.carry.offs[0].x, y: bot.carry.y + bot.carry.offs[0].y };
    for (const [j, tip] of worldTips.entries()) {
      const side = j ? 1 : -1, width = halfY(bot.carry.pen[0]);
      assert.ok(Math.hypot(tip[0] - (center.x - 0.07 * Math.cos(angle) - side * width * Math.sin(angle)),
        tip[1] - (center.y - 0.07 * Math.sin(angle) + side * width * Math.cos(angle))) < 1e-8,
      'both hands remain attached to the sprung box during turns');
      assert.ok(Math.abs(tip[2] - Math.max(0.14, bot.carryZ)) < 1e-8);
    }
    if (turned && rotated && error() > 0.1) break;
  }
  assert.ok(fleeing && turned && rotated, 'the box turns along with the fleeing bot');
  const initialError = error();
  assert.ok(initialError > 0.1, 'cargo lags behind a fast turn');
  Object.assign(game.fl, { x: 1, y: 1, speed: 0 });
  for (let i = 0; i < 60; i++) { game.clock += 1 / 120; stepSorterBot(game, 1 / 120); }
  assert.ok(error() < initialError * 0.1, 'cargo springs back to its grip position');
  assert.ok(Math.abs(angDiff(bot.jobs[0].fleeSpring.a, angDiff(bot.a, bot.carry.rots[0]))) < 1e-8);
}

// Driving into the work area must not put a carried red pair back before the bot flees.
{
  const game = world(), bot = game.sorterBot, stack = box(12, 12, [1, 0, 0]);
  game.stacks = [stack];
  assert.ok(advance(game, () => bot.carry?.layers.length === 2));
  assert.deepEqual(bot.carry.layers, [0, 0]);
  const held = bot.carry, sourceLayers = [...stack.layers];
  Object.assign(game.fl, { x: bot.x - 6, y: bot.y, a: 0, speed: 0 });
  for (let i = 0; i < 900 && bot.state !== 'flee'; i++) {
    update(game, { up: true }, 1 / 120);
    assert.equal(bot.carry, held, 'the bot retains the boxes throughout the approach');
    assert.deepEqual(stack.layers, sourceLayers, 'the boxes do not teleport to the source');
  }
  assert.equal(bot.state, 'flee');
  assert.deepEqual(bot.carry.layers, [0, 0]);
  for (let i = 0; i < 20; i++) {
    update(game, { up: true }, 1 / 120);
    assert.equal(bot.carry, held, 'the bot retains the boxes while fleeing');
  }
  Object.assign(game.fl, { x: 1, y: 1, speed: 0 });
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete'));
  assert.equal(total(game), 3);
}

// A stationary obstruction pauses an occupied sorter without releasing its cargo.
{
  const game = world(), bot = game.sorterBot, stack = box(12, 12, [1, 0, 0]);
  game.stacks = [stack];
  assert.ok(advance(game, () => bot.carry?.layers.length === 2));
  const held = bot.carry, job = bot.jobs[0], layers = [...stack.layers];
  Object.assign(game.fl, { x: bot.x - 4, y: bot.y, a: 0, speed: 0 });
  for (let i = 0; i < 20; i++) {
    game.clock += 0.1; stepSorterBot(game, 0.1);
    assert.equal(bot.carry, held);
    assert.deepEqual(stack.layers, layers);
    assert.equal(bot.active, job.id);
  }
  assert.equal(bot.debugTask, 'waiting for a clear sorting station');
  assert.notEqual(bot.state, 'flee');
  Object.assign(game.fl, { x: 1, y: 1 });
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete'));
}

// A fleeing load falls at the impact, including upper offset layers, not at its source.
for (const hard of [false, true]) for (const obstacle of ['wall', 'mast-hit', 'mast-below', 'box', 'upper-box', 'below']) {
  const game = world(hard), bot = game.sorterBot, source = box(12, 12, hard ? [1, 0, 0, 1, 1] : [1, 0, 0]);
  if (hard) game.sorterPads = [{ id: 'pad:0', x: 12, y: 12 }];
  game.stacks = [source];
  assert.ok(advance(game, () => bot.carry?.layers.length === 2));
  Object.assign(game.fl, { x: bot.x - 3, y: bot.y, a: 0, speed: 2 });
  for (let i = 0; i < 30 && bot.state !== 'flee'; i++) update(game, { up: true }, 1 / 120);
  assert.equal(bot.state, 'flee');
  const job = bot.jobs[0], cargo = bot.carry, start = { x: 19, y: 15 };
  Object.assign(bot, { x: start.x - 1, y: start.y, a: 0 });
  Object.assign(game.fl, { x: bot.x - 3, y: bot.y, a: 0, speed: 2 });
  Object.assign(cargo, { ...start, a: 0, rots: [0, 0], offs: [{ x: 0, y: 0 }, { x: 0, y: obstacle === 'upper-box' ? 2 : 0 }] });
  const offsets = cargo.offs.map((off) => ({ ...off }));
  cargo.pen.forEach((p, i) => { p.testId = `impact-${i}`; });
  bot.carryZ = obstacle === 'mast-hit' ? LEVEL_H : 2 * LEVEL_H;
  const startHeight = bot.carryZ / LEVEL_H;
  const c = Math.cos(bot.a), s = Math.sin(bot.a), dx = start.x - bot.x, dy = start.y - bot.y;
  Object.assign(job.fleeSpring, { x: c * dx + s * dy, y: -s * dx + c * dy, vx: 80, vy: 0, a: -bot.a });
  if (obstacle === 'wall' || obstacle.startsWith('mast')) {
    const w = { x: start.x + 0.7, y: start.y - 0.6, w: 0.2, h: 1.2 };
    if (obstacle.startsWith('mast')) w.mast = true;
    w.poly = rectPoly(w.x + w.w / 2, w.y + w.h / 2, w.w / 2, w.h / 2);
    game.walls.push(w);
  } else {
    game.stacks.push(box(start.x + 1.2, start.y + (obstacle === 'upper-box' ? 2 : 0),
      Array(obstacle === 'below' ? 2 : obstacle === 'upper-box' ? 4 : 3).fill(2)));
  }
  const count = total(game), sourceLayers = [...source.layers];
  game.clock += 0.1; stepSorterBot(game, 0.1);
  assert.equal(total(game), count);
  assert.deepEqual(source.layers, sourceLayers, 'no boxes return to the source');
  if (obstacle === 'below' || obstacle === 'mast-below') {
    assert.equal(bot.carry, cargo, 'an obstacle below the held boxes does not collide');
  } else {
    assert.equal(bot.carry, null, `${obstacle} drops the held cargo`);
    const fallen = game.stacks.filter((stack) => stack.pen.some((p) => p.testId?.startsWith('impact-')));
    assert.equal(fallen.reduce((n, stack) => n + stack.layers.length, 0), 2);
    for (const stack of fallen) {
      const view = fallView(game, stack), index = Number(stack.pen[0].testId.at(-1));
      assert.ok(Math.hypot(view.x - start.x, view.y - start.y - offsets[index].y) < 0.7,
        'the tumble starts at the collision rather than the source');
      assert.ok(Math.abs(view.fallZ - (startHeight + index)) < 1e-8);
    }
  }
}

// Pickup overlaps are not new impacts; invalidating a fleeing job drops at its current pose.
{
  const game = world(), bot = game.sorterBot, source = box(12, 12, [1, 0, 0]);
  game.stacks = [source];
  assert.ok(advance(game, () => bot.carry?.layers.length === 2));
  bot.carryZ = LEVEL_H - 0.05;
  Object.assign(game.fl, { x: bot.x - 3, y: bot.y, a: 0, speed: 2 });
  game.clock += 1 / 120; stepSorterBot(game, 1 / 120);
  assert.equal(bot.state, 'flee');
  assert.ok(bot.carry, 'existing contact with the source does not drop a freshly picked group');
  const cargo = bot.carry;
  Object.assign(cargo, { x: 18, y: 16 });
  cargo.pen.forEach((p) => { p.testId = 'invalidated'; });
  const count = total(game);
  source.x += 0.3;
  game.clock += 1 / 120; stepSorterBot(game, 1 / 120);
  assert.equal(bot.carry, null);
  assert.equal(total(game), count);
  const fallen = game.stacks.filter((stack) => stack.pen.some((p) => p.testId === 'invalidated'));
  assert.equal(fallen.reduce((n, stack) => n + stack.layers.length, 0), 2);
  for (const stack of fallen) {
    const view = fallView(game, stack);
    assert.ok(Math.hypot(view.x - 18, view.y - 16) < 0.5, 'invalidation falls from the current pose');
  }
}

// On the level-one layout, an approaching forklift cannot make the held red pair teleport.
{
  const game = newGame(1, 0, false), bot = game.sorterBot;
  const index = game.stacks.findIndex((s) => s.layers.length === 2 && s.layers.every((color) => color === 0));
  const red = game.stacks[index];
  game.stacks[index] = wonkyStack({ x: red.x, y: red.y, layers: [1, 0, 0] });
  assert.ok(advance(game, () => bot.carry?.layers.length === 2 && bot.carry.layers.every((color) => color === 0), 2000));
  const held = bot.carry;
  Object.assign(game.fl, { x: bot.x + 4.5, y: bot.y, a: Math.PI, speed: 0 });
  let blockedBeforeFlee = false;
  for (let i = 0; i < 900 && bot.state !== 'flee'; i++) {
    update(game, { up: true }, 1 / 120);
    blockedBeforeFlee ||= bot.debugTask === 'waiting for a clear sorting station';
    assert.equal(bot.carry, held, 'the red pair stays held on the real level layout');
  }
  assert.ok(blockedBeforeFlee, 'the forklift blocks the work area before frightening the bot');
  assert.equal(bot.state, 'flee');
  assert.deepEqual(bot.carry.layers, [0, 0]);
}

// Correct bottom layers remain on the same pallet, including when that color also occurs higher up.
{
  const game = world(), stack = box(12, 12, [0, 0, 1, 0, 2]);
  game.stacks = [stack];
  const bottom = stack.pen.slice(0, 2);
  assert.ok(advance(game, () => game.sorterBot.jobs[0]?.sourceGone));
  assert.ok(game.stacks.includes(stack), 'the original source remains in place');
  assert.deepEqual(stack.layers, [0, 0]);
  assert.equal(stack.pen[0], bottom[0]); assert.equal(stack.pen[1], bottom[1]);
  assert.ok(advance(game, () => game.sorterBot.event?.type === 'sort-complete'));
  assert.equal(game.stacks[0], stack);
  assert.deepEqual(stack.layers, [0, 0, 0, 1, 2]);
  assert.equal(stack.pen[0], bottom[0]); assert.equal(stack.pen[1], bottom[1]);
}
{
  const game = world(), stack = box(12, 12, [0, 1, 2, 1]);
  game.stacks = [stack];
  assert.ok(advance(game, () => game.sorterBot.jobs[0]?.sourceGone));
  assert.ok(!game.stacks.includes(stack), 'an incorrectly ordered bottom is moved');
  assert.ok(advance(game, () => game.sorterBot.event?.type === 'sort-complete'));
  assert.deepEqual(game.stacks[0].layers, [1, 1, 0, 2]);
}

// Rebuild on the bottom color's staging spot and return the completed stack to its origin.
for (const mode of ['easy', 'hard', 'endless']) {
  const game = world(mode === 'hard');
  if (mode === 'endless') game.endless = {};
  if (mode !== 'easy') game.sorterPads = [{ id: 'pad:0', x: 12, y: 12 }];
  game.stacks = [box(12, 12, [2, 0, 1, 0, 1])];
  const runGameUntil = (until) => {
    for (let i = 0; i < 12000; i++) {
      update(game, {}, 1 / 120);
      if (until()) return true;
    }
    return false;
  };
  assert.ok(runGameUntil(() => game.sorterBot.jobs[0]?.assembled));
  const bot = game.sorterBot, job = bot.jobs[0], slot = job.slots.find((s) => s.color === job.order[0]);
  const base = game.stacks.find((s) => s.sorterToken === job.assembled);
  const workingPosition = { x: bot.x, y: bot.y }, spot = { x: slot.x, y: slot.y };
  assert.ok(base && base.layers.length === 1);
  assert.deepEqual(job.assembledAt, spot, 'the staged bottom group becomes the rebuild base');
  assert.equal(game.stacks.find((s) => s.sorterToken === job.assembled), base);
  assert.ok(runGameUntil(() => job.phase === 'pickup-return'));
  assert.deepEqual({ x: bot.x, y: bot.y }, workingPosition, 'the bot pivots in place while rebuilding');
  assert.ok(runGameUntil(() => bot.event?.type === 'sort-complete'));
  assert.equal(game.stacks[0], base);
  assert.deepEqual({ x: base.x, y: base.y }, { x: 12, y: 12 });
  assert.deepEqual(base.layers, [0, 0, 1, 1, 2]);
  assert.ok(base.offs.every((o) => o.x === 0 && o.y === 0));
}

// The return handoff stays continuous from the floor through transport and final placement.
for (const hz of [60, 120]) {
  const game = newGame(27, 0, false), bot = game.sorterBot, dt = 1 / hz;
  assert.ok(advance(game, () => bot.jobs[0]?.phase === 'pickup-return'));
  const job = bot.jobs[0], target = game.stacks.find((s) => s.sorterToken === job.assembled);
  let finished = false;
  for (let i = 0; i < hz * 40; i++) {
    const before = { x: target.x, y: target.y, z: bot.carry === target ? bot.carryZ : 0 };
    update(game, {}, dt);
    const z = bot.carry === target ? bot.carryZ : 0;
    assert.ok(Math.hypot(target.x - before.x, target.y - before.y) <= dt * 12,
      'the stack never snaps from the working radius to the transport radius');
    assert.ok(Math.abs(z - before.z) <= dt,
      'pickup and placement lift or lower the stack smoothly');
    if (bot.event?.type === 'sort-complete' && bot.event.job === job.id) { finished = true; break; }
  }
  assert.ok(finished, 'the smooth return still completes');
  assert.deepEqual({ x: target.x, y: target.y }, job.origin);
  assert.deepEqual(target.layers, [3, 4, 4]);
}

// Mid-pickup saves, snapshots and scares preserve the return load and its animation.
{
  const game = newGame(27, 0, false), bot = game.sorterBot, before = total(game);
  assert.ok(advance(game, () => bot.jobs[0]?.phase === 'transport-pickup'
    && bot.jobs[0].carryKind === 'return' && bot.jobs[0].dropProgress >= 0.2));
  const job = bot.jobs[0], saved = deserializeGame(serializeGame(game));
  const interrupted = deserializeGame(serializeGame(game)), guest = newGame(27, 0, false);
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(game))));
  for (const resumed of [saved, guest]) {
    const b = resumed.sorterBot, j = b.jobs[0], p = { x: b.carry.x, y: b.carry.y, z: b.carryZ };
    assert.equal(j.phase, 'transport-pickup');
    assert.equal(j.dropProgress, job.dropProgress);
    resumed.clock += 1 / 120; stepSorterBot(resumed, 1 / 120);
    assert.ok(Math.hypot(b.carry.x - p.x, b.carry.y - p.y, b.carryZ - p.z) < 0.05,
      'resuming a pickup continues from its current pose');
    assert.ok(advance(resumed, () => b.event?.type === 'sort-complete' && b.event.job === job.id));
    assert.equal(total(resumed), before);
    assert.deepEqual(resumed.stacks.find((s) => s.x === job.origin.x && s.y === job.origin.y).layers, [3, 4, 4]);
  }
  const b = interrupted.sorterBot;
  Object.assign(interrupted.fl, { x: b.x - 3, y: b.y, a: 0, speed: 2 });
  for (let i = 0; i < 30 && b.state !== 'flee'; i++) update(interrupted, { up: true }, 1 / 120);
  assert.equal(b.state, 'flee');
  assert.ok(b.carry);
  assert.equal(total(interrupted), before);
  const savedFlee = deserializeGame(serializeGame(interrupted)), guestFlee = newGame(27, 0, false);
  applySnapshot(guestFlee, JSON.parse(JSON.stringify(snapshot(interrupted))));
  const legacyData = serializeGame(interrupted);
  delete legacyData.state.sorterBot.jobs[0].fleeSpring.a;
  delete legacyData.state.sorterBot.carry.rots;
  delete legacyData.state.sorterBot.carry.offs;
  const legacyFlee = deserializeGame(legacyData);
  legacyFlee.clock += 0.1; stepSorterBot(legacyFlee, 0.1);
  assert.ok(Number.isFinite(legacyFlee.sorterBot.jobs[0].fleeSpring.a));
  assert.equal(legacyFlee.sorterBot.carry.rots.length, legacyFlee.sorterBot.carry.layers.length);
  assert.equal(legacyFlee.sorterBot.carry.offs.length, legacyFlee.sorterBot.carry.layers.length);
  let continuedPose;
  for (const resumed of [savedFlee, guestFlee]) {
    const fleeing = resumed.sorterBot;
    assert.ok(fleeing.jobs[0].fleeCarry && fleeing.carry);
    assert.deepEqual(fleeing.jobs[0].fleeSpring, b.jobs[0].fleeSpring);
    resumed.clock += 0.1; stepSorterBot(resumed, 0.1);
    assert.ok(fleeing.carry);
    const pose = { x: fleeing.carry.x, y: fleeing.carry.y, spring: { ...fleeing.jobs[0].fleeSpring } };
    if (continuedPose) assert.deepEqual(pose, continuedPose, 'save and snapshot continue the same spring motion');
    else continuedPose = pose;
    Object.assign(resumed.fl, { x: resumed.start.x, y: resumed.start.y, speed: 0 });
    assert.ok(advance(resumed, () => fleeing.event?.type === 'sort-complete' && fleeing.event.job === job.id));
    assert.equal(total(resumed), before);
  }
  Object.assign(interrupted.fl, { x: interrupted.start.x, y: interrupted.start.y, speed: 0 });
  assert.ok(advance(interrupted, () => b.event?.type === 'sort-complete' && b.event.job === job.id));
  assert.equal(total(interrupted), before);
  const corrupt = serializeGame(game);
  corrupt.state.sorterBot.jobs[0].dropProgress = 1.5;
  assert.throws(() => deserializeGame(corrupt), /Corrupt state/);
  const corruptFlee = serializeGame(game);
  corruptFlee.state.sorterBot.jobs[0].fleeCarry = 'yes';
  assert.throws(() => deserializeGame(corruptFlee), /Corrupt state/);
  const corruptSpring = serializeGame(game);
  corruptSpring.state.sorterBot.jobs[0].fleeSpring = { x: 0, y: 0, vx: 'bad', vy: 0 };
  assert.throws(() => deserializeGame(corruptSpring), /Corrupt state/);
  corruptSpring.state.sorterBot.jobs[0].fleeSpring = { x: 0, y: 0, vx: 0, vy: 0, a: 'bad' };
  assert.throws(() => deserializeGame(corruptSpring), /Corrupt state/);
}

// If the original station remains blocked, the held piece is gently abandoned on clear floor.
{
  const game = world(), bot = game.sorterBot;
  game.stacks = [box(12, 12, [2, 0, 1, 1])];
  assert.ok(advance(game, () => bot.carry && bot.carryZ > 0.3));
  const job = bot.jobs[0];
  Object.assign(game.fl, { x: bot.x - 3, y: bot.y, a: 0, speed: 2 });
  assert.ok(advance(game, () => bot.state === 'flee'));
  game.walls.push({ x: job.plan.center.x - 0.2, y: job.plan.center.y - 0.2, w: 0.4, h: 0.4 });
  Object.assign(game.fl, { x: 1, y: 1, speed: 0 });
  assert.ok(advance(game, () => bot.state !== 'flee'));
  let lowered = false;
  for (let i = 0; i < 100 && bot.carry; i++) {
    const before = { x: bot.carry.x, y: bot.carry.y, z: bot.carryZ };
    game.clock += 0.1; stepSorterBot(game, 0.1);
    if (bot.carry) {
      assert.ok(Math.hypot(bot.carry.x - before.x, bot.carry.y - before.y) <= 0.2 + 1e-8);
      assert.ok(bot.carryZ <= before.z && before.z - bot.carryZ <= 0.2 + 1e-8);
      lowered ||= bot.carryZ < before.z;
    }
  }
  assert.ok(lowered && !bot.carry);
  assert.ok(!bot.jobs.includes(job));
  assert.equal(total(game), 4);
}

// A return route cut off after fleeing falls back to a safe set-down instead of replacing the bot.
{
  const game = world(), bot = game.sorterBot;
  game.stacks = [box(12, 12, [2, 0, 1, 1])];
  assert.ok(advance(game, () => bot.carry && bot.carryZ > 0.3));
  const job = bot.jobs[0];
  Object.assign(game.fl, { x: bot.x - 3, y: bot.y, a: 0, speed: 2 });
  assert.ok(advance(game, () => bot.state === 'flee'));
  Object.assign(game.fl, { x: 1, y: 1, speed: 0 });
  Object.assign(bot, { x: 4, y: 12, a: 0, path: [], repath: 0 });
  Object.assign(bot.carry, { x: 5.2, y: 12 });
  game.walls.push({ x: 7, y: 0, w: 0.3, h: 24 });
  assert.ok(advance(game, () => job.fleeDrop, 500));
  assert.ok(advance(game, () => !bot.carry, 500));
  assert.ok(!bot.burst && !bot.jobs.includes(job));
  assert.equal(total(game), 4);
}

// A blocked set-down freezes the partially lowered load rather than snapping it back into travel pose.
{
  const game = world(), bot = game.sorterBot;
  game.stacks = [box(12, 12, [2, 0, 1, 0, 1])];
  assert.ok(advance(game, () => bot.jobs[0]?.phase === 'return-drop' && bot.jobs[0].dropProgress > 0.25));
  const job = bot.jobs[0], p = { x: bot.carry.x, y: bot.carry.y, z: bot.carryZ, progress: job.dropProgress };
  const blocker = box(job.origin.x, job.origin.y, [4]);
  game.stacks.push(blocker);
  for (let i = 0; i < 10; i++) {
    game.clock += 1 / 120; stepSorterBot(game, 1 / 120);
    assert.deepEqual({ x: bot.carry.x, y: bot.carry.y, z: bot.carryZ, progress: job.dropProgress }, p);
  }
  game.stacks.splice(game.stacks.indexOf(blocker), 1);
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete'));
  assert.ok(game.stacks.some((s) => s.x === 12 && s.y === 12 && s.layers.join() === '0,0,1,1,2'));
}

// The staged bottom color becomes the new base before the source has been emptied.
{
  const game = world();
  game.stacks = [box(12, 12, [2, 0, 1, 0, 1])];
  assert.ok(advance(game, () => {
    const job = game.sorterBot.jobs[0];
    return job?.assembled && !job.sourceGone;
  }));
  const bot = game.sorterBot, job = bot.jobs[0];
  const base = game.stacks.find((s) => s.sorterToken === job.assembled);
  const source = game.stacks.find((s) => s.sorterToken === job.source);
  assert.deepEqual(source.layers, [2, 0, 1]);
  assert.deepEqual(base.layers, [0]);
  assert.notDeepEqual(job.assembledAt, job.sourceAt);
  assert.ok(advance(game, () => base.layers.length === 2));
  assert.deepEqual(source.layers, [2], 'the next bottom-color box is added before emptying the source');
  assert.equal(job.phase, 'align');
  assert.equal(job.alignIndex, 1);
  assert.ok(advance(game, () => base.layers.length === 4));
  assert.deepEqual(source.layers, [2], 'staged colors are added as soon as lower colors are complete');
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete'));
  assert.deepEqual(base.layers, [0, 0, 1, 1, 2]);
}

// The final source box goes straight onto the rebuild rather than visiting its color slot.
for (const mode of ['easy', 'hard', 'endless']) {
  const game = world(mode === 'hard'), bot = game.sorterBot;
  if (mode === 'endless') game.endless = {};
  if (mode !== 'easy') game.sorterPads = [{ id: 'pad:0', x: 12, y: 12 }];
  game.stacks = [box(12, 12, [2, 0, 1, 0, 1])];
  assert.ok(advance(game, () => bot.jobs[0]?.sourceGone && bot.carry?.layers[0] === 2));
  const job = bot.jobs[0], base = game.stacks.find((s) => s.sorterToken === job.assembled);
  const slot = job.slots.find((s) => s.color === 2);
  assert.deepEqual(base.layers, [0, 0, 1, 1]);
  assert.ok(advance(game, () => job.phase === 'lower'));
  assert.deepEqual({ x: bot.carry.x, y: bot.carry.y }, job.assembledAt,
    'the last source box is lowered onto the rebuilt stack');
  assert.ok(advance(game, () => !bot.carry));
  assert.deepEqual(base.layers, [0, 0, 1, 1, 2]);
  assert.equal(slot.token, null, 'no temporary stack is created for the final color');
  assert.equal(job.phase, 'align', 'the directly placed box is straightened before returning');
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete'));
  assert.equal(total(game), 5);
}

// Easy level 27's [4, 4, 3] load transfers the remaining pair directly onto the new base.
{
  const game = newGame(27, 0, false), bot = game.sorterBot, before = total(game);
  assert.ok(advance(game, () => bot.jobs[0]?.sourceGone && bot.carry && bot.jobs[0].carryKind === 'piece'));
  const job = bot.jobs[0], base = game.stacks.find((s) => s.sorterToken === job.assembled);
  assert.deepEqual(base.layers, [3]);
  assert.deepEqual(bot.carry.layers, [4, 4]);
  assert.ok(advance(game, () => job.phase === 'lower'));
  assert.deepEqual({ x: bot.carry.x, y: bot.carry.y }, job.assembledAt);
  const saved = deserializeGame(serializeGame(game));
  const stagedSave = serializeGame(game), stagedBot = stagedSave.state.sorterBot;
  const oldSlot = stagedBot.jobs[0].slots[stagedBot.jobs[0].destination];
  Object.assign(stagedBot.carry, { x: oldSlot.x, y: oldSlot.y });
  stagedBot.a = Math.atan2(oldSlot.y - job.plan.center.y, oldSlot.x - job.plan.center.x);
  const oldFlight = deserializeGame(stagedSave);
  oldFlight.clock += 0.1; stepSorterBot(oldFlight, 0.1);
  assert.equal(oldFlight.sorterBot.jobs[0].phase, 'lift', 'an older in-flight save reroutes from its staging slot');
  assert.ok(advance(oldFlight, () => oldFlight.sorterBot.jobs[0]?.phase === 'lower'));
  assert.deepEqual({ x: oldFlight.sorterBot.carry.x, y: oldFlight.sorterBot.carry.y }, job.assembledAt);
  const guest = newGame(27, 0, false);
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(game))));
  for (const resumed of [game, saved, oldFlight, guest]) {
    assert.ok(advance(resumed, () => resumed.sorterBot.event?.type === 'sort-complete'));
    const finished = resumed.stacks.find((s) => s.x === job.origin.x && s.y === job.origin.y);
    assert.deepEqual(finished.layers, [3, 4, 4]);
    assert.ok(finished.rots.every((r) => Math.abs(Math.sin(r)) < 1e-8));
    assert.ok(finished.offs.every((o) => o.x === 0 && o.y === 0), 'every box in the direct group is straightened');
    assert.equal(total(resumed), before);
  }
}

// A scare during the direct final transfer restores the source box and resumes the same rebuild.
{
  const game = world(), bot = game.sorterBot;
  game.stacks = [box(12, 12, [2, 0, 1, 0, 1])];
  assert.ok(advance(game, () => bot.jobs[0]?.sourceGone && bot.jobs[0].phase === 'lower' && bot.carry));
  const job = bot.jobs[0], base = game.stacks.find((s) => s.sorterToken === job.assembled);
  Object.assign(game.fl, { x: bot.x - 3, y: bot.y, a: 0, speed: 2 });
  for (let i = 0; i < 30 && bot.state !== 'flee'; i++) update(game, { up: true }, 1 / 120);
  assert.equal(bot.state, 'flee');
  assert.ok(bot.carry);
  assert.equal(job.sourceGone, true);
  assert.deepEqual(base.layers, [0, 0, 1, 1]);
  assert.equal(total(game), 5);
  Object.assign(game.fl, { x: 1, y: 1, speed: 0 });
  assert.ok(advance(game, () => !job.fleeCarry && job.phase === 'lower' && bot.carry));
  assert.deepEqual({ x: bot.carry.x, y: bot.carry.y }, job.assembledAt);
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete'));
  assert.deepEqual(game.stacks[0].layers, [0, 0, 1, 1, 2]);
}

// A blocked hard-mode return waits while another pad is serviced.
{
  const game = world(true);
  game.sorterPads = [{ id: 'pad:0', x: 12, y: 12 }, { id: 'pad:1', x: 24, y: 16 }];
  game.stacks = [box(12, 12, [2, 0, 1, 0, 1])];
  assert.ok(advance(game, () => game.sorterBot.jobs[0]?.phase === 'pickup-return'));
  const bot = game.sorterBot, job = bot.jobs[0], blocker = box(12, 12, [4]);
  game.stacks.push(blocker, box(24, 16, [1, 0]));
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete' && bot.event.pad === 'pad:1'));
  assert.ok(bot.jobs.includes(job), 'the blocked return remains pending');
  game.stacks.splice(game.stacks.indexOf(blocker), 1);
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete' && bot.event.pad === 'pad:0'));
  assert.ok(game.stacks.some((s) => s.x === 12 && s.y === 12 && s.layers.join() === '0,0,1,1,2'));
}

// The staged base is aligned box by box before subsequent boxes are added and aligned.
{
  const game = world();
  game.stacks = [box(12, 12, [2, 0, 1, 0, 1])];
  let previous = 0;
  const heights = [];
  assert.ok(advance(game, () => {
    const job = game.sorterBot.jobs[0];
    const assembled = job?.assembled && game.stacks.find((s) => s.sorterToken === job.assembled);
    if (assembled && assembled.layers.length > previous) {
      if (previous) {
        assert.equal(assembled.layers.length, previous + 1, 'rebuilding adds one box at a time');
        assert.ok(assembled.rots.slice(0, previous).every((r) => Math.abs(r) < 1e-8));
        assert.ok(assembled.offs.slice(0, previous).every((o) => o.x === 0 && o.y === 0));
        assert.equal(game.sorterBot.arm, 1, 'arms remain extended after placement');
        assert.equal(job.alignGrip, previous, 'the placed box is already gripped for straightening');
      } else {
        assert.equal(job.alignIndex, 0, 'alignment starts at the bottom of the staged base');
      }
      previous = assembled.layers.length; heights.push(previous);
    }
    if (assembled && job.phase === 'restack-select') {
      assert.ok(assembled.rots.every((r) => Math.abs(r) < 1e-8));
      assert.ok(assembled.offs.every((o) => o.x === 0 && o.y === 0));
    }
    return game.sorterBot.event?.type === 'sort-complete';
  }));
  assert.deepEqual(heights, [1, 2, 3, 4, 5]);
}

// Sorted boxes choose their own nearest 180-degree heading relative to the source bottom.
{
  const game = world(), stack = box(12, 12, [1, 0, 1]);
  stack.rots = [0.1, 3, -0.2];
  game.stacks = [stack];
  assert.ok(advance(game, () => game.sorterBot.event?.type === 'sort-complete'));
  assert.deepEqual(stack.layers, [1, 1, 0]);
  assert.deepEqual(stack.rots, [0, 0, Math.PI]);
}

// The original bottom sets the axis even when it moves above the rebuilt base.
{
  const game = newGame(27, 0, false), bot = game.sorterBot;
  const source = game.stacks.find((s) => s.layers.join() === '4,4,3');
  source.rots = [70, 260, 100].map((degrees) => degrees * Math.PI / 180);
  assert.ok(advance(game, () => bot.jobs[0]?.sourceGone && bot.carry && bot.jobs[0].carryKind === 'piece'));
  const job = bot.jobs[0], saved = deserializeGame(serializeGame(game)), guest = newGame(27, 0, false);
  const legacySave = serializeGame(game);
  delete legacySave.state.sorterBot.jobs[0].baseAngle;
  const legacy = deserializeGame(legacySave);
  const corrupt = serializeGame(game);
  corrupt.state.sorterBot.jobs[0].baseAngle = 'invalid';
  assert.throws(() => deserializeGame(corrupt), /Corrupt state/);
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(game))));
  for (const resumed of [game, saved, guest, legacy]) {
    if (resumed === legacy) {
      resumed.clock += 0.1; stepSorterBot(resumed, 0.1);
    }
    assert.equal(resumed.sorterBot.jobs[0].baseAngle, Math.PI / 2);
    assert.ok(advance(resumed, () => resumed.sorterBot.event?.type === 'sort-complete'));
    const finished = resumed.stacks.find((s) => s.x === job.origin.x && s.y === job.origin.y);
    assert.deepEqual(finished.layers, [3, 4, 4]);
    assert.deepEqual(finished.rots, [Math.PI / 2, Math.PI / 2, 3 * Math.PI / 2]);
  }
}

// A retained bottom group sets the same axis without being moved.
{
  const game = world(), stack = box(12, 12, [0, 1, 0, 2]);
  stack.rots = [1.2, 4.5, 1.6, -1.6];
  game.stacks = [stack];
  assert.ok(advance(game, () => game.sorterBot.event?.type === 'sort-complete'));
  assert.equal(game.stacks[0], stack);
  assert.deepEqual(stack.rots, [Math.PI / 2, Math.PI / 2, 3 * Math.PI / 2, -Math.PI / 2]);
}

// Straightening begins on the first step after a box is set down.
{
  const game = world();
  game.stacks = [box(12, 12, [2, 0, 1, 0, 1])];
  assert.ok(advance(game, () => game.sorterBot.jobs[0]?.phase === 'align'
    && game.sorterBot.jobs[0]?.alignGrip === 0));
  const bot = game.sorterBot, stack = game.stacks.find((s) => s.sorterToken === bot.jobs[0].assembled);
  const before = JSON.stringify([stack.rots[0], stack.offs[0]]);
  game.clock += 0.1; stepSorterBot(game, 0.1);
  assert.notEqual(JSON.stringify([stack.rots[0], stack.offs[0]]), before);
  assert.equal(bot.arm, 1);
}

// A scare releases the alignment grip and it must be reacquired after returning.
{
  const game = world();
  game.stacks = [box(12, 12, [2, 0, 1, 0, 1])];
  assert.ok(advance(game, () => game.sorterBot.jobs[0]?.phase === 'align'
    && game.sorterBot.jobs[0]?.alignGrip === 0));
  const bot = game.sorterBot;
  Object.assign(game.fl, { x: bot.x - 3, y: bot.y, a: 0, speed: 2 });
  for (let i = 0; i < 30 && bot.state !== 'flee'; i++) update(game, { up: true }, 1 / 120);
  assert.equal(bot.state, 'flee');
  assert.equal(bot.jobs[0].alignGrip, null);
  assert.equal(bot.arm, 0);
  Object.assign(game.fl, { x: 1, y: 1, speed: 0 });
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete'));
  assert.deepEqual(game.stacks[0].layers, [0, 0, 1, 1, 2]);
  assert.ok(game.stacks[0].offs.every((o) => o.x === 0 && o.y === 0));
}

// Stealing the remainder of a staged color while one box is held abandons the job.
{
  const game = world();
  game.stacks = [box(12, 12, [2, 0, 1, 0, 1])];
  assert.ok(advance(game, () => game.sorterBot.jobs[0]?.carryKind === 'restack'
    && game.sorterBot.carry?.sorterToken?.endsWith(':carry')));
  const bot = game.sorterBot, slot = bot.jobs[0].slots[bot.jobs[0].returnSlot];
  const stolen = game.stacks.find((s) => s.sorterToken === slot.token);
  assert.ok(stolen);
  game.stacks.splice(game.stacks.indexOf(stolen), 1);
  game.truck.carried = stolen.layers;
  game.clock += 0.1; stepSorterBot(game, 0.1);
  assert.equal(bot.jobs.length, 0);
  assert.ok(bot.events.some((e) => e.type === 'cargo-stolen'));
  assert.equal(total(game) + game.truck.carried.length, 5);
}

// A scare during a partial pickup restores the box to its staged color group.
{
  const game = world();
  game.stacks = [box(12, 12, [2, 0, 1, 0, 1])];
  assert.ok(advance(game, () => game.sorterBot.jobs[0]?.carryKind === 'restack'
    && game.sorterBot.carry?.sorterToken?.endsWith(':carry')));
  const bot = game.sorterBot, slot = bot.jobs[0].slots[bot.jobs[0].returnSlot];
  Object.assign(game.fl, { x: bot.x - 3, y: bot.y, a: 0, speed: 2 });
  for (let i = 0; i < 30 && bot.state !== 'flee'; i++) update(game, { up: true }, 1 / 120);
  assert.equal(bot.state, 'flee');
  assert.equal(slot.height, 1);
  assert.ok(bot.carry);
  assert.equal(total(game), 5);
  Object.assign(game.fl, { x: 1, y: 1, speed: 0 });
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete'));
  assert.deepEqual(game.stacks[0].layers, [0, 0, 1, 1, 2]);
}

// Hands remain ahead of the head and respond smoothly to travel, extension and release.
{
  const game = world(), bot = game.sorterBot;
  const atRest = sorterBotShape(bot, game).links;
  assert.ok(atRest.some((link) => link[0][0] > 0.3 && link[0][2] > 0.7), 'hands rest in front of the head');
  game.stacks = [box(12, 12, [0, 1, 0, 2, 1])];
  let bounced = false;
  assert.ok(advance(game, () => {
    if (bot.arm === 0 && Math.abs(bot.armPose?.vx || 0) > 0.01) bounced = true;
    return bot.arm > 0 && bot.arm < 1;
  }));
  assert.ok(bounced, 'travel produces spring motion');
  assert.ok(bot.armPose.x > 0.34 && bot.armPose.x < bot.armReach, 'extension is interpolated');
  assert.ok(advance(game, () => bot.jobs[0]?.phase === 'face' && bot.arm === 1 && !bot.carry));
  assert.equal(bot.arm, 1, 'arms do not retract between sorting moves');
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete'));
  const extended = bot.armPose.x;
  game.clock += 0.1; stepSorterBot(game, 0.1);
  assert.ok(bot.armPose.x < extended && bot.armPose.x > 0.34, 'release retracts continuously');
}

// Grippers close on pickup, release on placement, and flex without moving the cargo.
{
  const game = world(), bot = game.sorterBot;
  game.stacks = [box(12, 12, [0, 1, 0, 2, 1])];
  assert.ok(advance(game, () => !!bot.carry));
  assert.ok(bot.armPose.grip > 0 && bot.armPose.grip < 1, 'fingers close progressively on pickup');
  assert.ok(advance(game, () => bot.jobs[0]?.phase === 'pivot'));
  assert.ok(bot.armPose.grip > 0.9 && bot.armPose.wrist < 0, 'grip locks and wrists tilt under the load');
  assert.ok(bot.armPose.load > 0, 'lifting gradually loads the arms');
  const cargo = JSON.stringify(bot.carry);
  const pose = { x: 1.7, y: 0.04, z: 1, vx: 0, vy: 0, vz: 0 };
  const shape = (grip, load, wrist = 0) => sorterBotShape({ ...bot, armPose: { ...pose, grip, load, wrist } }, game);
  const open = shape(0, 0), closed = shape(1, 0), heavy = shape(1, 1);
  const pads = (s) => s.links.filter((link) => link[3] === '#263438');
  const width = (s) => Math.max(...pads(s).map((link) => Math.abs(link[1][1])));
  assert.ok(width(closed) < width(open), 'padded hooks close toward the box sides');
  const arcHeight = (s) => Math.max(...s.links.filter((link) => link[3] === '#bbc5c6').map((link) => link[0][2]));
  assert.ok(arcHeight(heavy) < arcHeight(closed), 'heavier cargo visibly flexes the arm arches');
  assert.notDeepEqual(pads(shape(1, 0, -0.12)), pads(closed), 'wrist tilt changes the gripper pose');
  assert.equal(JSON.stringify(bot.carry), cargo, 'visual flex never changes cargo data');
  for (const rendered of [open, closed, heavy, sorterBotShape({ ...bot, state: 'disabled', arm: 0, armPose: null }, game)]) {
    const mesh = new Mesh();
    addBotShape(mesh, bot, game.hatch, rendered);
    assert.ok(mesh.count > 0 && mesh.a.subarray(0, mesh.n).every(Number.isFinite));
  }
  assert.ok(advance(game, () => !bot.carry));
  assert.ok(bot.armPose.grip < 0.9, 'fingers start releasing on placement');
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete'));
  for (let i = 0; i < 10; i++) { game.clock += 0.1; stepSorterBot(game, 0.1); }
  assert.ok(bot.armPose.grip < 0.01 && bot.armPose.load < 0.01 && bot.armPose.wrist > 0,
    'empty hands open and recover to their unloaded pose');
}

// If scared while removing the final upper layer, the kept base and carried piece are restored.
{
  const game = world(), stack = box(12, 12, [0, 1, 0, 2, 1]);
  game.stacks = [stack];
  assert.ok(advance(game, () => game.sorterBot.jobs[0]?.sourceGone && game.sorterBot.carry));
  const bot = game.sorterBot;
  assert.deepEqual(stack.layers, [0]);
  Object.assign(game.fl, { x: bot.x - 3, y: bot.y, a: 0, speed: 2 });
  for (let i = 0; i < 30 && bot.state !== 'flee'; i++) update(game, { up: true }, 1 / 120);
  assert.equal(bot.state, 'flee');
  assert.equal(bot.jobs[0].sourceGone, true);
  assert.ok(bot.carry);
  assert.equal(total(game), 5);
  Object.assign(game.fl, { x: 1, y: 1, speed: 0 });
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete'));
  assert.equal(game.stacks[0], stack);
  assert.deepEqual(stack.layers, [0, 0, 1, 1, 2]);
}

// Sort from the top without losing the condition attached to any box.
{
  const game = world();
  const stack = box(12, 12, [0, 1, 0, 2, 1]);
  stack.pen.forEach((p, i) => { p.testId = i; });
  game.stacks = [stack];
  assert.ok(advance(game, () => !!game.sorterBot.jobs[0]?.plan));
  const targets = coneTargets(game, []);
  assert.equal(targets.filter((t) => t.id.startsWith('sorter-zone:')).length, 0);
  assert.ok(advance(game, () => game.sorterBot.jobs[0]?.phase === 'lift'));
  const facing = Math.atan2(12 - game.sorterBot.y, 12 - game.sorterBot.x);
  assert.ok(Math.abs(Math.atan2(Math.sin(facing - game.sorterBot.a), Math.cos(facing - game.sorterBot.a))) < 0.1);
  const arms = sorterBotShape(game.sorterBot, game).links;
  assert.ok(arms.length >= 40 && arms.some((p) => p[4]), 'segmented arms include magnetic joints');
  assert.ok(arms.some((p) => p[0][0] < -0.3) && arms.some((p) => p[1][0] > 1.8), 'arms extend from the counterweight past the head');
  const mesh = new Mesh();
  addBotShape(mesh, game.sorterBot, game.hatch, sorterBotShape(game.sorterBot, game));
  assert.ok(mesh.count > 0 && mesh.a.subarray(0, mesh.n).every(Number.isFinite), 'extended articulated arms render finite geometry');
  assert.ok(advance(game, () => game.sorterBot.jobs[0]?.phase === 'restack-lift'));
  const bot = game.sorterBot, restackPosition = { x: bot.x, y: bot.y };
  assert.ok(Math.hypot(bot.x - 12, bot.y - 12) < 2, 'sorts closer to the source');
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete'));
  assert.deepEqual({ x: bot.x, y: bot.y }, restackPosition, 'restacking pivots without relocating the bot');
  assert.deepEqual(game.stacks.map((s) => s.layers), [[0, 0, 1, 1, 2]]);
  assert.ok(game.stacks[0].rots.every((r) => Math.abs(r) < 1e-8), 'sorting squares every box');
  assert.ok(game.stacks[0].offs.every((o) => o.x === 0 && o.y === 0), 'sorting centers every box');
  assert.deepEqual(game.stacks.flatMap((s) => s.pen.map((p) => p.testId)).sort(), [0, 1, 2, 3, 4]);
  assert.ok(game.stacks.some((s) => s.x === 12 && s.y === 12 && s.layers.length === 5));
  assert.ok(!advance(game, () => game.sorterBot.jobs.length > 0, 30), 'completed stacks are not immediately sorted again');
}

// Alignment moves higher boxes rigidly about the gripped box, including its final snap.
{
  const game = world(true), stack = box(12, 12, [0, 0, 0, 0]);
  game.sorterPads = [{ id: 'pad:0', x: 12, y: 12 }];
  stack.rots = [0.3, -0.5, 0.8, -0.2];
  stack.offs = [{ x: 0.2, y: -0.1 }, { x: -0.15, y: 0.12 },
    { x: 0.1, y: 0.2 }, { x: -0.2, y: -0.1 }];
  game.stacks = [stack];
  const checked = new Set(), finished = new Set();
  for (let n = 0; n < 1000 && game.sorterBot.event?.type !== 'sort-complete'; n++) {
    const job = game.sorterBot.jobs[0], i = job?.phase === 'align' ? job.alignGrip : null;
    const before = i == null ? null : { rots: [...stack.rots], offs: stack.offs.map((o) => ({ ...o })) };
    game.clock += 0.05; stepSorterBot(game, 0.05);
    if (!before) continue;
    const da = stack.rots[i] - before.rots[i], c = Math.cos(da), s = Math.sin(da);
    for (let j = 0; j < i; j++) {
      assert.equal(stack.rots[j], before.rots[j], 'lower rotations stay fixed');
      assert.deepEqual(stack.offs[j], before.offs[j], 'lower offsets stay fixed');
    }
    for (let j = i + 1; j < stack.layers.length; j++) {
      const dx = before.offs[j].x - before.offs[i].x, dy = before.offs[j].y - before.offs[i].y;
      assert.ok(Math.abs(stack.rots[j] - before.rots[j] - da) < 1e-9);
      assert.ok(Math.abs(stack.offs[j].x - stack.offs[i].x - (c * dx - s * dy)) < 1e-9);
      assert.ok(Math.abs(stack.offs[j].y - stack.offs[i].y - (s * dx + c * dy)) < 1e-9);
    }
    checked.add(i);
    if (job.alignIndex > i) finished.add(i);
  }
  assert.ok([0, 1, 2].every((i) => checked.has(i) && finished.has(i)), 'checks movement and final snap at multiple heights');
  assert.equal(game.sorterBot.event?.type, 'sort-complete');
}

// Pad-only straightening handles unsorted geometry without moving or changing cargo.
{
  const game = world(true), stack = box(12, 12, [0, 0, 0]);
  game.sorterPads = [{ id: 'pad:0', x: 12, y: 12 }];
  stack.rots = [0.2, 0.6, -0.3];
  stack.offs = [{ x: 0.1, y: -0.1 }, { x: 0.18, y: 0 }, { x: -0.12, y: 0.08 }];
  game.stacks = [stack];
  const pens = [...stack.pen];
  assert.ok(advance(game, () => game.sorterBot.jobs[0]?.phase === 'align'));
  assert.equal(game.sorterBot.jobs[0].alignOnly, true);
  assert.ok(advance(game, () => stack.rots[0] !== 0.2));
  assert.notEqual(stack.rots[0], 0, 'rotation animates rather than snapping');
  assert.ok(advance(game, () => game.sorterBot.event?.type === 'sort-complete'));
  assert.equal(game.stacks[0], stack);
  assert.deepEqual(stack.layers, [0, 0, 0]);
  assert.deepEqual(stack.rots, [0, 0, 0]);
  assert.ok(stack.offs.every((o) => o.x === 0 && o.y === 0));
  assert.deepEqual(stack.pen, pens);
  assert.ok(!advance(game, () => game.sorterBot.jobs.length > 0, 30), 'perfect cargo is not requeued');
}
{
  const game = world(true), stack = box(12, 12, [0, 0, 1]);
  game.sorterPads = [{ id: 'pad:0', x: 12, y: 12 }];
  stack.sorterSorted = JSON.stringify(stack.layers);
  stack.rots = [Math.PI / 2 + 0.2, 1.2, 1.8];
  game.stacks = [stack];
  assert.ok(advance(game, () => game.sorterBot.event?.type === 'sort-complete'));
  assert.equal(game.stacks[0], stack);
  assert.deepEqual(stack.layers, [0, 0, 1]);
  assert.deepEqual(stack.rots, [Math.PI / 2, Math.PI / 2, Math.PI / 2]);
  assert.ok(stack.offs.every((o) => o.x === 0 && o.y === 0));
  assert.ok(!advance(game, () => game.sorterBot.jobs.length > 0, 30), '90-degree alignment is not requeued');
}
{
  const game = world(true), stack = box(12, 12, [0, 0, 0]);
  game.sorterPads = [{ id: 'pad:0', x: 12, y: 12 }];
  stack.rots = [Math.PI / 2, -Math.PI / 2, 3 * Math.PI / 2];
  stack.offs = stack.layers.map(() => ({ x: 0, y: 0 }));
  game.stacks = [stack];
  assert.ok(!advance(game, () => game.sorterBot.jobs.length > 0, 30), 'opposite headings on the same axis are already aligned');
}
{
  const game = world(true), stack = box(12, 12, [0, 0, 0]);
  game.sorterPads = [{ id: 'pad:0', x: 12, y: 12 }];
  stack.rots = [-0.2, -3, 3];
  game.stacks = [stack];
  assert.ok(advance(game, () => game.sorterBot.event?.type === 'sort-complete'));
  assert.deepEqual(stack.rots, [0, -Math.PI, Math.PI]);
}
{
  const game = world(true), stack = box(12, 12, [0, 0]);
  game.sorterPads = [{ id: 'pad:0', x: 12, y: 12 }];
  stack.rots = [0, 0]; stack.offs = [{ x: 0, y: 0 }, { x: 0.000001, y: 0 }];
  game.stacks = [stack];
  assert.ok(advance(game, () => game.sorterBot.event?.type === 'sort-complete'));
  assert.deepEqual(stack.offs, [{ x: 0, y: 0 }, { x: 0, y: 0 }]);
}
{
  const game = world(true), stack = wonkyStack({ x: 12, y: 12, layers: [5, 5], wide: true, a: 0.2 });
  game.sorterPads = [{ id: 'pad:0', x: 12, y: 12 }];
  game.stacks = [stack];
  assert.ok(advance(game, () => game.sorterBot.event?.type === 'sort-complete'));
  assert.deepEqual(stack.rots, [0, 0]);
  assert.ok(stack.pen.every((p) => p.wide), 'wide cargo remains intact');
}
{
  const game = world(true), stack = wonkyStack({ x: 12, y: 12, layers: [0, 0, 6, 6], barrelAt: 2 });
  game.sorterPads = [{ id: 'pad:0', x: 12, y: 12 }];
  stack.rots = [1.2, 1.4, 4.4, 4.4];
  game.stacks = [stack];
  assert.ok(advance(game, () => {
    assert.equal(stack.rots[2], stack.rots[3], 'barrel halves turn together');
    assert.deepEqual(stack.offs[2], stack.offs[3], 'barrel halves move together');
    return game.sorterBot.event?.type === 'sort-complete';
  }));
  assert.deepEqual(stack.rots, [Math.PI / 2, Math.PI / 2, 3 * Math.PI / 2, 3 * Math.PI / 2]);
  assert.ok(stack.offs.every((o) => o.x === 0 && o.y === 0));
}
{
  const game = world(), stack = box(12, 12, [0, 0]);
  game.stacks = [stack];
  const before = JSON.stringify({ rots: stack.rots, offs: stack.offs });
  assert.ok(!advance(game, () => game.sorterBot.jobs.length > 0, 40), 'easy mode does not hunt merely crooked cargo');
  assert.equal(JSON.stringify({ rots: stack.rots, offs: stack.offs }), before);
}
{
  const game = world(true), stack = box(12, 12, [0, 0]);
  game.sorterPads = [{ id: 'pad:0', x: 12, y: 12 }];
  game.stacks = [stack];
  assert.ok(advance(game, () => game.sorterBot.jobs[0]?.phase === 'align'));
  game.stacks.splice(game.stacks.indexOf(stack), 1);
  game.clock += 0.1; stepSorterBot(game, 0.1);
  assert.equal(game.sorterBot.jobs.length, 0);
  assert.ok(game.sorterBot.events.some((e) => e.type === 'cargo-stolen'));
}

// A scared transporter sets down the complete result and picks it up again once safe.
{
  const game = world();
  game.stacks = [box(8, 10, [2, 0, 1]), ...[0, 3].map((i) =>
    box(8 + 2 * Math.cos(i * Math.PI / 4), 10 + 2 * Math.sin(i * Math.PI / 4), [3]))];
  Object.assign(game.fl, { x: 30, y: 22 });
  Object.assign(game.sorterBot, { x: 6, y: 8 });
  assert.ok(advance(game, () => game.sorterBot.jobs[0]?.phase === 'return-carry'));
  const bot = game.sorterBot;
  Object.assign(game.fl, { x: bot.x - 3, y: bot.y, a: 0, speed: 2 });
  for (let i = 0; i < 30 && bot.state !== 'flee'; i++) update(game, { up: true }, 1 / 120);
  assert.equal(bot.state, 'flee');
  assert.ok(bot.carry);
  assert.equal(total(game), 5);
  Object.assign(game.fl, { x: 30, y: 22, speed: 0 });
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete'));
  assert.deepEqual(game.stacks.find((s) => s.x === 8 && s.y === 10).layers, [0, 1, 2]);
}

// Level-wide frequencies, not just the current load, decide the bottom-to-top order.
{
  const game = world();
  game.zones = [{ x: 28, y: 20, color: 0, count: 1 }, { x: 29, y: 20, color: 1, count: 5 },
    { x: 30, y: 20, color: 2, count: 3 }];
  game.stacks = [box(12, 12, [2, 0, 1, 2, 0])];
  assert.ok(advance(game, () => game.sorterBot.event?.type === 'sort-complete'));
  assert.deepEqual(game.stacks[0].layers, [1, 2, 2, 0, 0]);
}
{
  const game = world(true);
  game.endless = {};
  game.sorterPads = [{ id: 'pad:0', x: 12, y: 12 }];
  game.stacks = [box(12, 12, [0, 1, 0]), box(27, 21, [1, 1, 1])];
  assert.ok(advance(game, () => game.sorterBot.jobs.length > 0));
  game.stacks.push(box(27, 18, [0, 0, 0, 0, 0]));
  assert.ok(advance(game, () => game.sorterBot.event?.type === 'sort-complete'));
  assert.deepEqual(game.stacks.find((s) => s.x === 12 && s.y === 12).layers, [1, 0, 0]);
  assert.ok(!advance(game, () => game.sorterBot.jobs.length > 0, 30), 'inventory changes do not immediately requeue a completed load');
}
{
  const game = world();
  game.stacks = [box(12, 12, [4, 3, 2, 1, 0])];
  assert.ok(advance(game, () => game.sorterBot.event?.type === 'sort-complete'));
  assert.deepEqual(game.stacks[0].layers, [0, 1, 2, 3, 4]);
}

// Other bots route around reserved work, while the sorter can crush cones.
{
  const game = world();
  game.stacks = [box(12, 12, [0, 1, 0])];
  assert.ok(advance(game, () => !!game.sorterBot.jobs[0]?.plan));
  const center = game.sorterBot.jobs[0].plan.center;
  game.coneBot = makeConeBot(game);
  const other = game.coneBot;
  Object.assign(other, { x: center.x + 3, y: center.y, show: 1, mode: 'out', path: [{ x: center.x, y: center.y }] });
  const grid = buildGrid(game, 0.45, false, other), cell = cellOf(grid, center);
  assert.equal(grid.blocked[cell.j * grid.nx + cell.i], 1, 'reserved center is blocked for other bots');
  assert.equal(moveBot(game, other, center.x + 2.5, center.y), false);
  assert.ok(blockedAhead(game, other), 'existing paths into a new reservation are replanned');
  Object.assign(other, { x: center.x + 2.5, y: center.y });
  assert.ok(moveBot(game, other, center.x + 2.6, center.y), 'bots already inside can leave');
  const bot = game.sorterBot;
  game.cones = [{ id: 'test-cone', goalId: 'test', x: bot.x, y: bot.y, a: 0, tipped: false, squished: false }];
  stepConeCollisions(game);
  assert.equal(game.cones[0].squished, true);
}

// Open boxes must stay on top; barrel halves must remain together.
{
  const game = world(), bot = game.sorterBot, stack = box(12, 12, [1, 0, 2, 1, 1]);
  stack.pen.at(-1).open = true;
  game.stacks = [stack];
  assert.ok(advance(game, () => !!bot.carry));
  assert.deepEqual(bot.carry.layers, [1, 1]);
  assert.equal(bot.carry.pen.at(-1).open, true);
  assert.ok(advance(game, () => !bot.carry));
  const job = bot.jobs[0], buffer = job.slots.find((s) => s.buffer);
  assert.equal(buffer.height, 2);
  assert.equal(buffer.count, 2);
  assert.ok(advance(game, () => {
    for (const s of [...game.stacks, ...(bot.carry ? [bot.carry] : [])]) {
      assert.ok(s.pen.every((p, i) => !p.open || i === s.layers.length - 1), 'no box is placed above the open cap');
    }
    return job.carryKind === 'restack' && bot.carry?.pen.at(-1)?.open;
  }));
  assert.deepEqual(bot.carry.layers, [1, 1], 'the buffered open-topped group is moved intact');
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete'));
  assert.deepEqual(game.stacks[0].layers, [0, 2, 1, 1, 1]);
  assert.equal(game.stacks[0].pen.at(-1).open, true);
}
{
  const game = world(), stack = box(12, 12, [1, 2, 0, 1]);
  stack.pen.at(-1).open = true;
  game.stacks = [stack];
  assert.ok(advance(game, () => game.sorterBot.event?.type === 'sort-complete'));
  const sorted = game.stacks.find((s) => s.pen.some((p) => p.open));
  assert.deepEqual(sorted.layers, [0, 2, 1, 1]);
  assert.equal(sorted.pen.at(-1).open, true, 'the buffered open box follows matching boxes still in the source');
}
{
  const game = world();
  const stack = box(12, 12, [0, 1, 0, 2, 1]);
  stack.pen.at(-1).open = true;
  game.stacks = [stack];
  assert.ok(advance(game, () => game.sorterBot.event?.type === 'sort-complete'));
  const open = game.stacks.find((s) => s.pen.some((p) => p.open));
  assert.deepEqual(open.layers, [0, 0, 2, 1, 1]);
  assert.equal(open.pen.at(-1).open, true);
}
{
  const game = world();
  game.stacks = [wonkyStack({ x: 12, y: 12, layers: [1, 0, 6, 6], barrelAt: 2 })];
  assert.ok(advance(game, () => game.sorterBot.event?.type === 'sort-complete'));
  const barrel = game.stacks.find((s) => s.layers.includes(6));
  assert.deepEqual(barrel.layers, [0, 1, 6, 6]);
  assert.deepEqual(barrel.pen.slice(-2).map((p) => p.barrelPart), ['base', 'top']);
}

// A constrained source moves to open floor and the entire result returns to the pickup.
{
  const game = world();
  game.stacks = [box(8, 10, [2, 0, 1]), ...[0, 3].map((i) =>
    box(8 + 2 * Math.cos(i * Math.PI / 4), 10 + 2 * Math.sin(i * Math.PI / 4), [3]))];
  Object.assign(game.fl, { x: 30, y: 22 });
  Object.assign(game.sorterBot, { x: 6, y: 8 });
  assert.ok(!planSorterFan(game, game.stacks[0]));
  assert.ok(advance(game, () => game.sorterBot.jobs[0]?.phase === 'relocate'));
  game.clock += 0.1; stepSorterBot(game, 0.1);
  const inFront = () => {
    const b = game.sorterBot, dx = b.carry.x - b.x, dy = b.carry.y - b.y;
    assert.ok(Math.abs(dx - Math.cos(b.a) * SORTER_TRANSPORT_REACH) < 1e-8);
    assert.ok(Math.abs(dy - Math.sin(b.a) * SORTER_TRANSPORT_REACH) < 1e-8);
    assert.ok(b.navRadius > SORTER_SLOT_RADIUS, 'transport routes account for the load');
  };
  const clearTransport = () => {
    const b = game.sorterBot, cargo = b.carry;
    if (!cargo || !['relocate', 'return-carry'].includes(b.jobs[0]?.phase)) return;
    const poly = (s, i) => rectPoly(s.x + (s.offs?.[i]?.x || 0), s.y + (s.offs?.[i]?.y || 0),
      0.5, 0.5, s.rots?.[i] ?? s.a ?? 0);
    for (const stack of game.stacks) for (let i = 0; i < stack.layers.length; i++) {
      assert.ok(!sat(poly(cargo, 0), poly(stack, i)), 'transported cargo avoids other stacks');
    }
  };
  inFront();
  assert.ok(advance(game, () => { clearTransport(); return game.sorterBot.jobs[0]?.phase === 'relocate-drop'; }));
  const workingPosition = { x: game.sorterBot.x, y: game.sorterBot.y };
  assert.ok(advance(game, () => game.sorterBot.jobs[0]?.phase === 'face'));
  assert.deepEqual({ x: game.sorterBot.x, y: game.sorterBot.y }, workingPosition, 'does not move after setting down the source');
  assert.ok(advance(game, () => game.sorterBot.jobs[0]?.phase === 'pickup-return'));
  assert.deepEqual({ x: game.sorterBot.x, y: game.sorterBot.y }, workingPosition, 'restacks and prepares transport from the same position');
  assert.ok(advance(game, () => game.sorterBot.jobs[0]?.phase === 'return-carry'));
  assert.deepEqual({ x: game.sorterBot.x, y: game.sorterBot.y }, workingPosition, 'does not move before picking up the result');
  game.clock += 0.1; stepSorterBot(game, 0.1);
  inFront();
  assert.ok(advance(game, () => { clearTransport(); return game.sorterBot.event?.type === 'sort-complete'; }));
  assert.ok(game.stacks.some((s) => s.x === 8 && s.y === 10 && s.layers.join() === '0,1,2'));
  assert.equal(total(game), 5);
}

// Relocated cargo must not be sent back by the wall-tunnelling guard's old position.
{
  const game = world();
  game.stacks = [box(8, 10, [2, 0, 1]), ...[0, 3].map((i) =>
    box(8 + 2 * Math.cos(i * Math.PI / 4), 10 + 2 * Math.sin(i * Math.PI / 4), [3]))];
  Object.assign(game.fl, { x: 30, y: 22 });
  Object.assign(game.sorterBot, { x: 6, y: 8 });
  assert.ok(advance(game, () => game.sorterBot.jobs[0]?.phase === 'relocate-drop'));
  game.walls.push({ x: 20, y: 3, w: 0.3, h: 15, poly: rectPoly(20.15, 10.5, 0.15, 7.5, 0) });
  const bot = game.sorterBot, job = bot.jobs[0], anchor = { ...job.plan.anchor };
  const staleSafe = (y) => {
    bot.carry.safe = { x: 26, y, rots: [...bot.carry.rots], offs: bot.carry.offs.map((o) => ({ ...o })) };
  };
  const runGameUntil = (until, limit = 12000) => {
    for (let i = 0; i < limit; i++) {
      update(game, {}, 1 / 120);
      if (until()) return true;
    }
    return false;
  };
  staleSafe(anchor.y);
  assert.ok(runGameUntil(() => job.phase === 'face'));
  update(game, {}, 1 / 120);
  assert.ok(game.stacks.some((s) => s.sorterToken === job.source && Math.hypot(s.x - anchor.x, s.y - anchor.y) < 0.1));
  assert.ok(runGameUntil(() => job.phase === 'return-drop'));
  staleSafe(job.origin.y);
  assert.ok(runGameUntil(() => bot.event?.type === 'sort-complete'));
  update(game, {}, 1 / 120);
  assert.ok(game.stacks.some((s) => Math.hypot(s.x - job.origin.x, s.y - job.origin.y) < 0.1
    && s.layers.join() === '0,1,2'));
}

// The sorter can reach the source from another side, even if a wall appears after planning.
for (const lateWall of [false, true]) {
  const game = world();
  game.stacks = [box(8, 10, [2, 0, 1]), ...[0, 3].map((i) =>
    box(8 + 2 * Math.cos(i * Math.PI / 4), 10 + 2 * Math.sin(i * Math.PI / 4), [3]))];
  Object.assign(game.fl, { x: 30, y: 22 });
  assert.ok(advance(game, () => game.sorterBot.jobs[0]?.phase === 'pickup'));
  const bot = game.sorterBot;
  Object.assign(bot, { x: 4, y: 10, a: 0, path: [], repath: 0 });
  if (lateWall) assert.ok(advance(game, () => bot.path.length > 0));
  game.walls.push({ x: 6.7, y: 8.5, w: 0.2, h: 3 });
  assert.ok(advance(game, () => bot.jobs[0]?.phase === 'relocate'), 'reaches an unblocked side');
  assert.ok(bot.x > 6.9, 'does not reach through the wall');
  assert.ok(bot.carry);
}

// Recovery also routes around a wall rather than reaching through it after a scare.
{
  const game = world();
  game.stacks = [box(8, 10, [2, 0, 1]), ...[0, 3].map((i) =>
    box(8 + 2 * Math.cos(i * Math.PI / 4), 10 + 2 * Math.sin(i * Math.PI / 4), [3]))];
  Object.assign(game.fl, { x: 30, y: 22 });
  Object.assign(game.sorterBot, { x: 6, y: 8 });
  assert.ok(advance(game, () => game.sorterBot.jobs[0]?.phase === 'return-carry'));
  const bot = game.sorterBot;
  Object.assign(game.fl, { x: bot.x - 3, y: bot.y, a: 0, speed: 2 });
  for (let i = 0; i < 30 && bot.state !== 'flee'; i++) update(game, { up: true }, 1 / 120);
  assert.equal(bot.state, 'flee');
  assert.ok(bot.carry);
  Object.assign(game.fl, { x: 30, y: 22, speed: 0 });
  assert.ok(advance(game, () => bot.jobs[0]?.phase === 'recover-return' && !bot.carry));
  const target = game.stacks.find((s) => s.sorterToken === bot.jobs[0].assembled);
  Object.assign(target, { x: 16, y: 12 });
  bot.jobs[0].assembledAt = { x: target.x, y: target.y };
  game.stacks = [target];
  const wallX = target.x - 1.3;
  game.walls.push({ x: wallX, y: target.y - 1.5, w: 0.2, h: 3 });
  Object.assign(bot, { x: target.x - 4, y: target.y, a: 0, path: [], repath: 0 });
  assert.ok(advance(game, () => bot.jobs[0]?.phase === 'return-carry'), 'recovers from an unblocked side');
  assert.ok(bot.x > wallX + 0.2, 'does not recover through the wall');
  assert.equal(bot.carry, target);
}

// Stealing either staged cargo or the partially reassembled source abandons the job.
for (const kind of ['staged', 'assembled']) {
  const game = world();
  game.stacks = [box(12, 12, [0, 1, 0, 2, 1])];
  assert.ok(advance(game, () => game.sorterBot.jobs[0]?.assembled && game.sorterBot.carry));
  const job = game.sorterBot.jobs[0], token = kind === 'assembled' ? job.assembled
    : job.slots.find((slot) => slot.token && slot.token !== game.sorterBot.carry.sorterToken)?.token;
  const stolen = game.stacks.find((s) => s.sorterToken === token);
  assert.ok(stolen);
  game.stacks.splice(game.stacks.indexOf(stolen), 1);
  game.truck.carried = stolen.layers;
  game.clock += 0.1; stepSorterBot(game, 0.1);
  assert.equal(game.sorterBot.jobs.length, 0);
  assert.ok(game.sorterBot.events.some((e) => e.type === 'cargo-stolen'));
  assert.equal(total(game) + game.truck.carried.length, 5, 'held and remaining cargo is preserved');
}

// Both the source and the new base remain protected while sorting and rebuilding overlap.
for (const kind of ['source', 'assembled']) {
  const game = world();
  game.stacks = [box(12, 12, [2, 0, 1, 0, 1])];
  assert.ok(advance(game, () => game.sorterBot.jobs[0]?.assembled && !game.sorterBot.jobs[0].sourceGone));
  const bot = game.sorterBot, job = bot.jobs[0];
  const stolen = game.stacks.find((s) => s.sorterToken === job[kind]);
  game.stacks.splice(game.stacks.indexOf(stolen), 1);
  game.clock += 0.1; stepSorterBot(game, 0.1);
  assert.equal(bot.jobs.length, 0);
  assert.equal(bot.event?.type, 'cargo-stolen');
  assert.equal(total(game) + stolen.layers.length, 5);
}

// The debug overlay includes the route, fan slots and planned stacking order.
{
  const game = world();
  game.stacks = [box(12, 12, [0, 1, 0])];
  assert.ok(advance(game, () => !!game.sorterBot.jobs[0]?.plan));
  Object.assign(game.sorterBot, { path: [{ x: 8, y: 8 }], goal: { x: 9, y: 9 } });
  const labels = [], lines = [];
  let orderPosition;
  const ctx = new Proxy({}, {
    get: (t, k) => k === 'fillText' ? (text, x, y) => {
      labels.push(text);
      if (text.startsWith('bottom ')) orderPosition = [x, y];
    } : k === 'lineTo' ? (...p) => lines.push(p)
      : k in t ? t[k] : () => {},
    set: (t, k, v) => { t[k] = v; return true; },
  });
  drawBotDebug(ctx, game, (x, y) => [x * 10, y * 10]);
  assert.ok(labels.some((s) => s.startsWith('sorter:') && s.includes('path 1')));
  assert.ok(labels.some((s) => s === 'bottom 0 > 1 top'));
  assert.ok(labels.some((s) => s.includes('C0 0/2')));
  assert.ok(lines.some(([x, y]) => x === 80 && y === 80), 'sorter waypoint is projected');
  const slot = game.sorterBot.jobs[0].slots[0];
  game.sorterBot.jobs[0].assembledAt = { x: slot.x, y: slot.y };
  drawBotDebug(ctx, game, (x, y) => [x * 10, y * 10]);
  assert.deepEqual(orderPosition, [slot.x * 10 + 5, slot.y * 10 - 5], 'stacking order follows the rebuild position');
}

// A blocked station waits, while another is serviced; clearing it resumes the pending job.
{
  const game = world(true);
  game.sorterPads = [{ id: 'pad:0', x: 7, y: 8 }, { id: 'pad:1', x: 23, y: 16 }];
  const blocked = Array.from({ length: 8 }, (_, i) =>
    box(7 + 1.6 * Math.cos(i * Math.PI / 4), 8 + 1.6 * Math.sin(i * Math.PI / 4), [4]));
  game.stacks = [box(7, 8, [1, 0]), ...blocked, box(23, 16, [2, 3, 2])];
  Object.assign(game.sorterBot, { x: 20, y: 14 });
  assert.ok(advance(game, () => game.sorterBot.event?.type === 'sort-complete'));
  assert.equal(game.sorterBot.event.pad, 'pad:1');
  assert.equal(game.sorterBot.jobs.find((j) => j.pad === 'pad:0')?.phase, 'plan');
  game.stacks = game.stacks.filter((s) => !blocked.includes(s));
  assert.ok(advance(game, () => game.sorterBot.event?.type === 'sort-complete' && game.sorterBot.event.pad === 'pad:0'));
}

// A forklift that blocks an accepted job gets the sorter's attention until it moves.
for (const alignOnly of [false, true]) {
  const game = world(true), stack = box(12, 12, alignOnly ? [0, 0] : [1, 0, 1]);
  if (alignOnly) stack.rots[1] = 0.3;
  game.sorterPads = [{ id: 'pad:0', x: 12, y: 12 }];
  game.stacks = [stack];
  assert.ok(advance(game, () => !!game.sorterPads[0].call));
  const bot = game.sorterBot, job = bot.jobs[0];
  const a = Math.atan2(job.plan.center.y - stack.y, job.plan.center.x - stack.x);
  const ux = Math.cos(a), uy = Math.sin(a);
  Object.assign(game.fl, { x: stack.x + 2.5 * ux, y: stack.y + 2.5 * uy, a: a + Math.PI / 2, speed: 0 });
  assert.ok(advance(game, () => bot.state === 'working'
    && (bot.x - stack.x) * ux + (bot.y - stack.y) * uy > 0.8
    && (bot.x - stack.x) * ux + (bot.y - stack.y) * uy < 2.5
    && Math.abs((bot.y - stack.y) * ux - (bot.x - stack.x) * uy) < 0.4
    && Math.abs(angDiff(bot.a, Math.atan2(game.fl.y - bot.y, game.fl.x - bot.x))) < 0.05),
  `alignOnly=${alignOnly} bot=${JSON.stringify({ x: bot.x, y: bot.y, a: bot.a, state: bot.state, active: bot.active, goal: bot.goal, routeLoiter: bot.routeLoiter })}`);
  assert.equal(bot.active, null);
  assert.equal(beaconState(bot).mode, 'work');
  assert.equal(beaconState(bot).flash, true);
  assert.ok(bot.jobs.includes(job));
  game.fl.a = Math.atan2(bot.y - game.fl.y, bot.x - game.fl.x);
  game.fl.speed = 2;
  assert.ok(advance(game, () => bot.state === 'flee', 20), 'an approaching forklift still scares the waiting bot');
  Object.assign(game.fl, { x: 1, y: 1 });
  game.fl.speed = 0;
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete'));
}

// If the forklift leaves no space between it and the source, the bot waits safely instead.
{
  const game = world(true), stack = box(12, 12, [1, 0, 1]);
  game.sorterPads = [{ id: 'pad:0', x: 12, y: 12 }];
  game.stacks = [stack];
  assert.ok(advance(game, () => !!game.sorterPads[0].call));
  Object.assign(game.fl, { x: 12, y: 12, a: 0, speed: 0 });
  const bot = game.sorterBot;
  assert.ok(advance(game, () => bot.state === 'working'
    && Math.abs(angDiff(bot.a, Math.atan2(game.fl.y - bot.y, game.fl.x - bot.x))) < 0.05));
  assert.equal(beaconState(bot).mode, 'work');
  Object.assign(game.fl, { x: 1, y: 1 });
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete'));
}

// An unreachable waiting position must not destroy the sorter or abandon its real job.
{
  const game = world(true), stack = box(12, 12, [1, 0, 1]);
  game.sorterPads = [{ id: 'pad:0', x: 12, y: 12 }];
  game.stacks = [stack];
  assert.ok(advance(game, () => !!game.sorterPads[0].call));
  const bot = game.sorterBot, job = bot.jobs[0];
  const a = Math.atan2(job.plan.center.y - stack.y, job.plan.center.x - stack.x);
  Object.assign(game.fl, { x: stack.x + 4 * Math.cos(a), y: stack.y + 4 * Math.sin(a), a, speed: 0 });
  for (let i = 0; i < 500; i++) {
    game.clock += 0.1; stepSorterBot(game, 0.1);
    assert.ok(!bot.burst && bot.jobs.includes(job));
  }
  Object.assign(game.fl, { x: 1, y: 1 });
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete'));
}

// Blocked straightening work waits while another pad is serviced.
{
  const game = world(true);
  game.sorterPads = [{ id: 'pad:0', x: 7, y: 8 }, { id: 'pad:1', x: 23, y: 16 }];
  const blocked = Array.from({ length: 8 }, (_, i) =>
    box(7 + 1.6 * Math.cos(i * Math.PI / 4), 8 + 1.6 * Math.sin(i * Math.PI / 4), [4]));
  game.stacks = [box(7, 8, [0, 0]), ...blocked, box(23, 16, [2, 2])];
  Object.assign(game.sorterBot, { x: 20, y: 14 });
  assert.ok(advance(game, () => game.sorterBot.event?.type === 'sort-complete'));
  assert.equal(game.sorterBot.event.pad, 'pad:1');
  assert.equal(game.sorterBot.jobs.find((j) => j.pad === 'pad:0')?.phase, 'plan');
  game.stacks = game.stacks.filter((s) => !blocked.includes(s));
  assert.ok(advance(game, () => game.sorterBot.event?.type === 'sort-complete' && game.sorterBot.event.pad === 'pad:0'));
}

// A driving forklift scares the sorter during a transfer; it puts the box back and resumes.
{
  const game = world();
  game.stacks = [box(12, 12, [0, 1, 0, 2, 1])];
  assert.ok(advance(game, () => !!game.sorterBot.carry && game.stacks.length > 1));
  const bot = game.sorterBot, center = { ...bot.jobs[0].plan.center };
  Object.assign(game.fl, { x: bot.x - 3, y: bot.y, a: 0, speed: 2 });
  for (let i = 0; i < 30 && bot.state !== 'flee'; i++) update(game, { up: true }, 1 / 120);
  assert.equal(bot.state, 'flee');
  assert.equal(bot.arm, 1);
  assert.ok(bot.carry);
  assert.equal(total(game), 5);
  assert.ok(bot.events.some((e) => e.type === 'scare-flee'));
  Object.assign(game.fl, { x: 1, y: 1, speed: 0 });
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete'));
  const anchor = game.stacks.find((s) => s.x === 12 && s.y === 12);
  assert.ok(anchor);
  assert.ok(Math.hypot(bot.x - center.x, bot.y - center.y) < 0.35, 'returns to the working position before restacking');
}

// Interruptions during the final pivot retain the staged stacks and return to the same working position.
{
  const game = world();
  game.stacks = [box(12, 12, [0, 1, 0, 2, 1])];
  assert.ok(advance(game, () => game.sorterBot.jobs[0]?.phase === 'restack-pivot'));
  const bot = game.sorterBot, center = { ...bot.jobs[0].plan.center };
  Object.assign(game.fl, { x: bot.x - 3, y: bot.y, a: 0, speed: 2 });
  for (let i = 0; i < 30 && bot.state !== 'flee'; i++) update(game, { up: true }, 1 / 120);
  assert.equal(bot.state, 'flee');
  assert.equal(total(game), 5);
  Object.assign(game.fl, { x: 1, y: 1, speed: 0 });
  assert.ok(advance(game, () => bot.event?.type === 'sort-complete'));
  assert.ok(Math.hypot(bot.x - center.x, bot.y - center.y) < 0.35);
}

// Losing the source cancels the job rather than returning phantom cargo.
{
  const game = world();
  game.stacks = [box(12, 12, [2, 0, 1])];
  game.stacks[0].rots.fill(0);
  game.stacks[0].offs.forEach((o) => { o.x = 0; o.y = 0; });
  assert.ok(advance(game, () => game.sorterBot.jobs[0]?.phase === 'face'));
  Object.assign(game.fl, { x: 12 - FL.carryX, y: 12, a: 0, speed: 0 });
  forkUp(game);
  assert.deepEqual(game.carried, [2, 0, 1]);
  game.clock += 0.1;
  stepSorterBot(game, 0.1);
  assert.equal(game.sorterBot.jobs.length, 0);
  assert.ok(game.sorterBot.events.some((e) => e.type === 'cargo-stolen'));
}

// Destruction drops the held boxes from their actual positions and heights.
for (const hard of [false, true]) {
  const game = world(hard);
  if (hard) game.sorterPads = [{ id: 'pad:0', x: 12, y: 12 }];
  game.stacks = [box(12, 12, hard ? [2, 1, 2, 2] : [0, 1, 2, 2])];
  assert.ok(advance(game, () => game.sorterBot.carry?.layers.length === 2 && game.sorterBot.carryZ >= LEVEL_H));
  const cargo = game.sorterBot.carry, z = game.sorterBot.carryZ / LEVEL_H;
  const starts = cargo.offs.map((off) => ({ x: cargo.x + off.x, y: cargo.y + off.y }));
  assert.deepEqual(game.sorterBot.carry.layers, [2, 2]);
  explodeBot(game, game.sorterBot);
  assert.equal(total(game), 4);
  assert.equal(game.sorterBot.jobs.length, 0);
  const fallen = game.stacks.filter((s) => s.fall);
  assert.equal(fallen.length, 2);
  for (let i = 0; i < 2; i++) {
    const view = fallView(game, fallen[i]);
    assert.ok(Math.hypot(view.x - starts[i].x, view.y - starts[i].y) < 1e-8);
    assert.ok(Math.abs(view.fallZ - (z + i)) < 1e-8);
  }
  assert.ok(fallen.every((s) => s.body), 'dropped cargo becomes rigid bodies');
  for (let i = 0; i < 48; i++) update(game, {}, 1 / 120);
  assert.ok(!fallen[0].body || fallView(game, fallen[0]).fallZ < z + 1, 'the cargo falls toward the floor');
  for (let i = 0; i < 840 && game.stacks.some((s) => s.body); i++) update(game, {}, 1 / 120);
  assert.ok(fallen.every((s) => !s.body && (s.pose || game.stacks.includes(s))), 'dropped cargo comes to rest');
}

// Destroying a fleeing sorter starts the tumble at the springing, rotated cargo pose.
{
  const game = world(), bot = game.sorterBot;
  game.stacks = [box(12, 12, [1, 0, 0])];
  assert.ok(advance(game, () => bot.carry?.layers.length === 2));
  Object.assign(game.fl, { x: bot.x - 3, y: bot.y, a: 0, speed: 2 });
  for (let i = 0; i < 50; i++) update(game, { up: true }, 1 / 120);
  assert.equal(bot.state, 'flee');
  const cargo = bot.carry, z = bot.carryZ / LEVEL_H;
  const starts = cargo.offs.map((off, i) => ({ x: cargo.x + off.x, y: cargo.y + off.y, a: cargo.rots[i] }));
  explodeBot(game, bot);
  const fallen = game.stacks.filter((s) => s.fall);
  assert.equal(fallen.length, 2);
  for (let i = 0; i < 2; i++) {
    const view = fallView(game, fallen[i]);
    assert.ok(Math.hypot(view.x - starts[i].x, view.y - starts[i].y) < 1e-8);
    assert.ok(Math.abs(angDiff(view.rots[0], starts[i].a)) < 1e-8);
    assert.ok(Math.abs(view.fallZ - z - i) < 1e-8);
  }
}

// A constrained hard-mode landing still retains the complete falling load.
{
  const game = world(true), bot = game.sorterBot;
  const cargo = wonkyStack({ x: 12, y: 12, layers: [6, 6], barrelAt: 0 });
  Object.assign(bot, { carry: cargo, carryZ: 1.2 });
  game.walls = [{ x: 0, y: 0, w: 32, h: 24, poly: rectPoly(16, 12, 16, 12, 0) }];
  explodeBot(game, bot);
  assert.equal(total(game), 2);
  assert.equal(game.stacks.length, 1);
  assert.deepEqual(game.stacks[0].pen.map((p) => p.barrelPart), ['base', 'top']);
  assert.ok(Math.abs(fallView(game, game.stacks[0]).fallZ - 1.2 / LEVEL_H) < 1e-8);
  assert.ok(game.stacks[0].body, 'constrained cargo still falls as a rigid body');
}

// A fast forklift destroys the sorter and drops any carried cargo.
for (const hard of [false, true]) for (const carrying of [false, true]) {
  const game = world(hard);
  if (carrying) {
    if (hard) game.sorterPads = [{ id: 'pad:0', x: 12, y: 12 }];
    game.stacks = [box(12, 12, hard ? [2, 1, 2, 2] : [0, 1, 2, 2])];
    assert.ok(advance(game, () => !!game.sorterBot.carry));
  }
  const bot = game.sorterBot;
  if (!carrying) Object.assign(bot, { x: 12, y: 12, show: 1, mode: 'out' });
  Object.assign(game.fl, { x: bot.x - 0.6, y: bot.y, a: 0, speed: 3 });
  update(game, { up: true }, 1 / 120);
  assert.equal(bot.generation, 1);
  assert.ok(bot.burst && game.oil.some((o) => o.id.startsWith('bot:sorterBot:')));
  if (carrying) {
    assert.equal(total(game), 4);
    assert.ok(game.stacks.some((s) => s.fall), 'the impact drops rather than restores the load');
  }
}

// A destroyed sorter stays hidden until a new sorting job appears.
{
  const game = world(), bot = game.sorterBot;
  explodeBot(game, bot);
  assert.equal(advance(game, () => bot.show > 0, 30), false);
  game.stacks = [box(12, 12, [0, 1, 0])];
  assert.ok(advance(game, () => bot.show === 1), 'pending sorting work calls the bot');
  assert.ok(bot.jobs.length > 0);
}

// Falling sorter cargo survives saves and party snapshots.
{
  const game = newGame(27, 0, false), bot = game.sorterBot;
  assert.ok(advance(game, () => !!bot.carry && bot.carryZ > 0));
  const count = total(game);
  explodeBot(game, bot);
  const saved = deserializeGame(serializeGame(game)), guest = newGame(27, 0, false);
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(game))));
  for (const restored of [saved, guest]) {
    assert.equal(total(restored), count);
    assert.ok(restored.stacks.some((s) => s.fall));
  }
}

// Both save files and party snapshots retain an in-flight box.
{
  const game = newGame(1, 0);
  game.stacks = [box(7, 5, [1, 0, 1, 0, 1]), box(13, 9, [0])];
  game.bot = game.coneBot = game.tapeBot = game.inspector = game.fixBot = null;
  Object.assign(game.fl, { x: 14, y: 10, a: 0, speed: 0 });
  let plan = null;
  for (let y = 2; y < game.h - 2 && !plan; y++) for (let x = 2; x < game.w - 2 && !plan; x++) {
    Object.assign(game.stacks[0], { x, y });
    plan = planSorterFan(game, game.stacks[0]);
  }
  assert.ok(plan);
  Object.assign(game.sorterBot, { ...plan.center, show: 1, mode: 'out', state: 'loiter' });
  assert.ok(advance(game, () => !!game.sorterBot.carry));
  const saved = deserializeGame(serializeGame(game));
  assert.deepEqual(saved.sorterBot.carry.layers, game.sorterBot.carry.layers);
  assert.equal(total(saved), 6);
  assert.ok(advance(saved, () => saved.sorterBot.jobs[0]?.phase === 'align'
    && saved.sorterBot.jobs[0]?.alignNext === 'face'));
  const duringSource = deserializeGame(serializeGame(saved));
  assert.ok(!duringSource.sorterBot.jobs[0].sourceGone);
  assert.ok(advance(duringSource, () => duringSource.sorterBot.event?.type === 'sort-complete'));
  assert.ok(advance(saved, () => saved.sorterBot.jobs[0]?.assembled && saved.sorterBot.carry));
  assert.notDeepEqual(saved.sorterBot.jobs[0].assembledAt, saved.sorterBot.jobs[0].plan.anchor);
  const duringRestack = deserializeGame(serializeGame(saved));
  assert.deepEqual(duringRestack.sorterBot.jobs[0].order, saved.sorterBot.jobs[0].order);
  const restackGuest = newGame(1, 0);
  applySnapshot(restackGuest, JSON.parse(JSON.stringify(snapshot(duringRestack))));
  assert.deepEqual(restackGuest.sorterBot.jobs[0].assembledAt, duringRestack.sorterBot.jobs[0].assembledAt);
  assert.ok(advance(restackGuest, () => restackGuest.sorterBot.event?.type === 'sort-complete'));
  assert.ok(advance(duringRestack, () => duringRestack.sorterBot.jobs[0]?.carryKind === 'restack'
    && duringRestack.sorterBot.carry?.sorterToken?.endsWith(':carry')));
  const duringPartial = deserializeGame(serializeGame(duringRestack));
  assert.ok(advance(duringPartial, () => duringPartial.sorterBot.event?.type === 'sort-complete'));
  assert.ok(advance(duringRestack, () => duringRestack.sorterBot.event?.type === 'sort-complete'));
  assert.ok(advance(saved, () => saved.sorterBot.jobs[0]?.phase === 'align'));
  const duringAlign = deserializeGame(serializeGame(saved));
  assert.equal(duringAlign.sorterBot.jobs[0].phase, 'align');
  assert.ok(advance(duringAlign, () => duringAlign.sorterBot.event?.type === 'sort-complete'));
  assert.ok(advance(saved, () => saved.sorterBot.event?.type === 'sort-complete'));
  const guest = newGame(1, 0);
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(game))));
  assert.deepEqual(guest.sorterBot.carry.layers, game.sorterBot.carry.layers);
  const corrupt = serializeGame(game);
  corrupt.state.sorterBot.carry.pen = [];
  assert.throws(() => deserializeGame(corrupt), /Corrupt state/);
  const badPose = serializeGame(game);
  badPose.state.sorterBot.armPose.x = 'invalid';
  assert.throws(() => deserializeGame(badPose), /Corrupt state/);
  for (const key of ['grip', 'load', 'wrist']) {
    const corruptPose = serializeGame(game);
    corruptPose.state.sorterBot.armPose[key] = 'invalid';
    assert.throws(() => deserializeGame(corruptPose), /Corrupt state/);
  }
  const oldPose = serializeGame(game);
  for (const key of ['grip', 'load', 'wrist']) delete oldPose.state.sorterBot.armPose[key];
  const restored = deserializeGame(oldPose);
  assert.ok(advance(restored, () => restored.sorterBot.event?.type === 'sort-complete'),
    'older arm poses initialize the visual animation on resume');
}

// The sorter refills a lone, already-sorted, non-leaking barrel at its
// workplace: empty to full in about a minute, busy the whole time.
{
  const game = world(true), bot = game.sorterBot, pad = { id: 'pad:0', x: 12, y: 12 };
  const barrel = {
    x: 12, y: 12, layers: [6, 6], rots: [0, 0], offs: [{ x: 0, y: 0 }, { x: 0, y: 0 }], a: 0,
    pen: [{ crash: 0, sq: 0, barrelPart: 'base', barrelId: 'barrel:fill', oilDropped: 25, oilFraction: 0 },
      { crash: 0, sq: 0, barrelPart: 'top', barrelId: 'barrel:fill' }],
  };
  game.sorterPads = [pad]; game.stacks = [barrel];
  assert.ok(advance(game, () => bot.jobs[0]?.kind === 'refill'), 'a half-empty sorted barrel queues a refill');
  const job = bot.jobs[0];
  assert.ok(advance(game, () => job.phase === 'refill', 2000), 'the sorter comes to the barrel');
  assert.ok(advance(game, () => (bot.armPose?.pump || 0) > 0.9, 100), 'the refill pose holds the pump');
  const pumpShape = sorterBotShape(bot, game);
  assert.ok(pumpShape.links.some((link) => link[3] === '#2f7fd0'), 'the pump hand is a T handle, not fingers');
  const handleZ = (clock) => Math.max(...sorterBotShape(bot, { ...game, clock }).links
    .filter((link) => link[3] === '#2f7fd0').map((link) => Math.max(link[0][2], link[1][2])));
  assert.ok(Math.abs(handleZ(0.25) - handleZ(0.75)) < 1e-9,
    'the pump handle holds still over the barrel top');
  const droppedAtStart = barrel.pen[0].oilDropped + barrel.pen[0].oilFraction;
  const t0 = game.clock;
  assert.ok(advance(game, () => !bot.jobs.includes(job), 2000), 'the refill finishes');
  const secs = game.clock - t0;
  assert.equal(barrel.pen[0].oilDropped + barrel.pen[0].oilFraction, 0, 'the barrel is full again');
  assert.ok(Math.abs(secs - droppedAtStart * 60 / 50) < 3, `half a barrel takes about 30 s (took ${secs.toFixed(1)})`);
  assert.equal(bot.event?.type, 'refill-complete');
  assert.ok(!barrel.sorterToken, 'the token is released');
}

// A leaking (damaged) barrel is never refilled, and a full one needs no job.
{
  for (const [dropped, crash] of [[25, 5], [0, 0]]) {
    const game = world(true), bot = game.sorterBot, pad = { id: 'pad:0', x: 12, y: 12 };
    const barrel = {
      x: 12, y: 12, layers: [6, 6], rots: [0, 0], offs: [{ x: 0, y: 0 }, { x: 0, y: 0 }], a: 0,
      pen: [{ crash, sq: 0, barrelPart: 'base', barrelId: 'barrel:no', oilDropped: dropped, oilFraction: 0 },
        { crash, sq: 0, barrelPart: 'top', barrelId: 'barrel:no' }],
    };
    game.sorterPads = [pad]; game.stacks = [barrel];
    for (let i = 0; i < 50; i++) { game.clock += 0.1; stepSorterBot(game, 0.1); }
    assert.equal(bot.jobs.length, 0, crash ? 'a leaking barrel is not refilled' : 'a full barrel needs no refill');
  }
}

// An unfilled barrel outranks an unsorted stack at another workplace.
{
  const game = world(true), bot = game.sorterBot;
  const padA = { id: 'pad:0', x: 12, y: 12 }, padB = { id: 'pad:1', x: 24, y: 12 };
  const barrel = {
    x: 12, y: 12, layers: [6, 6], rots: [0, 0], offs: [{ x: 0, y: 0 }, { x: 0, y: 0 }], a: 0,
    pen: [{ crash: 0, sq: 0, barrelPart: 'base', barrelId: 'barrel:prio', oilDropped: 40, oilFraction: 0 },
      { crash: 0, sq: 0, barrelPart: 'top', barrelId: 'barrel:prio' }],
  };
  const mixedStack = box(24, 12, [0, 1, 0]);
  mixedStack.rots.fill(0); mixedStack.offs = mixedStack.layers.map(() => ({ x: 0, y: 0 }));
  game.sorterPads = [padB, padA]; // sorting pad listed first on purpose
  game.stacks = [mixedStack, barrel];
  assert.ok(advance(game, () => bot.jobs.length >= 2, 200));
  assert.equal(bot.jobs[0].kind, 'refill', 'the refill queues first');
  assert.ok(advance(game, () => bot.active === bot.jobs.find((j) => j.kind === 'refill')?.id, 200),
    'and the sorter takes the refill before sorting');
}

// A damaged stack of plain boxes on the repair turntable is the sorter's
// highest-priority job: strip to a queue, repair each layer alone on the
// pad, restack sloppily in the original order, return it to the turntable.
function repairWorld() {
  const game = world(true);
  game.repair = { x: 16, y: 12, on: false, acc: 0, ang: 0, dropA: null,
    mast: { x: 16.87, y: 11.82, w: 0.36, h: 0.36 } };
  game.walls = [{ ...game.repair.mast, mast: true, poly: rectPoly(17.05, 12, 0.18, 0.18) }];
  return game;
}
const repairStack = (layers, crash = {}) => {
  const stack = box(16, 12, layers);
  stack.rots.fill(0); stack.offs = layers.map(() => ({ x: 0, y: 0 }));
  for (const [i, n] of Object.entries(crash)) stack.pen[i].crash = n;
  return stack;
};
{
  const game = repairWorld(), bot = game.sorterBot;
  const stack = repairStack([0, 1, 2, 1], { 0: 2, 2: 3 });
  game.stacks = [stack];
  const sorterHits = new Set();
  for (let i = 0; i < 3000 && (i < 10 || bot.jobs.length); i++) {
    update(game, {}, 0.1);
    for (const h of game.hits || []) if (h.repairedBySorter) sorterHits.add(h);
  }
  assert.equal(bot.jobs.length, 0, 'the repair-stack job finishes');
  assert.equal(game.stacks.length, 1, 'one stack remains');
  const done = game.stacks[0];
  assert.deepEqual(done.layers, [0, 1, 2, 1], 'layer order is preserved');
  assert.ok(done.pen.every((pen) => !(pen.crash > 0)), 'every layer is repaired');
  assert.ok(Math.hypot(done.x - 16, done.y - 12) < 0.01, 'the stack returns to the turntable');
  assert.deepEqual(done.offs[0], { x: 0, y: 0 }, 'the bottom stands straight');
  for (let i = 1; i < done.layers.length; i++) {
    const step = Math.hypot(done.offs[i].x - done.offs[i - 1].x, done.offs[i].y - done.offs[i - 1].y);
    assert.ok(step >= 0.10 - 1e-9 && step <= 0.18 + 1e-9, `layer ${i} sloppy offset ${step}`);
    const turn = Math.abs(angDiff(done.rots[i - 1], done.rots[i])) * 180 / Math.PI;
    assert.ok(turn >= 5 - 1e-9 && turn <= 12 + 1e-9, `layer ${i} sloppy rotation ${turn}`);
  }
  assert.equal(bot.event?.type, 'repair-stack-complete');
  assert.equal(sorterHits.size, 2, 'each damaged layer is tagged sorter-repaired, banner fires once at job end');
  assert.equal(bot.lastJobType, 'repair');
  assert.ok(!done.sorterToken && !done.sorterSorted, 'tokens released, sloppy stack not marked sorted');
}

// No job for undamaged, wide, barrel, lone or off-centre stacks. (Open top
// is eligible now: buffer slot, fed and collected last — tested below.)
{
  const variants = [
    repairStack([0, 1]),
    repairStack([0], { 0: 3 }),
    Object.assign(repairStack([0, 1], { 0: 3 }), { x: 16.6 }),
  ];
  const wide = repairStack([0, 1], { 0: 3 }); wide.pen[1].wide = true; variants.push(wide);
  const barrel = repairStack([6, 6], { 0: 3 });
  barrel.pen[0].barrelPart = 'base'; barrel.pen[1].barrelPart = 'top';
  barrel.pen[0].barrelId = barrel.pen[1].barrelId = 'barrel:repair';
  variants.push(barrel);
  for (const stack of variants) {
    const game = repairWorld(), bot = game.sorterBot;
    game.stacks = [stack];
    for (let i = 0; i < 30; i++) { game.clock += 0.1; stepSorterBot(game, 0.1); }
    assert.ok(!bot.jobs.some((job) => job.kind === 'repair-stack'),
      `no repair-stack job for ${JSON.stringify(stack.layers)}`);
  }
}

// Open top at any height (feedback cd448451e438b65a: open top was the sole
// rejection): the open layer is buffered aside, fed and collected last,
// order and open top preserved, beacon amber while eligible.
for (const [layers, crash] of [[[0, 1, 2], { 2: 3 }], [[0, 1, 2, 3], { 0: 2 }],
  [[0, 1, 2, 3, 4], { 1: 2, 4: 3 }]]) {
  const game = repairWorld(), bot = game.sorterBot;
  const stack = repairStack(layers, crash);
  stack.pen.at(-1).open = true;
  game.stacks = [stack];
  assert.equal(repairBeaconState(game), 'amber',
    `open-top ${layers.length}-stack is eligible: beacon amber`);
  let buffered = false;
  for (let i = 0; i < 4000 && (i < 10 || bot.jobs.length); i++) {
    update(game, {}, 0.1);
    const job = bot.jobs.find((item) => item.kind === 'repair-stack');
    if (job?.slots[2]?.token) {
      buffered = true;
      assert.equal(job.slots.length, 3, 'separate buffer slot planned');
      assert.ok(Math.abs(Math.hypot(job.slots[2].x - job.plan.center.x,
        job.slots[2].y - job.plan.center.y) - SORTER_FAN_RADIUS) < 1e-9,
        'buffer slot on the fan circle');
      const held = game.stacks.find((st) => st.sorterToken === job.slots[2].token);
      if (held) assert.ok(held.pen.at(-1).open && held.layers.length === 1,
        'buffer holds the lone open layer, nothing stacked into it');
    }
  }
  assert.ok(buffered, `open layer was buffered (${layers.length} layers)`);
  assert.equal(bot.jobs.length, 0, 'open-top repair job finishes');
  assert.equal(game.stacks.length, 1, 'one stack remains');
  const done = game.stacks[0];
  assert.deepEqual(done.layers, layers, 'layer order preserved, open layer last');
  assert.ok(done.pen.at(-1).open, 'open top still on top');
  assert.ok(done.pen.every((pen) => !(pen.crash > 0)), 'every layer repaired, open included');
  assert.ok(Math.hypot(done.x - 16, done.y - 12) < 0.01, 'stack returns to the turntable');
  assert.ok(!done.sorterToken, 'tokens released');
  assert.equal(bot.event?.type, 'repair-stack-complete');
}
// Stealing the buffered open layer aborts cleanly: tokens released, the
// rest of the split stack preserved as the player's mess.
{
  const game = repairWorld(), bot = game.sorterBot;
  const stack = repairStack([0, 1, 2], { 0: 5 });
  stack.pen.at(-1).open = true;
  game.stacks = [stack];
  assert.ok(advance(game, () => bot.jobs[0]?.slots[2]?.token, 1000), 'open layer buffered');
  const job = bot.jobs[0];
  const held = game.stacks.find((st) => st.sorterToken === job.slots[2].token);
  game.stacks.splice(game.stacks.indexOf(held), 1); // stolen
  assert.ok(advance(game, () => !bot.jobs.includes(job), 200), 'job aborts');
  assert.ok(game.stacks.every((st) => !st.sorterToken), 'tokens released after buffer theft');
}

// Repair-stack outranks a refill, and preempts a sorting job in progress.
{
  const game = repairWorld(), bot = game.sorterBot;
  const pad = { id: 'pad:0', x: 24, y: 12 };
  const barrel = {
    x: 24, y: 12, layers: [6, 6], rots: [0, 0], offs: [{ x: 0, y: 0 }, { x: 0, y: 0 }], a: 0,
    pen: [{ crash: 0, sq: 0, barrelPart: 'base', barrelId: 'barrel:prio2', oilDropped: 40, oilFraction: 0 },
      { crash: 0, sq: 0, barrelPart: 'top', barrelId: 'barrel:prio2' }],
  };
  game.sorterPads = [pad];
  game.stacks = [barrel, repairStack([0, 1], { 1: 2 })];
  assert.ok(advance(game, () => bot.jobs.length >= 2, 200));
  assert.equal(bot.jobs[0].kind, 'repair-stack', 'the repair-stack queues before the refill');
  assert.ok(advance(game, () => bot.active === bot.jobs[0].id, 200),
    'and the sorter takes it before refilling');
}
{
  const game = repairWorld(), bot = game.sorterBot;
  const pad = { id: 'pad:0', x: 24, y: 12 };
  const mixedStack = box(24, 12, [0, 1, 0]);
  mixedStack.rots.fill(0); mixedStack.offs = mixedStack.layers.map(() => ({ x: 0, y: 0 }));
  game.sorterPads = [pad]; game.stacks = [mixedStack];
  assert.ok(advance(game, () => bot.active && bot.jobs[0]?.kind !== 'repair-stack', 500),
    'sorting starts first');
  game.stacks.push(repairStack([2, 3], { 0: 2 }));
  assert.ok(advance(game, () => bot.jobs.find((job) => job.id === bot.active)?.kind === 'repair-stack', 1000),
    'a repair stack preempts the sorting job');
  assert.ok(bot.jobs.some((job) => job.kind !== 'repair-stack'), 'the sorting job stays queued to resume');
}

// Stealing part of the split stack aborts the job and releases its tokens.
{
  const game = repairWorld(), bot = game.sorterBot;
  game.stacks = [repairStack([0, 1, 2], { 0: 5 })];
  assert.ok(advance(game, () => bot.jobs[0]?.slots[0].token, 1000), 'the queue slot fills');
  const job = bot.jobs[0];
  const queued = game.stacks.find((s) => s.sorterToken === job.slots[0].token);
  game.stacks.splice(game.stacks.indexOf(queued), 1); // stolen
  assert.ok(advance(game, () => !bot.jobs.includes(job), 100), 'the job aborts');
  assert.ok(game.stacks.every((s) => !s.sorterToken), 'tokens are released');
}

// Mast beacon: amber while the sorter has the repair-stack job, red when a
// candidate stack is blocked for want of a holding-spot plan, off otherwise.
{
  const game = repairWorld(), bot = game.sorterBot;
  assert.equal(repairBeaconState(game), null, 'no candidate, beacon dark');
  game.stacks = [repairStack([0, 1], { 0: 2 })];
  assert.ok(advance(game, () => bot.jobs.some((job) => job.kind === 'repair-stack'), 100),
    'the job queues');
  assert.equal(repairBeaconState(game), 'amber', 'queued/active repair job lights amber');
  assert.ok(!bot.repairBlocked, 'not blocked while the job runs');
}
{
  const game = repairWorld(), bot = game.sorterBot;
  // Walls on every side leave no fan orientation clear for the slots.
  game.walls.push(
    { x: 14.4, y: 10.6, w: 3.2, h: 0.3 }, { x: 14.4, y: 13.1, w: 3.2, h: 0.3 },
    { x: 14.4, y: 10.6, w: 0.3, h: 2.8 }, { x: 17.3, y: 10.6, w: 0.3, h: 2.8 });
  game.stacks = [repairStack([0, 1], { 0: 2 })];
  for (let i = 0; i < 30; i++) { game.clock += 0.1; stepSorterBot(game, 0.1); }
  assert.ok(!bot.jobs.some((job) => job.kind === 'repair-stack'), 'no plan fits, no job');
  assert.equal(repairBeaconState(game), 'red', 'blocked candidate blinks red');
  game.stacks = [];
  assert.equal(repairBeaconState(game), null, 'candidate gone, beacon dark again');
}


// Repair beacon state table: green single done, blue manual flash/breathe,
// amber sorter, red stack the sorter will not touch, dark empty pad.
// Rhythms differ, not only colours (red/green must not read the same).
{
  const game = repairWorld(), bot = game.sorterBot;
  const set = (stack, truckAt = [1, 1]) => {
    game.stacks = stack ? [stack] : []; bot.jobs = []; bot.repairBlocked = false;
    delete bot.repairAbandoned; game.repair.on = false;
    Object.assign(game.fl, { x: truckAt[0], y: truckAt[1], a: 0 });
    if (game.trucks?.[0]) Object.assign(game.trucks[0].fl, { x: truckAt[0], y: truckAt[1], a: 0 });
  };
  set(null); assert.equal(repairBeaconState(game), null, 'empty pad dark');
  set(repairStack([0])); assert.equal(repairBeaconState(game), 'green', 'undamaged single green');
  set(repairStack([0], { 0: 3 })); assert.equal(repairBeaconState(game), 'blue-flash', 'manual repairing blue flash');
  set(repairStack([0], { 0: 3 }), [14.8, 12]); assert.equal(repairBeaconState(game), 'blue-breathe', 'truck near pauses: blue breathe');
  set(repairStack([0])); game.repair.on = true;
  assert.equal(repairBeaconState(game), 'blue-flash', 'settling spin stays blue until it stops');
  const barrel = repairStack([6, 6]);
  barrel.pen[0].barrelPart = 'base'; barrel.pen[1].barrelPart = 'top';
  barrel.pen[0].barrelId = barrel.pen[1].barrelId = 'barrel:beacon';
  set(barrel); assert.equal(repairBeaconState(game), 'green', 'barrel pair counts as a single box');
  barrel.pen[0].crash = 2; set(barrel);
  assert.equal(repairBeaconState(game), 'blue-flash', 'damaged barrel pair manual blue');
  const wide = repairStack([0]); wide.pen[0].wide = true;
  set(wide); assert.equal(repairBeaconState(game), 'green', 'undamaged wide green');
  wide.pen[0].crash = 3; set(wide);
  assert.equal(repairBeaconState(game), 'red', 'damaged wide unrepairable red');
  set(repairStack([0, 1])); assert.equal(repairBeaconState(game), 'red', 'undamaged stack red, sorter will not touch it');
  const open = repairStack([0, 1], { 0: 2 }); open.pen[1].open = true;
  set(open); assert.equal(repairBeaconState(game), 'amber', 'open-top stack eligible: amber, buffer slot');
  const tipped = repairStack([0, 1], { 0: 2 }); tipped.pen[1].tip = 1;
  set(tipped); assert.equal(repairBeaconState(game), 'red', 'ineligible damaged stack red');
  set(repairStack([0, 1], { 0: 2 })); assert.equal(repairBeaconState(game), 'amber', 'eligible candidate amber before scan');
  bot.repairBlocked = true;
  assert.equal(repairBeaconState(game), 'red', 'statically blocked candidate red');
  // Patterns: green/blue-breathe sine, blue-flash hard, red double-beat, amber wedge.
  assert.ok(repairBeaconGlow('green', 0.5).intensity > repairBeaconGlow('green', 1.5).intensity, 'green breathes');
  assert.equal(repairBeaconGlow('blue-flash', 0).intensity, 1);
  assert.ok(repairBeaconGlow('blue-flash', 0.5).intensity < 0.2, 'blue flash is hard on/off');
  const red = [0.1, 0.28, 0.45, 0.9].map((t) => repairBeaconGlow('red', t).intensity);
  assert.ok(red[0] > red[1] && red[2] > red[1] && red[2] > red[3], 'red double-beats');
  assert.equal(repairBeaconGlow('amber', 0).wedge, true, 'amber rotates');
  assert.equal(repairBeaconGlow('blue-flash', 0).wedge, true, 'manual repair counter-rotates');
  assert.equal(repairBeaconGlow('blue-breathe', 0).wedge, false, 'paused repair does not rotate');
  assert.equal(repairBeaconGlow('green', 0).wedge, false, 'done does not rotate');
  assert.equal(repairBeaconGlow('red', 0.1).wedge, false, 'red does not rotate');
}

// Dynamic blocker: a bot standing on the pad does not stop the job
// queueing; the sorter comes over, chases it, beacon amber throughout.
{
  const game = repairWorld(), bot = game.sorterBot;
  game.stacks = [repairStack([0, 1], { 0: 2 })];
  game.bot = { x: 16, y: 12, a: 0, show: 1, state: 'loiter', path: [] };
  assert.ok(advance(game, () => bot.jobs.some((job) => job.kind === 'repair-stack'), 100),
    'job queues despite the bot on the pad');
  assert.equal(repairBeaconState(game), 'amber', 'dynamic blocker amber, not red');
  assert.ok(advance(game, () => game.bot.yelledUntil > game.clock, 200), 'sorter chases the blocking bot');
  const startX = bot.x;
  advance(game, () => Math.hypot(bot.x - 16, bot.y - 12) < 4, 600);
  assert.ok(bot.x > startX + 2, 'sorter travels to the station to wait/chase');
  assert.equal(repairBeaconState(game), 'amber', 'still amber while waiting forever');
}

// Static blocker mid-job: sorter abandons after the grace second, cargo
// is preserved, tokens released, lone box on the pad is manual again,
// and it does not immediately requeue into the same mess.
{
  const game = repairWorld(), bot = game.sorterBot;
  game.stacks = [repairStack([0, 1, 2], { 0: 5 })];
  assert.ok(advance(game, () => bot.jobs[0]?.stage === 'wait', 2000), 'stack stripped to the lone bottom box first');
  const job = bot.jobs[0];
  const blocker = box(job.slots[1].x, job.slots[1].y, [3]);
  game.stacks.push(blocker);
  const layers = total(game);
  assert.equal(repairBeaconState(game), 'red', 'static blocker mid-job reads red');
  assert.ok(advance(game, () => !bot.jobs.includes(job), 300), 'sorter leaves the job');
  assert.equal(total(game), layers, 'no cargo lost or duplicated in the mess');
  assert.ok(game.stacks.every((s) => !s.sorterToken), 'tokens released');
  assert.ok(bot.events.some((e) => e.type === 'repair-obstructed'), 'abandonment is recorded');
  assert.equal(repairBeaconState(game), 'blue-flash', 'lone damaged box left on pad is manual');
  advance(game, () => false, 50);
  assert.ok(!bot.jobs.some((item) => item.kind === 'repair-stack'), 'no immediate requeue');
}
