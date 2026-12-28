# Audio and visual modules

## Primary rendering handoff

`js/render.js` draws the Canvas 2D HUD/results layer and coordinates the gameplay renderer handoff. It imports scene and camera helpers, photos, debug drawing, decals, QR, and repair hints. It does not provide a fallback warehouse renderer.

The shared minimap marks sorting spots with static outlined plusses and visible bots (including extra cleaners) with small outlined white dots at their visual hatch-slide positions. Barrels use light blue-grey circles with dark outlines in both themes, without changing world cargo colors. Wide floor and forklift-carried boxes use rotated 1:2 markers based on the top layer's metadata and offsets. Minimum pixel sizes keep markers readable on touch layouts; existing zone highlights, repair hints, inspection flags, forklift headings, and minimap interactions are unchanged.

`decals.js:floorDecals` paints doorway threshold stripes, dashed centerlines, and one right-hand arrow on each incoming approach through `gl/scene.js`'s static floor meshes. `doorways.js` supplies their lane geometry, shared with bot navigation; there are no outgoing arrows. Arrow paint respects floor bounds, permanent walls, reserved pads, and the existing decal visibility switch; it adds no simulation or saved state.

Debug mode has a "Laser all cones" button (`laserAllCones` in `bot/conebot.js`, sets `coneBot.laserAll`) and independently selectable, browser-persisted statistics, bot routes, proximity probes, proximity markers, doorway, crash-site and cone-target overlays. Statistics show the current cleaning-job count in gameplay and on the splash diorama. Doorway rectangles come from the generated room-crossing regions; bot pathfinding itself uses the obstacle grid. Crash-site shading uses the cone bot's merged-circle contours. Cone-target circles start green; attempts mark them green when reachable, yellow when blocked by forklifts, or dark blue when blocked by other obstacles. Completed or removed targets turn dark grey for three seconds. Debug target discovery does not mutate the simulation or run pathfinding.

The score HUD no longer auto-hides in fullscreen. Desktop keeps the full-size top bar; portrait touch uses a compact score, progress, time, and damage/placement breakdown above the minimap, clear of the menu and fork gauge. The portrait overview reserves this header space even when the whole map fits; portrait cabin mirrors sit beside the minimap rather than behind the score header. Touch landscape retains its bottom status strip (and its existing cabin-view omission).

## Audio

- `js/audio.js` — Web Audio lifecycle, persistent volume preferences, engine synthesis, horns, beeps, crash alerts, fork/box effects, tyre and scrape loops, success sounds, and bot speech.
- `js/midi.js` — MIDI parsing and scheduling for the shipped music tracks.

Audio starts after a user gesture. Page visibility and menus control silencing/suspension separately; music and one-shot effects do not have identical lifecycle rules.

## Photos and inspection

- `js/photo.js` — photo card gallery, HUD interactions, 2D photo fallback, and gallery transitions.
- `js/photo-framing.js` — pure photo framing (pitch/FOV) shared by the photo camera and the inspector flashlight.
- `js/photo-scene.js` — frozen state for inspection photos.
- `js/gl/photoview.js` — WebGL photo rendering.

After a level is completed, `photo.js` repeatedly tosses large, slightly rotated prints from alternating screen edges into an overlapping, bounded heap. Photos remain over the warehouse while `main.js` displays scores and completion actions. Continue shows the scores for three seconds, then only the heap and an input-specific prompt; a new key, touch, or gamepad button proceeds immediately during either phase. End returns to the splash immediately. Reduced decorative effects do not disable the heap. Online observer rounds retain their readiness and timeout rules, so a remote transition can interrupt it; endless game-over remains unchanged.

Photo scenes are snapshots. They must not mutate the live game and need not retain the same amount of bot or transient data as a live frame.
The inspector's articulated shoulder spotlight tracks the stack during its scan. Its damped, speed-limited visual `lampPose` uses world-space yaw and pitch, so the barrel lags behind body turns; its beam follows the same pose and widens with the photo's horizontal field of view, half strength on the frame edge. The pose is saved and synchronized but does not affect inspection rules. While idle, its unlit aim cycles between nearby stacks and visible bots, excluding forklifts. Its scan light is frozen into real inspection photo scenes, even though the inspector itself is hidden from the camera; synthetic gallery photos have no inspector light.

## Visual effects and presentation

