import { useRef, useState, type ReactNode } from 'react';
import { AlarmClock, ArrowRight, CalendarClock, ChevronDown, Ellipsis, GitPullRequest, MessageSquare, Plus, RefreshCw, type LucideIcon } from 'lucide-react';
import { Button, TabsItem, useTabSize } from '@/components/comms/controls';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { SkeletonBone } from '@/components/LoadingSkeleton';
import { SideLine, SideSection, type RegisterLine } from '@/components/side-panel';
import { Tabs } from '@/components/ui/tabs';
import { useFluidHover } from '@/hooks/use-fluid-hover';
import { safeHttpUrl } from '@/lib/api';
import { fullMoment } from '@/lib/comms-words';
import type { FoundWorkstream, FoundWorkstreamDetail, WorkBuild, WorkMessage, WorkstreamWait } from '@/lib/types';
import { cn } from '@/lib/utils';
import { briefWaitWords, hasPulls, noBarWords, progressWords, waitLineWords } from '@/lib/workstreams-builds';
import { placeName } from '@/lib/workstreams-changes';
import { placesInOrder } from '@/lib/workstreams-list';
import { PLACE_TOOLS, movedWords, partWords, statusLine } from '@/lib/workstreams-words';
import { NameField, type NameFieldProps } from './NameField';
import { WorkBar } from './WorkBar';
import { WorkAsks, type AsksFromApp } from './WorkAsks';
import { WorkLine } from './WorkLine';
import { WorkMessages } from './WorkMessages';
import { WorkPulls } from './WorkPulls';
import { FirstFew, WorkItems } from './WorkItems';
import type { MenuPage } from './WorkMenu';
import { PlaceMark, WorkFace } from './WorkMarks';
import { DotsButton } from './WorkRow';

export const WAIT_ICON: Record<WorkstreamWait['kind'], LucideIcon> = { review: GitPullRequest, late: AlarmClock, due: CalendarClock, answer: MessageSquare };
/** How many places of one kind show before the rest has to be asked for. */
const PLACES_EACH = 3;
const FEW_WAITS = 5;
/** Puts the words of a button under those of the lines above it. */
export const MORE_IN_PANEL = '-ml-1 max-md:-ml-2 pointer-coarse:-ml-2';

export interface PanelTitleProps {
  name: string;
  /** Its group, or how much work a group has. */
  under: string;
  /** Opens the menu, or the part of it that picks another group. Left out where nothing can be changed. */
  onMenu?: (page: MenuPage, button: HTMLElement) => void;
  /** Whether `under` is a group that a press can change. */
  moves?: boolean;
  /** Set while the name is typed here. */
  renaming?: Omit<NameFieldProps, 'value' | 'className'> | null;
  /** The title of a page on a phone, beside the button that goes back. */
  page?: boolean;
  /** Leaves room for the button that closes the panel. */
  closes?: boolean;
}

/** The name of what the panel is about, what that belongs to, and the menu of what can be done with it. */
export function PanelTitle({ name, under, onMenu, moves = false, renaming = null, page = false, closes = false }: PanelTitleProps) {
  const [title, group] = page ? ['text-[15.5px] leading-[20px]', 'text-[12.5px] leading-[17px]'] : ['text-[15px] leading-[22px]', 'text-[12px] leading-[18px]'];
  return (
    <div data-work-about className={cn('flex min-w-0 items-start gap-1', page ? 'flex-1 items-center' : 'pl-2', closes && 'pr-8')}>
      <div className="min-w-0 flex-1">
        {renaming
          ? <NameField {...renaming} value={name} className={cn(title, '-ml-[7px] w-[calc(100%+7px)] px-1.5')} />
          : <h2 className={cn(title, 'break-words text-[var(--ink)]', page && 'line-clamp-2')} style={{ fontVariationSettings: '"wght" 620' }}>{name}</h2>}
        {moves && onMenu ? (
          <button
            type="button"
            data-work-in-group
            aria-label={`In ${under}. Move it to another group`}
            aria-haspopup="menu"
            className={cn(group, 'relative flex max-w-full cursor-pointer items-center gap-0.5 rounded-[5px] text-[var(--ink-tertiary)] outline-none after:absolute after:-inset-x-1.5 after:-inset-y-1 hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand)]')}
            onClick={(event) => onMenu('move', event.currentTarget)}
          >
            <span className="truncate">{under}</span>
            <ChevronDown className="size-3 shrink-0" strokeWidth={2} aria-hidden />
          </button>
        ) : <p className={cn(group, 'truncate text-[var(--ink-tertiary)]')}>{under}</p>}
      </div>
      {onMenu && (
        <Button type="button" size="icon-compact" variant="ghost" data-work-dots="panel" aria-label={`Change ${name}`} aria-haspopup="menu" className={page ? undefined : '-mt-0.5'} onClick={(event) => onMenu('all', event.currentTarget)}>
          <Ellipsis />
        </Button>
      )}
    </div>
  );
}

