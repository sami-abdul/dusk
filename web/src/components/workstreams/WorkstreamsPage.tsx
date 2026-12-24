import { BRAND } from '@dusk/shared';
import {
  useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject,
} from 'react';
import { flushSync } from 'react-dom';
import { ChevronLeft, ListChecks, Plug, RefreshCw, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { CenterState } from '@/components/center-state';
import { Button } from '@/components/comms/controls';
import { useCommsLayout } from '@/components/comms/useCommsLayout';
import { SkeletonBone } from '@/components/LoadingSkeleton';
import { useBackLayer } from '@/hooks/useBackLayer';
import { useVisualViewport } from '@/hooks/useVisualViewport';
import { spring } from '@/lib/springs';
import type { ContextVisibilityEntry, WorkstreamsAnswer } from '@/lib/types';
import { cn } from '@/lib/utils';
import { WORK_TABS, countWork, firstToShow, listWork, pickedGroup, rowsInOrder, shownWork, type WorkTab } from '@/lib/workstreams-list';
import { counted } from '@/lib/workstreams-words';
import { LoosePanel } from './LoosePanel';
import { WorkItems } from './WorkItems';
import { WorkList } from './WorkList';
import { WorkNotes } from './WorkNotes';
import { WorkPanel } from './WorkPanel';
import { FOLD_MS } from './WorkRow';
import { WORK_TAB_PREFIX, WorkTitleBar } from './WorkTitleBar';
import type { Commit, FoundWork } from './useFoundWork';
import { useWorkDetails, type Chosen } from './useWorkDetails';
import { useWorkKeys } from './useWorkKeys';
import './work.css';

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** On a phone a workstream slides over the list, unless the browser's own gesture already moved it. */
const SLIDE = {
  here: { x: 0 },
  away: (instant: boolean) => ({ x: '100%', transition: instant ? { duration: 0 } : spring.moderate.exit }),
};

/** How the page was left, so that coming back to it finds it the same. */
interface Left {
  tab: WorkTab;
  chosen: Chosen | null;
  open: string | null;
  quiet: ReadonlySet<string>;
  scroll: number;
}
const START: Left = { tab: 'all', chosen: null, open: null, quiet: new Set(), scroll: 0 };
let left = START;

export function forgetWorkPageForTest(): void {
  left = START;
}

const same = (a: Chosen | null, b: Chosen | null) => a?.kind === b?.kind && a?.id === b?.id;
const LINES = '[data-work-row], [data-work-loose]';
const UNDER_MOUSE = '[data-work-row]:hover, [data-work-loose]:hover';
/** The mouse has to rest on a row before what it holds is read. Crossing the list reads nothing. */
const REST_MS = 90;
const lineOf = (list: HTMLElement | null, { kind, id }: Chosen) =>
  list?.querySelector<HTMLElement>(kind === 'work' ? `[data-work-row="${CSS.escape(id)}"]` : `[data-work-loose="${CSS.escape(id)}"]`) ?? null;

export interface WorkstreamsPageProps {
  work: Omit<FoundWork, 'answer'> & { answer: WorkstreamsAnswer };
  /** The page puts in here how a new answer is drawn. */
  commit: RefObject<Commit | null>;
  /** One group of the app's own filter, or `all`. */
  workspaceFilter: string;
  contexts?: readonly ContextVisibilityEntry[];
  nowMs: number;
  /** The server does not answer, so nothing can be asked of it. */
  offline?: boolean;
  onOpenCard?: (cardId: string) => void;
  onOpenConnectors?: (toolId: string | null) => void;
  onOpenPlan?: () => void;
  onOpenSettings?: () => void;
  onWorkspaceFilter?: (filter: string) => void;
  /** On a phone an open workstream covers the app's own bars. */
  onCover?: (covered: boolean) => void;
  onLeave?: () => void;
}

/** Everything the person works on, by group, the one that needs them first. */
export function WorkstreamsPage({
  work, commit, workspaceFilter, contexts, nowMs, offline = false, onOpenCard, onOpenConnectors, onOpenPlan, onOpenSettings, onWorkspaceFilter, onCover, onLeave,
}: WorkstreamsPageProps) {
  const { answer, round } = work;
  const layout = useCommsLayout();
  const phone = layout === 'phone';
  const wide = layout === 'wide';
  const listRef = useRef<HTMLDivElement>(null);
  const hoverRef = useRef<HTMLDivElement>(null);
  const sideRef = useRef<HTMLElement>(null);
  const searchRef = useRef<{ focus: () => void }>(null);
  const details = useWorkDetails(round, commit);

  const [tab, setTab] = useState(left.tab);
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState(left.chosen);
  const [open, setOpen] = useState(left.open);
  const [quiet, setQuiet] = useState(left.quiet);
  /** The panel where it is not a column: over the page, or a page of its own on a phone. */
  const [side, setSide] = useState(false);
  const [slid, setSlid] = useState(false);
  const [moving, setMoving] = useState(false);
  const words = useDeferredValue(query);

  // ---- What the page shows ----
  const groupId = pickedGroup(workspaceFilter, contexts);
  const shown = useMemo(() => shownWork(answer, groupId), [answer, groupId]);
  const counts = useMemo(() => countWork(shown.rows), [shown]);
  const searched = words.trim() !== '';
  const inside = searched ? details.work : undefined;
  const sections = useMemo(() => listWork(shown, { tab, query: words, inside }), [shown, tab, words, inside]);
  const ids = useMemo(() => shown.rows.map(({ id }) => id), [shown]);
  const names = useMemo(() => new Map(answer.groups.map(({ id, name }) => [id, name])), [answer]);
  const groupName = (id: string) => names.get(id) ?? '';
  const looking = answer.finding.state === 'reading' || answer.finding.state === 'asking';
  /** Nothing was found so far, in any group. */
  const nothing = answer.workstreams.length === 0 && answer.groups.every(({ loose }) => loose.tasks + loose.pullRequests === 0);

  const row = chosen?.kind === 'work' ? shown.rows.find(({ id }) => id === chosen.id) : undefined;
  const group = chosen?.kind === 'group' ? shown.groups.find(({ id, loose }) => id === chosen.id && loose.tasks + loose.pullRequests > 0) : undefined;
  const first = row || group || phone ? null : firstToShow(sections);
  const current = useMemo<Chosen | null>(() => (row || group ? chosen : first ? { kind: 'work', id: first } : null), [row, group, chosen, first]);
  // The one that is shown stays shown, also when the next answer puts another one first
  useEffect(() => {
    if (current && !same(current, chosen)) setChosen(current);
  }, [current, chosen]);
  useEffect(() => {
    left = { ...left, tab, chosen: current, open, quiet };
  }, [tab, current, open, quiet]);
  const panelRow = row ?? shown.rows.find(({ id }) => id === first);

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
  // Once as a search begins, and not with every answer that comes in meanwhile
  const every = ids.join('\n');
  useEffect(() => {
    if (searched) askAll(every ? every.split('\n') : []);
  }, [askAll, every, searched]);
  const unread = searched ? details.missing(ids) : 0;
  /** What a search knows nothing of, because it could not be read. */
  const lost = searched ? ids.filter((id) => !details.work(id) && details.failed({ kind: 'work', id })).length : 0;

  // ---- Nothing moves under the mouse ----
  const holding = useRef(0);
  const letGo = useRef(() => {});
  useIsoLayoutEffect(() => {
    commit.current = (change) => {
      const list = listRef.current;
      const edge = list?.getBoundingClientRect().top ?? 0;
      // The line under the mouse, or else the first one in sight once somebody has scrolled
      const line = list && (list.querySelector<HTMLElement>(UNDER_MOUSE)
        ?? (list.scrollTop > 0 ? [...list.querySelectorAll<HTMLElement>(LINES)].find((el) => el.getBoundingClientRect().bottom > edge) : null));
      const before = line?.getBoundingClientRect().top;
      flushSync(change);
      if (list && line?.isConnected && before !== undefined) list.scrollTop += line.getBoundingClientRect().top - before;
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
    flushSync(() => {
      setMoving(true);
      change();
    });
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
  const latest = useRef({ phone, wide });
  latest.current = { phone, wide };
  const showSide = () => {
    setSlid(false);
    setSide(true);
  };
  const openWork = useCallback((id: string) => {
    const one: Chosen = { kind: 'work', id };
    if (latest.current.phone) {
      setChosen(one);
      showSide();
      return;
    }
    steady(one, () => {
      setChosen(one);
      setOpen((now) => (now === id ? null : id));
    });
  }, [steady]);
  const openLoose = (id: string) => {
    setChosen({ kind: 'group', id });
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

  const sideShown = side && !wide && current !== null;
  // What was open left the list. If it comes back, it does not open over the page by itself.
  useEffect(() => {
    if (side && !current) setSide(false);
  }, [side, current]);
  const goingBack = useRef(false);
  const closeSide = useCallback((instant = false) => {
    goingBack.current = true;
    setSlid(instant);
    setSide(false);
  }, []);
  useBackLayer(0, phone && Boolean(onLeave), () => onLeave?.());
  useBackLayer(1, sideShown, closeSide);
  const covered = phone && sideShown;
  useEffect(() => onCover?.(covered), [covered, onCover]);
  useEffect(() => () => onCover?.(false), [onCover]);
  const area = useVisualViewport(covered);
  useEffect(() => {
    const back = goingBack.current;
    goingBack.current = false;
    if (sideShown) return sideRef.current?.focus({ preventScroll: true });
    // Only now, because the list takes no focus while a page covers it
    const line = back && left.chosen ? lineOf(listRef.current, left.chosen) : null;
    (line?.querySelector<HTMLElement>('.work-name') ?? line)?.focus({ preventScroll: true });
  }, [sideShown]);

  const search = (next: string) => {
    setQuery(next);
    // What is found begins at the top, also for somebody who had scrolled down
    if (listRef.current) listRef.current.scrollTop = 0;
  };

  const showTab = (next: WorkTab) => {
    setTab(next);
    if (listRef.current) listRef.current.scrollTop = 0;
    const stays = next === 'all' || row?.standing === next;
    if (!stays && !phone) {
      setChosen(null);
      setOpen(null);
    }
  };

  // ---- By keyboard ----
  const goTo = (id: string) => {
    if (!phone) setChosen({ kind: 'work', id });
    const line = lineOf(listRef.current, { kind: 'work', id });
    line?.querySelector<HTMLElement>('.work-name')?.focus({ preventScroll: true });
    line?.querySelector<HTMLElement>('.work-row')?.scrollIntoView({ block: 'nearest' });
  };
  const order = rowsInOrder(sections, quiet);
  const step = (by: 1 | -1) => {
    if (covered || order.length === 0) return;
    const focused = document.activeElement?.closest<HTMLElement>('[data-work-row]')?.dataset.workRow;
    const at = order.findIndex(({ id }) => id === (focused ?? (current?.kind === 'work' ? current.id : null)));
    // The line of what belongs to no workstream stands under the last row of its group
    const above = !focused && current?.kind === 'group'
      ? rowsInOrder(sections.slice(0, sections.findIndex(({ id }) => id === current.id) + 1), quiet).length : 0;
    // The first press on a page where nobody chose anything goes to the first row
    const to = at >= 0 ? at + by : above > 0 && by < 0 ? above - 1 : above;
    goTo(order[Math.max(0, Math.min(order.length - 1, to))].id);
  };
  useWorkKeys({
    step,
    search: () => searchRef.current?.focus(),
    escape: () => {
      if (sideShown) closeSide();
      else if (open && !phone && order.some(({ id }) => id === open)) steady({ kind: 'work', id: open }, () => setOpen(null));
      else if (query) setQuery('');
      else return false;
      return true;
    },
  });

  // ---- The parts ----
  const retry = () => current && ask(current);
  const panel = current?.kind === 'group' && group ? (
    <LoosePanel key={`group:${group.id}`} group={group} detail={details.group(group.id)} failed={details.failed(current)} onRetry={retry} nowMs={nowMs} page={phone} />
  ) : panelRow && (
    <WorkPanel
      key={`work:${panelRow.id}`}
      row={panelRow}
      groupName={groupName(panelRow.groupId)}
      detail={details.work(panelRow.id)}
      failed={details.failed({ kind: 'work', id: panelRow.id })}
      onRetry={() => ask({ kind: 'work', id: panelRow.id })}
      nowMs={nowMs}
      onOpenCard={onOpenCard}
      page={phone}
    />
  );
  const panelName = current?.kind === 'group' ? `Without a workstream in ${group?.name ?? ''}` : panelRow ? `About ${panelRow.name}` : 'About';
  const opened = open === null ? undefined : shown.rows.find(({ id }) => id === open);
  const oneGroup = groupId === null ? null : names.get(groupId) ?? contexts?.find(({ contextId }) => contextId === groupId)?.label ?? 'this group';
  const hiddenGroups = groupId === null ? answer.groups.filter(({ hidden }) => hidden) : [];
  const everyGroup = onWorkspaceFilter && (() => onWorkspaceFilter('all'));

  const empty = () => {
    if (searched) {
      return unread > 0 ? (
        <CenterState data-work-empty="searching" icon={ListChecks} tone="quiet" title="Looking in every workstream" line="The tasks and pull requests are being read." />
      ) : lost > 0 ? (
        <CenterState data-work-empty="search-lost" icon={ListChecks} tone="care" title={`Nothing found for “${words.trim()}” so far`} line={`The tasks of ${counted(lost, 'workstream')} could not be read.`}>
          <Button type="button" size="default" variant="secondary" leadingIcon={RefreshCw} onClick={() => askAll(ids)}>Try again</Button>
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
    if (tab !== 'all' && (counts.all > 0 || shown.groups.some(({ loose }) => loose.tasks + loose.pullRequests > 0))) {
      const [title, line] = tab === 'needs_you' ? ['Nothing needs you', 'Work that needs you comes up here on its own.']
        : tab === 'waiting' ? ['Nothing waits on others', 'Work that waits on somebody else comes up here.'] : ['Nothing moves right now', 'Work that goes on without you comes up here.'];
      return (
        <CenterState data-work-empty={tab} icon={ListChecks} tone={tab === 'needs_you' ? 'ok' : 'quiet'} title={title} line={line}>
          <Button type="button" size="default" variant="secondary" onClick={() => showTab('all')}>{counts.all > 0 ? `See all ${counts.all}` : 'See everything'}</Button>
        </CenterState>
      );
    }
    return (
      <CenterState data-work-empty="group" icon={ListChecks} tone="quiet" title={oneGroup ? `No work in ${oneGroup} yet` : shown.groups.length > 0 ? 'All of your work is hidden' : 'Every group is hidden'} line={oneGroup ? 'There is work in your other groups.' : 'Show a group in Settings, and its work comes up here.'}>
        {oneGroup ? everyGroup && <Button type="button" size="default" variant="secondary" onClick={everyGroup}>See every group</Button>
          : onOpenSettings && <Button type="button" size="default" variant="secondary" onClick={onOpenSettings}>Open Settings</Button>}
      </CenterState>
    );
  };

  const notes = (
    <WorkNotes answer={answer} failed={work.failed} onReadAgain={work.again} onSort={work.sort} onOpenPlan={onOpenPlan} onOpenConnectors={onOpenConnectors} />
  );
  const unsorted = looking ? 0 : answer.unsorted;
  const foot = tab === 'all' && !searched && (unsorted > 0 || hiddenGroups.length > 0) && (
    <div data-work-foot className="mt-6 flex flex-wrap gap-x-5 gap-y-0.5 border-t border-[var(--hairline)] px-3 pt-3 text-[12.5px] leading-7 text-[var(--ink-tertiary)]">
      {unsorted > 0 && (
        <span data-work-unsorted={unsorted}>
          {unsorted === 1 ? 'One new thread or project is not sorted yet.' : `${unsorted} new threads and projects are not sorted yet.`}
          <Button type="button" variant="ghost" loading={work.asking} disabled={work.asking || offline} className="ml-0.5 text-[var(--brand-ink)]" onClick={work.sort}>Sort now</Button>
        </span>
      )}
      {hiddenGroups.length > 0 && (
        <span data-work-hidden-groups={hiddenGroups.length}>
          {hiddenGroups.length === 1 ? `The group ${hiddenGroups[0].name} is hidden.` : `${hiddenGroups.length} groups are hidden.`}
          {onOpenSettings && <Button type="button" variant="ghost" className="ml-0.5 text-[var(--brand-ink)]" onClick={onOpenSettings}>Open Settings</Button>}
        </span>
      )}
    </div>
  );

  return (
    <div data-work-page className="relative flex h-full min-h-0 flex-col overflow-clip">
      <WorkTitleBar
        tab={tab}
        counts={counts}
        onTab={showTab}
        query={query}
        onQuery={search}
        onSearched={() => order[0] && goTo(order[0].id)}
        searchRef={searchRef}
        checkedAt={answer.tools.syncedAt}
        nowMs={nowMs}
        checking={work.checking}
        onCheck={offline || answer.tools.configured.length === 0 ? null : work.checkNow}
        stacked={!wide && layout !== 'folded'}
        bare={nothing}
        inert={covered}
        panel={phone || wide || !current ? null : { label: panelName, open: sideShown, onPress: () => (sideShown ? closeSide() : showSide()) }}
      />
      <div className="relative flex min-h-0 flex-1">
        <div
          ref={listRef}
          inert={covered}
          id={`${WORK_TAB_PREFIX}-panel-${WORK_TABS.indexOf(tab)}`}
          role={nothing ? undefined : 'tabpanel'}
          aria-labelledby={nothing ? undefined : `${WORK_TAB_PREFIX}-tab-${WORK_TABS.indexOf(tab)}`}
          data-work-list
          onScroll={(event) => { left = { ...left, scroll: event.currentTarget.scrollTop }; }}
          className="work-list relative flex min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-contain px-2.5 pt-1.5 pb-10 max-md:px-1.5"
        >
          {notes}
          {nothing ? looking ? (
            <div data-work-first aria-hidden className="pt-9">
              {Array.from({ length: 6 }, (_, at) => (
                <div key={at} className="flex h-[53px] items-center gap-3 px-3">
                  <SkeletonBone className="size-[15px] shrink-0 rounded-full" />
                  <span className="w-[178px] shrink-0 space-y-[7px] max-md:w-28"><SkeletonBone className="h-[9px] w-3/5" /><SkeletonBone className="h-[9px] w-2/5" /></span>
                  <span className="min-w-0 flex-1 space-y-[7px]"><SkeletonBone className="h-[9px] w-3/5" /><SkeletonBone className="h-[9px] w-1/3" /></span>
                </div>
              ))}
            </div>
          ) : (
            <CenterState
              data-work-empty="nothing"
              icon={ListChecks}
              tone="quiet"
              title="No workstreams yet"
              line={answer.tools.configured.length > 0
                ? 'Start a thread in T3, or an issue or a pull request, and your work comes up here.'
                : 'Start a thread in T3, or connect GitHub, Linear or Plane, and your work comes up here.'}
            >
              {answer.tools.configured.length === 0 && onOpenConnectors && (
                <Button type="button" size="default" variant="primary" leadingIcon={Plug} onClick={() => onOpenConnectors(null)}>Connect a tool</Button>
              )}
              <Button type="button" size="default" variant="secondary" leadingIcon={RefreshCw} loading={work.asking} disabled={work.asking || offline} onClick={work.sort}>Look again</Button>
            </CenterState>
          ) : sections.length === 0 ? empty() : (
            <WorkList
              sections={sections}
              groupName={groupName}
              chosen={phone ? null : current}
              open={phone ? null : open}
              phone={phone}
              unfolded={quiet}
              moving={moving}
              nowMs={nowMs}
              hoverRef={hoverRef}
              onOpen={openWork}
              onOpenLoose={openLoose}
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
            <p role="status" className="px-3 pt-3 text-[12.5px] leading-[18px] text-[var(--ink-tertiary)]">{`Looking in the tasks of ${counted(unread, 'more workstream')}.`}</p>
          )}
          {!nothing && sections.length > 0 && unread === 0 && lost > 0 && (
            <p role="status" data-work-search-lost={lost} className="px-3 pt-3 text-[12.5px] leading-[18px] text-[var(--ink-tertiary)]">
              {`The tasks of ${counted(lost, 'more workstream')} could not be read.`}
              <Button type="button" variant="ghost" className="ml-0.5 text-[var(--brand-ink)]" onClick={() => askAll(ids)}>Try again</Button>
            </p>
          )}
          {!nothing && foot}
        </div>
        {WORK_TABS.map((key, index) => key !== tab && <div key={key} id={`${WORK_TAB_PREFIX}-panel-${index}`} role="tabpanel" aria-labelledby={`${WORK_TAB_PREFIX}-tab-${index}`} hidden />)}
        {wide && !nothing && (
          <aside
            key={current ? `${current.kind}:${current.id}` : 'none'}
            aria-label={panelName}
            data-work-side="column"
            className="w-[clamp(300px,27.5%,344px)] shrink-0 overflow-y-auto overscroll-contain border-l border-[var(--hairline)] px-3 pt-3 pb-8"
          >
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
                  : 'absolute inset-y-0 right-0 z-20 w-[340px] max-w-full shadow-[var(--shadow-6)]'
              )}
            >
              {phone ? (
                <header className="flex min-h-[52px] shrink-0 items-center gap-1 border-b border-[var(--hairline)] py-1 pr-3 pl-1">
                  <Button type="button" size="icon-compact" variant="ghost" aria-label="Back to all workstreams" onClick={() => closeSide()}><ChevronLeft /></Button>
                  <div className="min-w-0 flex-1">
                    <h2 className="line-clamp-2 text-[15.5px] leading-[20px] break-words" style={{ fontVariationSettings: '"wght" 620' }}>{current?.kind === 'group' ? 'Without a workstream' : panelRow?.name}</h2>
                    <p className="truncate text-[12.5px] leading-[17px] text-[var(--ink-tertiary)]">{current?.kind === 'group' ? group?.name : panelRow && groupName(panelRow.groupId)}</p>
                  </div>
                </header>
              ) : (
                <Button type="button" size="icon-compact" variant="ghost" aria-label="Close" className="absolute top-2.5 right-2.5 z-10" onClick={() => closeSide()}><X /></Button>
              )}
              <div key={current ? `${current.kind}:${current.id}` : 'none'} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pt-3 pb-[max(32px,env(safe-area-inset-bottom))] max-md:px-2.5 max-md:pt-1">{panel}</div>
            </motion.aside>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
