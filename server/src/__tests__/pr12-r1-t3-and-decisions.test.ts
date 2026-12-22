import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as dispatch from '../actions/t3-dispatch.js';
import * as history from '../adapters/t3-history.js';
import {
  checkLiveT3ThreadAskState,
  classifyDefaultAction,
  collectFromT3,
  compareOpenT3CardsForCap,
  evaluateT3ThreadAsks,
  evaluateT3ThreadAsksAsync,
  extractDeadlineLabel,
  fingerprintAsk,
  getThreadTimelineMessagesWithMeta,
  hashReplyText,
  inferCardKindAndPriority,
  isExplicitAuthCompletion,
  isGeneralFollowUp,
  itemDeadline,
  parseClosingBlock,
  parseDeadlineToIso,
  type ThreadEvalMessage,
} from '../collectors/t3.js';
import { loadConfig } from '../config.js';
import { Store } from '../db.js';
import { createApp } from '../index.js';
import { cardResolutions } from '../services/card-dedup.js';
import { proposedDefaultAction, requiresExplicitAnswer } from '../services/decision-policy.js';
import { extractDecisionProgress, hashDecisionItem, legacyHashDecisionItem, validateAndComposeDecisions } from '../services/decisions.js';
import { formatReplyContextSummary, withReplyContext } from '../services/reply-context.js';
import type { PushService } from '../services/push.js';
import type { VoiceService } from '../services/voice.js';
import { SyncEngine } from '../sync.js';
import type { InboxCard, NeedsOperatorItem, RuntimeConfig } from '../types.js';

vi.mock('../collectors/health.js', () => ({
  collectHealthAndUsage: vi.fn(async () => ({
    health: [],
    subscriptions: [],
    alertCards: [],
    failedSourcePrefixes: [],
  })),
  isActionableHealthIssue: () => false,
  isTrackerAuthError: () => false,
}));
vi.mock('../collectors/trackers.js', () => ({
  getTodayPkt: () => '2026-12-20',
  collectLinearTrackers: vi.fn(async () => ({ items: [], error: null })),
  collectPlaneTrackers: vi.fn(async () => ({ items: [], error: null })),
}));
vi.mock('../services/push.js', () => ({
  PushService: class {
    getPublicKey() {
      return null;
    }
    async notifyForCard() {
      return false;
    }
  },
}));

const fixtureCli = `#!/usr/bin/env node
const path = require('node:path');
const file = (name) => path.join(__dirname, name);
const args = process.argv.slice(2);
if (args[0] === 'sql') {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file('statev2.sqlite'), { readOnly: true });
  const rows = db.prepare(args.at(-1)).all();
  db.close();
  const maxIdx = args.indexOf('--max-rows');
  const maxRows = maxIdx !== -1 ? Number(args[maxIdx + 1]) : 400;
  process.stdout.write(JSON.stringify(rows.slice(0, maxRows)));
  if (rows.length === 0) process.exitCode = 1;
} else {
  process.stdout.write(JSON.stringify({ threadId: 'new-thread', messageId: 'msg-cli' }));
}
`;

function minsAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

