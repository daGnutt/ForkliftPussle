import { repairable } from '../repair.js';
import { SPEED, turnTo, botHome, beaconState, beaconPartStyle } from './common.js';
import { buildGrid, plan, pathLength, REPLAN, KEEP_ROUTE, blockedAhead, followPath, pushOut, watchStuck, skipped } from './nav.js';
import { stepHead, settle, beaconPulse } from './state.js';
import { capturePhotoScene } from '../photo-scene.js';
import { BOX_H, PAL } from '../geom.js';
import { addBotShape } from './mesh.js';

// The inspection bot: photographs every completed drop point once (`seen` holds the keys of inspected zones).
export function makeInspector(g) {
  if (!g.hatch) return null;
  const home = botHome(g.hatch);
  return { x: home.x, y: home.y, a: g.hatch.a, show: 0, mode: 'hidden', shooting: 0, flash: 0, roll: 0, state: 'loiter', task: null, path: [], repath: 0, seen: [] };
}

export function inspectorBotShape(bot, boxH, pal, beacon = null, lit = true) {
  if (!bot || bot.show <= 0) return null;
  const sc = scanBeam(bot);
  const face = bot.a + Math.PI / 2;
  const spin = -(bot.roll || 0);
  const wheels = [];
  const cuboids = [
    [0, 0, 0.24, 0.2, 0.1, 0.45, '#f6f6f4'],
    [0.2, 0, 0.05, 0.18, 0.16, 0.4, '#111317'],
  ];
  const [color, emissive] = beaconPartStyle(beacon, lit);
  cuboids.push([-0.08, 0, 0.045, 0.06, 0.45, 0.51, color, emissive, 'beacon']);

  for (const v of [-0.25, 0.25]) {
    wheels.push([0, v, 0.12, 0.12, 0.05, '#1d2024', 12, spin]);
    const zc = 0.12 + 0.075 * Math.sin(spin);
    cuboids.push([
      0.075 * Math.cos(spin),
      v + Math.sign(v) * 0.052,
      0.02,
      0.003,
      zc - 0.02,
      zc + 0.02,
      '#8a929a',
    ]);
  }

  for (const v of [-0.085, 0.085]) {
    wheels.push([0.255, v, 0.3, 0.055, 0.004, '#ffffff', 14, 0, face]);
    wheels.push([0.257, v, 0.3, 0.04, 0.004, '#111317', 14, 0, face]);
  }

  const lensColor = sc ? '#ff3b3b' : bot.state === 'flee' ? '#ff6a4a' : '#2a3a52';
  wheels.push([0.26, 0, 0.24, 0.03, 0.006, lensColor, 12, 0, face]);

  let scan = null;
  if (sc) {
    const unitH = boxH + pal;
    const lens = [sc.lens.x, sc.lens.y, 0.24];
    const to = [sc.sx, sc.sy, 0.05 + sc.z * unitH];
    const cx = sc.aim.x + sc.fx * sc.sheet;
    const cy = sc.aim.y + sc.fy * sc.sheet;
    const top = sc.h * unitH;
    const edge = [-sc.fy * 0.6, sc.fx * 0.6];
    scan = { lens, to, cx, cy, top, edge };
  }

  return { cuboids, wheels, scan };
}

