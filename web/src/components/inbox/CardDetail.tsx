import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowLeft, CheckCheck, Clock, ExternalLink, EyeOff, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { ChatThread } from '@/components/chat/ChatThread';
import { DraftEditor } from '@/components/chat/DraftEditor';
import type { ChatMessage } from '@/components/chat/grouping';
import { JumpToLatest } from '@/components/chat/JumpToLatest';
import { DraftConfirmBar } from '@/components/composer/DraftConfirmBar';
import { PromptComposer, type PromptComposerHandle } from '@/components/composer/PromptComposer';
import { useCardReply } from '@/components/composer/useCardReply';
import { DecisionPanel } from '@/components/decision/DecisionPanel';
import { useDecisionDraft } from '@/components/decision/useDecisionDraft';
import { GlassButtonGroup, GlassButtonGroupItem } from '@/components/liquid-glass/glass-button-group';
import { toast } from '@/components/liquid-glass/glass-toast';
import { stripClosingBlock, stripDraftBlock } from '@/components/rich/text';
import { SignalMeter } from '@/components/SignalMeter';
import { Button } from '@/components/ui/button';
import { DropdownContent, DropdownLabel, DropdownMenu, DropdownTrigger } from '@/components/ui/dropdown';
import { MenuItem } from '@/components/ui/menu-item';
import { MessageScroller, MessageScrollerContent } from '@/components/ui/message-scroller';
import { api, formatPktTime, safeHttpUrl, tomorrowMorningPktIso, tomorrowPktDate } from '@/lib/api';
import { cardSource, KIND_META, URGENCY_TONE } from '@/lib/card-kinds';
import { isOverlayTarget, isPlainKey, isTypingTarget } from '@/lib/key-scope';
import { spring } from '@/lib/springs';
import type { DashboardSnapshot, InboxCard, Priority, ThreadMessageItem, TrackerItem } from '@/lib/types';
import { getUrgencyLevel } from '@/lib/urgency';
import { useThreadTimeline } from './useThreadTimeline';

const PRIORITIES: Priority[] = ['urgent', 'high', 'normal', 'low'];
const PRIORITY_LABELS: Record<Priority, string> = { urgent: 'Urgent', high: 'High', normal: 'Normal', low: 'Low' };
const STATUS_LABELS: Record<InboxCard['status'], string> = {
  open: 'Open',
  snoozed: 'Snoozed',
  done: 'Done',
  hidden: 'Hidden',
};

function toChatMessage(item: ThreadMessageItem): ChatMessage {
  const operator = item.role === 'user' && item.createdBy === 'user';
  return {
    id: item.id,
    side: operator ? 'out' : 'in',
    sender: operator ? 'You' : item.role === 'assistant' ? 'Agent' : 'System',
    sentAt: item.createdAt,
    text: item.text,
    truncated: item.truncated,
    delivery: operator ? 'read' : undefined,
  };
}

/**
 * The conversation as the detail pane shows it: the thread's recent messages with the ask
 * marked, or the ask alone from the card when the thread cannot be read. The ask is found by
 * its message id, then by the nearest agent message in time, and its closing status block is
 * dropped because the decision list below already carries it. On a draft card the draft has a
 * bubble of its own, so the ask does not repeat that text.
 */
