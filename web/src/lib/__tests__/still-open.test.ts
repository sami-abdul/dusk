import { act, createElement, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sayAnswered } from '@/lib/card-moves';
import { answeredSince, letGo, unlessKept, useReading, useStaysFor, useStillOpen, watchCard, withOpenOnes } from '@/lib/still-open';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';

vi.mock('@/lib/card-moves', async (original) => ({ ...(await original<typeof import('@/lib/card-moves')>()), sayAnswered: vi.fn() }));

const AT = '2026-12-24T10:00:05.000Z';
const open = { id: 'card-1', status: 'open', resolvedAt: null, resolutionNote: null, metadata: {} } as unknown as InboxCard;
const closed = { ...open, status: 'done', resolvedAt: AT, resolutionNote: 'accept on all', metadata: { closedByWords: { at: AT, words: 'accept on all' } } } as InboxCard;
const pressed = { ...closed, resolutionNote: 'answered_in_dusk', metadata: {} } as InboxCard;
/** A plan read that nothing on it waits any more. */
const settled = { ...closed, resolutionNote: 'agent_wrote: The branch is merged.', metadata: { closedByReading: { at: AT } } } as InboxCard;
const state = (card: InboxCard, syncedAt = AT) => ({ syncedAt, cards: [card, { ...open, id: 'card-2' }] }) as unknown as DashboardSnapshot;

describe('a card that the words of the person closed', () => {
  let stop = () => undefined as void;
  afterEach(() => stop());

  it('stays open for as long as somebody is at it, with its new answers', () => {
    let here = true;
    stop = watchCard('card-1', () => here);
    const now = state(closed);
    const shown = withOpenOnes(state(open), now);
    expect(shown.cards[0]).toEqual({ ...closed, status: 'open', resolvedAt: null, resolutionNote: null });
    // The next state still finds it open in this window.
    expect(withOpenOnes(shown, state(closed)).cards[0].status).toBe('open');
    here = false;
    expect(withOpenOnes(shown, now)).toBe(now);
  });

  it('leaves at once when nobody is at it, or when the page goes', () => {
    expect(withOpenOnes(state(open), state(closed)).cards[0].status).toBe('done');
    watchCard('card-1', () => true)();
    expect(withOpenOnes(state(open), state(closed)).cards[0].status).toBe('done');
  });

  it('leaves when the person presses Done, whatever they still have in it', () => {
    stop = watchCard('card-1', () => true);
    letGo('card-1');
    expect(withOpenOnes(state(open), state(closed)).cards[0].status).toBe('done');
  });

  it('is not opened by a look at it in Closed, and neither is one that a press closed', () => {
    stop = watchCard('card-1', () => true);
    expect(withOpenOnes(state(closed), state(closed)).cards[0].status).toBe('done');
    expect(withOpenOnes(state(open), state(pressed)).cards[0].status).toBe('done');
    expect(withOpenOnes(null, state(closed)).cards[0].status).toBe('done');
  });
});

describe('a card that closed because nothing on it waits any more', () => {
  it('stays open for who is at it, leaves with a neutral notice only when held, and stays silent otherwise', () => {
    const stop = watchCard('card-1', () => true);
    expect(withOpenOnes(state(open), state(settled)).cards[0].status).toBe('open');
    stop();
    expect(withOpenOnes(state(open), state(settled)).cards[0].status).toBe('done');
    expect(answeredSince(state(open), state(settled), new Set(['card-1']))).toEqual([{ card: open, now: settled, words: null }]);
    // When nobody held the card, a reading closure emits no notice and adds no Undo step for Z.
    expect(answeredSince(state(open), state(settled), new Set())).toEqual([]);
  });
});

describe('the news of it', () => {
  const none = new Set<string>();

  it('is told once, and not of a card that a press closed', () => {
    expect(answeredSince(state(open), state(closed), none)).toEqual([{ card: open, now: closed, words: 'accept on all' }]);
    expect(answeredSince(state(closed), state(closed), none)).toEqual([]);
    expect(answeredSince(state(open), state(pressed), none)).toEqual([]);
  });

  it('is not told by a window that slept, but always of a card that stayed for somebody', () => {
    const later = state(closed, '2026-12-24T10:20:00.000Z');
    expect(answeredSince(state(open), later, none)).toEqual([]);
    expect(answeredSince(state(open), later, new Set(['card-1']))).toEqual([{ card: open, now: closed, words: 'accept on all' }]);
  });
});

