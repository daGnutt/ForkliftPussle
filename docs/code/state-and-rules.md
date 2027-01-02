# State and gameplay rules

## Units and coordinates

World units are warehouse tiles. An ordinary box is 1 × 1. Fork levels are integers from 0 through 5, corresponding to the space below a box at that height. The forklift’s local x axis points forward; the rear axle steers, so the tail swings outward.

## Root game state

`newGame(level, seed, hard)` generates a layout and returns a root game object. Important root fields include:

- static layout: `w`, `h`, `walls`, `pillars`, `zones`, `areas`, `bays`, `doors`, `rooms`, `parking`, `charger`, `start`, `hatch`;
- dynamic warehouse state: `stacks`, `oil`, `skidMarks`, `cones`, `tapes`, `repair`, bot objects, additional cleaners in `extraCleaners`, optional shared floor-arrival location `botArrivalTile` (`{ x, y }`), photos;
- companion attribution: box `pen` entries record `sourceTruck` and `sourceAt`; relevant jobs, spills, marks and bot state retain their known source, pending room request and attempt cooldown. Unknown sources remain unassigned.
- cone-bot laser: `coneBot.laser` (`id`, `phase`, `t`, `dist`, `sourceTruck`) while burning an unreachable cone; short-lived `g.fires` events for effects;
- cone-bot state: `coneBot.spillRadii` tracks current spill cone radii and holds a spill's existing cone radius while a cleaner is working there; targets reconcile to the current spill size once cleaning stops.
- bot navigation state: `routeLoiter.truckWait` saves the safe approach point and blocking forklift positions; a waiting bot retries its route only after one of those forklifts has moved at least one tile.
- timing/progress: `clock`, `time`, `started`, `status`, `hits`, `hitCount`;
- multiplayer: `trucks`, `self`, `ghostPairs`.

## Level generation (`level.js`)
- Deterministic per (level number, seed) via `mulberry32`; `generateLevel(n, seed = 0)`, seed 0 = the default layouts. `parseSeed(text)` maps splash input to an int (integers as-is, other text hashed). `newGame(n, seed)` stores `g.seed`; retries up to 5000 deterministic attempts for that same level number and throws if none is valid (no level-1 fallback).
- Daily challenge uses level 22, where width, height, box count, colours, stack height, dividers, wide boxes and barrels have all reached their generator caps, hard mode, and a numeric UTC `YYYYMMDD` seed. Its local/online leaderboard board is `seed:-1`; the online submission omits the optional level field because the server rejects negative levels.
- Order: choose boxes and zone counts per colour → rooms (`buildRooms`: recursive splits into rooms/corridors by thickness-1 dividing walls, each with one 3.6-wide door, or two (40% chance when the wall is long enough, ≥1.5 of wall between them); later walls keep clear of earlier doors so everything stays connected; `levelParams.dividers`, 0 on level 1) → per-colour zone area (preferably flush against an outer wall, 0.5 gap); its drop points are laid out on the grid with the tallest (`count`) furthest back, towards the outer wall nearest the area (`fillArea`); after the barrel/wide swaps `tidyAreas` shrinks each colour area to its remaining drop points and pushes it flush to that wall → stack placement avoiding areas, walls and the start.
- `isReachable(lvl)` (flood fill on a 0.25 grid from the start, cells within 0.8 of walls/charger/edge blocked) rejects a level (`tryGenerate` returns null → next attempt) unless every stack and zone has a reachable cell within 2.0. Every starting stack needs a reachable straight corridor along its pallet entry axis, clear of walls and other starting stacks and long enough for the truck to withdraw its tines. Generation chooses a horizontal or vertical axis for each ordinary stack; wide stacks retain their chosen axis. Wide zones also need such a corridor even with the other drop points filled. `tryWide` checks these corridors during placement and may fall back to fewer or no wide zones. Guarantees valid placement, matching box/zone counts and position reachability, **not** full solvability (ignores turning radius/tail swing). Difficulty scales in `levelParams` (map width caps at 44 tiles, height 0.7× that; up to 40 boxes and 10 dividers; larger maps rely on the follow camera).
- Generated layouts can change with stack-access validation: `savestate.js` records `layoutVersion` 5 and rejects older saves at every level instead of mixing their boxes with a different layout. Rejected autosaves restart the level.
- After layout selection, colour areas are fitted to the enlarged drop-point bounds without moving any drop point or changing the seeded layout.
- The final split rectangles are retained as `rooms`, alongside the existing doorway gaps; they are deterministic and reconstructed on load.

## Multiplayer truck views

`g` is bound to `g.trucks[g.self]`. Per-truck fields such as `fl`, `carried`, `H`, and `bonks` are forwarded onto that truck. `truckView(g, i)` exposes another truck through the same gameplay interface.

## Stacks and boxes

A stack is plain data with `layers` in bottom-to-top colour order. Matching arrays describe rotation, offset, and per-box condition:

```js
{ x, y, a, layers: [color...], rots, offs, pen }
```

`pen` carries crash damage, placement loss, decal identity, and special flags such as open top, wide box, barrel part, and toppled/loose state. Inspection photos and zone history are level-wide in `g.inspections`, keyed by drop point and stack fingerprint. Individual `reportedDamage` and `reportedWonky` findings follow the boxes through movement, saves and snapshots; splitting clears wonkiness on both parts, full repair clears damage, and reinspection replaces the findings.

