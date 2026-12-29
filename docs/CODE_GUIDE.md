# Code guide

Pallet Polka is a static browser application written as native JavaScript ES modules. It has no build step and no runtime package dependencies. `index.html` is the player entry point; `BotViewer.html` is a separate developer tool.

The gameplay world is rendered with WebGL2. A Canvas 2D layer supplies HUDs, menus, photos, and results. WebGL2 failure is a fatal UI state, not a fallback mode.

## Start here

- [Core modules and runtime](code/modules-core.md)
- [State and gameplay rules](code/state-and-rules.md)
- [Game modes, bots, repair, and scoring](code/modules-modes.md)
- [Audio and visual modules](code/modules-audiovisual.md)
- [WebGL2 renderer](code/modules-3d.md)
- [Multiplayer and networking](code/multiplayer.md)
- [Special cargo and features](code/features.md)
- [Project, PWA, and persistence](code/project.md)
- [Testing and validation](code/testing.md)
- [Shared terminology](VOCABULARY.md)

## Runtime entry and control flow

```text
index.html
  └─ js/main.js
       ├─ creates/restores game state
       ├─ wires keyboard, touch, gamepad, menus, and settings
       ├─ coordinates solo, endless, local multiplayer, and online parties
       ├─ advances js/game.js in a fixed 1/120 s timestep
       ├─ draws through js/render.js and js/gl/*
       └─ persists state, scores, and preferences
```

`main.js` owns browser integration and lifecycle. Gameplay modules must remain DOM-free so they can run in Node tests. The game state is plain data apart from non-enumerable root/truck bindings and view proxies.

## Module boundaries

