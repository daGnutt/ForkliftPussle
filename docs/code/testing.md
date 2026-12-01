# Testing and validation

## Commands

```sh
npm test
node test/run.js <category> ...
TRACE=0 npm test
```

`package.json` has one script, `test`, which runs `node test/run.js`. The runner discovers `test/*.test.js`, accepts zero or more category names, and preloads the tracing hooks.

## Categories

- `audio` — Web Audio lifecycle, MIDI, mute/volume, bot voices, visibility behavior.
- `bot` — spawning, routes, work jobs, recovery, speech, repairs, bot collisions.
- `demo` — splash/scripted game behavior and launch HTML.
- `endless` — trucks, bays, gates, cargo, scores, and endless snapshots.
- `fork` — discrete/fluid forks, carrying, lowering, and obstruction.
- `input` — keyboard/touch/gamepad mapping, local pads, menu controls, rumble.
- `level` — deterministic generation, placement, reachability, bays, and special cargo.
- `net` — relay/peer abstractions, host/guest authority, snapshots, prediction, voting, rounds.
- `physics` — movement, steering, collision, gears, speed, impact, and hard contacts.
- `power` — battery settings, canvas sizing, frame cadence, visible-loop cancellation.
- `render` — GL scene/model/camera/overlay, photos, decals, debug drawing, light behavior.
- `save` — save validation/migration, state history, bot and endless persistence.
- `score` — local/global score records, penalties, results, party rosters.
- `stacks` — carrying, pallet handling, toppling, wide/open cargo, barrels, oil, hard-mode impacts.

## Helpers

`test/common.js` supplies deterministic driving/scenario helpers such as `run`, `driveUntil`, `flatWorld`, and input constants. `test/trace.js` and `test/trace-hooks.js` print named test-block timing and mark slow blocks.

## Adding tests

A gameplay change needs a scenario in the nearest category. Prefer plain state assertions and short simulated driving windows over DOM or image snapshots. Browser-specific behavior should be exercised with focused stubs where the module already supports it.

For a physics, save, or network change, run all of the related categories (`physics`, `fork`, `stacks`, `save`, and `net` as applicable), not only the file edited.

## Non-test checks

There is no linter or build. Use:

- `node --check` on changed JS files;
- `git diff --check`;
- a static browser smoke test for HTML/DOM wiring, WebGL context creation, startup, menu controls, and the affected mode.
