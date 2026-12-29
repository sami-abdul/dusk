import { useImperativeHandle, useRef, useState, type KeyboardEvent, type Ref } from 'react';
import { LoaderCircle, PanelRight, RefreshCw, Search, X } from 'lucide-react';
import { Button, TabsItem, useTabSize } from '@/components/comms/controls';
import { Tabs } from '@/components/ui/tabs';
import { fullMoment, readWords } from '@/lib/comms-words';
import { isInsideT3 } from '@/lib/inside-t3';
import { WORK_TABS, type WorkTab } from '@/lib/workstreams-list';
import { STANDING_WORDS } from '@/lib/workstreams-words';
import { tabLabel } from './PanelParts';
import { SearchField } from './SearchField';

export const WORK_TAB_PREFIX = 'work-tab';
const TAB_WORDS: Record<WorkTab, string> = { all: 'All', needs_you: STANDING_WORDS.needs_you, done: STANDING_WORDS.done, moving: STANDING_WORDS.moving, waiting: STANDING_WORDS.waiting };

export interface WorkTitleBarProps {
  tab: WorkTab;
  counts: Record<WorkTab, number>;
  onTab: (tab: WorkTab) => void;
  query: string;
  onQuery: (query: string) => void;
  /** Goes from the search to the list. */
  onSearched: () => void;
  /** Opens the field where it is behind a button, and puts the cursor in it. */
  searchRef: Ref<{ focus: () => void }>;
  /** When GitHub, Linear and Plane were last read. Left out while none of them is connected: the threads come by themselves. */
  checkedAt?: string | null;
  nowMs: number;
  checking: boolean;
  onCheck: (() => void) | null;
  /** The work is being sorted again while the list stands there. */
  looking: { short: string; long: string } | null;
  /** Title and tabs in two rows, where there is no room for one. */
  stacked: boolean;
  /** Nothing is listed yet, so there is nothing to narrow down. */
  bare: boolean;
  /** A page lies over this one, so nothing here can be reached. */
  inert?: boolean;
  /** Opens the panel where it lies over the page. */
  panel: { label: string; open: boolean; onPress: () => void } | null;
}

/** What this page is, which workstreams it shows, and how fresh it is. */
export function WorkTitleBar({
  tab, counts, onTab, query, onQuery, onSearched, searchRef, checkedAt, nowMs, checking, onCheck, looking, stacked, bare, inert, panel,
}: WorkTitleBarProps) {
  const field = useRef<HTMLInputElement>(null);
  const [searching, setSearching] = useState(false);
  const tabSize = useTabSize();
  const asked = searching || query !== '';

  const open = () => {
    setSearching(true);
    field.current?.focus();
    field.current?.select();
  };
  useImperativeHandle(searchRef, () => ({ focus: open }), []);
  const close = () => {
    onQuery('');
    setSearching(false);
    field.current?.blur();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (query) onQuery('');
      else close();
    } else if (event.key === 'Enter' || event.key === 'ArrowDown') {
      event.preventDefault();
      onSearched();
    }
  };
  const search = (className: string, autoFocus = false) => (
    <SearchField label="Search workstreams, tasks and people" placeholder="Search" hint="/" value={query} onChange={onQuery} onKeyDown={onKeyDown} inputRef={field} autoFocus={autoFocus} className={className} />
  );
  const title = (
    <h1 className="shrink-0 text-[17px] leading-none text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>Workstreams</h1>
  );
  // It stands at the open end of its row, so that nothing else moves when it comes and goes
  const busy = looking && (
    <span role="status" data-work-looking title={looking.long} className="flex min-w-0 items-center gap-1.5 text-[12px] leading-[16px] text-[var(--ink-secondary)]">
      <LoaderCircle className="size-[13px] shrink-0 animate-spin motion-reduce:animate-none" strokeWidth={1.8} aria-hidden />
      <span aria-hidden className="truncate">{looking.short}</span>
      <span className="sr-only">{looking.long}</span>
    </span>
  );
  const freshness = (
    <div data-work-read className="flex min-w-0 items-center gap-0.5">
      {stacked && busy ? busy : checkedAt !== undefined && (
        <span title={fullMoment(checkedAt) || undefined} className={`min-w-0 truncate text-[12px] leading-[16px] text-[var(--ink-tertiary)] ${stacked ? 'max-[359px]:hidden' : isInsideT3() ? 'max-[1004px]:hidden' : 'max-[1240px]:hidden'}`}>
          {checking ? 'Reading your tools' : stacked ? readWords(checkedAt, nowMs).replace(/^Last checked /, '') : readWords(checkedAt, nowMs)}
        </span>
      )}
      {onCheck && (
        <Button type="button" variant="ghost" leadingIcon={RefreshCw} loading={checking} disabled={checking} data-work-check title="Read GitHub, Linear and Plane now" onClick={onCheck}>
          Check now
        </Button>
      )}
    </div>
  );
  const tabs = !bare && (
    <Tabs size={tabSize} aria-label="Workstreams to show" idPrefix={WORK_TAB_PREFIX} selectedIndex={WORK_TABS.indexOf(tab)} onSelect={(index) => onTab(WORK_TABS[index] ?? 'all')}>
      {WORK_TABS.map((key, index) => (
        <TabsItem key={key} index={index} {...tabLabel(TAB_WORDS[key], counts[key], key === 'done')} data-tab={key} data-count={counts[key]} />
      ))}
    </Tabs>
  );
  const peek = panel && (
    <Button type="button" size="icon-compact" variant="ghost" data-work-peek aria-label={panel.label} title={panel.label} aria-expanded={panel.open} active={panel.open} onClick={panel.onPress}>
      <PanelRight />
    </Button>
  );

  if (!stacked) {
    return (
      <div data-work-title inert={inert} className="flex h-[52px] shrink-0 items-center gap-4 border-b border-[var(--hairline)] pr-3 pl-5">
        {title}
        <div className="flex shrink-0">{tabs}</div>
        <div className="flex min-w-0 flex-1 items-center justify-end gap-2.5">
          {busy}
          {!bare && search('w-[168px] min-w-[110px] shrink')}
          {freshness}
          {peek}
        </div>
      </div>
    );
  }
  return (
    <div data-work-title inert={inert} className="shrink-0 px-3 pt-1">
      {asked && !bare ? (
        <div className="flex h-12 items-center gap-1.5">
          {search('min-w-0 flex-1', true)}
          <Button type="button" size="icon-compact" variant="ghost" aria-label="Close the search" onClick={close}><X /></Button>
        </div>
      ) : (
        <div className="flex h-12 items-center justify-between gap-2 pl-1">
          {title}
          <div className="-mr-2 flex min-w-0 items-center gap-0.5">
            {freshness}
            {!bare && <Button type="button" size="icon-compact" variant="ghost" data-work-search aria-label="Search" onClick={() => setSearching(true)}><Search /></Button>}
            {peek}
          </div>
        </div>
      )}
      {/* The room above and below is what a finger hits around a tab, and a strip that scrolls would cut it off */}
      {!bare && <div className="-my-1 flex overflow-x-auto py-1 [scrollbar-width:none]">{tabs}</div>}
    </div>
  );
}
