import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../db.js';
import { createApp } from '../index.js';
import { evaluateCardWithRules } from '../services/preferences.js';
import type { InboxCard, PreferenceRule } from '../types.js';

const THREAD = 'thread-digest';
let dir: string;
let dbPath: string;
let server: Awaited<ReturnType<typeof createApp>>;

const start = async () => {
  server = await createApp({
    dbPath, disableTimer: true, uploadsDir: path.join(dir, 'uploads'), webDistDir: path.join(dir, 'no-web-build'),
    configOverride: { t3EnvironmentId: 'env-test', t3DataDir: dir, t3HistoryBin: '', wattsonDir: '', vaultDir: '', t3WatchEntry: '' },
  });
};

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rules-'));
  dbPath = path.join(dir, 'inbox.sqlite');
  vi.stubEnv('COMMAND_INBOX_CONFIG', path.join(dir, 'none.json'));
  await start();
});

afterEach(async () => {
  await server.app.close();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

const add = (id: string, over: Partial<InboxCard> = {}) => server.store.upsertCard({
  id, fingerprint: id, kind: 'decision', workspace: 'work', priority: 'normal', basePriority: 'normal', score: 60,
  status: 'open', title: `Card ${id}`, summary: `Card ${id}`, body: '', recommendedDefault: null, defaultDeadlinePkt: null,
  dueAt: null, askMessageId: `ask-${id}`, reversibleDefault: false, items: [], threadId: THREAD, threadTitle: 'Nightly digest',
  threadLink: null, sourceRef: null, sender: 'Agent', channel: 'T3 Thread', buriedTurns: 0,
  askCreatedAt: '2026-12-20T09:00:00.000Z', snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [],
  metadata: {}, ...over,
}).card;
const status = (id: string) => server.store.getCardById(id)!.status;
const call = async (method: 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
  const res = await server.app.inject({ method, url, payload });
  return { ...(res.json() as { rule: PreferenceRule }), code: res.statusCode };
};
/** Later cards of the thread go to Closed, as the page asks for it. */
const hideThread = { ruleType: 'suppress', matchField: 'thread_id', matchValue: THREAD, matchName: 'Nightly digest' };

describe('A rule that hides the cards of a thread', () => {
  it('hides the open ones and every later one, and gives back what it hid', async () => {
    add('by-hand');
    await call('POST', '/api/cards/by-hand/status', { status: 'hidden', note: 'hidden_by_operator' });
    add('open');
    add('elsewhere', { threadId: 'another-thread' });

    const { code, rule } = await call('POST', '/api/rules', hideThread);
    expect(code).toBe(200);
    expect(rule).toMatchObject({ ...hideThread, workspace: null, priorityOverride: null, reason: '', active: true });
    expect(['by-hand', 'open', 'elsewhere'].map(status)).toEqual(['hidden', 'hidden', 'open']);
    // What every collector asks of a card it files.
    expect(evaluateCardWithRules(add('later'), server.store.listRules()).status).toBe('hidden');

    await call('DELETE', `/api/rules/${rule.id}`);
    expect(server.store.listRules()).toEqual([]);
    expect(['by-hand', 'open', 'elsewhere'].map(status)).toEqual(['hidden', 'open', 'open']);
  });

  it('stays one rule when the same request arrives twice, and is on again when it was turned off', async () => {
    const first = (await call('POST', '/api/rules', hideThread)).rule;
    expect((await call('POST', '/api/rules', hideThread)).rule).toEqual(first);
    await call('PATCH', `/api/rules/${first.id}`, { active: false });
    add('open');
    expect(status('open')).toBe('open');
    expect((await call('POST', '/api/rules', hideThread)).rule).toEqual(first);
    expect(server.store.listRules()).toEqual([first]);
    expect(status('open')).toBe('hidden');
  });
});

describe('A rule that goes by words or by a sender', () => {
  it('holds in the one context it names, without regard to capitals or spaces around the words', async () => {
    add('here', { summary: 'The nightly digest is ready' });
    add('there', { summary: 'The nightly digest is ready', workspace: 'home', threadId: 'another-thread' });
    const words = { ruleType: 'suppress', workspace: 'work', matchField: 'keyword', matchValue: '  Digest is ready ' };
    const { rule } = await call('POST', '/api/rules', words);
    expect(rule).toMatchObject({ workspace: 'work', matchValue: 'Digest is ready', matchName: null });
    expect(['here', 'there'].map(status)).toEqual(['hidden', 'open']);
    // The same words in other capitals do the same.
    expect((await call('POST', '/api/rules', { ...words, matchValue: 'digest IS ready' })).rule.id).toBe(rule.id);
    // Everywhere is a rule of its own.
    expect((await call('POST', '/api/rules', { ...words, workspace: null })).rule.id).not.toBe(rule.id);
    expect(status('there')).toBe('hidden');
  });

  it('needs something to go by', async () => {
    expect((await call('POST', '/api/rules', { ruleType: 'suppress', matchField: 'keyword', matchValue: '   ' })).code).toBe(400);
    expect(server.store.listRules()).toEqual([]);
  });
});

describe('The name of the thread in a rule', () => {
  it('comes with a changed priority, and a card without a thread has none', async () => {
    add('in-thread');
    add('mail', { threadId: null, threadTitle: null, sender: 'Dana Reyes' });
    await call('POST', '/api/cards/in-thread/priority', { priority: 'urgent', remember: true });
    await call('POST', '/api/cards/mail/priority', { priority: 'low', remember: true });
    expect(server.store.listRules().map((r) => [r.matchField, r.matchValue, r.matchName, r.priorityOverride, r.reason]).sort())
      .toEqual([['sender', 'Dana Reyes', null, 'low', ''], ['thread_id', THREAD, 'Nightly digest', 'urgent', '']]);
  });

  it('is found for the rules of a version that kept none', async () => {
    add('older', { threadTitle: 'Digest' });
    add('newest');
    const rule = { ruleType: 'boost', priorityOverride: 'high', reason: '', active: true } as const;
    server.store.addRule({ ...rule, matchField: 'thread_id', matchValue: THREAD });
    server.store.addRule({ ...rule, matchField: 'thread_id', matchValue: 'a-thread-without-cards' });
    server.store.addRule({ ...rule, matchField: 'keyword', matchValue: 'launch' });
    server.store.db.exec(`
      UPDATE cards SET updated_at = '2026-12-19T09:00:00.000Z' WHERE id = 'older';
      ALTER TABLE preference_rules DROP COLUMN match_name;
    `);
    await server.app.close();
    await start();
    expect(Object.fromEntries(server.store.listRules().map((r) => [r.matchValue, r.matchName]))).toEqual({
      [THREAD]: 'Nightly digest', 'a-thread-without-cards': null, launch: null,
    });
    // Read again at every start after it, the name stays what it was.
    server.store.db.exec(`UPDATE cards SET thread_title = 'Renamed'`);
    const again = new Store(dbPath);
    expect(again.listRules().find((r) => r.matchValue === THREAD)?.matchName).toBe('Nightly digest');
    again.close();
  });
});
