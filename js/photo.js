import { BOX_H, PAL } from './geom.js';
import { repairable } from './repair.js';
import { drawPhotoGl } from './gl/photoview.js';

// The inspector's snapshot: a WebGL render from a camera ~0.2 tiles off the floor, tilted up so the whole stack fits.
const W = 400, H = 300, STRIP = 81, LINE = 26, SHOW_MS = 4500;

const hurt = (pen) => (pen?.crash || 0) > 0 && repairable(pen); // no damage symbol on what can't be repaired

export function boxStatus(pen) {
  return { damaged: hurt(pen), crooked: (pen?.sq || 0) > 0 || (pen?.shift || 0) > 0 };
}

// What is wrong with the stack, one line per box (the lowest box is box 1): its damage points and whether it sits crooked.
// A barrel pair counts as one box and reports its oil fill and leak rate instead of damage points, but only when
// there is something to improve: a full, undamaged barrel gets no status line.
export function issues(photo) {
  const out = [];
  (photo.pens || []).forEach((pen, i) => {
    if (pen?.barrelPart === 'top') return;
    const status = boxStatus(pen), pts = status.damaged ? Math.round(pen?.crash || 0) : 0, bits = [];
    if (pen?.barrelPart === 'base' && pen.oilPct !== undefined) {
      // The barrel line replaces the damage line: oil is the score now. Damage on either half means it is
      // leaking (while oil remains), even if the stamped rate rounded down to 0.0 %/s.
      const top = photo.pens[i + 1]?.barrelPart === 'top' ? photo.pens[i + 1] : null;
      const damage = (pen.crash || 0) + (top?.crash || 0);
      const leak = pen.leakPctPerSec > 0 ? pen.leakPctPerSec : damage > 0 && pen.oilPct > 0 ? damage * 0.2 : 0;
      if (pen.oilPct < 100 || leak > 0) {
        const rate = leak > 0 ? leak < 0.05 ? '<0.1' : leak.toFixed(1).replace(/\.0$/, '') : null;
        out.push(`Barrel is ${pen.oilPct} % full${rate ? ` and leaking ${rate} % per second` : ''}`);
      }
    } else if (pts > 0) bits.push(`has ${pts} pt damage`);
    if (pen?.shift === undefined) {
      if (pen?.sq > 0) bits.push('is rotated');
    } else if (status.crooked) {
      const directions = [pen.shiftLengthwise && 'lengthwise', pen.shiftSidewise && 'sidewise'].filter(Boolean);
      const shifted = pen.shift > 0 && (directions.length ? `shifted ${directions.join(' and ')}` :
        pen.shiftLengthwise === undefined ? 'shifted' : 'outside the drop point');
      bits.push(`is ${[pen.sq > 0 && 'rotated', shifted].filter(Boolean).join(' and ')}`);
    }
    if (bits.length) out.push(`Box ${i + 1} ${bits.join(' and ')}`);
  });
  return out;
}

// Height of the caption strip: the verdict plus one line per issue.
export const stripHeight = (photo) => STRIP + (issues(photo).length + (photo.score ? 1 : 0)) * LINE;

// The points the stack contributed (end-of-level gallery): "100 − 23 damage − 15 wonky = 62 pts".
export const scoreText = (sc) => `${sc.base}${sc.crash ? ` − ${sc.crash} damage` : ''}${sc.oil ? ` − ${sc.oil} oil` : ''}${sc.square ? ` − ${sc.square} wonky` : ''}${sc.crash || sc.oil || sc.square ? ` = ${sc.total}` : ''} pts`;

// Warning triangle with an exclamation mark, centred on screen point `c`, `r` px across.
function drawDamage(ctx, c, r) {
  const [x, y] = c, t = [[x, y - r * 0.55], [x + r * 0.6, y + r * 0.45], [x - r * 0.6, y + r * 0.45]];
  ctx.beginPath(); t.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py))); ctx.closePath();
  ctx.fillStyle = '#ffeb3b'; ctx.fill(); ctx.strokeStyle = '#d50000'; ctx.lineWidth = Math.max(2, r * 0.12); ctx.lineJoin = 'round'; ctx.stroke();
  ctx.fillStyle = '#d50000'; ctx.fillRect(x - r * 0.05, y - r * 0.2, r * 0.1, r * 0.36); ctx.fillRect(x - r * 0.05, y + r * 0.22, r * 0.1, r * 0.1);
}

