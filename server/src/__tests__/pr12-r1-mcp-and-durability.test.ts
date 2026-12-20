import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as dispatch from '../actions/t3-dispatch.js';
import * as t3 from '../collectors/t3.js';
import * as runtime from '../collectors/t3-runtime-requests.js';
import { createApp } from '../index.js';
import { getProviderCatalog, ProviderCatalogService } from '../services/provider-catalog.js';
import { createDefaultT3McpTransport, T3McpClient, type T3McpTransport } from '../services/t3-mcp.js';
import type { InboxCard, ThreadMessageItem } from '../types.js';

const threadId = 'thread-one';
const requestId = 'request-one';
const questions = [{ id: 'target', question: 'Choose a target' }];
const hash = (input: unknown) => runtime.computeQuestionsHash(runtime.normalizeRuntimeQuestions(input));
const expectedQuestionsHash = hash(questions);
const read = { threadId, requestId, type: 'user_input_request', questions };
const jsonBlock = (value: unknown) => ({ type: 'text', text: JSON.stringify(value) });
const textResult = (value: unknown) => ({ content: [jsonBlock(value)] });
const now = new Date(Date.now() - 30_000).toISOString();
const file = (name: string) => path.join(dir, name);
const writeJson = (name: string, data: unknown) => fs.writeFileSync(file(name), JSON.stringify(data));
const endpoint = 'http://127.0.0.1/mcp';
let dir: string;
let projection: DatabaseSync | undefined;
let server: Awaited<ReturnType<typeof createApp>> | undefined;

function transport(tool: (action: string, args: Record<string, unknown>) => unknown): T3McpTransport {
  return {
    resolveMcpUrl: async () => endpoint,
    async postJson(_url, _headers, body) {
      const { method, params, id } = JSON.parse(body);
      if (method === 'notifications/initialized') return { status: 202, headers: {}, body: '' };
      const result = method === 'initialize'
        ? { protocolVersion: '2025-06-18' }
        : tool(params.arguments.action ?? params.name, params.arguments);
      return { status: 200, headers: {}, body: JSON.stringify({ jsonrpc: '2.0', id, result }) };
    },
  };
}

async function open(mcpTransport = transport(() => ({})), dbPath = ':memory:') {
  await server?.app.close();
  server = await createApp({
    dbPath, disableTimer: true, mcpTransport, uploadsDir: dir,
    configOverride: {
      apiToken: null, excludeThreadTitlePatterns: [], t3DataDir: dir, t3CliBin: file('fixture-cli.cjs'),
      t3HistoryBin: file('history.cjs'), vaultDir: dir, wattsonDir: dir,
    },
  });
  return server;
}

