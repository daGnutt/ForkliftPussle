import { firstPlay } from './firstplay.js';
import { newGame, update, endPhotos, stackPhotoScene, forkUp, forkDown, zoneDone, zoneWonky, score, liveTrucks, topOpen, truckPopChanges, crashAlert, removeTruck, truckView, recallPhotoFor, lostBreakdown, isParked } from './game.js';
import { buildShiftReport, readShiftMemory, recordShiftReport, ensureHitches, COLOUR_NAMES } from './shiftreport.js';
import { newEndless, stepEndless, endEndless, endlessScore } from './endless.js';
import { createInput, createCameraPointerInput, inTouchControlZone, hasGameplayInput } from './input.js';
import { createLocal } from './local.js';
import { syncScores, fetchTopList, fetchDailyPositions, pullScores, submitPartyScore, partyBoard, observerPartyScore } from './globalscores.js';
import { createRelay } from './net/relay.js';
import { createHost } from './net/host.js';
import { createGuest, withoutJoinParam } from './net/guest.js';
import { createVote } from './net/vote.js';
import { applySnapshot } from './net/protocol.js';
import { truckColor, FL, toWorld } from './forklift.js';
import { getBest, getTop, addTop, lowestUnscored, beats, saveBest, finalScore, timePenalty, formatTime } from './highscores.js';
import { serializeGame, deserializeGame, serializeEndless, deserializeEndless, encodeState, decodeState, HardPhysicsVersionError, writeSaveToStorage, slimStoredSaves } from './savestate.js';
import { createStateHistory } from './state-history.js';
import { parseSeed } from './level.js';
import { DAILY_BOARD, dailyDate, dailySeed, dailyAttempt, dailyStreak, startDaily, saveDaily } from './daily.js';
import { restoreHardPlayed, rememberLevel, rememberGame, splashMode } from './splash-mode.js';
import { draw, drawResults } from './render.js';
import { showPhoto, hidePhoto, dodgePhoto, startGallery, stopGallery, clearPhotos } from './photo.js';
import { createPhotoArchive, createPhotoReel, ensurePhotoRun, makePhotoPreview, PHOTO_DB_NAME, refreshSplashPhotoButton } from './photoreel.js';
import { debugEnabled, createDebug } from './debug.js';
import { laserAllCones } from './bot/conebot.js';
import { startBotExplosions, spawnAllBots, setBotCrashHook } from './bot/recovery.js';
import { botSpeedAtLeast } from './bot/common.js';
import { botVoiceEvent } from './bot/speech.js';
import { createBotChat, createBotChatView, bubbleChatMessage, botChatEnabled, setBotChatEnabled, botChatVisible } from './botchat.js';
import { runUnfocusedEnabled, setRunUnfocusedEnabled, shouldAutopause, pauseBannerHit } from './autopause.js';
import { createRepairBanner, repairBannerWanted } from './repairbanner.js';
import { repairPadStack } from './repair.js';
import { getConsent, setConsent, resolveAnswer, buildBotCrash, buildSlowTick, buildUserReport, buildShiftStats, reportCrash, reportShiftStats, submitUserReport } from './crashreport.js';
import { setBareForks, bareForksEnabled } from './gl/models.js';
import { setParticlesEnabled } from './gl/particles.js';
import { setDecalsEnabled } from './decals.js';
import { glAvailable, attachGlCanvas, onGlLost } from './gl/renderer.js';
import { themeMode, setThemeMode, theme } from './theme.js';
import { shadowQuality, setShadowQuality } from './gl/shadow.js';
import { setBeaconLightsEnabled } from './beacon-lights.js';
import { chaseDrift, chaseOrbit, lookYawDelta, toggleCabinView, enterRotatedChase, springRotatedChase, holdingRotatedChase, advanceRotatedChase, overviewRotation, CHASE_TILES, CHASE_DEFAULT, CHASE_TILT, chaseZoom as chaseZoomOf, chaseTiles as chaseTilesOf, cameraLook } from './gl/camera.js';
import { initTestingBanner, isTesting } from './testing.js';
import { startSplash3d } from './splash3d.js';
import { repairArrowWanted, repairHintWanted, setRepairForce, setRepairTip, setSorterHint, REPAIRED_KEY } from './repairhint.js';
import { BARREL_LEAK_KEY, BARREL_REFILL_KEY, BARREL_REFILL_WATCH_KEY, barrelTutorialStep, nearestSorterPad } from './barreltutorial.js';
import { loadTutorialParts, partDone, tutorialCheckboxChecked, markTutorialPart, setExistingTutorialParts, hasDamagedBox, hasTumbledBox } from './tutorialparts.js';
import { standardPads } from './gamepad.js';
import { createRumble, vibrateSupported, sendRumble, rumbleSupport, RUMBLE_FEATURES, RUMBLE_EFFECTS, RUMBLE_STRENGTH } from './rumble.js';
import { pickScheme, KEYBOARD, TOUCH } from './schemepicker.js';
import { batterySaverOption, canvasDpr, shouldDraw, createScreenWakeLock } from './power.js';
import { startAudio, playDroid as droid, botSpeechVolume, playFork, playBlocked, playBreak, playPop, playLaser, playFlare, playFirework, playBonk, setScrape, setSqueal, playSuccess, playSorterCall, playWonky, setEngine, setCrashAlert, setHorns, playTruckHonk, playImpatientHonk, setSilenced, setPageHidden, getVolume, setVolume, isMusicMuted, setMusicMuted, isMusicRandom, setMusicRandom, setTrackListener, MUSIC_TRACKS, getMusicTrack, setMusicTrack, isAllMuted, setAllMuted } from './audio.js';

const canvas = document.getElementById('game');
const resultsCanvas = document.getElementById('results'); // end-of-level panel, stacked above the gallery photos
const resultsCtx = resultsCanvas.getContext('2d');
const ctx = canvas.getContext('2d');
const glError = document.getElementById('glError');
const glSupported = attachGlCanvas(document.getElementById('gameGl'), ctx);
if (!glSupported) glError.hidden = false;
onGlLost(() => {
  document.getElementById('glErrorText').textContent = 'The graphics context was lost. Reload the page to continue.';
  glError.hidden = false;
  if (!mp && !splashOn && !view.menuOpen) toggleMenu(true);
});
const isTouch = matchMedia('(pointer: coarse)').matches;
let lowerResolutionOn = batterySaverOption(localStorage, 'resolution', isTouch);
let limitFrameRateOn = batterySaverOption(localStorage, 'frame-rate', isTouch);
let reduceEffectsOn = batterySaverOption(localStorage, 'effects', isTouch);
let rafPending = false;
function scheduleFrame() {
  if (!rafPending && !view.paused) { rafPending = true; requestAnimationFrame(frame); }
}
const savedCabin = !isTouch && localStorage.getItem('forklift-cab-view') === '1';
const savedChase = localStorage.getItem('forklift-chase-cam') === '1';
const view = { width: 0, height: 0, dpr: 1, mode: savedCabin ? 'cabin' : savedChase ? 'chase' : 'overview', cabReturnMode: savedCabin && savedChase ? 'chase' : null, chaseZoom: localStorage.getItem('forklift-chase-zoom') === null ? null : Number(localStorage.getItem('forklift-chase-zoom')), zoom: localStorage.getItem('forklift-ov-zoom') === null ? null : Number(localStorage.getItem('forklift-ov-zoom')), overviewYaw: overviewRotation(localStorage.getItem('forklift-overview-rotation')), touch: isTouch };

function resize() {
  view.width = canvas.clientWidth;
  view.height = canvas.clientHeight;
  view.dpr = canvasDpr(window.devicePixelRatio, view.width, view.height, lowerResolutionOn);
  canvas.width = Math.round(view.width * view.dpr);
  canvas.height = Math.round(view.height * view.dpr);
  resultsCanvas.width = canvas.width;
  resultsCanvas.height = canvas.height;
}
window.addEventListener('resize', resize);
resize();

