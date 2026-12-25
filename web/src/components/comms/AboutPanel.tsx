import { BRAND, type CommsAbout, type CommsCall, type CommsOpenPoint } from '@dusk/shared';
import { useRef, type ReactNode } from 'react';
import { CircleDot, GitPullRequest, MessagesSquare, PencilLine, Phone, RefreshCw, type LucideIcon } from 'lucide-react';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { SideLine, SideSection } from '@/components/side-panel';
import { useFluidHover } from '@/hooks/use-fluid-hover';
import { safeAboutLink } from '@/lib/comms-about';
import type { CommsPerson } from '@/lib/comms-people';
import { capital, factWords, fullMoment, momentWords, plainLine, plannedWords, shortName, sinceWords, whenWords } from '@/lib/comms-words';
import { useOpenInT3 } from '@/lib/open-in-t3';
import { cn } from '@/lib/utils';
import { Button, useFingers } from './controls';

const WORK_ICON: Record<CommsAbout['work'][number]['kind'], LucideIcon> = {
  thread: MessagesSquare,
  issue: CircleDot,
  pull_request: GitPullRequest,
};
const WORK_WORD: Record<CommsAbout['work'][number]['kind'], string> = {
  thread: 'T3 thread',
  issue: 'Issue',
  pull_request: 'Pull request',
};

export interface AboutPanelProps {
  person: CommsPerson;
  about: CommsAbout;
  state: 'loading' | 'ready' | 'failed';
  /** Whether `about` is the server's answer. The page alone knows only what the open conversations show. */
  answered: boolean;
  nowMs: number;
  onRetry: () => void;
  /** Opens the message a point came from, a draft or a call. */
  onOpen: (itemId: string, messageId: string | null) => void;
  /** Says that this person is the operator. Null where it cannot be, or where the messages show a name to press. */
  onThisIsMe: (() => void) | null;
  /** Hides the title, for a drawer that has its own. */
  bare?: boolean;
}

const LONG_NAME = 26;

