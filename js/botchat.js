// In-game chat log for bot speech bubbles: the bubble above a far bot is
// easy to miss, so every line that earned a bubble (forced greetings and
// the BUBBLE_CHANCE roll in bot/speech.js) also lands here, newest last.
// Lines without a bubble stay mumbling-only, by design. The message shape
// ({ who, kind, text, source }) is source-agnostic so multiplayer player
// chat can feed the same log later; today only bots push.
//
// View-local: history is rebuilt per client from the same say-diff the
// voice watcher uses, so nothing here is simulated or synced.

export const CHAT_MAX = 5; // rows kept (and shown in portrait)
export const CHAT_LANDSCAPE_MAX = 4; // height above the left pad is tight
export const CHAT_HOLD_SECS = 6; // full strength after the newest message
export const CHAT_FADE_SECS = 4; // then fade panel + text to invisible
export const BOT_CHAT_OFF_KEY = 'forklift-bot-chat-off';
// Menu toggle (Graphics): on by default, only an explicit '1' disables.
export function botChatEnabled(storage) { return storage.getItem(BOT_CHAT_OFF_KEY) !== '1'; }
export function setBotChatEnabled(storage, enabled) { storage.setItem(BOT_CHAT_OFF_KEY, enabled ? '0' : '1'); }
// The end-of-level photo gallery owns the screen: the chat log hides there
// (and on the splash / while paused), whatever its fade state.
export const botChatVisible = ({ enabled, splash, paused, gallery }) => !!enabled && !splash && !paused && !gallery;

// Okabe-Ito label colours; the text label carries identity on its own.
export const CHAT_KINDS = {
  cleaner: { label: 'Cleaner', colour: '#56B4E9' },
  inspector: { label: 'Inspector', colour: '#F0E442' },
  cone: { label: 'Cone', colour: '#E69F00' },
  tape: { label: 'Tape', colour: '#009E73' },
  sorter: { label: 'Sorter', colour: '#CC79A7' },
  fix: { label: 'Fix', colour: '#D55E00' },
  player: { label: 'Player', colour: '#ffffff' },
};

// A fresh bubble utterance between two watcher snapshots, as a chat
// message, or null. Mirrors botVoiceEvent's freshness test (value diff,
// so cloned guest snapshots do not repeat a line) plus the bubble gate:
// say.bubble === false is a mumble-only line and never reaches the chat.
export function bubbleChatMessage(previous, current, clock, kind) {
  const say = current?.say, old = previous?.say;
  if (!say || say.bubble === false || say.until <= clock) return null;
  if (old && say.reason === old.reason && say.until === old.until && say.text === old.text) return null;
  const label = CHAT_KINDS[kind]?.label || kind;
  const who = Number.isInteger(current.serialNo) && current.serialNo >= 0 ? `${label} ${current.serialNo}` : label;
  return { who, kind, text: say.text, source: 'bot' };
}

export function createBotChat(max = CHAT_MAX) {
  let messages = [];
  let lastAt = -Infinity;
  return {
    // Any source may push ({ who, kind, text, source }); bots today,
    // multiplayer player chat later. Returns the stored message.
    push(message, now) {
      if (!message?.text) return null;
      const stored = { ...message, at: now };
      messages = [...messages, stored].slice(-max);
      lastAt = now;
      return stored;
    },
    clear() { messages = []; lastAt = -Infinity; },
    get messages() { return messages; },
    // Panel opacity: full through the hold, linear fade after, gone at
    // hold+fade. A new message resets the clock via push.
    opacityAt(now) {
      if (!messages.length) return 0;
      const age = now - lastAt;
      if (age <= CHAT_HOLD_SECS) return 1;
      return Math.max(0, 1 - (age - CHAT_HOLD_SECS) / CHAT_FADE_SECS);
    },
    // Rows to render, oldest first, each with its age dimming: the newest
    // row is full strength, older rows step down so the eye lands on it.
    rows(landscape = false) {
      const shown = messages.slice(-(landscape ? CHAT_LANDSCAPE_MAX : max));
      return shown.map((m, i) => ({ ...m, dim: [1, 0.7, 0.45][Math.min(2, shown.length - 1 - i)] }));
    },
  };
}

// DOM view: a pointer-events-none panel above the left touch pad (CSS
// owns placement). render() is cheap to call every frame; it only touches
// the DOM when the rows, formatting or pop state actually change, and
// sets opacity directly. `format(text)` applies botspeak-volume casing.
export function createBotChatView(el, chat, format = (t) => t) {
  let signature = '';
  let poppedFor = null;
  return {
    render(now, { landscape = false, visible = true } = {}) {
      const opacity = visible ? chat.opacityAt(now) : 0;
      el.style.opacity = opacity.toFixed(3);
      el.style.visibility = opacity > 0 ? 'visible' : 'hidden';
      if (opacity === 0) return;
      const rows = chat.rows(landscape);
      const sig = rows.map((r) => `${r.kind}:${r.who}:${r.at}:${format(r.text)}`).join('\n');
      if (sig !== signature) {
        signature = sig;
        el.replaceChildren(...rows.map((r) => {
          const row = document.createElement('div');
          row.className = 'botChatMsg';
          row.style.opacity = r.dim;
          const who = document.createElement('span');
          who.className = 'botChatWho';
          who.style.color = CHAT_KINDS[r.kind]?.colour || '#ffffff';
          who.textContent = `${r.who}:`;
          row.append(who, ` ${format(r.text)}`);
          return row;
        }));
      }
      // Pop in on a new newest message: restart the CSS animation.
      const newest = rows[rows.length - 1];
      if (newest && newest.at !== poppedFor) {
        poppedFor = newest.at;
        el.classList.remove('pop');
        void el.offsetWidth; // reflow so the animation restarts
        el.classList.add('pop');
      }
    },
    clear() { signature = ''; poppedFor = null; el.replaceChildren(); el.style.opacity = '0'; el.style.visibility = 'hidden'; },
  };
}
