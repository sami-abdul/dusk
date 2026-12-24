import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../index.js';
import type { InboxCard } from '../types.js';

let dir: string;
let server: Awaited<ReturnType<typeof createApp>>;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'closed-list-'));
  vi.stubEnv('COMMAND_INBOX_CONFIG', path.join(dir, 'none.json'));
  server = await createApp({
    dbPath: path.join(dir, 'inbox.sqlite'), disableTimer: true, uploadsDir: path.join(dir, 'uploads'), webDistDir: path.join(dir, 'no-web-build'),
    configOverride: { t3EnvironmentId: 'env-test', t3DataDir: dir, t3HistoryBin: '', wattsonDir: '', vaultDir: '', t3WatchEntry: '' },
  });
});

afterEach(async () => {
  await server.app.close();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

const at = (hour: number) => `2026-12-20T${String(hour).padStart(2, '0')}:00:00.000Z`;
const add = (id: string, over: Partial<InboxCard> = {}) => server.store.upsertCard({
  id, fingerprint: id, kind: 'decision', workspace: 'work', priority: 'normal', basePriority: 'normal', score: 60,
  status: 'open', title: `Card ${id}`, summary: `Card ${id}`, body: '', recommendedDefault: null, defaultDeadlinePkt: null,
  dueAt: null, askMessageId: `ask-${id}`, reversibleDefault: false, items: [], threadId: `thread-${id}`, threadTitle: `Thread ${id}`,
  threadLink: null, sourceRef: null, sender: 'Agent', channel: 'T3 Thread', buriedTurns: 0,
  askCreatedAt: at(1), snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {}, ...over,
}).card;
const rule = async (matchValue: string) => {
  const res = await server.app.inject({ method: 'POST', url: '/api/rules', payload: { ruleType: 'suppress', matchField: 'thread_id', matchValue, reason: 'Noise' } });
  expect(res.statusCode).toBe(200);
};

describe('The list of closed cards', () => {
  it('has the ones that were closed last, whatever was written to the others since', () => {
    for (const hour of [3, 5, 4]) {
      add(`done-${hour}`);
      server.store.updateCardStatus(`done-${hour}`, 'done', { resolvedAt: at(hour) });
    }
    // A rule hid it as it came in, so it has the time of its question.
    add('came-hidden', { status: 'hidden', resolutionNote: 'suppressed_by_rule', askCreatedAt: at(2) });
    // The two oldest are written to after all the others.
    for (const id of ['done-3', 'came-hidden']) server.store.updateCardPriorityAndScore(id, 'low', 20, []);
    const listed = (limit: number) => server.store.listSnapshotCards(limit).map(({ id }) => id);
    expect(listed(4)).toEqual(['done-5', 'done-4', 'done-3', 'came-hidden']);
    expect(listed(2)).toEqual(['done-5', 'done-4']);
  });

  it('says of a card that a rule hides while T3 is read when that was, and not when its question came', () => {
    add('waits');
    const before = new Date().toISOString();
    const { status, resolvedAt } = add('waits', { status: 'hidden', resolutionNote: 'suppressed_by_rule', threadTitle: 'Nightly digest' });
    expect(status).toBe('hidden');
    expect(resolvedAt! >= before).toBe(true);
    // The next read finds it hidden and leaves the time alone.
    expect(add('waits', { status: 'hidden', resolutionNote: 'suppressed_by_rule', threadTitle: 'Morning digest' }).resolvedAt).toBe(resolvedAt);
  });

  it('writes nothing to a card that a new rule leaves as it is', async () => {
    add('elsewhere');
    add('noisy');
    await rule('thread-noisy');
    const hidden = server.store.getCardById('noisy')!;
    expect(hidden).toMatchObject({ status: 'hidden', resolutionNote: 'suppressed_by_rule' });
    const elsewhere = server.store.getCardById('elsewhere');
    await rule('thread-of-another');
    expect(server.store.getCardById('elsewhere')).toEqual(elsewhere);
    expect(server.store.getCardById('noisy')).toEqual(hidden);
  });
});
