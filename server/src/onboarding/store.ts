import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { consentFor, mergePreferences as mergeDraft, onboardingStepNumber } from '@dusk/shared/types';
import type { Store } from '../db.js';
import type { CardKind, EnvironmentSource, InboxCard } from '../types.js';
import { EARLIER_QUIET_ZONE, quietHoursChosen } from './quiet-hours.js';
import {
  ONBOARDING_STEP_COUNT,
  alertPreferencesSchema,
  defaultOnboardingPreferences,
  installKindSchema,
  maintenanceConsentSchema,
  maintenanceModelConfigSchema,
  upgradeStoredMaintenance,
  onboardingPreferencesSchema,
  onboardingStatusSchema,
  quietHoursConfigSchema,
  workspaceOverridesSchema,
  type AlertSettings,
  type AlertSettingsPatch,
  type InstallKind,
  type OnboardingCompleteInput,
  type OnboardingPreferences,
  type OnboardingPreferencesPatch,
  type OnboardingStatePatch,
  type OnboardingStatus,
} from './types.js';

/**
 * Tables that only hold rows once the inbox has run against a real setup. A database with rows in
 * any of them belongs to someone already using the app, and onboarding must not take over their
 * screen on upgrade.
 */
const USAGE_TABLES = [
  'cards',
  'workstreams',
  'comms_items',
  'health_checks',
  'subscriptions',
  'tracker_items',
  'preference_rules',
  'push_subscriptions',
  'audit_log',
  't3_projects',
  'dispatched_replies',
] as const;

/**
 * Only the sync engine writes these keys. Other services write kv_meta at startup (automation
 * settings, for one), so kv_meta as a whole says nothing about earlier use.
 */
const USAGE_META_KEYS = ['last_synced_at', 't3_coverage'] as const;

export function hasEstablishedUsage(db: DatabaseSync): boolean {
  for (const table of USAGE_TABLES) {
    try {
      if (db.prepare(`SELECT 1 AS present FROM ${table} LIMIT 1`).get()) return true;
    } catch {
      // A table this build does not have holds no usage.
    }
  }
  for (const key of USAGE_META_KEYS) {
    try {
      if (db.prepare('SELECT 1 AS present FROM kv_meta WHERE key = ? LIMIT 1').get(key)) return true;
    } catch {
      // no kv_meta table yet
    }
  }
  return false;
}

export interface OnboardingRecord {
  status: OnboardingStatus;
  installKind: InstallKind;
  currentStep: number;
  autoStart: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  preferences: OnboardingPreferences;
  committedPreferences: OnboardingPreferences | null;
  mobilePaired: boolean;
  mobileNudgeDismissed: boolean;
}

/** Another window saved onboarding after this one loaded it. */
export class OnboardingConflictError extends Error {
  readonly statusCode = 409;

  constructor(readonly current: OnboardingRecord) {
    super('Onboarding changed in another window. Reload to see the latest choices.');
    this.name = 'OnboardingConflictError';
  }
}

