import type { T3InstallState } from '@dusk/shared';
import { agreedPlan, leftOutRow, planOffer, planOnScreen, type PlanOffer } from '../tidying/plans';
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
import { idleScan, type ScanState } from './plan-scan';

/** The screen that asks which plan runs tidying. */
export const TIDYING_STEP = onboardingStepNumber('tidying');
/** The screen that connects tools. */
export const TOOLS_STEP = onboardingStepNumber('connectors');
/** The screen that shows what the person works on. */
export const WORK_STEP = onboardingStepNumber('workstreams');

/** The flow's state: where the operator is, the choices so far, the scan and the final save. */
export interface FlowState {
  step: number;
  direction: 1 | -1;
  /** The furthest screen reached; the step dashes jump back to any screen up to it. */
  furthest: number;
  /** T3 is set up on this computer. Every plan is one of its, so without it no screen asks for one. */
  hasT3: boolean;
  prefs: OnboardingPreferences;
  /** The card picked on the tidying step. It is saved, and agreed to, only by that step's button. */
  pick: MaintenanceModelConfig | null;
  /** The person went on without a plan, by choice or because there was none to pick. */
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
  | { type: 't3'; hasT3: boolean }
  | { type: 'prefs'; patch: OnboardingPreferencesPatch }
  | { type: 'newer'; patch: OnboardingPreferencesPatch }
  | { type: 'pick'; pick: MaintenanceModelConfig }
  | { type: 'tidying-settled'; later: boolean }
  | { type: 'scan-start' }
  | { type: 'scan-done'; result: ScanPreviewResult }
  /** What an earlier read found stays. `quiet` was a read of setup's own, which takes nothing off the screen. */
  | { type: 'scan-failed'; quiet?: boolean }
  | { type: 'scan-waited' }
  | { type: 'finish-start' }
  | { type: 'finish-failed'; error: string };

export function clampStep(step: number): number {
  const n = Number.isFinite(step) ? Math.round(step) : 1;
  return Math.min(Math.max(n, 1), ONBOARDING_STEP_COUNT);
}

/** Whether T3 is set up on the computer that Dusk runs on. An earlier server does not say, and asks for a plan. */
export const isSetUp = (t3: T3InstallState | undefined): boolean => t3 === undefined || t3 === 'ready';

/**
 * A first run picks up at the saved screen; a replay always starts at the sample inbox. Without a T3 the
 * screen for the plan is left out, and the one before it says what is missing.
 */
export function startStep(state: OnboardingStateDto | null, firstRun: boolean): number {
  if (!firstRun || state?.status !== 'in_progress') return 1;
  const step = onboardingStepNumber(stepSavedAs(state.currentStep));
  return step === TIDYING_STEP && !isSetUp(state.environment.t3) ? step - 1 : step;
}

/**
 * The screens of this setup in order, by their places among all of them. The one that is open is always among them,
 * whatever becomes of T3 meanwhile.
 */
export const screensOf = ({ step, hasT3 }: Pick<FlowState, 'step' | 'hasT3'>): number[] =>
  ONBOARDING_STEPS.map((_, i) => i + 1).filter((place) => place !== TIDYING_STEP || hasT3 || step === place);

/** The screen after this one, or with -1 the one before it. */
export function screenBeside(state: Pick<FlowState, 'step' | 'hasT3'>, from: number, by: 1 | -1): number {
  const screens = screensOf(state);
  return screens[screens.indexOf(from) + by] ?? from;
}

/** The number to save for the screen at this place. */
export const savedPlace = (step: number): number => savedStep(ONBOARDING_STEPS[clampStep(step) - 1].id);

/**
 * How setup opens. Only a setup picked up in the middle shows the plan the person agreed to in it as
 * picked. A new run and a replay pick none, whatever plan is in use.
 */
export function initialFlowState(prefs: OnboardingPreferences, step = 1, resumed = false, hasT3 = true): FlowState {
  const start = clampStep(step);
  const pick = resumed ? agreedPlan(prefs) : null;
  return {
    step: start, direction: 1, furthest: start, hasT3, prefs, pick, later: resumed && start > TIDYING_STEP && !pick, elsewhere: null,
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
  if (state.prefs.declinedPlan === prefs.declinedPlan && (samePlan(ours, theirs) || (!ours && !theirs))) return { ...state, prefs };
  const pick = theirs && (state.pick === null || samePlan(state.pick, ours)) ? theirs : state.pick;
  const back = (ours !== null || state.prefs.declinedPlan || prefs.declinedPlan) && state.step > TIDYING_STEP && state.hasT3;
  return {
    ...state, prefs, pick, later: !!prefs.declinedPlan, elsewhere: { plan: theirs?.providerInstanceId ?? null },
    ...(back ? { step: TIDYING_STEP, direction: -1 as const } : {}),
  };
}

/** What the tidying step has to offer: plans to pick from, or why there are none. */
export type TidyingOffer = PlanOffer | { kind: 'reading' };

export function tidyingOffer(scan: ScanState): TidyingOffer {
  if (scan.status !== 'ready' && scan.status !== 'error') return { kind: 'reading' };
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
  | { kind: 'later'; key: string; declinedPlan?: true }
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

/** The quiet button can clear the draft even when the main button has a plan to agree to. */
export function withoutPlanAnswer(state: Pick<FlowState, 'scan' | 'pick' | 'prefs'>): TidyingAnswer {
  if (state.scan.status !== 'ready') return null;
  const offer = tidyingOffer(state.scan);
  if (offer.kind !== 'plans' || tidyingAnswer(state)?.kind === 'keep') return null;
  // A draft in another window need not be running. Only the scan says which plan is in use.
  return offer.plans.inUse
    ? { kind: 'later', key: 'keep-in-use' }
    : { kind: 'later', key: 'without-plan', declinedPlan: true };
}

/**
 * Whether a step dash opens its screen: any screen reached before, except those past the tidying step
 * while the person stands at or before it and has not agreed to what its button says now.
 */
export function canOpen(state: FlowState, step: number): boolean {
  if (step > state.furthest) return false;
  if (step <= TIDYING_STEP || state.step > TIDYING_STEP || !screensOf(state).includes(TIDYING_STEP)) return true;
  const answer = tidyingAnswer(state);
  if (state.prefs.declinedPlan && !state.pick && !state.elsewhere) return true;
  if (answer?.kind === 'later') return state.later;
  if (state.elsewhere !== null || !samePlan(agreedPlan(state.prefs), state.pick)) return false;
  if (answer?.kind === 'agree') {
    const agreed = state.prefs.maintenanceConsent;
    return answer.consent.profile === agreed?.profile && answer.consent.sorting === agreed.sorting && answer.consent.discovery === agreed.discovery;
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
    case 't3':
      return state.hasT3 === action.hasT3 ? state : { ...state, hasT3: action.hasT3 };
    case 'prefs':
      return { ...state, prefs: mergePreferences(state.prefs, action.patch) };
    case 'newer':
      return takeNewer(state, action.patch);
    case 'pick':
      return { ...state, pick: action.pick };
    case 'tidying-settled':
      return { ...state, pick: action.later ? null : state.pick, later: action.later, elsewhere: null };
    case 'scan-start':
      return { ...state, scan: { status: 'loading', result: state.scan.result } };
    case 'scan-done':
      return { ...state, scan: { status: 'ready', result: action.result } };
    case 'scan-failed':
      // The new object is what the next quiet read follows, also after a wait that is over: a machine
      // that connected since is read again.
      if (action.quiet && state.scan.status === 'ready') return { ...state, scan: { ...state.scan, waited: undefined } };
      return { ...state, scan: { status: 'error', result: state.scan.result, stale: true } };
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
    ...(prefs.declinedPlan && { declinedPlan: true }),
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
const PLAN_KEYS = ['maintenanceModel', 'maintenanceConsent', 'declinedPlan'] as const;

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
