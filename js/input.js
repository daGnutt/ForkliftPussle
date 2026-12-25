import { padAxes, standardPads } from './gamepad.js';

const GAME_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyA', 'KeyZ', 'KeyQ', 'KeyW', 'KeyS', 'KeyD', 'KeyE', 'KeyX', 'KeyV', 'Comma', 'Period', 'KeyM', 'KeyF', 'KeyC', 'Tab', 'KeyP', 'KeyH', 'Escape']);

export function hasGameplayInput(input) {
  return !!(input.thr || input.str || input.forkUp || input.forkDown || input.horn);
}

// Keyboard schemes: physical keys are translated to the canonical (arrows + A/Z) codes the rest of this file uses.
// Comma/Period rotate the camera in both schemes; Z/X do so in wasd, where the arrow keys are unmapped.
const SCHEMES = {
  arrows: { KeyW: null, KeyQ: null, Comma: 'KeyW', Period: 'KeyQ' },
  wasd: { ArrowUp: null, ArrowDown: null, ArrowLeft: null, ArrowRight: null, KeyW: 'ArrowUp', KeyS: 'ArrowDown', KeyA: 'ArrowLeft', KeyD: 'ArrowRight', KeyE: 'KeyA', KeyQ: 'KeyZ', KeyZ: 'KeyW', KeyX: 'KeyQ', Comma: 'KeyW', Period: 'KeyQ' },
};

export function createCameraPointerInput(canvas, { allowed, move, tap, cancel }) {
  let drag = null;
  const touches = new Set();
  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') {
      touches.add(e.pointerId);
      if (touches.size > 1) { drag = null; cancel?.(); return; }
    }
    if (!allowed(e)) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 6) return;
    drag.moved = true;
    drag.x = e.clientX; drag.y = e.clientY;
    move(dx, dy, e);
  });
  const end = (e) => {
    if (drag && e.pointerId === drag.id) {
      if (!drag.moved && e.type === 'pointerup') tap(e);
      if (e.type === 'pointercancel') cancel?.();
      drag = null;
    }
    if (e.pointerType === 'touch') touches.delete(e.pointerId);
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  return () => !!drag?.moved;
}

