# Vocabulary

Use these terms consistently in code, UI, tests, and documentation. Prefer the first term in each row.

## Gameplay

| Preferred term | Meaning |
|---|---|
| forklift / truck | The player vehicle. “Truck” is also the per-player data record inside `g.trucks`; avoid it for delivery vehicles unless qualified. |
| driver | The visual-only seated forklift operator, with steering wheel and fork lever. |
| delivery truck | A vehicle in endless mode that brings or receives cargo. |
| front axle | The fixed axle used as the forklift coordinate origin in `forklift.js`. |
| rear-wheel steering | Steering through the rear axle, causing tail swing. |
| forklift body | The physical chassis/mast collision footprint. |
| tines / forks | The paired lifting members. Prefer “tines” for collision geometry and “forks” for player controls. |
| carriage / mast | Forklift load-bearing and vertical structures. |
| fork level | Integer logical height `H`, from 0 through 5. |
| physical fork height | Continuous hard-mode height `hy`. |
| smoothed fork height | Draw-only interpolated height `hf`. |
| load / carried stack | Boxes carried by a truck, starting at the fork level. |
| stack | Bottom-to-top load represented by `layers`, with matching `rots`, `offs`, and `pen`. |
| floor stack | A stack stored in `g.stacks`. |
| box / crate | One layer of a stack. |
| wide box | 1 × 2 box requiring both tines and a wide zone. |
| open-top box | A box that blocks further stacking. |
| pallet | Geometry/runners under a box or stack. |
| barrel | Two-level special cargo that can leak oil. |
| drop zone | Coloured area containing one or more drop points. |
| drop point / zone | Marked destination for one stack, with colour and required count. |
| parking space | Marked finish area for the forklift. |
| bay | Endless-mode loading or unloading area. |
| hatch | Bot entry/exit structure and home route; arrivals and returns queue while keeping its approach clear. |
| doorway | A generated gap between rooms, also used to detect bot companion crossings. |
| right-hand lane | The half of an unpaired doorway to the traveler's right, indicated by a dashed centerline and directional approach arrows. Paired one-way doors instead use one centered arrow and no centerline. Ordinary bot routes favor right-hand lanes; fleeing bots may use either lane. Safely separated opposing traffic does not cause fleeing. |
| paired doorway flow | Opposite preferred travel directions assigned to exactly two doorways connecting the same rooms. Each doorway shows one centered arrow without a centerline; nearby hazard-stripe segments are omitted to give the arrow space, while the rest of the stripes remain. Ordinary bots favor their assigned doorway, while fleeing bots may travel against the flow. |
| hallway | The room-clipped convex hull connecting full openings of two doors on different walls. Bots prefer not to park or wait here; the Hallways debug overlay shows these regions. |
| hallway overlap | The number of door-pair hallway polygons intersecting a bot's footprint; a soft parking cost when no off-hallway destination is available. |

## Physics and scoring

| Preferred term | Meaning |
|---|---|
| layer index | Position in a stack, zero-based from bottom to top. |
| box condition / `pen` | Per-layer damage, placement, cargo, and cosmetic state. |
| rotation | Per-box or stack heading in radians; stored in `rots` or `a`. |
| offset | Per-box displacement from stack centre; stored in `offs`. |
| crash damage | Permanent or repairable score damage from impacts. |
| crash site | Fallen boxes and loose pallets grouped within one cone-bot perimeter until handled by a forklift. |
| placement loss / squareness loss | Score deduction for crooked or off-centre placement. |
| inspection | The inspector bot’s report of hard-mode placement. |
| wonky / crooked | Visually or mechanically misaligned boxes. |
| toppled | A box lying on its side or upside down. |
| loose | An unstable/fallen box no longer behaving as a normal stack layer. |
| support | Valid overlap holding a box above another box or the floor. |
| hard mode | Continuous forks plus hard pallet contact/support/inspection rules. |
| completed zone | Exact colour/count stack accepted by zone rules. |
| solved / finished | Solved zones plus the mode’s completion condition; distinguish with the implementation function when needed. |
| daily streak | Consecutive UTC days with a completed daily challenge in this browser; the best streak is the longest recorded run. |

