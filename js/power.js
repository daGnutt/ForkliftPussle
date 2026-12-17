export function batterySaverOption(storage, option, touch) {
  const key = `forklift-battery-saver-${option}`;
  const saved = storage.getItem(key);
  if (saved !== null) return saved === '1';
  const legacy = storage.getItem('forklift-battery-saver');
  if (legacy !== null) return legacy === '1';
  return option === 'resolution' || option === 'frame-rate' ? touch : false;
}

export function canvasDpr(deviceDpr, width, height, lowerResolution) {
  const pixels = Math.max(1, width * height);
  let dpr = deviceDpr || 1;
  if (lowerResolution) dpr = Math.min(dpr, 1, Math.sqrt(0.9e6 / pixels));
  return Math.min(dpr, Math.sqrt(3e6 / pixels));
}

// Always cap drawing at 120 fps (the simulation rate); the battery-saver
// option tightens it to 30. The 1 ms tolerance keeps a 120 Hz display from
// dropping to 60 through timestamp jitter.
export function shouldDraw(now, lastDraw, limitFrameRate) {
  return now - lastDraw >= 1000 / (limitFrameRate ? 30 : 120) - 1;
}

export function createScreenWakeLock(nav, doc) {
  let active = false;
  let sentinel = null;

  async function request() {
    if (!active || doc.hidden || sentinel || !nav?.wakeLock?.request) return;
    try {
      const lock = await nav.wakeLock.request('screen');
      if (!active || doc.hidden) {
        await lock.release?.();
        return;
      }
      sentinel = lock;
      lock.addEventListener?.('release', () => {
        sentinel = null;
        if (active && !doc.hidden) request();
      });
    } catch {}
  }

  async function release() {
    const lock = sentinel;
    sentinel = null;
    try { await lock?.release(); } catch {}
  }

  function setActive(on) {
    active = !!on;
    return active ? request() : release();
  }

  function visibilityChanged() {
    if (doc.hidden) release();
    else if (active) request();
  }

  doc.addEventListener('visibilitychange', visibilityChanged);
  return {
    setActive,
    release,
    destroy() {
      active = false;
      doc.removeEventListener('visibilitychange', visibilityChanged);
      release();
    },
  };
}
