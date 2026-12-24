import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '@/lib/found-workstreams-api';
import {
  NEW_GROUP, describeWork, dismissWork, hideGroup, mergeWork, moveWork, moveWorkToNewGroup, pinWork, renameWork, restoreWork, type WorkChange,
} from '@/lib/workstreams-changes';
import { GOES_ON } from '@/lib/workstreams-words';
import { ago, answer, group, row } from './work-builders';

vi.mock('@/lib/found-workstreams-api');
beforeEach(() => void vi.clearAllMocks());

const north = group('north', 'Northwind');
const lumen = group('lumen', 'Lumen');
const shop = row('shop', 'north', {
  name: 'Online shop', standing: 'needs_you', status: 'One review waits for you.', next: { text: 'Review it', url: null }, pinned: true,
  asks: 2, askCards: ['a', 'b'], waitsOn: ['Theo'], counts: { threads: 3, tasks: 2, pullRequests: 1 }, movedAt: ago(1),
});
const billing = row('billing', 'lumen', { name: 'Billing', asks: 1, askCards: ['c'], waitsOn: ['Theo', 'Mira'], counts: { threads: 1, tasks: 4, pullRequests: 0 }, movedAt: ago(9) });
const list = answer([north, lumen], [shop, billing]);
const at = ago(0);
const after = ({ edit }: WorkChange, of = list) => edit!(of);

describe('what a change does to the list before the server has answered', () => {
  it('puts everything of a duplicate into the one it belongs to, which then stands as the more pressing of the two', () => {
    const next = after(dismissWork(shop, { why: 'duplicate', of: 'billing' }, billing, at));
    expect(next.workstreams).toHaveLength(1);
    expect(next.workstreams[0]).toMatchObject({
      id: 'billing', name: 'Billing', standing: 'needs_you', status: 'One review waits for you.', next: { text: 'Review it' }, pinned: true,
      asks: 3, askCards: ['c', 'a', 'b'], waitsOn: ['Theo', 'Mira'], counts: { threads: 4, tasks: 6, pullRequests: 1 }, movedAt: ago(1),
    });
    expect(next.workstreams[0].places.map(({ id }) => id)).toEqual(['billing-place', 'shop-place']);
    expect(next.dismissed).toEqual([{ id: 'shop', name: 'Online shop', groupId: 'north', why: 'duplicate', of: 'billing', at }]);
    expect(after(mergeWork(shop, billing)).workstreams).toEqual(next.workstreams);
  });

  it('takes one out of the list and brings it back out of the dismissed ones', () => {
    const next = after(dismissWork(shop, { why: 'out_of_date' }, undefined, at));
    expect([next.workstreams.map(({ id }) => id), next.dismissed.map(({ id, why, of }) => [id, why, of])]).toEqual([['billing'], [['shop', 'out_of_date', null]]]);
    expect(after(restoreWork(next.dismissed[0]), next).dismissed).toEqual([]);
  });

  it('leaves a list alone that the server has changed already', () => {
    for (const change of [dismissWork(shop, { why: 'wrong' }, undefined, at), dismissWork(shop, { why: 'duplicate', of: 'billing' }, billing, at), moveWork(shop, lumen)]) {
      const once = after(change);
      expect(after(change, once)).toEqual(once);
    }
    // The one that it belongs to went away in another window meanwhile
    expect(after(mergeWork(shop, billing), answer([north], [shop])).workstreams).toEqual([shop]);
  });

  it('shows a new group with the workstream in it, and uses the one that has this name already', () => {
    const next = after(moveWorkToNewGroup(shop, 'Fern & Field'));
    expect([next.groups.map(({ name }) => name), next.workstreams[0].groupId]).toEqual([['Northwind', 'Lumen', 'Fern & Field'], NEW_GROUP]);
    const known = after(moveWorkToNewGroup(shop, 'Lumen'));
    expect([known.groups.length, known.workstreams[0].groupId]).toEqual([2, 'lumen']);
    // A second one follows into it before the server has answered
    const second = moveWork(billing, next.groups[2]);
    void second.send();
    expect(api.changeWorkstream).toHaveBeenCalledWith('billing', { newGroup: 'Fern & Field' });
    expect(after(second, next).workstreams.map(({ groupId }) => groupId)).toEqual([NEW_GROUP, NEW_GROUP]);
  });

  it('keeps two new groups apart that the server has yet to answer', () => {
    const both = after(moveWorkToNewGroup(billing, 'Harbor Studio'), after(moveWorkToNewGroup(shop, 'Fern & Field')));
    const nameOf = (id: string) => both.groups.find((group) => group.id === id)?.name;
    expect(both.workstreams.map(({ groupId }) => nameOf(groupId))).toEqual(['Fern & Field', 'Harbor Studio']);
    void moveWork(shop, both.groups.at(-1)!).send();
    expect(api.changeWorkstream).toHaveBeenLastCalledWith('shop', { newGroup: 'Harbor Studio' });
  });

  it('pins, hides and describes', () => {
    expect(after(pinWork(shop, 'Northwind')).workstreams[0].pinned).toBe(false);
    expect(after(hideGroup(lumen, true)).groups.map(({ hidden }) => hidden)).toEqual([false, true]);
    expect(after(describeWork('group', 'north', 'The roasters', null)).groups[0].context).toBe('The roasters');
    expect(after(describeWork('work', 'shop', null, 'Old')).workstreams[0].context).toBeNull();
  });
});

