import { agreedPlan, leftOutRow, planOffer, planOnScreen, type PlanOffer } from '../tidying/plans';
import { idleScan, type ScanState } from './import-plan';
import {
  mergePreferences,
  onboardingStepNumber,
  ONBOARDING_STEP_COUNT,
  ONBOARDING_STEPS,
  samePlan,
  savedStep,
  stepSavedAs,
  type MaintenanceConsent,
  type MaintenanceModelCandidate,
  type MaintenanceModelConfig,
  type OnboardingPreferences,
  type OnboardingPreferencesPatch,
  type OnboardingStateDto,
  type OnboardingStatePatch,
  type ScanPreviewResult,
} from './onboarding-types';

/** The screen that asks which plan runs tidying. */
export const TIDYING_STEP = onboardingStepNumber('tidying');
/** The screen that connects tools. */
export const TOOLS_STEP = onboardingStepNumber('connectors');
/** The screen that shows what came in from T3. */
export const WORK_STEP = onboardingStepNumber('workstreams');

/** The flow's state: where the operator is, the choices so far, the scan and the final save. */
export interface FlowState {
  step: number;
  direction: 1 | -1;
  /** The furthest screen reached; the step dashes jump back to any screen up to it. */
  furthest: number;
  prefs: OnboardingPreferences;
  /** The card picked on the tidying step. It is saved, and agreed to, only by that step's button. */
  pick: MaintenanceModelConfig | null;
  /** The person went on without a plan, because there was none to pick. */
  later: boolean;
  /**
   * What another window decided about the plan: the ID of the one it agreed to, or null for going on
   * without one. The tidying step says so until this window gives its own answer.
   */
  elsewhere: { plan: string | null } | null;
  scan: ScanState;
  finishing: boolean;
  finishError: string | null;
}

export type FlowAction =
  | { type: 'go'; step: number }
  | { type: 'prefs'; patch: OnboardingPreferencesPatch }
  | { type: 'newer'; patch: OnboardingPreferencesPatch }
  | { type: 'pick'; pick: MaintenanceModelConfig }
  | { type: 'tidying-settled'; later: boolean }
  | { type: 'scan-start' }
  | { type: 'scan-done'; result: ScanPreviewResult }
  /**
   * What an earlier read found stays. With `threadsOnly` no read failed: only a machine's threads never
   * came. `quiet` was a read of setup's own, which takes nothing off the screen.
   */
  | { type: 'scan-failed'; error: string; threadsOnly?: boolean; quiet?: boolean }
  | { type: 'scan-waited' }
  | { type: 'finish-start' }
  | { type: 'finish-failed'; error: string };

export function clampStep(step: number): number {
  const n = Number.isFinite(step) ? Math.round(step) : 1;
  return Math.min(Math.max(n, 1), ONBOARDING_STEP_COUNT);
}

/** A first run picks up at the saved screen; a replay always starts at the sample inbox. */
export function startStep(state: OnboardingStateDto | null, firstRun: boolean): number {
  return firstRun && state?.status === 'in_progress' ? onboardingStepNumber(stepSavedAs(state.currentStep)) : 1;
}

/** The number to save for the screen at this place. */
export const savedPlace = (step: number): number => savedStep(ONBOARDING_STEPS[clampStep(step) - 1].id);

/**
 * How setup opens. Only a setup picked up in the middle shows the plan the person agreed to in it as
 * picked. A new run and a replay pick none, whatever plan is in use.
 */
export function initialFlowState(prefs: OnboardingPreferences, step = 1, resumed = false): FlowState {
  const start = clampStep(step);
  const pick = resumed ? agreedPlan(prefs) : null;
  return {
    step: start, direction: 1, furthest: start, prefs, pick, later: resumed && start > TIDYING_STEP && !pick, elsewhere: null,
    scan: idleScan, finishing: false, finishError: null,
  };
}

/**
 * Brings in what another window saved. A plan it agreed to stays the recorded one, and shows as picked
 * here unless this window has another card picked and not agreed to yet. A window that had agreed to a
 * plan of its own goes back to the tidying step, so the person sees what counts now. When the other
 * window went on without a plan, this one's stays picked there, and one press records it again.
 */
export function takeNewer(state: FlowState, patch: OnboardingPreferencesPatch): FlowState {
  const ours = agreedPlan(state.prefs);
  const prefs = mergePreferences(state.prefs, patch);
  const theirs = agreedPlan(prefs);
  if (samePlan(ours, theirs) || (!ours && !theirs)) return { ...state, prefs };
  const pick = theirs && (state.pick === null || samePlan(state.pick, ours)) ? theirs : state.pick;
  const back = ours !== null && state.step > TIDYING_STEP;
  return {
    ...state, prefs, pick, elsewhere: { plan: theirs?.providerInstanceId ?? null },
    ...(back ? { step: TIDYING_STEP, direction: -1 as const } : {}),
  };
}

