// Mirrors server/src/onboarding/types.ts. Keep the two in step.

export const ONBOARDING_STEPS = [
  { id: 'sample', crumb: 'Sample inbox' },
  { id: 'connect', crumb: 'Connect T3' },
  { id: 'import', crumb: 'Import and plan' },
  { id: 'connectors', crumb: 'Connectors' },
  { id: 'alerts', crumb: 'Alerts and mobile' },
] as const;
export const ONBOARDING_STEP_COUNT = ONBOARDING_STEPS.length;

export type OnboardingStatus = 'not_started' | 'in_progress' | 'completed' | 'skipped';
export type InstallKind = 'fresh' | 'existing';
/** `first-run` saves as the operator goes; `preview` replays the screens and saves nothing. */
export type OnboardingMode = 'first-run' | 'preview';

export type MaintenanceModelConfig =
  | { rulesOnly: true }
  | { rulesOnly: false; providerInstanceId: string; model: string; effort: string | null };

export interface QuietHoursConfig {
  enabled: boolean;
  start: string;
  end: string;
  timezone: string | null;
}

export interface AlertPreferences {
  humanBlockingAsks: boolean;
  urgentFailures: boolean;
  routineAgentTurnsMuted: boolean;
}

export interface WorkspaceClusterOverride {
  clusterId: string;
  label?: string;
  mergeInto?: string;
}

export const OAUTH_CONNECTOR_IDS = ['github', 'linear', 'gmail', 'slack'] as const;
export type OAuthConnectorId = (typeof OAUTH_CONNECTOR_IDS)[number];

export interface ConnectorIntents {
  reuseT3: string[];
  oauth: OAuthConnectorId[];
  mcpFileImportRequested: boolean;
}

export interface OnboardingPreferences {
  maintenanceModel: MaintenanceModelConfig | null;
  quietHours: QuietHoursConfig;
  alerts: AlertPreferences;
  workspaceOverrides: WorkspaceClusterOverride[];
  connectorIntents: ConnectorIntents;
}

export interface OnboardingPreferencesPatch {
  maintenanceModel?: MaintenanceModelConfig | null;
  quietHours?: Partial<QuietHoursConfig>;
  alerts?: Partial<AlertPreferences>;
  workspaceOverrides?: WorkspaceClusterOverride[];
  connectorIntents?: Partial<ConnectorIntents>;
}

export interface OnboardingStatePatch extends OnboardingPreferencesPatch {
  currentStep?: number;
  mobileNudgeDismissed?: boolean;
  expectedVersion?: number;
}

export interface OnboardingStateDto {
  status: OnboardingStatus;
  installKind: InstallKind;
  currentStep: number;
  shouldAutoStart: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  preferences: OnboardingPreferences;
  committedPreferences: OnboardingPreferences | null;
  mobile: { paired: boolean; nudgeDismissed: boolean; showPill: boolean };
  environment: { localT3Detected: boolean; hostLabel: string };
}

/** How a run of the flow ended, for the app shell. */
export interface OnboardingFinish {
  outcome: 'completed' | 'skipped' | 'closed';
  state: OnboardingStateDto | null;
  applied?: boolean;
  applyError?: string | null;
}

export interface WorkspaceCluster {
  id: string;
  label: string;
  suggestedLabel: string;
  threadCount: number;
  buriedAskCount: number;
  projectCount: number;
  mergedFrom: string[];
}

export interface MaintenanceModelCandidate {
  providerInstanceId: string;
  displayName: string;
  shortBadge: string;
  accentColor: string | null;
  driver: string;
  status: 'ok' | 'limited' | 'signed_out' | 'unknown';
  quota: {
    headroomPct: number | null;
    fiveHourUsedPct: number | null;
    sevenDayUsedPct: number | null;
    exhausted: boolean;
    healthy: boolean;
  };
  models: { id: string; label: string }[];
  recommendedModel: string;
  effortOptionId: string | null;
  effortChoices: { value: string; label: string }[];
  recommendedEffort: string | null;
}

