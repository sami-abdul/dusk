import { useDeferredValue, useEffect, useRef, useState, type ReactNode } from 'react';
import { GitPullRequest } from 'lucide-react';
import { Button, TabsItem, useTabSize } from '@/components/comms/controls';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { SkeletonBone } from '@/components/LoadingSkeleton';
import { InlineMarkdown } from '@/components/MarkdownText';
import { SideLine, SideSection } from '@/components/side-panel';
import { Tabs } from '@/components/ui/tabs';
import { useFluidHover } from '@/hooks/use-fluid-hover';
import { safeHttpUrl } from '@/lib/api';
import { fullMoment, shortAge } from '@/lib/comms-words';
import type { FoundPullRequest, FoundTask, InboxCard, WorkGroup, WorkGroupDetail } from '@/lib/types';
import { contentsOf, needsIn, partShown, pullsWith, tasksWith, type PanelPart } from '@/lib/workstreams-list';
import { pullWords, taskState, todayKey } from '@/lib/workstreams-words';
import { needsBeside } from './asks';
import { MORE_IN_PANEL, PanelFailed } from './PanelFailed';
import { NoneLeft, PanelParts, useNeeded } from './PanelParts';
import { SearchField } from './SearchField';
import { TaskMark } from './WorkMarks';
import { NeedsPart, type NeedsPartProps } from './WorkPanel';

/** How many lines are added at a time. A group can hold hundreds of them. */
const STEP = 40;
/** Up to this many are seen at a glance, so nothing narrows them down. */
const GLANCE = 8;

/** Stands at the end of a long list and brings more of it as soon as it comes into view. */
function More({ left, onMore }: { left: number; onMore: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const latest = useRef(onMore);
  latest.current = onMore;
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === 'undefined') return;
    const seen = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) latest.current();
    });
    seen.observe(ref.current);
    return () => seen.disconnect();
  }, [left]);
  return <Button ref={ref} type="button" variant="ghost" className={MORE_IN_PANEL} data-work-more={left} onClick={onMore}>{`Show ${left} more`}</Button>;
}

/**
 * What stands in the search of the panel. The words of a search on the page come in here, and go again once that
 * search is over. What the person typed here themself stays.
 */
export function useSoughtWords(sought: { words: string } | null) {
  const [query, setQuery] = useState(sought?.words ?? '');
  const given = useRef(sought?.words);
  useEffect(() => {
    const was = given.current;
    given.current = sought?.words;
    setQuery((now) => (sought ? sought.words : now === was ? '' : now));
  }, [sought]);
  return [query, setQuery] as const;
}

interface AboutGroupProps {
  group: WorkGroup;
  /** What the person says it is about. */
  context?: ReactNode;
  detail: WorkGroupDetail | undefined;
  failed: boolean;
  onRetry: () => void;
  nowMs: number;
  /** What a search on the page found here. Its words go on in the search of this list. */
  sought?: { words: string } | null;
}

