export const DOOR_APPROACH = 1.8;

export function doorwayFrame(d) {
  const vertical = d.h > d.w;
  const x = d.x + d.w / 2, y = d.y + d.h / 2;
  return {
    span: vertical ? d.h : d.w,
    depth: vertical ? d.w : d.h,
    along: (p) => vertical ? p.x - x : p.y - y,
    across: (p) => vertical ? p.y - y : x - p.x,
    at: (along, right) => vertical ? { x: x + along, y: y + right } : { x: x - right, y: y + along },
    direction: (v) => vertical ? v.x : v.y,
  };
}

export const doorwayLane = (frame, radius = 0) => Math.max(0, Math.min(frame.span / 4, frame.span / 2 - radius - 0.1));

export function doorwayArrows(d) {
  const frame = doorwayFrame(d);
  if (frame.span < 1.6) return [];
  const points = [[-0.35, -0.09], [0.05, -0.09], [0.05, -0.2], [0.4, 0],
    [0.05, 0.2], [0.05, 0.09], [-0.35, 0.09]];
  const arrows = [];
  for (const direction of [-1, 1]) for (const mouth of [-1, 1]) {
    arrows.push(points.map(([along, across]) => {
      const p = frame.at(mouth * (frame.depth / 2 + 0.9) + along * direction,
        doorwayLane(frame) * direction + across);
      return [p.x, p.y];
    }));
  }
  return arrows;
}
