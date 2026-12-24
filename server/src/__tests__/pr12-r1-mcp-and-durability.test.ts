import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRAND } from '@dusk/shared/brand';
import * as dispatch from '../actions/t3-dispatch.js';
import * as t3 from '../collectors/t3.js';
import * as runtime from '../collectors/t3-runtime-requests.js';
import { Store } from '../db.js';
import { createApp } from '../index.js';
import { extractValidAnsweredDecisions, hashDecisionItem, validateAndComposeDecisions } from '../services/decisions.js';
import { getProviderCatalog, ProviderCatalogService } from '../services/provider-catalog.js';
import { createDefaultT3McpTransport, t3MutationStatus, T3McpClient, type T3McpTransport } from '../services/t3-mcp.js';
import type { InboxCard, ThreadMessageItem } from '../types.js';

const threadId = 'thread-one';
const requestId = 'request-one';
const turnItemId = 'turn-one';
const questions = [{ id: 'target', question: 'Choose a target' }];
const hash = (input: unknown) => runtime.computeQuestionsHash(runtime.normalizeRuntimeQuestions(input));
const expectedQuestionsHash = hash(questions);
const read = { threadId, requestId, type: 'user_input_request', questions };
const jsonBlock = (value: unknown) => ({ type: 'text', text: JSON.stringify(value) });
const textResult = (value: unknown) => ({ content: [jsonBlock(value)] });
const sequenceResult = { isError: false, content: [{ type: 'text', text: '{"sequence":989}' }] };
const denialCode = 'runtime_mode_escalation_denied';
const modeDenied = { isError: true, content: [{ type: 'text', text: denialCode }] };
const now = new Date(Date.now() - 30_000).toISOString();
const file = (name: string) => path.join(dir, name);
const writeJson = (name: string, data: unknown) => fs.writeFileSync(file(name), JSON.stringify(data));
const endpoint = 'http://127.0.0.1/mcp';
let dir: string;
let projection: DatabaseSync | undefined;
let server: Awaited<ReturnType<typeof createApp>> | undefined;

function fixtureCli(script: string) {
  fs.writeFileSync(file('fixture-cli.cjs'), '#!/usr/bin/env node\n' + script + '\n', { mode: 0o700 });
}

function stubEmptyHistory() {
  fs.writeFileSync(file('history.cjs'), '#!/bin/sh\necho "[]"\n', { mode: 0o700 });
}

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
  // T3 keeps its data in a folder named userdata under its home, the only layout the t3 command can
  // be pointed at. This test's folder is that home, so the command takes no extra flag.
  dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-r1-')), 'userdata');
  fs.mkdirSync(dir);
  vi.stubEnv('T3CODE_HOME', path.dirname(dir));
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
  fs.rmSync(path.dirname(dir), { recursive: true, force: true });
});

describe('pending request validation across MCP representations', () => {
  async function pending(overrides: Record<string, unknown>, id = requestId, dbPath = ':memory:') {
    const calls: string[] = [];
    const request = { ...read, requestId: id };
    const lookup = vi.spyOn(runtime, 'lookupT3RuntimeRequest').mockResolvedValue({
      found: true, type: 'user_input_request', requestId: id, turnItemId, questionsHash: expectedQuestionsHash, terminal: false,
      activeInputCount: 1,
    });
    const results: Record<string, unknown> = {
      read: textResult({ result: { payload: { request } } }),
      respond: { structuredContent: { responded: true } },
      list: { requestIds: [] },
      ...overrides,
    };
    const mcp = transport((action, args) => {
      calls.push(action);
      if (action !== 'list') expect(args.requestId).toBe(id);
      if (results[action] instanceof Error) throw results[action];
      return results[action];
    });
    const { store } = await open(mcp, dbPath);
    const { card } = store.upsertCard({
      ...cardInput(), metadata: { t3RuntimeRequest: { ...request, questionsHash: expectedQuestionsHash } },
    });
    const post = (clientRequestId = 'answer', url = '/api/threads/thread-one/requests/' + id + '/respond') =>
      server!.app.inject({
        method: 'POST', url, payload: { answers: { target: 'test' }, expectedQuestionsHash, clientRequestId },
      });
    return { post, calls, lookup, results, mcp, state: () => server!.store.getCardById(card.id)?.status };
  }

  const active = {
    found: true, type: 'user_input_request' as const, requestId, turnItemId, status: 'waiting', terminal: false,
    activeInputCount: 1,
    questions: runtime.normalizeRuntimeQuestions(questions), questionsHash: expectedQuestionsHash,
  };

  it.each([true, false])('uses the live question and CLI on a scoped refusal, completed: %s', async (completed) => {
    const db = fixtureProjection();
    db.prepare('INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, ?, ?, ?, ?)')
      .run(turnItemId, threadId, 'user_input_request', 'waiting', now, JSON.stringify({ requestId, questions }));
    const dbPath = file('answers.sqlite');
    const { post, lookup, mcp, calls, state } = await pending({
      read: modeDenied, respond: textResult({ ok: false, error: { code: denialCode } }), list: modeDenied,
    }, requestId, dbPath);
    lookup.mockRestore();
    fixtureCli(`
      const fs = require('node:fs');
      const input = fs.readFileSync(0, 'utf8');
      fs.appendFileSync(require('node:path').join(__dirname, 'calls'), JSON.stringify([process.argv.slice(2), input]));
      console.log(JSON.stringify({ messageId: 'answer' }));
    `);
    const postJson = mcp.postJson;
    mcp.postJson = async (...args) => {
      if (completed && JSON.parse(args[2]).params?.arguments?.action === 'list') {
        db.exec("UPDATE orchestration_v2_projection_turn_items SET status = 'completed'");
      }
      return postJson(...args);
    };
    const response = await post('answer', '/api/runtime-requests/thread-one/request-one/respond');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ resolved: completed, stillPending: !completed });
    expect(state()).toBe(completed ? 'done' : 'open');
    if (completed) expect(server!.store.getCardById('card-one')?.metadata.t3RuntimeRequest).toMatchObject({ status: 'completed' });
    await open(mcp, dbPath);
    expect((await post()).statusCode).toBe(409);
    expect((await post('second-tab')).statusCode).toBe(409);
    expect(calls).toEqual(['read', 'respond', 'list']);
    expect(JSON.parse(fs.readFileSync(file('calls'), 'utf8'))).toEqual([['thread', 'send', '--json', threadId, '-'], 'test']);
  });

  it('refuses an untargeted fallback when a second prompt appeared during MCP, then releases the reservation', async () => {
    const db = fixtureProjection();
    const insert = db.prepare("INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, 'user_input_request', ?, ?, ?)");
    insert.run(turnItemId, threadId, 'waiting', now, JSON.stringify({ requestId, questions }));
    insert.run('unrelated', 'thread-two', 'waiting', now, '{}');
    const { post, lookup, mcp, state } = await pending({ respond: modeDenied, list: modeDenied });
    lookup.mockRestore();
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({ ok: true, stdout: '', stderr: '' });
    const postJson = mcp.postJson;
    mcp.postJson = async (...args) => {
      if (JSON.parse(args[2]).params?.arguments?.action === 'respond') {
        insert.run('uncached', threadId, 'pending', now, JSON.stringify({ requestId: 'other', questions }));
        mcp.postJson = postJson;
      }
      return postJson(...args);
    };
    const denied = await post();
    expect(denied.statusCode).toBe(409);
    expect(denied.json()).toEqual({
      error: `Multiple native T3 prompts are waiting on this thread, so ${BRAND.name} cannot target one safely via CLI. Open the thread in T3 to answer.`,
      requiresT3Action: true, threadLink: 't3-thread://v2/test/thread-one',
    });
    expect(send).not.toHaveBeenCalled();
    expect(state()).toBe('open');
    db.exec("UPDATE orchestration_v2_projection_turn_items SET status = 'completed' WHERE turn_item_id = 'uncached'");
    expect((await post()).statusCode).toBe(200);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0].slice(1)).toEqual([threadId, 'test']);
  });

  it('keeps CLI fallback disabled when the live prompt count cannot be verified', async () => {
    const { post, lookup } = await pending({ respond: modeDenied });
    lookup.mockResolvedValueOnce(active).mockResolvedValueOnce({ found: false, error: 'SQLITE_BUSY' });
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread');
    const response = await post();
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ requiresT3Action: true, threadLink: 't3-thread://v2/test/thread-one' });
    expect(send).not.toHaveBeenCalled();
  });

  const multiQuestionRefusal = {
    error: 'T3 requires answering multi-question prompts on full-access threads directly in T3. Open the thread in T3 to answer.',
    requiresT3Action: true, threadLink: 't3-thread://v2/test/thread-one',
  };

  it('leaves multiple questions for T3 after a scoped refusal and releases the ID for a targeted MCP answer', async () => {
    const multiple = [...questions, { id: 'time', question: 'When to start' }];
    const questionsHash = hash(multiple);
    const db = fixtureProjection();
    db.prepare("INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, 'user_input_request', 'waiting', ?, ?)")
      .run(turnItemId, threadId, now, JSON.stringify({ requestId, questions: multiple }));
    const { lookup, calls, results, state } = await pending({
      read: textResult({ ...read, questions: multiple }),
      respond: { structuredContent: { error: denialCode } },
    });
    lookup.mockRestore();
    server!.store.updateCardMetadata('card-one', { t3RuntimeRequest: { ...read, questions: multiple, questionsHash } });
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread');
    const submit = (answers: Record<string, string>) => server!.app.inject({
      method: 'POST', url: '/api/runtime-requests/thread-one/request-one/respond',
      payload: { answers, expectedQuestionsHash: questionsHash, clientRequestId: 'multiple' },
    });
    const submissions: Record<string, string>[] = [{ target: 'Blue' }, { time: 'Later', target: 'Blue' }];
    for (const answers of submissions) {
      const response = await submit(answers);
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual(multiQuestionRefusal);
      expect(state()).toBe('open');
    }
    expect(send).not.toHaveBeenCalled();
    results.respond = sequenceResult;
    expect((await submit({ time: 'Later', target: 'Blue' })).statusCode).toBe(200);
    expect(send).not.toHaveBeenCalled();
    expect(calls).toEqual(['read', 'respond', 'read', 'respond', 'read', 'respond', 'list']);
    expect(state()).toBe('done');
  });

  it('accepts only one matching answer key on the single-question CLI path', async () => {
    const { post, lookup } = await pending({ respond: modeDenied });
    lookup.mockResolvedValue(active);
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({ ok: true, stdout: '', stderr: '' });
    const submit = (answers: Record<string, string>) => server!.app.inject({
      method: 'POST', url: '/api/runtime-requests/thread-one/request-one/respond',
      payload: { answers, expectedQuestionsHash, clientRequestId: 'answer' },
    });
    expect((await submit({ other: 'Later' })).statusCode).toBe(400);
    const extra = await submit({ target: 'Blue', other: 'Later' });
    expect(extra.statusCode).toBe(403);
    expect(extra.json()).toEqual(multiQuestionRefusal);
    expect(send).not.toHaveBeenCalled();
    expect((await post()).statusCode).toBe(200);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0].slice(1)).toEqual([threadId, 'test']);
  });

  it.each([
    "console.error('Thread is waiting on 2 questions.')",
    "console.log(JSON.stringify({ error: 'Answer them in T3 Code.' }))",
  ])('releases the answer reservation when the CLI reports more questions via %s', async (diagnostic) => {
    const { post, lookup, state } = await pending({ respond: modeDenied });
    lookup.mockResolvedValue(active);
    fixtureCli(diagnostic + '; process.exitCode = 1;');
    const refusal = await post();
    expect(refusal.statusCode).toBe(403);
    expect(refusal.json()).toEqual(multiQuestionRefusal);
    expect(state()).toBe('open');
    fixtureCli("console.log(JSON.stringify({ messageId: 'answer' }));");
    expect((await post()).statusCode).toBe(200);
    expect((await post()).statusCode).toBe(409);
  });

  it('keeps an answer reserved if a CLI refusal conflicts with a receipt', async () => {
    const { post, lookup } = await pending({ respond: modeDenied });
    lookup.mockResolvedValue(active);
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({
      ok: false, stdout: '{"messageId":"echo"}', stderr: 'Answer them in T3 Code.',
    });
    expect((await post()).statusCode).toBe(502);
    expect((await post()).statusCode).toBe(409);
    expect(send).toHaveBeenCalledOnce();
  });

  it.each([
    [{ found: false }, 409],
    [{ ...active, type: 'secret_request' }, 400],
    [{ ...active, type: 'approval_request' }, 400],
    [{ ...active, terminal: true }, 409],
    [{ ...active, status: 'unknown' }, 409],
    [{ ...active, questionsHash: hash(['Changed']) }, 409],
    [{ ...active, requestId: 'different' }, 409],
  ] as const)('never sends a native answer without a matching live question %j', async (row, status) => {
    const { lookup, post, calls, state } = await pending({ read: modeDenied, respond: modeDenied });
    lookup.mockResolvedValue(row);
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread');
    expect((await post()).statusCode).toBe(status);
    expect(calls).not.toContain('respond');
    expect(send).not.toHaveBeenCalled();
    expect(state()).toBe('open');
  });

  it.each([
    { ...active, terminal: true }, { ...active, type: 'approval_request' as const },
    { ...active, turnItemId: 'different' }, { ...active, questionsHash: hash(['Changed']) }, { found: false },
  ])('rechecks the live question after a refusal before sending to the thread %j', async (row) => {
    const { lookup, post, state } = await pending({ respond: modeDenied, list: modeDenied });
    lookup.mockResolvedValueOnce(active).mockResolvedValueOnce(row).mockResolvedValue(active);
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({ ok: true, stdout: '', stderr: '' });
    expect((await post()).statusCode).toBe(409);
    expect(send).not.toHaveBeenCalled();
    expect((await post()).json()).toMatchObject({ stillPending: true });
    expect(send).toHaveBeenCalledOnce();
    expect(state()).toBe('open');
  });

  it('releases a refused CLI attempt but retains an uncertain one across client IDs', async () => {
    const { lookup, post, state } = await pending({ read: modeDenied, respond: modeDenied });
    lookup.mockResolvedValue(active);
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread')
      .mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'ECONNREFUSED', failedBeforeDelivery: true })
      .mockResolvedValueOnce({ ok: false, stdout: '', stderr: '', timedOut: true });
    expect((await post()).json().dispatchFailedBeforeDelivery).toBe(true);
    expect((await post()).statusCode).toBe(504);
    expect((await post()).statusCode).toBe(409);
    expect((await post('other')).statusCode).toBe(409);
    expect(send).toHaveBeenCalledTimes(2);
    expect(state()).toBe('open');
  });

  it('does not retry a runtime denial with contradictory delivery evidence', async () => {
    const { lookup, post } = await pending({
      respond: { ...modeDenied, structuredContent: { sequence: 1, responded: true } },
    });
    lookup.mockResolvedValue(active);
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread');
    expect((await post()).statusCode).toBe(502);
    expect((await post()).statusCode).toBe(409);
    expect(send).not.toHaveBeenCalled();
  });

  it('recognizes a scoped refusal in an RPC error and requires a matching live hash for cached question text', async () => {
    const { post, mcp, calls } = await pending({ respond: modeDenied, list: modeDenied });
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({ ok: true, stdout: '', stderr: '' });
    const postJson = mcp.postJson;
    mcp.postJson = async (...args) => {
      const rpc = JSON.parse(args[2]);
      if (rpc.params?.arguments?.action === 'read') {
        const error = { code: -32603, message: denialCode };
        return { status: 200, headers: {}, body: JSON.stringify({ jsonrpc: '2.0', id: rpc.id, error }) };
      }
      return postJson(...args);
    };
    server!.store.updateCardMetadata('card-one', {
      t3RuntimeRequest: { ...read, questions: ['Other'], questionsHash: expectedQuestionsHash },
    });
    expect((await post()).statusCode).toBe(409);
    expect(send).not.toHaveBeenCalled();
    server!.store.updateCardMetadata('card-one', { t3RuntimeRequest: { ...read, questionsHash: expectedQuestionsHash } });
    expect((await post()).json()).toMatchObject({ stillPending: true });
    expect(send).toHaveBeenCalledOnce();
    expect(calls).toEqual(['respond', 'list']);
  });

  it.each(['projection', 'card', 'unknown'])('accepts distinct request and turn IDs with turn ID from %s', async (source) => {
    const identity = { threadId, requestId, turnItemId };
    const { post, lookup, calls, state } = await pending({
      read: textResult({ payload: { request: { ...read, turnItemId } } }),
      respond: { structuredContent: { responded: true, result: identity } },
    });
    if (source !== 'projection') lookup.mockResolvedValue({ found: false });
    if (source === 'card') {
      server!.store.updateCardMetadata('card-one', {
        t3RuntimeRequest: { ...read, turnItemId, questionsHash: expectedQuestionsHash },
      });
    }
    expect((await post()).statusCode).toBe(200);
    expect(state()).toBe('done');
    expect((await post()).statusCode).toBe(409);
    expect(calls).toEqual(['read', 'respond', 'list']);
  });

  it.each([requestId, turnItemId])('recognizes request envelope id %s independently of question IDs', async (id) => {
    const { post, calls } = await pending({
      read: textResult({ request: { id, threadId, questions } }),
      respond: textResult({ result: { id, threadId, responded: true } }),
    });
    expect((await post()).statusCode).toBe(200);
    expect(calls).toEqual(['read', 'respond', 'list']);
  });

  it.each(['read', 'respond'])('rejects a nested requestId equal to the turn ID on %s', async (action) => {
    const { post, calls, state } = await pending({
      [action]: textResult({ ...read, turnItemId, responded: true, payload: { requestId: turnItemId } }),
    });
    expect((await post()).statusCode).toBe(action === 'read' ? 409 : 502);
    expect(calls).toEqual(action === 'read' ? ['read'] : ['read', 'respond']);
    expect(state()).toBe('open');
  });

  it.each(['/api/runtime-requests/thread-one/', '/api/threads/thread-one/requests/'])(
    'accepts a 250-character ID and a sequence-only response on %s', async (prefix) => {
      const id = 'request-'.padEnd(250, 'x');
      const { post, calls, state } = await pending({ respond: sequenceResult }, id);
      const response = await post('answer', prefix + id + '/respond');
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ resolved: true, stillPending: false });
      expect(state()).toBe('done');
      expect((await post()).statusCode).toBe(409);
      expect(calls).toEqual(['read', 'respond', 'list']);
    }
  );

  it.each([
    { ok: false },
    { isError: true, content: [{ type: 'text', text: 'Invalid answer' }] },
    textResult({ data: { success: false, error: 'Invalid answer' } }),
  ])('allows the same client to retry after a definite rejection %j', async (respond) => {
    const { post, results, calls, state } = await pending({ respond });
    expect((await post()).statusCode).toBe(502);
    expect(state()).toBe('open');
    results.respond = sequenceResult;
    expect((await post()).statusCode).toBe(200);
    expect((await post()).statusCode).toBe(409);
    expect(calls).toEqual(['read', 'respond', 'read', 'respond', 'list']);
    expect(state()).toBe('done');
  });

  it.each([
    [400, undefined, true], [422, undefined, true], [200, -32602, true],
    [200, -32603, false], [503, undefined, false],
  ] as const)('distinguishes invalid input from uncertain errors for HTTP %i RPC %s', async (status, code, canRetry) => {
    const { post, mcp, calls } = await pending({ respond: sequenceResult });
    const send = mcp.postJson;
    let attempts = 0;
    mcp.postJson = async (...args) => {
      const rpc = JSON.parse(args[2]);
      if (rpc.params?.arguments?.action === 'respond' && ++attempts === 1) {
        const error = { code, message: 'Tool call failed' };
        return { status, headers: {}, body: JSON.stringify({ jsonrpc: '2.0', id: rpc.id, error }) };
      }
      return send(...args);
    };
    expect((await post()).statusCode).toBe(status === 503 ? 503 : 502);
    expect((await post()).statusCode).toBe(canRetry ? 200 : 409);
    expect(attempts).toBe(canRetry ? 2 : 1);
    expect(calls.includes('list')).toBe(canRetry);
  });

  it.each([
    [401, 'answer'], [401, 'fresh'], [403, 'answer'], [403, 'fresh'],
  ] as const)('allows retry after HTTP %i and restart with ID %s', async (status, retryId) => {
    const dbPath = file('pending.sqlite');
    const { post, mcp, state } = await pending({ respond: sequenceResult }, requestId, dbPath);
    const send = mcp.postJson;
    let attempts = 0;
    mcp.postJson = async (...args) => {
      if (JSON.parse(args[2]).params?.arguments?.action === 'respond' && ++attempts === 1) {
        return { status, headers: {}, body: '' };
      }
      return send(...args);
    };
    const refused = await post();
    expect(refused.statusCode).toBe(503);
    expect(refused.json().dispatchFailedBeforeDelivery).toBe(true);
    expect(state()).toBe('open');
    expect(attempts).toBe(1);
    await open(mcp, dbPath);
    expect((await post(retryId)).statusCode).toBe(200);
    expect((await post(retryId)).statusCode).toBe(409);
    expect(attempts).toBe(2);
    expect(state()).toBe('done');
  });

  it.each([
    new Error('Connection lost'), new DOMException('Timed out', 'TimeoutError'), {},
    textResult({ sequence: 989, payload: { requestId: 'other' } }),
    textResult({ sequence: 989, result: { threadId: 'other' } }),
  ])('retains the reservation when delivery is uncertain %j', async (respond) => {
    const { post, calls, state } = await pending({ respond });
    expect((await post()).statusCode).toBe(respond instanceof Error ? 503 : 502);
    expect((await post()).statusCode).toBe(409);
    expect((await post('other-client')).statusCode).toBe(409);
    expect(calls).toEqual(['read', 'respond']);
    expect(state()).toBe('open');
  });

  it('keeps a successful receipt when list verification fails', async () => {
    const { post, calls, state } = await pending({ respond: sequenceResult, list: new Error('Disconnected') });
    expect((await post()).json()).toMatchObject({ stillPending: true });
    expect((await post()).statusCode).toBe(409);
    expect(calls).toEqual(['read', 'respond', 'list']);
    expect(state()).toBe('open');
  });

  it.each([
    new Error('socket hang up'), new DOMException('Timed out', 'TimeoutError'), {},
    { ok: false, requestIds: [requestId] },
    { structuredContent: { requestIds: [requestId] }, content: [{ type: 'text', text: '{' }] },
    { threadId: 'other', requestIds: [requestId] },
    { requestIds: [], data: { requestIds: [requestId] } },
    { requests: [{ turnItemId }] },
    { requestIds: [requestId, null] },
    { items: [{ requestId, turnItemId: 'other' }] },
    { items: [{ requestId, type: 'approval_request' }] },
    { items: [{ requestId, questions: ['Replaced'] }] },
    { requests: [{ requestId, status: 'completed' }] },
  ])('keeps the whole question reserved across restart on inconclusive list evidence %j', async (list) => {
    const dbPath = file('pending.sqlite');
    const { post, mcp, calls, state } = await pending({ respond: sequenceResult, list }, requestId, dbPath);
    expect((await post()).json()).toMatchObject({ resolved: false, stillPending: true });
    await open(mcp, dbPath);
    expect((await post('second-tab')).statusCode).toBe(409);
    expect(state()).toBe('open');
    expect(calls).toEqual(['read', 'respond', 'list']);
  });

  it.each([
    { requestIds: [requestId] },
    { structuredContent: { requests: [{ threadId, requestId, turnItemId, status: 'waiting' }] } },
    textResult({ items: [{ requestId, turnItemId }] }),
  ])('allows a new answer only when the list still contains the same request %j', async (list) => {
    const { post, results, calls } = await pending({ list });
    expect((await post()).json()).toMatchObject({ stillPending: true });
    expect((await post()).statusCode).toBe(409);
    results.list = { requestIds: [] };
    expect((await post('second-tab')).json()).toMatchObject({ resolved: true });
    expect(calls).toEqual(['read', 'respond', 'list', 'read', 'respond', 'list']);
  });

  it.each([
    ['failed read', { ...read, ok: false }, 502],
    ['failure inside content', { structuredContent: read, content: [jsonBlock({ data: { success: false } })] }, 502],
    ['nested error', { ...read, payload: { result: { error: 'failed' } } }, 502],
    ['empty payload', { ...read, payload: {} }, 502],
    ['no payload', {}, 409],
    ['replaced request', { ...read, data: { request: { requestId: 'other' } } }, 409],
    ['other request alias', { ...read, data: { request: { id: 'other' } } }, 409],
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

  it.each([true, false])('keeps the prompt open on a turn-only list entry, local turn known: %s', async (known) => {
    const { post, state, lookup } = await pending({ list: { items: [{ turnItemId }] } });
    if (!known) lookup.mockResolvedValue({ found: false });
    expect((await post()).json()).toMatchObject({ stillPending: true, resolved: false });
    expect(state()).toBe('open');
  });
});

