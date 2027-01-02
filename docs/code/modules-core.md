# Core runtime modules

## Entry and orchestration

- `index.html` — DOM shell, menus, HUD containers, splash, WebGL error state, control hints, and service-worker registration.
- `js/main.js` — application lifecycle, level and endless loading, fixed-step loop, resize/frame scheduling, menus, settings, tutorial, scores, photos, pause/resume, save UI, local/online multiplayer wiring, and splash startup.
- `js/firstplay.js` — opt-in isolated first-play QA storage.
- `js/testing.js` — testing-host and `?testing` detection plus test-banner setup.
- `js/visible-loop.js` — visibility-aware animation-loop lifecycle used by splash loops.
- `js/power.js` — resolution, frame-rate, and effects battery-saver policy.

## Simulation

- `js/game.js` — root game state, per-truck state, vehicle steps, fork actions, carried loads, stacking, collision resolution, damage, scoring, zones, parking, oil, horns, and photos.
- `js/forklift.js` — forklift dimensions, maximum layers, truck colours, rear-wheel-steering bicycle model, gears, speed and steering.
- `js/level.js` — seeded deterministic generator, room/wall generation, stacks, zones, bays, parking, hatch constraints, reachability checks, special cargo, and seed parsing.
- `js/geom.js` — polygon, rectangle, SAT/collision, route, zone, pallet, and support geometry helpers.
- `js/hallways.js` — transient layout-derived door-to-door convex polygons, footprint overlap queries, and off-hallway-first discretionary destination selection. Door openings are intersected with each room boundary; same-wall pairs are excluded. Geometry is shared by bots and debug drawing, not serialized.
- `js/doorways.js` — shared doorway local axes, clearance-clipped right-hand lane centers, 1.8-tile approaches, and incoming-only floor arrows. Navigation, safe-passing recognition, and floor decals use the same orientation conventions.
- `js/hard-physics.js` — hard-mode contacts, support, and collision correction; changing it requires hard-mode, save, and network checks.
- `js/falling.js` — hybrid falling-box rigid bodies (sequential impulses, friction, restitution, impact damage); only toppled/dropped units are dynamic, normal stacks stay logical. Changing it requires falling, save, and network checks.

## Input and presentation state

- `js/input.js` — keyboard schemes, touch, pointer look, local menu input, gamepad actions, and normalized per-frame input.
- `js/gamepad.js` — standard gamepad axes/button mapping.
- `js/local.js` — local pad join/leave, per-player trucks, votes, and pad visibility.
- `js/schemepicker.js` — keyboard/touch scheme choice and map rendering.
- `js/rumble.js` — gamepad rumble and supported phone vibration.
- `js/theme.js` — OS/light/dark theme selection and colour state.

## Persistence

- `js/savestate.js` — plain-data serialization, validation, migration, encoded state strings, and hard-physics/layout/inspection version checks.
- `js/state-history.js` — bounded recent-state history for the testing “export earlier” diagnostic.
- `js/highscores.js` and `js/globalscores.js` — local records and remote score service integration (`https://gameapi.gnutt.se`).
- `js/crashreport.js` — DOM-free crash-report payloads, consent helpers and the fire-and-forget POST to the game API.

## Dependency direction

```text
main
 ├─ game/endless/net/render/input/audio
 ├─ persistence/settings/mode orchestration
 └─ DOM and browser APIs

render/gl ──> game/bot/level/visual helpers
game      ──> forklift/geom/level/hard-physics/bot/repair
bot/net/save remain importable without main or DOM
```

Do not move browser side effects into simulation modules. Tests and network snapshots import them directly.
