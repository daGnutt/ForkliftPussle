# Pallet Polka

![Pallet Polka warehouse cover](assets/cover/cover.png)

A browser-based 3D forklift puzzle. Drive a rear-wheel-steering forklift, move coloured pallets and boxes, and finish by parking in the marked position. The game supports solo levels, endless runs, local gamepads, online co-op parties, and observer mode.

Play at <https://palletpolka.gnutt.se>.

## Requirements

- A modern browser with WebGL2 and JavaScript modules
- Keyboard, touch screen, or a standard-mapping gamepad
- Audio, gamepad, vibration, clipboard, and full-screen features depend on browser support and permissions

The warehouse itself requires WebGL2. Canvas 2D is used for HUDs, overlays, photos, and results, not as a fallback game renderer.

## Objective

Move loads into their matching coloured drop zones. A zone is complete only when the stack has the requested height and colour. Finish a level with a good enough score by parking the forklift in the parking space.

The warehouse includes:

- ordinary, wide, and open-top boxes;
- stacks with limited stability and boxes that can be displaced or toppled;
- oil barrels that leak finite puddles;
- damage, cosmetic dents, repairable placement penalties, and hard-mode inspections;
- bots that clean, inspect, place cones and tape, handle repairs, and sort mixed stacks; easy levels include a sorting spot as an alignment aid, while hard and endless modes place drop-off pads; crash sites get rounded, clockwise cone perimeters that shrink as forklifts handle the repaired boxes, nearby cones can share targets, drop points need no cones, and cleaning waits until sorting work areas are free;
- after setting down a pallet or box, the Fixer stays extended and can turn to leave from another side if its straight exits are blocked;
- debug mode can show cone targets and whether they are reachable, blocked or recently completed;
- extra cleaners come out for every additional 400 outstanding oil drops and skid marks, and return to the hatch when their threshold falls by more than 200;
- cleaners follow the edges of open oil spills, then brush back and forth across them in changing directions as they shrink;
- idle bots stay out and park near walls or cargo, away from forklifts and bot traffic; they follow behind into the room you left, but stay put in their room when you enter it, retrying interrupted trips;
- bots without an attributed player choose a random forklift to follow instead;
- frightened bots try to get out of an approaching forklift's path, using openings when they can; after reaching a safer distance they stop, fleeing again if the forklift comes close, and wait 0.75 seconds after danger passes before resuming work;
- tape bots route around fixed obstructions with as few turn posts as practical; while drawing they request right of way from bots in hard mode and wait for forklifts. After damage they collect stale posts and redraw the affected edge as tightly as the available route permits;
- in hard mode, bots can claim right-of-way for up to three seconds at forklift top speed; fast bots kick up dust and babble, with sparks at higher speeds;
- bots can pass under raised forks and loads when they fit; a fast forklift impact or lowering a load onto one destroys it and leaves oil;
- in easy mode, bots pass through each other; in hard mode they avoid and yield to one another;
- a hatch tall enough for every bot; arrivals and returns take turns, and waiting bots keep the approach clear. If its exit is blocked, bots share one reusable floor hatch;
- delivery trucks, gates, docks, and cargo handling in endless mode.

## Game modes

- **Solo levels** — deterministic generated levels selected by level number and optional URL seed.
- **Hard mode** — physical pallet entry, continuous fork movement, closer placement checks, and inspection-sensitive scoring.
- **Endless** — unload incoming trucks and fill outbound delivery trucks. A run can be ended manually to submit its score.
- **Local multiplayer** — the keyboard player keeps truck 0; up to three gamepads join by pressing A. It cannot be combined with an online party.
- **Online party** — a host runs the authoritative simulation for up to four trucks. Friends join with a five-character code or QR link.
- **Observer party** — host or join without occupying a driving slot; voting and overview controls remain available where permitted.

Local and online multiplayer start simulation and the level timer immediately, without waiting for a truck to move. Opening the host's menu does not pause other players. The local A-to-join press is consumed; release A before using it to raise the forks.

The sorter bot hunts mixed stacks away from forklifts in easy solo levels, moving them to open floor if needed. In hard mode and endless, place a mixed or crooked stack on a sorter drop-off pad instead; blocked stations wait until cleared, while other available stations can still be serviced. If a forklift blocks an accepted sorting job, the bot waits between the stack and forklift when there is room, facing the forklift with its work beacon blinking. Repairably damaged plain boxes are staged in a normal fan slot while the original stack stays intact. The bot sorts and returns the sound stack first, then attempts to color-sort the staged damaged stack if needed, waiting if its fan cannot fit yet. It lifts consecutive same-color boxes from each source together, stages colors in a fan and rebuilds each stack with the level's most common colors at the bottom, open-top colors and barrels on top. It leaves an already-correct bottom group in place or starts rebuilding on the staged bottom color before the source is empty. The original bottom box's heading, rounded to the nearest 90°, sets the rebuilt bottom's heading; upper boxes face the nearest of that heading or its opposite. During alignment, boxes above the gripped box move with it. Source groups that can go next on the new stack are placed there directly instead of visiting their color's staging slot. It returns each finished load to its pickup point. If scared while carrying cargo, it keeps hold while fleeing, then returns the cargo or gently sets it down when safe; it abandons a job if its source or staged cargo is taken.

