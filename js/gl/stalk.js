// Springy headlight stalks: each lamp tip is a damped spring hanging off the mast, kicked by the truck's own acceleration.
// Purely cosmetic (no collision); state lives here per truck so the model and the lights read the same sway within a frame.
import { FL } from '../forklift.js';

export const STALK_BASE_X = FL.front - 0.05, STALK_BASE_Y = 0.38;
export const STALK_TIP_X = FL.front + 0.1, STALK_TIP_Y = 0.74;
const K = 190, C = 6, GAIN = 5, MAX = 0.28, STEP = 1 / 120;
const states = new Map();

// Tip displacement from rest in the truck's local frame ({x forward, y left}), shared by both stalks (mirrored on y).
export function stalkSway(g) {
  const f = g.fl, id = g.truck.id, now = performance.now() / 1000;
  let st = states.get(id);
  if (!st || now - st.t > 0.25 || Math.hypot(f.x - st.px, f.y - st.py) > 2) {
    st = { t: now, px: f.x, py: f.y, vx: 0, vy: 0, ox: 0, oy: 0, ovx: 0, ovy: 0, out: { x: 0, y: 0 } };
    states.set(id, st);
  }
  const dt = now - st.t;
  if (dt < 0.002) return st.out;
  const vx = (f.x - st.px) / dt, vy = (f.y - st.py) / dt;
  const ax = (vx - st.vx) / dt, ay = (vy - st.vy) / dt;
  Object.assign(st, { t: now, px: f.x, py: f.y, vx, vy });
  for (let n = Math.max(1, Math.round(dt / STEP)), h = dt / n; n > 0; n--) {
    st.ovx += (-K * st.ox - C * st.ovx - GAIN * ax) * h;
    st.ovy += (-K * st.oy - C * st.ovy - GAIN * ay) * h;
    st.ox += st.ovx * h;
    st.oy += st.ovy * h;
    const m = Math.hypot(st.ox, st.oy);
    if (m > MAX) { st.ox *= MAX / m; st.oy *= MAX / m; }
  }
  const c = Math.cos(f.a), s = Math.sin(f.a);
  st.out = { x: st.ox * c + st.oy * s, y: -st.ox * s + st.oy * c };
  return st.out;
}