/** What a group is about, and what belongs to it and to none of its workstreams, the newest first. */
function AboutGroup({ group, context, detail, failed, onRetry, nowMs, sought = null }: AboutGroupProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(listRef, { axis: 'y' });
  const [query, setQuery] = useSoughtWords(sought);
  /** Until the person picks one, the tab that has something. */
  const [picked, setPicked] = useState<'tasks' | 'pulls' | null>(null);
  const [reach, setReach] = useState(STEP);
  useEffect(() => {
    if (!sought) return;
    setPicked(null);
    setReach(STEP);
  }, [sought]);
  const words = useDeferredValue(query);
  const { tasks, pullRequests: pulls } = contentsOf(detail ?? { tasks: [], pullRequests: [] }, todayKey(nowMs), 'newest');
  const few = tasks.length + pulls.length <= GLANCE;
  /** Once the list got short its field is gone, and what was typed there narrows nothing any more. */
  const searched = few ? '' : words.trim();
  const both = !few && tasks.length > 0 && pulls.length > 0;
  const [foundTasks, foundPulls] = [tasksWith(words, tasks), pullsWith(words, pulls, detail?.waits)];
  const side = (both && picked) || (foundTasks.length > 0 || foundPulls.length === 0 && tasks.length > 0 ? 'tasks' : 'pulls');
  const tabSize = useTabSize();
  const found: readonly (FoundTask | FoundPullRequest)[] = few ? [...tasks, ...pulls] : side === 'tasks' ? foundTasks : foundPulls;
  /** Everything in the group belongs to a workstream, and the line above says so. */
  const none = group.loose.tasks + group.loose.pullRequests === 0 && tasks.length + pulls.length === 0;
  let index = 0;

  const line = (one: FoundTask | FoundPullRequest) => {
    if ('issueKey' in one) {
      const state = taskState(one, nowMs);
      const who = one.mine ? 'You' : one.assigneeName;
      return (
        <SideLine
          key={one.id}
          index={index++}
          register={hover.registerItem}
          lead={<span className="mt-px" title={one.stateName}><TaskMark {...one} /></span>}
          data-loose-task={one.issueKey}
          text={<InlineMarkdown plainLinks text={one.title} />}
          meta={[one.issueKey, state.text, who, shortAge(one.updatedAt, nowMs)].filter(Boolean).join(' · ')}
          metaTitle={one.updatedAt ? `Last moved ${fullMoment(one.updatedAt)}` : undefined}
          late={state.tone === 'late'}
          href={safeHttpUrl(one.url)}
        />
      );
    }
    return (
      <SideLine
        key={one.url}
        index={index++}
        register={hover.registerItem}
        icon={GitPullRequest}
        data-loose-pull={String(one.number)}
        text={<InlineMarkdown plainLinks text={one.title} />}
        meta={`${one.repository} #${one.number} · ${pullWords(one, detail?.waits ?? [], nowMs)}`}
        metaTitle={fullMoment(one.movedAt)}
        href={safeHttpUrl(one.url)}
      />
    );
  };

  return (
    <div data-work-loose-panel="">
      {context}
      <h3 className="px-2 pt-4 text-[12px] leading-[17px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>Without a workstream</h3>
      <p className="px-2 pt-0.5 text-[12.5px] leading-[18px] text-[var(--ink-tertiary)]">
        {group.loose.tasks + group.loose.pullRequests > 0
          ? `These belong to ${group.name} and to none of its workstreams.` : `Every task and pull request of ${group.name} belongs to a workstream.`}
      </p>
      {detail && !few && (
        <div className="flex flex-col gap-2 px-2 pt-3 pb-1">
          <SearchField
            label={`Search what belongs to no workstream in ${group.name}`}
            placeholder={both ? 'Search both' : side === 'tasks' ? 'Search these tasks' : 'Search these pull requests'}
            value={query}
            onChange={(next) => {
              setQuery(next);
              setReach(STEP);
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
              event.preventDefault();
              // The next one closes the panel where it lies over the page
              if (!query) return event.currentTarget.blur();
              setQuery('');
              setReach(STEP);
            }}
          />
          {both && (
            <div className="-ml-1 flex">
              <Tabs
                size={tabSize}
                aria-label="What to show"
                selectedIndex={side === 'tasks' ? 0 : 1}
                onSelect={(at) => {
                  setPicked(at === 1 ? 'pulls' : 'tasks');
                  setReach(STEP);
                }}
              >
                <TabsItem index={0} label={`Tasks ${foundTasks.length}`} />
                <TabsItem index={1} label={`Pull requests ${foundPulls.length}`} />
              </Tabs>
            </div>
          )}
        </div>
      )}
      <div ref={listRef} {...hover.handlers} className="relative">
        <FluidHoverHighlight hover={hover} className="rounded-lg" />
        {detail && !none && (
          <SideSection title={searched ? 'Found' : few ? 'What there is' : 'Newest first'} count={found.length} empty={found.length === 0 ? (searched ? `Nothing matches “${searched}”.` : 'Nothing is left here.') : null}>
            {found.slice(0, reach).map(line)}
            {found.length > reach && <More left={found.length - reach} onMore={() => setReach((n) => n + STEP)} />}
          </SideSection>
        )}
        {!detail && !failed && !none && (
          <div role="status" aria-label="Reading the list" className="space-y-4 px-2 pt-5">
            {Array.from({ length: 6 }, (_, at) => (
              <div key={at} className="space-y-1.5">
                <SkeletonBone className="h-3" style={{ width: `${84 - at * 6}%` }} />
                <SkeletonBone className="h-2.5 w-2/5" />
              </div>
            ))}
          </div>
        )}
      </div>
      {failed && <PanelFailed onRetry={onRetry}>{detail ? 'This is from before. It could not be read again.' : 'This list could not be read.'}</PanelFailed>}
    </div>
  );
}

export interface GroupPanelProps extends AboutGroupProps, Pick<NeedsPartProps, 'nameOf' | 'onLeave' | 'needed' | 'press' | 'onPutOff'> {
  /** Its name, where the page has no title of its own for it. */
  title?: ReactNode;
  /** The part that was asked for. Without one it begins with what needs the person. */
  part?: PanelPart | null;
  onPart: (part: PanelPart) => void;
  /** The questions that wait on the person in its workstreams, and in none of them. */
  cards?: readonly InboxCard[];
  asks?: NeedsPartProps['asks'];
  /** One of its workstreams needs the person for more than a question. Its own panel shows that. */
  more?: boolean;
}

const NO_CARDS: readonly InboxCard[] = [];

/** Everything about one group: what needs the person in any of its workstreams, and what it is about. */
export function GroupPanel({ title, part = null, onPart, cards = NO_CARDS, needed: askedFor, press, onPutOff, asks = null, more = false, nameOf, onLeave, ...about }: GroupPanelProps) {
  const { group, detail, failed, onRetry, nowMs } = about;
  const beside = needsBeside(group, cards, asks?.snapshot.cards ?? NO_CARDS);
  const needs = needsIn({ asks: cards.length, beside }, detail);
  const needed = useNeeded(needs);
  // Until it is read, nobody knows whether a review or a task there says what the person is needed for
  const parts: PanelPart[] = needs > 0 || (!detail && beside.length > 0) ? ['needs', 'about'] : ['about'];
  const shown = partShown(parts, part);
  return (
    <PanelParts of={group} title={title} parts={parts} counts={{ needs }} shown={shown} onPart={onPart} fills={shown === 'needs' && cards.length > 0}>
      {needed && needs === 0 && part !== 'about' && <NoneLeft rows={more} />}
      {shown === 'needs'
        ? <NeedsPart of={`group:${group.id}`} cards={cards} asks={asks} nameOf={nameOf} onLeave={onLeave} detail={detail} beside={beside} needed={askedFor} press={press} onPutOff={onPutOff} failed={failed} onRetry={onRetry} nowMs={nowMs} />
        : <AboutGroup {...about} />}
    </PanelParts>
  );
}
