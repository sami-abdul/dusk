import { Check, Ellipsis, ExternalLink, EyeOff, Globe } from 'lucide-react';
import { Button, Menu, MenuItem } from '@/components/comms/controls';
import type { PhoneCardHeadProps } from '@/components/inbox/PhoneCardHead';
import { MenuContent } from '@/components/Menu';
import { SignalMeter } from '@/components/SignalMeter';
import { DropdownLabel, DropdownSeparator, DropdownTrigger } from '@/components/ui/dropdown';
import { follow, IN_THE_BROWSER, threadWords } from '@/lib/open-in-t3';
import { PRIORITIES, PRIORITY_LABELS, SNOOZE_CHOICES } from './card-actions';

export type SideCardHeadProps = Pick<
  PhoneCardHeadProps,
  'title' | 'meta' | 'stale' | 'level' | 'open' | 'priority' | 'busy' | 'finishing' | 'threadLink' | 'threadInBrowser' | 'more' | 'onMore' | 'onDone' | 'onSnooze' | 'onPriority' | 'onHide'
> & {
  /** The keys of the card work now, so the menu names them. */
  keys: boolean;
};

/** The head of a card in a narrow column: what it is, Done, and everything else behind More, all in one line. */
export function SideCardHead({
  title, meta, stale = false, level, open, priority, busy, finishing, threadLink, threadInBrowser = null, more, onMore, onDone, onSnooze, onPriority, onHide, keys,
}: SideCardHeadProps) {
  const links = [
    ...(threadLink ? [{ label: threadWords(threadInBrowser), icon: ExternalLink, link: threadLink }] : []),
    ...(threadInBrowser ? [{ label: IN_THE_BROWSER, icon: Globe, link: threadInBrowser }] : []),
  ];
  const firstSnooze = links.length;
  const firstPriority = firstSnooze + (onSnooze ? SNOOZE_CHOICES.length : 0);
  const last = firstPriority + (onPriority ? PRIORITIES.length : 0);
  return (
    <header data-card-header className="flex min-h-11 shrink-0 items-center gap-1.5 border-b border-[var(--hairline)] py-1 pr-2 pl-3">
      <div data-card-title-block className="min-w-0 flex-1">
        <h2
          data-card-source
          title={title}
          className="truncate text-[13.5px] leading-[18px] text-[var(--ink)]"
          style={{ fontVariationSettings: '"wght" 600' }}
        >
          {title}
        </h2>
        <p data-card-context className="flex min-w-0 items-center gap-1.5 text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">
          {open && <SignalMeter level={level} className="h-3" />}
          <span className="truncate tabular-nums" title={meta}>{meta}</span>
          {stale && <strong className="shrink-0 text-[var(--u-high-ink)]">Out of date</strong>}
        </p>
      </div>
      {open && onDone && (
        <Button type="button" variant="secondary" leadingIcon={Check} data-action="done" loading={finishing} disabled={busy} className="shrink-0" onClick={onDone}>
          Done
        </Button>
      )}
      {(open || links.length > 0) && (
        <Menu open={more} onOpenChange={onMore}>
          <DropdownTrigger
            render={
              <Button type="button" size="icon-compact" variant="ghost" aria-label="More" title="More" data-card-more className="shrink-0">
                <Ellipsis />
              </Button>
            }
          />
          <MenuContent align="end" checkedIndex={open && onPriority ? firstPriority + PRIORITIES.indexOf(priority) : undefined}>
            {links.map(({ label, icon, link }, at) => <MenuItem key={label} index={at} icon={icon} label={label} onSelect={() => follow(link)} />)}
            {open && (
              <>
                {onSnooze && (
                  <>
                    <DropdownLabel>Snooze until</DropdownLabel>
                    {SNOOZE_CHOICES.map((choice, at) => (
                      <MenuItem key={choice.label} index={firstSnooze + at} label={choice.label} disabled={busy} onSelect={() => onSnooze(choice.until())} />
                    ))}
                  </>
                )}
                {onPriority && (
                  <>
                    <DropdownLabel>Priority, remembered for this source</DropdownLabel>
                    {PRIORITIES.map((value, at) => (
                      <MenuItem key={value} index={firstPriority + at} label={PRIORITY_LABELS[value]} checked={priority === value} disabled={busy} onSelect={() => onPriority(value)} />
                    ))}
                  </>
                )}
                {onHide && (
                  <>
                    <DropdownSeparator />
                    <MenuItem index={last} icon={EyeOff} label="Hide this card" shortcut={keys ? 'X' : undefined} disabled={busy} data-action="hide" onSelect={onHide} />
                  </>
                )}
              </>
            )}
          </MenuContent>
        </Menu>
      )}
    </header>
  );
}
