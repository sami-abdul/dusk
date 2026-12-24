import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readClosingAsk } from '../collectors/closing-card.js';
import { evaluateT3ThreadAsks, parseClosingBlock, type ThreadEvalMessage } from '../collectors/t3.js';
import { loadConfig } from '../config.js';
import { Store } from '../db.js';
import type { PushService } from '../services/push.js';
import type { VoiceService } from '../services/voice.js';
import { SyncEngine } from '../sync.js';
import type { RuntimeConfig } from '../types.js';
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
  getTodayPkt: () => '2026-12-19',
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

/** Two questions wait side by side, because the person opened the older one again. */
interface IsolationScenario {
  id: string;
  kind: 'access' | 'decision';
  reply: string | null;
  ack: string | null;
  expectedOpen: string[];
  /** Whether the newer question still waits after the same words when it waits alone. */
  aloneStays: boolean;
}

const ISOLATION_SCENARIOS: readonly IsolationScenario[] = [
  {
    id: 'one-signin',
    kind: 'access',
    reply: 'I signed in to Copper.',
    ack: null,
    expectedOpen: ['Paper'],
    aloneStays: false,
  },
  {
    id: 'both-signins',
    kind: 'access',
    reply: 'I signed in to both Copper and Paper.',
    ack: null,
    expectedOpen: [],
    aloneStays: false,
  },
  {
    id: 'still-needed',
    kind: 'access',
    reply: 'Copper is signed in. I still need a new link for Paper.',
    ack: null,
    expectedOpen: ['Paper'],
    aloneStays: true,
  },
  {
    id: 'question-only',
    kind: 'access',
    reply: 'Can I have a fresh link for Copper?',
    ack: null,
    expectedOpen: ['Copper', 'Paper'],
    aloneStays: true,
  },
  {
    id: 'one-scope',
    kind: 'decision',
    reply: 'Use Blue for Copper.',
    ack: null,
    expectedOpen: ['Paper'],
    aloneStays: false,
  },
  {
    id: 'both-decisions',
    kind: 'decision',
    reply: 'Use Blue for Copper and Red for Paper.',
    ack: null,
    expectedOpen: [],
    aloneStays: false,
  },
  {
    id: 'follow-up',
    kind: 'decision',
    reply: 'What happens if I choose Red for Paper?',
    ack: null,
    expectedOpen: ['Copper', 'Paper'],
    aloneStays: true,
  },
  {
    id: 'one-confirmed',
    kind: 'access',
    reply: null,
    ack: 'Copper login complete. I verified the connection.',
    expectedOpen: ['Paper'],
    aloneStays: false,
  },
  {
    id: 'confirmed-all',
    kind: 'access',
    reply: null,
    ack: 'DONE\nNeeds operator: nothing.\nDefault: none.',
    expectedOpen: [],
    aloneStays: false,
  },
  {
    id: 'other-task',
    kind: 'decision',
    reply: 'What is the status of the other demo?',
    ack: null,
    expectedOpen: ['Copper', 'Paper'],
    aloneStays: true,
  },
  {
    id: 'needs-login',
    kind: 'access',
    reply: 'resume',
    ack: 'I am still waiting on the Paper login.\nRUNNING\nNeeds operator: Please finish signing in to Paper.\nDefault: wait.',
    expectedOpen: ['Copper', 'Paper'],
    aloneStays: true,
  },
  {
    id: 'direct-answer',
    kind: 'decision',
    reply: 'Put the Friday demo on the calendar.',
    ack: 'Copper updated. I am waiting on your choice of Red or Blue for Paper.',
    expectedOpen: ['Copper', 'Paper'],
    aloneStays: false,
  },
];

function minsAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

function askBody(kind: 'access' | 'decision', which: string): string {
  const q =
    kind === 'access'
      ? `Sign in to the ${which} connector to resume.`
      : `Please choose Red or Blue for the ${which} label.`;
  return `This task is for ${which}.\nNEEDS YOU\nNeeds operator: ${q}\nDefault: none.`;
}

