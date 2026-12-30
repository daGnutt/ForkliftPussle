import assert from 'node:assert/strict';
import { BOTSPEAK, botVoiceEvent, speak, announceArrival } from '../js/bot/speech.js';
import { bubbleChatMessage, createBotChat, CHAT_HOLD_SECS, CHAT_FADE_SECS, botChatEnabled, setBotChatEnabled, BOT_CHAT_OFF_KEY, botChatVisible } from '../js/botchat.js';

// Every speech pool is dense and non-empty: a stray comma in a pool literal
// makes a sparse hole, and picking it puts undefined text in a bubble/chat.
{
  for (const [name, pool] of Object.entries(BOTSPEAK)) {
    assert.ok(Array.isArray(pool) && pool.length > 0, `${name} pool is non-empty`);
    for (let i = 0; i < pool.length; i++) {
      assert.ok(i in pool, `${name}[${i}] is not a sparse hole`);
      assert.ok(typeof pool[i] === 'string' && pool[i], `${name}[${i}] is a defined string`);
    }
  }
  // speak() itself filters holes, so a future stray comma cannot hang a bubble.
  const saved = BOTSPEAK['greet-cone'];
  try {
    BOTSPEAK['greet-cone'] = [, 'HELLO FROM A DENSE LINE!'];
    const bot = { x: 1, y: 2, show: 1 };
    speak({ clock: 10 }, bot, 'greet-cone', true);
    assert.equal(bot.say.text, 'HELLO FROM A DENSE LINE!');
  } finally {
    BOTSPEAK['greet-cone'] = saved;
  }
  console.log('speech pools dense ok');
}


// Arrival announcements: enthusiastic normally, cautious for a
// replacement, forced bubble, no re-announce inside a minute.
{
  const bot = { x: 1, y: 2, show: 1, serialNo: 144 };
  const g = { clock: 10, bot, speechN: 0 };
  announceArrival(g, bot);
  assert.equal(bot.say.reason, 'arrive');
  assert.equal(bot.say.bubble, true, 'arrival earns a bubble (and chat)');
  assert.equal(botVoiceEvent({ say: null }, bot, 10), 'hello');
  const first = bot.say;
  g.clock = 30; announceArrival(g, bot);
  assert.equal(bot.say, first, 'popping back in within a minute does not re-announce');
  bot.replacementArrival = true; g.clock = 31;
  announceArrival(g, bot);
  assert.equal(bot.say.reason, 'arrive-replacement', 'replacement sounds cautious');
  assert.equal(bot.replacementArrival, undefined, 'replacement flag consumed');
  assert.equal(botVoiceEvent({ say: null }, bot, 31), 'mumble');
  console.log('arrival announcements ok');
}

// Flee alarms are tied to the deferred utterance, not state or generic fast travel.
{
  const previous = { scared: false, fast: false, say: null };
  const fleeing = { scared: true, fast: false, say: null };
  assert.equal(botVoiceEvent(previous, fleeing, 1), null, 'entering flee silently waits for movement');
  assert.equal(botVoiceEvent(fleeing, { ...fleeing, fast: true }, 2), null, 'generic fast audio does not repeat while fleeing');
  const say = { reason: 'flee-truck', text: 'escape', until: 5 };
  const speaking = { ...fleeing, fast: true, say };
  assert.equal(botVoiceEvent(fleeing, speaking, 2), 'alarm');
  assert.equal(botVoiceEvent(speaking, { ...speaking, say: { ...say } }, 2.1), null, 'cloned snapshots do not repeat an utterance');
  assert.equal(botVoiceEvent(speaking, { ...speaking, say: { ...say, until: 10 } }, 3), 'alarm', 'a new utterance is heard');
  assert.equal(botVoiceEvent(previous, { ...fleeing, say }, 5), null, 'expired events are ignored');
  assert.equal(botVoiceEvent(previous, { ...previous, fast: true }, 1), 'fast', 'non-flee fast audio is preserved');
  assert.equal(botVoiceEvent(previous, { ...previous, say: { reason: 'yell', text: 'hey', until: 3 } }, 1), 'alarm');
  assert.equal(botVoiceEvent(previous, { ...previous, say: { reason: 'work', text: 'work', until: 3 } }, 1), 'mumble');
}

const values = new Map([['forklift-music-muted', '1']]);
globalThis.localStorage = {
  getItem: (key) => values.get(key) ?? null,
  setItem: (key, value) => values.set(key, String(value)),
};