interface StateRow {
  install_kind: string;
  status: string;
  current_step: number;
  auto_start: number;
  draft_json: string;
  committed_json: string | null;
  mobile_app_paired: number;
  mobile_nudge_dismissed: number;
  version: number;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/**
 * Reads stored preferences field by field, so one unreadable field falls back to its default
 * without discarding the operator's other choices.
 */
export function coercePreferences(raw: unknown): OnboardingPreferences {
  const defaults = defaultOnboardingPreferences();
  const source = record(raw);
  const maintenance = maintenanceModelConfigSchema.nullable().safeParse(upgradeStoredMaintenance(source.maintenanceModel ?? null));
  const quiet = quietHoursConfigSchema.safeParse({ ...defaults.quietHours, ...record(source.quietHours) });
  const alerts = alertPreferencesSchema.safeParse({ ...defaults.alerts, ...record(source.alerts) });
  const overrides = workspaceOverridesSchema.safeParse(source.workspaceOverrides ?? []);
  const consent = maintenanceConsentSchema.nullable().safeParse(source.maintenanceConsent ?? null);
  return {
    maintenanceModel: maintenance.success ? maintenance.data : null,
    // Only consent that names the saved plan and a T3 profile counts. A bare true or false from an
    // earlier build names neither, so it reads as none, and Needs You asks after setup.
    maintenanceConsent: consentFor(consent.success ? consent.data : null, maintenance.success ? maintenance.data : null),
    quietHours: quiet.success ? quiet.data : defaults.quietHours,
    alerts: alerts.success ? alerts.data : defaults.alerts,
    workspaceOverrides: overrides.success ? overrides.data : [],
  };
}

function parseStoredPreferences(json: string | null): OnboardingPreferences | null {
  if (json === null) return null;
  try {
    return coercePreferences(JSON.parse(json));
  } catch {
    return defaultOnboardingPreferences();
  }
}

/** The same choices with no tidying plan and no agreement to one. */
function withoutPlan(preferences: OnboardingPreferences): OnboardingPreferences {
  return { ...preferences, maintenanceModel: null, maintenanceConsent: null };
}

/** Applies a partial edit with the browser's own rule, then validates the result. */
export function mergePreferences(
  base: OnboardingPreferences,
  patch: OnboardingPreferencesPatch
): OnboardingPreferences {
  return onboardingPreferencesSchema.parse(mergeDraft(base, patch));
}

/** The switch for a card of this kind: one for failures, one for whatever waits for the person. */
export function alertSwitch(kind: CardKind): keyof AlertSettings['alerts'] {
  return kind === 'failed_run' || kind === 'connector_alert' ? 'urgentFailures' : 'humanBlockingAsks';
}

/** Whether the switch for a card of this kind is on. */
export function alertAllows(alerts: AlertSettings['alerts'], kind: CardKind): boolean {
  return alerts[alertSwitch(kind)];
}

/**
 * When a card was asked for. Null for a linked machine that waits for a new sign-in: its card names
 * the day the machine was added, and nothing else comes from there, so it alerts in any case.
 */
export function askedAt(card: InboxCard): number | null {
  const signIn = (card.metadata?.environment as Partial<EnvironmentSource> | undefined)?.signIn;
  return signIn ? null : Date.parse(card.askCreatedAt);
}

// No 0/O, 1/I/L: the code is read off a screen and typed on a phone.
const SHORT_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function generateShortCode(): string {
  let out = '';
  for (let i = 0; i < 8; i++) out += SHORT_CODE_ALPHABET[crypto.randomInt(SHORT_CODE_ALPHABET.length)];
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

export function normalizeShortCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, '');
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export interface PairCodeIssue {
  id: string;
  /** Long secret carried by the QR code. Stored only as a hash. */
  token: string;
  /** `XXXX-XXXX` for typing by hand. Stored only as a hash. */
  shortCode: string;
  createdAt: string;
  expiresAt: string;
}

export interface OnboardingStoreOptions {
  /** Open onboarding on load for a brand-new install. Fixtures that seed after startup turn it off. */
  autoStartFreshInstall?: boolean;
  now?: () => Date;
}

/** Set once committed quiet hours without a zone have been pinned to the zone earlier builds read. */
const QUIET_ZONE_PINNED_KEY = 'onboarding_quiet_zone_pinned';

/** Set once saved progress has been counted in six screens. Earlier builds had five, without tidying. */
const TIDYING_STEP_KEY = 'onboarding_tidying_step';

/**
 * Onboarding progress and the operator's choices. It owns its own two tables, and two markers in
 * kv_meta, and never writes any other table, so replaying onboarding cannot disturb live inbox data.
 */
export class OnboardingStore {
  private readonly now: () => Date;

  constructor(
    private readonly store: Store,
    options: OnboardingStoreOptions = {}
  ) {
    this.now = options.now ?? (() => new Date());
    this.migrate();
    this.pinEarlierQuietZone();
    this.makeRoomForTidying();
    this.ensureRow(options.autoStartFreshInstall ?? true);
  }

  private get db(): DatabaseSync {
    return this.store.db;
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS onboarding_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        install_kind TEXT NOT NULL,
        status TEXT NOT NULL,
        current_step INTEGER NOT NULL DEFAULT 1,
        auto_start INTEGER NOT NULL DEFAULT 0,
        draft_json TEXT NOT NULL,
        committed_json TEXT,
        mobile_app_paired INTEGER NOT NULL DEFAULT 0,
        mobile_nudge_dismissed INTEGER NOT NULL DEFAULT 0,
        version INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT
      );

