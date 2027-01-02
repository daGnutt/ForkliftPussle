import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { BARREL_COLOR, COLORS, ZONE_COLORS, generateLevel, parseSeed, isReachable } from '../js/level.js';
import { pointRectDist, FORK_CLEARANCE, LEVEL_H, TINE_H, PALLET_DECK_H } from '../js/geom.js';
import { FL, toLocal, toWorld, maxSteerFor, truckColor, truckSegmentColor, truckAltSegmentColor, truckGhostColor } from '../js/forklift.js';
import { reverseLight, REV_RADIUS } from '../js/revlight.js';
import { serializeGame, deserializeGame, encodeState, decodeState, serializeEndless, deserializeEndless } from '../js/savestate.js';
import { chaseOrbit, lookYawDelta, toggleCabinView, cameraLook } from '../js/gl/camera.js';
import { chaseDrift, povCamera, overviewCamera, overviewFitScale, overviewRotation, overviewUp, chaseCamera, chaseDriverCamera, chaseCameraLook, syncedChaseDriverCamera, chaseRig, chaseTiles, chaseZoom, clearChaseTilt, groundFootprint, blendCameras, enterRotatedChase, springRotatedChase, advanceRotatedChase, CHASE_TILT } from '../js/gl/camera.js';
import { staticMeshes, dynamicMeshes, addRepairFilm, addRepairBeacon, wallCaps, ceilingClip, renderMode, CEILING_HIDE_Z, WALL_LIGHT_OCCLUDER_Z } from '../js/gl/scene.js';
import { createCameraSwoop } from '../js/gl/views.js';
import { addStack as addGLStack, addForks as addGLForks, addForklift as addGLForklift, addDriver, setBareForks, PAL, PALLET_COLOR, ROOF_LAMP_X, ROOF_LAMP_Z, TAIL_X, ROOF_GLYPHS, ROOF_NAV_STRENGTH, roofStrengthColor, CAB_DISPLAY } from '../js/gl/models.js';
import { tapeShapes, TAPE_FILL, REPAIR_MAST_H } from '../js/repair.js';
import { popupScale, placePhoto, drawPhoto, damageSpots, boxStatus, issues, stripHeight, scoreText, captionLines, createGalleryOrder } from '../js/photo.js';
import { projectPoint } from '../js/gl/mat.js';
import { photoCamera } from '../js/gl/photoview.js';
import { photoFraming } from '../js/photo-framing.js';
import { floorGrateDecal, setDecalsEnabled } from '../js/decals.js';
import { setThemeMode } from '../js/theme.js';
import { setShadowQuality, shadowConfig } from '../js/gl/shadow.js';
import { setVolume } from '../js/audio.js';
import { draw, drawResults, drawForkGauge, observerLayout, placeObserverCard, observerObstacles } from '../js/render.js';
import { honkers } from '../js/gl/overlay.js';
import { drawHintArrow, drawGpsDashboard, carriedGpsBounds, drawGpsStackArrow, gpsTargets, gpsArrowAngle, setRepairForce, roofGlyphs, setRepairTip, setSorterHint, navOrigin, navRouteInfo, altRouteInfo } from '../js/repairhint.js';
import { createDemo } from '../js/demo.js';
import { createHost } from '../js/net/host.js';
import { createGuest } from '../js/net/guest.js';
import { createPredictor } from '../js/net/predict.js';
import { applySnapshot, createInterpolator, snapshot } from '../js/net/protocol.js';
import { rectPoly, sat } from '../js/geom.js';
import { TRUCK_BONUS, lorryHonks, newEndless, stepEndless, endEndless, rampDecals, truckRoofs, numberRects, dockWaits, truckGeom, unloadRate, interval, endlessScore, animatedDoors } from '../js/endless.js';
import { newGame, bindTrucks, update, addTruck, removeTruck, truckView, isGhost, ghostBetween, forkUp, forkDown, carriedDrawH, liftedHf, truckPopScale, stackInZone, isParked, isFinished, score, maxScore, lostBreakdown, zoneWonky, zoneDone, zonePoints, zoneLabelPos, stackZ, wonkyStack, fallView } from '../js/game.js';
import { capturePhotoScene } from '../js/photo-scene.js';
import { addParticles, setParticlesEnabled, shouldSpawnSetdownDust, flareFlight } from '../js/gl/particles.js';
import { Mesh, parseColor } from '../js/gl/mesh.js';
import { areaMarkKey, BEACON_COLORS, BOT_KEYS, beaconState, botDrawPos, cleanBotShape, inspectorBotShape, coneBotShape, tapeBotShape, fixBotShape, sorterBotShape, tapeCorners, stepTapeCollisions, makeBot, makePhoto, stackSig } from '../js/bot.js';
import { addBotMeshes } from '../js/bot/render.js';
import { inspectorFlashlight, inspectorLampPose } from '../js/bot/inspector.js';
import { recordBoxFindings } from '../js/inspection-findings.js';
import { addBotShape } from '../js/bot/mesh.js';
import { addBotHatch, hatchDoorLift, botLane } from '../js/bot/common.js';
import { explodeBot, TILE_OPEN_SECS, TILE_SECS } from '../js/bot/recovery.js';
import { doorwayArrows, doorwayFrame } from '../js/doorways.js';
import { floorDecals } from '../js/decals.js';

import { NONE, pts, run, faceStack, flatWorld, driveUntil, settleFalling } from './common.js';

// Doorway arrows agree with right-hand travel and share existing floor decal clearance.
{
  for (const d of [{ x: 10, y: 6, w: 1, h: 3.6 }, { x: 6, y: 10, w: 3.6, h: 1 }]) {
    const g = newGame(1, 0);
    Object.assign(g, { w: 24, h: 18, walls: [], pillars: [], doors: [d], repair: null, sorterPads: [], zones: [], areas: [] });
    const frame = doorwayFrame(d), arrows = doorwayArrows(d);
    assert.equal(arrows.length, 2);
    const decals = floorDecals(g);
    for (const pts of arrows) {
      const across = pts.map(([x, y]) => frame.across({ x, y }));
      const tip = { x: pts[3][0], y: pts[3][1] }, tail = { x: pts[0][0], y: pts[0][1] };
      const direction = Math.sign(frame.along(tip) - frame.along(tail));
      assert.ok(across.every((n) => n * direction > 0), 'arrow points forward on its right-hand side');
      assert.ok(pts.every(([x, y]) => frame.along({ x, y }) * direction < -frame.depth / 2),
        'arrows appear only on the incoming side, pointing toward the doorway');
      assert.ok(decals.some((paint) => JSON.stringify(paint.pts) === JSON.stringify(pts)), 'arrows are included in floor paint');
    }
    assert.ok(decals.some(({ pts }) => pts.length === 4
      && pts.every(([x, y]) => Math.abs(frame.across({ x, y })) < 0.08)), 'dashed centerline is retained');
    setDecalsEnabled(true);
    const painted = staticMeshes(g, 'ov');
    setDecalsEnabled(false);
    const bare = staticMeshes(g, 'ov');
    assert.notEqual(painted, bare, 'decal toggle rebuilds static meshes');
    assert.ok(painted.trans.count > bare.trans.count, 'decal visibility switch hides the floor paint');
    setDecalsEnabled(true);
    const blocked = { ...g, walls: [{ x: 0, y: 0, w: 24, h: 18 }] };
    assert.ok(!floorDecals(blocked).some(({ pts }) => pts.length === 7), 'wall-blocked arrows are omitted');
    const reserved = { ...g, repair: { x: d.x + d.w / 2, y: d.y + d.h / 2 },
      sorterPads: [{ x: arrows[0][3][0], y: arrows[0][3][1] }] };
    assert.ok(!floorDecals(reserved).some(({ pts }) => JSON.stringify(pts) === JSON.stringify(arrows[0])), 'reserved pad paint stays clear');
  }
  assert.deepEqual(doorwayArrows({ x: 0, y: 0, w: 1, h: 1.2 }), [], 'narrow openings omit arrows');
}

// The gallery shows completion and both score lists without the score breakdown.
{
  const calls = [];
  const ctx = {
    setTransform() {}, clearRect: (...args) => calls.push(['clear', ...args]),
    save() {}, restore() {}, translate() {}, scale: (...args) => calls.push(['scale', ...args]),
    fillRect: (...args) => calls.push(['rect', ...args]),
    fillText: (...args) => calls.push(['text', ...args]),
  };
  for (const [daily, title] of [[false, 'Level complete!'], [true, 'Daily challenge complete!']]) {
    calls.length = 0;
    const view = { width: 320, height: 200, dpr: 1, gallery: true,
      localList: [{ name: 'Local', score: 42, time: 12 }],
      globalList: [{ name: 'World', points: 50, time: 10 }] };
    drawResults(ctx, { status: 'won', daily }, view);
    assert.deepEqual(calls[0], ['clear', 0, 0, 320, 200]);
    const texts = calls.filter(([kind]) => kind === 'text').map(([, text]) => text);
    assert.equal(texts[0], title);
    assert.ok(texts.includes('Local top 10') && texts.includes('Global top 10'));
    assert.ok(texts.some((text) => text.includes('Local 42')));
    assert.ok(texts.some((text) => text.includes('World 50')));
    assert.ok(!texts.some((text) => text.startsWith('Final score:')));
    assert.ok(calls.find(([kind]) => kind === 'scale')[1] < 1, 'short screens fit the complete lists');
  }
  calls.length = 0;
  drawResults(ctx, { status: 'won' }, { width: 320, height: 200, dpr: 1, gallery: 'entry' });
  assert.ok(!calls.some(([kind]) => kind === 'text'), 'the form alone displays scores during entry');
  calls.length = 0;
  drawResults(ctx, { status: 'won' }, { width: 320, height: 200, dpr: 1, gallery: 'photos', galleryHint: 'Press any key to continue' });
  const texts = calls.filter(([kind]) => kind === 'text').map(([, text]) => text);
  assert.deepEqual(texts, ['Press any key to continue'], 'photo-only phase hides both score lists');
  calls.length = 0;
  drawResults(ctx, { status: 'won' }, { width: 320, height: 200, dpr: 1, gallery: 'waiting' });
  assert.ok(calls.some(([kind, text]) => kind === 'text' && text === 'Waiting for the next round'));
  calls.length = 0;
  drawResults(ctx, { status: 'won' }, { width: 320, height: 200, dpr: 1, gallery: 'scores', localList: null, globalList: [] });
  assert.ok(!calls.some(([kind, text]) => kind === 'text' && text === 'Local top 10'), 'a party board does not fabricate a local leaderboard');
}

// Gallery repeats large photographs in an overlapping bounded heap, entering from all four edges.
{
  const source = readFileSync(new URL('../js/photo.js', import.meta.url), 'utf8')
    .replace(/^import .*;\n/gm, '').replace(/\bexport /g, '');
  const elements = [], transitions = [];
  let now = 0;
  const context = {
    innerWidth: 800, innerHeight: 600, BOX_H: 1, PAL: 0.1,
    performance: { now: () => now }, repairable: () => false, drawPhotoGl: () => null,
    matchMedia: () => ({ matches: false }), clearTimeout() {}, setTimeout() {},
    document: {
      body: { append: (el) => elements.push(el) },
      createElement: () => {
        const style = new Proxy({}, { set(obj, key, value) { if (key === 'transform') transitions.push(value); obj[key] = value; return true; } });
        const ctx = new Proxy({ measureText: () => ({ width: 100 }) }, { get: (obj, key) => obj[key] || (() => {}) });
        return {
          style, classList: { add() {}, remove() {} }, setAttribute() {}, addEventListener() {},
          getContext: () => ctx,
          get offsetWidth() { return Math.min(context.innerWidth * 0.62, context.innerHeight * 0.6); },
          get offsetHeight() { return this.offsetWidth; },
          remove() { elements.splice(elements.indexOf(this), 1); },
        };
      },
    },
  };
  runInNewContext(source, context);
  const photo = { layers: [1], pens: [], ok: true };
  context.startGallery(() => [photo]);
  for (let i = 0; i < 35; i++) { now = i * 1100; context.dodgePhoto(); }
  assert.equal(elements.length, 30, 'old prints are recycled rather than growing without bound');
  assert.ok(elements.every((el) => el.style.width === 'min(62vw, 60vh)'));
  const arrivals = transitions.filter((value) => !value.startsWith('translate(0, 0)'));
  for (const offset of ['-800px, 0px', '800px, 0px', '0px, -600px', '0px, 600px']) {
    assert.ok(arrivals.some((value) => value.includes(offset)), `photos enter from ${offset}`);
  }
  const angles = arrivals.map((value) => Number(value.match(/rotate\(([-.\d]+)deg\)/)[1]));
  assert.ok(angles.every((angle) => Math.abs(angle) <= 18), 'prints remain generally upright');
  assert.ok(new Set(angles).size > 1, 'prints have varied rotations');
  const oldLeft = elements.at(-1).style.left;
  context.innerWidth = 400;
  context.dodgePhoto();
  assert.notEqual(elements.at(-1).style.left, oldLeft, 'the heap repositions after a resize');
  context.stopGallery();
  assert.equal(elements.length, 0, 'leaving the gallery clears its prints');
  context.startGallery(() => []);
  context.dodgePhoto();
  assert.equal(elements.length, 0, 'an empty photo list does not block the gallery');
  context.stopGallery();
}

// Gallery order: first round in taken order, then shuffle bags with no immediate repeat across a boundary.
{
  const rolls = [0.9, 0.1, 0.6, 0.2, 0.8, 0.3, 0.7, 0.4, 0.5, 0.05, 0.95, 0.15];
  let roll = 0;
  const order = createGalleryOrder(() => rolls[roll++ % rolls.length]);
  const photos = ['a', 'b', 'c', 'd'];
  assert.deepEqual(photos.map(() => order(photos)), photos, 'first gallery round is chronological');
  let previous = null;
  for (let bag = 0; bag < 3; bag++) {
    const round = photos.map(() => order(photos));
    assert.deepEqual([...round].sort(), photos, 'each shuffle bag contains every photo once');
    assert.notEqual(round[0], bag ? previous.at(-1) : 'd', 'no immediate repeat across a bag boundary');
    previous = round;
  }

  const arriving = createGalleryOrder(() => 0);
  assert.equal(arriving(['a', 'b', 'c']), 'a');
  assert.deepEqual([arriving(['a', 'x', 'b', 'c']), arriving(['a', 'x', 'b', 'c']), arriving(['a', 'x', 'b', 'c'])],
    ['x', 'b', 'c'], 'a photo arriving during the first round joins in taken order');

  const joining = createGalleryOrder(() => 0.99);
  const initial = ['a', 'b', 'c'];
  assert.deepEqual(initial.map(() => joining(initial)), initial);
  const firstShuffled = joining(initial);
  const rest = [joining([...initial, 'x']), joining([...initial, 'x']), joining([...initial, 'x'])];
  assert.deepEqual([firstShuffled, ...rest].sort(), ['a', 'b', 'c', 'x'],
    'a photo arriving during a shuffle bag joins that bag exactly once');
  assert.notEqual(joining([...initial, 'x']), rest.at(-1), 'the next bag still avoids an immediate repeat');

  const shrinking = createGalleryOrder(() => 0);
  assert.equal(shrinking(['a', 'b', 'c']), 'a');
  assert.equal(shrinking(['a', 'c']), 'c', 'removed photos drop out of the queue');
  assert.equal(createGalleryOrder()([]), null, 'an empty gallery has no next photo');
  const single = createGalleryOrder(() => 0);
  assert.deepEqual([single(['only']), single(['only'])], ['only', 'only'], 'one photo necessarily repeats');

}

// Touch overview shows at least a quarter of the viewport outside each edge, including when rotated.
{
  const g = newGame(22);
  g.started = true;
  const rects = [], clips = [];
  const ctx = new Proxy({ canvas: { width: 844, height: 844 } }, {
    get: (t, k) => k in t ? t[k] : k === 'strokeRect' ? (...args) => {
      if (t.strokeStyle === '#f9a825') rects.push(args);
    } : k === 'rect' ? (...args) => clips.push(args)
      : k === 'measureText' ? (text) => ({ width: text.length * 7 })
      : k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {},
  });
  const previous = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class { getContext() { return ctx; } };
  try {
    for (const [width, height] of [[390, 844], [844, 390]]) {
      const camera = (touch, x, y = g.h / 2, degrees = 0) => {
        g.fl.x = x; g.fl.y = y; g.fl.a = 0;
        rects.length = 0; clips.length = 0;
        draw(ctx, g, { width, height, dpr: 1, touch, mode: 'overview', overviewYaw: overviewRotation(degrees) });
        const [left, top, w, h] = rects[0];
        const s = height >= width ? Math.min(Math.min(220, width - 40) / g.w, 110 / g.h)
          : touch ? Math.min(120 / g.w, 70 / g.h) : Math.min(180 / g.w, 140 / g.h);
        return { left: left / s, right: (left + w) / s, top: top / s, bottom: (top + h) / s, clip: clips[0] };
      };
      const outsideFraction = (bounds, degrees, axis, edge, direction) => {
        const [, , rw, rh] = bounds.clip;
        const cx = (bounds.left + bounds.right) / 2, cy = (bounds.top + bounds.bottom) / 2;
        const cam = overviewCamera(cx, cy, rh / 30, rw, rh, overviewUp(overviewRotation(degrees)));
        const point = (a, b) => projectPoint(cam.vp, a, b, 0, rw, rh);
        const a = axis === 'x' ? point(edge, cy - 1) : point(cx - 1, edge);
        const b = axis === 'x' ? point(edge, cy + 1) : point(cx + 1, edge);
        const outside = axis === 'x' ? point(edge + direction, cy) : point(cx, edge + direction);
        const line = p => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
        const sign = Math.sign(line(outside));
        const polygon = [[0, 0], [rw, 0], [rw, rh], [0, rh]];
        const clipped = [];
        for (let i = 0; i < polygon.length; i++) {
          const p = polygon[i], q = polygon[(i + 1) % polygon.length];
          const dp = sign * line(p), dq = sign * line(q);
          if (dp >= 0) clipped.push(p);
          if ((dp < 0) !== (dq < 0)) {
            const t = dp / (dp - dq);
            clipped.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
          }
        }
        const area = clipped.reduce((sum, p, i) => {
          const q = clipped[(i + 1) % clipped.length];
          return sum + p[0] * q[1] - q[0] * p[1];
        }, 0);
        return Math.abs(area) / (2 * rw * rh);
      };
      const left = camera(true, 0), right = camera(true, g.w);
      assert.ok(left.left < -1, `touch view extends beyond the left edge (${width}x${height}: ${JSON.stringify(left)})`);
      assert.ok(right.right > g.w + 1, 'touch view extends beyond the right edge');
      assert.ok(Math.abs(camera(false, 0).left) < 1e-8, 'desktop remains clamped at the left edge');
      assert.ok(Math.abs(camera(false, g.w).right - g.w) < 1e-8, 'desktop remains clamped at the right edge');
      assert.ok(camera(true, g.w / 2, 0).top < -1, 'touch view extends beyond the top edge');
      assert.ok(camera(true, g.w / 2, g.h).bottom > g.h + 1, 'touch view extends beyond the bottom edge');
      assert.ok(Math.abs(camera(false, g.w / 2, g.h).bottom - g.h) < 1e-8, 'desktop remains clamped at the bottom');
      assert.equal(camera(true, -100).left, camera(true, -200).left, 'touch camera still clamps beyond the edge');
      for (const degrees of [-45, -5, 0, 5, 45]) {
        for (const [axis, edge, direction, x, y] of [
          ['x', 0, -1, 0, g.h / 2], ['x', g.w, 1, g.w, g.h / 2],
          ['y', 0, -1, g.w / 2, 0], ['y', g.h, 1, g.w / 2, g.h],
        ]) {
          const fraction = outsideFraction(camera(true, x, y, degrees), degrees, axis, edge, direction);
          assert.ok(fraction >= 0.25, `${width}x${height}, ${degrees}°, ${axis}=${edge}: ${fraction}`);
        }
      }
    }
  } finally {
    if (previous === undefined) delete globalThis.OffscreenCanvas;
    else globalThis.OffscreenCanvas = previous;
  }
}

// Overview settings default to 5 degrees and control the actual camera direction.
{
  const overview = overviewCamera(5, 5, 15, 800, 600);
  const angle = Math.atan2(overview.pose.u[0], -overview.pose.u[1]);
  assert.ok(Math.abs(angle - 5 * Math.PI / 180) < 1e-9, 'overview defaults to 5 degrees');
  for (const degrees of [-45, 0, 45]) {
    const yaw = overviewRotation(String(degrees));
    const camera = overviewCamera(5, 5, 15, 800, 600, overviewUp(yaw));
    assert.ok(Math.abs(Math.atan2(camera.pose.u[0], -camera.pose.u[1]) - degrees * Math.PI / 180) < 1e-9);
  }
  assert.equal(overviewRotation('-90'), -Math.PI / 4);
  assert.equal(overviewRotation('90'), Math.PI / 4);
  for (const invalid of [null, '', 'not-a-number', 'Infinity']) assert.ok(Math.abs(overviewRotation(invalid) - angle) < 1e-9);
  const north = overviewCamera(5, 5, 15, 800, 600, [0, -1]);
  assert.ok(Math.abs(north.pose.u[0]) < 1e-9 && north.pose.u[1] < 0, 'explicit overview north remains north');
}

// Whole-map framing keeps all four floor corners, with space beyond each outer wall.
{
  const checkCorners = (mapW, mapH, w, h, yaw, tilesH, tilt) => {
    const cam = overviewCamera(mapW / 2, mapH / 2, tilesH, w, h, overviewUp(yaw), tilt);
    for (const x of [-0.2, mapW + 0.2]) for (const y of [-0.2, mapH + 0.2]) {
      const p = projectPoint(cam.vp, x, y, 0, w, h);
      assert.ok(p && p[0] > 0 && p[0] < w && p[1] > 0 && p[1] < h,
        `corner ${x},${y} outside ${w}x${h} at ${yaw}: ${p}`);
    }
  };
  for (const [mapW, mapH] of [[15, 11], [44, 31], [20, 40]]) {
    for (const [w, h] of [[1920, 1010], [800, 800], [400, 900]]) {
      for (const degrees of [-45, -5, 0, 5, 45]) for (const tilt of [0, 0.35]) {
        const yaw = overviewRotation(degrees), scale = overviewFitScale(mapW, mapH, w, h, yaw, tilt);
        checkCorners(mapW, mapH, w, h, yaw, h / scale, tilt);
      }
    }
  }
  const g = newGame(22);
  g.started = true;
  const view = { width: 2560, height: 1440, dpr: 1, mode: 'overview' };
  const ctx = new Proxy({ canvas: { width: view.width, height: view.height } }, {
    get: (t, k) => k in t ? t[k] : k === 'measureText' ? (text) => ({ width: text.length * 7 })
      : k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {},
  });
  draw(ctx, g, view);
  checkCorners(g.w, g.h, view.width - 40, view.height - 70, overviewRotation(null), view.ovTiles, 0.35);
}

// Zoomed minimap bounds and the compass follow the selected overview rotation.
{
  const g = newGame(22);
  g.started = true;
  const rects = [], compass = [];
  let atCompass = false;
  const ctx = new Proxy({ canvas: { width: 844, height: 390 } }, {
    get: (t, k) => k in t ? t[k] : k === 'strokeRect' ? (...args) => {
      if (t.strokeStyle === '#f9a825') rects.push(args);
    } : k === 'translate' ? (x, y) => { atCompass = x === 844 - 29 && y === 262; }
      : k === 'rotate' ? (angle) => { if (atCompass) { compass.push(angle); atCompass = false; } }
      : k === 'measureText' ? (text) => ({ width: text.length * 7 })
      : k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {},
  });
  const previous = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class { getContext() { return ctx; } };
  try {
    const sample = (degrees) => {
      rects.length = 0; compass.length = 0; atCompass = false;
      draw(ctx, g, { width: 844, height: 390, dpr: 1, mode: 'overview', zoom: 50, overviewYaw: overviewRotation(degrees) });
      return { bounds: rects[0], compass: compass[0] };
    };
    const north = sample(0), left = sample(-45), right = sample(45);
    assert.ok(left.bounds[2] > north.bounds[2] && left.bounds[3] > north.bounds[3], 'rotated view expands minimap bounds');
    assert.ok(Math.abs(left.bounds[2] - right.bounds[2]) < 1e-8 && Math.abs(left.bounds[3] - right.bounds[3]) < 1e-8);
    assert.equal(north.compass, undefined, 'north-up overview hides the compass');
    assert.ok(Math.abs(left.compass - Math.PI / 4) < 1e-8 && Math.abs(right.compass + Math.PI / 4) < 1e-8);
  } finally {
    if (previous === undefined) delete globalThis.OffscreenCanvas;
    else globalThis.OffscreenCanvas = previous;
  }
}

// Rotating the overview enters a temporary chase camera, with the selected orbit and automatic-return state.
{
  const view = { mode: 'overview', camP: [1, 2], chaseGoal: 3, snap: true };
  const fl = { x: 0, y: 0, a: 0, speed: 0 };
  enterRotatedChase(view, Math.PI / 4, fl);
  assert.equal(view.mode, 'chase');
  assert.equal(view.orbit.yaw, Math.PI / 4);
  assert.equal(view.orbit.tilt, CHASE_TILT);
  assert.equal(view.camP, null);
  assert.equal(view.chaseGoal, null);
  assert.equal(view.rotateReturn, true);
  assert.equal(view.rotateReturnProgress, 0);
  view.camP = [-4, -4];
  const target = () => toWorld(fl, (FL.tineX0 + FL.tineX1) / 2, 0);
  const before = target(), offset = [view.camP[0] - before.x, view.camP[1] - before.y];
  assert.equal(advanceRotatedChase(view, 1, fl), false);
  assert.equal(view.rotateReturnProgress, 0, 'the camera return pauses while the truck is stopped');
  fl.x = 1; fl.speed = 1; advanceRotatedChase(view, 1, fl);
  fl.y = 1; fl.a = Math.PI / 2; advanceRotatedChase(view, 1, fl);
  fl.y = 0.01; fl.speed = -1; advanceRotatedChase(view, 1, fl);
  assert.equal(view.rotateReturnProgress, 0, 'curves and reverse accumulate travel without starting the return early');
  const after = target();
  assert.ok(Math.abs(view.camP[0] - after.x - offset[0]) < 1e-9 &&
    Math.abs(view.camP[1] - after.y - offset[1]) < 1e-9, 'the camera stays at its chosen orbit around the tines');
  fl.y = 0; advanceRotatedChase(view, 1, fl);
  assert.equal(view.rotateReturnProgress, 0.2, 'the return begins after three tiles');
  fl.speed = 0; advanceRotatedChase(view, 1, fl);
  assert.equal(view.rotateReturnProgress, 0.2, 'the return pauses when stopped');
  fl.x = 2; fl.speed = 1;
  assert.equal(advanceRotatedChase(view, 4, fl), true);
  assert.equal(view.rotateReturnProgress, 1, 'the camera eventually reaches the overview');
}

// A new rotation reverses an in-progress return and restarts the travel allowance.
{
  const view = { mode: 'overview' };
  const fl = { x: 0, y: 0, a: 0, speed: 1 };
  enterRotatedChase(view, 0, fl);
  fl.x = 3; advanceRotatedChase(view, 3, fl);
  const before = view.rotateReturnProgress;
  springRotatedChase(view);
  assert.equal(view.rotateReturnProgress, before, 'rotation preserves the current blend');
  advanceRotatedChase(view, 0.1, fl);
  assert.ok(view.rotateReturnProgress > 0 && view.rotateReturnProgress < before, 'camera springs inward even while driving');
  fl.speed = 0; advanceRotatedChase(view, 2, fl);
  assert.equal(view.rotateReturnProgress, 0, 'camera reaches chase even while stopped');
  assert.equal(view.rotateReturnSpring, false);
  advanceRotatedChase(view, 1, fl);
  assert.equal(view.rotateReturnProgress, 0, 'return still pauses while stopped');
  fl.x = 5; fl.speed = 1; advanceRotatedChase(view, 1, fl);
  assert.equal(view.rotateReturnProgress, 0, 'a new rotation holds for three more tiles');
  fl.x = 6; advanceRotatedChase(view, 1, fl);
  assert.equal(view.rotateReturnProgress, 0.2, 'return resumes after the new travel allowance');
  const explicit = { mode: 'chase' };
  springRotatedChase(explicit);
  assert.equal(explicit.rotateReturnSpring, undefined, 'explicit chase mode is unaffected');
}

// Every bot's complete travel mesh fits below the hatch header and between its sides.
{
  const g = newGame(1), bot = { x: 0, y: 0, a: 0, show: 1, state: 'going-to-work' };
  g.hatch = { x: 0, y: 0, nx: 1, ny: 0, a: 0 };
  const parts = [];
  addBotHatch({ cuboid: (...args) => parts.push(args) }, g, 0);
  const halfWidth = 0.45, header = 1.56;
  // Roller door: steel slats and a yellow bottom bar that rises with lift,
  // slats bunching under the header.
  assert.ok(parts.some((a) => a[7] === '#c9cfd6') && parts.some((a) => a[7] === '#aeb5bd'), 'alternating steel slats');
  const barAt = (lift) => { const ps = []; addBotHatch({ cuboid: (...a) => ps.push(a) }, g, lift);
    return ps.find((a) => a[7] === '#f4c414'); };
  assert.equal(barAt(0)[5], 0, 'bottom bar on the floor when shut');
  assert.ok(barAt(1)[5] > 1.4 && barAt(1)[6] <= header, 'bottom bar rises to the header when open');
  // The yellow header stripe shares no plane with the header box, or the
  // overlapping faces z-fight in overview/chase views.
  const headerBox = parts.find((a) => a[7] === '#3b4048' && a[5] === header);
  const stripe = parts.find((a) => a[7] === '#e8c52e' && a[5] > header);
  assert.ok(stripe[3] > headerBox[3] + 0.01, 'stripe stands proud of the header front');
  assert.ok(stripe[6] > headerBox[6] + 0.005, 'stripe stands proud of the header top');
  // Lift derives from the bots using the hatch.
  for (const k of BOT_KEYS) if (g[k]) g[k].show = 0;
  g.extraCleaners = [];
  assert.equal(hatchDoorLift(g), 0, 'shut with nobody using it');
  g.bot.show = 0.225;
  assert.equal(hatchDoorLift(g), 0.5, 'door races ahead of the emerging bot');
  g.bot.show = 0.45;
  assert.equal(hatchDoorLift(g), 1, 'fully open before the bot is halfway out');
  Object.assign(g.bot, botLane(g.hatch), { show: 1, leaving: true });
  assert.equal(hatchDoorLift(g), 1, 'open while a bot is in the lane');
  Object.assign(g.bot, { x: 20, y: 20, leaving: false, planKey: null });
  assert.equal(hatchDoorLift(g), 0, 'shut once the bot is clear');
  for (const [kind, shape] of [
    ['cleaner', cleanBotShape(bot, g)],
    ['inspector', inspectorBotShape(bot, LEVEL_H - PAL, PAL)],
    ['cone bot', coneBotShape(bot)],
    ['tape bot', tapeBotShape(bot)],
    ['fix bot', fixBotShape(0)],
    ['sorter bot', sorterBotShape(bot, g)],
  ]) {
    const mesh = new Mesh();
    addBotShape(mesh, bot, g.hatch, shape);
    assert.ok(mesh.count > 0);
    for (let i = 0; i < mesh.n; i += 10) {
      assert.ok(Math.abs(mesh.a[i + 1]) < halfWidth, `${kind} clears both sides`);
      assert.ok(mesh.a[i + 2] < header, `${kind} clears the header`);
    }
  }
}

// Reused dynamic meshes keep their backing capacity but restore per-frame state.
{
  const mesh = new Mesh();
  mesh.alpha = 0.25;
  mesh.transform = { x: 1, y: 2, z: 3, scale: 0.5 };
  mesh.tilt = { x: 4, y: 5, z: 6, r: 0.2, c: 0.9, s: 0.1, dz: 0.3 };
  mesh.cuboid(1, 1, 0, 0.5, 0.5, 0, 1, '#ffffff');
  const capacity = mesh.a.length;
  mesh.reset();
  assert.equal(mesh.n, 0, 'reset clears the vertex count');
  assert.equal(mesh.alpha, 1, 'reset restores full opacity');
  assert.equal(mesh.transform, null, 'reset clears geometry transforms');
  assert.equal(mesh.tilt, undefined, 'reset clears tilt state');
  assert.equal(mesh.a.length, capacity, 'reset retains the backing Float32 capacity');
  mesh.cuboid(1, 1, 0, 0.5, 0.5, 0, 1, '#ffffff');
  assert.ok(mesh.count > 0, 'reset mesh remains usable');
}

// Scalar vertex and cuboid emission match the array-based implementation, including tilt and transform.
{
  const arrayMesh = new Mesh(), scalarMesh = new Mesh();
  Object.assign(arrayMesh, {
    alpha: 0.37,
    transform: { x: 3, y: -2, z: 1.5, scale: 0.73 },
    tilt: { x: 2, y: 1, z: 0.5, r: 0.31, c: 0.82, s: -0.19, dz: 0.27 },
  });
  Object.assign(scalarMesh, {
    alpha: 0.37,
    transform: { x: 3, y: -2, z: 1.5, scale: 0.73 },
    tilt: { x: 2, y: 1, z: 0.5, r: 0.31, c: 0.82, s: -0.19, dz: 0.27 },
  });
  const p = [4.2, -1.1, 2.3], n = [0.3, -0.4, 0.866], c = parseColor('#73a9cc');
  arrayMesh.vert(p, n, c);
  scalarMesh.vert3(p[0], p[1], p[2], n[0], n[1], n[2], c);
  assert.deepEqual(Array.from(scalarMesh.floats()), Array.from(arrayMesh.floats()), 'scalar vertex output matches array vertex output');

  const legacy = new Mesh();
  const parse = (color) => parseColor(color);
  const cvalue = parse('#4ca7b8');
  const co = Math.cos(0.43), si = Math.sin(0.43);
  const at = (u, v, z) => [5 + u * co - v * si, 6 + u * si + v * co, z];
  const corners = [[-0.8, -0.4], [0.8, -0.4], [0.8, 0.4], [-0.8, 0.4]];
  for (let i = 0; i < 4; i++) {
    const [u0, v0] = corners[i], [u1, v1] = corners[(i + 1) % 4];
    const du = u1 - u0, dv = v1 - v0, len = Math.hypot(du, dv);
    const nu = dv / len, nv = -du / len, n = [nu * co - nv * si, nu * si + nv * co, 0];
    legacy.quad(at(u0, v0, 0.2), at(u1, v1, 0.2), at(u1, v1, 1.1), at(u0, v0, 1.1), n, cvalue);
  }
  legacy.quad(at(-0.8, -0.4, 1.1), at(0.8, -0.4, 1.1), at(0.8, 0.4, 1.1), at(-0.8, 0.4, 1.1), [0, 0, 1], cvalue);
  legacy.quad(at(-0.8, -0.4, 0.2), at(0.8, -0.4, 0.2), at(0.8, 0.4, 0.2), at(-0.8, 0.4, 0.2), [0, 0, -1], cvalue);
  const scalar = new Mesh();
  scalar.cuboid(5, 6, 0.43, 0.8, 0.4, 0.2, 1.1, '#4ca7b8');
  assert.deepEqual(Array.from(scalar.floats()), Array.from(legacy.floats()), 'cuboid scalar output matches the previous quad implementation');
}

// Floor lids hinge open and close, emerging meshes rise vertically, and explosions draw while the bot is hidden.
{
  const g = newGame(1), hatch = g.hatch;
  g.hatch = null;
  g.inspector = null; g.coneBot = null; g.tapeBot = null; g.fixBot = null;
  g.bot.floorTile = { x: 6.5, y: 6.5, t: 0 };
  Object.assign(g.bot, { x: 6.5, y: 6.5, show: 0 });
  const top = (mesh) => {
    let z = -Infinity;
    for (let i = 2; i < mesh.n; i += 10) z = Math.max(z, mesh.a[i]);
    return z;
  };
  const heights = [];
  for (const t of [0, TILE_OPEN_SECS, TILE_SECS]) {
    g.bot.floorTile.t = t;
    const om = new Mesh(), tm = new Mesh();
    addBotMeshes(om, tm, g);
    assert.equal(om.tilt, undefined, 'lid tilt does not leak into bot or world meshes');
    assert.ok(om.a.subarray(0, om.n).every(Number.isFinite));
    heights.push(top(om));
  }
  assert.ok(heights[1] > 1.3 && heights[1] > heights[0] + 0.7, 'open lid stands up above the floor');
  assert.ok(Math.abs(heights[0] - heights[2]) < 1e-6, 'closed lid returns flat');
  g.hatch = hatch;
  const shape = { cuboids: [[0, 0, 0.2, 0.2, 0.1, 0.4, '#ffffff']] };
  const risen = [];
  for (const show of [0.25, 1]) {
    g.bot.show = show;
    const mesh = new Mesh();
    addBotShape(mesh, g.bot, g.hatch, shape);
    risen.push(top(mesh));
  }
  assert.ok(Math.abs(risen[1] - risen[0] - 1.2) < 1e-6, 'full-size bot rises from below the floor');
  explodeBot(g, g.bot);
  const om = new Mesh(), tm = new Mesh();
  addBotMeshes(om, tm, g);
  assert.equal(g.bot.show, 0);
  assert.ok(tm.count > 0, 'explosion smoke renders even while the replacement is hidden');
  assert.ok(om.a.subarray(0, om.n).every(Number.isFinite));
}

// Fresh skid marks are dynamic in all views, even when cosmetic decals are disabled.
{
  const g = newGame(1), fills = [];
  g.skidMarks = [{ id: 'skid:test', x: 7, y: 5, a: 0, left: 0.5 }];
  const ctx = new Proxy({ canvas: { width: 1200, height: 800 } }, {
    get: (t, k) => k in t ? t[k] : k === 'fill' ? () => fills.push(t.fillStyle)
      : k === 'measureText' ? (text) => ({ width: text.length * 7 })
        : k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {},
  });
  const previous = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class { getContext() { return ctx; } };
  setDecalsEnabled(false);
  try {
    const withMark = dynamicMeshes(g, 'ov', [10, 5]).trans.count;
    g.skidMarks = [];
    assert.equal(withMark - dynamicMeshes(g, 'ov', [10, 5]).trans.count, 6, 'GL emits a fresh quad only while the mark exists');
  } finally {
    setDecalsEnabled(true);
    if (previous === undefined) delete globalThis.OffscreenCanvas;
    else globalThis.OffscreenCanvas = previous;
  }
}

// Additional cleaners use the normal visible bot meshes.
{
  const g = newGame(1, 0), extra = makeBot(g);
  g.extraCleaners = [extra];
  const hidden = dynamicMeshes(g, 'ov', [10, 5]).opaque.count;
  Object.assign(extra, { x: 7, y: 5, show: 1, mode: 'out', enabled: true });
  assert.ok(dynamicMeshes(g, 'ov', [10, 5]).opaque.count > hidden, 'visible extra cleaner is drawn');
}

// Visible working bots cast a beacon glow in either theme or GL view; the graphics toggle turns it off.
{
  const g = newGame(1, 0), keys = BOT_KEYS;
  g.truck.gone = true; g.stacks = []; g.tapes = []; g.cones = [];
  for (const [i, key] of keys.entries()) g[key] = { x: 7 + i, y: 5, a: Math.PI / 2, show: 1, state: 'working' };
  try {
    for (const theme of ['light', 'dark']) {
      setThemeMode(theme);
      for (const mode of ['pov', 'ov']) {
        assert.equal(dynamicMeshes(g, mode, [7, 5]).lights.length, keys.length, `${theme} ${mode}: one beacon light per bot`);
      }
    }
  } finally {
    setThemeMode('light');
  }
}

// Every bot alternates its beacon using the shared status colors in both views.
{
  const g = newGame(1, 0), keys = BOT_KEYS;
  g.stacks = []; g.tapes = []; g.cones = [];
  for (const key of keys) {
    for (const k of keys) g[k] = null;
    const b = g[key] = { x: 7, y: 5, a: 0, show: 1, path: [{ x: 8, y: 5 }], beacon: { mode: 'off', color: BEACON_COLORS.off } };
    for (const [state, clock, color, on] of [
      ['working', 0, BEACON_COLORS.work, true], ['working', 0.25, BEACON_COLORS.off, false],
      ['going-to-work', 0, BEACON_COLORS.work, true], ['right-of-way', 0, BEACON_COLORS.rightOfWay, true],
      ['right-of-way', 0.25, BEACON_COLORS.off, false], ['flee', 0, BEACON_COLORS.flee, true],
      ['flee', 0.25, BEACON_COLORS.off, false], ['loiter', 0, BEACON_COLORS.off, false],
    ]) {
      Object.assign(b, { state }); g.clock = clock;
      const active = state !== 'loiter';
      const expectedColor = active ? beaconState(b).color : color;
      const expectedOn = active || on;
      for (const mode of ['ov', 'pov']) {
        const mesh = dynamicMeshes(g, mode, [10, 5]).opaque, rgb = parseColor(expectedColor);
        let matches = 0, glowing = 0;
        for (let i = 0; i < mesh.n; i += 10) {
          if (Math.abs(mesh.a[i] - b.x) > 0.5 || Math.abs(mesh.a[i + 1] - b.y) > 0.5) continue;
          const emissive = mesh.a[i + 3] === 0 && mesh.a[i + 4] === 0 && mesh.a[i + 5] === 0;
          if (emissive && [BEACON_COLORS.work, BEACON_COLORS.rightOfWay, BEACON_COLORS.flee].some((c) =>
            parseColor(c).slice(0, 3).every((v, j) => Math.abs(mesh.a[i + 6 + j] - v) < 1e-6))) glowing++;
          if (emissive === expectedOn && rgb.slice(0, 3).every((c, j) => Math.abs(mesh.a[i + 6 + j] - c) < 1e-6)) matches++;
        }
        assert.ok(matches >= 36, `${key} ${mode}: ${state}, clock=${clock}, vertices=${matches}`);
        assert.equal(glowing, expectedOn ? 36 : 0, `${key} ${mode}: only the current beacon is emissive`);
      }
    }
  }
}

// Every bot has a flush lightbar matching its head and alternating both lenses and emitters.
{
  const bot = { x: 7, y: 5, a: 0.7, show: 1 }, g = { clock: 0 };
  const shapes = [
    [(phase) => cleanBotShape(bot, g, beaconState(bot), phase), 0.4, '#f2f2ee', '#f2f2ee'],
    [(phase) => inspectorBotShape(bot, LEVEL_H - PAL, PAL, beaconState(bot), phase), 0.45, '#f6f6f4', '#f6f6f4'],
    [(phase) => coneBotShape(bot, beaconState(bot), phase), 0.6, '#b53630', '#e4e6e2'],
    [(phase) => tapeBotShape(bot, beaconState(bot), phase), 1.35, '#e8eae6', '#e8eae6'],
    [(phase) => { g.clock = phase ? 0 : 0.25; return sorterBotShape(bot, g); }, 0.78, '#ef922b', '#ef922b'],
  ];
  for (const [shape, roof, body, roofColor] of shapes) {
    for (const state of ['working', 'right-of-way', 'flee', 'loiter']) {
      bot.state = state;
      for (const phase of [true, false]) {
        const model = shape(phase), parts = model.cuboids || model.parts;
        const housing = parts.find((p) => p[8] === 'beacon-housing');
        const head = parts.find((p) => p[5] === roof && p[6] === roofColor);
        const emitters = parts.filter((p) => p[8] === 'beacon-emitter');
        assert.deepEqual([housing[4], housing[6], housing[7]], [roof, body, false]);
        assert.equal(parts.filter((p) => p[8] === 'beacon-grille').length, 3);
        assert.equal(model.lenses.length, 2);
        assert.equal(emitters.length, 2);
        for (let i = 0; i < 2; i++) {
          const lens = model.lenses[i], emitter = emitters[i];
          const on = state !== 'loiter' && i === (phase ? 0 : 1);
          const color = on ? beaconState(bot).color : BEACON_COLORS.off;
          assert.deepEqual(emitter.slice(6, 8), [color, on]);
          assert.deepEqual(lens.slice(6, 8), [`${color}99`, on]);
          assert.equal(lens[4], roof);
          assert.ok(Math.abs(Math.abs(lens[1]) - lens[3] - housing[3]) < 1e-9);
          assert.ok(Math.abs(Math.abs(lens[1]) + lens[3] - head[3]) < 1e-9, 'lens reaches the head edge');
          assert.ok(emitter[2] < lens[2] && emitter[3] < lens[3]
            && emitter[4] > lens[4] && emitter[5] < lens[5]);
        }
      }
    }
  }
}

// Tracked bots render separate tread strips whose positions follow each track's phase.
{
  const bot = { x: 7, y: 5, a: 0, show: 1, trackLeft: 0, trackRight: 0 };
  const g = { clock: 0 };
  for (const shape of [
    () => cleanBotShape(bot, g),
    () => tapeBotShape(bot),
    () => fixBotShape(0, null, true, bot),
    () => fixBotShape(1, null, true, bot),
  ]) {
    const treads = () => {
      const model = shape();
      return (model.cuboids || model.parts).filter((part) => part[8] === 'track-tread');
    };
    bot.trackLeft = bot.trackRight = 0;
    const before = treads();
    assert.ok(before.some((p) => p[1] < 0) && before.some((p) => p[1] > 0), 'both tracks have visible treads');
    bot.trackLeft = 0.04;
    const after = treads();
    assert.notDeepEqual(after.filter((p) => p[1] < 0), before.filter((p) => p[1] < 0), 'left treads move');
    assert.deepEqual(after.filter((p) => p[1] > 0), before.filter((p) => p[1] > 0), 'right treads stay fixed');
  }
  const world = newGame(1, 0);
  for (const key of BOT_KEYS) world[key] = null;
  for (const [key, top] of [['bot', 0.12], ['tapeBot', 0.18], ['fixBot', 0.22]]) {
    const b = world[key] = { x: 7, y: 5, a: 0, show: 1, unfold: 0, trackLeft: 0, trackRight: 0 };
    const leftVertices = () => {
      const mesh = new Mesh();
      addBotMeshes(mesh, new Mesh(), world);
      const rgb = parseColor('#555b5b'), xs = [];
      for (let i = 0; i < mesh.n; i += 10) {
        if (mesh.a[i + 1] >= b.y || Math.abs(mesh.a[i + 2] - (top + 0.01)) > 1e-6) continue;
        if (Math.abs(mesh.a[i] - b.x) > 0.5 || Math.abs(mesh.a[i + 1] - b.y) > 0.5) continue;
        if (rgb.slice(0, 3).every((c, j) => Math.abs(mesh.a[i + 6 + j] - c) < 1e-6)) xs.push(mesh.a[i]);
      }
      return xs;
    };
    const before = leftVertices();
    b.trackLeft = 0.04;
    const after = leftVertices();
    assert.ok(before.length > 0, `${key} renders tread strips`);
    assert.notDeepEqual(after, before, `${key} renders the moving track phase`);
    world[key] = null;
  }
}

// The Fixer's legs clear every corner of the placed load while it pivots.
{
  for (const halfWidth of [0.5, 1]) for (const offset of [0, 0.3]) {
    for (let i = 0; i <= 20; i++) {
      const a = i * Math.PI / 40;
      const bot = { x: 8 + offset, y: 6, a, fixLeave: { x: 8, y: 6, a: 0, halfWidth } };
      const { vl } = fixBotShape(1, null, true, bot);
      const boxExtent = 0.5 * Math.abs(Math.sin(a)) + halfWidth * Math.abs(Math.cos(a));
      const sideOffset = offset * Math.abs(Math.sin(a));
      assert.ok(vl - 0.1 >= boxExtent + sideOffset - 1e-9, 'the inner legs clear the load');
    }
  }
}

// Repair bot lightbar is flush with the head and alternates its translucent lenses and emitters.
{
  const close = (a, b) => Math.abs(a - b) < 1e-9;
  for (const unfold of [0, 0.5, 1]) {
    for (const state of ['working', 'right-of-way', 'flee', 'loiter']) {
      for (const phase of [true, false]) {
        const beacon = beaconState({ state });
        const { h, vl, parts, lenses } = fixBotShape(unfold, beacon, phase);
        const housing = parts.find((p) => p[8] === 'beacon-housing');
        const grille = parts.filter((p) => p[8] === 'beacon-grille');
        const emitters = parts.filter((p) => p[8] === 'beacon-emitter');
        assert.equal(housing[6], '#e4e7e3');
        assert.equal(housing[7], false);
        assert.ok(close(housing[4], h - 0.05), 'lightbar rests directly on the head');
        assert.equal(grille.length, 3);
        assert.ok(grille.every((p) => !p[7] && close(p[0] - p[2], housing[0] + housing[2])
          && p[4] > housing[4] && p[5] < housing[5]), 'dark grille slots sit on the front');
        assert.equal(lenses.length, 2);
        assert.equal(emitters.length, 2);
        for (let i = 0; i < 2; i++) {
          const lens = lenses[i], emitter = emitters[i], on = state !== 'loiter' && i === (phase ? 0 : 1);
          assert.ok(close(lens[2], housing[2]) && close(lens[4], housing[4]) && close(lens[5], housing[5]));
          assert.ok(close(Math.abs(lens[1]) - lens[3], housing[3]), 'segments meet without gaps');
          assert.ok(close(Math.abs(lens[1]) + lens[3], vl + 0.1), 'lens reaches the head edge at every unfold position');
          assert.ok(close(housing[3], (0.14 + (0.42 - 0.14) * unfold) * 0.2), 'center housing keeps its width');
          assert.ok(close(emitter[1], lens[1]) && emitter[2] < lens[2] && emitter[3] < lens[3]
            && emitter[4] > lens[4] && emitter[5] < lens[5], 'emitter is inside the lens');
          const color = on ? beacon.color : BEACON_COLORS.off;
          assert.deepEqual(emitter.slice(6, 8), [color, on]);
          assert.deepEqual(lens.slice(6, 8), [`${color}99`, on]);
          assert.ok(parseColor(lens[6])[3] > 0 && parseColor(lens[6])[3] < 1);
        }
      }
    }
  }
  const g = newGame(1, 0);
  g.stacks = []; g.tapes = []; g.cones = [];
  for (const key of BOT_KEYS) g[key] = null;
  for (const key of BOT_KEYS) {
    const bot = g[key] = { x: 7, y: 5, a: 0, show: 1, state: 'working', unfold: 1 };
    for (const [clock, side] of [[0, -1], [0.25, 1]]) {
      g.clock = clock;
      for (const mode of ['ov', 'pov']) {
        const mesh = dynamicMeshes(g, mode, [10, 5]).trans;
        const rgb = parseColor(BEACON_COLORS.work);
        let vertices = 0;
        for (let i = 0; i < mesh.n; i += 10) {
          if (mesh.a[i + 3] !== 0 || mesh.a[i + 4] !== 0 || mesh.a[i + 5] !== 0) continue;
          if (!rgb.slice(0, 3).every((c, j) => Math.abs(mesh.a[i + 6 + j] - c) < 1e-6)) continue;
          assert.ok(side * (mesh.a[i + 1] - bot.y) > 0, 'only the active side emits');
          assert.ok(Math.abs(mesh.a[i + 9] - 0.6) < 1e-6, 'lens is blended in the transparent pass');
          vertices++;
        }
        assert.equal(vertices, 36, `${key} ${mode}: one active lens is rendered`);
      }
    }
    g[key] = null;
  }
}

// FixBot's eyes and top-bar details stay cyan independently of its status beacon.
{
  const g = newGame(1, 0), cyan = '#78e5f4', rgb = parseColor(cyan);
  g.stacks = []; g.tapes = []; g.cones = [];
  for (const key of BOT_KEYS) g[key] = null;
  const b = g.fixBot = { x: 7, y: 5, a: 0, show: 1 };
  for (const unfold of [0, 0.5, 1]) {
    b.unfold = unfold;
    const shape = fixBotShape(unfold);
    const details = shape.parts.filter((part) => part[6] === cyan);
    assert.equal(details.length, 4, 'two eyes and two top-bar details');
    assert.ok(details.every((part) => part[7]), 'cyan details are emissive');
    const face = shape.parts.find((part) => part[6] === '#171c1e');
    const eyes = details.filter((part) => part[0] > 0);
    assert.ok(face, 'dark face panel exists');
    assert.equal(eyes.length, 2, 'eyes face forward');
    assert.ok(eyes.every((eye) => Math.abs(eye[1]) + eye[3] < face[3] && eye[4] > face[4] && eye[5] < face[5]
      && Math.abs(eye[0] - eye[2] - face[0] - face[2]) < 1e-9), 'eyes sit on the face panel');
    assert.equal(details.filter((part) => part[4] === shape.h - 0.05).length, 2, 'details sit on the top bar');
    for (const [state, clock] of [['working', 0], ['working', 0.25], ['flee', 0], ['loiter', 0]]) {
      b.state = state; g.clock = clock;
      for (const mode of ['ov', 'pov']) {
        const mesh = dynamicMeshes(g, mode, [10, 5]).opaque;
        let cyanVertices = 0;
        for (let i = 0; i < mesh.n; i += 10) {
          if (Math.abs(mesh.a[i] - b.x) > 0.5 || Math.abs(mesh.a[i + 1] - b.y) > 1) continue;
          if (mesh.a[i + 3] === 0 && mesh.a[i + 4] === 0 && mesh.a[i + 5] === 0
              && rgb.slice(0, 3).every((c, j) => Math.abs(mesh.a[i + 6 + j] - c) < 1e-6)) cyanVertices++;
        }
        assert.equal(cyanVertices, 144, `${mode}: cyan details persist at unfold=${unfold}, ${state}, clock=${clock}`);
      }
    }
  }
}

// Inspector scan geometry and the fix bot's tractor beam are generated by their bot modules.
{
  const g = newGame(1, 0);
  g.truck.gone = true; g.stacks = []; g.zones = []; g.tapes = []; g.cones = [];
  for (const key of BOT_KEYS) g[key] = null;
  g.inspector = { x: 7, y: 5, a: 0, show: 1, shooting: 0.4, aim: { x: 8, y: 5, h: 1 } };
  g.fixBot = { x: 7, y: 6, a: 0, show: 1, unfold: 1, beam: { x: 8, y: 6, z: 0.5 } };
  const active = dynamicMeshes(g, 'ov', [10, 5]);
  g.inspector.task = { type: 'zone-photo' };
  const areaPhoto = dynamicMeshes(g, 'ov', [10, 5]);
  assert.ok(active.opaque.count > areaPhoto.opaque.count, 'the zone photo suppresses the scanning laser');
  assert.ok(active.trans.count > areaPhoto.trans.count, 'the zone photo suppresses the scan sheet');
  assert.ok(inspectorFlashlight(g.inspector, g), 'the flashlight remains on during a zone photo');
  g.inspector.task = { type: 'inspect' };
  const stackPhoto = dynamicMeshes(g, 'ov', [10, 5]);
  assert.equal(stackPhoto.opaque.count, active.opaque.count, 'individual stack inspections keep the scanning laser');
  g.inspector.shooting = 0; g.fixBot.beam = null;
  const idle = dynamicMeshes(g, 'ov', [10, 5]);
  assert.ok(active.opaque.count > idle.opaque.count, 'inspector laser appears while scanning');
  assert.ok(active.trans.count > idle.trans.count, 'scan sheet and tractor beam appear while active');
}

// The articulated flashlight follows the scan target in both themes and views.
{
  const g = newGame(1, 0);
  g.truck.gone = true; g.stacks = []; g.zones = []; g.tapes = []; g.cones = [];
  for (const key of BOT_KEYS) g[key] = null;
  const b = g.inspector = { x: 7, y: 5, a: Math.PI / 3, show: 1, shooting: 0, aim: { x: 8.5, y: 6, h: 3 } };
  try {
    for (const theme of ['light', 'dark']) {
      setThemeMode(theme);
      for (const mode of ['ov', 'pov']) {
        assert.equal(dynamicMeshes(g, mode, [10, 5]).lights.length, 0);
        b.shooting = 0.01;
        const [light] = dynamicMeshes(g, mode, [10, 5]).lights;
        assert.ok(light && light.cone > 0, `${theme} ${mode}: a spotlight is present`);
        const targetDir = [b.aim.x - light.x, b.aim.y - light.y, b.aim.h * LEVEL_H / 2 - light.z];
        light.dir.forEach((v, i) => assert.ok(Math.abs(v - targetDir[i]) < 1e-9, 'the initial scan aims at the stack'));
        const shape = inspectorBotShape(b, LEVEL_H - PAL, PAL);
        assert.ok(shape.lamp.active && shape.links.length >= 3, 'the lamp has an illuminated articulated housing');
        assert.deepEqual([light.x, light.y, light.z], [shape.lamp.x, shape.lamp.y, shape.lamp.z], 'spotlight originates at the muzzle');
        const length = Math.hypot(...light.dir);
        light.dir.forEach((v, i) => assert.ok(Math.abs(v / length - shape.lamp.dir[i]) < 1e-9, 'the barrel points along the light'));
        b.shooting = 0;
        assert.equal(dynamicMeshes(g, mode, [10, 5]).lights.length, 0);
      }
    }
    b.shooting = 0.5; b.show = 0;
    assert.equal(dynamicMeshes(g, 'ov', [10, 5]).lights.length, 0, 'a hidden inspector casts no light');
    b.show = 1; b.lampPose = { yaw: -0.5, pitch: 0.2, vyaw: 0, vpitch: 0 };
    const pose = inspectorLampPose(b, g), light = inspectorFlashlight(b, g);
    const distance = Math.hypot(...light.dir);
    light.dir.forEach((v, i) => assert.ok(Math.abs(v / distance - pose.dir[i]) < 1e-9, 'the scan light follows the lagging barrel'));
    assert.ok(Math.abs(light.dir[1] / distance - (b.aim.y - light.y) / distance) > 0.1, 'the light does not snap to the target ahead of the barrel');
  } finally {
    setThemeMode('light');
  }
}

// Idle attention is visual-only, cycles nearby cargo and bots, and never selects a forklift.
{
  const g = newGame(1, 0);
  for (const key of BOT_KEYS) g[key] = null;
  const b = g.inspector = { x: 7, y: 5, a: 0, show: 1, state: 'loiter', shooting: 0 };
  g.stacks = [{ x: 9, y: 5, layers: [0, 0] }, { x: 20, y: 5, layers: [0] }];
  g.bot = { x: 7, y: 8, show: 1 };
  Object.assign(g.fl, { x: 7.5, y: 5 });
  g.clock = 1;
  const before = JSON.stringify(b);
  let pose = inspectorLampPose(b, g);
  assert.deepEqual(pose.target, { x: 9, y: 5, z: LEVEL_H }, 'idle light targets the nearby stack, not the forklift');
  assert.equal(inspectorFlashlight(b, g), null, 'idle attention does not illuminate the target');
  const shape = inspectorBotShape(b, LEVEL_H - PAL, PAL, null, true, g);
  assert.ok(!shape.lamp.active && shape.lamp.target, 'the unlit arm still points at the idle target');
  assert.ok(shape.cuboids.find((part) => part[8] === 'beacon-housing')[0] > 0, 'the beacon sits toward the front of the head');
  const cornerBot = { ...b, shooting: 1, aim: { x: b.x + 0.24, y: b.y - 0.2, h: 1 } };
  const cornerShape = inspectorBotShape(cornerBot, LEVEL_H - PAL, PAL);
  const joint = cornerShape.links[0][1], [rear, muzzle] = cornerShape.links[1];
  const distance = (a, c) => Math.hypot(...a.map((v, i) => v - c[i]));
  assert.ok(Math.abs(distance(joint, muzzle) - 2 * distance(joint, rear)) < 1e-9, 'the stalk joins two-thirds back from the muzzle');
  for (const [start, end, radius] of cornerShape.links.slice(1)) {
    for (const p of [start, end]) {
      assert.ok(Math.abs(p[0]) + radius <= 0.24 && Math.abs(p[1]) + radius <= 0.2,
        'the flashlight remains inside the head outline when aimed across it');
    }
  }
  g.clock = 4;
  pose = inspectorLampPose(b, g);
  assert.ok(Math.abs(pose.target.x - 7) < 1e-9 && Math.abs(pose.target.y - 8) < 1e-9 && pose.target.z === 0.35,
    'idle light turns toward another visible bot');
  g.clock = 3.3;
  pose = inspectorLampPose(b, g);
  assert.ok(pose.target.x > 7 && pose.target.x < 9, 'the arm transitions smoothly between targets');
  assert.equal(JSON.stringify(b), before, 'rendering does not modify bot state');
  g.bot.show = 0; g.stacks = [];
  assert.equal(inspectorFlashlight(b, g), null, 'the forklift and hidden bots do not attract the light');
  g.stacks = [{ x: 9, y: 5, layers: [0] }];
  b.state = 'going-to-work';
  assert.equal(inspectorFlashlight(b, g), null, 'idle attention stops when working or travelling');
  b.state = 'loiter'; b.task = { type: 'inspect' };
  assert.equal(inspectorFlashlight(b, g), null, 'an assigned job takes priority over idle attention');
}

// Tape-post beacons blink only close to live forklifts, including other players and parked trucks.
{
  const g = newGame(1, 0);
  g.stacks = []; g.cones = [];
  for (const key of BOT_KEYS) g[key] = null;
  const tape = { x: 7, y: 5, w: 2, h: 2, posts: [true, false, false, false], edges: [false, false, false, false] };
  g.tapes = [tape];
  const p = tapeCorners(tape)[0];
  const flashing = () => {
    const rgb = parseColor('#c7fbff'), mesh = dynamicMeshes(g, 'ov', [10, 5]).opaque;
    let gl = false;
    for (let i = 0; i < mesh.n; i += 10) if (rgb.slice(0, 3).every((c, j) => Math.abs(mesh.a[i + 6 + j] - c) < 1e-6)
      && mesh.a[i + 3] === 0 && mesh.a[i + 4] === 0 && mesh.a[i + 5] === 0) gl = true;
    return gl;
  };
  Object.assign(g.fl, { x: p.x + 10, y: p.y, a: 0, speed: 0 }); g.clock = 0;
  assert.equal(flashing(), false, 'distant truck does not activate a post');
  g.fl.x = p.x + 2;
  assert.equal(flashing(), true, 'nearby parked forklift activates the post');
  g.clock = 0.25;
  assert.equal(flashing(), false, 'nearby beacon has an off phase');
  g.clock = 0.5;
  assert.equal(flashing(), true, 'nearby beacon flashes again');
  g.fl.x = p.x + 10;
  assert.equal(flashing(), false, 'beacon stops when the truck leaves');
  const t = g.trucks[addTruck(g, 'Other', 1)];
  Object.assign(t.fl, { x: p.x + 2, y: p.y, a: 0, speed: 0 });
  assert.equal(flashing(), true, 'other players activate posts too');
  t.gone = true;
  assert.equal(flashing(), false, 'departed trucks do not activate posts');
  g.fl.x = p.x + 2; tape.posts[0] = false;
  assert.equal(flashing(), false, 'broken posts have no beacon');
}

// Cone and tape-post blink cycles start independently as forklifts enter their range.
{
  const g = newGame(1, 0);
  g.walls = []; g.pillars = []; g.stacks = [];
  for (const key of BOT_KEYS) g[key] = null;
  const points = [{ x: 6, y: 5 }, { x: 14, y: 5 }];
  g.cones = points.map((p, i) => ({ ...p, id: `blink-${i}`, a: 0 }));
  const tape = { x: 6, y: 5, w: 8, h: 1, postPoints: points, posts: [true, true, false, false], edges: [false, false, false, false] };
  g.tapes = [tape];
  const other = g.trucks[addTruck(g, 'Other', 1)];
  Object.assign(g.fl, { x: 6, y: 5, a: 0, speed: 0 });
  Object.assign(other.fl, { x: 24, y: 5, a: 0, speed: 0 });
  const lights = () => {
    const mesh = dynamicMeshes(g, 'ov', [10, 5]).opaque;
    return points.map((p) => ['#ffc45a', '#c7fbff'].map((color) => {
      const rgb = parseColor(color);
      for (let i = 0; i < mesh.n; i += 10) {
        if (Math.abs(mesh.a[i] - p.x) < 0.1 && Math.abs(mesh.a[i + 1] - p.y) < 0.1
          && rgb.slice(0, 3).every((v, j) => Math.abs(mesh.a[i + 6 + j] - v) < 1e-6)
          && mesh.a[i + 3] === 0 && mesh.a[i + 4] === 0 && mesh.a[i + 5] === 0) return true;
      }
      return false;
    }));
  };
  g.clock = 0.36;
  assert.deepEqual(lights(), [[true, true], [false, false]], 'nearby lights start on');
  g.clock = 0.62; other.fl.x = 14;
  assert.deepEqual(lights(), [[false, false], [true, true]], 'later arrivals start their own cycles');
  g.cones = structuredClone(g.cones); g.tapes = structuredClone(g.tapes);
  g.clock = 0.74;
  assert.deepEqual(lights(), [[false, false], [true, true]], 'replacement snapshot objects retain their cycles');
  g.clock = 0.88;
  assert.deepEqual(lights(), [[true, true], [false, false]], 'cycles keep their separate start times');
  g.fl.x = -4; g.clock = 1;
  assert.deepEqual(lights(), [[false, false], [false, false]], 'leaving proximity switches lights off');
  g.fl.x = 6; g.clock = 1.1;
  assert.deepEqual(lights(), [[true, true], [false, false]], 'returning restarts the cycle on');
  g.cones[0].tipped = true; g.tapes[0].posts[0] = false; g.clock = 1.2;
  assert.deepEqual(lights(), [[false, false], [true, true]], 'removed lights switch off');
  g.cones[0].tipped = false; g.tapes[0].posts[0] = true; g.clock = 1.21;
  assert.deepEqual(lights(), [[true, true], [true, true]], 'restored lights start fresh');
}

// Upright cone beacons share the posts' proximity trigger in all views and both themes.
{
  const g = newGame(1, 0), c = { x: 7, y: 5, a: 0, tipped: false, squished: false };
  g.walls = []; g.pillars = []; g.stacks = []; g.tapes = []; g.cones = [c];
  for (const key of BOT_KEYS) g[key] = null;
  const bright = parseColor('#ffc45a'), dim = parseColor('#ef941f');
  const check = (on, present = true) => {
    for (const mode of ['ov', 'pov']) {
      const mesh = dynamicMeshes(g, mode, [10, 5]).opaque;
      let glowing = false, lamp = false;
      for (let i = 0; i < mesh.n; i += 10) {
        if (Math.abs(mesh.a[i] - c.x) > 0.1 || Math.abs(mesh.a[i + 1] - c.y) > 0.1 || mesh.a[i + 2] < 0.27) continue;
        const matches = (rgb) => rgb.slice(0, 3).every((v, j) => Math.abs(mesh.a[i + 6 + j] - v) < 1e-6);
        if (matches(bright) || matches(dim)) lamp = true;
        if (matches(bright) && mesh.a[i + 3] === 0 && mesh.a[i + 4] === 0 && mesh.a[i + 5] === 0) glowing = true;
      }
      assert.equal(lamp, present, `${mode} draws a cap only on an upright cone`);
      assert.equal(glowing, on, `${mode} cone beacon follows proximity and blink phase`);
    }
  };
  try {
    for (const theme of ['light', 'dark']) {
      setThemeMode(theme);
      Object.assign(g.fl, { x: 17, y: 5, a: 0, speed: 0 }); g.clock = 0;
      check(false);
      g.fl.x = 9;
      check(true);
      g.clock = 0.25; check(false);
      g.clock = 0.5; check(true);
      c.tipped = true; check(false, false);
      c.tipped = false; c.squished = true; check(false, false);
      c.squished = false; check(true);
      c.x = 2; check(false);
      c.x = 7; g.fl.x = 17;
      const t = g.trucks[addTruck(g, 'Other', 1)];
      Object.assign(t.fl, { x: 9, y: 5, a: 0, speed: 0 });
      check(true);
      t.gone = true; check(false);
      g.cones = []; check(false, false);
      g.cones = [c];
    }
  } finally {
    setThemeMode('light');
  }
}

// Cone/tape markings and their bots render in WebGL views.
{
  const g = newGame(1, 0), area = g.areas[0], center = { x: area.x + area.w / 2, y: area.y + area.h / 2 };
  g.tapes = [{ key: areaMarkKey(area), color: area.color, x: area.x, y: area.y, w: area.w, h: area.h, sig: '', broken: true,
    posts: [true, true, true, true], edges: [true, false, true, true] }];
  g.cones = [{ id: 'render-cone', goalId: 'render-target', x: center.x, y: center.y, a: 0, tipped: false, squished: false }];
  g.coneBot.show = 1; g.tapeBot.show = 1;
  for (const mode of ['ov', 'pov']) {
    const meshes = dynamicMeshes(g, mode, [center.x, center.y]);
    assert.ok(meshes.opaque.count > 0 && meshes.trans.count > 0, `${mode} mesh includes bots, cone and tape`);
  }
}

// The new tall tracked bot, beacon posts and elevated tape are visible in WebGL.
{
  const g = newGame(1, 0), b = g.tapeBot;
  g.stacks = []; g.cones = []; g.bot = null; g.inspector = null; g.coneBot = null;
  Object.assign(b, { x: 7, y: 5, a: 0, show: 1 });
  g.tapes = [{ key: 'render', color: 0, x: 7, y: 4, w: 2, h: 2, sig: '', broken: true,
    posts: [true, true, true, true], edges: [true, false, false, false] }];
  const mesh = dynamicMeshes(g, 'pov', [10, 5]).opaque;
  for (const color of ['#e8eae6', '#78e5f4', '#e8be26', '#202327']) {
    const rgb = parseColor(color);
    let found = false;
    for (let i = 0; i < mesh.n; i += 10) if (rgb.slice(0, 3).every((c, j) => Math.abs(mesh.a[i + 6 + j] - c) < 1e-6)) { found = true; break; }
    assert.ok(found, `WebGL draws tape-bot or safety-marking colour ${color}`);
  }
}

// The tape bot's doors open only while it is drawing.
{
  const g = newGame(1, 0), b = g.tapeBot;
  g.stacks = []; g.cones = []; g.tapes = []; g.bot = null; g.inspector = null; g.coneBot = null;
  Object.assign(b, { x: 7, y: 5, a: 0, show: 1 });
  for (const [phase, scared, open] of [[null, false, false], ['start', false, false], ['post', false, false], ['draw', false, true], ['draw', true, false]]) {
    b.tapeJob = phase ? { phase } : null; b.state = scared ? 'flee' : 'working';
    const mesh = dynamicMeshes(g, 'pov', [4, 5]).opaque, rgb = parseColor('#d6d9d5');
    let widest = 0, found = false;
    for (let i = 0; i < mesh.n; i += 10) if (rgb.slice(0, 3).every((c, j) => Math.abs(mesh.a[i + 6 + j] - c) < 1e-6)) {
      found = true; widest = Math.max(widest, Math.abs(mesh.a[i + 1] - b.y));
    }
    assert.ok(found, 'WebGL draws doors');
    assert.equal(widest > 0.16, open, `WebGL doors: ${phase}, scared=${scared}`);
  }
}

// Cone bot's delivery-vehicle model appears in WebGL.
{
  const g = newGame(1, 0), b = g.coneBot;
  g.stacks = []; g.cones = []; g.tapes = []; g.bot = null; g.inspector = null; g.tapeBot = null;
  Object.assign(b, { x: 7, y: 5, a: 0, show: 1 });
  const mesh = dynamicMeshes(g, 'pov', [10, 5]).opaque;
  for (const color of ['#e3e5e2', '#b53630', '#172125', '#ffb768', BEACON_COLORS.off]) {
    const rgb = parseColor(color);
    let found = false;
    for (let i = 0; i < mesh.n; i += 10) {
      if (Math.abs(mesh.a[i] - b.x) < 1 && Math.abs(mesh.a[i + 1] - b.y) < 1 &&
          rgb.slice(0, 3).every((c, j) => Math.abs(mesh.a[i + 6 + j] - c) < 1e-6)) { found = true; break; }
    }
    assert.ok(found, `WebGL draws cone bot part ${color}`);
  }
}

// Cone bot doors open around cone handoffs and reveal the dark cargo bay.
{
  const g = newGame(1, 0), b = g.coneBot;
  g.stacks = []; g.cones = []; g.tapes = []; g.bot = null; g.inspector = null; g.tapeBot = null; g.fixBot = null;
  Object.assign(b, { x: 7, y: 5, a: Math.PI / 2, show: 1, state: 'working' });
  for (const [kind, phase, state, open] of [
    [null, null, 'working', false], ['spawn', 'aim', 'working', false],
    ['spawn', 'wait', 'working', true], ['spawn', 'free', 'working', true], ['spawn', 'leave', 'working', true],
    ['despawn', 'face', 'working', false], ['despawn', 'reverse', 'working', true], ['despawn', 'rest', 'working', true],
    ['despawn', 'reverse', 'flee', false],
  ]) {
    b.state = state; b.seq = kind ? { kind, phase, commit: 'cone' } : null;
    const shape = coneBotShape(b), doors = shape.cuboids.filter((p) => p[8]?.angleOffset !== undefined);
    assert.equal(doors.length, 2, 'two rear doors are part of the bot');
    assert.deepEqual(doors.map((p) => Math.abs(p[8].angleOffset)), [open ? Math.PI / 2 : 0, open ? Math.PI / 2 : 0], `${kind} ${phase}: door angle`);
    assert.ok(shape.cuboids.some((p) => p[6] === '#111317'), 'dark cargo bay remains behind the doors');
    for (const mode of ['ov', 'pov']) {
      const mesh = dynamicMeshes(g, mode, [4, 5]).opaque, rgb = parseColor('#111317'), white = parseColor('#e3e5e2');
      assert.ok(Array.from({ length: mesh.count }, (_, i) => i * 10).some((i) =>
        Math.abs(mesh.a[i] - b.x) < 1 && Math.abs(mesh.a[i + 1] - b.y) < 1
        && rgb.slice(0, 3).every((c, j) => Math.abs(mesh.a[i + 6 + j] - c) < 1e-6)), `${mode}: dark bay is rendered`);
      const rearDoor = Array.from({ length: mesh.count }, (_, i) => i * 10).some((i) =>
        Math.abs(mesh.a[i] - b.x) > 0.18 && Math.abs(mesh.a[i] - b.x) < 0.22
        && mesh.a[i + 1] < b.y - 0.45 && mesh.a[i + 1] > b.y - 0.55
        && white.slice(0, 3).every((c, j) => Math.abs(mesh.a[i + 6 + j] - c) < 1e-6));
      assert.equal(rearDoor, open, `${mode}: open doors extend behind the rotated bot`);
    }
  }
}

// Toppled boxes keep their drawing-only fall height in WebGL.
{
  const g = newGame(1);
  g.zones = []; g.hatch = null; g.bot = null; g.inspector = null; g.repair = null;
  Object.assign(g.fl, { x: 3, y: 3, a: 0, speed: 0 });
  g.stacks = [{ x: 10, y: 5, layers: [0], rots: [0], a: 0, offs: [{ x: 0, y: 0 }], pen: [{ crash: 0, sq: 0, deco: 0 }],
    fall: { t0: 0, dx: 0, dy: 0, dr: 0, z: 2, from: 0 } }];
  const tops = [];
  for (const clock of [0, 0.25, 0.5]) {
    g.clock = clock;
    const mesh = dynamicMeshes(g, 'pov', [8, 5]).opaque, zs = [];
    for (let i = 0; i < mesh.n; i += 10) {
      if (mesh.a[i] > 9 && mesh.a[i] < 11 && mesh.a[i + 1] > 4 && mesh.a[i + 1] < 6) zs.push(mesh.a[i + 2]);
    }
    const top = Math.max(...zs);
    tops.push(top);
  }
  assert.ok(tops[0] > tops[1] && tops[1] > tops[2], 'the box visibly descends before landing');
  assert.ok(Math.abs(tops[2] - 0.6) < 0.02, 'the landed box rests on the floor');
}

// GL shows the box at the right height before pickup, while carried, and after release.
{
  const g = newGame(1, 1, true);
  flatWorld(g);
  g.zones = []; g.hatch = null; g.bot = null; g.inspector = null; g.repair = null;
  g.stacks = [{ x: 10, y: 5, layers: [1, 0], a: 0 }];
  faceStack(g, 0);
  g.H = g.hy = g.hf = 1;
  const check = (height) => {
    const color = parseColor(COLORS[0]), mesh = dynamicMeshes(g, 'pov', [8, 5]).opaque, zs = [];
    for (let i = 0; i < mesh.n; i += 10) {
      if (color.slice(0, 3).every((c, j) => Math.abs(mesh.a[i + 6 + j] - c) < 1e-6)) zs.push(mesh.a[i + 2]);
    }
    const glTop = Math.max(...zs);
    assert.ok(Math.abs(glTop - (height + 1) * 0.6) < 1e-5, `GL box height ${glTop}`);
  };
  run(g, { forkUp: true }, 0.025);
  assert.equal(g.carried, null);
  check(1);
  run(g, { forkUp: true }, 0.4);
  assert.ok(g.carried);
  check(g.hf - FORK_CLEARANCE);
  run(g, {}, 0.05);
  run(g, { forkDown: true }, 0.1);
  run(g, {}, 1 / 120);
  assert.equal(g.carried, null);
  assert.ok(g.stacks[0].dropFrom != null);
  check(Math.max(1, g.hf - FORK_CLEARANCE));
}

// The pallet deck touches the tines when a box is carried in either mode.
{
  for (const hard of [false, true]) {
    const g = newGame(1, 1, hard);
    g.carried = [0]; g.carriedRots = [0]; g.carriedPen = [{}]; g.carriedOffs = [{ x: 0, y: 0 }];
    g.H = 1; g.hy = hard ? 1.5 : 1; g.hf = g.hy + FORK_CLEARANCE;
    const boxes = [], forks = [];
    addGLStack({ cuboid: (...p) => boxes.push(p) }, new Mesh(), 10, 5, [0], [0], carriedDrawH(g), [], 0, 0, [{}]);
    addGLForks({ cuboid: (...p) => forks.push(p) }, g, true);
    const deckBottom = boxes.find((p) => Math.abs(p[5] - (carriedDrawH(g) * LEVEL_H + PAL - PALLET_DECK_H)) < 1e-8)[5];
    assert.ok(Math.abs(deckBottom - forks[0][6]) < 1e-8, 'pallet deck meets the top of the tine');
    assert.ok(Math.abs(forks[0][6] - forks[0][5] - 0.05) < 1e-8, 'tines are half their former thickness');
    assert.ok(Math.abs(PAL - PALLET_DECK_H - 0.095) < 1e-8, 'pallet opening is half its former height');
    assert.ok(boxes.some((p) => Math.abs(p[5] - (carriedDrawH(g) * LEVEL_H + PAL)) < 1e-8 &&
      Math.abs(p[6] - ((carriedDrawH(g) + 1) * LEVEL_H)) < 1e-8), 'box grows down to the deck while its top stays at the same level');
  }
}

// Crumple decals follow a toppled box's tilt instead of being hidden with its upright pose.
{
  const m = new Mesh(), tm = new Mesh();
  addGLStack(m, tm, 0, 0, [0], [0], 0, [], 0, 0, [{ tip: 1, crash: 50, dent: { t: 0, c: [0, 0, 0, 0], s: [1, 1, 1, 1] } }]);
  assert.ok(tm.count > 0, 'toppled box crumple decals are rendered');
  assert.equal(m.tilt, null);
  assert.equal(tm.tilt, null);
}

// A box's crumple pattern travels with the box: the same pen draws identical dent shapes on the
// floor, on top of a stack, carried (a one-box stack at fork height) and in a photo snapshot,
// instead of morphing when its stack index changes. Old pens without dentSeed fall back stably.
{
  const pen = { crash: 25, deco: 2, dentSeed: 1234, dent: { t: 1, c: [0, 0, 1, 0], s: [0, 1, 0, 0] } };
  const dentXY = (layers, pens, level = 0) => {
    const tm = new Mesh();
    addGLStack(new Mesh(), tm, 0, 0, layers.map(() => 0), layers, level, [], 0, 0, pens);
    const pts = [];
    for (let i = 0; i < tm.n; i += 10)
      if (Math.abs(tm.a[i + 9] - 0.6) < 1e-6 && Math.abs(tm.a[i + 6] - 43 / 255) < 1e-6)
        pts.push([tm.a[i], tm.a[i + 1]]);
    return pts;
  };
  setDecalsEnabled(false);
  try {
    const floor = dentXY([0], [pen]);
    assert.ok(floor.length > 0, 'dent decals are drawn');
    assert.deepEqual(dentXY([1, 0], [{}, pen]), floor, 'stacking a dented box does not redraw its crumples');
    assert.deepEqual(dentXY([1, 1, 0], [{}, {}, pen]), floor, 'a higher stack index keeps the same crumples');
    assert.deepEqual(dentXY([0], [pen], 3), floor, 'carried at fork height keeps the same crumples');
    const photoPen = JSON.parse(JSON.stringify(pen)); // photo snapshots copy pens as plain data
    assert.deepEqual(dentXY([1, 0], [{}, photoPen]), floor, 'the photo copy keeps the same crumples');
    const legacy = { ...pen }; delete legacy.dentSeed;
    assert.deepEqual(dentXY([1, 0], [{}, legacy]), dentXY([0], [legacy]),
      'a pre-dentSeed pen still keeps its crumples across stack positions');
    assert.notDeepEqual(dentXY([0], [{ ...pen, dentSeed: 987 }]), floor,
      'a different dentSeed draws a different pattern');
  } finally { setDecalsEnabled(true); }
}

// Carriage parts must not expose overlapping faces in the same plane at any fork height.
{
  const g = newGame(1);
  Object.assign(g.fl, { x: 0, y: 0, a: 0 });
  for (const height of [0, 1, 5]) {
    g.hf = height;
    const boxes = [];
    addGLForks({ cuboid: (...p) => boxes.push(p) }, g);
    const bounds = boxes.map(([x, y, , hx, hy, z0, z1]) => [[x - hx, x + hx], [y - hy, y + hy], [z0, z1]]);
    for (let i = 0; i < bounds.length; i++) for (let j = 0; j < i; j++) {
      for (let axis = 0; axis < 3; axis++) for (const side of [0, 1]) {
        const a = bounds[i], b = bounds[j], u = (axis + 1) % 3, v = (axis + 2) % 3;
        const overlap = k => Math.min(a[k][1], b[k][1]) - Math.max(a[k][0], b[k][0]);
        assert.ok(Math.abs(a[axis][side] - b[axis][side]) > 1e-8 || overlap(u) <= 1e-8 || overlap(v) <= 1e-8,
          `fork height ${height}: parts ${i} and ${j} overlap on axis ${axis}`);
      }
    }
  }
}

// Barrel pallets retain the full-size footprint and leave room for the tines beneath the deck.
{
  const layers = [BARREL_COLOR, BARREL_COLOR], pen = [{ barrelPart: 'base' }, { barrelPart: 'top' }];
  const wood = [], drums = [], x = 6, y = 5;
  const mesh = { cuboid: (...args) => wood.push(args), cylinder: (...args) => drums.push(args), disc() {}, tri() {}, poly() {} };
  addGLStack(mesh, new Mesh(), x, y, [0, 0], layers, 0, [], 0, 0, pen);
  const maxX = Math.max(...wood.map(([cx, , , hx]) => cx + hx));
  const maxY = Math.max(...wood.map(([, cy, , , hy]) => cy + hy));
  assert.ok(Math.abs(maxX - x - 0.5) < 1e-8 && Math.abs(maxY - y - 0.5) < 1e-8);
  assert.ok(Math.abs(PAL - PALLET_DECK_H - TINE_H - FORK_CLEARANCE * LEVEL_H) < 1e-9, 'the slot has the intended free tine travel');
  assert.ok(wood.filter((p) => p[5] > 0).every((p) => p[5] > TINE_H), 'GL deck clears the full-height tine');
  assert.equal(drums[0][2], Math.max(...wood.map((p) => p[6])), 'the drum sits on the deck');
}

// The open-top tape strap stays aligned with the standard box tape when the box rotates.
{
  const bounds = (rot) => {
    const mesh = new Mesh();
    addGLStack(mesh, new Mesh(), 0, 0, [rot], [0], 0, [], 0, 0, [{ open: true }]);
    const strap = [];
    for (let i = 0; i < mesh.n; i += 10) {
      if (Math.abs(mesh.a[i + 6] - 245 / 255) < 1e-4 && Math.abs(mesh.a[i + 7] - 245 / 255) < 1e-4 && Math.abs(mesh.a[i + 8] - 245 / 255) < 1e-4) strap.push([mesh.a[i], mesh.a[i + 1]]);
    }
    const xs = strap.map(([x]) => x), ys = strap.map(([, y]) => y);
    return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  };
  const [wideX, wideY] = bounds(0), [tallX, tallY] = bounds(Math.PI / 2);
  assert.ok(wideY > wideX && tallX > tallY, 'the strap follows the same local axis as standard-box tape');
}

// Open-box top markings and repair tape sit above the raised strap at every rotation.
{
  for (const rot of [0, Math.PI / 2, 0.37]) {
    const mesh = new Mesh(), decals = new Mesh();
    addGLStack(mesh, decals, 0, 0, [rot], [0], 0, [], 0, 0, [{ open: true, tape: 2 }]);
    const strap = parseColor('#f5f5f5'), heights = [], overlays = [];
    for (let i = 0; i < mesh.n; i += 10)
      if (strap.slice(0, 3).every((v, j) => Math.abs(mesh.a[i + 6 + j] - v) < 1e-6)) heights.push(mesh.a[i + 2]);
    for (let i = 0; i < decals.n; i += 10)
      if (decals.a[i + 5] > 0.9) overlays.push(decals.a[i + 2]);
    assert.ok(heights.length && overlays.length && Math.min(...overlays) > Math.max(...heights),
      'top overlays clear the strap');
  }
}

// Open-top warning decals appear on the two fork-entry faces, not the blocked sides.
{
  const decals = new Mesh();
  addGLStack(new Mesh(), decals, 0, 0, [0], [0], 0, [], 0, 0, [{ open: true }]);
  let entryFaces = 0, blockedSideFaces = 0;
  for (let i = 0; i < decals.n; i += 30) {
    const tri = [0, 10, 20].map((j) => [decals.a[i + j], decals.a[i + j + 1], decals.a[i + j + 2]]);
    if (Math.max(...tri.map((p) => p[2])) >= 0.6) continue;
    const xs = tri.map((p) => p[0]), ys = tri.map((p) => p[1]);
    const sameX = Math.max(...xs) - Math.min(...xs) < 1e-4;
    const sameY = Math.max(...ys) - Math.min(...ys) < 1e-4;
    if (sameX && Math.abs(Math.abs(xs[0]) - 0.5) < 0.01) entryFaces++;
    if (sameY && Math.abs(Math.abs(ys[0]) - 0.5) < 0.01) blockedSideFaces++;
  }
  assert.ok(entryFaces > 0, 'warning decals remain on the fork-entry ends');
  assert.equal(blockedSideFaces, 0, 'no warning decals are on the runner-blocked sides');
}

// The observer join card floats over the full-size map without sacrificing readability.
{
  for (const [width, height] of [[1200, 800], [390, 844], [844, 390]]) {
    const withCard = observerLayout(width, height, 30, 20, true);
    const without = observerLayout(width, height, 30, 20, false);
    const a = withCard.area, c = withCard.card;
    assert.deepEqual(a, without.area, 'the card never reserves space or shrinks the map');
    assert.ok(c.w >= 180 && c.angle !== 0, 'card has a readable minimum width and photo tilt');
    const p = placeObserverCard(a, c, [[], [], [], []]);
    assert.ok(p.x >= a.x && p.y >= a.y && p.x + p.bw <= a.x + a.w && p.y + p.bh <= a.y + a.h, 'rotated corners fit inside the viewport');
  }
  assert.equal(observerLayout(240, 240, 30, 20, true).card.w, 180, 'even a tiny screen does not reduce the minimum size');
  const g = newGame(1);
  const withTruck = dynamicMeshes(g, 'ov', [0, 0]).opaque.count;
  removeTruck(g, 0);
  assert.ok(dynamicMeshes(g, 'ov', [0, 0]).opaque.count < withTruck, 'a removed host truck is not drawn in WebGL');
}

// Join cards can choose interior spots and dodge in forklift, box, drop-zone, bot order.
{
  const area = { x: 0, y: 0, w: 400, h: 100 }, card = { w: 100, h: 100, bw: 100, bh: 100 };
  const left = { left: 0, top: 0, right: 200, bottom: 100 }, right = { ...left, left: 200, right: 400 };
  for (let priority = 0; priority < 3; priority++) {
    const groups = [[], [], [], []];
    groups[priority] = [left]; groups[priority + 1] = [right];
    const p = placeObserverCard(area, card, groups);
    assert.ok(p.x >= 200, `priority ${priority} stays clear even when the next class must be covered`);
  }
  const crowded = [[{ ...left, right: 120 }, { ...right, left: 280 }], [], [], []];
  const p = placeObserverCard(area, card, crowded);
  assert.ok(p.x >= 120 && p.x + p.bw <= 280, 'not limited to screen corners');
  assert.deepEqual(placeObserverCard(area, card, crowded, p), p, 'a free position stays put instead of jittering');
  const moved = placeObserverCard(area, card, [[{ left: p.x, right: p.x + 100, top: 0, bottom: 100 }], [], [], []], p);
  assert.ok(moved.x + moved.bw <= p.x || moved.x >= p.x + 100, 'moving forklifts make the card relocate');
  const filled = placeObserverCard(area, card, [[{ ...left, right: 400 }], [], [], []], p);
  assert.equal(filled.w, card.w, 'a crowded map does not shrink the card');
}

// Observer obstacle bounds use every live forklift, individual boxes, wide zones and visible bots.
{
  const g = newGame(1);
  removeTruck(g, 0);
  addTruck(g, 'Guest', 1);
  g.stacks = [wonkyStack({ x: 5, y: 6, layers: [0], wide: true })];
  g.zones = [{ x: 10, y: 10, color: 5, count: 1, wide: true, hx: 0.6, hy: 1.1, a: Math.PI / 2 }];
  g.bot = { x: 14, y: 12, a: 0, show: 1 };
  g.inspector = { x: 16, y: 12, a: 0, show: 0 };
  const project = (x, y, z) => [x * 20 + z * 2, y * 20 - z * 3];
  const groups = observerObstacles(g, project);
  assert.deepEqual(groups.map((r) => r.length), [1, 1, 1, 1], 'gone host and hidden inspector do not obstruct placement');
  assert.ok(groups[1][0].bottom - groups[1][0].top > 50, 'wide box footprint is respected');
  assert.ok(groups[2][0].bottom - groups[2][0].top > 50, 'wide drop zone footprint is respected');
  assert.ok(groups[2][0].right - groups[2][0].left < 50, 'zone extents are already world-aligned, not rotated twice');
  const t = truckView(g, 1);
  t.carried = [0]; t.carriedRots = [0]; t.carriedOffs = [{ x: 0, y: 0 }]; t.carriedPen = [{}];
  assert.equal(observerObstacles(g, project)[1].length, 2, 'carried boxes are also protected');
  removeTruck(g, 1);
  assert.equal(observerObstacles(g, project)[0].length, 0, 'departed forklifts stop influencing the card');
}

// Simultaneous local cabin views do not restart or redirect the main camera's transition.
{
  const g = newGame(1), other = truckView(g, addTruck(g, 'Other', 1));
  Object.assign(other.fl, { x: 12, y: 8, a: 1 });
  const overview = overviewCamera(5, 5, 15, 800, 600);
  const chase = chaseCamera(g, 800, 600);
  const cabin = povCamera(other, 400, 600);
  const swoop = createCameraSwoop(), first = {}, second = {};
  assert.equal(swoop(overview, 'ov', 'main', 0), overview);
  assert.equal(swoop(cabin, 'pov', first, 0), cabin);
  assert.equal(swoop(overview, 'ov', 'main', 0.1), overview);
  const start = swoop(chase, 'chase', 'main', 0.2);
  assert.deepEqual(start.eye, overview.eye);
  assert.equal(swoop(cabin, 'pov', first, 0.3), cabin);
  const middle = swoop(chase, 'chase', 'main', 0.6);
  assert.notDeepEqual(middle.eye, overview.eye);
  assert.notDeepEqual(middle.eye, chase.eye);
  assert.equal(swoop(cabin, 'pov', second, 0.7), cabin);
  assert.equal(swoop(chase, 'chase', 'main', 1.1), chase);
  assert.equal(swoop(chase, 'chase', {}, 1.2), chase, 'a rejoined player has no stale transition');
}

// Local multiplayer renders independent keyboard and controller views alongside the shared overview.
{
  const g = newGame(1);
  addTruck(g, 'Other', 1);
  addTruck(g, 'Third', 2);
  const borders = [];
  const ctx = new Proxy({ canvas: { width: 1200, height: 800 } }, {
    get: (t, k) => k in t ? t[k] : k === 'measureText' ? (text) => ({ width: text.length * 7 })
      : k === 'strokeRect' ? (x, y) => borders.push({ color: t.strokeStyle, x, y, width: t.lineWidth })
      : k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {},
    set: (t, k, v) => { t[k] = v; return true; },
  });
  const previous = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class { getContext() { return ctx; } };
  try {
    const cameras = new Map([[1, { mode: 'cabin', look: { yaw: 0.5, pitch: 0.2 } }], [2, { mode: 'overview' }]]);
    const view = { width: 1200, height: 800, dpr: 1, shared: true, mode: 'overview', localCameras: cameras };
    draw(ctx, g, view);
    assert.equal(view.camG, undefined, 'shared overview does not create a chase rig');
    assert.deepEqual(borders.filter(b => b.width === 4), [{ color: truckColor(1).body, x: 602, y: 2, width: 4 }], 'overview players share one viewport');
    assert.equal(g.truck.cameraLook, null);
    assert.deepEqual(g.trucks[1].cameraLook, { yaw: 0.5, pitch: 0.2, autoHead: false });
    borders.length = 0;
    view.mode = 'cabin';
    view.look = { yaw: -0.4, pitch: 0.1 };
    draw(ctx, g, view);
    assert.equal(g.truck.cameraLook.autoHead, true, 'keyboard cabin looks into turns before manual look');
    assert.deepEqual(borders.filter(b => b.width === 4), [
      { color: truckColor(0).body, x: 2, y: 402, width: 4 },
      { color: truckColor(1).body, x: 602, y: 402, width: 4 },
    ], 'yellow and controller cabins have separate tiles');
    view.manualCab = true;
    draw(ctx, g, view);
    assert.equal(g.truck.cameraLook.autoHead, false, 'manual keyboard look is reflected in the shared driver pose');
    assert.equal(cameras.get(1).look.yaw, 0.5, 'keyboard camera does not alter the controller camera');
    view.mode = 'chase';
    cameras.get(2).mode = 'chase';
    view.chaseLook = { chase: true, forward: [1, 0, 0], right: [0, 1, 0] };
    cameras.get(2).chaseLook = { chase: true, forward: [0, 1, 0], right: [-1, 0, 0] };
    draw(ctx, g, view);
    assert.deepEqual(g.truck.cameraLook, view.chaseLook, 'keyboard chase pose is shared with local views');
    assert.deepEqual(g.trucks[2].cameraLook, cameras.get(2).chaseLook, 'each gamepad shares its own chase pose');
    assert.equal(view.camG, g, 'chase follows the keyboard truck even with local players');
    assert.ok(view.camP, 'chase camera position is updated');
    assert.equal(cameras.get(2).camG, truckView(g, 2), 'the other chase camera follows its own truck');
    assert.ok(cameras.get(2).camP, 'the other chase rig is independent');
    assert.equal(view.shared, true, 'personal rendering does not change the shared-view setting');
    addTruck(g, 'Fourth', 3);
    cameras.set(3, { mode: 'overview' });
    borders.length = 0;
    draw(ctx, g, view);
    assert.equal(borders.filter(b => b.width === 4).length, 3, 'a fourth player in overview shares the overview');
    cameras.get(3).mode = 'cabin';
    borders.length = 0;
    draw(ctx, g, view);
    assert.ok(borders.some(b => b.width === 4 && b.color === truckColor(0).body && b.x === 2 && b.y === 2)
      && borders.some(b => b.width === 4 && b.color === truckColor(3).body && b.x === 602 && b.y === 402), 'four personal views fill the quadrants');
    view.mode = 'overview';
    for (const camera of cameras.values()) camera.mode = 'overview';
    borders.length = 0;
    draw(ctx, g, view);
    assert.equal(borders.filter(b => b.width === 4).length, 0, 'all overview players use one viewport');
    assert.ok(g.trucks.every(t => t.cameraLook === null), 'leaving cabin clears all local poses');
    g.truck.cameraLook = { yaw: 1, pitch: 0.2, autoHead: false };
    draw(ctx, g, { ...view, shared: false, fullMap: true });
    assert.equal(g.truck.cameraLook.yaw, 1, 'observer rendering does not overwrite a player pose');
  } finally {
    if (previous === undefined) delete globalThis.OffscreenCanvas;
    else globalThis.OffscreenCanvas = previous;
  }
}

// Truck-portrait driver turn: live in overview, visual only (the synced
// cameraLook is read, never written), skipped in the subject's own cabin.
{
  const g = newGame(4, 0);
  Object.assign(g.fl, { x: 10, y: 6, a: 0, speed: 0, steer: 0 });
  g.truck.cameraLook = { yaw: 0, pitch: 0, autoHead: false };
  g.clock = 10;
  Object.assign(g.inspector, { x: 10, y: 10, a: -Math.PI / 2, show: 1, state: 'working', task: null });
  const eye = [10, 6];
  const plainOv = dynamicMeshes(g, 'ov', eye).opaque.floats();
  const plainPov = dynamicMeshes(g, 'pov', eye).opaque.floats();
  g.inspector.task = { type: 'truck-photo', key: 'truck-photo:0', truckId: 0,
    center: { x: 9.225, y: 6 }, goal: { x: 10, y: 10 }, photoScanStartedAt: 9 };
  const turnedOv = dynamicMeshes(g, 'ov', eye).opaque.floats();
  assert.notDeepEqual(turnedOv, plainOv, 'the driver turns toward the Inspector live');
  assert.deepEqual(g.truck.cameraLook, { yaw: 0, pitch: 0, autoHead: false },
    'the live turn does not overwrite the synced cameraLook');
  assert.deepEqual(dynamicMeshes(g, 'pov', eye).opaque.floats(), plainPov,
    "the subject's own cabin view skips the live turn");
  g.inspector.task = null;
  assert.deepEqual(dynamicMeshes(g, 'ov', eye).opaque.floats(), plainOv,
    'the turn releases with the task');
}

// Observer and desktop driving score bars stay visible in fullscreen.
{
  const g = newGame(1);
  g.started = true;
  const texts = [];
  const ctx = new Proxy({ canvas: { width: 1200, height: 800 } }, {
    get: (t, k) => k in t ? t[k] : k === 'fillText' ? (text, x, y) => texts.push({ text, x, y })
      : k === 'measureText' ? (text) => ({ width: text.length * 7 })
        : k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {},
    set: (t, k, v) => { t[k] = v; return true; },
  });
  const previous = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class { getContext() { return ctx; } };
  try {
    for (const [width, height, touch] of [[1200, 800, false], [390, 844, true], [844, 390, true]]) {
      texts.length = 0;
      draw(ctx, g, { width, height, touch, dpr: 1, fullMap: true, fullscreen: true });
      assert.ok(texts.some(({ text, y }) => text.includes('Zones ') && text.includes('Score ') && y === 23), 'observer score bar appears at the top');
    }
    texts.length = 0;
    const endless = newEndless(0, false);
    draw(ctx, endless, { width: 1200, height: 800, dpr: 1, fullMap: true, fullscreen: true });
    assert.ok(texts.some(({ text, y }) => text.startsWith('Endless ') && text.includes('Score ') && y === 23), 'endless score stays visible too');
    texts.length = 0;
    draw(ctx, g, { width: 1200, height: 800, dpr: 1, fullscreen: true });
    assert.ok(texts.some(({ text, y }) => text.includes('Zones ') && text.includes('Score ') && y === 25), 'desktop driving HUD stays full-size in fullscreen');
    assert.ok(texts.some(({ text }) => text.startsWith('Damage: ')), 'the full damage breakdown stays visible too');
  } finally {
    if (previous === undefined) delete globalThis.OffscreenCanvas;
    else globalThis.OffscreenCanvas = previous;
  }
}

// Portrait scores stay compact above the minimap, including fullscreen and endless runs.
{
  const g = newGame(1);
  g.started = true;
  g.stacks[0].pen[0].crash = 2;
  const texts = [], rects = [];
  const ctx = new Proxy({ canvas: { width: 390, height: 844 } }, {
    get: (t, k) => k in t ? t[k] : k === 'fillText' ? (text, x, y, maxWidth) => texts.push({ text, x, y, maxWidth })
      : k === 'rect' ? (...args) => rects.push(args)
        : k === 'measureText' ? (text) => ({ width: text.length * 7 })
          : k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {},
  });
  const previous = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class { getContext() { return ctx; } };
  try {
    for (const [width, height] of [[320, 568], [390, 844], [768, 1024], [600, 600]]) {
      for (const fullscreen of [false, true]) {
        texts.length = 0; rects.length = 0;
        const view = { width, height, dpr: 1, touch: true, fullscreen, zoom: 0.5 };
        draw(ctx, g, view);
        const status = texts.filter(({ x, maxWidth }) => x === 13 && maxWidth === width - 124);
        assert.equal(status.length, 4);
        assert.ok(status.some(({ text }) => text.includes('Zones ') && text.includes('Score ')));
        assert.ok(status.some(({ text }) => text === 'Repairable −2   Permanent −0'));
        assert.ok(status.some(({ text }) => text.startsWith('Placement −')));
        assert.ok(status.every(({ x, maxWidth }) => x + maxWidth < width - 98), 'scores clear the fork gauge');
        assert.ok(status.every(({ y }) => y < view.miniHit.y - 8), 'scores fit above the unchanged minimap');
        assert.equal(view.miniHit.y, 103);
        const field = rects.find(([x, , w]) => x === 20 && w === width - 40);
        assert.ok(field[1] > status.at(-1).y + 8, 'scores do not cover the overview');
      }
      texts.length = 0;
      const cabin = { width, height, dpr: 1, touch: true, mode: 'cabin', fullscreen: true };
      draw(ctx, g, cabin);
      const mirrors = texts.filter(({ text }) => text === 'REAR' || text === 'FRONT');
      assert.equal(mirrors.length, 2);
      for (const { x, y } of mirrors) {
        assert.ok(y > 100, 'portrait cabin mirrors stay below the score header');
        assert.ok(x - 6 > cabin.miniHit.x + cabin.miniHit.w, 'mirrors sit beside the minimap');
        assert.ok(x - 6 + width * 0.14 < width - 98, 'mirrors clear the fork gauge');
      }
      assert.ok(texts.some(({ text, y }) => text.includes('Score ') && y === 36), 'portrait cabin score stays visible');
    }
    texts.length = 0;
    const endless = newEndless(0, false);
    draw(ctx, endless, { width: 390, height: 844, dpr: 1, touch: true, fullscreen: true });
    assert.ok(texts.some(({ text, x }) => x === 13 && text.startsWith('Trucks ') && text.includes('Score ')));
    texts.length = 0;
    g.zones = [];
    draw(ctx, g, { width: 390, height: 844, dpr: 1, touch: true, fullscreen: true });
    assert.ok(texts.some(({ text, y }) => text.includes('return to parking') && y === 84), 'parking hint fits above the minimap too');
  } finally {
    if (previous === undefined) delete globalThis.OffscreenCanvas;
    else globalThis.OffscreenCanvas = previous;
  }
}

// The desktop overview and touch-landscape strip separate both kinds of damage from placement.
{
  const g = newGame(1);
  g.started = true;
  g.stacks[0].pen[0].crash = 2;
  const wide = wonkyStack({ x: 4, y: 4, layers: [0], wide: true });
  wide.pen[0].crash = 7;
  g.stacks.push(wide);
  const texts = [];
  const canvas = { width: 1200, height: 800 };
  const ctx = new Proxy({}, {
    get: (t, k) => k === 'canvas' ? canvas : k === 'fillText' ? (text) => texts.push(text)
      : k === 'measureText' ? (text) => ({ width: text.length * 7 })
        : k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {},
    set: () => true,
  });
  const previous = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class { getContext() { return ctx; } };
  try {
    draw(ctx, g, { width: 1200, height: 800, dpr: 1 });
    assert.ok(texts.includes('Damage: −2 repairable, −7 permanent'));
    assert.ok(texts.some((text) => text.startsWith('Placement −')));
    assert.ok(!texts.includes('Damage −2 (locked)'));

    texts.length = 0;
    draw(ctx, g, { width: 1200, height: 800, dpr: 1, touch: true });
    assert.ok(texts.includes('Damage −2 repairable, −7 permanent'));
    assert.ok(texts.some((text) => text.startsWith('Placement −')));
  } finally {
    if (previous === undefined) delete globalThis.OffscreenCanvas;
    else globalThis.OffscreenCanvas = previous;
  }
}

// Portrait touch banners reserve space above the overview without changing other layouts.
{
  const g = newGame(1);
  g.started = true;
  const rects = [];
  const ctx = new Proxy({ canvas: { width: 390, height: 844 } }, {
    get: (t, k) => k in t ? t[k] : k === 'rect' ? (...args) => rects.push(args)
      : k === 'measureText' ? (text) => ({ width: text.length * 7 })
        : k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {},
  });
  const overviewTop = (view) => {
    rects.length = 0;
    draw(ctx, g, { dpr: 1, zoom: 0.5, ...view });
    return rects.find(([x, , w]) => x === 20 && w === view.width - 40)?.[1];
  };
  const previous = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class { getContext() { return ctx; } };
  try {
    const portrait = { width: 390, height: 844, touch: true };
    assert.equal(overviewTop({ ...portrait, mode: 'overview', tutorialBottom: 270 }), 282);
    assert.ok(overviewTop(portrait) < 282, 'the field returns when the banner hides');
    assert.equal(overviewTop({ ...portrait, touch: false, tutorialBottom: 270 }), overviewTop({ ...portrait, touch: false }));
    const landscape = { width: 844, height: 390, touch: true };
    assert.equal(overviewTop({ ...landscape, tutorialBottom: 270 }), overviewTop(landscape));
    const portraitView = { dpr: 1, ...portrait, mode: 'overview', zoom: 0.5 };
    draw(ctx, g, portraitView);
    assert.ok(portraitView.miniHit, 'the portrait overview minimap has a touch hit target');
    const portraitCabinView = { dpr: 1, ...portrait, mode: 'cabin' };
    draw(ctx, g, portraitCabinView);
    assert.ok(portraitCabinView.miniHit, 'the portrait cabin minimap stays tappable to return');
  } finally {
    if (previous === undefined) delete globalThis.OffscreenCanvas;
    else globalThis.OffscreenCanvas = previous;
  }
}

// Minimap markers retain their geometry, contrast, and visibility through the public HUD renderer.
{
  const g = newGame(3);
  g.w = 20; g.h = 12;
  g.zones = []; g.stacks = []; g.pillars = []; g.repair = null;
  g.sorterPads = [];
  for (const key of BOT_KEYS) g[key] = null;
  g.extraCleaners = [];
  const records = [], saved = [];
  let transforms = [], path = [];
  const target = {
    canvas: { width: 1200, height: 800 },
    save() { saved.push({ transforms: transforms.slice(), fillStyle: this.fillStyle, strokeStyle: this.strokeStyle, lineWidth: this.lineWidth, globalAlpha: this.globalAlpha }); },
    restore() {
      const state = saved.pop();
      transforms = state.transforms;
      for (const key of ['fillStyle', 'strokeStyle', 'lineWidth', 'globalAlpha']) this[key] = state[key];
    },
    setTransform() { transforms = []; },
    translate(x, y) { transforms.push(['translate', x, y]); },
    rotate(a) { transforms.push(['rotate', a]); },
    beginPath() { path = []; },
    moveTo(...args) { path.push(['moveTo', ...args]); },
    lineTo(...args) { path.push(['lineTo', ...args]); },
    arc(...args) { path.push(['arc', ...args]); },
    fillRect(...args) { record('fillRect', args); },
    strokeRect(...args) { record('strokeRect', args); },
    fill() { record('fill', path.slice()); },
    stroke() { record('stroke', path.slice()); },
  };
  function record(kind, args) {
    if (!transforms.some(([op, x, y]) => op === 'translate' && x === 16 && y === 800 - 16 - Math.min(200, g.h * 320 / g.w))) return;
    records.push({ kind, args, transforms: transforms.slice(), color: kind.startsWith('stroke') ? target.strokeStyle : target.fillStyle, lineWidth: target.lineWidth });
  }
  const ctx = new Proxy(target, {
    get: (t, k) => k in t ? t[k] : k === 'measureText' ? (text) => ({ width: text.length * 7 })
      : k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {},
  });
  const render = () => {
    records.length = 0;
    draw(ctx, g, { width: 1200, height: 800, dpr: 1, mode: 'cabin' });
    assert.equal(saved.length, 0, 'marker drawing restores the Canvas state');
    return records;
  };
  const circles = (color) => records.filter((r) => r.kind === 'fill' && r.color === color && r.args[0]?.[0] === 'arc');
  try {
    for (const mode of ['light', 'dark']) {
      setThemeMode(mode);
      g.sorterPads = [{ x: 3, y: 3 }, { x: 6, y: 3 }];
      g.stacks = [{ x: 8, y: 6, layers: [BARREL_COLOR, BARREL_COLOR], pen: [{ barrelPart: 'base' }, { barrelPart: 'top' }] }];
      g.carried = [BARREL_COLOR, BARREL_COLOR];
      g.carriedPen = [{ barrelPart: 'base' }, { barrelPart: 'top' }];
      render();
      const crosses = records.filter((r) => r.kind === 'stroke' && r.color === '#fff' && r.args.length === 4);
      assert.equal(crosses.length, 2, `${mode}: every sorting spot has one plus`);
      assert.deepEqual(crosses[0].args, [['moveTo', 48 - 6.4, 48], ['lineTo', 48 + 6.4, 48], ['moveTo', 48, 48 - 6.4], ['lineTo', 48, 48 + 6.4]]);
      assert.equal(circles('#bfd5d8').length, 2, `${mode}: floor and carried barrels have bright circular markers`);
      assert.ok(circles('#bfd5d8').some((r) => r.args[0][1] === 128 && r.args[0][2] === 96));
      assert.equal(records.filter((r) => r.kind === 'stroke' && r.color === '#111' && r.args[0]?.[0] === 'arc').length, 2, 'both barrel markers have contrasting outlines');
      assert.ok(!records.some((r) => r.color === COLORS[BARREL_COLOR]), 'barrel markers do not use the dim world color');
    }
    g.sorterPads = undefined;
    g.carried = null;
    g.stacks = [{ x: 8, y: 6, layers: [0, 1], pen: [{}, { wide: true }], rots: [0, 0.7], offs: [{ x: 0, y: 0 }, { x: 0.25, y: -0.5 }] }];
    g.carried = [0];
    g.carriedPen = [{ wide: true }];
    g.carriedRots = [0.4];
    g.carriedOffs = [{ x: 0.3, y: -0.2 }];
    g.fl.a = 0.6;
    render();
    const wide = records.find((r) => r.kind === 'fillRect' && r.color === COLORS[1]);
    assert.deepEqual(wide.args, [-7.2, -14.4, 14.4, 28.8], 'wide top layer has a 1:2 footprint');
    assert.deepEqual(wide.transforms.slice(-2), [['translate', 8.25 * 16, 5.5 * 16], ['rotate', 0.7]], 'floor marker follows top-layer rotation and offset');
    const carried = records.find((r) => r.kind === 'fillRect' && r.color === COLORS[0]);
    assert.deepEqual(carried.args, wide.args, 'carried wide cargo uses the same footprint');
    const p = toWorld(g.fl, FL.carryX, 0);
    assert.deepEqual(carried.transforms.slice(-2), [['translate', (p.x + 0.3 * Math.cos(0.6) + 0.2 * Math.sin(0.6)) * 16, (p.y + 0.3 * Math.sin(0.6) - 0.2 * Math.cos(0.6)) * 16], ['rotate', 1]], 'carried marker uses world offsets and truck-relative rotation');
    assert.ok(records.some((r) => r.kind === 'strokeRect' && r.args[3] === 28.8), 'carried wide marker retains its outline');
    g.carried = null;
    g.stacks[0].a = 0.9;
    delete g.stacks[0].rots;
    render();
    assert.equal(records.find((r) => r.color === COLORS[1]).transforms.at(-1)[1], 0.9, 'missing layer rotation falls back to stack rotation');
    g.stacks[0].pen[1] = {};
    render();
    assert.deepEqual(records.find((r) => r.color === COLORS[1]).args, [128 - 7.2, 96 - 7.2, 14.4, 14.4], 'ordinary top layers remain square');
    g.stacks = [];
    BOT_KEYS.forEach((key, i) => { g[key] = { x: 2 + i, y: 4, show: 1 }; });
    g.extraCleaners = [{ x: 9, y: 4, show: 0.5 }, { x: 10, y: 4, show: 0 }];
    g.bot.show = 0;
    render();
    assert.equal(circles('#fff').length, BOT_KEYS.length, 'all visible bot types and extra cleaners are marked, but hidden bots are not');
    const emerging = botDrawPos(g.extraCleaners[0], g.hatch);
    assert.ok(circles('#fff').some((r) => r.args[0][1] === emerging.x * 16 && r.args[0][2] === emerging.y * 16), 'emerging/returning bot follows its drawn hatch-slide position');
    g.w = 320; g.h = 200;
    g.sorterPads = [{ x: 3, y: 3 }];
    g.stacks = [{ x: 8, y: 6, layers: [0], pen: [{ wide: true }] }];
    render();
    assert.deepEqual(records.find((r) => r.kind === 'fillRect' && r.color === COLORS[0]).args, [-1.5, -3, 3, 6], 'tiny maps retain a readable 1:2 wide marker');
    assert.ok(circles('#fff').every((r) => r.args[0][3] >= 1.5 && r.args[0][3] < 2), 'tiny bot dots remain visible and smaller than forklift arrows');
    assert.ok(records.some((r) => r.kind === 'stroke' && r.color === '#fff' && r.args[0]?.[1] === 0.5), 'tiny sorting plusses retain their minimum size');
  } finally {
    setThemeMode('auto');
  }
}

// A carried oil barrel makes its compatible minimap drop point alternate between visible highlight colours.
{
  const g = newGame(3), fills = [];
  g.w = 20; g.h = 12;
  const zone = { x: 8, y: 6, color: BARREL_COLOR, count: 1 };
  g.zones = [zone];
  g.stacks = [];
  g.carried = [BARREL_COLOR, BARREL_COLOR];
  g.carriedPen = [{ barrelPart: 'base' }, { barrelPart: 'top' }];
  const s = 16, rect = [(zone.x - 0.69) * s, (zone.y - 0.69) * s, 1.38 * s, 1.38 * s];
  const ctx = new Proxy({ canvas: { width: 1200, height: 800 } }, {
    get: (t, k) => k in t ? t[k] : k === 'fillRect' ? (...args) => fills.push({ args, color: t.fillStyle, alpha: t.globalAlpha })
      : k === 'measureText' ? (text) => ({ width: text.length * 7 })
        : k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {},
  });
  const drawAt = (clock) => {
    g.clock = clock;
    fills.length = 0;
    draw(ctx, g, { width: 1200, height: 800, dpr: 1, mode: 'cabin' });
    const fill = fills.find((f) => f.args.length === 4 && f.args.every((v, i) => Math.abs(v - rect[i]) < 0.001));
    assert.ok(fill, 'minimap contains the barrel drop point');
    return fill;
  };
  const first = drawAt(0), second = drawAt(0.25);
  assert.notEqual(first.color, second.color, 'the target alternates colours');
  assert.ok([first.color, second.color].every((color) => color !== ZONE_COLORS[BARREL_COLOR]), 'neither phase falls back to the dim barrel-zone colour');
  assert.equal(first.alpha, 1, 'the highlighted target is fully opaque');
  g.carried = [BARREL_COLOR, 0];
  const mixed = drawAt(0);
  assert.equal(mixed.color, ZONE_COLORS[BARREL_COLOR], 'mixed cargo does not show a target hint');
  assert.equal(mixed.alpha, 0.5, 'an unhinted open zone keeps its normal minimap opacity');
}

// The repair arrow's outline leaves its blue shaft visible in world and pixel units.
{
  for (const size of [0.5, 20]) {
    const points = [];
    let outline;
    const ctx = new Proxy({
      moveTo: (x, y) => points.push([x, y]),
      lineTo: (x, y) => points.push([x, y]),
      stroke() { outline = this.lineWidth; },
    }, { get: (t, k) => k in t ? t[k] : () => {} });
    drawHintArrow(ctx, 0, 0, 0, size, 0);
    const shaftWidth = Math.abs(points[3][1] - points[4][1]);
    assert.ok(outline > 0 && outline < shaftWidth, `outline must not cover the shaft at size ${size}`);
  }
}

// GPS markers share a virtual tail at the stack centre, just outside its outline.
{
  const arrows = [], labels = [], fills = [];
  let ctx;
  ctx = new Proxy({
    translate: (x, y) => arrows.push([x, y]),
    fillText: (text, x, y) => labels.push({ text, x, y }),
    fill: () => fills.push(ctx.fillStyle),
  }, {
    get: (target, key) => key in target ? target[key] : () => {},
    set: (target, key, value) => { target[key] = value; return true; },
  });
  const g = {
    status: 'play', clock: 0, hf: 2, fl: { x: 1, y: 5, a: 0 }, repair: { x: 10, y: 5 },
    carried: [1], carriedPen: [{ crash: 1 }], zones: [{ x: 10, y: 5, color: 1, count: 1 }], stacks: [],
    rooms: [], doors: [], carriedOffs: [{ x: 0.2, y: 0.3 }], truck: { liftedBy: -1, perchZ: 0 },
  };
  const bounds = carriedGpsBounds(g, (x, y, z) => [x * 10, (y - z) * 10, 1]);
  assert.equal((bounds.left + bounds.right) / 2, (g.fl.x + FL.carryX + 0.2) * 10,
    'the GPS origin follows the carried stack, not the truck');
  assert.ok(bounds.bottom < g.fl.y * 10, 'raised cargo moves the projected GPS bounds upward');
  const box = { left: 80, right: 120, top: 40, bottom: 60 }, target = [200, 50];
  drawGpsStackArrow(ctx, box, target, 10, 0, '#42a5f5');
  assert.deepEqual(arrows, [[127.5, 50]], 'the sorter arrow follows the ray from the stack centre');
  assert.deepEqual(labels, [], 'no wrench marker any more: the old repair arrow is gone');
  assert.deepEqual(fills, ['#42a5f5'], 'the stack-edge arrow is the blue sorter guidance');
  arrows.length = labels.length = fills.length = 0;
  // Damaged cargo no longer draws a dashboard repair arrow; repair guidance is the
  // roof/cabin alternative arrow. Only the sorter tutorial arrow remains here.
  drawGpsDashboard(ctx, g, 0, 0, 300, 200);
  assert.equal(arrows.length, 0, 'no dashboard repair arrow for damaged cargo');
  assert.equal('repair' in gpsTargets(g), false, 'repair navigation has no dashboard channel any more');
  assert.equal('zone' in gpsTargets(g), false, 'zone guidance lives on the roof/cabin displays, not the dashboard');
  setSorterHint({ x: 10, y: 5 });
  drawGpsDashboard(ctx, g, 0, 0, 300, 200);
  setSorterHint(null);
  assert.equal(arrows.length, 1, 'only the sorter route arrow is drawn on the dashboard');
  assert.deepEqual(fills, ['#42a5f5'], 'the dashboard sorter arrow is blue, with no wrench');
  assert.deepEqual(labels, [], 'no wrench on the dashboard either');
}

// GPS springs take the short angular arc, overshoot gently, and settle independently.
{
  const g = { clock: 0, fl: {} }, start = Math.PI - 0.1, target = -Math.PI + 0.1;
  assert.equal(gpsArrowAngle(g, 'repair', start), start, 'new arrows point at their first target');
  g.clock = 1 / 60;
  const first = gpsArrowAngle(g, 'repair', target);
  assert.ok(first > start && first < Math.PI + 0.1, 'target changes swing gradually across the angle seam');
  assert.equal(gpsArrowAngle(g, 'repair', target), first, 'drawing twice at the same clock does not advance the spring');
  assert.equal(gpsArrowAngle(g, 'zone', 0), 0, 'zone and repair arrows have independent poses');
  assert.equal(gpsArrowAngle({ clock: g.clock, fl: {} }, 'repair', 0), 0, 'another truck has an independent pose');
  let overshot = false, angle;
  for (let i = 2; i <= 120; i++) {
    g.clock = i / 60;
    angle = gpsArrowAngle(g, 'repair', target);
    overshot ||= angle > Math.PI + 0.1;
  }
  assert.ok(overshot, 'the underdamped spring has a visible overshoot');
  assert.ok(Math.abs(angle - (Math.PI + 0.1)) < 0.00001, 'the spring settles on the new target');
  const sample = (hz) => {
    const view = { clock: 0, fl: {} };
    gpsArrowAngle(view, 'repair', 0);
    let result;
    for (let i = 1; i <= hz / 2; i++) {
      view.clock = i / hz;
      result = gpsArrowAngle(view, 'repair', 1);
    }
    return result;
  };
  assert.ok(Math.abs(sample(30) - sample(120)) < 1e-10, 'spring response is independent of render cadence');
  g.clock = 0;
  assert.equal(gpsArrowAngle(g, 'repair', 0), 0, 'a reset clock resets the visual pose');
  g.clock = 5;
  assert.equal(gpsArrowAngle(g, 'repair', 1), 1, 'long-hidden arrows restart without stale motion');
}

// Projected markers and dashboard arrows both swing instead of snapping to a changed target.
{
  const angles = [], positions = [];
  const ctx = new Proxy({ rotate: (a) => angles.push(a), translate: (x, y) => positions.push([x, y]) },
    { get: (t, k) => k in t ? t[k] : () => {} });
  const g = { clock: 0, status: 'play', fl: { x: 0, y: 0, a: 0 }, carried: [1], carriedPen: [{ crash: 1 }],
    repair: { x: 10, y: 0 }, zones: [{ x: 10, y: 0, color: 1, count: 1 }], stacks: [], rooms: [], doors: [] };
  const bounds = { left: 80, right: 120, top: 40, bottom: 60 };
  setSorterHint({ x: 10, y: 0 });
  drawGpsStackArrow(ctx, bounds, [200, 50], 10, g.clock, COLORS[1], g);
  drawGpsDashboard(ctx, g, 0, 0, 300, 200);
  g.clock = 1 / 60;
  setSorterHint({ x: 0, y: 10 });
  drawGpsStackArrow(ctx, bounds, [100, 150], 10, g.clock, COLORS[1], g);
  drawGpsDashboard(ctx, g, 0, 0, 300, 200);
  setSorterHint(null);
  assert.ok(angles[2] > 0 && angles[2] < Math.PI / 2, 'the projected marker swings toward its new waypoint');
  assert.ok(positions[2][0] > bounds.right && positions[2][1] > 50, 'the marker position follows its sprung angle');
  assert.ok(angles[3] > -Math.PI / 2 && angles[3] < 0, 'the dashboard marker also swings gradually');
  assert.deepEqual(positions[3], positions[1], 'the dashboard marker does not move when its target changes');
}

// The dashboard tracks steering immediately, independently of head look, cargo height and viewport placement.
{
  const angles = [], positions = [], labels = [];
  const ctx = new Proxy({
    rotate: (a) => angles.push(a), translate: (x, y) => positions.push([x, y]),
    fillText: (text, x, y) => labels.push([text, x, y]),
  }, { get: (t, k) => k in t ? t[k] : () => {} });
  const g = { clock: 0, status: 'play', fl: { x: 0, y: 0, a: 0 }, truck: {},
    repair: { x: 10, y: 0 }, carried: [1], carriedPen: [{ crash: 1 }],
    zones: [{ x: 0, y: 10, color: 1, count: 1 }], stacks: [] };
  setSorterHint({ x: 10, y: 0 });
  const drawAt = (heading) => {
    angles.length = positions.length = labels.length = 0;
    g.fl.a = heading;
    drawGpsDashboard(ctx, g, 100, 50, 300, 200);
    return [...angles];
  };
  assert.deepEqual(drawAt(0), [-Math.PI / 2], 'ahead points up; only the sorter arrow shares the dashboard');
  const fixed = positions.map((p) => [...p]);
  g.clock = 1 / 60;
  // Bearings are measured from the body centre, so steering shifts them a hair off exact.
  assert.ok(Math.abs(drawAt(Math.PI / 2)[0] + Math.PI) < 0.01, 'steering is not delayed by the spring');
  assert.ok(Math.abs(drawAt(Math.PI)[0] + Math.PI * 1.5) < 0.01, 'a destination behind points down');
  assert.deepEqual(positions, fixed, 'steering never moves the dashboard slots');
  assert.deepEqual(labels, [], 'no wrench label on the dashboard');
  g.hf = 5;
  g.carriedOffs = [{ x: 20, y: 20 }];
  g.look = { yaw: Math.PI, pitch: 1 };
  assert.ok(Math.abs(drawAt(0)[0] + Math.PI / 2) < 0.01, 'looking around and raised or off-screen cargo do not affect the compass');
  assert.deepEqual(positions, fixed, 'slots remain inside the local viewport');
  assert.ok(positions.every(([x, y]) => x > 100 && x < 400 && y > 50 && y < 250));
  g.truck.gone = true;
  drawAt(0);
  assert.equal(angles.length, 0, 'removed trucks have no dashboard GPS');
  setSorterHint(null);
}

// The repair station blinks on the minimap only while its explanatory tip is visible.
{
  const g = newGame(1), fills = [];
  g.w = 20; g.h = 12;
  g.clock = 0.75;
  const rect = [(g.repair.x - 0.65) * 16, (g.repair.y - 0.65) * 16, 1.3 * 16, 1.3 * 16];
  const ctx = new Proxy({ canvas: { width: 1200, height: 800 } }, {
    get: (t, k) => k in t ? t[k] : k === 'fillRect' ? (...args) => fills.push({ args, color: t.fillStyle })
      : k === 'measureText' ? (text) => ({ width: text.length * 7 })
        : k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {},
  });
  const stationColor = () => {
    fills.length = 0;
    draw(ctx, g, { width: 1200, height: 800, dpr: 1, mode: 'cabin' });
    return fills.find((f) => f.args.length === 4 && f.args.every((v, i) => Math.abs(v - rect[i]) < 0.001))?.color;
  };
  setRepairTip(false);
  assert.equal(stationColor(), '#42a5f5', 'the route alone does not highlight the station');
  setRepairTip(true);
  assert.equal(stationColor(), '#fff', 'the visible tip highlights the station');
  setRepairTip(false);
}

// Set-down dust is suppressed when its landing point is inside any drop zone.
{
  const zones = [{ x: 5, y: 6, color: 3, count: 4, hx: 0.6, hy: 0.4 }];
  assert.equal(shouldSpawnSetdownDust({ x: 5, y: 6 }, zones), false, 'a zone suppresses dust regardless of its required contents');
  assert.equal(shouldSpawnSetdownDust({ x: 5.68, y: 6.45 }, zones), false, 'the enlarged zone suppresses dust in its added margin');
  assert.equal(shouldSpawnSetdownDust({ x: 5.69, y: 6 }, zones), false, 'the enlarged zone boundary counts as inside');
  assert.equal(shouldSpawnSetdownDust({ x: 5.70, y: 6 }, zones), true, 'a landing point outside the zone still gets dust even if the stack overlaps its edge');
  assert.equal(shouldSpawnSetdownDust({ x: 5, y: 6 }, []), true, 'without zones, dust is unchanged');
}

// The station mast and wrapping film are visual-only and follow the real station state.
{
  const g = newGame(1);
  const m = g.repair.mast;
  for (const mode of ['ov', 'pov']) {
    const mesh = staticMeshes(g, mode).opaque, red = parseColor('#ff2020'), heights = [];
    for (let i = 0; i < mesh.n; i += 10) if (red.slice(0, 3).every((v, j) => Math.abs(mesh.a[i + 6 + j] - v) < 1e-6)
      && mesh.a[i] >= m.x - 1e-5 && mesh.a[i] <= m.x + m.w + 1e-5 && mesh.a[i + 1] >= m.y - 1e-5 && mesh.a[i + 1] <= m.y + m.h + 1e-5) heights.push(mesh.a[i + 2]);
    assert.ok(heights.length && Math.abs(Math.max(...heights) - 1.5 * LEVEL_H) < 1e-6, `${mode} draws the short red mast`);
  }
  assert.equal(wallCaps({ walls: [m && { ...m, mast: true }] }, [0, 0, -1, REPAIR_MAST_H + 0.1]).count, 0, 'wall clipping does not add a floating mast cap');
  g.stacks = [wonkyStack({ x: g.repair.x, y: g.repair.y, layers: [0], a: 0 })];
  g.stacks[0].rots[0] = 0;
  g.repair.on = true;
  const first = new Mesh();
  addRepairFilm(first, g);
  assert.ok(first.count > 12, 'film and its texture render while the station runs');
  const film = Array.from({ length: 12 }, (_, i) => Array.from(first.a.slice(i * 10, i * 10 + 3)));
  assert.ok(film.some(([x, y]) => x >= m.x - 0.005 && x <= m.x + m.w + 0.005 && y >= m.y - 0.005 && y <= m.y + m.h + 0.005), 'film reaches the mast');
  assert.ok(film.some(([x, y]) => Math.abs(Math.abs(x - g.repair.x) - 0.5) < 1e-5 && Math.abs(Math.abs(y - g.repair.y) - 0.5) < 1e-5), 'film reaches a box corner');
  g.repair.ang = Math.PI / 8;
  const turned = new Mesh();
  addRepairFilm(turned, g);
  assert.notDeepEqual(Array.from(first.a.slice(120, 180)), Array.from(turned.a.slice(120, 180)), 'film texture moves with the turntable');
  for (const [dx, dy] of [[1.05, 0], [-1.05, 0], [0, 1.05], [0, -1.05]]) {
    g.repair.mast = { x: g.repair.x + dx - 0.18, y: g.repair.y + dy - 0.18, w: 0.36, h: 0.36 };
    const mast = g.repair.mast, nx = -Math.sign(dx), ny = -Math.sign(dy);
    const slot = [];
    for (const mode of ['ov', 'pov']) {
      const state = { ...g, walls: [{ ...mast, mast: true }] };
      const mesh = staticMeshes(state, mode).opaque, black = parseColor('#101317'), vertices = [];
      for (let i = 0; i < mesh.n; i += 10)
        if (black.slice(0, 3).every((v, j) => Math.abs(mesh.a[i + 6 + j] - v) < 1e-6))
          vertices.push(Array.from(mesh.a.slice(i, i + 3)));
      assert.equal(vertices.length, 6, `${mode} draws one black slot`);
      const cx = mast.x + mast.w / 2 + nx * 0.182, cy = mast.y + mast.h / 2 + ny * 0.182;
      assert.ok(vertices.every(([x, y]) => Math.abs((x - cx) * nx + (y - cy) * ny) < 1e-5), 'slot faces the turntable');
      assert.ok(Math.abs(Math.min(...vertices.map((p) => p[2])) - REPAIR_MAST_H * 0.45) < 1e-5);
      assert.ok(Math.abs(Math.max(...vertices.map((p) => p[2])) - (REPAIR_MAST_H - 0.02)) < 1e-5);
      slot.push([cx, cy]);
    }
    g.stacks[0].x += 0.15;
    g.stacks[0].y += 0.1;
    const shifted = [];
    addRepairFilm({ quad: (...args) => shifted.push(args) }, g);
    assert.ok(shifted.length);
    assert.ok(Math.hypot(shifted[0][0][0] - slot[0][0], shifted[0][0][1] - slot[0][1]) < 0.003, 'film starts at the slot even when the box is off-centre');
    g.stacks[0].x -= 0.15;
    g.stacks[0].y -= 0.1;
    let previous = null, changes = 0;
    for (let i = 0; i <= 2048; i++) {
      const angle = i * 2 * Math.PI / 2048, c = Math.cos(angle), s = Math.sin(angle), quads = [];
      g.stacks[0].rots[0] = angle;
      addRepairFilm({ quad: (...args) => quads.push(args) }, g);
      assert.ok(quads.length > 2);
      const start = quads[0][0], end = quads[1][1], vx = end[0] - start[0], vy = end[1] - start[1];
      const corners = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]
        .map(([x, y]) => [g.repair.x + x * c - y * s, g.repair.y + x * s + y * c]);
      const index = corners.findIndex(([x, y]) => Math.hypot(x - end[0], y - end[1]) < 1e-8);
      assert.notEqual(index, -1, 'film reaches a rotating box corner');
      assert.ok(corners.every(([x, y]) => vx * (y - end[1]) - vy * (x - end[0]) >= -1e-8), 'film does not pass through the box');
      const ex = end[0] - g.repair.x, ey = end[1] - g.repair.y;
      assert.ok(-ey * vx + ex * vy >= -1e-8, 'film follows the receding corner');
      if (previous && index !== previous.index) {
        changes++;
        const cross = previous.vx * vy - previous.vy * vx;
        assert.ok(Math.abs(cross) < 0.005, 'film stays aligned as it switches corners');
        assert.ok(Math.hypot(...previous.bend.map((v, j) => v - quads[0][1][j])) < 0.01, 'film remains continuous at the handoff');
      }
      previous = { index, vx, vy, bend: quads[0][1] };
    }
    assert.equal(changes, 4, 'one corner handoff per side per revolution');
  }
  g.stacks[0].pen[0].tape = 1;
  g.stacks[0].rots[0] = 0;
  const textureAt = (ang) => {
    g.repair.ang = ang;
    const quads = [];
    addRepairFilm({ quad: (...args) => quads.push(args) }, g);
    return quads;
  };
  const start = textureAt(0.1), later = textureAt(0.2);
  const direction = start[1][1].map((v, i) => v - start[0][0][i]);
  const shift = later[2][0].map((v, i) => v - start[2][0][i]);
  assert.ok(shift[0] * direction[0] + shift[1] * direction[1] > 0, 'texture flows from mast toward box');
  const loopStart = textureAt(0), loopEnd = textureAt(2 * Math.PI);
  assert.deepEqual(loopStart, loopEnd, 'texture loops without a reset jump');
  g.repair.on = false;
  const paused = new Mesh();
  addRepairFilm(paused, g);
  assert.equal(paused.count, 0, 'paused or idle station has no film');
  g.repair.on = true;
  setParticlesEnabled(false);
  try {
    const reduced = new Mesh();
    addRepairFilm(reduced, g);
    assert.equal(reduced.count, 0, 'reduced effects hide the film');
  } finally { setParticlesEnabled(true); }
}

// Repaired boxes retain their film on all sides, including in photo snapshots with only tape state.
{
  const filmVertices = (pen, rot = 0) => {
    const tm = new Mesh();
    addGLStack(new Mesh(), tm, 0, 0, [rot], [0], 0, [], 0, 0, [pen]);
    const vertices = [];
    for (let i = 0; i < tm.n; i += 10)
      if (Math.abs(tm.a[i + 6] - 0.86) < 1e-6 && Math.abs(tm.a[i + 9] - 0.16) < 1e-6)
        vertices.push([tm.a[i], tm.a[i + 1], tm.a[i + 2]]);
    return vertices;
  };
  setDecalsEnabled(false);
  setParticlesEnabled(false);
  try {
    assert.equal(filmVertices({}).length, 0, 'unrepaired boxes have no wrap');
    const film = filmVertices({ tape: 1 });
    assert.ok(film.length > 0, 'repair tape state retains the side texture even with effects and decals disabled');
    for (const [axis, sign] of [[0, -1], [0, 1], [1, -1], [1, 1]])
      assert.ok(film.some((p) => Math.abs(p[axis] - sign * 0.503) < 1e-5), 'film covers each side');
    assert.notDeepEqual(filmVertices({ tape: 1 }, 0.3), film, 'film turns with the box');
    assert.equal(filmVertices({ tape: 1, wide: true }).length, 0, 'wide boxes do not receive repair film');
  } finally { setParticlesEnabled(true); setDecalsEnabled(true); }
}

// A repaired barrel is lighter with tape stripes around the cylinder, not a square film wrap.
{
  const barrelMeshes = (tape) => {
    const om = new Mesh(), tm = new Mesh();
    const pens = [{ barrelPart: 'base', tape, oilDropped: 25 }, { barrelPart: 'top' }];
    addGLStack(om, tm, 0, 0, [0, 0], [BARREL_COLOR, BARREL_COLOR], 0, [], 0, 0, pens);
    const verts = (mesh) => Array.from({ length: mesh.n / 10 }, (_, i) => Array.from(mesh.a.slice(i * 10, i * 10 + 10)));
    return { om: verts(om), tm: verts(tm) };
  };
  setDecalsEnabled(false);
  try {
    const plain = barrelMeshes(0), taped = barrelMeshes(2);
    const film = (v) => Math.abs(v[6] - 0.86) < 1e-6 && Math.abs(v[9] - 0.16) < 1e-6;
    assert.ok(!taped.tm.some(film), 'taped barrel has no square film wrap');
    const tape = parseColor(TAPE_FILL);
    const stripes = taped.tm.filter((v) => Math.abs(v[6] - tape[0]) < 1e-6 && Math.abs(v[9] - 0.55) < 1e-6);
    assert.ok(stripes.length > 0, 'taped barrel carries tape stripes');
    assert.ok(stripes.every((v) => Math.hypot(v[0], v[1]) < 0.4), 'stripes follow the cylinder');
    assert.ok(!plain.tm.some((v) => Math.abs(v[9] - 0.55) < 1e-6), 'unrepaired barrel has no stripes');
    const dark = parseColor(COLORS[BARREL_COLOR])[0];
    const lightFill = taped.om.filter((v) => Math.hypot(v[0], v[1]) > 0.37 && Math.hypot(v[0], v[1]) < 0.39
      && v[6] > dark + 0.15 && v[6] < 0.6);
    assert.ok(lightFill.length > 0, 'taped barrel fill is lighter');
    assert.ok(!plain.om.some((v) => Math.hypot(v[0], v[1]) > 0.37 && Math.hypot(v[0], v[1]) < 0.39
      && v[6] > dark + 0.15 && v[6] < 0.6), 'unrepaired barrel fill keeps the dark oil colour');
    assert.ok(taped.om.every((v) => v.every(Number.isFinite)) && taped.tm.every((v) => v.every(Number.isFinite)),
      'taped barrel mesh is finite');
  } finally { setDecalsEnabled(true); }
}

// Falling cargo emits once at landing, including on guests, and respects reduced effects.
{
  for (const barrel of [false, true]) {
    const host = newGame(1), guest = newGame(1), eye = [8, 5, 3];
    host.cargoLandings = [{ n: 1, t: 0.5, x: 8, y: 8, z: 0.6, barrel }];
    applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(host))));
    assert.equal(serializeGame(host).state.cargoLandings, undefined, 'landing events are not saved');
    for (const g of [host, guest]) {
      addParticles(new Mesh(), new Mesh(), g, eye);
      g.clock = 0.49;
      const before = new Mesh();
      addParticles(new Mesh(), before, g, eye);
      assert.equal(before.count, 0, 'no particles before landing');
      g.clock = 0.51;
      const landed = new Mesh();
      addParticles(new Mesh(), landed, g, eye);
      assert.equal(landed.count, (barrel ? 6 : 11) * 6, 'dust and appropriate debris appear at landing');
      for (let i = 0; i < landed.n; i += 10) assert.ok(landed.a[i + 2] > 0.5, 'effect is at the elevated landing');
      const anotherView = new Mesh();
      addParticles(new Mesh(), anotherView, g, eye);
      assert.equal(anotherView.count, landed.count, 'another view does not duplicate the event');
    }
  }
  const g = newGame(1), eye = [8, 5, 3];
  addParticles(new Mesh(), new Mesh(), g, eye);
  setParticlesEnabled(false);
  try {
    g.cargoLandings = [{ n: 1, t: 0.5, x: 8, y: 8, z: 0, barrel: false }];
    g.clock = 0.6;
    addParticles(new Mesh(), new Mesh(), g, eye);
  } finally { setParticlesEnabled(true); }
  g.clock = 0.61;
  const muted = new Mesh();
  addParticles(new Mesh(), muted, g, eye);
  assert.equal(muted.count, 0, 'suppressed landings do not replay');
}

// Unsupported slow-lift skid kicks up dust at the pallet contact.
{
  const g = newGame(1), eye = [8, 5, 3];
  g.stacks = [{ x: 8, y: 5, layers: [0], rots: [0], a: 0, offs: [{ x: 0, y: 0 }],
    forkLean: { from: 0, angle: 0.15, dx: 1, dy: 0, skid: 0.04, skidSpeed: 0.12 } }];
  addParticles(new Mesh(), new Mesh(), g, eye);
  g.clock = 0.1;
  const dust = new Mesh();
  addParticles(new Mesh(), dust, g, eye);
  assert.ok(dust.count > 0, 'lean skid emits dust');
}

// Firework bursts are emissive starbursts with a light flash in both
// themes; the flash alternates blue/orange, never red vs green.
{
  const cols = [];
  for (const n of [1, 2]) {
    const g = newGame(1), eye = [8, 5, 3];
    addParticles(new Mesh(), new Mesh(), g, eye);
    g.fireworkEvents = [{ n, t: g.clock, x: 8, y: 8, round: 0, color: 0 }];
    const om = new Mesh(), tm = new Mesh();
    setThemeMode('light');
    try {
      let lights = [];
      for (let i = 0; i < 6; i++) { g.clock += 0.1; lights = addParticles(om, tm, g, eye); } // past the 0.55 s rise
      assert.equal(lights.length, 1, 'burst flash lights even in the light theme');
      assert.equal(lights[0].r, 6, 'burst flash reaches wide');
      cols.push(lights[0].col);
    } finally { setThemeMode('auto'); }
    assert.ok(om.count >= 16 * 6, 'starburst rays render emissive');
    let bright = 0;
    for (let i = 0; i < om.n; i += 10) if (Math.max(om.a[i + 6], om.a[i + 7], om.a[i + 8]) > 1) bright++;
    assert.ok(bright >= 16, 'rays are brighter than lit surfaces');
  }
  assert.ok(cols[0][2] > cols[0][0], 'odd launch flashes blue');
  assert.ok(cols[1][0] > cols[1][2], 'even launch flashes orange');
}

// Flee flares: the old 1-1.3 s burnout point is the apex, then the
// flare falls to the ground and burns 0.2-1.2 s there.
{
  for (const [oldVz, rise] of [[4.5, 1], [4.5, 1.3], [6, 1], [6, 1.3], [5.25, 1.15]]) {
    const f = flareFlight(oldVz, rise);
    const oldBurnout = 0.55 + oldVz * rise - 1.25 * rise * rise;
    assert.ok(Math.abs(f.apex - oldBurnout) < 1e-9, 'apex is the old burnout height');
    assert.ok(Math.abs(f.vz - f.grav * rise) < 1e-9, 'vertical speed reaches zero at the old burnout time');
    assert.ok(f.flight > rise + 1 && f.flight < rise + 1.45, `falls back to the ground (${f.flight})`);
  }
  const g = newGame(1), eye = [8, 5, 3];
  addParticles(new Mesh(), new Mesh(), g, eye);
  g.flareEvents = [{ n: 1, t: g.clock, x: 8, y: 8, count: 1 }];
  let maxZ = 0, apexAt = 0, present = {};
  for (let i = 1; i <= 80; i++) {
    g.clock = i * 0.05;
    const om = new Mesh();
    addParticles(om, new Mesh(), g, eye);
    present[g.clock.toFixed(2)] = om.count > 0;
    for (let v = 0; v < om.n; v += 10) if (om.a[v + 2] > maxZ) { maxZ = om.a[v + 2]; apexAt = g.clock; }
  }
  assert.ok(maxZ > 3.5 && maxZ < 7, `flare apex in the old burnout band (${maxZ})`);
  assert.ok(apexAt >= 0.9 && apexAt <= 1.45, `apex at the old burnout time (${apexAt})`);
  assert.ok(present['1.50'], 'still burning on the fall');
  assert.ok(present['2.20'], 'still burning falling or on the ground');
  assert.ok(!present['4.00'], 'gone after flight plus at most 1.2 s on the ground');
}

// Releasing a stack exercises the particle watcher for both local and other trucks without WebGL.
{
  for (const other of [false, true]) {
    for (const onZone of [false, true]) {
      const g = newGame(1);
      const t = other ? truckView(g, addTruck(g, 'Other')) : g;
      Object.assign(t.fl, { x: 8, y: 8, a: 0 });
      g.ghostPairs = [];
      const p = toWorld(t.fl, FL.carryX, 0), eye = [p.x, p.y - 3, 3];
      g.stacks = [wonkyStack({ x: p.x, y: p.y, layers: [0], a: 0 })];
      g.zones = [{ x: p.x + (onZone ? 0 : 2), y: p.y, color: 1, count: 2 }];
      forkUp(t);
      assert.ok(t.carried, 'picked up the test stack');
      const om = new Mesh(), tm = new Mesh();
      addParticles(om, tm, g, eye);
      g.clock += 1 / 120;
      addParticles(om, tm, g, eye);
      while (t.carried) forkDown(t);
      g.clock += 1 / 120;
      addParticles(om, tm, g, eye);
      assert.equal(tm.count, onZone ? 0 : 7 * 6, `${other ? 'other' : 'local'} truck emits seven dust quads only off-zone`);
    }
  }

  // Fast bots emit dust at forklift speed and sparks at 1.2 times that speed.
  {
    const { FL_SPEED } = await import('../js/bot/common.js');
    for (const [speed, dust, spark] of [[0.99, false, false], [1, true, false], [1.2, true, true]]) {
      const g = newGame(1), om = new Mesh(), tm = new Mesh();
      Object.assign(g.bot, { show: 1, x: 8, y: 8, a: 0, travelSpeed: FL_SPEED * speed });
      const eye = [8, 5, 3];
      addParticles(om, tm, g, eye);
      g.clock += 0.1;
      addParticles(om, tm, g, eye);
      assert.equal(tm.count > 0, dust, `dust at ${speed}x`);
      assert.equal(om.count > 0, spark, `sparks at ${speed}x`);
    }
  }

  // Battery saver drops cosmetic GL particles and lights, then allows them again.
  {
    const g = newGame(1), om = new Mesh(), tm = new Mesh();
    const eye = [g.fl.x, g.fl.y - 3, 3];
    setParticlesEnabled(false);
    try {
      assert.deepEqual(addParticles(om, tm, g, eye), []);
      assert.equal(om.count + tm.count, 0);
    } finally {
      setParticlesEnabled(true);
    }
  }
}

// Broken tape emits along the whole edge, once per event and in each view; post impacts add debris.
{
  const host = newGame(1), guest = newGame(1), eye = [8, 3, 4];
  flatWorld(host);
  host.tapes = [{ key: 'vfx', x: 7, y: 7, w: 2, h: 2, posts: [true, true, true, true], edges: [true, true, true, true] }];
  const corners = tapeCorners(host.tapes[0]);
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(host))));
  for (const g of [host, guest]) addParticles(new Mesh(), new Mesh(), g, eye);
  stepTapeCollisions(host, [rectPoly(8, corners[0].y, 0.05, 0.05)]);
  host.clock += 0.02;
  applySnapshot(guest, JSON.parse(JSON.stringify(snapshot(host))));
  for (const g of [host, guest]) {
    const om = new Mesh(), tm = new Mesh();
    addParticles(om, tm, g, eye);
    assert.ok(om.count > 0 && tm.count > 0, 'tape flash, ribbon and smoke render');
    const xs = [];
    for (let i = 0; i < om.n; i += 10) xs.push(om.a[i]);
    assert.ok(Math.min(...xs) < corners[0].x + 0.3 && Math.max(...xs) > corners[1].x - 0.3, 'flash covers the broken edge');
    const second = new Mesh(), secondTrans = new Mesh();
    addParticles(second, secondTrans, g, eye);
    assert.equal(second.count, om.count, 'a second view does not spawn duplicates');
    assert.equal(secondTrans.count, tm.count);
    g.clock += 0.1;
    addParticles(new Mesh(), new Mesh(), g, eye);
    g.clock += 0.1;
    const later = new Mesh();
    addParticles(later, new Mesh(), g, eye);
    assert.equal(later.count, 0, 'flash is brief');
    for (let i = 0; i < 15; i++) {
      g.clock += 0.1;
      addParticles(new Mesh(), new Mesh(), g, eye);
    }
    const finished = new Mesh(), finishedTrans = new Mesh();
    addParticles(finished, finishedTrans, g, eye);
    assert.equal(finished.count + finishedTrans.count, 0, 'tape particles expire');
  }
  const postGame = newGame(1);
  flatWorld(postGame);
  postGame.tapes = [{ x: 7, y: 7, w: 2, h: 2, posts: [true, false, false, false], edges: [false, false, false, false] }];
  addParticles(new Mesh(), new Mesh(), postGame, eye);
  stepTapeCollisions(postGame, [rectPoly(corners[0].x, corners[0].y, 0.05, 0.05)]);
  postGame.clock += 0.02;
  const debris = new Mesh();
  addParticles(new Mesh(), debris, postGame, eye);
  assert.equal(debris.count, 13 * 6, 'a broken post emits dust and fragments');

  setParticlesEnabled(false);
  try {
    addParticles(new Mesh(), new Mesh(), host, eye);
    stepTapeCollisions(host, [rectPoly(corners[3].x, corners[3].y, 0.05, 0.05)]);
    host.clock += 0.02;
    addParticles(new Mesh(), new Mesh(), host, eye);
  } finally { setParticlesEnabled(true); }
  const muted = new Mesh(), mutedTrans = new Mesh();
  host.clock += 0.02;
  addParticles(muted, mutedTrans, host, eye);
  assert.equal(muted.count + mutedTrans.count, 0, 'reduced effects do not replay suppressed breaks');
  host.tapes[0].posts[1] = true;
  stepTapeCollisions(host, [rectPoly(corners[1].x, corners[1].y, 0.05, 0.05)]);
  host.clock += 0.02;
  const resumed = new Mesh();
  addParticles(new Mesh(), resumed, host, eye);
  assert.ok(resumed.count > 0, 'new breaks render after effects are re-enabled');
}

// A released stack is drawn lowering (dropFrom) until the forks reach the floor.
{
  const g = newGame(1);
  g.fl.a = 0;
  g.stacks = [{ x: g.fl.x + 1, y: g.fl.y, layers: [0], rots: [g.fl.a], pen: [{ crash: 0, sq: 0 }], offs: [{ x: 0, y: 0 }], a: g.fl.a }];
  forkUp(g);
  assert.ok(g.carried, 'picked up');
  g.hf = g.H = 3;
  g.carried = g.carried || [0];
  while (g.H > 0 && g.carried) forkDown(g);
  const dropped = g.stacks.find((s) => s.dropFrom != null);
  assert.ok(dropped && g.hf > dropped.dropFrom, 'released while forks still above');
  run(g, {}, 1);
  assert.ok(g.stacks.every((s) => s.dropFrom == null), 'lowering ends at the floor');
  console.log('drop ok');
}

{
  const g = newGame(3);
  const S = g.stacks.find((s) => s.layers.length > 0);
  const before = S.pen.map((p) => p.deco);
  assert.ok(before.every((d) => d >= 0 && d <= 3));
  g.fl.x = S.x - 1; g.fl.y = S.y; g.fl.a = 0; g.fl.speed = 0;
  forkUp(g);
  assert.ok(g.carried, 'stack lifted');
  assert.deepEqual(g.carriedPen.map((p) => p.deco), before, 'decals travel with lifted boxes');
  console.log('box decals ok');
}

// debug overlay helpers
{
  const { debugEnabled, createDebug } = await import('../js/debug.js');
  assert.strictEqual(debugEnabled('?debug'), true);
  assert.strictEqual(debugEnabled('?x=1&debug=1'), true);
  assert.strictEqual(debugEnabled(''), false);
  assert.strictEqual(debugEnabled('?testing', true), true);
  const d = createDebug();
  for (let i = 0; i < 10; i++) { d.frame(i * 16.7, 2, 0.5, 1); d.overhead(0.5); }
  const g = newGame(1), view = { width: 800, height: 600, dpr: 1 };
  const lines = d.lines(g, view);
  assert.ok(lines[0].startsWith('FPS 60'), lines[0]);
  assert.ok(lines[2].startsWith('time share'), lines[2]);
  assert.ok(lines[1].includes('debug 0.50 ms'), lines[1]);
  assert.ok(lines[2].includes('update   3%') && lines[2].includes('draw   6%') && lines[2].includes('debug   3%') && lines[2].includes('idle  88%'), lines[2]);
  assert.ok(lines[4].includes('boxes in place 0/'), lines[4]);
  assert.ok(lines.includes('cleaning jobs 0'));
  g.oil = [{ drops: 2 }, { drops: 1 }]; g.skidMarks = [{}, {}, {}];
  assert.ok(d.lines(g, view).includes('cleaning jobs 6'), 'statistics count oil drops and skid marks');
  g.skidMarks.pop();
  assert.ok(d.lines(g, view).includes('cleaning jobs 5'), 'the count updates as jobs disappear');
}

// All active bots show their route, goal and state in the shared debug overlay.
{
  const { drawBotDebug } = await import('../js/debug.js');
  const g = newGame(4, 0), labels = [], arcs = [];
  for (const [i, b] of [g.bot, g.inspector, g.coneBot, g.tapeBot].entries()) {
    Object.assign(b, { mode: 'out', x: 2 + i * 3, y: 3, path: [{ x: 3 + i * 3, y: 3 }],
      goal: { x: 4 + i * 3, y: 4 }, state: i === 3 ? 'flee' : 'working' });
  }
  g.bot.debugTask = 'spill oil1 at 5.0,6.0';
  g.inspector.target = '8,9,0';
  g.coneBot.debugTask = 'placing cone';
  g.tapeBot.debugTask = 'taping zone 2';
  const ctx = new Proxy({}, {
    get: (t, k) => k === 'fillText' ? (text) => labels.push({ text, color: t.fillStyle })
      : k === 'arc' ? (x, y) => arcs.push([x, y]) : k in t ? t[k] : () => {},
    set: (t, k, v) => { t[k] = v; return true; },
  });
  drawBotDebug(ctx, g, (x, y) => [x * 10, y * 10]);
  assert.deepEqual(labels.map((l) => l.text), [
    'cleaner: driving · path 1 · task: going to clean spill oil1 at 5.0,6.0',
    'inspector: driving · path 1 · task: going to inspect drop point 8,9,0',
    'cone: driving · path 1 · task: placing cone',
    'tape: FLEEING · path 1 · task: fleeing (bot)']);
  assert.equal(labels[2].color, '#ff785a', 'cone bot gets its own colour');
  assert.equal(labels[3].color, '#ff4a4a', 'fleeing tape bot uses the alert colour');
  for (const x of [40, 70, 100, 130]) assert.ok(arcs.some(([ax, ay]) => ax === x && ay === 40), 'each goal has a ring');
  labels.length = 0;
  Object.assign(g.bot, { cleaning: true, path: [] });
  Object.assign(g.inspector, { shooting: 1, path: [] });
  Object.assign(g.coneBot, { state: 'loiter' });
  Object.assign(g.tapeBot, { state: 'working', tapeJob: { phase: 'draw' } });
  drawBotDebug(ctx, g, (x, y) => [x * 10, y * 10]);
  assert.ok(labels[0].text.includes('task: cleaning spill oil1'));
  assert.ok(labels[1].text.includes('task: inspecting drop point 8,9,0'));
  assert.ok(labels[2].text.includes('task: loitering'));
  assert.ok(labels[3].text.endsWith('task: taping zone 2'));
  labels.length = 0;
  Object.assign(g.bot, { state: 'loiter' });
  Object.assign(g.inspector, { state: 'right-of-way' });
  Object.assign(g.coneBot, { state: 'loiter', idle: 59.99 });
  g.tapeBot.debugTask = 'removing tape from zone 2'; g.tapeBot.tapeJob = { phase: 'remove' };
  drawBotDebug(ctx, g, (x, y) => [x * 10, y * 10]);
  assert.ok(labels[0].text.includes('task: loitering'));
  assert.ok(labels[1].text.includes('task: right of way: going to work'));
  assert.ok(labels[2].text.includes('task: loitering'));
  assert.ok(labels[3].text.includes('task: removing tape from zone 2'));
  labels.length = 0;
  g.coneBot.idle = 600;
  drawBotDebug(ctx, g, (x, y) => [x * 10, y * 10]);
  assert.ok(labels[2].text.includes('task: loitering'));
  labels.length = 0;
  g.coneBot.mode = 'hidden'; g.tapeBot = null;
  drawBotDebug(ctx, g, (x, y) => [x * 10, y * 10]);
  assert.deepEqual(labels.map((l) => l.text.split(':')[0]), ['cleaner', 'inspector'], 'hidden and missing bots are omitted');
}

// Hallways use the shared room geometry and have an independent debug switch.
{
  const { drawWorldDebug } = await import('../js/debug.js');
  const g = { rooms: [{ x: 1, y: 1, w: 10, h: 10 }],
    doors: [{ x: 0, y: 4, w: 1, h: 3 }, { x: 11, y: 4, w: 1, h: 3 }] };
  const calls = [];
  const ctx = new Proxy({}, {
    get: (t, k) => t[k] || ((...args) => calls.push([k, ...args])),
    set: (t, k, v) => { t[k] = v; return true; },
  });
  const options = { hallways: true, doors: false, bots: false, probes: false, marks: false, crashSites: false, coneTargets: false };
  const before = JSON.stringify(g);
  drawWorldDebug(ctx, g, (x, y) => [x * 10, y * 10], options);
  assert.deepEqual(calls.filter(([op]) => op === 'moveTo' || op === 'lineTo'),
    [['moveTo', 10, 40], ['lineTo', 110, 40], ['lineTo', 110, 70], ['lineTo', 10, 70]]);
  assert.ok(calls.some(([op]) => op === 'fill'));
  assert.equal(JSON.stringify(g), before, 'drawing does not mutate game data');
  calls.length = 0;
  drawWorldDebug(ctx, g, () => null, options);
  assert.ok(!calls.some(([op]) => op === 'fill' || op === 'stroke'));
  calls.length = 0;
  drawWorldDebug(ctx, g, (x, y) => [x, y], { ...options, hallways: false });
  assert.equal(calls.length, 0);
}

// Doorway geometry and the other world overlays can be switched independently.
{
  const { drawWorldDebug } = await import('../js/debug.js');
  const g = newGame(4, 0), calls = [];
  g.doors = [{ x: 2, y: 3, w: 1, h: 4 }];
  Object.assign(g.bot, { mode: 'out', x: 8, y: 8, path: [], state: 'loiter' });
  const ctx = new Proxy({}, {
    get: (t, k) => k in t ? t[k] : (...args) => calls.push([k, ...args]),
    set: (t, k, v) => { t[k] = v; return true; },
  });
  const proj = (x, y) => [x * 10, y * 10];
  const options = { doors: true, bots: false, probes: false, marks: false };
  drawWorldDebug(ctx, g, proj, options);
  assert.deepEqual(calls.filter(([op]) => op === 'moveTo' || op === 'lineTo'), [
    ['moveTo', 20, 30], ['lineTo', 30, 30], ['lineTo', 30, 70], ['lineTo', 20, 70],
  ]);
  assert.ok(calls.some(([op, text]) => op === 'fillText' && text === 'door 1'));
  calls.length = 0;
  drawWorldDebug(ctx, g, proj, { ...options, doors: false, bots: true });
  assert.ok(calls.some(([op, text]) => op === 'fillText' && text.startsWith('cleaner:')));
  assert.ok(!calls.some(([op, text]) => op === 'fillText' && text.startsWith('door ')));
  calls.length = 0;
  drawWorldDebug(ctx, g, () => null, options);
  assert.ok(!calls.some(([op]) => op === 'fill' || op === 'stroke'), 'unprojectable doorways are skipped');
  calls.length = 0;
  drawWorldDebug(ctx, g, proj, { doors: false, bots: false, probes: false, marks: false });
  assert.equal(calls.length, 0, 'disabling every world overlay draws nothing');

  Object.assign(g.fl, { x: 6, y: 6, a: 0, speed: 0, steer: 0, gear: 'D' });
  g.carried = [0]; g.carriedPen = [{}]; g.carriedOffs = [{ x: 0, y: 0 }]; g.carriedRel = 0;
  g.stacks = [wonkyStack({ x: 6 + FL.carryX, y: 6, layers: [0] })];
  drawWorldDebug(ctx, g, proj, { doors: false, bots: false, probes: true, marks: false });
  assert.ok(calls.some(([op]) => op === 'stroke'), 'probes draw independently');
  assert.ok(!calls.some(([op]) => op === 'fillText'), 'markers remain hidden');
  calls.length = 0;
  drawWorldDebug(ctx, g, proj, { doors: false, bots: false, probes: false, marks: true });
  assert.ok(calls.some(([op, text]) => op === 'fillText' && text === '3.0'), 'markers draw independently');
}

// Crash-site shading follows the cone bot's actual perimeter without changing its state.
{
  const { drawWorldDebug } = await import('../js/debug.js');
  const { coneTargets, crashSiteContours } = await import('../js/bot/conebot.js');
  const g = newGame(1, 0), calls = [];
  g.stacks = [{ x: 8, y: 8, layers: [0], rots: [0], pen: [{ tip: 1 }] }];
  const targets = coneTargets(g, []).filter((t) => t.id.startsWith('crash:'));
  const contour = crashSiteContours(g.coneBot.crashSites[0])[0];
  const ctx = new Proxy({}, {
    get: (t, k) => k in t ? t[k] : (...args) => calls.push([k, ...args]),
    set: (t, k, v) => { t[k] = v; return true; },
  });
  const options = { doors: false, bots: false, probes: false, marks: false, coneTargets: false };
  const before = JSON.stringify(g.coneBot);
  drawWorldDebug(ctx, g, (x, y) => [x * 10, y * 10], options);
  assert.deepEqual(calls.filter(([op]) => op === 'moveTo' || op === 'lineTo').slice(0, contour.length),
    contour.map((p, i) => [i ? 'lineTo' : 'moveTo', p.x * 10, p.y * 10]), 'the painted outline uses the exact shared contour');
  for (const target of targets) {
    assert.ok(contour.some((a, i) => {
      const b = contour[(i + 1) % contour.length], dx = b.x - a.x, dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((target.x - a.x) * dx + (target.y - a.y) * dy) / (dx * dx + dy * dy)));
      return Math.hypot(target.x - a.x - t * dx, target.y - a.y - t * dy) < 1e-8;
    }), 'each cone target lies on the painted outline');
  }
  assert.ok(calls.some(([op]) => op === 'fill') && calls.some(([op]) => op === 'stroke'), 'the perimeter is shaded and outlined');
  assert.equal(JSON.stringify(g.coneBot), before, 'drawing does not update bot jobs or site state');
  calls.length = 0;
  drawWorldDebug(ctx, g, (x, y) => [x, y], { ...options, crashSites: false });
  assert.equal(calls.length, 0, 'the crash-site overlay can be disabled independently');
  calls.length = 0;
  drawWorldDebug(ctx, g, (x, y) => x >= 8 ? [x, y] : null, options);
  assert.ok(calls.some(([op]) => op === 'fill'), 'a partially visible site is shaded');
  const strokeMoves = calls.filter(([op]) => op === 'moveTo');
  assert.ok(strokeMoves.length > 4, 'visible curved perimeter segments are outlined');
  for (let i = calls.findIndex(([op]) => op === 'fill') + 1; i < calls.length - 1; i++) {
    if (calls[i][0] === 'moveTo' && calls[i + 1][0] === 'lineTo') {
      assert.ok(Math.abs(calls[i][1] - 8) > 0.0001 || Math.abs(calls[i + 1][1] - 8) > 0.0001
        || Math.abs(calls[i][2] - calls[i + 1][2]) < 0.11, 'no false edge is drawn on the camera clip');
    }
  }
  calls.length = 0;
  g.stacks.push({ x: 16, y: 13, layers: [0], rots: [0], pen: [{ tip: 1 }] });
  coneTargets(g, []);
  drawWorldDebug(ctx, g, (x, y) => [x, y], options);
  assert.equal(calls.filter(([op]) => op === 'fill').length, 2, 'separate crash sites each get an outline');
  calls.length = 0;
  g.stacks = [];
  coneTargets(g, []);
  drawWorldDebug(ctx, g, (x, y) => [x, y], options);
  assert.equal(calls.length, 0, 'a cleared site no longer draws');
}

// Cone target colors reflect attempted work and completed targets remain for three seconds.
{
  const { drawWorldDebug } = await import('../js/debug.js');
  const { coneTargets, coneDebugTargets, stepConeBot } = await import('../js/bot/conebot.js');
  const { readFileSync } = await import('node:fs');
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /data-debug-overlay="[^"]+"[^>]*checked/, 'debug checkboxes have no static checked defaults');
  assert.match(html, /data-debug-overlay="coneTargets"/, 'the cone-target checkbox uses the persisted debug-overlay controls');
  const setup = () => {
    const g = newGame(1, 0);
    flatWorld(g); g.stacks = []; g.areas = []; g.tapes = []; g.cones = [];
    g.oil = [{ id: 'overlay', x: 8, y: 6, r: 0.2 }];
    g.bot = null; g.inspector = null; g.tapeBot = null; g.fixBot = null; g.sorterBot = null;
    Object.assign(g.fl, { x: 1, y: 1, speed: 0 });
    Object.assign(g.coneBot, { x: 3, y: 6, show: 1, mode: 'out', state: 'loiter', path: [] });
    const target = coneTargets(g, [])[0];
    const marks = [], ctx = new Proxy({}, {
      get: (t, k) => k === 'arc' ? (x, y) => { t.point = [x, y]; }
        : k === 'fill' ? () => marks.push({ point: t.point, color: t.fillStyle })
          : k in t ? t[k] : () => {},
      set: (t, k, v) => { t[k] = v; return true; },
    });
    const options = { doors: false, crashSites: false, bots: false, probes: false, marks: false, coneTargets: true };
    const draw = (extra = {}) => {
      marks.length = 0;
      drawWorldDebug(ctx, g, (x, y) => [x * 10, y * 10], { ...options, ...extra });
      return marks.find((m) => Math.abs(m.point[0] - target.x * 10) < 1e-8 && Math.abs(m.point[1] - target.y * 10) < 1e-8);
    };
    return { g, target, draw, marks };
  };
  {
    const { g, target, draw, marks } = setup();
    let wallScans = 0;
    const iterator = g.walls[Symbol.iterator];
    g.walls[Symbol.iterator] = function () { wallScans++; return iterator.call(this); };
    assert.equal(draw()?.color, '#39d353', 'a reachable target is green');
    assert.equal(wallScans, 0, 'drawing unattempted targets does not search the navigation grid');
    delete g.walls[Symbol.iterator];
    draw({ coneTargets: false });
    assert.equal(marks.length, 0, 'the checkbox hides only this overlay');
    g.cones.push({ id: 'nearby', goalId: 'other', x: target.x + 0.25, y: target.y });
    g.clock = 0.3;
    assert.equal(draw()?.color, '#505050', 'a nearby cone turns the target dark grey');
    g.clock = 3.29;
    assert.equal(draw()?.color, '#505050', 'the completed target remains visible for three seconds');
    g.clock = 3.31;
    assert.equal(draw(), undefined, 'the completed target disappears after three seconds');
    g.cones = []; g.clock = 3.6;
    assert.equal(draw()?.color, '#39d353', 'an unsatisfied target reappears');
    g.oil = []; g.clock = 3.9;
    assert.equal(draw()?.color, '#505050', 'a removed target is also shown as completed');
    g.clock = 6.91;
    assert.equal(draw(), undefined, 'removed targets expire after three seconds');
  }
  {
    const { g, target, draw } = setup();
    const others = coneTargets(g, []).slice(1);
    g.cones = others.map((t) => ({ id: t.id, goalId: t.id, x: t.x, y: t.y }));
    Object.assign(g.fl, { x: target.x, y: target.y, a: 0 });
    assert.equal(draw()?.color, '#39d353', 'an unattempted target starts green');
    g.clock = 0.05; stepConeBot(g, 0.05, []);
    g.clock = 0.3;
    assert.equal(draw()?.color, '#ffe14a', 'a target attempted while forklift-blocked turns yellow');
    Object.assign(g.fl, { x: 1, y: 1 }); g.clock = 0.6;
    assert.equal(draw()?.color, '#ffe14a', 'moving the forklift does not change the status before a retry');
    for (let i = 0; i < 400 && !g.coneBot.task; i++) { g.clock += 0.05; stepConeBot(g, 0.05, []); }
    assert.equal(g.coneBot.task?.id, target.id, 'the bot retries the target');
    g.clock += 0.3;
    assert.equal(draw()?.color, '#39d353', 'a successful retry turns the target green');
  }
  {
    const { g, target, draw } = setup();
    const others = coneTargets(g, []).slice(1);
    g.cones = others.map((t) => ({ id: t.id, goalId: t.id, x: t.x, y: t.y }));
    g.walls.push({ x: 6, y: 0, w: 0.5, h: g.h });
    assert.equal(draw()?.color, '#39d353', 'unattempted geometry-blocked targets start green');
    g.clock = 0.05; stepConeBot(g, 0.05, []);
    g.clock = 0.3;
    assert.equal(draw()?.color, '#183a80', 'an attempted geometry-blocked target is dark blue');
    Object.assign(g.fl, { x: target.x, y: target.y, a: 0 });
    g.clock = 0.6;
    assert.equal(draw()?.color, '#183a80', 'status remains unchanged until another attempt');
    g.walls.pop(); Object.assign(g.fl, { x: 1, y: 1 });
    for (let i = 0; i < 400 && !g.coneBot.task; i++) { g.clock += 0.05; stepConeBot(g, 0.05, []); }
    assert.equal(g.coneBot.task?.id, target.id, 'the bot retries after the geometry changes');
    g.clock += 0.3;
    assert.equal(draw()?.color, '#39d353', 'a successful retry clears the blocked status');
  }
  {
    const { g, target, draw } = setup();
    assert.equal(draw()?.color, '#39d353');
    g.walls.push({ x: target.x - 0.1, y: target.y - 0.1, w: 0.2, h: 0.2 });
    g.clock = 0.3;
    assert.equal(draw()?.color, '#505050', 'a removed wall target remains grey briefly');
    g.clock = 3.31;
    assert.equal(draw(), undefined, 'the wall target disappears after the completion display');
  }
  {
    const { g, target, draw } = setup();
    g.walls.push({ x: target.x - 0.1, y: target.y - 0.1, w: 0.2, h: 0.2 });
    assert.equal(draw(), undefined, 'a target inside an existing wall is never displayed');
  }
  {
    const { g, target, draw } = setup();
    g.zones = [{ x: target.x, y: target.y, color: 0, count: 1 }];
    assert.equal(draw()?.color, '#505050', 'a target inside a drop point is completed');
    g.stacks = [{ x: 10, y: 8, layers: [0], rots: [0], pen: [{ tip: 1 }] }];
    const before = JSON.stringify({ stacks: g.stacks, bot: g.coneBot });
    coneDebugTargets(g, [], () => null);
    assert.equal(JSON.stringify({ stacks: g.stacks, bot: g.coneBot }), before, 'debug discovery does not mutate crash-site bookkeeping');
  }
}

// Reversing light: only when reversing, and never reaches past a wall.
{
  const g = newGame(1);
  assert.equal(reverseLight(g), null, 'no light when stationary');
  g.fl.x = g.w / 2; g.fl.y = g.h / 2; g.fl.a = 0;
  g.fl.speed = -1; g.fl.gear = 'R';
  const L = reverseLight(g);
  assert.ok(L && L.pts.every((p) => Math.hypot(p.x - L.x, p.y - L.y) <= REV_RADIUS + 1e-9));
  g.fl.speed = 1; g.fl.gear = 'D';
  assert.equal(reverseLight(g), null, 'no light driving forward');
  // Light centre 0.5 from the right border wall, rear pointing at it.
  const wall = g.walls.reduce((b, w) => (w.x > b.x ? w : b));
  g.fl.a = Math.PI; g.fl.y = g.h / 2; g.fl.speed = -1; g.fl.gear = 'R';
  g.fl.x = wall.x - 0.5 + (FL.back - 1.0);
  const M = reverseLight(g);
  assert.ok(M.pts.every((p) => p.x <= wall.x + 1e-9), 'light stops at wall');
  setThemeMode('light');
  const fan = dynamicMeshes(g, 'ov', [g.fl.x, g.fl.y]).trans.floats();
  const lightTris = [];
  for (let i = 0; i < fan.length; i += 30) {
    const z = fan[i + 2], rgb = [fan[i + 6], fan[i + 7], fan[i + 8]];
    if ((Math.abs(z - 0.004) < 1e-5 || Math.abs(z - 0.006) < 1e-5) &&
      [0, 1, 2].every((v) => Math.abs(fan[i + v * 10 + 2] - z) < 1e-5) &&
      rgb[0] > 0.15 && rgb[1] > 0.45 && rgb[2] > 0.9) {
      lightTris.push([[fan[i], fan[i + 1]], [fan[i + 10], fan[i + 11]], [fan[i + 20], fan[i + 21]]]);
    }
  }
  assert.equal(lightTris.length, 2 * M.pts.length, 'both reverse-light pools use radial triangles');
  assert.ok(lightTris.every((tri) => tri.some(([x, y]) => Math.hypot(x - M.ox, y - M.oy) < 1e-5)), 'every pool triangle starts at the ray origin');
  g.fl.x += 0.9; // centre would be inside the wall: light must still show
  const N = reverseLight(g);
  assert.ok(N && N.pts.every((p) => p.x <= wall.x + 1e-9), 'light survives wall contact');
  assert.ok(M.pts.some((p) => p.wall && p.climb > 0), 'light climbs wall');
}

{
  const g = newGame(1);
  run(g, {}, 1);
  assert.strictEqual(g.time, 0, 'timer waits for first movement');
  run(g, { up: true }, 1);
  assert(Math.abs(g.time - 1) < 0.05);
  g.status = 'won';
  const t = g.time;
  run(g, {}, 1);
  assert.strictEqual(g.time, t);
  assert.strictEqual(newGame(2).time, 0);
  console.log('timer stops on win ok');
}

{
  // head-on wall hit bonks; sliding along a wall scrapes
  let g = newGame(2);
  g.stacks = [];
  g.fl.x = g.w / 2; g.fl.y = 1.5; g.fl.a = -Math.PI / 2; g.fl.speed = 4;
  run(g, {}, 1);
  assert.ok(g.bonks >= 1 && g.bonkPower > 0.2, 'head-on hit bonks');
  g = newGame(2);
  g.stacks = [];
  g.walls = g.walls.slice(0, 4);
  g.fl.x = g.w / 2; g.fl.y = 1; g.fl.a = -0.15; g.fl.speed = 3;
  let scraped = false;
  for (let i = 0; i < 180; i++) { update(g, { up: true }, 1 / 120); scraped ||= g.scrape > 0.3; }
  assert.ok(scraped && g.bonks === 0, 'glancing contact scrapes without bonk');
  console.log('wall sounds ok');
}

{
  const { parseMidi } = await import('../js/midi.js');
  const { readFileSync, readdirSync } = await import('node:fs');
  const files = readdirSync(new URL('../assets/midi/', import.meta.url)).filter((f) => f.endsWith('.mid'));
  assert.ok(files.length >= 9);
  let drums = 0;
  for (const f of files) {
    const s = parseMidi(readFileSync(new URL(`../assets/midi/${f}`, import.meta.url)));
    drums += s.notes.filter((n) => n.drum).length;
    assert.ok(s.notes.length > 50 && s.duration > 20 && s.duration < 600, `${f} parses`);
    assert.ok(s.notes.every((n) => n.dur > 0 && n.note >= 0 && n.note < 128), `${f} notes valid`);
  }
  assert.ok(drums > 1000, 'percussion channel kept');
  console.log('midi parser ok');
}


// Damage crumples boxes: lids when forks are dropped on them, sides when rammed, corners against walls.
{
  const g = newGame(1);
  flatWorld(g);
  g.stacks = [{ x: 10, y: 5, layers: [0, 1] }];
  g.fl.x = 6; g.fl.y = 5; g.fl.a = 0; g.fl.speed = 0;
  driveUntil(g, 10, 8);
  g.H = 2;
  assert.equal(forkDown(g), 'blocked');
  assert.ok(g.stacks[0].pen[1].dent.t > 0, 'lid crumpled by the dropped forks');

  const h = newGame(1);
  flatWorld(h);
  h.stacks = [{ x: 9, y: 5, layers: [0] }];
  h.fl.x = 5; h.fl.y = 5; h.fl.a = 0; h.fl.speed = 4;
  run(h, { up: true }, 3);
  const d = h.stacks[0].pen[0].dent;
  assert.ok(d && d.s.some((v) => v > 0), 'side crumpled by the truck');
}

// WebGL scene: pure geometry/camera maths (no GL context needed)
{
  const g = newGame(3);
  g.fl.x = 6; g.fl.y = 5; g.fl.a = 0;
  const view = { mode: 'chase', cabReturnMode: null, look: { yaw: 1 }, orbit: { yaw: 1 }, manualCab: true, touchManualCab: true };
  assert.equal(toggleCabinView(view), 'cabin', 'the touch cabin toggle enters cabin view');
  assert.equal(view.cabReturnMode, 'chase', 'cabin view remembers that it replaced chase mode');
  assert.equal(view.orbit.yaw, 1, 'cabin view keeps the previous chase orbit');
  assert.equal(view.look, null, 'entering cabin view clears stale head look');
  assert.equal(view.manualCab, false, 'entering cabin view resets manual keyboard look');
  assert.equal(view.touchManualCab, false, 'entering cabin view resets manual touch look');
  assert.equal(toggleCabinView(view), 'chase', 'leaving cabin restores chase mode');
  assert.equal(view.cabReturnMode, null, 'leaving cabin clears the remembered mode');
  view.mode = 'overview';
  assert.equal(toggleCabinView(view), 'cabin', 'the touch cabin toggle enters cabin view from overview');
  assert.equal(toggleCabinView(view), 'overview', 'leaving cabin restores overview mode');
  assert.ok(lookYawDelta(1, true) > 0 && lookYawDelta(-1, true) < 0, 'cabin right/left inputs turn the view in the matching direction');
  assert.equal(lookYawDelta(1, false), -1, 'overview drag direction is unchanged');
  const cam = povCamera(g, 800, 500);
  const uprightSeat = toWorld(g.fl, -0.75, 0);
  assert.ok(Math.abs(cam.eye[0] - uprightSeat.x) < 1e-9 && Math.abs(cam.eye[1] - uprightSeat.y) < 1e-9
    && Math.abs(cam.eye[2] - 1.05) < 1e-9, 'the driver sits upright at the default floor-fork view');
  const cameraDown = povCamera(g, 800, 500, { yaw: 0, pitch: -0.7 });
  const cameraUp = povCamera(g, 800, 500, { yaw: 0, pitch: 0.7 });
  assert.ok(cameraDown.eye[0] > cam.eye[0] && cameraDown.eye[2] < cam.eye[2], 'looking down also translates the camera forward and down');
  assert.ok(cameraUp.eye[0] > cam.eye[0] && cameraUp.eye[2] < cam.eye[2], 'looking up leans forward and down');
  const leanReach = camera => Math.hypot(camera.eye[0] - uprightSeat.x, camera.eye[1] - uprightSeat.y);
  const fullReach = leanReach(cameraUp);
  for (const [yaw, scale] of [[0, 0.5], [Math.PI / 4, 0.75], [-Math.PI / 4, 0.75],
    [Math.PI / 2, 1], [-Math.PI / 2, 1], [Math.PI, 1], [-Math.PI, 1], [2 * Math.PI, 0.5]]) {
    const down = povCamera(g, 800, 500, { yaw, pitch: -0.7 });
    const up = povCamera(g, 800, 500, { yaw, pitch: 0.7 });
    assert.ok(Math.abs(leanReach(down) - fullReach * scale) < 1e-9, 'downward reach follows the heading-relative limit');
    assert.ok(Math.abs(leanReach(up) - fullReach) < 1e-9 && Math.abs(up.eye[2] - cameraUp.eye[2]) < 1e-9,
      'upward lean is unchanged in every direction');
  }
  const almostDown = povCamera(g, 800, 500, { yaw: 0, pitch: -1e-8 });
  const almostUp = povCamera(g, 800, 500, { yaw: 0, pitch: 1e-8 });
  assert.ok(Math.hypot(...almostDown.eye.map((v, i) => v - almostUp.eye[i])) < 1e-7, 'lean is continuous through neutral pitch');
  g.fl.steer = FL.maxSteer;
  const steeringDown = povCamera(g, 800, 500, { yaw: 0, pitch: -0.7 });
  assert.ok(leanReach(steeringDown) > fullReach / 2 && leanReach(steeringDown) < fullReach * 0.75,
    'automatic steering head-turn contributes to the relative look direction');
  assert.ok(Math.abs(leanReach(povCamera(g, 800, 500, { yaw: 0, pitch: -0.7 }, false)) - fullReach / 2) < 1e-9,
    'manual cabin control does not include steering head-turn');
  g.fl.steer = 0;
  assert.ok(cameraUp.eye[0] < g.fl.x + FL.front && cameraUp.eye[2] > 0.6, 'the lean stays inside the truck and above the seat');
  const yawed = povCamera(g, 800, 500, { yaw: 1, pitch: 0.7 });
  const seat = toWorld(g.fl, -0.75, 0), reach = Math.hypot(cameraUp.eye[0] - seat.x, cameraUp.eye[1] - seat.y);
  assert.ok(Math.abs(yawed.eye[0] - seat.x - Math.cos(1) * reach) < 1e-9 &&
    Math.abs(yawed.eye[1] - seat.y - Math.sin(1) * reach) < 1e-9, 'head yaw rotates the lean before translating');
  g.fl.a = Math.PI / 2;
  const rotated = povCamera(g, 800, 500, { yaw: 0, pitch: 0.7 });
  assert.ok(Math.abs(rotated.eye[0] - g.fl.x) < 1e-9 && rotated.eye[1] > g.fl.y - 0.75, 'the lean follows the truck heading');
  const rotatedSeat = toWorld(g.fl, -0.75, 0);
  const rotatedDown = povCamera(g, 800, 500, { yaw: 0, pitch: -0.7 });
  assert.ok(Math.abs(Math.hypot(rotatedDown.eye[0] - rotatedSeat.x, rotatedDown.eye[1] - rotatedSeat.y) - fullReach / 2) < 1e-9,
    'the forward limit rotates with the truck');
  g.fl.a = 0;
  g.ef = 5;
  const raised = povCamera(g, 800, 500);
  assert.ok(raised.eye[0] > cam.eye[0] && raised.eye[2] < cam.eye[2], 'automatic upward fork tracking leans too');
  assert.ok(raised.eye[0] < g.fl.x + FL.front && raised.eye[2] > 0.6, 'maximum lean stays inside the truck and above the seat');
  assert.deepEqual(povCamera(g, 800, 500, { yaw: 0, pitch: 0.7 }).eye, raised.eye, 'the lean is bounded at steep pitches');
  g.ef = 0;
  const ov = overviewCamera(8, 5, 10, 800, 500);
  const cabinBlend = blendCameras(cam, ov, 0.5);
  assert.ok(cam.pose && cabinBlend.pose, 'cabin and overview cameras can be blended smoothly');
  assert.ok(cabinBlend.pose.f2h > cam.pose.f2h && cabinBlend.pose.f2h < ov.pose.f2h, 'camera transitions interpolate vertical field of view');
  assert.ok(ceilingClip({ eye: [0, 0, CEILING_HIDE_Z + 0.1] }), 'the ceiling is clipped while a transition camera is above it');
  assert.ok(!ceilingClip({ eye: [0, 0, CEILING_HIDE_Z - 0.1] }), 'the ceiling is restored once the transition camera is below the threshold');
  assert.equal(renderMode('pov', { eye: [0, 0, CEILING_HIDE_Z + 0.1] }), 'ov', 'transition cameras above the ceiling use clear overview lighting');
  assert.equal(renderMode('pov', { eye: [0, 0, CEILING_HIDE_Z - 0.1] }), 'pov', 'real cabin cameras keep cabin fog');
  const ahead = projectPoint(cam.vp, g.fl.x + 6, g.fl.y, 0.5, 800, 500);
  assert.ok(ahead && Math.abs(ahead[0] - 400) < 1, 'a point straight ahead projects to the screen centre');
  assert.equal(projectPoint(cam.vp, g.fl.x - 6, g.fl.y, 0.5, 800, 500), null, 'points behind the eye are not projected');
  g.fl.steer = FL.maxSteer / 2;
  const straight = projectPoint(povCamera(g, 800, 500, null, false).vp, g.fl.x + 6, g.fl.y, 0.5, 800, 500);
  const headTurned = projectPoint(povCamera(g, 800, 500, null, true).vp, g.fl.x + 6, g.fl.y, 0.5, 800, 500);
  assert.ok(straight && headTurned && Math.abs(straight[0] - 400) < 1 && Math.abs(headTurned[0] - straight[0]) > 10, 'controller cabin mode disables steering head-turn while keyboard mode retains it');
  const manual = { mode: 'cabin', look: { yaw: 0.5, pitch: 0.1 }, manualCab: true };
  const pose = cameraLook(manual);
  assert.equal(pose.autoHead, false, 'manual look disables automatic head turning');
  const steeringManual = povCamera(g, 800, 500, pose, pose.autoHead).pose;
  g.fl.steer = 0;
  assert.deepEqual(steeringManual, povCamera(g, 800, 500, pose, pose.autoHead).pose,
    'steering does not change the manually selected look');
  toggleCabinView(manual); toggleCabinView(manual);
  assert.equal(cameraLook(manual).autoHead, true, 're-entering the cabin restores automatic head turning');
  assert.equal(cameraLook({ mode: 'cabin', gamepadCab: true }).autoHead, false, 'controller behavior stays unchanged');
  assert.equal(cameraLook({ mode: 'cabin', touchManualCab: true }).autoHead, false, 'manual touch behavior stays unchanged');
  g.fl.steer = 0;
  const left = projectPoint(cam.vp, g.fl.x + 6, g.fl.y - 2, 0.5, 800, 500);
  assert.ok(left[0] < 400, 'world -y is left of a forklift heading +x (screen-right is the forklift right)');
  const c = projectPoint(ov.vp, 8, 5, 0, 800, 500);
  assert.ok(Math.abs(c[0] - 400) < 1 && Math.abs(c[1] - 250) < 1, 'overview centres its target');
  const up = projectPoint(ov.vp, 8, 3, 0, 800, 500), down = projectPoint(ov.vp, 8, 7, 0, 800, 500);
  assert.ok(up[1] < c[1] && down[1] > c[1], 'default overview has -y up the screen');
  for (const a of [0, 1.2, -2.5]) {
    g.fl.a = a;
    const ch = chaseCamera(g, 800, 500);
    const fx = g.fl.x, fy = g.fl.y, hx = Math.cos(a), hy = Math.sin(a);
    const here = projectPoint(ch.vp, fx, fy, 0, 800, 500), ahead = projectPoint(ch.vp, fx + hx * 2, fy + hy * 2, 0, 800, 500);
    assert.ok(ahead[1] < here[1] && Math.abs(ahead[0] - here[0]) < 1, 'chase camera: the forklift heading is straight up the screen');
    assert.ok(chaseTiles(0) > 34 && chaseTiles(100) === 7 && chaseZoom(chaseTiles(40)) === 40, 'chase zoom range: fully in = 7 tiles, out = 80% smaller');
    assert.ok((ch.eye[0] - fx) * hx + (ch.eye[1] - fy) * hy < 0 && ch.eye[2] > 1, 'chase camera sits behind and above the forklift');
  }
  {
    g.fl.a = 0.7;
    for (const cam of [chaseCamera(g, 800, 500), chaseCamera(g, 800, 500, 11, 0.7, { yaw: 0, tilt: 1.4 })]) {
      const fp = groundFootprint(cam), [tl, tr, br, bl] = fp;
      assert.ok(fp.every((q) => q.every(Number.isFinite)), 'footprint corners are finite');
      assert.ok(Math.hypot(tl[0] - tr[0], tl[1] - tr[1]) > Math.hypot(bl[0] - br[0], bl[1] - br[1]), 'footprint is wider far than near');
      const inside = fp.every((q, i) => { const n = fp[(i + 1) % 4], o = fp[(i + 2) % 4]; return (n[0] - q[0]) * (g.fl.y - q[1]) - (n[1] - q[1]) * (g.fl.x - q[0]) >= 0 === ((n[0] - q[0]) * (o[1] - q[1]) - (n[1] - q[1]) * (o[0] - q[0]) >= 0); });
      assert.ok(inside, 'footprint contains the forklift');
    }
    const tm = toWorld(g.fl, (FL.tineX0 + FL.tineX1) / 2, 0);
    const sprung = chaseCamera(g, 800, 500, 11, 0.2), orb = chaseCamera(g, 800, 500, 11, 0.7, { yaw: 1.5, tilt: 0.6 });
    const ahead = projectPoint(sprung.vp, tm.x + Math.cos(0.2), tm.y + Math.sin(0.2), 0, 800, 500), mid = projectPoint(sprung.vp, tm.x, tm.y, 0, 800, 500);
    assert.ok(ahead[1] < mid[1], 'chase camera follows the sprung heading, not the forklift heading');
    const ang = Math.atan2(orb.eye[1] - tm.y, orb.eye[0] - tm.x), want = 0.7 + 1.5 + Math.PI;
    assert.ok(Math.abs(Math.atan2(Math.sin(ang - want), Math.cos(ang - want))) < 0.5, 'chase orbit swings the camera around the tines');
  }
  for (const mode of ['pov', 'ov']) {
    const s = staticMeshes(g, mode);
    assert.equal(staticMeshes(g, mode), s, 'static meshes are cached per game state');
    assert.ok(s.opaque.count > 0 && s.opaque.count % 3 === 0, 'static opaque triangles');
    const d = dynamicMeshes(g, mode, cam.eye);
    assert.ok(d.opaque.count > 0 && d.opaque.floats().length === d.opaque.count * 10, 'dynamic mesh floats match the vertex stride');
  }
  console.log('gl scene ok');
}

// Closed wall doors enter the light height map; chargers and the mast do not become full-height blockers.
{
  const g = newGame(1);
  g.walls = [
    { x: 2, y: 3, w: 1, h: 2 },
    { x: 5, y: 3, w: 1, h: 1, charger: true },
    { x: 7, y: 3, w: 1, h: 1, roller: true },
    { x: 9, y: 3, w: 1, h: 1, mast: true },
  ];
  const mesh = staticMeshes(g, 'ov').lightOccluders, v = mesh.floats();
  assert.equal(mesh.count, 12);
  assert.ok(Array.from({ length: mesh.count }, (_, i) => v[i * 10 + 2]).every((z) => z === WALL_LIGHT_OCCLUDER_Z));
  const corners = [...new Set(Array.from({ length: mesh.count }, (_, i) => `${v[i * 10]},${v[i * 10 + 1]}`))].sort();
  assert.deepEqual(corners, ['2,3', '2,5', '3,3', '3,5', '7,3', '7,4', '8,3', '8,4']);
}

// Inner and outer mast pieces do not share their exposed caps.
{
  class MastMesh extends Mesh {
    constructor() { super(); this.parts = []; this.inner = []; }
    append(mesh, ...args) {
      if (Math.abs(mesh.a[6] - 1 / 3) < 1e-6) {
        const bounds = [0, 1, 2].map(axis => {
          const values = [];
          for (let i = axis; i < mesh.n; i += 10) values.push(mesh.a[i]);
          return [Math.min(...values), Math.max(...values)];
        });
        this.parts.push(bounds);
      }
      super.append(mesh, ...args);
    }
    cuboid(...args) {
      if (args[7] === '#8a8f96') this.inner.push(args);
      super.cuboid(...args);
    }
  }
  {
    const g = newGame(1); Object.assign(g.fl, { x: 0, y: 0, a: 0 }); g.hf = 0;
    const mesh = new MastMesh(); addGLForklift(mesh, g);
    const outer = mesh.parts.filter(p => Math.abs(p[2][0] - 0.5) < 1e-6);
    assert.equal(outer.length, 2);
    assert.equal(mesh.inner.length, 2);
    for (const inner of mesh.inner) {
      assert.ok(inner[5] > outer[0][2][0] && inner[6] > outer[0][2][1], 'mast caps are separated');
    }
    assert.equal(mesh.parts.length, 2, 'no bar remains between the mast and roof');
  }
  for (const height of [0, 0.99, 1, 1.01, 2, 5]) {
    const g = newGame(1); Object.assign(g.fl, { x: 0, y: 0, a: 0 }); g.hf = height;
    const mesh = new MastMesh(), forks = [];
    addGLForklift(mesh, g);
    addGLForks({ cuboid: (...p) => forks.push(p) }, g);
    assert.ok(!forks.some(p => p[7] === '#8a8f96' && Math.abs(p[1]) < 1e-6 && p[4] < 0.05 && p[6] - p[5] > 0.2),
      'no central mast rod hangs below the raised carriage');
    const bounds = ([x, y, , hx, hy, z0, z1]) => [[x - hx, x + hx], [y - hy, y + hy], [z0, z1]];
    const mast = [...mesh.parts, ...mesh.inner.map(bounds)];
    for (const a of forks.map(bounds)) for (const b of mast) for (let axis = 0; axis < 3; axis++) {
      const u = (axis + 1) % 3, v = (axis + 2) % 3;
      const overlap = k => Math.min(a[k][1], b[k][1]) - Math.max(a[k][0], b[k][0]);
      for (const side of [0, 1])
        assert.ok(Math.abs(a[axis][side] - b[axis][side]) > 1e-6 || overlap(u) <= 1e-6 || overlap(v) <= 1e-6,
          `fork height ${height}: carriage and mast overlap on axis ${axis}`);
    }
  }
}

// Rear body clearance accommodates both steering directions and wheel rotation.
{
  class WheelMesh extends Mesh {
    constructor() { super(); this.body = null; this.rearWheels = []; }
    append(mesh, ...args) {
      if (!this.body) this.body = mesh;
      super.append(mesh, ...args);
    }
    wheel(...args) {
      const start = this.n;
      super.wheel(...args);
      if (args[4] === 0.17) this.rearWheels.push(this.a.slice(start, this.n));
    }
  }
  const g = newGame(1); Object.assign(g.fl, { x: 0, y: 0, a: 0 });
  for (const steer of [-FL.maxSteer, -0.6, 0, 0.6, FL.maxSteer]) for (const roll of [0, 0.07, 0.14]) {
    g.fl.steer = steer; g.fl.roll = roll;
    const mesh = new WheelMesh(); addGLForklift(mesh, g);
    const edge = [];
    for (let i = 0; i < mesh.body.n; i += 10)
      if (Math.abs(mesh.body.a[i] - FL.back) < 1e-5) edge.push(Math.abs(mesh.body.a[i + 1]));
    const width = Math.max(...edge);
    assert.ok(width < FL.halfW, 'rear body is narrower than the front');
    const narrowedEnd = Math.max(...Array.from({ length: mesh.body.count }, (_, i) => i * 10)
      .filter(i => Math.abs(Math.abs(mesh.body.a[i + 1]) - width) < 1e-5)
      .map(i => mesh.body.a[i]));
    assert.ok(narrowedEnd > -FL.L + Math.hypot(0.17, 0.1), 'narrowing covers the entire turning wheel');
    for (const wheel of mesh.rearWheels) for (let i = 0; i < wheel.length; i += 10)
      assert.ok(Math.abs(wheel[i + 1]) > width, 'rear wheel stays outside the chassis');
  }
}

// Shared rigid geometry keeps each truck's palette, pose, and lift.
{
  const { addForklift: freshModel } = await import('../js/gl/models.js?shared-geometry-test');
  const originalCuboid = Mesh.prototype.cuboid;
  let cuboids = 0;
  Mesh.prototype.cuboid = function (...args) { cuboids++; return originalCuboid.apply(this, args); };
  try {
    const first = newGame(1), second = newGame(1);
    second.truck.color = 1;
    freshModel(new Mesh(), first);
    const cold = cuboids;
    cuboids = 0;
    freshModel(new Mesh(), second);
    assert.ok(cuboids < cold, 'another truck reuses rigid geometry rather than building it again');
  } finally {
    Mesh.prototype.cuboid = originalCuboid;
  }

  const g = newGame(1), other = truckView(g, addTruck(g, 'Other', 1));
  const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, `${a} differs from ${b}`);
  const vertices = (mesh, color) => {
    const rgb = parseColor(color), result = [];
    for (let i = 0; i < mesh.n; i += 10)
      if (rgb.slice(0, 3).every((v, j) => Math.abs(mesh.a[i + 6 + j] - v) < 1e-6))
        result.push(Array.from(mesh.a.slice(i, i + 10)));
    return result;
  };
  const model = (t) => { const m = new Mesh(); addGLForklift(m, t); return m; };
  Object.assign(g.fl, { x: 0, y: 0, a: 0 });
  Object.assign(other.fl, { x: 12, y: 8, a: Math.PI / 2 });
  other.truck.perchZ = 2;
  const lift = liftedHf(other) * LEVEL_H;
  {
    const local = vertices(model(g), truckColor(0).body);
    const remote = vertices(model(other), truckColor(1).body);
    assert.ok(local.length > 0);
    assert.equal(remote.length, local.length);
    for (let i = 0; i < local.length; i++) {
      close(remote[i][0], 12 - local[i][1]);
      close(remote[i][1], 8 + local[i][0]);
      close(remote[i][2], lift + local[i][2]);
      close(remote[i][3], -local[i][4]);
      close(remote[i][4], local[i][3]);
      close(remote[i][5], local[i][5]);
    }
  }
  g.stacks = [];
  g.ghostPairs = [[0, 1]];
  g.popVis = { 1: { kind: 'in', t: g.clock } };
  const reference = vertices(model(other), truckColor(1).body);
  const ghost = vertices(dynamicMeshes(g, 'ov', [0, 0]).trans, truckColor(1).body).filter(v => v[2] >= lift);
  const scale = truckPopScale(g, 1);
  assert.equal(ghost.length, reference.length);
  for (let i = 0; i < ghost.length; i++) {
    close(ghost[i][0], other.fl.x + (reference[i][0] - other.fl.x) * scale);
    close(ghost[i][1], other.fl.y + (reference[i][1] - other.fl.y) * scale);
    close(ghost[i][2], lift + (reference[i][2] - lift) * scale);
    close(ghost[i][9], 0.4);
  }
}

// Front roof lamps keep their exposed lenses inside body-coloured housings.
{
  const g = newGame(1);
  Object.assign(g.fl, { x: 0, y: 0, a: 0 });
  setThemeMode('dark');
  try {
    const mesh = new Mesh();
    addGLForklift(mesh, g);
    const body = parseColor(truckColor(g.truck.color).body).slice(0, 3);
    const housingYs = new Set(), lensYs = new Set(), nearLamps = (i) =>
      Math.abs(mesh.a[i + 2] - ROOF_LAMP_Z) < 0.1 && Math.abs(mesh.a[i + 1]) > 0.4 && Math.abs(mesh.a[i + 1]) < 0.6;
    for (let i = 0; i < mesh.n; i += 10) {
      const y = mesh.a[i + 1], rgb = mesh.a.slice(i + 6, i + 9);
      if (nearLamps(i) && body.every((v, j) => Math.abs(rgb[j] - v) < 1e-6)) housingYs.add(Math.sign(y));
      if (nearLamps(i) && mesh.a[i] > 0.08 && rgb.every((v, j) => Math.abs(v - parseColor('#fff4cf')[j]) < 1e-6))
        lensYs.add(Math.sign(y));
    }
    assert.deepEqual([...housingYs].sort(), [-1, 1], 'each lamp has a body-coloured housing');
    assert.deepEqual([...lensYs].sort(), [-1, 1], 'both forward-facing lenses remain visible');
  } finally {
    setThemeMode('light');
  }
}

// Driver pose follows cabin look and controls; only the viewed cabin driver hides their head.
{
  const g = newGame(1);
  Object.assign(g.fl, { x: 8, y: 8, a: 0 });
  const vertices = (mesh, color) => {
    const c = parseColor(color), out = [];
    for (let i = 0; i < mesh.n; i += 10)
      if (c.slice(0, 3).every((v, j) => Math.abs(mesh.a[i + 6 + j] - v) < 1e-6)) out.push([...mesh.a.slice(i, i + 3)]);
    return out;
  };
  const driver = (cam, hide = false) => { const m = new Mesh(); addDriver(m, g, cam, hide); return m; };
  const cam = povCamera(g, 800, 500), initial = driver(cam);
  const bodyAxis = [0, 1, 2].map(i => initial.a[10 + i] - initial.a[i]);
  assert.ok(Math.abs(bodyAxis[0]) < 1e-6 && Math.abs(bodyAxis[1]) < 1e-6 && bodyAxis[2] > 0,
    'the driver torso is straight when the forks are down');
  const centerOf = points => [0, 1, 2].map(i => (Math.min(...points.map(p => p[i])) + Math.max(...points.map(p => p[i]))) / 2);
  const wheel = centerOf(vertices(initial, '#262b30')), knob = centerOf(vertices(initial, '#25292c'));
  const targetX = g.fl.x - 0.75 + (0.20 + 0.75) * 2 / 3;
  assert.ok(Math.abs(wheel[0] - targetX) < 1e-6 && Math.abs(knob[0] - targetX) < 1e-6,
    'wheel and lever are one third closer to the seated torso');
  assert.ok(Math.abs(wheel[1] - (g.fl.y - 0.08 * 2 / 3)) < 1e-6
    && Math.abs(knob[1] - (g.fl.y + 0.34 * 2 / 3)) < 1e-6, 'controls also move inward toward the torso');
  const skin = vertices(initial, '#d4a074');
  const leftHand = centerOf(skin.slice(-96, -60)), rightHand = centerOf(skin.slice(-36));
  assert.ok(Math.hypot(leftHand[0] - wheel[0], leftHand[1] - wheel[1], leftHand[2] - wheel[2] - 0.13) < 1e-6
    && Math.hypot(...rightHand.map((v, i) => v - knob[i])) < 1e-6, 'hands stay on the relocated controls');
  const range = (points, axis) => [Math.min(...points.map(p => p[axis])), Math.max(...points.map(p => p[axis]))];
  const handBounds = [0, 1, 2].map(i => range(skin.slice(-36), i));
  const knobBounds = [0, 1, 2].map(i => range(vertices(initial, '#25292c'), i));
  assert.ok([0, 1, 2].every(i => knobBounds[i].every((v, j) => Math.abs(v - handBounds[i][j]) > 1e-4)),
    'the lever knob and hand do not share exposed planes');
  const wheelX = range(vertices(initial, '#262b30'), 0), spokeX = range(vertices(initial, '#737a7e'), 0);
  assert.ok(spokeX[0] > wheelX[0] && spokeX[1] < wheelX[1], 'steering spokes do not share the rim faces');
  assert.ok(vertices(initial, '#e8be43').length, 'external driver has a hard hat');
  assert.equal(vertices(initial, '#30211b').length, 18, 'external driver has two eyes and a mouth');
  assert.equal(vertices(driver(cam, true), '#e8be43').length, 0, 'local cabin omits the head');
  assert.equal(vertices(driver(cam, true), '#30211b').length, 0, 'local cabin omits the face');
  assert.deepEqual(vertices(driver(cam, true), '#e8932d'), vertices(initial, '#e8932d'), 'torso and arms remain in the cabin');
  const turned = driver(povCamera(g, 800, 500, { yaw: 0.8, pitch: 0.7 }));
  assert.notDeepEqual(vertices(initial, '#e8be43'), vertices(turned, '#e8be43'), 'head follows the yawed and leaning cabin camera');
  const fixed = { ...cam, pose: { ...cam.pose, f: [1, 0, 0], r: [0, 1, 0], u: [0, 0, 1] } };
  const pitched = { ...fixed, pose: { ...fixed.pose, f: [Math.cos(0.6), 0, Math.sin(0.6)], u: [-Math.sin(0.6), 0, Math.cos(0.6)] } };
  const flatHat = vertices(driver(fixed), '#e8be43'), pitchedHat = vertices(driver(pitched), '#e8be43');
  assert.ok(flatHat.slice(24, 30).every(v => Math.abs(v[2] - flatHat[24][2]) < 1e-6));
  assert.notEqual(pitchedHat[24][2], pitchedHat[25][2], 'head and hat pitch, not just translate, with the camera');
  assert.notDeepEqual(vertices(driver(fixed), '#30211b'), vertices(driver(pitched), '#30211b'), 'face follows head pitch');
  const twisted = { ...fixed, pose: { ...fixed.pose, f: [Math.cos(0.8), Math.sin(0.8), 0], r: [-Math.sin(0.8), Math.cos(0.8), 0] } };
  assert.notDeepEqual(vertices(driver(fixed), '#e8932d').slice(0, 24),
    vertices(driver(twisted), '#e8932d').slice(0, 24), 'torso rotates with yaw even without eye movement');
  const torso = driver(twisted);
  const axis = [0, 1, 2].map(i => torso.a[10 + i] - torso.a[i]), length = Math.hypot(...axis);
  assert.ok(axis.reduce((sum, v, i) => sum + v / length * torso.a[24 * 10 + 3 + i], 0) > 0.999,
    'torso has a top lid perpendicular to its leaning axis');
  assert.notDeepEqual(vertices(driver(fixed), '#30211b'), vertices(driver(twisted), '#30211b'), 'face follows head yaw');
  g.fl.steer = FL.maxSteer / 8;
  assert.notDeepEqual(vertices(initial, '#d4a074'), vertices(driver(cam), '#d4a074'), 'steering moves the hand around the wheel');
  const before = driver(cam);
  g.clock += 0.1; g.hf += 0.2; g.hy = g.hf;
  const raising = driver(cam), sameFrame = driver(cam);
  assert.notDeepEqual(vertices(before, '#25292c'), vertices(raising, '#25292c'), 'raising the forks moves the lever');
  assert.deepEqual(vertices(raising, '#25292c'), vertices(sameFrame, '#25292c'), 'multiple views share lever motion');
  g.clock += 0.1; g.hf -= 0.2; g.hy = g.hf;
  assert.notDeepEqual(vertices(raising, '#25292c'), vertices(driver(cam), '#25292c'), 'lowering moves the lever the other way');
  g.clock += 0.1;
  assert.notDeepEqual(vertices(driver(cam), '#25292c'), vertices(raising, '#25292c'), 'lever returns to neutral when stopped');

  const other = truckView(g, addTruck(g, 'Other', 1));
  Object.assign(other.fl, { x: 12, y: 8, a: 0 });
  g.ghostPairs = [];
  setBareForks(false);
  const cabin = dynamicMeshes(g, 'pov', cam.eye, cam).opaque;
  const hats = vertices(cabin, '#e8be43');
  assert.ok(hats.length && hats.every(([x]) => x > 10), 'another truck keeps its driver in the local cabin view');
  const defaultHat = vertices(dynamicMeshes(g, 'ov', cam.eye).opaque, '#e8be43').filter(([x]) => x > 10);
  other.truck.cameraLook = { yaw: 0.7, pitch: 0.5, autoHead: false };
  const overviewHat = vertices(dynamicMeshes(g, 'ov', cam.eye).opaque, '#e8be43').filter(([x]) => x > 10);
  const cabinHat = vertices(dynamicMeshes(g, 'pov', cam.eye, cam).opaque, '#e8be43');
  assert.notDeepEqual(overviewHat, defaultHat, 'another driver follows their cabin camera');
  assert.deepEqual(cabinHat, overviewHat, 'other driver pose is consistent across views');
  other.truck.cameraLook = null;
  assert.deepEqual(vertices(dynamicMeshes(g, 'ov', cam.eye).opaque, '#e8be43').filter(([x]) => x > 10), defaultHat, 'leaving cabin restores default pose');
  setBareForks(true);
  assert.ok(vertices(dynamicMeshes(g, 'pov', cam.eye, cam).opaque, '#e8be43').length, 'bare forks preserves other drivers');
  setBareForks(false);
}

// The viewed driver uses the cabin pose while other views receive the chase pose.
{
  const g = newGame(1);
  Object.assign(g.fl, { x: 8, y: 8, a: 0.3, steer: 0.5 });
  g.ef = 1;
  g.stacks = [];
  const other = truckView(g, addTruck(g, 'Other', 1));
  Object.assign(other.fl, { x: 12, y: 8, a: 0 });
  const face = (mesh, otherTruck = false) => {
    const color = parseColor('#30211b'), vertices = [];
    for (let i = 0; i < mesh.n; i += 10)
      if (color.slice(0, 3).every((v, j) => Math.abs(mesh.a[i + 6 + j] - v) < 1e-6)
        && (otherTruck ? mesh.a[i] > 10 : mesh.a[i] < 10)) vertices.push(Array.from(mesh.a.slice(i, i + 6)));
    return vertices;
  };
  const defaultOther = face(dynamicMeshes(g, 'ov', [0, 0]).opaque, true);
  const cabinCam = povCamera(g, 1, 1);
  assert.deepEqual(chaseDriverCamera(g), cabinCam, 'local chase driver uses the cabin camera pose');
  let firstRemote = null;
  for (const yaw of [0, Math.PI / 2, -Math.PI / 2]) {
    const cam = chaseCamera(g, 800, 500, 7, g.fl.a, { yaw, tilt: CHASE_TILT });
    const driverCam = syncedChaseDriverCamera(g, chaseCameraLook(cam));
    assert.ok(Math.abs(driverCam.pose.f[2]) < Math.abs(cam.pose.f[2]), 'driver looks more horizontally than the chase camera');
    assert.ok(Math.abs(Math.atan2(driverCam.pose.f[1], driverCam.pose.f[0]) - Math.atan2(cam.pose.f[1], cam.pose.f[0])) < 1e-6,
      'driver keeps the chase camera heading');
    assert.deepEqual(driverCam.eye, povCamera(g, 1, 1, null, false).eye, 'driver stays in the cab rather than moving to the chase camera');
    g.truck.cameraLook = chaseCameraLook(cam);
    const mesh = dynamicMeshes(g, 'ov', cam.eye, chaseDriverCamera(g)).opaque, own = face(mesh);
    assert.equal(own.length, 18, 'driver face remains visible');
    assert.ok(own.every((v) => cabinCam.pose.f.every((component, i) => Math.abs(v[i + 3] - component) < 1e-6)),
      'viewed driver follows the cabin direction despite the shared chase look');
    assert.deepEqual(face(mesh, true), defaultOther, 'other drivers retain their own pose');
    other.truck.cameraLook = chaseCameraLook(cam);
    const shared = face(dynamicMeshes(g, 'ov', cam.eye).opaque, true);
    assert.ok(shared.every((v) => driverCam.pose.f.every((component, i) => Math.abs(v[i + 3] - component) < 1e-6)),
      'other views render the synchronized chase direction');
    other.truck.cameraLook = null;
    if (firstRemote) assert.notDeepEqual(shared, firstRemote, 'other views follow the chase orbit');
    else firstRemote = shared;
  }
}

// The same full forklift, including its cream roof detail, is present in cabin and overview.
{
  const g = newGame(1);
  g.fl.x = 8; g.fl.y = 8; g.fl.a = 0;
  g.stacks = [];
  const cam = povCamera(g, 800, 500);
  const cabin = dynamicMeshes(g, 'pov', cam.eye, cam).opaque;
  const overview = dynamicMeshes(g, 'ov', cam.eye, cam).opaque;
  const vertices = (mesh, color) => {
    const c = parseColor(color), out = [];
    for (let i = 0; i < mesh.n; i += 10)
      if (c.slice(0, 3).every((v, j) => Math.abs(mesh.a[i + 6 + j] - v) < 1e-6))
        out.push(Array.from(mesh.a.slice(i, i + 10)));
    return out;
  };
  for (const color of [truckColor(0).body, truckColor(0).roof, truckColor(0).counter, '#37474f', '#8a8f96']) {
    assert.ok(vertices(cabin, color).length, `cabin retains ${color} geometry`);
    assert.deepEqual(vertices(cabin, color), vertices(overview, color), `forklift ${color} geometry matches the overview`);
  }
  const v = cabin.floats();
  let hasInnerRoof = false;
  for (let i = 0; i < v.length; i += 30) {
    const xs = [v[i] - 8, v[i + 10] - 8, v[i + 20] - 8], ys = [v[i + 1] - 8, v[i + 11] - 8, v[i + 21] - 8];
    if ([0, 10, 20].every((o) => Math.abs(v[i + o + 2] - 1.35) < 1e-5 && v[i + o + 5] === -1)
      && Math.min(...xs) < -1.1 && Math.max(...xs) > 0
      && Math.min(...ys) < -0.4 && Math.max(...ys) > 0.4) {
      hasInnerRoof = true;
      break;
    }
  }
  assert.ok(hasInnerRoof, 'the solid roof has a broad downward-facing ceiling panel');
}

// Roof display: hue-shifted 14-segment glyph (yellow truck red) on the cream roof detail in overview/chase,
// never in cabin; all fourteen segments ghost when unlit, paler and thinner than the lit ones.
{
  const g = newGame(1);
  g.fl.x = 8; g.fl.y = 8; g.fl.a = 0; g.fl.speed = 0; g.fl.gear = 'D'; g.carried = null;
  const stack = (layers) => ({ x: 10.2, y: 8, layers, rots: layers.map(() => 0), pen: layers.map(() => ({ crash: 0, sq: 0 })), a: 0, offs: layers.map(() => ({ x: 0, y: 0 })) });
  const segVerts = (mesh, slot, color = truckSegmentColor) => {
    const c = color(slot);
    let n = 0;
    for (let i = 0; i < mesh.n; i += 10)
      if (mesh.a[i + 2] > 1.44 && c.slice(0, 3).every((v, j) => Math.abs(mesh.a[i + 6 + j] - v) < 1e-6)) n++;
    return n;
  };
  const expected = ['#fa4242', '#e953ac', '#51ebd4', '#a8dd5f'];
  for (let slot = 0; slot < 4; slot++) {
    const hex = '#' + truckSegmentColor(slot).slice(0, 3).map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
    assert.equal(hex, expected[slot], `truck ${slot} segment colour is body hue - 37.1 degrees`);
  }
  const ghostExpected = ['#ead1d1', '#ead1e0', '#d1eae7', '#e0ead1'];
  for (let slot = 0; slot < 4; slot++) {
    const hex = '#' + truckGhostColor(slot).slice(0, 3).map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
    assert.equal(hex, ghostExpected[slot], `truck ${slot} ghost colour is a pale tint of the segment hue`);
  }
  g.stacks = [stack([1, 2, 3, 4])];
  const ov = dynamicMeshes(g, 'ov', [8, 8]).opaque;
  const pov = dynamicMeshes(g, 'pov', [8, 8]).opaque;
  assert.equal(segVerts(ov, 0), 5 * 12, 'overview: digit 4 = F B N J C, five lit segments, empty forks');
  assert.equal(segVerts(ov, 0, truckGhostColor), 9 * 12, 'digit 4: the other nine segments ghost');
  assert.equal(segVerts(pov, 0), 0, 'cabin view: no roof digit');
  assert.equal(segVerts(pov, 0, truckGhostColor), 0, 'cabin view: no ghost either');
  const cream = parseColor('#fff3c4');
  let creamVerts = 0;
  for (let i = 0; i < ov.n; i += 10)
    if (Math.abs(ov.a[i + 2] - 1.47) < 1e-6 && cream.slice(0, 3).every((v, j) => Math.abs(ov.a[i + 6 + j] - v) < 1e-6)) creamVerts++;
  assert.ok(creamVerts > 0, 'cream roof detail backdrop is back under the digit');
  g.stacks = [stack([1])];
  assert.equal(segVerts(dynamicMeshes(g, 'ov', [8, 8]).opaque, 0), 3 * 12, 'digit 1 = H B C, three lit segments');
  assert.equal(segVerts(dynamicMeshes(g, 'ov', [8, 8]).opaque, 0, truckGhostColor), 11 * 12, 'digit 1: eleven ghost segments');
  g.stacks = [];
  const off = dynamicMeshes(g, 'ov', [8, 8]).opaque;
  assert.equal(segVerts(off, 0), 0, 'empty zone: no lit segments');
  assert.equal(segVerts(off, 0, truckGhostColor), 14 * 12, 'empty zone: full 14-segment ghost on the cream detail');
  g.stacks = [stack([1, 2, 3, 4, 5])];
  g.truck.color = 3;
  assert.equal(segVerts(dynamicMeshes(g, 'ov', [8, 8]).opaque, 3), 6 * 12, 'green truck: lime digit 5 = A F N J C D');
  g.truck.color = 0;
}

// Roof glyph table: Gnutt's font chart digits and one inner segment per arrow direction.
{
  assert.deepEqual(
    Object.fromEntries(['off', 0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((k) => [k, ROOF_GLYPHS[k]])),
    { off: '', 0: 'ABCDEFHM', 1: 'HBC', 2: 'ABNJED', 3: 'ABJCD', 4: 'FBNJC', 5: 'AFNJCD', 6: 'AFNJECD', 7: 'ABC', 8: 'AFBNJECD', 9: 'AFBNJCD' },
    'digit segment sets follow the font chart (1 = H B C, 3 has N off, 7 = A B C, 0 lights H and M)');
  assert.deepEqual(
    Object.fromEntries(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'].map((k) => [k, ROOF_GLYPHS[k]])),
    { N: 'G', NE: 'H', E: 'J', SE: 'K', S: 'L', SW: 'M', W: 'N', NW: 'P' },
    'each arrow direction lights exactly one inner segment');
  assert.equal(ROOF_GLYPHS.X, 'PHMK', 'arrival X lights all four inner diagonals');
}

// Roof navigation arrow: simultaneous digit/nav channels, sectors, hysteresis, reverse, arrival X.
{
  const mk = (zone) => ({
    status: 'play', clock: 0, truck: {},
    fl: { x: 10, y: 10, a: 0, speed: 0, steer: 0, gear: 'D' },
    carried: [1], carriedPen: [{ crash: 0, sq: 0 }], carriedOffs: [{ x: 0, y: 0 }], carriedRel: 0,
    stacks: [], zones: [zone], rooms: [], doors: [],
  });
  // Heading +x is the glyph top (N); +y is the glyph right (E).
  for (const [dir, dx, dy] of [['N', 8, 0], ['NE', 8, 8], ['E', 0, 8], ['SE', -8, 8],
    ['S', -8, 0], ['SW', -8, -8], ['W', 0, -8], ['NW', 8, -8]])
    assert.deepEqual(roofGlyphs(mk({ x: 10 + dx, y: 10 + dy, color: 1, count: 1 })), { digit: null, nav: dir, alt: null, park: null }, `zone ${dir} of the truck lights the ${dir} segment`);
  const g = mk({ x: 18, y: 10, color: 1, count: 1 });
  assert.deepEqual(roofGlyphs(g), { digit: null, nav: 'N', alt: null, park: null }, 'single-colour cargo guides toward its zone');
  g.stacks = [{ x: 12.2, y: 10, layers: [1, 2, 3], rots: [0, 0, 0], pen: [{}, {}, {}], a: 0, offs: [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }] }];
  assert.deepEqual(roofGlyphs(g), { digit: '3', nav: 'N', alt: null, park: null }, 'a stack in the sensor zone shows digit and arrow together');
  g.fl.gear = 'R';
  assert.deepEqual(roofGlyphs(g), { digit: null, nav: 'N', alt: null, park: null }, 'in reverse the digit is off but the arrow lives');
  g.fl.gear = 'D'; g.stacks = [];
  g.zones = [{ x: 13.3, y: 10, color: 1, count: 1 }];
  assert.deepEqual(roofGlyphs(g), { digit: null, nav: 'N', alt: null, park: null }, 'just beyond the arrival radius the arrow still guides');
  assert.equal('zone' in gpsTargets(g), false, 'no dashboard zone channel beyond the arrival radius either');
  g.zones = [{ x: 13.225, y: 10, color: 1, count: 1 }];
  assert.deepEqual(roofGlyphs(g), { digit: null, nav: 'X', alt: null, park: null }, 'exactly four tiles from the body centre is arrival: X marks the spot');
  assert.equal('zone' in gpsTargets(g), false, 'arrival shows as the X on the displays, not a dashboard arrow');
  g.zones = [{ x: 12, y: 10, color: 1, count: 1 }];
  assert.deepEqual(roofGlyphs(g), { digit: null, nav: 'X', alt: null, park: null }, 'inside the arrival radius the X shows, not ghost');
  g.stacks = [{ x: 12.2, y: 10, layers: [1, 2, 3], rots: [0, 0, 0], pen: [{}, {}, {}], a: 0, offs: [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }] }];
  assert.deepEqual(roofGlyphs(g), { digit: '3', nav: 'X', alt: null, park: null }, 'a stack in the sensor zone shows digit and arrival X together');
  g.fl.gear = 'R';
  assert.deepEqual(roofGlyphs(g), { digit: null, nav: 'X', alt: null, park: null }, 'in reverse the digit is off but the arrival X lives');
  g.fl.gear = 'D'; g.stacks = [];
  g.zones = [{ x: 12, y: 10, color: 2, count: 1 }];
  assert.deepEqual(roofGlyphs(g), { digit: null, nav: null, alt: null, park: null }, 'no matching destination nearby: ghost, not X');
  g.zones = [{ x: 12, y: 10, color: 1, count: 1 }];
  g.carried = [1, 2];
  assert.deepEqual(roofGlyphs(g), { digit: null, nav: null, alt: null, park: null }, 'mixed-colour cargo has no arrow, even at the zone');
  g.carried = [6, 6]; g.zones = [{ x: 18, y: 10, color: 6, count: 1 }];
  assert.deepEqual(roofGlyphs(g), { digit: null, nav: 'N', alt: null, park: null }, 'a barrel is single-colour cargo and guides too');
  g.zones = [{ x: 12, y: 10, color: 6, count: 1 }];
  assert.deepEqual(roofGlyphs(g), { digit: null, nav: 'X', alt: null, park: null }, 'a barrel at its zone shows the arrival X too');
  g.carried = null; g.zones = [{ x: 12, y: 10, color: 1, count: 1 }];
  assert.deepEqual(roofGlyphs(g), { digit: null, nav: null, alt: null, park: null }, 'empty forks at a zone: ghost, no X without cargo');
  // Sector hysteresis: settle north, drift just past the 22.5° boundary, then well past it.
  const h = mk({ x: 18, y: 10, color: 1, count: 1 });
  const settle = (deg) => {
    const r = deg * Math.PI / 180;
    h.zones = [{ x: 9.225 + 8 * Math.cos(r), y: 10 + 8 * Math.sin(r), color: 1, count: 1 }]; // around the body centre
    let glyph;
    for (let i = 0; i < 180; i++) { h.clock += 1 / 60; glyph = roofGlyphs(h).nav; }
    return glyph;
  };
  assert.equal(settle(0), 'N');
  assert.equal(settle(24), 'N', 'just past the sector boundary the arrow holds (hysteresis)');
  assert.equal(settle(29), 'NE', 'well past the boundary it switches');
  assert.equal(settle(20), 'NE', 'and holds coming back');
}

// Parking navigation: solved level guides to the parking spot, same arrival radius as zones.
{
  const solved = (over = {}) => ({
    status: 'play', clock: 0, truck: {}, carried: null,
    fl: { x: 10, y: 10, a: 0, speed: 0, steer: 0, gear: 'D' },
    stacks: [{ x: 20, y: 20, layers: [1], pen: [{}], a: 0 }],
    zones: [{ x: 20, y: 20, color: 1, count: 1 }],
    rooms: [], doors: [], parking: { x: 18, y: 10, a: 0 }, ...over,
  });
  assert.deepEqual(navOrigin(solved()), { x: 9.225, y: 10 }, 'navigation origin is the body centre, not the front axle');
  assert.deepEqual(roofGlyphs(solved()), { digit: null, nav: 'N', alt: null, park: null }, 'solved with empty forks: arrow points to parking');
  assert.deepEqual(roofGlyphs(solved({ parking: { x: 13.225, y: 10, a: 0 } })), { digit: null, nav: 'X', alt: null, park: null },
    'parking arrival uses the same four-tile radius as drop zones');
  assert.deepEqual(roofGlyphs(solved({ endless: true })), { digit: null, nav: null, alt: null, park: null }, 'endless never guides to parking');
  assert.deepEqual(roofGlyphs(solved({ stacks: [] })), { digit: null, nav: null, alt: null, park: null }, 'unsolved with empty forks: ghost');
  assert.deepEqual(roofGlyphs(solved({ status: 'won' })), { digit: null, nav: null, alt: null, park: null }, 'won: navigation off');
  // Door routing to parking, waypoint switches inside 3.8 tiles of the doorway centre.
  const rooms = [{ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 10, h: 10 }];
  const doors = [{ x: 9.75, y: 4.5, w: 0.5, h: 1 }];
  const far = solved({ rooms, doors, parking: { x: 15, y: 5, a: 0 }, fl: { x: 5.775, y: 5, a: 0, speed: 0, steer: 0, gear: 'D' } });
  assert.deepEqual(navRouteInfo(far).target, { x: 10, y: 5 }, 'parking route goes through the doorway first');
  const near = solved({ rooms, doors, parking: { x: 15, y: 5, a: 0 }, fl: { x: 7.075, y: 5, a: 0, speed: 0, steer: 0, gear: 'D' } });
  assert.deepEqual(navRouteInfo(near).target, { x: 15, y: 5, a: 0 }, 'inside the door-switch distance the target is parking itself');
}

// Alternative navigation arrow: repair/sorter guidance as a second roof arrow in the mirrored
// segment hue, simultaneous with the ordinary arrow, derived from synced state for every truck.
{
  const altExpected = ['#cefa42', '#e9b353', '#5e51eb', '#5fddb2'];
  for (let slot = 0; slot < 4; slot++) {
    const hex = '#' + truckAltSegmentColor(slot).slice(0, 3).map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
    assert.equal(hex, altExpected[slot], `truck ${slot} alternative segment colour is body hue + 37.1 degrees`);
  }
  const mk = (over = {}) => ({
    status: 'play', clock: 0, truck: {},
    fl: { x: 10, y: 10, a: 0, speed: 0, steer: 0, gear: 'D' },
    carried: [1], carriedPen: [{ crash: 10, sq: 0 }], carriedOffs: [{ x: 0, y: 0 }], carriedRel: 0,
    stacks: [], zones: [{ x: 18, y: 10, color: 1, count: 1 }], rooms: [], doors: [],
    repair: { x: 9.225, y: 18 }, sorterPads: [], ...over,
  });
  // Body centre is (9.225, 10): zone ahead (+x) is ordinary N, repair to the right (+y) is alt E.
  assert.deepEqual(roofGlyphs(mk()), { digit: null, nav: 'N', alt: 'E', park: null },
    'damaged single-colour cargo shows both arrows at once');
  assert.equal(altRouteInfo(mk()).kind, 'repair', 'the alternative channel is the repair station');
  assert.deepEqual(roofGlyphs(mk({ repair: { x: 12, y: 10 } })), { digit: null, nav: 'N', alt: 'X', park: null },
    'inside the repair arrival radius the alternative arrow is an X, ordinary arrow unaffected');
  assert.deepEqual(roofGlyphs(mk({ carriedPen: [{ crash: 0, sq: 0 }] })), { digit: null, nav: 'N', alt: null, park: null },
    'undamaged cargo has no alternative arrow');
  assert.deepEqual(roofGlyphs(mk({ hard: true })), { digit: null, nav: 'N', alt: null, park: null },
    'Normal mode: unreported damage has no alternative arrow');
  assert.deepEqual(roofGlyphs(mk({ hard: true, carriedPen: [{ crash: 10, sq: 0, reportedDamage: true }] })),
    { digit: null, nav: 'N', alt: 'E', park: null }, 'reported damage guides to repair in Normal mode');
  // Barrel tutorial force: the roof alternative arrow lights for uninspected damage,
  // local truck only — another truck's view (root elsewhere) is unaffected.
  setRepairForce(true);
  assert.deepEqual(roofGlyphs(mk({ hard: true })), { digit: null, nav: 'N', alt: 'E', park: null },
    'barrel tutorial forces the roof repair arrow for uninspected damage');
  const otherView = mk({ hard: true }); otherView.root = {};
  assert.equal(altRouteInfo(otherView), null, 'the tutorial force does not light another truck');
  setRepairForce(false);
  assert.deepEqual(roofGlyphs(mk({ hard: true })), { digit: null, nav: 'N', alt: null, park: null },
    'force off restores the reported-damage gate');
  // Sorter: a repaired part-empty barrel guides to the nearest sorter workplace, no tutorial state.
  const barrel = {
    carried: [6, 6],
    carriedPen: [
      { crash: 0, sq: 0, barrelPart: 'base', tape: 1, oilDropped: 10 },
      { crash: 0, sq: 0, barrelPart: 'top', tape: 1 },
    ],
    zones: [{ x: 18, y: 10, color: 6, count: 1 }],
    sorterPads: [{ x: 9.225, y: 2, id: 'pad' }],
  };
  assert.deepEqual(roofGlyphs(mk(barrel)), { digit: null, nav: 'N', alt: 'W', park: null },
    'repaired part-empty barrel shows the sorter arrow beside the zone arrow');
  assert.equal(altRouteInfo(mk(barrel)).kind, 'sorter', 'the alternative channel is the sorter workplace');
  assert.deepEqual(roofGlyphs(mk({ ...barrel, carriedPen: barrel.carriedPen.map((pen) => ({ ...pen, oilDropped: 0 })) })),
    { digit: null, nav: 'N', alt: null, park: null }, 'a full barrel has no sorter arrow');
  // Both alternatives at once (repaired barrel plus a damaged box): repair wins.
  const both = mk({
    ...barrel, carried: [6, 6, 1],
    carriedPen: [...barrel.carriedPen, { crash: 10, sq: 0 }],
  });
  assert.equal(altRouteInfo(both).kind, 'repair', 'repair wins over sorter when both apply');
  // Mesh: both arrows at 40% in their own hues; on a shared segment the alternative colour wins.
  const g = newGame(1);
  g.fl.x = 8; g.fl.y = 8; g.fl.a = 0; g.fl.speed = 0; g.fl.gear = 'D';
  g.carried = [1]; g.carriedPen = [{ crash: 10, sq: 0 }]; g.carriedOffs = [{ x: 0, y: 0 }]; g.carriedRel = 0;
  g.stacks = []; g.ghostPairs = []; g.zones = [{ x: 16, y: 8, color: 1, count: 1 }];
  const count = (mesh, c) => {
    let n = 0;
    for (let i = 0; i < mesh.n; i += 10)
      if (mesh.a[i + 2] > 1.44 && c.slice(0, 3).every((v, j) => Math.abs(mesh.a[i + 6 + j] - v) < 1e-6)) n++;
    return n;
  };
  const dimNav = roofStrengthColor(truckSegmentColor(0), ROOF_NAV_STRENGTH);
  const dimAlt = roofStrengthColor(truckAltSegmentColor(0), ROOF_NAV_STRENGTH);
  g.repair = { x: 7.225, y: 16 }; // to the truck's right: alt E beside ordinary N
  let ov = dynamicMeshes(g, 'ov', [8, 8]).opaque;
  assert.equal(count(ov, dimNav), 12, 'ordinary arrow at 40% in the shifted hue');
  assert.equal(count(ov, dimAlt), 12, 'alternative arrow at 40% in the mirrored hue, simultaneous');
  assert.equal(count(ov, truckGhostColor(0)), 12 * 12, 'the other twelve segments ghost');
  g.repair = { x: 20, y: 8 }; g.clock += 5; // same direction as the zone: one shared segment
  ov = dynamicMeshes(g, 'ov', [8, 8]).opaque;
  assert.equal(count(ov, dimAlt), 12, 'shared segment shows the alternative colour');
  assert.equal(count(ov, dimNav), 0, 'ordinary colour yields on the shared segment');
  assert.equal(count(ov, truckGhostColor(0)), 13 * 12, 'one lit segment, thirteen ghost');
}

// Parking assist: any load hovering over a drop point owns the display at digit
// strength, referenced to the zone centre — colourblind, mixed and wrong-colour
// loads included — two truck-relative axes in three bands (outer blink far,
// outer solid near, centre line solid right), cross when both are right. The
// weak arrival X underneath is for a matching load only, and a matching zone
// outranks a nearer non-matching one. Partial and excess loads assist too
// (arrive full, unload some, carry the rest on); only when the load physically
// fits on the stack standing on that drop point does the height digit keep
// priority until both axes reach the near band. Barrels assist only as a pair,
// may land on boxes, and nothing stacks on a barrel.
{
  // Truck at (10,10) heading +x: carried centre (11,10). Zone offsets are from there.
  const mk = (over = {}) => ({
    status: 'play', clock: 0, truck: {},
    fl: { x: 10, y: 10, a: 0, speed: 0, steer: 0, gear: 'D' },
    carried: [1, 1, 1], carriedPen: [{ crash: 0 }, { crash: 0 }, { crash: 0 }],
    carriedOffs: [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }], carriedRel: 0,
    stacks: [], zones: [{ x: 11, y: 10, color: 1, count: 3 }], rooms: [], doors: [], ...over,
  });
  const park = (over) => roofGlyphs(mk(over)).park;
  assert.equal(park(), 'NJGL', 'centred full stack: both axes right, the cross');
  assert.equal(park({ zones: [{ x: 11.5, y: 10, color: 1, count: 3 }] }), 'AGL',
    'zone half a tile ahead: A blinks (drive forward), side solid');
  assert.equal(park({ zones: [{ x: 10.5, y: 10, color: 1, count: 3 }] }), 'DGL',
    'zone half a tile behind the load: D blinks (back up), side solid');
  assert.equal(park({ zones: [{ x: 11, y: 10.5, color: 1, count: 3 }] }), 'NJBC',
    'zone to the truck right: B+C blink, depth solid');
  assert.equal(park({ zones: [{ x: 11, y: 9.5, color: 1, count: 3 }] }), 'NJFE',
    'zone to the truck left: F+E blink, depth solid');
  assert.equal(park({ zones: [{ x: 11.5, y: 9.5, color: 1, count: 3 }] }), 'AFE',
    'both axes wrong: corner indication, both blink together');
  assert.equal(park({ clock: 0.17, zones: [{ x: 11.5, y: 9.5, color: 1, count: 3 }] }), '',
    'blink off-phase: error segments dark');
  assert.equal(park({ clock: 0.17, zones: [{ x: 11.5, y: 10, color: 1, count: 3 }] }), 'GL',
    'blink off-phase keeps the solid axis lit');
  assert.equal(park({ clock: 0.34, zones: [{ x: 11.5, y: 10, color: 1, count: 3 }] }), 'AGL',
    'blink is 3 Hz from the game clock');
  // Near band: the outer direction segments stop blinking and hold solid; the
  // centre line is only the deadband confirmation.
  assert.equal(park({ zones: [{ x: 11.45, y: 10, color: 1, count: 3 }] }), 'AGL',
    'depth error exactly 0.45: outer segment solid, side centre line solid');
  assert.equal(park({ clock: 0.17, zones: [{ x: 11.45, y: 10, color: 1, count: 3 }] }), 'AGL',
    'near depth outer segment stays lit in the blink off-phase');
  assert.equal(park({ zones: [{ x: 11.46, y: 10, color: 1, count: 3 }] }), 'AGL',
    'depth error beyond 0.45 still blinks the outer segment');
  assert.equal(park({ zones: [{ x: 10.7, y: 10, color: 1, count: 3 }] }), 'DGL',
    'near depth error behind holds D solid: direction kept');
  assert.equal(park({ zones: [{ x: 11, y: 10.45, color: 1, count: 3 }] }), 'NJBC',
    'side error exactly 0.45: outer pair solid, depth centre line solid');
  assert.equal(park({ clock: 0.17, zones: [{ x: 11, y: 10.45, color: 1, count: 3 }] }), 'NJBC',
    'near side outer pair stays lit in the blink off-phase');
  assert.equal(park({ zones: [{ x: 11, y: 10.46, color: 1, count: 3 }] }), 'NJBC',
    'side error beyond 0.45 still blinks the outer segments');
  assert.equal(park({ zones: [{ x: 11.3, y: 9.7, color: 1, count: 3 }] }), 'AFE',
    'both axes near: both outer directions solid');
  assert.equal(park({ clock: 0.17, zones: [{ x: 11.3, y: 9.7, color: 1, count: 3 }] }), 'AFE',
    'both axes near: outer directions stay lit in the blink off-phase');
  assert.equal(park({ zones: [{ x: 11.5, y: 10.3, color: 1, count: 3 }] }), 'ABC',
    'far depth blinks outer while near side holds its outer pair solid');
  assert.equal(park({ clock: 0.17, zones: [{ x: 11.5, y: 10.3, color: 1, count: 3 }] }), 'BC',
    'blink off-phase darkens only the far axis, near outer pair stays');
  assert.equal(park({ zones: [{ x: 11.15, y: 9.85, color: 1, count: 3 }] }), 'NJGL',
    'inside the ±0.15 deadband both axes count as right');
  assert.equal(park({ zones: [{ x: 11.9, y: 10, color: 1, count: 3 }] }), 'AGL',
    'assist engages at 0.9 tiles from the drop point');
  assert.equal(park({ zones: [{ x: 11.91, y: 10, color: 1, count: 3 }] }), null,
    'beyond 0.9 tiles no assist');
  // Right colour is enough: partial and excess loads assist over an empty drop point.
  assert.equal(park({ zones: [{ x: 11, y: 10, color: 1, count: 4 }] }), 'NJGL',
    'three layers over a count-4 drop point: partial stack still assists');
  assert.equal(park({ zones: [{ x: 11, y: 10, color: 1, count: 2 }] }), 'NJGL',
    'three layers over a count-2 drop point: excess load still assists');
  assert.equal(park({ carried: [1], carriedPen: [{ crash: 0 }], carriedOffs: [{ x: 0, y: 0 }] }), 'NJGL',
    'a single box over a count-3 drop point assists');
  assert.deepEqual(roofGlyphs(mk({ zones: [{ x: 11, y: 10, color: 2, count: 3 }] })),
    { digit: null, nav: null, alt: null, park: 'NJGL' },
    'wrong colour over the drop point: colourblind guide, zone centre, no weak X');
  assert.deepEqual(roofGlyphs(mk({ carried: [1, 2, 1] })),
    { digit: null, nav: null, alt: null, park: 'NJGL' },
    'mixed colours over a drop point: guide, no weak X');
  assert.deepEqual(roofGlyphs(mk({ zones: [{ x: 11.3, y: 10, color: 2, count: 3 },
    { x: 10.6, y: 10, color: 1, count: 3 }] })),
    { digit: null, nav: 'X', alt: null, park: 'DGL' },
    'matching zone outranks a nearer non-matching one, weak X kept');
  assert.equal(park({ carriedPen: [{ crash: 0, tip: 1 }, { crash: 0 }, { crash: 0 }] }), null,
    'carried tip pen: no guide at all');
  assert.equal(park({ carriedPen: [{ crash: 0 }, { crash: 0, loose: true }, { crash: 0 }] }), null,
    'carried loose pen: no guide at all');
  // Barrel pair is the full stack for a count-1 barrel zone; a lone half is not.
  const barrel = {
    carried: [6, 6], zones: [{ x: 11, y: 10, color: 6, count: 1 }],
    carriedPen: [{ crash: 0, barrelPart: 'base' }, { crash: 0, barrelPart: 'top' }],
    carriedOffs: [{ x: 0, y: 0 }, { x: 0, y: 0 }],
  };
  assert.deepEqual(roofGlyphs(mk(barrel)), { digit: null, nav: 'X', alt: null, park: 'NJGL' },
    'barrel pair over its zone: assist with weak X, matching');
  assert.deepEqual(roofGlyphs(mk({ ...barrel, zones: [{ x: 11, y: 10, color: 1, count: 3 }] })),
    { digit: null, nav: null, alt: null, park: 'NJGL' },
    'barrel pair over a plain drop point: guide, no weak X');
  assert.equal(park({ zones: [{ x: 11, y: 10, color: 6, count: 1 }] }), null,
    'boxes over a barrel zone: no guide, barrel target');
  assert.equal(park({ ...barrel, zones: [{ x: 11, y: 10, color: 5, count: 1, wide: true }] }), null,
    'barrel pair over a wide zone: footprint mismatch, no guide');
  assert.equal(park({ ...barrel, carried: [6], carriedPen: [{ crash: 0, barrelPart: 'base' }], carriedOffs: [{ x: 0, y: 0 }] }), null,
    'a lone barrel base gets no assist: barrels assist only as a pair');
  // Wide load only assists over a wide zone.
  const wide = { carried: [5], carriedPen: [{ crash: 0, wide: true }], carriedOffs: [{ x: 0, y: 0 }] };
  assert.equal(park({ ...wide, zones: [{ x: 11, y: 10, color: 5, count: 1, wide: true }] }), 'NJGL',
    'wide box over a wide zone: assist');
  assert.equal(park({ ...wide, zones: [{ x: 11, y: 10, color: 5, count: 1 }] }), null,
    'wide box over a plain zone: footprint mismatch, no assist');
  assert.equal(park({ zones: [{ x: 11, y: 10, color: 5, count: 1, wide: true }] }), null,
    'plain load over a wide zone: footprint mismatch, no assist');
  assert.deepEqual(roofGlyphs(mk({ ...wide, zones: [{ x: 11, y: 10, color: 2, count: 1, wide: true }] })),
    { digit: null, nav: null, alt: null, park: 'NJGL' },
    'wide box over a wrong-colour wide zone: colourblind guide, no weak X');
  // The assist suppresses digit, ordinary arrow and alternative arrow, and lives in reverse.
  const busy = mk({
    repair: { x: 9.225, y: 18 },
    carriedPen: [{ crash: 10 }, { crash: 0 }, { crash: 0 }],
    stacks: [{ x: 12.2, y: 10, layers: [1, 2, 3], rots: [0, 0, 0], pen: [{}, {}, {}], a: 0, offs: [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }] }],
  });
  assert.deepEqual(roofGlyphs(busy), { digit: null, nav: 'X', alt: null, park: 'NJGL' },
    'parking assist replaces height digit and alternative arrow, weak arrival X kept');
  busy.fl.gear = 'R';
  assert.deepEqual(roofGlyphs(busy), { digit: null, nav: 'X', alt: null, park: 'NJGL' },
    'parking assist lives in reverse (D means back up)');
  // Truck-relative axes: heading +y, a zone further +y from the load is ahead (A), not right.
  const turned = mk({ fl: { x: 10, y: 10, a: Math.PI / 2, speed: 0, steer: 0, gear: 'D' },
    zones: [{ x: 10, y: 11.5, color: 1, count: 3 }] });
  assert.equal(roofGlyphs(turned).park, 'AGL', 'axes rotate with the truck, not the world');
  // Fits-all: the height digit keeps priority until both axes reach the near band, then the
  // assist takes over — even when the merged stack overshoots the zone's required count.
  const onZone = (layers, pen) => [{ x: 11, y: 10, layers, rots: layers.map(() => 0),
    pen: pen || layers.map(() => ({ crash: 0 })), a: 0, offs: layers.map(() => ({ x: 0, y: 0 })) }];
  const far = { zones: [{ x: 11.6, y: 10, color: 1, count: 4 }], stacks: onZone([1, 1]) };
  far.stacks[0].x = 11.6;
  assert.deepEqual(roofGlyphs(mk(far)), { digit: '2', nav: 'X', alt: null, park: null },
    'carried 3 onto stack 2 at a count-4 zone, far: digit wins (overshoot still fits physically)');
  assert.equal(park({ ...far, zones: [{ x: 11.45, y: 10, color: 1, count: 4 }],
    stacks: [{ ...far.stacks[0], x: 11.45 }] }), 'AGL',
    'both axes inside the near band: assist takes over, outer segment solid');
  assert.equal(roofGlyphs(mk({ zones: [{ x: 11.6, y: 10.3, color: 1, count: 4 }],
    stacks: [{ ...far.stacks[0], x: 11.6, y: 10.3 }] })).park, null,
    'one axis far, one near: digit still wins until the last outer segment would hold solid');
  assert.equal(park({ ...far, fl: { x: 10, y: 10, a: 0, speed: 0, steer: 0, gear: 'R' } }), 'AGL',
    'in reverse the assist always wins, fits or not (no height sensor there)');
  // The digit describes the stack on the zone, not a taller neighbour in the sensor zone.
  const neighbour = mk({ ...far, stacks: [...far.stacks,
    { x: 12.2, y: 10, layers: [2, 2, 2], rots: [0, 0, 0], pen: [{}, {}, {}], a: 0,
      offs: [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }] }] });
  assert.equal(roofGlyphs(neighbour).digit, '2', 'digit is the on-zone stack, not the taller neighbour');
  // No fits, no digit priority: assist from the engage radius in.
  assert.equal(park({ ...far, stacks: onZone([1, 1, 1]).map((st) => ({ ...st, x: 11.6 })) }), 'AGL',
    'merged height past five cannot fit: assist even far');
  assert.deepEqual(roofGlyphs(mk({ ...far, stacks: onZone([2, 2]).map((st) => ({ ...st, x: 11.6 })) })),
    { digit: '2', nav: 'X', alt: null, park: null },
    'wrong-colour stack on the zone: physical fit, digit wins, matching zone keeps X');
  assert.deepEqual(roofGlyphs(mk({ carried: [2, 2, 2],
    zones: [{ x: 11.6, y: 10, color: 1, count: 4 }],
    stacks: onZone([1, 1]).map((st) => ({ ...st, x: 11.6 })) })),
    { digit: '2', nav: null, alt: null, park: null },
    'wrong-colour load physically fitting the zone stack: digit, no weak X');
  assert.deepEqual(roofGlyphs(mk({ ...barrel, zones: [{ x: 11.6, y: 10, color: 1, count: 4 }],
    stacks: onZone([1, 1]).map((st) => ({ ...st, x: 11.6 })) })),
    { digit: '2', nav: null, alt: null, park: null },
    'barrel pair physically fitting on boxes on a zone: digit, no weak X');
  assert.equal(park({ zones: [{ x: 11.6, y: 10, color: 1, count: 4 }],
    stacks: [{ x: 11.6, y: 10, layers: [6, 6], rots: [0, 0], a: 0,
      pen: [{ crash: 0, barrelPart: 'base' }, { crash: 0, barrelPart: 'top' }],
      offs: [{ x: 0, y: 0 }, { x: 0, y: 0 }] }] }), 'AGL',
    'nothing stacks on a barrel: no digit over a barrel stack on the zone, guide only');
  assert.equal(park({ ...far, stacks: onZone([1, 1], [{ crash: 0 }, { crash: 0, open: true }])
    .map((st) => ({ ...st, x: 11.6 })) }), 'AGL', 'open top blocks merging: assist even far');
  assert.equal(park({ ...far, stacks: onZone([1, 1], [{ crash: 0 }, { crash: 0, tip: 1 }])
    .map((st) => ({ ...st, x: 11.6 })) }), 'AGL', 'toppled pen blocks merging: assist even far');
  // Fresh decision: the on-zone stack growing past fits flips digit to assist at the same
  // clock and stack count (another truck merging must not leave a stale digit).
  const growing = mk(far);
  assert.equal(roofGlyphs(growing).digit, '2', 'fits: digit first');
  growing.stacks[0].layers.push(1); growing.stacks[0].pen.push({ crash: 0 });
  assert.equal(roofGlyphs(growing).park, 'AGL', 'stack grew past fits: assist immediately, no stale cache');
  // Nearest qualifying zone decides: a nearer fits-zone shows the digit even though a
  // farther empty zone would assist.
  assert.equal(roofGlyphs(mk({ zones: [{ x: 11.55, y: 10, color: 1, count: 4 },
    { x: 10.35, y: 10, color: 1, count: 4 }],
    stacks: onZone([1, 1]).map((st) => ({ ...st, x: 11.55 })) })).digit, '2',
    'nearest zone is the fits one: digit, not the farther zone assist');
  // Rotation assist: a bottom box losing square points turns the outer ring into a
  // running light in the direction the box must turn. Nobody may extinguish a segment,
  // both may light one: rotation and translation union, deduplicated on overlap.
  // A barrel pair scores crooked like a box, so it warns like one. Square
  // loss starts at 9°, so 5–9° crooked stays dark
  // even off-centre: shift loss is translation guidance, not rotation advice.
  const deg = Math.PI / 180, rot = (degrees, over = {}) => park({ carriedRots: [degrees * deg], ...over });
  assert.equal(rot(5), 'NJGL', 'exactly 5° from square is still full points: no running light');
  assert.equal(rot(-5.73, { zones: [{ x: 11.125, y: 10, color: 1, count: 3 }] }), 'NJGL',
    'feedback case: 5.73° crooked, centre 0.125 off, corners inside: full points, no light');
  assert.equal(rot(-5.73, { zones: [{ x: 11.15, y: 10, color: 1, count: 3 }] }), 'NJGL',
    'same angle at the deadband edge: shift loss alone never lights rotation advice');
  assert.equal(rot(8), 'NJGL', '8° crooked but centred: square loss not started, corners inside');
  assert.equal(rot(9), 'NJGLA', '9° crooked: first square-loss step lights it even centred');
  assert.equal(rot(3, { zones: [{ x: 11.5, y: 10, color: 1, count: 3 }] }), 'AGL',
    'within the square allowance the light never runs, shift risk is translation guidance');
  assert.equal(rot(10), 'NJGLA', 'centred but 10° crooked: cross plus running light starting at A');
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map((i) => rot(10, { clock: i / 6 }).at(-1)),
    ['A', 'F', 'E', 'D', 'C', 'B', 'A'], 'box must turn back: light runs A-F-E-D-C-B, one revolution per second');
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map((i) => rot(-10, { clock: i / 6 }).at(-1)),
    ['A', 'B', 'C', 'D', 'E', 'F', 'A'], 'box must turn forward: light runs A-B-C-D-E-F');
  assert.equal(rot(-10, { zones: [{ x: 11.5, y: 10, color: 1, count: 3 }], clock: 2 / 6 }), 'AGLC',
    'far depth outer blink and running light coexist: A and C both lit');
  assert.equal(rot(-10, { zones: [{ x: 11.5, y: 10, color: 1, count: 3 }], clock: 1 / 6 }), 'GLB',
    'blink off-phase darkens the far axis only; the running light stays lit');
  assert.equal(rot(-10, { zones: [{ x: 11, y: 10.5, color: 1, count: 3 }] }), 'NJBCA',
    'far side outer blink and running light coexist: B+C and A both lit');
  assert.equal(rot(-10, { zones: [{ x: 11, y: 10.5, color: 1, count: 3 }], clock: 2 / 6 }), 'NJBC',
    'running light landing on a translation segment deduplicates, extinguishes nothing');
  assert.equal(rot(10, { zones: [{ x: 11.3, y: 10, color: 1, count: 3 }] }), 'AGL',
    'near depth outer solid with the running light on the same segment: one A');
  assert.equal(rot(10, { zones: [{ x: 11.3, y: 10, color: 1, count: 3 }], clock: 0.17 }), 'AGLF',
    'near outer solid stays lit in the blink off-phase, running light joins it');
  assert.equal(rot(10, { fl: { x: 10, y: 10, a: 0, speed: 0, steer: 0, gear: 'R' }, clock: 1 / 6 }), 'NJGLF',
    'rotation direction is the box direction, also in reverse');
  assert.equal(park({ ...barrel, carriedRots: [8 * deg, 8 * deg] }), 'NJGL',
    'barrel pair 8° crooked centred: no square loss yet, no running light');
  assert.equal(park({ ...barrel, carriedRots: [9 * deg, 9 * deg] }), 'NJGLA',
    'barrel pair 9° crooked: first square-loss step lights the running light');
  assert.equal(park({ ...barrel, carriedRots: [20 * deg, 20 * deg], clock: 1 / 6 }), 'NJGLF',
    'barrel pair 20° crooked over its zone: rotation assist, direction like a box');
  assert.equal(park({ ...barrel, zones: [{ x: 11, y: 10, color: 1, count: 3 }],
    carriedRots: [-20 * deg, -20 * deg], clock: 1 / 6 }), 'NJGLB',
    'barrel pair crooked over a plain drop point: colourblind guide still warns');
  assert.equal(park({ ...barrel, zones: [{ x: 11.15, y: 10, color: 6, count: 1 }],
    carriedRots: [7 * deg, 7 * deg] }), 'NJGL',
    'barrel pair 7° at the deadband edge: shift loss alone is translation guidance, like a box');
  // Drop-point rotation advice judges only the lowest carried box, the one
  // being placed straight: a crooked box higher in the load never asks for
  // a turn, and opposite crooked layers are likewise ignored.
  const twoLayers = (rots) => ({ carried: [1, 1], carriedPen: [{ crash: 0 }, { crash: 0 }],
    carriedOffs: [{ x: 0, y: 0 }, { x: 0, y: 0 }], carriedRots: rots.map((r) => r * deg), clock: 1 / 6 });
  assert.equal(park(twoLayers([0, 20])), 'NJGL',
    'bottom square, top 20° crooked: no rotation advice');
  assert.equal(park(twoLayers([20, 0])), 'NJGLF',
    'bottom 20° crooked, top square: advice squares the lowest box');
  assert.equal(park(twoLayers([-12, 12])), 'NJGLB',
    'lowest box crooked: advice follows it alone, upper layer ignored');
  assert.equal(park({ carried: [1, 6, 6],
    carriedPen: [{ crash: 0 }, { crash: 0, barrelPart: 'base' }, { crash: 0, barrelPart: 'top' }],
    carriedOffs: [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }],
    carriedRots: [0, 20 * deg, 20 * deg], clock: 1 / 6 }), 'NJGL',
    'a barrel pair riding on a square box adds no rotation advice');
  // Wide loads aim at the zone orientation modulo 180°, not the nearest right angle.
  const wideRot = (degrees, zoneA) => park({ carried: [5], carriedPen: [{ crash: 0, wide: true }],
    carriedOffs: [{ x: 0, y: 0 }], carriedRots: [degrees * deg],
    zones: [{ x: 11, y: 10, color: 5, count: 1, wide: true, hx: 1.1, hy: 0.6, a: zoneA }] });
  assert.equal(wideRot(80, Math.PI / 2), 'NJGLA', 'wide box 10° short of its zone orientation: running light');
  assert.equal(wideRot(80, Math.PI / 2), wideRot(-100, Math.PI / 2), 'wide orientation is modulo 180°');
  assert.equal(wideRot(90, Math.PI / 2), 'NJGL', 'wide box aligned with its zone: no running light');
  assert.equal(wideRot(83, Math.PI / 2), 'NJGL',
    'wide box 7° off its zone but centred: no square or shift loss yet, no running light');
  assert.equal(wideRot(0, Math.PI / 2), 'NJGLA', 'wide box across its zone still gets a direction');
  // Digit priority is untouched: far and fits, the digit shows and no guide runs;
  // at the near-band handover the guide appears with rotation already in it.
  const farFits = { zones: [{ x: 11.6, y: 10, color: 1, count: 4 }],
    stacks: onZone([1, 1]).map((st) => ({ ...st, x: 11.6 })) };
  assert.deepEqual(roofGlyphs(mk({ ...farFits, carriedRots: [10 * deg] })),
    { digit: '2', nav: 'X', alt: null, park: null }, 'fits and far: digit first, rotation waits with the guide');
  assert.equal(rot(10, { zones: [{ x: 11.45, y: 10, color: 1, count: 4 }],
    stacks: [{ ...farFits.stacks[0], x: 11.45 }] }), 'AGL', 'near handover: guide outer solid, running light on the same A, digit hidden');
  // Building on a stack (stapelguiden) is colourblind and direct: any load that
  // physically fits and merges onto the stack under the forks — mixed carried,
  // wrong-colour or mixed target — gets the guide from the engage radius in, no
  // digit phase, forward and reverse alike, but with no weak X, because there is
  // no drop point. A qualifying drop point within the engage radius always wins,
  // and a stack standing on a drop point is never a general target.
  const farZone = [{ x: 20, y: 10, color: 1, count: 3 }];
  const targetStack = (x, layers = [1, 1], over = {}) => ({ x, y: 10, layers,
    rots: layers.map(() => 0), pen: layers.map(() => ({ crash: 0 })), a: 0,
    offs: layers.map(() => ({ x: 0, y: 0 })), ...over });
  assert.deepEqual(roofGlyphs(mk({ zones: farZone, stacks: [targetStack(11.6)] })),
    { digit: null, nav: null, alt: null, park: 'AGL' },
    'stack guide far: direct guide, outer blink, no digit phase');
  assert.deepEqual(roofGlyphs(mk({ zones: farZone, stacks: [targetStack(11.45)] })),
    { digit: null, nav: null, alt: null, park: 'AGL' },
    'stack guide at 0.45: far band now, outer segment blinking, no weak X without a drop point');
  assert.equal(park({ zones: farZone, stacks: [targetStack(11)] }), 'NJGL',
    'stack guide centred on the target stack top box: the cross, sum exactly five fits');
  // Building translation is fussier than placing: deadband 0.075, near 0.30,
  // because each layer measures from the one below and errors compound. The
  // zone bands above (0.15 / 0.45) and the 0.9 engage radius are unchanged.
  assert.equal(park({ zones: farZone, stacks: [targetStack(11.075)] }), 'NJGL',
    'prebuild depth error exactly 0.075: inside the halved deadband, cross');
  assert.equal(park({ zones: farZone, stacks: [targetStack(11.1)] }), 'AGL',
    'prebuild depth error 0.1: near outer solid, where a zone would already show the cross');
  assert.equal(park({ zones: farZone, clock: 0.17, stacks: [targetStack(11.3)] }), 'AGL',
    'prebuild depth error exactly 0.30: near outer solid in the blink off-phase');
  assert.equal(park({ zones: farZone, clock: 0.17, stacks: [targetStack(11.31)] }), 'GL',
    'prebuild depth error beyond 0.30: far, blink off-phase darkens it');
  assert.equal(park({ zones: farZone, clock: 0.17, stacks: [targetStack(11.45)] }), 'GL',
    'prebuild depth error 0.45 blinks, where a zone holds solid');
  assert.equal(park({ zones: farZone, stacks: [targetStack(11, [1, 1],
    { offs: [{ x: 0, y: 0 }, { x: 0, y: 0.1 }] })] }), 'NJBC',
    'prebuild side error 0.1: near outer pair solid, depth centre line solid');
  assert.equal(park({ zones: farZone, stacks: [targetStack(11.9)] }), 'AGL',
    'prebuild engage radius still 0.9 tiles');
  assert.equal(park({ zones: farZone, stacks: [targetStack(11.91)] }), null,
    'prebuild beyond 0.9 tiles: no guide');
  assert.deepEqual(roofGlyphs(mk({ zones: farZone, stacks: [targetStack(11.6)],
    fl: { x: 10, y: 10, a: 0, speed: 0, steer: 0, gear: 'R' } })),
    { digit: null, nav: null, alt: null, park: 'AGL' },
    'stack guide in reverse: same direct guide, still no X');
  assert.equal(park({ zones: farZone,
    stacks: [targetStack(11.8, [1]), targetStack(11.6, [1, 1])] }), 'AGL',
    'nearest qualifying target stack claims the guide');
  // Qualification is physical, not colour: fits, mergeable, footprint match,
  // not leaving/falling/ghost. Colour never disqualifies.
  assert.equal(park({ zones: farZone, stacks: [targetStack(11, [1, 1, 1])] }), null,
    'stack guide sum past five: no guide');
  assert.equal(park({ zones: farZone, stacks: [targetStack(11, [2, 2])] }), 'NJGL',
    'wrong-colour target: colourblind guide');
  assert.equal(park({ zones: farZone, stacks: [targetStack(11, [1, 2])] }), 'NJGL',
    'mixed-colour target: colourblind guide');
  assert.equal(park({ carried: [1, 2, 1], zones: farZone, stacks: [targetStack(11, [2, 2])] }), 'NJGL',
    'mixed carried load on a wrong-colour stack: colourblind guide');
  assert.equal(park({ zones: farZone, stacks: [targetStack(11, [1, 1],
    { pen: [{ crash: 0 }, { crash: 0, open: true }] })] }), null,
    'stack guide open top on the target: no guide');
  assert.equal(park({ zones: farZone, stacks: [targetStack(11, [1, 1],
    { pen: [{ crash: 0 }, { crash: 0, tip: 1 }] })] }), null,
    'stack guide toppled pen on the target: no guide');
  assert.equal(park({ zones: farZone, stacks: [targetStack(11, [1, 1], { leaving: true })] }), null,
    'stack guide leaving stack: no guide');
  assert.equal(park({ zones: farZone, stacks: [targetStack(11, [1, 1], { fall: { t0: 0 } })] }), null,
    'stack guide falling stack: no guide');
  assert.equal(park({ zones: farZone, truck: { id: 7 },
    stacks: [targetStack(11, [1, 1], { ghost: [7] })] }), null,
    'stack guide stack ghosted for this truck: no guide');
  // Zone precedence and zone protections.
  assert.deepEqual(roofGlyphs(mk({ zones: [{ x: 11.5, y: 10, color: 1, count: 3 }],
    stacks: [targetStack(10.6, [1])] })),
    { digit: null, nav: 'X', alt: null, park: 'AGL' },
    'qualifying drop point wins over a nearer stack, X kept');
  assert.equal(park({ zones: [{ x: 11, y: 10, color: 1, count: 2 }],
    stacks: [targetStack(11, [1, 1])] }), null,
    'stack filling a finished drop point is protected: no stack guide');
  assert.deepEqual(roofGlyphs(mk({ carried: [2, 2], carriedPen: [{ crash: 0 }, { crash: 0 }],
    carriedOffs: [{ x: 0, y: 0 }, { x: 0, y: 0 }],
    zones: [{ x: 11, y: 10, color: 1, count: 4 }], stacks: [targetStack(11, [1, 1])] })),
    { digit: null, nav: null, alt: null, park: 'NJGL' },
    'wrong-colour load over an unfinished zone stack: zone-centre guide, no X');
  assert.deepEqual(roofGlyphs(mk({ carried: [1, 2], carriedPen: [{ crash: 0 }, { crash: 0 }],
    carriedOffs: [{ x: 0, y: 0 }, { x: 0, y: 0 }],
    zones: [{ x: 11, y: 10, color: 1, count: 4 }], stacks: [targetStack(11, [1, 1])] })),
    { digit: null, nav: null, alt: null, park: 'NJGL' },
    'mixed load over an unfinished zone stack: zone-centre guide, no X');
  assert.equal(park({ carried: [2, 2], carriedPen: [{ crash: 0 }, { crash: 0 }],
    carriedOffs: [{ x: 0, y: 0 }, { x: 0, y: 0 }],
    zones: [{ x: 11, y: 10, color: 1, count: 2 }], stacks: [targetStack(11, [1, 1])] }), null,
    'finished zone excluded: no guide over it, any load');
  // On a drop point of the carried colour, single-colour load: the guide
  // references the drop point's centre, never the stack under the forks —
  // even when that stack stands offset on the zone, its top box centred
  // under the load, and the zone centre beyond the engage radius. Here the
  // load centre (11,10) sits exactly over the stack top (11,10) standing
  // 0.6 off the zone centre (11.6,10): a stack reference would show the
  // cross, the zone reference shows far-depth A blink plus side cross.
  assert.deepEqual(roofGlyphs(mk({ zones: [{ x: 11.6, y: 10, color: 1, count: 4 }],
    stacks: [targetStack(11, [1])] })),
    { digit: '1', nav: 'X', alt: null, park: null },
    'offset stack on the zone, load fits: digit first, zone claimed via the stack');
  assert.equal(park({ zones: [{ x: 11.6, y: 10, color: 1, count: 4 }],
    stacks: [targetStack(11, [1, 1, 1])] }), 'AGL',
    'offset stack on the zone, no fit: guide against zone centre, not the cross over the stack');
  assert.equal(park({ zones: [{ x: 11.95, y: 10, color: 1, count: 4 }],
    stacks: [targetStack(11.3, [1, 1, 1])] }), 'AGL',
    'zone centre beyond engage radius, stack top under the forks: zone still claims, centre reference');
  assert.deepEqual(roofGlyphs(mk({ carried: [2, 2, 2], zones: [{ x: 11.95, y: 10, color: 1, count: 4 }],
    stacks: [targetStack(11.3, [1, 1])] })),
    { digit: '2', nav: null, alt: null, park: null },
    'wrong-colour load over an offset zone stack, physical fit: digit first, no X');
  assert.equal(park({ carried: [1, 2, 1], zones: [{ x: 11.95, y: 10, color: 1, count: 4 }],
    stacks: [targetStack(11.3, [1, 1, 1])] }), 'AGL',
    'mixed load over an offset zone stack, no fit: zone-centre guide');
  // Damaged cargo may build; the direct guide suppresses the alternative arrow.
  const damaged = { zones: farZone, stacks: [targetStack(11.6)], repair: { x: 9.225, y: 18 },
    carriedPen: [{ crash: 10 }, { crash: 0 }, { crash: 0 }] };
  assert.deepEqual(roofGlyphs(mk(damaged)), { digit: null, nav: null, alt: null, park: 'AGL' },
    'damaged cargo: direct guide far, digit and alternative arrow suppressed, no X');
  // Footprint is judged where the boxes meet: carried bottom against target top.
  // A barrel pair may land on boxes; nothing stacks on a barrel.
  const wideTarget = (pen) => [{ x: 11, y: 10, layers: [5, 5], rots: [0, 0], pen, a: 0,
    offs: [{ x: 0, y: 0 }, { x: 0, y: 0 }] }];
  assert.equal(park({ carried: [5], carriedPen: [{ crash: 0, wide: true }],
    carriedOffs: [{ x: 0, y: 0 }], zones: [{ x: 20, y: 10, color: 5, count: 3, wide: true }],
    stacks: wideTarget([{ crash: 0, wide: true }, { crash: 0, wide: true }]) }), 'NJGL',
    'wide load builds on a wide top box');
  assert.equal(park({ carried: [5], carriedPen: [{ crash: 0, wide: true }],
    carriedOffs: [{ x: 0, y: 0 }], zones: [{ x: 20, y: 10, color: 5, count: 3, wide: true }],
    stacks: wideTarget([{ crash: 0 }, { crash: 0, wide: true }]) }), 'NJGL',
    'wide bottom against wide top guides even over a plain lower layer');
  assert.equal(park({ carried: [5], carriedPen: [{ crash: 0, wide: true }],
    carriedOffs: [{ x: 0, y: 0 }], zones: [{ x: 20, y: 10, color: 5, count: 3, wide: true }],
    stacks: wideTarget([{ crash: 0, wide: true }, { crash: 0 }]) }), null,
    'wide bottom against a plain top box: no guide');
  assert.equal(park({ zones: farZone,
    stacks: wideTarget([{ crash: 0, wide: true }, { crash: 0, wide: true }]) }), null,
    'plain bottom against a wide top box: no guide');
  assert.deepEqual(roofGlyphs(mk({ ...barrel, zones: [{ x: 20, y: 10, color: 6, count: 1 }],
    stacks: [targetStack(11, [1, 1])] })),
    { digit: null, nav: null, alt: null, park: 'NJGL' },
    'carried barrel pair over a plain stack: barrels on boxes work, no X');
  assert.equal(park({ carried: [1, 6, 6],
    carriedPen: [{ crash: 0 }, { crash: 0, barrelPart: 'base' }, { crash: 0, barrelPart: 'top' }],
    carriedOffs: [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }],
    zones: farZone, stacks: [targetStack(11, [2])] }), 'NJGL',
    'barrel pair riding on a carried box: guide onto a stack');
  assert.equal(park({ zones: farZone,
    stacks: [targetStack(11, [6], { pen: [{ crash: 0, barrelPart: 'base' }] })] }), null,
    'plain load over a barrel base: nothing stacks on a barrel, no guide');
  assert.equal(park({ zones: farZone,
    stacks: [targetStack(11, [6, 6], { pen: [{ crash: 0, barrelPart: 'base' },
      { crash: 0, barrelPart: 'top' }] })] }), null,
    'plain load over a barrel pair: no guide, barrel target');
  assert.equal(park({ ...barrel, zones: [{ x: 20, y: 10, color: 6, count: 1 }],
    stacks: [targetStack(11, [6, 6], { pen: [{ crash: 0, barrelPart: 'base' },
      { crash: 0, barrelPart: 'top' }] })] }), null,
    'barrel pair over a barrel pair: nothing stacks on a barrel');
  // Inherit the wonkiness: the guide compares the carried bottom box with the
  // target's top box, centre and angle, the order the sorter bot builds in.
  const wonkyTop = targetStack(10.4, [1, 1], { offs: [{ x: 0, y: 0 }, { x: 0.6, y: 0 }] });
  assert.equal(park({ zones: farZone, stacks: [wonkyTop] }), 'NJGL',
    'stack guide cross over a wonky top box offset 0.6 from the stack bottom');
  assert.equal(stackInZone(mk({ zones: farZone, stacks: [wonkyTop] })), wonkyTop,
    'cross over the top box is inside the merge window');
  assert.equal(park({ zones: farZone, clock: 0.17,
    stacks: [targetStack(11, [1, 1], { offs: [{ x: 0, y: 0 }, { x: 0.3, y: 0 }] })] }), 'AGL',
    'centred on the bottom under an offset top box: near outer solid in the off-phase, no cross');
  assert.equal(park({ zones: farZone,
    stacks: [targetStack(10, [1, 1], { offs: [{ x: 0, y: 0 }, { x: 1, y: 0 }] })] }), 'NJGL',
    'engage radius is measured to the top box, not the stack bottom');
  assert.equal(park({ zones: farZone,
    stacks: [targetStack(11, [1, 1], { offs: [{ x: 0, y: 0 }, { x: 0.95, y: 0 }] })] }), null,
    'top box beyond the engage radius: no guide even over the stack bottom');
  // Rotation running light and its actual-loss gate work against the synthetic
  // drop point on the target stack, exactly as on a real one.
  assert.equal(park({ zones: farZone, stacks: [targetStack(11)], carriedRots: [10 * deg] }), 'NJGLA',
    'stack guide rotation: running light over the cross');
  assert.equal(park({ zones: farZone, stacks: [targetStack(11.125)], carriedRots: [-5.73 * deg] }), 'AGL',
    'stack guide 5.73° crooked, centre 0.125 off: near outer solid, rotation still full points, no light');
  // Relative to a crooked top box: flush with it is silent however wonky the
  // column already is; only breaking flush (relative square/shift loss) lights.
  const crookedTop = (x) => targetStack(x, [1, 1], { rots: [0, 12 * deg] });
  assert.equal(park({ zones: farZone, stacks: [crookedTop(11)], carriedRots: [12 * deg] }), 'NJGL',
    'flush with a top box 12° crooked: inherited wonkiness, no running light');
  assert.equal(park({ zones: farZone, stacks: [crookedTop(11.125)], carriedRots: [(12 - 5.73) * deg] }), 'AGL',
    '5.73° off a crooked top box, centre 0.125 off: near outer solid, relative loss zero, no light');
  assert.equal(park({ zones: farZone, stacks: [crookedTop(11.15)], carriedRots: [(12 - 5.73) * deg] }), 'AGL',
    'same relative angle, corner leaves the top box frame: light runs onto the near outer A, deduplicated');
  assert.equal(park({ zones: farZone, stacks: [crookedTop(11)], carriedRots: [21 * deg] }), 'NJGLA',
    '9° off the top box: first relative square-loss step lights it');
  // A barrel pair building on boxes warns the same way, relative to the top box.
  assert.equal(park({ ...barrel, zones: farZone, stacks: [targetStack(11)],
    carriedRots: [20 * deg, 20 * deg] }), 'NJGLA',
    'barrel pair 20° off the target top box: stack guide running light');
  assert.equal(park({ ...barrel, zones: farZone, stacks: [crookedTop(11)],
    carriedRots: [12 * deg, 12 * deg] }), 'NJGL',
    'barrel pair flush with a top box 12° crooked: inherited wonkiness, no light');
  assert.equal(park({ ...barrel, zones: farZone, stacks: [crookedTop(11)],
    carriedRots: [32 * deg, 32 * deg] }), 'NJGLA',
    'barrel pair 20° off a crooked top box: breaking flush lights it');
  assert.equal(park({ ...barrel, zones: farZone, stacks: [targetStack(11.15)],
    carriedRots: [7 * deg, 7 * deg], clock: 1 / 6 }), 'AGLF',
    'barrel pair 7° off, centre 0.15 off the top box: corner leaves its frame, light runs');
  assert.equal(park({ carried: [5], carriedPen: [{ crash: 0, wide: true }],
    carriedOffs: [{ x: 0, y: 0 }], carriedRots: [80 * deg],
    zones: [{ x: 20, y: 10, color: 5, count: 3, wide: true }],
    stacks: [{ x: 11, y: 10, layers: [5, 5], rots: [0, 80 * deg], a: 0,
      pen: [{ crash: 0, wide: true }, { crash: 0, wide: true }],
      offs: [{ x: 0, y: 0 }, { x: 0, y: 0 }] }] }), 'NJGL',
    'wide load flush with a crooked wide top box modulo 180°: no running light');
  // Mesh: the cross lights four segments at full digit strength, the weak X its four
  // diagonals at navigation strength, the rest ghost.
  const g = newGame(1);
  g.fl.x = 8; g.fl.y = 8; g.fl.a = 0; g.fl.speed = 0; g.fl.gear = 'D';
  g.carried = [1]; g.carriedPen = [{ crash: 0 }]; g.carriedOffs = [{ x: 0, y: 0 }]; g.carriedRel = 0;
  g.stacks = []; g.ghostPairs = []; g.zones = [{ x: 9, y: 8, color: 1, count: 1 }];
  const count = (mesh, c) => {
    let n = 0;
    for (let i = 0; i < mesh.n; i += 10)
      if (mesh.a[i + 2] > 1.44 && c.slice(0, 3).every((v, j) => Math.abs(mesh.a[i + 6 + j] - v) < 1e-6)) n++;
    return n;
  };
  const ov = dynamicMeshes(g, 'ov', [8, 8]).opaque;
  assert.equal(count(ov, truckSegmentColor(0)), 4 * 12, 'parking cross at full strength, four segments');
  assert.equal(count(ov, truckGhostColor(0)), 6 * 12, 'the other six segments ghost');
  assert.equal(count(ov, roofStrengthColor(truckSegmentColor(0), ROOF_NAV_STRENGTH)), 4 * 12,
    'weak arrival X at 40% under the parking cross');
  g.carriedRots = [10 * Math.PI / 180]; g.clock = 0;
  const ovRot = dynamicMeshes(g, 'ov', [8, 8]).opaque;
  assert.equal(count(ovRot, truckSegmentColor(0)), 5 * 12,
    'running light adds one outer segment at full strength beside the cross');
  assert.equal(count(ovRot, truckGhostColor(0)), 5 * 12, 'five segments ghost while rotation runs');
  assert.equal(count(ovRot, roofStrengthColor(truckSegmentColor(0), ROOF_NAV_STRENGTH)), 4 * 12,
    'weak arrival X stays under rotation assist too');
  g.carriedRots = [0];
  // Multiplayer: another truck hovering its own full stack shows its cross too, derived
  // from the same synced state — every player sees where each truck is parking.
  const other = truckView(g, addTruck(g, 'Other', 1));
  Object.assign(other.fl, { x: 20, y: 8, a: 0, speed: 0, gear: 'D' });
  other.carried = [2, 2]; other.carriedPen = [{ crash: 0 }, { crash: 0 }];
  other.carriedOffs = [{ x: 0, y: 0 }, { x: 0, y: 0 }]; other.carriedRel = 0;
  g.zones = [{ x: 9, y: 8, color: 1, count: 1 }, { x: 21, y: 8, color: 2, count: 2 }];
  g.clock += 1;
  const both = dynamicMeshes(g, 'ov', [8, 8]).opaque;
  assert.equal(count(both, truckSegmentColor(1)), 4 * 12,
    'the other truck shows its parking cross at full strength');
  assert.equal(count(both, truckSegmentColor(0)), 4 * 12, 'the local truck cross is unaffected');
}

// Multiplayer: every truck's roof shows its own glyph, computed from the same synced state.
{
  const g = newGame(1);
  g.fl.x = 8; g.fl.y = 8; g.fl.a = 0; g.fl.speed = 0; g.fl.gear = 'D'; g.carried = null;
  g.stacks = []; g.ghostPairs = [];
  const other = truckView(g, addTruck(g, 'Other', 1));
  Object.assign(other.fl, { x: 20, y: 8, a: 0, speed: 0, gear: 'D' });
  other.carried = [1]; other.carriedPen = [{ crash: 0, sq: 0 }]; other.carriedOffs = [{ x: 0, y: 0 }]; other.carriedRel = 0;
  g.zones = [{ x: 28, y: 8, color: 1, count: 1 }];
  const segVerts = (mesh, slot, color = truckSegmentColor) => {
    const c = color(slot);
    let n = 0;
    for (let i = 0; i < mesh.n; i += 10)
      if (mesh.a[i + 2] > 1.44 && c.slice(0, 3).every((v, j) => Math.abs(mesh.a[i + 6 + j] - v) < 1e-6)) n++;
    return n;
  };
  const ov = dynamicMeshes(g, 'ov', [8, 8]).opaque;
  assert.equal(segVerts(ov, 1, (slot) => roofStrengthColor(truckSegmentColor(slot), ROOF_NAV_STRENGTH)), 12,
    'the other truck shows its navigation arrow at 40% (one lit segment)');
  assert.equal(segVerts(ov, 1, truckGhostColor), 13 * 12, 'its other thirteen segments ghost');
  assert.equal(segVerts(ov, 0), 0, 'the local truck, empty forks and empty zone, shows no lit segment');
  assert.equal(segVerts(ov, 0, truckGhostColor), 14 * 12, 'the local truck ghosts all fourteen');
  g.zones = [{ x: 22, y: 8, color: 1, count: 1 }]; // within arrival radius of the other truck
  const arrived = dynamicMeshes(g, 'ov', [8, 8]).opaque;
  assert.equal(segVerts(arrived, 1, (slot) => roofStrengthColor(truckSegmentColor(slot), ROOF_NAV_STRENGTH)), 4 * 12,
    'the other truck at its zone shows the arrival X at 40% (four diagonals)');
  assert.equal(segVerts(arrived, 1, truckGhostColor), 10 * 12, 'its other ten segments ghost');
  assert.equal(segVerts(arrived, 0), 0, 'the local truck still shows no lit segment');
  // The alternative arrow is derived from synced state too: the other truck carrying damaged
  // cargo shows where it wants to navigate (repair, to its right) beside its zone arrow.
  other.carriedPen = [{ crash: 10, sq: 0 }];
  g.repair = { x: 19.225, y: 16 };
  g.zones = [{ x: 28, y: 8, color: 1, count: 1 }];
  g.clock += 5;
  const both = dynamicMeshes(g, 'ov', [8, 8]).opaque;
  assert.equal(segVerts(both, 1, (slot) => roofStrengthColor(truckSegmentColor(slot), ROOF_NAV_STRENGTH)), 12,
    'the other truck ordinary arrow still shows');
  assert.equal(segVerts(both, 1, (slot) => roofStrengthColor(truckAltSegmentColor(slot), ROOF_NAV_STRENGTH)), 12,
    'the other truck alternative arrow shows in the mirrored hue');
  assert.equal(segVerts(both, 1, truckGhostColor), 12 * 12, 'its other twelve segments ghost');
}

// Roof blend: one lamp per segment — navigation always lights it to 40%, the height digit to
// full, a segment lit by both capped at full (indistinguishable from digit-only).
{
  const g = newGame(1);
  g.fl.x = 8; g.fl.y = 8; g.fl.a = 0; g.fl.speed = 0; g.fl.gear = 'D';
  g.carried = [1]; g.carriedPen = [{ crash: 0, sq: 0 }]; g.carriedOffs = [{ x: 0, y: 0 }]; g.carriedRel = 0;
  g.ghostPairs = [];
  const stack = (layers) => ({ x: 10.2, y: 8, layers, rots: layers.map(() => 0), pen: layers.map(() => ({ crash: 0, sq: 0 })), a: 0, offs: layers.map(() => ({ x: 0, y: 0 })) });
  const count = (mesh, c) => {
    let n = 0;
    for (let i = 0; i < mesh.n; i += 10)
      if (mesh.a[i + 2] > 1.44 && c.slice(0, 3).every((v, j) => Math.abs(mesh.a[i + 6 + j] - v) < 1e-6)) n++;
    return n;
  };
  const full = truckSegmentColor(0);
  const dim = roofStrengthColor(full, ROOF_NAV_STRENGTH);
  const bright = roofStrengthColor(full, 1 + ROOF_NAV_STRENGTH);
  assert.deepEqual(bright, roofStrengthColor(full, 1), 'one lamp per segment: strength caps at full');
  const ghost = truckGhostColor(0);
  const outline = parseColor('#1c2126');
  const dimOutline = roofStrengthColor(outline, ROOF_NAV_STRENGTH);
  assert.equal(ROOF_NAV_STRENGTH, 0.4, 'navigation lights its lamp to 40%, digit to 100%');
  // Digit 3 + N arrow (G, in the digit's cavity): digit full, arrow dim, outline full dark.
  g.stacks = [stack([1, 2, 3])]; g.zones = [{ x: 16, y: 8, color: 1, count: 1 }];
  let ov = dynamicMeshes(g, 'ov', [8, 8]).opaque;
  assert.equal(count(ov, full), 5 * 12, 'digit 3 at full strength beside the arrow');
  assert.equal(count(ov, dim), 12, 'the N arrow segment dimmed under the digit');
  assert.equal(count(ov, dimOutline), 0, 'no dimmed outline anywhere: navigation outline is full dark');
  assert.equal(count(ov, outline), 6 * 12, 'digit and navigation outlines both full dark');
  assert.equal(count(ov, ghost), 8 * 12, 'segments in neither channel ghost');
  // Digit 2 + E arrow (J overlaps the digit's middle): the shared lamp is already at full from
  // the digit, so the arrow adds nothing there — navigation hides under the height warning.
  g.stacks = [stack([1, 2])]; g.zones = [{ x: 8, y: 16, color: 1, count: 1 }];
  g.clock += 5; // let the arrow spring settle east
  ov = dynamicMeshes(g, 'ov', [8, 8]).opaque;
  assert.equal(count(ov, full), 6 * 12, 'digit 2 all six segments at full strength, overlap included');
  assert.equal(count(ov, dim), 0, 'no dim navigation segment survives the overlap');
  assert.equal(count(ov, outline), 6 * 12, 'the overlap segment keeps the digit outline');
  assert.equal(count(ov, ghost), 8 * 12, 'the other eight segments ghost');
  // Digit 5 + arrival X: X dim beside the digit.
  g.stacks = [stack([1, 2, 3, 4, 5])]; g.zones = [{ x: 10, y: 8, color: 1, count: 1 }];
  ov = dynamicMeshes(g, 'ov', [8, 8]).opaque;
  assert.equal(count(ov, full), 6 * 12, 'digit 5 at full strength at arrival');
  assert.equal(count(ov, dim), 4 * 12, 'the arrival X dimmed beside the digit');
  assert.equal(count(ov, ghost), 4 * 12, 'the remaining four segments ghost');
  // Arrow alone and X alone: still 40% — navigation never lights its lamp past that.
  g.stacks = []; g.zones = [{ x: 16, y: 8, color: 1, count: 1 }];
  ov = dynamicMeshes(g, 'ov', [8, 8]).opaque;
  assert.equal(count(ov, full), 0, 'arrow alone is not full strength');
  assert.equal(count(ov, dim), 12, 'arrow alone lights at 40%');
  assert.equal(count(ov, dimOutline), 0, 'arrow alone: no dimmed outline');
  assert.equal(count(ov, outline), 12, 'arrow alone outline full dark, fill at 40%');
  g.zones = [{ x: 10, y: 8, color: 1, count: 1 }];
  ov = dynamicMeshes(g, 'ov', [8, 8]).opaque;
  assert.equal(count(ov, full), 0, 'arrival X alone is not full strength');
  assert.equal(count(ov, dim), 4 * 12, 'arrival X alone lights at 40%');
  // Reverse: digit off even with a stack in the zone, arrow still 40%.
  g.stacks = [stack([1, 2, 3])]; g.zones = [{ x: 16, y: 8, color: 1, count: 1 }]; g.fl.gear = 'R';
  ov = dynamicMeshes(g, 'ov', [8, 8]).opaque;
  assert.equal(count(ov, full), 0, 'in reverse no digit segment lights');
  assert.equal(count(ov, dim), 12, 'in reverse the arrow still lights at 40%');
  assert.equal(count(ov, ghost), 13 * 12, 'in reverse the digit segments ghost');
  g.fl.gear = 'D';
  // Multiplayer: the other truck blends digit and arrow in its own colour; local roof untouched.
  g.carried = null; g.stacks = [];
  const other = truckView(g, addTruck(g, 'Other', 1));
  Object.assign(other.fl, { x: 20, y: 8, a: 0, speed: 0, gear: 'D' });
  other.carried = [1]; other.carriedPen = [{ crash: 0, sq: 0 }]; other.carriedOffs = [{ x: 0, y: 0 }]; other.carriedRel = 0;
  g.stacks = [{ x: 22.2, y: 8, layers: [1, 2, 3], rots: [0, 0, 0], pen: [{}, {}, {}], a: 0, offs: [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }] }];
  g.zones = [{ x: 28, y: 8, color: 1, count: 1 }];
  ov = dynamicMeshes(g, 'ov', [8, 8]).opaque;
  assert.equal(count(ov, truckSegmentColor(1)), 5 * 12, "the other truck's digit 3 at full strength");
  assert.equal(count(ov, roofStrengthColor(truckSegmentColor(1), ROOF_NAV_STRENGTH)), 12,
    "the other truck's arrow dimmed under its digit");
  assert.equal(count(ov, full), 0, 'the local truck shows no lit segment');
  assert.equal(count(ov, ghost), 14 * 12, 'the local truck ghosts all fourteen');
}


// Cabin A-pillar display: same glyphs and lamp model as the roof, smaller box inside the
// left pillar, part of every truck model in every view — including bare forks — replacing the
// dashboard zone arrow. Digit orientation is the driver's: glyph right is truck right.
{
  const g = newGame(1);
  g.fl.x = 8; g.fl.y = 8; g.fl.a = 0; g.fl.speed = 0; g.fl.gear = 'D';
  g.carried = [1]; g.carriedPen = [{ crash: 0, sq: 0 }]; g.carriedOffs = [{ x: 0, y: 0 }]; g.carriedRel = 0;
  g.ghostPairs = [];
  const stack = (layers) => ({ x: 10.2, y: 8, layers, rots: layers.map(() => 0), pen: layers.map(() => ({ crash: 0, sq: 0 })), a: 0, offs: layers.map(() => ({ x: 0, y: 0 })) });
  const centre = [8 + CAB_DISPLAY.center[0], 8 + CAB_DISPLAY.center[1], CAB_DISPLAY.center[2]];
  const near = (mesh, c, at = centre, r = 0.22) => {
    const out = [];
    for (let i = 0; i < mesh.n; i += 10)
      if (c.slice(0, 3).every((v, j) => Math.abs(mesh.a[i + 6 + j] - v) < 1e-6)
        && Math.hypot(mesh.a[i] - at[0], mesh.a[i + 1] - at[1], mesh.a[i + 2] - at[2]) < r)
        out.push([mesh.a[i], mesh.a[i + 1], mesh.a[i + 2]]);
    return out;
  };
  const full = truckSegmentColor(0), dim = roofStrengthColor(full, ROOF_NAV_STRENGTH), ghost = truckGhostColor(0);
  assert.equal(CAB_DISPLAY.height, 0.26, 'the smaller box from the mockup');
  assert.ok(CAB_DISPLAY.center[1] < 0, 'left pillar: local +y is the truck right, so left is negative');
  // Digit 4 + N arrow in the cabin, blended like the roof.
  g.stacks = [stack([1, 2, 3, 4])]; g.zones = [{ x: 16, y: 8, color: 1, count: 1 }];
  setBareForks(false);
  let pov = dynamicMeshes(g, 'pov', [8, 8]).opaque;
  assert.equal(near(pov, full).length, 5 * 12, 'cabin box: digit 4 at full strength');
  assert.equal(near(pov, dim).length, 12, 'cabin box: navigation segment at 40%');
  assert.equal(near(pov, ghost).length, 8 * 12, 'cabin box: the other eight segments ghost');
  assert.ok(near(pov, parseColor('#fff3c4')).length > 0, 'cabin box: cream backdrop behind the glyph');
  assert.ok(near(pov, parseColor('#46525a'), centre, 0.4).length > 0, 'normal cabin: bracket arm ties the box to the pillar');
  // The box is part of the whole model: overview/chase show it too (too small to read
  // there, glyphs live), beside the roof display.
  const ov = dynamicMeshes(g, 'ov', [8, 8]).opaque;
  assert.equal(near(ov, full).length, 5 * 12, 'overview: cabin box digit shows on the model');
  assert.equal(near(ov, dim).length, 12, 'overview: cabin box navigation shows on the model');
  assert.equal(near(ov, ghost).length, 8 * 12, 'overview: cabin box ghost shows on the model');
  assert.ok(near(ov, parseColor('#fff3c4')).length > 0, 'overview: cabin box housing on the model');
  assert.ok(near(ov, parseColor('#46525a'), centre, 0.4).length > 0, 'overview: bracket arm on the model');
  // Navigation outline full dark in the cabin box too; ghost segments have no outline.
  assert.equal(near(pov, parseColor('#1c2126')).length, 6 * 12,
    'cabin box: digit and navigation outlines full dark, ghost unoutlined');
  // Bare forks hides body and pillar, never the box.
  setBareForks(true);
  pov = dynamicMeshes(g, 'pov', [8, 8]).opaque;
  assert.equal(near(pov, full).length, 5 * 12, 'bare forks: digit still shows');
  assert.equal(near(pov, dim).length, 12, 'bare forks: navigation still shows');
  assert.ok(near(pov, parseColor('#fff3c4')).length > 0, 'bare forks: box housing still shows');
  assert.equal(near(pov, parseColor('#46525a'), centre, 0.4).length, 0, 'bare forks: box only, no bracket');
  setBareForks(false);
  // Orientation: digit 4 alone. Its only lower segment is C on the glyph right; a mirrored
  // 4 (the mockup's mistake) would put that segment on the glyph left.
  g.carried = null;
  pov = dynamicMeshes(g, 'pov', [8, 8]).opaque;
  const lit = near(pov, full).map((v) => ({
    t: (v[0] - centre[0]) * CAB_DISPLAY.right[0] + (v[1] - centre[1]) * CAB_DISPLAY.right[1],
    s: v[2] - centre[2],
  }));
  const lower = lit.filter((v) => v.s < -0.04), upperLeft = lit.filter((v) => v.s > 0.02 && v.t < -0.02);
  assert.ok(lower.length > 0, 'digit 4: one lower segment (C)');
  assert.ok(lower.every((v) => v.t > 0.02), 'digit 4 lower segment is on the glyph right, not mirrored');
  assert.ok(upperLeft.length > 0, 'digit 4 upper-left segment (F) is on the glyph left');
  assert.ok(CAB_DISPLAY.right[1] > 0, 'glyph right points toward the truck right as the driver sees it');
  // Arrival X beside the digit in the cabin (the dashboard arrow hid at arrival; the box shows X).
  g.carried = [1]; g.stacks = [stack([1, 2, 3, 4, 5])]; g.zones = [{ x: 10, y: 8, color: 1, count: 1 }];
  pov = dynamicMeshes(g, 'pov', [8, 8]).opaque;
  assert.equal(near(pov, full).length, 6 * 12, 'cabin box: digit 5 at full strength at arrival');
  assert.equal(near(pov, dim).length, 4 * 12, 'cabin box: arrival X at 40% beside the digit');
  // Every truck carries the box: another truck shows its own glyph in its own colour.
  const other = truckView(g, addTruck(g, 'Other', 1));
  Object.assign(other.fl, { x: 20, y: 8, a: 0, speed: 0, gear: 'D' });
  other.carried = [1]; other.carriedPen = [{ crash: 0, sq: 0 }]; other.carriedOffs = [{ x: 0, y: 0 }]; other.carriedRel = 0;
  g.zones = [{ x: 28, y: 8, color: 1, count: 1 }];
  pov = dynamicMeshes(g, 'pov', [8, 8]).opaque;
  const otherCentre = [20 + CAB_DISPLAY.center[0], 8 + CAB_DISPLAY.center[1], CAB_DISPLAY.center[2]];
  assert.equal(near(pov, roofStrengthColor(truckSegmentColor(1), ROOF_NAV_STRENGTH), otherCentre).length, 12,
    'another truck shows its cabin box arrow at 40% in its own colour');
  assert.equal(near(pov, truckGhostColor(1), otherCentre).length, 13 * 12,
    'another truck cabin box ghosts its unlit segments');
  const otherOv = dynamicMeshes(g, 'ov', [8, 8]).opaque;
  assert.equal(near(otherOv, roofStrengthColor(truckSegmentColor(1), ROOF_NAV_STRENGTH), otherCentre).length, 12,
    'overview: another truck cabin box arrow shows on its model');
  // Dashboard keeps only the sorter arrow; repair and zone channels are gone.
  const fills = [], ctx = new Proxy({ fill: () => fills.push(ctx.fillStyle) },
    { get: (t, k) => k in t ? t[k] : () => {}, set: (t, k, v) => { t[k] = v; return true; } });
  g.carriedPen = [{ crash: 1 }]; g.repair = { x: 16, y: 8 }; g.stacks = [];
  setSorterHint({ x: 8, y: 16 });
  drawGpsDashboard(ctx, g, 0, 0, 300, 200);
  setSorterHint(null);
  assert.deepEqual(fills, ['#42a5f5'], 'dashboard draws the sorter arrow only, no repair or zone arrow');
}

// Dark mode: headlights, reverse/brake lights; ceiling fixtures give no point light
{
  const g = newGame(1);
  const eye = [g.fl.x, g.fl.y];
  assert.equal(dynamicMeshes(g, 'pov', eye).lights.length, 0, 'light mode has no point lights');
  setThemeMode('dark');
  let ls = dynamicMeshes(g, 'pov', eye).lights;
  const heads = ls.filter((l) => l.cone === 0.78);
  assert.equal(heads.length, 2, 'two headlights');
  assert.equal(ls.length, 5, 'headlights, fork carriage light and idle tail glow while standing still');
  assert.ok(heads.every((l) => l.z > 1.2 && !l.noShadow && Math.abs(l.y - g.fl.y) > 0.3), 'headlights sit on the overhead guard corners and cast shadows');
  assert.ok(ls.filter((l) => l.cone === 0.8).every((l) => l.noShadow && l.z < 1.2), 'the fork carriage light casts no shadows');
  setShadowQuality('high');
  const sample = newGame(26, 0, true);
  Object.assign(sample.fl, { x: 8.509566385411173, y: 15.756403175872967, a: -1.0206594307984866, gear: 'R' });
  const highReverse = dynamicMeshes(sample, 'ov', [sample.fl.x, sample.fl.y + 10]).lights.filter((l) => l.cone === 0.45);
  assert.equal(highReverse.length, 2, 'High quality retains two reverse lights');
  setShadowQuality('low');
  assert.equal(shadowConfig().lights, 8, 'Low quality tests up to eight lights for shadows');
  const lowLights = dynamicMeshes(sample, 'ov', [sample.fl.x, sample.fl.y + 10]).lights;
  const lowHeads = lowLights.filter((l) => l.cone === 0.78);
  assert.equal(lowHeads.length, 1, 'Low quality combines the two headlight sources');
  assert.ok(lowHeads[0].lowShadow, 'the combined headlight casts shadows');
  const center = toWorld(sample.fl, ROOF_LAMP_X, 0);
  assert.ok(Math.hypot(lowHeads[0].x - center.x, lowHeads[0].y - center.y) < 1e-9, 'the merged source is centered between the bulbs');
  assert.ok(lowHeads[0].col.every((v, i) => Math.abs(v - heads[0].col[i] - heads[1].col[i]) < 1e-9), "the merged light preserves the two headlights' combined intensity");
  const lowReverse = lowLights.filter((l) => l.cone === 0.45);
  assert.equal(lowReverse.length, 1, 'Low quality combines the two reverse-light sources');
  assert.ok(lowReverse[0].lowShadow, 'the combined reverse light casts shadows');
  const reverseCenter = toWorld(sample.fl, TAIL_X, 0);
  assert.ok(Math.hypot(lowReverse[0].x - reverseCenter.x, lowReverse[0].y - reverseCenter.y) < 1e-9, 'the merged reverse source is centered between the lamps');
  assert.ok(lowReverse[0].col.every((v, i) => Math.abs(v - highReverse.reduce((sum, l) => sum + l.col[i], 0)) < 1e-9), "the merged reverse light preserves the two lamps' combined intensity");
  const otherId = addTruck(sample, 'Other', 1), other = truckView(sample, otherId);
  Object.assign(other.fl, { x: 30, y: 24, a: 0, gear: 'R' });
  sample.ghostPairs = [];
  const multiLights = dynamicMeshes(sample, 'ov', [sample.fl.x, sample.fl.y + 10]).lights;
  const designated = multiLights.filter((l) => l.lowShadow);
  assert.equal(designated.length, 4, 'each reversing forklift has one merged shadow-casting headlight and reverse light');
  assert.equal(designated.filter((l) => l.cone === 0.78).length, 2, 'both multiplayer headlights are designated for shadows');
  assert.equal(designated.filter((l) => l.cone === 0.45).length, 2, 'both multiplayer reverse lights are designated for shadows');
  assert.ok(multiLights.slice(0, 4).every((l) => l.lowShadow), 'designated lights lead the shadow budget');
  setShadowQuality('high');
  assert.equal(dynamicMeshes(sample, 'ov', [sample.fl.x, sample.fl.y]).lights.filter((l) => l.cone === 0.78).length, 4, 'High quality retains two headlight sources per forklift');
  run(g, { down: true }, 0.5);
  ls = dynamicMeshes(g, 'pov', eye).lights;
  assert.ok(g.fl.speed < -0.05 && ls.length === 7, 'reversing adds two reverse lights');
  run(g, { up: true }, 0.03);
  assert.ok(g.fl.brake && dynamicMeshes(g, 'pov', eye).lights.length >= 7, 'throttle against the motion brakes');
  setThemeMode('light');
  console.log('dark lights ok');
}

// Zone labels never sit under a wall (e.g. a drop point at the south border); all drop points of an area near the south wall are labelled above
{
  for (let n = 1; n <= 40; n++) {
    const g = newGame(n);
    for (const z of g.zones) {
      const p = zoneLabelPos(g, z);
      assert.ok(!g.walls.some((w) => p.x + 0.4 > w.x && p.x - 0.4 < w.x + w.w && p.y + 0.25 > w.y && p.y - 0.25 < w.y + w.h), `zone label hidden by a wall on level ${n}`);
    }
    for (const c of new Set(g.zones.map((z) => z.color))) {
      const side = g.zones.filter((z) => z.color === c).map((z) => Math.sign(zoneLabelPos(g, z).y - z.y));
      assert.ok(side.every((v) => v === side[0]) || g.zones.length < 2, `mixed label sides in one area on level ${n}`);
    }
  }
  console.log('zone labels ok');
}


// The cabin camera keeps facing forward while the truck reverses
{
  const g = newGame(1);
  run(g, { down: true }, 0.6);
  assert.equal(g.fl.gear, 'R', 'truck is reversing');
  const cab = povCamera(g, 800, 500), back = projectPoint(cab.vp, g.fl.x + Math.cos(g.fl.a) * 6, g.fl.y + Math.sin(g.fl.a) * 6, 0.5, 800, 500);
  assert.ok(back && Math.abs(back[0] - 400) < 400, 'cabin camera still looks along the heading in reverse');
  console.log('cabin camera reverse view ok');
}

// chase camera orbits upwards when a wall hides the forklift
{
  const g = newGame(1);
  g.walls = [];
  assert.equal(clearChaseTilt(g, 11, g.fl.a, 0, CHASE_TILT), CHASE_TILT);
  const a = g.fl.a, p = toWorld(g.fl, FL.back, 0), eye = chaseRig(g, 11, CHASE_TILT, null, 0, a).eye, back = Math.hypot(eye[0] - p.x, eye[1] - p.y) * 0.2; // wall between camera and truck
  g.walls = [{ x: p.x - Math.cos(a) * back - 1, y: p.y - Math.sin(a) * back - 1, w: 2, h: 2 }];
  const t = clearChaseTilt(g, 11, a, 0, CHASE_TILT);
  assert.ok(t < CHASE_TILT, 'camera should lift over the wall');
  console.log('chase wall clearing ok');
}

// chase camera orbit keeps its distance to the tines' middle
{
  const g = newGame(1), r = chaseRig(g, 11, CHASE_TILT, null, 0, g.fl.a), p = toWorld(g.fl, (FL.tineX0 + FL.tineX1) / 2, 0);
  const q = chaseOrbit(g, r.pos, Math.PI / 4);
  assert.ok(Math.abs(Math.hypot(q[0] - p.x, q[1] - p.y) - r.maxD) < 1e-9, 'orbit keeps the distance');
  const back = chaseOrbit(g, q, -Math.PI / 4);
  assert.ok(Math.hypot(back[0] - r.pos[0], back[1] - r.pos[1]) < 1e-9, 'orbit is reversible');
  console.log('chase orbit ok');
}


// chase camera: zooms out with speed, looks higher with raised forks, drifts faster when steering
{
  const g = newGame(1), still = chaseRig(g, 11, CHASE_TILT, null, 0, g.fl.a);
  g.ef = 3;
  assert.ok(chaseRig(g, 11, CHASE_TILT, null, 0, g.fl.a).tz > still.tz, 'raised forks lift the look-at point');
  g.fl.speed = 3;
  assert.ok(chaseRig(g, 11, CHASE_TILT, null, 0, g.fl.a).maxD > still.maxD * 1.15, 'speed zooms the chase view out');
  const far = [g.fl.x - 20, g.fl.y], straight = chaseDrift(g, far, still.maxD, 0.1);
  g.fl.steer = FL.maxSteer;
  const turning = chaseDrift(g, far, still.maxD, 0.1);
  assert.ok(Math.hypot(turning[0] - far[0], turning[1] - far[1]) > Math.hypot(straight[0] - far[0], straight[1] - far[1]), 'steering speeds up the drift');
  // shuffling: a short reversal must not pull the camera to the front of the truck; a sustained one does
  const h = newGame(1);
  h.fl.a = 0;
  const tc = toWorld(h.fl, (FL.tineX0 + FL.tineX1) / 2, 0), behind = [tc.x - 5, tc.y];
  let pos = behind;
  h.fl.speed = 3;
  for (let i = 0; i < 5; i++) pos = chaseDrift(h, pos, 5, 0.1);
  h.fl.speed = -3;
  for (let i = 0; i < 3; i++) pos = chaseDrift(h, pos, 5, 0.1);
  assert.ok(Math.abs(pos[0] - behind[0]) < 0.2, 'a short reversal keeps the camera behind the truck');
  for (let i = 0; i < 20; i++) pos = chaseDrift(h, pos, 5, 0.1);
  assert.ok(pos[0] - behind[0] > 1, 'a sustained reversal swings the camera to the front');
  console.log('chase tuning ok');
}


{ // the inspector photo keeps clear of touch controls (portrait tablet: Menu button top right, pads at the bottom)
  const btn = (left, top, right, bottom) => ({ left, top, right, bottom });
  const blocked = [btn(700, 8, 780, 48), btn(16, 900, 100, 1080), btn(600, 900, 780, 1080)];
  const base = { vw: 800, vh: 1100, w: 360, h: 270, blocked };
  const hits = (p) => blocked.some((b) => p.x < b.right && p.x + p.w > b.left && p.y < b.bottom && p.y + p.h > b.top);
  const p = placePhoto(base);
  assert.equal(p.corner, 1, 'slides off the Menu button to the free top-left corner');
  assert.ok(!hits(p) && p.scale === 1);
  assert.equal(placePhoto({ ...base, blocked: [] }).corner, 0, 'no touch controls: stays top right');
  const tight = placePhoto({ vw: 800, vh: 330, w: 500, h: 300, blocked: [btn(380, 100, 420, 200)] });
  assert.equal(tight.scale, 0.5, 'shrinks when no corner fits at full size');
  const first = placePhoto({ vw: 1600, vh: 900, w: 360, h: 270 }), second = placePhoto({ vw: 1600, vh: 900, w: 360, h: 270, avoid: [first] });
  assert.ok(first.corner === 0 && second.corner !== 0, 'a second popup takes another corner instead of covering the first');
  const gauge = btn(1102, 44, 1184, 234), compass = btn(1151, 240, 1199, 284), hud = [gauge, compass];
  const g1 = placePhoto({ vw: 1200, vh: 800, w: 360, h: 270, blocked: hud });
  assert.ok(g1.corner !== 0 && ![gauge, compass].some((b) => g1.x < b.right && g1.x + g1.w > b.left && g1.y < b.bottom && g1.y + g1.h > b.top), 'the photo leaves the fork gauge and compass clear');
  console.log('photo placement ok');
}

{ // touch: re-shown photos are as large as new ones; desktop keeps them smaller
  assert.equal(popupScale(true, true), popupScale(false, true));
  assert.ok(popupScale(true, false) < popupScale(false, false));
  assert.ok(popupScale(false, true) >= 1.5 * popupScale(false, false) && popupScale(false, true) <= 2 * popupScale(false, false), 'touch popups are 50-100% bigger');
}

{ // barrel drop points carry the shared floor-grate decal
  const grate = floorGrateDecal(2, 3);
  assert.equal(grate.length, 6);
  assert.deepEqual(grate[0].pts.map(([x, y]) => [+x.toFixed(2), +y.toFixed(2)]), [[1.6, 2.6], [2.4, 2.6], [2.4, 3.4], [1.6, 3.4]]);
  assert.ok(grate.slice(1).every((slot) => slot.fill === 'rgba(120,126,132,0.55)'));
  const discGrate = floorGrateDecal(0, 0, 0.55);
  assert.ok(discGrate.every((d) => d.pts.every(([x, y]) => Math.hypot(x, y) <= 0.4)),
    'the repair grate is small on the turntable disc');
  const spun = floorGrateDecal(0, 0, 0.55, Math.PI / 2);
  const rot = ([x, y]) => [-y, x];
  assert.ok(spun.every((d, i) => d.pts.every((pt, j) => {
    const [rx, ry] = rot(discGrate[i].pts[j]);
    return Math.abs(pt[0] - rx) < 1e-9 && Math.abs(pt[1] - ry) < 1e-9;
  })), 'the repair grate rotates with the turntable angle');
}

{ // gallery photos carry their points
  assert.equal(scoreText({ base: 200, crash: 23, square: 15, total: 162 }), '200 − 23 damage − 15 wonky = 162 pts');
  assert.equal(scoreText({ base: 100, crash: 0, oil: 20, square: 15, total: 65 }), '100 − 20 oil − 15 wonky = 65 pts');
  assert.equal(scoreText({ base: 100, crash: 0, square: 0, total: 100 }), '100 pts');
  const p = { layers: [0], pens: [{ crash: 0 }] };
  assert.equal(stripHeight({ ...p, score: { base: 100, crash: 0, square: 0, total: 100 } }), stripHeight(p) + 26, 'the points take one more caption line');
}

console.log('render tests passed');

{ // Photos freeze the real scene and conservatively omit stacks behind a wall.
  const g = newGame(1);
  g.w = 25; g.h = 20;
  const target = { x: 4, y: 10, layers: [0], rots: [0], offs: [{ x: 0, y: 0 }], pen: [{ crash: 0, sq: 0 }] };
  const hidden = { ...target, x: 15 };
  const moving = { ...target, x: 16, fallZ: 1 };
  const exposed = { ...target, x: 15, y: 1 };
  g.stacks = [target, hidden, moving, exposed];
  g.walls = [{ x: 7, y: 7, w: 1, h: 6 }];
  g.inspections.photos = { old: { scene: { state: { previous: true } } } };
  const scene = capturePhotoScene(g, target, 0, 1.4);
  assert.equal(scene.state.photoLight, null, 'synthetic photos do not invent an inspector light');
  assert.deepEqual(scene.state.stacks.map((s) => [s.x, s.y]), [[4, 10], [16, 10], [15, 1]], 'moving and partially exposed stacks are retained');
  assert.equal(scene.state.inspector.show, 0, 'the camera does not see its own bot');
  assert.equal(scene.state.inspections, undefined, 'earlier inspection records are not nested in the scene');
  const frozen = JSON.stringify(scene);
  target.layers[0] = 2;
  g.walls[0].x = 9;
  g.fl.x += 3;
  assert.equal(JSON.stringify(scene), frozen, 'later changes cannot alter the photo');
  const restored = JSON.parse(frozen).state;
  bindTrucks(restored);
  const cam = photoCamera({ scene, layers: [0], view: 0, dist: 1.4 }, 400, 300);
  assert.ok(Math.abs(cam.eye[0] - 2.6) < 1e-9 && cam.eye[1] === 10, 'camera uses the saved world position');
  assert.ok(staticMeshes(restored, 'pov').opaque.count > 0);
  assert.ok(dynamicMeshes(restored, 'pov', cam.eye).opaque.count > 0, 'the captured scene can be rebuilt after JSON round-trip');
}

{ // Captured flashlight remains active in photo rendering without drawing the inspector.
  const g = newGame(1, 0), target = { x: 8, y: 5, layers: [0], rots: [0], pen: [{}] };
  g.truck.gone = true; g.stacks = [target]; g.zones = [];
  for (const key of BOT_KEYS) g[key] = null;
  g.inspector = { x: 6.6, y: 5, a: 0, show: 1, shooting: 1, aim: { x: 8, y: 5, h: 1 } };
  const light = inspectorFlashlight(g.inspector);
  const scene = capturePhotoScene(g, target, 0, 1.1, light);
  g.inspector.shooting = 0;
  const restored = JSON.parse(JSON.stringify(scene)).state;
  bindTrucks(restored);
  try {
    for (const theme of ['light', 'dark']) {
      setThemeMode(theme);
      assert.equal(restored.inspector.show, 0, 'the camera does not render the inspector');
      assert.deepEqual(dynamicMeshes(restored, 'pov', [6.9, 5]).lights, [light], `${theme}: the photo retains the spotlight`);
      restored.photoLight = null;
      assert.deepEqual(dynamicMeshes(restored, 'pov', [6.9, 5]).lights, [], 'older photos without a light remain unlit');
      restored.photoLight = light;
    }
  } finally {
    setThemeMode('light');
  }
}

{ // The flashlight cone matches the photo width: half strength on the frame edge.
  let previous = Infinity;
  for (let n = 1; n <= 5; n++) {
    const b = { x: 0, y: 0, a: 0, show: 1, shooting: 0.5, aim: { x: 2.06, y: 0, h: n } };
    const cone = inspectorFlashlight(b).cone;
    const cam = photoCamera({ layers: Array(n).fill(0), dist: 1.76, scene: { origin: { x: 0, y: 0 } } }, 400, 300);
    const hfov = 2 * Math.atan(Math.tan(cam.vfov / 2) * 400 / 300);
    assert.ok(Math.abs(cone - (Math.cos(hfov / 2) - 0.1)) < 1e-9,
      `a ${n}-layer scan beam is as wide as its photo`);
    assert.ok(cone < previous, 'taller stacks get a wider beam');
    previous = cone;
  }
  assert.ok(previous > 0.35 && previous < 0.4, 'the five-layer cone stays near the old fixed cone');
  const area = { x: 5, y: 5, w: 5, h: 2 }, center = { x: 7.5, y: 6 };
  const g = { stacks: [{ x: 6, y: 6, layers: [0] }, { x: 9, y: 6, layers: [0, 0] }] };
  const b = { x: 0, y: 6, a: 0, show: 1, shooting: 0.5, aim: { x: center.x, y: center.y, h: 1 },
    task: { type: 'zone-photo', area, center, zones: [{ x: 6, y: 6 }, { x: 9, y: 6 }] } };
  const cone = inspectorFlashlight(b, g).cone;
  assert.ok(cone > 0.7, `the area beam narrows to the area frame instead of flooding (cone=${cone})`);
}

{ // damaged boxes carry a warning symbol in the inspector photo
  assert.deepEqual(boxStatus({ crash: 10, sq: 5 }), { damaged: true, crooked: true });
  assert.deepEqual(boxStatus({ crash: 10, wide: true, sq: 5 }), { damaged: false, crooked: true });
  assert.deepEqual(boxStatus({ crash: 10, barrelPart: 'base' }), { damaged: true, crooked: false }, 'a damaged barrel is repairable now');
  const photo = { n: 1, ok: false, layers: [0, 1], rots: [0, 0], offs: [{ x: 0, y: 0 }, { x: 0, y: 0 }], pens: [{ crash: 0 }, { crash: 10 }], view: 0, dist: 2 };
  const proj = (p) => { const cam = photoCamera(p, 400, 300); return (x, y, z) => projectPoint(cam.vp, x, y, z, 400, 300); };
  const symbols = (p) => damageSpots(p, proj(p)).length;
  assert.ok(photoCamera({ ...photo, dist: 6 }, 400, 300).vfov
    < photoCamera({ ...photo, dist: 6, frameRadius: 4 }, 400, 300).vfov,
  'an area photo widens its view to frame the taped perimeter');
  for (const [w, h] of [[400, 300], [300, 400]]) for (const view of [0, Math.PI / 4]) {
    const areaPhoto = { ...photo, view, dist: 5.2, frameArea: { w: 4, h: 4, layers: 4 },
      scene: { origin: { x: 0, y: 0 } } };
    const cam = photoCamera(areaPhoto, w, h);
    for (const x of [-2.6, 2.6]) for (const y of [-2.6, 2.6]) for (const z of [0, 4 * LEVEL_H]) {
      const p = projectPoint(cam.vp, x, y, z, w, h);
      assert.ok(p && p[0] >= 0 && p[0] <= w && p[1] >= 0 && p[1] <= h,
        'the close wide-angle photo frames every area corner at the tallest stack height');
    }
  }
  { // A frame wider than the distance must not go fisheye: the wonky
    // truck portrait had frame corners behind the lens and vfov 174.8°.
    const wonky = { layers: 3, dist: 3.53, view: -136 * Math.PI / 180,
      frameRadius: 2.6, frameArea: { w: 3.4, h: 3.4, layers: 3 }, scene: {} };
    const saved = photoFraming(wonky);
    assert.ok(saved.vfov <= 2.2 && saved.pitch > 0,
      `a saved oversized frame frames sanely (vfov=${saved.vfov}, pitch=${saved.pitch})`);
    const truck = photoFraming({ ...wonky, frameArea: { w: 1.6, h: 1.6, layers: 3 } });
    assert.ok(truck.vfov > 1.1 && truck.vfov < 1.35,
      `the truck frame is a portrait, not a fisheye (vfov=${truck.vfov})`);
    const degenerate = photoFraming({ layers: 1, dist: 1.2, view: 0.7,
      frameArea: { w: 6, h: 6, layers: 5 }, scene: {} });
    assert.ok(degenerate.vfov <= 2.2 && Number.isFinite(degenerate.pitch),
      'even a degenerate frame stays under the vfov cap');
  }
  assert.equal(symbols(photo), 1, 'one symbol, on the damaged box only');
  assert.equal(symbols({ ...photo, pens: photo.pens.map((q) => ({ ...q, crash: 0 })) }), 0, 'no symbol without damage');
  assert.equal(symbols({ ...photo, pens: [{ crash: 0 }, { crash: 10, wide: true }] }), 0, 'no symbol on a damaged wide box');
  assert.equal(symbols({ ...photo, pens: [{ crash: 10, barrelPart: 'base' }, { crash: 10, barrelPart: 'top' }] }), 1, 'a damaged barrel carries the warning symbol now that it can be repaired');
  const [spot] = damageSpots(photo, proj(photo));
  assert.ok(spot.c[0] > 0 && spot.c[0] < 400 && spot.c[1] > 0 && spot.c[1] < 300 && spot.r > 5, 'the symbol lands on the box inside the picture');
  const noGl = new Proxy({}, { get: (t, k) => (k === 'measureText' ? () => ({ width: 10 }) : k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {}), set: () => true });
  drawPhoto(noGl, photo); // without WebGL only the frame and text are drawn
  assert.deepEqual(captionLines('THE TRUCK HAS NOT MOVED. WE HAVE.'),
    ['THE TRUCK HAS NOT MOVED.', 'WE HAVE.'], 'truck captions split at the sentence break');
  assert.deepEqual(captionLines('CLOSE ENOUGH TO HEAR THE BEEP.'),
    ['CLOSE ENOUGH TO', 'HEAR THE BEEP.'], 'a single sentence balances over two lines');
  { // the caption is drawn as two lines, never squeezed onto one
    const texts = [], scales = [];
    const ctx = new Proxy({}, { get: (t, k) => (k === 'measureText' ? (s) => ({ width: s.length * 20 })
      : k === 'fillText' ? (s) => texts.push(s)
      : k === 'scale' ? (x, y) => scales.push([x, y])
      : k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {}),
      set: () => true });
    drawPhoto(ctx, { ...photo, pens: [{ crash: 0 }, { crash: 0 }], caption: 'WE ARE NOT FOLLOWING THE TRUCK. WE ARE ESCORTING IT.' });
    assert.deepEqual(texts, ['WE ARE NOT FOLLOWING THE TRUCK.', 'WE ARE ESCORTING IT.'],
      'the truck caption renders on two lines');
    assert.ok(scales.every(([x, y]) => x === y), 'caption scaling is uniform, not a horizontal squeeze');
  }
  { // Caption and verdict keep the gallery proportions at every render size
    // (preview 200, gallery 400, reel detail 800, export 1200): the scale
    // grows exactly with the picture and the widest line always fits.
    const scaleAt = (photoAt, w, h) => {
      const scales = [];
      const ctx = new Proxy({}, { get: (t, k) => (k === 'measureText' ? (s) => ({ width: s.length * 20 })
        : k === 'scale' ? (x, y) => scales.push([x, y])
        : k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {}),
        set: () => true });
      drawPhoto(ctx, photoAt, w, h);
      return scales.at(-1)[0];
    };
    const truck = { ...photo, pens: [{ crash: 0 }, { crash: 0 }],
      caption: 'WE POSED. THE TRUCK PRETENDED NOT TO NOTICE.' };
    const widest = 'THE TRUCK PRETENDED NOT TO NOTICE.'.length * 20;
    for (const [w, h] of [[200, 150], [400, 300], [800, 600], [1200, 900]]) {
      const scale = scaleAt(truck, w, h);
      assert.ok(Math.abs(scale - scaleAt(truck, 400, 300) * w / 400) < 1e-9,
        `caption scale is proportional at ${w}px wide`);
      assert.ok(widest * scale <= w - 50 * w / 400 + 1e-9,
        `the widest caption line fits the strip at ${w}px wide`);
      assert.equal(scaleAt({ ...truck, caption: undefined, ok: true }, w, h), w / 400,
        `the verdict scales with the picture at ${w}px wide`);
    }
  }
  for (const n of [1, 3, 5]) { // the camera frames the whole stack at any height
    const p = { ...photo, layers: Array(n).fill(0), dist: 1.6 }, cam = photoCamera(p, 400, 300), top = n * LEVEL_H;
    for (const z of [0, top]) for (const dx of [-0.5, 0.5]) {
      const q = projectPoint(cam.vp, dx, 0, z, 400, 300);
      assert.ok(q && q[0] > 0 && q[0] < 400 && q[1] > 0 && q[1] < 300, `corner (${dx}, ${z}) of a ${n}-box stack is in the picture`);
    }
  }
  const bad = { ...photo, pens: [{ crash: 22.6, sq: 0 }, { crash: 0, sq: 0 }, { crash: 5, sq: 10 }, { crash: 0, sq: 15 }] };
  assert.deepEqual(issues(bad), ['Box 1 has 23 pt damage', 'Box 3 has 5 pt damage and is rotated', 'Box 4 is rotated'], 'issues are listed per box, lowest box is 1');
  assert.deepEqual(issues({ ...photo, pens: [{ crash: 0 }, { crash: 0 }] }), []);
  assert.deepEqual(issues({ ...photo, pens: [{ crash: 30, wide: true, sq: 5 }, { crash: 20, barrelPart: 'base' }, { crash: 20, barrelPart: 'top' }] }), ['Box 1 is rotated', 'Box 2 has 20 pt damage'], 'wide-box damage is not listed (cannot be repaired); barrel damage is, wonkiness is');
  assert.deepEqual(issues({ ...photo, pens: [{ crash: 2, barrelPart: 'base', oilPct: 60, leakPctPerSec: 0.8 }, { crash: 2, barrelPart: 'top' }] }),
    ['Barrel is 60 % full and leaking 0.8 % per second'], 'the barrel line states fill and leak rate instead of damage');
  assert.deepEqual(issues({ ...photo, pens: [{ crash: 0, barrelPart: 'base', oilPct: 40, leakPctPerSec: 0 }, { crash: 0, barrelPart: 'top' }] }),
    ['Barrel is 40 % full'], 'a repaired barrel states its fill without a leak rate');
  assert.deepEqual(issues({ ...photo, pens: [{ crash: 0, barrelPart: 'base', oilPct: 100, leakPctPerSec: 0 }, { crash: 0, barrelPart: 'top' }] }),
    [], 'a full, undamaged barrel has no improvement potential and gets no status line');
  assert.deepEqual(issues({ ...photo, pens: [{ crash: 0, barrelPart: 'base', oilPct: 100, leakPctPerSec: 0 }, { crash: 5, barrelPart: 'top' }] }),
    ['Barrel is 100 % full and leaking 1 % per second'], 'a full but leaking barrel still gets its status line');
  assert.deepEqual(issues({ ...photo, pens: [
    { crash: 0, barrelPart: 'base', oilPct: 100, leakPctPerSec: 0 }, { crash: 0, barrelPart: 'top' },
    { crash: 0, barrelPart: 'base', oilPct: 75, leakPctPerSec: 0 }, { crash: 0, barrelPart: 'top' },
  ] }), ['Barrel is 75 % full'], 'with several barrels only the improvable ones are listed');
  assert.ok(stripHeight(bad) > stripHeight(photo), 'the caption strip grows with the list');
  console.log('damage symbol ok');
}

{ // Shift directions follow each box's fork-entry axis, not the world or camera axes.
  const zone = { x: 10, y: 8 };
  const photoFor = (a, dx, dy, shift = 5, sq = 0) => {
    const stack = { x: zone.x, y: zone.y, a, layers: [0], rots: [a], offs: [{ x: dx, y: dy }], pen: [{ crash: 0, sq, shift }] };
    return makePhoto(stack, false, 0, 1.4, 1, 0, zone);
  };
  assert.deepEqual(issues(photoFor(0, 0.3, 0)), ['Box 1 is shifted lengthwise']);
  assert.deepEqual(issues(photoFor(0, 0, -0.3)), ['Box 1 is shifted sidewise']);
  assert.deepEqual(issues(photoFor(Math.PI / 2, 0, 0.3)), ['Box 1 is shifted lengthwise']);
  assert.deepEqual(issues(photoFor(Math.PI / 2, 0.3, 0)), ['Box 1 is shifted sidewise']);
  assert.deepEqual(issues(photoFor(Math.PI / 4, 0.3, 0, 5, 10)), ['Box 1 is rotated and shifted lengthwise and sidewise']);
  assert.deepEqual(issues(photoFor(Math.PI / 4, 0, 0, 5, 10)), ['Box 1 is rotated and outside the drop point']);
  assert.deepEqual(issues(photoFor(0, 0.1, 0.1, 0)), [], 'movement inside the drop point is not penalized');
  assert.deepEqual(issues({ pens: [{ crash: 0, sq: 0, shift: 5 }] }), ['Box 1 is shifted'], 'older reports do not claim a direction');
  const saved = JSON.parse(JSON.stringify(photoFor(Math.PI / 2, 0, 0.3)));
  assert.deepEqual(issues(saved), ['Box 1 is shifted lengthwise'], 'directions survive serialization');
}

// Gauge badges follow reported boxes through pickup and splitting.
{
  const g = newGame(1);
  flatWorld(g);
  const stack = { x: 10, y: 5, layers: [0, 0], a: 0, rots: [0, 0], offs: [{ x: 0, y: 0 }, { x: 0, y: 0 }], pen: [{ crash: 10, sq: 5 }, { crash: 10, sq: 5 }] };
  const zone = { x: 10, y: 5, color: 0, count: 2 };
  g.zones = [zone];
  g.stacks = [stack];
  const key = '10,5,0';
  faceStack(g, 0);
  const symbols = () => {
    let warnings = 0, diamonds = 0, style;
    const ctx = new Proxy({}, {
      get: (t, k) => k === 'fillRect' ? () => { if (style === '#ffe082') diamonds++; }
        : k === 'fillText' ? (text) => { if (text === '!') warnings++; } : () => {},
      set: (t, k, v) => { if (k === 'fillStyle') style = v; return true; },
    });
    drawForkGauge(ctx, g, 100, 100);
    return [warnings, diamonds];
  };
  assert.deepEqual(symbols(), [0, 0], 'unreported boxes have no badges');
  g.inspections.seen = [key];
  g.inspections.sigs[key] = stackSig(stack);
  g.inspections.photos[key] = { ok: true, pens: stack.pen.map((p) => ({ ...p })) };
  recordBoxFindings(stack, g.inspections.photos[key]);
  assert.deepEqual(symbols(), [2, 2], 'the inspection reveals badges for the stack');
  g.H = 1;
  forkUp(g);
  assert.deepEqual(symbols(), [2, 0], 'splitting clears wonkiness on both parts but preserves damage');
  update(g, { horn: true }, 1 / 120);
  assert.deepEqual(symbols(), [2, 0], 'nudging floor and carried boxes preserves damage badges');
}

{
  const g = newGame(1);
  flatWorld(g);
  const stack = { x: 10, y: 5, layers: [0, 0], a: 0, rots: [0, 0], offs: [{ x: 0, y: 0 }, { x: 0, y: 0 }],
    pen: [{ crash: 10, sq: 5, reportedDamage: true, reportedWonky: true }, { crash: 0, sq: 5, reportedWonky: true }] };
  g.stacks = [stack]; faceStack(g, 0);
  g.H = 0; forkUp(g);
  assert.deepEqual(g.carriedPen.map((p) => [!!p.reportedDamage, !!p.reportedWonky]), [[true, true], [false, true]],
    'lifting an entire stack preserves each reported finding');
  let warnings = 0, diamonds = 0, style;
  const ctx = new Proxy({}, {
    get: (t, k) => k === 'fillRect' ? () => { if (style === '#ffe082') diamonds++; }
      : k === 'fillText' ? (text) => { if (text === '!') warnings++; } : () => {},
    set: (t, k, v) => { if (k === 'fillStyle') style = v; return true; },
  });
  drawForkGauge(ctx, g, 100, 100);
  assert.deepEqual([warnings, diamonds], [1, 2], 'the carried stack displays its known warnings');
}


// Tine guide interaction map splits two candidates vertically and three as a pyramid.
{
  const widths = (stacks) => {
    const g = newGame(1, 0, true);
    flatWorld(g);
    g.stacks = stacks;
    Object.assign(g.fl, { x: 9, y: 5, a: 0, speed: 0 });
    const rects = [];
    const ctx = new Proxy({}, {
      get: (t, k) => k === 'strokeRect' ? (x, y, w, h) => rects.push([x, y, w, h]) : () => {},
      set: () => true,
    });
    drawForkGauge(ctx, g, 100, 100);
    return rects.filter(([x, y, w, h]) => x >= 103 && w < 24 && h <= 18);
  };
  const two = widths([{ x: 10, y: 4.5, layers: [0], a: 0 }, { x: 10, y: 5.5, layers: [1], a: 0 }]);
  assert.equal(two.length, 2, 'two candidates draw two segments');
  assert.ok(two[0][0] < two[1][0] && two[0][2] < 12, 'two segments split vertically');
  const three = widths([
    { x: 10, y: 4.5, layers: [0], a: 0 },
    { x: 10, y: 5.5, layers: [1], a: 0 },
    { x: 10.65, y: 5, layers: [2], a: 0 },
  ]);
  assert.equal(three.length, 3, 'three candidates draw three segments');
  assert.ok(three.some(([x, y, w, h]) => x > 103 && h < 10), 'pyramid has a centred top segment');
}

{ // tape strips stay on the lid and grow with the repair
  const sizes = [1, 2, 6].map((n) => tapeShapes({ tape: n }));
  assert.deepEqual(sizes.map((a) => a.length), [1, 2, 6]);
  assert.ok(sizes[2].every((poly) => poly.length > 2 && poly.every(([u, v]) => Math.abs(u) <= 0.5 + 1e-9 && Math.abs(v) <= 0.5 + 1e-9)));
  console.log('tape ok');
}

// Botspeak bubbles are drawn above a talking bot for SAY_SECS only, in the bot's own text.
{
  const { drawBotSpeech } = await import('../js/gl/overlay.js');
  const { speak, BOTSPEAK, SAY_SECS, COOLDOWN_SECS, BUBBLE_CHANCE } = await import('../js/bot.js');
  const g = newGame(1, 0), texts = [];
  Object.assign(g.bot, { x: 5, y: 5, a: 0, show: 1 });
  const ctx = new Proxy({}, {
    get: (t, k) => k === 'fillText' ? (text) => texts.push(text) : k === 'measureText' ? (text) => ({ width: text.length * 8 }) : k in t ? t[k] : () => {},
    set: (t, k, v) => { t[k] = v; return true; },
  });
  const proj = (x, y) => [x * 10, y * 10, 5];
  drawBotSpeech(ctx, g, proj, 400);
  assert.equal(texts.length, 0, 'a silent bot has no bubble');
  const random = Math.random;
  try {
    for (const roll of [0, BUBBLE_CHANCE - 1e-6, BUBBLE_CHANCE, 0.999999]) {
      Math.random = () => roll;
      g.clock = g.bot.canSpeakAt ?? 0;
      speak(g, g.bot, 'yell');
      assert.equal(g.bot.say.bubble, roll < 0.2, `20% bubble threshold at ${roll}`);
      assert.ok([...BOTSPEAK.yell, ...BOTSPEAK['yell-cleaner']].includes(g.bot.say.text), 'every utterance retains its audio event');
      assert.equal(g.bot.canSpeakAt, g.clock + COOLDOWN_SECS, 'non-bubble speech still respects cooldown');
      texts.length = 0;
      drawBotSpeech(ctx, g, proj, 400);
      drawBotSpeech(ctx, g, proj, 400);
      assert.equal(texts.length, roll < 0.2 ? 2 : 0, 'bubble choice stays fixed across frames');
    }
    Math.random = () => 0;
    g.clock = g.bot.canSpeakAt;
    speak(g, g.bot, 'yell');
  } finally {
    Math.random = random;
  }
  texts.length = 0;
  drawBotSpeech(ctx, g, proj, 400);
  assert.ok(texts.length === 1 && [...BOTSPEAK.yell, ...BOTSPEAK['yell-cleaner']].includes(texts[0]), 'a yelling bot shows a botspeak bubble');
  const previousStorage = globalThis.localStorage;
  globalThis.localStorage = { setItem() {} };
  const original = g.bot.say.text;
  try {
    g.bot.say.text = "DON'T STOP, FIX-BOT!";
    for (const [volume, expected] of [
      [0, null], [0.01, "don't stop, fix-bot!"], [0.5, "don't stop, fix-bot!"],
      [0.51, "Don't Stop, Fix-Bot!"], [0.75, "Don't Stop, Fix-Bot!"],
      [0.76, "DON'T STOP, FIX-BOT!"], [1, "DON'T STOP, FIX-BOT!"],
    ]) {
      setVolume('botspeak', volume);
      for (const fixed of [0, 16]) {
        texts.length = 0;
        drawBotSpeech(ctx, g, proj, 400, fixed);
        assert.deepEqual(texts, expected === null ? [] : [expected], `bubble at ${volume * 100}% with fixed size ${fixed}`);
      }
      assert.equal(g.bot.say.text, "DON'T STOP, FIX-BOT!", 'casing does not alter game state');
    }
  } finally {
    g.bot.say.text = original;
    setVolume('botspeak', 1);
    if (previousStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previousStorage;
  }
  g.clock += SAY_SECS + 0.1; texts.length = 0;
  drawBotSpeech(ctx, g, proj, 400);
  assert.equal(texts.length, 0, 'the bubble disappears after its time');
  // A say with missing text (sparse pool hole, stale save) draws nothing.
  g.bot.say = { text: undefined, reason: 'greet-cone', until: g.clock + SAY_SECS, bubble: true };
  drawBotSpeech(ctx, g, proj, 400);
  assert.equal(texts.length, 0, 'missing speech text is guarded, not drawn');
  console.log('botspeak bubble ok');
}

// Horn label vs greeting at 120 Hz: a rendered frame that ran no simulation
// step shows the label from raw input without touching simulation-owned
// truck.horn, so the next step still sees the rising edge and greets.
{
  const g = newGame(4, 0);
  Object.assign(g.fl, { x: 4, y: 6, a: 0, speed: 0 });
  for (const k of ['inspector', 'coneBot', 'tapeBot', 'fixBot', 'sorterBot']) g[k].show = 0;
  Object.assign(g.bot, { x: 2, y: 2, a: 0, show: 1, mode: 'out', state: 'working', path: [], passing: null });
  // Frame with no update step (acc < STEP at 120 Hz): label on, sim untouched.
  assert.deepEqual(honkers(g, true).map((t) => t.id), [g.truck.id], 'label reacts to raw input before any step');
  assert.equal(g.horn, false, 'rendering does not write simulation horn state');
  assert.equal(g.shift.hornCount?.[0] || 0, 0, 'no honk counted before the step');
  // Pause/splash pass localHorn=false: label out even though input is held,
  // and an observer (null) falls back to synced truck.horn.
  assert.deepEqual(honkers(g, false), [], 'pause/splash extinguishes the label');
  assert.deepEqual(honkers(g, null), [], 'observer sees no label before sync');
  // The step then sees the rising edge: greeting, pause, blink, count.
  update(g, { horn: true }, 1 / 60);
  assert.equal(g.horn, true, 'simulation owns truck.horn after the step');
  assert.equal(g.shift.hornCount[0], 1, 'the honk is counted once');
  assert.ok(g.bot.greetPauseUntil > g.clock, 'greeting fires on the step after the label frame');
  assert.equal(g.bot.greetBlinkUntil, g.bot.greetPauseUntil, 'purple blink with the greeting');
  assert.ok(g.bot.say?.bubble, 'greeting bubble shown');
  assert.deepEqual(honkers(g, null).map((t) => t.id), [g.truck.id], 'observer label follows synced horn');
  // Held across further 120 Hz frames: no second edge, no double count.
  honkers(g, true);
  update(g, { horn: true }, 1 / 60);
  assert.equal(g.shift.hornCount[0], 1, 'held horn counts once');
  // main.js must not write the simulation field from the render loop again.
  const main = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  assert.ok(!/game\.horn\s*=/.test(main), 'render loop never writes game.horn');
  assert.ok(main.includes('view.localHorn = mp?.observer ? null : !!st.horn && !splashOn && !view.paused'),
    'label input is gated by splash/pause like the sound');
  console.log('horn flank 120hz ok');
}

// Repair mast beacon geometry: uncapped dynamic-mesh dome on the mast top,
// amber for the sorter job, red double-beat when blocked, green/blue manual, dark otherwise. The
// dome top and rotating wedge stay visible from above; dynamic geometry is
// never wall-clipped in Overview, even above the static clip height.
{
  const mast = { x: 16.87, y: 11.82, w: 0.36, h: 0.36 };
  const cx = mast.x + mast.w / 2, cy = mast.y + mast.h / 2;
  const beaconMesh = (g) => { const m = new Mesh(); addRepairBeacon(m, g); return m; };
  const vertsOf = (m) => {
    const f = m.floats(), out = [];
    for (let i = 0; i < f.length; i += 10) out.push(Array.from(f.slice(i, i + 10)));
    return out;
  };
  const hasColor = (m, hex) => {
    const c = parseColor(hex);
    return vertsOf(m).some((v) => Math.abs(v[6] - c[0]) < 1e-6 && Math.abs(v[7] - c[1]) < 1e-6 && Math.abs(v[8] - c[2]) < 1e-6);
  };
  const topVerts = (m, z) => vertsOf(m).filter((v) => Math.abs(v[2] - z) < 1e-6);
  const domeTop = REPAIR_MAST_H + 0.22;
  const base = { clock: 0, repair: { x: 16, y: 12, mast }, stacks: [], sorterBot: { jobs: [] } };
  const off = beaconMesh(base);
  assert.ok(off.count > 0, 'the dome is always drawn');
  assert.ok(hasColor(off, '#6b5636'), 'dark amber dome when idle');
  assert.ok(!hasColor(off, '#ffe9b0') && !hasColor(off, '#ff2020'), 'no lit wedge or red when idle');
  assert.ok(topVerts(off, domeTop).some((v) => hasColor({ floats: () => Float32Array.from(v) }, '#6b5636')),
    'idle dome top is uncovered and visible from above');
  assert.ok(Math.max(...vertsOf(off).map((v) => v[2])) <= domeTop + 1e-6, 'no cap above the idle dome');
  const amberState = { ...base, sorterBot: { jobs: [{ kind: 'repair-stack' }] } };
  const amber = beaconMesh(amberState);
  const amberTop = topVerts(amber, domeTop);
  assert.ok(amberTop.length > 0 && amberTop.every((v) => v[3] === 0 && v[4] === 0 && v[5] === 0),
    'amber dome top is emissive');
  assert.ok(amber.count > off.count, 'the rotating wedge is drawn while lit');
  const wedge = vertsOf(amber).filter((v) => hasColor({ floats: () => Float32Array.from(v) }, '#ffe9b0'));
  assert.ok(wedge.some((v) => v[2] > domeTop), 'wedge rises above the dome top');
  assert.ok(Math.max(...wedge.map((v) => Math.hypot(v[0] - cx, v[1] - cy))) > 0.13,
    'wedge reaches past the dome rim, visible from the side');
  const wedgeCentre = (m) => {
    const w = vertsOf(m).filter((v) => hasColor({ floats: () => Float32Array.from(v) }, '#ffe9b0'));
    return [w.reduce((a, v) => a + v[0], 0) / w.length, w.reduce((a, v) => a + v[1], 0) / w.length];
  };
  const turned = wedgeCentre(beaconMesh({ ...amberState, clock: 0.25 }));
  assert.ok(Math.abs(turned[0] - cx) < 0.02 && turned[1] < cy - 0.04, 'wedge counter-rotates against the turntable (+2 rad/s box)');
  const domeColorAt = (clock) => topVerts(beaconMesh({ ...amberState, clock }), domeTop)[0].slice(6, 9);
  assert.notDeepEqual(domeColorAt(0), domeColorAt(0.25), 'amber dome pulses');
  const candidate = { x: 16, y: 12, layers: [0, 1], pen: [{ crash: 2 }, { crash: 0 }] };
  const blocked = { ...base, stacks: [candidate], sorterBot: { jobs: [], repairBlocked: true } };
  const redDome = topVerts(beaconMesh({ ...blocked, clock: 0.1 }), domeTop)[0];
  assert.ok(redDome[6] > 0.8 && redDome[7] < 0.2 && redDome[8] < 0.2, 'red dome at the double-beat peak');
  assert.ok(!hasColor(beaconMesh({ ...blocked, clock: 0.1 }), '#ffe9b0'), 'red has no rotating wedge');
  const redOff = topVerts(beaconMesh({ ...blocked, clock: 0.9 }), domeTop)[0];
  assert.ok(redOff[6] < redDome[6] * 0.6, 'red dims between beats');
  const greenState = { ...base, stacks: [{ x: 16, y: 12, layers: [0], pen: [{ crash: 0 }] }] };
  const greenDome = topVerts(beaconMesh({ ...greenState, clock: 0.5 }), domeTop)[0];
  assert.ok(greenDome[7] > greenDome[6] && greenDome[7] > greenDome[8], 'undamaged single box breathes green');
  const blueState = { ...base, stacks: [{ x: 16, y: 12, layers: [0], pen: [{ crash: 3 }] }] };
  const blueDome = topVerts(beaconMesh(blueState), domeTop)[0];
  assert.ok(blueDome[8] > blueDome[6] && blueDome[8] > blueDome[7], 'manual repair flashes blue');
  assert.ok(hasColor(beaconMesh(blueState), '#ffe9b0'), 'manual repair carries the counter-rotating wedge');
  const blueTurned = wedgeCentre(beaconMesh({ ...blueState, clock: 0.25 }));
  assert.ok(Math.abs(blueTurned[0] - cx) < 0.02 && blueTurned[1] < cy - 0.04,
    'manual wedge spins opposite the box being repaired');
  const f = amber.floats();
  let zMax = 0;
  for (let i = 2; i < f.length; i += 10) zMax = Math.max(zMax, f[i]);
  assert.ok(zMax > 1.1 && zMax <= domeTop + 0.035 + 1e-6,
    'beacon may rise above the static clip height; the dynamic mesh is never wall-clipped');
  assert.equal(beaconMesh({ ...base, repair: null }).count, 0, 'no station, no beacon');
  console.log('repair mast beacon ok');
}