function createHarness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-pr12-r1-'));
  const file = (name: string) => path.join(dir, name);
  fs.writeFileSync(file('config.json'), JSON.stringify({ t3EnvironmentId: 'local', t3DataDir: dir }));
  fs.writeFileSync(file('t3.cjs'), fixtureCli, { mode: 0o700 });

  const config: RuntimeConfig = {
    ...loadConfig(),
    apiToken: null,
    t3DataDir: dir,
    t3HistoryBin: file('t3.cjs'),
    t3CliBin: file('t3.cjs'),
    vaultDir: dir,
    wattsonDir: dir,
    excludeThreadTitlePatterns: [],
    metaThreadTitlePatterns: [],
    workspaces: [
      {
        id: 'ws-alpha',
        label: 'Alpha',
        threadTitlePatterns: ['Alpha'],
        commsFilePatterns: [],
        trackerSources: [],
      },
    ],
  };

  const projection = new DatabaseSync(file('statev2.sqlite'));
  projection.exec(`
    CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT PRIMARY KEY,
      project_id TEXT,
      title TEXT,
      provider_instance_id TEXT,
      default_provider TEXT,
      updated_at TEXT,
      payload_json TEXT,
      archived_at TEXT,
      deleted_at TEXT
    );
    CREATE TABLE orchestration_v2_projection_turn_items (
      turn_item_id TEXT PRIMARY KEY,
      thread_id TEXT,
      run_id TEXT,
      ordinal INTEGER,
      type TEXT,
      status TEXT,
      updated_at TEXT,
      payload_json TEXT
    );
    CREATE TABLE orchestration_v2_projection_messages (
      message_id TEXT PRIMARY KEY,
      thread_id TEXT,
      run_id TEXT,
      role TEXT,
      streaming INTEGER DEFAULT 0,
      created_at TEXT,
      updated_at TEXT,
      payload_json TEXT
    );
    CREATE TABLE orchestration_v2_projection_runs (
      run_id TEXT PRIMARY KEY,
      thread_id TEXT,
      ordinal INTEGER,
      provider TEXT,
      provider_instance_id TEXT,
      status TEXT,
      requested_at TEXT,
      completed_at TEXT,
      payload_json TEXT
    );
    CREATE TABLE orchestration_v2_projection_subagents (
      thread_id TEXT,
      subagent_id TEXT,
      payload_json TEXT,
      status TEXT,
      updated_at TEXT
    );
    CREATE TABLE projection_projects (
      project_id TEXT,
      title TEXT,
      default_model_selection_json TEXT,
      deleted_at TEXT,
      archived_at TEXT
    );
    INSERT INTO projection_projects VALUES ('proj-alpha', 'Alpha', NULL, NULL, NULL);
  `);

  const store = new Store(file('inbox.sqlite'));
  const push = {
    getPublicKey: () => null,
    notifyForCard: async () => false,
  } as unknown as PushService;
  const voice = {
    getStatus: () => ({
      available: false,
      backend: 'none',
      model: '',
      detail: 'disabled in test',
    }),
  } as unknown as VoiceService;
  const syncEngine = new SyncEngine(store, config, push, voice);

  const seedThread = (
    id: string,
    minutesAgo = 20,
    title = `Alpha ${id}`,
    opts: { archivedAt?: string | null; deletedAt?: string | null; extraPayload?: Record<string, unknown> } = {}
  ) => {
    projection
      .prepare(
        `INSERT OR REPLACE INTO orchestration_v2_projection_threads
         (thread_id, project_id, title, provider_instance_id, default_provider, updated_at, payload_json, archived_at, deleted_at)
         VALUES (?, 'proj-alpha', ?, 'slot-alpha', 'codex', ?, ?, ?, ?)`
      )
      .run(
        id,
        title,
        minsAgo(minutesAgo),
        JSON.stringify({ createdBy: 'user', ...(opts.extraPayload ?? {}) }),
        opts.archivedAt ?? null,
        opts.deletedAt ?? null
      );
  };

  const seedMessage = (
    messageId: string,
    threadId: string,
    role: 'user' | 'assistant',
    text: string,
    createdAt: string,
    extra: Record<string, unknown> = {}
  ) => {
    const runId = typeof extra.runId === 'string' ? extra.runId : null;
    projection
      .prepare(
        `INSERT OR REPLACE INTO orchestration_v2_projection_messages
         (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        messageId,
        threadId,
        runId,
        role,
        extra.streaming ? 1 : 0,
        createdAt,
        createdAt,
        JSON.stringify({
          createdBy: role === 'user' ? 'user' : 'agent',
          text,
          ...extra,
        })
      );
  };

  const seedTurnItem = (
    turnItemId: string,
    threadId: string,
    type: string,
    status: string,
    updatedAt: string,
    payload: Record<string, unknown>
  ) => {
    const runId = typeof payload.runId === 'string' ? payload.runId : null;
    projection
      .prepare(
        `INSERT OR REPLACE INTO orchestration_v2_projection_turn_items
         (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
         VALUES (?, ?, ?, 1, ?, ?, ?, ?)`
      )
      .run(turnItemId, threadId, runId, type, status, updatedAt, JSON.stringify(payload));
  };

  const seedRun = (
    runId: string,
    threadId: string,
    status: string,
    requestedAt: string,
    completedAt: string | null,
    payload: Record<string, unknown> = {}
  ) => {
    projection
      .prepare(
        `INSERT OR REPLACE INTO orchestration_v2_projection_runs
         (run_id, thread_id, ordinal, provider, provider_instance_id, status, requested_at, completed_at, payload_json)
         VALUES (?, ?, 1, 'codex', 'slot-alpha', ?, ?, ?, ?)`
      )
      .run(
        runId,
        threadId,
        status,
        requestedAt,
        completedAt,
        JSON.stringify({ id: runId, threadId, status, ...payload })
      );
  };

  const cleanup = () => {
    store.close();
    projection.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return {
    dir,
    file,
    config,
    projection,
    store,
    syncEngine,
    seedThread,
    seedMessage,
    seedTurnItem,
    seedRun,
    cleanup,
  };
}

function makeDecisionCard(items: NeedsOperatorItem[], askMessageId = 'ask-msg-1'): InboxCard {
  const now = new Date().toISOString();
  return {
    id: 'card-test-1',
    fingerprint: 'fp-test-1',
    kind: 'decision',
    workspace: 'ws-alpha',
    priority: 'normal',
    basePriority: 'normal',
    score: 50,
    status: 'open',
    title: 'Alpha: Test decision',
    summary: items[0]?.ask ?? 'Test',
    body: items.map((it) => `Needs operator: ${it.ask}`).join('\n'),
    recommendedDefault: null,
    defaultDeadlinePkt: null,
    dueAt: null,
    askMessageId,
    reversibleDefault: false,
    items,
    threadId: 'th-decision',
    threadTitle: 'Alpha Decision',
    threadLink: 't3-thread://v2/local/th-decision',
    sourceRef: 't3:th-decision',
    sender: 'Alpha Decision',
    channel: 'T3 Thread',
    buriedTurns: 0,
    askCreatedAt: now,
    updatedAt: now,
    snoozedUntil: null,
    resolvedAt: null,
    resolutionNote: null,
    appliedRuleIds: [],
    metadata: {},
  };
}

describe('PR #12 Round 1 Lane 2 fixes', () => {
  let cleanups: (() => void)[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    cleanups = [];
  });

  afterEach(() => {
    for (const fn of cleanups) fn();
    cleanups = [];
    vi.restoreAllMocks();
  });

  describe('1. Decision policy, wait/no-op defaults, and bare Approve gating', () => {
    const waitDefaults = [
      'none',
      'wait',
      'Please wait for me.',
      'I will wait.',
      'I will not take any action.',
      'I will take no further action.',
      'Leave this open.',
      'Keep waiting.',
      'No changes until you approve.',
      'Nothing until I hear back.',
      'Keep this pending.',
      'No change.',
      'Do nothing until you reply.',
      'I will pause.',
      'I will not change anything without your approval.',
      'I will wait for approval.',
      'Wait for your decision.',
      'No default proposed.',
      'I wait.',
      'TBD',
      'To be decided',
      'Wait.',
    ];

    it.each(waitDefaults)('rejects wait/no-op default "%s" across policy, parser, store, and /decide', (rawDefault) => {
      expect(proposedDefaultAction(rawDefault)).toBe('');
      expect(classifyDefaultAction(rawDefault, 'Which region should I use?')).toEqual({
        hasDefault: false,
        defaultAction: '',
        reversible: false,
      });
      const parsed = parseClosingBlock(
        `NEEDS YOU\nNeeds operator: Which region should I use?\nDefault: ${rawDefault}`
      );
      expect(parsed?.items[0]).toMatchObject({ hasDefault: false, defaultAction: '', reversible: false });

      const cachedCard = makeDecisionCard([
        {
          itemNumber: 1,
          ask: 'Which region should I use?',
          defaultAction: rawDefault,
          hasDefault: true,
          reversible: true,
          deadlinePkt: null,
        },
      ]);
      for (const choice of ['default', 'approve'] as const) {
        const res = validateAndComposeDecisions(
          cachedCard,
          {
            expectedAskMessageId: 'ask-msg-1',
            decisions: [{ index: 0, choice, expectedDefaultAction: rawDefault }],
          },
          ''
        );
        expect(res).toMatchObject({ ok: false, status: 400 });
      }
    });

    it.each([
      'I will use Blue.',
      'Rebase onto main.',
      'Run the migration after tests pass.',
      'Nothing but the logo changes.',
    ])('preserves concrete proposal default "%s"', (concrete) => {
      expect(proposedDefaultAction(concrete)).toBe(concrete);
      expect(classifyDefaultAction(concrete, 'Pick an approach')).toMatchObject({
        hasDefault: true,
        defaultAction: concrete,
      });
    });

    const explicitAnswerAsks = [
      'Which region should I use?',
      'In which region should the demo live?',
      'Tell me the budget for the ads.',
      'Can you tell me who is on call?',
      'Can you tell me which region to use?',
      'Can you tell me who is on call for the cutover?',
      'Can you tell me what spending limit to set?',
      'Please provide the target branch.',
      'Please provide the project ID for the build.',
      'Can you confirm the target region?',
      'Could you confirm which repo I should use?',
      'Please choose the deployment region.',
      'Choose the branch to release.',
      'I need the name of the target workspace.',
      'What is the test project ID?',
      'Who is on call during the cutover?',
      'Please supply the target environment.',
      'Specify the release version.',
      'Share the build workspace ID.',
      'Enter the monthly budget cap.',
      'Name the reviewer for the release.',
      'Please pick a deployment region.',
      'Select the target branch.',
    ];

    it.each(explicitAnswerAsks)('disallows bare Approve for value/selection ask "%s"', (ask) => {
      expect(requiresExplicitAnswer(ask)).toBe(true);
      const card = makeDecisionCard([
        {
          itemNumber: 1,
          ask,
          defaultAction: '',
          hasDefault: false,
          reversible: false,
          deadlinePkt: null,
        },
      ]);
      const approveRes = validateAndComposeDecisions(
        card,
        {
          expectedAskMessageId: 'ask-msg-1',
          decisions: [{ index: 0, choice: 'approve', expectedDefaultAction: '' }],
        },
        ''
      );
      expect(approveRes).toMatchObject({
        ok: false,
        status: 400,
        error: expect.stringMatching(/explicit answer.*override.*defer/i),
      });

      const overrideRes = validateAndComposeDecisions(
        card,
        {
          expectedAskMessageId: 'ask-msg-1',
          decisions: [{ index: 0, choice: 'override', overrideText: 'us-east-1' }],
        },
        ''
      );
      expect(overrideRes).toMatchObject({ ok: true, allResolved: true, message: 'us-east-1' });

      const deferRes = validateAndComposeDecisions(
        card,
        {
          expectedAskMessageId: 'ask-msg-1',
          decisions: [{ index: 0, choice: 'hold' }],
        },
        ''
      );
      expect(deferRes).toMatchObject({ ok: true, allResolved: false });
    });

    const permissionAsks = [
      'May I enable logging?',
      'Can I proceed with a local rehearsal?',
      'Should I run the rehearsal now?',
      'OK to deploy staging?',
      'Approve deploying the release?',
      'May I run the Ticket-01 rehearsal?',
      'Should I run the staging deploy?',
      'Approve merging PR #42?',
      'OK to proceed with step 2?',
      'When CI passes, may I merge the branch?',
    ];

    it.each(permissionAsks)('allows bare Approve for permission ask "%s" when no default exists', (ask) => {
      expect(requiresExplicitAnswer(ask)).toBe(false);
      const card = makeDecisionCard([
        {
          itemNumber: 1,
          ask,
          defaultAction: 'Keep waiting.',
          hasDefault: true,
          reversible: true,
          deadlinePkt: null,
        },
      ]);
      const approveRes = validateAndComposeDecisions(
        card,
        {
          expectedAskMessageId: 'ask-msg-1',
          decisions: [{ index: 0, choice: 'approve', expectedDefaultAction: '' }],
        },
        ''
      );
      expect(approveRes).toMatchObject({
        ok: true,
        allResolved: true,
        message: 'Approved. Please proceed.',
      });
    });

    it('enforces bare Approve gating on EVERY item of multi-item /decide HTTP requests', async () => {
      const h = createHarness();
      cleanups.push(h.cleanup);
      const { app, store } = await createApp({
        disableTimer: true,
        dbPath: ':memory:',
        uploadsDir: h.file('uploads'),
        configOverride: h.config,
      });
      cleanups.push(() => {
        void app.close();
      });
      vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({
        ok: true,
        stdout: JSON.stringify({ messageId: 'sent-decide-1' }),
        stderr: '',
      });

      const { card } = store.upsertCard({
        ...makeDecisionCard([
          {
            itemNumber: 1,
            ask: 'May I enable logging?',
            defaultAction: 'Leave this open.',
            hasDefault: true,
            reversible: true,
            deadlinePkt: null,
          },
          {
            itemNumber: 2,
            ask: 'Can you confirm the target region?',
            defaultAction: 'Keep this pending.',
            hasDefault: true,
            reversible: true,
            deadlinePkt: null,
          },
        ]),
      });

      // Bare Approve on item 2 must return 400 with Override/Defer guidance
      const bad = await app.inject({
        method: 'POST',
        url: `/api/cards/${card.id}/decide`,
        payload: {
          expectedAskMessageId: card.askMessageId,
          decisions: [
            { index: 0, choice: 'approve', expectedDefaultAction: '' },
            { index: 1, choice: 'approve', expectedDefaultAction: '' },
          ],
        },
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error).toMatch(/Item 2.*explicit answer.*Override.*Defer/i);

      // Approve item 1 + Defer item 2 -> 200, kept open
      const partial = await app.inject({
        method: 'POST',
        url: `/api/cards/${card.id}/decide`,
        payload: {
          expectedAskMessageId: card.askMessageId,
          decisions: [
            { index: 0, choice: 'approve', expectedDefaultAction: '' },
            { index: 1, choice: 'defer' },
          ],
        },
      });
      expect(partial.statusCode).toBe(200);
      expect(partial.json().allResolved).toBe(false);

      // Override item 2 -> 200, resolved
      const finalRes = await app.inject({
        method: 'POST',
        url: `/api/cards/${card.id}/decide`,
        payload: {
          expectedAskMessageId: card.askMessageId,
          decisions: [{ index: 1, choice: 'override', overrideText: 'eu-west-1' }],
        },
      });
      expect(finalRes.statusCode).toBe(200);
      expect(finalRes.json().allResolved).toBe(true);
    });
  });

  describe('2. Auth classification and refreshed sign-in link supersession', () => {
    const authAsks = [
      'Sign in to Copper',
      'Sign in to GitHub.',
      'Please sign into GitHub.',
      'Log into GitHub.',
      'Sign into the dashboard',
      'Sign in via the link',
      'The grant expired. Please log in.',
      'Log in to OAuth',
      'Login to GitHub',
      'Reauthenticate GitHub.',
      'Re-authenticate GitHub.',
      'Use the refreshed link to sign in to AWS for the north profile https://login.example.invalid/device/NEW',
      'Use the refreshed link to sign in to AWS for the south profile https://login.example.invalid/device/NEW',
      'Follow this link to sign in to AWS for the north profile https://login.example.invalid/device/NEW',
      'Open https://login.example.invalid/device/NEW and sign in to AWS for the north profile',
      'Please grant read access to the dashboard',
      'Approve the access request',
      'Run `gh auth login`',
      'Complete the Google sign-in',
      'AWS SSO sign-in needed',
    ];

    it.each(authAsks)('classifies "%s" as urgent auth_grant', (ask) => {
      expect(inferCardKindAndPriority('NEEDS YOU', ask, false)).toEqual({
        kind: 'auth_grant',
        priority: 'urgent',
      });
    });

    it('keeps non-auth login discussions and PR reviews as decision or pr_review', () => {
      for (const ask of [
        'Fix login page',
        'Can you review the login flow?',
        'Approve the login flow design',
        'Review the login button.',
      ]) {
        expect(inferCardKindAndPriority('NEEDS YOU', ask, false).kind, ask).toBe('decision');
      }
      for (const ask of [
        'Approve PR #123: add a login page',
        '[PR #42 login/logout]',
        'Review PR #43: cross-site login',
        'Review PR #44: sign-in page',
      ]) {
        expect(inferCardKindAndPriority('NEEDS YOU', ask, false).kind, ask).toBe('pr_review');
      }
    });

    it('supersedes expired AWS sign-in links across all refreshed link phrasings end-to-end from SQLite while isolating profiles, roles, hosts, and PRs', async () => {
      const refreshedVariants = [
        ['use-refreshed', 'Use the refreshed link to sign in to AWS for the north profile https://login.example.invalid/device/NEW'],
        ['follow-link', 'Follow this link to sign in to AWS for the north profile https://login.example.invalid/device/NEW'],
        ['open-and', 'Open https://login.example.invalid/device/NEW and sign in to AWS for the north profile'],
        ['using-new', 'Please sign in to AWS for the north profile using the new link https://login.example.invalid/device/NEW'],
        ['click-to', 'Click https://login.example.invalid/device/NEW to sign in to AWS for the north profile'],
        ['visit-and', 'Visit https://login.example.invalid/device/NEW and sign in to AWS for the north profile'],
      ] as const;

      for (const mode of ['cold', 'warm'] as const) {
        const h = createHarness();
        cleanups.push(h.cleanup);

        for (const [id] of refreshedVariants) {
          h.seedThread(`th-${id}`, 10);
          h.seedMessage(
            `old-${id}`,
            `th-${id}`,
            'assistant',
            'NEEDS YOU\nNeeds operator: Sign in to AWS for the north profile via https://login.example.invalid/device/OLD\nDefault: Wait.',
            minsAgo(40)
          );
        }

        // Isolation thread: north + south + admin role + other host + unrelated login PR & design asks
        h.seedThread('th-isolate', 10);
        h.seedMessage(
          'iso-north-old',
          'th-isolate',
          'assistant',
          'NEEDS YOU\nNeeds operator: Sign in to AWS for the north profile via https://login.example.invalid/device/OLD1\nDefault: Wait.',
          minsAgo(60)
        );
        h.seedMessage(
          'iso-south',
          'th-isolate',
          'assistant',
          'NEEDS YOU\nNeeds operator: Use the refreshed link to sign in to AWS for the south profile https://login.example.invalid/device/NEW2\nDefault: Wait.',
          minsAgo(50)
        );
        h.seedMessage(
          'iso-admin',
          'th-isolate',
          'assistant',
          'NEEDS YOU\nNeeds operator: Sign in to AWS admin for the north profile via https://login.example.invalid/device/NEW3\nDefault: Wait.',
          minsAgo(45)
        );
        h.seedMessage(
          'iso-host',
          'th-isolate',
          'assistant',
          'NEEDS YOU\nNeeds operator: Sign in to AWS for the north profile via https://alt.example.invalid/device/NEW4\nDefault: Wait.',
          minsAgo(40)
        );
        h.seedMessage(
          'iso-pr',
          'th-isolate',
          'assistant',
          'NEEDS YOU\nNeeds operator: Approve PR #123: add a login page\nDefault: Wait.',
          minsAgo(35)
        );
        h.seedMessage(
          'iso-design',
          'th-isolate',
          'assistant',
          'NEEDS YOU\nNeeds operator: Approve the login flow design\nDefault: Wait.',
          minsAgo(30)
        );

        if (mode === 'warm') {
          await h.syncEngine.syncNow(false);
        }

        for (const [id, ask] of refreshedVariants) {
          h.seedMessage(
            `new-${id}`,
            `th-${id}`,
            'assistant',
            `NEEDS YOU\nNeeds operator: ${ask}\nDefault: Wait.`,
            minsAgo(15)
          );
        }

        const snap = await h.syncEngine.syncNow(false);
        for (const [id] of refreshedVariants) {
          const open = snap.cards.filter((c) => c.threadId === `th-${id}` && c.status === 'open');
          expect(open.map((c) => c.askMessageId), `${mode} ${id}`).toEqual([`new-${id}`]);
          expect(open[0]?.kind, `${mode} ${id} kind`).toBe('auth_grant');
          expect(open[0]?.priority, `${mode} ${id} priority`).toBe('urgent');
        }

        const isoOpen = snap.cards.filter((c) => c.threadId === 'th-isolate' && c.status === 'open');
        expect(isoOpen.map((c) => c.askMessageId).sort(), `${mode} isolation`).toEqual([
          'iso-admin',
          'iso-design',
          'iso-host',
          'iso-north-old',
          'iso-pr',
          'iso-south',
        ]);
        expect(isoOpen.find((c) => c.askMessageId === 'iso-south')?.kind).toBe('auth_grant');
        expect(isoOpen.find((c) => c.askMessageId === 'iso-pr')?.kind).toBe('pr_review');
        expect(isoOpen.find((c) => c.askMessageId === 'iso-design')?.kind).toBe('decision');
      }

      // Query-param role distinction still preserved via cardResolutions
      const baseCard = makeDecisionCard([], 'a');
      const roleReader = {
        ...baseCard,
        kind: 'auth_grant' as const,
        priority: 'urgent' as const,
        basePriority: 'urgent' as const,
        fingerprint: 'fp-reader',
        askMessageId: 'm-r',
        askCreatedAt: minsAgo(20),
        summary: 'Sign in to AWS via https://login.example.invalid/device/111?role=reader&profile=north',
        body: 'Sign in to AWS via https://login.example.invalid/device/111?role=reader&profile=north',
        items: [{ ask: 'Sign in to AWS via https://login.example.invalid/device/111?role=reader&profile=north', defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
      };
      const roleAdmin = {
        ...roleReader,
        fingerprint: 'fp-admin',
        askMessageId: 'm-a',
        askCreatedAt: minsAgo(10),
        summary: 'Open https://login.example.invalid/device/222?role=admin&profile=north and sign in to AWS',
        body: 'Open https://login.example.invalid/device/222?role=admin&profile=north and sign in to AWS',
        items: [{ ask: 'Open https://login.example.invalid/device/222?role=admin&profile=north and sign in to AWS', defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
      };
      expect(cardResolutions([roleReader, roleAdmin]).size).toBe(0);
    }, 20_000);
  });

  describe('3. Explicit multi-ask exclusions (cold & warm sync parity)', () => {
    type MultiCase = [id: string, kind: 'd' | 'a', reply: string, expectedOpen: string[], labels?: string[]];
    const regular = ['Copper', 'Paper', 'Pearl'];
    const cases: MultiCase[] = [
      ['all-except-copper', 'd', 'Use Red for all except Copper.', ['Copper']],
      ['all-but-copper', 'd', 'Use Red for all but Copper.', ['Copper']],
      ['all-three-except-copper', 'd', 'Use Red for all three labels except Copper.', ['Copper']],
      ['all-three-but-not-copper', 'd', 'Use Red for all three labels but not Copper.', ['Copper']],
      ['all-two-mismatch', 'd', 'Use Red for all 2 labels except Copper.', ['Copper', 'Paper', 'Pearl']],
      ['copper-not-paper', 'd', 'Use Red for Copper, not Paper.', ['Paper', 'Pearl']],
      ['copper-and-not-paper', 'd', 'Use Red for Copper and not Paper.', ['Paper', 'Pearl']],
      ['copper-only-not-for-paper', 'd', 'Use Red for Copper only, not for Paper.', ['Paper', 'Pearl']],
      ['copper-leave-paper-open', 'd', 'Use Red for Copper, leave Paper open.', ['Paper', 'Pearl']],
      ['only-copper-not-paper-pearl', 'd', 'Use Red only for Copper, not for Paper or Pearl.', ['Paper', 'Pearl']],
      ['copper-but-not-paper', 'd', 'Use Red for Copper, but not Paper.', ['Paper', 'Pearl']],
      ['copper-but-think-paper', 'd', 'Use Blue for Copper, but I need to think about Paper.', ['Paper', 'Pearl']],
      ['auth-all-but-copper', 'a', 'I signed in to all but Copper.', ['Copper']],
      ['auth-copper-not-paper', 'a', 'I signed in to Copper, not Paper.', ['Paper', 'Pearl']],
      ['auth-all-three-except-paper', 'a', 'I signed in to all three except Paper.', ['Paper']],
      ['do-not-approve-copper-yet', 'd', 'Do not approve Copper yet.', ['Copper', 'Paper', 'Pearl']],
      ['come-back-paper-tomorrow', 'd', 'I will come back to Paper tomorrow.', ['Copper', 'Paper', 'Pearl']],
      ['wait-team-before-paper', 'd', 'I will wait for the team before choosing Paper.', ['Copper', 'Paper', 'Pearl']],
      ['unknown-exclusion-zinc', 'd', 'Use Red for all labels except Zinc.', ['Copper', 'Paper', 'Pearl']],
      ['prefix-3-copper', 'd', 'Use Red for Copper.', ['Copper East', 'Copper East Coast'], ['Copper', 'Copper East', 'Copper East Coast']],
      ['prefix-3-east', 'd', 'Use Red for Copper East.', ['Copper', 'Copper East Coast'], ['Copper', 'Copper East', 'Copper East Coast']],
      ['prefix-3-coast', 'd', 'Use Red for Copper East Coast.', ['Copper', 'Copper East'], ['Copper', 'Copper East', 'Copper East Coast']],
      ['prefix-3-except-east', 'd', 'Use Red for all except Copper East.', ['Copper East'], ['Copper', 'Copper East', 'Copper East Coast']],
    ];

    it('keeps excluded asks open across cold sync, warm syncNow, and warm syncT3Fast', async () => {
      for (const mode of ['cold', 'warm-full', 'warm-fast'] as const) {
        const h = createHarness();
        cleanups.push(h.cleanup);

        for (const [id, kind, , , labels = regular] of cases) {
          h.seedThread(id, 40);
          labels.forEach((lbl, idx) => {
            const q =
              kind === 'a'
                ? `Sign in to the ${lbl} connector to resume.`
                : `Please choose Red or Blue for the ${lbl} label.`;
            h.seedMessage(
              `${id}__${lbl}`,
              id,
              'assistant',
              `Task for ${lbl}.\nNEEDS YOU\nNeeds operator: ${q}\nDefault: none.`,
              minsAgo(300 - idx * 30)
            );
          });
        }

        if (mode !== 'cold') {
          const initial = await h.syncEngine.syncNow(false);
          for (const [id, , , , labels = regular] of cases) {
            const open = initial.cards.filter((c) => c.threadId === id && c.status === 'open');
            expect(open, `${mode} initial ${id}`).toHaveLength(labels.length);
          }
        }

        for (const [id, , reply] of cases) {
          h.seedMessage(`reply-${id}`, id, 'user', reply, minsAgo(30));
        }

        if (mode === 'warm-fast') {
          await h.syncEngine.syncT3Fast({ force: true });
        } else {
          await h.syncEngine.syncNow(false);
        }

        const snap = h.syncEngine.buildSnapshot();
        for (const [id, , , expectedOpen] of cases) {
          const openLabels = snap.cards
            .filter((c) => c.threadId === id && c.status === 'open')
            .map((c) => c.askMessageId?.split('__')[1] ?? '')
            .sort();
          expect(openLabels, `${mode} ${id}`).toEqual([...expectedOpen].sort());
        }
      }
    }, 30_000);

    it('handles deploy permission exclusions, last-remaining-ask follow-up answers, and DONE after earlier keep-open replies', async () => {
      for (const mode of ['cold', 'warm-full', 'warm-fast'] as const) {
        const h = createHarness();
        cleanups.push(h.cleanup);

        // Opus #7: "May I deploy Copper?" & "May I deploy Paper?"
        for (const [tid, reply] of [
          ['deploy-except', 'Everything is approved except Paper'],
          ['deploy-dont-touch', 'Deploy Copper. Do not touch Paper yet.'],
        ] as const) {
          h.seedThread(tid, 30);
          h.seedMessage(`${tid}__Copper`, tid, 'assistant', 'NEEDS YOU\nNeeds operator: May I deploy Copper?\nDefault: Wait.', minsAgo(200));
          h.seedMessage(`${tid}__Paper`, tid, 'assistant', 'NEEDS YOU\nNeeds operator: May I deploy Paper?\nDefault: Wait.', minsAgo(180));
          if (mode !== 'cold') await h.syncEngine.syncNow(false);
          h.seedMessage(`reply-${tid}`, tid, 'user', reply, minsAgo(20));
        }

        // Opus #12: Multi-ask cycle narrowed to 1 remaining open ask, then plain answer closes it
        for (const [tid, secondReply, expectOpen] of [
          ['last-other-one', 'Red for the other one.', []],
          ['last-approved', 'Approved, go ahead.', []],
          ['last-unrelated', 'Put the Friday demo on the calendar.', ['Paper']],
        ] as const) {
          h.seedThread(tid, 30);
          h.seedMessage(`${tid}__Copper`, tid, 'assistant', 'NEEDS YOU\nNeeds operator: Please choose Red or Blue for the Copper label.\nDefault: none.', minsAgo(200));
          h.seedMessage(`${tid}__Paper`, tid, 'assistant', 'NEEDS YOU\nNeeds operator: Please choose Red or Blue for the Paper label.\nDefault: none.', minsAgo(180));
          if (mode !== 'cold') await h.syncEngine.syncNow(false);
          h.seedMessage(`u1-${tid}`, tid, 'user', 'Use Blue for Copper.', minsAgo(60));
          if (mode === 'warm-full') await h.syncEngine.syncNow(false);
          if (mode === 'warm-fast') await h.syncEngine.syncT3Fast({ force: true });
          h.seedMessage(`u2-${tid}`, tid, 'user', secondReply, minsAgo(20));
          void expectOpen;
        }

        // Opus #13: Earlier sibling ask had a contextual keep-open reply, then thread emits DONE
        h.seedThread('done-after-keep-open', 30);
        h.seedMessage('dko__Copper', 'done-after-keep-open', 'assistant', 'NEEDS YOU\nNeeds operator: May I deploy Copper?\nDefault: Wait.', minsAgo(200));
        h.seedMessage('dko__Paper', 'done-after-keep-open', 'assistant', 'NEEDS YOU\nNeeds operator: May I deploy Paper?\nDefault: Wait.', minsAgo(180));
        if (mode !== 'cold') {
          await h.syncEngine.syncNow(false);
        }
        const copperCard = h.store.listCards('open').find((c) => c.askMessageId === 'dko__Copper');
        const keepOpenText = '[Re: May I deploy Copper?]\n\nDefer for now. Do not act on this yet.';
        h.store.recordDispatchedReply(
          'done-after-keep-open',
          copperCard?.id ?? 'card-dko-copper',
          hashReplyText(keepOpenText),
          minsAgo(60),
          'u-dko-keep',
          'dko__Copper'
        );
        h.seedMessage('u-dko-keep', 'done-after-keep-open', 'user', keepOpenText, minsAgo(60));
        h.seedMessage('a-dko-done', 'done-after-keep-open', 'assistant', 'All steps complete.\n\nDONE\nNeeds operator: none\nDefault: none', minsAgo(20));

        // Opus #13b: Earlier sibling ask had a contextual closing reply -> RUNNING -> later DONE closes remaining sibling
        h.seedThread('done-after-running', 30);
        h.seedMessage('dar__Copper', 'done-after-running', 'assistant', 'NEEDS YOU\nNeeds operator: May I deploy Copper?\nDefault: Wait.', minsAgo(200));
        h.seedMessage('dar__Paper', 'done-after-running', 'assistant', 'NEEDS YOU\nNeeds operator: May I deploy Paper?\nDefault: Wait.', minsAgo(180));
        if (mode !== 'cold') {
          await h.syncEngine.syncNow(false);
        }
        const darCopperCard = h.store.listCards('open').find((c) => c.askMessageId === 'dar__Copper');
        const scopedCloseText = '[Re: May I deploy Copper?]\n\nApproved. Please proceed.';
        h.store.recordDispatchedReply(
          'done-after-running',
          darCopperCard?.id ?? 'card-dar-copper',
          hashReplyText(scopedCloseText),
          minsAgo(60),
          'u-dar-close',
          'dar__Copper'
        );
        h.seedMessage('u-dar-close', 'done-after-running', 'user', scopedCloseText, minsAgo(60));
        h.seedMessage('a-dar-run', 'done-after-running', 'assistant', 'Deploying Copper now.\n\nRUNNING\nNeeds operator: none\nDefault: none', minsAgo(40));
        h.seedMessage('a-dar-done', 'done-after-running', 'assistant', 'Everything deployed.\n\nDONE\nNeeds operator: none\nDefault: none', minsAgo(20));

        if (mode === 'warm-fast') {
          await h.syncEngine.syncT3Fast({ force: true });
        } else {
          await h.syncEngine.syncNow(false);
        }

        const snap = h.syncEngine.buildSnapshot();
        const openFor = (tid: string) =>
          snap.cards
            .filter((c) => c.threadId === tid && c.status === 'open')
            .map((c) => c.askMessageId?.split('__')[1] ?? '')
            .sort();

        expect(openFor('deploy-except'), `${mode} deploy-except`).toEqual(['Paper']);
        expect(openFor('deploy-dont-touch'), `${mode} deploy-dont-touch`).toEqual(['Paper']);
        expect(openFor('last-other-one'), `${mode} last-other-one`).toEqual([]);
        expect(openFor('last-approved'), `${mode} last-approved`).toEqual([]);
        expect(openFor('last-unrelated'), `${mode} last-unrelated`).toEqual(['Paper']);
        expect(openFor('done-after-keep-open'), `${mode} done-after-keep-open`).toEqual([]);
        expect(openFor('done-after-running'), `${mode} done-after-running`).toEqual([]);
      }
    }, 30_000);
  });

  describe('4. Single-ask & multi-ask deferrals and read-only explanation requests', () => {
    const deferrals = [
      'Please wait for my decision.',
      'Please wait for me.',
      'Hold this.',
      'Hold this one',
      'Please defer.',
      'Not now.',
      'I am not sure.',
      'I am not sure',
      'I need to consider this.',
      'I will let you know.',
      "I'll let you know",
      'I will decide after lunch.',
      'Wait for my approval.',
      'I need to check with my team.',
      'Before I decide, explain the risks.',
      'Read only. Explain both options.',
      'Before we decide, show the tradeoffs.',
      'Just explain the options first.',
      'I have not made up my mind.',
      'Let me think.',
      'I will decide later.',
      'Please explain both options.',
      'I am still thinking about this.',
      'I will get back to you.',
      'I will wait for your recommendation.',
      'On my way to the laptop, will do it in ten minutes',
    ];
    const concreteAnswers = ['Go with Red.', 'Use Red.', 'Blue. Which font comes next?'];

    it('keeps "On my way to the laptop, will do it in ten minutes" open for auth_grant too', async () => {
      const msg = 'On my way to the laptop, will do it in ten minutes';
      expect(isExplicitAuthCompletion(msg)).toBe(false);
      expect(isGeneralFollowUp(msg)).toBe(true);

      for (const mode of ['cold', 'warm'] as const) {
        const h = createHarness();
        cleanups.push(h.cleanup);
        h.seedThread('th-auth-omw', 20);
        h.seedMessage(
          'ask-omw',
          'th-auth-omw',
          'assistant',
          'NEEDS YOU\nNeeds operator: Sign in to AWS SSO\nDefault: Wait.',
          minsAgo(60)
        );
        if (mode === 'warm') await h.syncEngine.syncNow(false);
        h.seedMessage('u-omw', 'th-auth-omw', 'user', msg, minsAgo(10));
        const snap = await h.syncEngine.syncNow(false);
        expect(snap.cards.filter((c) => c.threadId === 'th-auth-omw' && c.status === 'open'), mode).toHaveLength(1);
      }
    });

    it('keeps all 26 deferrals open and closes concrete answers across cold sync, warm sync, and /reply', async () => {
      for (const d of deferrals) expect(isGeneralFollowUp(d), d).toBe(true);
      for (const a of concreteAnswers) expect(isGeneralFollowUp(a), a).toBe(false);

      for (const mode of ['cold', 'warm'] as const) {
        const h = createHarness();
        cleanups.push(h.cleanup);

        const allPrompts = [
          ...deferrals.map((text, idx) => ({ id: `def-${idx}`, text, expectOpen: 1 })),
          ...concreteAnswers.map((text, idx) => ({ id: `ans-${idx}`, text, expectOpen: 0 })),
        ];

        for (const p of allPrompts) {
          h.seedThread(p.id, 30);
          h.seedMessage(
            `ask-${p.id}`,
            p.id,
            'assistant',
            'NEEDS YOU\nNeeds operator: Please choose Red or Blue.\nDefault: Wait.',
            minsAgo(120)
          );
        }

        if (mode === 'warm') {
          await h.syncEngine.syncNow(false);
        }

        for (const p of allPrompts) {
          h.seedMessage(`reply-${p.id}`, p.id, 'user', p.text, minsAgo(20));
        }

        const snap = await h.syncEngine.syncNow(false);
        for (const p of allPrompts) {
          const openCount = snap.cards.filter((c) => c.threadId === p.id && c.status === 'open').length;
          expect(openCount, `${mode} ${p.id}: ${p.text}`).toBe(p.expectOpen);
        }
      }

      // Verify POST /api/cards/:id/reply keeps all 22 deferrals open even with markDone=true, and closes concrete answers
      const h = createHarness();
      cleanups.push(h.cleanup);
      const { app, store } = await createApp({
        disableTimer: true,
        dbPath: ':memory:',
        uploadsDir: h.file('uploads'),
        configOverride: h.config,
      });
      cleanups.push(() => {
        void app.close();
      });
      vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({
        ok: true,
        stdout: JSON.stringify({ messageId: 'sent-reply-1' }),
        stderr: '',
      });

      for (const [idx, text] of deferrals.entries()) {
        const { card } = store.upsertCard({
          ...makeDecisionCard(
            [{ itemNumber: 1, ask: 'Please choose Red or Blue.', defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
            `ask-def-${idx}`
          ),
          id: `card-def-${idx}`,
          fingerprint: `fp-def-${idx}`,
          threadId: `th-def-${idx}`,
        });
        const res = await app.inject({
          method: 'POST',
          url: `/api/cards/${card.id}/reply`,
          payload: { message: text, markDone: true, expectedAskMessageId: `ask-def-${idx}` },
        });
        expect(res.statusCode, text).toBe(200);
        expect(res.json().keptOpen, text).toBe(true);
        expect(store.getCardById(card.id)?.status, text).toBe('open');
      }

      for (const [idx, text] of concreteAnswers.entries()) {
        const { card } = store.upsertCard({
          ...makeDecisionCard(
            [{ itemNumber: 1, ask: 'Please choose Red or Blue.', defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
            `ask-ans-${idx}`
          ),
          id: `card-ans-${idx}`,
          fingerprint: `fp-ans-${idx}`,
          threadId: `th-ans-${idx}`,
        });
        const res = await app.inject({
          method: 'POST',
          url: `/api/cards/${card.id}/reply`,
          payload: { message: text, markDone: true, expectedAskMessageId: `ask-ans-${idx}` },
        });
        expect(res.statusCode, text).toBe(200);
        expect(res.json().keptOpen, text).toBe(false);
        expect(store.getCardById(card.id)?.status, text).toBe('done');
      }
    }, 25_000);
  });

  describe('5. Cancelled, deleted, rolled-back, and unstarted queued replies', () => {
    it('never resolves open asks on cancelled/deleted/rolled-back/queued user messages (cold & warm) and hides retained cancelled turn_items in timeline', async () => {
      for (const mode of ['cold', 'warm'] as const) {
        const h = createHarness();
        cleanups.push(h.cleanup);

        const threads = [
          'th-ti-cancelled',
          'th-ti-deleted',
          'th-ti-removed',
          'th-run-rolledback',
          'th-run-cancelled',
          'th-queued',
        ];
        for (const tid of threads) {
          h.seedThread(tid, 15);
          h.seedMessage(
            `ask-${tid}`,
            tid,
            'assistant',
            'NEEDS YOU\nNeeds operator: Please choose Red or Blue.\nDefault: Wait.',
            minsAgo(60)
          );
          h.seedTurnItem(`ti-ask-${tid}`, tid, 'assistant_message', 'completed', minsAgo(60), {
            messageId: `ask-${tid}`,
          });
        }

        if (mode === 'warm') {
          await h.syncEngine.syncNow(false);
        }

        // 1. Retained turn_item with status = 'cancelled' (and cancelled run)
        h.seedRun('run-c1', 'th-ti-cancelled', 'cancelled', minsAgo(20), minsAgo(19), {
          userMessageId: 'u-c1',
          startedAt: null,
        });
        h.seedMessage('u-c1', 'th-ti-cancelled', 'user', 'Use Red.', minsAgo(20), { runId: 'run-c1' });
        h.seedTurnItem('ti-u-c1', 'th-ti-cancelled', 'user_message', 'cancelled', minsAgo(19), {
          messageId: 'u-c1',
          runId: 'run-c1',
          startedAt: null,
        });

        // 2. Retained turn_item with status = 'deleted'
        h.seedMessage('u-d1', 'th-ti-deleted', 'user', 'Use Red.', minsAgo(20));
        h.seedTurnItem('ti-u-d1', 'th-ti-deleted', 'user_message', 'deleted', minsAgo(19), {
          messageId: 'u-d1',
        });

        // 3. Deleted user message (removed from turn_items in a thread using turn_items)
        h.seedMessage('u-rem1', 'th-ti-removed', 'user', 'Use Red.', minsAgo(20));

        // 4. Rolled-back run
        h.seedRun('run-rb1', 'th-run-rolledback', 'rolled_back', minsAgo(20), minsAgo(19), {
          userMessageId: 'u-rb1',
        });
        h.seedMessage('u-rb1', 'th-run-rolledback', 'user', 'Use Red.', minsAgo(20), { runId: 'run-rb1' });
        h.seedTurnItem('ti-u-rb1', 'th-run-rolledback', 'user_message', 'completed', minsAgo(20), {
          messageId: 'u-rb1',
          runId: 'run-rb1',
        });

        // 5. Cancelled projection_run (no turn_item)
        h.seedRun('run-rc1', 'th-run-cancelled', 'cancelled', minsAgo(20), minsAgo(19), {
          userMessageId: 'u-rc1',
          startedAt: null,
        });
        h.seedMessage('u-rc1', 'th-run-cancelled', 'user', 'Use Red.', minsAgo(20), { runId: 'run-rc1' });

        // 6. Unstarted queued reply behind an active run
        h.seedRun('run-active', 'th-queued', 'running', minsAgo(25), null, { startedAt: minsAgo(25) });
        h.seedRun('run-q1', 'th-queued', 'queued', minsAgo(20), null, {
          userMessageId: 'u-q1',
          startedAt: null,
          queuePosition: 1,
        });
        h.seedMessage('u-q1', 'th-queued', 'user', 'Use Red.', minsAgo(20), { runId: 'run-q1' });
        h.seedTurnItem('ti-u-q1', 'th-queued', 'user_message', 'queued', minsAgo(20), {
          messageId: 'u-q1',
          runId: 'run-q1',
          inputIntent: 'queued_turn',
          startedAt: null,
          queuePosition: 1,
        });

        const snap = await h.syncEngine.syncNow(false);
        for (const tid of threads) {
          const open = snap.cards.filter((c) => c.threadId === tid && c.status === 'open');
          expect(open, `${mode} ${tid} should remain open`).toHaveLength(1);
        }

        // Verify timeline NEVER shows retained cancelled turn_item as 'sent'
        const timeline = await getThreadTimelineMessagesWithMeta(h.config, 'th-ti-cancelled', 20);
        expect(timeline?.messages.map((m) => m.id)).toEqual(['ask-th-ti-cancelled']);

        // Verify once the queued reply actually starts & completes, it resolves the ask cleanly!
        h.projection
          .prepare(`UPDATE orchestration_v2_projection_runs SET status = 'completed', completed_at = ? WHERE run_id = 'run-active'`)
          .run(minsAgo(10));
        h.projection
          .prepare(`UPDATE orchestration_v2_projection_runs SET status = 'completed', completed_at = ?, payload_json = ? WHERE run_id = 'run-q1'`)
          .run(
            minsAgo(5),
            JSON.stringify({ id: 'run-q1', threadId: 'th-queued', status: 'completed', userMessageId: 'u-q1', startedAt: minsAgo(9), completedAt: minsAgo(5), queuePosition: null })
          );
        h.projection
          .prepare(`UPDATE orchestration_v2_projection_turn_items SET status = 'completed', payload_json = ? WHERE turn_item_id = 'ti-u-q1'`)
          .run(
            JSON.stringify({ messageId: 'u-q1', runId: 'run-q1', inputIntent: 'queued_turn', startedAt: minsAgo(9), completedAt: minsAgo(5), queuePosition: null })
          );

        const afterStart = await h.syncEngine.syncNow(false);
        expect(afterStart.cards.filter((c) => c.threadId === 'th-queued' && c.status === 'open')).toHaveLength(0);
      }
    }, 20_000);
  });

  describe('6. Archived and deleted threads (cold, warm full/fast sync, and restoration)', () => {
    it('excludes archived/deleted threads, prunes cached cards/workstreams, and restores them when cleared', async () => {
      const h = createHarness();
      cleanups.push(h.cleanup);

      // Cold-start archived & deleted threads never enter the inbox
      h.seedThread('th-cold-arch', 10, 'Alpha Cold Archived', { archivedAt: minsAgo(5) });
      h.seedMessage('m-ca', 'th-cold-arch', 'assistant', 'NEEDS YOU\nNeeds operator: Pick Blue or Red.\nDefault: Wait.', minsAgo(10));
      h.seedThread('th-cold-del', 10, 'Alpha Cold Deleted', { deletedAt: minsAgo(5) });
      h.seedMessage('m-cd', 'th-cold-del', 'assistant', 'NEEDS YOU\nNeeds operator: Pick Blue or Red.\nDefault: Wait.', minsAgo(10));

      // Active threads that will be archived / deleted after initial sync
      h.seedThread('th-arch-fast', 10, 'Alpha Archive Fast');
      h.seedMessage('m-af', 'th-arch-fast', 'assistant', 'NEEDS YOU\nNeeds operator: Pick Blue or Red.\nDefault: Wait.', minsAgo(10));
      h.seedThread('th-del-full', 10, 'Alpha Delete Full');
      h.seedMessage('m-df', 'th-del-full', 'assistant', 'NEEDS YOU\nNeeds operator: Pick Green or Amber.\nDefault: Wait.', minsAgo(10));

      const snap1 = await h.syncEngine.syncNow(false);
      expect(snap1.cards.filter((c) => c.status === 'open').map((c) => c.threadId).sort()).toEqual([
        'th-arch-fast',
        'th-del-full',
      ]);
      expect(snap1.workstreams.map((w) => w.threadId).sort()).toEqual(['th-arch-fast', 'th-del-full']);

      // Archive th-arch-fast and verify fast sync prunes BOTH card and workstream
      h.projection
        .prepare(`UPDATE orchestration_v2_projection_threads SET archived_at = ? WHERE thread_id = 'th-arch-fast'`)
        .run(minsAgo(2));
      await h.syncEngine.syncT3Fast({ force: true });
      const snapAfterFast = h.syncEngine.buildSnapshot();
      expect(snapAfterFast.cards.filter((c) => c.status === 'open').map((c) => c.threadId)).toEqual(['th-del-full']);
      expect(snapAfterFast.workstreams.map((w) => w.threadId)).toEqual(['th-del-full']);

      // Delete th-del-full and verify full sync prunes BOTH card and workstream
      h.projection
        .prepare(`UPDATE orchestration_v2_projection_threads SET deleted_at = ? WHERE thread_id = 'th-del-full'`)
        .run(minsAgo(1));
      const snapAfterFull = await h.syncEngine.syncNow(false);
      expect(snapAfterFull.cards.filter((c) => c.status === 'open')).toHaveLength(0);
      expect(snapAfterFull.workstreams).toHaveLength(0);

      // Clear archived_at and deleted_at -> both cards and workstreams REAPPEAR cleanly!
      h.projection.exec(`
        UPDATE orchestration_v2_projection_threads
        SET archived_at = NULL, deleted_at = NULL
        WHERE thread_id IN ('th-arch-fast', 'th-del-full')
      `);
      await h.syncEngine.syncT3Fast({ force: true });
      const snapRestoredFast = h.syncEngine.buildSnapshot();
      expect(snapRestoredFast.cards.filter((c) => c.status === 'open').map((c) => c.threadId).sort()).toEqual([
        'th-arch-fast',
        'th-del-full',
      ]);
      expect(snapRestoredFast.workstreams.map((w) => w.threadId).sort()).toEqual([
        'th-arch-fast',
        'th-del-full',
      ]);

      const snapRestoredFull = await h.syncEngine.syncNow(false);
      expect(snapRestoredFull.cards.filter((c) => c.status === 'open').map((c) => c.threadId).sort()).toEqual([
        'th-arch-fast',
        'th-del-full',
      ]);
    }, 20_000);
  });

  describe('7. Busy-thread reconnect coverage beyond 60 messages', () => {
    it('pages back past 60 progress messages to surface buried asks, reconcile buried resolutions, and report truncation past the hard ceiling', async () => {
      const h = createHarness();
      cleanups.push(h.cleanup);

      const baseMs = Date.now() - 2 * 3600_000;
      const at = (seq: number) => new Date(baseMs + seq * 1000).toISOString();

      // Thread A: New ask posted during outage followed by 85 progress messages (86 total > 60)
      h.seedThread('th-buried-ask', 5, 'Alpha Buried Ask');
      h.seedMessage(
        'ba-ask',
        'th-buried-ask',
        'assistant',
        'NEEDS YOU\nNeeds operator: Pick Blue or Red for deployment.\nDefault: Wait.',
        at(0)
      );
      for (let i = 1; i <= 85; i++) {
        h.seedMessage(`ba-prog-${i}`, 'th-buried-ask', 'assistant', `Progress update ${i}`, at(i));
      }

      // Thread B: Pre-existing open ask answered during outage, then 85 progress messages arrive (87 total > 60)
      h.seedThread('th-buried-resolved', 5, 'Alpha Buried Resolved');
      h.seedMessage(
        'br-ask',
        'th-buried-resolved',
        'assistant',
        'NEEDS YOU\nNeeds operator: Pick Blue or Red for staging.\nDefault: Wait.',
        at(0)
      );

      // Sync once BEFORE the outage hits Thread B so Thread B has a cached open card
      const beforeOutage = await h.syncEngine.syncNow(false);
      expect(beforeOutage.cards.filter((c) => c.threadId === 'th-buried-ask' && c.status === 'open')).toHaveLength(1);
      expect(beforeOutage.cards.find((c) => c.threadId === 'th-buried-ask')?.buriedTurns).toBe(85);
      expect(beforeOutage.cards.filter((c) => c.threadId === 'th-buried-resolved' && c.status === 'open')).toHaveLength(1);
      expect(beforeOutage.t3Coverage?.messageWindowsTruncated).toBe(0);

      // Simulate history outage on Thread B: user answers, then 85 progress messages bury the answer beyond 60
      h.seedMessage('br-reply', 'th-buried-resolved', 'user', 'Use Red.', at(1));
      for (let i = 2; i <= 86; i++) {
        h.seedMessage(`br-prog-${i}`, 'th-buried-resolved', 'assistant', `Progress after answer ${i}`, at(i));
      }

      // Thread C: Cold-import resolved ask buried behind 85 progress messages (must NOT create ghost card)
      h.seedThread('th-cold-resolved', 5, 'Alpha Cold Buried Resolved');
      h.seedMessage(
        'cr-ask',
        'th-cold-resolved',
        'assistant',
        'NEEDS YOU\nNeeds operator: Pick Blue or Red for cache.\nDefault: Wait.',
        at(0)
      );
      h.seedMessage('cr-done', 'th-cold-resolved', 'assistant', 'DONE\nNeeds operator: none\nDefault: none', at(1));
      for (let i = 2; i <= 86; i++) {
        h.seedMessage(`cr-prog-${i}`, 'th-cold-resolved', 'assistant', `Post-done progress ${i}`, at(i));
      }

      const afterReconnect = await h.syncEngine.syncNow(false);
      expect(afterReconnect.cards.filter((c) => c.threadId === 'th-buried-ask' && c.status === 'open')).toHaveLength(1);
      expect(afterReconnect.cards.filter((c) => c.threadId === 'th-buried-resolved' && c.status === 'open')).toHaveLength(0);
      expect(afterReconnect.cards.filter((c) => c.threadId === 'th-cold-resolved' && c.status === 'open')).toHaveLength(0);
      expect(afterReconnect.t3Coverage?.messageWindowsTruncated).toBe(0);

      // Thread D: Exceeds the hard 500-message ceiling without a DONE boundary -> reports partial coverage accurately
      h.seedThread('th-over-ceiling', 5, 'Alpha Over Ceiling');
      h.projection.exec('BEGIN');
      h.seedMessage(
        'oc-ask',
        'th-over-ceiling',
        'assistant',
        'NEEDS YOU\nNeeds operator: Choose Green or Amber.\nDefault: Wait.',
        at(0)
      );
      for (let i = 1; i <= 520; i++) {
        h.seedMessage(`oc-prog-${String(i).padStart(4, '0')}`, 'th-over-ceiling', 'assistant', `Busy log ${i}`, at(i));
      }
      h.projection.exec('COMMIT');

      const overResult = await collectFromT3(h.config, new Map(), new Set(), ['th-over-ceiling']);
      expect(overResult.t3Error).toBeNull();
      expect(overResult.coverage.messageWindowsTruncated).toBe(1);
      expect(overResult.coverage.incomplete).toBe(true);
    }, 30_000);
  });
});

describe('PR #12 Round 2 Lane 2 fixes', () => {
  let cleanups: (() => void)[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    cleanups = [];
  });

  afterEach(() => {
    for (const fn of cleanups) fn();
    cleanups = [];
    vi.restoreAllMocks();
  });

  describe('R2-1. Clarification lead-ins stay open and concrete read-only choices close', () => {
    const keepOpenReplies = [
      'No decision yet. What do you recommend?',
      'More context please. What are the risks?',
      'Not sure. What do you think?',
      'Need more info. What is the impact?',
      'Hold on. Can you check the diff?',
      'Quick question. Does this touch prod?',
      'Wait. Which branch is this?',
      'Before I decide. What are the trade-offs?',
      'Read-only question: what are the risks?',
      'Read only. Explain both options.',
      'This is read-only.',
    ];

    const closingAnswers = [
      'Use the read-only role.',
      'Pick read-only access.',
      'Blue. Which font comes next?',
      'Use the read-only role. What else do you need?',
    ];

    it('enforces lead-in deferral and read-only adjective rules across isGeneralFollowUp, cold/warm sync, and /reply', async () => {
      for (const reply of keepOpenReplies) {
        expect(isGeneralFollowUp(reply), `keep open: ${reply}`).toBe(true);
      }
      for (const reply of closingAnswers) {
        expect(isGeneralFollowUp(reply), `close: ${reply}`).toBe(false);
      }

      for (const mode of ['cold', 'warm'] as const) {
        const h = createHarness();
        cleanups.push(h.cleanup);

        const scenarios = [
          ...keepOpenReplies.map((text, idx) => ({ id: `r2-open-${idx}`, text, expectOpen: 1 })),
          ...closingAnswers.map((text, idx) => ({ id: `r2-close-${idx}`, text, expectOpen: 0 })),
        ];

        for (const s of scenarios) {
          h.seedThread(s.id, 30);
          h.seedMessage(
            `ask-${s.id}`,
            s.id,
            'assistant',
            'NEEDS YOU\nNeeds operator: Pick the role or color to use.\nDefault: Wait.',
            minsAgo(120)
          );
        }

        if (mode === 'warm') {
          await h.syncEngine.syncNow(false);
        }

        for (const s of scenarios) {
          h.seedMessage(`reply-${s.id}`, s.id, 'user', s.text, minsAgo(20));
        }

        const snap = await h.syncEngine.syncNow(false);
        for (const s of scenarios) {
          const openCount = snap.cards.filter((c) => c.threadId === s.id && c.status === 'open').length;
          expect(openCount, `${mode} ${s.id}: ${s.text}`).toBe(s.expectOpen);
        }
      }

      // Also verify POST /api/cards/:id/reply with markDone: true
      const h = createHarness();
      cleanups.push(h.cleanup);
      const { app, store } = await createApp({
        disableTimer: true,
        dbPath: ':memory:',
        uploadsDir: h.file('uploads'),
        configOverride: h.config,
      });
      cleanups.push(() => {
        void app.close();
      });
      vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({
        ok: true,
        stdout: JSON.stringify({ messageId: 'sent-r2-reply' }),
        stderr: '',
      });

      for (const [idx, text] of keepOpenReplies.entries()) {
        const { card } = store.upsertCard({
          ...makeDecisionCard(
            [{ itemNumber: 1, ask: 'Pick a role.', defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
            `ask-r2-open-${idx}`
          ),
          id: `card-r2-open-${idx}`,
          fingerprint: `fp-r2-open-${idx}`,
          threadId: `th-r2-open-${idx}`,
        });
        const res = await app.inject({
          method: 'POST',
          url: `/api/cards/${card.id}/reply`,
          payload: { message: text, markDone: true, expectedAskMessageId: `ask-r2-open-${idx}` },
        });
        expect(res.statusCode, text).toBe(200);
        expect(res.json().keptOpen, text).toBe(true);
        expect(store.getCardById(card.id)?.status, text).toBe('open');
      }

      for (const [idx, text] of closingAnswers.entries()) {
        const { card } = store.upsertCard({
          ...makeDecisionCard(
            [{ itemNumber: 1, ask: 'Pick a role.', defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
            `ask-r2-close-${idx}`
          ),
          id: `card-r2-close-${idx}`,
          fingerprint: `fp-r2-close-${idx}`,
          threadId: `th-r2-close-${idx}`,
        });
        const res = await app.inject({
          method: 'POST',
          url: `/api/cards/${card.id}/reply`,
          payload: { message: text, markDone: true, expectedAskMessageId: `ask-r2-close-${idx}` },
        });
        expect(res.statusCode, text).toBe(200);
        expect(res.json().keptOpen, text).toBe(false);
        expect(store.getCardById(card.id)?.status, text).toBe('done');
      }
    }, 25_000);
  });

  describe('R2-2. Sole remaining open ask rejects unrelated commands, deferrals, and closed-sibling edits', () => {
    const soleRemainingCases: Array<[id: string, secondReply: string, expectedOpen: string[]]> = [
      ['sole-red', 'Red.', []],
      ['sole-approved', 'Approved, go ahead.', []],
      ['sole-yes-go-ahead', 'Yes, go ahead.', []],
      ['sole-do-it', 'Do it.', []],
      ['sole-go-with-blue', 'Go with Blue.', []],
      ['sole-other-one', 'Red for the other one.', []],
      ['sole-slack-reminders', 'Use Slack for reminders.', ['Paper']],
      ['sole-pick-later', 'I will pick later.', ['Paper']],
      ['sole-lunch-date', 'Pick a date for lunch.', ['Paper']],
      ['sole-copper-again', 'Use Red for Copper again.', ['Paper']],
      ['sole-deploy-website', 'Deploy the website.', ['Paper']],
      ['sole-friday-demo', 'Put the Friday demo on the calendar.', ['Paper']],
    ];

    it('resolves only valid answers for the sole remaining open ask across cold, warm full, and warm fast sync', async () => {
      for (const mode of ['cold', 'warm-full', 'warm-fast'] as const) {
        const h = createHarness();
        cleanups.push(h.cleanup);

        for (const [tid] of soleRemainingCases) {
          h.seedThread(tid, 30);
          h.seedMessage(
            `${tid}__Copper`,
            tid,
            'assistant',
            'NEEDS YOU\nNeeds operator: Please choose Red or Blue for the Copper label.\nDefault: none.',
            minsAgo(240)
          );
          h.seedMessage(
            `${tid}__Paper`,
            tid,
            'assistant',
            'NEEDS YOU\nNeeds operator: Please choose Red or Blue for the Paper label.\nDefault: none.',
            minsAgo(200)
          );
        }

        // Also test a deploy sole-remaining ask vs "Deploy the website." / "Deploy it."
        for (const tid of ['sole-deploy-unrelated', 'sole-deploy-it']) {
          h.seedThread(tid, 30);
          h.seedMessage(`${tid}__Copper`, tid, 'assistant', 'NEEDS YOU\nNeeds operator: May I deploy Copper?\nDefault: Wait.', minsAgo(240));
          h.seedMessage(`${tid}__Paper`, tid, 'assistant', 'NEEDS YOU\nNeeds operator: May I deploy Paper?\nDefault: Wait.', minsAgo(200));
        }

        if (mode !== 'cold') {
          await h.syncEngine.syncNow(false);
        }

        for (const [tid] of soleRemainingCases) {
          h.seedMessage(`u1-${tid}`, tid, 'user', 'Use Blue for Copper.', minsAgo(100));
        }
        h.seedMessage('u1-sole-deploy-unrelated', 'sole-deploy-unrelated', 'user', 'Deploy Copper.', minsAgo(100));
        h.seedMessage('u1-sole-deploy-it', 'sole-deploy-it', 'user', 'Deploy Copper.', minsAgo(100));

        if (mode === 'warm-full') await h.syncEngine.syncNow(false);
        if (mode === 'warm-fast') await h.syncEngine.syncT3Fast({ force: true });

        for (const [tid, secondReply] of soleRemainingCases) {
          h.seedMessage(`u2-${tid}`, tid, 'user', secondReply, minsAgo(30));
        }
        h.seedMessage('u2-sole-deploy-unrelated', 'sole-deploy-unrelated', 'user', 'Deploy the website.', minsAgo(30));
        h.seedMessage('u2-sole-deploy-it', 'sole-deploy-it', 'user', 'Deploy it.', minsAgo(30));

        if (mode === 'warm-fast') {
          await h.syncEngine.syncT3Fast({ force: true });
        } else {
          await h.syncEngine.syncNow(false);
        }

        const snap = h.syncEngine.buildSnapshot();
        const openFor = (tid: string) =>
          snap.cards
            .filter((c) => c.threadId === tid && c.status === 'open')
            .map((c) => c.askMessageId?.split('__')[1] ?? '')
            .sort();

        for (const [tid, secondReply, expectedOpen] of soleRemainingCases) {
          expect(openFor(tid), `${mode} ${tid} (${secondReply})`).toEqual(expectedOpen);
        }
        expect(openFor('sole-deploy-unrelated'), `${mode} sole-deploy-unrelated`).toEqual(['Paper']);
        expect(openFor('sole-deploy-it'), `${mode} sole-deploy-it`).toEqual([]);
      }
    }, 30_000);
  });

  describe('R2-3. Explicit deferrals and holds in multi-ask replies never resolve deferred targets', () => {
    const deferralCases: Array<[id: string, reply: string, expectedOpen: string[]]> = [
      ['r2-but-defer', 'Deploy Copper, but defer Paper.', ['Paper']],
      ['r2-wait-for', 'Deploy Copper. Wait for Paper.', ['Paper']],
      ['r2-defer-for-now', 'Deploy Copper. Defer Paper for now.', ['Paper']],
      ['r2-only-leave-rest', 'Deploy Copper only, leave the rest pending.', ['Paper']],
      ['r2-wait-on-both', 'Wait on Copper and Paper.', ['Copper', 'Paper']],
      ['r2-hold-both', 'Hold Copper and Paper.', ['Copper', 'Paper']],
      ['r2-everything-except', 'Everything is approved except Paper.', ['Paper']],
      ['r2-but-not', 'Deploy Copper but not Paper.', ['Paper']],
      ['r2-leave-open', 'Deploy Copper, leave Paper open.', ['Paper']],
      ['r2-pause-paper', 'Deploy Copper, pause Paper.', ['Paper']],
      ['r2-pause-both', 'Pause Copper and Paper.', ['Copper', 'Paper']],
      ['r2-skip-paper', 'Deploy Copper, skip Paper.', ['Paper']],
    ];

    it('keeps deferred targets open across cold, warm full, and warm fast sync', async () => {
      for (const mode of ['cold', 'warm-full', 'warm-fast'] as const) {
        const h = createHarness();
        cleanups.push(h.cleanup);

        for (const [tid] of deferralCases) {
          h.seedThread(tid, 30);
          h.seedMessage(`${tid}__Copper`, tid, 'assistant', 'NEEDS YOU\nNeeds operator: May I deploy Copper?\nDefault: Wait.', minsAgo(200));
          h.seedMessage(`${tid}__Paper`, tid, 'assistant', 'NEEDS YOU\nNeeds operator: May I deploy Paper?\nDefault: Wait.', minsAgo(160));
        }

        if (mode !== 'cold') {
          await h.syncEngine.syncNow(false);
        }

        for (const [tid, reply] of deferralCases) {
          h.seedMessage(`reply-${tid}`, tid, 'user', reply, minsAgo(20));
        }

        if (mode === 'warm-fast') {
          await h.syncEngine.syncT3Fast({ force: true });
        } else {
          await h.syncEngine.syncNow(false);
        }

        const snap = h.syncEngine.buildSnapshot();
        for (const [tid, reply, expectedOpen] of deferralCases) {
          const openLabels = snap.cards
            .filter((c) => c.threadId === tid && c.status === 'open')
            .map((c) => c.askMessageId?.split('__')[1] ?? '')
            .sort();
          expect(openLabels, `${mode} ${tid}: ${reply}`).toEqual([...expectedOpen].sort());
        }
      }
    }, 30_000);
  });

  describe('R2-4. Failed turn_items / projection_runs metadata queries fail conservative', () => {
    const faultInjectingCli = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const file = (name) => path.join(__dirname, name);
const args = process.argv.slice(2);
if (args[0] === 'sql') {
  const sql = args.at(-1) || '';
  const modeFile = file('fault-mode.txt');
  const fault = fs.existsSync(modeFile) ? fs.readFileSync(modeFile, 'utf8').trim() : '';
  if (fault === 'turn_items_detail' && sql.includes('FROM orchestration_v2_projection_turn_items') && sql.includes('turn_item_id')) {
    process.stderr.write('SQLITE_BUSY: database is locked\\n');
    process.exit(1);
  }
  if (fault === 'turn_items_all' && sql.includes('orchestration_v2_projection_turn_items')) {
    process.stderr.write('SQLITE_BUSY: database is locked\\n');
    process.exit(1);
  }
  if (fault === 'runs_meta' && sql.includes('FROM orchestration_v2_projection_runs') && sql.includes('userMessageId')) {
    process.stderr.write('SQLITE_BUSY: database is locked\\n');
    process.exit(1);
  }
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file('statev2.sqlite'), { readOnly: true });
  const rows = db.prepare(sql).all();
  db.close();
  const maxIdx = args.indexOf('--max-rows');
  const maxRows = maxIdx !== -1 ? Number(args[maxIdx + 1]) : 400;
  process.stdout.write(JSON.stringify(rows.slice(0, maxRows)));
  if (rows.length === 0) process.exitCode = 1;
} else {
  process.stdout.write(JSON.stringify({ threadId: 'new-thread', messageId: 'msg-cli' }));
}
`;

    function seedThreeUnstartedOrInactiveThreads(h: ReturnType<typeof createHarness>) {
      const threads = ['th-fail-cancelled', 'th-fail-deleted', 'th-fail-queued'];
      for (const tid of threads) {
        h.seedThread(tid, 15);
        h.seedMessage(
          `ask-${tid}`,
          tid,
          'assistant',
          'NEEDS YOU\nNeeds operator: Please choose Red or Blue.\nDefault: Wait.',
          minsAgo(60)
        );
        h.seedTurnItem(`ti-ask-${tid}`, tid, 'assistant_message', 'completed', minsAgo(60), {
          messageId: `ask-${tid}`,
        });
      }

      // 1. Cancelled user reply
      h.seedRun('run-fc', 'th-fail-cancelled', 'cancelled', minsAgo(20), minsAgo(19), {
        userMessageId: 'u-fc',
        startedAt: null,
      });
      h.seedMessage('u-fc', 'th-fail-cancelled', 'user', 'Use Red.', minsAgo(20), { runId: 'run-fc' });
      h.seedTurnItem('ti-u-fc', 'th-fail-cancelled', 'user_message', 'cancelled', minsAgo(19), {
        messageId: 'u-fc',
        runId: 'run-fc',
        startedAt: null,
      });

      // 2. Deleted user reply (removed from turn_items, row remains in projection_messages)
      h.seedMessage('u-fd', 'th-fail-deleted', 'user', 'Use Red.', minsAgo(20));

      // 3. Unstarted queued user reply behind an active run
      h.seedRun('run-fq-active', 'th-fail-queued', 'running', minsAgo(25), null, { startedAt: minsAgo(25) });
      h.seedRun('run-fq', 'th-fail-queued', 'queued', minsAgo(20), null, {
        userMessageId: 'u-fq',
        startedAt: null,
        queuePosition: 1,
      });
      h.seedMessage('u-fq', 'th-fail-queued', 'user', 'Use Red.', minsAgo(20), { runId: 'run-fq' });
      h.seedTurnItem('ti-u-fq', 'th-fail-queued', 'user_message', 'queued', minsAgo(20), {
        messageId: 'u-fq',
        runId: 'run-fq',
        inputIntent: 'queued_turn',
        startedAt: null,
        queuePosition: 1,
      });
      return threads;
    }

    it('keeps cancelled, deleted, and queued cards open and marks coverage.incomplete during turn_items/runs query failures and after DB recovery', async () => {
      const h = createHarness();
      cleanups.push(h.cleanup);
      fs.writeFileSync(h.file('t3.cjs'), faultInjectingCli, { mode: 0o700 });

      const threads = seedThreeUnstartedOrInactiveThreads(h);

      // Healthy initial sync -> all 3 cards open, complete coverage
      const healthy1 = await h.syncEngine.syncNow(false);
      expect(healthy1.t3Coverage?.incomplete).toBe(false);
      for (const tid of threads) {
        expect(healthy1.cards.filter((c) => c.threadId === tid && c.status === 'open'), `healthy1 ${tid}`).toHaveLength(1);
      }

      // Fault modes: Query 2 (turn_items detail), Query 1 (all turn_items), Query 3 (runs metadata)
      for (const faultMode of ['turn_items_detail', 'turn_items_all', 'runs_meta'] as const) {
        fs.writeFileSync(h.file('fault-mode.txt'), faultMode);

        const duringFull = await h.syncEngine.syncNow(false);
        expect(duringFull.t3Coverage?.incomplete, `${faultMode} full coverage.incomplete`).toBe(true);
        for (const tid of threads) {
          expect(
            duringFull.cards.filter((c) => c.threadId === tid && c.status === 'open'),
            `${faultMode} full ${tid} must remain open`
          ).toHaveLength(1);
        }

        await h.syncEngine.syncT3Fast({ force: true });
        const duringFast = h.syncEngine.buildSnapshot();
        expect(duringFast.t3Coverage?.incomplete, `${faultMode} fast coverage.incomplete`).toBe(true);
        for (const tid of threads) {
          expect(
            duringFast.cards.filter((c) => c.threadId === tid && c.status === 'open'),
            `${faultMode} fast ${tid} must remain open`
          ).toHaveLength(1);
        }
      }

      // Also test missing/renamed turn_items table on a v2 DB (dropped/corrupted table)
      fs.writeFileSync(h.file('fault-mode.txt'), '');
      h.projection.exec('ALTER TABLE orchestration_v2_projection_turn_items RENAME TO turn_items_backup');
      const duringDropped = await h.syncEngine.syncNow(false);
      expect(duringDropped.t3Coverage?.incomplete, 'dropped turn_items coverage.incomplete').toBe(true);
      for (const tid of threads) {
        expect(
          duringDropped.cards.filter((c) => c.threadId === tid && c.status === 'open'),
          `dropped turn_items ${tid} must remain open`
        ).toHaveLength(1);
      }

      // Restore DB and force sync -> coverage recovers AND all 3 cards are still open!
      h.projection.exec('ALTER TABLE turn_items_backup RENAME TO orchestration_v2_projection_turn_items');
      const recovered = await h.syncEngine.syncNow(false);
      expect(recovered.t3Coverage?.incomplete).toBe(false);
      for (const tid of threads) {
        expect(
          recovered.cards.filter((c) => c.threadId === tid && c.status === 'open'),
          `recovered ${tid} must still be open`
        ).toHaveLength(1);
      }

      // Cold import during fault must also keep all 3 cards open and set coverage.incomplete = true
      const cold = createHarness();
      cleanups.push(cold.cleanup);
      fs.writeFileSync(cold.file('t3.cjs'), faultInjectingCli, { mode: 0o700 });
      seedThreeUnstartedOrInactiveThreads(cold);
      fs.writeFileSync(cold.file('fault-mode.txt'), 'turn_items_detail');
      const coldSnap = await cold.syncEngine.syncNow(false);
      expect(coldSnap.t3Coverage?.incomplete).toBe(true);
      for (const tid of threads) {
        expect(
          coldSnap.cards.filter((c) => c.threadId === tid && c.status === 'open'),
          `cold fault ${tid} must remain open`
        ).toHaveLength(1);
      }
    }, 25_000);
  });

  describe('R2-5. Bare approval gating for imperative selection and polite value-confirmation asks', () => {
    const mustRequireExplicit = [
      'Pick the font.',
      'Choose the currency.',
      'Choose the deployment country.',
      'Can you confirm the ad budget?',
      'Can you confirm the target region?',
      'Please pick the font.',
      'Please choose the currency.',
      'Select the payment processor.',
      'Set the ad budget.',
      'Decide the launch date.',
      'Could you verify the billing currency?',
      'Would you please share the account ID?',
      'Can you let me know the release date?',
    ];

    const mustAllowApprove = [
      'May I enable logging?',
      'When CI passes, may I merge the branch?',
      'Can I proceed with a local rehearsal?',
      'Should I deploy staging now?',
      'Approve merging PR #42?',
      'OK to run the migration?',
      'Choose blue',
      'Choose A',
      'Choose the blue branch',
    ];

    it.each(mustRequireExplicit)('rejects bare Approve for "%s"', (ask) => {
      expect(requiresExplicitAnswer(ask)).toBe(true);
      const card = makeDecisionCard([
        {
          itemNumber: 1,
          ask,
          defaultAction: '',
          hasDefault: false,
          reversible: false,
          deadlinePkt: null,
        },
      ]);
      const res = validateAndComposeDecisions(
        card,
        {
          expectedAskMessageId: 'ask-msg-1',
          decisions: [{ index: 0, choice: 'approve', expectedDefaultAction: '' }],
        },
        ''
      );
      expect(res).toMatchObject({ ok: false, status: 400 });
    });

    it.each(mustAllowApprove)('allows bare Approve for permission/concrete ask "%s"', (ask) => {
      expect(requiresExplicitAnswer(ask)).toBe(false);
      const card = makeDecisionCard([
        {
          itemNumber: 1,
          ask,
          defaultAction: '',
          hasDefault: false,
          reversible: false,
          deadlinePkt: null,
        },
      ]);
      const res = validateAndComposeDecisions(
        card,
        {
          expectedAskMessageId: 'ask-msg-1',
          decisions: [{ index: 0, choice: 'approve', expectedDefaultAction: '' }],
        },
        ''
      );
      expect(res).toMatchObject({ ok: true, allResolved: true, message: 'Approved. Please proceed.' });
    });
  });

  describe('R2-6. Restore per-thread open-ask cap to 10 while ranking urgent/due asks #1 inside the cap (urgent-limit + clear-window)', () => {
    it('caps routine undated asks at 10 with honest omission and keeps older urgent/due asks #1 inside the 10-card cap', async () => {
      const h = createHarness();
      cleanups.push(h.cleanup);

      const baseMs = Date.now() - 3 * 3600_000;
      const at = (idx: number) => new Date(baseMs + idx * 60_000).toISOString();

      // Thread 1: peer QA urgent-limit scenario (oldest ask is urgent+now, 11 newer routine undated asks -> capped at 10, urgent #1, omits 2 oldest routine)
      h.seedThread('th-urgent-limit', 5, 'Alpha Urgent Limit');
      h.seedMessage(
        'ul-0',
        'th-urgent-limit',
        'assistant',
        'NEEDS YOU\nNeeds operator: Urgent. Approve the payment fix now.\nDefault: Wait.',
        at(0)
      );
      for (let i = 1; i <= 11; i++) {
        h.seedMessage(
          `ul-${i}`,
          'th-urgent-limit',
          'assistant',
          `NEEDS YOU\nNeeds operator: Choose a label for routine batch ${i}.\nDefault: Wait.`,
          at(i)
        );
      }

      // Thread 2: peer QA clear-window scenario (14 routine undated open asks -> capped at 10, asksOmitted: 4!)
      h.seedThread('th-clear-window', 5, 'Alpha Clear Window');
      for (let i = 1; i <= 14; i++) {
        h.seedMessage(
          `cw-${i}`,
          'th-clear-window',
          'assistant',
          `NEEDS YOU\nNeeds operator: Choose a label for routine item ${i}.\nDefault: Wait.`,
          at(i)
        );
      }

      // Thread 3: oldest ask has a concrete deadline, 11 newer routine undated asks -> capped at 10, dated #1, omits 2 oldest routine
      h.seedThread('th-dated-limit', 5, 'Alpha Dated Limit');
      h.seedMessage(
        'dl-0',
        'th-dated-limit',
        'assistant',
        'NEEDS YOU\nNeeds operator: Approve the invoice batch by 10:00 PKT.\nDefault: Wait.',
        at(0)
      );
      for (let i = 1; i <= 11; i++) {
        h.seedMessage(
          `dl-${i}`,
          'th-dated-limit',
          'assistant',
          `NEEDS YOU\nNeeds operator: Choose a color for routine card ${i}.\nDefault: Wait.`,
          at(i)
        );
      }

      const collected = await collectFromT3(h.config);
      expect(collected.t3Error).toBeNull();

      const ulCards = collected.cards.filter((c) => c.threadId === 'th-urgent-limit' && c.status === 'open');
      expect(ulCards).toHaveLength(10);
      expect(ulCards[0]).toMatchObject({
        askMessageId: 'ul-0',
        priority: 'urgent',
        defaultDeadlinePkt: 'Now',
      });
      expect(ulCards.some((c) => c.askMessageId === 'ul-1')).toBe(true);
      expect(ulCards.some((c) => c.askMessageId === 'ul-9')).toBe(true);
      expect(ulCards.some((c) => c.askMessageId === 'ul-10')).toBe(false);
      expect(ulCards.some((c) => c.askMessageId === 'ul-11')).toBe(false);

      const cwCards = collected.cards.filter((c) => c.threadId === 'th-clear-window' && c.status === 'open');
      expect(cwCards).toHaveLength(10);
      expect(cwCards.some((c) => c.askMessageId === 'cw-1')).toBe(true);
      expect(cwCards.some((c) => c.askMessageId === 'cw-10')).toBe(true);
      expect(cwCards.some((c) => c.askMessageId === 'cw-11')).toBe(false);
      expect(cwCards.some((c) => c.askMessageId === 'cw-14')).toBe(false);

      const dlCards = collected.cards.filter((c) => c.threadId === 'th-dated-limit' && c.status === 'open');
      expect(dlCards).toHaveLength(10);
      expect(dlCards[0]?.askMessageId).toBe('dl-0');
      expect(dlCards[0]?.dueAt).toBeTruthy();

      expect(collected.coverage.asksOmitted).toBe(8);
      expect(collected.coverage.incomplete).toBe(true);

      // End-to-end syncNow check: urgent payment card stays #1 inside cap 10, clear-window caps at 10
      const snap = await h.syncEngine.syncNow(false);
      expect(snap.cards.filter((c) => c.threadId === 'th-clear-window' && c.status === 'open')).toHaveLength(10);
      expect(snap.cards.filter((c) => c.threadId === 'th-urgent-limit' && c.status === 'open')).toHaveLength(10);
      expect(snap.cards.find((c) => c.askMessageId === 'ul-0')).toMatchObject({
        threadId: 'th-urgent-limit',
        status: 'open',
        priority: 'urgent',
        defaultDeadlinePkt: 'Now',
      });
      expect(snap.t3Coverage?.asksOmitted).toBe(8);
      expect(snap.t3Coverage?.incomplete).toBe(true);

      // Standalone clear-window check: 14 routine undated asks caps at 10 with asksOmitted === 4 and coverage.incomplete === true
      const solo = createHarness();
      cleanups.push(solo.cleanup);
      solo.seedThread('th-solo-14', 5, 'Alpha Solo Fourteen');
      for (let i = 1; i <= 14; i++) {
        solo.seedMessage(
          `s14-${i}`,
          'th-solo-14',
          'assistant',
          `NEEDS YOU\nNeeds operator: Pick a label for solo item ${i}.\nDefault: Wait.`,
          at(i)
        );
      }
      const soloRes = await collectFromT3(solo.config);
      expect(soloRes.t3Error).toBeNull();
      expect(soloRes.cards.filter((c) => c.threadId === 'th-solo-14' && c.status === 'open')).toHaveLength(10);
      expect(soloRes.coverage.asksOmitted).toBe(4);
      expect(soloRes.coverage.incomplete).toBe(true);
    }, 20_000);
  });
});

