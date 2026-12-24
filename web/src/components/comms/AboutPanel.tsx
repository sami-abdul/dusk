import type { CommsAbout, CommsCall, CommsOpenPoint } from '@dusk/shared';
import { useRef, type ReactNode } from 'react';
import { ArrowUpRight, CircleDot, GitPullRequest, MessagesSquare, PencilLine, Phone, RefreshCw, type LucideIcon } from 'lucide-react';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { useFluidHover, useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import { safeAboutLink } from '@/lib/comms-about';
import type { CommsPerson } from '@/lib/comms-people';
import { capital, factWords, fullMoment, momentWords, plainLine, plannedWords, shortName, sinceWords, whenWords } from '@/lib/comms-words';
import { useOpenInT3, type ThreadLink } from '@/lib/open-in-t3';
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
  /** `failed`: what stands here is only what the page knows. */
  state: 'loading' | 'ready' | 'failed';
  nowMs: number;
  onRetry: () => void;
  /** Opens the message a point came from, a draft or a call. */
  onOpen: (itemId: string, messageId: string | null) => void;
  /** Hides the title, for a drawer that has its own. */
  bare?: boolean;
}

type Register = (index: number, el: HTMLElement | null) => void;

function Section({ title, count, empty, children }: { title: string; count?: number; empty: string | null; children?: ReactNode }) {
  return (
    <section className="pt-4">
      <h3 className="flex items-baseline gap-1.5 px-2 text-[12px] leading-[17px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>
        {title}
        {count !== undefined && count > 0 && <span className="text-[11px] tabular-nums text-[var(--ink-tertiary)]" style={{ fontVariationSettings: '"wght" 440' }}>{count}</span>}
      </h3>
      {empty ? <p data-about-empty className="px-2 pt-0.5 text-[12.5px] leading-[18px] text-[var(--ink-tertiary)]">{empty}</p> : <div className="pt-0.5">{children}</div>}
    </section>
  );
}

const ROW = 'relative block w-full rounded-lg px-2 py-1.5 text-left outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--brand)]';

/** One line of the panel. It leads somewhere, or it is only text. */
function Row({ index, register, icon: Icon, text, meta, metaTitle, onPress, link, clamp = true, ...data }: {
  index: number;
  register: Register;
  icon?: LucideIcon;
  text: ReactNode;
  meta?: ReactNode;
  metaTitle?: string;
  onPress?: () => void;
  link?: ThreadLink | null;
  clamp?: boolean;
} & { [key: `data-${string}`]: string | undefined }) {
  const className = cn(ROW, useFingers() && 'min-h-11');
  const ref = useRef<HTMLElement | null>(null);
  useRegisterFluidHoverItem(onPress || link ? register : NOTHING, index, ref);
  const body = (
    <span className="relative z-10 flex gap-2">
      {Icon && <Icon className="mt-[2px] size-3.5 shrink-0 text-[var(--ink-tertiary)]" strokeWidth={1.8} aria-hidden />}
      <span className="min-w-0 flex-1">
        <span className={cn('block text-[13px] leading-[18px] break-words text-[var(--ink)]', clamp && 'line-clamp-3')}>{text}</span>
        {meta && <span title={metaTitle} className="block text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">{meta}</span>}
      </span>
      {link && <ArrowUpRight className="mt-[2px] size-3.5 shrink-0 text-[var(--ink-muted)]" strokeWidth={1.8} aria-hidden />}
    </span>
  );
  if (link) {
    return <a ref={(el) => { ref.current = el; }} {...link} className={className} {...data}>{body}</a>;
  }
  if (onPress) {
    return <button ref={(el) => { ref.current = el; }} type="button" onClick={onPress} className={className} {...data}>{body}</button>;
  }
  return <div className={ROW} {...data}>{body}</div>;
}
const NOTHING: Register = () => {};
const LONG_NAME = 26;

/** Everything about one person in one place: where things stand, what is open on both sides, what belongs to them. */
export function AboutPanel({ person, about, state, nowMs, onRetry, onOpen, bare = false }: AboutPanelProps) {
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
    <Row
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
    <Row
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
        <Section title="Waits on you" count={onYou.length} empty={onYou.length === 0 ? 'Nothing waits on you.' : null}>
          {onYou.map((entry) => point(entry, 'you'))}
        </Section>
        <Section title="You wait for" count={onThem.length} empty={onThem.length === 0 ? `You wait for nothing from ${name}.` : null}>
          {onThem.map((entry) => point(entry, 'them'))}
        </Section>
        {draft && (
          <Section title="Draft" empty={null}>
            <Row
              index={index++}
              register={hover.registerItem}
              data-about-draft={draft.itemId}
              icon={PencilLine}
              text={draft.line}
              meta={[draft.state, momentWords(draft.madeAt, nowMs)].filter(Boolean).join(' · ')}
              metaTitle={fullMoment(draft.madeAt)}
              onPress={() => onOpen(draft.itemId, null)}
            />
          </Section>
        )}
        <Section title="Calls" empty={calls.next || calls.last ? null : 'No call on record.'}>
          {calls.next && call(calls.next, 'next')}
          {calls.last && call(calls.last, 'last')}
        </Section>
        <Section title="Linked work" count={about.work.length} empty={about.work.length === 0 ? `No thread, issue or pull request is linked to ${name}.` : null}>
          {about.work.map((entry) => {
            const { link, place } = openInT3(entry.link);
            return (
              <Row
                key={`${entry.kind}:${entry.link ?? entry.title}`}
                index={index++}
                register={hover.registerItem}
                data-about-work={entry.kind}
                icon={WORK_ICON[entry.kind]}
                text={entry.title}
                meta={[WORK_WORD[entry.kind], entry.state, momentWords(entry.at, nowMs), place && `In ${place}`].filter(Boolean).join(' · ')}
                metaTitle={fullMoment(entry.at)}
                link={link}
              />
            );
          })}
        </Section>
      </div>

      {state === 'failed' && (
        <div data-about-failed className="mt-4 flex items-center justify-between gap-2 rounded-xl bg-[var(--surface-subtle)] px-3 py-2 text-[12px] leading-[17px] text-[var(--ink-secondary)]">
          <span>More about {name} could not be read.</span>
          <Button type="button" variant="ghost" leadingIcon={RefreshCw} onClick={onRetry}>Try again</Button>
        </div>
      )}
    </div>
  );
}