export function addInspectorMeshes(om, tm, g) {
  const b = g.inspector;
  if (!b || !g.hatch) return;
  const shape = inspectorBotShape(b, BOX_H, PAL, beaconState(b), beaconPulse(g));
  if (!shape) return;
  addBotShape(om, b, g.hatch, shape);
  const sc = shape.scan;
  if (!sc) return;
  const [lx, ly, lz] = sc.lens, [tx, ty, tz] = sc.to, w = 0.012;
  const dx = tx - lx, dy = ty - ly, d = Math.hypot(dx, dy) || 1, px = -dy / d * w, py = dx / d * w;
  for (const [ox, oy, oz] of [[px, py, 0], [0, 0, w]]) {
    om.quad([lx - ox, ly - oy, lz - oz], [lx + ox, ly + oy, lz + oz], [tx + ox, ty + oy, tz + oz], [tx - ox, ty - oy, tz - oz], [0, 0, 0], [1, 48 / 255, 48 / 255, 1]);
  }
  om.disc(tx, ty, tz, 0.03, '#ff6060', 8);
  tm.quad([sc.cx + sc.edge[0], sc.cy + sc.edge[1], 0], [sc.cx - sc.edge[0], sc.cy - sc.edge[1], 0],
    [sc.cx - sc.edge[0], sc.cy - sc.edge[1], sc.top], [sc.cx + sc.edge[0], sc.cy + sc.edge[1], sc.top], [0, 0, 0], [1, 0.2, 0.2, 0.28]);
  om.quad([sc.cx + sc.edge[0], sc.cy + sc.edge[1], sc.top], [sc.cx - sc.edge[0], sc.cy - sc.edge[1], sc.top],
    [sc.cx - sc.edge[0], sc.cy - sc.edge[1], sc.top + 0.015], [sc.cx + sc.edge[0], sc.cy + sc.edge[1], sc.top + 0.015], [0, 0, 0], [1, 0.35, 0.35, 1]);
}
// ---- Inspection bot ----
export const CORNER_WEIGHT = 12, PHOTO_DIST = 1.4, BOX_SECS = 1.2, FLASH_SECS = 0.35;
// Laser scan of the stack being inspected, or null: `lens` the beam's origin (in front of the bot), `aim` the stack, `h` its height in boxes,
// `u` scan progress 0..1, `sx, sy` the beam's current target on the floor, `z` its height in boxes (0..h) and `sheet` the offset of the scan sheet.
export function scanBeam(b) {
  if (!b || !b.aim || b.show <= 0 || b.shooting <= 0) return null;
  const n = Math.max(1, b.aim.h), u = Math.min(1, b.shooting / (n * BOX_SECS)), dx = b.aim.x - b.x, dy = b.aim.y - b.y, d = Math.hypot(dx, dy) || 1;
  // the scan climbs one box at a time (w 0..1 within box i), bottom to top
  const i = Math.min(n - 1, Math.floor(b.shooting / BOX_SECS)), w = Math.min(1, b.shooting / BOX_SECS - i);
  const fx = dx / d, fy = dy / d, sw = 0.5 * Math.sin(w * Math.PI * 2), depth = 0.45 * Math.sin(w * Math.PI);
  return {
    lens: { x: b.x + Math.cos(b.a) * 0.3, y: b.y + Math.sin(b.a) * 0.3 }, aim: b.aim, h: b.aim.h, u, fx, fy,
    sx: b.aim.x - fy * sw + fx * depth, sy: b.aim.y + fx * sw + fy * depth, z: i + 0.5 + 0.35 * Math.sin(w * Math.PI * 2), sheet: depth,
  };
}

// Fingerprint of a floor stack's exact arrangement: any nudge changes it.
export const stackSig = (s) => (s ? [s.x, s.y, ...s.layers, ...(s.rots || []), ...(s.offs || []).flatMap((o) => [o.x, o.y])].map((v) => (typeof v === 'number' ? Math.round(v * 1000) : v)).join(',') : '');

export const zoneKey = (z) => `${z.x},${z.y},${z.color}`;

export function currentInspection(g, z, stack) {
  const bot = g.inspector, key = zoneKey(z), photo = bot?.photos?.[key];
  if (!stack || stack.touched || !bot?.seen?.includes(key) || bot.sigs?.[key] !== stackSig(stack)
      || typeof photo?.ok !== 'boolean' || (g.hard && photo.pens?.[0]?.shift === undefined)) return null;
  return photo;
}

// Completed drop points that have not been photographed yet.
export function pendingZones(g, done, stackAt = (z) => g.stacks.find((s) => Math.hypot(s.x - z.x, s.y - z.y) < 0.5)) {
  const insp = g.inspector;
  if (!insp) return [];
  const doneKeys = new Set(done.map(zoneKey));
  // a stack that was touched since its photo (nudged, straightened, re-placed) is inspected again
  const changed = new Set(done.filter((z) => {
    const key = zoneKey(z), q = stackAt(z);
    const photo = insp.photos?.[key];
    const outdated = insp.seen.includes(key) && (typeof photo?.ok !== 'boolean' || (g.hard && photo.pens?.[0]?.shift === undefined));
    if (outdated) for (const p of q?.pen || []) delete p.inspected;
    return outdated || q?.touched || insp.sigs?.[key] !== stackSig(q);
  }).map(zoneKey));
  insp.seen = insp.seen.filter((k) => doneKeys.has(k) && !changed.has(k)); // a drop point that was undone is inspected again once it is completed anew
  if (insp.photos) for (const k of Object.keys(insp.photos)) if (!insp.seen.includes(k)) delete insp.photos[k];
  return done.filter((z) => !insp.seen.includes(zoneKey(z)));
}

