import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AlertTriangle, GitBranch, Loader2, Mic, MicOff, Plus, RefreshCw, Send, X } from 'lucide-react';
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
import { clearScopedDraft, readScopedDraft, scopedDraftKey, writeScopedDraft } from '@/lib/draft-store';
import { pr11Api } from '@/lib/pr11-api';
import type { ProviderCatalogEntry } from '@/lib/pr11-types';
import { spring } from '@/lib/springs';
import type { DashboardSnapshot } from '@/lib/types';

export const NEW_WORKSTREAM_DRAFT_KEY = scopedDraftKey('global', 'new-workstream', 'modal');
const NEW_WORKSTREAM_DRAFT_VERSION = 'v1';

interface PersistedNewWorkstreamDraft {
  projectId: string;
  title: string;
  message: string;
  useWorktree: boolean;
  worktreeRef: string;
  branchName: string;
  uncertainLaunch: {
    clientRequestId: string;
    detail: string;
    duplicateConflict: boolean;
  } | null;
}

export function readNewWorkstreamDraft(): PersistedNewWorkstreamDraft | null {
  const saved = readScopedDraft(NEW_WORKSTREAM_DRAFT_KEY, NEW_WORKSTREAM_DRAFT_VERSION);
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
      projectId: typeof parsed.projectId === 'string' ? parsed.projectId : '',
      title,
      message,
      useWorktree: Boolean(parsed.useWorktree),
      worktreeRef: typeof parsed.worktreeRef === 'string' && parsed.worktreeRef ? parsed.worktreeRef : 'main',
      branchName: typeof parsed.branchName === 'string' ? parsed.branchName : '',
      uncertainLaunch,
    };
  } catch {
    return null;
  }
}

export function writeNewWorkstreamDraft(draft: PersistedNewWorkstreamDraft): void {
  const hasUnsent =
    draft.message.trim().length > 0 ||
    draft.title.trim().length > 0 ||
    draft.uncertainLaunch !== null;
  if (!hasUnsent) {
    clearScopedDraft(NEW_WORKSTREAM_DRAFT_KEY);
    return;
  }
  writeScopedDraft(NEW_WORKSTREAM_DRAFT_KEY, JSON.stringify(draft), NEW_WORKSTREAM_DRAFT_VERSION, '');
}

