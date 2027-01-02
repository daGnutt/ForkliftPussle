// Version lives in js/version.js (shared with crash reports); bump it there.
// importScripts() changes are part of service-worker update detection, and
// registration uses updateViaCache:'none', so the import is revalidated.
importScripts('js/version.js');
const CACHE = self.PALLET_POLKA_VERSION;
const CORE = [
  './', 'index.html', 'style.css', 'assets/icons/favicon.svg', 'manifest.webmanifest',
  'assets/icons/icon-192.png', 'assets/icons/icon-512.png', 'assets/icons/maskable-512.png',
  ...['audio', 'autopause', 'barreltutorial', 'botchat', 'beacon-lights', 'bot', 'crashreport', 'daily', 'debug', 'decals', 'demo', 'dents', 'doorbeacons', 'doorways', 'endless', 'firstplay', 'forklift', 'game', 'gamepad', 'geom',
    'globalscores', 'hallways', 'hard-physics', 'falling', 'highscores', 'input', 'inspection-findings', 'level', 'local', 'main', 'midi', 'photo', 'photoreel', 'photo-framing', 'photo-scene', 'power', 'qr', 'render', 'repair', 'repairbanner', 'repairhint',
    'rumble',
    'revlight', 'savestate', 'shiftreport', 'state-history', 'schemepicker', 'splash-mode', 'splash3d', 'testing', 'theme', 'tutorialparts', 'version', 'visible-loop',
    'bot/cleanbot', 'bot/common', 'bot/companion', 'bot/conebot', 'bot/fixbot', 'bot/inspector', 'bot/loiter', 'bot/mesh', 'bot/nav', 'bot/recovery', 'bot/render', 'bot/sorter-pad', 'bot/sorter-plan', 'bot/sorterbot', 'bot/spawn', 'bot/speech', 'bot/state', 'bot/tapebot', 'bot/worker',
    'gl/camera', 'gl/mat', 'gl/mesh', 'gl/models', 'gl/overlay', 'gl/particles', 'gl/photoview', 'gl/renderer', 'gl/scene', 'gl/shadow', 'gl/views', 'gl/wall-decals',
    'net/guest', 'net/host', 'net/peer', 'net/predict', 'net/protocol', 'net/relay', 'net/round', 'net/vote'].map(m => `js/${m}.js`),
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE))); // no skipWaiting: the menu update button sends SKIP_WAITING
});

self.addEventListener('message', e => { if (e.data === 'SKIP_WAITING') self.skipWaiting(); });

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Network first (fresh updates when online), cached copy when offline; MIDI etc. cached on first use.
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  // no-cache revalidates past GitHub Pages' ~10 min HTTP cache, so the PWA never runs files older than the server's.
  // Fall back to the cache if the network hasn't answered within 3 s.
  const net = fetch(req, { cache: 'no-cache' }).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return res;
  });
  const cached = () => caches.match(req, { ignoreSearch: true });
  const timeout = new Promise((_, rej) => setTimeout(rej, 3000));
  e.respondWith(Promise.race([net, timeout]).catch(() => cached().then(r => r || net)));
});
