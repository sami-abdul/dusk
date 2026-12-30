import { BRAND } from '../brand.js';

/**
 * The six-screen first run. Phase 3 owns this file.
 *
 * Progress is stored on the server, so a phone and a desktop see the same state. No record here has
 * a field for a credential.
 */

/** The screens, in the order they are shown. */
export const ONBOARDING_STEP_IDS = ['sample', 'connect', 'tidying', 'connectors', 'workstreams', 'alerts'] as const;
export type OnboardingStepId = (typeof ONBOARDING_STEP_IDS)[number];
export const ONBOARDING_STEP_COUNT = ONBOARDING_STEP_IDS.length;

/** A screen's 1-based place, as the header counts them. */
export function onboardingStepNumber(id: OnboardingStepId): number {
  return ONBOARDING_STEP_IDS.indexOf(id) + 1;
}

/**
 * The number each screen is saved and sent under, as `currentStep`. It is the screen's own, whatever its
 * place, and is never given to another one. So a setup left half done in an earlier order and a window
 * that an earlier build left open both name the right screen.
 */
const SAVED_AS: Readonly<Record<OnboardingStepId, number>> = {
  sample: 1, connect: 2, tidying: 4, connectors: 5, alerts: 6, workstreams: 7,
};
/** The list of threads to import, which stood before the plan. */
const RETIRED_IMPORT = 3;
export const LAST_SAVED_STEP = Math.max(...Object.values(SAVED_AS));

export const savedStep = (id: OnboardingStepId): number => SAVED_AS[id];