export const WHEEL_R = 0.12;

// The snapshot of stack `st` that the photo popup draws (js/photo.js): `ok` is the verdict, `view` the angle it is seen from and `dist` the distance. Also used to fake a picture at the end of a level.
export const makePhoto = (st, ok, view, dist, n, t, zone) => ({
  n, t, ok, layers: st ? [...st.layers] : [], rots: st?.rots ? [...st.rots] : [], offs: st?.offs ? st.offs.map((o) => ({ ...o })) : [],
  pens: st?.pen ? st.pen.map((q, i) => {
    const pen = { barrelPart: q?.barrelPart, wide: !!q?.wide, crash: q?.crash || 0, sq: q?.sq || 0, shift: q?.shift, tape: q?.tape || 0 };
    if (zone && q?.shift > 0) {
      const dx = st.x + (st.offs?.[i]?.x || 0) - zone.x, dy = st.y + (st.offs?.[i]?.y || 0) - zone.y;
      const a = st.rots?.[i] ?? st.a ?? 0, c = Math.cos(a), s = Math.sin(a);
      pen.shiftLengthwise = Math.abs(dx * c + dy * s) > 0.001;
      pen.shiftSidewise = Math.abs(-dx * s + dy * c) > 0.001;
    }
    return pen;
  }) : [], view, dist,
});

// Has the stack in the observer's last picture (`photo.at`, `photo.sig`) been touched, changed or taken away since?
export function photoTampered(g) {
  const p = g.photo;
  if (!p?.at) return false;
  const q = g.stacks.find((o) => Math.hypot(o.x - p.at.x, o.y - p.at.y) < 0.5);
  return !q || q.touched || stackSig(q) !== p.sig;
}

// Steps the inspector and turns its wheels (`roll`, radians) by the distance it drove.
export function stepInspector(g, dt, done, stackAt, wonky) {
  const bot = g.inspector;
  if (!bot) return;
  const x = bot.x, y = bot.y;
  if (g.photo && (photoTampered(g) || (g.hard && g.photo.pens?.[0]?.shift === undefined))) g.photo = null;
  inspectorStep(g, dt, done, stackAt, wonky);
  bot.roll = ((bot.roll || 0) + ((bot.x - x) * Math.cos(bot.a) + (bot.y - y) * Math.sin(bot.a)) / WHEEL_R) % (Math.PI * 2);
}

