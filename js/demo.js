import { newGame, update, wonkyStack, zoneDone } from './game.js';
import { FL, maxSteerFor } from './forklift.js';
import { rectPoly } from './geom.js';
import { makeBot, makeInspector, makeConeBot, makeTapeBot, zoneMarkKey, ensureBotSerials } from './bot.js';

const ROOM = { w: 32, h: 24 };
const SOURCE = { x: 26, y: 3 };
const START_X = 12;
const STEP = 1 / 120;
const SPEED = 2.4;
const APPROACH_CENTER = { x: 12, y: 9 };
const APPROACH_RADIUS = 6;

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

// The open floor lets the driver roam; the work lane provides aligned pallet approaches.
export function createDemo(random = Math.random) {
  const g = newGame(1, 0, true);
  const wall = (x, y, w, h) => ({ x, y, w, h, poly: rectPoly(x + w / 2, y + h / 2, w / 2, h / 2) });
  g.w = ROOM.w;
  g.h = ROOM.h;
  g.walls = [wall(-3, -3, ROOM.w + 6, 3), wall(-3, ROOM.h, ROOM.w + 6, 3), wall(-3, 0, 3, ROOM.h), wall(ROOM.w, 0, 3, ROOM.h)];
  g.pillars = [];
  g.charger = null;
  g.bays = [];
  g.doors = [];
  g.repair = null;
  g.areas = [{ x: 22, y: 19, w: 7, h: 2, color: 1 }];
  g.zones = [
    { ...SOURCE, color: 0, count: 2, hx: 0.5, hy: 0.5 },
    { x: 25, y: 9, color: 2, count: 1, hx: 0.5, hy: 0.5 },
    { x: 25, y: 15, color: 3, count: 3, hx: 0.5, hy: 0.5 },
    { x: 4, y: 3, color: 4, count: 1, hx: 0.5, hy: 0.5 },
    { x: 23, y: 20, color: 1, count: 1, hx: 0.5, hy: 0.5 },
    { x: 27, y: 20, color: 1, count: 1, hx: 0.5, hy: 0.5 },
  ];
  g.stacks = [
    { ...SOURCE, layers: [0, 0] },
    { x: 25, y: 9, layers: [2] },
    { x: 25, y: 15, layers: [3, 3, 3] },
    { x: 23, y: 20, layers: [1] },
    { x: 27, y: 20, layers: [1] },
  ].map((s) => {
    const stack = wonkyStack(s);
    stack.rots.fill(0);
    stack.offs.forEach((o) => { o.x = 0; o.y = 0; });
    stack.a = 0;
    return stack;
  });
  g.parking = { x: 2, y: 22, a: 0 };
  g.start = { x: START_X, y: SOURCE.y, a: 0 };
  Object.assign(g.fl, { ...g.start, speed: 0, steer: 0 });
  g.hatch = { x: 21, y: 0, nx: 0, ny: 1, a: Math.PI / 2 };
  g.bot = makeBot(g);
  g.inspector = makeInspector(g);
  g.coneBot = makeConeBot(g);
  g.tapeBot = makeTapeBot(g);
  g.fixBot = null;
  g.sorterBot = null;
  g.sorterPads = [];
  delete g.botSerialNext;
  ensureBotSerials(g, 1);

  let phase = 'roam', acc = 0, roamUntil = 0, target = null, targetUntil = 0;
  let roamAngle = null, roamWinding = 0, roamMin = 0, roamMax = 0;
  let stageX = 20, readyUntil = 0, recoverUntil = 0, phaseSince = 0, previousPhase = phase;
  let approachProgress = null, approachAngle = 0;
  let job = null;
  const selectedJobs = new Set();

  function availableJobs() {
    return g.zones.slice(0, 3).filter((z) => {
      const key = `stack:${zoneMarkKey(z)}:`;
      return zoneDone(g, z) && new Set(g.cones.filter((c) => c.goalId?.startsWith(key) && !c.retire).map((c) => c.goalId)).size >= 4;
    });
  }

  function advance() {
    const f = g.fl;
    if (phase !== previousPhase) { previousPhase = phase; phaseSince = g.clock; }
    let input = {};
    if (phase === 'roam') {
      if (!roamUntil) roamUntil = g.clock + 17 + random() * 8;
      if (!target || g.clock >= targetUntil || Math.hypot(target.x - f.x, target.y - f.y) < 3) {
        target = { x: 5 + random() * 13, y: 4 + random() * 13 };
        targetUntil = g.clock + 5;
      }
      const desired = Math.atan2(target.y - f.y, target.x - f.x);
      const error = Math.atan2(Math.sin(desired - f.a), Math.cos(desired - f.a));
      input = { thr: 1, str: clamp(error * 1.8, -1, 1) };
      const angle = Math.atan2(f.y - APPROACH_CENTER.y, f.x - APPROACH_CENTER.x);
      if (roamAngle != null) roamWinding += Math.atan2(Math.sin(angle - roamAngle), Math.cos(angle - roamAngle));
      roamAngle = angle;
      roamMin = Math.min(roamMin, roamWinding); roamMax = Math.max(roamMax, roamWinding);
      if (g.clock >= roamUntil && (roamMax - roamMin >= 2 * Math.PI || g.clock >= roamUntil + 20)) {
        const jobs = availableJobs();
        if (jobs.length) {
          let choices = jobs.filter((z) => !selectedJobs.has(z));
          if (!choices.length) { selectedJobs.clear(); choices = jobs; }
          job = choices[Math.floor(random() * choices.length)];
          selectedJobs.add(job);
          roamUntil = 0; target = null; approachProgress = null; phase = 'approach';
        } else roamUntil = g.clock + 5;
        roamAngle = null; roamWinding = 0; roamMin = 0; roamMax = 0;
      }
    } else if (phase === 'approach') {
      const side = job.y <= 9 ? 1 : -1;
      const center = { x: APPROACH_CENTER.x, y: job.y + side * APPROACH_RADIUS };
      const angle = Math.atan2(side * (f.y - center.y), f.x - center.x);
      if (approachProgress == null) {
        approachProgress = (angle + Math.PI / 2 + 2 * Math.PI) % (2 * Math.PI);
        if (approachProgress > 2 * Math.PI - 0.5) approachProgress -= 2 * Math.PI;
      }
      else approachProgress += Math.atan2(Math.sin(angle - approachAngle), Math.cos(angle - approachAngle));
      approachAngle = angle;
      const targetAngle = Math.min(2 * Math.PI, approachProgress + 0.3) - Math.PI / 2;
      const p = approachProgress < 2 * Math.PI - 0.25
        ? { x: center.x + APPROACH_RADIUS * Math.cos(targetAngle), y: center.y + side * APPROACH_RADIUS * Math.sin(targetAngle) }
        : { x: job.x - 3, y: job.y };
      const desired = Math.atan2(p.y - f.y, p.x - f.x);
      const error = Math.atan2(Math.sin(desired - f.a), Math.cos(desired - f.a));
      const steering = Math.atan(2 * FL.L * Math.sin(error) / Math.max(1, Math.hypot(p.x - f.x, p.y - f.y)));
      const speed = 2.2;
      input = { thr: clamp((speed - f.speed) * 1.2 + speed * 0.03, -1, 1),
        str: clamp(steering / maxSteerFor(f.speed), -1, 1) };
      if (approachProgress >= 2 * Math.PI - 0.05 && f.x > 12 && Math.abs(f.y - job.y) < 0.3 && Math.abs(Math.sin(f.a)) < 0.25) {
        readyUntil = g.clock + 15;
        phase = 'ready';
      }
    } else if (phase === 'ready') {
      input.brake = true;
      if (availableJobs().includes(job)) {
        stageX = 19.5 + random();
        phase = 'source';
      } else if (g.clock >= readyUntil) phase = 'roam';
    } else if (['source', 'stage', 'clearStage', 'retrieve', 'return', 'clearSource'].includes(phase)) {
      const stack = g.stacks.find((s) => s.layers.length === job.count && s.layers.every((color) => color === job.color) && Math.abs(s.y - job.y) < 0.5);
      const destination = phase === 'source' || phase === 'retrieve' ? stack?.x - FL.carryX
        : phase === 'stage' ? stageX - FL.carryX - (g.carriedOffs?.[0]?.x || 0)
          : phase === 'return' ? job.x - FL.carryX - (g.carriedOffs?.[0]?.x || 0) : START_X;
      const d = destination - f.x;
      if (!Number.isFinite(destination)) phase = 'roam';
      else if (Math.abs(d) < 0.025 && Math.abs(f.speed) < 0.05) {
        phase = { source: 'liftSource', stage: 'lowerStage', clearStage: 'floorStage', retrieve: 'liftStage', return: 'lowerSource', clearSource: 'floorSource' }[phase];
      }
      else {
        const dir = Math.sign(d);
        const speed = dir * Math.min(SPEED, Math.sqrt(2 * 2.2 * Math.abs(d)));
        input.thr = clamp((speed - f.speed) * 1.5 + speed * 0.03, -1, 1);
        const heading = Math.atan2(Math.sin(f.a), Math.cos(f.a));
        input.str = clamp(-0.45 * (f.y - job.y) - heading * dir, -0.4, 0.4);
      }
    } else if (phase === 'liftSource' || phase === 'liftStage') {
      if (g.carried && g.hy >= 0.35) phase = phase === 'liftSource' ? 'stage' : 'return';
      else if (!g.carried && (g.hy >= 0.6 || g.clock - phaseSince > 3)) {
        recoverUntil = g.clock + 2;
        phase = 'recoverBack';
      }
      else input.forkUp = true;
    } else if (phase === 'lowerStage' || phase === 'lowerSource') {
      if (!g.carried) phase = phase === 'lowerStage' ? 'clearStage' : 'clearSource';
      else input.forkDown = true;
    } else if (phase === 'floorStage' || phase === 'floorSource') {
      if (g.hy <= 0.001) phase = phase === 'floorStage' ? 'retrieve' : 'roam';
      else input.forkDown = true;
    } else if (phase === 'recoverBack') {
      if (g.clock >= recoverUntil) phase = 'recoverFloor';
      else input.thr = -0.5;
    } else if (phase === 'recoverFloor') {
      if (g.hy <= 0.001) phase = 'roam';
      else input.forkDown = true;
    }
    if ((phase === 'approach' && g.clock - phaseSince > 30) ||
        (['source', 'stage', 'clearStage', 'retrieve', 'return', 'clearSource', 'lowerStage', 'lowerSource', 'floorStage', 'floorSource', 'recoverFloor'].includes(phase) && g.clock - phaseSince > 20)) {
      recoverUntil = g.clock + 2;
      phase = 'recoverBack';
      input = {};
    }
    update(g, input, STEP);
  }

  function step(dt) {
    acc += dt;
    while (acc >= STEP) {
      advance();
      acc -= STEP;
    }
  }
  return { g, step };
}
