import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import type { FlowPointState } from '@dusk/shared';
import {
  LEGEND_WORDS, STATE_WORDS, forWords, hasGivenUp, inNumbers, isAnswered, isWholeAsk, reasonOf, reasonsOf, sinceOf, titleOf, type Entry,
} from '@dusk/shared/flow';
import { Check, ChevronDown, MessageCircleQuestion } from 'lucide-react';
import { TabsItem } from '@/components/comms/controls';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { Menu, MenuContent } from '@/components/Menu';
import { Button } from '@/components/ui/button';
import { DropdownTrigger } from '@/components/ui/dropdown';
import { MenuItem } from '@/components/ui/menu-item';
import { Tabs } from '@/components/ui/tabs';
import { useFluidHover, useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import { fullMoment, startOf } from '@/lib/comms-words';
import { cn } from '@/lib/utils';

export type Answered = { has(key: string): boolean };

/** What a row is known by on the page. A question about a whole can have the ID of an entry. */
export const rowKey = (entry: Entry): string => `${isWholeAsk(entry) ? 'ask' : 'entry'}:${entry.id}`;

/** One color of a bar: a button as high as its row. What is stuck and has an answer already is a lighter red, so the red shrinks. */
export function Piece({ state, count, share, answered = 0, open, quiet, label, onPress }: {
  state: FlowPointState;
  count: number;
  /** How much of the bar it takes. */
  share: number;
  /** How many of them the person has answered. */
  answered?: number;
  open: boolean;
  /** Another color of this bar is open, so this one steps back. */
  quiet: boolean;
  /** What it is, for somebody who hears it. */
  label: string;
  onPress: () => void;
}) {
  const left = count - answered;
  const words = `${inNumbers(count)} ${STATE_WORDS[state].toLowerCase()}`;
  return (
    <button
      type="button"
      className="flow-piece"
      data-state={state}
      data-quiet={quiet || undefined}
      aria-expanded={open}
      aria-label={`${label}: ${words}${answered ? `, ${inNumbers(answered)} answered` : ''}`}
      title={words}
      style={{ '--share': share, '--signs': inNumbers(left).length } as CSSProperties}
      onClick={onPress}
    >
      {left > 0 && <span className="flow-fill" style={{ flexGrow: left }}>{inNumbers(left)}</span>}
      {answered > 0 && <span className="flow-fill" data-answered="" style={{ flexGrow: answered }}><Check className="size-3" strokeWidth={2.6} aria-hidden /></span>}
    </button>
  );
}

/** The six words of the colors, each with how many there are of it. */
export function Legend({ counts }: { counts: { state: FlowPointState; count: number }[] }) {
  return (
    <ul className="flow-legend" aria-label="What the colors mean">
      {counts.map(({ state, count }) => (
        <li key={state}><i data-state={state} aria-hidden />{LEGEND_WORDS[state]}<b>{inNumbers(count)}</b></li>
      ))}
    </ul>
  );
}

/** How wide a tab with these words is, about. */
const widthOf = (words: string) => words.length * SIGN + AROUND;
const SIGN = 6.3, AROUND = 28;

/** The reasons with their numbers. A press shows only those. As many as fit stand in the row, the most frequent ones first, and a menu
    holds the others. One that was chosen there moves into the row. */
function Reasons({ entries, answered, chosen, onChoose }: { entries: readonly Entry[]; answered: Answered; chosen: string | null; onChoose: (reason: string | null) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0);
  useLayoutEffect(() => {
    const own = ref.current;
    if (!own) return;
    const measure = () => setRoom(own.clientWidth);
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(own);
    return () => seen.disconnect();
  }, []);
  const all = `All ${inNumbers(entries.length)}`;
  // One alone fits beside "All" and the menu, with its number
  const most = Math.max(8, Math.floor((room - widthOf(all) - 90 - AROUND) / SIGN) - 6);
  const reasons = reasonsOf(entries, answered).map(({ reason, count }) => ({ reason, words: `${startOf(reason, most)} ${inNumbers(count)}` }));
  const fits = (many: number, more: number) => reasons.slice(0, many).reduce((sum, { words }) => sum + widthOf(words), widthOf(all) + more) <= room;
  let many = reasons.length;
  if (!fits(many, 0)) while (many > 1 && !fits(many, 90)) many -= 1;
  let shown = reasons.slice(0, many);
  const picked = reasons.find(({ reason }) => reason === chosen);
  if (picked && !shown.includes(picked)) shown = [...shown.slice(0, -1), picked];
  const others = reasons.filter((one) => !shown.includes(one));
  return (
    <div ref={ref} className="flow-reasons" data-none={reasons.length < 2 || undefined}>
      {reasons.length > 1 && room > 0 && (
        <Tabs size="compact" aria-label="Show only one reason" idPrefix="flow-reason" selectedIndex={shown.findIndex(({ reason }) => reason === chosen) + 1} onSelect={(index) => onChoose(index === 0 ? null : shown[index - 1].reason)}>
          <TabsItem index={0} label={all} />
          {shown.map(({ reason, words }, index) => <TabsItem key={reason} index={index + 1} label={words} />)}
        </Tabs>
      )}
      {others.length > 0 && room > 0 && (
        <Menu size="compact">
          <DropdownTrigger render={<button type="button" className="flow-more focus-ring-on-top">{others.length} more<ChevronDown className="size-3.5 shrink-0" aria-hidden /></button>} />
          <MenuContent align="end" collisionPadding={8} className="w-[260px]">
            {others.map(({ reason, words }, index) => <MenuItem key={reason} index={index} label={words} onSelect={() => onChoose(reason)} />)}
          </MenuContent>
        </Menu>
      )}
    </div>
  );
}

const Row = memo(function Row({ entry, place, alike, open, answered, index, register, nowMs, onOpen }: {
  entry: Entry; place?: string; alike: boolean; open: boolean; answered: boolean; index: number; register: (index: number, el: HTMLElement | null) => void; nowMs: number; onOpen: (key: string, byKey: boolean) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useRegisterFluidHoverItem(register, index, ref);
  const since = sinceOf(entry);
  // A reason that all rows of the list have says nothing of this one
  const why = isWholeAsk(entry) && entry.ofPart ? 'About the whole part' : entry.why?.text ?? (alike ? undefined : entry.why?.reason);
  return (
    <button ref={ref} type="button" className="flow-row" data-flow-entry={rowKey(entry)} data-answered={answered || undefined} aria-current={open ? 'true' : undefined} onClick={(event) => onOpen(rowKey(entry), event.detail === 0)}>
      <span className="flow-row-mark">
        {answered ? <Check className="size-[15px] text-[var(--ok-ink)]" strokeWidth={2.4} aria-hidden /> : entry.ask ? <MessageCircleQuestion className="size-[15px] text-[var(--brand-ink)]" strokeWidth={1.9} role="img" aria-label="Waits for your answer" /> : null}
      </span>
      <span className="flow-row-words">
        <span className="flow-row-title">{startOf(titleOf(entry), 400)}</span>
        {(place || why) && <span className="flow-row-why">{place && <em>{place}</em>}{why && startOf(why, 400)}</span>}
      </span>
      <span className="flow-row-end">
        {hasGivenUp(entry) && <span className="flow-stopped">Given up</span>}
        {answered ? <span className="flow-answered">Answered</span> : since && <span title={`${entry.ask ? 'Asked ' : ''}${fullMoment(since)}`}>{forWords(since, nowMs)}</span>}
      </span>
    </button>
  );
});

const FEW = 6;
/** So many rows are drawn at a time. All 2,500 of a large list in one go would hold the page up. */
const AT_ONCE = 80;

/** The list that drops down under a line: the reasons to narrow it, and a row for each thing. */
export function Dropped({ entries, reason, onReason, all, onAll, chosen, answered, placeOf, nowMs, onOpen, few = FEW }: {
  entries: readonly Entry[];
  reason: string | null;
  onReason: (reason: string | null) => void;
  all: boolean;
  onAll: () => void;
  chosen: string | null;
  answered: Answered;
  /** Where it belongs, where the line above does not say it. */
  placeOf?: (entry: Entry) => string | undefined;
  nowMs: number;
  onOpen: (key: string, byKey: boolean) => void;
  few?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(ref, { axis: 'y' });
  const those = useMemo(() => (reason ? entries.filter((entry) => reasonOf(entry) === reason) : entries), [entries, reason]);
  const [drawn, setDrawn] = useState(AT_ONCE);
  useEffect(() => { if (!all) setDrawn(AT_ONCE); }, [all, reason]);
  // The chosen one is there at once, also far down
  const at = chosen === null ? -1 : those.findIndex((entry) => rowKey(entry) === chosen);
  const until = all ? Math.max(drawn, at + 1) : few;
  const shown = those.slice(0, until);
  useEffect(() => {
    if (!all || until >= those.length) return;
    const next = requestAnimationFrame(() => setDrawn(until + AT_ONCE));
    return () => cancelAnimationFrame(next);
  }, [all, until, those]);
  const alike = useMemo(() => entries.length > 1 && new Set(entries.filter((one) => !isWholeAsk(one)).map(({ why }) => why?.reason)).size === 1, [entries]);
  return (
    <div className="flow-list" data-asks={entries.some(({ ask }) => ask) || undefined}>
      <div className="flow-list-head">
        <Reasons entries={entries} answered={answered} chosen={reason} onChoose={onReason} />
      </div>
      <div ref={ref} {...hover.handlers} className="relative">
        <FluidHoverHighlight hover={hover} className="rounded-lg" />
        {shown.map((entry, index) => (
          <Row key={rowKey(entry)} entry={entry} alike={alike} place={placeOf?.(entry)} open={rowKey(entry) === chosen} answered={isAnswered(answered, entry)} index={index} register={hover.registerItem} nowMs={nowMs} onOpen={onOpen} />
        ))}
      </div>
      {!all && shown.length < those.length && (
        <Button type="button" size="compact" variant="ghost" className="flow-all text-[var(--ink-secondary)]" onClick={onAll}>{`Show all ${inNumbers(those.length)}`}</Button>
      )}
    </div>
  );
}

/** Puts the steps under each other where a name does not fit into its column. No word of a name is ever broken or cut, so whether
    they fit depends on the names, and not only on the room. In less room than `least` they always do. */
export function useStacksSteps(ref: RefObject<HTMLElement | null>, steps: readonly string[], least = 0): void {
  useLayoutEffect(() => {
    const own = ref.current;
    if (!own) return;
    const place = () => {
      own.removeAttribute('data-stacked');
      const isTight = [...own.querySelectorAll('[data-step-name]')].some((name) => name.scrollWidth > name.clientWidth + 1 || name.getBoundingClientRect().height > 50);
      own.toggleAttribute('data-stacked', isTight || own.clientWidth < least);
    };
    place();
    let width = own.clientWidth;
    const seen = new ResizeObserver(() => {
      if (own.clientWidth === width) return;
      width = own.clientWidth;
      place();
    });
    seen.observe(own);
    return () => seen.disconnect();
  }, [ref, steps, least]);
}

/** Where it stands on the way, and in red the place where it is stuck. */
export function StepRail({ steps, at, stuck }: { steps: readonly string[]; at: string; stuck: boolean }) {
  const ref = useRef<HTMLOListElement>(null);
  useStacksSteps(ref, steps);
  const reached = steps.indexOf(at);
  return (
    <ol ref={ref} className="flow-rail" aria-label="The steps of its way" data-many={steps.length > 5 || undefined} style={{ '--steps': steps.length } as CSSProperties}>
      {steps.map((step, index) => (
        <li key={step} data-passed={index <= reached || undefined} data-here={index === reached || undefined} data-stuck={(stuck && index === reached) || undefined} aria-current={index === reached ? 'step' : undefined} className={cn(index === steps.length - 1 && 'last')}>
          <i aria-hidden />
          <span data-step-name>{step}</span>
        </li>
      ))}
    </ol>
  );
}
