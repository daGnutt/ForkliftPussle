# Project, PWA, and persistence

## Repository shape

- `index.html` — game DOM and player entry.
- `BotViewer.html` — standalone bot-shape editor/viewer.
- `style.css` — all player and tool presentation styles.
- `js/` — ES module runtime; `js/bot/`, `js/gl/`, and `js/net/` are subsystem directories.
- `test/` — Node tests using `node:assert` and lightweight browser stubs.
- `assets/` — branding, icons, cover art, and MIDI files.
- `docs/` — architecture and terminology reference for contributors.
- `manifest.webmanifest` and `sw.js` — PWA metadata and offline/update behavior.

## Run

```sh
python3 -m http.server
```

ES modules must be served over HTTP; opening `index.html` directly with `file://` is not supported.

## PWA

The service worker network-fetches current responses, falls back to its cache after timeout, and precaches `CORE`. Add every shipped runtime module to `CORE`, remove deleted modules, and bump `PALLET_POLKA_VERSION` in `js/version.js` for every release; `sw.js` imports it as `CACHE` and crash reports send the same value. MIDI and other uncached first-use assets may be added through runtime fetches.

The service worker is registered by `index.html` on the production host. Testing/non-production behavior unregisters old workers and clears caches to avoid stale development files.

## Save and import format

`savestate.js` regenerates the static level from `(level, seed, hard)` and stores validated dynamic state. Version guards cover the save envelope, generated layout, inspections, hatch state, and hard physics. Import strings may be JSON while debugging or encoded for normal use.

Crash-report downloads may contain a JSON `{ encoding: 'gzip', data: '<base64>' }` envelope for large snapshots. `decodeState` accepts these alongside ordinary JSON saves and the existing deflate-raw exports, so downloaded crash states can be imported directly.

Do not persist derived camera or transient frame state into gameplay saves. Visual state should be reconstructed from the saved root state.
Normal and endless browser checkpoints require at least 10 seconds on the map timer; earlier checkpoints are cleared, and legacy saves below that threshold are ignored on startup. Explicit exports/imports are not restricted. Daily saves bypass this threshold to preserve the single attempt.
After restoring a saved solo map, `main.js` holds simulation time, bots, and the start-board timeout until the player drives, uses the forks, or honks. Local and online multiplayer bypass that hold and start the level timer immediately.
Saving a completed normal level's high score and ending records the next level in `forklift-level`, clears the previous snapshot, and removes any `?level=` override before returning to the splash.

## Settings

Preferences are stored directly by `main.js` and focused modules in `localStorage`. Examples include theme, sound buses, music choice, control scheme, camera mode, hard mode, tutorial completion, player name, crash-report consent (`forklift-crash-reports`), and battery-saver options. `?firstplay` swaps in isolated storage for QA.

Daily challenge saves are stored as a date-tagged array under `forklift-daily`. Only the current UTC day and previous UTC day are retained; old per-date keys are discarded rather than migrated.
`forklift-dailyStreak` stores the latest completion date and current and best consecutive-day counts independently of pruned saves. Retained valid wins are reconciled on access, including after an interrupted streak write. Pulling scores reconstructs streaks from matching player-name daily boards and merges them with the latest known local run and best. The displayed current streak expires after a missed UTC day.

Splash recommendations use `forklift-highest-level`, `forklift-hard-played`, and `forklift-last-mode`. The daily recommendation takes precedence at level 26 with hard mode selected, unless today's attempt is complete or a party is active. The completed daily button is disabled until the UTC date changes.

## Branch and review conventions

- Create a separate local branch for each fix or feature.
- Keep changes focused and preserve unrelated behavior.
- Keep feature branches local unless explicitly asked to push.
- Do not merge to `main` automatically.
- Validate relevant tests for every gameplay or runtime change, then the full suite before a merge to `testing` or `main`.