When its work area is blocked while carrying cargo, the sorter pauses with its load until it can continue or flee.
Its load springs after it and turns with it during a flight, with the grippers following the boxes; if the load hits a wall or another box, or the sorter is destroyed, it falls from its current position.
Like other bots, the sorter is pushed aside by slow forklift contact but explodes on a fast impact; lowering cargo onto a bot also destroys it.
Destroyed bots return only when they have work; an explosion leaves oil that may call a cleaner.

The inspector tries to photograph each stack from at least one tile away, using a closer spot if necessary. Its articulated shoulder light turns with damped, speed-limited motion and shines while scanning for 1.2 seconds; the light appears in the photo. While idle, it points the unlit light at nearby stacks and bots, but not forklifts.

The repair station's red mast is 1.5 box levels high. Forks and loads at level 2 or higher can pass above it; the forklift body and lower loads still collide with it.
The Camera menu can independently disable the repair-station and drop-zone GPS arrows; both are enabled by default.
GPS arrows swing with a damped spring when their target changes and choose the shortest route through doorway centres, including when two doors connect the same rooms.
In cabin view, GPS arrows stay in fixed dashboard positions: up means ahead, sideways means turn, and down means behind. Directions follow the forklift immediately when steering and do not change when looking around or raising cargo.

An occupied sorter pad breathes red when its work area is blocked, except when forklifts alone prevent a plan. A brief green glow and chime mean the sorter has been called; it may still be busy with another job.
Tidy stacks whose colors are already grouped do not call the sorter, regardless of the order of those groups.

## Seeds

For normal and endless play the seed is only set through the URL parameter `?seed=` (a number or any text), intended for tournaments; there is no seed field on the splash screen. The same seed and level number always give the same layout; no seed = the default levels.

**Daily challenge** on the start screen gives everyone the same UTC-date seed on level 22 (maximum generator difficulty), with hard mode enabled. There is one attempt per UTC day in this browser: restart is unavailable, but reopening the daily challenge resumes today's saved progress. An unfinished attempt cannot be resumed after the UTC date changes. The game saves during play and when paused or leaving; an unexpected crash can roll back to the last checkpoint. The browser keeps today's and yesterday's attempts in one localStorage entry and prunes older saves. After a recorded daily completion, the start screen shows the current and best streaks of consecutive UTC days completed; the current streak remains active through the next day and resets after a missed day. **Pull scores from server** under Scores & saves can recover streaks from submitted daily scores matching the chosen player name, merging them with the local streak. Older pruned attempts without submitted scores cannot be recovered; pulling warns if score history is incomplete. Daily scores have their own date-specific leaderboard. Enter a player name on the start screen to see matching global positions for today and yesterday (UTC); positions beyond the server's top 100 are shown as “outside top 100”. Names are not unique, so matching scores and streaks are not verified identities. This is a best-effort browser-storage limit, not anti-cheat: clearing storage, using another browser or device, changing the device clock, using concurrent tabs, or manipulating saved data can bypass it. A damaged or incompatible daily save cannot be restarted that day.

The start screen labels resumable normal levels and unfinished daily attempts **Continue**. Continue is preferred over other recommendations; if both a normal level and daily attempt can resume, the daily challenge is highlighted. Enter starts the highlighted mode. After reaching level 10, the hard-mode checkbox pulses until you try hard mode (or glows steadily with reduced motion). From level 26, with hard mode selected, the daily challenge is highlighted until completed; it is then disabled until the next UTC day. When submitting a level high score, choose **Save and end** to return to the start screen, with the next level ready to start, or **Save and continue** to advance immediately. Daily challenges are standalone, so either choice returns to the start screen.

## Controls

### Keyboard and mouse

| Input | Action |
|---|---|
| Arrow keys | Drive and steer (`↑/↓` drive, `←/→` steer) |
| A / Z | Forks up / down |
| W/S, A/D, E/Q | Optional WASD scheme: drive, steer, forks |
| Z / X | Rotate the camera in the WASD scheme |
| V | Reset the camera |
| `,` / `.` | Look or rotate the camera |
| C / double-click | Switch overview and chase camera |
| Tab / M | Switch overview and cabin view |
| Mouse/touch drag | Look around or orbit |
| H | Hold to honk; the horn also jolts nearby loads |
| F | Toggle full screen |
| Esc / P | Open or close the menu |
| Enter | Start, continue, or advance after a win |

