import { useRef, useState, type ReactNode } from 'react';
import { AlarmClock, ArrowRight, CalendarClock, Check, ChevronDown, ChevronRight, Ellipsis, GitPullRequest, Inbox, MessageSquare, Plus, type LucideIcon } from 'lucide-react';
import { Button, TabsItem, useTabSize } from '@/components/comms/controls';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { SkeletonBone } from '@/components/LoadingSkeleton';
import { SideLine, SideSection, type RegisterLine } from '@/components/side-panel';
import { Tabs } from '@/components/ui/tabs';
import { useFluidHover } from '@/hooks/use-fluid-hover';
import { safeHttpUrl } from '@/lib/api';
import { fullMoment } from '@/lib/comms-words';
import type { FoundWorkstream, FoundWorkstreamDetail, WorkstreamWait } from '@/lib/types';
import { cn } from '@/lib/utils';
import { placeName } from '@/lib/workstreams-changes';
import { placesInOrder } from '@/lib/workstreams-list';
import { PLACE_TOOLS, briefWaitWords, counted, movedWords, partWords, statusLine, waitLineWords } from '@/lib/workstreams-words';
import { NameField, type NameFieldProps } from './NameField';
import { MORE_IN_PANEL, PanelFailed } from './PanelFailed';
import { WorkLine } from './WorkLine';
import { WorkPulls } from './WorkPulls';
import { FirstFew, WorkItems } from './WorkItems';
import type { MenuPage } from './WorkMenu';
import { PlaceMark, WorkFace } from './WorkMarks';
import { DotsButton } from './WorkRow';

export const WAIT_ICON: Record<WorkstreamWait['kind'], LucideIcon> = { review: GitPullRequest, late: AlarmClock, due: CalendarClock, answer: MessageSquare };
/** How many places of one kind show before the rest has to be asked for. */
const PLACES_EACH = 3;
const FEW_WAITS = 5;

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

/** What the panel shows, in the order of its switch. */
export const PANEL_PARTS = ['needs', 'pulls', 'about'] as const;
export type PanelPart = (typeof PANEL_PARTS)[number];
const PART_WORDS: Record<PanelPart, string> = { needs: 'Needs you', pulls: 'Pull requests', about: 'About' };
const PART_PREFIX = 'work-part';

/** Everybody else that something waits on there. Two of them with the same first letters get faces that differ. */
const othersIn = (detail: FoundWorkstreamDetail | undefined) => [...new Set((detail?.waits ?? []).filter(({ on }) => on !== 'you').map(({ on }) => on))];

/** One thing that waits in a workstream and is no question, such as a review or a late task. What waits on the person stands in one line each. */
function WaitLine({ wait, beside, index, register, nowMs }: { wait: WorkstreamWait; beside?: readonly string[]; index: number; register: RegisterLine; nowMs: number }) {
  const Icon = WAIT_ICON[wait.kind];
  const mine = wait.on === 'you';
  return (
    <WorkLine
      data-work-wait={mine ? 'you' : 'them'}
      data-brief={mine ? '' : undefined}
      mark={mine ? <Icon className="size-3.5 text-[var(--ink-tertiary)]" strokeWidth={1.8} aria-hidden /> : <WorkFace name={wait.on} beside={beside} small />}
      title={wait.text}
      says={mine ? briefWaitWords(wait, nowMs) : waitLineWords(wait, nowMs)}
      saysTitle={fullMoment(wait.since)}
      bad={wait.kind === 'late'}
      out={{ label: wait.ref ?? '', href: safeHttpUrl(wait.url) ?? null }}
      index={index}
      register={register}
    />
  );
}

type NeedsProps = Pick<WorkPanelProps, 'row' | 'detail' | 'failed' | 'onRetry' | 'nowMs' | 'onOpenCard'>;

