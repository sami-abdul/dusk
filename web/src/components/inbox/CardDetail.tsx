import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowLeft, Check, CheckCheck, Clock, ExternalLink, EyeOff, Loader2, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { ChatThread } from '@/components/chat/ChatThread';
import { DraftEditor } from '@/components/chat/DraftEditor';
import { clipLine, needsReplyContext, RUN_STOPPED, type DraftLaterActivity } from '@dusk/shared';
import { isOperatorTurn } from '@/components/composer/reply-matching';
import type { ChatMessage } from '@/components/chat/grouping';
import { JumpToLatest } from '@/components/chat/JumpToLatest';
import { OptimisticChatRows } from '@/components/chat/OptimisticChatRows';
import { DraftConfirmBar } from '@/components/composer/DraftConfirmBar';
import { LaterActivityNotice } from '@/components/composer/LaterActivityNotice';
import { PromptComposer, type PromptComposerHandle } from '@/components/composer/PromptComposer';
import { useCardReply } from '@/components/composer/useCardReply';
import { getCardOutboxItems, useMessageQueue, type QueueDispatchPayload } from '@/components/composer/useMessageQueue';
import { DecisionPanel } from '@/components/decision/DecisionPanel';
import { LinkedReply } from '@/components/environments/EnvironmentCard';
import { PRIORITIES, PRIORITY_LABELS, SNOOZE_CHOICES } from '@/components/inbox/card-actions';
import { HideCardForm, type HideCardFormProps } from '@/components/inbox/HideCardForm';
import { PhoneCardHead } from '@/components/inbox/PhoneCardHead';
import { placeKeeper } from '@/components/inbox/place-keeper';
import {
  hasMultipleDecisionAsksInPlay,
  reconcileDecisionDraftAfterConflict,
  type DecisionDraft,
} from '@/components/decision/logic';
import { useDecisionDraft } from '@/components/decision/useDecisionDraft';
import { parseT3RuntimeRequest, safeT3Link, SecretRequestBanner } from '@/components/inbox/SecretRequestBanner';
import { WaitsBelow, waitsBelow } from '@/components/inbox/WaitsBelow';
import { GlassButtonGroup, GlassButtonGroupItem } from '@/components/liquid-glass/glass-button-group';
import { TimelineSkeleton } from '@/components/LoadingSkeleton';
import { Menu, MenuContent } from '@/components/Menu';
import { PhoneSheet } from '@/components/PhoneSheet';
import { FilesOn } from '@/components/rich/RichContent';
import { stripClosingBlock, stripDraftBlock } from '@/components/rich/text';
import { SignalMeter } from '@/components/SignalMeter';
import { ToneBadge } from '@/components/ToneBadge';
import { Banner, BannerAction, BannerActions, BannerDescription, BannerTitle } from '@/components/ui/banner';
import { ConnectorNudgeChip } from '@/components/connectors/ConnectorNudgeChip';
import type { ConnectorNudges } from '@/components/connectors/useConnectorNudges';
import { Button } from '@/components/ui/button';
import { DropdownLabel, DropdownTrigger } from '@/components/ui/dropdown';
import { MenuItem } from '@/components/ui/menu-item';
import { MessageScroller, MessageScrollerContent } from '@/components/ui/message-scroller';
import { useActionFeedback } from '@/hooks/useActionFeedback';
import { BACK, useBackLayer } from '@/hooks/useBackLayer';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { useFinger } from '@/hooks/useMediaQuery';
import { ApiError, api, formatLocalTime, safeHttpUrl, tomorrowLocalDate } from '@/lib/api';
import { cardHeadline, cardSource, KIND_META, URGENCY_TONE } from '@/lib/card-kinds';
import { cardToast, cardToastRef } from '@/lib/cardToast';
import { closedReason } from '@/lib/closed-reason';
import {
  clearScopedDraft,
  readScopedDraft,
  scopedDraftKey,
  sha256Hex,
  simpleTextHash,
  writeScopedDraft,
} from '@/lib/draft-store';
import { isOverlayTarget, isPlainKey, isTypingTarget } from '@/lib/key-scope';
import {
  ensureShortcutGuardInstalled,
  isShortcutSuppressedAfterInvoluntaryBlur,
  notifyEditableContainerUnmounting,
} from '@/lib/shortcut-guard';
import { openThread, type Source } from '@/lib/environments-api';
import { pr11Api } from '@/lib/pr11-api';
import type { ProviderCatalogEntry } from '@/lib/pr11-types';
import { useCanReach } from '@/lib/reach';
import { spring } from '@/lib/springs';
import type { DashboardSnapshot, InboxCard, Priority, RunFailure, ThreadMessageItem, TrackerItem } from '@/lib/types';
import { getUrgencyLevel } from '@/lib/urgency';
import { cn } from '@/lib/utils';
import { useThreadTimeline } from './useThreadTimeline';

const HIDE_TITLE = "Why didn't this need you?";
const STATUS_LABELS: Record<InboxCard['status'], string> = {
  open: 'Open',
  snoozed: 'Snoozed',
  done: 'Done',
  hidden: 'Hidden',
};

const trackerName = (item: TrackerItem) => (item.source === 'plane' ? 'Plane' : 'Linear');

function toChatMessage(item: ThreadMessageItem): ChatMessage {
  const operator =
    isOperatorTurn(item) ||
    (item.role === 'user' && item.createdBy === null && item.deliveryState === 'queued');
  return {
    id: item.id,
    side: operator ? 'out' : 'in',
    sender: operator ? 'You' : item.role === 'assistant' ? 'Agent' : 'System',
    sentAt: item.createdAt,
    text: item.text,
    truncated: item.truncated,
    delivery: operator ? (item.deliveryState === 'queued' ? 'queued' : 'read') : undefined,
  };
}

/**
 * The conversation as the detail pane shows it: the thread's recent messages with the ask
 * marked, or the ask alone from the card when the thread cannot be read. The ask is found by
 * its message id, then by the nearest agent message in time, and its closing status block is
 * dropped because the decision list below already carries it. On a draft card the draft has a
 * bubble of its own, so the ask does not repeat that text.
 *
 * The card of a paired machine (`linked`) has no decision list yet, so its closing block stays. It names
 * no message for what T3 asks or says by itself, such as that a run failed, and those words stand on their own.
 * An answer to it is for the words of the card, so its ask says those, whatever the thread says by now.
 */
