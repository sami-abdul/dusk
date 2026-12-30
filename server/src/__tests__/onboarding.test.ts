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
} from '../onboarding/apply.js';
import { quietHoursToPkt, timeZoneOffsetMinutes } from '../onboarding/quiet-hours.js';
import { toStateDto } from '../onboarding/routes.js';
import {
  assertReadOnlySql,
  buildMaintenanceCandidates,
  OnboardingScanner,
} from '../onboarding/scanner.js';
import {
  alertAllows,
  coercePreferences,
  hasEstablishedUsage,
  OnboardingConflictError,
  OnboardingStore,
} from '../onboarding/store.js';
import { defaultOnboardingPreferences, LAST_SAVED_STEP, onboardingStatePatchSchema, savedStep, upgradeStoredMaintenance } from '../onboarding/types.js';
import { rankPlans, T3_NO_ANSWER } from '../services/maintenance-plans.js';
import type { ProviderCatalogEntry } from '../services/provider-catalog.js';
import type { MachineThreadList } from '../t3-host/aggregator.js';
import { parseProviderLimits, type T3ProviderLimits } from '../t3-host/provider-limits.js';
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
    // The workspaces that build let one rename, merge and split. Nothing used them after setup.
    const workspaces = JSON.stringify([{ clusterId: 'ws:a', label: 'Alpha' }, { clusterId: 'ws:b', mergeInto: 'ws:a' }]);
    /** A database as that build left it: its own step number, the plan it had picked, its workspaces, and no marker. */
    const earlier = (name: string, save: (onboarding: OnboardingStore) => void, step: number) => {
      const dbPath = file(name);
      const store = new Store(dbPath);
      save(new OnboardingStore(store));
      store.db.prepare(`UPDATE onboarding_state SET current_step = ?, draft_json = json_set(draft_json, '$.workspaceOverrides', json(?)),
        committed_json = json_set(committed_json, '$.workspaceOverrides', json(?)) WHERE id = 1`).run(step, workspaces, workspaces);
      store.deleteMeta('onboarding_tidying_step');
      store.close();
      return dbPath;
    };
    const progress = (onboarding: OnboardingStore) => void onboarding.patch({
      currentStep: 3, maintenanceModel: plan, maintenanceConsent: { plan, profile: 'A' },
      quietHours: { start: '23:15' }, alerts: { urgentFailures: false },
    });

    it.each([4, 5])('resumes on the tidying step once when it was left on screen %i, without the plan nobody picked', (step) => {
      const dbPath = earlier('left.sqlite', progress, step);
      const store = new Store(dbPath);
      const onboarding = new OnboardingStore(store);
      const resumed = onboarding.read();
      expect(resumed).toMatchObject({ status: 'in_progress', currentStep: 4 });
      // The other choices stay, and the workspaces are dropped.
      const { quietHours, alerts, ...plans } = resumed.preferences;
      expect({ start: quietHours.start, failures: alerts.urgentFailures, ...plans }).toEqual({ start: '23:15', failures: false, maintenanceModel: null, maintenanceConsent: null });
      // Only once: a choice made on this build and the step it reached stay after a restart.
      onboarding.patch({ currentStep: 6, maintenanceModel: plan, maintenanceConsent: { plan, profile: 'A' }, expectedVersion: resumed.version });
      store.close();
      const restarted = new Store(dbPath);
      const again = new OnboardingStore(restarted);
      const last = again.read();
      expect(last).toMatchObject({ currentStep: 6, preferences: { maintenanceConsent: { plan, profile: 'A' } } });
      // Setup can still be finished, with every choice it kept.
      expect(again.complete({ expectedVersion: last.version }).record.committedPreferences).toEqual(last.preferences);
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
      if (status === 'completed') {
        expect(record.committedPreferences?.maintenanceConsent).toEqual({ plan, profile: 'A' });
        expect(record.committedPreferences).not.toHaveProperty('workspaceOverrides');
      }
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

  it('keeps the number of every screen over a restart, whatever its place, and finishes on the last screen', () => {
    const dbPath = file('places.sqlite');
    for (let step = 1; step <= LAST_SAVED_STEP; step++) {
      const store = new Store(dbPath);
      const onboarding = new OnboardingStore(store);
      onboarding.patch({ currentStep: step, expectedVersion: onboarding.read().version });
      store.close();
      const restarted = new Store(dbPath);
      expect(new OnboardingStore(restarted).read()).toMatchObject({ status: 'in_progress', currentStep: step });
      restarted.close();
    }
    const store = new Store(dbPath);
    const onboarding = new OnboardingStore(store);
    expect(onboarding.complete({ expectedVersion: onboarding.read().version }).record).toMatchObject({ status: 'completed', currentStep: savedStep('alerts') });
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
    const plan = { providerInstanceId: 'slot', model: 'small-model', effort: 'low' };
    const draft = onboarding.patch({ currentStep: 4, maintenanceModel: plan, maintenanceConsent: { plan, profile: 'A' } });
    const done = onboarding.complete({ expectedVersion: draft.version });
    advance(60_000);
    const late = onboarding.complete({ skipped: true });
    expect(late.record).toMatchObject({ status: 'completed', completedAt: done.record.completedAt });
    expect(late.record.committedPreferences).toEqual(done.committed);
    // A third window that is still open does not hear of a plan taken away.
    expect(late.record.preferences.maintenanceConsent).toEqual({ plan, profile: 'A' });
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
    const draft = onboarding.patch({ currentStep: 3, quietHours: { start: '23:15' } });
    onboarding.complete({ expectedVersion: draft.version });
    onboarding.reset();
    onboarding.phoneSignedIn();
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

  it('validates patches: times, zones, plans, and nothing setup does not know', () => {
    const bad = [
      { quietHours: { start: '24:00' } },
      { quietHours: { timezone: 'Mars/Olympus' } },
      { currentStep: LAST_SAVED_STEP + 1 },
      { maintenanceModel: { providerInstanceId: 'x y', model: 'm', effort: null } },
      { connectorIntents: { oauth: ['github'] } },
      { unknownField: true },
    ];
    for (const body of bad) expect(onboardingStatePatchSchema.safeParse(body).success, JSON.stringify(body)).toBe(false);
    // A page from an earlier build still sends rulesOnly: rules-only reads as no choice, a plan is kept.
    expect(onboardingStatePatchSchema.parse({ maintenanceModel: { rulesOnly: true } }).maintenanceModel).toBeNull();
    expect(onboardingStatePatchSchema.parse({ maintenanceModel: { rulesOnly: false, providerInstanceId: 'slot', model: 'm', effort: null } }).maintenanceModel)
      .toEqual({ providerInstanceId: 'slot', model: 'm', effort: null });
    expect(onboardingStatePatchSchema.parse({ quietHours: { timezone: 'Europe/London' } })).toEqual({ quietHours: { timezone: 'Europe/London' } });
  });
});

describe('onboarding store: a phone signed in', () => {
  it('is kept without making the setup window\'s draft look stale', () => {
    const { store, onboarding } = clockStore();
    const saved = onboarding.patch({ currentStep: 2, expectedVersion: 0 });
    onboarding.phoneSignedIn();
    expect(onboarding.read()).toMatchObject({ mobilePaired: true, version: saved.version });
    // The setup window still holds the version it saved with, and its next save goes through.
    expect(onboarding.patch({ currentStep: 3, expectedVersion: saved.version })).toMatchObject({ currentStep: 3, mobilePaired: true });

    // A row deleted by hand is recreated before the flag is set.
    store.db.exec('DELETE FROM onboarding_state');
    onboarding.phoneSignedIn();
    expect(onboarding.read().mobilePaired).toBe(true);
    store.close();
  });

  it('drops the codes that earlier builds kept', () => {
    const { store } = clockStore();
    store.db.exec('CREATE TABLE onboarding_pair_codes (id TEXT PRIMARY KEY)');
    new OnboardingStore(store);
    expect(store.db.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%pair_codes%'").all()).toEqual([]);
    store.close();
  });
});

describe('committed preferences in the running inbox', () => {
  it('names today\'s quiet hours in Pakistan time for a page of an earlier version', () => {
    const at = new Date('2026-01-15T12:00:00.000Z');
    const quiet = (timezone: string, start = '22:00', end = '08:00', enabled = true) => quietHoursToPkt({ enabled, start, end, timezone }, at);
    expect(quiet('Asia/Karachi', '22:30', '07:15')).toEqual({ start: 22.5, end: 7.25 });
    // New York is UTC-5 in January: 22:00 there is 08:00 PKT. India is PKT+0:30.
    expect(quiet('America/New_York')).toEqual({ start: 8, end: 18 });
    expect(quiet('Asia/Kolkata')).toEqual({ start: 21.5, end: 7.5 });
    expect(quiet('UTC', '22:00', '08:00', false)).toEqual({ start: 0, end: 0 });
    expect(quiet('UTC', '09:00', '09:00')).toEqual({ start: 0, end: 0 });
    expect(timeZoneOffsetMinutes('America/New_York', new Date('2026-07-01T12:00:00.123Z'))).toBe(-240);
  });

  it('maps the maintenance choice to automation settings, and no choice leaves them alone', () => {
    expect(maintenanceToAutomationPatch(null)).toBeNull();
    expect(
      maintenanceToAutomationPatch({ providerInstanceId: 'slot', model: 'small-model', effort: 'low' })
    ).toEqual({ provider: 'slot', model: 'small-model', effort: 'low' });
  });

  it('gates Tier-1 pushes on the committed alert toggles only', () => {
    const prefs = defaultOnboardingPreferences();
    expect(alertAllows(prefs.alerts, 'decision')).toBe(true);
    const muted = { ...prefs.alerts, humanBlockingAsks: false, urgentFailures: false };
    expect(alertAllows(muted, 'decision')).toBe(false);
    expect(alertAllows(muted, 'auth_grant')).toBe(false);
    expect(alertAllows(muted, 'outbound_draft')).toBe(false);
    expect(alertAllows(muted, 'failed_run')).toBe(false);
    expect(alertAllows(muted, 'connector_alert')).toBe(false);
    expect(alertAllows(muted, 'pr_review')).toBe(false);

    const store = new Store(':memory:');
    const config = testConfig({ quietHours: { enabled: false, start: '22:00', end: '08:00', timezone: null } });
    let committed: ReturnType<typeof defaultOnboardingPreferences> | null = null;
    class Push extends OnboardingAwarePushService {
      override allows(card: InboxCard) { return super.allows(card); }
    }
    const push = new Push(store, config, null, { still: () => true, recheck: async () => {} }, { committedPreferences: () => committed });
    const card = { kind: 'decision' } as InboxCard;

    expect(push.allows(card)).toBe(true);
    committed = { ...prefs, alerts: muted };
    expect(push.allows(card)).toBe(false);
    committed = prefs;
    expect(push.allows(card)).toBe(true);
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
  it('counts the threads of every project in T3 without writing to it', async () => {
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
    expect(preview.machines).toMatchObject([{ thisDevice: true, threads: 7, state: 'read' }]);

    // Nothing in T3 changed, and every statement was a plain SELECT.
    expect((t3.prepare('SELECT total_changes() AS n').get() as { n: number }).n).toBe(changesBefore);
    t3.close();
    expect(hash()).toBe(before);
    expect(queries.length).toBeGreaterThan(0);
    for (const q of queries) expect(() => assertReadOnlySql(q)).not.toThrow();
  });

  it('updates the plan in use when another window picks or clears it within the scan cache lifetime', async () => {
    const plan = { providerInstanceId: 'studio', model: 'small-model', effort: null };
    let inUse: typeof plan | null = null;
    const scanner = new OnboardingScanner({
      config: testConfig(), store: emptyStore, now: () => NOW, getCatalog: async () => [],
      tidyingPlanInUse: () => inUse,
      machineThreads: () => [{ environmentId: 'studio', label: 'Studio', state: 'read', threads: [] }],
    });
    expect((await scanner.preview()).maintenance.inUse).toBeNull();
    expect((await scanner.preview()).source).toBe('cached');
    inUse = plan;
    expect((await scanner.preview()).maintenance.inUse).toEqual(plan);
    expect((await scanner.preview()).source).toBe('cached');
    inUse = null;
    expect((await scanner.preview()).maintenance.inUse).toBeNull();
  });

  it('serves a short-lived cache and refreshes on demand', async () => {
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
            { thread_id: 'a', title: 'A' },
            { thread_id: 'b', title: 'B' },
          ] as T[],
          error: null,
        };
      },
    });
    const first = await scanner.preview();
    expect(first.source).toBe('live');
    expect(await scanner.preview()).toEqual({ ...first, source: 'cached' });
    expect(calls).toBe(2);
    await scanner.preview({ refresh: true });
    expect(calls).toBe(4);
    nowMs += 21_000;
    expect((await scanner.preview()).source).toBe('live');
    expect(calls).toBe(6);
  });

  it('takes the asks with newer messages after them from the inbox once a sync has run', async () => {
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
                { thread_id: 'a', title: 'A', last_ask_at: null },
                { thread_id: 'b', title: 'B' },
              ] as T[],
              error: null,
            },
    });
    const preview = await scanner.preview();
    expect(preview.totals).toMatchObject({ userThreads: 2, buriedAsks: 2 });
  });

  it.each([
    ['says that the number of asks is from the most recent threads only', 1, ['Asks are counted in the 1,000 most recent threads.']],
    ['says nothing about counting when there is no ask to show', 0, []],
    ['says nothing about counting when nobody could count', null, []],
  ] as const)('with more threads than it reads, %s', async (_label, asks, notes) => {
    const scanner = new OnboardingScanner({
      config: testConfig(),
      store: emptyStore,
      getCatalog: async () => [],
      now: () => NOW,
      runSql: async <T>(query: string) => {
        if (query.includes('GROUP BY bucket')) return { rows: [{ bucket: 'active', n: 1200 }] as T[], error: null };
        if (asks === null && query.includes('orchestration_v2_projection_messages')) return { rows: [] as T[], error: 'no such table' };
        const ask = { last_ask_at: '2026-12-19T08:00:00.000Z', last_assistant_at: '2026-12-19T09:00:00.000Z', last_user_at: null };
        return { rows: Array.from({ length: 1000 }, (_, n) => ({ thread_id: 't' + n, title: 'Thread ' + n, ...(n < (asks ?? 0) ? ask : {}) })) as T[], error: null };
      },
    });
    const preview = await scanner.preview();
    // Every thread is in the number, also the ones that were not read one by one.
    expect(preview.totals).toMatchObject({ userThreads: 1200, buriedAsks: asks });
    expect(preview.notes).toEqual(notes);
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
          : { rows: [{ thread_id: 'a', title: 'A' }] as T[], error: null },
    });
    const preview = await scanner.preview();
    expect(preview.source).toBe('live');
    expect(preview.totals.userThreads).toBe(3);
    expect(preview.machines).toEqual([
      { id: 'env-here', name: 'This laptop', thisDevice: true, threads: 1, state: 'read' },
      { id: 'env-build', name: 'Build server', thisDevice: false, threads: 2, state: 'read' },
      { id: 'env-off', name: 'Old box', thisDevice: false, threads: 0, state: 'off' },
    ]);
    // What a machine brought, or why it brought nothing, is in its line, so no note says it again.
    expect(preview.notes).toEqual([]);
  });

  it('falls back to a plain thread list on an older T3, and to a sample without T3', async () => {
    const seen: string[] = [];
    const older = new OnboardingScanner({
      config: testConfig(),
      store: emptyStore,
      getCatalog: async () => [],
      runSql: async <T>(query: string) => {
        seen.push(query);
        if (query.includes('orchestration_v2_projection_messages')) return { rows: [] as T[], error: 'no such table' };
        if (query.includes('GROUP BY bucket')) return { rows: [{ bucket: 'active', n: 1 }] as T[], error: null };
        return { rows: [{ thread_id: 'a', title: 'A' }] as T[], error: null };
      },
    });
    const partial = await older.preview();
    expect(partial.source).toBe('live');
    expect(partial.totals.userThreads).toBe(1);
    // Its messages cannot be read, so nobody knows how many asks have newer messages after them.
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
    expect(sample.totals).toEqual({ userThreads: 15, buriedAsks: 4, excluded: { subagents: 0, settled: 0, archived: 0, filtered: 0, total: 0 } });
    // What went wrong with the plans is said on the tidying step, not among the threads.
    expect(sample.maintenance).toEqual({ candidates: [], leftOut: [], inUse: null, profile: expect.any(String), notes: [T3_NO_ANSWER.none] });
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
    // The machine still sending holds none of the lists that arrived back.
    expect(preview.connecting).toBeUndefined();

    // A paired machine that has listed nothing yet, however long it takes: its threads are on the way, never the sample.
    lists = [{ environmentId: 'env-idle', label: 'Laptop', state: 'sending', threads: [] }];
    expect(await scanner.preview({ refresh: true })).toMatchObject({ source: 'live', connecting: true, t3Connected: false, totals: { userThreads: 0 } });

    // A connected T3 with no threads is an empty T3, not a reason to show the sample.
    lists = [{ environmentId: 'env-idle', label: 'Laptop', state: 'read', threads: [] }];
    const empty = await scanner.preview({ refresh: true });
    expect(empty).toMatchObject({ source: 'live', t3Connected: true, totals: { userThreads: 0, buriedAsks: null }, machines: [{ name: 'Laptop', threads: 0, state: 'read' }] });
    expect(empty.connecting).toBeUndefined();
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
      'connecting, nothing listed yet': { lists: [machine('sending')], expect: { source: 'live', connecting: true, totals: { userThreads: 0 } } },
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
    expect(waiting).toMatchObject({ source: 'live', connecting: true, t3Connected: false, totals: { userThreads: 0 } });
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
    expect(off).toMatchObject({ source: 'live', t3Connected: false, totals: { userThreads: 0 } });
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
    expect(await scanner.preview()).toMatchObject({ source: 'live', machines: [{ name: 'Rack' }] });
  });

  it('lists two machines of the same name apart, each with its own threads', async () => {
    const scanner = new OnboardingScanner({
      config: testConfig(),
      store: emptyStore,
      getCatalog: async () => [],
      runSql: async () => ({ rows: [], error: 't3-history sql failed' }),
      machineThreads: () => [
        { environmentId: 'env-old', label: 'Mac Mini', state: 'off', threads: [] },
        { environmentId: 'env-new', label: 'Mac Mini', state: 'read', threads: [{ id: 'a', title: 'Fix login' }] },
      ],
    });
    expect((await scanner.preview()).machines).toMatchObject([{ id: 'env-old', threads: 0, state: 'off' }, { id: 'env-new', threads: 1, state: 'read' }]);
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
    // Nothing more comes by itself, so setup is not told to wait for it.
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
        : { rows: [{ thread_id: 'a', title: 'Fix login' }] as unknown as T[], error: null };
    const scanner = new OnboardingScanner({
      config: testConfig(),
      store: emptyStore,
      getCatalog: async () => [],
      runSql,
      machineThreads: () => lists,
      machinesSettled: async () => { lists = [device(then)]; },
      cacheTtlMs: 60_000,
    });
    // On, its threads come from the history reader, which also counts asks. Off, none of them count.
    const expected = then === 'off'
      ? { totals: { userThreads: 0, buriedAsks: null }, machines: [{ state: 'off', threads: 0 }] }
      : { totals: { userThreads: 1, buriedAsks: 0 }, machines: [{ state: 'read', threads: 1 }] };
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
    provider('other', 'cursor', ['gem-flash']),
    provider('off', 'claudeAgent', ['m'], { enabled: false }),
    provider('gone', 'claudeAgent', ['m'], { status: 'signed_out' }),
    provider('nobin', 'claudeAgent', ['m']),
  ];
  const subs = [subscription('busy', 80, 40), subscription('roomy', 10, 30), subscription('empty', 20, 20, { quotaExhausted: true })];
  const noProgram = { reason: 'Its program is missing.', advice: null };
  const problem = (id: string) => (id === 'nobin' ? noProgram : null);
  const list = (t3: T3ProviderLimits[] | null = null, subscriptions = subs) =>
    buildMaintenanceCandidates({ providers, t3, subscriptions, problem, now: NOW.getTime() });
  const build = (...read: Parameters<typeof list>) => list(...read).candidates;

  it('offers every provider that can run maintenance, with the kit as the fallback for quota', () => {
    const candidates = build();
    expect(candidates.map((c) => c.providerInstanceId)).toEqual(['busy', 'roomy', 'empty', 'gone']);
    expect(candidates[0]).toMatchObject({
      recommendedModel: 'big-model',
      recommendedEffort: 'medium',
      effortOptionId: 'effort',
      // Low on room still serves; it only ranks lower.
      quota: { headroomPct: 20, healthy: true, exhausted: false, source: 'kit' },
    });
    expect(candidates[1]).toMatchObject({ recommendedModel: 'gpt-large', quota: { headroomPct: 70, healthy: true } });
    expect(candidates[2].quota).toMatchObject({ exhausted: true, healthy: false });
    expect(candidates[3].quota).toMatchObject({ healthy: false, note: 'Signed out in T3', headroomPct: null });
  });

  it('names the others with the reason, except one that is off while there is a plan to pick', () => {
    const named = { shortBadge: expect.any(String), accentColor: null };
    expect(list().leftOut).toEqual([
      { providerInstanceId: 'other', displayName: 'OTHER', driver: 'cursor', ...named, reason: 'Tidying runs on Claude, Codex and Antigravity plans only.', advice: null },
      { providerInstanceId: 'nobin', displayName: 'NOBIN', driver: 'claudeAgent', ...named, ...noProgram },
    ]);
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
    expect(gone.quota).toMatchObject({ healthy: true, note: 'T3 does not say how much is left.' });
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
    const { candidates: [offline] } = buildMaintenanceCandidates({ providers, t3: null, connected: true, subscriptions: [], problem });
    expect(offline.quota.note).toBe('No usage reading yet');
  });

  it('lists the thinking levels a program takes for each model, and starts on medium, or else on the model\'s own', () => {
    const levels = (defaultValue: string, ...values: string[]) => [{ id: 'effort', label: 'Effort', defaultValue, values: values.map((value) => ({ value, label: value })) }];
    const { candidates: [plan] } = buildMaintenanceCandidates({
      providers: [provider('mixed', 'claudeAgent', [], { models: [
        { id: 'full', label: 'Full', options: levels('high', 'low', 'medium', 'high', 'ultracode', 'ultrathink') },
        { id: 'no-medium', label: 'No medium', options: levels('high', 'low', 'high') },
        // Its default is a word for the prompt, which no program takes as a level.
        { id: 'odd', label: 'Odd', options: levels('ultrathink', 'low', 'high', 'ultrathink') },
        { id: 'plain', label: 'Plain', options: [] },
      ] })],
      t3: null, subscriptions: [], problem: () => null,
    });
    expect(plan).toMatchObject({ recommendedModel: 'full', recommendedEffort: 'medium', effortChoices: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] });
    expect(plan.models.map((m) => [m.id, m.efforts.map((e) => e.value), m.recommendedEffort])).toEqual([
      ['full', ['low', 'medium', 'high'], 'medium'], ['no-medium', ['low', 'high'], 'high'], ['odd', ['low', 'high'], 'low'], ['plain', [], null],
    ]);
  });

  it('says when a plan that is out of room has room again, once every full window says so', () => {
    const at = (kind: 'session' | 'weekly', usedPercent: number, resetsAt: string | null) => ({ kind, label: kind, usedPercent, resetsAt });
    const resets = (...windows: ReturnType<typeof at>[]) => build([{
      instanceId: 'busy', driver: 'claudeAgent', enabled: true, status: 'ready', auth: 'authenticated',
      limits: { windows, needsUsageAccess: false, unavailable: null },
    }], [])[0].quota.resetsAt;
    expect(resets(at('session', 100, '2026-12-21T10:00:00.000Z'), at('weekly', 100, '2026-12-24T10:00:00.000Z'))).toBe('2026-12-24T10:00:00.000Z');
    // A window with room left does not hold it back, and one that does not say when leaves it unknown.
    expect(resets(at('session', 100, '2026-12-21T10:00:00.000Z'), at('weekly', 60, '2026-12-24T10:00:00.000Z'))).toBe('2026-12-21T10:00:00.000Z');
    expect(resets(at('session', 100, '2026-12-21T10:00:00.000Z'), at('weekly', 100, null))).toBeNull();
    expect(resets(at('session', 40, '2026-12-21T10:00:00.000Z'))).toBeNull();
    // One that has reset since T3 read it holds nothing back either.
    expect(resets(at('session', 100, '2026-12-21T10:00:00.000Z'), at('weekly', 100, '2026-12-20T09:59:00.000Z'))).toBe('2026-12-21T10:00:00.000Z');
  });

  it('ranks fixed-price plans with known room first, then unknown room, then low room, then plans that cannot serve', () => {
    const t3: T3ProviderLimits[] = [
      { instanceId: 'roomy', driver: 'codex', fixedPrice: true, enabled: true, status: 'ready', auth: 'authenticated', limits: null },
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
          { id: 'w1', kind: 'session', label: 'Session', usedPercent: 33.4, resetsAt: null },
          { id: 'w2', kind: 'other', label: 'Odd', usedPercent: 100, resetsAt: '2026-12-23T00:00:00.000Z' },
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
        quietHours: { enabled: true, start: '22:00', end: '07:00', timezone: 'Asia/Karachi' },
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

  it('saves the other choices of a window that an earlier build left open, which still sends its workspaces and tools', async () => {
    server = await start();
    const retired = { workspaceOverrides: [{ clusterId: 'ws:a', label: 'Alpha' }], connectorIntents: { oauth: ['github'] } };
    const scan = await inject('POST', '/api/onboarding/scan-preview', { ...retired, refresh: true });
    expect(scan.statusCode).toBe(200);
    // That page refuses an answer without these lists, and would then save with an old version.
    expect(scan.json().preview.clusters).toEqual([]);
    const saved = await inject('PATCH', '/api/onboarding/state', { ...retired, currentStep: 3, quietHours: { start: '23:15' }, expectedVersion: 0 });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().state).toMatchObject({ currentStep: 3, preferences: { quietHours: { start: '23:15' } } });
    expect(saved.json().state.preferences.workspaceOverrides).toEqual([]);
    const refused = await inject('PATCH', '/api/onboarding/state', { ...retired, currentStep: 4, expectedVersion: 0 });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().state).toMatchObject({ version: 1, preferences: { workspaceOverrides: [] } });
    const done = await inject('POST', '/api/onboarding/complete', { preferences: { ...retired, alerts: { urgentFailures: false } }, expectedVersion: 1 });
    expect(done.statusCode).toBe(200);
    expect(done.json().state).toMatchObject({
      status: 'completed', preferences: { workspaceOverrides: [] }, committedPreferences: { quietHours: { start: '23:15' }, alerts: { urgentFailures: false } },
    });
    // Anything else setup does not know is still refused.
    expect((await inject('PATCH', '/api/onboarding/state', { unknownField: true, expectedVersion: 2 })).statusCode).toBe(400);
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
    const inForce = async () => (await inject('GET', '/api/snapshot')).json().pushStatus;
    const saved = { enabled: true, start: '23:00', end: '06:00', timezone: 'Asia/Karachi' };
    expect(await inForce()).toMatchObject({ settings: { quietHours: saved }, quietHoursPkt: { start: 23, end: 6 } });

    const replay = (await inject('POST', '/api/onboarding/reset')).json().state;
    expect(replay).toMatchObject({ status: 'not_started', shouldAutoStart: true, currentStep: 1 });
    expect(replay.committedPreferences.maintenanceModel.model).toBe('small-model');
    expect(await inForce()).toMatchObject({ settings: { quietHours: saved } });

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
    expect((await inject('GET', '/api/snapshot')).json().pushStatus.settings.quietHours).toMatchObject({ enabled: true, start: '22:00', end: '07:00' });
  });

  it('reads what T3 has without a change, with a sample when T3 is absent', async () => {
    server = await start();
    const changes = () => (server!.store.db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    const version = (await inject('GET', '/api/onboarding/state')).json().state.version;
    const before = changes();
    const res = await inject('POST', '/api/onboarding/scan-preview', {});
    expect(res.statusCode).toBe(200);
    const { preview } = res.json();
    expect(preview).toMatchObject({ source: 'synthetic', readOnly: true, t3Connected: false, totals: { userThreads: 15 } });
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

  it('dismisses the mobile pill without touching the flow', async () => {
    server = await start({ autoStart: false });
    expect((await inject('GET', '/api/onboarding/state')).json().state.mobile.showPill).toBe(true);
    const { state } = (await inject('PATCH', '/api/onboarding/state', { mobileNudgeDismissed: true })).json();
    expect(state).toMatchObject({ status: 'not_started', mobile: { nudgeDismissed: true, showPill: false } });
  });
});
