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

## Controls

### Keyboard

| Input | Action |
|---|---|
| Arrow keys | Drive and steer |
| A / Z | Forks up / down |
| W/S, A/D, E/Q | Alternative WASD scheme |
| C / double-click | Change chase and overview cameras |
| Tab / M | Change overview and cabin cameras |
| `,` / `.` | Look or rotate the camera |
| V | Reset the camera |
| H | Honk |
| F | Full screen |
| Esc / P | Open or close the menu |
| Enter | Start, continue, or advance |

### Touch

Use the on-screen controls or joystick, then choose camera and fork actions in the menu. Drag to look or orbit, tap to reset the camera, and double-tap to change camera.

### Gamepad

The standard mapping uses the triggers for acceleration and braking, the left stick for steering, face buttons for forks and horn, the D-pad for camera presets, and Start for the menu. Up to three controllers can join local multiplayer.

## Requirements

- A modern browser with WebGL2 and JavaScript modules
- Keyboard, touch screen, or a standard-mapping gamepad
- Audio, vibration, clipboard, and full-screen support may depend on browser permissions and device capabilities

The warehouse requires WebGL2. Canvas 2D is used for the HUD and overlays.

## Saves and scores

Solo and endless progress can be saved locally as checkpoints. Daily challenges keep a separate one-attempt-per-day save. Local high scores and settings are stored in browser storage; supported game servers can provide global leaderboards and party features. Scores and saves can be imported or exported from the menu.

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
