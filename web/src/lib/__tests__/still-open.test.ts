import { afterEach, describe, expect, it, vi } from 'vitest';
import { answeredSince, letGo, watchCard, withOpenOnes } from '@/lib/still-open';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';

const AT = '2026-12-24T10:00:05.000Z';
const open = { id: 'card-1', status: 'open', resolvedAt: null, resolutionNote: null, metadata: {} } as unknown as InboxCard;
const closed = { ...open, status: 'done', resolvedAt: AT, resolutionNote: 'accept on all', metadata: { closedByWords: { at: AT, words: 'accept on all' } } } as InboxCard;
const pressed = { ...closed, resolutionNote: 'answered_in_dusk', metadata: {} } as InboxCard;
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
