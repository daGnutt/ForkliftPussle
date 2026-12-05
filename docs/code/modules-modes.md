# Modes, bots, repair, and scores

## Endless mode

`js/endless.js` converts a generated layout into an unloading/fill-the-truck loop. It owns incoming and outbound trucks, bays, gates, cargo references, delivery timing, run completion, and endless snapshots. It layers these fields on the normal `g` object; ordinary stack, fork, collision, and truck rules still come from `game.js`.

When an incoming dock lorry leaves, `clearDock` removes skid marks, cones and oil from the trailer floor plus a 0.2-tile margin, hides bots there, and returns a fix bot's carried box to the warehouse. `main.js` handles endless start, manual end, result entry, and score submission. `net/protocol.js` serializes the mode-specific moving truck/gate state for guests.

## Daily challenge

`js/daily.js` starts the fixed maximum-difficulty level 22 in hard mode using the UTC date as its seed. It stores one attempt per UTC date, resumes valid progress only for the same date, and does not silently replace invalid saves. `g.daily` identifies the date; daily scores use board level -1. The splash shows matching player-name positions on today's and yesterday's boards, paging beyond the top 100 when needed; names are not verified identities.

## Bot modules

`js/bot.js` is the public barrel used by gameplay, saves, tests, rendering, and overlays. Concrete modules:

