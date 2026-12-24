import { memo, useRef } from 'react';
import { motion } from 'motion/react';
import { useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import { isClosedDraft, rowTimes, type CommsPerson, type PeopleSort, type PersonHit } from '@/lib/comms-people';
import { fullMoment, plainLine, shortAge, shortName, TURN_WORDS, type Turn } from '@/lib/comms-words';
import { spring } from '@/lib/springs';
import { cn } from '@/lib/utils';
import { channelIcon } from './channels';
import { PersonAvatar } from './PersonAvatar';

const TURN_INK: Record<Turn, string> = {
  you: 'text-[var(--brand-ink)]',
  draft: 'text-[var(--u-high-ink)]',
  them: 'text-[var(--ink-tertiary)]',
  none: 'text-[var(--ink-tertiary)]',
};

/** The first match of the search inside a line, marked so the reader sees why the row is here. */
function Marked({ text, query }: { text: string; query: string }) {
  const word = query.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  const at = word ? text.toLowerCase().indexOf(word) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-[3px] bg-[var(--brand-soft)] text-[var(--brand-ink)]">{text.slice(at, at + word.length)}</mark>
      {text.slice(at + word.length)}
    </>
  );
}

/** Whose turn it is. A draft that is a card in Needs you says where it is answered, and one that closed asks. */
function turnOf(person: CommsPerson, inNeedsYou: ReadonlySet<string>, closed: boolean): { turn: Turn; word: string } {
  if (person.next === 'draft' && closed) return { turn: 'draft', word: 'Sent?' };
  const elsewhere = person.next === 'draft' &&
    person.conversations.every(({ next, itemId }) => next !== 'draft' || inNeedsYou.has(itemId));
  return elsewhere ? { turn: 'none', word: 'In Needs you' } : { turn: person.next, word: TURN_WORDS[person.next] };
}

export interface PersonRowProps {
  hit: PersonHit;
  index: number;
  selected: boolean;
  nowMs: number;
  query: string;
  /** What the list is sorted by, which is the time a row shows. */
  sort: PeopleSort;
  inNeedsYou: ReadonlySet<string>;
  /** Shown when two people on the list share a name. */
  workspaceLabel: string | null;
  registerItem: (index: number, el: HTMLElement | null) => void;
  onOpen: (hit: PersonHit) => void;
}

/** One person: who they are, whose turn it is and since when, and the last line. */
export const PersonRow = memo(function PersonRow({
  hit, index, selected, nowMs, query, sort, inNeedsYou, workspaceLabel, registerItem, onOpen,
}: PersonRowProps) {
  const ref = useRef<HTMLButtonElement>(null);
  useRegisterFluidHoverItem(registerItem, index, ref);
  const { person, found } = hit;
  const closed = person.conversations.some(isClosedDraft);
  const { turn, word } = turnOf(person, inNeedsYou, closed);
  const { at, waitingSince } = rowTimes(person, sort);
  const line = found ?? person.lastLine;
  const spoken = person.conversations.find(({ kind }) => kind === 'chat') ?? person.conversations[0];
  const unsent = !found && person.lastLine?.unsent ? (closed ? 'Draft: ' : 'Not sent: ') : null;
  const sender = !found && person.lastLine?.sender ? `${shortName({ kind: 'person', name: person.lastLine.sender })}: ` : '';
  const heavy = selected || turn === 'you';
  const moment = turn === 'you' ? `Your turn since ${fullMoment(person.waitingSince ?? at)}` : fullMoment(at);

  return (
    <button
      ref={ref}
      type="button"
      onClick={() => onOpen(hit)}
      aria-current={selected ? 'true' : undefined}
      data-comms-row
      data-person-id={person.id}
      data-comms-id={found?.itemId ?? person.conversations[0]?.itemId}
      data-next={person.next}
      data-attention={person.next === 'you' ? 'waiting_on_you' : person.next === 'draft' ? 'draft' : 'quiet'}
      className="relative flex h-[54px] w-full shrink-0 items-center gap-2.5 rounded-xl pr-2.5 pl-2 text-left outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--brand)]"
    >
      {selected && (
        <motion.span
          layoutId="comms-selected"
          transition={spring.moderate}
          className="pointer-events-none absolute inset-0 rounded-xl bg-[var(--selected)]"
        />
      )}
      <PersonAvatar
        name={person.name}
        group={person.kind === 'group'}
        icon={spoken ? channelIcon(spoken.channel) : undefined}
        className="z-10"
      />
      <span className="relative z-10 flex min-w-0 flex-1 flex-col">
        <span className="flex items-baseline gap-2">
          <span
            className="min-w-0 flex-1 truncate text-[13px] leading-[20px] text-[var(--ink)] transition-[font-variation-settings] duration-100"
            style={{ fontVariationSettings: heavy ? '"wght" 590' : '"wght" 440' }}
          >
            <Marked text={person.name} query={query} />
            {workspaceLabel && <span className="text-[var(--ink-tertiary)]" style={{ fontVariationSettings: '"wght" 400' }}>{` · ${workspaceLabel}`}</span>}
          </span>
          <span className="flex shrink-0 items-baseline gap-1.5 text-[11px] leading-[16px]" title={moment || undefined}>
            {word && (
              <span data-turn={turn} className={TURN_INK[turn]} style={{ fontVariationSettings: turn === 'you' ? '"wght" 560' : '"wght" 460' }}>
                {word}
              </span>
            )}
            <time dateTime={at ?? undefined} className="tabular-nums text-[var(--ink-tertiary)]">{shortAge(at, nowMs)}</time>
          </span>
        </span>
        <span className="flex items-baseline gap-2 text-[12px] leading-[17px] text-[var(--ink-secondary)]">
          <span className="min-w-0 flex-1 truncate">
            {line ? (
              <>
                {unsent ?? (line.fromYou ? 'You: ' : sender)}
                <Marked text={plainLine(line.text)} query={query} />
              </>
            ) : (
              'No messages yet'
            )}
          </span>
          {waitingSince && (
            <span data-row-waits className="shrink-0 text-[11px] leading-[16px] tabular-nums text-[var(--ink-tertiary)]">
              waiting {shortAge(waitingSince, nowMs)}
            </span>
          )}
        </span>
      </span>
    </button>
  );
});
