import { ArrowRight, CalendarClock, Check } from 'lucide-react';
import { whenCut } from '@/lib/cut-text';
import type { NextLine } from '@/lib/workstreams-need';
import { StandingMark } from './WorkMarks';
import type { Chosen } from './useWorkDetails';

/** One line over the list: when the person is needed next in everything that it shows, where, and for what. A press opens that. */
export function NextUp({ next: { tone, lead, when, of, what }, onPress }: { next: NextLine; onPress: (one: Chosen) => void }) {
  const Calm = tone === 'later' ? CalendarClock : Check;
  const words = (
    <>
      <span className="work-nextup-mark">
        {tone === 'overdue' || tone === 'due' ? <StandingMark standing="needs_you" /> : <Calm className="size-[15px]" strokeWidth={tone === 'later' ? 1.8 : 2.2} aria-hidden />}
      </span>
      <span className="work-nextup-words" {...whenCut(of ? `${of.name}: ${what}` : lead)}>
        {lead}{of && <> <span className="work-nextup-when">{when}</span>, <span className="work-nextup-of">{of.name}</span>{what && `: ${what}`}</>}
      </span>
    </>
  );
  if (!of) return <p className="work-nextup" data-work-nextup={tone}>{words}</p>;
  return (
    <button type="button" className="work-nextup" data-work-nextup={tone} onClick={() => onPress(of)}>
      {words}
      <ArrowRight className="size-[14px] shrink-0" strokeWidth={2} aria-hidden />
    </button>
  );
}
