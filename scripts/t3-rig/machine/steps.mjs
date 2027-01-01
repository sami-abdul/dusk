// What the rig's agents do in a turn. T3 starts them like any agent, so the threads, runs,
// approvals, questions and failures they cause are T3's own. They have no model and no network: what
// they say comes from a script the rig wrote for that thread before the turn began.
//
// A script is a list of steps, run in order:
//   { say: "text" }                                  a message from the agent
//   { show: "text" }                                 shows the text with send_to_user
//   { command: "npm test", output: "ok" }            a command it ran
//   { approve: { command, then: [], otherwise: [] } }  asks to run a command and waits
//   { ask: { question, options: [], then: [] } }     asks the person a question and waits. With
//                                                    `form: { properties, required }`, the fields as JSON
//                                                    Schema, it asks several things at once
//   { tool: "delegate_task", input: {}, script: [] } calls one of T3's own tools; `script` is what
//                                                    the thread that tool starts will do
//   { wait: 1500 }                                   works for that many milliseconds
//   { fail: "text" }                                 ends the run as failed
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const DIR = process.env.RIG_AGENT_DIR ?? '/rig-agent';
const THREAD = process.env.T3CODE_THREAD_ID ?? '';
const ended = (text) => `${text}\n\nDONE\nNeeds operator: none\nDefault: none`;

export function log(line) {
  try {
    fs.appendFileSync(path.join(DIR, 'agent.log'), `${new Date().toISOString()} ${THREAD || '-'} ${line}\n`);
  } catch {
    // The log is a help for people. A full disk must not stop the agent.
  }
}

/** What an agent answers when the rig wrote no script for the turn. */
const DEFAULT = [{ wait: 400 }, { say: ended('Got it. I made that change and checked it.') }];

/**
 * Takes the next script written for this thread, else one written for a prompt with this text. A
 * script for one turn goes before one for every turn, and of those the newest counts.
 */
export function nextScript(prompt) {
  const own = path.join(DIR, 'threads', encodeURIComponent(THREAD || 'none'));
  for (const [dir, wanted] of [[own, () => true], [path.join(DIR, 'prompts'), (script) => prompt.includes(script.prompt)]]) {
    let names = [];
    try {
      names = fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort();
    } catch {
      continue;
    }
    let always;
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        const script = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!wanted(script)) continue;
        if (script.always) {
          always = script.steps;
          continue;
        }
        fs.renameSync(file, `${file}.used`);
        return script.steps;
      } catch {
        // Another agent process took it, or it is still being written.
      }
    }
    if (always) return always;
  }
  return DEFAULT;
}

/** Leaves a script for the thread a tool is about to start, which has no ID yet. */
function scriptForPrompt(prompt, steps) {
  const dir = path.join(DIR, 'prompts');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${Date.now()}-${crypto.randomUUID()}`);
  fs.writeFileSync(file, JSON.stringify({ prompt, steps }));
  fs.renameSync(file, `${file}.json`);
}

let toolSession;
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
        ...(toolSession ? { 'mcp-session-id': toolSession, 'mcp-protocol-version': '2025-06-18' } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', ...body }),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`T3's tools answered ${response.status}: ${text.slice(0, 300)}`);
    toolSession ??= response.headers.get('mcp-session-id') ?? undefined;
    if (body.id === undefined) return undefined;
    const frames = text.startsWith('{') ? [text] : text.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5));
    const answer = frames.map((frame) => JSON.parse(frame)).find((frame) => frame.id === body.id);
    if (!answer || answer.error) throw new Error(answer?.error?.message ?? 'T3 gave no answer.');
    return answer.result;
  };
  if (!toolSession) {
    await post({ id: ++id, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'rig-agent', version: '1.0.0' } } });
    await post({ method: 'notifications/initialized' });
  }
  const result = await post({ id: ++id, method: 'tools/call', params: { name, arguments: input } });
  const text = (result.content ?? []).map((part) => part.text ?? '').join('\n');
  log(`tool ${name} ${result.isError ? 'refused' : 'ok'} ${text.slice(0, 400).replaceAll('\n', ' ')}`);
  if (result.isError) throw new Error(text || `T3 refused ${name}.`);
  return result;
}

/**
 * Runs a script. `agent` speaks the protocol T3 started this program with: `say`, `command`,
 * `approve` and `ask`, with `stopped` true once the person ended the turn. False means they did.
 */
export async function play(steps, agent) {
  for (const step of steps ?? []) {
    if (agent.stopped()) return false;
    if (step.wait) {
      const until = Date.now() + step.wait;
      while (Date.now() < until && !agent.stopped()) await new Promise((resolve) => setTimeout(resolve, Math.min(250, until - Date.now())));
    } else if (step.say !== undefined) {
      agent.say(step.say);
    } else if (step.show !== undefined) {
      const input = { message: step.show };
      agent.show(input, await callTool('send_to_user', input));
    } else if (step.command) {
      agent.command(step.command, step.output ?? '');
    } else if (step.approve) {
      const { command, then, otherwise, ...more } = step.approve;
      const allowed = await agent.approve(command, more);
      const label = command ?? more.tool ?? more.title ?? 'approval';
      log(`approval ${allowed ? 'allowed' : 'refused'} ${label}`);
      const next = (allowed ? then : otherwise) ?? [{ say: ended(allowed ? 'Done, the command ran.' : 'I left it alone.') }];
      if (!(await play(next, agent))) return false;
    } else if (step.ask) {
      const { question, options = [], form, then } = step.ask;
      const said = await agent.ask(question, options, form);
      log(`question ${said === null ? 'not answered' : `answered ${said}`}`);
      const next = then ?? [{ say: ended(said === null ? 'I went on without an answer.' : `Thanks, I will use ${said}.`) }];
      if (!(await play(next, agent))) return false;
    } else if (step.tool) {
      const started = step.input?.task ?? step.input?.prompt ?? step.input?.message;
      if (step.script && started) scriptForPrompt(started, step.script);
      await callTool(step.tool, step.input ?? {});
    } else if (step.fail) {
      throw new Error(step.fail);
    }
  }
  return !agent.stopped();
}