export function buildCardChat(
  card: Pick<InboxCard, 'id' | 'askMessageId' | 'askCreatedAt' | 'body' | 'summary' | 'kind'>,
  items: ThreadMessageItem[],
  opts: { askFullText?: string | null; draftText?: string | null; originalDraft?: string | null } = {}
): ChatMessage[] {
  const out = items.map(toChatMessage);
  const showsDraft = card.kind === 'outbound_draft' && typeof opts.draftText === 'string';
  const askText = (raw: string) => {
    const text = stripClosingBlock(raw);
    return showsDraft && opts.originalDraft ? stripDraftBlock(text, opts.originalDraft) : text;
  };
  let askIndex = card.askMessageId ? items.findIndex((m) => m.id === card.askMessageId) : -1;
  if (askIndex === -1 && items.length > 0) {
    const askAt = Date.parse(card.askCreatedAt);
    let gap = 90_000;
    items.forEach((m, i) => {
      if (m.role !== 'assistant') return;
      const distance = Math.abs(Date.parse(m.createdAt) - askAt);
      if (distance <= gap) {
        gap = distance;
        askIndex = i;
      }
    });
  }

  if (askIndex !== -1) {
    const source = out[askIndex];
    out[askIndex] = {
      ...source,
      variant: 'ask',
      text: askText(opts.askFullText ?? source.text),
      truncated: opts.askFullText ? false : source.truncated,
    };
  } else {
    const ask: ChatMessage = {
      id: `ask:${card.id}`,
      side: 'in',
      sender: 'Agent',
      sentAt: card.askCreatedAt,
      text: askText(card.body?.trim() ? card.body : card.summary),
      variant: 'ask',
    };
    const askAt = Date.parse(card.askCreatedAt);
    const after = out.findIndex((m) => m.sentAt !== null && Date.parse(m.sentAt) > askAt);
    askIndex = after === -1 ? out.length : after;
    out.splice(askIndex, 0, ask);
  }

  if (showsDraft && typeof opts.draftText === 'string') {
    out.splice(askIndex + 1, 0, {
      id: `draft:${card.id}`,
      side: 'out',
      sender: 'You',
      sentAt: null,
      text: opts.draftText,
      variant: 'draft',
    });
  }
  return out;
}

export interface CardDetailProps {
  card: InboxCard;
  snapshot: DashboardSnapshot;
  nowMs: number;
  /** Shown when the queue mixes workspaces. */
  workspaceLabel: string | null;
  /** Cards from the same thread in the current queue. */
  threadCount: number;
  threadFilterActive: boolean;
  onToggleThreadFilter: () => void;
  /** False while another surface owns the keyboard (batch select, the palette). */
  keysEnabled: boolean;
  onSnapshot: (snapshot: DashboardSnapshot) => void;
  onOpenHealth: () => void;
  onBusyChange?: (busy: boolean) => void;
  /** On a phone: back to the queue. */
  onBack?: () => void;
}

/**
 * One card, as three stacked rows that never overlap: a 48px header with the card's actions,
 * the conversation with the ask opened in full, and a dock with the decisions and the reply
 * field. Mount it with `key={card.id}` so each card starts from its own state.
 */
