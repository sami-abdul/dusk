import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { loadConfig } from '../config.js';
import { Store } from '../db.js';
import { createApp } from '../index.js';
import {
  maintenanceToAutomationPatch,
  OnboardingAwarePushService,
  quietHoursToPkt,
  timeZoneOffsetMinutes,
} from '../onboarding/apply.js';
import { encodeQr, qrRows, type QrMatrix } from '../onboarding/qr.js';
import { buildPairPayload, installLinksFromEnv, toStateDto } from '../onboarding/routes.js';
import {
  applyClusterOverrides,
  assertReadOnlySql,
  buildMaintenanceCandidates,
  clusterIdFor,
  OnboardingScanner,
  syntheticClusters,
} from '../onboarding/scanner.js';
import {
  alertAllows,
  coercePreferences,
  hasEstablishedUsage,
  OnboardingConflictError,
  OnboardingStore,
} from '../onboarding/store.js';
import { defaultOnboardingPreferences, onboardingStatePatchSchema, upgradeStoredMaintenance, type WorkspaceCluster } from '../onboarding/types.js';
import { rankPlans, T3_NO_ANSWER } from '../services/maintenance-plans.js';
import type { ProviderCatalogEntry } from '../services/provider-catalog.js';
import type { MachineThreadList } from '../t3-host/aggregator.js';
import { parseProviderLimits, type T3ProviderLimits } from '../t3-host/provider-limits.js';
import { PushService } from '../services/push.js';
import type { InboxCard, RuntimeConfig, SubscriptionStatus } from '../types.js';

const NOW = new Date('2026-12-20T10:00:00.000Z');
let directory: string;
const file = (name: string) => path.join(directory, name);

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-onboarding-'));
  fs.writeFileSync(file('fixture.json'), JSON.stringify({ t3EnvironmentId: 'fixture' }));
  vi.stubEnv('COMMAND_INBOX_CONFIG', file('fixture.json'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(directory, { recursive: true, force: true });
});

function testConfig(overrides: Partial<RuntimeConfig> = {}): RuntimeConfig {
  return {
    ...loadConfig(),
    t3DataDir: directory,
    t3HistoryBin: file('missing-reader'),
    t3CliBin: file('missing-cli'),
    excludeThreadTitlePatterns: ['^Morning brief$'],
    metaThreadTitlePatterns: ['^Status digest$'],
    ...overrides,
  };
}

function clockStore(start = NOW) {
  let current = new Date(start);
  const store = new Store(':memory:');
  const onboarding = new OnboardingStore(store, { now: () => current });
  return {
    store,
    onboarding,
    advance(ms: number) {
      current = new Date(current.getTime() + ms);
    },
  };
}