## Views and input

| Preferred term | Meaning |
|---|---|
| overview | Warehouse-wide 3D camera. |
| chase | Third-person camera following and looking over the forklift. |
| cabin | First-person driver camera. |
| dashboard GPS | Fixed cabin-view sorter tutorial arrow; direction is relative to the forklift, not the driver's head look. Zone/parking navigation, the repair arrow and stack height live on the cabin A-pillar display box instead. |
| look window | Small auxiliary 3D view used by cabin or multiplayer layouts. |
| minimap | Small overview inset, tap target in touch play. |
| debug overlay | An optional on-screen diagnostic display controlled in the debug menu. |
| input | One normalized frame object containing drive, steering, fork, camera, horn, and local-player intent. |
| keyboard scheme | Arrows + A/Z or WASD + E/Q mapping. |
| touch scheme | Classic buttons, rotated buttons, or joystick plus forks. |
| local multiplayer | One keyboard truck plus joined gamepads in the same browser. |
| observer | A party participant or host that watches without a driving truck. |

## Bots and effects

| Preferred term | Meaning |
|---|---|
| cleaner bot | Removes oil and fresh skid marks. |
| inspector bot | Checks hard-mode placement and captures photos. |
| inspector flashlight | The inspector bot's head-mounted, stack-directed light during a scan and in its photo. |
| cone bot | Places and manages safety cones; burns unreachable cones with its rear laser gun. |
| tape bot | Places perimeter tape and posts. |
| fix bot | Handles repairable cargo jobs. |
| sorter bot | Groups cargo by color and reassembles it in level-frequency order, staging repairably damaged plain boxes for a second pass after the sound stack. |
| bot companion | An idle bot whose last completed job is attributable to a player; it may park in the room that player just left. A matching crossing during a flee resumes that behavior after the bot calms down. |
| post-flee parking | A jobless loiterer's safe parking destination in a reachable room adjacent to where it was spooked, used when no matching companion crossing takes priority. |
| sorter drop-off pad / sorting spot | Station for mixed-stack sorting in hard and endless modes, and a floor alignment aid in easy mode. |
| sorting fan | Reserved work area containing a source and temporary color-staging positions. |
| bot state | Shared lifecycle such as hidden, loiter, right-of-way, working, or fleeing. |
| job | A valid bot objective with key/goal/progress state. |
| task | Movement target derived from an active job or loiter/recovery need. |
| skid mark | Dynamic tyre trace that may remain permanently only as configured. |
| decal | Permanent warehouse marking or enabled decorative floor/wall detail. |
| dent | Deterministic cosmetic shape produced from box damage. |
| popup | Temporary score, damage, inspection, or warning label. |
| photo heap | Repeating pile of inspection photos displayed over a completed level. |

## Modes, saves, and networking

| Preferred term | Meaning |
|---|---|
| solo level | One generated numbered level. |
| endless run | Cargo loop using incoming and outgoing delivery trucks. |
| party | Online host plus guests/observers. |
| host | Authoritative simulator and party manager. |
| guest | Network participant that sends input and applies host snapshots. |
| observer host | Host-authoritative session without a host driving slot. |
| player slot | One `g.trucks` index and colour. |
| party code | Five-character identifier used to join. |
| snapshot | Plain-data host state sent to a guest. |
| prediction | Temporary guest-side local simulation corrected by host snapshots. |
| interpolation | Rendering a guest between delayed snapshots. |
| round | Level/endless attempt shared by a party, including readiness/countdown. |
| vote | Anonymous party request to change level/mode or leave a round state. |
| save state / checkpoint | Versioned serialized dynamic game progress. |
| layout | Static level data regenerated from level/seed/hard mode. |
| state history | Bounded diagnostic snapshots from the testing build. |
