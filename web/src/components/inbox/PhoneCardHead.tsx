import type { ReactNode, RefObject } from 'react';
import { ArrowLeft, Check, Ellipsis, ExternalLink, EyeOff, Globe, Layers, MessageCircle } from 'lucide-react';
import { plainWords } from '@dusk/shared/markdown';
import { TELL_AGENT } from '@/components/maintenance/maintenance-words';
import { PhoneSheet } from '@/components/PhoneSheet';
import { SignalMeter } from '@/components/SignalMeter';
import { Button } from '@/components/ui/button';
import { IN_THE_BROWSER, threadWords, type ThreadLink } from '@/lib/open-in-t3';
import type { Priority } from '@/lib/types';
import type { UrgencyLevel } from '@/lib/urgency';
import { cn } from '@/lib/utils';
import { PRIORITIES, PRIORITY_LABELS, SNOOZE_CHOICES } from './card-actions';

export interface PhoneCardHeadProps {
  title: string;
  /** Kind, workspace and machine in one small line. The time stands at the question itself. */
  meta: string;
  /** What the card asks, in full in the sheet. */
  headline: string;
  level: UrgencyLevel;
  /** False once the card is done, snoozed or hidden: only the ways to its thread and to the maintenance agent stay. */
  open: boolean;
  priority: Priority;
  /** An action is on its way to the server. */
  busy: boolean;
  finishing: boolean;
  threadLink: ThreadLink | null;
  /** What `threadLink` is called when it leads somewhere else than to T3, such as "Open on GitHub". */
  linkName?: string;
  /** The thread on T3's own page, where `threadLink` leads to T3's app. */
  threadInBrowser?: ThreadLink | null;
  /** The other cards of the same thread. Null when this is the only one. */
  thread: { count: number; filtered: boolean; onToggle: () => void } | null;
  /** The sheet with every action but Done. */
  more: boolean;
  onMore: (open: boolean) => void;
  moreRef: RefObject<HTMLButtonElement | null>;
  onBack?: () => void;
  /** What the card-level Done button explains on hover, so it stays apart from a row's Done. */
  doneTip?: string;
  /** Each action stands only on a card that can take it. */
  onDone?: () => void;
  onSnooze?: (until: string) => void;
  onPriority?: (priority: Priority) => void;
  onHide?: () => void;
  /** Tells the maintenance agent what is wrong with the card. */
  onTell: () => void;
}

const ROW =
  'flex min-h-12 w-full items-center gap-3 rounded-xl px-2 text-left text-[15px] leading-[20px] text-[var(--ink)] outline-none active:bg-[var(--hover)] focus-visible:outline-2 focus-visible:outline-[var(--brand)] disabled:opacity-50 [&>svg]:size-[18px] [&>svg]:shrink-0 [&>svg]:text-[var(--ink-tertiary)]';

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="pt-3">
      <p className="pb-2 text-[13px] leading-[18px] text-[var(--ink-secondary)]">{label}</p>
      {children}
    </div>
  );
}

/** The ways to the thread of a card. */
export function ThreadRows({ link, inBrowser, name = threadWords(inBrowser), onPick }: { link: ThreadLink | null; inBrowser: ThreadLink | null; name?: string; onPick: () => void }) {
  return (
    <>
      {link && (
        <a {...link} className={ROW} onClick={onPick}>
          <ExternalLink aria-hidden />
          {name}
        </a>
      )}
      {inBrowser && (
        <a {...inBrowser} className={ROW} onClick={onPick}>
          <Globe aria-hidden />
          {IN_THE_BROWSER}
        </a>
      )}
    </>
  );
}

