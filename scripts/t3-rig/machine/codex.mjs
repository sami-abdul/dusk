#!/usr/bin/env node
// A stand-in for the `codex` program: an agent with a paid plan, whose limits T3 reads. T3 starts it
// as it starts Codex. The plan's state is plan.json in the folder T3 gives it, so `plan` in the rig
// can change how much is left at any time. What it says in a turn comes from steps.mjs.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { log, nextScript, play } from './steps.mjs';

const VERSION = '0.161.0';
const HOME = process.env.CODEX_HOME ?? '/rig-agent/plans/none';
const args = process.argv.slice(2);
if (args.includes('--version')) {
  console.log(`codex-cli ${VERSION}`);
  process.exit(0);
}
if (args[0] === 'exec') {
  // One question without a thread, as Dusk puts it to the plan that tidies. The answer is what the script for its words says.
  let question = '';
  for await (const part of process.stdin) question += part;
  let said = '';
  // The rig checks how many times a particular card asked for a reading or a look.
  const card = /"guess":1,"ask":"([^"]+)|"needs":\{"what":"([^"]+)/.exec(question);
  if (card) log(`plan read ${card[1] ?? card[2]}`);
  log(`question on plan ${path.basename(HOME)} ${args.find((one) => one.startsWith('model_reasoning_effort')) ?? ''} ${JSON.stringify(question.slice(-300))}`);
  await play(nextScript(question), { stopped: () => false, say: (text) => { said = text; }, command: () => undefined, approve: async () => false, ask: async () => null });
  // A script cannot know the numbers in a question. "@line Ask Kim" is the number of the line with these words, "@n Ask Kim" that of the entry.
  process.stdout.write(said.replace(/"@(line|n) ([^"]+)"/g, (_, kind, words) => {
    const start = kind === 'n' ? '"n":(\\d+)' : '(\\d+)\\| ';
    // A search preview can repeat the words before the opened text. Stay inside the numbered JSON string.
    const letter = kind === 'line' ? '[^"]' : '.';
    const found = new RegExp(`${start}(?:(?!${start.replace('(', '(?:')})${letter})*?${words.replace(/[^\w\s]/g, '\\$&')}`).exec(question);
    if (!found) log(`the question has no ${kind} with "${words}"`);
    return found?.[1] ?? '0';
  }));
  process.exit(0);
}
if (args.includes('--help') || !args.includes('app-server')) {
  console.log('Usage: codex app-server [OPTIONS]\n\nOptions:\n      --listen <URL>  [default: stdio://]\n      --strict-config\n  -c, --config <key=value>');
  process.exit(0);
}

/** `used` and `week` are percent. `resetMinutes` says when the short window starts again. */
function plan() {
  const base = { type: 'plus', used: 0, week: 0, signedOut: false, resetMinutes: 95, email: 'dana@example.test' };
  try {
    return { ...base, ...JSON.parse(fs.readFileSync(path.join(HOME, 'plan.json'), 'utf8')) };
  } catch {
    return base;
  }
}
const seconds = (minutes) => Math.floor(Date.now() / 1000) + minutes * 60;
function limits() {
  const { type, used, week, resetMinutes } = plan();
  return {
    limitId: 'codex', limitName: null, normalModelSlug: null,
    primary: { usedPercent: used, windowDurationMins: 300, resetsAt: seconds(resetMinutes) },
    secondary: { usedPercent: week, windowDurationMins: 10_080, resetsAt: seconds(3 * 24 * 60) },
    credits: { hasCredits: false, unlimited: false, balance: null }, individualLimit: null, spendControlReached: null,
    planType: type, rateLimitReachedType: used >= 100 || week >= 100 ? 'rate_limit_reached' : null,
  };
}

const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const notify = (method, params) => write({ method, params });
let nextId = 0;
const waiting = new Map();
const request = (method, params) => new Promise((resolve) => {
  const id = ++nextId;
  waiting.set(id, resolve);
  write({ id, method, params });
});