/** What the tidying step has to offer: plans to pick from, or why there are none. */
export type TidyingOffer = PlanOffer | { kind: 'reading' };

export function tidyingOffer(scan: ScanState): TidyingOffer {
  if (scan.status !== 'ready' && scan.status !== 'error') return { kind: 'reading' };
  // A scan that only gave up waiting for a machine's threads has the plans it read.
  return planOffer(scan.result?.maintenance ?? null, scan.stale);
}

/**
 * What the tidying step's button does now, or null while it is off. `key` names the answer exactly, so
 * Enter gives it only once this very answer has been on screen for a moment.
 */
export type TidyingAnswer =
  | { kind: 'agree'; key: string; plan: MaintenanceModelCandidate; consent: MaintenanceConsent }
  /** The person agreed to a plan before, and what can be read now neither shows it nor speaks against it. */
  | { kind: 'keep'; key: string }
  | { kind: 'later'; key: string }
  | null;

export function tidyingAnswer(state: Pick<FlowState, 'scan' | 'pick' | 'prefs'>): TidyingAnswer {
  const offer = tidyingOffer(state.scan);
  if (offer.kind === 'reading') return null;
  const before = agreedPlan(state.prefs);
  const agreed = leftOutRow(offer, before?.providerInstanceId) ? null : before;
  if (offer.kind === 'plans') {
    const on = planOnScreen(offer.plans, state.pick);
    if (on) return { kind: 'agree', key: JSON.stringify(on.consent), ...on };
    // A list with a note did not come from T3 just now, so it may lack the plan agreed to before.
    const lacksAgreed = agreed !== null && offer.plans.notes.length > 0 && !planOnScreen(offer.plans, agreed);
    return lacksAgreed && (!state.pick || samePlan(state.pick, agreed)) ? { kind: 'keep', key: 'keep' } : null;
  }
  return offer.kind === 'unread' && agreed ? { kind: 'keep', key: 'keep' } : { kind: 'later', key: 'later' };
}

/**
 * Whether a step dash opens its screen: any screen reached before, except those past the tidying step
 * while the person stands at or before it and has not agreed to what its button says now.
 */
export function canOpen(state: FlowState, step: number): boolean {
  if (step > state.furthest) return false;
  if (step <= TIDYING_STEP || state.step > TIDYING_STEP) return true;
  const answer = tidyingAnswer(state);
  if (answer?.kind === 'later') return state.later;
  if (state.elsewhere !== null || !samePlan(agreedPlan(state.prefs), state.pick)) return false;
  if (answer?.kind === 'agree') {
    const agreed = state.prefs.maintenanceConsent;
    return answer.consent.profile === agreed?.profile && answer.consent.sorting === agreed.sorting;
  }
  return answer?.kind === 'keep' || tidyingOffer(state.scan).kind === 'reading';
}

export function flowReducer(state: FlowState, action: FlowAction): FlowState {
  switch (action.type) {
    case 'go': {
      const step = clampStep(action.step);
      if (step === state.step || state.finishing) return state;
      return {
        ...state,
        step,
        direction: step > state.step ? 1 : -1,
        furthest: Math.max(state.furthest, step),
        finishError: null,
      };
    }
    case 'prefs':
      return { ...state, prefs: mergePreferences(state.prefs, action.patch) };
    case 'newer':
      return takeNewer(state, action.patch);
    case 'pick':
      return { ...state, pick: action.pick };
    case 'tidying-settled':
      return { ...state, later: action.later, elsewhere: null };
    case 'scan-start':
      return { ...state, scan: { status: 'loading', result: state.scan.result, error: null } };
    case 'scan-done':
      return { ...state, scan: { status: 'ready', result: action.result, error: null } };
    case 'scan-failed':
      // The new object is what the next quiet read follows, also after a wait that is over: a machine
      // that connected since is read again.
      if (action.quiet && state.scan.status === 'ready') return { ...state, scan: { ...state.scan, waited: undefined } };
      return { ...state, scan: { status: 'error', result: state.scan.result, error: action.error, ...(action.threadsOnly ? { waited: true } : { stale: true }) } };
    case 'scan-waited':
      return { ...state, scan: { ...state.scan, waited: true } };
    case 'finish-start':
      return { ...state, finishing: true, finishError: null };
    case 'finish-failed':
      return { ...state, finishing: false, finishError: action.error };
    default:
      return state;
  }
}

