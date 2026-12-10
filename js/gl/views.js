import { COLORS } from '../level.js';
import { hitLife, zoneDone, flaggedStacks } from '../game.js';
import { repairArrowWanted, repairHintOn, repairRouteTarget, colorRouteTarget, overviewGpsPositions, drawHintGlow, drawHintArrow, drawHintWrench, drawGpsEdgeArrows } from '../repairhint.js';
import { setTruckSpot } from '../photo.js';
import { label, drawFlag, labelRows, hitRows, honkers, drawHonk, pinHonk, drawBotSpeech } from './overlay.js';
import { povCamera, overviewCamera, overviewUp, OVERVIEW_YAW, chaseCamera, chaseDriverCamera, chaseCameraLook, groundFootprint, blendCameras } from './camera.js';
import { drawGl, glAvailable } from './renderer.js';
import { BOX_H, PAL } from './models.js';
import { drawWorldDebug } from '../debug.js';
import { clipPoint } from './mat.js';

// Screen-space glue between the WebGL scene and the 2D game canvas: view entry points and the text overlays
// (cabin zone counts, damage and score popups) that are drawn in 2D over the 3D image through the camera projection.

export { glAvailable };

// True if the segment (x0,y0)-(x1,y1) crosses no wall (so a label there is not hidden behind one).
function lineClear(g, x0, y0, x1, y1) {
  const dx = x1 - x0, dy = y1 - y0;
  for (const w of g.walls) {
    let t0 = 0, t1 = 1, hit = true;
    for (const [o, d, lo, hi] of [[x0, dx, w.x, w.x + w.w], [y0, dy, w.y, w.y + w.h]]) {
      if (Math.abs(d) < 1e-9) { if (o < lo || o > hi) { hit = false; break; } continue; }
      let a = (lo - o) / d, b = (hi - o) / d;
      if (a > b) [a, b] = [b, a];
      t0 = Math.max(t0, a);
      t1 = Math.min(t1, b);
      if (t0 > t1) { hit = false; break; }
    }
    if (hit) return false;
  }
  return true;
}

// Floor-level projector for the debug overlay (null for points behind the camera).
const floorProj = (proj) => (x, y) => { const p = proj(x, y, 0.06); return p && p[2] > 0.1 ? [p[0], p[1]] : null; };

// Cabin view into the css-px box (x, y, w, h). Returns false if WebGL is unavailable.
export function drawPov3d(ctx, g, x, y, w, h, dpr, look = null, autoHead = true, channel = 'main') {
  if (!glAvailable()) return false;
  const driverCamera = povCamera(g, w, h, look, autoHead);
  let cam = driverCamera;
  cam = swoopCamera(cam, 'pov', channel);
  cam.driverCamera = driverCamera;
  const proj = drawGl(ctx, g, 'pov', cam, x, y, dpr);
  if (!proj) return false;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  for (const z of g.zones) {
    if (zoneDone(g, z) || !lineClear(g, cam.eye[0], cam.eye[1], z.x, z.y)) continue;
    const p = proj(z.x, z.y, 0.9);
    if (!p || p[2] < 0.3 || p[2] > 60) continue;
    label(ctx, `×${z.count}`, p[0], p[1], Math.max(8, Math.min(48, (0.5 / p[2]) * (w / 2))), COLORS[z.color]);
  }
  if (g.debugBots) drawWorldDebug(ctx, g, floorProj(proj), g.debugOverlays);
  for (const hh of g.hits || []) {
    const k = (g.clock - hh.t) / hitLife(hh);
    const p = proj(hh.x, hh.y, hh.z * (BOX_H + PAL) + 0.3 + k * 0.8);
    if (!p) continue;
    ctx.globalAlpha = Math.max(0, 1 - k * k);
    labelRows(ctx, hitRows(hh), p[0], p[1], Math.max(10, Math.min(60, (0.45 / p[2]) * (w / 2))));
  }
  ctx.globalAlpha = 1;
  for (const f of flaggedStacks(g)) {
    const p = proj(f.x, f.y, f.h * (BOX_H + PAL) + 0.6);
    if (p && p[2] > 0.3 && p[2] < 60) drawFlag(ctx, f, p[0], p[1], Math.max(12, Math.min(70, (0.5 / p[2]) * (w / 2))), g.clock);
  }
  drawGpsEdgeArrows(ctx, g, x, y, w, h);
  for (const t of honkers(g)) {
    const rect = { x, y, w, h }, p = proj(t.fl.x, t.fl.y, 1.8);
    if (p) {
      const [sx, sy, sz] = pinHonk(p[0], p[1], p[2] > 60 ? 10 : Math.max(10, Math.min(60, (0.6 / p[2]) * (w / 2))), rect);
      drawHonk(ctx, t, g.clock, sx, sy, sz);
    } else {
      const c = clipPoint(cam.vp, t.fl.x, t.fl.y, 1.8), [sx, sy, sz] = pinHonk(0, 0, 60, rect, true, c[0] || 1e-6, -c[1]);
      drawHonk(ctx, t, g.clock, sx, sy, sz);
    }
  }
  drawBotSpeech(ctx, g, proj, w / 2);
  ctx.restore();
  ctx.strokeStyle = '#111';
  ctx.lineWidth = 3;
  ctx.strokeRect(x, y, w, h);
  return true;
}

