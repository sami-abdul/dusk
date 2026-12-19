import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  ExternalLink,
  Mail,
  MessageCircle,
  MessageSquare,
  Phone,
  Search,
  X,
  type LucideIcon,
} from 'lucide-react';
import { ChatThread } from '@/components/chat/ChatThread';
import { DraftEditor } from '@/components/chat/DraftEditor';
import type { ChatMessage } from '@/components/chat/grouping';
import { JumpToLatest } from '@/components/chat/JumpToLatest';
import { DraftConfirmBar } from '@/components/composer/DraftConfirmBar';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { FluidLabel } from '@/components/FluidLabel';
import { toast } from '@/components/liquid-glass/glass-toast';
import { ToneBadge } from '@/components/ToneBadge';
import { Button } from '@/components/ui/button';
import { InputMessage } from '@/components/ui/input-message';
import { MessageScroller, MessageScrollerContent } from '@/components/ui/message-scroller';
import { Tabs, TabsItem } from '@/components/ui/tabs';
import { useFluidHover, useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import { api, formatPktTime, formatRelativeTime, safeHttpUrl } from '@/lib/api';
import {
  commsPreviewLine,
  commsSubjectLine,
  countWaitingOnOperator,
  describeCommsAttention,
  isPendingDraft,
  isWaitingOnOperator,
  normalizeChannelGroup,
  type CommsChannelGroup,
} from '@/lib/comms';
import type { CommsItem, DashboardSnapshot } from '@/lib/types';
import { cn } from '@/lib/utils';

interface CommsViewProps {
  snapshot: DashboardSnapshot;
  workspaceFilter: string;
  selectedId?: string | null;
  jumpRequest?: { commsId: string; nonce: number } | null;
  onJumpHandled?: () => void;
  onSelectId?: (id: string | null) => void;
  onSnapshot: (snap: DashboardSnapshot) => void;
  onBusyChange?: (busy: boolean) => void;
}

type CommsTab = 'waiting_on_you' | 'drafts' | 'all';
const TAB_ORDER: CommsTab[] = ['waiting_on_you', 'drafts', 'all'];
const TAB_LABELS: Record<CommsTab, string> = { waiting_on_you: 'Waiting on you', drafts: 'Drafts', all: 'All' };
type ChannelFilter = 'all' | Exclude<CommsChannelGroup, 'Other'>;
const CHANNEL_FILTERS: ChannelFilter[] = ['all', 'WhatsApp', 'Missive', 'Email', 'Calls'];

const EMPTY_COPY: Record<CommsTab, { title: string; line: string }> = {
  waiting_on_you: {
    title: 'Nobody is waiting on you',
    line: 'When a client or a teammate writes and you have not replied, the conversation shows up here.',
  },
  drafts: {
    title: 'No drafts to confirm',
    line: 'Drafts the agents write for you wait here until you send them yourself and confirm.',
  },
  all: { title: 'No conversations', line: 'Nothing matches this filter.' },
};

function channelIcon(channel: string): LucideIcon {
  const group = normalizeChannelGroup(channel);
  if (group === 'Email') return Mail;
  if (group === 'Calls') return Phone;
  if (group === 'WhatsApp') return MessageCircle;
  return MessageSquare;
}

/**
 * A conversation as chat messages. The collector keeps the recent messages of a conversation;
 * a row that has none (an email digest, a call record, a draft) reads as one message.
 */
export function buildCommsChat(item: CommsItem, draftText: string | null): ChatMessage[] {
  const pendingDraft = isPendingDraft(item);
  const out: ChatMessage[] = (item.messages ?? []).map((m) => ({
    id: m.id,
    side: m.isOperator ? 'out' : 'in',
    sender: m.isOperator ? 'You' : m.sender,
    sentAt: m.sentAt,
    text: m.text,
    delivery: m.isOperator ? 'read' : undefined,
  }));

  if (pendingDraft) {
    out.push({ id: `draft:${item.id}`, side: 'out', sender: 'You', sentAt: null, text: draftText ?? item.fullText, variant: 'draft' });
    return out;
  }
  if (out.length === 0 && item.fullText.trim()) {
    const outbound = item.direction === 'outbound_draft' || item.direction === 'waiting_external';
    out.push({
      id: `body:${item.id}`,
      side: outbound ? 'out' : 'in',
      sender: outbound ? 'You' : item.contact,
      sentAt: item.updatedAt,
      text: item.fullText,
      delivery: outbound ? 'sent' : undefined,
    });
  }
  return out;
}

function CommsRow({
  item,
  index,
  selected,
  handledInInbox,
  registerItem,
  onSelect,
}: {
  item: CommsItem;
  index: number;
  selected: boolean;
  handledInInbox: boolean;
  registerItem: (index: number, el: HTMLElement | null) => void;
  onSelect: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useRegisterFluidHoverItem(registerItem, index, ref);
  const attention = describeCommsAttention(item);

  return (
    <button
      ref={ref}
      type="button"
      onClick={onSelect}
      aria-current={selected ? 'true' : undefined}
      data-comms-row
      data-comms-id={item.id}
      data-attention={attention.kind}
      className={cn(
        'relative flex w-full flex-col gap-1 rounded-xl px-3 py-2.5 text-left outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--brand)]',
        selected && 'z-10 bg-[var(--selected)] shadow-[inset_0_0_0_1px_var(--hairline-strong)]'
      )}
    >
      <span className="relative z-10 flex items-baseline justify-between gap-2">
        <span className="truncate text-[13px] leading-[19px] text-[var(--ink)]">
          <FluidLabel active={selected || attention.kind === 'waiting_on_you'}>{item.contact}</FluidLabel>
        </span>
        <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--ink-tertiary)]">
          {formatRelativeTime(item.updatedAt)}
        </span>
      </span>
      <span className="relative z-10 line-clamp-2 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">{commsPreviewLine(item)}</span>
      <span className="relative z-10 mt-0.5 flex flex-wrap items-center gap-1">
        <ToneBadge tone="neutral">{item.channel}</ToneBadge>
        {attention.kind === 'waiting_on_you' ? (
          <ToneBadge tone="brand">{attention.label}</ToneBadge>
        ) : attention.kind === 'draft' ? (
          <ToneBadge tone={handledInInbox ? 'neutral' : 'high'}>{handledInInbox ? 'In Needs you' : attention.label}</ToneBadge>
        ) : (
          <span className="text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">{attention.label}</span>
        )}
      </span>
    </button>
  );
}

