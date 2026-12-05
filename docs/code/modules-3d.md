# WebGL2 renderer

WebGL2 is the required world renderer. The game shows an error when context creation fails or the live context is lost.

## Module map

- `gl/renderer.js` — context setup, shader/program lifecycle, canvas attachment, GL availability/loss handling, and render dispatch.
- `gl/scene.js` — builds static and dynamic scene meshes for walls, floor, trucks, stacks, cargo, zones, bots, effects, and endless structures.
- `gl/camera.js` — overview, cabin, chase, orbit, interpolation, drift, zoom, and reset helpers.
- `gl/models.js` — forklift, box, pallet, barrel, truck, and warehouse model composition.
- `gl/mesh.js` and `gl/mat.js` — mesh and matrix/vector/material primitives.
- `gl/views.js` — overview/cabin/observer rendering and split/multiple local views.
- `gl/shadow.js` — depth-only passes: a 2048² soft sun shadow map and a 1024² top-down height map used for ambient occlusion; both are rendered each draw (clip plane applied) and sampled in the main fragment shader. A second height map holds the lowest downward-facing surface per texel (lowest box underside, so raised boxes must emit a bottom face), making raised cargo a slab rather than a column. Both maps give point/spot lights (headlights, sparks, disco) shadows by ray-marching toward each light, and raised cargo above a light casts none. Each forklift has two shadow-casting headlight spots on the outer front corners of the overhead guard, aimed ~7 tiles ahead on the floor with a flatter falloff (`decay`, `uLE` in the shader) so close cargo isn't blown out, plus a dim, invisible `noShadow` (`uLS`) spot on the fork carriage lighting the pallet slots. Dark mode also runs an ACES filmic tone map (`uTM`, `tm` in `DARK_LIGHT`) so bright lights roll off instead of clipping. The menu's Shadows dropdown (`forklift-shadows` in localStorage; touch devices default to Low) picks the `QUALITY` tier in `gl/shadow.js`: High, Low (half-resolution maps and about half the shader samples: sun/AO taps, light march steps, only the 4 nearest lights cast shadows) or Off; `ensureTargets` reallocates the maps when the resolution changes. Static geometry is rendered into a cache twin of each map only when the static scene, view matrix or clip changes and is blitted into the working map each frame; only dynamic meshes and wall caps are redrawn. `?shadows=0` forces Off (the old blob shadows then return).
- `gl/overlay.js` — renderer-side overlay integration.
- `gl/particles.js` — transient particle geometry and updates.
- `gl/wall-decals.js` — wall/floor decal geometry.
- `gl/photoview.js` — frozen inspection-photo rendering.

## View modes

- **Overview** — camera fits the relevant map and can zoom; rotating it enters a temporary chase view.
- **Chase** — follows the active forklift with configurable orbit and tilt.
- Rotating the overview enters a temporary angled chase view. The selected orbit stays fixed relative to the forklift for three tiles of accumulated travel, then blends back toward overview while the truck moves. Further rotation springs the blend back toward chase and restarts the distance.
- **Cabin** — driver’s viewpoint; looking upward leans the camera forward and down on a bounded seat-mounted arc, including when it follows raised forks. Body/mast visibility is controlled by bare-forks mode.
- **Look windows / split views** — local party trucks and observer layouts use the same scene and camera APIs.

Camera interaction state lives in `main.js`’s `view` object. Keep camera movement visual-only and independent of simulation state.

## Scene rules

- Use shared geometry constants from `forklift.js`, `geom.js`, `level.js`, and `game.js` rather than duplicating dimensions.
- Box drawing follows `layers` bottom-to-top and uses matching `rots`, `offs`, and `pen` entries.
- Height, pallet state, carried loads, toppling, wide cargo, and barrels must agree with game state.
- Dynamic meshes are rebuilt as needed; static level meshes should depend only on immutable layout/theme data.
- Each bot has a flush, head-width roof lightbar with a body-colored grille housing and transparent lenses over inner emitters. Active status colors alternate between sides; idle leaves both dark.
- The cleaner, tape bot, repair bot and sorter animate independent track treads from their movement and turns; track phases are visual state.
- Theme and reduced-effects preferences are inputs to rendering, not separate gameplay state.
