import { BARREL_COLOR, COLORS, ZONE_COLORS } from './level.js';
import { dockWaits, dockNumber, DOCKS, endlessScore } from './endless.js';
import { FL, MAX_H, toWorld, truckColor } from './forklift.js';
import { botDrawPos, bots } from './bot.js';
import { repairTipVisible, repairBlink } from './repairhint.js';
import { drawFlag } from './gl/overlay.js';
import { chaseTiles as chaseTilesFor, chaseRig, clearChaseTilt, overviewFitScale, CHASE_TILT, CHASE_TILES, CHASE_DEFAULT, OVERVIEW_YAW, headTurn, cameraLook, autoCabinHead } from './gl/camera.js';
import { beginGlFrame } from './gl/renderer.js';
import { clearTruckSpot, addHudRect } from './photo.js';
import { drawPov3d, drawOverview3d, drawLook3d } from './gl/views.js';
import { formatTime, timePenalty, finalScore } from './highscores.js';
import { theme } from './theme.js';
import { qrMatrix } from './qr.js';
import { liftedHf, carriedDrawH, carriedWorldOffs, forkHeight, zoneExt, zoneDone, flaggedStacks, stackInZone, tineGuideCandidates, score, maxScore, lostBreakdown, isSolved, otherTrucksShown, dropLift, stackZ, fallView, truckView } from './game.js';
import { BOX_HALF_X, halfY, LEVEL_H } from './geom.js';
import { pauseBannerRect } from './autopause.js';

// Draws the top-down overview scaled into the screen rect (rx, ry, rw, rh).
// With `follow`, a map that would be drawn smaller than MIN_FOLLOW_SCALE px/tile is shown at that scale instead,
// centred on the forklift and clamped to the map edges; the returned `cam` is the visible world rect (else null).
const MIN_FOLLOW_SCALE = 30;
const GAUGE_W = 90;
const PAD_H = 144; // landscape touch pad height incl. margin
// Leave room for rotation and perspective when keeping at least a quarter of the viewport outside an edge.
const TOUCH_EDGE_INSET = 0.15; // maximum centre inset as a fraction of the shorter viewport side
const overviewYaw = (view) => !view.fullMap && view.mode !== 'chase' && view.orbit ? view.orbit.yaw : view.overviewYaw ?? OVERVIEW_YAW;
// Size of the screen-aligned box around the rotated map.
function rotatedExtent(g, view) {
  const yaw = overviewYaw(view), co = Math.abs(Math.cos(yaw)), si = Math.abs(Math.sin(yaw));
  return { w: co * g.w + si * g.h, h: si * g.w + co * g.h, co, si };
}
const overviewFit = (g, view, rw, rh, maxScale) => Math.min(maxScale,
  overviewFitScale(g.w, g.h, rw, rh, overviewYaw(view), view.fullMap ? 0 : view.mode !== 'chase' ? view.orbit?.tilt : undefined));

// Local multiplayer (view.shared): the flat overview shows every live truck, centred on their bounding box and as close as they allow.
const GROUP_MARGIN = 5; // tiles around the outermost trucks
function groupFrame(g, rw, rh, yaw = 0) {
  // work in screen axes (right = (cos, sin), up = (sin, -cos)) so a rotated overview still frames every truck; the tilted camera needs a little extra room
  const co = Math.cos(yaw), si = Math.sin(yaw);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const t of g.trucks) {
    if (t.gone) continue;
    const u = t.fl.x * co + t.fl.y * si, v = t.fl.x * si - t.fl.y * co;
    x0 = Math.min(x0, u); x1 = Math.max(x1, u);
    y0 = Math.min(y0, v); y1 = Math.max(y1, v);
  }
  const mu = (x0 + x1) / 2, mv = (y0 + y1) / 2;
  return { cx: mu * co + mv * si, cy: mu * si - mv * co, s: Math.min(rw / (x1 - x0 + 2 * GROUP_MARGIN), rh / ((y1 - y0 + 2 * GROUP_MARGIN) * 1.2)) };
}

function drawOverview(ctx, g, view, rx, ry, rw, rh, maxScale, follow = false, panRight = 0, panBottom = 0, localHorn = view.localHorn ?? null) {
  const ext = rotatedExtent(g, view);
  const fit = overviewFit(g, view, rw, rh, maxScale);
  const shared = follow && view.shared && view.mode !== 'chase' ? groupFrame(g, rw, rh, overviewYaw(view)) : null;
  const sharedS = shared ? Math.min(maxScale, Math.max(fit, Math.min(shared.s, MIN_FOLLOW_SCALE * 1.6))) : 0;
  const userS = !shared && follow && view.mode !== 'chase' && view.zoom != null ? rh / chaseTilesFor(view.zoom) : 0; // slider zoom (software view)
  const zoomed = follow && (shared ? sharedS > fit * 1.001 : userS > 0 || fit < MIN_FOLLOW_SCALE);
  const s = shared ? sharedS : userS || (zoomed ? MIN_FOLLOW_SCALE : fit);
  let ox = rx + (rw - g.w * s) / 2, oy = ry + (rh - g.h * s) / 2;
  let cam = null;
  if (zoomed) {
    const c = shared ? { x: shared.cx, y: shared.cy } : toWorld(g.fl, (FL.front - FL.back) / 2, 0);
    // On touch landscape the camera may pan `panRight` px past the right/bottom map edge (shown black) so the fork gauge and pads don't hide map.
    // `half`: half the visible world extent along that axis (the bounding box of the rotated view)
    const hx = (ext.co * rw + ext.si * rh) / 2 / s, hy = (ext.si * rw + ext.co * rh) / 2 / s;
    const inset = view.touch ? TOUCH_EDGE_INSET * Math.min(rw, rh) / s : Infinity;
    const axis = (pos, half, size, len, r0, m = 0) => {
      const bound = Math.min(half, inset);
      return len <= 2 * bound ? r0 + (size - len * s) / 2
        : r0 + size / 2 - Math.min(Math.max(pos, bound), len - bound + m / s) * s;
    };
    ox = axis(c.x, hx, rw, g.w, rx, panRight);
    oy = axis(c.y, hy, rh, g.h, ry, panBottom);
    const mx = (rx + rw / 2 - ox) / s, my = (ry + rh / 2 - oy) / s;
    cam = { x: mx - hx, y: my - hy, w: 2 * hx, h: 2 * hy };
    ctx.save();
    ctx.beginPath();
    ctx.rect(rx, ry, rw, rh);
    ctx.clip();
    if (panRight || panBottom) {
      ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
      ctx.fillStyle = '#000';
      ctx.fillRect(rx, ry, rw, rh);
    }
  }
  view.ovTiles = rh / (zoomed && !userS ? MIN_FOLLOW_SCALE : fit);
  const chaseTiles = view.chaseZoom == null ? Math.max(CHASE_TILES, view.ovTiles * CHASE_DEFAULT) : chaseTilesFor(view.chaseZoom);
  if (follow && view.mode === 'chase' && !shared) {
    // the camera only slides when the truck gets further than its maximum distance (the rig clamps view.camP) and then looks at the truck
    const yaw = view.orbit ? view.orbit.yaw : 0, base = view.orbit ? view.orbit.tilt : CHASE_TILT;
    const rig = chaseRig(g, chaseTiles, base, view.camG === g ? view.camP : null, 0, g.fl.a);
    view.camP = rig.pos;
    view.chaseD = rig.maxD;
    view.camG = g;
    view.camA = rig.heading;
    // wall in the way: orbit upwards (smaller tilt) until half the forklift is visible; main.js eases view.chaseLift toward the target
    view.chaseLiftTarget = base - clearChaseTilt(g, chaseTiles, rig.heading, yaw, base, rig.pos);
  }
  const returnZoomed = view.zoom != null || fit < MIN_FOLLOW_SCALE;
  const returnS = view.zoom != null ? rh / chaseTilesFor(view.zoom) : returnZoomed ? MIN_FOLLOW_SCALE : fit;
  const returnCentre = returnZoomed ? toWorld(g.fl, (FL.front - FL.back) / 2, 0) : { x: g.w / 2, y: g.h / 2 };
  const returnOverview = view.rotateReturn ? {
    progress: view.rotateReturnProgress,
    cx: returnCentre.x,
    cy: returnCentre.y,
    tilesH: rh / returnS,
  } : null;
  const lifted = view.mode === 'chase' && view.chaseLift > 0.001 ? { yaw: view.orbit ? view.orbit.yaw : 0, tilt: Math.max(0.05, (view.orbit ? view.orbit.tilt : CHASE_TILT) - view.chaseLift) } : view.orbit;
  const foot = follow && view.mode === 'chase' && !shared && drawOverview3d(ctx, g, rx, ry, rw, rh, 0, 0, 0, view.dpr, lifted, chaseTiles, view.camA ?? g.fl.a, view.camP, null, returnOverview, view.cameraChannel,
    (look) => { view.chaseLook = look; g.truck.cameraLook = look; }, view.overviewYaw, localHorn);
  if (foot) {
    if (zoomed) ctx.restore();
    return { x: 0, y: 0, w: g.w, h: g.h, poly: foot }; // chase: the minimap outlines the tilted floor footprint
  }
  if (follow && !shared && view.zoom != null) { // user zoom: centred on the forklift at the slider's zoom
    const c = toWorld(g.fl, (FL.front - FL.back) / 2, 0), s2 = rh / chaseTilesFor(view.zoom);
    drawOverview3d(ctx, g, rx, ry, rw, rh, c.x, c.y, s2, view.dpr, view.orbit, 0, g.fl.a, null, null, null, view.cameraChannel, null, view.overviewYaw, localHorn);
    if (zoomed) ctx.restore();
    const hx = (ext.co * rw + ext.si * rh) / 2 / s2, hy = (ext.si * rw + ext.co * rh) / 2 / s2;
    return { x: c.x - hx, y: c.y - hy, w: 2 * hx, h: 2 * hy };
  }
  const orbit = view.fullMap ? { yaw: overviewYaw(view), tilt: 0 } : follow ? view.orbit : null;
  drawOverview3d(ctx, g, rx, ry, rw, rh, (rx + rw / 2 - ox) / s, (ry + rh / 2 - oy) / s, s, view.dpr, orbit, 0, g.fl.a, null,
    view.fullMap ? (proj) => { view.observerProject = (x, y, z = 0) => proj(x, y, z * LEVEL_H); } : null, null, view.cameraChannel, null, view.overviewYaw, localHorn);
  if (zoomed) ctx.restore();
  return cam;
}