// ?level=N always starts that level on every page load (overrides the saved level)
const levelParam = Math.floor(Number(new URLSearchParams(location.search).get('level')));
let level = levelParam >= 1 ? levelParam : Number(localStorage.getItem('forklift-level')) || 1;
restoreHardPlayed(localStorage);
rememberLevel(localStorage, Number(localStorage.getItem('forklift-level')) || 1);
// The seed only comes from the URL (?seed=...), meant for tournaments.
let seedText = (new URLSearchParams(location.search).get('seed') || '').trim().slice(0, 32);
let seed = parseSeed(seedText);
let hard = localStorage.getItem('forklift-hard') === '1';
let game = newGame(level, seed, hard);
const MIN_SAVE_TIME = 10;
let waitingForInput = false;
let runUnfocused = runUnfocusedEnabled(localStorage); // opt-in: keep running when the window loses focus
let gameplayInputSeen = false;
function loadSaved() {
  try {
    const data = JSON.parse(localStorage.getItem('forklift-state'));
    if (data?.state?.time < MIN_SAVE_TIME) {
      localStorage.removeItem('forklift-state');
      return;
    }
    if (data && data.level === level && data.seed === seed && data.hard === hard) {
      game = deserializeGame(data);
      waitingForInput = true;
    }
  } catch (err) {
    if (err instanceof HardPhysicsVersionError) window.alert('This saved normal-mode level uses an incompatible physics version and will restart.');
    localStorage.removeItem('forklift-state');
  }
}
// Photo reel archive (js/photoreel.js): write-through at capture, exactly
// the last two runs per mode. ?firstplay gets its own database so a first-run
// simulation never sees the real reel. Created before the saved game loads
// so migration snapshots stored saves before load code can prune them:
// scenes move to IndexedDB and leave localStorage only once verified there,
// then reattach to the loaded game. When a capture verifies, re-save so its
// scene leaves localStorage promptly instead of at the next checkpoint.
let verifiedSaveTimer = null;
const photoArchive = createPhotoArchive({
  dbName: firstPlay ? `${PHOTO_DB_NAME}-firstplay` : PHOTO_DB_NAME,
  store: localStorage, // re-read before every retention prune
  makePreview: (photo) => makePhotoPreview(photo),
  synthesizeScene: (game, key, photo) => stackPhotoScene(game, key, photo),
  onVerified: () => {
    if (verifiedSaveTimer) return;
    verifiedSaveTimer = setTimeout(() => {
      verifiedSaveTimer = null;
      if (!mp && game && (game.daily || game.time >= MIN_SAVE_TIME)) saveState();
    }, 0);
  },
});
photoArchive.migrateSaved(localStorage);
if (levelParam >= 1) localStorage.removeItem('forklift-state'); // ?level always starts fresh
else loadSaved();
ensurePhotoRun(game, { fresh: !waitingForInput });
photoArchive.reattachGame(game);
// Local best now; global top fetched in the background (stale replies are ignored).
// Endless scores live on level 0 of the seed's boards.
const boardLevel = () => (game.daily ? DAILY_BOARD : game.endless ? 0 : level);
function refreshGlobal() {
  const board = `${seed || 0}:${boardLevel()}`;
  fetchTopList(board).then((list) => {
    if (board !== `${seed || 0}:${boardLevel()}` || (view.gallery && game.status === 'won' && !game.endless)) return;
    view.global = list === null ? 'offline' : list[0] || 'none';
    view.globalList = list;
  });
}
function refreshBest() {
  view.best = getBest(localStorage, seed, boardLevel());
  view.localList = getTop(localStorage, seed, boardLevel());
  view.global = 'loading';
  view.globalList = undefined;
  refreshGlobal();
}
// Party state: null when playing alone, else { role: 'host' | 'guest', code, name, host | guest, go }. A guest mirrors the host's game and never steps it.
let mp = null;
let galleryPhase = null, gallerySeen = null, galleryReadyGame = null, galleryPadPrev = new Map(), galleryPadBlocked = false;
let guestInspectionsSeen = null;
const screenWakeLock = createScreenWakeLock(navigator, document);
const installedPwa = () => matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches;
let wakeObserver = false, wakePlay = false;
// Keep the screen awake for observers and in fullscreen (mobile play). The
// installed PWA is fullscreen via its manifest and never sets
// fullscreenElement, so play there is tracked explicitly in wakePlay.
const updateWakeLock = () => screenWakeLock.setActive(wakeObserver || wakePlay || !!document.fullscreenElement);
const stateHistory = isTesting() ? createStateHistory() : null;
const roundPanel = document.getElementById('roundReady');
const roundCountdown = document.getElementById('roundCountdown');
const roundReadyButton = document.getElementById('roundReadyButton');
const roundScoreMessage = document.getElementById('roundScoreMessage');
let roundTimer = null, roundDisplay = null;
function showRound(state) {
  roundDisplay = state ? { ...state, deadline: performance.now() / 1000 + state.remaining } : null;
  view.round = !!state;
  roundPanel.hidden = !state || !!galleryPhase || !!view.gallery || recordOpen;
  roundReadyButton.hidden = !state?.eligible;
  roundReadyButton.disabled = !!state?.ready;
  if (!state) roundScoreMessage.textContent = '';
  if (state?.eligible && !state.ready && galleryReadyGame === game && mp?.role === 'guest') {
    galleryReadyGame = null;
    mp.guest.ready(state.id);
    roundReadyButton.disabled = true;
  }
  updateRoundDisplay();
}
function updateRoundDisplay() {
  if (!roundDisplay) return;
  const seconds = Math.ceil(Math.max(0, roundDisplay.deadline - performance.now() / 1000));
  roundCountdown.textContent = `${game.endless ? 'Restarting' : 'Next level'} in ${seconds} seconds`;
}
function observerRoundChanged(state) {
  clearTimeout(roundTimer);
  showRound(state);
  const blocked = !!state;
  document.getElementById('menuRestart').disabled = blocked;
  document.querySelector('#menuGoto button').disabled = blocked;
  if (!state) return;
  roundTimer = setTimeout(() => {
    if (!mp?.observer || mp.role !== 'host') return;
    const current = mp.host.roundState();
    if (!current) return;
    if (current.remaining > 0) { observerRoundChanged(current); return; }
    showRound(null);
    document.getElementById('menuRestart').disabled = false;
    document.querySelector('#menuGoto button').disabled = false;
    if (game.endless) loadEndless(true); else load(level + 1);
  }, Math.max(0, state.remaining * 1000));
}
roundReadyButton.addEventListener('click', () => {
  if (mp?.role !== 'guest' || !roundDisplay?.eligible || roundDisplay.ready) return;
  mp.guest.ready(roundDisplay.id);
  roundReadyButton.disabled = true;
});
const ENDLESS_KEY = 'forklift-endless-state';
let dailySaveFailed = false;
function saveState() {
  if (mp) return;
  const verifiedSceneKeys = photoArchive.verifiedSceneKeys;
  if (game.daily) {
    if (dailySaveFailed) return false;
    try { saveDaily(localStorage, game, { verifiedSceneKeys }); return true; }
    catch (err) {
      // Quota is shared: legacy normal/endless saves may be hogging it with
      // photo scenes. Slim those in place (progress untouched) and retry
      // before giving up on the attempt.
      try {
        slimStoredSaves(localStorage, ['forklift-state', ENDLESS_KEY], { verifiedSceneKeys });
        saveDaily(localStorage, game, { verifiedSceneKeys });
        return true;
      } catch { /* fall through to the protective pause */ }
      dailySaveFailed = true;
      view.paused = true;
      window.alert(`Could not save the daily challenge: ${err.message}. The game is paused to protect your attempt.`);
      return false;
    }
  }
  if (game.time < MIN_SAVE_TIME) {
    localStorage.removeItem(game.endless ? ENDLESS_KEY : 'forklift-state');
    return;
  }
  if (game.endless) {
    if (game.status === 'over') localStorage.removeItem(ENDLESS_KEY);
    else if (!writeSaveToStorage(localStorage, ENDLESS_KEY, serializeEndless(game), { verifiedSceneKeys })) {
      slimStoredSaves(localStorage, ['forklift-state', 'forklift-daily'], { verifiedSceneKeys });
      writeSaveToStorage(localStorage, ENDLESS_KEY, serializeEndless(game), { verifiedSceneKeys });
    }
    return;
  }
  if (!writeSaveToStorage(localStorage, 'forklift-state', serializeGame(game, seedText), { verifiedSceneKeys })) {
    slimStoredSaves(localStorage, [ENDLESS_KEY, 'forklift-daily'], { verifiedSceneKeys });
    writeSaveToStorage(localStorage, 'forklift-state', serializeGame(game, seedText), { verifiedSceneKeys });
  }
}
const countDone = () => game.zones.filter((z) => zoneDone(game, z)).length;
const doneSet = () => new Set(game.zones.filter((z) => zoneDone(game, z)));
let doneZones = doneSet();
let hitCount = game.hitCount;
let bonkCount = game.bonks;
let otherBonks = new Map(); // truck id -> last seen bonk count (other trucks' bumps are heard, quieter with distance)
const otherH = new Map(); // truck id -> last seen fork level
// Controller rumble (js/rumble.js): only while the gamepad was the last driving input; menu option #rumbleOpt.
const rumble = createRumble();
let lastTouch = false; // the last pointer input was a finger: only then does the phone vibrate
addEventListener('pointerdown', (e) => { lastTouch = e.pointerType === 'touch'; }, true);
const RUMBLE_HIT_DIST = 2.5; // tiles: box damage this close to the own truck is felt
refreshBest();
// Loudness 0..1 of a sound at (x, y), falling off with the distance from the local truck (same curve as the horns).
// Other players' trucks pop in and out of existence: queue a pop (sound here, smoke in gl/particles.js) on every change.
let popGame = null, popPrev = new Map(), popN = 0;
function watchPops() {
  if (popGame !== game) { popGame = game; popPrev = new Map(); }
  game.pops = (game.pops || []).filter((p) => game.clock - p.t < 2);
  for (const p of truckPopChanges(game, popPrev)) {
    game.pops.push({ n: ++popN, x: p.x, y: p.y, t: game.clock });
    (game.popVis ||= {})[p.i] = { t: game.clock, kind: p.kind };
    playPop(hearVol(p.x, p.y));
  }
}
let fireGame = null, fireN = 0;
function watchFires() {
  if (fireGame !== game) { fireGame = game; fireN = Math.max(0, ...(game.fires || []).map((f) => f.n)); return; }
  for (const f of game.fires || []) {
    if (f.n <= fireN) continue;
    fireN = f.n;
    if (game.clock - f.t < 1) playLaser(hearVol(f.x, f.y));
  }
}
let flareGame = null, flareN = 0;
function watchFlares() {
  if (flareGame !== game) { flareGame = game; flareN = Math.max(0, ...(game.flareEvents || []).map((f) => f.n)); return; }
  for (const f of game.flareEvents || []) {
    if (f.n <= flareN) continue;
    flareN = f.n;
    if (game.clock - f.t < 1) playFlare(hearVol(f.x, f.y), f.count);
  }
}
let fireworkGame = null, fireworkN = 0;
function watchFireworks() {
  if (fireworkGame !== game) { fireworkGame = game; fireworkN = Math.max(0, ...(game.fireworkEvents || []).map((f) => f.n)); return; }
  for (const f of game.fireworkEvents || []) {
    if (f.n <= fireworkN) continue;
    fireworkN = f.n;
    if (!f.quiet && !reduceEffectsOn && game.clock - f.t < 1) playFirework(hearVol(f.x, f.y));
  }
}
const hearVol = (x, y) => 1 / (1 + Math.hypot(x - game.fl.x, y - game.fl.y) / 8);
// Botspeak falls off harder than other effects (see botSpeechVolume), except in local
// multiplayer where every listener shares the screen: there it is always full volume.
const botVol = (x, y) => botSpeechVolume(Math.hypot(x - game.fl.x, y - game.fl.y), !mp && localOpt.checked && local.players > 0);
// The maintenance bots talk in droidspeak, triggered by state changes (first sight of a game is silent): hello on emerging, bye on going home,
// alarm when fleeing at speed, mumble while mopping, a scanning trill, and the inspector's verdict (perfect / warn).
let galleryGame = null;
let botGame = null, botPrev = new Map(), botSaid = new WeakSet();
let botChatOn = botChatEnabled(localStorage);
const botChat = createBotChat();
const botChatView = createBotChatView(document.getElementById('botChat'), botChat, (text) => {
  const volume = getVolume('botspeak');
  return volume > 0.75 ? text.toUpperCase() : volume > 0.5
    ? text.toLowerCase().replace(/(^|[^\p{L}\p{M}\p{N}'’])(\p{L})/gu, (_, prefix, letter) => prefix + letter.toUpperCase())
    : text.toLowerCase();
});
let sorterCalls = new Map();
const repairedSeen = new Set(); // keys of repair-completion hits already bannered
const sorterRepairSeen = new Set(); // repair-stack completion events already bannered
const repairBanner = createRepairBanner();
const repairBannerBlocked = () => waitingForInput || splashOn || view.menuOpen || !!view.gallery;
let heldForkPhoto = null, lastHeldKey = null;
function watchBots() {
  const playDroid = (...a) => { if (game.status !== 'won') droid(...a); }; // silent on the end-of-level screen
  const loaded = botGame !== game; // first look at this game (new level, or restored from a save): its existing photo is not news
  if (loaded) { botGame = game; botPrev = new Map(); botSaid = new WeakSet(); sorterCalls = new Map(); repairedSeen.clear(); sorterRepairSeen.clear(); repairBanner.dismiss(); botChat.clear(); botChatView.clear(); }
  for (const pad of game.sorterPads || []) {
    const time = pad.call?.time;
    if (!loaded && time !== undefined && time > (sorterCalls.get(pad.id) ?? -Infinity) && game.clock - time < 1.2 && game.status !== 'won') {
      playSorterCall(hearVol(pad.x, pad.y));
    }
    if (time !== undefined) sorterCalls.set(pad.id, Math.max(time, sorterCalls.get(pad.id) ?? -Infinity));
  }
  for (const [key, b] of [['cleaner', game.bot], ...(game.extraCleaners || []).map((b, i) => [`cleaner-${i}`, b]), ['inspector', game.inspector], ['cone', game.coneBot], ['tape', game.tapeBot], ['fix', game.fixBot], ['sorter', game.sorterBot]]) {
    if (!b) continue;
    const p = botPrev.get(key), vol = botVol(b.x, b.y);
    const now = { show: b.show > 0, scared: b.state === 'flee', say: b.say, serialNo: b.serialNo, shoot: (b.shooting || 0) > 0, clean: !!b.cleaning,
      fast: b.show === 1 && botSpeedAtLeast(b, 1), loiter: b.state === 'loiter', nextTalk: p?.nextTalk ?? game.clock + 3,
      nextFastTalk: p?.nextFastTalk ?? 0 };
    botPrev.set(key, now);
    if (!p) continue;
    const voice = key.startsWith('cleaner-') ? 'cleaner' : key;
    const boosted = b.boostUntil > game.clock;
    const say = (mood) => { playDroid(mood, vol, voice, boosted); now.nextTalk = game.clock + 4 + Math.random() * 4; };
    const event = botVoiceEvent(p, now, game.clock);
    const chatMsg = bubbleChatMessage(p, now, game.clock, voice);
    if (chatMsg && botChatOn) botChat.push(chatMsg, game.clock); // off: no history accrues
    if (event === 'fast') {
      if (game.clock >= now.nextFastTalk) {
        playDroid('alarm', vol, voice, boosted);
        now.nextFastTalk = game.clock + 1.5;
      }
    } else if (event) say(event);
    else if (now.show && !p.show) say('hello');
    else if (!now.show && p.show) say('bye');
    else if (now.shoot && !p.shoot) say('scan');
    else if (now.clean && !p.clean) say('mumble');
    else if (now.show && !now.scared && !now.shoot && game.clock >= now.nextTalk) {
      if (now.loiter && !p.loiter) say('curious');
      else if (b.state === 'working') say('mumble');
    }
  }
  if (mp?.role === 'guest' && game.inspections !== guestInspectionsSeen) {
    guestInspectionsSeen = game.inspections; // snapshots replace it; reattach this client's archived scenes
    photoArchive.reattachGame(game);
  }
  photoArchive.archiveGame(game); // write-through: new/changed inspector photos only
  if (game.photo && !botSaid.has(game.photo)) { botSaid.add(game.photo); if (!reduceEffectsOn && !loaded && game.status !== 'won') showPhoto(game.photo); } // after the level the gallery shows them
  // Held picture cards: tines in a flagged stack (forkPhoto), or empty forks
  // facing a photographed stack in the sensor zone (photo recall). The card
  // stays up while its trigger holds; tapping it hides it until the trigger
  // drops and fires again. A new inspector picture replaces a recalled one.
  const held = game.forkPhoto || recallPhotoFor(game);
  // Identity of the current showing episode: a tapped-away card stays hidden
  // while the same trigger holds, and comes back when it fires again. The
  // recall key is by value, since a guest's snapshots replace the objects.
  const heldKey = !held ? null : held === game.forkPhoto ? held : `${held.key}:${held.photo.n}:${held.photo.t}`;
  if (held && heldKey !== lastHeldKey) { if (heldForkPhoto && heldForkPhoto !== held.photo) hidePhoto(heldForkPhoto); heldForkPhoto = held.photo; if (!reduceEffectsOn) showPhoto(held.photo, Infinity, true); }
  if (!held && heldForkPhoto) { hidePhoto(heldForkPhoto); heldForkPhoto = null; }
  lastHeldKey = heldKey;
  for (const h of game.hits || []) {
    if (h.repaired) { // banner, visible wherever the player is (also for guests: hits sync)
      const key = `${h.t}:${h.x}:${h.y}`;
      // Within a few tiles of the station you see it finish yourself;
      // banner only when farther away. Sorter layers stay silent: the
      // job-completion banner below covers the whole stack once.
      if (!repairedSeen.has(key)) {
        repairedSeen.add(key);
        if (!loaded && !h.repairedBySorter && repairBannerWanted(Math.hypot(game.fl.x - h.x, game.fl.y - h.y)))
          repairBanner.show('✔ Repair finished', performance.now(), repairBannerBlocked());
      }
      continue;
    }
    if (!h.check || botSaid.has(h)) continue;
    botSaid.add(h);
    playDroid(h.check === 'warn' ? 'warn' : 'perfect', botVol(h.x, h.y), 'inspector');
  }
  for (const key of repairedSeen) if (game.clock - parseFloat(key) > 10) repairedSeen.delete(key);
  // Sorter repair-stack completion: same banner, once per job (events
  // sync with the bot, so guests see it too; first sight of a game is
  // silent, like the manual hits above).
  for (const e of game.sorterBot?.events || []) {
    if (e.type !== 'repair-stack-complete') continue;
    const key = `${e.job}:${e.time}`;
    if (sorterRepairSeen.has(key)) continue;
    sorterRepairSeen.add(key);
    // Freshness gate: an event first seen long after it happened (restored
    // save, stale snapshot) is history, not news. The seen set itself never
    // expires by age: bot.events persists (last 16, saved with the bot), so
    // pruning it replayed the banner every cycle and on every reload.
    if (!loaded && game.clock - e.time <= 10 && game.repair && repairBannerWanted(Math.hypot(game.fl.x - game.repair.x, game.fl.y - game.repair.y)))
      repairBanner.show('✔ Sorter repair finished', performance.now(), repairBannerBlocked());
  }
}
// Delivery trucks honk (see `lorryHonks`): once before an incoming truck opens its gate, twice before a full one closes its gate (heard by distance).
const truckHonks = new Map(), truckNags = new Map();
function honkTrucks() {
  const e = game.endless;
  if (!e) { truckHonks.clear(); truckNags.clear(); return; }
  for (const o of [...e.docks, ...e.bays]) {
    if (o.dock) {
      const n = truckNags.get(o);
      truckNags.set(o, o.nagT);
      if (n !== undefined && n !== o.nagT && o.nagT >= 0) playImpatientHonk(o.nagDur, hearVol(o.area.x + o.area.w / 2, o.area.y + o.area.h / 2));
    }
    const prev = truckHonks.get(o);
    truckHonks.set(o, o.honkT);
    if (prev === undefined || prev === o.honkT || o.honkT < 0) continue;
    playTruckHonk(o.honkN, hearVol(o.area.x + o.area.w / 2, o.area.y + o.area.h / 2));
  }
}
let recordOpen = false, recordGame = null, recorded = false, manualEnd = false; // manualEnd: the endless run was ended from the menu, so always offer the name prompt
let crashOpen = false; // crash-report consent popup
const crashQueue = [];
const crashPromptEl = document.getElementById('crashPrompt');
const crashOptButtons = [...document.querySelectorAll('#crashOpt [data-consent]')];
function showCrashConsent() {
  const v = getConsent(localStorage);
  for (const b of crashOptButtons) b.setAttribute('aria-checked', String(b.dataset.consent === v));
}
for (const b of crashOptButtons) b.addEventListener('click', () => { setConsent(localStorage, b.dataset.consent); showCrashConsent(); sendShiftStats(); });
showCrashConsent();
function closeCrashPrompt(answer) {
  const { send, consent } = resolveAnswer(answer, getConsent(localStorage));
  setConsent(localStorage, consent);
  showCrashConsent();
  sendShiftStats(); // a prompt answered after the win still sends the summary
  for (const pending of crashQueue.splice(0)) if (send) pending.then((r) => { if (r) reportCrash(r); });
  crashOpen = false;
  crashPromptEl.classList.add('hide');
  document.activeElement?.blur?.();
  input.clear();
  applyPause();
}
crashPromptEl.addEventListener('click', (e) => { const a = e.target.closest?.('[data-answer]')?.dataset.answer; if (a) closeCrashPrompt(a); });
crashPromptEl.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Escape') { e.preventDefault(); closeCrashPrompt('noOnce'); }
  else if (e.key.startsWith('Arrow')) { e.preventDefault(); padMenuNav(e.key.slice(5).toLowerCase()); }
});
const crashMode = () => (game.endless ? 'endless' : mp ? (mp.observer ? 'observer' : 'host') : localOpt.checked && local.players ? 'local' : 'solo') + (game.hard ? '-hard' : '');
// A bot exploded on its own: snapshot now (before the explosion) and send it per the player's consent.
setBotCrashHook((g, bot, info) => {
  if (!game || splashOn || g.root !== game.root || mp?.role === 'guest') return;
  const consent = getConsent(localStorage);
  if (consent === 'no') return;
  const snapshot = game.endless ? serializeEndless(game) : serializeGame(game, seedText);
  const report = buildBotCrash(info, { level: game.level, seed: game.seed, mode: crashMode(), snapshot }).catch(() => null);
  if (consent === 'yes') { report.then((r) => { if (r && reportCrash(r)) showReportToast('Automatic feedback sent'); }); return; }
  queueCrashPrompt(report, 'A bot exploded');
});
let reportToastTimer = 0;
function showReportToast(text) {
  const el = document.getElementById('reportToast');
  if (!el) return;
  el.textContent = text;
  el.classList.remove('hide');
  clearTimeout(reportToastTimer);
  reportToastTimer = setTimeout(() => el.classList.add('hide'), 2500);
}
function queueCrashPrompt(report, title) {
  crashQueue.push(report);
  if (crashOpen) return;
  crashOpen = true;
  document.getElementById('crashPromptTitle').textContent = title;
  crashPromptEl.classList.remove('hide');
  input.clear();
  applyPause();
  crashPromptEl.querySelector('[data-answer="yesOnce"]').focus();
}
const recordEl = document.getElementById('record');
const recordName = document.getElementById('recordName');
const recordSave = document.getElementById('recordSave');
const recordSaveEnd = document.getElementById('recordSaveEnd');
const recordSaveContinue = document.getElementById('recordSaveContinue');
const recordTitle = document.getElementById('recordTitle');
const recordNameLabel = document.getElementById('recordNameLabel');
const recordScores = document.getElementById('recordScores');
const recordLocal = document.getElementById('recordLocal');
const recordGlobal = document.getElementById('recordGlobal');
const recordScoreMessage = document.getElementById('recordScoreMessage');

function showRecordActions(level, needsName = true) {
  recordSave.hidden = level;
  recordSaveEnd.hidden = !level || mp?.role === 'host';
  recordSaveContinue.hidden = !level;
  recordNameLabel.hidden = !needsName;
  recordScores.hidden = !level;
  recordTitle.textContent = needsName ? 'New high score!' : (game.daily ? 'Daily challenge complete!' : 'Level complete!');
  recordSaveEnd.textContent = needsName ? 'Save and end' : 'End';
  recordSaveContinue.textContent = needsName ? 'Save and continue' : 'Continue';
}

function closeRecord() {
  recordOpen = false;
  recordGame = null;
  recordEl.classList.add('hide');
  recordName.blur();
  input.clear();
}

function load(n) {
  if (mp?.role === 'guest') return; // only the host changes levels
  if (game.daily) saveState(); // park the daily attempt before hopping back
  stateHistory?.clear();
  hard = !easyOpt.checked;
  if (recordOpen) closeRecord();
  recorded = false;
  manualEnd = false;
  level = Math.max(1, n);
  localStorage.setItem('forklift-level', String(level));
  game = newGame(level, seed, hard);
  ensurePhotoRun(game, { fresh: true });
  waitingForInput = false;
  gameplayInputSeen = false;
  if (!splashOn) rememberGame(localStorage, game);
  doneZones = doneSet();
  hitCount = game.hitCount;
  bonkCount = game.bonks;
  otherBonks.clear();
  otherH.clear();
  partyGameChanged();
  refreshBest();
  saveState();
}
// Resumes the saved endless game of this seed and mode unless `fresh`.
function loadEndless(fresh = false) {
  if (mp?.role === 'guest') return;
  if (game.daily) saveState();
  stateHistory?.clear();
  hard = !easyOpt.checked;
  if (recordOpen) closeRecord();
  recorded = false;
  manualEnd = false;
  game = null;
  waitingForInput = false;
  gameplayInputSeen = false;
  if (!fresh && !mp) {
    try {
      const data = JSON.parse(localStorage.getItem(ENDLESS_KEY));
      if (data && data.seed === seed && !!data.hard === hard && data.state?.time >= MIN_SAVE_TIME) {
        game = deserializeEndless(data);
        waitingForInput = true;
      }
    } catch (err) {
      if (err instanceof HardPhysicsVersionError) window.alert('This saved normal-mode endless game uses an incompatible physics version and will restart.');
      localStorage.removeItem(ENDLESS_KEY);
    }
  }
  if (!game) waitingForInput = false;
  const resumedEndless = !!game;
  game ||= newEndless(seed, hard);
  ensurePhotoRun(game, { fresh: !resumedEndless });
  if (resumedEndless) photoArchive.reattachGame(game);
  if (!splashOn) rememberGame(localStorage, game);
  partyGameChanged();
  refreshBest();
  saveState();
  doneZones = doneSet();
  hitCount = game.hitCount;
  bonkCount = game.bonks;
  otherBonks.clear();
  otherH.clear();
}
// After the host's game was replaced: the guests get their trucks back in the new game.
function partyGameChanged() {
  local.levelLoaded(game);
  if (mp?.role !== 'host') return;
  if (!mp.observer) game.trucks[0].name = mp.name;
  else {
    removeTruck(game, 0);
    view.fullMap = true;
    document.body.classList.add('observer-party');
    tutorialEl.classList.add('hide');
  }
  mp.host.levelLoaded(game);
}

// Saved choice wins; with none, full screen is on for touch devices (the default is not written to storage).
const savedFs = localStorage.getItem('forklift-auto-fullscreen');
let autoFs = savedFs === null ? matchMedia('(pointer: coarse)').matches : savedFs === '1';
function enterFullscreen() {
  // Already fullscreen via the PWA manifest: requestFullscreen would only
  // trigger Chrome's "you are in fullscreen" toast over the controls.
  if (installedPwa()) { wakePlay = true; updateWakeLock(); return; }
  if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
}
function setFullscreen(on) {
  // The auto-fullscreen option is hidden in the PWA, so a stale off value
  // must not disable the wake lock there.
  wakePlay = on && (autoFs || installedPwa());
  updateWakeLock();
  if (!autoFs) return;
  if (on) enterFullscreen();
  else if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
}
function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen?.().catch(() => {});
}

let cursorTimer = 0;
function wakeCursor() {
  canvas.classList.remove('idle');
  clearTimeout(cursorTimer);
  if (document.fullscreenElement) cursorTimer = setTimeout(() => canvas.classList.add('idle'), 2000);
}
canvas.addEventListener('mousemove', wakeCursor);
document.addEventListener('fullscreenchange', () => { wakeCursor(); updateWakeLock(); });

function nextLevel() {
  if (game.daily) {
    if (game.status === 'won') returnToSplash();
    return;
  }
  if (mp?.observer && mp.host.roundState()) return;
  if (game.status === 'won') load(level + 1);
  else if (game.endless && game.status === 'over') loadEndless(true);
}

function continueAfterGallery() {
  if (mp?.role === 'guest' || mp?.observer) {
    view.gallery = 'waiting';
    return;
  }
  nextLevel();
}

function beginGallery(action = continueAfterGallery, ending = false) {
  sendShiftStats(); // second chance if consent arrived after the win
  gallerySeen = game;
  galleryPhase = { game, action, ending, until: performance.now() + 3000 };
  view.gallery = 'scores';
  roundPanel.hidden = true;
  galleryPadPrev = new Map(standardPads().map(({ index, gp }) => [index, gp.buttons.map((b) => b.pressed)]));
  galleryPadBlocked = true;
  input.clear();
  input.setPadBlocked(true);
}

function dismissGallery() {
  if (!galleryPhase || galleryPhase.game !== game || splashOn || recordOpen || crashOpen || view.menuOpen) return false;
  const { action } = galleryPhase;
  galleryPhase = null;
  view.gallery = false;
  roundPanel.hidden = !roundDisplay;
  action();
  if (view.gallery) roundPanel.hidden = true;
  return true;
}

function pollGalleryPads() {
  const pads = standardPads();
  const current = new Map(pads.map(({ index, gp }) => [index, gp.buttons.map((b) => b.pressed)]));
  const pressed = [...current].some(([index, buttons]) => buttons.some((down, i) => down && !galleryPadPrev.get(index)?.[i]));
  if ((galleryPhase || recordOpen) && pressed) {
    galleryInput = 'gamepad';
    if (galleryPhase) dismissGallery();
  }
  galleryPadPrev = current;
  if (!galleryPhase && galleryPadBlocked && ![...current.values()].some((buttons) => buttons.some(Boolean))) galleryPadBlocked = false;
  input.setPadBlocked(galleryPadBlocked);
}

let galleryInput = 'keyboard';
// Any poke in the end gallery continues/finishes, including on a photo:
// heap prints are not browsable here (the photo reel detail still is).
window.addEventListener('keydown', (e) => {
  galleryInput = 'keyboard';
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.repeat || !dismissGallery()) return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);
let galleryTouch = false;
window.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'touch') galleryInput = 'touch';
  if (e.pointerType !== 'touch' || !dismissGallery()) return;
  galleryTouch = true;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);
for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, (e) => {
  if (!galleryTouch || e.pointerType !== 'touch') return;
  e.stopImmediatePropagation();
  setTimeout(() => { galleryTouch = false; }, 0);
}, true);
window.addEventListener('click', (e) => {
  if (!galleryTouch) return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);
for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) window.addEventListener(type, (e) => {
  if (!galleryTouch && (type !== 'touchstart' || !dismissGallery())) return;
  galleryTouch = true;
  if (e.cancelable) e.preventDefault();
  e.stopImmediatePropagation();
  if (!e.touches.length) setTimeout(() => { galleryTouch = false; }, 0);
}, { capture: true, passive: false });

function toggleChase() {
  if (mp?.observer) return;
  view.rotateReturn = false;
  if (view.mode === 'cabin') {
    view.mode = 'chase';
    localStorage.setItem('forklift-cab-view', '0');
  } else view.mode = view.mode === 'chase' ? 'overview' : 'chase';
  view.cabReturnMode = null;
  view.chaseLook = null;
  view.orbit = null;
  view.chaseGoal = null;
  localStorage.setItem('forklift-chase-cam', view.mode === 'chase' ? '1' : '0');
}

function clearCameraMotion() {
  view.look = null;
  view.chaseLook = null;
  view.orbit = null;
  view.rotateReturn = false;
  view.rotateReturnProgress = 0;
  view.rotateReturnSpring = false;
  view.rotateReturnDistance = 0;
  view.rotateReturnLast = null;
  view.manualCab = false;
  view.touchManualCab = false;
  view.chaseGoal = null;
  view.camP = null;
}

function setCameraOverview() {
  view.mode = 'overview';
  view.cabReturnMode = null;
  clearCameraMotion();
  localStorage.setItem('forklift-cab-view', '0');
  localStorage.setItem('forklift-chase-cam', '0');
}

function setCameraCabin() {
  if (mp?.observer || isTouch) return;
  if (view.mode !== 'cabin') view.cabReturnMode = view.mode;
  view.mode = 'cabin';
  clearCameraMotion();
  localStorage.setItem('forklift-cab-view', '1');
  localStorage.setItem('forklift-chase-cam', '0');
  tutDone.cab = true;
}

function setCameraChase() {
  if (mp?.observer) return;
  view.mode = 'chase';
  view.cabReturnMode = null;
  clearCameraMotion();
  localStorage.setItem('forklift-cab-view', '0');
  localStorage.setItem('forklift-chase-cam', '1');
}

function resetCamera() {
  if (view.rotateReturn) setCameraOverview();
  else clearCameraMotion();
  view.camA = null;
  view.snap = false;
  view.chaseLiftTarget = 0;
  view.chaseLift = 0;
  if (view.mode === 'chase') {
    view.chaseZoom = null;
    localStorage.removeItem('forklift-chase-zoom');
  } else if (view.mode === 'overview') {
    view.zoom = null;
    localStorage.removeItem('forklift-ov-zoom');
  }
}

// Local multiplayer: gamepads join the running game as extra trucks (see local.js).
const local = createLocal();
view.localCameras = local.cameras;
const startBtn = document.getElementById('startBtn');
let touchHorn = false; // two resting canvas fingers, arbitrated against pinch zoom in createCameraPointerInput
const input = createInput({
  touchHorn: () => touchHorn,
  anyKey: startAudio,
  fullscreen: toggleFullscreen,
  toggleChase,
  cameraOverview: setCameraOverview,
  cameraCabin: setCameraCabin,
  cameraChase: setCameraChase,
  cameraReset: resetCamera,
  swapView: () => {
    if (mp?.observer || isTouch) return;
    const mode = toggleCabinView(view);
    localStorage.setItem('forklift-cab-view', mode === 'cabin' ? '1' : '0');
    localStorage.setItem('forklift-chase-cam', mode === 'chase' || view.cabReturnMode === 'chase' ? '1' : '0');
    if (mode === 'cabin') tutDone.cab = true;
  },
  up: () => {
    if (waitingForInput) gameplayInputSeen = true;
    if (mp?.observer) return;
    if (game.hard) return; // hard mode reads the held fork keys in update()
    if (mp?.role === 'guest') { mp.guest.sendFork('up'); noteForkResult('up', mp.guest.predictor.fork('up', performance.now() / 1000)); return; }
    const h = game.H;
    const res = forkUp(game);
    noteForkResult('up', res);
    if (res !== 'blocked' && game.H !== h) playFork(true);
  },
  down: () => {
    if (waitingForInput) gameplayInputSeen = true;
    if (mp?.observer) return;
    if (game.hard) return;
    if (mp?.role === 'guest') { mp.guest.sendFork('down'); noteForkResult('down', mp.guest.predictor.fork('down', performance.now() / 1000)); return; }
    const h = game.H;
    const res = forkDown(game);
    noteForkResult('down', res);
    if (res !== 'blocked' && game.H !== h) playFork(false);
  },
  next: () => {
    continueAfterGallery();
  },
  menu: () => { if (!splashOn && !recordOpen && !crashOpen) toggleMenu(true); },
  pause: () => { if (!splashOn && !recordOpen && !crashOpen) toggleMenu(true); },
  menuToggle: () => { if (crashOpen) return; if (view.menuOpen) toggleMenu(false); else if (!splashOn && !recordOpen) toggleMenu(true); else if (splashOn && !splashPanel.classList.contains('loading') && !document.documentElement.classList.contains('autostart')) highlightedStart().click(); },
  menuNav: (dir) => padMenuNav(dir),
  menuSelect: () => { if (crashOpen) { crashPromptEl.contains(document.activeElement) ? document.activeElement.click() : closeCrashPrompt('yesOnce'); return; } if (recordOpen) { (document.activeElement?.tagName === 'BUTTON' ? document.activeElement : game.endless ? recordSave : recordSaveContinue).click(); return; } if (!mp && view.vote?.status === 'active') return; if (view.menuOpen) document.activeElement?.click?.(); else if (splashOn && !splashPanel.classList.contains('loading') && !document.documentElement.classList.contains('autostart')) highlightedStart().click(); },
  menuBack: () => { if (crashOpen) { closeCrashPrompt('noOnce'); return; } if (!mp && view.vote?.status === 'active') return; if (!view.menuOpen) return; if (menuEl.dataset.page !== 'main') goBack(); else toggleMenu(false); },
  blocked: () => splashOn || recordOpen || crashOpen || !!view.menuOpen || !!galleryPhase,
});

