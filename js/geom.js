export const BOX_SCALE = 1;
export const BOX_HALF_X = BOX_SCALE / 2;
export const halfY = (pen) => BOX_SCALE * (pen?.wide ? 1 : 0.5);
export const LEVEL_H = 0.6, TINE_H = 0.05, PALLET_DECK_H = 0.03, FORK_CLEARANCE = 0.075;
export const PAL = TINE_H + PALLET_DECK_H + FORK_CLEARANCE * LEVEL_H;
export const BOX_H = LEVEL_H - PAL;

export const zoneExt = (z) => ({ x: (z.hx ?? 0.6) * 1.15, y: (z.hy ?? 0.6) * 1.15 });

export function palletRunnerDims(pen) {
  // The wide pallet straddles the tines between its two centre runners.
  const runners = [[0, pen?.wide ? 0.075 : 0.12], [-0.47, 0.03], [0.47, 0.03]];
  return (pen?.wide ? [-0.5, 0.5] : [0]).flatMap((slot) =>
    runners.map(([off, hw]) => [(slot + off) * BOX_SCALE, hw * BOX_SCALE]));
}

export function rectPoly(cx, cy, hx, hy, ang = 0) {
  const c = Math.cos(ang), s = Math.sin(ang);
  const xc = hx * c, xs = hx * s, yc = hy * c, ys = hy * s;
  return [
    { x: cx - xc + ys, y: cy - xs - yc },
    { x: cx + xc + ys, y: cy + xs - yc },
    { x: cx + xc - ys, y: cy + xs + yc },
    { x: cx - xc - ys, y: cy - xs + yc },
  ];
}

function center(p) {
  let x = 0, y = 0;
  for (const v of p) { x += v.x; y += v.y; }
  return { x: x / p.length, y: y / p.length };
}

// Separating axis test for two rectangles. Returns the unit normal pointing
// from b towards a and the penetration depth, or null when not overlapping.
// Scalar throughout: this runs per contact per tick, and the array/object
// churn of building axes and projections was measurable GC pressure.
export function sat(a, b) {
  let best = Infinity, bx = 0, by = 0;
  for (let i = 0; i < 4; i++) {
    const p = i < 2 ? a : b, u = p[i % 2], v = p[i % 2 + 1];
    const ex = v.x - u.x, ey = v.y - u.y;
    const l = Math.hypot(ex, ey) || 1;
    const ax = ey / l, ay = -ex / l;
    let minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity;
    for (const w of a) {
      const d = w.x * ax + w.y * ay;
      if (d < minA) minA = d;
      if (d > maxA) maxA = d;
    }
    for (const w of b) {
      const d = w.x * ax + w.y * ay;
      if (d < minB) minB = d;
      if (d > maxB) maxB = d;
    }
    const overlap = Math.min(maxA - minB, maxB - minA);
    if (overlap <= 0) return null;
    if (overlap < best) { best = overlap; bx = ax; by = ay; }
  }
  let cax = 0, cay = 0, cbx = 0, cby = 0;
  for (const w of a) { cax += w.x; cay += w.y; }
  for (const w of b) { cbx += w.x; cby += w.y; }
  // Centres scaled by vertex count; the sign is all that matters here.
  if ((cax / a.length - cbx / b.length) * bx + (cay / a.length - cby / b.length) * by < 0) { bx = -bx; by = -by; }
  return { x: bx, y: by, depth: best };
}

export function pointRectDist(px, py, r) {
  const dx = Math.max(r.x - px, 0, px - (r.x + r.w));
  const dy = Math.max(r.y - py, 0, py - (r.y + r.h));
  return Math.hypot(dx, dy);
}

// Intersection of two convex polygons (Sutherland-Hodgman clipping).
export function intersection(a, b) {
  const sgn = (p) => { let t = 0; for (let i = 0; i < p.length; i++) { const u = p[i], v = p[(i + 1) % p.length]; t += u.x * v.y - v.x * u.y; } return t >= 0 ? 1 : -1; };
  const k = sgn(b);
  let out = a;
  for (let i = 0; i < b.length && out.length; i++) {
    const p = b[i], q = b[(i + 1) % b.length];
    const side = (v) => k * ((q.x - p.x) * (v.y - p.y) - (q.y - p.y) * (v.x - p.x));
    const inp = out;
    out = [];
    for (let j = 0; j < inp.length; j++) {
      const u = inp[j], v = inp[(j + 1) % inp.length];
      const su = side(u), sv = side(v);
      if (su >= 0) out.push(u);
      if ((su >= 0) !== (sv >= 0)) {
        const t = su / (su - sv);
        out.push({ x: u.x + (v.x - u.x) * t, y: u.y + (v.y - u.y) * t });
      }
    }
  }
  return out;
}

export function intersectionCenter(a, b) {
  const points = intersection(a, b);
  return points.length ? center(points) : null;
}

// Area of the intersection of two convex polygons.
export function overlapArea(a, b) {
  const out = intersection(a, b);
  let area = 0;
  for (let i = 0; i < out.length; i++) { const u = out[i], v = out[(i + 1) % out.length]; area += u.x * v.y - v.x * u.y; }
  return Math.abs(area) / 2;
}
