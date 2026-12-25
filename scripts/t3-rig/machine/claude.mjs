#!/usr/bin/env node
// A stand-in for the `claude` CLI: speaks the Claude Agent SDK stream-json stdio protocol
// that T3 starts for `claudeAgent` threads. No network, no real model; what each turn does
// comes from steps.mjs.
import crypto from 'node:crypto';
import readline from 'node:readline';
import { log, nextScript, play } from './steps.mjs';

const VERSION = '2.1.305';
const args = process.argv.slice(2);
if (args.includes('--version') || args.includes('-v')) {
  console.log(`${VERSION} (Claude Code)`);
  process.exit(0);
}
if (args.includes('--help') || args.includes('-h')) {
  console.log('Usage: claude [options]');
  process.exit(0);
}

const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const sessionId = crypto.randomUUID();
const cwd = process.cwd();
let model = 'claude-sonnet-5-5';
const modelFlag = args.find((one) => one.startsWith('--model='));
if (modelFlag) model = modelFlag.slice('--model='.length);
else if (args.includes('--model') && args[args.indexOf('--model') + 1]) model = args[args.indexOf('--model') + 1];

// One-shot `-p` invocation (e.g. T3 title generation).
if (args.includes('-p') || args.includes('--print')) {
  let prompt = '';
  if (!process.stdin.isTTY) {
    for await (const part of process.stdin) prompt += part;
  }
  const result = {
    type: 'result', subtype: 'success', is_error: false, duration_ms: 10, duration_api_ms: 10,
    num_turns: 1, result: prompt.trim().slice(0, 60) || 'ok', session_id: sessionId, total_cost_usd: 0,
    usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    uuid: crypto.randomUUID(),
  };
  write(result);
  process.exit(0);
}

let nextReq = 0;
const waiting = new Map();
let activeTurn = null;
let interrupted = false;

function sendControlRequest(request) {
  return new Promise((resolve) => {
    const id = `req_${++nextReq}_${crypto.randomUUID().slice(0, 8)}`;
    waiting.set(id, resolve);
    write({ type: 'control_request', request_id: id, request });
  });
}

function respondControl(requestId, response) {
  write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
}

function extractText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((part) => part?.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('\n');
}

function speaker(turnId, promptUuid) {
  let lastSaid = '';
  const assistant = (content, stopReason = 'end_turn') => write({
    type: 'assistant',
    session_id: sessionId,
    parent_tool_use_id: null,
    uuid: crypto.randomUUID(),
    user_message_uuid: promptUuid,
    message: {
      id: `msg_${crypto.randomUUID()}`,
      type: 'message',
      role: 'assistant',
      model,
      content,
      stop_reason: stopReason,
      stop_sequence: null,
      usage: { input_tokens: 5, output_tokens: 5 },
    },
  });
  const toolResult = (toolUseId, text, isError, extra) => write({
    type: 'user',
    session_id: sessionId,
    parent_tool_use_id: null,
    uuid: crypto.randomUUID(),
    user_message_uuid: promptUuid,
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: toolUseId, content: text, is_error: isError }],
    },
    ...(extra ? { tool_use_result: extra } : {}),
  });
  return {
    lastSaid: () => lastSaid,
    stopped: () => interrupted || activeTurn !== turnId,
    say(text) {
      lastSaid = text;
      assistant([{ type: 'text', text }]);
    },
    command(command, output) {
      const id = `toolu_${crypto.randomUUID().replaceAll('-', '').slice(0, 24)}`;
      assistant([{ type: 'tool_use', id, name: 'Bash', input: { command } }], 'tool_use');
      toolResult(id, output ?? '', false);
    },
    async approve(command, opts = {}) {
      const toolName = opts.tool ?? 'Bash';
      const input = opts.input ?? { command, ...(opts.description ? { description: opts.description } : {}) };
      const toolUseId = opts.toolUseId ?? `toolu_${crypto.randomUUID().replaceAll('-', '').slice(0, 24)}`;
      if (opts.emitToolUse !== false) {
        assistant([{ type: 'tool_use', id: toolUseId, name: toolName, input }], 'tool_use');
      }
      const reply = await sendControlRequest({
        subtype: 'can_use_tool',
        tool_name: toolName,
        input,
        tool_use_id: toolUseId,
        ...(opts.title !== undefined ? { title: opts.title } : {}),
        ...(opts.description !== undefined ? { description: opts.description } : {}),
        ...(opts.decisionReason !== undefined ? { decision_reason: opts.decisionReason } : {}),
        ...(opts.suggestions !== undefined ? { permission_suggestions: opts.suggestions } : {}),
      });
      const allowed = reply?.behavior === 'allow';
      if (opts.emitToolUse !== false) {
        toolResult(
          toolUseId,
          allowed ? (opts.result ?? 'ok') : (reply?.message ?? 'User declined tool execution.'),
          !allowed,
          allowed ? opts.toolUseResult : undefined,
        );
      }
      return allowed;
    },
    async ask(question, options = []) {
      const toolUseId = `toolu_${crypto.randomUUID().replaceAll('-', '').slice(0, 24)}`;
      const input = {
        questions: [{
          question,
          header: 'Question',
          multiSelect: false,
          options: options.map((label) => ({ label, description: label })),
        }],
      };
      assistant([{ type: 'tool_use', id: toolUseId, name: 'AskUserQuestion', input }], 'tool_use');
      const reply = await sendControlRequest({ subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input, tool_use_id: toolUseId });
      const answers = reply?.updatedInput?.answers ?? {};
      const first = Object.values(answers)[0];
      toolResult(toolUseId, String(first ?? ''), reply?.behavior !== 'allow');
      return reply?.behavior === 'allow' ? String(first ?? '') : null;
    },
  };
}