// Where the warning triangles go (screen centre and size): the front of every box with repairable damage, found with the picture's projector.
export function damageSpots(photo, proj) {
  const view = photo.view || 0, fx = Math.cos(view) * 0.45, fy = Math.sin(view) * 0.45, out = [];
  photo.layers.forEach((_, i) => {
    const pen = photo.pens?.[i];
    if (!hurt(pen) || pen.barrelPart === 'top') return;
    const o = photo.offs?.[i] || { x: 0, y: 0 }, z = i * (BOX_H + PAL) + PAL + BOX_H / 2, x = o.x - fx, y = o.y - fy; // x, y: the face towards the camera
    const c = proj(x, y, z), a = proj(x, y, z - BOX_H / 2), b = proj(x, y, z + BOX_H / 2);
    if (c && a && b) out.push({ c, r: Math.hypot(b[0] - a[0], b[1] - a[1]) * 0.7 });
  });
  return out;
}

// A truck portrait's caption is written on two lines: the fangirl lines are
// far too long for the strip at verdict size, and squeezing them onto one
// line horizontally made the text unreadable. Split at the sentence break
// when there is one, else at the word break that balances the two lines.
export function captionLines(text) {
  const sentence = text.indexOf('. ');
  if (sentence > 0 && sentence < text.length - 2)
    return [text.slice(0, sentence + 1), text.slice(sentence + 2)];
  const words = text.split(' ');
  if (words.length < 2) return [text];
  let best = 1, bestDiff = Infinity;
  for (let i = 1; i < words.length; i++) {
    const diff = Math.abs(words.slice(0, i).join(' ').length - words.slice(i).join(' ').length);
    if (diff < bestDiff) { bestDiff = diff; best = i; }
  }
  return [words.slice(0, best).join(' '), words.slice(best).join(' ')];
}

// The clean picture only: no polaroid strip, verdict, issue lines or damage
// triangles. Used by the photo reel's save-without-polaroid export.
export function drawCleanPhoto(ctx, photo, w = W, h = H) {
  ctx.fillStyle = '#d8d4cc'; ctx.fillRect(0, 0, w, h); // stays plain without WebGL
  drawPhotoGl(ctx, photo, 0, 0, w, h);
}

