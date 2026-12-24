import { WORK_NAME_MAX } from '@dusk/shared';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  ArrowUpRight, CalendarX, ChevronLeft, CircleX, Copy, EyeOff, FolderInput, Info, Merge, MessageCircleWarning, NotebookPen, Pencil, Pin, PinOff, Plus, Split, Unlink, type LucideIcon,
} from 'lucide-react';
import { Menu, MenuItem, useFingers } from '@/components/comms/controls';
import { WRONG_HERE } from '@/components/maintenance/maintenance-words';
import { MenuContent } from '@/components/Menu';
import { DropdownEmpty, DropdownLabel, DropdownSearch, DropdownSeparator, DropdownTrigger } from '@/components/ui/dropdown';
import { safeHttpUrl } from '@/lib/api';
import type { FoundWorkstream, WorkGroup, WorkPlace, WorkstreamDismiss } from '@/lib/types';
import { nameOfPlace, placeName } from '@/lib/workstreams-changes';
import { groupsNamed, otherPlaces, otherWork } from '@/lib/workstreams-list';
import { DISMISS_WORDS, GOES_ON, PLACE_TOOLS, SHARED_PLACE, partWords } from '@/lib/workstreams-words';
import { PLACE_ICONS } from './WorkMarks';

/**
 * What the menu shows. Those behind the first one take its place, so that it works the same with a finger. `place` is
 * about one repository or project of the workstream, `place_to` picks another workstream for it, and `add` brings one in.
 */
export type MenuPage = 'all' | 'move' | 'merge' | 'dismiss' | 'duplicate' | 'place' | 'place_to' | 'add';

export interface OpenMenu {
  kind: 'work' | 'group';
  id: string;
  page: MenuPage;
  /** The ID of the repository or project that it is about. */
  place?: string;
  /** Where it hangs, in the window: under a button, or at the mouse. */
  at: { left: number; top: number; width: number; height: number };
  /** It hangs from the right edge of that place. */
  end: boolean;
  /** Whether a name that is changed from here is typed in the row or in the panel. */
  from: 'row' | 'panel';
}

/** What a person picks in it. */
export type WorkAct =
  | { do: 'rename' | 'context' | 'pin' | 'hide' }
  /** Opens the group of a workstream. Its own line is gone from the list while all in it are pinned. */
  | { do: 'about' }
  | { do: 'move'; groupId: string }
  | { do: 'newGroup'; name: string }
  | { do: 'merge'; into: string }
  | { do: 'dismiss'; how: WorkstreamDismiss }
  /** A repository or project goes to another workstream, or becomes one of its own. */
  | { do: 'place'; place: WorkPlace; into: string }
  | { do: 'alone'; place: WorkPlace }
  /** Something is wrong with it, or with this repository or project of it. The maintenance agent hears what. */
  | { do: 'tell'; place?: WorkPlace };

export interface WorkMenuProps {
  menu: OpenMenu | null;
  groups: readonly WorkGroup[];
  rows: readonly FoundWorkstream[];
  /** What the place that shows it has no room for. */
  without?: readonly ('about' | 'context' | 'pin')[];
  /** Comes before `onAct` once something is picked, and may come again after it. */
  onClose: () => void;
  onAct: (menu: OpenMenu, act: WorkAct) => void;
}

const TITLES = { move: 'Move', merge: 'Merge', dismiss: 'Dismiss', duplicate: 'Part of which one?' };
/** The page that each one comes from. The others come from the first one. */
const BEFORE: Partial<Record<MenuPage, MenuPage>> = { duplicate: 'dismiss', place_to: 'place' };
/** More than so many are found faster by typing. */
const MANY = 60;

