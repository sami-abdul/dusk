import { idleScan, type ScanState } from './import-plan';
import {
  mergePreferences,
  ONBOARDING_STEP_COUNT,
  type OnboardingPreferences,
  type OnboardingPreferencesPatch,
  type OnboardingStateDto,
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
    quietHours: { ...prefs.quietHours },
    alerts: { ...prefs.alerts },
    workspaceOverrides: prefs.workspaceOverrides.map((o) => ({ ...o })),
    connectorIntents: {
      reuseT3: [...prefs.connectorIntents.reuseT3],
      oauth: [...prefs.connectorIntents.oauth],
      mcpFileImportRequested: prefs.connectorIntents.mcpFileImportRequested,
    },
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