// Inspector targeting: commit to the nearest reachable pending drop point and its viewing position.
export function inspectorStep(g, dt, done, stackAt, wonky) {
  const bot = g.inspector;
  if (!bot || !g.hatch) return;
  if (!bot.task) { bot.target = null; bot.shooting = 0; }
  bot.flash = Math.max(0, bot.flash - dt / FLASH_SECS);
  bot.goal = null;
  let todo = [];
  if (!bot.task && bot.state !== 'flee') todo = pendingZones(g, done, stackAt).filter((z) => !skipped(g, bot, zoneKey(z)));
  if (stepHead(g, bot, dt, !!bot.task || todo.length > 0)) return;
  if (!bot.task && bot.repath <= 0) {
    const grid = todo.length ? buildGrid(g, 0.45, false, bot) : null;
    let best = null;
    for (const z of todo) {
      const st = g.stacks.find((q) => Math.hypot(q.x - z.x, q.y - z.y) < 0.5), turn = (st?.rots?.[0] ?? st?.a ?? 0) + Math.PI / 4;
      // the inspector prefers a spot diagonal to the stack (at a corner), so its photo shows two sides of it
      const corner = (x, y) => (st ? Math.abs(Math.atan2(Math.sin(2 * (Math.atan2(y - z.y, x - z.x) - turn)), Math.cos(2 * (Math.atan2(y - z.y, x - z.x) - turn)))) / 2 * CORNER_WEIGHT : 0);
      const path = plan(grid, bot, 80, (x, y, c) => Math.abs(Math.hypot(x - z.x, y - z.y) - PHOTO_DIST) * 10 + corner(x, y) + c * 0.02);
      const end = path.length ? path[path.length - 1] : bot;
      if (Math.hypot(end.x - z.x, end.y - z.y) >= PHOTO_DIST + 0.45) continue; // unreachable
      const len = pathLength(bot, path);
      if (!best || len < best.len) best = { z, path, len };
    }
    if (best) {
      const end = best.path.at(-1) || bot;
      bot.task = { type: 'inspect', key: zoneKey(best.z), id: zoneKey(best.z),
        target: { x: best.z.x, y: best.z.y, color: best.z.color },
        goal: { x: end.x, y: end.y } };
      bot.target = bot.task.key; bot.planKey = bot.task.key; bot.path = best.path; bot.shooting = 0;
    }
    bot.repath = best ? KEEP_ROUTE : REPLAN;
  }
  const task = bot.task;
  if (!task) { settle(g, bot, false, false); return; }
  bot.goal = { ...task.goal };
  if (blockedAhead(g, bot)) bot.repath = 0;
  if (bot.repath <= 0) {
    bot.path = plan(buildGrid(g, 0.45, false, bot), bot, 80,
      (x, y, c) => Math.hypot(x - task.goal.x, y - task.goal.y) * 10 + c * 0.02);
    bot.repath = bot.path.length ? KEEP_ROUTE : REPLAN;
  }
  const start = { x: bot.x, y: bot.y };
  followPath(g, bot, SPEED * dt, dt);
  watchStuck(g, bot, dt, start, SPEED * dt);
  if (bot.task !== task) { bot.target = null; bot.shooting = 0; return; }
  pushOut(g, bot);

  let atJob = false;
  const target = task.target;
  if (target) {
    const d = Math.hypot(target.x - bot.x, target.y - bot.y);
    if (!bot.path.length && Math.hypot(task.goal.x - bot.x, task.goal.y - bot.y) < 0.35 && d < PHOTO_DIST + 0.5) {
      atJob = true;
      const key = task.key, zone = done.find((z) => zoneKey(z) === key), st = zone && stackAt(zone);
      const complete = !!zone && !!st && !currentInspection(g, zone, st);
      if (!complete) { bot.task = null; bot.target = null; bot.shooting = 0; bot.repath = 0; settle(g, bot, false, false); return; }
      if (bot.seen.includes(key)) {
        bot.seen = bot.seen.filter((k) => k !== key);
        if (bot.photos) delete bot.photos[key];
      }
      bot.aim = { x: target.x, y: target.y, h: st ? st.layers.length : 1 };
      if (Math.abs(turnTo(bot, Math.atan2(target.y - bot.y, target.x - bot.x), dt)) < 0.15) bot.shooting += dt;
      if (bot.shooting >= Math.max(1, bot.aim.h) * BOX_SECS) {
        const lens = { x: bot.x + Math.cos(bot.a) * 0.3, y: bot.y + Math.sin(bot.a) * 0.3 };
        const photo = st && complete && makePhoto(st, !wonky(st, zone) && !st.pen.some((q) => q?.crash > 0 && repairable(q)),
          Math.atan2(st.y - lens.y, st.x - lens.x), Math.hypot(st.x - lens.x, st.y - lens.y), (g.photo?.n || 0) + 1, g.clock, zone);
        if (photo) {
          photo.scene = capturePhotoScene(g, st, photo.view, photo.dist);
          g.photo = photo;
          (bot.sigs ||= {})[key] = stackSig(st);
          for (const pen of st.pen || []) pen.inspected = true;
          st.touched = false; g.photo.at = { x: st.x, y: st.y }; g.photo.sig = stackSig(st);
          (bot.photos ||= {})[key] = g.photo;
          bot.seen.push(key);
        }
        bot.shooting = 0; bot.flash = 1; bot.target = null; bot.task = null; bot.repath = 0;
        if (photo) (g.hits ||= []).push({ x: bot.x, y: bot.y, z: 0.5, t: g.clock, owner: null, check: !photo.ok ? 'warn' : 'perfect' });
      }
    }
  }
  settle(g, bot, true, atJob);
}