/** Everything that can be done with one workstream or one group. */
export function WorkMenu({ menu, groups, rows, without = [], onClose, onAct }: WorkMenuProps) {
  // What it showed stays while it goes away, also the line that took its own workstream out of the list
  const kept = useRef({ menu, groups, rows });
  const serial = useRef(0);
  if (menu && menu !== kept.current.menu) serial.current += 1;
  if (menu) kept.current = { menu, groups, rows };
  const now = kept.current;
  const pick = (act: WorkAct) => {
    // A second press while it goes away does nothing more
    if (!menu) return;
    onClose();
    onAct(menu, act);
  };
  return (
    <Menu open={menu !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DropdownTrigger render={<span aria-hidden className="pointer-events-none fixed" style={now.menu?.at ?? { left: 0, top: 0 }} />} />
      <MenuContent align={now.menu?.end ? 'end' : 'start'} sideOffset={4} collisionPadding={12} className="w-[272px] max-w-[calc(100vw-24px)] max-md:w-[320px]">
        {now.menu && <MenuPages key={serial.current} open={menu !== null} menu={now.menu} groups={now.groups} rows={now.rows} without={without} onAct={pick} />}
      </MenuContent>
    </Menu>
  );
}

/** What stands in the menu, also while it goes away, when it is not `open` any more. */
export function MenuPages({ open, menu, groups, rows, without, onAct }: Required<Pick<WorkMenuProps, 'groups' | 'rows' | 'without'>> & { open: boolean; menu: OpenMenu; onAct: (act: WorkAct) => void }) {
  const [page, setPage] = useState(menu.page);
  const [query, setQuery] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const fingers = useFingers();
  const row = menu.kind === 'work' ? rows.find(({ id }) => id === menu.id) : undefined;
  const group = menu.kind === 'group' ? groups.find(({ id }) => id === menu.id) : undefined;
  const place = row?.places.find(({ id }) => id === menu.place);
  // It may have gone meanwhile, for example in another window
  const name = useRef('');
  name.current = row?.name ?? group?.name ?? name.current;

  const first = useRef(true);
  useEffect(() => {
    // The menu itself takes care of the page it opens with, and a search field of its own focus
    if (first.current) {
      first.current = false;
      return;
    }
    // Whoever picks something as soon as a page is there has the focus elsewhere by then
    if (!open) return;
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => box.current?.querySelector<HTMLElement>('input, [data-work-pick]')?.focus());
    });
    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
    };
  }, [page, open]);

  const go = (to: MenuPage) => {
    setQuery('');
    setPage(to);
  };
  const back = page === menu.page ? null : BEFORE[page] ?? 'all';
  const key = (letter: string) => (fingers ? undefined : letter);
  let index = 0;

  const title = (words: string) => (back
    ? <MenuItem index={index++} icon={ChevronLeft} label={words} closeOnClick={false} data-work-menu-back="" onSelect={() => go(back)} />
    : <DropdownLabel className="truncate">{words}</DropdownLabel>);
  const line = (icon: LucideIcon, label: string, act: WorkAct | MenuPage, shortcut?: string) => (
    <MenuItem
      index={index++}
      icon={icon}
      label={label}
      shortcut={shortcut}
      data-work-pick={typeof act === 'string' ? act : act.do}
      closeOnClick={typeof act !== 'string'}
      onSelect={() => (typeof act === 'string' ? go(act) : onAct(act))}
    />
  );
  /** Enter takes the first one that was found. */
  const search = (placeholder: string, pickFirst: (() => void) | undefined, max?: number) => (
    <DropdownSearch
      value={query}
      onValueChange={setQuery}
      placeholder={placeholder}
      aria-label={placeholder}
      maxLength={max}
      onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing || !query.trim() || !pickFirst) return;
        event.preventDefault();
        pickFirst();
      }}
    />
  );

  const pages = () => {
    if (group) {
      return (
        <>
          {line(Pencil, 'Rename the group', { do: 'rename' }, key('R'))}
          {!without.includes('context') && line(NotebookPen, group.context ? 'Edit context' : 'Add context', { do: 'context' }, key('C'))}
          <DropdownSeparator />
          {line(MessageCircleWarning, WRONG_HERE, { do: 'tell' })}
          {line(EyeOff, 'Hide the group', { do: 'hide' })}
        </>
      );
    }
    if (!row || (!place && (page === 'place' || page === 'place_to'))) return <DropdownEmpty>This one is no longer in the list.</DropdownEmpty>;
    if (place && page === 'place') {
      const url = safeHttpUrl(place.url);
      const shared = place.shared && !place.part;
      return (
        <>
          {title(placeName(place))}
          {line(FolderInput, 'Move to another workstream', 'place_to')}
          {row.places.length > 1 && line(Split, 'Make it a workstream of its own', { do: 'alone', place })}
          {line(MessageCircleWarning, WRONG_HERE, { do: 'tell', place })}
          {(url || shared) && <DropdownSeparator />}
          {url && <MenuItem index={index++} icon={ArrowUpRight} label={`Open in ${PLACE_TOOLS[place.kind]}`} data-work-pick="open" onSelect={() => window.open(url, '_blank', 'noopener')} />}
          {shared && <p className="px-2 pt-1 pb-1.5 text-[12px] leading-[16px] text-[var(--ink-tertiary)]">{SHARED_PLACE}</p>}
        </>
      );
    }
    if (page === 'add') {
      const found = otherPlaces(row, rows, groups, query);
      return (
        <>
          {title(`Add to “${name.current}”`)}
          {search('Find a repository or project', found[0] && (() => onAct({ do: 'place', place: found[0].place, into: row.id })))}
          {found.length === 0 && <DropdownEmpty>{query.trim() ? 'Nothing by that name.' : 'No other workstream has one.'}</DropdownEmpty>}
          {found.slice(0, MANY).map(({ place: other, holder }, at) => (
            <MenuItem
              key={other.id}
              index={index++}
              icon={PLACE_ICONS[other.kind]}
              label={other.name}
              description={partWords(other) ?? undefined}
              hint={holder.name}
              data-work-pick={other.id}
              shortcut={at === 0 && query.trim() ? key('↵') : undefined}
              onSelect={() => onAct({ do: 'place', place: other, into: row.id })}
            />
          ))}
          {found.length > MANY && <p className="px-2 pt-1 pb-1.5 text-[12px] leading-[16px] text-[var(--ink-tertiary)]">{`Type a name to see the other ${found.length - MANY}.`}</p>}
        </>
      );
    }
    if (page === 'move') {
      const typed = query.replace(/\s+/g, ' ').trim();
      const { found, same } = groupsNamed(groups, typed);
      const fresh = typed !== '' && !same;
      const own = typed || without.includes('about') ? undefined : groups.find(({ id }) => id === row.groupId);
      const pick = found[0] ? () => onAct({ do: 'move', groupId: found[0].id }) : fresh ? () => onAct({ do: 'newGroup', name: typed }) : undefined;
      return (
        <>
          {title(`${TITLES.move} “${name.current}” to`)}
          {search('Find or name a group', pick, WORK_NAME_MAX)}
          {found.map(({ id, name: label }, at) => (
            <MenuItem key={id} index={index++} label={label} checked={id === row.groupId} data-work-pick="group" shortcut={at === 0 && typed ? key('↵') : undefined} onSelect={() => onAct({ do: 'move', groupId: id })} />
          ))}
          {fresh && <MenuItem index={index++} icon={Plus} label={`New group “${typed}”`} data-work-pick="new-group" shortcut={found.length === 0 ? key('↵') : undefined} onSelect={() => onAct({ do: 'newGroup', name: typed })} />}
          {own && <DropdownSeparator />}
          {own && line(Info, `About ${own.name}`, { do: 'about' })}
        </>
      );
    }
    if (page === 'merge' || page === 'duplicate' || page === 'place_to') {
      const take = (id: string) => onAct(place && page === 'place_to' ? { do: 'place', place, into: id } : page === 'merge' ? { do: 'merge', into: id } : { do: 'dismiss', how: { why: 'duplicate', of: id } });
      const others = otherWork(row, rows, groups, query, place && nameOfPlace(place));
      return (
        <>
          {title(place && page === 'place_to' ? `${TITLES.move} ${placeName(place)} to` : page === 'merge' ? `${TITLES.merge} “${name.current}” into` : TITLES.duplicate)}
          {search('Find a workstream', others[0] && (() => take(others[0].row.id)))}
          {others.length === 0 && <DropdownEmpty>Nothing by that name.</DropdownEmpty>}
          {others.map(({ row: other, groupName }, at) => (
            <MenuItem key={other.id} index={index++} label={other.name} hint={groupName} data-work-pick={other.id} shortcut={at === 0 && query.trim() ? key('↵') : undefined} onSelect={() => take(other.id)} />
          ))}
        </>
      );
    }
    if (page === 'dismiss') {
      return (
        <>
          {title(`${TITLES.dismiss} “${name.current}”`)}
          <MenuItem index={index++} icon={CalendarX} label={DISMISS_WORDS.out_of_date.label} description={DISMISS_WORDS.out_of_date.line} data-work-pick="out_of_date" onSelect={() => onAct({ do: 'dismiss', how: { why: 'out_of_date' } })} />
          <MenuItem index={index++} icon={Copy} label={DISMISS_WORDS.duplicate.label} description={DISMISS_WORDS.duplicate.line} data-work-pick="duplicate" closeOnClick={false} onSelect={() => go('duplicate')} />
          <MenuItem index={index++} icon={Unlink} label={DISMISS_WORDS.wrong.label} description={DISMISS_WORDS.wrong.line} data-work-pick="wrong" onSelect={() => onAct({ do: 'dismiss', how: { why: 'wrong' } })} />
          <DropdownSeparator />
          <p className="px-2 pt-1 pb-1.5 text-[12px] leading-[16px] text-[var(--ink-tertiary)]">{GOES_ON}</p>
        </>
      );
    }
    return (
      <>
        {line(Pencil, 'Rename', { do: 'rename' }, key('R'))}
        {!without.includes('context') && line(NotebookPen, row.context ? 'Edit context' : 'Add context', { do: 'context' }, key('C'))}
        {!without.includes('pin') && line(row.pinned ? PinOff : Pin, row.pinned ? 'Take the pin off' : 'Pin to the top', { do: 'pin' }, key('P'))}
        {line(FolderInput, 'Move to a group', 'move', key('G'))}
        {line(Merge, 'Merge into another', 'merge', key('M'))}
        <DropdownSeparator />
        {line(MessageCircleWarning, WRONG_HERE, { do: 'tell' })}
        {line(CircleX, 'Dismiss', 'dismiss', key('D'))}
      </>
    );
  };
  return (
    <div
      ref={box}
      data-work-menu={page}
      className="contents"
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' || !back || event.target instanceof HTMLInputElement) return;
        event.preventDefault();
        event.stopPropagation();
        go(back);
      }}
    >
      {pages()}
    </div>
  );
}
