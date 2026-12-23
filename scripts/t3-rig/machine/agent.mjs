// The rig's agent. T3 starts it like any agent that speaks the Agent Client Protocol on stdio, so
// the threads, runs, approvals, questions and failures it causes are T3's own. It has no model and
// no network: what it says comes from a script the rig wrote for that thread before the turn began.
//
// A script is a list of steps, run in order:
//   { say: "text" }                                  a message from the agent
//   { command: "npm test", output: "ok" }            a command it ran
//   { approve: { command, then: [], otherwise: [] } }  asks to run a command and waits
//   { ask: { question, options: [], then: [] } }     asks the person a question and waits
//   { tool: "delegate_task", input: {}, script: [] } calls one of T3's own tools; `script` is what
//                                                    the thread that tool starts will do
//   { wait: 1500 }                                   works for that many milliseconds
//   { fail: "text" }                                 ends the run as failed
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const HOME = process.env.RIG_AGENT_DIR ?? '/rig-agent';
const THREAD = process.env.T3CODE_THREAD_ID ?? '';
const LOG = path.join(HOME, 'agent.log');

function log(line) {
  try {
    fs.appendFileSync(LOG, `${new Date().toISOString()} ${THREAD || '-'} ${line}\n`);
  } catch {
    // The log is a help for people. A full disk must not stop the agent.
  }
}
const write = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const update = (sessionId, body) => write({ method: 'session/update', params: { sessionId, update: body } });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** What this agent answers when the rig wrote no script for the turn. */
const DEFAULT = [
  { wait: 400 },
  { say: 'Got it. I made that change and checked it.\n\nDONE\nNeeds operator: none\nDefault: none' },
];

/** Takes the next script written for this thread, else one written for a prompt with this text. */
function nextScript(prompt) {
  const own = path.join(HOME, 'threads', encodeURIComponent(THREAD || 'none'));
  for (const [dir, wanted] of [[own, () => true], [path.join(HOME, 'prompts'), (script) => prompt.includes(script.prompt)]]) {
    let names = [];
    try {
      names = fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort();
    } catch {
      continue;
    }
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        const script = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!wanted(script)) continue;
        fs.renameSync(file, `${file}.used`);
        return script.steps;
      } catch {
        // Another agent process took it, or it is still being written.
      }
    }
  }
  return DEFAULT;
}

/** Leaves a script for the thread a tool is about to start, which has no ID yet. */
function scriptForPrompt(prompt, steps) {
  const dir = path.join(HOME, 'prompts');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${Date.now()}-${crypto.randomUUID()}`);
  fs.writeFileSync(file, JSON.stringify({ prompt, steps }));
  fs.renameSync(file, `${file}.json`);
}

let toolServer;
/** T3's own tools, over the endpoint and the pass T3 gave this agent for its thread. */
async function callTool(name, input) {
  const url = process.env.T3_ACP_MCP_ENDPOINT;
  const pass = process.env.T3_ACP_MCP_AUTHORIZATION;
  if (!url || !pass) throw new Error('T3 gave this agent no tools.');
  let id = 0;
  const post = async (body) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: pass, 'content-type': 'application/json', accept: 'application/json, text/event-stream',
        ...(toolServer ? { 'mcp-session-id': toolServer, 'mcp-protocol-version': '2025-06-18' } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', ...body }),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`T3's tools answered ${response.status}: ${text.slice(0, 300)}`);
    toolServer ??= response.headers.get('mcp-session-id') ?? undefined;
    if (body.id === undefined) return undefined;
    const frames = text.startsWith('{') ? [text] : text.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5));
    const answer = frames.map((frame) => JSON.parse(frame)).find((frame) => frame.id === body.id);
    if (!answer || answer.error) throw new Error(answer?.error?.message ?? 'T3 gave no answer.');
    return answer.result;
  };
  if (!toolServer) {
    await post({ id: ++id, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'rig-agent', version: '1.0.0' } } });
    await post({ method: 'notifications/initialized' });
  }
  const result = await post({ id: ++id, method: 'tools/call', params: { name, arguments: input } });
  const text = (result.content ?? []).map((part) => part.text ?? '').join('\n');
  log(`tool ${name} ${result.isError ? 'refused' : 'ok'} ${text.slice(0, 400).replaceAll('\n', ' ')}`);
  if (result.isError) throw new Error(text || `T3 refused ${name}.`);
  return text;
}

let nextId = 0;
const waiting = new Map();
const request = (method, params) => new Promise((resolve, reject) => {
  const id = `agent-${++nextId}`;
  waiting.set(id, { resolve, reject });
  write({ id, method, params });
});

const stopped = new Set();

