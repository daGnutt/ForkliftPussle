import { addBotMeshes } from '../bot/render.js';
import { beaconState, bots } from '../bot/common.js';
import { beaconPulse } from '../bot/state.js';
import { beaconLightsOn } from '../beacon-lights.js';
import { inspectorFlashlight, truckPhotoDriverTurn } from '../bot/inspector.js';
import { repairBeaconState, repairBeaconGlow } from '../bot/sorterbot.js';
import { decalsEnabled, floorDecals, floorGrateDecal, overheadDecals, skidMark } from '../decals.js';
import { doorBeaconSignals, doorBeaconStrength } from '../doorbeacons.js';
import { animatedDoors, BOGIE, numberRects, rampDecals, TRUCK_H, truckBays, truckFloorArt, truckGeom, truckPaint, truckRoofs, yardRects } from '../endless.js';
import { FL, toWorld } from '../forklift.js';
import { crashBlink, dropLift, fallView, isGhost, isParked, isSolved, liftedHf, otherTrucksShown, stackZ, truckPopScale, zoneDone, zoneExt, zoneLabelPos } from '../game.js';
import { BARREL_COLOR, ZONE_COLORS } from '../level.js';
import { padPolys, REPAIR_MAST_H } from '../repair.js';
import { reverseLight } from '../revlight.js';
import { theme } from '../theme.js';
import { Mesh, parseColor, shade } from './mesh.js';
import { shadowsEnabled, shadowQuality } from './shadow.js';
import { addCabDisplay, addCarried, addFilmWrap, addForklift, addForks, addPallet, addStack, bareForksEnabled, BOX_H, CARRIAGE_LAMP_UP, LAMP_Y, PAL, ROOF_LAMP_X, ROOF_LAMP_Y, ROOF_LAMP_Z, TAIL_X, TAIL_Z, WALL_H } from './models.js';
import { povCamera, syncedChaseDriverCamera } from './camera.js';
import { addParticles, effectsEnabled } from './particles.js';
import { chargerDecal, paintWallDecals } from './wall-decals.js';

// Builds the meshes for the WebGL renderer. `mode` is 'pov' (cabin: ceiling, signs) or 'ov' (overview / third person:
// no ceiling). Walls are always full height; in 'ov' the renderer clips the ones on the camera side of the forklift
// (see `wallClip`). Static meshes depend only on the level and theme;
// dynamic ones (stacks, forklift, markings) are rebuilt every frame.

const OV_WALL_H = 1.1; // lowest height the camera-side walls are clipped to in 'ov'
export const WALL_LIGHT_OCCLUDER_Z = WALL_H - 0.25; // just below the height pass cutoff, so the ceiling remains excluded

// Clip for the static walls: [nx, ny, d, zMax] hides geometry with dot(xy, n) > d above zMax. The overview cuts every
// wall at OV_WALL_H (n = 0, d = -1 matches everything); the third-person view (`cam.chase`) shows them full height (null).
export function wallClip(cam) {
  return cam.chase ? null : [0, 0, -1, OV_WALL_H];
}
export const CEILING_HIDE_Z = WALL_H - 0.5;
export function ceilingClip(cam) {
  return cam.eye[2] >= CEILING_HIDE_Z ? [0, 0, -1e9, CEILING_HIDE_Z] : null;
}
export function renderMode(mode, cam) {
  return mode === 'pov' && ceilingClip(cam) ? 'ov' : mode;
}
export const CHARGER_H = 0.9;
const YEL = '#f4c414', RED = '#c62828', BLACK = '#1a1a1a';

const circlePts = (u, v, r, n = 18) => Array.from({ length: n }, (_, i) => [u + Math.cos((i / n) * Math.PI * 2) * r, v + Math.sin((i / n) * Math.PI * 2) * r]);

// Tops for the clipped part of each wall (at the clip height) so the cut walls look solid; the rectangle is cut
// to the clipped half-plane.
// Cabs are drawn into their own mesh that the wall clipping plane never cuts.
const isCab = (w) => w.truck && (w.truck.part === 'cab' || w.truck.part === 'wcab');

export function wallCaps(g, [nx, ny, d, z]) {
  const m = new Mesh();
  if (z >= WALL_H) return m;
  const grey = parseColor('#6d737a');
  for (let w of g.walls) {
    if (w.draw) w = { ...w, ...w.draw };
    if (w.charger || w.hidden || isCab(w) || (w.mast && z >= REPAIR_MAST_H)) continue;
    const col = w.mast ? parseColor('#ff2020') : w.truck ? parseColor(truckPaint(w.truck.color)) : grey;
    const pts = [[w.x, w.y], [w.x + w.w, w.y], [w.x + w.w, w.y + w.h], [w.x, w.y + w.h]], out = [];
    for (let i = 0; i < 4; i++) {
      const a = pts[i], b = pts[(i + 1) % 4], da = nx * a[0] + ny * a[1] - d, db = nx * b[0] + ny * b[1] - d;
      if (da > 0) out.push(a);
      if (da > 0 !== db > 0) out.push([a[0] + ((b[0] - a[0]) * da) / (da - db), a[1] + ((b[1] - a[1]) * da) / (da - db)]);
    }
    for (let i = 1; i + 1 < out.length; i++) m.tri([...out[0], z], [...out[i], z], [...out[i + 1], z], [0, 0, 1], col);
  }
  return m;
}

function wallLightOccluders(g) {
  const m = new Mesh(), z = WALL_LIGHT_OCCLUDER_Z, white = parseColor('#fff');
  for (let w of g.walls) {
    if (w.charger || w.truck || w.mast) continue;
    if (w.draw) w = { ...w, ...w.draw };
    m.quad([w.x, w.y, z], [w.x + w.w, w.y, z], [w.x + w.w, w.y + w.h, z], [w.x, w.y + w.h, z], [0, 0, 1], white);
  }
  return m;
}