export function PanelFailed({ children, onRetry }: { children: string; onRetry: () => void }) {
  return (
    <div data-work-panel-failed className="mt-4 flex items-center justify-between gap-2 rounded-xl bg-[var(--surface-subtle)] px-3 py-2 text-[12px] leading-[17px] text-[var(--ink-secondary)]">
      <span>{children}</span>
      <Button type="button" variant="ghost" leadingIcon={RefreshCw} onClick={onRetry}>Try again</Button>
    </div>
  );
}

/** What the panel shows, in the order of its switch. */
export const PANEL_PARTS = ['needs', 'pulls', 'messages', 'about'] as const;
export type PanelPart = (typeof PANEL_PARTS)[number];
const PART_WORDS: Record<PanelPart, string> = { needs: 'Needs you', pulls: 'Pull requests', messages: 'Messages', about: 'About' };
const PART_PREFIX = 'work-part';

/** One thing that waits in a workstream and is no question, such as a review or a late task. What is the person's stands in one line, as the questions above it do. */
function WaitLine({ wait, waitsOn, builds = [], index, register, nowMs }: { wait: WorkstreamWait; waitsOn: readonly string[]; builds?: readonly WorkBuild[]; index: number; register: RegisterLine; nowMs: number }) {
  const Icon = WAIT_ICON[wait.kind];
  const mine = wait.on === 'you';
  return (
    <WorkLine
      data-work-wait={mine ? 'you' : 'them'}
      data-brief={mine ? '' : undefined}
      mark={mine ? <Icon className="size-3.5 text-[var(--ink-tertiary)]" strokeWidth={1.8} aria-hidden /> : <WorkFace name={wait.on} beside={waitsOn} small />}
      title={wait.text}
      says={mine ? briefWaitWords(wait, builds.find(({ pull }) => pull !== null && pull.url === wait.url), nowMs) : waitLineWords(wait, nowMs)}
      saysTitle={fullMoment(wait.since)}
      bad={wait.kind === 'late'}
      out={{ label: wait.ref ?? '', href: safeHttpUrl(wait.url) ?? null }}
      index={index}
      register={register}
    />
  );
}