/** What needs the person there: the questions of its threads, then the reviews and the late and due tasks. */
function NeedsPart({ row, detail, failed, onRetry, nowMs, onOpenCard }: NeedsProps) {
  const ref = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(ref, { axis: 'y' });
  const { asks, askCards } = row;
  const mine = (detail?.waits ?? []).filter(({ on }) => on === 'you');
  return (
    <>
      <div ref={ref} {...hover.handlers} className="relative pt-2">
        <FluidHoverHighlight hover={hover} className="rounded-lg" />
        {asks > 0 && (
          <SideLine
            index={0}
            register={hover.registerItem}
            icon={Inbox}
            data-work-asks={String(asks)}
            text={`${counted(asks, 'question')} in Needs you`}
            meta={asks === 1 ? 'Answer it there' : 'Answer them there'}
            end={onOpenCard && askCards[0] ? ChevronRight : undefined}
            onPress={onOpenCard && askCards[0] ? () => onOpenCard(askCards[0]) : undefined}
          />
        )}
        <FirstFew of={mine} few={FEW_WAITS} className={MORE_IN_PANEL}>
          {(shown) => shown.map((wait, at) => <WaitLine key={`${wait.kind}:${wait.ref}:${at}`} wait={wait} index={at + 1} register={hover.registerItem} nowMs={nowMs} />)}
        </FirstFew>
        {!detail && !failed && (
          <div role="status" aria-label="Reading what waits" className="space-y-2 px-2 py-1.5">
            <SkeletonBone className="h-3 w-4/5" />
            <SkeletonBone className="h-3 w-1/2" />
          </div>
        )}
      </div>
      {failed && <PanelFailed onRetry={onRetry}>{detail ? 'This is from before. It could not be read again.' : 'What waits in it could not be read.'}</PanelFailed>}
    </>
  );
}

type AboutProps = Pick<WorkPanelProps, 'row' | 'context' | 'detail' | 'failed' | 'onRetry' | 'nowMs' | 'onPlaceMenu' | 'heldPlace' | 'drags' | 'page'>;

