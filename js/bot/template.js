import { SPEED, botHome, beaconState, beaconPartStyle } from './common.js';
import { buildGrid, routeDistances, SKIP_SECS, skipped } from './nav.js';
import { stepWorker } from './worker.js';
import { addBotShape } from './mesh.js';
import { beaconPulse } from './state.js';

// ============================================================================
// 1. KONSTANTER & SKAPANDE
// ============================================================================

export const TEMPLATE_WORK_SECS = 1.0;
export const TEMPLATE_REACH = 0.35;
export const TEMPLATE_GIVE_UP_SECS = 60;

/**
 * Skapar bot-objektet vid hatch/startposition.
 * Byt namn till t.ex. makeSampleBot(g).
 */
export function makeTemplateBot(g) {
  if (!g.hatch) return null;
  const home = botHome(g.hatch);
  return {
    x: home.x,
    y: home.y,
    a: g.hatch.a,
    show: 0,
    mode: 'hidden',
    state: 'loiter',
    task: null,
    job: null,
    path: [],
    repath: 0,
  };
}

// ============================================================================
// 2. UTSEENDE & 3D-MESH (endast form & rendering)
// ============================================================================

/**
 * Returnerar ren geometribeskrivning för botten.
 * Håll beräkningar här fria från mutation av `g` eller `bot`.
 */
export function templateBotShape(bot, beacon = null, lit = true) {
  if (!bot || bot.show <= 0) return null;

  const [beaconColor, beaconEmissive] = beaconPartStyle(beacon, lit);

  const cuboids = [
    // Kropp [u, v, halfLen, halfWidth, z0, z1, color, emissive?, extra?]
    [0, 0, 0.22, 0.18, 0.10, 0.42, '#d8dcd8'],
    // Status-beacon (standardiserad tag 'beacon')
    [-0.06, 0, 0.05, 0.06, 0.42, 0.48, beaconColor, beaconEmissive, 'beacon'],
  ];

  const wheels = [
    // [u, v, radius, width, zCenter, color, segs?, spin?, angleOffset?]
    [0, -0.21, 0.10, 0.04, 0.10, '#23272b'],
    [0, 0.21, 0.10, 0.04, 0.10, '#23272b'],
  ];

  return { cuboids, wheels };
}

/**
 * Lägger till bottens (och ev. tillhörande objekts) 3D-mesh i scenen.
 */
export function addTemplateBotMeshes(om, g) {
  const bot = g.templateBot;
  if (!bot || !g.hatch) return;
  addBotShape(om, bot, g.hatch, templateBotShape(bot, beaconState(bot), beaconPulse(g)));
}

// ============================================================================
// 3. JOBB-LOGIK (vad finns att göra, är det giltigt, vilket väljs?)
// ============================================================================

/**
 * Returnerar en lista med giltiga, ej skippade jobb:
 * { key, x, y, goal: { x, y }, data }
 */
function findTemplateJobs(g, bot) {
  const candidates = g.templateItems || [];
  const jobs = [];

  for (const item of candidates) {
    const key = `template:${item.id}`;
    if (skipped(g, bot, key)) continue;
    if (!isJobStillValid(g, item)) continue;

    jobs.push({
      key,
      id: item.id,
      x: item.x,
      y: item.y,
      goal: { x: item.x, y: item.y },
      phase: 'go', // 'go' -> 'act'
      progress: 0,
      age: 0,
    });
  }

  return jobs;
}

function isJobStillValid(g, item) {
  return !!item && !item.done;
}

function pickTemplateJob(g, bot) {
  const jobs = findTemplateJobs(g, bot);
  if (!jobs.length) return null;

  if (jobs.length === 1) return jobs[0];

  const grid = buildGrid(g, 0.45, false, bot);
  const distances = routeDistances(grid, bot, jobs.map((j) => j.goal));

  let best = jobs[0];
  let bestDist = Infinity;
  jobs.forEach((job, idx) => {
    const d = Number.isFinite(distances[idx])
      ? distances[idx]
      : Math.hypot(job.goal.x - bot.x, job.goal.y - bot.y);
    if (d < bestDist) {
      bestDist = d;
      best = job;
    }
  });

  return best;
}

