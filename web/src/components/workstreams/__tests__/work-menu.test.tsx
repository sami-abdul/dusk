import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MenuItem } from '@/components/comms/controls';
import { byType, call, findAll, mount, stubWindow, unmountAll, type Mounted } from '@/components/onboarding/__tests__/harness';
import { DropdownContent, DropdownEmpty, DropdownSearch } from '@/components/ui/dropdown';
import { GroupMenu, WorkMenu, type WorkMenuProps } from '../WorkMenu';
import { WorkNameField } from '../WorkNameField';
import { foundWork, group, workstream } from './found-work';

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  stubWindow();
});
afterEach(async () => {
  await unmountAll();
  vi.unstubAllGlobals();
});

const items = (screen: Mounted) => findAll(screen.view(), (el) => el.type === MenuItem).map((el) => el.props);
const labels = (screen: Mounted) => items(screen).map((item) => item.label);
const item = (screen: Mounted, label: string) => {
  const found = items(screen).find((one) => one.label === label);
  if (!found) throw new Error(`No row ${label} in ${labels(screen).join(', ')}`);
  return found;
};
const pick = (screen: Mounted, label: string) => call(item(screen, label).onSelect);

describe('the menu of a workstream', () => {
  const work = foundWork({
    groups: [group('g1', 'Northwind'), group('g2', 'Studio'), group('g3', 'Old', { hidden: true })],
    workstreams: [
      workstream('w1', 'g1', 'Online store'), workstream('w2', 'g1', 'Billing'), workstream('w3', 'g2', 'Website relaunch'),
      workstream('w4', 'g2', 'Hiring', { hidden: true }), workstream('w5', 'g3', 'Attic'),
    ],
  });
  const onRename = vi.fn();
  const onMove = vi.fn();
  const onMerge = vi.fn();
  const onHide = vi.fn();
  beforeEach(() => vi.clearAllMocks());

  const open = async (more: Partial<WorkMenuProps> = {}) => {
    const box = { set: (_open: boolean): void => undefined };
    const screen = await mount(() => {
      const [isOpen, setOpen] = useState(true);
      box.set = setOpen;
      return WorkMenu({
        work: work.workstreams[0], groups: work.groups, workstreams: work.workstreams, open: isOpen, onOpenChange: setOpen,
        trigger: <button type="button" />, onRename, onMove, onMerge, onHide, ...more,
      });
    });
    return { screen, box };
  };
  const search = (screen: Mounted) => byType(screen.view(), DropdownSearch);
  const typeIn = (screen: Mounted, text: string) => call(search(screen).onValueChange, text);
  const pressIn = async (screen: Mounted, key: string) => {
    const seen = { prevented: false, stopped: false };
    await call(search(screen).onKeyDown, {
      key, nativeEvent: { isComposing: false }, preventDefault: () => { seen.prevented = true; }, stopPropagation: () => { seen.stopped = true; },
    });
    return seen.prevented && seen.stopped;
  };

  it('says what can be done, and only what makes sense', async () => {
    const { screen } = await open();
    expect(labels(screen)).toEqual(['Rename', 'Move to a group', 'Merge into another', 'Hide']);
    // The arrows of the menu go by these numbers, so none may be missing or there twice.
    expect(items(screen).map((one) => one.index)).toEqual([0, 1, 2, 3]);
    await pick(screen, 'Rename');
    await pick(screen, 'Hide');
    expect([onRename, onHide].map((fn) => fn.mock.calls.length)).toEqual([1, 1]);
    const only = await open({ workstreams: [work.workstreams[0], work.workstreams[3], work.workstreams[4]] });
    expect(labels(only.screen)).toEqual(['Rename', 'Move to a group', 'Hide']);
    expect(items(only.screen).map((one) => one.index)).toEqual([0, 1, 2]);
    const pinned = await open({ work: { ...work.workstreams[0], pinned: true, hidden: true }, onPin: vi.fn() });
    expect(labels(pinned.screen)).toEqual(['Rename', 'Take the pin off', 'Move to a group', 'Merge into another', 'Show again']);
    expect(items(pinned.screen).map((one) => one.index)).toEqual([0, 1, 2, 3, 4]);
  });

  it('moves it to a group from a list in the same menu, or to a new one by its name', async () => {
    const { screen } = await open();
    await pick(screen, 'Move to a group');
    expect(labels(screen)).toEqual(['Move “Online store” to', 'Northwind', 'Studio']);
    expect(item(screen, 'Northwind').checked).toBe(true);
    expect(byType(screen.view(), DropdownContent).checkedIndex).toBe(1);
    // Where it is already is no move.
    await pick(screen, 'Northwind');
    expect(onMove).not.toHaveBeenCalled();
    await pick(screen, 'Studio');
    expect(onMove).toHaveBeenLastCalledWith({ groupId: 'g2' });
    await typeIn(screen, ' Harbour ');
    expect(labels(screen)).toEqual(['Move “Online store” to', 'New group “Harbour”']);
    await pick(screen, 'New group “Harbour”');
    expect(onMove).toHaveBeenLastCalledWith({ newGroup: 'Harbour' });
    // A name that is there, in any case, is that group and not a second one. This also finds a hidden one.
    await typeIn(screen, 'studio');
    expect(labels(screen)).toEqual(['Move “Online store” to', 'Studio']);
    await typeIn(screen, 'ol');
    expect(labels(screen)).toEqual(['Move “Online store” to', 'New group “ol”']);
    await typeIn(screen, 'old');
    expect(labels(screen)).toEqual(['Move “Online store” to', 'Old (hidden)']);
  });

  it('merges it into another one, found by name and listed under its group, and never into a hidden one', async () => {
    const { screen } = await open();
    await pick(screen, 'Merge into another');
    expect(labels(screen)).toEqual(['Merge “Online store” into', 'Billing', 'Website relaunch']);
    expect(items(screen).map((one) => one.index)).toEqual([0, 1, 2]);
    await typeIn(screen, 'web');
    expect(labels(screen)).toEqual(['Merge “Online store” into', 'Website relaunch']);
    await pick(screen, 'Website relaunch');
    expect(onMerge).toHaveBeenCalledExactlyOnceWith(work.workstreams[2]);
    await typeIn(screen, 'hiring');
    expect(labels(screen)).toEqual(['Merge “Online store” into']);
    expect(findAll(screen.view(), (el) => el.type === DropdownEmpty)).toHaveLength(1);
  });

  it('goes back from a list, by its first row or by a key in the empty field, and opens on what can be done', async () => {
    const { screen, box } = await open();
    await pick(screen, 'Merge into another');
    await pick(screen, 'Merge “Online store” into');
    expect(labels(screen)[0]).toBe('Rename');
    for (const key of ['Backspace', 'ArrowLeft']) {
      await pick(screen, 'Move to a group');
      await typeIn(screen, 'x');
      // With something typed these keys are the field's own.
      expect(await pressIn(screen, key), key).toBe(false);
      expect(labels(screen)[0]).toBe('Move “Online store” to');
      await typeIn(screen, '');
      expect(await pressIn(screen, key), key).toBe(true);
      expect(labels(screen)[0]).toBe('Rename');
    }
    await pick(screen, 'Move to a group');
    await typeIn(screen, 'stu');
    await call(() => box.set(false));
    // What was open stays while the menu goes away.
    expect(labels(screen)).toEqual(['Move “Online store” to', 'Studio', 'New group “stu”']);
    await call(() => box.set(true));
    expect(labels(screen)[0]).toBe('Rename');
    await pick(screen, 'Move to a group');
    expect(search(screen).value).toBe('');
  });

  it('only goes to the first row found by Enter, so nothing is moved or merged before it was seen lit', async () => {
    const { screen } = await open();
    await pick(screen, 'Move to a group');
    await typeIn(screen, 'stu');
    const focus = vi.fn();
    (item(screen, 'Studio').ref as { current: unknown }).current = { focus };
    for (const key of ['Enter', 'ArrowDown']) expect(await pressIn(screen, key), key).toBe(true);
    expect(focus).toHaveBeenCalledTimes(2);
    expect(onMove).not.toHaveBeenCalled();
    // The Enter that picks a word from a list of characters is the keyboard's own.
    await call(search(screen).onKeyDown, { key: 'Enter', nativeEvent: { isComposing: true }, preventDefault: vi.fn(), stopPropagation: vi.fn() });
    expect(focus).toHaveBeenCalledTimes(2);
  });

  it('has two rows for a group', async () => {
    const rename = vi.fn();
    const hide = vi.fn();
    const menu = (hidden: boolean) => mount(() => GroupMenu({ group: group('g1', 'Northwind', { hidden }), open: true, onOpenChange: vi.fn(), trigger: <button type="button" />, onRename: rename, onHide: hide }));
    const screen = await menu(false);
    expect(labels(screen)).toEqual(['Rename the group', 'Hide the group']);
    await pick(screen, 'Rename the group');
    await pick(screen, 'Hide the group');
    expect([rename, hide].map((fn) => fn.mock.calls.length)).toEqual([1, 1]);
    expect(labels(await menu(true))).toEqual(['Rename the group', 'Show the group']);
  });
});

