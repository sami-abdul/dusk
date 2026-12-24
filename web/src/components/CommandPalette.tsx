import { getActionableHealthSummary, inGroup, isPutAway, sortOpenCards, THREAD_STATES, type Grouped } from '@dusk/shared';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  CheckCheck,
  Clock,
  EyeOff,
  History,
  Inbox,
  ListChecks,
  MessageCircle,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Server,
  Settings,
  X,
} from 'lucide-react';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { Kbd } from '@/components/FluidLabel';
import { healthEntries } from '@/components/health/health-words';
import { InlineMarkdown } from '@/components/MarkdownText';
import { pendingStart, readDraft } from '@/components/new-thread/starts';
import { SignalMeter } from '@/components/SignalMeter';
import { ToneBadge } from '@/components/ToneBadge';
import { Button } from '@/components/ui/button';
import { useFluidHover, useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { useFinger } from '@/hooks/useMediaQuery';
import { formatRelativeTime } from '@/lib/api';
import { cardHeadline, cardSource, URGENCY_TONE } from '@/lib/card-kinds';
import { cardText, issuesOf } from '@/lib/card-search';
import type { Source } from '@/lib/environments-api';
import { readFoundWorkstreams } from '@/lib/found-workstreams-api';
import { groupNamer } from '@/lib/groups';
import { spring } from '@/lib/springs';
import type { CardStatus, DashboardSnapshot, InboxCard, Workstream, WorkstreamsAnswer } from '@/lib/types';
import { getUrgencyLevel, getUrgencyStyle, type UrgencyLevel } from '@/lib/urgency';
import { listWork, shownWork, type WorkHit } from '@/lib/workstreams-list';
import { statusLine } from '@/lib/workstreams-words';

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
const wordsOf = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Where a card is. It opens there. */
const CARD_PLACE: Record<CardStatus, { group: string; icon: typeof Inbox }> = {
  open: { group: 'Needs you', icon: Inbox },
  snoozed: { group: 'Later', icon: Clock },
  done: { group: 'Closed', icon: CheckCheck },
  hidden: { group: 'Closed', icon: EyeOff },
};

/**
 * The first lines of each group. Every group shows `least`, so many hits of one kind never hide another.
 * What is left of `room` goes to the first groups.
 */
function firstOf<T>(groups: T[][], room: number, least: number): T[] {
  let left = room - groups.reduce((sum, group) => sum + Math.min(group.length, least), 0);
  return groups.flatMap((group) => {
    const more = Math.max(0, Math.min(group.length - least, left));
    left -= more;
    return group.slice(0, least + more);
  });
}

interface PaletteResult {
  id: string;
  group: string;
  label: string;
  sublabel: string;
  icon: typeof Inbox;
  urgency?: UrgencyLevel;
  onSelect: () => void;
}

function ResultRow({
  item,
  index,
  selected,
  onActivate,
  registerItem,
  registerOption,
}: {
  item: PaletteResult;
  index: number;
  selected: boolean;
  onActivate: (index: number) => void;
  registerItem: (index: number, el: HTMLElement | null) => void;
  registerOption: (id: string, el: HTMLButtonElement | null) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useRegisterFluidHoverItem(registerItem, index, ref);
  useEffect(() => {
    registerOption(item.id, ref.current);
    return () => registerOption(item.id, null);
  }, [item.id, registerOption]);
  const Icon = item.icon;
  const urgencyStyle = item.urgency ? getUrgencyStyle(item.urgency) : null;
  return (
    <button
      ref={ref}
      id={`palette-option-${index}`}
      role="option"
      aria-selected={selected}
      type="button"
      data-palette-result={item.id}
      data-palette-index={index}
      data-urgency={item.urgency ?? undefined}
      onFocus={() => onActivate(index)}
      onClick={item.onSelect}
      className={`relative flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm ${
        selected ? 'bg-[var(--bg-active)]' : ''
      }`}
    >
      <span className="relative z-10 flex w-4 shrink-0 items-center justify-center">
        {item.urgency ? (
          <SignalMeter level={item.urgency} />
        ) : (
          <Icon className="size-4 text-[var(--ink-tertiary)]" />
        )}
      </span>
      <div className="relative z-10 min-w-0 flex-1">
        <div className="truncate font-medium text-[var(--ink)] max-sm:line-clamp-2 max-sm:whitespace-normal">
          <InlineMarkdown plainLinks text={item.label} />
        </div>
        <div className="truncate text-xs text-[var(--ink-tertiary)]">{item.sublabel}</div>
      </div>
      <span className="relative z-10 flex shrink-0 items-center gap-1.5 max-sm:flex-col max-sm:items-end max-sm:gap-0.5">
        {item.urgency && urgencyStyle && (
          <ToneBadge
            data-palette-urgency={item.urgency}
            tone={URGENCY_TONE[item.urgency]}
          >
            {urgencyStyle.label}
          </ToneBadge>
        )}
        <span className="text-[11px] text-[var(--ink-tertiary)]">{item.group}</span>
      </span>
    </button>
  );
}

export function CommandPalette({
  open,
  onClose,
  snapshot,
  workspaceFilter = 'all',
  onNavigate,
  onSelectCard,
  onSelectWorkstream,
  onSelectWork,
  onSelectComms,
  onSyncNow,
  onOpenActivity,
  onNewWorkstream,
  onOpenChat,
}: {
  open: boolean;
  onClose: () => void;
  snapshot: DashboardSnapshot;
  workspaceFilter?: string;
  onNavigate: (view: 'inbox' | 'workstreams' | 'comms' | 'health' | 'settings') => void;
  onSelectCard: (id: string) => void;
  /** A thread. */
  onSelectWorkstream?: (ws: Workstream) => void;
  /** One of the person's workstreams. */
  onSelectWork?: (id: string) => void;
  onSelectComms: (id: string) => void;
  onSyncNow: () => void;
  onOpenActivity?: () => void;
  onNewWorkstream?: () => void;
  onOpenChat?: () => void;
}) {
  const touch = useFinger();
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const registerOption = useCallback((id: string, el: HTMLButtonElement | null) => {
    if (el) optionRefs.current.set(id, el);
    else optionRefs.current.delete(id);
  }, []);
  const hover = useFluidHover(listRef, { axis: 'y' });
  useFocusTrap(open, dialogRef, { autoFocus: false });
  /** Read each time that this opens. Without it everything else is found as before. */
  const [work, setWork] = useState<WorkstreamsAnswer | null>(null);
  useEffect(() => {
    if (!open || !onSelectWork) return;
    const controller = new AbortController();
    readFoundWorkstreams(controller.signal).then(setWork, () => {});
    return () => controller.abort();
  }, [open, onSelectWork]);

  useIsoLayoutEffect(() => {
    if (open) {
      setQuery('');
      setSelectedId(null);
      inputRef.current?.focus();
    }
  }, [open]);

  const results = useMemo<PaletteResult[]>(() => {
    const q = query.trim().toLowerCase();
    const out: PaletteResult[] = [];

    const typed = wordsOf(q);
    const mentioned: PaletteResult[] = [];
    /**
     * A command is found by its keys and by the words of its name. Enter takes the first line, so a command
     * that only mentions a typed word, as "Open recent activity" does "recent", stands below the cards and threads.
     * So do the words in `also`, which a card can have in its title too.
     */
    const command = (keys: string, item: PaletteResult, also = '') => {
      const allBegin = (text: string) =>
        typed.every((word) => wordsOf(text).some((one) => one.startsWith(word)));
      if (q && !typed.length) return;
      if (allBegin(keys) || item.label.toLowerCase().startsWith(q)) out.push(item);
      else if (allBegin(`${item.label} ${keys} ${also}`)) mentioned.push(item);
    };

    // Actions
    command('check everything sync refresh now', {
      id: 'act_sync',
      group: 'Action',
      label: 'Check everything now',
      sublabel: 'Read T3, your trackers and your messages again',
      icon: RefreshCw,
      onSelect: () => {
        onSyncNow();
        onClose();
      },
    });

    if (q) {
      command('workstreams plane linear issues reviews', {
        id: 'nav_workstreams',
        group: 'Navigation',
        label: 'Workstreams',
        sublabel: 'What you work on, where it stands and what comes next',
        icon: Activity,
        onSelect: () => {
          onNavigate('workstreams');
          onClose();
        },
      });
    }

    // This is the only way into the window. With no project to start in, it still says why a machine takes no thread, and
    // holds a start or a text that is not settled.
    const projects = snapshot.projects?.length ?? 0;
    const pending = pendingStart();
    const line = pending ? (pending.running ? 'The last one is still starting' : 'It is not known whether the last one started')
      : projects ? (projects === 1 ? 'In your T3 project' : `In one of your ${projects} T3 projects`)
      : readDraft(workspaceFilter) ? 'Your text is still there'
      : snapshot.t3?.machines.length ? 'No project to start it in right now'
      : null;
    if (onNewWorkstream && line) {
      command('new start create launch threads workstream', {
        id: 'act_new_workstream',
        group: 'Action',
        label: 'Start a new thread',
        sublabel: line,
        icon: Plus,
        onSelect: () => {
          onNewWorkstream();
          onClose();
        },
      });
    }

    if (onOpenActivity) {
      command('activity history audit log', {
        id: 'act_history',
        group: 'Action',
        label: 'Open recent activity',
        sublabel: 'What you sent, changed and closed',
        icon: History,
        onSelect: () => {
          onOpenActivity();
          onClose();
        },
      });
    }

    if (onOpenChat) {
      command('maintenance chat', {
        id: 'act_maintenance',
        group: 'Action',
        label: 'Talk to the maintenance agent',
        sublabel: 'Say what is wrong or what you want changed',
        icon: MessageCircle,
        onSelect: () => {
          onOpenChat();
          onClose();
        },
      }, 'something is wrong here ask tell say fix change undo help');
    }

    // The second half is what earlier versions called these.
    command('settings general alerts quiet hours phones browsers signed in out groups tidying plan schedule priority noise rules speak voice machines connections connectors about workspaces contexts automation cleanup reconcile maintenance', {
      id: 'act_settings',
      group: 'Navigation',
      label: 'Settings',
      sublabel: 'Alerts, your phone, groups, and the plan that tidies your inbox',
      icon: Settings,
      onSelect: () => {
        onNavigate('settings');
        onClose();
      },
    });

    const nameOf = groupNamer(snapshot);
    const trackerById = new Map(snapshot.trackers.map((t) => [t.id, t]));
    const here = (row: Grouped) => inGroup(row, workspaceFilter);
    /** What the filter leaves out is found too, and says where it stands. */
    const withGroup = (row: Grouped, sublabel: string) => [here(row) ? null : nameOf(row), sublabel].filter(Boolean).join(' · ');

    const cardsThatAre = (...states: CardStatus[]) => snapshot.cards.filter((c) =>
      states.includes(c.status) && (!q || cardText(c, trackerById, nameOf(c)).includes(q)));
    const hasItInItsName = (c: InboxCard) => `${cardHeadline(c)} ${c.threadTitle ?? ''}`.toLowerCase().includes(q);
    const hitsOf = (cards: InboxCard[]): PaletteResult[] => {
      // First those of the group on the screen, and of these the ones that have the words in their name.
      const rank = (c: InboxCard) => (here(c) ? 0 : 2) + (hasItInItsName(c) ? 0 : 1);
      return cards
        .sort((a, b) => rank(a) - rank(b))
        .map((c) => {
          const issue = q && !cardHeadline(c).toLowerCase().includes(q)
            ? issuesOf(c, trackerById).find(({ issueKey, title }) => `${issueKey} ${title}`.toLowerCase().includes(q))
            : null;
          return {
            id: c.id,
            ...CARD_PLACE[c.status],
            label: cardHeadline(c),
            sublabel: withGroup(c, issue ? `${issue.issueKey} · ${issue.title}` : cardSource(c)),
            urgency: c.status === 'open' ? getUrgencyLevel(c) : undefined,
            onSelect: () => {
              onSelectCard(c.id);
              onClose();
            },
          };
        });
    };

    // The page's own search, without the tasks. Two may have the same name, so each has its group beside it.
    // Without a word all of them would come, and leave no room for the threads and messages.
    const groupNames = new Map(work?.groups.map(({ id, name }) => [id, name]));
    const rankOf = ({ row }: WorkHit) => (workspaceFilter === 'all' || row.groupId === workspaceFilter ? 0 : 2) + (row.name.toLowerCase().includes(q) ? 0 : 1);
    const workstreams = !q || !work || !onSelectWork ? [] : listWork(shownWork(work), { tab: 'all', query: q })
      .flatMap(({ rows, quiet }) => [...rows, ...quiet])
      .sort((a, b) => rankOf(a) - rankOf(b))
      .map(({ row, found }): PaletteResult => ({
        id: row.id,
        group: 'Workstream',
        label: row.name,
        sublabel: `${groupNames.get(row.groupId)} · ${found?.text ?? statusLine(row, Date.now())}`,
        icon: ListChecks,
        onSelect: () => {
          onSelectWork(row.id);
          onClose();
        },
      }));

    const threads: PaletteResult[] = [];
    const orderedWorkstreams = [
      ...snapshot.workstreams.filter(here),
      ...snapshot.workstreams.filter((w) => !here(w)),
    ];
    for (const w of orderedWorkstreams) {
      const { environmentName: machine, stale } = w as Partial<Source>;
      if (!q || `${w.title} ${w.activeProvider} ${w.activeModel} ${machine ?? ''} ${nameOf(w) ?? ''}`.toLowerCase().includes(q)) {
        threads.push({
          id: w.id,
          group: 'Thread',
          label: w.title,
          sublabel: withGroup(w, [
            machine, stale ? 'Out of date' : THREAD_STATES[w.status], w.lastActivityAt && formatRelativeTime(w.lastActivityAt),
          ].filter(Boolean).join(' · ')),
          icon: Activity,
          onSelect: () => {
            if (onSelectWorkstream) {
              onSelectWorkstream(w);
            } else {
              onNavigate('inbox');
            }
            onClose();
          },
        });
      }
    }

    const messages: PaletteResult[] = [];
    // Apply query filter across ALL non-archived conversations BEFORE truncating so #21..#113 remain searchable.
    // An answered message can be put away with the last one of its chat. Only the person's entry says so, and it
    // names the newest conversations. What it leaves out may have been put away, so that is not offered.
    const listed = snapshot.people && new Set(snapshot.people.flatMap(({ conversations }) =>
      conversations.flatMap(({ archived, itemId }) => (archived ? [] : [itemId]))));
    const activeComms = snapshot.comms.filter((x) => x.state !== 'archived' || (!isPutAway(x) && (!listed || listed.has(x.id))));
    const orderedComms = [
      ...activeComms.filter(here),
      ...activeComms.filter((cm) => !here(cm)),
    ];
    for (const cm of orderedComms) {
      const hay = `${cm.contact} ${cm.subject ?? ''} ${cm.preview} ${cm.channel} ${nameOf(cm) ?? ''}`.toLowerCase();
      if (!q || hay.includes(q)) {
        messages.push({
          id: cm.id,
          group: cm.channel,
          label: cm.contact,
          sublabel: withGroup(cm, cm.preview),
          icon: MessageSquare,
          onSelect: () => {
            onSelectComms(cm.id);
            onClose();
          },
        });
        if (!q && messages.length >= 20) break;
      }
    }

    // What Health lists at its top, in the same words, so Enter leads to it.
    const health = healthEntries(getActionableHealthSummary(snapshot))
      .filter(({ title, line }) => !q || `${title} ${line}`.toLowerCase().includes(q))
      .map(({ id, title, line }): PaletteResult => ({
        id,
        group: 'Health',
        label: title,
        sublabel: line,
        icon: Server,
        onSelect: () => {
          onNavigate('health');
          onClose();
        },
      }));

    // What waits comes first and what is over comes last. Cards in Later and Closed show once words are typed.
    const later = q ? cardsThatAre('snoozed') : [];
    const groups = [
      out, hitsOf(sortOpenCards(cardsThatAre('open'))), hitsOf(later.filter(hasItInItsName)), workstreams, threads, hitsOf(later.filter((c) => !hasItInItsName(c))),
      messages, health, hitsOf(q ? cardsThatAre('done', 'hidden') : []),
    ];
    return [...firstOf(groups, 14 - mentioned.length, q ? 2 : 0), ...mentioned];
    // A start or a text is kept while this is closed.
  }, [open, query, snapshot, work, workspaceFilter, onNavigate, onSelectCard, onSelectWorkstream, onSelectWork, onSelectComms, onSyncNow, onOpenActivity, onNewWorkstream, onOpenChat, onClose]);

  const resolvedIndex = useMemo(() => {
    if (results.length === 0) return -1;
    if (selectedId !== null) {
      const idx = results.findIndex((r) => r.id === selectedId);
      if (idx !== -1) return idx;
    }
    return 0;
  }, [results, selectedId]);

  const activeItem = resolvedIndex >= 0 ? results[resolvedIndex] : null;

  useEffect(() => {
    if (!open) return;
    if (!activeItem) {
      if (selectedId !== null) setSelectedId(null);
      return;
    }
    if (selectedId !== activeItem.id) {
      setSelectedId(activeItem.id);
    }
    const activeEl = optionRefs.current.get(activeItem.id);
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [open, activeItem, selectedId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      // Enter, Escape and the arrows first belong to a word that an input method is still putting together.
      // Safari says so of the Enter that ends it only with this number.
      if (e.isComposing || e.keyCode === 229) return;
      const active = document.activeElement as HTMLElement | null;
      const focusedResult =
        active && dialogRef.current?.contains(active)
          ? active.closest<HTMLElement>('[data-palette-result]')
          : null;
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!results.length) return;
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        const baseIdx = focusedResult
          ? Math.max(0, results.findIndex((r) => r.id === focusedResult.getAttribute('data-palette-result')))
          : Math.max(0, resolvedIndex);
        const nextIdx = (baseIdx + delta + results.length) % results.length;
        const nextItem = results[nextIdx];
        if (!nextItem) return;
        setSelectedId(nextItem.id);
        const nextEl = optionRefs.current.get(nextItem.id);
        if (focusedResult && nextEl) {
          nextEl.focus({ preventScroll: true });
        }
        if (nextEl && typeof nextEl.scrollIntoView === 'function') {
          nextEl.scrollIntoView({ block: 'nearest' });
        }
      } else if (e.key === 'Enter') {
        if (focusedResult) {
          const focusedId = focusedResult.getAttribute('data-palette-result');
          const matched = results.find((r) => r.id === focusedId);
          if (matched) {
            e.preventDefault();
            matched.onSelect();
          }
          return;
        }
        // On "Close search" Enter closes.
        if (active && dialogRef.current?.contains(active) && active.closest('button')) return;
        if (activeItem) {
          e.preventDefault();
          activeItem.onSelect();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, results, resolvedIndex, activeItem, onClose]);

  const handleActivateIndex = useCallback(
    (index: number) => {
      const target = results[index];
      if (target) setSelectedId(target.id);
    },
    [results]
  );

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: spring.fast.exit }}
          transition={spring.fast}
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 px-4 pt-[12vh] backdrop-blur-[2px]"
        >
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="Command palette"
            tabIndex={-1}
            initial={{ opacity: 0, scale: 0.98, y: -6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, y: -4, transition: spring.fast.exit }}
            transition={spring.moderate}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface)] shadow-2xl"
          >
            <div className="flex items-center gap-2.5 border-b border-[var(--hairline)] px-4 py-3">
              <Search className="size-4 text-[var(--ink-tertiary)]" />
              <input
                ref={inputRef}
                type="text"
                role="combobox"
                aria-expanded={open}
                aria-autocomplete="list"
                aria-controls="command-palette-listbox"
                aria-activedescendant={activeItem ? `palette-option-${resolvedIndex}` : undefined}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setSelectedId(null);
                }}
                placeholder="Search cards, work, threads and messages"
                className="flex-1 bg-transparent text-sm text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:outline-none"
              />
              {touch ? (
                <Button type="button" size="icon-compact" variant="ghost" aria-label="Close search" className="-my-1.5 -mr-2" onClick={onClose}>
                  <X />
                </Button>
              ) : (
                <Kbd>Esc</Kbd>
              )}
            </div>
            <div className="max-h-[55vh] scroll-py-2 overflow-y-auto p-2">
              <div
                id="command-palette-listbox"
                role="listbox"
                aria-label="Search results"
                ref={listRef}
                {...hover.handlers}
                className="relative flex flex-col"
              >
                {results.length === 0 ? (
                  <div className="py-8 text-center text-xs text-[var(--ink-tertiary)]">
                    <p>No matches found.</p>
                    <p>Of closed cards, only the latest are searched. Older questions from your agents are in T3.</p>
                  </div>
                ) : (
                  <>
                    <FluidHoverHighlight hover={hover} className="rounded-lg" />
                    {results.map((r, i) => (
                      <ResultRow
                        key={r.id}
                        item={r}
                        index={i}
                        selected={activeItem?.id === r.id}
                        onActivate={handleActivateIndex}
                        registerItem={hover.registerItem}
                        registerOption={registerOption}
                      />
                    ))}
                  </>
                )}
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
