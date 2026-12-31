import { BRAND, getActionableHealthSummary, inGroup, isPhone, isPutAway, OFFERED_TOOLS, sortOpenCards, THREAD_STATES, type Grouped } from '@dusk/shared';
import { isFlowCard } from '@dusk/shared/flow';
import { plainWords } from '@dusk/shared/markdown';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  ChartNoAxesGantt,
  CheckCheck,
  Clock,
  EyeOff,
  History,
  Inbox,
  Keyboard,
  ListChecks,
  MessageCircle,
  MessageSquare,
  Moon,
  Network,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Server,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { Kbd } from '@/components/FluidLabel';
import { healthEntries, machineWords } from '@/components/health/health-words';
import { InlineMarkdown } from '@/components/MarkdownText';
import { pendingStart, readDraft } from '@/components/new-thread/starts';
import { SignalMeter } from '@/components/SignalMeter';
import { ToneBadge } from '@/components/ToneBadge';
import { Button } from '@/components/ui/button';
import { useFluidHover, useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { useFinger } from '@/hooks/useMediaQuery';
import { formatRelativeTime } from '@/lib/api';
import { useAgainWhenBack } from '@/lib/away';
import { cardHeadline, cardSource, URGENCY_TONE } from '@/lib/card-kinds';
import { cardText, issuesOf } from '@/lib/card-search';
import { plainLine } from '@/lib/comms-words';
import type { Source } from '@/lib/environments-api';
import { readFoundWorkstreams } from '@/lib/found-workstreams-api';
import { groupNamer } from '@/lib/groups';
import type { SettingsPlace } from '@/lib/location-links';
import { spring } from '@/lib/springs';
import { themeWords } from '@/lib/theme';
import { thisDevice } from '@/lib/this-device';
import type { CardStatus, DashboardSnapshot, InboxCard, Workstream, WorkstreamsAnswer } from '@/lib/types';
import { getUrgencyLevel, getUrgencyStyle, type UrgencyLevel } from '@/lib/urgency';
import { listWork, shownWork, type WorkHit } from '@/lib/workstreams-list';
import { statusLine } from '@/lib/workstreams-words';
import type { pointsFor } from './flow/point-results';

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
const wordsOf = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Where a card is. It opens there. */
const CARD_PLACE: Record<CardStatus, { group: string; icon: typeof Inbox }> = {
  open: { group: 'Needs you', icon: Inbox },
  snoozed: { group: 'Later', icon: Clock },
  done: { group: 'Closed', icon: CheckCheck },
  hidden: { group: 'Closed', icon: EyeOff },
};

interface Place<To> {
  to: To;
  label: string;
  line: string;
  /** What else it is called, also in earlier versions. */
  names: string[];
  /** What a person may type for it too. Cards say these words as well, so they find it below the cards. */
  about: string;
}

const SCREENS: (Place<'inbox' | 'flow' | 'workstreams' | 'comms' | 'health'> & { icon: typeof Inbox })[] = [
  { to: 'inbox', label: 'Needs you', line: 'The cards that wait for your answer', names: ['inbox'], about: 'cards', icon: Inbox },
  { to: 'flow', label: 'Flow', line: 'How far each point is, and where the work gets stuck', names: ['master documents', 'planned to live', 'open changes'], about: 'plan points steps', icon: ChartNoAxesGantt },
  {
    to: 'workstreams', label: 'Workstreams', line: 'What you work on, where it stands and what comes next', names: [],
    about: 'plane linear issues tasks projects pull requests reviews', icon: Activity,
  },
  { to: 'comms', label: 'Comms', line: 'The people who wrote to you, and your drafts', names: ['messages'], about: 'people mail drafts', icon: MessageSquare },
  { to: 'health', label: 'Health', line: 'How your machines, tools and plans are doing', names: [], about: 'status checks plans usage limits', icon: Server },
];

/** The parts of Settings by the names they have there. */
const SETTINGS_PLACES: Place<SettingsPlace>[] = [
  { to: 'alerts', label: 'Alerts', line: 'Where and when you are alerted, and the quiet hours', names: ['notifications', 'quiet hours'], about: 'push' },
  { to: 'signed-in', label: 'Phones and browsers', line: 'Add a phone, or sign one out', names: ['browsers', 'devices'], about: 'signed in out' },
  { to: 'inside-t3', label: `${BRAND.name} in T3`, line: "Have it in the sidebar of T3's own window", names: [], about: 'extension frontend desktop app' },
  { to: 'groups', label: 'Groups', line: 'Which ones you see', names: ['workspaces', 'contexts'], about: 'show hide' },
  {
    to: 'tidying', label: 'Tidying', line: 'What clears your inbox by itself, how often and with which plan', names: ['automation'],
    about: 'plan schedule cleanup reconcile maintenance',
  },
  {
    to: 'remembered', label: 'What your plan knows about your work', line: 'What you told the maintenance agent, to change or to remove', names: [],
    about: 'remembered sentences',
  },
  { to: 'rules', label: 'Rules for cards', line: 'Which cards are urgent and which stay hidden', names: ['priority & noise rules'], about: 'hide' },
  { to: 'voice', label: 'Speak your answers', line: 'Set up dictation', names: ['voice', 'dictation'], about: 'microphone' },
  { to: 'connections', label: 'Machines', line: 'The machines that feed your inbox', names: ['connections'], about: 'computers t3 environments tailscale pair' },
  { to: 'connectors', label: 'Tools', line: 'What needs you in GitHub, Slack and your other tools', names: ['connectors'], about: 'accounts sign in' },
  { to: 'setup', label: `${BRAND.name} setup`, line: 'Replay the tour, or run setup again', names: ['setup', 'tour'], about: 'replay welcome' },
  { to: 'about', label: `About ${BRAND.name}`, line: 'Which version runs, and how to update it', names: [], about: 'version update licenses notices' },
];

/**
 * The first lines of each group. Every group shows `least`, so many hits of one kind never hide another.
 * What is left of `room` goes to the first groups.
 */
function firstOf<T>(groups: T[][], room: number, least: number, extra?: { after: T[]; take: (room: number) => T[] }): T[] {
  let left = room - groups.reduce((sum, group) => sum + Math.min(group.length, least), 0);
  return groups.flatMap((group) => {
    const more = Math.max(0, Math.min(group.length - least, left));
    left -= more;
    const rows = group.slice(0, least + more);
    if (extra?.after === group) {
      // At most four points compete with later groups. More can fill otherwise empty rows.
      const spare = room - groups.reduce((sum, group) => sum + group.length, 0);
      const added = extra.take(Math.max(0, Math.min(left, Math.max(4, spare))));
      left -= added.length;
      rows.push(...added);
    }
    return rows;
  });
}

interface PaletteResult {
  id: string;
  group: string;
  label: string;
  /** The label is shown as it was written, and no mark in it is read. */
  exact?: boolean;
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
        <div className="truncate font-medium text-[var(--ink)] max-sm:line-clamp-2 max-sm:whitespace-normal max-sm:wrap-anywhere">
          <InlineMarkdown plainLinks exact={item.exact} text={item.label} />
        </div>
        <div className={`text-xs text-[var(--ink-tertiary)] ${item.group === 'Flow' ? 'line-clamp-2 break-words' : 'truncate'}`}>{item.sublabel}</div>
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
  hasFlow = false,
  onNavigate,
  onSelectCard,
  onSelectWorkstream,
  onSelectWork,
  onSelectPoint,
  onSelectComms,
  onSyncNow,
  onOpenActivity,
  onNewWorkstream,
  onOpenChat,
  onOpenSettings,
  onShowShortcuts,
  dark = false,
  onToggleTheme,
}: {
  open: boolean;
  onClose: () => void;
  snapshot: DashboardSnapshot;
  workspaceFilter?: string;
  /** Whether there is a list for Flow. */
  hasFlow?: boolean;
  onNavigate: (view: 'inbox' | 'flow' | 'workstreams' | 'comms' | 'health') => void;
  onSelectCard: (id: string) => void;
  /** A thread. */
  onSelectWorkstream?: (ws: Workstream) => void;
  /** One of the person's workstreams. */
  onSelectWork?: (id: string) => void;
  onSelectPoint?: (id: string) => void;
  onSelectComms: (id: string) => void;
  onSyncNow: () => void;
  onOpenActivity?: () => void;
  onNewWorkstream?: () => void;
  onOpenChat?: () => void;
  /** Opens Settings at a part, or at the row of a tool. */
  onOpenSettings: (place: SettingsPlace, toolId?: string) => void;
  onShowShortcuts?: () => void;
  dark?: boolean;
  onToggleTheme?: () => void;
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

  const rev = open && hasFlow && onSelectPoint ? snapshot.flow?.rev : undefined;
  const [points, setPoints] = useState<Awaited<ReturnType<typeof pointsFor>>>();
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  useAgainWhenBack(failed, () => retry((n) => n + 1));
  useEffect(() => {
    setFailed(false);
    if (!rev) {
      setPoints(undefined);
      return;
    }
    let left = false;
    void import('./flow/point-results').then(async ({ pointsFor }) => {
      if (left) return;
      const found = await pointsFor(rev);
      if (!left) setPoints(found);
    }).catch(() => { if (!left) setFailed(true); });
    return () => { left = true; };
  }, [rev, attempt]);
  const flowStatus = rev && query.trim() && points?.rev !== rev ? failed ? 'Could not read Flow.' : 'Reading Flow…' : null;
  const marked = selectedId?.startsWith('flow-point:') ? selectedId.slice('flow-point:'.length) : null;

  useIsoLayoutEffect(() => {
    if (open) {
      setQuery('');
      setSelectedId(null);
      inputRef.current?.focus();
    }
  }, [open]);

  const { results, leftOut } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const out: PaletteResult[] = [];

    const typed = wordsOf(q);
    const mentioned: PaletteResult[] = [];
    const allBegin = (text: string) => typed.length > 0 && typed.every((word) => wordsOf(text).some((one) => one.startsWith(word)));
    /**
     * Enter takes the first line, so a command stands above the cards and threads only when the typed words begin its
     * label or another of its names. One that only mentions them, as "Open recent activity" does "recent", stands below.
     * One or two letters begin too many words, so they put a command first by its label alone, and one finds no other.
     */
    const command = (names: string[], about: string, item: PaletteResult) => {
      const called = q.length > 2 ? [item.label, ...names] : [item.label];
      if (called.some((name) => name.toLowerCase().startsWith(q))) out.push(item);
      else if (q.length > 1 && allBegin(`${item.label} ${names.join(' ')} ${about}`)) mentioned.push(item);
    };
    const pick = (run: () => void) => () => {
      run();
      onClose();
    };

    // Actions
    command(['sync', 'refresh'], '', {
      id: 'act_sync',
      group: 'Action',
      label: 'Check everything now',
      sublabel: 'Read T3, your trackers and your messages again',
      icon: RefreshCw,
      onSelect: pick(onSyncNow),
    });

    if (q) {
      for (const { to, label, line, names, about, icon } of SCREENS) {
        if (to === 'flow' && !hasFlow) continue;
        command(names, about, { id: `screen:${to}`, group: 'Screen', label, sublabel: line, icon, onSelect: pick(() => onNavigate(to)) });
      }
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
      command(['new threads', 'threads'], 'create launch workstream', {
        id: 'act_new_workstream',
        group: 'Action',
        label: 'Start a new thread',
        sublabel: line,
        icon: Plus,
        onSelect: pick(onNewWorkstream),
      });
    }

    if (onOpenActivity) {
      command(['activity', 'history'], 'audit log', {
        id: 'act_history',
        group: 'Action',
        label: 'Open recent activity',
        sublabel: 'What you sent, changed and closed',
        icon: History,
        onSelect: pick(onOpenActivity),
      });
    }

    if (onOpenChat) {
      command(['maintenance agent', 'chat'], 'something is wrong here tell ask say fix change undo help', {
        id: 'act_maintenance',
        group: 'Action',
        label: 'Talk to the maintenance agent',
        sublabel: 'Say what is wrong or what you want changed',
        icon: MessageCircle,
        onSelect: pick(onOpenChat),
      });
    }

    command(['general'], 'preferences', {
      id: 'act_settings',
      group: 'Screen',
      label: 'Settings',
      sublabel: 'Alerts, your phone, groups, and the plan that tidies your inbox',
      icon: Settings,
      onSelect: pick(() => onOpenSettings('general')),
    });

    if (q) {
      for (const { to, label, line, names, about } of SETTINGS_PLACES) {
        // T3's desktop app runs on no phone, and Settings leaves it out there.
        if (to === 'inside-t3' && isPhone(thisDevice().device)) continue;
        command(names, about, { id: `settings:${to}`, group: 'Settings', label, sublabel: line, icon: Settings, onSelect: pick(() => onOpenSettings(to)) });
      }
      if (onToggleTheme) {
        command([dark ? 'light mode' : 'dark mode', 'theme'], 'dark light night colors colours', {
          id: 'act_theme', group: 'Action', label: themeWords(dark), sublabel: 'In this browser', icon: dark ? Sun : Moon, onSelect: pick(onToggleTheme),
        });
      }
      if (onShowShortcuts && !touch) {
        command(['shortcuts', 'hotkeys'], 'keys', {
          id: 'act_shortcuts', group: 'Action', label: 'Keyboard shortcuts', sublabel: 'What each key does', icon: Keyboard, onSelect: pick(onShowShortcuts),
        });
      }
    }

    const nameOf = groupNamer(snapshot);
    const trackerById = new Map(snapshot.trackers.map((t) => [t.id, t]));
    const here = (row: Grouped) => inGroup(row, workspaceFilter);
    /** What the filter leaves out is found too, and says where it stands. */
    const withGroup = (row: Grouped, sublabel: string) => [here(row) ? null : nameOf(row), sublabel].filter(Boolean).join(' · ');

    const cardsThatAre = (...states: CardStatus[]) => snapshot.cards.filter((c) =>
      states.includes(c.status) && (!q || cardText(c, trackerById, nameOf(c)).includes(q)));
    const hasItInItsName = (c: InboxCard) => {
      const headline = cardHeadline(c);
      return `${headline} ${plainWords(headline)} ${c.threadTitle ?? ''} ${c.threadTitle ? plainWords(c.threadTitle) : ''}`.toLowerCase().includes(q);
    };
    const hitsOf = (cards: InboxCard[]): PaletteResult[] => {
      // First those of the group on the screen, and of these the ones that have the words in their name.
      const rank = (c: InboxCard) => (here(c) ? 0 : 2) + (hasItInItsName(c) ? 0 : 1);
      return cards
        .sort((a, b) => rank(a) - rank(b))
        .map((c) => {
          const headline = cardHeadline(c);
          const issue = q && !`${headline} ${plainWords(headline)}`.toLowerCase().includes(q)
            ? issuesOf(c, trackerById).find(({ issueKey, title }) => `${issueKey} ${title} ${plainWords(title)}`.toLowerCase().includes(q))
            : null;
          return {
            id: c.id,
            ...CARD_PLACE[c.status],
            label: cardHeadline(c),
            exact: isFlowCard(c),
            sublabel: withGroup(c, issue ? `${issue.issueKey} · ${plainWords(issue.title)}` : cardSource(c)),
            urgency: c.status === 'open' ? getUrgencyLevel(c) : undefined,
            onSelect: pick(() => onSelectCard(c.id)),
          };
        });
    };

    // The page's own search, without the tasks. Two may have the same name, so each has its group beside it.
    // Without a word all of them would come, and leave no room for the threads and messages.
    const groupNames = new Map(work?.groups.map(({ id, name }) => [id, name]));
    const rankOf = ({ row }: WorkHit) => (workspaceFilter === 'all' || row.groupId === workspaceFilter ? 0 : 2) + (row.name.toLowerCase().includes(q) ? 0 : 1);
    const workstreams = !q || !work || !onSelectWork ? [] : listWork(shownWork(work), { tab: 'all', query: q, nowMs: Date.now() })
      .flatMap(({ rows, quiet }) => [...rows, ...quiet])
      .sort((a, b) => rankOf(a) - rankOf(b))
      .map(({ row, found }): PaletteResult => ({
        id: row.id,
        group: 'Workstream',
        label: row.name,
        sublabel: `${groupNames.get(row.groupId)} · ${found ? (found.kind === 'task' || found.kind === 'pull_request' ? plainWords(found.text) : found.text) : statusLine(row, Date.now())}`,
        icon: ListChecks,
        onSelect: pick(() => onSelectWork(row.id)),
      }));

    const threads: PaletteResult[] = [];
    const orderedWorkstreams = [
      ...snapshot.workstreams.filter(here),
      ...snapshot.workstreams.filter((w) => !here(w)),
    ];
    for (const w of orderedWorkstreams) {
      const { environmentName: machine, stale } = w as Partial<Source>;
      if (!q || `${w.title} ${plainWords(w.title)} ${w.activeProvider} ${w.activeModel} ${machine ?? ''} ${nameOf(w) ?? ''}`.toLowerCase().includes(q)) {
        threads.push({
          id: w.id,
          group: 'Thread',
          label: w.title,
          sublabel: withGroup(w, [
            machine, stale ? 'Out of reach' : THREAD_STATES[w.status], w.lastActivityAt && formatRelativeTime(w.lastActivityAt),
          ].filter(Boolean).join(' · ')),
          icon: Activity,
          onSelect: pick(() => (onSelectWorkstream ? onSelectWorkstream(w) : onNavigate('inbox'))),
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
      const preview = plainLine(plainWords(cm.preview));
      const subject = cm.subject ? plainWords(cm.subject) : '';
      const hay = `${cm.contact} ${cm.subject ?? ''} ${subject} ${cm.preview} ${preview} ${cm.channel} ${nameOf(cm) ?? ''}`.toLowerCase();
      if (!q || hay.includes(q)) {
        messages.push({
          id: cm.id,
          group: cm.channel,
          label: cm.contact,
          sublabel: withGroup(cm, preview),
          icon: MessageSquare,
          onSelect: pick(() => onSelectComms(cm.id)),
        });
        if (!q && messages.length >= 20) break;
      }
    }

    // What Health lists at its top, in the same words, so Enter leads to it.
    const health = healthEntries(getActionableHealthSummary(snapshot))
      .filter(({ title, line }) => !q || `${title} ${plainWords(title)} ${line} ${plainWords(line)}`.toLowerCase().includes(q))
      .map(({ id, title, line }): PaletteResult => ({
        id,
        group: 'Health',
        label: title,
        sublabel: plainWords(line),
        icon: Server,
        onSelect: pick(() => onNavigate('health')),
      }));

    // Machines and tools stand after what is about them, because their names are mostly typed for that. Health may list the
    // same machine, by an ID like its own.
    const named: PaletteResult[] = [
      ...(snapshot.t3?.machines ?? []).filter(({ name }) => allBegin(name)).map((machine): PaletteResult => ({
        id: `settings:machine:${machine.id}`,
        group: 'Machine',
        label: machine.name,
        sublabel: `${machineWords(machine, { otherProfile: snapshot.t3?.otherProfile }).state} · Settings, Machines`,
        icon: Network,
        onSelect: pick(() => onOpenSettings('connections')),
      })),
      ...Object.entries(OFFERED_TOOLS).filter(([, name]) => allBegin(name)).map(([id, name]): PaletteResult => ({
        id: `settings:tool:${id}`,
        group: 'Tool',
        label: name,
        sublabel: 'Settings, Tools',
        icon: Plug,
        onSelect: pick(() => onOpenSettings('connectors', id)),
      })),
    ];

    // What waits comes first and what is over comes last. Cards in Later and Closed show once words are typed.
    const later = q ? cardsThatAre('snoozed') : [];
    const waiting = sortOpenCards(cardsThatAre('open'));
    const groups = [
      out, hitsOf(waiting), hitsOf(later.filter(hasItInItsName)), workstreams, threads, hitsOf(later.filter((c) => !hasItInItsName(c))),
      messages, health, named, hitsOf(q ? cardsThatAre('done', 'hidden') : []),
    ];
    const matches = q && rev && points ? points.matches(q, waiting) : [];
    const extra = matches.length && points && onSelectPoint ? {
      after: workstreams,
      take: (room: number) => points.rows(matches, q, room, marked).map((point): PaletteResult => ({
        id: `flow-point:${point.id}`, group: 'Flow', exact: true, icon: ChartNoAxesGantt, ...points.words(point),
        onSelect: pick(() => onSelectPoint(point.id)),
      })),
    } : undefined;
    const lines = [...firstOf(groups, 14 - mentioned.length, q ? 2 : 0, extra), ...mentioned];
    // Without typed words the list is only a start, and leaves nothing out.
    return { results: lines, leftOut: q ? groups.flat().length + matches.length + mentioned.length - lines.length : 0 };
    // A start or a text is kept while this is closed.
  }, [
    open, query, snapshot, work, workspaceFilter, touch, dark, hasFlow, rev, points, marked, onSelectPoint, onNavigate, onSelectCard, onSelectWorkstream, onSelectWork, onSelectComms, onSyncNow,
    onOpenActivity, onNewWorkstream, onOpenChat, onOpenSettings, onShowShortcuts, onToggleTheme, onClose,
  ]);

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
                aria-label="Search"
                placeholder="Cards, work, people, settings"
                className="flex-1 text-ellipsis bg-transparent text-sm text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:outline-none"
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
                {results.length === 0 && !flowStatus ? (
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
            {/* Always here, because a screen reader says only what changes in a line it knows. */}
            <p role="status" className={flowStatus || leftOut > 0 ? 'border-t border-[var(--hairline)] px-4 py-2 text-xs text-[var(--ink-tertiary)]' : undefined}>
              {flowStatus ?? (leftOut > 0 && `${leftOut} more. Add a word to narrow it down.`)}
            </p>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
