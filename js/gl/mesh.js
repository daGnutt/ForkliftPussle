// Triangle batch builder for the WebGL renderer. Vertex = position(3) normal(3) colour rgba(4).
// A zero normal marks an unlit (emissive) vertex. Pure data, no DOM.

const STRIDE = 10;

const colorCache = new Map();
// '#rgb', '#rrggbb', '#rrggbbaa', 'rgb(a)(r,g,b,a)' or [r,g,b,a] (0..1) -> [r,g,b,a] in 0..1.
export function parseColor(c) {
  if (Array.isArray(c)) return c;
  let v = colorCache.get(c);
  if (v) return v;
  let m;
  if (c[0] === '#') {
    let h = c.slice(1);
    if (h.length === 3) h = [...h].map((ch) => ch + ch).join('');
    v = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
    v.push(h.length >= 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1);
  } else if ((m = /rgba?\(([^)]+)\)/.exec(c))) {
    const p = m[1].split(',').map(Number);
    v = [p[0] / 255, p[1] / 255, p[2] / 255, p.length > 3 ? p[3] : 1];
  } else v = [1, 0, 1, 1];
  colorCache.set(c, v);
  return v;
}

export function hsl(h, s, l, a = 1) {
  const k = (n) => (n + h / 30) % 12, f = (n) => l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4), a];
}

export const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t];
export const shade = (c, k) => [Math.min(1, c[0] * k), Math.min(1, c[1] * k), Math.min(1, c[2] * k), c[3]];

export class Mesh {
  constructor() { this.a = new Float32Array(STRIDE * 1024); this.reset(); } // `alpha` scales opacity; `transform` scales geometry around a world point

  reset() {
    this.n = 0;
    this.alpha = 1;
    this.transform = null;
    this.tilt = undefined;
    this.pose = null;
    return this;
  }

  get count() { return this.n / STRIDE; }

  // Exact rigid-body pose: rotate about pose centre by quaternion q, then
  // translate to pose centre. Geometry is built around the body centre.
  posePoint(p) {
    const pose = this.pose, q = pose.q;
    const x = p[0] - pose.x, y = p[1] - pose.y, z = p[2] - pose.z;
    const [qx, qy, qz, qw] = q;
    const uvx = qy * z - qz * y, uvy = qz * x - qx * z, uvz = qx * y - qy * x;
    const uuvx = qy * uvz - qz * uvy, uuvy = qz * uvx - qx * uvz, uuvz = qx * uvy - qy * uvx;
    return [pose.x + x + 2 * (qw * uvx + uuvx), pose.y + y + 2 * (qw * uvy + uuvy), pose.z + z + 2 * (qw * uvz + uuvz)];
  }
  poseNormal(n) {
    const [qx, qy, qz, qw] = this.pose.q;
    const uvx = qy * n[2] - qz * n[1], uvy = qz * n[0] - qx * n[2], uvz = qx * n[1] - qy * n[0];
    const uuvx = qy * uvz - qz * uvy, uuvy = qz * uvx - qx * uvz, uuvz = qx * uvy - qy * uvx;
    return [n[0] + 2 * (qw * uvx + uuvx), n[1] + 2 * (qw * uvy + uuvy), n[2] + 2 * (qw * uvz + uuvz)];
  }