export interface ScanPreviewResult {
  source: 'live' | 'cached' | 'synthetic';
  readOnly: true;
  scannedAt: string;
  t3Connected: boolean;
  totals: {
    userThreads: number;
    buriedAsks: number;
    excluded: { subagents: number; settled: number; archived: number; filtered: number; total: number };
  };
  clusters: WorkspaceCluster[];
  maintenance: {
    candidates: MaintenanceModelCandidate[];
    smartDefault: MaintenanceModelConfig;
    reason: string;
  };
  notes: string[];
}

export interface MobilePairSession {
  shortCode: string;
  expiresAt: string;
  ttlSeconds: number;
  payload: string;
  qr: { version: number; size: number; modules: string[]; svgDataUri: string };
  install: { appStore: string | null; testFlight: string | null; android: string | null };
}

/** An environment another part of Dusk can supply to the map. Local T3 is always known. */
export interface OnboardingEnvironment {
  id: string;
  label: string;
  detail: string;
  routes: ('local' | 'lan' | 'tailscale' | 'connect')[];
  activeRoute: 'local' | 'lan' | 'tailscale' | 'connect';
  online: boolean;
}

/** An MCP server T3 already holds, offered for one-tap reuse. */
export interface T3McpSummary {
  id: string;
  label: string;
  detail: string;
}

export function defaultOnboardingPreferences(): OnboardingPreferences {
  return {
    maintenanceModel: null,
    quietHours: { enabled: true, start: '22:00', end: '08:00', timezone: null },
    alerts: { humanBlockingAsks: true, urgentFailures: true, routineAgentTurnsMuted: true },
    workspaceOverrides: [],
    connectorIntents: { reuseT3: [], oauth: [], mcpFileImportRequested: false },
  };
}

/** Applies a partial edit the way the server does: lists and the model are replaced whole. */
export function mergePreferences(
  base: OnboardingPreferences,
  patch: OnboardingPreferencesPatch
): OnboardingPreferences {
  return {
    maintenanceModel: patch.maintenanceModel !== undefined ? patch.maintenanceModel : base.maintenanceModel,
    quietHours: { ...base.quietHours, ...patch.quietHours },
    alerts: { ...base.alerts, ...patch.alerts },
    workspaceOverrides: patch.workspaceOverrides ?? base.workspaceOverrides,
    connectorIntents: { ...base.connectorIntents, ...patch.connectorIntents },
  };
}

/** Merges two patches so the later one wins field by field. */
export function combinePatches<T extends OnboardingPreferencesPatch>(a: T, b: T): T {
  const out: T = { ...a, ...b };
  if (a.quietHours || b.quietHours) out.quietHours = { ...a.quietHours, ...b.quietHours };
  if (a.alerts || b.alerts) out.alerts = { ...a.alerts, ...b.alerts };
  if (a.connectorIntents || b.connectorIntents) out.connectorIntents = { ...a.connectorIntents, ...b.connectorIntents };
  return out;
}

/**
 * Client copy of the server's cluster overrides, so renames and merges show at once. The server
 * applies the same rules to the next scan.
 */
export function applyClusterOverrides(
  clusters: readonly WorkspaceCluster[],
  overrides: readonly WorkspaceClusterOverride[]
): WorkspaceCluster[] {
  const byId = new Map(clusters.map((c) => [c.id, { ...c, mergedFrom: [...c.mergedFrom] }]));
  const mergeInto = new Map<string, string>();
  for (const o of overrides) {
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
  for (const cluster of byId.values()) cluster.mergedFrom = cluster.mergedFrom.filter((id) => removed.has(id));
  return [...byId.values()]
    .filter((c) => !removed.has(c.id))
    .sort((a, b) => b.threadCount - a.threadCount || a.label.localeCompare(b.label));
}

/** Normalises a workspace name the way the server will store it. */
export function normalizeClusterLabel(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

export function browserTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}