/**
 * Conversations with people. The default tab lists exactly the conversations the rail badge
 * counts: a client or a teammate wrote last and no reply has gone out. Outbound text is only
 * ever a draft here: the operator copies it, sends it in the channel, then confirms.
 */
export function CommsView({
  snapshot,
  workspaceFilter,
  selectedId: controlledSelectedId,
  jumpRequest,
  onJumpHandled,
  onSelectId,
  onSnapshot,
  onBusyChange,
}: CommsViewProps) {
  const [tab, setTab] = useState<CommsTab>('waiting_on_you');
  const [channelFilter, setChannelFilter] = useState<ChannelFilter>('all');
  const [query, setQuery] = useState('');
  const [localSelectedId, setLocalSelectedId] = useState<string | null>(null);
  const selectedId = controlledSelectedId ?? localSelectedId;
  const setSelectedId = (id: string | null) => {
    setLocalSelectedId(id);
    onSelectId?.(id);
  };
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [revisionNote, setRevisionNote] = useState('');
  const [revising, setRevising] = useState(false);
  const [editableDraft, setEditableDraft] = useState('');
  const handledJumpNonceRef = useRef<number | null>(null);

  // An explicit jump from outside (the command palette) widens the view once, so the target
  // conversation is listed whatever tab was open.
  useEffect(() => {
    if (!jumpRequest || handledJumpNonceRef.current === jumpRequest.nonce) return;
    const match = snapshot.comms.find((c) => c.id === jumpRequest.commsId);
    handledJumpNonceRef.current = jumpRequest.nonce;
    if (!match || match.state === 'archived') {
      onJumpHandled?.();
      return;
    }
    setTab('all');
    setChannelFilter('all');
    setQuery('');
    setLocalSelectedId(match.id);
    setMobileDetailOpen(true);
    onJumpHandled?.();
  }, [jumpRequest, snapshot.comms, onJumpHandled]);

  const openDraftThreadIds = useMemo(
    () =>
      new Set(
        snapshot.cards
          .filter((c) => c.status === 'open' && c.kind === 'outbound_draft' && c.threadId)
          .map((c) => c.threadId!)
      ),
    [snapshot.cards]
  );

  const scoped = useMemo(
    () =>
      snapshot.comms.filter(
        (c) => c.state !== 'archived' && (workspaceFilter === 'all' || c.workspace === workspaceFilter)
      ),
    [snapshot.comms, workspaceFilter]
  );

  // The same predicate as the rail badge and the server count: keep the three in step.
  const waitingCount = useMemo(() => countWaitingOnOperator(snapshot.comms, workspaceFilter), [snapshot.comms, workspaceFilter]);

  const tabScopedItems = useMemo(() => {
    if (tab === 'waiting_on_you') return scoped.filter(isWaitingOnOperator);
    if (tab === 'drafts') {
      return scoped.filter((c) => isPendingDraft(c) && (!c.threadId || !openDraftThreadIds.has(c.threadId)));
    }
    return scoped;
  }, [scoped, tab, openDraftThreadIds]);

  const channelCounts = useMemo(() => {
    const counts: Record<ChannelFilter, number> = { all: tabScopedItems.length, WhatsApp: 0, Missive: 0, Email: 0, Calls: 0 };
    for (const c of tabScopedItems) {
      const group = normalizeChannelGroup(c.channel);
      if (group !== 'Other') counts[group]++;
    }
    return counts;
  }, [tabScopedItems]);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tabScopedItems.filter((c) => {
      if (channelFilter !== 'all' && normalizeChannelGroup(c.channel) !== channelFilter) return false;
      if (!q) return true;
      return `${c.contact} ${c.subject} ${c.preview} ${c.channel}`.toLowerCase().includes(q);
    });
  }, [tabScopedItems, channelFilter, query]);

  const active = items.find((i) => i.id === selectedId) ?? items[0] ?? null;
  const activeId = active?.id ?? null;
  const activeFullText = active?.fullText ?? '';
  const activePendingDraft = active ? isPendingDraft(active) : false;
  useEffect(() => {
    setEditableDraft(activeFullText);
    setRevisionNote('');
  }, [activeId, activeFullText]);

  const hasUnsavedEdits = (activePendingDraft && editableDraft !== activeFullText) || revisionNote.trim().length > 0;
  useEffect(() => {
    onBusyChange?.(hasUnsavedEdits);
  }, [hasUnsavedEdits, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  const listRef = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(listRef, { axis: 'y' });

  const chat = useMemo(() => (active ? buildCommsChat(active, activePendingDraft ? editableDraft : null) : []), [active, activePendingDraft, editableDraft]);
  const attention = active ? describeCommsAttention(active) : null;
  const sourceUrl = active ? safeHttpUrl(active.threadLink) : null;
  const ActiveIcon = active ? channelIcon(active.channel) : MessageSquare;

  const archive = async (item: CommsItem) => {
    try {
      const res = await api.confirmComms(item.id, 'archive');
      onSnapshot(res.snapshot);
      toast('Conversation archived from feed');
    } catch (err) {
      toast.error('Archive failed', { description: (err as Error).message });
    }
  };

  const requestRevision = async (item: CommsItem, note: string) => {
    const text = note.trim();
    if (!text || revising) return;
    setRevising(true);
    try {
      const res = await api.confirmComms(item.id, 'request_revision', text);
      onSnapshot(res.snapshot);
      setRevisionNote('');
      toast.success('Revision request sent to thread');
    } catch (err) {
      toast.error('Revision request failed', { description: (err as Error).message });
    } finally {
      setRevising(false);
    }
  };

  const empty = query.trim() || channelFilter !== 'all' ? EMPTY_COPY.all : EMPTY_COPY[tab];

  return (
    <div data-comms-view data-comms-tab={tab} className="flex h-full min-h-0 flex-col lg:flex-row">
      <aside
        aria-label="Conversations"
        className={cn(
          mobileDetailOpen ? 'hidden lg:flex' : 'flex',
          'min-h-0 w-full flex-1 flex-col border-[var(--hairline)] lg:w-[360px] lg:flex-none lg:border-r'
        )}
      >
        <div className="px-3.5 pt-3.5 pb-2.5">
          <div className="flex h-7 items-center justify-between gap-2">
            <h1 className="text-[17px] leading-none text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>
              Comms
            </h1>
            <ToneBadge tone={waitingCount > 0 ? 'brand' : 'ok'} numeric data-waiting-count={waitingCount}>
              {waitingCount > 0 ? `${waitingCount} waiting on you` : 'Nobody waiting'}
            </ToneBadge>
          </div>

          <Tabs
            size="compact"
            className="mt-2.5"
            aria-label="Conversations to show"
            idPrefix="comms-tab"
            selectedIndex={TAB_ORDER.indexOf(tab)}
            onSelect={(index) => setTab(TAB_ORDER[index] ?? 'waiting_on_you')}
          >
            {TAB_ORDER.map((key, index) => (
              <TabsItem key={key} index={index} label={TAB_LABELS[key]} />
            ))}
          </Tabs>

          <div className="relative mt-2.5">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--ink-tertiary)]" aria-hidden />
            <input
              type="text"
              aria-label="Filter comms"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter by contact, subject or channel"
              className="h-8 w-full rounded-lg border border-[var(--hairline)] bg-[var(--surface-raised)] pr-7 pl-8 text-[12.5px] text-[var(--ink)] outline-none transition-[border-color,box-shadow] placeholder:text-[var(--ink-muted)] focus:border-[var(--brand)] focus:shadow-[0_0_0_3px_var(--brand-soft)]"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear comms filter"
                onClick={() => setQuery('')}
                className="absolute top-1/2 right-1.5 flex size-5 -translate-y-1/2 items-center justify-center rounded text-[var(--ink-tertiary)] hover:text-[var(--ink)]"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>

          <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label="Channel">
            {CHANNEL_FILTERS.map((channel) => {
              const count = channelCounts[channel];
              if (channel !== 'all' && count === 0 && channelFilter !== channel) return null;
              const on = channelFilter === channel;
              return (
                <Button
                  key={channel}
                  type="button"
                  size="compact"
                  variant={on ? 'secondary' : 'ghost'}
                  aria-pressed={on}
                  data-channel-filter={channel}
                  className="px-2"
                  onClick={() => setChannelFilter(channel)}
                >
                  {`${channel === 'all' ? 'All channels' : channel} ${count}`}
                </Button>
              );
            })}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {items.length === 0 ? (
            <p data-comms-empty className="px-4 py-10 text-center text-[13px] leading-[19px] text-[var(--ink-tertiary)]">
              {empty.title}
            </p>
          ) : (
            <div ref={listRef} {...hover.handlers} className="relative flex flex-col gap-0.5">
              <FluidHoverHighlight hover={hover} className="rounded-xl" />
              {items.map((item, i) => (
                <CommsRow
                  key={item.id}
                  item={item}
                  index={i}
                  selected={item.id === active?.id}
                  handledInInbox={Boolean(isPendingDraft(item) && item.threadId && openDraftThreadIds.has(item.threadId))}
                  registerItem={hover.registerItem}
                  onSelect={() => {
                    setSelectedId(item.id);
                    setMobileDetailOpen(true);
                  }}
                />
              ))}
            </div>
          )}
        </div>
      </aside>

      <section
        aria-label="Conversation"
        className={cn(mobileDetailOpen ? 'flex' : 'hidden lg:flex', 'relative min-h-0 min-w-0 flex-1 flex-col overflow-hidden')}
      >
        {!active ? (
          <div data-comms-detail-empty className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
            {mobileDetailOpen && (
              <button
                type="button"
                onClick={() => setMobileDetailOpen(false)}
                className="mb-6 text-[12.5px] text-[var(--brand-ink)] underline-offset-2 hover:underline lg:hidden"
              >
                Back to Comms
              </button>
            )}
            <h2 className="text-[19px] leading-[26px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>
              {empty.title}
            </h2>
            <p className="mt-1 max-w-sm text-[13px] leading-[19px] text-[var(--ink-secondary)]">{empty.line}</p>
          </div>
        ) : (
          <div data-comms-detail data-comms-id={active.id} className="flex min-h-0 flex-1 flex-col">
            <header className="flex h-12 shrink-0 items-center gap-2.5 border-b border-[var(--hairline)] px-3 sm:px-4">
              <Button
                type="button"
                size="icon-compact"
                variant="ghost"
                aria-label="Back to Comms"
                className="lg:hidden"
                onClick={() => setMobileDetailOpen(false)}
              >
                <ArrowLeft />
              </Button>
              <ActiveIcon className="size-4 shrink-0 text-[var(--ink-tertiary)]" aria-hidden />
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-[13.5px] leading-[18px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>
                  {active.contact}
                </h2>
                <p className="truncate text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">
                  {[active.channel, commsSubjectLine(active), attention?.label, formatPktTime(active.updatedAt)]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              {sourceUrl && (
                <Button asChild size="icon-compact" variant="ghost" aria-label="Open source thread">
                  <a href={sourceUrl} target="_blank" rel="noopener noreferrer">
                    <ExternalLink />
                  </a>
                </Button>
              )}
              <Button type="button" size="compact" variant="ghost" leadingIcon={Archive} data-archive onClick={() => void archive(active)}>
                Archive
              </Button>
            </header>

            <MessageScroller key={active.id} label="Conversation" className="min-h-0 flex-1" viewportClassName="px-3 pt-3 pb-4 sm:px-5">
              <MessageScrollerContent className="mx-auto w-full max-w-[820px]">
                <ChatThread
                  messages={chat}
                  channelIcon={ActiveIcon}
                  renderBody={(message) =>
                    message.variant === 'draft' ? (
                      <DraftEditor
                        value={editableDraft}
                        original={active.fullText}
                        onChange={setEditableDraft}
                        label="Editable draft message"
                      />
                    ) : undefined
                  }
                />
              </MessageScrollerContent>
              <JumpToLatest />
            </MessageScroller>

            <div data-comms-dock className="shrink-0 border-t border-[var(--hairline)] bg-[var(--surface)] px-3 pt-2.5 pb-3 sm:px-5">
              <div className="mx-auto flex w-full max-w-[820px] flex-col gap-2.5">
                {activePendingDraft ? (
                  <>
                    <DraftConfirmBar
                      channel={active.channel}
                      contact={active.contact}
                      draftText={editableDraft.trim().length > 0 ? editableDraft : active.fullText}
                      onConfirm={async () => {
                        const res = await api.confirmComms(active.id, 'approved_sent');
                        onSnapshot(res.snapshot);
                        toast.success(`Marked sent for ${active.contact}`);
                      }}
                    />
                    {active.threadId && (
                      <InputMessage
                        data-revision-composer
                        value={revisionNote}
                        onValueChange={setRevisionNote}
                        onSend={(value) => void requestRevision(active, value)}
                        disabled={revising}
                        minRows={1}
                        maxRows={6}
                        sendLabel="Ask for a revision"
                        placeholder="Ask the agent to shorten it, change the tone or add a detail"
                        textareaProps={{ 'aria-label': 'Revision request' }}
                      />
                    )}
                  </>
                ) : (
                  <p data-comms-next className="px-1 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
                    {attention?.kind === 'waiting_on_you'
                      ? `${active.contact} is waiting on you. Reply in ${active.channel}: this clears once your reply shows up there.`
                      : `${attention?.label ?? 'No reply needed'}. Nothing is waiting on you here.`}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
