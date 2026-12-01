// Springy headlight stalks: each lamp tip is a damped spring hanging off the mast, kicked by the truck's own acceleration.
// The tips collide with walls and tall stacks (they get bent aside, then spring back) but never push anything.
// State lives here per truck and side so the model and the lights read the same sway within a frame.
import { FL, toWorld } from '../forklift.js';
import { rectPoly, sat, BOX_HALF_X, halfY, LEVEL_H } from '../geom.js';

export const STALK_BASE_X = FL.front - 0.05, STALK_BASE_Y = 0.38;
export const STALK_TIP_X = FL.front + 0.1, STALK_TIP_Y = 0.74;
const LAMP_Z = 1.4, TIP_R = 0.07;
const K = 190, C = 6, GAIN = 5, MAX = 0.28, STEP = 1 / 120;
const states = new Map();

// Solid polygons at lamp height: every wall, and stacks tall enough to reach the lamps.
function obstacles(g) {
  const src = g.walls ? g : g.root || g;
  const out = (src.walls || []).map((w) => w.poly);
  for (const s of src.stacks || []) {
    if (s.layers.length * LEVEL_H > LAMP_Z - 0.05) out.push(rectPoly(s.x, s.y, BOX_HALF_X, halfY(s.pen?.[0]), s.a || 0));
  }
  return out;
}

// Tip displacements from rest in the truck's local frame: [left, right] of {x forward, y left}.
export function stalkSway(g, now = performance.now() / 1000) {
  const f = g.fl, id = g.truck.id;
  let st = states.get(id);
  if (!st || now - st.t > 0.25 || Math.hypot(f.x - st.px, f.y - st.py) > 2) {
    const side = () => ({ ox: 0, oy: 0, ovx: 0, ovy: 0 });
    st = { t: now, px: f.x, py: f.y, vx: 0, vy: 0, sides: [side(), side()], out: [{ x: 0, y: 0 }, { x: 0, y: 0 }] };
    states.set(id, st);
  }
  const dt = now - st.t;
  if (dt < 0.002) return st.out;
  const vx = (f.x - st.px) / dt, vy = (f.y - st.py) / dt;
  const ax = (vx - st.vx) / dt, ay = (vy - st.vy) / dt;
  Object.assign(st, { t: now, px: f.x, py: f.y, vx, vy });
  const solid = obstacles(g), c = Math.cos(f.a), s = Math.sin(f.a);
  st.out = [-1, 1].map((side, i) => {
    const q = st.sides[i], rest = toWorld(f, STALK_TIP_X, side * STALK_TIP_Y);
    for (let n = Math.max(1, Math.round(dt / STEP)), h = dt / n; n > 0; n--) {
      q.ovx += (-K * q.ox - C * q.ovx - GAIN * ax) * h;
      q.ovy += (-K * q.oy - C * q.ovy - GAIN * ay) * h;
      q.ox += q.ovx * h;
      q.oy += q.ovy * h;
      const m = Math.hypot(q.ox, q.oy);
      if (m > MAX) { q.ox *= MAX / m; q.oy *= MAX / m; }
      const tip = rectPoly(rest.x + q.ox, rest.y + q.oy, TIP_R, TIP_R, f.a);
      for (const w of solid) {
        const hit = sat(tip, w);
        if (!hit) continue;
        q.ox += hit.x * hit.depth;
        q.oy += hit.y * hit.depth;
        const vn = q.ovx * hit.x + q.ovy * hit.y;
        if (vn < 0) { q.ovx -= vn * hit.x; q.ovy -= vn * hit.y; }
      }
    }
    return { x: q.ox * c + q.oy * s, y: -q.ox * s + q.oy * c };
  });
  return st.out;
}
