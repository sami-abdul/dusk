import { useMemo, useRef, type ReactNode, type Ref } from 'react';
import { ChevronDown, MessagesSquare, Search, X } from 'lucide-react';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { MenuContent } from '@/components/Menu';
import { DropdownLabel, DropdownSeparator, DropdownTrigger } from '@/components/ui/dropdown';
import { useFluidHover } from '@/hooks/use-fluid-hover';
import type { ChannelFilter, CommsChannelGroup, PeopleSort, PersonHit } from '@/lib/comms-people';
import type { IconComponent } from '@/lib/icon-context';
import { cn } from '@/lib/utils';
import { channelMark } from './channels';
import { Button, Menu, MenuItem, useFingers } from './controls';
import { PersonRow } from './PersonRow';

const SORTS: { value: PeopleSort; label: string; hint: string }[] = [
  { value: 'newest', label: 'Newest', hint: 'Newest first' },
  { value: 'longest_wait', label: 'Longest wait', hint: 'Longest wait first' },
];

/** A workspace has a dot in the sidebar, and the same one here. */
const WorkspaceDot: IconComponent = ({ size = 16, className }) => (
  <span className={cn('flex items-center justify-center', className)} style={{ width: size, height: size }}>
    <span className="size-1.5 rounded-full bg-[var(--hairline-strong)]" />
  </span>
);

export interface PeopleColumnProps {
  hits: readonly PersonHit[];
  openPersonId: string | null;
  nowMs: number;
  query: string;
  onQuery: (value: string) => void;
  sort: PeopleSort;
  onSort: (sort: PeopleSort) => void;
  channel: ChannelFilter;
  channels: readonly { channel: CommsChannelGroup; count: number }[];
  onChannel: (channel: ChannelFilter) => void;
  workspace: string;
  workspaces: readonly { id: string; label: string }[];
  onWorkspace?: (workspace: string) => void;
  inNeedsYou: ReadonlySet<string>;
  onOpen: (hit: PersonHit) => void;
  /** Enter in the search: opens the first hit for the words as they stand, also before the rows show it. */
  onOpenFirst: () => void;
  /** Shown in place of the rows. */
  empty: ReactNode;
  /** The tab whose people these are, for assistive technology. */
  panelId: string;
  tabId: string;
  listRef?: Ref<HTMLDivElement>;
}