function createHarness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-multi-ask-'));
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

  const openScopesByThread = (snapshot: ReturnType<SyncEngine['buildSnapshot']>) => {
    const out: Record<string, string[]> = {};
    for (const s of ISOLATION_SCENARIOS) {
      out[s.id] = snapshot.cards
        .filter((c) => c.threadId === s.id && c.status === 'open')
        .map((c) => c.askMessageId?.split('_')[1] ?? '')
        .sort();
    }
    return out;
  };

  const cleanup = () => {
    store.close();
    projection.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return { dir, config, projection, store, syncEngine, seedThread, seedNote, openScopesByThread, cleanup };
}

describe('Direct T3 multi-ask answer isolation (cold import vs warm sync parity)', () => {
  let activeCleanups: (() => void)[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    activeCleanups = [];
  });

  afterEach(() => {
    for (const fn of activeCleanups) fn();
    activeCleanups = [];
    vi.restoreAllMocks();
  });

  const expectedMap = Object.fromEntries(
    ISOLATION_SCENARIOS.map((s) => [s.id, [...s.expectedOpen].sort()])
  );
  const allBothOpen = Object.fromEntries(ISOLATION_SCENARIOS.map((s) => [s.id, ['Copper', 'Paper']]));
  const newestAlone = Object.fromEntries(ISOLATION_SCENARIOS.map((s) => [s.id, s.aloneStays ? ['Paper'] : []]));

  it('shows the newest question alone on a cold import, and weighs all 12 answers for that one', async () => {
    const cold = createHarness();
    activeCleanups.push(cold.cleanup);

    cold.seedThread('check', 30);
    cold.seedNote(
      'askcheck',
      'check',
      'Checking the view.\nNEEDS YOU\nNeeds operator: What time is the demo?\nDefault: Wait.',
      'assistant',
      30
    );
    for (const s of ISOLATION_SCENARIOS) {
      cold.seedThread(s.id, 85);
      cold.seedNote(`${s.id}_Copper`, s.id, askBody(s.kind, 'Copper'), 'assistant', 510);
      cold.seedNote(`${s.id}_Paper`, s.id, askBody(s.kind, 'Paper'), 'assistant', 330);
      if (s.reply) cold.seedNote(`reply-${s.id}`, s.id, s.reply, 'user', 95);
      if (s.ack) cold.seedNote(`ack-${s.id}`, s.id, s.ack, 'assistant', 74);
    }

    const coldFirst = await cold.syncEngine.syncNow(false);
    expect(cold.openScopesByThread(coldFirst)).toEqual(newestAlone);
    expect(coldFirst.cards.filter((c) => c.threadId === 'check' && c.status === 'open')).toHaveLength(1);

    // Repeated full sync & fast sync must preserve exact cold-import results
    const coldSecond = await cold.syncEngine.syncNow(false);
    expect(cold.openScopesByThread(coldSecond)).toEqual(newestAlone);
    await cold.syncEngine.syncT3Fast({ force: true });
    expect(cold.openScopesByThread(cold.syncEngine.buildSnapshot())).toEqual(newestAlone);

    // Workstream blocked counts must stay in lockstep with open cards
    for (const s of ISOLATION_SCENARIOS) {
      const ws = coldSecond.workstreams.find((w) => w.threadId === s.id);
      expect(ws?.blockedOnMeCount).toBe(s.aloneStays ? 1 : 0);
    }
  }, 15_000);

  it('closes only what the words are for on warm sync (syncNow), and no remaining single card on Pass 3', async () => {
    const warm = createHarness();
    activeCleanups.push(warm.cleanup);

    warm.seedThread('check', 30);
    warm.seedNote(
      'askcheck',
      'check',
      'Checking the view.\nNEEDS YOU\nNeeds operator: What time is the demo?\nDefault: Wait.',
      'assistant',
      30
    );
    for (const s of ISOLATION_SCENARIOS) {
      warm.seedThread(s.id, 85);
      warm.seedNote(`${s.id}_Copper`, s.id, askBody(s.kind, 'Copper'), 'assistant', 510);
      warm.seedNote(`${s.id}_Paper`, s.id, askBody(s.kind, 'Paper'), 'assistant', 330);
    }

    await sideBySide(warm, minsAgo(200));
    expect(warm.openScopesByThread(warm.syncEngine.buildSnapshot())).toEqual(allBothOpen);

    for (const s of ISOLATION_SCENARIOS) {
      if (s.reply) warm.seedNote(`reply-${s.id}`, s.id, s.reply, 'user', 95);
      if (s.ack) warm.seedNote(`ack-${s.id}`, s.id, s.ack, 'assistant', 74);
    }

    const warmFirst = await warm.syncEngine.syncNow(false);
    expect(warm.openScopesByThread(warmFirst)).toEqual(expectedMap);

    // Second warm sync MUST NOT close the single remaining card (e.g., Paper) via legacy openCount===1 fallback
    const warmSecond = await warm.syncEngine.syncNow(false);
    expect(warm.openScopesByThread(warmSecond)).toEqual(expectedMap);
    expect(warmSecond.cards.filter((c) => c.threadId === 'check' && c.status === 'open')).toHaveLength(1);

    for (const s of ISOLATION_SCENARIOS) {
      const ws = warmSecond.workstreams.find((w) => w.threadId === s.id);
      expect(ws?.blockedOnMeCount).toBe(s.expectedOpen.length);
    }
  }, 15_000);

  it('closes only what the words are for via syncT3Fast (live SSE fast watch path)', async () => {
    const fast = createHarness();
    activeCleanups.push(fast.cleanup);

    for (const s of ISOLATION_SCENARIOS) {
      fast.seedThread(s.id, 85);
      fast.seedNote(`${s.id}_Copper`, s.id, askBody(s.kind, 'Copper'), 'assistant', 510);
      fast.seedNote(`${s.id}_Paper`, s.id, askBody(s.kind, 'Paper'), 'assistant', 330);
    }
    await sideBySide(fast, minsAgo(200));
    expect(fast.openScopesByThread(fast.syncEngine.buildSnapshot())).toEqual(allBothOpen);

    for (const s of ISOLATION_SCENARIOS) {
      if (s.reply) fast.seedNote(`reply-${s.id}`, s.id, s.reply, 'user', 95);
      if (s.ack) fast.seedNote(`ack-${s.id}`, s.id, s.ack, 'assistant', 74);
    }
    await fast.syncEngine.syncT3Fast({ force: true });
    expect(fast.openScopesByThread(fast.syncEngine.buildSnapshot())).toEqual(expectedMap);

    // Repeat syncT3Fast to verify idempotency
    await fast.syncEngine.syncT3Fast({ force: true });
    expect(fast.openScopesByThread(fast.syncEngine.buildSnapshot())).toEqual(expectedMap);
  }, 15_000);

  it('handles sequential multi-turn resolution without closing remaining open asks on unrelated chatter', async () => {
    const h = createHarness();
    activeCleanups.push(h.cleanup);

    h.seedThread('seq-1', 60);
    h.seedNote('seq_Copper', 'seq-1', askBody('decision', 'Copper'), 'assistant', 500);
    h.seedNote('seq_Paper', 'seq-1', askBody('decision', 'Paper'), 'assistant', 400);

    await sideBySide(h, minsAgo(350));
    let snap = h.syncEngine.buildSnapshot();
    expect(
      snap.cards
        .filter((c) => c.threadId === 'seq-1' && c.status === 'open')
        .map((c) => c.askMessageId?.split('_')[1])
        .sort()
    ).toEqual(['Copper', 'Paper']);

    // Turn 1: answer Copper only
    h.seedNote('u1', 'seq-1', 'Use Blue for Copper.', 'user', 300);
    snap = await h.syncEngine.syncNow(false);
    expect(
      snap.cards
        .filter((c) => c.threadId === 'seq-1' && c.status === 'open')
        .map((c) => c.askMessageId?.split('_')[1])
    ).toEqual(['Paper']);

    // Turn 2: unrelated chatter must NOT close the last remaining open card (Paper)
    h.seedNote('u2', 'seq-1', 'Put the Friday demo on the calendar.', 'user', 200);
    snap = await h.syncEngine.syncNow(false);
    expect(
      snap.cards
        .filter((c) => c.threadId === 'seq-1' && c.status === 'open')
        .map((c) => c.askMessageId?.split('_')[1])
    ).toEqual(['Paper']);

    // Turn 3: explicitly answer Paper -> now both are closed
    h.seedNote('u3', 'seq-1', 'Go with Red for Paper.', 'user', 100);
    snap = await h.syncEngine.syncNow(false);
    expect(snap.cards.filter((c) => c.threadId === 'seq-1' && c.status === 'open')).toHaveLength(0);
  }, 15_000);

  it('isolates multi-ask clauses, quantifiers, contrastive vetoes, conditional assistant prose, and mixed ask kinds', () => {
    /** The person opened the first question again after the second had taken its place. */
    const evalThread = (messages: ThreadEvalMessage[]) => {
      const first = messages[0];
      const { fingerprint } = readClosingAsk('thread-eval', 'Alpha Eval', first.text!, parseClosingBlock(first.text!, first.created_at)!);
      const res = evaluateT3ThreadAsks({
        threadId: 'thread-eval',
        threadTitle: 'Alpha Eval',
        messages,
        dispatches: new Map(),
        cardMarks: [{ fingerprint, askMessageId: first.message_id, at: minsAgo(300), open: true }],
      });
      return res.unresolvedAsks.map((a) => a.messageId?.split('_')[1]).sort();
    };

    const twoAccess = (extra: ThreadEvalMessage[]): ThreadEvalMessage[] => [
      {
        message_id: 'm_Copper',
        role: 'assistant',
        created_by: 'agent',
        created_at: minsAgo(500),
        text: askBody('access', 'Copper'),
      },
      {
        message_id: 'm_Paper',
        role: 'assistant',
        created_by: 'agent',
        created_at: minsAgo(400),
        text: askBody('access', 'Paper'),
      },
      ...extra,
    ];

    const twoDecisions = (extra: ThreadEvalMessage[]): ThreadEvalMessage[] => [
      {
        message_id: 'm_Copper',
        role: 'assistant',
        created_by: 'agent',
        created_at: minsAgo(500),
        text: askBody('decision', 'Copper'),
      },
      {
        message_id: 'm_Paper',
        role: 'assistant',
        created_by: 'agent',
        created_at: minsAgo(400),
        text: askBody('decision', 'Paper'),
      },
      ...extra,
    ];

    const userMsg = (text: string): ThreadEvalMessage => ({
      message_id: 'u-1',
      role: 'user',
      created_by: 'user',
      created_at: minsAgo(100),
      text,
    });

    const assistantMsg = (text: string): ThreadEvalMessage => ({
      message_id: 'a-1',
      role: 'assistant',
      created_by: 'agent',
      created_at: minsAgo(80),
      text,
    });

    // Conjunctive & contrastive clause splitting
    expect(evalThread(twoDecisions([userMsg('Use Blue for Copper and hold off on Paper.')]))).toEqual(['Paper']);
    expect(
      evalThread(twoAccess([userMsg('I signed in to Copper and I still need a new link for Paper.')]))
    ).toEqual(['Paper']);
    expect(evalThread(twoAccess([userMsg('I signed in to Copper, but it failed.')]))).toEqual([
      'Copper',
      'Paper',
    ]);
    expect(evalThread(twoAccess([userMsg('Copper is signed in, and Paper is still broken.')]))).toEqual([
      'Paper',
    ]);
    expect(evalThread(twoAccess([userMsg('I signed in to Copper, and Paper.')]))).toEqual([]);

    // Quantifiers & "all set" trap
    expect(evalThread(twoAccess([userMsg('I signed in to Copper, all set.')]))).toEqual(['Paper']);
    expect(evalThread(twoAccess([userMsg('I signed in to both.')]))).toEqual([]);
    expect(evalThread(twoDecisions([userMsg('Use Blue for both.')]))).toEqual([]);
    expect(evalThread(twoDecisions([userMsg('Status on Copper.')]))).toEqual(['Copper', 'Paper']);
    expect(evalThread(twoDecisions([userMsg('Still waiting on Paper.')]))).toEqual(['Copper', 'Paper']);

    // Assistant auth confirmations with conditional/negative guards
    expect(
      evalThread(twoAccess([assistantMsg('Once Copper login is complete, I will resume.')]))
    ).toEqual(['Copper', 'Paper']);
    expect(
      evalThread(twoAccess([assistantMsg('Copper login complete, but the connection failed.')]))
    ).toEqual(['Copper', 'Paper']);
    expect(
      evalThread(
        twoAccess([assistantMsg('Copper login complete. I am still waiting on the Paper login.')])
      )
    ).toEqual(['Paper']);

    // Mixed-kind multi-ask thread (auth_grant Copper + decision Paper)
    const mixedBase: ThreadEvalMessage[] = [
      {
        message_id: 'm_Copper',
        role: 'assistant',
        created_by: 'agent',
        created_at: minsAgo(500),
        text: askBody('access', 'Copper'),
      },
      {
        message_id: 'm_Paper',
        role: 'assistant',
        created_by: 'agent',
        created_at: minsAgo(400),
        text: askBody('decision', 'Paper'),
      },
    ];
    expect(evalThread([...mixedBase, userMsg('I signed in to Copper.')])).toEqual(['Paper']);
    expect(evalThread([...mixedBase, userMsg('Use Blue for Paper.')])).toEqual(['Copper']);
    // Unrelated decision phrasing naming Copper must NOT resolve Copper's auth_grant ask
    expect(evalThread([...mixedBase, userMsg('Use Blue for Copper.')])).toEqual(['Copper', 'Paper']);

    // Pre-window stored card, opened again, + in-window ask resolves ONLY the targeted pre-window card
    const preWindowEval = evaluateT3ThreadAsks({
      threadId: 'thread-pre',
      threadTitle: 'Alpha Pre',
      cardMarks: [{ fingerprint: 'fp-copper-pre', askMessageId: 'm_Copper', at: minsAgo(200), open: true }],
      messages: [
        {
          message_id: 'm_Paper',
          role: 'assistant',
          created_by: 'agent',
          created_at: minsAgo(300),
          text: askBody('access', 'Paper'),
        },
        userMsg('I signed in to Copper.'),
      ],
      dispatches: new Map(),
      storedCards: [
        {
          id: 'card-copper',
          fingerprint: 'fp-copper-pre',
          kind: 'auth_grant',
          priority: 'high',
          summary: 'Sign in to the Copper connector to resume.',
          body: askBody('access', 'Copper'),
          askMessageId: 'm_Copper',
          askCreatedAt: minsAgo(600),
          items: [
            {
              itemNumber: 1,
              ask: 'Sign in to the Copper connector to resume.',
              defaultAction: '',
              hasDefault: false,
              reversible: false,
              deadlinePkt: null,
              deadlineAt: null,
            },
          ],
        },
      ],
    });
    expect(preWindowEval.resolvedCardIds.has('card-copper')).toBe(true);
    expect(preWindowEval.unresolvedAsks.map((a) => a.messageId)).toEqual(['m_Paper']);
  });
});
