import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { find, installBrowser, mount, press, withData } from '@/components/comms/__tests__/harness';
import { CardDetail } from '@/components/inbox/CardDetail';
import { NOW, ago, fromApp, question } from '@/lib/__tests__/work-builders';
import { cardKeysClaimed, claimCardKeys } from '@/lib/key-scope';
import { askOf, send } from '@/lib/outgoing';
import type { InboxCard } from '@/lib/types';
import { WorkAsks, forgetAsksForTest, type WorkAsksProps } from '../WorkAsks';

const five = ['one', 'two', 'three', 'four', 'five'].map((id, at) => question(id, `Question ${id}`, { askCreatedAt: ago(5 - at) }));
const [one, two, three] = five;
/** What the page listens to, and what the document hears of. */
let heard: Map<string, (event: Event) => void>;
let view: Awaited<ReturnType<typeof mount<ReturnType<typeof WorkAsks>>>>;

const asks = (cards: readonly InboxCard[], more: Partial<WorkAsksProps> = {}) => {
  const props = { ...fromApp(cards), of: 'shop', cards: cards.filter(({ status }) => status === 'open'), nowMs: NOW, ...more };
  return () => WorkAsks(props);
};
const card = () => find(view.now(), (_, type) => type === CardDetail) as { card: InboxCard; count: string | null; keysEnabled: boolean; workspaceLabel: string | null; onOpenCard?: (id: string) => void } | null;
const lines = () => {
  const found: { card: InboxCard; open: boolean; name: string | null; outbox: { status: string } | null; onOpen: (id: string) => void }[] = [];
  find(view.now(), (props) => {
    if (props.onOpen !== undefined && props.card !== undefined) found.push(props as never);
    return false;
  });
  return found;
};
const seen = () => [card()?.card.id, card()?.count];
const key = (name: string) => act(async () => {
  window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: name, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }));
});
const done = (of: InboxCard, note: string | null = null) => ({ ...of, status: 'done' as const, resolutionNote: note });

beforeEach(() => {
  installBrowser();
  forgetAsksForTest();
  heard = new Map();
  const body = {};
  vi.stubGlobal('document', { body, activeElement: body, querySelector: () => null, addEventListener: (type: string, listener: (event: Event) => void) => void heard.set(type, listener), removeEventListener: (type: string) => void heard.delete(type) });
  vi.stubGlobal('Element', class {});
});
afterEach(async () => {
  await view.unmount();
  claimCardKeys(false);
  vi.unstubAllGlobals();
});

it('shows a single question as it stands in Needs you, without a list and without a number', async () => {
  view = await mount(asks([one]));
  expect([withData(view.now(), 'data-work-asks')?.['data-work-asks'], withData(view.now(), 'data-work-ask-list'), ...seen()]).toEqual([1, null, 'one', null]);
});

it('stands on nothing where nothing waits', async () => {
  view = await mount(asks([done(one)]));
  expect(view.now()).toBeNull();
});

it('lists several, opens the one that is pressed, and says which of them it is', async () => {
  view = await mount(asks(five));
  expect(lines().map(({ card: { id }, open }) => `${id}${open ? ' open' : ''}`)).toEqual(['one open', 'two', 'three', 'four', 'five']);
  expect(seen()).toEqual(['one', '1 of 5']);
  await press(lines()[2], 'onOpen', 'three');
  expect([lines().find(({ open }) => open)?.card.id, ...seen()]).toEqual(['three', 'three', '3 of 5']);
});

it('opens the next one by itself after an answer, and the closest one above after the last', async () => {
  view = await mount(asks(five));
  await view.again(asks([done(one), ...five.slice(1)]));
  expect(seen()).toEqual(['two', '2 of 5']);
  await press(lines().at(-1)!, 'onOpen', 'five');
  expect(seen()).toEqual(['five', '5 of 5']);
  await view.again(asks([done(one), ...five.slice(1, 4), done(five[4])]));
  expect(seen()).toEqual(['four', '5 of 5']);
});

it('goes on to the same question where its agent asks it once more', async () => {
  const again = question('again', 'Question two', { threadId: two.threadId, askCreatedAt: ago(0.1) });
  view = await mount(asks([one, two, three]));
  await press(lines()[1], 'onOpen', 'two');
  await view.again(asks([one, done(two, 'superseded_in_t3'), three, again]));
  expect(card()?.card.id).toBe('again');
});

it('keeps the open one open when another one comes in above it, and when the person comes back', async () => {
  const urgent = question('urgent', 'Now', { priority: 'urgent', score: 110 });
  view = await mount(asks(five));
  await view.again(asks([urgent, ...five]));
  expect([lines()[0].card.id, ...seen()]).toEqual(['urgent', 'one', '2 of 6']);
  await press(lines()[3], 'onOpen', 'three');
  // Another workstream has a place of its own
  await view.again(asks([question('other', 'In another one')], { of: 'site' }), 'site');
  expect(seen()).toEqual(['other', null]);
  await view.again(asks([urgent, ...five]), 'shop');
  expect(card()?.card.id).toBe('three');
});

