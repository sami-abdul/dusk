import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Check,
  Copy,
  ExternalLink,
  Mail,
  MessageSquare,
  Phone,
  Search,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { FluidLabel } from '@/components/FluidLabel';
import { GlassSlideToConfirm } from '@/components/liquid-glass/glass-slide-to-confirm';
import { toast } from '@/components/liquid-glass/glass-toast';
import { MarkdownText } from '@/components/MarkdownText';
import { useFluidHover, useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import { api, formatPktTime, formatRelativeTime } from '@/lib/api';
import type { CommsItem, DashboardSnapshot } from '@/lib/types';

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

type CommsTab = 'pending_drafts' | 'inbound' | 'waiting' | 'all';
type ChannelFilter = 'all' | 'WhatsApp' | 'Missive' | 'Email' | 'Calls';

function normalizeChannelGroup(channel: string): ChannelFilter {
  const low = channel.toLowerCase();
  if (low.includes('whatsapp')) return 'WhatsApp';
  if (low.includes('missive')) return 'Missive';
  if (low.includes('mail') || low.includes('zoho') || low.includes('gmail')) return 'Email';
  if (low.includes('call') || low.includes('fathom')) return 'Calls';
  return 'all';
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

  return (
    <button
      ref={ref}
      type="button"
      onClick={onSelect}
      className={`relative flex w-full flex-col gap-1 rounded-xl px-3.5 py-3 text-left ${
        selected ? 'bg-[var(--surface)] shadow-[inset_0_0_0_1px_var(--hairline-strong)] z-10' : ''
      }`}
    >
      <div className="relative z-10 flex items-center justify-between gap-2">
        <span className="truncate text-xs font-medium text-[var(--ink)]">
          <FluidLabel active={selected}>{item.contact}</FluidLabel>
        </span>
        <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--ink-muted)]">
          {formatRelativeTime(item.updatedAt)}
        </span>
      </div>
      <div className="relative z-10 line-clamp-2 text-xs leading-relaxed text-[var(--ink-secondary)]">
        {item.preview}
      </div>
      <div className="relative z-10 mt-0.5 flex items-center gap-1.5 text-[11px]">
        <span className="rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 text-[var(--ink-muted)]">
          {item.channel}
        </span>
        {item.direction === 'outbound_draft' && item.state === 'pending_review' && (
          handledInInbox ? (
            <span className="rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 font-medium text-[var(--ink-muted)]">
              In Needs you
            </span>
          ) : (
            <span className="rounded-full bg-[var(--warn-soft)] px-2 py-0.5 font-medium text-[var(--warn)]">
              Needs confirm
            </span>
          )
        )}
        {item.direction === 'inbound' && (
          <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 font-medium text-[var(--accent)]">
            Inbound
          </span>
        )}
      </div>
    </button>
  );
}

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
  const [tab, setTab] = useState<CommsTab>('all');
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
  const [editableDraft, setEditableDraft] = useState('');
  const [copied, setCopied] = useState(false);
  const handledJumpNonceRef = useRef<number | null>(null);

  // Reset filters ONLY once per explicit external jump (e.g. CommandPalette) and clear jumpRequest in App
  // so remounting CommsView never replays an old jump.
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

  const tabScopedItems = useMemo(() => {
    return snapshot.comms.filter((c) => {
      if (c.state === 'archived') return false;
      if (workspaceFilter !== 'all' && c.workspace !== workspaceFilter) return false;
      if (tab === 'pending_drafts') {
        return (
          c.direction === 'outbound_draft' &&
          c.state === 'pending_review' &&
          (!c.threadId || !openDraftThreadIds.has(c.threadId))
        );
      }
      if (tab === 'inbound') return c.direction === 'inbound';
      if (tab === 'waiting') return c.direction === 'waiting_external';
      return true;
    });
  }, [snapshot.comms, workspaceFilter, tab, openDraftThreadIds]);

  const channelCounts = useMemo(() => {
    const counts: Record<ChannelFilter, number> = {
      all: tabScopedItems.length,
      WhatsApp: 0,
      Missive: 0,
      Email: 0,
      Calls: 0,
    };
    for (const c of tabScopedItems) {
      const grp = normalizeChannelGroup(c.channel);
      if (grp !== 'all') counts[grp]++;
    }
    return counts;
  }, [tabScopedItems]);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tabScopedItems.filter((c) => {
      if (channelFilter !== 'all' && normalizeChannelGroup(c.channel) !== channelFilter) {
        return false;
      }
      if (!q) return true;
      return `${c.contact} ${c.subject} ${c.preview} ${c.channel}`.toLowerCase().includes(q);
    });
  }, [tabScopedItems, channelFilter, query]);

  const active = items.find((i) => i.id === selectedId) ?? items[0] ?? null;
  const activeId = active?.id ?? null;
  const activeFullText = active?.fullText ?? '';
  useEffect(() => {
    setEditableDraft(activeFullText);
    setCopied(false);
  }, [activeId, activeFullText]);

  const hasUnsavedEdits = editableDraft !== activeFullText || revisionNote.trim().length > 0;
  useEffect(() => {
    onBusyChange?.(hasUnsavedEdits);
  }, [hasUnsavedEdits, onBusyChange]);
  useEffect(() => {
    return () => onBusyChange?.(false);
  }, [onBusyChange]);
  const listRef = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(listRef, { axis: 'y' });

  return (
    <div className="flex h-full min-h-0 flex-col lg:flex-row">
      <aside
        className={`${
          mobileDetailOpen ? 'hidden lg:flex' : 'flex'
        } min-h-0 w-full flex-1 flex-col border-b border-[var(--hairline)] bg-[var(--rail)]/65 lg:w-[360px] lg:flex-none lg:border-r lg:border-b-0`}
      >
        <div className="border-b border-[var(--hairline)] px-4 py-3">
          <h1 className="font-display text-[22px] text-[var(--ink)]">Comms &amp; Drafts</h1>
          <div className="mt-2.5 flex flex-wrap gap-1 text-xs">
            {(
              [
                ['all', 'All'],
                ['pending_drafts', 'Drafts'],
                ['inbound', 'Inbound'],
                ['waiting', 'Waiting'],
              ] as [CommsTab, string][]
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setTab(k)}
                className={`rounded-md px-2.5 py-1 transition-colors ${
                  tab === k
                    ? 'bg-[var(--surface)] font-medium text-[var(--ink)] shadow-[inset_0_0_0_1px_var(--hairline-strong)]'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Search box */}
          <div className="relative mt-2.5">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
            <input
              type="text"
              aria-label="Filter comms"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter by contact, subject, channel..."
              className="h-8 w-full rounded-lg border border-[var(--hairline)] bg-[var(--surface)] pr-7 pl-8 text-xs text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear comms filter"
                onClick={() => setQuery('')}
                className="absolute top-1/2 right-2 -translate-y-1/2 text-[var(--ink-muted)] hover:text-[var(--ink)]"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>

          {/* Channel pills */}
          <div className="mt-2 flex flex-wrap gap-1 text-[11px]">
            {(['all', 'WhatsApp', 'Missive', 'Email', 'Calls'] as ChannelFilter[]).map((ch) => {
              const count = channelCounts[ch];
              if (ch !== 'all' && count === 0 && channelFilter !== ch) return null;
              return (
                <button
                  key={ch}
                  type="button"
                  onClick={() => setChannelFilter(ch)}
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 transition-colors ${
                    channelFilter === ch
                      ? 'bg-[var(--ink)] font-medium text-[var(--surface)]'
                      : 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                  }`}
                >
                  <span>{ch === 'all' ? 'All channels' : ch}</span>
                  <span className="font-mono text-[10px] tabular-nums opacity-75">{count}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {items.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-[var(--ink-muted)]">
              No messages in this filter.
            </div>
          ) : (
            <div ref={listRef} {...hover.handlers} className="relative flex flex-col">
              <FluidHoverHighlight hover={hover} className="rounded-xl" />
              {items.map((item, i) => (
                <CommsRow
                  key={item.id}
                  item={item}
                  index={i}
                  selected={item.id === active?.id}
                  handledInInbox={Boolean(
                    item.direction === 'outbound_draft' &&
                      item.state === 'pending_review' &&
                      item.threadId &&
                      openDraftThreadIds.has(item.threadId)
                  )}
                  registerItem={hover.registerItem}
                  onSelect={() => {
                    setSelectedId(item.id);
                    setMobileDetailOpen(true);
                    setCopied(false);
                    setRevisionNote('');
                  }}
                />
              ))}
            </div>
          )}
        </div>
      </aside>

      <section
        className={`${
          mobileDetailOpen ? 'flex' : 'hidden lg:flex'
        } min-h-0 flex-1 flex-col overflow-y-auto px-5 py-6 sm:px-8`}
      >
        {mobileDetailOpen && (
          <div className="mb-3 lg:hidden">
            <button
              type="button"
              onClick={() => setMobileDetailOpen(false)}
              className="text-xs font-medium text-[var(--accent)]"
            >
              ← Back to Comms
            </button>
          </div>
        )}
        {!active ? (
          <div className="m-auto max-w-md text-center text-sm text-[var(--ink-muted)]">
            Select a thread or pending draft to inspect. Outbound drafts always require manual
            confirmation and never send unattended.
          </div>
        ) : (
          <div className="mx-auto w-full max-w-[720px]">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ink-secondary)]">
              <div className="flex items-center gap-2">
                {normalizeChannelGroup(active.channel) === 'Email' ? (
                  <Mail className="size-3.5 text-[var(--ink-muted)]" />
                ) : normalizeChannelGroup(active.channel) === 'Calls' ? (
                  <Phone className="size-3.5 text-[var(--ink-muted)]" />
                ) : (
                  <MessageSquare className="size-3.5 text-[var(--ink-muted)]" />
                )}
                <span className="font-semibold text-[var(--ink)]">{active.contact}</span>
                <span className="text-[var(--ink-muted)]">·</span>
                <span>{active.channel}</span>
              </div>
              <div className="flex items-center gap-3 font-mono text-[11px] text-[var(--ink-muted)]">
                <span>{formatPktTime(active.updatedAt)}</span>
                {active.threadLink && (
                  <a
                    href={active.threadLink}
                    className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline"
                  >
                    Source thread
                    <ExternalLink className="size-3" />
                  </a>
                )}
              </div>
            </div>

            <h2 className="font-display mt-2 text-2xl text-[var(--ink)]">{active.subject}</h2>

            <div className="mt-4 rounded-xl border border-[var(--hairline)] bg-[var(--surface)] p-5">
              {active.direction === 'outbound_draft' && active.state === 'pending_review' ? (
                <div>
                  <div className="mb-2 flex items-center justify-between gap-2 text-xs text-[var(--ink-muted)]">
                    <span>Exact outgoing text (formatting characters preserved verbatim)</span>
                    {editableDraft !== active.fullText && (
                      <button
                        type="button"
                        onClick={() => setEditableDraft(active.fullText)}
                        className="text-[var(--accent)] hover:underline"
                      >
                        Reset draft
                      </button>
                    )}
                  </div>
                  <textarea
                    aria-label="Editable draft message"
                    rows={Math.min(12, Math.max(4, editableDraft.split('\n').length + 1))}
                    value={editableDraft}
                    onChange={(e) => setEditableDraft(e.target.value)}
                    className="w-full resize-y rounded-lg border border-[var(--hairline)] bg-[var(--surface-subtle)] p-3 font-sans text-sm leading-relaxed text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
              ) : active.direction === 'outbound_draft' ||
                active.channel.toLowerCase() === 'whatsapp' ? (
                <pre className="m-0 max-w-[68ch] whitespace-pre-wrap break-words font-sans text-[13.5px] leading-relaxed text-[var(--ink)]">
                  {active.fullText}
                </pre>
              ) : (
                <MarkdownText
                  content={active.fullText}
                  className="max-w-[68ch] text-[var(--ink)]"
                />
              )}
            </div>

            {/* Human-confirm gate for pending outbound drafts */}
            {active.direction === 'outbound_draft' && active.state === 'pending_review' && (
              <div className="mt-4 rounded-xl border border-[var(--hairline)] bg-[var(--surface)] p-4">
                <div className="mb-3 flex items-center gap-2 text-xs text-[var(--ink-secondary)]">
                  <ShieldCheck className="size-4 text-[var(--ok)]" />
                  Human confirmation required. Command Inbox never sends messages directly to
                  clients.
                </div>

                <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const textToCopy =
                          editableDraft.trim().length > 0 ? editableDraft : active.fullText;
                        await navigator.clipboard.writeText(textToCopy);
                        setCopied(true);
                        toast.success('Draft copied to clipboard');
                        setTimeout(() => setCopied(false), 2000);
                      } catch (err) {
                        toast.error('Copy failed', { description: (err as Error).message });
                      }
                    }}
                    className="inline-flex h-10 items-center justify-center gap-1.5 rounded-full border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-4 text-xs font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)]"
                  >
                    {copied ? <Check className="size-3.5 text-[var(--ok)]" /> : <Copy className="size-3.5" />}
                    {copied ? 'Copied' : `Copy for ${active.channel}`}
                  </button>
                  <div className="flex-1">
                    <GlassSlideToConfirm
                      size="md"
                      pendingLabel="Updating"
                      successLabel="Marked sent"
                      fillClassName="bg-[var(--accent)] text-[var(--on-accent)]"
                      onConfirm={async () => {
                        const res = await api.confirmComms(active.id, 'approved_sent');
                        onSnapshot(res.snapshot);
                        toast.success(`Marked sent for ${active.contact}`);
                      }}
                      onConfirmError={(err) => {
                        toast.error('Confirmation failed', {
                          description: (err as Error)?.message ?? 'Request error',
                        });
                      }}
                    >
                      Slide after sending to confirm
                    </GlassSlideToConfirm>
                  </div>
                </div>

                {active.threadId && (
                  <div className="mt-4 flex gap-2 border-t border-[var(--hairline)] pt-3">
                    <input
                      type="text"
                      value={revisionNote}
                      onChange={(e) => setRevisionNote(e.target.value)}
                      placeholder="Ask agent to shorten, change tone, or add a detail..."
                      className="flex-1 rounded-lg border border-[var(--hairline)] bg-[var(--surface-subtle)] px-3 py-1.5 text-xs text-[var(--ink)]"
                    />
                    <button
                      type="button"
                      disabled={!revisionNote.trim()}
                      onClick={async () => {
                        try {
                          const res = await api.confirmComms(
                            active.id,
                            'request_revision',
                            revisionNote.trim()
                          );
                          onSnapshot(res.snapshot);
                          setRevisionNote('');
                          toast.success('Revision request sent to thread');
                        } catch (err) {
                          toast.error('Revision request failed', {
                            description: (err as Error).message,
                          });
                        }
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--ink)] px-3 py-1.5 text-xs font-medium text-[var(--surface)] disabled:opacity-40"
                    >
                      <Send className="size-3" />
                      Revise
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={async () => {
                  try {
                    const res = await api.confirmComms(active.id, 'archive');
                    onSnapshot(res.snapshot);
                    toast('Conversation archived from feed');
                  } catch (err) {
                    toast.error('Archive failed', { description: (err as Error).message });
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--hairline)] px-3 py-1.5 text-xs text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]"
              >
                <Archive className="size-3.5" />
                Archive from feed
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
