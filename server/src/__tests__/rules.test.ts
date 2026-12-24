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
const hideThread = { ruleType: 'suppress', matchField: 'thread_id', matchValue: THREAD, matchName: 'Nightly digest', workspace: 'work' };

describe('A rule that hides the cards of a thread', () => {
  it('hides the open ones and every later one, and gives back what it hid', async () => {
    add('by-hand');
    await call('POST', '/api/cards/by-hand/status', { status: 'hidden', note: 'hidden_by_operator' });
    add('open');
    add('elsewhere', { threadId: 'another-thread' });

    const { code, rule } = await call('POST', '/api/rules', hideThread);
    expect(code).toBe(200);
    expect(rule).toMatchObject({ ...hideThread, priorityOverride: null, reason: '', active: true });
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

  it('holds when the thread is filed in another context', async () => {
    const { rule } = await call('POST', '/api/rules', hideThread);
    expect(evaluateCardWithRules(add('later', { workspace: 'home' }), server.store.listRules()).status).toBe('hidden');
    expect((await call('POST', '/api/rules', { ...hideThread, workspace: 'home' })).rule).toEqual(rule);
  });
});

describe('A deleted rule that comes back', () => {
  it('keeps the time it was made, so a later rule still wins over it', async () => {
    const older = { ruleType: 'demote', matchField: 'keyword', matchValue: 'digest', priorityOverride: 'low' };
    const { rule } = await call('POST', '/api/rules', { ...older, createdAt: '2026-12-01T09:00:00.000Z' });
    await call('POST', '/api/rules', hideThread);
    await call('DELETE', `/api/rules/${rule.id}`);
    expect((await call('POST', '/api/rules', rule)).rule).toMatchObject({ ...older, createdAt: '2026-12-01T09:00:00.000Z' });
    expect(server.store.listRules().map((r) => r.matchValue)).toEqual([THREAD, 'digest']);
  });

  it('comes back also with the long reason that an earlier version wrote', async () => {
    const reason = `Prioritized ${'Nightly digest '.repeat(30)}as low`;
    const { code, rule } = await call('POST', '/api/rules', { ...hideThread, reason });
    expect([code, rule.reason]).toEqual([200, reason]);
  });

  it('does not turn off the same rule that was made meanwhile', async () => {
    const { rule } = await call('POST', '/api/rules', hideThread);
    expect((await call('POST', '/api/rules', { ...rule, active: false })).rule).toEqual(rule);
    expect(server.store.listRules()).toEqual([rule]);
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

  it('goes by the whole name of a sender, and for a rule of an earlier version by a part of it', async () => {
    const mail = { threadId: null, threadTitle: null };
    add('dan', { ...mail, sender: 'Dan' });
    add('dana', { ...mail, sender: 'Dana Reyes' });
    const hideDan = { ruleType: 'suppress', matchField: 'sender', matchValue: 'Dan', matchName: 'Dan' } as const;
    const { rule } = await call('POST', '/api/rules', hideDan);
    expect(['dan', 'dana'].map(status)).toEqual(['hidden', 'open']);
    await call('DELETE', `/api/rules/${rule.id}`);
    await call('POST', '/api/rules', { ...hideDan, matchName: null });
    expect(['dan', 'dana'].map(status)).toEqual(['hidden', 'hidden']);
  });

  it('does not turn the wider rule of an earlier version on again for one by the whole name', async () => {
    const mail = { threadId: null, threadTitle: null };
    const byPart = { ruleType: 'suppress', matchField: 'sender', matchValue: 'Dan' };
    const older = (await call('POST', '/api/rules', byPart)).rule;
    await call('PATCH', `/api/rules/${older.id}`, { active: false });
    add('dan', { ...mail, sender: 'Dan' });
    add('dana', { ...mail, sender: 'Dana Reyes' });
    const { rule } = await call('POST', '/api/rules', { ...byPart, matchName: 'Dan' });
    expect(rule.id).not.toBe(older.id);
    expect(['dan', 'dana'].map(status)).toEqual(['hidden', 'open']);
  });

  it('needs something to go by', async () => {
    expect((await call('POST', '/api/rules', { ruleType: 'suppress', matchField: 'keyword', matchValue: '   ' })).code).toBe(400);
    expect(server.store.listRules()).toEqual([]);
  });
});

describe('The name in a rule', () => {
  it('comes with a changed priority, and with the context of a thread', async () => {
    add('in-thread');
    add('mail', { threadId: null, threadTitle: null, sender: 'Dana Reyes' });
    await call('POST', '/api/cards/in-thread/priority', { priority: 'urgent', remember: true });
    await call('POST', '/api/cards/mail/priority', { priority: 'low', remember: true });
    expect(server.store.listRules().map((r) => [r.matchValue, r.matchName, r.workspace, r.priorityOverride, r.reason]).sort())
      .toEqual([['Dana Reyes', 'Dana Reyes', null, 'low', ''], [THREAD, 'Nightly digest', 'work', 'urgent', '']]);
  });

  it('is found for the rules of a version that kept none', async () => {
    add('older', { threadTitle: 'Digest', workspace: 'home' });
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
    expect(Object.fromEntries(server.store.listRules().map((r) => [r.matchValue, [r.matchName, r.workspace]]))).toEqual({
      [THREAD]: ['Nightly digest', 'work'], 'a-thread-without-cards': [null, null], launch: [null, null],
    });
    // Read again at every start after it, the name stays what it was.
    server.store.db.exec(`UPDATE cards SET thread_title = 'Renamed'`);
    const again = new Store(dbPath);
    expect(again.listRules().find((r) => r.matchValue === THREAD)?.matchName).toBe('Nightly digest');
    again.close();
  });
});
