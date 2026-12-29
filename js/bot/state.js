import { BOT_R, BOT_SPACE, BOT_WORK_SPACE, FLEE_SPEED, FLEE_BOT_SPEED, SPEED, hatchExitPending, botLane, requestHatch, truckCircles, circlesOf, botHeight, approachingTrucks, truckScareDistance, truckCalmDistance, inTruckLane, bots, botKey, botByKey, outranks, emerge, retract, turnTo, tapeDeploying, photoGroupMember, BOOST_SECS, BOOST_COOLDOWN_SECS, hash, boostFactor } from './common.js';
import { followPath, pushOut, fleePlan, flareRefugePlan, emergencySidestep, pathDistance, botAhead, stepRouteLoiter, buildGrid, hatchExitPlan, blockedAhead, watchStuck, REPLAN, requestRouteTicket, cancelRouteRequest } from './nav.js';
import { SPOOK_SECS } from './cleanbot.js';
import { stepLoiter, goHome, sightHits } from './loiter.js';
import { speak, maybeWorkSpeak, maybeIdleSpeak } from './speech.js';
import { stepRecovery, hatchBlocked, startFloorArrival, routeReady } from './recovery.js';
import { roomAtPoint } from '../doorways.js';
import { shiftBump, shiftKindBump, botKindForKey } from '../shiftreport.js';
import { FL, toWorld } from '../forklift.js';

export { bots, botKey, outranks };

export const beaconPulse = (g) => Math.floor((g.clock || 0) * 4) % 2 === 0;
export const beaconColor = (color, on) => on ? color === '#ef941f' ? '#ffc45a' : '#c7fbff' : color;
const beaconStarts = new WeakMap();
export function pruneProximityBeacons(g, seen) {
  const starts = beaconStarts.get(g.root || g);
  if (starts) for (const key of starts.keys()) if (!seen.has(key)) starts.delete(key);
}
export function proximityBeaconOn(g, p, key, seen) {
  seen ||= new Set();
  seen.add(key);
  const root = g.root || g;
  let starts = beaconStarts.get(root);
  if (!truckCircles(g).some((c) => Math.hypot(p.x - c.x, p.y - c.y) < c.r + 3)) {
    starts?.delete(key);
    return false;
  }
  if (!starts) beaconStarts.set(root, (starts = new Map()));
  const now = g.clock || 0;
  let start = starts.get(key);
  if (start === undefined || now < start) starts.set(key, (start = now));
  return Math.floor((now - start) * 4) % 2 === 0;
}
export const ROW_NEAR = BOT_SPACE + 0.6, YELL_SECS = 0.8, FLEE_BOT_HOLD = 0.5;
// Rare panic: a bot fleeing a forklift sometimes fires distress flares and
// runs at least to another room. Normal bot activity only; a per-bot
// cooldown keeps the same bot from salving twice in a row.
export const FLARE_CHANCE = 0.05, FLARE_COOLDOWN_SECS = 30, FLARE_FLEE_SECS = 25;
// Flares launch on distance travelled, not time: the first once the bot
// has actually started moving, then one per spacing of ground covered.
export const FLARE_FIRST_DISTANCE = 0.25, FLARE_SPACING = 0.22;
const ROW_SECS = 3, ROW_COOLDOWN = 1, FLEE_COOLDOWN = 0.75;
const laneEscapeProgress = new WeakMap();

function trackLaneEscape(g, bot) {
  if (bot.state !== 'flee' || bot.fleeKind !== 'truck') { laneEscapeProgress.delete(bot); return; }
  const previous = laneEscapeProgress.get(bot);
  if (!previous || g.clock < previous.at || Math.hypot(bot.x - previous.x, bot.y - previous.y) >= 0.1) {
    laneEscapeProgress.set(bot, { x: bot.x, y: bot.y, at: g.clock });
  }
}