      CREATE TABLE IF NOT EXISTS onboarding_pair_codes (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        short_code_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        consumed_at TEXT,
        revoked_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_onboarding_pair_codes_short ON onboarding_pair_codes (short_code_hash);
    `);
  }

  /**
   * Earlier builds read quiet hours committed without a zone in PKT, and this one reads them in the
   * server's own zone. Choices committed before the change get PKT written in, once, so their hours
   * stay where they were. A row this build creates is left alone.
   */
  private pinEarlierQuietZone(): void {
    if (this.store.getMeta(QUIET_ZONE_PINNED_KEY) !== null) return;
    this.store.transaction(() => {
      const row = this.db.prepare('SELECT committed_json FROM onboarding_state WHERE id = 1').get() as
        | { committed_json: string | null }
        | undefined;
      const committed = parseStoredPreferences(row?.committed_json == null ? null : String(row.committed_json));
      if (committed && committed.quietHours.timezone === null) {
        const pinned = { ...committed, quietHours: { ...committed.quietHours, timezone: EARLIER_QUIET_ZONE } };
        this.db.prepare('UPDATE onboarding_state SET committed_json = ? WHERE id = 1').run(JSON.stringify(pinned));
      }
      this.store.setMeta(QUIET_ZONE_PINNED_KEY, '1');
    });
  }

  /**
   * Earlier builds had five screens and picked the tidying plan for the person on the import screen.
   * Progress they saved is counted in six screens, once. An unfinished setup loses that plan, which
   * nobody chose, and one that had gone past the import screen continues at the tidying screen. A
   * finished or skipped setup keeps its state and its choices, and only its screen number moves.
   */
  private makeRoomForTidying(): void {
    if (this.store.getMeta(TIDYING_STEP_KEY) !== null) return;
    this.store.transaction(() => {
      const row = this.db.prepare('SELECT status, current_step, draft_json FROM onboarding_state WHERE id = 1').get() as
        | Pick<StateRow, 'status' | 'current_step' | 'draft_json'>
        | undefined;
      if (row) {
        const tidying = onboardingStepNumber('tidying');
        const step = Number(row.current_step);
        const left = row.status === 'completed' || row.status === 'skipped';
        const draft = parseStoredPreferences(String(row.draft_json)) ?? defaultOnboardingPreferences();
        this.db.prepare('UPDATE onboarding_state SET current_step = ?, draft_json = ? WHERE id = 1').run(
          step < tidying ? step : left ? Math.min(step + 1, ONBOARDING_STEP_COUNT) : tidying,
          left ? String(row.draft_json) : JSON.stringify(withoutPlan(draft))
        );
      }
      this.store.setMeta(TIDYING_STEP_KEY, '1');
    });
  }

  /**
   * The first start of a build with onboarding decides once whether this is a new install. The
   * answer is stored, so data synced later never turns a new install into an existing one.
   */
  private ensureRow(autoStartFreshInstall: boolean): void {
    this.store.transaction(() => {
      if (this.db.prepare('SELECT 1 AS present FROM onboarding_state WHERE id = 1').get()) return;
      const established = hasEstablishedUsage(this.db);
      const now = this.nowIso();
      this.db
        .prepare(
          `INSERT OR IGNORE INTO onboarding_state
             (id, install_kind, status, current_step, auto_start, draft_json, committed_json,
              mobile_app_paired, mobile_nudge_dismissed, version, created_at, updated_at, completed_at)
           VALUES (1, ?, 'not_started', 1, ?, ?, NULL, 0, 0, 0, ?, ?, NULL)`
        )
        .run(
          established ? 'existing' : 'fresh',
          !established && autoStartFreshInstall ? 1 : 0,
          JSON.stringify(defaultOnboardingPreferences()),
          now,
          now
        );
    });
  }

  read(): OnboardingRecord {
    let row = this.db.prepare('SELECT * FROM onboarding_state WHERE id = 1').get() as StateRow | undefined;
    if (!row) {
      // Someone deleted the row by hand. Recreate it without taking over the screen.
      this.ensureRow(false);
      row = this.db.prepare('SELECT * FROM onboarding_state WHERE id = 1').get() as unknown as StateRow;
    }
    const status = onboardingStatusSchema.safeParse(row.status);
    const kind = installKindSchema.safeParse(row.install_kind);
    const step = Number(row.current_step);
    return {
      status: status.success ? status.data : 'not_started',
      // Unknown means existing: never take over the screen of someone already using the app.
      installKind: kind.success ? kind.data : 'existing',
      currentStep: Number.isInteger(step) ? Math.min(Math.max(step, 1), ONBOARDING_STEP_COUNT) : 1,
      autoStart: Number(row.auto_start) === 1,
      version: Number(row.version) || 0,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      completedAt: row.completed_at ? String(row.completed_at) : null,
      preferences: parseStoredPreferences(String(row.draft_json)) ?? defaultOnboardingPreferences(),
      committedPreferences: parseStoredPreferences(row.committed_json === null ? null : String(row.committed_json)),
      mobilePaired: Number(row.mobile_app_paired) === 1,
      mobileNudgeDismissed: Number(row.mobile_nudge_dismissed) === 1,
    };
  }

  /**
   * Once setup has been saved, every write names the version it was built on, so a write from an
   * older read is refused instead of undoing newer choices. A write that cannot undo anything may
   * leave the version out: hiding the phone reminder, or a skip that sends no choices.
   */
  private assertVersion(current: OnboardingRecord, expected: number | undefined, harmless = false): void {
    const stale = expected === undefined ? !harmless && current.version > 0 : expected !== current.version;
    if (stale) throw new OnboardingConflictError(current);
  }

  private write(next: OnboardingRecord): void {
    this.db
      .prepare(
        `UPDATE onboarding_state SET
           status = ?, current_step = ?, auto_start = ?, draft_json = ?, committed_json = ?,
           mobile_app_paired = ?, mobile_nudge_dismissed = ?, version = version + 1,
           updated_at = ?, completed_at = ?
         WHERE id = 1`
      )
      .run(
        next.status,
        next.currentStep,
        next.autoStart ? 1 : 0,
        JSON.stringify(next.preferences),
        next.committedPreferences ? JSON.stringify(next.committedPreferences) : null,
        next.mobilePaired ? 1 : 0,
        next.mobileNudgeDismissed ? 1 : 0,
        this.nowIso(),
        next.completedAt
      );
  }

  /**
   * Saves draft choices and the screen the operator is on. Nothing here takes effect until
   * `complete` commits the draft.
   */
  patch(input: OnboardingStatePatch): OnboardingRecord {
    return this.store.transaction(() => {
      const current = this.read();
      const { currentStep, mobileNudgeDismissed, expectedVersion: _expected, ...preferencePatch } = input;
      const touchesFlow = currentStep !== undefined || Object.keys(preferencePatch).length > 0;
      this.assertVersion(current, input.expectedVersion, !touchesFlow);
      this.write({
        ...current,
        status: touchesFlow && current.status === 'not_started' ? 'in_progress' : current.status,
        currentStep: currentStep ?? current.currentStep,
        preferences: mergePreferences(current.preferences, preferencePatch),
        mobileNudgeDismissed: mobileNudgeDismissed ?? current.mobileNudgeDismissed,
      });
      return this.read();
    });
  }

  /**
   * Finishes onboarding. Completing commits the draft so the inbox applies it; skipping keeps
   * whatever was committed before and only stops onboarding from opening on load.
   */
  complete(input: OnboardingCompleteInput): {
    record: OnboardingRecord;
    committed: OnboardingPreferences | null;
    committedChanged: boolean;
  } {
    return this.store.transaction(() => {
      const current = this.read();
      const skipped = input.skipped === true;
      this.assertVersion(current, input.expectedVersion, skipped && !input.preferences);
      const draft = input.preferences ? mergePreferences(current.preferences, input.preferences) : current.preferences;
      const committed = skipped ? current.committedPreferences : draft;
      // A skip from a window opened before another one finished leaves the finished setup as it is.
      const keepsCompletion = skipped && current.status === 'completed';
      this.write({
        ...current,
        status: keepsCompletion ? 'completed' : skipped ? 'skipped' : 'completed',
        currentStep: skipped ? current.currentStep : ONBOARDING_STEP_COUNT,
        autoStart: false,
        preferences: draft,
        committedPreferences: committed,
        mobileNudgeDismissed: input.mobileNudgeDismissed ?? current.mobileNudgeDismissed,
        completedAt: keepsCompletion ? current.completedAt : this.nowIso(),
      });
      return { record: this.read(), committed, committedChanged: !skipped };
    });
  }

  /**
   * Starts onboarding over from the first screen and opens it on next load. The draft restarts
   * from the committed choices, which stay in force until the operator completes again. The tidying
   * plan alone is left out: the person picks one on its screen again, and until they finish the plan
   * in use goes on running.
   */
  reset(): OnboardingRecord {
    return this.store.transaction(() => {
      const current = this.read();
      this.write({
        ...current,
        status: 'not_started',
        currentStep: 1,
        autoStart: true,
        preferences: withoutPlan(current.committedPreferences ?? defaultOnboardingPreferences()),
        completedAt: null,
      });
      return this.read();
    });
  }

  /**
   * Saves what Settings changed about alerts, which counts at once. The draft takes it too, so setup
   * opened later shows what is in force. Quiet hours nobody chose stay open until a change names
   * them, and that change builds on the ones the person was `shown`.
   */
  saveAlerts(patch: AlertSettingsPatch, shown: AlertSettings): OnboardingPreferences {
    return this.store.transaction(() => {
      const current = this.read();
      const before = current.committedPreferences ?? defaultOnboardingPreferences();
      const open = !quietHoursChosen(before.quietHours);
      const committed = mergePreferences(patch.quietHours && open ? { ...before, quietHours: shown.quietHours } : before, patch);
      const { quietHours, alerts } = committed;
      this.write({
        ...current,
        preferences: { ...current.preferences, alerts, ...(patch.quietHours ? { quietHours } : {}) },
        committedPreferences: committed,
      });
      return committed;
    });
  }

  /** Committed choices only: drafts never change how the inbox behaves. */
  committedPreferences(): OnboardingPreferences | null {
    return this.read().committedPreferences;
  }

  /** Push gate for the Tier-1 alert toggles. Before any commit, every Tier-1 alert is allowed. */
  allowsPushAlert(card: { kind: CardKind }): boolean {
    const committed = this.committedPreferences();
    return committed ? alertAllows(committed.alerts, card.kind) : true;
  }

  /**
   * Issues a single-use pairing secret for the phone app. Issuing revokes every earlier code that
   * was not used, so at most one code can pair at a time.
   */
  issuePairCode(ttlSeconds: number): PairCodeIssue {
    return this.store.transaction(() => {
      const now = this.now();
      const nowIso = now.toISOString();
      const purgeBefore = new Date(now.getTime() - 24 * 3_600_000).toISOString();
      this.db.prepare('DELETE FROM onboarding_pair_codes WHERE expires_at < ?').run(purgeBefore);
      this.db
        .prepare('UPDATE onboarding_pair_codes SET revoked_at = ? WHERE consumed_at IS NULL AND revoked_at IS NULL')
        .run(nowIso);
      const issue: PairCodeIssue = {
        id: crypto.randomUUID(),
        token: crypto.randomBytes(32).toString('base64url'),
        shortCode: generateShortCode(),
        createdAt: nowIso,
        expiresAt: new Date(now.getTime() + ttlSeconds * 1000).toISOString(),
      };
      this.db
        .prepare(
          `INSERT INTO onboarding_pair_codes (id, token_hash, short_code_hash, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(issue.id, sha256(issue.token), sha256(normalizeShortCode(issue.shortCode)), issue.createdAt, issue.expiresAt);
      return issue;
    });
  }

