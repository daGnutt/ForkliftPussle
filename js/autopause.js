// Losing focus pauses behind the banner, not the menu. The banner is the
// same waiting-for-input state a resumed save uses: the clock holds until
// the player drives, or presses the banner to resume standing still.
// Keeping the game running without focus is opt-in (Play submenu).

export const RUN_UNFOCUSED_KEY = 'forklift-run-unfocused';

export function runUnfocusedEnabled(storage) { return storage.getItem(RUN_UNFOCUSED_KEY) === '1'; }
export function setRunUnfocusedEnabled(storage, enabled) { storage.setItem(RUN_UNFOCUSED_KEY, enabled ? '1' : '0'); }

// Autopause only a live solo game the player was actually playing: never
// over the splash, a record/crash prompt, the gallery, an open menu, or a
// multiplayer/local-multiplayer game (those keep running anyway), and
// never when the player opted into running without focus.
export function shouldAutopause({ runUnfocused, splash, recordOpen, crashOpen, menuOpen, gallery, multiplayer, localMultiplayer, status, lostFocus }) {
  return !runUnfocused && !splash && !recordOpen && !crashOpen && !menuOpen && !gallery
    && !multiplayer && !localMultiplayer && status === 'play' && !!lostFocus;
}

// The pause banner's screen rect, shared by the renderer that draws it and
// the press handler that resumes from it, so the two can never drift.
export function pauseBannerRect(width, height) {
  const w = Math.min(width - 40, 360), h = 52;
  return { x: (width - w) / 2, y: height * 0.62, w, h };
}

export function pauseBannerHit(width, height, x, y) {
  const r = pauseBannerRect(width, height);
  return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
}