  append(mesh, x, y, z, angle, color = null) {
    const src = mesh.a, end = this.n + mesh.n;
    if (end > this.a.length) {
      let size = this.a.length;
      while (size < end) size *= 2;
      const a = new Float32Array(size); a.set(this.a); this.a = a;
    }
    const dst = this.a, co = Math.cos(angle), si = Math.sin(angle), tr = this.transform, alpha = this.alpha;
    for (let i = 0, j = this.n; i < mesh.n; i += STRIDE, j += STRIDE) {
      let px = x + src[i] * co - src[i + 1] * si, py = y + src[i] * si + src[i + 1] * co, pz = z + src[i + 2];
      let nx = src[i + 3] * co - src[i + 4] * si;
      let ny = src[i + 3] * si + src[i + 4] * co;
      let nz = src[i + 5];
      // Cached templates must obey the same exact pose/tilt as geometry
      // built vertex-by-vertex; otherwise a tumbling or resting rigid body
      // is stamped upright/flat even though its quaternion says otherwise.
      if (this.pose) {
        const p = this.posePoint([px, py, pz]); px = p[0]; py = p[1]; pz = p[2];
        if (nx || ny || nz) { const n = this.poseNormal([nx, ny, nz]); nx = n[0]; ny = n[1]; nz = n[2]; }
      }
      const tl = this.tilt;
      if (tl) {
        const turn = (a, b, c) => {
          const u = a * Math.cos(tl.r) + b * Math.sin(tl.r), v = -a * Math.sin(tl.r) + b * Math.cos(tl.r);
          const v2 = v * tl.c - c * tl.s, w2 = v * tl.s + c * tl.c;
          return [u * Math.cos(tl.r) - v2 * Math.sin(tl.r), u * Math.sin(tl.r) + v2 * Math.cos(tl.r), w2];
        };
        const p = turn(px - tl.x, py - tl.y, pz - tl.z);
        px = tl.x + p[0]; py = tl.y + p[1]; pz = tl.z + p[2] + tl.dz;
        if (nx || ny || nz) { const n = turn(nx, ny, nz); nx = n[0]; ny = n[1]; nz = n[2]; }
      }
      if (tr) { px = tr.x + (px - tr.x) * tr.scale; py = tr.y + (py - tr.y) * tr.scale; pz = tr.z + (pz - tr.z) * tr.scale; }
      dst[j] = px; dst[j + 1] = py; dst[j + 2] = pz;
      dst[j + 3] = nx;
      dst[j + 4] = ny;
      dst[j + 5] = nz;
      dst[j + 6] = color ? color[0] : src[i + 6];
      dst[j + 7] = color ? color[1] : src[i + 7];
      dst[j + 8] = color ? color[2] : src[i + 8];
      dst[j + 9] = (color ? color[3] : src[i + 9]) * alpha;
    }
    this.n = end;
  }

  vert(p, n, c) {
    if (this.pose) { p = this.posePoint(p); if (n[0] || n[1] || n[2]) n = this.poseNormal(n); }
    const tl = this.tilt;
    if (tl) {
      const turn = (a, b, c, k) => { // roll about the horizontal axis (cos r, sin r) through the box centre
        const u = a * Math.cos(tl.r) + b * Math.sin(tl.r), v = -a * Math.sin(tl.r) + b * Math.cos(tl.r);
        const v2 = v * tl.c - c * tl.s, w2 = v * tl.s + c * tl.c;
        return [u * Math.cos(tl.r) - v2 * Math.sin(tl.r), u * Math.sin(tl.r) + v2 * Math.cos(tl.r), w2 + k];
      };
      const q = turn(p[0] - tl.x, p[1] - tl.y, p[2] - tl.z, 0);
      p = [tl.x + q[0], tl.y + q[1], tl.z + q[2] + tl.dz];
      if (n[0] || n[1] || n[2]) n = turn(n[0], n[1], n[2], 0);
    }
    const tr = this.transform;
    if (tr) p = [tr.x + (p[0] - tr.x) * tr.scale, tr.y + (p[1] - tr.y) * tr.scale, tr.z + (p[2] - tr.z) * tr.scale];
    let a = this.a, i = this.n;
    if (i + STRIDE > a.length) { const b = new Float32Array(a.length * 2); b.set(a); this.a = a = b; }
    a[i] = p[0]; a[i + 1] = p[1]; a[i + 2] = p[2];
    a[i + 3] = n[0]; a[i + 4] = n[1]; a[i + 5] = n[2];
    a[i + 6] = c[0]; a[i + 7] = c[1]; a[i + 8] = c[2]; a[i + 9] = c[3] * this.alpha;
    this.n = i + STRIDE;
  }

  vert3(px, py, pz, nx, ny, nz, c) {
    if (this.pose) {
      const p = this.posePoint([px, py, pz]); px = p[0]; py = p[1]; pz = p[2];
      if (nx || ny || nz) { const n = this.poseNormal([nx, ny, nz]); nx = n[0]; ny = n[1]; nz = n[2]; }
    }
    const tl = this.tilt;
    if (tl) {
      const turn = (a, b, d, k) => {
        const u = a * Math.cos(tl.r) + b * Math.sin(tl.r), v = -a * Math.sin(tl.r) + b * Math.cos(tl.r);
        const v2 = v * tl.c - d * tl.s, w2 = v * tl.s + d * tl.c;
        return [u * Math.cos(tl.r) - v2 * Math.sin(tl.r), u * Math.sin(tl.r) + v2 * Math.cos(tl.r), w2 + k];
      };
      const q = turn(px - tl.x, py - tl.y, pz - tl.z, 0);
      px = tl.x + q[0]; py = tl.y + q[1]; pz = tl.z + q[2] + tl.dz;
      if (nx || ny || nz) {
        const qn = turn(nx, ny, nz, 0);
        nx = qn[0]; ny = qn[1]; nz = qn[2];
      }
    }
    const tr = this.transform;
    if (tr) {
      px = tr.x + (px - tr.x) * tr.scale;
      py = tr.y + (py - tr.y) * tr.scale;
      pz = tr.z + (pz - tr.z) * tr.scale;
    }
    let a = this.a, i = this.n;
    if (i + STRIDE > a.length) { const b = new Float32Array(a.length * 2); b.set(a); this.a = a = b; }
    a[i] = px; a[i + 1] = py; a[i + 2] = pz;
    a[i + 3] = nx; a[i + 4] = ny; a[i + 5] = nz;
    a[i + 6] = c[0]; a[i + 7] = c[1]; a[i + 8] = c[2]; a[i + 9] = c[3] * this.alpha;
    this.n = i + STRIDE;
  }