describe('a new name', () => {
  const sent = (own: Parameters<typeof renameWork>[0], name: string) => {
    const change = renameWork(own, name);
    void change?.send();
    return change;
  };

  it('is sent when it is another one', () => {
    expect(sent(shop, 'Shop')?.said?.title).toBe('Renamed “Online shop” to “Shop”');
    expect(api.changeWorkstream).toHaveBeenCalledWith('shop', { name: 'Shop' });
    sent(north, 'Northwind Coffee');
    expect(api.changeWorkGroup).toHaveBeenCalledWith('north', { name: 'Northwind Coffee' });
  });

  it('goes back to the found one when the person empties a name of their own, and else stays', () => {
    expect(sent(shop, 'Online shop')).toBeNull();
    expect(sent(shop, '')).toBeNull();
    expect(sent(north, '')).toBeNull();
    // Only the server knows the found name, so the list waits for it
    expect(sent({ ...shop, namedBy: 'person' }, '')?.edit).toBeUndefined();
    expect(api.changeWorkstream).toHaveBeenCalledWith('shop', { name: null });
  });
});

describe('what goes out, and what the page says', () => {
  it('sends the text that the person saw together with their own', () => {
    void describeWork('work', 'shop', 'Mine', 'Older').send();
    void describeWork('group', 'north', null, 'Older').send();
    expect(api.changeWorkstream).toHaveBeenCalledWith('shop', { context: 'Mine', contextWas: 'Older' });
    expect(api.changeWorkGroup).toHaveBeenCalledWith('north', { context: null, contextWas: 'Older' });
    expect(describeWork('work', 'shop', 'Mine', null).refused).toBeNull();
  });

  it('says that nothing of a dismissed one is lost, and where a duplicate went', () => {
    const said = (change: WorkChange) => [change.said?.title, change.said?.description];
    expect(said(dismissWork(shop, { why: 'out_of_date' }, undefined, at))).toEqual(['“Online shop” is dismissed', GOES_ON]);
    expect(said(dismissWork(shop, { why: 'wrong' }, undefined, at))).toEqual(['“Online shop” is taken apart', GOES_ON]);
    expect(said(dismissWork(shop, { why: 'duplicate', of: 'billing' }, billing, at))).toEqual(['“Online shop” is part of “Billing” now', undefined]);
    const gone = { id: 'old', name: 'Old theme', groupId: 'past', why: 'wrong' as const, of: null, at };
    expect(said(restoreWork(gone))).toEqual(['“Old theme” is back', undefined]);
    expect(said(restoreWork(gone, 'Old projects'))).toEqual(['“Old theme” is back', 'Its group Old projects is hidden.']);
  });
});
