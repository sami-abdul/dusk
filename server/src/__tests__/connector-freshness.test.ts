import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  classifyVaultSourceStatus,
  collectHealthAndUsage,
  isActionableHealthIssue,
} from '../collectors/health.js';
import { runT3Sql } from '../collectors/t3.js';
import { loadConfig } from '../config.js';
import { Store } from '../db.js';
import type { PushService } from '../services/push.js';
import type { VoiceService } from '../services/voice.js';
import { SyncEngine } from '../sync.js';
import { readFixturesAsProcesses } from './fixtures/in-process-reader.js';

vi.mock('../collectors/t3.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../collectors/t3.js')>();
  return {
    ...actual,
    collectFromT3: vi.fn(async () => ({
      coverage: {
        scannedThreads: 0,
        totalThreads: 0,
        complete: true,
        incomplete: false,
        truncated: false,
        asksOmitted: 0,
        t3Error: null,
      },
      pullRequestsByThread: new Map(),
      cards: [],
      workstreams: [],
      projects: [],
      projectsOk: true,
      draftComms: [],
      providerRuns24h: new Map(),
      activeRunsByThread: new Map(),
      threadVersions: new Map(),
      latestHumanReplyByThread: new Map(),
      latestHumanMessageByThread: new Map(),
      latestAuthConfirmByThread: new Map(),
      latestProgressAfterReplyByThread: new Map(),
      latestDoneAtByThread: new Map(),
      t3Error: null,
    })),
    findInactiveThreadIds: vi.fn(async () => ({ settled: new Set(), nonUser: new Set(), agents: new Set() })),
    getT3DbChangeSignature: vi.fn(() => null),
  };
});

vi.mock('../collectors/t3-runtime-requests.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../collectors/t3-runtime-requests.js')>();
  return {
    ...actual,
    collectT3RuntimeRequests: vi.fn(async () => ({
      cards: [],
      activeRuntimeRequestIds: new Set(),
      error: null,
    })),
    resolveFinishedRuntimeRequests: vi.fn(async () => {}),
  };
});

vi.mock('../collectors/comms.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../collectors/comms.js')>();
  return {
    ...actual,
    collectVaultComms: vi.fn(() => ({ items: [], supersededFiles: [], scannedOk: true })),
  };
});

vi.mock('../collectors/trackers.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../collectors/trackers.js')>();
  return {
    ...actual,
    collectLinearTrackers: vi.fn(async () => ({ items: [], error: 'Linear API key file not configured' })),
    collectPlaneTrackers: vi.fn(async () => ({ items: [], error: 'Plane API key file not configured' })),
  };
});

