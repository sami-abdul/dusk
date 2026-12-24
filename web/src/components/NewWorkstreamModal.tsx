import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AlertTriangle, GitBranch, Loader2, Mic, MicOff, Plus, RefreshCw, Send, X } from 'lucide-react';
import { BRAND } from '@dusk/shared/brand';
import {
  buildFallbackProviderCatalog,
  ModelEffortPicker,
  reconcileSelectionWithCatalog,
} from '@/components/composer/ModelEffortPicker';
import { toast } from '@/components/liquid-glass/glass-toast';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { useVoiceRecorder } from '@/hooks/useVoiceRecorder';
import { ApiError, api, isValidDashboardSnapshot } from '@/lib/api';
import { registerUnsentWorkGuard, subscribeBlockedChunkReload } from '@/lib/chunk-recovery';
import { whyNoRecording } from '@/lib/dictation';
import { clearScopedDraft, readScopedDraft, scopedDraftKey, writeScopedDraft } from '@/lib/draft-store';
import { pr11Api } from '@/lib/pr11-api';
import type { ProviderCatalogEntry } from '@/lib/pr11-types';
import { spring } from '@/lib/springs';
import type { DashboardSnapshot } from '@/lib/types';

export const NEW_WORKSTREAM_DRAFT_KEY = scopedDraftKey('global', 'new-workstream', 'modal');
export function newWorkstreamDraftKey(workspaceFilter?: string): string {
  const scope = workspaceFilter && workspaceFilter !== 'all' ? workspaceFilter : 'global';
  return scopedDraftKey(scope, 'new-workstream', 'modal');
}
export const NEW_WORKSTREAM_PENDING_LAUNCH_KEY = scopedDraftKey(
  'global',
  'new-workstream',
  'pending-launch'
);
const NEW_WORKSTREAM_DRAFT_VERSION = 'v1';
const NEW_WORKSTREAM_PENDING_LAUNCH_VERSION = 'v1';
const RELOAD_UNCERTAIN_DETAIL =
  'A previous launch was interrupted before confirmation (for example, by a page reload). Check T3 before retrying to avoid starting a duplicate.';

interface PersistedNewWorkstreamDraft {
  workspace?: string;
  projectId: string;
  title: string;
  message: string;
  selectedSub?: string;
  model?: string;
  effort?: string | null;
  effortOptionId?: string | null;
  useWorktree: boolean;
  worktreeRef: string;
  branchName: string;
  uncertainLaunch: {
    clientRequestId: string;
    detail: string;
    duplicateConflict: boolean;
  } | null;
}

export interface PendingWorkstreamLaunchPayload {
  workspace?: string;
  projectId: string;
  title: string;
  prompt: string;
  provider: string;
  model: string;
  effort: string | null;
  effortOptionId: string | null;
  useWorktree: boolean;
  worktree: string;
  branch: string;
}

export interface PersistedPendingWorkstreamLaunch {
  clientRequestId: string;
  payload: PendingWorkstreamLaunchPayload;
  status: 'pending' | 'uncertain';
  startedAt: string;
  detail?: string;
  duplicateConflict?: boolean;
}

type WorkstreamLaunchEvent =
  | {
      type: 'settled_success';
      clientRequestId: string;
      snapshot: DashboardSnapshot | null;
      title: string;
      prompt: string;
    }
  | {
      type: 'settled_pre_delivery_failure';
      clientRequestId: string;
      message: string;
    }
  | {
      type: 'settled_uncertain';
      clientRequestId: string;
      record: PersistedPendingWorkstreamLaunch;
    };

type WorkstreamLaunchSubscriber = (event: WorkstreamLaunchEvent) => void;

const inFlightLaunchesByRequestId = new Map<string, Promise<void>>();
const launchSubscribers = new Set<WorkstreamLaunchSubscriber>();
let latestLaunchSnapshotHandler: ((snap: DashboardSnapshot) => void) | null = null;

function notifyLaunchSubscribers(event: WorkstreamLaunchEvent): void {
  for (const subscriber of launchSubscribers) {
    try {
      subscriber(event);
    } catch {
      // Ignore individual subscriber errors so other mounted listeners still settle cleanly.
    }
  }
}

export function isWorkstreamLaunchInFlight(clientRequestId?: string): boolean {
  if (clientRequestId) return inFlightLaunchesByRequestId.has(clientRequestId);
  return inFlightLaunchesByRequestId.size > 0;
}

export function readPendingWorkstreamLaunch(): PersistedPendingWorkstreamLaunch | null {
  const saved = readScopedDraft(
    NEW_WORKSTREAM_PENDING_LAUNCH_KEY,
    NEW_WORKSTREAM_PENDING_LAUNCH_VERSION
  );
  if (!saved) return null;
  try {
    const parsed = JSON.parse(saved.value) as Partial<PersistedPendingWorkstreamLaunch>;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.clientRequestId !== 'string' || !parsed.clientRequestId.trim()) return null;
    if (parsed.status !== 'pending' && parsed.status !== 'uncertain') return null;
    const rawPayload = parsed.payload as Partial<PendingWorkstreamLaunchPayload> | undefined;
    if (!rawPayload || typeof rawPayload !== 'object') return null;
    const prompt = typeof rawPayload.prompt === 'string' ? rawPayload.prompt : '';
    const projectId = typeof rawPayload.projectId === 'string' ? rawPayload.projectId : '';
    if (!prompt.trim() && !projectId.trim()) return null;
    return {
      clientRequestId: parsed.clientRequestId,
      status: parsed.status,
      startedAt: typeof parsed.startedAt === 'string' ? parsed.startedAt : new Date().toISOString(),
      ...(typeof parsed.detail === 'string' ? { detail: parsed.detail } : {}),
      ...(parsed.duplicateConflict !== undefined
        ? { duplicateConflict: Boolean(parsed.duplicateConflict) }
        : {}),
      payload: {
        ...(typeof rawPayload.workspace === 'string' && rawPayload.workspace
          ? { workspace: rawPayload.workspace }
          : {}),
        projectId,
        title: typeof rawPayload.title === 'string' ? rawPayload.title : '',
        prompt,
        provider:
          typeof rawPayload.provider === 'string' && rawPayload.provider ? rawPayload.provider : 'default',
        model: typeof rawPayload.model === 'string' ? rawPayload.model : '',
        effort: typeof rawPayload.effort === 'string' ? rawPayload.effort : null,
        effortOptionId:
          typeof rawPayload.effortOptionId === 'string' ? rawPayload.effortOptionId : null,
        useWorktree: Boolean(rawPayload.useWorktree),
        worktree:
          typeof rawPayload.worktree === 'string' && rawPayload.worktree ? rawPayload.worktree : 'main',
        branch: typeof rawPayload.branch === 'string' ? rawPayload.branch : '',
      },
    };
  } catch {
    return null;
  }
}

export function writePendingWorkstreamLaunch(record: PersistedPendingWorkstreamLaunch): void {
  writeScopedDraft(
    NEW_WORKSTREAM_PENDING_LAUNCH_KEY,
    JSON.stringify(record),
    NEW_WORKSTREAM_PENDING_LAUNCH_VERSION,
    ''
  );
}

export function clearPendingWorkstreamLaunch(): void {
  clearScopedDraft(NEW_WORKSTREAM_PENDING_LAUNCH_KEY);
}

export function resetNewWorkstreamLaunchTrackerForTest(): void {
  inFlightLaunchesByRequestId.clear();
  launchSubscribers.clear();
  latestLaunchSnapshotHandler = null;
}

