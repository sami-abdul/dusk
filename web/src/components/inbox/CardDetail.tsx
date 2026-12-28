import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ArrowLeft, Check, CheckCheck, Clock, ExternalLink, EyeOff, Globe, Loader2, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { AgentWorkingRow } from '@/components/chat/AgentWorkingRow';
import { ChatThread } from '@/components/chat/ChatThread';
import { DraftEditor } from '@/components/chat/DraftEditor';
import { clipLine, draftIdsOf, isCut, needsReplyContext, RUN_STOPPED, type DraftLaterActivity } from '@dusk/shared';
import { isMessageCard } from '@dusk/shared/card-requests';
import { approvalOf } from '@dusk/shared/t3-approvals';
import { signInOf } from '@dusk/shared/t3-sign-ins';
import { CardDrafts } from '@/components/comms/CardDrafts';
import { isOperatorTurn } from '@/components/composer/reply-matching';
import type { ChatMessage } from '@/components/chat/grouping';
import { JumpToLatest } from '@/components/chat/JumpToLatest';
import { OutgoingRows } from '@/components/chat/OutgoingRows';
import { DraftConfirmBar } from '@/components/composer/DraftConfirmBar';
import { LaterActivityNotice } from '@/components/composer/LaterActivityNotice';
import { PromptComposer, type PromptComposerHandle } from '@/components/composer/PromptComposer';
import { useCardReply } from '@/components/composer/useCardReply';
import { messagesOfRow, useAnswersOnTheirWay, useOutbox } from '@/components/composer/useOutbox';
import { useSendAtOnce } from '@/components/composer/useSendAtOnce';
import { DecisionPanel } from '@/components/decision/DecisionPanel';
import { AnswerElsewhere } from '@/components/environments/EnvironmentCard';
import { MachineAway, useMachineAway } from '@/components/environments/MachineAway';
import {
  answeredElsewhere, hasReadOutbound, listsDecisions, PRIORITIES, PRIORITY_LABELS, SNOOZE_CHOICES, trackersOf, type CameAs,
} from '@/components/inbox/card-actions';
import { NewerInThread, newerInThread } from '@/components/inbox/NewerInThread';
import { OtherRows } from '@/components/inbox/OtherRows';
import { PhoneCardHead } from '@/components/inbox/PhoneCardHead';
import { SideCardHead } from '@/components/inbox/SideCardHead';
import { fieldIn, fieldKeeper, footIn, placeKeeper, showSent, whatIsAsked } from '@/components/inbox/place-keeper';
import { askedNow, hasMultipleDecisionAsksInPlay, holdsWork } from '@/components/decision/logic';
import { KeptLine } from '@/components/decision/MovedLine';
import { useDecisionDraft } from '@/components/decision/useDecisionDraft';
import { useSteadyAsk } from '@/components/decision/useSteadyAsk';
import { AnswerInComms } from '@/components/inbox/AnswerInComms';
import { InTheBrowser } from '@/components/inbox/InTheBrowser';
import { T3Approval } from '@/components/inbox/T3Approval';
import { AnswerInT3, asksInT3, questionOf, T3Question } from '@/components/inbox/T3Question';
import { T3SignIn } from '@/components/inbox/T3SignIn';
import { leftBehind } from '@/components/inbox/unsent';
import { WaitsBelow, waitsBelow } from '@/components/inbox/WaitsBelow';
import { GlassButtonGroup, GlassButtonGroupItem } from '@/components/liquid-glass/glass-button-group';
import { aboutCard, TellAgent } from '@/components/maintenance/TellAgent';
import { TimelineSkeleton } from '@/components/LoadingSkeleton';
import { InlineMarkdown } from '@/components/MarkdownText';
import { Menu, MenuContent } from '@/components/Menu';
import { AlongWithWords } from '@/components/request/AlongWithWords';
import { withCard, withOwnWords } from '@/components/request/request-chat';
import { useAgentStart } from '@/components/request/useAgentStart';
import { CopyAction } from '@/components/rich/CopyAction';
import { FilesOn } from '@/components/rich/RichContent';
import { askWords, draftWords, stripDraftBlocks } from '@/components/rich/text';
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
import { useCardKeys } from '@/hooks/useCardKeys';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { useFinger } from '@/hooks/useMediaQuery';
import { ApiError, api, failureText, formatLocalTime, safeHttpUrl, tomorrowLocalDate } from '@/lib/api';
import { cardFace, cardHeadline, cardSource, URGENCY_TONE } from '@/lib/card-kinds';
import { closeQuestions, moveCards, prioritizeCard } from '@/lib/card-moves';
import { agentState, askedOn, asksNothing } from '@/lib/card-request';
import { cardToast, cardToastRef } from '@/lib/cardToast';
import { closedReason, doneLabel, isOverInT3 } from '@/lib/closed-reason';
import {
  clearScopedDraft,
  getStagedCardAttachments,
  readScopedDraft,
  scopedDraftKey,
  sha256Hex,
  simpleTextHash,
  writeScopedDraft,
} from '@/lib/draft-store';
import { draftsOfCard } from '@/lib/comms-people';
import { notifyEditableContainerUnmounting } from '@/lib/shortcut-guard';
import type { Source } from '@/lib/environments-api';
import { openChat } from '@/lib/maintenance-chat';
import { IN_THE_BROWSER, threadWords, useOpenInT3 } from '@/lib/open-in-t3';
import { askOf, isHeld, outgoing, sendAgain, useArrived, useOutgoing } from '@/lib/outgoing';
import type { ProviderCatalogEntry } from '@/lib/pr11-types';
import { useCanReach } from '@/lib/reach';
import { letGo, unlessKept, useReading, useStaysFor } from '@/lib/still-open';
import type { DashboardSnapshot, InboxCard, Priority, RunFailure, ThreadMessageItem, TrackerItem } from '@/lib/types';
import { getUrgencyLevel, goesOnByItself, openPlacesOf, rowKey, type CardRow } from '@/lib/urgency';
import { cn } from '@/lib/utils';
import { useThreadTimeline } from './useThreadTimeline';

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
  return withOwnWords({
    id: item.id,
    side: operator ? 'out' : 'in',
    sender: operator ? 'You' : item.role === 'assistant' ? 'Agent' : 'System',
    sentAt: item.begunAt ?? item.createdAt,
    text: item.text,
    truncated: item.truncated,
    delivery: operator ? (item.deliveryState === 'queued' ? 'queued' : 'read') : undefined,
  });
}

/**
 * The conversation as the detail pane shows it: the thread's recent messages with the ask
 * marked, or the ask alone from the card when the thread cannot be read. The ask is found by
 * its message id, then by the nearest agent message in time. Its closing lines are left out when the
 * list of decisions (`listed`) says all of them. The drafts that a draft card shows by themselves
 * (`shownDrafts`) are dropped too. `draftText` is one with a bubble after the ask.
 *
 * The card of a paired machine (`linked`) names no message for what T3 asks or says by itself, such as that a
 * run failed, and those words stand on their own. An answer to it is for the words of the card, so its ask says
 * those, whatever the thread says by now.
 *
 * What T3 itself asks (`inT3`) is no message of the agent, so it always stands on its own. A card without a thread is
 * not from an agent, and names who it is `from`.
 */