// On touch, tapping the "Level complete" board goes to the next level.
// Easter egg: in landscape, tapping the minimap swaps between the overview and the cab view.
const specialTouch = new WeakSet();
let lastTap = null;
if (isTouch) canvas.addEventListener('pointerdown', (e) => {
  if (splashOn || recordOpen || view.menuOpen) return;
  const r = canvas.getBoundingClientRect(), h = view.miniHit, x = e.clientX - r.left, y = e.clientY - r.top;
  if (h && x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h) {
    specialTouch.add(e);
    lastTap = null;
    toggleCabinView(view);
  } else {
    if (game.status === 'won' || (game.endless && game.status === 'over')) { specialTouch.add(e); lastTap = null; }
    nextLevel();
  }
});

// Look around in the 3D views: drag the canvas or hold ,/. (or Q/W). The big view's camera swings around the forklift (overview,
// view.orbit { yaw, tilt }) or turns on the spot (cabin, view.look { yaw, pitch }); driving springs it back.
const CHASE_TILT_EASE = 0.8; // 1/s: how fast the moving chase camera returns to its default height
const CHASE_TURN = Math.PI / 4; // a ,/. press swings the chase camera this far around the forklift
const ORBIT_HOME = 0.35, ORBIT_TILT_MAX = 1.3, LOOK_PITCH_MAX = 0.7, LOOK_SPEED = 2;
// Flat overview: a ,/. press springs the camera a quarter turn (o.goal = target yaw) instead of turning continuously.
function quarterTurn(dir) {
  if (view.mode === 'overview') { enterRotatedChase(view, -dir * CHASE_TURN, game.fl); return; }
  if (view.mode === 'chase') {
    springRotatedChase(view);
    if (view.rotateReturn && !view.camP) { const o = lookState(); o.yaw = wrap(o.yaw - dir * CHASE_TURN); return; }
    view.chaseGoal = (view.chaseGoal || 0) - dir * CHASE_TURN; lookState(); return;
  }
  const o = lookState(), q = Math.PI / 2;
  o.goal = (Math.round((o.goal ?? o.yaw) / q) - dir) * q;
}
// Chase camera: the user swings its floor position (view.camP) around the truck; it stays there and the normal rules (distance limits, drift) apply.
function swingChase(ang) {
  if (view.camP && ang) view.camP = chaseOrbit(game, view.camP, ang);
}
function turnStep(dt) {
  if (view.mode === 'chase') {
    const goal = view.chaseGoal;
    if (!goal) return;
    const d = Math.abs(goal) < 0.003 ? goal : goal * (1 - Math.exp(-9 * dt));
    swingChase(d);
    view.chaseGoal = goal - d || null;
    return;
  }
  const o = view.orbit;
  if (!o || o.goal == null) return;
  o.yaw += (o.goal - o.yaw) * (1 - Math.exp(-9 * dt));
  if (Math.abs(o.goal - o.yaw) < 0.003) { o.yaw = wrap(o.goal); o.goal = null; }
}
const wrap = (a) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
const orbitHome = () => (view.mode === 'chase' ? CHASE_TILT : ORBIT_HOME);
function lookState() {
  view.snap = false;
  return view.mode === 'cabin' ? (view.look ||= { yaw: 0, pitch: 0 }) : (view.orbit ||= { yaw: 0, tilt: orbitHome() });
}
function lookBy(dyaw, dpitch, manualCab = false) {
  const fromOverview = view.mode === 'overview' && dyaw !== 0;
  if (fromOverview) enterRotatedChase(view, lookYawDelta(dyaw, false), game.fl);
  else if (view.mode === 'chase' && dyaw !== 0) springRotatedChase(view);
  const o = lookState();
  o.goal = null;
  if (view.mode === 'chase') {
    view.chaseGoal = null;
    if (fromOverview || (view.rotateReturn && !view.camP)) {
      if (!fromOverview) o.yaw = wrap(o.yaw + lookYawDelta(dyaw, false));
    } else swingChase(-dyaw);
  } else o.yaw = wrap(o.yaw + lookYawDelta(dyaw, view.mode === 'cabin'));
  if (view.mode === 'cabin') o.pitch = Math.min(LOOK_PITCH_MAX, Math.max(-LOOK_PITCH_MAX, o.pitch + dpitch));
  else o.tilt = Math.min(ORBIT_TILT_MAX, Math.max(0.05, o.tilt + dpitch));
  if (view.mode === 'cabin' && manualCab) view.manualCab = true;
}
function springBack(dt) {
  const k = 1 - Math.exp(-7 * dt);
  const o = view.orbit, l = view.look;
  if (o && view.mode !== 'chase') {
    // the flat overview settles on the nearest quarter turn (the map stays rotated); the chase camera is left where the user put it
    const target = o.goal ?? Math.round(o.yaw / (Math.PI / 2)) * (Math.PI / 2);
    o.yaw += (target - o.yaw) * k;
    o.tilt -= (o.tilt - orbitHome()) * k;
    if (Math.abs(o.yaw - target) + Math.abs(o.tilt - orbitHome()) < 0.003) {
      o.goal = null;
      if (target === 0) view.orbit = null;
      else { o.yaw = wrap(target); o.tilt = orbitHome(); }
    }
  }
  if (l && !view.manualCab) { l.yaw -= l.yaw * k; l.pitch -= l.pitch * k; if (Math.abs(l.yaw) + Math.abs(l.pitch) < 0.003) view.look = null; }
  if ((!view.orbit || view.mode === 'chase' || view.orbit.yaw === Math.round(view.orbit.yaw / (Math.PI / 2)) * (Math.PI / 2)) && !view.look) view.snap = false;
}
canvas.addEventListener('pointerdown', () => { if (!splashOn) view.startHidden = true; }, true);
// Pressing the repair banner dismisses it; the press must not leak into
// camera, horn or driving input.
window.addEventListener('pointerdown', (e) => {
  if ((!view.repairBannerText && !repairBanner.pending) || waitingForInput || splashOn || view.menuOpen) return;
  const r = canvas.getBoundingClientRect();
  if (!pauseBannerHit(view.width, view.height, e.clientX - r.left, e.clientY - r.top)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  repairBanner.dismiss();
  view.repairBannerText = null;
  scheduleFrame();
}, true);
// Pressing the pause banner resumes standing still; driving resumes too.
canvas.addEventListener('pointerdown', (e) => {
  if (!waitingForInput || splashOn || view.menuOpen) return;
  const r = canvas.getBoundingClientRect();
  if (!pauseBannerHit(view.width, view.height, e.clientX - r.left, e.clientY - r.top)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  waitingForInput = false;
  gameplayInputSeen = false;
  input.clear();
  applyPause();
  scheduleFrame();
}, true);
// The parking banner dismisses only when tapped itself, not via the controls.
document.addEventListener('touchstart', (e) => {
  if (view.flashAt == null) return;
  const w = Math.min(innerWidth - 40, 340), x = (innerWidth - w) / 2, y = innerHeight * 0.3 - 27;
  for (const t of e.changedTouches) if (t.clientX >= x && t.clientX <= x + w && t.clientY >= y && t.clientY <= y + 54) view.flashAt = null;
}, { capture: true, passive: true });
// Double tap (or double click) on the GL overview toggles the third-person camera.
const DOUBLE_TAP_MS = 350, DOUBLE_TAP_PX = 30;
function tapped(e) {
  const now = performance.now();
  if (lastTap && now - lastTap.t < DOUBLE_TAP_MS && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < DOUBLE_TAP_PX) {
    lastTap = null;
    toggleChase();
  } else {
    if (e.pointerType === 'touch') resetCamera();
    lastTap = { t: now, x: e.clientX, y: e.clientY };
  }
}
// A canvas touch inside a pad button's expanded hit area belongs to the pad
// (syncTouches claims it), so it must not count toward pinch or horn either.
const inPadHitArea = (e) => [...document.querySelectorAll('#touch [data-key]')].some((b) => {
  const r = b.getBoundingClientRect();
  return r.width > 0 && e.clientX >= r.left - 6 && e.clientX <= r.right + 6 && e.clientY >= r.top - 6 && e.clientY <= r.bottom + 6;
});
let pinchZoom = null; // { mode, startTiles } captured when a pinch starts; cabin captures too and ignores movement
const cameraDragging = createCameraPointerInput(canvas, {
  // Pinch/horn work even without GL (the software overview zooms too);
  // orbit/tap additionally need the GL camera.
  gestureAllowed: (e) => {
    if (mp?.observer || e.target !== canvas || splashOn || recordOpen || view.menuOpen || specialTouch.has(e)) return false;
    if (e.pointerType !== 'touch') return true;
    if (inPadHitArea(e)) return false;
    const r = canvas.getBoundingClientRect();
    return !inTouchControlZone(e.clientX - r.left, e.clientY - r.top, r.width, r.height, matchMedia('(orientation: landscape)').matches, view.shared ? game.trucks.length : 1);
  },
  allowed: (e) => e.pointerType !== 'touch' || glAvailable(),
  horn: (on) => { touchHorn = on; },
  pinch: (ratio) => {
    if (view.menuOpen || splashOn) return;
    if (!pinchZoom) {
      pinchZoom = view.mode === 'chase'
        ? { mode: 'chase', startTiles: view.chaseZoom != null ? chaseTilesOf(view.chaseZoom) : Math.max(CHASE_TILES, (view.ovTiles || 14) * CHASE_DEFAULT) }
        : { mode: view.mode, startTiles: view.zoom != null ? chaseTilesOf(view.zoom) : (view.ovTiles || 14) };
    }
    if (pinchZoom.mode === 'cabin') return; // no cabin zoom; resting fingers still honk
    const zoom = chaseZoomOf(pinchZoom.startTiles / ratio); // clamped 0..100
    if (pinchZoom.mode === 'chase') view.chaseZoom = zoom;
    else view.zoom = zoom;
  },
  pinchEnd: () => {
    if (pinchZoom?.mode === 'chase') localStorage.setItem('forklift-chase-zoom', String(view.chaseZoom));
    else if (pinchZoom?.mode === 'overview') localStorage.setItem('forklift-ov-zoom', String(view.zoom));
    pinchZoom = null;
  },
  move: (dx, dy, e) => {
    lastTap = null;
    const touchCab = e.pointerType === 'touch' && view.mode === 'cabin';
    lookBy(dx * 0.008, dy * 0.006, view.mode === 'cabin');
    if (touchCab) view.touchManualCab = true;
  },
  tap: tapped,
  cancel: () => { lastTap = null; },
});

const pending = {};
let completionFetchId = 0;
let completionBoard = null;
recordEl.addEventListener('keydown', (e) => e.stopPropagation());

function completionLists() {
  const rows = (list) => list.map((e, i) => `${i + 1}. ${e.name} ${e.points ?? e.score} (${formatTime(e.time || 0)})`).join('\n');
  recordLocal.textContent = view.localList === null ? '' : `Local top 10\n${rows(view.localList || []) || 'No local scores yet'}`;
  recordGlobal.textContent = `Global top 10\n${view.globalList === null ? 'Offline' : view.globalList === undefined ? 'Loading…' : rows(view.globalList) || 'No global scores yet'}`;
}

function refreshCompletionScores() {
  const current = game;
  const fetchId = ++completionFetchId;
  if (!completionBoard || completionBoard.game !== game) {
    const count = mp?.observer ? mp.host.roundPlayers().length : liveTrucks(game).length;
    const party = !!mp && (mp.observer || mp.hostObserver || count > 1);
    completionBoard = { game, party, board: party ? partyBoard(seed, level, count) : `${seed || 0}:${boardLevel()}` };
  }
  const { party, board } = completionBoard;
  view.localList = party ? null : getTop(localStorage, seed, boardLevel());
  view.globalList = undefined;
  completionLists();
  fetchTopList(board).then((list) => {
    if (game !== current || gallerySeen !== current || fetchId !== completionFetchId) return;
    view.globalList = list;
    completionLists();
  });
}

// Shift report caption: computed once per finished game (gallery reopening
// never rerolls), recorded into the anti-repeat memory at the same moment.
// In a party the memory is not used for selection and player stats aggregate
// every truck, so everyone reads the same report.
let shiftReportGame = null, shiftReportLines = [];
let cameraGame = null;
const cameraSecs = { cab: 0, ov: 0, chase: 0 }; // client-local only, never saved/synced
function derivedShift() {
  const photos = Object.values(game.inspections?.photos || {});
  const pens = [...game.stacks.flatMap((s) => s.pen || []),
    ...game.trucks.flatMap((t) => t.carriedPen || [])];
  const barrelBases = pens.filter((p) => p?.barrelPart === 'base');
  const tape = (game.tapes || []).find((t) => (t.detours || []).some((route) =>
    route?.points?.some((p) => p.present && p.x > t.x + 0.12 && p.x < t.x + t.w - 0.12
      && p.y > t.y + 0.12 && p.y < t.y + t.h - 0.12)));
  const truckIndex = mp?.observer ? game.trucks.findIndex((t, i) => !t.gone && isParked(truckView(game, i)))
    : game.self;
  const truck = game.trucks[truckIndex];
  let parking = 'where', parkingPerfect = false;
  if (truck && game.parking && isParked(truckView(game, truckIndex))) {
    const centre = toWorld(truck.fl, (FL.back + FL.front) / 2, 0);
    const offset = Math.hypot(centre.x - game.parking.x, centre.y - game.parking.y);
    let da = Math.abs((truck.fl.a - game.parking.a) % (2 * Math.PI));
    if (da > Math.PI) da = 2 * Math.PI - da;
    parkingPerfect = offset < 0.15 && da < 0.05;
    parking = offset > 0.4 || da > 0.18 ? 'crooked' : 'neat';
  }
  const lost = game.endless ? { crash: 0, oil: 0, square: 0 } : lostBreakdown(game);
  return {
    zones: game.zones.length, lostTotal: lost.crash + lost.oil + lost.square, lostCrash: lost.crash,
    photos: photos.length + Object.keys(game.inspections?.areaPhotos || {}).length,
    photosBad: photos.filter((p) => !p.ok).length,
    areaPhotos: Object.keys(game.inspections?.areaPhotos || {}).length,
    timeSecs: game.scoreTime ?? game.time,
    stillDamaged: pens.filter((p) => p?.crash > 0 && p.barrelPart !== 'top' && !p.wide).length,
    barrels: barrelBases.length,
    partFull: barrelBases.filter((p) => (p.oilDropped || 0) + (p.oilFraction || 0) > 0).length,
    oilLeft: (game.oil || []).length, conesPresent: (game.cones || []).length,
    tapesComplete: (game.tapes || []).filter((t) => !t.broken).length,
    tapeColour: tape ? COLOUR_NAMES[tape.color] : null,
    parking, parkingPerfect, daily: !!game.daily, endless: !!game.endless,
    players: mp?.observer ? mp.host.roundPlayers().length : liveTrucks(game).length,
    finished: game.status === 'won' || game.status === 'over',
    localTruck: mp?.observer ? null : game.self, party: !!mp,
    camera: cameraGame === game ? { ...cameraSecs } : null,
    sorterPresent: !!game.sorterBot, fixPresent: !!game.fixBot,
  };
}
function ensureShiftReport() {
  if (shiftReportGame === game) return;
  const report = buildShiftReport({
    shift: game.shift, derived: derivedShift(), seed: game.seed ?? seed,
    scoreTime: game.scoreTime ?? game.time,
    memory: mp ? null : readShiftMemory(localStorage),
  });
  shiftReportLines = report.lines;
  view.shiftReport = report.lines.map((l) => l.text);
  shiftReportGame = game;
  recordShiftReport(localStorage, report);
}

function openCompletion(needsName = false) {
  gallerySeen = game;
  view.gallery = 'entry';
  roundPanel.hidden = true;
  recordScoreMessage.textContent = '';
  pending.needsName = needsName;
  showRecordActions(true, needsName);
  const result = finalScore(score(game), game.scoreTime ?? game.time);
  view.galleryScore = `Final score: ${result}`;
  ensureShiftReport();
  document.getElementById('recordInfo').textContent = `${game.daily ? `Daily ${game.daily}` : `Level ${level}`}: ${score(game)} − ${timePenalty(game.scoreTime ?? game.time)} time = ${result} points (${formatTime(game.scoreTime ?? game.time)})`;
  recordName.value = localStorage.getItem('forklift-player') || '';
  recordOpen = true;
  recordGame = game;
  recordEl.classList.remove('hide');
  input.clear();
  refreshCompletionScores();
  const touch = window.matchMedia('(pointer: coarse)').matches;
  if (needsName && !(touch && recordName.value)) recordName.focus();
  else recordSaveContinue.focus();
}

document.getElementById('recordForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const action = e.submitter?.dataset.afterSave || (game.endless ? 'save' : 'continue');
  if (pending.needsName) {
    const savedGame = game;
    const name = recordName.value.trim() || 'Anonymous';
    savePlayerName(name);
    // addTop first: getTop falls back to the saved best, which would duplicate the new entry
    addTop(localStorage, pending.seed, pending.level, { ...pending.result, name });
    saveBest(localStorage, pending.seed, pending.level, { ...pending.result, name });
    if (pending.level === boardLevel() && pending.seed === seed) {
      view.best = getBest(localStorage, seed, boardLevel());
      view.localList = getTop(localStorage, seed, boardLevel());
    }
    syncScores(localStorage).then(() => {
      if (game === savedGame && game.status === 'won' && !game.endless && gallerySeen === game) refreshCompletionScores();
      else refreshGlobal();
      refreshDailyPositions();
    });
  }
  sendShiftStats(); // second chance if consent arrived after the win
  closeRecord();
  if (action === 'end') {
    // Same rotating end photos as Continue; the first press afterwards ends.
    // The submit press itself cannot dismiss: it landed before the gallery armed.
    if (mp) { beginGallery(() => leaveParty(), true); return; }
    const normalLevel = !game.daily && !game.endless;
    if (normalLevel) {
      localStorage.setItem('forklift-level', String(level + 1));
      localStorage.removeItem('forklift-state');
    }
    beginGallery(() => {
      if (installedPwa()) { window.close(); setTimeout(() => returnToSplash(normalLevel), 400); }
      else returnToSplash(normalLevel);
    }, true);
  } else if (action === 'continue') {
    if (mp?.role === 'guest' && roundDisplay?.eligible) roundReadyButton.click();
    else if (mp?.role === 'guest' && mp.hostObserver && !roundDisplay) galleryReadyGame = game;
    beginGallery();
  }
});

// Game over in endless mode: the run's points go to the local and global lists (level 0 of the seed).
function recordEndless(force = false) {
  ensureShiftReport();
  view.galleryScore = `Score: ${endlessScore(game.endless)} points`;
  if (!mp) localStorage.removeItem(ENDLESS_KEY);
  const result = { score: endlessScore(game.endless), time: game.time };
  if (!result.score) return;
  if (!force && !beats(result, getBest(localStorage, seed, 0))) {
    if (addTop(localStorage, seed, 0, { ...result, name: localStorage.getItem('forklift-player') || 'Anonymous' })) view.localList = getTop(localStorage, seed, 0);
    syncScores(localStorage).then(refreshGlobal);
    return;
  }
  Object.assign(pending, { seed, level: 0, result });
  pending.needsName = true;
  recordScoreMessage.textContent = '';
  document.getElementById('recordInfo').textContent = `Endless: ${game.endless.delivered} trucks, ${game.endless.boxes} boxes, ${result.score} points (${formatTime(result.time)})`;
  showRecordActions(false);
  recordName.value = localStorage.getItem('forklift-player') || '';
  recordOpen = true;
  recordGame = game;
  recordEl.classList.remove('hide');
  input.clear();
  const touch = window.matchMedia('(pointer: coarse)').matches;
  if (!(touch && recordName.value)) recordName.focus();
}

// End-of-level statistics under automatic feedback: one shift_stats summary
// per completed level, only under 'yes' consent (ask is a silent no -- no
// prompt after every level, no toast), only from the client running the
// simulation (checkRecord already returns for guests; observer/host/solo/
// local send). Endless sends at game over / manual end via checkRecord,
// never per banked bay. Own latch so gallery reopening never resends.
let statsSentGame = null;
function sendShiftStats() {
  if (statsSentGame === game || mp?.role === 'guest') return false;
  if (game.status !== 'won' && !(game.endless && game.status === 'over')) return false;
  // No latch before the consent gate: consent granted after the level was
  // won (a prompt answered late, the menu ticked on the end screen) must
  // still send, via the second chances in the submit/gallery/grant paths.
  if (getConsent(localStorage) !== 'yes') return false;
  ensureShiftReport();
  const derived = derivedShift();
  if (mp || (localOpt.checked && local.players)) delete derived.camera; // camera time is solo-only
  const report = buildShiftStats({
    shift: game.shift, derived,
    score: game.endless ? endlessScore(game.endless) : finalScore(score(game), game.scoreTime ?? game.time),
    timeSecs: game.endless ? game.time : (game.scoreTime ?? game.time),
    hitches: { ...ensureHitches(game) }, lines: shiftReportLines,
  }, { level: game.level, seed: game.seed, mode: crashMode() });
  const sent = reportShiftStats(report); // true: sent, 'queued': retrying, false: dropped
  if (sent) statsSentGame = game; // latch only once it is actually on its way
  return sent;
}

function checkRecord() {
  if ((game.status !== 'won' && !(game.endless && game.status === 'over')) || recorded) return;
  if (game.daily && !saveState()) return;
  recorded = true;
  if (mp?.role === 'guest') return; // the host submits the shared score
  sendShiftStats();
  if (mp?.observer) {
    const completed = game;
    const players = mp.host.roundPlayers();
    const points = game.endless ? endlessScore(game.endless) : finalScore(score(game), game.scoreTime ?? game.time);
    const board = game.endless ? 0 : level;
    mp.host.startRound();
    const submission = observerPartyScore(seed, board, players, points, game.scoreTime ?? game.time, mp.code, mp.host.token);
    if (submission) {
      const roundId = mp.host.roundState().id;
      submitPartyScore(submission.board, submission.entry).then((rank) => {
        if (rank == null && !isTesting() && mp?.observer && mp.host.roundState()?.id === roundId) {
          recordScoreMessage.textContent = roundScoreMessage.textContent = 'Could not submit the party score.';
        }
        if (game === completed && gallerySeen === game) refreshCompletionScores();
      });
    }
    return;
  }
  if (game.endless) { recordEndless(manualEnd); manualEnd = false; return; }
  if (mp && liveTrucks(game).length > 1) {
    const players = game.trucks.filter((t) => !t.gone).map((t) => t.name || 'Player');
    const completed = game;
    submitPartyScore(partyBoard(seed, level, players.length), { name: mp.name, points: finalScore(score(game), game.scoreTime ?? game.time), time: game.scoreTime ?? game.time, level, party: { players, partyCode: mp.code, hostToken: mp.host.token } }).then(() => {
      if (game === completed && gallerySeen === game) refreshCompletionScores();
    });
    return;
  }
  const result = { score: finalScore(score(game), game.scoreTime ?? game.time), time: game.scoreTime ?? game.time };
  const scoreLevel = boardLevel();
  if (!beats(result, getBest(localStorage, seed, scoreLevel))) {
    if (!game.daily && addTop(localStorage, seed, scoreLevel, { ...result, name: localStorage.getItem('forklift-player') || 'Anonymous' })) view.localList = getTop(localStorage, seed, scoreLevel);
    return;
  }
  Object.assign(pending, { seed, level: scoreLevel, result });
  openCompletion(true);
}

syncScores(localStorage).then(() => { refreshGlobal(); refreshDailyPositions(); }); // upload bests that never reached the global list

const splash = document.getElementById('splash');
const splashPanel = splash.querySelector('.splash-panel');
let splashOn = true;

// Each step is done when its action has happened (also if it happened earlier, so
// early presses are credited), but every step stays visible for at least MIN_MS.
const TUTORIAL = [
  { done: 'drive', get html() { return isTouch
    ? 'Use the <b>Forward</b>/<b>Back</b> buttons to drive and <b>◀/▶</b> to steer (the rear wheels steer, so the tail swings out!). Release the button to engine-brake.'
    : `Use <b>${wasd() ? 'W/S' : '↑/↓'}</b> to drive and <b>${wasd() ? 'A/D' : '←/→'}</b> to steer (the rear wheels steer, so the tail swings out!). Release the throttle to engine-brake.`; } },
  { done: 'fork', get html() { return isTouch
    ? 'Tap <b>Fork ▲</b> to raise the forks and <b>Fork ▼</b> to lower them. Drive the forks in under a stack to lift it.'
    : `Press <b>${wasd() ? 'E' : 'A'}</b> to raise the forks and <b>${wasd() ? 'Q' : 'Z'}</b> to lower them. Drive the forks in under a stack to lift it.`; } },
  { done: 'zone', get html() {
    const tip = game.daily ? 'The daily challenge cannot be restarted.' : `Use <b>Menu</b> → ${isTouch ? 'Restart' : 'Restart level'} if you get stuck.`;
    return `Set a stack down on the zone of the matching colour (exactly the shown count), then park on the marked spot. ${tip}`;
  } },
  { done: 'cab', html: 'For a more immersive experience, press <b>Tab</b> or <b>M</b> to switch to the cab view (and again to return to the overview).' },
  { done: 'info', get html() { return isTouch
    ? 'Rest two fingers on the view to <b>honk</b>, pinch to <b>zoom</b>. Open <b>Menu</b> → <b>Info</b> for scoring and more tips.'
    : 'Extras: <b>C</b> chase camera, <b>,</b>/<b>.</b> rotate the camera (<b>Z</b>/<b>X</b> with WASD), <b>V</b> reset camera (or drag it), hold <b>H</b> to honk, <b>F</b> full screen. Press <b>P</b> / <b>Esc</b> for the menu → <b>Info</b> for scoring and more tips.'; },
    extra: () => (theme().dark
      ? ' Prefer a brighter scene? Switch <b>Colour mode</b> to <b>Light</b> under Graphics.'
      : ' Try <b>Dark</b> colour mode under Graphics for headlights and ambient lights.') },
];
if (isTouch) TUTORIAL.splice(3, 1);
const TUT_MIN_MS = 2500, TUT_INFO_MS = 20000;
const tutorialEl = document.getElementById('tutorial');
// The tutorial is flagged parts (js/tutorialparts.js): the step-by-step
// basics first, then event-driven parts. tutorialOn means some part still
// has to run; the splash checkbox mirrors that ("Show tutorial" checked =
// parts remain). Manually toggling it marks/resets the parts that exist
// now only — future parts arrive uncompleted regardless.
// ?skip hides the tutorial for this visit without saving anything as done.
const tutorialSkip = new URLSearchParams(location.search).has('skip');
let tutorialParts = loadTutorialParts(localStorage);
let tutStep = tutorialSkip || partDone(tutorialParts, 'steps') ? -1 : 0;
let tutorialOn = !tutorialSkip && tutorialCheckboxChecked(tutorialParts);
// Legacy one-off keys, kept in sync so a downgrade keeps completed parts.
const LEGACY_PART_KEYS = {
  steps: 'forklift-tutorial-done', ceiling: 'forklift-ceiling-tip',
  forkbox: 'forklift-forkbox-tip', 'open-top': 'forklift-opentop-tip', repair: REPAIRED_KEY,
};
function syncLegacyPart(id, done) {
  if (id === 'barrel') {
    if (done) { localStorage.setItem(BARREL_LEAK_KEY, 'done'); localStorage.setItem(BARREL_REFILL_KEY, 'done'); }
    else { localStorage.removeItem(BARREL_LEAK_KEY); localStorage.removeItem(BARREL_REFILL_KEY); localStorage.removeItem(BARREL_REFILL_WATCH_KEY); }
  } else if (LEGACY_PART_KEYS[id]) {
    if (done) localStorage.setItem(LEGACY_PART_KEYS[id], '1');
    else localStorage.removeItem(LEGACY_PART_KEYS[id]);
  }
}
function refreshTutorialOn() {
  tutorialOn = !tutorialSkip && tutorialCheckboxChecked(tutorialParts);
  tutorialOpt.checked = tutorialOn;
}
function markTutorialPartDone(id) {
  if (tutorialSkip || partDone(tutorialParts, id)) return;
  tutorialParts = markTutorialPart(localStorage, tutorialParts, id, true);
  syncLegacyPart(id, true);
  refreshTutorialOn();
}
// Manual toggle (splash checkbox / menu button): existing parts only.
function setAllTutorialParts(done) {
  tutorialParts = setExistingTutorialParts(localStorage, tutorialParts, done);
  for (const id of ['steps', 'box-damage', 'barrel', 'ceiling', 'forkbox', 'open-top', 'repair', 'tumbled']) syncLegacyPart(id, done);
  tutStep = done ? -1 : 0;
  tutDone = {};
  tipUntil = 0;
  barrelTutStep = 0;
  repairTipOn = false;
  refreshTutorialOn();
  if (done) tutorialEl.classList.add('hide'); else showTutorial();
  updateTutorialBtn();
}
let tutDone = {};
let tutShownAt = performance.now();
const OPEN_TIP_MS = 8000, OPEN_TIP_DIST = 1.2;
let tipUntil = 0;
// Event-driven tutorial parts: a part runs the first time its event
// happens and is flagged completed when its tip has been shown.
const pendingTips = {};
function showTip(part, html) {
  if (mp?.observer || !tutorialOn || partDone(tutorialParts, part)) return false;
  markTutorialPartDone(part);
  tipUntil = performance.now() + OPEN_TIP_MS;
  tutorialEl.classList.remove('hide');
  tutorialEl.innerHTML = `<small>Tip</small>${html}`;
  return true;
}
function checkEventTips() {
  if (mp?.observer || tipUntil || splashOn || view.menuOpen || !tutorialOn || barrelTutStep) { pendingTips.ceiling = pendingTips.forkbox = false; return; }
  // Specific causes first, then the generic damage/tumble parts; a part
  // that loses the banner stays uncompleted and runs once it is free.
  if (pendingTips.ceiling && showTip('ceiling', 'Carried boxes <b>hit the ceiling</b> and were damaged. Lower the forks before you drive on.')) {}
  else if (pendingTips.forkbox && showTip('forkbox', 'You cannot lower the forks <b>through a box</b>: it gets damaged. Raise the forks or back out first, then lower them.')) {}
  else if (hasTumbledBox(game.stacks) && showTip('tumbled', 'That box has <b>tumbled over</b>: it cannot be lifted, stacked on or counted until the <b>fix bot</b> stands it upright again. Give the bot room to work.')) {}
  else if (hasDamagedBox([...(game.carriedPen || []), ...game.stacks.flatMap((st) => st.pen || [])])) {
    showTip('box-damage', game.hard
      ? 'That box is <b>damaged</b> and loses points. In Normal mode the <b>inspector</b> reports the deduction when photographing it; plain boxes can be <b>repaired at the repair station</b>.'
      : 'That box is <b>damaged</b> and loses points, shown straight away in Easy mode. Plain boxes can be <b>repaired at the repair station</b>.');
  }
  pendingTips.ceiling = pendingTips.forkbox = false;
}
// The barrel leak/refill sequence: persistent boxes (not 8 s tips) that stay
// up while the relevant barrel is on the forks. Step 1 forces the repair
// arrow + station highlight; step 2 points at the nearest sorter workplace.
let barrelTutStep = 0;
const BARREL_TUT_HTML = {
  1: '<small>Tutorial</small>A damaged barrel <b>leaks oil</b>, and its score is the <b>oil left in it</b>. Drive it to the <b>repair station</b> to tape it shut and stop the leak.',
  2: '<small>Tutorial</small>This barrel is repaired but <b>not full</b>. Leave it <b>alone at the sorter bot\'s workplace</b> and the sorter will refill it.',
};
function checkBarrelTutorial() {
  const was = barrelTutStep;
  barrelTutStep = 0;
  setSorterHint(null);
  if (mp?.observer || splashOn || view.menuOpen) return 0;
  const leakState = localStorage.getItem(BARREL_LEAK_KEY) || '';
  const refillState = localStorage.getItem(BARREL_REFILL_KEY) || '';
  if (!tutorialOn || partDone(tutorialParts, 'barrel')) { if (was) showTutorial(); return 0; }
  let watchIds = [];
  try { watchIds = JSON.parse(localStorage.getItem(BARREL_REFILL_WATCH_KEY) || '[]'); } catch { watchIds = []; }
  const allPens = [...(game.carriedPen || []), ...game.stacks.flatMap((st) => st.pen || [])];
  const r = barrelTutorialStep({
    tutorialOn: true, leakState, refillState,
    watchIds, carriedPens: game.carriedPen || [], allPens,
  });
  if (r.leakState !== leakState) localStorage.setItem(BARREL_LEAK_KEY, r.leakState);
  if (r.refillState !== refillState) localStorage.setItem(BARREL_REFILL_KEY, r.refillState);
  if (JSON.stringify(r.watchIds) !== JSON.stringify(watchIds)) localStorage.setItem(BARREL_REFILL_WATCH_KEY, JSON.stringify(r.watchIds));
  if (r.leakState === 'done' && r.refillState === 'done') markTutorialPartDone('barrel'); // leak+refill are one part
  barrelTutStep = r.step;
  if (r.step === 2) setSorterHint(nearestSorterPad(game));
  if (r.step && r.step !== was) {
    tipUntil = 0; // the persistent barrel box replaces any 8 s tip
    tutorialEl.classList.remove('hide');
    tutorialEl.innerHTML = BARREL_TUT_HTML[r.step];
  } else if (!r.step && was) showTutorial();
  return r.step;
}
// Called with the result of every fork action by the local player.
function noteForkResult(dir, res) {
  if (res !== 'blocked') return;
  playBlocked();
  rumble.pulse('blocked', 0.5, 0.2, 0.12);
  if (dir === 'down') pendingTips.forkbox = true;
  else if (game.carried || game.lifting >= 0) pendingTips.ceiling = true;
}
// Hard mode fork keys act inside update(); sounds and hints follow the events it reports.
let lastForkEv = null;
function watchForkEvents(ev) {
  if (!ev || ev === lastForkEv) return;
  lastForkEv = ev;
  noteForkResult(ev.dir > 0 ? 'up' : 'down', ev.res);
  if (ev.res !== 'blocked' && ev.moved) playFork(ev.dir > 0);
}
function checkOpenTip() {
  if (mp?.observer) return;
  if (tipUntil) {
    if (performance.now() < tipUntil) return;
    tipUntil = 0;
    showTutorial();
    return;
  }
  if (partDone(tutorialParts, 'open-top') || splashOn || view.menuOpen || !tutorialOn || barrelTutStep) return;
  const near = topOpen(game.carriedPen) || game.stacks.some((s) => topOpen(s.pen) && Math.hypot(s.x - game.fl.x, s.y - game.fl.y) < OPEN_TIP_DIST);
  if (!near) return;
  showTip('open-top', 'This is an <b>open-top box</b>: nothing can be stacked on top of it.');
}
// The roof route arrow stays active whenever the load qualifies; only its explanatory pop-up is one-time per device.
let repairTipOn = false;
function checkRepairTip() {
  if (mp?.observer) { repairTipOn = false; setRepairForce(false); setRepairTip(false); return; }
  if (game.repair?.on) markTutorialPartDone('repair');
  const force = barrelTutStep === 1 && !!game.repair; // barrel tutorial: roof arrow + highlight regardless of inspection
  const active = !splashOn && !view.menuOpen && (force || repairArrowWanted(game));
  setRepairForce(active && force);
  const on = active && !tipUntil && (force || (tutorialOn && repairHintWanted(game, partDone(tutorialParts, 'repair'))));
  setRepairTip(on);
  if (barrelTutStep) { repairTipOn = false; return; } // barrel box owns the banner
  if (on === repairTipOn) return;
  repairTipOn = on;
  if (on) {
    tutorialEl.classList.remove('hide');
    tutorialEl.innerHTML = '<small>Tip</small>Some of this cargo is damaged and can be <b>repaired at the repair station</b>. Big boxes cannot be repaired; oil barrels are taped shut there and refilled by the sorter bot.';
  } else showTutorial();
}
function showTutorial() {
  tutShownAt = performance.now();
  if (mp?.observer) { tutorialEl.classList.add('hide'); return; }
  if (tipUntil || repairTipOn || barrelTutStep) return;
  tutorialEl.classList.toggle('hide', tutStep < 0);
  if (tutStep >= 0) tutorialEl.innerHTML = `<small>Tutorial ${tutStep + 1}/${TUTORIAL.length}</small>${TUTORIAL[tutStep].html}${TUTORIAL[tutStep].extra?.() ?? ''}`;
}
function nextTutorial() {
  tutStep = tutStep + 1 >= TUTORIAL.length ? -1 : tutStep + 1;
  if (tutStep < 0) markTutorialPartDone('steps'); // event parts may still remain
  showTutorial();
}
let tutStart = { x: game.fl.x, y: game.fl.y };
function checkTutorial() {
  if (mp?.observer) { tutorialEl.classList.add('hide'); repairTipOn = false; barrelTutStep = 0; setRepairForce(false); setRepairTip(false); setSorterHint(null); return; }
  checkBarrelTutorial();
  checkEventTips();
  checkOpenTip();
  checkRepairTip();
  if (tipUntil || repairTipOn || barrelTutStep) return;
  if (tutStart.g !== game) tutStart = { x: game.fl.x, y: game.fl.y, g: game };
  if (tutStep < 0) return;
  const g = game;
  if (Math.hypot(g.fl.x - tutStart.x, g.fl.y - tutStart.y) > 0.5) tutDone.drive = true;
  if (g.H !== tutLastH) tutDone.fork = true;
  tutLastH = g.H;
  if (countDone() > 0) tutDone.zone = true;
  if (view.menuOpen && !splashOn && TUTORIAL[tutStep].done === 'info' && performance.now() - tutShownAt > TUT_MIN_MS) tutDone.info = true;
  const age = performance.now() - tutShownAt;
  const step = TUTORIAL[tutStep];
  if (step.done === 'info' ? tutDone.info || age > TUT_INFO_MS : tutDone[step.done] && age > TUT_MIN_MS) nextTutorial();
}
const keySel = document.getElementById('keySel');
if (isTouch) document.getElementById('keyLabel').hidden = true;
document.getElementById('ctlDesktop').hidden = isTouch;
document.getElementById('ctlTouch').hidden = !isTouch;
// On touch devices the gamepad map only shows once a gamepad has been seen on this device.
const padMap = document.getElementById('padMap');
const padSeen = () => { localStorage.setItem('forklift-pad-seen', '1'); padMap.hidden = false; };
padMap.hidden = isTouch && !localStorage.getItem('forklift-pad-seen');
if (isTouch) { window.addEventListener('gamepadconnected', padSeen); if (standardPads().length) padSeen(); }
const keyMap = document.getElementById('keyMap');
keyMap.innerHTML = Object.entries(KEYBOARD).map(([name, o]) => `<div data-scheme="${name}" role="button" tabindex="0">${o.svg}<span>${o.label}</span></div>`).join('');
if (isTouch) keyMap.hidden = true;
const applyKeys = () => {
  input.setScheme(keySel.value);
  document.body.classList.toggle('keys-wasd', keySel.value === 'wasd');
  for (const d of keyMap.children) d.classList.toggle('on', d.dataset.scheme === keySel.value);
};
const savedKeys = localStorage.getItem('forklift-keys');
keySel.value = savedKeys === 'wasd' ? 'wasd' : 'arrows';
applyKeys();
keySel.addEventListener('change', () => { localStorage.setItem('forklift-keys', keySel.value); applyKeys(); });
const pickKeys = (e) => {
  const d = e.target.closest('[data-scheme]');
  if (!d || (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ')) return;
  e.preventDefault();
  keySel.value = d.dataset.scheme;
  keySel.dispatchEvent(new Event('change'));
};
keyMap.addEventListener('click', pickKeys);
const wasd = () => keySel.value === 'wasd';
let tutLastH = game.H;
const tutorialOpt = document.getElementById('tutorialOpt');
tutorialOpt.checked = tutorialOn;
// Manual toggle: checked resets the existing parts to run again, unchecked
// marks them all completed. Future parts are not affected either way.
tutorialOpt.addEventListener('change', () => setAllTutorialParts(!tutorialOpt.checked));
const easyOpt = document.getElementById('easyOpt');
const modeButtons = { normal: startBtn, endless: document.getElementById('endlessStart'), daily: document.getElementById('dailyStart') };
// A score for this name on today's board means the daily is done, even when
// this browser's attempt never reached 'won' (finished elsewhere, or ended
// after the score was submitted). Remembered so the splash and menu can act
// on it synchronously: a one-off disable in the async lookup was undone by
// the next refreshSplashMode() (easy-mode toggle, Enter on the splash).
let dailyBoardDone = null; // { name, date }, name lower-cased
const boardDoneToday = () => !!dailyBoardDone && dailyBoardDone.date === dailyDate()
  && dailyBoardDone.name === (localStorage.getItem('forklift-player') || '').trim().toLowerCase();
function noteBoardResult(name, date, r) {
  const key = name.trim().toLowerCase();
  if (r?.status === 'ranked' || r?.status === 'outside') dailyBoardDone = { name: key, date };
  else if (r && r.status !== 'offline' && r.status !== 'incomplete'
    && dailyBoardDone?.date === date && dailyBoardDone.name === key) dailyBoardDone = null;
}
function refreshSplashMode() {
  let attempt;
  const date = dailyDate();
  const streakEl = document.getElementById('dailyStreak');
  try {
    attempt = dailyAttempt(localStorage, date);
    const streak = dailyStreak(localStorage, date);
    streakEl.hidden = streak.max === 0;
    streakEl.textContent = `Daily streak: ${streak.current} · Best: ${streak.max}`;
  } catch {
    streakEl.hidden = true;
  }
  if (attempt?.hard) localStorage.setItem('forklift-hard-played', '1');
  const completed = attempt?.status === 'won' || boardDoneToday();
  const dailyContinue = !!attempt && !completed;
  const normalContinue = waitingForInput && !game.daily && !game.endless && game.status === 'play' && game.hard === !easyOpt.checked;
  startBtn.textContent = `${normalContinue ? 'Continue' : 'Start'} level ${level}`;
  modeButtons.daily.textContent = dailyContinue ? 'Continue' : 'Daily challenge';
  modeButtons.daily.disabled = completed;
  const { mode, hardHint } = splashMode(localStorage, {
    hard: !easyOpt.checked, dailyCompleted: completed, party: !!mp, normalContinue, dailyContinue,
  });
  for (const [name, button] of Object.entries(modeButtons)) button.classList.toggle('recommended', name === mode);
  easyOpt.closest('label').classList.toggle('hard-hint', hardHint);
  return modeButtons[mode];
}
const highlightedStart = () => refreshSplashMode();
easyOpt.checked = !hard;
easyOpt.addEventListener('change', () => {
  localStorage.setItem('forklift-hard', easyOpt.checked ? '0' : '1'); // storage key/value unchanged: '1' = Normal (internal hard)
  refreshSplashMode();
});
refreshSplashMode();
showTutorial();

function startGame(endless = false) {
  if (hostBtn.disabled && !mp) return;
  if (mp?.role === 'guest' && !mp.go) return; // waiting for the host
  if (!game.daily && mp?.role !== 'guest' && !easyOpt.checked !== hard) {
    load(level);
  }
  if (endless && mp?.role !== 'guest') loadEndless();
  else refreshBest();
  if (mp?.observer) {
    tutStep = -1;
    tutDone = {};
    tutorialEl.classList.add('hide');
  } else {
    // Parts persist across levels; only a manual toggle resets/marks them.
    if (partDone(tutorialParts, 'steps') || tutorialSkip) tutStep = -1;
    else if (tutStep < 0) tutStep = 0;
    refreshTutorialOn();
  }
  showTutorial();
  setFullscreen(true);
  splashOn = false;
  if (!mp?.observer) rememberGame(localStorage, game);
  saveState();
  applyPause();
  splash.classList.add('hide');
  last = performance.now();
  if (mp?.role === 'host') mp.host.started(game);
}

document.getElementById('seedForm').addEventListener('submit', (e) => {
  e.preventDefault();
  refreshSplashMode();
  if (e.submitter?.disabled) return;
  startAudio();
  if (e.submitter?.id === 'dailyStart') {
    if (mp) { window.alert('Leave the party before starting the daily challenge.'); return; }
    let daily, continuing = false;
    try {
      const date = dailyDate();
      continuing = dailyAttempt(localStorage, date) !== null;
      daily = startDaily(localStorage, date);
      waitingForInput = continuing;
      gameplayInputSeen = false;
    }
    catch (err) { window.alert(`Could not start or resume the daily challenge: ${err.message}`); return; }
    stopLocal();
    dailySaveFailed = false;
    ensurePhotoRun(daily);
    if (continuing) photoArchive.reattachGame(daily);
    game = daily;
    level = game.level;
    seed = game.seed;
    hard = true;
    recorded = false;
    doneZones = doneSet();
    hitCount = game.hitCount;
    bonkCount = game.bonks;
    otherBonks.clear();
    otherH.clear();
  }
  startGame(e.submitter && e.submitter.id === 'endlessStart');
});
window.addEventListener('keydown', (e) => {
  if (!splashOn || view.menuOpen || e.target === partyName || e.target === joinCode || document.getElementById('schemePicker')) return;
  e.stopImmediatePropagation();
  if (splashPanel.classList.contains('loading') || document.documentElement.classList.contains('autostart')) { e.preventDefault(); return; }
  if (e.target instanceof HTMLButtonElement) return;
  if (e.code === 'Enter' || e.code === 'NumpadEnter') { e.preventDefault(); highlightedStart().click(); }
}, true);

// ---- Party (multiplayer): host a game from the splash and share the code, or join with a code ----
const partyName = document.getElementById('partyName');
const joinCode = document.getElementById('joinCode');
const menuLeave = document.getElementById('menuLeave');
const hostBtn = document.getElementById('hostBtn');
const observerStart = document.getElementById('observerStart');
const joinBtn = document.getElementById('joinBtn');
const partyBox = document.getElementById('partyBox');
const partyList = document.getElementById('partyList');
const partyMsg = document.getElementById('partyMsg');
const partyErr = document.getElementById('partyErr');
partyName.value = localStorage.getItem('forklift-player') || '';
const mpObserverOpt = document.getElementById('mpObserverOpt');
const partyNotice = sessionStorage.getItem('forklift-party-msg');
if (partyNotice) { partyErr.textContent = partyNotice; sessionStorage.removeItem('forklift-party-msg'); }
for (const el of [partyName, joinCode]) el.addEventListener('keydown', (e) => e.stopPropagation());
partyName.addEventListener('keydown', (e) => { if (e.key === 'Enter' && joinCode.value.trim()) { e.preventDefault(); joinParty(); } });
joinCode.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); joinParty(); } });
hostBtn.addEventListener('click', () => { startAudio(); hostParty(partyName.value); });
observerStart.addEventListener('click', () => { startAudio(); startObserver(); });
joinBtn.addEventListener('click', () => { startAudio(); joinParty(); });
const leaveParty = (closeApp = false) => {
  wakeObserver = false; wakePlay = false; updateWakeLock();
  mp?.host?.close(); mp?.guest?.close(); mp = null;
  // In the installed PWA, End game (only) closes the app instead of returning to splash.
  // Leave party / multiplayer leave also come through here and must stay in the app.
  // Element fullscreen in a browser tab also matches display-mode: fullscreen, hence the check.
  const installed = matchMedia('(display-mode: standalone)').matches
    || (matchMedia('(display-mode: fullscreen)').matches && !document.fullscreenElement);
  if (closeApp && installed) {
    window.close();
    setTimeout(returnToSplash, 400); // fallback if the browser refuses to close
    return;
  }
  returnToSplash();
};
function returnToSplash(clearLevel = false) {
  const url = new URL(location.href);
  for (const param of ['observer', 'multiplayer', 'skip', 'endless']) url.searchParams.delete(param);
  if (clearLevel) url.searchParams.delete('level');
  history.replaceState(null, '', url);
  location.reload();
}
document.getElementById('partyLeave').addEventListener('click', () => leaveParty());
menuLeave.addEventListener('click', () => leaveParty(true));
window.addEventListener('pagehide', () => {
  if (game.daily && !splashOn) saveState();
  screenWakeLock.release();
  mp?.host?.close();
  mp?.guest?.close();
});
const busy = (on) => { hostBtn.disabled = observerStart.disabled = joinBtn.disabled = on; };
function playerName() {
  const name = partyName.value.trim() || 'Player';
  savePlayerName(name);
  return name;
}
// The party ended or the connection dropped: back to a clean splash with a note.
function partyClosed(why) {
  if (why === 'left') return;
  wakeObserver = false; wakePlay = false; updateWakeLock();
  sessionStorage.setItem('forklift-party-msg', why);
  returnToSplash();
}
function showParty(msg) {
  partyBox.hidden = false;
  document.getElementById('partyCode').textContent = mp.code;
  partyMsg.textContent = msg;
}
// `trucks` are the player slots ({ name, gone }); also feeds the in-game badge (view.party).
function refreshParty(trucks) {
  view.party = mp ? { code: mp.code } : null;
  if (mp?.role === 'host' && mp.observer) {
    const live = trucks.filter((t) => t && !t.gone).length;
    if (live < 4) {
      const url = new URL(location.href);
      url.search = '';
      url.searchParams.set('multiplayer', mp.code);
      url.hash = '';
      view.partyJoin = { code: mp.code, url: url.href };
    } else view.partyJoin = null;
  } else view.partyJoin = null;
  partyList.replaceChildren(...trucks.map((t, i) => {
    if (t.gone) return null;
    const li = document.createElement('li');
    li.style.setProperty('--c', truckColor(i).body);
    li.textContent = t.name || `Player ${i + 1}`;
    return li;
  }).filter(Boolean));
}
// The menu's multiplayer page: start hosting, or show the roster (host: ping, kick and ban).
const mpName = document.getElementById('mpName');
const mpErr = document.getElementById('mpErr');
const voteNotice = document.getElementById('voteNotice');
const voteNoticeText = document.getElementById('voteNoticeText');
const mpVoteStatus = document.getElementById('mpVoteStatus');
const mpVoteBallot = document.getElementById('mpVoteBallot');
const mpVoteCall = document.getElementById('mpVoteCall');
const mpVoteMessage = document.getElementById('mpVoteMessage');
const mpVotingEnabled = document.getElementById('mpVotingEnabled');
const localVote = createVote();
let votingEnabled = true, localVoteResolved = 0;
let localVoteSubmitted = 0;
mpName.addEventListener('keydown', (e) => e.stopPropagation());
document.getElementById('mpHost').addEventListener('click', () => { startAudio(); hostParty(mpName.value, mpObserverOpt.checked).catch(() => {}); });
document.getElementById('mpLeave').addEventListener('click', () => leaveParty());

