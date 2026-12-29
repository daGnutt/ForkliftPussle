// Web Audio: public-domain MIDI background songs (muteable) plus procedural sound effects. Browser only.
import { parseMidi } from './midi.js';

const MUTE_KEY = 'forklift-music-muted';

const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const MUSIC_VOL = 0.35;
const SFX_VOL = 0.5;
const TRACK_KEY = 'forklift-music-track';

let ctx = null, master = null, musicBus = null, sfxMix = null, sfxBus = null, engineBus = null, beepBus = null, botspeakBus = null;
const storage = typeof localStorage === 'undefined' ? null : localStorage;
let muted = storage?.getItem(MUTE_KEY) === '1'; // music is on until muted
const RANDOM_KEY = 'forklift-music-random';
let randomOn = storage?.getItem(RANDOM_KEY) !== '0';
let onTrackChange = null;
let timer = null, noiseBuf = null;
let trackIdx = 0, trackBus = null;
let pageHidden = false, audioStarted = false;
const engines = new Map(); // truck id -> engine voice
const beepers = new Map(); // truck id -> reversing beeper voice

// Volume sliders (0..1, saved as percent): master, music, engine (0.5 = the original loudness, so it can go twice as loud), beeps
// (reversing beep and proximity alert), botspeak and other sound effects. The mute-all and silenced switches override them.
const VOL_DEFAULTS = { master: 1, music: 1, engine: 0.5, beeps: 1, botspeak: 1, sfx: 1 };
const VOL_GAIN = { master: 1, music: 1, engine: 2, beeps: 1, botspeak: 1, sfx: 1 }; // slider 1 -> bus gain multiplier
const vols = { ...VOL_DEFAULTS };
// Old on/off options: an "off" setting becomes a volume of 0.
const OLD_OFF = { sfx: 'forklift-sfx-off', engine: 'forklift-engine-off', beeps: 'forklift-beep-off' };
for (const k of Object.keys(vols)) {
  const saved = storage?.getItem('forklift-vol-' + k) ?? null;
  if (saved !== null && saved !== '' && Number.isFinite(Number(saved))) vols[k] = Math.max(0, Math.min(1, Number(saved) / 100));
  else if (OLD_OFF[k] && storage?.getItem(OLD_OFF[k]) === '1') vols[k] = 0;
}
if (storage?.getItem(OLD_OFF.sfx) === '1' && storage.getItem('forklift-vol-sfx') === null) { // "Sound effects" off also muted the engine and beeps
  for (const k of ['engine', 'beeps']) if (storage.getItem('forklift-vol-' + k) === null) vols[k] = 0;
}
if (storage && storage.getItem('forklift-vol-botspeak') === null
    && (storage.getItem('forklift-vol-sfx') !== null || storage.getItem(OLD_OFF.sfx) === '1')) {
  vols.botspeak = vols.sfx;
  storage.setItem('forklift-vol-botspeak', String(Math.round(vols.botspeak * 100)));
}
const ALL_KEY = 'forklift-all-muted';
let allMuted = storage?.getItem(ALL_KEY) === '1';
const MASTER_VOL = 0.8;

function init() {
  if (ctx) return;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  ctx = new AC();
  master = ctx.createGain();
  master.gain.value = masterGain();
  master.connect(ctx.destination);

  musicBus = ctx.createGain();
  musicBus.gain.value = muted ? 0 : MUSIC_VOL * vols.music;
  sfxMix = ctx.createGain();
  sfxMix.gain.value = silenced ? 0 : SFX_VOL;
  sfxMix.connect(master);
  sfxBus = ctx.createGain();
  engineBus = ctx.createGain();
  beepBus = ctx.createGain();
  botspeakBus = ctx.createGain();
  for (const b of [sfxBus, engineBus, beepBus, botspeakBus]) b.connect(sfxMix);
  applyVolumes();

  // Music bus: cut low-mid mud, add a little presence, glue with a gentle compressor.
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 35;
  const mud = ctx.createBiquadFilter();
  mud.type = 'peaking';
  mud.frequency.value = 280;
  mud.Q.value = 0.9;
  mud.gain.value = -4;
  const air = ctx.createBiquadFilter();
  air.type = 'highshelf';
  air.frequency.value = 4500;
  air.gain.value = 3;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -20;
  comp.ratio.value = 3;
  comp.attack.value = 0.01;
  comp.release.value = 0.2;
  musicBus.connect(hp);
  hp.connect(mud);
  mud.connect(air);
  air.connect(comp);
  comp.connect(master);

  // Short, dark-but-clear feedback delay as a cheap reverb; lows are removed so it doesn't cloud the mix.
  const delay = ctx.createDelay(1);
  delay.delayTime.value = 0.3;
  const fb = ctx.createGain();
  fb.gain.value = 0.25;
  const send = ctx.createGain();
  send.gain.value = 0.5;
  const wetHp = ctx.createBiquadFilter();
  wetHp.type = 'highpass';
  wetHp.frequency.value = 400;
  const damp = ctx.createBiquadFilter();
  damp.type = 'lowpass';
  damp.frequency.value = 3200;
  air.connect(send);
  send.connect(delay);
  delay.connect(wetHp);
  wetHp.connect(damp);
  damp.connect(fb);
  fb.connect(delay);
  damp.connect(master);
  applyTrack();
}

