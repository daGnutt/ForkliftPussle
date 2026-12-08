// Local multiplayer: every connected gamepad can join the running game as its own truck (the keyboard drives truck 0).
// Each pad controls its own view. A pad joins by pressing A; its truck is removed when the pad is unplugged.
import { addTruck, removeTruck, truckView, forkUp, forkDown } from './game.js';
import { standardPads, padAxes } from './gamepad.js';
import { CHASE_TILT, chaseOrbit, toggleCabinView } from './gl/camera.js';

const MAX_LOCAL_PADS = 3;
const LOOK_DEAD = 0.3, LOOK_SPEED = 2, LOOK_PITCH_MAX = 0.7, ORBIT_TILT_MAX = 1.3;

function resetCamera(camera) {
  camera.look = null;
  camera.chaseLook = null;
  camera.orbit = null;
  camera.camP = null;
  camera.camG = null;
  camera.chaseLift = 0;
  camera.chaseLiftTarget = 0;
}

function lookCamera(camera, truck, x, y, dt) {
  if (!x && !y) return;
  if (camera.mode === 'overview') { camera.mode = 'chase'; resetCamera(camera); }
  if (camera.mode === 'cabin') {
    const look = camera.look ||= { yaw: 0, pitch: 0 };
    look.yaw += x * LOOK_SPEED * dt;
    look.pitch = Math.max(-LOOK_PITCH_MAX, Math.min(LOOK_PITCH_MAX, look.pitch - y * LOOK_SPEED * dt));
  } else {
    const orbit = camera.orbit ||= { yaw: 0, tilt: CHASE_TILT };
    if (camera.camP) camera.camP = chaseOrbit(truck, camera.camP, -x * LOOK_SPEED * dt);
    else orbit.yaw -= x * LOOK_SPEED * dt;
    orbit.tilt = Math.max(0.05, Math.min(ORBIT_TILT_MAX, orbit.tilt - y * LOOK_SPEED * dt));
  }
}

export function createLocal(onCab = null) {
  const players = new Map(); // gamepad index -> { slot, prev: boolean[] }
  const cameras = new Map(); // slot -> view-only camera state
  const seen = new Map(); // gamepad index -> previous button states of pads that have not joined yet
  const pressed = (gp) => gp.buttons.map((b) => b.pressed);

  return {
    get players() { return players.size; },
    get cameras() { return cameras; },
    // Slots of the joined pads, in join order.
    slots() { return [...players.values()].map((p) => p.slot); },
    beginVote() {
      const pads = new Map(standardPads().map(({ index, gp }) => [index, gp]));
      for (const [index, p] of players) p.votePrev = pressed(pads.get(index) || { buttons: [] });
    },
    pollVote(g, acceptBallots = true) {
      const pads = new Map(standardPads().map(({ index, gp }) => [index, gp]));
      const ballots = [], left = [];
      for (const [index, p] of players) {
        const gp = pads.get(index);
        if (!gp) {
          left.push(p.slot);
          removeTruck(g, p.slot);
          cameras.delete(p.slot);
          players.delete(index);
          continue;
        }
        const cur = pressed(gp), prev = p.votePrev || cur;
        if (acceptBallots && cur[0] && !prev[0]) ballots.push({ slot: p.slot, choice: 'yes' });
        else if (acceptBallots && cur[1] && !prev[1]) ballots.push({ slot: p.slot, choice: 'no' });
        p.votePrev = cur;
        if (acceptBallots) p.prev = cur;
      }
      return { ballots, left };
    },
    remove(g, slot) {
      for (const [index, p] of players) if (p.slot === slot) {
        const gp = standardPads().find((pad) => pad.index === index)?.gp;
        if (gp) seen.set(index, pressed(gp));
        players.delete(index);
        removeTruck(g, slot);
        cameras.delete(slot);
        return true;
      }
      return false;
    },
    // Called every frame while the game runs: joins, leaves, sets each local truck's input and fires fork actions.
    step(g, now) {
      const pads = standardPads();
      const live = new Set(pads.map((p) => p.index));
      for (const [index, p] of players) if (!live.has(index)) { removeTruck(g, p.slot); players.delete(index); cameras.delete(p.slot); }
      for (const { index, gp } of pads) {
        const cur = pressed(gp);
        let p = players.get(index);
        if (!p) {
          const was = seen.get(index) ?? [];
          seen.set(index, cur);
          if (!cur[0] || was[0] || players.size >= MAX_LOCAL_PADS) continue;
          const slot = addTruck(g, `Pad ${index + 1}`);
          if (slot < 0) continue;
          p = { slot, prev: cur, time: now, joining: true };
          players.set(index, p);
          cameras.set(slot, { mode: 'overview' });
          continue;
        }
        if (!cur[0]) p.joining = false;
        const t = g.trucks[p.slot];
        const edge = (i) => cur[i] && !p.prev[i];
        if (t && !t.gone) {
          const { thr, str } = padAxes(gp);
          t.input = { thr, str, up: thr > 0, down: thr < 0, left: str < 0, right: str > 0, horn: cur[2], forkUp: !!((cur[0] && !p.joining) || cur[5]), forkDown: !!(cur[1] || cur[4]) };
          const v = truckView(g, p.slot);
          const camera = cameras.get(p.slot), dt = Math.max(0, Math.min(0.1, now - p.time));
          if (edge(3)) { toggleCabinView(camera); resetCamera(camera); onCab?.(p.slot); }
          if (edge(12)) { camera.mode = 'overview'; camera.cabReturnMode = null; resetCamera(camera); }
          if (edge(14)) { camera.mode = 'cabin'; camera.cabReturnMode = 'overview'; resetCamera(camera); }
          if (edge(15)) { camera.mode = 'chase'; camera.cabReturnMode = null; resetCamera(camera); }
          if (edge(13) || edge(11)) resetCamera(camera);
          const rx = gp.axes[2] ?? 0, ry = gp.axes[3] ?? 0;
          lookCamera(camera, v, Math.abs(rx) > LOOK_DEAD ? rx : 0, Math.abs(ry) > LOOK_DEAD ? ry : 0, dt);
          if (!g.hard) { // hard mode reads the held buttons in update()
            if (edge(0) || edge(5)) forkUp(v);
            if (edge(1) || edge(4)) forkDown(v);
          }
        }
        p.time = now;
        p.prev = cur;
      }
    },
    // A new game replaced the old one: every joined pad gets a truck in its old slot again.
    levelLoaded(g) { for (const p of players.values()) { addTruck(g, `Pad ${p.slot + 1}`, p.slot); resetCamera(cameras.get(p.slot)); } },
    // Removes all local players (the option was switched off).
    clear(g) { for (const p of players.values()) removeTruck(g, p.slot); players.clear(); seen.clear(); cameras.clear(); },
  };
}
