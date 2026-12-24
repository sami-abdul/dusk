import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closedIn } from '../t3-host/asks.js';
import { createHarness, minsAgo } from './fixtures/inbox-harness.js';
import { anotherMachine, at, cleanUp, DONE, dusk, listed, said } from './fixtures/linked-machine.js';

vi.mock('../collectors/health.js', async () => (await import('./fixtures/quiet-sources.js')).quietHealth());
vi.mock('../collectors/trackers.js', async () => (await import('./fixtures/quiet-sources.js')).quietTrackers('2026-12-20'));
vi.mock('../services/push.js', async () => (await import('./fixtures/quiet-sources.js')).quietPush());
// Rules that fail for one text, as a rule nobody knows of yet may: one that reads what a message asks, one that
// compares the questions of a thread after that, and one that weighs a stored card again.
const { UNREADABLE, NOT_COMPARED, NOT_WEIGHED } = vi.hoisted(() => ({
  UNREADABLE: 'in a year that no calendar has', NOT_COMPARED: 'in a colour that no screen has', NOT_WEIGHED: 'in a size that no paper has',
}));
vi.mock('../collectors/deadlines.js', async (original) => {
  const real = await original<typeof import('../collectors/deadlines.js')>();
  const itemDeadline: typeof real.itemDeadline = (ask, ...rest) => {
    if (ask.includes(UNREADABLE)) throw new RangeError('Invalid time value');
    return real.itemDeadline(ask, ...rest);
  };
  return { ...real, itemDeadline };
});
vi.mock('../services/card-dedup.js', async (original) => {
  const real = await original<typeof import('../services/card-dedup.js')>();
  const cardResolutions: typeof real.cardResolutions = (cards, ...rest) => {
    if (cards.some((card) => card.summary.includes(NOT_COMPARED))) throw new RangeError('Invalid colour');
    return real.cardResolutions(cards, ...rest);
  };
  return { ...real, cardResolutions };
});
vi.mock('../collectors/t3.js', async (original) => {
  const real = await original<typeof import('../collectors/t3.js')>();
  const evaluateT3ThreadAsksAsync: typeof real.evaluateT3ThreadAsksAsync = async (args) => {
    if (args.storedCards?.some((card) => card.summary.includes(NOT_WEIGHED))) throw new RangeError('Invalid size');
    return real.evaluateT3ThreadAsksAsync(args);
  };
  return { ...real, evaluateT3ThreadAsksAsync };
});

const asks = (ask: string) => `Ready for you.\n\nNEEDS YOU\nNeeds operator: ${ask}\nDefault: wait`;

const EVERY = { first: 'Pick a colour for the first page', odd: 'Pick a colour for the odd page', last: 'Pick a colour for the last page' };
afterEach(cleanUp);