describe('what an agent asks in the card that it works on', () => {
  const ask = { ...open, id: 'card-ask', askCreatedAt: '2026-12-24T09:50:00.000Z' };
  const answered = { ...closed, id: 'card-ask', askCreatedAt: ask.askCreatedAt } as InboxCard;
  /** The page with the card, what stands in it, and the other cards. */
  const page = (asked?: InboxCard, ...others: InboxCard[]) =>
    ({ syncedAt: AT, cards: [{ ...open, id: 'card-due', request: { state: asked ? 'asks' : 'working', ask: asked } }, ...others] }) as unknown as DashboardSnapshot;
  const asks = ({ cards }: DashboardSnapshot) => cards[0].request?.ask?.id;
  let stop = () => undefined as void;
  afterEach(() => stop());

  it('stays there for as long as somebody is at it, and is told once it goes', () => {
    let here = true;
    stop = watchCard('card-due', () => here);
    const now = page(undefined, answered);
    const shown = withOpenOnes(page(ask), now);
    expect(shown.cards[0].request).toMatchObject({ state: 'asks', ask: { ...answered, status: 'open', resolvedAt: null, resolutionNote: null } });
    // It is in the list of the closed ones already.
    expect(shown.cards[1]).toBe(answered);
    expect(answeredSince(page(ask), shown, new Set())).toEqual([]);
    expect(asks(withOpenOnes(shown, page(undefined, answered)))).toBe('card-ask');
    here = false;
    expect(withOpenOnes(shown, now)).toBe(now);
    // The notice leads to the card on the page, and Undo opens the ask.
    expect(answeredSince(page(ask), now, new Set())).toEqual([{ card: { ...ask, id: 'card-due' }, now: answered, words: 'accept on all' }]);
    expect(answeredSince(now, now, new Set())).toEqual([]);
  });

  it('makes room for something newer that the agent asks, and not for something older', () => {
    stop = watchCard('card-due', () => true);
    const [newer, older] = ['2026-12-24T10:01:00.000Z', '2026-12-24T09:00:00.000Z'].map((askCreatedAt) => ({ ...open, id: 'card-other', askCreatedAt }) as InboxCard);
    expect(asks(withOpenOnes(page(ask), page(newer, answered)))).toBe('card-other');
    expect(asks(withOpenOnes(page(ask), page(older, answered)))).toBe('card-ask');
    // A press closed it, or nobody saw it.
    expect(asks(withOpenOnes(page(ask), page(undefined, { ...pressed, id: 'card-ask' } as InboxCard)))).toBeUndefined();
    expect(asks(withOpenOnes(page(), page(undefined, answered)))).toBeUndefined();
  });

  it('stays open when nothing waits any more, and leaves with a neutral notice only when held', () => {
    const readClosed = { ...settled, id: 'card-ask', askCreatedAt: ask.askCreatedAt } as InboxCard;
    stop = watchCard('card-due', () => true);
    const now = page(undefined, readClosed);
    const shown = withOpenOnes(page(ask), now);
    expect(asks(shown)).toBe('card-ask');
    stop();
    expect(withOpenOnes(shown, now)).toBe(now);
    expect(answeredSince(shown, now, new Set(['card-due']))).toEqual([
      { card: { ...readClosed, status: 'open', resolvedAt: null, resolutionNote: null, id: 'card-due' }, now: readClosed, words: null },
    ]);
    // Without a hold, a reading closure emits no notice.
    expect(answeredSince(page(ask), now, new Set())).toEqual([]);
  });

  it('does not add a displaced older hidden-group question as a row of its own in Open', () => {
    const hiddenOlder = { ...open, id: 'card-hidden-older', askCreatedAt: '2026-12-24T09:00:00.000Z', groupId: 'hidden' } as InboxCard;
    stop = watchCard('card-due', () => true);
    // Before: hiddenOlder was NOT a top-level row in Open. Words close `ask`, server folds hiddenOlder into due.
    const shown = withOpenOnes(page(ask), page(hiddenOlder, answered));
    expect(asks(shown)).toBe('card-ask');
    expect(shown.cards.find(({ id }) => id === 'card-hidden-older')).toBeUndefined();
  });

  it('keeps an older open question visible in Open while holding a newer closed one, and notices if that older one closes too', () => {
    const older = { ...open, id: 'card-older', askCreatedAt: '2026-12-24T09:00:00.000Z' } as InboxCard;
    const olderClosed = { ...closed, id: 'card-older', askCreatedAt: older.askCreatedAt } as InboxCard;
    let here = true;
    stop = watchCard('card-due', () => here);
    // Before: due shows newer `ask` and `older` stands open separately. Words close `ask`, so server folds `older` into `due`.
    const before = page(ask, older);
    const foldedNow = page(older, answered);
    const shown1 = withOpenOnes(before, foldedNow);
    expect(asks(shown1)).toBe('card-ask');
    expect(shown1.cards.find(({ id }) => id === 'card-older')).toEqual(older);
    // While `ask` stays held, words close `older` too.
    const bothClosedNow = page(undefined, answered, olderClosed);
    const shown2 = withOpenOnes(shown1, bothClosedNow);
    expect(asks(shown2)).toBe('card-ask');
    expect(answeredSince(shown1, shown2, new Set(['card-due']))).toEqual([{ card: older, now: olderClosed, words: 'accept on all' }]);
    // When the hold ends, `ask` gets its notice too.
    here = false;
    const finalNow = withOpenOnes(shown2, bothClosedNow);
    expect(asks(finalNow)).toBeUndefined();
    expect(answeredSince(shown2, finalNow, new Set(['card-due']))).toEqual([
      { card: { ...answered, status: 'open', resolvedAt: null, resolutionNote: null, id: 'card-due' }, now: answered, words: 'accept on all' },
    ]);
  });

  it('keeps a held question and its notice even when it falls out of the 60 closed cards or comes from a hidden group', () => {
    let here = true;
    stop = watchCard('card-due', () => here);
    // First closed snapshot from a hidden group: absent from `now.cards`, carried on `request.closedAsk`.
    const hiddenNow = {
      syncedAt: AT,
      cards: [{ ...open, id: 'card-due', request: { state: 'working', ask: undefined, closedAsk: answered } }],
    } as unknown as DashboardSnapshot;
    const shown1 = withOpenOnes(page(ask), hiddenNow);
    expect(asks(shown1)).toBe('card-ask');
    // Later snapshot: 60 other cards closed, so `answered` is absent from both `now.cards` and `request.closedAsk`.
    const evictedNow = page(undefined);
    const shown2 = withOpenOnes(shown1, evictedNow);
    expect(asks(shown2)).toBe('card-ask');
    // Leaving still produces the notice with Undo.
    here = false;
    expect(withOpenOnes(shown2, evictedNow)).toBe(evictedNow);
    expect(answeredSince(shown2, evictedNow, new Set(['card-due']))).toEqual([
      { card: { ...answered, status: 'open', resolvedAt: null, resolutionNote: null, id: 'card-due' }, now: answered, words: 'accept on all' },
    ]);
    // Without a hold, a hidden-group closure on `request.closedAsk` still notifies immediately.
    expect(answeredSince(page(ask), hiddenNow, new Set())).toEqual([{ card: { ...ask, id: 'card-due' }, now: answered, words: 'accept on all' }]);
  });
});

