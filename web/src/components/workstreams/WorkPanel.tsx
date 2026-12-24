import { useRef, useState } from 'react';
import { AlarmClock, ArrowRight, CalendarClock, ChevronRight, GitPullRequest, Inbox, MessageSquare, RefreshCw, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/comms/controls';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { SkeletonBone } from '@/components/LoadingSkeleton';
import { SideLine, SideSection } from '@/components/side-panel';
import { useFluidHover } from '@/hooks/use-fluid-hover';
import { safeHttpUrl } from '@/lib/api';
import { fullMoment } from '@/lib/comms-words';
import type { FoundWorkstream, FoundWorkstreamDetail, WorkstreamWait } from '@/lib/types';
import { cn } from '@/lib/utils';
import { placesInOrder } from '@/lib/workstreams-list';
import { PLACE_TOOLS, counted, movedWords, partWords, statusLine, waitWords } from '@/lib/workstreams-words';
import { FirstFew, WorkItems } from './WorkItems';
import { PlaceMark, WorkFace } from './WorkMarks';

export const WAIT_ICON: Record<WorkstreamWait['kind'], LucideIcon> = { review: GitPullRequest, late: AlarmClock, due: CalendarClock, answer: MessageSquare };
/** How many places of one kind show before the rest has to be asked for. */
const PLACES_EACH = 3;
const FEW_WAITS = 5;
/** Puts the words of a button under those of the lines above it. */
export const MORE_IN_PANEL = '-ml-1 max-md:-ml-2 pointer-coarse:-ml-2';

/** The name of what the panel is about, and what that belongs to. A page on a phone has its own. */
export function PanelTitle({ name, under }: { name: string; under: string }) {
  return (
    <div className="px-2">
      <h2 className="text-[15px] leading-[22px] break-words text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>{name}</h2>
      <p className="truncate text-[12px] leading-[18px] text-[var(--ink-tertiary)]">{under}</p>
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
  groupName: string;
  /** Null until it is read. What the list knows shows at once. */
  detail: FoundWorkstreamDetail | undefined;
  failed: boolean;
  onRetry: () => void;
  nowMs: number;
  /** Opens a question of its threads in Needs you. */
  onOpenCard?: (cardId: string) => void;
  /** A page of its own on a phone: it has its own title, and the tasks stand in it, because no row unfolds there. */
  page?: boolean;
}

/** Everything about one workstream: where it stands, what waits on whom, what comes next and where it lives. */
export function WorkPanel({ row, groupName, detail, failed, onRetry, nowMs, onOpenCard, page = false }: WorkPanelProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(listRef, { axis: 'y' });
  const [everyPlace, setEveryPlace] = useState(false);
  const { asks, askCards, next, places, standing, waitsOn } = row;
  const waits = detail?.waits ?? [];
  const mine = waits.filter(({ on }) => on === 'you');
  const theirs = waits.filter(({ on }) => on !== 'you');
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
        lead={one.on === 'you' ? undefined : <WorkFace name={one.on} beside={waitsOn} small />}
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
      {!page && <PanelTitle name={row.name} under={groupName} />}
      {row.about && <p className="px-2 pt-1.5 text-[13px] leading-[19px] text-[var(--ink-secondary)] max-md:text-[14px] max-md:leading-[20px]">{row.about}</p>}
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
              <SideLine
                key={place.id}
                index={index++}
                register={hover.registerItem}
                lead={<PlaceMark kind={place.kind} />}
                clamp={false}
                data-work-place={place.kind}
                text={<span className="block truncate" title={`${PLACE_TOOLS[place.kind]}: ${place.name}`}>{place.name}</span>}
                meta={partWords(place)}
                href={safeHttpUrl(place.url)}
              />
            ))}
            {!everyPlace && few.length < places.length && (
              <Button type="button" variant="ghost" data-show-all={places.length} className={MORE_IN_PANEL} onClick={() => setEveryPlace(true)}>{`Show all ${places.length}`}</Button>
            )}
          </SideSection>
        )}
      </div>
      {failed && (detail || !page) && <PanelFailed onRetry={onRetry}>{detail ? 'This is from before. It could not be read again.' : 'What waits in it could not be read.'}</PanelFailed>}
    </div>
  );
}