  tri3(ax, ay, az, bx, by, bz, cx, cy, cz, nx, ny, nz, c) {
    this.vert3(ax, ay, az, nx, ny, nz, c);
    this.vert3(bx, by, bz, nx, ny, nz, c);
    this.vert3(cx, cy, cz, nx, ny, nz, c);
  }

  quad3(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz, nx, ny, nz, c) {
    this.tri3(ax, ay, az, bx, by, bz, cx, cy, cz, nx, ny, nz, c);
    this.tri3(ax, ay, az, cx, cy, cz, dx, dy, dz, nx, ny, nz, c);
  }

  tri(p0, p1, p2, n, c) {
    this.vert(p0, n, c);
    this.vert(p1, n, c);
    this.vert(p2, n, c);
  }

  quad(p0, p1, p2, p3, n, c) {
    this.tri(p0, p1, p2, n, c);
    this.tri(p0, p2, p3, n, c);
  }

  // Prism: centre (x, y), heading rot, half length hl (along heading) and half width hw, heights z0..z1.
  // Sides are always built; opts.top / opts.bottom (default true) add the lids. opts.emissive: unlit.
  cuboid(x, y, rot, hl, hw, z0, z1, color, opts = {}) {
    const c = parseColor(color), co = Math.cos(rot), si = Math.sin(rot);
    const corners = [[-hl, -hw], [hl, -hw], [hl, hw], [-hl, hw]];
    const lit = !opts.emissive;
    for (let i = 0; i < 4; i++) {
      const [u0, v0] = corners[i], [u1, v1] = corners[(i + 1) % 4];
      const du = u1 - u0, dv = v1 - v0, len = Math.hypot(du, dv);
      const nu = dv / len, nv = -du / len;
      const n = lit ? [nu * co - nv * si, nu * si + nv * co, 0] : [0, 0, 0];
      const px0 = x + u0 * co - v0 * si, py0 = y + u0 * si + v0 * co;
      const px1 = x + u1 * co - v1 * si, py1 = y + u1 * si + v1 * co;
      this.quad3(px0, py0, z0, px1, py1, z0, px1, py1, z1,
        px0, py0, z1, n[0], n[1], n[2], c);
    }
    if (opts.top !== false) {
      const x00 = x - hl * co + hw * si, y00 = y - hl * si - hw * co;
      const x10 = x + hl * co + hw * si, y10 = y + hl * si - hw * co;
      const x11 = x + hl * co - hw * si, y11 = y + hl * si + hw * co;
      const x01 = x - hl * co - hw * si, y01 = y - hl * si + hw * co;
      this.quad3(x00, y00, z1, x10, y10, z1, x11, y11, z1,
        x01, y01, z1, lit ? 0 : 0, lit ? 0 : 0, lit ? 1 : 0, c);
    }
    if (opts.bottom !== false) {
      const x00 = x - hl * co + hw * si, y00 = y - hl * si - hw * co;
      const x10 = x + hl * co + hw * si, y10 = y + hl * si - hw * co;
      const x11 = x + hl * co - hw * si, y11 = y + hl * si + hw * co;
      const x01 = x - hl * co - hw * si, y01 = y - hl * si + hw * co;
      this.quad3(x00, y00, z0, x10, y10, z0, x11, y11, z0,
        x01, y01, z0, lit ? 0 : 0, lit ? 0 : 0, lit ? -1 : 0, c);
    }
  }