async function run(sessionId, steps) {
  for (const step of steps ?? []) {
    if (stopped.has(sessionId)) return 'cancelled';
    if (step.wait) {
      const until = Date.now() + step.wait;
      while (Date.now() < until && !stopped.has(sessionId)) await sleep(Math.min(250, until - Date.now()));
    } else if (step.say !== undefined) {
      update(sessionId, { sessionUpdate: 'agent_message_chunk', messageId: crypto.randomUUID(), content: { type: 'text', text: step.say } });
    } else if (step.command) {
      const toolCallId = crypto.randomUUID();
      update(sessionId, { sessionUpdate: 'tool_call', toolCallId, title: step.command, kind: 'execute', status: 'in_progress', rawInput: { command: step.command } });
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: step.output ?? '' } }] });
    } else if (step.approve) {
      const { command, title = command, then, otherwise } = step.approve;
      const toolCall = { toolCallId: crypto.randomUUID(), title, kind: 'execute', status: 'pending', rawInput: { command } };
      update(sessionId, { sessionUpdate: 'tool_call', ...toolCall });
      const answer = await request('session/request_permission', {
        sessionId, toolCall,
        options: [
          { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
          { optionId: 'no', name: 'Deny', kind: 'reject_once' },
        ],
      });
      const allowed = answer?.outcome?.outcome === 'selected' && answer.outcome.optionId !== 'no';
      log(`approval ${allowed ? 'allowed' : 'refused'} ${command}`);
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: toolCall.toolCallId, status: allowed ? 'completed' : 'failed' });
      const end = await run(sessionId, (allowed ? then : otherwise) ?? [
        { say: allowed ? 'Done, the command ran.\n\nDONE\nNeeds operator: none\nDefault: none' : 'I left it alone.\n\nDONE\nNeeds operator: none\nDefault: none' },
      ]);
      if (end) return end;
    } else if (step.ask) {
      const { question, options = [], then } = step.ask;
      const field = options.length ? { type: 'string', title: question, enum: options } : { type: 'string', title: question };
      const answer = await request('elicitation/create', {
        sessionId, mode: 'form', message: question,
        requestedSchema: { type: 'object', properties: { answer: field }, required: ['answer'] },
      });
      const said = answer?.action === 'accept' ? String(answer.content?.answer ?? '') : null;
      log(`question ${said === null ? 'not answered' : `answered ${said}`}`);
      const end = await run(sessionId, then ?? [
        { say: said === null ? 'I went on without an answer.\n\nDONE\nNeeds operator: none\nDefault: none' : `Thanks, I will use ${said}.\n\nDONE\nNeeds operator: none\nDefault: none` },
      ]);
      if (end) return end;
    } else if (step.tool) {
      const started = step.input?.task ?? step.input?.prompt ?? step.input?.message;
      if (step.script && started) scriptForPrompt(started, step.script);
      await callTool(step.tool, step.input ?? {});
    } else if (step.fail) {
      throw Object.assign(new Error(step.fail), { code: -32000 });
    }
  }
  return null;
}

const handlers = {
  initialize: async () => ({
    protocolVersion: 1,
    agentCapabilities: { loadSession: true, promptCapabilities: { image: true, audio: false, embeddedContext: true }, mcpCapabilities: { http: false, sse: false } },
    agentInfo: { name: 'rig-agent', title: 'Rig agent', version: '1.0.0' },
    authMethods: [],
  }),
  authenticate: async () => ({}),
  'session/new': async () => ({ sessionId: crypto.randomUUID() }),
  'session/load': async () => ({}),
  'session/resume': async () => ({}),
  'session/set_mode': async () => ({}),
  'session/set_model': async () => ({}),
  'session/set_config_option': async () => ({ configOptions: [] }),
  'session/prompt': async ({ sessionId, prompt = [] }) => {
    stopped.delete(sessionId);
    const text = prompt.filter((part) => part.type === 'text').map((part) => part.text).join('\n');
    log(`turn ${JSON.stringify(text.slice(-300))}`);
    return { stopReason: (await run(sessionId, nextScript(text))) ?? 'end_turn' };
  },
};

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.method === undefined) {
    const open = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) open?.reject(Object.assign(new Error(message.error.message), { code: message.error.code }));
    else open?.resolve(message.result);
    return;
  }
  if (message.method === 'session/cancel') {
    stopped.add(message.params?.sessionId);
    for (const open of waiting.values()) open.resolve({ outcome: { outcome: 'cancelled' }, action: 'cancel' });
    waiting.clear();
    return;
  }
  if (message.id === undefined) return;
  const handler = handlers[message.method];
  if (!handler) {
    write({ id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } });
    return;
  }
  try {
    write({ id: message.id, result: await handler(message.params ?? {}) });
  } catch (error) {
    log(`failed ${error.message}`);
    write({ id: message.id, error: { code: error.code ?? -32603, message: error.message } });
  }
});
process.stdin.on('end', () => process.exit(0));