const threads = new Map();
const now = () => Math.floor(Date.now() / 1000);
const thread = (id, cwd) => ({
  id, sessionId: id, forkedFromId: null, parentThreadId: null, preview: '', ephemeral: false, section: null, sectionEnteredAt: null,
  projectId: null, historyMode: 'legacy', modelProvider: 'openai', model: 'gpt-5.6', reasoningEffort: 'medium', createdAt: now(), updatedAt: now(),
  recencyAt: now(), status: { type: 'idle' }, path: null, cwd, cliVersion: VERSION, originator: null, source: 'appServer', threadSource: null,
  agentNickname: null, agentRole: null, gitInfo: null, name: null, turns: [],
});
const opened = (id, cwd) => ({
  thread: thread(id, cwd), model: 'gpt-5.6', modelProvider: 'openai', serviceTier: null, disabledPluginIds: [], cwd, instructionSources: [],
  approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: { type: 'dangerFullAccess' }, reasoningEffort: 'medium',
});
const turnOf = (id, status, error = null, from = Date.now()) => ({
  id, clientTurnId: null, rootTurnId: null, items: [], itemsView: 'notLoaded', status, error,
  startedAt: Math.floor(from / 1000), completedAt: status === 'inProgress' ? null : now(), durationMs: status === 'inProgress' ? null : Date.now() - from,
});

function speaker(threadId, turnId) {
  const item = (body, method = 'item/completed') => notify(method, {
    item: body, threadId, turnId, ...(method === 'item/started' ? { startedAtMs: Date.now() } : { contentTokenCount: null, completedAtMs: Date.now() }),
  });
  const ran = (id, command, status, output) => ({
    type: 'commandExecution', id, command, cwd: threads.get(threadId).cwd, processId: null, source: 'agent', status, commandActions: [],
    aggregatedOutput: output, exitCode: status === 'completed' ? 0 : null, durationMs: status === 'inProgress' ? null : 20,
  });
  return {
    stopped: () => threads.get(threadId).turn !== turnId,
    say(text) {
      const body = { type: 'agentMessage', moderation: null, id: `msg_${crypto.randomUUID()}`, text, phase: 'final_answer', memoryCitation: null, delivery: null, questions: null };
      item({ ...body, text: '' }, 'item/started');
      notify('item/agentMessage/delta', { threadId, turnId, itemId: body.id, delta: text });
      item(body);
    },
    command(command, output) {
      const id = `cmd_${crypto.randomUUID()}`;
      item(ran(id, command, 'inProgress', null), 'item/started');
      item(ran(id, command, 'completed', output));
    },
    async approve(command) {
      const id = `cmd_${crypto.randomUUID()}`;
      item(ran(id, command, 'inProgress', null), 'item/started');
      const answer = await request('item/commandExecution/requestApproval', {
        kind: 'command', threadId, turnId, itemId: id, startedAtMs: Date.now(), approvalId: null, environmentId: null, reason: null, command, cwd: threads.get(threadId).cwd,
      });
      const allowed = String(answer?.decision).startsWith('accept');
      item(ran(id, command, allowed ? 'completed' : 'declined', ''));
      return allowed;
    },
    async ask(question, options) {
      const answer = await request('item/tool/requestUserInput', {
        threadId, turnId, itemId: `ask_${crypto.randomUUID()}`, isBlocking: true, autoResolutionMs: null,
        questions: [{ id: 'answer', header: 'Question', question, isOther: true, isSecret: false, options: options.map((label) => ({ label, description: label })) }],
      });
      return answer?.answers?.answer?.answers?.[0] ?? null;
    },
  };
}

async function turn(threadId, turnId, input) {
  const from = Date.now();
  const text = input.filter((part) => part.type === 'text').map((part) => part.text).join('\n');
  log(`turn on plan ${path.basename(HOME)} ${JSON.stringify(text.slice(-300))}`);
  notify('turn/started', { threadId, turn: turnOf(turnId, 'inProgress') });
  const end = (status, error) => {
    if (threads.get(threadId).turn === turnId) threads.get(threadId).turn = null;
    notify('account/rateLimits/updated', { rateLimits: limits() });
    notify('turn/completed', { threadId, turn: turnOf(turnId, status, error, from) });
  };
  const { used, week, signedOut } = plan();
  if (signedOut) {
    return end('failed', { message: 'You are not signed in.', codexErrorInfo: 'unauthorized', additionalDetails: null, misalignment: null });
  }
  if (used >= 100 || week >= 100) {
    return end('failed', { message: 'You have hit your usage limit.', codexErrorInfo: 'usageLimitExceeded', additionalDetails: null, misalignment: null });
  }
  try {
    end(await play(nextScript(text), speaker(threadId, turnId)) ? 'completed' : 'interrupted', null);
  } catch (error) {
    end('failed', { message: error.message, codexErrorInfo: 'other', additionalDetails: null, misalignment: null });
  }
}

