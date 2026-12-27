# Pallet Polka

![Pallet Polka warehouse cover](assets/cover/cover.png)

A browser-based 3D forklift puzzle. Drive a rear-wheel-steering forklift, move coloured pallets and boxes, and deliver them to matching drop zones. The game includes solo levels, endless runs, local multiplayer, online co-op parties, and observer mode.

Play at <https://palletpolka.gnutt.se>.

## Overview

- **Solo levels:** Play deterministic numbered warehouses. The level number and optional seed determine the layout.
- **Hard mode:** Enables continuous fork control and stricter cargo placement and handling.
- **Endless:** Unload incoming delivery trucks and fill outgoing trucks in a continuing run.
- **Local multiplayer:** Play with one keyboard driver and up to three gamepads.
- **Online parties:** Host or join a shared party with a five-character code or QR link.
- **Daily challenge:** A UTC-date seed and fixed level provide one timed challenge attempt per day.

Move cargo by driving underneath it, raising the forks, carrying the load, and setting it down in the matching coloured zone. A level is complete when its delivery requirements and finish condition are met. Warehouse bots may help with sorting, repairs, inspection, cleaning, cones, and tape.

The fork gauge remembers the Inspector's box warnings: wonkiness clears when the stack is split or re-inspected, while repairable damage remains marked until repaired. In hard mode, the roof repair arrow appears only for damage the Inspector has reported.

## Requirements

- A modern browser with WebGL2 and JavaScript modules
- Keyboard, touch screen, or a standard-mapping gamepad
- Audio, vibration, clipboard, and full-screen support may depend on browser permissions and device capabilities

The warehouse requires WebGL2. Canvas 2D is used for the HUD and overlays.

## Saves and scores

Solo and endless progress can be saved locally as checkpoints. Daily challenges keep a separate one-attempt-per-day save. Local high scores and settings are stored in browser storage; supported game servers can provide global leaderboards and party features. Scores and saves can be imported or exported from the menu.

After finishing a level, photos pile up over the warehouse behind the scores. A new local best asks for your name; choose **Save and end** to return to the start screen or **Save and continue** to keep watching. Other finishes offer **End** and **Continue** without a name. Continue shows the scores for three seconds, then leaves the photo pile and a prompt; a fresh key, touch, or gamepad button proceeds, including during those three seconds. The pile also appears with reduced decorative effects enabled. Online party scores are submitted by the host; Continue signals readiness, and observer-led rounds retain their existing timer.

The site is installable as a PWA and caches the app for offline use after it has loaded.

## URL parameters

| Parameter | Behaviour |
|---|---|
| `?level=N` | Start a fresh numbered level |
| `?seed=TEXT` | Override the generated warehouse seed |
| `?skip` | Hide the splash/tutorial and start play |
| `?endless` | Start endless mode |
| `?local` | Enable local multiplayer |
| `?multiplayer=CODE` | Join an online party |
| `?observer` | Start as an observer |
| `?shadows=0` | Disable shadows |
| `?firstplay` | Use isolated in-memory QA storage |
| `?debug` | Show debug controls and overlays |
| `?testing` | Mark the deployment as testing |

Parameters can be combined when their modes are compatible.

Bots prefer to park and wait outside straight hallways connecting doors on different room walls. When no eligible reachable alternative exists, they balance travel distance against how many hallways overlap a parking spot. With `?debug`, the independent **Hallways** checkbox shows these regions; like other overlays, its setting is remembered.

Doorways have a dashed centerline and directional floor arrows. When two doorways connect the same rooms, their arrows assign opposite directions and ordinary bot routes favor the right-hand doorway for their direction, with a safe fallback when needed. Fleeing bots may go against that flow and ignore the doorway's right-hand lane preference; loitering bots favor an adjacent room when it fits their escape. Bots do not flee from safely separated opposing forklifts. Wrong-side forklift travel, turning, converging paths, narrow openings, and obstructing low cargo still trigger normal safety behavior. Floor guidance follows the decal visibility setting.

## Development

The project uses vanilla JavaScript ES modules, Canvas 2D, and WebGL2. It has no build step or runtime package dependencies.

Serve the repository root:

```sh
python3 -m http.server
# Open http://localhost:8000/index.html
```

Run tests with Node.js 20 or newer:

```sh
npm test
node test/run.js physics stacks
```

See [docs/CODE_GUIDE.md](docs/CODE_GUIDE.md) for architecture and testing guidance, and [docs/VOCABULARY.md](docs/VOCABULARY.md) for project terminology.

MIDI music credits are in [assets/midi/CREDITS.md](assets/midi/CREDITS.md).