// Changing state discards the old route when the bot starts or stops having a job (or stops fleeing).
export function setState(bot, next) {
  const prev = bot.state;
  if (next === 'flee') { bot.task = null; bot.workKey = null; }
  if (prev === next) return;
  bot.state = next;
  if (prev === 'flee' && next !== 'flee') { delete bot.fleeFromLoiter; delete bot.fleeFromRoom; delete bot.fleeSpeechAttempted; delete bot.flareFlee; delete bot.flareFleeRoom; delete bot.flareFleeUntil; delete bot.flarePending; delete bot.flareTravel; delete bot.flareNextAt; }
  if (next !== 'loiter' && next !== 'flee') { delete bot.loiterAfterFleeFrom; delete bot.loiterTargetRoom; }
  if (prev === 'flee' || prev === 'loiter' || next === 'loiter') {
    bot.path = []; bot.repath = 0; bot.planKey = null; bot.passing = null; bot.loiter = null; bot.blockWait = 0;
    bot.photoPoseGoal = null;
  }
}

// Horn greeting: a honk is a hello to every bot in the truck's room, at
// any distance, plus every bot within 6 tiles of the truck's body centre
// with a wall-free line of sight (through a doorway, say; only walls
// block, stacks and bots do not). The near part works even with the truck
// standing in a doorway where no room can be decided. Every greeted bot
// answers (purple double-blink, hop, a line in their own voice with its
// bubble shown) and pauses 1-3 s staggered to look up at the truck,
// whatever it was doing -- working (tape mid-draw and the inspector
// mid-photo/scan included), going to work, holding right-of-way, loitering
// or posing. Idle bots greeted in the same room then politely leave it;
// one greeted through a doorway stays where it is. Every greeted bot
// works +50% for BOOST_SECS once it resumes (non-stackable;
// BOOST_COOLDOWN_SECS after it ends before the next greeting; a honk during
// boost/cooldown only gets the irritated blink, no second pause). Only
// actively fleeing/hatch bots ignore it: safety wins over manners, and a
// real threat cancels a pause instantly. A bot sitting out its post-flee
// cooldown (threat gone, calm timer running) answers like anyone else. Idle evacuation is off in Minimal/Low/Calm,
// whose idle bots stand still or go home after their pause. Returns how
// many bots were greeted (0 = nobody new to greet).
export function hornGreeting(g, truck) {
  if (!truck || truck.gone) return 0;
  const rooms = g.rooms || [];
  const centre = toWorld(truck.fl, (FL.back + FL.front) / 2, 0); // body centre
  let room = roomAtPoint(rooms, truck.fl);
  if (room < 0) room = roomAtPoint(rooms, centre); // doorway: body centre decides
  let greeted = 0;
  for (const bot of bots(g)) {
    if (!bot || bot.show !== 1 || bot.floorTile) continue;
    // Active flee ignores the honk; the post-flee cooldown does not.
    // Threat, not state, is the discriminator (preview: no side effects).
    if (bot.state === 'flee' && threatOf(g, bot, true).kind) continue;
    const sameRoom = room >= 0 && roomAtPoint(rooms, bot) === room;
    const near = !sameRoom && Math.hypot(bot.x - centre.x, bot.y - centre.y) <= 6
      && !(g.walls || []).some((w) => sightHits(centre, bot, w.x + w.w / 2, w.y + w.h / 2, w.w / 2, w.h / 2));
    if (!sameRoom && !near) continue;
    if (bot.boostUntil > g.clock || bot.boostCooldownUntil > g.clock) {
      bot.greetAt = g.clock; bot.greetBlinkUntil = g.clock + 0.36;
      speak(g, bot, 'greet-irritated', true);
      continue;
    }
    const first = !bot.greetedShift;
    bot.greetedShift = true;
    bot.boostUntil = g.clock + BOOST_SECS;
    bot.boostCooldownUntil = bot.boostUntil + BOOST_COOLDOWN_SECS;
    bot.greetAt = g.clock; bot.greetBlinkUntil = g.clock + 0.72;
    greeted++;
    shiftBump(g, 'greetings');
    if (first) shiftBump(g, 'firstGreetings');
    if (!bot.boostedShift) { bot.boostedShift = true; shiftBump(g, 'botsBoosted'); }
    const kind = botKindForKey(botKey(g, bot));
    speak(g, bot, first ? 'greet-first' : `greet-${kind || 'cleaner'}`, true);
    bot.greetPauseUntil = g.clock + 1 + hash(bot.x * 3.1 + bot.y * 7.7 + g.clock) * 2; // 1-3 s, staggered
    bot.greetFace = Math.atan2(centre.y - bot.y, centre.x - bot.x);
    bot.greetBlinkUntil = bot.greetPauseUntil; // purple blink for the whole pause
    if (sameRoom && bot.state === 'loiter' && !g.calmBots && !photoGroupMember(g, bot)
        && !bot.companion && !bot.companionRoute && !bot.tapeFollow) {
      bot.loiterAfterFleeFrom = room;
      delete bot.loiterTargetRoom;
      bot.path = []; bot.passing = null; bot.repath = 0; bot.loiter = null;
      shiftBump(g, 'idleEvacuated');
    }
  }
  if (greeted) shiftBump(g, 'boostsGiven');
  return greeted;
}