// A truck cab facing `a` (0 east, PI/2 south, PI west): a tall cab at the trailer end, a lower hood in front with grille,
// bumper and headlights, side windows, mirrors and wheels. Shared by the delivery and the incoming lorries.
function addCab(sm, w, col, a) {
  const f = [Math.round(Math.cos(a)), Math.round(Math.sin(a))], l = [-f[1], f[0]], horiz = f[0] !== 0;
  const depth = horiz ? w.w : w.h, hw = (horiz ? w.h : w.w) / 2, cx = w.x + w.w / 2, cy = w.y + w.h / 2;
  const fx = cx + (f[0] * depth) / 2, fy = cy + (f[1] * depth) / 2; // centre of the front edge
  const pos = (t, lat = 0) => [fx - f[0] * t + l[0] * lat, fy - f[1] * t + l[1] * lat];
  const box = (t0, t1, hh, z0, z1, c, o, lat = 0) => { const [x, y] = pos((t0 + t1) / 2, lat); sm.cuboid(x, y, a, (t1 - t0) / 2, hh, z0, z1, c, o); };
  box(0, depth, hw, 0.3, 0.5, '#26292e', { top: false });
  box(0.8, depth, hw, 0.5, 2.6, col);
  box(0, 0.8, hw - 0.1, 0.5, 1.35, col);
  box(0.8, depth, hw + 0.01, 0.5, 0.65, shade(col, 0.7), { top: false, bottom: false });
  box(0.78, 0.82, hw - 0.25, 1.5, 2.3, '#1d2a38', { top: false, bottom: false });
  box(0.9, 1.7, hw + 0.01, 1.5, 2.25, '#1d2a38', { top: false, bottom: false });
  box(0.8, depth, hw, 2.6, 2.7, shade(col, 0.8));
  box(-0.02, 0.03, hw - 0.4, 0.7, 1.2, '#15171a', { top: false, bottom: false });
  box(0, 0.12, hw, 0.3, 0.6, '#c9ccd1');
  for (const s of [-1, 1]) {
    box(-0.03, 0.04, 0.2, 0.7, 0.95, '#fff6c0', { emissive: true }, s * (hw - 0.5));
    const [mx, my] = pos(0.8, s * (hw + 0.12));
    sm.cuboid(mx, my, a, 0.06, 0.1, 1.5, 2.1, '#15171a');
    const [wx, wy] = pos(1.4, s * (hw + 0.05));
    sm.wheel(wx, wy, 0.4, a, 0.4, 0.14, '#15171a');
  }
}

// Delivery truck panels: sides/cab in the bay colour on a dark skirt with wheels, rear doors (the gate) in light grey.
const TRUCK_SKIRT = 0.45;
function addTruckPart(sm, w, lift = 0) {
  if (w.truck.part === 'cab') { addCab(sm, w, parseColor(truckPaint(w.truck.color)), Math.PI / 2); return; }
  if (w.truck.part === 'wcab') { addCab(sm, w, parseColor(truckPaint(w.truck.color)), w.truck.side < 0 ? Math.PI : 0); return; }
  const { color, part } = w.truck, cx = w.x + w.w / 2, cy = w.y + w.h / 2, hl = w.w / 2, hw = w.h / 2;
  const body = part === 'gate' ? '#b9bec5' : part === 'back' ? shade(parseColor(truckPaint(color)), 0.7) : parseColor(truckPaint(color));
  const lo = lift * (TRUCK_H - 0.25); // a gate rolls up towards its header
  if (lo < 0.01) sm.cuboid(cx, cy, 0, hl, hw, 0, TRUCK_SKIRT, '#26292e', { top: false });
  sm.cuboid(cx, cy, 0, hl, hw, Math.max(TRUCK_SKIRT, lo), TRUCK_H, body, { bottom: false });
  if (part === 'gate' && hl > 0.2 && lo < 0.9) sm.cuboid(cx, cy, 0, hl - 0.15, hw + 0.01, 1 + lo, 1.15 + lo, '#7b8088', { top: false, bottom: false });
  if (part === 'left' || part === 'right') {
    const out = part === 'left' ? -1 : 1;
    for (const d of BOGIE) sm.wheel(cx + out * (hl + 0.05), w.y + d, 0.4, Math.PI / 2, 0.4, 0.14, '#15171a');
  }
  if (part === 'side') { // incoming trailer: the gate end is east (west dock) or west (east dock)
    for (const d of BOGIE) sm.wheel(w.truck.side < 0 ? w.x + w.w - d : w.x + d, cy + w.truck.lat * (hw + 0.05), 0.4, 0, 0.4, 0.14, '#15171a');
  }
}

// Ramp: a flat decal (grey with yellow edge stripes) on the floor.
function addRampDecal(tm, r) {
  const x1 = r.x + r.w, y1 = r.y + r.h;
  tm.poly([[r.x, r.y], [x1, r.y], [x1, y1], [r.x, y1]], 0.004, parseColor('#7b8088'));
  const stripes = r.east ? [[r.x, r.y, x1, r.y + 0.12], [r.x, y1 - 0.12, x1, y1]] : [[r.x, r.y, r.x + 0.12, y1], [x1 - 0.12, r.y, x1, y1]];
  for (const [ax, ay, bx, by] of stripes) tm.poly([[ax, ay], [bx, ay], [bx, by], [ax, by]], 0.0045, parseColor('#f4c414'));
  if (r.num) for (const q of numberRects(r)) tm.poly([[q.x, q.y], [q.x + q.w, q.y], [q.x + q.w, q.y + q.h], [q.x, q.y + q.h]], 0.0048, parseColor('#f4f4f4'));
}

// The factory's roller door: horizontal steel slats up to the wall height, a yellow bottom bar and a dark top box.
// `lift` (0 shut .. 1 open) raises the bar and bunches the slats up under the box.
function addRollerDoor(sm, w, lift = 0) {
  const cx = w.x + w.w / 2, cy = w.y + w.h / 2, hl = w.w / 2, hw = w.h / 2, bar = 0.3, box = 0.35, n = 12;
  const z0 = lift * (WALL_H - box - bar - 0.02);
  sm.cuboid(cx, cy, 0, hl, hw, z0, z0 + bar, '#f4c414', { bottom: false });
  const s = (WALL_H - bar - box - z0) / n;
  for (let i = 0; i < n; i++) sm.cuboid(cx, cy, 0, hl, hw, z0 + bar + i * s, z0 + bar + (i + 1) * s, i & 1 ? '#aeb5bd' : '#c9cfd6', { top: false, bottom: false });
  sm.cuboid(cx, cy, 0, hl + 0.02, hw + 0.04, WALL_H - box, WALL_H, '#3b4048');
}

function repairFilmSource(r, m) {
  if (!r) return null;
  const cx = m.x + m.w / 2, cy = m.y + m.h / 2, dx = r.x - cx, dy = r.y - cy;
  if (!dx && !dy) return null;
  const nx = Math.abs(dx) / m.w >= Math.abs(dy) / m.h ? Math.sign(dx) : 0;
  const ny = nx ? 0 : Math.sign(dy);
  return { x: cx + nx * m.w / 2, y: cy + ny * m.h / 2, nx, ny };
}