const contexts = [];
let oscillatorCount = 0;
const oscillators = [];
const audioParam = () => ({
  value: 0, events: [],
  setValueAtTime(value, t) { this.events.push(['set', value, t]); },
  linearRampToValueAtTime(value, t) { this.events.push(['linear', value, t]); },
  exponentialRampToValueAtTime(value, t) { this.events.push(['exponential', value, t]); },
  setTargetAtTime(value, t) { this.events.push(['target', value, t]); }, cancelScheduledValues() {},
});
class MockAudioContext {
  constructor() {
    this.state = 'running';
    this.currentTime = 0;
    this.destination = {};
    this.suspendCount = 0;
    this.resumeCount = 0;
    this.gains = [];
    contexts.push(this);
  }
  createGain() {
    const node = { gain: audioParam(), connections: [], connect(dest) { this.connections.push(dest); }, disconnect() {} };
    this.gains.push(node);
    return node;
  }
  createBiquadFilter() {
    return { type: '', frequency: audioParam(), Q: { value: 0 }, gain: { value: 0 }, connect() {} };
  }
  createDynamicsCompressor() {
    return { threshold: {}, ratio: {}, attack: {}, release: {}, connect() {} };
  }
  createDelay() { return { delayTime: { value: 0 }, connect() {} }; }
  createOscillator() {
    oscillatorCount++;
    const o = { type: '', frequency: audioParam(), detune: { value: 0 }, connect() {}, start(t) { this.at = t; }, stop(t) { this.end = t; } };
    oscillators.push(o);
    return o;
  }
  suspend() { this.suspendCount++; this.state = 'suspended'; return Promise.resolve(); }
  resume() {
    this.resumeCount++;
    if (this.blockResume) return Promise.reject(new Error('resume blocked'));
    this.state = 'running';
    return Promise.resolve();
  }
}
globalThis.window = { AudioContext: MockAudioContext };
let resolveFetch;
globalThis.fetch = () => new Promise((resolve) => { resolveFetch = resolve; });

const intervals = [], cleared = [];
globalThis.setInterval = (fn) => { intervals.push(fn); return intervals.length; };
globalThis.clearInterval = (id) => cleared.push(id);

const { startAudio, setSilenced, setPageHidden, isMusicMuted, playDroid, botSpeechVolume, playSorterCall, getVolume, setVolume, setAllMuted } = await import('../js/audio.js');

// Existing effects settings are migrated once, without overriding an explicit Botspeak setting.
{
  values.set('forklift-vol-sfx', '35');
  const migrated = await import('../js/audio.js?migrated-volume');
  assert.equal(migrated.getVolume('botspeak'), 0.35);
  assert.equal(values.get('forklift-vol-botspeak'), '35');
  values.set('forklift-vol-sfx', '80');
  const reloaded = await import('../js/audio.js?reloaded-volume');
  assert.equal(reloaded.getVolume('botspeak'), 0.35, 'later SFX changes do not change the migrated setting');
  values.delete('forklift-vol-botspeak');
  values.delete('forklift-vol-sfx');
  values.set('forklift-sfx-off', '1');
  const legacy = await import('../js/audio.js?legacy-mute');
  assert.equal(legacy.getVolume('botspeak'), 0);
  values.delete('forklift-sfx-off');
  values.delete('forklift-vol-botspeak');
}

// A visible pause silences only effects; hiding suspends audio and clears its MIDI scheduler.
{
  startAudio();
  const ctx = contexts[0];
  assert.equal(intervals.length, 1, 'audio starts one MIDI scheduler');

  setSilenced(true);
  assert.equal(ctx.suspendCount, 0, 'the visible pause menu keeps music running');
  assert.equal(intervals.length, 1, 'pause does not stop the music scheduler');

  setPageHidden(true);
  assert.equal(ctx.suspendCount, 1, 'hiding suspends the audio context');
  assert.deepEqual(cleared, [1], 'hiding clears the scheduler');
  const midi = new Uint8Array([
    0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96,
    0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 18,
    0, 0x90, 60, 64, 96, 0x80, 60, 0, 0, 0xff, 0x2f, 0,
  ]);
  resolveFetch({ arrayBuffer: async () => midi.buffer });
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(oscillatorCount, 0, 'a song finishing its load while hidden does not schedule notes');
  intervals[0]();
  assert.equal(intervals.length, 1, 'a stale hidden callback does not restart scheduling');

  setPageHidden(false);
  await Promise.resolve();
  assert.equal(ctx.resumeCount, 1, 'showing resumes previously started audio');
  assert.equal(intervals.length, 2, 'showing starts one scheduler');
  setPageHidden(false);
  assert.equal(intervals.length, 2, 'repeated visible events do not duplicate timers');
  assert.equal(isMusicMuted(), true, 'visibility changes preserve the music mute preference');

  setPageHidden(true);
  setPageHidden(true);
  assert.equal(ctx.suspendCount, 2, 'repeated hidden events suspend only once per transition');
  ctx.blockResume = true;
  setPageHidden(false);
  await Promise.resolve();
  assert.equal(intervals.length, 2, 'a blocked automatic resume does not start a timer');
  ctx.blockResume = false;
  startAudio();
  await Promise.resolve();
  assert.equal(intervals.length, 3, 'repeated hide/show cycles restart one scheduler each time');
}

