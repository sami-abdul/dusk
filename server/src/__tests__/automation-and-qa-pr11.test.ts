import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import * as dispatch from '../actions/t3-dispatch.js';
import { classifyCommsAttention, collectVaultComms, extractLastMessages } from '../collectors/comms.js';
import {
  classifyDefaultAction,
  collectFromT3,
  hashReplyText,
  inferCardKindAndPriority,
  isExplicitAuthCompletion,
  isGeneralFollowUp,
  parseClosingBlock,
  parseDeadlineToIso,
} from '../collectors/t3.js';
import * as healthCollector from '../collectors/health.js';
import * as runtimeCollector from '../collectors/t3-runtime-requests.js';
import * as t3Collector from '../collectors/t3.js';
import * as trackers from '../collectors/trackers.js';
import type { Store } from '../db.js';
import { createApp } from '../index.js';
import * as llm from '../services/automation-llm.js';
import { AutomationService } from '../services/automation.js';
import { immediateHealthCards } from '../services/alert-cards.js';
import { SyncEngine } from '../sync.js';
import type { CommsItem, HealthCheck, InboxCard, SubscriptionStatus } from '../types.js';

const first = '2026-12-18T06:00:00.000Z';
const second = '2026-12-18T07:00:00.000Z';
const manual = '/api/automation/run';
const preferences = '/api/automation/settings';
const model = { provider: 'slot', model: 'model-a', effort: 'high' };
const workspaces = [{
  id: 'test', label: 'Test', commsFilePatterns: [], threadTitlePatterns: [],
  trackerSources: [], teamMemberNames: ['Teammate'],
}];
let directory: string;
let server: Awaited<ReturnType<typeof createApp>>;
const file = (name: string) => path.join(directory, name);
const stubEmptyHistory = () => fs.writeFileSync(file('reader.cjs'), '#!/bin/sh\necho "[]"\n', { mode: 0o700 });
const start = (disableTimer = true, dbPath = ':memory:') => createApp({
  disableTimer, dbPath, uploadsDir: file('uploads'),
  configOverride: {
    t3DataDir: directory, t3HistoryBin: file('reader.cjs'), t3CliBin: file('dispatch.cjs'),
    vaultDir: directory, apiToken: null, workspaces, operatorNames: ['Operator'],
    excludeThreadTitlePatterns: [], metaThreadTitlePatterns: [],
  },
});
const post = (url: string, payload: Record<string, unknown> = {}) =>
  server.app.inject({ url, method: 'POST', payload });
// Leaves a lost confirm as a version did that kept no record of notes about drafts.
const beforeNotes = ({ store }: { store: Store }) => store.db.exec(
  'DELETE FROM dispatched_replies WHERE card_id IS NULL AND draft_id IS NOT NULL; UPDATE dispatched_replies SET draft_id = NULL'
);
const settings = async () => (await server.app.inject({ url: preferences })).json().settings;
// As the Settings page does: a change to the plan names the T3 profile the page read its plans under.
const patch = async (payload: Record<string, unknown>) => {
  const plan = 'provider' in payload || 'model' in payload || 'effort' in payload;
  const body = plan && !('profile' in payload) ? { ...payload, profile: (await settings()).profile } : payload;
  return server.app.inject({ url: preferences, method: 'PATCH', payload: body });
};
const run = async (taskId?: string) => (await post(manual, taskId ? { taskId } : {})).json();

beforeEach(async () => {
  // T3 keeps its data in a folder named userdata under its home, the only layout the t3 command can
  // be pointed at. This test's folder is that home, so the command takes no extra flag.
  directory = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-qa-')), 'userdata');
  fs.mkdirSync(directory);
  vi.stubEnv('T3CODE_HOME', path.dirname(directory));
  vi.stubEnv('COMMAND_INBOX_CONFIG', file('fixture.json'));
  fs.writeFileSync(file('fixture.json'), JSON.stringify({ t3EnvironmentId: 'fixture' }));
  server = await start();
});

afterEach(async () => {
  await server.app.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(path.dirname(directory), { recursive: true, force: true });
});

function seed(id: string, summary: string, overrides: Partial<InboxCard> = {}) {
  return server.store.upsertCard({
    id, fingerprint: id, kind: 'decision', workspace: 'test', priority: 'normal', basePriority: 'normal',
    score: 60, status: 'open', title: summary, summary, body: summary, recommendedDefault: null,
    defaultDeadlinePkt: null, dueAt: null, askMessageId: 'ask-' + id, reversibleDefault: false,
    items: [], threadId: 'test-thread', threadTitle: 'Test', threadLink: null, sourceRef: 't3:test-thread',
    sender: 'Inbox', channel: 'T3 Thread', buriedTurns: 0, askCreatedAt: first, snoozedUntil: null,
    resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {}, ...overrides,
  }).card;
}

function comm(overrides: Partial<CommsItem> = {}): CommsItem {
  return {
    id: 'conversation', workspace: 'test', channel: 'WhatsApp', direction: 'inbound', state: 'needs_reply',
    contact: 'Contact', subject: 'Status', preview: 'Contact: Any update?', fullText: 'Any update?',
    messages: [{ id: 'event-1', isOperator: false, sender: 'Contact', sentAt: first, text: 'Any update?' }],
    sourceFile: 'test-whatsapp.md', threadId: null, threadLink: null, createdAt: first, updatedAt: first,
    ...overrides,
  };
}

function health(id: string, state: HealthCheck['state'], summary: string): HealthCheck {
  return { id, category: 'connector', name: id, state, summary, detail: null,
    repairHint: null, lastCheckedAt: second, lastSuccessAt: first };
}

function subscription(state: SubscriptionStatus['state']): SubscriptionStatus {
  return { id: 'sub', providerId: 'slot', name: 'Slot', provider: 'codex', state,
    canServe: state === 'can_serve', fiveHourPct: null, sevenDayPct: null, fiveHourResetsAt: null,
    sevenDayResetsAt: null, runs24h: 0, failedRuns24h: 0, routingOrder: null, isLastResort: false, updatedAt: first };
}

describe('Automation API and schedule', () => {
  it('persists settings, runs enabled tasks in order, emits snapshots and caps history across restarts', async () => {
    await server.app.close();
    server = await start(true, file('data.db'));
    expect(await settings()).toMatchObject({ enabled: true, provider: '', model: '', effort: null,
      intervalMinutes: 15, updatedAt: null, recentRuns: [],
      tasks: ['reconcile_cards', 'reconcile_comms', 'triage_degraded_health', 'summarize_comms'].map((id) => ({
        id, enabled: true, lastRunAt: null, lastStatus: 'idle', lastDurationMs: null,
      })) });
    const result = await patch({ intervalMinutes: 0, tasks: { reconcile_comms: false }, effort: '' });
    expect(result.json()).toMatchObject({ ok: true, settings: { intervalMinutes: 0, effort: null } });
    const emit = vi.fn();
    server.sync.subscribe(emit);
    const all = await run();
    expect(all.ok).toBe(true);
    // The summaries need a plan, and none is picked here.
    expect(all.runs.map((r: { taskId: string }) => r.taskId)).toEqual(['reconcile_cards', 'triage_degraded_health']);
    expect(all.run.trigger).toBe('run_all');
    expect(emit).toHaveBeenCalled();
    expect(all.snapshot.snapshotSeq).toEqual(expect.any(Number));
    const direct = await run('reconcile_comms');
    expect(direct.run).toMatchObject({ trigger: 'manual', status: 'ok', taskId: 'reconcile_comms', durationMs: expect.any(Number) });
    for (let i = 0; i < 10; i++) await run();
    const saved = JSON.parse(server.store.getMeta('automation_settings')!);
    expect(saved.recentRuns).toHaveLength(20);
    expect(saved.tasks[1]).toMatchObject({ enabled: false, lastStatus: 'ok' });
    await server.app.close();
    server = await start(true, file('data.db'));
    // The T3 profile is read from the folder, which names none here, not from the stored row. Whether a plan
    // may sort is kept beside it, for each profile. What a task waits for is made of all that.
    const tasks = saved.tasks.map((task: { id: string }) =>
      (task.id === 'summarize_comms' ? { ...task, waitsFor: 'This starts once T3 runs on this computer and you pick one of its plans.' } : task));
    expect(await settings()).toEqual({ ...saved, tasks, profile: 'local', sorting: false });
  });

  it('rejects unknown tasks, invalid effort, model flags and out-of-range intervals', async () => {
    expect((await post(manual, { taskId: 'absent' })).statusCode).toBe(400);
    for (const invalid of [
      { intervalMinutes: -1 }, { intervalMinutes: 1441 }, { intervalMinutes: 2.5 },
      { tasks: { unknown: false } }, { effort: 'very high' }, { effort: 'a'.repeat(33) }, { model: '--flag' },
    ]) expect((await patch(invalid)).statusCode).toBe(400);
    expect((await patch({ ...model, intervalMinutes: 1440 })).statusCode).toBe(200);
    expect(await settings()).toMatchObject(model);
  });

  it('replaces timers on patch, honors both disable switches and stops on close', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await patch({ intervalMinutes: 1 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await settings()).recentRuns).toHaveLength(0);
    await server.app.close();
    vi.spyOn(SyncEngine.prototype, 'syncNow').mockImplementation(async function (this: SyncEngine) {
      return this.buildSnapshot();
    });
    server = await start(false);
    await patch({ intervalMinutes: 1, tasks: { reconcile_cards: false, reconcile_comms: false, summarize_comms: false } });
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await settings()).recentRuns).toMatchObject([{ taskId: 'triage_degraded_health', trigger: 'scheduled' }]);
    await patch({ intervalMinutes: 0 });
    await vi.advanceTimersByTimeAsync(120_000);
    await patch({ intervalMinutes: 1, enabled: false });
    await vi.advanceTimersByTimeAsync(120_000);
    expect((await settings()).recentRuns).toHaveLength(1);
    await patch({ enabled: true });
    await server.app.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ['is on', { enabled: true }, 1], ['is off', { enabled: false }, 0], ['runs by hand alone', { intervalMinutes: 0 }, 0], ['has one', model, 0],
  ])('asks for the plan that is missing half a minute after a start, when tidying %s', async (_, how, times) => {
    const dbPath = file('started-again.sqlite');
    await server.app.close();
    server = await start(true, dbPath);
    const looks = vi.spyOn(AutomationService.prototype, 'choosePlan').mockResolvedValue({ provider: '', model: '', effort: null });
    const { state } = (await server.app.inject({ url: '/api/onboarding/state' })).json();
    expect((await post('/api/onboarding/complete', { expectedVersion: state.version })).statusCode).toBe(200);
    // The end of setup looks once.
    await vi.waitFor(() => expect(looks).toHaveBeenCalledOnce(), { timeout: 8_000 });
    looks.mockClear();
    expect((await patch(how)).statusCode).toBe(200);
    await server.app.close();
    vi.spyOn(SyncEngine.prototype, 'syncNow').mockImplementation(async function (this: SyncEngine) {
      return this.buildSnapshot();
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    server = await start(false, dbPath);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(looks).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(looks).toHaveBeenCalledTimes(times);
  });

  it('asks for no plan at the end of a setup with tidying off', async () => {
    const looks = vi.spyOn(AutomationService.prototype, 'choosePlan').mockResolvedValue({ provider: '', model: '', effort: null });
    expect((await patch({ enabled: false })).statusCode).toBe(200);
    const { state } = (await server.app.inject({ url: '/api/onboarding/state' })).json();
    expect((await post('/api/onboarding/complete', { expectedVersion: state.version })).statusCode).toBe(200);
    // It would ask once this computer's first try to connect is over.
    await server.environments.registerLocal();
    await new Promise(setImmediate);
    expect(looks).not.toHaveBeenCalled();
  });

  it('guards in-flight tasks and ignores delayed decisions about a newer inbound event', async () => {
    const multi = comm({
      messages: [
        { id: 'event-1', isOperator: false, sender: 'Contact', sentAt: first, text: 'Any update?' },
        { id: 'event-2', isOperator: false, sender: 'Helper', sentAt: second, text: 'Sent the file.' },
      ],
    });
    server.store.upsertCommsItem(multi);
    await patch(model);
    const pending = Promise.withResolvers<llm.LlmResult<{ resolvedIds: string[] }>>();
    const assist = vi.spyOn(llm, 'runStructuredLlm').mockReturnValue(pending.promise);
    const active = run('reconcile_comms');
    await vi.waitFor(() => expect(assist).toHaveBeenCalledOnce());
    const duplicate = await run('reconcile_comms');
    expect(duplicate.run.status).toBe('skipped');
    expect(duplicate.settings.tasks[1].lastStatus).toBe('running');
    await patch({ intervalMinutes: 30 });
    server.store.upsertCommsItem(comm({ sourceMessageId: 'event-3', lastInboundAt: second }));
    pending.resolve({ ok: true, data: { resolvedIds: ['conversation'] } });
    expect((await active).settings.intervalMinutes).toBe(30);
    expect(assist).toHaveBeenCalledOnce();
    expect(server.store.getCommsById('conversation')?.state).toBe('needs_reply');
  });
});

describe('Card reconciliation', () => {
  it('collapses refreshed links for one account and keeps different accounts, providers and workspaces', async () => {
    const account = (service: string, region: string, code: string) =>
      'Sign in to ' + service + ' for QA ' + region + ' via https://login.example.invalid/device/' + code + '. The link expires in 10 minutes.';
    const grant = { kind: 'auth_grant' } as const;
    seed('old', account('AWS', 'south', 'A'), grant);
    seed('other', account('AWS', 'north', 'B'), grant);
    seed('provider', account('GitHub', 'south', 'C'), grant);
    seed('workspace', account('AWS', 'south', 'D'), { ...grant, workspace: 'second' });
    seed('fresh', account('AWS', 'south', 'E'), { ...grant, askCreatedAt: second });
    await run('reconcile_cards');
    expect(server.store.getCardById('old')).toMatchObject({ status: 'done', resolutionReason: 'superseded_duplicate' });
    expect(server.store.listCards('open').map((card) => card.id).sort()).toEqual(['fresh', 'other', 'provider', 'workspace']);
  });

  it('retires only subsumed asks and keeps active requests, unrelated asks and outbound drafts', async () => {
    const ask = 'Review QA-12 and grant access to test queue';
    seed('prior', ask);
    seed('different', 'Review QA-13 and grant access to test queue');
    seed('unrelated', 'Which font should I use?');
    seed('draft', ask, { kind: 'outbound_draft', askCreatedAt: '2026-12-18T06:02:00Z' });
    seed('runtime', ask, { metadata: { t3RuntimeRequest: { status: 'pending' } } });
    seed('heartbeat', 'Still need you to review QA-12 and grant access to test queue, then choose a colour.', { askCreatedAt: second });
    await run('reconcile_cards');
    expect(server.store.getCardById('prior')?.status).toBe('done');
    for (const id of ['different', 'unrelated', 'draft', 'runtime', 'heartbeat']) {
      expect(server.store.getCardById(id)?.status, id).toBe('open');
    }
  });

  it('requires a unique matching terminal PR and a review or merge ask', async () => {
    const metadata = { pullRequests: [
      { repository: 'org/repo', number: 1, snapshot: { state: 'OPEN' } },
      { repository: 'org/repo', number: 2, snapshot: { state: 'MERGED' } },
      { repository: 'org/repo', number: 3, snapshot: { state: 'CLOSED' } },
      { repository: 'org/other', number: 2, snapshot: { state: 'OPEN' } },
    ] };
    for (const [id, ask] of Object.entries({
      open: 'Please review org/repo#1.', merged: 'Please review and merge org/repo#2.',
      closed: 'Merge PR #3', other: 'Review org/other#2', ambiguous: 'Review #2',
      unrelated: 'Update the runbook after org/repo#2.', extra: 'Merge #3 then update the runbook.',
    })) seed(id, ask, { kind: 'pr_review', metadata });
    await run('reconcile_cards');
    expect(server.store.getCardById('merged')?.resolutionReason).toBe('pr_merged');
    expect(server.store.getCardById('closed')?.resolutionReason).toBe('pr_closed');
    expect(server.store.listCards('open').map((card) => card.id).sort()).toEqual(['ambiguous', 'extra', 'open', 'other', 'unrelated']);
  });
});

describe('Comms attention and event identity', () => {
  it.each([
    ['[WhatsApp message type 59, not shown by the bridge]', 'bridge_stub'],
    ['[one-time code omitted]', 'bridge_stub'], ["I replied 'done'", 'operator_replied'],
    ['Operator replied "done"', 'operator_replied'], ['Already replied.', 'operator_replied'],
    ['No reply needed', 'acknowledged'], ['No response needed', 'acknowledged'],
    ['Never mind, found them.', 'acknowledged'], ['Nevermind', 'acknowledged'],
    ['Found them.', 'acknowledged'], ['All sorted', 'acknowledged'], ['Please disregard.', 'acknowledged'],
  ])('classifies %s', (text, waitReason) => {
    const parsed = extractLastMessages('**Contact**: ' + text, 'WhatsApp', ['Operator'])!;
    expect(classifyCommsAttention({ channel: 'WhatsApp', parsed })).toMatchObject({ state: 'waiting', waitReason });
  });

  it('matches complete identities, preserves requests before thanks, and checks who answered a group', () => {
    function classify(sender: string, response: string) {
      const parsed = extractLastMessages('**Contact**: When is the demo?\n**' + sender + '**: ' + response, 'WhatsApp', ['Operator'])!;
      return classifyCommsAttention({ channel: 'WhatsApp', parsed, teamMemberNames: ['Teammate'] });
    }
    expect(classify('Operator Support', 'Please confirm the time?').state).toBe('needs_reply');
    expect(classify('operator', 'At noon').waitReason).toBe('operator_replied');
    expect(classify('Contact', 'Thanks!').state).toBe('needs_reply');
    expect(classify('Teammate', 'Thanks!').state).toBe('needs_reply');
    expect(classify('Teammate', 'At noon').waitReason).toBe('handled_by_team');
    expect(classify('Teammate', 'Operator, can you confirm?').state).toBe('needs_reply');
    const parsed = extractLastMessages('From: Operator Support <support@example.invalid>\nHi', 'Email', ['Operator'])!;
    expect(parsed.isOperatorLast).toBe(false);
  });

  it('uses workspace teammates, historical file markers, and latest received dates on backfills', async () => {
    fs.mkdirSync(file('meetings'));
    fs.writeFileSync(file('meetings/group-whatsapp.md'), '---\nchannel: whatsapp\n---\n**Contact**: When?\n**Teammate**: Noon.');
    const collected = collectVaultComms(server.config);
    expect(collected.items[0]?.waitReason).toBe('handled_by_team');
    for (const suffix of ['backlog-one', 'quoted-reply', 'archive', 'backfill']) {
      server.store.upsertCommsItem(comm({ id: suffix, sourceFile: 'mail-' + suffix + '.md',
        fullText: 'Received: 2001-01-01\nReceived: 2002-01-01\nAny update?' }));
    }
    await run('reconcile_comms');
    expect(server.store.listComms().map((row) => row.waitReason)).toEqual(Array(4).fill('archive_backfill'));
  });

  it('ignores preview-only changes on legacy rows that have no event ID', () => {
    const original = comm({ messages: [] });
    server.store.upsertCommsItem(original);
    server.store.updateCommsState(original.id, 'archived');
    server.store.upsertCommsItem({ ...original, preview: 'New formatting', updatedAt: second });
    expect(server.store.getCommsById(original.id)?.state).toBe('archived');
  });

  it('recognises an appended event even if the source envelope still describes the previous message', () => {
    const original = comm({ sourceMessageId: 'event-1', lastInboundAt: first });
    server.store.upsertCommsItem(original);
    server.store.updateCommsState(original.id, 'archived');
    const reminder = { ...original.messages![0], id: 'event-2', sentAt: second };
    server.store.upsertCommsItem({ ...original, messages: [...original.messages!, reminder] });
    expect(server.store.getCommsById(original.id)?.state).toBe('needs_reply');
  });

  it('reopens only for new inbound events, even if a reminder repeats the same text', () => {
    const { store } = server;
    const original = comm();
    store.upsertCommsItem(original);
    store.updateCommsState(original.id, 'archived');
    store.upsertCommsItem({ ...original, preview: 'Reformatted preview', updatedAt: second });
    expect(store.getCommsById(original.id)?.state).toBe('archived');
    store.upsertCommsItem({ ...original, messages: [...original.messages!, { ...original.messages![0], id: 'event-2', sentAt: second }] });
    expect(store.getCommsById(original.id)?.state).toBe('needs_reply');
    for (const changed of [{ sourceMessageId: 'event-3' }, { lastInboundAt: first }, { lastActivityAt: second }]) {
      store.updateCommsState(original.id, 'archived');
      store.upsertCommsItem({ ...original, ...changed });
      expect(store.getCommsById(original.id)?.state).toBe('needs_reply');
    }
  });
});

describe('workspace changes', () => {
  it('reclassifies cached rows on a split even when history and trackers are offline', async () => {
    const { config, store, sync } = server;
    vi.spyOn(healthCollector, 'collectHealthAndUsage').mockResolvedValue({
      health: [], subscriptions: [], alertCards: [], failedSourcePrefixes: [],
    });
    vi.spyOn(trackers, 'collectLinearTrackers').mockResolvedValue({ items: [], error: 'offline' });
    vi.spyOn(trackers, 'collectPlaneTrackers').mockResolvedValue({ items: [], error: 'offline' });
    seed('ask', 'Pick a plan', { threadTitle: 'Research design' });
    seed('valid', 'Pick a date', { threadTitle: 'Research date', threadId: 'other-thread', workspace: 'delivery' });
    seed('later', 'Choose a date', {
      status: 'snoozed', threadTitle: 'Delivery calendar', threadId: 'later-thread', snoozedUntil: '2099-01-01',
    });
    store.replaceWorkstreams([{
      id: 'ws', workspace: 'test', threadId: 'test-thread', threadLink: '', title: 'Research design',
      status: 'needs_you', activeProvider: 'slot', activeModel: 'model', lane: 'min', blockedOnMeCount: 1,
      waitingOnOthersCount: 0, runningWorkersCount: 0, itemCount: 1, compactionRisk: false, openPrs: [],
      blockedOnMeSummary: ['Pick a plan'], waitingOnOthersSummary: [], runningSummary: [], lastActivityAt: first,
    }]);
    store.upsertCommsItem(comm({ sourceFile: 'research-mail.md', subject: 'Delivery plan' }));
    store.upsertCommsItem(comm({ id: 'draft', threadId: 'test-thread', sourceFile: null,
      direction: 'outbound_draft', state: 'pending_review', fullText: 'Draft to review' }));
    for (const source of ['linear', 'plane'] as const) {
      store.replaceTrackerItems(source, [{
        id: source, source, workspace: 'test', issueKey: 'TEST-1', title: 'Track progress', stateName: 'Open',
        stateGroup: 'active', priority: 'normal', assigneeName: null, ownerBucket: 'me', dueDate: '2026-12-17',
        isOverdue: true, isDueToday: false, url: null, projectName: null, updatedAt: first,
      }]);
    }
    seed('triage', 'Tracker items', { kind: 'tracker_triage', threadId: null, threadTitle: null,
      sourceRef: 'tracker:test', channel: 'Plane', metadata: { trackerItemIds: ['plane', 'linear'] } });

    config.workspaces = [
      { id: 'research', label: 'Research', threadTitlePatterns: ['research'], commsFilePatterns: ['research-mail'], trackerSources: ['plane'] },
      { id: 'delivery', label: 'Delivery', threadTitlePatterns: ['delivery'], commsFilePatterns: ['delivery'], trackerSources: ['linear'] },
    ];
    for (let pass = 0; pass < 2; pass++) {
      const snapshot = await sync.syncNow(false);
      expect(store.getCardById('ask')?.workspace).toBe('research');
      expect(store.getCardById('valid')?.workspace).toBe('delivery');
      expect(store.getCardById('later')).toMatchObject({ workspace: 'delivery', status: 'snoozed' });
      expect(snapshot.workstreams).toMatchObject([{ workspace: 'research' }]);
      expect(store.getCommsById('conversation')?.workspace).toBe('research');
      expect(store.getCommsById('draft')).toMatchObject({ workspace: 'research', fullText: 'Draft to review' });
      expect(store.getTrackerItemById('plane')?.workspace).toBe('research');
      expect(store.getTrackerItemById('linear')?.workspace).toBe('delivery');
      const triage = snapshot.cards.filter((c) => c.kind === 'tracker_triage' && c.status === 'open');
      expect(triage).toHaveLength(2);
      expect(triage.find((c) => c.id === 'triage')).toMatchObject({
        workspace: 'research', sourceRef: 'tracker:research', metadata: { trackerItemIds: ['plane'] },
      });
      expect(triage.find((c) => c.workspace === 'delivery')?.metadata.trackerItemIds).toEqual(['linear']);
    }
  });
});

describe('Health triage', () => {
  it('retains a single alert across failed syncs, then resolves it on a successful history read', async () => {
    vi.spyOn(healthCollector, 'collectHealthAndUsage').mockResolvedValue({
      health: [], subscriptions: [], alertCards: [], failedSourcePrefixes: [],
    });
    vi.spyOn(trackers, 'collectLinearTrackers').mockResolvedValue({ items: [], error: null });
    vi.spyOn(trackers, 'collectPlaneTrackers').mockResolvedValue({ items: [], error: null });
    vi.spyOn(runtimeCollector, 'collectT3RuntimeRequests').mockResolvedValue({
      cards: [], activeRuntimeRequestIds: new Set(), error: null,
    });
    // A reader that is installed but failing raises the alert. An absent reader raises nothing.
    fs.writeFileSync(file('reader.cjs'), '#!/bin/sh\necho "database is locked" >&2\nexit 2\n', { mode: 0o700 });
    const failed = await server.sync.syncNow(false);
    expect(failed.t3Coverage?.incomplete).toBe(true);
    const id = 'auto-health:t3:history-reader';
    expect(failed.cards).toMatchObject([{ id, status: 'open', priority: 'urgent' }]);
    await run('triage_degraded_health');
    expect((await server.sync.syncNow(false)).counts.needsYou).toBe(1);
    fs.writeFileSync(file('reader.cjs'), '#!/usr/bin/env node\nconsole.log("[]");', { mode: 0o700 });
    const recovered = await server.sync.syncNow(false);
    expect(recovered.counts.needsYou).toBe(0);
    expect(recovered.cards).toMatchObject([{ id, status: 'done', resolutionReason: 'recovered_automatically' }]);
    expect(recovered.t3Coverage?.incomplete).toBe(false);
    expect(JSON.parse(server.store.getMeta('t3_coverage')!)).toEqual(recovered.t3Coverage);
  });

  it('says nothing of a history read that ran out of time until the sixth in a row, and keeps the runs the last one counted', async () => {
    /** The accounts that are read, and any other that had runs. */
    let accounts = ['slot', 'idle'];
    vi.spyOn(healthCollector, 'collectHealthAndUsage').mockImplementation(async (_config, counted) => ({
      health: [], alertCards: [], failedSourcePrefixes: [],
      subscriptions: [...new Set([...accounts, ...counted.keys()])].map((providerId) => {
        const { runs, failed } = counted.get(providerId) ?? { runs: 0, failed: 0 };
        return { ...subscription('can_serve'), id: providerId, name: providerId, providerId, runs24h: runs, failedRuns24h: failed };
      }),
    }));
    vi.spyOn(trackers, 'collectLinearTrackers').mockResolvedValue({ items: [], error: null });
    vi.spyOn(trackers, 'collectPlaneTrackers').mockResolvedValue({ items: [], error: null });
    stubEmptyHistory();
    const requests = vi.spyOn(runtimeCollector, 'collectT3RuntimeRequests');
    const read = await t3Collector.collectFromT3(server.config);
    const history = vi.spyOn(t3Collector, 'collectFromT3');
    /**
     * Syncs while T3's history and its requests answer so. Gives which of both Health complains about, and
     * whether this read says something, so that what shows is as new as it.
     */
    const syncWith = async (outcome: 'read' | 'failed' | 'late') => {
      const [t3Error, late] = [outcome === 'read' ? null : 'timed out', outcome === 'late'];
      history.mockResolvedValueOnce({
        ...read, t3Error, late, coverage: { ...read.coverage, incomplete: outcome !== 'read' },
        providerRuns24h: new Map(late ? [] : [['slot', { runs: 3, failed: 1 }]]),
      });
      requests.mockResolvedValueOnce({ cards: [], activeRuntimeRequestIds: new Set(), error: t3Error, late });
      const before = server.sync.syncedAt;
      const { health, cards, subscriptions, syncedAt } = await server.sync.syncNow(false);
      const alerts = cards.filter(({ kind, status }) => kind === 'connector_alert' && status === 'open').map(({ id }) => id);
      return {
        complaints: [...health.map(({ id }) => id), ...alerts].filter((id) => id.includes('t3:')).sort(),
        says: syncedAt > before,
        runs: subscriptions.map(({ name, runs24h, failedRuns24h }) => [name, runs24h, failedRuns24h]),
      };
    };
    const runs = [['slot', 3, 1]];
    const alarm = ['auto-health:t3:history-reader', 't3:history-reader', 't3:runtime-requests'];
    expect(await syncWith('read')).toEqual({ complaints: [], says: true, runs: [['idle', 0, 0], ...runs] });
    const coverage = server.store.getMeta('t3_coverage');
    // An account that is gone goes, whether or not there was time to count.
    accounts = ['slot'];
    expect(await syncWith('late')).toEqual({ complaints: [], says: false, runs });
    expect(server.store.getMeta('t3_coverage')).toBe(coverage);
    expect(await syncWith('failed')).toEqual({ complaints: alarm, says: true, runs });
    // Nor does it say that the reader works again.
    for (let n = 0; n < 2; n += 1) expect(await syncWith('late')).toEqual({ complaints: alarm, says: false, runs });
    for (let time = 0; time < 2; time += 1) {
      // The row of a reader that works again says so, and the card is closed.
      expect(await syncWith('read')).toEqual({ complaints: ['t3:history-reader'], says: true, runs });
      for (let n = 0; n < 5; n += 1) expect(await syncWith('late')).toEqual({ complaints: ['t3:history-reader'], says: false, runs });
      for (let n = 0; n < 2; n += 1) expect(await syncWith('late')).toMatchObject({ complaints: alarm, says: true });
    }
  });

  it('asks T3 nothing more after a read that ran out of time', async () => {
    stubEmptyHistory();
    const more = [vi.spyOn(t3Collector, 'findInactiveThreadIds'), vi.spyOn(runtimeCollector, 'resolveFinishedRuntimeRequests')];
    const read = await t3Collector.collectFromT3(server.config);
    const history = vi.spyOn(t3Collector, 'collectFromT3').mockResolvedValue({ ...read, t3Error: 'timed out', late: true });
    const both = async () => [await server.sync.syncT3Fast({ force: true }), await server.sync.syncNow(false)];
    await both();
    for (const asked of more) expect(asked).not.toHaveBeenCalled();
    history.mockResolvedValue(read);
    await both();
    for (const asked of more) expect(asked).toHaveBeenCalled();
  });

  it('distinguishes transient limits and sign-outs, requires evidence of recovery and reopens recurrences', async () => {
    const { store, config } = server;
    const checks = [health('login', 'degraded', 'HTTP 401 session expired'), health('bridge', 'broken', 'Unavailable'),
      health('rate', 'degraded', 'HTTP 429 token rate limit'), health('unknown', 'unknown', 'No data')];
    store.replaceHealthChecks(checks);
    store.replaceSubscriptions([subscription('signed_out')]);
    const alert = seed('placeholder', 'Bridge', { kind: 'connector_alert', threadId: null, metadata: { checkId: 'bridge' } });
    const immediate = immediateHealthCards(config, checks, [alert]);
    expect(immediate[0].id).toBe('auto-health:bridge');
    store.upsertCard(immediate[0]);
    store.resolveStaleConnectorAlerts(new Set());
    for (let i = 0; i < 2; i++) await run('triage_degraded_health');
    expect(store.listCards('open')).toHaveLength(3);
    expect(store.getCardById('auto-health:login')).toMatchObject({ kind: 'auth_grant', priority: 'urgent', source: 'health' });
    expect(store.getCardById('auto-health:bridge')).toMatchObject({ kind: 'connector_alert', priority: 'urgent' });
    expect(store.getCardById('auto-health:sub-auth:Slot')?.kind).toBe('auth_grant');
    store.replaceHealthChecks([]);
    store.replaceSubscriptions([]);
    await run('triage_degraded_health');
    expect(store.listCards('open')).toHaveLength(3);
    store.replaceHealthChecks(checks.map((c) => ({ ...c, state: 'ok' })));
    store.replaceSubscriptions([subscription('can_serve')]);
    await run('triage_degraded_health');
    expect(store.listCards('open')).toHaveLength(0);
    store.replaceSubscriptions([subscription('signed_out')]);
    store.replaceHealthChecks(checks);
    await run('triage_degraded_health');
    expect(store.listCards('open')).toHaveLength(3);
  });
});