/** The screen a saved number opens. Whoever was at the list of threads has not answered about the plan yet. */
export function stepSavedAs(saved: number): OnboardingStepId {
  if (saved === RETIRED_IMPORT) return 'tidying';
  return ONBOARDING_STEP_IDS.find((id) => SAVED_AS[id] === saved) ?? 'sample';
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

/** The tag of a test alert, by which the page that sent it knows it again. */
export const TEST_ALERT_TAG = 'command-inbox-test';

/** `POST /api/push/test`. */
export interface TestAlertResult {
  sent: number;
  failed: number;
  /** Why the last failed one failed. Null when the browser's sign-up was gone or none failed. */
  refusal: AlertRefusal | null;
}

/**
 * What the person agreed to on the tidying step: the plan named on the button they pressed, with the
 * sentence on what tidying sends beside it, and the T3 profile the scan read that plan under.
 */
export interface MaintenanceConsent {
  plan: MaintenanceModelConfig;
  profile: string;
  /**
   * The sentence also said what sorting the work sends. Absent from an agreement that an earlier build
   * asked for, so nothing goes out for sorting on that one.
   */
  sorting?: true;
  /** The person agreed to look for missed questions in finished runs. */
  discovery?: true;
  /** The person agreed that the plan searches the tools they connected for what a request leaves out. */
  looking?: true;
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
  /** Chose to go without a listed plan. An empty list still gets a reminder. */
  declinedPlan?: true;
  quietHours: QuietHoursConfig;
  alerts: AlertPreferences;
}

export interface OnboardingPreferencesPatch {
  maintenanceModel?: MaintenanceModelConfig | null;
  maintenanceConsent?: MaintenanceConsent | null;
  declinedPlan?: true;
  quietHours?: Partial<QuietHoursConfig>;
  alerts?: Partial<AlertPreferences>;
}

/** `PATCH /api/onboarding/state`. */
export interface OnboardingStatePatch extends OnboardingPreferencesPatch {
  /** The screen, by its own number: see `savedStep`. */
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
  /** Skip the short-lived scan cache. */
  refresh?: boolean;
  /** Ask T3 for the plans again too, rather than reuse its answer of up to a minute ago. */
  freshPlans?: boolean;
}

/** A model a plan offers, with the thinking levels that model takes. */
export interface TidyingModel {
  id: string;
  label: string;
  efforts: { value: string; label: string }[];
  /** Medium, or the model's own default where it has no such level. Null when it takes none. */
  recommendedEffort: string | null;
  /** How much is left for this model, where that is not what `quota` of the plan says. */
  quota?: MaintenanceModelCandidate['quota'];
}

/** An automatic move needs positive evidence of a fixed price. A person can pick any plan. */
export function canStandIn(plan: Pick<MaintenanceModelCandidate, 'fixedPrice' | 'unread' | 'quota'>): boolean {
  return plan.fixedPrice === true && !plan.unread && plan.quota.healthy;
}

export interface MaintenanceModelCandidate {
  /** Covers the whole plan, regardless of which model is on the card. */
  fixedPrice?: boolean;
  /** T3 is still checking this plan at startup. */
  unread?: true;
  providerInstanceId: string;
  displayName: string;
  shortBadge: string;
  accentColor: string | null;
  driver: string;
  status: 'ok' | 'limited' | 'signed_out' | 'unknown';
  /** How much is left for the model tidying would run: the one it runs on now, or else the recommended one. */
  quota: {
    /** 100 minus the usage of the fullest window that counts; null when neither T3 nor the kit gives a number. */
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
    /** Some of its models have less room than `headroomPct`. Only a list of whole plans says so, in the reply box and on Health. */
    someLess?: boolean;
    /** Only this model is out of room: the plan has some left for its others. */
    oneModel?: boolean;
  };
  models: TidyingModel[];
  /** What tidying starts with on this plan until the person picks something else. */
  recommendedModel: string;
  recommendedEffort: string | null;
  /** The thinking levels of `recommendedModel`. A page an earlier build left open still reads them here. */
  effortOptionId: string | null;
  effortChoices: { value: string; label: string }[];
}

/** A plan of the T3 on this computer with the room it has as a whole, whether or not tidying can run on it. */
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

/** Why tidying cannot use a plan that T3 has, and what to do about it, or null where nothing helps. */
export interface PlanProblem {
  reason: string;
  advice: string | null;
}

/** A plan that T3 has and tidying cannot use. */
export type LeftOutPlan = Omit<T3Plan, 'quota'> & PlanProblem;

/** The plans of the T3 on this computer for tidying, as setup and Settings list them. */
export interface TidyingPlans {
  /** Best first: the order tidying tries them in. */
  candidates: MaintenanceModelCandidate[];
  /**
   * The plans that are on in T3 and tidying cannot use, in T3's order. Without a candidate, the ones that are
   * off there or were never set up follow, if tidying could run on them. Absent from an older server.
   */
  leftOut?: LeftOutPlan[];
  /** The plan the person picked before, which tidying runs on now. Null while none is picked. */
  inUse: MaintenanceModelConfig | null;
  /** The T3 profile these plans were read under, or `local` when T3's folder names none. */
  profile: string;
  /** Why there are none, or why they may be out of date, in plain words. Empty when T3 named them just now. */
  notes: string[];
  /** There is no T3 on this computer, so there is nothing to list. A plan on another computer cannot tidy here. */
  noT3?: true;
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
    /**
     * Open asks with newer messages after them, which makes them easy to miss. Null when nobody could
     * count them, such as from the machines' live lists, which hold no messages.
     */
    buriedAsks: number | null;
    excluded: { subagents: number; settled: number; archived: number; filtered: number; total: number };
  };
  maintenance: TidyingPlans;
  notes: string[];
  /**
   * True while no thread is here yet and a paired machine is still to send its own: the result is not
   * final and is never reused from the cache. Absent once any threads are here, also while another
   * machine still sends. `machines` says which one does.
   */
  connecting?: boolean;
}