export function clearNewWorkstreamDraft(): void {
  clearScopedDraft(NEW_WORKSTREAM_DRAFT_KEY);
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
  onClose: () => void;
  snapshot: DashboardSnapshot;
  workspaceFilter: string;
  providerCatalog?: ProviderCatalogEntry[];
  onRefreshCatalog?: (force?: boolean) => void;
  onSnapshot: (snap: DashboardSnapshot) => void;
  onStarted?: () => void;
}) {
  const projects = snapshot.projects ?? [];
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

  // Never silently preselect a different workspace's project when a specific workspace is filtered.
  const defaultProjectId = useMemo(() => {
    if (projects.length === 0) return '';
    if (workspaceFilter !== 'all') {
      const wsMatch = projects.find((p) => p.workspace === workspaceFilter);
      return wsMatch?.id ?? '';
    }
    const nonEmpty = projects.find((p) => p.title.toLowerCase() !== 'no project');
    return nonEmpty?.id ?? projects[0].id;
  }, [projects, workspaceFilter]);

  const initialDraft = useMemo(() => (open ? readNewWorkstreamDraft() : null), []);
  const resolveRestoredProjectId = useCallback(
    (savedProjectId: string | undefined) => {
      if (savedProjectId && projects.some((p) => p.id === savedProjectId)) return savedProjectId;
      return defaultProjectId;
    },
    [projects, defaultProjectId]
  );

  const [projectId, setProjectId] = useState(() => resolveRestoredProjectId(initialDraft?.projectId));
  const [title, setTitle] = useState(() => initialDraft?.title ?? '');
  const [selectedSub, setSelectedSub] = useState<string>('default');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState<string | null>(null);
  const [effortOptionId, setEffortOptionId] = useState<string | null>(null);
  const [useWorktree, setUseWorktree] = useState(() => initialDraft?.useWorktree ?? false);
  const [worktreeRef, setWorktreeRef] = useState(() => initialDraft?.worktreeRef ?? 'main');
  const [branchName, setBranchName] = useState(() => initialDraft?.branchName ?? '');
  const [message, setMessage] = useState(() => initialDraft?.message ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const [chunkReloadBlocked, setChunkReloadBlocked] = useState(false);
  const [uncertainLaunch, setUncertainLaunch] = useState<{
    clientRequestId: string;
    detail: string;
    duplicateConflict: boolean;
  } | null>(() => initialDraft?.uncertainLaunch ?? null);
  const promptRef = useRef<HTMLTextAreaElement>(null);

  const mountedRef = useRef(true);
  const openSessionRef = useRef(0);
  const attemptClientRequestIdRef = useRef<string | null>(
    initialDraft?.uncertainLaunch?.clientRequestId ?? null
  );
  const messageRef = useRef(message);
  messageRef.current = message;
  const hasUnsentWorkRef = useRef(false);
  hasUnsentWorkRef.current =
    open && (message.trim().length > 0 || title.trim().length > 0 || uncertainLaunch !== null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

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
    };
  }, [open]);

  // Persist unsent modal prompt so even a manual/unexpected reload preserves it; clear when empty.
  useEffect(() => {
    if (!open) return;
    writeNewWorkstreamDraft({
      projectId,
      title,
      message,
      useWorktree,
      worktreeRef,
      branchName,
      uncertainLaunch,
    });
  }, [open, projectId, title, message, useWorktree, worktreeRef, branchName, uncertainLaunch]);

  const handleClose = useCallback(() => {
    hasUnsentWorkRef.current = false;
    clearNewWorkstreamDraft();
    setChunkReloadBlocked(false);
    onClose();
  }, [onClose]);

  const clearUncertainAttempt = () => {
    if (uncertainLaunch) setUncertainLaunch(null);
    attemptClientRequestIdRef.current = null;
  };

  const voice = useVoiceRecorder((transcript) => {
    clearUncertainAttempt();
    hasUnsentWorkRef.current = true;
    setMessage((prev) => (prev ? `${prev} ${transcript}` : transcript));
    toast.success('Voice transcribed locally', { description: transcript.slice(0, 90) });
    setTimeout(() => promptRef.current?.focus(), 30);
  });

  const wasOpenRef = useRef(false);
  const voiceStopRef = useRef(voice.stop);
  voiceStopRef.current = voice.stop;

  // Reset form ONLY when modal transitions closed -> open so SSE refreshes never wipe a draft prompt.
  // Restore any persisted prompt left behind by an unexpected page reload while the modal was open.
  // Increment openSessionRef on every open/close transition so late responses from an earlier modal
  // session can never close a reopened modal or wipe a newly typed prompt.
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      openSessionRef.current += 1;
      const saved = readNewWorkstreamDraft();
      attemptClientRequestIdRef.current = saved?.uncertainLaunch?.clientRequestId ?? null;
      setProjectId(resolveRestoredProjectId(saved?.projectId));
      setTitle(saved?.title ?? '');
      setSelectedSub('default');
      setModel('');
      setEffort(null);
      setEffortOptionId(null);
      setUseWorktree(saved?.useWorktree ?? false);
      setWorktreeRef(saved?.worktreeRef ?? 'main');
      setBranchName(saved?.branchName ?? '');
      setMessage(saved?.message ?? '');
      setSubmitting(false);
      setRechecking(false);
      setChunkReloadBlocked(false);
      setUncertainLaunch(saved?.uncertainLaunch ?? null);
      setTimeout(() => promptRef.current?.focus(), 40);
    } else if (!open && wasOpenRef.current) {
      openSessionRef.current += 1;
      attemptClientRequestIdRef.current = null;
      hasUnsentWorkRef.current = false;
      clearNewWorkstreamDraft();
      setSubmitting(false);
      setRechecking(false);
      setChunkReloadBlocked(false);
      setUncertainLaunch(null);
      voiceStopRef.current();
    }
    wasOpenRef.current = open;
  }, [open, resolveRestoredProjectId]);

  // If projects finish syncing while modal is open and no project was selected yet, pre-fill default
  useEffect(() => {
    if (open && !projectId && defaultProjectId) {
      setProjectId(defaultProjectId);
    }
  }, [open, projectId, defaultProjectId]);

  // Immediately clear or replace retired models/providers from in-memory launcher state on catalog update.
  useEffect(() => {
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
  }, [providerCatalog, selectedSub, model, effort, effortOptionId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, handleClose]);

  const hasValidFields =
    Boolean(projectId) &&
    message.trim().length > 0 &&
    (selectedSub === 'default' || model.trim().length > 0) &&
    (!useWorktree || worktreeRef.trim().length > 0);

  const canSubmit = !submitting && !uncertainLaunch && hasValidFields;

  const executeLaunch = async (
    reuseClientRequestId?: string,
    opts?: { confirmNotDelivered?: boolean }
  ) => {
    if (submitting || !hasValidFields) return;
    const launchSession = openSessionRef.current;
    const trimmedMessage = message.trim();
    const trimmedTitle = title.trim();
    const clientRequestId =
      reuseClientRequestId ??
      attemptClientRequestIdRef.current ??
      createWorkstreamClientRequestId();
    attemptClientRequestIdRef.current = clientRequestId;
    const isExplicitPostCheckRetry = Boolean(reuseClientRequestId && opts?.confirmNotDelivered);
    setSubmitting(true);
    try {
      const res = await pr11Api.startThreadWithEffort(
        buildWorkstreamLaunchPayload({
          projectId,
          message: trimmedMessage,
          title: trimmedTitle,
          selectedSub,
          model,
          effort,
          effortOptionId,
          useWorktree,
          worktreeRef,
          branchName,
          clientRequestId,
          confirmNotDelivered: isExplicitPostCheckRetry,
        })
      );
      if (isValidDashboardSnapshot(res.snapshot)) {
        onSnapshot(res.snapshot);
      } else {
        void api.getSnapshot().then(onSnapshot).catch(() => undefined);
      }
      toast.success('Workstream launched in T3', {
        description: trimmedTitle || trimmedMessage.slice(0, 80),
      });
      const outcome = shouldApplyWorkstreamModalOutcome({
        mounted: mountedRef.current,
        currentSession: openSessionRef.current,
        launchSession,
        currentPrompt: messageRef.current,
        launchedPrompt: trimmedMessage,
      });
      if (outcome.updateModalState) {
        attemptClientRequestIdRef.current = null;
        setUncertainLaunch(null);
        setSubmitting(false);
        if (outcome.closeModal) {
          handleClose();
          onStarted?.();
        }
      }
    } catch (err) {
      const classified = classifyWorkstreamLaunchError(err);
      if (classified.uncertain) {
        toast.warning('Workstream launch could not be confirmed', {
          description: classified.duplicateConflict
            ? classified.message
            : 'Your prompt was kept. Recheck Workstreams before retrying to avoid starting a duplicate.',
        });
      } else {
        toast.error('Could not start workstream', {
          description: classified.message,
        });
      }
      if (mountedRef.current && openSessionRef.current === launchSession) {
        setSubmitting(false);
        if (classified.uncertain) {
          setUncertainLaunch({
            clientRequestId,
            detail: classified.message,
            duplicateConflict: classified.duplicateConflict,
          });
        } else {
          attemptClientRequestIdRef.current = null;
          setUncertainLaunch(null);
        }
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    await executeLaunch();
  };

  const handleRecheckWorkstreams = async () => {
    if (rechecking) return;
    const launchSession = openSessionRef.current;
    setRechecking(true);
    try {
      const next = await api.syncNow().catch(() => api.getSnapshot());
      if (isValidDashboardSnapshot(next)) {
        onSnapshot(next);
      }
      toast.info('Workstreams refreshed', {
        description: 'Check the Workstreams list to verify whether the thread started before retrying.',
      });
    } catch (err) {
      toast.error('Could not refresh workstreams', {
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
          onClick={handleClose}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-[2px]"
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
            className="w-full max-w-xl overflow-visible rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface)] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--hairline)] px-5 py-4">
              <div className="flex items-center gap-2">
                <Plus className="size-4 text-[var(--brand)]" />
                <h2 className="font-display text-xl text-[var(--ink)]">Start new workstream</h2>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={handleClose}
                className="rounded-lg p-1.5 text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)]"
              >
                <X className="size-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 p-5">
              {projects.length === 0 ? (
                <div className="rounded-lg border border-[var(--warn)]/30 bg-[var(--warn-soft)] px-3.5 py-2.5 text-xs text-[var(--warn)]">
                  No active T3 projects synced yet. Trigger a sync once T3 history is available.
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
                        disabled={submitting}
                        onChange={(e) => {
                          clearUncertainAttempt();
                          setProjectId(e.target.value);
                        }}
                        className="h-9 w-full rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2.5 text-xs text-[var(--ink)] focus:border-[var(--brand)] focus:outline-none disabled:opacity-60"
                      >
                        {!projectId && (
                          <option value="">
                            {workspaceFilter !== 'all'
                              ? `Select a project (none in ${wsLabelMap.get(workspaceFilter) ?? workspaceFilter})`
                              : 'Select a T3 project...'}
                          </option>
                        )}
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.title} ({wsLabelMap.get(p.workspace) ?? p.workspace})
                          </option>
                        ))}
                      </select>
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
                        disabled={submitting}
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
                        onChange={(e) => {
                          clearUncertainAttempt();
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
                      <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-[var(--hairline)] bg-[var(--surface-subtle)] px-3 text-xs text-[var(--ink)]">
                        <input
                          type="checkbox"
                          checked={useWorktree}
                          disabled={submitting}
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
                          onChange={(e) => {
                            clearUncertainAttempt();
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
                          onChange={(e) => {
                            clearUncertainAttempt();
                            setBranchName(e.target.value);
                          }}
                          placeholder="feat/my-task"
                          className="h-8 w-full rounded-md border border-[var(--hairline-strong)] bg-[var(--surface)] px-2.5 font-mono text-xs text-[var(--ink)] focus:border-[var(--brand)] focus:outline-none disabled:opacity-60"
                        />
                      </div>
                    </div>
                  )}

                  <div>
                    <div className="mb-1 flex items-center justify-between">
                      <label
                        htmlFor="nw-message"
                        className="text-xs font-medium text-[var(--ink-secondary)]"
                      >
                        Opening brief
                      </label>
                      {snapshot.voiceStatus.available && (
                        <button
                          type="button"
                          onClick={() => (voice.recording ? voice.stop() : void voice.start())}
                          disabled={voice.transcribing || submitting}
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
                    <textarea
                      id="nw-message"
                      ref={promptRef}
                      rows={5}
                      value={message}
                      disabled={submitting}
                      onChange={(e) => {
                        clearUncertainAttempt();
                        const nextMessage = e.target.value;
                        messageRef.current = nextMessage;
                        hasUnsentWorkRef.current =
                          nextMessage.trim().length > 0 || title.trim().length > 0;
                        setMessage(nextMessage);
                      }}
                      placeholder="Describe the goal, constraints, or first task for this agent..."
                      className="w-full resize-y rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] p-3 text-sm leading-relaxed text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:border-[var(--brand)] focus:outline-none disabled:opacity-60"
                    />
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
                            Launch outcome is uncertain. Check Workstreams before launching again to
                            avoid starting a duplicate.
                          </p>
                          <p className="opacity-85">{uncertainLaunch.detail}</p>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 pl-6">
                        <button
                          type="button"
                          disabled={rechecking || submitting}
                          onClick={() => void handleRecheckWorkstreams()}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-current/25 bg-[var(--surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
                        >
                          <RefreshCw
                            className={`size-3 ${rechecking ? 'motion-safe:animate-spin' : ''}`}
                            aria-hidden
                          />
                          {rechecking ? 'Rechecking...' : 'Recheck workstreams'}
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
                      </div>
                    </div>
                  )}
                </>
              )}

              <div className="flex items-center justify-end gap-2 border-t border-[var(--hairline)] pt-3">
                <button
                  type="button"
                  onClick={handleClose}
                  className="rounded-lg border border-[var(--hairline)] px-3.5 py-2 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  Cancel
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
