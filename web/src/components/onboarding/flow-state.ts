import { idleScan, type ScanState } from './import-plan';
import {
  mergePreferences,
  ONBOARDING_STEP_COUNT,
  type OnboardingPreferences,
  type OnboardingPreferencesPatch,
  type OnboardingStateDto,
  type OnboardingStatePatch,
  type ScanPreviewResult,
} from './onboarding-types';

/** The flow's state: where the operator is, the choices so far, the scan and the final save. */
export interface FlowState {
  step: number;
  direction: 1 | -1;
  /** The furthest screen reached; the step dashes jump back to any screen up to it. */
  furthest: number;
  prefs: OnboardingPreferences;
  scan: ScanState;
  finishing: boolean;
  finishError: string | null;
}

export type FlowAction =
  | { type: 'go'; step: number }
  | { type: 'prefs'; patch: OnboardingPreferencesPatch }
  | { type: 'scan-start' }
  | { type: 'scan-done'; result: ScanPreviewResult }
  | { type: 'scan-failed'; error: string }
  | { type: 'finish-start' }
  | { type: 'finish-failed'; error: string };

export function clampStep(step: number): number {
  const n = Number.isFinite(step) ? Math.round(step) : 1;
  return Math.min(Math.max(n, 1), ONBOARDING_STEP_COUNT);
}

/** A first run picks up at the saved screen; a replay always starts at the sample inbox. */
export function startStep(state: OnboardingStateDto | null, firstRun: boolean): number {
  return firstRun && state?.status === 'in_progress' ? clampStep(state.currentStep) : 1;
}

export function initialFlowState(prefs: OnboardingPreferences, step = 1): FlowState {
  const start = clampStep(step);
  return { step: start, direction: 1, furthest: start, prefs, scan: idleScan, finishing: false, finishError: null };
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
    case 'scan-start':
      return { ...state, scan: { status: 'loading', result: state.scan.result, error: null } };
    case 'scan-done':
      return { ...state, scan: { status: 'ready', result: action.result, error: null } };
    case 'scan-failed':
      return { ...state, scan: { status: 'error', result: null, error: action.error } };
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
    workspaceOverrides: prefs.workspaceOverrides.map((o) => ({ ...o })),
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
const NESTED_CHOICES = new Set<string>(['quietHours', 'alerts']);
const PREFERENCE_KEYS: readonly (keyof OnboardingPreferences)[] = [
  'maintenanceModel', 'quietHours', 'alerts', 'workspaceOverrides',
];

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
  for (const key of PREFERENCE_KEYS) {
    const before: unknown = base.preferences[key];
    const now: unknown = current.preferences[key];
    if (same(before, now)) continue;
    if (NESTED_CHOICES.has(key) && isObject(before) && isObject(now)) {
      out[key] = Object.fromEntries(Object.entries(now).filter(([sub, value]) => !same(before[sub], value)));
    } else {
      out[key] = now;
    }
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
    } else if (NESTED_CHOICES.has(key) && isObject(value) && isObject(newer[key])) {
      const changed = newer[key] as Record<string, unknown>;
      const kept = Object.fromEntries(Object.entries(value).filter(([sub]) => !(sub in changed)));
      if (Object.keys(kept).length > 0) out[key] = kept;
    }
  }
  return out as OnboardingStatePatch;
}

/** How long a plan must have been on screen on step 3 before Enter may agree to it. */
export const PLAN_SEEN_MS = 600;

/** The plan Enter would agree to, keyed as consent is, and since when it has been known on screen. */
export type SeenPlan = { key: string; since: number } | null;

/**
 * What Enter on step 3 does, decided from the current state when the key arrives. With no plan on
 * offer (`key` null) it passes. Otherwise it passes only with a record that this exact plan has been
 * on screen for PLAN_SEEN_MS; no record, or one for another plan, refuses and starts the clock.
 * `now` must come from a clock that cannot be set back.
 */
export function enterOnPlan(seen: SeenPlan, key: string | null, now: number): { pass: boolean; seen: SeenPlan } {
  if (key === null) return { pass: true, seen };
  if (!seen || seen.key !== key) return { pass: false, seen: { key, since: now } };
  return { pass: now - seen.since >= PLAN_SEEN_MS, seen };
}
