import { useRef, useState, type ReactNode } from 'react';
import { AlarmClock, ArrowRight, CalendarClock, ChevronDown, ChevronRight, Ellipsis, GitPullRequest, Inbox, MessageSquare, Plus, RefreshCw, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/comms/controls';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { SkeletonBone } from '@/components/LoadingSkeleton';
import { SideLine, SideSection } from '@/components/side-panel';
import { useFluidHover } from '@/hooks/use-fluid-hover';
import { safeHttpUrl } from '@/lib/api';
import { fullMoment } from '@/lib/comms-words';
import type { FoundWorkstream, FoundWorkstreamDetail, WorkstreamWait } from '@/lib/types';
import { cn } from '@/lib/utils';
import { placeName } from '@/lib/workstreams-changes';
import { placesInOrder } from '@/lib/workstreams-list';
import { PLACE_TOOLS, counted, movedWords, partWords, statusLine, waitWords } from '@/lib/workstreams-words';
import { NameField, type NameFieldProps } from './NameField';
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

/** Everything about one workstream: where it stands, what waits on whom, what comes next and where it lives. */
export function WorkPanel({
  row, title, context, detail, failed, onRetry, nowMs, onOpenCard, onPlaceMenu, heldPlace = null, drags = false, page = false,
}: WorkPanelProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(listRef, { axis: 'y' });
  const [everyPlace, setEveryPlace] = useState(false);
  const { asks, askCards, next, places, standing } = row;
  const waits = detail?.waits ?? [];
  const mine = waits.filter(({ on }) => on === 'you');
  const theirs = waits.filter(({ on }) => on !== 'you');
  const others = theirs.map(({ on }) => on);
  const own = mine.length + asks;
  const status = statusLine(row, nowMs);
  const moved = movedWords(row.movedAt, nowMs);
  const few = placesInOrder(places, PLACES_EACH);
  const reading = !detail && !failed;
  let index = 0;
  const wait = (one: WorkstreamWait, at: number) => {
    const { title, meta, late } = waitWords(one, nowMs);
    return (
      <SideLine
        key={`${one.kind}:${one.ref}:${at}`}
        index={index++}
        register={hover.registerItem}
        icon={WAIT_ICON[one.kind]}
        lead={one.on === 'you' ? undefined : <WorkFace name={one.on} beside={others} small />}
        data-work-wait={one.on === 'you' ? 'you' : 'them'}
        text={title}
        meta={meta}
        metaTitle={fullMoment(one.since)}
        late={late}
        href={safeHttpUrl(one.url)}
      />
    );
  };

  return (
    <div data-work-panel={row.id}>
      {title}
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
        {(own > 0 || reading || standing !== 'needs_you') && (
          <SideSection title="Waits on you" count={own} empty={own === 0 && detail ? 'Nothing waits on you.' : null}>
            {asks > 0 && (
              <SideLine
                index={index++}
                register={hover.registerItem}
                icon={Inbox}
                data-work-asks={String(asks)}
                text={`${counted(asks, 'question')} in Needs you`}
                meta={asks === 1 ? 'Answer it there' : 'Answer them there'}
                end={onOpenCard && askCards[0] ? ChevronRight : undefined}
                onPress={onOpenCard && askCards[0] ? () => onOpenCard(askCards[0]) : undefined}
              />
            )}
            <FirstFew of={mine} few={FEW_WAITS} className={MORE_IN_PANEL}>{(shown) => shown.map(wait)}</FirstFew>
            {reading && (
              <div role="status" aria-label="Reading what waits" className="space-y-2 px-2 py-1.5">
                <SkeletonBone className="h-3 w-4/5" />
                <SkeletonBone className="h-3 w-1/2" />
              </div>
            )}
          </SideSection>
        )}
        {theirs.length > 0 && (
          <SideSection title="You wait for" count={theirs.length}>
            <FirstFew of={theirs} few={FEW_WAITS} className={MORE_IN_PANEL}>{(shown) => shown.map(wait)}</FirstFew>
          </SideSection>
        )}
        <SideSection title="Next step" empty={next ? null : 'No next step is written down.'}>
          {next && <SideLine index={index++} register={hover.registerItem} icon={ArrowRight} data-work-next="" text={next.text} href={safeHttpUrl(next.url)} />}
        </SideSection>
        {page && (
          <div className="px-2 pt-2.5 [container-type:inline-size]">
            <WorkItems inside={detail} counts={row.counts} failed={failed} onRetry={onRetry} nowMs={nowMs} />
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
    </div>
  );
}
