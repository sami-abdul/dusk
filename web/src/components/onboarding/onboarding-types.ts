import {
  ONBOARDING_STEP_IDS,
  type HostStatus,
  type OnboardingStateDto,
  type OnboardingStepId,
  type RouteKind,
} from '@dusk/shared';

// The API records and the rules the server also applies come from the shared contracts.
export {
  ONBOARDING_STEP_COUNT,
  applyClusterOverrides,
  combinePatches,
  defaultOnboardingPreferences,
  isMachineClusterId,
  mergePreferences,
  normalizeClusterLabel,
  onboardingStepNumber,
  resolveClusterOverrides,
  samePlan,
} from '@dusk/shared';
export type {
  AlertPreferences,
  InstallKind,
  MaintenanceConsent,
  MaintenanceModelCandidate,
  MaintenanceModelConfig,
  OnboardingPreferences,
  OnboardingPreferencesPatch,
  OnboardingStateDto,
  OnboardingStatePatch,
  OnboardingStatus,
  OnboardingStepId,
  QuietHoursConfig,
  ScanPreviewResult,
  TidyingPlans,
  WorkspaceCluster,
  WorkspaceClusterOverride,
} from '@dusk/shared';

const STEP_CRUMBS: Record<OnboardingStepId, string> = {
  sample: 'Sample inbox',
  connect: 'Connect T3',
  import: 'Import threads',
  tidying: 'Tidying plan',
  connectors: 'Connectors',
  alerts: 'Alerts and phone',
};

/** The screens in order, each with the label the header shows. */
export const ONBOARDING_STEPS: readonly { id: OnboardingStepId; crumb: string }[] = ONBOARDING_STEP_IDS.map((id) => ({
  id,
  crumb: STEP_CRUMBS[id],
}));

/** `first-run` saves as the operator goes; `preview` replays the screens and saves nothing. */
export type OnboardingMode = 'first-run' | 'preview';

/** How a run of the flow ended, for the app shell. */
export interface OnboardingFinish {
  outcome: 'completed' | 'skipped' | 'closed';
  state: OnboardingStateDto | null;
  applied?: boolean;
  applyError?: string | null;
}

/** A machine on the connect screen's map. "This device" is always known; others come from Connections. */
export interface OnboardingEnvironment {
  id: string;
  label: string;
  detail: string;
  routes: RouteKind[];
  activeRoute: RouteKind;
  online: boolean;
}

/** This device as Connections lists it: the machine reached over the local route. */
export interface LocalMachine {
  name: string;
  status: HostStatus;
}

/** Where pairing this device stands after the operator continues from the connect screen. */
export type LocalConnectState = { status: 'idle' } | { status: 'connecting' } | { status: 'failed'; message: string };

/** The zone of this browser's clock, or null when it names none that it knows, such as Chrome's `Etc/Unknown`. */
export function browserTimeZone(): string | null {
  try {
    const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
    new Intl.DateTimeFormat('en', { timeZone });
    return timeZone || null;
  } catch {
    return null;
  }
}
