import { repairable } from './repair.js';
import { zoneDone, carriedDrawH, carriedWorldOffs, sensorStack, isSolved, topOpen, isToppled, boxPlacementLoss, squareLoss } from './game.js';
import { FL, MAX_LAYERS, toWorld } from './forklift.js';
import { BOX_HALF_X, halfY, LEVEL_H, zoneExt } from './geom.js';
import { pairedDoorDirections } from './doorways.js';

// GPS guidance for repairable cargo and matching-colour drop zones. Pure view state, never part of `g`.
export const REPAIRED_KEY = 'forklift-repaired';

// Any carried cargo the station can repair (plain 1×1 boxes and oil barrels; no big boxes).
export const repairArrowWanted = (g) => !!g.repair && g.status === 'play' && !!g.carried?.length
  && g.carriedPen?.some((pen) => pen?.crash > 0 && repairable(pen) && (!g.hard || pen.reportedDamage));
export const repairHintWanted = (g, repaired) => !repaired && repairArrowWanted(g);

const inside = (p, r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
const roomAt = (g, p) => (g.rooms || []).findIndex((room) => inside(p, room));
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const DOOR_SWITCH_DISTANCE = 3.8;
const ARRIVAL_DISTANCE = 4;
// Navigation is measured from the truck's body centre — the same point the parking spot is
// defined against — not the front axle (g.fl), so bearings start where the roof display sits.
export const navOrigin = (g) => toWorld(g.fl, (FL.back + FL.front) / 2, 0);
const roomDistance = (p, room) => Math.hypot(
  Math.max(room.x - p.x, 0, p.x - room.x - room.w),
  Math.max(room.y - p.y, 0, p.y - room.y - room.h),
);
const center = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

// The door graph is static per level; cache it on the root so per-truck roof arrows stay cheap.
const doorGraphCache = new WeakMap();
function doorLinks(g) {
  const root = g.root || g;
  const hit = doorGraphCache.get(root);
  if (hit && hit.rooms === g.rooms && hit.doors === g.doors) return hit.links;
  const links = g.rooms.map(() => []);
  const directions = pairedDoorDirections(g.rooms || [], g.doors || []);
  for (let door = 0; door < g.doors.length; door++) {
    const d = g.doors[door], vertical = d.w < d.h, p = center(d);
    const a = roomAt(g, vertical ? { x: d.x - 0.01, y: p.y } : { x: p.x, y: d.y - 0.01 });
    const b = roomAt(g, vertical ? { x: d.x + d.w + 0.01, y: p.y } : { x: p.x, y: d.y + d.h + 0.01 });
    if (a < 0 || b < 0 || a === b) continue;
    const direction = directions.get(door);
    if (direction === undefined) {
      links[a].push({ room: b, door: d }); links[b].push({ room: a, door: d });
      continue;
    }
    const ca = center(g.rooms[a]), cb = center(g.rooms[b]);
    const forward = vertical ? ca.x < cb.x : ca.y < cb.y;
    if (direction === (forward ? 1 : -1)) links[a].push({ room: b, door: d });
    else links[b].push({ room: a, door: d });
  }
  doorGraphCache.set(root, { rooms: g.rooms, doors: g.doors, links });
  return links;
}

function doorRoute(g, links, starts, end, destination) {
  const queue = starts.map((room) => ({ room, point: navOrigin(g), doors: [], distance: 0 }));
  const costs = new Map();
  let best = null;
  while (queue.length) {
    queue.sort((a, b) => a.distance - b.distance);
    const step = queue.shift();
    if (best && step.distance >= best.distance) continue;
    if (step.room === end) {
      const distance = step.distance + dist(step.point, destination);
      if (!best || distance < best.distance) best = { doors: step.doors, distance };
      continue;
    }
    for (const link of links[step.room]) {
      const point = center(link.door), distance = step.distance + dist(step.point, point);
      const key = `${link.room}:${link.door.x},${link.door.y}`;
      if (distance >= (costs.get(key) ?? Infinity)) continue;
      costs.set(key, distance);
      queue.push({ room: link.room, point, doors: [...step.doors, link.door], distance });
    }
  }
  return best;
}

function routeInfo(g, destination, links) {
  const origin = navOrigin(g);
  const direct = { doors: [], distance: dist(origin, destination) };
  if (!g.rooms?.length || !g.doors?.length) return direct;
  const goal = roomAt(g, destination), at = roomAt(g, origin);
  if (goal < 0) return direct;
  const starts = at >= 0 ? [at] : g.rooms.map((r, i) => ({ i, d: roomDistance(origin, r) }))
    .sort((a, b) => a.d - b.d).filter((r, _, all) => r.d <= all[0].d + 0.01).map((r) => r.i);
  return doorRoute(g, links || doorLinks(g), starts, goal, destination) || direct;
}

// Switch waypoints near each doorway along the shortest doorway-centre route; inside the
// arrival radius of the destination there is no target (the roof shows X, arrows hide).
function routeTarget(g, destination, route) {
  const origin = navOrigin(g);
  if (!destination || dist(origin, destination) <= ARRIVAL_DISTANCE) return null;
  const door = (route || routeInfo(g, destination)).doors.find((d) => dist(origin, center(d)) > DOOR_SWITCH_DISTANCE);
  return door === undefined ? destination : center(door);
}

// Return the next doorway toward the repair station, or the station after the last doorway.
export const repairRouteTarget = (g) => routeTarget(g, g.repair);

// Route same-colour cargo toward the nearest unfinished matching drop zone. The info form also
// reports arrival: a destination exists but the truck is inside the radius where the guidance
// arrow hides (routeTarget null), which the roof display shows as its X glyph. No destination
// (empty/mixed cargo, no unfinished matching zone) is null, distinct from arrived.
export function colorRouteInfo(g) {
  if (g.status !== 'play' || !g.carried?.length || !g.carried.every((color) => color === g.carried[0])) return null;
  const color = g.carried[0];
  const zones = (g.zones || []).filter((zone) => zone.color === color && !zoneDone(g, zone));
  if (!zones.length) return null;
  const links = g.rooms?.length && g.doors?.length ? doorLinks(g) : null; // one door graph for every candidate zone
  const routes = zones.map((zone) => ({ zone, route: routeInfo(g, zone, links) }));
  routes.sort((a, b) => a.route.distance - b.route.distance);
  const { zone, route } = routes[0];
  if (dist(navOrigin(g), zone) <= ARRIVAL_DISTANCE) return { target: null, arrived: true, zone };
  return { target: routeTarget(g, zone, route), arrived: false, zone };
}
export const colorRouteTarget = (g) => colorRouteInfo(g)?.target ?? null;

// Roof/cabin navigation: colour guidance while carrying, and once every zone is filled the
// parking spot becomes the destination (same arrival radius, X included). Endless is exempt:
// there parking is only the spawn and the goal is banking bays. A solved level cannot have
// cargo on the forks, so no load gate is needed.
export function navRouteInfo(g) {
  if (g.status === 'play' && !g.endless && g.parking && g.zones?.length && isSolved(g)) {
    if (dist(navOrigin(g), g.parking) <= ARRIVAL_DISTANCE) return { target: null, arrived: true, zone: null };
    return { target: routeTarget(g, g.parking), arrived: false, zone: null };
  }
  return colorRouteInfo(g);
}

// Local view state: the barrel tutorial's repair force (step 1 lights the roof alternative
// arrow even for uninspected damage in Normal, local truck only), the sorter tutorial pad
// for the stack-edge/dashboard sorter arrow, and the repair tip highlight.
const hint = { force: false, sorter: null, tip: false };

// Alternative navigation: the repair station while carrying repairable damaged cargo, or the
// nearest sorter workplace while carrying a repaired but part-empty barrel. Derived purely
// from synced state (carried pens, station, sorter pads) for every truck — no local hint,
// tutorial or option state — so other players see where a truck wants to navigate, exactly
// like the ordinary arrow. The one local exception is the barrel tutorial force above.
// Repair wins over sorter when both somehow apply (repaired barrel plus another damaged
// box in the same stack). Arrival uses the same radius and X.
export function altRouteInfo(g) {
  if (g.status !== 'play') return null;
  let destination = null, kind = null;
  const forced = hint.force && g === (g.root || g) && g.repair && g.carried?.length;
  if (repairArrowWanted(g) || forced) { destination = g.repair; kind = 'repair'; }
  else if (g.sorterPads?.length && carriedRefillBarrel(g)) {
    const origin = navOrigin(g);
    destination = g.sorterPads.reduce((best, pad) => (!best || dist(origin, pad) < dist(origin, best) ? pad : best), null);
    kind = 'sorter';
  }
  if (!destination) return null;
  if (dist(navOrigin(g), destination) <= ARRIVAL_DISTANCE) return { target: null, arrived: true, kind };
  return { target: routeTarget(g, destination), arrived: false, kind };
}
// A repaired (taped/fixed, undamaged) barrel that is not full again yet: the sorter refill
// candidate the barrel tutorial points at, recognised from the carried pens alone.
function carriedRefillBarrel(g) {
  const pens = g.carriedPen || [];
  for (let i = 0; i + 1 < pens.length; i++) {
    const base = pens[i], top = pens[i + 1];
    if (base?.barrelPart !== 'base' || top?.barrelPart !== 'top') continue;
    const damage = (base.crash || 0) + (top.crash || 0);
    const repaired = damage <= 0 && ((base.tape || 0) > 0 || (base.fix || 0) > 0 || (top.tape || 0) > 0 || (top.fix || 0) > 0);
    if (repaired && (base.oilDropped || 0) + (base.oilFraction || 0) > 0.001) return true;
    i++;
  }
  return false;
}

export const setRepairForce = (force) => { hint.force = !!force; };
export const repairForceOn = () => hint.force;
export const setSorterHint = (pad) => { hint.sorter = pad || null; };
export const setRepairTip = (on) => { hint.tip = on; };
export const repairTipVisible = () => hint.tip;
// The old stack-edge/dashboard guidance channels are down to one: the sorter tutorial
// arrow. Zone/parking and repair navigation live on the roof display in overview/chase
// and the cabin A-pillar box in cabin view, always on with no option.
export const gpsTargets = (g) => ({
  sorter: hint.sorter ? routeTarget(g, hint.sorter) : null,
});

const arrowPoses = new WeakMap();
const angleDelta = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// Exact underdamped spring step; view-only poses stay independent per truck and arrow.
export function gpsArrowAngle(g, channel, target) {
  const owner = g.truck || g.fl;
  let poses = arrowPoses.get(owner);
  if (!poses) { poses = new Map(); arrowPoses.set(owner, poses); }
  let pose = poses.get(channel);
  const dt = pose ? g.clock - pose.clock : 0;
  if (!pose || dt < 0 || dt > 1) {
    pose = { angle: target, velocity: 0, clock: g.clock };
    poses.set(channel, pose);
  } else if (dt > 0) {
    const error = angleDelta(pose.angle - target), decay = Math.exp(-6 * dt);
    const co = Math.cos(8 * dt), si = Math.sin(8 * dt);
    pose.angle = pose.angle - error + decay * (error * co + (pose.velocity + 6 * error) * si / 8);
    pose.velocity = decay * (pose.velocity * co - (6 * pose.velocity + 100 * error) * si / 8);
    pose.clock = g.clock;
  }
  return pose.angle;
}

// Parking assist: hovering any load over a drop point turns the display
// into a two-axis parking guide at digit strength (100%), referenced to the zone
// centre — colourblind, like building on a stack: mixed and wrong-colour loads
// included, partial and excess too, since the usual flow is arriving full,
// unloading some boxes, and carrying the rest to the next drop point. The
// footprint must match the zone (wide against wide, plain against plain; a
// barrel pair is plain-footprint and may land on boxes or a plain drop point,
// but nothing guides onto a barrel or a barrel zone except a barrel pair on
// its own count-1 zone, and a lone barrel half is a repair matter, never
// guided). Finished zones are excluded. A matching zone — single-colour load
// of the zone's colour — outranks a nearer non-matching one and is the only
// guide that keeps the weak arrival X. One exception: when the carried load
// physically fits on the stack already standing on that drop point — mergeable
// (no open top, no barrel or toppled top/bottom pen, footprint matching the
// top box) and the merged height within MAX_LAYERS, even past the zone's
// required count, whatever the colours —
// the height digit keeps priority while the load is still far, because the decision then is
// "lower onto the stack", and the assist takes over only once both axes are inside the near
// band, where the outer direction segments stop blinking and hold solid. In reverse the
// sensor is off, so the assist always wins there. While active the assist replaces the height digit and the
// alternative arrow — the player has chosen to place. Axes are truck-relative (segment A points
// at the truck front, so blinking A means drive forward whatever the approach angle), three
// bands per axis: far error blinks the outer direction segments (A further forward or D
// further back, F+E more left or B+C more right), near error holds those same outer segments
// solid — direction kept all the way in, and the long side pairs stay readable where a
// blinking G+L centre line foreshortens — and an axis inside the deadband lights its centre
// line solid (N+J depth, G+L side), so both axes right is the solid cross N+J+G+L and the
// line moves in only as the confirmation. The weak arrival X stays lit under the
// guide at navigation strength, matching loads only: its diagonals share no segment with
// the guide, and inside the engage radius the truck is always inside the arrival radius, so
// the X is the ordinary navigation state being refined, not a new signal. A
// non-matching load gets the cross alone, exactly like building on a stack.
// Rotation gets its own signal with priority over translation: when a carried box is more than 5° from square (the square
// allowance; wide loads aim at the zone's orientation modulo 180°, barrels are round and
// exempt) AND the placement as it stands would actually lose points — square loss, which
// only starts at 9° after the allowance scaling, or shift loss with a corner outside the
// drop point at the current centre — the outer ring becomes a running
// light — one segment at a time around A-B-C-D-E-F, one revolution per second, running the
// way the box needs to turn. Rotation and translation coexist as a union: neither may
// extinguish a segment, both may light one — the running segment simply joins whatever
// the axes show (far outer blink, near outer solid, centre line solid), deduplicated when
// it lands on a segment translation already lights. Blink and running phase
// come from the game clock, so every player's view agrees; derived from synced state
// per truck. Returns { park } while assisting, { digit } (the on-zone stack's height) while
// the digit keeps priority, or null when no drop point qualifies.
//
// Building on a stack reuses the same guide (stapelguiden), colourblind: whatever
// the colours — mixed carried load, wrong-colour or mixed target stack — a load that
// physically fits and merges onto the stack under the forks (together at most
// MAX_LAYERS, mergeable top, the carried bottom box and the target top box matching
// in footprint, wide against wide and plain against plain) gets the guide directly
// from the engage radius, no digit phase, in reverse as in forward. Colour is not
// the intent signal any more; the physical question is. The guide compares the
// carried bottom box with the target stack's top box — centre against centre,
// rotation against the top box's angle (modulo 90°, wide modulo 180°) — inheriting
// the top box's wonkiness, the same order the sorter bot builds in: boxes above
// inherit from the box below, so a crooked column is fixed from the bottom up, not
// fought at every layer. The actual-loss gate runs in the top box's frame against a
// synthetic drop point centred on it, so it warns about breaking flush with the top
// box, not about the wonkiness already inherited. No weak X: the X means a
// matching drop point, so cross-with-X is placing the right load on its zone
// and cross-without is building, on a stack or a non-matching zone alike.
// Translation is fussier when building than when placing: the reference is
// the top box, so a deadband-edge stop compounds layer by layer and the
// accumulated offset is what the finished stack pays shift loss on when it
// is finally dropped on a zone (free shift there is only 0.19). The general
// guide therefore halves the deadband and pulls the near band in with it;
// the engage radius, the zone bands (absolute reference, no compounding)
// and the rotation signal are unchanged.
// A qualifying unfinished drop point always wins over a stack, even a
// nearer one — a stack on or near a zone is centred on the zone, never on
// itself, so the guide cannot entrench an offset. The zone claims the guide
// not only within the engage radius of its centre: any footprint-matching
// load hovering over the zone itself, or over a stack standing
// on the zone (its top box within the engage radius, even when that stack
// stands offset enough that the zone centre is farther away), is guided
// against the drop point's centre, never against the stack under the forks.
// Zone protections stay: a stack standing on a drop point is never a general
// stack-guide target — that covers the stack filling a finished drop point
// (adding to it would unfinish the zone); the zone guide itself is
// colourblind, so a wrong-colour load over an unfinished zone is centred on
// the zone like any other. A barrel pair may be guided onto boxes, but
// nothing stacks on a barrel: a barrel top is never a guide target. An open
// top, a tip/loose (toppled) top/bottom pen, leaving/falling stacks and
// stacks ghosted for this truck do not qualify as merge targets, and a
// carried tip/loose pen gets no guide at all. Damaged boxes may build, as
// on a zone.
const PARK_RADIUS = 0.9; // carried-centre distance from the drop point that engages the assist
const PARK_DEADBAND = 0.15; // per-axis centre error that still counts as right (free shift is 0.19)
const PARK_NEAR = 0.45; // per-axis error where the outer direction segments stop blinking and hold solid (half the radius)
const PREBUILD_DEADBAND = 0.075; // building on a stack: half the zone deadband, errors compound per layer
const PREBUILD_NEAR = 0.30; // building near band, pulled in with the deadband so the cross does not arrive suddenly
function parkingDecision(g) {
  if (g.status !== 'play' || !g.carried?.length) return null;
  const color = g.carried[0], pens = g.carriedPen || [];
  if (pens.some((pen) => pen?.tip || pen?.loose)) return null;
  const singleColour = g.carried.every((c) => c === color);
  // A barrel pair in the load — at the bottom landing on boxes, or riding on
  // top of carried boxes — is a plain-footprint unit; a barrel part outside
  // one adjacent base+top pair (a lone half, a split barrel) is never guided.
  const barrelPair = color === 6 && pens[0]?.barrelPart === 'base' && pens[1]?.barrelPart === 'top';
  const pairAt = pens.findIndex((pen, i) => pen?.barrelPart === 'base' && pens[i + 1]?.barrelPart === 'top');
  const strayBarrel = pens.some((pen, i) => pen?.barrelPart && i !== pairAt && i !== pairAt + 1);
  if (strayBarrel) return null;
  const off = g.carriedOffs?.[0];
  const centre = toWorld(g.fl, FL.carryX + (off?.x || 0), off?.y || 0);
  // Colourblind zone guide: any load whose footprint matches the zone, over
  // any unfinished drop point, referenced to the zone centre. A matching
  // zone (single-colour load of its colour; a barrel pair on its count-1
  // barrel zone) outranks a nearer non-matching one and alone keeps the
  // weak X. A barrel zone is never a guide target for anything but its pair.
  let zone = null, best = Infinity, zoneMatching = false;
  for (const z of g.zones || []) {
    if (zoneDone(g, z) || !!z.wide !== !!pens[0]?.wide) continue;
    if (z.color === 6 && !(barrelPair && z.count === 1)) continue;
    const matching = singleColour && z.color === color;
    const d = dist(centre, z);
    // On the drop point itself (centre inside its extents, wide zones
    // included), or hovering a stack standing on it: the zone claims the
    // guide against its own centre even when that centre is beyond the
    // engage radius — the stack under the forks must not steal the
    // reference and entrench its own offset.
    const e = zoneExt(z), ca = Math.cos(z.a || 0), sa = Math.sin(z.a || 0);
    const lx = (centre.x - z.x) * ca + (centre.y - z.y) * sa;
    const ly = -(centre.x - z.x) * sa + (centre.y - z.y) * ca;
    let claim = d <= PARK_RADIUS + 1e-9 || (Math.abs(lx) <= e.x && Math.abs(ly) <= e.y) ? d : Infinity;
    if (claim === Infinity) {
      for (const st of g.stacks || []) {
        if (Math.abs(st.x - z.x) > e.x || Math.abs(st.y - z.y) > e.y) continue;
        const topOff = st.offs?.[st.layers.length - 1];
        const sd = dist(centre, { x: st.x + (topOff?.x || 0), y: st.y + (topOff?.y || 0) });
        if (sd <= PARK_RADIUS + 1e-9) claim = Math.min(claim, sd);
      }
    }
    if (claim === Infinity) continue;
    if ((matching && !zoneMatching) || (matching === zoneMatching && claim < best)) {
      best = claim; zone = z; zoneMatching = matching;
    }
  }
  // The guide target: a drop point (weak X only when matching) or, when none qualifies,
  // a stack to build on (no X). digitHeight is the on-zone stack height the digit
  // shows while it keeps priority, or null when the guide owns the display from
  // the engage radius in — always the case for the general stack guide.
  let target = null, digitHeight = null, arrivalX = false;
  if (zone) {
    target = zone; arrivalX = zoneMatching;
    // The stack standing on this drop point (centre inside its extents), nearest first:
    // only it can claim the digit, never a taller neighbour the sensor happens to see.
    let stack = null, stackBest = Infinity;
    const ze = zoneExt(zone);
    for (const s of g.stacks || []) {
      if (Math.abs(s.x - zone.x) > ze.x || Math.abs(s.y - zone.y) > ze.y) continue;
      const d = dist(s, zone);
      if (d < stackBest) { stackBest = d; stack = s; }
    }
    // Physical fit only, colourblind: mergeable top (nothing stacks on a
    // barrel, tip/loose never merges), footprint matching where the boxes
    // meet, merged height within MAX_LAYERS.
    const topPen = stack?.pen?.[stack.pen.length - 1];
    const blocks = stack && (stack.leaving || stack.fall || stack.ghost?.includes(g.truck?.id)
      || topOpen(stack.pen) || topPen?.barrelPart
      || isToppled(topPen) || isToppled(stack.pen?.[0]));
    const fits = stack && !blocks
      && !!topPen?.wide === !!pens[0]?.wide
      && stack.layers.length + g.carried.length <= MAX_LAYERS;
    if (fits) digitHeight = stack.layers.length;
  } else {
    // General stack guide, colourblind and direct: nearest stack the carried load
    // physically fits and merges onto, whatever the colours on either side.
    // Footprint is judged where the boxes meet — carried bottom against target
    // top, wide against wide, plain against plain; layers above/below that
    // deviate are inherited wonkiness. A barrel pair may land on boxes, but
    // nothing stacks on a barrel: a barrel top is never a target.
    const wide = !!pens[0]?.wide;
    let stack = null;
    best = PARK_RADIUS + 1e-9;
    for (const s of g.stacks || []) {
      if (!s.layers?.length || s.layers.length + g.carried.length > MAX_LAYERS) continue;
      if (s.leaving || s.fall || s.ghost?.includes(g.truck?.id)) continue;
      const top = s.layers.length - 1;
      if (s.pen?.[top]?.barrelPart) continue; // nothing stacks on a barrel
      if (!!s.pen?.[top]?.wide !== wide) continue;
      if (topOpen(s.pen) || isToppled(s.pen?.[top]) || isToppled(s.pen?.[0])) continue;
      // Zone protections: a stack standing on a drop point belongs to the zone
      // guide or to no guide — never build generally on a finished zone's stack.
      if ((g.zones || []).some((z) => { const e = zoneExt(z);
        return Math.abs(s.x - z.x) <= e.x && Math.abs(s.y - z.y) <= e.y; })) continue;
      const topOff = s.offs?.[top];
      const d = dist(centre, { x: s.x + (topOff?.x || 0), y: s.y + (topOff?.y || 0) });
      if (d <= best) { best = d; stack = s; }
    }
    if (stack) {
      // The target pose is the top box's: its centre (stack position plus its own
      // offset) and its angle. `prebuild` marks the rotation error and loss gate
      // as relative to that pose instead of absolute square / the drop point.
      // No digit phase: digitHeight stays null, the guide owns the display from
      // the engage radius in, forward and reverse alike.
      const top = stack.layers.length - 1, topOff = stack.offs?.[top];
      target = { x: stack.x + (topOff?.x || 0), y: stack.y + (topOff?.y || 0),
        wide, a: stack.rots?.[top] ?? stack.a ?? 0, prebuild: true };
    }
  }
  if (!target) return null;
  const dx = target.x - centre.x, dy = target.y - centre.y;
  const cos = Math.cos(g.fl.a), sin = Math.sin(g.fl.a);
  const forward = dx * cos + dy * sin; // error along the truck front
  const right = -dx * sin + dy * cos; // error toward the truck's right
  // Digit priority until both axes reach the near band: the handover is exactly where the
  // last outer segment would stop blinking and hold solid. Reverse has no sensor, so no digit.
  if (digitHeight != null && g.fl.gear !== 'R' && Math.max(Math.abs(forward), Math.abs(right)) > PARK_NEAR + 1e-9)
    return { digit: digitHeight, x: arrivalX };
  const blinkOn = Math.floor(g.clock * 6) % 2 === 0; // 3 Hz, same phase for every view
  // Rotation advice: increasing angle is clockwise on the display (A toward
  // B), so the running light follows the sign of the turn that helps.
  // Pre-build judges the bottom box against the target stack's top box.
  // A drop point scores every carried layer, and the layers of a wonky load
  // rarely share an angle, so there the advice is the turn that reduces the
  // whole load's placement loss — bottom square under a crooked top box
  // still warns, and opposite crooked layers that no turn can improve stay
  // dark instead of pointing at a compromise that is already reached.
  let rotation = '';
  if (color !== 6) {
    const period = target.wide ? Math.PI : Math.PI / 2;
    // Pre-build aims at the top box's angle (inherit its wonkiness); a drop point
    // aims at square, or the wide zone's orientation.
    const targetAngle = target.prebuild || target.wide ? (target.a || 0) : 0;
    const angleError = (angle) => {
      let error = (angle - targetAngle) % period;
      if (error > period / 2) error -= period;
      if (error < -period / 2) error += period;
      return error;
    };
    let turn = 0; // signed angle change the running light asks for
    if (target.prebuild) {
      const boxAngle = g.fl.a + (g.carriedRots?.[0] ?? g.carriedRel ?? 0);
      const error = angleError(boxAngle);
      if (Math.abs(error) > 5 * Math.PI / 180 + 1e-9) {
        // Warn only when this placement would lose points: a box 5–9° crooked but
        // well centred still scores full (square loss starts at 9°, corners inside),
        // so the light stays dark there and lights at the same angle near the
        // deadband edge, where a corner leaves the drop point and shift loss starts.
        // Judge the placement in the top box's frame — centre and angle relative
        // to the top box, synthetic drop point at its centre with extents along
        // its axes (a wide box's long axis is its local y) — so inherited
        // wonkiness alone never lights the warning, only breaking flush does.
        const c = Math.cos(target.a), sn = Math.sin(target.a);
        const rx = centre.x - target.x, ry = centre.y - target.y;
        const loss = boxPlacementLoss(rx * c + ry * sn, -rx * sn + ry * c, boxAngle - target.a, pens[0],
          { x: 0, y: 0, wide: target.wide, ...(target.wide && { hx: 0.6, hy: 1.1 }) });
        if (loss.sq > 0 || loss.shift > 0) turn = -error;
      }
    } else {
      // Every non-barrel layer at its own centre and angle, exactly as the
      // drop point will score it, gates the warning. The turn itself is
      // judged with the load centred on the drop point (layer offsets kept):
      // translation error is the axes' job, and at a far centre the capped
      // shift loss would otherwise drown the rotation signal. Search the
      // turn (1° steps over the period) that minimises the summed
      // square+shift loss there; ties take the smallest turn, then the
      // clockwise one — exactly across a wide zone (±90°) is ambiguous and
      // deterministically runs one way, either turn helps.
      const layers = g.carried.map((_, i) => i).filter((i) => !pens[i]?.barrelPart)
        .map((i) => {
          const o = g.carriedOffs?.[i];
          const layerCentre = toWorld(g.fl, FL.carryX + (o?.x || 0), o?.y || 0);
          return { pen: pens[i], angle: g.fl.a + (g.carriedRots?.[i] ?? g.carriedRel ?? 0),
            centre: layerCentre,
            centred: { x: target.x + layerCentre.x - centre.x, y: target.y + layerCentre.y - centre.y } };
        });
      // Analytic form of boxPlacementLoss (squareLoss plus corner extent
      // against the axis-aligned drop point), so the 1° search over every
      // layer stays cheap enough for a per-frame display.
      const ext = zoneExt(target);
      const totalLoss = (delta, centred) => layers.reduce((sum, layer) => {
        const at = centred ? layer.centred : layer.centre;
        const angle = layer.angle + delta, cos = Math.abs(Math.cos(angle)), sin = Math.abs(Math.sin(angle));
        const hx = BOX_HALF_X, hy = halfY(layer.pen);
        const outside = Math.max(Math.abs(at.x - target.x) + hx * cos + hy * sin - ext.x,
          Math.abs(at.y - target.y) + hx * sin + hy * cos - ext.y);
        const shift = outside <= 1e-9 ? 0 : Math.min(50, 5 * Math.ceil(10 * outside / 0.35));
        return sum + squareLoss(angle) + shift;
      }, 0);
      const errors = layers.map((layer) => angleError(layer.angle));
      if (totalLoss(0, false) > 0 && errors.some((error) => Math.abs(error) > 5 * Math.PI / 180 + 1e-9)) {
        const current = totalLoss(0, true);
        let bestDelta = 0, bestLoss = current;
        const step = Math.PI / 180;
        for (let delta = -period / 2; delta <= period / 2 + 1e-9; delta += step) {
          if (Math.abs(delta) < step / 2) continue;
          const loss = totalLoss(delta, true);
          if (loss < bestLoss - 1e-9
            || (Math.abs(loss - bestLoss) <= 1e-9 && bestDelta !== 0
              && (Math.abs(delta) < Math.abs(bestDelta) - 1e-9
                || (Math.abs(Math.abs(delta) - Math.abs(bestDelta)) <= 1e-9 && delta > bestDelta)))) {
            bestDelta = delta; bestLoss = loss;
          }
        }
        if (bestLoss < current - 1e-9) turn = bestDelta;
        else if (current === 0) {
          // Centred, the load already scores full; the actual loss is a
          // corner leaving the drop point at the current centre (the 5.73°
          // deadband-edge case). Point at squaring the most crooked layer.
          const worst = Math.max(...errors.map(Math.abs));
          const signs = new Set(errors.filter((error) => Math.abs(Math.abs(error) - worst) <= 1e-9)
            .map((error) => Math.sign(error)));
          if (signs.size === 1) turn = -[...signs][0];
        }
      }
    }
    if (turn) {
      const ring = 'ABCDEF', step = Math.floor(g.clock * 6) % 6; // one segment per 1/6 s, 1 rev/s
      rotation = ring[turn > 0 ? step : (6 - step) % 6];
    }
  }
  // Nobody may extinguish a segment, both may light one: translation bands and
  // the rotation running light union, deduplicated on overlap.
  const deadband = target.prebuild ? PREBUILD_DEADBAND : PARK_DEADBAND;
  const near = target.prebuild ? PREBUILD_NEAR : PARK_NEAR;
  const axis = (error, line, positive, negative) => Math.abs(error) <= deadband + 1e-9 ? line
    : Math.abs(error) <= near + 1e-9 ? (error > 0 ? positive : negative)
    : blinkOn ? (error > 0 ? positive : negative) : '';
  const depth = axis(forward, 'NJ', 'A', 'D');
  const side = axis(right, 'GL', 'BC', 'FE');
  const park = depth + side + (rotation && !(depth + side).includes(rotation) ? rotation : '');
  return { park, x: arrivalX };
}
export const parkingAssist = (g) => parkingDecision(g)?.park ?? null;

// Roof display glyphs for one truck, as three simultaneous channels plus parking assist: the height digit while a
// stack is in the sensor zone, the ordinary navigation arrow (zone/parking), and the
// alternative navigation arrow (repair/sorter, altRouteInfo) in the mirrored segment hue.
// The digit renders at full strength and both arrows at 40% (models.js blends one lamp per
// segment, capped at full; on a shared segment the digit wins, then the alternative arrow
// over the ordinary one — same direction, the exception channel carries the colour). Each
// arrow is one inner segment of the 14-segment display, direction relative to the truck
// front in 45° sectors; the spring angle smooths waypoint switches and sector hysteresis
// stops boundary flicker while turning. The digit stays off in reverse (sensorStack is null
// there) but the arrows live. Inside the arrival radius an arrow becomes an X (all four
// inner diagonals — X marks the spot; digits mean stack height, so arrival gets its own
// glyph, not a 0). Computed from synced state for every truck, so all players see the same
// roofs and where each truck wants to navigate; spring/hysteresis poses are view state and
// can differ for a frame or two near a sector boundary.
const ROOF_DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const roofSectors = new WeakMap(); // owner -> { nav, alt } sector indices
const roofTargets = new WeakMap(); // per truck, one frame: dynamicMeshes runs several times per frame
export function roofGlyphs(g) {
  // Parking decision computed fresh, outside the route cache: it reads the on-zone stack's
  // height, which can change (another truck merging) without the stack count changing.
  const parking = parkingDecision(g);
  const stack = sensorStack(g);
  const digit = parking?.digit != null ? String(Math.min(MAX_LAYERS, parking.digit))
    : stack ? String(Math.min(MAX_LAYERS, stack.layers.length)) : null;
  const owner = g.truck || g.fl;
  const carriedKey = g.carried?.join(',');
  // The alternative channel reads carried-pen damage/tape/oil, so the cache key carries a
  // pen signature beside the colour key.
  const penKey = (g.carriedPen || []).map((pen) => pen
    ? `${pen.crash || 0}/${pen.reportedDamage ? 1 : 0}/${pen.tape || 0}/${pen.fix || 0}/${pen.oilDropped || 0}`
    : '').join(',');
  let cached = roofTargets.get(owner);
  // `solved` is part of the cached key, computed only on a miss: within one clock the state
  // is frozen, and solving a level changes stacksLen, so a stale solved flag cannot survive.
  const offKey = `${g.carriedOffs?.[0]?.x || 0},${g.carriedOffs?.[0]?.y || 0}`;
  if (!cached || cached.root !== (g.root || g) || cached.clock !== g.clock || cached.x !== g.fl.x || cached.y !== g.fl.y
    || cached.a !== g.fl.a || cached.offKey !== offKey
    || cached.carriedKey !== carriedKey || cached.penKey !== penKey || cached.zones !== g.zones
    || cached.stacksLen !== g.stacks?.length || cached.status !== g.status || cached.force !== hint.force) {
    cached = {
      root: g.root || g, clock: g.clock, x: g.fl.x, y: g.fl.y, a: g.fl.a, offKey, carriedKey, penKey,
      zones: g.zones, stacksLen: g.stacks?.length, status: g.status, force: hint.force,
      solved: !g.endless && !!g.zones?.length && isSolved(g),
      info: navRouteInfo(g), altInfo: altRouteInfo(g),
    };
    roofTargets.set(owner, cached);
  }
  const sectors = roofSectors.get(owner) || {};
  const glyphFor = (info, channel, key) => {
    if (!info) return null;
    if (info.arrived) return 'X';
    if (!info.target) return null;
    const origin = navOrigin(g);
    const bearing = Math.atan2(info.target.y - origin.y, info.target.x - origin.x);
    const rel = angleDelta(gpsArrowAngle(g, channel, bearing) - g.fl.a);
    let sector = sectors[key];
    if (sector === undefined || Math.abs(angleDelta(rel - sector * Math.PI / 4)) > Math.PI / 8 + 5 * Math.PI / 180)
      sector = ((Math.round(rel / (Math.PI / 4)) % 8) + 8) % 8;
    sectors[key] = sector;
    return ROOF_DIRS[sector];
  };
  // Parking assist owns the display at digit strength: no height digit, no alternative
  // arrow — but the weak arrival X stays under the guide over a matching drop point.
  // Pre-building on a stack, or centring a non-matching load on a zone, has no X,
  // so the cross alone means building.
  if (parking?.park != null) return { digit: null, nav: parking.x ? 'X' : null, alt: null, park: parking.park };
  let nav = glyphFor(cached.info, 'roof-zone', 'nav');
  if (nav === 'X' && parking?.digit != null && !parking.x) nav = null; // weak X: matching loads only
  const alt = glyphFor(cached.altInfo, 'roof-alt', 'alt');
  roofSectors.set(owner, sectors);
  return { digit, nav, alt, park: null };
}

const BLINK = 0.5; // seconds per phase of the blinking minimap marker
export const repairBlink = (clock) => Math.floor(clock / BLINK) % 2 === 0;

// Small outlined arrow at (x, y) pointing along screen angle `ang`, `size` px (or world units) long.
export function drawHintArrow(ctx, x, y, ang, size, clock, color = '#42a5f5') {
  const k = size * (1 + 0.12 * Math.sin(clock * 6));
  ctx.save();
  ctx.translate(x, y); ctx.rotate(ang);
  ctx.beginPath();
  ctx.moveTo(k * 0.6, 0); ctx.lineTo(-k * 0.1, -k * 0.5); ctx.lineTo(-k * 0.1, -k * 0.2); ctx.lineTo(-k * 0.6, -k * 0.2);
  ctx.lineTo(-k * 0.6, k * 0.2); ctx.lineTo(-k * 0.1, k * 0.2); ctx.lineTo(-k * 0.1, k * 0.5); ctx.closePath();
  ctx.fillStyle = color; ctx.fill();
  ctx.strokeStyle = '#111'; ctx.lineWidth = size / 8; ctx.lineJoin = 'round'; ctx.stroke();
  ctx.restore();
}

export function carriedGpsBounds(g, proj) {
  if (!g.carried?.length) return null;
  const base = toWorld(g.fl, FL.carryX, 0), offsets = carriedWorldOffs(g), points = [];
  const height = carriedDrawH(g) ?? 0;
  for (let i = 0; i < g.carried.length; i++) {
    const off = offsets[i] || { x: 0, y: 0 };
    const pose = { x: base.x + off.x, y: base.y + off.y, a: g.fl.a + (g.carriedRots?.[i] ?? g.carriedRel ?? 0) };
    for (const x of [-BOX_HALF_X, BOX_HALF_X]) for (const y of [-halfY(g.carriedPen?.[i]), halfY(g.carriedPen?.[i])]) {
      const corner = toWorld(pose, x, y);
      for (const z of [(height + i) * LEVEL_H, (height + i + 1) * LEVEL_H]) {
        const p = proj(corner.x, corner.y, z);
        if (p && p[2] > 0.1) points.push(p);
      }
    }
  }
  if (!points.length) return null;
  return {
    left: Math.min(...points.map((p) => p[0])), right: Math.max(...points.map((p) => p[0])),
    top: Math.min(...points.map((p) => p[1])), bottom: Math.max(...points.map((p) => p[1])),
  };
}

// The virtual arrow tail starts at the stack centre; only the marker outside its outline is drawn.
export function drawGpsStackArrow(ctx, bounds, target, size, clock, color, g = null) {
  const cx = (bounds.left + bounds.right) / 2, cy = (bounds.top + bounds.bottom) / 2;
  const targetAngle = Math.atan2(target[1] - cy, target[0] - cx);
  const angle = g ? gpsArrowAngle(g, 'stack-sorter', targetAngle) : targetAngle;
  const dx = Math.cos(angle), dy = Math.sin(angle);
  const edge = Math.min((bounds.right - bounds.left) / 2 / (Math.abs(dx) || 1e-9),
    (bounds.bottom - bounds.top) / 2 / (Math.abs(dy) || 1e-9));
  const distance = edge + size * 0.75;
  drawHintArrow(ctx, cx + dx * distance, cy + dy * distance, angle, size, clock, color);
}

// Pulsing blue halo of radius r around (x, y).
export function drawHintGlow(ctx, x, y, r, clock) {
  const k = 0.75 + 0.25 * Math.sin(clock * 5), gr = ctx.createRadialGradient(x, y, r * 0.3, x, y, r * k);
  gr.addColorStop(0, 'rgba(66,165,245,0.55)'); gr.addColorStop(1, 'rgba(66,165,245,0)');
  ctx.fillStyle = gr;
  ctx.beginPath(); ctx.arc(x, y, r * k, 0, Math.PI * 2); ctx.fill();
}

// Dashboard direction stays truck-relative; only changes in world bearing are sprung.
// Sorter tutorial only: zone/parking and repair navigation live on the cabin A-pillar
// display box, so the old dashboard repair arrow (and its wrench) are gone.
export function drawGpsDashboard(ctx, g, x, y, w, h) {
  const { sorter } = gpsTargets(g);
  if (g.truck?.gone || !sorter) return;
  const size = Math.max(14, Math.min(32, Math.min(w, h) * 0.055));
  const cx = x + w / 2, cy = y + h * 0.7;
  const origin = navOrigin(g);
  const bearing = Math.atan2(sorter.y - origin.y, sorter.x - origin.x);
  const angle = gpsArrowAngle(g, 'dashboard-sorter', bearing) - g.fl.a - Math.PI / 2;
  drawHintArrow(ctx, cx, cy, angle, size, g.clock, '#42a5f5');
}