  // Cylinder lying along the local y axis (a wheel): centre (x, y, z), heading rot, radius r, half width hw.
  wheel(x, y, z, rot, r, hw, color, n = 12, spin = 0) {
    const c = parseColor(color), co = Math.cos(rot), si = Math.sin(rot);
    const at = (u, v, w) => [x + u * co - v * si, y + u * si + v * co, z + w];
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2 + spin, a1 = ((i + 1) / n) * Math.PI * 2 + spin;
      const u0 = Math.cos(a0) * r, w0 = Math.sin(a0) * r, u1 = Math.cos(a1) * r, w1 = Math.sin(a1) * r;
      const am = (a0 + a1) / 2, nu = Math.cos(am), nw = Math.sin(am);
      const nrm = [nu * co, nu * si, nw];
      this.quad(at(u0, -hw, w0), at(u1, -hw, w1), at(u1, hw, w1), at(u0, hw, w0), nrm, c);
      for (const s of [-1, 1]) this.tri(at(0, s * hw, 0), at(u0, s * hw, w0), at(u1, s * hw, w1), [-si * s, co * s, 0], shade(c, 0.8));
    }
  }

  cylinder(x, y, z0, z1, r, color, n = 16, rot = 0, { emissive = false } = {}) {
    const c = parseColor(color), points = Array.from({ length: n }, (_, i) => {
      const a = rot + (i * Math.PI * 2) / n;
      return [x + Math.cos(a) * r, y + Math.sin(a) * r];
    });
    for (let i = 0; i < n; i++) {
      const a = points[i], b = points[(i + 1) % n], dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
      this.quad([a[0], a[1], z0], [b[0], b[1], z0], [b[0], b[1], z1], [a[0], a[1], z1], emissive ? [0, 0, 0] : [dy / len, -dx / len, 0], c);
      this.tri([x, y, z1], [a[0], a[1], z1], [b[0], b[1], z1], emissive ? [0, 0, 0] : [0, 0, 1], c);
    }
  }

  // Flat polygon at height z facing up: a quad (convex) or a fan around the centroid (star-shaped).
  poly(pts, z, color, up = true) {
    if (pts.length < 3) return;
    const c = parseColor(color);
    if (pts.length === 4) {
      const n = [0, 0, up ? 1 : -1];
      this.quad([pts[0][0], pts[0][1], z], [pts[1][0], pts[1][1], z], [pts[2][0], pts[2][1], z], [pts[3][0], pts[3][1], z], n, c);
      return;
    }
    let cx = 0, cy = 0;
    for (const [px, py] of pts) { cx += px; cy += py; }
    cx /= pts.length;
    cy /= pts.length;
    const n = [0, 0, up ? 1 : -1], mid = [cx, cy, z];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      this.tri(mid, [a[0], a[1], z], [b[0], b[1], z], n, c);
    }
  }

  // Regular n-gon of radius r (light pools).
  disc(x, y, z, r, color, n = 16) {
    const pts = [];
    for (let i = 0; i < n; i++) pts.push([x + Math.cos((i * Math.PI * 2) / n) * r, y + Math.sin((i * Math.PI * 2) / n) * r]);
    this.poly(pts, z, color);
  }

  // Axis-aligned rectangle outline of width t drawn as four floor strips (x0,y0)-(x1,y1) at height z.
  frame(x0, y0, x1, y1, t, z, color) {
    this.poly([[x0, y0], [x1, y0], [x1, y0 + t], [x0, y0 + t]], z, color);
    this.poly([[x0, y1 - t], [x1, y1 - t], [x1, y1], [x0, y1]], z, color);
    this.poly([[x0, y0 + t], [x0 + t, y0 + t], [x0 + t, y1 - t], [x0, y1 - t]], z, color);
    this.poly([[x1 - t, y0 + t], [x1, y0 + t], [x1, y1 - t], [x1 - t, y1 - t]], z, color);
  }

  // Polygon on a vertical plane: points (u, v) with u along the segment (ax,ay)->(bx,by) (0..1) and v the height.
  // The plane is offset by `off` along (nx, ny) so it floats just above the surface.
  vpoly(ax, ay, bx, by, nx, ny, off, pts, color) {
    const c = parseColor(color);
    const p = pts.map(([u, v]) => [ax + (bx - ax) * u + nx * off, ay + (by - ay) * u + ny * off, v]);
    for (let i = 1; i + 1 < p.length; i++) this.tri(p[0], p[i], p[i + 1], [nx, ny, 0], c); // the wall normal makes decals take the scene lighting
  }

  floats() { return this.a.subarray(0, this.n); }
}