  /**
   * Redeems a pairing secret, the QR token or the typed short code, once. A used, revoked or
   * expired secret returns false. Marks the phone app as paired.
   */
  redeemPairCode(secret: string): boolean {
    const trimmed = secret.trim();
    if (!trimmed || trimmed.length > 128) return false;
    const short = normalizeShortCode(trimmed);
    const shortHash = short.length === 8 ? sha256(short) : null;
    return this.store.transaction(() => {
      const nowIso = this.nowIso();
      const row = this.db
        .prepare(
          `SELECT id FROM onboarding_pair_codes
           WHERE (token_hash = ? OR short_code_hash = ?)
             AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > ?
           LIMIT 1`
        )
        .get(sha256(trimmed), shortHash ?? '-', nowIso) as { id: string } | undefined;
      if (!row) return false;
      this.db.prepare('UPDATE onboarding_pair_codes SET consumed_at = ? WHERE id = ?').run(nowIso, row.id);
      // The version guards the draft. Pairing the phone mid-setup must not make the setup window's
      // next save look stale, so the flag is written without moving it. read() recreates a row that
      // was deleted by hand.
      this.read();
      this.db.prepare('UPDATE onboarding_state SET mobile_app_paired = 1, updated_at = ? WHERE id = 1').run(nowIso);
      return true;
    });
  }

  /** The code that can pair right now, if any. For status displays; never returns a secret. */
  activePairCode(): { id: string; expiresAt: string } | null {
    const row = this.db
      .prepare(
        `SELECT id, expires_at FROM onboarding_pair_codes
         WHERE consumed_at IS NULL AND revoked_at IS NULL AND expires_at > ?
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(this.nowIso()) as { id: string; expires_at: string } | undefined;
    return row ? { id: String(row.id), expiresAt: String(row.expires_at) } : null;
  }
}