// One wall rectangle: sides in 1-tile segments with a checker tint, plus decals in cabin mode.
function addWall(sm, tm, g, w, mode) {
  if (w.hidden) return;
  if (w.draw) w = { ...w, ...w.draw };
  const top = WALL_H;
  const cx = w.x + w.w / 2, cy = w.y + w.h / 2;
  if (w.mast) {
    sm.cuboid(cx, cy, 0, w.w / 2, w.h / 2, 0, REPAIR_MAST_H, '#ff2020', { bottom: false });
    const p = repairFilmSource(g.repair, w);
    if (p) {
      const x = p.x + p.nx * 0.002, y = p.y + p.ny * 0.002, tx = -p.ny * 0.04, ty = p.nx * 0.04;
      sm.quad([x - tx, y - ty, REPAIR_MAST_H * 0.45], [x + tx, y + ty, REPAIR_MAST_H * 0.45],
        [x + tx, y + ty, REPAIR_MAST_H - 0.02], [x - tx, y - ty, REPAIR_MAST_H - 0.02], [p.nx, p.ny, 0], parseColor('#101317'));
    }
    return;
  }
  if (w.charger) {
    sm.cuboid(cx, cy, 0, w.w / 2, w.h / 2, 0, CHARGER_H, '#c62828', { bottom: false });
    addChargerSigns(tm, w);
    return;
  }
  if (w.truck) { addTruckPart(sm, w); return; }
  if (w.roller) { addRollerDoor(sm, w); return; }
  const p = [[w.x, w.y], [w.x + w.w, w.y], [w.x + w.w, w.y + w.h], [w.x, w.y + w.h]];
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = p[i], [bx, by] = p[(i + 1) % 4];
    const ex = bx - ax, ey = by - ay, len = Math.hypot(ex, ey);
    const nx = ey / len, ny = -ex / len;
    const mx = (ax + bx) / 2, my = (ay + by) / 2;
    if (mx < -0.01 || my < -0.01 || mx > g.w + 0.01 || my > g.h + 0.01) continue; // faces of the border walls pointing out of the level
    const n = Math.ceil(len);
    for (let k = 0; k < n; k++) {
      const q0 = [ax + (ex * k) / n, ay + (ey * k) / n], q1 = [ax + (ex * (k + 1)) / n, ay + (ey * (k + 1)) / n];
      const tile = Math.floor((q0[0] + q0[1] + q1[0] + q1[1]) / 2);
      const col = parseColor(tile & 1 ? '#5d646e' : '#555b64');
      sm.quad([q0[0], q0[1], 0], [q1[0], q1[1], 0], [q1[0], q1[1], top], [q0[0], q0[1], top], [nx, ny, 0], col);
      if (mode === 'pov') sm.quad([q0[0], q0[1], WALL_H - 0.14], [q1[0], q1[1], WALL_H - 0.14], [q1[0], q1[1], WALL_H], [q0[0], q0[1], WALL_H], [nx, ny, 0], shade(col, 0.7));
      if (!decalsEnabled() || Math.hypot(q1[0] - q0[0], q1[1] - q0[1]) < 0.9) continue;
      const side = [q0, q1];
      const pen = {
        shape: (uv, fill) => tm.vpoly(q1[0], q1[1], q0[0], q0[1], nx, ny, 0.004, uv, fill),
        box: (u0, v0, u1, v1, fill) => pen.shape([[u0, v0], [u1, v0], [u1, v1], [u0, v1]], fill),
        disc: (u, v, r, fill) => pen.shape(circlePts(u, v, r), fill),
        tri: (u, v, r, fill) => pen.shape([[u, v + r], [u + r * 0.95, v - r * 0.55], [u - r * 0.95, v - r * 0.55]], fill),
      };
      paintWallDecals(g, pen, { side, mx: (q0[0] + q1[0]) / 2, my: (q0[1] + q1[1]) / 2, k, n });
    }
  }
  sm.quad([w.x, w.y, top], [w.x + w.w, w.y, top], [w.x + w.w, w.y + w.h, top], [w.x, w.y + w.h, top], [0, 0, 1], parseColor('#6d737a'));
}

// High-voltage warning on each charger side and on its top.
function addChargerSigns(tm, w) {
  const edges = [[[w.x, w.y], [w.x + w.w, w.y]], [[w.x + w.w, w.y], [w.x + w.w, w.y + w.h]], [[w.x + w.w, w.y + w.h], [w.x, w.y + w.h]], [[w.x, w.y + w.h], [w.x, w.y]]];
  for (const [a, b] of edges) {
    const ex = b[0] - a[0], ey = b[1] - a[1], len = Math.hypot(ex, ey), nx = ey / len, ny = -ex / len;
    const pen = { shape: (uv, fill) => tm.vpoly(a[0], a[1], b[0], b[1], nx, ny, 0.004, uv, fill) };
    chargerDecal(pen);
  }
  const cx = w.x + w.w / 2, cy = w.y + w.h / 2, r = Math.min(w.w, w.h) * 0.38;
  tm.poly([[cx, cy - r], [cx + r * 0.95, cy + r * 0.6], [cx - r * 0.95, cy + r * 0.6]], CHARGER_H + 0.004, YEL);
}

function addCeiling(sm, g) {
  const c = parseColor('#3d424a');
  sm.quad([0, 0, WALL_H], [0, g.h, WALL_H], [g.w, g.h, WALL_H], [g.w, 0, WALL_H], [0, 0, -1], c);
  for (let x = 0; x <= g.w; x += 4) sm.cuboid(x, g.h / 2, Math.PI / 2, g.h / 2, 0.07, WALL_H - 0.14, WALL_H, '#262a30', { top: false });
  for (let y = 0; y <= g.h; y += 4) sm.cuboid(g.w / 2, y, 0, g.w / 2, 0.07, WALL_H - 0.14, WALL_H, '#262a30', { top: false });
  if (!decalsEnabled()) return;
  const { lights, fans } = overheadDecals(g);
  for (const l of lights) {
    sm.cuboid(l.x, l.y, l.a, 0.9, 0.14, WALL_H - 0.1, WALL_H - 0.02, '#4a4f57');
    sm.cuboid(l.x, l.y, l.a, 0.84, 0.1, WALL_H - 0.125, WALL_H - 0.1, '#fff8d6', { emissive: true, top: false });
  }
  for (const f of fans) {
    sm.cuboid(f.x, f.y, 0, 0.025, 0.025, WALL_H - 0.35, WALL_H, '#2c3036');
    sm.cuboid(f.x, f.y, 0, 0.12, 0.12, WALL_H - 0.45, WALL_H - 0.33, '#2c3036');
    for (let i = 0; i < 4; i++) {
      const a = f.a + (i * Math.PI) / 2;
      sm.cuboid(f.x + Math.cos(a) * 0.6, f.y + Math.sin(a) * 0.6, a, 0.48, 0.1, WALL_H - 0.43, WALL_H - 0.41, '#8c939b');
    }
  }
}

// Truck roofs over each trailer's cargo area, from the parts' current positions: always in the cabin view, in the overview
// only while the gate is closed (trucks arriving and leaving).
function addTruckRoofs(sm, g, mode) {
  for (const r of truckRoofs(g)) {
    if (mode === 'ov' && !r.closed) continue;
    const c = parseColor(truckPaint(r.color)), z = mode === 'ov' ? TRUCK_H + 0.01 : TRUCK_H; // overview: just above the wall tops, which would z-fight with a coplanar roof
    sm.quad([r.x0, r.y0, z], [r.x0, r.y1, z], [r.x1, r.y1, z], [r.x1, r.y0, z], [0, 0, mode === 'pov' ? -1 : 1], c);
  }
}