export function readNewWorkstreamDraft(workspaceFilter?: string): PersistedNewWorkstreamDraft | null {
  const saved = readScopedDraft(newWorkstreamDraftKey(workspaceFilter), NEW_WORKSTREAM_DRAFT_VERSION);
  if (!saved) return null;
  try {
    const parsed = JSON.parse(saved.value) as Partial<PersistedNewWorkstreamDraft>;
    if (!parsed || typeof parsed !== 'object') return null;
    const title = typeof parsed.title === 'string' ? parsed.title : '';
    const message = typeof parsed.message === 'string' ? parsed.message : '';
    const rawUncertain = parsed.uncertainLaunch;
    const uncertainLaunch =
      rawUncertain &&
      typeof rawUncertain === 'object' &&
      typeof rawUncertain.clientRequestId === 'string' &&
      typeof rawUncertain.detail === 'string'
        ? {
            clientRequestId: rawUncertain.clientRequestId,
            detail: rawUncertain.detail,
            duplicateConflict: Boolean(rawUncertain.duplicateConflict),
          }
        : null;
    if (!title.trim() && !message.trim() && !uncertainLaunch) return null;
    return {
      ...(typeof parsed.workspace === 'string' && parsed.workspace
        ? { workspace: parsed.workspace }
        : {}),
      projectId: typeof parsed.projectId === 'string' ? parsed.projectId : '',
      title,
      message,
      ...(typeof parsed.selectedSub === 'string' ? { selectedSub: parsed.selectedSub } : {}),
      ...(typeof parsed.model === 'string' ? { model: parsed.model } : {}),
      ...(parsed.effort !== undefined ? { effort: typeof parsed.effort === 'string' ? parsed.effort : null } : {}),
      ...(parsed.effortOptionId !== undefined
        ? { effortOptionId: typeof parsed.effortOptionId === 'string' ? parsed.effortOptionId : null }
        : {}),
      useWorktree: Boolean(parsed.useWorktree),
      worktreeRef: typeof parsed.worktreeRef === 'string' && parsed.worktreeRef ? parsed.worktreeRef : 'main',
      branchName: typeof parsed.branchName === 'string' ? parsed.branchName : '',
      uncertainLaunch,
    };
  } catch {
    return null;
  }
}

export function writeNewWorkstreamDraft(
  draft: PersistedNewWorkstreamDraft,
  workspaceFilter?: string
): void {
  const key = newWorkstreamDraftKey(workspaceFilter ?? draft.workspace);
  const hasUnsent =
    draft.message.trim().length > 0 ||
    draft.title.trim().length > 0 ||
    draft.uncertainLaunch !== null;
  if (!hasUnsent) {
    clearScopedDraft(key);
    return;
  }
  writeScopedDraft(key, JSON.stringify(draft), NEW_WORKSTREAM_DRAFT_VERSION, '');
}

export function clearNewWorkstreamDraft(workspaceFilter?: string): void {
  clearScopedDraft(newWorkstreamDraftKey(workspaceFilter));
}

function clearMatchingNewWorkstreamDraft(
  workspaceFilter: string | undefined,
  match: {
    clientRequestId?: string | null;
    projectId: string;
    title: string;
    prompt: string;
  }
): void {
  const saved = readNewWorkstreamDraft(workspaceFilter);
  if (!saved) return;
  const matchesRequestId = Boolean(
    match.clientRequestId && saved.uncertainLaunch?.clientRequestId === match.clientRequestId
  );
  const matchesPayload =
    saved.projectId === match.projectId &&
    saved.title.trim() === match.title.trim() &&
    saved.message.trim() === match.prompt.trim();
  if (matchesRequestId || matchesPayload) {
    clearNewWorkstreamDraft(workspaceFilter);
  }
}