describe('a thread on this computer with something in it that cannot be read', () => {
  let h: ReturnType<typeof createHarness>;
  beforeEach(() => {
    h = createHarness();
    for (const [name, ask] of Object.entries(EVERY)) {
      h.seedThread(name, 20, `Alpha ${name}`, { extraPayload: { pullRequests: [{ repository: 'northwind/site', number: 7, snapshot: { state: 'open' } }] } });
      h.seedMessage(`ask-${name}`, name, 'assistant', asks(ask), minsAgo(20));
    }
  });
  afterEach(() => h.cleanup());
  /** What waits in the Inbox, by thread. */
  const waiting = () => Object.fromEntries(h.store.listCards('open').map((card) => [card.threadId, card.summary]));
  const coverage = () => JSON.parse(h.store.getMeta('t3_coverage')!);
  const change = (table: string, set: string) => h.projection.exec(`UPDATE orchestration_v2_projection_${table} SET ${set} WHERE thread_id = 'odd'`);
  it.each([
    ['an entry among its pull requests that is none', () => change('threads', `payload_json = json_set(payload_json, '$.pullRequests[1]', json('null'))`)],
    ['a message whose status is no word', () => change('messages', `payload_json = json_set(payload_json, '$.status', 5)`)],
    ['no date of its last change', () => change('threads', 'updated_at = NULL')],
  ])('is listed with the others when it has %s', async (_, makeOdd) => {
    makeOdd();
    await h.syncEngine.syncNow(false);
    expect(waiting()).toEqual(EVERY);
    expect(h.store.listWorkstreams().map((row) => row.threadId).sort()).toEqual(['first', 'last', 'odd']);
  });

  it('keeps no other thread away when a rule fails on it, and keeps its own card until it can be read again', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await h.syncEngine.syncNow(false);
    expect(waiting()).toEqual(EVERY);
    expect(coverage().incomplete).toBe(false);

    h.seedMessage('ask-odd-2', 'odd', 'assistant', asks(`Pick a font ${UNREADABLE}`), minsAgo(5));
    h.seedMessage('ask-last-2', 'last', 'assistant', asks('Pick a font for the last page'), minsAgo(5));
    for (let i = 0; i < 2; i++) await h.syncEngine.syncNow(false);
    expect(waiting()).toEqual({ ...EVERY, last: 'Pick a font for the last page' });
    expect(coverage()).toMatchObject({ incomplete: true, threadsUnread: 1 });
    expect(h.store.listWorkstreams().map((row) => row.threadId).sort()).toEqual(['first', 'last', 'odd']);
    expect(log.mock.calls.filter(([line]) => String(line).includes('could not be read'))).toEqual([['[t3] thread odd could not be read:', 'RangeError']]);

    h.seedMessage('ask-odd-2', 'odd', 'assistant', asks('Pick a font for the odd page'), minsAgo(5));
    await h.syncEngine.syncNow(false);
    expect(waiting()).toMatchObject({ odd: 'Pick a font for the odd page' });
    expect(coverage()).not.toHaveProperty('threadsUnread');
  });

  it('keeps a draft in it until the whole thread can be read, whatever the agent said of it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.seedMessage('draft-odd', 'odd', 'assistant', `**Draft for Dana Reyes, email**\n\nThe page is ready.\n\n${asks('Send the draft to Dana Reyes')}`, minsAgo(15));
    await h.syncEngine.syncNow(false);
    const drafts = () => h.store.listComms().filter((row) => row.direction === 'outbound_draft').map((row) => row.state);
    expect(drafts()).toEqual(['pending_review']);

    // The agent is done with a note about the draft, which closes it.
    const change = 'Leave it out.';
    h.seedMessage('note-odd', 'odd', 'user', change, minsAgo(10));
    h.store.recordDispatchedReply('odd', null, 'hash', minsAgo(10), 'note-odd', null, null, null, { draftId: h.store.listComms()[0].id, change });
    h.seedMessage('done-odd', 'odd', 'assistant', DONE, minsAgo(8));
    h.seedMessage('ask-odd-2', 'odd', 'assistant', asks(`Pick a font ${NOT_COMPARED}`), minsAgo(5));
    await h.syncEngine.syncNow(false);
    expect([drafts(), coverage().threadsUnread]).toEqual([['pending_review'], 1]);

    h.seedMessage('ask-odd-2', 'odd', 'assistant', asks('Pick a font for the odd page'), minsAgo(5));
    await h.syncEngine.syncNow(false);
    expect([drafts(), coverage().threadsUnread]).toEqual([['archived'], undefined]);
  });

  it('keeps no other thread away when a rule fails on a card of it from before what is read now', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const old = `Pick a page ${NOT_WEIGHED}`;
    h.seedMessage('ask-odd', 'odd', 'assistant', asks(old), minsAgo(20));
    await h.syncEngine.syncNow(false);
    expect(waiting()).toEqual({ ...EVERY, odd: old });

    // The agent wrote so much since that the question itself is not read any more.
    for (let i = 0; i < 60; i++) h.seedMessage(`page-${i}`, 'odd', 'assistant', i < 59 ? `Page ${i} is there.` : DONE, minsAgo(19 - i / 4));
    h.seedMessage('ask-last-2', 'last', 'assistant', asks('Pick a font for the last page'), minsAgo(5));
    await h.syncEngine.syncNow(false);
    expect(waiting()).toEqual({ ...EVERY, odd: old, last: 'Pick a font for the last page' });
    expect(coverage()).toMatchObject({ incomplete: true, threadsUnread: 1 });
  });
});