describe('a page with that card open', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', Object.assign(new EventTarget(), { HTMLIFrameElement: class {} }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.mocked(sayAnswered).mockReset();
  });

  const show = () => undefined;
  const reading = { reading: { since: AT } };
  let now: InboxCard | undefined;
  /** The other cards, if they are not the usual one. */
  let others: InboxCard[] | undefined;
  function OpenCard({ card }: { card: InboxCard }) {
    useStaysFor(card.id, useReading(card), useRef(null));
    return null;
  }
  function Page({ card }: { card: InboxCard }) {
    now = useStillOpen(others ? { ...state(card), cards: [card, ...others] } : state(card), show)!.cards[0];
    return now.status === 'open' ? createElement(OpenCard, { card: now }) : null;
  }

  /** The page, and how it receives a state with this card. */
  const openPage = () => {
    const root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
    return { root, receive: (card: InboxCard) => act(async () => root.render(createElement(Page, { card }))) };
  };

  it('lets it go instead of moving it when the person presses Snooze, Hide, Priority or Done', async () => {
    const { root, receive } = openPage();
    const press = vi.fn();
    await receive({ ...open, ...reading });
    unlessKept('card-1', press);
    expect(press).toHaveBeenCalledTimes(1);
    // Words closed it on the server, which would refuse a press that takes it for open.
    await receive({ ...closed, ...reading });
    expect(now!.status).toBe('open');
    await act(async () => unlessKept('card-1', press));
    expect(press).toHaveBeenCalledTimes(1);
    expect(now!.status).toBe('done');
    expect(sayAnswered).toHaveBeenCalledTimes(1);

    // The same when a plan read that nothing on the card waits any more.
    await receive({ ...open, ...reading });
    await receive({ ...settled, ...reading });
    expect(now!.status).toBe('open');
    await act(async () => unlessKept('card-1', press));
    expect(press).toHaveBeenCalledTimes(1);
    expect(now!.status).toBe('done');
    expect(sayAnswered).toHaveBeenCalledTimes(2);
    await act(async () => root.unmount());
  });

  it('moves the card of an agent as well when what that asked in it only stays for the person', async () => {
    const { root, receive } = openPage();
    const press = vi.fn();
    const stop = watchCard('card-1', () => true);
    const ask = { ...open, id: 'card-2', askCreatedAt: AT } as InboxCard;
    await receive({ ...open, request: { state: 'asks', ask } } as InboxCard);
    others = [{ ...closed, id: 'card-2', askCreatedAt: AT } as InboxCard];
    await receive({ ...open, request: { state: 'working' } } as InboxCard);
    expect(now!.request?.ask?.id).toBe('card-2');
    await act(async () => unlessKept('card-1', press));
    expect(press).toHaveBeenCalledTimes(1);
    others = undefined;
    await act(async () => root.unmount());
    stop();
  });

  it('lets it go with the state that says the last words are read', async () => {
    const { root, receive } = openPage();
    await receive({ ...open, ...reading });
    // Earlier words closed it, and what the person wrote after them is still read.
    await receive({ ...closed, ...reading });
    expect(now!.status).toBe('open');
    expect(sayAnswered).not.toHaveBeenCalled();
    await receive(closed);
    expect(now!.status).toBe('done');
    expect(sayAnswered).toHaveBeenCalledTimes(1);

    // The same when nothing was written after the words that close it.
    await receive({ ...open, ...reading });
    await receive(closed);
    expect(now!.status).toBe('done');
    expect(sayAnswered).toHaveBeenCalledTimes(2);
    await act(async () => root.unmount());
  });
});