function enterFlee(g, bot, threatKind = null) {
  const kind = botKindForKey(botKey(g, bot));
  if (kind) shiftKindBump(g, 'flees', kind);
  if (threatKind === 'truck') shiftBump(g, 'fleesFromTruck');
  else if (threatKind) shiftBump(g, 'fleesFromBot');
  if (bot === g.tapeBot && tapeDeploying(bot)) shiftBump(g, 'tapeRefusals');
  const fleeFromRoom = bot.state === 'loiter' ? roomAtPoint(g.rooms || [], bot) : -1;
  const truckWait = bot.routeLoiter?.truckWait;
  const companion = bot.companion || bot.companionRoute;
  setState(bot, 'flee');
  bot.fleeFromLoiter = fleeFromRoom >= 0;
  if (bot.fleeFromLoiter) bot.fleeFromRoom = fleeFromRoom;
  else delete bot.fleeFromRoom;
  delete bot.loiterAfterFleeFrom;
  delete bot.loiterTargetRoom;
  if (companion) bot.fleeCompanion = { room: companion.room, door: companion.door };
  else delete bot.fleeCompanion;
  bot.path = []; bot.repath = 0; bot.fleePath = false; bot.fleeSpeechAttempted = false; bot.target = null; bot.shooting = 0; bot.passing = null;
  bot.routeLoiter = truckWait ? { x: bot.x, y: bot.y, time: 0, elapsed: 0, truckWait } : null;
  bot.waiting = !!truckWait;
  bot.seq = null; bot.ghost = null;
  if (bot === g.tapeBot) bot.tapeJob = null;
  // The flare roll: truck threat only, Normal bot activity only. Firing is
  // guaranteed speech (forced bubble, so it lands in the chat with the
  // serial number) and commits the bot to running at least one room away.
  delete bot.flareFlee; delete bot.flareFleeRoom; delete bot.flareFleeUntil;
  delete bot.flarePending; delete bot.flareTravel; delete bot.flareNextAt;
  if (threatKind === 'truck' && g.botLevel === 'normal' && g.clock >= (bot.flareCooldownUntil ?? 0)
      && Math.random() < FLARE_CHANCE) {
    const rooms = g.rooms || [];
    let room = roomAtPoint(rooms, bot);
    if (room < 0 && rooms.length) { // in a doorway: the nearest room is the one being left
      let best = Infinity;
      rooms.forEach((r, i) => {
        const d = Math.hypot(Math.max(r.x - bot.x, 0, bot.x - r.x - r.w),
          Math.max(r.y - bot.y, 0, bot.y - r.y - r.h));
        if (d < best) { best = d; room = i; }
      });
    }
    bot.flareFlee = true;
    bot.flareFleeRoom = room;
    bot.flareFleeUntil = g.clock + FLARE_FLEE_SECS;
    bot.flareCooldownUntil = g.clock + FLARE_COOLDOWN_SECS;
    bot.fleeSpeechAttempted = true; // the flare line replaces the ordinary flee line
    // Nothing fires yet: the salvo is pending until the bot has covered
    // ground (see followFleePath), so a bot that cannot move yet does
    // not launch flares standing still.
    bot.flarePending = 2 + Math.floor(Math.random() * 6);
    bot.flareTravel = 0;
    bot.flareNextAt = FLARE_FIRST_DISTANCE;
  }
}