/** The head of a card on a phone: the way back, what it is, Done, and everything else behind More. */
export function PhoneCardHead({
  title, meta, headline, level, open, priority, busy, finishing, threadLink, linkName, threadInBrowser = null, thread, more, onMore, moreRef, onBack, doneTip, onDone, onSnooze, onPriority, onHide, onTell,
}: PhoneCardHeadProps) {
  /** Closes the sheet first, so what the action brings up is not under it. */
  const pick = (act: () => void) => () => {
    onMore(false);
    act();
  };

  return (
    <header
      data-card-header
      className="flex min-h-14 shrink-0 items-center gap-1.5 border-b border-[var(--hairline)] py-1 pr-1.5 pl-1 pt-[max(4px,var(--edge-top,env(safe-area-inset-top)))]"
    >
      {onBack && (
        <Button type="button" size="icon" variant="ghost" aria-label="Back to Needs you" className="size-11 shrink-0" onClick={onBack}>
          <ArrowLeft />
        </Button>
      )}
      <div data-card-title-block className={cn('min-w-0 flex-1', !onBack && 'pl-3')}>
        <h2
          data-card-source
          className="line-clamp-2 text-[14px] leading-[18px] text-[var(--ink)]"
          style={{ fontVariationSettings: '"wght" 600' }}
        >
          {title}
        </h2>
        <p data-card-context className="flex min-w-0 items-center gap-1.5 text-[12px] leading-[16px] text-[var(--ink-tertiary)]">
          {open && <SignalMeter level={level} className="h-3" />}
          <span className="truncate">{meta}</span>
        </p>
      </div>
      {open && onDone && (
        <Button
          type="button"
          variant="secondary"
          className="h-11 shrink-0 px-3.5"
          leadingIcon={Check}
          title={doneTip}
          data-action="done"
          loading={finishing}
          disabled={busy}
          onClick={onDone}
        >
          Close
        </Button>
      )}
      <Button
        ref={moreRef}
        type="button"
        size="icon"
        variant="ghost"
        aria-label="More"
        aria-haspopup="dialog"
        aria-expanded={more}
        data-card-more
        className="size-11 shrink-0"
        onClick={() => onMore(true)}
      >
        <Ellipsis />
      </Button>
      <PhoneSheet open={more} title={plainWords(headline)} from={moreRef} onClose={() => onMore(false)}>
        {open && onSnooze && (
          <Group label="Snooze until">
            <div className="grid grid-cols-2 gap-2">
              {SNOOZE_CHOICES.map((choice) => (
                <Button key={choice.label} type="button" variant="secondary" className="h-11 w-full px-2" disabled={busy} onClick={pick(() => onSnooze(choice.until()))}>
                  {choice.label}
                </Button>
              ))}
            </div>
          </Group>
        )}
        {open && onPriority && (
          <Group label="Priority, remembered for this source">
            <div role="radiogroup" aria-label="Priority" className="grid grid-cols-4 gap-2">
              {PRIORITIES.map((value) => (
                <Button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={priority === value}
                  variant={priority === value ? 'primary' : 'secondary'}
                  className="h-11 w-full px-0"
                  disabled={busy}
                  onClick={pick(() => onPriority(value))}
                >
                  {PRIORITY_LABELS[value]}
                </Button>
              ))}
            </div>
          </Group>
        )}
        <div className="-mx-2 pt-3">
          {thread && (
            <button type="button" className={ROW} data-thread-cards onClick={pick(thread.onToggle)}>
              <Layers aria-hidden />
              {thread.filtered ? 'Show the cards of every thread' : `Show the ${thread.count} cards of this thread`}
            </button>
          )}
          <ThreadRows link={threadLink} inBrowser={threadInBrowser} name={linkName} onPick={() => onMore(false)} />
          <button type="button" className={ROW} data-tell-agent onClick={pick(onTell)}>
            <MessageCircle aria-hidden />
            {TELL_AGENT}
          </button>
          {open && onHide && (
            <button type="button" className={ROW} data-action="hide" disabled={busy} onClick={pick(onHide)}>
              <EyeOff aria-hidden />
              Hide this card
            </button>
          )}
        </div>
      </PhoneSheet>
    </header>
  );
}
