import { BRAND, WORK_NAME_MAX } from '@dusk/shared';
import {
  useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject,
} from 'react';
import { flushSync } from 'react-dom';
import { ChevronLeft, ListChecks, Plug, RefreshCw, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { CenterState } from '@/components/center-state';
import { Button, useFingers } from '@/components/comms/controls';
import { useCommsLayout } from '@/components/comms/useCommsLayout';
import { WorkRowBones } from '@/components/LoadingSkeleton';
import { BACK, useBackLayer } from '@/hooks/useBackLayer';
import type { Point } from '@/hooks/useHold';
import { useHandIn, useSteadyPlaces } from '@/hooks/useSteadyPlaces';
import { useVisualViewport } from '@/hooks/useVisualViewport';
import { lastMoveAt } from '@/lib/card-moves';
import { linkedCard, waitsAs } from '@/lib/card-request';
import { finishedCardId } from '@/lib/finished-card';
import { moveBuild } from '@/lib/found-workstreams-api';
import { cardKeysClaimed, claimCardKeys, isTypingTarget } from '@/lib/key-scope';
import { useArrived } from '@/lib/outgoing';
import { closeChat, openChat, showsNow, useMaintenanceChat } from '@/lib/maintenance-chat';
import { spring } from '@/lib/springs';
import type {
  ContextVisibilityEntry, DismissedWorkstream, FinishedWork, FoundWorkstream, InboxCard, WorkGroup, WorkPlace, WorkstreamNeed, WorkstreamsAnswer,
} from '@/lib/types';
import { cn } from '@/lib/utils';
import { typedContext } from '@/lib/work-context-typed';
import { PANEL_COLUMN } from '@/lib/work-panel-width';
import {
  answered, describeWork, dismissWork, hideGroup, looksGood, mergeWork, movePlaceInto, moveWork, moveWorkToNewGroup, pinWork, placeAlone, placeName, renameWork, restoreWork, type WorkChange,
} from '@/lib/workstreams-changes';
import {
  WORK_TABS, contentsOf, countWork, firstToShow, inTab, listWork, orderOf, partShown, partsOf, rests, rowsInOrder, shownWork, stopsIn, takeIn, type PanelPart, type WorkTab,
} from '@/lib/workstreams-list';
import { needsInOrder, nextLineOf, noNeedYet, onTheirClock } from '@/lib/workstreams-need';
import { counted, lookingWords, todayKey } from '@/lib/workstreams-words';
import { DismissedList, HiddenGroups } from './AwayList';
import { needsBeside, putOffIn, waitingIn, waitingOf, withKept, type PutOff } from './asks';
import { ContextField } from './ContextField';
import { GroupPanel } from './GroupPanel';
import { LeftWordsNote } from './LeftWordsNote';
import { PanelEdge, usePanelWidth } from './PanelEdge';
import type { AsksFromApp } from './WorkAsks';
import { WorkItems } from './WorkItems';
import { WorkList } from './WorkList';
import { WorkMenu, type OpenMenu, type WorkAct } from './WorkMenu';
import { WorkNotes } from './WorkNotes';
import { NextUp } from './NextUp';
import { PanelTitle, WorkPanel } from './WorkPanel';
import { FOLD_MS } from './Fold';
import { FOUND_NAME } from './WorkRow';
import { WORK_TAB_PREFIX, WorkTitleBar } from './WorkTitleBar';
import type { Commit, FoundWork } from './useFoundWork';
import { useFilterBack } from './useFilterBack';
import { useSteadyOrder } from './useSteadyOrder';
import { useWordsBack, type LeftWords } from './useWordsBack';
import { useWorkBack } from './useWorkBack';
import { useWorkChanges } from './useWorkChanges';
import { useWorkDetails, type Chosen } from './useWorkDetails';
import { useWorkDrag } from './useWorkDrag';
import { groupIdOf, useWorkJump, type WorkJump } from './useWorkJump';
import { useWorkKeys, type WorkLetter } from './useWorkKeys';
import './work.css';

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** On a phone a workstream slides over the list, unless the browser's own gesture already moved it. */
const SLIDE = {
  here: { x: 0 },
  away: (instant: boolean) => ({ x: '100%', transition: instant ? { duration: 0 } : spring.moderate.exit }),
};

/** The part of the panel that was asked for, and of which workstream or group. Another one begins with its own first part. */
interface AskedPart {
  of: string;
  part: PanelPart;
}
/** One that is opened begins with its first part, unless something was typed about it that is not saved yet. */
const beginsWith = (one: Chosen | null): AskedPart | null => (one && typedContext(one.kind, one.id) ? { of: one.id, part: 'about' } : null);

/** How the page was left, so that coming back to it finds it the same. */
interface Left {
  tab: WorkTab;
  chosen: Chosen | null;
  part: AskedPart | null;
  open: string | null;
  quiet: ReadonlySet<string>;
  scroll: number;
}
const START: Left = { tab: 'all', chosen: null, part: null, open: null, quiet: new Set(), scroll: 0 };
let left = START;

export function forgetWorkPageForTest(tab: WorkTab = 'all'): void {
  left = { ...START, tab };
}

/** The rows keep their places by another way, so of the hook for a list of cards this one takes only the clock. */
const NO_CARDS: readonly InboxCard[] = [];
const same = (a: Chosen | null, b: Chosen | null) => a?.kind === b?.kind && a?.id === b?.id;
const LINES = '[data-work-row], [data-work-group-need], [data-work-loose]';
const UNDER_MOUSE = '[data-work-row]:hover, [data-work-group-line]:hover, [data-work-group-found]:hover, [data-work-group-need]:hover, [data-work-loose]:hover, [data-work-foot]:hover';
/** The mouse has to rest on a row before what it holds is read. Crossing the list reads nothing. */
const REST_MS = 90;
const lineOf = (list: HTMLElement | null, { kind, id }: Chosen) =>
  list?.querySelector<HTMLElement>((kind === 'work' ? ['row'] : ['group-line', 'group-need']).map((line) => `[data-work-${line}="${CSS.escape(id)}"]`).join()) ?? null;
/** The room that the foot of the list got so that nothing moves under the mouse. */
const roomUnder = (foot: HTMLElement) => parseFloat(foot.style.paddingBottom) || 0;
/** Takes it away again as far as it is out of sight. */
const giveBackRoom = (list: HTMLElement) => {
  const foot = list.querySelector<HTMLElement>('[data-work-foot]');
  if (!foot || roomUnder(foot) === 0) return;
  const below = list.scrollHeight - list.clientHeight - list.scrollTop;
  if (below > 0) foot.style.paddingBottom = `${Math.max(0, roomUnder(foot) - below)}px`;
};
/** The one whose line has the focus in it. */
const focusedLine = (): Chosen | null => {
  const line = document.activeElement?.closest<HTMLElement>('[data-work-row], [data-work-group-line], [data-work-group-need]')?.dataset;
  const group = line?.workGroupLine ?? line?.workGroupNeed;
  return line?.workRow ? { kind: 'work', id: line.workRow } : group ? { kind: 'group', id: group } : null;
};
const focusLine = (list: HTMLElement | null, one: Chosen) => {
  const line = lineOf(list, one);
  (line?.querySelector<HTMLElement>('.work-name, .work-group-name') ?? line)?.focus({ preventScroll: true });
};

export interface WorkstreamsPageProps extends WorkJump {
  work: Omit<FoundWork, 'answer'> & { answer: WorkstreamsAnswer };
  /** The page puts in here how a new answer is drawn. */
  commit: RefObject<Commit | null>;
  /** One group of the app's own filter, or `all`. */
  workspaceFilter: string;
  contexts?: readonly ContextVisibilityEntry[];
  nowMs: number;
  /** The server does not answer, so nothing can be asked of it. */
  offline?: boolean;
  /** What a card of Needs you takes from the app, so that it can be answered here. */
  asks?: AsksFromApp;
  onOpenConnectors?: (toolId: string | null) => void;
  onOpenPlan?: () => void;
  onWorkspaceFilter?: (filter: string) => void;
  /** On a phone an open workstream covers the app's own bars. */
  onCover?: (covered: boolean) => void;
}

/** Everything the person works on, by group, the one that needs them first. */
export function WorkstreamsPage({
  work, commit, workspaceFilter, contexts, nowMs, offline = false, asks, onOpenConnectors, onOpenPlan, onWorkspaceFilter, onCover, jump, onJumped,
}: WorkstreamsPageProps) {
  const { round } = work;
  const changes = useWorkChanges(work, commit);
  const arrivals = useArrived();
  const layout = useCommsLayout();
  const phone = layout === 'phone';
  const wide = layout === 'wide';
  /** The chat with the maintenance agent lies where the panel is, and gives the place back on closing. */
  const chatOver = useMaintenanceChat((chat) => chat.open) && !phone;
  const listRef = useRef<HTMLDivElement>(null);
  /** The time by which every row has its place and its day. It moves nothing under a hand on the list. */
  const { nowMs: listMs, onHand } = useSteadyPlaces(NO_CARDS, nowMs);
  const hand = useHandIn(onHand);
  /** What the person wrote to is with its agent as soon as T3 has the words, before the server's list says so. */
  const answer = useMemo(() => {
    const told = answered(new Set(arrivals.flatMap(({ piece }) => piece ?? [])))(changes.answer);
    return { ...told, groups: told.groups.map((one) => needsInOrder(one, listMs)), workstreams: told.workstreams.map((one) => onTheirClock(one, listMs)) };
  }, [changes.answer, arrivals, listMs]);
  const hoverRef = useRef<HTMLDivElement>(null);
  const sideRef = useRef<HTMLElement>(null);
  const searchRef = useRef<{ focus: () => void }>(null);
  const details = useWorkDetails(round, commit);
  const width = usePanelWidth();

  const [tab, setTab] = useState(left.tab);
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState(left.chosen);
  const [asked, setAsked] = useState(left.part);
  /** What the person pressed "Needs you" for, until the panel has opened it. A question that they had put off shows with the others from then on. */
  const [needed, setNeeded] = useState<Pick<WorkstreamNeed, 'card' | 'about'> & { putOff: PutOff | null; press: number } | null>(null);
  /** How often they did, so that a second press on the same place counts as one. */
  const pressed = useRef(0);
  /** The one whose tasks show under its row. */
  const [open, setOpen] = useState(left.open);
  /** Every way to another one goes through here, so that none of them hides what was typed and is not saved. */
  const choose = useCallback((one: Chosen | null, part = beginsWith(one)) => {
    setChosen(one);
    setAsked(part);
    setNeeded(null);
  }, []);
  const [quiet, setQuiet] = useState(left.quiet);
  /** The panel where it is not a column: over the page, or a page of its own on a phone. */
  const [side, setSide] = useState(false);
  /** What looked good last, as long as that can be taken back. */
  const [looked, setLooked] = useState<{ key: number; card: string } | null>(null);
  /** Each press on "Looks good" has a number, and here is the newest of every workstream. */
  const presses = useRef({ count: 0, newest: new Map<string, number>() });
  const [slid, setSlid] = useState(false);
  const [moving, setMoving] = useState(false);
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  /** The one whose name is being typed, and whether in the list or in the panel. */
  const [naming, setNaming] = useState<(Chosen & Pick<OpenMenu, 'from'>) | null>(null);
  const typedName = useRef<string | null>(null);
  /** The one whose context the menu or a key wants to have written. */
  const [writing, setWriting] = useState<Chosen | null>(null);
  const words = useDeferredValue(query);

  // ---- What the page shows ----
  const groupId = workspaceFilter === 'all' ? null : workspaceFilter;
  const filterBack = useFilterBack(workspaceFilter, contexts, onWorkspaceFilter);
  const shown = useMemo(() => shownWork(answer, groupId), [answer, groupId]);
  const counts = useMemo(() => countWork(shown, listMs), [shown, listMs]);
  const searched = words.trim() !== '';
  const inside = searched ? details.work : undefined;
  const today = todayKey(nowMs);
  const without = useMemo(() => (searched ? (id: string) => {
    const held = details.group(id);
    return held && { ...contentsOf(held, today, 'newest'), waits: held.waits };
  } : undefined), [searched, details, today]);
  /** Everything that a search reads. */
  const every = useMemo<Chosen[]>(() => [
    ...shown.rows.map(({ id }) => ({ kind: 'work' as const, id })),
    ...shown.groups.filter(({ loose }) => loose.tasks + loose.pullRequests > 0).map(({ id }) => ({ kind: 'group' as const, id })),
  ], [shown]);
  const unread = searched ? details.missing(every) : 0;
  const { order, letGo: goHome } = useSteadyOrder(
    () => orderOf(listWork(shown, { tab, query: words, nowMs: listMs, inside, without })),
    // While a search is still read, what it finds comes in by the way. At midnight every row goes under its new day.
    { of: `${tab} ${groupId} ${todayKey(listMs)} ${words}`, open: (wide || side || looked !== null) && unread === 0, nowMs },
  );
  const sections = useMemo(() => listWork(shown, { tab, query: words, nowMs: listMs, inside, without, order }), [shown, tab, words, listMs, inside, without, order]);
  // What came in since keeps the place that it got, also once it is answered
  useEffect(() => {
    if (order) takeIn(order, sections);
  }, [order, sections]);
  const names = useMemo(() => new Map(answer.groups.map(({ id, name }) => [id, name])), [answer]);
  const groupName = (id: string) => names.get(id) ?? '';
  const workOf = (id: string | null | undefined) => answer.workstreams.find((one) => one.id === id);
  const groupOf = (id: string) => answer.groups.find((one) => one.id === id);
  const looking = lookingWords(answer.finding);
  /** The line of a group for what it needs the person for, also once they have dealt with that. */
  const hasLine = ({ id, nextNeeded }: WorkGroup) => Boolean(nextNeeded || order?.needs.has(id));
  /** Nothing was found so far, in any group. Until the first look is over every question is in no workstream, and that look matters more. */
  const nothing = answer.workstreams.length === 0
    && answer.groups.every((one) => one.loose.tasks + one.loose.pullRequests === 0 && (answer.finding.foundAt === null || !hasLine(one)));
  /** Then an empty page asks for no thread in it. */
  const noT3 = answer.finding.reason === 'no_t3';

  const isShown = chosen !== null && (chosen.kind === 'work' ? shown.rows : shown.groups).some(({ id }) => id === chosen.id);
  const first = useMemo(() => (isShown || phone ? null : firstToShow(sections, listMs)), [isShown, phone, sections, listMs]);
  const current: Chosen | null = isShown ? chosen : first;
  const panelRow = current?.kind === 'work' ? shown.rows.find(({ id }) => id === current.id) : undefined;
  const group = current?.kind === 'group' ? shown.groups.find(({ id }) => id === current.id) : undefined;
  // The one that is shown stays shown, also when the next answer puts another one first
  useEffect(() => {
    if (current && !same(current, chosen)) choose(current);
  }, [choose, current, chosen]);
  useEffect(() => {
    left = { ...left, tab, chosen: current, part: asked, open, quiet };
  }, [tab, current, asked, open, quiet]);
  const part = asked && asked.of === (group ?? panelRow)?.id ? asked.part : null;
  /** The questions that wait where the panel is, from the cards that the app holds. One that was answered is gone at once. */
  const held = asks?.snapshot.cards;
  const place = group?.id ?? panelRow?.id;
  const before = useRef({ place, ids: new Set<string>() });
  const putOff = needed?.putOff;
  const waiting = useMemo(() => {
    if (!held) return [];
    const now = group ? waitingIn(group, answer, held) : panelRow ? waitingOf(panelRow.askCards, held) : [];
    const open = before.current.place === place ? withKept(now, before.current.ids, held) : now;
    const later = putOff && !open.some(({ id }) => id === putOff.id) && putOffIn(held, putOff);
    return later ? [...open, later] : open;
  }, [held, place, group, panelRow, answer, putOff]);
  useEffect(() => {
    before.current = { place, ids: new Set(waiting.map(({ id }) => id)) };
  }, [place, waiting]);
  const reopened = putOff ? held?.some(({ id, status }) => id === putOff.id && status === 'open') : false;
  useEffect(() => {
    if (reopened) setNeeded((now) => (now?.putOff ? { ...now, putOff: { ...now.putOff, reopened } } : now));
  }, [reopened]);
  const { left: unsent, drop: dropUnsent } = useWordsBack({ rows: answer.workstreams, round, again: work.again, spare: looked?.card });
  const parts = panelRow
    ? partsOf({ ...panelRow, asks: waiting.length, beside: needsBeside(panelRow, waiting, held ?? []) }, details.work(panelRow.id))
    : [];
  /** Its pull requests are what the panel shows just now. */
  const pullsShown = !phone && !chatOver && (wide || side) && panelRow !== undefined && partShown(parts, part) === 'pulls';
  const latest = useRef({ wide, current, parts, pullsShown });
  latest.current = { wide, current, parts, pullsShown };
  // The focus goes along, for example when a change is taken back, so that the next key means the one that is marked
  useEffect(() => {
    const at = focusedLine();
    if (current && at && !same(at, current)) focusLine(listRef.current, current);
  }, [current]);
  // What is written to the maintenance agent meanwhile is about the one that is open.
  const { id: openId, name: openName = '' } = (phone && !side ? undefined : group ?? panelRow) ?? {};
  const openKind = group ? 'group' : 'workstream';
  useEffect(() => showsNow(openId ? { kind: openKind, id: openId, name: openName } : null), [openKind, openId, openName]);
  useEffect(() => () => showsNow(null), []);

  /** The group that would fold the open one away, once that is quiet or a search ends. */
  const foldedIn = open === null || phone ? undefined : sections.find((one) => one.quiet.some((hit) => hit.row.id === open))?.id;
  useIsoLayoutEffect(() => {
    if (foldedIn !== undefined) setQuiet((now) => (now.has(foldedIn) ? now : new Set(now).add(foldedIn)));
  }, [foldedIn, open]);

  // ---- What each one holds ----
  const { ask, askAll } = details;
  useEffect(() => {
    if (current) ask(current);
  }, [ask, current, round]);
  useEffect(() => {
    if (open && !phone) ask({ kind: 'work', id: open });
  }, [ask, open, phone, round]);
  const toRead = useRef(every);
  toRead.current = every;
  // Once as a search begins, and not with every answer that comes in meanwhile
  const everyId = every.map(({ kind, id }) => `${kind}:${id}`).join();
  useEffect(() => {
    if (searched) askAll(toRead.current);
  }, [askAll, everyId, searched]);
  /** What a search knows nothing of, because it could not be read. */
  const lost = searched ? every.filter((one) => !details[one.kind](one.id) && details.failed(one)).length : 0;

  // ---- Nothing moves under the mouse ----
  const holding = useRef(0);
  const letGo = useRef(() => {});
  /** The line under what is dragged. */
  const underDrag = useRef<HTMLElement | null>(null);
  useIsoLayoutEffect(() => {
    commit.current = (change) => {
      const list = listRef.current;
      const edge = list?.getBoundingClientRect().top ?? 0;
      // The line under the mouse, or else the first one in sight once somebody has scrolled
      const line = list && (underDrag.current ?? list.querySelector<HTMLElement>(UNDER_MOUSE)
        ?? (list.scrollTop > 0 ? [...list.querySelectorAll<HTMLElement>(LINES)].find((el) => el.getBoundingClientRect().bottom > edge) : null));
      const before = line?.getBoundingClientRect().top;
      const focused = document.activeElement;
      const own = focusedLine();
      flushSync(change);
      // In another group its line is drawn anew. Once it is gone, the chosen one takes over.
      if (own && !focused?.isConnected) {
        const next = lineOf(list, own) ? own : latest.current.current;
        if (next) focusLine(list, next);
      }
      if (!list || !line?.isConnected || before === undefined) return;
      const off = () => line.getBoundingClientRect().top - before;
      list.scrollTop += off();
      // At its end the list can go no further, so the foot gets the room that is missing
      if (off() > 1 && line.matches('[data-work-foot]')) {
        line.style.paddingBottom = `${roomUnder(line) + off()}px`;
        list.scrollTop += off();
      }
    };
    return () => {
      commit.current = null;
      cancelAnimationFrame(holding.current);
    };
  }, [commit]);
  useIsoLayoutEffect(() => {
    if (listRef.current) listRef.current.scrollTop = left.scroll;
  }, []);

  /** Folds and unfolds while the line that was pressed stays where it is, whatever closes above it. */
  const steady = useCallback((one: Chosen, change: () => void) => {
    const list = listRef.current;
    const before = lineOf(list, one)?.getBoundingClientRect().top;
    cancelAnimationFrame(holding.current);
    letGo.current();
    const held = document.activeElement;
    flushSync(() => {
      setMoving(true);
      change();
    });
    // What had the focus can go with the fold: a task in it, or the arrow of a row whose last task is done
    if (held && (!held.isConnected || held.closest('[inert]'))) focusLine(list, one);
    if (!list || before === undefined) return setMoving(false);
    const until = performance.now() + FOLD_MS;
    let mine = true;
    const yieldToHand = () => { mine = false; };
    list.addEventListener('wheel', yieldToHand, { passive: true });
    list.addEventListener('touchmove', yieldToHand, { passive: true });
    letGo.current = () => {
      list.removeEventListener('wheel', yieldToHand);
      list.removeEventListener('touchmove', yieldToHand);
    };
    const hold = () => {
      const line = lineOf(list, one);
      if (mine && line) list.scrollTop += line.getBoundingClientRect().top - before;
      if (performance.now() < until) {
        holding.current = requestAnimationFrame(hold);
        return;
      }
      letGo.current();
      setMoving(false);
      // What came out below the edge comes into view, as far as its own first line allows
      const box = line?.getBoundingClientRect();
      const room = list.getBoundingClientRect();
      const over = box ? Math.min(box.bottom - room.bottom + 12, box.top - room.top - 8) : 0;
      if (mine && over > 0 && line?.hasAttribute('data-work-open')) {
        list.scrollBy({ top: over, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      }
    };
    hold();
  }, []);

  // ---- Going to one ----
  const showSide = () => {
    setSlid(false);
    setSide(true);
  };
  /** For what is read or written in the panel itself. The chat that lies over it makes way. */
  const needSide = () => {
    closeChat();
    if (!latest.current.wide) showSide();
  };
  /** Shows one in the panel. Nothing in the list moves. */
  const openWork = useCallback((id: string) => {
    choose({ kind: 'work', id });
    if (!latest.current.wide) showSide();
  }, [choose]);
  /** Shows its pull requests. A second press goes on to what needs the person there, or else to what it is about. */
  const openPulls = useCallback((id: string) => {
    const one: Chosen = { kind: 'work', id };
    const { current: was, parts: [begins], pullsShown: again } = latest.current;
    choose(one, { of: id, part: !again || !same(was, one) ? 'pulls' : begins === 'pulls' ? 'about' : begins });
    needSide();
  }, [choose]);
  const foldWork = useCallback((id: string) => steady({ kind: 'work', id }, () => setOpen((now) => (now === id ? null : id))), [steady]);
  /** What the search found in the group that was pressed there. */
  const [sought, setSought] = useState<{ id: string; words: string } | null>(null);
  useEffect(() => setSought(null), [query]);
  const openGroup = (id: string, about?: { words?: string }) => {
    choose({ kind: 'group', id }, about && { of: id, part: 'about' });
    setSought(about?.words ? { id, words: about.words } : null);
    if (!wide) showSide();
  };
  const resting = useRef<ReturnType<typeof setTimeout>>(undefined);
  const near = useCallback((id: string) => {
    clearTimeout(resting.current);
    resting.current = setTimeout(() => ask({ kind: 'work', id }), REST_MS);
  }, [ask]);
  useEffect(() => () => clearTimeout(resting.current), []);
  const unfold = useCallback((id: string) => setQuiet((now) => {
    const next = new Set(now);
    if (!next.delete(id)) next.add(id);
    return next;
  }), []);

  const sideShown = side && !wide && !chatOver && current !== null;
  // What was open left the list. If it comes back, it does not open over the page by itself.
  useEffect(() => {
    if (side && !current) setSide(false);
  }, [side, current]);
  const goingBack = useRef(false);
  const closeSide = useCallback((instant = false) => {
    claimCardKeys(false);
    goingBack.current = true;
    setSlid(instant);
    setSide(false);
  }, []);
  useBackLayer(BACK.detail, sideShown, closeSide);
  const covered = phone && sideShown;
  useEffect(() => onCover?.(covered), [covered, onCover]);
  useEffect(() => () => onCover?.(false), [onCover]);
  const area = useVisualViewport(covered);
  useEffect(() => {
    const back = goingBack.current;
    goingBack.current = false;
    // A field in it may have the focus already
    if (sideShown) return sideRef.current?.contains(document.activeElement) ? undefined : sideRef.current?.focus({ preventScroll: true });
    // Only now, because the list takes no focus while a page covers it
    if (back) {
      if (left.chosen && lineOf(listRef.current, left.chosen)) focusLine(listRef.current, left.chosen);
      else if ((document.activeElement as HTMLElement | null)?.closest?.('[data-work-side]')) (document.activeElement as HTMLElement).blur();
    }
  }, [sideShown]);

  const search = (next: string) => {
    setQuery(next);
    // What is found begins at the top, also for somebody who had scrolled down
    if (listRef.current) listRef.current.scrollTop = 0;
  };

  const showTab = (next: WorkTab) => {
    setTab(next);
    if (listRef.current) listRef.current.scrollTop = 0;
    const stays = next === 'all' || (panelRow && inTab(panelRow, next));
    if (!stays && !phone) {
      choose(null);
      setOpen(null);
    }
  };

  /** One that was picked in another place still has to come into view. */
  const [arriving, setArriving] = useState(false);
  useWorkJump(work, { jump, onJumped }, (to) => {
    const its = groupIdOf(to);
    // Whatever would leave it out
    if (groupId !== null && its !== groupId) onWorkspaceFilter?.('all');
    setQuery('');
    setTab('all');
    choose({ kind: 'standing' in to ? 'work' : 'group', id: to.id });
    if (!wide) showSide();
    if (phone) return;
    // Among the quiet ones it would stay behind their line
    if ('standing' in to && rests(to)) setQuiet((now) => (now.has(its) ? now : new Set(now).add(its)));
    setArriving(true);
  });
  useEffect(() => {
    // The list without the words of a search is drawn a moment later, and a group unfolds after that
    if (!arriving || words !== query) return;
    const line = current && lineOf(listRef.current, current);
    if (!line) return;
    setArriving(false);
    // Over the page the panel has the focus
    if (wide) focusLine(listRef.current, current);
    line.scrollIntoView({ block: 'nearest' });
  });

  // Undo has brought a question back, so the panel goes to where it waits.
  // If the page cannot show it (filtered out, hidden, or not listed), drop it so it never jumps later.
  const wanted = asks?.wanted ?? null;
  const onWanted = asks?.onWanted;
  /** The one that the page went to already. While the panel is closed nothing opens it, and the person can go on to other work. */
  const wentTo = useRef<string | null>(null);
  const wantedScope = useRef<{ id: string; scope: string } | null>(null);
  const scope = `${groupId ?? ''} ${tab} ${query}`;
  useEffect(() => {
    if (!wanted) return;
    const drop = setTimeout(() => onWanted?.(), 4_000);
    return () => clearTimeout(drop);
  }, [wanted, onWanted]);
  useEffect(() => {
    if (!wanted) {
      wentTo.current = null;
      wantedScope.current = null;
      return;
    }
    if (wantedScope.current?.id !== wanted) wantedScope.current = { id: wanted, scope };
    else if (wantedScope.current.scope !== scope) {
      onWanted?.();
      return;
    }
    if (wentTo.current === wanted) return;
    const there = waiting.some(({ id }) => id === wanted) ? current : null;
    const card = held?.find(({ id }) => id === wanted);
    const own = card ? waitsAs(card) : [wanted];
    const isIn = ({ askCards }: Pick<FoundWorkstream, 'askCards'>) => own.some((id) => askCards.includes(id));
    const holder = there ? undefined : shown.rows.find(isIn);
    const groupHolder = there || holder || !held ? undefined : shown.groups.find((g) => waitingIn(g, answer, held).some(({ id }) => id === wanted));
    if (there || holder || groupHolder) {
      wentTo.current = wanted;
      choose(holder ? { kind: 'work', id: holder.id } : groupHolder ? { kind: 'group', id: groupHolder.id } : there, null);
      if (!wide && !side) onWanted?.();
      return;
    }
    // Already known to live in a hidden or filtered-out workstream: drop it instead of jumping when the filter clears.
    if (answer.workstreams.some(isIn)) onWanted?.();
  }, [choose, wanted, onWanted, waiting, current, shown, held, answer, scope, wide, side]);

  // ---- By keyboard ----
  /** Leaves a question for the line that it belongs to. */
  const backToLine = useCallback(() => {
    claimCardKeys(false);
    if (!listRef.current?.isConnected) return;
    const { current: one } = latest.current;
    const line = one && lineOf(listRef.current, one);
    if (!one || !line) {
      const at = document.activeElement as HTMLElement | null;
      if (at?.closest?.('[data-work-side]')) at.blur();
      return;
    }
    focusLine(listRef.current, one);
    (line.querySelector('.work-row') ?? line).scrollIntoView({ block: 'nearest' });
  }, []);
  /** The one with the focus, or else the one that is chosen. */
  const aimed = () => focusedLine() ?? current;
  const goTo = (one: Chosen) => {
    if (!phone) {
      if (one.kind === 'group') chooseNeed(one);
      else choose(one);
    }
    focusLine(listRef.current, one);
    const line = lineOf(listRef.current, one);
    (line?.querySelector<HTMLElement>('.work-row') ?? line)?.scrollIntoView({ block: 'nearest' });
  };
  const listed = rowsInOrder(sections, quiet);
  const stops = stopsIn(sections, quiet);
  /** Where the chosen one stood when it was last in the list, for a step from one that has left it. */
  const stood = useRef(0);
  const stands = stops.findIndex((one) => same(one, current));
  useEffect(() => {
    if (stands >= 0) stood.current = stands;
  }, [stands]);
  const step = (by: 1 | -1) => {
    if (covered || stops.length === 0) return;
    const from = aimed();
    const at = stops.findIndex((one) => same(one, from));
    // The name of a group stands above its first row
    const part = sections.findIndex(({ id }) => from?.kind === 'group' && id === from.id);
    const above = part >= 0 ? stopsIn(sections.slice(0, part), quiet).length : from ? stood.current : 0;
    // The first press on a page where nobody chose anything goes to the first line
    const to = at >= 0 ? at + by : by < 0 ? above - 1 : above;
    goTo(stops[Math.max(0, Math.min(stops.length - 1, to))]);
  };

  // ---- What the person changes ----
  /** Gives the focus back to where the menu came from. */
  const focusBack = useRef<(() => void) | null>(null);
  const panelDots = () => document.querySelector<HTMLElement>('[data-work-dots="panel"]');
  const openMenu = (one: Chosen, at: HTMLElement | Point, more: Partial<Pick<OpenMenu, 'page' | 'from' | 'end' | 'place'>> = {}) => {
    const button = at instanceof HTMLElement ? at : null;
    const { left: x, top, width, height } = button?.getBoundingClientRect() ?? new DOMRect((at as Point).x, (at as Point).y);
    focusBack.current = () => (more.from === 'panel' && button ? button.focus({ preventScroll: true }) : focusLine(listRef.current, one));
    setMenu({ ...one, page: 'all', from: 'row', end: button !== null, ...more, at: { left: x, top, width, height } });
  };
  const closeMenu = () => {
    setMenu(null);
    const back = focusBack.current;
    focusBack.current = null;
    const at = document.activeElement;
    // At once, so that the next key counts. A press beside the menu may have put it somewhere else already.
    if (!at || at === document.body || at.closest('[role="menu"]')) back?.();
  };

  const startNaming = (one: Chosen, from: OpenMenu['from']) => {
    const listed = !covered && lineOf(listRef.current, one) !== null;
    if (!listed) needSide();
    typedName.current = null;
    setNaming({ ...one, from: listed ? from : 'panel' });
  };
  const write = (one: Chosen) => {
    // The field stands where the panel says what it is about
    choose(one, { of: one.id, part: 'about' });
    needSide();
    setWriting(one);
  };
  const rename = (one: Chosen, typed: string | null, byKey: boolean) => {
    const from = naming?.from;
    setNaming(null);
    if (byKey) requestAnimationFrame(() => (from === 'panel' ? panelDots()?.focus({ preventScroll: true }) : focusLine(listRef.current, one)));
    const own = one.kind === 'group' ? groupOf(one.id) : workOf(one.id);
    const change = own && typed !== null ? renameWork(own, typed) : null;
    if (change) void changes.make(change);
  };
  /** Drawn with a change: goes to another one, or to none. Once it is taken back, the person stands where they were. */
  const goingTo = (to: Chosen | null, nowOpen: string | null): Pick<WorkChange, 'also' | 'undone'> => {
    const [was, wasPart, wasOpen] = [current, asked, open];
    return {
      also: () => {
        if (!same(to, was)) choose(to);
        setOpen(nowOpen);
        if (!to && phone) closeSide();
      },
      undone: () => {
        choose(was, beginsWith(was) ?? wasPart);
        setOpen(wasOpen);
      },
    };
  };
  /** Goes on to the next one, because this one leaves the list. */
  const leave = ({ id }: FoundWorkstream, change: WorkChange) => {
    const at = listed.findIndex((one) => one.id === id);
    const next = at < 0 ? undefined : listed[at + 1] ?? listed[at - 1];
    void changes.make({ ...change, ...goingTo(next ? { kind: 'work', id: next.id } : null, open === id ? null : open) });
    if (next && !phone) goTo({ kind: 'work', id: next.id });
  };
  // Where the page shows one group, what moves to another leaves the list
  const move = (own: FoundWorkstream, change: WorkChange) => (groupId === null ? void changes.make(change) : leave(own, change));
  const hide = (own: WorkGroup, hidden: boolean) => {
    const leaves = (one: Chosen | null) => hidden && one !== null && (one.kind === 'group' ? one.id : workOf(one.id)?.groupId) === own.id;
    const going = goingTo(leaves(current) ? null : current, open && leaves({ kind: 'work', id: open }) ? null : open);
    const only = hidden && groupId === own.id;
    void changes.make({
      ...hideGroup(own, hidden),
      ...going,
      undoing: only ? filterBack.undoing : undefined,
      undone: () => {
        going.undone?.();
        if (only) filterBack.takeBack(own.id);
      },
    });
    if (only) filterBack.hide(own.id);
  };
  const restore = (one: DismissedWorkstream) => {
    const into = groupOf(one.groupId);
    void changes.make({
      ...restoreWork(one, into?.hidden ? into.name : undefined),
      arrived: ({ workstreams }) => {
        const back = workstreams.find(({ id }) => id === one.id);
        // Among the quiet ones it would come back behind their line
        if (back && rests(back)) setQuiet((now) => new Set(now).add(back.groupId));
        if (back && !phone) choose({ kind: 'work', id: one.id });
      },
    });
  };

  /** Its row stays where it is until the note has gone, and Undo with it. Then it goes where it belongs. */
  const approve = ({ id }: FoundWorkstream, piece: FinishedWork) => {
    const key = ++presses.current.count;
    presses.current.newest.set(id, key);
    const free = () => setLooked((now) => (now?.key === key ? null : now));
    setLooked({ key, card: finishedCardId(piece) });
    void changes.make({
      ...looksGood(piece),
      undone: free,
      over: () => {
        const go = () => {
          free();
          // With another piece of it off the list since, its row waits until that one is over
          if (presses.current.newest.get(id) === key) goHome(id);
        };
        if (commit.current) commit.current(go);
        else go();
      },
    });
  };

  const bring = (place: WorkPlace, into: FoundWorkstream) => {
    void changes.make(movePlaceInto(place, into));
    // Its line has left the panel, and the focus with it
    if (document.activeElement === document.body) panelDots()?.focus({ preventScroll: true });
  };
  /** A repository or project becomes a workstream, under a name that can be typed at once. */
  const apart = (own: FoundWorkstream, place: WorkPlace) => {
    const into = groupOf(own.groupId);
    if (!into) return;
    const { undone } = goingTo(null, null);
    /** Until the new one is there the page goes nowhere, so one that is refused has nowhere to come back from. */
    let there = false;
    const change = placeAlone(place, into, answer.workstreams.filter(({ groupId }) => groupId === into.id), (id) => {
      // Whoever went on meanwhile, or types something, stays where they are
      if (!same(latest.current.current, { kind: 'work', id: own.id }) || isTypingTarget(document.activeElement)) return;
      const made: Chosen = { kind: 'work', id };
      there = true;
      choose(made);
      requestAnimationFrame(() => startNaming(made, 'row'));
    });
    void changes.make({
      ...change,
      arrived: (changed) => {
        change.arrived?.(changed);
        // Among the quiet ones it would stand behind their line
        if (there && changed.workstreams.some((one) => one.id === changed.made && rests(one))) setQuiet((now) => new Set(now).add(into.id));
      },
      undone: () => {
        if (there) undone?.();
      },
    });
  };
  const act = ({ kind, id, from }: Pick<OpenMenu, 'kind' | 'id' | 'from'>, what: WorkAct) => {
    const one: Chosen = { kind, id };
    if (what.do === 'rename') return startNaming(one, from);
    if (what.do === 'context') return write(one);
    const group = kind === 'group' ? groupOf(id) : undefined;
    if (what.do === 'tell') {
      const name = (group ?? workOf(id))?.name ?? '';
      return openChat(what.place ? { kind: 'place', id: what.place.id, within: id, name: placeName(what.place) } : { kind: group ? 'group' : 'workstream', id, name });
    }
    if (group && what.do === 'hide') hide(group, true);
    const own = kind === 'work' ? workOf(id) : undefined;
    if (!own) return;
    if (what.do === 'about') {
      openGroup(own.groupId, {});
      // The menu can hang from a panel that is another one now
      requestAnimationFrame(() => panelDots()?.focus({ preventScroll: true }));
    } else if (what.do === 'pin') void changes.make(pinWork(own, groupName(own.groupId)));
    else if (what.do === 'newGroup') move(own, moveWorkToNewGroup(own, what.name));
    else if (what.do === 'move') {
      const to = groupOf(what.groupId);
      if (to && to.id !== own.groupId) move(own, moveWork(own, to));
    } else if (what.do === 'merge') {
      const into = workOf(what.into);
      if (!into) return;
      // Where the page shows one group, the other one may stand in none that is shown
      if (!shown.rows.some((one) => one.id === into.id)) return leave(own, mergeWork(own, into));
      void changes.make({ ...mergeWork(own, into), ...goingTo({ kind: 'work', id: into.id }, open === own.id ? null : open) });
      if (!phone) goTo({ kind: 'work', id: into.id });
    } else if (what.do === 'dismiss') {
      const into = what.how.why === 'duplicate' ? workOf(what.how.of) : undefined;
      leave(own, dismissWork(own, what.how, into, new Date(nowMs).toISOString()));
    } else if (what.do === 'place') {
      const into = workOf(what.into);
      if (into) bring(what.place, into);
    } else if (what.do === 'alone') apart(own, what.place);
  };
  /** Shows what the person is needed for there next, or what is finished and waits for their look. `asked` is something else that they are needed for there. */
  const chooseNeed = (one: Chosen, asked?: WorkstreamNeed) => {
    const need = asked ?? (one.kind === 'work' ? workOf(one.id) : groupOf(one.id))?.nextNeeded ?? null;
    choose(one, { of: one.id, part: need ? 'needs' : 'done' });
    const its = need?.card && held ? linkedCard(held, need.card) : undefined;
    const later = its?.status === 'snoozed' ? its : null;
    pressed.current += 1;
    setNeeded(need && { ...need, putOff: later ? { id: later.id, until: later.snoozedUntil } : null, press: pressed.current });
  };
  const openNeed = (one: Chosen, need?: WorkstreamNeed) => {
    chooseNeed(one, need);
    if (!wide) showSide();
  };
  /** The line over the list also names what this tab or this search leaves out. */
  const openNext = (one: Chosen, need: WorkstreamNeed) => {
    if (!phone && !lineOf(listRef.current, one)) {
      setQuery('');
      setTab('needs_you');
    }
    openNeed(one, need);
    if (!phone) setArriving(true);
  };
  /** That tab begins with what is overdue. */
  const openOverdue = () => {
    setQuery('');
    showTab('needs_you');
  };
  /** Goes into the question that is open there, or to the words about what is finished. False when neither waits. */
  const answerIn = (one: Chosen, own: FoundWorkstream | undefined): boolean => {
    if (!held) return false;
    const asks = (own ? waitingOf(own.askCards, held) : waitingIn(one, answer, held)).length > 0;
    if (!asks && !own?.finished.length) return false;
    // What is finished comes before a question that has time, unless the panel shows that one just now
    const later = shown.rows.some(({ id, standing }) => id === one.id && standing === 'done') && !(same(one, current) && partShown(parts, part) === 'needs');
    const done = own !== undefined && own.finished.length > 0 && (!asks || later);
    flushSync(() => {
      choose(one, { of: one.id, part: done ? 'done' : 'needs' });
      needSide();
    });
    document.querySelector<HTMLElement>(done ? '[data-work-done-foot] textarea' : '[data-work-ask-card]')?.focus({ preventScroll: true });
    return true;
  };
  /** A letter for the chosen one. The menus that it opens hang from its line. */
  const letter = (what: WorkLetter): boolean => {
    const one = aimed();
    const own = one?.kind === 'work' ? workOf(one.id) : undefined;
    if (!one || (one.kind === 'work' && !own)) return false;
    if (what === 'answer') return answerIn(one, own);
    if (what === 'rename') startNaming(one, 'row');
    else if (what === 'context') write(one);
    else if (!own) return false;
    else if (what === 'pin') void changes.make(pinWork(own, groupName(own.groupId)));
    else {
      const line = covered ? null : lineOf(listRef.current, one);
      line?.querySelector('.work-row')?.scrollIntoView({ block: 'nearest' });
      const at = line?.querySelector<HTMLElement>('.work-end') ?? panelDots();
      if (at) openMenu(one, at, { page: what, from: line ? 'row' : 'panel' });
    }
    return true;
  };
  // The lines of the list are drawn only when their own work changed, so what they call stays the same
  const lineActs = useRef({ openMenu, rename, openNeed });
  lineActs.current = { openMenu, rename, openNeed };
  const onMenu = useCallback((one: Chosen, at: HTMLElement | Point) => lineActs.current.openMenu(one, at), []);
  const onNamed = useCallback((one: Chosen, name: string | null, byKey: boolean) => lineActs.current.rename(one, name, byKey), []);
  const onNeed = useCallback((one: Chosen) => lineActs.current.openNeed(one), []);
  const none = useMemo(() => noNeedYet(answer.finding), [answer.finding]);
  useWorkKeys({
    step,
    search: () => searchRef.current?.focus(),
    fold: (out) => {
      const one = aimed();
      const own = !phone && one?.kind === 'work' ? workOf(one.id) : undefined;
      if (!own || (out && own.counts.tasks === 0) || out === (open === own.id)) return false;
      foldWork(own.id);
      return true;
    },
    escape: () => {
      if (sideShown) closeSide();
      else if (cardKeysClaimed()) backToLine();
      else if (open && !phone && listed.some(({ id }) => id === open)) steady({ kind: 'work', id: open }, () => setOpen(null));
      else if (query) setQuery('');
      else return false;
      return true;
    },
    change: letter,
    undo: () => changes.undo(lastMoveAt(cardKeysClaimed())),
  });
  const drags = !useFingers();
  const placeOf = (id: string) => panelRow?.places.find((place) => place.id === id);
  const onDragStart = useWorkDrag({
    nameOf: ({ kind, id }) => (kind === 'work' ? workOf(id) : placeOf(id))?.name,
    // A pinned one keeps its group, so nothing can be put among the pinned ones
    takes: ({ kind, id }, target) => (kind === 'place' ? target !== panelRow?.id : target !== workOf(id)?.groupId && groupOf(target) !== undefined),
    onDrop: ({ kind, id }, target) => {
      const place = kind === 'place' ? placeOf(id) : undefined;
      if (kind === 'work') act({ kind, id, from: 'row' }, { do: 'move', groupId: target });
      else if (place && panelRow) act({ kind: 'work', id: panelRow.id, from: 'panel' }, { do: 'place', place, into: target });
    },
  }, underDrag);
  // One in a hidden group is not in the list
  const everyRow = useMemo(() => shownWork(answer).rows, [answer]);
  useWorkBack(everyRow, nowMs);

  // ---- The parts ----
  /** The card of what was pressed is open, so another one can be. */
  const hasOpened = useCallback(() => setNeeded((now) => now && { ...now, card: null }), []);
  const retry = () => current && ask(current);
  const panelName = current?.kind === 'group' ? `About ${group?.name ?? ''}` : panelRow ? `About ${panelRow.name}` : 'About';
  const titleFor = (one: Chosen, name: string, under: string) => (
    <PanelTitle
      name={name}
      under={under}
      moves={one.kind === 'work'}
      page={phone}
      closes={!phone && !wide}
      onMenu={(menuPage, button) => openMenu(one, button, { page: menuPage, from: 'panel', end: menuPage === 'all' })}
      renaming={naming?.from === 'panel' && same(naming, one) ? {
        label: `New name for ${name}`, max: WORK_NAME_MAX, placeholder: one.kind === 'work' ? FOUND_NAME : undefined, onDone: (typed, byKey) => rename(one, typed, byKey),
      } : null}
    />
  );
  const title = current?.kind === 'group' && group ? titleFor(current, group.name, counted(shown.rows.filter((one) => one.groupId === group.id).length, 'workstream'))
    : panelRow && titleFor({ kind: 'work', id: panelRow.id }, panelRow.name, groupName(panelRow.groupId));
  const contextFor = (one: Chosen, { name, context }: WorkGroup | FoundWorkstream, about?: string | null) => (
    <ContextField {...one} name={name} value={context} about={about} asked={same(writing, one)} onAsked={() => setWriting(null)} onSave={(text, was) => changes.make(describeWork(one.kind, one.id, text, was))} />
  );
  const questions = {
    cards: waiting,
    needed: needed?.about,
    press: needed?.press,
    onPutOff: current ? (need: WorkstreamNeed) => openNeed(current, need) : undefined,
    asks: asks && { ...asks, ...(needed?.card && { wanted: linkedCard(waiting, needed.card)?.id ?? needed.card, onWanted: hasOpened }), keysEnabled: asks.keysEnabled && (wide || sideShown) },
    onLeave: backToLine,
  };
  /** They wait where their box was, and the row leads there. Without either of them they stand over the list. */
  const inPanel = wide || side ? panelRow?.id : undefined;
  const notesOf = (words: readonly LeftWords[]) => (words.length > 0 ? words.map((one) => <LeftWordsNote key={one.cardId} left={one} onDrop={dropUnsent} />) : null);
  const unsentElsewhere = notesOf(unsent.filter(({ of }) => of === null || (of !== inPanel && !listed.some(({ id }) => id === of))));
  const panel = current?.kind === 'group' && group ? (
    <GroupPanel
      key={`group:${group.id}`}
      group={group}
      title={!phone && title}
      context={contextFor(current, group)}
      detail={details.group(group.id)}
      failed={details.failed(current)}
      onRetry={retry}
      nowMs={nowMs}
      part={part}
      onPart={(next) => setAsked({ of: group.id, part: next })}
      {...questions}
      more={shown.rows.some(({ groupId: its, standing, asks: open }) => its === group.id && standing === 'needs_you' && open === 0)}
      nameOf={(card) => answer.workstreams.find(({ askCards }) => waitsAs(card).some((id) => askCards.includes(id)))?.name ?? null}
      sought={sought?.id === group.id ? sought : null}
    />
  ) : panelRow && (
    <WorkPanel
      key={`work:${panelRow.id}`}
      onMoveBuild={(id, to) => void changes.make({
        send: () => moveBuild(panelRow.id, id, to),
        said: { title: 'asFound' in to ? `Using the link ${BRAND.name} found` : 'Build moved' },
        refused: 'Could not move this build',
      })}
      row={panelRow}
      title={!phone && title}
      context={contextFor({ kind: 'work', id: panelRow.id }, panelRow, panelRow.about)}
      detail={details.work(panelRow.id)}
      failed={details.failed({ kind: 'work', id: panelRow.id })}
      onRetry={() => ask({ kind: 'work', id: panelRow.id })}
      nowMs={nowMs}
      part={part}
      onPart={(next) => setAsked({ of: panelRow.id, part: next })}
      {...questions}
      onGood={(piece) => approve(panelRow, piece)}
      left={inPanel && notesOf(unsent.filter(({ of }) => of === inPanel))}
      onPlaceMenu={(button, place) => openMenu({ kind: 'work', id: panelRow.id }, button, { from: 'panel', place, page: place ? 'place' : 'add', end: place !== undefined })}
      heldPlace={menu?.from === 'panel' ? menu.place : null}
      drags={drags}
      page={phone}
    />
  );
  const opened = open === null ? undefined : shown.rows.find(({ id }) => id === open);
  const oneGroup = groupId === null ? null : names.get(groupId) ?? contexts?.find(({ contextId }) => contextId === groupId)?.label ?? 'this group';
  const hiddenGroups = groupId === null ? answer.groups.filter(({ hidden }) => hidden) : [];
  const gone = groupId === null ? answer.dismissed : answer.dismissed.filter((one) => one.groupId === groupId);
  const everyGroup = onWorkspaceFilter && (() => onWorkspaceFilter('all'));

  /** Nothing is listed in any tab, and the page says so with the way back at its foot. */
  const allAway = counts.all === 0 && shown.groups.every(({ loose, nextNeeded }) => loose.tasks + loose.pullRequests === 0 && !nextNeeded);

  const empty = () => {
    if (searched) {
      return unread > 0 ? (
        <CenterState data-work-empty="searching" icon={ListChecks} tone="quiet" title="Looking in every workstream" line="The tasks and pull requests are being read." />
      ) : lost > 0 ? (
        <CenterState data-work-empty="search-lost" icon={ListChecks} tone="care" title={`Nothing found for “${words.trim()}” so far`} line="Some tasks and pull requests could not be read.">
          <Button type="button" size="default" variant="secondary" leadingIcon={RefreshCw} onClick={() => askAll(every)}>Try again</Button>
          <Button type="button" size="default" variant="secondary" onClick={() => setQuery('')}>Clear the search</Button>
        </CenterState>
      ) : (
        <CenterState data-work-empty="search" icon={ListChecks} tone="quiet" title={`Nothing matches “${words.trim()}”`} line="Try another word, or a person, a task or a repository.">
          <Button type="button" size="default" variant="secondary" onClick={() => setQuery('')}>Clear the search</Button>
          {tab !== 'all' && <Button type="button" size="default" variant="secondary" onClick={() => showTab('all')}>Search all of them</Button>}
          {oneGroup && everyGroup && <Button type="button" size="default" variant="secondary" onClick={everyGroup}>Search every group</Button>}
        </CenterState>
      );
    }
    // The tabs leave out what belongs to no workstream, and that is no work that is hidden
    if (tab !== 'all' && !allAway) {
      const [title, line] = tab === 'needs_you' ? ['Nothing needs you', 'Work that needs you comes up here on its own.']
        : tab === 'done' ? ['Nothing to look at', 'What an agent has finished comes up here until you have looked at it.']
        : tab === 'waiting' ? ['Nothing stands still', 'Work that cannot go on without somebody else comes up here.'] : ['Nothing moves right now', 'Work that goes on without you comes up here.'];
      return (
        <CenterState data-work-empty={tab} icon={ListChecks} tone={tab === 'needs_you' ? 'ok' : 'quiet'} title={title} line={line}>
          <Button type="button" size="default" variant="secondary" onClick={() => showTab('all')}>{counts.all > 0 ? `See all ${counts.all}` : 'See everything'}</Button>
        </CenterState>
      );
    }
    return oneGroup ? (
      <CenterState
        data-work-empty="group"
        icon={ListChecks}
        tone="quiet"
        title={gone.length > 0 ? `No work is left in ${oneGroup}` : `No work in ${oneGroup} yet`}
        line={gone.length > 0 ? 'What you dismissed stands below.' : 'There is work in your other groups.'}
      >
        {everyGroup && <Button type="button" size="default" variant="secondary" onClick={everyGroup}>See every group</Button>}
      </CenterState>
    ) : (
      <CenterState data-work-empty="hidden" icon={ListChecks} tone="quiet" title={shown.groups.length > 0 ? 'All of your work is hidden' : 'Every group is hidden'} line="Show a group again below, and its work comes up here." />
    );
  };

  const notes = (
    <WorkNotes answer={answer} failed={work.failed} listed={!nothing} onReadAgain={work.again} onSort={work.sort} onOpenPlan={onOpenPlan} onOpenConnectors={onOpenConnectors} />
  );
  /** It stays in sight while the list scrolls. A phone has no room for that. */
  const nextLine = nothing || shown.groups.length === 0 ? null : nextLineOf({ ...shown, finding: answer.finding }, listMs);
  const nextUp = nextLine && <NextUp line={nextLine} onOverdue={openOverdue} onNext={openNext} />;
  const unsorted = looking || nothing ? 0 : answer.unsorted;
  // Once nothing is listed the field of the search is gone, so what was typed in it holds nothing back
  const foot = (tab === 'all' || allAway) && (nothing || !searched) && (unsorted > 0 || gone.length > 0 || hiddenGroups.length > 0) && (
    <div data-work-foot className="mt-6 border-t border-[var(--hairline)] pt-1.5">
      {unsorted > 0 && (
        <p data-work-unsorted={unsorted} className="px-3 text-[12.5px] leading-8 text-[var(--ink-tertiary)]">
          {unsorted === 1 ? 'One new thread or project is not sorted yet.' : `${unsorted} new threads and projects are not sorted yet.`}
          <Button type="button" variant="ghost" loading={work.asking} disabled={work.asking || offline} className="ml-0.5 text-[var(--brand-ink)]" onClick={work.sort}>Sort now</Button>
        </p>
      )}
      <DismissedList
        dismissed={gone}
        nameOf={(id) => (workOf(id) ?? answer.dismissed.find((one) => one.id === id))?.name}
        groupName={groupName}
        nowMs={nowMs}
        offline={offline}
        onRestore={restore}
      />
      <HiddenGroups groups={hiddenGroups} offline={offline} onShow={(own) => hide(own, false)} />
    </div>
  );

  return (
    <div data-work-page className="relative flex h-full min-h-0 flex-col overflow-clip" onDragStart={onDragStart}>
      <WorkTitleBar
        tab={tab}
        counts={counts}
        onTab={showTab}
        query={query}
        onQuery={search}
        onSearched={() => stops[0] && goTo(stops[0])}
        searchRef={searchRef}
        checkedAt={answer.tools.configured.length > 0 ? answer.tools.syncedAt : undefined}
        nowMs={nowMs}
        checking={work.checking}
        onCheck={offline || answer.tools.configured.length === 0 ? null : work.checkNow}
        looking={nothing ? null : looking}
        stacked={!wide && layout !== 'folded'}
        bare={nothing}
        inert={covered}
        panel={phone || wide || !current ? null : { label: panelName, open: sideShown, onPress: () => (sideShown ? closeSide() : needSide()) }}
      />
      <div className="relative flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          {!phone && nextUp}
          <div
            ref={listRef}
            inert={covered}
            id={`${WORK_TAB_PREFIX}-panel-${WORK_TABS.indexOf(tab)}`}
            role={nothing ? undefined : 'tabpanel'}
            aria-labelledby={nothing ? undefined : `${WORK_TAB_PREFIX}-tab-${WORK_TABS.indexOf(tab)}`}
            data-work-list
            {...hand}
            onScroll={({ currentTarget: list }) => {
              giveBackRoom(list);
              left = { ...left, scroll: list.scrollTop };
            }}
            className="work-list relative flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-contain px-2.5 pt-1.5 pb-10 max-md:px-1.5"
          >
            {phone && nextUp}
            {notes}
            {unsentElsewhere && <div className="mx-0.5 mt-1.5 grid gap-1.5">{unsentElsewhere}</div>}
            {nothing ? looking ? (
              <div data-work-first aria-hidden className="pt-9">
                {Array.from({ length: 6 }, (_, at) => <WorkRowBones key={at} />)}
              </div>
            ) : (
              <CenterState
                data-work-empty="nothing"
                icon={ListChecks}
                tone="quiet"
                title={gone.length > 0 ? 'No workstream is left' : 'No workstreams yet'}
                line={gone.length > 0 ? 'What you dismissed stands below. New work comes up here on its own.' : answer.tools.configured.length > 0
                  ? `Start ${noT3 ? '' : 'a thread in T3, or '}an issue or a pull request, and your work comes up here.`
                  : `${noT3 ? 'Connect' : 'Start a thread in T3, or connect'} GitHub, Linear or Plane, and your work comes up here.`}
              >
                {answer.tools.configured.length === 0 && onOpenConnectors && (
                  <Button type="button" size="default" variant="primary" leadingIcon={Plug} onClick={() => onOpenConnectors(null)}>Connect a tool</Button>
                )}
                <Button type="button" size="default" variant="secondary" leadingIcon={RefreshCw} loading={work.asking} disabled={work.asking || offline} onClick={work.sort}>{answer.finding.state === 'never' ? 'Look now' : 'Look again'}</Button>
              </CenterState>
            ) : sections.length === 0 ? empty() : (
              <WorkList
                sections={sections}
                groupName={groupName}
                chosen={phone ? null : current}
                open={phone ? null : open}
                pulls={pullsShown}
                phone={phone}
                unfolded={quiet}
                unsent={unsent}
                none={none}
                moving={moving}
                nowMs={listMs}
                hoverRef={hoverRef}
                held={menu?.from === 'row' ? menu : null}
                naming={naming?.from === 'row' ? naming : null}
                drags={drags}
                onMenu={onMenu}
                onNamed={onNamed}
                typedName={typedName}
                onOpen={openWork}
                onFold={foldWork}
                onPulls={openPulls}
                onNeed={onNeed}
                onOpenGroup={openGroup}
                onNear={near}
                onUnfold={unfold}
              >
                {opened && (
                  <WorkItems
                    key={opened.id}
                    inside={details.work(opened.id)}
                    counts={opened.counts}
                    failed={details.failed({ kind: 'work', id: opened.id })}
                    onRetry={() => ask({ kind: 'work', id: opened.id })}
                    nowMs={nowMs}
                  />
                )}
              </WorkList>
            )}
            {!nothing && sections.length > 0 && unread > 0 && (
              <p role="status" className="px-3 pt-3 text-[12.5px] leading-[18px] text-[var(--ink-tertiary)]">Looking in more tasks and pull requests.</p>
            )}
            {!nothing && sections.length > 0 && unread === 0 && lost > 0 && (
              <p role="status" data-work-search-lost={lost} className="px-3 pt-3 text-[12.5px] leading-[18px] text-[var(--ink-tertiary)]">
                Some tasks and pull requests could not be read.
                <Button type="button" variant="ghost" className="ml-0.5 text-[var(--brand-ink)]" onClick={() => askAll(every)}>Try again</Button>
              </p>
            )}
            {foot}
          </div>
        </div>
        {WORK_TABS.map((key, index) => key !== tab && <div key={key} id={`${WORK_TAB_PREFIX}-panel-${index}`} role="tabpanel" aria-labelledby={`${WORK_TAB_PREFIX}-tab-${index}`} hidden />)}
        {wide && !nothing && (
          <aside
            key={current ? `${current.kind}:${current.id}` : 'none'}
            aria-label={panelName}
            data-work-side="column"
            className={cn('relative flex shrink-0 flex-col border-l border-[var(--hairline)] [container-type:inline-size]', PANEL_COLUMN)}
            style={width.width === null ? undefined : { width: width.width }}
          >
            <PanelEdge {...width} />
            {panel || <p className="px-2 py-16 text-center text-[13px] leading-[19px] text-[var(--ink-tertiary)]">Choose a workstream to see where it stands.</p>}
          </aside>
        )}
        <AnimatePresence initial={false} custom={slid}>
          {sideShown && (
            <motion.aside
              key="side"
              ref={sideRef}
              tabIndex={-1}
              aria-label={panelName}
              data-work-side={phone ? 'page' : 'over'}
              custom={slid}
              variants={SLIDE}
              initial="away"
              animate="here"
              exit="away"
              transition={spring.moderate}
              style={phone && area ? { top: area.top, height: area.height } : undefined}
              className={cn(
                'flex flex-col bg-[var(--surface)] text-[var(--ink)] outline-none',
                phone
                  ? 'fixed inset-x-0 top-0 z-40 h-dvh pt-[var(--edge-top,env(safe-area-inset-top))] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]'
                  : 'absolute inset-y-0 right-0 z-20 w-[440px] max-w-full shadow-[var(--shadow-6)]'
              )}
            >
              {phone ? (
                <header className="flex min-h-[52px] shrink-0 items-center gap-1 border-b border-[var(--hairline)] py-1 pr-3 pl-1">
                  <Button type="button" size="icon-compact" variant="ghost" aria-label="Back to all workstreams" onClick={() => closeSide()}><ChevronLeft /></Button>
                  {title}
                </header>
              ) : (
                <Button type="button" size="icon-compact" variant="ghost" aria-label="Close" className="absolute top-2.5 right-2.5 z-20 bg-[var(--surface)]" onClick={() => closeSide()}><X /></Button>
              )}
              <div key={current ? `${current.kind}:${current.id}` : 'none'} className="flex min-h-0 flex-1 flex-col [container-type:inline-size]">{panel}</div>
            </motion.aside>
          )}
        </AnimatePresence>
      </div>
      <WorkMenu menu={menu} groups={answer.groups} rows={answer.workstreams} onClose={closeMenu} onAct={act} />
    </div>
  );
}