function followFleePath(g, bot, threat, dt) {
  const x = bot.x, y = bot.y;
  followPath(g, bot, threat.speed * dt, dt);
  // Distance-launched flares: accumulate the ground actually covered
  // while fleeing and fire one flare per spacing. A bot that is stuck
  // or waiting covers no ground and launches nothing; the guaranteed
  // speech lands with the first flare.
  if (bot.flarePending > 0) {
    bot.flareTravel = (bot.flareTravel || 0) + Math.hypot(bot.x - x, bot.y - y);
    while (bot.flarePending > 0 && bot.flareTravel >= (bot.flareNextAt ?? FLARE_FIRST_DISTANCE)) {
      const first = bot.flareNextAt <= FLARE_FIRST_DISTANCE;
      bot.flarePending--;
      bot.flareNextAt = (bot.flareNextAt ?? FLARE_FIRST_DISTANCE) + FLARE_SPACING;
      const events = (g.flareEvents ||= []).filter((event) => g.clock - event.t < 2);
      events.push({ n: g.flareSeq = (g.flareSeq || 0) + 1, t: g.clock,
        x: bot.x, y: bot.y, count: 1 });
      g.flareEvents = events;
      if (first) speak(g, bot, 'flee-flare', true);
    }
    if (!bot.flarePending) { delete bot.flarePending; delete bot.flareTravel; delete bot.flareNextAt; }
  }
  bot.fleeSpeechAttempted ??= bot.say?.reason === 'flee-truck' || bot.say?.reason === 'flee-bot' || bot.say?.reason === 'flee-flare';
  if (!bot.fleeSpeechAttempted && dt > 0 && Math.hypot(bot.x - x, bot.y - y) / dt >= threat.speed * 0.9 - 1e-6) {
    bot.fleeSpeechAttempted = true;
    speak(g, bot, threat.kind === 'truck' ? 'flee-truck' : 'flee-bot');
  }
}