describe('free-text replies while T3 is waiting for input', () => {
  it.each(['proposal', 'count', 'hashes', 'during policy read', 'during prompt read'])(
    'checks the proposal shown to the operator before reserving a reply: %s', async (change) => {
      stubEmptyHistory();
      const { app, store } = await open();
      const input = cardInput();
      const original = [{ ...input.items[0], defaultAction: 'Keep blue' }];
      const replacement = [{ ...input.items[0], defaultAction: 'Switch to green' }];
      const replace = () => store.upsertCard({ ...input, items: replacement });
      store.upsertCard({ ...input, items: original });
      if (change === 'during policy read') {
        vi.spyOn(t3, 'checkThreadExclusionStatus').mockImplementationOnce(async () => {
          replace();
          return 'allowed';
        });
      } else if (change === 'during prompt read') {
        vi.spyOn(t3, 'runT3Sql').mockImplementationOnce(async () => {
          replace();
          return { rows: [], error: null };
        });
      } else {
        replace();
      }
      const send = vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({ ok: true, stdout: '', stderr: '' });
      const reserve = vi.spyOn(store, 'reserveClientRequest');
      const reply = (items: typeof original) => app.inject({
        method: 'POST', url: '/api/cards/card-one/reply',
        payload: {
          message: 'Go ahead', clientRequestId: 'reply', expectedAskMessageId: input.askMessageId,
          ...(change === 'hashes' ? { expectedItemHashes: items.map(hashDecisionItem) } : { expectedItems: items }),
        },
      });
      const stale = await reply(change === 'count' ? [] : original);
      expect(stale.statusCode).toBe(409);
      expect(stale.json()).toEqual({
        error: 'The ask or proposed action changed. Refresh and review before replying.',
        dispatchFailedBeforeDelivery: true,
      });
      expect(send).not.toHaveBeenCalled();
      expect(reserve).not.toHaveBeenCalled();
      expect((await reply(replacement)).statusCode).toBe(200);
      expect(send).toHaveBeenCalledOnce();
    }
  );

  it('blocks a sibling approval before reserving it when a prompt appears during preflight', async () => {
    const { app, store } = await open();
    const input = cardInput();
    input.items[0].ask = 'May I proceed?';
    const { card } = store.upsertCard(input);
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({ ok: true, stdout: '', stderr: '' });
    const reserve = vi.spyOn(store, 'reserveClientRequest');
    vi.spyOn(t3, 'latestAssistantAt').mockImplementationOnce(async () => {
      store.upsertCard({ ...cardInput(), id: 'native', fingerprint: 'native', metadata: { t3RuntimeRequest: read } });
      return now;
    }).mockResolvedValue(now);
    const approve = () => app.inject({
      method: 'POST', url: '/api/cards/card-one/decide',
      payload: {
        decisions: [{ index: 0, choice: 'approve', expectedDefaultAction: '' }],
        expectedAskMessageId: card.askMessageId, clientRequestId: 'approval',
      },
    });
    const conflict = await approve();
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({
      error: expect.stringMatching(/native T3 prompt/i), dispatchFailedBeforeDelivery: true,
    });
    expect(store.getCardById(card.id)).toEqual(card);
    expect(reserve).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    store.updateCardStatus('native', 'done');
    fixtureProjection();
    expect((await approve()).statusCode).toBe(200);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][2]).toContain('Approved. Please proceed.');
    expect(store.getCardById(card.id)?.status).toBe('done');
  });

  it.each(['type', 'kind'])('blocks sibling replies and sends native answers verbatim using %s', async (field) => {
    const { app, store } = await open();
    // The threads the person had answered in when each message left.
    const answeredIn: string[][] = [];
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread').mockImplementation(async () => {
      answeredIn.push([...store.answeredThreads().keys()]);
      return { ok: true, stdout: '', stderr: '' };
    });
    vi.spyOn(t3, 'latestAssistantAt').mockResolvedValue(now);
    store.upsertCard(cardInput());
    const insertPrompt = (id: string, target: string) => store.upsertCard({
      ...cardInput(), id, fingerprint: id, threadId: target, askMessageId: id,
      metadata: { t3RuntimeRequest: { [field]: 'user_input_request', requestId, questions } },
    });
    insertPrompt('native', threadId);
    insertPrompt('unrelated', 'thread-two');
    const reply = (id: string, hashOpt?: string) => app.inject({
      method: 'POST', url: '/api/cards/' + id + '/reply',
      payload: { message: 'Blue', clientRequestId: 'one', ...(hashOpt ? { expectedQuestionsHash: hashOpt } : {}) },
    });
    const conflict = await reply('card-one');
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({
      error: expect.stringMatching(/native T3 prompt/i), dispatchFailedBeforeDelivery: true,
    });
    expect(send).not.toHaveBeenCalled();
    const db = fixtureProjection();
    db.prepare("INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, 'user_input_request', 'waiting', ?, ?)")
      .run(turnItemId, threadId, now, JSON.stringify({ requestId, questions }));
    expect((await reply('native', expectedQuestionsHash)).json()).toMatchObject({ keptOpen: true, dispatchedMessage: 'Blue' });
    expect(send.mock.calls[0].slice(1)).toEqual([threadId, 'Blue']);
    expect(answeredIn).toEqual([[threadId]]);
    store.updateCardStatus('native', 'done');
    db.exec("UPDATE orchestration_v2_projection_turn_items SET status = 'completed'");
    expect((await reply('card-one')).statusCode).toBe(200);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('checks again at dispatch when a native prompt appears during preflight', async () => {
    const { app, store } = await open();
    store.upsertCard(cardInput());
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({ ok: true, stdout: '', stderr: '' });
    vi.spyOn(t3, 'latestAssistantAt').mockImplementationOnce(async () => {
      store.upsertCard({ ...cardInput(), id: 'native', fingerprint: 'native', metadata: { t3RuntimeRequest: read } });
      return now;
    });
    const res = await app.inject({ method: 'POST', url: '/api/cards/card-one/reply', payload: { message: 'Next' } });
    expect(res.statusCode).toBe(409);
    expect(send).not.toHaveBeenCalled();
  });
});

const settleUrl = '/api/threads/thread-one/settle';

