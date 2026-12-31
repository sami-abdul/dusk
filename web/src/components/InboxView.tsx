import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle } from 'lucide-react';
import { isFlowCard } from '@dusk/shared/flow';
import { inGroup, isHostAlert, onlyClosesByItself, type FlowState } from '@dusk/shared';
import { groupOf } from '@dusk/shared/groups';
import { plainWords } from '@dusk/shared/markdown';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import type { ConnectorNudges } from '@/components/connectors/useConnectorNudges';
import { readAnswered } from '@/components/decision/logic';
import { AlertCard } from '@/components/inbox/AlertCard';
import { hasEditedDraft, nextAskOf, type CameAs } from '@/components/inbox/card-actions';
import { CardDetail } from '@/components/inbox/CardDetail';
import { EmptyInbox, type InboxFix } from '@/components/inbox/EmptyInbox';
import { emptyWords } from '@/components/inbox/empty-words';
import { InboxQueue, type QueueStatusTab } from '@/components/inbox/InboxQueue';
import { NotSent } from '@/components/inbox/NotSent';
import {
  lastShown,
  listPlaces,
  type ListPlace,
  openCardFor,
  recallList,
  rememberList,
  revealQueueRow,
  rowAgain,
  seenRow,
  type SeenRow,
} from '@/components/inbox/queue-place';
import { hasHiddenGroups, leftBehind, resolveUnsentGroup, unsentOn, useFollowAsks, type NotSentCard } from '@/components/inbox/unsent';
import { toast } from '@/components/liquid-glass/glass-toast';
import { T3CoverageBanner } from '@/components/T3CoverageBanner';
import { Button } from '@/components/ui/button';
import { BACK, useBackLayer } from '@/hooks/useBackLayer';
import { useDayClock } from '@/hooks/useDayClock';
import { useFinger } from '@/hooks/useMediaQuery';
import { TWO_QUERY, usePhoneLayout } from '@/hooks/usePhoneLayout';
import { useSettled } from '@/hooks/useSettled';
import { useSteadyPlaces } from '@/hooks/useSteadyPlaces';
import { useVisualViewport } from '@/hooks/useVisualViewport';
import { closedRowHere, isPutAway, moveCards } from '@/lib/card-moves';
import { linkedCard } from '@/lib/card-request';
import { cardHeadline } from '@/lib/card-kinds';
import { cardText } from '@/lib/card-search';
import { aboutCard } from '@/components/maintenance/TellAgent';
import {
  peekChunkReloadCardId,
  persistChunkReloadCardId,
  lazyPart,
  setActiveChunkRecoveryCardId,
} from '@/lib/chunk-recovery';
import { byClosing, byReturn, endedHere, isOver } from '@/lib/closed-reason';
import { startOf } from '@/lib/comms-words';
import { useAwaitsWords } from '@/lib/dictation';
import { onDuskComputer } from '@/lib/dusk-computer';
import type { Source } from '@/lib/environments-api';
import { typedUnder } from '@/lib/finished-card';
import { flowThere } from '@/lib/flow-there';
import { groupNamer, resolveFilter } from '@/lib/groups';
import { isOverlayTarget, isPlainKey, isTypingTarget } from '@/lib/key-scope';
import { showsNow } from '@/lib/maintenance-chat';
import {
  ensureShortcutGuardInstalled,
  goOnTyping,
  isShortcutSuppressedAfterInvoluntaryBlur,
} from '@/lib/shortcut-guard';
import type { ProviderCatalogEntry } from '@/lib/pr11-types';
import { useIsAtIt } from '@/lib/still-open';
import type { CardStatus, DashboardSnapshot, InboxCard } from '@/lib/types';
import { groupOpenCards, openPlacesOf, rowKey, rowsOfCard, sortOpenCards, type CardPart, type CardRow } from '@/lib/urgency';
import { cn } from '@/lib/utils';

/** The card of a question of Flow. Without a list nobody loads it. */
const FlowAsk = lazyPart(() => import('@/components/flow/FlowAsk').then((m) => ({ default: m.FlowAsk })), () => flowThere.is);

/** A link to a card, or to the row of it that has this question. */
export interface InboxJump {
  cardId: string;
  question?: number;
  nonce: number;
}

interface InboxViewProps {
  snapshot: DashboardSnapshot;
  /** The list of Flow, whose questions have cards here. */
  flow?: FlowState;
  workspaceFilter: string;
  selectedCardId: string | null;
  jumpRequest: InboxJump | null;
  onJumpHandled?: () => void;
  paletteOpen: boolean;
  onSelectCard: (id: string | null) => void;
  /** Opens a card in its tab, whatever is listed now. */
  onJumpToCard?: (id: string) => void;
  onSnapshot: (snap: DashboardSnapshot) => void;
  onOpenHealth: () => void;
  /** Opens Settings on the tidying plan picker. */
  onOpenTidyingPlan?: () => void;
  onBusyChange?: (busy: boolean) => void;
  providerCatalog?: ProviderCatalogEntry[];
  onRefreshCatalog?: (force?: boolean) => void;
  /** In-card suggestions to connect a tool a card mentions. */
  connectorNudges?: ConnectorNudges | null;
  onOpenComms?: (id: string) => void;
  /** Opens Settings on Connectors, at the row of this tool or at the top. */
  onOpenConnectors?: (toolId: string | null) => void;
  /** Opens the part of Settings where it is fixed that nothing comes in from T3. */
  onOpenSettings?: (place: InboxFix) => void;
  /** On a phone an open card lies over the whole screen, so the bars behind it take no focus. */
  onCover?: (covered: boolean) => void;
  /** Whether a card is on the screen, beside the list or in its place. */
  onCardShown?: (shown: boolean) => void;
}

/** The keys that close, rank, hide or answer the open card. */
const CARD_KEYS = /^[epxdoh]$/i;

/** The tab a card is listed in. */
function tabOf(card: InboxCard): QueueStatusTab {
  return card.status === 'open' ? 'open' : card.status === 'snoozed' ? 'later' : 'closed';
}

