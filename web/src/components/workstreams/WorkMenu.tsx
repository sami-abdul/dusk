import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement, type RefObject } from 'react';
import { ChevronLeft, Eye, EyeOff, FolderInput, Merge, Pencil, Pin, PinOff, Plus } from 'lucide-react';
import { WORK_NAME_MAX } from '@dusk/shared';
import { Menu, MenuItem, useFingers } from '@/components/comms/controls';
import {
  DropdownContent, DropdownEmpty, DropdownLabel, DropdownSearch, DropdownSeparator, DropdownTrigger,
} from '@/components/ui/dropdown';
import type { FoundWorkstream, WorkGroup } from '@/lib/types';
import { matches, sameName } from './work-words';

/** A row that leads on to a list in the same menu. */
const LEADS_ON = "after:text-muted-foreground after:content-['›']";

interface MenuProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The button that opens it. */
  trigger: ReactElement;
}

export interface WorkMenuProps extends MenuProps {
  work: FoundWorkstream;
  groups: readonly WorkGroup[];
  /** Every workstream, to pick the one that this one goes into. */
  workstreams: readonly FoundWorkstream[];
  onRename: () => void;
  onMove: (to: { groupId: string } | { newGroup: string }) => void;
  onMerge: (into: FoundWorkstream) => void;
  onHide: () => void;
  /** Left out where the order does not matter, as in setup. */
  onPin?: () => void;
}

/**
 * What can be done with a workstream. "Move to a group" and "Merge into another" show their list in the
 * same menu: the first row leads back, and a field finds the others.
 */