// Doorway trim: hazard-striped jamb posts with amber beacons, plus (cabin view only) a header beam and lamp; purely visual.
// The overview gets shorter posts so they stay under the clipped walls.
function addDoorways(sm, g, mode) {
  if (!decalsEnabled()) return;
  const k = mode === 'ov' ? 0.45 : 1;
  for (const d of g.doors || []) {
    const cx = d.x + d.w / 2, cy = d.y + d.h / 2, vert = d.h > d.w, len = vert ? d.h : d.w, th = vert ? d.w : d.h;
    const place = (u, v) => (vert ? [cx + v, cy + u] : [cx + u, cy + v]);
    for (const su of [-1, 1]) {
      for (const sv of [-1, 1]) {
        const [x, y] = place(su * (len / 2 - 0.07), sv * (th / 2 - 0.07));
        for (let i = 0; i < 4; i++) sm.cuboid(x, y, 0, 0.07, 0.07, i * 0.5 * k, (i * 0.5 + 0.5) * k, i & 1 ? '#262626' : '#f4c414');
        sm.cuboid(x, y, 0, 0.07, 0.07, 2 * k, 2.05 * k, '#262626');
      }
    }
    if (mode === 'ov') continue;
    const n = Math.floor(len / 0.6);
    const [mx, my] = place(0, 0);
    sm.cuboid(mx, my, 0, vert ? th / 2 - 0.1 : 0.5, vert ? 0.5 : th / 2 - 0.1, WALL_H - 0.4, WALL_H - 0.35, '#402800', { emissive: true, top: false }); // header lamp at the 25% idle floor
    for (let i = 0; i < n; i++) {
      const [x, y] = place(-len / 2 + (i + 0.5) * (len / n), 0);
      const hl = vert ? th / 2 : len / n / 2, hw = vert ? len / n / 2 : th / 2;
      sm.cuboid(x, y, 0, hl, hw, WALL_H - 0.35, WALL_H - 0.05, i & 1 ? '#262626' : '#f4c414', { top: false });
    }
  }
}


// Doorway beacons are dynamic: amber far-side proximity warning, red
// truck-side wrong-way strobe (doorbeacons.js). Posts/header stay static.
function addDoorBeacons(om, g, mode) {
  if (!decalsEnabled() || !g.doors?.length) return;
  const k = mode === 'ov' ? 0.45 : 1;
  const signals = doorBeaconSignals(g);
  g.doors.forEach((d, index) => {
    const cx = d.x + d.w / 2, cy = d.y + d.h / 2, vert = d.h > d.w, len = vert ? d.h : d.w, th = vert ? d.w : d.h;
    const place = (u, v) => (vert ? [cx + v, cy + u] : [cx + u, cy + v]);
    for (const su of [-1, 1]) {
      for (const sv of [-1, 1]) {
        const [x, y] = place(su * (len / 2 - 0.07), sv * (th / 2 - 0.07));
        const kind = signals[index].red.includes(sv) ? 'red'
          : signals[index].amber.includes(sv) ? 'amber' : 'steady';
        const strength = doorBeaconStrength(kind, g.clock || 0);
        const full = strength === 1;
        // 100% / 25% of the base colour, emissive at both strengths so
        // the floor renders the same in light and dark themes.
        const color = kind === 'red' ? (full ? '#ff3030' : '#400c0c')
          : full ? '#ffa000' : '#402800';
        const hs = kind === 'red' && full ? 0.072 : 0.056;
        om.cuboid(x, y, 0, hs, hs, 2.05 * k, 2.25 * k, color, { emissive: true });
      }
    }
  });
}

// Floor, grid, decals, area tints (transparent layer, drawn over the floor with a depth offset).
function addFloor(sm, tm, g, mode) {
  const t = theme();
  sm.quad([0, 0, 0], [g.w, 0, 0], [g.w, g.h, 0], [0, g.h, 0], [0, 0, 1], parseColor(t.floor));
  const grid = parseColor(mode === 'pov' ? t.povGrid : t.grid), gw = mode === 'pov' ? 0.02 : 0.03;
  for (let x = 0; x <= g.w; x++) tm.poly([[x - gw, 0], [x + gw, 0], [x + gw, g.h], [x - gw, g.h]], 0, grid);
  for (let y = 0; y <= g.h; y++) tm.poly([[0, y - gw], [g.w, y - gw], [g.w, y + gw], [0, y + gw]], 0, grid);
  if (decalsEnabled()) for (const d of floorDecals(g)) tm.poly(d.pts, 0, d.fill);
  for (const y of g.endless ? yardRects() : []) tm.poly([[y.x, y.y], [y.x + y.w, y.y], [y.x + y.w, y.y + y.h], [y.x, y.y + y.h]], 0.002, parseColor('#2c2f33'));
  for (const b of truckBays(g)) {
    const t = truckGeom(b);
    truckFloorArt(t.floor).forEach(({ pts, fill }, i) => tm.poly(pts, 0.003 + 0.0005 * (i % 2), parseColor(fill)));
  }
  for (const r of rampDecals(g)) addRampDecal(tm, r);
  for (const a of g.areas) {
    const c = parseColor(ZONE_COLORS[a.color]);
    tm.poly([[a.x - 0.3, a.y - 0.3], [a.x + a.w + 0.3, a.y - 0.3], [a.x + a.w + 0.3, a.y + a.h + 0.3], [a.x - 0.3, a.y + a.h + 0.3]], 0, [c[0], c[1], c[2], 0.12]);
  }
}

const cache = new WeakMap();

// { opaque, trans, cabs } meshes that only change with the level, theme and decal switch.
export function staticMeshes(g, mode) {
  const key = [theme(), decalsEnabled(), mode, g.layoutVersion || 0];
  let e = cache.get(g);
  if (!e) cache.set(g, (e = {}));
  const hit = e[mode];
  if (hit && hit.key.every((k, i) => k === key[i])) return hit;
  const sm = new Mesh(), tm = new Mesh(), cm = new Mesh();
  addFloor(sm, tm, g, mode);
  // overview: a trailer with its gate closed (arriving or leaving) is one solid block, so its walls skip the clipping plane (not a dock's gate: that is the warehouse's own loading bay door)
  const solid = new Set(mode === 'ov' ? truckBays(g).filter((b) => b.gateClosed).flatMap((b) => Object.values(b.parts).filter((w) => !(b.dock && w === b.parts.gate))) : []);
  for (const w of g.walls) { if (mode === 'pov' && w.lift !== undefined) continue; if (isCab(w) || solid.has(w)) addTruckPart(cm, w); else addWall(sm, tm, g, w, mode); }
  if (mode === 'pov') addCeiling(sm, g);
  addTruckRoofs(cm, g, mode);
  addDoorways(sm, g, mode);
  return (e[mode] = { key, opaque: sm, trans: tm, cabs: cm, lightOccluders: wallLightOccluders(g) });
}

