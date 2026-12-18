import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  AlertTriangle,
  Check,
  CheckCheck,
  Clock,
  Copy,
  ExternalLink,
  EyeOff,
  GitPullRequest,
  KeyRound,
  Layers,
  Loader2,
  Mail,
  MessageSquareText,
  Mic,
  MicOff,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { PriorityPill } from '@/components/FluidLabel';
import { GlassActionButton } from '@/components/liquid-glass/glass-action-button';
import {
  GlassButtonGroup,
  GlassButtonGroupItem,
  GlassButtonGroupSeparator,
} from '@/components/liquid-glass/glass-button-group';
import { GlassSlideToConfirm } from '@/components/liquid-glass/glass-slide-to-confirm';
import { toast } from '@/components/liquid-glass/glass-toast';
import { InlineMarkdown, MarkdownText } from '@/components/MarkdownText';
import { useFluidHover, useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import { useVoiceRecorder } from '@/hooks/useVoiceRecorder';
import {
  api,
  type CardStateSnapshot,
  formatPktTime,
  tomorrowMorningPktIso,
  tomorrowPktDate,
} from '@/lib/api';
import { spring } from '@/lib/springs';
import type {
  CardStatus,
  DashboardSnapshot,
  InboxCard,
  Priority,
  ThreadMessageItem,
  TrackerItem,
} from '@/lib/types';
import {
  formatDueChip,
  formatElapsedShort,
  getUrgencyLevel,
  getUrgencyStyle,
  groupOpenCards,
  sortOpenCards,
} from '@/lib/urgency';

type QueueStatusTab = 'open' | 'later' | 'closed';

interface InboxViewProps {
  snapshot: DashboardSnapshot;
  workspaceFilter: string;
  selectedCardId: string | null;
  jumpRequest: { cardId: string; nonce: number } | null;
  onJumpHandled?: () => void;
  paletteOpen: boolean;
  onSelectCard: (id: string | null) => void;
  onSnapshot: (snap: DashboardSnapshot) => void;
  onOpenHealth: () => void;
  onBusyChange?: (busy: boolean) => void;
}

const KIND_META: Record<
  InboxCard['kind'],
  { label: string; icon: typeof Sparkles }
> = {
  decision: { label: 'Decision', icon: Sparkles },
  outbound_draft: { label: 'Client Draft', icon: Mail },
  auth_grant: { label: 'Auth / Grant', icon: KeyRound },
  pr_review: { label: 'PR Review', icon: GitPullRequest },
  connector_alert: { label: 'Connector Alert', icon: ShieldAlert },
  tracker_triage: { label: 'Tracker Triage', icon: Layers },
  failed_run: { label: 'Failed Run', icon: AlertTriangle },
};

function CardRow({
  card,
  index,
  selected,
  selectMode,
  checked,
  showWorkspace,
  registerItem,
  onSelect,
  workspaceLabel,
}: {
  card: InboxCard;
  index: number;
  selected: boolean;
  selectMode: boolean;
  checked: boolean;
  showWorkspace: boolean;
  registerItem: (index: number, el: HTMLElement | null) => void;
  onSelect: () => void;
  workspaceLabel: string;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useRegisterFluidHoverItem(registerItem, index, ref);
  const Icon = KIND_META[card.kind].icon;
  const urgencyLevel = getUrgencyLevel(card);
  const urgency = getUrgencyStyle(urgencyLevel);
  const dueChip = formatDueChip(card);
  const elapsed = formatElapsedShort(card.askCreatedAt);

  return (
    <motion.button
      ref={ref}
      layout="position"
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, x: 24, transition: spring.fast.exit }}
      transition={spring.moderate}
      type="button"
      onClick={onSelect}
      aria-pressed={selectMode ? checked : undefined}
      data-urgency={urgencyLevel}
      className={`relative flex w-full flex-col gap-1.5 rounded-xl py-3 pr-3.5 pl-4 text-left transition-colors ${
        selectMode && checked
          ? 'z-10 bg-[var(--accent-soft)]/75 shadow-[inset_0_0_0_1px_var(--accent)]'
          : selected
            ? 'z-10'
            : ''
      }`}
    >
      {/* Gliding selection plate */}
      {selected && !(selectMode && checked) && (
        <motion.span
          layoutId="queue-selected"
          transition={spring.moderate}
          className="pointer-events-none absolute inset-0 rounded-xl bg-[var(--surface)] shadow-[inset_0_0_0_1px_var(--hairline-strong),0_4px_14px_-6px_rgba(0,0,0,0.35)]"
        />
      )}

      {/* Floating 3x24px urgency capsule inset 5px from edge (not a border stripe) */}
      {urgency.capsuleColor && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-3.5 left-[5px] z-10 h-6 w-[3px] rounded-full"
          style={{
            backgroundColor: urgency.capsuleColor,
            opacity: urgency.capsuleOpacity,
          }}
        />
      )}

      <div className="relative z-10 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {selectMode ? (
            <span
              aria-hidden="true"
              className={`flex size-4 shrink-0 items-center justify-center rounded border transition-colors ${
                checked
                  ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                  : 'border-[var(--hairline-strong)] bg-[var(--surface)]'
              }`}
            >
              {checked && <Check className="size-3" />}
            </span>
          ) : (
            <span className="relative flex size-3.5 shrink-0 items-center justify-center">
              {urgency.pulse && (
                <span
                  className="ci-urgent-ring absolute inset-0 rounded-full"
                  style={{ backgroundColor: urgency.dotColor }}
                />
              )}
              <span
                className={`relative rounded-full ${urgency.dotSizeClass}`}
                style={{
                  backgroundColor: urgency.dotColor,
                  boxShadow: urgency.dotGlow ?? undefined,
                }}
              />
            </span>
          )}
          <Icon className="size-3.5 shrink-0" style={{ color: urgency.iconColor }} />
          <span className="truncate text-xs font-medium text-[var(--ink-secondary)]">
            {card.sender ?? card.threadTitle ?? KIND_META[card.kind].label}
          </span>
        </div>
        <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--ink-muted)]">
          {elapsed}
        </span>
      </div>

      <div
        className="relative z-10 line-clamp-2 text-[13.5px] leading-[19px] text-[var(--ink)] transition-[color,font-variation-settings] duration-100"
        style={{
          fontVariationSettings: selected ? "'wght' 580, 'opsz' 18" : "'wght' 420, 'opsz' 14",
        }}
      >
        <InlineMarkdown
          plainLinks
          text={
            card.kind === 'connector_alert' || card.kind === 'tracker_triage'
              ? card.title
              : card.summary
          }
        />
      </div>

      {(urgency.showPill || dueChip || showWorkspace || card.items.length > 1) && (
        <div className="relative z-10 mt-0.5 flex flex-wrap items-center gap-1.5">
          {urgency.showPill && (
            <span className="inline-flex items-center rounded-full bg-[var(--u-urgent-soft)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--u-urgent-ink)]">
              Urgent
            </span>
          )}
          {dueChip && (
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10.5px] font-medium tabular-nums ${
                dueChip.tone === 'overdue'
                  ? 'bg-[var(--u-urgent-soft)] text-[var(--u-urgent-ink)]'
                  : dueChip.tone === 'soon'
                    ? 'bg-[var(--u-high-soft)] text-[var(--u-high-ink)]'
                    : 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)]'
              }`}
            >
              <Clock className="size-2.5" />
              {dueChip.label}
            </span>
          )}
          {card.items.length > 1 && (
            <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[10.5px] font-medium text-[var(--accent-ink)]">
              {card.items.length} decisions
            </span>
          )}
          {showWorkspace && (
            <span className="rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 text-[10.5px] text-[var(--ink-muted)]">
              {workspaceLabel}
            </span>
          )}
        </div>
      )}
    </motion.button>
  );
}

export function InboxView({
  snapshot,
  workspaceFilter,
  selectedCardId,
  jumpRequest,
  onJumpHandled,
  paletteOpen,
  onSelectCard,
  onSnapshot,
  onOpenHealth,
  onBusyChange,
}: InboxViewProps) {
  const [statusTab, setStatusTab] = useState<QueueStatusTab>('open');
  const [queueQuery, setQueueQuery] = useState('');
  const [threadFilter, setThreadFilter] = useState<{ threadId: string; title: string } | null>(
    null
  );
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [replyOpen, setReplyOpen] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [replySending, setReplySending] = useState(false);
  const [hideModalOpen, setHideModalOpen] = useState(false);
  const [hideReason, setHideReason] = useState('');
  const [hideKeyword, setHideKeyword] = useState('');
  const [priorityMenuOpen, setPriorityMenuOpen] = useState(false);
  const [snoozeMenuOpen, setSnoozeMenuOpen] = useState(false);
  const [showFullBody, setShowFullBody] = useState(false);
  const [copiedDraft, setCopiedDraft] = useState(false);
  const [editableDraft, setEditableDraft] = useState('');
  const [contextTab, setContextTab] = useState<'message' | 'timeline'>('message');
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [timelineError, setTimelineError] = useState<string | null>(null);
  const [timelineMessages, setTimelineMessages] = useState<ThreadMessageItem[]>([]);
  const timelineCacheRef = useRef<Map<string, ThreadMessageItem[]>>(new Map());
  const timelineRequestIdRef = useRef(0);
  const activeThreadIdRef = useRef<string | null>(null);
  const replyInputRef = useRef<HTMLTextAreaElement>(null);
  const spaceHeldRef = useRef(false);

  const wsLabelMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const w of snapshot.workspaces) m.set(w.id, w.label);
    return m;
  }, [snapshot.workspaces]);

  const statusScopedCards = useMemo(() => {
    const matches = snapshot.cards.filter((c) => {
      if (workspaceFilter !== 'all' && c.workspace !== workspaceFilter) return false;
      if (statusTab === 'open') return c.status === 'open';
      if (statusTab === 'later') return c.status === 'snoozed';
      return c.status === 'done' || c.status === 'hidden';
    });
    return statusTab === 'open' ? sortOpenCards(matches) : matches;
  }, [snapshot.cards, statusTab, workspaceFilter]);

  const threadCardCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of statusScopedCards) {
      if (!c.threadId) continue;
      counts.set(c.threadId, (counts.get(c.threadId) ?? 0) + 1);
    }
    return counts;
  }, [statusScopedCards]);

  const filteredCards = useMemo(() => {
    const q = queueQuery.trim().toLowerCase();
    return statusScopedCards.filter((c) => {
      if (threadFilter && c.threadId !== threadFilter.threadId) return false;
      if (q) {
        const hay = `${c.title} ${c.summary} ${c.sender ?? ''} ${c.threadTitle ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [statusScopedCards, threadFilter, queueQuery]);

  const openSections = useMemo(
    () => (statusTab === 'open' ? groupOpenCards(filteredCards) : null),
    [statusTab, filteredCards]
  );

  // Clear batch selection and thread filter when switching workspace or status tab
  useEffect(() => {
    setSelectMode(false);
    setSelectedIds(new Set());
    setThreadFilter(null);
  }, [statusTab, workspaceFilter]);

  const selectedVisibleIds = useMemo(
    () => filteredCards.filter((c) => selectedIds.has(c.id)).map((c) => c.id),
    [filteredCards, selectedIds]
  );

  const toggleSelectId = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleBatchStatus = useCallback(
    async (
      targetStatus: CardStatus,
      opts?: { snoozedUntil?: string | null; label?: string }
    ) => {
      if (batchBusy || selectedVisibleIds.length === 0) return;
      setBatchBusy(true);
      const CHUNK_SIZE = 200;
      const allPreviousStates: CardStateSnapshot[] = [];
      let totalUpdated = 0;
      let latestSnap: DashboardSnapshot | null = null;
      let chunkError: Error | null = null;

      try {
        for (let i = 0; i < selectedVisibleIds.length; i += CHUNK_SIZE) {
          const chunk = selectedVisibleIds.slice(i, i + CHUNK_SIZE);
          try {
            const res = await api.batchSetCardStatus(chunk, targetStatus, {
              snoozedUntil: opts?.snoozedUntil ?? null,
              note: `batch_${targetStatus}_in_inbox`,
            });
            totalUpdated += res.updatedCount;
            allPreviousStates.push(...res.previousStates);
            latestSnap = res.snapshot;
          } catch (err) {
            chunkError = err as Error;
            break;
          }
        }

        if (latestSnap) {
          onSnapshot(latestSnap);
        }

        const undoAction =
          allPreviousStates.length > 0
            ? {
                label: 'Undo',
                onAction: async () => {
                  try {
                    let restoredTotal = 0;
                    let skippedTotal = 0;
                    let undoSnap: DashboardSnapshot | null = null;
                    for (let i = 0; i < allPreviousStates.length; i += CHUNK_SIZE) {
                      const slice = allPreviousStates.slice(i, i + CHUNK_SIZE);
                      const restored = await api.batchRestoreCardStates(slice);
                      restoredTotal += restored.restoredCount;
                      skippedTotal += restored.skippedCount;
                      undoSnap = restored.snapshot;
                    }
                    if (undoSnap) onSnapshot(undoSnap);
                    if (restoredTotal > 0) {
                      toast.success(
                        `Restored ${restoredTotal} card${restoredTotal === 1 ? '' : 's'}`,
                        {
                          description:
                            skippedTotal > 0
                              ? `${skippedTotal} skipped because they changed after the batch`
                              : undefined,
                        }
                      );
                    } else {
                      toast('Nothing to undo', {
                        description: 'Selected cards already changed after the batch action.',
                      });
                    }
                  } catch (err) {
                    toast.error('Batch undo failed', { description: (err as Error).message });
                  }
                },
              }
            : undefined;

        if (totalUpdated > 0) {
          setSelectMode(false);
          setSelectedIds(new Set());
          const actionLabel =
            opts?.label ??
            (targetStatus === 'done'
              ? 'Marked done'
              : targetStatus === 'snoozed'
                ? 'Snoozed'
                : targetStatus === 'hidden'
                  ? 'Hidden'
                  : 'Reopened');
          if (chunkError) {
            toast.warning(
              `${actionLabel} ${totalUpdated} of ${selectedVisibleIds.length} cards`,
              {
                description: chunkError.message,
                action: undoAction,
              }
            );
          } else {
            toast.success(
              `${actionLabel} ${totalUpdated} card${totalUpdated === 1 ? '' : 's'}`,
              {
                description:
                  targetStatus === 'snoozed' && opts?.snoozedUntil
                    ? `Returns ${formatPktTime(opts.snoozedUntil)}`
                    : undefined,
                action: undoAction,
              }
            );
          }
        } else if (chunkError) {
          toast.error('Batch action failed', { description: chunkError.message });
        }
      } finally {
        setBatchBusy(false);
      }
    },
    [batchBusy, selectedVisibleIds, onSnapshot]
  );

  // Switch status tab ONLY on explicit external card jumps (URL deep-link, push click, CommandPalette, Workstreams)
  const handledJumpNonceRef = useRef<number | null>(null);
  const pendingJumpCardIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!jumpRequest || handledJumpNonceRef.current === jumpRequest.nonce) return;
    handledJumpNonceRef.current = jumpRequest.nonce;
    const match = snapshot.cards.find((c) => c.id === jumpRequest.cardId);
    if (!match) {
      onJumpHandled?.();
      return;
    }
    const targetTab: QueueStatusTab =
      match.status === 'open' ? 'open' : match.status === 'snoozed' ? 'later' : 'closed';
    const alreadyVisible =
      targetTab === statusTab &&
      !queueQuery &&
      !threadFilter &&
      filteredCards.some((c) => c.id === match.id);
    pendingJumpCardIdRef.current = alreadyVisible ? null : match.id;
    setStatusTab(targetTab);
    setQueueQuery('');
    setThreadFilter(null);
    setSelectMode(false);
    setSelectedIds(new Set());
    setMobileDetailOpen(true);
    onSelectCard(match.id);
    onJumpHandled?.();
  }, [jumpRequest, snapshot.cards, statusTab, queueQuery, threadFilter, filteredCards, onSelectCard, onJumpHandled]);

  const activeCard = useMemo(() => {
    if (filteredCards.length === 0) return null;
    if (pendingJumpCardIdRef.current) {
      const pendingMatch = filteredCards.find((c) => c.id === pendingJumpCardIdRef.current);
      if (pendingMatch) return pendingMatch;
    }
    return filteredCards.find((c) => c.id === selectedCardId) ?? filteredCards[0];
  }, [filteredCards, selectedCardId]);

  useEffect(() => {
    const pendingId = pendingJumpCardIdRef.current;
    if (pendingId) {
      if (filteredCards.some((c) => c.id === pendingId)) {
        pendingJumpCardIdRef.current = null;
        if (selectedCardId !== pendingId) {
          onSelectCard(pendingId);
        }
        return;
      }
      // Wait for the tab switch commit before falling back, unless the card was removed
      if (snapshot.cards.some((c) => c.id === pendingId)) {
        return;
      }
      pendingJumpCardIdRef.current = null;
    }
    if (activeCard && activeCard.id !== selectedCardId) {
      onSelectCard(activeCard.id);
    } else if (!activeCard && selectedCardId !== null) {
      onSelectCard(null);
    }
  }, [activeCard, filteredCards, selectedCardId, snapshot.cards, onSelectCard]);

  const originalDraftBody = useMemo(() => {
    if (!activeCard) return '';
    return typeof activeCard.metadata.draftBody === 'string'
      ? activeCard.metadata.draftBody.trim()
      : '';
  }, [activeCard]);

  // Keep ref in sync so async timeline responses never overwrite another thread's view
  activeThreadIdRef.current = activeCard?.threadId ?? null;

  // Reset inline UI when switching card
  useEffect(() => {
    timelineRequestIdRef.current += 1;
    setReplyOpen(false);
    setReplyText('');
    setHideModalOpen(false);
    setPriorityMenuOpen(false);
    setSnoozeMenuOpen(false);
    setShowFullBody(false);
    setCopiedDraft(false);
    setEditableDraft(originalDraftBody);
    setContextTab('message');
    setTimelineLoading(false);
    setTimelineError(null);
    setTimelineMessages([]);
  }, [activeCard?.id, originalDraftBody]);

  const loadTimeline = useCallback(async (threadId: string, force = false) => {
    const reqId = ++timelineRequestIdRef.current;
    if (!force && timelineCacheRef.current.has(threadId)) {
      if (activeThreadIdRef.current === threadId) {
        setTimelineMessages(timelineCacheRef.current.get(threadId)!);
        setTimelineLoading(false);
        setTimelineError(null);
      }
      return;
    }
    setTimelineMessages([]);
    setTimelineLoading(true);
    setTimelineError(null);
    try {
      const res = await api.getThreadMessages(threadId, 16);
      timelineCacheRef.current.set(threadId, res.messages);
      if (timelineRequestIdRef.current === reqId && activeThreadIdRef.current === threadId) {
        setTimelineMessages(res.messages);
      }
    } catch (err) {
      if (timelineRequestIdRef.current === reqId && activeThreadIdRef.current === threadId) {
        setTimelineError((err as Error).message);
      }
    } finally {
      if (timelineRequestIdRef.current === reqId && activeThreadIdRef.current === threadId) {
        setTimelineLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (contextTab === 'timeline' && activeCard?.threadId) {
      void loadTimeline(activeCard.threadId, false);
    }
  }, [contextTab, activeCard?.threadId, loadTimeline]);

  const quickReplyChips = useMemo(() => {
    if (!activeCard) return [];
    // Never offer "Proceed." / "Done" / "Go with defaults" on outbound_draft cards;
    // sending requires explicit human confirmation via GlassSlideToConfirm.
    if (activeCard.kind === 'outbound_draft') {
      return [
        { label: 'Hold for now', text: 'Hold on sending this for now.' },
        { label: 'Shorten draft', text: 'Please shorten this draft and keep it direct.' },
        { label: 'Rewrite warmer', text: 'Please rewrite this draft in a warmer tone.' },
      ];
    }
    const chips: { label: string; text: string }[] = [];
    const allItemsReversible =
      activeCard.kind !== 'auth_grant' &&
      activeCard.reversibleDefault &&
      Boolean(activeCard.recommendedDefault) &&
      activeCard.items.length > 0 &&
      activeCard.items.every((it) => it.reversible);
    if (allItemsReversible) {
      chips.push(
        activeCard.items.length === 1
          ? { label: 'Go with default', text: 'Go with your default.' }
          : { label: 'Go with all defaults', text: 'Go with the defaults.' }
      );
    }
    chips.push({ label: 'Proceed', text: 'Proceed.' });
    chips.push({ label: 'Hold for now', text: 'Hold on this for now.' });
    chips.push({ label: 'Done', text: 'Done on my side.' });
    if (activeCard.items.length > 1) {
      chips.push({
        label: `Numbered (${activeCard.items.length})`,
        text: activeCard.items.map((_, idx) => `${idx + 1}. `).join('\n'),
      });
    }
    return chips;
  }, [activeCard]);

  const voice = useVoiceRecorder((transcript) => {
    setReplyOpen(true);
    setReplyText((prev) => (prev ? `${prev} ${transcript}` : transcript));
    toast.success('Voice transcribed locally', { description: transcript.slice(0, 90) });
    setTimeout(() => replyInputRef.current?.focus(), 40);
  });

  // Signal App when an unsaved reply, edited draft, inline modal, or batch selection is active so 1-4 shortcuts do not unmount drafts
  const hasUnsavedInteraction =
    replyOpen ||
    hideModalOpen ||
    selectMode ||
    replyText.trim().length > 0 ||
    editableDraft !== originalDraftBody ||
    voice.recording;
  useEffect(() => {
    onBusyChange?.(hasUnsavedInteraction);
  }, [hasUnsavedInteraction, onBusyChange]);
  useEffect(() => {
    return () => onBusyChange?.(false);
  }, [onBusyChange]);

  // Keyboard shortcuts (rapid triage: J/K, R, E, P, X, Hold Space for voice)
  useEffect(() => {
    if (paletteOpen) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInteractive = Boolean(
        target?.closest(
          'button, a, select, input, textarea, [contenteditable="true"], [role="slider"], [role="tab"], [role="button"], [role="dialog"]'
        )
      );

      if (e.key === 'Escape') {
        setReplyOpen(false);
        setHideModalOpen(false);
        setPriorityMenuOpen(false);
        setSnoozeMenuOpen(false);
        setSelectMode(false);
        setSelectedIds(new Set());
        return;
      }

      if (inInteractive) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (selectMode) return;

      if (e.key === 'j' || e.key === 'ArrowDown') {
        e.preventDefault();
        if (!filteredCards.length) return;
        const idx = filteredCards.findIndex((c) => c.id === activeCard?.id);
        const next = filteredCards[(idx + 1) % filteredCards.length];
        onSelectCard(next.id);
      } else if (e.key === 'k' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!filteredCards.length) return;
        const idx = filteredCards.findIndex((c) => c.id === activeCard?.id);
        const prev = filteredCards[(idx - 1 + filteredCards.length) % filteredCards.length];
        onSelectCard(prev.id);
      } else if (e.key.toLowerCase() === 'r' && activeCard) {
        e.preventDefault();
        setReplyOpen(true);
        setTimeout(() => replyInputRef.current?.focus(), 30);
      } else if (e.key.toLowerCase() === 'e' && activeCard && activeCard.status === 'open') {
        e.preventDefault();
        void handleMarkDone(activeCard);
      } else if (e.key.toLowerCase() === 'p' && activeCard) {
        e.preventDefault();
        setPriorityMenuOpen((v) => !v);
      } else if (e.key.toLowerCase() === 'x' && activeCard) {
        e.preventDefault();
        setHideKeyword(activeCard.sender ?? activeCard.threadTitle ?? '');
        setHideReason('');
        setHideModalOpen(true);
      } else if (e.code === 'Space' && !e.repeat && activeCard) {
        e.preventDefault();
        spaceHeldRef.current = true;
        void voice.start();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' && (spaceHeldRef.current || voice.recording)) {
        e.preventDefault();
        spaceHeldRef.current = false;
        voice.stop();
      }
    };

    const onBlur = () => {
      if (spaceHeldRef.current) {
        spaceHeldRef.current = false;
        voice.stop();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [paletteOpen, selectMode, filteredCards, activeCard, voice, onSelectCard]);

  const listRef = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(listRef, { axis: 'y' });

  const handleMarkDone = async (card: InboxCard) => {
    try {
      const res = await api.setCardStatus(card.id, 'done', { note: 'marked_done_in_inbox' });
      onSnapshot(res.snapshot);
      toast('Marked done', {
        description: card.summary.slice(0, 80),
        action: {
          label: 'Undo',
          onAction: async () => {
            try {
              const r = await api.setCardStatus(card.id, 'open');
              onSnapshot(r.snapshot);
            } catch (err) {
              toast.error('Undo failed', { description: (err as Error).message });
            }
          },
        },
      });
    } catch (err) {
      toast.error('Could not mark done', { description: (err as Error).message });
    }
  };

  const handlePriority = async (card: InboxCard, priority: Priority) => {
    setPriorityMenuOpen(false);
    try {
      const res = await api.setCardPriority(card.id, priority, true);
      onSnapshot(res.snapshot);
      toast.success(`Priority set to ${priority}`, {
        description: 'Preference learned for future items from this source.',
      });
    } catch (err) {
      toast.error('Priority update failed', { description: (err as Error).message });
    }
  };

  const handleSnooze = async (card: InboxCard, hours: number) => {
    setSnoozeMenuOpen(false);
    const until = new Date(Date.now() + hours * 3600 * 1000).toISOString();
    try {
      const res = await api.setCardStatus(card.id, 'snoozed', { snoozedUntil: until });
      onSnapshot(res.snapshot);
      toast('Card snoozed', { description: `Returns ${formatPktTime(until)}` });
    } catch (err) {
      toast.error('Snooze failed', { description: (err as Error).message });
    }
  };

  const handleHideConfirm = async (remember: boolean) => {
    if (!activeCard) return;
    setHideModalOpen(false);
    try {
      const res = await api.setCardStatus(activeCard.id, 'hidden', {
        note: hideReason || 'hidden_by_operator',
        rememberRule:
          remember && hideKeyword.trim()
            ? {
                matchField: activeCard.threadId ? 'keyword' : 'sender',
                matchValue: hideKeyword.trim(),
                reason: hideReason.trim() || `Skip items matching "${hideKeyword.trim()}"`,
              }
            : undefined,
      });
      onSnapshot(res.snapshot);
      const cardId = activeCard.id;
      const createdRuleId = res.createdRuleId;
      toast(remember ? 'Hidden and rule remembered' : 'Card hidden', {
        action: {
          label: 'Undo',
          onAction: async () => {
            try {
              if (createdRuleId) {
                await api.deleteRule(createdRuleId);
              }
              const r = await api.setCardStatus(cardId, 'open');
              onSnapshot(r.snapshot);
            } catch (err) {
              toast.error('Undo failed', { description: (err as Error).message });
            }
          },
        },
      });
    } catch (err) {
      toast.error('Hide failed', { description: (err as Error).message });
    }
  };

  const linkedTrackers: TrackerItem[] = useMemo(() => {
    if (!activeCard || activeCard.kind !== 'tracker_triage') return [];
    const ids = (activeCard.metadata.trackerItemIds as string[] | undefined) ?? [];
    const set = new Set(ids);
    return snapshot.trackers.filter((t) => set.has(t.id));
  }, [activeCard, snapshot.trackers]);

  const handleTrackerAction = async (item: TrackerItem, action: 'close' | 'tomorrow') => {
    try {
      const res = await api.mutateTracker(
        item.id,
        action === 'close' ? { close: true } : { dueDate: tomorrowPktDate() }
      );
      onSnapshot(res.snapshot);
      toast.success(
        action === 'close' ? `${item.issueKey} closed` : `${item.issueKey} moved to tomorrow`
      );
    } catch (err) {
      toast.error('Tracker update failed', { description: (err as Error).message });
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col lg:flex-row">
      {/* Left Queue Pane */}
      <aside
        className={`${
          mobileDetailOpen ? 'hidden lg:flex' : 'flex'
        } min-h-0 w-full flex-1 flex-col border-b border-[var(--hairline)] bg-[var(--rail)]/70 backdrop-blur-md lg:w-[376px] lg:flex-none lg:border-r lg:border-b-0`}
      >
        <div className="border-b border-[var(--hairline)] px-4 pt-3.5 pb-3">
          <div className="flex items-center justify-between gap-2">
            <h1 className="font-display text-[22px] leading-none text-[var(--ink)]">
              Needs you
            </h1>
            {filteredCards.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  if (selectMode) {
                    setSelectMode(false);
                    setSelectedIds(new Set());
                  } else {
                    setSelectMode(true);
                  }
                }}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  selectMode
                    ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                    : 'border border-[var(--hairline-strong)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                }`}
              >
                {selectMode ? 'Cancel' : 'Select'}
              </button>
            )}
          </div>

          <div className="mt-3 inline-flex w-full items-center rounded-xl border border-[var(--hairline)] bg-[var(--surface-subtle)] p-0.5 text-xs">
            {(
              [
                ['open', 'Open'],
                ['later', 'Later'],
                ['closed', 'Closed'],
              ] as [QueueStatusTab, string][]
            ).map(([st, label]) => (
              <button
                key={st}
                type="button"
                onClick={() => {
                  setStatusTab(st);
                  onSelectCard(null);
                }}
                className={`relative flex-1 rounded-lg px-2.5 py-1.5 font-medium transition-colors ${
                  statusTab === st
                    ? 'text-[var(--ink)]'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]'
                }`}
              >
                {statusTab === st && (
                  <motion.span
                    layoutId="inbox-tab-pill"
                    transition={spring.moderate}
                    className="absolute inset-0 rounded-lg bg-[var(--surface)] shadow-xs"
                  />
                )}
                <span className="relative z-10">{label}</span>
              </button>
            ))}
          </div>

          {/* Queue Search */}
          <div className="mt-2.5 space-y-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
              <input
                type="text"
                value={queueQuery}
                onChange={(e) => setQueueQuery(e.target.value)}
                placeholder="Filter queue..."
                aria-label="Filter queue"
                className="h-8 w-full rounded-xl border border-[var(--hairline)] bg-[var(--surface)] pr-7 pl-8 text-xs text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
              {queueQuery && (
                <button
                  type="button"
                  aria-label="Clear queue filter"
                  onClick={() => setQueueQuery('')}
                  className="absolute top-1/2 right-2 -translate-y-1/2 text-[var(--ink-muted)] hover:text-[var(--ink)]"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
            {threadFilter && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)] px-2.5 py-1.5 text-[11px] text-[var(--accent-ink)]">
                <span className="truncate font-medium">
                  Thread: {threadFilter.title} ({filteredCards.length})
                </span>
                <button
                  type="button"
                  aria-label="Clear thread filter"
                  onClick={() => setThreadFilter(null)}
                  className="shrink-0 rounded p-0.5 hover:bg-[var(--accent)]/15"
                >
                  <X className="size-3" />
                </button>
              </div>
            )}
            {selectMode && (
              <div className="space-y-2 rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface)] p-2.5">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-mono font-medium tabular-nums text-[var(--ink)]">
                    {selectedVisibleIds.length} selected
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        if (selectedVisibleIds.length === filteredCards.length) {
                          setSelectedIds(new Set());
                        } else {
                          setSelectedIds(new Set(filteredCards.map((c) => c.id)));
                        }
                      }}
                      className="font-medium text-[var(--accent-ink)] hover:underline"
                    >
                      {selectedVisibleIds.length === filteredCards.length
                        ? 'Clear all'
                        : `Select all (${filteredCards.length})`}
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {statusTab === 'open' ? (
                    <>
                      <button
                        type="button"
                        disabled={batchBusy || selectedVisibleIds.length === 0}
                        onClick={() => void handleBatchStatus('done', { label: 'Marked done' })}
                        className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[11px] font-semibold text-[var(--on-accent)] hover:opacity-90 disabled:opacity-40"
                      >
                        <CheckCheck className="size-3" />
                        Mark done
                      </button>
                      <button
                        type="button"
                        disabled={batchBusy || selectedVisibleIds.length === 0}
                        onClick={() =>
                          void handleBatchStatus('snoozed', {
                            snoozedUntil: new Date(Date.now() + 4 * 3600 * 1000).toISOString(),
                            label: 'Snoozed 4h',
                          })
                        }
                        className="rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2 py-1 text-[11px] text-[var(--ink)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                      >
                        Snooze 4h
                      </button>
                      <button
                        type="button"
                        disabled={batchBusy || selectedVisibleIds.length === 0}
                        onClick={() =>
                          void handleBatchStatus('snoozed', {
                            snoozedUntil: tomorrowMorningPktIso(),
                            label: 'Snoozed until tomorrow',
                          })
                        }
                        className="rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2 py-1 text-[11px] text-[var(--ink)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                      >
                        Tomorrow 09:00
                      </button>
                      <button
                        type="button"
                        disabled={batchBusy || selectedVisibleIds.length === 0}
                        onClick={() => void handleBatchStatus('hidden', { label: 'Hidden' })}
                        className="rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2 py-1 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                      >
                        Hide
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={batchBusy || selectedVisibleIds.length === 0}
                        onClick={() => void handleBatchStatus('open', { label: 'Reopened' })}
                        className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[11px] font-semibold text-[var(--on-accent)] hover:opacity-90 disabled:opacity-40"
                      >
                        <RotateCcw className="size-3" />
                        Reopen
                      </button>
                      {statusTab !== 'closed' && (
                        <button
                          type="button"
                          disabled={batchBusy || selectedVisibleIds.length === 0}
                          onClick={() => void handleBatchStatus('done', { label: 'Marked done' })}
                          className="rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2 py-1 text-[11px] text-[var(--ink)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                        >
                          Mark done
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {filteredCards.length === 0 ? (
            <div className="px-4 py-10 text-center text-sm text-[var(--ink-muted)]">
              No {statusTab} cards in this view.
            </div>
          ) : openSections ? (
            <div ref={listRef} {...hover.handlers} className="relative flex flex-col gap-3">
              <FluidHoverHighlight hover={hover} className="rounded-xl" />
              {(() => {
                let rowIdx = 0;
                return openSections.map((sec) => (
                  <div key={sec.id} className="space-y-0.5">
                    <div
                      className={`px-3 pt-1 pb-1 font-mono text-[10.5px] font-medium uppercase tracking-wider ${
                        sec.id === 'urgent'
                          ? 'text-[var(--u-urgent-ink)]'
                          : sec.id === 'due'
                            ? 'text-[var(--u-high-ink)]'
                            : 'text-[var(--ink-muted)]'
                      }`}
                    >
                      {sec.label}
                    </div>
                    <AnimatePresence mode="popLayout" initial={false}>
                      {sec.cards.map((card) => {
                        const myIdx = rowIdx++;
                        return (
                          <CardRow
                            key={card.id}
                            card={card}
                            index={myIdx}
                            selected={card.id === activeCard?.id}
                            selectMode={selectMode}
                            checked={selectedIds.has(card.id)}
                            showWorkspace={workspaceFilter === 'all'}
                            registerItem={hover.registerItem}
                            onSelect={() => {
                              pendingJumpCardIdRef.current = null;
                              if (selectMode) {
                                toggleSelectId(card.id);
                              } else {
                                onSelectCard(card.id);
                                setMobileDetailOpen(true);
                              }
                            }}
                            workspaceLabel={wsLabelMap.get(card.workspace) ?? card.workspace}
                          />
                        );
                      })}
                    </AnimatePresence>
                  </div>
                ));
              })()}
            </div>
          ) : (
            <div ref={listRef} {...hover.handlers} className="relative flex flex-col gap-0.5">
              <FluidHoverHighlight hover={hover} className="rounded-xl" />
              <AnimatePresence mode="popLayout" initial={false}>
                {filteredCards.map((card, i) => (
                  <CardRow
                    key={card.id}
                    card={card}
                    index={i}
                    selected={card.id === activeCard?.id}
                    selectMode={selectMode}
                    checked={selectedIds.has(card.id)}
                    showWorkspace={workspaceFilter === 'all'}
                    registerItem={hover.registerItem}
                    onSelect={() => {
                      pendingJumpCardIdRef.current = null;
                      if (selectMode) {
                        toggleSelectId(card.id);
                      } else {
                        onSelectCard(card.id);
                        setMobileDetailOpen(true);
                      }
                    }}
                    workspaceLabel={wsLabelMap.get(card.workspace) ?? card.workspace}
                  />
                ))}
              </AnimatePresence>
            </div>
          )}
        </div>
      </aside>

      {/* Right Decision Workspace */}
      <section
        className={`${
          mobileDetailOpen ? 'flex' : 'hidden lg:flex'
        } relative min-h-0 flex-1 flex-col overflow-hidden bg-transparent`}
      >
        {mobileDetailOpen && (
          <div className="flex items-center justify-between border-b border-[var(--hairline)] bg-[var(--rail)]/80 px-4 py-2 backdrop-blur-md lg:hidden">
            <button
              type="button"
              onClick={() => setMobileDetailOpen(false)}
              className="text-xs font-medium text-[var(--accent-ink)]"
            >
              ← Back to Needs you
            </button>
          </div>
        )}
        {!activeCard ? (
          <div className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
            <div className="max-w-sm rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] p-8 shadow-sm">
              <div className="mx-auto mb-4 flex size-11 items-center justify-center rounded-2xl bg-[var(--ok-soft)] text-[var(--ok-ink)]">
                <CheckCheck className="size-5" />
              </div>
              <h2 className="font-display text-2xl text-[var(--ink)]">
                {queueQuery.trim()
                  ? 'No matching cards'
                  : statusTab === 'later'
                    ? 'Nothing snoozed'
                    : statusTab === 'closed'
                      ? 'Nothing closed'
                      : "You're caught up"}
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-[var(--ink-secondary)]">
                {queueQuery.trim()
                  ? 'Try clearing or widening your queue filter.'
                  : statusTab === 'later'
                    ? 'Snoozed items return here until their reminder arrives.'
                    : statusTab === 'closed'
                      ? 'Completed and hidden cards appear here.'
                      : 'Nothing waits on your decision right now.'}
              </p>
            </div>
          </div>
        ) : (
          <>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-6 pb-28 sm:px-8">
              <div className="mx-auto max-w-[740px]">
                {/* Meta row */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ink-secondary)]">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-[var(--ink)]">
                      {activeCard.sender ?? activeCard.threadTitle ?? KIND_META[activeCard.kind].label}
                    </span>
                    {workspaceFilter === 'all' && (
                      <>
                        <span className="text-[var(--ink-muted)]">/</span>
                        <span>{wsLabelMap.get(activeCard.workspace) ?? activeCard.workspace}</span>
                      </>
                    )}
                    <PriorityPill priority={activeCard.priority} />
                    {activeCard.threadId && (threadCardCounts.get(activeCard.threadId) ?? 0) >= 2 && (
                      <button
                        type="button"
                        onClick={() => {
                          const tid = activeCard.threadId!;
                          setThreadFilter((prev) =>
                            prev?.threadId === tid
                              ? null
                              : {
                                  threadId: tid,
                                  title: activeCard.threadTitle ?? activeCard.sender ?? tid,
                                }
                          );
                        }}
                        className={`rounded-full px-2 py-0.5 font-mono text-[10.5px] transition-colors ${
                          threadFilter?.threadId === activeCard.threadId
                            ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                            : 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)]'
                        }`}
                      >
                        {threadCardCounts.get(activeCard.threadId)} in thread
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums text-[var(--ink-muted)]">
                    <span>{formatPktTime(activeCard.askCreatedAt)}</span>
                    {activeCard.threadLink && (
                      <a
                        href={activeCard.threadLink}
                        className="inline-flex items-center gap-1 text-[var(--accent-ink)] hover:underline"
                      >
                        Open in T3
                        <ExternalLink className="size-3" />
                      </a>
                    )}
                  </div>
                </div>

                {/* Main Card Heading */}
                <h2 className="font-display mt-3 text-[23px] leading-snug text-[var(--ink)]">
                  <InlineMarkdown
                    text={
                      activeCard.kind === 'connector_alert' || activeCard.kind === 'tracker_triage'
                        ? activeCard.title
                        : activeCard.summary
                    }
                  />
                </h2>
                {activeCard.kind === 'connector_alert' && (
                  <p className="mt-2 max-w-[68ch] text-sm leading-relaxed text-[var(--ink-secondary)]">
                    {activeCard.summary}
                  </p>
                )}

                {/* Editable Draft Preview for Outbound Draft Cards */}
                {activeCard.kind === 'outbound_draft' && originalDraftBody && (
                  <div className="mt-5 rounded-xl border border-[var(--accent)]/35 bg-[var(--surface)] p-4 shadow-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs">
                        <Mail className="size-3.5 text-[var(--accent)]" />
                        <span className="font-semibold text-[var(--ink)]">
                          Draft for{' '}
                          {typeof activeCard.metadata.draftContact === 'string'
                            ? activeCard.metadata.draftContact
                            : 'recipient'}
                        </span>
                        {typeof activeCard.metadata.draftChannel === 'string' && (
                          <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)]">
                            {activeCard.metadata.draftChannel}
                          </span>
                        )}
                      </div>
                      {editableDraft !== originalDraftBody && (
                        <button
                          type="button"
                          onClick={() => setEditableDraft(originalDraftBody)}
                          className="text-xs text-[var(--ink-muted)] hover:text-[var(--ink)]"
                        >
                          Reset draft
                        </button>
                      )}
                    </div>
                    <textarea
                      aria-label="Editable outbound draft"
                      rows={Math.min(10, Math.max(3, editableDraft.split('\n').length + 1))}
                      value={editableDraft}
                      onChange={(e) => setEditableDraft(e.target.value)}
                      className="mt-2.5 w-full resize-y rounded-lg border border-[var(--hairline)] bg-[var(--surface-subtle)] p-3 text-sm leading-relaxed text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                    />
                    <p className="mt-1.5 text-[11px] text-[var(--ink-muted)]">
                      Edit locally before copying. Command Inbox never sends messages directly to
                      external contacts.
                    </p>
                  </div>
                )}

                {/* Structured Needs Operator Items */}
                {activeCard.items.length > 0 && (
                  <div className="mt-5 rounded-xl border border-[var(--hairline)] bg-[var(--surface)] p-4">
                    <div className="space-y-3">
                      {activeCard.items.map((it, idx) => (
                        <div
                          key={idx}
                          className="flex flex-col gap-1 border-b border-[var(--hairline)] pb-3 last:border-b-0 last:pb-0"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <p className="text-sm font-medium leading-snug text-[var(--ink)]">
                              {activeCard.items.length > 1 ? `${idx + 1}. ` : ''}
                              <InlineMarkdown text={it.ask} />
                            </p>
                            {it.deadlinePkt && (
                              <span className="shrink-0 rounded-md bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                                {it.deadlinePkt}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-[var(--ink-secondary)]">
                            <span className="font-medium text-[var(--ink-muted)]">Default: </span>
                            <InlineMarkdown text={it.defaultAction} />
                          </p>
                        </div>
                      ))}
                    </div>

                    {/* Primary Action Row: Liquid Glass Promise Action or Slide-to-Confirm */}
                    {activeCard.status === 'open' && (
                      <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-[var(--hairline)] pt-4">
                        {activeCard.kind === 'outbound_draft' ? (
                          <div className="flex w-full flex-col gap-3 sm:flex-row sm:items-center">
                            <div className="flex-1">
                              <GlassSlideToConfirm
                                size="md"
                                pendingLabel="Confirming"
                                successLabel="Marked sent"
                                fillClassName="bg-[var(--accent)] text-[var(--on-accent)]"
                                onConfirm={async () => {
                                  const res = await api.replyCard(
                                    activeCard.id,
                                    'Confirmed sent.',
                                    true,
                                    true
                                  );
                                  onSnapshot(res.snapshot);
                                  toast.success('Marked sent and notified thread');
                                }}
                                onConfirmError={(err) => {
                                  toast.error('Confirmation failed', {
                                    description: (err as Error)?.message ?? 'Dispatch error',
                                  });
                                }}
                              >
                                Slide after sending to confirm
                              </GlassSlideToConfirm>
                            </div>
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  const draftBody =
                                    editableDraft.trim().length > 0
                                      ? editableDraft.trim()
                                      : originalDraftBody || activeCard.summary;
                                  await navigator.clipboard.writeText(draftBody);
                                  setCopiedDraft(true);
                                  toast.success('Draft copied to clipboard');
                                  setTimeout(() => setCopiedDraft(false), 2000);
                                } catch (err) {
                                  toast.error('Copy failed', {
                                    description: (err as Error).message,
                                  });
                                }
                              }}
                              className="inline-flex h-10 items-center justify-center gap-1.5 rounded-full border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-4 text-xs font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)]"
                            >
                              {copiedDraft ? <Check className="size-3.5 text-[var(--ok)]" /> : <Copy className="size-3.5" />}
                              {copiedDraft ? 'Copied' : 'Copy draft'}
                            </button>
                          </div>
                        ) : activeCard.reversibleDefault && activeCard.recommendedDefault ? (
                          <GlassActionButton
                            material="tinted"
                            className="bg-[var(--ink)] text-[var(--surface)]"
                            pendingLabel="Dispatching"
                            successLabel="Default sent"
                            onAction={async () => {
                              const res = await api.takeDefault(activeCard.id);
                              onSnapshot(res.snapshot);
                              toast.success('Default dispatched to T3 thread');
                            }}
                            onActionError={(err) => {
                              toast.error('Could not dispatch default', {
                                description: (err as Error)?.message ?? 'Dispatch error',
                              });
                            }}
                          >
                            Take default
                          </GlassActionButton>
                        ) : null}

                        {activeCard.status === 'open' && activeCard.kind === 'connector_alert' && (
                          <button
                            type="button"
                            onClick={onOpenHealth}
                            className="inline-flex h-10 items-center gap-2 rounded-full bg-[var(--u-urgent)] px-4 text-sm font-medium text-[var(--on-urgent)] hover:opacity-90"
                          >
                            <ShieldAlert className="size-3.5" />
                            Inspect health &amp; subscriptions
                          </button>
                        )}

                        {activeCard.status === 'open' && activeCard.threadId && !replyOpen && (
                          <button
                            type="button"
                            onClick={() => {
                              setReplyOpen(true);
                              setTimeout(() => replyInputRef.current?.focus(), 30);
                            }}
                            className="inline-flex h-10 items-center gap-2 rounded-full border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-4 text-sm font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)]"
                          >
                            <Send className="size-3.5" />
                            Write reply
                            <kbd className="rounded border border-[var(--hairline)] px-1 font-mono text-[10px] text-[var(--ink-muted)]">
                              R
                            </kbd>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Inline Tracker Triage Controls */}
                {linkedTrackers.length > 0 && (
                  <div className="mt-5 rounded-xl border border-[var(--hairline)] bg-[var(--surface)] overflow-hidden">
                    <div className="border-b border-[var(--hairline)] bg-[var(--surface-subtle)] px-4 py-2 text-xs font-medium text-[var(--ink-secondary)]">
                      Due items ready for one-tap triage
                    </div>
                    <div className="divide-y divide-[var(--hairline)]">
                      {linkedTrackers.map((item) => (
                        <div
                          key={item.id}
                          className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-xs font-medium text-[var(--accent)]">
                                {item.issueKey}
                              </span>
                              <span className="truncate text-[var(--ink)]">{item.title}</span>
                            </div>
                            <div className="mt-0.5 flex items-center gap-2 text-xs text-[var(--ink-muted)]">
                              <span>{item.stateName}</span>
                              {item.dueDate && (
                                <span
                                  className={
                                    item.isOverdue
                                      ? 'font-mono text-[var(--danger)]'
                                      : 'font-mono'
                                  }
                                >
                                  due {item.dueDate}
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleTrackerAction(item, 'tomorrow')}
                              className="rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2.5 py-1 text-xs font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)]"
                            >
                              Tomorrow
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleTrackerAction(item, 'close')}
                              className="rounded-lg bg-[var(--ink)] px-2.5 py-1 text-xs font-medium text-[var(--surface)] hover:opacity-90"
                            >
                              Close
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Inline Reply + Local Voice Composer */}
                <AnimatePresence>
                  {replyOpen && (
                    <motion.div
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: 4, transition: spring.fast.exit }}
                      transition={spring.moderate}
                      className="mt-5 rounded-xl border border-[var(--accent)]/40 bg-[var(--surface)] p-4 shadow-sm"
                    >
                      <div className="mb-2 flex items-center justify-between text-xs text-[var(--ink-secondary)]">
                        <span>
                          Dispatching directly to{' '}
                          <strong className="font-medium text-[var(--ink)]">
                            {activeCard.threadTitle ?? 'card log'}
                          </strong>
                        </span>
                        <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                          {voice.recording
                            ? 'Listening... release Space or click Mic'
                            : voice.transcribing
                              ? 'Transcribing via local faster-whisper...'
                              : `Local voice: ${snapshot.voiceStatus.available ? snapshot.voiceStatus.model : 'unavailable'}`}
                        </span>
                      </div>
                      {/* Contextual Quick-Reply Chips */}
                      {quickReplyChips.length > 0 && (
                        <div className="mb-2.5 flex flex-wrap items-center gap-1.5">
                          {quickReplyChips.map((chip) => (
                            <button
                              key={chip.label}
                              type="button"
                              onClick={() => {
                                setReplyText((prev) =>
                                  prev.trim() ? `${prev.trim()}\n${chip.text}` : chip.text
                                );
                                setTimeout(() => replyInputRef.current?.focus(), 20);
                              }}
                              className="rounded-full border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink)]"
                            >
                              {chip.label}
                            </button>
                          ))}
                        </div>
                      )}
                      <textarea
                        ref={replyInputRef}
                        rows={3}
                        value={replyText}
                        onChange={(e) => setReplyText(e.target.value)}
                        onKeyDown={(e) => {
                          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && replyText.trim() && !replySending) {
                            e.preventDefault();
                            setReplySending(true);
                            void (async () => {
                              try {
                                const res = await api.replyCard(activeCard.id, replyText.trim(), true);
                                onSnapshot(res.snapshot);
                                setReplyText('');
                                setReplyOpen(false);
                                toast.success('Reply sent to T3 thread');
                              } catch (err) {
                                toast.error('Reply failed', {
                                  description: (err as Error).message,
                                });
                              } finally {
                                setReplySending(false);
                              }
                            })();
                          }
                        }}
                        placeholder="Type your decision, or hold Space / click Mic to dictate locally..."
                        className="w-full resize-none rounded-lg border border-[var(--hairline)] bg-[var(--surface-subtle)] p-3 text-sm text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:outline-none"
                      />
                      {voice.error && (
                        <p className="mt-1.5 text-xs text-[var(--danger)]">{voice.error}</p>
                      )}
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => (voice.recording ? voice.stop() : void voice.start())}
                          className={`inline-flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-xs font-medium transition-colors ${
                            voice.recording
                              ? 'border-[var(--danger)] bg-[var(--danger-soft)] text-[var(--danger)]'
                              : 'border-[var(--hairline-strong)] bg-[var(--surface-subtle)] text-[var(--ink)] hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          {voice.recording ? <MicOff className="size-3.5" /> : <Mic className="size-3.5" />}
                          {voice.recording ? 'Stop recording' : voice.transcribing ? 'Transcribing...' : 'Dictate locally'}
                        </button>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setReplyOpen(false)}
                            className="rounded-full px-3 py-1.5 text-xs text-[var(--ink-muted)] hover:text-[var(--ink)]"
                          >
                            Cancel
                          </button>
                          <GlassActionButton
                            size="sm"
                            material="tinted"
                            className="bg-[var(--accent)] text-[var(--on-accent)]"
                            disabled={!replyText.trim() || replySending}
                            pendingLabel="Sending"
                            successLabel="Sent"
                            onAction={async () => {
                              setReplySending(true);
                              try {
                                const res = await api.replyCard(activeCard.id, replyText.trim(), true);
                                onSnapshot(res.snapshot);
                                setReplyText('');
                                setReplyOpen(false);
                                toast.success('Dispatched to T3 thread');
                              } finally {
                                setReplySending(false);
                              }
                            }}
                            onActionError={(err) => {
                              toast.error('Reply failed', {
                                description: (err as Error)?.message ?? 'Dispatch error',
                              });
                            }}
                          >
                            Send reply
                          </GlassActionButton>
                        </div>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Full Agent Message Context & Inline Thread Timeline */}
                <div className="mt-5 rounded-xl border border-[var(--hairline)] bg-[var(--surface)] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      {activeCard.threadId ? (
                        <div className="inline-flex rounded-lg bg-[var(--surface-subtle)] p-0.5 text-xs">
                          <button
                            type="button"
                            onClick={() => setContextTab('message')}
                            className={`rounded-md px-2.5 py-1 transition-colors ${
                              contextTab === 'message'
                                ? 'bg-[var(--surface)] font-medium text-[var(--ink)] shadow-[inset_0_0_0_1px_var(--hairline)]'
                                : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                            }`}
                          >
                            Ask message
                          </button>
                          <button
                            type="button"
                            onClick={() => setContextTab('timeline')}
                            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors ${
                              contextTab === 'timeline'
                                ? 'bg-[var(--surface)] font-medium text-[var(--ink)] shadow-[inset_0_0_0_1px_var(--hairline)]'
                                : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                            }`}
                          >
                            <MessageSquareText className="size-3" />
                            Thread timeline
                          </button>
                        </div>
                      ) : (
                        <span className="text-xs font-medium text-[var(--ink-secondary)]">
                          Context from {activeCard.channel ?? 'source'}
                        </span>
                      )}
                    </div>
                    {contextTab === 'message' ? (
                      <button
                        type="button"
                        onClick={() => setShowFullBody((v) => !v)}
                        className="text-xs text-[var(--accent)] hover:underline"
                      >
                        {showFullBody ? 'Collapse' : 'Expand full message'}
                      </button>
                    ) : (
                      activeCard.threadId && (
                        <button
                          type="button"
                          disabled={timelineLoading}
                          onClick={() => void loadTimeline(activeCard.threadId!, true)}
                          className="inline-flex items-center gap-1 text-xs text-[var(--ink-muted)] hover:text-[var(--ink)] disabled:opacity-50"
                        >
                          <RefreshCw className={`size-3 ${timelineLoading ? 'animate-spin' : ''}`} />
                          Refresh
                        </button>
                      )
                    )}
                  </div>

                  {contextTab === 'message' ? (
                    <div
                      className={`mt-3 max-w-[68ch] text-[var(--ink-secondary)] ${
                        showFullBody ? '' : 'max-h-[260px] overflow-hidden relative'
                      }`}
                    >
                      <MarkdownText content={activeCard.body} />
                      {!showFullBody && activeCard.body.length > 420 && (
                        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-[var(--surface)] to-transparent" />
                      )}
                    </div>
                  ) : (
                    <div className="mt-3">
                      {timelineLoading && timelineMessages.length === 0 ? (
                        <div className="flex items-center justify-center gap-2 py-8 text-xs text-[var(--ink-muted)]">
                          <Loader2 className="size-3.5 animate-spin" />
                          Loading thread turns...
                        </div>
                      ) : timelineError ? (
                        <div className="rounded-lg border border-[var(--danger)]/25 bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger)]">
                          Could not load thread timeline: {timelineError}
                        </div>
                      ) : timelineMessages.length === 0 ? (
                        <div className="py-6 text-center text-xs text-[var(--ink-muted)]">
                          No recent messages found for this thread.
                        </div>
                      ) : (
                        <div className="max-h-[460px] space-y-3 overflow-y-auto pr-1">
                          {(() => {
                            const askMs = Date.parse(activeCard.askCreatedAt);
                            return timelineMessages.map((msg) => {
                              const isOperator = msg.role === 'user' && msg.createdBy === 'user';
                              const msgMs = Date.parse(msg.createdAt);
                              const isAskTurn =
                                (activeCard.askMessageId && msg.id === activeCard.askMessageId) ||
                                (Number.isFinite(askMs) &&
                                  Number.isFinite(msgMs) &&
                                  Math.abs(msgMs - askMs) < 1500 &&
                                  msg.role === 'assistant');

                              return (
                                <div key={msg.id}>
                                  <div
                                    className={`rounded-xl border p-3 ${
                                      isAskTurn
                                        ? 'border-[var(--accent)]/45 bg-[var(--accent-soft)]/35'
                                        : isOperator
                                          ? 'border-[var(--accent)]/25 bg-[var(--accent-soft)]/25'
                                          : 'border-[var(--hairline)] bg-[var(--surface-subtle)]/70'
                                    }`}
                                  >
                                    <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
                                      <div className="flex items-center gap-2">
                                        <span className="font-semibold text-[var(--ink)]">
                                          {isOperator
                                            ? 'You'
                                            : msg.role === 'assistant'
                                              ? 'Agent'
                                              : 'System'}
                                        </span>
                                      </div>
                                      {msg.createdAt && (
                                        <span className="font-mono text-[10.5px] tabular-nums text-[var(--ink-muted)]">
                                          {formatPktTime(msg.createdAt)}
                                        </span>
                                      )}
                                    </div>
                                    <MarkdownText
                                      compact
                                      content={msg.text}
                                      className="text-[var(--ink-secondary)]"
                                    />
                                  </div>
                                </div>
                              );
                            });
                          })()}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Reopen button for resolved/hidden/snoozed cards */}
                {activeCard.status !== 'open' && (
                  <div className="mt-4 flex items-center justify-between rounded-xl border border-[var(--hairline)] bg-[var(--surface-subtle)] px-4 py-3 text-xs text-[var(--ink-secondary)]">
                    <span>
                      Status: <strong className="capitalize text-[var(--ink)]">{activeCard.status}</strong>
                      {activeCard.resolutionNote ? ` · ${activeCard.resolutionNote}` : ''}
                      {activeCard.snoozedUntil ? ` · until ${formatPktTime(activeCard.snoozedUntil)}` : ''}
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const res = await api.setCardStatus(activeCard.id, 'open');
                          onSnapshot(res.snapshot);
                          toast.success('Card reopened');
                        } catch (err) {
                          toast.error('Reopen failed', { description: (err as Error).message });
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--hairline-strong)] bg-[var(--surface)] px-2.5 py-1 font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)]"
                    >
                      <RotateCcw className="size-3" />
                      Reopen
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Dream-inspired Priority / Snooze Popovers + Hide-Why Learning Panel */}
            <AnimatePresence>
              {priorityMenuOpen && (
                <motion.div
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 6, transition: spring.fast.exit }}
                  transition={spring.fast}
                  className="absolute bottom-20 left-1/2 z-30 w-64 -translate-x-1/2 rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface)] p-2 shadow-lg"
                >
                  <div className="px-2.5 py-1.5 text-xs font-medium text-[var(--ink-muted)]">
                    Set priority (learns for future asks)
                  </div>
                  {(['urgent', 'high', 'normal', 'low'] as Priority[]).map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => void handlePriority(activeCard, p)}
                      className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-sm capitalize text-[var(--ink)] hover:bg-[var(--bg-hover)]"
                    >
                      <span>{p}</span>
                      <PriorityPill priority={p} />
                    </button>
                  ))}
                </motion.div>
              )}

              {snoozeMenuOpen && (
                <motion.div
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 6, transition: spring.fast.exit }}
                  transition={spring.fast}
                  className="absolute bottom-20 left-1/2 z-30 w-64 -translate-x-1/2 rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface)] p-2 shadow-lg"
                >
                  <div className="px-2.5 py-1.5 text-xs font-medium text-[var(--ink-muted)]">
                    Snooze until
                  </div>
                  {[
                    { label: 'In 1 hour', hours: 1 },
                    { label: 'In 4 hours', hours: 4 },
                    { label: 'Tomorrow morning (12h)', hours: 12 },
                    { label: 'In 24 hours', hours: 24 },
                  ].map((opt) => (
                    <button
                      key={opt.hours}
                      type="button"
                      onClick={() => void handleSnooze(activeCard, opt.hours)}
                      className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-sm text-[var(--ink)] hover:bg-[var(--bg-hover)]"
                    >
                      <span>{opt.label}</span>
                      <Clock className="size-3.5 text-[var(--ink-muted)]" />
                    </button>
                  ))}
                </motion.div>
              )}

              {hideModalOpen && (
                <motion.div
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 8, transition: spring.fast.exit }}
                  transition={spring.moderate}
                  className="absolute bottom-20 left-1/2 z-30 w-[min(420px,calc(100%-2rem))] -translate-x-1/2 rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface)] p-4 shadow-xl"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-[var(--ink)]">
                      Why didn&apos;t this need you?
                    </h3>
                    <span className="text-xs text-[var(--ink-muted)]">Optional</span>
                  </div>
                  <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                    Save a rule so similar low-signal items skip your Needs You queue next time.
                  </p>
                  <div className="mt-3 space-y-2">
                    <input
                      type="text"
                      value={hideKeyword}
                      onChange={(e) => setHideKeyword(e.target.value)}
                      placeholder="Match keyword or sender"
                      className="w-full rounded-lg border border-[var(--hairline)] bg-[var(--surface-subtle)] px-3 py-1.5 text-xs text-[var(--ink)]"
                    />
                    <input
                      type="text"
                      value={hideReason}
                      onChange={(e) => setHideReason(e.target.value)}
                      placeholder="Example: Routine staging notice handled by CI"
                      className="w-full rounded-lg border border-[var(--hairline)] bg-[var(--surface-subtle)] px-3 py-1.5 text-sm text-[var(--ink)]"
                    />
                  </div>
                  <div className="mt-3 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => void handleHideConfirm(false)}
                      className="rounded-lg px-3 py-1.5 text-xs text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]"
                    >
                      Hide once
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleHideConfirm(true)}
                      className="rounded-lg bg-[var(--ink)] px-3.5 py-1.5 text-xs font-medium text-[var(--surface)] hover:opacity-90"
                    >
                      Remember &amp; Hide
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Floating Liquid Glass Action Bar */}
            <div className="pointer-events-none absolute inset-x-0 bottom-5 z-20 flex justify-center px-4">
              <div className="pointer-events-auto">
                <GlassButtonGroup
                  aria-label="Card actions"
                  size="md"
                  material="clear"
                >
                  <GlassButtonGroupItem
                    onClick={() => {
                      setReplyOpen((v) => !v);
                      setTimeout(() => replyInputRef.current?.focus(), 30);
                    }}
                  >
                    <Send className="mr-1.5 size-3.5" />
                    {activeCard.threadId ? 'Reply' : 'Note'}
                  </GlassButtonGroupItem>
                  <GlassButtonGroupSeparator />
                  <GlassButtonGroupItem
                    reveal={voice.recording ? 'Stop' : 'Voice'}
                    aria-label="Hold to talk"
                    onClick={() => (voice.recording ? voice.stop() : void voice.start())}
                    className={voice.recording ? 'text-[var(--danger)]' : ''}
                  >
                    {voice.recording ? <MicOff className="size-4" /> : <Mic className="size-4" />}
                  </GlassButtonGroupItem>
                  <GlassButtonGroupItem
                    reveal="Priority"
                    aria-label="Set priority"
                    onClick={() => {
                      setSnoozeMenuOpen(false);
                      setPriorityMenuOpen((v) => !v);
                    }}
                  >
                    <SlidersHorizontal className="size-4" />
                  </GlassButtonGroupItem>
                  <GlassButtonGroupItem
                    reveal="Snooze"
                    aria-label="Snooze card"
                    onClick={() => {
                      setPriorityMenuOpen(false);
                      setSnoozeMenuOpen((v) => !v);
                    }}
                  >
                    <Clock className="size-4" />
                  </GlassButtonGroupItem>
                  <GlassButtonGroupSeparator />
                  <GlassButtonGroupItem
                    reveal="Done"
                    aria-label="Mark done"
                    onClick={() => void handleMarkDone(activeCard)}
                  >
                    <CheckCheck className="size-4" />
                  </GlassButtonGroupItem>
                  <GlassButtonGroupItem
                    reveal="Hide"
                    aria-label="Hide and teach"
                    onClick={() => {
                      setHideKeyword(activeCard.sender ?? activeCard.threadTitle ?? '');
                      setHideReason('');
                      setHideModalOpen((v) => !v);
                    }}
                  >
                    <EyeOff className="size-4" />
                  </GlassButtonGroupItem>
                </GlassButtonGroup>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