/** `GET /api/onboarding/state`. */
export interface OnboardingStateDto {
  status: OnboardingStatus;
  installKind: InstallKind;
  /** The screen setup was left on, by its own number: see `stepSavedAs`. */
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
    /** A phone signed in with a code. */
    paired: boolean;
    nudgeDismissed: boolean;
    /** Show the side bar's reminder of a phone. */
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
export const SETTINGS_AUTOMATION_TAB = 'General';

/** What tidying does and what to pick, in the same words in setup and in Settings. */
export const TIDYING_ASK = `${BRAND.name} sorts your work and clears asks that no longer need you. Pick the plan that runs this.`;

/** What the agreement `looking` is about. Asked only where a connected tool can be searched. */
export const LOOKING_DISCLOSURE = 'To find what a request leaves out, it can also search the tools you connected, such as tasks, pull requests, chats and mail, and the notes on this computer, and read what it finds. ' +
  'Nothing is changed or marked as read there.';

export const TIDYING_MOVE_DISCLOSURE = "When it can't run, another of your plans gets them, but only one with a fixed price.";

/**
 * All that tidying sends, in the same words wherever a plan is picked or offered. A task that sends
 * anything else needs new words here first, and a mark in the agreement, as `sorting` is one. What the
 * person answers has no mark: whoever agreed before these words named it is not asked again.
 */
export const tidyingDisclosure = (discovery: boolean, looking = false) =>
  'The plan you pick gets what your agents ask and what you answer them, failed checks and conversations that wait for you, each message with its sender, channel, subject and day. ' +
  (discovery ? 'It also reads the last message of each finished run, to find questions that would be missed. It gets a few earlier messages for context. ' : '') +
  'What a request leaves out, it can look for in that conversation, back to its first message. ' + (looking ? `${LOOKING_DISCLOSURE} ` : '') +
  TIDYING_MOVE_DISCLOSURE + ' ' +
  'To sort your work, the plan you pick also gets the titles of threads, tasks and pull requests, the names of groups, workstreams, projects and repositories, the account, team or initiative behind them, how much is open in each, and any context you add.';

export const TIDYING_DISCLOSURE = tidyingDisclosure(true);

/** A fresh copy of the defaults: quiet 22:00 to 08:00, Tier-1 alerts on, routine turns muted. */
export function defaultOnboardingPreferences(): OnboardingPreferences {
  return {
    maintenanceModel: null,
    maintenanceConsent: null,
    quietHours: { enabled: true, start: '22:00', end: '08:00', timezone: null },
    alerts: { humanBlockingAsks: true, urgentFailures: true, routineAgentTurnsMuted: true },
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

/** Applies a partial edit. The maintenance model is replaced whole. */
export function mergePreferences(base: OnboardingPreferences, patch: OnboardingPreferencesPatch): OnboardingPreferences {
  const maintenanceModel = patch.maintenanceModel !== undefined ? patch.maintenanceModel : base.maintenanceModel;
  // A new plan without consent in the same edit is not agreed to, whatever was agreed before, and
  // consent that names another plan, such as a retry after another window changed it, counts for none.
  const consent = patch.maintenanceConsent !== undefined ? patch.maintenanceConsent
    : patch.maintenanceModel !== undefined ? null : base.maintenanceConsent;
  return {
    maintenanceModel,
    maintenanceConsent: consentFor(consent, maintenanceModel),
    ...(!maintenanceModel && (patch.declinedPlan || (patch.maintenanceModel === undefined && base.declinedPlan))
      ? { declinedPlan: true } : {}),
    quietHours: { ...base.quietHours, ...patch.quietHours },
    alerts: { ...base.alerts, ...patch.alerts },
  };
}

/** Merges two patches so the later one wins field by field. */
export function combinePatches<T extends OnboardingPreferencesPatch>(a: T, b: T): T {
  const out: T = { ...a, ...b };
  if (a.quietHours || b.quietHours) out.quietHours = { ...a.quietHours, ...b.quietHours };
  if (a.alerts || b.alerts) out.alerts = { ...a.alerts, ...b.alerts };
  // Consent belongs to the plan it came with: a later plan without it drops it.
  if (b.maintenanceModel !== undefined) {
    if (b.maintenanceConsent === undefined) out.maintenanceConsent = null;
    if (!b.declinedPlan) delete out.declinedPlan;
  }
  return out;
}
