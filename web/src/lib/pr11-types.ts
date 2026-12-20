import type { DashboardSnapshot, SubscriptionStatus } from './types';

// ---------------------------------------------------------------------------
// 1. T3 Provider Catalog & Dynamic Model Effort Options
// ---------------------------------------------------------------------------

export type ProviderCatalogStatus = 'ok' | 'limited' | 'signed_out' | 'unknown';

export interface ProviderModelOptionChoice {
  value: string;
  label: string;
  description?: string;
}

export interface ProviderModelOption {
  /** Option identifier passed back to T3 (e.g. 'effort', 'reasoningEffort', 'thinkingLevel'). */
  id: string;
  /** Human-readable heading for the right-hand pane (e.g. 'Thinking Level', 'Effort'). */
  label: string;
  defaultValue?: string;
  choices: ProviderModelOptionChoice[];
}

export interface ProviderCatalogModel {
  id: string;
  label?: string;
  description?: string;
  /** Dynamic per-model options; `options[0]` drives the Thinking Level / Effort column. */
  options?: ProviderModelOption[];
}

export interface ProviderCatalogEntry {
  /** Unique provider/subscription instance id sent to T3 (matches SubscriptionStatus.providerId). */
  providerId: string;
  /** Display label for this provider slot (e.g. 'Claude Primary', 'Codex Fast'). */
  label: string;
  /** Provider family ('claude' | 'codex' | 'antigravity' | string). */
  provider: string;
  /** Two-letter short badge shown in the left rail; derived from label when omitted. */
  shortCode?: string;
  /** Accent hex/CSS colour for the short badge ring/tint. */
  accentColor: string;
  /** Availability status for the corner status dot and edge banners. */
  status: ProviderCatalogStatus;
  /** Models available on this provider slot. */
  models: ProviderCatalogModel[];
  /** Optional default model id for this slot. */
  defaultModel?: string | null;
  /** Optional quota telemetry mirrored from SubscriptionStatus. */
  fiveHourPct?: number | null;
  sevenDayPct?: number | null;
  fiveHourResetsAt?: string | null;
  sevenDayResetsAt?: string | null;
}

export interface ModelEffortSelection {
  providerId: string;
  model: string;
  /** Active effort/thinking level value (null when the selected model exposes no effort option). */
  effort: string | null;
  /** Option key name (e.g. 'effort' | 'reasoningEffort' | 'thinkingLevel') for backend payloads. */
  effortOptionId?: string | null;
}

// ---------------------------------------------------------------------------
// 2. T3 Runtime Requests (card.metadata.t3RuntimeRequest)
// ---------------------------------------------------------------------------

export interface T3SecretRequest {
  kind: 'secret_request';
  id?: string;
  requestId?: string;
  title: string;
  reason?: string | null;
  url?: string | null;
  urlLabel?: string | null;
  deviceCode?: string | null;
  expiresAt?: string | null;
  t3Url?: string | null;
  secretName?: string | null;
}

export interface T3UserInputOption {
  value: string;
  label: string;
  description?: string | null;
}

export interface T3UserInputQuestion {
  id: string;
  header?: string | null;
  question: string;
  multiSelect?: boolean;
  allowCustom?: boolean;
  options: T3UserInputOption[];
}

export interface T3UserInputRequest {
  kind: 'user_input_request';
  id?: string;
  requestId?: string;
  questionsHash?: string | null;
  title?: string | null;
  reason?: string | null;
  questions: T3UserInputQuestion[];
  t3Url?: string | null;
}

export interface T3ApprovalRequest {
  kind: 'approval_request';
  id?: string;
  requestId?: string;
  title: string;
  reason?: string | null;
  command?: string | null;
  detail?: string | null;
  t3Url?: string | null;
}

export type T3RuntimeRequest =
  | T3SecretRequest
  | T3UserInputRequest
  | T3ApprovalRequest;

// ---------------------------------------------------------------------------
// 3. Unified Automation & Cleanup Settings
// ---------------------------------------------------------------------------

export type AutomationIntervalMinutes = 0 | 2 | 5 | 10 | 15 | 30 | 60;

export type AutomationRunStatus = 'ok' | 'running' | 'error' | 'skipped' | 'idle';

export interface AutomationTaskConfig {
  id: string;
  label: string;
  description: string;
  enabled: boolean;
  lastRunAt: string | null;
  lastStatus: AutomationRunStatus;
  lastSummary: string | null;
  lastError: string | null;
  lastDurationMs?: number | null;
}

export interface AutomationRunRecord {
  id: string;
  taskId: string;
  taskLabel?: string | null;
  trigger?: 'manual' | 'scheduled' | 'run_all';
  startedAt: string;
  finishedAt: string | null;
  status: AutomationRunStatus;
  summary: string | null;
  error: string | null;
  durationMs?: number | null;
  provider?: string | null;
  model?: string | null;
  effort?: string | null;
}

export interface AutomationSettingsState {
  enabled: boolean;
  provider: string;
  model: string;
  effort: string | null;
  intervalMinutes: number;
  tasks: AutomationTaskConfig[];
  recentRuns: AutomationRunRecord[];
  updatedAt?: string | null;
}

export interface AutomationSettingsPatch {
  enabled?: boolean;
  provider?: string;
  model?: string;
  effort?: string | null;
  intervalMinutes?: number;
  tasks?: Record<string, boolean>;
}

export interface AutomationRunResult {
  ok: boolean;
  summary?: string | null;
  settings?: AutomationSettingsState;
  runs?: AutomationRunRecord[];
  run?: AutomationRunRecord;
  snapshot?: DashboardSnapshot;
}

// ---------------------------------------------------------------------------
// 4. Shared Active Subscription Helper Type (for ComposerEdgeBanners)
// ---------------------------------------------------------------------------

export type ActiveSubscriptionLike =
  | Pick<SubscriptionStatus,
      'name' | 'provider' | 'providerId' | 'state' | 'fiveHourResetsAt' | 'sevenDayResetsAt' | 'quotaExhausted'
    > & Partial<Pick<SubscriptionStatus, 'canServe' | 'fiveHourPct' | 'sevenDayPct'>>
  | Pick<
      ProviderCatalogEntry,
      'label' | 'provider' | 'providerId' | 'status' | 'fiveHourResetsAt' | 'sevenDayResetsAt' | 'fiveHourPct' | 'sevenDayPct'
    >;