function voteDescription(action) {
  if (action.type === 'mode') return `Switch to ${action.hard ? 'normal' : 'easy'} mode`;
  if (action.type === 'level') return `Switch to level ${action.level}`;
  if (action.type === 'endless') return 'Switch to endless mode';
  const player = mp?.role === 'host' ? mp.host.players().find((p) => p.slot === action.slot) : game.trucks[action.slot];
  return `Kick ${player?.name || `Player ${action.slot + 1}`}`;
}

function renderVote(state, enabled = votingEnabled) {
  votingEnabled = enabled;
  view.vote = state;
  voteNotice.hidden = !state;
  document.getElementById('mpLocalVoteHelp').hidden = !!mp;
  mpVotingEnabled.checked = enabled;
  if (!state) {
    localVoteSubmitted = 0;
    mpVoteStatus.textContent = enabled ? 'Votes are anonymous.' : 'The host has disabled voting.';
    mpVoteBallot.hidden = true;
    mpVoteCall.hidden = !enabled;
    mpVoteMessage.textContent = '';
    return;
  }
  if (localVoteSubmitted !== state.id) localVoteSubmitted = 0;
  const active = state.status === 'active';
  const summary = active ? `${state.yes} yes, ${state.no} no · ${Math.ceil(state.remaining)}s` : `Vote ${state.status}`;
  voteNoticeText.textContent = `${voteDescription(state.action)}? ${summary}`;
  document.getElementById('mpVoteStatus').textContent = `${voteDescription(state.action)}? ${summary}. Votes are anonymous.`;
  mpVoteBallot.hidden = !active || !state.eligible;
  mpVoteCall.hidden = active;
  mpVoteMessage.textContent = localVoteSubmitted === state.id ? 'Your anonymous vote was sent.' : '';
}

