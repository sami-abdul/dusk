import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCheck } from 'lucide-react';
import { CardDetail } from '@/components/inbox/CardDetail';
import { InboxQueue, type QueueStatusTab } from '@/components/inbox/InboxQueue';
import { toast } from '@/components/liquid-glass/glass-toast';
import { api, type CardStateSnapshot, formatPktTime } from '@/lib/api';
import { isOverlayTarget, isPlainKey, isTypingTarget } from '@/lib/key-scope';
import type { CardStatus, DashboardSnapshot, InboxCard } from '@/lib/types';
import { groupOpenCards, sortOpenCards } from '@/lib/urgency';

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

const BATCH_CHUNK = 200;

const EMPTY_COPY: Record<QueueStatusTab, { title: string; line: string }> = {
  open: { title: "You're caught up", line: 'Nothing waits on your decision right now.' },
  later: { title: 'Nothing snoozed', line: 'Snoozed items return here until their reminder arrives.' },
  closed: { title: 'Nothing closed', line: 'Completed and hidden cards appear here.' },
};

/**
 * The Inbox: the queue on the left, the open card on the right. This container owns which
 * cards are listed and which one is open; the queue and the card each own their own surface.
 */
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
  const [threadFilter, setThreadFilter] = useState<{ threadId: string; title: string } | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [detailBusy, setDetailBusy] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Due chips and urgency are read against the clock, so the clock has to move.
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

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

  // A batch selection and a thread filter belong to one workspace and one status tab.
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
    async (targetStatus: CardStatus, opts?: { snoozedUntil?: string | null; label?: string }) => {
      if (batchBusy || selectedVisibleIds.length === 0) return;
      setBatchBusy(true);
      const allPreviousStates: CardStateSnapshot[] = [];
      let totalUpdated = 0;
      let latestSnap: DashboardSnapshot | null = null;
      let chunkError: Error | null = null;

      try {
        for (let i = 0; i < selectedVisibleIds.length; i += BATCH_CHUNK) {
          const chunk = selectedVisibleIds.slice(i, i + BATCH_CHUNK);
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

        if (latestSnap) onSnapshot(latestSnap);

        const undoAction =
          allPreviousStates.length > 0
            ? {
                label: 'Undo',
                onAction: async () => {
                  try {
                    let restoredTotal = 0;
                    let skippedTotal = 0;
                    let undoSnap: DashboardSnapshot | null = null;
                    for (let i = 0; i < allPreviousStates.length; i += BATCH_CHUNK) {
                      const restored = await api.batchRestoreCardStates(allPreviousStates.slice(i, i + BATCH_CHUNK));
                      restoredTotal += restored.restoredCount;
                      skippedTotal += restored.skippedCount;
                      undoSnap = restored.snapshot;
                    }
                    if (undoSnap) onSnapshot(undoSnap);
                    if (restoredTotal > 0) {
                      toast.success(`Restored ${restoredTotal} card${restoredTotal === 1 ? '' : 's'}`, {
                        description:
                          skippedTotal > 0 ? `${skippedTotal} skipped because they changed after the batch` : undefined,
                      });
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
            toast.warning(`${actionLabel} ${totalUpdated} of ${selectedVisibleIds.length} cards`, {
              description: chunkError.message,
              action: undoAction,
            });
          } else {
            toast.success(`${actionLabel} ${totalUpdated} card${totalUpdated === 1 ? '' : 's'}`, {
              description:
                targetStatus === 'snoozed' && opts?.snoozedUntil ? `Returns ${formatPktTime(opts.snoozedUntil)}` : undefined,
              action: undoAction,
            });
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

  // The status tab follows the card only on an explicit jump from outside the queue:
  // a deep link, a push notification, the command palette or Workstreams.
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
    const targetTab: QueueStatusTab = match.status === 'open' ? 'open' : match.status === 'snoozed' ? 'later' : 'closed';
    const alreadyVisible =
      targetTab === statusTab && !queueQuery && !threadFilter && filteredCards.some((c) => c.id === match.id);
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

  const activeCard: InboxCard | null = useMemo(() => {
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
        if (selectedCardId !== pendingId) onSelectCard(pendingId);
        return;
      }
      // Wait for the tab switch to commit before falling back, unless the card is gone.
      if (snapshot.cards.some((c) => c.id === pendingId)) return;
      pendingJumpCardIdRef.current = null;
    }
    if (activeCard && activeCard.id !== selectedCardId) {
      onSelectCard(activeCard.id);
    } else if (!activeCard && selectedCardId !== null) {
      onSelectCard(null);
    }
  }, [activeCard, filteredCards, selectedCardId, snapshot.cards, onSelectCard]);

  // Leaving the view would drop a batch selection, attached files or an edited draft.
  const busy = selectMode || detailBusy;
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  // J and K walk the queue from anywhere outside a text field. The arrows do too, unless
  // focus is in the conversation, where they scroll, or in a toolbar or tab strip.
  useEffect(() => {
    if (paletteOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (isTypingTarget(event.target) || isOverlayTarget(event.target)) return;
      if (event.key === 'Escape') {
        if (selectMode) {
          setSelectMode(false);
          setSelectedIds(new Set());
        }
        return;
      }
      if (!isPlainKey(event) || event.shiftKey || selectMode || filteredCards.length === 0) return;
      const down = event.key === 'ArrowDown';
      const up = event.key === 'ArrowUp';
      if (down || up) {
        const el = event.target instanceof Element ? event.target : null;
        if (el?.closest('[role="region"], [role="toolbar"], [role="tablist"], [role="slider"]')) return;
      }
      const key = event.key.toLowerCase();
      const step = key === 'j' || down ? 1 : key === 'k' || up ? -1 : 0;
      if (step === 0) return;
      event.preventDefault();
      const index = filteredCards.findIndex((c) => c.id === activeCard?.id);
      const next = filteredCards[(index + step + filteredCards.length) % filteredCards.length];
      pendingJumpCardIdRef.current = null;
      onSelectCard(next.id);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [paletteOpen, selectMode, filteredCards, activeCard, onSelectCard]);

  const showWorkspace = workspaceFilter === 'all';
  const empty = queueQuery.trim()
    ? { title: 'No matching cards', line: 'Try clearing or widening your queue filter.' }
    : EMPTY_COPY[statusTab];

  return (
    <div data-inbox-view className="flex h-full min-h-0 flex-col lg:flex-row">
      <InboxQueue
        hiddenOnMobile={mobileDetailOpen}
        statusTab={statusTab}
        onStatusTab={(tab) => {
          setStatusTab(tab);
          onSelectCard(null);
        }}
        query={queueQuery}
        onQuery={setQueueQuery}
        threadFilter={threadFilter}
        onClearThreadFilter={() => setThreadFilter(null)}
        cards={filteredCards}
        sections={openSections}
        activeCardId={activeCard?.id ?? null}
        nowMs={nowMs}
        workspaceLabelFor={showWorkspace ? (card) => wsLabelMap.get(card.workspace) ?? card.workspace : null}
        selectMode={selectMode}
        selectedIds={selectedIds}
        selectedCount={selectedVisibleIds.length}
        batchBusy={batchBusy}
        onToggleSelectMode={() => {
          setSelectMode((on) => !on);
          setSelectedIds(new Set());
        }}
        onToggleSelected={toggleSelectId}
        onSelectAll={(all) => setSelectedIds(all ? new Set(filteredCards.map((c) => c.id)) : new Set())}
        onBatch={(status, opts) => void handleBatchStatus(status, opts)}
        onOpenCard={(id) => {
          pendingJumpCardIdRef.current = null;
          onSelectCard(id);
          setMobileDetailOpen(true);
        }}
      />

      <section
        aria-label="Card"
        className={`${mobileDetailOpen ? 'flex' : 'hidden lg:flex'} relative min-h-0 min-w-0 flex-1 flex-col overflow-hidden`}
      >
        {activeCard ? (
          <CardDetail
            key={activeCard.id}
            card={activeCard}
            snapshot={snapshot}
            nowMs={nowMs}
            workspaceLabel={showWorkspace ? (wsLabelMap.get(activeCard.workspace) ?? activeCard.workspace) : null}
            threadCount={activeCard.threadId ? (threadCardCounts.get(activeCard.threadId) ?? 0) : 0}
            threadFilterActive={Boolean(threadFilter && threadFilter.threadId === activeCard.threadId)}
            onToggleThreadFilter={() => {
              const threadId = activeCard.threadId;
              if (!threadId) return;
              setThreadFilter((current) =>
                current?.threadId === threadId ? null : { threadId, title: activeCard.threadTitle ?? 'Thread' }
              );
            }}
            keysEnabled={!paletteOpen && !selectMode}
            onSnapshot={onSnapshot}
            onOpenHealth={onOpenHealth}
            onBusyChange={setDetailBusy}
            onBack={() => setMobileDetailOpen(false)}
          />
        ) : (
          <div data-inbox-empty className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
            {mobileDetailOpen && (
              <button
                type="button"
                onClick={() => setMobileDetailOpen(false)}
                className="mb-6 text-[12.5px] text-[var(--brand-ink)] underline-offset-2 hover:underline lg:hidden"
              >
                Back to Needs you
              </button>
            )}
            <div className="mx-auto mb-4 flex size-11 items-center justify-center rounded-2xl bg-[var(--ok-soft)] text-[var(--ok-ink)]">
              <CheckCheck className="size-5" aria-hidden />
            </div>
            <h2 className="text-[19px] leading-[26px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>
              {empty.title}
            </h2>
            <p className="mt-1 max-w-xs text-[13px] leading-[19px] text-[var(--ink-secondary)]">{empty.line}</p>
          </div>
        )}
      </section>
    </div>
  );
}