describe('MCP transport and settlement', () => {
  it.each(['tool', 'rpc', 'http'])('returns the T3 link and leaves work open on %s runtime denial', async (kind) => {
    const mcp = transport(() => modeDenied);
    const send = mcp.postJson;
    mcp.postJson = async (...args) => {
      const rpc = JSON.parse(args[2]);
      if (rpc.method === 'tools/call' && kind !== 'tool') {
        const error = { code: -32603, message: 'Request denied', data: { code: denialCode } };
        return kind === 'rpc'
          ? { status: 200, headers: {}, body: JSON.stringify({ jsonrpc: '2.0', id: rpc.id, error }) }
          : { status: 403, headers: {}, body: JSON.stringify({ error: denialCode }) };
      }
      return send(...args);
    };
    const { app, store, sync } = await open(mcp);
    const settle = vi.spyOn(sync, 'settleThread');
    const { card } = store.upsertCard(cardInput());
    const result = await app.inject({ method: 'POST', url: settleUrl });
    expect(result.statusCode).toBe(403);
    expect(result.json()).toEqual({
      error: 'T3 requires settling full-access threads directly in T3. Open the thread in T3 to settle it.',
      requiresT3Action: true, threadLink: 't3-thread://v2/test/thread-one',
    });
    expect(store.getCardById(card.id)).toEqual(card);
    expect(settle).not.toHaveBeenCalled();
  });

  it('settles the thread on a sequence-only acknowledgement', async () => {
    const { app, store } = await open(transport(() => sequenceResult));
    store.upsertCard(cardInput());
    const result = await app.inject({ method: 'POST', url: settleUrl });
    expect(result.statusCode).toBe(200);
    expect(store.getCardById('card-one')).toMatchObject({ status: 'done', resolutionNote: 'settled_in_t3' });
  });

  it.each(['responded', 'settled'] as const)('checks the sequence and all nested evidence for %s', (operation) => {
    const status = (result: unknown) => t3MutationStatus(result, operation, threadId, requestId, undefined, turnItemId);
    expect(status(textResult({ sequence: 0 }))).toBe('confirmed');
    for (const sequence of [-1, 0.1, '989', null, NaN, Infinity]) {
      expect(status({ sequence })).toBe('unknown');
    }
    for (const conflicting of [
      { ok: false }, { settled: false }, { responded: false }, { success: false }, { error: 'Invalid' },
      { isError: true }, { threadId: 'other' }, { requestId: 'other' }, { turnItemId: 'other' },
    ]) {
      expect(status({ ...sequenceResult, structuredContent: { payload: conflicting } })).not.toBe('confirmed');
    }
    expect(status({})).toBe('unknown');
  });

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

  it.each(['SIGTERM', 'SIGINT', 'SIGHUP'] as const)('revokes the issued session before exiting on %s', async (signal) => {
    // An install already in use may ask T3 for the catalog. Its T3 folder is empty and it has no t3
    // command, so starting it reaches no real T3.
    const dbPath = file('in-use.sqlite');
    const db = new DatabaseSync(dbPath);
    db.exec("CREATE TABLE kv_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO kv_meta VALUES ('last_synced_at', '2026-12-20T00:00:00.000Z')");
    db.close();
    fs.mkdirSync(file('t3-empty'), { recursive: true });
    const configOverride = { apiToken: null, t3DataDir: file('t3-empty'), t3CliBin: file('no-t3'), t3HistoryBin: file('no-reader') };
    // Signal only the child. It uses the real Fastify lifecycle and a synthetic MCP session.
    const code = `
      import { createApp, installShutdownHandlers } from './src/index.ts';
      const { app } = await createApp({
        dbPath: ${JSON.stringify(dbPath)}, disableTimer: true, configOverride: ${JSON.stringify(configOverride)},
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
function fixtureProjection(database = 'statev2.sqlite') {
  fs.writeFileSync(file('history.cjs'), `#!/usr/bin/env node
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(require('node:path').join(__dirname, ${JSON.stringify(database)}), { readOnly: true });
const rows = db.prepare(process.argv.at(-1)).all().slice(0, 400);
db.close();
process.stdout.write(JSON.stringify(rows));
`, { mode: 0o700 });
  projection = new DatabaseSync(file(database));
  projection.exec(`
    CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, provider_instance_id TEXT, default_provider TEXT,
      updated_at TEXT, payload_json TEXT, archived_at TEXT, deleted_at TEXT
    );
    CREATE TABLE orchestration_v2_projection_turn_items (
      turn_item_id TEXT PRIMARY KEY, thread_id TEXT, type TEXT, status TEXT, updated_at TEXT, payload_json TEXT,
      run_id TEXT AS (json_extract(payload_json, '$.runId'))
    );
    CREATE TABLE orchestration_v2_projection_messages (
      message_id TEXT PRIMARY KEY, thread_id TEXT, role TEXT, created_at TEXT, payload_json TEXT,
      run_id TEXT AS (json_extract(payload_json, '$.runId'))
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
  async function closedPrFixture() {
    const db = fixtureProjection();
    const { sync, store } = await open();
    const setPr = (state: string) => db.prepare(
      'UPDATE orchestration_v2_projection_threads SET payload_json = ? WHERE thread_id = ?'
    ).run(JSON.stringify({
      createdBy: 'user', pullRequests: [{ repository: 'org/repo', number: 4, snapshot: { state } }],
    }), threadId);
    const ask = (id: string, at: string) => db.prepare(
      "INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, 'assistant', ?, ?)"
    ).run(id, threadId, at, JSON.stringify({
      createdBy: 'agent', text: 'NEEDS YOU\nNeeds operator: Review org/repo#4.\nDefault: Wait.',
    }));
    const refresh = () => sync.syncT3Fast({ force: true });
    setPr('CLOSED');
    ask('ask-one', now);
    await refresh();
    const [closed] = store.listCards('done');
    expect(closed).toMatchObject({ askMessageId: 'ask-one', askCreatedAt: now, resolutionNote: 'pr_closed' });
    return { store, setPr, ask, refresh, closed };
  }

  it('pr-wake reopens a PR card for a new ask even when it predates the local closure timestamp', async () => {
    const { store, setPr, ask, refresh, closed } = await closedPrFixture();
    setPr('OPEN');
    await refresh();
    expect(store.getCardById(closed.id)).toMatchObject({ status: 'done', resolutionNote: 'pr_closed' });
    const late = new Date(Date.parse(closed.resolvedAt!) - 10_000).toISOString();
    ask('ask-two', late);
    await refresh();
    expect(store.listCards('open')).toMatchObject([{
      id: closed.id, askMessageId: 'ask-two', askCreatedAt: late, resolvedAt: null, resolutionNote: null,
    }]);
    expect(store.getCardById(closed.id)?.resolutionReason).toBeUndefined();
  }, 15_000);

  it('pr-wake preserves a repeated ask received while the PR still reports CLOSED and reopens it on OPEN', async () => {
    const { store, setPr, ask, refresh, closed } = await closedPrFixture();
    const repeatedAt = new Date(Date.parse(now) + 1_000).toISOString();
    ask('ask-two', repeatedAt);
    await refresh();
    expect(store.getCardById(closed.id)).toMatchObject({
      status: 'done', resolutionNote: 'pr_closed', askMessageId: 'ask-one', askCreatedAt: now,
    });
    setPr('OPEN');
    await refresh();
    expect(store.listCards('open')).toMatchObject([{
      id: closed.id, askMessageId: 'ask-two', askCreatedAt: repeatedAt, resolutionNote: null, resolvedAt: null,
    }]);
  }, 15_000);

  it.each([
    ['manual dismissal', null, 'ask-two', 1000, 'open'],
    ['merged PR', 'pr_merged', 'ask-two', 1000, 'open'],
    ['answered in T3', 'answered_in_t3', 'ask-two', 1000, 'open'],
    ['still closed PR', 'pr_closed', 'ask-two', 1000, 'done'],
    ['unchanged ID', 'pr_closed', 'ask-one', 1000, 'open'],
    ['missing ID', 'pr_closed', null, 1000, 'open'],
    ['same time', 'pr_closed', 'ask-two', 0, 'open'],
    ['older ask', 'pr_closed', 'ask-two', -1000, 'open'],
  ] as const)('pr-wake leaves a resolved card alone for %s', async (_, resolutionNote, askMessageId, delta, status) => {
    const { store } = await open();
    const input = { ...cardInput(), kind: 'pr_review' as const };
    store.upsertCard(input);
    const closed = store.updateCardStatus(input.id, 'done', { resolutionNote })!;
    const result = store.upsertCard({
      ...input, askMessageId, status, askCreatedAt: new Date(Date.parse(now) + delta).toISOString(),
    });
    expect(result).toMatchObject({
      isNew: false, card: { status: 'done', resolvedAt: closed.resolvedAt, resolutionNote, askCreatedAt: now },
    });
  });

  it('preserves the version of an unchanged card after applying manual priority and partial decisions', async () => {
    stubEmptyHistory();
    const { store, app } = await open();
    const input = cardInput();
    input.items.push({ ...input.items[0], ask: 'Second question' });
    input.metadata = { nested: { first: 1, second: 2 } };
    const inserted = store.upsertCard(input);
    expect(inserted.changed).toBe(true);
    expect(store.upsertCard(input)).toMatchObject({ changed: false, isNew: false, card: inserted.card });
    vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({ ok: true, stdout: '', stderr: '' });
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(inserted.card.updatedAt));
    const answer = await app.inject({
      method: 'POST', url: '/api/cards/card-one/decide',
      payload: { decisions: [{ index: 0, choice: 'override', overrideText: 'First answer' }] },
    });
    expect(answer.statusCode).toBe(200);
    const stale = await app.inject({
      method: 'POST', url: '/api/cards/card-one/status',
      payload: { status: 'done', expectedStatus: 'open', expectedUpdatedAt: inserted.card.updatedAt },
    });
    expect(stale.statusCode).toBe(409);
    const current = store.updateCardPriorityAndScore(input.id, 'high', 85, [], true)!;
    expect(current).toMatchObject({ summary: 'Second question', remainingCount: 1 });
    const repeated = store.upsertCard({ ...input, metadata: { nested: { second: 2, first: 1 } } });
    expect(repeated).toMatchObject({ isNew: false, changed: false, card: current });
    const updated = store.upsertCard({ ...input, sender: 'Other source' });
    expect(updated).toMatchObject({ isNew: false, changed: true, card: { priority: 'high', sender: 'Other source' } });
    expect(updated.card.updatedAt).not.toBe(current.updatedAt);
  });

  it('emits the new version when only decision items change during a fast sync', async () => {
    fixtureProjection();
    const { sync, store, config } = await open();
    const collection = await t3.collectFromT3(config);
    const input = cardInput();
    collection.cards = [input];
    vi.spyOn(t3, 'collectFromT3').mockResolvedValue(collection);
    const fast = () => sync.syncT3Fast({ force: true });
    await fast();
    const before = store.getCardById(input.id)!;
    const listener = vi.fn();
    sync.subscribe(listener);
    await fast();
    expect(listener).not.toHaveBeenCalled();
    input.items[0].context = 'New detail';
    const pass = await fast();
    const after = store.getCardById(input.id)!;
    expect(after.updatedAt).not.toBe(before.updatedAt);
    expect(pass.changedThreadIds).toContain(threadId);
    expect(listener).toHaveBeenCalledOnce();
    expect(sync.buildSnapshot().cards[0]).toMatchObject({
      id: input.id, updatedAt: after.updatedAt, items: [{ context: 'New detail' }],
    });
  }, 15_000);

  it('keeps Status, Undo, Priority and Batch usable across unrelated project syncs but rejects stale tabs', async () => {
    const db = fixtureProjection();
    db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, 'assistant', ?, ?)")
      .run('ask-one', threadId, now, JSON.stringify({
        createdBy: 'agent', text: 'NEEDS YOU\nNeeds operator: Choose a color.\nDefault: Wait.',
      }));
    const { app, store, sync } = await open();
    await sync.syncT3Fast();
    const [card] = sync.buildSnapshot().cards;
    db.exec("INSERT INTO projection_projects VALUES ('project-two', 'Unrelated', NULL, NULL, NULL)");
    const unrelatedSync = async (title: string) => {
      db.prepare("UPDATE projection_projects SET title = ? WHERE project_id = 'project-two'").run(title);
      await sync.syncT3Fast({ force: true });
      expect(store.listProjects().find((p) => p.id === 'project-two')?.title).toBe(title);
    };
    const post = (path: string, payload: object) => app.inject({ method: 'POST', url: '/api/cards/' + path, payload });
    const edit = (current: InboxCard, action: string, patch: object) => post(current.id + '/' + action, {
      expectedStatus: current.status, expectedUpdatedAt: current.updatedAt,
      expectedAskMessageId: current.askMessageId, ...patch,
    });
    const snooze = { status: 'snoozed', snoozedUntil: new Date(Date.now() + 3600_000).toISOString() };
    await unrelatedSync('Status');
    const snoozed = await edit(card, 'status', snooze);
    expect(snoozed.statusCode).toBe(200);
    expect((await edit(card, 'priority', { priority: 'high' })).statusCode).toBe(409);
    await unrelatedSync('Undo');
    const undo = await edit(snoozed.json().snapshot.cards[0], 'status', { status: 'open' });
    expect(undo.statusCode).toBe(200);
    await unrelatedSync('Priority');
    const ranked = await edit(undo.json().snapshot.cards[0], 'priority', { priority: 'urgent', remember: false });
    expect(ranked.statusCode).toBe(200);
    await unrelatedSync('Batch');
    const current = ranked.json().snapshot.cards[0];
    const batch = () => post('batch-status', {
      ids: [card.id], status: 'done',
      expectedCardStates: { [card.id]: { status: current.status, updatedAt: current.updatedAt, askMessageId: current.askMessageId } },
    });
    const completed = await batch();
    expect(completed.statusCode).toBe(200);
    expect((await edit(current, 'status', snooze)).statusCode).toBe(409);
    expect((await batch()).statusCode).toBe(409);
    await unrelatedSync('Batch undo');
    const restored = await post('batch-restore', { entries: completed.json().previousStates });
    expect(restored.statusCode).toBe(200);
    expect(restored.json()).toMatchObject({ restoredCount: 1, skippedCount: 0 });
    expect(store.getCardById(card.id)).toMatchObject({ status: 'open', priority: 'urgent' });
  }, 20_000);

  it('skips unchanged fast ticks during an active run and picks up completion on the next write', async () => {
    const db = fixtureProjection();
    db.prepare(`INSERT INTO orchestration_v2_projection_runs
      VALUES ('run-one', ?, 'provider', 'codex', 'running', ?, NULL, '{}')`).run(threadId, now);
    const { sync } = await open();
    const threads = vi.spyOn(t3, 'collectFromT3');
    const requests = vi.spyOn(runtime, 'collectT3RuntimeRequests');
    expect((await sync.syncT3Fast()).ran).toBe(true);
    expect(sync.buildSnapshot().activeRunsByThread?.[threadId]?.status).toBe('running');
    for (let i = 0; i < 3; i++) {
      expect(await sync.syncT3Fast()).toMatchObject({ ran: false, dbChanged: false });
    }
    expect(threads).toHaveBeenCalledOnce();
    expect(requests).toHaveBeenCalledOnce();
    expect((await sync.syncT3Fast({ force: true })).ran).toBe(true);
    db.prepare("UPDATE orchestration_v2_projection_runs SET status = 'completed', completed_at = ?").run(now);
    expect(await sync.syncT3Fast()).toMatchObject({ ran: true, dbChanged: true });
    expect(sync.buildSnapshot().activeRunsByThread?.[threadId]).toBeUndefined();
    expect(threads).toHaveBeenCalledTimes(3);
    expect(requests).toHaveBeenCalledTimes(3);
  }, 15_000);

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

  it('keeps the legacy hash for an option without a description and includes description changes', () => {
    const prompt = (description?: string) => [{ ...questions[0], options: [{ label: 'Blue', description }] }];
    const legacy = 'c421366e0b633f2acdb28099249ea0d9d5886146f58072e3dd6421526873384f';
    expect(hash(prompt())).toBe(legacy);
    expect(hash(JSON.stringify(prompt()))).toBe(legacy);
    expect(hash(prompt('Preview only'))).not.toBe(hash(prompt('Apply changes')));
  });

  it.each(['text', 'option description'])('rejects a stale plain reply after fast sync replaces only the %s', async (change) => {
    const db = fixtureProjection();
    const { store, sync, app } = await open();
    const seed = (question: string, description: string) => {
      const next = [{ id: 'target', question, options: [{ label: 'Blue', description }] }];
      db.prepare("INSERT OR REPLACE INTO orchestration_v2_projection_turn_items VALUES (?, ?, 'user_input_request', 'waiting', ?, ?)")
        .run(turnItemId, threadId, now, JSON.stringify({ requestId, questions: next }));
      return hash(next);
    };
    const initial = seed('Choose a target', 'Preview only');
    await sync.syncT3Fast({ force: true });
    const card = store.getCardByFingerprint('t3-request:' + turnItemId)!;
    expect(card.metadata.t3RuntimeRequest).toMatchObject({ questionsHash: initial });
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({ ok: true, stdout: '', stderr: '' });
    const answer = (expectedQuestionsHash: string) => app.inject({
      method: 'POST', url: `/api/cards/${card.id}/reply`,
      payload: { message: 'Blue', clientRequestId: 'tab', expectedQuestionsHash },
    });
    const stale = {
      error: 'The pending T3 prompt changed or completed. Refresh before replying.',
      staleQuestions: true, dispatchFailedBeforeDelivery: true,
    };
    const next = change === 'text' ? seed('Choose a new target', 'Preview only') : seed('Choose a target', 'Apply changes');
    // The projection has moved, but this process still has the original card.
    const beforeSync = await answer(initial);
    expect(beforeSync.statusCode).toBe(409);
    expect(beforeSync.json()).toMatchObject(stale);
    await sync.syncT3Fast({ force: true });
    expect(store.getCardById(card.id)?.metadata.t3RuntimeRequest).toMatchObject({ questionsHash: next });
    const afterSync = await answer(initial);
    expect(afterSync.statusCode).toBe(409);
    expect(afterSync.json()).toMatchObject(stale);
    expect(send).not.toHaveBeenCalled();
    expect(store.db.prepare('SELECT * FROM client_request_reservations').all()).toEqual([]);
    expect(store.db.prepare('SELECT * FROM t3_confirm_receipts').all()).toEqual([]);
    expect(store.getRecentDispatchedReplies().size).toBe(0);
    expect((await answer(next)).statusCode).toBe(200);
    expect(send).toHaveBeenCalledOnce();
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
      return false;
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

describe('individual decisions from two tabs', () => {
  const asks = [
    'May I start the cutover?', 'May I enable logging?', 'May I run the rehearsal?',
    'Who is on call during the window?',
  ];
  const approve = (index: number, expectedPriorAnsweredAt: string | null = null) => ({
    index, choice: 'approve' as const, expectedDefaultAction: '', expectedPriorAnsweredAt,
    expectedItemHash: hashDecisionItem({ ask: asks[index], defaultAction: '' }),
  });
  const override = { ...approve(0), choice: 'override' as const, overrideText: 'Do not run the cutover.' };
  const legacyApproval = { index: 0, choice: 'approve', expectedDefaultAction: '' };
  const conflict = 'Item 1 was already answered or updated. Refresh to review the latest decision before sending.';

  async function decisionsFixture() {
    stubEmptyHistory();
    const { app, store } = await open();
    const input = cardInput();
    const { card } = store.upsertCard({
      ...input, threadTitle: 'Release Thread', summary: asks[0],
      items: asks.map((ask) => ({ ...input.items[0], ask })),
    });
    const policy = vi.spyOn(t3, 'checkThreadExclusionStatus').mockResolvedValue('allowed');
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({ ok: true, stdout: '', stderr: '' });
    const post = (decisions: object[], clientRequestId = randomUUID()) => app.inject({
      method: 'POST', url: '/api/cards/card-one/decide',
      payload: { decisions, clientRequestId, expectedAskMessageId: card.askMessageId },
    });
    const current = () => store.getCardById(card.id)!;
    const answers = () => extractValidAnsweredDecisions(current());
    return { card, current, answers, store, post, policy, send };
  }

  it.each([
    ['same', approve(0), [approve(0)]],
    ['contradict', override, [approve(0)]],
    ['reopen', approve(0), [{ ...approve(0), choice: 'hold' }]],
    ['defer', approve(0), [{ ...approve(0), choice: 'defer' }]],
    ['mixed', override, [approve(1), approve(0)]],
  ] as const)('rejects the whole stale submission before reserving or sending it (%s)', async (_, first, delayed) => {
    const { post, send, current, policy, store } = await decisionsFixture();
    expect((await post([first])).statusCode).toBe(200);
    const saved = current();
    const reserve = vi.spyOn(store, 'reserveClientRequest');
    const response = await post([...delayed]);
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe(conflict);
    expect(current()).toEqual(saved);
    expect(reserve).not.toHaveBeenCalled();
    expect(policy).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
  });

  it('accepts different items from the same snapshot and preserves both answers', async () => {
    const { post, send, answers, current } = await decisionsFixture();
    expect((await post([override])).statusCode).toBe(200);
    const first = answers()[0];
    expect((await post([approve(1)])).statusCode).toBe(200);
    expect(answers()).toEqual({ 0: first, 1: expect.objectContaining({ choice: 'approve' }) });
    expect(current()).toMatchObject({ status: 'open', remainingCount: 2, summary: asks[2] });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('allows a legacy first answer but blocks an older tab from overwriting a newer answer', async () => {
    const { post, current, answers, send, store } = await decisionsFixture();
    expect((await post([override])).statusCode).toBe(200);
    const saved = current();
    const prior = answers()[0].answeredAt;
    const reserve = vi.spyOn(store, 'reserveClientRequest');
    send.mockClear();
    const response = await post([legacyApproval]);
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe(conflict);
    expect(current()).toEqual(saved);
    expect(reserve).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect((await post([{ ...legacyApproval, index: 1 }])).statusCode).toBe(200);
    expect((await post([approve(0, prior)])).statusCode).toBe(200);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('treats omitted and null prior timestamps alike and versions a same-tick edit', async () => {
    const { post, answers, current } = await decisionsFixture();
    expect((await post([override])).statusCode).toBe(200);
    const card = current();
    const prior = answers()[0].answeredAt;
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(prior));
    const compose = (expectedPriorAnsweredAt?: string | null) => validateAndComposeDecisions(card, {
      decisions: [{ ...approve(0), expectedPriorAnsweredAt }], expectedAskMessageId: card.askMessageId,
    }, dir);
    expect(compose(null)).toEqual({ ok: false, status: 409, error: conflict });
    expect(compose()).toEqual({ ok: false, status: 409, error: conflict });
    const changed = compose(prior);
    if (!changed.ok) throw new Error(changed.error);
    expect(changed.nextAnsweredDecisions.items[0].answeredAt).not.toBe(prior);
  });

  it('only reopens an answered item with its current timestamp and rejects reusing the old timestamp', async () => {
    const { post, answers, current, send } = await decisionsFixture();
    expect((await post([override])).statusCode).toBe(200);
    const prior = answers()[0].answeredAt;
    const reopen = { ...approve(0, prior), choice: 'defer' };
    expect((await post([reopen])).statusCode).toBe(200);
    expect(answers()).toEqual({});
    expect(current()).toMatchObject({ status: 'open', remainingCount: 4, summary: asks[0] });
    expect((await post([reopen])).statusCode).toBe(409);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('preserves an answer then hold across sync and rejects approvals from both older versions', async () => {
    const { card, post, answers, current, store, send } = await decisionsFixture();
    const staged = approve(0);
    expect((await post([override])).statusCode).toBe(200);
    const prior = answers()[0].answeredAt;
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(prior));
    const held = await post([{ ...approve(0, prior), choice: 'hold' }]);
    expect(held.json()).toMatchObject({ allResolved: false, askSuperseded: false });
    const revision = held.json().snapshot.cards.find((c: InboxCard) => c.id === card.id).metadata.answeredDecisions.revisions[0];
    expect(Date.parse(revision)).toBeGreaterThan(Date.parse(prior));
    expect(store.upsertCard(card).card).toMatchObject({
      status: 'open', remainingCount: 4, summary: asks[0],
      metadata: { answeredDecisions: { items: {}, revisions: { 0: revision } } },
    });
    expect(answers()).toEqual({});
    const reserve = vi.spyOn(store, 'reserveClientRequest');
    for (const stale of [staged, approve(0, prior), legacyApproval]) {
      const result = await post([stale]);
      expect(result.statusCode).toBe(409);
      expect(result.json().error).toBe(conflict);
    }
    expect(reserve).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(2);
    expect((await post([approve(1)])).statusCode).toBe(200);
    expect(current().metadata.answeredDecisions).toMatchObject({ revisions: { 0: revision } });
    expect((await post([approve(0, revision)])).statusCode).toBe(200);
    expect(Date.parse(answers()[0].answeredAt)).toBeGreaterThan(Date.parse(revision));
  });

  it('rejects an approval when a hold lands during preflight and resets the revision only for a new item', async () => {
    const { card, post, policy, store, send } = await decisionsFixture();
    const hold = validateAndComposeDecisions(card, { decisions: [{ ...approve(0), choice: 'hold' }] }, dir);
    if (!hold.ok) throw new Error(hold.error);
    policy.mockImplementationOnce(async () => {
      store.updateCardMetadata(card.id, { answeredDecisions: hold.nextAnsweredDecisions });
      return 'allowed';
    });
    const reserve = vi.spyOn(store, 'reserveClientRequest');
    expect((await post([approve(0)])).statusCode).toBe(409);
    expect(reserve).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    const items = card.items.map((item, i) => i ? item : { ...item, ask: 'May I run a new test?' });
    expect(store.upsertCard({ ...card, items }).card.metadata.answeredDecisions).toBeUndefined();
  });

  it('labels a reopened decision alongside the one remaining unanswered item', async () => {
    const { post, send, answers, current } = await decisionsFixture();
    vi.spyOn(t3, 'latestAssistantAt').mockResolvedValue(now);
    const fourth = { ...approve(3), choice: 'override', overrideText: 'Use the duty roster.' };
    expect((await post([approve(0), approve(1), fourth])).statusCode).toBe(200);
    expect(current().remainingCount).toBe(1);
    const change = { ...fourth, overrideText: 'Check the rota.', expectedPriorAnsweredAt: answers()[3].answeredAt };
    expect((await post([change])).statusCode).toBe(200);
    expect(send.mock.calls[1][2]).toBe('[Re: ' + asks[3] + ']\n\n4. Override: Check the rota.');
    expect((await post([approve(2)])).statusCode).toBe(200);
    expect(send.mock.calls[2][2]).toBe('3. Approved. Please proceed.');
  });

  it.each(['preflight', 'dispatch'])('keeps a hold that arrives during take-default %s', async (stage) => {
    const { card, policy, store, send, current } = await decisionsFixture();
    const items = [{ ...card.items[0], defaultAction: 'Use three retries', hasDefault: true, reversible: true }];
    const updated = store.upsertCard({ ...card, items }).card;
    const hold = validateAndComposeDecisions(updated, {
      decisions: [{ index: 0, choice: 'hold', expectedAsk: updated.items[0].ask, expectedPriorAnsweredAt: null }],
    }, dir);
    if (!hold.ok) throw new Error(hold.error);
    const defer = () => store.updateCardMetadata(card.id, { answeredDecisions: hold.nextAnsweredDecisions });
    if (stage === 'preflight') policy.mockImplementationOnce(async () => {
      defer();
      return 'allowed';
    });
    else send.mockImplementationOnce(async () => {
      defer();
      return { ok: true, stdout: '', stderr: '' };
    });
    const result = await server!.app.inject({
      method: 'POST',
      url: '/api/cards/card-one/take-default',
      payload: {
        expectedAskMessageId: updated.askMessageId ?? null,
        expectedItems: [
          {
            index: 0,
            expectedAsk: updated.items[0].ask,
            expectedDefaultAction: updated.items[0].defaultAction,
          },
        ],
      },
    });
    expect(result.statusCode).toBe(stage === 'preflight' ? 409 : 200);
    expect(send).toHaveBeenCalledTimes(stage === 'preflight' ? 0 : 1);
    expect(current()).toMatchObject({
      status: 'open', remainingCount: 1, metadata: { answeredDecisions: hold.nextAnsweredDecisions },
    });
  });

  it('labels item four and an explicit change to item one with the selected question', async () => {
    const { post, send, answers, current } = await decisionsFixture();
    const fourth = { ...approve(3), choice: 'override', overrideText: 'Use the duty roster.' };
    expect((await post([fourth])).statusCode).toBe(200);
    expect(send.mock.calls[0][2]).toBe('[Re: ' + asks[3] + ']\n\n4. Override: Use the duty roster.');
    expect((await post([override])).statusCode).toBe(200);
    expect(current().summary).toBe(asks[1]);
    const prior = answers()[0].answeredAt;
    expect((await post([approve(0, prior)])).statusCode).toBe(200);
    expect(send.mock.calls[2][2]).toBe('[Re: ' + asks[0] + ']\n\n1. Approved. Please proceed.');
    expect(answers()[0].answeredAt).not.toBe(prior);
    expect((await post([approve(0, prior)])).statusCode).toBe(409);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('uses the first selected item in card order for a multi-item label', async () => {
    const { post, send } = await decisionsFixture();
    expect((await post([approve(2), approve(1)])).statusCode).toBe(200);
    expect(send.mock.calls[0][2]).toBe('[Re: ' + asks[1] + ']\n\n2. Approved. Please proceed.\n3. Approved. Please proceed.');
  });

  it.each(['target', 'legacy', 'different'])('rechecks the %s item after asynchronous policy lookup', async (mode) => {
    const { card, current, answers, post, send, policy, store } = await decisionsFixture();
    const concurrent = validateAndComposeDecisions(card, { decisions: [override] }, dir);
    if (!concurrent.ok) throw new Error(concurrent.error);
    policy.mockImplementationOnce(async () => {
      store.updateCardMetadata(card.id, { answeredDecisions: concurrent.nextAnsweredDecisions });
      return 'allowed';
    });
    const reserve = vi.spyOn(store, 'reserveClientRequest');
    const client = randomUUID();
    const selection = mode === 'legacy' ? legacyApproval : approve(mode === 'target' ? 0 : 1);
    const response = await post([selection], client);
    expect(answers()[0]?.text).toBe(override.overrideText);
    if (mode !== 'different') {
      expect(response.statusCode).toBe(409);
      expect(response.json().error).toBe(conflict);
      expect(reserve).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect((await post([approve(0, answers()[0].answeredAt)], client)).statusCode).toBe(200);
    } else {
      expect(response.statusCode).toBe(200);
      expect(answers()[1].choice).toBe('approve');
      expect(current().remainingCount).toBe(2);
    }
    expect(send).toHaveBeenCalledOnce();
  });

  it.each([0, 1])('preserves a concurrent answer when dispatch of item %i completes', async (index) => {
    const { card, post, answers, send, store } = await decisionsFixture();
    const concurrent = validateAndComposeDecisions(card, { decisions: [override] }, dir);
    if (!concurrent.ok) throw new Error(concurrent.error);
    send.mockImplementationOnce(async () => {
      store.updateCardMetadata(card.id, { answeredDecisions: concurrent.nextAnsweredDecisions });
      return { ok: true, stdout: '', stderr: '' };
    });
    const response = await post([approve(index)]);
    expect(response.statusCode).toBe(200);
    expect(response.json().askSuperseded).toBe(index === 0);
    expect(answers()[0].text).toBe(override.overrideText);
    if (index === 1) expect(answers()[1].choice).toBe('approve');
    expect(send).toHaveBeenCalledOnce();
  });
});

describe('card edits from two tabs', () => {
  const hide = {
    status: 'hidden',
    rememberRule: { matchField: 'thread_id', matchValue: threadId, reason: 'Hide this thread' },
  };
  const priority = { priority: 'urgent', remember: true };

  it.each([
    { expectedStatus: 'hidden' }, { expectedUpdatedAt: 'old' }, { expectedUpdatedAt: null },
    { expectedAskMessageId: 'old' }, { expectedAskMessageId: null },
  ])('rejects stale %j before changing status, priority or rules', async (stale) => {
    const { app, store } = await open();
    const { card } = store.upsertCard(cardInput());
    const audit = vi.spyOn(store, 'recordAudit');
    const rules = store.listRules();
    for (const [action, body] of [['status', hide], ['priority', priority]] as const) {
      const response = await app.inject({
        method: 'POST', url: '/api/cards/card-one/' + action, payload: { ...body, ...stale },
      });
      expect(response.statusCode).toBe(409);
      expect(store.getCardById(card.id)).toEqual(card);
      expect(store.listRules()).toEqual(rules);
      expect(audit).not.toHaveBeenCalled();
    }
  });

  it('checks a nullable resolution note even when the status and ask still match', async () => {
    const { app, store } = await open();
    store.upsertCard({ ...cardInput(), askMessageId: null });
    const post = (payload: object) => app.inject({ method: 'POST', url: '/api/cards/card-one/status', payload });
    expect((await post({
      status: 'done', expectedStatus: 'open', expectedAskMessageId: null, expectedResolutionNote: null, note: 'First',
    })).statusCode).toBe(200);
    const card = store.getCardById('card-one')!;
    const rules = store.listRules();
    for (const expectedResolutionNote of [null, 'old']) {
      expect((await post({ ...hide, expectedStatus: 'done', expectedResolutionNote })).statusCode).toBe(409);
    }
    expect(store.getCardById(card.id)).toEqual(card);
    expect(store.listRules()).toEqual(rules);
    expect((await post({
      status: 'open', expectedStatus: 'done', expectedResolutionNote: 'First', expectedUpdatedAt: card.updatedAt,
    })).statusCode).toBe(200);
  });

  it('leaves a card snoozed when Undo comes for an earlier snooze than the one it has now', async () => {
    const { app, store } = await open();
    store.upsertCard(cardInput());
    const post = async (payload: object) =>
      (await app.inject({ method: 'POST', url: '/api/cards/card-one/status', payload })).statusCode;
    const [today, tomorrow] = ['2026-12-20T09:00:00.000Z', '2026-12-21T09:00:00.000Z'];
    expect(await post({ status: 'snoozed', snoozedUntil: today })).toBe(200);
    // Another window snoozes it for longer before this one takes its own snooze back.
    expect(await post({ status: 'snoozed', snoozedUntil: tomorrow })).toBe(200);
    const undo = { status: 'open', expectedStatus: 'snoozed', expectedResolutionNote: null };
    expect(await post({ ...undo, expectedSnoozedUntil: today })).toBe(409);
    expect(store.getCardById('card-one')).toMatchObject({ status: 'snoozed', snoozedUntil: tomorrow });
    expect(await post({ ...undo, expectedSnoozedUntil: tomorrow })).toBe(200);
  });

  it('preserves a priority rule created in the first tab when the second submits its old timestamp', async () => {
    const { app, store } = await open();
    const { card } = store.upsertCard(cardInput());
    const post = (value: string) => app.inject({
      method: 'POST', url: '/api/cards/card-one/priority',
      payload: {
        priority: value, expectedStatus: card.status, expectedUpdatedAt: card.updatedAt,
        expectedAskMessageId: card.askMessageId,
      },
    });
    expect((await post('high')).statusCode).toBe(200);
    const rules = store.listRules();
    expect(rules).toContainEqual(expect.objectContaining({ priorityOverride: 'high' }));
    expect((await post('low')).statusCode).toBe(409);
    expect(store.getCardById(card.id)?.priority).toBe('high');
    expect(store.listRules()).toEqual(rules);
  });

  it('replaces the rule saved under the former name of a tool with the new choice', async () => {
    const { app, store } = await open();
    const old = { matchField: 'sender', priorityOverride: 'low', reason: '', active: true } as const;
    store.addRule({ ...old, ruleType: 'demote', matchValue: 'Outlook / Zoho Mail' });
    store.addRule({ ...old, ruleType: 'demote', matchValue: 'Slack' });
    const { card } = store.upsertCard({ ...cardInput(), threadId: null, threadTitle: null, sender: 'Outlook' });
    expect((await app.inject({
      method: 'POST', url: '/api/cards/card-one/priority',
      payload: { priority: 'urgent', remember: true, expectedStatus: card.status, expectedUpdatedAt: card.updatedAt, expectedAskMessageId: card.askMessageId },
    })).statusCode).toBe(200);
    const rules = store.listRules().filter((rule) => rule.matchField === 'sender');
    expect(rules.map((rule) => [rule.matchValue, rule.priorityOverride]).sort()).toEqual([['Outlook', 'urgent'], ['Slack', 'low']]);
  });

  it.each([
    { status: 'done' }, { updatedAt: 'old' }, { updatedAt: null }, { askMessageId: null }, { askMessageId: 'old' },
  ])('validates the last card against %j before changing any card in a batch', async (stale) => {
    const { app, store } = await open();
    const first = store.upsertCard({ ...cardInput(), askMessageId: null }).card;
    const last = store.upsertCard({
      ...cardInput(), id: 'last', fingerprint: 'last', threadId: 'thread-two',
    }).card;
    const update = (state: object) => app.inject({
      method: 'POST', url: '/api/cards/batch-status',
      payload: {
        ids: [first.id, last.id], status: 'done',
        expectedCardStates: {
          [first.id]: { status: first.status, updatedAt: first.updatedAt, askMessageId: null },
          [last.id]: { status: last.status, updatedAt: last.updatedAt, askMessageId: last.askMessageId, ...state },
        },
      },
    });
    const audit = vi.spyOn(store, 'recordAudit');
    expect((await update(stale)).statusCode).toBe(409);
    expect(store.getCardById(first.id)).toEqual(first);
    expect(store.getCardById(last.id)).toEqual(last);
    expect(audit).not.toHaveBeenCalled();
    expect((await update({})).json()).toMatchObject({ updatedCount: 2 });
  });
});

it('streams a named heartbeat with an ISO timestamp every 15 seconds between snapshots', async () => {
  const { app } = await open();
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  const controller = new AbortController();
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  try {
    const response = await fetch(address + '/api/events', { signal: controller.signal });
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    const event = async () => {
      while (!buffer.includes('\n\n')) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error('Event stream closed');
        buffer += chunk.value;
      }
      const end = buffer.indexOf('\n\n');
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      return frame;
    };
    expect(await event()).toMatch(/^event: snapshot\n/);
    for (let i = 0; i < 2; i++) {
      vi.advanceTimersByTime(15_000);
      expect(await event()).toBe('event: heartbeat\ndata: ' + JSON.stringify({ ts: new Date().toISOString() }));
    }
  } finally {
    controller.abort();
    vi.useRealTimers();
  }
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

const confirmDraft = {
  url: '/api/comms/draft-one/action', key: 'comms:draft-one:approved_sent', body: { action: 'approved_sent' },
};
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
  /** A card's reply or decision that went out answers the same request the same way. Every other send refuses it. */
  const sentBefore = ({ url }: { url: string }) => (url.startsWith('/api/cards/') ? 200 : 409);

  async function fixture({ missingReader = false } = {}) {
    if (!missingReader && !fs.existsSync(file('history.cjs'))) {
      stubEmptyHistory();
      vi.spyOn(t3, 'findOwnT3Message').mockResolvedValue(null);
    }
    const dbPath = file('requests.sqlite');
    const start = async () => {
      const { sync } = await open(undefined, dbPath);
      vi.spyOn(sync, 'syncNow').mockImplementation(async () => sync.buildSnapshot());
    };
    await start();
    vi.spyOn(t3, 'lookupActiveT3Project').mockResolvedValue({ excluded: false, exists: true, title: 'Project' });
    vi.spyOn(t3, 'latestAssistantAt').mockResolvedValue(now);
    // These tests cover request IDs; the check of a draft against T3 has its own tests in stale-sends.
    vi.spyOn(t3, 't3DraftCheck').mockResolvedValue({ verdict: 'send' });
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

  it.each(['open', 'snoozed', 'hidden', 'done', 'locked'] as const)(
    'blocks all six non-native sends before reservation while a waiting question is locally %s', async (status) => {
      const { send, submit, keys } = await fixture();
      const { store } = server!;
      const input = cardInput();
      store.upsertCard({
        ...input, items: [{ ...input.items[0], defaultAction: 'Use three retries', hasDefault: true, reversible: true }],
      });
      store.upsertCard({
        ...cardInput(), id: 'native', fingerprint: 'native', metadata: { t3RuntimeRequest: { ...read, turnItemId } },
      });
      store.updateCardStatus('native', status === 'locked' ? 'done' : status);
      const db = fixtureProjection();
      if (status === 'done' || status === 'locked') {
        db.prepare('INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, ?, ?, ?, ?)')
          .run(turnItemId, threadId, 'user_input_request', 'waiting', now, JSON.stringify({ requestId, questions }));
        if (status === 'locked') db.exec('BEGIN EXCLUSIVE');
      }
      const reserve = vi.spyOn(store, 'reserveClientRequest');
      const receipt = vi.spyOn(store, 'recordT3ConfirmReceipts');
      const record = vi.spyOn(store, 'recordDispatchedReply');
      const actions = [
        ...mutations.slice(1), confirmDraft,
        { url: '/api/threads/thread-one/lane', body: { lane: 'min' } },
        {
          url: '/api/cards/card-one/take-default',
          body: {
            expectedAskMessageId: input.askMessageId ?? null,
            expectedItems: [
              {
                index: 0,
                expectedAsk: input.items[0].ask,
                expectedDefaultAction: 'Use three retries',
              },
            ],
          },
        },
      ];
      for (const action of actions) {
        const result = await submit(action);
        expect(result.statusCode, action.url).toBe(status === 'locked' ? 503 : 409);
        expect(result.json()).toEqual({
          error: status === 'locked'
            ? 'Could not verify whether a native T3 prompt is waiting because T3 history is temporarily locked or unavailable. Nothing was sent; retry shortly.'
            : 'A native T3 prompt is waiting on this thread. Answer it before sending another message to this thread.',
          dispatchFailedBeforeDelivery: true,
          ...(status === 'locked' && /\/(reply|decide|take-default)$/.test(action.url) && { repeat: true }),
        });
      }
      expect(reserve).not.toHaveBeenCalled();
      expect(receipt).not.toHaveBeenCalled();
      expect(record).not.toHaveBeenCalled();
      expect(keys()).toEqual([]);
      expect(send).not.toHaveBeenCalled();
      expect(store.getCommsById('draft-one')?.state).toBe('pending_review');
      if (status === 'locked') {
        db.exec('ROLLBACK');
        expect((await submit(mutations[1])).statusCode).toBe(409);
      }
      if (status === 'done' || status === 'locked') {
        expect(store.getCardById('native')?.status).toBe('done');
        db.exec("UPDATE orchestration_v2_projection_turn_items SET status = 'completed'");
      } else store.updateCardStatus('native', 'done');
      for (const action of actions) expect((await submit(action)).statusCode, action.url).toBe(200);
      expect(send).toHaveBeenCalledTimes(actions.length);
    }
  );

  it.each(['replaced-text', 'completed', 'late-read-error'])('protects a direct native reply against %s', async (change) => {
    const db = fixtureProjection();
    const { submit, send, keys } = await fixture();
    const original = JSON.stringify({ requestId, questions });
    db.prepare("INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, 'user_input_request', 'waiting', ?, ?)")
      .run(turnItemId, threadId, now, original);
    server!.store.upsertCard({
      ...cardInput(), id: 'native', fingerprint: 'native',
      metadata: { t3RuntimeRequest: { ...read, turnItemId, questionsHash: expectedQuestionsHash } },
    });
    const action = { url: '/api/cards/native/reply', body: { message: 'Green', expectedQuestionsHash } };
    if (change === 'late-read-error') {
      vi.spyOn(t3, 'runT3Sql').mockResolvedValueOnce({ rows: [], error: 'SQLITE_BUSY' });
    } else if (change === 'completed') {
      db.exec("UPDATE orchestration_v2_projection_turn_items SET status = 'completed'");
    } else {
      db.prepare('UPDATE orchestration_v2_projection_turn_items SET payload_json = ?')
        .run(JSON.stringify({ requestId, questions: [{ id: 'target', question: 'Which day?' }] }));
    }
    const result = await submit(action);
    expect(result.statusCode).toBe(change === 'late-read-error' ? 503 : 409);
    if (change === 'late-read-error') expect(result.json().dispatchFailedBeforeDelivery).toBe(true);
    else expect(result.json().error).toBe('The pending T3 prompt changed or completed. Refresh before replying.');
    expect(send).not.toHaveBeenCalled();
    expect(keys()).toEqual([]);
    db.prepare("UPDATE orchestration_v2_projection_turn_items SET status = 'waiting', payload_json = ?").run(original);
    expect((await submit(action)).statusCode).toBe(200);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0].slice(1)).toEqual([threadId, 'Green']);
  });

  it('question-interrupted checks the live reader without a local DB signature before sending', async () => {
    const { submit, send, keys } = await fixture();
    const db = fixtureProjection('reader-only.sqlite');
    expect(t3.getT3DbChangeSignature(server!.config)).toBeNull();
    const setPrompt = (status: string, current = questions) => db.prepare(
      "INSERT OR REPLACE INTO orchestration_v2_projection_turn_items VALUES (?, ?, 'user_input_request', ?, ?, ?)"
    ).run(turnItemId, threadId, status, now, JSON.stringify({ requestId, questions: current }));
    setPrompt('waiting', [{ id: 'target', question: 'Which day?' }]);
    expect((await submit(mutations[1])).statusCode).toBe(409);
    server!.store.upsertCard({
      ...cardInput(), id: 'native', fingerprint: 'native',
      metadata: { t3RuntimeRequest: { ...read, turnItemId, questionsHash: expectedQuestionsHash } },
    });
    const answer = { url: '/api/cards/native/reply', body: { message: 'Green', expectedQuestionsHash } };
    const changed = await submit(answer);
    expect(changed.statusCode).toBe(409);
    expect(changed.json().error).toBe('The pending T3 prompt changed or completed. Refresh before replying.');
    setPrompt('completed');
    expect((await submit(answer)).statusCode).toBe(409);
    db.exec('BEGIN EXCLUSIVE');
    const locked = await submit(answer);
    expect(locked.statusCode).toBe(503);
    expect(locked.json().dispatchFailedBeforeDelivery).toBe(true);
    db.exec('ROLLBACK');
    expect(keys()).toEqual([]);
    expect(send).not.toHaveBeenCalled();
    setPrompt('waiting');
    expect((await submit(answer)).statusCode).toBe(200);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0].slice(1)).toEqual([threadId, 'Green']);
  });

  it.each([false, true])('question-interrupted fails closed after losing a working reader, restart: %s', async (reload) => {
    const { submit, send, keys, restart } = await fixture();
    fixtureProjection('reader-only.sqlite');
    expect((await submit(mutations[1], 'initial')).statusCode).toBe(200);
    if (reload) await server!.sync.syncT3Fast({ force: true });
    fs.chmodSync(file('history.cjs'), 0o600);
    if (reload) await restart();
    const interrupted = await submit(mutations[1]);
    expect(interrupted.statusCode).toBe(503);
    expect(interrupted.json().dispatchFailedBeforeDelivery).toBe(true);
    expect(keys()).toEqual(['reply:card-one:initial']);
    expect(send).toHaveBeenCalledOnce();
    fs.chmodSync(file('history.cjs'), 0o700);
    expect((await submit(mutations[1])).statusCode).toBe(200);
  });

  it.each(['missing', 'mode 0600'])('blocks a cold send with a configured but %s history reader', async (mode) => {
    if (mode === 'mode 0600') fs.writeFileSync(file('history.cjs'), '#!/bin/sh\necho "[]"\n', { mode: 0o600 });
    const { submit, send, keys } = await fixture({ missingReader: mode === 'missing' });
    expect(t3.getT3DbChangeSignature(server!.config)).toBeNull();
    expect(server!.store.getMeta('t3_coverage')).toBeNull();
    const response = await submit(mutations[1]);
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ dispatchFailedBeforeDelivery: true });
    expect(send).not.toHaveBeenCalled();
    expect(keys()).toEqual([]);
    fixtureProjection('reader-only.sqlite');
    fs.chmodSync(file('history.cjs'), 0o700);
    expect((await submit(mutations[1])).statusCode).toBe(200);
    expect(send).toHaveBeenCalledOnce();
  });

  it('question-interrupted verifies cached questions even after local completion and restart', async () => {
    const { submit, send, keys, restart } = await fixture({ missingReader: true });
    server!.store.upsertCard({
      ...cardInput(), id: 'native', fingerprint: 'native',
      metadata: { t3RuntimeRequest: { ...read, turnItemId, questionsHash: expectedQuestionsHash } },
    });
    expect((await submit({ url: '/api/cards/native/reply', body: { message: 'Green', expectedQuestionsHash } })).statusCode).toBe(503);
    server!.store.updateCardStatus('native', 'done');
    await restart();
    expect((await submit(mutations[1])).statusCode).toBe(503);
    expect(keys()).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it('releases the cached guard after a hidden prompt completes in T3', async () => {
    const db = fixtureProjection();
    const { submit, send } = await fixture();
    const { store, sync } = server!;
    db.prepare("INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, 'user_input_request', 'waiting', ?, ?)")
      .run(turnItemId, threadId, now, JSON.stringify({ requestId, questions }));
    await sync.syncT3Fast({ force: true });
    const native = store.getCardByFingerprint('t3-request:' + turnItemId)!;
    store.updateCardStatus(native.id, 'hidden');
    const lane = { url: '/api/threads/thread-one/lane', body: { lane: 'min' } };
    for (const action of [mutations[1], lane]) expect((await submit(action)).statusCode).toBe(409);
    expect(send).not.toHaveBeenCalled();
    db.exec("UPDATE orchestration_v2_projection_turn_items SET status = 'completed'");
    await sync.syncT3Fast({ force: true });
    expect(store.getCardById(native.id)).toMatchObject({
      status: 'done', resolutionNote: 't3_request_completed', metadata: { t3RuntimeRequest: { status: 'completed' } },
    });
    for (const action of [mutations[1], lane]) expect((await submit(action)).statusCode).toBe(200);
    expect(send).toHaveBeenCalledTimes(2);
  }, 15_000);

  it.each(['pending', 'in_progress'])('checks unsynced %s questions and allows only the matching native answer', async (status) => {
    const db = fixtureProjection();
    const { submit, send } = await fixture();
    const insert = db.prepare('INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, ?, ?, ?, ?)');
    insert.run('other', 'thread-two', 'user_input_request', status, now, '{}');
    insert.run('cancelled', threadId, 'user_input_request', 'cancelled', now, '{}');
    insert.run('approval', threadId, 'approval_request', 'waiting', now, '{}');
    expect((await submit(mutations[1], 'unrelated')).statusCode).toBe(200);
    insert.run(turnItemId, threadId, 'user_input_request', status, now, JSON.stringify({ requestId, questions }));
    expect((await submit(mutations[1])).statusCode).toBe(409);
    server!.store.upsertCard({
      ...cardInput(), id: 'native', fingerprint: 'native', metadata: { t3RuntimeRequest: { ...read, turnItemId } },
    });
    const answer = { url: '/api/cards/native/reply', body: { message: 'Blue', expectedQuestionsHash } };
    expect((await submit(answer)).statusCode).toBe(200);
    expect(send.mock.calls[1].slice(1)).toEqual([threadId, 'Blue']);
    insert.run('replacement', threadId, 'user_input_request', 'waiting', now, '{}');
    expect((await submit(answer, 'another')).statusCode).toBe(409);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('rechecks the cached prompt and the target ask after a live prompt lookup', async () => {
    fixtureProjection();
    const { submit, send, keys } = await fixture();
    const { store } = server!;
    const sql = vi.spyOn(t3, 'runT3Sql');
    sql.mockImplementationOnce(async () => {
      store.upsertCard({ ...cardInput(), id: 'native', fingerprint: 'native', metadata: { t3RuntimeRequest: read } });
      return { rows: [], error: null };
    });
    expect((await submit(mutations[1])).statusCode).toBe(409);
    store.updateCardStatus('native', 'done');
    sql.mockImplementationOnce(async () => {
      store.upsertCard({ ...cardInput(), askMessageId: 'new-ask' });
      return { rows: [], error: null };
    });
    expect((await submit(mutations[1])).statusCode).toBe(409);
    expect(send).not.toHaveBeenCalled();
    expect(keys()).toEqual([]);
  });

  it.each([...mutations, confirmDraft])('releases $key on CLI ECONNREFUSED and accepts the same ID once', async (mutation) => {
    const { send, launch, submit, keys, restart } = await fixture();
    send.mockRestore();
    launch.mockRestore();
    fixtureCli("console.error('connect ECONNREFUSED'); process.exitCode = 1;");
    const failed = await submit(mutation);
    expect(failed.statusCode).toBe(mutation.url.startsWith('/api/cards/') ? 503 : 502);
    expect(failed.json()).toMatchObject({ dispatchFailedBeforeDelivery: true });
    expect(keys()).toEqual([]);
    expect(server!.store.getRecentDispatchedReplies().size).toBe(0);
    await restart();
    fixtureCli("console.log(JSON.stringify({ threadId: 'started-thread', messageId: 'sent-once' }));");
    expect((await submit(mutation)).statusCode).toBe(200);
    expect(keys()).toEqual([mutation.key + ':one']);
    fixtureCli('process.exitCode = 1;');
    expect((await submit(mutation)).statusCode).toBe(sentBefore(mutation));
  });

  it.each([
    ['connection refused', '', true],
    ['server is not running', '', true],
    ['no running T3 server', '', true],
    ['No running server', '', true],
    ['No running T3 Code server found. Nothing was sent.', '', true],
    ['failed to connect', '', true],
    ['cannot connect', '', true],
    ['invalid option --unsupported', '', true],
    ['Usage: t3 thread send <id> <message>', '', true],
    ['socket hang up', '', false],
    ['failed to connect: socket hang up', '', false],
    ['failed to connect: WebSocket closed with code 1006', '', false],
    ['cannot connect: WebSocket connection was closed with code 1011', '', false],
    ['cannot connect: ECONNRESET', '', false],
    ['failed to connect: EPIPE', '', false],
    ['failed to connect: premature close', '', false],
    ['failed to connect: terminated', '', false],
    ['failed to connect: ETIMEDOUT', '', false],
    ['connect ENOENT t3.sock', '', true],
    ['ENOENT settings.json', '', false],
    ['failed to connect: timed out', '', false],
    ['socket hang up after request sent', '', false],
    ['socket hang up after dispatch', '', false],
    ['ECONNREFUSED', '{"messageId":null,"threadId":null}', true],
    ['ECONNREFUSED', '{"messageId":"emitted"}', false],
    ['ECONNREFUSED', '{"threadId":"started"}\n{"ok":false}', false],
    ['ECONNREFUSED', '{"thread":{"id":"started"}}', false],
    ['Disconnected after write', '', false],
  ] as const)('classifies CLI failure %s with output %s', async (diagnostic, output, preDelivery) => {
    const { config } = await open();
    fixtureCli(`console.error(${JSON.stringify(diagnostic)}); console.log(${JSON.stringify(output)}); process.exitCode = 1;`);
    const sent = await dispatch.dispatchToT3Thread(config, threadId, 'Example');
    expect(sent).toMatchObject({ ok: false, failedBeforeDelivery: preDelivery });
  });

  const cardSends = [
    { url: mutations[1].url, body: { message: 'Green' } },
    { url: mutations[2].url, body: { decisions: [{ index: 0, choice: 'override', overrideText: 'Green' }] } },
  ];
  const retryOf = (action: typeof cardSends[number]) => ({
    ...action, body: { ...action.body, confirmNotDelivered: true },
  });
  const echo = (db: DatabaseSync, id: string, text: string, at = Date.now()) => {
    db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, 'user', ?, ?)")
      .run(id, threadId, new Date(at).toISOString(), JSON.stringify({ createdBy: 'agent', text }));
  };
  const timeline = async (): Promise<ThreadMessageItem[]> => {
    const res = await server!.app.inject('/api/threads/thread-one/messages');
    expect(res.statusCode).toBe(200);
    return res.json().messages;
  };
  const receipts = () => server!.store.getRecentDispatchedReplies(null, threadId).get(threadId) ?? [];
  const lost = { ok: false, stdout: '', stderr: 'Connection lost', failedBeforeDelivery: false };

  it.each(cardSends)('retains proof and blocks a blind retry after $url reaches T3 and the socket drops', async (action) => {
    fixtureProjection();
    const { send, submit, restart } = await fixture();
    send.mockRestore();
    fixtureCli(`
      const text = require('node:fs').readFileSync(0, 'utf8');
      const db = new (require('node:sqlite').DatabaseSync)(require('node:path').join(__dirname, 'statev2.sqlite'));
      db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, 'user', ?, ?)")
        .run('echo-' + Date.now(), process.argv.at(-2), new Date().toISOString(), JSON.stringify({ createdBy: 'agent', text }));
      db.close();
      console.error('socket hang up');
      process.exitCode = 1;
    `);
    const failed = await submit(action);
    expect(failed.statusCode).toBe(502);
    expect(failed.json()).toMatchObject({ messageId: null, dispatchFailedBeforeDelivery: false });
    await restart();
    expect((await submit(action)).statusCode).toBe(409);
    expect(receipts()).toMatchObject([{
      messageHash: t3.hashReplyText('Green'), messageId: null, cardId: 'card-one',
      askMessageId: 'ask-one', clientRequestId: 'one',
    }]);
    expect(await timeline()).toMatchObject([{
      role: 'user', createdBy: 'agent', text: 'Green', sentByOperator: true,
      dispatchedCardId: 'card-one', dispatchedAskMessageId: 'ask-one', dispatchedRequestId: 'one',
    }]);
  });

  it.each(cardSends)('reconciles a late $url echo between verification and retry without a second send', async (action) => {
    const db = fixtureProjection();
    const { send, submit, restart } = await fixture();
    send.mockResolvedValueOnce(lost);
    expect((await submit(action)).statusCode).toBe(502);
    const [original] = receipts();
    expect(await timeline()).toEqual([]);
    await restart();
    echo(db, 'late-echo', send.mock.calls[0][2]);
    vi.mocked(t3.latestAssistantAt).mockResolvedValue(new Date().toISOString());
    const retry = await submit(retryOf(action));
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toMatchObject({ ok: true, messageId: 'late-echo', dispatchedMessage: 'Green' });
    expect(receipts()).toEqual([{ ...original, messageId: 'late-echo', resolveOnEcho: false }]);
    expect(server!.store.getCardById('card-one')?.status).toBe('done');
    if (action.body.decisions) {
      expect(extractValidAnsweredDecisions(server!.store.getCardById('card-one')!)[0].text).toBe('Green');
    }
    expect((await submit(retryOf(action))).statusCode).toBe(200);
    expect(send).toHaveBeenCalledOnce();
  });

  it('finds a default that reached T3 late once the person has looked, and sends it no second time', async () => {
    const db = fixtureProjection();
    const { send, submit } = await fixture();
    server!.store.upsertCard({ ...cardInput(), items: [], recommendedDefault: 'Use three retries', reversibleDefault: true });
    const action = { url: '/api/cards/card-one/take-default', body: { expectedAskMessageId: 'ask-one' } };
    send.mockResolvedValueOnce(lost);
    expect((await submit(action)).statusCode).toBe(502);
    echo(db, 'late-echo', send.mock.calls[0][2]);
    const again = await submit(action);
    expect([again.statusCode, again.json().mayHaveArrived]).toEqual([409, true]);
    const looked = await submit({ ...action, body: { ...action.body, confirmNotDelivered: true } });
    expect(looked.json()).toMatchObject({ ok: true, messageId: 'late-echo', askSuperseded: false });
    expect(server!.store.getCardById('card-one')?.status).toBe('done');
    expect(send).toHaveBeenCalledOnce();
  });

  it('verifies long decisions from full message text even after a page of newer turns', async () => {
    const db = fixtureProjection();
    const { send, submit } = await fixture();
    const input = cardInput();
    input.items = Array.from({ length: 7 }, (_, index) => ({ ...input.items[0], ask: 'Choose ' + index }));
    server!.store.upsertCard(input);
    const decisions = input.items.map((_, index) => ({
      index,
      choice: 'override',
      overrideText: 'x'.repeat(3500),
      expectedAsk: 'Choose ' + index,
    }));
    const action = { url: mutations[2].url, body: { decisions, markDone: false } };
    send.mockResolvedValueOnce(lost);
    expect((await submit(action)).statusCode).toBe(502);
    const text = send.mock.calls[0][2];
    expect(text.length).toBeGreaterThan(24_000);
    const time = Date.now();
    echo(db, 'long-echo', text, time);
    for (let i = 1; i <= 40; i++) echo(db, 'other-' + i, 'Another turn', time + i);
    const result = await submit({ ...action, body: { ...action.body, confirmNotDelivered: true } });
    expect(result.statusCode).toBe(200);
    expect(result.json().messageId).toBe('long-echo');
    expect(send).toHaveBeenCalledOnce();
  });

  it.each(['draftBody', 'draftText', 'body', 'during prompt read'])(
    'rejects a replaced Inbox draft before dispatch and accepts the current version: %s', async (source) => {
      const { send, submit, keys } = await fixture();
      const { store } = server!;
      const digest = (text: string) => createHash('sha256').update(text).digest('hex');
      const previous = 'Previous draft';
      const current = '  New\n  draft  ';
      const setDraft = (text: string) => store.upsertCard({
        ...cardInput(), kind: 'outbound_draft', body: source === 'body' ? text : previous,
        metadata: source === 'body' ? {} : { [source === 'draftText' ? 'draftText' : 'draftBody']: text },
      });
      const confirm = (version: { expectedBodyHash?: string; expectedDraftBody?: string }) => submit({
        url: mutations[1].url,
        body: { message: 'Confirmed sent.', confirmSent: true, expectedAskMessageId: 'ask-one', ...version },
      });
      if (source === 'during prompt read') {
        setDraft(previous);
        vi.spyOn(t3, 'runT3Sql').mockImplementationOnce(async () => {
          setDraft(current);
          return { rows: [], error: null };
        });
      } else setDraft(current);
      for (const version of [
        { expectedBodyHash: digest(previous) },
        { expectedDraftBody: previous },
        { expectedDraftBody: previous, expectedBodyHash: digest(current) },
      ]) {
        const stale = await confirm(version);
        expect(stale.statusCode).toBe(409);
        expect(stale.json()).toEqual({
          error: 'This draft changed. Review the latest version before confirming.',
          dispatchFailedBeforeDelivery: true,
        });
      }
      expect(keys()).toEqual([]);
      expect(store.db.prepare('SELECT * FROM t3_confirm_receipts').all()).toEqual([]);
      expect(store.getCardById('card-one')?.status).toBe('open');
      expect(send).not.toHaveBeenCalled();
      const result = await confirm({
        expectedBodyHash: source === 'draftBody' ? digest(current) : 'SHA256:' + digest('New draft').toUpperCase(),
        expectedDraftBody: current.trim(),
      });
      expect(result.statusCode).toBe(200);
      expect(send).toHaveBeenCalledOnce();
      expect(store.getCardById('card-one')?.status).toBe('done');
    }
  );

  it.each([
    ['held-contact', { draftContact: 'Other recipient' }],
    ['held-channel', { draftChannel: 'WhatsApp' }],
    ['held-id', { draftId: 'draft-two' }],
  ] as const)('blocks a transferred Inbox confirmation with unchanged text: %s', async (_, change) => {
    const { send, submit, keys } = await fixture();
    const { store } = server!;
    const original = { draftId: 'draft-one', draftContact: 'Recipient', draftChannel: 'Email', draftBody: 'Body' };
    store.upsertCard({ ...cardInput(), kind: 'outbound_draft', metadata: original });
    const confirm = () => submit({ url: mutations[1].url, body: {
      message: 'Confirmed sent.', confirmSent: true, expectedAskMessageId: 'ask-one',
      expectedDraftId: 'draft-one', expectedDraftContact: '  ＲECIPIENT  ', expectedDraftChannel: 'Gmail',
      expectedDraftBody: 'Body',
    } });
    vi.spyOn(t3, 'runT3Sql').mockImplementationOnce(async () => {
      store.updateCardMetadata('card-one', { ...original, ...change });
      return { rows: [], error: null };
    });
    for (const stage of ['during lookup', 'already replaced']) {
      const result = await confirm();
      expect(result.statusCode, stage).toBe(409);
      expect(result.json()).toEqual({
        error: 'This draft recipient, channel, or content changed. Review the latest version before confirming.',
        dispatchFailedBeforeDelivery: true,
      });
    }
    expect(send).not.toHaveBeenCalled();
    expect(keys()).toEqual([]);
    expect(store.getCardById('card-one')?.status).toBe('open');
    expect(store.getCommsById('draft-one')?.state).toBe('pending_review');
    store.updateCardMetadata('card-one', original);
    expect((await confirm()).statusCode).toBe(200);
    expect(send).toHaveBeenCalledOnce();
  });

  it('keeps a replacement draft open when it arrives after dispatch starts', async () => {
    const { send, submit } = await fixture();
    const { store } = server!;
    store.upsertCard({ ...cardInput(), kind: 'outbound_draft', metadata: { draftBody: 'Original' } });
    send.mockImplementationOnce(async () => {
      store.updateCardMetadata('card-one', { draftBody: 'Replacement' });
      return { ok: true, stdout: '', stderr: '' };
    });
    const result = await submit({ url: mutations[1].url, body: {
      message: 'Confirmed sent.', confirmSent: true, expectedDraftBody: 'Original',
    } });
    expect(result.statusCode).toBe(200);
    expect(result.json().askSuperseded).toBe(true);
    expect(store.getCardById('card-one')).toMatchObject({ status: 'open', metadata: { draftBody: 'Replacement' } });
  });

  it('checks the recipient and channel on Comms confirmations before reserving the client ID', async () => {
    const { send, submit, keys } = await fixture();
    const confirm = (expectedContact: string | null, expectedChannel: string) => submit({
      ...confirmDraft, body: { ...confirmDraft.body, expectedContact, expectedChannel },
    });
    expect((await confirm('Other', 'Email')).statusCode).toBe(409);
    expect((await confirm(null, 'Email')).statusCode).toBe(409);
    expect((await confirm('Recipient', 'Slack')).statusCode).toBe(409);
    expect(keys()).toEqual([]);
    expect(send).not.toHaveBeenCalled();
    expect((await confirm(' recipient ', 'Mail')).statusCode).toBe(200);
    expect(send).toHaveBeenCalledOnce();
  });

  it('keeps a generic late confirmation uncertain when the thread has a sibling draft', async () => {
    const db = fixtureProjection();
    const { send, submit } = await fixture();
    server!.store.upsertCard({
      ...cardInput(), kind: 'outbound_draft',
      metadata: { draftId: 'draft-one', draftBody: 'Body', draftChannel: 'Email', draftContact: 'Recipient' },
    });
    const action = { url: mutations[1].url, body: { message: 'Confirmed sent.', confirmSent: true } };
    send.mockResolvedValueOnce(lost);
    expect((await submit(action)).statusCode).toBe(502);
    // As a version before notes about drafts left it.
    server!.store.db.prepare('UPDATE dispatched_replies SET draft_id = NULL, message_hash = ?').run(t3.hashReplyText('Confirmed sent.'));
    server!.store.upsertCommsItem({
      ...server!.store.getCommsById('draft-one')!, id: 'draft-two', fullText: 'Second draft', sourceMessageId: 'ask-two',
    });
    echo(db, 'generic', 'Confirmed sent.');
    const retry = await submit({ ...action, body: { ...action.body, confirmNotDelivered: true } });
    expect(retry.statusCode).toBe(409);
    expect(retry.json().uncertainConfirmation).toBe(true);
    expect(server!.store.getCommsById('draft-one')?.state).toBe('pending_review');
    expect(send).toHaveBeenCalledOnce();
  });

  it('finds a late confirmation with a very long word in it, and sends it no second time', async () => {
    const db = fixtureProjection();
    const { send, submit } = await fixture();
    server!.store.upsertCard({
      ...cardInput(), kind: 'outbound_draft',
      metadata: { draftId: 'draft-one', draftBody: 'Body', draftChannel: 'Email', draftContact: 'Recipient' },
    });
    const message = `Confirmed sent, with the photo data:image/png;base64,${'iVBOR'.repeat(2_000)}`;
    const action = { url: mutations[1].url, body: { message, confirmSent: true } };
    send.mockResolvedValueOnce(lost);
    expect((await submit(action)).statusCode).toBe(502);
    // As a version before notes about drafts left it.
    server!.store.db.prepare('UPDATE dispatched_replies SET draft_id = NULL, message_hash = ?').run(t3.hashReplyText(message));
    echo(db, 'late-echo', message);
    const retry = await submit({ ...action, body: { ...action.body, confirmNotDelivered: true } });
    expect(retry.statusCode).toBe(200);
    expect(server!.store.getCardById('card-one')?.status).toBe('done');
    expect(send).toHaveBeenCalledOnce();
  });

  it.each(cardSends)('retries $url once when only older and sibling-owned echoes exist', async (action) => {
    const db = fixtureProjection();
    const { send, submit } = await fixture();
    send.mockResolvedValueOnce(lost).mockResolvedValueOnce({ ok: true, stdout: '{"messageId":"retry"}', stderr: '' });
    expect((await submit(action)).statusCode).toBe(502);
    const text = send.mock.calls[0][2];
    echo(db, 'before', text, Date.parse(now));
    server!.store.recordDispatchedReply(threadId, 'sibling', t3.hashReplyText(text), undefined, 'foreign', 'ask-two', 'one');
    echo(db, 'foreign', text);
    const retried = await submit(retryOf(action));
    expect(retried.statusCode).toBe(200);
    expect(retried.json().messageId).toBe('retry');
    expect((await submit(retryOf(action))).json()).toMatchObject({ ok: true, messageId: 'retry' });
    expect(send).toHaveBeenCalledTimes(2);
    expect(await timeline()).toMatchObject([{ id: 'before' }, { id: 'foreign', dispatchedCardId: 'sibling' }]);
  });

  it.each(['two echoes', 'two receipts'])('refuses an ambiguous retry with %s', async (conflict) => {
    const db = fixtureProjection();
    const { send, submit } = await fixture();
    send.mockResolvedValueOnce(lost);
    const action = cardSends[0];
    expect((await submit(action)).statusCode).toBe(502);
    const text = send.mock.calls[0][2];
    if (conflict === 'two receipts') {
      server!.store.recordDispatchedReply(threadId, 'sibling', t3.hashReplyText(text), undefined, null, 'ask-two', 'two');
    } else echo(db, 'second', text);
    echo(db, 'first', text);
    expect((await submit(retryOf(action))).statusCode).toBe(409);
    expect((await submit(action)).statusCode).toBe(409);
    expect(receipts().every((r) => !r.messageId)).toBe(true);
    expect(server!.store.getCardById('card-one')?.status).toBe('open');
    expect(send).toHaveBeenCalledOnce();
  });

  it.each(['Inbox', 'Comms'])('reuses the saved %s confirmation ID only after an explicit, validated retry', async (view) => {
    const { send, submit, keys, restart } = await fixture();
    server!.store.upsertCard({
      ...cardInput(), kind: 'outbound_draft',
      metadata: { draftId: 'draft-one', draftBody: 'Body', draftChannel: 'Email', draftContact: 'Recipient' },
    });
    vi.spyOn(t3, 'getThreadTimelineMessages').mockResolvedValue([]);
    const inbox = view === 'Inbox';
    const url = inbox ? '/api/cards/card-one/reply' : '/api/comms/draft-one/action';
    const key = inbox ? 'reply:card-one:one' : 'comms:draft-one:approved_sent:one';
    const body = inbox
      ? { message: 'Confirmed sent.', confirmSent: true, expectedAskMessageId: 'ask-one' }
      : { action: 'approved_sent', expectedBodyHash: createHash('sha256').update('Body').digest('hex') };
    const confirm = (extra = {}) => submit({ url, body: { ...body, ...extra } });
    const retry = { confirmNotDelivered: true };
    send.mockResolvedValueOnce({ ok: false, timedOut: true, stdout: '', stderr: 'Timeout' });
    expect((await confirm()).statusCode).toBe(504);
    expect((await confirm()).statusCode).toBe(409);
    await restart();
    expect((await confirm()).statusCode).toBe(409);
    const stale = inbox ? { expectedAskMessageId: 'old' } : { expectedBodyHash: 'old' };
    expect((await confirm({ ...retry, ...stale })).statusCode).toBe(409);
    vi.spyOn(t3, 'checkThreadExclusionStatus').mockResolvedValueOnce('excluded');
    expect((await confirm(retry)).statusCode).toBe(403);
    expect((await confirm()).statusCode).toBe(409);
    expect(keys()).toEqual([key]);
    vi.spyOn(server!.store, 'reserveClientRequest').mockImplementationOnce(() => {
      throw new Error('Reservation write failed');
    });
    expect((await confirm(retry)).statusCode).toBe(503);
    expect(keys()).toEqual([key]);
    expect((await confirm()).statusCode).toBe(409);
    expect(send).toHaveBeenCalledOnce();
    send.mockImplementationOnce(async () => {
      expect(keys()).toEqual([key]);
      return { ok: true, stdout: '', stderr: '' };
    });
    expect((await confirm(retry)).statusCode).toBe(200);
    expect(keys()).toEqual([key]);
    expect((await confirm(retry)).statusCode).toBe(409);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('does not send a successful reply again for confirmNotDelivered, or let a draft confirmation reuse its ID', async () => {
    const { send, submit } = await fixture();
    const reply = mutations[1];
    expect((await submit(reply)).statusCode).toBe(200);
    const retry = { ...reply.body, confirmNotDelivered: true };
    expect((await submit({ ...reply, body: retry })).statusCode).toBe(200);
    expect(send).toHaveBeenCalledOnce();
    const confirmation = { ...reply, body: { message: 'Confirmed sent.', confirmSent: true } };
    send.mockResolvedValueOnce({ ok: false, timedOut: true, stdout: '', stderr: 'Timeout' });
    expect((await submit(confirmation, 'different')).statusCode).toBe(504);
    expect((await submit({ ...confirmation, body: { ...confirmation.body, confirmNotDelivered: true } })).statusCode).toBe(409);
    expect(send).toHaveBeenCalledTimes(2);
  });

  const reservation = (key: string) => server!.store.db.prepare(
    'SELECT status FROM client_request_reservations WHERE request_key = ?'
  ).get(key)?.status;

  it.each([...mutations, confirmDraft])('reclaims an interrupted $key only on an explicit retry and only once', async (mutation) => {
    const { send, launch, submit, restart } = await fixture();
    const key = mutation.key + ':one';
    // A crash can also happen before the dispatch receipt is written.
    server!.store.db.prepare(
      "INSERT INTO client_request_reservations (request_key, status, created_at) VALUES (?, 'in_flight', ?)"
    ).run(key, now);
    await restart();
    const retry = { ...mutation, body: { ...mutation.body, confirmNotDelivered: true } };
    const attempt = mutation.key === 'thread-start' ? launch : send;
    expect((await submit(mutation)).statusCode).toBe(409);
    expect(attempt).not.toHaveBeenCalled();
    attempt.mockImplementationOnce(async () => {
      expect(reservation(key)).toBe('in_flight');
      expect((await submit(retry)).statusCode).toBe(409);
      return { ok: true, threadId, stdout: '', stderr: '' };
    });
    expect((await submit(retry)).statusCode).toBe(200);
    expect(reservation(key)).toBe('confirmed');
    await restart();
    expect((await submit(retry)).statusCode).toBe(sentBefore(mutation));
    expect(attempt).toHaveBeenCalledOnce();
  });

  it.each([false, true])('protects a live sender and checks for its echo after SIGKILL, delivered: %s', async (delivered) => {
    const db = fixtureProjection();
    const { send, submit, restart } = await fixture();
    const action = mutations[1];
    const retry = { ...action, body: { ...action.body, confirmNotDelivered: true } };
    // Only the test child owns this attempt. Stop it after the durable writes,
    // before it can record the outcome or run shutdown hooks.
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', `
      import { Store } from './src/db.ts';
      import { hashReplyText } from './src/collectors/t3.ts';
      const store = new Store(process.argv[1]);
      if (!store.reserveClientRequest('reply:card-one:one')) throw new Error('Could not claim fixture');
      store.recordDispatchedReply('thread-one', 'card-one', hashReplyText('Reply'), undefined, null, 'ask-one', 'one');
      process.on('message', () => {});
      process.send('ready');
    `, file('requests.sqlite')], {
      cwd: path.resolve(import.meta.dirname, '../..'), stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    const ready = Promise.withResolvers<void>();
    let stderr = '';
    child.stderr!.on('data', (chunk) => { stderr += chunk; });
    child.once('message', () => ready.resolve());
    child.once('error', ready.reject);
    const exited = new Promise<NodeJS.Signals | null>((resolve) => child.once('exit', (_, signal) => {
      ready.reject(new Error(stderr || 'Sender exited before reserving the reply'));
      resolve(signal);
    }));
    const timer = setTimeout(() => child.kill('SIGKILL'), 8000);
    try {
      await ready.promise;
      expect(reservation('reply:card-one:one')).toBe('in_flight');
      expect((await submit(retry)).statusCode).toBe(409);
      expect(send).not.toHaveBeenCalled();
    } finally {
      clearTimeout(timer);
      child.kill('SIGKILL');
      expect(await exited).toBe('SIGKILL');
    }
    await restart();
    expect((await submit(action)).statusCode).toBe(409);
    if (delivered) echo(db, 'late', 'Reply');
    const result = await submit(retry);
    expect(result.statusCode).toBe(200);
    expect(result.json().messageId).toBe(delivered ? 'late' : null);
    expect(reservation('reply:card-one:one')).toBe('confirmed');
    expect((await submit(retry)).statusCode).toBe(200);
    expect(send).toHaveBeenCalledTimes(delivered ? 0 : 1);
  }, 15_000);

  it('keeps legacy reserved rows closed because they can also represent successful sends', async () => {
    const { launch, submit, restart } = await fixture();
    server!.store.db.exec(`
      DROP TABLE client_request_reservations;
      CREATE TABLE client_request_reservations (
        request_key TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'reserved', created_at TEXT NOT NULL
      );
    `);
    server!.store.db.prepare(
      'INSERT INTO client_request_reservations (request_key, created_at) VALUES (?, ?)'
    ).run('thread-start:one', now);
    await restart();
    expect((await submit({ ...mutations[0], body: { ...mutations[0].body, confirmNotDelivered: true } })).statusCode).toBe(409);
    expect(launch).not.toHaveBeenCalled();
    expect((await submit(mutations[0], 'two')).statusCode).toBe(200);
    expect(reservation('thread-start:two')).toBe('confirmed');
  });

  it('does not reclaim a successful launch when saving the outcome fails mid-send', async () => {
    const { launch, submit } = await fixture();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(server!.store, 'finishClientRequest').mockImplementationOnce(() => { throw new Error('Disk full'); });
    expect((await submit(mutations[0])).statusCode).toBe(200);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Could not save the request outcome'));
    expect(reservation('thread-start:one')).toBe('in_flight');
    expect((await submit({ ...mutations[0], body: { ...mutations[0].body, confirmNotDelivered: true } })).statusCode).toBe(409);
    expect(launch).toHaveBeenCalledOnce();
  });

  it.each(mutations)('only reclaims uncertain $key on explicit retry after validation and restart', async (mutation) => {
    // A verified empty history permits retry. A failed history read cannot prove absence.
    fixtureProjection();
    const { send, launch, submit, keys, restart } = await fixture();
    const retry = { ...mutation, body: { ...mutation.body, confirmNotDelivered: true } };
    const lost = { ok: false, threadId: null, stdout: '', stderr: 'Connection lost', failedBeforeDelivery: false };
    const attempt = mutation.key === 'thread-start' ? launch : send;
    attempt.mockResolvedValueOnce({ ...lost, timedOut: true }).mockResolvedValueOnce(lost);
    expect((await submit(mutation)).statusCode).toBe(504);
    await restart();
    expect((await submit(mutation)).statusCode).toBe(409);
    if (mutation.key === 'thread-start') {
      vi.mocked(t3.lookupActiveT3Project).mockResolvedValueOnce({ exists: true, excluded: true, title: 'Excluded' });
    } else {
      vi.spyOn(t3, 'checkThreadExclusionStatus').mockResolvedValueOnce('excluded');
    }
    expect((await submit(retry)).statusCode).toBe(403);
    expect((await submit(mutation)).statusCode).toBe(409);
    expect(attempt).toHaveBeenCalledOnce();
    expect((await submit(retry)).statusCode).toBe(502);
    expect((await submit(mutation)).statusCode).toBe(409);
    await restart();
    attempt.mockImplementationOnce(async () => {
      expect(keys()).toEqual([mutation.key + ':one']);
      expect((await submit(retry)).statusCode).toBe(409);
      return { ok: true, threadId, stdout: '', stderr: '' };
    });
    expect((await submit(retry)).statusCode).toBe(200);
    await restart();
    expect((await submit(retry)).statusCode).toBe(sentBefore(mutation));
    expect((await submit(mutation)).statusCode).toBe(sentBefore(mutation));
    expect(attempt).toHaveBeenCalledTimes(3);
  });

  it.each(mutations.slice(1))('preserves the uncertain $key reservation on stale or prompt-blocked retries', async (mutation) => {
    const { send, submit } = await fixture();
    const retry = { ...mutation, body: { ...mutation.body, confirmNotDelivered: true } };
    send.mockResolvedValueOnce({ ok: false, timedOut: true, stdout: '', stderr: 'Timeout' });
    expect((await submit(mutation)).statusCode).toBe(504);
    const stale = { ...retry.body, expectedAskMessageId: 'old', expectedBodyHash: 'old' };
    expect((await submit({ ...retry, body: stale })).statusCode).toBe(409);
    expect((await submit(mutation)).statusCode).toBe(409);
    const db = fixtureProjection();
    db.prepare('INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, ?, ?, ?, ?)')
      .run(turnItemId, threadId, 'user_input_request', 'waiting', now, '{}');
    const conflict = await submit(retry);
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error).toMatch(/native T3 prompt/);
    db.exec("UPDATE orchestration_v2_projection_turn_items SET status = 'completed'");
    expect((await submit(mutation)).statusCode).toBe(409);
    expect((await submit(retry)).statusCode).toBe(200);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('keeps a revision reserved when a newer inbound message arrives during the live prompt check', async () => {
    fixtureProjection();
    const { submit, send } = await fixture();
    const action = mutations[3];
    const retry = (expectedLastInboundAt: string) => submit({
      ...action, body: { ...action.body, expectedLastInboundAt, confirmNotDelivered: true },
    });
    send.mockResolvedValueOnce({ ok: false, timedOut: true, stdout: '', stderr: 'Timeout' });
    expect((await submit(action)).statusCode).toBe(504);
    const newer = new Date(Date.parse(now) + 1000).toISOString();
    const { store } = server!;
    vi.spyOn(t3, 'runT3Sql').mockImplementationOnce(async () => {
      store.upsertCommsItem({ ...store.getCommsById('draft-one')!, lastInboundAt: newer });
      return { rows: [], error: null };
    });
    expect((await retry(now)).statusCode).toBe(409);
    expect((await submit(action)).statusCode).toBe(409);
    expect(send).toHaveBeenCalledOnce();
    expect((await retry(newer)).statusCode).toBe(200);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each(mutations)('commits $key before dispatch and sends nothing for a replay after restart', async (mutation) => {
    const { send, launch, submit, restart, keys } = await fixture();
    const dispatchOnce = async () => {
      expect(keys()).toContain(mutation.key + ':one');
      return { ok: true, threadId, stdout: '', stderr: '' };
    };
    launch.mockImplementationOnce(dispatchOnce);
    send.mockImplementationOnce(dispatchOnce);
    expect((await submit(mutation)).statusCode).toBe(200);
    await restart();
    expect((await submit(mutation)).statusCode).toBe(sentBefore(mutation));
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
    // Each page asks for its own change. The same one from another page waits until the operator has looked.
    const press = (id: string) => submit({
      ...mutation, body: { ...mutation.body, ...('revisionNote' in mutation.body && { revisionNote: `Change ${id}` }) },
    }, id);
    expect((await press('one')).statusCode).toBe(502);
    expect(keys()).toEqual([]);
    expect((await press('one')).statusCode).toBe(504);
    expect((await press('two')).statusCode).toBe(502);
    expect((await press('three')).statusCode).toBe(502);
    await restart();
    for (const id of ['one', 'two', 'three']) expect((await press(id)).statusCode).toBe(409);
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

describe('native prompt two-path and multi-question overlap (native-overlap & native-two-tabs)', () => {
  const multiQuestions = [
    { id: 'colour', question: 'Which colour?', options: [{ label: 'Green' }, { label: 'Blue' }] },
    { id: 'day', question: 'Which day?', options: [{ label: 'Monday' }, { label: 'Tuesday' }] },
  ];

  function asyncTransport(
    tool: (action: string, args: Record<string, unknown>) => Promise<unknown> | unknown
  ): T3McpTransport {
    return {
      resolveMcpUrl: async () => endpoint,
      async postJson(_url, _headers, body) {
        const { method, params, id } = JSON.parse(body);
        if (method === 'notifications/initialized') return { status: 202, headers: {}, body: '' };
        const result =
          method === 'initialize'
            ? { protocolVersion: '2025-06-18' }
            : await tool(params.arguments.action ?? params.name, params.arguments);
        return { status: 200, headers: {}, body: JSON.stringify({ jsonrpc: '2.0', id, result }) };
      },
    };
  }

  function seedNativePrompt(
    promptQuestions: Array<{ id: string; question: string; options?: Array<{ label: string }> }>
  ) {
    const db = fixtureProjection();
    const qHash = hash(promptQuestions);
    db.prepare(
      "INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, 'user_input_request', 'waiting', ?, ?)"
    ).run(turnItemId, threadId, now, JSON.stringify({ requestId, questions: promptQuestions }));
    return { db, qHash };
  }

  function seedNativeCard(
    store: Awaited<ReturnType<typeof createApp>>['store'],
    promptQuestions: Array<{ id: string; question: string; options?: Array<{ label: string }> }>,
    qHash: string
  ) {
    store.upsertCard({
      ...cardInput(),
      id: 'native',
      fingerprint: 'native',
      metadata: {
        t3RuntimeRequest: {
          threadId,
          requestId,
          turnItemId,
          type: 'user_input_request',
          questions: promptQuestions,
          questionsHash: qHash,
        },
      },
    });
  }

  it.each(['user_input_request', 'approval_request', 'secret_request'])('rejects /decide on a native %s before reservation', async (type) => {
    seedNativePrompt(questions);
    const { app, store } = await open();
    const { card } = store.upsertCard({
      ...cardInput(), metadata: { t3RuntimeRequest: { ...read, type, turnItemId, questionsHash: expectedQuestionsHash } },
    });
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({ ok: true, stdout: '', stderr: '' });
    const reserve = vi.spyOn(store, 'reserveClientRequest');
    const response = await app.inject({
      method: 'POST', url: `/api/cards/${card.id}/decide`,
      payload: { decisions: [{ index: 0, choice: 'override', overrideText: 'Green' }], clientRequestId: 'decision' },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({
      error: 'Native T3 requests cannot be answered through /decide. Use the prompt controls above or open the thread in T3.',
      requiresT3Action: true, threadLink: 't3-thread://v2/test/thread-one', dispatchFailedBeforeDelivery: true,
    });
    expect(reserve).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(store.getCardById(card.id)).toEqual(card);
  });

  it.each(['completed', 'ordinary card'])('rejects a supplied question hash after replacement or completion: %s', async (state) => {
    const { app, store } = await open();
    seedNativeCard(store, questions, expectedQuestionsHash);
    if (state === 'completed') store.updateCardStatus('native', 'done');
    else store.updateCardMetadata('native', {});
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({ ok: true, stdout: '', stderr: '' });
    const response = await app.inject({
      method: 'POST', url: '/api/cards/native/reply', payload: { message: 'Blue', expectedQuestionsHash },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ staleQuestions: true, dispatchFailedBeforeDelivery: true });
    expect(send).not.toHaveBeenCalled();
  });

  it('claims request and turn aliases together across two stores, including when only the last key conflicts', () => {
    const dbPath = file('shared.sqlite');
    const first = new Store(dbPath);
    const second = new Store(dbPath);
    try {
      const aliases = ['pending-req:request', 'pending-req:turn'];
      expect(first.getT3ConfirmReceiptInfo(aliases)).toBeNull();
      expect(second.getT3ConfirmReceiptInfo(aliases)).toBeNull();
      expect(first.claimT3ConfirmReceipts(aliases)).toBe(true);
      expect(second.claimT3ConfirmReceipts(aliases)).toBe(false);
      expect(second.claimT3ConfirmReceipts(['pending-req:other', aliases[1]])).toBe(false);
      expect(first.getT3ConfirmReceiptInfo(['pending-req:other'])).toBeNull();
      for (const key of aliases) expect(second.getT3ConfirmReceiptStatus([key])).toBe('uncertain');
      expect(first.recordT3ConfirmReceipts(aliases, 'confirmed')).toBe(true);
      expect(second.claimT3ConfirmReceipts(aliases)).toBe(false);
      expect(second.getT3ConfirmReceiptStatus(aliases)).toBe('confirmed');
    } finally {
      second.close();
      first.close();
    }
  });

  it('rolls back every alias and returns 503 when SQLite rejects the second receipt', async () => {
    seedNativePrompt(questions);
    const { store, app } = await open();
    seedNativeCard(store, questions, expectedQuestionsHash);
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({ ok: true, stdout: '', stderr: '' });
    store.db.exec(`
      CREATE TRIGGER fail_second_alias BEFORE INSERT ON t3_confirm_receipts
      WHEN EXISTS (SELECT 1 FROM t3_confirm_receipts)
      BEGIN SELECT RAISE(ABORT, 'write failed'); END;
    `);
    const answer = () => app.inject({
      method: 'POST', url: '/api/cards/native/reply',
      payload: { message: 'Green', expectedQuestionsHash, clientRequestId: 'retry' },
    });
    const refused = await answer();
    expect(refused.statusCode).toBe(503);
    expect(refused.json().dispatchFailedBeforeDelivery).toBe(true);
    expect(send).not.toHaveBeenCalled();
    expect(store.db.prepare('SELECT * FROM t3_confirm_receipts').all()).toEqual([]);
    expect(store.db.prepare('SELECT * FROM client_request_reservations').all()).toEqual([]);
    store.db.exec('DROP TRIGGER fail_second_alias');
    expect((await answer()).statusCode).toBe(200);
    expect(send).toHaveBeenCalledOnce();
  });

  it('prevents a delayed /respond from racing a plain reply through a second app on the same database', async () => {
    seedNativePrompt(questions);
    const dbPath = file('shared.sqlite');
    const reading = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const calls: string[] = [];
    const mcp = asyncTransport(async (action) => {
      calls.push(action);
      if (action === 'read') {
        reading.resolve();
        await resume.promise;
        return textResult(read);
      }
      return action === 'respond' ? sequenceResult : { requestIds: [] };
    });
    const first = await open(mcp, dbPath);
    seedNativeCard(first.store, questions, expectedQuestionsHash);
    const second = await createApp({
      dbPath, disableTimer: true, configOverride: first.config, uploadsDir: dir, mcpTransport: mcp,
    });
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({ ok: true, stdout: '', stderr: '' });
    try {
      const delayed = first.app.inject({
        method: 'POST', url: `/api/threads/${threadId}/requests/${requestId}/respond`,
        payload: { answers: { target: 'Green' }, expectedQuestionsHash, clientRequestId: 'delayed' },
      });
      await reading.promise;
      const winner = await second.app.inject({
        method: 'POST', url: '/api/cards/native/reply',
        payload: { message: 'Blue', expectedQuestionsHash, clientRequestId: 'winner' },
      });
      resume.resolve();
      expect(winner.statusCode).toBe(200);
      expect((await delayed).statusCode).toBe(409);
      expect(send).toHaveBeenCalledOnce();
      expect(calls).toEqual(['read']);
    } finally {
      resume.resolve();
      await second.app.close();
    }
  });

  it('preserves the winning claim when /reply loses after its receipt check', async () => {
    seedNativePrompt(questions);
    const dbPath = file('shared.sqlite');
    const { app, store } = await open(undefined, dbPath);
    seedNativeCard(store, questions, expectedQuestionsHash);
    const winner = new Store(dbPath);
    try {
      const send = vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({ ok: true, stdout: '', stderr: '' });
      const original = store.getT3ConfirmReceiptInfo.bind(store);
      let aliases: readonly string[] = [];
      vi.spyOn(store, 'getT3ConfirmReceiptInfo').mockImplementationOnce((keys) => {
        const before = original(keys);
        aliases = keys;
        expect(winner.claimT3ConfirmReceipts(keys)).toBe(true);
        return before;
      });
      const response = await app.inject({
        method: 'POST', url: '/api/cards/native/reply',
        payload: { message: 'Green', expectedQuestionsHash, clientRequestId: 'loser' },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().dispatchFailedBeforeDelivery).toBe(true);
      expect(send).not.toHaveBeenCalled();
      expect(aliases).toHaveLength(2);
      for (const key of aliases) expect(winner.getT3ConfirmReceiptStatus([key])).toBe('uncertain');
      expect(store.db.prepare('SELECT * FROM client_request_reservations').all()).toEqual([]);
      expect(store.getRecentDispatchedReplies().size).toBe(0);
    } finally {
      winner.close();
    }
  });

  it('blocks plain /reply on multi-question native prompts before, during held /respond, and after 403 full-access refusal', async () => {
    const { qHash } = seedNativePrompt(multiQuestions);
    let respondEntered!: () => void;
    const enteredPromise = new Promise<void>((resolve) => { respondEntered = resolve; });
    let releaseRespond!: (val: unknown) => void;
    const heldRespond = new Promise<unknown>((resolve) => { releaseRespond = resolve; });
    let respondAttempt = 0;

    const mcp = asyncTransport(async (action) => {
      if (action === 'read') {
        return textResult({
          result: { payload: { request: { threadId, requestId, type: 'user_input_request', questions: multiQuestions } } },
        });
      }
      if (action === 'respond') {
        respondAttempt++;
        if (respondAttempt === 1) {
          respondEntered();
          return heldRespond;
        }
        return modeDenied;
      }
      return textResult({ requests: [] });
    });

    const app = await open(mcp);
    seedNativeCard(app.store, multiQuestions, qHash);
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({
      ok: true, stdout: '{"messageId":"msg-unexpected"}', stderr: '', timedOut: false,
    });

    // 1. Plain /reply on multi-question card is blocked BEFORE any /respond
    const plainBefore = await app.app.inject({
      method: 'POST',
      url: '/api/cards/native/reply',
      payload: { message: 'When are we starting?', expectedQuestionsHash: qHash },
    });
    expect(plainBefore.statusCode).toBe(409);
    expect(plainBefore.json()).toMatchObject({ requiresT3Action: true, dispatchFailedBeforeDelivery: true });
    expect(send).not.toHaveBeenCalled();

    // 2. While /respond is held in flight, plain /reply is ALSO blocked with 409
    const respond1Promise = app.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/requests/${requestId}/respond`,
      payload: { answers: { colour: 'Green', day: 'Monday' }, expectedQuestionsHash: qHash, clientRequestId: 'r-1' },
    });
    await enteredPromise;
    const plainDuring = await app.app.inject({
      method: 'POST',
      url: '/api/cards/native/reply',
      payload: { message: 'When are we starting?', expectedQuestionsHash: qHash },
    });
    releaseRespond(modeDenied);
    expect(plainDuring.statusCode).toBe(409);
    expect(plainDuring.json()).toMatchObject({
      requiresT3Action: true, threadLink: 't3-thread://v2/test/thread-one', dispatchFailedBeforeDelivery: true,
    });
    expect(send).not.toHaveBeenCalled();
    const respond1 = await respond1Promise;
    expect(respond1.statusCode).toBe(403);
    expect(respond1.json()).toMatchObject({ requiresT3Action: true });

    // 3. After definitive full-access 403 refusal, plain /reply is STILL blocked (zero CLI dispatch)
    const plainAfter403 = await app.app.inject({
      method: 'POST',
      url: '/api/cards/native/reply',
      payload: { message: 'When are we starting?', expectedQuestionsHash: qHash },
    });
    expect(plainAfter403.statusCode).toBe(409);
    expect(plainAfter403.json()).toMatchObject({ requiresT3Action: true, dispatchFailedBeforeDelivery: true });
    expect(send).not.toHaveBeenCalled();
  });

  it('blocks single-question plain /reply while /respond is in flight or after uncertain /respond across restart', async () => {
    const dbPath = file('native-overlap-single.sqlite');
    const { qHash } = seedNativePrompt(questions);
    let respondEntered!: () => void;
    const enteredPromise = new Promise<void>((resolve) => { respondEntered = resolve; });
    let releaseRespond!: () => void;
    const heldRespond = new Promise<void>((resolve) => { releaseRespond = resolve; });

    const mcp = asyncTransport(async (action) => {
      if (action === 'read') return textResult({ result: { payload: { request: read } } });
      if (action === 'respond') {
        respondEntered();
        await heldRespond;
        throw new Error('socket hang up');
      }
      return textResult({ requests: [] });
    });

    const app = await open(mcp, dbPath);
    seedNativeCard(app.store, questions, qHash);
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({
      ok: true, stdout: '{"messageId":"msg-unexpected"}', stderr: '', timedOut: false,
    });

    const respondPromise = app.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/requests/${requestId}/respond`,
      payload: { answers: { target: 'Green' }, expectedQuestionsHash: qHash, clientRequestId: 'r-held' },
    });
    await enteredPromise;

    // While /respond is in flight, plain /reply returns 409
    const duringReply = await app.app.inject({
      method: 'POST',
      url: '/api/cards/native/reply',
      payload: { message: 'Blue', expectedQuestionsHash: qHash },
    });
    expect(duringReply.statusCode).toBe(409);
    expect(send).not.toHaveBeenCalled();

    // Release /respond with an uncertain transport drop (503) -> plain /reply stays blocked even after restart
    releaseRespond();
    expect((await respondPromise).statusCode).toBe(503);
    const afterUncertain = await app.app.inject({
      method: 'POST',
      url: '/api/cards/native/reply',
      payload: { message: 'Blue', expectedQuestionsHash: qHash },
    });
    expect(afterUncertain.statusCode).toBe(409);
    expect(send).not.toHaveBeenCalled();

    // Restart server against the same durable SQLite DB -> still blocked!
    const restarted = await open(mcp, dbPath);
    const afterRestart = await restarted.app.inject({
      method: 'POST',
      url: '/api/cards/native/reply',
      payload: { message: 'Blue', expectedQuestionsHash: qHash },
    });
    expect(afterRestart.statusCode).toBe(409);
    expect(send).not.toHaveBeenCalled();
  });

  it('blocks /respond in a second tab while plain /reply is in flight, after success, or after uncertain CLI exit across restart', async () => {
    const dbPath = file('native-two-tabs.sqlite');
    const { qHash } = seedNativePrompt(questions);
    const mcpCalls: string[] = [];
    const mcp = asyncTransport((action) => {
      mcpCalls.push(action);
      if (action === 'read') return textResult({ result: { payload: { request: read } } });
      if (action === 'respond') return sequenceResult;
      return textResult({ requests: [] });
    });

    const app = await open(mcp, dbPath);
    seedNativeCard(app.store, questions, qHash);

    let cliEntered!: () => void;
    const cliEnteredPromise = new Promise<void>((resolve) => { cliEntered = resolve; });
    let releaseCli!: (res: Awaited<ReturnType<typeof dispatch.dispatchToT3Thread>>) => void;
    const heldCli = new Promise<Awaited<ReturnType<typeof dispatch.dispatchToT3Thread>>>((resolve) => {
      releaseCli = resolve;
    });
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread').mockImplementationOnce(async () => {
      cliEntered();
      return heldCli;
    });

    // Tab A sends "Blue" via plain /reply and holds CLI response
    const tabA = app.app.inject({
      method: 'POST',
      url: '/api/cards/native/reply',
      payload: { message: 'Blue', expectedQuestionsHash: qHash, clientRequestId: 'tab-a-blue' },
    });
    await cliEnteredPromise;

    // Tab B submits "Green" via /respond while Tab A's CLI call is in flight -> 409, zero MCP calls!
    const tabBDuring = await app.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/requests/${requestId}/respond`,
      payload: { answers: { target: 'Green' }, expectedQuestionsHash: qHash, clientRequestId: 'tab-b-green' },
    });
    expect(tabBDuring.statusCode).toBe(409);
    expect(mcpCalls).toEqual([]);

    // Release Tab A with an uncertain CLI exit (nonzero, !preDelivery)
    releaseCli({ ok: false, stdout: '', stderr: 'socket hang up', timedOut: false, failedBeforeDelivery: false });
    expect((await tabA).statusCode).toBe(502);

    // Tab B STILL gets 409 after Tab A's uncertain CLI exit, including after server restart!
    const tabBAfterUncertain = await app.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/requests/${requestId}/respond`,
      payload: { answers: { target: 'Green' }, expectedQuestionsHash: qHash, clientRequestId: 'tab-b-green-2' },
    });
    expect(tabBAfterUncertain.statusCode).toBe(409);
    expect(mcpCalls).toEqual([]);

    const restarted = await open(mcp, dbPath);
    const tabBAfterRestart = await restarted.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/requests/${requestId}/respond`,
      payload: { answers: { target: 'Green' }, expectedQuestionsHash: qHash, clientRequestId: 'tab-b-green-3' },
    });
    expect(tabBAfterRestart.statusCode).toBe(409);
    expect(mcpCalls).toEqual([]);

    // Tab A's explicit verified retry (same clientRequestId + confirmNotDelivered) succeeds when absent in T3 history
    send.mockResolvedValueOnce({ ok: true, stdout: '{"messageId":"msg-blue-1"}', stderr: '', timedOut: false });
    const tabARetry = await restarted.app.inject({
      method: 'POST',
      url: '/api/cards/native/reply',
      payload: { message: 'Blue', expectedQuestionsHash: qHash, clientRequestId: 'tab-a-blue', confirmNotDelivered: true },
    });
    expect(tabARetry.statusCode).toBe(200);
    expect(send).toHaveBeenCalledTimes(2);

    // Even after Tab A's 200 success (before SQLite marks completed), Tab B's /respond is STILL blocked with 409!
    const tabBAfterSuccess = await restarted.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/requests/${requestId}/respond`,
      payload: { answers: { target: 'Green' }, expectedQuestionsHash: qHash, clientRequestId: 'tab-b-green-4' },
    });
    expect(tabBAfterSuccess.statusCode).toBe(409);
    expect(mcpCalls).toEqual([]);
  });

  it('preserves single-question freeform /reply and releases reservation on definite pre-delivery refusal', async () => {
    const { qHash } = seedNativePrompt(questions);
    const mcp = asyncTransport((action) => {
      if (action === 'read') return textResult({ result: { payload: { request: read } } });
      if (action === 'respond') return sequenceResult;
      return textResult({ requests: [] });
    });
    const app = await open(mcp);
    seedNativeCard(app.store, questions, qHash);

    const send = vi
      .spyOn(dispatch, 'dispatchToT3Thread')
      .mockResolvedValueOnce({
        ok: false, stdout: '', stderr: 'connect ECONNREFUSED', timedOut: false, failedBeforeDelivery: true,
      });

    // Definite pre-delivery failure releases the shared reservation so /respond can cleanly proceed
    const failed = await app.app.inject({
      method: 'POST',
      url: '/api/cards/native/reply',
      payload: { message: 'Blue', expectedQuestionsHash: qHash, clientRequestId: 'pre-del-1' },
    });
    expect(failed.statusCode).toBe(502);
    expect(failed.json()).toMatchObject({ dispatchFailedBeforeDelivery: true });
    expect(send).toHaveBeenCalledOnce();

    const respondOk = await app.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/requests/${requestId}/respond`,
      payload: { answers: { target: 'Green' }, expectedQuestionsHash: qHash, clientRequestId: 'after-pre-del' },
    });
    expect(respondOk.statusCode).toBe(200);
  });

  it('Codex R6 High #1: rejects legacy /reply missing expectedQuestionsHash on user_input_request cards with 409', async () => {
    const prodQuestions = [{
      id: 'target',
      question: 'Deploy now?',
      options: [{ label: 'Yes', description: 'Deploy to production' }],
    }];
    const { qHash } = seedNativePrompt(prodQuestions);
    const app = await open(asyncTransport(() => textResult({ requests: [] })));
    seedNativeCard(app.store, prodQuestions, qHash);

    const send = vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({
      ok: true, stdout: '{"messageId":"msg-r6-1"}', stderr: '', timedOut: false,
    });

    // Legacy R5 outbox retry omits expectedQuestionsHash -> MUST fail closed with 409!
    const unpinned = await app.app.inject({
      method: 'POST',
      url: '/api/cards/native/reply',
      payload: { message: 'Yes', clientRequestId: 'legacy-r5-retry' },
    });
    expect(unpinned.statusCode).toBe(409);
    expect(unpinned.json()).toMatchObject({ staleQuestions: true, dispatchFailedBeforeDelivery: true });
    expect(send).not.toHaveBeenCalled();

    // Control: matching expectedQuestionsHash succeeds
    const pinned = await app.app.inject({
      method: 'POST',
      url: '/api/cards/native/reply',
      payload: { message: 'Yes', expectedQuestionsHash: qHash, clientRequestId: 'pinned-retry' },
    });
    expect(pinned.statusCode).toBe(200);
    expect(send).toHaveBeenCalledOnce();
  });

  it.each([
    ['failed envelope status', { status: 'failed', requestIds: [requestId] }],
    ['malformed questions array with null', { items: [{ requestId, turnItemId, status: 'waiting', questions: [...questions, null] }] }],
    ['changed question inside nested payload', { items: [{ requestId, turnItemId, status: 'waiting', payload: { questions: [{ id: 'target', question: 'Changed question?' }] } }] }],
  ])('Codex R6 High #2: keeps reservation locked across restart when post-respond list returns %s', async (_label, badListPayload) => {
    const dbPath = file(`r6-h2-${Math.random().toString(36).slice(2)}.sqlite`);
    const { qHash } = seedNativePrompt(questions);
    let respondCount = 0;
    const mcp = asyncTransport((action) => {
      if (action === 'read') return textResult({ result: { payload: { request: { ...read, turnItemId, questions } } } });
      if (action === 'respond') {
        respondCount++;
        return sequenceResult;
      }
      return textResult(badListPayload);
    });

    const first = await open(mcp, dbPath);
    seedNativeCard(first.store, questions, qHash);

    const firstRes = await first.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/requests/${requestId}/respond`,
      payload: { answers: { target: 'Green' }, expectedQuestionsHash: qHash, clientRequestId: 'client-1' },
    });
    expect(firstRes.statusCode).toBe(200);
    expect(respondCount).toBe(1);

    // Restart against the same SQLite file -> second client with different ID MUST be blocked with 409!
    const restarted = await open(mcp, dbPath);
    const secondRes = await restarted.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/requests/${requestId}/respond`,
      payload: { answers: { target: 'Blue' }, expectedQuestionsHash: qHash, clientRequestId: 'client-2' },
    });
    expect(secondRes.statusCode).toBe(409);
    expect(respondCount).toBe(1);
  });

  it('Codex R6 High #6: two instances sharing SQLite with the same clientRequestId cannot double-submit after valid pending list', async () => {
    const dbPath = file('r6-h6-two-instance.sqlite');
    const { qHash } = seedNativePrompt(questions);
    let respondCount = 0;
    let releaseReadA!: () => void;
    let readAEntered!: () => void;
    const readAEnteredPromise = new Promise<void>((resolve) => { readAEntered = resolve; });

    const mcpA = asyncTransport(async (action) => {
      if (action === 'read') {
        readAEntered();
        await new Promise<void>((done) => { releaseReadA = done; });
        return textResult({ result: { payload: { request: { ...read, turnItemId, questions } } } });
      }
      if (action === 'respond') {
        respondCount++;
        return sequenceResult;
      }
      return textResult({ items: [{ requestId, turnItemId, status: 'waiting', questions }] });
    });
    const mcpB = asyncTransport((action) => {
      if (action === 'read') return textResult({ result: { payload: { request: { ...read, turnItemId, questions } } } });
      if (action === 'respond') {
        respondCount++;
        return sequenceResult;
      }
      return textResult({ items: [{ requestId, turnItemId, status: 'waiting', questions }] });
    });

    const appA = await open(mcpA, dbPath);
    const appB = await createApp({
      dbPath,
      disableTimer: true,
      configOverride: appA.config,
      uploadsDir: dir,
      mcpTransport: mcpB,
    });
    try {
      seedNativeCard(appA.store, questions, qHash);

      const payload = { answers: { target: 'Green' }, expectedQuestionsHash: qHash, clientRequestId: 'shared-client-id' };
      // Start A and hold it at MCP read (past its initial receipt check!)
      const reqA = appA.app.inject({
        method: 'POST',
        url: `/api/threads/${threadId}/requests/${requestId}/respond`,
        payload,
      });
      await readAEnteredPromise;

      // Let B complete with a valid still-pending list (confirming idempKey and releasing scopeKeys)
      const resB = await appB.app.inject({
        method: 'POST',
        url: `/api/threads/${threadId}/requests/${requestId}/respond`,
        payload,
      });
      expect(resB.statusCode).toBe(200);
      expect(respondCount).toBe(1);

      // Resume A -> atomic claim includes idempKey so A MUST fail with 409 without calling respond!
      releaseReadA();
      const resA = await reqA;
      expect(resA.statusCode).toBe(409);
      expect(respondCount).toBe(1);
    } finally {
      await appB.app.close();
    }
  });

  it.each([
    ['options:[null]', [{ id: 'target', question: 'Pick a color', options: [null] }]],
    ['non-array options', [{ id: 'target', question: 'Pick a color', options: 'Green' }]],
    ['multiSelect:"true"', [{ id: 'target', question: 'Pick a color', multiSelect: 'true', options: [{ label: 'Green' }] }]],
    ['non-string option label', [{ id: 'target', question: 'Pick a color', options: [{ label: 123 }] }]],
    ['null label with string value (R8 H1)', [{ id: 'target', question: 'Pick a color', options: [{ label: null, value: 'Green' }] }]],
  ])('Codex R7 High #1: post-submit malformed %s keeps native reservation closed across restart (200 then 409)', async (_label, malformedQuestions) => {
    const { qHash } = seedNativePrompt(questions);
    const dbPath = path.join(dir, `r7-h1-${Math.random().toString(36).slice(2)}.sqlite`);
    let respondCount = 0;

    const makeMcp = () =>
      asyncTransport((action) => {
        if (action === 'read') {
          return textResult({ result: { payload: { request: { ...read, turnItemId, questions } } } });
        }
        if (action === 'respond') {
          respondCount++;
          return sequenceResult;
        }
        return textResult({
          items: [{ requestId, turnItemId, status: 'waiting', questions: malformedQuestions }],
        });
      });

    const app1 = await open(makeMcp(), dbPath);
    seedNativeCard(app1.store, questions, qHash);
    const first = await app1.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/requests/${requestId}/respond`,
      payload: { answers: { target: 'Green' }, expectedQuestionsHash: qHash, clientRequestId: 'r7-h1-first' },
    });
    expect(first.statusCode).toBe(200);
    expect(respondCount).toBe(1);

    const app2 = await open(makeMcp(), dbPath);
    const second = await app2.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/requests/${requestId}/respond`,
      payload: { answers: { target: 'Blue' }, expectedQuestionsHash: qHash, clientRequestId: 'r7-h1-second' },
    });
    expect(second.statusCode).toBe(409);
    expect(respondCount).toBe(1);
  });
});