// What a bot is running from: a moving forklift, a bot in right-of-way (unless this one outranks it or is itself in right-of-way), or a worker it is blocking.
export function threatOf(g, bot, preview = false, rawTruckThreat = false) {
  const was = bot.state === 'flee';
  const layingTape = bot === g.tapeBot && tapeDeploying(bot);
  const out = { speed: 0, kind: null, keys: [] };
  const activelyFleeing = was && bot.fleePath && bot.fleeKind === 'truck';
  const progress = laneEscapeProgress.get(bot);
  // Personal space floor, independent of the approaching gate below: a bot
  // right up against a moving truck (beside it, or in the reversing tail's
  // swing) always moves, however safely aside it felt a moment ago.
  // approachingTrucks alone misses beside-the-truck bots, and without this
  // they stand blinking red against the truck while it backs into them.
  const personalSpace = g.trucks.some((t) => !t.gone && Math.abs(t.fl.speed) > 0.15
    && Math.cos(t.fl.a) * t.fl.speed * (bot.x - t.fl.x)
      + Math.sin(t.fl.a) * t.fl.speed * (bot.y - t.fl.y) > -0.5
    && circlesOf(t, botHeight(g, bot))
      .some((c) => Math.hypot(bot.x - c.x, bot.y - c.y) - c.r - BOT_R < 0.45));
  // A tape bot with tape out never flees a truck: it keeps drawing (or waits/yells)
  // until actual contact cuts the tape, after which the next step flees normally.
  // The greeting pause is the one caller that asks for the raw threat, so a honk
  // pause still ends the moment a truck bears down, without making the bot flee.
  if ((rawTruckThreat || !layingTape) && (personalSpace || approachingTrucks(g, bot).some(({ truck, gap }) => {
    const inLane = inTruckLane(g, bot, truck);
    // Lane-aware persistence: once a fleeing bot is out of the truck's lane
    // with some clearance, the radial distance alone no longer keeps it
    // fleeing (or renewing its cooldown) while the truck passes. It stays
    // protected from re-scaring by that same truck while safely aside.
    if (gap < 0.45) return true; // projected personal space, as above
    if (!inLane && gap > 0.3) {
      if (bot.fleeSafeFrom?.[truck.id] > g.clock) return false;
      // A flare bot does not take the early lane exit: it is running to
      // another room, safely aside or not.
      if (activelyFleeing && !bot.flareFlee && gap > truckScareDistance(bot, truck) * 0.6) {
        if (!preview) {
          (bot.fleeSafeFrom ||= {})[truck.id] = g.clock + 3;
          if (bot.fleeCalmAt) bot.fleeCalmAt = Math.min(bot.fleeCalmAt, g.clock + 0.25);
        }
        return false;
      }
    }
    const calm = truckCalmDistance(bot, truck) + (bot.flareFlee ? 2 : 0);
    return gap < (activelyFleeing ? calm : truckScareDistance(bot, truck))
      || activelyFleeing && (!progress || g.clock - progress.at < 1)
        && gap < calm + Math.abs(truck.fl.speed) * 1.5 && inLane;
  }))) {
    out.speed = FLEE_SPEED; out.kind = 'truck';
    if (!preview) bot.spookedUntil = g.clock + SPOOK_SECS;
  }
  if (g.hard && !layingTape) for (const o of bots(g)) {
    if (o === bot || o.show !== 1 || o.state !== 'right-of-way') continue;
    if (o === g.inspector && photoGroupMember(g, bot)) continue;
    if (outranks(g, bot, o) && !(bot.state === 'loiter' && (o.blockWait || 0) > 4)) continue; // a higher-priority bot stays, unless it is idle and the requester is stuck
    if (bot.state === 'right-of-way' && !((bot.blockWait || 0) > 4 && outranks(g, o, bot))) continue; // a stuck lower-priority bot makes way
    if (Math.hypot(o.x - bot.x, o.y - bot.y) < ROW_NEAR || pathDistance(bot, o, o.path || []) < BOT_SPACE + 0.4) out.keys.push(botKey(g, o));
  }
  const yeller = botByKey(g, bot.yelledBy);
  if (g.hard && !layingTape && bot.yelledUntil > g.clock && yeller?.show > 0
    && !(yeller === g.inspector && photoGroupMember(g, bot))) out.keys.push(bot.yelledBy);
  if (out.keys.length) {
    out.speed = FLEE_BOT_SPEED; out.kind = out.kind || 'bot';
    if (!preview) { bot.fleeUntil = g.clock + FLEE_BOT_HOLD; bot.fleeKeys = out.keys; }
  } else if (g.hard && !out.kind && was && bot.fleeKind === 'bot' && g.clock < bot.fleeUntil) {
    out.speed = FLEE_BOT_SPEED; out.kind = 'bot'; out.keys = bot.fleeKeys || [];
  }
  return out;
}


// Greeting pause for any greeted bot: look up at the truck for 1-3 s, job
// and state untouched (a loitering bot evacuates only once it resumes).
// A real threat cancels it instantly -- fleeing always wins. Bot step
// entries call this before their job phases (which run ahead of
// stepWorker/stepHead for sorter/fix/cone/tape); stepHead calls it too,
// which covers cleaner/inspector and every loiter/going-to-work path.
export function stepGreetPause(g, bot, dt) {
  if (!bot || bot.state === 'flee' || !(bot.greetPauseUntil > g.clock)) {
    if (bot?.greetPauseUntil && bot.greetPauseUntil <= g.clock) { delete bot.greetPauseUntil; bot.waiting = false; }
    return false;
  }
  if (threatOf(g, bot, true, true).kind) { delete bot.greetPauseUntil; delete bot.greetBlinkUntil; bot.waiting = false; return false; }
  if (bot.greetFace != null) turnTo(bot, bot.greetFace, dt);
  bot.waiting = true;
  return true;
}