describe('a thread on a linked machine', () => {
  it('keeps no other thread away when a rule fails on a message in it, and is listed as T3 lists it', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t3 = await anotherMachine();
    const working = { status: 'running', activeRunId: 'run:odd:1', latestRunCompletedAt: null };
    for (const [name, ask] of Object.entries(EVERY)) {
      t3.hold(listed(name, `Alpha ${name}`, name === 'odd' ? working : {}), name === 'odd' ? [said('u-odd', 'user', 'Go on', 0)] : [said(`ask-${name}`, 'assistant', asks(ask), 1)]);
    }
    const inbox = await dusk(t3);
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual(['first', 'last']), { timeout: 5000 });

    const odd = said('ask-odd', 'assistant', asks(`Pick a font ${UNREADABLE}`), 5);
    t3.hold(t3.rows.get('odd')!, [...t3.messages.get('odd')!, odd]);
    expect(t3.live('odd', 'message.updated', odd)).toBe(true);
    t3.hold(listed('new', 'Alpha new'), [said('ask-new', 'assistant', asks('Pick a colour for the new page'), 6)]);
    t3.send(t3.updated(t3.rows.get('new')!));
    // It is still the first connection.
    await vi.waitFor(async () => expect([await inbox.cards(), t3.state.sockets]).toEqual([['first', 'last', 'new'], 1]), { timeout: 3000 });
    expect(await inbox.threads()).toEqual(['first', 'last', 'new', 'odd']);
    expect(log.mock.calls.filter(([line]) => String(line).includes('could not be read'))).toEqual([['[t3] message ask-odd could not be read:', 'RangeError']]);
  });

  it('keeps its questions as they are when a message in it cannot be read any more, and the inbox says so until the person writes there', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t3 = await anotherMachine();
    const inbox = await dusk(t3);
    /** T3 lists the thread as changed, and Dusk reads its messages again. */
    const says = async (minute: number, messages: ReturnType<typeof said>[], more: object = {}) => {
      t3.hold(listed('odd', 'Alpha odd', { updatedAt: at(minute), ...more }), messages);
      await vi.waitFor(() => expect(t3.send(t3.updated(t3.rows.get('odd')!))).toBe(true));
    };
    /** What became of its questions, and how many threads the inbox calls read in part. */
    const shows = (asks: object, unread?: number) => vi.waitFor(async () => {
      expect([inbox.asks(), (await inbox.call('GET', '/snapshot')).body.t3Coverage?.threadsUnread]).toEqual([asks, unread]);
    }, { timeout: 3000 });
    const first = said('ask-1', 'assistant', asks(EVERY.first), 1);
    const second = said('ask-2', 'assistant', asks(EVERY.odd), 5);
    await says(1, [first]);
    await shows({ 'odd/ask-1': 'open' });
    await says(5, [first, second]);
    await shows({ 'odd/ask-1': 'superseded_in_t3', 'odd/ask-2': 'open' });

    // The second question comes again, in words on which a rule fails.
    const odd = { ...second, text: asks(`Pick a font ${UNREADABLE}`), updatedAt: at(6) };
    await says(6, [first, odd]);
    await shows({ 'odd/ask-1': 'superseded_in_t3', 'odd/ask-2': 'open' }, 1);
    await says(7, [first, odd, said('u-odd', 'user', 'The blue one', 7)], { latestUserAuthoredMessageAt: at(7) });
    await shows({ 'odd/ask-1': 'superseded_in_t3', 'odd/ask-2': 'answered_in_t3' });
  });

  it('takes the answer to a question that cannot be read any more, as long as its words are the same', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { id: askId, updatedAt: askAt, ...odd } = said('ask-odd', 'assistant', asks(`Pick a font ${UNREADABLE}`), 5);
    const refusal = (body: string) => closedIn({ kind: 'closing', askId, askAt, content: { body } }, [{ ...odd, id: askId, updatedAt: askAt }]);
    expect([refusal(odd.text), refusal(asks('Pick a font'))]).toEqual([null, 'reworded_in_t3']);
  });

  it('is read when T3 names a writer in it whom Dusk does not know', async () => {
    const t3 = await anotherMachine();
    t3.hold(listed('odd', 'Alpha odd'), [
      { ...said('note', 'user', 'Went through 12 pages', 0), role: 'checker' as never }, said('ask-odd', 'assistant', asks(EVERY.odd), 1),
    ]);
    const inbox = await dusk(t3);
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual(['odd']), { timeout: 3000 });
  });
});