/**
 * Handles `j`/`k`/`ArrowDown`/`ArrowUp` queue stepping while preserving normal text entry
 * inside inputs, textareas, selects, and contentEditable elements.
 */
export function handleInboxQueueNavigationKey(args: {
  event: Pick<
    KeyboardEvent,
    'key' | 'defaultPrevented' | 'target' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing' | 'preventDefault'
  >;
  cards: ReadonlyArray<{ id: string }>;
  activeCardId: string | null;
  selectMode: boolean;
  container: ParentNode | null;
  onSelectCard: (id: string) => void;
}): { selectedId: string | null; synced: boolean } {
  const { event, cards, activeCardId, selectMode, container, onSelectCard } = args;
  if (event.defaultPrevented) return { selectedId: null, synced: false };
  const targetEl =
    event.target && typeof (event.target as Element).closest === 'function'
      ? (event.target as Element)
      : null;
  const targetIsTyping =
    (typeof Element !== 'undefined' && isTypingTarget(event.target)) ||
    Boolean((event.target as HTMLElement | null)?.isContentEditable) ||
    Boolean(targetEl?.closest('input, textarea, select, [contenteditable]'));
  if (targetIsTyping || isOverlayTarget(event.target)) {
    return { selectedId: null, synced: false };
  }
  if (!isPlainKey(event as KeyboardEvent) || event.shiftKey || selectMode || cards.length === 0) {
    return { selectedId: null, synced: false };
  }
  const down = event.key === 'ArrowDown';
  const up = event.key === 'ArrowUp';
  if (down || up) {
    if (targetEl?.closest('[role="region"], [role="toolbar"], [role="tablist"], [role="slider"]')) {
      return { selectedId: null, synced: false };
    }
  }
  const key = event.key.toLowerCase();
  const step = key === 'j' || down ? 1 : key === 'k' || up ? -1 : 0;
  if (step === 0) return { selectedId: null, synced: false };
  event.preventDefault();
  const index = cards.findIndex((c) => c.id === activeCardId);
  const nextIndex =
    index === -1
      ? step > 0
        ? 0
        : cards.length - 1
      : (index + step + cards.length) % cards.length;
  const next = cards[nextIndex];
  onSelectCard(next.id);
  const synced = revealQueueRow(next.id, container);
  return { selectedId: next.id, synced };
}

/**
 * The Inbox: the queue on the left, the open card on the right. This container owns which
 * cards are listed and which one is open; the queue and the card each own their own surface.
 */
const REPLACEMENT_STOP_WORDS = new Set([
  'to', 'in', 'on', 'at', 'of', 'by', 'or', 'is', 'as', 'be', 'we', 'it', 'no', 'so', 'do', 'if',
  'up', 'my', 'an', 'he', 'us', 'sign', 'signin', 'login', 'log', 'aws', 'the', 'for', 'profile',
  'via', 'grant', 'file', 'complete', 'approve', 'account', 'use', 'with', 'this', 'that', 'from',
  'into', 'today', 'tomorrow', 'hour', 'hours', 'minute', 'minutes', 'mins', 'min', 'and', 'you',
  'your', 'please', 'again', 'still', 'now', 'fresh', 'refreshed', 'updated', 'replacement', 'new',
  'latest', 'link', 'url', 'page', 'device', 'code', 'only', 'start', 'time', 'window', 'slot',
  'pkt', 'utc', 'gmt', 'need', 'needs', 'operator', 'wait', 'until',
]);

const URL_IDENTITY_PARAM_RE =
  /^(?:account(?:_?id)?|tenant(?:_?id)?|org|service|provider|login_hint|email|scope|client_id|profile|role|access|permission|permissions|env|environment|region)$/i;

const STABLE_LOGIN_SEGMENTS = new Set([
  'prod', 'production', 'live', 'staging', 'stage', 'dev', 'development', 'qa', 'uat',
  'sandbox', 'test', 'testing', 'preview', 'local', 'admin', 'administrator', 'readonly',
  'read-only', 'reader', 'writer', 'editor', 'viewer', 'owner', 'member', 'billing',
  'ops', 'infra', 'root', 'north', 'south', 'east', 'west', 'central', 'eu', 'us', 'uk',
  'ap', 'apac', 'emea', 'latam', 'default', 'primary', 'secondary', 'personal', 'work',
  'team', 'org', 'enterprise', 'sso', 'oauth', 'oidc', 'saml', 'callback', 'device',
]);

function isStableLoginSegment(seg: string): boolean {
  const lower = seg.toLowerCase();
  if (STABLE_LOGIN_SEGMENTS.has(lower)) return true;
  const parts = lower.split(/[-_]+/).filter(Boolean);
  return parts.length > 1 && parts.every((p) => STABLE_LOGIN_SEGMENTS.has(p));
}

/** Matches server `canonicalLoginUrlIdentity`: preserves host, stable path, and identity params while stripping one-time tokens. */
function canonicalReplacementUrlIdentity(raw: string): string {
  const cleaned = raw.replace(/[.,!?;:)'"`*\]>]+$/g, '');
  try {
    const url = new URL(cleaned);
    const idParams = [...url.searchParams]
      .filter(([k]) => URL_IDENTITY_PARAM_RE.test(k))
      .map(([k, v]) => `${k.toLowerCase()}=${v.toLowerCase()}`)
      .sort()
      .join('&');
    let basePath = url.pathname.replace(/\/+$/, '');
    const hostLower = url.host.toLowerCase();
    // Strip Tailscale one-time `/a/<token>` auth codes ONLY on tailscale.com hosts so generic
    // tenant/account paths like `/a/amber` and `/a/birch` stay distinct.
    if (/(?:^|\.)tailscale\.com$/i.test(hostLower) && /^\/a\/[^/]+$/i.test(basePath)) {
      basePath = '/a';
    } else {
      const m = basePath.match(/^(.*\/(?:device|activate|login|verify|authorize|auth|link))\/([^/]+)$/i);
      if (m && !isStableLoginSegment(m[2])) {
        basePath = m[1];
      }
    }
    return `${hostLower}${basePath.toLowerCase()}|${idParams}`;
  } catch {
    return cleaned.toLowerCase();
  }
}

function extractReplacementUrlScopes(text: string): string[] {
  const urls = [...text.matchAll(/https?:\/\/[^\s)]+/gi)].map((m) => m[0]);
  return [...new Set(urls.map(canonicalReplacementUrlIdentity))].sort();
}