const revAlpha = (g) => 0.45 + 0.2 * Math.sin(g.clock * 14);

function parkingCorners(g) {
  const p = g.parking, hx = (FL.front - FL.back) / 2 + 0.2, hy = FL.halfW + 0.2;
  const c = Math.cos(p.a), s = Math.sin(p.a);
  const at = (u, v) => [p.x + u * c - v * s, p.y + u * s + v * c];
  return { hx, hy, at };
}

// Stroke font for the floor-painted zone counts: polylines on a 2x4 grid (y down).
const GLYPHS = {
  '×': [[[0, 1], [2, 3]], [[2, 1], [0, 3]]],
  0: [[[0, 0], [2, 0], [2, 4], [0, 4], [0, 0]]],
  1: [[[0, 1], [1, 0], [1, 4]]],
  2: [[[0, 0], [2, 0], [2, 2], [0, 2], [0, 4], [2, 4]]],
  3: [[[0, 0], [2, 0], [2, 4], [0, 4]], [[0, 2], [2, 2]]],
  4: [[[0, 0], [0, 2], [2, 2]], [[2, 0], [2, 4]]],
  5: [[[2, 0], [0, 0], [0, 2], [2, 2], [2, 4], [0, 4]]],
  6: [[[2, 0], [0, 0], [0, 4], [2, 4], [2, 2], [0, 2]]],
  7: [[[0, 0], [2, 0], [2, 4]]],
  8: [[[0, 0], [2, 0], [2, 4], [0, 4], [0, 0]], [[0, 2], [2, 2]]],
  9: [[[2, 2], [0, 2], [0, 0], [2, 0], [2, 4], [0, 4]]],
};

// Text painted flat on the floor, centred on (cx, cy), `u` world units per grid step; strokes are `t` thick.
function floorText(tm, str, cx, cy, u, t, z, color) {
  const adv = 3.2 * u, x0 = cx - ((str.length - 1) * adv + 2 * u) / 2, y0 = cy - 2 * u;
  [...str].forEach((ch, i) => {
    for (const line of GLYPHS[ch] || []) {
      for (let k = 1; k < line.length; k++) {
        const [ax, ay] = [x0 + i * adv + line[k - 1][0] * u, y0 + line[k - 1][1] * u];
        const [bx, by] = [x0 + i * adv + line[k][0] * u, y0 + line[k][1] * u];
        const len = Math.hypot(bx - ax, by - ay), dx = ((bx - ax) / len) * t / 2, dy = ((by - ay) / len) * t / 2;
        const nx = -dy, ny = dx;
        tm.poly([[ax - dx + nx, ay - dy + ny], [bx + dx + nx, by + dy + ny], [bx + dx - nx, by + dy - ny], [ax - dx - nx, ay - dy - ny]], z, color);
      }
    }
  });
}

function addMarks(tm, g, mode) {
  for (const [i, z] of g.zones.entries()) {
    const done = g.photoDone ? g.photoDone[i] : zoneDone(g, z), e = zoneExt(z), c = parseColor(ZONE_COLORS[z.color]);
    if (mode === 'ov' && !done) {
      const txt = `×${z.count}`;
      const lp = zoneLabelPos(g, z);
      floorText(tm, txt, lp.x, lp.y, 0.1, 0.16, 0.003, '#fff');
      floorText(tm, txt, lp.x, lp.y, 0.1, 0.07, 0.005, '#000');
    }
    tm.poly([[z.x - e.x, z.y - e.y], [z.x + e.x, z.y - e.y], [z.x + e.x, z.y + e.y], [z.x - e.x, z.y + e.y]], 0, [c[0], c[1], c[2], done ? 0.8 : 0.47]);
    tm.frame(z.x - e.x, z.y - e.y, z.x + e.x, z.y + e.y, 0.07, 0, c);
    if (z.color === BARREL_COLOR && decalsEnabled()) {
      for (const [i, d] of floorGrateDecal(z.x, z.y).entries()) tm.poly(d.pts, i ? 0.01 : 0.008, parseColor(d.fill));
    }
  }
  const ready = g.photoDone ? g.photoDone.every(Boolean) : isSolved(g);
  const { hx, hy, at } = parkingCorners(g);
  const col = ready ? parseColor('#66bb6a') : parseColor('#bdbdbd');
  const fillA = ready ? (isParked(g) ? 0.6 : 0.4) : 0.33;
  tm.poly([at(-hx, -hy), at(hx, -hy), at(hx, hy), at(-hx, hy)], 0, [col[0], col[1], col[2], fillA]);
  const bar = (u0, v0, u1, v1) => tm.poly([at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)], 0, col);
  const t = 0.07;
  bar(-hx, -hy, hx, -hy + t); bar(-hx, hy - t, hx, hy); bar(-hx, -hy + t, -hx + t, hy - t); bar(hx - t, -hy + t, hx, hy - t);
  bar(-0.25, -0.35, -0.13, 0.35); bar(-0.25, -0.35, 0.15, -0.23); bar(-0.25, -0.05, 0.15, 0.07); bar(0.15, -0.35, 0.27, 0.07);
  if (ready) tm.poly([at(hx - 0.15, 0), at(hx - 0.75, -0.45), at(hx - 0.75, 0.45)], 0, col);
  if (g.repair) {
    for (const q of padPolys(g.repair)) tm.poly(q.pts, 0.012, [...parseColor(q.hex).slice(0, 3), q.alpha]);
    // Drain grate on the turntable disc itself, like the barrel drop zones:
    // a leaking barrel being repaired drips into it, not onto the floor.
    // Small, raised a hair above the disc, and spinning with it (r.ang
    // drives the disc spokes in padPolys).
    if (decalsEnabled()) for (const [i, d] of floorGrateDecal(g.repair.x, g.repair.y, 0.55, g.repair.ang || 0).entries()) tm.poly(d.pts, i ? 0.016 : 0.014, parseColor(d.fill));
  }
}