export function CardDetail({
  card,
  snapshot,
  nowMs,
  workspaceLabel,
  threadCount,
  threadFilterActive,
  onToggleThreadFilter,
  keysEnabled,
  onSnapshot,
  onOpenHealth,
  onBusyChange,
  onBack,
}: CardDetailProps) {
  const open = card.status === 'open';
  const level = getUrgencyLevel(card, nowMs);
  const timeline = useThreadTimeline(card.threadId, card.askMessageId ?? null);
  const decision = useDecisionDraft(card);
  const knownMessageIds = useMemo(() => timeline.messages.map((m) => m.id), [timeline.messages]);
  const reply = useCardReply({
    card,
    decision,
    onSnapshot,
    onSent: timeline.refresh,
    knownMessageIds,
    timelineReady: timeline.state === 'ready',
  });
  const composerRef = useRef<PromptComposerHandle | null>(null);

  // ── Outbound draft: edited here, copied by the operator, never sent by the app ──
  const originalDraft = typeof card.metadata.draftBody === 'string' ? card.metadata.draftBody.trim() : '';
  const draftContact = typeof card.metadata.draftContact === 'string' ? card.metadata.draftContact : card.sender;
  const draftChannel = typeof card.metadata.draftChannel === 'string' ? card.metadata.draftChannel : card.channel;
  const [draftText, setDraftText] = useState(originalDraft);
  useEffect(() => setDraftText(originalDraft), [originalDraft]);
  const isDraftCard = card.kind === 'outbound_draft';

  // ── The ask, in full. The list endpoint cuts very long messages, the ask is never cut. ──
  const [askFull, setAskFull] = useState<{ id: string; text: string } | null>(null);
  const askItem = card.askMessageId ? timeline.messages.find((m) => m.id === card.askMessageId) : undefined;
  const { loadFull } = timeline;
  useEffect(() => {
    if (!askItem?.truncated || askFull?.id === askItem.id) return;
    let live = true;
    loadFull(askItem.id)
      .then((text) => {
        if (live) setAskFull({ id: askItem.id, text });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [askItem?.id, askItem?.truncated, askFull?.id, loadFull]);

  const chat = useMemo(
    () =>
      buildCardChat(card, timeline.messages, {
        askFullText: askFull && askFull.id === card.askMessageId ? askFull.text : null,
        draftText: isDraftCard ? draftText : null,
        originalDraft: isDraftCard ? originalDraft : null,
      }),
    [card, timeline.messages, askFull, isDraftCard, draftText, originalDraft]
  );

  // ── Bring the ask on screen when the card opens and when its history arrives ──
  const askRef = useRef<HTMLDivElement | null>(null);
  const prepend = useRef<{ height: number; top: number } | null>(null);
  // While the thread is still settling (history, images and tables arrive after the first
  // paint), the view is put back on the ask. The reader's first touch ends that.
  const settleUntil = useRef(0);

  /** Show the end of the conversation, unless that would push the top of the ask out of view. */
  const alignAsk = useCallback(() => {
    const row = askRef.current;
    const viewport = row?.closest<HTMLElement>('[role="region"]');
    if (!row || !viewport) return;
    const top = row.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop;
    // Leave room above the ask for its day pill: the pill sticks under the view's own padding,
    // so the room is measured, and the pill sits above the ask as it does above any message.
    const padding = parseFloat(getComputedStyle(viewport).paddingTop) || 0;
    const pill = row.closest('[data-chat-day]')?.querySelector<HTMLElement>('[data-date-pill-row]');
    const room = pill
      ? padding + (parseFloat(getComputedStyle(pill).top) || 0) + pill.offsetHeight + (parseFloat(getComputedStyle(row).marginTop) || 0)
      : padding;
    const topLimit = Math.max(0, top - room);
    const end = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    const wanted = Math.min(end, topLimit);
    if (Math.abs(viewport.scrollTop - wanted) > 1) viewport.scrollTop = wanted;
  }, []);

  useLayoutEffect(() => {
    const row = askRef.current;
    const viewport = row?.closest<HTMLElement>('[role="region"]');
    if (!row || !viewport) return;
    if (prepend.current) {
      // Older messages were added above: stay on the message the reader was on.
      const { height, top } = prepend.current;
      prepend.current = null;
      settleUntil.current = 0;
      viewport.scrollTop = top + (viewport.scrollHeight - height);
      return;
    }
    alignAsk();
    settleUntil.current = performance.now() + 1500;
  }, [card.id, card.askMessageId, timeline.epoch, alignAsk]);

  useEffect(() => {
    const viewport = askRef.current?.closest<HTMLElement>('[role="region"]');
    const content = viewport?.querySelector<HTMLElement>('[role="log"]');
    if (!viewport || !content || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (performance.now() < settleUntil.current) alignAsk();
    });
    observer.observe(content);
    observer.observe(viewport);
    const release = () => {
      settleUntil.current = 0;
    };
    const options = { passive: true } as const;
    viewport.addEventListener('wheel', release, options);
    viewport.addEventListener('touchstart', release, options);
    viewport.addEventListener('pointerdown', release, options);
    viewport.addEventListener('keydown', release);
    return () => {
      observer.disconnect();
      viewport.removeEventListener('wheel', release);
      viewport.removeEventListener('touchstart', release);
      viewport.removeEventListener('pointerdown', release);
      viewport.removeEventListener('keydown', release);
    };
  }, [card.id, timeline.epoch, alignAsk]);

  const loadEarlier = () => {
    const viewport = askRef.current?.closest<HTMLElement>('[role="region"]');
    if (viewport) prepend.current = { height: viewport.scrollHeight, top: viewport.scrollTop };
    void timeline.loadEarlier();
  };

  // ── Card actions ──
  const [hideOpen, setHideOpen] = useState(false);
  const [hideKeyword, setHideKeyword] = useState('');
  const [hideReason, setHideReason] = useState('');
  const [priorityOpen, setPriorityOpen] = useState(false);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const hideInputRef = useRef<HTMLInputElement | null>(null);

  const markDone = useCallback(async () => {
    try {
      const res = await api.setCardStatus(card.id, 'done', { note: 'marked_done_in_inbox' });
      onSnapshot(res.snapshot);
      toast('Marked done', {
        description: card.summary.slice(0, 80),
        action: {
          label: 'Undo',
          onAction: async () => {
            try {
              const back = await api.setCardStatus(card.id, 'open');
              onSnapshot(back.snapshot);
            } catch (err) {
              toast.error('Undo failed', { description: (err as Error).message });
            }
          },
        },
      });
    } catch (err) {
      toast.error('Could not mark done', { description: (err as Error).message });
    }
  }, [card.id, card.summary, onSnapshot]);

  const setPriority = async (priority: Priority) => {
    try {
      const res = await api.setCardPriority(card.id, priority, true);
      onSnapshot(res.snapshot);
      toast.success(`Priority set to ${PRIORITY_LABELS[priority].toLowerCase()}`, {
        description: 'Remembered for future asks from this source.',
      });
    } catch (err) {
      toast.error('Priority update failed', { description: (err as Error).message });
    }
  };

  const snooze = async (until: string) => {
    try {
      const res = await api.setCardStatus(card.id, 'snoozed', { snoozedUntil: until });
      onSnapshot(res.snapshot);
      toast('Card snoozed', { description: `Returns ${formatPktTime(until)}` });
    } catch (err) {
      toast.error('Snooze failed', { description: (err as Error).message });
    }
  };

  const openHide = useCallback(() => {
    setHideKeyword(card.sender ?? card.threadTitle ?? '');
    setHideReason('');
    setHideOpen(true);
  }, [card.sender, card.threadTitle]);
  useEffect(() => {
    if (hideOpen) hideInputRef.current?.focus();
  }, [hideOpen]);

  const confirmHide = async (remember: boolean) => {
    setHideOpen(false);
    const keyword = hideKeyword.trim();
    try {
      const res = await api.setCardStatus(card.id, 'hidden', {
        note: hideReason || 'hidden_by_operator',
        rememberRule:
          remember && keyword
            ? {
                matchField: card.threadId ? 'keyword' : 'sender',
                matchValue: keyword,
                reason: hideReason.trim() || `Skip items matching "${keyword}"`,
              }
            : undefined,
      });
      onSnapshot(res.snapshot);
      const createdRuleId = res.createdRuleId;
      toast(remember && keyword ? 'Hidden and rule remembered' : 'Card hidden', {
        action: {
          label: 'Undo',
          onAction: async () => {
            try {
              if (createdRuleId) await api.deleteRule(createdRuleId);
              const back = await api.setCardStatus(card.id, 'open');
              onSnapshot(back.snapshot);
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

  const reopen = async () => {
    try {
      const res = await api.setCardStatus(card.id, 'open');
      onSnapshot(res.snapshot);
      toast.success('Card reopened');
    } catch (err) {
      toast.error('Reopen failed', { description: (err as Error).message });
    }
  };

  const confirmDraftSent = async () => {
    const res = await api.replyCard(card.id, 'Confirmed sent.', {
      expectedAskMessageId: card.askMessageId ?? null,
      markDone: true,
      confirmSent: true,
    });
    onSnapshot(res.snapshot);
    toast.success('Marked sent and notified thread');
  };

  // ── Tracker triage rows ride under the ask ──
  const linkedTrackers: TrackerItem[] = useMemo(() => {
    if (card.kind !== 'tracker_triage') return [];
    const ids = new Set((card.metadata.trackerItemIds as string[] | undefined) ?? []);
    return snapshot.trackers.filter((t) => ids.has(t.id));
  }, [card.kind, card.metadata.trackerItemIds, snapshot.trackers]);

  const trackerAction = async (item: TrackerItem, action: 'close' | 'tomorrow') => {
    try {
      const res = await api.mutateTracker(item.id, action === 'close' ? { close: true } : { dueDate: tomorrowPktDate() });
      onSnapshot(res.snapshot);
      toast.success(action === 'close' ? `${item.issueKey} closed` : `${item.issueKey} moved to tomorrow`);
    } catch (err) {
      toast.error('Tracker update failed', { description: (err as Error).message });
    }
  };

  // E done, P priority, X hide. Replying, dictating and the decision keys live in their own parts.
  useEffect(() => {
    if (!keysEnabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === 'Escape' && hideOpen) {
        event.preventDefault();
        setHideOpen(false);
        return;
      }
      if (!isPlainKey(event) || event.shiftKey) return;
      if (isTypingTarget(event.target) || isOverlayTarget(event.target)) return;
      const key = event.key.toLowerCase();
      if (key === 'e' && open) {
        event.preventDefault();
        void markDone();
      } else if (key === 'p' && open) {
        event.preventDefault();
        setSnoozeOpen(false);
        setPriorityOpen((value) => !value);
      } else if (key === 'x' && open) {
        event.preventDefault();
        openHide();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keysEnabled, open, hideOpen, markDone, openHide]);

  // Work that would be lost by leaving the view: files, a staged lane, an edited draft.
  const busy = reply.files.length > 0 || reply.lane !== null || (isDraftCard && draftText !== originalDraft) || hideOpen;
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  const threadUrl = safeHttpUrl(card.threadLink);
  const showDecisions = open && !isDraftCard && decision.rows.length > 0;
  const meta = [KIND_META[card.kind].label, workspaceLabel, formatPktTime(card.askCreatedAt)].filter(Boolean).join(' · ');

  return (
    <div data-card-detail data-card-id={card.id} data-card-kind={card.kind} className="relative flex min-h-0 flex-1 flex-col">
      {/* Row 1: header, 48px */}
      <header className="flex h-12 shrink-0 items-center gap-2.5 border-b border-[var(--hairline)] px-3 sm:px-4">
        {onBack && (
          <Button type="button" size="icon-compact" variant="ghost" aria-label="Back to Needs you" className="lg:hidden" onClick={onBack}>
            <ArrowLeft />
          </Button>
        )}
        {open && <SignalMeter level={level} />}
        <div className="min-w-0 flex-1">
          <h2
            data-card-source
            className="truncate text-[13.5px] leading-[18px] text-[var(--ink)]"
            style={{ fontVariationSettings: '"wght" 600' }}
          >
            {cardSource(card)}
          </h2>
          <p className="flex min-w-0 items-center gap-1.5 text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">
            <span className="truncate">{meta}</span>
            {threadCount > 1 && (
              <button
                type="button"
                onClick={onToggleThreadFilter}
                aria-pressed={threadFilterActive}
                className="shrink-0 rounded px-1 text-[var(--brand-ink)] underline-offset-2 hover:underline"
              >
                {threadFilterActive ? 'Show all threads' : `${threadCount} in thread`}
              </button>
            )}
          </p>
        </div>

        {threadUrl && (
          <Button asChild size="icon-compact" variant="ghost" aria-label="Open in T3">
            <a href={threadUrl} target="_blank" rel="noopener noreferrer">
              <ExternalLink />
            </a>
          </Button>
        )}

        {/* The glass is white unless it is given a colour: the raised surface keeps it in the theme. */}
        {open && (
          <GlassButtonGroup aria-label="Card actions" size="sm" className="bg-[var(--surface-raised)] text-[var(--ink)]">
            <GlassButtonGroupItem aria-label="Mark done" data-action="done" onClick={() => void markDone()}>
              <CheckCheck className="size-3.5" />
              <span className="ml-1.5 hidden text-[12.5px] md:inline">Done</span>
            </GlassButtonGroupItem>
            <DropdownMenu size="compact" open={snoozeOpen} onOpenChange={setSnoozeOpen}>
              <DropdownTrigger
                render={
                  <GlassButtonGroupItem aria-label="Snooze card" data-action="snooze">
                    <Clock className="size-3.5" />
                    <span className="ml-1.5 hidden text-[12.5px] md:inline">Snooze</span>
                  </GlassButtonGroupItem>
                }
              />
              <DropdownContent align="end">
                <DropdownLabel>Snooze until</DropdownLabel>
                <MenuItem index={0} label="In 1 hour" onSelect={() => void snooze(new Date(Date.now() + 3600_000).toISOString())} />
                <MenuItem index={1} label="In 4 hours" onSelect={() => void snooze(new Date(Date.now() + 4 * 3600_000).toISOString())} />
                <MenuItem index={2} label="Tomorrow 09:00 PKT" onSelect={() => void snooze(tomorrowMorningPktIso())} />
                <MenuItem index={3} label="In 24 hours" onSelect={() => void snooze(new Date(Date.now() + 24 * 3600_000).toISOString())} />
              </DropdownContent>
            </DropdownMenu>
            <DropdownMenu size="compact" open={priorityOpen} onOpenChange={setPriorityOpen}>
              <DropdownTrigger
                render={
                  <GlassButtonGroupItem aria-label="Set priority" data-action="priority">
                    <SlidersHorizontal className="size-3.5" />
                    <span className="ml-1.5 hidden text-[12.5px] md:inline">Priority</span>
                  </GlassButtonGroupItem>
                }
              />
              <DropdownContent align="end" checkedIndex={PRIORITIES.indexOf(card.priority)}>
                <DropdownLabel>Priority, remembered for this source</DropdownLabel>
                {PRIORITIES.map((priority, index) => (
                  <MenuItem
                    key={priority}
                    index={index}
                    label={PRIORITY_LABELS[priority]}
                    checked={card.priority === priority}
                    onSelect={() => void setPriority(priority)}
                  />
                ))}
              </DropdownContent>
            </DropdownMenu>
            <GlassButtonGroupItem aria-label="Hide and teach" data-action="hide" aria-expanded={hideOpen} onClick={() => (hideOpen ? setHideOpen(false) : openHide())}>
              <EyeOff className="size-3.5" />
              <span className="ml-1.5 hidden text-[12.5px] md:inline">Hide</span>
            </GlassButtonGroupItem>
          </GlassButtonGroup>
        )}
      </header>

      <AnimatePresence>
        {hideOpen && (
          <motion.div
            role="dialog"
            aria-label="Hide this card"
            data-hide-dialog
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98, transition: spring.fast.exit }}
            transition={spring.fast}
            className="absolute top-[52px] right-3 z-30 w-[min(400px,calc(100%-1.5rem))] origin-top-right rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface-raised)] p-4 shadow-[0_18px_48px_-18px_rgba(17,25,48,0.35)]"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[13.5px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>
                Why didn&apos;t this need you?
              </h3>
              <span className="text-[11.5px] text-[var(--ink-tertiary)]">Optional</span>
            </div>
            <p className="mt-1 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
              Save a rule so similar items skip this queue next time.
            </p>
            <div className="mt-3 space-y-2">
              <input
                ref={hideInputRef}
                type="text"
                value={hideKeyword}
                onChange={(event) => setHideKeyword(event.target.value)}
                aria-label="Keyword or sender to match"
                placeholder="Keyword or sender to match"
                className="h-8 w-full rounded-lg border border-[var(--hairline)] bg-[var(--surface)] px-2.5 text-[12.5px] text-[var(--ink)] outline-none placeholder:text-[var(--ink-muted)] focus:border-[var(--brand)]"
              />
              <input
                type="text"
                value={hideReason}
                onChange={(event) => setHideReason(event.target.value)}
                aria-label="Reason"
                placeholder="Example: routine staging notice handled by CI"
                className="h-8 w-full rounded-lg border border-[var(--hairline)] bg-[var(--surface)] px-2.5 text-[12.5px] text-[var(--ink)] outline-none placeholder:text-[var(--ink-muted)] focus:border-[var(--brand)]"
              />
            </div>
            <div className="mt-3 flex items-center justify-end gap-2">
              <Button type="button" size="compact" variant="ghost" onClick={() => void confirmHide(false)}>
                Hide once
              </Button>
              <Button type="button" size="compact" variant="primary" onClick={() => void confirmHide(true)}>
                Remember and hide
              </Button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Row 2: the conversation */}
      {/* The view is placed on the ask, not pinned to the end, so the scroller does not follow. */}
      <MessageScroller autoScroll={false} label="Conversation" className="min-h-0 flex-1" viewportClassName="px-3 pt-3 pb-4 sm:px-5">
        <MessageScrollerContent className="mx-auto w-full max-w-[820px]" aria-busy={timeline.state === 'loading'}>
          {timeline.state === 'ready' && timeline.earlier !== 'none' && timeline.messages.length > 0 && (
            <div className="flex justify-center pb-1">
              <Button
                type="button"
                size="compact"
                variant="ghost"
                loading={timeline.earlier === 'loading'}
                data-load-earlier
                onClick={loadEarlier}
              >
                Load earlier messages
              </Button>
            </div>
          )}
          <ChatThread
            key={timeline.epoch}
            messages={chat}
            nowMs={nowMs}
            askRef={askRef}
            askTone={URGENCY_TONE[level]}
            askBadge={open ? 'Needs you' : STATUS_LABELS[card.status]}
            onLoadFull={card.threadId ? timeline.loadFull : undefined}
            renderBody={(message) =>
              message.variant === 'draft' ? (
                <DraftEditor value={draftText} original={originalDraft} onChange={setDraftText} label="Editable outbound draft" />
              ) : undefined
            }
            renderFooter={(message) => {
              if (message.variant !== 'ask') return undefined;
              if (linkedTrackers.length > 0) {
                return (
                  <div data-tracker-triage className="mt-3 border-t border-[var(--hairline)] pt-2.5">
                    <p className="text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">Due items ready for one-tap triage</p>
                    <ul className="mt-1.5 space-y-1">
                      {linkedTrackers.map((item) => (
                        <li key={item.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-[var(--surface-raised)] px-2.5 py-1.5">
                          <span className="font-mono text-[11.5px] text-[var(--ink-secondary)]">{item.issueKey}</span>
                          <span className="min-w-0 flex-1 truncate text-[12.5px] text-[var(--ink)]">{item.title}</span>
                          <span className={`text-[11.5px] ${item.isOverdue ? 'text-[var(--u-urgent-ink)]' : 'text-[var(--ink-tertiary)]'}`}>
                            {item.stateName}
                            {item.dueDate ? ` · due ${item.dueDate}` : ''}
                          </span>
                          <Button type="button" size="compact" variant="tertiary" onClick={() => void trackerAction(item, 'tomorrow')}>
                            Tomorrow
                          </Button>
                          <Button type="button" size="compact" variant="secondary" onClick={() => void trackerAction(item, 'close')}>
                            Close
                          </Button>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              }
              if (card.kind === 'connector_alert') {
                return (
                  <div className="mt-3">
                    <Button type="button" size="compact" variant="secondary" onClick={onOpenHealth}>
                      Inspect health and subscriptions
                    </Button>
                  </div>
                );
              }
              return undefined;
            }}
          />
          {timeline.state === 'loading' && (
            <p data-thread-state="loading" className="px-1 pt-3 text-[12px] text-[var(--ink-tertiary)]">
              Loading the rest of the thread
            </p>
          )}
          {timeline.state === 'error' && (
            <p data-thread-state="error" className="px-1 pt-3 text-[12px] text-[var(--ink-tertiary)]">
              The thread history could not be read just now. This is the ask as the card holds it.
            </p>
          )}
        </MessageScrollerContent>
        <JumpToLatest />
      </MessageScroller>

      {/* Row 3: decisions and the reply field, docked */}
      <div data-detail-dock className="shrink-0 border-t border-[var(--hairline)] bg-[var(--surface)] px-3 pt-2.5 pb-3 sm:px-5">
        <div className="mx-auto flex w-full max-w-[820px] flex-col gap-2.5">
          {!open && (
            <div
              data-reopen-bar
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--hairline)] bg-[var(--surface-subtle)] px-3 py-2 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]"
            >
              <span>
                Status: {STATUS_LABELS[card.status]}
                {card.resolutionNote ? ` · ${card.resolutionNote.replace(/_/g, ' ')}` : ''}
                {card.snoozedUntil ? ` · until ${formatPktTime(card.snoozedUntil)}` : ''}
              </span>
              <Button type="button" size="compact" variant="secondary" leadingIcon={RotateCcw} onClick={() => void reopen()}>
                Reopen
              </Button>
            </div>
          )}
          {open && isDraftCard && (
            <DraftConfirmBar
              channel={draftChannel}
              contact={draftContact}
              draftText={draftText}
              onConfirm={confirmDraftSent}
              disabled={reply.sending}
            />
          )}
          {showDecisions && (
            <DecisionPanel
              state={decision}
              disabled={reply.sending || Boolean(reply.unconfirmed)}
              sending={reply.sending}
              hasNote={reply.hasNote}
              fileCount={reply.files.length}
              previewText={reply.previewText}
              onSend={() => void reply.submit()}
              onSendSelections={async (selections) => {
                const sent = await reply.submit(selections);
                if (!sent) throw new Error('Not sent');
              }}
              keysEnabled={keysEnabled}
            />
          )}
          <PromptComposer
            ref={composerRef}
            card={card}
            reply={reply}
            snapshot={snapshot}
            onSnapshot={onSnapshot}
            keysEnabled={keysEnabled}
            placeholder={
              !open
                ? undefined
                : isDraftCard
                  ? 'Ask the agent to revise the draft'
                  : showDecisions
                    ? 'Add a note, or answer in your own words'
                    : undefined
            }
          />
        </div>
      </div>
    </div>
  );
}