// Polaroid: the w x h picture plus a white caption strip below it (canvas height h + STRIP), the verdict is written on the strip.
export function drawPhoto(ctx, photo, w = W, h = H) {
  const list = issues(photo), sh = Math.round(h * stripHeight(photo) / H), k = h / H;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h + sh);
  ctx.save(); ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip();
  ctx.fillStyle = '#d8d4cc'; ctx.fillRect(0, 0, w, h); // stays plain without WebGL
  const proj = drawPhotoGl(ctx, photo, 0, 0, w, h);
  if (proj) for (const { c, r } of damageSpots(photo, proj)) drawDamage(ctx, c, r);
  ctx.restore();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 14 * k; ctx.strokeRect(0, 0, w, h + sh); // polaroid border
  const text = photo.caption || (photo.ok ? 'GOOD JOB' : 'COULD BE BETTER');
  const col = photo.caption ? '#1565c0' : photo.ok ? '#43a047' : '#e53935';
  ctx.save();
  ctx.translate(w / 2, h + (STRIP * k) / 2 + 2 * k); ctx.rotate(-0.04);
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = col;
  // Text is measured at the base 400x300 size, so the room it must fit is
  // the base width too: the same proportions at preview (200), gallery
  // (400), reel detail (800) and export (1200) sizes. Comparing a base-size
  // measurement against the scaled width let big renders skip the shrink
  // and run off the strip.
  if (photo.caption) {
    // Two lines at a readable size, scaled uniformly (never squeezed) if a
    // line still runs wider than the strip.
    const lines = captionLines(text);
    ctx.font = 'bold 34px sans-serif';
    const widest = Math.max(...lines.map((line) => ctx.measureText(line).width));
    const scale = Math.min(1, (W - 50) / widest) * k;
    ctx.scale(scale, scale);
    lines.forEach((line, i) => ctx.fillText(line, 0, (i - (lines.length - 1) / 2) * 38));
  } else {
    ctx.font = 'bold 40px sans-serif';
    const fit = Math.min(1, (W - 50) / ctx.measureText(text).width) * k;
    ctx.scale(fit, fit);
    ctx.fillText(text, 0, 0);
  }
  ctx.restore();
  ctx.save();
  ctx.font = `bold ${20 * k}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#b71c1c';
  list.forEach((t, n) => ctx.fillText(t, w / 2, h + STRIP * k + (n + 0.5) * LINE * k - 6 * k, w - 50 * k));
  if (photo.score) { ctx.fillStyle = photo.score.total < photo.score.base ? '#e65100' : '#1b5e20'; ctx.fillText(scoreText(photo.score), w / 2, h + STRIP * k + (list.length + 0.5) * LINE * k - 6 * k, w - 50 * k); }
  ctx.restore();
}

let spot = null;

// The renderers report where the player's forklift is on the canvas (CSS px, with a radius); no report (cab views) means nothing to dodge.
export const clearTruckSpot = () => { spot = null; hud = []; };
// Canvas HUD rects ({ left, top, right, bottom } in canvas CSS px: fork gauges, compass, party badge) the popups must stay off.
let hud = [];
export const addHudRect = (left, top, right, bottom) => { hud.push({ left, top, right, bottom }); };
export const setTruckSpot = (x, y, r) => { spot = { x, y, r }; };

const PHOTO_SCALES = [1, 0.75, 0.5];
const MARGIN = 16, OLD_SCALE = 0.50, POPUP_SCALE = 0.50; // gameplay popups are smaller than the full size; old ones smaller still

// Size factor of a gameplay popup: re-shown (old) pictures are smaller, except on touch devices where all are as large as new ones and TOUCH_BOOST times bigger (phones are too small to read them otherwise).
const TOUCH_BOOST = 1.75, TOUCH_SCALES = [1, 0.9]; // on touch, popups barely shrink: a crowded portrait screen is better covered a little than unreadable
export const popupScale = (old, coarse) => POPUP_SCALE * (coarse ? TOUCH_BOOST : old ? OLD_SCALE : 1);

// Picks the screen corner (0 right-top, 1 left-top, 2 right-bottom, 3 left-bottom) and size factor for a popup of full size w x h: the current corner is kept while it is free, otherwise the first free one; if no corner is free at full size the popup shrinks (PHOTO_SCALES). `blocked` are screen rects to keep clear (touch controls) and `avoid` the rects of other popups (`{ x, y, w, h }`), `truck` the forklift circle.
export function placePhoto({ vw, vh, w, h, corner = 0, blocked = [], avoid = [], truck = null, m = MARGIN, scales = PHOTO_SCALES }) {
  const rect = (k, f) => { const rw = w * f, rh = h * f; return { x: k & 1 ? m : vw - rw - m, y: k & 2 ? vh - rh - m : m, w: rw, h: rh }; };
  const hit = (k, f) => {
    const r = rect(k, f);
    if (blocked.some((b) => r.x < b.right + 8 && r.x + r.w > b.left - 8 && r.y < b.bottom + 8 && r.y + r.h > b.top - 8)) return true;
    if (avoid.some((b) => r.x < b.x + b.w + 8 && r.x + r.w > b.x - 8 && r.y < b.y + b.h + 8 && r.y + r.h > b.y - 8)) return true;
    return !!truck && Math.hypot(truck.x - Math.max(r.x, Math.min(truck.x, r.x + r.w)), truck.y - Math.max(r.y, Math.min(truck.y, r.y + r.h))) < truck.r + 24;
  };
  for (const f of scales) {
    const k = hit(corner, f) ? [0, 1, 2, 3].find((c) => !hit(c, f)) : corner;
    if (k !== undefined) return { corner: k, scale: f, fits: true, ...rect(k, f) };
  }
  return { corner, fits: false, scale: scales.at(-1), ...rect(corner, scales.at(-1)) };
}

// Gameplay popups expire; gallery prints are retained until recycled or the gallery closes.
const MAX_POPUPS = 4, GALLERY_MAX = 30;
const popups = [];
const hidePopup = (p) => { clearTimeout(p.timer); clearTimeout(p.fade); p.el.remove(); const i = popups.indexOf(p); if (i >= 0) popups.splice(i, 1); };

// The gallery repeats its photos in an overlapping, bounded pile above the level. The first round follows the
// order the photos were taken (`endPhotos` sorts stack, area and truck photos together by capture time); later
// rounds are shuffle bags, every current photo exactly once per bag, with no immediate repeat across a boundary.
// A photo arriving mid-gallery joins the current round: in taken order during the first round, at a random
// remaining position in a shuffle bag. Removed photos drop out of the queue. Touching the left/right side of a
// print (or the arrow keys) steps back/forward through the sequence actually tossed: forward replays the
// history before generating more, back clamps at the first print shown. This is presentation state only:
// each client shuffles its own heap, and nothing is saved or synchronised.
const GALLERY_GAP = 1100, GALLERY_BROWSE_PAUSE = 4000, GALLERY_HISTORY_MAX = 200;
let gallery = null;
export function createGalleryOrder(random = Math.random) {
  let queue = [], shown = new Set(), first = true, started = false, last = null;
  let history = [], cursor = -1;
  const roll = () => Math.min(0.999999, Math.max(0, random()));
  const shuffled = (list) => {
    const bag = [...list];
    for (let i = bag.length - 1; i > 0; i--) {
      const j = Math.floor(roll() * (i + 1));
      [bag[i], bag[j]] = [bag[j], bag[i]];
    }
    if (bag.length > 1 && bag[0] === last) {
      const j = 1 + Math.floor(roll() * (bag.length - 1));
      [bag[0], bag[j]] = [bag[j], bag[0]];
    }
    return bag;
  };
  const generate = (photos) => {
    const present = new Set(photos);
    queue = queue.filter((photo) => present.has(photo));
    if (!started) {
      started = true;
      queue = [...photos];
    } else {
      const fresh = photos.filter((photo) => !shown.has(photo) && !queue.includes(photo));
      if (first) {
        queue.push(...fresh);
        queue.sort((a, b) => photos.indexOf(a) - photos.indexOf(b));
      } else {
        for (const photo of fresh) queue.splice(Math.floor(roll() * (queue.length + 1)), 0, photo);
      }
    }
    if (!queue.length) {
      first = false;
      shown = new Set();
      queue = shuffled(photos);
    }
    const photo = queue.shift();
    shown.add(photo);
    last = photo;
    return photo;
  };
  const advance = (list) => {
    const photos = [...new Set(list || [])];
    if (!photos.length) return null;
    // Browsed back earlier: replay the tossed sequence before generating more.
    while (cursor + 1 < history.length && !photos.includes(history[cursor + 1]))
      history.splice(cursor + 1, 1); // a removed photo drops out of the replay too
    if (cursor + 1 < history.length) {
      last = history[++cursor];
      return last;
    }
    const photo = generate(photos);
    if (photo) {
      history.push(photo);
      if (history.length > GALLERY_HISTORY_MAX) history.splice(0, history.length - GALLERY_HISTORY_MAX);
      cursor = history.length - 1;
    }
    return photo;
  };
  // Step through the tossed sequence: -1 is the previous print (clamped at
  // the first one shown, returning null), +1 is the next.
  advance.step = (list, dir) => {
    if (dir >= 0) return advance(list);
    const photos = [...new Set(list || [])];
    let i = cursor - 1;
    while (i >= 0 && !photos.includes(history[i])) i--;
    if (i < 0) return null;
    cursor = i;
    last = history[cursor];
    return last;
  };
  return advance;
}
export function startGallery(photos) {
  stopGallery();
  [...popups].forEach(hidePopup);
  gallery = { photos, order: createGalleryOrder(), nextAt: 0, edge: Math.floor(Math.random() * 4), width: innerWidth, height: innerHeight };
}
export function stopGallery() {
  if (!gallery) return;
  gallery = null;
  [...popups].forEach(hidePopup);
}
export function clearPhotos() {
  stopGallery();
  [...popups].forEach(hidePopup);
}

const place = (q, p) => {
  q.corner = p.corner; q.rect = p;
  if (p.scale !== q.scale) { q.scale = p.scale; q.el.style.width = `calc(min(45vw, 60vh) * ${p.scale * q.k})`; }
  const at = (x, y) => `translate(${x - (innerWidth - p.w - MARGIN)}px, ${y - MARGIN}px) rotate(2deg)`;
  if (q.entering) { // a new picture flies in from the screen edge closest to the spot it was given
    q.entering = false;
    const d = [p.x, innerWidth - p.x - p.w, p.y, innerHeight - p.y - p.h], k = d.indexOf(Math.min(...d));
    q.el.style.transition = 'none';
    q.el.style.transform = at(k === 0 ? -p.w - MARGIN : k === 1 ? innerWidth + MARGIN : p.x, k === 2 ? -p.h - MARGIN : k === 3 ? innerHeight + MARGIN : p.y);
    q.el.style.visibility = '';
    void q.el.offsetWidth;
    q.el.style.transition = '';
  }
  q.el.style.transform = at(p.x, p.y);
};

function placeHeap(q) {
  q.el.style.left = `${q.x * Math.max(0, innerWidth - q.el.offsetWidth)}px`;
  q.el.style.top = `${q.y * Math.max(0, innerHeight - q.el.offsetHeight)}px`;
}

// Toss one print onto the heap, flying in from the next screen edge.
function tossHeap(photo) {
  const q = showPhoto(photo, undefined, false, true);
  if (!q) return null;
  q.heap = true;
  q.born = performance.now();
  q.x = Math.random(); q.y = Math.random();
  q.el.style.width = 'min(62vw, 60vh)';
  q.el.style.right = 'auto';
  placeHeap(q);
  q.angle = Math.random() * 36 - 18;
  const angle = q.angle.toFixed(1);
  const edge = gallery.edge++ % 4;
  const dx = edge === 0 ? -innerWidth : edge === 1 ? innerWidth : 0;
  const dy = edge === 2 ? -innerHeight : edge === 3 ? innerHeight : 0;
  q.el.style.transition = 'none';
  q.el.style.transform = `translate(${dx}px, ${dy}px) rotate(${angle}deg)`;
  q.el.style.visibility = '';
  void q.el.offsetWidth;
  q.el.style.transition = 'transform .65s cubic-bezier(.2,.8,.25,1)';
  q.el.style.transform = `translate(0, 0) rotate(${angle}deg)`;
  return q;
}

// Browse the heap sequence: toss the previous/next print on top and hold the
// automatic tossing while the player is looking. Returns false with no gallery.
export function galleryStep(dir) {
  if (!gallery || typeof document === 'undefined') return false;
  const list = gallery.photos();
  if (!list.length) return false;
  const photo = gallery.order.step(list, dir);
  if (photo) tossHeap(photo); // previous clamps at the first print: no toss, but the touch is still browsing
  gallery.nextAt = performance.now() + GALLERY_BROWSE_PAUSE;
  return true;
}

// Which third of the topmost settled print is under a screen point: -1 left,
// +1 right, 0 centre or no print. Prints are rotated, so the point is
// un-rotated around the print's centre before comparing.
export function gallerySideAt(x, y) {
  if (!gallery) return 0;
  const now = performance.now();
  for (let i = popups.length - 1; i >= 0; i--) {
    const q = popups[i];
    if (!q.heap || now - (q.born || 0) < 650) continue; // still flying in: not where it will land
    const w = q.el.offsetWidth, h = q.el.offsetHeight;
    if (!w || !h) continue;
    const cx = parseFloat(q.el.style.left) + w / 2, cy = parseFloat(q.el.style.top) + h / 2;
    const rad = -(q.angle || 0) * Math.PI / 180;
    const dx = x - cx, dy = y - cy;
    const lx = dx * Math.cos(rad) - dy * Math.sin(rad) + w / 2;
    const ly = dx * Math.sin(rad) + dy * Math.cos(rad) + h / 2;
    if (lx < 0 || lx > w || ly < 0 || ly > h) continue;
    return lx < w / 3 ? -1 : lx > 2 * w / 3 ? 1 : 0;
  }
  return 0;
}

// Keeps the popups off the forklift, the visible touch controls and each other: each slides to a free screen corner and shrinks when none is free.
export function dodgePhoto() {
  if (typeof document === 'undefined' || (!popups.length && !gallery)) return;
  if (gallery) {
    if (gallery.width !== innerWidth || gallery.height !== innerHeight) {
      gallery.width = innerWidth; gallery.height = innerHeight;
      popups.forEach(placeHeap);
    }
    const now = performance.now();
    if (now < gallery.nextAt) return;
    const list = gallery.photos();
    if (!list.length) return;
    gallery.nextAt = now + GALLERY_GAP;
    tossHeap(gallery.order(list));
    return;
  }
  const c = document.getElementById('game')?.getBoundingClientRect() || { left: 0, top: 0 };
  const blocked = [...document.querySelectorAll('#touch button, #stick')].map((b) => b.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
  blocked.push(...hud.map((r) => ({ left: r.left + c.left, top: r.top + c.top, right: r.right + c.left, bottom: r.bottom + c.top })));
  const truck = spot && { x: spot.x + c.left, y: spot.y + c.top, r: spot.r };
  const placed = [];
  for (const q of popups) {
    const w = q.el.offsetWidth / q.scale, h = q.el.offsetHeight / q.scale; // already includes q.k
    const p = placePhoto({ vw: innerWidth, vh: innerHeight, w, h, corner: q.corner, blocked, avoid: placed, truck, scales: matchMedia('(pointer: coarse)').matches ? TOUCH_SCALES : PHOTO_SCALES });
    place(q, p);
    placed.push(p);
  }
}

// Shows a picture for `ms` (tapping it hides it, touch only, see style.css); showing the same picture again just keeps it up for another `ms`. Returns the popup.
// `old` marks a picture shown again (not just taken): drawn smaller and in sepia.
export function hidePhoto(photo) {
  const q = popups.find((o) => o.photo === photo);
  if (q) hidePopup(q);
}

export function showPhoto(photo, ms = SHOW_MS, old = false, heap = false) {
  if (typeof document === 'undefined') return null;
  if (gallery && !heap) return null;
  let q = heap ? null : popups.find((o) => o.photo === photo);
  if (!q) {
    if (popups.length >= (gallery ? GALLERY_MAX : MAX_POPUPS)) hidePopup(popups[0]);
    const el = document.createElement('canvas');
    el.className = heap ? 'photo heap-photo' : 'photo'; el.setAttribute('aria-hidden', 'true');
    el.width = W; el.height = H + stripHeight(photo); el.style.aspectRatio = `${el.width} / ${el.height}`;
    const ctx = el.getContext('2d');
    drawPhoto(ctx, photo);
    if (heap) { // browse affordance: touching either side steps through the heap sequence
      for (const [x, glyph] of [[30, '‹'], [W - 30, '›']]) {
        ctx.beginPath(); ctx.arc(x, H / 2, 21, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.fill();
        ctx.fillStyle = '#fff'; ctx.font = 'bold 34px sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(glyph, x, H / 2 - 2);
      }
    }
    el.style.visibility = 'hidden'; // until dodgePhoto has picked its spot
    document.body.append(el);
    q = { el, photo, sceneDrawn: photo.scene || null, scale: 1, k: gallery ? 1 : popupScale(old, matchMedia('(pointer: coarse)').matches), entering: true, corner: 0, timer: 0, fade: 0 };
    if (old) el.classList.add('old');
    el.style.width = `calc(min(45vw, 60vh) * ${q.k})`;
    if (!heap) el.addEventListener('pointerdown', () => hidePopup(q));
    popups.push(q);
  }
  if (heap) return q;
  if ((photo.scene || null) !== q.sceneDrawn) { // scene reattached after the card was drawn
    q.sceneDrawn = photo.scene || null;
    drawPhoto(q.el.getContext('2d'), photo);
  }
  clearTimeout(q.timer); clearTimeout(q.fade);
  q.el.classList.remove('fade');
  if (Number.isFinite(ms)) {
    q.fade = setTimeout(() => q.el.classList.add('fade'), ms - 400);
    q.timer = setTimeout(() => hidePopup(q), ms);
  }
  return q;
}