// Swoop between the flat overview, chase camera and cabin: when the mode changes, the camera glides from the last drawn pose to the new one.
const SWOOP_S = 0.8;
export function createCameraSwoop() {
  const views = new Map(), playerViews = new WeakMap();
  return (cam, mode, channel = 'main', now = performance.now() / 1000) => {
    const states = typeof channel === 'object' && channel !== null ? playerViews : views;
    const state = states.get(channel) || {};
    if (state.last && state.last.mode !== mode) state.swoop = { from: state.last.cam, t0: now };
    let out = cam;
    if (state.swoop) {
      const k = Math.min(1, (now - state.swoop.t0) / SWOOP_S);
      if (k >= 1) state.swoop = null;
      else out = blendCameras(state.swoop.from, cam, k * k * (3 - 2 * k));
    }
    state.last = { mode, cam: out };
    states.set(channel, state);
    return out;
  };
}
const swoopCamera = createCameraSwoop();

// Overview into the css-px rect (rx, ry, rw, rh): centre (cx, cy) in tiles, s px per tile at the centre.
// `orbit` ({ yaw, tilt } radians, set by dragging) rotates/tilts the camera around the same centre (cx, cy); `chase` (tiles visible vertically) uses the
// third-person camera at floor position `eye2` (null: behind `heading`), looking at the tines' middle (cx, cy, s ignored); `orbit` then swings it around the truck.
// Returns false without WebGL, else true (chase: the floor footprint polygon, for the minimap).
// `onProject`, when supplied, receives the active world-to-screen projector for floating observer overlays.
export function drawOverview3d(ctx, g, rx, ry, rw, rh, cx, cy, s, dpr, orbit = null, chase = 0, heading = g.fl.a, eye2 = null, onProject = null, returnOverview = null, channel = 'main', onChaseLook = null, overviewYaw = OVERVIEW_YAW) {
  if (!glAvailable()) return false;
  let cam, foot = true;
  if (chase) {
    cam = chaseCamera(g, rw, rh, chase, heading, orbit, eye2);
    if (returnOverview) {
      const target = overviewCamera(returnOverview.cx, returnOverview.cy, returnOverview.tilesH, rw, rh, overviewUp(overviewYaw));
      const k = Math.max(0, Math.min(1, returnOverview.progress));
      cam = blendCameras(cam, target, k * k * (3 - 2 * k));
    }
    s = rh / chase;
    foot = groundFootprint(cam);
  } else if (orbit) {
    const co = Math.cos(orbit.yaw), si = Math.sin(orbit.yaw);
    cam = overviewCamera(cx, cy, rh / s, rw, rh, [si, -co], orbit.tilt);
  } else cam = overviewCamera(cx, cy, rh / s, rw, rh, overviewUp(overviewYaw));
  cam = swoopCamera(cam, chase ? 'chase' : 'ov', channel);
  if (chase) {
    foot = groundFootprint(cam);
    if (!g.photoScene) {
      cam.driverCamera = chaseDriverCamera(g);
      onChaseLook?.(chaseCameraLook(cam));
    }
  }
  const proj = drawGl(ctx, g, 'ov', cam, rx, ry, dpr);
  if (!proj) return false;
  if (onProject) onProject(proj);
  const tp = proj(g.fl.x, g.fl.y, 0.6), te = proj(g.fl.x + 2, g.fl.y, 0.6);
  if (!g.truck.gone && tp && te) setTruckSpot(tp[0], tp[1], Math.hypot(te[0] - tp[0], te[1] - tp[1]));
  ctx.save();
  ctx.beginPath();
  ctx.rect(rx, ry, rw, rh);
  ctx.clip();
  if (g.debugBots) drawWorldDebug(ctx, g, floorProj(proj), g.debugOverlays);
  for (const h of g.hits || []) {
    const k = (g.clock - h.t) / hitLife(h);
    const p = proj(h.x, h.y, h.z * (BOX_H + PAL) + 0.4 + k * 1.2);
    if (!p) continue;
    ctx.globalAlpha = Math.max(0, 1 - k * k);
    labelRows(ctx, hitRows(h), p[0], p[1], 0.55 * s);
  }
  ctx.globalAlpha = 1;
  const repairGps = !g.truck.gone && repairHintOn() && repairArrowWanted(g);
  const zoneTarget = !g.truck.gone && colorRouteTarget(g);
  const repairStationPoint = repairGps && g.repair && proj(g.repair.x, g.repair.y, 0.1);
  if (repairGps && g.repair && tp) {
    if (repairStationPoint) drawHintGlow(ctx, repairStationPoint[0], repairStationPoint[1], 2 * s, g.clock);
  }
  const repairTarget = repairGps && repairRouteTarget(g);
  const repairWaypoint = repairTarget && proj(repairTarget.x, repairTarget.y, 0.1);
  const repairPoint = repairWaypoint || repairStationPoint;
  const zonePoint = zoneTarget && proj(zoneTarget.x, zoneTarget.y, 0.1);
  const positions = tp && overviewGpsPositions(tp[0], tp[1], s, !!repairPoint, !!zonePoint);
  if (positions?.repair && repairPoint) {
    const { x, y } = positions.repair;
    const a = Math.atan2(repairPoint[1] - y, repairPoint[0] - x);
    drawHintArrow(ctx, x, y, a, 0.5 * s, g.clock, '#f57c00');
    drawHintWrench(ctx, (x + tp[0]) / 2, (y + tp[1]) / 2, Math.max(12, 0.5 * s));
  }
  if (positions?.zone && zonePoint) {
    const { x, y } = positions.zone;
    const a = Math.atan2(zonePoint[1] - y, zonePoint[0] - x);
    drawHintArrow(ctx, x, y, a, 0.5 * s, g.clock, COLORS[g.carried[0]]);
  }
  for (const f of flaggedStacks(g)) {
    const p = proj(f.x, f.y, f.h * (BOX_H + PAL) + 0.8);
    if (p) drawFlag(ctx, f, p[0], p[1], 0.9 * s, g.clock);
  }
  for (const t of honkers(g)) {
    const rect = { x: rx, y: ry, w: rw, h: rh }, p = proj(t.fl.x, t.fl.y, 1.8);
    if (p) {
      const [sx, sy, sz] = pinHonk(p[0], p[1], 0.7 * s, rect);
      drawHonk(ctx, t, g.clock, sx, sy, sz);
    } else {
      const c = clipPoint(cam.vp, t.fl.x, t.fl.y, 1.8), [sx, sy, sz] = pinHonk(0, 0, 0.7 * s, rect, true, c[0] || 1e-6, -c[1]);
      drawHonk(ctx, t, g.clock, sx, sy, sz);
    }
  }
  drawBotSpeech(ctx, g, proj, 0, Math.max(10, 0.3 * s));
  ctx.restore();
  return foot;
}

// Small look window (css px box x, y, w, h) centred on world (cx, cy) showing `tilesH` tiles vertically, with `up` pointing up the screen.
export function drawLook3d(ctx, g, x, y, w, h, cx, cy, tilesH, up, dpr) {
  if (!glAvailable()) return false;
  return !!drawGl(ctx, g, 'ov', overviewCamera(cx, cy, tilesH, w, h, up, 0.3), x, y, dpr);
}