- `common.js` — shared geometry, identities, lanes, truck/pallet spacing, and bot helpers. Wall-hatch reservations are transient, keyed by hatch object, and queue arrivals and returns in request order. An active slide takes precedence after restore; emerging bots keep the reservation until they clear the approach before starting work. Cancelled or destroyed bots release their place.
- Hatch placement keeps its inner entry point at least 2.5 tiles from the repair pad so boxes set down for repair do not obstruct bot arrivals.
- The wall hatch is 0.9 tiles wide and 1.65 tiles tall, clearing every bot in its travel pose, including the tape bot's antennas.
- `state.js` and `worker.js` — shared state transitions, fleeing, right-of-way, job progress, and movement integration.
- Flee routes favor reachable spots outside approaching forklifts' projected lanes, with a small preference for the previously chosen side. Obstacles and other threats remain relevant, so confined bots can still run ahead.
- `companion.js` — per-truck doorway crossing observations and source-player attribution helpers. Confirmed crossings schedule only idle bots whose last completed job has that player as its known source. The newest crossing replaces a pending request, work cancels it, and departed/reused truck slots lose their old attribution. Unattributed or mixed-source jobs do not guess an owner. Companion parking reserves other bots' destinations, and an established route blocked in transit can retry for up to 60 seconds; searches remain bounded and are staggered.
- `nav.js` — grid building, routes, replanning, path following, and recovery helpers. A forklift-blocked route counts as a failure; the bot travels to a new clear loiter position before retrying without resetting that count. A route reachable with bot obstacles removed, but with trucks and work-area reservations retained, first yields and asks idle blockers to move. Saved bot field `botWaitSince` limits this grace period to 10 seconds per counted failure; a successful route clears it. Persistent blockages and genuinely unreachable travel/home routes still trigger replacement. Waiting spots prefer distance from bots, their immediate paths, and the hatch approach, with soft penalties so cramped rooms still have a fallback. Tines and carried cargo above a bot's height do not obstruct it; bodies remain obstacles. Lowering a carried box onto an exposed bot explodes it.
- `spawn.js` — hatch spawn/despawn sequences and commit registration.
- Home routes opt into goal-directed A* in `nav.js` and stop at the hatch approach; unreachable goals retain the scored best-effort fallback and normal recovery. Waiting searches prune candidates whose maximum clearance/room rewards cannot beat the current best.
- `recovery.js` — route or floor-arrival repair, replacement bots, debug explosions, and requests to spawn all hidden bots. Debug spawn requests assign those bots to the default player truck and persist until arrival, using normal hatch or blocked-hatch floor-tile handling. `setBotCrashHook(fn)` registers a callback that runs just before a bot explodes on its own (`routeFailed` from route or stuck failures), with `{ bot, reason: 'route'|'stuck', … }`; debug explosions never call it and hook errors are swallowed. Bots in the hatch lane delay emergence but do not force floor-tile arrivals; loitering bots avoid the hatch lane.
- Floor arrivals open only one lid at a time. The first safe tile is retained as `g.botArrivalTile` for subsequent arrivals (including across saves and party snapshots); an occupied tile delays the next bot rather than selecting another tile.
- `cleanbot.js` — oil and fresh skid-mark jobs. Targets inside reserved sorter areas are deferred, including committed jobs and neighboring marks within brush range. Coverage is refreshed as cargo moves, replanning to brush reach when covered and normal cleaning distance when uncovered. Inaccessible cleaning jobs are skipped for 10 seconds after 3 seconds of rate-limited retries, without consuming route failures; forklift-blocked routes and genuinely stuck movement retain replacement behavior.
- `inspector.js` — hard-mode placement inspection and photos; each stack scan takes 1.2 seconds regardless of height.
- `conebot.js` — cone selection and placement around dangerous or work areas.
- `tapebot.js` — tape and post perimeter creation.
- `fixbot.js` — repairable loads and station work.
- `sorterbot.js`, `sorter-plan.js`, and `sorter-pad.js` — tracked sorting bot, fan planning, and deterministic drop-off pads. Easy levels hunt mixed stacks far from forklifts and relocate them if needed; hard and endless modes service pads only, including straightening otherwise sorted crooked stacks. Pads are placed where a five-color fan can fit once movable obstructions are cleared. Blocked jobs wait while other available pads can be serviced.
- Pad `blocked` flags indicate planning failures that persist with forklifts removed; `call` records the accepted job and game-clock time for a brief green glow and one chime. Empty or ineligible pads stay neutral. These fields travel in existing saved pad data and party snapshots.
- On pads, colors already in contiguous groups need no sorting even when those groups differ from the preferred order; such stacks are serviced only if they need straightening. Easy-mode sorting still uses the preferred order.
- Sorter jobs snapshot bottom-to-top color order from level zone counts (ties by color index); endless uses the current world and carried cargo inventory. Open-top colors come last among boxes, barrels last overall. The bot leaves any already-correct bottom group on the source, or starts rebuilding at the staged bottom-color slot while boxes remain on the source. It adds staged colors as soon as all lower colors are accounted for, while keeping the open box above matching boxes. The job saves `baseAngle`, the original bottom's heading rounded to the nearest 90 degrees. The bot pivots at a fixed working position, centering the rebuilt bottom at that heading and each upper box at the nearest heading differing by a multiple of 180 degrees, with barrel halves kept together. Older jobs without `baseAngle` recover it from available cargo when resumed. It returns the finished stack to the pickup point, waiting if that point is blocked. Relocation and recovery pickups route to any reachable side with unobstructed arm access. A completed load retains its sorted layer signature until changed, preventing endless inventory changes from immediately requeuing it. Source, staged, and assembled stacks carry job tokens so theft abandons the job; scares restore held cargo and resume. Other bots avoid planned work areas; the sorter can crush cones but does not request them. Spring-driven segmented arms rest ahead of its head and animate independently of cargo handling. Job phases, cargo and pad state are saved and synchronized, and the debug overlay shows routes, slots, and stacking order.
- Source pickups take the full consecutive top group of one color, gripping at its lowest layer without taking any preserved bottom layers. Layer rotations, offsets and condition travel with the group; barrel halves stay paired. A group capped by an open box uses the buffer and is transferred intact after other matching boxes, keeping the open box on top. Groups are straightened layer by layer after assembly; higher layers move rigidly with the layer being aligned.
- A source group whose color is next in the assembly order goes directly onto the staged rebuild, including the final source group. It uses the rebuild's position and height for pivoting/lowering and begins alignment on contact, without creating an intermediate color stack. Colors still waiting on earlier colors, and open boxes needing their buffer, retain staging behavior.
- Whole-stack relocation, return and recovery enter `transport-pickup` before travelling: `dropProgress` eases the load from its floor position into the short, raised travel grip while the bot stays still. The same saved progress resumes after save/snapshot restoration. During a set-down, a new obstruction pauses the load in place instead of resetting it to the travel pose.
- Sorter arms have alternating metal links, round cyan-accented joints, inner cables and telescoping shoulder pistons. Padded hook grippers open on approach/release and close on pickup or alignment, with wrist tilt and smoothed load flex/sway. Optional `armPose.grip`, `load` and `wrist` fields preserve the visual transition across saves and snapshots; older poses initialize them on the next step. These effects do not change cargo transforms, handling timings or status lights.
- `loiter.js` — idle parking behavior. Bots stay out instead of returning home after a timeout, searching at most three tiles of route travel for a clear spot and preferring nearby walls and cargo without requiring sight of a forklift. A companion request waits one second, with four seconds between attempts by that bot and at least 0.25 seconds between bots, then tries one goal-directed search to suitable spots away from the doorway in the room left. That search is limited to 30 tiles and 2,000 visited cells; it falls back to existing parking if blocked. A safe spot in the target room is retained. Old long lookout and return-home routes are discarded.
- `speech.js` — bot speech state and messages.
- `mesh.js` and `render.js` — bot 3D shape composition.