export function addRepairFilm(tm, g) {
  const r = g.repair;
  if (!r?.on || !r.mast || !effectsEnabled() || g.photoScene) return;
  const box = g.stacks.find((s) => s.pen?.[0] && !s.pen[0].wide && Math.hypot(s.x - r.x, s.y - r.y) < 0.5
    && (s.layers.length === 1 || (s.layers.length === 2 && s.pen[0].barrelPart === 'base' && s.pen[1]?.barrelPart === 'top')));
  if (!box) return;
  const source = repairFilmSource(r, r.mast);
  if (!source) return;
  const start = { x: source.x + source.nx * 0.004, y: source.y + source.ny * 0.004 };
  const rot = box.rots?.[0] ?? box.a ?? 0, co = Math.cos(rot), si = Math.sin(rot);
  const corners = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]
    .map(([u, v]) => ({ x: box.x + u * co - v * si, y: box.y + u * si + v * co }));
  // The positive rotation winds film onto the counterclockwise side of this tangent.
  const end = corners.find((p) => corners.every((q) =>
    (p.x - start.x) * (q.y - p.y) - (p.y - start.y) * (q.x - p.x) >= -1e-9));
  if (!end) return;
  const length = Math.hypot(end.x - start.x, end.y - start.y);
  if (length < 1e-9) return;
  const bend = Math.min(...corners.map((p) => Math.hypot(p.x - start.x, p.y - start.y))) / length;
  if (bend < 1e-9) return;
  // Reach box height before the closest corner so the sheet doesn't jump at a tangent handoff.
  const point = (u, v) => {
    const t = Math.min(1, u / bend), low = REPAIR_MAST_H * 0.45 * (1 - t) + (PAL + BOX_H * 0.12) * t;
    const high = (REPAIR_MAST_H - 0.02) * (1 - t) + (PAL + BOX_H) * t;
    return [start.x + (end.x - start.x) * u, start.y + (end.y - start.y) * u, low + (high - low) * v];
  };
  const strip = (lo, hi, bottom, top, color) =>
    tm.quad(point(lo, bottom), point(hi, bottom), point(hi, top), point(lo, top), [0, 0, 0], color);
  const film = [0.8, 0.92, 1, 0.2];
  strip(0, bend, 0, 1, film);
  strip(bend, 1, 0, 1, film);
  const spacing = 0.3, phase = ((((r.ang || 0) * 2 / Math.PI) % 1) + 1) % 1 * spacing;
  for (let row = 0; row < 4; row++) {
    const v = 0.12 + row * 0.2;
    for (let d = phase + (row % 2) * spacing / 2 - spacing; d < length; d += spacing) {
      const lo = Math.max(0, d / length), hi = Math.min(1, (d + 0.18) / length);
      if (hi <= lo) continue;
      const color = [0.86, 0.96, 1, 0.16];
      if (lo < bend) strip(lo, Math.min(hi, bend), v, v + 0.014, color);
      if (hi > bend) strip(Math.max(lo, bend), hi, v, v + 0.014, color);
    }
  }
  if (!box.pen[0].tape && !box.pen[0].barrelPart) addFilmWrap(tm, box.x, box.y, rot, PAL);
}

// Beacon on the repair mast (see repairBeaconState for the state
// table): green/blue breathe or flash for manual service, a wedge
// counter-rotating against the turntable while a box is repaired
// (blue-flash manual, amber sorter job), red double-beat when a
// stack is the player's problem, dark when the pad is empty. It lives
// in the dynamic mesh, which the renderer draws with wall clipping
// off, so Overview can never clip it. The uncapped dome and the
// rotating wedge on its top stay fully visible from above as well as
// from the side.
export function addRepairBeacon(om, g) {
  const r = g.repair;
  if (!r?.mast) return;
  const x = r.mast.x + r.mast.w / 2, y = r.mast.y + r.mast.h / 2;
  const state = repairBeaconState(g);
  const clock = g.clock || 0;
  const glow = repairBeaconGlow(state, clock);
  const lit = glow.intensity > 0.25;
  om.cylinder(x, y, REPAIR_MAST_H, REPAIR_MAST_H + 0.05, 0.145, '#23262b', 18);
  const dome = state ? shade(parseColor(glow.color), 0.35 + 0.65 * glow.intensity) : '#6b5636';
  const domeTop = REPAIR_MAST_H + 0.22;
  om.cylinder(x, y, REPAIR_MAST_H + 0.05, domeTop, 0.13, dome, 18, 0, { emissive: lit });
  if (glow.wedge) {
    // The rotating wedge rides on the dome top and reaches just past its
    // rim: one revolution per second, readable from above and the side.
    // It counter-rotates against the turntable, whose box turns at
    // +2 rad/s (repair.js SPIN), so beacon and box always spin opposite.
    const a = -clock * Math.PI * 2;
    om.cuboid(x + Math.cos(a) * 0.075, y + Math.sin(a) * 0.075, a, 0.065, 0.035,
      domeTop - 0.02, domeTop + 0.035, '#ffe9b0', { emissive: true });
  }
}

function addRevLight(tm, g) {
  const L = theme().dark ? null : reverseLight(g); // dark mode uses real white reverse lights instead
  if (!L) return;
  const a = revAlpha(g);
  const fan = (scale, z, color) => {
    const at = (p) => [L.ox + (p.x - L.ox) * scale, L.oy + (p.y - L.oy) * scale, z];
    for (let i = 0; i < L.pts.length; i++) {
      tm.tri([L.ox, L.oy, z], at(L.pts[i]), at(L.pts[(i + 1) % L.pts.length]), [0, 0, 1], color);
    }
  };
  fan(1, 0.004, [41 / 255, 121 / 255, 1, a]);
  fan(0.45, 0.006, [144 / 255, 202 / 255, 249 / 255, a]);
  const n = L.pts.length;
  for (let i = 0; i < n; i++) {
    const p = L.pts[i], q = L.pts[(i + 1) % n];
    if (!p.wall || !q.wall || Math.abs(p.x - q.x) > 0.5 || Math.abs(p.y - q.y) > 0.5) continue;
    const c = [41 / 255, 121 / 255, 1, a * 0.8];
    tm.quad([p.x, p.y, 0], [q.x, q.y, 0], [q.x, q.y, q.climb], [p.x, p.y, p.climb], [0, 0, 0], c);
  }
}

// Soft contact shadows under the forklift and the stacks.
function addBlobShadows(tm, g) {
  const dark = [0, 0, 0, 0.26];
  const sq = (x, y, r, a, h) => {
    const c = Math.cos(r), s = Math.sin(r), at = (u, v) => [x + 0.07 + u * c - v * s, y + 0.09 + u * s + v * c];
    tm.poly([at(-h, -h), at(h, -h), at(h, h), at(-h, h)], 0.002, [0, 0, 0, a]);
  };
  for (const s of g.stacks) sq(s.x + (s.offs?.[0]?.x || 0), s.y + (s.offs?.[0]?.y || 0), s.rots?.[0] || 0, 0.26, 0.53);
  if (g.truck.gone) return;
  const f = g.fl, W = FL.halfW, c = toWorld(f, (FL.back + FL.front) / 2, 0);
  const co = Math.cos(f.a), si = Math.sin(f.a), hl = (FL.front - FL.back) / 2;
  const at = (u, v) => [c.x + 0.08 + u * co - v * si, c.y + 0.1 + u * si + v * co];
  tm.poly([at(-hl, -W), at(hl, -W), at(hl, W), at(-hl, W)], 0.002, dark);
}

// Point-light budget shared by headlights, sparks and beacons.
export const LIGHT_MAX = 24;

