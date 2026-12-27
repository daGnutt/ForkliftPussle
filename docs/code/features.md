# Special cargo and gameplay features

## Open-top boxes

A box marked `pen.open` cannot accept another box. It must remain on top of its stack. The generator only places open-top boxes at the top of a source stack, and stacking/lowering logic rejects attempts to cover them.

## Wide boxes

Wide boxes occupy 1 × 2 tiles and are identified by `pen.wide` or stack `wide`. They:

- require both tines to be under the long footprint;
- stack only with wide boxes;
- use wide drop-zone geometry;
- have wider collision, support, and pallet geometry.

Use `halfY(pen)` and shared `geom.js` helpers rather than assuming every box is square.

## Oil barrels

A barrel uses two box-level entries on one pallet. Its base and top carry a shared `barrelId` and `barrelPart`. Barrels are rigid as a unit, roll when toppled, and release a finite sequence of oil drops. Puddles merge, tracks retain owner/life state, and oil changes tyre grip until removed by the cleaner.

## Toppling and unstable stacks

Each box has its own rotation and offset in hard mode. Unsupported or displaced boxes can fall, tip, scatter, or become loose. Render-only fall views should not be confused with the logical landing position already stored in `stacks`.

## Repairs and damage

Damage is recorded in `pen.crash` and affects both score and visual dents. Some damage/placement effects are repairable. The fix bot and repair station own repair jobs; normal scoring functions consume the resulting condition.

## Horn jolt

Holding the horn emits a sound and bounded warehouse impulse. It makes nearby and carried boxes hop/wiggle for presentation and mild displacement, while stack/layer ownership remains stable.

A honk is also a greeting to every bot in the truck's room at any distance, plus every bot within 6 tiles of the truck's body centre with a wall-free line of sight (through a doorway; only walls block): bots answer with a purple beacon double-blink, a hop and a speech line (bubble always shown), every greeted bot pauses 1-3 s to look up whatever it was doing (working, going to work, right-of-way, loitering; only actively fleeing/hatch bots ignore it; a bot in its post-flee cooldown answers too), idle bots greeted in the same room then politely leave it (not in Minimal/Low/Calm; one greeted through a doorway stays), and greeted bots transport and work 50% faster for 60 s once they resume, non-stackable with a 15 s cooldown afterwards. Flee and right-of-way speeds are never boosted; boosted speech is higher and faster.