function normalizeReplacementSummary(text: string): string {
  return text
    .toLowerCase()
    .replace(/https?:\/\/[^\s)]+/gi, ' ')
    .replace(/\b\d{1,2}:\d{2}(?:\s*(?:am|pm|pkt|utc|gmt))?\b/gi, ' ')
    .replace(/\b(?:fresh|refreshed|updated|replacement|new|latest|link|url|page|please|again)\b/gi, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function replacementTargetTokens(text: string): Set<string> {
  const norm = normalizeReplacementSummary(text);
  const tokens = new Set<string>();
  for (const word of norm.split(/\s+/)) {
    if (word.length >= 2 && !REPLACEMENT_STOP_WORDS.has(word)) {
      tokens.add(word);
    }
  }
  return tokens;
}

/**
 * When the currently selected card disappears because the agent superseded/refreshed it
 * (e.g. a refreshed AWS sign-in device link for the Amber profile while Birch is also open),
 * find the unique unambiguous newly arrived replacement card for the exact same target
 * (including host + URL identity parameters, account numbers, and 2-letter profile codes)
 * on the same thread so the reader never silently jumps to an unrelated sibling account.
 */
export function findReplacementCard(
  prevCard: InboxCard,
  nextCards: readonly InboxCard[],
  prevIds: ReadonlySet<string>
): InboxCard | null {
  if (!prevCard.threadId) return null;
  const prevText = prevCard.summary || prevCard.title;
  const prevNorm = normalizeReplacementSummary(prevText);
  const prevTokens = replacementTargetTokens(prevText);
  const prevUrlScopes = extractReplacementUrlScopes(`${prevCard.summary}\n${prevCard.body}`);

  const candidates = nextCards.filter((c) => {
    if (c.id === prevCard.id) return false;
    if (c.threadId !== prevCard.threadId || c.kind !== prevCard.kind) return false;
    // Never mistake an already-open sibling card for a newly arrived replacement.
    if (prevIds.size > 0 && prevIds.has(c.id)) return false;
    return true;
  });
  if (candidates.length === 0) return null;

  const matches = candidates.filter((c) => {
    const candUrlScopes = extractReplacementUrlScopes(`${c.summary}\n${c.body}`);
    if (prevUrlScopes.length > 0 || candUrlScopes.length > 0) {
      if (
        prevUrlScopes.length === 0 ||
        prevUrlScopes.length !== candUrlScopes.length ||
        !prevUrlScopes.every((scope, idx) => scope === candUrlScopes[idx])
      ) {
        return false;
      }
    }
    const candText = c.summary || c.title;
    const candNorm = normalizeReplacementSummary(candText);
    if (prevNorm.length >= 8 && candNorm === prevNorm) return true;
    if (prevTokens.size === 0) return false;
    const candTokens = replacementTargetTokens(candText);
    if (candTokens.size !== prevTokens.size) return false;
    for (const tok of prevTokens) {
      if (!candTokens.has(tok)) return false;
    }
    return true;
  });

  return matches.length === 1 ? matches[0] : null;
}

/** On a narrow screen the open card covers the list, and what stands in its place still leads back to it. */
export function BackToList({ onBack }: { onBack: () => void }) {
  return (
    <button
      type="button"
      onClick={onBack}
      className="min-h-11 px-3 text-[12.5px] text-[var(--brand-ink)] underline-offset-2 hover:underline lg:hidden"
    >
      Back to Needs you
    </button>
  );
}

export function InboxView({
  snapshot,
  flow,
  workspaceFilter,
  selectedCardId,
  jumpRequest,
  onJumpHandled,
  paletteOpen,
  onSelectCard,
  onJumpToCard,
  onSnapshot,
  onOpenHealth,
  onOpenTidyingPlan,
  onBusyChange,
  providerCatalog = [],
  onRefreshCatalog,
  connectorNudges = null,
  onOpenComms,
  onOpenConnectors,
  onOpenSettings,
  onCover,
  onCardShown,
}: InboxViewProps) {
  // After a reload the card that was on the screen opens again, in its tab. Not when the group was
  // changed in another view since: a phone would then show a card nobody opened.
  const [reloadedCardId, setReloadedCardId] = useState(() => {
    const id = selectedCardId || jumpRequest ? null : peekChunkReloadCardId();
    const card = id ? linkedCard(snapshot.cards, id) : undefined;
    return card && inGroup(card, workspaceFilter) ? card.id : null;
  });
  const [statusTab, setStatusTab] = useState<QueueStatusTab>(() => {
    // Back from another view, or after a reload, the tab stays as it was, also when the open card was
    // closed meanwhile. One that came back to Open takes the tab with it, as it does on the screen.
    const card = jumpRequest
      ? linkedCard(snapshot.cards, jumpRequest.cardId)
      : snapshot.cards.find((c) => c.id === reloadedCardId);
    const { tab } = recallList();
    const left = tab === 'open' || tab === 'later' || tab === 'closed' ? tab : null;
    if (card && (jumpRequest || !left || card.status === 'open')) return tabOf(card);
    return left ?? 'open';
  });
  const [queueQuery, setQueueQuery] = useState('');
  const [threadFilter, setThreadFilter] = useState<{ threadId: string; title: string } | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(() =>
    snapshot.cards.some((c) => c.id === reloadedCardId && tabOf(c) === statusTab)
  );
  const [missingJumpCardId, setMissingJumpCardId] = useState<string | null>(null);
  const [isLargeViewport, setIsLargeViewport] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(TWO_QUERY).matches
      : true
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const phone = usePhoneLayout();
  const touch = useFinger();
  const covering = phone && mobileDetailOpen;
  const area = useVisualViewport(covering);
  useBackLayer(BACK.detail, mobileDetailOpen && !isLargeViewport, () => {
    setMissingJumpCardId(null);
    setMobileDetailOpen(false);
  });
  useBackLayer(BACK.detail, selectMode, () => {
    // The ticks stay until the cards are saved: what could not be saved is tried again from them.
    if (batchBusy) return false;
    setSelectMode(false);
    setSelectedIds(new Set());
    return true;
  });
  const cardRef = useRef<HTMLElement>(null);
  useEffect(() => onCover?.(covering), [covering, onCover]);
  useEffect(() => () => onCover?.(false), [onCover]);
  useEffect(() => {
    if (!covering) return;
    // Turning the device can make the card cover the screen, or stop covering it, in the middle of a
    // sentence. A field that has the focus keeps it as long as the card stays on the screen.
    const inOpenCard = () => {
      const card = cardRef.current;
      return Boolean(card?.contains(document.activeElement) && card.getClientRects().length > 0);
    };
    if (inOpenCard()) return;
    const row = document.activeElement;
    cardRef.current?.focus({ preventScroll: true });
    return () => {
      if (!inOpenCard() && row instanceof HTMLElement && row.isConnected) row.focus({ preventScroll: true });
    };
  }, [covering]);
  const [detailBusy, setDetailBusy] = useState(false);
  const nowMs = useDayClock();
  const { nowMs: queueNowMs, rowsOf, asPlaced, asItIs, onHand: onQueueHand } = useSteadyPlaces(snapshot.cards, nowMs);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(TWO_QUERY);
    const onChange = () => setIsLargeViewport(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const { contextVisibility, workspaces } = snapshot;
  const groupScope = useMemo(() => ({ contextVisibility, workspaces }), [contextVisibility, workspaces]);
  const groupNames = useMemo(() => groupNamer(groupScope), [groupScope]);
  // An alert is about what every group runs on, so it names none, and a question of Flow stands in its list.
  const groupLabel = (card: InboxCard) =>
    ((workspaceFilter === 'all' || !inGroup(card, workspaceFilter)) && !isHostAlert(card) && !isFlowCard(card) ? groupNames(card) : null);

  /** The rows of the tab. */
  const statusScopedCards = useMemo((): CardRow[] => {
    const matches = snapshot.cards.filter((c) => {
      if (!inGroup(c, workspaceFilter)) return false;
      if (statusTab === 'open') return c.status === 'open';
      if (statusTab === 'later') return c.status === 'snoozed';
      return c.status === 'done' || c.status === 'hidden';
    });
    if (statusTab === 'open') return sortOpenCards(matches.flatMap(rowsOf).map(asPlaced), queueNowMs).map(asItIs);
    // By the time that a row shows: the one that comes back first, and the one that was closed last.
    return matches.sort(statusTab === 'later' ? byReturn : byClosing);
  }, [snapshot.cards, statusTab, workspaceFilter, queueNowMs, rowsOf, asPlaced, asItIs]);

  const threadCardCounts = useMemo(() => {
    const counts = new Map<string, number>();
    const seen = new Set<string>();
    for (const c of statusScopedCards) {
      if (!c.threadId || seen.has(c.id)) continue;
      seen.add(c.id);
      counts.set(c.threadId, (counts.get(c.threadId) ?? 0) + 1);
    }
    return counts;
  }, [statusScopedCards]);

  const trackerById = useMemo(
    () => new Map(snapshot.trackers.map((t) => [t.id, t])),
    [snapshot.trackers]
  );

  const filteredCards = useMemo(() => {
    const q = queueQuery.trim().toLowerCase();
    return statusScopedCards.filter((c) => {
      // An alert closes once its cause is gone, and not by a tick. Only its row leaves the list
      // while a person ticks others, so the card itself stays open.
      if (selectMode && (onlyClosesByItself(c) || isFlowCard(c))) return false;
      if (threadFilter && c.threadId !== threadFilter.threadId) return false;
      // A row names its group while all of them are listed.
      return !q || cardText(c, trackerById, workspaceFilter === 'all' ? groupNames(c) : null).includes(q);
    });
  }, [statusScopedCards, threadFilter, queueQuery, trackerById, selectMode, workspaceFilter, groupNames]);

  /** The same filters, for what was written on cards that closed. One that is gone goes by the group it was saved under. */
  const showsUnsent = (card: InboxCard | undefined, { title, text, group }: NotSentCard) => {
    const q = queueQuery.trim().toLowerCase();
    if (!card && hasHiddenGroups(groupScope)) return false;
    const resolved = card ? { group: groupOf(card), hidden: false } : resolveUnsentGroup(group, groupScope);
    if (resolved.hidden) return false;
    if (workspaceFilter !== 'all' && resolved.group !== workspaceFilter) return false;
    if (threadFilter && (!card || card.threadId !== threadFilter.threadId)) return false;
    return !q || `${title} ${text}`.toLowerCase().includes(q) || Boolean(card && cardText(card, trackerById).includes(q));
  };

  const openSections = useMemo(
    () => (statusTab === 'open'
      ? groupOpenCards(filteredCards.map(asPlaced), queueNowMs).map((section) => ({ ...section, cards: section.cards.map(asItIs) })) : null),
    [statusTab, filteredCards, queueNowMs, asPlaced, asItIs]
  );

  // A batch selection and a thread filter belong to one group and one status tab.
  useEffect(() => {
    setSelectMode(false);
    setSelectedIds(new Set());
    setThreadFilter(null);
  }, [statusTab, workspaceFilter]);

  const selectedVisibleIds = useMemo(
    // A tick is for the card, with all of its rows.
    () => [...new Set(filteredCards.map((c) => c.id))].filter((id) => selectedIds.has(id)),
    [filteredCards, selectedIds]
  );

  /** What is ticked by now, for an answer that comes later. */
  const tickedRef = useRef(selectedVisibleIds);
  tickedRef.current = selectedVisibleIds;

  const toggleSelectId = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleBatch = async (to: CardStatus, snoozedUntil?: string) => {
    if (batchBusy) return;
    setBatchBusy(true);
    const ticked = selectedVisibleIds.flatMap((id) => snapshot.cards.find((card) => card.id === id) ?? []);
    const goesAlong = !ticked.some((card) => rowsOfCard(card).length > 1) ? undefined
      : ticked.length === 1 ? 'Its questions for other days went with it.' : 'Their questions for other days went with them.';
    await moveCards(ticked, to, {
      show: onSnapshot,
      snoozedUntil,
      also: [to === 'done' || to === 'hidden' ? leftBehind(ticked) : undefined, goesAlong].filter(Boolean).join(' ') || undefined,
      // What could not be moved stays ticked for another try.
      onMoved: (ids) => {
        setSelectedIds((now) => new Set([...now].filter((id) => !ids.includes(id))));
        if (tickedRef.current.every((id) => ids.includes(id))) setSelectMode(false);
      },
    }).finally(() => setBatchBusy(false));
  };

  // A phone shows either the list or the card.
  const cardShown = isLargeViewport || mobileDetailOpen;
  useEffect(() => onCardShown?.(cardShown), [cardShown, onCardShown]);

  /** The open question of Flow, once the list does not ask it any more. The state has no card for it then. */
  const lastQuestion = useRef<InboxCard | null>(null);
  const wasOpen = lastQuestion.current?.id === selectedCardId ? lastQuestion.current : null;
  const goneQuestion = useMemo(() => wasOpen && { ...wasOpen, status: 'done' as const }, [wasOpen]) ?? undefined;
  // The tab follows the open card when something outside the queue leads to it, such as a link, a
  // notification, the command palette or Workstreams, and when the card comes back to Open in front
  // of the person: they reopened it, or its time has come. Not while they tick cards, which another
  // tab would clear.
  const chosenCard = jumpRequest
    ? linkedCard(snapshot.cards, jumpRequest.cardId)
    : snapshot.cards.find((c) => c.id === selectedCardId) ?? goneQuestion;
  if (
    chosenCard &&
    tabOf(chosenCard) !== statusTab &&
    (jumpRequest || (cardShown && !selectMode && chosenCard.status === 'open'))
  ) {
    setStatusTab(tabOf(chosenCard));
  }

  const placeKey = `${statusTab}|${workspaceFilter}`;
  // Back in a group, its own open card counts, also when the list holds the one opened elsewhere,
  // and also when the group was changed in another view. Not when the filter only went where its group went.
  const backInGroup = !jumpRequest && listPlaces.has(placeKey) &&
    resolveFilter(lastShown.workspace ?? workspaceFilter, snapshot) !== workspaceFilter;
  useEffect(() => {
    lastShown.workspace = workspaceFilter;
  }, [workspaceFilter]);
  /** False until the person picks a card, searches, types in one, or returns with a saved choice: the first card stays open while the list fills up. */
  const chosenRef = useRef(Boolean(selectedCardId || reloadedCardId || jumpRequest || listPlaces.has(placeKey)));
  const lastPlaceRef = useRef<{ key: string; place: ListPlace } | null>(null);
  /** Which row of the chosen card is open. A link to a card is for the row that is needed first. */
  const [picked, setPicked] = useState<SeenRow | null>(() => lastShown.row ?? recallList().row ?? null);
  /** Opens a row of the list by its key. */
  const pickRow = useCallback((key: string) => {
    const rows = placeSnapRef.current.statusScopedCards;
    const row = rows.find((one) => rowKey(one) === key);
    if (row) setPicked(seenRow(row, rows));
    chosenRef.current = true;
    setMissingJumpCardId(null);
    onSelectCard(row?.id ?? key);
  }, [onSelectCard]);
  if (jumpRequest || detailBusy) chosenRef.current = true;
  /** The card on the screen, how it came there, and whether it stays there although it is closed. */
  const openRef = useRef<{ id: string; row: SeenRow | null; part?: CardPart; mount: number; list: string; came: CameAs | null; stays: boolean; itself?: boolean } | null>(null);
  const before = openRef.current?.list === placeKey ? openRef.current : null;
  const here = cardShown && chosenCard && before?.id === chosenCard.id ? chosenCard : null;
  const speaks = useAwaitsWords(here ? typedUnder(here) : '');
  const atCard = useIsAtIt(here?.id ?? '');
  if (here && (speaks || hasEditedDraft(here) || unsentOn(typedUnder(here)) !== null)) chosenRef.current = true;
  // One whose thread went to another group has left the list. It stays open until the person goes on.
  const movedCard = here && tabOf(here) === statusTab && !inGroup(here, workspaceFilter) ? here : null;
  // So does one that closed under the person's hands. What they wrote is on it, unless it goes along to the next ask.
  const staysClosed = (card: InboxCard, stayed: boolean) => {
    const theirs = isPutAway(card);
    if (!theirs && (speaks || hasEditedDraft(card))) return true;
    return !nextAskOf(card, snapshot.cards) && (stayed || (!theirs && unsentOn(typedUnder(card)) !== null));
  };
  const closedCard = here && before && statusTab === 'open' && here.status !== 'open' && staysClosed(here, before.stays) ? here : null;
  const place = listPlaces.get(placeKey) ?? (lastPlaceRef.current?.key === placeKey ? lastPlaceRef.current.place : undefined);
  const chosenRow = (() => {
    const id = backInGroup ? null : chosenCard?.id ?? reloadedCardId;
    const rows = statusScopedCards.filter((row) => row.id === id);
    if (jumpRequest || picked?.cardId !== id) return rows.find((row) => openPlacesOf(row).includes(jumpRequest?.question ?? -1)) ?? rows[0] ?? null;
    // Once its questions are dealt with the next row opens, and after a reload the first one of the card.
    return rowAgain(rows, picked) ?? (place?.open.id === id ? null : rows[0] ?? null);
  })();
  // The person's words settled all that the open row asks. While they are still at it, it stays, as a whole card does.
  const settledRow = ((): CardRow | null => {
    const part = before?.part;
    if (!here || !atCard || !part || !before.row || here.status !== 'open' || jumpRequest || picked?.cardId !== here.id) return null;
    if (picked.questions.some((place) => !before.row!.questions.includes(place)) || rowAgain(statusScopedCards, before.row)) return null;
    const answers = readAnswered(here);
    return before.row.questions.some((place) => answers[place]?.by === 'words') ? { ...here, part } : null;
  })();
  const activeCard: CardRow | null = missingJumpCardId
    ? null
    : !chosenRef.current
      ? (filteredCards[0] ?? null)
      : movedCard ?? closedCard ?? settledRow ?? openCardFor({
          listed: filteredCards,
          tab: statusScopedCards,
          chosenId: chosenRow && rowKey(chosenRow),
          place,
          // The agent's report on a failed run takes the place of the card the run had before it.
          replacementFor: (gone, place) => {
            const now = snapshot.cards.find(({ id }) => id === gone.id);
            const next = now ? nextAskOf(now, snapshot.cards) : null;
            return (next && filteredCards.find(({ id }) => id === next.id)) ??
              linkedCard(statusScopedCards, gone.id) ?? findReplacementCard(gone, filteredCards, new Set(place.ids));
          },
        });
  /** The card stays as it is on the page while its row gets or loses questions, and starts anew for another row. */
  const last = openRef.current;
  const sameRow = Boolean(activeCard && last?.id === activeCard.id &&
    (!last.row || activeCard.status !== 'open' || activeCard === settledRow || activeCard === movedCard || rowAgain(statusScopedCards, last.row) === activeCard));
  const mount = (last?.mount ?? 0) + (sameRow ? 0 : 1);
  /** Nobody opened this card: the one before it went, and it stands in that one's place. What is pressed too soon was meant for that one.
      Who closes or hides one card after the other goes on, since that tells nobody anything and has Undo. */
  const isCleared = chosenCard && chosenCard.status !== 'snoozed' && (
    isPutAway(chosenCard) || (!sameRow && before?.row?.cardId === chosenCard.id && closedRowHere(chosenCard, before.row.questions))
  );
  const itself = sameRow ? Boolean(last?.itself) : Boolean(before && activeCard && !isCleared && !(chosenRow && rowKey(chosenRow) === rowKey(activeCard)));
  const settled = useSettled(mount);
  const tooSoon = useRef<() => boolean>(() => false);
  tooSoon.current = () => itself && !settled();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const { key, target, metaKey, ctrlKey } = event;
      const onCard = target === document.body || Boolean(cardRef.current?.contains(target as Node));
      if (!(key === 'Enter' ? onCard : CARD_KEYS.test(key) && !metaKey && !ctrlKey && !isTypingTarget(target)) || !tooSoon.current()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    // Before the keys of the card itself
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  const placeSnapRef = useRef({ placeKey, statusScopedCards, activeCard, stays: movedCard ?? closedCard ?? settledRow });
  placeSnapRef.current = { placeKey, statusScopedCards, activeCard, stays: movedCard ?? closedCard ?? settledRow };
  const markChosen = useCallback(() => {
    if (chosenRef.current) return;
    chosenRef.current = true;
    const snap = placeSnapRef.current;
    if (snap.activeCard && !snap.stays) {
      listPlaces.set(snap.placeKey, { ids: snap.statusScopedCards.map(rowKey), open: snap.activeCard });
    }
  }, []);
  /** Set when nobody opened this card: the one before it closed, and not by the person's own doing. */
  const came = ((): CameAs | null => {
    if (!before || !activeCard) return null;
    if (before.id === activeCard.id) return sameRow ? before.came : null;
    if (jumpRequest || selectedCardId !== before.id) return null;
    if (chosenCard && nextAskOf(chosenCard, snapshot.cards)?.id === activeCard.id) return 'along';
    return chosenCard && (isPutAway(chosenCard) || endedHere(chosenCard)) ? null : 'instead';
  })();

  useEffect(() => {
    const row = activeCard === settledRow ? openRef.current?.row ?? null : activeCard?.status === 'open' ? seenRow(activeCard, statusScopedCards) : null;
    openRef.current = activeCard && { id: activeCard.id, row, part: activeCard.part, mount, list: placeKey, came, stays: activeCard === closedCard, itself };
    if (row) {
      lastShown.row = row;
      rememberList({ row });
      setPicked((now) => (JSON.stringify(now) === JSON.stringify(row) ? now : row));
    }
    // Where the one that has left the list stood says which card comes after it.
    if (activeCard && !movedCard && !closedCard && !settledRow) {
      const place = { ids: statusScopedCards.map(rowKey), open: activeCard };
      lastPlaceRef.current = { key: placeKey, place };
      if (chosenRef.current) listPlaces.set(placeKey, place);
    }
  }, [placeKey, statusScopedCards, activeCard, movedCard, closedCard, settledRow, came, mount, itself]);

  const went = useFollowAsks(snapshot.cards, Date.parse(snapshot.syncedAt) || nowMs, groupScope);
  useLayoutEffect(() => {
    // The words went along to the next ask, and the caret goes with them.
    if (came === 'along') goOnTyping(cardRef.current?.querySelector<HTMLTextAreaElement>('[data-prompt-composer] textarea'), true);
  }, [came, activeCard?.id, went]);

  const handledJumpNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!jumpRequest || handledJumpNonceRef.current === jumpRequest.nonce) return;
    handledJumpNonceRef.current = jumpRequest.nonce;
    setMobileDetailOpen(true);
    if (chosenCard) {
      setMissingJumpCardId(null);
      if (!filteredCards.some((c) => c.id === chosenCard.id)) {
        setQueueQuery('');
        setThreadFilter(null);
      }
      setSelectMode(false);
      setSelectedIds(new Set());
      onSelectCard(chosenCard.id);
    } else {
      setMissingJumpCardId(jumpRequest.cardId);
      onSelectCard(null);
      toast.warning('Card not found', {
        description: 'That link points to a card that was removed or is no longer available.',
      });
    }
    onJumpHandled?.();
  }, [jumpRequest, chosenCard, filteredCards, onSelectCard, onJumpHandled]);

  useEffect(() => {
    if (jumpRequest || missingJumpCardId) return;
    setReloadedCardId(null);
    const openId = activeCard?.id ?? null;
    if (openId !== selectedCardId) onSelectCard(openId);
  }, [jumpRequest, missingJumpCardId, activeCard, selectedCardId, onSelectCard]);

  // Kept for a reload: the tab, and the card when it is on the screen.
  useEffect(() => rememberList({ tab: statusTab }), [statusTab]);
  const cardOnScreenId = cardShown && activeCard ? activeCard.id : null;
  useEffect(() => {
    setActiveChunkRecoveryCardId(cardOnScreenId);
    persistChunkReloadCardId(cardOnScreenId);
  }, [cardOnScreenId]);
  useEffect(() => () => setActiveChunkRecoveryCardId(null), []);
  // What is written to the maintenance agent meanwhile is about this card.
  useEffect(() => showsNow(cardOnScreenId && activeCard ? aboutCard(activeCard) : null), [cardOnScreenId, activeCard]);
  useEffect(() => () => showsNow(null), []);

  // An alert closes by itself, also while it is read. Another card then stands in its place, so a word says why.
  const alertOnScreen = useRef<InboxCard | null>(null);
  useEffect(() => {
    const before = alertOnScreen.current;
    alertOnScreen.current = cardShown && activeCard && isHostAlert(activeCard) && activeCard.status !== 'done' ? activeCard : null;
    if (!before || before.id === activeCard?.id) return;
    const now = snapshot.cards.find((c) => c.id === before.id);
    // The card of a machine that is connected again is not kept.
    const connectedAgain = !now && (before.metadata.environment as Source | undefined)?.signIn;
    if (now?.resolutionNote === 'machine_connected') {
      toast.success(`${plainWords(before.sender ?? '')} is connected`, { description: 'Its threads come into this inbox now.' });
    } else if (connectedAgain || (now && isOver(now))) {
      toast.success('Card closed, its cause is gone', { description: `“${plainWords(before.title)}”` });
    }
  }, [snapshot.cards, activeCard, cardShown]);

  // So does a question once the list does not ask it any more.
  useEffect(() => {
    const before = lastQuestion.current;
    lastQuestion.current = activeCard && isFlowCard(activeCard) ? snapshot.cards.find(({ id }) => id === activeCard.id) ?? before : null;
    if (!before || !flow || !cardShown || before.status !== 'open' || before.id === activeCard?.id || snapshot.cards.some(({ id }) => id === before.id)) return;
    toast('Question closed', { description: `“${startOf(cardHeadline(before), 90)}” is not in the list of Flow any more.` });
  }, [snapshot.cards, activeCard, cardShown, flow]);

  // Leaving the view would drop a batch selection, attached files or an edited draft.
  const busy = selectMode || detailBusy;
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  // J and K walk the queue from anywhere outside a text field. The arrows do too, unless
  // focus is in the conversation, where they scroll, or in a toolbar or tab strip.
  useEffect(() => {
    ensureShortcutGuardInstalled();
    if (paletteOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === 'Escape') {
        if (
          !isTypingTarget(event.target) &&
          !(event.target instanceof HTMLElement && event.target.isContentEditable) &&
          !isOverlayTarget(event.target) &&
          selectMode
        ) {
          setSelectMode(false);
          setSelectedIds(new Set());
        }
        return;
      }
      if (isShortcutSuppressedAfterInvoluntaryBlur()) return;
      handleInboxQueueNavigationKey({
        event,
        cards: filteredCards.map((row) => ({ id: rowKey(row) })),
        activeCardId: activeCard && rowKey(activeCard),
        selectMode,
        container: rootRef.current,
        onSelectCard: pickRow,
      });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [paletteOpen, selectMode, filteredCards, activeCard, pickRow]);

  // The open card has its keys unless Select mode or the palette has them.
  const keysEnabled = !paletteOpen && !selectMode && cardShown;
  const coverageIncomplete = Boolean(
    snapshot.t3Coverage &&
      (snapshot.t3Coverage.incomplete ||
        snapshot.t3Coverage.threadsOmitted > 0 ||
        snapshot.t3Coverage.messageWindowsTruncated > 0)
  );
  // A group or a thread that is picked hides cards that wait all the same, and so does ticking cards.
  const inTab = snapshot.cards.filter((card) => tabOf(card) === statusTab).flatMap(rowsOf).length;
  const empty = emptyWords({
    tab: statusTab, searched: Boolean(queueQuery.trim()), outside: inTab - filteredCards.length, leftOut: coverageIncomplete,
    t3: snapshot.t3, unconnected: snapshot.unconnected, there: onDuskComputer() ? null : snapshot.hostName,
  });

  return (
    <div ref={rootRef} data-inbox-view className="flex h-full min-h-0 flex-col">
      {snapshot.t3Coverage?.incomplete && (
        <div inert={covering || undefined} className="shrink-0 border-b border-[var(--hairline)] px-3 py-2 sm:px-4">
          <T3CoverageBanner coverage={snapshot.t3Coverage} />
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <InboxQueue
        hiddenOnMobile={mobileDetailOpen && !phone && !isLargeViewport}
        covered={covering}
        placeKey={placeKey}
        statusTab={statusTab}
        onStatusTab={(tab) => {
          setMissingJumpCardId(null);
          setStatusTab(tab);
          onSelectCard(null);
        }}
        query={queueQuery}
        onQuery={(nextQuery) => {
          if (nextQuery && activeCard) {
            chosenRef.current = true;
            if (!movedCard && !closedCard) listPlaces.set(placeKey, { ids: statusScopedCards.map(rowKey), open: activeCard });
          }
          setQueueQuery(nextQuery);
        }}
        threadFilter={threadFilter}
        onClearThreadFilter={() => setThreadFilter(null)}
        cards={filteredCards}
        sections={openSections}
        activeCardId={activeCard && rowKey(activeCard)}
        marksOpenCard={isLargeViewport || !touch}
        nowMs={queueNowMs}
        onHand={onQueueHand}
        workspaceLabelFor={groupLabel}
        selectMode={selectMode}
        selectedIds={selectedIds}
        selectedCount={selectedVisibleIds.length}
        batchBusy={batchBusy}
        // Below this width the list is all there is to see.
        empty={isLargeViewport || selectMode ? null : <EmptyInbox words={empty} onFix={onOpenSettings} />}
        emptyLine={empty.kind === 'unconnected' ? `${empty.title}.` : undefined}
        onToggleSelectMode={() => {
          setSelectMode((on) => !on);
          setSelectedIds(new Set());
        }}
        onToggleSelected={toggleSelectId}
        onSelectAll={(all) => setSelectedIds(all ? new Set(filteredCards.map((c) => c.id)) : new Set())}
        onBatch={(to, snoozedUntil) => void handleBatch(to, snoozedUntil)}
        onOpenCard={(key) => {
          pickRow(key);
          setMobileDetailOpen(true);
        }}
        above={statusTab === 'open' && !selectMode && (
          <NotSent
            cards={snapshot.cards}
            scope={groupScope}
            openCardId={isLargeViewport || !touch ? (activeCard?.id ?? null) : null}
            shows={showsUnsent}
            covered={cardShown && !isLargeViewport}
            onOpen={(id) => {
              chosenRef.current = true;
              setMissingJumpCardId(null);
              // It opens in this list, where it stands.
              openRef.current = { id, row: null, mount: (openRef.current?.mount ?? 0) + 1, list: placeKey, came: null, stays: true };
              onSelectCard(id);
              setMobileDetailOpen(true);
            }}
          />
        )}
      />

      <section
        ref={cardRef}
        aria-label="Card"
        tabIndex={covering ? -1 : undefined}
        data-covers-phone={covering || undefined}
        onInputCapture={markChosen}
        onClickCapture={(event) => {
          // The way back to the list sends nothing
          if (tooSoon.current() && !(event.target as Element | null)?.closest?.('[aria-label="Back to Needs you"]')) {
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          if ((event.target as Element | null)?.closest?.('button, a, input, textarea, select, [role="button"], [role="option"], [role="menuitem"], [contenteditable="true"]')) {
            markChosen();
          }
        }}
        style={covering && area ? { top: area.top, height: area.height } : undefined}
        className={cn(
          mobileDetailOpen ? 'flex' : 'hidden lg:flex',
          'min-h-0 min-w-0 flex-col overflow-hidden',
          covering
            ? 'fixed inset-x-0 top-0 z-40 h-dvh bg-[var(--surface)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] outline-none'
            : 'relative flex-1'
        )}
      >
        {missingJumpCardId ? (
          <div data-missing-card className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
            <div className="mx-auto mb-4 flex size-11 items-center justify-center rounded-2xl bg-[var(--u-high-soft)] text-[var(--u-high-ink)]">
              <AlertCircle className="size-5" aria-hidden />
            </div>
            <h2 className="text-[19px] leading-[26px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>
              Card not found
            </h2>
            <p className="mt-1 max-w-sm text-[13px] leading-[19px] text-[var(--ink-secondary)]">
              This link points to a card that is no longer available or has been removed. No other card was opened automatically.
            </p>
            <div className="mt-4">
              <Button
                type="button"
                size="compact"
                variant="secondary"
                onClick={() => {
                  setMissingJumpCardId(null);
                  setStatusTab('open');
                  setMobileDetailOpen(false);
                }}
              >
                Show open queue
              </Button>
            </div>
          </div>
        ) : activeCard ? (
          // A card that cannot be drawn leaves the list alone, and every other card in it.
          <ChunkErrorBoundary
            key={`${activeCard.id} ${mount}`}
            label="this card"
            resetKey={activeCard.updatedAt}
            back={<BackToList onBack={() => setMobileDetailOpen(false)} />}
          >
            {isHostAlert(activeCard) ? (
              <AlertCard
                card={activeCard}
                nowMs={nowMs}
                keysEnabled={keysEnabled}
                onSnapshot={onSnapshot}
                onOpenConnectors={onOpenConnectors}
                onOpenTidyingPlan={onOpenTidyingPlan}
                onBack={() => setMobileDetailOpen(false)}
              />
            ) : isFlowCard(activeCard) ? (
              <Suspense fallback={null}>
                <FlowAsk card={activeCard} state={flow} nowMs={nowMs} phone={phone} own={{ snapshot, onSnapshot, keysEnabled }} onBack={() => setMobileDetailOpen(false)} />
              </Suspense>
            ) : (
              <CardDetail
                card={activeCard}
                snapshot={snapshot}
                nowMs={nowMs}
                workspaceLabel={groupLabel(activeCard)}
                threadCount={activeCard.threadId ? (threadCardCounts.get(activeCard.threadId) ?? 0) : 0}
                threadFilterActive={Boolean(threadFilter && threadFilter.threadId === activeCard.threadId)}
                onToggleThreadFilter={() => {
                  const threadId = activeCard.threadId;
                  if (!threadId) return;
                  setThreadFilter((current) =>
                    current?.threadId === threadId ? null : { threadId, title: activeCard.threadTitle ?? 'Thread' }
                  );
                }}
                keysEnabled={keysEnabled}
                onSnapshot={onSnapshot}
                onOpenHealth={onOpenHealth}
                onOpenTidyingPlan={onOpenTidyingPlan}
                onBusyChange={setDetailBusy}
                onInteract={markChosen}
                onBack={() => setMobileDetailOpen(false)}
                came={came}
                providerCatalog={providerCatalog}
                onRefreshCatalog={onRefreshCatalog}
                connectorNudges={connectorNudges}
                onOpenComms={onOpenComms}
                onOpenConnectors={onOpenConnectors}
                onOpenCard={onJumpToCard}
                rows={activeCard.status !== 'open' ? undefined : statusScopedCards.filter(({ id }) => id === activeCard.id)}
                onOpenRow={pickRow}
              />
            )}
          </ChunkErrorBoundary>
        ) : (
          <EmptyInbox words={empty} onFix={onOpenSettings}>
            {mobileDetailOpen && <div className="mb-6"><BackToList onBack={() => setMobileDetailOpen(false)} /></div>}
          </EmptyInbox>
        )}
      </section>
      </div>
    </div>
  );
}
