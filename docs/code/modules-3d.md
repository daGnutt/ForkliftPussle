# WebGL2 renderer

WebGL2 is the required world renderer. The game shows an error when context creation fails or the live context is lost.

## Module map

- `gl/renderer.js` — context setup, shader/program lifecycle, canvas attachment, GL availability/loss handling, and render dispatch.
- `gl/scene.js` — builds static and dynamic scene meshes for walls, floor, trucks, stacks, cargo, zones, bots, effects, and endless structures.
- `gl/camera.js` — overview, cabin, chase, orbit, interpolation, drift, zoom, and reset helpers.
- `gl/models.js` — forklift, box, pallet, barrel, truck, and warehouse model composition.
- `gl/mesh.js` and `gl/mat.js` — mesh and matrix/vector/material primitives.
- `gl/views.js` — overview/cabin/observer rendering and split/multiple local views.
- `gl/shadow.js` — depth-only passes: a 2048² soft sun shadow map and a 1024² top-down height map used for ambient occlusion; both are rendered each draw (clip plane applied) and sampled in the main fragment shader. A second height map holds the lowest downward-facing surface per texel (lowest box underside, so raised boxes must emit a bottom face), making raised cargo a slab rather than a column. Both maps give point/spot lights (headlights, sparks, disco) shadows by ray-marching toward each light, and raised cargo above a light casts none. Each forklift's two shadow-casting headlights sit on springy stalks off the mast, wider than a one-wide load; `gl/stalk.js` keeps a per-truck damped spring that sways the tips with acceleration (the tips collide with walls and tall stacks and bend aside, but never push anything). Lights can be flagged `noShadow` (`uLS` in the shader). Append `?shadows=0` to the URL to disable them (the old blob shadows then return).
- `gl/overlay.js` — renderer-side overlay integration.
- `gl/particles.js` — transient particle geometry and updates.
- `gl/wall-decals.js` — wall/floor decal geometry.
- `gl/photoview.js` — frozen inspection-photo rendering.

## View modes

- **Overview** — camera fits the relevant map and can zoom; rotating it enters a temporary chase view.
- **Chase** — follows the active forklift with configurable orbit and tilt.
- Rotating the overview enters a temporary angled chase view; while the truck moves, the camera blends back toward overview, pausing when the truck stops.
- **Cabin** — driver’s viewpoint; body/mast visibility is controlled by bare-forks mode.
- **Look windows / split views** — local party trucks and observer layouts use the same scene and camera APIs.

Camera interaction state lives in `main.js`’s `view` object. Keep camera movement visual-only and independent of simulation state.

## Scene rules

- Use shared geometry constants from `forklift.js`, `geom.js`, `level.js`, and `game.js` rather than duplicating dimensions.
- Box drawing follows `layers` bottom-to-top and uses matching `rots`, `offs`, and `pen` entries.
- Height, pallet state, carried loads, toppling, wide cargo, and barrels must agree with game state.
- Dynamic meshes are rebuilt as needed; static level meshes should depend only on immutable layout/theme data.
- Theme and reduced-effects preferences are inputs to rendering, not separate gameplay state.
