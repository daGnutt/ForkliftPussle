# Modes, bots, repair, and scores

## Endless mode

`js/endless.js` converts a generated layout into an unloading/fill-the-truck loop. It owns incoming and outbound trucks, bays, gates, cargo references, delivery timing, run completion, and endless snapshots. It layers these fields on the normal `g` object; ordinary stack, fork, collision, and truck rules still come from `game.js`.

When an incoming dock lorry leaves, `clearDock` removes skid marks, cones and oil from the trailer floor plus a 0.2-tile margin, hides bots there, and returns a fix bot's carried box to the warehouse. `main.js` handles endless start, manual end, result entry, and score submission. `net/protocol.js` serializes the mode-specific moving truck/gate state for guests.

## Daily challenge

`js/daily.js` starts the fixed maximum-difficulty level 22 in hard mode using the UTC date as its seed. It stores one attempt per UTC date, resumes valid progress only for the same date, and does not silently replace invalid saves. `g.daily` identifies the date; daily scores use board level -1. The splash shows matching player-name positions on today's and yesterday's boards, paging beyond the top 100 when needed; names are not verified identities.

## Bot modules

`js/bot.js` is the public barrel used by gameplay, saves, tests, rendering, and overlays. Concrete modules:

- `common.js` — shared geometry, identities, lanes, truck/pallet spacing, and bot helpers.
- Hatch placement keeps its inner entry point at least 2.5 tiles from the repair pad so boxes set down for repair do not obstruct bot arrivals.
- The wall hatch is 0.9 tiles wide and 1.65 tiles tall, clearing every bot in its travel pose, including the tape bot's antennas.
- `state.js` and `worker.js` — shared state transitions, fleeing, right-of-way, job progress, and movement integration.
- `nav.js` — grid building, routes, replanning, path following, and recovery helpers. A forklift-blocked route counts as a failure; the bot travels to a new clear loiter position before retrying without resetting that count. Repeated failures still trigger replacement. Tines and carried cargo above a bot's height do not obstruct it; bodies remain obstacles. Lowering a carried box onto an exposed bot explodes it.
- `spawn.js` — hatch spawn/despawn sequences and commit registration.
- `recovery.js` — route or floor-arrival repair, replacement bots, and debug explosions. `setBotCrashHook(fn)` registers a callback that runs just before a bot explodes on its own (`routeFailed` from route or stuck failures), with `{ bot, reason: 'route'|'stuck', … }`; debug explosions never call it and hook errors are swallowed. Bots in the hatch lane delay emergence but do not force floor-tile arrivals; loitering bots avoid the hatch lane.
- Floor arrivals open only one lid at a time. The first safe tile is retained as `g.botArrivalTile` for subsequent arrivals (including across saves and party snapshots); an occupied tile delays the next bot rather than selecting another tile.
- `cleanbot.js` — oil and fresh skid-mark jobs.
- `inspector.js` — hard-mode placement inspection and photos.
- `conebot.js` — cone selection and placement around dangerous or work areas.
- `tapebot.js` — tape and post perimeter creation.
- `fixbot.js` — repairable loads and station work.
- `loiter.js` — idle observation and parking behavior.
- `speech.js` — bot speech state and messages.
- `mesh.js` and `render.js` — bot 3D shape composition.

Bot job selection excludes targets that are within two tiles of a live forklift's collision circle.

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
