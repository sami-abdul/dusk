import { ArrowRight, CalendarClock, Check } from 'lucide-react';
import { whenCut } from '@/lib/cut-text';
import type { WorkstreamNeed } from '@/lib/types';
import type { NextLine } from '@/lib/workstreams-need';
import { StandingMark } from './WorkMarks';
import type { Chosen } from './useWorkDetails';

export interface NextUpProps {
  line: NextLine;
  /** To what is overdue, which has a heading of its own. */
  onOverdue: () => void;
  onNext: (of: Chosen, need: WorkstreamNeed) => void;
}

/**
 * One line over the list with the two things that the person wants to know there: how much of it is overdue, and when they
 * are needed next from now on, where and for what. Each opens on its own.
 */
export function NextUp({ line: { overdue, tone, lead, next }, onOverdue, onNext }: NextUpProps) {
  const Calm = tone === 'none' ? Check : CalendarClock;
  const words = (
    <>
      <span className="work-nextup-mark">
        {tone === 'due' ? <StandingMark standing="needs_you" /> : <Calm className="size-[15px]" strokeWidth={tone === 'none' ? 2.2 : 1.8} aria-hidden />}
      </span>
      <span className="work-nextup-words" {...whenCut(next ? `${next.of.name}: ${next.what}` : lead)}>
        {lead}{next && <> <span className="work-nextup-when">{next.when}</span>, <span className="work-nextup-of">{next.of.name}</span>{next.what && `: ${next.what}`}</>}
      </span>
    </>
  );
  const go = <ArrowRight className="size-[14px] shrink-0" strokeWidth={2} aria-hidden />;
  return (
    <div className="work-nextup" data-work-nextup={tone}>
      {overdue > 0 && <button type="button" className="work-nextup-late" data-work-overdue={overdue} onClick={onOverdue}>{overdue} overdue{go}</button>}
      {next
        ? <button type="button" className="work-nextup-next" onClick={() => onNext(next.of, next.need)}>{words}{go}</button>
        : <p className="work-nextup-next">{words}</p>}
    </div>
  );
}