- `MAX_LAYERS` and `MAX_H` are 5.
- Open-top boxes can only be the top box and block stacking.
- Wide 1 × 2 boxes stack only with other wide boxes and require both tines for handling.
- A barrel occupies two box levels on one pallet.
- A toppled/dropped unit becomes a rigid body (`js/falling.js`): physics decides where it lands, how it lies and what each impact costs (impulse per mass, corner/edge concentration, kinder in Easy; a slow floor topple is a few points, a height/crash impact saturates at 50). Falling bodies collide with floor, walls, stacks, trucks and each other, can chain-topple a struck stack, bonk/spook bots without injuring them, and a hard impact separates the pallet into its own body. Layers spawn on the pivot arc with progressively harder spin so a stack peels and tumbles rather than dropping flat. The rendered quaternion is authoritative throughout: cached box templates obey body pose, on sleep the unit converts back to a logical stack keeping its exact resting pose (`s.pose`, leaning poses included), and the fixer tractor beam starts from that exact pose and slerps it upright; a side/upside-down box cannot be lifted normally and does not satisfy a drop point. Bodies are plain data: saves and host snapshots carry a fall in progress, guests interpolate.

## Forks and carrying

`H` is the logical level. `hy` is physical fork height in hard mode and `hf` is a smoothed visual height. A carried stack begins at `H` and is released automatically once lowering reaches a resting stack or the floor.

Easy-mode fork actions are discrete. Hard mode continuously moves the forks while held; `TAP_S` distinguishes taps and holds, while `FORK_RATE` controls fluid motion. Lifting, lowering, ceiling contact, tine insertion, fork obstruction, truck lifting, and carried-stack collisions all run through `game.js` plus hard-mode helpers. Hard-mode pickup is centre-of-gravity over the support hull of the tine contact patches (`tineGuideCandidates`): CoG inside lifts, near the edge leans, outside topples toward the nearest support edge, and runner/tip-only contact blocks. A tap commits instantly (every unsupported candidate topples, including one tine under each of two boxes). A slow fluid raise is edge-lift physics, not a timer: forks keep travelling past pallet clearance and prop the unsupported edge up around its downhill pivot, lean angle derived from fork travel over the lever to the tine contact, so releasing the key holds the angle, lowering reverses it, and driving while propped recomputes support (deeper rescues into a pickup, pulling out disengages). Support transfer is hybrid: past clearance the tine edge is the edge that matters, with a critical angle derived from CoG overhang so a centred short-tip box topples at a playable angle. Past a 15-degree lean, upper interfaces creep downhill slowly while the bottom box stays pinned to the tines and never slips; slip remains as wonkiness on recovery. A group (or a stacked subgroup past its individual CoG support) topples only when lean plus slip carries its CoG past the support edge. The fork gauge is the same candidate map at every height, splitting two candidates vertically and three as a pyramid, with support outline, CoG dot, stripes and actual lean angle carrying meaning without colour alone. Easy mode keeps centre pickup and shows tine contact only.

## Zones and completion

A normal zone is done only when a stack exactly matches its requested `count` and its colour, with valid orientation and cargo state. Wide zones and barrel zones impose their special geometry/type rules. Extra boxes prevent completion.

A level is solvable in UI terms when the required zone state is complete and the local truck is parked sufficiently inside the parking rectangle. Parking does not automatically submit a poor score.

## Physics and damage

`forklift.js` implements rear-wheel steering with speed-sensitive lock and fork-height speed reduction. `game.js` resolves truck, wall, stack, tine, and carried-load contacts. Hard mode adds physically meaningful pallet runners, tine insertion, support, offset loads, and sideways placement validation.

Crash events update box `pen.crash`, dents, repairable-loss totals, sparks, sound, rumble, and popups. Crooked placement is tracked separately through `pen.sq` and placement-loss helpers. Inspection fingerprints, photos, and reported zone keys live in `g.inspections`, so replacement inspector bots retain the level's reports.

Falling and toppling preserve deterministic visual state. A horn creates a bounded jolt around the local and network trucks without allowing normal boxes to leave their stack arbitrarily.

## Oil and cleanup

Barrels have a finite oil supply. Drops merge into nearby puddles, tracks are generated by tyres, and the cleaner bot removes oil and fresh skid marks. Oil affects grip. The cleaner has no authority to change level completion conditions.

## Scoring

The maximum score is derived from all boxes, with special cargo worth its implementation-defined points. Completed zone stacks earn box points minus damage and visible placement penalties. Damage outside completed zones is still deducted. Results and final records are then processed through `highscores.js` and `main.js` with time penalties and mode-specific handling.

Hard mode can hide placement deductions until the inspector reports them; the helper functions support both full and reported-only scoring views.

## Level generation

`generateLevel(levelNumber, seed)` is deterministic. Difficulty increases warehouse size, walls, colour count, stack count, and maximum height within caps. Generation guarantees:

- matching box and zone totals;
- valid non-overlapping placement;
- a positionally reachable route from the start to stacks and zones;
- room/door and pallet-approach clearance constraints.

It does not prove every generated arrangement is mechanically solvable under real forklift motion. Keep seed output stable unless a layout-version migration is planned.

## Rendering state

Visual-only state must remain separate from rules wherever possible. Examples include smoothed `hf`, truck pop scale, fall views, photo scenes, particles, skid display, and camera state in `main.js`’s `view` object.