Rotating the overview camera enters a temporary, angled chase view. The camera holds that orbit until the truck travels three tiles, then slowly returns to the map overview while the truck moves. Rotating again brings it smoothly back into chase view and restarts the distance.

The **Menu → Camera → Overview rotation** slider sets the default map angle from -45° to +45° (default 5°); the setting is saved in the browser.

In cabin view, manually looking around keeps that view instead of automatically looking into turns. Reset the camera with V to restore automatic head-turning.

In local multiplayer, players in overview share one view; cabin and chase views get separate tiles alongside it. If all four players use separate tiles, a central minimap replaces the shared overview. Tab/M toggles the keyboard player's cabin and C toggles its chase view. Each joined gamepad controls only its own view: D-pad up selects overview, left selects cabin, right selects chase, and down or right-stick click resets its camera. Y toggles cabin, and the right stick looks or orbits.

Hard mode uses held fork keys for continuous movement. In normal mode the fork actions move one logical level at a time.
Lowering carried cargo into another truck is softly blocked without damaging the load; lowering resumes once the truck moves away.

### Touch

Choose buttons, rotated buttons, or joystick plus fork buttons in **Menu → Controls**. Drag to rotate, tap to reset the active camera, double-tap to change camera, and hold two fingers on the game area to honk. The overview follows beyond all map edges. The completion panel can be tapped to advance.

### Standard gamepad

| Input | Action |
|---|---|
| Right trigger / left trigger | Accelerate / brake and reverse |
| Left stick X | Steer |
| A or RB / B or LB | Forks up / down |
| X | Horn |
| D-pad | Camera presets and reset |
| Right stick | Look or orbit; click resets |
| Start | Menu |

The main-menu **Mute all sounds** setting also turns off vibration and haptics. A combined quick toggle is available under **Menu → Sound**; controller rumble and supported phone vibration can still be configured separately under **Menu → Controls → Controller rumble**.

## Saves, scores, and settings

Solo and endless checkpoints are stored in browser storage when the pause menu opens, but only after the map timer reaches 10 seconds. Leaving earlier restarts that map from the splash; older checkpoints below 10 seconds are also discarded. Daily challenges save immediately to preserve the single attempt. After reloading a saved solo map, its timer and bots wait until you drive, use the forks, or honk; multiplayer resumes immediately. Import and export tools are available under **Scores & saves**. Scores can be stored locally and synchronized with the configured score service where available.

The score display stays visible in full screen. Desktop keeps the full-size bar; portrait touch shows a compact score and damage breakdown above the minimap. Landscape touch keeps its existing layout.

The pause menu also contains audio, music, camera, graphics, battery-saver, theme, controls, multiplayer, hard-mode, and level settings.

### Crash reports

When a bot gives up on a route and explodes, the game can send a crash report (level, mode and the warehouse state just before the explosion; no personal data) to the game API so the bug can be reproduced. **Menu → Send crash reports** has three settings: ✓ always send, ? ask each time (default), ✗ never send. On ?, the game pauses and asks **Yes** (send, switch to ✓), **Yes, once**, **No, once** (both keep ?), or **No** (switch to ✗).

The site is a PWA. Once loaded on the official host, its service worker caches the application for offline use and checks for updates on later visits.

## URL options

| Parameter | Behaviour |
|---|---|
| `?level=N` | Start a fresh numbered level |
| `?seed=TEXT` | Override the generated level seed for this visit |
| `?skip` | Bypass the splash and start the game |
| `?endless` | Start endless mode |
| `?local` | Enable local multiplayer for this visit |
| `?multiplayer=CODE` | Open a join flow for the supplied party code |
| `?observer` | Start observer mode |
| `?firstplay` | Use isolated QA first-play storage |
| `?debug` | Show debug UI with remembered overlay controls, doorway and crash-site regions, and options to spawn or explode all bots |
| `?testing` | Treat the page as a testing deployment |

Launch parameters are primarily development, tournament, or sharing conveniences and may be combined only where supported by the UI.

## Development

There is no build step and no package dependency install:

```sh
python3 -m http.server
# Open http://localhost:8000/index.html
```

Run the tests with Node.js 20 or newer:

```sh
npm test
node test/run.js physics stacks
```

The suite uses plain `node:assert`. See [docs/CODE_GUIDE.md](docs/CODE_GUIDE.md) for architecture, state rules, module ownership, multiplayer, and test guidance.

## Project terms

Consistent names for gameplay, views, bots, and networking are listed in [docs/VOCABULARY.md](docs/VOCABULARY.md).

MIDI music credits are in [assets/midi/CREDITS.md](assets/midi/CREDITS.md).
