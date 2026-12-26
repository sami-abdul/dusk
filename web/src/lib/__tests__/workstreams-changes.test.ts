import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_BUILDS } from '@dusk/shared';
import * as api from '@/lib/found-workstreams-api';
import type { FoundWorkstream } from '@/lib/types';
import {
  NEW_GROUP, answered, describeWork, dismissWork, hideGroup, looksGood, mergeWork, movePlaceInto, moveWork, moveWorkToNewGroup, pinWork, placeAlone, renameWork, restoreWork, type WorkChange,
} from '@/lib/workstreams-changes';
import { AGENT_HAS_IT, GOES_ON } from '@/lib/workstreams-words';
import { ago, answer, group, need, piece, place, row, stands } from './work-builders';

vi.mock('@/lib/found-workstreams-api');
beforeEach(() => void vi.clearAllMocks());

const north = group('north', 'Northwind');
const lumen = group('lumen', 'Lumen');
const shop = row('shop', 'north', {
  name: 'Online shop', standing: 'needs_you', status: 'One review waits for you.', next: { text: 'Review it', url: null }, pinned: true,
  asks: 2, askCards: ['a', 'b'], counts: { threads: 3, tasks: 2, pullRequests: 1 }, movedAt: ago(1),
});
const billing = row('billing', 'lumen', { name: 'Billing', asks: 1, askCards: ['c'], standing: 'waiting', waitsOn: ['Theo', 'Mira'], counts: { threads: 1, tasks: 4, pullRequests: 0 }, movedAt: ago(9) });
const list = answer([north, lumen], [shop, billing]);
const at = ago(0);
const after = ({ edit }: WorkChange, of = list) => edit!(of);

