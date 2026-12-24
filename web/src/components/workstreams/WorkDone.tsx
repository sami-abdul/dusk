import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, Check } from 'lucide-react';
import { Button } from '@/components/comms/controls';
import { SkeletonBone } from '@/components/LoadingSkeleton';
import { MarkdownText } from '@/components/MarkdownText';
import { safeHttpUrl } from '@/lib/api';
import { fullMoment, shortAge, whenWords } from '@/lib/comms-words';
import { whenCut } from '@/lib/cut-text';
import { useOpenInT3 } from '@/lib/open-in-t3';
import type { FinishedReport, FinishedWork, FoundWorkstream, FoundWorkstreamDetail } from '@/lib/types';
import { cn } from '@/lib/utils';
import { lookWords } from '@/lib/workstreams-words';
import { PanelFailed } from './PanelFailed';
import { DoneMark } from './WorkMarks';

const tab = { target: '_blank', rel: 'noopener noreferrer' } as const;
/** The least of a report that shows, in pixels, how much longer than its room it may be before the rest is folded away, and what stands under it. */
const REPORT_LEAST = 184;
const REPORT_SPARE = 56;
const UNDER_REPORT = 64;

/** What the agent wrote at the end. Of a long one as much shows as the panel has room for, because what is done stands above it already. */
function Report({ text }: { text: string }) {
  const box = useRef<HTMLDivElement>(null);
  const inside = useRef<HTMLDivElement>(null);
  /** The room of a long one. Null for one that shows as a whole. */
  const [room, setRoom] = useState<number | null>(null);
  const [whole, setWhole] = useState(false);
  useEffect(() => {
    const [clip, words] = [box.current, inside.current];
    const scroller = clip?.closest<HTMLElement>('[data-work-scroll]');
    if (!clip || !words || !scroller || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(() => {
      const above = clip.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      const free = Math.max(REPORT_LEAST, Math.floor(scroller.clientHeight - above - UNDER_REPORT));
      setRoom(words.offsetHeight > free + REPORT_SPARE ? free : null);
    });
    watch.observe(words);
    watch.observe(scroller);
    return () => watch.disconnect();
  }, [text]);
  const folded = room !== null && !whole;
  return (
    <section data-work-report={folded ? 'folded' : 'whole'} className="px-1 pt-4">
      <h3 className="pb-1.5 text-[12px] leading-[17px] text-[var(--ink-tertiary)]">What the agent wrote</h3>
      {/* A link further down shows the rest once the keyboard gets there */}
      {/* The dots of a list hang out to the left of it, so the edge that cuts stands a little further out */}
      <div ref={box} className={cn('-mx-1 px-1', folded && 'overflow-hidden [mask-image:linear-gradient(to_bottom,black_calc(100%-72px),transparent)]')} style={{ maxHeight: folded ? room : undefined }} onFocusCapture={() => setWhole(true)}>
        <div ref={inside}><MarkdownText compact content={text} /></div>
      </div>
      {room !== null && (
        <Button type="button" variant="ghost" aria-expanded={whole} className="mt-1 -ml-3" onClick={() => setWhole(!whole)}>{whole ? 'Show less' : 'Show all of it'}</Button>
      )}
    </section>
  );
}

export interface WorkDoneProps {
  row: FoundWorkstream;
  detail: FoundWorkstreamDetail | undefined;
  failed: boolean;
  onRetry: () => void;
  nowMs: number;
  /** The one of them that is open. */
  piece: FinishedWork;
  onPiece: (id: string) => void;
}

/** What an agent has finished there: what it is, how to look at it, and what the agent wrote. The others wait under it. */
export function WorkDone({ row, detail, failed, onRetry, nowMs, piece, onPiece }: WorkDoneProps) {
  const read: FinishedReport | undefined = detail?.finished.find(({ id }) => id === piece.id);
  const url = safeHttpUrl(piece.url);
  const { link: thread } = useOpenInT3()(piece.link);
  const others = row.finished.filter(({ id }) => id !== piece.id);
  return (
    <>
      <section data-work-finished={piece.id} className="mt-2.5 rounded-xl bg-[var(--done-soft)] p-3 shadow-[inset_0_0_0_1px_var(--done-edge)]">
        <div className="flex items-start gap-2.5">
          <span className="mt-px"><DoneMark size={18} /></span>
          <div className="min-w-0 flex-1">
            <h3 className="text-[14px] leading-[20px] text-[var(--ink)] max-md:text-[15px]" style={{ fontVariationSettings: '"wght" 600' }}>{piece.what}</h3>
            <p title={fullMoment(piece.at)} className="mt-0.5 text-[12px] leading-[17px] text-[var(--ink-secondary)]">
              Done {whenWords(piece.at, nowMs)} in {thread ? <a data-work-thread className="work-thread" title={`Open “${piece.thread}” in T3`} {...thread}>{piece.thread}</a> : `“${piece.thread}”`}
            </p>
            {piece.look && <p className="mt-2 text-[13px] leading-[19px] text-[var(--ink)] max-md:text-[14px] max-md:leading-[20px]">{piece.look}</p>}
            {url && (
              <Button asChild variant="secondary" trailingIcon={ArrowUpRight} className="mt-2.5 max-w-full">
                <a data-work-look="" href={url} {...tab}>{lookWords(url)}</a>
              </Button>
            )}
          </div>
        </div>
      </section>
      {others.length > 0 && (
        <section className="pt-2">
          <h3 className="sr-only">Also done</h3>
          {others.map((one) => (
            <button key={one.id} type="button" className="work-also" onClick={() => onPiece(one.id)}>
              <DoneMark size={14} />
              <span className="min-w-0 flex-1 truncate" {...whenCut(one.what)}>{one.what}</span>
              <time className="work-when" dateTime={one.at} title={fullMoment(one.at)}>{shortAge(one.at, nowMs)}</time>
            </button>
          ))}
        </section>
      )}
      {read ? read.report && <Report key={read.id} text={read.report} /> : !failed && (
        <div role="status" aria-label="Reading what the agent wrote" className="space-y-2.5 px-1 pt-5">
          <SkeletonBone className="h-3 w-11/12" />
          <SkeletonBone className="h-3 w-4/5" />
          <SkeletonBone className="h-3 w-2/3" />
        </div>
      )}
      {failed && !read && <PanelFailed onRetry={onRetry}>What the agent wrote could not be read.</PanelFailed>}
    </>
  );
}

export interface WorkDoneFootProps {
  /** It was looked at, and nothing has to change. */
  onGood: () => void;
  busy?: boolean;
  /** The field that writes to the agent. */
  children: ReactNode;
}

/** The two ways on from what is finished. They stay in sight while the report scrolls above them. */
export function WorkDoneFoot({ onGood, busy = false, children }: WorkDoneFootProps) {
  return (
    <div data-work-done-foot className="shrink-0 border-t border-[var(--hairline)] px-3 pt-2.5 pb-[max(12px,env(safe-area-inset-bottom))]">
      <div className="mb-2.5 flex items-center gap-2.5">
        <Button type="button" variant="primary" size="default" leadingIcon={Check} loading={busy} disabled={busy} data-work-good className="work-good" onClick={onGood}>Looks good</Button>
        <p className="min-w-0 text-[12px] leading-[16px] text-[var(--ink-tertiary)]">Takes it off the list. Nothing is sent.</p>
      </div>
      {children}
    </div>
  );
}