describe('Guarding writes from stale tabs', () => {
  const mockSend = () => vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({ ok: true, stdout: '{}', stderr: '' });

  it('rejects closed or local cards before dispatch and names the message length limit', async () => {
    const send = mockSend();
    seed('closed', 'Answer', { status: 'done' });
    seed('local', 'Sign in', { threadId: null, kind: 'auth_grant' });
    expect((await post('/api/cards/closed/reply', { message: 'Done' })).statusCode).toBe(409);
    const local = await post('/api/cards/local/reply', { message: 'Done' });
    expect(local.statusCode).toBe(400);
    expect(local.json().error).toBe('No T3 thread is linked to this card');
    expect(server.store.getCardById('local')?.status).toBe('open');
    const tooLong = await post('/api/cards/local/reply', { message: 'a'.repeat(60_001) });
    expect(tooLong.statusCode).toBe(400);
    expect(tooLong.json().error).toBe('Message exceeds the 60,000 character limit');
    expect(send).not.toHaveBeenCalled();
  });

  it('sends a replayed request ID once while a clarification keeps the ask open and closes an explicit answer', async () => {
    stubEmptyHistory();
    const send = mockSend();
    seed('open', 'Choose a colour', { items: [{
      ask: 'Choose a colour', defaultAction: 'Use blue', hasDefault: true, deadlinePkt: null, reversible: true,
    }] });
    const url = '/api/cards/open/reply';
    const message = { clientRequestId: 'retry', message: 'Please clarify' };
    const responses = await Promise.all([post(url, message), post(url, message)]);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(responses.find((r) => r.statusCode === 200)?.json().keptOpen).toBe(true);
    const again = await post(url, message);
    expect([again.statusCode, again.json().keptOpen]).toEqual([200, true]);
    expect(send).toHaveBeenCalledOnce();
    expect((await post(url, { message: 'Use green', markDone: true })).json().keptOpen).toBe(false);
    expect((await post(url, { message: 'Use green' })).statusCode).toBe(409);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('keeps drafts, grants, and partially answered asks open during clarification', async () => {
    stubEmptyHistory();
    mockSend();
    seed('outbound', 'Confirm draft', { kind: 'outbound_draft' });
    seed('login', 'Sign in', { kind: 'auth_grant' });
    for (const [id, message] of [['outbound', 'Revise without approval'], ['login', 'Send a fresh link'], ['outbound', 'What changed?']]) {
      expect((await post('/api/cards/' + id + '/reply', { message, markDone: true })).json().keptOpen).toBe(true);
    }
    expect((await post('/api/cards/login/reply', { message: 'Done', markDone: false })).json().keptOpen).toBe(true);
  });

  it('checks stale versions before any change and limits a rule that hides by workspace and kind', async () => {
    seed('target', 'Initial');
    seed('sibling', 'Sibling');
    seed('outside', 'Other', { workspace: 'other' });
    seed('auth', 'Grant', { kind: 'auth_grant' });
    seed('alert', 'Alert', { kind: 'connector_alert' });
    expect((await post('/api/cards/target/status', { status: 'hidden', expectedAskMessageId: 'old' })).statusCode).toBe(409);
    const batch = { status: 'done', ids: ['target', 'sibling'] };
    expect((await post('/api/cards/batch-status', { ...batch, expectedAskMessageId: 'ask-target' })).statusCode).toBe(409);
    expect((await post('/api/cards/batch-status', { ...batch, expectedAskMessageIds: {
      target: 'ask-target', sibling: null,
    } })).statusCode).toBe(409);
    expect(server.store.listCards('open')).toHaveLength(5);
    const rule = { ruleType: 'suppress', workspace: 'test', matchField: 'sender', matchValue: 'Inbox' };
    expect((await post('/api/rules', rule)).statusCode).toBe(200);
    expect(server.store.listCards('open').map((card) => card.id).sort()).toEqual(['alert', 'auth', 'outside']);
  });

  it('keeps when a card was hidden, by itself or with others, until it is opened again', async () => {
    const ids = ['alone', 'left', 'right'];
    for (const id of ids) seed(id, `Pick a colour for ${id}`);
    const before = new Date().toISOString();
    expect((await post('/api/cards/alone/status', { status: 'hidden' })).statusCode).toBe(200);
    expect((await post('/api/cards/batch-status', { ids: ['left', 'right'], status: 'hidden' })).statusCode).toBe(200);
    for (const id of ids) expect(server.store.getCardById(id)?.resolvedAt ?? 'nothing kept').toSatisfy((at: string) => at >= before && at < '3');
    await post('/api/cards/alone/status', { status: 'open' });
    expect(server.store.getCardById('alone')).toMatchObject({ status: 'open', resolvedAt: null });
  });

  it('checks the full draft hash and closes only the matching contact in this thread', async () => {
    stubEmptyHistory();
    const send = mockSend();
    for (const [id, draftContact] of [['one', 'Partner One'], ['two', 'partner   two '], ['different', 'Partner Two']]) {
      seed(id, 'Draft ' + id, { kind: 'outbound_draft', metadata: { draftContact },
        threadId: id === 'different' ? 'other-thread' : 'test-thread' });
    }
    const item = comm({ id: 'two-draft', direction: 'outbound_draft', state: 'pending_review', contact: 'Partner Two',
      fullText: 'The latest body.', sourceFile: null, threadId: 'test-thread' });
    server.store.upsertCommsItem(item);
    const confirm = (text: string) => post('/api/comms/two-draft/confirm', {
      action: 'approved_sent', expectedBodyHash: createHash('sha256').update(text).digest('hex'),
    });
    expect((await confirm('Earlier version')).statusCode).toBe(409);
    expect(send).not.toHaveBeenCalled();
    expect(server.store.getCommsById('two-draft')?.state).toBe('pending_review');
    expect((await confirm(item.fullText)).statusCode).toBe(200);
    expect(server.store.getCardById('two')?.status).toBe('done');
    expect(server.store.listCards('open').map((card) => card.id).sort()).toEqual(['different', 'one']);
    expect(send).toHaveBeenCalledOnce();
  });

  it('ranks the remaining ask by its own urgency and date without renumbering or losing it on refresh', async () => {
    const early = '2001-01-01T00:00:00.000Z';
    const later = '2099-01-01T00:00:00.000Z';
    const items = ['Urgent approval', 'Choose a font'].map((ask, index) => ({
      itemNumber: index + 1, ask, defaultAction: index ? 'Regular' : 'Use blue', hasDefault: true,
      reversible: true, deadlineAt: index ? later : early, deadlinePkt: index ? 'later' : 'early',
    }));
    const source = seed('partial', items[0].ask, {
      items, threadId: null, dueAt: early, basePriority: 'urgent', priority: 'urgent', score: 110,
    });
    seed('next', 'Other request', { dueAt: '2098-12-31T00:00:00.000Z' });
    const result = await post('/api/cards/partial/decide', {
      decisions: [{ index: 0, choice: 'approve', expectedDefaultAction: 'Use blue' }],
    });
    expect(result.json().allResolved).toBe(false);
    expect(result.json().snapshot.cards.map((card: InboxCard) => card.id)).toEqual(['next', 'partial']);
    const expected = { summary: 'Choose a font', title: 'Test: Choose a font', priority: 'normal',
      basePriority: 'normal', score: 60, dueAt: later, defaultDeadlinePkt: 'later', remainingCount: 1,
      recommendedDefault: 'Regular', metadata: { remainingCount: 1 }, status: 'open' };
    expect(server.store.getCardById('partial')).toMatchObject(expected);
    expect(server.store.upsertCard(source).card).toMatchObject(expected);
    expect((await post('/api/cards/partial/decide', { decisions: [{ index: 1, choice: 'default' }] })).json().allResolved).toBe(true);
  });
});

describe('T3 parsing and coverage', () => {
  it.each([
    ['by 5:00 PM PKT', '2026-12-18T12:00:00.000Z'],
    ['by 9 AM PKT', '2026-12-19T04:00:00.000Z'],
    ['tomorrow at 12:00 AM PKT', '2026-12-18T19:00:00.000Z'],
    ['by 12:15 pm PKT', '2026-12-18T07:15:00.000Z'],
    ['by 14:00 UTC', '2026-12-18T14:00:00.000Z'],
    ['by 2026-12-22 at 14:00 UTC', '2026-12-22T14:00:00.000Z'],
    ['by Sunday 5:00 PM PKT', '2026-12-20T12:00:00.000Z'],
  ])('parses %s', (text, expected) => {
    expect(parseDeadlineToIso(text, first)).toBe(expected);
  });

  it('splits bold inline asks and refuses non-proposals and irreversible actions', () => {
    const block = parseClosingBlock('**NEEDS YOU**\n**Needs operator:** 1. Colour? 2. Font? 3. Region?\n**Default:** 1. Blue. 2. Regular. 3. East.');
    expect(block?.items.map((item) => [item.ask, item.defaultAction])).toEqual([
      ['Colour?', 'Blue.'], ['Font?', 'Regular.'], ['Region?', 'East.'],
    ]);
    for (const text of ['see above', 'Use the defaults above.']) {
      expect(classifyDefaultAction(text)).toMatchObject({ hasDefault: false, reversible: false });
    }
    for (const text of ['Draft the note and send it to QA', 'I will post the update in the customer channel', 'Add a new paid seat']) {
      expect(classifyDefaultAction(text).reversible).toBe(false);
    }
    expect(classifyDefaultAction('Create the draft but do not send anything').reversible).toBe(true);
  });

  it('scans actionable threads before idle work, retains buried asks across check-ins and reports truncation', async () => {
    const db = new DatabaseSync(file('sample.db'));
    db.exec('CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, ' +
      'provider_instance_id TEXT, default_provider TEXT, updated_at TEXT, payload_json TEXT, deleted_at TEXT, archived_at TEXT);' +
      'CREATE TABLE orchestration_v2_projection_messages(message_id TEXT, thread_id TEXT, role TEXT, created_at TEXT, payload_json TEXT);' +
      'CREATE TABLE orchestration_v2_projection_turn_items(turn_item_id TEXT, thread_id TEXT, type TEXT, status TEXT, updated_at TEXT, payload_json TEXT);' +
      'CREATE TABLE projection_projects(project_id TEXT,title TEXT, default_model_selection_json TEXT,deleted_at TEXT,archived_at TEXT);' +
      'CREATE TABLE orchestration_v2_projection_subagents(thread_id TEXT,payload_json TEXT,subagent_id TEXT,status TEXT,updated_at TEXT);' +
      'CREATE TABLE orchestration_v2_projection_runs(provider_instance_id TEXT,provider TEXT,status TEXT,requested_at TEXT, thread_id TEXT, completed_at TEXT);');
    const thread = db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES(?, 'test', ?, 'slot', 'codex', ?, ?, NULL, NULL)");
    const message = db.prepare('INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?)');
    const now = Date.now();
    function add(id: string, index: number, text: string, role = 'assistant') {
      message.run(id + '-' + index, id, role, new Date(now - 3600_000 + index * 1000).toISOString(),
        JSON.stringify({ text, createdBy: role === 'user' ? 'user' : 'agent' }));
    }
    const ask = (action: string) => 'NEEDS YOU\nNeeds operator: ' + action + '\nDefault: Wait.';
    db.exec('BEGIN');
    for (let i = 0; i < 205; i++) {
      const id = 'thread-' + i;
      thread.run(id, id, new Date(now - i * 3000).toISOString(), JSON.stringify({
        createdBy: 'user', pullRequests: [{ repository: 'org/repo', number: 4, snapshot: { state: 'MERGED' } }],
      }));
    }
    for (let i = 0; i < 11; i++) add('thread-201', i, ask('Pick release candidate ' + i));
    add('thread-202', 0, ask('Choose a time'));
    for (let i = 1; i <= 32; i++) add('thread-202', i, 'Progress ' + i);
    for (const [index, text] of ['status?', 'any update?', 'What is the current status?'].entries()) {
      add('thread-202', 33 + index, text, 'user');
    }
    add('thread-200', 0, ask('Use blue?'));
    add('thread-200', 1, 'Do it', 'user');
    add('thread-203', 0, '**NEEDS YOU**\nNeeds operator: Sign in to test.\nDefault: Wait.\nNeeds operator: Choose a theme.\nDefault: Switch theme to light.');
    add('thread-204', 0, ask('Please review and merge org/repo#4.'));
    for (let i = 0; i < 61; i++) add('thread-1', i, 'Progress');
    db.exec('COMMIT');
    db.close();
    fs.writeFileSync(file('reader.cjs'), [
      '#!/usr/bin/env node', "const { DatabaseSync } = require('node:sqlite');",
      "const db = new DatabaseSync(__dirname + '/sample.db', { readOnly: true });",
      'console.log(JSON.stringify(db.prepare(process.argv.at(-1)).all().slice(0, 400)));',
    ].join('\n'), { mode: 0o700 });
    const result = await collectFromT3(server.config);
    expect(result.t3Error).toBeNull();
    expect(result.workstreams).toHaveLength(205);
    expect(result.coverage).toEqual({ incomplete: true, threadsScanned: 200, threadsOmitted: 5,
      messageWindowsTruncated: 1, asksOmitted: 1 });
    expect(result.cards.filter((c) => c.threadId === 'thread-201')).toHaveLength(10);
    expect(result.cards.find((c) => c.threadId === 'thread-202')).toMatchObject({ status: 'open', buriedTurns: 32 });
    expect(result.latestHumanReplyByThread.has('thread-202')).toBe(false);
    expect(result.latestHumanReplyByThread.has('thread-200')).toBe(true);
    expect(result.cards.some((c) => c.threadId === 'thread-200')).toBe(false);
    const mixed = result.cards.find((c) => c.threadId === 'thread-203')!;
    expect(mixed).toMatchObject({ kind: 'auth_grant', reversibleDefault: false });
    expect(mixed.items.map((i) => i.reversible)).toEqual([false, true]);
    const { card } = server.store.upsertCard(mixed);
    expect((await post('/api/cards/' + card.id + '/take-default')).statusCode).toBe(400);
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({ ok: true, stdout: '{}', stderr: '' });
    const partial = await post('/api/cards/' + card.id + '/decide', { decisions: [{ index: 1, choice: 'default' }] });
    expect(partial.statusCode).toBe(200);
    expect(send).toHaveBeenCalledOnce();
    expect(result.cards.find((c) => c.threadId === 'thread-204')).toMatchObject({ status: 'done', resolutionReason: 'pr_merged' });
    expect(result.workstreams.find((ws) => ws.threadId === 'thread-204')?.status).not.toBe('needs_you');
  }, 20_000);
});

describe('Structured provider checks', () => {
  function fixture(driver: 'codex' | 'claudeAgent', response: unknown) {
    const binaryPath = file('provider.cjs');
    fs.writeFileSync(file('settings.json'), JSON.stringify({ providerInstances: {
      slot: { driver, config: { homePath: file('profile'), binaryPath } },
    } }));
    fs.writeFileSync(file('output'), JSON.stringify(response));
    fs.writeFileSync(binaryPath, [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      'const args = process.argv.slice(2);',
      "const prompt = fs.readFileSync(0, 'utf8');",
      "const schemaPath = args.includes('--output-schema') ? args[args.indexOf('--output-schema') + 1] : null;",
      "const schema = schemaPath ? fs.readFileSync(schemaPath, 'utf8') : args[args.indexOf('--json-schema') + 1];",
      "fs.writeFileSync(__dirname + '/invocation', JSON.stringify({ args, schemaPath, schema, prompt,",
      '  home: process.env.CODEX_HOME || process.env.CLAUDE_CONFIG_DIR }));',
      "process.stdout.write(fs.readFileSync(__dirname + '/output'));",
    ].join('\n'), { mode: 0o700 });
  }
  const invocation = () => JSON.parse(fs.readFileSync(file('invocation'), 'utf8'));

  it.each(['codex', 'claudeAgent'] as const)('uses the selected %s profile, passes the prompt through stdin and cleans the schema', async (driver) => {
    const data = { ids: ['a'] };
    fixture(driver, driver === 'codex' ? data : { structured_output: data });
    const prompt = 'Inspect this data $variable "quoted".';
    const schema = { type: 'object' };
    const validator = z.object({ ids: z.array(z.string()) }).strict();
    expect(await llm.runStructuredLlm(server.config, model, prompt, schema, validator)).toEqual({ ok: true, data });
    const call = invocation();
    // The mark goes as its number, which tidying-answers-only.test.ts covers.
    expect(call).toMatchObject({ home: file('profile'), prompt: prompt.replace('$', '\\u0024'), schema: JSON.stringify(schema) });
    if (driver === 'codex') {
      // tidying-answers-only.test.ts covers the options between these two, which switch the tools off.
      expect(call.args.slice(0, 4)).toEqual(['exec', '--ephemeral', '--sandbox', 'read-only']);
      expect(call.args.slice(-7)).toEqual(['--model', model.model,
        '-c', 'model_reasoning_effort=high', '--output-schema', call.schemaPath, '-']);
      expect(fs.existsSync(call.schemaPath)).toBe(false);
    } else {
      expect(call.args.slice(0, 8)).toEqual(['--print', '--output-format', 'stream-json', '--verbose', '--json-schema',
        JSON.stringify(schema), '--tools', '']);
      expect(call.args.slice(-4)).toEqual(['--model', model.model, '--effort', 'high']);
    }
    fs.writeFileSync(file('output'), 'untrusted bad output');
    const invalid = await llm.runStructuredLlm(server.config, model, prompt, schema, validator);
    expect(invalid.ok).toBe(false);
    expect(JSON.stringify(invalid)).not.toContain('untrusted');
    if (driver === 'codex') expect(fs.existsSync(invocation().schemaPath)).toBe(false);
  });

  it('validates membership, requires a newer card, and excludes active requests and drafts from model input', async () => {
    seed('old', 'Select the initial colour.');
    seed('new', 'Pick a starting hue.', { askCreatedAt: second });
    seed('live', 'Runtime prompt', { metadata: { t3RuntimeRequest: { status: 'pending' } } });
    seed('draft', 'Draft prompt', { kind: 'outbound_draft' });
    seed('prior', 'Review QA-55 in staging.');
    seed('latest', 'Please review QA-55 in staging and choose a colour.', { askCreatedAt: second });
    await patch(model);
    fixture('codex', { duplicates: [{ olderId: 'old', newerId: 'absent' }] });
    const failed = await run('reconcile_cards');
    expect(failed.run.status).toBe('error');
    expect(server.store.getCardById('prior')?.status).toBe('done');
    expect(server.store.getCardById('old')?.status).toBe('open');
    expect(invocation().prompt).not.toMatch(/Runtime prompt|Draft prompt/);
    fixture('codex', { duplicates: [
      { olderId: 'new', newerId: 'new' }, { olderId: 'new', newerId: 'old' }, { olderId: 'old', newerId: 'new' },
    ] });
    expect((await run('reconcile_cards')).ok).toBe(true);
    expect(server.store.getCardById('old')?.resolutionReason).toBe('superseded_duplicate');
    for (const id of ['new', 'live', 'draft']) expect(server.store.getCardById(id)?.status).toBe('open');
  });

  it('suppresses only the verified multi-speaker comms event across refresh and reopens the next reminder', async () => {
    const original = comm({
      messages: [
        { id: 'event-1', isOperator: false, sender: 'Contact', sentAt: first, text: 'Any update?' },
        { id: 'event-2', isOperator: false, sender: 'Helper', sentAt: second, text: 'Sent the report over.' },
      ],
    });
    const { store } = server;
    store.upsertCommsItem(original);
    fixture('claudeAgent', { structured_output: { resolvedIds: [original.id] } });
    await patch(model);
    expect((await run('reconcile_comms')).ok).toBe(true);
    const resolved = { waitReason: 'resolved_by_reconciler', state: 'waiting' };
    expect(store.getCommsById(original.id)).toMatchObject(resolved);
    store.upsertCommsItem({ ...original, updatedAt: second, preview: 'New formatting' });
    expect(store.getCommsById(original.id)).toMatchObject(resolved);
    store.upsertCommsItem({ ...original, messages: [{ ...original.messages![0], id: 'reminder' }] });
    expect(store.getCommsById(original.id)).toMatchObject({ state: 'needs_reply', waitReason: null });
  });

  it('never lets an LLM clear a solitary unanswered direct question', async () => {
    const solo = comm();
    server.store.upsertCommsItem(solo);
    fixture('claudeAgent', { structured_output: { resolvedIds: [solo.id] } });
    await patch(model);
    expect((await run('reconcile_comms')).ok).toBe(true);
    expect(server.store.getCommsById(solo.id)?.state).toBe('needs_reply');
  });

  it('ignores in-flight model advice after the operator disables automation', async () => {
    server.store.upsertCommsItem(comm({
      messages: [
        { id: 'event-1', isOperator: false, sender: 'Contact', sentAt: first, text: 'Any update?' },
        { id: 'event-2', isOperator: false, sender: 'Helper', sentAt: second, text: 'Sent over.' },
      ],
    }));
    await patch(model);
    const pending = Promise.withResolvers<llm.LlmResult<{ resolvedIds: string[] }>>();
    const assist = vi.spyOn(llm, 'runStructuredLlm').mockReturnValue(pending.promise);
    const active = run('reconcile_comms');
    await vi.waitFor(() => expect(assist).toHaveBeenCalledOnce());
    await patch({ enabled: false });
    expect(assist.mock.calls[0][5]?.aborted).toBe(true);
    pending.resolve({ ok: true, data: { resolvedIds: ['conversation'] } });
    expect((await active).run.status).toBe('error');
    expect(server.store.getCommsById('conversation')?.state).toBe('needs_reply');
  });

  it('enriches ambiguous health issues only when enabled and omits rate limits from the evidence', async () => {
    const { store } = server;
    store.replaceHealthChecks([health('unclear', 'unknown', 'Check required'), health('slow', 'degraded', 'HTTP 429')]);
    fixture('codex', { alerts: [{ id: 'unclear', kind: 'connector_alert' }] });
    await patch({ ...model, enabled: false });
    await run('triage_degraded_health');
    expect(fs.existsSync(file('invocation'))).toBe(false);
    await patch({ enabled: true });
    expect((await run('triage_degraded_health')).ok).toBe(true);
    expect(invocation().prompt).not.toContain('429');
    expect(store.listCards('open').map((card) => card.id)).toEqual(['auto-health:unclear']);
  });

  it('keeps what the model found when a check was only looked at again meanwhile, and drops it when the check says something else', async () => {
    const { store } = server;
    await patch(model);
    const asked = health('unclear', 'unknown', 'No update for 52 minutes');
    const later = { ...asked, summary: 'No update for 54 minutes', detail: 'Read again', lastCheckedAt: '2026-12-17T10:05:00Z' };
    for (const [meanwhile, cards] of [
      [{ ...later, summary: 'Back to normal' }, []], [{ ...later, state: 'ok' as const }, []],
      // Only the details say that it is a limit now, which ends by itself, or a sign-in, which has a card of its own.
      [{ ...later, detail: 'HTTP 429' }, []], [{ ...later, detail: 'HTTP 401 session expired' }, []],
      [later, ['auto-health:unclear']],
    ] as const) {
      store.replaceHealthChecks([asked]);
      vi.spyOn(llm, 'runStructuredLlm').mockImplementationOnce(async () => {
        store.replaceHealthChecks([meanwhile]);
        return { ok: true, data: { alerts: [{ id: 'unclear', kind: 'connector_alert' }] } } as never;
      });
      expect((await run('triage_degraded_health')).ok).toBe(true);
      expect(store.listCards('open').map((card) => card.id)).toEqual(cards);
    }
  });
});

describe('Final QA hardening regressions', () => {
  // These cases test receipts, locks and dispatch failures with stand-in readers that do not hold the
  // drafts' source messages. Whether T3 still shows a draft as current is tested in stale-sends.test.ts.
  beforeEach(() => {
    vi.spyOn(t3Collector, 't3DraftCheck').mockResolvedValue({ verdict: 'send' });
  });

  it('preserves directional, environment-distinct, and compound PR cards during deduplication', async () => {
    seed('dir-a', 'Send the report from Finance to Billing.', { askCreatedAt: first });
    seed('dir-b', 'Send the report from Billing to Finance.', { askCreatedAt: second });
    seed('env-a', 'Confirm QA-777 staging change today.', { askCreatedAt: first });
    seed('env-b', 'Confirm QA-777 production change today.', { askCreatedAt: second });
    seed('pr-compound', 'Review org/repo#47, publish results.', { askCreatedAt: first });
    seed('pr-prereq', 'Get signoff from staff, then merge org/repo#47.', { askCreatedAt: first });
    const { reconcileCards } = await import('../services/card-dedup.js');
    const prs = new Map([
      ['test-thread', [{ number: 47, repository: 'org/repo', title: 'Release 47', url: null, state: 'MERGED' as const }]],
    ]);
    reconcileCards(server.store, prs);
    for (const id of ['dir-a', 'dir-b', 'env-a', 'env-b', 'pr-compound', 'pr-prereq']) {
      expect(server.store.getCardById(id)?.status).toBe('open');
    }
  });

  it('keeps active asks open across mixed closure phrases, operator escalations, OOO notes, and trailing bridge stubs', () => {
    const check = (
      messages: Array<{ id: string; sender: string; text: string; isOperator: boolean; sentAt: string }>,
      teamMemberNames: string[] = ['Teammate']
    ) =>
      classifyCommsAttention({
        channel: 'WhatsApp',
        operatorNames: ['Operator'],
        teamMemberNames,
        parsed: {
          messages,
          lastSender: messages[messages.length - 1].sender,
          lastLine: messages[messages.length - 1].text,
          isOperatorLast: messages[messages.length - 1].isOperator,
          tailBlock: messages.map((m) => `${m.sender}: ${m.text}`).join('\n'),
        },
      });

    expect(check([
      { id: '1', sender: 'Client', text: 'Please confirm the new date. No reply needed on the other ticket.', isOperator: false, sentAt: first },
    ]).state).toBe('needs_reply');
    expect(check([
      { id: '1', sender: 'Client', text: 'Never mind the photos. I still need the spec.', isOperator: false, sentAt: first },
    ]).state).toBe('needs_reply');
    expect(check([
      { id: '1', sender: 'Client', text: 'Need sign-off on budget.', isOperator: false, sentAt: first },
      { id: '2', sender: 'Teammate', text: 'Operator, this needs your approval today', isOperator: false, sentAt: second },
    ]).state).toBe('needs_reply');
    expect(check([
      { id: '1', sender: 'Client', text: 'Can someone check this build?', isOperator: false, sentAt: first },
      { id: '2', sender: 'Teammate', text: 'I am on leave today', isOperator: false, sentAt: second },
    ]).state).toBe('needs_reply');
    expect(check([
      { id: '1', sender: 'Client', text: 'Can you approve the change?', isOperator: false, sentAt: first },
      { id: '2', sender: 'Teammate', text: 'That is for you to decide.', isOperator: false, sentAt: second },
    ]).state).toBe('needs_reply');
    expect(check([
      { id: '1', sender: 'Client', text: 'When is the customer demo?', isOperator: false, sentAt: first },
      { id: '2', sender: 'Teammate', text: 'I do not know.', isOperator: false, sentAt: second },
    ]).state).toBe('needs_reply');
    expect(check([
      { id: '1', sender: 'Client', text: 'When is the customer demo?', isOperator: false, sentAt: first },
      { id: '2', sender: 'Teammate', text: 'The nightly database backup is ready.', isOperator: false, sentAt: second },
    ]).state).toBe('needs_reply');
    expect(check([
      { id: '1', sender: 'Client', text: 'Can you review this picture?', isOperator: false, sentAt: first },
      { id: '2', sender: 'Client', text: '[WhatsApp message type 3, not shown by the bridge]', isOperator: false, sentAt: second },
    ]).state).toBe('needs_reply');
    expect(check([
      { id: '1', sender: 'Client', text: 'Can someone send the staging credentials?', isOperator: false, sentAt: first },
      { id: '2', sender: 'Teammate', text: 'Sent them over in the portal.', isOperator: false, sentAt: second },
    ])).toMatchObject({ state: 'waiting', waitReason: 'handled_by_team' });
  });

  it('rejects incomplete Linear and Plane tracker reads and reopens auto-cleared tracker cards on recovery', async () => {
    const linearKeyFile = file('linear.env');
    const planeKeyFile = file('plane.env');
    fs.writeFileSync(linearKeyFile, 'LINEAR_API_KEY=lin_test\n');
    fs.writeFileSync(planeKeyFile, 'PLANE_API_KEY=plane_test\n');
    const cfg = {
      ...server.config,
      linearEnvFile: linearKeyFile,
      planeEnvFile: planeKeyFile,
      planeBaseUrl: 'https://plane.example.test',
      planeWorkspaceSlug: 'demo',
      operatorEmail: 'operator@example.com',
      operatorNames: ['Operator', 'Lead'],
    };

    const fetchMock = vi.spyOn(globalThis, 'fetch');
    // Linear missing viewer must fail instead of returning empty ownerBucket=me items.
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { viewer: null, myIssues: { nodes: [] }, teamIssues: { nodes: [] } } }), { status: 200 })
    );
    expect((await trackers.collectLinearTrackers(cfg)).error).toMatch(/viewer/i);

    // Linear 60+ issues without pageInfo must say that more may wait rather than silently dropping older due items.
    const sixtyNodes = Array.from({ length: 60 }, (_, idx) => ({
      id: `i-${idx}`, identifier: `TST-${idx}`, title: `Issue ${idx}`, dueDate: null, priority: 3,
      url: 'https://linear.app/t/i', updatedAt: second, state: { name: 'Todo', type: 'unstarted' },
      assignee: { id: 'v1', name: 'Operator' }, project: null,
    }));
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { viewer: { id: 'v1', name: 'Operator' }, myIssues: { nodes: sixtyNodes }, teamIssues: { nodes: [] } } }), { status: 200 })
    );
    const sixty = await trackers.collectLinearTrackers(cfg);
    expect({ ...sixty, items: sixty.items.length }).toMatchObject({ items: 60, error: null, cutShort: true });

    // Plane empty members list must fail rather than wiping due items.
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ results: [{ id: 'p1', name: 'Demo', identifier: 'DM' }] }), { status: 200 }));
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify([]), { status: 200 }));
    expect((await trackers.collectPlaneTrackers(cfg)).error).toMatch(/empty/i);

    // Plane member with matching name token but conflicting email must NOT match operator.
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ results: [{ id: 'p1', name: 'Demo', identifier: 'DM' }] }), { status: 200 }));
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify([{ id: 'm-other', display_name: 'Lead Other', email: 'other.lead@example.com' }]), { status: 200 })
    );
    expect((await trackers.collectPlaneTrackers(cfg)).error).toMatch(/operator/i);

    // Plane ambiguous name-only match across two members without email must fail rather than pick the first one.
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ results: [{ id: 'p1', name: 'Demo', identifier: 'DM' }] }), { status: 200 }));
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify([
        { id: 'm-a', display_name: 'Lead Alpha' },
        { id: 'm-b', display_name: 'Lead Beta' },
      ]), { status: 200 })
    );
    expect((await trackers.collectPlaneTrackers(cfg)).error).toMatch(/ambiguous/i);

    // Plane off-origin next pagination URL must be rejected without sending API key.
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ results: [{ id: 'p1', name: 'Demo', identifier: 'DM' }] }), { status: 200 }));
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({
        results: [{ id: 'm-1', display_name: 'Operator', email: 'operator@example.com' }],
        next: 'https://evil.example.test/steal',
      }), { status: 200 })
    );
    expect((await trackers.collectPlaneTrackers(cfg)).error).toMatch(/off-origin/i);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('evil.example.test'))).toBe(false);

    // Malformed Plane/Linear responses missing results/nodes must fail rather than return empty success.
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { viewer: { id: 'v1', name: 'Operator' }, myIssues: {} } }), { status: 200 })
    );
    expect((await trackers.collectLinearTrackers(cfg)).error).toMatch(/malformed/i);
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ unexpected: true }), { status: 200 }));
    expect((await trackers.collectPlaneTrackers(cfg)).error).toMatch(/malformed/i);

    // Tracker card auto-cleared during a transient empty window must reopen when due items return.
    const trackerCard = seed('tracker-card', '1 tracker item due', {
      kind: 'tracker_triage',
      threadId: null,
      status: 'open',
      metadata: { trackerItemIds: ['linear:1'] },
    });
    server.store.resolveStaleTrackerCards(new Set());
    expect(server.store.getCardById(trackerCard.id)?.status).toBe('done');
    server.store.upsertCard({
      ...trackerCard,
      status: 'open',
      resolvedAt: null,
      resolutionNote: null,
    });
    expect(server.store.getCardById(trackerCard.id)?.status).toBe('open');
  });

  it('tolerates missing reset timestamps in SQLite subscriptions and preserves health on corrupt files', () => {
    server.store.replaceSubscriptions([
      {
        id: 'sub-partial',
        providerId: 'slot',
        name: 'Slot',
        provider: 'codex',
        state: 'signed_out',
        canServe: false,
        fiveHourPct: null,
        sevenDayPct: null,
        fiveHourResetsAt: undefined as unknown as null,
        sevenDayResetsAt: undefined as unknown as null,
        runs24h: 0,
        failedRuns24h: 0,
        routingOrder: null,
        isLastResort: false,
        updatedAt: first,
      },
    ]);
    expect(server.store.listSubscriptions()[0].state).toBe('signed_out');
  });

  it('keeps wrapped Default continuations, rejects compound destructive and non-concrete defaults', () => {
    expect(classifyDefaultAction('Save a copy and delete the original', 'Archive files').reversible).toBe(false);
    expect(classifyDefaultAction('Prepare the changelog, then immediately publish it', 'Release').reversible).toBe(false);
    expect(classifyDefaultAction('See the table above', 'Pick option')).toMatchObject({ hasDefault: false, reversible: false });
    expect(classifyDefaultAction('Apply both', 'Choose actions')).toMatchObject({ hasDefault: false, reversible: false });
    expect(classifyDefaultAction('Go with option B from above.', 'Choose option')).toMatchObject({ hasDefault: false, reversible: false });

    const wrapped = parseClosingBlock([
      'NEEDS YOU',
      'Needs operator: Report handling',
      'Default: Save a draft',
      'and email the team when ready',
    ].join('\n'));
    expect(wrapped?.items).toHaveLength(1);
    expect(wrapped?.items[0].defaultAction).toBe('Save a draft and email the team when ready');
    expect(wrapped?.items[0].reversible).toBe(false);
  });

  it('enforces Round 1 review security, idempotency, redaction, health, and automation guards', async () => {
    stubEmptyHistory();
    // 1. Leading-hyphen effort rejected by PATCH /api/automation/settings
    expect((await patch({ effort: '--dangerously-skip' })).statusCode).toBe(400);

    // 2. Native T3 runtime request stays open across ordinary /reply and /decide
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({ ok: true, stdout: '', stderr: '', timedOut: false });
    const nativeCard = seed('native-1', 'Sign in required', {
      kind: 'auth_grant',
      metadata: { t3RuntimeRequest: { turnItemId: 'ti-1', type: 'secret_request', label: 'Sign in', status: 'waiting' } },
      items: [{ ask: 'Approve sign-in', defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
    });
    const rReply = await post(`/api/cards/${nativeCard.id}/reply`, { message: 'Signed in', markDone: true });
    expect(rReply.statusCode).toBe(200);
    expect(rReply.json().keptOpen).toBe(true);
    expect(server.store.getCardById(nativeCard.id)?.status).toBe('open');

    // 3. /decide deduplicates repeated clientRequestId
    const decCard = seed('dec-idem', 'Pick region', {
      items: [
        { ask: 'Pick primary', defaultAction: 'Keep east', hasDefault: true, reversible: true, deadlinePkt: null },
        { ask: 'Pick backup', defaultAction: 'Keep west', hasDefault: true, reversible: true, deadlinePkt: null },
      ],
    });
    const d1 = await post(`/api/cards/${decCard.id}/decide`, {
      decisions: [{ index: 0, choice: 'default', expectedDefaultAction: 'Keep east' }],
      clientRequestId: 'same-decide-id',
    });
    expect(d1.statusCode).toBe(200);
    const d2 = await post(`/api/cards/${decCard.id}/decide`, {
      decisions: [{ index: 0, choice: 'default', expectedDefaultAction: 'Keep east' }],
      clientRequestId: 'same-decide-id',
    });
    expect([d2.statusCode, d2.json().allResolved]).toEqual([200, false]);
    expect(send).toHaveBeenCalledTimes(2);

    // 4. runtimeCardForStorage strips embedded device code and URL from label
    const label = 'Sign in at https://auth.example.test/pair code ABCD-1234';
    const storedRuntime = runtimeCollector.runtimeCardForStorage({
      ...nativeCard,
      threadId: nativeCard.threadId ?? 'thread-native-1',
      title: `Thread: ${label}`,
      summary: label,
      body: 'Open https://auth.example.test/pair code ABCD-1234',
      metadata: {
        t3RuntimeRequest: { turnItemId: 'ti-2', type: 'secret_request', status: 'waiting', label },
        t3SignIn: { id: 'ti-2', kind: 'secret', label, words: {
          reason: 'Enter ABCD-1234', url: 'https://auth.example.test/pair', code: 'ABCD-1234', fields: [], isWhole: true } },
      },
    });
    expect(JSON.stringify(storedRuntime)).not.toContain('ABCD-1234');
    expect(JSON.stringify(storedRuntime)).not.toContain('https://auth.example.test/pair');

    // 5. Region-distinct cards for same issue are not collapsed as duplicates
    seed('reg-east', 'Deploy QA-901 to east region', { askCreatedAt: first });
    seed('reg-west', 'Deploy QA-901 to west region', { askCreatedAt: second });
    const { reconcileCards } = await import('../services/card-dedup.js');
    reconcileCards(server.store);
    expect(server.store.getCardById('reg-east')?.status).toBe('open');
    expect(server.store.getCardById('reg-west')?.status).toBe('open');

    // 6. Health triage does not misclassify JSON token error or drop broken 429 connectors, and handles missing summary
    server.store.replaceHealthChecks([
      health('json-err', 'degraded', 'Unexpected token < in JSON'),
      health('quota-broken', 'broken', 'HTTP 429 quota exceeded since Monday'),
      { ...health('missing-summary', 'degraded', ''), summary: undefined as unknown as string },
    ]);
    await run('triage_degraded_health');
    expect(server.store.getCardById('auto-health:json-err')).toBeNull();
    expect(server.store.getCardById('auto-health:quota-broken')).toMatchObject({ kind: 'connector_alert', status: 'open' });

    // 7. Team escalations and upload-only replies on approval asks keep comms open
    const checkTeam = (clientText: string, teamText: string) =>
      classifyCommsAttention({
        channel: 'WhatsApp',
        operatorNames: ['Operator'],
        teamMemberNames: ['Teammate'],
        parsed: {
          messages: [
            { id: '1', sender: 'Client', text: clientText, isOperator: false, sentAt: first },
            { id: '2', sender: 'Teammate', text: teamText, isOperator: false, sentAt: second },
          ],
          lastSender: 'Teammate',
          lastLine: teamText,
          isOperatorLast: false,
          tailBlock: `Client: ${clientText}\nTeammate: ${teamText}`,
        },
      });
    expect(checkTeam('Refund request', 'Need a decision on the refund by end of day.').state).toBe('needs_reply');
    expect(checkTeam('Refund request', 'Approve it and I will process it.').state).toBe('needs_reply');
    expect(checkTeam('Can you approve the layout?', 'I uploaded a picture.').state).toBe('needs_reply');

    // 8. Unsupported model option values are rejected with 400
    expect((await post('/api/threads/thread-1/configure', {
      provider: 'slot-a', model: 'model-a', options: { effort: 'nonsense' },
    })).statusCode).toBe(400);
  });

  it('keeps paired confirmation writes atomic and persists receipts across restart, clock jump, and cross-view retry', async () => {
    stubEmptyHistory();
    const dbFile = file('restart-confirm.sqlite');
    let dispatchCount = 0;
    const spy = vi.spyOn(dispatch, 'dispatchToT3Thread').mockImplementation(async () => {
      dispatchCount++;
      return { ok: true, stdout: JSON.stringify({ messageId: `msg-sent-${dispatchCount}` }), stderr: '' };
    });

    const draftBodyA = 'Hi Partner One, confirming Thursday at 15:00.';
    const draftBodyB = 'Hi Partner One, sending the revised Tuesday agenda.';
    const seedPair = (appInst: Awaited<ReturnType<typeof createApp>>, suffix: string, body: string) => {
      const commsId = `draft_pair_${suffix}`;
      appInst.store.upsertCommsItem({
        id: commsId, workspace: 'test', channel: 'WhatsApp', direction: 'outbound_draft',
        state: 'pending_review', contact: 'Partner One', subject: 'Draft reply for Partner One',
        preview: body, fullText: body, sourceFile: null, threadId: 'thread-pair',
        threadLink: null, createdAt: first, updatedAt: first,
      });
      const { card } = appInst.store.upsertCard({
        fingerprint: `fp-pair-${suffix}`, kind: 'outbound_draft', workspace: 'test',
        priority: 'high', basePriority: 'high', score: 85, status: 'open',
        title: `Draft ${suffix}`, summary: `Send draft ${suffix}`, body,
        recommendedDefault: null, defaultDeadlinePkt: null, dueAt: null,
        askMessageId: `ask-${suffix}`, reversibleDefault: false,
        items: [{ ask: `Send draft ${suffix}`, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
        threadId: 'thread-pair', threadTitle: 'Client Thread', threadLink: null,
        sourceRef: `t3:thread-pair:${suffix}`, sender: 'Agent', channel: 'T3',
        buriedTurns: 0, askCreatedAt: first, snoozedUntil: null, resolvedAt: null,
        resolutionNote: null, appliedRuleIds: [],
        metadata: { draftBody: body, draftContact: 'Partner One', draftChannel: 'WhatsApp' },
      });
      return { commsId, card };
    };

    // Direction 1: Needs You -> fail 2nd SQLite write -> restart -> retry from Comms -> distinct draft notifies (1 -> 1 -> 2)
    let inst = await start(true, dbFile);
    try {
      const { commsId, card } = seedPair(inst, 'a', draftBodyA);
      seedPair(inst, 'b', draftBodyB);
      vi.spyOn(inst.store, 'approvePendingDraftCommsForThread').mockImplementationOnce(() => {
        throw new Error('simulated second write failure');
      });
      const r1 = await inst.app.inject({
        url: `/api/cards/${card.id}/reply`,
        method: 'POST',
        payload: { message: 'Confirmed sent.', confirmSent: true, markDone: true, clientRequestId: 'req-a' },
      });
      expect(r1.statusCode).toBe(500);
      expect(dispatchCount).toBe(1);
      // First write must have rolled back atomically
      expect(inst.store.getCardById(card.id)?.status).toBe('open');
      expect(inst.store.getCommsById(commsId)?.state).toBe('pending_review');
      await inst.app.close();

      // Reopen DB (simulating restart + fresh browser) and confirm same draft from Comms view 4h later
      inst = await start(true, dbFile);
      const r2 = await inst.app.inject({
        url: `/api/comms/${commsId}/confirm`,
        method: 'POST',
        payload: {
          action: 'approved_sent',
          expectedBodyHash: createHash('sha256').update(draftBodyA).digest('hex'),
          clientRequestId: 'fresh-browser-comms-req',
        },
      });
      expect(r2.statusCode).toBe(200);
      expect(dispatchCount).toBe(1);
      expect(inst.store.getCommsById(commsId)?.state).toBe('approved');
      expect(inst.store.getCardById(card.id)?.status).toBe('done');

      // Different draft for same person on same thread must still notify T3 (total = 2)
      const r3 = await inst.app.inject({
        url: `/api/comms/draft_pair_b/confirm`,
        method: 'POST',
        payload: {
          action: 'approved_sent',
          expectedBodyHash: createHash('sha256').update(draftBodyB).digest('hex'),
          clientRequestId: 'req-b',
        },
      });
      expect(r3.statusCode).toBe(200);
      expect(dispatchCount).toBe(2);
    } finally {
      await inst.app.close();
    }

    // Direction 2: Comms -> fail 2nd SQLite write (closeDraftCards) -> 4h clock jump -> retry from Needs You
    dispatchCount = 0;
    const dbFile2 = file('restart-confirm-2.sqlite');
    let inst2 = await start(true, dbFile2);
    try {
      const { commsId, card } = seedPair(inst2, 'c', draftBodyA);
      vi.spyOn(inst2.store, 'closeDraftCards').mockImplementationOnce(() => {
        throw new Error('simulated card resolve failure');
      });
      const c1 = await inst2.app.inject({
        url: `/api/comms/${commsId}/confirm`,
        method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'comms-c-1' },
      });
      expect(c1.statusCode).toBe(500);
      expect(dispatchCount).toBe(1);
      expect(inst2.store.getCommsById(commsId)?.state).toBe('pending_review');
      expect(inst2.store.getCardById(card.id)?.status).toBe('open');
      await inst2.app.close();
      const told = new Date().toISOString();

      const realNow = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(realNow + 4 * 3600_000);
      inst2 = await start(true, dbFile2);
      const c2 = await inst2.app.inject({
        url: `/api/cards/${card.id}/reply`,
        method: 'POST',
        payload: { message: 'Confirmed sent.', confirmSent: true, markDone: true, clientRequestId: 'card-c-2' },
      });
      expect(c2.statusCode).toBe(200);
      expect(dispatchCount).toBe(1);
      expect(inst2.store.getCardById(card.id)?.status).toBe('done');
      // Closed as of when T3 was told, so a draft the agent wrote since then is a new one.
      expect(inst2.store.getCardById(card.id)!.resolvedAt! <= told).toBe(true);
      expect(inst2.store.getCommsById(commsId)?.state).toBe('approved');
    } finally {
      await inst2.app.close();
    }

    // Direction 3: Read-only SQLite (PRAGMA query_only = ON) fails cleanly BEFORE dispatch on BOTH /confirm and /reply
    dispatchCount = 0;
    const dbFile3 = file('readonly-confirm.sqlite');
    const inst3 = await start(true, dbFile3);
    try {
      const { commsId, card } = seedPair(inst3, 'ro', draftBodyA);
      inst3.store.db.exec('PRAGMA query_only = ON;');
      const roComms = await inst3.app.inject({
        url: `/api/comms/${commsId}/confirm`,
        method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'ro-comms-1' },
      });
      expect(roComms.statusCode).toBe(503);
      expect(roComms.json()).toMatchObject({ dispatchFailedBeforeDelivery: true });
      expect(String(roComms.json().error)).toMatch(/local storage/i);
      const roReply = await inst3.app.inject({
        url: `/api/cards/${card.id}/reply`,
        method: 'POST',
        payload: { message: 'Confirmed sent.', confirmSent: true, markDone: true, clientRequestId: 'ro-card-1' },
      });
      expect(roReply.statusCode).toBe(503);
      expect(roReply.json()).toMatchObject({ dispatchFailedBeforeDelivery: true });
      expect(String(roReply.json().error)).toMatch(/local storage/i);
      expect(dispatchCount).toBe(0);
    } finally {
      await inst3.app.close();
      spy.mockRestore();
    }
  });

  it('enforces negative/future auth completion guards, inbox RUNNING progress, quota proof, and schedule replies', async () => {
    // 1. Negative / future phrases must never count as auth completion
    for (const negative of [
      'not renewed yet',
      'I have not renewed it yet',
      'It will be renewed tomorrow',
      'I have not granted it yet',
      'the grant is not renewed',
      'never approved it',
      'nobody approved it',
      'I never did it',
      'granted it to the wrong role',
      'The design is approved',
      'I am not signed in yet. Please continue checking locally.',
      'I still cannot sign in',
      'all done?',
    ]) {
      expect(isExplicitAuthCompletion(negative), negative).toBe(false);
    }

    // 2. Affirmative completion phrases close cleanly
    for (const positive of [
      'Done, try again',
      'Done. Please continue',
      'Done - try again',
      'done, thanks',
      'all done',
      'ok done',
      'done now',
      'I approved it',
      'approved it',
      'renewed',
      'its done',
      'yes done',
      'Done, proceed',
      'done with the grant',
      'Granted, try again',
      'ok try now',
      'added the key',
      'It is done. I signed in.',
    ]) {
      expect(isExplicitAuthCompletion(positive), positive).toBe(true);
    }

    // 3. Technical token bucket decision is not misclassified as auth_grant
    expect(inferCardKindAndPriority('NEEDS YOU', 'Set the token bucket size to 50 or 100?', false)).toEqual({
      kind: 'decision',
      priority: 'normal',
    });

    // 4. Inbox reply "Use the staging profile instead" + RUNNING closes auth_grant, while negative follow-ups keep it open
    const t0 = '2026-12-19T10:00:00.000Z';
    const t1 = '2026-12-19T10:01:00.000Z';
    const t2 = '2026-12-19T10:02:00.000Z';
    const readerPath = file('reader-auth.cjs');
    const threadsData = [
      { thread_id: 'th-inbox-progress', project_id: 'p1', title: 'Inbox Progress Thread', provider_instance_id: 'slot', default_provider: 'codex', updated_at: t2, payload_json: '{"createdBy":"user"}', total_threads: 4, msg_count: 3 },
      { thread_id: 'th-neg-running', project_id: 'p1', title: 'Neg Running Thread', provider_instance_id: 'slot', default_provider: 'codex', updated_at: t2, payload_json: '{"createdBy":"user"}', total_threads: 4, msg_count: 3 },
      { thread_id: 'th-link-color', project_id: 'p1', title: 'Link Color Thread', provider_instance_id: 'slot', default_provider: 'codex', updated_at: t2, payload_json: '{"createdBy":"user"}', total_threads: 4, msg_count: 3 },
      { thread_id: 'th-neg-failed', project_id: 'p1', title: 'Neg Failed Thread', provider_instance_id: 'slot', default_provider: 'codex', updated_at: t2, payload_json: '{"createdBy":"user"}', total_threads: 4, msg_count: 3 },
    ];
    const msgsData = [
      { thread_id: 'th-inbox-progress', message_id: 'm1', role: 'assistant', created_by: 'assistant', created_at: t0, text: 'NEEDS YOU\nNeeds operator: Sign in to AWS with the device code.\nDefault: none' },
      { thread_id: 'th-inbox-progress', message_id: 'm2', role: 'user', created_by: 'user', created_at: t1, text: 'Use the staging profile instead' },
      { thread_id: 'th-inbox-progress', message_id: 'm3', role: 'assistant', created_by: 'assistant', created_at: t2, text: 'Switching to the staging profile.\n\nRUNNING\nNeeds operator: none\nDefault: none' },
      { thread_id: 'th-neg-running', message_id: 'n1', role: 'assistant', created_by: 'assistant', created_at: t0, text: 'NEEDS YOU\nNeeds operator: Sign in to the registry.\nDefault: none' },
      { thread_id: 'th-neg-running', message_id: 'n2', role: 'user', created_by: 'user', created_at: t1, text: 'I am not signed in yet. Please continue checking locally.' },
      { thread_id: 'th-neg-running', message_id: 'n3', role: 'assistant', created_by: 'assistant', created_at: t2, text: 'Checking locally. The registry still needs your sign-in.\n\nRUNNING\nNeeds operator: none\nDefault: none' },
      { thread_id: 'th-link-color', message_id: 'l1', role: 'assistant', created_by: 'assistant', created_at: t0, text: 'NEEDS YOU\nNeeds operator: Sign in to the registry.\nDefault: none' },
      { thread_id: 'th-link-color', message_id: 'l2', role: 'user', created_by: 'user', created_at: t1, text: 'Send me a fresh login link' },
      { thread_id: 'th-link-color', message_id: 'l3', role: 'assistant', created_by: 'assistant', created_at: t2, text: 'NEEDS YOU\nNeeds operator: Pick blue or green for the banner.\nDefault: Blue' },
      { thread_id: 'th-neg-failed', message_id: 'f1', role: 'assistant', created_by: 'assistant', created_at: t0, text: 'NEEDS YOU\nNeeds operator: Sign in to the registry.\nDefault: none' },
      { thread_id: 'th-neg-failed', message_id: 'f2', role: 'user', created_by: 'user', created_at: t1, text: 'I still cannot sign in' },
      { thread_id: 'th-neg-failed', message_id: 'f3', role: 'assistant', created_by: 'assistant', created_at: t2, text: 'FAILED\nNeeds operator: none\nDefault: none' },
    ];
    fs.writeFileSync(
      readerPath,
      `#!/usr/bin/env node
const sql = process.argv[process.argv.length - 1] || '';
if (sql.includes('FROM projection_projects')) console.log(JSON.stringify([{ project_id: 'p1', title: 'Test', default_model_selection_json: null }]));
else if (sql.includes('FROM orchestration_v2_projection_threads')) console.log(JSON.stringify(${JSON.stringify(threadsData)}));
else if (sql.includes('FROM orchestration_v2_projection_messages')) console.log(JSON.stringify(${JSON.stringify(msgsData)}));
else console.log('[]');
`,
      { mode: 0o755 }
    );
    const { hashReplyText } = await import('../collectors/t3.js');
    const dispatched = new Map([
      ['th-inbox-progress', [{ id: 'd1', threadId: 'th-inbox-progress', cardId: 'c1', messageHash: hashReplyText('Use the staging profile instead'), messageId: 'm2', createdAt: t1, createdAtMs: Date.parse(t1) }]],
    ]);
    const collected = await collectFromT3(
      {
        ...server.config,
        t3HistoryBin: readerPath,
      },
      dispatched
    );
    expect(collected.cards.filter((c) => c.threadId === 'th-inbox-progress')).toHaveLength(0);
    expect(collected.latestProgressAfterReplyByThread.get('th-inbox-progress')).toBe(t1);
    expect(collected.cards.filter((c) => c.threadId === 'th-neg-running' && c.kind === 'auth_grant')).toHaveLength(1);
    expect(collected.latestProgressAfterReplyByThread.has('th-neg-running')).toBe(false);
    expect(collected.cards.filter((c) => c.threadId === 'th-link-color' && c.kind === 'auth_grant')).toHaveLength(1);
    expect(collected.cards.filter((c) => c.threadId === 'th-neg-failed' && c.kind === 'auth_grant')).toHaveLength(1);

    // 5. Quota proof rejects unknown/service_error/empty with 0% and rejects stale outages both ways
    const subAt = (
      name: string,
      state: SubscriptionStatus['state'],
      updatedAt: string,
      extra: Partial<SubscriptionStatus> = {}
    ): SubscriptionStatus => ({
      id: `sub_${name}`, name, provider: 'codex', providerId: name, state,
      canServe: state === 'can_serve', fiveHourPct: null, sevenDayPct: null,
      fiveHourResetsAt: null, sevenDayResetsAt: null, runs24h: 0, failedRuns24h: 0,
      routingOrder: 1, isLastResort: false, updatedAt, ...extra,
    });
    const authAlert = (name: string, at: string): HealthCheck => ({
      id: `sub-auth:${name}`, category: 't3', name: `Subscription Auth: ${name}`,
      state: 'broken', summary: `${name} signed out`, detail: null, repairHint: null,
      lastCheckedAt: at, lastSuccessAt: null,
    });
    const tOut = '2026-12-19T08:00:00.000Z';
    const tMid = '2026-12-19T09:00:00.000Z';
    const tRec = '2026-12-19T10:00:00.000Z';
    const tStale = '2026-12-19T08:30:00.000Z';
    const syncSpy = vi.spyOn(healthCollector, 'collectHealthAndUsage');
    // Seed initial signed-out state for unknown (0%), explicit limited (85%), and can_serve
    syncSpy.mockResolvedValueOnce({
      health: [authAlert('a-unknown', tOut), authAlert('e-limited', tOut), authAlert('g-can', tOut)],
      subscriptions: [
        subAt('a-unknown', 'signed_out', tOut),
        subAt('e-limited', 'signed_out', tOut),
        subAt('g-can', 'signed_out', tOut),
      ],
      alertCards: [], failedSourcePrefixes: [], verifiedLimitedSubIds: new Set(),
    });
    await server.sync.syncNow(false);

    // Next reading: a-unknown coerced to limited with 0% (NOT in verifiedLimitedSubIds), e-limited explicit limited with 85%, g-can can_serve
    syncSpy.mockResolvedValueOnce({
      health: [],
      subscriptions: [
        subAt('a-unknown', 'limited', tMid, { fiveHourPct: 0, sevenDayPct: 0 }),
        subAt('e-limited', 'limited', tMid, { fiveHourPct: 85 }),
        subAt('g-can', 'can_serve', tRec, { canServe: true }),
      ],
      alertCards: [], failedSourcePrefixes: [], verifiedLimitedSubIds: new Set(['sub_e-limited']),
    });
    await server.sync.syncNow(false);
    const afterMid = new Map(server.store.listSubscriptions().map((s) => [s.name, s.state]));
    expect(afterMid.get('a-unknown')).toBe('signed_out');
    expect(afterMid.get('e-limited')).toBe('limited');
    expect(afterMid.get('g-can')).toBe('can_serve');

    // Older stale signed_out reading for recovered g-can must be rejected
    syncSpy.mockResolvedValueOnce({
      health: [authAlert('g-can', tStale)],
      subscriptions: [
        subAt('a-unknown', 'signed_out', tOut),
        subAt('e-limited', 'limited', tMid, { fiveHourPct: 85 }),
        subAt('g-can', 'signed_out', tStale),
      ],
      alertCards: [], failedSourcePrefixes: [], verifiedLimitedSubIds: new Set(['sub_e-limited']),
    });
    await server.sync.syncNow(false);
    expect(server.store.listSubscriptions().find((s) => s.name === 'g-can')?.state).toBe('can_serve');
    expect(server.store.listHealthChecks().some((h) => h.id === 'sub-auth:g-can')).toBe(false);

    // 5b. Real readings.jsonl parser marks quota_exhausted as verifiedLimitedSubIds while rejecting unknown/error/empty
    const usageDir = path.join(directory, 'usage');
    fs.mkdirSync(usageDir, { recursive: true });
    fs.writeFileSync(
      path.join(usageDir, 'readings.jsonl'),
      JSON.stringify({
        at: new Date().toISOString(),
        accounts: [
          { name: 'u-unk', provider: 'codex', provider_id: 'u-unk', state: 'unknown', can_serve: false, five_hour: 0, seven_day: 0, five_hour_resets: null, seven_day_resets: null },
          { name: 'u-err', provider: 'codex', provider_id: 'u-err', state: 'service_error', can_serve: false, five_hour: 0, seven_day: 0, five_hour_resets: null, seven_day_resets: null },
          { name: 'u-qex', provider: 'codex', provider_id: 'u-qex', state: 'quota_exhausted', can_serve: false, five_hour: 100, seven_day: 80, five_hour_resets: tRec, seven_day_resets: null },
        ],
      }) + '\n'
    );
    syncSpy.mockRestore();
    const realHealth = await healthCollector.collectHealthAndUsage(
      { ...server.config, wattsonDir: directory, vaultDir: directory },
      new Map([['runs-only', { runs: 1, failed: 0 }]])
    );
    expect(realHealth.verifiedLimitedSubIds?.has('sub_u-qex')).toBe(true);
    const readings = new Map(realHealth.subscriptions.map((s) => [s.providerId, s]));
    for (const id of ['u-unk', 'u-err', 'runs-only']) {
      expect(readings.get(id), id).toMatchObject({ state: 'unknown', canServe: false });
    }
    expect(readings.get('u-qex')).toMatchObject({ state: 'limited', quotaExhausted: true });
    expect(realHealth.verifiedLimitedSubIds?.has('sub_u-unk')).toBe(false);
    expect(realHealth.verifiedLimitedSubIds?.has('sub_u-err')).toBe(false);

    // 6. Teammate schedule answers with timezone/office still clear while unrelated topics stay open
    const checkTeam = (clientText: string, teamText: string) =>
      classifyCommsAttention({
        channel: 'WhatsApp',
        operatorNames: ['Operator'],
        teamMemberNames: ['Teammate'],
        parsed: {
          messages: [
            { id: '1', sender: 'Client', text: clientText, isOperator: false, sentAt: first },
            { id: '2', sender: 'Teammate', text: teamText, isOperator: false, sentAt: second },
          ],
          lastSender: 'Teammate',
          lastLine: teamText,
          isOperatorLast: false,
          tailBlock: `Client: ${clientText}\nTeammate: ${teamText}`,
        },
      });
    expect(checkTeam('When is the demo?', '3pm PKT').waitReason).toBe('handled_by_team');
    expect(checkTeam('When is the demo?', 'Friday at 3pm in the main office').waitReason).toBe('handled_by_team');
    expect(checkTeam('When is the customer demo?', 'The office picnic is next Friday').state).toBe('needs_reply');
    expect(checkTeam('When will the customer demo start?', 'The printer is fixed').state).toBe('needs_reply');

    // 7. Genuine pre-spawn ENOENT reports failedBeforeDelivery: true, whereas nonzero exit after spawn reports false
    const enoentRes = await dispatch.dispatchToT3Thread(
      { ...server.config, t3CliBin: file('does-not-exist-t3-cli') },
      'thread-1',
      'hello'
    );
    expect(enoentRes.ok).toBe(false);
    expect(enoentRes.failedBeforeDelivery).toBe(true);

    const exitOneBin = file('exit-one.cjs');
    fs.writeFileSync(exitOneBin, '#!/usr/bin/env node\nprocess.exit(1);\n', { mode: 0o755 });
    const exitOneRes = await dispatch.dispatchToT3Thread(
      { ...server.config, t3CliBin: exitOneBin },
      'thread-1',
      'hello'
    );
    expect(exitOneRes.ok).toBe(false);
    expect(exitOneRes.failedBeforeDelivery).toBe(false);

    // 8. Reworded refreshed login links supersede older expired link while preserving distinct profiles/hosts/access levels
    const { cardResolutions } = await import('../services/card-dedup.js');
    const loginCard = (id: string, ask: string, askCreatedAt: string) => ({
      fingerprint: id, kind: 'auth_grant' as const, workspace: 'test', priority: 'urgent' as const,
      basePriority: 'urgent' as const, score: 110, status: 'open' as const, title: ask, summary: ask,
      body: ask, recommendedDefault: null, defaultDeadlinePkt: null, dueAt: null, askMessageId: id,
      reversibleDefault: false,
      items: [{ ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
      threadId: 'th-login-refresh', threadTitle: 'AWS Thread', threadLink: null, sourceRef: `t3:${id}`,
      sender: 'Agent', channel: 'T3', buriedTurns: 0, askCreatedAt, snoozedUntil: null,
      resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {},
    });
    const oldNorth = loginCard('old-north', 'Sign in to AWS for the north profile via https://sso.example.test/device/OLD', t0);
    const newNorth = loginCard('new-north', 'Please sign in to AWS for the north profile using the new link https://sso.example.test/device/NEW', t1);
    const diffProfile = loginCard('south-profile', 'Please sign in to AWS for the south profile using the new link https://sso.example.test/device/SOUTH', t2);
    const diffHost = loginCard('other-host', 'Please sign in to AWS for the north profile using the new link https://alt.example.test/device/ALT', t2);
    const diffAccess = loginCard('admin-north', 'Please sign in to AWS admin for the north profile using the new link https://sso.example.test/device/ADMIN', t2);
    const resolvedLinks = cardResolutions([oldNorth, newNorth, diffProfile, diffHost, diffAccess]);
    expect(resolvedLinks.get(oldNorth)).toBe('superseded_duplicate');
    expect(resolvedLinks.has(newNorth)).toBe(false);
    expect(resolvedLinks.has(diffProfile)).toBe(false);
    expect(resolvedLinks.has(diffHost)).toBe(false);
    expect(resolvedLinks.has(diffAccess)).toBe(false);

    // 9. Round 5 edge cases: intro/trailing link phrasing + URL profile/role/access params
    const introOld = loginCard('intro-old', 'Sign in to AWS for the north profile via https://login.example.invalid/device/OLD', t0);
    const introNew = loginCard('intro-new', 'Use the refreshed link to sign in to AWS for the north profile https://login.example.invalid/device/NEW', t1);
    expect(cardResolutions([introOld, introNew]).get(introOld)).toBe('superseded_duplicate');

    const bareOld = loginCard('bare-old', 'Sign in to the QA registry for the north profile.', t0);
    const bareNew = loginCard('bare-new', 'Sign in to the QA registry for the north profile using the new link.', t1);
    expect(cardResolutions([bareOld, bareNew]).get(bareOld)).toBe('superseded_duplicate');

    const roleReader = loginCard('role-r', 'Sign in to AWS via https://sso.example.test/device/OLD?role=reader&profile=north', t0);
    const roleAdmin = loginCard('role-a', 'Please sign in to AWS using the new link https://sso.example.test/device/NEW?role=admin&profile=north', t1);
    expect(cardResolutions([roleReader, roleAdmin]).size).toBe(0);

    // 10. Round 5 auth completion, hyphenated token-bucket, and comms schedule-only word isolation
    for (const neg of [
      'ok thanks',
      'Ok, thank you',
      'okay thanks for the link',
      'OK, thanks for sending the link',
      'ok thanks, will look after lunch',
      'I will be all done by 4',
      'tell me when all done',
      'all done except the MFA step',
      'ping me when all done',
      'let me know when all done',
      "I don't think it's done",
      "I'll continue after I'm signed in",
      "I'm done for today",
      "Wait until I'm signed in",
      'who approved it',
      'granted it to staging instead of prod',
      'Hold on this for now.',
      'all done??',
      'all done ?',
      'all done?!',
    ]) {
      expect(isExplicitAuthCompletion(neg), neg).toBe(false);
    }
    expect(inferCardKindAndPriority('NEEDS YOU', 'Set the token-bucket size to 50 or 100?', false)).toEqual({
      kind: 'decision',
      priority: 'normal',
    });
    expect(checkTeam('Can you approve the budget?', 'The call is confirmed').state).toBe('needs_reply');
  });

  it('guards distinct identical-body drafts, uncertain cross-view locks, durable receipt reporting, 10m retry, cannot_serve, and RUNNING auth blocks', async () => {
    stubEmptyHistory();
    const t0 = '2026-12-19T10:00:00.000Z';
    const t1 = '2026-12-19T10:01:00.000Z';
    const t2 = '2026-12-19T10:02:00.000Z';
    const t3 = '2026-12-19T10:03:00.000Z';

    // 1. Distinct draft IDs with identical bodies must NOT share confirmation receipts
    let sends = 0;
    const spy = vi.spyOn(dispatch, 'dispatchToT3Thread').mockImplementation(async () => {
      sends++;
      return { ok: true, stdout: JSON.stringify({ messageId: `m-${sends}` }), stderr: '' };
    });
    const sameBody = 'Hi Partner, here is the status update.';
    const dbDistinct = file('distinct-bodies.sqlite');
    const app1 = await start(true, dbDistinct);
    try {
      for (const id of ['draft_d1', 'draft_d2']) {
        app1.store.upsertCommsItem({
          id, workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
          contact: 'Partner', subject: 'Update', preview: sameBody, fullText: sameBody,
          sourceFile: null, sourceMessageId: `src-${id}`, threadId: 'th-distinct', threadLink: null,
          createdAt: t0, updatedAt: t0,
        });
      }
      vi.spyOn(app1.store, 'updateCommsState').mockImplementationOnce(() => {
        throw new Error('save fail');
      });
      expect((await app1.app.inject({
        url: '/api/comms/draft_d1/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'd1-req' },
      })).statusCode).toBe(500);
      expect(sends).toBe(1);
      // Confirming distinct draft_d2 with identical body must still notify T3 (sends = 2)
      expect((await app1.app.inject({
        url: '/api/comms/draft_d2/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'd2-req' },
      })).statusCode).toBe(200);
      expect(sends).toBe(2);
    } finally {
      await app1.app.close();
    }

    // 2. Uncertain dispatch blocks opposite-view duplicate across restart, while expiring after 10 minutes
    sends = 0;
    spy.mockImplementation(async () => {
      sends++;
      if (sends === 1) {
        return { ok: false, stdout: JSON.stringify({ messageId: 'emitted-1' }), stderr: 'kill EPERM', failedBeforeDelivery: false };
      }
      return { ok: true, stdout: JSON.stringify({ messageId: `ok-${sends}` }), stderr: '' };
    });
    const dbUncertain = file('uncertain-crossview.sqlite');
    let uApp = await start(true, dbUncertain);
    try {
      const body = 'Hi Contact, uncertain send test.';
      uApp.store.upsertCommsItem({
        id: 'draft_u1', workspace: 'test', channel: 'WhatsApp', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Contact', subject: 'Uncertain', preview: body, fullText: body,
        sourceFile: null, sourceMessageId: 'ask-u1', threadId: 'th-u1', threadLink: null, createdAt: t0, updatedAt: t0,
      });
      const { card } = uApp.store.upsertCard({
        fingerprint: 'fp-u1', kind: 'outbound_draft', workspace: 'test', priority: 'high', basePriority: 'high',
        score: 85, status: 'open', title: 'Draft u1', summary: 'Send draft u1', body,
        recommendedDefault: null, defaultDeadlinePkt: null, dueAt: null, askMessageId: 'ask-u1',
        reversibleDefault: false, items: [{ ask: 'Send draft u1', defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
        threadId: 'th-u1', threadTitle: 'Uncertain Thread', threadLink: null, sourceRef: 't3:th-u1',
        sender: 'Agent', channel: 'T3', buriedTurns: 0, askCreatedAt: t0, snoozedUntil: null, resolvedAt: null,
        resolutionNote: null, appliedRuleIds: [],
        metadata: { draftId: 'draft_u1', draftBody: body, draftContact: 'Contact', draftChannel: 'WhatsApp' },
      });
      const r1 = await uApp.app.inject({
        url: `/api/cards/${card.id}/reply`, method: 'POST',
        payload: { message: 'Confirmed sent.', confirmSent: true, markDone: true, clientRequestId: 'u-card-1' },
      });
      expect(r1.statusCode).toBe(502);
      expect(sends).toBe(1);
      beforeNotes(uApp);
      await uApp.app.close();

      // Reopen store (restart) and try confirming via Comms view immediately -> must be 409, zero second send
      uApp = await start(true, dbUncertain);
      const r2 = await uApp.app.inject({
        url: '/api/comms/draft_u1/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'u-comms-2' },
      });
      expect(r2.statusCode).toBe(409);
      expect(sends).toBe(1);

      // Even after 4 hours, a blind retry without confirming non-delivery must NOT double-send (409)
      const realNow = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(realNow + 4 * 3600_000);
      const r3Blind = await uApp.app.inject({
        url: '/api/comms/draft_u1/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'u-comms-4h-fresh' },
      });
      expect(r3Blind.statusCode).toBe(409);
      expect(r3Blind.json().uncertainConfirmation).toBe(true);
      expect(sends).toBe(1);

      // Once operator confirms non-delivery after checking the thread, retry proceeds cleanly (no dead end)
      const r3Explicit = await uApp.app.inject({
        url: '/api/comms/draft_u1/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'u-comms-2', confirmNotDelivered: true },
      });
      expect(r3Explicit.statusCode).toBe(200);
      expect(sends).toBe(2);
    } finally {
      vi.restoreAllMocks();
      await uApp.app.close();
    }

    // 3. In-memory receipt must NOT report receiptPersisted: true when SQLite stays read-only across retries
    const dbRoMid = file('ro-midflight.sqlite');
    const roApp = await start(true, dbRoMid);
    try {
      const body = 'Hi Contact, mid-flight read-only check.';
      roApp.store.upsertCommsItem({
        id: 'draft_ro_mid', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Contact', subject: 'RO', preview: body, fullText: body,
        sourceFile: null, threadId: 'th-ro-mid', threadLink: null, createdAt: t0, updatedAt: t0,
      });
      vi.spyOn(dispatch, 'dispatchToT3Thread').mockImplementationOnce(async () => {
        roApp.store.db.exec('PRAGMA query_only = ON;');
        return { ok: true, stdout: JSON.stringify({ messageId: 'm-ro' }), stderr: '' };
      });
      const firstTry = await roApp.app.inject({
        url: '/api/comms/draft_ro_mid/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'ro-mid-1' },
      });
      expect(firstTry.statusCode).toBe(500);
      expect(firstTry.json().receiptPersisted).toBe(false);
      // Second retry while SQLite is STILL read-only must STILL report receiptPersisted: false
      const secondTry = await roApp.app.inject({
        url: '/api/comms/draft_ro_mid/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'ro-mid-1' },
      });
      expect(secondTry.statusCode).toBe(500);
      expect(secondTry.json().receiptPersisted).toBe(false);
      // Revision and take-default also return 503 before dispatch under query_only
      const revRo = await roApp.app.inject({
        url: '/api/comms/draft_ro_mid/confirm', method: 'POST',
        payload: { action: 'request_revision', revisionNote: 'Shorten it', clientRequestId: 'ro-rev-1' },
      });
      expect(revRo.statusCode).toBe(503);
      expect(revRo.json().dispatchFailedBeforeDelivery).toBe(true);
    } finally {
      vi.restoreAllMocks();
      await roApp.app.close();
    }

    // 4. Newer negative reply, file-only inbox reply, hold, and RUNNING requesting sign-in all keep auth_grant open
    const reader2 = file('reader-auth-r5.cjs');
    const r5Threads = [
      { thread_id: 'th-neg-after-sub', project_id: 'p1', title: 'Neg After Sub', provider_instance_id: 'slot', default_provider: 'codex', updated_at: t3, payload_json: '{"createdBy":"user"}', total_threads: 5, msg_count: 4 },
      { thread_id: 'th-run-waiting', project_id: 'p1', title: 'Run Waiting Auth', provider_instance_id: 'slot', default_provider: 'codex', updated_at: t2, payload_json: '{"createdBy":"user"}', total_threads: 5, msg_count: 3 },
      { thread_id: 'th-run-needsop', project_id: 'p1', title: 'Run NeedsOp Auth', provider_instance_id: 'slot', default_provider: 'codex', updated_at: t2, payload_json: '{"createdBy":"user"}', total_threads: 5, msg_count: 3 },
      { thread_id: 'th-file-only', project_id: 'p1', title: 'File Only Auth', provider_instance_id: 'slot', default_provider: 'codex', updated_at: t2, payload_json: '{"createdBy":"user"}', total_threads: 5, msg_count: 3 },
      { thread_id: 'th-hold-now', project_id: 'p1', title: 'Hold Now Auth', provider_instance_id: 'slot', default_provider: 'codex', updated_at: t2, payload_json: '{"createdBy":"user"}', total_threads: 5, msg_count: 3 },
    ];
    const r5Msgs = [
      { thread_id: 'th-neg-after-sub', message_id: 'a1', role: 'assistant', created_by: 'assistant', created_at: t0, text: 'NEEDS YOU\nNeeds operator: Sign in to AWS.\nDefault: none' },
      { thread_id: 'th-neg-after-sub', message_id: 'a2', role: 'user', created_by: 'user', created_at: t1, text: 'Use the staging profile instead' },
      { thread_id: 'th-neg-after-sub', message_id: 'a3', role: 'user', created_by: 'user', created_at: t2, text: 'Actually I am not signed in yet' },
      { thread_id: 'th-neg-after-sub', message_id: 'a4', role: 'assistant', created_by: 'assistant', created_at: t3, text: 'Continuing checks.\n\nRUNNING\nNeeds operator: none\nDefault: none' },
      { thread_id: 'th-run-waiting', message_id: 'b1', role: 'assistant', created_by: 'assistant', created_at: t0, text: 'NEEDS YOU\nNeeds operator: Sign in to AWS.\nDefault: none' },
      { thread_id: 'th-run-waiting', message_id: 'b2', role: 'user', created_by: 'user', created_at: t1, text: 'Use the staging profile instead' },
      { thread_id: 'th-run-waiting', message_id: 'b3', role: 'assistant', created_by: 'assistant', created_at: t2, text: 'Waiting for you to sign in before I deploy.\n\nRUNNING\nNeeds operator: none\nDefault: none' },
      { thread_id: 'th-run-needsop', message_id: 'c1', role: 'assistant', created_by: 'assistant', created_at: t0, text: 'NEEDS YOU\nNeeds operator: Sign in to AWS.\nDefault: none' },
      { thread_id: 'th-run-needsop', message_id: 'c2', role: 'user', created_by: 'user', created_at: t1, text: 'Use the staging profile instead' },
      { thread_id: 'th-run-needsop', message_id: 'c3', role: 'assistant', created_by: 'assistant', created_at: t2, text: 'Checking logs.\n\nRUNNING\nNeeds operator: Sign in to AWS staging\nDefault: none' },
      { thread_id: 'th-file-only', message_id: 'd1', role: 'assistant', created_by: 'assistant', created_at: t0, text: 'NEEDS YOU\nNeeds operator: Sign in to AWS.\nDefault: none' },
      { thread_id: 'th-file-only', message_id: 'd2', role: 'user', created_by: 'user', created_at: t1, text: 'See the attached files.\n\nAttached files:\n- /tmp/error.png' },
      { thread_id: 'th-file-only', message_id: 'd3', role: 'assistant', created_by: 'assistant', created_at: t2, text: 'Looking at screenshot.\n\nRUNNING\nNeeds operator: none\nDefault: none' },
      { thread_id: 'th-hold-now', message_id: 'e1', role: 'assistant', created_by: 'assistant', created_at: t0, text: 'NEEDS YOU\nNeeds operator: Sign in to AWS.\nDefault: none' },
      { thread_id: 'th-hold-now', message_id: 'e2', role: 'user', created_by: 'user', created_at: t1, text: 'Hold on this for now.' },
      { thread_id: 'th-hold-now', message_id: 'e3', role: 'assistant', created_by: 'assistant', created_at: t2, text: 'Paused deployment.\n\nRUNNING\nNeeds operator: none\nDefault: none' },
    ];
    fs.writeFileSync(
      reader2,
      `#!/usr/bin/env node
const sql = process.argv[process.argv.length - 1] || '';
if (sql.includes('FROM projection_projects')) console.log(JSON.stringify([{ project_id: 'p1', title: 'Test', default_model_selection_json: null }]));
else if (sql.includes('FROM orchestration_v2_projection_threads')) console.log(JSON.stringify(${JSON.stringify(r5Threads)}));
else if (sql.includes('FROM orchestration_v2_projection_messages')) console.log(JSON.stringify(${JSON.stringify(r5Msgs)}));
else console.log('[]');
`,
      { mode: 0o755 }
    );
    const col5 = await collectFromT3({ ...server.config, t3HistoryBin: reader2 });
    for (const tid of ['th-neg-after-sub', 'th-run-waiting', 'th-run-needsop', 'th-file-only', 'th-hold-now']) {
      expect(col5.cards.filter((c) => c.threadId === tid && c.kind === 'auth_grant'), tid).toHaveLength(1);
      expect(col5.latestProgressAfterReplyByThread.has(tid), tid).toBe(false);
    }

    // 5. Real host `cannot_serve` recovers from signed_out with quota data, AND synthetic runs.jsonl never masks a real sign-out
    const usageDir2 = path.join(directory, 'usage-r5');
    fs.mkdirSync(path.join(usageDir2, 'usage'), { recursive: true });
    fs.writeFileSync(
      path.join(usageDir2, 'usage', 'readings.jsonl'),
      JSON.stringify({
        at: new Date().toISOString(),
        accounts: [
          { name: 'host-slot', provider: 'claude', provider_id: 'claude_host', state: 'cannot_serve', can_serve: false, five_hour: 100, seven_day: 100, five_hour_resets: t3, seven_day_resets: t3 },
        ],
      }) + '\n'
    );
    const h5 = await healthCollector.collectHealthAndUsage(
      { ...server.config, wattsonDir: usageDir2, vaultDir: directory },
      new Map([['runs-only-slot', { runs: 3, failed: 0 }]])
    );
    expect(h5.verifiedLimitedSubIds?.has('sub_host-slot')).toBe(true);
    expect(h5.syntheticRunsOnlySubIds?.has('sub_runs-only-slot')).toBe(true);

    // Empty readings.jsonl followed by a genuine signed_out reading slightly older than wall clock must still raise the alert
    const hSpy = vi.spyOn(healthCollector, 'collectHealthAndUsage');
    const subRow = (name: string, state: SubscriptionStatus['state'], at: string, canServe = false): SubscriptionStatus => ({
      id: `sub_${name}`, name, provider: 'codex', providerId: name, state, canServe,
      fiveHourPct: null, sevenDayPct: null, fiveHourResetsAt: null, sevenDayResetsAt: null,
      runs24h: 1, failedRuns24h: 0, routingOrder: 1, isLastResort: false, updatedAt: at,
    });
    hSpy.mockResolvedValueOnce({
      health: [], subscriptions: [subRow('runs-slot', 'limited', t3, false)],
      alertCards: [], failedSourcePrefixes: ['health:sub-auth:'], preserveHealthPrefixes: ['sub-auth:'],
      preserveSubscriptions: true, verifiedLimitedSubIds: new Set(), syntheticRunsOnlySubIds: new Set(['sub_runs-slot']),
    });
    await server.sync.syncNow(false);
    hSpy.mockResolvedValueOnce({
      health: [{
        id: 'sub-auth:runs-slot', category: 't3', name: 'Subscription Auth: runs-slot',
        state: 'broken', summary: 'runs-slot signed out', detail: null, repairHint: null,
        lastCheckedAt: t2, lastSuccessAt: null,
      }],
      subscriptions: [subRow('runs-slot', 'signed_out', t2, false)],
      alertCards: [], failedSourcePrefixes: [], preserveSubscriptions: false,
      verifiedLimitedSubIds: new Set(), syntheticRunsOnlySubIds: new Set(),
    });
    await server.sync.syncNow(false);
    expect(server.store.listSubscriptions().find((s) => s.name === 'runs-slot')?.state).toBe('signed_out');
    expect(server.store.listHealthChecks().some((h) => h.id === 'sub-auth:runs-slot')).toBe(true);
  });

  it('covers Round 6 decision isolation, snooze confirmation, legacy pairing, durable pre-dispatch receipts, PR links, and real-host auth errors', async () => {
    stubEmptyHistory();
    const t0 = '2026-12-19T10:00:00.000Z';
    const t1 = '2026-12-19T10:01:00.000Z';
    const t2 = '2026-12-19T10:02:00.000Z';
    const t3 = '2026-12-19T10:03:00.000Z';

    // 1. Ordinary decision answers using "instead of", "doesn't", "Don't", "except" close decision cards
    const spy = vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({
      ok: true, stdout: JSON.stringify({ messageId: 'dec-msg-1' }), stderr: '',
    });
    const decAnswers = [
      'Use Postgres instead of MySQL',
      "Go with A, B doesn't scale",
      "Don't deploy, merge only",
      'Everything except the migration',
    ];
    for (let idx = 0; idx < decAnswers.length; idx++) {
      const answer = decAnswers[idx];
      const decCard = seed(`dec-r6-${idx}`, 'Pick database option', {
        kind: 'decision',
        threadId: `th-dec-r6-${idx}`,
        items: [{ ask: 'Pick database', defaultAction: 'Use SQLite', hasDefault: true, reversible: true, deadlinePkt: null }],
      });
      const res = await post(`/api/cards/${decCard.id}/reply`, {
        message: answer, markDone: true, expectedAskMessageId: decCard.askMessageId,
      });
      expect(res.statusCode, `${answer} -> ${res.body}`).toBe(200);
      expect(res.json().keptOpen, answer).toBe(false);
      expect(server.store.getCardById(decCard.id)?.status, answer).toBe('done');
    }

    // 2. Prospective subjectless auth phrases stay open; "I am all done" / "All done now" close
    for (const keepOpen of [
      'Proceed once signed in',
      'Continue once signed in',
      'Let me know once signed in',
      'Let you know once signed in',
      'Deploy when signed in',
      'carry on once approved',
      'ping you once done',
      'Back to you when ready',
      'On it, back when done',
      'wait till I am signed in',
      'signed in, then it logged me out',
    ]) {
      expect(isExplicitAuthCompletion(keepOpen), keepOpen).toBe(false);
    }
    for (const closeAuth of ['I am all done', 'All done now', 'all done here', 'all done thanks']) {
      expect(isExplicitAuthCompletion(closeAuth), closeAuth).toBe(true);
    }

    // 3. Snoozing during confirmSent dispatch still completes atomically without deleting receipt
    let confirmDispatches = 0;
    const snoozeDb = file('snooze-confirm.sqlite');
    const sApp = await start(true, snoozeDb);
    try {
      const body = 'Hi Partner, confirming snooze race test.';
      sApp.store.upsertCommsItem({
        id: 'draft_snooze', workspace: 'test', channel: 'WhatsApp', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Partner', subject: 'Snooze', preview: body, fullText: body, sourceFile: null,
        sourceMessageId: 'ask-snz', threadId: 'th-snz', threadLink: null, createdAt: t0, updatedAt: t0,
      });
      const { card } = sApp.store.upsertCard({
        fingerprint: 'fp-snz', kind: 'outbound_draft', workspace: 'test', priority: 'high', basePriority: 'high',
        score: 85, status: 'open', title: 'Draft snz', summary: 'Send draft', body,
        recommendedDefault: null, defaultDeadlinePkt: null, dueAt: null, askMessageId: 'ask-snz',
        reversibleDefault: false, items: [{ ask: 'Send draft', defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
        threadId: 'th-snz', threadTitle: 'Snooze Thread', threadLink: null, sourceRef: 't3:th-snz',
        sender: 'Agent', channel: 'T3', buriedTurns: 0, askCreatedAt: t0, snoozedUntil: null, resolvedAt: null,
        resolutionNote: null, appliedRuleIds: [],
        metadata: { draftId: 'draft_snooze', draftBody: body, draftContact: 'Partner', draftChannel: 'WhatsApp' },
      });
      spy.mockImplementationOnce(async () => {
        confirmDispatches++;
        sApp.store.updateCardStatus(card.id, 'snoozed', { snoozedUntil: t3 });
        return { ok: true, stdout: JSON.stringify({ messageId: 'snz-sent' }), stderr: '' };
      });
      const rSnz = await sApp.app.inject({
        url: `/api/cards/${card.id}/reply`, method: 'POST',
        payload: { message: 'Confirmed sent.', confirmSent: true, markDone: true, clientRequestId: 'snz-1' },
      });
      expect(rSnz.statusCode).toBe(200);
      expect(confirmDispatches).toBe(1);
      expect(sApp.store.getCardById(card.id)?.status).toBe('done');
      expect(sApp.store.getCommsById('draft_snooze')?.state).toBe('approved');

      // 4. Legacy card (no draftId) with askMessageId pairs strictly with matching sourceMessageId and leaves other identical-body draft pending
      const dupBody = 'Hi Partner, identical body check.';
      sApp.store.upsertCommsItem({
        id: 'draft_leg_1', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Partner', subject: 'Leg 1', preview: dupBody, fullText: dupBody, sourceFile: null,
        sourceMessageId: 'ask-leg-1', threadId: 'th-leg', threadLink: null, createdAt: t0, updatedAt: t0,
      });
      sApp.store.upsertCommsItem({
        id: 'draft_leg_2', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Partner', subject: 'Leg 2', preview: dupBody, fullText: dupBody, sourceFile: null,
        sourceMessageId: 'ask-leg-2', threadId: 'th-leg', threadLink: null, createdAt: t1, updatedAt: t1,
      });
      const { card: legCard } = sApp.store.upsertCard({
        fingerprint: 'fp-leg-1', kind: 'outbound_draft', workspace: 'test', priority: 'high', basePriority: 'high',
        score: 85, status: 'open', title: 'Legacy 1', summary: 'Send leg 1', body: dupBody,
        recommendedDefault: null, defaultDeadlinePkt: null, dueAt: null, askMessageId: 'ask-leg-1',
        reversibleDefault: false, items: [{ ask: 'Send leg 1', defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
        threadId: 'th-leg', threadTitle: 'Legacy Thread', threadLink: null, sourceRef: 't3:th-leg',
        sender: 'Agent', channel: 'T3', buriedTurns: 0, askCreatedAt: t0, snoozedUntil: null, resolvedAt: null,
        resolutionNote: null, appliedRuleIds: [],
        metadata: { draftBody: dupBody, draftContact: 'Partner', draftChannel: 'Email' },
      });
      // First simulate uncertain failure -> cross-view Comms leg_1 must return 409, while leg_2 stays distinct
      spy.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'timeout', timedOut: true, failedBeforeDelivery: false });
      expect((await sApp.app.inject({
        url: `/api/cards/${legCard.id}/reply`, method: 'POST',
        payload: { message: 'Confirmed sent.', confirmSent: true, markDone: true, clientRequestId: 'leg-1-try' },
      })).statusCode).toBe(504);
      beforeNotes(sApp);
      expect((await sApp.app.inject({
        url: '/api/comms/draft_leg_1/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'leg-1-comms' },
      })).statusCode).toBe(409);
      // Confirming legCard after checking must approve ONLY draft_leg_1 and leave draft_leg_2 pending_review
      spy.mockResolvedValueOnce({ ok: true, stdout: JSON.stringify({ messageId: 'leg-1-ok' }), stderr: '' });
      expect((await sApp.app.inject({
        url: `/api/cards/${legCard.id}/reply`, method: 'POST',
        payload: { message: 'Confirmed sent.', confirmSent: true, markDone: true, confirmNotDelivered: true, clientRequestId: 'leg-1-ok' },
      })).statusCode).toBe(200);
      expect(sApp.store.getCommsById('draft_leg_1')?.state).toBe('approved');
      expect(sApp.store.getCommsById('draft_leg_2')?.state).toBe('pending_review');

      // 5. Durable pre-dispatch reservation survives mid-dispatch PRAGMA query_only across restart,
      // AND an earlier "Sent message to Partner." echo from BEFORE the reservation never falsely closes it,
      // not even one that waited and that the agent began with after it
      const midRoDb = file('mid-ro-restart.sqlite');
      const earlierEchoMs = Date.now() - 5_000;
      const earlierEchoReader = file('reader-earlier-echo.cjs');
      fs.writeFileSync(
        earlierEchoReader,
        `#!/usr/bin/env node
console.log(JSON.stringify(process.argv.at(-1).includes("type = 'user_input_request'") ? [] : [
  { message_id: 'old-echo', thread_id: 'th-mro', role: 'user', created_by: 'user', created_at: ${JSON.stringify(new Date(earlierEchoMs).toISOString())}, text: 'Sent message to Partner.',
    run_id: 'run-old', user_message_id: 'old-echo', status: 'running', started_at: ${JSON.stringify(new Date(earlierEchoMs + 3_600_000).toISOString())} },
  { message_id: 'bad-ts', thread_id: 'th-mro', role: 'user', created_by: 'user', created_at: 'not-a-date', text: 'Confirmed sent.' }
]));
`,
        { mode: 0o755 }
      );
      let mApp = await createApp({
        disableTimer: true, dbPath: midRoDb, uploadsDir: file('uploads'),
        configOverride: {
          t3DataDir: directory, t3HistoryBin: earlierEchoReader, t3CliBin: file('dispatch.cjs'),
          vaultDir: directory, apiToken: null, workspaces, operatorNames: ['Operator'],
          excludeThreadTitlePatterns: [], metaThreadTitlePatterns: [],
        },
      });
      try {
        mApp.store.upsertCommsItem({
          id: 'draft_mro', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
          contact: 'Partner', subject: 'MidRO', preview: body, fullText: body, sourceFile: null,
          sourceMessageId: 'ask-mro', threadId: 'th-mro', threadLink: null, createdAt: t0, updatedAt: t0,
        });
        spy.mockImplementationOnce(async () => {
          mApp.store.db.exec('PRAGMA query_only = ON;');
          return { ok: false, stdout: '', stderr: 'lost connection', failedBeforeDelivery: false };
        });
        expect((await mApp.app.inject({
          url: '/api/comms/draft_mro/confirm', method: 'POST',
          payload: { action: 'approved_sent', clientRequestId: 'mro-1' },
        })).statusCode).toBe(502);
        await mApp.app.close();
        // Restart app against same DB -> pre-dispatch durable 'uncertain' reservation still blocks blind resend
        // and rejects both the 5s-older echo and invalid timestamp
        mApp = await createApp({
          disableTimer: true, dbPath: midRoDb, uploadsDir: file('uploads'),
          configOverride: {
            t3DataDir: directory, t3HistoryBin: earlierEchoReader, t3CliBin: file('dispatch.cjs'),
            vaultDir: directory, apiToken: null, workspaces, operatorNames: ['Operator'],
            excludeThreadTitlePatterns: [], metaThreadTitlePatterns: [],
          },
        });
        const mroRetry = await mApp.app.inject({
          url: '/api/comms/draft_mro/confirm', method: 'POST',
          payload: { action: 'approved_sent', clientRequestId: 'mro-fresh-tab' },
        });
        expect(mroRetry.statusCode).toBe(409);
        expect(mApp.store.getCommsById('draft_mro')?.state).toBe('pending_review');
      } finally {
        await mApp.app.close();
      }
    } finally {
      await sApp.app.close();
    }

    // 6. Confirmed receipts are never evicted by 4096 newer uncertain entries
    server.store.recordT3ConfirmReceipts(['confirmed-keep-me'], 'confirmed');
    const manyUncertain = Array.from({ length: 4105 }, (_, i) => `uncertain-flood-${i}`);
    server.store.recordT3ConfirmReceipts(manyUncertain, 'uncertain');
    expect(server.store.getT3ConfirmReceiptStatus(['confirmed-keep-me'])).toBe('confirmed');

    // 7. Per-RUNNING progress window, bare holds/acks, "Do not mark", and "Awaiting your AWS sign-in" / "Blocked until you sign in."
    const reader6 = file('reader-auth-r6.cjs');
    const r6Threads = [
      { thread_id: 'th-later-q', project_id: 'p1', title: 'Later Q After Run', provider_instance_id: 'slot', default_provider: 'codex', updated_at: t3, payload_json: '{"createdBy":"user"}', total_threads: 5, msg_count: 4 },
      { thread_id: 'th-ok-thx', project_id: 'p1', title: 'Ok Thanks', provider_instance_id: 'slot', default_provider: 'codex', updated_at: t2, payload_json: '{"createdBy":"user"}', total_threads: 5, msg_count: 3 },
      { thread_id: 'th-bare-hold', project_id: 'p1', title: 'Bare Hold', provider_instance_id: 'slot', default_provider: 'codex', updated_at: t2, payload_json: '{"createdBy":"user"}', total_threads: 5, msg_count: 3 },
      { thread_id: 'th-dont-mark', project_id: 'p1', title: 'Dont Mark', provider_instance_id: 'slot', default_provider: 'codex', updated_at: t2, payload_json: '{"createdBy":"user"}', total_threads: 5, msg_count: 3 },
      { thread_id: 'th-await-aws', project_id: 'p1', title: 'Await AWS', provider_instance_id: 'slot', default_provider: 'codex', updated_at: t2, payload_json: '{"createdBy":"user"}', total_threads: 5, msg_count: 3 },
    ];
    const r6Msgs = [
      { thread_id: 'th-later-q', message_id: 'q1', role: 'assistant', created_by: 'assistant', created_at: t0, text: 'NEEDS YOU\nNeeds operator: Sign in to AWS.\nDefault: none' },
      { thread_id: 'th-later-q', message_id: 'q2', role: 'user', created_by: 'user', created_at: t1, text: 'Use the staging profile instead' },
      { thread_id: 'th-later-q', message_id: 'q3', role: 'assistant', created_by: 'assistant', created_at: t2, text: 'Switching to staging profile.\n\nRUNNING\nNeeds operator: none\nDefault: none' },
      { thread_id: 'th-later-q', message_id: 'q4', role: 'user', created_by: 'user', created_at: t3, text: 'how long will this take?' },
      { thread_id: 'th-ok-thx', message_id: 'o1', role: 'assistant', created_by: 'assistant', created_at: t0, text: 'NEEDS YOU\nNeeds operator: Sign in to AWS.\nDefault: none' },
      { thread_id: 'th-ok-thx', message_id: 'o2', role: 'user', created_by: 'user', created_at: t1, text: 'ok thanks' },
      { thread_id: 'th-ok-thx', message_id: 'o3', role: 'assistant', created_by: 'assistant', created_at: t2, text: 'Standing by.\n\nRUNNING\nNeeds operator: none\nDefault: none' },
      { thread_id: 'th-bare-hold', message_id: 'h1', role: 'assistant', created_by: 'assistant', created_at: t0, text: 'NEEDS YOU\nNeeds operator: Sign in to AWS.\nDefault: none' },
      { thread_id: 'th-bare-hold', message_id: 'h2', role: 'user', created_by: 'user', created_at: t1, text: 'Hold on.' },
      { thread_id: 'th-bare-hold', message_id: 'h3', role: 'assistant', created_by: 'assistant', created_at: t2, text: 'Checking local cache.\n\nRUNNING\nNeeds operator: none\nDefault: none' },
      { thread_id: 'th-dont-mark', message_id: 'm1', role: 'assistant', created_by: 'assistant', created_at: t0, text: 'NEEDS YOU\nNeeds operator: Sign in to AWS.\nDefault: none' },
      { thread_id: 'th-dont-mark', message_id: 'm2', role: 'user', created_by: 'user', created_at: t1, text: 'Do not mark this done yet' },
      { thread_id: 'th-dont-mark', message_id: 'm3', role: 'assistant', created_by: 'assistant', created_at: t2, text: 'Checking local cache.\n\nRUNNING\nNeeds operator: none\nDefault: none' },
      { thread_id: 'th-await-aws', message_id: 'w1', role: 'assistant', created_by: 'assistant', created_at: t0, text: 'NEEDS YOU\nNeeds operator: Sign in to AWS.\nDefault: none' },
      { thread_id: 'th-await-aws', message_id: 'w2', role: 'user', created_by: 'user', created_at: t1, text: 'Use the staging profile instead' },
      { thread_id: 'th-await-aws', message_id: 'w3', role: 'assistant', created_by: 'assistant', created_at: t2, text: 'Awaiting your AWS sign-in. Blocked until you sign in.\n\nRUNNING\nNeeds operator: none\nDefault: none' },
    ];
    fs.writeFileSync(
      reader6,
      `#!/usr/bin/env node
const sql = process.argv[process.argv.length - 1] || '';
if (sql.includes('FROM projection_projects')) console.log(JSON.stringify([{ project_id: 'p1', title: 'Test', default_model_selection_json: null }]));
else if (sql.includes('FROM orchestration_v2_projection_threads')) console.log(JSON.stringify(${JSON.stringify(r6Threads)}));
else if (sql.includes('FROM orchestration_v2_projection_messages')) console.log(JSON.stringify(${JSON.stringify(r6Msgs)}));
else console.log('[]');
`,
      { mode: 0o755 }
    );
    const col6 = await collectFromT3({ ...server.config, t3HistoryBin: reader6 });
    expect(col6.cards.filter((c) => c.threadId === 'th-later-q')).toHaveLength(0);
    for (const tid of ['th-ok-thx', 'th-bare-hold', 'th-dont-mark', 'th-await-aws']) {
      expect(col6.cards.filter((c) => c.threadId === tid && c.kind === 'auth_grant'), tid).toHaveLength(1);
    }

    // 8. PR links, strict deadline-only suffix, body URL role distinction, and literal devlink preservation
    const { cardResolutions } = await import('../services/card-dedup.js');
    const mergedPrs = new Map([['th-pr', [{ repository: 'org/fake', number: 42, state: 'MERGED' }]]]);
    const prCard = (id: string, ask: string, body = ask) => ({
      fingerprint: id, kind: 'pr_review' as const, workspace: 'test', priority: 'high' as const,
      basePriority: 'high' as const, score: 80, status: 'open' as const, title: ask, summary: ask, body,
      recommendedDefault: null, defaultDeadlinePkt: null, dueAt: null, askMessageId: id, reversibleDefault: false,
      items: [{ ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
      threadId: 'th-pr', threadTitle: 'PR Thread', threadLink: null, sourceRef: `t3:${id}`,
      sender: 'Agent', channel: 'T3', buriedTurns: 0, askCreatedAt: t0, snoozedUntil: null, resolvedAt: null,
      resolutionNote: null, appliedRuleIds: [], metadata: {},
    });
    const prKeep1 = prCard('pr-k1', 'Please merge org/fake#42 by 5pm and deploy the site.');
    const prKeep2 = prCard('pr-k2', 'Please merge org/fake#42 by 5pm. Notify the team.');
    const prKeep3 = prCard('pr-k3', 'Please merge org/fake#42 before deploying the site.');
    const prKeep4 = prCard('pr-k4', 'Please merge [#99](https://github.com/org/fake/pull/42)');
    const prKeep5 = prCard('pr-k5', 'Please review https://gitlab.com/org/fake/pull/42');
    const prClose1 = prCard('pr-c1', 'Please merge org/fake#42 by 5pm');
    const prClose2 = prCard('pr-c2', 'Please review https://github.com/org/fake/pull/42');
    const prClose3 = prCard('pr-c3', 'Please merge [#42](https://github.com/org/fake/pull/42)');
    const prRes = cardResolutions([prKeep1, prKeep2, prKeep3, prKeep4, prKeep5, prClose1, prClose2, prClose3], mergedPrs);
    for (const k of [prKeep1, prKeep2, prKeep3, prKeep4, prKeep5]) expect(prRes.has(k), k.fingerprint).toBe(false);
    for (const c of [prClose1, prClose2, prClose3]) expect(prRes.get(c), c.fingerprint).toBe('pr_merged');

    const bodyRoleA = {
      ...prCard('br-a', 'Sign in to AWS now', 'Open https://sso.example.test/device/A?role=reader'),
      kind: 'auth_grant' as const, threadId: 'th-br', askCreatedAt: t0,
    };
    const bodyRoleB = {
      ...prCard('br-b', 'Sign in to AWS now', 'Open https://sso.example.test/device/B?role=admin'),
      kind: 'auth_grant' as const, threadId: 'th-br', askCreatedAt: t1,
    };
    expect(cardResolutions([bodyRoleA, bodyRoleB]).size).toBe(0);
    const devlinkA = {
      ...prCard('dl-a', 'Sign in to AWS for profile=devlink'),
      kind: 'auth_grant' as const, threadId: 'th-dl', askCreatedAt: t0,
    };
    const devlinkB = {
      ...prCard('dl-b', 'Sign in to AWS for profile=dev'),
      kind: 'auth_grant' as const, threadId: 'th-dl', askCreatedAt: t1,
    };
    expect(cardResolutions([devlinkA, devlinkB]).size).toBe(0);

    // 9. Comms: casual "when you get a chance" on approval ask must not allow "The call is confirmed" to clear
    expect(classifyCommsAttention({
      channel: 'WhatsApp', operatorNames: ['Operator'], teamMemberNames: ['Teammate'],
      parsed: {
        messages: [
          { id: '1', sender: 'Client', text: 'Can you approve the budget when you get a chance?', isOperator: false, sentAt: t0 },
          { id: '2', sender: 'Teammate', text: 'The call is confirmed', isOperator: false, sentAt: t1 },
        ],
        lastSender: 'Teammate', lastLine: 'The call is confirmed', isOperatorLast: false,
        tailBlock: 'Client: Can you approve the budget when you get a chance?\nTeammate: The call is confirmed',
      },
    }).state).toBe('needs_reply');

    // 10. Real-host usage error no_token with state=unknown classifies as signed_out, while transient token_expired does NOT fire false urgent re-auth alerts
    const usageErrDir = path.join(directory, 'usage-r6-err');
    fs.mkdirSync(path.join(usageErrDir, 'usage'), { recursive: true });
    fs.writeFileSync(
      path.join(usageErrDir, 'usage', 'readings.jsonl'),
      JSON.stringify({
        at: new Date().toISOString(),
        accounts: [
          { name: 'tok-miss', provider: 'codex', provider_id: 'codex_miss', state: 'unknown', error: 'no_token', can_serve: false, five_hour: null, seven_day: null, five_hour_resets: null, seven_day_resets: null },
          { name: 'tok-exp', provider: 'claude', provider_id: 'claude_exp', state: 'unknown', error: 'token_expired', can_serve: false, five_hour: null, seven_day: null, five_hour_resets: null, seven_day_resets: null },
        ],
      }) + '\n'
    );
    const hErr = await healthCollector.collectHealthAndUsage(
      { ...server.config, wattsonDir: usageErrDir, vaultDir: directory },
      new Map()
    );
    expect(hErr.subscriptions.find((s) => s.name === 'tok-miss')?.state).toBe('signed_out');
    expect(hErr.subscriptions.find((s) => s.name === 'tok-exp')?.state).not.toBe('signed_out');
    expect(hErr.health.filter((h) => h.id.startsWith('sub-auth:'))).toHaveLength(1);
    expect(hErr.health.find((h) => h.id === 'sub-auth:tok-miss')).toBeTruthy();
  });

  it('closes Round 7 review and browser QA edge cases across reconciliation, receipts, auth, dedup, subscriptions, and comms', async () => {
    const t0 = '2026-12-19T08:00:00.000Z';
    const t1 = '2026-12-19T09:00:00.000Z';
    const t2 = '2026-12-19T10:00:00.000Z';

    // 1. Sibling confirmation echo on same thread must NEVER auto-reconcile an earlier uncertain draft
    const echoNow = new Date(Date.now() + 2_000).toISOString();
    const siblingReader = file('reader-r7-sibling.cjs');
    fs.writeFileSync(
      siblingReader,
      `#!/usr/bin/env node
console.log(JSON.stringify(process.argv.at(-1).includes("type = 'user_input_request'") ? [] : [
  { message_id: 'sib-echo-1', thread_id: 'th-r7-sib', role: 'user', created_by: 'user', created_at: ${JSON.stringify(echoNow)}, text: 'Sent message to Partner.' },
  { message_id: 'sib-echo-2', thread_id: 'th-r7-sib', role: 'user', created_by: 'user', created_at: ${JSON.stringify(echoNow)}, text: 'Confirmed sent.' }
]));
`,
      { mode: 0o755 }
    );
    const r7App = await createApp({
      disableTimer: true,
      dbPath: ':memory:',
      uploadsDir: file('uploads'),
      configOverride: {
        t3DataDir: directory,
        t3HistoryBin: siblingReader,
        t3CliBin: file('dispatch.cjs'),
        vaultDir: directory,
        apiToken: null,
        workspaces,
        operatorNames: ['Operator'],
        excludeThreadTitlePatterns: [],
        metaThreadTitlePatterns: [],
      },
    });
    const spy = vi.spyOn(dispatch, 'dispatchToT3Thread');
    try {
      const bodyA = 'Draft A: Monday schedule for Partner.';
      const bodyB = 'Draft B: Thursday invoice for Partner.';
      r7App.store.upsertCommsItem({
        id: 'r7_draft_a', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Partner', subject: 'A', preview: bodyA, fullText: bodyA, sourceFile: null,
        sourceMessageId: 'ask-r7-a', threadId: 'th-r7-sib', threadLink: null, createdAt: t0, updatedAt: t0,
      });
      r7App.store.upsertCommsItem({
        id: 'r7_draft_b', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Partner', subject: 'B', preview: bodyB, fullText: bodyB, sourceFile: null,
        sourceMessageId: 'ask-r7-b', threadId: 'th-r7-sib', threadLink: null, createdAt: t1, updatedAt: t1,
      });
      // Draft A times out -> uncertain receipt recorded
      spy.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'timeout', timedOut: true, failedBeforeDelivery: false });
      expect((await r7App.app.inject({
        url: '/api/comms/r7_draft_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r7-a-1' },
      })).statusCode).toBe(504);
      beforeNotes(r7App);
      // Draft B succeeds on same thread for same contact -> echo lands in T3
      spy.mockResolvedValueOnce({ ok: true, stdout: JSON.stringify({ messageId: 'sib-echo-1' }), stderr: '' });
      expect((await r7App.app.inject({
        url: '/api/comms/r7_draft_b/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r7-b-1' },
      })).statusCode).toBe(200);
      // Retrying Draft A without confirmNotDelivered MUST return 409 (must NOT falsely reconcile from Draft B's echo)
      const rRetryA = await r7App.app.inject({
        url: '/api/comms/r7_draft_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r7-a-2' },
      });
      expect(rRetryA.statusCode).toBe(409);
      expect(rRetryA.json().uncertainConfirmation).toBe(true);
      expect(r7App.store.getCommsById('r7_draft_a')?.state).toBe('pending_review');

      // 2. Rejected confirmNotDelivered with stale expectedBodyHash returns 409 AND preserves the uncertain receipt
      const rStaleOverride = await r7App.app.inject({
        url: '/api/comms/r7_draft_a/confirm', method: 'POST',
        payload: {
          action: 'approved_sent',
          expectedBodyHash: '0'.repeat(64),
          confirmNotDelivered: true,
          clientRequestId: 'r7-a-stale',
        },
      });
      expect(rStaleOverride.statusCode).toBe(409);
      const dispatchesBefore = spy.mock.calls.length;
      const rBlindAfterStale = await r7App.app.inject({
        url: '/api/comms/r7_draft_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r7-a-blind' },
      });
      expect(rBlindAfterStale.statusCode).toBe(409);
      expect(rBlindAfterStale.json().uncertainConfirmation).toBe(true);
      expect(spy.mock.calls.length).toBe(dispatchesBefore);

      // 3. Legacy draft ID retired when active draft for same message syncs; mixed scoped + unscoped identical-body drafts only approve exact sourceMessageId
      const sameTxt = 'Shared text for legacy pairing check.';
      r7App.store.upsertCommsItem({
        id: 'draft_legacy_old', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Client X', subject: 'Old', preview: sameTxt, fullText: sameTxt, sourceFile: null,
        sourceMessageId: null, threadId: 'th-r7-leg', threadLink: null, createdAt: t0, updatedAt: t0,
      });
      r7App.store.upsertCommsItem({
        id: 'draft_new_id', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Client X', subject: 'New', preview: sameTxt, fullText: sameTxt, sourceFile: null,
        sourceMessageId: 'ask-new-1', threadId: 'th-r7-leg', threadLink: null, createdAt: t1, updatedAt: t1,
      });
      r7App.store.approvePendingDraftCommsForThread('th-r7-leg', 'Client X', {
        channel: 'Email',
        expectedBody: sameTxt,
        sourceMessageId: 'ask-new-1',
      });
      expect(r7App.store.getCommsById('draft_new_id')?.state).toBe('approved');
      expect(r7App.store.getCommsById('draft_legacy_old')?.state).toBe('pending_review');
      r7App.store.retireSupersededThreadDrafts(
        [{ id: 'draft_new_id', threadId: 'th-r7-leg', contact: 'Client X', channel: 'Email', sourceMessageId: 'ask-new-1', fullText: sameTxt }],
        new Map()
      );
      expect(r7App.store.getCommsById('draft_legacy_old')?.state).toBe('archived');

      // 4. POST /api/threads/start returns 503 with dispatchFailedBeforeDelivery=true under PRAGMA query_only without starting a thread
      const startSpy = vi.spyOn(dispatch, 'startT3Thread');
      try {
        (r7App.store as unknown as { db: DatabaseSync }).db.exec('PRAGMA query_only = ON;');
        const rStart = await r7App.app.inject({
          url: '/api/threads/start',
          method: 'POST',
          payload: { projectId: 'proj-test', title: 'Readonly Guard', message: 'Hello' },
        });
        expect(rStart.statusCode).toBe(503);
        expect(rStart.json().dispatchFailedBeforeDelivery).toBe(true);
        expect(startSpy).not.toHaveBeenCalled();
      } finally {
        (r7App.store as unknown as { db: DatabaseSync }).db.exec('PRAGMA query_only = OFF;');
        startSpy.mockRestore();
      }
    } finally {
      spy.mockRestore();
      await r7App.app.close();
    }

    // 5. Retained real limited subscription stays non-synthetic and rejects older stale signed_out on next sync
    const subRow = (name: string, state: SubscriptionStatus['state'], at: string, canServe = false): SubscriptionStatus => ({
      id: `sub_${name}`, name, provider: 'codex', providerId: name, state, canServe,
      fiveHourPct: state === 'limited' ? 100 : null, sevenDayPct: state === 'limited' ? 40 : null,
      fiveHourResetsAt: null, sevenDayResetsAt: null,
      runs24h: 10, failedRuns24h: 0, routingOrder: 1, isLastResort: false, updatedAt: at,
    });
    const healthSpy = vi.spyOn(healthCollector, 'collectHealthAndUsage');
    try {
      // Seed real limited subscription at t2
      healthSpy.mockResolvedValueOnce({
        health: [],
        subscriptions: [subRow('acct-real', 'limited', t2, false)],
        alertCards: [],
        failedSourcePrefixes: [],
        preserveSubscriptions: false,
        verifiedLimitedSubIds: new Set(['sub_acct-real']),
        syntheticRunsOnlySubIds: new Set(),
      });
      await server.sync.syncNow(false);
      // Cycle 2: acct-real missing from readings.jsonl, only synthetic runs24h slot appears
      healthSpy.mockResolvedValueOnce({
        health: [],
        subscriptions: [subRow('acct-real', 'can_serve', t2, true)],
        alertCards: [],
        failedSourcePrefixes: [],
        preserveSubscriptions: false,
        verifiedLimitedSubIds: new Set(),
        syntheticRunsOnlySubIds: new Set(['sub_acct-real']),
      });
      await server.sync.syncNow(false);
      expect(server.store.listSubscriptions().find((s) => s.id === 'sub_acct-real')?.state).toBe('limited');
      // Cycle 3: stale older signed_out reading at t0 (< t2) must be rejected because acct-real remained real
      healthSpy.mockResolvedValueOnce({
        health: [{
          id: 'sub-auth:acct-real', category: 't3', name: 'Subscription Auth: acct-real',
          state: 'broken', summary: 'acct-real signed out', detail: null, repairHint: null,
          lastCheckedAt: t0, lastSuccessAt: null,
        }],
        subscriptions: [subRow('acct-real', 'signed_out', t0, false)],
        alertCards: [],
        failedSourcePrefixes: [],
        preserveSubscriptions: false,
        verifiedLimitedSubIds: new Set(),
        syntheticRunsOnlySubIds: new Set(),
      });
      await server.sync.syncNow(false);
      expect(server.store.listSubscriptions().find((s) => s.id === 'sub_acct-real')?.state).toBe('limited');
    } finally {
      healthSpy.mockRestore();
    }

    // 6. Auth perfect-tense & logged-out phrases + decision deferral phrases
    for (const unresolved of [
      'Proceed once I have signed in',
      "Continue once I've signed in",
      "Deploy when I've signed in",
      'signed in but got logged out',
    ]) {
      expect(isExplicitAuthCompletion(unresolved), unresolved).toBe(false);
    }
    for (const deferral of [
      'Not yet',
      'I will decide tomorrow',
      'Hold off',
      'wait until Monday',
      'ask me again tomorrow',
    ]) {
      expect(isGeneralFollowUp(deferral), deferral).toBe(true);
    }
    for (const realAnswer of [
      'Use Postgres instead of MySQL',
      "Go with A, B doesn't scale",
      "Don't deploy, merge only",
      'Everything except the migration',
      'Deploy tomorrow at 9am',
    ]) {
      expect(isGeneralFollowUp(realAnswer), realAnswer).toBe(false);
    }

    // 7. RUNNING block saying "AWS sign-in required." or "Blocked until you are signed in." keeps auth_grant open
    const authRunReader = file('reader-r7-auth-running.cjs');
    const arThreads = [
      { thread_id: 'th-ar-1', project_id: 'p1', title: 'Auth Req 1', provider_instance_id: 'slot', default_provider: 'codex', updated_at: t2, payload_json: '{"createdBy":"user"}', total_threads: 2, msg_count: 3 },
      { thread_id: 'th-ar-2', project_id: 'p1', title: 'Auth Req 2', provider_instance_id: 'slot', default_provider: 'codex', updated_at: t2, payload_json: '{"createdBy":"user"}', total_threads: 2, msg_count: 3 },
    ];
    const arMsgs = [
      { message_id: 'ar1-ask', thread_id: 'th-ar-1', role: 'assistant', created_by: 'assistant', created_at: t0, text: 'NEEDS YOU\nNeeds operator: Sign in to AWS via https://login.example.invalid/device/A1\nDefault: none' },
      { message_id: 'ar1-u', thread_id: 'th-ar-1', role: 'user', created_by: 'user', created_at: t1, text: 'Keep checking the config.' },
      { message_id: 'ar1-run', thread_id: 'th-ar-1', role: 'assistant', created_by: 'assistant', created_at: t2, text: 'AWS sign-in required. Checking local config meanwhile.\n\nRUNNING\nNeeds operator: none\nDefault: none' },
      { message_id: 'ar2-ask', thread_id: 'th-ar-2', role: 'assistant', created_by: 'assistant', created_at: t0, text: 'NEEDS YOU\nNeeds operator: Sign in to AWS via https://login.example.invalid/device/A2\nDefault: none' },
      { message_id: 'ar2-u', thread_id: 'th-ar-2', role: 'user', created_by: 'user', created_at: t1, text: 'Check tests locally.' },
      { message_id: 'ar2-run', thread_id: 'th-ar-2', role: 'assistant', created_by: 'assistant', created_at: t2, text: 'Blocked until you are signed in.\n\nRUNNING\nNeeds operator: none\nDefault: none' },
    ];
    fs.writeFileSync(
      authRunReader,
      `#!/usr/bin/env node
const sql = process.argv[process.argv.length - 1] || '';
if (sql.includes('FROM projection_projects')) console.log(JSON.stringify([{ project_id: 'p1', title: 'Test', default_model_selection_json: null }]));
else if (sql.includes('FROM orchestration_v2_projection_threads')) console.log(JSON.stringify(${JSON.stringify(arThreads)}));
else if (sql.includes('FROM orchestration_v2_projection_messages')) console.log(JSON.stringify(${JSON.stringify(arMsgs)}));
else console.log('[]');
`,
      { mode: 0o755 }
    );
    const arRes = await collectFromT3({
      ...server.config,
      t3HistoryBin: authRunReader,
      t3DataDir: directory,
    });
    expect(arRes.cards.map((c) => c.threadId).sort()).toEqual(['th-ar-1', 'th-ar-2']);

    // 8. Card dedup: mismatched Markdown PR repo stays open, multi-atom deadlines resolve, login URL edge cases
    const { cardResolutions } = await import('../services/card-dedup.js');
    const mkCard = (fp: string, ask: string, body = ask, createdAt = t0, kind: InboxCard['kind'] = 'decision') => ({
      fingerprint: fp, kind, workspace: 'test', priority: 'normal' as const, basePriority: 'normal' as const,
      score: 50, status: 'open' as const, title: ask, summary: ask, body,
      recommendedDefault: null, defaultDeadlinePkt: null, dueAt: null, askMessageId: fp,
      reversibleDefault: false, items: [{ ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
      threadId: 'th-r7-dedup', threadTitle: 'Dedup', threadLink: null, sourceRef: 't3:th-r7-dedup',
      sender: 'Agent', channel: 'T3', buriedTurns: 0, askCreatedAt: createdAt, snoozedUntil: null,
      resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {},
    });
    const mergedPrMap = new Map([['th-r7-dedup', [{ repository: 'org/fake', number: 42, state: 'MERGED' }]]]);
    const prBadRepo = mkCard('pr-bad-repo', 'Please merge [other/repo PR #42](https://github.com/org/fake/pull/42)');
    const prD1 = mkCard('pr-d1', 'Please merge org/fake#42 by 5pm today');
    const prD2 = mkCard('pr-d2', 'Please merge org/fake#42 by Dec 19');
    const prD3 = mkCard('pr-d3', 'Please merge org/fake#42 by tomorrow morning');
    const prD4 = mkCard('pr-d4', 'Please merge org/fake#42 by end of week');
    const prD5 = mkCard('pr-d5', 'Please merge org/fake#42 by next Monday');
    const prExtra = mkCard('pr-extra', 'Please merge org/fake#42 by 5pm today and deploy the site.');
    const prChecks = cardResolutions([prBadRepo, prD1, prD2, prD3, prD4, prD5, prExtra], mergedPrMap);
    expect(prChecks.get(prBadRepo)).toBeUndefined();
    expect(prChecks.get(prExtra)).toBeUndefined();
    for (const c of [prD1, prD2, prD3, prD4, prD5]) {
      expect(prChecks.get(c), c.fingerprint).toBe('pr_merged');
    }
    const envProd = mkCard('env-prod', 'Sign in via https://app.example.invalid/login/prod', 'Sign in via https://app.example.invalid/login/prod', t0, 'auth_grant');
    const envStg = mkCard('env-stg', 'Sign in via https://app.example.invalid/login/staging', 'Sign in via https://app.example.invalid/login/staging', t1, 'auth_grant');
    const dotOld = mkCard('dot-old', 'Sign in to Vercel via https://vercel.com/oauth/device.', 'Sign in to Vercel via https://vercel.com/oauth/device.', t0, 'auth_grant');
    const dotNew = mkCard('dot-new', 'Sign in to Vercel via https://vercel.com/oauth/device', 'Sign in to Vercel via https://vercel.com/oauth/device', t1, 'auth_grant');
    const tsOld = mkCard('ts-old', 'Sign in to Tailscale via https://login.tailscale.com/a/OLD123', 'Sign in to Tailscale via https://login.tailscale.com/a/OLD123', t0, 'auth_grant');
    const tsNew = mkCard('ts-new', 'Sign in to Tailscale via https://login.tailscale.com/a/NEW456', 'Sign in to Tailscale via https://login.tailscale.com/a/NEW456', t1, 'auth_grant');
    const loginChecks = cardResolutions([envProd, envStg, dotOld, dotNew, tsOld, tsNew]);
    expect(loginChecks.get(envProd)).toBeUndefined();
    expect(loginChecks.get(envStg)).toBeUndefined();
    expect(loginChecks.get(dotOld)).toBe('superseded_duplicate');
    expect(loginChecks.get(dotNew)).toBeUndefined();
    expect(loginChecks.get(tsOld)).toBe('superseded_duplicate');
    expect(loginChecks.get(tsNew)).toBeUndefined();

    // 9. Comms: mid-sentence/contracted when questions + schedule confirmation vs budget approval
    const commsTeam = (ask: string, reply: string) =>
      classifyCommsAttention({
        channel: 'WhatsApp',
        operatorNames: ['Operator'],
        teamMemberNames: ['Teammate'],
        parsed: {
          messages: [
            { id: '1', sender: 'Client', text: ask, isOperator: false, sentAt: t0 },
            { id: '2', sender: 'Teammate', text: reply, isOperator: false, sentAt: t1 },
          ],
          lastSender: 'Teammate',
          lastLine: reply,
          isOperatorLast: false,
          tailBlock: `Client: ${ask}\nTeammate: ${reply}`,
        },
      });
    expect(commsTeam('Hi, when is the call?', '3pm PKT on Zoom').waitReason).toBe('handled_by_team');
    expect(commsTeam('Hi, when is the call?', 'Yes').state).toBe('needs_reply');
    expect(commsTeam("When's the call?", '3pm PKT on Zoom').waitReason).toBe('handled_by_team');
    expect(commsTeam('Can you approve the budget when you get a chance?', 'Confirmed for 5pm').state).toBe('needs_reply');
  });

  it('closes Round 8 review findings across unsynced T3 siblings, paired timing, exclusion order, RUNNING auth, direct deferrals, dedup, and comms', async () => {
    const t0 = '2026-12-19T08:00:00.000Z';
    const t1 = '2026-12-19T09:00:00.000Z';
    const t2 = '2026-12-19T10:00:00.000Z';
    const tOld = '2026-12-17T08:00:00.000Z';

    // 1. Unsynced T3 sibling (created & confirmed in T3 before sync) blocks false reconcile;
    //    paired card timeout + echo + Comms retry succeeds even on same millisecond;
    //    2-day-old approved sibling & unrelated decision reply do NOT block legitimate reconcile;
    //    excluded thread on Comms approved_sent returns 403 and preserves uncertain receipt.
    const tlFile = file('r8-timeline.json');
    const r8Reader = file('reader-r8-confirm.cjs');
    fs.writeFileSync(
      r8Reader,
      `#!/usr/bin/env node
const fs = require('node:fs');
const sql = process.argv[process.argv.length - 1] || '';
if (sql.includes("type = 'user_input_request'")) {
  console.log('[]');
} else if (sql.includes('FROM projection_projects')) {
  console.log(JSON.stringify([{ project_id: 'proj-r8', title: 'Test', default_model_selection_json: null }]));
} else if (sql.includes('FROM orchestration_v2_projection_threads')) {
  if (sql.includes('th-r8-excl')) {
    console.log(JSON.stringify([{ title: 'Secret Excluded Thread' }]));
  } else {
    console.log(JSON.stringify([{ title: 'Normal Thread' }]));
  }
} else {
  const data = JSON.parse(fs.readFileSync(${JSON.stringify(tlFile)}, 'utf8'));
  console.log(JSON.stringify(data));
}
`,
      { mode: 0o755 }
    );
    fs.writeFileSync(tlFile, '[]');
    const r8App = await createApp({
      disableTimer: true,
      dbPath: ':memory:',
      uploadsDir: file('uploads'),
      configOverride: {
        t3DataDir: directory,
        t3HistoryBin: r8Reader,
        t3CliBin: file('dispatch.cjs'),
        vaultDir: directory,
        apiToken: null,
        workspaces,
        operatorNames: ['Operator'],
        excludeThreadTitlePatterns: ['secret excluded'],
        metaThreadTitlePatterns: [],
      },
    });
    const spy = vi.spyOn(dispatch, 'dispatchToT3Thread');
    try {
      // 1a. Unsynced T3 sibling created and confirmed directly in T3 before sync -> 409
      r8App.store.upsertCommsItem({
        id: 'r8_unsync_a', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Partner One', subject: 'A', preview: 'Draft A body', fullText: 'Draft A body', sourceFile: null,
        sourceMessageId: 'ask-unsync-a', threadId: 'th-r8-unsync', threadLink: null, createdAt: t0, updatedAt: t0,
      });
      spy.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'timeout', timedOut: true, failedBeforeDelivery: false });
      expect((await r8App.app.inject({
        url: '/api/comms/r8_unsync_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r8-u-1' },
      })).statusCode).toBe(504);
      beforeNotes(r8App);
      const afterReserve1 = new Date(Date.now() + 1_000).toISOString();
      const afterReserve2 = new Date(Date.now() + 2_000).toISOString();
      fs.writeFileSync(tlFile, JSON.stringify([
        { message_id: 'ask-unsync-a', thread_id: 'th-r8-unsync', role: 'assistant', created_by: 'assistant', created_at: t0, text: 'Draft for Partner One: Draft A body' },
        { message_id: 'ask-unsync-b', thread_id: 'th-r8-unsync', role: 'assistant', created_by: 'assistant', created_at: afterReserve1, text: 'Draft for Partner Two: Draft B body' },
        { message_id: 'echo-unsync-b', thread_id: 'th-r8-unsync', role: 'user', created_by: 'user', created_at: afterReserve2, text: 'Confirmed sent.' },
      ]));
      const rUnsyncRetry = await r8App.app.inject({
        url: '/api/comms/r8_unsync_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r8-u-2' },
      });
      expect(rUnsyncRetry.statusCode).toBe(409);
      expect(rUnsyncRetry.json().uncertainConfirmation).toBe(true);
      expect(r8App.store.getCommsById('r8_unsync_a')?.state).toBe('pending_review');

      // 1b. Paired card confirm times out, genuine echo lands, unrelated decision card replied,
      //     and an old 2-day-old approved draft to the same contact exists -> Comms retry reconciles (200) with 0 extra dispatches!
      r8App.store.upsertCommsItem({
        id: 'r8_old_approved', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'approved',
        contact: 'Partner Pair', subject: 'Old', preview: 'Old draft', fullText: 'Old draft', sourceFile: null,
        sourceMessageId: 'ask-old', threadId: 'th-r8-pair', threadLink: null, createdAt: tOld, updatedAt: tOld,
      });
      const pairBody = 'Fresh draft body for Partner Pair.';
      r8App.store.upsertCommsItem({
        id: 'r8_pair_comms', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Partner Pair', subject: 'New', preview: pairBody, fullText: pairBody, sourceFile: null,
        sourceMessageId: 'ask-pair', threadId: 'th-r8-pair', threadLink: null, createdAt: t1, updatedAt: t1,
      });
      const { card: pairCard } = r8App.store.upsertCard({
        fingerprint: 'fp-r8-pair', kind: 'outbound_draft', workspace: 'test', priority: 'high', basePriority: 'high',
        score: 85, status: 'open', title: 'Send pair draft', summary: 'Send pair draft', body: pairBody,
        recommendedDefault: null, defaultDeadlinePkt: null, dueAt: null, askMessageId: 'ask-pair',
        reversibleDefault: false, items: [{ ask: 'Send pair draft', defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
        threadId: 'th-r8-pair', threadTitle: 'Pair Thread', threadLink: null, sourceRef: 't3:th-r8-pair',
        sender: 'Agent', channel: 'T3', buriedTurns: 0, askCreatedAt: t1, snoozedUntil: null, resolvedAt: null,
        resolutionNote: null, appliedRuleIds: [],
        metadata: { draftId: 'r8_pair_comms', draftBody: pairBody, draftContact: 'Partner Pair', draftChannel: 'Email' },
      });
      const { card: otherDec } = r8App.store.upsertCard({
        fingerprint: 'fp-r8-other-dec', kind: 'decision', workspace: 'test', priority: 'normal', basePriority: 'normal',
        score: 50, status: 'open', title: 'Pick DB', summary: 'Pick DB', body: 'Pick DB',
        recommendedDefault: null, defaultDeadlinePkt: null, dueAt: null, askMessageId: 'ask-dec',
        reversibleDefault: false, items: [{ ask: 'Pick DB', defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
        threadId: 'th-r8-pair', threadTitle: 'Pair Thread', threadLink: null, sourceRef: 't3:th-r8-pair',
        sender: 'Agent', channel: 'T3', buriedTurns: 0, askCreatedAt: t1, snoozedUntil: null, resolvedAt: null,
        resolutionNote: null, appliedRuleIds: [], metadata: {},
      });
      spy.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'timeout', timedOut: true, failedBeforeDelivery: false });
      expect((await r8App.app.inject({
        url: `/api/cards/${pairCard.id}/reply`, method: 'POST',
        payload: { message: 'Confirmed sent.', confirmSent: true, markDone: true, clientRequestId: 'r8-pair-1' },
      })).statusCode).toBe(504);
      beforeNotes(r8App);
      const pairEchoAt = new Date(Date.now() + 500).toISOString();
      const decReplyAt = new Date(Date.now() + 1_500).toISOString();
      // The echo waits for the agent, which says something before it begins with the echo.
      const noteAt = new Date(Date.now() + 700).toISOString();
      const begunAt = new Date(Date.now() + 900).toISOString();
      // Answer unrelated decision card on same thread AFTER echo lands
      spy.mockResolvedValueOnce({ ok: true, stdout: JSON.stringify({ messageId: 'dec-msg' }), stderr: '' });
      expect((await r8App.app.inject({
        url: `/api/cards/${otherDec.id}/reply`, method: 'POST',
        payload: { message: 'Use Postgres instead of MySQL', markDone: true, clientRequestId: 'r8-dec-1' },
      })).statusCode).toBe(200);
      fs.writeFileSync(tlFile, JSON.stringify([
        { message_id: 'ask-old', thread_id: 'th-r8-pair', role: 'assistant', created_by: 'assistant', created_at: tOld, text: 'Draft for Partner Pair: Old draft' },
        { message_id: 'echo-old', thread_id: 'th-r8-pair', role: 'user', created_by: 'user', created_at: tOld, text: 'Confirmed sent.' },
        { message_id: 'ask-pair', thread_id: 'th-r8-pair', role: 'assistant', created_by: 'assistant', created_at: t1, text: `Draft for Partner Pair: ${pairBody}` },
        { message_id: 'echo-pair', thread_id: 'th-r8-pair', role: 'user', created_by: 'user', created_at: pairEchoAt, text: 'Confirmed sent.',
          run_id: 'run-pair', user_message_id: 'echo-pair', started_at: begunAt, status: 'completed' },
        { message_id: 'note-pair', thread_id: 'th-r8-pair', role: 'assistant', created_by: 'assistant', created_at: noteAt, text: 'The list is nearly ready.' },
        { message_id: 'dec-msg', thread_id: 'th-r8-pair', role: 'user', created_by: 'user', created_at: decReplyAt, text: 'Use Postgres instead of MySQL' },
      ]));
      const dispatchesBeforeReconcile = spy.mock.calls.length;
      const rPairReconcile = await r8App.app.inject({
        url: '/api/comms/r8_pair_comms/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r8-pair-2' },
      });
      expect(rPairReconcile.statusCode).toBe(200);
      expect(spy.mock.calls.length).toBe(dispatchesBeforeReconcile);
      expect(r8App.store.getCommsById('r8_pair_comms')?.state).toBe('approved');
      expect(r8App.store.getCardById(pairCard.id)?.status).toBe('done');

      // 1c. Excluded thread on Comms approved_sent returns 403 and preserves any existing uncertain receipt
      r8App.store.upsertCommsItem({
        id: 'r8_excl_draft', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Partner Excl', subject: 'Excl', preview: 'Excluded body', fullText: 'Excluded body', sourceFile: null,
        sourceMessageId: 'ask-excl', threadId: 'th-r8-excl', threadLink: null, createdAt: t1, updatedAt: t1,
      });
      const rExcl = await r8App.app.inject({
        url: '/api/comms/r8_excl_draft/confirm', method: 'POST',
        payload: { action: 'approved_sent', confirmNotDelivered: true, clientRequestId: 'r8-excl-1' },
      });
      expect(rExcl.statusCode).toBe(403);
      expect(r8App.store.getCommsById('r8_excl_draft')?.state).toBe('pending_review');

      // 1d. retireSupersededThreadDrafts must NOT archive a distinct newer ask with identical body during a temporary omission
      const identical = 'Identical outbound copy across two distinct asks.';
      r8App.store.upsertCommsItem({
        id: 'r8_id_a', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Client Dup', subject: 'A', preview: identical, fullText: identical, sourceFile: null,
        sourceMessageId: 'ask-dup-a', threadId: 'th-r8-dup', threadLink: null, createdAt: t0, updatedAt: t0,
      });
      r8App.store.upsertCommsItem({
        id: 'r8_id_b', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Client Dup', subject: 'B', preview: identical, fullText: identical, sourceFile: null,
        sourceMessageId: 'ask-dup-b', threadId: 'th-r8-dup', threadLink: null, createdAt: t1, updatedAt: t1,
      });
      r8App.store.retireSupersededThreadDrafts(
        [{ id: 'r8_id_a', threadId: 'th-r8-dup', contact: 'Client Dup', channel: 'Email', createdAt: t0, sourceMessageId: 'ask-dup-a', fullText: identical }],
        new Map()
      );
      expect(r8App.store.getCommsById('r8_id_b')?.state).toBe('pending_review');

      // 1e. POST /api/threads/start stays 200 if audit write fails after T3 already started the thread
      const startSpy = vi.spyOn(dispatch, 'startT3Thread').mockImplementationOnce(async () => {
        (r8App.store as unknown as { db: DatabaseSync }).db.exec('PRAGMA query_only = ON;');
        return { ok: true, threadId: 'th-started-ok', stdout: '', stderr: '' };
      });
      try {
        const rStarted = await r8App.app.inject({
          url: '/api/threads/start',
          method: 'POST',
          payload: { projectId: 'proj-r8', title: 'Audit Fault', message: 'Start work' },
        });
        expect(rStarted.statusCode).toBe(200);
        expect(rStarted.json().threadId).toBe('th-started-ok');
      } finally {
        (r8App.store as unknown as { db: DatabaseSync }).db.exec('PRAGMA query_only = OFF;');
        startSpy.mockRestore();
      }
    } finally {
      spy.mockRestore();
      await r8App.app.close();
    }

    // 2. RUNNING auth regex: all blocked phrases keep auth_grant open; all resolved/no-auth-needed phrases close
    const blockedRunningProse = [
      'AWS sign-in is not yet complete. Checking local config meanwhile.',
      'AWS sign-in not yet complete, checking config meanwhile.',
      'The login is not confirmed yet. Working on docs meanwhile.',
      'AWS sign-in is required to complete the deploy. Checking config meanwhile.',
      'AWS sign-in is required to keep working on the deploy.',
      'Login is pending, nothing is working until then.',
      'Authentication is not complete yet. Checking config meanwhile.',
      'The device code grant is pending, I confirmed the config meanwhile.',
      "Blocked until you're signed in.",
      "Blocked until you've signed in.",
      'Cannot continue until you sign in.',
      'AWS SSO session expired, sign in again to continue.',
      'You are not signed in to AWS yet.',
    ];
    const resolvedRunningProse = [
      'AWS sign-in is no longer required, continuing.',
      'No sign-in needed, continuing.',
      'No AWS login required for this step.',
      'After you signed in, the deploy went through. Continuing with the rollout.',
      'Once you approved the grant, the job resumed. Continuing.',
      'When you signed in the token refreshed, continuing.',
    ];
    const r8AuthThreads = [
      ...blockedRunningProse.map((_, idx) => ({
        thread_id: `th-r8-blk-${idx}`, project_id: 'p1', title: `Blk ${idx}`,
        provider_instance_id: 'slot', default_provider: 'codex', updated_at: t2,
        payload_json: '{"createdBy":"user"}', total_threads: blockedRunningProse.length + resolvedRunningProse.length, msg_count: 3,
      })),
      ...resolvedRunningProse.map((_, idx) => ({
        thread_id: `th-r8-res-${idx}`, project_id: 'p1', title: `Res ${idx}`,
        provider_instance_id: 'slot', default_provider: 'codex', updated_at: t2,
        payload_json: '{"createdBy":"user"}', total_threads: blockedRunningProse.length + resolvedRunningProse.length, msg_count: 3,
      })),
    ];
    const r8AuthMsgs = [
      ...blockedRunningProse.flatMap((prose, idx) => [
        { message_id: `b-${idx}-1`, thread_id: `th-r8-blk-${idx}`, role: 'assistant', created_by: 'assistant', created_at: t0, text: `NEEDS YOU\nNeeds operator: Sign in to AWS via https://login.example.invalid/device/B${idx}\nDefault: none` },
        { message_id: `b-${idx}-2`, thread_id: `th-r8-blk-${idx}`, role: 'user', created_by: 'user', created_at: t1, text: 'Keep checking the config.' },
        { message_id: `b-${idx}-3`, thread_id: `th-r8-blk-${idx}`, role: 'assistant', created_by: 'assistant', created_at: t2, text: `${prose}\n\nRUNNING\nNeeds operator: none\nDefault: none` },
      ]),
      ...resolvedRunningProse.flatMap((prose, idx) => [
        { message_id: `r-${idx}-1`, thread_id: `th-r8-res-${idx}`, role: 'assistant', created_by: 'assistant', created_at: t0, text: `NEEDS YOU\nNeeds operator: Sign in to AWS via https://login.example.invalid/device/R${idx}\nDefault: none` },
        { message_id: `r-${idx}-2`, thread_id: `th-r8-res-${idx}`, role: 'user', created_by: 'user', created_at: t1, text: 'Keep checking the config.' },
        { message_id: `r-${idx}-3`, thread_id: `th-r8-res-${idx}`, role: 'assistant', created_by: 'assistant', created_at: t2, text: `${prose}\n\nRUNNING\nNeeds operator: none\nDefault: none` },
      ]),
    ];
    const r8AuthReader = file('reader-r8-auth.cjs');
    fs.writeFileSync(
      r8AuthReader,
      `#!/usr/bin/env node
const sql = process.argv[process.argv.length - 1] || '';
if (sql.includes('FROM projection_projects')) console.log(JSON.stringify([{ project_id: 'p1', title: 'Test', default_model_selection_json: null }]));
else if (sql.includes('FROM orchestration_v2_projection_threads')) console.log(JSON.stringify(${JSON.stringify(r8AuthThreads)}));
else if (sql.includes('FROM orchestration_v2_projection_messages')) console.log(JSON.stringify(${JSON.stringify(r8AuthMsgs)}));
else console.log('[]');
`,
      { mode: 0o755 }
    );
    const r8AuthRes = await collectFromT3({ ...server.config, t3HistoryBin: r8AuthReader, t3DataDir: directory });
    const r8AuthOpenThreads = new Set(r8AuthRes.cards.map((c) => c.threadId));
    blockedRunningProse.forEach((prose, idx) => {
      expect(r8AuthOpenThreads.has(`th-r8-blk-${idx}`), `should stay open: ${prose}`).toBe(true);
    });
    resolvedRunningProse.forEach((prose, idx) => {
      expect(r8AuthOpenThreads.has(`th-r8-res-${idx}`), `should resolve: ${prose}`).toBe(false);
    });

    // 3. Decision deferrals stay open in BOTH direct T3 replies and isGeneralFollowUp, while real answers close
    const deferrals = [
      'Not yet', 'I will decide tomorrow', 'Hold off', 'wait until Monday', 'ask me again tomorrow',
      "I'll think about it", 'Not sure yet', 'Later today', 'Let me sleep on it',
      'Give me a day', 'Not decided yet', 'Decide later', 'Park this for now',
    ];
    const realDecisionAnswers = [
      'Merge now, wait until Monday to deploy',
      'Not yet A, go with B',
      'We should decide on Postgres',
      'Wait until the tests pass, then merge',
      'I want to decide this: B',
      'I need to decide between A and B: A',
      'Use Postgres instead of MySQL',
      'Deploy tomorrow at 9am',
    ];
    for (const d of deferrals) expect(isGeneralFollowUp(d), d).toBe(true);
    for (const a of realDecisionAnswers) expect(isGeneralFollowUp(a), a).toBe(false);
    const defThreads = [
      ...deferrals.map((_, idx) => ({
        thread_id: `th-r8-def-${idx}`, project_id: 'p1', title: `Def ${idx}`,
        provider_instance_id: 'slot', default_provider: 'codex', updated_at: t2,
        payload_json: '{"createdBy":"user"}', total_threads: deferrals.length + realDecisionAnswers.length, msg_count: 2,
      })),
      ...realDecisionAnswers.map((_, idx) => ({
        thread_id: `th-r8-ans-${idx}`, project_id: 'p1', title: `Ans ${idx}`,
        provider_instance_id: 'slot', default_provider: 'codex', updated_at: t2,
        payload_json: '{"createdBy":"user"}', total_threads: deferrals.length + realDecisionAnswers.length, msg_count: 2,
      })),
    ];
    const defMsgs = [
      ...deferrals.flatMap((text, idx) => [
        { message_id: `df-${idx}-1`, thread_id: `th-r8-def-${idx}`, role: 'assistant', created_by: 'assistant', created_at: t0, text: 'NEEDS YOU\nNeeds operator: Pick A or B\nDefault: none' },
        { message_id: `df-${idx}-2`, thread_id: `th-r8-def-${idx}`, role: 'user', created_by: 'user', created_at: t1, text },
      ]),
      ...realDecisionAnswers.flatMap((text, idx) => [
        { message_id: `an-${idx}-1`, thread_id: `th-r8-ans-${idx}`, role: 'assistant', created_by: 'assistant', created_at: t0, text: 'NEEDS YOU\nNeeds operator: Pick A or B\nDefault: none' },
        { message_id: `an-${idx}-2`, thread_id: `th-r8-ans-${idx}`, role: 'user', created_by: 'user', created_at: t1, text },
      ]),
    ];
    const r8DefReader = file('reader-r8-def.cjs');
    fs.writeFileSync(
      r8DefReader,
      `#!/usr/bin/env node
const sql = process.argv[process.argv.length - 1] || '';
if (sql.includes('FROM projection_projects')) console.log(JSON.stringify([{ project_id: 'p1', title: 'Test', default_model_selection_json: null }]));
else if (sql.includes('FROM orchestration_v2_projection_threads')) console.log(JSON.stringify(${JSON.stringify(defThreads)}));
else if (sql.includes('FROM orchestration_v2_projection_messages')) console.log(JSON.stringify(${JSON.stringify(defMsgs)}));
else console.log('[]');
`,
      { mode: 0o755 }
    );
    const r8DefRes = await collectFromT3({ ...server.config, t3HistoryBin: r8DefReader, t3DataDir: directory });
    const r8DefOpenThreads = new Set(r8DefRes.cards.map((c) => c.threadId));
    deferrals.forEach((d, idx) => {
      expect(r8DefOpenThreads.has(`th-r8-def-${idx}`), `direct T3 deferral should stay open: ${d}`).toBe(true);
    });
    realDecisionAnswers.forEach((a, idx) => {
      expect(r8DefOpenThreads.has(`th-r8-ans-${idx}`), `direct T3 answer should close: ${a}`).toBe(false);
    });

    // 4. Card dedup: branch/prose slashes & self-URL PR labels, Monday at 5 / 17 UTC deadlines, non-Tailscale /a/ paths
    const { cardResolutions } = await import('../services/card-dedup.js');
    const mk = (fp: string, ask: string, createdAt = t0, kind: InboxCard['kind'] = 'decision') => ({
      fingerprint: fp, kind, workspace: 'test', priority: 'normal' as const, basePriority: 'normal' as const,
      score: 50, status: 'open' as const, title: ask, summary: ask, body: ask,
      recommendedDefault: null, defaultDeadlinePkt: null, dueAt: null, askMessageId: fp,
      reversibleDefault: false, items: [{ ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
      threadId: 'th-r8-dedup', threadTitle: 'Dedup', threadLink: null, sourceRef: 't3:th-r8-dedup',
      sender: 'Agent', channel: 'T3', buriedTurns: 0, askCreatedAt: createdAt, snoozedUntil: null,
      resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {},
    });
    const mergedMap = new Map([['th-r8-dedup', [{ repository: 'org/fake', number: 42, state: 'MERGED' }]]]);
    const prSelfUrl = mk('pr-self', 'Please merge [https://github.com/org/fake/pull/42](https://github.com/org/fake/pull/42)');
    const prBranch = mk('pr-branch', 'Please merge [PR #42 (feat/new-ui)](https://github.com/org/fake/pull/42)');
    const prProse = mk('pr-prose', 'Please merge [PR #42: fix login/logout flow](https://github.com/org/fake/pull/42)');
    const prMon5 = mk('pr-mon5', 'Please merge org/fake#42 by Monday at 5');
    const pr17Utc = mk('pr-17utc', 'Please merge org/fake#42 by 17 UTC');
    const prWrongRepo = mk('pr-wrong', 'Please merge [other/repo PR #42](https://github.com/org/fake/pull/42)');
    const prRes = cardResolutions([prSelfUrl, prBranch, prProse, prMon5, pr17Utc, prWrongRepo], mergedMap);
    for (const c of [prSelfUrl, prBranch, prProse, prMon5, pr17Utc]) {
      expect(prRes.get(c), c.fingerprint).toBe('pr_merged');
    }
    expect(prRes.get(prWrongRepo)).toBeUndefined();

    const acctFin = mk('a-fin', 'Sign in via https://app.example.invalid/a/finance', t0, 'auth_grant');
    const acctLeg = mk('a-leg', 'Sign in via https://app.example.invalid/a/legal', t1, 'auth_grant');
    const acctAcme = mk('a-acme', 'Sign in via https://www.example.invalid/a/acme.com', t0, 'auth_grant');
    const acctOther = mk('a-other', 'Sign in via https://www.example.invalid/a/other.com', t1, 'auth_grant');
    const acctRes = cardResolutions([acctFin, acctLeg, acctAcme, acctOther]);
    expect(acctRes.size).toBe(0);

    // 5. Comms: explicit approvals with time + when would/did + call confirmed before call
    const commsTeam = (ask: string, reply: string) =>
      classifyCommsAttention({
        channel: 'WhatsApp',
        operatorNames: ['Operator'],
        teamMemberNames: ['Teammate'],
        parsed: {
          messages: [
            { id: '1', sender: 'Client', text: ask, isOperator: false, sentAt: t0 },
            { id: '2', sender: 'Teammate', text: reply, isOperator: false, sentAt: t1 },
          ],
          lastSender: 'Teammate', lastLine: reply, isOperatorLast: false,
          tailBlock: `Client: ${ask}\nTeammate: ${reply}`,
        },
      });
    expect(commsTeam('Can you approve the budget when you get a chance?', 'Approved at 5pm').waitReason).toBe('handled_by_team');
    expect(commsTeam('Can you approve the budget when you get a chance?', 'Approved, will send the PO at 5pm').waitReason).toBe('handled_by_team');
    expect(commsTeam('When would the report be ready?', 'Yes').state).toBe('needs_reply');
    expect(commsTeam('When did you send the invoice?', 'Yes').state).toBe('needs_reply');
    expect(commsTeam('Can you approve the budget before the call?', 'Call confirmed for 5pm').state).toBe('needs_reply');
  });

  it('closes Round 9 review findings across sync approved timestamps, clipped 20-msg timeline, fail-closed receipt reads, draft revisions, and regex edge cases', async () => {
    const t0 = '2026-12-19T08:00:00.000Z';
    const t1 = '2026-12-19T09:00:00.000Z';
    const t2 = '2026-12-19T10:00:00.000Z';
    const tOld = '2026-12-18T08:00:00.000Z';

    const tlFile = file('r9-timeline.json');
    const errFlag = file('r9-err.flag');
    const r9Reader = file('reader-r9.cjs');
    fs.writeFileSync(
      r9Reader,
      `#!/usr/bin/env node
const fs = require('node:fs');
const sql = process.argv[process.argv.length - 1] || '';
if (fs.existsSync(${JSON.stringify(errFlag)})) {
  process.stderr.write('t3-history offline');
  process.exit(1);
}
if (sql.includes("type = 'user_input_request'")) {
  console.log('[]');
} else if (sql.includes('FROM orchestration_v2_projection_threads')) {
  console.log(JSON.stringify([{ title: 'Normal Thread' }]));
} else {
  const data = JSON.parse(fs.readFileSync(${JSON.stringify(tlFile)}, 'utf8'));
  console.log(JSON.stringify(data));
}
`,
      { mode: 0o755 }
    );
    fs.writeFileSync(tlFile, '[]');
    const r9App = await createApp({
      disableTimer: true,
      dbPath: ':memory:',
      uploadsDir: file('uploads'),
      configOverride: {
        t3DataDir: directory,
        t3HistoryBin: r9Reader,
        t3CliBin: file('dispatch.cjs'),
        vaultDir: directory,
        apiToken: null,
        workspaces,
        operatorNames: ['Operator'],
        excludeThreadTitlePatterns: ['secret excluded'],
        metaThreadTitlePatterns: [],
      },
    });
    const spy = vi.spyOn(dispatch, 'dispatchToT3Thread');
    try {
      // 1. Two channels (Email A + WhatsApp B) for same contact: A times out, B succeeds, sync re-upserts B with old timestamp -> A STILL returns 409!
      r9App.store.upsertCommsItem({
        id: 'r9_ch_a', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Partner Multi', subject: 'A', preview: 'Email body A', fullText: 'Email body A', sourceFile: null,
        sourceMessageId: 'ask-ch-same', threadId: 'th-r9-ch', threadLink: null, createdAt: t0, updatedAt: t0,
      });
      r9App.store.upsertCommsItem({
        id: 'r9_ch_b', workspace: 'test', channel: 'WhatsApp', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Partner Multi', subject: 'B', preview: 'WhatsApp body B', fullText: 'WhatsApp body B', sourceFile: null,
        sourceMessageId: 'ask-ch-same', threadId: 'th-r9-ch', threadLink: null, createdAt: t0, updatedAt: t0,
      });
      spy.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'timeout', timedOut: true, failedBeforeDelivery: false });
      expect((await r9App.app.inject({
        url: '/api/comms/r9_ch_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r9-ch-a1' },
      })).statusCode).toBe(504);
      beforeNotes(r9App);
      spy.mockResolvedValueOnce({ ok: true, stdout: JSON.stringify({ messageId: 'b-sent' }), stderr: '' });
      expect((await r9App.app.inject({
        url: '/api/comms/r9_ch_b/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r9-ch-b1' },
      })).statusCode).toBe(200);
      // Simulate sync re-upserting B with its original draft timestamp t0 -> must NOT rewind updated_at!
      r9App.store.upsertCommsItem({
        id: 'r9_ch_b', workspace: 'test', channel: 'WhatsApp', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Partner Multi', subject: 'B', preview: 'WhatsApp body B', fullText: 'WhatsApp body B', sourceFile: null,
        sourceMessageId: 'ask-ch-same', threadId: 'th-r9-ch', threadLink: null, createdAt: t0, updatedAt: t0,
      });
      const echoAfter = new Date(Date.now() + 1_000).toISOString();
      fs.writeFileSync(tlFile, JSON.stringify([
        { message_id: 'echo-b', thread_id: 'th-r9-ch', role: 'user', created_by: 'user', created_at: echoAfter, text: 'Sent message to Partner Multi.' },
      ]));
      const rChRetry = await r9App.app.inject({
        url: '/api/comms/r9_ch_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r9-ch-a2' },
      });
      expect(rChRetry.statusCode).toBe(409);
      expect(r9App.store.getCommsById('r9_ch_a')?.state).toBe('pending_review');

      // 2. Clipped 20-message timeline (echo + 19 progress notes hiding unsynced draft B) -> 409!
      r9App.store.upsertCommsItem({
        id: 'r9_clip_a', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Partner Clip', subject: 'Clip', preview: 'Clip draft A', fullText: 'Clip draft A', sourceFile: null,
        sourceMessageId: 'ask-clip-a', threadId: 'th-r9-clip', threadLink: null, createdAt: t0, updatedAt: t0,
      });
      spy.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'timeout', timedOut: true, failedBeforeDelivery: false });
      expect((await r9App.app.inject({
        url: '/api/comms/r9_clip_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r9-clip-1' },
      })).statusCode).toBe(504);
      beforeNotes(r9App);
      const baseMs = Date.now() + 1_000;
      const clippedMsgs = [
        { message_id: 'clip-echo', thread_id: 'th-r9-clip', role: 'user', created_by: 'user', created_at: new Date(baseMs).toISOString(), text: 'Confirmed sent.' },
        ...Array.from({ length: 19 }, (_, idx) => ({
          message_id: `prog-${idx}`, thread_id: 'th-r9-clip', role: 'assistant', created_by: 'assistant',
          created_at: new Date(baseMs + (idx + 1) * 100).toISOString(), text: `Progress update ${idx}`,
        })),
      ];
      // Nor does one of them that was written long before and waited until after the echo show that nothing is missing.
      const waited = {
        message_id: 'waited', thread_id: 'th-r9-clip', role: 'user', created_by: 'user', created_at: tOld, text: 'And the footer.',
        run_id: 'run-waited', user_message_id: 'waited', status: 'completed', started_at: new Date(baseMs + 50).toISOString(),
      };
      for (const page of [clippedMsgs, [...clippedMsgs.slice(0, -1), waited]]) {
        fs.writeFileSync(tlFile, JSON.stringify(page));
        const rClipRetry = await r9App.app.inject({
          url: '/api/comms/r9_clip_a/confirm', method: 'POST',
          payload: { action: 'approved_sent', clientRequestId: 'r9-clip-2' },
        });
        expect(rClipRetry.statusCode).toBe(409);
        expect(r9App.store.getCommsById('r9_clip_a')?.state).toBe('pending_review');
      }

      // 3. Genuine echoes STILL reconcile (200) after: (a) "I will draft the reply now.", (b) a draft revision, and (c) an earlier locally completed draft with no T3 echo
      r9App.store.upsertCommsItem({
        id: 'r9_local_old', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'archived',
        contact: 'Partner Clean', subject: 'Old Local', preview: 'Old local draft', fullText: 'Old local draft', sourceFile: null,
        sourceMessageId: 'ask-local-old', threadId: 'th-r9-clean', threadLink: null, createdAt: tOld, updatedAt: tOld,
      });
      r9App.store.upsertCommsItem({
        id: 'r9_clean_v2', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Partner Clean', subject: 'V2', preview: 'Revised draft body v2', fullText: 'Revised draft body v2', sourceFile: null,
        sourceMessageId: 'ask-clean-v2', threadId: 'th-r9-clean', threadLink: null, createdAt: t1, updatedAt: t1,
      });
      spy.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'timeout', timedOut: true, failedBeforeDelivery: false });
      expect((await r9App.app.inject({
        url: '/api/comms/r9_clean_v2/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r9-clean-1' },
      })).statusCode).toBe(504);
      beforeNotes(r9App);
      const cleanEchoAt = new Date(Date.now() + 1_000).toISOString();
      fs.writeFileSync(tlFile, JSON.stringify([
        { message_id: 'ask-local-old', thread_id: 'th-r9-clean', role: 'assistant', created_by: 'assistant', created_at: tOld, text: 'Draft for Partner Clean: Old local draft' },
        { message_id: 'preface-1', thread_id: 'th-r9-clean', role: 'assistant', created_by: 'assistant', created_at: t0, text: 'I will draft the reply now.' },
        { message_id: 'ask-clean-v1', thread_id: 'th-r9-clean', role: 'assistant', created_by: 'assistant', created_at: t0, text: 'Draft for Partner Clean: Draft v1' },
        { message_id: 'rev-req-1', thread_id: 'th-r9-clean', role: 'user', created_by: 'user', created_at: t0, text: 'Revise the draft for Partner Clean: make it shorter' },
        { message_id: 'ask-clean-v2', thread_id: 'th-r9-clean', role: 'assistant', created_by: 'assistant', created_at: t1, text: 'Draft for Partner Clean: Revised draft body v2' },
        { message_id: 'echo-clean-v2', thread_id: 'th-r9-clean', role: 'user', created_by: 'user', created_at: cleanEchoAt, text: 'Sent message to Partner Clean.' },
      ]));
      const dispatchesBeforeClean = spy.mock.calls.length;
      const rCleanReconcile = await r9App.app.inject({
        url: '/api/comms/r9_clean_v2/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r9-clean-2' },
      });
      expect(rCleanReconcile.statusCode).toBe(200);
      expect(spy.mock.calls.length).toBe(dispatchesBeforeClean);
      expect(r9App.store.getCommsById('r9_clean_v2')?.state).toBe('approved');

      // 4. Transient DB error during getT3ConfirmReceiptInfo fails closed with 503 (zero dispatch)
      r9App.store.upsertCommsItem({
        id: 'r9_read_err', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Partner Err', subject: 'Err', preview: 'Err body', fullText: 'Err body', sourceFile: null,
        sourceMessageId: 'ask-err', threadId: 'th-r9-err', threadLink: null, createdAt: t1, updatedAt: t1,
      });
      const recSpy = vi.spyOn(r9App.store, 'getT3ConfirmReceiptInfo').mockImplementationOnce(() => {
        throw new Error('SQLITE_BUSY');
      });
      const dispatchesBeforeErr = spy.mock.calls.length;
      try {
        const rReadErr = await r9App.app.inject({
          url: '/api/comms/r9_read_err/confirm', method: 'POST',
          payload: { action: 'approved_sent', clientRequestId: 'r9-err-1' },
        });
        expect(rReadErr.statusCode).toBe(503);
        expect(rReadErr.json().dispatchFailedBeforeDelivery).toBe(true);
        expect(spy.mock.calls.length).toBe(dispatchesBeforeErr);
      } finally {
        recSpy.mockRestore();
      }

      // 5. Offline T3 history reader returns 503 outage message (NOT 403 "Thread is excluded by policy")
      fs.writeFileSync(errFlag, '1');
      try {
        const rOffline = await r9App.app.inject({
          url: '/api/comms/r9_read_err/confirm', method: 'POST',
          payload: { action: 'approved_sent', clientRequestId: 'r9-off-1' },
        });
        expect(rOffline.statusCode).toBe(503);
        expect(rOffline.json().error).not.toMatch(/excluded by policy/i);
        expect(rOffline.json().dispatchFailedBeforeDelivery).toBe(true);
      } finally {
        fs.rmSync(errFlag, { force: true });
      }
    } finally {
      spy.mockRestore();
      await r9App.app.close();
    }

    // 6. Extended decision deferrals ("Ask me again tomorrow at 9:30", "I will decide tomorrow whether to merge")
    expect(isGeneralFollowUp('Ask me again tomorrow at 9:30')).toBe(true);
    expect(isGeneralFollowUp('I will decide tomorrow whether to merge')).toBe(true);

    // 7. RUNNING auth: "AWS login completed, waiting for tests" resolves
    const r9AuthReader = file('reader-r9-auth.cjs');
    fs.writeFileSync(
      r9AuthReader,
      `#!/usr/bin/env node
const sql = process.argv[process.argv.length - 1] || '';
if (sql.includes('FROM projection_projects')) console.log(JSON.stringify([{ project_id: 'p1', title: 'Test', default_model_selection_json: null }]));
else if (sql.includes('FROM orchestration_v2_projection_threads')) console.log(JSON.stringify([{ thread_id: 'th-r9-aw', project_id: 'p1', title: 'AW', provider_instance_id: 'slot', default_provider: 'codex', updated_at: ${JSON.stringify(t2)}, payload_json: '{"createdBy":"user"}', total_threads: 1, msg_count: 3 }]));
else if (sql.includes('FROM orchestration_v2_projection_messages')) console.log(JSON.stringify([
  { message_id: 'aw-1', thread_id: 'th-r9-aw', role: 'assistant', created_by: 'assistant', created_at: ${JSON.stringify(t0)}, text: 'NEEDS YOU\\nNeeds operator: Sign in to AWS\\nDefault: none' },
  { message_id: 'aw-2', thread_id: 'th-r9-aw', role: 'user', created_by: 'user', created_at: ${JSON.stringify(t1)}, text: 'Keep checking the config.' },
  { message_id: 'aw-3', thread_id: 'th-r9-aw', role: 'assistant', created_by: 'assistant', created_at: ${JSON.stringify(t2)}, text: 'AWS login completed, waiting for tests.\\n\\nRUNNING\\nNeeds operator: none\\nDefault: none' }
]));
else console.log('[]');
`,
      { mode: 0o755 }
    );
    const r9AuthRes = await collectFromT3({ ...server.config, t3HistoryBin: r9AuthReader, t3DataDir: directory });
    expect(r9AuthRes.cards).toHaveLength(0);

    // 8. PR label edge cases: [other/repo: PR #42] stays open; trailing feat/new-ui and login/logout resolve
    const { cardResolutions } = await import('../services/card-dedup.js');
    const mk = (fp: string, ask: string) => ({
      fingerprint: fp, kind: 'decision' as const, workspace: 'test', priority: 'normal' as const,
      basePriority: 'normal' as const, score: 50, status: 'open' as const, title: ask, summary: ask, body: ask,
      recommendedDefault: null, defaultDeadlinePkt: null, dueAt: null, askMessageId: fp,
      reversibleDefault: false, items: [{ ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
      threadId: 'th-r9-pr', threadTitle: 'PR', threadLink: null, sourceRef: 't3:th-r9-pr',
      sender: 'Agent', channel: 'T3', buriedTurns: 0, askCreatedAt: t0, snoozedUntil: null,
      resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {},
    });
    const merged = new Map([['th-r9-pr', [{ repository: 'org/fake', number: 42, state: 'MERGED' }]]]);
    const prColonWrong = mk('pr-cw', 'Please merge [other/repo: PR #42](https://github.com/org/fake/pull/42)');
    const prTrailBranch = mk('pr-tb', 'Please merge [PR #42 feat/new-ui](https://github.com/org/fake/pull/42)');
    const prTrailProse = mk('pr-tp', 'Please merge [PR #42: fix login/logout](https://github.com/org/fake/pull/42)');
    const prCheck = cardResolutions([prColonWrong, prTrailBranch, prTrailProse], merged);
    expect(prCheck.get(prColonWrong)).toBeUndefined();
    expect(prCheck.get(prTrailBranch)).toBe('pr_merged');
    expect(prCheck.get(prTrailProse)).toBe('pr_merged');

    // 9. Comms future passive approval stays needs_reply
    expect(
      classifyCommsAttention({
        channel: 'WhatsApp',
        operatorNames: ['Operator'],
        teamMemberNames: ['Teammate'],
        parsed: {
          messages: [
            { id: '1', sender: 'Client', text: 'Can you approve the budget?', isOperator: false, sentAt: t0 },
            { id: '2', sender: 'Teammate', text: 'It will be approved at 5pm', isOperator: false, sentAt: t1 },
          ],
          lastSender: 'Teammate', lastLine: 'It will be approved at 5pm', isOperatorLast: false,
          tailBlock: 'Client: Can you approve the budget?\nTeammate: It will be approved at 5pm',
        },
      }).state
    ).toBe('needs_reply');
  });

  it('closes Round 10 review findings across unsynced markdown drafts, cross-contact revisions, post-timeout archive timestamps, other-card echoes, forced retry pre-delivery, PR labels, RUNNING auth, deferrals, Comms, and 503 policy checks', async () => {
    const t0 = '2026-12-19T08:00:00.000Z';
    const t1 = '2026-12-19T09:00:00.000Z';
    const t2 = '2026-12-19T10:00:00.000Z';
    const tOld = '2026-12-18T08:00:00.000Z';

    const tlFile = file('r10-timeline.json');
    const errFlag = file('r10-err.flag');
    const r10Reader = file('reader-r10.cjs');
    fs.writeFileSync(
      r10Reader,
      `#!/usr/bin/env node
const fs = require('node:fs');
const sql = process.argv[process.argv.length - 1] || '';
if (fs.existsSync(${JSON.stringify(errFlag)})) {
  process.stderr.write('t3-history offline');
  process.exit(1);
}
if (sql.includes("type = 'user_input_request'")) {
  console.log('[]');
} else if (sql.includes('FROM orchestration_v2_projection_threads')) {
  console.log(JSON.stringify([{ title: 'Normal Thread' }]));
} else {
  const data = JSON.parse(fs.readFileSync(${JSON.stringify(tlFile)}, 'utf8'));
  console.log(JSON.stringify(data));
}
`,
      { mode: 0o755 }
    );
    fs.writeFileSync(tlFile, '[]');
    const r10App = await createApp({
      disableTimer: true,
      dbPath: ':memory:',
      uploadsDir: file('uploads'),
      configOverride: {
        t3DataDir: directory,
        t3HistoryBin: r10Reader,
        t3CliBin: file('dispatch.cjs'),
        vaultDir: directory,
        apiToken: null,
        workspaces,
        operatorNames: ['Operator'],
        excludeThreadTitlePatterns: ['secret excluded'],
        metaThreadTitlePatterns: [],
      },
    });
    const spy = vi.spyOn(dispatch, 'dispatchToT3Thread');
    try {
      // 1. Unsynced **Draft for Customer, WhatsApp** without NEEDS YOU block blocks false approval of timed-out A
      r10App.store.upsertCommsItem({
        id: 'r10_md_a', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Alpha Client', subject: 'A', preview: 'Alpha body', fullText: 'Alpha body', sourceFile: null,
        sourceMessageId: 'ask-md-a', threadId: 'th-r10-md', threadLink: null, createdAt: t0, updatedAt: t0,
      });
      spy.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'timeout', timedOut: true, failedBeforeDelivery: false });
      expect((await r10App.app.inject({
        url: '/api/comms/r10_md_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r10-md-1' },
      })).statusCode).toBe(504);
      beforeNotes(r10App);
      const mdEchoAt = new Date(Date.now() + 1_000).toISOString();
      fs.writeFileSync(tlFile, JSON.stringify([
        { message_id: 'ask-md-a', thread_id: 'th-r10-md', role: 'assistant', created_by: 'assistant', created_at: t0, text: '**Draft for Alpha Client, Email**\nAlpha body' },
        { message_id: 'ask-md-b', thread_id: 'th-r10-md', role: 'assistant', created_by: 'assistant', created_at: t1, text: '**Draft for Beta Customer, WhatsApp**\nHello Beta, confirming delivery.' },
        { message_id: 'echo-md-b', thread_id: 'th-r10-md', role: 'user', created_by: 'user', created_at: mdEchoAt, text: 'Confirmed sent.' },
      ]));
      const rMdRetry = await r10App.app.inject({
        url: '/api/comms/r10_md_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r10-md-2' },
      });
      expect(rMdRetry.statusCode).toBe(409);
      expect(r10App.store.getCommsById('r10_md_a')?.state).toBe('pending_review');

      // 2. Revision request for another contact does NOT resolve an earlier draft for Alpha
      r10App.store.upsertCommsItem({
        id: 'r10_rev_a', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Alpha Client', subject: 'A', preview: 'Alpha rev body', fullText: 'Alpha rev body', sourceFile: null,
        sourceMessageId: 'ask-rev-a', threadId: 'th-r10-rev', threadLink: null, createdAt: t0, updatedAt: t0,
      });
      spy.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'timeout', timedOut: true, failedBeforeDelivery: false });
      expect((await r10App.app.inject({
        url: '/api/comms/r10_rev_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r10-rev-1' },
      })).statusCode).toBe(504);
      beforeNotes(r10App);
      const revEchoAt = new Date(Date.now() + 1_000).toISOString();
      fs.writeFileSync(tlFile, JSON.stringify([
        { message_id: 'ask-rev-b', thread_id: 'th-r10-rev', role: 'assistant', created_by: 'assistant', created_at: tOld, text: '**Draft for Gamma Contact, Email**\nHello Gamma, please review.' },
        { message_id: 'rev-other', thread_id: 'th-r10-rev', role: 'user', created_by: 'user', created_at: t0, text: 'Revise the draft for Delta Contact: shorten the intro' },
        { message_id: 'ask-rev-a', thread_id: 'th-r10-rev', role: 'assistant', created_by: 'assistant', created_at: t1, text: '**Draft for Alpha Client, Email**\nAlpha rev body' },
        { message_id: 'echo-rev-a', thread_id: 'th-r10-rev', role: 'user', created_by: 'user', created_at: revEchoAt, text: 'Sent message to Alpha Client.' },
      ]));
      const rRevRetry = await r10App.app.inject({
        url: '/api/comms/r10_rev_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r10-rev-2' },
      });
      expect(rRevRetry.statusCode).toBe(409);

      // 3. Archiving sibling B AFTER A timed out stamps updated_at=now and survives sync -> A still returns 409
      r10App.store.upsertCommsItem({
        id: 'r10_arch_a', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Partner ArchA', subject: 'A', preview: 'Arch body A', fullText: 'Arch body A', sourceFile: null,
        sourceMessageId: 'ask-arch-a', threadId: 'th-r10-arch', threadLink: null, createdAt: t0, updatedAt: t0,
      });
      r10App.store.upsertCommsItem({
        id: 'r10_arch_b', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Partner ArchB', subject: 'B', preview: 'Arch body B', fullText: 'Arch body B', sourceFile: null,
        sourceMessageId: 'ask-arch-b', threadId: 'th-r10-arch', threadLink: null, createdAt: tOld, updatedAt: tOld,
      });
      spy.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'timeout', timedOut: true, failedBeforeDelivery: false });
      expect((await r10App.app.inject({
        url: '/api/comms/r10_arch_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r10-arch-1' },
      })).statusCode).toBe(504);
      beforeNotes(r10App);
      // Archive B AFTER A timed out, then sync re-upserts B with tOld
      r10App.store.updateCommsState('r10_arch_b', 'archived');
      r10App.store.upsertCommsItem({
        id: 'r10_arch_b', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Partner ArchB', subject: 'B', preview: 'Arch body B', fullText: 'Arch body B', sourceFile: null,
        sourceMessageId: 'ask-arch-b', threadId: 'th-r10-arch', threadLink: null, createdAt: tOld, updatedAt: tOld,
      });
      const archEchoAt = new Date(Date.now() + 1_000).toISOString();
      fs.writeFileSync(tlFile, JSON.stringify([
        { message_id: 'ask-arch-b', thread_id: 'th-r10-arch', role: 'assistant', created_by: 'assistant', created_at: tOld, text: '**Draft for Partner ArchB, Email**\nArch body B' },
        { message_id: 'ask-arch-a', thread_id: 'th-r10-arch', role: 'assistant', created_by: 'assistant', created_at: t0, text: '**Draft for Partner ArchA, Email**\nArch body A' },
        { message_id: 'echo-arch-a', thread_id: 'th-r10-arch', role: 'user', created_by: 'user', created_at: archEchoAt, text: 'Sent message to Partner ArchA.' },
      ]));
      const rArchRetry = await r10App.app.inject({
        url: '/api/comms/r10_arch_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r10-arch-2' },
      });
      expect(rArchRetry.statusCode).toBe(409);

      // 4. Reply on an unrelated decision card with "Confirmed sent." must NOT approve draft A
      const { card: otherDecCard } = r10App.store.upsertCard({
        fingerprint: 'r10-other-dec', kind: 'decision', workspace: 'test', priority: 'normal', basePriority: 'normal',
        score: 50, status: 'open', title: 'Other decision', summary: 'Other decision', body: 'Other decision',
        recommendedDefault: null, defaultDeadlinePkt: null, dueAt: null, askMessageId: 'ask-other-dec',
        reversibleDefault: false, items: [{ ask: 'Confirm?', defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
        threadId: 'th-r10-othercard', threadTitle: 'Other Card', threadLink: null, sourceRef: 't3:th-r10-othercard',
        sender: 'Agent', channel: 'T3', buriedTurns: 0, askCreatedAt: t0, snoozedUntil: null,
        resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {},
      });
      r10App.store.upsertCommsItem({
        id: 'r10_othercard_a', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Partner Other', subject: 'A', preview: 'Other body', fullText: 'Other body', sourceFile: null,
        sourceMessageId: 'ask-oc-a', threadId: 'th-r10-othercard', threadLink: null, createdAt: t0, updatedAt: t0,
      });
      spy.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'timeout', timedOut: true, failedBeforeDelivery: false });
      expect((await r10App.app.inject({
        url: '/api/comms/r10_othercard_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r10-oc-1' },
      })).statusCode).toBe(504);
      beforeNotes(r10App);
      const ocEchoAt = new Date(Date.now() + 1_000).toISOString();
      r10App.store.recordDispatchedReply(
        'th-r10-othercard',
        otherDecCard.id,
        hashReplyText('Confirmed sent.'),
        ocEchoAt,
        'msg-other-dec-reply'
      );
      fs.writeFileSync(tlFile, JSON.stringify([
        { message_id: 'ask-oc-a', thread_id: 'th-r10-othercard', role: 'assistant', created_by: 'assistant', created_at: t0, text: '**Draft for Partner Other, Email**\nOther body' },
        { message_id: 'msg-other-dec-reply', thread_id: 'th-r10-othercard', role: 'user', created_by: 'user', created_at: ocEchoAt, text: 'Confirmed sent.' },
      ]));
      const rOcRetry = await r10App.app.inject({
        url: '/api/comms/r10_othercard_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r10-oc-2' },
      });
      expect(rOcRetry.statusCode).toBe(409);

      // 5. Forced retry that fails pre-delivery (ENOENT) must NOT clear the earlier uncertain receipt
      r10App.store.upsertCommsItem({
        id: 'r10_force_a', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Partner Force', subject: 'F', preview: 'Force body', fullText: 'Force body', sourceFile: null,
        sourceMessageId: 'ask-force-a', threadId: 'th-r10-force', threadLink: null, createdAt: t0, updatedAt: t0,
      });
      fs.writeFileSync(tlFile, '[]');
      spy.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'timeout', timedOut: true, failedBeforeDelivery: false });
      expect((await r10App.app.inject({
        url: '/api/comms/r10_force_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r10-force-1' },
      })).statusCode).toBe(504);
      beforeNotes(r10App);
      // Forced retry fails before delivery (spawn ENOENT)
      spy.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'spawn ENOENT', timedOut: false, failedBeforeDelivery: true });
      expect((await r10App.app.inject({
        url: '/api/comms/r10_force_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', confirmNotDelivered: true, clientRequestId: 'r10-force-2' },
      })).statusCode).toBe(502);
      // Plain retry afterward must STILL be blocked with 409 (not silently resend)
      const dispatchesBeforeBlind = spy.mock.calls.length;
      const rBlind = await r10App.app.inject({
        url: '/api/comms/r10_force_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r10-force-3' },
      });
      expect(rBlind.statusCode).toBe(409);
      expect(spy.mock.calls.length).toBe(dispatchesBeforeBlind);

      // 6. T3 history outage returns 503 (not 403) on /messages, /lane, and /decide
      fs.writeFileSync(errFlag, '1');
      try {
        expect((await r10App.app.inject({ url: '/api/threads/th-r10-force/messages', method: 'GET' })).statusCode).toBe(503);
        expect((await r10App.app.inject({
          url: '/api/threads/th-r10-force/lane', method: 'POST', payload: { lane: 'min' },
        })).statusCode).toBe(503);
        expect((await r10App.app.inject({
          url: `/api/cards/${otherDecCard.id}/decide`, method: 'POST',
          payload: { decisions: [{ index: 0, choice: 'override', overrideText: 'Go with A' }] },
        })).statusCode).toBe(503);
      } finally {
        fs.rmSync(errFlag, { force: true });
      }
    } finally {
      spy.mockRestore();
      await r10App.app.close();
    }

    // 7. PR label mismatches stay open
    const { cardResolutions } = await import('../services/card-dedup.js');
    const mk = (fp: string, ask: string) => ({
      fingerprint: fp, kind: 'decision' as const, workspace: 'test', priority: 'normal' as const,
      basePriority: 'normal' as const, score: 50, status: 'open' as const, title: ask, summary: ask, body: ask,
      recommendedDefault: null, defaultDeadlinePkt: null, dueAt: null, askMessageId: fp,
      reversibleDefault: false, items: [{ ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
      threadId: 'th-r10-pr', threadTitle: 'PR', threadLink: null, sourceRef: 't3:th-r10-pr',
      sender: 'Agent', channel: 'T3', buriedTurns: 0, askCreatedAt: t0, snoozedUntil: null,
      resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {},
    });
    const merged = new Map([['th-r10-pr', [{ repository: 'org/fake', number: 42, state: 'MERGED' }]]]);
    const prRepoColon = mk('pr-rc', 'Please merge [PR #42, repo: other/repo](https://github.com/org/fake/pull/42)');
    const prFromRepo = mk('pr-fr', 'Please merge [PR #42 from other/repo](https://github.com/org/fake/pull/42)');
    const prParenRepo = mk('pr-pr', 'Please merge [other/repo (PR #42)](https://github.com/org/fake/pull/42)');
    const prRes = cardResolutions([prRepoColon, prFromRepo, prParenRepo], merged);
    expect(prRes.get(prRepoColon)).toBeUndefined();
    expect(prRes.get(prFromRepo)).toBeUndefined();
    expect(prRes.get(prParenRepo)).toBeUndefined();

    // 8. RUNNING auth blocks with comma-separated "still required" and contractions ("isn't done yet") stay open
    const r10AuthReader = file('reader-r10-auth.cjs');
    fs.writeFileSync(
      r10AuthReader,
      `#!/usr/bin/env node
const sql = process.argv[process.argv.length - 1] || '';
if (sql.includes('FROM projection_projects')) console.log(JSON.stringify([{ project_id: 'p1', title: 'Test', default_model_selection_json: null }]));
else if (sql.includes('FROM orchestration_v2_projection_threads')) console.log(JSON.stringify([
  { thread_id: 'th-r10-a1', project_id: 'p1', title: 'A1', provider_instance_id: 'slot', default_provider: 'codex', updated_at: ${JSON.stringify(t2)}, payload_json: '{"createdBy":"user"}', total_threads: 2, msg_count: 3 },
  { thread_id: 'th-r10-a2', project_id: 'p1', title: 'A2', provider_instance_id: 'slot', default_provider: 'codex', updated_at: ${JSON.stringify(t2)}, payload_json: '{"createdBy":"user"}', total_threads: 2, msg_count: 3 }
]));
else if (sql.includes('FROM orchestration_v2_projection_messages')) console.log(JSON.stringify([
  { message_id: 'a1-1', thread_id: 'th-r10-a1', role: 'assistant', created_by: 'assistant', created_at: ${JSON.stringify(t0)}, text: 'NEEDS YOU\\nNeeds operator: Sign in to AWS\\nDefault: none' },
  { message_id: 'a1-2', thread_id: 'th-r10-a1', role: 'user', created_by: 'user', created_at: ${JSON.stringify(t1)}, text: 'Keep checking the config.' },
  { message_id: 'a1-3', thread_id: 'th-r10-a1', role: 'assistant', created_by: 'assistant', created_at: ${JSON.stringify(t2)}, text: 'AWS sign-in, which is still required, is blocking the deploy.\\n\\nRUNNING\\nNeeds operator: none\\nDefault: none' },
  { message_id: 'a2-1', thread_id: 'th-r10-a2', role: 'assistant', created_by: 'assistant', created_at: ${JSON.stringify(t0)}, text: 'NEEDS YOU\\nNeeds operator: Sign in to AWS\\nDefault: none' },
  { message_id: 'a2-2', thread_id: 'th-r10-a2', role: 'user', created_by: 'user', created_at: ${JSON.stringify(t1)}, text: 'Keep checking the config.' },
  { message_id: 'a2-3', thread_id: 'th-r10-a2', role: 'assistant', created_by: 'assistant', created_at: ${JSON.stringify(t2)}, text: "AWS login isn't done yet. Checking local tests.\\n\\nRUNNING\\nNeeds operator: none\\nDefault: none" }
]));
else console.log('[]');
`,
      { mode: 0o755 }
    );
    const r10AuthRes = await collectFromT3({ ...server.config, t3HistoryBin: r10AuthReader, t3DataDir: directory });
    expect(r10AuthRes.cards.map((c) => c.threadId).sort()).toEqual(['th-r10-a1', 'th-r10-a2']);

    // 9. Decision deferrals naming actions stay open while numbered decision answers close
    for (const deferral of [
      'Hold off on the deploy',
      "Not yet, don't merge",
      'Not yet: waiting on legal',
      'Defer the deploy until Monday',
    ]) {
      expect(isGeneralFollowUp(deferral), deferral).toBe(true);
    }
    expect(isGeneralFollowUp('Decision 1: B. Wait until Monday to start.')).toBe(false);

    // 10. Comms: "Approved, the PO will be sent at 5pm" -> handled_by_team; "It will get approved at 5pm" -> needs_reply
    const commsTeam = (ask: string, reply: string) =>
      classifyCommsAttention({
        channel: 'WhatsApp',
        operatorNames: ['Operator'],
        teamMemberNames: ['Teammate'],
        parsed: {
          messages: [
            { id: '1', sender: 'Client', text: ask, isOperator: false, sentAt: t0 },
            { id: '2', sender: 'Teammate', text: reply, isOperator: false, sentAt: t1 },
          ],
          lastSender: 'Teammate', lastLine: reply, isOperatorLast: false,
          tailBlock: `Client: ${ask}\nTeammate: ${reply}`,
        },
      });
    expect(commsTeam('Can you approve the PO?', 'Approved, the PO will be sent at 5pm').waitReason).toBe('handled_by_team');
    expect(commsTeam('Can you approve the budget?', 'It will get approved at 5pm').state).toBe('needs_reply');
  });

  it('closes Round 11 review findings across multi-contact drafts, email revision targets, archived shared-source siblings, delayed null-ID echoes, conditional approvals, Decision 1 deferrals, compact repo labels, and preserved uncertain timestamps', async () => {
    const t0 = '2026-12-19T08:00:00.000Z';
    const t1 = '2026-12-19T09:00:00.000Z';

    const tlFile = file('r11-timeline.json');
    // This test makes dozens of history calls. Keep the real subprocess
    // boundary without starting a JS runtime for each prompt check.
    const r11Reader = file('reader-r11.sh');
    fs.writeFileSync(
      r11Reader,
      `#!/bin/sh
case "$*" in
  *"type = 'user_input_request'"*) echo '[]' ;;
  *"FROM orchestration_v2_projection_threads"*) echo '[{"title":"Normal Thread"}]' ;;
  *) exec cat "$(dirname "$0")/r11-timeline.json" ;;
esac
`,
      { mode: 0o755 }
    );
    fs.writeFileSync(tlFile, '[]');
    const r11App = await createApp({
      disableTimer: true,
      dbPath: ':memory:',
      uploadsDir: file('uploads'),
      configOverride: {
        t3DataDir: directory,
        t3HistoryBin: r11Reader,
        t3CliBin: file('dispatch.cjs'),
        vaultDir: directory,
        apiToken: null,
        workspaces,
        operatorNames: ['Operator'],
        excludeThreadTitlePatterns: ['secret excluded'],
        metaThreadTitlePatterns: [],
      },
    });
    const spy = vi.spyOn(dispatch, 'dispatchToT3Thread');
    try {
      // 1. Unscoped "Confirmed sent." before reserve does NOT resolve a multi-contact draft message
      r11App.store.upsertCommsItem({
        id: 'r11_mc_a', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Alpha Client', subject: 'A', preview: 'Alpha multi', fullText: 'Alpha multi', sourceFile: null,
        sourceMessageId: 'ask-mc-a', threadId: 'th-r11-mc', threadLink: null, createdAt: t1, updatedAt: t1,
      });
      spy.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'timeout', timedOut: true, failedBeforeDelivery: false });
      expect((await r11App.app.inject({
        url: '/api/comms/r11_mc_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r11-mc-1' },
      })).statusCode).toBe(504);
      beforeNotes(r11App);
      const echoAfter = new Date(Date.now() + 1_000).toISOString();
      fs.writeFileSync(tlFile, JSON.stringify([
        { message_id: 'ask-mc-multi', thread_id: 'th-r11-mc', role: 'assistant', created_by: 'assistant', created_at: t0, text: '**Draft for One, Email**\nBody one here.\n\n**Draft for Two, WhatsApp**\nBody two here.' },
        { message_id: 'confirm-one', thread_id: 'th-r11-mc', role: 'user', created_by: 'user', created_at: t0, text: 'Confirmed sent.' },
        { message_id: 'ask-mc-a', thread_id: 'th-r11-mc', role: 'assistant', created_by: 'assistant', created_at: t1, text: '**Draft for Alpha Client, Email**\nAlpha multi' },
        { message_id: 'echo-mc', thread_id: 'th-r11-mc', role: 'user', created_by: 'user', created_at: echoAfter, text: 'Sent message to Alpha Client.' },
      ]));
      expect((await r11App.app.inject({
        url: '/api/comms/r11_mc_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r11-mc-2' },
      })).statusCode).toBe(409);

      // 2. Revision targeting alpha.billing@example.com does NOT resolve draft for Alpha
      r11App.store.upsertCommsItem({
        id: 'r11_email_a', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Beta Partner', subject: 'B', preview: 'Beta body', fullText: 'Beta body', sourceFile: null,
        sourceMessageId: 'ask-em-a', threadId: 'th-r11-em', threadLink: null, createdAt: t1, updatedAt: t1,
      });
      spy.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'timeout', timedOut: true, failedBeforeDelivery: false });
      expect((await r11App.app.inject({
        url: '/api/comms/r11_email_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r11-em-1' },
      })).statusCode).toBe(504);
      beforeNotes(r11App);
      fs.writeFileSync(tlFile, JSON.stringify([
        { message_id: 'ask-em-alpha', thread_id: 'th-r11-em', role: 'assistant', created_by: 'assistant', created_at: t0, text: '**Draft for Alpha, Email**\nHello Alpha team.' },
        { message_id: 'rev-em-other', thread_id: 'th-r11-em', role: 'user', created_by: 'user', created_at: t0, text: 'Revise the draft for alpha.billing@example.com: shorten it' },
        { message_id: 'ask-em-a', thread_id: 'th-r11-em', role: 'assistant', created_by: 'assistant', created_at: t1, text: '**Draft for Beta Partner, Email**\nBeta body' },
        { message_id: 'echo-em', thread_id: 'th-r11-em', role: 'user', created_by: 'user', created_at: echoAfter, text: 'Sent message to Beta Partner.' },
      ]));
      expect((await r11App.app.inject({
        url: '/api/comms/r11_email_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r11-em-2' },
      })).statusCode).toBe(409);

      // 3. Shared source message: A and B share one sourceMessageId; archiving B AFTER A times out keeps A at 409
      r11App.store.upsertCommsItem({
        id: 'r11_sh_a', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Shared Alpha', subject: 'A', preview: 'Shared A body', fullText: 'Shared A body', sourceFile: null,
        sourceMessageId: 'ask-shared', threadId: 'th-r11-shared', threadLink: null, createdAt: t0, updatedAt: t0,
      });
      r11App.store.upsertCommsItem({
        id: 'r11_sh_b', workspace: 'test', channel: 'WhatsApp', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Shared Beta', subject: 'B', preview: 'Shared B body', fullText: 'Shared B body', sourceFile: null,
        sourceMessageId: 'ask-shared', threadId: 'th-r11-shared', threadLink: null, createdAt: t0, updatedAt: t0,
      });
      spy.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'timeout', timedOut: true, failedBeforeDelivery: false });
      expect((await r11App.app.inject({
        url: '/api/comms/r11_sh_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r11-sh-1' },
      })).statusCode).toBe(504);
      beforeNotes(r11App);
      r11App.store.updateCommsState('r11_sh_b', 'archived');
      fs.writeFileSync(tlFile, JSON.stringify([
        { message_id: 'ask-shared', thread_id: 'th-r11-shared', role: 'assistant', created_by: 'assistant', created_at: t0, text: '**Draft for Shared Alpha, Email**\nShared A body\n\n**Draft for Shared Beta, WhatsApp**\nShared B body' },
        { message_id: 'echo-shared', thread_id: 'th-r11-shared', role: 'user', created_by: 'user', created_at: echoAfter, text: 'Confirmed sent.' },
      ]));
      expect((await r11App.app.inject({
        url: '/api/comms/r11_sh_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r11-sh-2' },
      })).statusCode).toBe(409);

      // 4. Null-ID decision dispatch 6s before reservation whose echo lands 1s after still blocks false approval of A
      const { card: decNullCard } = r11App.store.upsertCard({
        fingerprint: 'r11-null-dec', kind: 'decision', workspace: 'test', priority: 'normal', basePriority: 'normal',
        score: 50, status: 'open', title: 'Decision Null', summary: 'Decision Null', body: 'Decision Null',
        recommendedDefault: null, defaultDeadlinePkt: null, dueAt: null, askMessageId: 'ask-null-dec',
        reversibleDefault: false, items: [{ ask: 'Confirm?', defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
        threadId: 'th-r11-null', threadTitle: 'Null Thread', threadLink: null, sourceRef: 't3:th-r11-null',
        sender: 'Agent', channel: 'T3', buriedTurns: 0, askCreatedAt: t0, snoozedUntil: null,
        resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {},
      });
      r11App.store.upsertCommsItem({
        id: 'r11_null_a', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Null Partner', subject: 'N', preview: 'Null body', fullText: 'Null body', sourceFile: null,
        sourceMessageId: 'ask-null-a', threadId: 'th-r11-null', threadLink: null, createdAt: t0, updatedAt: t0,
      });
      const sixSecBefore = new Date(Date.now() - 6_000).toISOString();
      r11App.store.recordDispatchedReply('th-r11-null', decNullCard.id, hashReplyText('Confirmed sent.'), sixSecBefore, null);
      spy.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'timeout', timedOut: true, failedBeforeDelivery: false });
      expect((await r11App.app.inject({
        url: '/api/comms/r11_null_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r11-null-1' },
      })).statusCode).toBe(504);
      beforeNotes(r11App);
      fs.writeFileSync(tlFile, JSON.stringify([
        { message_id: 'ask-null-a', thread_id: 'th-r11-null', role: 'assistant', created_by: 'assistant', created_at: t0, text: '**Draft for Null Partner, Email**\nNull body' },
        { message_id: 'delayed-null-echo', thread_id: 'th-r11-null', role: 'user', created_by: 'user', created_at: echoAfter, text: 'Confirmed sent.' },
      ]));
      expect((await r11App.app.inject({
        url: '/api/comms/r11_null_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r11-null-2' },
      })).statusCode).toBe(409);

      // 5. Failed forced retry preserves original uncertain receipt timestamp so delayed original echo still reconciles
      r11App.store.upsertCommsItem({
        id: 'r11_ts_a', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Timestamp Partner', subject: 'T', preview: 'TS body', fullText: 'TS body', sourceFile: null,
        sourceMessageId: 'ask-ts-a', threadId: 'th-r11-ts', threadLink: null, createdAt: t0, updatedAt: t0,
      });
      fs.writeFileSync(tlFile, '[]');
      spy.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'timeout', timedOut: true, failedBeforeDelivery: false });
      expect((await r11App.app.inject({
        url: '/api/comms/r11_ts_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r11-ts-1' },
      })).statusCode).toBe(504);
      beforeNotes(r11App);
      const originalEchoAt = new Date(Date.now() + 10).toISOString();
      await new Promise((r) => setTimeout(r, 60));
      spy.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'spawn ENOENT', timedOut: false, failedBeforeDelivery: true });
      expect((await r11App.app.inject({
        url: '/api/comms/r11_ts_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', confirmNotDelivered: true, clientRequestId: 'r11-ts-2' },
      })).statusCode).toBe(502);
      fs.writeFileSync(tlFile, JSON.stringify([
        { message_id: 'ask-ts-a', thread_id: 'th-r11-ts', role: 'assistant', created_by: 'assistant', created_at: t0, text: '**Draft for Timestamp Partner, Email**\nTS body' },
        { message_id: 'echo-ts-orig', thread_id: 'th-r11-ts', role: 'user', created_by: 'user', created_at: originalEchoAt, text: 'Sent message to Timestamp Partner.' },
      ]));
      const dispatchesBeforeTs = spy.mock.calls.length;
      const rTsReconcile = await r11App.app.inject({
        url: '/api/comms/r11_ts_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r11-ts-3' },
      });
      expect(rTsReconcile.statusCode).toBe(200);
      expect(spy.mock.calls.length).toBe(dispatchesBeforeTs);
    } finally {
      spy.mockRestore();
      await r11App.app.close();
    }

    // 6. Decision deferrals: bolded and plain deferrals stay open; bolded concrete answer closes
    expect(isGeneralFollowUp('Decision 1: Not yet.')).toBe(true);
    expect(isGeneralFollowUp('Decision 1: **Not decided yet**.')).toBe(true);
    expect(isGeneralFollowUp('Decision 1: **Still thinking about it.**')).toBe(true);
    expect(isGeneralFollowUp('Not ready to approve yet')).toBe(true);
    expect(isGeneralFollowUp('Decision 1: B. Wait until Monday to start.')).toBe(false);
    expect(isGeneralFollowUp('Decision 1: **B**. Wait until Monday to start.')).toBe(false);

    // 7. Conditional approvals stay needs_reply while real/past-perfect approvals + future send resolve
    const commsTeam = (ask: string, reply: string) =>
      classifyCommsAttention({
        channel: 'WhatsApp',
        operatorNames: ['Operator'],
        teamMemberNames: ['Teammate'],
        parsed: {
          messages: [
            { id: '1', sender: 'Client', text: ask, isOperator: false, sentAt: t0 },
            { id: '2', sender: 'Teammate', text: reply, isOperator: false, sentAt: t1 },
          ],
          lastSender: 'Teammate', lastLine: reply, isOperatorLast: false,
          tailBlock: `Client: ${ask}\nTeammate: ${reply}`,
        },
      });
    expect(commsTeam('Can you approve the PO?', 'If approved, the PO will be sent at 5pm').state).toBe('needs_reply');
    expect(commsTeam('Can you approve the PO?', 'The PO will be sent once approved').state).toBe('needs_reply');
    expect(commsTeam('Can you approve the PO?', 'The PO will be sent once finance has approved it').state).toBe('needs_reply');
    expect(commsTeam('Can you approve the PO?', "It will be sent once I've approved it").state).toBe('needs_reply');
    expect(commsTeam('Can you approve the PO?', "It isn't approved yet, the PO will be sent at 5pm").state).toBe('needs_reply');
    expect(commsTeam('Can you approve the PO?', 'Had the PO been approved, we would have sent it').state).toBe('needs_reply');
    expect(commsTeam('Can you approve the PO?', 'We would have sent it had the PO been approved.').state).toBe('needs_reply');
    expect(commsTeam('Can you approve the PO?', 'We would have sent it had the PO been signed off.').state).toBe('needs_reply');
    expect(commsTeam('Can you approve the PO?', 'Approved, the PO will be sent at 5pm').waitReason).toBe('handled_by_team');
    expect(commsTeam('Can you approve the PO?', 'I had already approved the PO. It will be sent at 5pm.').waitReason).toBe('handled_by_team');
    expect(commsTeam('Can you approve the PO?', 'I had it approved this morning.').waitReason).toBe('handled_by_team');
    expect(commsTeam('Can you approve the PO?', 'The PO had already been approved. It will be sent at 5pm.').waitReason).toBe('handled_by_team');
    expect(commsTeam('Can you approve the PO?', 'The PO had  already been approved. It will be sent at 5pm.').waitReason).toBe('handled_by_team');
    expect(commsTeam('Can you approve the PO?', 'The PO had since been approved. It will be sent at 5pm.').waitReason).toBe('handled_by_team');

    // 7b. Delayed (121s+) null-ID other-card echo and "Draft for Alpha (Email):" revision reconciliation
    const r12App = await createApp({
      disableTimer: true,
      dbPath: ':memory:',
      uploadsDir: file('uploads'),
      configOverride: {
        t3DataDir: directory,
        t3HistoryBin: r11Reader,
        t3CliBin: file('dispatch.cjs'),
        vaultDir: directory,
        apiToken: null,
        workspaces,
        operatorNames: ['Operator'],
        excludeThreadTitlePatterns: ['secret excluded'],
        metaThreadTitlePatterns: [],
      },
    });
    const spy12 = vi.spyOn(dispatch, 'dispatchToT3Thread');
    try {
      const { card: dec12 } = r12App.store.upsertCard({
        fingerprint: 'r12-dec-121', kind: 'decision', workspace: 'test', priority: 'normal', basePriority: 'normal',
        score: 50, status: 'open', title: 'Dec 121', summary: 'Dec 121', body: 'Dec 121',
        recommendedDefault: null, defaultDeadlinePkt: null, dueAt: null, askMessageId: 'ask-dec-121',
        reversibleDefault: false, items: [{ ask: 'Confirm?', defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
        threadId: 'th-r12-121', threadTitle: 'T121', threadLink: null, sourceRef: 't3:th-r12-121',
        sender: 'Agent', channel: 'T3', buriedTurns: 0, askCreatedAt: t0, snoozedUntil: null,
        resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {},
      });
      r12App.store.upsertCommsItem({
        id: 'r12_121_a', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Delayed Partner', subject: 'D', preview: 'D body', fullText: 'D body', sourceFile: null,
        sourceMessageId: 'ask-121-a', threadId: 'th-r12-121', threadLink: null, createdAt: t0, updatedAt: t0,
      });
      spy12.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'timeout', timedOut: true, failedBeforeDelivery: false });
      expect((await r12App.app.inject({
        url: '/api/comms/r12_121_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r12-121-1' },
      })).statusCode).toBe(504);
      beforeNotes(r12App);
      const dispAt = Date.now();
      r12App.store.recordDispatchedReply('th-r12-121', dec12.id, hashReplyText('Confirmed sent.'), new Date(dispAt).toISOString(), null);
      fs.writeFileSync(tlFile, JSON.stringify([
        { message_id: 'ask-121-a', thread_id: 'th-r12-121', role: 'assistant', created_by: 'assistant', created_at: t0, text: '**Draft for Delayed Partner, Email**\nD body' },
        { message_id: 'echo-121s', thread_id: 'th-r12-121', role: 'user', created_by: 'user', created_at: new Date(dispAt + 121_000).toISOString(), text: 'Confirmed sent.' },
      ]));
      expect((await r12App.app.inject({
        url: '/api/comms/r12_121_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r12-121-2' },
      })).statusCode).toBe(409);

      // "Draft for Alpha (Email):" followed by "Revise the draft for Alpha: ..." cleanly reconciles new draft
      r12App.store.upsertCommsItem({
        id: 'r12_paren_a', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Alpha', subject: 'P', preview: 'Paren v2', fullText: 'Paren v2', sourceFile: null,
        sourceMessageId: 'ask-paren-v2', threadId: 'th-r12-paren', threadLink: null, createdAt: t1, updatedAt: t1,
      });
      spy12.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'timeout', timedOut: true, failedBeforeDelivery: false });
      expect((await r12App.app.inject({
        url: '/api/comms/r12_paren_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r12-p-1' },
      })).statusCode).toBe(504);
      beforeNotes(r12App);
      const parenEchoAt = new Date(Date.now() + 1_000).toISOString();
      fs.writeFileSync(tlFile, JSON.stringify([
        { message_id: 'ask-paren-v1', thread_id: 'th-r12-paren', role: 'assistant', created_by: 'assistant', created_at: t0, text: 'Draft for Alpha (Email): Old body v1' },
        { message_id: 'rev-paren', thread_id: 'th-r12-paren', role: 'user', created_by: 'user', created_at: t0, text: 'Revise the draft for Alpha: tighten the opening' },
        { message_id: 'ask-paren-v2', thread_id: 'th-r12-paren', role: 'assistant', created_by: 'assistant', created_at: t1, text: 'Draft for Alpha (Email): Paren v2' },
        { message_id: 'echo-paren', thread_id: 'th-r12-paren', role: 'user', created_by: 'user', created_at: parenEchoAt, text: 'Sent message to Alpha.' },
      ]));
      const dispatchesBeforeParen = spy12.mock.calls.length;
      const rParen = await r12App.app.inject({
        url: '/api/comms/r12_paren_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r12-p-2' },
      });
      expect(rParen.statusCode).toBe(200);
      expect(spy12.mock.calls.length).toBe(dispatchesBeforeParen);

      // Same contact across Email + WhatsApp in one prior message must NOT collapse into 1 contact
      r12App.store.upsertCommsItem({
        id: 'r13_samec_a', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Target Co', subject: 'S', preview: 'Target body', fullText: 'Target body', sourceFile: null,
        sourceMessageId: 'ask-samec-a', threadId: 'th-r13-samec', threadLink: null, createdAt: t1, updatedAt: t1,
      });
      spy12.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'timeout', timedOut: true, failedBeforeDelivery: false });
      expect((await r12App.app.inject({
        url: '/api/comms/r13_samec_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r13-sc-1' },
      })).statusCode).toBe(504);
      beforeNotes(r12App);
      fs.writeFileSync(tlFile, JSON.stringify([
        { message_id: 'ask-samec-prior', thread_id: 'th-r13-samec', role: 'assistant', created_by: 'assistant', created_at: t0, text: 'Draft for Alpha (Email): Email body\nDraft for Alpha (WhatsApp): WA body' },
        { message_id: 'confirm-samec-one', thread_id: 'th-r13-samec', role: 'user', created_by: 'user', created_at: t0, text: 'Sent message to Alpha.' },
        { message_id: 'ask-samec-a', thread_id: 'th-r13-samec', role: 'assistant', created_by: 'assistant', created_at: t1, text: '**Draft for Target Co, Email**\nTarget body' },
        { message_id: 'echo-samec-a', thread_id: 'th-r13-samec', role: 'user', created_by: 'user', created_at: parenEchoAt, text: 'Sent message to Target Co.' },
      ]));
      expect((await r12App.app.inject({
        url: '/api/comms/r13_samec_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r13-sc-2' },
      })).statusCode).toBe(409);

      // An older null-ID other-card dispatch whose echo already appeared earlier does NOT poison a later genuine confirm
      const { card: decOld } = r12App.store.upsertCard({
        fingerprint: 'r13-dec-old', kind: 'decision', workspace: 'test', priority: 'normal', basePriority: 'normal',
        score: 50, status: 'open', title: 'Old Dec', summary: 'Old Dec', body: 'Old Dec',
        recommendedDefault: null, defaultDeadlinePkt: null, dueAt: null, askMessageId: 'ask-old-dec',
        reversibleDefault: false, items: [{ ask: 'Confirm?', defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
        threadId: 'th-r13-old', threadTitle: 'Old', threadLink: null, sourceRef: 't3:th-r13-old',
        sender: 'Agent', channel: 'T3', buriedTurns: 0, askCreatedAt: t0, snoozedUntil: null,
        resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {},
      });
      r12App.store.recordDispatchedReply('th-r13-old', decOld.id, hashReplyText('Confirmed sent.'), t0, null);
      r12App.store.upsertCommsItem({
        id: 'r13_old_a', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Later Partner', subject: 'L', preview: 'Later body', fullText: 'Later body', sourceFile: null,
        sourceMessageId: 'ask-old-a', threadId: 'th-r13-old', threadLink: null, createdAt: t1, updatedAt: t1,
      });
      spy12.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'timeout', timedOut: true, failedBeforeDelivery: false });
      expect((await r12App.app.inject({
        url: '/api/comms/r13_old_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r13-old-1' },
      })).statusCode).toBe(504);
      beforeNotes(r12App);
      const laterEchoAt = new Date(Date.now() + 1_000).toISOString();
      fs.writeFileSync(tlFile, JSON.stringify([
        { message_id: 'echo-old-dec', thread_id: 'th-r13-old', role: 'user', created_by: 'user', created_at: t0, text: 'Confirmed sent.' },
        { message_id: 'ask-old-a', thread_id: 'th-r13-old', role: 'assistant', created_by: 'assistant', created_at: t1, text: '**Draft for Later Partner, Email**\nLater body' },
        { message_id: 'echo-old-a', thread_id: 'th-r13-old', role: 'user', created_by: 'user', created_at: laterEchoAt, text: 'Confirmed sent.' },
      ]));
      const dispatchesBeforeOld = spy12.mock.calls.length;
      const rOldOk = await r12App.app.inject({
        url: '/api/comms/r13_old_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r13-old-2' },
      });
      expect(rOldOk.statusCode).toBe(200);
      expect(spy12.mock.calls.length).toBe(dispatchesBeforeOld);

      // Exact-ID echo must NOT consume a separate null-ID dispatch from another card
      r12App.store.recordDispatchedReply('th-r14-mixid', decOld.id, hashReplyText('Confirmed sent.'), t0, 'echo-known-id');
      r12App.store.recordDispatchedReply('th-r14-mixid', decOld.id, hashReplyText('Confirmed sent.'), t0, null);
      r12App.store.upsertCommsItem({
        id: 'r14_mixid_a', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'MixId Partner', subject: 'M', preview: 'MixId body', fullText: 'MixId body', sourceFile: null,
        sourceMessageId: 'ask-mixid-a', threadId: 'th-r14-mixid', threadLink: null, createdAt: t1, updatedAt: t1,
      });
      spy12.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'timeout', timedOut: true, failedBeforeDelivery: false });
      expect((await r12App.app.inject({
        url: '/api/comms/r14_mixid_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r14-mid-1' },
      })).statusCode).toBe(504);
      beforeNotes(r12App);
      fs.writeFileSync(tlFile, JSON.stringify([
        { message_id: 'echo-known-id', thread_id: 'th-r14-mixid', role: 'user', created_by: 'user', created_at: t0, text: 'Confirmed sent.' },
        { message_id: 'ask-mixid-a', thread_id: 'th-r14-mixid', role: 'assistant', created_by: 'assistant', created_at: t1, text: '**Draft for MixId Partner, Email**\nMixId body' },
        { message_id: 'echo-delayed-null', thread_id: 'th-r14-mixid', role: 'user', created_by: 'user', created_at: laterEchoAt, text: 'Confirmed sent.' },
      ]));
      expect((await r12App.app.inject({
        url: '/api/comms/r14_mixid_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r14-mid-2' },
      })).statusCode).toBe(409);

      // Mixed structured + plain-text drafts in one assistant message must count both contacts
      r12App.store.upsertCommsItem({
        id: 'r14_mixfmt_a', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Gamma Co', subject: 'G', preview: 'Gamma body', fullText: 'Gamma body', sourceFile: null,
        sourceMessageId: 'ask-mixfmt-a', threadId: 'th-r14-mixfmt', threadLink: null, createdAt: t1, updatedAt: t1,
      });
      spy12.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'timeout', timedOut: true, failedBeforeDelivery: false });
      expect((await r12App.app.inject({
        url: '/api/comms/r14_mixfmt_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r14-mf-1' },
      })).statusCode).toBe(504);
      beforeNotes(r12App);
      fs.writeFileSync(tlFile, JSON.stringify([
        { message_id: 'ask-mixfmt-prior', thread_id: 'th-r14-mixfmt', role: 'assistant', created_by: 'assistant', created_at: t0, text: '**Draft for Alpha, Email**\nHello Alpha body.\n\nDraft for Beta (WhatsApp): Hello Beta body.' },
        { message_id: 'confirm-mixfmt-one', thread_id: 'th-r14-mixfmt', role: 'user', created_by: 'user', created_at: t0, text: 'Confirmed sent.' },
        { message_id: 'ask-mixfmt-a', thread_id: 'th-r14-mixfmt', role: 'assistant', created_by: 'assistant', created_at: t1, text: '**Draft for Gamma Co, Email**\nGamma body' },
        { message_id: 'echo-mixfmt-a', thread_id: 'th-r14-mixfmt', role: 'user', created_by: 'user', created_at: laterEchoAt, text: 'Sent message to Gamma Co.' },
      ]));
      expect((await r12App.app.inject({
        url: '/api/comms/r14_mixfmt_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r14-mf-2' },
      })).statusCode).toBe(409);

      // Inline **Draft for Alpha, Email** Hello Alpha. (uncounted by extractDraftBlocks) + plain Beta draft counts both
      r12App.store.upsertCommsItem({
        id: 'r15_inline_a', workspace: 'test', channel: 'Email', direction: 'outbound_draft', state: 'pending_review',
        contact: 'Delta Co', subject: 'D', preview: 'Delta body', fullText: 'Delta body', sourceFile: null,
        sourceMessageId: 'ask-inline-a', threadId: 'th-r15-inline', threadLink: null, createdAt: t1, updatedAt: t1,
      });
      spy12.mockResolvedValueOnce({ ok: false, stdout: '', stderr: 'timeout', timedOut: true, failedBeforeDelivery: false });
      expect((await r12App.app.inject({
        url: '/api/comms/r15_inline_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r15-in-1' },
      })).statusCode).toBe(504);
      beforeNotes(r12App);
      fs.writeFileSync(tlFile, JSON.stringify([
        { message_id: 'ask-inline-prior', thread_id: 'th-r15-inline', role: 'assistant', created_by: 'assistant', created_at: t0, text: '**Draft for Alpha, Email** Hello Alpha.\nDraft for Beta (WhatsApp): Hello Beta.' },
        { message_id: 'confirm-inline-one', thread_id: 'th-r15-inline', role: 'user', created_by: 'user', created_at: t0, text: 'Confirmed sent.' },
        { message_id: 'ask-inline-a', thread_id: 'th-r15-inline', role: 'assistant', created_by: 'assistant', created_at: t1, text: '**Draft for Delta Co, Email**\nDelta body' },
        { message_id: 'echo-inline-a', thread_id: 'th-r15-inline', role: 'user', created_by: 'user', created_at: laterEchoAt, text: 'Sent message to Delta Co.' },
      ]));
      expect((await r12App.app.inject({
        url: '/api/comms/r15_inline_a/confirm', method: 'POST',
        payload: { action: 'approved_sent', clientRequestId: 'r15-in-2' },
      })).statusCode).toBe(409);
    } finally {
      spy12.mockRestore();
      await r12App.app.close();
    }

    // 8. Compact repo:other/repo label stays open
    const { cardResolutions } = await import('../services/card-dedup.js');
    const prCompact = {
      fingerprint: 'pr-compact', kind: 'decision' as const, workspace: 'test', priority: 'normal' as const,
      basePriority: 'normal' as const, score: 50, status: 'open' as const,
      title: 'Please merge [PR #42 repo:other/repo](https://github.com/org/fake/pull/42)',
      summary: 'Please merge [PR #42 repo:other/repo](https://github.com/org/fake/pull/42)',
      body: 'Please merge [PR #42 repo:other/repo](https://github.com/org/fake/pull/42)',
      recommendedDefault: null, defaultDeadlinePkt: null, dueAt: null, askMessageId: 'pr-compact',
      reversibleDefault: false,
      items: [{ ask: 'Please merge [PR #42 repo:other/repo](https://github.com/org/fake/pull/42)', defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
      threadId: 'th-r11-pr', threadTitle: 'PR', threadLink: null, sourceRef: 't3:th-r11-pr',
      sender: 'Agent', channel: 'T3', buriedTurns: 0, askCreatedAt: t0, snoozedUntil: null,
      resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {},
    };
    const merged = new Map([['th-r11-pr', [{ repository: 'org/fake', number: 42, state: 'MERGED' }]]]);
    expect(cardResolutions([prCompact], merged).get(prCompact)).toBeUndefined();
  });
});