export function buildCardChat(
  card: Pick<InboxCard, 'id' | 'askMessageId' | 'askCreatedAt' | 'body' | 'summary' | 'kind'>,
  items: ThreadMessageItem[],
  opts: { askFullText?: string | null; draftText?: string | null; originalDraft?: string | null; linked?: boolean } = {}
): ChatMessage[] {
  const out = items.map(toChatMessage);
  const showsDraft = card.kind === 'outbound_draft' && typeof opts.draftText === 'string';
  const askText = (raw: string) => {
    const stripped = opts.linked ? raw : stripClosingBlock(raw);
    const withoutDraft = showsDraft && opts.originalDraft ? stripDraftBlock(stripped, opts.originalDraft) : stripped;
    if (withoutDraft.trim()) return withoutDraft;
    // A closing-block-only message has no prose above NEEDS YOU; keep the raw/summary text so
    // the ask bubble never renders empty.
    const fallback = raw.trim() || card.summary.trim();
    return showsDraft && opts.originalDraft ? stripDraftBlock(fallback, opts.originalDraft) : fallback;
  };
  let askIndex = card.askMessageId ? items.findIndex((m) => m.id === card.askMessageId) : -1;
  // Only fall back to timestamp proximity when the card has no known askMessageId. When an
  // askMessageId is known but pushed off the first history page by newer progress notes, never
  // hijack an unrelated progress note as the ask — fall through to the stored ask body instead.
  if (askIndex === -1 && !card.askMessageId && !opts.linked && items.length > 0) {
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
      text: askText(opts.askFullText ?? ((opts.linked && card.body?.trim()) || source.text)),
      truncated: opts.askFullText ? false : source.truncated,
    };
  } else {
    // Why a run failed is T3's own word. Cards that closed before they said why have the last words of the thread.
    const fromT3 = opts.linked && card.kind === 'failed_run' && !card.askMessageId && card.body?.startsWith(RUN_STOPPED);
    const ask: ChatMessage = {
      id: `ask:${card.id}`,
      side: 'in',
      sender: fromT3 ? 'T3' : 'Agent',
      sentAt: card.askCreatedAt,
      text: askText(card.body?.trim() ? card.body : card.summary),
      asWritten: fromT3,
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

/** When the limit that stopped a run ends, and whether the agent goes on by itself then. */
function limitLine({ limitEndsAt, goesOn }: RunFailure, nowMs: number): string | null {
  if (!limitEndsAt) return null;
  const at = formatLocalTime(limitEndsAt);
  if (Date.parse(limitEndsAt) <= nowMs) return `The limit ended on ${at}.`;
  return goesOn ? `T3 has the agent go on by itself on ${at}, when the limit ends.` : `The limit ends on ${at}.`;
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
  providerCatalog?: ProviderCatalogEntry[];
  onRefreshCatalog?: (force?: boolean) => void;
  /** Suggests connecting a tool the card mentions, once, until it is connected or dismissed. */
  connectorNudges?: ConnectorNudges | null;
  onOpenComms?: (id: string) => void;
  onOpenConnectors?: (toolId: string) => void;
}

export function buildCardStatusGuard(
  card: Pick<InboxCard, 'status' | 'updatedAt' | 'askMessageId'>
): {
  expectedStatus: InboxCard['status'];
  expectedUpdatedAt: string;
  expectedAskMessageId: string | null;
} {
  return {
    expectedStatus: card.status,
    expectedUpdatedAt: card.updatedAt,
    expectedAskMessageId: card.askMessageId ?? null,
  };
}

/**
 * Undo takes back what this press did to the card, and nothing done to it since. It names no ask: the agent
 * may have asked the same again while the card was away, and the card then comes back with the ask that
 * waits now.
 */
export function buildUndoCardStatusGuard(
  card: Pick<InboxCard, 'id'>,
  expectedStatusFallback: InboxCard['status'],
  snapshot: DashboardSnapshot
): {
  expectedStatus: InboxCard['status'];
  expectedResolutionNote?: string | null;
  expectedSnoozedUntil?: string | null;
} {
  const updated = snapshot.cards.find((c) => c.id === card.id);
  return updated
    ? { expectedStatus: updated.status, expectedResolutionNote: updated.resolutionNote ?? null, expectedSnoozedUntil: updated.snoozedUntil ?? null }
    : { expectedStatus: expectedStatusFallback };
}

/**
 * One card, as three stacked rows that never overlap: a responsive header with the card's actions,
 * the conversation with the ask opened in full, and a dock with the decisions and the reply
 * field. On a phone the decisions stand in the conversation, and the dock keeps the reply field
 * with the answers that are ready. Mount it with `key={card.id}` so each card starts from its own state.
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
  providerCatalog = [],
  onRefreshCatalog,
  connectorNudges = null,
  onOpenComms,
  onOpenConnectors,
}: CardDetailProps) {
  const open = card.status === 'open';
  /** The paired machine that brings the card. Null for a card that this computer reads by itself. */
  const source = (card.metadata.environment as Source | undefined) ?? null;
  const { environmentName, stale = false } = card as Partial<Source>;
  const phone = usePhoneLayout();
  const touch = useFinger();
  const nudge = useMemo(
    () =>
      open && connectorNudges && onOpenConnectors && card.kind !== 'linked_item'
        ? connectorNudges.match([card.title, card.summary, card.body, ...card.items.map((item) => item.ask)].join('\n'))
        : null,
    [open, connectorNudges, onOpenConnectors, card.kind, card.title, card.summary, card.body, card.items]
  );
  const level = getUrgencyLevel(card, nowMs);
  const actions = useActionFeedback();
  const online = useCanReach();
  const toastLink = useMemo(() => cardToastRef(card), [card]);
  const runtimeRequest = useMemo(
    () => (card.metadata.environment ? null : parseT3RuntimeRequest(card.metadata)),
    [card.metadata]
  );
  const snapshotActiveRun = useMemo(() => {
    if (!card.threadId) return null;
    return (
      snapshot.activeRunsByThread?.[card.threadId] ??
      snapshot.workstreams.find((w) => w.threadId === card.threadId)?.activeRun ??
      null
    );
  }, [card.threadId, snapshot.activeRunsByThread, snapshot.workstreams]);
  const [awaitingReplySince, setAwaitingReplySince] = useState<number | null>(null);
  const timeline = useThreadTimeline(card.threadId, card.askMessageId ?? null, {
    snapshotActiveRun,
    awaitingReply: awaitingReplySince !== null,
  });
  const { refresh: refreshTimeline } = timeline;
  const wasStale = useRef(stale);
  useEffect(() => {
    if (wasStale.current === stale) return;
    wasStale.current = stale;
    // While the machine is away the reads fail, and the page says why. As soon as it is back they work again.
    void refreshTimeline();
  }, [stale, refreshTimeline]);
  const decision = useDecisionDraft(card);
  const cardRef = useRef(card);
  cardRef.current = card;
  const decisionRef = useRef(decision);
  decisionRef.current = decision;
  const knownMessageIds = useMemo(() => timeline.messages.map((m) => m.id), [timeline.messages]);
  const detailRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<PromptComposerHandle | null>(null);
  const answersRef = useRef<HTMLDivElement | null>(null);
  const [sendSlot, setSendSlot] = useState<HTMLDivElement | null>(null);
  const mountedDetailRef = useRef(true);
  useEffect(() => {
    mountedDetailRef.current = true;
    return () => {
      mountedDetailRef.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    const node = detailRef.current;
    return () => {
      notifyEditableContainerUnmounting(node);
    };
  }, []);

  const lastClearedDecisionDraftRef = useRef<{ cardId: string; draft: DecisionDraft } | null>(null);
  const handledDecisionConflictIdsRef = useRef<Set<string>>(new Set());
  const [decisionConflict, setDecisionConflict] = useState<{
    cardId: string;
    askMessageId: string | null;
    message: string;
    keptUnansweredCount: number;
    /** Something typed is in the reply box now. */
    keptNote: boolean;
    nonRetryable?: boolean;
  } | null>(null);

  const clearAfterEnqueueRef = useRef<() => void>(() => undefined);
  const restoreFilesRef = useRef<(files: File[]) => void>(() => undefined);
  const unconfirmedFromQueueRef = useRef<(payload: QueueDispatchPayload, startedAt: number) => void>(() => undefined);
  const deliveredFromQueueRef = useRef<(payload: QueueDispatchPayload) => void>(() => undefined);

  const messageQueue = useMessageQueue({
    card,
    timelineMessages: timeline.messages,
    activeRun: timeline.activeRun,
    hasQueuedMessages: timeline.hasQueuedMessages,
    disableInternalPolling: true,
    online,
    onClearComposer: () => {
      lastClearedDecisionDraftRef.current = { cardId: card.id, draft: decisionRef.current.draft };
      decision.clear();
      clearAfterEnqueueRef.current();
    },
    onRestoreDraft: (text, files, decisions, attachments, opts) => {
      // Preserve any separate unsent text already typed in the composer rather than overwriting it,
      // unless switching directly from editing another queued bubble.
      const liveCard = cardRef.current;
      const liveDecision = decisionRef.current;
      const existing = liveDecision.draft.note.trim();
      const merged =
        !opts?.replaceExisting && existing && existing !== text.trim()
          ? `${text}\n\n${existing}`
          : text;
      // A bubble written for an older ask comes back marked; text added to kept text keeps its mark.
      const fromOlderAsk =
        opts?.expectedAskMessageId !== undefined && (opts.expectedAskMessageId ?? null) !== (liveCard.askMessageId ?? null);
      const mark = fromOlderAsk ? { askChanged: 'text' as const } : { keepAskChanged: merged !== text };
      // Text from an older ask takes the question shown now, as text kept across an ask does.
      if (opts?.expectedQuestionsHash !== undefined && !fromOlderAsk) {
        liveDecision.setNote(merged, { baseQuestionsHash: opts.expectedQuestionsHash, ...mark });
      } else {
        liveDecision.setNote(merged, mark);
      }
      if (Array.isArray(decisions) && decisions.length > 0) {
        liveDecision.restoreSelections(decisions, {
          replaceExisting: opts?.replaceExisting,
          baseDefaults: opts?.decisionBaseDefaults,
        });
      }
      if (files.length > 0) {
        restoreFilesRef.current(files);
      } else if (Array.isArray(attachments) && attachments.length > 0) {
        cardToast.warning('Re-attach files before resending', {
          ...cardToastRef(liveCard),
          description: `${attachments.length} previously attached ${attachments.length === 1 ? 'file was' : 'files were'} not preserved across page reload.`,
        });
      }
      composerRef.current?.focus();
    },
    onUnconfirmedTimeout: (payload, startedAt) => {
      unconfirmedFromQueueRef.current(payload, startedAt);
    },
    onDelivered: (payload) => {
      setDecisionConflict(null);
      deliveredFromQueueRef.current(payload);
    },
    onSnapshot,
    onRefreshTimeline: timeline.refresh,
  });

  // Two-tab stale decision conflict recovery: when POST /api/cards/:id/decide rejects with 409,
  // refresh /api/snapshot immediately, surface a clear conflict alert/toast ("nothing was sent"),
  // render Tab B's confirmed answers without keeping them reopened, and preserve Tab A's staged
  // choices for items that are STILL unanswered after the refresh. The refused message leaves the
  // queue once its words are back on the card. Until then a reload or another card loses nothing:
  // the pane finds the message there when it opens again.
  useEffect(() => {
    const failedConflict = messageQueue.items.find(
      (item) =>
        item.delivery === 'failed' &&
        item.errorStatus === 409 &&
        !item.timedOut &&
        item.payload.kind === 'decide' &&
        !handledDecisionConflictIdsRef.current.has(item.id)
    );
    if (!failedConflict) return;
    handledDecisionConflictIdsRef.current.add(failedConflict.id);
    const conflictCardId = card.id;
    const conflictAskId = card.askMessageId ?? null;
    const cleared = lastClearedDecisionDraftRef.current?.cardId === conflictCardId ? lastClearedDecisionDraftRef.current : null;
    const submittedDecisions = failedConflict.payload.decisions ?? [];
    const submittedNote = failedConflict.text;
    const submittedFiles = failedConflict.payload.files ?? [];
    const detailMessage =
      failedConflict.errorMessage && !/^HTTP 409$/i.test(failedConflict.errorMessage)
        ? failedConflict.errorMessage
        : 'Another tab or sync already answered or updated one or more items on this card.';

    const isNonRetryable = failedConflict.nonRetryable === true;
    setDecisionConflict({
      cardId: conflictCardId,
      askMessageId: conflictAskId,
      message: detailMessage,
      keptUnansweredCount: 0,
      keptNote: false,
      nonRetryable: isNonRetryable,
    });
    cardToast.warning(
      isNonRetryable ? 'Check original thread in T3' : 'Decision conflict — nothing was sent',
      {
        ...toastLink,
        description: isNonRetryable ? detailMessage : `${detailMessage} Refreshed the latest answers.`,
      }
    );

    const look = api.getSnapshot().then((fresh) => {
      onSnapshot(fresh);
      return fresh.cards.find((c) => c.id === conflictCardId);
    });
    void look.catch(() => undefined).then((seen) => {
      const refused = getCardOutboxItems(conflictCardId).some((item) => item.id === failedConflict.id && item.delivery === 'failed');
      if (!refused || !mountedDetailRef.current || cardRef.current.id !== conflictCardId) return;
      const freshCard = seen ?? cardRef.current;
      const reconciled = reconcileDecisionDraftAfterConflict({
        currentDraft: decisionRef.current.draft,
        previousDraft: cleared?.draft,
        submittedDecisions,
        submittedNote,
        submittedAskId: failedConflict.payload.expectedAskMessageId,
        submittedItems: failedConflict.payload.itemNumbers?.map((itemNumber) => ({ itemNumber })) ?? card.items,
        refreshedCard: freshCard,
      });
      decisionRef.current.replaceDraft(reconciled);
      if (submittedFiles.length > 0 && freshCard.status === 'open') {
        restoreFilesRef.current(submittedFiles);
      }
      messageQueue.cancelQueued(failedConflict.id);
      const keptUnansweredCount = Object.values(reconciled.rows).filter(
        (row) => row.choice !== null || row.text.trim().length > 0
      ).length;
      setDecisionConflict((prev) =>
        prev && prev.cardId === conflictCardId
          ? { ...prev, askMessageId: freshCard.askMessageId ?? null, keptUnansweredCount, keptNote: reconciled.note.trim() !== '' }
          : prev
      );
    });
  }, [messageQueue.items, messageQueue.cancelQueued, card, onSnapshot, toastLink]);

  useEffect(() => {
    setDecisionConflict((prev) =>
      prev && (prev.cardId !== card.id || prev.askMessageId !== (card.askMessageId ?? null)) ? null : prev
    );
  }, [card.id, card.askMessageId]);

  useEffect(() => {
    setAwaitingReplySince(messageQueue.agentWorking ? messageQueue.agentWorkingSince : null);
  }, [messageQueue.agentWorking, messageQueue.agentWorkingSince]);

  const siblingAskSummaries = useMemo(() => {
    if (!card.threadId) return [];
    const out: string[] = [];
    for (const other of snapshot.cards) {
      if (other.id === card.id || other.threadId !== card.threadId || other.status !== 'open') continue;
      const base = (other.summary || other.title || '').trim();
      if (base) out.push(base);
      for (const it of other.items ?? []) {
        if (it?.ask?.trim()) out.push(it.ask.trim());
      }
    }
    return out;
  }, [card.id, card.threadId, snapshot.cards]);

  const reply = useCardReply({
    card,
    decision,
    onSnapshot,
    onSent: timeline.refresh,
    knownMessageIds,
    timelineReady: timeline.state === 'ready',
    includeAskContext: Boolean(card.threadId) && needsReplyContext(
      card,
      hasMultipleDecisionAsksInPlay(decision.rows, decision.selections) ||
        siblingAskSummaries.length > 0,
      timeline.messages.findLast((m) => m.role === 'assistant')?.createdAt
    ),
    siblingAskSummaries,
    queue: messageQueue,
    lanes: snapshot.lanes,
  });
  clearAfterEnqueueRef.current = reply.clearDraftAfterEnqueue;
  restoreFilesRef.current = reply.setFiles;
  unconfirmedFromQueueRef.current = reply.recordUnconfirmedFromQueue;
  deliveredFromQueueRef.current = reply.recordDeliveredFromQueue;

  // ── Outbound draft: edited here, persisted across card/tab/workspace switches, never sent by the app ──
  const originalDraft = typeof card.metadata.draftBody === 'string' ? card.metadata.draftBody.trim() : '';
  const serverDraftBody =
    originalDraft ||
    (typeof card.metadata.draftText === 'string' ? card.metadata.draftText.trim() : '') ||
    (card.body ?? '');
  const originalDraftHash = useMemo(() => simpleTextHash(originalDraft), [originalDraft]);
  const draftStorageKey = useMemo(
    () => scopedDraftKey(card.workspace, 'card-draft', card.id),
    [card.workspace, card.id]
  );
  const draftId =
    typeof card.metadata.draftId === 'string' && card.metadata.draftId.trim()
      ? card.metadata.draftId.trim()
      : typeof card.metadata.commsId === 'string' && card.metadata.commsId.trim()
        ? card.metadata.commsId.trim()
        : null;
  // Match server `cardDraft()` metadata extraction verbatim (never substitute card.sender / card.channel
  // into expectedDraftContact / expectedDraftChannel, otherwise an unchanged unstructured draft returns 409).
  const draftMetaContact =
    typeof card.metadata.draftContact === 'string'
      ? card.metadata.draftContact
      : typeof card.metadata.recipient === 'string'
        ? card.metadata.recipient
        : typeof card.metadata.contact === 'string'
          ? card.metadata.contact
          : null;
  const draftMetaChannel =
    typeof card.metadata.draftChannel === 'string' ? card.metadata.draftChannel : null;
  const draftContact = draftMetaContact ?? card.sender;
  const draftChannel = draftMetaChannel ?? card.channel;
  const cardDraftConfirmKey = `${card.id}:${draftId ?? ''}:${draftMetaContact ?? ''}:${draftMetaChannel ?? ''}:${card.askMessageId ?? ''}:${simpleTextHash(serverDraftBody)}`;
  const cardDraftIdentityRef = useRef({
    cardId: card.id,
    draftId,
    draftContact: draftMetaContact,
    draftChannel: draftMetaChannel,
    askMessageId: card.askMessageId ?? null,
    draftBody: serverDraftBody,
    confirmKey: cardDraftConfirmKey,
  });
  cardDraftIdentityRef.current = {
    cardId: card.id,
    draftId,
    draftContact: draftMetaContact,
    draftChannel: draftMetaChannel,
    askMessageId: card.askMessageId ?? null,
    draftBody: serverDraftBody,
    confirmKey: cardDraftConfirmKey,
  };
  const activeSendingItem = useMemo(
    () => messageQueue.items.find((entry) => entry.delivery === 'sending') ?? null,
    [messageQueue.items]
  );
  const [sendingNowMs, setSendingNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!activeSendingItem) return;
    setSendingNowMs(Date.now());
    const id = window.setInterval(() => setSendingNowMs(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, [activeSendingItem?.id]);
  const activeSendingStartedAt = activeSendingItem
    ? activeSendingItem.payload.startedAt ?? Date.parse(activeSendingItem.createdAt)
    : null;
  const activeSendingSlow = Boolean(
    activeSendingStartedAt !== null &&
      Number.isFinite(activeSendingStartedAt) &&
      sendingNowMs - activeSendingStartedAt >= 12_000
  );

  // Over a paired link a draft is not read apart from the message, so it stays in the agent's words.
  const isDraftCard = card.kind === 'outbound_draft' && !source;
  const [draftState, setDraftState] = useState<{ text: string; sourceChanged: boolean }>(() => {
    const saved = readScopedDraft(draftStorageKey, originalDraftHash);
    if (saved) return { text: saved.value, sourceChanged: saved.sourceChanged };
    return { text: originalDraft, sourceChanged: false };
  });
  const draftText = draftState.text;
  const draftSourceChanged = draftState.sourceChanged;

  const setDraftText = useCallback(
    (next: string) => {
      setDraftState({ text: next, sourceChanged: false });
      writeScopedDraft(draftStorageKey, next, originalDraftHash, originalDraft);
    },
    [draftStorageKey, originalDraftHash, originalDraft]
  );

  // When the upstream draft body updates in place, preserve unsaved edits and flag the change cleanly.
  const prevOriginalDraftRef = useRef<{ key: string; hash: string }>({
    key: draftStorageKey,
    hash: originalDraftHash,
  });
  useEffect(() => {
    if (
      prevOriginalDraftRef.current.key === draftStorageKey &&
      prevOriginalDraftRef.current.hash === originalDraftHash
    ) {
      return;
    }
    prevOriginalDraftRef.current = { key: draftStorageKey, hash: originalDraftHash };
    const saved = readScopedDraft(draftStorageKey, originalDraftHash);
    if (saved) {
      setDraftState({ text: saved.value, sourceChanged: saved.sourceChanged });
    } else {
      setDraftState({ text: originalDraft, sourceChanged: false });
    }
  }, [draftStorageKey, originalDraftHash, originalDraft]);

  // ── The ask, in full. The list endpoint cuts very long messages, the ask is never cut. ──
  const [askFull, setAskFull] = useState<{ id: string; words: string; text: string } | null>(null);
  const [askFullFailedId, setAskFullFailedId] = useState<string | null>(null);
  const [askFullRetryNonce, setAskFullRetryNonce] = useState(0);
  const askItem = card.askMessageId ? timeline.messages.find((m) => m.id === card.askMessageId) : undefined;
  const { loadMessage } = timeline;
  // An answer to a linked card is for all the words its card stands for. The agent can change them in place, also in the
  // middle, which such a card leaves out of a very long ask and names by a hash.
  const linked = source !== null;
  const askWords = source?.textHash ?? card.body;
  const askCut = Boolean(askItem && (linked ? source.textHash : askItem.truncated));
  const askFullText = askFull && askFull.id === card.askMessageId && askFull.words === askWords ? askFull.text : null;
  useEffect(() => {
    if (!askItem || !askCut || askFullText !== null) return;
    let live = true;
    setAskFullFailedId((prev) => (prev === askItem.id ? null : prev));
    loadMessage(askItem.id)
      .then(({ text, textHash }) => {
        if (!live) return;
        // For a moment the thread can have other words than the card, and an answer would not be for those.
        const fits = !linked || textHash === askWords;
        if (fits) setAskFull({ id: askItem.id, words: askWords, text });
        setAskFullFailedId(fits ? null : askItem.id);
      })
      .catch(() => {
        if (live) setAskFullFailedId(askItem.id);
      });
    return () => {
      live = false;
    };
  }, [askItem?.id, askCut, linked, askWords, askFullText, askFullRetryNonce, loadMessage]);

  const chat = useMemo(
    () =>
      buildCardChat(card, timeline.messages, {
        askFullText,
        draftText: isDraftCard ? draftText : null,
        originalDraft: isDraftCard ? originalDraft : null,
        linked,
      }),
    [card, timeline.messages, askFullText, isDraftCard, draftText, originalDraft, linked]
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
    const place = phone ? placeKeeper(viewport, () => detailRef.current?.clientHeight ?? 0) : null;
    // A card laid out behind the list has no size to align in, so it finds its ask when it is first shown
    let unseen = viewport.clientHeight === 0;
    const observer = new ResizeObserver(() => {
      if (unseen && viewport.clientHeight > 0) {
        unseen = false;
        settleUntil.current = performance.now() + 1500;
      }
      const settling = performance.now() < settleUntil.current;
      if (settling) alignAsk();
      place?.resized(!settling);
    });
    observer.observe(content);
    observer.observe(viewport);
    const release = (event: Event) => {
      settleUntil.current = 0;
      if (event.type === 'pointerdown') place?.pressed(event.target);
    };
    const onScroll = () => place?.note();
    const options = { passive: true } as const;
    viewport.addEventListener('scroll', onScroll, options);
    viewport.addEventListener('wheel', release, options);
    viewport.addEventListener('touchstart', release, options);
    viewport.addEventListener('pointerdown', release, options);
    viewport.addEventListener('keydown', release);
    return () => {
      observer.disconnect();
      viewport.removeEventListener('scroll', onScroll);
      viewport.removeEventListener('wheel', release);
      viewport.removeEventListener('touchstart', release);
      viewport.removeEventListener('pointerdown', release);
      viewport.removeEventListener('keydown', release);
    };
  }, [card.id, timeline.epoch, alignAsk, phone]);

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
  /** The sheet with every action but Done, on a phone. */
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    // A turned tablet has no such sheet, and turning it back must not bring it up again
    if (!phone) setMoreOpen(false);
  }, [phone]);
  const hideInputRef = useRef<HTMLInputElement | null>(null);

  const refreshLatestSnapshot = useCallback(async () => {
    try {
      onSnapshot(await api.getSnapshot());
    } catch {
      // Regular poll or SSE will catch up.
    }
  }, [onSnapshot]);

  const handleCardMutationError = useCallback(
    (fallbackTitle: string, err: unknown) => {
      if (err instanceof ApiError && err.status === 409) {
        cardToast.warning('Card changed in another tab or sync', {
          ...toastLink,
          description:
            err.message || 'This card was updated elsewhere. Loaded the latest state.',
        });
        void refreshLatestSnapshot();
        return;
      }
      cardToast.error(fallbackTitle, {
        ...toastLink,
        description: err instanceof Error ? err.message : 'Request failed',
      });
    },
    [toastLink, refreshLatestSnapshot]
  );

  const markDone = useCallback(async () => {
    await actions.runAction(
      'header:done',
      'done',
      async () => {
        const res = await api.setCardStatus(card.id, 'done', {
          note: 'marked_done_in_inbox',
          ...buildCardStatusGuard(card),
        });
        const undoGuard = buildUndoCardStatusGuard(card, 'done', res.snapshot);
        onSnapshot(res.snapshot);
        cardToast('Marked done', {
          ...toastLink,
          description: card.summary.slice(0, 80),
          action: {
            label: 'Undo',
            onAction: async () => {
              try {
                const back = await api.setCardStatus(card.id, 'open', undoGuard);
                onSnapshot(back.snapshot);
              } catch (err) {
                handleCardMutationError('Undo failed', err);
              }
            },
          },
        });
      },
      {
        onError: (err) => handleCardMutationError('Could not mark done', err),
      }
    );
  }, [actions, card, onSnapshot, toastLink, handleCardMutationError]);

  const setPriority = async (priority: Priority) => {
    await actions.runAction(
      'header:priority',
      priority,
      async () => {
        const res = await api.setCardPriority(card.id, priority, true, buildCardStatusGuard(card));
        onSnapshot(res.snapshot);
        cardToast.success(`Priority set to ${PRIORITY_LABELS[priority].toLowerCase()}`, {
          ...toastLink,
          description: 'Remembered for future asks from this source.',
        });
      },
      {
        onError: (err) => handleCardMutationError('Priority update failed', err),
      }
    );
  };

  const snooze = async (until: string) => {
    await actions.runAction(
      'header:snooze',
      'snooze',
      async () => {
        const res = await api.setCardStatus(card.id, 'snoozed', {
          snoozedUntil: until,
          ...buildCardStatusGuard(card),
        });
        const undoGuard = buildUndoCardStatusGuard(card, 'snoozed', res.snapshot);
        onSnapshot(res.snapshot);
        cardToast('Card snoozed', {
          ...toastLink,
          description: `Returns ${formatLocalTime(until)}`,
          action: {
            label: 'Undo',
            onAction: () =>
              api.setCardStatus(card.id, 'open', undoGuard).then(
                (back) => onSnapshot(back.snapshot),
                (err) => handleCardMutationError('Undo failed', err)
              ),
          },
        });
      },
      {
        onError: (err) => handleCardMutationError('Snooze failed', err),
      }
    );
  };

  const openHide = useCallback(() => {
    setHideKeyword(card.sender ?? card.threadTitle ?? '');
    setHideReason('');
    setHideOpen(true);
  }, [card.sender, card.threadTitle]);
  const closeHide = useCallback(() => setHideOpen(false), []);
  // On a phone the form is a sheet, which does the same.
  useBackLayer(BACK.menu, hideOpen && touch && !phone, closeHide);
  useEffect(() => {
    if (hideOpen) hideInputRef.current?.focus();
  }, [hideOpen]);

  const confirmHide = async (remember: boolean) => {
    const keyword = hideKeyword.trim();
    await actions.runAction(
      'header:hide',
      remember ? 'remember' : 'once',
      async () => {
        const res = await api.setCardStatus(card.id, 'hidden', {
          note: hideReason || 'hidden_by_operator',
          ...buildCardStatusGuard(card),
          rememberRule:
            remember && keyword
              ? {
                  matchField: card.threadId ? 'keyword' : 'sender',
                  matchValue: keyword,
                  reason: hideReason.trim() || `Skip items matching "${keyword}"`,
                  workspace: card.workspace,
                }
              : undefined,
        });
        const undoGuard = buildUndoCardStatusGuard(card, 'hidden', res.snapshot);
        setHideOpen(false);
        onSnapshot(res.snapshot);
        const createdRuleId = res.createdRuleId;
        cardToast(remember && keyword ? 'Hidden and rule remembered' : 'Card hidden', {
          ...toastLink,
          action: {
            label: 'Undo',
            onAction: async () => {
              try {
                const back = await api.setCardStatus(card.id, 'open', undoGuard);
                onSnapshot(back.snapshot);
                if (createdRuleId) {
                  const delRes = await api.deleteRule(createdRuleId);
                  onSnapshot(delRes.snapshot);
                }
              } catch (err) {
                handleCardMutationError('Undo failed', err);
              }
            },
          },
        });
      },
      {
        onError: (err) => handleCardMutationError('Hide failed', err),
      }
    );
  };

  const reopen = async () => {
    await actions.runAction(
      'header:reopen',
      'reopen',
      async () => {
        const res = await api.setCardStatus(card.id, 'open', buildCardStatusGuard(card));
        onSnapshot(res.snapshot);
        cardToast.success('Card reopened', toastLink);
      },
      {
        onError: (err) => handleCardMutationError('Reopen failed', err),
      }
    );
  };

  const [uncertainConfirmKey, setUncertainConfirmKey] = useState<string | null>(null);
  const [retryingUncertainConfirm, setRetryingUncertainConfirm] = useState(false);
  /** A question the server asked before confirming the draft: something came after it in its thread. */
  const [laterAsk, setLaterAsk] = useState<{
    cardId: string;
    confirmKey: string;
    activity: DraftLaterActivity;
    notDelivered: boolean;
  } | null>(null);
  const [sendingAnyway, setSendingAnyway] = useState(false);

  const confirmDraftSent = async (
    confirmNotDelivered = false,
    expectedConfirmKey = cardDraftConfirmKey,
    expectedDraftBody = serverDraftBody,
    expectedDraftId: string | null = draftId,
    expectedDraftContact: string | null = draftMetaContact,
    expectedDraftChannel: string | null = draftMetaChannel,
    sendAnyway?: string
  ) => {
    const liveIdentity = cardDraftIdentityRef.current;
    if (
      liveIdentity.cardId !== card.id ||
      liveIdentity.draftId !== expectedDraftId ||
      liveIdentity.draftContact !== expectedDraftContact ||
      liveIdentity.draftChannel !== expectedDraftChannel ||
      liveIdentity.askMessageId !== (card.askMessageId ?? null) ||
      liveIdentity.confirmKey !== expectedConfirmKey ||
      liveIdentity.draftBody !== expectedDraftBody
    ) {
      throw new Error('This draft changed before confirmation. Review the latest draft and slide again.');
    }
    const storageKey = `ci.cardConfirm.${card.id}.${simpleTextHash(expectedConfirmKey)}`;
    let clientRequestId: string;
    try {
      const existing = window.sessionStorage.getItem(storageKey);
      if (existing) {
        clientRequestId = existing;
      } else {
        clientRequestId = `confirm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        window.sessionStorage.setItem(storageKey, clientRequestId);
      }
    } catch {
      clientRequestId = `confirm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    }
    try {
      const res = await api.replyCard(card.id, 'Confirmed sent.', {
        expectedAskMessageId: card.askMessageId ?? null,
        expectedDraftId,
        expectedDraftContact,
        expectedDraftChannel,
        expectedDraftBody,
        expectedBodyHash: sha256Hex(expectedDraftBody),
        markDone: true,
        confirmSent: true,
        confirmNotDelivered,
        clientRequestId,
        ...(sendAnyway ? { sendAnyway } : {}),
      });
      try {
        window.sessionStorage.removeItem(storageKey);
      } catch {
        // ignore
      }
      setUncertainConfirmKey(null);
      setLaterAsk(null);
      clearScopedDraft(draftStorageKey);
      onSnapshot(res.snapshot);
      cardToast.success('Marked sent and notified thread', toastLink);
    } catch (err) {
      if (err instanceof ApiError && err.laterActivity) {
        setLaterAsk({
          cardId: card.id,
          confirmKey: expectedConfirmKey,
          activity: err.laterActivity,
          notDelivered: confirmNotDelivered,
        });
      }
      if (err instanceof ApiError && err.uncertainConfirmation) {
        setUncertainConfirmKey(storageKey);
      }
      if (
        err instanceof ApiError &&
        (err.dispatchFailedBeforeDelivery ||
          (err.status >= 400 && err.status < 500 && err.status !== 409))
      ) {
        try {
          window.sessionStorage.removeItem(storageKey);
        } catch {
          // ignore
        }
      }
      throw err;
    }
  };

  const confirmLaterAsk =
    laterAsk && laterAsk.cardId === card.id && laterAsk.confirmKey === cardDraftConfirmKey ? laterAsk : null;
  const laterQueueItem = messageQueue.items.find((item) => item.delivery === 'failed' && item.laterActivity);

  // ── Tracker triage rows ride under the ask ──
  const linkedTrackers: TrackerItem[] = useMemo(() => {
    if (card.kind !== 'tracker_triage') return [];
    const ids = new Set((card.metadata.trackerItemIds as string[] | undefined) ?? []);
    return snapshot.trackers.filter((t) => ids.has(t.id));
  }, [card.kind, card.metadata.trackerItemIds, snapshot.trackers]);

  const trackerAction = async (item: TrackerItem, action: 'close' | 'tomorrow') => {
    const key = `tracker:${item.id}`;
    const confirmLabel = action === 'close' ? 'Closed' : 'Moved to tomorrow';
    await actions.runAction(
      key,
      action,
      async () => {
        const res = await api.mutateTracker(
          item.id,
          action === 'close' ? { close: true } : { dueDate: tomorrowLocalDate() }
        );
        onSnapshot(res.snapshot);
        cardToast.success(
          action === 'close' ? `${item.issueKey} closed` : `${item.issueKey} moved to tomorrow`,
          toastLink
        );
      },
      {
        confirmLabel,
        keepConfirmed: true,
        onError: (err) => {
          cardToast.error('Tracker update failed', {
            ...toastLink,
            description: (err as Error).message,
          });
        },
      }
    );
  };

  // E done, P priority, X hide. Replying, dictating and the decision keys live in their own parts.
  useEffect(() => {
    ensureShortcutGuardInstalled();
    if (!keysEnabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === 'Escape' && hideOpen) {
        event.preventDefault();
        setHideOpen(false);
        return;
      }
      if (!isPlainKey(event) || event.shiftKey) return;
      if (isShortcutSuppressedAfterInvoluntaryBlur()) return;
      if (isTypingTarget(event.target) || isOverlayTarget(event.target)) return;
      const key = event.key.toLowerCase();
      if (key === 'e' && open) {
        event.preventDefault();
        void markDone();
      } else if (key === 'p' && open) {
        event.preventDefault();
        if (phone) return setMoreOpen(true);
        setSnoozeOpen(false);
        setPriorityOpen((value) => !value);
      } else if (key === 'x' && open) {
        event.preventDefault();
        openHide();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keysEnabled, open, hideOpen, markDone, openHide, phone]);

  // Work that would be lost by leaving the view: files, a staged lane, an edited draft.
  const busy = reply.files.length > 0 || reply.lane !== null || (isDraftCard && draftText !== originalDraft) || hideOpen;
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  const threadUrl = safeT3Link(source && card.threadLink ? openThread(card.threadLink, source) : card.threadLink);
  const isRedundantTrackerDecisions = card.kind === 'tracker_triage' && linkedTrackers.length > 0;
  // A linked account's item is answered at its service, so it offers no decision here. A paired machine's
  // card has one box for its whole answer.
  const showDecisions =
    open && !source && !isDraftCard && !isRedundantTrackerDecisions && !runtimeRequest && card.kind !== 'linked_item' && decision.rows.length > 0;

  // Decisions that still need the person: no complete answer is chosen yet, or the chosen one has to be reviewed.
  const unchosen = decision.pending.filter(
    ({ index }) => !decision.selections.some((s) => s.index === index) || decision.staleRows.some((row) => row.index === index)
  ).length;

  const submitNativeUserInput = useCallback(
    async (answers: Record<string, string>, expectedQuestionsHash: string) => {
      if (!card.threadId || !runtimeRequest || runtimeRequest.kind !== 'user_input_request') {
        throw new Error('Missing pending T3 request details');
      }
      const requestId = runtimeRequest.requestId ?? runtimeRequest.id;
      if (!requestId) {
        throw new Error('Missing pending T3 request identifier');
      }
      const clientRequestId = `pending-${simpleTextHash(
        `${card.threadId}:${requestId}:${expectedQuestionsHash}:${JSON.stringify(answers)}`
      )}`;
      const res = await pr11Api.respondPendingRequest(card.threadId, requestId, {
        answers,
        expectedQuestionsHash,
        clientRequestId,
      });
      onSnapshot(res.snapshot);
      timeline.refresh();
      if (res.resolved) {
        cardToast.success('Answer submitted to T3', toastLink);
      }
      return { resolved: res.resolved, stillPending: res.stillPending };
    },
    [card.threadId, runtimeRequest, onSnapshot, timeline, toastLink]
  );

  const canSubmitNativeUserInput = Boolean(
    card.threadId &&
      runtimeRequest?.kind === 'user_input_request' &&
      (runtimeRequest.requestId || runtimeRequest.id) &&
      runtimeRequest.questionsHash
  );
  const about = [KIND_META[card.kind].label, workspaceLabel, environmentName];
  const meta = [...about, formatLocalTime(card.askCreatedAt)].filter(Boolean).join(' · ');
  const closed = closedReason(card.resolutionNote);
  // The agent no longer waits for this one, so an opened card would close again at once.
  const over = card.status === 'done' && (card.metadata.closedByThread as { note?: string } | undefined)?.note === card.resolutionNote;
  const headerDoneBusy = actions.isBusy('header:done');
  const headerSnoozeBusy = actions.isBusy('header:snooze');
  const headerPriorityBusy = actions.isBusy('header:priority');
  const headerHideBusy = actions.isBusy('header:hide');
  const headerReopenBusy = actions.isBusy('header:reopen');
  const anyHeaderBusy = headerDoneBusy || headerSnoozeBusy || headerPriorityBusy || headerHideBusy;

  const hideWaits = actions.busyAction('header:hide');
  const hideForm: HideCardFormProps = {
    keyword: hideKeyword,
    onKeyword: setHideKeyword,
    reason: hideReason,
    onReason: setHideReason,
    waiting: hideWaits === 'once' || hideWaits === 'remember' ? hideWaits : null,
    busy: headerHideBusy,
    onHide: (remember) => void confirmHide(remember),
  };

  // What the card asks for. On a phone it stands in the conversation, after the question. Elsewhere in the dock.
  const nudgeChip = nudge && connectorNudges && onOpenConnectors && (
    <ConnectorNudgeChip
      match={nudge}
      busy={connectorNudges.busyId === nudge.connectorId}
      onConnect={onOpenConnectors}
      onDismiss={(connectorId) => void connectorNudges.dismiss(connectorId)}
      className="self-start"
    />
  );
  const draftBar = open && isDraftCard && (
    <div className="shrink-0">
      <DraftConfirmBar
        key={cardDraftConfirmKey}
        isQuietError={(error) => error instanceof ApiError && Boolean(error.laterActivity)}
        confirmKey={cardDraftConfirmKey}
        channel={draftChannel}
        contact={draftContact}
        draftText={draftText}
        onConfirm={() =>
          confirmDraftSent(
            false,
            cardDraftConfirmKey,
            serverDraftBody,
            draftId,
            draftMetaContact,
            draftMetaChannel
          )
        }
        disabled={reply.sending || retryingUncertainConfirm || sendingAnyway}
        roomy={phone}
      />
    </div>
  );
  const decisionPanel = showDecisions && (
    <DecisionPanel
      state={decision}
      disabled={reply.sending || Boolean(reply.unconfirmed) || reply.missingFiles.length > 0}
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
      phone={phone}
      sendSlot={sendSlot}
    />
  );

  return (
    <div ref={detailRef} data-card-detail data-card-id={card.id} data-card-kind={card.kind} className="relative flex min-h-0 flex-1 flex-col">
      {/* Row 1: responsive header — wraps toolbar onto a compact second row before title/meta can collapse */}
      <div className="relative shrink-0">
        {phone ? (
          <PhoneCardHead
            title={cardSource(card)}
            meta={about.filter(Boolean).join(' · ')}
            stale={stale}
            headline={cardHeadline(card)}
            level={level}
            open={open}
            priority={card.priority}
            busy={anyHeaderBusy}
            finishing={headerDoneBusy}
            threadUrl={threadUrl}
            thread={
              threadCount > 1
                ? {
                    count: threadCount,
                    filtered: threadFilterActive,
                    onToggle: () => {
                      onToggleThreadFilter();
                      onBack?.();
                    },
                  }
                : null
            }
            more={moreOpen}
            onMore={setMoreOpen}
            moreRef={moreRef}
            onBack={onBack}
            onDone={() => void markDone()}
            onSnooze={(until) => void snooze(until)}
            onPriority={(priority) => void setPriority(priority)}
            onHide={openHide}
          />
        ) : (
          <header
            data-card-header
            className="flex min-h-12 flex-wrap items-center justify-between gap-x-2.5 gap-y-1.5 border-b border-[var(--hairline)] px-3 py-1.5 sm:px-4"
          >
            <div className="flex min-w-[min(100%,220px)] flex-1 items-center gap-2.5 lg:min-w-[min(100%,240px)] xl:min-w-[min(100%,220px)]">
              {onBack && (
                <Button type="button" size="icon-compact" variant="ghost" aria-label="Back to Needs you" className="shrink-0 lg:hidden" onClick={onBack}>
                  <ArrowLeft />
                </Button>
              )}
              {open && <SignalMeter level={level} />}
              <div data-card-title-block className="min-w-[160px] flex-1">
                <h2
                  data-card-source
                  className="truncate text-[13.5px] leading-[18px] text-[var(--ink)]"
                  style={{ fontVariationSettings: '"wght" 600' }}
                >
                  {cardSource(card)}
                </h2>
                <p
                  data-card-context
                  className="flex min-w-0 items-center gap-1.5 text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]"
                >
                  <span className="truncate">{meta}</span>
                  {stale && <strong className="shrink-0 text-[var(--u-high-ink)]">Out of date</strong>}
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
            </div>

            {(threadUrl || open) && (
              <div data-card-actions className="ml-auto flex max-w-full shrink-0 items-center gap-1.5">
                {threadUrl && (
                  <Button asChild size="icon-compact" variant="ghost" aria-label="Open in T3" className="shrink-0">
                    <a href={threadUrl} target="_blank" rel="noopener noreferrer">
                      <ExternalLink />
                    </a>
                  </Button>
                )}

                {/* The glass is white unless it is given a colour: the raised surface keeps it in the theme. */}
                {open && (
                  <GlassButtonGroup aria-label="Card actions" size={touch ? 'lg' : 'sm'} className="shrink-0 bg-[var(--surface-raised)] text-[var(--ink)]">
                    <GlassButtonGroupItem
                      aria-label="Mark done"
                      title="Mark done"
                      data-action="done"
                      disabled={anyHeaderBusy}
                      onClick={() => void markDone()}
                    >
                      {headerDoneBusy ? <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden /> : <CheckCheck className="size-3.5" />}
                      <span className="ml-1.5 hidden text-[12.5px] xl:inline">Done</span>
                    </GlassButtonGroupItem>
                    <Menu size="compact" open={snoozeOpen} onOpenChange={setSnoozeOpen}>
                      <DropdownTrigger
                        render={
                          <GlassButtonGroupItem aria-label="Snooze card" title="Snooze card" data-action="snooze" disabled={anyHeaderBusy}>
                            {headerSnoozeBusy ? <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden /> : <Clock className="size-3.5" />}
                            <span className="ml-1.5 hidden text-[12.5px] xl:inline">Snooze</span>
                          </GlassButtonGroupItem>
                        }
                      />
                      <MenuContent align="end">
                        <DropdownLabel>Snooze until</DropdownLabel>
                        {SNOOZE_CHOICES.map((choice, index) => (
                          <MenuItem key={choice.label} index={index} label={choice.label} onSelect={() => void snooze(choice.until())} />
                        ))}
                      </MenuContent>
                    </Menu>
                    <Menu size="compact" open={priorityOpen} onOpenChange={setPriorityOpen}>
                      <DropdownTrigger
                        render={
                          <GlassButtonGroupItem aria-label="Set priority" title="Set priority" data-action="priority" disabled={anyHeaderBusy}>
                            {headerPriorityBusy ? <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden /> : <SlidersHorizontal className="size-3.5" />}
                            <span className="ml-1.5 hidden text-[12.5px] xl:inline">Priority</span>
                          </GlassButtonGroupItem>
                        }
                      />
                      <MenuContent align="end" checkedIndex={PRIORITIES.indexOf(card.priority)}>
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
                      </MenuContent>
                    </Menu>
                    <GlassButtonGroupItem
                      aria-label="Hide and teach"
                      title="Hide and teach"
                      data-action="hide"
                      aria-expanded={hideOpen}
                      disabled={anyHeaderBusy}
                      onClick={() => (hideOpen ? setHideOpen(false) : openHide())}
                    >
                      {headerHideBusy ? <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden /> : <EyeOff className="size-3.5" />}
                      <span className="ml-1.5 hidden text-[12.5px] xl:inline">Hide</span>
                    </GlassButtonGroupItem>
                  </GlassButtonGroup>
                )}
              </div>
            )}
          </header>
        )}

        <AnimatePresence>
          {hideOpen && !phone && (
            <motion.div
              role="dialog"
              aria-label="Hide this card"
              data-hide-dialog
              initial={{ opacity: 0, y: -6, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -4, scale: 0.98, transition: spring.fast.exit }}
              transition={spring.fast}
              className="absolute top-full right-3 z-30 mt-1 w-[min(400px,calc(100%-1.5rem))] origin-top-right rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface-raised)] p-4 shadow-[0_18px_48px_-18px_rgba(17,25,48,0.35)]"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[13.5px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>
                  {HIDE_TITLE}
                </h3>
                <span className="text-[11.5px] text-[var(--ink-tertiary)]">Optional</span>
              </div>
              <HideCardForm {...hideForm} inputRef={hideInputRef} />
            </motion.div>
          )}
        </AnimatePresence>
        {phone && (
          <PhoneSheet open={hideOpen} title={HIDE_TITLE} from={moreRef} onClose={closeHide}>
            <HideCardForm {...hideForm} roomy />
          </PhoneSheet>
        )}
      </div>

      {timeline.error && (
        <div
          role="alert"
          data-thread-state="error"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--u-high-edge)] bg-[var(--u-high-wash)] px-4 py-2 text-xs text-[var(--u-high-ink)]"
        >
          <span>
            {stale
              ? `${environmentName} cannot be reached right now.`
              : timeline.error === 'tooLong'
                ? 'This conversation is too long to show from its beginning. Open the thread in T3 to read all of it.'
                : timeline.error === 'earlier'
                  ? 'Could not load earlier messages.'
                  : timeline.error === 'refresh'
                    ? 'Could not refresh this thread.'
                    : 'Could not load thread history.'}
            {timeline.error === 'refresh' && ' Showing saved messages.'}
            {timeline.error === 'initial' && ' The current ask is still here.'}
          </span>
          {timeline.error !== 'tooLong' && (
            <Button
              type="button"
              size="compact"
              variant="secondary"
              loading={timeline.retrying}
              onClick={timeline.error === 'earlier' ? loadEarlier : () => void timeline.retry()}
            >
              Retry
            </Button>
          )}
        </div>
      )}

      {/* Rows 2 + 3: scrollable together on short landscape & narrow compact viewports so chat and Decisions never collapse or trap scroll */}
      <div
        data-card-body
        className={cn(
          'flex min-h-0 flex-1 flex-col overflow-hidden',
          !phone && '[@media(max-height:500px)]:overflow-y-auto max-sm:[@media(max-height:680px)]:overflow-y-auto'
        )}
      >
      {/* Row 2: the conversation */}
      {/* The view is placed on the ask, not pinned to the end, so the scroller does not follow. */}
      <MessageScroller
        autoScroll={false}
        label="Conversation"
        className={cn(
          'min-h-0 flex-1',
          phone && 'group/talk',
          !phone &&
            '[@media(max-height:500px)]:min-h-[120px] [@media(max-height:500px)]:max-h-[55dvh] [@media(max-height:500px)]:shrink-0 max-sm:[@media(max-height:680px)]:min-h-[120px] max-sm:[@media(max-height:680px)]:max-h-[38dvh] max-sm:[@media(max-height:680px)]:shrink-0'
        )}
        viewportClassName="px-3 pt-3 pb-4 sm:px-5"
      >
        <MessageScrollerContent
          className={cn('mx-auto w-full max-w-[820px]', phone && '[&_button]:scroll-mb-20')}
          aria-busy={timeline.state === 'loading'}
        >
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
          <FilesOn value={source && !source.thisDevice ? source.environmentName : null}>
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
                <div className="space-y-1.5">
                  {draftSourceChanged && (
                    <div
                      data-draft-source-changed
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--u-high)]/35 bg-[var(--u-high-soft)] px-2.5 py-1.5 text-[11.5px] text-[var(--u-high-ink)]"
                    >
                      <span>The draft updated in the thread. Your edits are preserved.</span>
                      <button
                        type="button"
                        onClick={() => {
                          clearScopedDraft(draftStorageKey);
                          setDraftState({ text: originalDraft, sourceChanged: false });
                        }}
                        className="font-medium underline underline-offset-2"
                      >
                        Load latest
                      </button>
                    </div>
                  )}
                  <DraftEditor value={draftText} original={originalDraft} onChange={setDraftText} label="Editable outbound draft" />
                </div>
              ) : undefined
            }
            renderFooter={(message) => {
              if (message.variant !== 'ask') return undefined;
              const blocks: ReactNode[] = [];
              const failure = card.metadata.failure as RunFailure | undefined;
              // The words of its agent do not say that T3 stopped the run after them, nor why.
              const reason = card.askMessageId && failure?.reason ? clipLine(failure.reason.split('\n', 1)[0], 300) : null;
              if (card.metadata.runFailed || reason) {
                blocks.push(
                  <p key="run-failed" data-run-failed className="mt-2 text-[12.5px] leading-[18px] text-[var(--u-urgent-ink)] [overflow-wrap:anywhere]">
                    The run stopped after this message{reason ? `: ${reason}` : '.'}
                  </p>
                );
              }
              const limit = failure && limitLine(failure, nowMs);
              if (limit) {
                blocks.push(<p key="run-limit" data-run-limit className="mt-2 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">{limit}</p>);
              }
              if (runtimeRequest) {
                blocks.push(
                  <div key="runtime-req" className="mt-3">
                    <SecretRequestBanner
                      request={runtimeRequest}
                      scopeKey={`${card.workspace}::${card.id}`}
                      threadLink={card.threadLink}
                      disabled={!open || !online}
                      onSubmitAnswers={canSubmitNativeUserInput ? submitNativeUserInput : undefined}
                      onInsertIntoComposer={(answer) => {
                        const existing = decision.draft.note.trim();
                        const next = existing ? `${existing}\n${answer}` : answer;
                        decision.setNote(next, { keepAskChanged: true });
                        composerRef.current?.focus();
                      }}
                    />
                  </div>
                );
              }
              if (linkedTrackers.length > 0) {
                blocks.push(
                  <div key="trackers" data-tracker-triage className="mt-3 border-t border-[var(--hairline)] pt-2.5">
                    <p className="text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">
                      {linkedTrackers.every((item) => item.readOnly)
                        ? `Due items. Change them in ${[...new Set(linkedTrackers.map(trackerName))].join(' and ')}.`
                        : 'Due items ready for one-tap triage'}
                    </p>
                    <ul className="mt-1.5 space-y-1">
                      {linkedTrackers.map((item) => {
                        const tKey = `tracker:${item.id}`;
                        const busy = actions.busyAction(tKey);
                        const confirmed = actions.getConfirmation(tKey);
                        const tracker = trackerName(item);
                        const openUrl = safeHttpUrl(item.url);
                        return (
                          <li key={item.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-1 rounded-lg bg-[var(--surface-raised)] px-2.5 py-1.5">
                            <span className="font-mono text-[11.5px] text-[var(--ink-secondary)]">{item.issueKey}</span>
                            {/* The title keeps room for its words, and what does not fit beside it goes on the next line. */}
                            <span className="min-w-0 flex-[1_1_10rem] text-[12.5px] wrap-anywhere text-[var(--ink)]">{item.title}</span>
                            <span className={`text-[11.5px] ${item.isOverdue ? 'text-[var(--u-urgent-ink)]' : 'text-[var(--ink-tertiary)]'}`}>
                              {item.stateName}
                              {item.dueDate ? ` · due ${item.dueDate}` : ''}
                            </span>
                            {confirmed ? (
                              <ToneBadge
                                tone="ok"
                                data-tracker-confirmed={item.id}
                                icon={<Check className="size-3" strokeWidth={2.5} aria-hidden />}
                              >
                                {confirmed.label}
                              </ToneBadge>
                            ) : item.readOnly ? (
                              openUrl && (
                                <Button asChild size="compact" variant="secondary" trailingIcon={ExternalLink}>
                                  <a href={openUrl} target="_blank" rel="noopener noreferrer" aria-label={`Open in ${tracker}, ${item.issueKey}`} data-tracker-open={item.id}>
                                    Open in {tracker}
                                  </a>
                                </Button>
                              )
                            ) : (
                              <span className="flex gap-2">
                                <Button
                                  type="button"
                                  size="compact"
                                  variant="tertiary"
                                  loading={busy === 'tomorrow'}
                                  disabled={Boolean(busy)}
                                  onClick={() => void trackerAction(item, 'tomorrow')}
                                >
                                  Tomorrow
                                </Button>
                                <Button
                                  type="button"
                                  size="compact"
                                  variant="secondary"
                                  loading={busy === 'close'}
                                  disabled={Boolean(busy)}
                                  onClick={() => void trackerAction(item, 'close')}
                                >
                                  Close
                                </Button>
                              </span>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              }
              const commsId = card.metadata.commsId;
              if (card.kind === 'linked_item' && typeof commsId === 'string' && onOpenComms) {
                blocks.push(
                  <Button key="reply" className="mt-3" size="compact" variant="secondary" onClick={() => onOpenComms(commsId)}>
                    Reply in Comms
                  </Button>
                );
              }
              return blocks.length > 0 ? <>{blocks}</> : undefined;
            }}
          />
          </FilesOn>
          <OptimisticChatRows
            items={messageQueue.items}
            paused={messageQueue.paused}
            editingItemId={messageQueue.editingItemId}
            agentWorking={messageQueue.agentWorking || Boolean(timeline.activeRun)}
            activeRun={timeline.activeRun}
            workingStartedAt={
              timeline.activeRun?.startedAt ??
              (messageQueue.agentWorkingSince
                ? new Date(messageQueue.agentWorkingSince).toISOString()
                : null)
            }
            onRetry={messageQueue.retryItem}
            // The box of a linked card sends for itself and leaves these as they are, so their words would go out twice.
            onEdit={source ? undefined : messageQueue.editItem}
            onCancelEdit={messageQueue.cancelEdit}
            onCancelQueued={messageQueue.cancelQueued}
          />
          {phone && (decisionPanel || draftBar) && (
            // Off, because the log around it would read out every change a choice makes to its rows
            <div ref={answersRef} data-card-answers aria-live="off" className="mt-4 scroll-mt-2">
              {decisionPanel}
              {draftBar}
            </div>
          )}
          {phone && nudgeChip && <div className="mt-3 flex">{nudgeChip}</div>}
          {timeline.state === 'loading' && (
            <div data-thread-state="loading" className="pt-3">
              {timeline.slowLoading && (
                <div
                  role="status"
                  aria-live="polite"
                  data-thread-slow-load
                  className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--hairline)] bg-[var(--surface-subtle)] px-3 py-2 text-[12px] text-[var(--ink-secondary)]"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2
                      className="size-3.5 shrink-0 text-[var(--brand-ink)] motion-safe:animate-spin"
                      aria-hidden
                    />
                    <span>Still loading…</span>
                  </span>
                  <Button
                    type="button"
                    size="compact"
                    variant="secondary"
                    data-retry-thread-load
                    onClick={() => void timeline.retry()}
                  >
                    Retry
                  </Button>
                </div>
              )}
              <TimelineSkeleton count={3} label="Loading the rest of the thread" />
            </div>
          )}
        </MessageScrollerContent>
        {phone ? (
          <WaitsBelow
            label={waitsBelow({ decisions: showDecisions ? unchosen : 0, draft: open && isDraftCard })}
            target={answersRef}
          />
        ) : (
          <JumpToLatest />
        )}
      </MessageScroller>

      {reply.missingFiles.length > 0 && (
        <div className="shrink-0 px-3 pt-2.5 sm:px-5">
          <Banner role="alert" status="warning" size="compact" className="mx-auto max-w-[820px]" data-missing-attachments>
            <BannerTitle>Reloading cleared your attachments</BannerTitle>
            <BannerDescription className="max-h-16 overflow-y-auto [overflow-wrap:anywhere]">
              Reattach {reply.missingFiles.map((item) => item.name).join(', ')} or remove the missing files before sending.
            </BannerDescription>
            <BannerActions>
              <BannerAction variant="secondary" onClick={reply.dismissMissingFiles}>
                Remove missing files
              </BannerAction>
            </BannerActions>
          </Banner>
        </div>
      )}

      {/* Row 3: decisions and the reply field, docked — bounded height keeps header, chat & Send visible */}
      <div
        data-detail-dock
        className={
          phone
            ? 'flex max-h-[62%] shrink-0 flex-col overflow-y-auto overscroll-contain border-t border-[var(--hairline)] bg-[var(--surface)] px-3 pt-2 pb-[max(8px,env(safe-area-inset-bottom))]'
            : 'flex max-h-[min(60dvh,500px)] shrink-0 flex-col border-t border-[var(--hairline)] bg-[var(--surface)] px-3 pt-2.5 pb-3 sm:px-5 [@media(max-height:500px)]:max-h-none [@media(max-height:500px)]:overflow-visible [@media(max-height:500px)]:py-2 max-sm:[@media(max-height:680px)]:max-h-none max-sm:[@media(max-height:680px)]:overflow-visible'
        }
      >
        {/* On a phone the dock scrolls, so its column keeps its height, and the padding at the foot with it */}
        <div className={cn('mx-auto flex w-full max-w-[820px] flex-col gap-2.5', phone ? 'shrink-0' : 'min-h-0')}>
          {!phone && nudgeChip}
          {!open && (
            <div
              data-reopen-bar
              className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--hairline)] bg-[var(--surface-subtle)] px-3 py-2 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]"
            >
              <span>
                Status: {STATUS_LABELS[card.status]}
                {closed ? ` · ${closed}` : ''}
                {card.snoozedUntil ? ` · until ${formatLocalTime(card.snoozedUntil)}` : ''}
              </span>
              {!over && (
                <Button
                  type="button"
                  size="compact"
                  variant="secondary"
                  leadingIcon={RotateCcw}
                  loading={headerReopenBusy}
                  disabled={headerReopenBusy}
                  onClick={() => void reopen()}
                >
                  Reopen
                </Button>
              )}
            </div>
          )}
          {open && isDraftCard && uncertainConfirmKey === `ci.cardConfirm.${card.id}.${simpleTextHash(cardDraftConfirmKey)}` && (
            <div
              role="alert"
              data-uncertain-confirm
              className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--u-high-edge)] bg-[var(--u-high-wash)] px-3 py-2 text-[12px] text-[var(--u-high-ink)]"
            >
              <span>
                A previous T3 confirmation for this draft had an uncertain outcome. Check the thread first, then retry to notify the agent without sending a client message.
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {threadUrl && (
                  <Button asChild size="compact" variant="ghost" trailingIcon={ExternalLink}>
                    <a href={threadUrl} target="_blank" rel="noopener noreferrer">
                      Open thread
                    </a>
                  </Button>
                )}
                <Button
                  type="button"
                  size="compact"
                  variant="secondary"
                  loading={retryingUncertainConfirm}
                  disabled={retryingUncertainConfirm || reply.sending}
                  onClick={async () => {
                    if (retryingUncertainConfirm) return;
                    setRetryingUncertainConfirm(true);
                    try {
                      await confirmDraftSent(true);
                    } catch (err) {
                      if (err instanceof ApiError && err.laterActivity) return;
                      cardToast.error('Not confirmed', { ...toastLink, description: (err as Error).message });
                    } finally {
                      setRetryingUncertainConfirm(false);
                    }
                  }}
                >
                  Retry T3 confirmation
                </Button>
              </div>
            </div>
          )}
          {reply.laterAsk && !laterQueueItem && (
            <div className="shrink-0">
              <LaterActivityNotice
                activity={reply.laterAsk.activity}
                mode="revise"
                busy={reply.sending}
                onSendAnyway={() => void reply.answerLaterAsk()}
                onDontSend={reply.dismissLaterAsk}
              />
            </div>
          )}
          {laterQueueItem?.laterActivity && (
            <div className="shrink-0">
              <LaterActivityNotice
                activity={laterQueueItem.laterActivity}
                mode="revise"
                onSendAnyway={() =>
                  messageQueue.retryItem(laterQueueItem.id, { sendAnyway: laterQueueItem.laterActivity!.messageId })
                }
                onDontSend={() => {
                  // Nothing was sent. Put the typed text back in an empty composer so it is not lost,
                  // also when the next sync moves the card to the newer draft's ask.
                  if (!reply.hasNote && laterQueueItem.text.trim()) {
                    const fromOlderAsk = (laterQueueItem.payload.expectedAskMessageId ?? null) !== (card.askMessageId ?? null);
                    reply.setNote(
                      laterQueueItem.text,
                      fromOlderAsk
                        ? { askChanged: 'text' }
                        : { baseQuestionsHash: laterQueueItem.payload.expectedQuestionsHash ?? undefined }
                    );
                  }
                  messageQueue.cancelQueued(laterQueueItem.id);
                }}
              />
            </div>
          )}
          {open && isDraftCard && confirmLaterAsk && (
            <div className="shrink-0">
              <LaterActivityNotice
                activity={confirmLaterAsk.activity}
                mode="send"
                busy={sendingAnyway}
                onDontSend={() => setLaterAsk(null)}
                onSendAnyway={async () => {
                  if (sendingAnyway) return;
                  setSendingAnyway(true);
                  try {
                    await confirmDraftSent(
                      confirmLaterAsk.notDelivered,
                      cardDraftConfirmKey,
                      serverDraftBody,
                      draftId,
                      draftMetaContact,
                      draftMetaChannel,
                      confirmLaterAsk.activity.messageId
                    );
                  } catch (err) {
                    if (!(err instanceof ApiError && err.laterActivity)) {
                      cardToast.error('Not confirmed', { ...toastLink, description: (err as Error).message });
                    }
                  } finally {
                    setSendingAnyway(false);
                  }
                }}
              />
            </div>
          )}
          {!phone && draftBar}
          {askCut && askFullText === null && askFullFailedId === askItem?.id && (
            <div
              role="alert"
              data-ask-full-error
              className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--u-high-edge)] bg-[var(--u-high-wash)] px-3 py-2 text-[12px] text-[var(--u-high-ink)]"
            >
              <span>The middle of this long ask was shortened and could not be loaded.</span>
              <Button
                type="button"
                size="compact"
                variant="secondary"
                data-retry-full-ask
                onClick={() => {
                  setAskFullFailedId(null);
                  setAskFullRetryNonce((n) => n + 1);
                }}
              >
                Retry full message
              </Button>
            </div>
          )}
          {decisionConflict &&
            decisionConflict.cardId === card.id &&
            decisionConflict.askMessageId === (card.askMessageId ?? null) && (
              <div
                role="alert"
                data-decision-conflict
                className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--u-high-edge)] bg-[var(--u-high-wash)] px-3 py-2 text-[12px] text-[var(--u-high-ink)]"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="font-medium">
                    {decisionConflict.nonRetryable
                      ? 'Check original thread in T3 — nothing was sent.'
                      : 'Another tab or sync already answered or updated one or more items — nothing was sent.'}
                  </p>
                  <p className="opacity-85">
                    {decisionConflict.message}
                    {decisionConflict.keptUnansweredCount > 0
                      ? ` Your draft for ${decisionConflict.keptUnansweredCount} unanswered ${decisionConflict.keptUnansweredCount === 1 ? 'item was' : 'items were'} kept.`
                      : ''}
                    {decisionConflict.keptNote ? ' What you wrote is in the reply box.' : ''}
                  </p>
                </div>
                <Button
                  type="button"
                  size="compact"
                  variant="ghost"
                  data-dismiss-decision-conflict
                  onClick={() => setDecisionConflict(null)}
                >
                  Dismiss
                </Button>
              </div>
            )}
          {phone ? <div ref={setSendSlot} className="shrink-0 empty:hidden" /> : decisionPanel}
          {source && open && <LinkedReply card={card} decision={decision} threadUrl={threadUrl} onSnapshot={onSnapshot} />}
          {!source && <div data-composer-dock className="shrink-0">
            {activeSendingItem && (
              <div
                role="status"
                aria-live="polite"
                data-composer-sending-status
                className="mb-1.5 flex items-center gap-1.5 rounded-[var(--r-sm)] border border-[var(--hairline)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-[12px] leading-[16px] text-[var(--ink-secondary)]"
              >
                <Loader2 className="size-3.5 shrink-0 text-[var(--brand-ink)] motion-safe:animate-spin" aria-hidden />
                <span className="truncate font-medium text-[var(--ink)]">
                  {activeSendingSlow
                    ? 'Sending (still waiting for T3...)'
                    : 'Sending reply to T3...'}
                </span>
              </div>
            )}
            <PromptComposer
              ref={composerRef}
              card={card}
              reply={reply}
              snapshot={snapshot}
              onSnapshot={onSnapshot}
              keysEnabled={keysEnabled}
              providerCatalog={providerCatalog}
              onRefreshCatalog={onRefreshCatalog}
              onOpenHealth={onOpenHealth}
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
          </div>}
        </div>
      </div>
      </div>
    </div>
  );
}