/** Every choice as one patch, so the final save matches the screen even if a draft save was lost. */
export function preferencesPatch(prefs: OnboardingPreferences): OnboardingPreferencesPatch {
  return {
    maintenanceModel: prefs.maintenanceModel,
    maintenanceConsent: prefs.maintenanceConsent,
    quietHours: { ...prefs.quietHours },
    alerts: { ...prefs.alerts },
  };
}

/** Quiet hours mean the operator's own clock: fill in the browser's zone when none is saved. */
export function withTimeZone(prefs: OnboardingPreferences, timeZone: string | null): OnboardingPreferences {
  if (prefs.quietHours.timezone || !timeZone) return prefs;
  return { ...prefs, quietHours: { ...prefs.quietHours, timezone: timeZone } };
}

export type FlowKeyIntent = 'next' | 'escape' | null;

/** What a key does at the flow level once the screen has had its turn. */
export function flowKeyIntent(key: {
  key: string;
  typing: boolean;
  onControl: boolean;
  modifier: boolean;
  handled: boolean;
}): FlowKeyIntent {
  if (key.modifier || key.handled) return null;
  if (key.key === 'Escape') return 'escape';
  if (key.key === 'Enter' && !key.typing && !key.onControl) return 'next';
  return null;
}

export function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/** Choices kept as objects, which another window can change one key at a time. */
const NESTED_CHOICES = ['quietHours', 'alerts'] as const;
const isNested = (key: string) => NESTED_CHOICES.some((nested) => nested === key);
/** The tidying plan and the agreement to it. One without the other means nothing, so they travel as one. */
const PLAN_KEYS = ['maintenanceModel', 'maintenanceConsent'] as const;

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value));

/**
 * The choices another window saved since `base`, the setup this window last read, as a patch that
 * brings this window up to `current`. Objects such as quiet hours are compared key by key.
 */
export function newerChoices(base: OnboardingStateDto | undefined, current: OnboardingStateDto): OnboardingPreferencesPatch {
  if (!base) return preferencesPatch(current.preferences);
  const out: Record<string, unknown> = {};
  for (const key of NESTED_CHOICES) {
    const before: Record<string, unknown> = { ...base.preferences[key] };
    const changed = Object.entries(current.preferences[key]).filter(([sub, value]) => !same(before[sub], value));
    if (changed.length > 0) out[key] = Object.fromEntries(changed);
  }
  if (PLAN_KEYS.some((key) => !same(base.preferences[key], current.preferences[key]))) {
    for (const key of PLAN_KEYS) out[key] = current.preferences[key];
  }
  return out as OnboardingPreferencesPatch;
}

/**
 * A draft patch with every field another window changed since `base` taken out, so sending it again
 * never writes over a newer choice. What is left still names this window's own changes. With no
 * `base` nothing can be told apart, so nothing is kept.
 */
export function rebasePatch(
  patch: OnboardingStatePatch,
  base: OnboardingStateDto | undefined,
  current: OnboardingStateDto
): OnboardingStatePatch {
  if (!base) return {};
  const newer = newerChoices(base, current) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'expectedVersion' || value === undefined) continue;
    if (key === 'currentStep') {
      if (base.currentStep === current.currentStep) out[key] = value;
    } else if (key === 'mobileNudgeDismissed') {
      out[key] = value;
    } else if (!(key in newer)) {
      out[key] = value;
    } else if (isNested(key) && isObject(value) && isObject(newer[key])) {
      const changed = newer[key] as Record<string, unknown>;
      const kept = Object.fromEntries(Object.entries(value).filter(([sub]) => !(sub in changed)));
      if (Object.keys(kept).length > 0) out[key] = kept;
    }
  }
  return out as OnboardingStatePatch;
}

/** How long the tidying step's answer must have been on screen before Enter may give it. */
export const PLAN_SEEN_MS = 600;

/** The answer Enter would give on the tidying step, and since when it has been known on screen. */
export type SeenPlan = { key: string; since: number } | null;

/**
 * What Enter on the tidying step does, decided from the current state when the key arrives. With no
 * answer to give (`key` null) it passes, and nothing happens. Otherwise it passes only with a record
 * that this exact answer has been on screen for PLAN_SEEN_MS; no record, or one for another, refuses
 * and starts the clock. `now` must come from a clock that cannot be set back.
 */
export function enterOnPlan(seen: SeenPlan, key: string | null, now: number): { pass: boolean; seen: SeenPlan } {
  if (key === null) return { pass: true, seen };
  if (!seen || seen.key !== key) return { pass: false, seen: { key, since: now } };
  return { pass: now - seen.since >= PLAN_SEEN_MS, seen };
}