/** Everything about one person in one place: where things stand, what is open on both sides, what belongs to them. */
export function AboutPanel({ person, about, state, answered, nowMs, onRetry, onOpen, onThisIsMe, bare = false }: AboutPanelProps) {
  const fingers = useFingers();
  const listRef = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(listRef, { axis: 'y' });
  const openInT3 = useOpenInT3();
  const name = shortName(person);
  const { status, summary, calls, draft } = about;
  // The lists of a summary are whole, and the status line speaks of what they hold
  const { waitingOnYou: onYou, waitingOnThem: onThem } = summary ?? about;
  // A long name is cut everywhere else, and a finger cannot hover over it
  const facts = person.name.length > LONG_NAME ? [{ label: 'Name', value: person.name }, ...about.facts] : about.facts;
  const since = sinceWords(status.since, nowMs);
  let index = 0;
  const point = (entry: CommsOpenPoint, side: string) => (
    <SideLine
      key={entry.id}
      index={index++}
      register={hover.registerItem}
      data-about-point={side}
      data-message={entry.messageId ?? undefined}
      text={plainLine(entry.text)}
      meta={capital(momentWords(entry.at, nowMs))}
      metaTitle={fullMoment(entry.at)}
      onPress={() => onOpen(entry.itemId, entry.messageId)}
    />
  );
  const call = (entry: CommsCall, which: 'next' | 'last') => (
    <SideLine
      key={which}
      index={index++}
      register={hover.registerItem}
      data-about-call={which}
      icon={Phone}
      text={entry.title}
      meta={<>{which === 'next' ? 'Next' : 'Last'}: {(which === 'next' ? plannedWords : momentWords)(entry.at, nowMs) || 'no date'}{entry.line && <span className="mt-0.5 line-clamp-3 block text-[12px] leading-[17px] text-[var(--ink-secondary)]">{entry.line}</span>}</>}
      metaTitle={fullMoment(entry.at)}
      onPress={entry.itemId ? () => onOpen(entry.itemId!, null) : undefined}
    />
  );
  /** A part with nothing in it says so in `none`. Only the server can tell that, so without its answer the part is left out. */
  const part = (title: string, lines: readonly ReactNode[], none: string | null, counted = true) => {
    const empty = lines.length === 0 && answered ? none : null;
    return (lines.length > 0 || empty) && <SideSection title={title} count={counted ? lines.length : undefined} empty={empty}>{lines}</SideSection>;
  };

  return (
    <div data-about={person.id} data-about-state={state}>
      {!bare && (
        <h2 className="truncate px-2 text-[15px] leading-[22px] text-[var(--ink)]" title={`About ${person.name}`} style={{ fontVariationSettings: '"wght" 620' }}>
          About {name}
        </h2>
      )}
      <div
        data-about-status={status.tone}
        className={cn(
          'mt-2 rounded-xl px-3 py-2.5 text-[13px] leading-[19px]',
          status.tone === 'attention' ? 'bg-[var(--brand-soft)] text-[var(--ink)]' : 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)]'
        )}
      >
        <p>{status.line}</p>
        {since && <p className="text-[12px] leading-[17px] text-[var(--ink-tertiary)]" title={fullMoment(status.since)}>{capital(since)}</p>}
      </div>

      {facts.length > 0 && (
        <dl className="flex flex-col gap-1 px-2 pt-3">
          {facts.map((fact) => {
            const href = safeAboutLink(fact.href);
            const text = factWords(fact, nowMs);
            // An address or a link is one word: it stays on one line, cut with dots. Copying it gives all of it.
            const oneWord = !/\s/.test(text);
            return (
              <div key={`${fact.label}:${fact.value}`} className={cn('relative flex justify-between gap-4', href && fingers ? 'h-11 items-center' : 'items-baseline')}>
                <dt className="shrink-0 text-[12.5px] leading-[19px] text-[var(--ink-tertiary)]">{fact.label}</dt>
                <dd
                  data-tone={fact.tone}
                  title={fact.at ? fullMoment(fact.at) : oneWord ? text : undefined}
                  className={cn(
                    'min-w-0 text-right text-[12.5px] leading-[19px]',
                    oneWord ? 'truncate' : 'break-words',
                    fact.tone === 'attention' ? 'text-[var(--u-high-ink)]' : 'text-[var(--ink)]'
                  )}
                >
                  {href ? (
                    <a href={href} target={/^https?:/.test(href) ? '_blank' : undefined} rel="noopener noreferrer" className={cn(
                      'rounded underline decoration-[var(--hairline-strong)] underline-offset-2 outline-none hover:decoration-current focus-visible:outline-2 focus-visible:outline-[var(--brand)]',
                      // A finger hits the whole line
                      fingers && "after:absolute after:inset-0 after:content-['']"
                    )}>{text}</a>
                  ) : text}
                </dd>
              </div>
            );
          })}
        </dl>
      )}

      {summary && (
        <section className="px-2 pt-4">
          <h3 className="text-[12px] leading-[17px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>In short</h3>
          <p className="pt-0.5 text-[13px] leading-[19px] text-[var(--ink-secondary)]">{summary.text}</p>
          <p className="pt-0.5 text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]" title={fullMoment(summary.madeAt)}>{`Written by ${summary.madeBy} ${whenWords(summary.madeAt, nowMs)}`}</p>
        </section>
      )}

      <div ref={listRef} {...hover.handlers} className="relative">
        <FluidHoverHighlight hover={hover} className="rounded-lg" />
        {/* The line on top can ask for something that has no words, such as an answer to a picture */}
        {part('Waits on you', onYou.map((entry) => point(entry, 'you')), status.tone === 'attention' ? null : 'Nothing waits on you.')}
        {part('You wait for', onThem.map((entry) => point(entry, 'them')), `${BRAND.name} found no open question of yours.`)}
        {draft && (
          <SideSection title="Draft" empty={null}>
            <SideLine
              index={index++}
              register={hover.registerItem}
              data-about-draft={draft.itemId}
              icon={PencilLine}
              text={draft.line}
              meta={[draft.state, momentWords(draft.madeAt, nowMs)].filter(Boolean).join(' · ')}
              metaTitle={fullMoment(draft.madeAt)}
              onPress={() => onOpen(draft.itemId, null)}
            />
          </SideSection>
        )}
        {part('Calls', [...(calls.next ? [call(calls.next, 'next')] : []), ...(calls.last ? [call(calls.last, 'last')] : [])], 'No call on record.', false)}
        {part('Linked work', about.work.map((entry) => {
          const { link, place } = openInT3(entry.link);
          return (
            <SideLine
              key={`${entry.kind}:${entry.link ?? entry.title}`}
              index={index++}
              register={hover.registerItem}
              data-about-work={entry.kind}
              icon={WORK_ICON[entry.kind]}
              text={entry.title}
              meta={[WORK_WORD[entry.kind], entry.state, momentWords(entry.at, nowMs), place && `In ${place}`].filter(Boolean).join(' · ')}
              metaTitle={fullMoment(entry.at)}
              href={link?.href}
            />
          );
        }), `No thread, issue or pull request is linked to ${name}.`)}
      </div>

      {onThisIsMe && (
        <div data-about-mine className="mt-4 flex items-center justify-between gap-2 px-2 text-[12px] leading-[17px] text-[var(--ink-tertiary)]">
          <span>Are these your own messages?</span>
          <Button type="button" variant="ghost" onClick={onThisIsMe}>This is me</Button>
        </div>
      )}

      {state === 'failed' && (
        <div data-about-failed className="mt-4 flex items-center justify-between gap-2 rounded-xl bg-[var(--surface-subtle)] px-3 py-2 text-[12px] leading-[17px] text-[var(--ink-secondary)]">
          <span>More about {name} could not be read.</span>
          <Button type="button" variant="ghost" leadingIcon={RefreshCw} onClick={onRetry}>Try again</Button>
        </div>
      )}
    </div>
  );
}