function tone(dest, freq, t, dur, { type = 'sine', gain = 0.2, attack = 0.02, release = 0.2, cutoff = 0, cutoffEnd = 0, q = 0.7, hp = 0, decay = 0, detune = 0 } = {}) {
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (detune) o.detune.value = detune;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + attack);
  if (decay) {
    // Percussive body: exponential fall towards a quiet sustain, then a short release.
    g.gain.exponentialRampToValueAtTime(gain * 0.25, t + attack + decay);
    g.gain.setValueAtTime(gain * 0.25, t + Math.max(attack + decay, dur - release));
  } else {
    g.gain.setValueAtTime(gain, t + Math.max(attack, dur - release));
  }
  g.gain.linearRampToValueAtTime(0, t + dur);
  let out = o;
  if (cutoff) {
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.Q.value = q;
    f.frequency.setValueAtTime(cutoff, t);
    // Bright attack that mellows out, like a plucked or struck string.
    if (cutoffEnd) f.frequency.exponentialRampToValueAtTime(cutoffEnd, t + Math.min(dur, 0.4));
    out.connect(f);
    out = f;
  }
  if (hp) {
    const h = ctx.createBiquadFilter();
    h.type = 'highpass';
    h.frequency.value = hp;
    out.connect(h);
    out = h;
  }
  out.connect(g);
  g.connect(dest);
  o.start(t);
  o.stop(t + dur + 0.05);
  return o;
}

