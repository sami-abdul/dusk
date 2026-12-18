import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { GitBranch, Loader2, Mic, MicOff, Plus, Send, X } from 'lucide-react';
import { toast } from '@/components/liquid-glass/glass-toast';
import { useVoiceRecorder } from '@/hooks/useVoiceRecorder';
import { api } from '@/lib/api';
import { spring } from '@/lib/springs';
import type { DashboardSnapshot } from '@/lib/types';

const MODEL_PRESETS_BY_PROVIDER: Record<string, string[]> = {
  claude: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
  codex: ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.2-astra'],
  antigravity: ['gemini-4-neon'],
};

function inferProviderFamily(providerId: string): string {
  const low = providerId.toLowerCase();
  if (low.startsWith('claude')) return 'claude';
  if (low.startsWith('codex')) return 'codex';
  if (low.startsWith('antigravity')) return 'antigravity';
  return 'other';
}

export function NewWorkstreamModal({
  open,
  onClose,
  snapshot,
  workspaceFilter,
  onSnapshot,
  onStarted,
}: {
  open: boolean;
  onClose: () => void;
  snapshot: DashboardSnapshot;
  workspaceFilter: string;
  onSnapshot: (snap: DashboardSnapshot) => void;
  onStarted?: () => void;
}) {
  const projects = snapshot.projects ?? [];
  const wsLabelMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const w of snapshot.workspaces) m.set(w.id, w.label);
    return m;
  }, [snapshot.workspaces]);

  const sortedSubs = useMemo(() => {
    return snapshot.subscriptions.slice().sort((a, b) => {
      if (a.canServe !== b.canServe) return a.canServe ? -1 : 1;
      const ao = a.routingOrder ?? 99;
      const bo = b.routingOrder ?? 99;
      if (ao !== bo) return ao - bo;
      return (a.sevenDayPct ?? 0) - (b.sevenDayPct ?? 0);
    });
  }, [snapshot.subscriptions]);

  const defaultProjectId = useMemo(() => {
    if (projects.length === 0) return '';
    if (workspaceFilter !== 'all') {
      const wsMatch = projects.find((p) => p.workspace === workspaceFilter);
      if (wsMatch) return wsMatch.id;
    }
    const nonEmpty = projects.find((p) => p.title.toLowerCase() !== 'no project');
    return nonEmpty?.id ?? projects[0].id;
  }, [projects, workspaceFilter]);

  const [projectId, setProjectId] = useState(defaultProjectId);
  const [title, setTitle] = useState('');
  const [selectedSub, setSelectedSub] = useState<string>('default');
  const [model, setModel] = useState('');
  const [useWorktree, setUseWorktree] = useState(false);
  const [worktreeRef, setWorktreeRef] = useState('main');
  const [branchName, setBranchName] = useState('');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const promptRef = useRef<HTMLTextAreaElement>(null);

  const voice = useVoiceRecorder((transcript) => {
    setMessage((prev) => (prev ? `${prev} ${transcript}` : transcript));
    toast.success('Voice transcribed locally', { description: transcript.slice(0, 90) });
    setTimeout(() => promptRef.current?.focus(), 30);
  });

  const wasOpenRef = useRef(false);
  const voiceStopRef = useRef(voice.stop);
  voiceStopRef.current = voice.stop;

  // Reset form ONLY when modal transitions closed -> open so SSE refreshes never wipe a draft prompt
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setProjectId(defaultProjectId);
      setTitle('');
      setSelectedSub('default');
      setModel('');
      setUseWorktree(false);
      setWorktreeRef('main');
      setBranchName('');
      setMessage('');
      setTimeout(() => promptRef.current?.focus(), 40);
    } else if (!open && wasOpenRef.current) {
      voiceStopRef.current();
    }
    wasOpenRef.current = open;
  }, [open, defaultProjectId]);

  // If projects finish syncing while modal is open and no project was selected yet, pre-fill default
  useEffect(() => {
    if (open && !projectId && defaultProjectId) {
      setProjectId(defaultProjectId);
    }
  }, [open, projectId, defaultProjectId]);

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

  const selectedSubObj = useMemo(
    () => sortedSubs.find((s) => s.providerId === selectedSub) ?? null,
    [sortedSubs, selectedSub]
  );

  const modelPresets = useMemo(() => {
    if (!selectedSubObj) return [];
    const family = inferProviderFamily(selectedSubObj.provider || selectedSubObj.providerId);
    return MODEL_PRESETS_BY_PROVIDER[family] ?? [];
  }, [selectedSubObj]);

  const handleSelectSub = (nextVal: string) => {
    setSelectedSub(nextVal);
    if (nextVal === 'default') {
      setModel('');
      return;
    }
    const sub = sortedSubs.find((s) => s.providerId === nextVal);
    const family = inferProviderFamily(sub?.provider || nextVal);
    const presets = MODEL_PRESETS_BY_PROVIDER[family] ?? [];
    setModel(presets[0] ?? '');
  };

  const canSubmit =
    !submitting &&
    Boolean(projectId) &&
    message.trim().length > 0 &&
    (selectedSub === 'default' || model.trim().length > 0) &&
    (!useWorktree || worktreeRef.trim().length > 0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      const res = await api.startThread({
        projectId,
        message: message.trim(),
        title: title.trim() || undefined,
        provider: selectedSub !== 'default' ? selectedSub : undefined,
        model: selectedSub !== 'default' ? model.trim() : undefined,
        worktree: useWorktree ? worktreeRef.trim() : undefined,
        branch: useWorktree && branchName.trim() ? branchName.trim() : undefined,
      });
      onSnapshot(res.snapshot);
      toast.success('Workstream launched in T3', {
        description: title.trim() || message.trim().slice(0, 80),
      });
      onClose();
      onStarted?.();
    } catch (err) {
      toast.error('Could not start workstream', {
        description: (err as Error).message,
      });
    } finally {
      setSubmitting(false);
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
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-[2px]"
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Start new workstream"
            initial={{ opacity: 0, scale: 0.98, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, y: 4, transition: spring.fast.exit }}
            transition={spring.moderate}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface)] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--hairline)] px-5 py-4">
              <div className="flex items-center gap-2">
                <Plus className="size-4 text-[var(--accent)]" />
                <h2 className="font-editorial text-xl text-[var(--ink)]">Start new workstream</h2>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={onClose}
                className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)]"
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
                        onChange={(e) => setProjectId(e.target.value)}
                        className="h-9 w-full rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2.5 text-xs text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                      >
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.title} ({wsLabelMap.get(p.workspace) ?? p.workspace})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label
                        htmlFor="nw-sub"
                        className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]"
                      >
                        Subscription slot
                      </label>
                      <select
                        id="nw-sub"
                        value={selectedSub}
                        onChange={(e) => handleSelectSub(e.target.value)}
                        className="h-9 w-full rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2.5 text-xs text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                      >
                        <option value="default">Project default</option>
                        {sortedSubs.map((s) => (
                          <option key={s.id} value={s.providerId}>
                            {s.name} ({s.provider}) -{' '}
                            {s.canServe ? `${s.sevenDayPct ?? '?'}% wk` : s.state.replace('_', ' ')}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {selectedSub !== 'default' && (
                    <div>
                      <label
                        htmlFor="nw-model"
                        className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]"
                      >
                        Model
                      </label>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {modelPresets.map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => setModel(preset)}
                            className={`rounded-md px-2 py-1 font-mono text-[11px] transition-colors ${
                              model === preset
                                ? 'bg-[var(--ink)] text-[var(--surface)]'
                                : 'border border-[var(--hairline)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                            }`}
                          >
                            {preset}
                          </button>
                        ))}
                        <input
                          id="nw-model"
                          type="text"
                          value={model}
                          onChange={(e) => setModel(e.target.value)}
                          placeholder="Model identifier"
                          className="h-8 min-w-[160px] flex-1 rounded-md border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2.5 font-mono text-xs text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                        />
                      </div>
                    </div>
                  )}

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
                        onChange={(e) => setTitle(e.target.value)}
                        placeholder="Auto-generated if left blank"
                        className="h-9 w-full rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-3 text-xs text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>

                    <div className="flex items-end">
                      <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-[var(--hairline)] bg-[var(--surface-subtle)] px-3 text-xs text-[var(--ink)]">
                        <input
                          type="checkbox"
                          checked={useWorktree}
                          onChange={(e) => setUseWorktree(e.target.checked)}
                          className="rounded border-[var(--hairline-strong)]"
                        />
                        <GitBranch className="size-3.5 text-[var(--ink-muted)]" />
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
                          onChange={(e) => setWorktreeRef(e.target.value)}
                          placeholder="main"
                          className="h-8 w-full rounded-md border border-[var(--hairline-strong)] bg-[var(--surface)] px-2.5 font-mono text-xs text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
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
                          onChange={(e) => setBranchName(e.target.value)}
                          placeholder="feat/my-task"
                          className="h-8 w-full rounded-md border border-[var(--hairline-strong)] bg-[var(--surface)] px-2.5 font-mono text-xs text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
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
                          disabled={voice.transcribing}
                          className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                            voice.recording
                              ? 'bg-[var(--danger)] text-white'
                              : 'border border-[var(--hairline)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                          }`}
                        >
                          {voice.transcribing ? (
                            <Loader2 className="size-3 animate-spin" />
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
                      onChange={(e) => setMessage(e.target.value)}
                      placeholder="Describe the goal, constraints, or first task for this agent..."
                      className="w-full resize-y rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] p-3 text-sm leading-relaxed text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:outline-none"
                    />
                    {voice.error && (
                      <p className="mt-1 text-xs text-[var(--danger)]">{voice.error}</p>
                    )}
                  </div>
                </>
              )}

              <div className="flex items-center justify-end gap-2 border-t border-[var(--hairline)] pt-3">
                <button
                  type="button"
                  onClick={onClose}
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
                    <Loader2 className="size-3.5 animate-spin" />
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