// Dark mode: headlights, reverse and brake lights; the ceiling fixtures are only decals, the room's glow is ambient (`DARK_LIGHT`).
const HEAD_I = 1.1, FORK_I = 0.5, WARM = [1, 0.95, 0.8];
function darkLights(g, eye) {
  const out = [];
  const trucks = [...(!g.truck.gone ? [g] : []), ...otherTrucksShown(g).filter((t) => !isGhost(g, t.truck.id))];
  for (const t of trucks) truckLights(t, out);
  for (const l of out) l.d = Math.hypot(l.x - eye[0], l.y - eye[1]);
  return out.sort((p, q) => Number(!!q.lowShadow) - Number(!!p.lowShadow) || p.d - q.d).slice(0, LIGHT_MAX);
}

// Headlights: two shadow-casting spots on the outer front corners of the overhead guard, aimed at the floor ~7 tiles ahead so the
// beam clears a carried load; their decay is flatter than the default so close cargo isn't blown out next to the floor ahead.
// A dim non-shadow-casting spot on the fork carriage lights the pallet slots.
function truckLights(g, out, headsOnly = false) {
  const f = g.fl, c = Math.cos(f.a), s = Math.sin(f.a);
  const lamp = (lx, ly, z, r, col, dir, cone, opts = {}) => {
    const p = toWorld(f, lx, ly);
    out.push({ x: p.x, y: p.y, z, r, col, dir, cone, ...opts });
  };
  const aim = (fx, fy, fz) => [c * fx - s * fy, s * fx + c * fy, fz];
  const alert = crashBlink(g);
  const mergeHeadlights = !headsOnly && shadowQuality() === 'low';
  for (const side of mergeHeadlights ? [0] : [-1, 1]) {
    const scale = mergeHeadlights ? 2 : 1;
    const color = alert ? [1.4, 0.07, 0.04] : WARM.map((v) => v * HEAD_I);
    lamp(ROOF_LAMP_X, side * ROOF_LAMP_Y, ROOF_LAMP_Z, alert ? 8 : 15, color.map((v) => v * scale), aim(7, -side * 0.3, -ROOF_LAMP_Z), 0.78,
      { decay: 1.1, ...(mergeHeadlights && { lowShadow: true }) });
  }
  lamp(FL.tineX0 - 0.1, 0, (g.hf || 0) * (BOX_H + PAL) + CARRIAGE_LAMP_UP, alert ? 3 : 4, alert ? [0.4, 0.02, 0.01] : WARM.map((v) => v * FORK_I), aim(1, 0, -0.45), 0.8, { noShadow: true, decay: 1.2 });
  if (headsOnly) return;
  const back = [-c * 0.8, -s * 0.8, -0.6];
  for (const side of [-1, 1]) lamp(TAIL_X, side * LAMP_Y, TAIL_Z, 1.8, [0.5, 0.05, 0.03], back, 0.2); // idle tail glow
  if (f.gear === 'R') {
    const mergeReverse = shadowQuality() === 'low';
    for (const side of mergeReverse ? [0] : [-1, 1]) {
      const scale = mergeReverse ? 2 : 1;
      lamp(TAIL_X, side * LAMP_Y, TAIL_Z, 4.5, [0.9 * scale, 0.9 * scale, 0.95 * scale], back, 0.45,
        mergeReverse ? { lowShadow: true } : {});
    }
  }
  if (f.brake) for (const side of [-1, 1]) lamp(TAIL_X, side * LAMP_Y, TAIL_Z, 2.2, [0.8, 0.1, 0.06], back, 0.3);
}

// One merged red point light per wrong-way door side, pulsed in exact
// sync with the truck-side beacon strobe. Reserved ahead of sparks/bot
// beacons in dynamicMeshes so the warning survives the shared budget;
// still governed by the beacon-lights preference and decals switch.
function doorRedLights(g, eye) {
  if (!beaconLightsOn() || !decalsEnabled() || !g.doors?.length) return [];
  if (doorBeaconStrength('red', g.clock || 0) !== 1) return []; // light only in the 100% phase
  const signals = doorBeaconSignals(g), out = [];
  g.doors.forEach((d, index) => {
    if (!signals[index].red.length) return;
    const cx = d.x + d.w / 2, cy = d.y + d.h / 2, vert = d.h > d.w, th = vert ? d.w : d.h;
    for (const sv of signals[index].red) {
      const v = sv * (th / 2 + 0.08);
      const x = vert ? cx + v : cx, y = vert ? cy : cy + v;
      const dist = Math.hypot(x - eye[0], y - eye[1]);
      if (dist > 25) continue;
      out.push({ x, y, z: 2.15, r: 4.2, col: [1.25, 0.045, 0.035], d: dist, noShadow: true, decay: 1.3 });
    }
  });
  return out.sort((p, q) => p.d - q.d);
}

// A coloured glow from each bot's lit light-bar side, in its beacon colour.
function beaconLights(g, eye) {
  if (!beaconLightsOn()) return [];
  const side = beaconPulse(g) ? -1 : 1, out = [];
  const mastState = repairBeaconState(g);
  if (mastState && g.repair?.mast) {
    const x = g.repair.mast.x + g.repair.mast.w / 2, y = g.repair.mast.y + g.repair.mast.h / 2;
    const glow = repairBeaconGlow(mastState, g.clock || 0);
    if (glow.intensity > 0.25) {
      const col = parseColor(glow.color).slice(0, 3).map((v) => v * 0.55 * glow.intensity);
      out.push({ x, y, z: REPAIR_MAST_H + 0.12, r: 3.2, col, d: Math.hypot(x - eye[0], y - eye[1]), noShadow: true, decay: 1.4 });
    }
  }
  for (const bot of bots(g)) {
    const beacon = beaconState(bot, undefined, g.clock);
    if (!beacon.emissive) continue;
    const c = Math.cos(bot.a), sn = Math.sin(bot.a);
    const x = bot.x - sn * side * 0.16, y = bot.y + c * side * 0.16;
    const d = Math.hypot(x - eye[0], y - eye[1]);
    if (d > 25) continue;
    const col = parseColor(beacon.color).slice(0, 3).map((v) => v * 0.55 * (beacon.intensity ?? 1));
    out.push({ x, y, z: 0.9, r: 3.2, col, d, noShadow: true, decay: 1.4 });
  }
  return out.sort((p, q) => p.d - q.d);
}