/** What it is about, where it stands, who it waits on, what comes next and where it lives. */
function AboutPart({ row, context, detail, failed, onRetry, nowMs, onPlaceMenu, heldPlace = null, drags = false, page = false }: AboutProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(listRef, { axis: 'y' });
  const [everyPlace, setEveryPlace] = useState(false);
  const { next, places, standing } = row;
  const theirs = (detail?.waits ?? []).filter(({ on }) => on !== 'you');
  const people = othersIn(detail);
  /** Its row has no arrow, because no task is open, and the finished ones still have to be found. */
  const onlyDone = row.counts.tasks === 0 && (detail?.tasks.length ?? 0) > 0;
  const status = statusLine(row, nowMs);
  const moved = movedWords(row.movedAt, nowMs);
  const few = placesInOrder(places, PLACES_EACH);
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
        {moved && status !== `${moved}.` && (
          <p title={fullMoment(row.movedAt)} className={cn('text-[11.5px] leading-[16px]', standing === 'needs_you' ? 'text-[var(--ink-secondary)]' : 'text-[var(--ink-tertiary)]')}>{moved}</p>
        )}
      </div>

      <div ref={listRef} {...hover.handlers} className="relative">
        <FluidHoverHighlight hover={hover} className="rounded-lg" />
        {theirs.length > 0 && (
          <SideSection title="You wait for" count={theirs.length}>
            <FirstFew of={theirs} few={FEW_WAITS} className={MORE_IN_PANEL}>
              {(shown) => shown.map((wait, at) => <WaitLine key={`${wait.kind}:${wait.ref}:${at}`} wait={wait} beside={people} index={index++} register={hover.registerItem} nowMs={nowMs} />)}
            </FirstFew>
          </SideSection>
        )}
        <SideSection title="Next step" empty={next ? null : 'No next step is written down.'}>
          {next && <SideLine index={index++} register={hover.registerItem} icon={ArrowRight} data-work-next="" text={next.text} href={safeHttpUrl(next.url)} />}
        </SideSection>
        {(page || onlyDone) && (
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
  /** Opens a question of its threads in Needs you. */
  onOpenCard?: (cardId: string) => void;
  /** Opens the menu of one repository or project, or without one the list of those to add. Left out where nothing can be changed. */
  onPlaceMenu?: (button: HTMLElement, placeId?: string) => void;
  /** The repository or project whose menu is open. */
  heldPlace?: string | null;
  /** Whether the mouse can take a repository or project to another workstream. */
  drags?: boolean;
  /** A page of its own on a phone: it has its own title, and the tasks stand in it, because no row unfolds there. */
  page?: boolean;
}

/** Everything about one workstream: what needs the person, its pull requests, and what it is about. */
export function WorkPanel({ title, part, onPart, onOpenCard, ...about }: WorkPanelProps) {
  const { row, detail, failed, onRetry, nowMs, page = false } = about;
  const tabSize = useTabSize();
  const needs = row.asks + (detail?.waits ?? []).filter(({ on }) => on === 'you').length;
  /** Something here needed the person, so the panel says when nothing is left. */
  const [needed, setNeeded] = useState(false);
  if (needs > 0 && !needed) setNeeded(true);
  const counts: Record<PanelPart, number> = { needs, pulls: row.counts.pullRequests, about: 0 };
  // Until it is read, the row knows whether something needs the person
  const there: Record<PanelPart, boolean> = { needs: needs > 0 || (!detail && row.standing === 'needs_you'), pulls: counts.pulls > 0, about: true };
  const parts = PANEL_PARTS.filter((one) => there[one]);
  const shown = part && there[part] ? part : there.needs ? 'needs' : 'about';
  const at = parts.indexOf(shown);
  return (
    <div data-work-panel={row.id} data-work-part={shown} className="flex min-h-0 flex-1 flex-col">
      {title && <div className="shrink-0 px-3 pt-3">{title}</div>}
      {parts.length > 1 && (
        <div className="shrink-0 overflow-x-auto border-b border-[var(--hairline)] px-3 pt-2 pb-2 [scrollbar-width:none] max-md:px-2.5 max-md:pt-1 max-md:pb-1">
          <Tabs size={tabSize} aria-label={`What to see of ${row.name}`} idPrefix={PART_PREFIX} selectedIndex={at} onSelect={(index) => onPart(parts[index] ?? 'about')}>
            {parts.map((one, index) => <TabsItem key={one} index={index} label={counts[one] > 0 ? `${PART_WORDS[one]} ${counts[one]}` : PART_WORDS[one]} data-work-part-tab={one} />)}
          </Tabs>
        </div>
      )}
      <div
        key={shown}
        role={parts.length > 1 ? 'tabpanel' : undefined}
        id={`${PART_PREFIX}-panel-${at}`}
        aria-labelledby={parts.length > 1 ? `${PART_PREFIX}-tab-${at}` : undefined}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-[max(32px,env(safe-area-inset-bottom))] max-md:px-2.5"
      >
        {shown === 'needs' && <NeedsPart row={row} detail={detail} failed={failed} onRetry={onRetry} nowMs={nowMs} onOpenCard={onOpenCard} />}
        {shown === 'pulls' && <WorkPulls detail={detail} count={counts.pulls} failed={failed} onRetry={onRetry} nowMs={nowMs} beside={othersIn(detail)} />}
        {shown === 'about' && (
          <>
            {needed && !there.needs && (
              <p role="status" data-work-none-left className="flex items-center gap-2 px-2 pt-3 pb-1 text-[13px] leading-[18px] text-[var(--ink-secondary)]">
                <Check className="size-3.5 shrink-0 text-[var(--ok)]" strokeWidth={2.2} aria-hidden />
                Nothing waits on you here.
              </p>
            )}
            <AboutPart {...about} page={page} />
          </>
        )}
      </div>
    </div>
  );
}
