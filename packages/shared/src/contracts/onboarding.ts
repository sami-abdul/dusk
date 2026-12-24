import { BRAND } from '../brand.js';

/**
 * The six-screen first run. Phase 3 owns this file.
 *
 * Progress is stored on the server, so a phone and a desktop see the same state. No record here has
 * a field for a credential, and the pairing code's secret never leaves the server.
 */

/** The screens, in the order they are shown. Step numbers in the API are 1-based. */
export const ONBOARDING_STEP_IDS = ['sample', 'connect', 'import', 'tidying', 'connectors', 'alerts'] as const;
export type OnboardingStepId = (typeof ONBOARDING_STEP_IDS)[number];
export const ONBOARDING_STEP_COUNT = ONBOARDING_STEP_IDS.length;

/** A screen's 1-based number, as the API and the header count them. */
export function onboardingStepNumber(id: OnboardingStepId): number {
  return ONBOARDING_STEP_IDS.indexOf(id) + 1;
}

export const ONBOARDING_STATUSES = ['not_started', 'in_progress', 'completed', 'skipped'] as const;
export type OnboardingStatus = (typeof ONBOARDING_STATUSES)[number];

/** `fresh`: the database held no live usage when onboarding first ran. `existing`: it did. */
export const INSTALL_KINDS = ['fresh', 'existing'] as const;
export type InstallKind = (typeof INSTALL_KINDS)[number];

/**
 * The subscription that runs background tidying. Tidying always runs on one: the fixed rules go
 * first, and the subscription takes the cases they leave unclear. It only uses a subscription the
 * operator already has in T3.
 */
export interface MaintenanceModelConfig {
  providerInstanceId: string;
  model: string;
  effort: string | null;
}

/** Quiet hours in the operator's own time zone. `timezone: null` reads the times in the server's own zone. */
export interface QuietHoursConfig {
  enabled: boolean;
  start: string;
  end: string;
  timezone: string | null;
}

/** Tier-1 push alerts. Routine agent turns stay muted unless the operator opts in. */
export interface AlertPreferences {
  humanBlockingAsks: boolean;
  urgentFailures: boolean;
  routineAgentTurnsMuted: boolean;
}

/** What may alert the person, and when not. Setup asks for it first and Settings changes it. */
export interface AlertSettings {
  quietHours: QuietHoursConfig;
  alerts: Pick<AlertPreferences, 'humanBlockingAsks' | 'urgentFailures'>;
}

/** `PATCH /api/alerts`. Only the fields it names change. */
export interface AlertSettingsPatch {
  quietHours?: Partial<QuietHoursConfig>;
  alerts?: Partial<AlertSettings['alerts']>;
}

/** An alert a browser's push service did not take, such as Apple's or Google's. */
export interface AlertRefusal {
  /** Who runs the service, such as `Apple`. */
  service: string;
  /** The answer in short, such as `403 BadJwtToken`, or null when the service could not be reached. */
  answer: string | null;
  at: string;
}

/** `POST /api/push/test`. */
export interface TestAlertResult {
  sent: number;
  failed: number;
  /** Why the last failed one failed. Null when the browser's sign-up was gone or none failed. */
  refusal: AlertRefusal | null;
}

/** Rename a detected workspace cluster, merge it into another cluster, or both. */
export interface WorkspaceClusterOverride {
  clusterId: string;
  label?: string;
  mergeInto?: string;
}

/**
 * What the person agreed to on the tidying step: the plan named on the button they pressed, with the
 * sentence on what tidying sends beside it, and the T3 profile the scan read that plan under.
 */
export interface MaintenanceConsent {
  plan: MaintenanceModelConfig;
  profile: string;
}

export interface OnboardingPreferences {
  maintenanceModel: MaintenanceModelConfig | null;
  /**
   * Set only when the person pressed the tidying step's button while this plan's name and the sentence
   * on what tidying sends were on screen. Picking a plan's card alone agrees to nothing. Finishing
   * setup records the pick only while the consent names the saved plan and the T3 profile on disk
   * still matches. It never names another plan: any change of plan clears it.
   */
  maintenanceConsent: MaintenanceConsent | null;
  quietHours: QuietHoursConfig;
  alerts: AlertPreferences;
  workspaceOverrides: WorkspaceClusterOverride[];
}

