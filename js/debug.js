import { zoneDone, stackForZone, score, maxScore, crashProbes, crashAlert, alertTriggers } from './game.js';
import { unloadRate, interval, DOCKS } from './endless.js';

import { truckCircles, BOT_R, cleaningJobCount } from './bot.js';
import { crashSiteContours, coneDebugTargets } from './bot/conebot.js';
import { COLORS } from './level.js';
import { roomHallways } from './hallways.js';

function botTask(b, name) {
  if (b.state === 'flee') return `fleeing (${b.fleeKind === 'truck' ? 'forklift' : 'bot'})`;
  if (b.state === 'right-of-way') return `right of way: ${b.debugTask || 'going to work'}`;
  if (b.state === 'loiter') return b.companion ? 'waiting to park nearby' : 'loitering';
  if (name === 'inspector') {
    return b.target ? `${b.shooting > 0 ? 'inspecting' : 'going to inspect'} drop point ${b.target}` : 'selecting drop point to inspect';
  }
  if (name === 'cleaner' && b.debugTask) return `${b.cleaning ? 'cleaning' : 'going to clean'} ${b.debugTask}`;
  return b.debugTask || 'selecting work';
}

// Debug overlay of the maintenance bots' intentions: the planned route (line + waypoint dots, red while fleeing), the goal, the bot's mode and
// the forklift circles it steers around. `proj(x, y)` maps floor coordinates to the current canvas units ([sx, sy], or null when not visible); `unit` scales sizes.
export function drawBotDebug(ctx, g, proj, unit = 1, options = {}) {
  if (options.probes !== false) drawAlertProbes(ctx, g, proj, unit);
  if (options.marks !== false) drawAlertMarks(ctx, g, proj, unit);
  if (options.bots === false) return;
  const bots = [[g.bot, '#ffb84a', 'cleaner'], ...(g.extraCleaners || []).map((b) => [b, '#ffb84a', 'cleaner']), [g.inspector, '#4ad8ff', 'inspector'],
    [g.coneBot, '#ff785a', 'cone'], [g.tapeBot, '#e8be26', 'tape'], [g.fixBot, '#6fe08a', 'fix'],
    [g.sorterBot, '#ff9d27', 'sorter']].filter(([b]) => b && b.mode === 'out');
  if (!bots.length) return;
  ctx.save();
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.font = `${11 * unit}px monospace`; ctx.textBaseline = 'bottom'; ctx.textAlign = 'left';
  const ring = (x, y, r, color, w) => {
    const c = proj(x, y), e = proj(x + r, y);
    if (!c || !e) return;
    ctx.strokeStyle = color; ctx.lineWidth = w * unit;
    ctx.beginPath(); ctx.arc(c[0], c[1], Math.max(1, Math.hypot(e[0] - c[0], e[1] - c[1])), 0, Math.PI * 2); ctx.stroke();
  };
  for (const c of truckCircles(g)) ring(c.x, c.y, c.r, 'rgba(255,70,70,0.45)', 1);
  for (const [b, color, name] of bots) {
    const fleeing = b.state === 'flee', col = fleeing ? '#ff4a4a' : b.waiting ? '#ffe14a' : color;
    const pts = [b, ...b.path].map((p) => proj(p.x, p.y));
    if (b.goal) {
      const a = proj(b.x, b.y), t = proj(b.goal.x, b.goal.y);
      if (a && t) {
        ctx.setLineDash([4 * unit, 4 * unit]); ctx.strokeStyle = 'rgba(255,255,255,0.5)'; ctx.lineWidth = unit;
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(t[0], t[1]); ctx.stroke(); ctx.setLineDash([]);
        ring(b.goal.x, b.goal.y, 0.15, '#fff', 2); ring(b.goal.x, b.goal.y, 0.05, '#fff', 2);
      }
    }
    ctx.strokeStyle = col; ctx.lineWidth = 2 * unit;
    ctx.beginPath();
    let pen = false;
    for (const p of pts) { if (!p) { pen = false; continue; } if (pen) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]); pen = true; }
    ctx.stroke();
    ctx.fillStyle = col;
    pts.forEach((p, i) => { if (p && i) { ctx.beginPath(); ctx.arc(p[0], p[1], (i === pts.length - 1 ? 4 : 2.2) * unit, 0, Math.PI * 2); ctx.fill(); } });
    ring(b.x, b.y, BOT_R, col, 1.5);
    const at = proj(b.x, b.y);
    if (at) {
      const state = [fleeing ? 'FLEEING' : b.waiting ? `WAITING ${(b.waitT || 0).toFixed(1)}s` : b.path.length ? 'driving' : 'at goal', `path ${b.path.length}`,
        ...(b.skip && Object.values(b.skip).some((t) => t > g.clock) ? ['skipping'] : [])].join(' · ');
      const text = `${name}: ${state} · task: ${botTask(b, name)}`, x = at[0] + 12 * unit, y = at[1] - 10 * unit;
      ctx.lineWidth = 3 * unit; ctx.strokeStyle = '#000'; ctx.strokeText(text, x, y);
      ctx.fillStyle = col; ctx.fillText(text, x, y);
    }
    if (name === 'sorter') for (const job of b.jobs || []) {
      if (!job.plan) continue;
      const label = (p, text, color) => {
        const q = proj(p.x, p.y);
        if (!q) return;
        ctx.strokeStyle = '#000'; ctx.lineWidth = 3 * unit;
        ctx.strokeText(text, q[0] + 5 * unit, q[1] - 5 * unit);
        ctx.fillStyle = color; ctx.fillText(text, q[0] + 5 * unit, q[1] - 5 * unit);
      };
      ring(job.plan.anchor.x, job.plan.anchor.y, 0.55, '#fff', 1);
      label(job.assembledAt || job.plan.anchor, `bottom ${job.order.join(' > ')} top`, '#fff');
      for (const slot of job.slots) {
        const color = COLORS[slot.color] || '#fff';
        ring(slot.x, slot.y, 0.55, color, 1);
        label(slot, `${slot.buffer ? 'buffer' : `#${job.order.indexOf(slot.color) + 1}`} C${slot.color} ${slot.height}/${slot.count}`, color);
      }
    }
  }
  ctx.restore();
}