export function createWorkstreamClientRequestId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return `ws-${uuid}`;
  return `ws-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Classifies a `/api/threads/start` failure into a definitive pre-launch rejection vs an uncertain
 * outcome (network drop, timeout, 409 duplicate reservation, non-JSON/malformed response, or 5xx
 * without `dispatchFailedBeforeDelivery`).
 */
export function classifyWorkstreamLaunchError(err: unknown): {
  uncertain: boolean;
  duplicateConflict: boolean;
  message: string;
} {
  const isApiErr = err instanceof ApiError;
  const status = isApiErr ? err.status : 0;
  const rawMessage = err instanceof Error && err.message.trim() ? err.message.trim() : 'Request failed';
  if (status === 409) {
    return {
      uncertain: true,
      duplicateConflict: true,
      message: rawMessage,
    };
  }
  const preLaunchRejection =
    isApiErr &&
    (err.dispatchFailedBeforeDelivery ||
      (status >= 400 && status < 500) ||
      (status === 200 && err.isServerJsonError));
  return {
    uncertain: !preLaunchRejection,
    duplicateConflict: false,
    message: rawMessage,
  };
}

export function buildWorkstreamLaunchPayload(args: {
  projectId: string;
  message: string;
  title?: string;
  selectedSub: string;
  model: string;
  effort: string | null;
  effortOptionId: string | null;
  useWorktree: boolean;
  worktreeRef: string;
  branchName: string;
  clientRequestId: string;
  confirmNotDelivered?: boolean;
}) {
  const trimmedTitle = (args.title ?? '').trim();
  return {
    projectId: args.projectId,
    message: args.message.trim(),
    title: trimmedTitle || undefined,
    provider: args.selectedSub !== 'default' ? args.selectedSub : undefined,
    model: args.selectedSub !== 'default' ? args.model.trim() : undefined,
    effort: args.selectedSub !== 'default' ? args.effort : undefined,
    effortOptionId: args.selectedSub !== 'default' ? args.effortOptionId : undefined,
    worktree: args.useWorktree ? args.worktreeRef.trim() : undefined,
    branch: args.useWorktree && args.branchName.trim() ? args.branchName.trim() : undefined,
    clientRequestId: args.clientRequestId,
    ...(args.confirmNotDelivered ? { confirmNotDelivered: true } : {}),
  };
}

export function shouldApplyWorkstreamModalOutcome(args: {
  mounted: boolean;
  currentSession: number;
  launchSession: number;
  currentPrompt: string;
  launchedPrompt: string;
}): { updateModalState: boolean; closeModal: boolean } {
  const sameSession = args.mounted && args.currentSession === args.launchSession;
  return {
    updateModalState: sameSession,
    closeModal: sameSession && args.currentPrompt.trim() === args.launchedPrompt.trim(),
  };
}

function startTrackedWorkstreamLaunch(
  record: PersistedPendingWorkstreamLaunch,
  opts?: { confirmNotDelivered?: boolean }
): Promise<void> {
  const existing = inFlightLaunchesByRequestId.get(record.clientRequestId);
  if (existing) return existing;

  const pendingRecord: PersistedPendingWorkstreamLaunch = {
    clientRequestId: record.clientRequestId,
    payload: { ...record.payload },
    status: 'pending',
    startedAt: record.startedAt,
  };

  // Persist BEFORE dispatching POST /api/threads/start so a page reload or Escape+reopen
  // before the response returns never loses the in-flight request identity or payload.
  const draftScope = pendingRecord.payload.workspace;
  writePendingWorkstreamLaunch(pendingRecord);
  writeNewWorkstreamDraft(
    {
      workspace: draftScope,
      projectId: pendingRecord.payload.projectId,
      title: pendingRecord.payload.title,
      message: pendingRecord.payload.prompt,
      selectedSub: pendingRecord.payload.provider,
      model: pendingRecord.payload.model,
      effort: pendingRecord.payload.effort,
      effortOptionId: pendingRecord.payload.effortOptionId,
      useWorktree: pendingRecord.payload.useWorktree,
      worktreeRef: pendingRecord.payload.worktree,
      branchName: pendingRecord.payload.branch,
      uncertainLaunch: null,
    },
    draftScope
  );

  const requestPayload = buildWorkstreamLaunchPayload({
    projectId: pendingRecord.payload.projectId,
    message: pendingRecord.payload.prompt,
    title: pendingRecord.payload.title,
    selectedSub: pendingRecord.payload.provider,
    model: pendingRecord.payload.model,
    effort: pendingRecord.payload.effort,
    effortOptionId: pendingRecord.payload.effortOptionId,
    useWorktree: pendingRecord.payload.useWorktree,
    worktreeRef: pendingRecord.payload.worktree,
    branchName: pendingRecord.payload.branch,
    clientRequestId: pendingRecord.clientRequestId,
    confirmNotDelivered: Boolean(opts?.confirmNotDelivered),
  });

  const promise = pr11Api
    .startThreadWithEffort(requestPayload)
    .then((res) => {
      inFlightLaunchesByRequestId.delete(pendingRecord.clientRequestId);
      clearPendingWorkstreamLaunch();
      clearMatchingNewWorkstreamDraft(draftScope, {
        clientRequestId: pendingRecord.clientRequestId,
        projectId: pendingRecord.payload.projectId,
        title: pendingRecord.payload.title,
        prompt: pendingRecord.payload.prompt,
      });
      const validSnap = isValidDashboardSnapshot(res.snapshot) ? res.snapshot : null;
      if (validSnap) {
        latestLaunchSnapshotHandler?.(validSnap);
      } else {
        void api
          .getSnapshot()
          .then((snap) => latestLaunchSnapshotHandler?.(snap))
          .catch(() => undefined);
      }
      toast.success('Workstream launched in T3', {
        description: pendingRecord.payload.title || pendingRecord.payload.prompt.slice(0, 80),
      });
      notifyLaunchSubscribers({
        type: 'settled_success',
        clientRequestId: pendingRecord.clientRequestId,
        snapshot: validSnap,
        title: pendingRecord.payload.title,
        prompt: pendingRecord.payload.prompt,
      });
    })
    .catch((err) => {
      inFlightLaunchesByRequestId.delete(pendingRecord.clientRequestId);
      const classified = classifyWorkstreamLaunchError(err);
      if (classified.uncertain) {
        const uncertainRecord: PersistedPendingWorkstreamLaunch = {
          ...pendingRecord,
          status: 'uncertain',
          detail: classified.message,
          duplicateConflict: classified.duplicateConflict,
        };
        writePendingWorkstreamLaunch(uncertainRecord);
        writeNewWorkstreamDraft(
          {
            workspace: draftScope,
            projectId: pendingRecord.payload.projectId,
            title: pendingRecord.payload.title,
            message: pendingRecord.payload.prompt,
            selectedSub: pendingRecord.payload.provider,
            model: pendingRecord.payload.model,
            effort: pendingRecord.payload.effort,
            effortOptionId: pendingRecord.payload.effortOptionId,
            useWorktree: pendingRecord.payload.useWorktree,
            worktreeRef: pendingRecord.payload.worktree,
            branchName: pendingRecord.payload.branch,
            uncertainLaunch: {
              clientRequestId: pendingRecord.clientRequestId,
              detail: classified.message,
              duplicateConflict: classified.duplicateConflict,
            },
          },
          draftScope
        );
        toast.warning('Workstream launch could not be confirmed', {
          description: classified.duplicateConflict
            ? classified.message
            : 'Your prompt was kept. Check T3 before retrying to avoid starting a duplicate.',
        });
        notifyLaunchSubscribers({
          type: 'settled_uncertain',
          clientRequestId: pendingRecord.clientRequestId,
          record: uncertainRecord,
        });
      } else {
        // Definite pre-delivery rejection (4xx or dispatchFailedBeforeDelivery): clear pending launch,
        // keep the draft intact so the operator can edit and retry cleanly.
        clearPendingWorkstreamLaunch();
        writeNewWorkstreamDraft(
          {
            workspace: draftScope,
            projectId: pendingRecord.payload.projectId,
            title: pendingRecord.payload.title,
            message: pendingRecord.payload.prompt,
            selectedSub: pendingRecord.payload.provider,
            model: pendingRecord.payload.model,
            effort: pendingRecord.payload.effort,
            effortOptionId: pendingRecord.payload.effortOptionId,
            useWorktree: pendingRecord.payload.useWorktree,
            worktreeRef: pendingRecord.payload.worktree,
            branchName: pendingRecord.payload.branch,
            uncertainLaunch: null,
          },
          draftScope
        );
        toast.error('Could not start workstream', {
          description: classified.message,
        });
        notifyLaunchSubscribers({
          type: 'settled_pre_delivery_failure',
          clientRequestId: pendingRecord.clientRequestId,
          message: classified.message,
        });
      }
    });

  inFlightLaunchesByRequestId.set(pendingRecord.clientRequestId, promise);
  return promise;
}

interface HydratedModalState {
  projectId: string | undefined;
  title: string;
  selectedSub: string;
  model: string;
  effort: string | null;
  effortOptionId: string | null;
  useWorktree: boolean;
  worktreeRef: string;
  branchName: string;
  message: string;
  submitting: boolean;
  activePendingRequestId: string | null;
  uncertainLaunch: {
    clientRequestId: string;
    detail: string;
    duplicateConflict: boolean;
  } | null;
  orphanedPendingToPromote: PersistedPendingWorkstreamLaunch | null;
}

function readHydratedModalState(workspaceFilter: string): HydratedModalState {
  const pending = readPendingWorkstreamLaunch();
  if (pending) {
    const isLiveInFlight =
      pending.status === 'pending' && inFlightLaunchesByRequestId.has(pending.clientRequestId);
    if (isLiveInFlight) {
      return {
        projectId: pending.payload.projectId,
        title: pending.payload.title,
        selectedSub: pending.payload.provider,
        model: pending.payload.model,
        effort: pending.payload.effort,
        effortOptionId: pending.payload.effortOptionId,
        useWorktree: pending.payload.useWorktree,
        worktreeRef: pending.payload.worktree,
        branchName: pending.payload.branch,
        message: pending.payload.prompt,
        submitting: true,
        activePendingRequestId: pending.clientRequestId,
        uncertainLaunch: null,
        orphanedPendingToPromote: null,
      };
    }
    const detail = pending.detail || RELOAD_UNCERTAIN_DETAIL;
    const duplicateConflict = Boolean(pending.duplicateConflict);
    return {
      projectId: pending.payload.projectId,
      title: pending.payload.title,
      selectedSub: pending.payload.provider,
      model: pending.payload.model,
      effort: pending.payload.effort,
      effortOptionId: pending.payload.effortOptionId,
      useWorktree: pending.payload.useWorktree,
      worktreeRef: pending.payload.worktree,
      branchName: pending.payload.branch,
      message: pending.payload.prompt,
      submitting: false,
      activePendingRequestId: null,
      uncertainLaunch: {
        clientRequestId: pending.clientRequestId,
        detail,
        duplicateConflict,
      },
      orphanedPendingToPromote:
        pending.status === 'pending'
          ? {
              ...pending,
              status: 'uncertain',
              detail,
              duplicateConflict,
            }
          : null,
    };
  }

  const saved = readNewWorkstreamDraft(workspaceFilter);
  return {
    projectId: saved?.projectId,
    title: saved?.title ?? '',
    selectedSub: saved?.selectedSub ?? 'default',
    model: saved?.model ?? '',
    effort: saved?.effort ?? null,
    effortOptionId: saved?.effortOptionId ?? null,
    useWorktree: saved?.useWorktree ?? false,
    worktreeRef: saved?.worktreeRef ?? 'main',
    branchName: saved?.branchName ?? '',
    message: saved?.message ?? '',
    submitting: false,
    activePendingRequestId: null,
    uncertainLaunch: saved?.uncertainLaunch ?? null,
    orphanedPendingToPromote: null,
  };
}

function holdsWork(state: HydratedModalState): boolean {
  return (
    state.submitting ||
    state.uncertainLaunch !== null ||
    state.title.trim().length > 0 ||
    state.message.trim().length > 0
  );
}

/**
 * The workspace an opening belongs to. A launch that is not settled is shown under every filter, so
 * its text is filed where it was launched and never over the text kept for the filter in use.
 */
function openingScope(workspaceFilter: string): string {
  return readPendingWorkstreamLaunch()?.payload.workspace ?? workspaceFilter;
}

function hasTrackedPendingOrInFlightLaunch(): boolean {
  return inFlightLaunchesByRequestId.size > 0 || readPendingWorkstreamLaunch() !== null;
}

export function NewWorkstreamModal({
  open,
  onClose,
  snapshot,
  workspaceFilter,
  providerCatalog = [],
  onRefreshCatalog,
  onSnapshot,
  onStarted,
}: {
  open: boolean;
  /** Closing keeps the text: the draft was saved as it was typed, and the next opening shows it. */
  onClose: () => void;
  snapshot: DashboardSnapshot;
  workspaceFilter: string;
  providerCatalog?: ProviderCatalogEntry[];
  onRefreshCatalog?: (force?: boolean) => void;
  onSnapshot: (snap: DashboardSnapshot) => void;
  onStarted?: () => void;
}) {
  // The form, and the text in it, stays while the app names no project for a moment.
  const projectsRef = useRef<NonNullable<DashboardSnapshot['projects']>>([]);
  if (snapshot.projects?.length) projectsRef.current = snapshot.projects;
  const projects = projectsRef.current;
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(open, dialogRef, { autoFocus: false });
  const wsLabelMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const w of snapshot.workspaces) m.set(w.id, w.label);
    return m;
  }, [snapshot.workspaces]);

  const catalogEntries = useMemo(
    () =>
      providerCatalog.length > 0
        ? providerCatalog
        : buildFallbackProviderCatalog(snapshot.subscriptions),
    [providerCatalog, snapshot.subscriptions]
  );

  // Latch the workspace scope when the dialog opens so a background workspace switch
  // (e.g. from clicking a push notification while this dialog is open) never overwrites or
  // clears an unrelated workspace's saved draft.
  const [draftScope, setDraftScope] = useState(() => (open ? openingScope(workspaceFilter) : workspaceFilter));
  const draftScopeRef = useRef(draftScope);
  draftScopeRef.current = draftScope;
  const activeWorkspaceScope = open ? draftScope : workspaceFilter;

  // Never silently preselect a different workspace's project when a specific workspace is filtered.
  const defaultProjectId = useMemo(() => {
    if (projects.length === 0) return '';
    if (activeWorkspaceScope !== 'all') {
      const wsMatch = projects.find((p) => p.workspace === activeWorkspaceScope);
      return wsMatch?.id ?? '';
    }
    const nonEmpty = projects.find((p) => p.title.toLowerCase() !== 'no project');
    return nonEmpty?.id ?? projects[0].id;
  }, [projects, activeWorkspaceScope]);

  const initialHydration = useMemo(() => (open ? readHydratedModalState(workspaceFilter) : null), []);
  const resolveRestoredProject = useCallback(
    (savedProjectId: string | undefined, hasResumableDraft = false): {
      projectId: string;
      missingSavedProjectId: string | null;
    } => {
      if (hasResumableDraft) {
        if (savedProjectId) {
          if (projects.length === 0 || projects.some((p) => p.id === savedProjectId)) {
            return { projectId: savedProjectId, missingSavedProjectId: null };
          }
          // Saved target project disappeared (e.g. archived): NEVER silently pair an existing
          // unsent brief with defaultProjectId; require an explicit project selection.
          return { projectId: '', missingSavedProjectId: savedProjectId };
        }
        return { projectId: '', missingSavedProjectId: null };
      }
      return { projectId: defaultProjectId, missingSavedProjectId: null };
    },
    [projects, defaultProjectId]
  );

  const initialProjectResolution = resolveRestoredProject(
    initialHydration?.projectId,
    initialHydration !== null && holdsWork(initialHydration)
  );
  const [projectId, setProjectId] = useState(() => initialProjectResolution.projectId);
  const [missingSavedProjectId, setMissingSavedProjectId] = useState<string | null>(
    () => initialProjectResolution.missingSavedProjectId
  );
  const [title, setTitle] = useState(() => initialHydration?.title ?? '');
  const [selectedSub, setSelectedSub] = useState<string>(
    () => initialHydration?.selectedSub ?? 'default'
  );
  const [model, setModel] = useState(() => initialHydration?.model ?? '');
  const [effort, setEffort] = useState<string | null>(() => initialHydration?.effort ?? null);
  const [effortOptionId, setEffortOptionId] = useState<string | null>(
    () => initialHydration?.effortOptionId ?? null
  );
  const [useWorktree, setUseWorktree] = useState(() => initialHydration?.useWorktree ?? false);
  const [worktreeRef, setWorktreeRef] = useState(() => initialHydration?.worktreeRef ?? 'main');
  const [branchName, setBranchName] = useState(() => initialHydration?.branchName ?? '');
  const [message, setMessage] = useState(() => initialHydration?.message ?? '');
  const [submitting, setSubmitting] = useState(() => initialHydration?.submitting ?? false);
  const [rechecking, setRechecking] = useState(false);
  const [chunkReloadBlocked, setChunkReloadBlocked] = useState(false);
  const [uncertainLaunch, setUncertainLaunch] = useState<{
    clientRequestId: string;
    detail: string;
    duplicateConflict: boolean;
  } | null>(() => initialHydration?.uncertainLaunch ?? null);
  const promptRef = useRef<HTMLTextAreaElement>(null);

  const mountedRef = useRef(true);
  const openRef = useRef(open);
  openRef.current = open;
  const openSessionRef = useRef(0);
  const hydratedForOpenRef = useRef(open);
  const skipDefaultSyncOnOpenRef = useRef(false);
  const activePendingRequestIdRef = useRef<string | null>(
    initialHydration?.activePendingRequestId ?? null
  );
  const attemptClientRequestIdRef = useRef<string | null>(
    initialHydration?.activePendingRequestId ??
      initialHydration?.uncertainLaunch?.clientRequestId ??
      null
  );
  const messageRef = useRef(message);
  messageRef.current = message;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onStartedRef = useRef(onStarted);
  onStartedRef.current = onStarted;
  const hasUnsentWorkRef = useRef(false);
  hasUnsentWorkRef.current =
    open &&
    (submitting ||
      message.trim().length > 0 ||
      title.trim().length > 0 ||
      uncertainLaunch !== null);

  // Keep the module-level snapshot sink up to date so even launches completing after unmount
  // deliver their fresh snapshot back to the application.
  latestLaunchSnapshotHandler = onSnapshot;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Promote any orphaned pre-reload 'pending' launch record to persisted 'uncertain' on initial mount.
  useEffect(() => {
    if (!open || !initialHydration?.orphanedPendingToPromote) return;
    writePendingWorkstreamLaunch(initialHydration.orphanedPendingToPromote);
  }, [open, initialHydration]);

  // Register live unsent-work guard so `vite:preloadError` never auto-reloads and wipes a typed prompt.
  useEffect(() => {
    if (!open) return;
    const unregisterGuard = registerUnsentWorkGuard(() => hasUnsentWorkRef.current);
    const unsubscribeBlocked = subscribeBlockedChunkReload(() => {
      if (hasUnsentWorkRef.current && mountedRef.current) {
        setChunkReloadBlocked(true);
      }
    });
    return () => {
      unregisterGuard();
      unsubscribeBlocked();
      setChunkReloadBlocked(false);
    };
  }, [open]);

  /** Puts a stored state into the form. */
  const showState = useCallback(
    (stored: HydratedModalState) => {
      const target = resolveRestoredProject(stored.projectId, holdsWork(stored));
      hasUnsentWorkRef.current = holdsWork(stored);
      setUncertainLaunch(stored.uncertainLaunch);
      setSubmitting(stored.submitting);
      setProjectId(target.projectId);
      setMissingSavedProjectId(target.missingSavedProjectId);
      setTitle(stored.title);
      setSelectedSub(stored.selectedSub);
      setModel(stored.model);
      setEffort(stored.effort);
      setEffortOptionId(stored.effortOptionId);
      setUseWorktree(stored.useWorktree);
      setWorktreeRef(stored.worktreeRef);
      setBranchName(stored.branchName);
      setMessage(stored.message);
      messageRef.current = stored.message;
    },
    [resolveRestoredProject]
  );

  // The choices in the form now, for an Undo pressed long after its notice was made.
  const choicesRef = useRef<Omit<PersistedNewWorkstreamDraft, 'title' | 'message' | 'uncertainLaunch'> | null>(null);
  choicesRef.current = {
    projectId, selectedSub, model, effort, effortOptionId, useWorktree, worktreeRef, branchName,
  };

  /** Empties the title and the brief. The project, plan and branch stay as chosen. */
  const handleClearText = () => {
    const scope = draftScopeRef.current;
    const cleared = readNewWorkstreamDraft(scope);
    setTitle('');
    setMessage('');
    messageRef.current = '';
    setMissingSavedProjectId(null);
    promptRef.current?.focus();
    if (!cleared) return;
    // A brief whose project is gone comes back without one, never with the default filled in since.
    const projectWasThere = projects.some((p) => p.id === cleared.projectId);
    const restore = () => {
      // Text typed since then stays: a title where none comes back, the rest below the brief.
      // Text already on its way to T3 is not unsent, so it is left out.
      const launching = readPendingWorkstreamLaunch()?.payload.workspace === scope;
      const since = launching ? null : readNewWorkstreamDraft(scope);
      const shown = openRef.current && draftScopeRef.current === scope;
      const choices = projectWasThere && !launching ? (shown ? choicesRef.current : since) : null;
      const hadTitle = Boolean(cleared.title.trim());
      writeNewWorkstreamDraft(
        {
          ...cleared,
          ...choices,
          uncertainLaunch: null,
          title: hadTitle ? cleared.title : since?.title ?? '',
          message: [cleared.message, hadTitle && since?.title.trim(), since?.message.trim()]
            .filter(Boolean)
            .join('\n\n'),
        },
        scope
      );
      if (shown) showState(readHydratedModalState(scope));
    };
    toast.info('Text cleared', {
      action: {
        label: 'Undo',
        onAction: () => {
          const pending = readPendingWorkstreamLaunch();
          if (pending?.payload.workspace !== scope || !isWorkstreamLaunchInFlight(pending.clientRequestId)) {
            restore();
            return;
          }
          // A launch that fails puts its own text back in this draft, so the restore waits for it.
          const settled: WorkstreamLaunchSubscriber = (event) => {
            if (event.clientRequestId !== pending.clientRequestId) return;
            launchSubscribers.delete(settled);
            restore();
          };
          launchSubscribers.add(settled);
        },
      },
    });
  };

  const clearUncertainAttempt = () => {
    if (uncertainLaunch) {
      setUncertainLaunch(null);
      clearPendingWorkstreamLaunch();
    }
    attemptClientRequestIdRef.current = null;
  };

  const handleDiscardUncertainLaunch = () => {
    const pending = readPendingWorkstreamLaunch();
    clearPendingWorkstreamLaunch();
    const matchIdentity = {
      clientRequestId: pending?.clientRequestId ?? uncertainLaunch?.clientRequestId ?? null,
      projectId: pending?.payload.projectId ?? (projectId || missingSavedProjectId || ''),
      title: pending?.payload.title ?? title,
      prompt: pending?.payload.prompt ?? message,
    };
    if (pending?.payload.workspace) {
      clearMatchingNewWorkstreamDraft(pending.payload.workspace, matchIdentity);
    }
    const scopeToRestore = workspaceFilter;
    draftScopeRef.current = scopeToRestore;
    setDraftScope(scopeToRestore);
    if (!pending?.payload.workspace || scopeToRestore !== pending.payload.workspace) {
      clearMatchingNewWorkstreamDraft(scopeToRestore, matchIdentity);
    }
    activePendingRequestIdRef.current = null;
    attemptClientRequestIdRef.current = null;
    hydratedForOpenRef.current = false;
    skipDefaultSyncOnOpenRef.current = true;
    showState(readHydratedModalState(scopeToRestore));
  };

  // The words of a recording belong to the workspace it was spoken in, wherever the person has gone by
  // the time they are transcribed. The ref holds the opening it started in.
  const spokenInRef = useRef(new Map<string, number>());
  const takeWords = (transcript: string, scope = draftScope) => {
    const session = spokenInRef.current.get(scope) ?? openSessionRef.current;
    // Only a launch in the same workspace shuts the words out: its text can no longer change.
    if ((submitting || uncertainLaunch) && openingScope(draftScopeRef.current) === scope) {
      toast.warning('Your words came after the launch', { description: `They are not in the brief: ${transcript}` });
      return;
    }
    if (mountedRef.current && openRef.current && draftScopeRef.current === scope) {
      hasUnsentWorkRef.current = true;
      setMessage((prev) => (prev ? `${prev} ${transcript}` : transcript));
      setTimeout(() => promptRef.current?.focus(), 30);
    } else {
      // The window is closed or gone by now: the words join the text kept for the next opening.
      // With no text kept, the form still holds the choices made there until the window opens again.
      const formIsTheirs = openSessionRef.current <= session + 1;
      const kept = readNewWorkstreamDraft(scope) ?? {
        workspace: scope, title: '', message: '', uncertainLaunch: null,
        ...(formIsTheirs
          ? {
              projectId: projectId || (draftScopeRef.current === scope ? defaultProjectId : ''),
              selectedSub, model, effort, effortOptionId, useWorktree, worktreeRef, branchName,
            }
          : { projectId: '', useWorktree: false, worktreeRef: 'main', branchName: '' }),
      };
      writeNewWorkstreamDraft({ ...kept, message: kept.message ? `${kept.message} ${transcript}` : transcript }, scope);
    }
    toast.success('Voice transcribed locally', { description: transcript.slice(0, 90) });
  };
  const voice = useVoiceRecorder(takeWords, {
    place: `new-thread:${draftScope}`,
    targetKey: draftScope,
    onBackgroundTranscript: takeWords,
    onBackgroundError: (message) => toast.error('Voice note not captured', { description: message }),
  });
  const { error: voiceError, clearError: clearVoiceError } = voice;
  // A closed window shows no reason, so one that comes meanwhile is told outside it.
  useEffect(() => {
    if (!voiceError || openRef.current) return;
    toast.error('Voice note not captured', { description: voiceError });
    clearVoiceError();
  }, [voiceError, clearVoiceError]);

  const wasOpenRef = useRef(open);
  const voiceStopRef = useRef(voice.stop);
  voiceStopRef.current = voice.stop;

  // Subscribe to module-level launch settlements so Escape+reopen (or unmount/remount) reflects
  // live in-flight completions, uncertain outcomes, and definite pre-delivery rejections cleanly.
  useEffect(() => {
    const subscriber: WorkstreamLaunchSubscriber = (event) => {
      if (!mountedRef.current) return;
      if (event.type === 'settled_success') {
        const matchesActive =
          activePendingRequestIdRef.current === event.clientRequestId ||
          attemptClientRequestIdRef.current === event.clientRequestId;
        if (!matchesActive) return;
        activePendingRequestIdRef.current = null;
        attemptClientRequestIdRef.current = null;
        hasUnsentWorkRef.current = false;
        setSubmitting(false);
        setUncertainLaunch(null);
        setProjectId('');
        setTitle('');
        setSelectedSub('default');
        setModel('');
        setEffort(null);
        setEffortOptionId(null);
        setUseWorktree(false);
        setWorktreeRef('main');
        setBranchName('');
        setMessage('');
        messageRef.current = '';
        if (openRef.current) {
          onCloseRef.current();
          onStartedRef.current?.();
        }
        return;
      }
      if (event.type === 'settled_pre_delivery_failure') {
        if (activePendingRequestIdRef.current !== event.clientRequestId) return;
        activePendingRequestIdRef.current = null;
        attemptClientRequestIdRef.current = null;
        setSubmitting(false);
        setUncertainLaunch(null);
        return;
      }
      if (event.type === 'settled_uncertain') {
        if (activePendingRequestIdRef.current !== event.clientRequestId) return;
        activePendingRequestIdRef.current = null;
        attemptClientRequestIdRef.current = event.clientRequestId;
        setSubmitting(false);
        setUncertainLaunch({
          clientRequestId: event.clientRequestId,
          detail: event.record.detail ?? 'Request failed',
          duplicateConflict: Boolean(event.record.duplicateConflict),
        });
      }
    };
    launchSubscribers.add(subscriber);
    return () => {
      launchSubscribers.delete(subscriber);
    };
  }, []);

  // Reset/hydrate form ONLY when modal transitions closed -> open so SSE refreshes never wipe a draft.
  // Restore any live in-flight launch, orphaned pre-reload pending launch (promoted to uncertain),
  // or persisted unsent draft. Never clear a pending/in-flight/uncertain launch on Escape/close!
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      openSessionRef.current += 1;
      hydratedForOpenRef.current = false;
      skipDefaultSyncOnOpenRef.current = true;
      const scope = openingScope(workspaceFilter);
      draftScopeRef.current = scope;
      setDraftScope(scope);
      const hydrated = readHydratedModalState(workspaceFilter);
      if (hydrated.orphanedPendingToPromote) {
        writePendingWorkstreamLaunch(hydrated.orphanedPendingToPromote);
      }
      activePendingRequestIdRef.current = hydrated.activePendingRequestId;
      attemptClientRequestIdRef.current =
        hydrated.activePendingRequestId ?? hydrated.uncertainLaunch?.clientRequestId ?? null;
      showState(hydrated);
      setRechecking(false);
      setChunkReloadBlocked(false);
    } else if (!open && wasOpenRef.current) {
      openSessionRef.current += 1;
      hydratedForOpenRef.current = false;
      if (!hasTrackedPendingOrInFlightLaunch()) {
        activePendingRequestIdRef.current = null;
        attemptClientRequestIdRef.current = null;
      }
      setRechecking(false);
      setChunkReloadBlocked(false);
      voiceStopRef.current();
    } else if (!open && !wasOpenRef.current && draftScopeRef.current !== workspaceFilter) {
      draftScopeRef.current = workspaceFilter;
      setDraftScope(workspaceFilter);
    }
    wasOpenRef.current = open;
  }, [open, workspaceFilter, showState]);

  // Persist unsent modal prompt scoped to the latched workspace at dialog open so even a reload
  // preserves it, and a background workspaceFilter change (e.g. notification click) never clobbers
  // another workspace's saved draft.
  useEffect(() => {
    if (!open) return;
    if (!hydratedForOpenRef.current) {
      hydratedForOpenRef.current = true;
      return;
    }
    if (submitting || uncertainLaunch) return;
    const scope = draftScopeRef.current;
    writeNewWorkstreamDraft(
      {
        workspace: scope,
        projectId: projectId || missingSavedProjectId || '',
        title,
        message,
        selectedSub,
        model,
        effort,
        effortOptionId,
        useWorktree,
        worktreeRef,
        branchName,
        uncertainLaunch: null,
      },
      scope
    );
  }, [
    open,
    draftScope,
    submitting,
    uncertainLaunch,
    projectId,
    missingSavedProjectId,
    title,
    message,
    selectedSub,
    model,
    effort,
    effortOptionId,
    useWorktree,
    worktreeRef,
    branchName,
  ]);

  // Focus the prompt synchronously on open so no keystroke gap exists after lazy chunk mount.
  const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
  useIsoLayoutEffect(() => {
    if (open && !submitting && !uncertainLaunch) {
      promptRef.current?.focus();
    }
  }, [open, submitting, uncertainLaunch]);

  // If projects finish syncing while modal is open and no project was selected yet, pre-fill default
  // ONLY for a fresh blank form (never silently pair an existing unsent brief whose saved project vanished).
  useEffect(() => {
    if (!open) return;
    if (skipDefaultSyncOnOpenRef.current) {
      skipDefaultSyncOnOpenRef.current = false;
      return;
    }
    if (projectId && projects.length > 0 && !projects.some((p) => p.id === projectId)) {
      if (message.trim() || title.trim() || submitting || uncertainLaunch) {
        setMissingSavedProjectId(projectId);
        setProjectId('');
      } else {
        setProjectId(defaultProjectId);
      }
      return;
    }
    const hasDraftText = message.trim().length > 0 || title.trim().length > 0;
    if (!projectId && defaultProjectId && !missingSavedProjectId && !hasDraftText && !submitting && !uncertainLaunch) {
      setProjectId(defaultProjectId);
    }
  }, [open, projectId, projects, defaultProjectId, missingSavedProjectId, message, title, submitting, uncertainLaunch]);

  // Immediately clear or replace retired models/providers from in-memory launcher state on catalog update.
  useEffect(() => {
    if (submitting || uncertainLaunch) return;
    if (providerCatalog.length === 0 || selectedSub === 'default') return;
    const reconciled = reconcileSelectionWithCatalog(providerCatalog, {
      providerId: selectedSub,
      model,
      effort,
      effortOptionId,
    });
    if (!reconciled.changed) return;
    if (reconciled.providerRemoved || !reconciled.model) {
      setSelectedSub('default');
      setModel('');
      setEffort(null);
      setEffortOptionId(null);
      return;
    }
    setSelectedSub(reconciled.providerId);
    setModel(reconciled.model);
    setEffort(reconciled.effort);
    setEffortOptionId(reconciled.effortOptionId);
  }, [providerCatalog, selectedSub, model, effort, effortOptionId, submitting, uncertainLaunch]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const hasValidFields =
    Boolean(projectId) &&
    message.trim().length > 0 &&
    (selectedSub === 'default' || model.trim().length > 0) &&
    (!useWorktree || worktreeRef.trim().length > 0);

  // Words that are still on their way belong into the brief.
  const canSubmit = !submitting && !uncertainLaunch && !voice.recording && !voice.transcribing && hasValidFields;

  const executeLaunch = async (
    reuseClientRequestId?: string,
    opts?: { confirmNotDelivered?: boolean }
  ) => {
    if (submitting || inFlightLaunchesByRequestId.size > 0 || !hasValidFields) return;
    const trimmedMessage = message.trim();
    const trimmedTitle = title.trim();
    const clientRequestId =
      reuseClientRequestId ??
      attemptClientRequestIdRef.current ??
      createWorkstreamClientRequestId();
    attemptClientRequestIdRef.current = clientRequestId;
    activePendingRequestIdRef.current = clientRequestId;
    const isExplicitPostCheckRetry = Boolean(reuseClientRequestId && opts?.confirmNotDelivered);
    setSubmitting(true);
    setUncertainLaunch(null);

    await startTrackedWorkstreamLaunch(
      {
        clientRequestId,
        status: 'pending',
        startedAt: new Date().toISOString(),
        payload: {
          workspace: draftScopeRef.current,
          projectId,
          title: trimmedTitle,
          prompt: trimmedMessage,
          provider: selectedSub,
          model: model.trim(),
          effort,
          effortOptionId,
          useWorktree,
          worktree: worktreeRef.trim() || 'main',
          branch: branchName.trim(),
        },
      },
      { confirmNotDelivered: isExplicitPostCheckRetry }
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    await executeLaunch();
  };

  const handleRefreshThreads = async () => {
    if (rechecking) return;
    const launchSession = openSessionRef.current;
    setRechecking(true);
    try {
      const next = await api.syncNow().catch(() => api.getSnapshot());
      if (isValidDashboardSnapshot(next)) {
        onSnapshot(next);
      }
      toast.info('Threads refreshed', {
        description: 'Search for the title, or check T3, to see whether the thread started before retrying.',
      });
    } catch (err) {
      toast.error('Could not refresh threads', {
        description: err instanceof Error ? err.message : 'Try again in a moment.',
      });
    } finally {
      if (mountedRef.current && openSessionRef.current === launchSession) {
        setRechecking(false);
      }
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: spring.fast.exit }}
          transition={spring.fast}
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto overscroll-contain bg-black/30 [--gap:12px] pt-[max(var(--gap),var(--edge-top,env(safe-area-inset-top)))] pr-[max(var(--gap),env(safe-area-inset-right))] pb-[max(var(--gap),env(safe-area-inset-bottom))] pl-[max(var(--gap),env(safe-area-inset-left))] backdrop-blur-[2px] sm:[--gap:16px]"
        >
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="Start new workstream"
            tabIndex={-1}
            initial={{ opacity: 0, scale: 0.98, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, y: 4, transition: spring.fast.exit }}
            transition={spring.moderate}
            onClick={(e) => e.stopPropagation()}
            className="my-auto w-full max-w-xl overflow-visible rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface)] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--hairline)] px-5 py-4">
              <div className="flex items-center gap-2">
                <Plus className="size-4 text-[var(--brand)]" />
                <h2 className="font-display text-xl text-[var(--ink)]">Start new workstream</h2>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={onClose}
                className="grid size-7 place-items-center rounded-lg text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)]"
              >
                <X className="size-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 p-5">
              {projects.length === 0 ? (
                <div className="rounded-lg border border-[var(--warn)]/30 bg-[var(--warn-soft)] px-3.5 py-2.5 text-xs text-[var(--warn)]">
                  No T3 projects are known here yet. Once T3 has one, press “Check everything now”.
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor="nw-project"
                        className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]"
                      >
                        T3 Project
                      </label>
                      <select
                        id="nw-project"
                        value={projectId}
                        disabled={submitting || Boolean(uncertainLaunch)}
                        onChange={(e) => {
                          clearUncertainAttempt();
                          setProjectId(e.target.value);
                          if (e.target.value) setMissingSavedProjectId(null);
                        }}
                        className="h-9 w-full rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2.5 text-xs text-[var(--ink)] focus:border-[var(--brand)] focus:outline-none disabled:opacity-60"
                      >
                        {!projectId && (
                          <option value="">
                            {missingSavedProjectId
                              ? 'Saved project unavailable — select a target project...'
                              : activeWorkspaceScope !== 'all'
                                ? `Select a project (none in ${wsLabelMap.get(activeWorkspaceScope) ?? activeWorkspaceScope})`
                                : 'Select a T3 project...'}
                          </option>
                        )}
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.title} ({wsLabelMap.get(p.workspace) ?? p.workspace})
                          </option>
                        ))}
                      </select>
                      {missingSavedProjectId && !projectId && (
                        <p
                          data-missing-project-warning="true"
                          className="mt-1 text-[11px] text-[var(--u-high-ink)]"
                        >
                          The saved project is no longer available. Choose a target project before launching.
                        </p>
                      )}
                    </div>

                    <div>
                      <span className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                        Provider, model &amp; effort
                      </span>
                      <ModelEffortPicker
                        entries={catalogEntries}
                        providerId={selectedSub === 'default' ? '' : selectedSub}
                        model={model}
                        effort={effort}
                        mode="popover"
                        triggerVariant="field"
                        side="bottom"
                        align="end"
                        disabled={submitting || Boolean(uncertainLaunch)}
                        onRefreshCatalog={() => onRefreshCatalog?.(false)}
                        allowProjectDefault
                        projectDefaultSelected={selectedSub === 'default'}
                        onSelectProjectDefault={() => {
                          clearUncertainAttempt();
                          setSelectedSub('default');
                          setModel('');
                          setEffort(null);
                          setEffortOptionId(null);
                        }}
                        onSelect={(sel) => {
                          clearUncertainAttempt();
                          setSelectedSub(sel.providerId);
                          setModel(sel.model);
                          setEffort(sel.effort);
                          setEffortOptionId(sel.effortOptionId ?? null);
                        }}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor="nw-title"
                        className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]"
                      >
                        Title (optional)
                      </label>
                      <input
                        id="nw-title"
                        type="text"
                        maxLength={160}
                        value={title}
                        disabled={submitting}
                        readOnly={Boolean(uncertainLaunch)}
                        onChange={(e) => {
                          if (uncertainLaunch) return;
                          const nextTitle = e.target.value;
                          hasUnsentWorkRef.current =
                            nextTitle.trim().length > 0 || messageRef.current.trim().length > 0;
                          setTitle(nextTitle);
                        }}
                        placeholder="Auto-generated if left blank"
                        className="h-9 w-full rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-3 text-xs text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:border-[var(--brand)] focus:outline-none disabled:opacity-60"
                      />
                    </div>

                    <div className="flex items-end">
                      <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-[var(--hairline)] bg-[var(--surface-subtle)] px-3 text-xs text-[var(--ink)] pointer-coarse:h-11">
                        <input
                          type="checkbox"
                          checked={useWorktree}
                          disabled={submitting || Boolean(uncertainLaunch)}
                          onChange={(e) => {
                            clearUncertainAttempt();
                            setUseWorktree(e.target.checked);
                          }}
                          className="rounded border-[var(--hairline-strong)]"
                        />
                        <GitBranch className="size-3.5 text-[var(--ink-tertiary)]" />
                        Isolate in git worktree
                      </label>
                    </div>
                  </div>

                  {useWorktree && (
                    <div className="grid grid-cols-1 gap-3 rounded-lg border border-[var(--hairline)] bg-[var(--surface-subtle)] p-3 sm:grid-cols-2">
                      <div>
                        <label
                          htmlFor="nw-worktree"
                          className="mb-1 block text-[11px] font-medium text-[var(--ink-secondary)]"
                        >
                          Base branch or commit
                        </label>
                        <input
                          id="nw-worktree"
                          type="text"
                          value={worktreeRef}
                          disabled={submitting}
                          readOnly={Boolean(uncertainLaunch)}
                          onChange={(e) => {
                            if (uncertainLaunch) return;
                            setWorktreeRef(e.target.value);
                          }}
                          placeholder="main"
                          className="h-8 w-full rounded-md border border-[var(--hairline-strong)] bg-[var(--surface)] px-2.5 font-mono text-xs text-[var(--ink)] focus:border-[var(--brand)] focus:outline-none disabled:opacity-60"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="nw-branch"
                          className="mb-1 block text-[11px] font-medium text-[var(--ink-secondary)]"
                        >
                          New branch name (optional)
                        </label>
                        <input
                          id="nw-branch"
                          type="text"
                          value={branchName}
                          disabled={submitting}
                          readOnly={Boolean(uncertainLaunch)}
                          onChange={(e) => {
                            if (uncertainLaunch) return;
                            setBranchName(e.target.value);
                          }}
                          placeholder="feat/my-task"
                          className="h-8 w-full rounded-md border border-[var(--hairline-strong)] bg-[var(--surface)] px-2.5 font-mono text-xs text-[var(--ink)] focus:border-[var(--brand)] focus:outline-none disabled:opacity-60"
                        />
                      </div>
                    </div>
                  )}

                  <div>
                    <div className="mb-1 flex min-h-7 items-center justify-between">
                      <label
                        htmlFor="nw-message"
                        className="text-xs font-medium text-[var(--ink-secondary)]"
                      >
                        Opening brief
                      </label>
                      <div className="flex items-center gap-1.5">
                        {(title.trim() || message.trim()) && !submitting && !uncertainLaunch && (
                          <button
                            type="button"
                            data-clear-text
                            onClick={handleClearText}
                            className="rounded-md px-2 py-1 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink)]"
                          >
                            Clear text
                          </button>
                        )}
                        {snapshot.voiceStatus.available && whyNoRecording() === null && (
                          <button
                            type="button"
                            onClick={() => {
                              if (voice.recording) return voice.stop();
                              spokenInRef.current.set(draftScope, openSessionRef.current);
                              void voice.start();
                            }}
                            disabled={voice.transcribing || submitting || Boolean(uncertainLaunch)}
                            className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                              voice.recording
                                ? 'bg-[var(--u-urgent-strong)] text-[var(--on-urgent)]'
                                : 'border border-[var(--hairline)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                            }`}
                          >
                            {voice.transcribing ? (
                              <Loader2 className="size-3 motion-safe:animate-spin" aria-hidden />
                            ) : voice.recording ? (
                              <MicOff className="size-3" />
                            ) : (
                              <Mic className="size-3" />
                            )}
                            {voice.transcribing
                              ? 'Transcribing...'
                              : voice.recording
                                ? 'Stop recording'
                                : 'Dictate'}
                          </button>
                        )}
                      </div>
                    </div>
                    <textarea
                      id="nw-message"
                      ref={promptRef}
                      rows={5}
                      value={message}
                      disabled={submitting}
                      readOnly={Boolean(uncertainLaunch)}
                      onChange={(e) => {
                        if (uncertainLaunch) return;
                        const nextMessage = e.target.value;
                        messageRef.current = nextMessage;
                        hasUnsentWorkRef.current =
                          nextMessage.trim().length > 0 || title.trim().length > 0;
                        setMessage(nextMessage);
                      }}
                      placeholder="Describe the goal, constraints, or first task for this agent..."
                      className="w-full resize-y rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] p-3 text-sm leading-relaxed text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:border-[var(--brand)] focus:outline-none disabled:opacity-60"
                    />
                    {voice.transcribing && (
                      <div className="mt-1 flex items-center justify-between gap-2 text-xs text-[var(--ink-secondary)]">
                        <p role="status">
                          {voice.waiting ? `Your recording waits until ${BRAND.name} answers.` : 'Turning speech into text.'} The launch waits for it.
                        </p>
                        <button
                          type="button"
                          onClick={voice.cancel}
                          className="shrink-0 rounded-md px-2 py-1 font-medium transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink)]"
                        >
                          Discard recording
                        </button>
                      </div>
                    )}
                    {voice.error && (
                      <p className="mt-1 text-xs text-[var(--danger)]">{voice.error}</p>
                    )}
                  </div>

                  {chunkReloadBlocked && (
                    <div
                      role="alert"
                      data-chunk-reload-notice
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--u-high-edge)] bg-[var(--u-high-soft)] px-3.5 py-2.5 text-xs text-[var(--u-high-ink)]"
                    >
                      <span className="min-w-0 flex-1">
                        An app update interrupted loading in the background. Your unsent prompt was
                        kept — finish or reload when ready.
                      </span>
                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          type="button"
                          data-chunk-reload
                          onClick={() => window.location.reload()}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-current/25 bg-[var(--surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)]"
                        >
                          <RefreshCw className="size-3" aria-hidden />
                          Reload
                        </button>
                        <button
                          type="button"
                          onClick={() => setChunkReloadBlocked(false)}
                          className="rounded-lg px-2 py-1 text-[11px] opacity-80 hover:opacity-100"
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  )}

                  {submitting && (
                    <div
                      role="status"
                      aria-live="polite"
                      data-pending-launch
                      className="flex items-center gap-2 rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-3.5 py-2.5 text-xs text-[var(--ink-secondary)]"
                    >
                      <Loader2 className="size-3.5 shrink-0 motion-safe:animate-spin" aria-hidden />
                      <span>
                        Launching workstream in T3… Waiting for confirmation before allowing another
                        launch.
                      </span>
                    </div>
                  )}

                  {uncertainLaunch && (
                    <div
                      role="alert"
                      data-uncertain-launch
                      className="space-y-2 rounded-xl border border-[var(--u-high-edge)] bg-[var(--u-high-soft)] px-3.5 py-3 text-xs text-[var(--u-high-ink)]"
                    >
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                        <div className="min-w-0 flex-1 space-y-1">
                          <p className="font-medium">
                            Launch outcome is uncertain. Check T3 before launching again to avoid
                            starting a duplicate.
                          </p>
                          <p className="opacity-85">{uncertainLaunch.detail}</p>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 pl-6">
                        <button
                          type="button"
                          disabled={rechecking || submitting}
                          onClick={() => void handleRefreshThreads()}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-current/25 bg-[var(--surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
                        >
                          <RefreshCw
                            className={`size-3 ${rechecking ? 'motion-safe:animate-spin' : ''}`}
                            aria-hidden
                          />
                          {rechecking ? 'Refreshing...' : 'Refresh threads'}
                        </button>
                        {!uncertainLaunch.duplicateConflict && (
                          <button
                            type="button"
                            data-retry-launch
                            disabled={submitting}
                            onClick={() =>
                              void executeLaunch(uncertainLaunch.clientRequestId, {
                                confirmNotDelivered: true,
                              })
                            }
                            className="inline-flex items-center gap-1.5 rounded-lg border border-current/25 px-2.5 py-1 text-[11px] font-medium hover:bg-black/5 disabled:opacity-50"
                          >
                            Retry launch
                          </button>
                        )}
                        <button
                          type="button"
                          data-discard-uncertain-launch
                          disabled={submitting}
                          onClick={handleDiscardUncertainLaunch}
                          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-medium opacity-80 hover:opacity-100 disabled:opacity-50"
                        >
                          Discard &amp; start fresh
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}

              <div className="flex items-center justify-end gap-2 border-t border-[var(--hairline)] pt-3">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg border border-[var(--hairline)] px-3.5 py-2 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={!canSubmit}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--ink)] px-4 py-2 text-xs font-medium text-[var(--surface)] hover:opacity-90 disabled:opacity-40"
                >
                  {submitting ? (
                    <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden />
                  ) : (
                    <Send className="size-3.5" />
                  )}
                  {submitting ? 'Launching...' : 'Launch workstream'}
                </button>
              </div>
            </form>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