function requestPartyVote(action) {
  if ((!mp && !local.players) || !votingEnabled || view.vote?.status === 'active') return;
  mpVoteMessage.textContent = '';
  if (!mp) {
    const now = performance.now() / 1000;
    if (localVote.start(action, ['keyboard', ...local.slots()], now)) {
      local.beginVote();
      renderVote(localVote.state(now, 'keyboard'));
    }
  } else if (mp.role === 'host') {
    if (!mp.host.callVote(action)) mpVoteMessage.textContent = 'Could not start that vote.';
  } else mp.guest.callVote(action);
}

mpVotingEnabled.addEventListener('change', () => {
  if (mp?.role === 'host') mp.host.setVotingEnabled(mpVotingEnabled.checked);
  else if (!mp && local.players) {
    if (!mpVotingEnabled.checked) localVote.clear();
    renderVote(localVote.state(performance.now() / 1000, 'keyboard'), mpVotingEnabled.checked);
    renderMpPage();
  }
});

document.getElementById('mpVoteMode').addEventListener('click', () => requestPartyVote({ type: 'mode', hard: !game.hard }));
document.getElementById('mpVoteLevel').addEventListener('submit', (e) => {
  e.preventDefault();
  const n = Number(document.getElementById('mpVoteLevelNumber').value);
  if (Number.isSafeInteger(n) && n >= 1) requestPartyVote({ type: 'level', level: n });
  else mpVoteMessage.textContent = 'Choose a positive whole-number level.';
});
document.getElementById('mpVoteEndless').addEventListener('click', () => requestPartyVote({ type: 'endless' }));
for (const [id, choice] of [['mpVoteYes', 'yes'], ['mpVoteNo', 'no']]) {
  document.getElementById(id).addEventListener('click', () => {
    const state = view.vote;
    if (!state || state.status !== 'active' || !state.eligible) return;
    localVoteSubmitted = state.id;
    if (!mp) {
      localVote.cast(state.id, 'keyboard', choice, performance.now() / 1000);
      updateLocalVote();
    } else if (mp.role === 'host') mp.host.castVote(state.id, choice);
    else {
      mp.guest.castVote(state.id, choice);
      mpVoteMessage.textContent = 'Your anonymous vote was sent.';
    }
  });
}
document.getElementById('voteMenuBtn').addEventListener('click', () => {
  toggleMenu(true);
  showPage('party');
});

function applyPartyVote(action) {
  if (action.type === 'kick') {
    if (mp) mp.host.kick(action.slot);
    else local.remove(game, action.slot);
  } else if (action.type === 'mode') {
    easyOpt.checked = !action.hard;
    easyOpt.dispatchEvent(new Event('change'));
    if (game.endless) loadEndless(true); else load(level);
  } else if (action.type === 'level') {
    load(action.level);
  } else if (action.type === 'endless') {
    loadEndless(true);
  }
}

function updateLocalVote() {
  if (mp || !localOpt.checked) return;
  const now = performance.now() / 1000;
  const current = localVote.state(now);
  if (!current && !view.vote) return;
  if (current?.status === 'active') {
    const { ballots, left } = local.pollVote(game, view.menuOpen);
    for (const slot of left) {
      if (current.action.type === 'kick' && current.action.slot === slot) localVote.cancel(now);
      else localVote.leave(slot, now);
    }
    if (view.menuOpen) for (const { slot, choice } of ballots) localVote.cast(current.id, slot, choice, now);
  }
  const state = localVote.poll(now);
  if (state?.status === 'passed' && state.id !== localVoteResolved) {
    localVoteResolved = state.id;
    applyPartyVote(state.action);
  }
  renderVote(localVote.state(now, 'keyboard'));
}
setInterval(() => {
  if (!mp && localOpt.checked && (local.players || view.vote)) {
    if (view.paused && view.menuOpen) input.state();
    updateLocalVote();
  }
}, 100);

function renderMpPage() {
  const box = document.getElementById('mpBox');
  document.getElementById('mpStart').hidden = !!mp;
  const localSession = !mp && localOpt.checked && local.players > 0;
  box.hidden = !mp && !localSession;
  if (box.hidden) return;
  document.getElementById('mpCodeRow').hidden = !mp;
  document.getElementById('mpLeave').hidden = !mp;
  document.getElementById('mpCode').textContent = mp?.code || '';
  const isHost = !mp || mp.role === 'host';
  const observerHost = !!(mp?.observer || mp?.hostObserver);
  document.getElementById('mpVotingSetting').hidden = !isHost;
  mpVotingEnabled.checked = votingEnabled;
  const roster = mp?.role === 'host' ? mp.host.players() : game.trucks.map((t, i) => (t.gone ? null : { slot: i, name: t.name })).filter(Boolean);
  document.getElementById('mpList').replaceChildren(...roster.map((p) => {
    const li = document.createElement('li');
    li.style.setProperty('--c', truckColor(p.slot).body);
    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = (p.name || `Player ${p.slot + 1}`) + (!mp?.observer && p.slot === game.self ? ' (you)' : '') + (!observerHost && p.slot === 0 ? ' – host' : '');
    li.append(nm);
    if (mp?.role === 'host') {
      const ping = document.createElement('span');
      ping.className = 'ping';
      ping.textContent = (!mp.observer && p.slot === 0) ? '' : p.ping == null ? '… ms' : `${p.ping} ms`;
      li.append(ping);
      if (mp.observer || p.slot !== 0) for (const [label, ban] of [['Kick', false], ['Ban', true]]) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'sec'; b.textContent = label;
        b.addEventListener('click', () => mp.host.kick(p.slot, ban));
        li.append(b);
      }
    }
    const ownSlot = mp?.role === 'guest' ? game.self : (mp?.observer ? -1 : 0);
    if (votingEnabled && p.slot !== ownSlot && (observerHost || p.slot !== 0)) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'sec'; b.textContent = 'Vote to kick';
      b.addEventListener('click', () => requestPartyVote({ type: 'kick', slot: p.slot }));
      li.append(b);
    }
    return li;
  }));
  document.getElementById('mpVoteMode').textContent = `Vote to switch to ${game.hard ? 'easy' : 'normal'} mode`;
  document.getElementById('mpVoteEndless').hidden = !!game.endless;
}
setInterval(() => { if (view.menuOpen && menuEl.dataset.page === 'party') renderMpPage(); }, 1000);
async function hostParty(nameText = partyName.value, observer = false) {
  if (mp) return;
  const name = observer ? 'Observer' : (nameText.trim() || 'Player').slice(0, 24);
  if (!observer) savePlayerName(name);
  partyErr.textContent = '';
  busy(true);
  const host = createHost({ relay: createRelay(), getGame: () => game, levelInfo: () => ({ level, seed, hard, seedText, endless: !!game.endless }), isStarted: () => !splashOn, name, meta: { observer }, onChange: () => { refreshParty(game.trucks); renderMpPage(); }, onClosed: partyClosed, onRound: observerRoundChanged, onVote: renderVote, onVoteResult: applyPartyVote });
  try { await host.start(); } catch (e) { busy(false); partyErr.textContent = mpErr.textContent = e.message; return; }
  stateHistory?.clear();
  mpErr.textContent = '';
  stopLocal();
  mp = { role: 'host', code: host.code, name, host, observer };
  refreshSplashMode();
  wakeObserver = observer; updateWakeLock();
  if (observer) {
    removeTruck(game, 0);
    view.fullMap = true;
    view.mode = 'overview';
    view.cabReturnMode = null;
    view.zoom = null;
    view.orbit = null;
    document.body.classList.add('observer-party');
    tutorialEl.classList.add('hide');
    resize();
  } else {
    game.trucks[0].name = name;
    view.fullMap = false;
  }
  showParty('Press Start when everyone has joined (others can still join later).');
  refreshParty(game.trucks);
  renderMpPage();
}
async function startObserver() {
  enterFullscreen();
  await hostParty('', true);
  if (mp?.observer && splashOn) startGame();
  else document.documentElement.classList.remove('autostart');
}
async function joinParty() {
  if (mp) return;
  const code = joinCode.value.trim().toUpperCase();
  if (code.length < 4) { partyErr.textContent = 'Enter the party code you were given'; return; }
  const name = playerName();
  partyErr.textContent = '';
  busy(true);
  let playerId = sessionStorage.getItem('forklift-party-player-id');
  if (!playerId) {
    playerId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('');
    sessionStorage.setItem('forklift-party-player-id', playerId);
  }
  const guest = createGuest({ relay: createRelay(), code, name, playerId, onGame: onGuestGame, onClosed: partyClosed, onRound: showRound, onVote: renderVote });
  stateHistory?.clear();
  stopLocal();
  mp = { role: 'guest', code, name, guest, go: false, connected: false, lastH: null };
  refreshSplashMode();
  try { await guest.join(); } catch (e) { mp = null; refreshSplashMode(); busy(false); partyErr.textContent = e.message; return; }
  showParty('Connecting…');
  mp.timer = setTimeout(() => { if (mp && !mp.connected) partyClosed('Could not connect to the host (a firewall may be blocking the connection)'); }, 20000);
}
// The host's level (welcome, and again on every level change): build it and mirror the host's state.
function onGuestGame(m) {
  if (mp?.role !== 'guest') return;
  mp.hostObserver = !!m.observer;
  wakeObserver = mp.hostObserver; updateWakeLock();
  showRound(null);
  if (m.t === 'welcome') history.replaceState(null, '', withoutJoinParam(location.href));
  mp.connected = true;
  clearTimeout(mp.timer);
  level = m.level; seed = m.seed; seedText = m.seedText || ''; hard = m.hard;
  game = m.endless ? newEndless(seed, hard) : newGame(level, seed, hard);
  game.self = m.slot;
  applySnapshot(game, m.snap);
  ensurePhotoRun(game); // host's run id rides the snapshot; mint locally only if absent
  photoArchive.reattachGame(game); // scenes this client archived in an earlier session
  mp.guest.predictor.reset(game);
  doneZones = doneSet();
  hitCount = game.hitCount;
  bonkCount = game.bonks;
  recorded = true; // only the host records scores
  mp.lastH = null;
  refreshBest();
  refreshParty(m.snap.trucks);
  if (m.started) { mp.go = true; if (splashOn) startGame(); }
  else showParty('Connected – waiting for the host to start…');
}

const menuEl = document.getElementById('menu');
const volSliders = [...menuEl.querySelectorAll('input.vol')];
const musicOpt = document.getElementById('musicOpt');
const trackSel = document.getElementById('trackSel');
for (const t of MUSIC_TRACKS) trackSel.add(new Option(t.name, t.id));
trackSel.value = getMusicTrack();
setTrackListener((id) => { trackSel.value = id; });
const randomOpt = document.getElementById('randomOpt');
randomOpt.checked = isMusicRandom();
randomOpt.addEventListener('change', () => setMusicRandom(randomOpt.checked));
trackSel.addEventListener('change', () => { setMusicTrack(trackSel.value); startAudio(); });
const muteOpt = document.getElementById('muteOpt');
const menuLevel = document.getElementById('menuLevel');
const menuEndRun = document.getElementById('menuEndRun');
const decalOpt = document.getElementById('decalOpt');
const botChatOpt = document.getElementById('botChatOpt');
const runUnfocusedOpt = document.getElementById('runUnfocusedOpt');
const batteryResolutionOpt = document.getElementById('batteryResolutionOpt');
const batteryFrameRateOpt = document.getElementById('batteryFrameRateOpt');
const batteryEffectsOpt = document.getElementById('batteryEffectsOpt');
startSplash3d(document.getElementById('splashGl'), () => splashOn, () => lowerResolutionOn, () => limitFrameRateOn,
  () => !isTesting() && debugEnabled(location.search) && localStorage.getItem('forklift-debug-stats') !== '0');
