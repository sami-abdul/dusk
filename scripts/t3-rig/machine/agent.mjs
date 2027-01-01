// The rig's agent. It speaks the Agent Client Protocol on stdio. See steps.mjs.
import crypto from 'node:crypto';
import readline from 'node:readline';
import { log, nextScript, play } from './steps.mjs';

const write = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

let nextId = 0;
const waiting = new Map();
const request = (method, params) => new Promise((resolve, reject) => {
  const id = `agent-${++nextId}`;
  waiting.set(id, { resolve, reject });
  write({ id, method, params });
});

/** The turn each session is in. A turn that was stopped stays stopped when the next one starts. */
const turns = new Map();

function speaker(sessionId, turn) {
  const update = (body) => write({ method: 'session/update', params: { sessionId, update: body } });
  return {
    stopped: () => turns.get(sessionId) !== turn,
    say(text) {
      const messageId = crypto.randomUUID();
      // Real agents send a message in many pieces. T3 keeps 65,536 characters of one at most.
      for (const piece of text.match(/[^]{1,8000}/gu) ?? ['']) {
        update({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: piece } });
      }
    },
    show(rawInput, rawOutput) {
      const toolCallId = crypto.randomUUID();
      update({ sessionUpdate: 'tool_call', toolCallId, title: 'mcp__t3-code__send_to_user', kind: 'other', status: 'in_progress', rawInput });
      update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', rawOutput });
    },
    command(command, output) {
      const toolCallId = crypto.randomUUID();
      update({ sessionUpdate: 'tool_call', toolCallId, title: command, kind: 'execute', status: 'in_progress', rawInput: { command } });
      update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: output } }] });
    },
    async approve(command) {
      const toolCall = { toolCallId: crypto.randomUUID(), title: command, kind: 'execute', status: 'pending', rawInput: { command } };
      update({ sessionUpdate: 'tool_call', ...toolCall });
      const answer = await request('session/request_permission', {
        sessionId, toolCall,
        options: [
          { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
          { optionId: 'no', name: 'Deny', kind: 'reject_once' },
        ],
      });
      const allowed = answer?.outcome?.outcome === 'selected' && answer.outcome.optionId !== 'no';
      update({ sessionUpdate: 'tool_call_update', toolCallId: toolCall.toolCallId, status: allowed ? 'completed' : 'failed' });
      return allowed;
    },
    async ask(question, options, form) {
      const field = options.length ? { type: 'string', title: question, enum: options } : { type: 'string', title: question };
      const answer = await request('elicitation/create', {
        sessionId, mode: 'form', message: question,
        requestedSchema: { type: 'object', ...(form ?? { properties: { answer: field }, required: ['answer'] }) },
      });
      if (answer?.action !== 'accept') return null;
      return form ? JSON.stringify(answer.content ?? {}) : String(answer.content?.answer ?? '');
    },
  };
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
    const turn = crypto.randomUUID();
    turns.set(sessionId, turn);
    const text = prompt.filter((part) => part.type === 'text').map((part) => part.text).join('\n');
    log(`turn ${JSON.stringify(text.slice(-300))}`);
    return { stopReason: (await play(nextScript(text), speaker(sessionId, turn))) ? 'end_turn' : 'cancelled' };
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
    turns.delete(message.params?.sessionId);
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
    write({ id: message.id, error: { code: error.code ?? -32000, message: error.message } });
  }
});
process.stdin.on('end', () => process.exit(0));
