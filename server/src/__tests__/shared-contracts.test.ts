import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  CONNECTOR_CATEGORIES, CONNECTOR_SEND_POLICIES, CONNECTOR_STATUSES, type ConnectorsOverviewResponse,
} from '@dusk/shared/types';
import { dashboardSnapshotSchema, healthResponseSchema, onboardingStateSchema } from '@dusk/shared/schemas';
import { CONNECTOR_CATALOG } from '../connectors/catalog.js';
import { createApp } from '../index.js';

const NOW = '2026-12-20T09:00:00.000Z';

let dir: string;
let running: Awaited<ReturnType<typeof createApp>>;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-contracts-'));
  vi.stubEnv('COMMAND_INBOX_CONFIG', path.join(dir, 'none.json'));
  // Projects are sent only on a computer with T3's history reader.
  const reader = path.join(dir, 't3-history');
  fs.writeFileSync(reader, '');
  running = await createApp({
    dbPath: ':memory:', disableTimer: true, webDistDir: path.join(dir, 'no-web-build'),
    configOverride: { t3EnvironmentId: 'env-test', t3DataDir: dir, t3HistoryBin: reader, wattsonDir: '', vaultDir: '', t3WatchEntry: '' },
  });
});

afterEach(async () => {
  await running.app.close();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** One row of everything a snapshot can hold, with its optional fields filled in. */
function fillStore() {
  const { store } = running;
  const run = { runId: 'run-1', status: 'running', startedAt: NOW, provider: 'claude' } as const;
  store.upsertCard({
    fingerprint: 'ask-1', kind: 'decision', workspace: 'workspace-a', priority: 'high', basePriority: 'normal', score: 80,
    status: 'open', title: 'Pick a region', summary: 'Pick a region', body: 'Which region?', recommendedDefault: 'eu-west-1',
    defaultDeadlinePkt: '18:00', dueAt: NOW, askMessageId: 'msg-1', reversibleDefault: true,
    items: [{
      itemNumber: 1, ask: 'Which region?', context: 'For the new bucket', defaultAction: 'eu-west-1', hasDefault: true,
      reversible: true, sensitive: false, deadlinePkt: '18:00', deadlineAt: NOW,
    }],
    threadId: 'thread-1', threadTitle: 'Storage', threadLink: 't3://thread-1', sourceRef: null, sender: 'Agent', channel: 'T3',
    buriedTurns: 2, askCreatedAt: NOW, snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: ['rule-1'],
    metadata: { answeredDecisions: {} },
  });
  store.replaceWorkstreams([{
    id: 'thread-1', workspace: 'workspace-a', title: 'Storage', threadId: 'thread-1', threadLink: 't3://thread-1', status: 'needs_you',
    activeProvider: 'claude', activeModel: 'model-a', activeEffort: 'high', activeOptions: { effort: 'high' }, activeRun: run, lane: 'min',
    blockedOnMeCount: 1, waitingOnOthersCount: 0, hasActiveRun: true, runningWorkersCount: 1, itemCount: 12, compactionRisk: false,
    openPrs: [{
      repository: 'org/app', number: 7, url: 'https://github.com/org/app/pull/7', state: 'open', waitingOn: 'review', title: 'Add bucket',
      headBranch: 'feat/bucket', isDraft: false, checksState: 'passing', reviewDecision: 'approved', mergeability: 'clean',
      additions: 3, deletions: 1, changedFiles: 2, updatedAt: NOW,
    }],
    blockedOnMeSummary: ['Pick a region'], waitingOnOthersSummary: [], runningSummary: ['Tests'], lastActivityAt: NOW,
  }]);
  store.replaceProjects([{ id: 'p1', title: 'App', workspace: 'workspace-a', defaultProvider: 'claude', defaultModel: null }]);
  store.upsertCommsItem({
    id: 'comms-1', workspace: 'workspace-b', channel: 'Email', direction: 'inbound', state: 'needs_reply', conversationKey: 'thread-a',
    sourceMessageId: 'mail-1', lastInboundAt: NOW, lastActivityAt: NOW, waitReason: null, contact: 'Contact A', subject: 'Launch',
    preview: 'Can we launch?', fullText: 'Can we launch?', sourceFile: 'mail.md', threadId: null, threadLink: null,
    messages: [{
      id: 'm1', sender: 'Contact A', isOperator: false, sentAt: NOW, text: 'Can we launch?', external: true, automatedEvidence: false,
      truncated: false, syntheticId: false,
    }],
    createdAt: NOW, updatedAt: NOW,
  });
  store.replaceHealthChecks([{
    id: 'connector:linear', category: 'connector', name: 'Linear', state: 'degraded', summary: 'Slow', detail: 'p95 4s',
    repairHint: 'Wait', lastCheckedAt: NOW, lastSuccessAt: null,
  }]);
  store.replaceSubscriptions([{
    id: 'sub-1', name: 'acct-a', provider: 'claude', providerId: 'claude_a', state: 'limited', canServe: false, quotaExhausted: true,
    fiveHourPct: 100, sevenDayPct: 60, fiveHourResetsAt: NOW, sevenDayResetsAt: null, runs24h: 4, failedRuns24h: 1, routingOrder: 1,
    isLastResort: false, updatedAt: NOW,
  }]);
  store.replaceTrackerItems('linear', [{
    id: 'linear-1', source: 'linear', workspace: 'workspace-b', issueKey: 'OPS-1', title: 'Rotate key', stateName: 'Todo',
    stateGroup: 'unstarted', priority: 'urgent', assigneeName: 'Sample Person', ownerBucket: 'me', dueDate: '2026-12-20', isOverdue: false,
    isDueToday: true, url: 'https://linear.app/org/issue/OPS-1', projectName: 'Ops', updatedAt: NOW,
  }]);
  store.addRule({
    workspace: null, ruleType: 'boost', matchField: 'keyword', matchValue: 'launch', priorityOverride: 'high', reason: 'Launch week', active: true,
  });
  store.recordAudit({ action: 'card_done', targetType: 'card', targetId: 'ask-1', summary: 'Closed', detail: null });
  store.setMeta('last_synced_at', NOW);
}

it('answers with nothing the shared schemas do not describe', async () => {
  fillStore();
  const snapshot = (await running.app.inject({ method: 'GET', url: '/api/snapshot' })).json();
  for (const list of ['cards', 'workstreams', 'projects', 'comms', 'people', 'health', 'subscriptions', 'trackers', 'rules', 'recentAudit']) {
    expect(snapshot[list].length, list).toBeGreaterThan(0);
  }
  // Parsing drops a field the schema does not know, so equality proves that no field is missing from it.
  // The one exception is on purpose: the browser does not need a workspace's routing patterns, nor
  // the mark on the workspace that takes what no pattern names.
  const { threadTitlePatterns, commsFilePatterns, trackerSources, fallback: _fallback, ...summary } = snapshot.workspaces[0];
  expect([threadTitlePatterns, commsFilePatterns, trackerSources].every(Array.isArray)).toBe(true);
  const parsed = dashboardSnapshotSchema.parse(snapshot);
  expect(parsed.workspaces[0]).toEqual(summary);
  expect({ ...parsed, workspaces: [] }).toEqual({ ...snapshot, workspaces: [] });

  const health = (await running.app.inject({ method: 'GET', url: '/api/health' })).json();
  expect(healthResponseSchema.parse(health)).toEqual(health);
});

it('drops a credential that was attached to a row by mistake', () => {
  fillStore();
  const snapshot = running.sync.buildSnapshot();
  const leaking = { ...snapshot, apiToken: 'secret', workspaces: snapshot.workspaces.map((ws) => ({ ...ws, token: 'secret' })) };
  expect(snapshot.workspaces.length).toBeGreaterThan(0);
  expect(JSON.stringify(dashboardSnapshotSchema.parse(leaking))).not.toContain('secret');
});

it('sends the onboarding record in exactly its shared shape, but for one empty list', async () => {
  const { state } = (await running.app.inject({ method: 'GET', url: '/api/onboarding/state' })).json();
  expect(state.status).toBeDefined();
  // A page of an earlier build takes no answer without this list.
  const { workspaceOverrides, ...preferences } = state.preferences;
  expect(workspaceOverrides).toEqual([]);
  expect(onboardingStateSchema.parse(state)).toEqual({ ...state, preferences });
});

it('describes each connector with the shared vocabulary and no credential', async () => {
  const overview = (await running.app.inject({ method: 'GET', url: '/api/connectors' })).json() as ConnectorsOverviewResponse;
  expect(overview.connectors.map((c) => c.id).sort()).toEqual(CONNECTOR_CATALOG.map((entry) => entry.id).sort());
  for (const connector of overview.connectors) {
    expect(CONNECTOR_CATEGORIES, connector.id).toContain(connector.category);
    expect(CONNECTOR_SEND_POLICIES, connector.id).toContain(connector.sendPolicy);
    expect(CONNECTOR_STATUSES, connector.id).toContain(connector.status);
  }
  expect(running.sync.buildSnapshot().workspaces.map((ws) => ws.id)).toContain(overview.defaultWorkspaceId);
  expect(JSON.stringify(overview)).not.toMatch(/accessToken|refreshToken|client_secret|clientSecret/i);
});