export function buildCardChat(
  card: Pick<InboxCard, 'id' | 'askMessageId' | 'askCreatedAt' | 'body' | 'summary' | 'kind'>,
  items: ThreadMessageItem[],
  opts: {
    askFullText?: string | null; draftText?: string | null; shownDrafts?: readonly string[];
    linked?: boolean; listed?: InboxCard['items']; inT3?: boolean; from?: string;
  } = {}
): ChatMessage[] {
  const out = items.map(toChatMessage);
  const showsDraft = card.kind === 'outbound_draft' && typeof opts.draftText === 'string';
  const askText = (raw: string) => {
    const shown = opts.shownDrafts ?? [];
    const text = stripDraftBlocks(askWords(raw, opts.listed ?? []), shown);
    if (card.kind === 'outbound_draft' || shown.length) return draftWords(text) || card.summary.trim();
    // An ask that is nothing but its closing lines keeps them, so the bubble is never empty.
    return text.trim() ? text : stripDraftBlocks(raw.trim() || card.summary.trim(), shown);
  };
  let askIndex = card.askMessageId ? items.findIndex((m) => m.id === card.askMessageId) : -1;
  // Only fall back to timestamp proximity when the card has no known askMessageId. When an
  // askMessageId is known but pushed off the first history page by newer progress notes, never
  // hijack an unrelated progress note as the ask — fall through to the stored ask body instead.
  if (askIndex === -1 && !card.askMessageId && !opts.linked && !opts.inT3 && items.length > 0) {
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

  // The ask stands on the page before the conversation is there, and a person may already type in its bubble.
  const bubble = card.askMessageId ?? `ask:${card.id}`;
  if (askIndex !== -1) {
    const source = out[askIndex];
    out[askIndex] = {
      ...source,
      bubble,
      variant: 'ask',
      text: askText(opts.askFullText ?? ((opts.linked && card.body?.trim()) || source.text)),
      truncated: opts.askFullText ? false : source.truncated,
    };
  } else {
    // Why a run failed is T3's own word. Cards that closed before they said why have the last words of the thread.
    const fromT3 = opts.linked && card.kind === 'failed_run' && !card.askMessageId && card.body?.startsWith(RUN_STOPPED);
    const ask: ChatMessage = {
      id: `ask:${card.id}`,
      bubble,
      side: 'in',
      sender: fromT3 ? 'T3' : opts.from ?? 'Agent',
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

/** A message that goes back into the box of another row of its card, once that one is open. */
let editsThere: { id: string; boxCounts: boolean } | null = null;

export interface CardDetailProps {
  /** With a `part` it is one row of the card: the questions of one day. */
  card: CardRow;
  /** All rows of that card, and how one of them opens. */
  rows?: readonly CardRow[];
  onOpenRow?: (key: string) => void;
  snapshot: DashboardSnapshot;
  nowMs: number;
  /** The group it stands in, shown when the queue mixes groups. */
  workspaceLabel: string | null;
  /** Cards from the same thread in the current queue. */
  threadCount: number;
  threadFilterActive: boolean;
  onToggleThreadFilter: () => void;
  /** False while another surface owns the keyboard (batch select, the palette). */
  keysEnabled: boolean;
  onSnapshot: (snapshot: DashboardSnapshot) => void;
  onOpenHealth: () => void;
  /** Opens the choice of a plan for tidying. */
  onOpenTidyingPlan?: () => void;
  onBusyChange?: (busy: boolean) => void;
  /** Fires when the person interacts with or edits this card, so live arrivals keep it open. */
  onInteract?: () => void;
  /** On a phone: back to the queue. */
  onBack?: () => void;
  /** Set when nobody opened this card, and it took the place of the one before it. */
  came?: CameAs | null;
  providerCatalog?: ProviderCatalogEntry[];
  onRefreshCatalog?: (force?: boolean) => void;
  /** Suggests connecting a tool the card mentions, once, until it is connected or dismissed. */
  connectorNudges?: ConnectorNudges | null;
  onOpenComms?: (id: string) => void;
  onOpenConnectors?: (toolId: string) => void;
  /** Opens another card, in its tab. */
  onOpenCard?: (id: string) => void;
  /** It stands in a narrow column beside a list, such as the panel of a workstream, whatever the window has room for. */
  side?: boolean;
  /** Which of several it is, such as "2 of 5". It stands first under the name. */
  count?: string | null;
}

/**
 * One card, as three stacked rows that never overlap: a responsive header with the card's actions,
 * the conversation with the ask opened in full, and a dock with the decisions and the reply
 * field. On a phone and in a narrow column (`side`) the decisions stand in the conversation, and the
 * dock keeps the reply field with the answers that are ready. Mount it with `key={card.id}` so each
 * card starts from its own state.
 */
export function CardDetail({
  card,
  rows = [],
  onOpenRow,
  snapshot,
  nowMs,
  workspaceLabel,
  threadCount,
  threadFilterActive,
  onToggleThreadFilter,
  keysEnabled,
  onSnapshot,
  onOpenHealth,
  onOpenTidyingPlan,
  onBusyChange,
  onInteract,
  onBack,
  came = null,
  providerCatalog = [],
  onRefreshCatalog,
  connectorNudges = null,
  onOpenComms,
  onOpenConnectors,
  onOpenCard,
  side = false,
  count = null,
}: CardDetailProps) {
  const open = card.status === 'open';
  const face = cardFace(card);
  /** What an answer is for: the ask of the card, or on one that went to an agent what that agent asks. */
  const asked = useMemo(() => askedOn(card), [card]);
  const { request } = card;
  const newer = useMemo(() => newerInThread(snapshot.cards, card), [snapshot.cards, card]);
  /** The paired machine that brings the card. Null for a card that this computer reads by itself. */
  const source = (asked.metadata.environment as Source | undefined) ?? null;
  const { environmentName, stale = false } = card as Partial<Source>;
  const away = useMachineAway(card);
  const phone = usePhoneLayout();
  /** There is little room, so what it asks for stands in the conversation, after the question, and the rest of its actions behind "More". */
  const tight = phone || side;
  const touch = useFinger();
  // Only an agent that asks can need a tool, and one that asks about a pull request is on GitHub already.
  const mayNudge = open && face.agent && !asksNothing(card) && asked.kind !== 'pr_review';
  const nudge = useMemo(
    () =>
      mayNudge && connectorNudges && onOpenConnectors
        ? connectorNudges.match([asked.title, asked.summary, asked.body, ...asked.items.map((item) => item.ask)].join('\n'))
        : null,
    [mayNudge, connectorNudges, onOpenConnectors, asked.title, asked.summary, asked.body, asked.items]
  );
  const level = getUrgencyLevel(card, nowMs);
  const actions = useActionFeedback();
  const online = useCanReach();
  const toastLink = useMemo(() => cardToastRef(card), [card]);
  const question = questionOf(asked);
  /** What T3 itself asks is no message of the agent. While it waits the agent does not work, and it takes no message. */
  const inT3 = asksInT3(asked);
  const waits = inT3 && (open || card.status === 'snoozed');
  const signIn = signInOf(asked);
  const approval = approvalOf(asked);
  /** Whether what T3 asks has its form in the conversation. */
  const hasForm = Boolean(question || approval || signIn?.form);
  const snapshotActiveRun = useMemo(() => {
    if (!card.threadId) return null;
    return (
      snapshot.activeRunsByThread?.[card.threadId] ??
      snapshot.workstreams.find((w) => w.threadId === card.threadId)?.activeRun ??
      null
    );
  }, [card.threadId, snapshot.activeRunsByThread, snapshot.workstreams]);
  /** The messages that T3 has and the conversation does not show yet. */
  const unseen = useArrived().filter(({ cardId }) => cardId === card.id).length;
  // Nothing can be read of a thread that T3 is only about to make.
  const timeline = useThreadTimeline(request?.state === 'starting' ? null : card.threadId, asked.askMessageId ?? null, {
    snapshotActiveRun,
    awaitingReply: unseen > 0,
  });
  const { refresh: refreshTimeline } = timeline;
  useEffect(() => {
    if (unseen > 0) void refreshTimeline();
  }, [unseen, refreshTimeline]);
  const wasStale = useRef(stale);
  useEffect(() => {
    if (wasStale.current === stale) return;
    wasStale.current = stale;
    // While the machine is away the reads fail, and the page says why. As soon as it is back they work again.
    void refreshTimeline();
  }, [stale, refreshTimeline]);
  const atWork = useRef<(waits: boolean) => boolean>(() => false);
  const atQuestions = useRef<() => boolean>(() => false);
  const { ask, reads } = useSteadyAsk(asked, atWork);
  const decision = useDecisionDraft(useAnswersOnTheirWay(ask));
  const mine = useOutgoing().filter(({ cardId }) => cardId === card.id);
  const onItsWay = mine.some((one) => !isHeld(one, mine));
  // ── Tracker triage rows ride under the ask ──
  const linkedTrackers = useMemo(() => trackersOf(card, snapshot.trackers), [card, snapshot.trackers]);
  const these = linkedTrackers.length > 1 ? 'these tasks' : linkedTrackers.length ? 'this task' : 'this';
  const files = (getStagedCardAttachments(card.id, card.part)?.files.length ?? 0) > 0;
  const suggested = useAgentStart(card, snapshot, { typed: decision.draft.note.trim() !== '' || files, files });
  /** The words that start an agent, from the press until T3 has them. More words then go to the same agent. */
  const starting = mine.find(({ request, stopped }) => !stopped && request.to === 'reply' && request.options.start);
  const agentStart = starting && !suggested?.isRead ? null : suggested;
  const outbox = useOutbox(asked, decision, {
    card, start: agentStart?.start ?? undefined, machine: agentStart?.elsewhere,
    tasks: asksNothing(card) && linkedTrackers.length ? linkedTrackers.map(({ id }) => id) : undefined,
  });
  const detailRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<PromptComposerHandle | null>(null);
  const answersRef = useRef<HTMLDivElement | null>(null);
  const [sendSlot, setSendSlot] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const node = detailRef.current;
    return () => {
      notifyEditableContainerUnmounting(node);
    };
  }, []);

  // A refused answer shows the questions as they are now. While the place of the buttons waits, nothing there can change under a hand.
  atWork.current = (waits) => !outgoing().some(({ cardId, stopped }) => cardId === card.id && stopped) &&
    (decision.draft.reopened.length > 0 || Object.values(decision.draft.rows).some(holdsWork) || (!waits && atQuestions.current()));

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
    card: asked,
    shown: ask,
    decision,
    send: outbox.send,
    problem: starting && !suggested?.isRead ? null : agentStart?.problem,
    startIsNews: agentStart?.isNews,
    includeAskContext: Boolean(card.threadId) && !asksNothing(card) && needsReplyContext(
      asked,
      hasMultipleDecisionAsksInPlay(decision.all, decision.selections) ||
        siblingAskSummaries.length > 0,
      // The server does not look at the conversation of a linked card for this.
      source ? undefined : timeline.messages.findLast((m) => m.role === 'assistant')?.createdAt
    ),
    siblingAskSummaries,
    lanes: snapshot.lanes && !source,
    came,
  });
  /** A message about a draft that something came after. It stopped, and waits for the person to say whether it still goes out. */
  const asksFirst = open ? mine.find(({ stopped, later, ask }) => stopped && later && ask === askOf(asked)) : undefined;
  const others = rows.filter((row) => rowKey(row) !== rowKey(card));
  const edit = (id: string, boxCounts = false) => {
    const row = rows.find((one) => messagesOfRow(mine, one, rows).some((message) => message.id === id));
    if (row && onOpenRow && others.includes(row)) {
      editsThere = { id, boxCounts };
      onOpenRow(rowKey(row));
      return;
    }
    // The box of a machine that may only be read is there once it holds words, and the caret goes into it.
    flushSync(() => outbox.edit(id, reply, boxCounts));
    composerRef.current?.focus();
  };
  const editNow = useRef(edit);
  editNow.current = edit;
  useEffect(() => {
    const there = editsThere;
    if (there === null) return;
    const timer = setTimeout(() => {
      editsThere = null;
      editNow.current(there.id, there.boxCounts);
    });
    return () => clearTimeout(timer);
  }, []);
  const { sendAtOnce, sendBox, gone, standing } = useSendAtOnce(asked, reply, decision.selections, (id) => edit(id, true));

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
  const elsewhere = answeredElsewhere(asked, decision.dirty);
  const showDecisions = !elsewhere && listsDecisions(asked);
  const broughtOnCard = showDecisions && hasReadOutbound(ask);
  const isDraftCard = card.kind === 'outbound_draft' && !broughtOnCard;
  /**
   * The drafts that stand one by one below the ask, each copied and confirmed by itself, as in Comms: those of a paired
   * machine's card, those of a message with several, one that is cut off, or any remaining drafts of a card whose reading
   * brings only some of them. Null for the one draft of any other card, which has a bubble and a bar.
   */
  const listed = useMemo(
    () => {
      if (card.kind !== 'outbound_draft') return null;
      if (broughtOnCard) {
        const remaining = open ? draftsOfCard(ask, snapshot.comms, { excludeBrought: true }) : [];
        return remaining.length > 0 ? remaining : null;
      }
      return source !== null || draftIdsOf(card.metadata).length > 1 || isCut(originalDraft)
        ? (open ? draftsOfCard(card, snapshot.comms, { excludeBrought: false }) : [])
        : null;
    },
    [broughtOnCard, source, open, card, ask, originalDraft, snapshot.comms]
  );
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
  const askItem = asked.askMessageId ? timeline.messages.find((m) => m.id === asked.askMessageId) : undefined;
  const { loadMessage } = timeline;
  // An answer to a linked card is for all the words its card stands for. The agent can change them in place, also in the
  // middle, which such a card leaves out of a very long ask and names by a hash.
  const linked = source !== null;
  const askWords = source?.textHash ?? asked.body;
  const askCut = Boolean(askItem && (linked ? source.textHash : askItem.truncated));
  const askFullText = askFull && askFull.id === asked.askMessageId && askFull.words === askWords ? askFull.text : null;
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

  // T3 keeps the answer to its question as a message of the person too. The card says the same at the question itself.
  const answerId = question?.told?.length ? `async-answer:${question.requestId}` : null;
  const { earlier } = timeline;
  /** The first words are on their way from this browser, and stand below the conversation until T3 has them. */
  const firstOnItsWay = starting !== undefined && starting.id === request?.press;
  const chat = useMemo(() => {
    const messages = timeline.messages.filter((message) => message.id !== answerId);
    const shownDrafts = [
      ...(listed ? listed.map((item) => item.fullText) : isDraftCard ? [originalDraft] : []),
      ...(broughtOnCard
        ? ask.items.flatMap((item) => item.reading?.brings.filter((b) => b.what === 'message').map((b) => b.text) ?? [])
        : []),
    ];
    const talk = asksNothing(card) ? messages.map(toChatMessage) : buildCardChat(asked, messages, {
      askFullText,
      draftText: isDraftCard && !listed ? draftText : null,
      shownDrafts,
      linked,
      listed: showDecisions ? asked.items : [],
      inT3,
      from: card.threadId ? undefined : cardSource(card),
    });
    return request || asksNothing(card) ? withCard(card, talk, !firstOnItsWay && (messages.length === 0 || earlier === 'none')) : talk;
  }, [card, asked, ask, broughtOnCard, request, timeline.messages, earlier, firstOnItsWay, answerId, askFullText, isDraftCard, listed, draftText, originalDraft, linked, showDecisions, inT3]);
  const shownMessages = useMemo(
    () => (request ? [...timeline.messages, { id: request.messageId }] : timeline.messages),
    [request, timeline.messages]
  );

  // ── Bring the ask on screen when the card opens and when its history arrives ──
  const askRef = useRef<HTMLDivElement | null>(null);
  const headline = useRef('');
  headline.current = cardHeadline(card);
  /** The first message while earlier ones are on their way, and where it ends in the conversation. */
  const prepend = useRef<{ first: Element; foot: number } | null>(null);
  // While the thread is still settling (history, images and tables arrive after the first
  // paint), the view is put back on the ask. The reader's first touch ends that.
  const settleUntil = useRef(0);
  // A card laid out behind the list has no size to align in, so it finds its ask when it is first shown
  const noSize = useRef(false);
  /** Holds the field that a person types in, so that nothing takes it away from under their finger. */
  const typing = useRef<ReturnType<typeof fieldKeeper> | null>(null);

  /**
   * Show the end of the conversation, unless that would push the top of the ask out of view. Beside a list the words of the
   * thread stand elsewhere already, and the room is small, so there the end counts more: what is asked and its buttons are
   * in sight at once, with as much of the message above them as there is room for.
   */
  const alignAsk = useCallback(() => {
    const row = askRef.current;
    const viewport = row?.closest<HTMLElement>('[role="region"]');
    if (!row || !viewport) return;
    const topOf = (el: Element) => el.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop;
    // Leave room above the ask for its day pill: the pill sticks under the view's own padding,
    // so the room is measured, and the pill sits above the ask as it does above any message.
    const padding = parseFloat(getComputedStyle(viewport).paddingTop) || 0;
    const pill = row.closest('[data-chat-day]')?.querySelector<HTMLElement>('[data-date-pill-row]');
    const room = pill
      ? padding + (parseFloat(getComputedStyle(pill).top) || 0) + pill.offsetHeight + (parseFloat(getComputedStyle(row).marginTop) || 0)
      : padding;
    // What still loads stands below, and nobody has to see that
    const loading = side ? viewport.querySelector('[data-thread-state="loading"]') : null;
    const foot = loading ? topOf(loading) + (parseFloat(getComputedStyle(viewport).paddingBottom) || 0) : viewport.scrollHeight;
    const end = Math.max(0, foot - viewport.clientHeight);
    const asked = side ? whatIsAsked(row, answersRef.current, headline.current) : row;
    const topLimit = Math.max(0, asked ? topOf(asked) - (asked === row ? room : padding) : footIn(viewport, row) + padding - viewport.clientHeight, topOf(row) - room);
    const wanted = Math.min(end, topLimit);
    if (Math.abs(viewport.scrollTop - wanted) > 1) viewport.scrollTop = wanted;
  }, [side]);

  useLayoutEffect(() => {
    const row = askRef.current;
    const viewport = row?.closest<HTMLElement>('[role="region"]');
    if (!row || !viewport) return;
    noSize.current = viewport.clientHeight === 0;
    const reader = prepend.current;
    prepend.current = null;
    if (typing.current?.joined()) {
      settleUntil.current = 0;
      return;
    }
    if (reader) {
      // Earlier messages joined above: stay on the message the reader is on, also when they have read on since.
      settleUntil.current = 0;
      if (reader.first.isConnected) viewport.scrollTop += footIn(viewport, reader.first) - reader.foot;
      return;
    }
    alignAsk();
    settleUntil.current = performance.now() + 1500;
  }, [card.id, asked.askMessageId, timeline.epoch, alignAsk]);

  useEffect(() => {
    const viewport = askRef.current?.closest<HTMLElement>('[role="region"]');
    const content = viewport?.querySelector<HTMLElement>('[role="log"]');
    if (!viewport || !content || typeof ResizeObserver === 'undefined') return;
    const place = tight ? placeKeeper(viewport, () => detailRef.current?.clientHeight ?? 0) : null;
    const field = fieldKeeper(viewport);
    field.note();
    typing.current = field;
    const observer = new ResizeObserver(() => {
      if (noSize.current && viewport.clientHeight > 0) {
        noSize.current = false;
        settleUntil.current = performance.now() + 1500;
      }
      if (prepend.current) prepend.current.foot = footIn(viewport, prepend.current.first);
      const settling = performance.now() < settleUntil.current && !fieldIn(viewport);
      if (settling) alignAsk();
      else field.resized();
      place?.resized(!settling);
      field.note();
    });
    observer.observe(content);
    observer.observe(viewport);
    const release = (event: Event) => {
      settleUntil.current = 0;
      if (event.type !== 'pointerdown') return;
      place?.pressed(event.target);
      field.pressed(event.target);
    };
    const onScroll = () => {
      place?.note();
      field.note();
    };
    const options = { passive: true } as const;
    viewport.addEventListener('scroll', onScroll, options);
    viewport.addEventListener('wheel', release, options);
    viewport.addEventListener('touchstart', release, options);
    viewport.addEventListener('pointerdown', release, options);
    viewport.addEventListener('keydown', release);
    viewport.addEventListener('focusin', field.used);
    viewport.addEventListener('input', field.used);
    return () => {
      typing.current = null;
      observer.disconnect();
      viewport.removeEventListener('scroll', onScroll);
      viewport.removeEventListener('wheel', release);
      viewport.removeEventListener('touchstart', release);
      viewport.removeEventListener('pointerdown', release);
      viewport.removeEventListener('keydown', release);
      viewport.removeEventListener('focusin', field.used);
      viewport.removeEventListener('input', field.used);
    };
  }, [card.id, alignAsk, tight]);

  const loadEarlier = () => {
    const viewport = askRef.current?.closest<HTMLElement>('[role="region"]');
    const first = viewport?.querySelector('[data-chat-row]');
    if (viewport && first) prepend.current = { first, foot: footIn(viewport, first) };
    void timeline.loadEarlier();
  };
  // When none came, the next question may come into sight by itself again.
  useEffect(() => {
    if (timeline.earlier !== 'loading') prepend.current = null;
  }, [timeline.earlier]);

  // ── Card actions ──
  const [priorityOpen, setPriorityOpen] = useState(false);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  /** Every action but Done, in a sheet on a phone and in a menu in a narrow column. */
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    // A turned tablet has none of it, and turning it back must not bring it up again
    if (!tight) setMoreOpen(false);
  }, [tight]);

  /** Snooze and Hide are for the card, so its questions for other days go along. */
  const goesAlong = others.length > 0 ? 'Its questions for other days went with it.' : undefined;
  /** On one row of several, Close is for the questions of that row. */
  const markDone = () => unlessKept(card.id, () => {
    const questions = openPlacesOf(card);
    if (others.length === 0) return actions.runAction('header:done', 'done', () => moveCards([card], 'done', { show: onSnapshot, also: leftBehind([card]) }));
    // The person's words settled them already, and the row only stayed for what is still in it.
    if (questions.length === 0) return letGo(card.id);
    return actions.runAction('header:done', 'done', () => closeQuestions(card, questions, {
      show: onSnapshot, also: reply.hasNote || reply.files.length > 0 ? 'What you had begun to write is still on this card.' : undefined,
    }));
  });
  const setPriority = (priority: Priority) => unlessKept(card.id, () => {
    const send = () => prioritizeCard(card, priority, onSnapshot);
    // The last choice counts, also one that is made while the one before it is still on its way.
    return actions.isBusy('header:priority') ? send() : actions.runAction('header:priority', priority, send);
  });
  const snooze = (snoozedUntil: string) => unlessKept(card.id, () =>
    actions.runAction('header:snooze', 'snooze', () => moveCards([card], 'snoozed', { show: onSnapshot, snoozedUntil, also: goesAlong })));

  const hide = () => unlessKept(card.id, () => actions.runAction('header:hide', 'hide', () => moveCards([card], 'hidden', { show: onSnapshot, also: [leftBehind([card]), goesAlong].filter(Boolean).join(' ') || undefined })));

  const reopen = () =>
    actions.runAction('header:reopen', 'reopen', () => moveCards([card], 'open', { show: onSnapshot }));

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
        expectedBodyHash:
          typeof card.metadata.draftBody === 'string'
            ? (typeof card.metadata.sourceDraftBodyHash === 'string'
                ? card.metadata.sourceDraftBodyHash
                : sha256Hex(expectedDraftBody))
            : (typeof card.metadata.sourceTextHash === 'string'
                ? card.metadata.sourceTextHash
                : sha256Hex(expectedDraftBody)),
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

  // Replying, dictating and the decision keys live in their own parts. A card on its way out takes no more keys.
  const leaving = ['header:done', 'header:snooze', 'header:hide'].some(actions.isBusy);
  useCardKeys(keysEnabled && open && !leaving, {
    e: () => void markDone(),
    p: () => {
      if (tight) return setMoreOpen(true);
      setSnoozeOpen(false);
      setPriorityOpen((value) => !value);
    },
    x: () => void hide(),
  });

  // Work that would be lost by leaving the view: files, a staged lane, an edited draft.
  const draftEdited = isDraftCard && !listed && draftText !== originalDraft;
  const busy = reply.files.length > 0 || reply.lane !== null || draftEdited;
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  const interacted = busy || decision.dirty || reply.hasNote || onItsWay || snoozeOpen || priorityOpen || moreOpen;
  useEffect(() => {
    if (interacted) onInteract?.();
  }, [interacted, onInteract]);

  const reading = useReading(asked);
  // What the person wrote can close the card some seconds later. Not while they write more, or have something open, and not
  // before all of it is read: a question back opens it again.
  useStaysFor(card.id, !leaving && (busy || decision.dirty || onItsWay || reading || snoozeOpen || priorityOpen || moreOpen), detailRef);

  const { link: threadLink, inBrowser: threadInBrowser, place: threadPlace } = useOpenInT3()(card.threadLink);

  // Decisions that still need the person: no complete answer is chosen yet, or the chosen one has to be reviewed.
  const unchosen = askedNow(decision.pending).filter(
    ({ index }) => !decision.selections.some((s) => s.index === index) || decision.staleRows.some((row) => row.index === index)
  ).length;

  const opens = face.place ? `Open ${face.place}` : threadWords(threadInBrowser);
  const where = threadPlace && `In ${threadPlace}`;
  // First, because a narrow line loses its end, and nothing else says it. It names the computer already.
  const about = [
    count, request && open && agentState(request)?.words, where, face.kind, workspaceLabel, where?.endsWith(` ${environmentName}`) ? null : environmentName,
  ];
  const meta = [...about, formatLocalTime(card.askCreatedAt)].filter(Boolean).join(' · ');
  const closed = closedReason(card.resolutionNote);
  const statusLabel = card.status === 'done' ? doneLabel(card.resolutionNote) : STATUS_LABELS[card.status];
  // The agent no longer waits for this one, so an opened card would close again at once.
  const over = card.status === 'done' && ((card.metadata.closedByThread as { note?: string } | undefined)?.note === card.resolutionNote
    || (inT3 && (isOverInT3(card.resolutionNote) || Boolean(question?.told?.length))));
  /** What stands in the box of a card that takes no more replies. A snoozed one keeps it for when it is back. */
  const notSent = open || card.status === 'snoozed' ? null
    : reply.hasNote ? (decision.draft.askChanged === 'reply' ? 'Your text may already have reached the agent.' : 'Your text was not sent.')
    : reply.files.length > 0 ? `Your ${reply.files.length === 1 ? 'file was' : 'files were'} not sent.`
    : draftEdited ? 'Your changes to this draft are still here.' : null;
  const failure = asked.metadata.failure as RunFailure | undefined;
  /** A reply gives a run that stopped a new start. While the limit that stopped it holds, that one would stop too. */
  const startsAgain = asked.kind === 'failed_run' && face.agent && !(Date.parse(failure?.limitEndsAt ?? '') > nowMs);
  const headerDoneBusy = actions.isBusy('header:done');
  const doneTip = others.length > 0 ? `Close ${decision.pending.length === 1 ? 'this question' : 'these questions'}. The agent is not told, and the rest of the card stays.`
    : face.agent ? 'Close this card. The agent is not told.' : 'Close this card.';
  const headerSnoozeBusy = actions.isBusy('header:snooze');
  const headerPriorityBusy = actions.isBusy('header:priority');
  const headerHideBusy = actions.isBusy('header:hide');
  const headerReopenBusy = actions.isBusy('header:reopen');
  const anyHeaderBusy = headerDoneBusy || headerSnoozeBusy || headerPriorityBusy || headerHideBusy;

  // What the card asks for. Where there is little room it stands in the conversation, after the question. Elsewhere in the dock.
  const nudgeChip = nudge && connectorNudges && onOpenConnectors && (
    <ConnectorNudgeChip
      match={nudge}
      busy={connectorNudges.busyId === nudge.connectorId}
      onConnect={onOpenConnectors}
      onDismiss={(connectorId) => void connectorNudges.dismiss(connectorId)}
      className="self-start"
    />
  );
  const draftBar = open && (listed ? listed.length > 0 && (
    <div className="flex flex-col gap-3">
      <CardDrafts card={broughtOnCard ? ask : card} comms={snapshot.comms} people={snapshot.people} offline={!online} replying={onItsWay}
        stamp={snapshot.syncedAt} onSnapshot={onSnapshot} excludeBrought={broughtOnCard} />
    </div>
  ) : isDraftCard && (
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
        // It closes the card, and a closed card takes no more messages.
        disabled={onItsWay || retryingUncertainConfirm || sendingAnyway}
        roomy={phone}
      />
    </div>
  ));
  // Drafts in a list take more room than the dock has.
  const answersInTalk = tight || listed !== null;
  /**
   * Takes back what the person's own words moved: the day of one question, or with null all that keeps the card open for
   * them. What the agent of this card asks has a card of its own, and those words are on that one.
   */
  const undoMove = (index: number | null, { day, messageId }: { day?: string; messageId: string | null }, onRefused?: () => void) => {
    void actions.runAction(`move:${index}`, 'undo', async () => {
      onSnapshot((await api.undoMove(request?.ask?.id ?? card.id, index === null ? { messageId } : { index, day, messageId })).snapshot);
      return true;
    }, { onError: (err) => cardToast.error(index === null ? 'Not undone' : 'Not moved back', { ...toastLink, description: failureText(err) }) })
      .then((ok) => { if (ok !== true) onRefused?.(); });
  };
  const movingBack = (index: number | null) => actions.isBusy(`move:${index}`);
  const decisionPanel = showDecisions && (
    <DecisionPanel
      cardId={card.id}
      reading={reading}
      state={decision}
      disabled={reply.missingFiles.length > 0}
      hasNote={reply.hasNote}
      speaks={reply.speaks}
      fileCount={reply.files.length}
      lane={reply.lane}
      previewText={reply.previewText}
      onSend={sendBox}
      onSendSelections={sendAtOnce}
      gone={gone}
      standing={standing}
      reads={reads}
      onOpenComms={onOpenComms}
      kept={asked.keptBy}
      onUndoMove={undoMove}
      movingBack={movingBack}
      keysEnabled={keysEnabled}
      phone={phone}
      inTalk={tight}
      sendSlot={sendSlot}
      isThere={atQuestions}
    />
  );
  const otherRows = open && onOpenRow && others.length > 0 && <OtherRows rows={others} nowMs={nowMs} roomy={phone} onOpen={onOpenRow} />;
  const onSent = (row: Element): boolean => {
    // The person is at their message now, so the view does not go back to the ask
    settleUntil.current = 0;
    // Where what the card still asks stands below the message, the end is past it
    const view = answersInTalk && (decisionPanel || draftBar) ? row.closest<HTMLElement>('[role="region"]') : null;
    if (view) showSent(view, row);
    return view !== null;
  };

  /** The room at both sides of the conversation, where the window has more than a phone. */
  const edge = side && !phone ? null : 'sm:px-5';

  return (
    <div ref={detailRef} data-card-detail data-card-id={card.id} data-card-kind={card.kind} className="relative flex min-h-0 flex-1 flex-col">
      {/* Row 1: responsive header — wraps toolbar onto a compact second row before title/meta can collapse */}
      <div className="relative shrink-0">
        {phone ? (
          <PhoneCardHead
            title={cardSource(card)}
            meta={about.filter(Boolean).join(' · ')}
            headline={cardHeadline(card)}
            level={level}
            open={open}
            priority={card.priority}
            busy={anyHeaderBusy}
            finishing={headerDoneBusy}
            threadLink={threadLink}
            linkName={opens}
            threadInBrowser={threadInBrowser}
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
            doneTip={doneTip}
            onDone={() => void markDone()}
            onSnooze={(until) => void snooze(until)}
            onPriority={(priority) => void setPriority(priority)}
            onHide={() => void hide()}
            onTell={() => openChat(aboutCard(card))}
          />
        ) : side ? (
          <SideCardHead
            title={cardSource(card)}
            meta={meta}
            level={level}
            open={open}
            priority={card.priority}
            busy={anyHeaderBusy}
            finishing={headerDoneBusy}
            threadLink={threadLink}
            linkName={opens}
            threadInBrowser={threadInBrowser}
            more={moreOpen}
            onMore={setMoreOpen}
            doneTip={doneTip}
            onDone={() => void markDone()}
            onSnooze={(until) => void snooze(until)}
            onPriority={(priority) => void setPriority(priority)}
            onHide={() => void hide()}
            keys={keysEnabled && !touch}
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

            <TellAgent card={card} />
            {(threadLink || open) && (
              <div data-card-actions className="ml-auto flex max-w-full shrink-0 items-center gap-1.5">
                {threadLink && (
                  <Button asChild size="icon-compact" variant="ghost" aria-label={opens} title={opens} className="shrink-0">
                    <a {...threadLink}>
                      <ExternalLink />
                    </a>
                  </Button>
                )}
                {threadInBrowser && (
                  <Button asChild size="icon-compact" variant="ghost" aria-label={IN_THE_BROWSER} title={IN_THE_BROWSER} className="shrink-0">
                    <a {...threadInBrowser}>
                      <Globe />
                    </a>
                  </Button>
                )}

                {/* The glass is white unless it is given a colour: the raised surface keeps it in the theme. */}
                {open && (
                  <GlassButtonGroup aria-label="Card actions" size={touch ? 'lg' : 'sm'} className="shrink-0 bg-[var(--surface-raised)] text-[var(--ink)]">
                    <GlassButtonGroupItem
                      aria-label="Close card"
                      title={doneTip}
                      data-action="done"
                      disabled={anyHeaderBusy}
                      onClick={() => void markDone()}
                    >
                      {headerDoneBusy ? <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden /> : <CheckCheck className="size-3.5" />}
                      <span className="ml-1.5 hidden text-[12.5px] xl:inline">Close</span>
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
                      aria-label="Hide card"
                      title="Hide card"
                      data-action="hide"
                      disabled={anyHeaderBusy}
                      onClick={() => void hide()}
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

      </div>

      {newer && onOpenCard && <NewerInThread card={newer} onOpen={() => onOpenCard(newer.id)} />}
      {(() => {
        const showAway = Boolean(away && (timeline.error || open) && (away.missed || away.refused || away.machine?.state === 'off'));
        const showTimelineError = Boolean(timeline.error) && !showAway && !(away && open && timeline.error !== 'tooLong');
        if (showAway && away) {
          return <MachineAway away={away} answers={open && linked && !elsewhere && !source?.readOnly} draft={isDraftCard} nowMs={nowMs} />;
        }
        if (!showTimelineError) return null;
        return (
          <div
            role="alert"
            data-thread-state="error"
            className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--u-high-edge)] bg-[var(--u-high-soft)] px-4 py-2 text-xs text-[var(--u-high-ink)]"
          >
            <span>
              {timeline.error === 'tooLong'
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
        );
      })()}

      {/* Rows 2 + 3: scrollable together on short landscape & narrow compact viewports so chat and Decisions never collapse or trap scroll */}
      <div
        data-card-body
        className={cn(
          'flex min-h-0 flex-1 flex-col overflow-hidden',
          !tight && '[@media(max-height:500px)]:overflow-y-auto max-sm:[@media(max-height:680px)]:overflow-y-auto'
        )}
      >
      {/* Row 2: the conversation */}
      {/* The view is placed on the ask, not pinned to the end, so the scroller does not follow. */}
      <MessageScroller
        autoScroll={false}
        label="Conversation"
        className={cn(
          'min-h-0 flex-1',
          tight && 'group/talk',
          !tight &&
            '[@media(max-height:500px)]:min-h-[120px] [@media(max-height:500px)]:max-h-[55dvh] [@media(max-height:500px)]:shrink-0 max-sm:[@media(max-height:680px)]:min-h-[120px] max-sm:[@media(max-height:680px)]:max-h-[38dvh] max-sm:[@media(max-height:680px)]:shrink-0'
        )}
        // The light around the slider of a draft reaches past its track, and nothing here is to be moved sideways
        viewportClassName={cn('px-3 pt-3 pb-4', tight && 'overflow-x-hidden', edge, ((waits && hasForm) || (open && !face.box && !isMessageCard(card))) && 'pb-[max(16px,env(safe-area-inset-bottom))]')}
      >
        <MessageScrollerContent
          className={cn('mx-auto w-full max-w-[820px]', tight && '[&_:is(button,[data-decision-row])]:scroll-mb-20')}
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
            epoch={timeline.epoch}
            messages={chat}
            nowMs={nowMs}
            askRef={askRef}
            askTone={URGENCY_TONE[level]}
            askBadge={!open ? statusLabel : goesOnByItself(asked, nowMs) ? 'Goes on by itself' : 'Needs you'}
            cardBadge={open && request ? null : undefined}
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
              ) : message.variant === 'ask' && question && (open || question.told?.length) ? (
                <T3Question card={asked} askId={request?.ask?.id} question={question} online={online} onSnapshot={onSnapshot} />
              ) : message.variant === 'ask' && signIn && (open || signIn.words) ? (
                <T3SignIn card={asked} signIn={signIn} online={online} onSnapshot={onSnapshot} />
              ) : message.variant === 'ask' && approval ? (
                <T3Approval card={asked} asked={approval} online={online} onSnapshot={onSnapshot} />
              ) : undefined
            }
            renderFooter={(message) => {
              if (message.along) return <AlongWithWords message={message} load={timeline.loadFull} />;
              const isAsk = message.variant === 'ask';
              if (!isAsk && message.variant !== 'card') return undefined;
              const blocks: ReactNode[] = [];
              const askFailure = isAsk ? failure : undefined;
              // The words of its agent do not say that T3 stopped the run after them, nor why.
              const reason = asked.askMessageId && askFailure?.reason ? clipLine(askFailure.reason.split('\n', 1)[0], 300) : null;
              if (isAsk && (asked.metadata.runFailed || reason)) {
                blocks.push(
                  <p key="run-failed" data-run-failed className="mt-2 text-[12.5px] leading-[18px] text-[var(--u-urgent-ink)] [overflow-wrap:anywhere]">
                    The run stopped after this message{reason ? `: ${reason}` : '.'}
                  </p>
                );
              }
              const limit = askFailure && limitLine(askFailure, nowMs);
              if (limit) {
                blocks.push(<p key="run-limit" data-run-limit className="mt-2 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">{limit}</p>);
              }
              if (linkedTrackers.length > 0 && !(isAsk && request)) {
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
                            <span className="min-w-0 flex-[1_1_10rem] text-[12.5px] wrap-anywhere text-[var(--ink)]"><InlineMarkdown plainLinks text={item.title} /></span>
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
              // What a linked account brings is answered at its service. A message has its own line at the foot of the card.
              if (face.place && threadLink && !isMessageCard(card)) {
                blocks.push(
                  <Button key="open" asChild className="mt-3 pointer-coarse:h-11" size="compact" variant="secondary" trailingIcon={ExternalLink}>
                    <a {...threadLink} data-open-there>{opens}</a>
                  </Button>
                );
              }
              return blocks.length > 0 ? <>{blocks}</> : undefined;
            }}
          />
          </FilesOn>
          <OutgoingRows
            card={asked}
            shown={shownMessages}
            onSent={onSent}
            readsFirst={snapshot.readsCardWords === true}
            // Words that come back bring the box of a card that shows none without them. A question of T3 has no box at all.
            onEdit={open && !answeredElsewhere(asked, true) ? edit : undefined}
          />
          <AgentWorkingRow run={
            waits ? null : open && request?.state === 'starting' ? { runId: request.messageId, status: 'starting', startedAt: request.askedAt } : timeline.activeRun
          } />
          {answersInTalk && (decisionPanel || draftBar || otherRows) && (
            // Off, because the log around it would read out every change a choice makes to its rows
            <div ref={answersRef} data-card-answers aria-live="off" className="mt-4 scroll-mt-2">
              {decisionPanel}
              {otherRows && <div className="mt-2">{otherRows}</div>}
              {draftBar}
            </div>
          )}
          {tight && nudgeChip && <div className="mt-3 flex">{nudgeChip}</div>}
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
              {/* The row above says that the agent works, and what it was asked stands there already. */}
              {request?.state !== 'working' && <TimelineSkeleton count={3} label="Loading the rest of the thread" />}
            </div>
          )}
        </MessageScrollerContent>
        {tight ? (
          <WaitsBelow
            label={waitsBelow({ decisions: showDecisions ? unchosen : 0, draft: Boolean(draftBar), reading })}
            target={answersRef}
            roomy={phone}
            loading={timeline.state === 'loading'}
          />
        ) : (
          <JumpToLatest />
        )}
      </MessageScroller>

      {open && reply.missingFiles.length > 0 && (
        <div className={cn('shrink-0 px-3 pt-2.5', edge)}>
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

      {/* Row 3: decisions and the reply field, docked, no higher than leaves the head, the chat and Send in view.
          It is gone when nothing is in it: what T3 asks has its form in the conversation, and an alert or a sign-in
          without an agent takes no words. */}
      <div
        data-detail-dock
        className={
          tight
            ? 'flex max-h-[62%] shrink-0 flex-col overflow-y-auto overscroll-contain border-t border-[var(--hairline)] bg-[var(--surface)] px-3 pt-2 pb-[max(8px,env(safe-area-inset-bottom))] has-[>div:empty]:hidden'
            : cn(
                'flex shrink-0 flex-col border-t border-[var(--hairline)] bg-[var(--surface)] px-3 pt-2.5 pb-3 sm:px-5 [@media(max-height:500px)]:max-h-none [@media(max-height:500px)]:overflow-visible [@media(max-height:500px)]:py-2 max-sm:[@media(max-height:680px)]:max-h-none max-sm:[@media(max-height:680px)]:overflow-visible has-[>div:empty]:hidden',
                // Questions that were read say all of the message themselves, so its last lines are enough above them.
                ask.askReading ? 'max-h-[calc(100%-140px)]' : 'max-h-[66%]'
              )
        }
      >
        {/* Where there is little room the dock scrolls, so its column keeps its height, and the padding at the foot with it */}
        <div className={cn('mx-auto flex w-full max-w-[820px] flex-col gap-2.5', tight ? 'shrink-0' : 'min-h-0')}>
          {!tight && nudgeChip}
          {!open && (
            <div
              data-reopen-bar
              className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--hairline)] bg-[var(--surface-subtle)] px-3 py-2 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]"
            >
              <span>
                Status: {statusLabel}
                {closed ? ` · ${closed}` : ''}
                {card.snoozedUntil ? ` · until ${formatLocalTime(card.snoozedUntil)}` : ''}
                {notSent && <span data-not-sent-here className="block text-[var(--ink)]">{notSent}</span>}
              </span>
              <span className="flex flex-wrap items-center gap-1">
                {notSent && (reply.hasNote || draftEdited) && (
                  <CopyAction label="Copy" getText={() => (reply.hasNote ? reply.note : draftText)} />
                )}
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
              </span>
            </div>
          )}
          {open && isDraftCard && uncertainConfirmKey === `ci.cardConfirm.${card.id}.${simpleTextHash(cardDraftConfirmKey)}` && (
            <div
              role="alert"
              data-uncertain-confirm
              className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--u-high-edge)] bg-[var(--u-high-soft)] px-3 py-2 text-[12px] text-[var(--u-high-ink)]"
            >
              <span>
                A previous T3 confirmation for this draft had an uncertain outcome. Check the thread first, then retry to notify the agent without sending a client message.
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {threadLink && (
                  <Button asChild size="compact" variant="ghost" trailingIcon={ExternalLink}>
                    <a {...threadLink}>
                      Open thread
                    </a>
                  </Button>
                )}
                <InTheBrowser link={threadInBrowser} size="compact" variant="ghost" />
                <Button
                  type="button"
                  size="compact"
                  variant="secondary"
                  loading={retryingUncertainConfirm}
                  disabled={retryingUncertainConfirm || onItsWay}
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
          {asksFirst?.later && (
            <div className="shrink-0">
              <LaterActivityNotice
                activity={asksFirst.later}
                mode="revise"
                onSendAnyway={() => sendAgain(asksFirst.id)}
                onDontSend={() => edit(asksFirst.id)}
              />
            </div>
          )}
          {open && isDraftCard && confirmLaterAsk && (
            <div className="shrink-0">
              <LaterActivityNotice
                activity={confirmLaterAsk.activity}
                mode="send"
                busy={sendingAnyway}
                // As for the bar: it closes the card, and a closed card takes no more messages.
                sendDisabled={onItsWay}
                onDontSend={() => setLaterAsk(null)}
                onSendAnyway={async () => {
                  if (sendingAnyway || onItsWay) return;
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
          {!answersInTalk && draftBar}
          {askCut && askFullText === null && askFullFailedId === askItem?.id && (
            <div
              role="alert"
              data-ask-full-error
              className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--u-high-edge)] bg-[var(--u-high-soft)] px-3 py-2 text-[12px] text-[var(--u-high-ink)]"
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
          {tight ? !waits && showDecisions && <div ref={setSendSlot} className="shrink-0 empty:hidden" /> : decisionPanel}
          {!answersInTalk && otherRows}
          {open && !showDecisions && asked.keptBy && (
            <div data-kept-open className="shrink-0 px-1">
              <KeptLine kept={asked.keptBy} roomy={phone} disabled={movingBack(null)} onUndo={() => undoMove(null, asked.keptBy!)} />
            </div>
          )}
          {waits && !hasForm ? (
            <AnswerInT3 why={source || signIn ? null : 'This cannot be shown here.'} kept={signIn?.kept} machine={source?.environmentName} threadLink={card.threadLink} />
          ) : elsewhere ? open && !inT3 && <AnswerElsewhere source={elsewhere} />
          : isMessageCard(card) ? <AnswerInComms card={card} typed={reply.note} onForget={() => reply.setNote('')} onOpenComms={onOpenComms} />
          : face.box && !waits && <div data-composer-dock className="shrink-0">
            <PromptComposer
              ref={composerRef}
              card={asked}
              reply={{ ...reply, submit: sendBox }}
              start={agentStart}
              snapshot={snapshot}
              onSnapshot={onSnapshot}
              keysEnabled={keysEnabled}
              providerCatalog={providerCatalog}
              onRefreshCatalog={onRefreshCatalog}
              onOpenHealth={onOpenHealth}
              onPickPlan={onOpenTidyingPlan}
              placeholder={
                !open
                  ? over ? 'This card is closed' : undefined
                  : isDraftCard && listed?.length !== 0
                    ? `Ask the agent to revise ${listed && listed.length > 1 ? 'a' : 'the'} draft`
                    : showDecisions
                      ? 'Add a note, or answer in your own words'
                      : startsAgain
                        ? 'A reply starts the agent again'
                        // Nobody knows yet whether words that a plan reads first go to one.
                        : starting && !suggested?.isRead
                          ? 'Write more to the agent'
                          : suggested
                            ? suggested.isRead ? `Say what to do with ${these}, such as “defer until Monday”` : `Tell an agent what to do with ${these}`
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