const tempDirs: string[] = [];
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function createFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-connector-freshness-'));
  tempDirs.push(root);
  const vaultDir = path.join(root, 'vault');
  const wattsonDir = path.join(root, 'wattson');
  fs.mkdirSync(path.join(vaultDir, '_index'), { recursive: true });
  fs.mkdirSync(path.join(wattsonDir, 'health'), { recursive: true });
  fs.mkdirSync(path.join(wattsonDir, 'usage'), { recursive: true });

  const now = new Date().toISOString();
  fs.writeFileSync(
    path.join(wattsonDir, 'health', 'latest.json'),
    JSON.stringify({ at: now, checks: [{ name: 'updater', state: 'ok', line: 'updater: ok' }] })
  );
  fs.writeFileSync(
    path.join(wattsonDir, 'usage', 'readings.jsonl'),
    `${JSON.stringify({
      at: now,
      accounts: [
        {
          name: 'slot-a',
          provider: 'codex',
          provider_id: 'codex_a',
          state: 'ok',
          can_serve: true,
          five_hour: 10,
          seven_day: 20,
          five_hour_resets: null,
          seven_day_resets: null,
        },
      ],
    })}\n`
  );

  const dbPath = path.join(root, 'inbox.sqlite');
  const config = {
    ...loadConfig(),
    vaultDir,
    wattsonDir,
    t3WatchEntry: '/nonexistent/t3-watch.js',
  };

  const makeEngine = (store: Store) => {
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
    return new SyncEngine(store, config, push, voice);
  };

  const writeSyncState = (sources: Record<string, Record<string, unknown>>) => {
    fs.writeFileSync(
      path.join(vaultDir, '_index', 'source-sync-state.json'),
      JSON.stringify({ sources }, null, 2)
    );
  };

  const store = new Store(dbPath);
  const engine = makeEngine(store);
  return { root, dbPath, vaultDir, config, store, engine, makeEngine, writeSyncState };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Connector status parsing & per-source freshness (connector-freshness.mjs)', () => {
  describe('1. Strict negative/failure/auth token parsing BEFORE success tokens', () => {
    it.each([
      'incomplete',
      'sync_incomplete',
      'unsuccessful',
      'sync_unsuccessful',
      'unhealthy',
      'connector_unhealthy',
      'failed',
      'sync_failed',
      'error',
      'api_error',
      'sync_complete_with_errors',
      'timeout',
      'timed_out',
      'unavailable',
      'service_unavailable',
      'degraded',
      'ok_but_degraded',
      'partial_success',
      'not_ok',
      'not_healthy',
      'not_complete',
    ])('never classifies "%s" as ok', (status) => {
      const classified = classifyVaultSourceStatus(status);
      expect(classified.state).not.toBe('ok');
      expect(['broken', 'degraded']).toContain(classified.state);
    });

    it.each([
      'unauthorized',
      'token_expired',
      'reauthentication_required',
      'reauth_required',
      'auth_expired',
      'session_expired',
      'invalid_grant',
      'login_required',
      'disconnected',
    ])('classifies "%s" as broken + urgent auth_grant login card in Health and Needs You', async (status) => {
      const fx = createFixture();
      try {
        fx.writeSyncState({
          'missive:acct-a': {
            status,
            last_attempt_at: minutesAgo(60),
          },
        });

        // Direct collector check
        const direct = await collectHealthAndUsage(fx.config, new Map());
        const directCheck = direct.health.find((h) => h.id === 'vault-connector:missive');
        expect(directCheck?.state).toBe('broken');
        expect(isActionableHealthIssue(directCheck!)).toBe(true);
        const directAlert = direct.alertCards.find((c) => c.metadata.checkId === 'vault-connector:missive');
        expect(directAlert?.kind).toBe('auth_grant');
        expect(directAlert?.priority).toBe('urgent');

        // Full SyncEngine -> immediateHealthCards -> DashboardSnapshot check
        const snap = await fx.engine.syncNow(false);
        const snapCheck = snap.health.find((h) => h.id === 'vault-connector:missive');
        expect(snapCheck?.state).toBe('broken');
        expect(snap.counts.brokenHealth).toBe(1);
        expect(snap.counts.healthIssues).toBe(1);
        const openCards = snap.cards.filter((c) => c.status === 'open');
        const missiveCard = openCards.find((c) => c.id === 'auto-health:vault-connector:missive');
        expect(missiveCard).toBeDefined();
        expect(missiveCard?.kind).toBe('auth_grant');
        expect(missiveCard?.priority).toBe('urgent');
        expect(missiveCard?.title).toBe('Sign in to Missive again');
      } finally {
        fx.store.close();
      }
    });

    it('keeps substring traps incomplete/unsuccessful/unhealthy non-ok through full SyncEngine', async () => {
      for (const [status, expectedState] of [
        ['incomplete', 'degraded'],
        ['unsuccessful', 'broken'],
        ['unhealthy', 'broken'],
      ] as const) {
        const fx = createFixture();
        try {
          fx.writeSyncState({
            'missive:acct-a': {
              status,
              last_attempt_at: minutesAgo(60),
            },
          });
          const snap = await fx.engine.syncNow(false);
          const check = snap.health.find((h) => h.id === 'vault-connector:missive');
          expect(check?.state, status).toBe(expectedState);
          expect(check?.state, status).not.toBe('ok');
          if (expectedState === 'broken') {
            expect(snap.counts.brokenHealth, status).toBe(1);
            expect(
              snap.cards.some((c) => c.id === 'auto-health:vault-connector:missive' && c.status === 'open'),
              status
            ).toBe(true);
          }
        } finally {
          fx.store.close();
        }
      }
    });

    it.each([
      'ok',
      'healthy',
      'success',
      'succeeded',
      'successful',
      'complete',
      'completed',
      'sync_complete',
      'synced',
      'current',
      'no_new',
    ])('accepts strict word-bounded success token "%s" as ok', (status) => {
      expect(classifyVaultSourceStatus(status)).toEqual({ state: 'ok', isAuth: false });
    });

    it('leaves unrecognized non-negative tokens as unknown (not ok)', () => {
      expect(classifyVaultSourceStatus('mystery_unrecognized_state')).toEqual({
        state: 'unknown',
        isAuth: false,
      });
    });
  });

  describe('2. Per-underlying-source last_attempt_at freshness ordering', () => {
    const [T1, T2, T3, T4] = [240, 180, 120, 60].map(minutesAgo);

    it('ignores older ok (T1 < T2) after newer unauthorized / token_expired (T2), including across restart', async () => {
      const fx = createFixture();
      try {
        // Fresh unauthorized at T2 opens card + broken Health check
        fx.writeSyncState({
          'missive:acct-a': { status: 'unauthorized', last_attempt_at: T2 },
        });
        const snap1 = await fx.engine.syncNow(false);
        expect(snap1.health.find((h) => h.id === 'vault-connector:missive')?.state).toBe('broken');
        expect(snap1.counts.brokenHealth).toBe(1);
        expect(
          snap1.cards.find((c) => c.id === 'auto-health:vault-connector:missive' && c.status === 'open')?.kind
        ).toBe('auth_grant');

        // Older ok at T1 < T2 must NOT clear the newer failure
        fx.writeSyncState({
          'missive:acct-a': {
            status: 'ok',
            last_attempt_at: T1,
            last_successful_ingestion: T1,
          },
        });
        const snap2 = await fx.engine.syncNow(false);
        expect(snap2.health.find((h) => h.id === 'vault-connector:missive')?.state).toBe('broken');
        expect(snap2.health.find((h) => h.id === 'vault-connector:missive')?.lastCheckedAt).toBe(T2);
        expect(snap2.counts.brokenHealth).toBe(1);
        expect(snap2.counts.healthIssues).toBe(1);
        expect(
          snap2.cards.find((c) => c.id === 'auto-health:vault-connector:missive')?.status
        ).toBe('open');

        // Same-timestamp ok (T2 === T2) and untimestamped ok also must NOT clear the T2 failure
        fx.writeSyncState({
          'missive:acct-a': { status: 'ok', last_attempt_at: T2 },
        });
        const snapSame = await fx.engine.syncNow(false);
        expect(snapSame.health.find((h) => h.id === 'vault-connector:missive')?.state).toBe('broken');

        fx.writeSyncState({
          'missive:acct-a': { status: 'ok' },
        });
        const snapNoTs = await fx.engine.syncNow(false);
        expect(snapNoTs.health.find((h) => h.id === 'vault-connector:missive')?.state).toBe('broken');

        // Simulate process restart against the same SQLite DB: older ok at T1 STILL ignored
        fx.store.close();
        const restartedStore = new Store(fx.dbPath);
        try {
          const restartedEngine = fx.makeEngine(restartedStore);
          fx.writeSyncState({
            'missive:acct-a': { status: 'ok', last_attempt_at: T1 },
          });
          const snapRestart = await restartedEngine.syncNow(false);
          expect(snapRestart.health.find((h) => h.id === 'vault-connector:missive')?.state).toBe('broken');
          expect(snapRestart.counts.brokenHealth).toBe(1);
          expect(
            snapRestart.cards.find((c) => c.id === 'auto-health:vault-connector:missive')?.status
          ).toBe('open');
        } finally {
          restartedStore.close();
        }
      } finally {
        try {
          fx.store.close();
        } catch {
          // already closed
        }
      }
    });

    it('ignores stale token_expired (T1 < T2) after newer ok (T2), and updates cleanly on newer ok & newer repeat failure', async () => {
      const fx = createFixture();
      try {
        // Start with a T1 failure -> recovers with T2 ok -> replayed stale T1 failure is ignored -> newer T3 failure reopens!
        fx.writeSyncState({
          'missive:acct-a': { status: 'token_expired', last_attempt_at: T1 },
        });
        const snapFail1 = await fx.engine.syncNow(false);
        expect(snapFail1.health.find((h) => h.id === 'vault-connector:missive')?.state).toBe('broken');
        expect(
          snapFail1.cards.find((c) => c.id === 'auto-health:vault-connector:missive')?.status
        ).toBe('open');

        // Newer ok at T2 recovers cleanly in both Health and Needs You
        fx.writeSyncState({
          'missive:acct-a': {
            status: 'ok',
            last_attempt_at: T2,
            last_successful_ingestion: T2,
          },
        });
        const snapRecovered = await fx.engine.syncNow(false);
        expect(snapRecovered.health.find((h) => h.id === 'vault-connector:missive')?.state).toBe('ok');
        expect(snapRecovered.counts.brokenHealth).toBe(0);
        expect(snapRecovered.counts.healthIssues).toBe(0);
        const recoveredCard = fx.store.getCardById('auto-health:vault-connector:missive');
        expect(recoveredCard?.status).toBe('done');
        expect(recoveredCard?.resolutionNote).toBe('recovered_automatically');

        // Stale token_expired at T1 < T2 must NOT reopen the failure
        fx.writeSyncState({
          'missive:acct-a': { status: 'token_expired', last_attempt_at: T1 },
        });
        const snapStale = await fx.engine.syncNow(false);
        expect(snapStale.health.find((h) => h.id === 'vault-connector:missive')?.state).toBe('ok');
        expect(snapStale.counts.brokenHealth).toBe(0);
        expect(fx.store.getCardById('auto-health:vault-connector:missive')?.status).toBe('done');

        // Newer repeat failure at T3 > T2 reopens cleanly in both Health and Needs You
        fx.writeSyncState({
          'missive:acct-a': { status: 'reauthentication_required', last_attempt_at: T3 },
        });
        const snapRepeat = await fx.engine.syncNow(false);
        expect(snapRepeat.health.find((h) => h.id === 'vault-connector:missive')?.state).toBe('broken');
        expect(snapRepeat.counts.brokenHealth).toBe(1);
        const reopenedCard = snapRepeat.cards.find(
          (c) => c.id === 'auto-health:vault-connector:missive'
        );
        expect(reopenedCard?.status).toBe('open');
        expect(reopenedCard?.kind).toBe('auth_grant');
        expect(reopenedCard?.askCreatedAt).toBe(T3);

        // Newer ok at T4 > T3 clears the repeat failure cleanly
        fx.writeSyncState({
          'missive:acct-a': { status: 'ok', last_attempt_at: T4, last_successful_ingestion: T4 },
        });
        const snapRecovered2 = await fx.engine.syncNow(false);
        expect(snapRecovered2.health.find((h) => h.id === 'vault-connector:missive')?.state).toBe('ok');
        expect(snapRecovered2.counts.brokenHealth).toBe(0);
        expect(fx.store.getCardById('auto-health:vault-connector:missive')?.status).toBe('done');
      } finally {
        fx.store.close();
      }
    });
  });

  describe('3. Partial-snapshot preservation, multi-source isolation & explicit exclusions', () => {
    const [T1, T2, T3, T4] = [240, 180, 120, 60].map(minutesAgo);

    it('two-source partial omission: healthy sibling missive:acct-b never clears omitted failing missive:acct-a', async () => {
      const fx = createFixture();
      try {
        // Both underlying Missive sources present: acct-a failing, acct-b healthy
        fx.writeSyncState({
          'missive:acct-a': { status: 'token_expired', last_attempt_at: T2 },
          'missive:acct-b': { status: 'ok', last_attempt_at: T2, last_successful_ingestion: T2 },
        });
        const snap1 = await fx.engine.syncNow(false);
        expect(snap1.health.find((h) => h.id === 'vault-connector:missive')?.state).toBe('broken');
        expect(snap1.counts.brokenHealth).toBe(1);
        expect(
          snap1.cards.find((c) => c.id === 'auto-health:vault-connector:missive')?.status
        ).toBe('open');

        // Partial snapshot omits missive:acct-a and updates healthy sibling missive:acct-b to T3 > T2
        fx.writeSyncState({
          'missive:acct-b': { status: 'ok', last_attempt_at: T3, last_successful_ingestion: T3 },
        });
        const snapPartial = await fx.engine.syncNow(false);
        expect(snapPartial.health.find((h) => h.id === 'vault-connector:missive')?.state).toBe('broken');
        expect(snapPartial.counts.brokenHealth).toBe(1);
        expect(snapPartial.counts.healthIssues).toBe(1);
        expect(
          snapPartial.cards.find((c) => c.id === 'auto-health:vault-connector:missive')?.status
        ).toBe('open');

        // Returning missive:acct-a with an OLDER ok (T1 < T2) STILL keeps Missive broken
        fx.writeSyncState({
          'missive:acct-a': { status: 'ok', last_attempt_at: T1, last_successful_ingestion: T1 },
          'missive:acct-b': { status: 'ok', last_attempt_at: T3, last_successful_ingestion: T3 },
        });
        const snapOlderOk = await fx.engine.syncNow(false);
        expect(snapOlderOk.health.find((h) => h.id === 'vault-connector:missive')?.state).toBe('broken');
        expect(snapOlderOk.counts.brokenHealth).toBe(1);

        // Returning missive:acct-a with a NEWER ok (T4 > T2) recovers Missive cleanly
        fx.writeSyncState({
          'missive:acct-a': { status: 'ok', last_attempt_at: T4, last_successful_ingestion: T4 },
          'missive:acct-b': { status: 'ok', last_attempt_at: T4, last_successful_ingestion: T4 },
        });
        const snapRecovered = await fx.engine.syncNow(false);
        expect(snapRecovered.health.find((h) => h.id === 'vault-connector:missive')?.state).toBe('ok');
        expect(snapRecovered.counts.brokenHealth).toBe(0);
        expect(fx.store.getCardById('auto-health:vault-connector:missive')?.status).toBe('done');
      } finally {
        fx.store.close();
      }
    });

    it('dropped missive:* with github:* retained keeps Health view, Health badge count, and Needs You in 100% agreement', async () => {
      const fx = createFixture();
      try {
        fx.writeSyncState({
          'missive:acct-a': { status: 'unauthorized', last_attempt_at: T2 },
          'github:org-a': { status: 'ok', last_attempt_at: T2, last_successful_ingestion: T2 },
        });
        const snap1 = await fx.engine.syncNow(false);
        expect(snap1.health.find((h) => h.id === 'vault-connector:missive')?.state).toBe('broken');
        expect(snap1.health.find((h) => h.id === 'vault-connector:github')?.state).toBe('ok');
        expect(snap1.counts.brokenHealth).toBe(1);
        expect(snap1.counts.healthIssues).toBe(1);
        expect(
          snap1.cards.find((c) => c.id === 'auto-health:vault-connector:missive' && c.status === 'open')?.kind
        ).toBe('auth_grant');

        // Partial snapshot drops ALL missive:* while retaining github:*
        fx.writeSyncState({
          'github:org-a': { status: 'ok', last_attempt_at: T3, last_successful_ingestion: T3 },
        });
        const snapDropped = await fx.engine.syncNow(false);
        const missiveCheck = snapDropped.health.find((h) => h.id === 'vault-connector:missive');
        const githubCheck = snapDropped.health.find((h) => h.id === 'vault-connector:github');
        expect(missiveCheck?.state).toBe('broken');
        expect(isActionableHealthIssue(missiveCheck!)).toBe(true);
        expect(githubCheck?.state).toBe('ok');
        expect(snapDropped.counts.brokenHealth).toBe(1);
        expect(snapDropped.counts.healthIssues).toBe(1);
        expect(
          snapDropped.cards.find((c) => c.id === 'auto-health:vault-connector:missive' && c.status === 'open')?.kind
        ).toBe('auth_grant');

        // Recovery once missive:acct-a reports a newer ok (T4 > T2) clears both Health and Needs You together
        fx.writeSyncState({
          'missive:acct-a': { status: 'ok', last_attempt_at: T4, last_successful_ingestion: T4 },
          'github:org-a': { status: 'ok', last_attempt_at: T4, last_successful_ingestion: T4 },
        });
        const snapRecovered = await fx.engine.syncNow(false);
        expect(snapRecovered.health.find((h) => h.id === 'vault-connector:missive')?.state).toBe('ok');
        expect(snapRecovered.counts.brokenHealth).toBe(0);
        expect(snapRecovered.counts.healthIssues).toBe(0);
        expect(snapRecovered.cards.filter((c) => c.status === 'open')).toHaveLength(0);
      } finally {
        fx.store.close();
      }
    });

    it('closes the alert of a source that the file has left out for more than a day', async () => {
      const github = (hours: number) => ({ 'github:org-a': { status: 'ok', last_attempt_at: minutesAgo(hours * 60) } });
      const fx = createFixture();
      try {
        fx.writeSyncState({ 'missive:acct-a': { status: 'unauthorized', last_attempt_at: minutesAgo(30 * 60) }, ...github(30) });
        await fx.engine.syncNow(false);
        const status = () => fx.store.getCardById('auto-health:vault-connector:missive')?.status;
        fx.writeSyncState(github(8));
        for (let round = 0; round < 3; round++) await fx.engine.syncNow(false);
        expect(status()).toBe('open');
        fx.writeSyncState(github(1));
        for (let round = 0; round < 3; round++) await fx.engine.syncNow(false);
        expect(status()).toBe('done');
      } finally {
        fx.store.close();
      }
    });

    it('does not read a file that nobody has written for a week', async () => {
      const fx = createFixture();
      const readAfter = async (days: number) => {
        fx.writeSyncState({
          'missive:acct-a': { status: 'unauthorized', last_attempt_at: minutesAgo(days * 24 * 60) },
          'github:org-a': { status: 'ok', last_successful_ingestion: minutesAgo((days + 1) * 24 * 60) },
        });
        const { vaultConnectorSnapshotRead, alertCards, failedSourcePrefixes } = await collectHealthAndUsage(fx.config, new Map());
        return [vaultConnectorSnapshotRead, alertCards.length, failedSourcePrefixes.includes('health:vault-connector:')];
      };
      try {
        expect(await readAfter(6)).toEqual([true, 1, false]);
        expect(await readAfter(8)).toEqual([false, 0, true]);
      } finally {
        fx.store.close();
      }
    });

    it('respects explicit exclusions (EXCLUDED_VAULT_SOURCES and active_scope=false / status=excluded) without sticking failures open', async () => {
      const fx = createFixture();
      try {
        // Sources in EXCLUDED_VAULT_SOURCES never produce Health failures or Needs You cards
        fx.writeSyncState({
          'granola:acct-1': { status: 'unauthorized', last_attempt_at: T2 },
          'trello:board-1': { status: 'token_expired', last_attempt_at: T2 },
          'slack:ws-1': { status: 'disconnected', last_attempt_at: T2 },
          'linear:team-1': { status: 'reauthentication_required', last_attempt_at: T2 },
          'github:org-a': { status: 'ok', last_attempt_at: T2, last_successful_ingestion: T2 },
        });
        const snapExcluded = await fx.engine.syncNow(false);
        expect(snapExcluded.counts.brokenHealth).toBe(0);
        expect(snapExcluded.health.filter((h) => h.id.startsWith('vault-connector:')).map((h) => h.id)).toEqual([
          'vault-connector:github',
        ]);
        expect(snapExcluded.cards.filter((c) => c.status === 'open')).toHaveLength(0);

        // Failing active source subsequently marked explicitly excluded (active_scope: false) clears BOTH Health and Needs You
        fx.writeSyncState({
          'missive:acct-a': { status: 'unauthorized', last_attempt_at: T2 },
          'github:org-a': { status: 'ok', last_attempt_at: T2, last_successful_ingestion: T2 },
        });
        const snapFailing = await fx.engine.syncNow(false);
        expect(snapFailing.counts.brokenHealth).toBe(1);
        expect(
          snapFailing.cards.find((c) => c.id === 'auto-health:vault-connector:missive')?.status
        ).toBe('open');

        fx.writeSyncState({
          'missive:acct-a': { status: 'excluded', active_scope: false, last_attempt_at: T3 },
          'github:org-a': { status: 'ok', last_attempt_at: T3, last_successful_ingestion: T3 },
        });
        const snapExplicitlyExcluded = await fx.engine.syncNow(false);
        expect(snapExplicitlyExcluded.health.find((h) => h.id === 'vault-connector:missive')).toBeUndefined();
        expect(snapExplicitlyExcluded.counts.brokenHealth).toBe(0);
        expect(snapExplicitlyExcluded.counts.healthIssues).toBe(0);
        expect(fx.store.getCardById('auto-health:vault-connector:missive')?.status).toBe('done');
      } finally {
        fx.store.close();
      }
    });

    it('preserves ok watermarks across partial omission so a later stale failure (T1 < T2) cannot falsely reopen', async () => {
      const fx = createFixture();
      try {
        fx.writeSyncState({
          'missive:acct-a': { status: 'ok', last_attempt_at: T2, last_successful_ingestion: T2 },
          'github:org-a': { status: 'ok', last_attempt_at: T2, last_successful_ingestion: T2 },
        });
        await fx.engine.syncNow(false);

        // Partial snapshot omits missive:acct-a
        fx.writeSyncState({
          'github:org-a': { status: 'ok', last_attempt_at: T3, last_successful_ingestion: T3 },
        });
        await fx.engine.syncNow(false);

        // Stale snapshot replays missive:acct-a failing at T1 < T2 -> must remain ok!
        fx.writeSyncState({
          'missive:acct-a': { status: 'token_expired', last_attempt_at: T1 },
          'github:org-a': { status: 'ok', last_attempt_at: T3, last_successful_ingestion: T3 },
        });
        const snapReplay = await fx.engine.syncNow(false);
        expect(snapReplay.health.find((h) => h.id === 'vault-connector:missive')?.state).toBe('ok');
        expect(snapReplay.counts.brokenHealth).toBe(0);
        expect(snapReplay.cards.filter((c) => c.status === 'open')).toHaveLength(0);
      } finally {
        fx.store.close();
      }
    });
  });

  describe('4. runT3Sql silent exit-1 error handling (question-interrupted.mjs / late-read-error)', () => {
    // These are about how the reader's process ends.
    beforeEach(() => readFixturesAsProcesses());

    function writeStub(dir: string, name: string, script: string): string {
      const bin = path.join(dir, name);
      fs.writeFileSync(bin, `#!/usr/bin/env node\n${script}\n`, { mode: 0o755 });
      return bin;
    }

    it('treats silent exit 1 with empty stdout as an error while accepting valid empty [] rows', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-t3-sql-exit-'));
      tempDirs.push(dir);
      const baseCfg = loadConfig();

      // Silent exit 1 with empty stdout and empty stderr MUST return an explicit error
      const silentExit1 = writeStub(dir, 'silent-exit-1.cjs', 'process.exit(1);');
      const silentRes = await runT3Sql({ ...baseCfg, t3HistoryBin: silentExit1 }, 'SELECT 1');
      expect(silentRes.error).toBe('t3-history sql failed');
      expect(silentRes.rows).toEqual([]);

      // Exit 2 even with '[]' stdout MUST return an explicit error
      const exit2 = writeStub(dir, 'exit-2.cjs', "process.stdout.write('[]'); process.exit(2);");
      const exit2Res = await runT3Sql({ ...baseCfg, t3HistoryBin: exit2 }, 'SELECT 1');
      expect(exit2Res.error).toBe('t3-history sql failed');
      expect(exit2Res.rows).toEqual([]);

      // Exit 1 with non-empty stderr even with '[]' stdout MUST return an explicit error
      const stderrExit1 = writeStub(
        dir,
        'stderr-exit-1.cjs',
        "process.stdout.write('[]'); process.stderr.write('database locked'); process.exit(1);"
      );
      const stderrRes = await runT3Sql({ ...baseCfg, t3HistoryBin: stderrExit1 }, 'SELECT 1');
      expect(stderrRes.error).toBe('t3-history sql failed');
      expect(stderrRes.rows).toEqual([]);

      // Valid exit 0 with stdout === '[]' returns empty rows cleanly with no error
      const exit0Empty = writeStub(dir, 'exit-0-empty.cjs', "process.stdout.write('[]'); process.exit(0);");
      const exit0Res = await runT3Sql({ ...baseCfg, t3HistoryBin: exit0Empty }, 'SELECT 1');
      expect(exit0Res.error).toBeNull();
      expect(exit0Res.rows).toEqual([]);

      // Real t3-history zero-row convention: exit 1 with empty stderr and explicit JSON '[]'
      const exit1EmptyJson = writeStub(
        dir,
        'exit-1-empty-json.cjs',
        "process.stdout.write('[]\\n'); process.exit(1);"
      );
      const exit1JsonRes = await runT3Sql({ ...baseCfg, t3HistoryBin: exit1EmptyJson }, 'SELECT 1');
      expect(exit1JsonRes.error).toBeNull();
      expect(exit1JsonRes.rows).toEqual([]);
    });
  });

  describe('5. Preserves prior valid failure timestamp across undated or invalid subsequent failures (connector-restart.mjs)', () => {
    it.each([
      { label: 'missing last_attempt_at', secondAttemptAt: undefined },
      { label: 'invalid last_attempt_at', secondAttemptAt: 'Invalid time' },
    ])('keeps outage and login card open after stale OK when second failure has $label (including across restart)', async ({ secondAttemptAt }) => {
      const fx = createFixture();
      let reopened: Store | null = null;
      try {
        fx.writeSyncState({
          'missive:acct-a': {
            status: 'unauthorized',
            last_attempt_at: minutesAgo(60),
          },
        });
        await fx.engine.syncNow(false);

        const secondReading: Record<string, unknown> = { status: 'token_expired' };
        if (secondAttemptAt !== undefined) secondReading.last_attempt_at = secondAttemptAt;
        fx.writeSyncState({ 'missive:acct-a': secondReading });
        await fx.engine.syncNow(false);

        // Restart store against the same SQLite DB before the stale OK arrives
        fx.store.close();
        reopened = new Store(fx.dbPath);
        const engine2 = fx.makeEngine(reopened);

        fx.writeSyncState({
          'missive:acct-a': {
            status: 'ok',
            last_attempt_at: minutesAgo(61),
          },
        });
        const snap = await engine2.syncNow(false);

        const missiveCheck = snap.health.find((h) => h.id === 'vault-connector:missive');
        expect(missiveCheck?.state).toBe('broken');
        expect(snap.counts.brokenHealth).toBeGreaterThanOrEqual(1);
        const loginCards = snap.cards.filter(
          (c) => c.status === 'open' && c.sourceRef === 'health:vault-connector:missive'
        );
        expect(loginCards).toHaveLength(1);

        // A recovery after the failure clears cleanly
        fx.writeSyncState({
          'missive:acct-a': {
            status: 'ok',
            last_attempt_at: minutesAgo(59),
          },
        });
        const recovered = await engine2.syncNow(false);
        expect(recovered.health.find((h) => h.id === 'vault-connector:missive')?.state).toBe('ok');
        expect(
          recovered.cards.filter((c) => c.status === 'open' && c.sourceRef === 'health:vault-connector:missive')
        ).toHaveLength(0);
      } finally {
        reopened?.close();
        try {
          fx.store.close();
        } catch {
          // already closed before restart
        }
      }
    });

    it('classifies error_code auth failures as urgent auth_grant and ignores bogus future-dated OK watermarks', async () => {
      const fx = createFixture();
      try {
        const futureIso = new Date(Date.now() + 24 * 3600_000).toISOString();
        const nowIso = new Date(Date.now() - 30_000).toISOString();

        fx.writeSyncState({
          'missive:acct-a': {
            status: 'ok',
            last_attempt_at: futureIso,
          },
        });
        const snap1 = await fx.engine.syncNow(false);
        expect(snap1.counts.brokenHealth).toBe(0);

        fx.writeSyncState({
          'missive:acct-a': {
            status: 'failed',
            error_code: 'invalid_api_key',
            last_attempt_at: nowIso,
          },
        });
        const snap2 = await fx.engine.syncNow(false);
        expect(snap2.counts.brokenHealth).toBe(1);
        const loginCards = snap2.cards.filter(
          (c) => c.status === 'open' && c.sourceRef === 'health:vault-connector:missive'
        );
        expect(loginCards).toHaveLength(1);
        expect(loginCards[0].kind).toBe('auth_grant');
        expect(loginCards[0].priority).toBe('urgent');
      } finally {
        fx.store.close();
      }
    });
  });
});