export function WorkMenu({
  work, groups, workstreams, open, onOpenChange, trigger, onRename, onMove, onMerge, onHide, onPin,
}: WorkMenuProps) {
  const [wasOpen, setWasOpen] = useState(open);
  const [list, setList] = useState<'move' | 'merge' | null>(null);
  const [typed, setTyped] = useState('');
  // It opens on what can be done, whatever list it was closed on. That one stays until the menu is gone.
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setList(null);
      setTyped('');
    }
  }

  const fingers = useFingers();
  const moveRow = useRef<HTMLDivElement>(null);
  const mergeRow = useRef<HTMLDivElement>(null);
  const backRow = useRef<HTMLDivElement>(null);
  const firstFound = useRef<HTMLDivElement>(null);
  /** Where the keyboard goes on once the other list is there. */
  const goesOn = useRef<RefObject<HTMLDivElement | null> | null>(null);
  useEffect(() => {
    goesOn.current?.current?.focus({ preventScroll: true });
    goesOn.current = null;
  }, [list]);
  const show = (next: 'move' | 'merge') => {
    // The field takes the keyboard by itself, but on a phone its keys would lie over the list.
    goesOn.current = fingers ? backRow : null;
    setTyped('');
    setList(next);
  };
  const back = () => {
    goesOn.current = list === 'merge' ? mergeRow : moveRow;
    setList(null);
  };
  const inField = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    const leaves = !typed && (event.key === 'Backspace' || event.key === 'ArrowLeft');
    if (!leaves && event.key !== 'ArrowDown' && event.key !== 'Enter') return;
    event.preventDefault();
    event.stopPropagation();
    // The row that leads back is the first of the menu, but not what was looked for. Enter only goes to the
    // first row found, so nothing is moved or merged before it was seen lit.
    if (leaves) back();
    else firstFound.current?.focus();
  };

  const name = typed.trim();
  // A hidden group is not on offer, except to somebody who types its name and would make a second one.
  const found = groups.filter((group) => (group.hidden ? sameName(group.name, name) : matches(group.name, name)));
  const isNew = name !== '' && !groups.some((group) => sameName(group.name, name));
  const seen = new Set(groups.filter((group) => !group.hidden).map((group) => group.id));
  const others = workstreams.filter((one) => one.id !== work.id && !one.hidden && seen.has(one.groupId));
  const foundOthers = others.filter((one) => matches(one.name, name));
  const inOrder = groups.map((group) => ({ group, rows: foundOthers.filter((one) => one.groupId === group.id) })).filter(({ rows }) => rows.length > 0);
  const orderedOthers = inOrder.flatMap(({ rows }) => rows);
  const current = found.findIndex((group) => group.id === work.groupId);
  const pin = onPin ? 1 : 0;

  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      <DropdownTrigger render={trigger} />
      <DropdownContent align="end" className="w-64" collisionPadding={12} checkedIndex={list === 'move' && current >= 0 ? current + 1 : undefined}>
        {list === null ? (
          <div key="all" className="contents">
            <MenuItem index={0} icon={Pencil} label="Rename" onSelect={onRename} />
            {onPin && <MenuItem index={1} icon={work.pinned ? PinOff : Pin} label={work.pinned ? 'Take the pin off' : 'Pin to the top'} onSelect={onPin} />}
            <MenuItem ref={moveRow} index={1 + pin} icon={FolderInput} label="Move to a group" className={LEADS_ON} closeOnClick={false} onSelect={() => show('move')} />
            {others.length > 0 && (
              <MenuItem ref={mergeRow} index={2 + pin} icon={Merge} label="Merge into another" className={LEADS_ON} closeOnClick={false} onSelect={() => show('merge')} />
            )}
            <DropdownSeparator />
            <MenuItem index={(others.length > 0 ? 3 : 2) + pin} icon={work.hidden ? Eye : EyeOff} label={work.hidden ? 'Show again' : 'Hide'} onSelect={onHide} />
          </div>
        ) : (
          <div key={list} className="contents" data-work-list={list}>
            <MenuItem
              ref={backRow}
              index={0}
              icon={ChevronLeft}
              label={list === 'move' ? `Move “${work.name}” to` : `Merge “${work.name}” into`}
              aria-label={`${list === 'move' ? `Move “${work.name}” to a group` : `Merge “${work.name}” into another`}. Go back`}
              closeOnClick={false}
              onSelect={back}
            />
            <DropdownSearch
              className="mt-0"
              value={typed}
              onValueChange={setTyped}
              placeholder={list === 'move' ? 'Find or name a group' : 'Find a workstream'}
              aria-label={list === 'move' ? 'Find or name a group' : 'Find a workstream'}
              maxLength={WORK_NAME_MAX}
              autoFocus={!fingers}
              onKeyDown={inField}
            />
            {list === 'move' && found.map((group, i) => (
              <MenuItem
                key={group.id}
                ref={i === 0 ? firstFound : undefined}
                index={i + 1}
                label={group.hidden ? `${group.name} (hidden)` : group.name}
                checked={group.id === work.groupId}
                onSelect={() => { if (group.id !== work.groupId) onMove({ groupId: group.id }); }}
              />
            ))}
            {list === 'move' && isNew && (
              <MenuItem
                ref={found.length ? undefined : firstFound}
                index={found.length + 1}
                icon={Plus}
                label={`New group “${name}”`}
                onSelect={() => onMove({ newGroup: name })}
              />
            )}
            {list === 'merge' && inOrder.map(({ group, rows }) => (
              <div key={group.id} role="group" aria-label={group.name} className="contents">
                <DropdownLabel aria-hidden="true" className="truncate pb-1">{group.name}</DropdownLabel>
                {rows.map((one) => {
                  const at = orderedOthers.indexOf(one);
                  return <MenuItem key={one.id} ref={at === 0 ? firstFound : undefined} index={at + 1} label={one.name} onSelect={() => onMerge(one)} />;
                })}
              </div>
            ))}
            {list === 'merge' && !inOrder.length && <DropdownEmpty>No workstream has this in its name.</DropdownEmpty>}
          </div>
        )}
      </DropdownContent>
    </Menu>
  );
}

/** What can be done with a group. */
export function GroupMenu({ group, open, onOpenChange, trigger, onRename, onHide }: MenuProps & {
  group: WorkGroup;
  onRename: () => void;
  onHide: () => void;
}) {
  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      <DropdownTrigger render={trigger} />
      <DropdownContent align="end" className="w-52" collisionPadding={12}>
        <MenuItem index={0} icon={Pencil} label="Rename the group" onSelect={onRename} />
        <MenuItem index={1} icon={group.hidden ? Eye : EyeOff} label={group.hidden ? 'Show the group' : 'Hide the group'} onSelect={onHide} />
      </DropdownContent>
    </Menu>
  );
}