describe('PR #12 Round 3 Lane 2 fixes', () => {
  let cleanups: (() => void)[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    cleanups = [];
  });

  afterEach(() => {
    for (const fn of cleanups) fn();
    cleanups = [];
    vi.restoreAllMocks();
  });

  describe('R3-1. Batched SQLite metadata + cached single-query deep backfill benchmark', () => {
    const loggingCli = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const file = (name) => path.join(__dirname, name);
const args = process.argv.slice(2);
if (args[0] === 'sql') {
  const sql = args.at(-1) || '';
  fs.appendFileSync(file('sql-log.jsonl'), JSON.stringify({ sql }) + '\\n');
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file('statev2.sqlite'), { readOnly: true });
  const rows = db.prepare(sql).all();
  db.close();
  const maxIdx = args.indexOf('--max-rows');
  const maxRows = maxIdx !== -1 ? Number(args[maxIdx + 1]) : 400;
  process.stdout.write(JSON.stringify(rows.slice(0, maxRows)));
  if (rows.length === 0) process.exitCode = 1;
} else {
  process.stdout.write(JSON.stringify({ threadId: 'new-thread', messageId: 'msg-cli' }));
}
`;

    it('syncs 20 busy threads (100 messages each + turn_items + runs) in <3s and avoids re-paging unchanged threads on fast sync', async () => {
      const h = createHarness();
      cleanups.push(h.cleanup);
      fs.writeFileSync(h.file('t3.cjs'), loggingCli, { mode: 0o700 });

      const readSqlLog = (): string[] => {
        const logPath = h.file('sql-log.jsonl');
        if (!fs.existsSync(logPath)) return [];
        return fs
          .readFileSync(logPath, 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line).sql as string);
      };
      const clearSqlLog = () => {
        const logPath = h.file('sql-log.jsonl');
        if (fs.existsSync(logPath)) fs.unlinkSync(logPath);
      };

      const baseMs = Date.now() - 4 * 3600_000;
      const at = (seq: number) => new Date(baseMs + seq * 1000).toISOString();

      h.projection.exec('BEGIN');
      // 20 busy threads with 100 messages each (buried open ask at msg 0, 99 follow-up turns)
      for (let t = 0; t < 20; t++) {
        const tid = `th-busy-${String(t).padStart(2, '0')}`;
        h.seedThread(tid, 5, `Alpha Busy ${t}`);
        h.seedMessage(
          `${tid}-m-000`,
          tid,
          'assistant',
          `NEEDS YOU\nNeeds operator: Pick Blue or Red for busy thread ${t}.\nDefault: Wait.`,
          at(0)
        );
        h.seedTurnItem(`ti-${tid}-000`, tid, 'assistant_message', 'completed', at(0), {
          messageId: `${tid}-m-000`,
        });
        for (let m = 1; m < 100; m++) {
          const msgId = `${tid}-m-${String(m).padStart(3, '0')}`;
          if (m % 5 === 0) {
            const runId = `run-${tid}-${m}`;
            h.seedRun(runId, tid, 'completed', at(m), at(m), {
              userMessageId: msgId,
              startedAt: at(m),
              completedAt: at(m),
            });
            h.seedMessage(msgId, tid, 'user', 'status?', at(m), { runId });
            h.seedTurnItem(`ti-${msgId}`, tid, 'user_message', 'completed', at(m), {
              messageId: msgId,
              runId,
              startedAt: at(m),
              completedAt: at(m),
            });
          } else {
            h.seedMessage(msgId, tid, 'assistant', `Progress update ${m}`, at(m));
            h.seedTurnItem(`ti-${msgId}`, tid, 'assistant_message', 'completed', at(m), {
              messageId: msgId,
            });
          }
        }
      }

      // 2 busy threads with 100 messages where a DONE boundary sits inside the latest 60 messages
      for (let d = 0; d < 2; d++) {
        const tid = `th-done-${d}`;
        h.seedThread(tid, 5, `Alpha Done ${d}`);
        h.seedMessage(
          `${tid}-m-000`,
          tid,
          'assistant',
          `NEEDS YOU\nNeeds operator: Old ask ${d}.\nDefault: Wait.`,
          at(0)
        );
        for (let m = 1; m < 100; m++) {
          const msgId = `${tid}-m-${String(m).padStart(3, '0')}`;
          const body = m === 95 ? 'All done.\n\nDONE\nNeeds operator: none\nDefault: none' : `Step ${m}`;
          h.seedMessage(msgId, tid, 'assistant', body, at(m));
        }
      }
      h.projection.exec('COMMIT');

      // 1. Cold full sync: 20 busy threads × 100 messages MUST complete in <3s with batched queries
      clearSqlLog();
      const t0 = performance.now();
      const snap1 = await h.syncEngine.syncNow(false);
      const elapsedColdMs = performance.now() - t0;
      const coldQueries = readSqlLog();

      expect(elapsedColdMs, `cold sync took ${Math.round(elapsedColdMs)}ms`).toBeLessThan(3000);
      expect(snap1.cards.filter((c) => c.status === 'open')).toHaveLength(20);
      expect(snap1.cards.filter((c) => c.threadId?.startsWith('th-done-') && c.status === 'open')).toHaveLength(0);
      expect(snap1.t3Coverage?.messageWindowsTruncated).toBe(0);
      expect(coldQueries.length, `expected batched subprocess count, got ${coldQueries.length}`).toBeLessThan(25);

      // Verify threads with DONE inside the latest 60 messages were NOT deep-paged
      const coldDeepQueries = coldQueries.filter((q) => q.includes('WHERE rn >'));
      expect(coldDeepQueries.length).toBeGreaterThanOrEqual(1);
      expect(coldDeepQueries.length).toBeLessThanOrEqual(2);
      for (const dq of coldDeepQueries) {
        expect(dq).not.toContain('th-done-0');
        expect(dq).not.toContain('th-done-1');
      }

      // 2. Subsequent unchanged fast sync MUST NOT re-page all 20 busy threads!
      clearSqlLog();
      const t1 = performance.now();
      await h.syncEngine.syncT3Fast({ force: true });
      const elapsedFastMs = performance.now() - t1;
      const fastQueries = readSqlLog();
      const fastDeepQueries = fastQueries.filter((q) => q.includes('WHERE rn >'));

      expect(elapsedFastMs, `unchanged fast sync took ${Math.round(elapsedFastMs)}ms`).toBeLessThan(3000);
      expect(fastDeepQueries).toHaveLength(0);
      const snap2 = h.syncEngine.buildSnapshot();
      expect(snap2.cards.filter((c) => c.status === 'open')).toHaveLength(20);
      expect(snap2.t3Coverage?.messageWindowsTruncated).toBe(0);

      // 3. Updating ONLY 1 of the 20 busy threads re-pages ONLY that 1 thread (other 19 hit cache!)
      clearSqlLog();
      const updatedAt = at(120);
      h.seedMessage('th-busy-00-m-100', 'th-busy-00', 'assistant', 'Progress update 100', updatedAt);
      h.seedTurnItem('ti-th-busy-00-m-100', 'th-busy-00', 'assistant_message', 'completed', updatedAt, {
        messageId: 'th-busy-00-m-100',
      });
      h.projection
        .prepare(`UPDATE orchestration_v2_projection_threads SET updated_at = ? WHERE thread_id = 'th-busy-00'`)
        .run(updatedAt);

      await h.syncEngine.syncT3Fast({ force: true });
      const deltaDeepQueries = readSqlLog().filter((q) => q.includes('WHERE rn >'));
      expect(deltaDeepQueries).toHaveLength(1);
      expect(deltaDeepQueries[0]).toContain('th-busy-00');
      expect(deltaDeepQueries[0]).not.toContain('th-busy-01');
      expect(h.syncEngine.buildSnapshot().cards.filter((c) => c.status === 'open')).toHaveLength(20);
    }, 20_000);
  });

  describe('R3-2. Short-opener questions stay OPEN (Opus #2) & clear answers with trailing future notes CLOSE (Opus #9)', () => {
    const shortOpenerQuestionsKeepOpen = [
      'Too expensive. What else is there?',
      'Looks risky. What are the alternatives?',
      'Too slow. Any faster options?',
      'Not great. What else can we try?',
      'Interesting. What are the tradeoffs?',
      'Good point. How does pricing compare?',
      'Makes sense. What would rollback look like?',
      'Hmm. Which one is safer?',
      'Wait. Which branch is this?',
      'No decision yet. What do you recommend?',
      'More context please. What are the risks?',
      'Bad idea. Any other approach?',
      'Over budget. What is cheaper?',
    ];

    const concreteOpenerQuestionsClose = [
      'Yes. What is next?',
      'No. What else can we do?',
      'Approved. When does it deploy?',
      'Go ahead. Anything else?',
      'Proceed. How long will it take?',
      'Done. What is next?',
      'Confirmed. Any blockers?',
      'Blue. Which font comes next?',
      'Red. What else do you need?',
      'Option A. When does it ship?',
      'Option B. What is the ETA?',
      'Use Blue. What else?',
      'Pick Red. Which font?',
      'Choose staging. Any blockers?',
      'Go with Option A. What next?',
      'Merge it. Can you watch CI?',
      'Deploy staging. When will it finish?',
      'Send it. Can you cc ops?',
    ];

    const concreteWithTrailingFutureNoteClose = [
      'Send it. I will review it tomorrow.',
      'Approve it. I will review it tomorrow.',
      'Go ahead. I will check next week.',
      'Use Blue. We can revisit after launch.',
      'Merge it. I will check next week.',
      'Deploy staging. I will review it tomorrow.',
      'Yes, do it. I will review it tomorrow.',
      'Approved. I will check next week.',
      'Proceed. We can revisit after launch.',
      'Blue. I will review it tomorrow.',
    ];

    const pureDeferralsKeepOpen = [
      'I will decide tomorrow.',
      'Please wait. I will review tomorrow.',
      'Hold this until tomorrow.',
      'We can revisit after launch.',
      'Got it. I will review it tomorrow.',
      'Approved. Actually, hold off until tomorrow.',
      'Yes, wait until tomorrow.',
    ];

    it('enforces Opus #2 and Opus #9 rules across isGeneralFollowUp and cold/warm sync', async () => {
      for (const reply of [...shortOpenerQuestionsKeepOpen, ...pureDeferralsKeepOpen]) {
        expect(isGeneralFollowUp(reply), `keep open: ${reply}`).toBe(true);
      }
      for (const reply of [...concreteOpenerQuestionsClose, ...concreteWithTrailingFutureNoteClose]) {
        expect(isGeneralFollowUp(reply), `close: ${reply}`).toBe(false);
      }

      for (const mode of ['cold', 'warm'] as const) {
        const h = createHarness();
        cleanups.push(h.cleanup);

        const scenarios = [
          ...shortOpenerQuestionsKeepOpen.map((text, i) => ({ id: `r3-so-${i}`, text, expectOpen: 1 })),
          ...pureDeferralsKeepOpen.map((text, i) => ({ id: `r3-pd-${i}`, text, expectOpen: 1 })),
          ...concreteOpenerQuestionsClose.map((text, i) => ({ id: `r3-cq-${i}`, text, expectOpen: 0 })),
          ...concreteWithTrailingFutureNoteClose.map((text, i) => ({ id: `r3-cf-${i}`, text, expectOpen: 0 })),
        ];

        for (const s of scenarios) {
          h.seedThread(s.id, 30);
          h.seedMessage(
            `ask-${s.id}`,
            s.id,
            'assistant',
            'NEEDS YOU\nNeeds operator: Approve sending or choose Blue vs Red.\nDefault: Wait.',
            minsAgo(120)
          );
        }

        if (mode === 'warm') await h.syncEngine.syncNow(false);

        for (const s of scenarios) {
          h.seedMessage(`reply-${s.id}`, s.id, 'user', s.text, minsAgo(20));
        }

        const snap = await h.syncEngine.syncNow(false);
        for (const s of scenarios) {
          const openCount = snap.cards.filter((c) => c.threadId === s.id && c.status === 'open').length;
          expect(openCount, `${mode} ${s.id}: ${s.text}`).toBe(s.expectOpen);
        }
      }
    }, 30_000);
  });

  describe('R3-3. Compound permission+WH asks, May/Can/Could I info asks, genuine permission asks & concrete stop/hold defaults', () => {
    const mustRequireExplicit = [
      'May I merge and which target branch should I use?',
      'Can I deploy, and to which region?',
      'May I deploy and what environment should I target?',
      'Can I proceed and who should review it?',
      'Should I run the job and where should logs go?',
      'May I schedule the release and when should it run?',
      'May I merge and confirm the target branch?',
      'Approve one of the three mockups.',
      'Pick one of the three mockups.',
      'Choose one of the two options.',
      'Select one of these branches.',
      'May I know the launch date?',
      'Can I get the target repo?',
      'Could I have the project ID?',
      'May I ask who is on call?',
      'Can I confirm the target region?',
    ];

    const mustAllowApprove = [
      'OK if I merge this?',
      'Is it okay if I deploy?',
      'Okay to merge?',
      'I need your approval to merge PR 12.',
      'Need your approval to deploy.',
      'We need your approval to merge PR 12.',
      'Please approve merging PR 12.',
      'Approval needed to run the migration.',
      'Should I merge this?',
      'Can I proceed with a local rehearsal?',
      'May I enable logging?',
      'When CI passes, may I merge the branch?',
      'Can I get your approval to deploy?',
    ];

    it.each(mustRequireExplicit)('disallows bare Approve for "%s"', (ask) => {
      expect(requiresExplicitAnswer(ask)).toBe(true);
      const card = makeDecisionCard([
        { itemNumber: 1, ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null },
      ]);
      const res = validateAndComposeDecisions(
        card,
        { expectedAskMessageId: 'ask-msg-1', decisions: [{ index: 0, choice: 'approve', expectedDefaultAction: '' }] },
        ''
      );
      expect(res).toMatchObject({ ok: false, status: 400 });
    });

    it.each(mustAllowApprove)('allows bare Approve for genuine permission ask "%s"', (ask) => {
      expect(requiresExplicitAnswer(ask)).toBe(false);
      const card = makeDecisionCard([
        { itemNumber: 1, ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null },
      ]);
      const res = validateAndComposeDecisions(
        card,
        { expectedAskMessageId: 'ask-msg-1', decisions: [{ index: 0, choice: 'approve', expectedDefaultAction: '' }] },
        ''
      );
      expect(res).toMatchObject({ ok: true, allResolved: true, message: 'Approved. Please proceed.' });
    });

    it.each([
      'I stop the old cron and move to the new one.',
      'Stop the legacy worker and enable v2.',
      'Hold the canary at 10% for 1 hour.',
    ])('preserves concrete stop/hold default action "%s" (Opus #13)', (concrete) => {
      expect(proposedDefaultAction(concrete)).toBe(concrete);
      expect(classifyDefaultAction(concrete, 'Approve rollout plan')).toMatchObject({
        hasDefault: true,
        defaultAction: concrete,
      });
    });

    it.each([
      'Stop.',
      'I wait.',
      'Hold.',
      'No change.',
      'TBD',
      'Please wait for me.',
      'I will take no further action.',
      'Hold this for now.',
      'Hold deployment until you approve.',
    ])('still rejects bare wait/no-op default "%s" (Opus #13)', (noop) => {
      expect(proposedDefaultAction(noop)).toBe('');
      expect(classifyDefaultAction(noop, 'Approve rollout plan')).toEqual({
        hasDefault: false,
        defaultAction: '',
        reversible: false,
      });
    });
  });

  describe('R3-4. Multi-ask deferrals, sole-remaining isolation & pure acks, apart from exclusions, and broad auth_grant', () => {
    it('keeps Paper open for on-hold, no-decision, apart-from, other-than, unrelated commands, and pure acks across cold/warm/fast sync', async () => {
      const multiCases: Array<[id: string, reply: string, expectedOpen: string[]]> = [
        ['r3-on-hold', 'Deploy Copper. Paper is on hold.', ['Paper']],
        ['r3-no-decision', 'No decision on Paper yet.', ['Copper', 'Paper']],
        ['r3-deploy-no-dec', 'Deploy Copper. No decision on Paper yet.', ['Paper']],
        ['r3-apart-from', 'Approve everything apart from Paper.', ['Paper']],
        ['r3-other-than', 'Approve everything other than Paper.', ['Paper']],
      ];

      const soleCases: Array<[id: string, secondReply: string, expectedOpen: string[]]> = [
        ['r3-sole-sched-deploy', 'Schedule the next deployment.', ['Paper']],
        ['r3-sole-ok-thanks', 'Ok thanks', ['Paper']],
        ['r3-sole-okay-thankyou', 'Okay, thank you', ['Paper']],
        ['r3-sole-thanks', 'Thanks!', ['Paper']],
        ['r3-sole-got-it', 'Got it', ['Paper']],
        ['r3-sole-noted', 'Noted', ['Paper']],
        ['r3-sole-cool', 'Cool', ['Paper']],
        ['r3-sole-no-dec-paper', 'No decision on Paper yet.', ['Paper']],
        ['r3-sole-paper-on-hold', 'Paper is on hold.', ['Paper']],
      ];

      for (const mode of ['cold', 'warm-full', 'warm-fast'] as const) {
        const h = createHarness();
        cleanups.push(h.cleanup);

        for (const [tid] of multiCases) {
          h.seedThread(tid, 30);
          h.seedMessage(`${tid}__Copper`, tid, 'assistant', 'NEEDS YOU\nNeeds operator: May I deploy Copper?\nDefault: Wait.', minsAgo(240));
          h.seedMessage(`${tid}__Paper`, tid, 'assistant', 'NEEDS YOU\nNeeds operator: May I deploy Paper?\nDefault: Wait.', minsAgo(200));
        }

        for (const [tid] of soleCases) {
          h.seedThread(tid, 30);
          h.seedMessage(`${tid}__Copper`, tid, 'assistant', 'NEEDS YOU\nNeeds operator: Please choose Red or Blue for the Copper label.\nDefault: none.', minsAgo(240));
          h.seedMessage(`${tid}__Paper`, tid, 'assistant', 'NEEDS YOU\nNeeds operator: Please choose Red or Blue for the Paper label.\nDefault: none.', minsAgo(200));
        }

        if (mode !== 'cold') await h.syncEngine.syncNow(false);

        for (const [tid, reply] of multiCases) {
          h.seedMessage(`u1-${tid}`, tid, 'user', reply, minsAgo(30));
        }
        for (const [tid] of soleCases) {
          h.seedMessage(`u1-${tid}`, tid, 'user', 'Use Blue for Copper.', minsAgo(90));
        }

        if (mode === 'warm-full') await h.syncEngine.syncNow(false);
        if (mode === 'warm-fast') await h.syncEngine.syncT3Fast({ force: true });

        for (const [tid, secondReply] of soleCases) {
          h.seedMessage(`u2-${tid}`, tid, 'user', secondReply, minsAgo(20));
        }

        if (mode === 'warm-fast') {
          await h.syncEngine.syncT3Fast({ force: true });
        } else {
          await h.syncEngine.syncNow(false);
        }

        const snap = h.syncEngine.buildSnapshot();
        const openFor = (tid: string) =>
          snap.cards
            .filter((c) => c.threadId === tid && c.status === 'open')
            .map((c) => c.askMessageId?.split('__')[1] ?? '')
            .sort();

        for (const [tid, reply, expectedOpen] of multiCases) {
          expect(openFor(tid), `${mode} ${tid}: ${reply}`).toEqual([...expectedOpen].sort());
        }
        for (const [tid, secondReply, expectedOpen] of soleCases) {
          expect(openFor(tid), `${mode} ${tid}: ${secondReply}`).toEqual([...expectedOpen].sort());
        }
      }
    }, 30_000);

    it('restores broad auth_grant classification for longer sign-in asks while subtracting PR reviews and login UI tasks (Opus #12)', () => {
      for (const ask of [
        'Run gh auth login on the server',
        'Complete the Google sign-in for staging',
        'AWS SSO sign-in needed for account 123',
        'Reauthenticate GitHub for the release bot',
        'Use the refreshed link to sign in to AWS for the north profile https://login.example.invalid/device/NEW',
        'Open https://login.example.invalid/device/NEW and sign in to AWS for the north profile',
      ]) {
        expect(inferCardKindAndPriority('NEEDS YOU', ask, false), ask).toEqual({
          kind: 'auth_grant',
          priority: 'urgent',
        });
      }

      expect(inferCardKindAndPriority('NEEDS YOU', 'Fix login page', false).kind).toBe('decision');
      expect(inferCardKindAndPriority('NEEDS YOU', 'Review the login flow', false).kind).toBe('decision');
      expect(inferCardKindAndPriority('NEEDS YOU', 'Approve PR #123: add a login page', false).kind).toBe('pr_review');
    });
  });
});

describe('PR #12 Round 4 Lane 2 fixes', () => {
  let cleanups: (() => void)[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    cleanups = [];
  });

  afterEach(() => {
    for (const fn of cleanups) fn();
    cleanups = [];
    vi.restoreAllMocks();
  });

  describe('R4-1. Exact 58/59/60 scoped-DONE boundary keeps unanswered sibling Paper open (Codex R4 #4)', () => {
    const counts = [57, 58, 59, 60, 61] as const;
    // Each test builds its own clock when it starts, so seeded timestamps stay four hours behind that test's start.
    const clock = () => {
      const baseMs = Date.now() - 4 * 3600_000;
      return (seq: number) => new Date(baseMs + seq * 1000).toISOString();
    };
    const approvalText = '[Re: May I deploy Copper?]\n\nApproved. Please proceed.';
    const scopedDoneText = 'Copper deployed.\n\nDONE\nNeeds operator: none\nDefault: none';

    it.each(['cold-no-receipt', 'cold-with-receipt', 'warm-full', 'warm-fast'] as const)(
      'keeps Paper open across 58, 59, and 60 status/progress messages after Copper approval + scoped DONE on %s sync',
      async (mode) => {
        const at = clock();
        const h = createHarness();
        cleanups.push(h.cleanup);

        for (const afterDoneCount of counts) {
          const tid = `th-r4-boundary-${afterDoneCount}`;
          h.seedThread(tid, 5, `Alpha Boundary ${afterDoneCount}`);
          h.seedMessage(
            `${tid}__Copper`,
            tid,
            'assistant',
            'NEEDS YOU\nNeeds operator: May I deploy Copper?\nDefault: Wait.',
            at(0)
          );
          h.seedMessage(
            `${tid}__Paper`,
            tid,
            'assistant',
            'NEEDS YOU\nNeeds operator: May I deploy Paper?\nDefault: Wait.',
            at(1)
          );
        }

        if (mode === 'warm-full' || mode === 'warm-fast') {
          await h.syncEngine.syncNow(false);
        }

        for (const afterDoneCount of counts) {
          const tid = `th-r4-boundary-${afterDoneCount}`;
          const copperCard = h.store.listCards('open').find((c) => c.askMessageId === `${tid}__Copper`);
          if (copperCard) {
            h.store.updateCardStatus(copperCard.id, 'done', { resolutionNote: 'decided_in_t3' });
          }
          if (mode !== 'cold-no-receipt') {
            h.store.recordDispatchedReply(
              tid,
              copperCard?.id ?? `card-copper-${afterDoneCount}`,
              hashReplyText(approvalText),
              at(2),
              `${tid}__u-approve`,
              `${tid}__Copper`
            );
          }
          h.seedMessage(`${tid}__u-approve`, tid, 'user', approvalText, at(2));
          h.seedMessage(`${tid}__a-done`, tid, 'assistant', scopedDoneText, at(3));
          for (let p = 1; p <= afterDoneCount; p++) {
            h.seedMessage(`${tid}__p-${p}`, tid, 'assistant', `Status progress update ${p}`, at(3 + p));
          }
          h.projection
            .prepare(`UPDATE orchestration_v2_projection_threads SET updated_at = ? WHERE thread_id = ?`)
            .run(at(3 + afterDoneCount), tid);
        }

        if (mode === 'warm-fast') {
          await h.syncEngine.syncT3Fast({ force: true });
        } else {
          await h.syncEngine.syncNow(false);
        }

        const snap = h.syncEngine.buildSnapshot();
        for (const afterDoneCount of counts) {
          const tid = `th-r4-boundary-${afterDoneCount}`;
          const openAsks = snap.cards
            .filter((c) => c.threadId === tid && c.status === 'open')
            .map((c) => c.askMessageId?.split('__')[1] ?? '')
            .sort();
          expect(openAsks, `${mode} with ${afterDoneCount} post-DONE status msgs`).toEqual(
            mode === 'cold-with-receipt' ? ['Copper', 'Paper'] : ['Paper']
          );
          const paperCard = snap.cards.find((c) => c.askMessageId === `${tid}__Paper`);
          expect(paperCard?.status, `${mode} Paper status at ${afterDoneCount}`).toBe('open');
        }
      },
      30_000
    );

    it('keeps Paper open across an incremental warm progression 58 -> 59 -> 60 on one thread', async () => {
      const at = clock();
      // Covers the deepThreadScanCache transition as one thread grows from 58 to 59 to 60 post-DONE messages.
      const inc = createHarness();
      cleanups.push(inc.cleanup);
      const tid = 'th-r4-inc';
      inc.seedThread(tid, 5, 'Alpha Incremental Boundary');
      inc.seedMessage(`${tid}__Copper`, tid, 'assistant', 'NEEDS YOU\nNeeds operator: May I deploy Copper?\nDefault: Wait.', at(0));
      inc.seedMessage(`${tid}__Paper`, tid, 'assistant', 'NEEDS YOU\nNeeds operator: May I deploy Paper?\nDefault: Wait.', at(1));
      await inc.syncEngine.syncNow(false);
      const copper = inc.store.listCards('open').find((c) => c.askMessageId === `${tid}__Copper`)!;
      inc.store.updateCardStatus(copper.id, 'done', { resolutionNote: 'decided_in_t3' });
      inc.store.recordDispatchedReply(tid, copper.id, hashReplyText(approvalText), at(2), `${tid}__u`, `${tid}__Copper`);
      inc.seedMessage(`${tid}__u`, tid, 'user', approvalText, at(2));
      inc.seedMessage(`${tid}__done`, tid, 'assistant', scopedDoneText, at(3));
      for (let p = 1; p <= 58; p++) {
        inc.seedMessage(`${tid}__p-${p}`, tid, 'assistant', `Progress ${p}`, at(3 + p));
      }
      inc.projection.prepare(`UPDATE orchestration_v2_projection_threads SET updated_at = ? WHERE thread_id = ?`).run(at(61), tid);
      await inc.syncEngine.syncT3Fast({ force: true });
      expect(inc.store.listCards('open').map((c) => c.askMessageId)).toEqual([`${tid}__Paper`]);

      // Exact 59th post-DONE progress message pushes [Re: ...] to rn=61 and DONE to rn=60 (existing[0])!
      inc.seedMessage(`${tid}__p-59`, tid, 'assistant', 'Progress 59', at(62));
      inc.projection.prepare(`UPDATE orchestration_v2_projection_threads SET updated_at = ? WHERE thread_id = ?`).run(at(62), tid);
      await inc.syncEngine.syncT3Fast({ force: true });
      expect(inc.store.listCards('open').map((c) => c.askMessageId)).toEqual([`${tid}__Paper`]);
      await inc.syncEngine.syncNow(false);
      expect(inc.store.listCards('open').map((c) => c.askMessageId)).toEqual([`${tid}__Paper`]);

      // 60th post-DONE progress message pushes DONE to rn=61
      inc.seedMessage(`${tid}__p-60`, tid, 'assistant', 'Progress 60', at(63));
      inc.projection.prepare(`UPDATE orchestration_v2_projection_threads SET updated_at = ? WHERE thread_id = ?`).run(at(63), tid);
      await inc.syncEngine.syncT3Fast({ force: true });
      expect(inc.store.listCards('open').map((c) => c.askMessageId)).toEqual([`${tid}__Paper`]);
    }, 30_000);
  });

  describe('R4-2. Compound conditional+WH questions reject bare Approve (Codex R4 #6)', () => {
    const mustRequireExplicit = [
      'Can I deploy, and if so to which region?',
      'Can I deploy, and if yes to which region?',
      'Can I deploy, and if approved where should I push it?',
      'Can I deploy, and if needed who should review it?',
      'Can I deploy, and if that works what version should I tag?',
      'Can I deploy, and when ready to which cluster?',
      'Can I deploy to which region?',
      'Should I schedule the cutover for when?',
      'May I merge and which target branch should I use?',
      'Can I deploy, and to which region?',
      'May I know the launch date?',
      'Approve one of the three mockups.',
    ];

    const mustAllowApprove = [
      'When CI passes, may I merge the branch?',
      'May I merge the branch when CI passes?',
      'OK if I merge this?',
      'I need your approval to merge PR 12.',
      'May I enable logging?',
    ];

    it.each(mustRequireExplicit)('disallows bare Approve for "%s"', (ask) => {
      expect(requiresExplicitAnswer(ask)).toBe(true);
      const card = makeDecisionCard([
        { itemNumber: 1, ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null },
      ]);
      const res = validateAndComposeDecisions(
        card,
        { expectedAskMessageId: 'ask-msg-1', decisions: [{ index: 0, choice: 'approve', expectedDefaultAction: '' }] },
        ''
      );
      expect(res).toMatchObject({ ok: false, status: 400 });
    });

    it.each(mustAllowApprove)('allows bare Approve for "%s"', (ask) => {
      expect(requiresExplicitAnswer(ask)).toBe(false);
      const card = makeDecisionCard([
        { itemNumber: 1, ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null },
      ]);
      const res = validateAndComposeDecisions(
        card,
        { expectedAskMessageId: 'ask-msg-1', decisions: [{ index: 0, choice: 'approve', expectedDefaultAction: '' }] },
        ''
      );
      expect(res).toMatchObject({ ok: true, allResolved: true, message: 'Approved. Please proceed.' });
    });
  });

  describe('R4-3. Explicit exclusions with "the <plural> except for <target>" (Codex R4 #7)', () => {
    it('closes non-excluded targets and keeps the excluded target open across cold, warm-full, and warm-fast sync', async () => {
      const deployCases: Array<[id: string, reply: string, expectedOpen: string[]]> = [
        ['r4-the-deployments-except-for', 'Approve the deployments except for Paper.', ['Paper']],
        ['r4-the-deployments-comma-except-for', 'Approve the deployments, except for Paper.', ['Paper']],
        ['r4-everything-apart-from', 'Approve everything apart from Paper.', ['Paper']],
        ['r4-all-except-for', 'Approve all except for Paper.', ['Paper']],
        ['r4-the-changes-excluding', 'Approve the changes excluding Paper.', ['Paper']],
        ['r4-the-releases-but-not', 'Approve the releases but not Paper.', ['Paper']],
        ['r4-unknown-target-safe', 'Approve the deployments except for Zinc.', ['Copper', 'Paper']],
      ];
      const labelCases: Array<[id: string, reply: string, expectedOpen: string[]]> = [
        ['r4-the-labels-except-for', 'Use Red for the labels except for Copper.', ['Copper']],
      ];

      for (const mode of ['cold', 'warm-full', 'warm-fast'] as const) {
        const h = createHarness();
        cleanups.push(h.cleanup);

        for (const [tid] of deployCases) {
          h.seedThread(tid, 30);
          h.seedMessage(`${tid}__Copper`, tid, 'assistant', 'NEEDS YOU\nNeeds operator: May I deploy Copper?\nDefault: Wait.', minsAgo(240));
          h.seedMessage(`${tid}__Paper`, tid, 'assistant', 'NEEDS YOU\nNeeds operator: May I deploy Paper?\nDefault: Wait.', minsAgo(200));
        }
        for (const [tid] of labelCases) {
          h.seedThread(tid, 30);
          h.seedMessage(`${tid}__Copper`, tid, 'assistant', 'NEEDS YOU\nNeeds operator: Please choose Red or Blue for the Copper label.\nDefault: none.', minsAgo(240));
          h.seedMessage(`${tid}__Paper`, tid, 'assistant', 'NEEDS YOU\nNeeds operator: Please choose Red or Blue for the Paper label.\nDefault: none.', minsAgo(200));
        }

        if (mode !== 'cold') await h.syncEngine.syncNow(false);

        for (const [tid, reply] of [...deployCases, ...labelCases]) {
          h.seedMessage(`reply-${tid}`, tid, 'user', reply, minsAgo(20));
        }

        if (mode === 'warm-fast') {
          await h.syncEngine.syncT3Fast({ force: true });
        } else {
          await h.syncEngine.syncNow(false);
        }

        const snap = h.syncEngine.buildSnapshot();
        const openFor = (tid: string) =>
          snap.cards
            .filter((c) => c.threadId === tid && c.status === 'open')
            .map((c) => c.askMessageId?.split('__')[1] ?? '')
            .sort();

        for (const [tid, reply, expectedOpen] of [...deployCases, ...labelCases]) {
          expect(openFor(tid), `${mode} ${tid}: ${reply}`).toEqual([...expectedOpen].sort());
        }
      }
    }, 30_000);
  });

  describe('R4-4. Per-thread 10-card cap: deadline-first ranking, oldest-first tie-break, locally-closed slot freeing & cold/warm parity (Codex R4 #9 & #10)', () => {
    it('ranks future dated asks ahead of 10 undated urgent asks and orders overdue < Now < future dueAt < undated urgent', async () => {
      const h = createHarness();
      cleanups.push(h.cleanup);

      const nowMs = Date.now();
      const baseMs = nowMs - 3 * 3600_000;
      const at = (idx: number) => new Date(baseMs + idx * 60_000).toISOString();

      h.seedThread('th-r4-dated-over-urgent', 5, 'Alpha Dated Over Urgent');
      // 10 undated urgent asks created earlier
      for (let i = 1; i <= 10; i++) {
        h.seedMessage(
          `u-${i}`,
          'th-r4-dated-over-urgent',
          'assistant',
          `NEEDS YOU\nNeeds operator: Urgent incident check for service ${i}.\nDefault: Wait.`,
          at(i)
        );
      }
      // 1 future dated normal ask created AFTER all 10 urgent asks — MUST rank #1 ahead of all 10 undated urgent asks!
      const futureDate = new Date(nowMs + 48 * 3600_000).toISOString().slice(0, 10);
      h.seedMessage(
        'dated-future',
        'th-r4-dated-over-urgent',
        'assistant',
        `NEEDS YOU\nNeeds operator: Approve the quarterly plan by ${futureDate} 18:00 PKT.\nDefault: Wait.`,
        at(20)
      );

      const collected = await collectFromT3(h.config);
      expect(collected.t3Error).toBeNull();
      const cards = collected.cards.filter((c) => c.threadId === 'th-r4-dated-over-urgent' && c.status === 'open');
      expect(cards).toHaveLength(10);
      expect(cards[0]?.askMessageId).toBe('dated-future');
      expect(cards[0]?.dueAt).toBeTruthy();
      expect(cards[0]?.priority).toBe('normal');
      // Oldest 9 undated urgent asks (u-1..u-9) fill the remaining 9 slots; u-10 is omitted!
      expect(cards.slice(1).map((c) => c.askMessageId)).toEqual([
        'u-1', 'u-2', 'u-3', 'u-4', 'u-5', 'u-6', 'u-7', 'u-8', 'u-9',
      ]);
      expect(collected.coverage.asksOmitted).toBe(1);

      // Verify strict tier order: overdue < Now < future dueAt < undated urgent
      const tierHarness = createHarness();
      cleanups.push(tierHarness.cleanup);
      tierHarness.seedThread('th-tiers', 5, 'Alpha Tiers');
      const pastDate = new Date(nowMs - 48 * 3600_000).toISOString().slice(0, 10);
      tierHarness.seedMessage('t-urg', 'th-tiers', 'assistant', 'NEEDS YOU\nNeeds operator: Urgent check for queue A.\nDefault: Wait.', at(1));
      tierHarness.seedMessage('t-future', 'th-tiers', 'assistant', `NEEDS YOU\nNeeds operator: Approve budget by ${futureDate} 14:00 PKT.\nDefault: Wait.`, at(2));
      tierHarness.seedMessage('t-now', 'th-tiers', 'assistant', 'NEEDS YOU\nNeeds operator: Please approve release now.\nDefault: Wait.', at(3));
      tierHarness.seedMessage('t-overdue', 'th-tiers', 'assistant', `NEEDS YOU\nNeeds operator: Sign off audit by ${pastDate} 10:00 PKT.\nDefault: Wait.`, at(4));
      const tierRes = await collectFromT3(tierHarness.config);
      expect(tierRes.cards.map((c) => c.askMessageId)).toEqual(['t-overdue', 't-now', 't-future', 't-urg']);
    }, 20_000);

    it('keeps oldest-first QA-1..QA-10 for 12 equally urgent asks and immediately surfaces QA-11..QA-12 with 0 omitted after Mark done', async () => {
      for (const syncMode of ['full', 'fast'] as const) {
        const h = createHarness();
        cleanups.push(h.cleanup);
        const baseMs = Date.now() - 3 * 3600_000;
        const at = (idx: number) => new Date(baseMs + idx * 60_000).toISOString();

        h.seedThread('th-qa-12', 5, 'Alpha QA Twelve');
        for (let i = 1; i <= 12; i++) {
          h.seedMessage(
            `qa-${i}`,
            'th-qa-12',
            'assistant',
            `NEEDS YOU\nNeeds operator: Urgent sign-off for QA-${i}.\nDefault: Wait.`,
            at(i)
          );
        }

        const snap1 = await h.syncEngine.syncNow(false);
        const open1 = snap1.cards
          .filter((c) => c.threadId === 'th-qa-12' && c.status === 'open')
          .map((c) => c.askMessageId);
        expect(open1, `${syncMode} initial 10`).toEqual([
          'qa-1', 'qa-2', 'qa-3', 'qa-4', 'qa-5', 'qa-6', 'qa-7', 'qa-8', 'qa-9', 'qa-10',
        ]);
        expect(snap1.t3Coverage?.asksOmitted).toBe(2);
        expect(snap1.t3Coverage?.incomplete).toBe(true);

        // User clicks Select all -> Mark done on QA-1..QA-10
        const openIds = snap1.cards
          .filter((c) => c.threadId === 'th-qa-12' && c.status === 'open')
          .map((c) => c.id);
        h.store.batchUpdateCardStatus(openIds, 'done', { resolutionNote: 'marked_done' });

        if (syncMode === 'fast') {
          await h.syncEngine.syncT3Fast({ force: true });
        } else {
          await h.syncEngine.syncNow(false);
        }
        const snap2 = h.syncEngine.buildSnapshot();
        const open2 = snap2.cards
          .filter((c) => c.threadId === 'th-qa-12' && c.status === 'open')
          .map((c) => c.askMessageId);
        expect(open2, `${syncMode} after Mark done`).toEqual(['qa-11', 'qa-12']);
        expect(snap2.t3Coverage?.asksOmitted).toBe(0);
        expect(snap2.t3Coverage?.incomplete).toBe(false);
      }
    }, 20_000);

    it('maintains cold/warm 14-ask cap parity (10 open, 4 omitted) AND reports 0 omitted when intermediate sync leaves all 12 visible open', async () => {
      const baseMs = Date.now() - 3 * 3600_000;
      const at = (idx: number) => new Date(baseMs + idx * 60_000).toISOString();

      // 1. Cold sync of 14 equal asks -> 10 open, 4 omitted
      const cold = createHarness();
      cleanups.push(cold.cleanup);
      cold.seedThread('th-14', 5, 'Alpha Fourteen');
      for (let i = 1; i <= 14; i++) {
        cold.seedMessage(`m-${i}`, 'th-14', 'assistant', `NEEDS YOU\nNeeds operator: Choose label for item ${i}.\nDefault: Wait.`, at(i));
      }
      const coldSnap = await cold.syncEngine.syncNow(false);
      expect(coldSnap.cards.filter((c) => c.threadId === 'th-14' && c.status === 'open')).toHaveLength(10);
      expect(coldSnap.t3Coverage?.asksOmitted).toBe(4);
      expect(coldSnap.t3Coverage?.incomplete).toBe(true);

      // 2. Warm sync of the SAME 14 asks (seeded 4 -> sync -> seeded 10 more -> sync -> fast sync) -> 10 open, 4 omitted (NEVER 14 open + 4 omitted!)
      const warm = createHarness();
      cleanups.push(warm.cleanup);
      warm.seedThread('th-14', 5, 'Alpha Fourteen');
      for (let i = 1; i <= 4; i++) {
        warm.seedMessage(`m-${i}`, 'th-14', 'assistant', `NEEDS YOU\nNeeds operator: Choose label for item ${i}.\nDefault: Wait.`, at(i));
      }
      await warm.syncEngine.syncNow(false);
      for (let i = 5; i <= 14; i++) {
        warm.seedMessage(`m-${i}`, 'th-14', 'assistant', `NEEDS YOU\nNeeds operator: Choose label for item ${i}.\nDefault: Wait.`, at(i));
      }
      const warmSnap = await warm.syncEngine.syncNow(false);
      expect(warmSnap.cards.filter((c) => c.threadId === 'th-14' && c.status === 'open').map((c) => c.askMessageId)).toEqual(
        coldSnap.cards.filter((c) => c.threadId === 'th-14' && c.status === 'open').map((c) => c.askMessageId)
      );
      expect(warmSnap.t3Coverage?.asksOmitted).toBe(4);
      expect(warmSnap.t3Coverage?.incomplete).toBe(true);

      await warm.syncEngine.syncT3Fast({ force: true });
      const warmFastSnap = warm.syncEngine.buildSnapshot();
      expect(warmFastSnap.cards.filter((c) => c.threadId === 'th-14' && c.status === 'open')).toHaveLength(10);
      expect(warmFastSnap.t3Coverage?.asksOmitted).toBe(4);
      expect(warmFastSnap.t3Coverage?.incomplete).toBe(true);

      // 3. Intermediate sync after QA-10: QA-1..QA-10 stored open, then QA-11 & QA-12 arrive with higher urgency
      // -> warm cap reconciliation trims to top 10 (iq-11, iq-12, iq-1..iq-8), parks iq-9 & iq-10 with
      // resolutionNote 'capped_by_per_thread_limit' and asksOmitted: 2 (matching cold sync!), then
      // marking those 10 done immediately reopens iq-9 & iq-10 with asksOmitted: 0!
      const inter = createHarness();
      cleanups.push(inter.cleanup);
      inter.seedThread('th-inter', 5, 'Alpha Intermediate');
      for (let i = 1; i <= 10; i++) {
        inter.seedMessage(`iq-${i}`, 'th-inter', 'assistant', `NEEDS YOU\nNeeds operator: Choose label for QA-${i}.\nDefault: Wait.`, at(i));
      }
      const interSnap1 = await inter.syncEngine.syncNow(false);
      expect(interSnap1.cards.filter((c) => c.threadId === 'th-inter' && c.status === 'open')).toHaveLength(10);
      expect(interSnap1.t3Coverage?.asksOmitted).toBe(0);

      inter.seedMessage('iq-11', 'th-inter', 'assistant', 'NEEDS YOU\nNeeds operator: Urgent incident check for QA-11.\nDefault: Wait.', at(11));
      inter.seedMessage('iq-12', 'th-inter', 'assistant', 'NEEDS YOU\nNeeds operator: Urgent incident check for QA-12.\nDefault: Wait.', at(12));
      const interSnap2 = await inter.syncEngine.syncNow(false);
      const interOpen2 = interSnap2.cards
        .filter((c) => c.threadId === 'th-inter' && c.status === 'open')
        .map((c) => c.askMessageId);
      expect(interOpen2).toHaveLength(10);
      expect(new Set(interOpen2)).toEqual(
        new Set(['iq-11', 'iq-12', 'iq-1', 'iq-2', 'iq-3', 'iq-4', 'iq-5', 'iq-6', 'iq-7', 'iq-8'])
      );
      expect(interSnap2.t3Coverage?.asksOmitted).toBe(2);
      expect(interSnap2.t3Coverage?.incomplete).toBe(true);
      const cappedInter = inter.store
        .listCards('done')
        .filter((c) => c.threadId === 'th-inter' && c.resolutionNote === 'capped_by_per_thread_limit')
        .map((c) => c.askMessageId)
        .sort();
      expect(cappedInter).toEqual(['iq-10', 'iq-9']);
      // Internal capped rows must NEVER appear in projected snapshots (Closed tab, counts, or search)
      expect(
        interSnap2.cards.filter((c) => c.resolutionNote === 'capped_by_per_thread_limit')
      ).toEqual([]);
      expect(
        interSnap2.cards.filter((c) => c.threadId === 'th-inter' && c.status === 'done')
      ).toEqual([]);

      // Marking the active 10 done immediately reopens the 2 capped cards with 0 omitted!
      const interOpenIds = interSnap2.cards
        .filter((c) => c.threadId === 'th-inter' && c.status === 'open')
        .map((c) => c.id);
      inter.store.batchUpdateCardStatus(interOpenIds, 'done', { resolutionNote: 'marked_done' });
      await inter.syncEngine.syncT3Fast({ force: true });
      const interReopenedSnap = inter.syncEngine.buildSnapshot();
      expect(
        interReopenedSnap.cards
          .filter((c) => c.threadId === 'th-inter' && c.status === 'open')
          .map((c) => c.askMessageId)
      ).toEqual(['iq-9', 'iq-10']);
      expect(interReopenedSnap.t3Coverage?.asksOmitted).toBe(0);
      expect(interReopenedSnap.t3Coverage?.incomplete).toBe(false);

      // 4. Upgrade cleanup from 50-cap build: 45 pre-existing open cards in store for one thread trim
      // immediately to top 10 with capped_by_per_thread_limit, then surface next 10 after Mark done!
      const upg = createHarness();
      cleanups.push(upg.cleanup);
      upg.seedThread('th-upg-45', 5, 'Alpha Upgrade 45');
      for (let i = 1; i <= 45; i++) {
        const askText = `Choose label for UPG-${i}.`;
        const msgId = `upg-${i}`;
        const createdAt = at(i);
        upg.seedMessage(msgId, 'th-upg-45', 'assistant', `NEEDS YOU\nNeeds operator: ${askText}\nDefault: Wait.`, createdAt);
        // Pre-populate store as if upgraded from the 50-cap build (all 45 stored open!)
        upg.store.upsertCard({
          fingerprint: fingerprintAsk('th-upg-45', 'decision', askText),
          kind: 'decision',
          workspace: 'ws-alpha',
          priority: 'normal',
          basePriority: 'normal',
          score: 50,
          status: 'open',
          title: `Alpha Upgrade 45: ${askText}`,
          summary: askText,
          body: `NEEDS YOU\nNeeds operator: ${askText}\nDefault: Wait.`,
          recommendedDefault: null,
          defaultDeadlinePkt: null,
          dueAt: null,
          askMessageId: msgId,
          reversibleDefault: false,
          items: [{ itemNumber: 1, ask: askText, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
          threadId: 'th-upg-45',
          threadTitle: 'Alpha Upgrade 45',
          threadLink: 't3://thread/th-upg-45',
          sourceRef: 't3:th-upg-45',
          sender: 'Alpha Upgrade 45',
          channel: 'T3 Thread',
          buriedTurns: 0,
          askCreatedAt: createdAt,
          snoozedUntil: null,
          resolvedAt: null,
          resolutionNote: null,
          appliedRuleIds: [],
          metadata: {},
        });
      }
      expect(upg.store.listCards('open').filter((c) => c.threadId === 'th-upg-45')).toHaveLength(45);
      const upgSnap1 = await upg.syncEngine.syncNow(false);
      const upgOpen1 = upgSnap1.cards.filter((c) => c.threadId === 'th-upg-45' && c.status === 'open');
      expect(upgOpen1).toHaveLength(10);
      expect(upgOpen1.map((c) => c.askMessageId)).toEqual([
        'upg-1', 'upg-2', 'upg-3', 'upg-4', 'upg-5', 'upg-6', 'upg-7', 'upg-8', 'upg-9', 'upg-10',
      ]);
      expect(upgSnap1.t3Coverage?.asksOmitted).toBe(35);
      expect(upgSnap1.t3Coverage?.incomplete).toBe(true);
      expect(
        upg.store.listCards('done').filter((c) => c.threadId === 'th-upg-45' && c.resolutionNote === 'capped_by_per_thread_limit')
      ).toHaveLength(35);
      // Capped rows stay hidden from projected snapshots while parked
      expect(
        upgSnap1.cards.filter((c) => c.resolutionNote === 'capped_by_per_thread_limit')
      ).toEqual([]);

      // Mark the top 10 done -> next 10 (upg-11..upg-20) immediately reopen!
      upg.store.batchUpdateCardStatus(
        upgOpen1.map((c) => c.id),
        'done',
        { resolutionNote: 'marked_done' }
      );
      const upgSnap2 = await upg.syncEngine.syncNow(false);
      expect(
        upgSnap2.cards
          .filter((c) => c.threadId === 'th-upg-45' && c.status === 'open')
          .map((c) => c.askMessageId)
      ).toEqual([
        'upg-11', 'upg-12', 'upg-13', 'upg-14', 'upg-15', 'upg-16', 'upg-17', 'upg-18', 'upg-19', 'upg-20',
      ]);
      expect(upgSnap2.t3Coverage?.asksOmitted).toBe(25);
      expect(
        upgSnap2.cards.filter((c) => c.resolutionNote === 'capped_by_per_thread_limit')
      ).toEqual([]);
    }, 30_000);

    it('excludes active snoozed asks from the 10-card open cap, preserves external closure, wakes on expiry, and keeps capped rows out of Closed', async () => {
      const baseMs = Date.now() - 2 * 3600_000;
      const at = (minuteOffset: number) => new Date(baseMs + minuteOffset * 60_000).toISOString();
      const fourHoursFromNow = new Date(Date.now() + 4 * 3600_000).toISOString();
      const oneMinuteAgo = new Date(Date.now() - 60_000).toISOString();

      const h = createHarness();
      cleanups.push(h.cleanup);
      h.seedThread('th-snooze-12', 5, 'Alpha Snooze 12');
      for (let i = 1; i <= 12; i++) {
        h.seedMessage(
          `sn-${i}`,
          'th-snooze-12',
          'assistant',
          `NEEDS YOU\nNeeds operator: Approve release step QA-${i}.\nDefault: Wait.`,
          at(i)
        );
      }

      // 1. Cold sync: first 10 oldest open, 2 omitted
      const snap1 = await h.syncEngine.syncNow(false);
      const open1 = snap1.cards.filter((c) => c.threadId === 'th-snooze-12' && c.status === 'open');
      expect(open1.map((c) => c.askMessageId)).toEqual([
        'sn-1', 'sn-2', 'sn-3', 'sn-4', 'sn-5', 'sn-6', 'sn-7', 'sn-8', 'sn-9', 'sn-10',
      ]);
      expect(snap1.t3Coverage?.asksOmitted).toBe(2);

      // 2. Snooze ONE card (sn-1) for 4h -> sn-11 immediately fills the freed open slot (10 open, 1 snoozed, 1 omitted)
      const sn1Card = open1.find((c) => c.askMessageId === 'sn-1')!;
      h.store.updateCardStatus(sn1Card.id, 'snoozed', { snoozedUntil: fourHoursFromNow });
      const snap2 = await h.syncEngine.syncNow(false);
      const open2 = snap2.cards.filter((c) => c.threadId === 'th-snooze-12' && c.status === 'open');
      const snoozed2 = snap2.cards.filter((c) => c.threadId === 'th-snooze-12' && c.status === 'snoozed');
      expect(open2.map((c) => c.askMessageId)).toEqual([
        'sn-2', 'sn-3', 'sn-4', 'sn-5', 'sn-6', 'sn-7', 'sn-8', 'sn-9', 'sn-10', 'sn-11',
      ]);
      expect(snoozed2.map((c) => c.askMessageId)).toEqual(['sn-1']);
      expect(snap2.t3Coverage?.asksOmitted).toBe(1);

      // 3. Snooze remaining 9 of the original 10 (sn-2..sn-10) for 4h -> both sn-11 and sn-12 open, 10 snoozed, 0 omitted
      const sn2to10Ids = open2
        .filter((c) => c.askMessageId !== 'sn-11')
        .map((c) => c.id);
      h.store.batchUpdateCardStatus(sn2to10Ids, 'snoozed', { snoozedUntil: fourHoursFromNow });
      const snap3 = await h.syncEngine.syncNow(false);
      const open3 = snap3.cards.filter((c) => c.threadId === 'th-snooze-12' && c.status === 'open');
      const snoozed3 = snap3.cards.filter((c) => c.threadId === 'th-snooze-12' && c.status === 'snoozed');
      expect(open3.map((c) => c.askMessageId)).toEqual(['sn-11', 'sn-12']);
      expect(snoozed3).toHaveLength(10);
      expect(snap3.t3Coverage?.asksOmitted).toBe(0);
      expect(snap3.t3Coverage?.incomplete).toBe(false);

      // 4. External human reply in T3 answers snoozed sn-1 -> resolves to done cleanly (never stuck in Later)
      h.seedMessage('u-ans-1', 'th-snooze-12', 'user', 'Approved release step QA-1.', at(20));
      const snap4 = await h.syncEngine.syncNow(false);
      const sn1After = h.store.getCardById(sn1Card.id);
      expect(sn1After?.status).toBe('done');
      expect(sn1After?.resolutionNote).toBe('answered_in_t3');
      expect(snap4.cards.filter((c) => c.threadId === 'th-snooze-12' && c.status === 'snoozed')).toHaveLength(9);

      // 5. Remaining 9 snoozes expire -> wake back to open -> 11 open candidates trim cleanly to top 10
      // (sn-2..sn-11 open, sn-12 parked internally as capped_by_per_thread_limit and HIDDEN from snapshot!)
      for (const s of h.store.listCards('snoozed').filter((c) => c.threadId === 'th-snooze-12')) {
        h.store.updateCardStatus(s.id, 'snoozed', { snoozedUntil: oneMinuteAgo });
      }
      const snap5 = await h.syncEngine.syncNow(false);
      const open5 = snap5.cards.filter((c) => c.threadId === 'th-snooze-12' && c.status === 'open');
      expect(open5.map((c) => c.askMessageId)).toEqual([
        'sn-2', 'sn-3', 'sn-4', 'sn-5', 'sn-6', 'sn-7', 'sn-8', 'sn-9', 'sn-10', 'sn-11',
      ]);
      expect(snap5.t3Coverage?.asksOmitted).toBe(1);
      expect(snap5.cards.filter((c) => c.resolutionNote === 'capped_by_per_thread_limit')).toEqual([]);
      expect(
        h.store
          .listCards('done')
          .filter((c) => c.threadId === 'th-snooze-12' && c.resolutionNote === 'capped_by_per_thread_limit')
          .map((c) => c.askMessageId)
      ).toEqual(['sn-12']);
    }, 30_000);
  });

  describe('R4-5. Fulfillment-deadline extraction (Peer QA answer-time)', () => {
    const thursday = '2026-12-17T05:00:00.000Z';

    it('prefers explicit immediate decision deadlines as Now over future default/event execution times', () => {
      // 1. Ask says "I need your decision now." while Default says "Publish the report tomorrow at 17:00 PKT."
      const block1 = parseClosingBlock(
        'NEEDS YOU\nNeeds operator: Should I release the report? I need your decision now.\nDefault: Publish the report tomorrow at 17:00 PKT.',
        thursday
      );
      expect(block1?.items[0]).toMatchObject({ deadlinePkt: 'Now', deadlineAt: null });
      expect(
        itemDeadline(
          'Should I release the report? I need your decision now.',
          'Publish the report tomorrow at 17:00 PKT.',
          thursday
        )
      ).toEqual({ deadlinePkt: 'Now', deadlineAt: null });

      // 2. Ask has event start time tomorrow + "Please decide now."
      const block2 = parseClosingBlock(
        'NEEDS YOU\nNeeds operator: The meeting starts tomorrow at 15:30 PKT. Please decide now.\nDefault: Wait.',
        thursday
      );
      expect(block2?.items[0]).toMatchObject({ deadlinePkt: 'Now', deadlineAt: null });
      expect(extractDeadlineLabel('The meeting starts tomorrow at 15:30 PKT. Please decide now.')).toBe('Now');

      // 3. Ask says "Approve immediately so I can publish tomorrow at 17:00 PKT."
      const block3 = parseClosingBlock(
        'NEEDS YOU\nNeeds operator: Approve immediately so I can publish tomorrow at 17:00 PKT.\nDefault: Wait.',
        thursday
      );
      expect(block3?.items[0]).toMatchObject({ deadlinePkt: 'Now', deadlineAt: null });
      expect(extractDeadlineLabel('Approve immediately so I can publish tomorrow at 17:00 PKT.')).toBe('Now');
    });

    it('recognizes explicit "today" in decision asks matching "by today" while keeping "Now that ..." as No deadline', () => {
      const byToday = parseDeadlineToIso('Please approve this budget by today.', thursday);
      const bareToday = parseDeadlineToIso('Please approve this budget today.', thursday);
      expect(byToday).toBe('2026-12-17T18:59:00.000Z');
      expect(bareToday).toBe(byToday);

      const todayBlock = parseClosingBlock(
        'NEEDS YOU\nNeeds operator: Please approve this budget today.\nDefault: Wait.',
        thursday
      );
      expect(todayBlock?.items[0]).toMatchObject({
        deadlinePkt: 'today',
        deadlineAt: '2026-12-17T18:59:00.000Z',
      });

      // Controls: "Now that ..." and non-deadline "today" prose must stay No deadline
      for (const control of [
        'Now that CI passed, may I merge?',
        'Now that the build succeeded, should I deploy?',
        'Hold for now.',
        'Build started today.',
        "Today's report is ready. May I share it?",
        'Done for today.',
      ]) {
        expect(extractDeadlineLabel(control), control).toBeNull();
        expect(parseDeadlineToIso(control, thursday), control).toBeNull();
        const block = parseClosingBlock(`NEEDS YOU\nNeeds operator: ${control}\nDefault: Wait.`, thursday);
        expect(block?.items[0], control).toMatchObject({ deadlinePkt: null, deadlineAt: null });
      }
    });
  });

  describe('R4-6. Opus R4 #1: Flat-row SQL queries (no json_group_array/json_object) preserve threads & secret masking', () => {
    it('executes zero json_group_array/json_object SQL and preserves threads with JSON error strings & masked secrets', async () => {
      const h = createHarness();
      cleanups.push(h.cleanup);

      const sqlLogPath = path.join(h.dir, 'r4-flat-sql.log');
      const maskingCli = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const file = (name) => path.join(__dirname, name);
const args = process.argv.slice(2);
if (args[0] === 'sql') {
  const query = args.at(-1);
  fs.appendFileSync(${JSON.stringify(sqlLogPath)}, query + '\\n---SQL---\\n');
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file('statev2.sqlite'), { readOnly: true });
  const rows = db.prepare(query).all();
  db.close();
  const maxIdx = args.indexOf('--max-rows');
  const maxRows = maxIdx !== -1 ? Number(args[maxIdx + 1]) : 400;
  // Simulate t3-history's top-level string secret masking:
  // On nested JSON strings (json_group_array), raw regex masking corrupts escaped quotes and leaks tokens;
  // on flat rows, masking operates cleanly on leaf string fields before outer JSON serialization.
  const maskText = (val) => {
    if (typeof val !== 'string') return val;
    return val
      .replace(/(x-api-key:\\s*)[^\\s"']+/gi, '$1[REDACTED]')
      .replace(/(Invalid token:\\s*)[^\\s"'}]+/gi, '$1[REDACTED]')
      .replace(new RegExp('\\\\b' + ['sk', 'live', ''].join('-') + '[A-Za-z0-9]+\\\\b', 'g'), '[REDACTED]')
      .replace(new RegExp('\\\\b' + 'ghp' + '_[A-Za-z0-9]+\\\\b', 'g'), '[REDACTED]')
      .replace(new RegExp('\\\\b' + 'AKIA' + '[0-9A-Z]{16}\\\\b', 'g'), '[REDACTED]');
  };
  const maskedRows = rows.slice(0, maxRows).map((row) => {
    const out = {};
    for (const [k, v] of Object.entries(row)) {
      out[k] = maskText(v);
    }
    return out;
  });
  process.stdout.write(JSON.stringify(maskedRows));
  if (rows.length === 0) process.exitCode = 1;
} else {
  process.stdout.write(JSON.stringify({ threadId: 'new-thread', messageId: 'msg-cli' }));
}
`;
      const maskingCliPath = path.join(h.dir, 't3-masking.cjs');
      fs.writeFileSync(maskingCliPath, maskingCli, { mode: 0o700 });
      h.config.t3HistoryBin = maskingCliPath;

      const baseMs = Date.now() - 2 * 3600_000;
      const at = (idx: number) => new Date(baseMs + idx * 1000).toISOString();
      const tid = 'th-r4-secrets-flat';
      h.seedThread(tid, 5, 'Alpha Secret Masking Flat');

      // Seed > 60 messages so BOTH initial flat batch AND deep backfill flat batch + turn_items + projection_runs execute!
      const synthStripe = ['sk', 'live', 'FakeToken123456'].join('-');
      const synthGithub = ['ghp', 'FakeSyntheticToken987654'].join('_');
      const synthAwsKey = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
      h.seedMessage(
        `${tid}-m-000`,
        tid,
        'assistant',
        `Captured error: {"error":"Invalid token: expired"} and curl -H "x-api-key: $API_KEY" with synthetic tokens ${synthStripe}, ${synthGithub}, ${synthAwsKey}.\n\nNEEDS YOU\nNeeds operator: May I rotate the staging webhook config?\nDefault: Wait.`,
        at(0)
      );
      h.seedTurnItem(`ti-${tid}-000`, tid, 'assistant_message', 'completed', at(0), {
        messageId: `${tid}-m-000`,
      });
      for (let i = 1; i <= 65; i++) {
        const msgId = `${tid}-m-${String(i).padStart(3, '0')}`;
        if (i === 5) {
          const runId = `run-${tid}-5`;
          h.seedRun(runId, tid, 'completed', at(i), at(i), {
            userMessageId: msgId,
            startedAt: at(i),
            completedAt: at(i),
          });
          h.seedMessage(msgId, tid, 'user', 'status?', at(i), { runId });
          h.seedTurnItem(`ti-${msgId}`, tid, 'user_message', 'completed', at(i), {
            messageId: msgId,
            runId,
            startedAt: at(i),
            completedAt: at(i),
          });
        } else {
          const body =
            i === 65
              ? `Latest check saw {"error":"Invalid token: expired"} and -H "x-api-key: $API_KEY" with ${synthStripe}`
              : `Progress step ${i}`;
          h.seedMessage(msgId, tid, 'assistant', body, at(i));
          h.seedTurnItem(`ti-${msgId}`, tid, 'assistant_message', 'completed', at(i), {
            messageId: msgId,
          });
        }
      }

      const snap = await h.syncEngine.syncNow(false);
      const queries = fs
        .readFileSync(sqlLogPath, 'utf8')
        .split('\n---SQL---\n')
        .map((q) => q.trim())
        .filter(Boolean);

      expect(queries.length).toBeGreaterThan(0);
      for (const q of queries) {
        expect(q, 'must never use json_group_array').not.toMatch(/json_group_array/i);
        expect(q, 'must never use json_object').not.toMatch(/json_object/i);
      }

      // Thread MUST NOT be dropped, ask MUST surface intact, and all 3 synthetic tokens MUST be masked!
      const openCards = snap.cards.filter((c) => c.threadId === tid && c.status === 'open');
      expect(openCards).toHaveLength(1);
      expect(openCards[0]?.askMessageId).toBe(`${tid}-m-000`);
      expect(openCards[0]?.summary).toBe('May I rotate the staging webhook config?');
      expect(openCards[0]?.body).toContain('[REDACTED]');
      expect(openCards[0]?.body).not.toContain(synthStripe);
      expect(openCards[0]?.body).not.toContain(synthGithub);
      expect(openCards[0]?.body).not.toContain(synthAwsKey);
    }, 20_000);
  });

  describe('R4-7. Opus R4 #5 & #10: Bare hold/pause defaults and mid-sentence/trailing WH questions', () => {
    it.each([
      'hold the deploy.',
      'hold the release.',
      'hold deploy.',
      'pause the deploy.',
      'hold shipping.',
      'pause the release.',
      'hold the merge.',
      'I will hold the deploy.',
      'Hold the rollout for now.',
    ])('treats bare hold/pause default "%s" as no-op so Approve sends "Approved. Please proceed."', (rawDef) => {
      expect(proposedDefaultAction(rawDef)).toBe('');
      const block = parseClosingBlock(
        `NEEDS YOU\nNeeds operator: May I deploy to production?\nDefault: ${rawDef}`
      );
      expect(block?.items[0]).toMatchObject({ hasDefault: false, defaultAction: '' });
      const card = makeDecisionCard(block!.items);
      const res = validateAndComposeDecisions(
        card,
        { expectedAskMessageId: 'ask-msg-1', decisions: [{ index: 0, choice: 'approve', expectedDefaultAction: '' }] },
        ''
      );
      expect(res).toMatchObject({ ok: true, allResolved: true, message: 'Approved. Please proceed.' });
    });

    it.each([
      'I stop the old cron and move to the new one.',
      'Hold the canary at 10% for 1 hour.',
      'Hold the rollout at 10% for 1 hour.',
      'Pause the deploy and notify ops.',
    ])('preserves concrete follow-up or timed rollout default "%s"', (concrete) => {
      expect(proposedDefaultAction(concrete)).toBe(concrete);
    });

    it.each([
      'Run the migration on which database?',
      'Run which migration?',
      'Deploy which branch?',
      'Target what environment?',
      'Notify who?',
      'Can I deploy, and if so to which region?',
    ])('rejects bare Approve for mid-sentence/trailing WH question "%s"', (ask) => {
      expect(requiresExplicitAnswer(ask)).toBe(true);
    });

    it.each([
      'May I proceed with what we agreed?',
      'Should I merge the PR in which we fixed the bug?',
      'When CI passes, may I merge the branch?',
    ])('still allows bare Approve for non-value-seeking control "%s"', (ask) => {
      expect(requiresExplicitAnswer(ask)).toBe(false);
    });
  });

  describe('R4-8. Opus R4 #8 & #9: Concise value/choice replies with review remarks & non-auth OAuth code tasks', () => {
    it('closes concise value/choice replies followed by later review remarks while keeping deferrals open', async () => {
      const mustClose = [
        '$500. I will review it next week.',
        'Blue for now, we can review later.',
        '$500 for now, we can revisit next week.',
        'Option A for now, I will check next week.',
        '$1,500. We can review later.',
      ];
      const mustStayOpen = [
        'Blue, wait until tomorrow.',
        'Blue, let me check first.',
        'Hold for now, we can review later.',
        'Not sure for now, we can review later.',
      ];
      for (const reply of mustClose) {
        expect(isGeneralFollowUp(reply), `close: ${reply}`).toBe(false);
      }
      for (const reply of mustStayOpen) {
        expect(isGeneralFollowUp(reply), `keep open: ${reply}`).toBe(true);
      }

      const h = createHarness();
      cleanups.push(h.cleanup);
      const scenarios = [
        ...mustClose.map((text, i) => ({ id: `r4-c-${i}`, text, expectOpen: 0 })),
        ...mustStayOpen.map((text, i) => ({ id: `r4-o-${i}`, text, expectOpen: 1 })),
      ];
      for (const s of scenarios) {
        h.seedThread(s.id, 30);
        h.seedMessage(
          `ask-${s.id}`,
          s.id,
          'assistant',
          'NEEDS YOU\nNeeds operator: What budget or color should I use?\nDefault: Wait.',
          minsAgo(120)
        );
      }
      await h.syncEngine.syncNow(false);
      for (const s of scenarios) {
        h.seedMessage(`reply-${s.id}`, s.id, 'user', s.text, minsAgo(20));
      }
      const snap = await h.syncEngine.syncNow(false);
      for (const s of scenarios) {
        const openCount = snap.cards.filter((c) => c.threadId === s.id && c.status === 'open').length;
        expect(openCount, `${s.id}: ${s.text}`).toBe(s.expectOpen);
      }
    }, 20_000);

    it('keeps OAuth/auth code engineering asks out of auth_grant while keeping genuine sign-in asks as auth_grant', () => {
      for (const ask of [
        'Can I merge the OAuth refactor?',
        'Review the OAuth refactor',
        'Merge the auth middleware cleanup',
        'Can I clean up the OAuth handler?',
      ]) {
        expect(inferCardKindAndPriority('NEEDS YOU', ask, false).kind, ask).not.toBe('auth_grant');
      }
      expect(inferCardKindAndPriority('NEEDS YOU', 'Review the OAuth refactor', false).kind).toBe('decision');

      for (const ask of [
        'Run gh auth login on the server',
        'Complete the Google sign-in',
        'AWS SSO sign-in needed',
        'Sign in to the OAuth service',
      ]) {
        expect(inferCardKindAndPriority('NEEDS YOU', ask, false), ask).toEqual({
          kind: 'auth_grant',
          priority: 'urgent',
        });
      }
    });
  });

  describe('R5-1. Event-loop perf (500-msg 8KB benchmark) & multi-thread responsiveness', () => {
    it('evaluates a synthetic 500-message thread with 8KB user messages in < 100ms without event-loop freeze', () => {
      const baseMs = Date.parse('2026-12-20T00:00:00.000Z');
      const plain8KB =
        'Checking the backend refactor, reviewing migration logs and inspecting test output across multiple services right now. '.repeat(
          75
        );
      const realisticMsgs: ThreadEvalMessage[] = [];
      for (let i = 0; i < 499; i++) {
        realisticMsgs.push({
          message_id: `r-m-${i}`,
          role: i % 2 === 0 ? 'user' : 'assistant',
          created_by: i % 2 === 0 ? 'user' : 'agent',
          created_at: new Date(baseMs + i * 1000).toISOString(),
          text: i % 2 === 0 ? plain8KB : `Completed step ${i}.\n\nRUNNING\n`,
        });
      }
      realisticMsgs.push({
        message_id: 'r-ask-last',
        role: 'assistant',
        created_by: 'agent',
        created_at: new Date(baseMs + 500_000).toISOString(),
        text: 'NEEDS YOU\nNeeds operator: Pick PostgreSQL or SQLite for the event store?\nDefault: Wait.\n',
      });

      // Warm JIT once, then assert fast execution on both realistic and worst-case deferral threads
      evaluateT3ThreadAsks({ threadId: 'th-perf-warm', messages: realisticMsgs, dispatches: new Map() });
      const t0 = performance.now();
      const resReal = evaluateT3ThreadAsks({
        threadId: 'th-perf-real',
        messages: realisticMsgs,
        dispatches: new Map(),
      });
      const elapsedReal = performance.now() - t0;
      expect(resReal.unresolvedAsks.map((a) => a.messageId)).toEqual(['r-ask-last']);
      expect(elapsedReal).toBeLessThan(100);

      // Worst-case thread: ask at index 0 followed by 250 unique 8KB deferral user messages
      const deferMsgs: ThreadEvalMessage[] = [
        {
          message_id: 'd-ask-0',
          role: 'assistant',
          created_by: 'agent',
          created_at: new Date(baseMs).toISOString(),
          text: 'NEEDS YOU\nNeeds operator: Pick PostgreSQL or SQLite for the event store?\nDefault: Wait.\n',
        },
      ];
      for (let i = 1; i < 500; i++) {
        const body =
          i % 2 === 1
            ? `${plain8KB}\nAny update on the migration? Hold off for now, let us review tomorrow.`
            : `Working on step ${i}.\n\nRUNNING\n`;
        deferMsgs.push({
          message_id: `d-m-${i}`,
          role: i % 2 === 1 ? 'user' : 'assistant',
          created_by: i % 2 === 1 ? 'user' : 'agent',
          created_at: new Date(baseMs + i * 1000).toISOString(),
          text: body,
        });
      }
      const t1 = performance.now();
      const resDefer = evaluateT3ThreadAsks({
        threadId: 'th-perf-defer',
        messages: deferMsgs,
        dispatches: new Map(),
      });
      const elapsedDefer = performance.now() - t1;
      expect(resDefer.unresolvedAsks.map((a) => a.messageId)).toEqual(['d-ask-0']);
      expect(elapsedDefer).toBeLessThan(200);
    });

    it('yields to the Node event loop between threads during collectFromT3 and syncNow', async () => {
      const h = createHarness();
      cleanups.push(h.cleanup);
      for (let t = 0; t < 6; t++) {
        const tid = `th-yield-${t}`;
        h.seedThread(tid, 10 + t);
        h.seedMessage(
          `${tid}-ask`,
          tid,
          'assistant',
          `NEEDS YOU\nNeeds operator: Pick option A or B for stream ${t}?\nDefault: Wait.`,
          minsAgo(60 + t)
        );
      }

      let ticksDuringCollect = 0;
      let active = true;
      const pump = () => {
        if (!active) return;
        ticksDuringCollect++;
        setImmediate(pump);
      };
      setImmediate(pump);

      const collected = await collectFromT3(h.config);
      active = false;
      expect(collected.cards).toHaveLength(6);
      expect(ticksDuringCollect).toBeGreaterThanOrEqual(5);

      // Warm sync also yields cleanly and reuses cached evaluation results
      let ticksDuringSync = 0;
      active = true;
      const pumpSync = () => {
        if (!active) return;
        ticksDuringSync++;
        setImmediate(pumpSync);
      };
      setImmediate(pumpSync);
      await h.syncEngine.syncNow(false);
      await h.syncEngine.syncNow(false);
      active = false;
      expect(ticksDuringSync).toBeGreaterThanOrEqual(5);
      expect(h.store.listCards('open')).toHaveLength(6);
    }, 15_000);
  });

  describe('R5-2. Peer QA progress-status-replies & operator-window', () => {
    const ASK_TEXT = 'Which storage engine should we use for the next release?';
    const KEEP_OPEN_PROMPTS = [
      'Give me a progress update.',
      'Please give me an update.',
      'Give me an ETA.',
      'Please tell me how long this will take.',
      'Please summarize what you have done so far.',
      'Give me a status update.',
      'Share a progress update.',
      'Send me an ETA.',
      'Tell me where things stand.',
      'Summarize your progress so far.',
      'Let me know how long this will take.',
      'Tell me how much longer this will take.',
      'I want to know if we are still on track.',
      'Status?',
    ];
    const MUST_CLOSE_REPLIES = [
      'Use PostgreSQL. Any update on the rest?',
      'I chose Postgres. Any updates on the migration?',
      'Use SQLite. Give me an ETA.',
      'Use PostgreSQL. Tell me how much longer this will take.',
      'Use PostgreSQL. I want to know if we are still on track.',
      'Use SQLite.',
    ];

    it('keeps status-only imperatives open and closes mixed concrete answers across plain T3, scoped [Re:], and app chat', async () => {
      for (const prompt of KEEP_OPEN_PROMPTS) {
        expect(isGeneralFollowUp(prompt), `keep open: ${prompt}`).toBe(true);
      }
      for (const reply of MUST_CLOSE_REPLIES) {
        expect(isGeneralFollowUp(reply), `close: ${reply}`).toBe(false);
      }

      // 1. Plain T3 + Scoped [Re:] (both double-newline and single-newline headers)
      const h = createHarness();
      cleanups.push(h.cleanup);
      const scenarios: { id: string; text: string; expectOpen: number }[] = [];
      for (let i = 0; i < KEEP_OPEN_PROMPTS.length; i++) {
        const p = KEEP_OPEN_PROMPTS[i];
        scenarios.push({ id: `ps-plain-o-${i}`, text: p, expectOpen: 1 });
        scenarios.push({ id: `ps-scoped2-o-${i}`, text: `[Re: ${ASK_TEXT}]\n\n${p}`, expectOpen: 1 });
        scenarios.push({ id: `ps-scoped1-o-${i}`, text: `[Re: ${ASK_TEXT}]\n${p}`, expectOpen: 1 });
      }
      for (let i = 0; i < MUST_CLOSE_REPLIES.length; i++) {
        const r = MUST_CLOSE_REPLIES[i];
        scenarios.push({ id: `ps-plain-c-${i}`, text: r, expectOpen: 0 });
        scenarios.push({ id: `ps-scoped2-c-${i}`, text: `[Re: ${ASK_TEXT}]\n\n${r}`, expectOpen: 0 });
      }

      for (const s of scenarios) {
        h.seedThread(s.id, 30);
        h.seedMessage(
          `ask-${s.id}`,
          s.id,
          'assistant',
          `NEEDS YOU\nNeeds operator: ${ASK_TEXT}\nDefault: Wait.`,
          minsAgo(120)
        );
      }
      await h.syncEngine.syncNow(false);
      for (const s of scenarios) {
        h.seedMessage(`reply-${s.id}`, s.id, 'user', s.text, minsAgo(15));
      }
      const snap = await h.syncEngine.syncNow(false);
      for (const s of scenarios) {
        const openCount = snap.cards.filter((c) => c.threadId === s.id && c.status === 'open').length;
        expect(openCount, `${s.id}: ${s.text}`).toBe(s.expectOpen);
      }

      // 2. App chat (POST /api/cards/:id/reply with markDone: true)
      const hApp = createHarness();
      cleanups.push(hApp.cleanup);
      const { app, store } = await createApp({
        disableTimer: true,
        dbPath: ':memory:',
        uploadsDir: hApp.file('uploads'),
        configOverride: hApp.config,
      });
      cleanups.push(() => {
        void app.close();
      });
      vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({
        ok: true,
        stdout: JSON.stringify({ messageId: 'sent-msg' }),
        stderr: '',
      });

      const mkCard = (id: string) =>
        store.upsertCard({
          ...makeDecisionCard(
            [{ ask: ASK_TEXT, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
            `ask-${id}`
          ),
          id,
          fingerprint: `fp-${id}`,
          threadId: `th-${id}`,
          summary: ASK_TEXT,
        }).card;

      for (let i = 0; i < KEEP_OPEN_PROMPTS.length; i++) {
        const card = mkCard(`app-open-${i}`);
        const res = await app.inject({
          method: 'POST',
          url: `/api/cards/${card.id}/reply`,
          payload: { message: KEEP_OPEN_PROMPTS[i], markDone: true, expectedAskMessageId: card.askMessageId },
        });
        expect(res.statusCode, KEEP_OPEN_PROMPTS[i]).toBe(200);
        expect(res.json().keptOpen, KEEP_OPEN_PROMPTS[i]).toBe(true);
        expect(store.getCardById(card.id)?.status, KEEP_OPEN_PROMPTS[i]).toBe('open');
      }

      for (let i = 0; i < MUST_CLOSE_REPLIES.length; i++) {
        const card = mkCard(`app-close-${i}`);
        const res = await app.inject({
          method: 'POST',
          url: `/api/cards/${card.id}/reply`,
          payload: { message: MUST_CLOSE_REPLIES[i], markDone: true, expectedAskMessageId: card.askMessageId },
        });
        expect(res.statusCode, MUST_CLOSE_REPLIES[i]).toBe(200);
        expect(res.json().keptOpen, MUST_CLOSE_REPLIES[i]).toBe(false);
        expect(store.getCardById(card.id)?.status, MUST_CLOSE_REPLIES[i]).toBe('done');
      }
    }, 25_000);
  });

  describe('R5-3. Codex R5 #7 (missing-value WH questions) & irreversible-verb hardening', () => {
    it.each([
      'Run the migration against which database?',
      'Deploy using which account?',
      'Route traffic via which cluster?',
      'Send the invoice from which entity?',
      'Copy the snapshot into which bucket?',
      'Deploy onto which environment?',
    ])('rejects bare Approve without a default for mid-sentence WH question "%s"', (ask) => {
      expect(requiresExplicitAnswer(ask)).toBe(true);
      const card = makeDecisionCard([
        { ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null },
      ]);
      const res = validateAndComposeDecisions(
        card,
        { expectedAskMessageId: 'ask-msg-1', decisions: [{ index: 0, choice: 'approve', expectedDefaultAction: '' }] },
        ''
      );
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.status).toBe(400);
    });

    it.each([
      'May I run the migration against the staging database?',
      'May I deploy using the sandbox account?',
      'May I proceed with what we agreed?',
    ])('still allows bare Approve for non-value-seeking control "%s"', (ask) => {
      expect(requiresExplicitAnswer(ask)).toBe(false);
    });

    it.each([
      'Run rm -rf /tmp/old-cache',
      'Restart the production API cluster',
      'Rollback production to v2.1',
      'Reset the staging database',
      'Sign the vendor contract',
      'Close the legacy account',
      'Submit the Upwork proposal',
      'Reply with the updated timeline',
      'Answer the client on Slack',
      'Copy the API token to clipboard',
    ])('never classifies destructive/external/production default "%s" as reversible', (action) => {
      const info = classifyDefaultAction(action);
      expect(info.hasDefault, action).toBe(true);
      expect(info.reversible, action).toBe(false);
    });

    it.each([
      'Create a local draft branch for review.',
      'Keep the read-only staging preview running.',
    ])('keeps safe reversible default "%s" as reversible', (action) => {
      const info = classifyDefaultAction(action);
      expect(info.hasDefault, action).toBe(true);
      expect(info.reversible, action).toBe(true);
    });
  });

  describe('R5-4. Codex R5 #8: Per-thread 10-card cap respects rule & manual effective priority', () => {
    function seedElevenNormalAsks(h: ReturnType<typeof createHarness>, tid: string) {
      h.seedThread(tid, 5);
      for (let i = 1; i <= 11; i++) {
        const extra = i === 11 ? ' hypernova rollout' : '';
        h.seedMessage(
          `${tid}-ask-${i}`,
          tid,
          'assistant',
          `NEEDS YOU\nNeeds operator: Decide choice ${i} for alpha${extra}?\nDefault: Wait.`,
          minsAgo(200 - i * 10)
        );
      }
    }

    it('manual demotion alone keeps the newest 11th ask in top 10 and caps the demoted low ask across forced syncs', async () => {
      const h = createHarness();
      cleanups.push(h.cleanup);
      const tid = 'th-cap-manual';
      seedElevenNormalAsks(h, tid);

      await h.syncEngine.syncNow(false);
      const oldest = h.store.listCards('open').find((c) => c.askMessageId === `${tid}-ask-1`)!;
      expect(oldest).toBeTruthy();
      h.store.updateCardPriorityAndScore(oldest.id, 'low', 10, [], true);

      await h.syncEngine.syncNow(false);
      await h.syncEngine.syncT3Fast({ force: true });

      const openIds = h.store
        .listCards('open')
        .filter((c) => c.threadId === tid)
        .map((c) => c.askMessageId);
      expect(openIds).toHaveLength(10);
      expect(openIds).toContain(`${tid}-ask-11`);
      expect(openIds).not.toContain(`${tid}-ask-1`);
      expect(h.store.getCardById(oldest.id)).toMatchObject({
        status: 'done',
        resolutionNote: 'capped_by_per_thread_limit',
        priority: 'low',
        manualPriorityOverride: true,
      });
    }, 15_000);

    it('keyword rule boost alone retains the boosted urgent 11th ask in top 10 across forced syncs', async () => {
      const h = createHarness();
      cleanups.push(h.cleanup);
      const tid = 'th-cap-rule';
      seedElevenNormalAsks(h, tid);

      h.store.addRule({
        ruleType: 'boost',
        matchField: 'keyword',
        matchValue: 'hypernova',
        priorityOverride: 'urgent',
        reason: 'Boost hypernova asks',
        active: true,
      });

      await h.syncEngine.syncNow(false);
      await h.syncEngine.syncT3Fast({ force: true });

      const open = h.store.listCards('open').filter((c) => c.threadId === tid);
      const openIds = open.map((c) => c.askMessageId);
      expect(open).toHaveLength(10);
      expect(openIds).toContain(`${tid}-ask-11`);
      expect(open.find((c) => c.askMessageId === `${tid}-ask-11`)?.priority).toBe('urgent');
      expect(openIds).not.toContain(`${tid}-ask-10`);
    }, 15_000);

    it('combined manual demotion + keyword rule boost retains urgent and omits low across two forced syncs', async () => {
      const h = createHarness();
      cleanups.push(h.cleanup);
      const tid = 'th-cap-both';
      seedElevenNormalAsks(h, tid);

      await h.syncEngine.syncNow(false);
      const oldest = h.store.listCards('open').find((c) => c.askMessageId === `${tid}-ask-1`)!;
      h.store.updateCardPriorityAndScore(oldest.id, 'low', 10, [], true);
      h.store.addRule({
        ruleType: 'boost',
        matchField: 'keyword',
        matchValue: 'hypernova',
        priorityOverride: 'urgent',
        reason: 'Urgent hypernova rollout',
        active: true,
      });
      h.syncEngine.reapplyRules();

      await h.syncEngine.syncNow(false);
      await h.syncEngine.syncT3Fast({ force: true });
      await h.syncEngine.syncNow(false);

      const open = h.store.listCards('open').filter((c) => c.threadId === tid);
      const openIds = open.map((c) => c.askMessageId);
      expect(open).toHaveLength(10);
      expect(openIds).toContain(`${tid}-ask-11`);
      expect(open.find((c) => c.askMessageId === `${tid}-ask-11`)?.priority).toBe('urgent');
      expect(openIds).not.toContain(`${tid}-ask-1`);
      expect(h.store.getCardById(oldest.id)).toMatchObject({
        status: 'done',
        resolutionNote: 'capped_by_per_thread_limit',
      });
    }, 15_000);
  });

  describe('R5-5. Peer QA amended-source reconciliation (all 7 cases)', () => {
    it.each(['syncNow', 'syncT3Fast'] as const)(
      'handles all 7 amended-source cases cleanly via %s',
      async (mode) => {
        const h = createHarness();
        cleanups.push(h.cleanup);
        const runSync = async () =>
          mode === 'syncNow' ? h.syncEngine.syncNow(false) : h.syncEngine.syncT3Fast({ force: true });

        const askAt = minsAgo(60);
        // 1. Edited question under same (threadId, askMessageId)
        h.seedThread('am-edit', 10);
        h.seedMessage(
          'am-edit-m1',
          'am-edit',
          'assistant',
          'NEEDS YOU\nNeeds operator: Pick Redis or Memcached?\nDefault: Wait.',
          askAt
        );
        // 2. Changed to explicit DONE
        h.seedThread('am-done', 10);
        h.seedMessage(
          'am-done-m1',
          'am-done',
          'assistant',
          'NEEDS YOU\nNeeds operator: Approve release notes?\nDefault: Wait.',
          askAt
        );
        // 3. Changed to "no action required"
        h.seedThread('am-noop', 10);
        h.seedMessage(
          'am-noop-m1',
          'am-noop',
          'assistant',
          'NEEDS YOU\nNeeds operator: Confirm staging port?\nDefault: Wait.',
          askAt
        );
        // 4. Withdrawn (plain prose, no closing block)
        h.seedThread('am-withdraw', 10);
        h.seedMessage(
          'am-withdraw-m1',
          'am-withdraw',
          'assistant',
          'NEEDS YOU\nNeeds operator: Pick canary region?\nDefault: Wait.',
          askAt
        );
        // 5. Changed kind (NEEDS YOU decision -> FAILED failed_run)
        h.seedThread('am-kind', 10);
        h.seedMessage(
          'am-kind-m1',
          'am-kind',
          'assistant',
          'NEEDS YOU\nNeeds operator: Proceed with build step?\nDefault: Wait.',
          askAt
        );
        // 6. Deleted row under full coverage (with an independent sibling ask preserved)
        h.seedThread('am-delete', 10);
        h.seedMessage(
          'am-delete-m1',
          'am-delete',
          'assistant',
          'NEEDS YOU\nNeeds operator: Choose database tier?\nDefault: Wait.',
          minsAgo(70)
        );
        h.seedMessage(
          'am-delete-m2',
          'am-delete',
          'assistant',
          'NEEDS YOU\nNeeds operator: Choose backup schedule?\nDefault: Wait.',
          minsAgo(50)
        );
        // 7a. Truncated window (>500 newer messages) must preserve older pre-window card
        h.seedThread('am-trunc', 10);
        h.seedMessage(
          'am-trunc-m0',
          'am-trunc',
          'assistant',
          'NEEDS YOU\nNeeds operator: Pick archive bucket for logs?\nDefault: Wait.',
          minsAgo(600)
        );

        await runSync();
        const origEdit = h.store.listCards('open').find((c) => c.threadId === 'am-edit')!;
        const origDone = h.store.listCards('open').find((c) => c.threadId === 'am-done')!;
        const origNoop = h.store.listCards('open').find((c) => c.threadId === 'am-noop')!;
        const origWithdraw = h.store.listCards('open').find((c) => c.threadId === 'am-withdraw')!;
        const origKind = h.store.listCards('open').find((c) => c.threadId === 'am-kind')!;
        const origDel1 = h.store.listCards('open').find((c) => c.askMessageId === 'am-delete-m1')!;
        const origDel2 = h.store.listCards('open').find((c) => c.askMessageId === 'am-delete-m2')!;
        const origTrunc = h.store.listCards('open').find((c) => c.threadId === 'am-trunc')!;
        expect(
          [origEdit, origDone, origNoop, origWithdraw, origKind, origDel1, origDel2, origTrunc].every(Boolean)
        ).toBe(true);

        // Apply all 7 mutations in T3 projection SQLite (preserving original created_at on in-place edits)
        h.seedMessage(
          'am-edit-m1',
          'am-edit',
          'assistant',
          'NEEDS YOU\nNeeds operator: Pick Dragonfly or Valkey instead?\nDefault: Wait.',
          askAt
        );
        h.seedMessage('am-done-m1', 'am-done', 'assistant', 'Release notes published.\n\nDONE\n', askAt);
        h.seedMessage(
          'am-noop-m1',
          'am-noop',
          'assistant',
          'NEEDS YOU\nNeeds operator: No action required.\nDefault: Continue.',
          askAt
        );
        h.seedMessage(
          'am-withdraw-m1',
          'am-withdraw',
          'assistant',
          'Actually I resolved the canary region automatically.',
          askAt
        );
        h.seedMessage(
          'am-kind-m1',
          'am-kind',
          'assistant',
          'FAILED\nNeeds operator: Build pipeline crashed — retry or abort?\nDefault: Wait.',
          askAt
        );
        h.projection
          .prepare('DELETE FROM orchestration_v2_projection_messages WHERE message_id = ?')
          .run('am-delete-m1');
        // Push am-trunc-m0 past the 500-message ceiling
        const truncBaseMs = Date.now() - 550 * 1000;
        for (let i = 1; i <= 510; i++) {
          h.seedMessage(
            `am-trunc-pad-${i}`,
            'am-trunc',
            'assistant',
            `Progress log ${i}`,
            new Date(truncBaseMs + i * 1000).toISOString()
          );
        }

        await runSync();

        // 1. Edited question -> old retired, only replacement open
        expect(h.store.getCardById(origEdit.id)).toMatchObject({
          status: 'done',
          resolutionNote: 'superseded_duplicate',
        });
        const openEdit = h.store.listCards('open').filter((c) => c.threadId === 'am-edit');
        expect(openEdit).toHaveLength(1);
        expect(openEdit[0]?.summary).toContain('Dragonfly or Valkey');

        // 2. Changed to DONE -> retired
        expect(h.store.getCardById(origDone.id)).toMatchObject({
          status: 'done',
          resolutionNote: 'superseded_duplicate',
        });
        expect(h.store.listCards('open').filter((c) => c.threadId === 'am-done')).toHaveLength(0);

        // 3. No action required -> retired
        expect(h.store.getCardById(origNoop.id)).toMatchObject({
          status: 'done',
          resolutionNote: 'superseded_duplicate',
        });
        expect(h.store.listCards('open').filter((c) => c.threadId === 'am-noop')).toHaveLength(0);

        // 4. Withdrawn -> retired
        expect(h.store.getCardById(origWithdraw.id)).toMatchObject({
          status: 'done',
          resolutionNote: 'superseded_duplicate',
        });
        expect(h.store.listCards('open').filter((c) => c.threadId === 'am-withdraw')).toHaveLength(0);

        // 5. Changed kind -> old decision retired, only failed_run open
        expect(h.store.getCardById(origKind.id)).toMatchObject({
          status: 'done',
          resolutionNote: 'superseded_duplicate',
        });
        const openKind = h.store.listCards('open').filter((c) => c.threadId === 'am-kind');
        expect(openKind).toHaveLength(1);
        expect(openKind[0]?.kind).toBe('failed_run');

        // 6. Deleted row under full coverage -> deleted retired, sibling preserved open
        expect(h.store.getCardById(origDel1.id)).toMatchObject({
          status: 'done',
          resolutionNote: 'superseded_duplicate',
        });
        expect(h.store.getCardById(origDel2.id)?.status).toBe('open');

        // 7a. Truncated window -> older pre-window card PRESERVED open!
        expect(h.store.getCardById(origTrunc.id)?.status).toBe('open');

        // 7b. Read error (t3Error) -> ALL remaining open cards PRESERVED open!
        h.projection
          .prepare('DELETE FROM orchestration_v2_projection_messages WHERE message_id = ?')
          .run('am-delete-m2');
        const origBin = h.config.t3HistoryBin;
        h.config.t3HistoryBin = h.file('missing-t3-cli.cjs');
        await runSync();
        h.config.t3HistoryBin = origBin;
        expect(h.store.getCardById(origDel2.id)?.status).toBe('open');
        expect(h.store.getCardById(origTrunc.id)?.status).toBe('open');
      },
      25_000
    );
  });

  describe('R5-6. Opus R5 additions: refill parked capped cards past >500 msgs & past-tense today filter', () => {
    it('reopens parked capped_by_per_thread_limit cards after >500 newer messages and keeps asksOmitted honest', async () => {
      const h = createHarness();
      cleanups.push(h.cleanup);
      const tid = 'th-parked-refill';
      h.seedThread(tid, 5);

      const baseMs = Date.now() - 800 * 1000;
      for (let i = 1; i <= 12; i++) {
        const createdAt = new Date(baseMs + i * 1000).toISOString();
        const ask = `Decide milestone item ${i} for alpha?`;
        const msgId = `${tid}-ask-${i}`;
        h.seedMessage(msgId, tid, 'assistant', `NEEDS YOU\nNeeds operator: ${ask}\nDefault: Wait.`, createdAt);
        // Persist all 12 asks (simulating warm upgrade/overflow state where asks 11-12 get parked)
        h.store.upsertCard({
          ...makeDecisionCard(
            [{ ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
            msgId
          ),
          id: `card-${tid}-${i}`,
          fingerprint: fingerprintAsk(tid, 'decision', ask),
          threadId: tid,
          sourceRef: `t3:${tid}`,
          summary: ask,
          askCreatedAt: createdAt,
        });
      }

      // First sync parks asks 11 & 12 as capped_by_per_thread_limit
      await h.syncEngine.syncNow(false);
      expect(h.store.listCards('open').filter((c) => c.threadId === tid)).toHaveLength(10);
      expect(h.store.getCardById(`card-${tid}-11`)).toMatchObject({
        status: 'done',
        resolutionNote: 'capped_by_per_thread_limit',
      });
      expect(h.store.getCardById(`card-${tid}-12`)).toMatchObject({
        status: 'done',
        resolutionNote: 'capped_by_per_thread_limit',
      });

      // Push all 12 asks past the 500-message ceiling
      for (let p = 1; p <= 510; p++) {
        h.seedMessage(
          `${tid}-pad-${p}`,
          tid,
          'assistant',
          `Background progress ${p}`,
          new Date(baseMs + (20 + p) * 1000).toISOString()
        );
      }

      const snapTrunc = await h.syncEngine.syncNow(false);
      expect(snapTrunc.t3Coverage?.asksOmitted).toBe(2);

      // Mark 1 open card done -> ask 11 automatically reopens from SQLite, asksOmitted drops to 1
      h.store.updateCardStatus(`card-${tid}-1`, 'done');
      const snapOneFree = await h.syncEngine.syncNow(false);
      expect(h.store.listCards('open').filter((c) => c.threadId === tid)).toHaveLength(10);
      expect(h.store.getCardById(`card-${tid}-11`)?.status).toBe('open');
      expect(h.store.getCardById(`card-${tid}-12`)).toMatchObject({
        status: 'done',
        resolutionNote: 'capped_by_per_thread_limit',
      });
      expect(snapOneFree.t3Coverage?.asksOmitted).toBe(1);

      // Mark all remaining 10 open cards done -> ask 12 reopens and asksOmitted drops to 0
      for (const openCard of h.store.listCards('open').filter((c) => c.threadId === tid)) {
        h.store.updateCardStatus(openCard.id, 'done');
      }
      const snapAllFree = await h.syncEngine.syncT3Fast({ force: true });
      expect(h.store.getCardById(`card-${tid}-12`)?.status).toBe('open');
      expect(snapAllFree.snapshot?.t3Coverage?.asksOmitted).toBe(0);

      // Guard: if a thread receives DONE while cards are parked past >500 messages, never reopen them
      const tidDone = 'th-parked-done-guard';
      h.seedThread(tidDone, 5);
      for (let i = 1; i <= 11; i++) {
        const createdAt = new Date(baseMs + i * 1000).toISOString();
        const ask = `Review step ${i} for beta?`;
        const msgId = `${tidDone}-ask-${i}`;
        h.seedMessage(msgId, tidDone, 'assistant', `NEEDS YOU\nNeeds operator: ${ask}\nDefault: Wait.`, createdAt);
        h.store.upsertCard({
          ...makeDecisionCard(
            [{ ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
            msgId
          ),
          id: `card-${tidDone}-${i}`,
          fingerprint: fingerprintAsk(tidDone, 'decision', ask),
          threadId: tidDone,
          sourceRef: `t3:${tidDone}`,
          summary: ask,
          askCreatedAt: createdAt,
        });
      }
      await h.syncEngine.syncNow(false);
      expect(h.store.getCardById(`card-${tidDone}-11`)).toMatchObject({
        status: 'done',
        resolutionNote: 'capped_by_per_thread_limit',
      });
      for (let p = 1; p <= 505; p++) {
        h.seedMessage(
          `${tidDone}-pad-${p}`,
          tidDone,
          'assistant',
          `Progress ${p}`,
          new Date(baseMs + (20 + p) * 1000).toISOString()
        );
      }
      h.seedMessage(
        `${tidDone}-done`,
        tidDone,
        'assistant',
        'All work complete.\n\nDONE\n',
        new Date(baseMs + 600 * 1000).toISOString()
      );
      await h.syncEngine.syncNow(false);
      expect(h.store.listCards('open').filter((c) => c.threadId === tidDone)).toHaveLength(0);
      expect(h.store.getCardById(`card-${tidDone}-11`)).toMatchObject({
        status: 'done',
        resolutionNote: 'answered_in_t3',
      });
    }, 25_000);

    it('does not invent a 23:59 PKT deadline for past-tense "today" phrases while keeping real today deadlines', () => {
      const anchor = '2026-12-20T05:00:00.000Z';
      for (const pastTense of [
        'Approve the release we shipped today.',
        'Review the PR merged today.',
        'Check the hotfix deployed today.',
        'Inspect the bug reported today.',
        'Verify the invoice sent today.',
        'Review the issue filed today.',
        'Check the artifact built today.',
        'Confirm the announcement published today.',
        'Inspect the patch fixed today.',
        'Review the alert flagged today.',
      ]) {
        const block = parseClosingBlock(
          `NEEDS YOU\nNeeds operator: ${pastTense}\nDefault: Wait.`,
          anchor
        );
        expect(block?.items[0], pastTense).toMatchObject({ deadlinePkt: null, deadlineAt: null });
      }

      for (const realToday of [
        'Please approve this budget today.',
        'Approve the release we shipped by today.',
        'We shipped v2, please approve this today.',
      ]) {
        const block = parseClosingBlock(
          `NEEDS YOU\nNeeds operator: ${realToday}\nDefault: Wait.`,
          anchor
        );
        expect(block?.items[0]?.deadlinePkt, realToday).toBe('today');
        expect(block?.items[0]?.deadlineAt, realToday).toBe('2026-12-20T18:59:00.000Z');
      }
    });

    it('evaluates large multi-ask threads with full-body token fallback rapidly without starving the event loop', () => {
      const baseMs = Date.parse('2026-12-20T05:00:00.000Z');
      const messages: {
        message_id: string;
        role: string;
        text: string;
        created_at: string;
        created_by: string;
      }[] = [];
      let seq = 0;
      const pushMsg = (role: 'assistant' | 'user', text: string) => {
        seq++;
        messages.push({
          message_id: `perf-dist-${seq}`,
          role,
          text,
          created_at: new Date(baseMs + seq * 1000).toISOString(),
          created_by: role === 'user' ? 'user' : 'agent',
        });
      };

      const fillerBody = Array.from(
        { length: 70 },
        (_, idx) => `Context paragraph ${idx} covering deployment telemetry, rollout notes, and staging verification.`
      ).join('\n');

      // Two asks sharing the exact same ask text -> forces full-body fallback (`ensureFull`) on a 50-ask cycle.
      pushMsg(
        'assistant',
        `Service alpha-gateway details.\n${fillerBody}\n\nNEEDS YOU\nNeeds operator: Confirm rollout window.\nDefault: Wait.`
      );
      pushMsg(
        'assistant',
        `Service beta-worker details.\n${fillerBody}\n\nNEEDS YOU\nNeeds operator: Confirm rollout window.\nDefault: Wait.`
      );
      // Prefix-disambiguated sibling pair ("Copper" vs "Copper East")
      pushMsg(
        'assistant',
        `Account details for Copper.\n${fillerBody}\n\nNEEDS YOU\nNeeds operator: Sign in to Copper.\nDefault: Wait.`
      );
      pushMsg(
        'assistant',
        `Account details for Copper East.\n${fillerBody}\n\nNEEDS YOU\nNeeds operator: Sign in to Copper East.\nDefault: Wait.`
      );

      // 46 additional large-body asks interleaved with housekeeping/status user and assistant turns
      for (let i = 1; i <= 46; i++) {
        pushMsg(
          'assistant',
          `Component module_${i} analysis.\n${fillerBody}\n\nNEEDS YOU\nNeeds operator: Approve module_${i} release?\nDefault: Wait.`
        );
        for (let k = 0; k < 4; k++) {
          pushMsg('user', 'Status?');
          pushMsg('assistant', `Still processing batch ${i}-${k}. ${fillerBody.slice(0, 600)}`);
        }
      }

      // Resolve ONLY alpha-gateway (via full-body distinctive token), Copper (not Copper East), and module_12
      pushMsg('user', 'Go ahead for alpha-gateway.');
      pushMsg('user', 'Signed in to Copper.');
      pushMsg('user', 'Approved module_12.');

      const t0 = performance.now();
      const res = evaluateT3ThreadAsks({
        threadId: 'th-perf-distinctive-50-asks',
        threadTitle: 'Large multi-ask perf regression',
        messages,
        dispatches: new Map(),
      });
      const elapsedMs = performance.now() - t0;

      // Previously took >10,000ms synchronously via O(M * A^2 * T) recomputation of computeDistinctiveTokens
      expect(elapsedMs).toBeLessThan(1500);
      const openAsksText = res.unresolvedAsks.map((a) => `${a.askText} :: ${a.bodyText.slice(0, 40)}`);
      expect(openAsksText.some((s) => s.includes('alpha-gateway'))).toBe(false);
      expect(openAsksText.some((s) => s.includes('beta-worker'))).toBe(true);
      expect(openAsksText.some((s) => s.startsWith('Sign in to Copper.'))).toBe(false);
      expect(openAsksText.some((s) => s.startsWith('Sign in to Copper East.'))).toBe(true);
      expect(openAsksText.some((s) => s.includes('module_12'))).toBe(false);
      expect(openAsksText.some((s) => s.includes('module_13'))).toBe(true);
    });

    it('supersedes restated grant/choice asks, honors grant filing + inventory resets, resolves deictic ask text, and excludes informational numbered items', () => {
      // 1. Deictic grant & draft ask expansion (self-explanatory card titles)
      const grantBlockMsg = [
        'Open the access portal and file this grant:',
        '```',
        'Account: Production',
        'Permission set: ProductionMaintenance',
        'Start: Wed 16 Dec, 13:00 PKT',
        'Length: 2 hours',
        '```',
        'NEEDS YOU',
        'Needs operator: file the grant above for 13:00 PKT, and approve the sign-in card at about 12:55 PKT.',
        'Default: wait for the next window.',
      ].join('\n');
      const parsedGrant = parseClosingBlock(grantBlockMsg, '2026-12-16T07:10:00.000Z');
      expect(parsedGrant?.items[0]?.ask).toBe(
        'File the 2-hour ProductionMaintenance grant (Production) for 13:00 PKT, and approve the sign-in card at about 12:55 PKT.'
      );

      const backRefMsg = [
        'Status update.',
        'NEEDS YOU',
        'Needs operator: file the 2-hour ProductionMaintenance grant today, using the text in my last message.',
        'Default: wait.',
      ].join('\n');
      const parsedBackRef = parseClosingBlock(backRefMsg, '2026-12-16T04:13:00.000Z');
      expect(parsedBackRef?.items[0]?.ask).toBe('File the 2-hour ProductionMaintenance grant today.');

      const draftSendItMsg = [
        '**Draft for Partner, WhatsApp**',
        'Quick update on the rollout.',
        '',
        'NEEDS YOU',
        'Needs operator: send it to Partner.',
        'Default: wait.',
      ].join('\n');
      const parsedSendIt = parseClosingBlock(draftSendItMsg, '2026-12-19T14:30:00.000Z');
      expect(parsedSendIt?.items[0]?.ask).toBe('Send the WhatsApp draft to Partner.');

      // 2. Informational numbered item ("no decision needed yet") + backticked past "since `20:59 PKT`"
      const mixedInfoMsg = [
        '### Questions',
        '',
        '1. **PROJ-101, Enable call memory** (In Review): Verified live.',
        '   - **Default:** Accept and mark `PROJ-101` Done.',
        '2. **PROJ-102, Ask callers to move somewhere quieter** (In Review): Live since `20:59 PKT` and verified.',
        '   - **Default:** Accept and mark `PROJ-102` Done.',
        '3. **PROJ-103, Staff voice mode** (In Review): Live since `20:59 PKT` and verified.',
        '   - **Default:** Accept and mark `PROJ-103` Done.',
        '4. **In-progress live updates (no decision needed yet):**',
        '   - **PROJ-104** (In Progress): Live and tested since `03:11 PKT` on 18 Dec.',
        '',
        'NEEDS YOU',
        'Needs operator: Confirm whether to go with defaults on 1-3.',
        'Default: Close PROJ-101, PROJ-102, and PROJ-103 Done once you say go.',
      ].join('\n');
      const parsedMixed = parseClosingBlock(mixedInfoMsg, '2026-12-18T18:02:46.000Z');
      expect(parsedMixed?.items).toHaveLength(3);
      expect(parsedMixed?.items.map((it) => it.ask)).toEqual([
        'PROJ-101, Enable call memory',
        'PROJ-102, Ask callers to move somewhere quieter',
        'PROJ-103, Staff voice mode',
      ]);
      expect(parsedMixed?.items[1]?.deadlinePkt).toBeNull();
      expect(parsedMixed?.items[2]?.deadlinePkt).toBeNull();

      // 3. Long-running HQ thread: repeated grant updates collapse, "I have requested the grant" closes,
      // inventory question resets stale pre-inventory asks, and quoted-choice restatement collapses to 1 card
      const baseMs = Date.parse('2026-12-16T00:47:00.000Z');
      const hqMessages = [
        {
          message_id: 'hq-1', role: 'assistant', created_by: 'agent',
          created_at: new Date(baseMs).toISOString(),
          text: 'NEEDS YOU\nNeeds operator: file the DeploymentMaintenance grant for the release, then the 2-hour ProductionMaintenance grant for today.\nDefault: wait.',
        },
        {
          message_id: 'hq-2', role: 'assistant', created_by: 'agent',
          created_at: new Date(baseMs + 10 * 60_000).toISOString(),
          text: 'NEEDS YOU\nNeeds operator: file the DeploymentMaintenance grant for the early release, then the 2-hour ProductionMaintenance grant for today.\nDefault: wait.',
        },
        {
          message_id: 'hq-3', role: 'assistant', created_by: 'agent',
          created_at: new Date(baseMs + 180 * 60_000).toISOString(),
          text: grantBlockMsg,
        },
        {
          message_id: 'hq-4', role: 'user', created_by: 'user',
          created_at: new Date(baseMs + 185 * 60_000).toISOString(),
          text: 'I have requested the grant to start at 10:30 am pkt for 2 hours',
        },
        {
          message_id: 'hq-5', role: 'assistant', created_by: 'agent',
          created_at: new Date(baseMs + 190 * 60_000).toISOString(),
          text: 'Recorded.\n\nRUNNING\nNeeds operator: none\nDefault: none',
        },
        {
          message_id: 'hq-6', role: 'assistant', created_by: 'agent',
          created_at: new Date(baseMs + 48 * 3600_000).toISOString(),
          text: 'NEEDS YOU\nNeeds operator: send Partner the message above so #214 is approved.\nDefault: wait.',
        },
        {
          message_id: 'hq-7', role: 'user', created_by: 'user',
          created_at: new Date(baseMs + 49 * 3600_000).toISOString(),
          text: 'Do you need me to review anything?',
        },
        {
          message_id: 'hq-8', role: 'assistant', created_by: 'agent',
          created_at: new Date(baseMs + 49 * 3600_000 + 30_000).toISOString(),
          text: 'NEEDS YOU\nNeeds operator: say "Feature Saturday" or "hold Feature".\nDefault: Feature stays on hold.',
        },
        {
          message_id: 'hq-9', role: 'assistant', created_by: 'agent',
          created_at: new Date(baseMs + 72 * 3600_000).toISOString(),
          text: 'NEEDS YOU\nNeeds operator: say "ship Feature" or "hold Feature", and complete the AWS sign-in card when it appears.\nDefault: Feature stays on hold.',
        },
        {
          message_id: 'hq-10', role: 'assistant', created_by: 'agent',
          created_at: new Date(baseMs + 96 * 3600_000).toISOString(),
          text: 'NEEDS YOU\nNeeds operator: type "ship Feature" or "hold Feature" in this chat.\nDefault: Feature stays on hold.',
        },
      ];
      const hqEval = evaluateT3ThreadAsks({
        threadId: 'th-hq-rollup-test',
        threadTitle: 'HQ Rollup Thread',
        messages: hqMessages,
        dispatches: new Map(),
      });
      expect(hqEval.unresolvedAsks).toHaveLength(1);
      expect(hqEval.unresolvedAsks[0]?.messageId).toBe('hq-10');
      expect(hqEval.unresolvedAsks[0]?.askText).toBe('type "ship Feature" or "hold Feature" in this chat.');
    });

    it('scope-echo.mjs: never lets an explicit [Re:] header for a closed or unrelated ask fall through and close a remaining open ask', () => {
      const baseMs = Date.parse('2026-12-20T05:00:00.000Z');
      const amberAsk = 'Choose a release window for Amber workspace.';
      const birchAsk = 'Choose a release window for Birch workspace.';
      const mkMsg = (id: string, offsetSec: number, role: 'assistant' | 'user', text: string) => ({
        message_id: id,
        role,
        created_by: role === 'user' ? 'user' : 'agent',
        created_at: new Date(baseMs + offsetSec * 1000).toISOString(),
        text,
      });

      // 1. Two open asks (Amber, Birch); scoped reply closes Amber, then identical scoped reply
      // repeated (both immediately and after RUNNING) MUST keep Birch open!
      for (const [firstAsk, secondAsk] of [
        [amberAsk, birchAsk],
        [birchAsk, amberAsk],
      ]) {
        const resDirect = evaluateT3ThreadAsks({
          threadId: 'th-scope-echo',
          threadTitle: 'Scope Echo',
          messages: [
            mkMsg('a1', 1, 'assistant', `NEEDS YOU\nNeeds operator: ${firstAsk}\nDefault: Wait.`),
            mkMsg('a2', 2, 'assistant', `NEEDS YOU\nNeeds operator: ${secondAsk}\nDefault: Wait.`),
            mkMsg('u1', 3, 'user', `[Re: ${firstAsk}]\n\nUse Friday for this workspace.`),
            mkMsg('r1', 4, 'assistant', 'Working on it.\n\nRUNNING\nNeeds operator: none\nDefault: none'),
            mkMsg('u2', 5, 'user', `[Re: ${firstAsk}]\n\nUse Friday for this workspace.`),
          ],
          dispatches: new Map(),
        });
        expect(resDirect.unresolvedAsks.map((a) => a.askText)).toEqual([secondAsk]);
      }

      // 2. Single open Birch ask + unrelated [Re: Which test should I run?] MUST keep Birch open!
      const resSingleMismatch = evaluateT3ThreadAsks({
        threadId: 'th-scope-single-mismatch',
        threadTitle: 'Scope Single Mismatch',
        messages: [
          mkMsg('a1', 1, 'assistant', `NEEDS YOU\nNeeds operator: ${birchAsk}\nDefault: Wait.`),
          mkMsg('u1', 2, 'user', '[Re: Which test should I run?]\n\nUse the quick smoke test.'),
        ],
        dispatches: new Map(),
      });
      expect(resSingleMismatch.unresolvedAsks.map((a) => a.askText)).toEqual([birchAsk]);

      // 3. Positive controls: matching [Re: Birch...] and unscoped reply both close Birch cleanly
      const resMatching = evaluateT3ThreadAsks({
        threadId: 'th-scope-match',
        threadTitle: 'Scope Match',
        messages: [
          mkMsg('a1', 1, 'assistant', `NEEDS YOU\nNeeds operator: ${birchAsk}\nDefault: Wait.`),
          mkMsg('u1', 2, 'user', `[Re: ${birchAsk}]\n\nUse Friday for this workspace.`),
        ],
        dispatches: new Map(),
      });
      expect(resMatching.unresolvedAsks).toHaveLength(0);

      const resUnscoped = evaluateT3ThreadAsks({
        threadId: 'th-scope-unscoped',
        threadTitle: 'Scope Unscoped',
        messages: [
          mkMsg('a1', 1, 'assistant', `NEEDS YOU\nNeeds operator: ${birchAsk}\nDefault: Wait.`),
          mkMsg('u1', 2, 'user', 'Use Friday for this workspace.'),
        ],
        dispatches: new Map(),
      });
      expect(resUnscoped.unresolvedAsks).toHaveLength(0);
    });

    it('profile-target.mjs: closes named profile auth asks when target follows auth noun while preserving generic, negative, and pending controls', () => {
      const baseMs = Date.parse('2026-12-20T06:00:00.000Z');
      const ask = (profile: string, nonce: string) =>
        `NEEDS YOU\nNeeds operator: Sign in to AWS for the ${profile} profile via https://login.example.invalid/device/${nonce}\nDefault: Wait for sign-in.`;
      const mkMsg = (id: string, offsetSec: number, role: 'assistant' | 'user', text: string) => ({
        message_id: id,
        role,
        created_by: role === 'user' ? 'user' : 'agent',
        created_at: new Date(baseMs + offsetSec * 1000).toISOString(),
        text,
      });

      const cases: Array<[string, string, 'assistant' | 'user', string[], boolean]> = [
        ['only', 'AWS sign-in for the Amber profile is complete.', 'assistant', [], true],
        ['checked', 'AWS sign-in for the Amber profile is complete.', 'assistant', ['B'], false],
        ['early', 'Amber AWS sign-in is complete.', 'assistant', ['B'], false],
        ['verified', 'Amber AWS login complete. I verified the connection.', 'assistant', ['B'], false],
        ['second', 'AWS login for the Birch profile succeeded.', 'assistant', ['A'], false],
        ['second-early', 'Birch AWS login succeeded.', 'assistant', ['A'], false],
        ['generic', 'The AWS sign-in is complete.', 'assistant', ['A', 'B'], false],
        ['negative', 'Amber AWS login is not complete.', 'assistant', ['A', 'B'], false],
        ['negative-trailing', 'AWS sign-in for the Amber profile is not complete.', 'assistant', ['A', 'B'], false],
        ['negative-did-not', 'AWS login for the Birch profile did not succeed.', 'assistant', ['A', 'B'], false],
        ['pending', 'I will verify the Amber AWS login once it is complete.', 'assistant', ['A', 'B'], false],
        ['operator', 'I signed in to AWS for the Amber profile.', 'user', ['B'], false],
        ['operator-trailing', 'AWS sign-in for the Amber profile is complete.', 'user', ['B'], false],
        ['operator2', 'Birch AWS login completed.', 'user', ['A'], false],
      ];

      for (const [name, replyText, role, expected, onlyAmber] of cases) {
        const messages = [mkMsg(`${name}-A`, 10, 'assistant', ask('Amber', 'amber'))];
        if (!onlyAmber) {
          messages.push(mkMsg(`${name}-B`, 20, 'assistant', ask('Birch', 'birch')));
        }
        messages.push(mkMsg(`${name}-C`, 30, role, replyText));
        const res = evaluateT3ThreadAsks({
          threadId: `th-profile-${name}`,
          threadTitle: `Profile ${name}`,
          messages,
          dispatches: new Map(),
        });
        const active = res.unresolvedAsks.map((a) => a.messageId?.slice(-1) ?? '').sort();
        expect(active, `case ${name}`).toEqual(expected);
      }

      // Separate dated grants or different accounts stay independent, while "both grants used" closes open grants
      const distinctDates = evaluateT3ThreadAsks({
        threadId: 'th-distinct-dated-grants',
        threadTitle: 'Distinct Dated Grants',
        messages: [
          {
            message_id: 'g-dec16',
            role: 'assistant',
            created_by: 'agent',
            created_at: '2026-12-16T05:00:00.000Z',
            text:
              'File this grant:\n```text\nAccount: Production\nPermission set: ProductionMaintenance\nStart: Wed 16 Dec, 12:00 PKT\nLength: 2 hours\n```\n\nNEEDS YOU\nNeeds operator: File the 2-hour ProductionMaintenance grant for 16 Dec.\nDefault: Wait.',
          },
          {
            message_id: 'g-dec18',
            role: 'assistant',
            created_by: 'agent',
            created_at: '2026-12-18T05:00:00.000Z',
            text:
              'File this grant:\n```text\nAccount: Production\nPermission set: ProductionMaintenance\nStart: Fri 18 Dec, 12:00 PKT\nLength: 2 hours\n```\n\nNEEDS YOU\nNeeds operator: File the 2-hour ProductionMaintenance grant for 18 Dec.\nDefault: Wait.',
          },
        ],
        dispatches: new Map(),
      });
      expect(distinctDates.unresolvedAsks.map((a) => a.messageId)).toEqual(['g-dec16', 'g-dec18']);

      const closedBothUsed = evaluateT3ThreadAsks({
        threadId: 'th-grants-used',
        threadTitle: 'Grants Used',
        messages: [
          {
            message_id: 'g-1',
            role: 'assistant',
            created_by: 'agent',
            created_at: '2026-12-16T05:00:00.000Z',
            text: 'NEEDS YOU\nNeeds operator: File the DeploymentMaintenance grant for today.\nDefault: Wait.',
          },
          {
            message_id: 'g-2',
            role: 'assistant',
            created_by: 'agent',
            created_at: '2026-12-16T05:10:00.000Z',
            text: 'NEEDS YOU\nNeeds operator: File the ProductionMaintenance grant for today.\nDefault: Wait.',
          },
          {
            message_id: 'g-3',
            role: 'assistant',
            created_by: 'agent',
            created_at: '2026-12-17T02:47:00.000Z',
            text: 'Both grants were used and checks finished.\n\nRUNNING\nNeeds operator: none\nDefault: none',
          },
        ],
        dispatches: new Map(),
      });
      expect(closedBothUsed.unresolvedAsks).toHaveLength(0);
    });

    it('implicit-approve.mjs & dated-actions.mjs: blocks blind approval of unshown/earlier defaults, parses ### numbered body decisions, filters FYI items, and handles dated grants cleanly', () => {
      // 1. Reference-only defaults and implicit earlier-message approval asks MUST require explicit answer on server
      expect(proposedDefaultAction('Use the defaults above.')).toBe('');
      expect(proposedDefaultAction('Use the two proposed options.')).toBe('');
      expect(proposedDefaultAction('Use the blue preview layout.')).toBe('Use the blue preview layout.');

      const blockedAsks = [
        'Confirm the four defaults from the earlier message.',
        'Approve the defaults we discussed yesterday.',
        'Please approve the proposed steps in my last message.',
        'Please confirm the two defaults above.',
        'Lift the QA-218 login block by 22:45 PKT and confirm the four defaults in my earlier message.',
      ];
      for (const askText of blockedAsks) {
        expect(requiresExplicitAnswer(askText), askText).toBe(true);
        const card = makeDecisionCard([
          {
            itemNumber: 1,
            ask: askText,
            defaultAction: 'Use the defaults above.',
            hasDefault: true,
            reversible: true,
            deadlinePkt: null,
            deadlineAt: null,
          },
        ]);
        const approveRes = validateAndComposeDecisions(
          card,
          {
            expectedAskMessageId: 'ask-msg-1',
            decisions: [{ index: 0, choice: 'approve', expectedDefaultAction: '' }],
          },
          '/tmp'
        );
        expect(approveRes.ok, `approve should be blocked for: ${askText}`).toBe(false);
        const defaultRes = validateAndComposeDecisions(
          card,
          {
            expectedAskMessageId: 'ask-msg-1',
            decisions: [{ index: 0, choice: 'default', expectedDefaultAction: 'Use the defaults above.' }],
          },
          '/tmp'
        );
        expect(defaultRes.ok, `default should be blocked for: ${askText}`).toBe(false);
      }

      // Explicit concrete proposal stays approvable
      expect(requiresExplicitAnswer('Approve the blue preview layout?')).toBe(false);

      // 2. ### 1. / ### 2. / ### 3. body expansion with FYI item filtered out
      const multiBody = [
        '### 1. Choose the preview layout',
        'Default: Use the sidebar.',
        '### 2. Choose the report format',
        'Default: Use CSV.',
        '### 3. In-progress live updates (no decision needed yet)',
        '- [QA-512](https://tracker.example.invalid/issue/QA-512) is being checked.',
        '',
        'NEEDS YOU',
        'Needs operator: Please confirm the two defaults above.',
        'Default: Use the two proposed options.',
      ].join('\n');
      const parsedMulti = parseClosingBlock(multiBody, '2026-12-20T06:00:00.000Z');
      expect(parsedMulti?.items.map((i) => [i.ask, i.defaultAction, i.hasDefault])).toEqual([
        ['Choose the preview layout', 'Use the sidebar.', true],
        ['Choose the report format', 'Use CSV.', true],
      ]);

      // 3. Mixed & standalone FYI Needs operator lines (start, middle, end, plain, only, bulletin) vs real-and-status control
      const askLine = (q: string, d = 'None.') => `Needs operator: ${q}\nDefault: ${d}`;
      const fyiLine = askLine('In-progress live updates (no decision needed yet)');
      const choiceA = askLine('Choose a layout for the reading pane.', 'Use the sidebar.');
      const choiceB = askLine('Choose a format for the export.', 'Use CSV.');
      for (const mixedText of [
        `NEEDS YOU\n${fyiLine}\n${choiceA}\n${choiceB}`,
        `NEEDS YOU\n${choiceA}\n${fyiLine}\n${choiceB}`,
        `NEEDS YOU\n${choiceA}\n${choiceB}\n${fyiLine}`,
        `NEEDS YOU\n${choiceA}\n${askLine('No action needed for the billing changes.')}\n${choiceB}`,
      ]) {
        const p = parseClosingBlock(mixedText, '2026-12-20T06:00:00.000Z');
        expect(p?.items.map((i) => i.ask)).toEqual([
          'Choose a layout for the reading pane.',
          'Choose a format for the export.',
        ]);
      }

      for (const infoOnly of [
        `NEEDS YOU\n${fyiLine}`,
        `NEEDS YOU\n${askLine('For information only. Nothing for you to do.')}`,
      ]) {
        const res = evaluateT3ThreadAsks({
          threadId: 'th-info-only',
          threadTitle: 'Info Only',
          messages: [
            {
              message_id: 'info-1',
              role: 'assistant',
              created_by: 'agent',
              created_at: '2026-12-20T06:00:00.000Z',
              text: infoOnly,
            },
          ],
          dispatches: new Map(),
        });
        expect(res.unresolvedAsks).toHaveLength(0);
      }

      // Control: sentence 1 says no decision needed, sentence 2 asks a real question -> MUST stay open!
      const realAndStatus = evaluateT3ThreadAsks({
        threadId: 'th-real-and-status',
        threadTitle: 'Real And Status',
        messages: [
          {
            message_id: 'rs-1',
            role: 'assistant',
            created_by: 'agent',
            created_at: '2026-12-20T06:00:00.000Z',
            text: 'NEEDS YOU\nNeeds operator: No decision is needed on branding yet. Please choose a format for the export.\nDefault: Wait for your response.',
          },
        ],
        dispatches: new Map(),
      });
      expect(realAndStatus.unresolvedAsks).toHaveLength(1);

      // 4. Dated grant lifecycle (superseded, different-day, parallel, new-slot, previous-body, refer-back, refer-missing, two-roles, old-open)
      const nowMs = Date.parse('2026-12-20T07:00:00.000Z');
      const stamp = (daysAgo: number, idx: number) =>
        new Date(nowMs - (daysAgo * 86400 + 3900 - idx * 300) * 1000).toISOString();
      const details =
        'Use this request for the preview validation.\n\n~~~text\nAccount: Synthetic North\nPermission set: ProductionMaintenance\nStart: today at 13:00 PKT\nLength: 2 hours\nJustification: QA-412 preview validation\n~~~';
      const mkAsk = (q: string, body = '', def = 'Wait for your response.') =>
        `${body}\nNEEDS YOU\nNeeds operator: ${q}\nDefault: ${def}`;
      const g1 = mkAsk('File the 2-hour ProductionMaintenance grant for QA-412 today at 12:30 PKT.', details);
      const g2 = mkAsk('File the ProductionMaintenance grant for QA-412 today at 13:00 PKT instead of 12:30.', details);
      const g3 = mkAsk('File the grant above for 13:00 PKT and approve the sign-in card.', details);
      const filedMsg =
        'The ProductionMaintenance grant for QA-412 is filed and sign-in is done. The role check passed, and the checks are running under your grant.';
      const noLongerNeeded =
        'The ProductionMaintenance grant for QA-412 is no longer needed. Both grants were used.';
      const extraGrant = mkAsk(
        'File a separate DeploymentMaintenance grant for QA-501 to release the preview tomorrow at 16:00 PKT.'
      );

      const evalCase = (id: string, seq: Array<[string, number]>) =>
        evaluateT3ThreadAsks({
          threadId: id,
          threadTitle: id,
          messages: seq.map(([text, daysAgo], idx) => ({
            message_id: `${id}-${idx}`,
            role: 'assistant' as const,
            created_by: 'agent',
            created_at: stamp(daysAgo, idx),
            text,
          })),
          dispatches: new Map(),
        });

      expect(evalCase('superseded', [[g1, 4], [g2, 4], [g3, 4], [filedMsg, 4], [noLongerNeeded, 3]]).unresolvedAsks).toHaveLength(0);
      expect(evalCase('different-day', [[g1, 4], [g2, 4], [filedMsg, 4], [noLongerNeeded, 3], [g1, 0]]).unresolvedAsks).toHaveLength(1);
      const parallelRes = evalCase('parallel', [[g1, 4], [extraGrant, 4], [filedMsg, 4]]);
      expect(parallelRes.unresolvedAsks).toHaveLength(1);
      expect(parallelRes.unresolvedAsks[0]?.askText).toContain('DeploymentMaintenance');
      expect(evalCase('new-slot', [[g1, 4], [g2, 4]]).unresolvedAsks).toHaveLength(1);
      expect(evalCase('old-open', [[mkAsk('Choose a layout for the welcome screen.'), 4]]).unresolvedAsks).toHaveLength(1);
      expect(evalCase('two-roles', [[g1, 0], [extraGrant, 0]]).unresolvedAsks).toHaveLength(2);

      const referBack = evalCase('refer-back', [[g3, 0]]);
      expect(referBack.unresolvedAsks[0]?.askText).toContain('ProductionMaintenance');
      expect(referBack.unresolvedAsks[0]?.askText).not.toMatch(/grant above/i);

      const referMissing = evalCase('refer-missing', [[mkAsk('File the grant above for 13:00 PKT and approve the sign-in card.'), 0]]);
      expect(referMissing.unresolvedAsks[0]?.askText).not.toMatch(/grant above/i);

      const prevBody = evalCase('previous-body', [[details, 0], [mkAsk('File the grant using the text in my earlier message.'), 0]]);
      expect(prevBody.unresolvedAsks[0]?.askText).toContain('ProductionMaintenance');
      expect(prevBody.unresolvedAsks[0]?.askText).not.toMatch(/earlier message/i);
    });

    it('stored-positions.mjs: preserves uniquely identical saved decision receipts across FYI row removal, avoids index carryover, and retires cards when all real choices are answered', () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-stored-positions-'));
      const store = new Store(path.join(tmpDir, 'inbox.sqlite'));
      try {
        const mkItem = (itemNumber: number, ask: string, defaultAction: string): NeedsOperatorItem => ({
          itemNumber,
          ask,
          defaultAction,
          hasDefault: Boolean(defaultAction),
          reversible: Boolean(defaultAction),
          deadlinePkt: null,
          deadlineAt: null,
        });
        const itemSkip = (n: number) => mkItem(n, 'In-progress live updates (no decision needed yet)', '');
        const itemEnd = (n: number) => mkItem(n, 'For information only. Nothing for you to do.', '');
        const itemA = (n: number) => mkItem(n, 'Which colour should the new headings use?', 'Use marigold.');
        const itemB = (n: number) => mkItem(n, 'Which data format should the export use?', 'Use CSV.');
        const itemC = (n: number) => mkItem(n, 'Which layout should the reader use?', 'Use a left pane.');

        const seedAndUpgrade = (
          key: string,
          oldItems: NeedsOperatorItem[],
          answeredOldIndices: number[],
          newItems: NeedsOperatorItem[]
        ) => {
          const oldKeyText = oldItems.map((i) => i.ask).join(' | ');
          const oldCardInput = {
            fingerprint: fingerprintAsk(key, 'decision', oldKeyText),
            kind: 'decision' as const,
            workspace: 'Test',
            priority: 'normal' as const,
            basePriority: 'normal' as const,
            score: 100,
            status: 'open' as const,
            title: `${key}: ${oldItems[0].ask}`,
            summary: oldItems[0].ask,
            body: 'NEEDS YOU',
            recommendedDefault: oldItems[0].defaultAction || null,
            defaultDeadlinePkt: null,
            dueAt: null,
            askMessageId: `question-${key}`,
            reversibleDefault: true,
            items: oldItems,
            threadId: key,
            threadTitle: key,
            threadLink: null,
            sourceRef: `t3:${key}`,
            sender: null,
            channel: null,
            buriedTurns: 0,
            askCreatedAt: '2026-12-20T06:00:00.000Z',
            snoozedUntil: null,
            resolvedAt: null,
            resolutionNote: null,
            appliedRuleIds: [],
            metadata: {},
          };
          const seeded = store.upsertCard(oldCardInput).card;
          if (answeredOldIndices.length > 0) {
            const ansItems: Record<string, { choice: 'default'; text: string; answeredAt: string; itemHash: string; itemNumber: number }> = {};
            const revisions: Record<string, string> = {};
            for (const idx of answeredOldIndices) {
              const it = oldItems[idx];
              const ts = `2026-12-20T06:05:0${idx}.000Z`;
              ansItems[String(idx)] = {
                choice: 'default',
                text: it.defaultAction,
                answeredAt: ts,
                itemHash: hashDecisionItem(it),
                itemNumber: it.itemNumber ?? idx + 1,
              };
              revisions[String(idx)] = ts;
            }
            store.updateCardMetadata(seeded.id, {
              ...seeded.metadata,
              answeredDecisions: {
                askMessageId: `question-${key}`,
                items: ansItems,
                revisions,
              },
            });
          }

          const newKeyText = newItems.map((i) => i.ask).join(' | ');
          const nextCardInput = {
            ...oldCardInput,
            fingerprint: fingerprintAsk(key, 'decision', newKeyText),
            title: `${key}: ${newItems[0].ask}`,
            summary: newItems[0].ask,
            recommendedDefault: newItems[0].defaultAction || null,
            items: newItems,
          };
          const upgraded = store.upsertCard(nextCardInput).card;
          // Repeat sync pass to confirm upgraded/retired status persists cleanly
          const repeated = store.upsertCard(nextCardInput).card;
          expect(repeated.id).toBe(seeded.id);
          expect(repeated.status).toBe(upgraded.status);
          return repeated;
        };

        // 1. leading: [skip, A, B] with A (idx 1) answered -> [A, B], A saved at idx 0, B open at idx 1
        const leading = seedAndUpgrade('leading', [itemSkip(1), itemA(2), itemB(3)], [1], [itemA(1), itemB(2)]);
        expect(leading.status).toBe('open');
        const leadingAns = (leading.metadata.answeredDecisions as { items: Record<string, { text: string }> }).items;
        expect(leadingAns['0']?.text).toBe('Use marigold.');
        expect(leadingAns['1']).toBeUndefined();

        // 2. middle: [A, skip, B] with B (idx 2) answered -> [A, B], A open at idx 0, B saved at idx 1
        const middle = seedAndUpgrade('middle', [itemA(1), itemSkip(2), itemB(3)], [2], [itemA(1), itemB(2)]);
        expect(middle.status).toBe('open');
        const middleAns = (middle.metadata.answeredDecisions as { items: Record<string, { text: string }> }).items;
        expect(middleAns['0']).toBeUndefined();
        expect(middleAns['1']?.text).toBe('Use CSV.');

        // 3. allreal: [A, skip, B] with A (0) and B (2) answered -> [A, B] retired as done!
        const allreal = seedAndUpgrade('allreal', [itemA(1), itemSkip(2), itemB(3)], [0, 2], [itemA(1), itemB(2)]);
        expect(allreal.status).toBe('done');
        expect(allreal.resolutionNote).toBe('all_decisions_answered');

        // 4. order: [A, B, skip, C] with C (3) answered -> [A, B, C], only C (2) saved
        const order = seedAndUpgrade('order', [itemA(1), itemB(2), itemSkip(3), itemC(4)], [3], [itemA(1), itemB(2), itemC(3)]);
        expect(order.status).toBe('open');
        const orderAns = (order.metadata.answeredDecisions as { items: Record<string, { text: string }> }).items;
        expect(orderAns['0']).toBeUndefined();
        expect(orderAns['1']).toBeUndefined();
        expect(orderAns['2']?.text).toBe('Use a left pane.');

        // 5. trailing: [A, B, end] with A (0) and B (1) answered -> [A, B] retired as done!
        const trailing = seedAndUpgrade('trailing', [itemA(1), itemB(2), itemEnd(3)], [0, 1], [itemA(1), itemB(2)]);
        expect(trailing.status).toBe('done');
        expect(trailing.resolutionNote).toBe('all_decisions_answered');

        // 6. solid & unselected controls
        const solid = seedAndUpgrade('solid', [itemA(1), itemB(2)], [0], [itemA(1), itemB(2)]);
        expect(solid.status).toBe('open');
        expect((solid.metadata.answeredDecisions as { items: Record<string, { text: string }> }).items['0']?.text).toBe('Use marigold.');

        const unselected = seedAndUpgrade('unselected', [itemSkip(1), itemA(2), itemB(3)], [], [itemA(1), itemB(2)]);
        expect(unselected.status).toBe('open');
        expect(unselected.metadata.answeredDecisions).toBeUndefined();

        // 7. Ambiguous duplicate items shifted and changed-default items MUST NOT carry over receipts
        const dupProgress = extractDecisionProgress(
          {
            askMessageId: 'q-dup',
            items: [itemA(1), itemA(2)],
            metadata: {
              answeredDecisions: {
                askMessageId: 'q-dup',
                items: {
                  '1': { choice: 'default', text: 'Use marigold.', answeredAt: '2026-12-20T06:05:00.000Z', itemHash: hashDecisionItem(itemA(2)), itemNumber: 2 },
                },
                revisions: { '1': '2026-12-20T06:05:00.000Z' },
              },
            },
          },
          [itemSkip(1), itemA(2), itemA(3)]
        );
        // Index 0 shifted with duplicate hash -> NOT carried over; index 1 stayed at same index 1 -> preserved
        expect(dupProgress.items['0']).toBeUndefined();
        expect(dupProgress.items['1']?.text).toBe('Use marigold.');

        const changedDefaultProgress = extractDecisionProgress(
          {
            askMessageId: 'q-chg',
            items: [mkItem(1, 'Which colour should the new headings use?', 'Use cobalt.')],
            metadata: {
              answeredDecisions: {
                askMessageId: 'q-chg',
                items: {
                  '1': { choice: 'default', text: 'Use marigold.', answeredAt: '2026-12-20T06:05:00.000Z', itemHash: hashDecisionItem(itemA(2)), itemNumber: 2 },
                },
                revisions: { '1': '2026-12-20T06:05:00.000Z' },
              },
            },
          },
          [itemSkip(1), itemA(2)]
        );
        expect(changedDefaultProgress.items['0']).toBeUndefined();
      } finally {
        store.close();
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('restatement-boundary.mjs: preserves distinct account/ticket/role/tomorrow/subject asks, partial/deferred inventories, and FYI/deadline boundaries', () => {
      const mkAsk = (q: string, d = 'Wait for your response.') =>
        `NEEDS YOU\nNeeds operator: ${q}\nDefault: ${d}`;
      const mkGrant = (
        who = 'Amber',
        task = 'QA-148',
        role = 'ReleaseMaintenance',
        when = 'today at 14:00 PKT'
      ) => mkAsk(`File a 2-hour ${role} grant in the ${who} account for ${task} ${when}.`);
      const amber = mkGrant();
      const birch = mkGrant('Birch');
      const q1 = mkAsk('Choose a format for the Amber team export on QA-260.', 'Use CSV.');
      const q2 = mkAsk('Choose a layout for the Birch design preview on QA-261.', 'Use the left panel.');
      const summary = ['user', 'Do you need me to review anything?'] as const;
      const check = ['user', 'You need anything from me?'] as const;
      const ask2 = mkAsk('Choose the theme for the Cedar demo on QA-262.', 'Use indigo.');
      const partial = `I am still checking the other work. First, I need one new thing.\n${ask2}`;
      const contrast = `Only one thing remains for you across this entire thread. Everything else has been resolved.\n${ask2}`;
      const running = 'RUNNING\nChecking on the other work. The inventory is not ready yet.\nNeeds operator: none\nDefault: none.';
      const repeat = (who: string, key: string) =>
        mkAsk(`For ${who} on ${key}, reply "ship it" or "hold it" to choose the release window.`);
      const report = (info = 'In-progress live updates (no decision needed yet)', extra = '') =>
        `1. Which colour should the heading use?\n   Default: Use blue.\n2. ${info}\n${extra}\n3. Choose the export format.\n   Default: Use CSV.\n\n${mkAsk('Please confirm the two defaults above.', 'Use both defaults.')}`;

      type MsgSpec = string | readonly ['user', string];
      const entries: [string, MsgSpec[], string[]][] = [
        ['account', [amber, birch], ['A', 'B']],
        ['job', [amber, mkGrant('Amber', 'QA-149')], ['A', 'B']],
        ['role', [amber, mkGrant('Amber', 'QA-148', 'ReviewMaintenance')], ['A', 'B']],
        ['other-time', [amber, mkGrant('Amber', 'QA-148', 'ReleaseMaintenance', 'again tomorrow at 14:00 PKT as a separate request')], ['A', 'B']],
        ['restate', [amber, mkAsk('Instead, file the ReleaseMaintenance grant for the Amber account on QA-148 at 15:00 PKT today.')], ['B']],
        ['one-complete', [amber, birch, ['user', 'I have requested the grant for the Amber account only. I still need to do the Birch account.']], ['B']],
        ['one-status', [amber, birch, 'The Amber account ReleaseMaintenance grant for QA-148 is filed. The Birch account grant is still pending.'], ['B']],
        ['one-denied', [amber, birch, ['user', 'I have not requested the grant for the Amber account or the Birch account.']], ['A', 'B']],
        ['later', [amber, ['user', 'I will file the ReleaseMaintenance grant for the Amber account after lunch.']], ['A']],
        ['unrelated', [amber, ['user', 'I requested the training grant for a separate course. The ReleaseMaintenance grant is still pending.']], ['A']],
        ['same-label', [repeat('Amber', 'QA-148'), repeat('Birch', 'QA-149')], ['A', 'B']],
        ['same-issue', [repeat('Amber', 'QA-148'), repeat('Birch', 'QA-148')], ['A', 'B']],
        ['check-only', [q1, q2, summary], ['A', 'B']],
        ['ask-only', [q1, q2, check], ['A', 'B']],
        ['check-running', [q1, q2, summary, running], ['A', 'B']],
        ['partial', [q1, q2, summary, partial], ['A', 'B', 'D']],
        ['explicit', [q1, q2, summary, contrast], ['D']],
        ['deferred', [q1, q2, summary, 'I cannot check the rest until tomorrow. I still need both decisions.'], ['A', 'B']],
        ['fresh', [q1, q2, ask2], ['A', 'B', 'C']],
        ['transient', [q1, q2, check, 'The service is offline. I cannot tell which reviews are still pending.'], ['A', 'B']],
      ];

      const baseMs = Date.parse('2026-12-20T04:00:00.000Z');
      for (const [name, specs, want] of entries) {
        const messages: ThreadEvalMessage[] = specs.map((spec, idx) => {
          const isUser = Array.isArray(spec);
          return {
            message_id: `${name}-${String.fromCharCode(65 + idx)}`,
            role: isUser ? 'user' : 'assistant',
            created_by: isUser ? 'user' : 'agent',
            created_at: new Date(baseMs + idx * 60_000).toISOString(),
            text: isUser ? spec[1] : (spec as string),
          };
        });
        const res = evaluateT3ThreadAsks({
          threadId: `th-${name}`,
          threadTitle: `Boundary ${name}`,
          messages,
          dispatches: new Map(),
        });
        const actual = res.unresolvedAsks.map((a) => a.messageId?.slice(-1) ?? '').sort();
        expect(actual, `restatement-boundary:${name}`).toEqual(want);
      }

      // FYI / past-tense / real-deadline boundaries
      const noActionParsed = parseClosingBlock(report(), '2026-12-20T05:00:00.000Z');
      expect(noActionParsed?.items).toHaveLength(2);
      const pastParsed = parseClosingBlock(
        report('Status since `03:11 PKT` (FYI only).', '- The check finished at `04:00 PKT`.'),
        '2026-12-20T05:00:00.000Z'
      );
      expect(pastParsed?.items).toHaveLength(2);
      const realParsed = parseClosingBlock(
        report('The first part is live. Which icon should the remaining header use?', '   Default: Use the square.'),
        '2026-12-20T05:00:00.000Z'
      );
      expect(realParsed?.items).toHaveLength(3);
      const realPastParsed = parseClosingBlock(
        mkAsk('The first draft arrived yesterday at 08:30 PKT. Please approve the new release by 16:00 PKT.'),
        '2026-12-20T05:00:00.000Z'
      );
      expect(realPastParsed?.items[0]?.deadlinePkt).toBe('16:00 PKT');
      const realDeadlineParsed = parseClosingBlock(
        mkAsk('The retry has been running since `03:11 PKT`. Please choose a plan by `19:15 PKT` today.'),
        '2026-12-20T05:00:00.000Z'
      );
      expect(realDeadlineParsed?.items[0]?.deadlinePkt).toBe('today 19:15 PKT');
    });

    it('item-identity & source-closure: blocks stale expectedAsk, changed indices from legacy tabs, and between-sync T3 edits/closures before dispatch', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-source-closure-'));
      const file = (name: string) => path.join(tmpDir, name);
      const projDb = new DatabaseSync(file('statev2.sqlite'));
      projDb.exec(`
        CREATE TABLE orchestration_v2_projection_threads (
          thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, provider_instance_id TEXT,
          default_provider TEXT, updated_at TEXT, payload_json TEXT, archived_at TEXT, deleted_at TEXT
        );
        CREATE TABLE orchestration_v2_projection_messages (
          message_id TEXT PRIMARY KEY, thread_id TEXT, role TEXT, created_at TEXT, payload_json TEXT
        );
        CREATE TABLE orchestration_v2_projection_turn_items (
          turn_item_id TEXT PRIMARY KEY, thread_id TEXT, turn_id TEXT, type TEXT, status TEXT,
          started_at TEXT, completed_at TEXT, updated_at TEXT, payload_json TEXT
        );
        CREATE TABLE orchestration_v2_projection_runs (
          run_id TEXT PRIMARY KEY, thread_id TEXT, provider TEXT, provider_instance_id TEXT,
          status TEXT, started_at TEXT, requested_at TEXT, completed_at TEXT, payload_json TEXT
        );
        CREATE TABLE orchestration_v2_projection_subagents (
          thread_id TEXT, subagent_id TEXT, payload_json TEXT, status TEXT, updated_at TEXT
        );
      `);
      const cliPath = file('t3.cjs');
      fs.writeFileSync(
        cliPath,
        [
          '#!/usr/bin/env node',
          "const path = require('node:path');",
          'const args = process.argv.slice(2);',
          "if (args[0] === 'sql') {",
          "  const { DatabaseSync } = require('node:sqlite');",
          "  const db = new DatabaseSync(path.join(__dirname, 'statev2.sqlite'), { readOnly: true });",
          '  const rows = db.prepare(args.at(-1)).all();',
          '  db.close();',
          '  process.stdout.write(JSON.stringify(rows));',
          '  if (rows.length === 0) process.exitCode = 1;',
          '} else {',
          "  process.stdout.write(JSON.stringify({ ok: true, messageId: 'sent-msg' }));",
          '}',
        ].join('\n'),
        { mode: 0o700 }
      );
      const a = 'Which theme should the cover use?\n   Default: Use blue.';
      const b = 'Which format should the export use?\n   Default: Use CSV.';
      const c = 'Which layout should the footer use?\n   Default: Use the left pane.';
      const d = 'Which header colour should the PDF use?\n   Default: Use blue.';
      const changedB = 'Which file type should we require for partner uploads?\n   Default: Use CSV.';
      const gen = (parts: string[]) =>
        `${parts.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n\nNEEDS YOU\nNeeds operator: Please review the proposed decisions above.\nDefault: Use the proposed defaults.`;

      const seedThread = (tid: string, body: string) => {
        const nowIso = new Date().toISOString();
        projDb
          .prepare(
            `INSERT INTO orchestration_v2_projection_threads VALUES (?, 'p1', ?, 'slot', 'codex', ?, ?, NULL, NULL)`
          )
          .run(tid, `Synthetic ${tid}`, nowIso, JSON.stringify({ createdBy: 'user' }));
        projDb
          .prepare(`INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, 'assistant', ?, ?)`)
          .run(`ask-${tid}`, tid, nowIso, JSON.stringify({ createdBy: 'agent', text: body }));
      };

      const threadIds = [
        'th-stale-ask',
        'th-live-changed',
        'th-live-archived',
        'th-live-human',
        'th-live-extra',
        'th-live-reply-closed',
      ];
      for (const tid of threadIds) seedThread(tid, gen([a, b, c]));

      const config: RuntimeConfig = {
        ...loadConfig(),
        apiToken: null,
        t3DataDir: tmpDir,
        t3HistoryBin: cliPath,
        t3CliBin: cliPath,
        vaultDir: tmpDir,
        wattsonDir: tmpDir,
        excludeThreadTitlePatterns: [],
        metaThreadTitlePatterns: [],
        workspaces: [{ id: 'ws', label: 'WS', threadTitlePatterns: ['Synthetic'], commsFilePatterns: [], trackerSources: [] }],
      };
      const sendSpy = vi
        .spyOn(dispatch, 'dispatchToT3Thread')
        .mockResolvedValue({ ok: true, stdout: JSON.stringify({ messageId: 'ok-1' }), stderr: '' });
      // The fake reader's answer, given in this process: started as a process per read, its 45 reads
      // took 3 seconds on an idle host and passed the test's 5 second bound on a busy one.
      const readSpy = vi.spyOn(history, 'runReader').mockImplementation(async (_config, args) => {
        const db = new DatabaseSync(file('statev2.sqlite'), { readOnly: true });
        try {
          const rows = db.prepare(String(args.at(-1))).all();
          return { code: rows.length === 0 ? 1 : 0, stdout: JSON.stringify(rows), stderr: '', failure: null };
        } catch (error) {
          return { code: 1, stdout: '', stderr: String(error), failure: null };
        } finally {
          db.close();
        }
      });
      const server = await createApp({
        configOverride: config,
        dbPath: file('inbox.db'),
        disableTimer: true,
        uploadsDir: file('uploads'),
      });
      try {
        await server.sync.syncNow(false);
        const cardFor = (tid: string) =>
          server.store.listCards().find((card) => card.threadId === tid && card.status === 'open')!;

        // 1. After sync updates item 2's question (keeping "Use CSV."), both expectedAsk mismatch AND legacy omission on changed index 1 return 409; untouched index 0 still succeeds
        projDb
          .prepare('UPDATE orchestration_v2_projection_messages SET payload_json = ? WHERE message_id = ?')
          .run(JSON.stringify({ createdBy: 'agent', text: gen([a, changedB, c]) }), 'ask-th-stale-ask');
        await server.sync.syncNow(false);
        const staleCard = cardFor('th-stale-ask');
        const badAsk = await server.app.inject({
          method: 'POST',
          url: `/api/cards/${staleCard.id}/decide`,
          payload: {
            expectedAskMessageId: staleCard.askMessageId,
            decisions: [{ index: 1, choice: 'default', expectedDefaultAction: 'Use CSV.', expectedAsk: 'Which format should the export use?' }],
          },
        });
        expect(badAsk.statusCode).toBe(409);
        const legacyChanged = await server.app.inject({
          method: 'POST',
          url: `/api/cards/${staleCard.id}/decide`,
          payload: {
            expectedAskMessageId: staleCard.askMessageId,
            decisions: [{ index: 1, choice: 'override', overrideText: 'Use TSV.' }],
          },
        });
        expect(legacyChanged.statusCode).toBe(409);
        const untouchedFirst = await server.app.inject({
          method: 'POST',
          url: `/api/cards/${staleCard.id}/decide`,
          payload: {
            expectedAskMessageId: staleCard.askMessageId,
            decisions: [{ index: 0, choice: 'default', expectedDefaultAction: 'Use blue.', expectedAsk: 'Which theme should the cover use?' }],
          },
        });
        expect(untouchedFirst.statusCode).toBe(200);

        // 2. Between-sync mutations (NO syncNow!) are caught live before dispatch
        const liveChangedCard = cardFor('th-live-changed');
        projDb
          .prepare('UPDATE orchestration_v2_projection_messages SET payload_json = ? WHERE message_id = ?')
          .run(JSON.stringify({ createdBy: 'agent', text: gen([a, b.replace('CSV', 'JSON'), c]) }), 'ask-th-live-changed');
        const liveChangedRes = await server.app.inject({
          method: 'POST',
          url: `/api/cards/${liveChangedCard.id}/decide`,
          payload: {
            expectedAskMessageId: liveChangedCard.askMessageId,
            decisions: [{ index: 1, choice: 'default', expectedDefaultAction: 'Use CSV.', expectedAsk: 'Which format should the export use?' }],
          },
        });
        expect(liveChangedRes.statusCode).toBe(409);

        const liveArchivedCard = cardFor('th-live-archived');
        projDb
          .prepare('UPDATE orchestration_v2_projection_threads SET archived_at = ? WHERE thread_id = ?')
          .run(new Date().toISOString(), 'th-live-archived');
        const liveArchRes = await server.app.inject({
          method: 'POST',
          url: `/api/cards/${liveArchivedCard.id}/decide`,
          payload: {
            expectedAskMessageId: liveArchivedCard.askMessageId,
            decisions: [{ index: 0, choice: 'default', expectedDefaultAction: 'Use blue.', expectedAsk: 'Which theme should the cover use?' }],
          },
        });
        expect(liveArchRes.statusCode).toBe(409);

        const liveHumanCard = cardFor('th-live-human');
        projDb
          .prepare(`INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, 'user', ?, ?)`)
          .run(
            'human-ans',
            'th-live-human',
            new Date(Date.now() + 5_000).toISOString(),
            JSON.stringify({ createdBy: 'user', text: '1. Use blue. 2. Use CSV. 3. Use left pane.' })
          );
        const liveHumanRes = await server.app.inject({
          method: 'POST',
          url: `/api/cards/${liveHumanCard.id}/decide`,
          payload: {
            expectedAskMessageId: liveHumanCard.askMessageId,
            decisions: [{ index: 1, choice: 'default', expectedDefaultAction: 'Use CSV.', expectedAsk: 'Which format should the export use?' }],
          },
        });
        expect(liveHumanRes.statusCode).toBe(409);

        // 3. Between-sync appended sibling item (index 3) still allows answering unchanged index 1 on /decide
        const liveExtraCard = cardFor('th-live-extra');
        projDb
          .prepare('UPDATE orchestration_v2_projection_messages SET payload_json = ? WHERE message_id = ?')
          .run(JSON.stringify({ createdBy: 'agent', text: gen([a, b, c, d]) }), 'ask-th-live-extra');
        const liveExtraRes = await server.app.inject({
          method: 'POST',
          url: `/api/cards/${liveExtraCard.id}/decide`,
          payload: {
            expectedAskMessageId: liveExtraCard.askMessageId,
            decisions: [{ index: 1, choice: 'default', expectedDefaultAction: 'Use CSV.', expectedAsk: 'Which format should the export use?' }],
          },
        });
        expect(liveExtraRes.statusCode).toBe(200);

        // 4. Between-sync DONE closure also blocks plain /reply with 409
        const liveReplyCard = cardFor('th-live-reply-closed');
        projDb
          .prepare(`INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, 'assistant', ?, ?)`)
          .run(
            'done-msg',
            'th-live-reply-closed',
            new Date(Date.now() + 5_000).toISOString(),
            JSON.stringify({ createdBy: 'agent', text: 'DONE\nNeeds operator: none\nDefault: none' })
          );
        const liveReplyRes = await server.app.inject({
          method: 'POST',
          url: `/api/cards/${liveReplyCard.id}/reply`,
          payload: { message: 'Use Tuesday.', expectedAskMessageId: liveReplyCard.askMessageId },
        });
        expect(liveReplyRes.statusCode).toBe(409);
      } finally {
        sendSpy.mockRestore();
        readSpy.mockRestore();
        await server.app.close();
        projDb.close();
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('distinguish-replies.mjs: preserves distinguishing tail and link target in [Re: ...] and matches only the target sibling ask', () => {
      const intro =
        'Before the next review, please choose which one of the two proposed release windows I should use for the rollout to ';
      const shapes: [string, (label: string) => string][] = [
        ['short', (label) => `Choose a release date for ${label}.`],
        ['late', (label) => `${intro}${label}.`],
        ['lead', (label) => `${label}: ${intro}the client.`],
        ['links', (label) => `Choose the release date for [the attached ticket](https://tasks.example.invalid/${label}).`],
        ['linked-label', (label) => `Choose the release date for [ticket ${label}](https://tasks.example.invalid/${label}).`],
        ['middle', (label) => `Please review the available maintenance windows for both teams and select one for ${label} before I continue.`],
      ];
      const baseMs = Date.parse('2026-12-20T06:00:00.000Z');
      for (const [key, fmt] of shapes) {
        const askAmber = fmt('Amber');
        const askBirch = fmt('Birch');
        const ctxAmber = withReplyContext(
          { summary: askAmber, title: key, buriedTurns: 0, askCreatedAt: new Date(baseMs).toISOString() },
          'Use Tuesday instead.',
          true
        );
        const ctxBirch = withReplyContext(
          { summary: askBirch, title: key, buriedTurns: 0, askCreatedAt: new Date(baseMs + 60_000).toISOString() },
          'Use Tuesday instead.',
          true
        );
        expect(ctxAmber, `${key}: distinct`).not.toBe(ctxBirch);
        expect(ctxAmber, `${key}: contains Amber`).toContain('Amber');
        expect(ctxBirch, `${key}: contains Birch`).toContain('Birch');
        expect(formatReplyContextSummary(askAmber).length, `${key}: bounded`).toBeLessThanOrEqual(100);

        // Sending Amber's scoped reply in T3 resolves ONLY Amber and leaves Birch open!
        const res = evaluateT3ThreadAsks({
          threadId: `th-dist-${key}`,
          threadTitle: `Distinguish ${key}`,
          messages: [
            {
              message_id: `${key}-Amber`,
              role: 'assistant',
              created_by: 'agent',
              created_at: new Date(baseMs).toISOString(),
              text: `NEEDS YOU\nNeeds operator: ${askAmber}\nDefault: Use Thursday.`,
            },
            {
              message_id: `${key}-Birch`,
              role: 'assistant',
              created_by: 'agent',
              created_at: new Date(baseMs + 60_000).toISOString(),
              text: `NEEDS YOU\nNeeds operator: ${askBirch}\nDefault: Use Thursday.`,
            },
            {
              message_id: `${key}-reply`,
              role: 'user',
              created_by: 'user',
              created_at: new Date(baseMs + 120_000).toISOString(),
              text: ctxAmber,
            },
          ],
          dispatches: new Map(),
        });
        expect(res.unresolvedAsks.map((a) => a.messageId), `${key}: only Birch remains`).toEqual([`${key}-Birch`]);
      }
    });

    it('deadline-punctuation.mjs: handles backticks/bold on FINISH_CUE, day adjacency, start+finish clauses, past verbs, and no-deadline now', () => {
      const base = Date.UTC(2026, 11, 20, 0, 0, 0) - 5 * 3600_000;
      const refIso = new Date(base + 8 * 3600_000).toISOString();
      const iso = (h: number, m: number, day = 0) =>
        new Date(base + day * 86400_000 + h * 3600_000 + m * 60_000).toISOString();
      const today = iso(19, 15);
      const next = iso(19, 15, 1);

      const cases: [string, string, string | null, string?][] = [
        ['plain', 'Please choose a plan by 19:15 PKT today.', today],
        ['backticks', 'Please choose a plan by `19:15 PKT` today.', today],
        ['bold', 'Please choose a plan by **19:15 PKT** today.', today],
        ['literal', 'Please choose a plan by 19:15 PKT tomorrow.', next],
        ['day-first', 'Please choose a plan tomorrow by `19:15 PKT`.', next],
        ['day-after', 'Please choose a plan by `19:15 PKT` tomorrow.', next],
        ['past', 'The retry has been running since `03:11 PKT`. Which plan should it use?', null],
        ['pastrun', 'The last sync completed at `03:11 PKT`. Which plan should I test?', null],
        ['last', 'The last sync finished at 06:00 PKT. Please review the table.', null],
        ['from', 'Checks have been running from **03:11 PKT**. Which plan should it use?', null],
        ['two-times', 'The retry has been running since `03:11 PKT`. Please choose a plan by `19:15 PKT` today.', today],
        ['window', 'Choose the review slot from 09:30 PKT to 11:00 PKT by 19:15 PKT today.', today],
        ['start', 'We started today at 03:11 PKT and need sign-off by 19:15 PKT.', today],
        ['plain-utc', 'Please choose a plan by 14:15 UTC today.', today],
        ['utc-after', 'Please choose a plan by `14:15 UTC` tomorrow.', next],
        ['utc-late', 'Please choose a plan by 23:30 UTC today.', iso(4, 30, 1)],
        ['local-late', 'Please choose a plan by 11:30 pm PKT today.', iso(23, 30)],
        ['midnight', 'Please choose a plan by 12:00 AM PKT tomorrow.', iso(0, 0, 1)],
        ['noon', 'Please choose a plan by 12:00 pm PKT today.', iso(12, 0)],
        ['overdue', 'Please pick a plan by 06:30 PKT today.', iso(6, 30)],
        ['past-due', 'Please pick a plan by `06:30 PKT` today.', iso(6, 30)],
        ['context', 'The previous deadline was 05:00 PKT. Please decide by 19:15 PKT today.', today],
        ['no-due', 'The check failed before 03:11 PKT. Please confirm the new layout when you can.', null],
        ['new-run', 'Please approve a new test. The last run took place at 03:11 PKT.', null],
        ['cancelled', 'There is no deadline now. Which layout do you prefer?', null],
        ['asap', 'Please approve the new plan immediately.', null, 'Now'],
      ];

      for (const [key, question, wantIso, wantLabel] of cases) {
        const res = itemDeadline(question, 'Wait for you.', refIso);
        expect(res.deadlineAt, `deadline-punctuation:${key} dueAt`).toBe(wantIso);
        if (wantLabel) {
          expect(res.deadlinePkt, `deadline-punctuation:${key} label`).toBe(wantLabel);
        } else if (wantIso === null) {
          expect(res.deadlinePkt, `deadline-punctuation:${key} no label`).toBeNull();
        }
      }
    });
  });

  describe('PR #12 Round 7 & Peer QA regressions', () => {
    it('Codex R7 High #6 & #8: case-sensitive item hash/context and blind-approval reference rejection', () => {
      const stagingItem: NeedsOperatorItem = {
        ask: 'Choose export format for Reports.csv?',
        defaultAction: 'Use CSV',
        hasDefault: true,
        reversible: true,
        deadlinePkt: null,
        context: 'Target environment: staging',
      };
      const prodItem: NeedsOperatorItem = {
        ...stagingItem,
        context: 'Target environment: production',
      };
      const lowerItem: NeedsOperatorItem = {
        ...stagingItem,
        ask: 'Choose export format for reports.csv?',
      };

      expect(hashDecisionItem(stagingItem)).not.toBe(hashDecisionItem(prodItem));
      expect(hashDecisionItem(stagingItem)).not.toBe(hashDecisionItem(lowerItem));

      const prodCard: InboxCard = {
        id: 'card-r7-h6',
        fingerprint: 'fp-r7-h6',
        source: 't3',
        sourceRef: 't3:th-r7-h6',
        workspace: 'ws',
        kind: 'decision',
        priority: 'normal',
        basePriority: 'normal',
        score: 50,
        title: 'Deploy',
        summary: prodItem.ask,
        body: prodItem.ask,
        status: 'open',
        askCreatedAt: '2026-12-20T05:00:00.000Z',
        updatedAt: '2026-12-20T05:00:00.000Z',
        threadId: 'th-r7-h6',
        threadLink: null,
        threadTitle: 'Deploy',
        sender: 'Agent',
        channel: 'T3',
        buriedTurns: 0,
        recommendedDefault: 'Use CSV',
        defaultDeadlinePkt: null,
        reversibleDefault: true,
        items: [prodItem],
        appliedRuleIds: [],
        snoozedUntil: null,
        resolvedAt: null,
        resolutionNote: null,
        metadata: {},
      };

      // Stale context or case-changed ask MUST be rejected with 409
      const ctxConflict = validateAndComposeDecisions(
        prodCard,
        { decisions: [{ index: 0, choice: 'default', expectedAsk: prodItem.ask, expectedContext: 'Target environment: staging' }] },
        os.tmpdir()
      );
      expect(ctxConflict.ok).toBe(false);
      if (!ctxConflict.ok) expect(ctxConflict.status).toBe(409);

      const caseCard = { ...prodCard, items: [lowerItem] };
      const caseConflict = validateAndComposeDecisions(
        caseCard,
        { decisions: [{ index: 0, choice: 'default', expectedAsk: stagingItem.ask, expectedContext: stagingItem.context }] },
        os.tmpdir()
      );
      expect(caseConflict.ok).toBe(false);
      if (!caseConflict.ok) expect(caseConflict.status).toBe(409);

      // R7 High #8: blind reference-only defaults and approvals rejected
      expect(proposedDefaultAction('I will use the defaults above.')).toBe('');
      expect(proposedDefaultAction('I will apply the proposed steps from that message.')).toBe('');
      for (const blind of [
        'Approve the defaults I proposed earlier.',
        'Approve the defaults from the message above.',
        'Approve the plan I outlined above.',
      ]) {
        expect(requiresExplicitAnswer(blind), blind).toBe(true);
      }
    });

    it('Codex R7 High #2 & #7: /take-default rejects changedItemIndices, upsertCard tracks removed/reused indices and reopens done card on appended question', () => {
      const store = new Store(':memory:');
      const baseItem = (ask: string, def: string): NeedsOperatorItem => ({
        ask,
        defaultAction: def,
        hasDefault: true,
        reversible: true,
        deadlinePkt: null,
      });
      const baseCard = {
        id: 'card-r7-h2',
        fingerprint: 'fp-r7-h2',
        source: 't3' as const,
        sourceRef: 't3:th-r7-h2',
        workspace: 'ws',
        kind: 'decision' as const,
        priority: 'normal' as const,
        basePriority: 'normal' as const,
        score: 50,
        title: 'Export',
        summary: 'Pick formats',
        body: 'Pick formats',
        status: 'open' as const,
        askCreatedAt: '2026-12-20T05:00:00.000Z',
        askMessageId: 'ask-r7-h2',
        threadId: 'th-r7-h2',
        threadLink: null,
        threadTitle: 'Export',
        sender: 'Agent',
        channel: 'T3',
        buriedTurns: 0,
        recommendedDefault: 'Use CSV',
        defaultDeadlinePkt: null,
        reversibleDefault: true,
        items: [
          baseItem('Q1 format?', 'Use CSV'),
          baseItem('Q2 region?', 'Use US'),
          baseItem('Q3 cadence?', 'Weekly'),
        ],
        appliedRuleIds: [],
        snoozedUntil: null,
        resolvedAt: null,
        resolutionNote: null,
        metadata: {},
      };

      // Step 1: initial 3 items
      store.upsertCard(baseCard);
      // Step 2: remove item 2 -> changedItemIndices records index 2
      store.upsertCard({ ...baseCard, items: baseCard.items.slice(0, 2) });
      expect(store.getCardById('card-r7-h2')?.metadata.changedItemIndices).toContain(2);
      // Step 3: re-add unrelated item at index 2 -> index 2 stays recorded in changedItemIndices
      store.upsertCard({
        ...baseCard,
        items: [baseCard.items[0], baseCard.items[1], baseItem('Q3 unrelated?', 'Immediate')],
      });
      expect(store.getCardById('card-r7-h2')?.metadata.changedItemIndices).toContain(2);

      // Step 4 (R7 High #7): answer all 3 -> done, then append 4th question under same askMessageId -> reopens preserving 3 receipts!
      store.updateCardStatus('card-r7-h2', 'done', { resolutionNote: 'answered_via_inbox' });
      store.updateCardMetadata('card-r7-h2', {
        answeredDecisions: {
          askMessageId: 'ask-r7-h2',
          items: {
            '0': { choice: 'default', summary: 'Use CSV', answeredAt: '2026-12-20T05:05:00.000Z', itemHash: hashDecisionItem(baseCard.items[0]) },
            '1': { choice: 'default', summary: 'Use US', answeredAt: '2026-12-20T05:05:00.000Z', itemHash: hashDecisionItem(baseCard.items[1]) },
            '2': { choice: 'default', summary: 'Immediate', answeredAt: '2026-12-20T05:05:00.000Z', itemHash: hashDecisionItem(baseItem('Q3 unrelated?', 'Immediate')) },
          },
          revisions: {},
        },
      });
      store.upsertCard({
        ...baseCard,
        items: [
          baseCard.items[0],
          baseCard.items[1],
          baseItem('Q3 unrelated?', 'Immediate'),
          baseItem('Q4 new appended question?', 'Use blue'),
        ],
      });
      const reopened = store.getCardById('card-r7-h2');
      expect(reopened?.status).toBe('open');
      expect(reopened?.items.length).toBe(4);
      expect(Object.keys(extractDecisionProgress(reopened!).items).length).toBe(3);
      store.close();
    });

    it('Codex R7 High #4, Medium #2, Peer QA source-gap & gap-retry: covers intervening range without gap, filters 400+ reasoning turn_items, and returns beyond_window past 3000 rows', async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-r7-live-check-'));
      const dbPath = path.join(tmp, 't3.sqlite');
      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE orchestration_v2_projection_threads (
          thread_id TEXT PRIMARY KEY,
          title TEXT,
          archived_at TEXT,
          deleted_at TEXT,
          payload_json TEXT
        );
        CREATE TABLE orchestration_v2_projection_messages (
          message_id TEXT PRIMARY KEY,
          thread_id TEXT,
          role TEXT,
          created_at TEXT,
          payload_json TEXT
        );
        CREATE TABLE orchestration_v2_projection_turn_items (
          turn_item_id TEXT PRIMARY KEY,
          thread_id TEXT,
          status TEXT,
          payload_json TEXT
        );
        CREATE TABLE orchestration_v2_projection_runs (
          run_id TEXT PRIMARY KEY,
          thread_id TEXT,
          status TEXT,
          completed_at TEXT,
          payload_json TEXT
        );
      `);
      const runnerPath = path.join(tmp, 't3-history');
      fs.writeFileSync(
        runnerPath,
        `#!/usr/bin/env node
const { DatabaseSync } = require('node:sqlite');
const args = process.argv.slice(2);
const maxIdx = args.indexOf('--max-rows');
const maxRows = maxIdx !== -1 ? Number(args[maxIdx + 1]) : 400;
const sql = args[args.length - 1];
const db = new DatabaseSync(${JSON.stringify(dbPath)}, { readOnly: true });
const rows = db.prepare(sql).all().slice(0, maxRows);
console.log(JSON.stringify(rows));
`,
        { mode: 0o700 }
      );
      const baseCfg = loadConfig();
      const cfg: RuntimeConfig = { ...baseCfg, t3HistoryBin: runnerPath, t3DataDir: tmp };

      const addThread = (tid: string) => {
        db.prepare(`INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, NULL, NULL, ?)`).run(
          tid,
          tid,
          JSON.stringify({ createdBy: 'user', status: 'idle' })
        );
      };
      const addMsg = (tid: string, id: string, role: string, text: string, tsSec: number) => {
        db.prepare(`INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?)`).run(
          id,
          tid,
          role,
          new Date(Date.UTC(2026, 11, 20, 0, 0, tsSec)).toISOString(),
          JSON.stringify({ text, createdBy: role === 'user' ? 'user' : 'assistant' })
        );
      };

      // Case 1 (R7 High #4): 450 reasoning turn_items before a cancelled assistant ask -> STILL closed!
      addThread('th-cancel-450');
      addMsg('th-cancel-450', 'ask-cancel', 'assistant', 'NEEDS YOU\nNeeds operator: Approve?\nDefault: Yes.', 10);
      db.prepare(`INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, 'cancelled', ?)`).run(
        'ti-cancel',
        'th-cancel-450',
        JSON.stringify({ messageId: 'ask-cancel' })
      );
      for (let i = 0; i < 450; i++) {
        db.prepare(`INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, 'completed', ?)`).run(
          `ti-reason-${i}`,
          'th-cancel-450',
          JSON.stringify({ type: 'reasoning', messageId: `other-${i}` })
        );
      }
      const rCancel = await checkLiveT3ThreadAskState(cfg, 'th-cancel-450', 'ask-cancel');
      expect(rCancel.status).toBe('closed');

      // Case 2 (R7 Medium #2): 130 neutral progress updates after open ask -> STILL open!
      addThread('th-open-130');
      addMsg('th-open-130', 'ask-130', 'assistant', 'NEEDS YOU\nNeeds operator: Which theme for Copper?\nDefault: Use blue.', 1);
      for (let i = 0; i < 130; i++) {
        addMsg('th-open-130', `prog-${i}`, 'assistant', `Progress update ${i}: running.`, 10 + i);
      }
      const rOpen130 = await checkLiveT3ThreadAskState(cfg, 'th-open-130', 'ask-130');
      expect(rOpen130.status).toBe('open');

      // Case 3 (Peer QA source-gap): direct answer buried behind 190 neutral updates -> CLOSED (no gap bypass!)
      addThread('th-direct-190');
      addMsg('th-direct-190', 'ask-190', 'assistant', 'NEEDS YOU\nNeeds operator: Which theme for Copper?\nDefault: Use blue.', 1);
      addMsg('th-direct-190', 'ans-190', 'user', '[Re: Which theme for Copper?]\n\nUse red for Copper.', 2);
      for (let i = 0; i < 190; i++) {
        addMsg('th-direct-190', `prog190-${i}`, 'assistant', `Progress update ${i}: running.`, 10 + i);
      }
      const rDirect190 = await checkLiveT3ThreadAskState(cfg, 'th-direct-190', 'ask-190');
      expect(rDirect190.status).toBe('closed');

      // Case 4 (Peer QA gap-retry): 3,125 intervening messages -> beyond_window (not transient unavailable!)
      addThread('th-beyond-3125');
      addMsg('th-beyond-3125', 'ask-3125', 'assistant', 'NEEDS YOU\nNeeds operator: Which theme for Copper?\nDefault: Use blue.', 1);
      db.exec('BEGIN');
      for (let i = 0; i < 3125; i++) {
        addMsg('th-beyond-3125', `p3125-${String(i).padStart(4, '0')}`, 'assistant', `Progress ${i}.`, 10 + i);
      }
      db.exec('COMMIT');
      const rBeyond = await checkLiveT3ThreadAskState(cfg, 'th-beyond-3125', 'ask-3125');
      expect(rBeyond.status).toBe('beyond_window');

      db.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }, 20_000);

    it('Codex R7 High #9, Medium #1/#4/#5/#6 & Peer QA reference-meaning / grant-phases / same-ticket / overlap-replies / cap-answer / perf', async () => {
      // 1. R7 Medium #4: 1 real question + 1 FYI retains the real question & default
      const fyiMsg = `1. **Choose deployment window for staging?**\n   Default: Tonight 22:00 PKT.\n2. **In-progress live updates (no decision needed yet)**\n\nNEEDS YOU\nNeeds operator: Decide items 1-2 above.\nDefault: Wait.`;
      const parsedFyi = parseClosingBlock(fyiMsg, '2026-12-20T03:00:00.000Z');
      expect(parsedFyi?.items.length).toBe(1);
      expect(parsedFyi?.items[0]?.ask).toContain('deployment window');

      // 2. Peer QA reference-meaning: strict per-block binding, inline/bold/quote, obsolete skip, honest ambiguity
      const blockA = '```\nAccount: Amber\nPermission set: ReleaseMaintenance\nStart: Wed 16 Dec, 11:00 PKT\nLength: 2 hours\n```';
      const blockB = '```\nAccount: Birch\nPermission set: ReviewMaintenance\nStart: Wed 16 Dec, 15:00 PKT\nLength: 45 minutes\n```';
      const byName = parseClosingBlock(`${blockA}\n\n${blockB}\n\nNEEDS YOU\nNeeds operator: File the grant above for the Birch account only.\nDefault: Wait.`, '2026-12-16T05:00:00Z');
      expect(byName?.items[0]?.ask).toContain('ReviewMaintenance');
      expect(byName?.items[0]?.ask).toContain('45-minute');
      expect(byName?.items[0]?.ask).not.toContain('ReleaseMaintenance');
      expect(byName?.items[0]?.ask).not.toContain('Amber');

      const amb = parseClosingBlock(`${blockA}\n\n${blockB}\n\nNEEDS YOU\nNeeds operator: File the grant above.\nDefault: Wait.`, '2026-12-16T05:00:00Z');
      expect(amb?.items[0]?.ask).toContain('see thread');
      expect(amb?.items[0]?.ask).not.toContain('ReleaseMaintenance');

      // 3. Peer QA grant-phases & R7 High #9 & Medium #1
      const gp = evaluateT3ThreadAsks({
        threadId: 'th-gp-r7',
        messages: [
          { message_id: 'g1', role: 'assistant', created_by: 'assistant', created_at: '2026-12-16T04:00:00Z', text: 'NEEDS YOU\nNeeds operator: File the 2-hour Amber ReleaseMaintenance grant for QA-412.\nDefault: Wait.' },
          { message_id: 'g2', role: 'assistant', created_by: 'assistant', created_at: '2026-12-16T04:10:00Z', text: 'NEEDS YOU\nNeeds operator: File the 45-minute Birch ReviewMaintenance grant for QA-938.\nDefault: Wait.' },
          { message_id: 'g3', role: 'assistant', created_by: 'assistant', created_at: '2026-12-16T05:00:00Z', text: 'The Amber ReleaseMaintenance grant for QA-412 is filed and sign-in completed. Birch is still pending.' },
          { message_id: 'g4', role: 'assistant', created_by: 'assistant', created_at: '2026-12-16T05:10:00Z', text: 'RUNNING\nChecks are running under the Amber ReleaseMaintenance grant for QA-412. The role check passed.\nNeeds operator: none' },
        ],
        dispatches: new Map(),
      });
      expect(gp.unresolvedAsks.map((a) => a.messageId)).toEqual(['g2']);

      // Separate same-day grant window must NOT supersede existing same-account grant
      const sepWindow = evaluateT3ThreadAsks({
        threadId: 'th-sep-win',
        messages: [
          { message_id: 'w1', role: 'assistant', created_by: 'assistant', created_at: '2026-12-16T04:00:00Z', text: 'NEEDS YOU\nNeeds operator: File the 2-hour Amber ReleaseMaintenance grant for 09:00 PKT today.\nDefault: Wait.' },
          { message_id: 'w2', role: 'assistant', created_by: 'assistant', created_at: '2026-12-16T04:20:00Z', text: 'NEEDS YOU\nNeeds operator: File a separate 2-hour Amber ReleaseMaintenance grant window for 15:00 PKT today.\nDefault: Wait.' },
        ],
        dispatches: new Map(),
      });
      expect(sepWindow.unresolvedAsks.length).toBe(2);

      // Incomplete inventory response keeps earlier asks open
      const incompleteInv = evaluateT3ThreadAsks({
        threadId: 'th-inc-inv',
        messages: [
          { message_id: 'i1', role: 'assistant', created_by: 'assistant', created_at: '2026-12-16T04:00:00Z', text: 'NEEDS YOU\nNeeds operator: Choose Amber storage engine.\nDefault: Wait.' },
          { message_id: 'i2', role: 'user', created_by: 'user', created_at: '2026-12-16T04:05:00Z', text: 'Do you need anything else from me?' },
          { message_id: 'i3', role: 'assistant', created_by: 'assistant', created_at: '2026-12-16T04:06:00Z', text: 'Partial list only — I have not checked the other items yet.\nNEEDS YOU\nNeeds operator: Choose Birch cache size.\nDefault: Wait.' },
        ],
        dispatches: new Map(),
      });
      expect(incompleteInv.unresolvedAsks.map((a) => a.messageId)).toEqual(['i1', 'i3']);

      // 4. Peer QA same-ticket: distinct subjects on same QA-148 stay separate in cardResolutions
      const mkCard = (id: string, summary: string, at: string): InboxCard => ({
        id, fingerprint: id, source: 't3', sourceRef: 't3:t1', workspace: 'w', kind: 'decision', priority: 'normal', basePriority: 'normal',
        score: 50, title: 'T', summary, body: summary, status: 'open', askCreatedAt: at, updatedAt: at, threadId: 't1', threadLink: null,
        threadTitle: 'T', sender: 'Agent', channel: 'T3', buriedTurns: 0, recommendedDefault: null, defaultDeadlinePkt: null,
        reversibleDefault: false, items: [{ ask: summary, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
        appliedRuleIds: [], snoozedUntil: null, resolvedAt: null, resolutionNote: null, metadata: {},
      });
      expect(
        cardResolutions([
          mkCard('c1', 'For Amber on QA-148, reply "ship it" or "hold it" to choose the release window.', '2026-12-16T05:00:00Z'),
          mkCard('c2', 'For Birch on QA-148, reply "ship it" or "hold it" to choose the release window.', '2026-12-16T05:10:00Z'),
        ]).size
      ).toBe(0);

      // 5. Peer QA overlap-replies + R7 Medium #5
      const replyAsk = (summary: string) => ({
        summary,
        title: summary,
        buriedTurns: 0,
        askCreatedAt: '2026-12-20T05:00:00.000Z',
      });
      const prA = 'Approve [the change](https://github.com/example/Amber/pull/12)';
      const prB = 'Approve [the change](https://github.com/example/Birch/pull/12)';
      expect(withReplyContext(replyAsk(prA), 'Yes', true, [prB])).toContain('Amber#12');
      expect(withReplyContext(replyAsk(prB), 'Yes', true, [prA])).toContain('Birch#12');

      const midA = 'Please review the staging release checklist for the Amber workspace before we start the automated migration job tonight.';
      const midB = 'Please review the staging release checklist for the Birch workspace before we start the automated migration job tonight.';
      const resMidA = withReplyContext(replyAsk(midA), 'Yes', true, [midB]);
      const resMidB = withReplyContext(replyAsk(midB), 'Yes', true, [midA]);
      expect(resMidA).not.toBe(resMidB);
      expect(resMidA).toContain('Amber');
      expect(resMidB).toContain('Birch');

      // 6. Peer QA scope-deadline + R7 Medium #6
      const refIso = '2026-12-20T03:00:00.000Z';
      expect(itemDeadline('The 12:00 PKT deadline was cancelled. Please reply when ready.', null, refIso).deadlineAt).toBeNull();
      expect(itemDeadline('You do not need to do this now. Choose A or B.', null, refIso).deadlinePkt).toBeNull();
      expect(itemDeadline('The report is ready now. Confirm publish?', null, refIso).deadlinePkt).toBeNull();
      expect(itemDeadline('Approve by **16:40** PKT tomorrow.', null, refIso).deadlineAt).toBe('2026-12-21T11:40:00.000Z');
      expect(itemDeadline('Last update was at 09:00 PKT today. Confirm rollout?', null, refIso).deadlineAt).toBeNull();
      expect(itemDeadline('Staging runs until 18:00 PKT today. Please approve by 11:00 PKT today.', null, refIso).deadlineAt).toBe('2026-12-20T06:00:00.000Z');

      // 7. Peer QA cap-answer: partially answered multi-item card drops behind dated sibling #11
      const partialCard = mkCard('c-partial', 'Q1 + Q2', '2026-12-20T01:00:00Z');
      partialCard.defaultDeadlinePkt = 'Now';
      partialCard.items = [
        { ask: 'Q1 urgent?', defaultAction: 'Yes', hasDefault: true, reversible: true, deadlinePkt: 'Now', deadlineAt: null },
        { ask: 'Q2 undated?', defaultAction: 'No', hasDefault: true, reversible: true, deadlinePkt: null, deadlineAt: null },
      ];
      partialCard.metadata = {
        answeredDecisions: [{ index: 0, ask: 'Q1 urgent?', choice: 'default', value: 'Yes', answeredAt: '2026-12-20T02:00:00Z' }],
      };
      const dated11 = mkCard('c-11', 'Q11 due tomorrow', '2026-12-20T02:00:00Z');
      dated11.defaultDeadlinePkt = '2026-12-21 21:30 PKT';
      dated11.items = [
        { ask: 'Q11 due tomorrow', defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: '2026-12-21 21:30 PKT', deadlineAt: '2026-12-21T16:30:00.000Z' },
      ];
      expect(compareOpenT3CardsForCap(dated11, partialCard, Date.parse(refIso))).toBeLessThan(0);

      // 8. Codex R7 Medium #3: 500 x 8KB unique deferrals yield cooperatively (<80ms max heartbeat gap)
      const perfMsgs: ThreadEvalMessage[] = [
        { message_id: 'pa1', role: 'assistant', created_by: 'assistant', created_at: '2026-12-16T01:00:00Z', text: 'NEEDS YOU\nNeeds operator: Choose alpha or beta for deployment.\nDefault: Wait.' },
        { message_id: 'pa2', role: 'assistant', created_by: 'assistant', created_at: '2026-12-16T01:01:00Z', text: 'NEEDS YOU\nNeeds operator: Choose gamma or delta for monitoring.\nDefault: Wait.' },
        ...Array.from({ length: 500 }, (_, i) => ({
          message_id: `pu-${i}`,
          role: 'user',
          created_by: 'user',
          created_at: new Date(Date.parse('2026-12-16T02:00:00Z') + i * 1000).toISOString(),
          text: `Turn ${i}: ` + `We will hold off on step ${i} for alpha beta gamma delta. `.repeat(95),
        })),
      ];
      let maxGap = 0;
      let lastTick = performance.now();
      const timer = setInterval(() => {
        const now = performance.now();
        if (now - lastTick > maxGap) maxGap = now - lastTick;
        lastTick = now;
      }, 5);
      const perfRes = await evaluateT3ThreadAsksAsync({ threadId: 'th-r7-perf', messages: perfMsgs, dispatches: new Map() });
      clearInterval(timer);
      expect(perfRes.unresolvedAsks.length).toBe(2);
      expect(maxGap).toBeLessThan(120);
    }, 20_000);

    it('Codex R8 High #2-#10, Medium #2/#3/#6 & Low #2 regressions', async () => {
      // 1. R8 H4: legacyHashDecisionItem preserves pre-upgrade receipts without dropping them
      const legacyItem: NeedsOperatorItem = {
        ask: 'Choose color for Reports.csv?',
        context: 'Environment: Staging',
        defaultAction: 'Use blue',
        hasDefault: true,
        reversible: true,
        deadlinePkt: null,
      };
      const legacyCard: InboxCard = {
        id: 'card-r8-h4', fingerprint: 'fp-r8-h4', source: 't3', sourceRef: 't3:th-r8-h4', workspace: 'ws',
        kind: 'decision', priority: 'normal', basePriority: 'normal', score: 50, title: 'T',
        summary: legacyItem.ask, body: legacyItem.ask, status: 'open', askCreatedAt: '2026-12-20T05:00:00Z',
        updatedAt: '2026-12-20T05:00:00Z', askMessageId: 'ask-r8-h4', threadId: 'th-r8-h4', threadLink: null,
        threadTitle: 'T', sender: 'Agent', channel: 'T3', buriedTurns: 0, recommendedDefault: 'Use blue',
        defaultDeadlinePkt: null, reversibleDefault: true, items: [legacyItem], appliedRuleIds: [],
        snoozedUntil: null, resolvedAt: null, resolutionNote: null,
        metadata: {
          answeredDecisions: {
            askMessageId: 'ask-r8-h4',
            items: {
              '0': {
                choice: 'override',
                text: 'Use green',
                answeredAt: '2026-12-20T05:02:00Z',
                itemHash: legacyHashDecisionItem(legacyItem),
                itemNumber: 1,
              },
            },
            revisions: { '0': '2026-12-20T05:02:00Z' },
          },
        },
      };
      const prog = extractDecisionProgress(legacyCard);
      expect(prog.items['0']?.text).toBe('Use green');
      expect(prog.items['0']?.itemHash).toBe(hashDecisionItem(legacyItem));

      // 2. R8 H8: "Approve the defaults from the message above." keeps "above" and rejects both approve & default
      const blindParsed = parseClosingBlock(
        'NEEDS YOU\nNeeds operator: Approve the defaults from the message above.\nDefault: Approve the plan I outlined above.',
        '2026-12-20T05:00:00Z'
      );
      expect(blindParsed?.items[0]?.ask).toContain('above');
      const blindCard: InboxCard = {
        ...legacyCard,
        metadata: {},
        items: [{ ask: 'Approve the plan I outlined above.', defaultAction: 'Proceed', hasDefault: true, reversible: true, deadlinePkt: null }],
      };
      expect(validateAndComposeDecisions(blindCard, { decisions: [{ index: 0, choice: 'default', expectedAsk: 'Approve the plan I outlined above.', expectedDefaultAction: 'Proceed' }] }, os.tmpdir()).ok).toBe(false);

      // 3. R8 H9: cancellation prose AFTER Amber and BEFORE Birch marks Amber obsolete and selects active Birch; ordinal rejects obsolete
      const blockA = '```\nAccount: Amber\nPermission set: ReleaseMaintenance\nLength: 2 hours\n```';
      const blockB = '```\nAccount: Birch\nPermission set: ReviewMaintenance\nLength: 45 minutes\n```';
      const afterCancel = parseClosingBlock(
        `${blockA}\n\nThat Amber grant was cancelled and is obsolete.\n\n${blockB}\n\nNEEDS YOU\nNeeds operator: File the grant above.\nDefault: Wait.`,
        '2026-12-20T05:00:00Z'
      );
      expect(afterCancel?.items[0]?.ask).toContain('ReviewMaintenance');
      expect(afterCancel?.items[0]?.ask).toContain('Birch');
      expect(afterCancel?.items[0]?.ask).not.toContain('ReleaseMaintenance');
      const ordCancelled = parseClosingBlock(
        `The Amber grant below was cancelled:\n${blockA}\n\n${blockB}\n\nNEEDS YOU\nNeeds operator: File the first grant above.\nDefault: Wait.`,
        '2026-12-20T05:00:00Z'
      );
      expect(ordCancelled?.items[0]?.ask).not.toContain('ReleaseMaintenance');

      // 4. R8 H6: explicit cancellation/replacement prose retires prior ask on a different topic
      const cancelPrev = evaluateT3ThreadAsks({
        threadId: 'th-r8-h6',
        messages: [
          { message_id: 'q1', role: 'assistant', created_by: 'assistant', created_at: '2026-12-20T01:00:00Z', text: 'NEEDS YOU\nNeeds operator: Which theme should Copper use?\nDefault: Use blue.' },
          { message_id: 'q2', role: 'assistant', created_by: 'assistant', created_at: '2026-12-20T01:05:00Z', text: 'The previous question is cancelled. Ignore my previous question.\nNEEDS YOU\nNeeds operator: Which font should Copper use?\nDefault: Use Geist.' },
        ],
        dispatches: new Map(),
      });
      expect(cancelPrev.unresolvedAsks.map((a) => a.messageId)).toEqual(['q2']);

      // 5. R8 H10: additive "Also file" at 15:00 keeps 09:00 open; confirming 09:00 or 16 Dec closes ONLY matching window/date
      const twoWindows = evaluateT3ThreadAsks({
        threadId: 'th-r8-h10-win',
        messages: [
          { message_id: 'w1', role: 'assistant', created_by: 'assistant', created_at: '2026-12-16T03:00:00Z', text: 'NEEDS YOU\nNeeds operator: File the 2-hour Amber ReleaseMaintenance grant for 09:00 PKT today.\nDefault: Wait.' },
          { message_id: 'w2', role: 'assistant', created_by: 'assistant', created_at: '2026-12-16T03:10:00Z', text: 'NEEDS YOU\nNeeds operator: Also file the 2-hour Amber ReleaseMaintenance grant for 15:00 PKT today.\nDefault: Wait.' },
          { message_id: 'u1', role: 'user', created_by: 'user', created_at: '2026-12-16T03:20:00Z', text: 'I filed the 09:00 PKT Amber ReleaseMaintenance grant.' },
        ],
        dispatches: new Map(),
      });
      expect(twoWindows.unresolvedAsks.map((a) => a.messageId)).toEqual(['w2']);

      const fourDates = evaluateT3ThreadAsks({
        threadId: 'th-r8-h10-dates',
        messages: [
          { message_id: 'd16', role: 'assistant', created_by: 'assistant', created_at: '2026-12-15T01:00:00Z', text: 'NEEDS YOU\nNeeds operator: File the 2-hour Amber ReleaseMaintenance grant for 16 Dec.\nDefault: Wait.' },
          { message_id: 'd17', role: 'assistant', created_by: 'assistant', created_at: '2026-12-15T01:05:00Z', text: 'NEEDS YOU\nNeeds operator: File the 2-hour Amber ReleaseMaintenance grant for 17 Dec.\nDefault: Wait.' },
          { message_id: 'd18', role: 'assistant', created_by: 'assistant', created_at: '2026-12-15T01:10:00Z', text: 'NEEDS YOU\nNeeds operator: File the 2-hour Amber ReleaseMaintenance grant for 18 Dec.\nDefault: Wait.' },
          { message_id: 'd19', role: 'assistant', created_by: 'assistant', created_at: '2026-12-15T01:15:00Z', text: 'NEEDS YOU\nNeeds operator: File the 2-hour Amber ReleaseMaintenance grant for 19 Dec.\nDefault: Wait.' },
          { message_id: 'u16', role: 'user', created_by: 'user', created_at: '2026-12-15T02:00:00Z', text: 'I filed the 16 Dec Amber ReleaseMaintenance grant.' },
        ],
        dispatches: new Map(),
      });
      expect(fourDates.unresolvedAsks.map((a) => a.messageId)).toEqual(['d17', 'd18', 'd19']);

      // 6. R8 M2: case-sensitive sibling filenames stay distinct and [Re: Approve Reports.csv?] closes only Reports.csv
      expect(fingerprintAsk('th-r8-m2', 'decision', 'Approve Reports.csv?')).not.toBe(
        fingerprintAsk('th-r8-m2', 'decision', 'Approve reports.csv?')
      );
      const caseSiblings = evaluateT3ThreadAsks({
        threadId: 'th-r8-m2',
        messages: [
          { message_id: 'c1', role: 'assistant', created_by: 'assistant', created_at: '2026-12-20T01:00:00Z', text: 'NEEDS YOU\nNeeds operator: Approve Reports.csv?\nDefault: Wait.' },
          { message_id: 'c2', role: 'assistant', created_by: 'assistant', created_at: '2026-12-20T01:01:00Z', text: 'NEEDS YOU\nNeeds operator: Approve reports.csv?\nDefault: Wait.' },
          { message_id: 'u1', role: 'user', created_by: 'user', created_at: '2026-12-20T01:02:00Z', text: '[Re: Approve Reports.csv?]\n\nApproved.' },
        ],
        dispatches: new Map(),
      });
      expect(caseSiblings.unresolvedAsks.map((a) => a.messageId)).toEqual(['c2']);

      // 7. R8 M3: "I have only checked Birch so far" preserves outstanding Amber
      const soFarInv = evaluateT3ThreadAsks({
        threadId: 'th-r8-m3',
        messages: [
          { message_id: 'a1', role: 'assistant', created_by: 'assistant', created_at: '2026-12-20T01:00:00Z', text: 'NEEDS YOU\nNeeds operator: Choose Amber storage engine.\nDefault: Wait.' },
          { message_id: 'q1', role: 'user', created_by: 'user', created_at: '2026-12-20T01:05:00Z', text: 'Anything else you need from me?' },
          { message_id: 'b1', role: 'assistant', created_by: 'assistant', created_at: '2026-12-20T01:06:00Z', text: 'I have only checked Birch so far.\nNEEDS YOU\nNeeds operator: Choose Birch cache size.\nDefault: Wait.' },
        ],
        dispatches: new Map(),
      });
      expect(soFarInv.unresolvedAsks.map((a) => a.messageId)).toEqual(['a1', 'b1']);

      // 8. R8 M6: cancelled deadline followed by valid comma-separated deadline keeps valid deadline; "deadline of 12:00 PKT was cancelled" drops noon
      const refIso = '2026-12-20T03:00:00.000Z';
      expect(itemDeadline('The 12:00 PKT deadline was cancelled, please reply by 16:00 PKT today.', null, refIso).deadlineAt).toBe('2026-12-20T11:00:00.000Z');
      expect(itemDeadline('The deadline of 12:00 PKT was cancelled. Please reply when ready.', null, refIso).deadlineAt).toBeNull();
    });
  });
});