// Per-frame meshes: { opaque, trans, lights } for the game state `g` seen from `eye` ([x, y]).
// Skid marks and oil only change when driven over, leaked or cleaned, so
// cache their mesh and rebuild only when the dirt signature changes.
let dirtCache = { key: null, mesh: null };
function dirtMesh(g) {
  let key = 0;
  for (const m of g.skidMarks || []) key = (key * 31 + Math.round((m.x + m.y * 57 + m.a * 131) * 100) + Math.round((m.left ?? 1) * 50)) | 0;
  for (const o of g.oil || []) key = (key * 31 + Math.round((o.x + o.y * 57) * 100) + Math.round(o.r * 200)) | 0;
  key = `${(g.skidMarks || []).length}/${(g.oil || []).length}/${key}`;
  if (dirtCache.key === key) return dirtCache.mesh;
  const tm = new Mesh();
  for (const m of g.skidMarks || []) {
    const d = skidMark(m);
    tm.poly(d.pts, 0.006, d.fill);
  }
  for (const oil of g.oil || []) {
    tm.disc(oil.x, oil.y, 0.008, oil.r, 'rgba(12,22,22,0.72)', 20);
    tm.disc(oil.x - oil.r * 0.22, oil.y - oil.r * 0.12, 0.009, oil.r * 0.38, 'rgba(180,205,190,0.22)', 12);
  }
  dirtCache = { key, mesh: tm };
  return tm;
}

const reusableOpaqueMesh = new Mesh();
const reusableTransparentMesh = new Mesh();
export function dynamicMeshes(g, mode, eye, driverCamera = null, reusable = false) {
  const om = reusable ? reusableOpaqueMesh.reset() : new Mesh();
  const tm = reusable ? reusableTransparentMesh.reset() : new Mesh();
  const truckCamera = (t) => {
    const look = t.truck.cameraLook;
    if (look?.chase) return syncedChaseDriverCamera(t, look);
    return povCamera(t, 1, 1, look, look ? look.autoHead !== false : true);
  };
  // Truck-portrait driver turn: visual only, derived from the synced scan
  // state on every client. The truck's cameraLook is read for the base
  // pose and never written, so multiplayer sync is untouched. Photo
  // scenes carry the turn baked into their frozen cameraLook instead.
  const portraitDriverCamera = (t, baseCamera) => {
    if (g.photoScene) return baseCamera;
    const turn = truckPhotoDriverTurn(g, t.truck.id);
    if (!turn) return baseCamera;
    const r = baseCamera?.pose?.r;
    const baseYaw = r ? Math.atan2(-r[0], r[1]) - t.fl.a : 0;
    const delta = Math.atan2(Math.sin(turn.targetYaw - baseYaw),
      Math.cos(turn.targetYaw - baseYaw));
    return povCamera(t, 1, 1, { yaw: baseYaw + delta * turn.ease, pitch: 0 }, false);
  };
  tm.append(dirtMesh(g), 0, 0, 0, 0);
  addBotMeshes(om, tm, g);
  for (const st0 of g.stacks) {
    const st = fallView(g, st0, false); // GL tilts a leaning group about its pivot
    const ghost = !g.truck.gone && st.ghost?.includes(g.truck.id);
    if (ghost) tm.alpha = 0.4;
    addStack(ghost ? tm : om, tm, st.x, st.y, st.rots || [], st.layers, stackZ(st), st.offs, st.dropFrom ?? 0,
      dropLift(g, st), st.pen, st.forkLean, st.body ? { q: st.body.q, z: st.body.z - st.body.hz } : st.pose || null);
    tm.alpha = 1;
  }
  for (const pallet of g.palletBodies || []) {
    om.pose = tm.pose = { x: pallet.x, y: pallet.y, z: pallet.z, q: pallet.q };
    addPallet(om, pallet.x, pallet.y, 0, pallet.z - pallet.hz, pallet.ownerPen || {}, true);
    om.pose = tm.pose = null;
  }
  addRepairFilm(tm, g);
  addRepairBeacon(om, g);
  if (!g.truck.gone) addCarried(om, tm, g);
  if (mode === 'pov') for (const { w } of animatedDoors(g)) { if (w.roller) addRollerDoor(om, w, w.lift); else addTruckPart(om, w, w.lift); }
  for (const t of otherTrucksShown(g)) {
    const ghost = isGhost(g, t.truck.id), m = ghost ? tm : om;
    if (ghost) tm.alpha = 0.4;
    const popScale = truckPopScale(g, t.truck.id);
    const lift = (liftedHf(t) ?? 0) * (BOX_H + PAL);
    const transform = popScale < 1 ? { x: t.fl.x, y: t.fl.y, z: lift, scale: popScale } : null;
    om.transform = tm.transform = transform;
    addCarried(m, tm, t);
    addForklift(m, t, portraitDriverCamera(t, truckCamera(t)), false, mode === 'ov'); // roof display: overview/chase only, not cabin
    addCabDisplay(m, t); // A-pillar box is part of the model: on every truck, in every view
    addForks(m, t);
    om.transform = tm.transform = null;
    tm.alpha = 1;
  }
  const bare = mode === 'pov' && !g.photoScene && bareForksEnabled();
  if (!g.truck.gone) {
    // The subject's own live cabin view skips the turn (the head is hidden
    // there and the torso must not fight the player's look); the captured
    // photo still bakes it. Every other view turns live.
    const ownCab = mode === 'pov' && !g.photoScene;
    const baseCamera = driverCamera || truckCamera(g);
    if (!bare) addForklift(om, g, ownCab ? baseCamera : portraitDriverCamera(g, baseCamera),
      mode === 'pov' && !g.photoScene, mode === 'ov');
    addForks(om, g, bare);
    // Cabin A-pillar display: part of the model in every view (chase/overview/minimap too,
    // too small to read there), outside the body branch so bare forks keeps it (box only
    // there; the bracket arm needs the pillar the setting hides).
    addCabDisplay(om, g, !bare);
  }
  addDoorBeacons(om, g, mode);
  addMarks(tm, g, mode);
  if (!shadowsEnabled()) addBlobShadows(tm, g);
  if (!g.truck.gone) addRevLight(tm, g);
  const sparkLights = g.photoScene ? [] : addParticles(om, tm, g, eye);
  const flashlight = g.photoScene ? g.photoLight : g.hatch && inspectorFlashlight(g.inspector, g);
  const lights = flashlight ? [flashlight] : [];
  const doorLights = g.photoScene ? [] : doorRedLights(g, eye).slice(0, LIGHT_MAX - lights.length);
  if (theme().dark) lights.push(...darkLights(g, eye).slice(0, Math.max(0, LIGHT_MAX - lights.length - doorLights.length)));
  if (!theme().dark) for (const t of [...(!g.truck.gone ? [g] : []), ...otherTrucksShown(g)]) if (crashBlink(t)) truckLights(t, lights, true);
  lights.length = Math.min(lights.length, Math.max(0, LIGHT_MAX - doorLights.length));
  lights.push(...doorLights);
  lights.push(...sparkLights.slice(0, Math.max(0, LIGHT_MAX - lights.length)));
  lights.push(...beaconLights(g, eye).slice(0, Math.max(0, LIGHT_MAX - lights.length)));
  return { opaque: om, trans: tm, lights };
}