// The part of a bot's step that every bot shares: hatch emerging/retracting, fleeing and loitering. Returns 'hatch', 'flee' or 'loiter'
// when it handled the frame, or false when the caller should run its job logic (and then call `settle`).
export function stepHead(g, bot, dt, hasWork) {
  // Keep the flag only on the crash frame, when callers may still hold the old job.
  delete bot.replacement;
  if (bot.state === 'right-of-way') {
    bot.rowUntil ??= g.clock + ROW_SECS;
    if (bot.greetPauseUntil > g.clock) bot.rowUntil += dt; // greeting pause does not spend the ROW window
    if (g.clock >= bot.rowUntil) {
      bot.rowRetryAt = g.clock + ROW_COOLDOWN;
      setState(bot, 'going-to-work');
    }
  }
  if (stepRecovery(g, bot, dt)) return 'hatch';
  const pendingWork = hasWork || !!bot.debugSpawn;
  hasWork ||= !!bot.debugSpawn;
  if (hasWork || bot.state === 'flee') { bot.companion = null; bot.companionRoute = null; }
  // A calm bot heading home keeps its home plan; clearing it here (as for a
  // stale cleaner retirement) would wipe the path every tick and the bot
  // would stand still until recovery despawned it.
  if (!hasWork && !bot.calmHome && bot.planKey === 'home' && bot.show === 1) {
    bot.planKey = null; bot.path = []; bot.passing = null; bot.routeLoiter = null; bot.waiting = false; bot.repath = 0;
  }
  if (bot.state === 'flee') { bot.task = null; bot.workKey = null; }
  bot.idle = hasWork ? 0 : (bot.idle || 0) + dt;
  if (bot.mode === 'hidden') {
    if (!hasWork) return 'hatch';
    bot.mode = 'out';
  }
  if (hasWork) { bot.leaving = false; bot.calmHome = false; } // a job cancels the trip home
  if (bot.show < 1) {
    if (bot.state !== 'flee') setState(bot, hasWork ? 'going-to-work' : 'loiter');
    if (bot.leaving) retract(g, bot, dt);
    else if (hatchBlocked(g, bot)) {
      if (pendingWork) startFloorArrival(g, bot);
    } else {
      if (bot.show === 0 && requestHatch(g, bot)) {
        const grid = buildGrid(g, 0.45, bot === g.tapeBot, bot, false, true);
        if (!hatchExitPlan(g, bot, grid, botLane(g.hatch)).length) {
          if (pendingWork) startFloorArrival(g, bot);
          return 'hatch';
        }
      }
      emerge(g, bot, dt);
      if (bot.show === 1) { delete bot.replacement; delete bot.debugSpawn; }
    }
    return 'hatch';
  }
  bot.repath -= dt;
  trackLaneEscape(g, bot);
  const threat = threatOf(g, bot);
  if (threat.kind) {
    // A returning threat cancels any greeting pause/blink outright, so a
    // bot greeted in its flee cooldown does not pause after the fact
    // once it reaches loiter, seconds later and out of context.
    if (bot.greetPauseUntil || bot.greetBlinkUntil) {
      delete bot.greetPauseUntil; delete bot.greetBlinkUntil; bot.waiting = false;
    }
    if (bot.state !== 'flee') {
      cancelRouteRequest(g, bot);
      if (g.calmBots && g.botLevel !== 'calm' && !hasWork) bot.calmHome = true;
      enterFlee(g, bot, threat.kind);
    }
    if (g.calmBots && g.botLevel !== 'calm' && bot.calmHome) {
      bot.fleeCalmAt = g.clock + FLEE_COOLDOWN;
      bot.fleeKind = threat.kind;
      goHome(g, bot, dt, FLEE_SPEED);
      if (bot.show < 1) bot.calmHome = false;
      pushOut(g, bot);
      return 'flee';
    }
    bot.fleeCalmAt = g.clock + FLEE_COOLDOWN;
    bot.fleeKind = threat.kind;
    bot.goal = null;
    const threats = threat.keys.map((k) => botByKey(g, k)).filter(Boolean);
    if (bot.repath <= 0 || !bot.fleePath) {
      if (requestRouteTicket(g, bot)) { bot.path = fleePlan(g, bot, threats); bot.fleePath = true; bot.waiting = false; bot.repath = 0.25; }
      else if (!bot.fleePath) {
        const step = threat.kind === 'truck' ? emergencySidestep(g, bot) : null;
        bot.path = step ? [step] : []; bot.passing = null; bot.waiting = !step;
        if (step) followFleePath(g, bot, threat, dt);
        pushOut(g, bot);
        return 'flee';
      }
    }
    followFleePath(g, bot, threat, dt);
    pushOut(g, bot);
    return 'flee';
  }
  if (bot.state === 'flee') {
    // A flare bot keeps running after the threat is gone until it is at
    // least in another room (or its long-flee deadline passes, or no other
    // room is reachable -- then the ordinary calm/loiter path takes over).
    if (bot.flareFlee) {
      const room = roomAtPoint(g.rooms || [], bot);
      const arrived = room >= 0 && room !== bot.flareFleeRoom;
      if (!arrived && g.clock < (bot.flareFleeUntil ?? 0)) {
        if (!bot.path.length && g.clock >= (bot.flarePlanAt ?? 0)) {
          if (requestRouteTicket(g, bot)) {
            bot.path = flareRefugePlan(g, bot);
            bot.flarePlanAt = g.clock + 1;
            if (!bot.path.length) bot.flareFleeUntil = g.clock; // nowhere to run to
          }
        }
        if (bot.path.length) {
          bot.fleePath = true; bot.waiting = false;
          followFleePath(g, bot, { speed: FLEE_SPEED, kind: 'truck' }, dt);
          pushOut(g, bot);
          return 'flee';
        }
        if (g.clock < (bot.flareFleeUntil ?? 0)) { bot.waiting = true; return 'flee'; }
      }
      delete bot.flareFlee; delete bot.flareFleeRoom; delete bot.flareFleeUntil; delete bot.flarePlanAt;
      delete bot.flarePending; delete bot.flareTravel; delete bot.flareNextAt;
    }
    cancelRouteRequest(g, bot);
    if (g.clock < (bot.fleeCalmAt ?? 0)) {
      bot.path = []; bot.fleePath = false;
      return 'flee';
    }
    const fromRoom = bot.fleeFromLoiter ? bot.fleeFromRoom : -1;
    const companion = bot.fleeCompanion;
    const truck = g.trucks.find((candidate) => candidate.id === (bot.lastJobTruck ?? bot.fallbackTruck) && !candidate.gone);
    const truckRoom = truck ? roomAtPoint(g.rooms || [], truck.fl) : -1;
    const botRoom = roomAtPoint(g.rooms || [], bot);
    setState(bot, 'loiter'); bot.fleePath = false; bot.fleeKind = null; bot.target = null;
    delete bot.fleeCalmAt;
    delete bot.fleeCompanion;
    if (!hasWork && fromRoom >= 0) {
      if (companion && truckRoom >= 0 && truckRoom !== botRoom) bot.companion = { ...companion, at: g.clock + 1 };
      else if (!companion || truckRoom < 0) bot.loiterAfterFleeFrom = fromRoom;
    }
    return 'flee';
  }
  if (hatchExitPending(g, bot)) {
    if (!bot.path.length || blockedAhead(g, bot)) {
      bot.path = [];
      if (!routeReady(g, bot)) return 'hatch';
      if (!requestRouteTicket(g, bot)) { bot.waiting = true; return 'hatch'; }
      bot.path = hatchExitPlan(g, bot, buildGrid(g, 0.45, bot === g.tapeBot, bot));
      bot.passing = null; bot.waiting = false;
      if (!bot.path.length) { bot.routeRetryAt = g.clock + REPLAN; return 'hatch'; }
    }
    const start = { x: bot.x, y: bot.y };
    bot.goal = bot.path.at(-1) || null;
    followPath(g, bot, SPEED * boostFactor(g, bot) * dt, dt);
    pushOut(g, bot);
    watchStuck(g, bot, dt, start, (bot.motionSpeed || 0) * dt);
    return 'hatch';
  }
  if (stepGreetPause(g, bot, dt)) return 'loiter';
  if (bot.routeLoiter) {
    if (hasWork || bot.planKey === 'home' || bot.routeLoiter.truckWait) {
      stepRouteLoiter(g, bot, dt);
      return 'loiter';
    }
    bot.routeLoiter = null; bot.waiting = false; bot.path = []; bot.passing = null;
  }
  if (!hasWork) {
    setState(bot, 'loiter');
    if (!photoGroupMember(g, bot) && !bot.companion && !bot.tapeFollow) maybeIdleSpeak(g, bot);
    stepLoiter(g, bot, dt);
    return 'loiter';
  }
  if (bot.state === 'loiter') setState(bot, 'going-to-work');
  return false;
}