function noise(dest, t, dur, { gain = 0.1, cutoff = 7000, type = 'highpass' } = {}) {
  if (!noiseBuf) {
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = cutoff;
  const g = ctx.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  src.connect(f);
  f.connect(g);
  g.connect(dest);
  src.start(t);
  src.stop(t + dur + 0.02);
}

// Public-domain / Creative Commons MIDI songs (sources in assets/midi/CREDITS.md).
const TRACKS = [
  { id: 'polka-pallet', name: 'Polka: Pallet Polka', midi: 'assets/midi/happy-polka.mid' },
  { id: 'country-lasso', name: 'Country: Lasso Lady Lifts', midi: 'assets/midi/lasso-lady.mid' },
  { id: 'classical-elise', name: 'Classical: Für Forklift', midi: 'assets/midi/fur-elise.mid' },
  { id: 'classical-turca', name: 'Classical: Rondo alla Turbo', midi: 'assets/midi/rondo-alla-turca.mid' },
  { id: 'waltz-dead-pallets', name: 'Gothic Waltz: Dance of the Dead Pallets', midi: 'assets/midi/death-waltz.mid' },
  { id: 'industrial-gears', name: 'Industrial Metal: Gears of Grind', midi: 'assets/midi/gears.mid' },
  { id: 'metal-math', name: 'Math Metal: Pallet Algebra', midi: 'assets/midi/math-metal.mid' },
  { id: 'techno-trance', name: 'Techno: Trance of the Pallet Gods', midi: 'assets/midi/gods-of-trance.mid' },
  { id: 'synthwave-neon', name: 'Synthwave: Neon Warehouse', midi: 'assets/midi/vaporwave.mid' },
  { id: 'rock-arena', name: 'Arena Rock: Stadium Forklift', midi: 'assets/midi/arena-rock.mid' },
];

const songs = new Map(); // url -> parsed song, or 'loading'
let song = null, songStart = 0, songIdx = 0;

function loadSong(tr) {
  const got = songs.get(tr.midi);
  if (got && got !== 'loading') return got;
  if (!got) {
    songs.set(tr.midi, 'loading');
    fetch(tr.midi).then((r) => r.arrayBuffer()).then((b) => {
      songs.set(tr.midi, parseMidi(b));
      if (ctx) tick();
    }).catch(() => songs.delete(tr.midi));
  }
  return null;
}

// Plays notes of the current MIDI track with a soft piano-ish voice, looping at the end.
function midiTick() {
  const tr = TRACKS[trackIdx];
  if (!song) {
    song = loadSong(tr);
    if (!song) return;
    songStart = ctx.currentTime + 0.1;
    songIdx = 0;
  }
  const horizon = ctx.currentTime + 1.5; // look-ahead long enough for throttled timers in background tabs
  for (;;) {
    if (songIdx >= song.notes.length) {
      const end = songStart + song.duration + 1.5;
      if (end > horizon) return;
      if (randomOn && TRACKS.length > 1) { nextRandomTrack(); return; }
      songStart = end;
      songIdx = 0;
    }
    const n = song.notes[songIdx];
    const t = songStart + n.t;
    if (t >= horizon) return;
    songIdx++;
    if (t < ctx.currentTime) continue;
    voice(n, t);
  }
}

// Tiny General MIDI-ish synth: drums from noise/sine, guitars as filtered saws, bass, leads, piano-like default.
// Voices avoid long sustains and keep lows to the bass/kick so the mix stays clear.
function voice(n, t) {
  const v = n.vel / 127;
  const g = 0.14 * (0.4 + 0.6 * v);
  if (n.drum) {
    const k = n.note;
    if (k === 35 || k === 36) {
      const o = ctx.createOscillator(), e = ctx.createGain();
      o.frequency.setValueAtTime(160, t);
      o.frequency.exponentialRampToValueAtTime(48, t + 0.09);
      e.gain.setValueAtTime(g * 2, t);
      e.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      o.connect(e);
      e.connect(trackBus);
      o.start(t);
      o.stop(t + 0.2);
      noise(trackBus, t, 0.015, { gain: g * 0.8, cutoff: 3000 }); // beater click
    } else if (k === 38 || k === 40) {
      noise(trackBus, t, 0.16, { gain: g * 1.1, cutoff: 2500, type: 'highpass' });
      tone(trackBus, 190, t, 0.1, { type: 'triangle', gain: g * 0.9, attack: 0.001, release: 0.09 });
    } else if (k === 37 || k === 39) {
      noise(trackBus, t, 0.08, { gain: g * 1.1, cutoff: 2000, type: 'bandpass' });
    } else if (k === 42 || k === 44) {
      noise(trackBus, t, 0.035, { gain: g * 0.5, cutoff: 8000 });
    } else if (k === 46 || k === 49 || k === 51 || k === 57 || k === 59) {
      noise(trackBus, t, 0.25, { gain: g * 0.4, cutoff: 7000 });
    } else if (k >= 41 && k <= 50) {
      tone(trackBus, mtof(40 + (k - 41) * 2.5), t, 0.18, { type: 'sine', gain: g * 1.3, attack: 0.002, release: 0.15 });
    } else {
      noise(trackBus, t, 0.05, { gain: g * 0.5, cutoff: 5000 });
    }
    return;
  }
  const dur = Math.min(Math.max(n.dur, 0.12), 2.5);
  const f = mtof(n.note);
  const p = n.prog;
  const bright = 1.5 + 2.5 * v; // harder notes are brighter
  if (p >= 24 && p <= 31) { // guitars: two detuned saws, lows removed
    const dist = p >= 29;
    const cut = Math.min(f * (dist ? 8 : 6), 7000);
    for (const d of [-7, 7]) {
      tone(trackBus, f, t, dur + 0.08, { type: 'sawtooth', gain: g * (dist ? 0.4 : 0.32), attack: 0.004, release: 0.08, cutoff: cut, cutoffEnd: cut * 0.5, q: dist ? 2 : 1, hp: 110, detune: d, decay: dist ? 0 : 0.35 });
    }
  } else if (p >= 32 && p <= 39) { // bass: saw body for definition plus a sine sub
    tone(trackBus, f, t, dur + 0.04, { type: 'sawtooth', gain: g * 0.55, attack: 0.004, release: 0.06, cutoff: Math.max(f * 5, 500), cutoffEnd: Math.max(f * 2.5, 300), q: 2, decay: 0.25 });
    tone(trackBus, f, t, dur + 0.04, { type: 'sine', gain: g * 0.9, attack: 0.004, release: 0.06 });
  } else if (p >= 80 && p <= 103) { // synth leads/pads
    for (const d of [-6, 6]) {
      tone(trackBus, f, t, dur + 0.05, { type: 'sawtooth', gain: g * 0.22, attack: 0.006, release: 0.1, cutoff: Math.min(f * 7, 7000), q: 1.2, hp: 150, detune: d });
    }
  } else if (p >= 48 && p <= 55) { // strings/ensemble
    for (const d of [-8, 8]) {
      tone(trackBus, f, t, dur + 0.2, { type: 'sawtooth', gain: g * 0.2, attack: 0.07, release: 0.2, cutoff: Math.min(f * 5, 5000), hp: 140, detune: d });
    }
  } else { // piano-ish: bright struck attack that decays quickly, short release
    const cut = Math.min(f * bright * 2, 9000);
    tone(trackBus, f, t, Math.min(dur + 0.15, 1.6), { type: 'sawtooth', gain: g * 0.55, attack: 0.002, release: 0.12, cutoff: cut, cutoffEnd: Math.max(f * 1.5, 500), decay: 0.3, hp: f < 200 ? 0 : 120 });
    tone(trackBus, f, t, Math.min(dur + 0.1, 1.2), { type: 'triangle', gain: g * 0.5, attack: 0.002, release: 0.1, decay: 0.25 });
    tone(trackBus, f * 2, t, 0.25, { type: 'sine', gain: g * 0.25, attack: 0.001, release: 0.2 });
  }
}

export const MUSIC_TRACKS = TRACKS.map(({ id, name }) => ({ id, name }));

function applyTrack() {
  song = null;
  if (!ctx) return;
  const old = trackBus;
  if (old) {
    old.gain.setTargetAtTime(0, ctx.currentTime, 0.08);
    setTimeout(() => old.disconnect(), 1500);
  }
  trackBus = ctx.createGain();
  trackBus.connect(musicBus);
}

{
  const saved = TRACKS.findIndex((t) => t.id === storage?.getItem(TRACK_KEY));
  trackIdx = Math.max(0, saved);
  if (randomOn) trackIdx = Math.floor(Math.random() * TRACKS.length);
}

// Switches to a different random song (after one finishes while random music is on).
function nextRandomTrack() {
  trackIdx = (trackIdx + 1 + Math.floor(Math.random() * (TRACKS.length - 1))) % TRACKS.length;
  applyTrack();
  if (onTrackChange) onTrackChange(TRACKS[trackIdx].id);
}
export function isMusicRandom() { return randomOn; }
export function setMusicRandom(on) {
  randomOn = !!on;
  localStorage.setItem(RANDOM_KEY, randomOn ? '1' : '0');
}
export function setTrackListener(fn) { onTrackChange = fn; }

export function getMusicTrack() { return TRACKS[trackIdx].id; }
export function setMusicTrack(id) {
  const i = TRACKS.findIndex((t) => t.id === id);
  if (i < 0 || i === trackIdx) return;
  trackIdx = i;
  localStorage.setItem(TRACK_KEY, id);
  applyTrack();
  if (ctx) tick();
}

function tick() {
  if (ctx && !pageHidden) midiTick();
}

function startScheduler() {
  if (!timer && !pageHidden) {
    tick();
    timer = setInterval(tick, 100);
  }
}

function resumeAudio() {
  if (!ctx || !audioStarted || pageHidden) return;
  if (ctx.state === 'suspended') {
    // A browser may block an automatic resume; the next user gesture calls startAudio again.
    ctx.resume().then(startScheduler, () => {});
  } else {
    startScheduler();
  }
}

// Call from a user gesture (browsers block audio before the first key press).
export function startAudio() {
  init();
  if (!ctx) return;
  audioStarted = true;
  resumeAudio();
}

// Mute sound effects during a pause; the music keeps playing.
let silenced = false;
const masterGain = () => (allMuted ? 0 : MASTER_VOL * vols.master);
function applyVolumes() {
  if (!ctx) return;
  const t = ctx.currentTime;
  master.gain.setTargetAtTime(masterGain(), t, 0.03);
  if (!muted) musicBus.gain.setTargetAtTime(MUSIC_VOL * vols.music, t, 0.05);
  sfxBus.gain.setTargetAtTime(vols.sfx, t, 0.03);
  botspeakBus.gain.setTargetAtTime(vols.botspeak, t, 0.03);
  engineBus.gain.setTargetAtTime(vols.engine * VOL_GAIN.engine, t, 0.03);
  beepBus.gain.setTargetAtTime(vols.beeps, t, 0.03);
}
export function setSilenced(s) {
  const wasSilenced = silenced;
  silenced = !!s;
  if (ctx) {
    sfxMix.gain.setTargetAtTime(silenced ? 0 : SFX_VOL, ctx.currentTime, 0.02);
    if (silenced && !wasSilenced) stopContinuousEffects();
  }
}

export function setPageHidden(hidden) {
  hidden = !!hidden;
  if (hidden === pageHidden) return;
  pageHidden = hidden;
  if (pageHidden) {
    if (timer) clearInterval(timer);
    timer = null;
    if (ctx && ctx.state !== 'suspended') {
      ctx.suspend().catch((err) => console.error('Unable to suspend audio context', err));
    }
  } else {
    resumeAudio();
  }
}

// Volume sliders: `name` is master / music / engine / beeps / botspeak / sfx, `v` 0..1 (0 = muted).
export function getVolume(name) { return vols[name]; }
export function setVolume(name, v) {
  if (!(name in vols)) return;
  vols[name] = Math.max(0, Math.min(1, v));
  localStorage.setItem('forklift-vol-' + name, String(Math.round(vols[name] * 100)));
  applyVolumes();
  if (name === 'master' && vols.master === 0) stopContinuousEffects();
}

export function isAllMuted() { return allMuted; }
export function setAllMuted(m) {
  allMuted = m;
  localStorage.setItem(ALL_KEY, m ? '1' : '0');
  applyVolumes();
  if (m) stopContinuousEffects();
}

export function isMusicMuted() { return muted; }

export function setMusicMuted(m) {
  if (m !== muted) toggleMusic();
}

function toggleMusic() {
  startAudio();
  muted = !muted;
  localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
  if (ctx) musicBus.gain.setTargetAtTime(muted ? 0 : MUSIC_VOL * vols.music, ctx.currentTime, 0.15);
  return muted;
}

// Soft hydraulic hum with a little fluid hiss, sweeping up (raise) or down (lower).
export function playFork(up, vol = 1) {
  if (!ctx || ctx.state !== 'running' || vol <= 0) return;
  const t = ctx.currentTime, dur = 0.34;
  const o = tone(sfxBus, 1, t, dur, { type: 'triangle', gain: 0.1 * vol, attack: 0.06, release: 0.14, cutoff: 700 });
  o.frequency.cancelScheduledValues(t);
  o.frequency.setValueAtTime(up ? 110 : 190, t);
  o.frequency.linearRampToValueAtTime(up ? 190 : 110, t + dur);
  noise(sfxBus, t, dur, { gain: 0.05 * vol, cutoff: 1800, type: 'bandpass' });
}

// Descending buzz when the forks are refused a move through a box.
export function playBlocked() {
  if (!ctx || ctx.state !== 'running') return;
  const t = ctx.currentTime, dur = 0.35;
  const o = tone(sfxBus, 1, t, dur, { type: 'triangle', gain: 0.16, attack: 0.01, release: 0.12, cutoff: 600 });
  o.frequency.cancelScheduledValues(t);
  o.frequency.setValueAtTime(200, t);
  o.frequency.exponentialRampToValueAtTime(80, t + dur);
}

// Splintering crack of a damaged box: noise burst plus a few woody clicks.
export function playBreak(vol = 1) {
  if (!ctx || ctx.state !== 'running' || vol <= 0) return;
  const t = ctx.currentTime;
  noise(sfxBus, t, 0.18, { gain: 0.22 * vol, cutoff: 1400, type: 'bandpass' });
  for (let i = 0; i < 3; i++) {
    const o = tone(sfxBus, 1, t + i * 0.035, 0.08, { type: 'triangle', gain: 0.14 * vol, attack: 0.002, release: 0.05, cutoff: 1500 });
    o.frequency.cancelScheduledValues(t);
    o.frequency.setValueAtTime(260 - i * 50, t + i * 0.035);
    o.frequency.exponentialRampToValueAtTime(60, t + i * 0.035 + 0.08);
  }
}

// Cartoon "pop" of a forklift appearing or vanishing: a short rising-then-falling blip with a puff of air.
export function playPop(vol = 1) {
  if (!ctx || ctx.state !== 'running' || vol <= 0) return;
  const t = ctx.currentTime;
  const o = tone(sfxBus, 1, t, 0.12, { type: 'sine', gain: 0.3 * vol, attack: 0.002, release: 0.08, cutoff: 2500 });
  o.frequency.cancelScheduledValues(t);
  o.frequency.setValueAtTime(220, t);
  o.frequency.exponentialRampToValueAtTime(900, t + 0.03);
  o.frequency.exponentialRampToValueAtTime(120, t + 0.12);
  noise(sfxBus, t, 0.1, { gain: 0.12 * vol, cutoff: 3000, type: 'highpass' });
}

// Laser gun burning a cone: a rising charge-up zap that dives into a 0.5 s sizzling beam with a crackle.
export function playLaser(vol = 1) {
  if (!ctx || ctx.state !== 'running' || vol <= 0) return;
  const t = ctx.currentTime;
  const o = tone(sfxBus, 1, t, 0.55, { type: 'sawtooth', gain: 0.12 * vol, attack: 0.01, release: 0.12, cutoff: 3500 });
  o.frequency.cancelScheduledValues(t);
  o.frequency.setValueAtTime(300, t);
  o.frequency.exponentialRampToValueAtTime(1900, t + 0.06);
  o.frequency.exponentialRampToValueAtTime(700, t + 0.5);
  const w = tone(sfxBus, 1, t, 0.55, { type: 'square', gain: 0.05 * vol, attack: 0.01, release: 0.12, cutoff: 5000 });
  w.frequency.cancelScheduledValues(t);
  w.frequency.setValueAtTime(150, t);
  w.frequency.exponentialRampToValueAtTime(950, t + 0.06);
  w.frequency.linearRampToValueAtTime(350 , t + 0.5);
  noise(sfxBus, t + 0.05, 0.5, { gain: 0.1 * vol, cutoff: 4500, type: 'bandpass' });
}

// Distress flare from a fleeing bot: a pop and a rising whistle. Launches
// are spaced by the bot's travel, so each event is a single flare.
export function playFlare(vol = 1, count = 1) {
  if (!ctx || ctx.state !== 'running' || vol <= 0) return;
  const t = ctx.currentTime, n = Math.max(1, Math.min(7, count));
  for (let i = 0; i < n; i++) {
    const at = t + i * 0.07;
    noise(sfxBus, at, 0.08, { gain: 0.16 * vol, cutoff: 1800, type: 'bandpass' });
    const o = tone(sfxBus, 1, at, 0.4, { type: 'sine', gain: 0.09 * vol, attack: 0.01, release: 0.18, cutoff: 6000 });
    o.frequency.cancelScheduledValues(at);
    o.frequency.setValueAtTime(900 + i * 60, at);
    o.frequency.exponentialRampToValueAtTime(2400 + i * 120, at + 0.32);
  }
}

// Tape-post firework: a soft launch whistle, then the burst pop half a
// second later. Ten launches a second overlap, so gains stay modest.
export function playFirework(vol = 1) {
  if (!ctx || ctx.state !== 'running' || vol <= 0) return;
  const t = ctx.currentTime;
  noise(sfxBus, t, 0.07, { gain: 0.08 * vol, cutoff: 2200, type: 'bandpass' });
  const o = tone(sfxBus, 1, t, 0.45, { type: 'sine', gain: 0.045 * vol, attack: 0.01, release: 0.2, cutoff: 6000 });
  o.frequency.cancelScheduledValues(t);
  o.frequency.setValueAtTime(1100, t);
  o.frequency.exponentialRampToValueAtTime(2600, t + 0.4);
  noise(sfxBus, t + 0.55, 0.22, { gain: 0.16 * vol, cutoff: 1600, type: 'bandpass' });
  const thump = tone(sfxBus, 1, t + 0.55, 0.25, { type: 'sine', gain: 0.22 * vol, attack: 0.003, release: 0.18 });
  thump.frequency.cancelScheduledValues(t + 0.55);
  thump.frequency.setValueAtTime(140, t + 0.55);
  thump.frequency.exponentialRampToValueAtTime(50, t + 0.75);
}

// Dull thud of hitting a wall head-on; power 0..1.
export function playBonk(power = 0.5, vol = 1) {
  if (!ctx || ctx.state !== 'running' || vol <= 0) return;
  const t = ctx.currentTime, k = (0.5 + power) * vol;
  const o = tone(sfxBus, 1, t, 0.22, { type: 'sine', gain: 0.7 * k, attack: 0.003, release: 0.15 });
  o.frequency.cancelScheduledValues(t);
  o.frequency.setValueAtTime(150, t);
  o.frequency.exponentialRampToValueAtTime(45, t + 0.18);
  noise(sfxBus, t, 0.06, { gain: 0.45 * k, cutoff: 900, type: 'lowpass' });
}

// Metal scraping along a wall: gritty filtered noise whose level and pitch follow the sliding speed (0 = silent).
let scrapeNode = null;
export function setScrape(speed, vol = 1) {
  if (!ctx || ctx.state !== 'running' || silenced) return;
  const t = ctx.currentTime;
  if (speed <= 0) {
    if (scrapeNode) { scrapeNode.g.gain.setTargetAtTime(0, t, 0.04); scrapeNode.src.stop(t + 0.15); scrapeNode = null; }
    return;
  }
  if (!scrapeNode) {
    if (!noiseBuf) noise(sfxBus, ctx.currentTime, 0.01, { gain: 0 });
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 1;
    const g = ctx.createGain();
    g.gain.value = 0;
    src.connect(f);
    f.connect(g);
    g.connect(sfxBus);
    src.start();
    scrapeNode = { src, f, g };
  }
  const v = Math.min(1, speed / 4);
  scrapeNode.f.frequency.setTargetAtTime(900 + v * 1300, t, 0.05);
  scrapeNode.g.gain.setTargetAtTime(speed > 0 ? (0.05 + v * 0.12) * vol : 0, t, 0.04);
}

// Tyre squeal while the wheels spin (same condition as the tyre smoke): a thin, wobbling screech. slip 0 = silent.
let squealNode = null;
export function setSqueal(slip, vol = 1) {
  if (!ctx || ctx.state !== 'running' || silenced) return;
  const t = ctx.currentTime;
  if (slip <= 0.05) {
    if (squealNode) {
      squealNode.g.gain.setTargetAtTime(0, t, 0.05);
      squealNode.src.stop(t + 0.2);
      squealNode.o.stop(t + 0.2);
      squealNode.lfo.stop(t + 0.2);
      squealNode = null;
    }
    return;
  }
  if (!squealNode) {
    if (!noiseBuf) noise(sfxBus, ctx.currentTime, 0.01, { gain: 0 });
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 9;
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    const og = ctx.createGain();
    og.gain.value = 0.25;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 9;
    const lg = ctx.createGain();
    lg.gain.value = 60;
    lfo.connect(lg);
    lg.connect(o.frequency);
    const g = ctx.createGain();
    g.gain.value = 0;
    src.connect(f);
    o.connect(og);
    og.connect(f);
    f.connect(g);
    g.connect(sfxBus);
    src.start();
    o.start();
    lfo.start();
    squealNode = { src, f, o, lfo, g };
  }
  squealNode.f.frequency.setTargetAtTime(1500 + slip * 700, t, 0.05);
  squealNode.o.frequency.setTargetAtTime(700 + slip * 300, t, 0.05);
  squealNode.g.gain.setTargetAtTime(slip > 0.05 ? (0.08 + slip * 0.14) * vol : 0, t, 0.05);
}

// Cheerful rising arpeggio when a zone is filled.
export function playSuccess() {
  if (!ctx || ctx.state !== 'running') return;
  const t = ctx.currentTime;
  [72, 76, 79, 84].forEach((m, i) => {
    tone(sfxBus, mtof(m), t + i * 0.09, 0.5, { type: 'sine', gain: 0.14, attack: 0.008, release: 0.4 });
    tone(sfxBus, mtof(m) * 2, t + i * 0.09, 0.35, { type: 'sine', gain: 0.04, attack: 0.005, release: 0.3 });
  });
}

export function playSorterCall(vol = 1) {
  if (!ctx || ctx.state !== 'running') return;
  const t = ctx.currentTime;
  [76, 83].forEach((m, i) => {
    tone(sfxBus, mtof(m), t + i * 0.09, 0.2, { type: 'sine', gain: 0.1 * vol, attack: 0.008, release: 0.14 });
  });
}

// The success arpeggio, but off: flat, out-of-tune notes that sag in pitch and drag a little.
export function playWonky() {
  if (!ctx || ctx.state !== 'running') return;
  const t = ctx.currentTime;
  [71.6, 74.7, 78.3, 82.6].forEach((m, i) => {
    const at = t + i * 0.11 + (i % 2) * 0.02;
    for (const [mult, gain, dur] of [[1, 0.14, 0.5], [2.03, 0.05, 0.35]]) {
      const f = mtof(m) * mult;
      const o = tone(sfxBus, f, at, dur, { type: 'sine', gain, attack: 0.008, release: 0.4 });
      o.frequency.exponentialRampToValueAtTime(f * 0.94, at + dur);
    }
  });
}

// Droidspeak (R2-D2 style): a string of short chirps and whistles with fast pitch glides, vibrato and a nasal band-pass. `mood` shapes the
// contour: 'hello' (bright, rising), 'bye' (falling), 'scan' (a rapid rising trill), 'perfect' (happy warble up), 'warn' (worried, falling and wobbly),
// 'alarm' (short, frantic squeaks), 'mumble' (a few low chirps). Voices have their own timbre, rhythm and interval vocabulary.
const DROID_MOODS = {
  hello: { n: [4, 6], dur: [0.05, 0.11], lo: 700, hi: 2400, bias: 0.35 },
  bye: { n: [3, 5], dur: [0.06, 0.12], lo: 600, hi: 2000, bias: -0.4 },
  perfect: { n: [5, 7], dur: [0.05, 0.1], lo: 900, hi: 2800, bias: 0.6 },
  warn: { n: [3, 4], dur: [0.12, 0.2], lo: 500, hi: 1700, bias: -0.7 },
  alarm: { n: [6, 9], dur: [0.035, 0.07], lo: 1400, hi: 3200, bias: 0 },
  mumble: { n: [2, 3], dur: [0.06, 0.1], lo: 500, hi: 1100, bias: 0 },
  curious: { n: [3, 5], dur: [0.08, 0.15], lo: 650, hi: 2000, bias: 0.25 },
};
const DROID_VOICES = {
  cleaner: { pitch: 0.8, type: 'triangle', tempo: 1.15, rhythm: [1, 0.6, 0.6], notes: [1, 0.8, 1.2], vibrato: 18, depth: 0.035 },
  inspector: { pitch: 1.25, type: 'sine', tempo: 0.9, rhythm: [1, 1, 1.5], notes: [1, 1.25, 1.5], vibrato: 30, depth: 0.02 },
  cone: { pitch: 0.65, type: 'square', tempo: 1.35, rhythm: [0.6, 0.6, 1.8], notes: [1, 1.5, 1], vibrato: 12, depth: 0.055 },
  fix: { pitch: 0.9, type: 'sine', tempo: 1.0, rhythm: [1, 0.5, 1, 1.5], notes: [1, 1.33, 1.5, 1.2], vibrato: 22, depth: 0.03 },
  tape: { pitch: 1.05, type: 'sawtooth', tempo: 0.7, rhythm: [0.5, 1.5, 0.5, 1.5], notes: [1, 1.12, 0.89, 1.33], vibrato: 38, depth: 0.015 },
  sorter: { pitch: 0.95, type: 'triangle', tempo: 0.85, rhythm: [1, 0.5, 0.5, 1], notes: [1, 1.2, 1, 1.33], vibrato: 20, depth: 0.03 },
};
const rand = (a, b) => a + Math.random() * (b - a);
function droidChirp(t, dur, f0, f1, gain, wobble, voice) {
  const o = tone(botspeakBus, f0, t, dur, { type: voice.type, gain, attack: 0.006, release: Math.min(0.05, dur * 0.4), cutoff: 4200 });
  o.frequency.cancelScheduledValues(t);
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(f1, t + dur * 0.85);
  // Vibrato.
  const lfo = ctx.createOscillator(), depth = ctx.createGain();
  lfo.frequency.value = voice.vibrato * (wobble ? 0.5 : 1);
  depth.gain.value = (f0 + f1) / 2 * voice.depth * (wobble ? 2 : 1);
  lfo.connect(depth); depth.connect(o.frequency);
  lfo.start(t); lfo.stop(t + dur + 0.05);
}
// Botspeak loudness by distance (tiles) from the local truck: full within 2 tiles, then a
// 1/(1+((d-2)/5)^1.5) falloff — about 0.68 at 5 tiles, 0.43 at 8, 0.26 at 12, 0.13 at 20,
// 0.07 at 30 — so a bot across the map is a faint murmur, not a conversation. Local
// multiplayer has several listeners on one screen and no single ear, so no distance at all.
export function botSpeechVolume(distance, localMultiplayer = false) {
  if (localMultiplayer) return 1;
  const d = Math.max(0, distance || 0);
  return d <= 2 ? 1 : 1 / (1 + Math.pow((d - 2) / 5, 1.5));
}

export function playDroid(mood = 'hello', vol = 1, name = 'inspector', boosted = false) {
  if (!ctx || ctx.state !== 'running' || silenced || vol <= 0) return;
  const baseVoice = typeof name === 'number' ? { ...DROID_VOICES.inspector, pitch: name } : DROID_VOICES[name] || DROID_VOICES.inspector;
  // Horn morale boost: pitch x1.3, tempo x1.5 (durations scale with tempo, so divide).
  const voice = boosted ? { ...baseVoice, pitch: baseVoice.pitch * 1.3, tempo: baseVoice.tempo / 1.5 } : baseVoice;
  const pitch = voice.pitch;
  let t = ctx.currentTime;
  const gain = 0.1 * vol;
  if (mood === 'scan') {
    // Rapid "beedeedeedee" trill that climbs over the length of the scan.
    for (let i = 0; i < 24; i++) {
      const f = pitch * (900 + i * 55 + (i % 2 ? 260 : 0));
      droidChirp(t, 0.055 * voice.tempo, f, f * (i % 2 ? 0.92 : 1.08), gain * 0.8, false, voice);
      t += 0.075 * voice.tempo;
    }
    droidChirp(t, 0.18 * voice.tempo, pitch * 2300, pitch * 3000, gain, false, voice);
    return;
  }
  const m = DROID_MOODS[mood] ?? DROID_MOODS.hello;
  const n = Math.round(rand(m.n[0], m.n[1]));
  let f = pitch * rand(m.lo, m.hi) * (m.bias > 0 ? 0.6 : m.bias < 0 ? 1 : 0.9);
  for (let i = 0; i < n; i++) {
    const rhythm = voice.rhythm[i % voice.rhythm.length];
    const dur = rand(m.dur[0], m.dur[1]) * voice.tempo * rhythm;
    // Step the pitch with the mood's bias, jumping about randomly now and then.
    let next = f * voice.notes[i % voice.notes.length] * Math.pow(2, m.bias * rand(0.2, 0.9) + (Math.random() < 0.35 ? rand(-1, 1) : 0));
    next = Math.max(pitch * m.lo * 0.7, Math.min(pitch * m.hi * 1.2, next));
    droidChirp(t, dur, f, next, gain, mood === 'warn', voice);
    t += dur + voice.tempo * rhythm * (Math.random() < 0.25 ? rand(0.06, 0.12) : rand(0.01, 0.04));
    f = next * (Math.random() < 0.3 ? rand(0.8, 1.25) : 1);
  }
}

// Electric motor: a low, soft hum (triangle + sub sine) whose pitch and level follow the forklift speed.
function startEngine() {
  const o = ctx.createOscillator();
  const o2 = ctx.createOscillator();
  const f = ctx.createBiquadFilter();
  const g = ctx.createGain();
  o.type = 'triangle';
  o2.type = 'sine';
  f.type = 'lowpass';
  f.frequency.value = 350;
  f.Q.value = 0.5;
  g.gain.value = 0;
  o.connect(f);
  o2.connect(f);
  f.connect(g);
  g.connect(engineBus);
  o.start();
  o2.start();
  return { o, o2, f, g };
}

// Call every frame per truck. speed in tiles/s (signed); throttle: a drive key is held; id: truck id (each has its own
// slightly different pitch); vol 0..1 scales the hum and the reversing beeper (by distance for other trucks).
export function setEngine(speed, throttle, reversing = false, id = 0, vol = 1) {
  if (!ctx || ctx.state !== 'running' || silenced) return;
  if (vol <= 0) {
    const engine = engines.get(id);
    if (engine) { engine.o.stop(); engine.o2.stop(); engines.delete(id); }
    const beeper = beepers.get(id);
    if (beeper) { beeper.o.stop(); beepers.delete(id); }
    return;
  }
  const t = ctx.currentTime;
  let engine = engines.get(id);
  if (!engine) {
    if (vol <= 0) return;
    engine = startEngine();
    engines.set(id, engine);
  }
  setBeeper(reversing, t, id, vol);
  const v = Math.min(1, Math.abs(speed) / 4);
  const pitch = (55 + v * 80 + (throttle ? 6 : 0)) * (1 + 0.04 * id);
  engine.o.frequency.setTargetAtTime(pitch, t, 0.15);
  engine.o2.frequency.setTargetAtTime(pitch * 0.5, t, 0.15);
  engine.f.frequency.setTargetAtTime(250 + v * 350, t, 0.15);
  engine.g.gain.setTargetAtTime((v < 0.02 && !throttle ? 0.008 : 0.02 + v * 0.05) * vol, t, 0.15);
}

// Horns: one voice per truck (two detuned saws), held for as long as the truck's horn key is down.
// Each truck has its own pitch so a party can tell them apart. `list` = [{ id, on, vol }] (vol 0..1, e.g. by distance).
const horns = new Map();
const hornFreq = (id) => 196 * 1.06 ** id;
export function setHorns(list) {
  if (!ctx || ctx.state !== 'running' || silenced) return;
  const t = ctx.currentTime;
  for (const { id, on, vol = 1 } of list) {
    let h = horns.get(id);
    if (!on) {
      if (h) {
        h.g.gain.setTargetAtTime(0, t, 0.02);
        for (const o of h.os) o.stop(t + 0.1);
        horns.delete(id);
      }
      continue;
    }
    if (!h) {
      const f = ctx.createBiquadFilter();
      const g = ctx.createGain();
      f.type = 'lowpass';
      f.frequency.value = 1400;
      g.gain.value = 0;
      f.connect(g);
      g.connect(sfxBus);
      const os = [1, 1.26].map((m) => {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = hornFreq(id) * m;
        o.connect(f);
        o.start();
        return o;
      });
      h = { os, g };
      horns.set(id, h);
    }
    h.g.gain.setTargetAtTime(0.07 * vol, t, 0.02);
  }
}

// A delivery truck's horn: `n` short two-tone blasts (lower than the forklifts' horns); vol 0..1.
export function playTruckHonk(n = 1, vol = 1) {
  if (!ctx || ctx.state !== 'running' || vol <= 0) return;
  const t = ctx.currentTime;
  for (let i = 0; i < n; i++) for (const f of [118, 148]) tone(sfxBus, f, t + i * 0.34, 0.26, { type: 'sawtooth', gain: 0.07 * vol, attack: 0.02, release: 0.06, cutoff: 1100 });
}

// An impatient incoming-truck driver: one long blast of `dur` seconds.
export function playImpatientHonk(dur = 0.5, vol = 1) {
  if (!ctx || ctx.state !== 'running' || vol <= 0) return;
  const t = ctx.currentTime;
  for (const f of [118, 148]) tone(sfxBus, f, t, dur, { type: 'sawtooth', gain: 0.07 * vol, attack: 0.02, release: 0.06, cutoff: 1100 });
}

// Proximity alert: fast double beep (1500 Hz) while the carried stack is about to hit another stack.
let alertAt = 0;
export function setCrashAlert(on) {
  if (!on || !ctx || ctx.state !== 'running') return;
  const t = ctx.currentTime;
  if (t < alertAt) return;
  alertAt = t + 0.3;
  for (const dt of [0, 0.1]) tone(beepBus, 1500, t + dt, 0.07, { type: 'square', gain: 0.05, attack: 0.005, release: 0.03, cutoff: 3000 });
}

// Reversing warning: 880 Hz soft sine beep, 0.4 s on / 0.4 s off while backing up.
function setBeeper(reversing, t, id, vol) {
  let beeper = beepers.get(id);
  if (!reversing) {
    if (beeper) { beeper.g.gain.setTargetAtTime(0, t, 0.01); beeper.o.stop(t + 0.05); beepers.delete(id); }
    return;
  }
  if (!beeper) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.value = 880;
    g.gain.value = 0;
    o.connect(g);
    g.connect(beepBus);
    o.start();
    beeper = { o, g };
    beepers.set(id, beeper);
  }
  const on = t % 0.8 < 0.4;
  beeper.g.gain.setTargetAtTime(on ? 0.035 * vol : 0, t, 0.01);
}

function stopContinuousEffects() {
  for (const { o, o2 } of engines.values()) { o.stop(); o2.stop(); }
  engines.clear();
  for (const { o } of beepers.values()) o.stop();
  beepers.clear();
  for (const { os } of horns.values()) for (const o of os) o.stop();
  horns.clear();
  scrapeNode?.src.stop();
  scrapeNode = null;
  squealNode?.src.stop();
  squealNode?.o.stop();
  squealNode?.lfo.stop();
  squealNode = null;
}