export interface OnboardingPreferencesPatch {
  maintenanceModel?: MaintenanceModelConfig | null;
  maintenanceConsent?: MaintenanceConsent | null;
  quietHours?: Partial<QuietHoursConfig>;
  alerts?: Partial<AlertPreferences>;
  workspaceOverrides?: WorkspaceClusterOverride[];
}

/** `PATCH /api/onboarding/state`. */
export interface OnboardingStatePatch extends OnboardingPreferencesPatch {
  currentStep?: number;
  mobileNudgeDismissed?: boolean;
  /** Optimistic concurrency: the write is refused when another tab saved first. */
  expectedVersion?: number;
}

/** `POST /api/onboarding/complete`. */
export interface OnboardingCompleteInput {
  /** Leave onboarding without committing the draft preferences. */
  skipped?: boolean;
  /** Final edits, applied to the draft before it is committed. */
  preferences?: OnboardingPreferencesPatch;
  /** The operator closed the mobile nudge with "later" rather than pairing. */
  mobileNudgeDismissed?: boolean;
  expectedVersion?: number;
}

/** `POST /api/onboarding/scan-preview`. */
export interface ScanPreviewRequest {
  /** Overrides to preview without saving them. */
  workspaceOverrides?: WorkspaceClusterOverride[];
  /** Skip the short-lived scan cache. */
  refresh?: boolean;
  /** Ask T3 for the plans again too, rather than reuse its answer of up to a minute ago. */
  freshPlans?: boolean;
}

export interface WorkspaceCluster {
  id: string;
  /** Name after renames. */
  label: string;
  /** Name derived from the T3 project. */
  suggestedLabel: string;
  threadCount: number;
  buriedAskCount: number;
  projectCount: number;
  /** Clusters folded into this one by merges. */
  mergedFrom: string[];
}

/** A model a plan offers, with the thinking levels that model takes. */
export interface TidyingModel {
  id: string;
  label: string;
  efforts: { value: string; label: string }[];
  /** The lightest level, or null when the model takes none. */
  recommendedEffort: string | null;
}

export interface MaintenanceModelCandidate {
  providerInstanceId: string;
  displayName: string;
  shortBadge: string;
  accentColor: string | null;
  driver: string;
  status: 'ok' | 'limited' | 'signed_out' | 'unknown';
  quota: {
    /** 100 minus the usage of the fullest quota window; null when neither T3 nor the kit gives a number. */
    headroomPct: number | null;
    fiveHourUsedPct: number | null;
    sevenDayUsedPct: number | null;
    exhausted: boolean;
    /** Can run tidying now: signed in, enabled and not out of room. Unknown room does not stop it. */
    healthy: boolean;
    /** Where the numbers came from: T3's own usage limits, the kit's readings, or nowhere. */
    source: 't3' | 'kit' | null;
    /** A short plain reason when there are no numbers or the plan cannot serve, such as T3 needing usage access. */
    note: string | null;
    /** When a plan that is out of room has room again, as far as T3 or the kit says. */
    resetsAt?: string | null;
    /** Some of its models have less room than `headroomPct`. Only the list where a person picks a plan says so. */
    someLess?: boolean;
  };
  models: TidyingModel[];
  /** The lightest model, and its lightest thinking level. */
  recommendedModel: string;
  recommendedEffort: string | null;
  /** The thinking levels of `recommendedModel`. A page an earlier build left open still reads them here. */
  effortOptionId: string | null;
  effortChoices: { value: string; label: string }[];
}

/** A plan of the T3 on this computer with the room it has, whether or not tidying can run on it. */
export type T3Plan = Pick<
  MaintenanceModelCandidate, 'providerInstanceId' | 'displayName' | 'shortBadge' | 'accentColor' | 'driver' | 'quota'
>;

/** `GET /api/plans`: the plans that are turned on in the T3 on this computer, in T3's own order. */
export interface T3Plans {
  plans: T3Plan[];
  /** T3 named them itself just now. Otherwise they are what it said before, and may be out of date. */
  live: boolean;
}

/** The plan picked for tidying while T3 says that it cannot run, on an install whose tidying runs on a schedule. */
export interface TidyingFault {
  /** The plan, whose quota says why, or null when T3 no longer has it. */
  plan: Pick<T3Plan, 'providerInstanceId' | 'displayName' | 'driver' | 'quota'> | null;
  /** Another plan does the tidying meanwhile. */
  covered: boolean;
}