// ============================================================================
// 4. AVBROTT & UTFÖRANDE
// ============================================================================

/**
 * Återställer jobb- och task-state säkert vid avbrott, slutförande eller flykt.
 */
function clearJob(bot, { skipKey = null, skipSecs = SKIP_SECS } = {}) {
  if (skipKey) (bot.skip ||= {})[skipKey] = (bot.skip[skipKey] || 0); // ersätt med g.clock + skipSecs vid behov
  bot.job = null;
  bot.task = null;
  bot.debugTask = null;
}

function abortTemplateJob(g, bot, reasonSkipSecs = 0) {
  const job = bot.job;
  if (job && reasonSkipSecs > 0) {
    (bot.skip ||= {})[job.key] = g.clock + reasonSkipSecs;
  }
  bot.job = null;
  bot.task = null;
  bot.debugTask = null;
}

/**
 * Utför själva arbetet när botten är framme vid målet.
 * Returnerar true om botten är upptagen med arbete i detta steg.
 */
function stepTemplateWork(g, bot, dt, job) {
  const item = (g.templateItems || []).find((it) => it.id === job.id);
  if (!isJobStillValid(g, item)) {
    abortTemplateJob(g, bot, 0);
    return false;
  }

  job.progress += dt;
  if (job.progress >= TEMPLATE_WORK_SECS) {
    item.done = true;
    clearJob(bot);
    return false;
  }

  return true;
}

// ============================================================================
// 5. HUVUDLOOP (en tydlig flödesordning varje frame)
// ============================================================================

export function stepTemplateBot(g, dt) {
  const bot = g.templateBot;
  if (!bot || !g.hatch) return;

  // A. Flykt har alltid högsta prioritet och avbryter pågående jobb
  if (bot.state === 'flee') {
    if (bot.job) abortTemplateJob(g, bot, 0);
    stepWorker(g, bot, dt, false, null, null);
    return;
  }

  // B. Hämta nytt jobb om inget aktivt finns och botten är ute
  let job = bot.job;
  if (job && (job.age += dt) > TEMPLATE_GIVE_UP_SECS) {
    abortTemplateJob(g, bot, SKIP_SECS * 3);
    job = null;
  }
  if (!job && bot.show === 1 && bot.state !== 'loiter') {
    job = bot.job = pickTemplateJob(g, bot);
  }

  // C. Synka `bot.task` mot aktivt jobb och delegera rörelse/lucka till `stepWorker`
  const hasWork = !!job || findTemplateJobs(g, bot).length > 0;
  if (job && !bot.task) {
    bot.task = { type: 'template', key: job.key, id: job.id, goal: { ...job.goal } };
  }
  const task = bot.task;
  const goal = task ? task.goal : null;

  bot.debugTask = job ? `${job.phase}:${job.id}` : null;
  stepWorker(g, bot, dt, hasWork, goal, job ? `${job.phase}:${job.key}` : null, SPEED, job?.phase === 'act');

  // Om `stepWorker` avbröt eller nollställde `bot.task` (t.ex. fastnade eller misslyckades)
  if (job && bot.task !== task) {
    abortTemplateJob(g, bot, SKIP_SECS);
    return;
  }
  if (!job) return;

  // D. Kontrollera ankomst och gå in i arbetsfas ('act')
  const distToGoal = Math.hypot(bot.x - goal.x, bot.y - goal.y);
  const arrived = bot.show === 1 && !bot.path.length && distToGoal <= TEMPLATE_REACH;

  if (job.phase === 'go' && arrived) {
    job.phase = 'act';
    job.progress = 0;
  }

  if (job.phase === 'act') {
    stepTemplateWork(g, bot, dt, job);
  }
}