import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../index.js';
import * as llm from '../services/automation-llm.js';
import type { InboxCard } from '../types.js';

/** What a press on "Tidy now" is told, and that a second press starts nothing while the first one runs. */

const first = '2026-12-18T06:00:00.000Z';
const second = '2026-12-18T07:00:00.000Z';
let home: string;
let server: Awaited<ReturnType<typeof createApp>>;

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'tidy-now-'));
  const folder = path.join(home, 'userdata');
  fs.mkdirSync(folder);
  const file = (name: string) => path.join(folder, name);
  vi.stubEnv('T3CODE_HOME', home);
  vi.stubEnv('COMMAND_INBOX_CONFIG', file('fixture.json'));
  fs.writeFileSync(file('fixture.json'), JSON.stringify({ t3EnvironmentId: 'fixture' }));
  fs.writeFileSync(file('environment-id'), 'fixture');
  server = await createApp({
    disableTimer: true, dbPath: ':memory:', uploadsDir: file('uploads'),
    configOverride: {
      t3DataDir: folder, t3HistoryBin: file('reader.cjs'), t3CliBin: file('dispatch.cjs'), vaultDir: folder, apiToken: null,
      workspaces: [{ id: 'studio', label: 'Studio', commsFilePatterns: [], threadTitlePatterns: [], trackerSources: [], teamMemberNames: [] }],
      operatorNames: ['Operator'], excludeThreadTitlePatterns: [], metaThreadTitlePatterns: [],
    },
  });
});