function cardInput(): Omit<InboxCard, 'updatedAt'> {
  return {
    id: 'card-one', threadId, fingerprint: 'first', kind: 'decision', status: 'open',
    workspace: 'test', priority: 'normal', basePriority: 'normal', score: 40,
    title: 'Choose', summary: 'Choose', body: 'Choose', recommendedDefault: null,
    defaultDeadlinePkt: null, askMessageId: 'ask-one', reversibleDefault: false,
    items: [{ ask: 'Choose', defaultAction: '', reversible: false, deadlinePkt: null }],
    threadTitle: 'Test', threadLink: null, sourceRef: null, sender: null, channel: null,
    buriedTurns: 0, askCreatedAt: now, snoozedUntil: null, resolvedAt: null,
    resolutionNote: null, appliedRuleIds: [], metadata: {},
  };
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-r1-'));
  vi.stubEnv('COMMAND_INBOX_CONFIG', file('fixture.json'));
  writeJson('fixture.json', { t3EnvironmentId: 'test', t3DataDir: dir });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await server?.app.close();
  server = undefined;
  projection?.close();
  projection = undefined;
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('pending request validation across MCP representations', () => {
  async function pending(overrides: Record<string, unknown>) {
    const calls: string[] = [];
    const lookup = vi.spyOn(runtime, 'lookupT3RuntimeRequest').mockResolvedValue({
      found: true, type: 'user_input_request', requestId, questionsHash: expectedQuestionsHash, terminal: false,
    });
    const results: Record<string, unknown> = {
      read: textResult({ result: { payload: { request: read } } }),
      respond: { structuredContent: { responded: true } },
      list: { requestIds: [] },
      ...overrides,
    };
    const { app, store } = await open(transport((action) => {
      calls.push(action);
      if (results[action] instanceof Error) throw results[action];
      return results[action];
    }));
    const { card } = store.upsertCard({
      ...cardInput(), metadata: { t3RuntimeRequest: { ...read, questionsHash: expectedQuestionsHash } },
    });
    const post = () => app.inject({
      method: 'POST', url: '/api/threads/thread-one/requests/request-one/respond',
      payload: { answers: { target: 'test' }, expectedQuestionsHash, clientRequestId: 'answer' },
    });
    return { post, calls, lookup, state: () => store.getCardById(card.id)?.status };
  }

  it.each([
    ['failed read', { ...read, ok: false }, 502],
    ['failure inside content', { structuredContent: read, content: [jsonBlock({ data: { success: false } })] }, 502],
    ['nested error', { ...read, payload: { result: { error: 'failed' } } }, 502],
    ['empty payload', { ...read, payload: {} }, 502],
    ['no payload', {}, 409],
    ['replaced request', { ...read, data: { request: { requestId: 'other' } } }, 409],
    ['other turn item', textResult({ ...read, payload: { turnItemId: 'other' } }), 409],
    ['outer request conflict', { requestId: 'other', structuredContent: read }, 409],
    ['outer thread conflict', { threadId: 'other', structuredContent: read }, 409],
    ['nested thread conflict', { ...read, result: { payload: { request: { threadId: 'other' } } } }, 409],
    ['contradictory second block', { content: [jsonBlock(read), jsonBlock({ threadId: 'other' })] }, 409],
    ['permission', { ...read, kind: 'permission' }, 400],
    ['approval', { type: 'approval_request', request: read }, 400],
    ['nested permission', { ...read, result: { requestKind: 'permission' } }, 400],
    ['nested secret', { structuredContent: read, ...textResult({ data: { type: 'secret_request' } }) }, 400],
    ['changed response hash', { ...read, result: { questionsHash: hash(['other']) } }, 409],
    ['missing questions', { requestId, questionsHash: expectedQuestionsHash }, 409],
    ['empty questions', { requestId, questions: [], questionsHash: hash(['other']) }, 409],
    ['invalid questions', { ...read, questions: [...questions, {}] }, 409],
    ['replaced text', { ...read, data: { questions: ['Other'] } }, 409],
  ] as const)('does not dispatch on %s', async (_name, result, code) => {
    const { post, calls, state } = await pending({ read: result });
    const res = await post();
    expect(res.statusCode).toBe(code);
    if (code === 400) expect(res.json().requiresT3Action).toBe(true);
    expect(calls).toEqual(['read']);
    expect(state()).toBe('open');
  });

  it.each([
    { ok: false }, { responded: false }, { success: false }, { error: 'failed' },
    { requestId: 'other' }, { threadId: 'other' }, { turnItemId: 'other' }, { questionsHash: hash(['other']) },
  ])('does not trust a positive respond with a contradictory nested result %j', async (negative) => {
    const { post, calls, state } = await pending({
      respond: { structuredContent: { ok: true, threadId }, ...textResult({ data: { result: negative } }) },
    });
    expect((await post()).statusCode).toBe(502);
    expect(calls).toEqual(['read', 'respond']);
    expect(state()).toBe('open');
  });

  it.each([
    { requestIds: [], threadId: 'other' },
    { requestIds: [], data: { items: [{ threadId: 'other', requestId: 'another' }] } },
    { requestIds: [], result: { ok: false } },
    { structuredContent: { requestIds: [] }, ...textResult({ payload: { error: 'unavailable' } }) },
    { requestIds: [], data: { requestIds: [requestId] } },
    { requestIds: [], items: [{}] },
    { requestIds: [requestId] },
    { success: false },
    {},
    new Error('lost list'),
  ])('keeps the card open on missing, wrong or negative list evidence %j', async (list) => {
    const { post, calls, state, lookup } = await pending({ list });
    lookup.mockResolvedValueOnce({ found: true, requestId, questionsHash: expectedQuestionsHash })
      .mockResolvedValue({ found: true, requestId, questionsHash: expectedQuestionsHash, terminal: true });
    const res = await post();
    expect(res.json()).toMatchObject({ stillPending: true, resolved: false });
    expect(calls).toEqual(['read', 'respond', 'list']);
    expect(state()).toBe('open');
  });

  it('closes only with matching nested read, acknowledgement and list evidence', async () => {
    const { post, state } = await pending({
      respond: textResult({ result: { responded: true, threadId, requestId } }),
      list: textResult({ payload: { threadId, requestIds: [] } }),
    });
    expect((await post()).json()).toMatchObject({ stillPending: false, resolved: true });
    expect(state()).toBe('done');
  });
});

const settleUrl = '/api/threads/thread-one/settle';

describe('MCP transport and settlement', () => {
  it('cancels an open SSE stream at the first complete matching RPC, across chunk and UTF-8 boundaries', async () => {
    const cancel = vi.fn();
    const bytes = new TextEncoder().encode(
      'data: {"jsonrpc":"2.0","id":2,"result":{"wrong":true}}\r\n\r\n' +
      'event: message\r\ndata: {"jsonrpc":"2.0","id":7,\r\ndata: "result":{"value":"✓"}}\r\n\r\n'
    );
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        // Deliberately never close the stream.
      },
      cancel,
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(stream, {
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
    }));
    const result = await createDefaultT3McpTransport().postJson(endpoint, {}, '{"id":7}', 1_000);
    expect(result.body).toContain('✓');
    expect(result.body).not.toContain('wrong');
    expect(cancel).toHaveBeenCalledOnce();
    expect(stream.locked).toBe(false);
  }, 2500);

  it('uses the default CLI transport for scoped session issuance, refresh and revocation', async () => {
    fs.writeFileSync(file('fixture-cli.cjs'), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(__dirname + '/calls', JSON.stringify(args) + '\\n');
if (args[0] === 'mcp' && args.includes('--json')) {
  console.log(JSON.stringify({ url: 'http://127.0.0.1/mcp' }));
} else if (args[2] === 'issue') {
  console.log(JSON.stringify({ token: require('node:crypto').randomUUID(), sessionId: 'issued' }));
} else if (args[2] !== 'revoke') process.exitCode = 1;
`, { mode: 0o700 });
    let attempts = 0;
    const calls = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const rpc = JSON.parse(String(init?.body));
      if (!new Headers(init?.headers).has('authorization')) return new Response(null, { status: 401 });
      if (rpc.method === 'notifications/initialized') return new Response(null, { status: 202 });
      if (rpc.method === 'tools/call' && ++attempts === 1) return new Response(null, { status: 404 });
      const result = rpc.method === 'initialize' ? { protocolVersion: '2025-06-18' } : { settled: true };
      return Response.json({ jsonrpc: '2.0', id: rpc.id, result });
    });
    const { app } = await open(createDefaultT3McpTransport());
    const res = await app.inject({ method: 'POST', url: settleUrl });
    expect(res.statusCode).toBe(200);
    expect(attempts).toBe(2);
    expect(calls).toHaveBeenCalledTimes(7);
    await app.close();
    server = undefined;
    const commands = fs.readFileSync(file('calls'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    expect(commands.at(-2)).toEqual(expect.arrayContaining([
      'auth', 'session', 'issue', '--scope', 'orchestration:read', 'orchestration:operate',
    ]));
    expect(commands.at(-1)).toEqual(['auth', 'session', 'revoke', 'issued']);
  });

  it.each([401, 404])('negotiates scoped auth and retries Settle after HTTP %i', async (stale) => {
    const token = randomUUID();
    const issueSessionToken = vi.fn(async () => ({ token, sessionId: 'auth-session' }));
    const revokeSession = vi.fn(async () => {});
    let initialized = 0;
    let toolCalls = 0;
    const { app, store } = await open({
      resolveMcpUrl: async () => endpoint,
      issueSessionToken, revokeSession,
      async postJson(_url, headers, body) {
        const { method, id, params } = JSON.parse(body);
        if (headers.Authorization !== 'Bearer ' + token) return { status: 401, headers: {}, body: '' };
        if (method === 'initialize') {
          initialized++;
          return {
            status: 200, headers: { 'mcp-session-id': 'session-' + initialized },
            body: JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: '2025-06-18' } }),
          };
        }
        if (method === 'notifications/initialized') return { status: 202, headers: {}, body: '' };
        expect(headers['mcp-session-id']).toBe('session-' + initialized);
        expect(params).toEqual({ name: 't3_thread_organize', arguments: { action: 'settle', threadId } });
        if (++toolCalls === 1) return { status: stale, headers: {}, body: '' };
        return {
          status: 200, headers: {},
          body: JSON.stringify({ jsonrpc: '2.0', id, result: textResult({ result: { threadId, settled: true } }) }),
        };
      },
    });
    store.upsertCard(cardInput());
    expect((await app.inject({ method: 'POST', url: settleUrl })).statusCode).toBe(200);
    expect(store.listCards('open')).toHaveLength(0);
    expect(initialized).toBe(2);
    expect(toolCalls).toBe(2);
    expect(issueSessionToken).toHaveBeenCalledTimes(stale === 401 ? 2 : 1);
    await app.close();
    server = undefined;
    expect(revokeSession).toHaveBeenCalledOnce();
  });

  it.each([
    { ok: false }, { settled: false }, { success: false }, { error: 'no' }, { threadId: 'other' },
  ])('leaves work open when Settle includes %j', async (negative) => {
    const { app, store } = await open(transport(() => ({
      structuredContent: { settled: true, threadId },
      content: [jsonBlock({ payload: { data: { result: negative } } })],
    })));
    store.upsertCard(cardInput());
    expect((await app.inject({ method: 'POST', url: settleUrl })).statusCode).toBe(502);
    expect(store.listCards('open')).toHaveLength(1);
  });

  it.each(['SIGTERM', 'SIGINT'] as const)('revokes the issued session before exiting on %s', async (signal) => {
    // Signal only the child. It uses the real Fastify lifecycle and a synthetic MCP session.
    const code = `
      import { createApp, installShutdownHandlers } from './src/index.ts';
      const { app } = await createApp({
        dbPath: ':memory:', disableTimer: true, configOverride: { apiToken: null },
        mcpTransport: {
          resolveMcpUrl: async () => 'http://127.0.0.1/mcp',
          issueSessionToken: async () => ({ token: crypto.randomUUID(), sessionId: 'issued' }),
          revokeSession: async (_, id) => {
            await new Promise(resolve => setTimeout(resolve, 10));
            process.send('revoked-' + id);
          },
          async postJson(_, headers, raw) {
            if (!headers.Authorization) return { status: 401, headers: {}, body: '' };
            const { id } = JSON.parse(raw);
            return { status: 200, headers: {}, body: JSON.stringify({ jsonrpc: '2.0', id,
              result: { protocolVersion: '2025-06-18', providers: [] } }) };
          },
        },
      });
      installShutdownHandlers(app);
      await app.listen({ port: 0, host: '127.0.0.1' });
      await app.inject('/api/providers/catalog');
      process.send('ready');
    `;
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', code], {
      cwd: path.resolve(import.meta.dirname, '../..'),
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      env: { ...process.env, COMMAND_INBOX_CONFIG: file('fixture.json') },
    });
    const messages: unknown[] = [];
    let stderr = '';
    child.stderr!.on('data', (chunk) => { stderr += chunk; });
    const exited = new Promise<number | null>((resolve, reject) => {
      child.once('exit', resolve);
      child.once('error', reject);
    });
    child.on('message', (message) => {
      messages.push(message);
      if (message === 'ready') child.kill(signal);
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 8_000);
    try {
      expect(await exited, stderr).toBe(0);
      expect(messages).toEqual(['ready', 'revoked-issued']);
    } finally {
      clearTimeout(timer);
    }
  }, 10_000);
});

// Stock T3 history is read-only. Run the real collector SQL against a private projection.
function fixtureProjection() {
  fs.writeFileSync(file('history.cjs'), `#!/usr/bin/env node
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(require('node:path').join(__dirname, 'statev2.sqlite'), { readOnly: true });
const rows = db.prepare(process.argv.at(-1)).all().slice(0, 400);
db.close();
process.stdout.write(JSON.stringify(rows));
`, { mode: 0o700 });
  projection = new DatabaseSync(file('statev2.sqlite'));
  projection.exec(`
    CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, provider_instance_id TEXT, default_provider TEXT,
      updated_at TEXT, payload_json TEXT, archived_at TEXT, deleted_at TEXT
    );
    CREATE TABLE orchestration_v2_projection_turn_items (
      turn_item_id TEXT PRIMARY KEY, thread_id TEXT, type TEXT, status TEXT, updated_at TEXT, payload_json TEXT
    );
    CREATE TABLE orchestration_v2_projection_messages (
      message_id TEXT PRIMARY KEY, thread_id TEXT, role TEXT, created_at TEXT, payload_json TEXT
    );
    CREATE TABLE orchestration_v2_projection_runs (
      run_id TEXT, thread_id TEXT, provider_instance_id TEXT, provider TEXT, status TEXT, requested_at TEXT,
      completed_at TEXT, payload_json TEXT
    );
    CREATE TABLE orchestration_v2_projection_subagents (
      thread_id TEXT, subagent_id TEXT, payload_json TEXT, status TEXT, updated_at TEXT
    );
    CREATE TABLE projection_projects (
      project_id TEXT, title TEXT, default_model_selection_json TEXT, deleted_at TEXT, archived_at TEXT
    );
  `);
  projection.prepare('INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)')
    .run(threadId, 'project-one', 'Test', 'provider', 'codex', now, JSON.stringify({ createdBy: 'user' }));
  return projection;
}

describe('sync reconciliation', () => {
  it('reopens a completed turn only for a replacement ask on warm sync and after restart', async () => {
    const db = fixtureProjection();
    const seed = (question: string) => db.prepare(
      "INSERT OR REPLACE INTO orchestration_v2_projection_turn_items VALUES (?, ?, 'user_input_request', 'pending', ?, ?)"
    ).run('turn-one', threadId, now, JSON.stringify({ requestId, questions: [question] }));
    const run = () => open(undefined, file('inbox.sqlite'));
    let instance = await run();
    const sync = () => instance.sync.syncT3Fast({ force: true });
    seed('First ask');
    await sync();
    const first = instance.store.listCards('open')[0];
    expect(first.summary).toBe('First ask');
    for (const question of ['Warm replacement', 'After restart']) {
      instance.store.updateCardStatus(first.id, 'done', { resolutionNote: 't3_request_completed' });
      await sync();
      expect(instance.store.listCards('open')).toEqual([]);
      seed(question);
      if (question === 'After restart') instance = await run();
      await sync();
      const fresh = instance.store.getCardById(first.id);
      expect(fresh).toMatchObject({
        status: 'open', resolvedAt: null, resolutionNote: null, title: 'Test: ' + question,
        body: question, summary: question, items: [{ ask: question }],
        metadata: { t3RuntimeRequest: { requestId, questionsHash: hash([question]), status: 'pending' } },
      });
      const cold = await runtime.collectT3RuntimeRequests(instance.config);
      expect(fresh).toMatchObject(cold.cards[0]);
    }
  }, 15_000);

  it('detects changed ask text on legacy native cards without a hash', async () => {
    const { store } = await open();
    const original = { ...cardInput(), metadata: { t3RuntimeRequest: { turnItemId: requestId } } };
    store.upsertCard(original);
    store.updateCardStatus(original.id, 'done', { resolutionNote: 't3_request_completed' });
    const { card, isNew } = store.upsertCard({ ...original, items: [{ ...original.items[0], ask: 'Next' }] });
    expect(isNew).toBe(true);
    expect(card).toMatchObject({ status: 'open', resolvedAt: null, resolutionNote: null, items: [{ ask: 'Next' }] });
    store.updateCardStatus(original.id, 'done', { resolutionNote: 't3_request_completed' });
    const metadata = { t3RuntimeRequest: { turnItemId: requestId, questions: ['Updated text'] } };
    expect(store.upsertCard({ ...card, status: 'open', metadata }).card.status).toBe('open');
  });

  it('blocks stale fast passes after a successful Settle until a newer unsettled projection arrives', async () => {
    const db = fixtureProjection();
    db.prepare('INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, ?, ?, ?, ?)')
      .run('turn-one', threadId, 'user_input_request', 'pending', now, JSON.stringify({ requestId, questions }));
    db.prepare('INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?)')
      .run('ask-one', threadId, 'assistant', now, JSON.stringify({
        createdBy: 'agent', text: 'NEEDS YOU\nNeeds operator: Choose a color.\nDefault: Wait.',
      }));
    const { app, store, sync } = await open(transport(() => ({ settled: true, threadId })));
    const fast = () => sync.syncT3Fast({ force: true });
    await fast();
    expect(store.listWorkstreams()).toHaveLength(1);
    expect(store.listCards('open')).toHaveLength(2);
    const readDone = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    vi.spyOn(runtime, 'resolveFinishedRuntimeRequests').mockImplementationOnce(async () => {
      readDone.resolve();
      await resume.promise;
    });
    const pass = fast();
    await readDone.promise;
    try {
      const settled = await app.inject({ method: 'POST', url: settleUrl });
      expect(settled.statusCode).toBe(200);
      expect(settled.json().snapshot.workstreams).toEqual([]);
    } finally {
      resume.resolve();
    }
    await pass;
    expect(store.listCards('open')).toEqual([]);
    expect(store.listWorkstreams()).toEqual([]);
    expect(store.listCards('done').map((c) => c.resolutionNote)).toEqual(['settled_in_t3', 'settled_in_t3']);
    await fast();
    expect(store.listCards('open')).toEqual([]);
    expect(store.listWorkstreams()).toEqual([]);
    const updatedAt = new Date(Date.now() + 60_000).toISOString();
    const update = db.prepare('UPDATE orchestration_v2_projection_threads SET updated_at = ?, payload_json = ?');
    update.run(updatedAt, JSON.stringify({ createdBy: 'user', settledAt: now }));
    await fast();
    expect(store.listCards('open')).toEqual([]);
    expect(store.listWorkstreams()).toEqual([]);
    update.run(updatedAt, JSON.stringify({ createdBy: 'user', settledAt: null }));
    await fast();
    expect(store.listWorkstreams()).toHaveLength(1);
    expect(store.listCards('open')).toHaveLength(2);
  }, 15_000);
});

describe('timeline attribution', () => {
  it('gives a 15-day-old legacy receipt to the first chronological echo on every page and preserves exact IDs', async () => {
    const db = fixtureProjection();
    const { store, app } = await open();
    const time = Date.now() - 15 * 86_400_000;
    const stamp = new Date(time + 1_000).toISOString();
    const text = 'Same answer';
    const add = db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, 'user', ?, ?)");
    for (const id of ['msg-a', 'msg-b', 'msg-c']) {
      add.run(id, threadId, stamp, JSON.stringify({ createdBy: 'agent', text }));
    }
    const dispatched = new Date(time).toISOString();
    store.recordDispatchedReply(threadId, 'first', t3.hashReplyText(text), dispatched, null, 'ask-a', 'legacy');
    store.recordDispatchedReply(threadId, 'third', t3.hashReplyText(text), dispatched, 'msg-c', 'ask-c', 'exact');
    store.pruneOldResolvedCards();
    const page = async (limit: number, before?: string): Promise<ThreadMessageItem[]> => {
      const query = new URLSearchParams({ limit: String(limit) });
      if (before) {
        query.set('before', stamp);
        query.set('beforeId', before);
      }
      const res = await app.inject('/api/threads/thread-one/messages?' + query);
      expect(res.statusCode).toBe(200);
      return res.json().messages;
    };
    // Request the ambiguous page first. Attribution cannot depend on read order.
    const second = await page(1, 'msg-c');
    const first = await page(1, 'msg-b');
    const third = await page(1);
    const all = await page(3);
    expect(all.map((m) => [m.id, m.dispatchedRequestId])).toEqual([
      ['msg-a', 'legacy'], ['msg-b', undefined], ['msg-c', 'exact'],
    ]);
    expect([...first, ...second, ...third]).toEqual(all);
    expect(second[0].sentByOperator).toBeUndefined();
  }, 10_000);
});

const mutations = [
  { url: '/api/threads/start', key: 'thread-start', body: { projectId: 'project-one', message: 'Start' } },
  { url: '/api/cards/card-one/reply', key: 'reply:card-one', body: { message: 'Reply', markDone: false } },
  { url: '/api/cards/card-one/decide', key: 'decide:card-one', body: { note: 'More detail', markDone: false } },
  {
    url: '/api/comms/draft-one/action', key: 'comms:draft-one:request_revision',
    body: { action: 'request_revision', revisionNote: 'Keep it short' },
  },
];

describe('durable client request IDs', () => {
  async function fixture() {
    const dbPath = file('requests.sqlite');
    const start = async () => {
      const { sync } = await open(undefined, dbPath);
      vi.spyOn(sync, 'syncNow').mockImplementation(async () => sync.buildSnapshot());
    };
    await start();
    vi.spyOn(t3, 'lookupActiveT3Project').mockResolvedValue({ excluded: false, exists: true, title: 'Project' });
    vi.spyOn(t3, 'latestAssistantAt').mockResolvedValue(now);
    const response = { ok: true, threadId, stdout: '', stderr: '' };
    const launch = vi.spyOn(dispatch, 'startT3Thread').mockResolvedValue(response);
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue(response);
    server!.store.upsertCard(cardInput());
    server!.store.upsertCommsItem({
      id: 'draft-one', workspace: 'test', direction: 'outbound_draft', state: 'pending_review',
      threadId, channel: 'Email', subject: 'Draft', fullText: 'Body', preview: 'Body', contact: 'Recipient',
      sourceFile: null, threadLink: null, createdAt: now, updatedAt: now,
    });
    const submit = ({ url, body }: { url: string; body: object }, clientRequestId = 'one') =>
      server!.app.inject({ method: 'POST', url, payload: { ...body, clientRequestId } });
    const keys = () => {
      const reader = new DatabaseSync(dbPath, { readOnly: true });
      try {
        return reader.prepare('SELECT request_key FROM client_request_reservations').all().map((r) => r.request_key);
      } finally {
        reader.close();
      }
    };
    return { send, launch, submit, keys, restart: start };
  }

  it.each(mutations)('commits $key before dispatch and refuses a replay after restart', async (mutation) => {
    const { send, launch, submit, restart, keys } = await fixture();
    const dispatchOnce = async () => {
      expect(keys()).toContain(mutation.key + ':one');
      return { ok: true, threadId, stdout: '', stderr: '' };
    };
    launch.mockImplementationOnce(dispatchOnce);
    send.mockImplementationOnce(dispatchOnce);
    expect((await submit(mutation)).statusCode).toBe(200);
    await restart();
    expect((await submit(mutation)).statusCode).toBe(409);
    if (mutation.key.startsWith('comms:')) {
      expect((await submit({ ...mutation, url: '/api/comms/draft-one/confirm' })).statusCode).toBe(409);
    }
    expect(send.mock.calls.length + launch.mock.calls.length).toBe(1);
    expect((await submit(mutation, 'two')).statusCode).toBe(200);
    expect(send.mock.calls.length + launch.mock.calls.length).toBe(2);
  });

  it.each(mutations)('keeps uncertain $key delivery reserved and only releases a definite failure', async (mutation) => {
    const { send, launch, submit, keys, restart } = await fixture();
    const error = { ok: false, threadId: null, stdout: '', stderr: 'failed', failedBeforeDelivery: true };
    const emitted = { ...error, stdout: JSON.stringify({ threadId, messageId: 'sent' }) };
    for (const failure of [error, { ...error, timedOut: true }, emitted, { ...error, failedBeforeDelivery: false }]) {
      launch.mockResolvedValueOnce(failure);
      send.mockResolvedValueOnce(failure);
    }
    expect((await submit(mutation)).statusCode).toBe(502);
    expect(keys()).toEqual([]);
    expect((await submit(mutation)).statusCode).toBe(504);
    expect((await submit(mutation, 'two')).statusCode).toBe(502);
    expect((await submit(mutation, 'three')).statusCode).toBe(502);
    await restart();
    for (const id of ['one', 'two', 'three']) expect((await submit(mutation, id)).statusCode).toBe(409);
    expect(send.mock.calls.length + launch.mock.calls.length).toBe(4);
  });

  it('fails closed on an unavailable reservation table for every dispatch route', async () => {
    const { send, launch, submit } = await fixture();
    server!.store.db.exec('DROP TABLE client_request_reservations');
    for (const mutation of mutations) {
      const res = await submit(mutation);
      expect(res.statusCode).toBe(503);
      expect(res.json().dispatchFailedBeforeDelivery).toBe(true);
    }
    expect(send).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
  });

  it('does not consume an ID on policy or stale-ask rejection and keeps the card mutation lock', async () => {
    const { submit, send, keys } = await fixture();
    const reply = mutations[1];
    vi.spyOn(t3, 'checkThreadExclusionStatus').mockResolvedValueOnce('excluded');
    expect((await submit(reply)).statusCode).toBe(403);
    expect((await submit({ ...reply, body: { ...reply.body, expectedAskMessageId: 'other' } })).statusCode).toBe(409);
    expect(keys()).toEqual([]);
    const sent = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    send.mockImplementationOnce(async () => {
      sent.resolve();
      await resume.promise;
      return { ok: true, stdout: '', stderr: '' };
    });
    const first = submit(reply).then((r) => r.statusCode);
    await sent.promise;
    try {
      expect((await submit(mutations[2], 'different')).statusCode).toBe(409);
      expect(send).toHaveBeenCalledOnce();
    } finally {
      resume.resolve();
    }
    expect(await first).toBe(200);
  });
});

describe('retired models', () => {
  const store = { listSubscriptions: () => [] };
  const settings = {
    providerInstances: { slot: { driver: 'codex' } },
    defaultModelSelection: { instanceId: 'slot', model: 'old' },
    fallbackModelSelection: { instanceId: 'slot', model: 'gpt-6.2-sol' },
  };

  it('does not fill a retired-only manifest from defaults, preferences or custom aliases', () => {
    writeJson('settings.json', {
      ...settings,
      providerInstances: { slot: { driver: 'codex', customModels: ['old'] } },
      providerModelPreferences: { slot: { modelOrder: ['old'] } },
    });
    const models = [{ slug: 'old', status: 'Retired' }, { slug: 'gpt-6.2-sol', status: 'retired' }];
    for (const currentModels of [{}, { codex: ['old'] }]) {
      writeJson('model-manifest.json', { manifest: { providers: { codex: { models } }, currentModels } });
      expect(getProviderCatalog({ t3DataDir: dir }, store)[0].models).toEqual([]);
    }
  });

  it('refreshes stale live validation before accepting a manifest model and retains known exclusions on outage', async () => {
    writeJson('settings.json', {
      ...settings,
      providerInstances: { slot: { driver: 'codex', customModels: ['retired-live'] } },
    });
    writeJson('model-manifest.json', {
      providers: { codex: { models: ['old', 'active', { slug: 'retired-manifest', status: 'retired' }] } },
    });
    const clock = vi.spyOn(Date, 'now');
    let calls = 0;
    const client = new T3McpClient({ t3CliBin: file('fixture-cli.cjs') }, transport(() => {
      calls++;
      if (calls > 2) throw new Error('offline');
      return { providers: [{ providerInstanceId: 'slot', driverKind: 'codex', models: [
        'active', { id: 'old', status: calls === 1 ? 'current' : 'retired' },
        { id: 'retired-live', status: 'retired' }, 'retired-live', 'retired-manifest',
        { id: 'hidden', status: 'hidden' }, { id: 'deprecated', deprecated: true },
      ] }] };
    }));
    const service = new ProviderCatalogService({ t3DataDir: dir }, client, 100);
    const validate = (model: string) => service.validateOptions(store, 'slot', model, undefined);
    const before = await service.getCatalog(store);
    expect(before.providers[0].models.map((m) => m.id)).toEqual(['active', 'old']);
    expect((await validate('old')).ok).toBe(true);
    expect((await validate('retired-live')).ok).toBe(false);
    expect(calls).toBe(1);
    clock.mockReturnValue(Date.now() + 1_000);
    expect((await validate('old')).ok).toBe(false);
    expect((await validate('active')).ok).toBe(true);
    expect(calls).toBe(2);
    clock.mockReturnValue(Date.now() + 1_000);
    expect((await validate('old')).ok).toBe(false);
    expect(calls).toBe(3);
    const fallback = await service.getCatalog(store);
    expect(fallback.providers[0].models.map((m) => m.id)).toEqual(['active']);
    await client.close();
  });
});