export function createInput(handlers) {
  const down = new Set();
  let scheme = SCHEMES.arrows;
  let motionSource = 'keyboard';
  const keyOf = (code) => (code in scheme ? scheme[code] : code);
  function press(code) {
    down.add(code);
    handlers.anyKey?.();
    if (code === 'KeyA') handlers.up?.();
    else if (code === 'KeyZ') handlers.down?.();
    else if (code === 'Enter') handlers.next?.();
    else if (code === 'KeyM' || code === 'Tab') handlers.swapView?.();
    else if (code === 'KeyC') handlers.toggleChase?.();
    else if (code === 'KeyV') handlers.cameraReset?.();
    else if (code === 'KeyF') handlers.fullscreen?.();
    else if (code === 'KeyP') handlers.pause?.();
    else if (code === 'Escape') handlers.menu?.();
  }
  // On-screen buttons (#touch [data-key]) act as virtual keys; each pointer is tracked so several can be held at once.
  const held = new Map();
  const release = (id) => { const c = held.get(id); if (c) { held.delete(id); if (![...held.values()].includes(c)) down.delete(c); } };
  const buttons = [...document.querySelectorAll('#touch [data-key]')];
  // Cached button rects: getBoundingClientRect on every touchmove forces layout
  // mid-frame (visible as stutter while steering). Hit area grows 6px into the
  // gaps so a thumb resting on a button edge does not drop the key.
  let buttonRects = null;
  const refreshRects = () => { buttonRects = buttons.map((b) => b.getBoundingClientRect()); };
  window.addEventListener('resize', () => { buttonRects = null; });
  window.addEventListener('orientationchange', () => { buttonRects = null; });
  const buttonAt = (x, y) => {
    if (!buttonRects) refreshRects();
    // Expanded hit areas overlap in the 8px gaps; nearest centre wins, so a
    // press on the inner edge of the right steering button is not read as left.
    let best, bestD = Infinity;
    buttonRects.forEach((r, i) => {
      if (r.width > 0 && x >= r.left - 6 && x <= r.right + 6 && y >= r.top - 6 && y <= r.bottom + 6) {
        const d = Math.hypot(x - (r.left + r.right) / 2, y - (r.top + r.bottom) / 2);
        if (d < bestD) { bestD = d; best = buttons[i]; }
      }
    });
    return best;
  };
  buttons.forEach((b) => {
    b.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch' || handlers.blocked?.()) return; // touches are handled by the touch listeners below
      e.preventDefault();
      b.setPointerCapture?.(e.pointerId);
      b.classList.add('on');
      held.set(e.pointerId, b.dataset.key);
      press(b.dataset.key);
    });
    const up = (e) => { if (e.pointerType === 'touch') return; b.classList.remove('on'); release(e.pointerId); };
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', up);
    b.addEventListener('contextmenu', (e) => e.preventDefault());
  });
  // Touches are re-evaluated from the full list of live touches on every event, so a lost end/cancel
  // (common in installed PWAs: system gestures, edge swipes) or a finger sliding between buttons can't leave
  // a key stuck or dead. A touch that started on a drive/steer button keeps controlling whichever such button
  // is under it. Fork buttons are the exception: only a touch starting on one activates it, and sliding off
  // locks that touch out of every button until it is released.
  // Virtual joystick (#stick, shown by the "joystick" touch scheme): the offset from its centre becomes arrow-key state plus analog thr/str (dead zone rescaled to 0..1).
  const stickEl = document.getElementById('stick');
  const knob = stickEl?.querySelector('.knob');
  const stick = { up: false, down: false, left: false, right: false, thr: 0, str: 0 };
  let stickId = null; // touch identifier or pointer id (mouse/pen)
  let stickByTouch = false;
  const stickRect = () => { const r = stickEl?.getBoundingClientRect(); return r && r.width > 0 ? r : null; };
  const inStick = (x, y) => { const r = stickRect(); return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; };
  const stickMove = (x, y) => {
    const r = stickRect(); if (!r) return;
    const R = r.width / 2;
    let dx = x - (r.left + R), dy = y - (r.top + R);
    dx = Math.max(-R, Math.min(R, dx)); dy = Math.max(-R, Math.min(R, dy)); // square pad: each axis reaches full on its own
    knob.style.transform = `translate(${dx}px, ${dy}px)`;
    stickEl.classList.add('on');
    const T = 0.12;
    const ax = (v) => Math.round(Math.sign(v) * Math.max(0, (Math.abs(v) - T) / (1 - T)) * 20) / 20 || 0;
    stick.thr = ax(-dy / R); stick.str = ax(dx / R);
    stick.left = dx / R < -T; stick.right = dx / R > T; stick.up = dy / R < -T; stick.down = dy / R > T;
  };
  const stickRelease = () => {
    stickId = null; stickByTouch = false;
    stick.up = stick.down = stick.left = stick.right = false; stick.thr = stick.str = 0;
    if (knob) knob.style.transform = '';
    stickEl?.classList.remove('on');
  };
  stickEl?.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch' || handlers.blocked?.()) return;
    e.preventDefault();
    stickEl.setPointerCapture?.(e.pointerId);
    stickId = e.pointerId;
    handlers.anyKey?.();
    stickMove(e.clientX, e.clientY);
  });
  stickEl?.addEventListener('pointermove', (e) => { if (e.pointerType !== 'touch' && e.pointerId === stickId) stickMove(e.clientX, e.clientY); });
  for (const type of ['pointerup', 'pointercancel']) stickEl?.addEventListener(type, (e) => { if (e.pointerType !== 'touch' && e.pointerId === stickId) stickRelease(); });
  const FORK_KEYS = new Set(['KeyA', 'KeyZ']);
  const padTouches = new Map(); // touch id -> { fork: key|null, locked } (fork touches lock out on slide-off)
  const touchKeys = new Set();
  // A tap shorter than a frame (easy in an installed PWA, where touch
  // delivery can batch) must still register: hold the key briefly.
  const TOUCH_MIN_HOLD_MS = 90;
  const touchKeySince = new Map(), touchLingerUntil = new Map();
  let twoFingerHorn = false;
  let debug = typeof location !== 'undefined' && new URLSearchParams(location.search).has('touchdebug');
  let debugEl = null, debugLog = [];
  const setTouchDebug = (on) => {
    debug = on;
    if (on && !debugEl) {
      debugEl = document.createElement('div');
      debugEl.style.cssText = 'position:fixed;left:8px;top:44px;z-index:99;background:rgba(0,0,0,.8);color:#0f0;font:11px monospace;padding:6px;pointer-events:none;white-space:pre';
      document.body.append(debugEl);
    }
    if (debugEl) debugEl.style.display = on ? '' : 'none';
  };
  if (debug) setTouchDebug(true);
  const dbg = (line) => { if (debug) { debugLog = [...debugLog.slice(-9), line]; if (debugEl) debugEl.textContent = debugLog.join('\n'); } };
  const syncTouches = (e) => {
    if (debug && e.type === 'touchstart') for (const t of e.changedTouches) dbg(`start ${Math.round(t.clientX)},${Math.round(t.clientY)} target=${t.target?.id || t.target?.dataset?.key || t.target?.tagName} btn=${buttonAt(t.clientX, t.clientY)?.dataset.key ?? '-'} blocked=${!!handlers.blocked?.()}`);
    if (debug && e.type !== 'touchmove') dbg(`${e.type} live=${e.touches.length} pad=${padTouches.size} keys=${[...touchKeys].join('+') || '-'}`);
    if (handlers.blocked?.()) { // menu open: drop all pad touches so they neither steer nor steal taps from the menu
      stickRelease();
      twoFingerHorn = false;
      if (padTouches.size || touchKeys.size) { padTouches.clear(); touchKeys.clear(); touchKeySince.clear(); touchLingerUntil.clear(); down.clear(); buttons.forEach((b) => b.classList.remove('on')); }
      return;
    }
    const live = new Map();
    for (const t of e.touches) live.set(t.identifier, t);
    // Two fingers resting on the canvas (not on the pad) hold the horn; one finger still orbits/taps.
    twoFingerHorn = [...live.values()].filter((t) => t.target?.id === 'game').length >= 2;
    for (const t of e.changedTouches) {
      if (e.type !== 'touchstart') continue;
      if (stickId === null && stickEl?.contains(t.target) && inStick(t.clientX, t.clientY)) { stickId = t.identifier; stickByTouch = true; handlers.anyKey?.(); }
      buttonRects = null; // layout may have settled since the last resize (rotation, fullscreen)
      const b = buttonAt(t.clientX, t.clientY);
      if (b && (b.contains(t.target) || t.target?.id === 'game' || t.target?.id === 'touch')) padTouches.set(t.identifier, { fork: FORK_KEYS.has(b.dataset.key) ? b.dataset.key : null, locked: false }); // expanded hit area counts; overlays keep their taps
    }
    if (stickByTouch) {
      const st = live.get(stickId);
      if (st) stickMove(st.clientX, st.clientY); else stickRelease();
    }
    for (const id of [...padTouches.keys()]) if (!live.has(id)) padTouches.delete(id);
    const keys = new Set();
    for (const [id, pad] of padTouches) {
      const t = live.get(id);
      const b = buttonAt(t.clientX, t.clientY);
      if (pad.fork) {
        if (!pad.locked && b?.dataset.key === pad.fork) keys.add(pad.fork);
        else pad.locked = true; // slid off (or back in): dead until released, no transfer to other buttons
      } else if (b && !FORK_KEYS.has(b.dataset.key)) keys.add(b.dataset.key); // sliding onto a fork button never activates it
    }
    for (const b of buttons) b.classList.toggle('on', keys.has(b.dataset.key));
    const now = performance.now();
    for (const c of [...touchKeys]) if (!keys.has(c)) {
      touchKeys.delete(c);
      const since = touchKeySince.get(c) ?? now;
      touchKeySince.delete(c);
      if (now - since < TOUCH_MIN_HOLD_MS) touchLingerUntil.set(c, since + TOUCH_MIN_HOLD_MS);
      else if (![...held.values()].includes(c)) down.delete(c);
    }
    for (const c of keys) if (!touchKeys.has(c)) { touchKeys.add(c); touchKeySince.set(c, now); touchLingerUntil.delete(c); press(c); }
    if (e.cancelable && [...e.changedTouches].some((t) => padTouches.has(t.identifier) || (stickByTouch && t.identifier === stickId))) e.preventDefault();
  };
  for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) window.addEventListener(type, syncTouches, { passive: false, capture: true });
  window.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return; // leave browser shortcuts (Alt+D, Ctrl+W…) alone
    if (e.code === 'Tab' && e.target !== document.body) return;
    if (GAME_KEYS.has(e.code)) e.preventDefault();
    if (e.repeat) return;
    const code = keyOf(e.code);
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(code) && !down.has(code) && !handlers.blocked?.()) {
      pollPad();
      motionSource = 'keyboard';
    }
    press(code);
  });
  window.addEventListener('keyup', (e) => down.delete(keyOf(e.code)));
  window.addEventListener('blur', () => { stickRelease(); twoFingerHorn = false; down.clear(); held.clear(); padTouches.clear(); touchKeys.clear(); touchKeySince.clear(); touchLingerUntil.clear(); });
  // Gamepad (standard mapping), polled on every state() call. Held controls are merged into state(); buttons act on their press edge.
  // Drive: right trigger forward, left trigger back; steer: left stick X; fork up: A/RB; fork down: B/LB (hard mode: tap = next level, hold = fluid);
  // horn: X; look: right stick X; camera: d-pad up overview / left cabin / right chase / down reset; menu: Start (also closes it).
  // While the menu (or splash) is open the d-pad moves/adjusts, A selects and B goes back, via the menuNav/menuSelect/menuBack handlers.
  const DEAD = 0.3;
  let localMode = false; // local multiplayer: pads belong to local.js; only Start and the menu still use them
  let padBlocked = false;
  const pad = { forkUp: false, thr: 0, str: 0, up: false, down: false, left: false, right: false, lookL: false, lookR: false, lookU: false, lookD: false, horn: false };
  let padPrev = [];
  let lastPadMotion = { thr: 0, str: 0 };
  const padActions = [
    [0, () => { handlers.up?.(); handlers.next?.(); }], [5, () => handlers.up?.()],
    [1, () => press('KeyZ')], [4, () => press('KeyZ')],
  ];
  const menuDirs = { 12: 'up', 13: 'down', 14: 'left', 15: 'right' };
  function pollPad() {
    const gp = standardPads()[0]?.gp ?? null;
    const was = padPrev;
    padPrev = gp ? gp.buttons.map((b) => b.pressed) : [];
    const edge = (i) => !!gp && padPrev[i] && !was[i];
    pad.thr = pad.str = 0;
    pad.up = pad.down = pad.left = pad.right = pad.lookL = pad.lookR = pad.lookU = pad.lookD = pad.horn = pad.forkUp = false;
    if (padBlocked) return;
    if (!gp) { lastPadMotion = { thr: 0, str: 0 }; return; }
    if (edge(0) || edge(9)) handlers.anyKey?.();
    if (edge(9)) { handlers.menuToggle?.(); return; }
    if (handlers.blocked?.()) {
      for (const [i, dir] of Object.entries(menuDirs)) if (edge(+i)) handlers.menuNav?.(dir);
      if (edge(0)) handlers.menuSelect?.();
      if (edge(1)) handlers.menuBack?.();
      return;
    }
    if (localMode) { lastPadMotion = { thr: 0, str: 0 }; return; }
    const b = (i) => !!gp.buttons[i]?.pressed;
    const rx = gp.axes[2] ?? 0;
    const ry = gp.axes[3] ?? 0;
    // analog: trigger travel is the throttle/brake, left stick X the steering
    ({ thr: pad.thr, str: pad.str } = padAxes(gp));
    for (const axis of ['thr', 'str']) {
      if (!pad[axis]) lastPadMotion[axis] = 0;
      else if (Math.abs(pad[axis] - lastPadMotion[axis]) >= 0.05) {
        motionSource = 'gamepad';
        lastPadMotion[axis] = pad[axis];
      }
    }
    pad.up = pad.thr > 0;
    pad.down = pad.thr < 0;
    pad.left = pad.str < 0;
    pad.right = pad.str > 0;
    pad.lookL = rx < -DEAD;
    pad.lookR = rx > DEAD;
    pad.lookU = ry < -DEAD;
    pad.lookD = ry > DEAD;
    pad.horn = b(2);
    for (const [i, act] of padActions) if (edge(i)) act();
    if (edge(11)) handlers.cameraReset?.();
    if (edge(12)) handlers.cameraOverview?.();
    if (edge(14)) handlers.cameraCabin?.();
    if (edge(15)) handlers.cameraChase?.();
    if (edge(13)) handlers.cameraReset?.();
    // lowering is a held action: the key stays 'down' while either button is held
    if (b(1) || b(4)) down.add('KeyZ'); else if (was[1] || was[4]) down.delete('KeyZ');
    pad.forkUp = b(0) || b(5);
  }
  return {
    setTouchDebug,
    setScheme: (name) => { scheme = SCHEMES[name] ?? SCHEMES.arrows; down.clear(); },
    setLocalMode: (on) => { localMode = on; },
    setPadBlocked: (on) => { padBlocked = on; },
    clear: () => { stickRelease(); twoFingerHorn = false; down.clear(); held.clear(); padTouches.clear(); touchKeys.clear(); touchKeySince.clear(); touchLingerUntil.clear(); buttons.forEach((b) => b.classList.remove('on')); },
    state: () => {
      const now = performance.now();
      for (const [c, until] of touchLingerUntil) if (now >= until) {
        touchLingerUntil.delete(c);
        if (!touchKeys.has(c) && ![...held.values()].includes(c)) down.delete(c);
      }
      pollPad();
      const kUp = down.has('ArrowUp'), kDown = down.has('ArrowDown');
      const kLeft = down.has('ArrowLeft'), kRight = down.has('ArrowRight');
      const kThr = (kUp ? 1 : 0) - (kDown ? 1 : 0), kStr = (kRight ? 1 : 0) - (kLeft ? 1 : 0);
      return {
        thr: kThr || stick.thr || pad.thr,
        str: kStr || stick.str || pad.str,
        up: down.has('ArrowUp') || stick.up || pad.up,
        down: down.has('ArrowDown') || stick.down || pad.down,
        left: down.has('ArrowLeft') || stick.left || pad.left,
        right: down.has('ArrowRight') || stick.right || pad.right,
        lookL: down.has('KeyW') || pad.lookL,
        lookR: down.has('KeyQ') || pad.lookR,
        lookU: pad.lookU,
        lookD: pad.lookD,
        motionSource,
        brake: !!stickRect() && stickId === null && !kThr && !pad.thr, // joystick scheme shown but untouched: brake
        horn: down.has('KeyH') || twoFingerHorn || pad.horn,
        forkUp: down.has('KeyA') || pad.forkUp, // held fork keys: hard mode reads them (tap = next level, hold = fluid); easy mode uses the press handlers
        forkDown: down.has('KeyZ'),
      };
    },
  };
}

// Touch control zones (px, canvas coordinates): the pad strip along the bottom (144 landscape / 208 portrait) and the fork gauge column
// at the right edge. A camera drag that starts here is ignored, so gaps between the on-screen buttons don't rotate the camera.
const TOUCH_PAD_H = { landscape: 144, portrait: 208 };
export function inTouchControlZone(x, y, width, height, landscape, gauges = 1) {
  if (y >= height - (landscape ? TOUCH_PAD_H.landscape : TOUCH_PAD_H.portrait)) return true;
  return y >= 44 && y <= 236 && x >= width - 98 - (gauges - 1) * 90;
}