/** The reviews and the late and due tasks that wait on the person. */
function OwnWaits({ waits, ...line }: { waits: readonly WorkstreamWait[]; waitsOn: readonly string[]; builds: readonly WorkBuild[] | undefined; nowMs: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(ref, { axis: 'y' });
  return (
    <div ref={ref} {...hover.handlers} className="relative">
      <FluidHoverHighlight hover={hover} className="rounded-lg" />
      <FirstFew of={waits} few={FEW_WAITS} className={MORE_IN_PANEL}>
        {(shown) => shown.map((wait, at) => <WaitLine key={`${wait.kind}:${wait.ref}:${at}`} wait={wait} index={at} register={hover.registerItem} {...line} />)}
      </FirstFew>
    </div>
  );
}

type AboutProps = Pick<WorkPanelProps, 'row' | 'context' | 'detail' | 'failed' | 'onRetry' | 'nowMs' | 'onPlaceMenu' | 'heldPlace' | 'drags' | 'page'>;

/** What it is about, how far it is, who it waits on, what comes next and where it lives. */
function AboutPart({ row, context, detail, failed, onRetry, nowMs, onPlaceMenu, heldPlace = null, drags = false, page = false }: AboutProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(listRef, { axis: 'y' });
  const [everyPlace, setEveryPlace] = useState(false);
  const { next, places, standing } = row;
  const theirs = (detail?.waits ?? []).filter(({ on }) => on !== 'you');
  const people = [...new Set(theirs.map(({ on }) => on))];
  const status = statusLine(row, nowMs);
  const moved = movedWords(row.movedAt, nowMs);
  const few = placesInOrder(places, PLACES_EACH);
  const noBar = row.progress ? null : noBarWords(row);
  const quietInk = standing === 'needs_you' ? 'text-[var(--ink-secondary)]' : 'text-[var(--ink-tertiary)]';
  let index = 0;
  return (
    <>
      {context}
      <div
        data-work-stands={standing}
        className={cn(
          'mt-2.5 rounded-xl px-3 py-2.5 text-[13px] leading-[19px] max-md:text-[14px] max-md:leading-[20px]',
          standing === 'needs_you' ? 'bg-[var(--brand-soft)] text-[var(--ink)]' : 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)]'
        )}
      >
        <p>{status}</p>
        {row.progress && row.progress.all > 0 && (
          <div data-work-progress className="pt-2 pb-1">
            <WorkBar progress={row.progress} className="h-2" />
            <p className="pt-1.5 text-[12.5px] leading-[17px] tabular-nums text-[var(--ink)]">{progressWords(row.progress)}</p>
          </div>
        )}
        {noBar && <p data-work-no-bar className={cn('pt-0.5 text-[12px] leading-[17px]', quietInk)}>{noBar.long}</p>}
        {moved && status !== `${moved}.` && (
          <p title={fullMoment(row.movedAt)} className={cn('text-[11.5px] leading-[16px]', quietInk)}>{moved}</p>
        )}
      </div>

      <div ref={listRef} {...hover.handlers} className="relative">
        <FluidHoverHighlight hover={hover} className="rounded-lg" />
        {theirs.length > 0 && (
          <SideSection title="You wait for" count={theirs.length}>
            <FirstFew of={theirs} few={FEW_WAITS} className={MORE_IN_PANEL}>
              {(shown) => shown.map((wait, at) => <WaitLine key={`${wait.kind}:${wait.ref}:${at}`} wait={wait} waitsOn={people} index={index++} register={hover.registerItem} nowMs={nowMs} />)}
            </FirstFew>
          </SideSection>
        )}
        <SideSection title="Next step" empty={next ? null : 'No next step is written down.'}>
          {next && <SideLine index={index++} register={hover.registerItem} icon={ArrowRight} data-work-next="" text={next.text} href={safeHttpUrl(next.url)} />}
        </SideSection>
        {page && (
          <div className="px-2 pt-2.5 [container-type:inline-size]">
            <WorkItems titled inside={detail} counts={row.counts} failed={failed} onRetry={onRetry} nowMs={nowMs} />
          </div>
        )}
        {places.length > 0 && (
          <SideSection title="Where it lives">
            {(everyPlace ? placesInOrder(places) : few).map((place) => (
              <div key={place.id} className="work-place" data-work-place-line={place.id} data-work-held={heldPlace === place.id ? '' : undefined} draggable={drags}>
                <SideLine
                  index={index++}
                  register={hover.registerItem}
                  lead={<PlaceMark kind={place.kind} />}
                  clamp={false}
                  data-work-place={place.kind}
                  text={<span className="block truncate" title={`${PLACE_TOOLS[place.kind]}: ${place.name}`}>{place.name}</span>}
                  meta={partWords(place)}
                  href={safeHttpUrl(place.url)}
                />
                {onPlaceMenu && <DotsButton name={placeName(place)} held={heldPlace === place.id} onPress={(button) => onPlaceMenu(button, place.id)} />}
              </div>
            ))}
            {!everyPlace && few.length < places.length && (
              <Button type="button" variant="ghost" data-show-all={places.length} className={MORE_IN_PANEL} onClick={() => setEveryPlace(true)}>{`Show all ${places.length}`}</Button>
            )}
          </SideSection>
        )}
        {onPlaceMenu && (
          <div className={places.length === 0 ? 'pt-3' : undefined}>
            <Button type="button" variant="ghost" leadingIcon={Plus} data-work-add-place aria-haspopup="menu" onClick={(event) => onPlaceMenu(event.currentTarget)}>Add a repository or project</Button>
          </div>
        )}
      </div>
      {failed && (detail || !page) && <PanelFailed onRetry={onRetry}>{detail ? 'This is from before. It could not be read again.' : 'What waits in it could not be read.'}</PanelFailed>}
    </>
  );
}