/** The plans tidying can run on, as setup and Settings list them. */
export interface TidyingPlans {
  /** Best first: the order tidying tries them in. */
  candidates: MaintenanceModelCandidate[];
  /** The plan the person picked before, which tidying runs on now. Null while none is picked. */
  inUse: MaintenanceModelConfig | null;
  /** The T3 profile these plans were read under, or `local` when T3's folder names none. */
  profile: string;
  /** Why there are none, or why they may be out of date, in plain words. Empty when T3 named them just now. */
  notes: string[];
}

export const SCAN_MACHINE_STATES = ['read', 'sending', 'offline', 'signed_out', 'off'] as const;
export type ScanMachineState = (typeof SCAN_MACHINE_STATES)[number];

/** A machine of a scan: this device when its T3 was read, and every machine in Connections. */
export interface ScanMachine {
  /** T3's ID of the machine, as in Connections. */
  id: string;
  name: string;
  /** The device this server runs on. */
  thisDevice: boolean;
  /** Its threads in the scan. Those of all machines add up to `totals.userThreads`. */
  threads: number;
  /**
   * `read`: its whole list is here. `sending`: it is connecting or still sends its list, so a scan
   * shortly after may hold more. `offline`: it does not answer. `signed_out`: it no longer takes this
   * pairing. `off`: a person turned it off in Connections. A machine that sent its list and then went
   * offline or signed out still counts with the threads it sent.
   */
  state: ScanMachineState;
}

export interface ScanPreviewResult {
  /** `live` read T3 now, `cached` reused a scan from the last few seconds, `synthetic` is a sample. */
  source: 'live' | 'cached' | 'synthetic';
  readOnly: true;
  scannedAt: string;
  t3Connected: boolean;
  /** This device first, then the others by name. Empty for the sample. */
  machines: ScanMachine[];
  totals: {
    userThreads: number;
    /** Null when nobody could count them, such as from the machines' live lists, which hold no messages. */
    buriedAsks: number | null;
    excluded: { subagents: number; settled: number; archived: number; filtered: number; total: number };
  };
  clusters: WorkspaceCluster[];
  maintenance: TidyingPlans;
  notes: string[];
  /**
   * True while no thread is here yet and a paired machine is still to send its own: the result is not
   * final and is never reused from the cache. Absent once any threads are here, also while another
   * machine still sends. `machines` says which one does.
   */
  connecting?: boolean;
}

/** A single-use phone pairing code. `payload` is the deep link inside the QR code. */
export interface MobilePairSession {
  shortCode: string;
  expiresAt: string;
  ttlSeconds: number;
  payload: string;
  qr: {
    version: number;
    size: number;
    /** One string per row, `1` for a dark module, without the quiet zone. */
    modules: string[];
    svgDataUri: string;
  };
  install: { appStore: string | null; testFlight: string | null; android: string | null };
}

/**
 * `POST /api/onboarding/mobile-pair-redeem`, sent by the phone app. `code` is the QR deep link's
 * secret or the typed short code. A code works once, until it expires or a newer code replaces it.
 */
export interface MobilePairRedeemRequest {
  code: string;
}

/** `GET /api/onboarding/state`. */
export interface OnboardingStateDto {
  status: OnboardingStatus;
  installKind: InstallKind;
  currentStep: number;
  /** Open onboarding on load: a fresh install, or a replay the operator asked for. */
  shouldAutoStart: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  preferences: OnboardingPreferences;
  committedPreferences: OnboardingPreferences | null;
  mobile: {
    paired: boolean;
    nudgeDismissed: boolean;
    /** Show the sidebar's mobile pairing pill. */
    showPill: boolean;
  };
  environment: {
    localT3Detected: boolean;
    hostLabel: string;
    /** How far T3 is set up here. Absent from an older server. */
    t3?: T3InstallState;
  };
}

/** `ready` once T3 has run here, `not_opened` when it is installed but never opened, `not_installed` otherwise. */
export type T3InstallState = 'ready' | 'not_opened' | 'not_installed';

/** What setup tells a newcomer whose T3 is not ready yet. The server's pairing errors say the same. */
export const T3_SETUP_GUIDANCE: Readonly<Record<Exclude<T3InstallState, 'ready'>, string>> = {
  not_installed: 'T3 Code is not installed on this machine. Install T3 Code, open it once, then try again.',
  not_opened: 'T3 Code has not been opened on this machine yet. Open T3 Code once, then try again.',
};

// ---- Rules both sides apply ----