// The sorter call is a short, distance-scaled sound on the effects bus.
{
  const ctx = contexts[0], sfx = ctx.gains[3], before = ctx.gains.length, start = oscillators.length;
  playSorterCall(0.5);
  const notes = oscillators.slice(start), gains = ctx.gains.slice(before).filter((node) => node.connections.includes(sfx));
  assert.equal(notes.length, 2);
  assert.equal(gains.length, 2);
  assert.ok(notes[1].frequency.events[0][1] > notes[0].frequency.events[0][1], 'call rises in pitch');
  assert.ok(gains.every((node) => node.gain.events.some(([type, value]) => type === 'linear' && value === 0.05)));
}

// Bot voices have their own persisted bus, independent of other effects and under the usual mute controls.
{
  const [master, , mix, sfx, , , botspeak] = contexts[0].gains;
  assert.deepEqual(botspeak.connections, [mix]);
  assert.deepEqual(sfx.connections, [mix]);
  setVolume('botspeak', 0.25);
  setVolume('sfx', 0);
  assert.equal(getVolume('botspeak'), 0.25);
  assert.equal(values.get('forklift-vol-botspeak'), '25');
  assert.equal(botspeak.gain.events.at(-1)[1], 0.25);
  assert.equal(sfx.gain.events.at(-1)[1], 0);
  setSilenced(false);
  const before = contexts[0].gains.length;
  playDroid('hello', 1, 'cleaner');
  const voiceGains = contexts[0].gains.slice(before).filter((node) => node.connections.includes(botspeak));
  assert.ok(voiceGains.length > 0, 'droid chirps route to the Botspeak bus');
  assert.ok(!contexts[0].gains.slice(before).some((node) => node.connections.includes(sfx)), 'droid chirps bypass the other effects bus');
  setSilenced(true);
  assert.equal(mix.gain.events.at(-1)[1], 0, 'pause silences the shared effects mix');
  setSilenced(false);
  setAllMuted(true);
  assert.equal(master.gain.events.at(-1)[1], 0, 'mute-all silences the master bus');
  setAllMuted(false);
  setVolume('botspeak', 0);
  setVolume('sfx', 0.6);
  assert.equal(botspeak.gain.events.at(-1)[1], 0);
  assert.equal(sfx.gain.events.at(-1)[1], 0.6);
  setVolume('botspeak', 1);
  setVolume('sfx', 1);
}

// Botspeak volume falls off with distance from the local truck; local multiplayer
// shares one screen and several listeners, so it gets no distance falloff at all.
{
  assert.equal(botSpeechVolume(0), 1, 'a bot at the truck is full volume');
  assert.equal(botSpeechVolume(2), 1, 'full volume within 2 tiles');
  const near = botSpeechVolume(5), mid = botSpeechVolume(12), far = botSpeechVolume(30);
  assert.ok(near > 0.6 && near < 0.75, `5 tiles is clearly present (${near})`);
  assert.ok(mid > 0.2 && mid < 0.32, `12 tiles is quiet (${mid})`);
  assert.ok(far > 0 && far < 0.1, `30 tiles is a faint murmur (${far})`);
  assert.ok(near > mid && mid > far, 'volume only falls with distance');
  assert.equal(botSpeechVolume(30, true), 1, 'local multiplayer: no distance falloff');
  assert.equal(botSpeechVolume(0, true), 1);
}

