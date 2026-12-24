import { afterEach, describe, expect, it, vi } from 'vitest';
import { KeptConversations } from '../kept-conversations.js';
import type { ThreadMessageItem } from '../types.js';
import {
  anotherMachine, at, cleanup, cleanUp, database, dusk, later, listed, ownHistory, pair, said, type Listed, type Said,
} from './fixtures/linked-machine.js';

afterEach(cleanUp);

/** A thread whose agent is at work. */
const atWork = (id: string): [Listed, Said[]] => [
  listed(id, id, { status: 'running', activeRunId: `run:${id}:1`, latestRunCompletedAt: null }),
  [said(`${id}-start`, 'user', 'Please begin.', 0), said(`${id}-1`, 'assistant', 'I read the pages.', 1)],
];

/** This computer, connected to its T3, with a page open. Agents work in the threads `pages` and `form`. */
async function here() {
  const t3 = await anotherMachine();
  const history = ownHistory();
  for (const thread of [atWork('pages'), atWork('form')]) {
    t3.hold(...thread);
    history.hold(...thread);
  }
  const dbPath = database();
  pair(dbPath, { local: t3 });
  const d = await dusk(null, dbPath, history.config);
  const linked = async () => (await d.feed()).environments[0].status === 'online';
  const online = () => vi.waitFor(async () => expect(await linked()).toBe(true), { timeout: 5000 });
  await online();
  /** The link breaks, and T3 cannot be reached until it `returns`. */
  const leaves = async () => {
    t3.state.away = true;
    t3.drop();
    await vi.waitFor(async () => expect(await linked()).toBe(false), { timeout: 4000 });
  };
  const returns = async () => {
    t3.state.away = false;
    await online();
  };
  await vi.waitFor(() => expect(t3.state.subscribed).toEqual(expect.arrayContaining(['pages', 'form'])));
  const page = new AbortController();
  cleanup.push(() => page.abort());
  await fetch(`${await d.app.listen({ port: 0, host: '127.0.0.1' })}/api/events`, { signal: page.signal });
  const events: { threadIds: string[]; dbChanged: boolean; at: number }[] = [];
  d.sync.subscribeTimeline(({ threadIds, dbChanged }) => events.push({ threadIds, dbChanged, at: performance.now() }));
  await later();

  /** How often pages were told that any conversation may be another one now. */
  const unnamed = () => events.filter((event) => event.dbChanged && event.threadIds.length === 0).length;
  /** The agent of a thread writes something. T3 stores it, and says so over the link unless it is `silent`. */
  let minute = 2;
  const writes = (id: string, text: string, { silent = false } = {}) => {
    const message = said(`${id}-${minute}`, 'assistant', text, minute);
    minute += 1;
    const messages = [...t3.messages.get(id)!, message];
    t3.hold(t3.rows.get(id)!, messages);
    history.hold(t3.rows.get(id)!, messages);
    if (!silent) t3.live(id, 'message.updated', message);
  };
  /** Asks for a conversation as an open card does. Returns its last words, and how often T3's history was asked. */
  const read = async (id = 'pages') => {
    const before = history.starts();
    const { status, body } = await d.call('GET', `/threads/${id}/messages?limit=16`);
    expect(status).toBe(200);
    return [(body.messages as ThreadMessageItem[]).at(-1)!.text, history.starts() - before];
  };
  /** Asks until what T3 said of the thread is through, and so has it read again. Returns its last words. */
  const newly = (id = 'pages') => vi.waitFor(async () => {
    const [words, starts] = await read(id);
    expect(starts).toBe(1);
    return words;
  }, { timeout: 4000 });
  /** Asks until T3 has said all it has to say of the thread, and nothing is read any more. */
  const quiet = (id = 'pages') => vi.waitFor(async () => expect((await read(id))[1]).toBe(0), { timeout: 4000 });
  /** T3 writes something, and Dusk looks. Returns the threads whose conversations pages are to ask for again. */
  const named = async () => {
    events.length = 0;
    history.stores();
    expect(await d.sync.syncT3Fast()).toMatchObject({ dbChanged: true });
    return [...new Set(events.flatMap((event) => event.threadIds))].sort();
  };
  return { t3, history, d, events, leaves, returns, unnamed, writes, read, newly, quiet, named };
}

