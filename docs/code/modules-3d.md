# WebGL2 renderer

WebGL2 is the required world renderer. The game shows an error when context creation fails or the live context is lost.

## Module map

- `gl/renderer.js` — context setup, shader/program lifecycle, canvas attachment, GL availability/loss handling, and render dispatch.
- `gl/scene.js` — builds static and dynamic scene meshes for walls, floor, trucks, stacks, cargo, zones, bots, effects, and endless structures. Wall blockers stay in the shadow height map when camera clipping hides their visible geometry; the reverse-light floor pool triangulates from its ray origin so wall-cut notches cannot be bridged by a polygon fan.
- `gl/camera.js` — overview, cabin, chase, orbit, interpolation, drift, zoom, and reset helpers.
- `gl/models.js` — forklift, box, pallet, barrel, truck, and warehouse model composition.
- `gl/mesh.js` and `gl/mat.js` — mesh and matrix/vector/material primitives.
- `gl/views.js` — overview/cabin/observer rendering and split/multiple local views.
- `gl/shadow.js` — depth-only passes: a 2048² soft sun shadow map and a 1024² top-down height map used for ambient occlusion; both are rendered each draw (clip plane applied) and sampled in the main fragment shader. A second height map holds the lowest downward-facing surface per texel (lowest box underside; every box, barrel and pallet emits solid bottom faces in every pose), making raised cargo a slab rather than a column. Point/spot lights (headlights, sparks) ray-march these maps for shadows; wall footprints are added to the height map as full-height blockers, so shadow-casting lights stop at walls even when overview clipping hides them. These blocker values are ignored by ambient occlusion and at the clipped wall caps, preserving their previous appearance. Raised cargo above a light casts none. Each forklift has two headlight bulbs; Low shadow quality combines them into one centered, double-intensity spot per live forklift, while High retains two independent shadow-casting spots. In Low, each reversing forklift also combines its two reverse lights into one centered, double-intensity shadow caster. The dim, invisible `noShadow` (`uLS`) spot on the fork carriage lights the pallet slots. Dark mode also runs an ACES filmic tone map (`uTM`, `tm` in `DARK_LIGHT`) so bright lights roll off instead of clipping. The menu's Shadows dropdown (`forklift-shadows` in localStorage; touch devices default to Low) picks the `QUALITY` tier in `gl/shadow.js`: High, Low (half-resolution maps and about half the shader samples: sun/AO taps and light march steps; only combined front and reversing spots per live forklift are shadow-tested, up to eight lights, while all other point lights stay unshadowed), or Off; `ensureTargets` reallocates the maps when the resolution changes. Static geometry is rendered into a cache twin of each map only when the static scene, view matrix or clip changes and is blitted into the working map each frame; only dynamic meshes and wall caps are redrawn. `?shadows=0` forces Off (the old blob shadows then return).
- `gl/overlay.js` — renderer-side overlay integration.
- `gl/particles.js` — transient particle geometry and updates.
- `gl/wall-decals.js` — wall/floor decal geometry.
- `gl/photoview.js` — frozen inspection-photo rendering.

## View modes

- **Overview** — the whole-map camera fits the floor corners with a small wall margin, accounting for rotation and perspective tilt, and can zoom; the camera menu saves its rotation (`forklift-overview-rotation`) from -45 to +45 degrees, default 5. Manual rotation enters a temporary chase view. On touch devices the following overview can pan beyond all map edges, with viewport-relative bounds that account for rotation.
- **Chase** — follows the active forklift with configurable orbit and tilt.
- Rotating the overview enters a temporary angled chase view. The selected orbit stays fixed relative to the forklift for three tiles of accumulated travel, then blends back toward overview while the truck moves. Further rotation springs the blend back toward chase and restarts the distance.
- **Cabin** — driver’s viewpoint; the driver sits upright at the default floor-fork view. Looking away from that view leans the camera forward and down on a bounded seat-mounted arc. Below the default pitch, horizontal lean is halved straight ahead and eases to full reach at either side, staying full toward the rear; upward lean is unchanged. The lean follows the yawed view direction, including when the camera tracks raised forks. Body/mast visibility is controlled by bare-forks mode.
- **Look windows / split views** — local party trucks and observer layouts use the same scene and camera APIs.

Camera interaction state lives in `main.js`’s `view` object. Keep camera movement visual-only and independent of simulation state.
Local multiplayer's shared overview frames all trucks and serves every player in overview mode. Players in cabin or chase mode have independent tiles with per-player controls, camera state and transition state; the keyboard and mouse control the keyboard truck's view. Four personal tiles replace the shared overview with a central minimap.

Manual cabin look suppresses the automatic steering head-turn until reset or re-entry; the cabin view, compass and synchronized driver pose use the same setting.

## Scene rules

- Use shared geometry constants from `forklift.js`, `geom.js`, `level.js`, and `game.js` rather than duplicating dimensions.
- Box drawing follows `layers` bottom-to-top and uses matching `rots`, `offs`, and `pen` entries.
- Height, pallet state, carried loads, toppling, wide cargo, and barrels must agree with game state.
- Dynamic meshes are rebuilt as needed; static level meshes should depend only on immutable layout/theme data.
- Forklifts share cached local-space rigid geometry in every view. The rear chassis tapers inward for the steering wheels; collision geometry remains unchanged. Each instance applies its own palette, pose, lift, opacity and spawn scale into the dynamic CPU batch; animated parts remain per truck. The combined batch is still uploaded per view.
- Each bot has a flush, head-width roof lightbar with a body-colored grille housing and transparent lenses over inner emitters. Active status colors alternate between sides; idle leaves both dark.
- The cleaner, tape bot, repair bot and sorter animate independent track treads from their movement and turns; track phases are visual state.
- Theme and reduced-effects preferences are inputs to rendering, not separate gameplay state.
- Each forklift has a low-poly driver with a face and controls positioned close to the seat. Steering drives the wheel and hand, fork-height motion moves the lever and other hand, and the driver's head (including pitch) and torso follow the cabin camera. In a player's own chase view the driver uses the default cabin pose; other multiplayer views show that driver following the blended chase camera's heading with reduced pitch. The camera basis is shared as visual-only truck state. Only the viewed truck's head is hidden in cabin view. Bare-forks mode still hides the entire truck.
- Fork carriage parts and driver controls avoid overlapping coplanar faces; open-box top decals and repair tape sit above the raised strap.