afterEach(async () => {
  await server.app.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

const post = (url: string, payload: object = {}) => server.app.inject({ url, method: 'POST', payload });
const run = async (taskId?: string) => (await post('/api/automation/run', taskId ? { taskId } : {})).json();
const settings = async () => (await server.app.inject({ url: '/api/automation/settings' })).json().settings;
const patch = async (payload: object) => server.app.inject({ url: '/api/automation/settings', method: 'PATCH', payload });
const pickPlan = async () => patch({ provider: 'slot', model: 'model-a', profile: (await settings()).profile });
const snapshot = async () => (await server.app.inject({ url: '/api/snapshot' })).json();
const open = () => server.store.listCards('open').map(({ id }) => id).filter((id) => !id.startsWith('auto-health:')).sort();

function seed(id: string, threadId: string, summary: string, askCreatedAt: string, metadata: InboxCard['metadata'] = {}) {
  return server.store.upsertCard({
    id, fingerprint: id, kind: 'decision', workspace: 'studio', priority: 'normal', basePriority: 'normal', score: 60, status: 'open',
    title: summary, summary, body: summary, recommendedDefault: null, defaultDeadlinePkt: null, dueAt: null, askMessageId: `ask-${id}`,
    reversibleDefault: false, items: [], threadId, threadTitle: 'Shop', threadLink: null, sourceRef: `t3:${threadId}`, sender: 'Inbox',
    channel: 'T3 Thread', buriedTurns: 0, askCreatedAt, snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata,
  }).card;
}
/** The same question asked again in each of these threads, so the older one of each is over. */
const askedTwice = (...threads: string[]) => {
  for (const thread of threads) {
    seed(`${thread}-old`, thread, 'Confirm the region for the shop.', first);
    seed(`${thread}-new`, thread, 'Confirm the region for the shop.', second);
  }
};

describe('what a run says of itself', () => {
  it('names the cards that it closed, and Undo opens them for good', async () => {
    askedTwice('a', 'b', 'c');
    const ran = await run();
    expect(ran).toMatchObject({ ok: true, did: '', unfinished: '', hold: 'pick' });
    expect(ran.closed.map(({ id }: InboxCard) => id).sort()).toEqual(['a-old', 'b-old', 'c-old']);
    expect(open()).toEqual(['a-new', 'b-new', 'c-new']);

    expect((await post('/api/cards/batch-restore', { entries: ran.closed })).json()).toMatchObject({ ok: true, restoredCount: 3, skippedCount: 0 });
    expect(open()).toHaveLength(6);
    expect(await run()).toMatchObject({ closed: [], did: '' });
    expect(open()).toHaveLength(6);
  });

  it('leaves a card alone that has changed since', async () => {
    askedTwice('a', 'b');
    const { closed } = await run();
    server.store.updateCardStatus('a-old', 'hidden', { resolutionNote: 'hidden_by_operator' });
    expect((await post('/api/cards/batch-restore', { entries: closed })).json()).toMatchObject({ restoredCount: 1, skippedCount: 1 });
    expect(server.store.getCardById('a-old')?.status).toBe('hidden');
  });

  it('leaves out what it closed in a group that the person hid', async () => {
    askedTwice('a');
    await server.app.inject({ url: '/api/settings/contexts', method: 'PATCH', payload: { contextId: 'studio', hidden: true } });
    const ran = await run();
    expect(server.store.getCardById('a-old')?.status).toBe('done');
    expect(ran.snapshot.cards.map(({ id }: InboxCard) => id)).not.toContain('a-old');
    expect(ran.closed).toEqual([]);
  });

  it('says what keeps it from more, in the order in which a person can change it', async () => {
    expect(await run()).toMatchObject({ closed: [], did: '', hold: 'pick' });
    await patch({ enabled: false });
    expect(await run()).toMatchObject({ hold: 'off' });
    const { tasks } = await settings();
    await patch({ tasks: Object.fromEntries(tasks.map(({ id }: { id: string }) => [id, false])) });
    expect(await run()).toMatchObject({ hold: 'parts', runs: [] });
  });

  it('misses no plan where there is no T3 to have one', async () => {
    fs.rmSync(path.join(home, 'userdata', 'environment-id'));
    askedTwice('a');
    const ran = await run();
    expect(ran).toMatchObject({ ok: true, did: '', unfinished: '', hold: null });
    expect(ran.closed).toMatchObject([{ id: 'a-old' }]);
    const { tasks } = await settings();
    await patch({ tasks: Object.fromEntries(tasks.map(({ id }: { id: string }) => [id, false])) });
    expect(await run()).toMatchObject({ hold: 'parts' });
  });

  it('needs nothing more with a plan that can serve', async () => {
    await pickPlan();
    vi.spyOn(llm, 'runStructuredLlm').mockResolvedValue({ ok: true, data: {} } as never);
    expect(await run()).toMatchObject({ ok: true, closed: [], did: '', unfinished: '', hold: null });
  });

  it('names what was closed before the plan failed', async () => {
    askedTwice('a');
    // Two asks of one thread that no rule can tell apart go to the plan.
    seed('p', 'x', 'Pick a colour for the shop front.', first);
    seed('q', 'x', 'Name a date for the opening.', second);
    await pickPlan();
    const asked = vi.spyOn(llm, 'runStructuredLlm').mockResolvedValue({ ok: false, error: 'No answer.', sent: true } as never);
    const ran = await run();
    expect(asked).toHaveBeenCalled();
    expect(ran).toMatchObject({ ok: false, unfinished: 'No answer.' });
    expect(ran.closed).toMatchObject([{ id: 'a-old', status: 'open', expectedStatus: 'done', expectedResolutionNote: 'superseded_duplicate' }]);
  });
});

describe('two presses at once', () => {
  it('starts one run, and every window hears that it goes on', async () => {
    seed('p', 'x', 'Pick a colour for the shop front.', first);
    seed('q', 'x', 'Name a date for the opening.', second);
    await pickPlan();
    let answer!: (value: unknown) => void;
    const asked = vi.spyOn(llm, 'runStructuredLlm').mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }) as never);
    const running = run();
    await vi.waitFor(() => expect(asked).toHaveBeenCalledOnce());
    expect((await snapshot()).tidying).toBe(true);

    const again = await run();
    expect(again).toMatchObject({ ok: true, already: true, runs: [], closed: [], summary: 'Tidying is running already.' });
    expect(asked).toHaveBeenCalledOnce();

    asked.mockResolvedValue({ ok: true, data: { duplicates: [] } } as never);
    answer({ ok: true, data: { duplicates: [{ olderId: 'p', newerId: 'q' }] } });
    const ran = await running;
    expect(ran.already).toBeUndefined();
    expect(ran.snapshot.tidying).toBeUndefined();
    expect((await snapshot()).tidying).toBeUndefined();
    expect((await run()).already).toBeUndefined();
  });
});