/** The left column: find a person, narrow the list down, open them. */
export function PeopleColumn({
  hits, openPersonId, nowMs, query, onQuery, sort, onSort, channel, channels, onChannel,
  workspace, workspaces, onWorkspace, inNeedsYou, onOpen, onOpenFirst, empty, panelId, tabId, listRef,
}: PeopleColumnProps) {
  const fingers = useFingers();
  const rowsRef = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(rowsRef, { axis: 'y' });
  const shownChannels = channels.filter((entry) => entry.count > 0 || entry.channel === channel);
  const everyone = workspaces.length > 1 && workspace === 'all';
  const labelOf = useMemo(() => new Map(workspaces.map(({ id, label }) => [id, label])), [workspaces]);
  const sharedNames = useMemo(() => {
    const seen = new Set<string>();
    const shared = new Set<string>();
    for (const { person } of hits) (seen.has(person.name) ? shared : seen).add(person.name);
    return shared;
  }, [hits]);

  const channelIndex = channel === 'all' ? 0 : shownChannels.findIndex((entry) => entry.channel === channel) + 1;
  const workspaceStart = shownChannels.length + 1;
  const workspaceIndex = workspace === 'all' ? 0 : workspaces.findIndex(({ id }) => id === workspace) + 1;
  const active = [
    channel !== 'all' ? channel : null,
    workspace !== 'all' && onWorkspace ? labelOf.get(workspace) ?? null : null,
  ].filter((label): label is string => Boolean(label));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-3 pt-3 pb-1.5">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--ink-tertiary)]" aria-hidden />
          <input
            type="text"
            inputMode="search"
            enterKeyHint="search"
            autoComplete="off"
            aria-label="Search people and messages"
            data-comms-search
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Enter') {
                event.preventDefault();
                onOpenFirst();
              } else if (event.key === 'Escape' && query) {
                event.preventDefault();
                event.stopPropagation();
                onQuery('');
              } else if (event.key === 'ArrowDown') {
                event.preventDefault();
                rowsRef.current?.querySelector<HTMLElement>('[data-comms-row]')?.focus();
              }
            }}
            placeholder="Search people and messages"
            className={cn(
              'w-full rounded-lg border border-[var(--hairline)] bg-[var(--surface-raised)] pl-8 text-[12.5px] text-ellipsis text-[var(--ink)] outline-none transition-[border-color,box-shadow] placeholder:text-[var(--ink-muted)] focus:border-[var(--brand)] focus:shadow-[0_0_0_3px_var(--brand-soft)] pointer-coarse:text-[16px]',
              fingers ? 'h-11 pr-11' : 'h-8 pr-8'
            )}
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => onQuery('')}
              className={cn(
                'absolute top-1/2 flex -translate-y-1/2 items-center justify-center rounded-md text-[var(--ink-tertiary)] outline-none hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand)]',
                fingers ? 'right-0 size-11' : 'right-1.5 size-6'
              )}
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>

        <div className={cn('-ml-1 flex items-center justify-between gap-1', fingers ? '-mb-1.5' : 'mt-1.5')}>
          <Menu>
            <DropdownTrigger
              render={
                <Button type="button" variant="ghost" trailingIcon={ChevronDown} data-comms-filters className="min-w-0">
                  <span className="truncate">{active.length > 0 ? active.join(', ') : 'Filters'}</span>
                </Button>
              }
            />
            <MenuContent
              align="start"
              className="w-60"
              collisionPadding={12}
              checkedIndices={onWorkspace && workspaces.length > 1 ? [channelIndex, workspaceStart + workspaceIndex] : [channelIndex]}
            >
              <DropdownLabel>Channel</DropdownLabel>
              <MenuItem index={0} icon={MessagesSquare} label="All channels" checked={channel === 'all'} onSelect={() => onChannel('all')} />
              {shownChannels.map((entry, i) => (
                <MenuItem
                  key={entry.channel}
                  index={i + 1}
                  icon={channelMark(entry.channel)}
                  label={`${entry.channel} ${entry.count}`}
                  data-channel-filter={entry.channel}
                  checked={channel === entry.channel}
                  onSelect={() => onChannel(entry.channel)}
                />
              ))}
              {onWorkspace && workspaces.length > 1 && (
                <>
                  <DropdownSeparator />
                  <DropdownLabel>Workspace</DropdownLabel>
                  <MenuItem index={workspaceStart} icon={WorkspaceDot} label="All workspaces" checked={workspace === 'all'} onSelect={() => onWorkspace('all')} />
                  {workspaces.map((entry, i) => (
                    <MenuItem
                      key={entry.id}
                      index={workspaceStart + 1 + i}
                      icon={WorkspaceDot}
                      label={entry.label}
                      data-workspace-filter={entry.id}
                      checked={workspace === entry.id}
                      onSelect={() => onWorkspace(entry.id)}
                    />
                  ))}
                </>
              )}
            </MenuContent>
          </Menu>

          <Menu>
            <DropdownTrigger
              render={
                <Button type="button" variant="ghost" trailingIcon={ChevronDown} data-comms-sort={sort}>
                  {SORTS.find(({ value }) => value === sort)?.label ?? 'Newest'}
                </Button>
              }
            />
            <MenuContent align="end" className="w-48" collisionPadding={12} checkedIndex={SORTS.findIndex(({ value }) => value === sort)}>
              <DropdownLabel>Order</DropdownLabel>
              {SORTS.map(({ value, hint }, i) => (
                <MenuItem key={value} index={i} label={hint} checked={value === sort} onSelect={() => onSort(value)} />
              ))}
            </MenuContent>
          </Menu>
        </div>
      </div>

      <div
        ref={listRef}
        id={panelId}
        role="tabpanel"
        aria-labelledby={tabId}
        data-comms-list
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3"
      >
        {hits.length === 0 ? (
          empty
        ) : (
          <div ref={rowsRef} {...hover.handlers} className="relative flex flex-col gap-px">
            <FluidHoverHighlight hover={hover} className="rounded-xl" />
            {hits.map((hit, index) => (
              <PersonRow
                key={hit.person.id}
                hit={hit}
                index={index}
                selected={hit.person.id === openPersonId}
                nowMs={nowMs}
                query={query}
                sort={sort}
                inNeedsYou={inNeedsYou}
                workspaceLabel={everyone && sharedNames.has(hit.person.name) ? labelOf.get(hit.person.workspace) ?? null : null}
                registerItem={hover.registerItem}
                onOpen={onOpen}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