- `game.js` is the authoritative local simulation: trucks, forks, stacks, impacts, damage, scoring, completion, oil, and photo triggers.
- `forklift.js` supplies the bicycle-model vehicle and shared forklift geometry.
- `level.js` deterministically generates layouts and validates placement/reachability.
- `hallways.js` derives cached room-clipped convex hulls between door openings on different walls, shared by bot parking and debug drawing; no save or network fields are added.
- `doorways.js` shares doorway axes, right-hand lane centers, approach distance, paired-door flow assignments, and directional floor-arrow polygons between navigation, threat checks, and decals.
- `hard-physics.js` owns versioned hard-mode contact/support behavior.
- `geom.js` contains shared collision and spatial helpers.
- `input.js`, `gamepad.js`, and `local.js` normalize controls and local players.
- `main.js` starts multiplayer simulation and timekeeping immediately and keeps both running in menus; solo restored maps wait for gameplay input. Normal/endless browser checkpoints require 10 seconds on the map timer, unlike daily saves.
- `savestate.js` serializes and validates versioned save/import data.
- Oversized crash-report snapshots use a gzip/base64 JSON envelope; `savestate.js` imports these alongside normal saves.
- `endless.js` is a mode layered on the same game state.
- `bot.js` is the public bot barrel; concrete behavior lives under `js/bot/`.
- Bot movement routing uses a transient root-scoped ticket: at most one bot receives a route ticket per simulation tick. Queued flee requests receive priority, with periodic service for normal work; ties favor the bot that has gone longest since its last ticket. Valid routes remain in use while a replacement waits. A newly threatened bot without a route may take a short collision-checked sidestep while waiting.
- When a cleaner's best route misses its target, bot-blocker and truck-blocker diagnosis is staged over later route tickets instead of launching several full searches in one tick. The bot waits in place between checks; this transient diagnosis is not saved. Score-only Dijkstra searches may stop early only when a caller supplies a proven lower bound that cannot beat the current best score.
- Bot travel accelerates and brakes across routed and scripted movement; `motionSpeed` is saved and reconciled with actual frame displacement, while `travelSpeed` continues to drive effects and safety checks. Fleeing bots may reverse toward a waypoint when it avoids a longer turn; other travel stays forward-facing.
- `bot/companion.js` tracks doorway crossings and player attribution for completed bot jobs.
- `bot/sorterbot.js`, `bot/sorter-plan.js`, and `bot/sorter-pad.js` own the sorting bot, reserved fan jobs, and drop-off pads; see [modes and bots](code/modules-modes.md).
- Bot navigation ignores tines and carried cargo above the bot's height. Slow forklift contact pushes bots aside; fast contact or lowering a carried box onto an exposed bot explodes it.
- Destroyed bots remain hidden after their explosion until work is available for them; the explosion itself creates oil that can call a cleaner.
- In easy mode bots pass through each other; hard mode retains bot collision and yielding.
- Bot beacons follow their current state; fleeing bots remain red and pause work for 0.75 seconds after the last threat. Forklift scare and calm distances both increase with the approaching truck's speed. A bot keeps escaping and replanning beyond the calm distance while a nearby truck approaches in its lane, unless it has made no progress for one second; otherwise it only restarts within the closer scare distance.
- Bot routes anticipate right-hand doorway lanes during pathfinding, aligning up to 3.5 tiles before a crossing when a safe route fits within two extra tiles and the travel budget. Paired doors between the same rooms receive opposing right-hand flow assignments; ordinary routes prefer their assigned direction while retaining safe fallback. Flee routes ignore paired-door flow and doorway lane preference. When a moving forklift approaches, fleeing prefers a nearby reachable destination outside its projected lane on either side, retaining a previous side when possible. A short straight-motion prediction compares a potentially dangerous lateral route with a same-side forward fallback; if no lateral exit is reachable, the ordinary fallback remains. Loitering bots remember their starting room while fleeing and prefer a reachable adjacent room when compatible with the nearby escape; jobless bots park in a reachable adjacent room after fleeing unless their attributed truck crossed a doorway, in which case they resume normal companion behavior. Saved bot fields `fleeFromLoiter`, `fleeFromRoom`, `fleeCompanion`, `loiterAfterFleeFrom` and `loiterTargetRoom` preserve these decisions across saves and party snapshots. Blocked or narrow lanes keep a fallback, and precise destinations within an approach are not shifted. Tape-route simplification preserves early approach and crossing points. Paired doors show a single centered flow arrow without a centerline, with a small cutout in the hazard stripes around each arrow; other floor markings and unpaired doorway decals remain unchanged.
- Approaching forklifts are ignored as flee threats only during proven-safe opposite-direction right-hand doorway passes. Checks use signed velocity, route intent, height-aware cargo/body clearance, and conservative turning limits; other forklifts and physical hazards still count. Threat detection projects turning body and cargo circles over a short horizon, and notices acceleration from rest without treating parked trucks as threats.
- Cone and tape-post lights start their own visual blink cycle when a forklift comes close and reset when it leaves; timing is not saved.
- Hard-mode right-of-way normally lasts at most three seconds at unloaded forklift top speed, with a one-second retry cooldown. A tape bot drawing an edge requests it from blocking bots while retaining tape speed. Actual bot travel speed drives fast bot dust, sparks and non-flee angry speech. Flee speech is attempted once per escape only after self-propelled route movement reaches 90% of the current flee speed; saved and synchronized `fleeSpeechAttempted` prevents repeats.
- The wall hatch clears every bot's travel pose. Blocked-hatch arrivals share one reusable floor tile (`botArrivalTile`), opening it for one bot at a time and waiting while it is occupied.
- The debug menu can bring all existing hidden bots out as companions of the default player truck, using normal hatch and blocked-hatch arrival handling without disturbing active bots.
- Debug overlay checkboxes default on in debug builds and persist in browser storage; testing builds enable the menu but start every overlay off. Statistics include the cleaning-job count, doorway outlines show companion crossing regions, crash-site outlines show the cone bot's intended perimeter, and cone targets show availability, blockers and recent completions.
- Wall-hatch traffic queues arrivals and returns, finishing active slides and clearing departures before admitting the next bot. Hatch departures require a reachable point clear of the lane; if walls, cargo or forklifts block the exit before emergence, bots use the floor tile. An exit blocked after emergence waits and retries without replacement. Other bots still queue for the wall hatch. Waiting spots prefer distance from the hatch approach, bots, and their routes; bot-only route blockages yield with a bounded grace period before counting failures.
- Return-home routes use goal-directed A* with best-effort fallback for unreachable hatches. Queued bots retain valid waiting routes and parking spots instead of searching on every retry timer.
- A stuck bot's initial escape route is limited to three tiles rather than sending it across the warehouse; legacy saved routes that clearly move away from a job are replanned.
- If forklifts make an otherwise reachable bot route unavailable, the bot approaches a nearby safe point and waits without route-failure penalties; it retries after a blocking forklift has moved at least one tile. This wait is saved with `routeLoiter`.
- Idle bots search locally for parking near walls or cargo, clear of forklifts, bot routes, sorter work areas and the hatch; they keep suitable spots without requiring a sightline.
- Discretionary bot parking and waiting (including companion/tape/photo destinations) prefer reachable spots outside door-to-door hallways, allowing fallback inside cramped rooms. Fallback scores add 0.75 per footprint-overlapped hallway alongside distance/clearance; suitable current spots require a meaningful improvement before moving. Active job positions are unchanged. The independent Hallways debug overlay shows the same polygons.
- Idle bots stay out indefinitely and park within their current room. They follow the player attributed to their last job, or a randomly chosen live truck if none is attributed, into the room that player left. A jobless bot that finishes fleeing parks in a reachable room adjacent to where it was spooked, unless its attributed truck crossed a doorway during the flee; then it resumes normal companion behavior and parks after that truck. If crossing history is unavailable after a restore, distant idle bots catch up to the adjacent room on a route toward their player. If that player enters the bot's room, it stays there and cancels any companion trip. Destinations are reserved, disrupted routes retry for a bounded time, and real work takes priority.
- The cleaner follows open oil spills' edges, then drives its rotating brush back and forth once the shrinking spill is within brush reach of its center, periodically changing its scrubbing direction. During an Inspector area photo, a cleaner pauses a skid-mark task in saved/synchronized `photoSkidTask` to pose and resumes it afterward; oil work takes precedence over posing. It defers targets inside active sorter work areas, refreshes whether cargo covers its current target, and temporarily skips inaccessible cleaning jobs without counting them as navigation failures.
- Level inspection history lives in `g.inspections` (zone keys, stack fingerprints, individual reports, and grouped `areaPhotos`), independently of both stacks and the inspector bot; saves and party snapshots preserve it when the bot is replaced. A completed taped area gets one frozen group photo after its best-effort tape job settles; post replacements invalidate and refresh that photo. If a stack's rescan fails, its group photo is discarded and the other stacks in that area are photographed individually.
- `inspection-findings.js` tracks reported damage and wonkiness on individual box penalties independently of zone reports; the findings follow cargo through saves and party snapshots. Splitting clears reported wonkiness on both parts, and full repair clears reported damage.
- Idle bots trail a Tape bot only once it begins drawing an edge, choosing a calm spot in a work room of at least 144 tile² or waiting through the nearest door in a smaller room. Followers wait for that area's pending photo even if another tape job starts; when the Inspector is assigned the photo, idle bots follow behind it with spacing and hurry to fan out near its viewpoint. They pose outside the taped perimeter between the Inspector and zone, facing the Inspector at alternating ±30-degree angles while leaving the photo centerline clear. In hard mode the Inspector does not use right of way or yell at its photo group; a blocking participant moves aside or advances in a narrow corridor when possible. Forklifts and other workers remain threats. Bots resume following tape or their last-job forklift after the photo or if it is invalidated; real work takes precedence. A nearby Cone bot poses instead of retrieving obsolete cones, but placing new cones takes precedence. The zone-photo laser is hidden while its flashlight remains on; individual stack inspections still use the laser. After the area scan, the Inspector waits for nearby idle bots with reachable poses to arrive and face it, up to five seconds total from scan start.
- Extra cleaners join when outstanding oil drops and skid marks exceed successive multiples of 400, and return to the hatch below the corresponding 200-job lower thresholds. Their state is saved and synchronized.
- The cone bot places a clockwise, roughly one-tile-spaced perimeter around merged crash-debris clearance circles. A target is satisfied by any upright cone within 0.25 tiles or by lying inside a drop point; targets inside permanent walls are omitted. Targets start available and are checked only when selected; the bot can approach a clear placement between grid centers. Replacement placements in the Tape bot's active area pause until that area job ends, while fallen cones remain collectible. Failed placement checks are rate-limited; blocked targets retry on relevant obstacle changes or after five seconds, and forklift-blocked targets lose priority and retry after a five-second target cooldown. Spill cone positions stay at their existing outer radius while a cleaner is working on that spill, then reconcile to the smaller spill once the cleaner leaves; `coneBot.spillRadii` tracks those target radii. Fixed or upright crash boxes remain marked until a forklift bumps or picks them up; warnings for still-toppled boxes persist through repair.
- When all Cone bot work is unavailable, it may move to a waiting spot once and then parks normally while retries continue, rather than repeatedly pacing between spots.
- `demo.js` controls the splash forklift's random roaming and pallet jobs through the normal fixed-step hard-mode simulation and supplies its dedicated warehouse layout. Available pallet jobs are selected in random order without repeats until all currently available jobs have been chosen.
- `daily.js` persists daily attempts and consecutive-day completion streaks shown on the splash; score pulls merge matching server daily dates into the local streak. The splash panel waits for the initial daily-position lookup, with an offline timeout.
- `splash-mode.js` tracks played modes and highest level for splash recommendations; `main.js` connects these to daily saves and controls.
- `render.js` owns HUD, result, overlay, minimap, and 2D photo drawing.
- The shared minimap includes sorting-spot plusses, visible-bot dots, high-contrast barrel circles, and rotated wide-box footprints, including forklift-carried loads; these markers add no simulation or saved state.
- At level completion, large photos repeatedly enter from alternating edges and overlap in a bounded heap above the warehouse. Scores and completion actions appear above it; Continue shows scores for three seconds, then only the heap and an input prompt until a new key, touch, or gamepad button continues. Online round timers remain authoritative, and reduced effects do not disable the heap.
- Scores stay visible in fullscreen: desktop retains its full-size bar, portrait touch uses a compact header above the minimap, and touch landscape keeps its existing layout.
- `js/gl/` owns the gameplay world renderer, cameras, meshes, models, overlays, and photo rendering.
- Forklift drivers and their animated controls are visual-only; their head and torso follow their cabin camera. In a player's own chase view the driver uses the default cabin pose; other multiplayer views show the driver's synchronized chase heading with a more horizontal gaze. Cabin views use the same forklift model as other views, hiding only the local driver's head unless bare forks is enabled.
- Local multiplayer keeps independent visual camera state per controller; keyboard and mouse control the keyboard truck's view, and players in overview share one viewport. Manual cabin look disables steering-driven head turns until the camera is reset or the cabin view is re-entered.
- The warehouse overview defaults to 5 degrees of rotation, adjustable from -45 to +45 degrees in the camera menu; manual orbit and explicit look cameras retain their selected direction.
- Touch overview following allows the viewport to extend beyond every map edge, including with overview rotation.
- Rotating the overview enters a chase orbit that holds its position around the forklift for three tiles of travel before returning toward overview.
- `net/` owns relay, signaling, host/guest simulation, snapshots, prediction, voting, and round transitions.
- Online guests interpolate bot body positions and headings alongside remote trucks, keeping bot jobs, visibility, and replacement generations discrete.