describe('onboarding store: install detection', () => {
  it('auto-starts a brand-new install and hides the mobile pill while onboarding is due', () => {
    const { store, onboarding } = clockStore();
    const record = onboarding.read();
    expect(record).toMatchObject({ installKind: 'fresh', status: 'not_started', currentStep: 1, autoStart: true });
    const dto = toStateDto(record, { localT3Detected: true, hostLabel: 'devbox' });
    expect(dto.shouldAutoStart).toBe(true);
    expect(dto.mobile.showPill).toBe(false);
    expect(dto.preferences).toEqual(defaultOnboardingPreferences());
    expect(dto.preferences.alerts.routineAgentTurnsMuted).toBe(true);
    store.close();
  });

  it.each([
    ['recorded T3 coverage', (s: Store) => s.setMeta('t3_coverage', '{}')],
    [
      'an audit entry',
      (s: Store) =>
        s.db
          .prepare('INSERT INTO audit_log (id, action, target_type, target_id, summary, created_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run('a1', 'resolve', 'card', 'c1', 'Resolved', NOW.toISOString()),
    ],
    ['a finished sync', (s: Store) => s.setMeta('last_synced_at', NOW.toISOString())],
    [
      'a push subscription',
      (s: Store) =>
        s.db
          .prepare('INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?)')
          .run('https://fcm.googleapis.com/x', 'k', 'a', NOW.toISOString()),
    ],
  ])('never takes over the screen of an existing install that holds %s', (_label, seed) => {
    const dbPath = file('existing.sqlite');
    const first = new Store(dbPath);
    seed(first);
    first.close();

    const store = new Store(dbPath);
    const onboarding = new OnboardingStore(store);
    const dto = toStateDto(onboarding.read(), { localT3Detected: false, hostLabel: 'devbox' });
    expect(dto.installKind).toBe('existing');
    expect(dto.shouldAutoStart).toBe(false);
    expect(dto.status).toBe('not_started');
    // Existing operators still get the gentle mobile nudge.
    expect(dto.mobile.showPill).toBe(true);
    store.close();
  });

  it('treats settings written at startup as no usage, and remembers its first answer', () => {
    const dbPath = file('fresh.sqlite');
    const store = new Store(dbPath);
    store.setMeta('automation_settings', '{}');
    expect(hasEstablishedUsage(store.db)).toBe(false);
    const onboarding = new OnboardingStore(store);
    expect(onboarding.read().installKind).toBe('fresh');
    // The first sync lands after onboarding decided. A restart must not flip the answer.
    store.setMeta('last_synced_at', NOW.toISOString());
    store.close();

    const reopened = new Store(dbPath);
    const again = new OnboardingStore(reopened);
    expect(again.read()).toMatchObject({ installKind: 'fresh', autoStart: true });
    reopened.close();
  });

  it('keeps the hours of quiet hours an earlier build committed without a zone, and pins them only once', () => {
    const dbPath = file('upgraded.sqlite');
    const earlier = new Store(dbPath);
    const before = new OnboardingStore(earlier);
    const noZone = { enabled: true, start: '23:00', end: '07:00', timezone: null };
    before.complete({ expectedVersion: before.read().version, preferences: { quietHours: noZone } });
    // An earlier build left no marker: it read these hours in PKT.
    earlier.deleteMeta('onboarding_quiet_zone_pinned');
    earlier.close();

    const upgraded = new Store(dbPath);
    const after = new OnboardingStore(upgraded);
    expect(after.committedPreferences()?.quietHours).toEqual({ ...noZone, timezone: 'Asia/Karachi' });
    // The draft is not in force: setup fills in the browser's zone when it is completed.
    expect(after.read().preferences.quietHours.timezone).toBeNull();
    // Hours committed by this build without a zone read in the server's own zone, and stay that way.
    after.complete({ expectedVersion: after.read().version, preferences: { quietHours: noZone } });
    upgraded.close();

    const restarted = new Store(dbPath);
    expect(new OnboardingStore(restarted).committedPreferences()?.quietHours).toEqual(noZone);
    restarted.close();
  });

  describe('a setup an earlier build saved in five steps', () => {
    const plan = { providerInstanceId: 'studio', model: 'small-haiku', effort: 'low' };
    /** A database as that build left it: its own step number, the plan it had picked, and no marker. */
    const earlier = (name: string, save: (onboarding: OnboardingStore) => void, step: number) => {
      const dbPath = file(name);
      const store = new Store(dbPath);
      save(new OnboardingStore(store));
      store.db.prepare('UPDATE onboarding_state SET current_step = ? WHERE id = 1').run(step);
      store.deleteMeta('onboarding_tidying_step');
      store.close();
      return dbPath;
    };
    const progress = (onboarding: OnboardingStore) => void onboarding.patch({
      currentStep: 3, maintenanceModel: plan, maintenanceConsent: { plan, profile: 'A' },
      quietHours: { start: '23:15' }, workspaceOverrides: [{ clusterId: 'ws:a', label: 'Alpha' }],
    });

    it.each([4, 5])('resumes on the tidying step once when it was left on screen %i, without the plan nobody picked', (step) => {
      const dbPath = earlier('left.sqlite', progress, step);
      const store = new Store(dbPath);
      const onboarding = new OnboardingStore(store);
      const resumed = onboarding.read();
      expect(resumed).toMatchObject({ status: 'in_progress', currentStep: 4 });
      expect(resumed.preferences).toMatchObject({
        maintenanceModel: null, maintenanceConsent: null,
        quietHours: { start: '23:15' }, workspaceOverrides: [{ clusterId: 'ws:a', label: 'Alpha' }],
      });
      // Only once: a choice made on this build and the step it reached stay after a restart.
      onboarding.patch({ currentStep: 6, maintenanceModel: plan, maintenanceConsent: { plan, profile: 'A' }, expectedVersion: resumed.version });
      store.close();
      const restarted = new Store(dbPath);
      expect(new OnboardingStore(restarted).read()).toMatchObject({ currentStep: 6, preferences: { maintenanceConsent: { plan, profile: 'A' } } });
      restarted.close();
    });

    it('stays on an earlier screen, where the plan was not agreed to either', () => {
      const store = new Store(earlier('early.sqlite', progress, 2));
      expect(new OnboardingStore(store).read()).toMatchObject({ currentStep: 2, preferences: { maintenanceModel: null, maintenanceConsent: null } });
      store.close();
    });

    it.each(['completed', 'skipped'] as const)('never opens a %s setup again', (status) => {
      const store = new Store(earlier(`${status}.sqlite`, (onboarding) => {
        progress(onboarding);
        onboarding.complete({ skipped: status === 'skipped', expectedVersion: onboarding.read().version });
      }, status === 'completed' ? 5 : 4));
      const record = new OnboardingStore(store).read();
      expect(record).toMatchObject({ status, currentStep: status === 'completed' ? 6 : 5, autoStart: false });
      expect(toStateDto(record, { localT3Detected: true, hostLabel: 'x' }).shouldAutoStart).toBe(false);
      if (status === 'completed') expect(record.committedPreferences?.maintenanceConsent).toEqual({ plan, profile: 'A' });
      store.close();
    });
  });

  it('leaves a fresh install\'s choices without a zone', () => {
    const store = new Store(':memory:');
    const onboarding = new OnboardingStore(store);
    expect(onboarding.committedPreferences()).toBeNull();
    expect(store.getMeta('onboarding_quiet_zone_pinned')).toBe('1');
    store.close();
  });

  it('lets fixtures that seed after startup keep onboarding closed', () => {
    const store = new Store(':memory:');
    const onboarding = new OnboardingStore(store, { autoStartFreshInstall: false });
    expect(onboarding.read()).toMatchObject({ installKind: 'fresh', autoStart: false });
    store.close();
  });
});

describe('onboarding store: draft, commit, replay', () => {
  it('saves drafts, merges partial edits and moves into progress', () => {
    const { store, onboarding } = clockStore();
    const before = onboarding.read();
    const after = onboarding.patch({ currentStep: 2, quietHours: { start: '23:00' }, alerts: { urgentFailures: false } });
    expect(after.status).toBe('in_progress');
    expect(after.currentStep).toBe(2);
    expect(after.version).toBe(before.version + 1);
    expect(after.preferences.quietHours).toEqual({ enabled: true, start: '23:00', end: '08:00', timezone: null });
    expect(after.preferences.alerts).toEqual({ humanBlockingAsks: true, urgentFailures: false, routineAgentTurnsMuted: true });
    // Drafts never take effect.
    expect(after.committedPreferences).toBeNull();
    store.close();
  });

  it('dismissing the mobile nudge alone does not start onboarding', () => {
    const { store, onboarding } = clockStore();
    const after = onboarding.patch({ mobileNudgeDismissed: true });
    expect(after.status).toBe('not_started');
    expect(after.mobileNudgeDismissed).toBe(true);
    store.close();
  });

  it('rejects a stale write from another window', () => {
    const { store, onboarding } = clockStore();
    const { version } = onboarding.read();
    onboarding.patch({ currentStep: 2, expectedVersion: version });
    expect(() => onboarding.patch({ currentStep: 3, expectedVersion: version })).toThrow(OnboardingConflictError);
    expect(onboarding.read().currentStep).toBe(2);
    store.close();
  });

  it('refuses a write that names no version once setup was saved, except the two that cannot undo anything', () => {
    const { store, onboarding } = clockStore();
    // The first write of a new install may leave the version out.
    const first = onboarding.patch({ currentStep: 2 });
    expect(first.version).toBe(1);
    // After that, a write without a version could undo another window's choices, so it is refused.
    expect(() => onboarding.patch({ quietHours: { start: '23:00' } })).toThrow(OnboardingConflictError);
    expect(() => onboarding.patch({ currentStep: 3 })).toThrow(OnboardingConflictError);
    expect(() => onboarding.complete({ preferences: { alerts: { urgentFailures: false } } })).toThrow(OnboardingConflictError);
    expect(() => onboarding.complete({})).toThrow(OnboardingConflictError);
    expect(onboarding.read()).toMatchObject({ version: 1, currentStep: 2, committedPreferences: null });
    expect(onboarding.read().preferences.quietHours.start).toBe(defaultOnboardingPreferences().quietHours.start);
    // Hiding the phone reminder and a skip that sends no choices cannot undo anything.
    expect(onboarding.patch({ mobileNudgeDismissed: true }).mobileNudgeDismissed).toBe(true);
    expect(onboarding.complete({ skipped: true }).record.status).toBe('skipped');
    // A skip that carries choices still needs the version.
    expect(() => onboarding.complete({ skipped: true, preferences: { alerts: { urgentFailures: false } } }))
      .toThrow(OnboardingConflictError);
    store.close();
  });

  it('keeps a finished setup finished when a window opened earlier skips afterwards', () => {
    const { store, onboarding, advance } = clockStore();
    const draft = onboarding.patch({ currentStep: 4 });
    const done = onboarding.complete({ expectedVersion: draft.version });
    advance(60_000);
    const late = onboarding.complete({ skipped: true });
    expect(late.record).toMatchObject({ status: 'completed', completedAt: done.record.completedAt });
    expect(late.record.committedPreferences).toEqual(done.committed);
    store.close();
  });

  it('commits the draft on completion and keeps the earlier commit on skip', () => {
    const { store, onboarding } = clockStore();
    const plan = { providerInstanceId: 'slot', model: 'small-model', effort: 'low' };
    const draft = onboarding.patch({ maintenanceModel: plan });
    const done = onboarding.complete({ preferences: { alerts: { humanBlockingAsks: false } }, expectedVersion: draft.version });
    expect(done.committedChanged).toBe(true);
    expect(done.record).toMatchObject({ status: 'completed', autoStart: false, currentStep: 6 });
    expect(done.committed?.maintenanceModel).toEqual(plan);
    expect(done.committed?.alerts.humanBlockingAsks).toBe(false);
    expect(done.record.completedAt).toBe(NOW.toISOString());

    const replay = onboarding.reset();
    expect(replay).toMatchObject({ status: 'not_started', currentStep: 1, autoStart: true, completedAt: null });
    // The replay starts from what is in force, which stays in force until completion. The tidying plan
    // alone is left out, so the person picks one again on its screen.
    expect(replay.preferences).toEqual({ ...done.committed, maintenanceModel: null, maintenanceConsent: null });
    expect(replay.committedPreferences).toEqual(done.committed);
    onboarding.patch({ alerts: { humanBlockingAsks: true }, expectedVersion: replay.version });
    const skipped = onboarding.complete({ skipped: true });
    expect(skipped.committedChanged).toBe(false);
    expect(skipped.record.status).toBe('skipped');
    expect(skipped.record.committedPreferences?.alerts.humanBlockingAsks).toBe(false);
    expect(toStateDto(skipped.record, { localT3Detected: true, hostLabel: 'x' }).shouldAutoStart).toBe(false);
    store.close();
  });

  it('skipping a first run commits nothing', () => {
    const { store, onboarding } = clockStore();
    const result = onboarding.complete({ skipped: true, mobileNudgeDismissed: true });
    expect(result.committed).toBeNull();
    expect(result.record).toMatchObject({ status: 'skipped', mobileNudgeDismissed: true, autoStart: false });
    store.close();
  });

  it('never writes outside its own tables', () => {
    const { store, onboarding } = clockStore();
    const tables = () =>
      Object.fromEntries(
        (store.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'onboarding_%'`).all() as {
          name: string;
        }[]).map(({ name }) => [name, store.db.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get()])
      );
    const before = tables();
    const draft = onboarding.patch({ currentStep: 3, workspaceOverrides: [{ clusterId: 'ws:a', label: 'Alpha' }] });
    onboarding.complete({ expectedVersion: draft.version });
    onboarding.reset();
    onboarding.issuePairCode(600);
    expect(tables()).toEqual(before);
    store.close();
  });

  it('reads damaged rows field by field', () => {
    const { store, onboarding } = clockStore();
    store.db
      .prepare('UPDATE onboarding_state SET draft_json = ?, status = ?, install_kind = ? WHERE id = 1')
      .run(JSON.stringify({ quietHours: { start: '25:00' }, alerts: { urgentFailures: false } }), 'bogus', 'bogus');
    const record = onboarding.read();
    expect(record.status).toBe('not_started');
    // Unknown install kind reads as existing, so a damaged row never takes over the screen.
    expect(record.installKind).toBe('existing');
    expect(record.preferences.quietHours).toEqual(defaultOnboardingPreferences().quietHours);
    expect(record.preferences.alerts.urgentFailures).toBe(false);
    store.db.prepare('UPDATE onboarding_state SET draft_json = ? WHERE id = 1').run('{not json');
    expect(onboarding.read().preferences).toEqual(defaultOnboardingPreferences());
    expect(coercePreferences(null)).toEqual(defaultOnboardingPreferences());
    store.close();
  });

  it('validates patches: times, zones, workspace names and merge loops', () => {
    const bad = [
      { quietHours: { start: '24:00' } },
      { quietHours: { timezone: 'Mars/Olympus' } },
      { currentStep: 7 },
      { workspaceOverrides: [{ clusterId: 'ws:a', label: '   ' }] },
      { workspaceOverrides: [{ clusterId: 'ws:a', label: 'x'.repeat(41) }] },
      { workspaceOverrides: [{ clusterId: 'ws:a', label: 'bad\u0007name' }] },
      { workspaceOverrides: [{ clusterId: 'ws:a', mergeInto: 'ws:a' }] },
      {
        workspaceOverrides: [
          { clusterId: 'ws:a', mergeInto: 'ws:b' },
          { clusterId: 'ws:b', mergeInto: 'ws:a' },
        ],
      },
      { maintenanceModel: { providerInstanceId: 'x y', model: 'm', effort: null } },
      { connectorIntents: { oauth: ['github'] } },
      { unknownField: true },
    ];
    for (const body of bad) expect(onboardingStatePatchSchema.safeParse(body).success, JSON.stringify(body)).toBe(false);
    // A page from an earlier build still sends rulesOnly: rules-only reads as no choice, a plan is kept.
    expect(onboardingStatePatchSchema.parse({ maintenanceModel: { rulesOnly: true } }).maintenanceModel).toBeNull();
    expect(onboardingStatePatchSchema.parse({ maintenanceModel: { rulesOnly: false, providerInstanceId: 'slot', model: 'm', effort: null } }).maintenanceModel)
      .toEqual({ providerInstanceId: 'slot', model: 'm', effort: null });
    const good = onboardingStatePatchSchema.parse({
      quietHours: { timezone: 'Europe/London' },
      workspaceOverrides: [{ clusterId: 'ws:a', label: '  Payments   API ' }],
    });
    expect(good.workspaceOverrides?.[0].label).toBe('Payments API');
  });
});

describe('onboarding store: mobile pairing codes', () => {
  it('redeems a code once, by QR token or typed short code', () => {
    const { store, onboarding } = clockStore();
    const first = onboarding.issuePairCode(600);
    expect(first.shortCode).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
    expect(first.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Only hashes are stored.
    const raw = JSON.stringify(store.db.prepare('SELECT * FROM onboarding_pair_codes').all());
    expect(raw).not.toContain(first.token);
    expect(raw).not.toContain(first.shortCode);

    expect(onboarding.redeemPairCode(first.token)).toBe(true);
    expect(onboarding.redeemPairCode(first.token)).toBe(false);
    expect(onboarding.read().mobilePaired).toBe(true);

    const second = onboarding.issuePairCode(600);
    expect(onboarding.redeemPairCode(second.shortCode.toLowerCase().replace('-', ' '))).toBe(true);
    store.close();
  });

  it('revokes older codes on reissue and refuses expired ones', () => {
    const { store, onboarding, advance } = clockStore();
    const first = onboarding.issuePairCode(600);
    const second = onboarding.issuePairCode(600);
    expect(onboarding.redeemPairCode(first.token)).toBe(false);
    expect(onboarding.activePairCode()?.id).toBe(second.id);
    advance(601_000);
    expect(onboarding.activePairCode()).toBeNull();
    expect(onboarding.redeemPairCode(second.token)).toBe(false);
    expect(onboarding.redeemPairCode('')).toBe(false);
    expect(onboarding.redeemPairCode('x'.repeat(500))).toBe(false);
    // Day-old rows are purged on the next issue.
    advance(25 * 3_600_000);
    onboarding.issuePairCode(600);
    expect((store.db.prepare('SELECT COUNT(*) AS n FROM onboarding_pair_codes').get() as { n: number }).n).toBe(1);
    expect(onboarding.read().mobilePaired).toBe(false);
    store.close();
  });

  it('marks the phone paired without making the setup window\'s draft look stale', () => {
    const { store, onboarding } = clockStore();
    const saved = onboarding.patch({ currentStep: 2, expectedVersion: 0 });
    const code = onboarding.issuePairCode(600);
    expect(onboarding.redeemPairCode(code.shortCode)).toBe(true);
    expect(onboarding.read()).toMatchObject({ mobilePaired: true, version: saved.version });
    // The setup window still holds the version it saved with, and its next save goes through.
    expect(onboarding.patch({ currentStep: 3, expectedVersion: saved.version })).toMatchObject({ currentStep: 3, mobilePaired: true });

    // A row deleted by hand is recreated before the flag is set.
    store.db.exec('DELETE FROM onboarding_state');
    expect(onboarding.redeemPairCode(onboarding.issuePairCode(600).token)).toBe(true);
    expect(onboarding.read().mobilePaired).toBe(true);
    store.close();
  });

  it('builds a payload with the host and the token, URL-encoded', () => {
    expect(buildPairPayload('https://box.example.ts.net:8470', 'abc_-1')).toBe(
      'dusk://pair?v=1&host=https%3A%2F%2Fbox.example.ts.net%3A8470&code=abc_-1'
    );
  });

  it('reads install links only from https environment values', () => {
    expect(installLinksFromEnv({})).toEqual({ appStore: null, testFlight: null, android: null });
    expect(
      installLinksFromEnv({
        DUSK_MOBILE_IOS_URL: 'https://apps.example.com/dusk',
        DUSK_MOBILE_TESTFLIGHT_URL: 'javascript:alert(1)',
        DUSK_MOBILE_ANDROID_URL: 'http://insecure.example.com',
      })
    ).toEqual({ appStore: 'https://apps.example.com/dusk', testFlight: null, android: null });
  });
});

describe('committed preferences in the running inbox', () => {
  it('maps quiet hours in the operator zone to whole PKT hours, growing the window when rounding', () => {
    const at = new Date('2026-01-15T12:00:00.000Z');
    expect(quietHoursToPkt({ enabled: true, start: '22:00', end: '08:00', timezone: null }, at, 'Asia/Karachi')).toEqual({ start: 22, end: 8 });
    // On a server kept in UTC, the same hours without a zone are five hours later in PKT.
    expect(quietHoursToPkt({ enabled: true, start: '23:00', end: '06:00', timezone: null }, at, 'UTC')).toEqual({ start: 4, end: 11 });
    expect(quietHoursToPkt({ enabled: true, start: '22:00', end: '08:00', timezone: 'Asia/Karachi' }, at)).toEqual({
      start: 22,
      end: 8,
    });
    expect(quietHoursToPkt({ enabled: true, start: '17:00', end: '03:00', timezone: 'UTC' }, at)).toEqual({ start: 22, end: 8 });
    // New York is UTC-5 in January: 22:00 there is 08:00 PKT.
    expect(quietHoursToPkt({ enabled: true, start: '22:00', end: '08:00', timezone: 'America/New_York' }, at)).toEqual({
      start: 8,
      end: 18,
    });
    // India is PKT+0:30: 22:00 IST is 21:30 PKT, rounded down; 08:00 IST is 07:30 PKT, rounded up.
    expect(quietHoursToPkt({ enabled: true, start: '22:00', end: '08:00', timezone: 'Asia/Kolkata' }, at)).toEqual({
      start: 21,
      end: 8,
    });
    expect(quietHoursToPkt({ enabled: false, start: '22:00', end: '08:00', timezone: null }, at, 'Asia/Karachi')).toEqual({ start: 0, end: 0 });
    expect(quietHoursToPkt({ enabled: true, start: '09:00', end: '09:00', timezone: null }, at, 'Asia/Karachi')).toEqual({ start: 0, end: 0 });
    // A window just short of a day rounds to the whole day, never to equal hours the gate reads as never quiet.
    const always = { start: 0, end: 24 };
    expect(quietHoursToPkt({ enabled: true, start: '22:30', end: '22:00', timezone: null }, at, 'Asia/Karachi')).toEqual(always);
    expect(quietHoursToPkt({ enabled: true, start: '00:00', end: '23:30', timezone: null }, at, 'Asia/Karachi')).toEqual(always);
    expect(quietHoursToPkt({ enabled: true, start: '22:00', end: '21:30', timezone: 'Asia/Kolkata' }, at)).toEqual(always);
    expect(quietHoursToPkt({ enabled: true, start: '23:30', end: '00:00', timezone: null }, at, 'Asia/Karachi')).toEqual({ start: 23, end: 0 });
    expect(timeZoneOffsetMinutes('America/New_York', new Date('2026-07-01T12:00:00.123Z'))).toBe(-240);
  });

  it('reads quiet hours saved without a zone in the server zone, and survives an unknown zone name', () => {
    const at = new Date('2026-01-15T12:00:00.000Z');
    // A server in UTC: 22:00 to 08:00 there is 03:00 to 13:00 PKT.
    expect(quietHoursToPkt({ enabled: true, start: '22:00', end: '08:00', timezone: null }, at, 'UTC')).toEqual({
      start: 3,
      end: 13,
    });
    // A server in New York: 22:00 to 08:00 there is 08:00 to 18:00 PKT.
    expect(quietHoursToPkt({ enabled: true, start: '22:00', end: '08:00', timezone: null }, at, 'America/New_York')).toEqual({
      start: 8,
      end: 18,
    });
    // A saved zone wins over the server zone.
    expect(quietHoursToPkt({ enabled: true, start: '22:00', end: '08:00', timezone: 'Asia/Karachi' }, at, 'UTC')).toEqual({
      start: 22,
      end: 8,
    });
    // A zone this runtime does not know falls back to the server zone instead of throwing.
    expect(quietHoursToPkt({ enabled: true, start: '22:00', end: '08:00', timezone: 'Not/AZone' }, at, 'UTC')).toEqual({
      start: 3,
      end: 13,
    });
    // With no zone anywhere, the process clock's own offset applies.
    const local = -at.getTimezoneOffset();
    const inPkt = (minutes: number) => (((minutes - local + 300) % 1440) + 1440) % 1440;
    const start = Math.floor(inPkt(22 * 60) / 60);
    const end = Math.ceil(inPkt(8 * 60) / 60) % 24;
    expect(quietHoursToPkt({ enabled: true, start: '22:00', end: '08:00', timezone: null }, at, null)).toEqual(
      start === end ? { start: 0, end: 24 } : { start, end }
    );
  });

  it('maps the maintenance choice to automation settings, and no choice leaves them alone', () => {
    expect(maintenanceToAutomationPatch(null)).toBeNull();
    expect(
      maintenanceToAutomationPatch({ providerInstanceId: 'slot', model: 'small-model', effort: 'low' })
    ).toEqual({ provider: 'slot', model: 'small-model', effort: 'low' });
  });

  it('gates Tier-1 pushes on the committed alert toggles only', async () => {
    const prefs = defaultOnboardingPreferences();
    expect(alertAllows(prefs.alerts, 'decision')).toBe(true);
    const muted = { ...prefs.alerts, humanBlockingAsks: false, urgentFailures: false };
    expect(alertAllows(muted, 'decision')).toBe(false);
    expect(alertAllows(muted, 'auth_grant')).toBe(false);
    expect(alertAllows(muted, 'outbound_draft')).toBe(false);
    expect(alertAllows(muted, 'failed_run')).toBe(false);
    expect(alertAllows(muted, 'connector_alert')).toBe(false);
    expect(alertAllows(muted, 'pr_review')).toBe(true);

    const store = new Store(':memory:');
    const config = testConfig({ quietHoursPkt: { start: 22, end: 7 } });
    let committed: ReturnType<typeof defaultOnboardingPreferences> | null = null;
    const push = new OnboardingAwarePushService(store, config, null, { still: () => true, recheck: async () => {} }, { committedPreferences: () => committed });
    const base = vi.spyOn(PushService.prototype, 'notifyForCard').mockResolvedValue(true);
    const card = { kind: 'decision' } as InboxCard;

    expect(await push.notifyForCard(card, NOW)).toBe(true);
    expect(config.quietHoursPkt).toEqual({ start: 22, end: 7 });

    committed = { ...prefs, alerts: muted };
    expect(await push.notifyForCard(card, NOW)).toBe(false);
    expect(base).toHaveBeenCalledTimes(1);

    const quiet = { enabled: true, start: '23:00', end: '06:00', timezone: null };
    committed = { ...prefs, quietHours: quiet };
    expect(await push.notifyForCard(card, NOW)).toBe(true);
    // Saved without a zone, the hours read in the server's own zone, whichever zone the tests run in.
    const serverZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(config.quietHoursPkt).toEqual(quietHoursToPkt({ ...quiet, timezone: serverZone }, NOW));
    store.close();
  });
});

// A T3 projection with the columns the scan reads.
function makeT3Db(dbFile: string): DatabaseSync {
  const db = new DatabaseSync(dbFile);
  db.exec(`
    CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT NOT NULL, deleted_at TEXT, archived_at TEXT);
    CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
      updated_at TEXT NOT NULL, archived_at TEXT, deleted_at TEXT, payload_json TEXT NOT NULL);
    CREATE TABLE orchestration_v2_projection_messages (
      message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, role TEXT NOT NULL,
      created_at TEXT NOT NULL, payload_json TEXT NOT NULL);
  `);
  const project = db.prepare('INSERT INTO projection_projects (project_id, title) VALUES (?, ?)');
  project.run('p1', 'Payments API');
  project.run('p2', 'Mobile Checkout');
  project.run('p3', 'Payments API');
  const thread = db.prepare(
    `INSERT INTO orchestration_v2_projection_threads
       (thread_id, project_id, title, updated_at, archived_at, deleted_at, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  const user = JSON.stringify({ createdBy: 'user' });
  const at = '2026-12-19T09:00:00.000Z';
  const add = (id: string, projectId: string, title: string, payload = user, archived: string | null = null, deleted: string | null = null) =>
    thread.run(id, projectId, title, at, archived, deleted, payload);
  add('t1', 'p1', 'Refund webhooks');
  add('t2', 'p1', 'Ledger export');
  add('t3', 'p1', 'Currency rounding');
  add('t4', 'p2', 'Apple Pay sheet');
  add('t5', 'p2', 'Release 4.2');
  add('t6', 'p3', 'Payouts retry');
  add('t7', 'gone', 'Loose thread');
  add('t8', 'p1', 'Morning brief');
  add('t9', 'p1', 'Old spike', user, '2026-12-01T00:00:00.000Z');
  add('t10', 'p2', 'Settled work', JSON.stringify({ createdBy: 'user', settledAt: '2026-12-10T00:00:00.000Z' }));
  add('t11', 'p2', 'Deleted', user, null, '2026-12-02T00:00:00.000Z');
  add('thread:subagent:s1', 'p1', 'Worker');
  add('thread:project:p1', 'p1', 'Project home');
  add('t12', 'p1', 'Child', JSON.stringify({ createdBy: 'user', lineage: { parentThreadId: 't1' } }));
  add('t13', 'p2', 'Scheduled', JSON.stringify({ createdBy: 'automation' }));
  const message = db.prepare(
    'INSERT INTO orchestration_v2_projection_messages (message_id, thread_id, role, created_at, payload_json) VALUES (?, ?, ?, ?, ?)'
  );
  // t3: an ask buried under a later turn, never answered.
  message.run('m1', 't3', 'user', '2026-12-19T08:00:00.000Z', '{"text":"start"}');
  message.run('m2', 't3', 'assistant', '2026-12-19T09:00:00.000Z', '{"text":"NEEDS YOU: pick a rounding mode"}');
  message.run('m3', 't3', 'assistant', '2026-12-19T09:30:00.000Z', '{"text":"Meanwhile I cleaned up tests"}');
  // t5: the ask was answered.
  message.run('m4', 't5', 'assistant', '2026-12-19T09:00:00.000Z', '{"text":"NEEDS YOU: ship 4.2?"}');
  message.run('m5', 't5', 'user', '2026-12-19T09:10:00.000Z', '{"text":"yes"}');
  message.run('m6', 't5', 'assistant', '2026-12-19T09:20:00.000Z', '{"text":"Shipping"}');
  return db;
}

const emptyStore = { listCards: () => [] as InboxCard[], listSubscriptions: () => [] as SubscriptionStatus[], getMeta: () => null };

describe('onboarding scan preview', () => {
  it('summarises T3 without writing to it, and groups threads by project', async () => {
    const t3File = file('t3.sqlite');
    const t3 = makeT3Db(t3File);
    const hash = () => crypto.createHash('sha256').update(fs.readFileSync(t3File)).digest('hex');
    const before = hash();
    const changesBefore = (t3.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    const queries: string[] = [];
    const scanner = new OnboardingScanner({
      config: testConfig(),
      store: emptyStore,
      getCatalog: async () => [],
      now: () => NOW,
      runSql: async <T>(query: string) => {
        queries.push(query);
        try {
          return { rows: t3.prepare(query).all() as T[], error: null };
        } catch (err) {
          return { rows: [], error: String(err) };
        }
      },
    });

    const preview = await scanner.preview();
    expect(preview).toMatchObject({ source: 'live', readOnly: true, t3Connected: true });
    expect(preview.totals).toEqual({
      userThreads: 7,
      buriedAsks: 1,
      excluded: { subagents: 4, settled: 1, archived: 1, filtered: 1, total: 7 },
    });
    expect(preview.clusters.map((c) => [c.id, c.label, c.threadCount, c.buriedAskCount, c.projectCount])).toEqual([
      ['ws:payments-api', 'Payments API', 4, 1, 2],
      ['ws:mobile-checkout', 'Mobile Checkout', 2, 0, 1],
      ['ws:unsorted', 'Unsorted', 1, 0, 0],
    ]);

    // Nothing in T3 changed, and every statement was a plain SELECT.
    expect((t3.prepare('SELECT total_changes() AS n').get() as { n: number }).n).toBe(changesBefore);
    t3.close();
    expect(hash()).toBe(before);
    expect(queries.length).toBeGreaterThan(0);
    for (const q of queries) expect(() => assertReadOnlySql(q)).not.toThrow();
  });

  it('serves a short-lived cache, applies overrides per request and refreshes on demand', async () => {
    let calls = 0;
    let nowMs = NOW.getTime();
    const scanner = new OnboardingScanner({
      config: testConfig(),
      store: emptyStore,
      getCatalog: async () => [],
      now: () => new Date(nowMs),
      runSql: async <T>(query: string) => {
        calls++;
        if (query.includes('GROUP BY bucket')) return { rows: [{ bucket: 'active', n: 2 }] as T[], error: null };
        return {
          rows: [
            { thread_id: 'a', project_id: 'p1', title: 'A', project_title: 'Alpha' },
            { thread_id: 'b', project_id: 'p2', title: 'B', project_title: 'Beta' },
          ] as T[],
          error: null,
        };
      },
    });
    const first = await scanner.preview();
    expect(first.source).toBe('live');
    const merged = await scanner.preview({ overrides: [{ clusterId: 'ws:beta', mergeInto: 'ws:alpha', label: 'Ignored' }] });
    expect(merged.source).toBe('cached');
    expect(merged.clusters).toEqual([
      { id: 'ws:alpha', label: 'Alpha', suggestedLabel: 'Alpha', threadCount: 2, buriedAskCount: 0, projectCount: 2, mergedFrom: ['ws:beta'] },
    ]);
    expect(calls).toBe(2);
    await scanner.preview({ refresh: true });
    expect(calls).toBe(4);
    nowMs += 21_000;
    expect((await scanner.preview()).source).toBe('live');
    expect(calls).toBe(6);
  });

  it('uses the synced inbox for buried asks once a sync has run', async () => {
    const scanner = new OnboardingScanner({
      config: testConfig(),
      store: {
        listCards: () =>
          [
            { threadId: 'a', buriedTurns: 3 },
            { threadId: 'a', buriedTurns: 1 },
            { threadId: 'b', buriedTurns: 0 },
            { threadId: 'zz', buriedTurns: 4 },
          ] as InboxCard[],
        listSubscriptions: () => [],
        getMeta: (key: string) => (key === 'last_synced_at' ? NOW.toISOString() : null),
      },
      getCatalog: async () => [],
      now: () => NOW,
      runSql: async <T>(query: string) =>
        query.includes('GROUP BY bucket')
          ? { rows: [{ bucket: 'active', n: 2 }] as T[], error: null }
          : {
              rows: [
                { thread_id: 'a', project_id: 'p1', title: 'A', project_title: 'Alpha', last_ask_at: null },
                { thread_id: 'b', project_id: 'p1', title: 'B', project_title: 'Alpha' },
              ] as T[],
              error: null,
            },
    });
    const preview = await scanner.preview();
    expect(preview.totals.buriedAsks).toBe(2);
    expect(preview.clusters[0]).toMatchObject({ id: 'ws:alpha', threadCount: 2, buriedAskCount: 2 });
  });

  it('adds every other paired machine to what the history reader reads on this device', async () => {
    const scanner = new OnboardingScanner({
      config: testConfig(),
      store: emptyStore,
      getCatalog: async () => [],
      now: () => NOW,
      machineThreads: () => [
        // This device's own stream: the reader already counts its threads.
        { environmentId: 'env-here', label: 'This laptop', state: 'read', thisDevice: true, threads: [{ id: 'a', title: 'A' }] },
        { environmentId: 'env-build', label: 'Build server', state: 'read', threads: [{ id: 'x', title: 'Fix login' }, { id: 'y', title: 'Ship docs' }] },
        { environmentId: 'env-off', label: 'Old box', state: 'off', threads: [] },
      ],
      runSql: async <T>(query: string) =>
        query.includes('GROUP BY bucket')
          ? { rows: [{ bucket: 'active', n: 1 }] as T[], error: null }
          : { rows: [{ thread_id: 'a', project_id: 'p1', title: 'A', project_title: 'Alpha' }] as T[], error: null },
    });
    const preview = await scanner.preview();
    expect(preview.source).toBe('live');
    expect(preview.clusters.map(({ id, threadCount }) => ({ id, threadCount }))).toEqual([
      { id: 'ws:build-server:machine', threadCount: 2 },
      { id: 'ws:alpha', threadCount: 1 },
    ]);
    expect(preview.totals.userThreads).toBe(3);
    expect(preview.machines).toEqual([
      { id: 'env-here', name: 'This laptop', thisDevice: true, threads: 1, state: 'read' },
      { id: 'env-build', name: 'Build server', thisDevice: false, threads: 2, state: 'read' },
      { id: 'env-off', name: 'Old box', thisDevice: false, threads: 0, state: 'off' },
    ]);
    // What a machine brought, or why it brought nothing, is in its line, so no note says it again.
    expect(preview.notes).toEqual([]);
  });

  it('keeps a machine named like a project on this device as its own workspace', async () => {
    const scanner = new OnboardingScanner({
      config: testConfig(),
      store: emptyStore,
      getCatalog: async () => [],
      now: () => NOW,
      machineThreads: () => [
        { environmentId: 'env-alpha', label: 'Alpha', state: 'read', threads: [{ id: 'x', title: 'Fix login' }, { id: 'y', title: 'Ship docs' }] },
        { environmentId: 'env-build', label: 'Build server', state: 'read', threads: [{ id: 'z', title: 'Tune backups' }] },
      ],
      runSql: async <T>(query: string) =>
        query.includes('GROUP BY bucket')
          ? { rows: [{ bucket: 'active', n: 1 }] as T[], error: null }
          : { rows: [{ thread_id: 'a', project_id: 'p1', title: 'A', project_title: 'Alpha' }] as T[], error: null },
    });
    // A name saved for the project still lands on the project, and one saved under a machine's old plain ID still finds it.
    const preview = await scanner.preview({ overrides: [{ clusterId: 'ws:alpha', label: 'Alpha app' }, { clusterId: 'ws:build-server', label: 'Builds' }] });
    expect(preview.clusters.map(({ id, label, threadCount }) => ({ id, label, threadCount }))).toEqual([
      { id: 'ws:alpha:machine', label: 'Alpha machine', threadCount: 2 },
      { id: 'ws:alpha', label: 'Alpha app', threadCount: 1 },
      { id: 'ws:build-server:machine', label: 'Builds', threadCount: 1 },
    ]);
    expect(preview.totals.userThreads).toBe(4);
    expect(preview.machines.map(({ name, threads }) => ({ name, threads })).slice(1)).toEqual([{ name: 'Alpha', threads: 2 }, { name: 'Build server', threads: 1 }]);
  });

  it('falls back to a plain thread list on an older T3, and to a sample without T3', async () => {
    const seen: string[] = [];
    const older = new OnboardingScanner({
      config: testConfig(),
      store: emptyStore,
      getCatalog: async () => [],
      runSql: async <T>(query: string) => {
        seen.push(query);
        if (query.includes('GROUP BY bucket')) return { rows: [] as T[], error: null };
        if (query.includes('orchestration_v2_projection_messages')) return { rows: [] as T[], error: 'no such table' };
        return { rows: [{ thread_id: 'a', project_id: 'p', title: 'A', project_title: 'Alpha' }] as T[], error: null };
      },
    });
    const partial = await older.preview();
    expect(partial.source).toBe('live');
    expect(partial.totals.userThreads).toBe(1);
    // Its messages cannot be read, so nobody knows how many asks are buried.
    expect(partial.totals.buriedAsks).toBeNull();
    expect(partial.notes).toEqual([]);
    expect(seen).toHaveLength(3);

    const offline = new OnboardingScanner({
      config: testConfig(),
      store: emptyStore,
      getCatalog: async () => {
        throw new Error('down');
      },
      runSql: async () => ({ rows: [], error: 't3-history sql failed' }),
    });
    const sample = await offline.preview();
    expect(sample).toMatchObject({ source: 'synthetic', t3Connected: false, readOnly: true, machines: [] });
    expect(sample.clusters.map((c) => c.label)).toEqual(['Payments API', 'Mobile Checkout', 'Design System']);
    expect(sample.totals.userThreads).toBe(15);
    // What went wrong with the plans is said on the tidying step, not among the threads.
    expect(sample.maintenance).toEqual({ candidates: [], inUse: null, profile: expect.any(String), notes: [T3_NO_ANSWER.none] });
    expect(sample.notes).toEqual([]);
  });

  it('previews the paired machines\' live threads when t3-history cannot answer', async () => {
    let lists: MachineThreadList[] = [
      { environmentId: 'env-build', label: 'Build server', state: 'read', threads: [{ id: 'a', title: 'Fix login' }, { id: 'b', title: 'Morning brief' }] },
      { environmentId: 'env-lab', label: 'Home lab', state: 'read', threads: [{ id: 'c', title: 'Upgrade disks' }, { id: 'd', title: 'Tune backups' }] },
      { environmentId: 'env-idle', label: 'Laptop', state: 'sending', threads: [] },
    ];
    const scanner = new OnboardingScanner({
      config: testConfig(),
      store: emptyStore,
      getCatalog: async () => [],
      runSql: async () => ({ rows: [], error: 't3-history sql failed' }),
      machineThreads: () => lists,
      cacheTtlMs: 0,
    });
    const preview = await scanner.preview();
    expect(preview).toMatchObject({ source: 'live', t3Connected: true, readOnly: true });
    expect(preview.clusters.map(({ id, label, threadCount, buriedAskCount }) => ({ id, label, threadCount, buriedAskCount }))).toEqual([
      { id: 'ws:home-lab:machine', label: 'Home lab', threadCount: 2, buriedAskCount: 0 },
      { id: 'ws:build-server:machine', label: 'Build server', threadCount: 1, buriedAskCount: 0 },
    ]);
    expect(preview.totals).toEqual({
      userThreads: 3, buriedAsks: null, excluded: { subagents: 0, settled: 0, archived: 0, filtered: 1, total: 1 },
    });
    // Each machine has the threads that count, without the ones hidden by their title.
    expect(preview.machines).toEqual([
      { id: 'env-build', name: 'Build server', thisDevice: false, threads: 1, state: 'read' },
      { id: 'env-lab', name: 'Home lab', thisDevice: false, threads: 2, state: 'read' },
      { id: 'env-idle', name: 'Laptop', thisDevice: false, threads: 0, state: 'sending' },
    ]);
    expect(preview.notes).toEqual([]);
    // Merges still apply to the machines' clusters.
    const merged = await scanner.preview({ overrides: [{ clusterId: 'ws:build-server', mergeInto: 'ws:home-lab' }] });
    expect(merged.clusters).toMatchObject([{ id: 'ws:home-lab:machine', threadCount: 3, mergedFrom: ['ws:build-server:machine'] }]);

    // The machine still sending holds none of the lists that arrived back.
    expect(preview.connecting).toBeUndefined();

    // A paired machine that has listed nothing yet, however long it takes: its threads are on the way, never the sample.
    lists = [{ environmentId: 'env-idle', label: 'Laptop', state: 'sending', threads: [] }];
    expect(await scanner.preview({ refresh: true })).toMatchObject({ source: 'live', connecting: true, t3Connected: false, clusters: [] });

    // A connected T3 with no threads is an empty T3, not a reason to show the sample.
    lists = [{ environmentId: 'env-idle', label: 'Laptop', state: 'read', threads: [] }];
    const empty = await scanner.preview({ refresh: true });
    expect(empty).toMatchObject({ source: 'live', t3Connected: true, clusters: [], totals: { userThreads: 0, buriedAsks: null } });
    expect(empty.notes.join(' ')).toMatch(/no threads yet/);
  });

  it('Rule 3: never shows the sample once a machine is paired, whatever the reader does or how long the machine takes', async () => {
    let lists: MachineThreadList[] = [];
    let reads = true;
    // A reader that answers every query with no rows: trusted only while it passes its check.
    const scanner = new OnboardingScanner({
      config: testConfig(),
      store: emptyStore,
      getCatalog: async () => [],
      runSql: async () => ({ rows: [], error: null }),
      readerReads: async () => reads,
      machineThreads: () => lists,
      cacheTtlMs: 60_000,
    });
    // Nothing paired and nothing read: the sample, and it is never kept.
    reads = false;
    expect(await scanner.preview()).toMatchObject({ source: 'synthetic' });

    const machine = (state: MachineThreadList['state'], threads: string[] = [], label = 'Build server'): MachineThreadList => ({
      environmentId: 'env-' + label, label, state, threads: threads.map((id) => ({ id, title: 'Thread ' + id })),
    });
    const states: Record<string, { lists: MachineThreadList[]; expect: object }> = {
      'connecting, nothing listed yet': { lists: [machine('sending')], expect: { source: 'live', connecting: true, clusters: [] } },
      'online and empty': { lists: [machine('read')], expect: { source: 'live', t3Connected: true, totals: { userThreads: 0 } } },
      'online with a thread': { lists: [machine('read', ['a'])], expect: { source: 'live', totals: { userThreads: 1 } } },
      'offline with a thread it sent before': { lists: [machine('offline', ['a'])], expect: { source: 'live', totals: { userThreads: 1 } } },
      'online with a thread beside one still connecting': {
        lists: [machine('read', ['a']), machine('sending', [], 'Home lab')], expect: { source: 'live', totals: { userThreads: 1 } },
      },
    };
    for (const [name, state] of Object.entries(states)) {
      lists = state.lists;
      // An ordinary read first, as a screen that opened before the pairing makes, then a fresh one.
      for (const refresh of [false, true]) {
        expect((await scanner.preview({ refresh })).source, name).not.toBe('synthetic');
      }
      // A reader that fails its check is not read, even when it answers: the machines' lists are.
      reads = false;
      expect(await scanner.preview({ refresh: true }), name).toMatchObject(state.expect);
      // A reader that passes its check is read, so its answer stands, and it is never the sample.
      reads = true;
      expect((await scanner.preview({ refresh: true })).source, name).not.toBe('synthetic');
      reads = false;
    }
  });

  it('never shows the sample while a paired machine is still sending its threads, and never reuses that scan', async () => {
    let lists: MachineThreadList[] = [
      { environmentId: 'env-new', label: 'Build server', state: 'sending', threads: [] },
    ];
    const scanner = new OnboardingScanner({
      config: testConfig(),
      store: emptyStore,
      getCatalog: async () => [],
      runSql: async () => ({ rows: [], error: 't3-history sql failed' }),
      machineThreads: () => lists,
      cacheTtlMs: 60_000,
    });
    const waiting = await scanner.preview({ refresh: true });
    expect(waiting).toMatchObject({ source: 'live', connecting: true, t3Connected: false, clusters: [], totals: { userThreads: 0 } });
    expect(waiting.machines).toEqual([{ id: 'env-new', name: 'Build server', thisDevice: false, threads: 0, state: 'sending' }]);
    expect(waiting.notes).toEqual([]);

    // Its list arrives: the next read, even one that takes a cached answer, shows it.
    lists = [{ environmentId: 'env-new', label: 'Build server', state: 'read',
      threads: [{ id: 'a', title: 'Fix login' }] }];
    const arrived = await scanner.preview();
    expect(arrived).toMatchObject({ source: 'live', t3Connected: true, totals: { userThreads: 1 } });
    expect(arrived.connecting).toBeUndefined();
    expect((await scanner.preview()).source).toBe('cached');

    // One machine has listed its threads and another is still connecting: the list that arrived is
    // the result, and it names the other, so a machine that stays offline never hides it.
    lists = [...lists, { environmentId: 'env-lab', label: 'Home lab', state: 'sending', threads: [] }];
    const partial = await scanner.preview({ refresh: true });
    expect(partial).toMatchObject({ source: 'live', t3Connected: true, totals: { userThreads: 1 } });
    expect(partial.connecting).toBeUndefined();
    expect(partial.machines).toMatchObject([{ name: 'Build server', threads: 1, state: 'read' }, { name: 'Home lab', threads: 0, state: 'sending' }]);
    // An ordinary read never reuses it either while the other still sends, nor once that one's list is here.
    expect(await scanner.preview()).toMatchObject({ source: 'live', totals: { userThreads: 1 } });
    lists = [lists[0], { ...lists[1], state: 'read', threads: [{ id: 'b', title: 'Tune backups' }] }];
    expect(await scanner.preview()).toMatchObject({
      source: 'live', totals: { userThreads: 2 }, machines: [{ name: 'Build server', threads: 1 }, { name: 'Home lab', threads: 1, state: 'read' }],
    });
    // A machine that went offline keeps the threads it sent, and an ordinary read says that it is offline.
    lists = [lists[0], { ...lists[1], state: 'offline' }];
    expect(await scanner.preview()).toMatchObject({
      source: 'live', totals: { userThreads: 2 }, machines: [{ state: 'read' }, { name: 'Home lab', threads: 1, state: 'offline' }],
    });
    expect((await scanner.preview()).source).toBe('cached');
  });

  it('reads again on a refresh while a scan that began before a machine was paired still runs', async () => {
    let lists: MachineThreadList[] = [];
    let release!: () => void;
    const slow = new Promise<void>((resolve) => { release = resolve; });
    let catalogs = 0;
    const scanner = new OnboardingScanner({
      config: testConfig(),
      store: emptyStore,
      // The first scan reads the machine lists at once and waits on the model list.
      getCatalog: async () => { if (catalogs++ === 0) await slow; return []; },
      runSql: async () => ({ rows: [], error: 't3-history sql failed' }),
      machineThreads: () => lists,
      cacheTtlMs: 60_000,
    });
    const before = scanner.preview();
    await new Promise((resolve) => setTimeout(resolve, 20));
    lists = [{ environmentId: 'env-new', label: 'Build server', state: 'read',
      threads: [{ id: 'a', title: 'Fix login' }] }];
    const after = await scanner.preview({ refresh: true });
    expect(after).toMatchObject({ source: 'live', totals: { userThreads: 1 } });
    release();
    expect((await before).source).toBe('synthetic');
    // The older scan ends last, and the newer one is what stays.
    expect(await scanner.preview()).toMatchObject({ source: 'cached', totals: { userThreads: 1 } });
  });

  it('never lets an ordinary read join or reuse a scan from before a pairing or a change in Connections', async () => {
    let lists: MachineThreadList[] = [];
    let release!: () => void;
    const slow = new Promise<void>((resolve) => { release = resolve; });
    let catalogs = 0;
    const scanner = new OnboardingScanner({
      config: testConfig(),
      store: emptyStore,
      // The scan that starts before the pairing waits on the model list, as a slow `t3 mcp url` makes it.
      getCatalog: async () => { if (catalogs++ === 0) await slow; return []; },
      runSql: async () => ({ rows: [], error: 't3-history sql failed' }),
      machineThreads: () => lists,
      cacheTtlMs: 60_000,
    });
    const before = scanner.preview();
    await new Promise((resolve) => setTimeout(resolve, 20));
    lists = [{ environmentId: 'env-new', label: 'Build server', state: 'read',
      threads: [{ id: 'a', title: 'Fix login' }] }];
    // An ordinary read after the pairing, as a screen that opened before it makes, scans again.
    const after = scanner.preview();
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    expect(await after).toMatchObject({ source: 'live', totals: { userThreads: 1 } });
    expect((await before).source).toBe('synthetic');
    expect(await scanner.preview()).toMatchObject({ source: 'cached', totals: { userThreads: 1 } });

    // Turned off in Connections: the kept scan, which listed its thread, is not reused.
    lists = [{ environmentId: 'env-new', label: 'Build server', state: 'off', threads: [] }];
    const off = await scanner.preview();
    expect(off).toMatchObject({ source: 'live', t3Connected: false, clusters: [], totals: { userThreads: 0 } });
    expect(off.machines).toMatchObject([{ name: 'Build server', threads: 0, state: 'off' }]);
  });

  it.each([
    ['another machine', false, 'read', 'offline'], ['this device', true, 'read', 'offline'], ['this device', true, 'offline', 'read'],
  ] as const)('never keeps a scan that found %s in another state than when it started (%s, %s to %s)', async (_label, thisDevice, first, found) => {
    const machine = (state: MachineThreadList['state'], label = 'Home lab'): MachineThreadList => ({
      environmentId: 'env-lab', label, state, thisDevice, threads: [{ id: 'a', title: 'Fix login' }],
    });
    let lists = [machine(first)];
    let drops = true;
    const scanner = new OnboardingScanner({
      config: testConfig(),
      store: emptyStore,
      getCatalog: async () => [],
      runSql: async () => ({ rows: [], error: 't3-history sql failed' }),
      machineThreads: () => lists,
      // The machine changes its state just before the first scan reads its list.
      machinesSettled: async () => { if (drops) lists = [machine(found)]; drops = false; },
      cacheTtlMs: 60_000,
    });
    expect((await scanner.preview()).machines).toMatchObject([{ state: found }]);
    // Back in the state it had when that scan started: an ordinary read says so.
    lists = [machine(first)];
    expect(await scanner.preview()).toMatchObject({ source: 'live', machines: [{ state: first }] });
    expect((await scanner.preview()).source).toBe('cached');
    // Renamed in Connections: an ordinary read has the new name.
    lists = [machine(first, 'Rack')];
    expect(await scanner.preview()).toMatchObject({ source: 'live', machines: [{ name: 'Rack' }], clusters: [{ label: 'Rack' }] });
  });

  it('never names a workspace after a machine that brought no threads', async () => {
    const scanner = new OnboardingScanner({
      config: testConfig(),
      store: emptyStore,
      getCatalog: async () => [],
      runSql: async () => ({ rows: [], error: 't3-history sql failed' }),
      machineThreads: () => [
        { environmentId: 'env-old', label: 'Mac Mini', state: 'off', threads: [] },
        { environmentId: 'env-new', label: 'mac-mini', state: 'read', threads: [{ id: 'a', title: 'Fix login' }] },
      ],
    });
    expect((await scanner.preview()).clusters).toMatchObject([{ label: 'mac-mini', threadCount: 1 }]);
  });

  it.each([['with', true], ['without', false]] as const)('tells a machine that is signed out from one that is turned off, %s the history reader', async (_label, reads) => {
    const machine = (label: string, state: MachineThreadList['state'], threads = 0): MachineThreadList => ({
      environmentId: 'env-' + label, label, state, threads: Array.from({ length: threads }, (_, n) => ({ id: label + n, title: 'Thread ' + n })),
    });
    let lists = [machine('Home lab', 'signed_out')];
    const scanner = new OnboardingScanner({
      config: testConfig(),
      store: emptyStore,
      getCatalog: async () => [],
      runSql: async () => ({ rows: [], error: null }),
      readerReads: async () => reads,
      machineThreads: () => lists,
    });
    const others = (preview: Awaited<ReturnType<typeof scanner.preview>>) =>
      preview.machines.filter((m) => !m.thisDevice).map(({ name, threads, state }) => ({ name, threads, state }));
    // Nothing more comes by itself, so the import step is not told to wait for it.
    const alone = await scanner.preview();
    expect(alone).toMatchObject({ source: 'live', t3Connected: reads, totals: { userThreads: 0 }, notes: [] });
    expect(alone.connecting).toBeUndefined();
    expect(others(alone)).toEqual([{ name: 'Home lab', threads: 0, state: 'signed_out' }]);
    lists = [machine('Home lab', 'signed_out'), machine('Build server', 'sending')];
    expect(others(await scanner.preview())).toEqual([
      { name: 'Build server', threads: 0, state: 'sending' }, { name: 'Home lab', threads: 0, state: 'signed_out' },
    ]);
    // It sent its list before, so its threads count.
    lists = [machine('Home lab', 'signed_out', 2)];
    const before = await scanner.preview();
    expect(before.totals.userThreads).toBe(2);
    expect(others(before)).toEqual([{ name: 'Home lab', threads: 2, state: 'signed_out' }]);
    lists = [machine('Home lab', 'off')];
    expect(others(await scanner.preview())).toEqual([{ name: 'Home lab', threads: 0, state: 'off' }]);
  });

  it('leaves this device out while it is turned off in Connections, as the inbox does', async () => {
    const scanner = new OnboardingScanner({
      config: testConfig(),
      store: emptyStore,
      getCatalog: async () => [],
      runSql: async <T>() => ({ rows: [{ bucket: 'active', n: 12 }] as unknown as T[], error: null }),
      machineThreads: () => [
        { environmentId: 'env-lab', label: 'Home lab', state: 'read', threads: [{ id: 'a', title: 'Fix login' }] },
        { environmentId: 'env-here', label: 'Laptop', thisDevice: true, state: 'off', threads: [] },
      ],
    });
    const preview = await scanner.preview();
    expect(preview).toMatchObject({ source: 'live', totals: { userThreads: 1 } });
    expect(preview.machines).toEqual([
      { id: 'env-here', name: 'Laptop', thisDevice: true, threads: 0, state: 'off' },
      { id: 'env-lab', name: 'Home lab', thisDevice: false, threads: 1, state: 'read' },
    ]);
    expect(preview.notes).toEqual([]);
  });

  it.each([['off', 'read', 'off'], ['on', 'off', 'read']] as const)('goes by whether this device is on when a scan reads the machines, also when it is turned %s meanwhile', async (_label, first, then) => {
    const device = (state: MachineThreadList['state']): MachineThreadList => ({
      environmentId: 'env-here', label: 'Laptop', thisDevice: true, state,
      threads: state === 'off' ? [] : [{ id: 'a', title: 'Fix login' }],
    });
    let lists = [device(first)];
    const runSql = async <T>(query: string) =>
      query.includes('GROUP BY bucket')
        ? { rows: [{ bucket: 'active', n: 1 }] as unknown as T[], error: null }
        : { rows: [{ thread_id: 'a', project_id: 'p1', title: 'Fix login', project_title: 'Alpha' }] as unknown as T[], error: null };
    const scanner = new OnboardingScanner({
      config: testConfig(),
      store: emptyStore,
      getCatalog: async () => [],
      runSql,
      machineThreads: () => lists,
      machinesSettled: async () => { lists = [device(then)]; },
      cacheTtlMs: 60_000,
    });
    // On, its threads come from the history reader, by project. Off, none of them count.
    const expected = then === 'off'
      ? { totals: { userThreads: 0 }, machines: [{ state: 'off', threads: 0 }], clusters: [] }
      : { totals: { userThreads: 1 }, machines: [{ state: 'read', threads: 1 }], clusters: [{ id: 'ws:alpha' }] };
    expect(await scanner.preview()).toMatchObject({ source: 'live', ...expected });
    expect(await scanner.preview()).toMatchObject({ source: 'cached', ...expected });
  });

  it('refuses any statement that could write', () => {
    for (const sql of [
      'UPDATE orchestration_v2_projection_threads SET title = 1',
      "SELECT 1; DELETE FROM projection_projects",
      'WITH x AS (SELECT 1) INSERT INTO t SELECT * FROM x',
      'ATTACH DATABASE "/tmp/x" AS y',
      'PRAGMA writable_schema = 1',
      'REPLACE INTO t VALUES (1)',
      'select 1 from t where 1 = 1 ; drop table t',
    ]) {
      expect(() => assertReadOnlySql(sql), sql).toThrow();
    }
    expect(() => assertReadOnlySql("SELECT 'DELETE; UPDATE', updated_at FROM t WHERE title LIKE '%DROP%'")).not.toThrow();
  });

  it('applies renames and merge chains, ignoring merges into clusters that are gone', () => {
    const clusters: WorkspaceCluster[] = syntheticClusters();
    const out = applyClusterOverrides(clusters, [
      { clusterId: 'ws:design-system', label: 'Design', mergeInto: 'ws:mobile-checkout' },
      { clusterId: 'ws:mobile-checkout', mergeInto: 'ws:payments-api' },
      { clusterId: 'ws:payments-api', label: 'Payments' },
      { clusterId: 'ws:missing', label: 'Nope' },
    ]);
    expect(out).toEqual([
      {
        id: 'ws:payments-api',
        label: 'Payments',
        suggestedLabel: 'Payments API',
        threadCount: 15,
        buriedAskCount: 4,
        projectCount: 3,
        mergedFrom: ['ws:design-system', 'ws:mobile-checkout'],
      },
    ]);
    // The input is not mutated.
    expect(clusters[0].label).toBe('Payments API');
    expect(applyClusterOverrides(clusters, [{ clusterId: 'ws:design-system', mergeInto: 'ws:gone' }])).toHaveLength(3);
    expect(clusterIdFor('  Payments API ')).toBe('ws:payments-api');
    expect(clusterIdFor('日本語')).toMatch(/^ws:h-[0-9a-f]{12}$/);
  });
});

function provider(id: string, driver: string, models: string[], overrides: Partial<ProviderCatalogEntry> = {}): ProviderCatalogEntry {
  return {
    providerInstanceId: id,
    driver,
    displayName: id.toUpperCase(),
    shortBadge: id.slice(0, 2).toUpperCase(),
    accentColor: null,
    enabled: true,
    status: 'ok',
    models: models.map((m) => ({
      id: m,
      label: m,
      options: [
        {
          id: 'effort',
          label: 'Effort',
          defaultValue: 'high',
          values: ['low', 'medium', 'high'].map((value) => ({ value, label: value })),
        },
      ],
    })),
    ...overrides,
  };
}

function subscription(providerId: string, fiveHourPct: number | null, sevenDayPct: number | null, extra: Partial<SubscriptionStatus> = {}) {
  return {
    id: providerId,
    name: providerId,
    provider: 'claude',
    providerId,
    state: 'can_serve',
    canServe: true,
    quotaExhausted: false,
    fiveHourPct,
    sevenDayPct,
    fiveHourResetsAt: null,
    sevenDayResetsAt: null,
    runs24h: 0,
    failedRuns24h: 0,
    routingOrder: null,
    isLastResort: false,
    updatedAt: NOW.toISOString(),
    ...extra,
  } as SubscriptionStatus;
}

describe('the plans tidying can run on', () => {
  const providers = [
    provider('busy', 'claudeAgent', ['big-model', 'small-haiku']),
    provider('roomy', 'codex', ['gpt-large', 'gpt-mini']),
    provider('empty', 'claude', ['x-model']),
    provider('other', 'antigravity', ['gem-flash']),
    provider('off', 'claudeAgent', ['m'], { enabled: false }),
    provider('gone', 'claudeAgent', ['m'], { status: 'signed_out' }),
    provider('nobin', 'claudeAgent', ['m']),
  ];
  const subs = [subscription('busy', 80, 40), subscription('roomy', 10, 30), subscription('empty', 20, 20, { quotaExhausted: true })];
  const canRun = (id: string) => id !== 'nobin';
  const build = (t3: T3ProviderLimits[] | null = null, subscriptions = subs) =>
    buildMaintenanceCandidates({ providers, t3, subscriptions, canRun });

  it('offers every provider that can run maintenance, with the kit as the fallback for quota', () => {
    const candidates = build();
    expect(candidates.map((c) => c.providerInstanceId)).toEqual(['busy', 'roomy', 'empty', 'gone']);
    expect(candidates[0]).toMatchObject({
      recommendedModel: 'small-haiku',
      recommendedEffort: 'low',
      effortOptionId: 'effort',
      // Low on room still serves; it only ranks lower.
      quota: { headroomPct: 20, healthy: true, exhausted: false, source: 'kit' },
    });
    expect(candidates[1]).toMatchObject({ recommendedModel: 'gpt-mini', quota: { headroomPct: 70, healthy: true } });
    expect(candidates[2].quota).toMatchObject({ exhausted: true, healthy: false });
    expect(candidates[3].quota).toMatchObject({ healthy: false, note: 'Signed out in T3', headroomPct: null });
  });

  it('reads quota and health from T3 first', () => {
    const t3: T3ProviderLimits[] = [
      { instanceId: 'busy', driver: 'claudeAgent', enabled: true, status: 'ready', auth: 'authenticated', limits: {
        windows: [
          { kind: 'session', label: '5h', usedPercent: 12, resetsAt: null },
          { kind: 'weekly', label: 'Week', usedPercent: 40, resetsAt: null },
        ], needsUsageAccess: false, unavailable: null } },
      { instanceId: 'roomy', driver: 'codex', enabled: true, status: 'ready', auth: 'authenticated', limits: {
        windows: [], needsUsageAccess: true, unavailable: null } },
      { instanceId: 'empty', driver: 'claude', enabled: true, status: 'error', auth: 'authenticated', limits: null },
      // T3 says this one is signed in, whatever the catalog last thought.
      { instanceId: 'gone', driver: 'claudeAgent', enabled: true, status: 'ready', auth: 'authenticated', limits: {
        windows: [], needsUsageAccess: false, unavailable: 'unsupported' } },
    ];
    const [busy, roomy, empty, gone] = build(t3, []);
    expect(busy.quota).toMatchObject({ source: 't3', headroomPct: 60, fiveHourUsedPct: 12, sevenDayUsedPct: 40, healthy: true, note: null });
    expect(roomy.quota).toMatchObject({ source: null, headroomPct: null, healthy: true, note: 'T3 needs usage access' });
    expect(empty.quota).toMatchObject({ healthy: false, note: 'T3 reports an error' });
    expect(gone.quota).toMatchObject({ healthy: true, note: 'T3 has no usage for it' });
    // The kit fills in only where T3 has no windows.
    expect(build(t3)[1].quota).toMatchObject({ source: 'kit', headroomPct: 70 });
    // A window at 100% is out of room, and T3's signed-out state stops a plan.
    const full = build([{ ...t3[0], limits: { ...t3[0].limits!, windows: [{ kind: 'weekly', label: 'Week', usedPercent: 100, resetsAt: null }] } }], []);
    expect(full[0].quota).toMatchObject({ exhausted: true, healthy: false, headroomPct: 0 });
    expect(build([{ ...t3[0], auth: 'unauthenticated' }], [])[0].quota).toMatchObject({ healthy: false, note: 'Signed out in T3' });
  });

  it('never calls a plan out of room when nobody has its numbers', () => {
    const candidates = build(null, []);
    expect(candidates.filter((c) => c.quota.healthy).map((c) => c.providerInstanceId)).toEqual(['busy', 'roomy', 'empty']);
    expect(candidates[0].quota).toMatchObject({ headroomPct: null, exhausted: false, note: 'Connect T3 to see room' });
    expect(build([], [])[0].quota.note).toBe('No usage reading yet');
    // A paired T3 that is only offline is never asked to be paired.
    const offline = buildMaintenanceCandidates({ providers, t3: null, connected: true, subscriptions: [], canRun });
    expect(offline[0].quota.note).toBe('No usage reading yet');
  });

  it('lists the thinking levels of each model, with the lightest one recommended', () => {
    const [plan] = buildMaintenanceCandidates({
      providers: [provider('mixed', 'claudeAgent', ['big-model', 'small-haiku'], { models: [
        { id: 'big-model', label: 'Big', options: [{ id: 'effort', label: 'Effort', defaultValue: 'high', values: [
          { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }] }] },
        { id: 'small-haiku', label: 'Small', options: [] },
      ] })],
      t3: null, subscriptions: [], canRun: () => true,
    });
    expect(plan).toMatchObject({ recommendedModel: 'small-haiku', recommendedEffort: null, effortChoices: [] });
    expect(plan.models).toEqual([
      { id: 'big-model', label: 'Big', efforts: [{ value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }], recommendedEffort: 'medium' },
      { id: 'small-haiku', label: 'Small', efforts: [], recommendedEffort: null },
    ]);
  });

  it('says when a plan that is out of room has room again, once every full window says so', () => {
    const at = (kind: 'session' | 'weekly', usedPercent: number, resetsAt: string | null) => ({ kind, label: kind, usedPercent, resetsAt });
    const resets = (...windows: ReturnType<typeof at>[]) => build([{
      instanceId: 'busy', driver: 'claudeAgent', enabled: true, status: 'ready', auth: 'authenticated',
      limits: { windows, needsUsageAccess: false, unavailable: null },
    }], [])[0].quota.resetsAt;
    expect(resets(at('session', 100, '2026-08-01T10:00:00.000Z'), at('weekly', 100, '2026-08-04T10:00:00.000Z'))).toBe('2026-08-04T10:00:00.000Z');
    // A window with room left does not hold it back, and one that does not say when leaves it unknown.
    expect(resets(at('session', 100, '2026-08-01T10:00:00.000Z'), at('weekly', 60, '2026-08-04T10:00:00.000Z'))).toBe('2026-08-01T10:00:00.000Z');
    expect(resets(at('session', 100, '2026-08-01T10:00:00.000Z'), at('weekly', 100, null))).toBeNull();
    expect(resets(at('session', 40, '2026-08-01T10:00:00.000Z'))).toBeNull();
  });

  it('ranks known room first, then unknown room, then low room, then plans that cannot serve', () => {
    const t3: T3ProviderLimits[] = [
      { instanceId: 'roomy', driver: 'codex', enabled: true, status: 'ready', auth: 'authenticated', limits: null },
    ];
    const ranked = rankPlans(build(t3, [subscription('busy', 80, 40), subscription('empty', 5, 5)]));
    expect(ranked.map((c) => c.providerInstanceId)).toEqual(['empty', 'roomy', 'busy', 'gone']);
  });
});

describe('reading provider limits from T3', () => {
  it('keeps only status, sign-in and usage windows from server.getConfig', () => {
    const parsed = parseProviderLimits({
      environment: { environmentId: 'env' },
      providers: [
        {
          instanceId: 'claudeAgent', driver: 'claudeAgent', enabled: true, status: 'ready',
          auth: { status: 'authenticated', email: 'someone@example.invalid' },
          usageLimits: {
            checkedAt: '2026-12-22T00:00:00.000Z', credentialFingerprint: 'fingerprint-value',
            windows: [
              { id: 'w1', kind: 'session', label: 'Session', usedPercent: 33.4 },
              { id: 'w2', kind: 'odd', label: 'Odd', usedPercent: 140, resetsAt: '2026-12-23T00:00:00.000Z' },
              { id: 'bad', kind: 'weekly', label: 'Bad' },
            ],
          },
        },
        { instanceId: 'codex', driver: 'codex', enabled: true, status: 'warning', auth: { status: 'unknown' },
          usageLimits: { checkedAt: 'x', windows: [], unavailable: { reason: 'probeFailed', message: 'detail' } } },
        { driver: 'missing-id' },
      ],
    });
    expect(parsed).toEqual([
      { instanceId: 'claudeAgent', driver: 'claudeAgent', enabled: true, status: 'ready', auth: 'authenticated', limits: {
        windows: [
          { kind: 'session', label: 'Session', usedPercent: 33.4, resetsAt: null },
          { kind: 'other', label: 'Odd', usedPercent: 100, resetsAt: '2026-12-23T00:00:00.000Z' },
        ], needsUsageAccess: false, unavailable: null } },
      { instanceId: 'codex', driver: 'codex', enabled: true, status: 'warning', auth: 'unknown', limits: {
        windows: [], needsUsageAccess: false, unavailable: 'probeFailed' } },
    ]);
    expect(JSON.stringify(parsed)).not.toMatch(/fingerprint|example\.invalid/);
    expect(parseProviderLimits({ nope: true })).toEqual([]);
  });
});

describe('stored maintenance choices from earlier builds', () => {
  it('reads rules-only as no choice and keeps a subscription choice', () => {
    expect(upgradeStoredMaintenance({ rulesOnly: true })).toBeNull();
    expect(upgradeStoredMaintenance({ rulesOnly: false, providerInstanceId: 'slot', model: 'm', effort: null }))
      .toEqual({ providerInstanceId: 'slot', model: 'm', effort: null });
    expect(upgradeStoredMaintenance(null)).toBeNull();
  });
});

/** Reads a version 1 to 6 symbol back: format bits, codewords, Reed-Solomon check and the byte payload. */
function decodeSmallQr(m: QrMatrix): string {
  const { size, version, modules } = m;
  const dark = (x: number, y: number) => modules[y][x];
  // Format bits around the top-left finder, least significant first, then the BCH check.
  const formatBit = (i: number) =>
    i <= 5 ? dark(8, i) : i === 6 ? dark(8, 7) : i === 7 ? dark(8, 8) : i === 8 ? dark(7, 8) : dark(14 - i, 8);
  let format = 0;
  for (let i = 0; i < 15; i++) if (formatBit(i)) format |= 1 << i;
  const raw = format ^ 0x5412;
  let rem = raw >> 10;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
  expect(((raw >> 10) << 10) | (rem & 0x3ff)).toBe(raw);
  const eccBits = raw >> 13;
  const mask = (raw >> 10) & 7;
  expect(mask).toBe(m.mask);
  expect({ 1: 'L', 0: 'M', 3: 'Q', 2: 'H' }[eccBits]).toBe(m.errorCorrection);

  const align = version === 1 ? [] : [6, 4 * version + 10];
  const isFunction = (x: number, y: number) => {
    if (x === 6 || y === 6) return true;
    if ((x < 9 && y < 9) || (x >= size - 8 && y < 9) || (x < 9 && y >= size - 8)) return true;
    for (const ay of align)
      for (const ax of align) {
        if ((ax === 6 && ay === 6) || (ax === 6 && ay === size - 7) || (ax === size - 7 && ay === 6)) continue;
        if (Math.abs(x - ax) <= 2 && Math.abs(y - ay) <= 2) return true;
      }
    return false;
  };
  const masks = [
    (x: number, y: number) => (x + y) % 2 === 0,
    (_x: number, y: number) => y % 2 === 0,
    (x: number) => x % 3 === 0,
    (x: number, y: number) => (x + y) % 3 === 0,
    (x: number, y: number) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
    (x: number, y: number) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x: number, y: number) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
    (x: number, y: number) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
  ];
  const bits: number[] = [];
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < size; v++) {
      const y = upward ? size - 1 - v : v;
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        if (isFunction(x, y)) continue;
        bits.push(Number(dark(x, y) !== masks[mask](x, y)));
      }
    }
    upward = !upward;
  }
  const codewords: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) codewords.push(parseInt(bits.slice(i, i + 8).join(''), 2));

  // Block layout for the sizes the tests use: [total codewords, blocks, ECC per block].
  const layout: Record<string, [number, number, number]> = {
    '1M': [26, 1, 10],
    '1H': [26, 1, 17],
    '6M': [172, 4, 16],
  };
  const [total, blocks, eccLen] = layout[`${version}${m.errorCorrection}`];
  const dataLen = total / blocks - eccLen;
  const dataBlocks = Array.from({ length: blocks }, (_, b) => Array.from({ length: dataLen }, (_, i) => codewords[i * blocks + b]));
  const eccBlocks = Array.from({ length: blocks }, (_, b) =>
    Array.from({ length: eccLen }, (_, i) => codewords[dataLen * blocks + i * blocks + b])
  );
  const exp: number[] = [];
  const log: number[] = new Array(256).fill(0);
  for (let i = 0, x = 1; i < 255; i++, x = x & 0x80 ? ((x << 1) ^ 0x11d) & 0xff : x << 1) {
    exp[i] = x;
    log[x] = i;
  }
  const mul = (a: number, b: number) => (a && b ? exp[(log[a] + log[b]) % 255] : 0);
  for (let b = 0; b < blocks; b++) {
    const word = [...dataBlocks[b], ...eccBlocks[b]];
    for (let i = 0; i < eccLen; i++) {
      let syndrome = 0;
      for (const c of word) syndrome = mul(syndrome, exp[i]) ^ c;
      expect(syndrome).toBe(0);
    }
  }
  const data = dataBlocks.flat();
  const stream = data.flatMap((byte) => Array.from({ length: 8 }, (_, i) => (byte >> (7 - i)) & 1));
  const read = (from: number, len: number) => parseInt(stream.slice(from, from + len).join(''), 2);
  expect(read(0, 4)).toBe(0b0100);
  const count = read(4, 8);
  const bytes = Uint8Array.from({ length: count }, (_, i) => read(12 + i * 8, 8));
  return new TextDecoder().decode(bytes);
}

describe('QR encoder', () => {
  it('produces standard symbols that decode back to the text', () => {
    for (const [text, ecc] of [
      ['A', 'M'],
      ['Dusk', 'H'],
      ['AAAAAAAAAAAAAA', 'M'],
    ] as const) {
      const matrix = encodeQr(text, { errorCorrection: ecc });
      expect(matrix.version).toBe(1);
      expect(decodeSmallQr(matrix)).toBe(text);
    }
    const payload = buildPairPayload('http://127.0.0.1:8470', 'A'.repeat(43));
    const pairing = encodeQr(payload, { errorCorrection: 'M' });
    expect(pairing).toMatchObject({ version: 6, size: 41 });
    expect(decodeSmallQr(pairing)).toBe(payload);
    // Every forced mask still decodes.
    for (let mask = 0; mask < 8; mask++) expect(decodeSmallQr(encodeQr('Dusk', { errorCorrection: 'H', mask }))).toBe('Dusk');
  });

  it('draws the finder patterns and grows with the payload', () => {
    const rows = qrRows(encodeQr('x'.repeat(300), { errorCorrection: 'M' }));
    const size = rows.length;
    const finder = ['1111111', '1000001', '1011101', '1011101', '1011101', '1000001', '1111111'];
    for (let i = 0; i < 7; i++) {
      expect(rows[i].slice(0, 7)).toBe(finder[i]);
      expect(rows[i].slice(size - 7)).toBe(finder[i]);
      expect(rows[size - 7 + i].slice(0, 7)).toBe(finder[i]);
    }
    expect(() => encodeQr('x'.repeat(3000))).toThrow(RangeError);
  });
});

describe('onboarding API', () => {
  type Server = Awaited<ReturnType<typeof createApp>>;
  let server: Server | null = null;

  const start = (options: { dbPath?: string; autoStart?: boolean; reader?: string; apiToken?: string } = {}) =>
    createApp({
      disableTimer: true,
      dbPath: options.dbPath ?? ':memory:',
      uploadsDir: file('uploads'),
      onboardingAutoStart: options.autoStart,
      configOverride: {
        t3DataDir: directory,
        t3HistoryBin: options.reader ?? file('missing-reader'),
        t3CliBin: file('missing-cli'),
        vaultDir: directory,
        apiToken: options.apiToken ?? null,
        workspaces: [],
        operatorNames: ['Operator'],
        excludeThreadTitlePatterns: [],
        metaThreadTitlePatterns: [],
        tailscaleUrl: 'https://box.example.ts.net',
        quietHoursPkt: { start: 22, end: 7 },
      },
    });

  afterEach(async () => {
    await server?.app.close();
    server = null;
  });

  const inject = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) =>
    server!.app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });

  it('reports a fresh install as due, and a fixture start as closed', async () => {
    server = await start();
    const res = await inject('GET', '/api/onboarding/state');
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    const { state } = res.json();
    expect(state).toMatchObject({
      status: 'not_started',
      installKind: 'fresh',
      shouldAutoStart: true,
      currentStep: 1,
      environment: { localT3Detected: false },
    });
    expect(typeof state.environment.hostLabel).toBe('string');
    await server.app.close();

    server = await start({ autoStart: false });
    expect((await inject('GET', '/api/onboarding/state')).json().state.shouldAutoStart).toBe(false);
  });

  it('leaves an upgraded install alone', async () => {
    const dbPath = file('live.sqlite');
    const seeded = new Store(dbPath);
    seeded.setMeta('last_synced_at', NOW.toISOString());
    seeded.close();
    server = await start({ dbPath });
    const { state } = (await inject('GET', '/api/onboarding/state')).json();
    expect(state).toMatchObject({ installKind: 'existing', shouldAutoStart: false, mobile: { showPill: true } });
  });

  it('saves drafts, refuses bad input and stale versions', async () => {
    server = await start();
    const bad = await inject('PATCH', '/api/onboarding/state', { quietHours: { start: '7pm' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toMatch(/Quiet/);
    const ok = await inject('PATCH', '/api/onboarding/state', { currentStep: 3, expectedVersion: 0 });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().state).toMatchObject({ status: 'in_progress', currentStep: 3, version: 1 });
    const stale = await inject('PATCH', '/api/onboarding/state', { currentStep: 4, expectedVersion: 0 });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().state.version).toBe(1);
    // A write that names no version is refused the same way, with the state the server holds.
    const blind = await inject('PATCH', '/api/onboarding/state', { currentStep: 4 });
    expect(blind.statusCode).toBe(409);
    expect(blind.json().state).toMatchObject({ version: 1, currentStep: 3 });
    const blindFinish = await inject('POST', '/api/onboarding/complete', { preferences: { alerts: { urgentFailures: false } } });
    expect(blindFinish.statusCode).toBe(409);
    expect((await inject('GET', '/api/onboarding/state')).json().state).toMatchObject({ version: 1, status: 'in_progress' });
  });

  it('applies committed choices to automation and quiet hours, and replays without losing them', async () => {
    server = await start();
    const done = await inject('POST', '/api/onboarding/complete', {
      preferences: {
        // No environment-id in this T3 folder, so the scan names the profile `local`.
        maintenanceModel: { providerInstanceId: 'slot', model: 'small-model', effort: 'low' },
        maintenanceConsent: { plan: { providerInstanceId: 'slot', model: 'small-model', effort: 'low' }, profile: 'local' },
        quietHours: { enabled: true, start: '23:00', end: '06:00', timezone: 'Asia/Karachi' },
      },
    });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ applied: true, applyError: null, state: { status: 'completed', shouldAutoStart: false } });
    const automation = (await inject('GET', '/api/automation/settings')).json().settings;
    expect(automation).toMatchObject({ provider: 'slot', model: 'small-model', effort: 'low' });
    expect(server.config.quietHoursPkt).toEqual({ start: 23, end: 6 });
    expect((await inject('GET', '/api/snapshot')).json().pushStatus.quietHoursPkt).toEqual({ start: 23, end: 6 });

    const replay = (await inject('POST', '/api/onboarding/reset')).json().state;
    expect(replay).toMatchObject({ status: 'not_started', shouldAutoStart: true, currentStep: 1 });
    expect(replay.committedPreferences.maintenanceModel.model).toBe('small-model');
    expect(server.config.quietHoursPkt).toEqual({ start: 23, end: 6 });

    const finished = await inject('POST', '/api/onboarding/complete', {
      preferences: {
        maintenanceModel: { providerInstanceId: 'other', model: 'other-model', effort: null },
        maintenanceConsent: { plan: { providerInstanceId: 'other', model: 'other-model', effort: null }, profile: 'local' },
      }, expectedVersion: replay.version,
    });
    expect(finished.statusCode).toBe(200);
    expect((await inject('GET', '/api/automation/settings')).json().settings).toMatchObject({ provider: 'other', model: 'other-model', providerNote: null });
  });

  it('a skipped run changes nothing in the inbox', async () => {
    server = await start();
    const before = (await inject('GET', '/api/automation/settings')).json().settings;
    const res = await inject('POST', '/api/onboarding/complete', {
      skipped: true,
      preferences: { maintenanceModel: { providerInstanceId: 'other', model: 'other-model', effort: null }, quietHours: { enabled: false } },
    });
    expect(res.json().state).toMatchObject({ status: 'skipped', committedPreferences: null });
    expect((await inject('GET', '/api/automation/settings')).json().settings.provider).toBe(before.provider);
    expect(server.config.quietHoursPkt).toEqual({ start: 22, end: 7 });
  });

  it('previews the import read-only, with a sample when T3 is absent', async () => {
    server = await start();
    const changes = () => (server!.store.db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    const version = (await inject('GET', '/api/onboarding/state')).json().state.version;
    const before = changes();
    const res = await inject('POST', '/api/onboarding/scan-preview', {
      workspaceOverrides: [{ clusterId: 'ws:design-system', mergeInto: 'ws:payments-api' }],
    });
    expect(res.statusCode).toBe(200);
    const { preview } = res.json();
    expect(preview).toMatchObject({ source: 'synthetic', readOnly: true, t3Connected: false });
    expect(preview.clusters[0]).toMatchObject({ id: 'ws:payments-api', threadCount: 10, mergedFrom: ['ws:design-system'] });
    expect(changes()).toBe(before);
    expect((await inject('GET', '/api/onboarding/state')).json().state.version).toBe(version);
    expect((await inject('POST', '/api/onboarding/scan-preview', { refresh: 'yes' })).statusCode).toBe(400);
  });

  it('reads a live T3 through the history reader, and only once the reader passes its check', async () => {
    const reader = file('reader.sh');
    // The database the reader is pointed at. The check reads it, so history needs it.
    const database = path.join(directory, 'statev2.sqlite');
    fs.writeFileSync(database, '');
    onTestFinished(() => fs.rmSync(database, { force: true }));
    // Answers every query with no rows: a reader that cannot pass its check is not trusted with an empty T3.
    fs.writeFileSync(reader, '#!/bin/sh\necho "[]"\n', { mode: 0o700 });
    server = await start({ reader });
    expect((await inject('POST', '/api/onboarding/scan-preview', {})).json().preview).toMatchObject({ source: 'synthetic' });
    fs.writeFileSync(reader, `#!/bin/sh
for last; do :; done
case "$last" in
  *"'ok' AS reader"*) printf '[{"reader":"ok","threads":0,"messages":0,"runs":0,"json":1}]' ;;
  *) echo "[]" ;;
esac
`, { mode: 0o700 });
    const { preview } = (await inject('POST', '/api/onboarding/scan-preview', { refresh: true })).json();
    expect(preview).toMatchObject({ source: 'live', t3Connected: true, totals: { userThreads: 0 } });
  });

  it('issues short-lived pairing codes with a scannable QR, rate limited', async () => {
    server = await start();
    const res = await inject('POST', '/api/onboarding/mobile-pair-code', {});
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    const { session } = res.json();
    expect(session.shortCode).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(session.ttlSeconds).toBe(600);
    expect(Date.parse(session.expiresAt) - Date.now()).toBeGreaterThan(590_000);
    expect(session.payload).toMatch(/^dusk:\/\/pair\?v=1&host=https%3A%2F%2Fbox\.example\.ts\.net&code=[A-Za-z0-9_-]{43}$/);
    expect(session.qr.modules).toHaveLength(session.qr.size);
    expect(session.qr.size).toBe(17 + 4 * session.qr.version);
    expect(session.qr.svgDataUri).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(Buffer.from(session.qr.svgDataUri.split(',')[1], 'base64').toString()).toContain('<svg');
    expect(session.install).toEqual({ appStore: null, testFlight: null, android: null });
    for (let i = 0; i < 5; i++) expect((await inject('POST', '/api/onboarding/mobile-pair-code', {})).statusCode).toBe(200);
    expect((await inject('POST', '/api/onboarding/mobile-pair-code', {})).statusCode).toBe(429);
  });

  it('pairs a phone once by code without a session, and refuses replayed, replaced and expired codes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const token = 'operator-api-token-for-tests';
    server = await start({ apiToken: token });
    const authed = (method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) =>
      server!.app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
    const redeem = (code: unknown) => inject('POST', '/api/onboarding/mobile-pair-redeem', { code });
    const issue = async () => (await authed('POST', '/api/onboarding/mobile-pair-code', {})).json().session;
    const secretOf = (payload: string) => new URL(payload).searchParams.get('code')!;

    // Issuing a code and reading state still need the session; only the redeem is open.
    expect((await inject('POST', '/api/onboarding/mobile-pair-code', {})).statusCode).toBe(401);
    expect((await inject('GET', '/api/onboarding/state')).statusCode).toBe(401);
    expect((await inject('GET', '/api/onboarding/mobile-pair-redeem')).statusCode).toBe(401);
    const before = (await authed('GET', '/api/onboarding/state')).json().state;
    expect(before.mobile.paired).toBe(false);

    const first = await issue();
    const paired = await redeem(first.shortCode.toLowerCase());
    expect(paired.statusCode).toBe(200);
    expect(paired.headers['cache-control']).toContain('no-store');
    expect(paired.json()).toEqual({ ok: true, paired: true });
    expect(paired.body).not.toContain(token);
    const after = (await authed('GET', '/api/onboarding/state')).json().state;
    expect(after.mobile.paired).toBe(true);
    expect(after.version).toBe(before.version);

    // Replay: the same code, typed or scanned, works once.
    expect((await redeem(first.shortCode)).statusCode).toBe(400);
    expect((await redeem(secretOf(first.payload))).statusCode).toBe(400);

    // Replacement: a newer code retires the older one.
    const older = await issue();
    const newer = await issue();
    const refused = await redeem(secretOf(older.payload));
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toMatchObject({ ok: false, error: expect.stringMatching(/new code/) });
    expect((await redeem(secretOf(newer.payload))).statusCode).toBe(200);

    // Expiry: ten minutes and the code is gone.
    const late = await issue();
    vi.setSystemTime(new Date(NOW.getTime() + 601_000));
    expect((await redeem(secretOf(late.payload))).statusCode).toBe(400);

    // Bad bodies never reach the store.
    expect((await inject('POST', '/api/onboarding/mobile-pair-redeem', {})).statusCode).toBe(400);
    expect((await redeem('   ')).statusCode).toBe(400);
    expect((await redeem('x'.repeat(129))).statusCode).toBe(400);
    expect((await inject('POST', '/api/onboarding/mobile-pair-redeem', { code: 'ABCD-EFGH', token })).statusCode).toBe(400);
  });

  it('allows ten redeem attempts a minute across the host', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    server = await start();
    const { session } = (await inject('POST', '/api/onboarding/mobile-pair-code', {})).json();
    for (let i = 0; i < 10; i++) {
      expect((await inject('POST', '/api/onboarding/mobile-pair-redeem', { code: `WRONG-${i}` })).statusCode).toBe(400);
    }
    // The eleventh is refused before the store sees it, so even the right code waits.
    const limited = await inject('POST', '/api/onboarding/mobile-pair-redeem', { code: session.shortCode });
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error).toMatch(/Wait a minute/);
    expect((await inject('GET', '/api/onboarding/state')).json().state.mobile.paired).toBe(false);

    vi.setSystemTime(new Date(NOW.getTime() + 61_000));
    expect((await inject('POST', '/api/onboarding/mobile-pair-redeem', { code: session.shortCode })).statusCode).toBe(200);
  });

  it('dismisses the mobile pill without touching the flow', async () => {
    server = await start({ autoStart: false });
    expect((await inject('GET', '/api/onboarding/state')).json().state.mobile.showPill).toBe(true);
    const { state } = (await inject('PATCH', '/api/onboarding/state', { mobileNudgeDismissed: true })).json();
    expect(state).toMatchObject({ status: 'not_started', mobile: { nudgeDismissed: true, showPill: false } });
  });
});