// Each bot has a recognisable timbre and dialect, independent of random phrasing and mood.
{
  setSilenced(false);
  const random = Math.random;
  const samples = [];
  try {
    Math.random = () => 0.5;
    for (const voice of ['cleaner', 'inspector', 'cone', 'tape']) {
      const start = oscillators.length;
      playDroid('curious', 0.5, voice);
      const notes = oscillators.slice(start).filter((_, i) => i % 2 === 0);
      assert.ok(notes.length >= 3, `${voice} speaks a phrase`);
      samples.push({
        type: notes[0].type,
        rhythm: notes.map((n) => n.at),
        intervals: notes.map((n) => n.frequency.events.at(-1)[1] / n.frequency.events[0][1]),
      });
      for (const mood of ['hello', 'bye', 'scan', 'perfect', 'warn', 'alarm', 'mumble']) playDroid(mood, 1, voice);
    }
  } finally { Math.random = random; }
  assert.equal(new Set(samples.map((s) => s.type)).size, 4, 'voices have distinct timbres');
  assert.equal(new Set(samples.map((s) => JSON.stringify(s.rhythm))).size, 4, 'dialects have distinct rhythms');
  assert.equal(new Set(samples.map((s) => JSON.stringify(s.intervals))).size, 4, 'dialects have distinct pitch vocabulary, not just transposition');
  const before = oscillators.length;
  setSilenced(true);
  playDroid('hello', 1, 'cone');
  setSilenced(false);
  playDroid('hello', 0, 'tape');
  setPageHidden(true);
  playDroid('hello', 1, 'cleaner');
  assert.equal(oscillators.length, before, 'muted, inaudible and hidden bots do not schedule speech');
}

// Bot chat logs bubble lines only: forced greetings and the bubble roll
// land, mumble-only lines (bubble false) never do, clones do not repeat.
{
  const prev = { say: null };
  const greet = { say: { reason: 'greet', text: 'hello', until: 5, bubble: true }, serialNo: 137 };
  assert.deepEqual(bubbleChatMessage(prev, greet, 1, 'cleaner'),
    { who: 'Cleaner 137', kind: 'cleaner', text: 'hello', source: 'bot' }, 'chat label carries the serial number');
  const mumble = { say: { reason: 'work', text: 'hm', until: 5, bubble: false } };
  assert.equal(bubbleChatMessage(prev, mumble, 1, 'cone'), null, 'no bubble, no chat');
  assert.equal(bubbleChatMessage(greet, { say: { ...greet.say } }, 2, 'cleaner'), null, 'cloned snapshot does not repeat');
  assert.equal(bubbleChatMessage(prev, greet, 6, 'cleaner'), null, 'expired bubble is not news');
  const legacy = { say: { reason: 'yell', text: 'hey', until: 5 } };
  assert.equal(bubbleChatMessage(prev, legacy, 1, 'tape')?.who, 'Tape', 'bubble undefined still drew a bubble');

  const chat = createBotChat();
  for (let i = 0; i < 7; i++) chat.push({ who: 'Cone', kind: 'cone', text: `m${i}`, source: 'bot' }, i);
  assert.equal(chat.messages.length, 5, 'history capped at five');
  assert.equal(chat.rows(false).length, 5, 'portrait shows five');
  assert.equal(chat.rows(true).length, 4, 'landscape shows four');
  assert.deepEqual(chat.rows(false).map((r) => r.dim), [0.45, 0.45, 0.45, 0.7, 1], 'older rows dim, newest full');
  assert.equal(chat.rows(false).at(-1).text, 'm6', 'newest last');
  // Fade: full through the hold, half at hold+fade/2, gone at hold+fade;
  // a new message resets the clock.
  assert.equal(chat.opacityAt(6 + CHAT_HOLD_SECS), 1);
  assert.equal(chat.opacityAt(6 + CHAT_HOLD_SECS + CHAT_FADE_SECS / 2), 0.5);
  assert.equal(chat.opacityAt(6 + CHAT_HOLD_SECS + CHAT_FADE_SECS), 0);
  chat.push({ who: 'Player', kind: 'player', text: 'hi', source: 'player' }, 100);
  assert.equal(chat.opacityAt(100 + CHAT_HOLD_SECS), 1, 'new message resets fade; player source fits');
  chat.clear();
  assert.equal(chat.opacityAt(100), 0, 'cleared chat is invisible');
  // Menu toggle: on by default, explicit off persists, on again clears it.
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  assert.equal(botChatEnabled(storage), true, 'bot chat on by default');
  setBotChatEnabled(storage, false);
  assert.equal(store.get(BOT_CHAT_OFF_KEY), '1');
  assert.equal(botChatEnabled(storage), false, 'bot chat off persists');
  setBotChatEnabled(storage, true);
  assert.equal(botChatEnabled(storage), true, 'bot chat back on');
  // End-of-level photo gallery hides the chat, whatever the fade state.
  assert.equal(botChatVisible({ enabled: true, splash: false, paused: false, gallery: false }), true,
    'chat visible in play');
  for (const gallery of ['entry', 'scores', 'photos', 'waiting'])
    assert.equal(botChatVisible({ enabled: true, splash: false, paused: false, gallery }), false,
      `chat hidden in the ${gallery} gallery`);
  assert.equal(botChatVisible({ enabled: false, splash: false, paused: false, gallery: false }), false,
    'chat hidden when toggled off');
}

console.log('audio tests passed');
