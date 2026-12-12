# Multiplayer and networking

## Authority model

Online play is host-authoritative. The host runs the game simulation; guests send normalized input and render host snapshots. Observer hosts run and display the warehouse without occupying a driving truck.

Up to four trucks are represented in `g.trucks`. Local multiplayer is separate and cannot run concurrently with an online party.
Truck bodies occupy the floor through 2.5 box levels; carried loads collide with another truck only when their vertical spans overlap. This applies in both physics modes and when deciding whether newly joined trucks need spawn ghosting. Lowering cargo into another truck is softly blocked without damage; held hard-mode lowering stops at the clearance height until that truck moves away.

Local gamepad camera state is held per joined slot by `local.js`, not in the simulation. The keyboard's camera state remains in `main.js`; `render.js` combines cabin and chase views with one shared overview for players in overview mode.

`main.js` starts simulation and the level timer immediately for online parties and when local multiplayer is enabled, including restored maps. Menus do not pause either mode; local gamepad polling continues while the keyboard player's menu is open. `local.js` consumes the joining A press until release so it cannot raise the new truck's forks in hard mode.

## Transport

- `net/relay.js` — party creation/join, relay events, and public signaling service integration.
- `net/peer.js` — WebRTC peer connection and data-channel transport.
- `net/host.js` — authoritative host, guest slots, snapshots, rounds, votes, and level/mode transitions.
- `net/guest.js` — join/welcome handling, outgoing input, snapshot interpolation, and leave/disconnect behavior.
- `net/protocol.js` — compact JSON message/snapshot shape and interpolation.
- `net/predict.js` — local guest prediction for responsive input and fork actions.
- `net/vote.js` — anonymous votes, eligibility, timers, and action execution.
- `net/round.js` — readiness and round transition state.

The relay is required for room creation and signaling. A successful party is not transport-only static hosting.

## Snapshot boundaries

A snapshot carries truck fields, stacks, oil, skid marks, cones, tape, short-lived tape collision and cargo landing effects, repair station and hatch, bot state, status/time/clock, and mode-specific endless state. Guests rebuild mast collision and invalidate static meshes when the station placement changes. Full stacks are resent after changes and periodically because the fast channel is unreliable. Photo scenes may be recovered separately from compact inspector metadata.

For visual driver poses, guests send optional cabin look yaw, pitch and automatic head-turn settings, or the active chase camera's forward and right vectors, with their input. The host validates these and includes them with each truck in snapshots; absent or invalid looks fall back to the default pose. Older clients that do not understand chase looks also fall back to their default pose. These fields do not affect simulation or saves.

Guests interpolate between delayed snapshots. Prediction uses the synchronized walls, repair station and hatch, and must be compatible with the host’s authoritative correction; do not make visual interpolation fields authoritative.
All six bot types and extra cleaners interpolate body positions and shortest-path headings on that same timeline without modifying buffered snapshots. Job state and visibility remain discrete; hidden, missing, or replaced bots (identified by `generation`) are not blended.

## Compatibility

Party creation and joins check the hard-physics version. Normal mode can ignore hard-physics-only state, but a hard-mode party must use the same `HARD_PHYSICS_VERSION`.

Changing any of the following requires tests for snapshots, saved state, or both:

- `TRUCK_FIELDS`;
- stack and `pen` layout;
- bot state shape;
- endless truck/gate representation;
- fork/physics versions;
- vote/round payloads.

## UI ownership

`main.js` owns the party menu, join URLs, QR/badge state, vote notices, round countdowns, and transition loading. `render.js` draws party badges and observer join cards. `net/*` remains browser-integration-friendly but should not own unrelated DOM pages.

Completed party levels display the player-count-specific global leaderboard over the photo heap, without a fabricated local party leaderboard. The host submits the party score as before. A guest's Continue signals readiness immediately (or when the round message arrives); End leaves the party, while the host has no End action there. Observer-hosted round deadlines and remote transitions remain authoritative over the photo presentation.
