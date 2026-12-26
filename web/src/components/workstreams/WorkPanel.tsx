import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { AlarmClock, ArrowRight, CalendarClock, Check, ChevronDown, Ellipsis, GitPullRequest, MessageSquare, Plus, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/comms/controls';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { SkeletonBone } from '@/components/LoadingSkeleton';
import { SideLine, SideSection, type RegisterLine } from '@/components/side-panel';
import { useFluidHover } from '@/hooks/use-fluid-hover';
import { safeHttpUrl } from '@/lib/api';
import { capital, fullMoment, whenWords } from '@/lib/comms-words';
import { finishedCardId } from '@/lib/finished-card';
import { useOpenInT3 } from '@/lib/open-in-t3';
import type { FinishedWork, FoundWorkstream, FoundWorkstreamDetail, InboxCard, WorkstreamNeed, WorkstreamWait } from '@/lib/types';
import { cn } from '@/lib/utils';
import { heldSince, noBarWords, progressWords } from '@/lib/workstreams-builds';
import { placeName } from '@/lib/workstreams-changes';
import { needsAlone, needsIn, partShown, partsOf, placesInOrder, pullLines, type PanelPart } from '@/lib/workstreams-list';
import { inTheirOrder, needWords, whatOf } from '@/lib/workstreams-need';
import { PLACE_TOOLS, briefWaitWords, movedWords, partWords, statusLine, waitLineWords } from '@/lib/workstreams-words';
import { needsBeside } from './asks';
import { NameField, type NameFieldProps } from './NameField';
import { MORE_IN_PANEL, PanelFailed } from './PanelFailed';
import { NoneLeft, PanelParts, useNeeded } from './PanelParts';
import { WorkAsks, type AsksFromApp, type WorkAsksProps } from './WorkAsks';
import { WorkBar } from './WorkBar';
import { WorkDone } from './WorkDone';
import { WorkDoneFoot } from './WorkDoneFoot';
import { WorkLine } from './WorkLine';
import { MessageHistory, WorkLog } from './WorkMessages';
import { WorkPulls, type WorkPullsProps } from './WorkPulls';
import { FirstFew, WorkItems } from './WorkItems';
import type { MenuPage } from './WorkMenu';
import { PlaceMark, WorkFace } from './WorkMarks';
import { DotsButton } from './WorkRow';
import { showLine } from './show-line';

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

const WAIT_ICON: Record<WorkstreamWait['kind'], LucideIcon> = { review: GitPullRequest, late: AlarmClock, due: CalendarClock, answer: MessageSquare };
/** How many places of one kind show before the rest has to be asked for. */
const PLACES_EACH = 3;
const FEW_WAITS = 5;
const FEW_BEFORE = 3;
/** A second press within this time was meant for the piece that stood there before. */
const TWICE_MS = 700;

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
    <div data-work-about className={cn('flex min-w-0 items-start gap-1', page ? 'flex-1 items-center' : 'pl-2', closes && 'pr-8 pointer-coarse:pr-12')}>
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
            className={cn(
              group,
              'relative flex max-w-full cursor-pointer items-center gap-0.5 rounded-[5px] text-[var(--ink-tertiary)] outline-none after:absolute after:-inset-x-1.5 after:-inset-y-1 hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand)]',
              // For a finger the name above it belongs to it, unless that is a field right now
              !renaming && 'pointer-coarse:after:-top-5 pointer-coarse:after:-bottom-[7px]'
            )}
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

/** Everybody else that something waits on there. Two of them with the same first letters get faces that differ. */
const othersIn = (detail: FoundWorkstreamDetail | undefined) => [...new Set((detail?.waits ?? []).filter(({ on }) => on !== 'you').map(({ on }) => on))];

/** One thing that waits in a workstream and is no question, such as a review or a late task. What waits on the person stands in one line each. */
function WaitLine({ wait, held, beside, asked = false, index, register, nowMs }: {
  wait: WorkstreamWait;
  /** Since when a change waits for the person, where that is known. */
  held?: string | null;
  beside?: readonly string[];
  /** The person came here for this one. */
  asked?: boolean;
  index: number; register: RegisterLine; nowMs: number;
}) {
  const Icon = WAIT_ICON[wait.kind];
  const mine = wait.on === 'you';
  return (
    <WorkLine
      data-work-wait={mine ? 'you' : 'them'}
      data-brief={mine ? '' : undefined}
      data-work-asked={asked ? '' : undefined}
      mark={mine ? <Icon className="size-3.5 text-[var(--ink-tertiary)]" strokeWidth={1.8} aria-hidden /> : <WorkFace name={wait.on} beside={beside} small />}
      title={wait.text}
      says={mine ? briefWaitWords(wait, nowMs, held) : waitLineWords(wait, nowMs)}
      bad={wait.kind === 'late'}
      out={{ label: wait.ref ?? '', href: safeHttpUrl(wait.url) ?? null }}
      index={index}
      register={register}
    />
  );
}

/** What the person is needed for next, where no question, review or task there says it: a day that an agent named, or a question that they put off. */
function NeedLine({ need, asked, onOpen, index, register, nowMs }: {
  need: WorkstreamNeed;
  /** The person asked for this one. */
  asked: boolean;
  /** Shows the question that they put off right here. */
  onOpen?: () => void;
  index: number; register: RegisterLine; nowMs: number;
}) {
  const openInT3 = useOpenInT3();
  const { tone, when } = needWords(need, nowMs);
  return (
    <WorkLine
      data-work-wait="you"
      data-work-asked={asked ? '' : undefined}
      mark={<CalendarClock className="size-3.5 text-[var(--ink-tertiary)]" strokeWidth={1.8} aria-hidden />}
      title={whatOf(need)}
      says={when}
      bad={tone === 'overdue'}
      out={{ label: '', href: safeHttpUrl(need.url) ?? openInT3(need.url).link?.href ?? null }}
      onOpen={onOpen}
      index={index}
      register={register}
    />
  );
}

export interface NeedsPartProps extends Pick<WorkAsksProps, 'of' | 'cards' | 'nameOf' | 'onLeave' | 'nowMs'> {
  /** What a card takes from the app. Null where none can be answered. */
  asks: AsksFromApp | null;
  /** Undefined until it is read. */
  detail: Pick<FoundWorkstreamDetail, 'waits'> & Partial<Pick<FoundWorkstreamDetail, 'builds'>> | undefined;
  /** What the person is needed for next and no question here says, such as one that they put off. */
  beside: readonly WorkstreamNeed[];
  /** The review or the task that the person asked for, marked among the others. */
  needed?: string | null;
  /** With which of their presses. Each one brings it into sight. */
  press?: number;
  /** Shows a question that the person put off. */
  onPutOff?: (need: WorkstreamNeed) => void;
  failed: boolean;
  onRetry: () => void;
}

/** What needs the person there: the questions, answered right here as in Needs you, and the reviews and the late and due tasks. */
export function NeedsPart({ asks, detail, beside, needed = null, press = 0, onPutOff, failed, onRetry, ...questions }: NeedsPartProps) {
  const { cards, nowMs } = questions;
  const ref = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(ref, { axis: 'y' });
  const isAsked = ({ about }: Pick<WorkstreamWait, 'about'>) => needed !== null && about === needed;
  // Of two for the same day the one that they came for goes first, and then the one that the row names
  const place = (wait: WorkstreamWait) => (isAsked(wait) ? 0 : wait.about !== null && wait.about === beside[0]?.about ? 1 : 2);
  const mine = (detail?.waits ?? []).filter(({ on }) => on === 'you').sort((a, b) => place(a) - place(b));
  const all = inTheirOrder(needsAlone(beside, detail), mine, nowMs);
  const asked = all.findIndex(({ need, wait }) => isAsked(need ?? wait));
  /** It stays as long as it got for that one, also once that is dealt with. */
  const few = useRef(FEW_WAITS);
  few.current = Math.max(few.current, asked + 1);
  /** The press whose line was brought into sight. From then on the list stays where the person leaves it. */
  const brought = useRef<string | null>(null);
  const wish = needed && `${press}:${needed}`;
  useIsoLayoutEffect(() => {
    if (wish && asked < 0) return;
    const isNew = brought.current !== wish;
    brought.current = wish;
    const line = isNew && ref.current?.querySelector('[data-work-asked]');
    const list = line && line.closest('[data-work-ask-list], [data-work-scroll]');
    if (line && list) showLine(list, line);
  }, [asked, wish]);
  const rest = (all.length > 0 || failed) && (
    <>
      <div ref={ref} {...hover.handlers} className="relative">
        <FluidHoverHighlight hover={hover} className="rounded-lg" />
        <FirstFew of={all} few={few.current} className={MORE_IN_PANEL}>
          {(shown) => shown.map(({ need, wait }, at) => (need
            ? <NeedLine key={`need:${need.about ?? need.card}:${at}`} need={need} asked={at === asked} onOpen={asks && need.card && onPutOff ? () => onPutOff(need) : undefined} index={at} register={hover.registerItem} nowMs={nowMs} />
            : <WaitLine key={`${wait.kind}:${wait.ref}:${at}`} wait={wait} held={heldSince(detail?.builds ?? [], wait.url)} asked={at === asked} index={at} register={hover.registerItem} nowMs={nowMs} />
          ))}
        </FirstFew>
      </div>
      {failed && <PanelFailed onRetry={onRetry}>{detail ? 'This is from before. It could not be read again.' : 'What waits in it could not be read.'}</PanelFailed>}
    </>
  );
  if (asks && cards.length > 0) return <WorkAsks {...asks} {...questions}>{rest}</WorkAsks>;
  return (
    <div className="pt-2">
      {rest}
      {!detail && !failed && (
        <div role="status" aria-label="Reading what waits" className="space-y-2 px-2 py-1.5">
          <SkeletonBone className="h-3 w-4/5" />
          <SkeletonBone className="h-3 w-1/2" />
        </div>
      )}
    </div>
  );
}

type AboutProps = Pick<WorkPanelProps, 'row' | 'context' | 'detail' | 'failed' | 'onRetry' | 'nowMs' | 'onPlaceMenu' | 'heldPlace' | 'drags' | 'page'>;

/** What it is about, where it stands and how far it is, who it waits on, what comes next and where it lives. */
function AboutPart({ row, context, detail, failed, onRetry, nowMs, onPlaceMenu, heldPlace = null, drags = false, page = false }: AboutProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(listRef, { axis: 'y' });
  const [everyPlace, setEveryPlace] = useState(false);
  const { next, places, standing } = row;
  const openInT3 = useOpenInT3();
  const theirs = (detail?.waits ?? []).filter(({ on }) => on !== 'you');
  const people = othersIn(detail);
  const before = detail?.finishedBefore ?? [];
  /** Its row has no arrow, because no task is open, and the finished ones still have to be found. */
  const onlyDone = row.counts.tasks === 0 && (detail?.tasks.length ?? 0) > 0;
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
        {moved && status !== `${moved}.` && <p title={fullMoment(row.movedAt)} className={cn('text-[11.5px] leading-[16px]', quietInk)}>{moved}</p>}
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
        {before.length > 0 && (
          <SideSection title="Finished before" count={before.length}>
            <FirstFew of={before} few={FEW_BEFORE} className={MORE_IN_PANEL}>
              {(shown) => shown.map(({ id, what, at, url, link }) => (
                <SideLine key={id} index={index++} register={hover.registerItem} icon={Check} data-work-before={id} text={what} meta={capital(whenWords(at, nowMs))} metaTitle={fullMoment(at)} href={safeHttpUrl(url) ?? openInT3(link).link?.href} />
              ))}
            </FirstFew>
          </SideSection>
        )}
        {(page || onlyDone) && (
          <div className="px-2 pt-2.5 [container-type:inline-size]">
            <WorkItems titled inside={detail} counts={row.counts} failed={failed} onRetry={onRetry} nowMs={nowMs} />
          </div>
        )}
        <MessageHistory />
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
  onMoveBuild?: WorkPullsProps['onMoveBuild'];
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
  /** The part that was asked for. Without one it begins with what needs the person, and never with a part that is empty. */
  part: PanelPart | null;
  onPart: (part: PanelPart) => void;
  /** The questions of its threads that wait on the person. */
  cards?: readonly InboxCard[];
  /** The review or the task that the person asked for with "Needs you" in the row. */
  needed?: NeedsPartProps['needed'];
  press?: NeedsPartProps['press'];
  /** Shows the question that the person put off among the ones that wait. */
  onPutOff?: NeedsPartProps['onPutOff'];
  /** What a card takes from the app. Null where none can be answered. */
  asks?: AsksFromApp | null;
  /** The last question or finished piece was dealt with, and the person was in it. */
  onLeave?: () => void;
  /** What an agent finished looks good, so it leaves the list. */
  onGood?: (piece: FinishedWork) => void;
  /** Words about something finished whose box is gone. They wait where that was. */
  left?: ReactNode;
  /** Opens the menu of one repository or project, or without one the list of those to add. Left out where nothing can be changed. */
  onPlaceMenu?: (button: HTMLElement, placeId?: string) => void;
  /** The repository or project whose menu is open. */
  heldPlace?: string | null;
  /** Whether the mouse can take a repository or project to another workstream. */
  drags?: boolean;
  /** A page of its own on a phone: it has its own title, and the tasks stand in it, because no row unfolds there. */
  page?: boolean;
}

const NO_CARDS: readonly InboxCard[] = [];

/** Everything about one workstream: what needs the person, its pull requests, and what it is about. */
export function WorkPanel({ title, part, onPart, cards = NO_CARDS, needed: askedFor, press, onPutOff, asks = null, onLeave, onGood, left, ...about }: WorkPanelProps) {
  const { row, detail, failed, onRetry, nowMs, page = false } = about;
  // From the cards that the app holds, so one that was answered is gone at once
  const own = { ...row, asks: cards.length, beside: needsBeside(row, cards, asks?.snapshot.cards ?? NO_CARDS) };
  const needs = needsIn(own, detail);
  const needed = useNeeded(needs + row.finished.length);
  const pulls = row.counts.pullRequests;
  const parts = partsOf(own, detail);
  const shown = partShown(parts, part);
  /** The thread whose finished piece is open, at first the newest. A newer one of another thread waits under it, because the person may be writing about this one. */
  const [picked, setPicked] = useState<string | null>(null);
  const piece = shown === 'done' ? row.finished.find(({ threadId }) => threadId === picked) ?? row.finished[0] : undefined;
  if (piece && piece.threadId !== picked) setPicked(piece.threadId);
  const heading = useRef<HTMLHeadingElement>(null);
  /** Since when it stands there in place of another one. */
  const stands = useRef({ id: piece?.id, since: -Infinity });
  if (piece && stands.current.id !== piece.id) stands.current = { id: piece.id, since: stands.current.id ? performance.now() : -Infinity };
  return (
    <WorkLog key={row.id} workstream={row.id} nowMs={nowMs} onOpen={asks?.onOpenComms}>
    <PanelParts
      of={row}
      title={title}
      parts={parts}
      counts={{ needs, done: row.finished.length, pulls }}
      pullsLabel={detail?.modules.length ? 'Modules' : !pulls && (row.counts.tasks || row.progress?.all) ? 'Tasks' : undefined}
      shown={shown}
      onPart={onPart}
      fills={shown === 'needs' && cards.length > 0}
      // A question or a finished piece that comes in takes nothing away from somebody who is at work in the other one
      onEnter={(shown === 'needs' || shown === 'done') && part !== shown ? () => onPart(shown) : undefined}
      foot={(
        <>
          {left && <div className={cn('grid max-h-[45%] shrink-0 gap-1.5 overflow-y-auto border-t border-[var(--hairline)] px-3 pt-2.5', piece && asks ? 'pb-2.5' : 'pb-[max(12px,env(safe-area-inset-bottom))]')}>{left}</div>}
          {piece && asks && (
            <WorkDoneFoot
              key={finishedCardId(piece)}
              {...asks}
              piece={piece}
              groupId={row.groupId}
              onGood={() => {
                if (performance.now() - stands.current.since > TWICE_MS) onGood?.(piece);
              }}
              onLeave={onLeave}
              // On to the next one, or back to the line
              onGone={() => (heading.current ? heading.current.focus({ preventScroll: true }) : onLeave?.())}
            />
          )}
        </>
      )}
    >
      {needed && !parts.includes('needs') && !parts.includes('done') && part !== 'pulls' && part !== 'about' && <NoneLeft />}
      {shown === 'needs' && <NeedsPart of={row.id} cards={cards} asks={asks} onLeave={onLeave} detail={detail} beside={own.beside} needed={askedFor} press={press} onPutOff={onPutOff} failed={failed} onRetry={onRetry} nowMs={nowMs} />}
      {piece && (
        <WorkDone
          row={row}
          detail={detail}
          failed={failed}
          onRetry={onRetry}
          nowMs={nowMs}
          piece={piece}
          onPiece={({ threadId }) => {
            // The line that was pressed is gone, so the focus goes on to what it opened
            flushSync(() => setPicked(threadId));
            heading.current?.focus({ preventScroll: true });
          }}
          heading={heading}
        />
      )}
      {shown === 'pulls' && <WorkPulls onMoveBuild={about.onMoveBuild} detail={detail} count={pullLines(row)} failed={failed} onRetry={onRetry} nowMs={nowMs} beside={othersIn(detail)} />}
      {shown === 'about' && <AboutPart {...about} page={page} />}
    </PanelParts>
    </WorkLog>
  );
}