describe('what a change does to the list before the server has answered', () => {
  it('puts everything of a duplicate into the one it belongs to, which then stands as the more pressing of the two', () => {
    const next = after(dismissWork(shop, { why: 'duplicate', of: 'billing' }, billing, at));
    expect(next.workstreams).toHaveLength(1);
    expect(next.workstreams[0]).toMatchObject({
      id: 'billing', name: 'Billing', standing: 'needs_you', status: 'One review waits for you.', next: { text: 'Review it' }, pinned: true,
      asks: 3, askCards: ['c', 'a', 'b'], waitsOn: [], counts: { threads: 4, tasks: 6, pullRequests: 1 }, movedAt: ago(1),
    });
    expect(next.workstreams[0].places.map(({ id }) => id)).toEqual(['billing-place', 'shop-place']);
    expect(next.dismissed).toEqual([{ id: 'shop', name: 'Online shop', groupId: 'north', why: 'duplicate', of: 'billing', at }]);
    expect(after(mergeWork(shop, billing)).workstreams).toEqual(next.workstreams);
    // Only one that stands still names who holds it up
    const prices = row('prices', 'north', { standing: 'waiting', waitsOn: ['Dana', 'Theo'] });
    expect(after(mergeWork(prices, billing), answer([north, lumen], [prices, billing])).workstreams).toMatchObject([{ standing: 'waiting', waitsOn: ['Theo', 'Mira', 'Dana'] }]);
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

describe('a repository or project that goes somewhere else', () => {
  const web = place('web', 'northwind/shop-web', { shared: true });
  const part = place('platform:shop', 'Platform', { kind: 'linear', part: { by: 'name', text: 'Shop' }, shared: true });
  const from = answer([north, lumen], [{ ...shop, places: [web, part] }, billing, row('returns', 'north', { places: [web] })]);
  const placesOf = (of = from) => Object.fromEntries(of.workstreams.map(({ id, places }) => [id, places.map((one) => (one.shared ? `${one.id}, shared` : one.id))]));

  it('belongs to one alone then, and a part of a project stays a part of it', () => {
    const move = movePlaceInto(web, billing);
    const next = after(move, from);
    expect(placesOf(next)).toEqual({ shop: ['platform:shop, shared'], billing: ['billing-place', 'web'], returns: [] });
    expect(placesOf(after(move, next))).toEqual(placesOf(next));
    expect(placesOf(after(movePlaceInto(part, billing), from)).billing).toEqual(['billing-place', 'platform:shop, shared']);
    void move.send();
    expect(api.movePlace).toHaveBeenCalledWith('web', { workstreamId: 'billing' });
    expect([move, movePlaceInto(part, billing)].map(({ said }) => said?.title)).toEqual(['northwind/shop-web belongs to “Billing” now', '“Shop” in Platform belongs to “Billing” now']);
    // The one that it goes to went away meanwhile
    expect(after(move, answer([north], [{ ...shop, places: [web] }])).workstreams[0].places).toEqual([web]);
  });

  it('becomes a workstream under a name that nobody in the group has', () => {
    const made = vi.fn();
    const sent = (into: Parameters<typeof placeAlone>[1], names: string[], own = web) => {
      const change = placeAlone(own, into, names.map((name) => ({ name })), made);
      void change.send();
      change.arrived?.({ ...from, made: 'new' });
      return vi.mocked(api.movePlace).mock.lastCall;
    };
    expect(sent(north, ['Online shop'])).toEqual(['web', { newName: 'Shop web', groupId: 'north' }]);
    expect(sent(north, ['shop web', 'Shop web 2'])).toEqual(['web', { newName: 'Shop web 3', groupId: 'north' }]);
    expect(sent({ id: NEW_GROUP, name: 'Fern & Field' }, [], part)).toEqual(['platform:shop', { newName: 'Shop', newGroup: 'Fern & Field' }]);
    expect(made.mock.calls).toEqual([['new'], ['new'], ['new']]);
    // Only a repository has its owner in its name
    expect(sent(north, [], place('apps', 'Web/Android app', { kind: 'linear' }))).toEqual(['apps', { newName: 'Web/Android app', groupId: 'north' }]);
  });
});

it('shows a repository once when two workstreams that share it become one', () => {
  const web = place('web', 'northwind/shop-web', { shared: true });
  const next = after(mergeWork({ ...shop, places: [web] }, billing), answer([north, lumen], [{ ...shop, places: [web] }, { ...billing, places: [web] }]));
  expect(next.workstreams.map(({ places }) => places.map(({ id }) => id))).toEqual([['web']]);
});

it('needs the person for the two of them when the first of them does', () => {
  const on = (id: string, day: string | null) => row(id, 'north', { nextNeeded: day === null ? null : need(`For ${id}`, { day }) });
  const both = (a: string | null, b: string | null) => {
    const [gone, into] = [on('gone', a), on('into', b)];
    return after(mergeWork(gone, into), answer([north], [gone, into])).workstreams[0].nextNeeded?.what ?? null;
  };
  expect([both('2026-12-29', '2027-01-04'), both('2027-01-04', '2026-12-29'), both(null, '2026-12-29'), both('2026-12-29', null), both(null, null)])
    .toEqual(['For gone', 'For into', 'For into', 'For gone', null]);
  // What is ahead stays in sight behind what is long overdue
  const [gone, into] = [on('gone', '2026-11-24'), { ...on('into', '2026-12-01'), thenNeeded: [need('Then', { day: '2099-12-29' })] }];
  expect(after(mergeWork(gone, into), answer([north], [gone, into])).workstreams[0]).toMatchObject({ nextNeeded: { what: 'For gone' }, thenNeeded: [{ what: 'For into' }, { what: 'Then' }] });
});

it('adds up how far two of them are, unless a tracker of one was read in part', () => {
  const [some, more] = [{ all: 12, done: 7, review: 2, moving: 1 }, { all: 5, done: 1, review: 0, moving: 2 }];
  const both = (a: Partial<FoundWorkstream>, b: Partial<FoundWorkstream>) => {
    const [gone, into] = [row('gone', 'north', { counts: { threads: 1, tasks: 0, pullRequests: 0 }, places: [], ...a }), row('into', 'north', { counts: { threads: 1, tasks: 0, pullRequests: 0 }, places: [], ...b })];
    return after(mergeWork(gone, into), answer([north], [gone, into])).workstreams[0];
  };
  expect(both({ progress: some }, { progress: more }).progress).toEqual({ all: 17, done: 8, review: 2, moving: 3 });
  // Without a tracker there is nothing to add
  expect([both({ progress: some }, {}).progress, both({}, { progress: more }).progress, both({}, {}).progress]).toEqual([some, more, null]);
  expect(both({ progress: some }, { counts: { threads: 1, tasks: 3, pullRequests: 0 } }).progress).toBeNull();
  expect(both({ places: [place('ops', 'Operations', { kind: 'linear' })] }, { progress: more }).progress).toBeNull();
  expect(both({ stages: { ...NO_BUILDS, running: 1, landed: 4 } }, { stages: { ...NO_BUILDS, landed: 2, review: 1 } }).stages).toEqual({ ...NO_BUILDS, running: 1, review: 1, landed: 6 });
});

describe('what goes out, and what the page says', () => {
  it('sends the text that the person saw together with their own', () => {
    void describeWork('work', 'shop', 'Mine', 'Older').send();
    void describeWork('group', 'north', null, 'Older').send();
    expect(api.changeWorkstream).toHaveBeenCalledWith('shop', { context: 'Mine', contextWas: 'Older' });
    expect(api.changeWorkGroup).toHaveBeenCalledWith('north', { context: null, contextWas: 'Older' });
    expect(describeWork('work', 'shop', 'Mine', null).refused).toBeNull();
  });

  const said = (change: WorkChange) => [change.said?.title, change.said?.description];

  it('says what else goes with a hidden group', () => {
    expect(said(hideGroup(lumen, true))).toEqual(['Lumen is hidden', 'So are its cards and conversations. The work in it goes on.']);
    expect(said(hideGroup(lumen, false))).toEqual(['Lumen shows again', undefined]);
  });

  it('says that nothing of a dismissed one is lost, and where a duplicate went', () => {
    expect(said(dismissWork(shop, { why: 'out_of_date' }, undefined, at))).toEqual(['“Online shop” is dismissed', GOES_ON]);
    expect(said(dismissWork(shop, { why: 'wrong' }, undefined, at))).toEqual(['“Online shop” is taken apart', GOES_ON]);
    expect(said(dismissWork(shop, { why: 'duplicate', of: 'billing' }, billing, at))).toEqual(['“Online shop” is part of “Billing” now', undefined]);
    const gone = { id: 'old', name: 'Old theme', groupId: 'past', why: 'wrong' as const, of: null, at };
    expect(said(restoreWork(gone))).toEqual(['“Old theme” is back', undefined]);
    expect(said(restoreWork(gone, 'Old projects'))).toEqual(['“Old theme” is back', 'Its group Old projects is hidden.']);
  });
});

describe('what an agent finished', () => {
  const [flow, prices] = [piece('flow', 'The booking flow'), piece('prices', 'The price list', { at: ago(5) })];
  const booked = row('booked', 'north', { standing: 'done', status: 'The booking flow is ready.', next: { text: 'Look at it', url: null }, finished: [flow, prices] });
  const done = answer([north, lumen], [booked, billing]);

  it('leaves the list once it looks good, and its workstream rests when nothing else is finished there', () => {
    const once = after(looksGood(flow), done);
    expect(once.workstreams).toEqual([{ ...booked, finished: [prices] }, billing]);
    expect(after(looksGood(prices), once).workstreams[0]).toEqual({ ...stands(booked, 'quiet'), finished: [] });
    // The server's own list can be there already
    expect(after(looksGood(flow), once)).toBe(once);
    // A question of the same work still waits, today or on another day
    const asks = { ...stands(booked, 'needs_you'), apart: 'done' as const, finished: [flow] };
    const later = { ...booked, finished: [flow], nextNeeded: need('File the grant', { day: '2026-12-29' }) };
    expect(after(looksGood(flow), answer([north], [asks, later])).workstreams).toEqual([
      { ...asks, apart: 'quiet', finished: [] }, { ...later, standing: 'quiet', apart: 'quiet', finished: [] },
    ]);
  });

  it('is with its agent again once that has what to change', () => {
    expect(answered(new Set(['flow', 'prices']))(done).workstreams[0]).toEqual({ ...stands(booked, 'moving'), finished: [], status: AGENT_HAS_IT, next: null });
    expect(answered(new Set(['flow']))(done).workstreams[0]).toEqual({ ...booked, finished: [prices] });
    expect(answered(new Set())(done)).toBe(done);
  });

  it('is said to look good to nobody but the server', () => {
    const { send, said } = looksGood(flow);
    void send();
    expect(vi.mocked(api.seenFinished).mock.calls).toEqual([['flow']]);
    expect(said).toEqual({ title: 'Looks good', description: '“The booking flow” is off the list. Nothing was sent.' });
  });

  it('goes along into the workstream that its own one becomes a part of, the newest first', () => {
    const [older, newer] = [row('older', 'north', { standing: 'done', finished: [prices] }), row('newer', 'north', { standing: 'done', finished: [flow] })];
    expect(after(mergeWork(newer, older), answer([north], [older, newer])).workstreams).toMatchObject([{ id: 'older', standing: 'done', finished: [flow, prices] }]);
  });
});