/** The Settings tab that holds the tidying plan picker, as the tab shows it and as cards name it. */
export const SETTINGS_AUTOMATION_TAB = 'Automation & Rules';

/** What tidying does and what to pick, in the same words in setup and in Settings. */
export const TIDYING_ASK = `${BRAND.name} clears asks that no longer need you. Pick the plan that runs this.`;

/**
 * All that tidying sends, in the same words wherever a plan is picked or offered. A task that sends
 * anything else needs new words here first.
 */
export const TIDYING_DISCLOSURE =
  "Tidying sends open asks, failed checks and conversations that wait for you, each message with its sender, channel, subject and day, to the plan you pick, and to another of your plans when that one can't run.";

/** A fresh copy of the defaults: quiet 22:00 to 08:00, Tier-1 alerts on, routine turns muted. */
export function defaultOnboardingPreferences(): OnboardingPreferences {
  return {
    maintenanceModel: null,
    maintenanceConsent: null,
    quietHours: { enabled: true, start: '22:00', end: '08:00', timezone: null },
    alerts: { humanBlockingAsks: true, urgentFailures: true, routineAgentTurnsMuted: true },
    workspaceOverrides: [],
  };
}

/** Whether two picks are the same plan, model and thinking level. No pick is never the same as another. */
export const samePlan = (a: MaintenanceModelConfig | null | undefined, b: MaintenanceModelConfig | null | undefined): boolean =>
  Boolean(a && b && a.providerInstanceId === b.providerInstanceId && a.model === b.model && (a.effort ?? null) === (b.effort ?? null));

/** The consent, only while it names this very plan. */
export function consentFor(
  consent: MaintenanceConsent | null | undefined,
  plan: MaintenanceModelConfig | null
): MaintenanceConsent | null {
  return consent && samePlan(consent.plan, plan) ? consent : null;
}

/** Applies a change from Settings, field by field. */
export function mergeAlertSettings(base: AlertSettings, patch: AlertSettingsPatch): AlertSettings {
  return {
    quietHours: { ...base.quietHours, ...patch.quietHours },
    alerts: { ...base.alerts, ...patch.alerts },
  };
}

/** Applies a partial edit. Lists and the maintenance model are replaced whole. */
export function mergePreferences(base: OnboardingPreferences, patch: OnboardingPreferencesPatch): OnboardingPreferences {
  const maintenanceModel = patch.maintenanceModel !== undefined ? patch.maintenanceModel : base.maintenanceModel;
  // A new plan without consent in the same edit is not agreed to, whatever was agreed before, and
  // consent that names another plan, such as a retry after another window changed it, counts for none.
  const consent = patch.maintenanceConsent !== undefined ? patch.maintenanceConsent
    : patch.maintenanceModel !== undefined ? null : base.maintenanceConsent;
  return {
    maintenanceModel,
    maintenanceConsent: consentFor(consent, maintenanceModel),
    quietHours: { ...base.quietHours, ...patch.quietHours },
    alerts: { ...base.alerts, ...patch.alerts },
    workspaceOverrides: patch.workspaceOverrides ?? base.workspaceOverrides,
  };
}

/** Merges two patches so the later one wins field by field. */
export function combinePatches<T extends OnboardingPreferencesPatch>(a: T, b: T): T {
  const out: T = { ...a, ...b };
  if (a.quietHours || b.quietHours) out.quietHours = { ...a.quietHours, ...b.quietHours };
  if (a.alerts || b.alerts) out.alerts = { ...a.alerts, ...b.alerts };
  // Consent belongs to the plan it came with: a later plan without it drops it.
  if (b.maintenanceModel !== undefined && b.maintenanceConsent === undefined) out.maintenanceConsent = null;
  return out;
}