// After the job logic: pick going-to-work / right-of-way / working.
export function settle(g, bot, hasWork, atJob) {
  if (bot.state === 'flee' || bot.show < 1) return;
  const layingTape = bot === g.tapeBot && tapeDeploying(bot);
  const photo = bot === g.inspector && ['zone-photo', 'truck-photo'].includes(bot.task?.type);
  let next = 'going-to-work';
  if (!hasWork) next = 'loiter';
  else if (atJob) next = 'working';
  else if (g.hard && layingTape && botAhead(g, bot, bot.path[0])) next = 'right-of-way';
  else if (g.hard && !layingTape && !photo && bot.state === 'right-of-way') next = 'right-of-way';
  else if (g.hard && !layingTape && !photo && bot.state === 'going-to-work' && g.clock >= (bot.rowRetryAt ?? 0) && bot.path.length && botAhead(g, bot, bot.path[0])) next = 'right-of-way';
  if (next === 'right-of-way' && bot.state !== 'right-of-way') {
    bot.rowUntil = g.clock + ROW_SECS;
    speak(g, bot, 'right-of-way');
  }
  // Leaving 'working' for the next job or for loiter is the job-completion
  // edge every bot shares; occasionally it says something job-related.
  if (bot.state === 'working' && (next === 'loiter' || next === 'going-to-work')) maybeWorkSpeak(g, bot);
  setState(bot, next);
  if (next === 'working' && (!bot.goal || Math.hypot(bot.goal.x - bot.x, bot.goal.y - bot.y) < 0.6 || bot.cleaning)) {
    bot.routeFailures = 0; bot.stuckFailures = 0;
  }
  if (next === 'working') yellIfBlocked(g, bot);
}

// Workers yell at blockers; drawing tape takes precedence regardless of bot priority.
export function yellIfBlocked(g, bot) {
  if (!g.hard) return;
  const layingTape = bot === g.tapeBot && tapeDeploying(bot);
  const ahead = layingTape ? botAhead(g, bot, bot.path?.[0]) : null;
  for (const o of bots(g)) {
    if (o === bot || o.show !== 1 || o.state === 'flee') continue;
    if (bot === g.inspector && photoGroupMember(g, o)) continue;
    const distance = Math.hypot(o.x - bot.x, o.y - bot.y);
    if (distance >= BOT_WORK_SPACE && o !== ahead) continue;
    if (!layingTape && o.state === 'working' && outranks(g, o, bot)) continue;
    o.yelledBy = botKey(g, bot); o.yelledUntil = g.clock + YELL_SECS;
    bot.blockedBy = botKey(g, o);
    if (!(bot.say?.until > g.clock)) speak(g, bot, 'yell');
  }
}
