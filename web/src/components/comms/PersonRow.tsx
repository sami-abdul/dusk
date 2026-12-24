import { memo, useRef } from 'react';
import { Loader2 } from 'lucide-react';
import { motion } from 'motion/react';
import { useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import { isClosedDraft, personInFilter, rowTimes, type ChannelFilter, type CommsPerson, type PeopleSort, type PersonHit } from '@/lib/comms-people';
import type { CommsItem } from '@/lib/types';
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
  groupLabel: string | null;
  /** Active group and channel filters, so row turn and wait time match what is in view. */
  group?: string;
  channel?: ChannelFilter;
  items?: ReadonlyMap<string, CommsItem>;
  registerItem: (index: number, el: HTMLElement | null) => void;
  onOpen: (hit: PersonHit) => void;
  /** Clears waiting conversations of this person from "Waiting on you". Omitted on touch rows. */
  onDismiss?: (person: CommsPerson) => void;
  dismissing?: boolean;
}

/** One person: who they are, whose turn it is and since when, and the last line. */
export const PersonRow = memo(function PersonRow({
  hit, index, selected, nowMs, query, sort, inNeedsYou, groupLabel, group = 'all', channel = 'all', items, registerItem, onOpen, onDismiss, dismissing = false,
}: PersonRowProps) {
  const ref = useRef<HTMLDivElement>(null);
  useRegisterFluidHoverItem(registerItem, index, ref);
  const { person, found } = hit;
  const shown = personInFilter(person, group, channel, items);
  const closed = shown.conversations.some(isClosedDraft);
  const { turn, word } = turnOf(shown, inNeedsYou, closed);
  const { at, waitingSince } = rowTimes(shown, sort);
  const line = found ?? person.lastLine;
  const spoken = shown.conversations.find(({ kind }) => kind === 'chat') ?? shown.conversations[0];
  const unsent = !found && person.lastLine?.unsent ? (closed ? 'Draft: ' : 'Not sent: ') : null;
  const sender = !found && person.lastLine?.sender ? `${shortName({ kind: 'person', name: person.lastLine.sender })}: ` : '';
  const heavy = selected || turn === 'you';
  const moment = turn === 'you' ? `Your turn since ${fullMoment(shown.waitingSince ?? at)}` : fullMoment(at);
  const canDismiss = turn === 'you' && Boolean(onDismiss);

  return (
    <div ref={ref} className="group relative flex h-[54px] w-full shrink-0 items-center rounded-xl">
      {selected && (
        <motion.span
          layoutId="comms-selected"
          transition={spring.moderate}
          className="pointer-events-none absolute inset-0 rounded-xl bg-[var(--selected)]"
        />
      )}
      <button
        type="button"
        onClick={() => onOpen(hit)}
        aria-current={selected ? 'true' : undefined}
        data-comms-row
        data-person-id={person.id}
        data-comms-id={found?.itemId ?? shown.conversations[0]?.itemId}
        data-next={shown.next}
        data-attention={shown.next === 'you' ? 'waiting_on_you' : shown.next === 'draft' ? 'draft' : 'quiet'}
        className="relative flex h-full w-full items-center gap-2.5 rounded-xl pr-2.5 pl-2 text-left focus-ring-on-top"
      >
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
              {groupLabel && <span className="text-[var(--ink-tertiary)]" style={{ fontVariationSettings: '"wght" 400' }}>{` · ${groupLabel}`}</span>}
            </span>
            <span
              className={cn(
                'flex shrink-0 items-baseline gap-1.5 text-[11px] leading-[16px]',
                canDismiss && (dismissing ? 'opacity-0' : 'transition-opacity duration-100 group-[:hover]:opacity-0 group-focus-within:opacity-0')
              )}
              title={moment || undefined}
            >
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
      {canDismiss && (
        <button
          type="button"
          data-comms-dismiss="row"
          data-person-id={person.id}
          aria-label={`Dismiss ${person.name}`}
          disabled={dismissing}
          onClick={(event) => {
            if (event.detail > 1) return;
            onDismiss!(person);
          }}
          className={cn(
            'absolute top-[6px] right-2 z-20 inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-[var(--hairline-strong)] bg-[var(--surface-raised)] px-2 text-[11px] leading-[16px] font-medium text-[var(--ink-secondary)] shadow-xs outline-none transition-[opacity,color,border-color,background-color] duration-100',
            'hover:border-[var(--ink-tertiary)] hover:bg-[var(--surface)] hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand)] disabled:pointer-events-none disabled:opacity-60',
            dismissing
              ? 'opacity-100'
              : 'pointer-events-none opacity-0 group-[:hover]:pointer-events-auto group-[:hover]:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100'
          )}
        >
          {dismissing && <Loader2 className="size-3 motion-safe:animate-spin" aria-hidden />}
          Dismiss
        </button>
      )}
    </div>
  );
});