/** A workspace name as it is stored: NFKC, with runs of white space collapsed and the ends trimmed. */
export function normalizeClusterLabel(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

/** Follows merge chains and returns a cluster on a cycle, which would make a cluster vanish. */
export function findMergeCycle(overrides: readonly WorkspaceClusterOverride[]): string | null {
  const next = new Map<string, string>();
  for (const o of overrides) if (o.mergeInto) next.set(o.clusterId, o.mergeInto);
  for (const start of next.keys()) {
    const seen = new Set<string>([start]);
    let cursor = next.get(start);
    while (cursor !== undefined) {
      if (seen.has(cursor)) return start;
      seen.add(cursor);
      cursor = next.get(cursor);
    }
  }
  return null;
}

/**
 * The workspace ID of a paired machine's threads in setup's snapshot. A project's ID is a slug with
 * no colon after `ws:`, so no project can have it.
 */
export function machineClusterId(id: string): string {
  return `${id}:machine`;
}

/** True for a paired machine's workspace ID, as `machineClusterId` makes it. */
export function isMachineClusterId(id: string): boolean {
  return id.endsWith(':machine');
}

/**
 * Saved choices as they apply to these clusters. A machine's workspace once had its name's plain ID,
 * and now has `machineClusterId` of it. A choice saved under the plain ID is moved to the machine's
 * ID when this scan has the machine and no workspace with the plain ID, unless a choice was already
 * saved under the machine's ID, which wins. Choices for workspaces this scan lacks are kept as they
 * are. Showing and editing both go through this.
 */
export function resolveClusterOverrides(
  clusters: readonly Pick<WorkspaceCluster, 'id'>[],
  overrides: readonly WorkspaceClusterOverride[]
): WorkspaceClusterOverride[] {
  const ids = new Set(clusters.map((c) => c.id));
  const saved = new Set(overrides.map((o) => o.clusterId));
  const translate = (id: string): string => (!ids.has(id) && ids.has(machineClusterId(id)) ? machineClusterId(id) : id);
  const out: WorkspaceClusterOverride[] = [];
  // Merges kept so far. A translated merge can close a loop with one saved under a machine's own ID,
  // which would hide both workspaces and which the server refuses, so such a merge is dropped.
  const edges = new Map<string, string>();
  const loops = (from: string, into: string): boolean => {
    const seen = new Set<string>();
    for (let cursor: string | undefined = into; cursor !== undefined && !seen.has(cursor); cursor = edges.get(cursor)) {
      if (cursor === from) return true;
      seen.add(cursor);
    }
    return false;
  };
  for (const o of overrides) {
    const clusterId = translate(o.clusterId);
    if (clusterId !== o.clusterId && saved.has(clusterId)) continue;
    const next: WorkspaceClusterOverride = { clusterId };
    if (o.label) next.label = o.label;
    const into = o.mergeInto ? translate(o.mergeInto) : undefined;
    if (into && into !== clusterId && !loops(clusterId, into)) {
      next.mergeInto = into;
      edges.set(clusterId, into);
    }
    if (next.label || next.mergeInto) out.push(next);
  }
  return out;
}

/**
 * Renames clusters, then folds merged clusters into their targets. A merge whose target no longer
 * exists is ignored rather than hiding threads. The browser applies it so a change shows at once;
 * the server applies it to the next scan.
 */
export function applyClusterOverrides(
  clusters: readonly WorkspaceCluster[],
  overrides: readonly WorkspaceClusterOverride[]
): WorkspaceCluster[] {
  const byId = new Map(clusters.map((c) => [c.id, { ...c, mergedFrom: [...c.mergedFrom] }]));
  const mergeInto = new Map<string, string>();
  for (const o of resolveClusterOverrides(clusters, overrides)) {
    const cluster = byId.get(o.clusterId);
    if (!cluster) continue;
    if (o.label) cluster.label = o.label;
    if (o.mergeInto) mergeInto.set(o.clusterId, o.mergeInto);
  }
  const finalTarget = (id: string): string | null => {
    const seen = new Set<string>([id]);
    let cursor = mergeInto.get(id);
    let last: string | null = null;
    while (cursor !== undefined && byId.has(cursor) && !seen.has(cursor)) {
      seen.add(cursor);
      last = cursor;
      cursor = mergeInto.get(cursor);
    }
    return last;
  };
  const removed = new Set<string>();
  for (const id of mergeInto.keys()) {
    const target = finalTarget(id);
    if (!target) continue;
    const source = byId.get(id)!;
    const into = byId.get(target)!;
    into.threadCount += source.threadCount;
    into.buriedAskCount += source.buriedAskCount;
    into.projectCount += source.projectCount;
    into.mergedFrom.push(source.id);
    removed.add(id);
  }
  for (const cluster of byId.values()) {
    // Report every cluster folded in, including those folded into a cluster that merged later.
    cluster.mergedFrom = cluster.mergedFrom.filter((id) => removed.has(id));
  }
  return [...byId.values()]
    .filter((c) => !removed.has(c.id))
    .sort((a, b) => b.threadCount - a.threadCount || a.label.localeCompare(b.label));
}