describe('An open conversation', () => {
  it('is read again once its agent said something', async () => {
    const { writes, read, newly } = await here();
    expect(await read()).toEqual(['I read the pages.', 1]);
    expect(await read()).toEqual(['I read the pages.', 0]);
    writes('pages', 'I found three mistakes.');
    expect(await newly()).toBe('I found three mistakes.');
    expect(await read()).toEqual(['I found three mistakes.', 0]);
  });

  it('is not read again for another thread, or for a step its agent took', async () => {
    const { t3, writes, read, newly } = await here();
    await read();
    await read('form');
    t3.live('pages', 'turn-item.updated', { type: 'command_execution', status: 'completed' });
    t3.live('pages', 'node.updated', { status: 'completed' });
    t3.send(t3.updated({ ...t3.rows.get('pages')!, updatedAt: at(3), itemCount: 5 }));
    // Once the last thing T3 said is through, so is all before it.
    writes('form', 'I filled in the form.');
    expect(await newly('form')).toBe('I filled in the form.');
    expect(await read()).toEqual(['I read the pages.', 0]);
  });

  it('is read again when its agent got a message, T3 renames it, or a newer T3 says something not known here', async () => {
    const { t3, read, newly } = await here();
    t3.state.strange = true;
    await read();
    for (const news of [
      () => t3.live('pages', 'turn-item.updated', { type: 'user_message', status: 'completed' }),
      () => t3.send(t3.updated({ ...t3.rows.get('pages')!, title: 'Pages' })),
      () => t3.live('pages', 'message.removed', { id: 'pages-1' }),
      () => t3.live('pages', { name: 'message.removed' } as never, { id: 'pages-1' }),
      () => t3.send({ kind: 'thread.rolled-back', id: 'pages' }),
      () => t3.send({ kind: ['thread.updated'] }),
    ]) {
      news();
      await newly();
      expect((await read())[1]).toBe(0);
    }
  });

  it('is read once for two pages that ask at the same moment, and again for another part of it', async () => {
    const { history, d, read } = await here();
    const before = history.starts();
    await Promise.all([read(), read()]);
    expect(history.starts() - before).toBe(1);
    expect((await d.call('GET', '/threads/pages/messages?limit=1')).body.messages).toHaveLength(1);
    expect(history.starts() - before).toBe(2);
  });

  it('is read anew for a page that asks again while a read hangs', async () => {
    const kept = new KeptConversations<{ text: string }, 'failed'>(() => ({ files: null, news: 'the same' }));
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    void kept.get('pages', '16', () => new Promise(() => undefined));
    const read = vi.fn(async () => ({ text: 'I read the pages.' }));
    clock.mockReturnValue(5_000);
    void kept.get('pages', '16', read);
    expect(read).not.toHaveBeenCalled();
    clock.mockReturnValue(15_000);
    expect(await kept.get('pages', '16', read)).toEqual({ text: 'I read the pages.' });
    clock.mockReturnValue(40_000);
    await kept.get('pages', '16', read);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('is read each time while the link is away, and once it is back', async () => {
    const { leaves, returns, writes, read, quiet } = await here();
    await read();
    await leaves();
    writes('pages', 'I went on alone.', { silent: true });
    expect(await read()).toEqual(['I went on alone.', 1]);
    expect((await read())[1]).toBe(1);
    await returns();
    expect((await read())[1]).toBe(1);
    await quiet();
  });

  it('is read each time while T3 does not tell what its agent does, and once it does', async () => {
    const { t3, writes, read, newly, quiet } = await here();
    await read();
    // Until news of the thread has Dusk ask again and T3 answers.
    t3.ends('pages');
    await later();
    t3.state.slowToTell = true;
    for (const words of ['I said this to nobody.', 'Nor did anybody hear this.']) {
      writes('pages', words, { silent: true });
      expect(await read()).toEqual([words, 1]);
      expect((await read())[1]).toBe(1);
      t3.send(t3.updated(t3.rows.get('pages')!));
      await later();
    }
    t3.live('pages', 'turn-item.updated', { type: 'user_message', status: 'completed' });
    await newly();
    await quiet();
  });

  it('is read each time while T3 writes and says nothing, and once it speaks again', async () => {
    const { history, writes, read, quiet } = await here();
    await read();
    writes('pages', 'Nobody heard this.', { silent: true });
    history.stores(5000);
    expect(await read()).toEqual(['Nobody heard this.', 1]);
    expect((await read())[1]).toBe(1);
    history.stores();
    writes('form', 'I filled in the form.');
    await quiet();
    expect(await read()).toEqual(['Nobody heard this.', 0]);
  });

  it('is not the one from before the link went away, also when T3 begins with something else than its threads', async () => {
    const { t3, leaves, returns, writes, read, quiet } = await here();
    const still = listed('notes', 'notes');
    t3.hold(still, [said('notes-1', 'assistant', 'Two notes.', 1)]);
    writes('notes', 'Three notes.', { silent: true });
    t3.send(t3.updated(still));
    await quiet('notes');
    expect(await read('notes')).toEqual(['Three notes.', 0]);
    await leaves();
    writes('notes', 'Four notes.', { silent: true });
    t3.state.firstMessage = t3.details();
    await returns();
    expect(await read('notes')).toEqual(['Four notes.', 1]);
  });

  it('hears at once that it changed, and then from time to time while the agent writes', async () => {
    const { events, writes } = await here();
    events.length = 0;
    const wroteAt = performance.now();
    writes('pages', 'One.');
    await vi.waitFor(() => expect(events.filter((event) => event.threadIds.includes('pages'))).toHaveLength(1));
    expect(performance.now() - wroteAt).toBeLessThan(1000);
    writes('pages', 'Two.');
    await later();
    writes('pages', 'Three.');
    writes('form', 'I filled in the form.');
    await vi.waitFor(() => expect(events.filter((event) => event.threadIds.includes('pages'))).toHaveLength(2), { timeout: 5000 });
    const [first, second] = events.filter((event) => event.threadIds.includes('pages'));
    expect(second.at - first.at).toBeGreaterThan(2400);
    expect([first.threadIds, second.threadIds]).toEqual([['pages'], ['pages', 'form']]);
  });

  it('is not asked for again when T3 changed and the link said where', async () => {
    const { history, d, unnamed } = await here();
    await d.sync.syncNow();
    history.stores();
    expect(await d.sync.syncT3Fast()).toMatchObject({ dbChanged: true });
    expect(unnamed()).toBe(0);
  });

  it('is asked for again when T3 changed while the link is away, and once it is back', async () => {
    const { history, d, events, leaves, returns, unnamed } = await here();
    await d.sync.syncNow();
    await leaves();
    history.stores();
    expect(await d.sync.syncT3Fast()).toMatchObject({ dbChanged: true });
    expect(unnamed()).toBe(1);

    // What the link missed can be about any thread.
    events.length = 0;
    await returns();
    await vi.waitFor(() => expect(unnamed()).toBe(1), { timeout: 4000 });
  });

  it('is asked for again with every change of T3 when the link does not hold its thread', async () => {
    const { t3, history, d, leaves, writes, read, named } = await here();
    const closed = listed('closed', 'closed', { settledAt: at(2) });
    history.hold(closed, [said('closed-1', 'assistant', 'All set.', 1)]);
    t3.send(t3.updated(closed));
    await d.sync.syncNow();
    expect(await named()).toEqual([]);
    await read();
    for (let i = 0; i < 2; i++) {
      await read('closed');
      expect(await named()).toEqual(['closed']);
    }
    // No page has it open any more, since none asked again.
    expect(await named()).toEqual([]);

    // Without the link, a pass finds what changed on T3's list, where a closed thread is not.
    await read('closed');
    await leaves();
    writes('form', 'I filled in the form.', { silent: true });
    expect(await named()).toEqual(['closed', 'form']);
  });

  it('is asked for again when T3 says what nobody here can read, as that may be about any of them', async () => {
    const { t3, unnamed } = await here();
    expect(unnamed()).toBe(0);
    t3.state.strange = true;
    t3.send({ kind: 'thread.rolled-back', id: 'pages' });
    await vi.waitFor(() => expect(unnamed()).toBe(1), { timeout: 4000 });
  });

  it('is asked for again once T3 speaks after a silence, as it may have left something out', async () => {
    const { history, d, events, unnamed, writes, read } = await here();
    await d.sync.syncNow();
    expect(await read()).toEqual(['I read the pages.', 1]);
    writes('pages', 'Nobody heard this.', { silent: true });
    history.stores(5000);
    expect(await d.sync.syncT3Fast()).toMatchObject({ dbChanged: true });
    events.length = 0;
    history.stores();
    writes('form', 'I filled in the form.');
    await later();
    expect(await read()).toEqual(['Nobody heard this.', 1]);
    await vi.waitFor(() => expect(unnamed()).toBe(1), { timeout: 4000 });
  });

  it('is asked for again after a read that failed, or that brought only a part', async () => {
    const { history, d, writes, read, named } = await here();
    await d.sync.syncNow();
    history.breaks();
    expect((await d.call('GET', '/threads/pages/messages?limit=16')).status).toBe(502);
    history.works();
    expect(await named()).toEqual(['pages']);
    await read();
    expect(await named()).toEqual([]);
    /** Reads and T3's writes take turns. A sync before them has seen what changed for the cards. */
    const readsWhilePartial = async () => {
      await later();
      await d.sync.syncNow();
      for (let i = 0; i < 2; i++) {
        expect((await read())[1]).toBeGreaterThan(0);
        expect(await named()).toEqual(['pages']);
      }
    };

    // Whether an agent works cannot be read.
    history.change('ALTER TABLE orchestration_v2_projection_runs RENAME COLUMN requested_at TO asked_at');
    writes('pages', 'I found three mistakes.');
    await readsWhilePartial();
    history.change('ALTER TABLE orchestration_v2_projection_runs RENAME COLUMN asked_at TO requested_at');
    await d.sync.syncNow();
    expect((await read())[1]).toBeGreaterThan(0);
    expect((await read())[1]).toBe(0);
    expect(await named()).toEqual([]);

    // The reader masked a link, and T3's command, which knows it, does not answer.
    writes('pages', 'Sign in at https://id.example.com/authorize?response_type=code&client_id=[masked:high-entropy]');
    await readsWhilePartial();
  });
});
