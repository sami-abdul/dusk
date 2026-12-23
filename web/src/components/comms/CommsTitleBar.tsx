import { CloudOff, RefreshCw } from 'lucide-react';
import { ToneBadge } from '@/components/ToneBadge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsItem } from '@/components/ui/tabs';
import { PEOPLE_TABS, type PeopleTab } from '@/lib/comms-people';
import { fullMoment, readWords } from '@/lib/comms-words';
import { cn } from '@/lib/utils';

export const TAB_LABELS: Record<PeopleTab, string> = { waiting_on_you: 'Waiting on you', drafts: 'Drafts', all: 'All' };
export const TAB_PREFIX = 'comms-tab';

export interface CommsTitleBarProps {
  tab: PeopleTab;
  counts: Record<PeopleTab, number>;
  onTab: (tab: PeopleTab) => void;
  /** When the messages were last read from the accounts. */
  readAt: string;
  nowMs: number;
  offline: boolean;
  syncing: boolean;
  onSync?: () => void;
  /** Title and tabs in two rows, on a phone. */
  stacked: boolean;
}

/** What this screen is, who is on it, and how fresh it is. */
export function CommsTitleBar({ tab, counts, onTab, readAt, nowMs, offline, syncing, onSync, stacked }: CommsTitleBarProps) {
  const read = readWords(readAt, nowMs);
  const freshness = offline ? (
    <ToneBadge
      tone="high"
      data-comms-offline
      title={`The server does not answer. This is what it showed at ${fullMoment(readAt)}.`}
      icon={<CloudOff className="size-3" strokeWidth={2} aria-hidden />}
    >
      Offline
    </ToneBadge>
  ) : (
    <Button
      type="button"
      size="compact"
      variant="ghost"
      data-comms-read
      aria-label={syncing ? 'Reading the messages' : `${read}. Read again`}
      title={fullMoment(readAt)}
      disabled={syncing || !onSync}
      onClick={onSync}
      className="-mr-2 disabled:opacity-100"
    >
      <span className="inline-flex items-center gap-1.5 text-[12px] leading-[16px] text-[var(--ink-tertiary)]">
        {syncing ? 'Reading' : read}
        <RefreshCw className={cn('size-3', syncing && 'motion-safe:animate-spin')} strokeWidth={2} aria-hidden />
      </span>
    </Button>
  );
  const tabs = (
    <Tabs
      size="compact"
      aria-label="People to show"
      idPrefix={TAB_PREFIX}
      data-waiting-count={counts.waiting_on_you}
      selectedIndex={PEOPLE_TABS.indexOf(tab)}
      onSelect={(index) => onTab(PEOPLE_TABS[index] ?? 'waiting_on_you')}
    >
      {PEOPLE_TABS.map((key, index) => (
        <TabsItem key={key} index={index} label={`${TAB_LABELS[key]} ${counts[key]}`} data-tab={key} data-count={counts[key]} />
      ))}
    </Tabs>
  );
  const title = (
    <h1 className="text-[17px] leading-none text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>
      Comms
    </h1>
  );

  return stacked ? (
    <div data-comms-title className="shrink-0 px-3 pt-2.5">
      <div className="flex h-8 items-center justify-between gap-2 pl-1">
        {title}
        {freshness}
      </div>
      <div className="mt-1 flex">{tabs}</div>
    </div>
  ) : (
    <div data-comms-title className="flex h-[52px] shrink-0 items-center gap-5 border-b border-[var(--hairline)] pr-5 pl-5">
      {title}
      <div className="flex min-w-0 flex-1">{tabs}</div>
      {freshness}
    </div>
  );
}