describe('the field for a name', () => {
  const onSave = vi.fn(async (_name: string, _byKey: boolean): Promise<string | null> => null);
  const onKeep = vi.fn();
  const saver: { current: (() => Promise<boolean>) | null } = { current: null };
  beforeEach(() => {
    onSave.mockReset().mockResolvedValue(null);
    onKeep.mockReset();
    vi.stubGlobal('document', { activeElement: null });
  });
  const open = () => mount(() => WorkNameField({ name: 'Billing', label: 'Name of the workstream', saver, onSave, onKeep }));
  const field = (screen: Mounted) => byType(screen.view(), 'input');
  const typeIn = (screen: Mounted, value: string) => call(field(screen).onChange, { target: { value } });
  const press = async (screen: Mounted, key: string, more: { isComposing?: boolean; keyCode?: number } = {}) => {
    const preventDefault = vi.fn();
    await call(field(screen).onKeyDown, { key, keyCode: more.keyCode ?? 0, nativeEvent: { isComposing: more.isComposing ?? false }, preventDefault });
    return preventDefault.mock.calls.length > 0;
  };
  const leave = (screen: Mounted) => call(field(screen).onBlur, { currentTarget: {} });

  it('saves once, by Enter or by leaving it, and says which', async () => {
    const first = await open();
    await typeIn(first, '  Shipping ');
    expect(await press(first, 'Enter')).toBe(true);
    // The field goes away after the save, which takes the focus from it once more.
    await leave(first);
    expect(onSave.mock.calls).toEqual([['Shipping', true]]);
    const second = await open();
    await typeIn(second, 'Shipping');
    await leave(second);
    expect(onSave.mock.calls.slice(1)).toEqual([['Shipping', false]]);
  });

  it('keeps the old name on Escape, when nothing is left of it and when it is the same', async () => {
    const first = await open();
    await typeIn(first, 'Ship');
    expect(await press(first, 'Escape')).toBe(true);
    await leave(first);
    expect(onKeep.mock.calls).toEqual([[true]]);
    for (const name of ['   ', 'Billing ']) {
      const screen = await open();
      await typeIn(screen, name);
      await leave(screen);
    }
    expect(onKeep.mock.calls.slice(1)).toEqual([[false], [false]]);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('leaves the keys of a list of characters alone, and stays while another program is in front', async () => {
    const screen = await open();
    await typeIn(screen, 'Shipping');
    expect(await press(screen, 'Enter', { isComposing: true })).toBe(false);
    expect(await press(screen, 'Enter', { keyCode: 229 })).toBe(false);
    const input = {};
    vi.stubGlobal('document', { activeElement: input });
    await call(field(screen).onBlur, { currentTarget: input });
    expect(onSave).not.toHaveBeenCalled();
  });

  it('says why a name was not saved, keeps what was typed, and tries again', async () => {
    onSave.mockResolvedValueOnce('There is one with this name.');
    const screen = await open();
    await typeIn(screen, 'Online store');
    await press(screen, 'Enter');
    expect(screen.markup()).toContain('There is one with this name.');
    expect(field(screen)).toMatchObject({ value: 'Online store', readOnly: false, 'aria-invalid': true });
    await typeIn(screen, 'Online shop');
    expect(field(screen)['aria-invalid']).toBeUndefined();
    await press(screen, 'Enter');
    expect(onSave.mock.calls.map(([name]) => name)).toEqual(['Online store', 'Online shop']);
  });

  it('can be saved by the page that is left, which waits for it, stays once when that fails, and then goes', async () => {
    const screen = await open();
    await typeIn(screen, 'Shipping');
    // The press on the page's own button took the focus from the field before.
    let release: (why: string | null) => void = () => undefined;
    onSave.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    await leave(screen);
    const seen: boolean[] = [];
    await call(() => { void saver.current!().then((can) => seen.push(can)); });
    expect(seen).toEqual([]);
    await call(() => release('The server did not answer.'));
    expect(seen).toEqual([false]);
    expect(onSave).toHaveBeenCalledTimes(1);
    await call(async () => seen.push(await saver.current!()));
    expect(seen).toEqual([false, true]);
    // A page left without the field losing the focus, as by a screen reader, saves it as well.
    await typeIn(screen, 'Shipping too');
    await call(async () => seen.push(await saver.current!()));
    expect(onSave.mock.calls.map(([name]) => name)).toEqual(['Shipping', 'Shipping too']);
    expect(seen).toEqual([false, true, true]);
    await screen.unmount();
    expect(saver.current).toBeNull();
  });
});