export interface WorkPanelProps {
  row: FoundWorkstream;
  /** Its name and its group, where the page has no title of its own for them. */
  title?: ReactNode;
  /** What the person says it is about. */
  context?: ReactNode;
  /** Null until it is read. What the list knows shows at once. */
  detail: FoundWorkstreamDetail | undefined;
  failed: boolean;
  onRetry: () => void;
  nowMs: number;
  /** The part that was asked for. Without one it begins with what needs the person, or else with what it is about. */
  part: PanelPart | null;
  onPart: (part: PanelPart) => void;
  /** What was written about its tasks and builds, the newest first. */
  messages?: readonly WorkMessage[];
  /** What a card of Needs you takes from the app. Left out where none can be answered. */
  asks?: AsksFromApp | null;
  /** Opens the menu of one repository or project, or without one the list of those to add. Left out where nothing can be changed. */
  onPlaceMenu?: (button: HTMLElement, placeId?: string) => void;
  /** The repository or project whose menu is open. */
  heldPlace?: string | null;
  /** Whether the mouse can take a repository or project to another workstream. */
  drags?: boolean;
  /** A page of its own on a phone: it has its own title, and the tasks stand in it, because no row unfolds there. */
  page?: boolean;
}

/** Everything about one workstream: what needs the person, its pull requests, what was written about it and what it is about. */
export function WorkPanel({ title, part, onPart, messages, asks, ...about }: WorkPanelProps) {
  const { row, detail, failed, nowMs, page = false } = about;
  const tabSize = useTabSize();
  const mine = (detail?.waits ?? []).filter(({ on }) => on === 'you');
  // From the cards that the app holds, so that one that was answered is gone at once. In the order of Needs you
  const cards = asks ? row.askCards.flatMap((id) => asks.snapshot.cards.find((card) => card.id === id && card.status === 'open') ?? []) : [];
  const needs = cards.length + mine.length;
  const reading = !detail && !failed;
  const counts: Record<PanelPart, number> = { needs, pulls: row.counts.pullRequests, messages: messages?.length ?? 0, about: 0 };
  const there: Record<PanelPart, boolean> = { needs: needs > 0 || (reading && row.standing === 'needs_you'), pulls: hasPulls(row), messages: counts.messages > 0, about: true };
  const parts = PANEL_PARTS.filter((one) => there[one]);
  const shown = part && there[part] ? part : there.needs ? 'needs' : 'about';
  const at = parts.indexOf(shown);
  const people = [...new Set((detail?.waits ?? []).filter(({ on }) => on !== 'you').map(({ on }) => on))];
  const waits = mine.length > 0 && <OwnWaits waits={mine} waitsOn={people} builds={detail?.builds} nowMs={nowMs} />;

  return (
    <div data-work-panel={row.id} data-work-part={shown} className="flex min-h-0 flex-1 flex-col">
      {title && <div className="shrink-0 px-3 pt-3">{title}</div>}
      {parts.length > 1 && (
        <div className="shrink-0 overflow-x-auto border-b border-[var(--hairline)] px-3 pt-2 pb-2 [scrollbar-width:none] max-md:px-2.5 max-md:pt-1 max-md:pb-1">
          <Tabs size={tabSize} aria-label={`What to see of ${row.name}`} idPrefix={PART_PREFIX} selectedIndex={at} onSelect={(index) => onPart(parts[index] ?? 'about')}>
            {parts.map((one, index) => <TabsItem key={one} index={index} label={counts[one] > 0 && one !== 'messages' ? `${PART_WORDS[one]} ${counts[one]}` : PART_WORDS[one]} data-work-part-tab={one} />)}
          </Tabs>
        </div>
      )}
      <div
        key={shown}
        role={parts.length > 1 ? 'tabpanel' : undefined}
        id={`${PART_PREFIX}-panel-${at}`}
        aria-labelledby={parts.length > 1 ? `${PART_PREFIX}-tab-${at}` : undefined}
        className={cn('min-h-0 flex-1', shown === 'needs' && cards.length > 0 ? 'flex flex-col' : 'overflow-y-auto overscroll-contain px-3 pb-[max(32px,env(safe-area-inset-bottom))] max-md:px-2.5')}
      >
        {shown === 'needs' && (asks && cards.length > 0 ? <WorkAsks {...asks} cards={cards} nowMs={nowMs}>{waits}</WorkAsks> : (
          <div className="pt-1.5">
            {waits}
            {reading && (
              <div role="status" aria-label="Reading what waits" className="space-y-2 px-2 py-1.5">
                <SkeletonBone className="h-3 w-4/5" />
                <SkeletonBone className="h-3 w-1/2" />
              </div>
            )}
          </div>
        ))}
        {shown === 'pulls' && <WorkPulls detail={detail} nowMs={nowMs} beside={people} />}
        {shown === 'messages' && messages && <WorkMessages messages={messages} detail={detail} nowMs={nowMs} />}
        {shown === 'about' && <AboutPart {...about} page={page} />}
      </div>
    </div>
  );
}