let decalsPreference = localStorage.getItem('forklift-decals-off') !== '1';
setDecalsEnabled(decalsPreference && !reduceEffectsOn);
const themeSel = document.getElementById('themeSel');
const shadowSel = document.getElementById('shadowSel');
if (shadowQuality() !== 'off') setShadowQuality(localStorage.getItem('forklift-shadows') || (matchMedia('(pointer: coarse)').matches ? 'low' : 'high')); // ?shadows=0 wins; touch devices default to Low
setThemeMode(localStorage.getItem('forklift-theme'));
const bareOpt = document.getElementById('bareOpt');
const chaseOpt = document.getElementById('chaseOpt');
const rumbleOpt = document.getElementById('rumbleOpt');
rumbleOpt.checked = localStorage.getItem('forklift-rumble') !== '0';
// Rumble subpage: effect, strength, one checkbox per feature (disabled ones saved as a comma list in forklift-rumble-off).
// Phone vibration (navigator.vibrate): same mix as the rumble, only after a touch; hidden where the browser has no API.
const vibrateOpt = document.getElementById('vibrateOpt');
vibrateOpt.checked = localStorage.getItem('forklift-vibrate') !== '0';
const hapticsOpt = document.getElementById('hapticsOpt');
function syncHapticsOpt() { hapticsOpt.checked = rumbleOpt.checked || vibrateOpt.checked; }
function setHapticsEnabled(enabled) {
  rumbleOpt.checked = enabled;
  vibrateOpt.checked = enabled;
  localStorage.setItem('forklift-rumble', enabled ? '1' : '0');
  localStorage.setItem('forklift-vibrate', enabled ? '1' : '0');
  syncHapticsOpt();
}
rumbleOpt.addEventListener('change', () => {
  localStorage.setItem('forklift-rumble', rumbleOpt.checked ? '1' : '0');
  syncHapticsOpt();
});
vibrateOpt.addEventListener('change', () => {
  localStorage.setItem('forklift-vibrate', vibrateOpt.checked ? '1' : '0');
  syncHapticsOpt();
});
hapticsOpt.checked = rumbleOpt.checked || vibrateOpt.checked;
hapticsOpt.addEventListener('change', () => setHapticsEnabled(hapticsOpt.checked));
document.getElementById('vibrateRow').hidden = !vibrateSupported();
const rumbleEffect = document.getElementById('rumbleEffect');
const rumbleStrength = document.getElementById('rumbleStrength');
const rumbleSupportEl = document.getElementById('rumbleSupport');
for (const [id, name] of RUMBLE_EFFECTS) rumbleEffect.add(new Option(name, id));
rumble.effect = RUMBLE_EFFECTS.some(([id]) => id === localStorage.getItem('forklift-rumble-effect')) ? localStorage.getItem('forklift-rumble-effect') : 'auto';
rumbleEffect.value = rumble.effect;
rumbleEffect.addEventListener('change', () => { rumble.effect = rumbleEffect.value; localStorage.setItem('forklift-rumble-effect', rumble.effect); });
const savedStrength = Number(localStorage.getItem('forklift-rumble-strength') ?? NaN);
rumble.strength = Number.isFinite(savedStrength) ? Math.max(0, Math.min(1, savedStrength)) : RUMBLE_STRENGTH;
rumbleStrength.value = Math.round(rumble.strength * 100);
rumbleStrength.addEventListener('input', () => { rumble.strength = rumbleStrength.value / 100; localStorage.setItem('forklift-rumble-strength', String(rumble.strength)); });
const rumbleOff = new Set((localStorage.getItem('forklift-rumble-off') || '').split(',').filter(Boolean));
for (const [id, name] of RUMBLE_FEATURES) {
  const label = document.createElement('label');
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = !rumbleOff.has(id);
  rumble.setFeature(id, box.checked);
  box.addEventListener('change', () => {
    rumble.setFeature(id, box.checked);
    if (box.checked) rumbleOff.delete(id); else rumbleOff.add(id);
    localStorage.setItem('forklift-rumble-off', [...rumbleOff].join(','));
  });
  label.append(box, ` ${name}`);
  document.getElementById('rumbleFeatures').append(label);
}
document.getElementById('rumbleTest').addEventListener('click', () => {
  const gp = standardPads()[0]?.gp;
  const s = rumble.strength;
  if (gp) sendRumble(gp, 0.8 * s, 0.6 * s, 250, rumble.effect);
  if (vibrateSupported() && vibrateOpt.checked) { try { navigator.vibrate(Math.round(250 * Math.max(0.2, s))); } catch { /* best effort */ } }
});
// What the first pad can play, shown under the effect drop-down while the menu is open.
function showRumbleSupport() {
  const gp = standardPads()[0]?.gp;
  const can = gp ? rumbleSupport(gp) : null;
  const text = !gp ? 'No gamepad found (press a button on it).' : can.length ? `This gamepad supports: ${RUMBLE_EFFECTS.filter(([id]) => can.includes(id)).map(([, n]) => n).join(', ')}.` : 'This gamepad/browser has no rumble.';
  if (rumbleSupportEl.textContent !== text) rumbleSupportEl.textContent = text;
}
setInterval(() => { if (view.menuOpen && menuEl.dataset.page === 'rumble') showRumbleSupport(); }, 1000); // the game loop is paused in the menu
// Navigation has no option any more (roof arrows + cabin A-pillar box, always on);
// drop the old zone/repair GPS keys. Bot activity levels are gone too: the
// bots always run at full (the old Normal), so drop their saved setting.
localStorage.removeItem('forklift-zone-gps');
localStorage.removeItem('forklift-repair-gps');
localStorage.removeItem('forklift-bot-level');
localStorage.removeItem('forklift-calm-bots');
const chaseZoomSel = document.getElementById('chaseZoom');
const overviewRotationSel = document.getElementById('overviewRotation');
const overviewRotationValue = document.getElementById('overviewRotationValue');
function syncOverviewRotation() {
  const degrees = Math.round(view.overviewYaw * 180 / Math.PI);
  overviewRotationSel.value = degrees;
  overviewRotationValue.textContent = `${degrees}°`;
}
syncOverviewRotation();
overviewRotationSel.addEventListener('input', () => {
  view.overviewYaw = overviewRotation(overviewRotationSel.value);
  localStorage.setItem('forklift-overview-rotation', String(Math.round(view.overviewYaw * 180 / Math.PI)));
  syncOverviewRotation();
});
setBareForks(localStorage.getItem('forklift-bare-forks') === '1');
const beaconLightsOpt = document.getElementById('beaconLightsOpt');
let beaconLightsPreference = localStorage.getItem('forklift-beacon-lights') !== '0';
setBeaconLightsEnabled(beaconLightsPreference);
setParticlesEnabled(!reduceEffectsOn);
const menuEasyOpt = document.getElementById('menuEasyOpt');
menuEasyOpt.addEventListener('change', () => {
  easyOpt.checked = menuEasyOpt.checked;
  easyOpt.dispatchEvent(new Event('change'));
});
const localOpt = document.getElementById('localOpt');
function stopLocal() {
  localOpt.checked = false;
  input.setLocalMode(false);
  local.clear(game);
  localVote.clear();
  renderVote(null, true);
}
localOpt.addEventListener('change', () => {
  input.setLocalMode(localOpt.checked);
  if (!localOpt.checked) {
    local.clear(game);
    localVote.clear();
    renderVote(null, true);
  }
  applyPause();
});
// ?local turns on local multiplayer for this visit
if (new URLSearchParams(location.search).has('local')) {
  localOpt.checked = true;
  input.setLocalMode(true);
}
const autoFsOpt = document.getElementById('autoFsOpt');
autoFsOpt.checked = autoFs;
if (installedPwa()) { // fullscreen is the manifest's job here; the options would do nothing
  document.getElementById('autoFsLabel').hidden = true;
  document.getElementById('menuFullscreen').hidden = true;
}
autoFsOpt.addEventListener('change', () => {
  autoFs = autoFsOpt.checked;
  localStorage.setItem('forklift-auto-fullscreen', autoFs ? '1' : '0');
});
// The reel and the main menu (Settings) can be opened from the splash.
// The splash itself hides while that menu is open: leaving it up left the
// menu toggled open behind it, only revealed on entering the game. Closing
// the menu restores the splash and refocuses the button that opened it,
// unless a game was started from the menu in the meantime (splashOn false).
let photoReelFromSplash = false;
let splashMenuOpener = null;
const splashPhotoBtn = document.getElementById('splashPhotoReel');
const splashSettingsBtn = document.getElementById('splashSettings');
function openMenuFromSplash(page, opener) {
  splashMenuOpener = opener;
  menuEl.classList.add('from-splash');
  splash.classList.add('hide');
  toggleMenu(true);
  showPage(page);
}
function closePhotoReelToSplash() {
  photoReelFromSplash = false;
  toggleMenu(false); // restores the splash and refocuses the opener
}
splashPhotoBtn?.addEventListener('click', () => {
  photoReelFromSplash = true;
  openMenuFromSplash('photos', splashPhotoBtn);
});
splashSettingsBtn?.addEventListener('click', () => {
  photoReelFromSplash = false;
  openMenuFromSplash('main', splashSettingsBtn);
});
refreshSplashPhotoButton(splashPhotoBtn, photoArchive);
const photoReel = createPhotoReel({
  archive: photoArchive,
  elements: {
    grid: document.getElementById('photoReelGrid'),
    detail: document.getElementById('photoReelDetail'),
    detailCanvas: document.getElementById('photoReelCanvas'),
    detailImage: document.getElementById('photoReelImage'),
    detailTitle: document.getElementById('photoReelTitle'),
    status: document.getElementById('photoReelStatus'),
    savePolaroid: document.getElementById('photoReelSavePolaroid'),
    saveClean: document.getElementById('photoReelSaveClean'),
    back: document.getElementById('photoReelBack'),
    topBack: document.getElementById('photoReelTopBack'),
    prevPhoto: document.getElementById('photoReelPrev'),
    nextPhoto: document.getElementById('photoReelNext'),
  },
  onExit: () => { if (photoReelFromSplash) closePhotoReelToSplash(); else showPage('main'); },
});
function showPage(name) {
  for (const p of menuEl.querySelectorAll('.page')) p.hidden = p.dataset.page !== name;
  if (name === 'photos') photoReel.refresh();
  [...menuEl.querySelectorAll(`.page[data-page="${name}"] .primary, .page[data-page="${name}"] .back`)].find((el) => el.offsetParent !== null)?.focus();
  menuEl.dataset.page = name;
  if (name === 'rumble') showRumbleSupport();
}
// The page the current page's Back button goes to (subpages like Rumble return to Controls).
const parentPage = () => menuEl.querySelector('.page:not([hidden]) .back')?.dataset.go || 'main';
// Back from an enlarged photo returns to the reel grid first; every other
// page (and the reel grid itself) goes to its parent page.
function goBack() {
  if (menuEl.dataset.page === 'photos' && photoReel.handleBack()) return;
  if (menuEl.dataset.page === 'photos' && photoReelFromSplash) { closePhotoReelToSplash(); return; }
  showPage(parentPage());
}
menuEl.addEventListener('click', (e) => {
  const b = e.target.closest('[data-go]');
  if (!b) return;
  if (b.dataset.go === 'photos') photoReelFromSplash = false;
  if (menuEl.dataset.page === 'photos' && photoReelFromSplash && b.dataset.go === 'main') {
    closePhotoReelToSplash();
    return;
  }
  showPage(b.dataset.go);
});
// Gamepad menu navigation: up/down move the focus between the visible controls, left/right adjust sliders, drop-downs and number fields.
function padMenuNav(dir) {
  if (crashOpen) {
    const items = [...crashPromptEl.querySelectorAll('button')], i = items.indexOf(document.activeElement);
    const d = dir === 'down' || dir === 'right' ? 1 : -1;
    items[(i + d + items.length) % items.length]?.focus();
    return;
  }
  if (recordOpen) {
    const items = [...recordEl.querySelectorAll('button')].filter((el) => !el.hidden && !el.disabled);
    const i = items.indexOf(document.activeElement), d = dir === 'down' || dir === 'right' ? 1 : -1;
    items[(i + d + items.length) % items.length]?.focus();
    return;
  }
  if (!view.menuOpen) return;
  const items = [...menuEl.querySelectorAll('button, input:not([type=hidden]), select, textarea')].filter((el) => !el.disabled && el.offsetParent !== null);
  const cur = document.activeElement;
  if (dir === 'up' || dir === 'down') {
    const i = items.indexOf(cur);
    const n = dir === 'down' ? (i + 1) % items.length : (i <= 0 ? items.length : i) - 1;
    items[n]?.focus();
    items[n]?.scrollIntoView?.({ block: 'nearest' });
    return;
  }
  const d = dir === 'right' ? 1 : -1;
  if (cur?.tagName === 'SELECT') {
    const n = Math.max(0, Math.min(cur.options.length - 1, cur.selectedIndex + d));
    if (n !== cur.selectedIndex) { cur.selectedIndex = n; cur.dispatchEvent(new Event('input', { bubbles: true })); cur.dispatchEvent(new Event('change', { bubbles: true })); }
  } else if (cur?.tagName === 'INPUT' && (cur.type === 'range' || cur.type === 'number')) {
    if (d > 0) cur.stepUp(); else cur.stepDown();
    cur.dispatchEvent(new Event('input', { bubbles: true }));
    cur.dispatchEvent(new Event('change', { bubbles: true }));
  }
}
const menuDailyTop = document.getElementById('menuDailyTop');
const menuDailyPlay = document.getElementById('menuDailyPlay');
const menuDailyResult = document.getElementById('menuDailyResult');
const menuDailyYesterday = document.getElementById('menuDailyYesterday');
function refreshMenuDaily() {
  let attempt = null;
  try { attempt = dailyAttempt(localStorage, dailyDate()); } catch { /* invalid save: hide */ }
  const localWon = attempt?.status === 'won';
  const completed = localWon || boardDoneToday();
  const dailyContinue = !!attempt && !completed;
  const { mode } = splashMode(localStorage, {
    hard: !easyOpt.checked, dailyCompleted: completed, party: !!mp,
    normalContinue: waitingForInput && !game.daily && !game.endless && game.status === 'play',
    dailyContinue,
  });
  const show = !game.daily && !mp && !completed;
  menuDailyTop.hidden = !(show && mode === 'daily');
  menuDailyTop.textContent = dailyContinue ? 'Continue daily challenge' : 'Daily challenge';
  menuDailyPlay.hidden = !(show && mode !== 'daily');
  menuDailyPlay.textContent = dailyContinue ? 'Continue daily challenge' : 'Daily challenge';
  menuDailyResult.hidden = !completed || !!game.daily;
  if (completed && !localWon) menuDailyResult.textContent = 'Daily challenge: done';
  const yesterday = dailyDate(new Date(Date.now() - 86400000));
  let yAttempt = null;
  try { yAttempt = dailyAttempt(localStorage, yesterday); } catch { /* ignore */ }
  const yDone = yAttempt?.status === 'won';
  menuDailyYesterday.hidden = !yDone || !!game.daily;
  const name = (localStorage.getItem('forklift-player') || '').trim();
  const showResult = (el, label, att, r) => {
    const t = att ? att.scoreTime ?? att.time : r?.time ?? 0, pts = att ? finalScore(score(att), t) : r?.points ?? 0;
    // 'outside' carries no points/time, and an attempt that never won here
    // has no final score to show either.
    el.textContent = r?.status === 'ranked' ? `${label}: #${r.rank} — ${r.points} points (${formatTime(r.time ?? t)})`
      : r?.status === 'outside' && att?.status !== 'won' ? `${label}: outside top 100`
      : r?.status === 'outside' ? `${label}: outside top 100 — ${pts} points (${formatTime(t)})`
      : `${label}: ${pts} points (${formatTime(t)})`;
  };
  if (localWon) showResult(menuDailyResult, 'Daily challenge', attempt, null);
  if (yDone) showResult(menuDailyYesterday, 'Yesterday', yAttempt, null);
  if (name && !game.daily) {
    fetchDailyPositions(name, [dailyDate(), yesterday].map((d) => `${dailySeed(d)}:${DAILY_BOARD}`))
      .then(([today, yday]) => {
        noteBoardResult(name, dailyDate(), today);
        if (today?.status === 'ranked' || today?.status === 'outside') {
          menuDailyTop.hidden = true;
          menuDailyPlay.hidden = true;
          menuDailyResult.hidden = false;
          showResult(menuDailyResult, 'Daily challenge', attempt, today);
        } else if (localWon) showResult(menuDailyResult, 'Daily challenge', attempt, today);
        if (yDone) showResult(menuDailyYesterday, 'Yesterday', yAttempt, yday);
        else if (yday?.status === 'ranked' || yday?.status === 'outside') {
          menuDailyYesterday.hidden = false;
          showResult(menuDailyYesterday, 'Yesterday', yAttempt, yday);
        }
      }).catch(() => {});
  }
}
function startDailyFromMenu() {
  if (boardDoneToday()) { refreshMenuDaily(); return; }
  if (mp) { window.alert('Leave the party before starting the daily challenge.'); return; }
  let daily, continuing = false;
  try {
    const date = dailyDate();
    continuing = dailyAttempt(localStorage, date) !== null;
    daily = startDaily(localStorage, date);
    waitingForInput = continuing;
    gameplayInputSeen = false;
  } catch (err) { window.alert(`Could not start or resume the daily challenge: ${err.message}`); return; }
  stopLocal();
  dailySaveFailed = false;
  ensurePhotoRun(daily);
  if (continuing) photoArchive.reattachGame(daily);
  game = daily;
  level = game.level;
  seed = game.seed;
  hard = true;
  recorded = false;
  doneZones = doneSet();
  hitCount = game.hitCount;
  bonkCount = game.bonks;
  otherBonks.clear();
  otherH.clear();
  splashOn = false;
  splash.classList.add('hide');
  rememberGame(localStorage, game);
  saveState();
  toggleMenu(false);
}
menuDailyTop.addEventListener('click', startDailyFromMenu);
menuDailyPlay.addEventListener('click', startDailyFromMenu);
function toggleMenu(open) {
  // From the splash (photo reel) the menu is a pure overlay: viewing photos
  // must not save/delete the resumable game or toggle fullscreen.
  if (open && !view.menuOpen && !splashOn) saveState();
  view.menuOpen = open;
  if (!splashOn) setFullscreen(!open);
  menuEl.classList.toggle('hide', !open);
  if (open) {
    if (stateHistory) stateMsg.textContent = stateHistory.earlier() ? '' : 'Five seconds of gameplay history are not yet available.';
    muteOpt.checked = isAllMuted();
    syncHapticsOpt();
    for (const el of volSliders) el.value = Math.round(getVolume(el.dataset.vol) * 100);
    musicOpt.checked = !isMusicMuted();
    batteryResolutionOpt.checked = lowerResolutionOn;
    batteryFrameRateOpt.checked = limitFrameRateOn;
    batteryEffectsOpt.checked = reduceEffectsOn;
    decalOpt.checked = decalsPreference;
    botChatOpt.checked = botChatOn;
    runUnfocusedOpt.checked = runUnfocused;
    beaconLightsOpt.checked = beaconLightsPreference;
    bareOpt.checked = bareForksEnabled();
    chaseOpt.checked = view.mode === 'chase' || (view.mode === 'cabin' && view.cabReturnMode === 'chase');
    chaseZoomSel.value = view.chaseZoom ?? chaseZoomOf(Math.max(CHASE_TILES, (view.ovTiles || 14) * CHASE_DEFAULT));
    themeSel.value = themeMode();
    shadowSel.value = shadowQuality();
    menuEasyOpt.checked = easyOpt.checked;
    const mainPage = menuEl.querySelector('.page[data-page="main"]');
    const partyButton = document.getElementById('menuParty');
    const multiplayer = !!mp || (localOpt.checked && local.players > 0);
    menuEl.classList.toggle('multiplayer-active', multiplayer);
    if (multiplayer) mainPage.insertBefore(partyButton, mainPage.querySelector('[data-go="play"]'));
    else mainPage.insertBefore(partyButton, mainPage.querySelector('[data-go="scores"]'));
    localOpt.disabled = !!mp;
    menuLevel.value = level;
    for (const el of menuEl.querySelectorAll('[data-hostonly]')) el.hidden = mp?.role === 'guest';
    document.getElementById('menuRestart').hidden = !!game.daily || mp?.role === 'guest';
    // Play stays reachable during daily so you can hop back; restart is hidden above.
    refreshMenuDaily();
    partyButton.hidden = !!game.daily;
    localOpt.disabled = !!mp || !!game.daily;
    const stateSection = document.getElementById('stateSection');
    if (stateSection) stateSection.hidden = !!game.daily;
    document.getElementById('menuDebug').hidden = !debug || mp?.role === 'guest';
    menuEndRun.hidden = !game.endless || game.status === 'over' || mp?.role === 'guest';
    mpName.value = localStorage.getItem('forklift-player') || '';
    mpObserverOpt.checked = mp?.observer ?? false;
    renderMpPage();
    updateTutorialBtn();
    showPage('main');
  } else {
    document.activeElement?.blur();
    if (splashMenuOpener) {
      const opener = splashMenuOpener;
      splashMenuOpener = null;
      photoReelFromSplash = false;
      menuEl.classList.remove('from-splash');
      if (splashOn) { splash.classList.remove('hide'); opener.focus(); }
    }
  }
  input.clear();
  applyPause();
}
muteOpt.addEventListener('change', () => {
  setAllMuted(muteOpt.checked);
  if (muteOpt.checked) setHapticsEnabled(false);
});
for (const el of volSliders) el.addEventListener('input', () => { setVolume(el.dataset.vol, Number(el.value) / 100); startAudio(); });
runUnfocusedOpt.addEventListener('change', () => {
  runUnfocused = runUnfocusedOpt.checked;
  setRunUnfocusedEnabled(localStorage, runUnfocused);
});
botChatOpt.addEventListener('change', () => {
  botChatOn = botChatOpt.checked;
  setBotChatEnabled(localStorage, botChatOn);
  if (!botChatOn) { botChat.clear(); botChatView.clear(); } // re-enabling starts fresh
});
decalOpt.addEventListener('change', () => {
  decalsPreference = decalOpt.checked;
  setDecalsEnabled(decalsPreference && !reduceEffectsOn);
  localStorage.setItem('forklift-decals-off', decalOpt.checked ? '0' : '1');
});
function saveBatteryOption(option, enabled) {
  localStorage.setItem(`forklift-battery-saver-${option}`, enabled ? '1' : '0');
}
batteryResolutionOpt.addEventListener('change', () => {
  lowerResolutionOn = batteryResolutionOpt.checked;
  saveBatteryOption('resolution', lowerResolutionOn);
  resize();
});
batteryFrameRateOpt.addEventListener('change', () => {
  limitFrameRateOn = batteryFrameRateOpt.checked;
  saveBatteryOption('frame-rate', limitFrameRateOn);
});
batteryEffectsOpt.addEventListener('change', () => {
  const wasOn = reduceEffectsOn;
  reduceEffectsOn = batteryEffectsOpt.checked;
  saveBatteryOption('effects', reduceEffectsOn);
  setDecalsEnabled(decalsPreference && !reduceEffectsOn);
  setParticlesEnabled(!reduceEffectsOn);
  if (reduceEffectsOn && !wasOn && !(game.status === 'won' && !game.endless)) {
    clearPhotos();
    galleryGame = null;
  }
});
shadowSel.addEventListener('change', () => {
  setShadowQuality(shadowSel.value);
  localStorage.setItem('forklift-shadows', shadowQuality());
});
themeSel.addEventListener('change', () => {
  setThemeMode(themeSel.value);
  localStorage.setItem('forklift-theme', themeMode());
});
beaconLightsOpt.addEventListener('change', () => {
  beaconLightsPreference = beaconLightsOpt.checked;
  setBeaconLightsEnabled(beaconLightsPreference);
  localStorage.setItem('forklift-beacon-lights', beaconLightsPreference ? '1' : '0');
});
const zoomSlider = document.getElementById('zoomSlider');
const zoomBar = document.getElementById('zoomBar');
function syncZoomBar() {
  zoomBar.classList.toggle('hide', splashOn || !!view.menuOpen || view.mode === 'cabin');
  if (document.activeElement !== zoomSlider) zoomSlider.value = (view.mode === 'chase' ? view.chaseZoom : view.zoom) ?? chaseZoomOf(view.mode === 'chase' ? Math.max(CHASE_TILES, (view.ovTiles || 14) * CHASE_DEFAULT) : view.ovTiles || 14);
}
setInterval(syncZoomBar, 200);
zoomSlider.addEventListener('input', () => {
  if (view.mode === 'chase') {
    view.chaseZoom = Number(zoomSlider.value);
    localStorage.setItem('forklift-chase-zoom', String(view.chaseZoom));
  } else {
    view.zoom = Number(zoomSlider.value);
    localStorage.setItem('forklift-ov-zoom', String(view.zoom));
  }
});
zoomSlider.addEventListener('change', () => zoomSlider.blur()); // keep arrow keys for driving
chaseZoomSel.addEventListener('input', () => {
  view.chaseZoom = Number(chaseZoomSel.value);
  localStorage.setItem('forklift-chase-zoom', String(view.chaseZoom));
});
document.getElementById('chaseZoomReset').addEventListener('click', (e) => {
  e.preventDefault();
  view.chaseZoom = null;
  localStorage.removeItem('forklift-chase-zoom');
  chaseZoomSel.value = chaseZoomOf(Math.max(CHASE_TILES, (view.ovTiles || 14) * CHASE_DEFAULT));
});
chaseOpt.addEventListener('change', () => {
  view.rotateReturn = false;
  view.rotateReturnProgress = 0;
  if (view.mode === 'cabin') view.cabReturnMode = chaseOpt.checked ? 'chase' : 'overview';
  else view.mode = chaseOpt.checked ? 'chase' : 'overview';
  view.orbit = null;
  localStorage.setItem('forklift-chase-cam', chaseOpt.checked ? '1' : '0');
});
bareOpt.addEventListener('change', () => {
  setBareForks(bareOpt.checked);
  localStorage.setItem('forklift-bare-forks', bareOpt.checked ? '1' : '0');
});
const touchSel = document.getElementById('touchSel');
const touchPad = document.getElementById('touch');
if (isTouch) document.getElementById('touchLabel').hidden = false;
// On touch devices Auto full-screen lives on the main menu page instead of the visuals page.
if (isTouch) { const l = document.getElementById('autoFsLabel'); l.classList.add('item'); menuEl.querySelector('.page[data-page="main"] hr').before(l); }
{
  const saved = localStorage.getItem('forklift-touch-scheme');
  touchSel.value = [...touchSel.options].some((o) => o.value === saved) ? saved : 'classic';
  touchPad.dataset.scheme = touchSel.value;
}
const touchMap = document.getElementById('touchMap');
touchMap.innerHTML = Object.entries(TOUCH).map(([name, o]) => `<div data-scheme="${name}" role="button" tabindex="0">${o.svg}<span>${o.label}</span></div>`).join('');
touchMap.hidden = !isTouch;
const markTouch = () => { for (const d of touchMap.children) d.classList.toggle('on', d.dataset.scheme === touchSel.value); };
const applyTouch = () => {
  touchPad.dataset.scheme = touchSel.value;
  markTouch();
  localStorage.setItem('forklift-touch-scheme', touchSel.value);
  input.clear();
};
touchSel.addEventListener('change', applyTouch);
touchMap.addEventListener('click', (e) => {
  const d = e.target.closest('[data-scheme]');
  if (d) { touchSel.value = d.dataset.scheme; touchSel.dispatchEvent(new Event('change')); }
});
markTouch();
// First run on the splash: nothing saved yet, so ask which control scheme to use.
if (!localStorage.getItem(isTouch ? 'forklift-touch-scheme' : 'forklift-keys') && !new URLSearchParams(location.search).has('skip') && !new URLSearchParams(location.search).has('observer')) {
  pickScheme(isTouch ? 'touch' : 'keyboard').then((name) => {
    if (isTouch) { touchSel.value = name; applyTouch(); } else { keySel.value = name; localStorage.setItem('forklift-keys', name); applyKeys(); }
  });
}
musicOpt.addEventListener('change', () => setMusicMuted(!musicOpt.checked));
document.getElementById('menuGoto').addEventListener('submit', (e) => {
  e.preventDefault();
  if (mp?.observer && mp.host.roundState()) return;
  const n = parseInt(menuLevel.value, 10);
  if (n >= 1) { load(n); toggleMenu(false); }
});
document.getElementById('menuLowest').addEventListener('click', () => {
  load(lowestUnscored(localStorage, seed));
  toggleMenu(false);
});
const pullMsg = document.getElementById('pullMsg');
const pullName = document.getElementById('pullName');
// One player name shared by the record form, the party fields, the multiplayer menu page and the pull-scores field.
const nameInputs = [recordName, partyName, mpName, pullName];
const dailyPositions = document.getElementById('dailyPositions');
let dailyLookup = 0, dailyLookupTimer, dailyShownDate = '';
function showSplashPanel() {
  if (!splashPanel.classList.contains('loading')) return;
  splashPanel.classList.remove('loading');
  if (splashOn && new URLSearchParams(location.search).get('multiplayer') && !document.getElementById('schemePicker')) partyName.focus();
}
function refreshDailyPositions() {
  clearTimeout(dailyLookupTimer);
  const request = ++dailyLookup;
  const name = partyName.value.trim();
  const now = new Date();
  const today = dailyDate(now);
  dailyShownDate = today;
  if (!name) { dailyPositions.hidden = true; dailyPositions.textContent = ''; refreshSplashMode(); showSplashPanel(); return; }
  const yesterday = dailyDate(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1)));
  const dates = [today, yesterday];
  dailyPositions.hidden = true;
  dailyPositions.textContent = '';
  dailyLookupTimer = setTimeout(async () => {
    let timeout;
    const offline = dates.map(() => ({ status: 'offline' }));
    const results = await Promise.race([
      fetchDailyPositions(name, dates.map((date) => `${dailySeed(date)}:${DAILY_BOARD}`)).catch(() => offline),
      new Promise((resolve) => { timeout = setTimeout(() => resolve(offline), 5000); }),
    ]);
    clearTimeout(timeout);
    if (request !== dailyLookup) return;
    const labels = ['Today', 'Yesterday'];
    const lines = results.map((r, i) => {
      const prefix = `${labels[i]} (${dates[i]})`;
      if (r.status === 'ranked') return `${prefix}: #${r.rank} — ${r.points} points${r.time == null ? '' : ` (${formatTime(r.time)})`}`;
      if (r.status === 'outside') return `${prefix}: outside top 100`;
      if (r.status === 'offline') return `${prefix}: leaderboard unavailable`;
      if (r.status === 'incomplete') return `${prefix}: too many scores to search`;
      return null;
    }).filter(Boolean);
    noteBoardResult(name, today, results[0]);
    refreshSplashMode();
    dailyPositions.textContent = lines.length ? lines.join(' · ') : 'No daily scores found for this name.';
    dailyPositions.hidden = false;
    showSplashPanel();
  }, 400);
}
function savePlayerName(name) {
  name = name.slice(0, 24);
  localStorage.setItem('forklift-player', name);
  for (const el of nameInputs) if (el.value !== name) el.value = name;
  refreshDailyPositions();
}
for (const el of nameInputs) el.addEventListener('input', () => {
  const name = el.value.slice(0, 24);
  localStorage.setItem('forklift-player', name);
  for (const o of nameInputs) if (o !== el) o.value = name;
  refreshSplashMode();
  refreshDailyPositions();
});
for (const el of nameInputs) el.value = localStorage.getItem('forklift-player') || '';
refreshDailyPositions();
setInterval(() => { if (splashOn && dailyDate() !== dailyShownDate) { refreshDailyPositions(); refreshSplashMode(); } }, 30000);
document.getElementById('menuPull').addEventListener('click', async () => {
  let name = pullName.value.trim() || (localStorage.getItem('forklift-player') || '').trim();
  if (!name) name = (prompt('Player name to pull scores for:') || '').trim();
  if (!name) return;
  savePlayerName(name);
  pullMsg.textContent = 'Pulling…';
  const r = await pullScores(localStorage, name);
  if (!r) { pullMsg.textContent = 'Offline: could not reach the score server.'; return; }
  refreshBest();
  if (splashOn) refreshSplashMode();
  pullMsg.textContent = r.fetched ? `Pulled ${r.fetched} score${r.fetched === 1 ? '' : 's'} for ${name}; ${r.added} new or better.` : `No online scores found for ${name}.`;
  if (r.incomplete) pullMsg.textContent += ' Score history is incomplete; the streak may be underestimated.';
  if (r.streakError) pullMsg.textContent += ' Could not update the daily streak.';
});
const menuTutorial = document.getElementById('menuTutorial');
function updateTutorialBtn() {
  menuTutorial.innerHTML = tutorialOn ? 'Stop tutorial' : 'Restart tutorial';
}
menuTutorial.addEventListener('click', () => {
  // Stop = mark existing parts completed; Restart = reset them to run again.
  setAllTutorialParts(tutorialOn);
  if (tutorialOn) tutStart = { x: game.fl.x, y: game.fl.y, g: game };
});
document.getElementById('menuFullscreen').addEventListener('click', toggleFullscreen);
document.getElementById('menuResume').addEventListener('click', () => toggleMenu(false));
document.getElementById('menuRestart').addEventListener('click', () => {
  if (mp?.observer && mp.host.roundState()) return;
  if (game.endless) loadEndless(true); else load(level);
  toggleMenu(false);
});
document.getElementById('menuEndless').addEventListener('click', () => {
  if (!game.endless) loadEndless();
  toggleMenu(false);
});
menuEndRun.addEventListener('click', () => {
  manualEnd = true;
  endEndless(game);
  toggleMenu(false);
});
// While the menu is open it swallows all keys (so the game keys do nothing); Tab/Space/Enter still work on its controls.
window.addEventListener('keydown', (e) => {
  if (!view.menuOpen) return;
  e.stopImmediatePropagation();
  if (e.target.closest?.('#keyMap')) { if (e.code === 'Enter' || e.code === 'Space') pickKeys(e); if (e.code !== 'Escape') return; }
  const typing = e.target === menuLevel || e.target === pullName || e.target.id === 'mpVoteLevelNumber';
  if (e.target === stateText) { if (e.code === 'Escape') { e.preventDefault(); showPage('main'); } return; }
  if (e.code === 'Escape' && menuEl.dataset.page !== 'main') { e.preventDefault(); goBack(); return; }
  if (e.target.closest?.('#reportForm')) return;
  if (e.code === 'Escape' || (e.code === 'KeyP' && !typing)) { e.preventDefault(); toggleMenu(false); return; }
  if (e.code === 'Enter' && e.target.closest?.('#mpVote, #mpList, #mpVotingSetting')) return;
  if (e.code === 'Enter' && e.target !== menuLevel && e.target !== pullName && e.target !== menuLeave) { e.preventDefault(); toggleMenu(false); return; }
  if (e.target === trackSel || e.target === themeSel || e.target === shadowSel) return;
  if (typing || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
  if (mp?.observer && e.code === 'KeyM') return;
  const actions = {
    KeyM: () => { muteOpt.checked = !muteOpt.checked; muteOpt.dispatchEvent(new Event('change')); },
    KeyG: () => { if (!game.daily) { showPage('play'); menuLevel.focus(); menuLevel.select(); } },
  };
  if (actions[e.code]) { e.preventDefault(); actions[e.code](); }
}, true);

const stateText = document.getElementById('stateText');
const stateMsg = document.getElementById('stateMsg');
const stateSnapshot = () => game.endless ? { ...serializeEndless(game), seedText } : serializeGame(game, seedText);
const reportForm = document.getElementById('reportForm');
const reportCategory = document.getElementById('reportCategory');
const reportMessage = document.getElementById('reportMessage');
const reportIncludeState = document.getElementById('reportIncludeState');
const reportMsg = document.getElementById('reportMsg');
reportForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const message = reportMessage.value.trim();
  if (!message) { reportMessage.focus(); return; }
  const submit = reportForm.querySelector('[type="submit"]');
  submit.disabled = true;
  reportMsg.textContent = 'Sending report…';
  try {
    const includeState = reportIncludeState.checked;
    const report = await buildUserReport({
      category: reportCategory.value,
      message,
      ...(includeState && { level: game.level, seed: game.seed, mode: crashMode(), snapshot: stateSnapshot() }),
    });
    const sent = await submitUserReport(report);
    reportMsg.textContent = sent ? 'Report sent. Thank you.' : 'The report was not accepted. Please try again later.';
    if (sent) {
      reportMessage.value = '';
      reportCategory.value = 'feedback';
      reportIncludeState.checked = false;
    }
  } catch (err) {
    reportMsg.textContent = `Could not send report: ${err.message}`;
  } finally {
    submit.disabled = false;
  }
});
async function exportSnapshot(snap) {
  stateText.value = debug ? JSON.stringify(snap) : await encodeState(snap);
  stateText.select();
  try {
    await navigator.clipboard.writeText(stateText.value);
    stateMsg.textContent = 'Exported and copied to clipboard.';
  } catch { stateMsg.textContent = 'Exported; copy the text above.'; }
}
document.getElementById('stateExport').addEventListener('click', () => exportSnapshot(stateSnapshot()));
document.getElementById('stateExportEarlier').addEventListener('click', () => {
  const snap = stateHistory?.earlier();
  if (!snap) { stateMsg.textContent = 'Five seconds of gameplay history are not yet available.'; return; }
  exportSnapshot(snap);
});
document.getElementById('stateImport').addEventListener('click', async () => {
  if (game.daily || mp?.role === 'guest') return;
  let g, data;
  try {
    data = await decodeState(stateText.value);
    g = data && data.endless ? deserializeEndless(data) : deserializeGame(data);
  } catch (err) {
    stateMsg.textContent = `Import failed: ${err.message}`;
    return;
  }
  if (recordOpen) closeRecord();
  stateHistory?.clear();
  seed = g.seed;
  hard = g.hard;
  if (!g.endless) level = g.level;
  localStorage.setItem('forklift-hard', hard ? '1' : '0');
  if (!g.endless) localStorage.setItem('forklift-level', String(level));
  easyOpt.checked = !hard;
  game = g;
  ensurePhotoRun(game);
  photoArchive.archiveGame(game); // imported scenes verify, then leave localStorage on the re-save
  photoArchive.reattachGame(game); // scene-less import: exact scenes may already be archived
  ensureHitches(game).partial = true; // imported state: provenance unknown, totals may not cover this device/level
  rememberGame(localStorage, game);
  recorded = g.status === 'won';
  doneZones = doneSet();
  hitCount = g.hitCount;
  bonkCount = g.bonks;
  otherBonks.clear();
  otherH.clear();
  partyGameChanged();
  refreshBest();
  saveState();
  toggleMenu(false);
});
const lostFocus = () => document.hidden || !document.hasFocus();
function applyPause() {
  const p = dailySaveFailed || ((!!view.menuOpen || crashOpen) && !mp && !localOpt.checked); // multiplayer keeps running in menus
  if (!p && view.paused) last = performance.now();
  view.paused = p;
  setSilenced(!!view.menuOpen || splashOn || waitingForInput); // splash diorama and pause banner stay quiet
  if (!p) scheduleFrame();
}
// Losing focus pauses behind the banner, not the menu: the clock holds
// (waitingForInput, like a resumed save) until the player drives or presses
// the banner to resume standing still. Opting into running without focus
// (Play submenu) skips the pause entirely.
const pauseOnBlur = () => {
  if (!shouldAutopause({ runUnfocused, splash: splashOn, recordOpen, crashOpen, menuOpen: view.menuOpen, gallery: !!view.gallery || !!galleryPhase, multiplayer: !!mp, localMultiplayer: localOpt.checked, status: game.status, lostFocus: lostFocus() })) return;
  if (!waitingForInput) saveState();
  waitingForInput = true;
  gameplayInputSeen = false;
  input.clear();
  applyPause();
};
window.addEventListener('blur', pauseOnBlur);
window.addEventListener('focus', () => { resize(); applyPause(); });
document.addEventListener('visibilitychange', () => {
  setPageHidden(document.hidden);
  if (!document.hidden) resize();
  pauseOnBlur();
});
setPageHidden(document.hidden);
pauseOnBlur();
applyPause();

