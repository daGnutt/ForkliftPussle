import { BOX_H, PAL } from './geom.js';

// Pure photo framing shared by the photo camera (gl/photoview.js) and the
// inspector's flashlight (bot/inspector.js), so the beam width can match the
// picture width without either importing the other. `photo.layers` may be a
// layer array (a taken photo) or a count (a scan in progress); `photo.scene`
// marks a real captured scene, whose distance is used as-is.
export const PHOTO_W = 400, PHOTO_H = 300;
const CAM_H = 0.2;

export function photoFraming(photo, w = PHOTO_W, h = PHOTO_H) {
  const layers = Math.max(1, Array.isArray(photo.layers) ? photo.layers.length : photo.layers || 1);
  const stackHeight = layers * (BOX_H + PAL);
  const height = Math.max(stackHeight, (photo.frameRadius || 0) * 2), view = photo.view || 0;
  const d = photo.scene ? Math.max(0.01, photo.dist) : Math.max(1.1, photo.dist || 1.4);
  const near = Math.max(0.05, d - 0.7);
  const top = Math.atan2(height - CAM_H, near), bottom = Math.atan2(-CAM_H, near);
  let pitch = (top + bottom) / 2, vfov = Math.min(1.9, Math.max(0.7, (top - bottom) * 1.25 + 0.15));
  if (photo.frameArea) {
    const areaHeight = Math.max(stackHeight, (photo.frameArea.layers || 1) * (BOX_H + PAL));
    const c = Math.cos(view), s = Math.sin(view);
    const corners = [-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [0, areaHeight].map((z) => {
      const dx = x * (photo.frameArea.w / 2 + 0.95), dy = y * (photo.frameArea.h / 2 + 0.95); // include posing bots at the edges
      return { forward: d + dx * c + dy * s, side: -dx * s + dy * c, z: z - CAM_H };
    })));
    // A frame wider than the distance puts its near corners behind the
    // lens, where atan2 flips their angle and the fov blows up to a
    // fisheye. Corners that close cannot be framed anyway; drop them and
    // frame what is in front of the camera.
    const points = corners.filter((p) => p.forward > 0.5);
    if (!points.length) points.push({ forward: d, side: 0, z: -CAM_H },
      { forward: d, side: 0, z: areaHeight - CAM_H });
    const angles = points.map((p) => Math.atan2(p.z, p.forward));
    pitch = (Math.min(...angles) + Math.max(...angles)) / 2;
    const pc = Math.cos(pitch), ps = Math.sin(pitch);
    let half = 0;
    for (const p of points) {
      const forward = p.forward * pc + p.z * ps;
      const up = p.z * pc - p.forward * ps;
      half = Math.max(half, Math.atan2(Math.abs(up), forward),
        Math.atan(Math.tan(Math.atan2(Math.abs(p.side), forward)) * h / w));
    }
    // Cap well short of fisheye (the plain branch caps at 1.9; a portrait
    // area frame legitimately needs more vertical angle than that), even
    // when the frame cannot fit at this distance.
    vfov = Math.min(2.2, Math.max(0.7, half * 2.08));
  }
  const hfov = 2 * Math.atan(Math.tan(vfov / 2) * w / h);
  return { pitch, vfov, hfov, dist: d };
}