let queue = Promise.resolve();
function runTurn(message) {
  queue = queue.then(async () => {
    const turnId = crypto.randomUUID();
    activeTurn = turnId;
    interrupted = false;
    const promptUuid = typeof message.uuid === 'string' ? message.uuid : crypto.randomUUID();
    const text = extractText(message.message?.content);
    log(`claude turn ${JSON.stringify(text.slice(-300))}`);
    const agent = speaker(turnId, promptUuid);
    let ok = true;
    let errorMessage = null;
    try {
      ok = await play(nextScript(text), agent);
    } catch (error) {
      ok = false;
      errorMessage = error.message;
    }
    if (activeTurn === turnId) activeTurn = null;
    if (errorMessage) {
      write({
        type: 'result', subtype: 'error_during_execution', is_error: true, duration_ms: 20, duration_api_ms: 20,
        num_turns: 1, errors: [errorMessage], session_id: sessionId, total_cost_usd: 0,
        usage: { input_tokens: 10, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        uuid: crypto.randomUUID(), user_message_uuid: promptUuid,
      });
    } else {
      write({
        type: 'result', subtype: 'success', is_error: false, duration_ms: 20, duration_api_ms: 20,
        num_turns: 1, result: agent.lastSaid(), session_id: sessionId, total_cost_usd: 0,
        ...(ok ? {} : { terminal_reason: 'aborted_tools' }),
        usage: { input_tokens: 10, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        uuid: crypto.randomUUID(), user_message_uuid: promptUuid,
      });
    }
  });
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.type === 'control_response') {
    const id = message.response?.request_id;
    const resolve = waiting.get(id);
    if (resolve) {
      waiting.delete(id);
      resolve(message.response?.subtype === 'success' ? message.response.response : { behavior: 'deny' });
    }
    return;
  }
  if (message.type === 'control_cancel_request') {
    const resolve = waiting.get(message.request_id);
    if (resolve) {
      waiting.delete(message.request_id);
      resolve({ behavior: 'deny', message: 'Cancelled' });
    }
    return;
  }
  if (message.type === 'control_request') {
    const subtype = message.request?.subtype;
    if (subtype === 'initialize') {
      respondControl(message.request_id, {
        commands: [],
        output_style: 'default',
        available_output_styles: ['default'],
        models: [
          { value: 'claude-sonnet-5-5', displayName: 'Claude Sonnet 5.5', description: 'Rig Claude model' },
          { value: 'claude-sonnet-5-6', displayName: 'Claude Sonnet 5.6', description: 'Rig Claude model' },
        ],
        account: { email: 'dana@example.test', subscriptionType: 'max', tokenSource: 'oauth' },
        claude_code_version: VERSION,
        mcp_servers_applied: true,
        managed_settings_applied: true,
        hook_on_failure_supported: true,
        hooks_applied: true,
        plugins_applied: true,
      });
      write({
        type: 'system', subtype: 'init', session_id: sessionId, cwd, model,
        tools: ['Bash', 'Edit', 'Read', 'Agent'], permissionMode: 'default', mcp_servers: [],
        apiKeySource: 'none', claude_code_version: VERSION, uuid: crypto.randomUUID(),
      });
    } else if (subtype === 'interrupt') {
      interrupted = true;
      for (const resolve of waiting.values()) resolve({ behavior: 'deny', message: 'Interrupted' });
      waiting.clear();
      respondControl(message.request_id, {});
    } else if (subtype === 'set_model') {
      if (typeof message.request?.model === 'string') model = message.request.model;
      respondControl(message.request_id, {});
    } else if (subtype === 'mcp_set_servers') {
      respondControl(message.request_id, { added: [], removed: [], errors: {} });
    } else if (typeof subtype === 'string' && subtype.includes('usage')) {
      respondControl(message.request_id, { rate_limits_available: false, rate_limits: {} });
    } else {
      respondControl(message.request_id, {});
    }
    return;
  }
  if (message.type === 'user') {
    runTurn(message);
  }
});
process.stdin.on('end', () => process.exit(0));
