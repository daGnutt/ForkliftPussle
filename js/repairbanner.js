// Repair-completion banner: prominent enough to notice from across the
// warehouse, unlike the old toast. It shares the pause banner's screen
// rect (see autopause.js), auto-dismisses, and a press on it dismisses
// without leaking into gameplay. One banner at a time: a newer completion
// replaces the text and restarts the clock; a completion that lands while
// the pause banner/menu/gallery owns the screen queues until it is free.

export const REPAIR_BANNER_SECS = 5;
export const REPAIR_BANNER_FAR = 4; // tiles: nearer than this you see it finish yourself

export const repairBannerWanted = (distance) => distance > REPAIR_BANNER_FAR;

export function createRepairBanner() {
  let text = null, until = -Infinity, pending = null, padKey;
  const clear = () => { text = null; pending = null; until = -Infinity; };
  return {
    // Pad latch: the banner belongs to the stack that finished on the pad.
    // Removing it, or putting a new stack on the pad, clears the banner —
    // a stale "finished" must never greet the next stack that needs work.
    pad(key) {
      if (padKey !== undefined && key !== padKey) clear();
      padKey = key;
    },
    show(next, now, blocked) {
      if (blocked) { pending = next; return; }
      text = next; until = now + REPAIR_BANNER_SECS * 1000; pending = null;
    },
    // Call every frame: promotes a queued banner once the screen is free,
    // expires the visible one. Returns the text to draw, or null. While
    // blocked the visible banner is hidden but its clock keeps running,
    // so returning from autopause does not resurrect a stale notice; a
    // queued one, never shown yet, waits.
    frame(now, blocked) {
      if (!blocked && pending) { text = pending; pending = null; until = now + REPAIR_BANNER_SECS * 1000; }
      if (now >= until) text = null;
      return blocked ? null : text;
    },
    dismiss() { clear(); },
    get visible() { return text; },
    get pending() { return pending; },
  };
}
