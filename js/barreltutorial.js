// The two-step oil-barrel tutorial: a damaged barrel leaks (repair station
// tapes it shut), then a repaired but part-empty barrel is refilled by the
// sorter bot. Pure state machine; main.js owns persistence and the banner.
export const BARREL_LEAK_KEY = 'forklift-barrel-leak-tutorial';
export const BARREL_REFILL_KEY = 'forklift-barrel-refill-tutorial';
export const BARREL_REFILL_WATCH_KEY = 'forklift-barrel-refill-watch';

// Barrels in a pen list: damage is the pair's total crash, dropped is oil
// lost in drops (50 = empty), repaired means taped at the station.
export function barrelsIn(pens = []) {
  const out = [];
  for (let i = 0; i + 1 < pens.length; i++) {
    const base = pens[i], top = pens[i + 1];
    if (base?.barrelPart !== 'base' || top?.barrelPart !== 'top') continue;
    const damage = (base.crash || 0) + (top.crash || 0);
    out.push({
      id: base.barrelId ?? top.barrelId ?? null,
      damage,
      dropped: (base.oilDropped || 0) + (base.oilFraction || 0),
      repaired: damage <= 0 && ((base.tape || 0) > 0 || (base.fix || 0) > 0 || (top.tape || 0) > 0 || (top.fix || 0) > 0),
    });
    i++;
  }
  return out;
}

export const nearestSorterPad = (g) => (g.sorterPads || [])
  .reduce((best, pad) => (!best || Math.hypot(pad.x - g.fl.x, pad.y - g.fl.y) < Math.hypot(best.x - g.fl.x, best.y - g.fl.y) ? pad : best), null);

// States are '' (unseen), 'seen', 'done'. Returns the visible step (0 none,
// 1 leak, 2 refill) plus the states/watch list to persist. Step 1's box is
// up while a damaged barrel is on the forks and completes once a fully
// repaired barrel has been carried; step 2's box is up while a repaired,
// part-empty barrel is carried and completes once a watched barrel is full
// again. Nothing advances while the tutorial is off.
export function barrelTutorialStep({ tutorialOn, leakState = '', refillState = '', watchIds = [], carriedPens = [], allPens = [] }) {
  const watch = [...watchIds];
  if (!tutorialOn) return { step: 0, leakState, refillState, watchIds: watch };
  const carried = barrelsIn(carriedPens), all = barrelsIn(allPens);
  if (leakState !== 'done') {
    if (all.some((b) => b.damage > 0)) leakState = 'seen';
    if (leakState === 'seen' && carried.some((b) => b.repaired)) leakState = 'done';
    else return { step: leakState === 'seen' && carried.some((b) => b.damage > 0) ? 1 : 0, leakState, refillState, watchIds: watch };
  }
  if (refillState !== 'done') {
    const candidates = carried.filter((b) => b.repaired && b.dropped > 0.001);
    if (candidates.length) {
      refillState = 'seen';
      for (const b of candidates) if (b.id != null && !watch.includes(b.id)) watch.push(b.id);
    }
    if (refillState === 'seen' && all.some((b) => b.id != null && watch.includes(b.id) && b.damage <= 0 && b.dropped <= 0.001)) {
      return { step: 0, leakState, refillState: 'done', watchIds: [] };
    }
    return { step: candidates.length ? 2 : 0, leakState, refillState, watchIds: watch };
  }
  return { step: 0, leakState, refillState, watchIds: watch };
}
