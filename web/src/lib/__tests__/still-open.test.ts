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
  it('stays open for who is at it, and leaves without a notice', () => {
    const stop = watchCard('card-1', () => true);
    expect(withOpenOnes(state(open), state(settled)).cards[0].status).toBe('open');
    stop();
    expect(withOpenOnes(state(open), state(settled)).cards[0].status).toBe('done');
    expect(answeredSince(state(open), state(settled), new Set(['card-1']))).toEqual([]);
  });
});

describe('the news of it', () => {
  const none = new Set<string>();

  it('is told once, and not of a card that a press closed', () => {
    expect(answeredSince(state(open), state(closed), none)).toEqual([{ card: open, now: closed, words: 'accept on all' }]);
    expect(answeredSince(state(closed), state(closed), none)).toEqual([]);
    expect(answeredSince(state(open), state(pressed), none)).toEqual([]);
  });

  it('is told of a question too that stood in the card of its agent, with that card', () => {
    const question = { ...open, id: 'ask-1' };
    const card = { ...open, request: { state: 'asks', ask: question } } as unknown as InboxCard;
    const now = { syncedAt: AT, cards: [{ ...open, request: { state: 'working' } }, { ...closed, id: 'ask-1' }] } as unknown as DashboardSnapshot;
    expect(answeredSince(state(card), now, none)).toEqual([{ card: question, now: { ...closed, id: 'ask-1' }, words: 'accept on all', inside: card }]);
    expect(answeredSince(now, now, none)).toEqual([]);
  });

  it('is not told by a window that slept, but always of a card that stayed for somebody', () => {
    const later = state(closed, '2026-12-24T10:20:00.000Z');
    expect(answeredSince(state(open), later, none)).toEqual([]);
    expect(answeredSince(state(open), later, new Set(['card-1']))).toEqual([{ card: open, now: closed, words: 'accept on all' }]);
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
  function OpenCard({ card }: { card: InboxCard }) {
    useStaysFor(card.id, useReading(card), useRef(null));
    return null;
  }
  function Page({ card }: { card: InboxCard }) {
    now = useStillOpen(state(card), show)!.cards[0];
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
    await act(async () => root.unmount());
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