const testing = isTesting();
const debug = debugEnabled(location.search, testing) ? createDebug() : null;
const debugOverlays = {};
for (const input of document.querySelectorAll('[data-debug-overlay]')) {
  const key = input.dataset.debugOverlay, storageKey = `forklift-debug-${key}`;
  input.checked = testing ? false : localStorage.getItem(storageKey) !== '0';
  debugOverlays[key] = input.checked;
  if (testing) localStorage.setItem(storageKey, '0');
  input.addEventListener('change', () => {
    debugOverlays[key] = input.checked;
    localStorage.setItem(storageKey, input.checked ? '1' : '0');
  });
}
document.getElementById('menuDebug').hidden = !debug;
const touchDebugOpt = document.getElementById('touchDebugOpt');
touchDebugOpt.checked = localStorage.getItem('forklift-touchdebug') === '1' || new URLSearchParams(location.search).has('touchdebug');
input.setTouchDebug(touchDebugOpt.checked);
touchDebugOpt.addEventListener('change', () => {
  localStorage.setItem('forklift-touchdebug', touchDebugOpt.checked ? '1' : '0');
  input.setTouchDebug(touchDebugOpt.checked);
});
// Debug: pads learn from presses. Each press nudges its pad toward the
// press point relative to the button centre, with a learning rate of
// 1/(n+9), so the position is close to a running mean of all presses
// (the last ten presses weigh ~15% at n=58, not ~77% as with the old
// 0.5/(1+n/20) rate). The saved position is virtual and unclamped: it
// may go negative, meaning the thumbs want the pad past the screen
// edge, while the drawn pad stays clamped on screen. The text box
// reports the virtual offsets for style.css.
const moveControlsOpt = document.getElementById('moveControlsOpt');
const padPositions = document.getElementById('padPositions');
const pads = { left: document.querySelector('#touch .left'), right: document.querySelector('#touch .right') };
const savedPads = JSON.parse(localStorage.getItem('forklift-pad-pos') || '{}');
for (const [side, pad] of Object.entries(pads)) {
  if (!pad || !savedPads[side]) continue;
  pad.style[side] = Math.max(0, savedPads[side][side] || 0) + 'px';
  pad.style.bottom = Math.max(0, savedPads[side].bottom || 0) + 'px';
}
function reportPads(persist = false) {
  const parts = [];
  for (const [side, pad] of Object.entries(pads)) {
    if (!pad) continue;
    const r = pad.getBoundingClientRect();
    const saved = savedPads[side];
    const x = Number.isFinite(saved?.[side]) ? saved[side]
      : side === 'left' ? r.left : innerWidth - r.right;
    const bottom = Number.isFinite(saved?.bottom) ? saved.bottom
      : innerHeight - r.bottom;
    const n = saved?.n || 0;
    parts.push(`${side} pad: ${side} ${Math.round(x)}px, bottom ${Math.round(bottom)}px (${n} presses)`);
    if (persist) savedPads[side] = { [side]: x, bottom, n };
  }
  padPositions.value = parts.join('; ');
  if (persist) localStorage.setItem('forklift-pad-pos', JSON.stringify(savedPads));
}
moveControlsOpt.checked = localStorage.getItem('forklift-move-controls') === '1';
moveControlsOpt.addEventListener('change', () => {
  localStorage.setItem('forklift-move-controls', moveControlsOpt.checked ? '1' : '0');
  reportPads();
});
for (const [side, pad] of Object.entries(pads)) {
  if (!pad) continue;
  pad.addEventListener('pointerdown', (e) => {
    if (!moveControlsOpt.checked) return;
    const btn = e.target.closest('button');
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
    const n = (savedPads[side]?.n || 0) + 1;
    if (savedPads[side]) savedPads[side].n = n; else savedPads[side] = { n };
    const alpha = 1 / (n + 9); // running-mean-like: every press counts alike
    const pr = pad.getBoundingClientRect();
    const cur = savedPads[side];
    const curX = Number.isFinite(cur[side]) ? cur[side]
      : side === 'left' ? pr.left : innerWidth - pr.right;
    const curBottom = Number.isFinite(cur.bottom) ? cur.bottom
      : innerHeight - pr.bottom;
    const x = side === 'left' ? curX + dx * alpha : curX - dx * alpha;
    const bottom = curBottom - dy * alpha;
    cur[side] = x; cur.bottom = bottom; // virtual, may go negative
    pad.style[side] = Math.max(0, Math.round(x)) + 'px';
    pad.style.bottom = Math.max(0, Math.round(bottom)) + 'px';
    reportPads(true);
  }, true);
}
reportPads();
document.getElementById('resetPads').addEventListener('click', () => {
  for (const side of Object.keys(savedPads)) delete savedPads[side];
  for (const pad of Object.values(pads)) if (pad) { pad.style.left = ''; pad.style.right = ''; pad.style.bottom = ''; }
  localStorage.removeItem('forklift-pad-pos');
  reportPads();
});
document.getElementById('menuForceUpdate').addEventListener('click', async () => {
  try {
    for (const r of await navigator.serviceWorker?.getRegistrations() || []) await r.unregister();
    for (const key of await caches?.keys() || []) await caches.delete(key);
  } catch {}
  location.reload();
});
document.getElementById('menuExplodeBots').addEventListener('click', () => {
  if (!debug || mp?.role === 'guest') return;
  startBotExplosions(game.root);
  toggleMenu(false);
});
document.getElementById('menuSpawnBots').addEventListener('click', () => {
  if (!debug || mp?.role === 'guest') return;
  spawnAllBots(game.root);
  toggleMenu(false);
});
document.getElementById('menuLaserCones').addEventListener('click', () => {
  if (!debug || mp?.role === 'guest') return;
  laserAllCones(game.root);
  toggleMenu(false);
});
initTestingBanner();
if (!isTesting()) document.getElementById('stateSection')?.remove();
const STEP = 1 / 60;
let lastSlowTickReport = -Infinity, lastBigSlowTickReport = -Infinity;
// True slow-tick frequency: count every tick over the thresholds between
// reports, so a report shows how many hitches the cooldown hid.
const slowCounts = { over25: 0, over50: 0, over100: 0, worst: 0, since: 0 };
// Whole-level hitch totals for the end-of-level statistics live on the
// game (game.hitches, see shiftreport.js): unlike slowCounts they never
// reset per slowdown report, and being saved with the game they survive a
// mid-level update/reload instead of restarting from zero.
let acc = 0, last = performance.now();
// Render interpolation: the sim runs at 60 Hz, but positions are drawn
// interpolated between the last two steps so 120 Hz screens stay smooth.
let prevPos = new Map();
const interpEntities = () => [
  ...game.trucks.map((t) => t.fl),
  ...[game.bot, game.inspector, game.tapeBot, game.coneBot, game.fixBot, game.sorterBot,
    ...(game.cleaners || [])].filter(Boolean),
  ...game.stacks, ...(game.cones || []),
];
function snapshotPos() {
  prevPos = new Map(interpEntities().map((e) => [e, { x: e.x, y: e.y, a: e.a }]));
}
function applyInterp(alpha) {
  const restore = [];
  for (const e of interpEntities()) {
    const p = prevPos.get(e);
    if (!p || Math.hypot(e.x - p.x, e.y - p.y) > 1) continue;
    restore.push([e, e.x, e.y, e.a]);
    let da = (e.a || 0) - (p.a || 0);
    da = Math.atan2(Math.sin(da), Math.cos(da));
    e.x = p.x + (e.x - p.x) * alpha;
    e.y = p.y + (e.y - p.y) * alpha;
    e.a = (p.a || 0) + da * alpha;
  }
  return () => { for (const [e, x, y, a] of restore) { e.x = x; e.y = y; e.a = a; } };
}
if (new URLSearchParams(location.search).has('endless')) loadEndless();
// ?skip in the URL bypasses the splash (on touch it opens the main menu; keeps saved settings; no audio until a key/click starts it)
if (new URLSearchParams(location.search).has('skip') && !new URLSearchParams(location.search).has('observer') && !new URLSearchParams(location.search).has('multiplayer')) {
  startGame();
  // On touch, start in the main menu: leaving it is the user gesture that lets full-screen kick in (auto full-screen on for this visit only; not saved)
  if (isTouch) { autoFs = true; autoFsOpt.checked = true; toggleMenu(true); }
}
const multiplayerParam = new URLSearchParams(location.search).get('multiplayer');
if (multiplayerParam) {
  joinCode.value = multiplayerParam.trim().toUpperCase();
  partyErr.textContent = `${partyNotice ? partyNotice + ' ' : ''}Confirm your name and select Join game.`;
  if (!splashPanel.classList.contains('loading') && !document.getElementById('schemePicker')) partyName.focus();
}
if (new URLSearchParams(location.search).has('observer') && !multiplayerParam) {
  startObserver();
}
const START_BOARD_SECS = 10;
let lastDraw = -Infinity;
let dailySavedAt = 0;
function frame(now) {
  rafPending = false;
  if (view.paused) return;
  if (recordOpen && recordGame !== game) closeRecord();
  if (view.gallery && gallerySeen !== game) view.gallery = false;
  if (galleryPhase && galleryPhase.game !== game) {
    galleryPhase = null;
    view.gallery = false;
    roundPanel.hidden = !roundDisplay;
  }
  if (galleryReadyGame && galleryReadyGame !== game) galleryReadyGame = null;
  if (galleryPhase && now >= galleryPhase.until) view.gallery = 'photos';
  const galleryVerb = galleryPhase?.ending ? (!mp && installedPwa() ? 'close' : 'finish') : 'continue';
  view.galleryHint = galleryInput === 'touch' ? `Touch to ${galleryVerb}`
    : galleryInput === 'gamepad' ? `Press any button to ${galleryVerb}`
    : `Press any key to ${galleryVerb}`;
  pollGalleryPads();
  game.debugBots = !!debug && debugOverlays.bots;
  game.debugOverlays = debugOverlays;
  if (!splashOn && (mp || localOpt.checked)) {
    waitingForInput = false;
    if (mp?.role !== 'guest') game.started = true;
  }
  view.waitingForInput = waitingForInput && !splashOn;
  const dtReal = Math.min(0.1, (now - last) / 1000);
  if (!waitingForInput) acc += dtReal;
  last = now;
  // the start board hides on touch/click (below) or after START_BOARD_SECS of being visible
  if (view.startG !== game) { view.startG = game; view.startT = 0; view.startHidden = false; }
  if (!splashOn && !view.paused && !view.menuOpen && !waitingForInput && !game.started && (view.startT += dtReal) > START_BOARD_SECS) view.startHidden = true;
  if (view.paused) acc = 0;
  const t0 = performance.now();
  let steps = 0;
  if (cameraGame !== game) { cameraGame = game; cameraSecs.cab = cameraSecs.ov = cameraSecs.chase = 0; }
  if (shiftReportGame && shiftReportGame !== game) { shiftReportGame = null; shiftReportLines = []; view.shiftReport = null; }
  if (!splashOn && !view.paused && game.status === 'play' && game.started) {
    cameraSecs[view.mode === 'cabin' ? 'cab' : view.mode === 'chase' ? 'chase' : 'ov'] += dtReal;
  }
  view.shiftReportHidden = splashOn;
  if (game.endless && game.status === 'over' && !splashOn) {
    ensureShiftReport();
    view.galleryScore = `Score: ${endlessScore(game.endless)} points`;
  }
  // Camera follow-up for one step of `dt` seconds (the heading of the chase camera, look-around spring-back).
  const cameraStep = (inp, dt) => {
    view.gamepadCab = inp.motionSource === 'gamepad';
    if (inp.up || inp.down || inp.left || inp.right) view.snap = true;
    if (!splashOn) {
      const pitch = (inp.lookU ? 1 : 0) - (inp.lookD ? 1 : 0);
      if (view.mode === 'cabin') {
        if (inp.lookL || inp.lookR || inp.lookU || inp.lookD) lookBy((inp.lookR - inp.lookL) * LOOK_SPEED * dt, pitch * LOOK_SPEED * dt, true);
      }
      else {
        if (inp.lookR && !view.lookHeld?.R) quarterTurn(1);
        if (inp.lookL && !view.lookHeld?.L) quarterTurn(-1);
        if (inp.lookU || inp.lookD) lookBy(0, pitch * LOOK_SPEED * dt);
        turnStep(dt);
      }
      view.lookHeld = { L: inp.lookL, R: inp.lookR };
    }
    if (view.snap) springBack(dt);
    // the chase camera slowly eases back to its default height while it moves (driving, swinging or pitching)
    if (view.mode === 'chase' && view.orbit && !holdingRotatedChase(view) && (inp.up || inp.down || inp.left || inp.right || inp.lookL || inp.lookR || view.chaseGoal || cameraDragging())) {
      const o = view.orbit;
      o.tilt -= (o.tilt - CHASE_TILT) * (1 - Math.exp(-CHASE_TILT_EASE * dt));
      if (Math.abs(o.tilt - CHASE_TILT) < 0.003) o.tilt = CHASE_TILT;
    }
  };
  const followStep = (dt) => {
    // the chase camera position is kept by render.js (chaseRig); a new game starts it behind the forklift
    const holding = holdingRotatedChase(view);
    if (advanceRotatedChase(view, dt, game.fl)) setCameraOverview();
    if (game !== view.camG || view.mode !== 'chase') view.camP = null;
    else if (view.camP && view.chaseD && !holding) view.camP = chaseDrift(game, view.camP, view.chaseD, dt);
    const tgt = view.mode === 'chase' ? view.chaseLiftTarget || 0 : 0, cur = view.chaseLift || 0;
    view.chaseLift = cur + (tgt - cur) * (1 - Math.exp(-(tgt > cur ? 8 : 3) * dt));
    if (view.shared) for (const [slot, camera] of local.cameras) {
      if (!game.trucks[slot] || game.trucks[slot].gone) continue;
      const truck = truckView(game, slot);
      if (camera.mode !== 'chase' || camera.camG !== truck) camera.camP = null;
      else if (camera.camP && camera.chaseD) camera.camP = chaseDrift(truck, camera.camP, camera.chaseD, dt);
      const target = camera.mode === 'chase' ? camera.chaseLiftTarget || 0 : 0, current = camera.chaseLift || 0;
      camera.chaseLift = current + (target - current) * (1 - Math.exp(-(target > current ? 8 : 3) * dt));
    }
  };
  if (mp?.role === 'guest') {
    // a guest never steps the game: it sends its keys and shows what the host sends
    acc = 0;
    const sec = performance.now() / 1000;
    if (!splashOn && mp.go && mp.guest.interp.apply(game, sec)) {
      const inp = input.state();
      if (!view.paused) mp.guest.predictor.step(game, inp, dtReal, sec);
      mp.guest.predictor.apply(game, sec);
      cameraStep(inp, dtReal);
      followStep(dtReal);
      mp.guest.sendInput({ ...inp, cameraLook: cameraLook(view) });
      if (game.hard) watchForkEvents(mp.guest.predictor.fkEv());
      else if (game.H !== mp.lastH) { if (mp.lastH != null) playFork(game.H > mp.lastH); mp.lastH = game.H; }
    }
  }
  watchPops();
  if (mp?.role !== 'guest' && !mp?.observer) watchForkEvents(game.fk.ev);
  if (!mp && !splashOn && !view.paused && !waitingForInput && localOpt.checked && !galleryPadBlocked) local.step(game, performance.now() / 1000);
  view.shared = !mp && localOpt.checked && local.players > 0;
  if (mp?.role !== 'guest' && !splashOn && !view.paused && acc >= STEP && typeof snapshotPos === 'function') snapshotPos();
  const hitches = ensureHitches(game);
  while (mp?.role !== 'guest' && !splashOn && !view.paused && acc >= STEP) {
    const inp = input.state();
    if (!mp?.observer) cameraStep(inp, STEP);
    const tickStart = performance.now();
    update(game, mp?.observer ? null : inp, STEP);
    const tickMs = performance.now() - tickStart;
    hitches.ticks++;
    if (tickMs > 25) {
      hitches.over25++;
      if (tickMs > 50) hitches.over50++;
      if (tickMs > 100) hitches.over100++;
      if (tickMs > hitches.worst) hitches.worst = tickMs;
      slowCounts.over25++;
      if (tickMs > 50) slowCounts.over50++;
      if (tickMs > 100) slowCounts.over100++;
      if (tickMs > slowCounts.worst) slowCounts.worst = tickMs;
    }
    const bigSlow = tickMs > 100 && tickStart - lastBigSlowTickReport > 60_000;
    const slowConsent = tickMs > 25 && (bigSlow || tickStart - lastSlowTickReport > 60_000) ? getConsent(localStorage) : 'no';
    if (slowConsent !== 'no') {
      lastSlowTickReport = tickStart;
      if (tickMs > 100) lastBigSlowTickReport = tickStart;
      const snapshot = game.endless ? serializeEndless(game) : serializeGame(game, seedText);
      const counts = { ...slowCounts, worst: Math.round(slowCounts.worst), windowSecs: Math.round((tickStart - slowCounts.since) / 1000) };
      slowCounts.over25 = slowCounts.over50 = slowCounts.over100 = slowCounts.worst = 0;
      slowCounts.since = tickStart;
      const report = buildSlowTick({ ms: tickMs, clock: game.clock, botMs: game.botTickMs, planKeys: game.botPlanKeys, counts },
        { level: game.level, seed: game.seed, mode: crashMode(), snapshot }).catch(() => null);
      if (slowConsent === 'yes') report.then((r) => { if (r && reportCrash(r)) showReportToast('Automatic feedback sent'); });
      else queueCrashPrompt(report, 'The game stuttered');
    }
    stepEndless(game, STEP);
    if (game.status === 'play' && !view.menuOpen) stateHistory?.step(STEP, stateSnapshot);
    followStep(STEP);
    acc -= STEP;
    steps++;
  }
  if (game.daily && !splashOn && now - dailySavedAt >= 1000) { dailySavedAt = now; saveState(); }
  if (mp?.role === 'host' && !splashOn) {
    if (!mp.observer) game.truck.cameraLook = cameraLook(view);
    mp.host.broadcast(game);
  }
  const t1 = performance.now();
  checkTutorial();
  checkRecord();
  if (!splashOn && game.status === 'won' && !game.endless && recorded && !recordOpen && gallerySeen !== game) openCompletion();
  updateRoundDisplay();
  const st = input.state();
  if (waitingForInput && (gameplayInputSeen || hasGameplayInput(st))) {
    waitingForInput = false;
    gameplayInputSeen = false;
    acc = 0;
    last = now;
    applyPause();
  }
  const won = game.status === 'won'; // end-of-level screen: continuous sfx are cut (jingle and music go on)
  setCrashAlert(!mp?.observer && crashAlert(game) && !splashOn && !view.paused && !won);
  if (won || mp?.observer) setEngine(0, false, false, game.self, 0);
  else setEngine(game.fl.speed, st.up || st.down, game.fl.gear === 'R', game.self);
  // Render-only: the honk label reads raw input like the sound does. Writing game.horn here would eat the
  // simulation's rising edge on a 120 Hz frame that ran no step, losing the greeting (see honkers).
  view.localHorn = mp?.observer ? null : !!st.horn && !splashOn && !view.paused;
  setHorns(game.trucks.map((t, i) => {
    const own = !mp?.observer && i === game.self;
    return { id: t.id, on: !won && !t.gone && !splashOn && !view.paused && (own ? !!st.horn : !!t.horn), vol: own ? 1 : hearVol(t.fl.x, t.fl.y) };
  }));
  honkTrucks();
  repairBanner.pad(repairPadStack(game)); // pad empty / new stack: stale banner clears, before new completions show
  watchBots();
  view.repairBannerText = repairBanner.frame(now, repairBannerBlocked());
  botChatView.render(game.clock, { landscape: innerWidth > innerHeight, visible: botChatVisible({ enabled: botChatOn, splash: splashOn, paused: view.paused, gallery: view.gallery }) });
  watchFires();
  watchFlares();
  watchFireworks();
  const done = doneSet();
  const fresh = [...done].filter((z) => !doneZones.has(z));
  if (fresh.length) (!game.hard && fresh.some((z) => zoneWonky(game, z)) ? playWonky : playSuccess)();
  doneZones = done;
  if (game.hitCount !== hitCount) {
    if (game.hitCount > hitCount) {
      const h = game.hits?.[game.hits.length - 1];
      playBreak(h ? hearVol(h.x, h.y) : 1);
      if (!h || Math.hypot(h.x - game.fl.x, h.y - game.fl.y) < RUMBLE_HIT_DIST) rumble.pulse('damage', 0.9, 0.6, 0.3);
    }
    hitCount = game.hitCount;
  }
  let scrapeV = Math.max(game.scrape, (game.leanSkid || 0) * 1.2), scrapeVol = 1, slipV = game.slip || 0, slipVol = 1;
  for (let i = 0; i < game.trucks.length; i++) {
    const t = game.trucks[i];
    if (!mp?.observer && i === game.self) continue;
    if (t.gone) { setEngine(0, false, false, t.id, 0); otherH.delete(t.id); continue; }
    const vol = hearVol(t.fl.x, t.fl.y);
    if (t.H !== (otherH.get(t.id) ?? t.H)) playFork(t.H > otherH.get(t.id), vol);
    otherH.set(t.id, t.H);
    if (won) setEngine(0, false, false, t.id, 0);
    else setEngine(t.fl.speed, t.input?.up || t.input?.down, t.fl.gear === 'R', t.id, vol);
    if (t.bonks > (otherBonks.get(t.id) ?? t.bonks)) playBonk(t.bonkPower, vol);
    otherBonks.set(t.id, t.bonks);
    if ((t.slip || 0) * vol > slipV * slipVol) { slipV = t.slip; slipVol = vol; }
    const truckScrape = Math.max(t.scrape || 0, (t.leanSkid || 0) * 1.2);
    if (truckScrape * vol > scrapeV * scrapeVol) { scrapeV = truckScrape; scrapeVol = vol; }
  }
  setScrape(won ? 0 : scrapeV, scrapeVol);
  setSqueal(won ? 0 : slipV, slipVol);
  if (game.bonks !== bonkCount) {
    if (game.bonks > bonkCount) { const pw = game.bonkPower || 0.5; playBonk(game.bonkPower); rumble.pulse('bonk', 0.35 + 0.65 * pw, 0.3 + 0.5 * pw, 0.12 + 0.18 * pw); }
    bonkCount = game.bonks;
  }
  const vibrateOn = vibrateOpt.checked && lastTouch && st.motionSource !== 'gamepad' && !splashOn && !view.paused && !view.menuOpen
    && !won && !document.hidden && !localOpt.checked && !game.trucks[game.self]?.gone;
  const rumbleOn = rumbleOpt.checked && !splashOn && !view.paused && !view.menuOpen && !won && !document.hidden
    && !localOpt.checked && !game.trucks[game.self]?.gone && st.motionSource === 'gamepad';
  if (rumbleOn || vibrateOn) rumble.feedTruck(game);
  if (vibrateOn) rumble.frameVibrate(dtReal, true);
  else if (vibrateSupported()) rumble.frameVibrate(dtReal, false);
  if (!vibrateOn) rumble.frame(dtReal, standardPads()[0]?.gp ?? null, rumbleOn);
  if (game.status === 'won' && !game.endless) {
    if (galleryGame !== game) { galleryGame = game; startGallery(() => endPhotos(game)); }
  } else if (galleryGame) { galleryGame = null; stopGallery(); }
  document.body.classList.toggle('completion', !!view.gallery);
  if (shouldDraw(now, lastDraw, limitFrameRateOn)) {
    lastDraw = now;
    const t2 = performance.now();
    view.fullscreen = !!document.fullscreenElement || installedPwa();
    view.tutorialBottom = isTouch && view.height > view.width && !tutorialEl.classList.contains('hide')
      ? tutorialEl.getBoundingClientRect().bottom - canvas.getBoundingClientRect().top : 0;
    const restoreInterp = mp?.role !== 'guest' && !splashOn ? applyInterp(Math.min(1, acc / STEP)) : null;
    draw(ctx, game, view);
    drawResults(resultsCtx, game, view);
    restoreInterp?.();
    dodgePhoto();
    if (debug) {
      const t3 = performance.now();
      debug.frame(now, steps, t1 - t0, t3 - t2);
      if (debugOverlays.stats) debug.draw(ctx, game, view);
      debug.overhead(performance.now() - t3);
    }
  }
  scheduleFrame();
}
scheduleFrame();