it('gives no line another place while a hand is in the list', async () => {
  const hand = (name: string, event: object = {}) => press(withData(view.now(), 'data-work-ask-list'), name, event);
  const order = () => lines().map(({ card: { id } }) => id);
  // The words of the person gave the first one another day.
  const moved = { ...one, items: [{ ...one.items[0], needed: { day: '2026-12-29', at: null, is: 'by', quote: 'Tuesday', messageId: 'm1', saidBy: 'person' } as const }] };
  view = await mount(asks([one, two, three]));
  vi.useFakeTimers();
  try {
    await hand('onPointerMove', { pointerType: 'mouse' });
    await view.again(asks([moved, two, three]));
    expect(order()).toEqual(['one', 'two', 'three']);
    expect(lines()[0].card).toBe(moved);
    await hand('onPointerLeave');
    await act(async () => void vi.advanceTimersByTime(500));
    expect(order()).toEqual(['two', 'three', 'one']);
    expect(card()?.card.id).toBe('one');
  } finally {
    vi.useRealTimers();
  }
});

it('opens the one that Undo brought back, and says so', async () => {
  const onWanted = vi.fn();
  view = await mount(asks([one, two, done(three)]));
  await view.again(asks([one, two, three], { wanted: 'three', onWanted }));
  expect([card()?.card.id, onWanted.mock.calls.length]).toEqual(['three', 1]);
  await view.again(asks([one, two, three], { onWanted }));
  expect(card()?.card.id).toBe('three');
  // One that is not here opens nothing
  await view.again(asks([one, two, three], { wanted: 'elsewhere', onWanted }));
  expect([card()?.card.id, onWanted.mock.calls.length]).toEqual(['three', 1]);
});

it('names the workstream of each question in the panel of a group', async () => {
  view = await mount(asks([one, two], { of: 'group:north', nameOf: ({ id }) => (id === 'one' ? 'Online shop' : null) }));
  expect(lines().map(({ name }) => name)).toEqual(['Online shop', null]);
  expect(card()?.workspaceLabel).toBe('Online shop');
});

it('says in the line of a question that its answer is not in T3 yet', async () => {
  view = await mount(asks([one, two]));
  expect(lines().map(({ outbox }) => outbox)).toEqual([null, null]);
  await act(async () => void send({
    cardId: 'two', title: 'Question two', machine: null, ask: askOf(two), text: 'Yes', draft: '{}',
    request: { to: 'reply', message: 'Yes', options: { expectedAskMessageId: two.askMessageId ?? null } },
  }));
  expect(lines().map(({ outbox }) => outbox?.status ?? null)).toEqual([null, 'sending']);
});

describe('whose keys they are', () => {
  /** A press or a focus, in the questions or somewhere else on the page. */
  const at = (inside: boolean) => act(async () => heard.get('focusin')?.({ target: inside ? 'inside' : 'outside' } as unknown as Event));
  /** The page gives the part its place in the document. */
  const place = () => {
    const root = withData(view.now(), 'data-work-asks') as { ref?: { current: unknown } } | null;
    if (root?.ref) root.ref.current = { contains: (target: unknown) => target === 'inside' };
  };

  it('are those of the card only while the person is in it, and then J and K go through the questions', async () => {
    view = await mount(asks([one, two, three]));
    place();
    await key('j');
    expect([card()?.keysEnabled, card()?.card.id]).toEqual([false, 'one']);
    await at(true);
    expect([cardKeysClaimed(), card()?.keysEnabled]).toEqual([true, true]);
    // Pressing a toast does not drop card keys while focus stays in the card
    const toastEl = Object.assign(new Element(), { closest: (sel: string) => (sel.includes('toast-region') ? {} : null) });
    await act(async () => heard.get('pointerdown')?.({ target: toastEl } as unknown as Event));
    expect([cardKeysClaimed(), card()?.keysEnabled]).toEqual([true, true]);
    await key('j');
    await key('ArrowDown');
    expect(card()?.card.id).toBe('three');
    await key('k');
    expect(card()?.card.id).toBe('two');
    await at(false);
    await key('j');
    expect([cardKeysClaimed(), card()?.keysEnabled, card()?.card.id]).toEqual([false, false, 'two']);
  });

  it('opens a newer question of the same thread in Needs you when the panel does not list it', async () => {
    const onOpenCard = vi.fn();
    const newer = question('newer', 'Newer question', { threadId: one.threadId, askCreatedAt: ago(0.1) });
    view = await mount(() => WorkAsks({ ...fromApp([one, two, newer]), of: 'shop', cards: [one, two], nowMs: NOW, onOpenCard }));
    await press(card()!, 'onOpenCard', 'two');
    expect([card()?.card.id, onOpenCard.mock.calls]).toEqual(['two', []]);
    await press(card()!, 'onOpenCard', 'newer');
    expect(onOpenCard.mock.calls).toEqual([['newer']]);
  });

  it('go back to the row once the last one is dealt with while the person was in it, and stay where they are for anybody else', async () => {
    const onLeave = vi.fn();
    view = await mount(asks([one], { onLeave }));
    place();
    await view.again(() => null, 'elsewhere');
    expect(onLeave).not.toHaveBeenCalled();
    await view.again(asks([one], { onLeave }), 'here');
    place();
    await at(true);
    await view.again(() => null, 'elsewhere');
    expect([onLeave.mock.calls.length, cardKeysClaimed()]).toEqual([1, false]);
    // Another view already took the focus: leave it there
    await view.again(asks([one], { onLeave }), 'other');
    place();
    await at(true);
    (document as unknown as { activeElement: unknown }).activeElement = { isConnected: true };
    await view.again(() => null, 'other-view');
    expect([onLeave.mock.calls.length, cardKeysClaimed()]).toEqual([1, false]);
  });
});
