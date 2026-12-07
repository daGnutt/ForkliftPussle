import { createDemo } from './demo.js';
import { overviewCamera, chaseCamera, chaseDrift, chaseRig, clearChaseTilt, CHASE_TILT } from './gl/camera.js';
import { drawGl, glAvailable } from './gl/renderer.js';
import { startVisibleLoop } from './visible-loop.js';
import { cleaningJobCount } from './bot/cleanbot.js';

// Full-screen WebGL splash: the warehouse is shown from orbit, chase and swinging chase cameras.
// Returns false without starting the loop when WebGL is unavailable.
const SHOTS = [{ kind: 'orbit', secs: 10 }, { kind: 'chase', secs: 7 }, { kind: 'orbit', secs: 8 }, { kind: 'swing', secs: 7 }];
const FADE = 0.35; // seconds of fade to black at each cut

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const CHASE_TILES = 8;

export function drawSplashDebug(ctx, g, enabled) {
  if (!enabled) return;
  const text = `cleaning jobs ${cleaningJobCount(g)}`;
  ctx.save();
  ctx.font = '12px monospace';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(0,0,0,0.7)';
  ctx.fillRect(6, 6, ctx.measureText(text).width + 20, 28);
  ctx.fillStyle = '#7CFC00';
  ctx.fillText(text, 16, 13);
  ctx.restore();
}

export function stepSplashChase(g, state, dt, yaw) {
  const heading = state.heading + wrap(g.fl.a - state.heading) * (1 - Math.exp(-dt / 0.35));
  const rig = chaseRig(g, CHASE_TILES, state.tilt, state.eye2, yaw, heading);
  const eye2 = chaseDrift(g, rig.pos, rig.maxD, dt);
  const targetTilt = clearChaseTilt(g, CHASE_TILES, heading, yaw, CHASE_TILT, eye2);
  const tilt = state.tilt + (targetTilt - state.tilt) * (1 - Math.exp(-dt / 0.4));
  return { heading, eye2, tilt };
}

export function startSplash3d(canvas, isActive, isLowResolution = () => false, isFrameRateLimited = () => false, isDebug = () => false) {
  if (!glAvailable()) return false;
  const demo = createDemo(), g = demo.g;
  let preDriven = !document.hidden;
  if (preDriven) {
    for (let i = 0; i < 60 * 3; i++) demo.step(1 / 60); // already mid-job when the splash opens
  }
  let shot = 0, shotT = 0, last = null, clock = 0, saverAge = 0;
  let chase = { heading: g.fl.a, eye2: null, tilt: CHASE_TILT };
  const ctx = canvas.getContext('2d');

  function camera(w, h) {
    const kind = SHOTS[shot].kind;
    if (kind === 'chase' || kind === 'swing') {
      const yaw = kind === 'swing' ? Math.sin(shotT * 0.9) * 0.8 : 0;
      return { cam: chaseCamera(g, w, h, CHASE_TILES, chase.heading, { yaw, tilt: chase.tilt }, chase.eye2), mode: 'ov' };
    }
    const phi = -Math.PI / 2 + Math.sin(clock * 0.18) * 0.9;
    const cx = g.fl.x * 0.6 + g.w * 0.2, cy = g.fl.y * 0.6 + g.h * 0.2;
    return { cam: overviewCamera(cx, cy, 20, w, h, [Math.cos(phi), Math.sin(phi)], 0.6), mode: 'ov' };
  }

  function draw() {
    const dpr = Math.min(isLowResolution() ? 1 : 2, window.devicePixelRatio || 1);
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return true;
    const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const { cam, mode } = camera(w, h);
    if (!drawGl(ctx, g, mode, cam, 0, 0, dpr)) return false;
    const fade = Math.max(0, 1 - Math.min(shotT, SHOTS[shot].secs - shotT) / FADE);
    if (fade > 0) {
      ctx.fillStyle = `rgba(0,0,0,${fade})`;
      ctx.fillRect(0, 0, w, h);
    }
    drawSplashDebug(ctx, g, isDebug());
    return true;
  }

  if (!document.hidden && !draw()) return false;
  canvas.hidden = false;

  startVisibleLoop(isActive, (now) => {
    if (!preDriven) {
      for (let i = 0; i < 60 * 3; i++) demo.step(1 / 60);
      preDriven = true;
    }
    const saver = isFrameRateLimited();
    if (saver && saverAge >= 20) return 1000;
    const dt = last === null ? 0 : Math.min(0.05, (now - last) / 1000);
    last = now;
    if (saver) saverAge += dt;
    else saverAge = 0;
    if (saver && saverAge >= 20) return 1000;
    clock += dt;
    demo.step(dt);
    shotT += dt;
    if (shotT >= SHOTS[shot].secs) { shotT = 0; shot = (shot + 1) % SHOTS.length; }
    const yaw = SHOTS[shot].kind === 'swing' ? Math.sin(shotT * 0.9) * 0.8 : 0;
    chase = stepSplashChase(g, chase, dt, yaw);
    draw();
    return saver ? 1000 / 30 : 0;
  }, () => {
    last = null;
    saverAge = 0;
  });
  return true;
}
