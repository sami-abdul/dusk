import {
  ApiError,
  assertMutationResult,
  assertStartThreadResult,
  isValidDashboardSnapshot,
  notifyUnauthorized,
  readAnswer,
} from './api';
import { namesState, newestState } from './known-state';
import { reach } from './reach';
import type {
  AutomationRunRecord,
  AutomationRunResult,
  AutomationRunStatus,
  AutomationSettingsPatch,
  AutomationSettingsState,
  AutomationTaskConfig,
  ProviderCatalogEntry,
} from './pr11-types';
import type { DashboardSnapshot } from './types';
import type { MaintenanceModelCandidate, TidyingPlans } from '@dusk/shared';

/** How much is left in a plan, and whether it can run now. */
export type PlanQuota = MaintenanceModelCandidate['quota'];

async function pr11Fetch<T>(url: string, init?: RequestInit): Promise<T> {
  const known = newestState();
  const res = await reach(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...namesState(known),
      ...(init?.headers ?? {}),
    },
  });
  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  if (!res.ok) {
    if (res.status === 401) notifyUnauthorized(res);
    let msg = `HTTP ${res.status}`;
    let isServerJsonError = false;
    let dispatchFailedBeforeDelivery = false;
    let uncertainConfirmation = false;
    let messageId: string | undefined;
    if (contentType.includes('application/json')) {
      try {
        const err = (await res.json()) as {
          error?: string;
          message?: string;
          dispatchFailedBeforeDelivery?: boolean;
          uncertainConfirmation?: boolean;
          messageId?: string;
        };
        if (err && typeof err === 'object') {
          const text =
            typeof err.error === 'string' && err.error.trim()
              ? err.error
              : typeof err.message === 'string' && err.message.trim()
                ? err.message
                : null;
          if (text) {
            msg = text;
            isServerJsonError = res.status !== 504;
            dispatchFailedBeforeDelivery = err.dispatchFailedBeforeDelivery === true;
            uncertainConfirmation = err.uncertainConfirmation === true;
            if (typeof err.messageId === 'string' && err.messageId) messageId = err.messageId;
          }
        }
      } catch {
        isServerJsonError = false;
      }
    }
    throw new ApiError(
      msg,
      res.status,
      isServerJsonError,
      dispatchFailedBeforeDelivery,
      uncertainConfirmation,
      messageId
    );
  }
  return readAnswer(res, known);
}