// Whole-map overview shared by zoomed, cabin, touch, and multiplayer views.
function miniSize(g, maxW, maxH) {
  const s = Math.min(maxW / g.w, maxH / g.h);
  return { s, w: g.w * s, h: g.h * s };
}
const MINIMAP_TARGET_COLORS = ['#ffeb3b', '#00e5ff'];
function minimapTarget(g, z) {
  const layers = g.carried, pens = g.carriedPen;
  if (!layers?.length || !pens || pens.length !== layers.length || layers.some((c) => c !== layers[0])) return false;
  const wide = !!pens[0]?.wide;
  if (pens.some((p) => !!p?.wide !== wide)) return false;
  if (layers[0] === BARREL_COLOR) {
    return layers.length === 2 && pens[0]?.barrelPart === 'base' && pens[1]?.barrelPart === 'top' &&
      z.color === BARREL_COLOR && z.count === 1 && !z.wide;
  }
  return z.color === layers[0] && !!z.wide === wide;
}
function drawMiniCargo(ctx, x, y, dot, color, pen, angle, carried = false) {
  ctx.save();
  ctx.fillStyle = color === BARREL_COLOR ? '#bfd5d8' : COLORS[color];
  ctx.strokeStyle = '#111';
  ctx.lineWidth = 1;
  if (color === BARREL_COLOR) {
    ctx.beginPath();
    ctx.arc(x, y, dot / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else if (pen?.wide) {
    ctx.translate(x, y);
    ctx.rotate(angle);
    const ratio = halfY(pen) / BOX_HALF_X;
    ctx.fillRect(-dot / 2, -dot * ratio / 2, dot, dot * ratio);
    if (carried) ctx.strokeRect(-dot / 2, -dot * ratio / 2, dot, dot * ratio);
  } else {
    ctx.fillRect(x - dot / 2, y - dot / 2, dot, dot);
    if (carried) ctx.strokeRect(x - dot / 2, y - dot / 2, dot, dot);
  }
  ctx.restore();
}
function drawMiniMap(ctx, g, cam, x, y, s) {
  const w = g.w * s, h = g.h * s;
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  ctx.fillRect(-3, -3, w + 6, h + 6);
  ctx.fillStyle = theme().floor;
  ctx.fillRect(0, 0, w, h);
  for (const z of g.zones) {
    const target = !zoneDone(g, z) && minimapTarget(g, z);
    ctx.fillStyle = target ? MINIMAP_TARGET_COLORS[Math.floor(g.clock * 4) % 2] : ZONE_COLORS[z.color];
    ctx.globalAlpha = target || zoneDone(g, z) ? 1 : 0.5;
    const e = zoneExt(z);
    ctx.fillRect((z.x - e.x) * s, (z.y - e.y) * s, 2 * e.x * s, 2 * e.y * s);
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#9e9e9e';
  ctx.fillRect((g.parking.x - 0.8) * s - 1, (g.parking.y - 0.8) * s - 1, 1.6 * s + 2, 1.6 * s + 2);
  if (g.repair) {
    ctx.fillStyle = repairTipVisible() && !repairBlink(g.clock) ? '#fff' : '#42a5f5';
    ctx.fillRect((g.repair.x - 0.65) * s, (g.repair.y - 0.65) * s, 1.3 * s, 1.3 * s);
  }
  ctx.save();
  const plus = Math.max(2.5, s * 0.4);
  for (const pad of g.sorterPads || []) {
    ctx.beginPath();
    ctx.moveTo(pad.x * s - plus, pad.y * s);
    ctx.lineTo(pad.x * s + plus, pad.y * s);
    ctx.moveTo(pad.x * s, pad.y * s - plus);
    ctx.lineTo(pad.x * s, pad.y * s + plus);
    ctx.strokeStyle = '#111';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  ctx.restore();
  ctx.fillStyle = theme().wall;
  for (const q of g.pillars) if (q.y < g.h && q.x < g.w) ctx.fillRect(q.x * s, q.y * s, Math.max(1.5, q.w * s), Math.max(1.5, q.h * s));
  const dot = Math.max(3, s * 0.9);
  for (const st of g.stacks) {
    const i = st.layers.length - 1, pen = st.pen?.[i];
    const o = pen?.wide ? st.offs?.[i] : null;
    drawMiniCargo(ctx, (st.x + (o?.x || 0)) * s, (st.y + (o?.y || 0)) * s, dot,
      st.layers[i], pen, st.rots?.[i] ?? st.a ?? 0);
  }
  for (const t of [...otherTrucksShown(g), ...(!g.truck.gone ? [g] : [])]) {
    if (!t.carried?.length) continue;
    const i = t.carried.length - 1, p = toWorld(t.fl, FL.carryX, 0);
    const o = t.carriedPen?.[i]?.wide ? carriedWorldOffs(t)[i] : null;
    drawMiniCargo(ctx, (p.x + (o?.x || 0)) * s, (p.y + (o?.y || 0)) * s, dot,
      t.carried[i], t.carriedPen?.[i], (t.carriedRots?.[i] || 0) + t.fl.a, true);
  }
  ctx.save();
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = '#111';
  ctx.lineWidth = 1;
  const botRadius = Math.max(1.5, Math.min(2, s * 0.25));
  for (const bot of bots(g)) {
    if (!(bot.show > 0)) continue;
    const p = botDrawPos(bot, g.hatch);
    ctx.beginPath();
    ctx.arc(p.x * s, p.y * s, botRadius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
  for (const f of flaggedStacks(g)) drawFlag(ctx, f, f.x * s, f.y * s - dot / 2 - Math.max(5, s * 1.1), Math.max(10, s * 2.2), g.clock); // the inspector's "!" on the minimap
  ctx.strokeStyle = '#111';
  ctx.lineWidth = 1;
  const fr = Math.max(4, s * 1.1); // heading arrow in the truck's colour: the tip points where the forklift faces
  for (const t of [...otherTrucksShown(g), ...(!g.truck.gone ? [g] : [])]) {
    ctx.fillStyle = truckColor(t.truck.color).body;
    ctx.save();
    ctx.translate(t.fl.x * s, t.fl.y * s);
    ctx.rotate(t.fl.a);
    ctx.beginPath();
    ctx.moveTo(fr, 0);
    ctx.lineTo(-fr * 0.7, fr * 0.7);
    ctx.lineTo(-fr * 0.3, 0);
    ctx.lineTo(-fr * 0.7, -fr * 0.7);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  ctx.strokeStyle = '#f9a825';
  if (cam.poly) {
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();
    ctx.beginPath();
    cam.poly.forEach(([px, py], i) => (i ? ctx.lineTo(px * s, py * s) : ctx.moveTo(px * s, py * s)));
    ctx.closePath();
    ctx.stroke();
  } else ctx.strokeRect(cam.x * s, cam.y * s, cam.w * s, cam.h * s);
  ctx.restore();
}

// Small top-down window just in front of (or, with back, just behind) the forklift, heading up/down the screen.
function drawLookWindow(ctx, g, x, y, w, h, back, dpr = 1) {
  const scale = w / 4.5, wT = w / scale, hT = h / scale;
  const c = toWorld(g.fl, back ? FL.back + 0.5 - hT / 2 : FL.front - 0.5 + hT / 2, 0);
  drawLook3d(ctx, g, x, y, w, h, c.x, c.y, hT, back ? [-Math.cos(g.fl.a), -Math.sin(g.fl.a)] : [Math.cos(g.fl.a), Math.sin(g.fl.a)], dpr);
  drawLookFrame(ctx, x, y, w, h, back);
}

function drawLookFrame(ctx, x, y, w, h, back) {
  ctx.strokeStyle = '#111';
  ctx.lineWidth = 3;
  ctx.strokeRect(x, y, w, h);
  ctx.fillStyle = 'rgba(255,255,255,0.7)';
  ctx.font = '10px sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(back ? 'REAR' : 'FRONT', x + 6, y + 5);
}

// Landscape touch: status text on both sides of the minimap, between the control pads.
function globalLine(gl) {
  if (gl === 'offline') return 'Global: offline';
  if (!gl || gl === 'loading') return 'Global: …';
  if (gl === 'none') return 'Global: none yet';
  return `Global ${gl.points} by ${gl.name} (${formatTime(gl.time || 0)})`;
}

const topRow = (i, e) => `${i + 1}. ${e.name} ${e.points ?? e.score} (${formatTime(e.time || 0)})`;

// Two top-10 columns (local, global) centred on cx, starting at y; returns the height used.
function drawTopLists(ctx, view, cx, y, width) {
  const lh = 18, colW = Math.min(width / 2 - 20, 250);
  const cols = [
    ['Local top 10', '#b3e5fc', (view.localList || []).map((e, i) => topRow(i, e)), 'No local scores yet'],
    ['Global top 10', '#c5e1a5', (view.globalList || []).map((e, i) => topRow(i, e)),
      view.globalList === null ? 'Offline' : view.globalList ? 'No global scores yet' : 'Loading…'],
  ].filter((_, i) => i !== 0 || view.localList !== null);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  cols.forEach(([title, color, rows, empty], c) => {
    const x = cols.length === 1 ? cx - colW / 2 : cx + (c ? 10 : -colW - 10);
    ctx.fillStyle = color;
    ctx.font = 'bold 15px sans-serif';
    ctx.fillText(title, x, y + lh / 2, colW);
    ctx.font = '14px sans-serif';
    ctx.globalAlpha = rows.length ? 1 : 0.6;
    (rows.length ? rows : [empty]).forEach((r, i) => ctx.fillText(r, x, y + lh * (i + 1.5) + 2, colW));
    ctx.globalAlpha = 1;
  });
  return lh * 11 + 6;
}

// Shown on a freshly loaded level until the truck first moves.
function drawStartBoard(ctx, g, view, width, height) {
  const title = g.daily ? `Daily challenge ${g.daily}` : g.endless ? 'Endless mode' : `Level ${g.level}${g.seed ? ` (seed ${g.seed})` : ''}`;
  const h = 40 + 18 * 11 + 22 + (g.endless ? 150 : 0), y = Math.max(10, height * 0.12);
  const w = Math.min(width - 20, 560);
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  ctx.fillRect((width - w) / 2, y, w, h);
  ctx.font = 'bold 20px sans-serif';
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(title, width / 2, y + 20);
  if (g.endless) {
    ctx.font = '16px sans-serif';
    ['Trucks bring stacks to the west and east walls.', 'Stack four of a colour on each of the six spots', 'of that colour\'s delivery truck (south). A full truck', 'drives off and is replaced.', `All ${DOCKS} incoming bays still full when the next one arrives: game over.`]
      .forEach((t, i) => ctx.fillText(t, width / 2, y + 60 + i * 24));
    drawTopLists(ctx, view, width / 2, y + 190, w / 2);
    return;
  }
  drawTopLists(ctx, view, width / 2, y + 40, w / 2);
}

function drawStatusStrip(ctx, g, mm, scoreLine, lost, bestText, globalText, hint, width, height) {
  const PAD = 156;
  const bottom = height - 10, lh = 17, rows = 4;
  const line = (text, x, row, color, align, w, bold) => {
    ctx.font = `${bold ? 'bold ' : ''}13px sans-serif`;
    ctx.textAlign = align;
    ctx.fillStyle = color;
    ctx.fillText(text, x, bottom - row * lh, w);
  };
  ctx.textBaseline = 'middle';
  const lx = mm.x - 8, rx = mm.x + mm.w + 8;
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.fillRect(PAD - 4, bottom - rows * lh - 9, lx - PAD + 4, rows * lh + 14);
  ctx.fillRect(rx - 4, bottom - rows * lh - 9, width - PAD - rx + 8, rows * lh + 14);
  const lw = lx - PAD, rw = width - PAD - rx;
  const E = g.endless;
  line(g.daily ? `Daily ${g.daily}` : E ? 'Endless' : `Level ${g.level}${g.seed ? ` (seed ${g.seed})` : ''}`, lx, 2, '#eee', 'right', lw, true);
  line(scoreLine, lx, 1, '#eee', 'right', lw);
  line(formatTime(g.time), lx, 0, '#eee', 'right', lw);
  line(globalText, rx, 3, '#c5e1a5', 'left', rw);
  line(bestText, rx, 2, '#b3e5fc', 'left', rw);
  line(`Damage −${lost.repairableCrash} repairable, −${lost.permanentCrash} permanent${lost.oil ? `, −${lost.oil} oil` : ''}`, rx, 1, '#ef9a9a', 'left', rw);
  line(`Placement −${lost.square} (${g.hard ? 'reported' : 'fixable'})`, rx, 0, '#ffe082', 'left', rw);
  if (hint) {
    ctx.font = 'bold 14px sans-serif';
    const tw = Math.min(width - 2 * PAD, ctx.measureText(hint).width);
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect((width - tw) / 2 - 6, mm.y - 28, tw + 12, 22);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffe082';
    ctx.fillText(hint, width / 2, mm.y - 17, width - 2 * PAD);
  }
  ctx.textAlign = 'left';
  ctx.fillStyle = '#eee';
}

function drawPortraitStatus(ctx, g, scoreLine, lost, hint, width) {
  const w = width - 124;
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.fillRect(8, 8, w + 10, hint ? 88 : 72);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const line = (text, row, color, bold = false) => {
    ctx.font = `${bold ? 'bold ' : ''}13px sans-serif`;
    ctx.fillStyle = color;
    ctx.fillText(text, 13, 20 + row * 16, w);
  };
  const label = g.daily ? `Daily ${g.daily}` : g.endless ? 'Endless' : `Level ${g.level}`;
  line(`${label}   ${formatTime(g.time)}`, 0, '#eee');
  line(scoreLine, 1, '#eee', true);
  line(`Repairable −${lost.repairableCrash}   Permanent −${lost.permanentCrash}${lost.oil ? `   Oil −${lost.oil}` : ''}`, 2, '#ef9a9a');
  line(`Placement −${lost.square} (${g.hard ? 'reported' : 'fixable'})`, 3, '#ffe082');
  if (hint) line('All zones filled – return to parking (P)', 4, '#ffe082', true);
}

// Small banner when the parking space unlocks; a touch dismisses it (main.js).
function drawReadyFlash(ctx, width, height, t) {
  const DUR = 2.5;
  if (t < 0 || t > DUR) return;
  const fade = Math.min(1, (DUR - t) / 0.6);
  const pulse = 0.5 + 0.5 * Math.sin(t * Math.PI * 6);
  const pop = 1 + 0.08 * Math.max(0, 1 - t * 4);
  ctx.save();
  ctx.translate(width / 2, height * 0.3);
  ctx.scale(pop, pop);
  ctx.globalAlpha = fade;
  const w = Math.min(width - 40, 340), h = 54;
  ctx.fillStyle = `rgba(0,0,0,${0.4 + 0.1 * pulse})`;
  ctx.fillRect(-w / 2, -h / 2, w, h);
  ctx.strokeStyle = `rgba(255,224,130,${0.4 + 0.6 * pulse})`;
  ctx.lineWidth = 2;
  ctx.strokeRect(-w / 2, -h / 2, w, h);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = pulse > 0.5 ? '#fff59d' : '#ffe082';
  ctx.font = 'bold 19px sans-serif';
  ctx.fillText('PARKING SPOT UNLOCKED', 0, -8, w - 16);
  ctx.font = '14px sans-serif';
  ctx.fillText('Return to the parking spot (P)', 0, 14, w - 16);
  ctx.restore();
}

// Observer join card: a Polaroid-style QR image with the five-character party code below it.
const partyQrCache = new Map();
export function observerLayout(width, height, mapWidth, mapHeight, hasCard) {
  const margin = 8, top = 48;
  const area = { x: margin, y: top, w: Math.max(1, width - margin * 2), h: Math.max(1, height - top - margin) };
  if (!hasCard) return { area, card: null };
  const w = Math.max(180, Math.min(260, width * 0.25, height * 0.32)), h = w + 58, angle = -0.055;
  const bw = w * Math.cos(angle) + h * Math.abs(Math.sin(angle));
  const bh = h * Math.cos(angle) + w * Math.abs(Math.sin(angle));
  return { area, card: { x: Math.max(margin, width - margin - bw), y: top, w, h, bw, bh, angle } };
}

// Compare overlap lexicographically: even a crowded floor must give forklifts priority over boxes, zones, then bots.
export function placeObserverCard(area, card, obstacles, previous = null) {
  const x1 = Math.max(area.x, area.x + area.w - card.bw), y1 = Math.max(area.y, area.y + area.h - card.bh);
  const clamp = (p) => ({ x: Math.max(area.x, Math.min(x1, p.x)), y: Math.max(area.y, Math.min(y1, p.y)) });
  const anchor = clamp(previous || { x: x1, y: area.y });
  let best = null, bestScore = null;
  const consider = (x, y) => {
    const score = obstacles.map((group) => group.reduce((sum, r) => sum
      + Math.max(0, Math.min(x + card.bw, r.right) - Math.max(x, r.left))
      * Math.max(0, Math.min(y + card.bh, r.bottom) - Math.max(y, r.top)), 0));
    score.push(Math.hypot(x - anchor.x, y - anchor.y));
    const different = bestScore && score.findIndex((v, i) => Math.abs(v - bestScore[i]) > 0.01);
    if (!bestScore || (different >= 0 && score[different] < bestScore[different])) {
      best = { ...card, x, y }; bestScore = score;
    }
  };
  consider(anchor.x, anchor.y);
  if (bestScore.slice(0, obstacles.length).every((v) => v === 0)) return best;
  const nx = Math.max(1, Math.ceil((x1 - area.x) / 40)), ny = Math.max(1, Math.ceil((y1 - area.y) / 40));
  for (let ix = 0; ix <= nx; ix++) for (let iy = 0; iy <= ny; iy++) consider(area.x + (x1 - area.x) * ix / nx, area.y + (y1 - area.y) * iy / ny);
  return best;
}

export function observerObstacles(g, project) {
  const groups = [[], [], [], []];
  const rect = (group, points, pad = 8) => {
    const p = points.map(([x, y, z = 0]) => project(x, y, z)).filter(Boolean);
    if (!p.length) return;
    groups[group].push({ left: Math.min(...p.map((v) => v[0])) - pad, right: Math.max(...p.map((v) => v[0])) + pad,
      top: Math.min(...p.map((v) => v[1])) - pad, bottom: Math.max(...p.map((v) => v[1])) + pad });
  };
  const box = (group, x, y, hx, hy, a, z0, z1, pad = 8) => {
    const co = Math.cos(a), si = Math.sin(a);
    rect(group, [z0, z1].flatMap((z) => [[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]]
      .map(([u, v]) => [x + u * co - v * si, y + u * si + v * co, z])), pad);
  };
  for (let i = 0; i < g.trucks.length; i++) {
    if (g.trucks[i].gone) continue;
    const t = truckView(g, i), f = t.fl, centre = toWorld(f, (FL.back + FL.tineX1) / 2, 0), z = liftedHf(t) ?? 0;
    box(0, centre.x, centre.y, (FL.tineX1 - FL.back) / 2, FL.halfW + 0.15, f.a, z, z + 2.5, 14);
    if (t.carried?.length) {
      const c = toWorld(f, FL.carryX, 0), offs = carriedWorldOffs(t);
      t.carried.forEach((_, j) => {
        const o = offs?.[j] || { x: 0, y: 0 };
        box(1, c.x + o.x, c.y + o.y, BOX_HALF_X, halfY(t.carriedPen?.[j]), (t.carriedRots?.[j] || 0) + f.a,
          carriedDrawH(t) + j, carriedDrawH(t) + j + 1);
      });
    }
  }
  for (const st of g.stacks) {
    const s = fallView(g, st), z = stackZ(s) + dropLift(g, s);
    s.layers.forEach((_, i) => {
      const o = s.offs?.[i] || { x: 0, y: 0 };
      box(1, s.x + o.x, s.y + o.y, BOX_HALF_X, halfY(s.pen?.[i]), s.rots?.[i] ?? s.a ?? 0, z + i, z + i + 1);
    });
  }
  for (const z of g.zones) { const e = zoneExt(z); box(2, z.x, z.y, e.x, e.y, 0, 0, 0); }
  for (const b of [g.bot, ...(g.extraCleaners || []), g.inspector]) {
    if (!b || b.show <= 0) continue;
    const p = botDrawPos(b, g.hatch);
    box(3, p.x, p.y, 0.55, 0.55, b.a || 0, 0, 0.8);
  }
  return groups;
}

function floatingObserverCard(view, g, area, card) {
  const now = performance.now(), old = view.observerCard;
  const previous = old?.g === g && old.w === card.w && old.areaW === area.w && old.areaH === area.h ? old : null;
  const target = placeObserverCard(area, card, observerObstacles(g, view.observerProject), previous);
  const k = previous ? 1 - Math.exp(-8 * Math.min(0.1, Math.max(0, (now - previous.time) / 1000))) : 1;
  const out = { ...target, x: previous ? previous.x + (target.x - previous.x) * k : target.x,
    y: previous ? previous.y + (target.y - previous.y) * k : target.y, time: now, g, areaW: area.w, areaH: area.h };
  view.observerCard = out;
  return out;
}
function drawPartyJoinCard(ctx, party, rect) {
  if (!rect) return null;
  const { x, y, w, h, bw, bh, angle } = rect;
  const picture = w - 20;
  ctx.save();
  ctx.translate(x + bw / 2, y + bh / 2);
  ctx.rotate(angle);
  ctx.translate(-w / 2, -h / 2);
  ctx.fillStyle = '#fff';
  ctx.shadowColor = 'rgba(0,0,0,.55)';
  ctx.shadowBlur = 12;
  ctx.shadowOffsetY = 4;
  ctx.beginPath();
  ctx.roundRect(0, 0, w, h, 3);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  let matrix = partyQrCache.get(party.url);
  if (!matrix) {
    try { matrix = qrMatrix(party.url); } catch { matrix = []; }
    partyQrCache.set(party.url, matrix);
  }
  const px = (w - picture) / 2, py = 10;
  ctx.fillStyle = '#111';
  ctx.fillRect(px, py, picture, picture);
  ctx.fillStyle = '#fff';
  ctx.fillRect(px + 1, py + 1, picture - 2, picture - 2);
  const unit = matrix.length ? Math.floor(picture / (matrix.length + 8)) : 0;
  const ox = px + Math.floor((picture - unit * matrix.length) / 2);
  const oy = py + Math.floor((picture - unit * matrix.length) / 2);
  ctx.fillStyle = '#111';
  for (let yy = 0; yy < matrix.length; yy++) for (let xx = 0; xx < matrix.length; xx++) {
    if (matrix[yy][xx]) ctx.fillRect(ox + xx * unit, oy + yy * unit, unit, unit);
  }
  if (!matrix.length) {
    ctx.fillStyle = '#111'; ctx.textAlign = 'center'; ctx.font = '12px sans-serif';
    ctx.fillText('Enter party code', w / 2, py + picture / 2, picture - 8);
  }
  ctx.fillStyle = '#43a047';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'bold 14px sans-serif';
  ctx.fillText('JOIN THE PARTY', w / 2, w + 9);
  ctx.fillStyle = '#111';
  ctx.font = 'bold 24px monospace';
  ctx.fillText(party.code, w / 2, w + 35);
  ctx.restore();
  addHudRect(x, y, x + bw, y + bh);
  return { x, y, w, h };
}

// Top right: the party code and one swatch + name per player (the local one in bold).
function drawPartyBadge(ctx, g, party, width) {
  ctx.save();
  ctx.font = '13px sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const items = g.trucks.map((t, i) => (t.gone ? null : { i, name: t.name || `Player ${i + 1}` })).filter(Boolean);
  const label = `Party ${party.code}`;
  const widths = items.map((p) => 16 + ctx.measureText(p.name).width + 10);
  const w = ctx.measureText(label).width + 18 + widths.reduce((a, b) => a + b, 0);
  let x = width - 12 - w;
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.beginPath();
  addHudRect(x - 6, 8, x + w + 6, 34);
  ctx.roundRect(x - 6, 8, w + 12, 26, 6);
  ctx.fill();
  ctx.fillStyle = '#eee';
  ctx.fillText(label, x, 21);
  x += ctx.measureText(label).width + 18;
  items.forEach((p, k) => {
    ctx.fillStyle = truckColor(p.i).body;
    ctx.fillRect(x, 15, 11, 11);
    ctx.fillStyle = p.i === g.self ? '#fff' : '#ccc';
    ctx.font = `${p.i === g.self ? 'bold ' : ''}13px sans-serif`;
    ctx.fillText(p.name, x + 16, 21);
    x += widths[k];
  });
  ctx.restore();
}

// Small compass under the fork gauge (hidden while north is up, except in the chase camera): the needle points to north (world -y) as seen from the current camera.
const wrapAngle = (a) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
// Small endless-mode panel: how long the truck at each incoming bay has been waiting to be unloaded.
// Touch landscape: top left (the right-hand controls cover the area under the compass); otherwise under the compass.
function drawDockWaits(ctx, g, width, touchLand) {
  const rh = 16, bw = 130;
  const x = touchLand ? 8 : width - 138, y = touchLand ? 8 : 290;
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.fillRect(x, y, bw, DOCKS * rh + 8);
  ctx.font = '12px sans-serif';
  ctx.textBaseline = 'middle';
  const waits = dockWaits(g);
  g.endless.docks.map((d) => [dockNumber(d), waits[d.k]]).sort((a, b) => a[0] - b[0]).forEach(([n, w], i) => {
    const cy = y + 4 + i * rh + rh / 2;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#aaa';
    ctx.fillText(`Bay ${n}`, x + 6, cy);
    ctx.textAlign = 'right';
    ctx.fillStyle = w === null ? '#666' : w > 120 ? '#ef9a9a' : w > 60 ? '#ffe082' : '#eee';
    ctx.fillText(w === null ? '–' : w >= 36000 ? 'FOREVER' : formatTime(w), x + bw - 6, cy); // 10 h or more
  });
}

// Fork height gauge of one truck view: 0 = floor; box layer i fills the cell at height i-1
function drawBoxStatus(ctx, x, y, kind) {
  ctx.save();
  if (kind === 'damaged') {
    ctx.beginPath();
    ctx.moveTo(x, y - 4);
    ctx.lineTo(x + 4, y + 3);
    ctx.lineTo(x - 4, y + 3);
    ctx.closePath();
    ctx.fillStyle = '#ffeb3b';
    ctx.fill();
    ctx.strokeStyle = '#b71c1c';
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.fillStyle = '#b71c1c';
    ctx.font = 'bold 6px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('!', x, y + 1);
    ctx.restore();
    return;
  }
  ctx.translate(x, y);
  ctx.rotate(Math.PI / 4);
  ctx.fillStyle = '#ffe082';
  ctx.strokeStyle = '#4e342e';
  ctx.lineWidth = 1;
  ctx.fillRect(-2.5, -2.5, 5, 5);
  ctx.strokeRect(-2.5, -2.5, 5, 5);
  ctx.restore();
}

export function drawForkGauge(ctx, g, gx, gy) {
  const cell = 26, top = MAX_H;
  addHudRect(gx - 28, gy - 26, gx + 54, gy + top * cell + cell + 8);
  const yOf = (lvl) => gy + (top - lvl) * cell;
  const tc = truckColor(g.truck.color);
  ctx.fillStyle = tc.dark;
  ctx.strokeStyle = 'rgba(255,255,255,0.25)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(gx - 28, gy - 26, 82, top * cell + cell + 34, 6);
  ctx.fill();
  ctx.stroke();
  ctx.font = '12px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#aaa';
  ctx.fillText('FORKS', gx + 15, gy - 12);
  for (let lvl = top; lvl >= 0; lvl--) {
    ctx.strokeStyle = '#666';
    ctx.lineWidth = 1;
    ctx.strokeRect(gx, yOf(lvl), 30, cell - 2);
    ctx.fillStyle = '#aaa';
    ctx.fillText(String(lvl), gx - 10, yOf(lvl) + cell / 2);
  }
  const cellBox = (lvl, color, alpha, pen) => {
    if (lvl > top) return;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = COLORS[color];
    ctx.fillRect(gx + 3, yOf(lvl) + 3, 24, cell - 8);
    ctx.globalAlpha = 1;
    if (pen?.open) {
      ctx.font = '15px sans-serif';
      ctx.fillText('🚫', gx + 15, yOf(lvl) + cell / 2);
      ctx.font = '12px sans-serif';
    }
    const icons = [];
    if (pen?.reportedDamage && pen.crash > 0) icons.push('damaged');
    if (pen?.reportedWonky) icons.push('crooked');
    const xs = icons.length > 1 ? [gx + 9, gx + 21] : [gx + 21];
    icons.forEach((kind, i) => drawBoxStatus(ctx, xs[i], yOf(lvl) + cell / 2, kind));
  };
  const under = stackInZone(g);
  if (under) under.layers.forEach((c, i) => cellBox(i, c, 0.35, under.pen?.[i]));

  // Interaction map: every candidate at every height. Two split vertically,
  // three as a pyramid (chosen/would-lift on top), four-plus as 2x2 with +n.
  const byLevel = new Map();
  for (const x of tineGuideCandidates(g)) {
    if (x.level > top) continue;
    if (!byLevel.has(x.level)) byLevel.set(x.level, []);
    byLevel.get(x.level).push(x);
  }
  const segmentRects = (n, lvl) => {
    const x = gx + 3, y = yOf(lvl) + 3, w = 24, h = cell - 8;
    if (n === 1) return [{ x, y, w, h }];
    if (n === 2) return [{ x, y, w: w / 2 - 1, h }, { x: x + w / 2 + 1, y, w: w / 2 - 1, h }];
    if (n === 3) return [
      { x: x + w / 4, y, w: w / 2, h: h / 2 - 1 },
      { x, y: y + h / 2 + 1, w: w / 2 - 1, h: h / 2 - 1 },
      { x: x + w / 2 + 1, y: y + h / 2 + 1, w: w / 2 - 1, h: h / 2 - 1 },
    ];
    return [0, 1, 2, 3].map((i) => ({ x: x + (i % 2) * (w / 2 + 1), y: y + Math.floor(i / 2) * (h / 2 + 1), w: w / 2 - 1, h: h / 2 - 1 }));
  };
  const drawCandidate = (x, r, extra = 0) => {
    const alpha = x.current ? 0.95 : 0.5;
    ctx.save();
    ctx.beginPath(); ctx.rect(r.x, r.y, r.w, r.h); ctx.clip();
    ctx.translate(r.x + r.w / 2, r.y + r.h / 2);
    if (x.outcome === 'topple' || x.outcome === 'lean') {
      const lateral = -x.dx * Math.sin(g.fl.a) + x.dy * Math.cos(g.fl.a);
      ctx.rotate(Math.sign(lateral || 1) * Math.min(0.5, x.leanAngle || 0.08)); // actual edge-lift angle
    }
    ctx.globalAlpha = alpha;
    ctx.fillStyle = COLORS[x.color];
    ctx.fillRect(-r.w / 2, -r.h / 2, r.w, r.h);
    ctx.globalAlpha = 1;
    if (x.outcome === 'topple' || x.outcome === 'blocked' || x.outcome === 'contact') {
      ctx.strokeStyle = x.outcome === 'contact' ? 'rgba(255,255,255,0.75)' : 'rgba(0,0,0,0.75)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash(x.outcome === 'contact' ? [2, 2] : []);
      for (let d = -r.h; d < r.w + r.h; d += 5) {
        ctx.beginPath(); ctx.moveTo(-r.w / 2 + d, r.h / 2); ctx.lineTo(-r.w / 2 + d + r.h, -r.h / 2); ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    // Support outline + CoG dot, schematic: up = tine-tip direction,
    // right = truck's left-to-right. Dot position carries the meaning.
    const map = (p) => {
      const dx = p.x - x.center.x, dy = p.y - x.center.y;
      const fwd = dx * Math.cos(g.fl.a) + dy * Math.sin(g.fl.a);
      const lat = -dx * Math.sin(g.fl.a) + dy * Math.cos(g.fl.a);
      return [Math.max(-r.w / 2 + 1, Math.min(r.w / 2 - 1, lat * r.w * 0.8)),
        Math.max(-r.h / 2 + 1, Math.min(r.h / 2 - 1, -fwd * r.h * 0.8))];
    };
    if (x.support?.length >= 3) {
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2;
      ctx.beginPath();
      x.support.forEach((p, i) => { const [px, py] = map(p); i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); });
      ctx.closePath(); ctx.stroke();
    }
    if (x.cog) {
      const [px, py] = map(x.cog);
      ctx.fillStyle = '#fff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(px, py, 2.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    ctx.strokeStyle = '#fff'; ctx.fillStyle = '#fff'; ctx.lineWidth = 1.6;
    if (x.outcome === 'lift' || x.outcome === 'lean') {
      ctx.beginPath(); ctx.moveTo(0, 4); ctx.lineTo(0, -4); ctx.lineTo(-2.5, -1); ctx.moveTo(0, -4); ctx.lineTo(2.5, -1); ctx.stroke();
    } else if (x.outcome === 'topple') {
      const lat = -x.dx * Math.sin(g.fl.a) + x.dy * Math.cos(g.fl.a);
      const fwd = x.dx * Math.cos(g.fl.a) + x.dy * Math.sin(g.fl.a);
      const ax = Math.max(-1, Math.min(1, lat)) * (r.w / 2 - 3), ay = -Math.max(-1, Math.min(1, fwd)) * (r.h / 2 - 3);
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(ax, ay); ctx.stroke();
      ctx.beginPath(); ctx.arc(ax, ay, 1.8, 0, Math.PI * 2); ctx.fill();
    } else if (x.outcome === 'blocked') {
      ctx.fillRect(-4, -1, 8, 2);
    }
    if (x.skidSpeed > 0) {
      // Motion ticks behind the segment, opposite the skid direction:
      // the box is sliding, not only leaning.
      const lat = -x.dx * Math.sin(g.fl.a) + x.dy * Math.cos(g.fl.a);
      const fwd = x.dx * Math.cos(g.fl.a) + x.dy * Math.sin(g.fl.a);
      const len = 2 + Math.min(1, x.skidSpeed / 0.06) * 4;
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.3;
      for (const side of [-0.35, 0, 0.35]) {
        const ox = -lat * side * r.w, oy = fwd * side * r.h;
        ctx.beginPath();
        ctx.moveTo(ox - lat * len, oy + fwd * len);
        ctx.lineTo(ox - lat * (len + 2.5), oy + fwd * (len + 2.5));
        ctx.stroke();
      }
    }
    if (x.pen?.open) {
      ctx.strokeStyle = '#000'; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(-r.w / 2 + 2, r.h / 2 - 2); ctx.lineTo(r.w / 2 - 2, -r.h / 2 + 2); ctx.stroke();
    }
    if ((x.pen?.reportedDamage && x.pen.crash > 0) || x.pen?.reportedWonky) {
      ctx.fillStyle = '#ffe082'; ctx.strokeStyle = '#000'; ctx.lineWidth = 0.8;
      ctx.beginPath(); ctx.arc(r.w / 2 - 3, -r.h / 2 + 3, 2.4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    if (extra > 0) {
      ctx.fillStyle = '#fff'; ctx.font = 'bold 8px sans-serif';
      ctx.fillText(`+${extra}`, 0, 0);
    }
    ctx.restore();
    ctx.strokeStyle = x.chosen ? '#fff' : 'rgba(255,255,255,0.45)';
    ctx.lineWidth = x.chosen ? 2.4 : 1;
    ctx.strokeRect(r.x, r.y, r.w, r.h);
  };
  for (const [lvl, candidates] of byLevel) {
    const ordered = [...candidates].sort((a, b) => Number(b.chosen) - Number(a.chosen) || a.side - b.side);
    const shown = ordered.slice(0, 4), rects = segmentRects(shown.length, lvl);
    shown.forEach((x, i) => drawCandidate(x, rects[i], i === 3 ? ordered.length - 4 : 0));
  }
  if (g.carried) g.carried.forEach((c, i) => cellBox(g.H + i, c, 1, g.carriedPen?.[i]));
  ctx.strokeStyle = tc.body;
  ctx.lineWidth = 3;
  ctx.strokeRect(gx - 3, yOf(g.H) - 2, 36, cell + 2);
  ctx.fillStyle = tc.body;
  if (g.hard) ctx.fillRect(gx + 34, yOf(forkHeight(g)) + cell - 4, 8, 4);
}

function drawCompass(ctx, g, view, width, height) {
  let a; // world heading of the screen's "up"
  if (view.mode === 'cabin') a = g.fl.a + (view.look ? view.look.yaw : 0) + (autoCabinHead(view) ? headTurn(g.fl) : 0);
  else if (view.mode === 'chase') a = (view.camA ?? g.fl.a) + (view.orbit ? view.orbit.yaw : 0);
  else a = overviewYaw(view) - Math.PI / 2;
  const theta = Math.atan2(-Math.cos(a), -Math.sin(a)), r = 18;
  const touchLand = view.touch && width > height;
  const cx = touchLand ? 30 : width - 29, cy = touchLand ? 30 : 262;
  if (view.mode !== 'chase' && Math.abs(wrapAngle(theta)) < 0.02) return; // north is straight up: no need for a compass (the chase camera always shows it)
  addHudRect(cx - r - 4, cy - r - 4, cx + r + 4, cy + r + 4);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(0, 0, r + 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.rotate(theta);
  ctx.fillStyle = '#e53935';
  ctx.beginPath();
  ctx.moveTo(0, -r); ctx.lineTo(5, 2); ctx.lineTo(-5, 2);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#ddd';
  ctx.beginPath();
  ctx.moveTo(0, r - 4); ctx.lineTo(4, 2); ctx.lineTo(-4, 2);
  ctx.closePath();
  ctx.fill();
  ctx.rotate(-theta);
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 10px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('N', Math.sin(theta) * (r - 9), -Math.cos(theta) * (r - 9));
  ctx.restore();
}

// Screen split for personal views: the shared overview remains until all four players have their own tile.
function cabTiles(width, height, n) {
  const R = (x, y, w, h) => ({ x, y, w, h }), hw = width / 2, hh = height / 2;
  if (n === 1) return width >= height ? { ov: R(0, 0, hw, height), cabs: [R(hw, 0, hw, height)] } : { ov: R(0, 0, width, hh), cabs: [R(0, hh, width, hh)] };
  if (n === 2) return { ov: R(0, 0, width, hh), cabs: [R(0, hh, hw, hh), R(hw, hh, hw, hh)] };
  const q = [R(0, 0, hw, hh), R(hw, 0, hw, hh), R(0, hh, hw, hh), R(hw, hh, hw, hh)];
  return n === 3 ? { ov: q[0], cabs: q.slice(1) } : { ov: null, cabs: q };
}

export function draw(ctx, g, view) {
  const { width, height } = view;
  const portrait = height >= width;
  if (!view.fullMap) g.truck.cameraLook = cameraLook(view);
  if (view.shared) for (const [i, camera] of view.localCameras || []) {
    if (g.trucks[i]) g.trucks[i].cameraLook = cameraLook(camera, false);
  }
  clearTruckSpot();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  beginGlFrame(ctx, theme().bg);
  const strip = view.touch && !view.fullMap && view.mode !== 'cabin' && width > height;
  let mmBox = null;
  view.miniHit = null;
  const hx0 = 20;
  ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
  const personal = view.shared ? [
    ...(!g.truck.gone && view.mode !== 'overview' ? [g.self] : []),
    ...[...(view.localCameras || new Map())].filter(([i, camera]) => camera.mode !== 'overview' && g.trucks[i] && !g.trucks[i].gone).map(([i]) => i),
  ].sort((a, b) => a - b) : [];
  const tiles = personal.length ? cabTiles(width, height, personal.length) : null;
  if (view.mode === 'cabin' && !view.shared) {
    drawPov3d(ctx, g, 0, 0, width, height, view.dpr, view.look, autoCabinHead(view), 'main', view.localHorn ?? null);
    const mw = Math.min(150, width * 0.14), mh = mw * 0.75;
    let mirrorX = 0;
    if (view.touch) { // the minimap stays tappable to return to the previous overview mode
      // Portrait leaves a mirror column between the minimap and fork gauge.
      const mm = miniSize(g, portrait ? Math.min(220, width - 131 - mw) : 120, portrait ? 110 : 70);
      const mx = portrait ? 13 : (width - mm.w) / 2, my = portrait ? 106 : height - 8 - mm.h;
      drawMiniMap(ctx, g, { x: 0, y: 0, w: g.w, h: g.h }, mx, my, mm.s);
      view.miniHit = { x: mx - 3, y: my - 3, w: mm.w + 6, h: mm.h + 6 };
      mirrorX = mx + mm.w + 12;
    } else if (!view.touch) { // non-touch cab view: whole-map minimap bottom left, with the truck's heading
      const mm = miniSize(g, 320, 200);
      drawMiniMap(ctx, g, { x: 0, y: 0, w: g.w, h: g.h }, 16, height - 16 - mm.h, mm.s);
    }
    // Touch landscape: leave a wide gap between the windows so the view straight ahead stays visible.
    const half = view.touch && width > height ? Math.max(4, width * 0.2) : 4;
    if (view.touch && portrait) {
      drawLookWindow(ctx, g, mirrorX, 106, mw, mh, true, view.dpr);
      drawLookWindow(ctx, g, mirrorX, 106 + mh + 8, mw, mh, false, view.dpr);
    } else {
      drawLookWindow(ctx, g, width / 2 - mw - half, 8, mw, mh, true, view.dpr);
      drawLookWindow(ctx, g, width / 2 + half, 8, mw, mh, false, view.dpr);
    }
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
  } else {
    // On touch the control buttons take the bottom 208px (two 84px fork buttons + gap + margin), so the field ends above them.
    // In landscape the buttons are smaller (see style.css): steering bottom left, drive/forks bottom right, a small minimap
    // between them; the field extends down between the pads and the (translucent) pads overlay its bottom corners.
    const mm = miniSize(g, portrait ? Math.min(220, width - 40) : 180, portrait ? 110 : 140);
    if (strip) Object.assign(mm, miniSize(g, 120, 70));
    const bottom = strip ? mm.h + 16 : view.touch ? 208 : 20;
    let rx = 20, ry = strip ? 8 : view.touch && portrait && !view.fullMap ? 106 : 50, rw = width - 40, rh = height - ry - bottom;
    let joinCard = null;
    if (tiles?.ov) { const t = tiles.ov; rx = t.x + 8; ry = t.y + 50; rw = t.w - 16; rh = t.h - 58; }
    // When the map doesn't fit, reserve room for the minimap (above the field in portrait, left of it in landscape)
    // so it never covers the playing field.
    // Touch landscape: keep the field clear of the fork gauge at the right edge even when the whole map fits.
    const touchLand = view.touch && !view.fullMap && !portrait;
    if (!tiles && view.touch && !view.fullMap && portrait && view.tutorialBottom) {
      ry = Math.max(ry, Math.min(view.tutorialBottom + 12, height - bottom - 30));
      rh = height - ry - bottom;
    }
    const zoomedIn = !view.fullMap && overviewFit(g, view.shared ? { ...view, mode: 'overview', orbit: null } : view, rw, rh, 48) < MIN_FOLLOW_SCALE;
    if (!tiles && touchLand && !zoomedIn) { rw = width - rx - GAUGE_W; rh = Math.min(rh, height - ry - PAD_H); }
    let mmX = 13, mmY = 100 + 6;
    if (strip) {
      mmX = (width - mm.w) / 2;
      mmY = height - 8 - mm.h;
      mmBox = { x: mmX, w: mm.w, y: mmY };
      view.miniHit = { x: mmX - 3, y: mmY - 3, w: mm.w + 6, h: mm.h + 6 };
    } else if (zoomedIn && !tiles) {
      if (portrait) { ry = Math.max(ry, mmY + mm.h + 12); rh = height - ry - bottom; }
      else { rx = mmX + mm.w + 16; rw = width - rx - (touchLand ? 20 : GAUGE_W); }
    }
    if (view.fullMap) {
      const layout = observerLayout(width, height, g.w, g.h, !!view.partyJoin);
      ({ x: rx, y: ry, w: rw, h: rh } = layout.area);
      joinCard = layout.card;
    }
    const overviewView = view.shared ? { ...view, mode: 'overview', orbit: null, zoom: null, rotateReturn: false, cameraChannel: 'shared-overview' } : view;
    const cam = tiles && !tiles.ov ? null : drawOverview(ctx, g, overviewView, rx, ry, rw, rh, view.fullMap ? Infinity : 48, !view.fullMap, !tiles && touchLand && zoomedIn ? GAUGE_W : 0, !tiles && touchLand && zoomedIn ? PAD_H : 0);
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    if (joinCard && view.partyJoin && view.observerProject) {
      drawPartyJoinCard(ctx, view.partyJoin, floatingObserverCard(view, g, { x: rx, y: ry, w: rw, h: rh }, joinCard));
    } else view.observerCard = null;
    if (tiles) {
      personal.forEach((i, k) => {
        const t = tiles.cabs[k], tv = i === g.self ? g : truckView(g, i);
        const camera = i === g.self ? view : view.localCameras.get(i);
        const channel = i === g.self ? 'player-0' : camera;
        if (camera.mode === 'cabin') {
          drawPov3d(ctx, tv, t.x, t.y, t.w, t.h, view.dpr, camera.look, i === g.self && autoCabinHead(view), channel, view.localHorn ?? null);
        } else {
          const shared = camera.shared, previousChannel = camera.cameraChannel, previousYaw = camera.overviewYaw;
          camera.shared = false; camera.cameraChannel = channel; camera.dpr = view.dpr; camera.overviewYaw = view.overviewYaw;
          try { drawOverview(ctx, tv, camera, t.x, t.y, t.w, t.h, 48, true, 0, 0, view.localHorn ?? null); }
          finally { camera.shared = shared; camera.cameraChannel = previousChannel; camera.overviewYaw = previousYaw; }
        }
        ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
        ctx.strokeStyle = truckColor(g.trucks[i].color).body;
        ctx.lineWidth = 4;
        ctx.strokeRect(t.x + 2, t.y + 2, t.w - 4, t.h - 4);
      });
      if (!tiles.ov) { // four personal views: a translucent whole-map minimap in the centre
        const mm4 = miniSize(g, Math.min(260, width * 0.25), Math.min(160, height * 0.25));
        ctx.globalAlpha = 0.6;
        drawMiniMap(ctx, g, { x: 0, y: 0, w: g.w, h: g.h }, (width - mm4.w) / 2, (height - mm4.h) / 2, mm4.s);
        ctx.globalAlpha = 1;
      }
    }
    if (!tiles && (strip || cam)) {
      drawMiniMap(ctx, g, cam || { x: 0, y: 0, w: g.w, h: g.h }, mmX, mmY, mm.s);
      if (view.touch && !view.fullMap) view.miniHit = { x: mmX - 3, y: mmY - 3, w: mm.w + 6, h: mm.h + 6 };
    }
  }
  if (view.gallery) return;
  // screen-space HUD
  const done = g.zones.filter((z) => zoneDone(g, z)).length;
  const best = view.best;
  const E = g.endless;
  const liveScore = E ? endlessScore(E) : score(g, true);
  const scoreLine = E ? `Trucks ${E.delivered}   Score ${liveScore}` : `Zones ${done}/${g.zones.length}   Score ${liveScore}/${maxScore(g)}`;
  const title = E ? `Endless   Trucks ${E.delivered}   Boxes ${E.boxes}   Bays ${E.docks.filter((d) => d.state !== 'free').length}/${DOCKS}   Score ${liveScore}   ${formatTime(g.time)}` : `${g.daily ? `Daily ${g.daily}` : `Level ${g.level}${g.seed ? ` (seed ${g.seed})` : ''}`}   ${scoreLine}   ${formatTime(g.scoreTime ?? g.time)}`;
  const bestText = E ? `Bays ${E.docks.filter((d) => d.state !== 'free').length}/${DOCKS}` : best ? `Best ${best.score} by ${best.name} (${formatTime(best.time)})` : 'Best: none yet';
  const globalText = E ? '' : globalLine(view.global);
  const hint = g.status === 'play' && isSolved(g)
    ? 'All zones filled – time stopped, park when ready (P)'
    : '';
  const lostNow = lostBreakdown(g, true);
  const ready = g.status === 'play' && isSolved(g);
  const now = performance.now();
  if (ready && !view.hudReady) view.flashAt = now;
  view.hudReady = ready;
  ctx.save();
  if (view.fullMap) {
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(8, 8, Math.max(1, width - 100), 30);
    ctx.fillStyle = '#eee';
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.font = 'bold 15px sans-serif';
    ctx.fillText(title, 14, 23, Math.max(1, width - 112));
  }
  else if (view.mode === 'cabin' && view.touch && width > height) { /* cab view on touch landscape: no scoring HUD */ }
  else if (mmBox) drawStatusStrip(ctx, g, mmBox, scoreLine, lostNow, bestText, globalText, hint, width, height);
  else if (view.touch && portrait) drawPortraitStatus(ctx, g, scoreLine, lostNow, hint, width);
  else {
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 20px sans-serif';
    let boxW = ctx.measureText(title).width;
    ctx.font = '14px sans-serif';
    const damageText = `Damage: −${lostNow.repairableCrash} repairable, −${lostNow.permanentCrash} permanent${lostNow.oil ? `, −${lostNow.oil} oil` : ''}`;
    const bestX = Math.max(380, ctx.measureText(damageText).width + 20);
    boxW = Math.max(boxW, bestX + Math.max(E ? 0 : ctx.measureText(bestText).width, ctx.measureText(globalText).width));
    ctx.font = 'bold 16px sans-serif';
    if (hint) boxW = Math.max(boxW, ctx.measureText(hint).width);
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(hx0 - 8, 8, boxW + 16, hint ? 102 : 84);
    ctx.fillStyle = '#eee';
    ctx.font = 'bold 20px sans-serif';
    ctx.fillText(title, hx0, 25);
    ctx.font = '14px sans-serif';
    ctx.fillStyle = '#b3e5fc';
    if (!E) ctx.fillText(bestText, hx0 + bestX, 48); // endless: Bays is already in the title
    ctx.fillStyle = '#c5e1a5';
    ctx.fillText(globalText, hx0 + bestX, 68);
    ctx.font = '14px sans-serif';
    ctx.fillStyle = '#ef9a9a';
    ctx.fillText(damageText, hx0, 48);
    ctx.fillStyle = '#ffe082';
    ctx.fillText(`Placement −${lostNow.square} (${g.hard ? 'reported' : 'fixable'})`, hx0, 68);
    ctx.fillStyle = '#eee';

    if (hint) {
      ctx.font = 'bold 16px sans-serif';
      ctx.fillStyle = '#ffe082';
      ctx.fillText(hint, hx0, 92);
    }
  }
  ctx.restore();

  if (view.party && !view.fullMap) drawPartyBadge(ctx, g, view.party, width);

  // fork height gauge(s): one per live truck in local multiplayer, extra ones to the left
  const gauged = view.fullMap ? [] : view.shared ? g.trucks.map((_, i) => i).filter((i) => !g.trucks[i].gone) : [g.self];
  gauged.forEach((i, k) => drawForkGauge(ctx, i === g.self ? g : truckView(g, i), width - 70 - k * GAUGE_W, 70));
  drawCompass(ctx, g, view, width, height);
  if (g.endless) drawDockWaits(ctx, g, width, view.touch && width > height);

  if (view.fullscreen && view.flashAt != null && ready) drawReadyFlash(ctx, width, height, (now - view.flashAt) / 1000);
  if (!view.fullMap && g.status === 'play' && !g.started && !view.startHidden && !view.paused && !view.menuOpen) drawStartBoard(ctx, g, view, width, height);
  if (view.repairBannerText && !view.waitingForInput && !view.menuOpen) {
    // Same rect and language as the pause banner below; the pause
    // banner wins the screen when both could show.
    const { x, y, w, h } = pauseBannerRect(width, height);
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = 'rgba(125,255,155,0.8)';
    ctx.lineWidth = 2;
    ctx.strokeRect(x, y, w, h);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#7dff9b';
    ctx.font = 'bold 17px sans-serif';
    ctx.fillText(view.repairBannerText, width / 2, y + 17, w - 16);
    ctx.font = '13px sans-serif';
    ctx.fillStyle = '#eee';
    ctx.fillText('Press here to dismiss', width / 2, y + 37, w - 16);
  }
  if (view.waitingForInput && !view.menuOpen) {
    const { x, y, w, h } = pauseBannerRect(width, height);
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = 'rgba(255,224,130,0.8)';
    ctx.lineWidth = 2;
    ctx.strokeRect(x, y, w, h);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffe082';
    ctx.font = 'bold 17px sans-serif';
    ctx.fillText('Paused – press here or start driving', width / 2, y + 17, w - 16);
    ctx.font = '13px sans-serif';
    ctx.fillStyle = '#eee';
    ctx.fillText('The clock starts when you move', width / 2, y + 37, w - 16);
  }
  if (view.paused) {
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.fillRect(0, 0, width, height);
  }
  if (g.status === 'over') {
    const E = g.endless;
    ctx.fillStyle = 'rgba(0,0,0,0.65)';
    ctx.fillRect(0, height / 2 - 90, width, 180 + 210);
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.font = 'bold 36px sans-serif';
    ctx.fillText('Game over!', width / 2, height / 2 - 40);
    ctx.font = '20px sans-serif';
    ctx.fillText(`${E.delivered} trucks delivered, ${E.boxes} boxes, ${endlessScore(E)} points, ${formatTime(g.time)}`, width / 2, height / 2);
    ctx.fillText(view.round ? 'Waiting for the next round' : view.touch ? 'Tap to play again' : 'Press Enter to play again', width / 2, height / 2 + 40);
    drawTopLists(ctx, view, width / 2, height / 2 + 70, width / 2);
  }
}

// Shift-report caption (variant A): report lines under the photo pile in
// the gallery hint field, which grows to fit them; the score is demoted to
// a small line and the touch/key hint stays last.
function drawShiftCaption(ctx, view, hint) {
  const { width, height } = view;
  const report = view.shiftReport || [];
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '15px sans-serif';
  const wrapped = ctx.measureText
    ? report.flatMap((line) => wrapBalanced(ctx, line, width - 28)) : report;
  const score = view.galleryScore || null;
  const barH = Math.max(44, 12 + wrapped.length * 19 + (score ? 18 : 0) + 24);
  ctx.fillStyle = 'rgba(0,0,0,0.75)';
  ctx.fillRect(0, height - barH, width, barH);
  let y = height - barH + 16;
  ctx.fillStyle = '#fff';
  for (const line of wrapped) { ctx.fillText(line, width / 2, y, width - 20); y += 19; }
  if (score) {
    ctx.font = '12px sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.fillText(score, width / 2, y + 1, width - 20);
    y += 18;
  }
  ctx.font = '14px sans-serif';
  ctx.fillStyle = '#fff';
  ctx.fillText(hint, width / 2, y + 4, width - 20);
  ctx.restore();
}

// The end-of-level results panel, drawn on its own overlay canvas (above the gallery photos) instead of on the game canvas.
export function drawResults(ctx, g, view) {
  const { width, height } = view;
  ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  if (g.endless && g.status === 'over' && view.shiftReport?.length && !view.shiftReportHidden) {
    // Endless: the report shows once, on the end screen (not per banked bay).
    drawShiftCaption(ctx, view, view.round ? 'Waiting for the next round'
      : view.touch ? 'Tap to play again' : 'Press Enter to play again');
    return;
  }
  if (g.status !== 'won') return;
  if (view.gallery) {
    if (view.gallery === 'entry') return;
    if (view.gallery === 'photos' || view.gallery === 'waiting') {
      drawShiftCaption(ctx, view,
        view.gallery === 'waiting' ? 'Waiting for the next round' : view.galleryHint);
      return;
    }
    const title = g.daily ? 'Daily challenge complete!' : 'Level complete!';
    const h = 60 + 18 * 11 + 6;
    const scale = Math.min(1, Math.max(0, (height - 24) / h));
    if (!scale) return;
    const cx = width / (2 * scale), w = Math.min(width * 0.94 / scale, 560);
    ctx.save();
    ctx.translate(0, 12);
    ctx.scale(scale, scale);
    ctx.fillStyle = 'rgba(0,0,0,0.65)';
    ctx.fillRect(cx - w / 2, 0, w, h);
    ctx.font = 'bold 20px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fff';
    ctx.fillText(title, cx, 20, w - 24);
    if (view.galleryScore) ctx.fillText(view.galleryScore, cx, 42, w - 24);
    drawTopLists(ctx, view, cx, 60, w);
    ctx.restore();
    return;
  }
  const lost = lostBreakdown(g);
  const pts = score(g);
  const k = Math.min(1, Math.max(0.55, width / 620)); // shrink text and spacing on narrow (portrait) screens
  const maxW = width * 0.94;
  const font = (px, bold) => `${bold ? 'bold ' : ''}${Math.round(px * k)}px sans-serif`;
  const cx = width / 2;
  const top = Math.max(0, height / 2 - 110 * k - 20);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  // Lay out the lines first so the backdrop can be sized to fit them.
  const lines = [];
  const add = (text, px, bold, gap) => {
    ctx.font = font(px, bold);
    for (const t of wrapText(ctx, text, maxW)) lines.push({ t, f: ctx.font, gap });
  };
  add(g.daily ? 'Daily challenge complete!' : 'Level complete!', 36, true, 46);
  add(`Boxes in zones: ${pts + lost.crash + lost.oil + lost.square} − crashes ${lost.crash}${lost.oil ? ` − oil ${lost.oil}` : ''} − ${g.hard ? 'wonkiness' : 'squareness'} ${lost.square} = ${pts}`, 18, false, 26);
  add(`Time ${formatTime(g.scoreTime ?? g.time)}: −${timePenalty(g.scoreTime ?? g.time)} (1 point per 10 s)`, 18, false, 32);
  add(`Final score: ${finalScore(pts, g.scoreTime ?? g.time)}`, 22, true, 34);
  add(g.daily ? (view.touch ? 'Tap to return to the start screen' : 'Press Enter to return to the start screen') : view.round ? 'Waiting for the next round' : view.touch ? 'Tap to continue to the next level' : 'Press Enter for the next level', 20, false, 36);
  let y = top + 20;
  const ys = lines.map((l, i) => (y += (i ? lines[i - 1].gap * k : 36 * k)));
  const listY = y + 20 * k;
  const listH = 18 * 11 + 6;
  const boxH = Math.min(height - top, listY + listH + 10 - top);
  ctx.fillStyle = 'rgba(0,0,0,0.65)';
  ctx.fillRect(0, top, width, boxH);
  ctx.fillStyle = '#fff';
  lines.forEach((l, i) => { ctx.font = l.f; ctx.fillText(l.t, cx, ys[i], maxW); });
  drawTopLists(ctx, view, cx, listY, Math.max(width / 2, Math.min(width, 540)));
}

// Splits text on spaces into lines no wider than maxWidth (a single overlong word stays on its own line).
function wrapText(ctx, text, maxWidth) {
  const out = [];
  let cur = '';
  for (const w of text.split(' ')) {
    const next = cur ? `${cur} ${w}` : w;
    if (cur && ctx.measureText(next).width > maxWidth) { out.push(cur); cur = w; } else cur = next;
  }
  if (cur) out.push(cur);
  return out;
}

// Balanced wrap for the shift-report caption: same line count cap as greedy
// wrapText, but breaks are chosen (DP over words, squared-slack cost) so
// lines come out even and a statement never ends on a lone orphaned word
// when any same-count breaking avoids it. A short last line is penalised
// too, less heavily. Falls back to the unwrapped text without measureText.
export function wrapBalanced(ctx, text, maxWidth) {
  if (!text) return [];
  if (!ctx.measureText) return [text];
  const words = text.split(' ').filter(Boolean);
  if (words.length < 2) return [text];
  const greedyCount = wrapText(ctx, text, maxWidth).length;
  if (greedyCount < 2) return [text];
  const spaceW = ctx.measureText(' ').width;
  const wordW = words.map((w) => ctx.measureText(w).width);
  // Prefix widths: lineWidth(i, j) = words i..j-1 joined with spaces.
  const prefix = [0];
  for (const w of wordW) prefix.push(prefix.at(-1) + w + spaceW);
  const lineWidth = (i, j) => prefix[j] - prefix[i] - spaceW;
  const M2 = maxWidth * maxWidth;
  const memo = new Map();
  const solve = (i, used) => {
    if (i === words.length) return { cost: 0, breaks: [] };
    const key = i * 100 + used;
    if (memo.has(key)) return memo.get(key);
    let best = null;
    for (let j = i + 1; j <= words.length; j++) {
      const w = lineWidth(i, j);
      if (w > maxWidth && j > i + 1) break; // overlong single word may stay
      const last = j === words.length;
      if (!last && used + 1 >= greedyCount) continue; // never more lines than greedy
      const slack = Math.max(0, maxWidth - w);
      let cost = slack * slack * (last ? 0.25 : 1);
      if (last && j - i === 1) cost += 4 * M2; // widow: lone closing word
      else if (last && w < 0.3 * maxWidth) cost += 0.5 * M2; // merely short
      const rest = solve(j, used + 1);
      if (!rest) continue;
      cost += rest.cost;
      if (!best || cost < best.cost) best = { cost, breaks: [j, ...rest.breaks] };
    }
    memo.set(key, best);
    return best;
  };
  const solved = solve(0, 0);
  if (!solved) return wrapText(ctx, text, maxWidth);
  const out = [];
  let start = 0;
  for (const end of solved.breaks) {
    out.push(words.slice(start, end).join(' '));
    start = end;
  }
  return out;
}