// Door rectangles are the room-crossing regions used by companion bots.
export function drawDoors(ctx, g, proj, unit = 1) {
  ctx.save();
  ctx.fillStyle = 'rgba(80,220,255,0.25)'; ctx.strokeStyle = '#50dcff'; ctx.lineWidth = 2 * unit;
  ctx.font = `${11 * unit}px monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const [i, door] of (g.doors || []).entries()) {
    const pts = [[door.x, door.y], [door.x + door.w, door.y],
      [door.x + door.w, door.y + door.h], [door.x, door.y + door.h]].map(([x, y]) => proj(x, y));
    if (pts.some((p) => !p)) continue;
    ctx.beginPath(); pts.forEach((p, n) => n ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]));
    ctx.closePath(); ctx.fill(); ctx.stroke();
    const center = proj(door.x + door.w / 2, door.y + door.h / 2);
    if (center) {
      ctx.lineWidth = 3 * unit; ctx.strokeStyle = '#000'; ctx.strokeText(`door ${i + 1}`, center[0], center[1]);
      ctx.fillStyle = '#50dcff'; ctx.fillText(`door ${i + 1}`, center[0], center[1]);
      ctx.fillStyle = 'rgba(80,220,255,0.25)'; ctx.strokeStyle = '#50dcff'; ctx.lineWidth = 2 * unit;
    }
  }
  ctx.restore();
}

export function drawCrashSites(ctx, g, proj, unit = 1) {
  const sites = g.coneBot?.crashSites || [];
  if (!sites.length) return;
  ctx.save();
  ctx.fillStyle = 'rgba(255,120,40,0.22)'; ctx.strokeStyle = '#ff7828'; ctx.lineWidth = 2 * unit;
  for (const site of sites) for (const contour of crashSiteContours(site)) {
    const vertices = contour.map(({ x, y }) => ({ x, y, p: proj(x, y) }));
    const outline = [], edges = [];
    for (let i = 0; i < vertices.length; i++) {
      const a = vertices[i], b = vertices[(i + 1) % vertices.length];
      if (a.p) outline.push(a.p);
      if (a.p && b.p) edges.push([a.p, b.p]);
      else if (!!a.p !== !!b.p) {
        let visible = a.p ? a : b, hidden = a.p ? b : a;
        // Clip the edge against the camera's near plane without drawing a false boundary there.
        for (let j = 0; j < 20; j++) {
          const x = (visible.x + hidden.x) / 2, y = (visible.y + hidden.y) / 2, p = proj(x, y);
          if (p) visible = { x, y, p }; else hidden = { x, y };
        }
        outline.push(visible.p);
        edges.push(a.p ? [a.p, visible.p] : [visible.p, b.p]);
      }
    }
    if (outline.length < 3) continue;
    ctx.beginPath(); outline.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]));
    ctx.closePath(); ctx.fill();
    ctx.beginPath();
    for (const [a, b] of edges) { ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
    ctx.stroke();
  }
  ctx.restore();
}

const coneOverlays = new WeakMap();
const CONE_TARGET_COLORS = { available: '#39d353', forklift: '#ffe14a', blocked: '#183a80', done: '#505050' };
export function drawConeTargets(ctx, g, proj, unit = 1) {
  const key = g.root || g, now = g.clock || 0;
  let overlay = coneOverlays.get(key);
  if (!overlay || now < overlay.clock) {
    overlay = { clock: now, next: now, targets: new Map() };
    coneOverlays.set(key, overlay);
  }
  overlay.clock = now;
  if (now >= overlay.next) {
    const doneZones = g.zones.filter((z) => zoneDone(g, z));
    const current = coneDebugTargets(g, doneZones, (z) => stackForZone(g, z));
    const live = new Set(current.map((target) => target.id));
    for (const target of current) {
      const old = overlay.targets.get(target.id);
      const doneAt = target.status === 'done' ? old?.doneAt ?? now : null;
      overlay.targets.set(target.id, { ...target, doneAt });
    }
    for (const [id, target] of overlay.targets) {
      if (!live.has(id)) {
        target.status = 'done'; target.doneAt ??= now;
        if (now - target.doneAt >= 3) overlay.targets.delete(id);
      }
    }
    overlay.next = now + 0.25;
  }
  const visible = [...overlay.targets.values()].filter((target) => target.status !== 'done' || now - target.doneAt < 3);
  if (!visible.length) return;
  ctx.save();
  for (const target of visible) {
    const center = proj(target.x, target.y), edge = proj(target.x + 0.25, target.y);
    if (!center || !edge) continue;
    ctx.fillStyle = CONE_TARGET_COLORS[target.status]; ctx.strokeStyle = '#111'; ctx.lineWidth = unit;
    ctx.beginPath(); ctx.arc(center[0], center[1], Math.max(3 * unit, Math.hypot(edge[0] - center[0], edge[1] - center[1])), 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
  }
  ctx.restore();
}

export function drawHallways(ctx, g, proj) {
  const hallways = roomHallways(g);
  if (!hallways.length) return;
  ctx.save();
  ctx.fillStyle = 'rgba(180,120,255,0.18)';
  ctx.strokeStyle = '#b478ff'; ctx.lineWidth = 2;
  for (const { points } of hallways) {
    const projected = points.map((p) => proj(p.x, p.y));
    if (projected.some((p) => !p)) continue;
    ctx.beginPath();
    projected.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]));
    ctx.closePath(); ctx.fill(); ctx.stroke();
  }
  ctx.restore();
}

export function drawWorldDebug(ctx, g, proj, options = {}) {
  if (options.hallways === true) drawHallways(ctx, g, proj);
  if (options.doors !== false) drawDoors(ctx, g, proj);
  if (options.crashSites !== false) drawCrashSites(ctx, g, proj);
  if (options.coneTargets !== false) drawConeTargets(ctx, g, proj);
  drawBotDebug(ctx, g, proj, 1, options);
}

// Outlines of the proximity alert's probe areas (see crashProbes); red while the alert is firing.
export function drawAlertProbes(ctx, g, proj, unit = 1) {
  const probes = crashProbes(g);
  if (!probes.length) return;
  ctx.save();
  ctx.strokeStyle = crashAlert(g) ? '#ff3a2a' : 'rgba(255,225,74,0.8)'; ctx.lineWidth = unit;
  for (const poly of probes) {
    const pts = poly.map((p) => proj(p.x, p.y));
    if (pts.some((p) => !p)) continue;
    ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath(); ctx.stroke();
  }
  ctx.restore();
}

// Lightbulb decals floating above every stack that set off the proximity alert, each with a countdown; they vanish MARK_SECONDS after the last trigger.
const MARK_SECONDS = 3, marks = new Map(); // stack -> clock time the decal expires
export function drawAlertMarks(ctx, g, proj, unit = 1) {
  const now = g.clock || 0;
  for (const s of alertTriggers(g)) marks.set(s, now + MARK_SECONDS);
  for (const [s, until] of marks) {
    if (until < now || until > now + MARK_SECONDS + 1e-6 || !g.stacks.includes(s)) { marks.delete(s); continue; } // expired, clock went back (new level) or stack gone
    const c = proj(s.x, s.y);
    if (!c) continue;
    const x = c[0], y = c[1] - (26 + 8 * s.layers.length) * unit, r = 8 * unit;
    ctx.save();
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.fillStyle = '#ffe14a'; ctx.strokeStyle = '#000'; ctx.lineWidth = 1.5 * unit;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); // glass
    ctx.fillStyle = '#8a8a8a';
    ctx.beginPath(); ctx.rect(x - r * 0.5, y + r * 0.95, r, r * 0.7); ctx.fill(); ctx.stroke(); // socket
    ctx.strokeStyle = '#a07000'; ctx.lineWidth = unit; // filament
    ctx.beginPath(); ctx.moveTo(x - r * 0.35, y + r * 0.9); ctx.lineTo(x - r * 0.35, y - r * 0.1); ctx.lineTo(x, y + r * 0.3); ctx.lineTo(x + r * 0.35, y - r * 0.1); ctx.lineTo(x + r * 0.35, y + r * 0.9); ctx.stroke();
    ctx.strokeStyle = '#ffe14a'; ctx.lineWidth = 1.5 * unit; // rays
    for (let i = 0; i < 5; i++) {
      const a = -Math.PI * (0.1 + 0.2 * i) - Math.PI * 0.1;
      ctx.beginPath(); ctx.moveTo(x + Math.cos(a) * r * 1.3, y + Math.sin(a) * r * 1.3); ctx.lineTo(x + Math.cos(a) * r * 1.7, y + Math.sin(a) * r * 1.7); ctx.stroke();
    }
    const text = (until - now).toFixed(1);
    ctx.font = `bold ${11 * unit}px monospace`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.lineWidth = 3 * unit; ctx.strokeStyle = '#000'; ctx.strokeText(text, x + r * 1.9, y); ctx.fillStyle = '#fff'; ctx.fillText(text, x + r * 1.9, y);
    ctx.restore();
  }
}

export const debugEnabled = (search, testing = false) =>
  testing || new URLSearchParams(search).has('debug');

const WINDOW = 120;
const avg = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
const push = (a, v) => { a.push(v); if (a.length > WINDOW) a.shift(); };

const pct = (ms, total) => (total ? `${(100 * ms / total).toFixed(0)}%` : '–').padStart(4);

// Rolling frame/update/draw timings plus a snapshot of game state, drawn as a text overlay.
export function createDebug() {
  const frames = [], updates = [], draws = [], steps = [], overheads = [];
  let lastNow = 0, longFrames = 0, worst = 0, lastReset = 0;
  return {
    frame(now, stepCount, updateMs, drawMs) {
      if (lastNow) {
        const dt = now - lastNow;
        push(frames, dt);
        if (dt > 25) longFrames++;
        worst = Math.max(worst, dt);
      }
      if (now - lastReset > 5000) { worst = 0; lastReset = now; }
      lastNow = now;
      push(steps, stepCount);
      push(updates, updateMs);
      push(draws, drawMs);
    },
    // Time spent producing the overlay itself (lines + drawing), reported by main.js after draw().
    overhead(ms) { push(overheads, ms); },
    lines(g, view) {
      const ft = avg(frames);
      const zonesDone = g.zones.filter((z) => zoneDone(g, z));
      const placed = zonesDone.reduce((s, z) => s + z.count, 0);
      const units = (layers, pens) => layers.length - (pens?.filter((p) => p.barrelPart === 'base').length || 0);
      const total = g.stacks.reduce((s, st) => s + units(st.layers, st.pen), 0) + (g.carried ? units(g.carried, g.carriedPen) : 0);
      const zoneBoxes = g.zones.reduce((s, z) => s + z.count, 0);
      const mem = performance.memory ? `${(performance.memory.usedJSHeapSize / 1048576).toFixed(1)} MB` : 'n/a';
      const E = g.endless;
      const endless = E ? [`endless difficulty: unload rate ${unloadRate(E).toFixed(3)} boxes/s  pace ${interval(E, 12).toFixed(0)} s per 12 boxes  next truck in ${Math.max(0, E.arriveT).toFixed(0)} s  waiting ${E.waiting} boxes  bays ${E.docks.filter((d) => d.state !== 'free').length}/${DOCKS}  trucks ${E.arrived}`] : [];
      return [
        `FPS ${ft ? (1000 / ft).toFixed(0) : '–'}  frame ${ft.toFixed(1)} ms (worst ${worst.toFixed(0)} ms, ${longFrames} > 25 ms)`,
        `update ${avg(updates).toFixed(2)} ms  draw ${avg(draws).toFixed(2)} ms  debug ${avg(overheads).toFixed(2)} ms  steps/frame ${avg(steps).toFixed(1)}`,
        `time share  update ${pct(avg(updates), ft)}  draw ${pct(avg(draws), ft)}  debug ${pct(avg(overheads), ft)}  idle ${pct(Math.max(0, ft - avg(updates) - avg(draws) - avg(overheads)), ft)}`,
        `canvas ${view.width}×${view.height} @${view.dpr}x (${Math.round(view.width * view.dpr)}×${Math.round(view.height * view.dpr)} px)`,
        `boxes in place ${placed}/${zoneBoxes}  zones ${zonesDone.length}/${g.zones.length}  boxes ${total}`,
        `stacks ${g.stacks.length}  carried ${g.carried ? g.carried.length : 0}  walls ${g.walls.length}`,
        `cleaning jobs ${cleaningJobCount(g)}`,
        `level ${g.level ?? '?'} seed ${g.seed}  ${g.hard ? 'hard' : 'normal'}  H ${g.H}  status ${g.status}  t ${g.time.toFixed(1)}s`,
        `fl x ${g.fl.x.toFixed(2)} y ${g.fl.y.toFixed(2)} a ${g.fl.a.toFixed(2)} v ${g.fl.speed.toFixed(2)}`,
        `score ${score(g)}/${maxScore(g)}  heap ${mem}${view.paused ? '  PAUSED' : ''}`,
        ...endless,
      ];
    },
    draw(ctx, g, view) {
      const lines = this.lines(g, view);
      ctx.save();
      ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
      ctx.font = '12px monospace';
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 20;
      const h = lines.length * 16 + 12;
      const x = view.width - w - 6, y = view.height - h - 6;
      ctx.fillStyle = 'rgba(0,0,0,0.7)';
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = '#7CFC00';
      lines.forEach((l, i) => ctx.fillText(l, x + 10, y + 7 + i * 16));
      ctx.restore();
    },
  };
}