Bot job selection excludes targets that are within two tiles of a live forklift's collision circle.

In easy mode bots pass through each other without bot-to-bot collision avoidance or right-of-way requests. Sorter work areas and hatch arrival coordination remain protected; hard mode retains bot collision and yielding behavior.

Bot state is dynamic, saved, and synchronized. Treat identifiers, job keys, and snapshot fields as compatibility-sensitive.

`BotViewer.html` is independent developer tooling for editing and inspecting bot shape code. It has its own generated in-page template and is not a runtime source module.

## Repair

`js/repair.js` builds and updates the repair station and placement/fix logic. `js/repairhint.js` decides when guidance should be shown in the HUD. Repair work affects box damage/placement penalties but not the static level layout.

## Scores

- `js/highscores.js` — local scores, leaderboard filtering, final score/time formatting, and best-score helpers.
- `js/globalscores.js` — remote fetch/submit/pull synchronization and party score construction.
- `js/crashreport.js` — crash reports to `POST https://gameapi.gnutt.se/api/games/forklift/crashes`. Async `buildBotCrash` builds a `bot_navigation`/`bot_stuck` report from the hook info plus a `serializeGame`/`serializeEndless` snapshot. Snapshots over 64 KiB are losslessly gzip-compressed into a JSON `{ encoding: 'gzip', data: '<base64>' }` envelope, also limited to 64 KiB. If compression fails or remains too large, it falls back to dropping skid marks, then bot paths, else drops the state with `detail.stateDropped`. `reportCrash` is fire-and-forget with a plain-text body and a client-side 10/min limit. Consent lives in `localStorage` `forklift-crash-reports` (`yes`/`ask`/`no`, default `ask`); `main.js` queues report promises so the consent popup still pauses immediately while compression runs, and only sends accepted reports.

The local and remote score layers accept the same mode/level identity used by `main.js`: normal levels use the current level and seed; endless uses board level 0.

## Splash/demo

- `js/demo.js` — splash warehouse with a goal-driven forklift using fixed-step hard-mode gameplay physics. It chooses random high-speed roaming targets and randomly selects an eligible coned-off pallet to stage and return to its original zone, driving assertively between pickup and drop-off points. Its reckless driving can hit bots or pallets; tyre marks come from normal steering and collision physics. A completed multi-point area and the skid marks provide work for the normal cleaner, inspector, cone bot and tape bot. Parking is off the work lane and the repair station is absent.
- `js/splash3d.js` — full-screen splash background, orbit/chase/swing shot sequence, smoothed chase motion and wall clearance, fade timing, and visibility-aware animation.
- `js/visible-loop.js` — safe cancellation/restart across hidden pages and replaced loops.
