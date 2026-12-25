import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as dispatch from '../actions/t3-dispatch.js';
import {
  extractStartedThreadId,
  parseStartedThreadOutput,
  startT3Thread,
} from '../actions/t3-dispatch.js';
import {
  evaluateT3ThreadAsks,
  isGeneralFollowUp,
  type ThreadEvalMessage,
} from '../collectors/t3.js';
import { loadConfig } from '../config.js';
import { Store } from '../db.js';
import { createApp } from '../index.js';
import { cardResolutions } from '../services/card-dedup.js';
import type { PushService } from '../services/push.js';
import type { VoiceService } from '../services/voice.js';
import { SyncEngine } from '../sync.js';
import type { InboxCard, RuntimeConfig } from '../types.js';
import { olderOpenedAgain } from './fixtures/evaluated-thread.js';
import { sideBySide } from './fixtures/inbox-harness.js';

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
  process.stdout.write(JSON.stringify({ ok: true, threadId: 'synthetic-run-1', messageId: 'msg-cli' }));
}
`;

function minsAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

function createHarness() {
  // T3 keeps its data in a folder named userdata under its home, the only layout the t3 command can
  // be pointed at. This harness's folder is that home, so the command takes no extra flag.
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-qa-polish-')), 'userdata');
  fs.mkdirSync(dir);
  vi.stubEnv('T3CODE_HOME', path.dirname(dir));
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

  const seedThread = (id: string, minutesAgo = 85, title = `Alpha ${id}`) => {
    projection
      .prepare(
        `INSERT OR REPLACE INTO orchestration_v2_projection_threads
         (thread_id, project_id, title, provider_instance_id, default_provider, updated_at, payload_json, archived_at, deleted_at)
         VALUES (?, 'proj-alpha', ?, 'slot-alpha', 'codex', ?, ?, NULL, NULL)`
      )
      .run(id, title, minsAgo(minutesAgo), JSON.stringify({ createdBy: 'user' }));
  };

  const seedNote = (
    messageId: string,
    threadId: string,
    text: string,
    role: 'user' | 'assistant',
    minutesAgo: number
  ) => {
    const at = minsAgo(minutesAgo);
    projection
      .prepare(
        `INSERT OR REPLACE INTO orchestration_v2_projection_messages
         (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json)
         VALUES (?, ?, NULL, ?, 0, ?, ?, ?)`
      )
      .run(
        messageId,
        threadId,
        role,
        at,
        at,
        JSON.stringify({ createdBy: role === 'user' ? 'user' : 'agent', text })
      );
  };

  const cleanup = () => {
    store.close();
    projection.close();
    fs.rmSync(path.dirname(dir), { recursive: true, force: true });
    vi.unstubAllEnvs();
  };

  return { dir, file, config, projection, store, syncEngine, seedThread, seedNote, cleanup };
}

function makeCandidateCard(
  overrides: Partial<Omit<InboxCard, 'id' | 'updatedAt'>>
): Omit<InboxCard, 'id' | 'updatedAt'> {
  return {
    fingerprint: overrides.fingerprint ?? 'fp-1',
    kind: overrides.kind ?? 'decision',
    workspace: 'ws-alpha',
    priority: 'normal',
    basePriority: 'normal',
    score: 50,
    status: 'open',
    title: overrides.title ?? 'Alpha: Choose label',
    summary: overrides.summary ?? 'Please choose Red or Blue for the Copper label.',
    body: overrides.body ?? 'NEEDS YOU\nNeeds operator: Please choose Red or Blue for the Copper label.',
    recommendedDefault: null,
    defaultDeadlinePkt: null,
    dueAt: null,
    askMessageId: overrides.askMessageId ?? 'ask-1',
    reversibleDefault: false,
    items: overrides.items ?? [
      {
        itemNumber: 1,
        ask: overrides.summary ?? 'Please choose Red or Blue for the Copper label.',
        defaultAction: '',
        hasDefault: false,
        reversible: false,
        deadlinePkt: null,
        deadlineAt: null,
      },
    ],
    threadId: overrides.threadId ?? 'th-1',
    threadTitle: overrides.threadTitle ?? 'Alpha Thread',
    threadLink: null,
    sourceRef: `t3:${overrides.threadId ?? 'th-1'}`,
    sender: 'Alpha Thread',
    channel: 'T3 Thread',
    buriedTurns: 0,
    askCreatedAt: overrides.askCreatedAt ?? '2026-12-20T01:00:00.000Z',
    snoozedUntil: null,
    resolvedAt: null,
    resolutionNote: null,
    appliedRuleIds: [],
    metadata: overrides.metadata ?? {},
  };
}

describe('Final QA polish: 3-ask scoping, single-ask follow-ups, and workstream launch safety', () => {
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

  // Warm, the three questions wait side by side, because the person opened the first two again. Cold, only the newest one
  // waits, and it takes for its answer all words that do not say it still waits.
  it.each(['cold', 'warm'] as const)('handles all 33 three-ask scope scenarios on a %s sync', async (mode) => {
    const regular = ['Copper', 'Paper', 'Pearl'];
    type ScopeCase = [
      id: string,
      type: 'a' | 'd',
      reply: string | null,
      expected: string,
      labels?: string[],
      update?: string | null,
      second?: string | null,
    ];
    const cases: ScopeCase[] = [
      ['use-two', 'd', 'Use Blue for both Copper and Paper.', '001'],
      ['all-labelled', 'd', 'Use Blue for Copper, Red for Paper, and Red for Pearl.', '000'],
      ['two-signins', 'a', 'I signed in to both Copper and Paper.', '001'],
      ['two-signins-2', 'a', 'I signed in to Copper and Paper.', '001'],
      ['leave-one', 'a', 'I signed in to all except Paper. I still need a link for Paper.', '010'],
      ['unrelated-both', 'a', 'I signed in to both test dashboards. The connectors are still pending.', '111'],
      ['both-unsure', 'a', 'I signed in to both.', '111'],
      ['approval-mixed', 'd', 'Use Blue for Paper. Hold Copper until the design is ready.', '101'],
      ['approval-question', 'd', 'Use Red for Copper. Should I use the same choice for Paper?', '011'],
      ['approval-question-two', 'd', 'If I choose Blue for Paper, will it also change Copper?', '111'],
      ['not-yet', 'a', 'I have not signed in to Copper or Pearl yet.', '111'],
      ['only-one', 'a', 'I signed in to Copper only. Please leave Paper and Pearl pending.', '011'],
      ['only-one-initials', 'a', 'I signed in to QA.', '011', ['QA', 'ML', 'UX']],
      ['similar-names', 'a', 'I signed in to Copper East.', '101', ['Copper West', 'Copper East', 'Copper North']],
      ['prefix-name', 'a', 'I signed in to Copper East.', '101', ['Copper', 'Copper East', 'Paper']],
      ['decision-prefix', 'd', 'Use Red for Copper.', '011', ['Copper', 'Copper East', 'Paper']],
      ['hyphens', 'd', 'Use Blue for Beta-EU.', '101', ['Beta-US', 'Beta-EU', 'Beta-UK']],
      ['quote', 'd', 'You previously said “Use Red for Copper”. I have not decided on it.', '111'],
      ['hold-sentence', 'd', 'Do not use Blue for Copper. I have not made a choice.', '111'],
      ['later-scope', 'd', 'I will decide on Copper tomorrow. Use Red for Pearl.', '110'],
      ['multiple-verb', 'a', 'Copper worked. I am not signed in to Paper.', '111'],
      ['one-ask-agent-confirm', 'a', null, '011', regular, 'Copper login complete. I verified that connection. Paper is not signed in.'],
      ['matching-topic-past', 'a', null, '111', regular, 'I signed in to Copper yesterday. The session expired and I still need a new login.'],
      ['followup-expired', 'a', 'I signed in to Copper but it says login failed.', '111'],
      ['status-asked', 'd', 'Which is better for Copper, Blue or Red?', '111'],
      ['timeline-change', 'a', 'I signed in to Copper.', '001', regular, null, 'I signed in to Paper.'],
      ['both-in-session', 'd', 'Use Red for Copper.', '001', regular, null, 'Use Blue for Paper.'],
      ['both-same', 'd', 'Use Red for Copper.', '011', regular, null, 'Use Red for Copper.'],
      ['duplicate-text', 'a', 'I signed in to Copper.', '011', regular, null, 'I signed in to Copper.'],
      ['unrelated-done', 'd', 'Use Red for Copper.', '011', regular, null, 'The invoice is done.'],
      ['two-turn-target', 'd', 'Use Blue for Paper.', '101', regular, null, 'Anything else on Copper?'],
      ['mixed-case', 'd', 'use BLUE for cOpPeR.', '011'],
      ['all-no-roles', 'd', 'Use Blue for all three labels.', '000'],
    ];

    const newestStays = ['leave-one', 'unrelated-both', 'approval-question-two', 'not-yet', 'only-one', 'quote', 'hold-sentence', 'multiple-verb',
      'one-ask-agent-confirm', 'matching-topic-past', 'followup-expired', 'status-asked'];
    const expectedOf = (id: string, sideBySide: string) => (mode === 'warm' ? sideBySide : newestStays.includes(id) ? '001' : '000');

    const h = createHarness();
    cleanups.push(h.cleanup);

    for (const [id, type, , , labels = regular] of cases) {
      h.seedThread(id, 85);
      for (const [i, title] of labels.entries()) {
        const q =
          type === 'a'
            ? `Sign in to the ${title} connector to resume.`
            : `Please choose Red or Blue for the ${title} label.`;
        h.seedNote(
          `${id}_${i}`,
          id,
          `This task is for ${title}.\nNEEDS YOU\nNeeds operator: ${q}\nDefault: none.`,
          'assistant',
          790 - 150 * i
        );
      }
    }

    const bitmask = (snap: ReturnType<SyncEngine['buildSnapshot']>, id: string, labels: string[]) => {
      const open = snap.cards.filter((c) => c.status === 'open' && c.threadId === id);
      return labels.map((_, i) => (open.some((c) => c.askMessageId === `${id}_${i}`) ? '1' : '0')).join('');
    };

    const seedFirstTurn = () => {
      for (const [id, , reply, , , update] of cases) {
        if (reply) h.seedNote(`${id}-answer`, id, reply, 'user', 150);
        if (update) h.seedNote(`${id}-result`, id, update, 'assistant', 128);
      }
    };
    const seedSecondTurn = () => {
      for (const [id, , , , , , second] of cases) {
        if (second) h.seedNote(`${id}-second`, id, second, 'user', 66);
      }
    };

    if (mode === 'warm') {
      await sideBySide(h, minsAgo(200));
      const unanswered = h.syncEngine.buildSnapshot();
      for (const [id, , , , labels = regular] of cases) {
        expect(bitmask(unanswered, id, labels), `unanswered ${id}`).toBe('111');
      }
      seedFirstTurn();
      await h.syncEngine.syncNow(false);
      seedSecondTurn();
    } else {
      seedFirstTurn();
      seedSecondTurn();
    }

    const after = await h.syncEngine.syncNow(false);
    for (const [id, , , expected, labels = regular] of cases) {
      expect(bitmask(after, id, labels), `after ${id}`).toBe(expectedOf(id, expected));
    }
    // Second sync must stay idempotent
    const secondPass = await h.syncEngine.syncNow(false);
    for (const [id, , , expected, labels = regular] of cases) {
      expect(bitmask(secondPass, id, labels), `second pass ${id}`).toBe(expectedOf(id, expected));
    }
  }, 20_000);

  it('keeps two sign-ins open after "both" about something else, and tells Copper from Copper East', () => {
    const messages: ThreadEvalMessage[] = [
      {
        message_id: 'a0',
        role: 'assistant',
        created_by: 'agent',
        created_at: minsAgo(300),
        text: 'NEEDS YOU\nNeeds operator: Sign in to the Copper connector.\nDefault: none.',
      },
      {
        message_id: 'a1',
        role: 'assistant',
        created_by: 'agent',
        created_at: minsAgo(250),
        text: 'NEEDS YOU\nNeeds operator: Sign in to the Paper connector.\nDefault: none.',
      },
      {
        message_id: 'u1',
        role: 'user',
        created_by: 'user',
        created_at: minsAgo(100),
        text: 'I signed in to both test dashboards.',
      },
    ];
    const cardMarks = olderOpenedAgain('th-two-dash', messages);
    const twoAskDashboards = evaluateT3ThreadAsks({ threadId: 'th-two-dash', messages, dispatches: new Map(), cardMarks });
    expect(twoAskDashboards.unresolvedAsks.map((a) => a.messageId).sort()).toEqual(['a0', 'a1']);

    const copper = makeCandidateCard({
      fingerprint: 'fp-copper',
      askMessageId: 'm0',
      summary: 'Please choose Red or Blue for the Copper label.',
      askCreatedAt: '2026-12-20T01:00:00.000Z',
    });
    const copperEast = makeCandidateCard({
      fingerprint: 'fp-copper-east',
      askMessageId: 'm1',
      summary: 'Please choose Red or Blue for the Copper East label.',
      askCreatedAt: '2026-12-20T01:05:00.000Z',
    });
    const copperStudio = makeCandidateCard({
      fingerprint: 'fp-copper-studio',
      askMessageId: 'm2',
      summary: 'Please choose Red or Blue for the Copper Studio label.',
      askCreatedAt: '2026-12-20T01:10:00.000Z',
    });
    expect(cardResolutions([copper, copperEast, copperStudio]).size).toBe(0);
  });

  it('keeps single-ask decision questions and deferrals open across direct T3 (cold/warm) and Inbox /reply while closing real answers', async () => {
    const ask = (t: string) => ['NEEDS YOU', `Needs operator: ${t}`, 'Default: Wait for your answer.'].join('\n');
    const choice = ask('Which storage engine should we use for the next release?');
    const auth = ask('Sign in to AWS via https://login.example.invalid/device/NEW');
    type SingleCase = [id: string, wantOpen: number, original: string, user: string, progress?: string];
    const cases: SingleCase[] = [
      ['status', 1, choice, 'Status?'],
      ['update', 1, choice, 'Update?'],
      ['status-direct', 1, choice, 'What is the status?'],
      ['status-tests', 1, choice, 'What is the status of the checks?'],
      ['status-job', 1, choice, 'Can I test now?'],
      ['status-more', 1, choice, 'How much work is left?'],
      ['status-deploy', 1, choice, 'Any updates on the release?'],
      ['pause', 1, choice, 'I will decide on this tomorrow.'],
      ['later', 1, choice, 'Please wait. I have not chosen an engine.'],
      ['evidence', 1, choice, 'Show me the evidence first.'],
      ['question-only', 1, choice, 'What are you recommending and why?'],
      ['cost-only', 1, choice, 'How much would it cost to switch?'],
      ['need-more', 1, choice, 'Before I choose, can you list the tradeoffs?'],
      ['negative', 1, choice, 'I have not decided.'],
      ['today', 0, choice, 'Use the second option.'],
      ['accept', 0, choice, 'Use PostgreSQL.'],
      ['yes', 0, choice, 'Go with the default.'],
      ['named-yes', 0, choice, 'Use PostgreSQL for release. What else do you need?'],
      ['unrelated', 1, choice, 'I have finished the invoice.'],
      ['read-only', 1, choice, 'Could you explain the difference? This is a read-only question.'],
      ['ss-auth', 1, auth, 'What is the status of your work?'],
      ['ss-await', 1, auth, 'Did you send me a new link?'],
      ['ss-yes', 0, auth, 'I signed in to AWS.'],
      ['ss-done', 0, choice, 'Can I test now?', 'DONE\nNeeds operator: nothing.\nDefault: none.'],
    ];

    for (const mode of ['cold', 'warm'] as const) {
      const h = createHarness();
      cleanups.push(h.cleanup);
      for (const [id, , original] of cases) {
        h.seedThread(id, 62);
        h.seedNote(`${id}-ask`, id, original, 'assistant', 520);
      }
      if (mode === 'warm') await h.syncEngine.syncNow(false);
      for (const [id, , , user, progress] of cases) {
        h.seedNote(`${id}-user`, id, user, 'user', 350);
        if (progress) h.seedNote(`${id}-follow`, id, progress, 'assistant', 130);
      }
      const snap = await h.syncEngine.syncNow(false);
      for (const [id, wantOpen] of cases) {
        const openCount = snap.cards.filter((c) => c.threadId === id && c.status === 'open').length;
        expect(openCount, `${mode} direct T3 ${id}`).toBe(wantOpen);
      }
    }

    // Verify Inbox POST /api/cards/:id/reply enforces the same keep-open semantics even when markDone=true
    const h = createHarness();
    cleanups.push(h.cleanup);
    const { app, store } = await createApp({
      disableTimer: true,
      dbPath: ':memory:',
      uploadsDir: h.file('uploads'),
      configOverride: {
        ...h.config,
        t3HistoryBin: h.file('t3.cjs'),
        t3CliBin: h.file('t3.cjs'),
      },
    });
    cleanups.push(() => {
      void app.close();
    });
    vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValue({
      ok: true,
      stdout: JSON.stringify({ messageId: 'sent-msg-1' }),
      stderr: '',
    });

    const inboxCases: Array<[string, boolean]> = [
      ['Can I test now?', true],
      ['How much work is left?', true],
      ['What is the status of the checks?', true],
      ['Could you explain the difference? This is a read-only question.', true],
      ['I have not decided.', true],
      ['I will decide on this tomorrow.', true],
      ['Please wait. I have not chosen an engine.', true],
      ['Show me the evidence first.', true],
      ['Use PostgreSQL.', false],
      ['Use PostgreSQL for release. What else do you need?', false],
      ['Use Postgres instead of MySQL', false],
      ["Don't deploy, merge only", false],
    ];
    for (const [idx, [replyText, expectKeptOpen]] of inboxCases.entries()) {
      expect(isGeneralFollowUp(replyText), `isGeneralFollowUp(${replyText})`).toBe(expectKeptOpen);
      const tid = `inbox-th-${idx}`;
      h.seedThread(tid, 30);
      const { card } = store.upsertCard(
        makeCandidateCard({
          fingerprint: `fp-inbox-${idx}`,
          askMessageId: `ask-inbox-${idx}`,
          threadId: tid,
          summary: 'Which storage engine should we use for the next release?',
        })
      );
      const res = await app.inject({
        method: 'POST',
        url: `/api/cards/${card.id}/reply`,
        payload: {
          message: replyText,
          markDone: true,
          expectedAskMessageId: `ask-inbox-${idx}`,
        },
      });
      expect(res.statusCode, replyText).toBe(200);
      expect(res.json().keptOpen, replyText).toBe(expectKeptOpen);
      expect(store.getCardById(card.id)?.status, replyText).toBe(expectKeptOpen ? 'open' : 'done');
    }
  }, 20_000);

  it('validates t3 thread start output strictly and enforces clientRequestId idempotency on POST /api/threads/start', async () => {
    // 1. Pure parser + CLI exit-0 negative/empty output checks
    expect(parseStartedThreadOutput(JSON.stringify({ ok: false, error: 'Could not start the demo.' }))).toEqual({
      ok: false,
      threadId: null,
      error: 'Could not start the demo.',
    });
    expect(parseStartedThreadOutput('{}').ok).toBe(false);
    expect(parseStartedThreadOutput(JSON.stringify({ ok: true, threadId: '' })).ok).toBe(false);
    expect(parseStartedThreadOutput(JSON.stringify({ ok: false, threadId: 'thread:fake-1' })).ok).toBe(false);
    expect(extractStartedThreadId(JSON.stringify({ ok: false, threadId: 'thread:fake-1' }))).toBeNull();
    expect(parseStartedThreadOutput(JSON.stringify({ ok: true, threadId: 'synthetic-run-1' }))).toEqual({
      ok: true,
      threadId: 'synthetic-run-1',
      error: null,
    });

    const h = createHarness();
    cleanups.push(h.cleanup);

    // Exit code 0 with { ok: false, error } must fail startT3Thread (ok=false, threadId=null)
    const negCli = h.file('neg-cli.cjs');
    fs.writeFileSync(
      negCli,
      `#!/usr/bin/env node\nconsole.log(JSON.stringify({ ok: false, error: 'Could not start the demo.' }));\nprocess.exit(0);\n`,
      { mode: 0o700 }
    );
    const negRes = await startT3Thread({ ...h.config, t3CliBin: negCli }, { projectId: 'proj-alpha', message: 'Hello' });
    expect(negRes.ok).toBe(false);
    expect(negRes.threadId).toBeNull();
    expect(negRes.stderr).toContain('Could not start the demo.');
    expect(negRes.failedBeforeDelivery).toBe(false);

    // Exit code 0 with {} (missing threadId) must fail startT3Thread
    const emptyCli = h.file('empty-cli.cjs');
    fs.writeFileSync(emptyCli, `#!/usr/bin/env node\nconsole.log('{}');\nprocess.exit(0);\n`, { mode: 0o700 });
    const emptyRes = await startT3Thread({ ...h.config, t3CliBin: emptyCli }, { projectId: 'proj-alpha', message: 'Hello' });
    expect(emptyRes.ok).toBe(false);
    expect(emptyRes.threadId).toBeNull();

    // Missing CLI binary (spawn ENOENT) sets failedBeforeDelivery: true
    const enoentRes = await startT3Thread(
      { ...h.config, t3CliBin: h.file('does-not-exist-cli') },
      { projectId: 'proj-alpha', message: 'Hello' }
    );
    expect(enoentRes.ok).toBe(false);
    expect(enoentRes.failedBeforeDelivery).toBe(true);

    // 2. HTTP endpoint POST /api/threads/start: 502 on {ok:false}, 409 on duplicate retry, release ONLY on pre-delivery spawn error
    const { app, sync } = await createApp({
      disableTimer: true,
      dbPath: ':memory:',
      uploadsDir: h.file('uploads'),
      configOverride: {
        ...h.config,
        t3HistoryBin: h.file('t3.cjs'),
        t3CliBin: h.file('t3.cjs'),
      },
    });
    cleanups.push(() => {
      void app.close();
    });
    vi.spyOn(sync, 'syncNow').mockResolvedValue(sync.buildSnapshot());

    const startSpy = vi.spyOn(dispatch, 'startT3Thread');

    // (a) Post-spawn { ok: false } returns 502 and retains clientRequestId reservation (retry -> 409)
    startSpy.mockResolvedValueOnce({
      ok: false,
      threadId: null,
      stdout: '{"ok":false,"error":"Could not start the demo."}',
      stderr: 'Could not start the demo.',
      failedBeforeDelivery: false,
    });
    const rNeg = await app.inject({
      method: 'POST',
      url: '/api/threads/start',
      payload: { projectId: 'proj-alpha', message: 'Run demo', clientRequestId: 'req-neg-1' },
    });
    expect(rNeg.statusCode).toBe(502);
    expect(rNeg.json().error).toContain('Could not start the demo.');

    const rNegRetry = await app.inject({
      method: 'POST',
      url: '/api/threads/start',
      payload: { projectId: 'proj-alpha', message: 'Run demo', clientRequestId: 'req-neg-1' },
    });
    expect(rNegRetry.statusCode).toBe(409);
    expect(startSpy).toHaveBeenCalledTimes(1);

    // (b) Successful launch retains clientRequestId so dropped-response retry gets 409 without launching a 2nd thread
    startSpy.mockResolvedValueOnce({
      ok: true,
      threadId: 'synthetic-run-1',
      stdout: '{"ok":true,"threadId":"synthetic-run-1"}',
      stderr: '',
    });
    const rOk = await app.inject({
      method: 'POST',
      url: '/api/threads/start',
      payload: { projectId: 'proj-alpha', message: 'Check pricing page', clientRequestId: 'req-lost-1' },
    });
    expect(rOk.statusCode).toBe(200);
    expect(rOk.json().threadId).toBe('synthetic-run-1');

    const rDup = await app.inject({
      method: 'POST',
      url: '/api/threads/start',
      payload: { projectId: 'proj-alpha', message: 'Check pricing page', clientRequestId: 'req-lost-1' },
    });
    expect(rDup.statusCode).toBe(409);
    expect(startSpy).toHaveBeenCalledTimes(2);

    // (c) Certain pre-delivery spawn failure (failedBeforeDelivery: true) releases reservation so retry succeeds
    startSpy.mockResolvedValueOnce({
      ok: false,
      threadId: null,
      stdout: '',
      stderr: 'spawn ENOENT',
      failedBeforeDelivery: true,
    });
    const rPreFail = await app.inject({
      method: 'POST',
      url: '/api/threads/start',
      payload: { projectId: 'proj-alpha', message: 'Retryable launch', clientRequestId: 'req-pre-1' },
    });
    expect(rPreFail.statusCode).toBe(502);
    expect(rPreFail.json().dispatchFailedBeforeDelivery).toBe(true);

    startSpy.mockResolvedValueOnce({
      ok: true,
      threadId: 'synthetic-run-2',
      stdout: '{"ok":true,"threadId":"synthetic-run-2"}',
      stderr: '',
    });
    const rPreRetry = await app.inject({
      method: 'POST',
      url: '/api/threads/start',
      payload: { projectId: 'proj-alpha', message: 'Retryable launch', clientRequestId: 'req-pre-1' },
    });
    expect(rPreRetry.statusCode).toBe(200);
    expect(rPreRetry.json().threadId).toBe('synthetic-run-2');
    expect(startSpy).toHaveBeenCalledTimes(4);
  });
});