const VALID_RUN_STATUSES = new Set<AutomationRunStatus>([
  'ok',
  'running',
  'error',
  'skipped',
  'idle',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonemptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isNullableString(value: unknown): boolean {
  return value === null || typeof value === 'string';
}

function isDuration(value: unknown): boolean {
  return value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0);
}

function isPlanQuota(value: unknown): value is PlanQuota {
  return (
    isRecord(value) &&
    typeof value.healthy === 'boolean' &&
    typeof value.exhausted === 'boolean' &&
    (value.headroomPct === null || typeof value.headroomPct === 'number') &&
    isNullableString(value.note)
  );
}

function isTask(value: unknown): value is AutomationTaskConfig {
  return (
    isRecord(value) &&
    isNonemptyString(value.id) &&
    typeof value.enabled === 'boolean' &&
    isNonemptyString(value.label) &&
    typeof value.description === 'string' &&
    VALID_RUN_STATUSES.has(value.lastStatus as AutomationRunStatus) &&
    isNullableString(value.lastRunAt) &&
    isNullableString(value.lastSummary) &&
    isNullableString(value.lastError) &&
    isDuration(value.lastDurationMs)
  );
}

function isRun(value: unknown): value is AutomationRunRecord {
  return (
    isRecord(value) &&
    isNonemptyString(value.id) &&
    isNonemptyString(value.taskId) &&
    isNonemptyString(value.taskLabel) &&
    isNonemptyString(value.startedAt) &&
    (value.trigger === 'manual' || value.trigger === 'scheduled' || value.trigger === 'run_all') &&
    VALID_RUN_STATUSES.has(value.status as AutomationRunStatus) &&
    isNullableString(value.finishedAt) &&
    isNullableString(value.summary) &&
    isNullableString(value.error) &&
    isDuration(value.durationMs) &&
    isNullableString(value.provider) &&
    isNullableString(value.model) &&
    isNullableString(value.effort)
  );
}

function suggestedPlanFrom(value: unknown): AutomationSettingsState['suggestedPlan'] {
  if (!isRecord(value) || !isNonemptyString(value.provider) || !isNonemptyString(value.model) || !isNonemptyString(value.displayName)) return null;
  // An offer that does not say which T3 profile it came from cannot be accepted, so it is not shown.
  if (!isNonemptyString(value.profile)) return null;
  return {
    provider: value.provider, model: value.model, displayName: value.displayName, profile: value.profile,
    effort: typeof value.effort === 'string' && value.effort.trim() ? value.effort : null,
  };
}

// HTTP responses must contain the full server state. The legacy normalizer below
// fills missing fields, which would otherwise turn a broken response into a pause.
function readSettingsResponse(raw: unknown, mutation = false): AutomationSettingsState {
  const settings = isRecord(raw) ? raw.settings : null;
  if (
    !isRecord(raw) ||
    ((mutation || raw.ok !== undefined) && raw.ok !== true) ||
    !isRecord(settings) ||
    typeof settings.enabled !== 'boolean' ||
    typeof settings.provider !== 'string' ||
    typeof settings.model !== 'string' ||
    !isNullableString(settings.effort) ||
    !isNullableString(settings.updatedAt) ||
    typeof settings.intervalMinutes !== 'number' ||
    !Number.isInteger(settings.intervalMinutes) ||
    settings.intervalMinutes < 0 ||
    settings.intervalMinutes > 1440 ||
    !Array.isArray(settings.tasks) ||
    !settings.tasks.length ||
    !settings.tasks.every(isTask) ||
    new Set(settings.tasks.map((task) => task.id.trim())).size !== settings.tasks.length ||
    !Array.isArray(settings.recentRuns) ||
    !settings.recentRuns.every(isRun)
  ) {
    throw new ApiError('Incomplete or invalid automation settings response', 200, false);
  }
  return normalizeAutomationSettings(raw);
}

async function runAutomation(taskId?: string) {
  const raw = await pr11Fetch<unknown>('/api/automation/run', {
    method: 'POST',
    body: JSON.stringify({ taskId }),
  });
  if (isRecord(raw) && raw.ok === false) {
    throw new ApiError(isNonemptyString(raw.summary) ? raw.summary : 'Automation run failed', 200);
  }
  if (
    !isRecord(raw) ||
    typeof raw.summary !== 'string' ||
    !isValidDashboardSnapshot(raw.snapshot) ||
    !Array.isArray(raw.runs) ||
    !raw.runs.every(isRun) ||
    raw.runs.some((run) => run.status !== 'ok' && run.status !== 'skipped') ||
    (taskId && (raw.runs.length !== 1 || raw.runs[0].taskId !== taskId)) ||
    (raw.run !== undefined && (!isRun(raw.run) || raw.run.id !== raw.runs[0]?.id))
  ) {
    throw new ApiError('Incomplete or invalid automation run response', 200, false);
  }
  return {
    ok: true,
    settings: readSettingsResponse(raw, true),
    summary: raw.summary,
    runs: raw.runs,
    run: raw.runs[0],
    snapshot: raw.snapshot,
  } satisfies AutomationRunResult;
}

function normalizeRunStatus(raw: unknown): AutomationRunStatus {
  if (typeof raw === 'string') {
    const low = raw.toLowerCase();
    if (VALID_RUN_STATUSES.has(low as AutomationRunStatus)) {
      return low as AutomationRunStatus;
    }
    if (low === 'success' || low === 'completed' || low === 'done') return 'ok';
    if (low === 'failed' || low === 'failure') return 'error';
  }
  return 'idle';
}

const DEFAULT_TASK_METADATA: Record<string, { label: string; description: string }> = {
  reconcile_cards: {
    label: 'Reconcile open cards',
    description:
      'Cross-check open inbox cards against live T3 threads and auto-close already answered asks.',
  },
  reconcile_comms: {
    label: 'Reconcile comms waiting list',
    description:
      'Re-evaluate inbound conversations and retire threads that were already answered or acknowledged.',
  },
  triage_degraded_health: {
    label: 'Triage degraded health checks',
    description:
      'Inspect degraded or unchecked connectors, attempt safe diagnostics, and summarize next steps.',
  },
};

function humanizeTaskId(id: string): string {
  return id.replace(/[_-]+/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/**
 * Normalizes the response from `GET /api/automation/settings` or `PATCH /api/automation/settings`,
 * tolerating wrapped `{ settings }` payloads, flat settings objects, and either array or keyed-map
 * representations of tasks.
 */
export function normalizeAutomationSettings(raw: unknown): AutomationSettingsState {
  const outer = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const src =
    outer.settings && typeof outer.settings === 'object'
      ? (outer.settings as Record<string, unknown>)
      : outer;

  const tasks: AutomationTaskConfig[] = [];
  if (Array.isArray(src.tasks)) {
    for (const item of src.tasks) {
      if (!item || typeof item !== 'object') continue;
      const t = item as Record<string, unknown>;
      const id = typeof t.id === 'string' && t.id.trim() ? t.id.trim() : null;
      if (!id) continue;
      const fallback = DEFAULT_TASK_METADATA[id];
      tasks.push({
        id,
        label:
          typeof t.label === 'string' && t.label.trim()
            ? t.label.trim()
            : typeof t.name === 'string' && t.name.trim()
              ? t.name.trim()
              : (fallback?.label ?? humanizeTaskId(id)),
        description:
          typeof t.description === 'string' && t.description.trim()
            ? t.description.trim()
            : (fallback?.description ?? 'Automated background maintenance task.'),
        enabled: t.enabled !== false,
        lastRunAt: typeof t.lastRunAt === 'string' ? t.lastRunAt : null,
        lastStatus: normalizeRunStatus(t.lastStatus ?? t.status),
        lastSummary: typeof t.lastSummary === 'string' ? t.lastSummary : null,
        lastError: typeof t.lastError === 'string' ? t.lastError : null,
        lastDurationMs: typeof t.lastDurationMs === 'number' ? t.lastDurationMs : null,
      });
    }
  } else if (src.tasks && typeof src.tasks === 'object') {
    for (const [id, val] of Object.entries(src.tasks as Record<string, unknown>)) {
      const fallback = DEFAULT_TASK_METADATA[id];
      if (typeof val === 'boolean') {
        tasks.push({
          id,
          label: fallback?.label ?? humanizeTaskId(id),
          description: fallback?.description ?? 'Automated background maintenance task.',
          enabled: val,
          lastRunAt: null,
          lastStatus: 'idle',
          lastSummary: null,
          lastError: null,
          lastDurationMs: null,
        });
      } else if (val && typeof val === 'object') {
        const t = val as Record<string, unknown>;
        tasks.push({
          id,
          label:
            typeof t.label === 'string' && t.label.trim()
              ? t.label.trim()
              : (fallback?.label ?? humanizeTaskId(id)),
          description:
            typeof t.description === 'string' && t.description.trim()
              ? t.description.trim()
              : (fallback?.description ?? 'Automated background maintenance task.'),
          enabled: t.enabled !== false,
          lastRunAt: typeof t.lastRunAt === 'string' ? t.lastRunAt : null,
          lastStatus: normalizeRunStatus(t.lastStatus ?? t.status),
          lastSummary: typeof t.lastSummary === 'string' ? t.lastSummary : null,
          lastError: typeof t.lastError === 'string' ? t.lastError : null,
          lastDurationMs: typeof t.lastDurationMs === 'number' ? t.lastDurationMs : null,
        });
      }
    }
  }

  const rawRuns = Array.isArray(src.recentRuns)
    ? src.recentRuns
    : Array.isArray(outer.recentRuns)
      ? outer.recentRuns
      : [];
  const recentRuns: AutomationRunRecord[] = [];
  for (let i = 0; i < rawRuns.length; i++) {
    const r = rawRuns[i];
    if (!r || typeof r !== 'object') continue;
    const rec = r as Record<string, unknown>;
    const taskId = typeof rec.taskId === 'string' ? rec.taskId : 'maintenance';
    const startedAt =
      typeof rec.startedAt === 'string'
        ? rec.startedAt
        : typeof rec.createdAt === 'string'
          ? rec.createdAt
          : new Date(0).toISOString();
    recentRuns.push({
      id: typeof rec.id === 'string' ? rec.id : `run-${taskId}-${i}`,
      taskId,
      taskLabel:
        typeof rec.taskLabel === 'string'
          ? rec.taskLabel
          : (tasks.find((t) => t.id === taskId)?.label ??
            DEFAULT_TASK_METADATA[taskId]?.label ??
            humanizeTaskId(taskId)),
      trigger:
        rec.trigger === 'manual' || rec.trigger === 'scheduled' || rec.trigger === 'run_all'
          ? rec.trigger
          : 'scheduled', // Older records did not say. Nothing in the app shows it.
      startedAt,
      finishedAt: typeof rec.finishedAt === 'string' ? rec.finishedAt : null,
      status: normalizeRunStatus(rec.status),
      summary: typeof rec.summary === 'string' ? rec.summary : null,
      error: typeof rec.error === 'string' ? rec.error : null,
      durationMs: typeof rec.durationMs === 'number' ? rec.durationMs : null,
      provider: typeof rec.provider === 'string' ? rec.provider : null,
      model: typeof rec.model === 'string' ? rec.model : null,
      effort: typeof rec.effort === 'string' ? rec.effort : null,
    });
  }

  const rawInterval = Number(src.intervalMinutes);
  const intervalMinutes = Number.isFinite(rawInterval) && rawInterval >= 0 ? rawInterval : 0;

  return {
    enabled: Boolean(src.enabled),
    provider: typeof src.provider === 'string' ? src.provider : '',
    model: typeof src.model === 'string' ? src.model : '',
    effort: typeof src.effort === 'string' && src.effort.trim() ? src.effort.trim() : null,
    intervalMinutes,
    providerNote: typeof src.providerNote === 'string' && src.providerNote.trim() ? src.providerNote : null,
    suggestedPlan: suggestedPlanFrom(src.suggestedPlan),
    profile: typeof src.profile === 'string' ? src.profile : '',
    tasks,
    recentRuns,
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : null,
  };
}

/**
 * Normalizes a `/api/providers/catalog` JSON payload or SSE `catalog` event payload
 * into enabled `ProviderCatalogEntry[]`.
 */
/** The T3 profile a catalog payload was read under, or null when it does not say. */
export function catalogProfileOf(res: unknown): string | null {
  if (!isRecord(res)) return null;
  if (typeof res.profile === 'string' && res.profile.trim()) return res.profile;
  const first = Array.isArray(res.providers) ? res.providers[0] : null;
  return isRecord(first) && typeof first.profile === 'string' && first.profile.trim() ? first.profile : null;
}

export function normalizeProviderCatalogPayload(res: unknown): ProviderCatalogEntry[] {
  const outer = (res && typeof res === 'object' ? res : {}) as {
    providers?: unknown[];
    catalog?: unknown[];
  };
  const rawList = Array.isArray(res)
    ? res
    : Array.isArray(outer.providers)
      ? outer.providers
      : Array.isArray(outer.catalog)
        ? outer.catalog
        : [];
  const out: ProviderCatalogEntry[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (rec.enabled === false) continue;
    const providerId = String(rec.providerId ?? rec.providerInstanceId ?? '').trim();
    if (!providerId) continue;
    const driver = String(rec.provider ?? rec.driver ?? '').trim() || 'other';
    const label = String(rec.label ?? rec.displayName ?? providerId).trim();
    const rawStatus = String(rec.status ?? 'unknown');
    const status =
      rawStatus === 'ok' || rawStatus === 'limited' || rawStatus === 'signed_out' || rawStatus === 'unknown'
        ? rawStatus
        : 'unknown';
    const rawModels = Array.isArray(rec.models) ? rec.models : [];
    const models = rawModels
      .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
      .map((m) => {
        const rawOpts = Array.isArray(m.options) ? m.options : [];
        const options = rawOpts
          .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === 'object'))
          .map((o) => {
            const rawChoices = Array.isArray(o.choices)
              ? o.choices
              : Array.isArray(o.values)
                ? o.values
                : [];
            const choices = rawChoices
              .map((c) => {
                if (typeof c === 'string' && c.trim()) {
                  return { value: c.trim(), label: c.trim(), description: undefined };
                }
                if (!c || typeof c !== 'object') return null;
                const obj = c as Record<string, unknown>;
                const value = String(obj.value ?? '').trim();
                if (!value) return null;
                return {
                  value,
                  label: String(obj.label ?? value),
                  description: typeof obj.description === 'string' ? obj.description : undefined,
                };
              })
              .filter((c): c is { value: string; label: string; description: string | undefined } => c !== null);
            return {
              id: String(o.id ?? 'effort'),
              label: String(o.label ?? 'Effort'),
              defaultValue:
                typeof o.defaultValue === 'string'
                  ? o.defaultValue
                  : typeof o.default === 'string'
                    ? o.default
                    : undefined,
              choices,
            };
          })
          .filter((o) => o.choices.length > 0);
        return {
          id: String(m.id ?? ''),
          label: typeof m.label === 'string' ? m.label : undefined,
          description: typeof m.description === 'string' ? m.description : undefined,
          options,
        };
      })
      .filter((m) => m.id.length > 0);
    out.push({
      providerId,
      label,
      provider: driver,
      status,
      models,
      defaultModel: typeof rec.defaultModel === 'string' ? rec.defaultModel : null,
      fiveHourPct: typeof rec.fiveHourPct === 'number' ? rec.fiveHourPct : null,
      sevenDayPct: typeof rec.sevenDayPct === 'number' ? rec.sevenDayPct : null,
      fiveHourResetsAt: typeof rec.fiveHourResetsAt === 'string' ? rec.fiveHourResetsAt : null,
      sevenDayResetsAt: typeof rec.sevenDayResetsAt === 'string' ? rec.sevenDayResetsAt : null,
    });
  }
  return out;
}

/**
 * PR #11 API extensions. Merge into `web/src/lib/api.ts` (see INTEGRATION.md).
 */
export const pr11Api = {
  /** Fetches and normalizes the dynamic T3 provider + model + effort option catalog. */
  getProviderCatalog: async (): Promise<ProviderCatalogEntry[]> => {
    const res = await pr11Fetch<
      { providers?: unknown[]; catalog?: unknown[] } | unknown[]
    >('/api/providers/catalog');
    return normalizeProviderCatalogPayload(res);
  },

  /** The provider catalog with the T3 profile it was read under. */
  getProviderCatalogListing: async (): Promise<{ providers: ProviderCatalogEntry[]; profile: string | null }> => {
    const res = await pr11Fetch<unknown>('/api/providers/catalog');
    return { providers: normalizeProviderCatalogPayload(res), profile: catalogProfileOf(res) };
  },

  /** Submits structured answers to a pending T3 native user-input request via documented MCP. */
  respondPendingRequest: (
    threadId: string,
    requestId: string,
    payload: {
      answers: Record<string, string>;
      expectedQuestionsHash: string;
      clientRequestId?: string;
    }
  ) =>
    pr11Fetch<{
      ok: boolean;
      resolved: boolean;
      stillPending: boolean;
      snapshot: DashboardSnapshot;
    }>(
      `/api/threads/${encodeURIComponent(threadId)}/requests/${encodeURIComponent(requestId)}/respond`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ).then(assertMutationResult),

  /** Configures a thread's provider, model, and optional thinking level / effort. */
  configureThreadWithEffort: (
    threadId: string,
    provider: string,
    model: string,
    opts: { effort?: string | null; effortOptionId?: string | null; skipSync?: boolean } = {}
  ) =>
    pr11Fetch<{ ok: boolean; snapshot: DashboardSnapshot }>(
      `/api/threads/${encodeURIComponent(threadId)}/configure`,
      {
        method: 'POST',
        body: JSON.stringify({
          provider,
          model,
          ...(opts.effort ? { effort: opts.effort } : {}),
          ...(opts.effort && opts.effortOptionId
            ? { options: { [opts.effortOptionId]: opts.effort } }
            : {}),
          skipSync: opts.skipSync ?? false,
        }),
      }
    ).then(assertMutationResult),

  /** Starts a new T3 thread with optional effort/thinking level. */
  startThreadWithEffort: (payload: {
    projectId: string;
    message: string;
    title?: string;
    provider?: string;
    model?: string;
    effort?: string | null;
    effortOptionId?: string | null;
    worktree?: string;
    branch?: string;
    clientRequestId?: string;
    confirmNotDelivered?: boolean;
  }) =>
    pr11Fetch<{
      ok: boolean;
      threadId: string | null;
      threadLink: string | null;
      snapshot: DashboardSnapshot;
    }>('/api/threads/start', {
      method: 'POST',
      body: JSON.stringify({
        projectId: payload.projectId,
        message: payload.message,
        title: payload.title,
        provider: payload.provider,
        model: payload.model,
        ...(payload.effort ? { effort: payload.effort } : {}),
        ...(payload.effort && payload.effortOptionId
          ? { options: { [payload.effortOptionId]: payload.effort } }
          : {}),
        worktree: payload.worktree,
        branch: payload.branch,
        ...(payload.clientRequestId ? { clientRequestId: payload.clientRequestId } : {}),
        ...(payload.confirmNotDelivered ? { confirmNotDelivered: true } : {}),
      }),
    }).then(assertStartThreadResult),

  getAutomationSettings: async (): Promise<AutomationSettingsState> => {
    const raw = await pr11Fetch<unknown>('/api/automation/settings');
    return readSettingsResponse(raw);
  },

  /** The plans tidying can run on, best first. `fresh` asks T3 again instead of an answer up to a minute old. */
  getTidyingPlans: async (fresh = false): Promise<TidyingPlans> => {
    const raw = await pr11Fetch<unknown>(`/api/automation/plans${fresh ? '?fresh=1' : ''}`);
    const plans = isRecord(raw) ? raw.plans : null;
    if (!isRecord(plans) || !Array.isArray(plans.candidates) || !Array.isArray(plans.notes) || typeof plans.profile !== 'string') {
      throw new ApiError('Unexpected list of plans', 200, false);
    }
    return plans as unknown as TidyingPlans;
  },

  /** The room in every plan T3 names, as it says now, by the plan's ID. Empty while T3 does not answer. */
  getPlanRooms: async (): Promise<Record<string, PlanQuota>> => {
    const raw = await pr11Fetch<unknown>('/api/providers/room');
    const rooms = isRecord(raw) ? raw.rooms : null;
    if (!isRecord(rooms) || !Object.values(rooms).every(isPlanQuota)) {
      throw new ApiError('Unexpected room of the plans', 200, false);
    }
    return rooms as Record<string, PlanQuota>;
  },

  updateAutomationSettings: async (
    patch: AutomationSettingsPatch
  ): Promise<AutomationSettingsState> => {
    const raw = await pr11Fetch<unknown>('/api/automation/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    return readSettingsResponse(raw, true);
  },

  runAutomationTask: (taskId: string) => runAutomation(taskId),

  runAllAutomation: () => runAutomation(),
};