- `js/decals.js` — permanent floor/wall decals and fresh/animated skid marks.
- `js/dents.js` — deterministic crumple shapes derived from box damage.
- `js/revlight.js` — reverse-light state.
- `js/gl/particles.js` — sparks, smoke, oil, and decorative particles.
- Laser burn-down of cones: `g.fires` events (`{ n, x, y, t }`, synced in party snapshots, not saved) drive flames and dark smoke in `gl/particles.js` and the `playLaser` sound (`audio.js`, triggered by `main.js`). The cone bot's laser gun and beam are `links` of `coneBotShape`.
- Cone and tape-post beacons begin blinking independently when a forklift enters their proximity and reset when no forklift is nearby. Their render-only start times are not saved.
- Collisions with tape or its posts emit brief tape flashes, falling striped fragments, smoke, and post dust/debris; ordinary bot removal stays clean. Short-lived collision events are sent in party snapshots and are not saved.
- Tumbling cargo emits dust at its visible landing, with cardboard flecks for boxes but not barrels. The active repair station shows translucent film with fine streaks flowing from a black slot in its mast to the receding tangent corner; this animation obeys effects reduction. Repaired boxes retain a faint textured film on their sides, derived from their saved repair tape state. The mast is bright red and 1.5 box levels high.
- Bots moving at unloaded forklift top speed emit dust and, outside fleeing, angry droidspeak; at 1.2 times that speed they also emit track sparks. Fleeing instead plays one alarm when its speed-gated flee utterance is created, with cloned snapshot events deduplicated. The particles obey effects reduction.
- `js/gl/wall-decals.js` — meshes used for wall/floor markings.
- `js/repairhint.js` — route guidance for repairable carried cargo and homogeneous-colour loads. Hard-mode repair guidance requires an Inspector-reported damage finding. Routes minimize total distance through doorway centres, including travel to the destination, so parallel doors compete by distance rather than list order. Overview/chase projected cargo bounds anchor the sorter tutorial arrow at the stack centre, with its marker just outside the outline. Cabin uses a fixed dashboard GPS slot for sorter guidance; zone/parking navigation, the alternative repair/sorter arrow (mirrored segment hue, derived from synced state for every truck so other players see where a truck wants to navigate), stack height, and parking assist (a right-colour stack — partial and excess loads too, barrels only as a pair, wide only over wide zones — hovering within 0.9 tiles of its drop point owns the display at full strength: truck-relative depth/side axes in three bands — far error blinks outer segments, near error (within 0.45) blinks the whole centre line, solid N+J/G+L lines when an axis is within ±0.15, cross when both are right, 3 Hz blink, weak arrival X kept under the guide; a bottom box more than 5° from square (wide loads: from the zone orientation modulo 180°; barrels exempt) whose placement as it stands would actually lose points (square loss from 9°, or shift loss with a corner outside the drop point) turns the outer ring into a running light A-B-C-D-E-F at one revolution per second in the direction the box must turn, taking priority over the far-band outer blink while centre lines keep showing translation; digit and alternative arrow suppressed; when every carried box fits on the mergeable same-colour stack standing on that drop point, the height digit keeps priority until both axes are within the near band, and in reverse the assist always wins; the same guide pre-builds stacks — carrying a single-colour stack toward another single-colour stack of the same colour that it fits on (together at most five) shows that stack's height digit until the near band, then the guide comparing the carried bottom box with the target stack's top box — centre and angle, inheriting its wonkiness as the sorter bot builds — with the same bands, rotation light and loss gate relative to the top box's frame, but no weak X, since there is no drop point; a qualifying unfinished drop point within 0.9 tiles always wins over a nearer stack, a stack filling a finished drop point is never a pre-build target, barrels never pre-build, wide requires wide in every layer on both sides, and damaged boxes may pre-build with the alternative arrow live during the digit phase) show on the 14-segment display box on the left A-pillar (same glyphs and lamp model as the roof, visible with bare forks; the box is part of every truck model, so it also shows, too small to read, in chase/overview and on other trucks), replacing the dashboard drop-zone arrow. Dashboard bearings are sprung in world space before subtracting truck heading: target changes sway, steering responds immediately, and head look or cargo visibility has no effect. Both marker styles use weakly held per-truck visual-only poses, separate for each arrow and projection style, never saved or synchronized.
- `js/qr.js` — small in-app QR matrix generator for party links.

## Settings

Theme, decals, bare forks, and effects reduction are presentation preferences. `main.js` persists choices and configures modules; render modules should consume state rather than own independent storage behavior.