## Key state and rule invariants

- Simulation coordinates are tiles. One ordinary box is 1 × 1; each fork level is one box height.
- `g` is the active local-truck view over the shared root. In multiplayer, `g.trucks` contains up to four trucks and `truckView(g, i)` exposes another truck’s per-truck fields.
- Fork level `H` is logical. `hy` and `hf` are physical and smoothed drawing values where applicable.
- Stack `layers` are bottom-to-top colour indices. `rots`, `offs`, and `pen` use the same indexing.
- Tines do not collide with ordinary box sides in easy mode; pallet and box contact rules differ in hard mode.
- Carried layers are everything from the fork level upward. Lowering releases and merges the carried stack at its resting height.
- Multiplayer truck bodies extend 2.5 box levels high; truck-to-load collisions require vertical overlap, so a truck can pass beneath sufficiently raised cargo.
- Lowering carried cargo into another truck is softly blocked without damage; held hard-mode lowering stops at the clearance height until the truck moves away.
- The sorter retains an already-correct bottom group or rebuilds incrementally on the staged bottom color while unloading the source. It lifts consecutive same-color source layers together, gripping below the group and preserving barrel pairs and open-top placement. When a source group is the next required color, it goes directly onto the staged rebuild rather than through a color slot. The original bottom box's orientation, rounded to the nearest 90 degrees, sets the rebuilt bottom's heading; each upper box aligns to the nearest of that heading or its opposite. The result returns to its pickup point; hard and endless pads also accept crooked stacks without sorting them.
- At sorting jobs, repairably damaged plain boxes (`pen.crash > 0`, excluding wide boxes and barrels) are staged in fan slots as the sorter reaches them; a damaged open-top group is buffered separately when other damaged boxes remain and reunited on top. The original stack remains visible until its layers are picked up. The sound stack is sorted and returned first. The staged damaged stack gets a second job only if it needs sorting; if its fan cannot fit, the job waits for space. All boxes remain ordinary world stacks or carried cargo, so saves and scores count them normally.
- When a forklift blocks an accepted sorter work area and no other job is available, the sorter waits facing it, preferably between it and the source, with the work beacon blinking. Normal threat fleeing still applies.
- A sorter holding cargo pauses without releasing it when its work area becomes blocked. A fleeing sorter's cargo follows its bot-local grip with a damped positional spring and retains its rotation relative to the bot; once calm it returns pieces to their source or slot when possible, or lowers cargo onto clear floor before continuing or abandoning the job. Recovery and spring state survive saves and party snapshots. If fleeing cargo collides with a wall or a box, the sorter is destroyed, or its fleeing job is invalidated, the load falls from its current position and height using the ordinary tumble and landing effects; hard mode retains the load in place if no landing spot is available. Swept collision checks respect layer heights and allow existing pickup contacts.
- Sorting spots are placed with the level layout and floor decals are kept clear on and adjacent to them. Easy levels place one alignment spot that also accepts sorter jobs; hard and endless levels place the configured drop-off pads.
- Sorter pads pulse red for blocked eligible jobs unless a plan succeeds without forklifts; accepting a plan triggers a brief green glow and chime. Pad feedback is saved and synchronized.
- Pads leave already-grouped, tidy color stacks alone regardless of group order; crooked grouped stacks receive alignment only.
- Sorter arm rendering uses padded animated grippers, wrist tilt, articulated joints and load-sensitive flex/sway. During spring-carry recovery the grippers track the held box while the arms flex; these visual poses never move cargo or change sorting rules.
- Tracked bots store visual `trackLeft` and `trackRight` phases derived from travel and turning; these do not affect movement.
- Tape and post collisions queue short-lived visual break events for local and party rendering; normal tape-bot removal emits none, and events are not saved.
- Tape edges may contain saved detour posts at simplified fixed-obstacle navigation turns. Drawing waits for forklifts and, in hard mode, asks blocking bots to flee; broken edges are dismantled before rerouting, and broken relocated corner posts are reconsidered at their original positions.
- Falling cargo queues unsaved, synchronized landing effects at the end of its visual tumble. The repair-station mast is red and 1.5 box levels high; forks and cargo above it clear the mast while lower objects still collide. Its film emerges from a black slot facing the turntable and follows the receding tangent corner of the rotating box, with texture flowing toward it; repaired boxes retain a textured film on their sides.
- Whole-stack transport uses an eased pickup from the floor into the travel grip before moving; blocked set-downs hold their current cargo pose rather than resetting it.
- A zone is complete only for an exact height of one colour, subject to special cargo rules.
- The inspector prefers a clear camera viewpoint at least one tile from the stack's box footprints, falling back to a closer one if needed. If forklifts block every pending inspection route, it waits/repositions and retries without consuming its replacement budget. Scans take 1.2 seconds per stack regardless of height and 2.4 seconds per taped area; a group photo can wait up to five seconds total for an eligible poser at most two route tiles away or turning in place; a truck portrait waits up to twelve seconds for a poser up to sixteen route tiles away, recruits posers from across the map to close, frame-aware spots beside or in front of the truck (inside the 1.6-tile portrait frame, partly obscuring it, exempt from the parking truck clearance, with other-side fallback spots; a poser counts as ready only if its goal projects inside the frame), holds for a second poser while other bots could join, and at pick time summons the hidden cleaner, then the cone bot, only until two non-Inspector bots are out or coming (not when oil or a known cone placement would claim them instead; summoned bots still emerging count toward the hold); during the scan the subject driver turns toward the Inspector, easing over 0.8 s and clamped to 120 degrees, as a visual-only override derived from synced state on every client (never writing the synced cameraLook, skipped in the subject's own live cabin view, baked into the captured scene, released at the flash or an abort); its caption is written on two lines. The saved and synchronized task scan start keeps that limit fixed. The area camera prefers a reachable view of the entire zone, moves closer if necessary, and otherwise picks the least-obscured available view; trucks are sight obstacles from the camera eye, and a truck-blocked shot re-picks rather than starving into photographing the truck. Area photos use wide-angle framing for the area and tallest stack, while idle followers fan out outside the perimeter between it and the zone, clear of the centerline. The articulated shoulder flashlight tracks the target with damped, speed-limited rotation and illuminates the captured photo. Once all stacks in a taped area have current successful reports and the Tape bot has no remaining available work there, the Inspector replaces their end-gallery photos with one area photo; changing a stack or replacing a tape post makes that photo stale. A failed rescan removes the group photo and queues the other area stacks for individual photos. While idle it points the unlit flashlight at nearby stacks and visible bots, never forklifts. Its visual `lampPose` is saved and synchronized without affecting inspection rules. During sorter alignment, all layers above the gripped box rotate and translate rigidly with it.
- GPS guidance routes carried repairable cargo to the repair station (only after the damage is reported in hard mode) and uniform-colour cargo to an unfinished matching drop zone, selecting the shortest total doorway-centre route and switching waypoints at doorways. Paired one-way doors contribute only to travel in their assigned direction. Arrow angles follow a damped spring, with independent visual-only poses per truck, arrow and projection mode. Navigation arrows have no camera-menu option; the old zone/repair GPS keys are dropped at startup. The repair-station glow and minimap blink appear only during its explanatory tip. Roof arrows become an arrival X within four tiles of their final destination. The overview/chase sorter tutorial arrow tail starts at the projected stack centre, with its marker just outside the cargo. Cabin uses a fixed dashboard GPS slot for sorter guidance; zone/parking navigation, the alternative repair arrow and stack height show on the left A-pillar display box, the cabin counterpart of the roof display. Dashboard world bearings are sprung before subtracting truck heading, so steering responds immediately and head look or cargo visibility never changes guidance.
- Hard-mode save/network compatibility is guarded by `HARD_PHYSICS_VERSION`.
- Do not change serialization, stack indexing, truck-field lists, level generation, or snapshot field lists casually; saves and online parties depend on them.

## Change discipline

1. Keep game rules and simulations DOM-free.
2. Make the smallest complete change in the owning module.
3. Prefer deleting dead paths over adding another abstraction with the same responsibility.
4. Add or update a scenario in the matching `test/<category>.test.js` for gameplay, persistence, protocol, rendering, or control behavior.
5. Run the relevant category during development and the full suite before merging to `testing` or `main`.
6. Update `README.md` for player behavior and the matching file under `docs/code/` for architecture, rules, state, or module changes.
7. When adding a shipped JS module, add it to `sw.js`’s `CORE` list and bump `CACHE`.
8. Keep release branches local unless explicitly requested; do not merge or push `main` automatically.

## Validation commands

```sh
npm test
node test/run.js render bot input
TRACE=0 npm test
python3 -m http.server
```

There is no linter or build command. `git diff --check`, `node --check <file>`, targeted tests, and a browser smoke test cover the available validation layers.