const MODEL = {
  id: 'gpt-5.6', model: 'gpt-5.6', upgrade: null, upgradeInfo: null, availabilityNux: null, displayName: 'GPT-5.6', description: 'For everyday work.',
  modelSpecialty: null, hidden: false, supportedReasoningEfforts: ['low', 'medium', 'high'].map((one) => ({ reasoningEffort: one, description: one })),
  defaultReasoningEffort: 'medium', inputModalities: ['text', 'image'], supportsPersonality: false, multiAgentVersion: null, additionalSpeedTiers: [],
  serviceTiers: [], defaultServiceTier: null, availableAccessPrograms: null, isDefault: true,
};

const handlers = {
  initialize: () => ({ userAgent: `t3code/${VERSION} (Linux; x86_64) rig (t3code)`, codexHome: HOME, platformFamily: 'unix', platformOs: 'linux' }),
  'account/read': () => {
    const { signedOut, type, email } = plan();
    return { account: signedOut ? null : { type: 'chatgpt', email, planType: type, workspaceName: null }, userId: null, requiresOpenaiAuth: true };
  },
  'account/rateLimits/read': () => ({
    ordinaryUsageAllowed: null, rateLimits: limits(), rateLimitsByLimitId: { codex: limits() }, rateLimitResetCredits: null, accountId: null, rateLimitUpsell: null,
  }),
  'model/list': () => ({ data: [MODEL, { ...MODEL, id: 'gpt-5.6-mini', model: 'gpt-5.6-mini', displayName: 'GPT-5.6 Mini', description: 'Small and quick.', isDefault: false }], nextCursor: null }),
  'skills/list': () => ({ data: [] }),
  'config/read': () => ({ config: {}, origins: {}, layers: null }),
  'configRequirements/read': () => ({ supportsIndependentSpeedModes: null, requirements: null }),
  'thread/start': ({ cwd }) => {
    const id = crypto.randomUUID();
    threads.set(id, { cwd: cwd ?? process.cwd(), turn: null });
    setImmediate(() => notify('thread/started', { thread: thread(id, cwd ?? process.cwd()) }));
    return opened(id, cwd ?? process.cwd());
  },
  'thread/resume': ({ threadId, cwd }) => {
    threads.set(threadId, { cwd: cwd ?? process.cwd(), turn: null });
    return { ...opened(threadId, cwd ?? process.cwd()), collaborationMode: null, turnsBackwardsCursor: null, itemsBackwardsCursor: null };
  },
  'turn/start': ({ threadId, input }) => {
    const id = crypto.randomUUID();
    if (!threads.has(threadId)) threads.set(threadId, { cwd: process.cwd(), turn: null });
    threads.get(threadId).turn = id;
    setImmediate(() => void turn(threadId, id, input));
    return { turn: turnOf(id, 'inProgress') };
  },
  'turn/interrupt': ({ threadId }) => {
    if (threads.has(threadId)) threads.get(threadId).turn = null;
    for (const open of waiting.values()) open({});
    waiting.clear();
    return {};
  },
};

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.method === undefined) {
    waiting.get(message.id)?.(message.result);
    waiting.delete(message.id);
    return;
  }
  if (message.id === undefined) return;
  const handler = handlers[message.method];
  if (!handler) {
    log(`plan ${path.basename(HOME)} does not know ${message.method}`);
    write({ id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } });
    return;
  }
  write({ id: message.id, result: handler(message.params ?? {}) });
});
process.stdin.on('end', () => process.exit(0));
