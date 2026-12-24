import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHarness, minsAgo } from './fixtures/inbox-harness.js';
import { anotherMachine, cleanUp, dusk, listed, said } from './fixtures/linked-machine.js';

vi.mock('../collectors/health.js', async () => (await import('./fixtures/quiet-sources.js')).quietHealth());
vi.mock('../collectors/trackers.js', async () => (await import('./fixtures/quiet-sources.js')).quietTrackers('2026-12-20'));
vi.mock('../services/push.js', async () => (await import('./fixtures/quiet-sources.js')).quietPush());
// A rule that fails for one text, as a rule nobody knows of yet may.
vi.mock('../collectors/deadlines.js', async (original) => {
  const real = await original<typeof import('../collectors/deadlines.js')>();
  const itemDeadline: typeof real.itemDeadline = (ask, ...rest) => {
    if (ask.includes(UNREADABLE)) throw new RangeError('Invalid time value');
    return real.itemDeadline(ask, ...rest);
  };
  return { ...real, itemDeadline };
});

const { UNREADABLE } = vi.hoisted(() => ({ UNREADABLE: 'in a year that no calendar has' }));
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
    const coverage = () => JSON.parse(h.store.getMeta('t3_coverage')!);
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

  it('is read when T3 names a writer in it whom Dusk does not know', async () => {
    const t3 = await anotherMachine();
    t3.hold(listed('odd', 'Alpha odd'), [
      { ...said('note', 'user', 'Went through 12 pages', 0), role: 'checker' as never }, said('ask-odd', 'assistant', asks(EVERY.odd), 1),
    ]);
    const inbox = await dusk(t3);
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual(['odd']), { timeout: 3000 });
  });
});
