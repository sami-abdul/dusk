import { afterEach, describe, expect, it, vi } from 'vitest';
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
  const online = () => vi.waitFor(async () => expect((await d.feed()).environments).toMatchObject([{ status: 'online' }]), { timeout: 5000 });
  await online();
  await vi.waitFor(() => expect(t3.state.subscribed).toEqual(expect.arrayContaining(['pages', 'form'])));
  const page = new AbortController();
  cleanup.push(() => page.abort());
  await fetch(`${await d.app.listen({ port: 0, host: '127.0.0.1' })}/api/events`, { signal: page.signal });
  const events: { threadIds: string[]; dbChanged: boolean; at: number }[] = [];
  d.sync.subscribeTimeline(({ threadIds, dbChanged }) => events.push({ threadIds, dbChanged, at: performance.now() }));
  await later();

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
  /** T3 writes something, and Dusk looks. Returns the threads whose conversations pages are to ask for again. */
  const named = async () => {
    events.length = 0;
    history.stores();
    expect(await d.sync.syncT3Fast()).toMatchObject({ dbChanged: true });
    return events.flatMap((event) => event.threadIds);
  };
  return { t3, history, d, events, writes, read, named, online };
}

describe('An open conversation', () => {
  it('is read again only once T3 said something of its thread', async () => {
    const { t3, d, writes, read } = await here();
    expect(await read()).toEqual(['I read the pages.', 1]);
    expect(await read()).toEqual(['I read the pages.', 0]);

    writes('form', 'I filled in the form.');
    t3.live('pages', 'turn-item.updated', { type: 'command_execution', status: 'completed' });
    t3.live('pages', 'node.updated', { status: 'completed' });
    t3.send(t3.updated({ ...t3.rows.get('pages')!, updatedAt: at(3), itemCount: 5 }));
    await later();
    expect(await read()).toEqual(['I read the pages.', 0]);

    writes('pages', 'I found three mistakes.');
    await later();
    expect(await read()).toEqual(['I found three mistakes.', 1]);
    expect(await read()).toEqual(['I found three mistakes.', 0]);

    // The agent has a message now, T3 renames the thread, and a newer T3 tells something not known here, also in another form.
    for (const news of [
      () => t3.live('pages', 'turn-item.updated', { type: 'user_message', status: 'completed' }),
      () => t3.send(t3.updated({ ...t3.rows.get('pages')!, title: 'Pages' })),
      () => t3.live('pages', 'message.removed', { id: 'pages-1' }),
      () => t3.live('pages', { name: 'message.removed' } as never, { id: 'pages-1' }),
    ]) {
      news();
      await later();
      expect((await read())[1]).toBe(1);
      expect((await read())[1]).toBe(0);
    }
    // Another part of the conversation is a question of its own.
    expect((await d.call('GET', '/threads/pages/messages?limit=1')).body.messages).toHaveLength(1);
  });

  it('is read each time while the link is away or silent, and after it was', async () => {
    const { t3, history, writes, read, online } = await here();
    await read();
    t3.state.away = true;
    t3.drop();
    await later();
    writes('pages', 'I went on alone.', { silent: true });
    expect(await read()).toEqual(['I went on alone.', 1]);
    expect((await read())[1]).toBe(1);

    t3.state.away = false;
    await online();
    await later();
    expect((await read())[1]).toBe(1);
    expect((await read())[1]).toBe(0);

    // T3 no longer tells what this one thread does, until news of it has Dusk ask again and T3 answers.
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
    await later();
    expect((await read())[1]).toBe(1);
    expect((await read())[1]).toBe(0);

    // T3 writes for seconds and says nothing. Once it speaks again, nobody gets what they read before that.
    writes('pages', 'Nobody heard this.', { silent: true });
    history.stores(5000);
    expect(await read()).toEqual(['Nobody heard this.', 1]);
    expect((await read())[1]).toBe(1);
    history.stores();
    writes('form', 'I filled in the form.');
    await later();
    expect(await read()).toEqual(['Nobody heard this.', 1]);
  });

  it('is not the one from before the link went away, also when T3 begins with something else than its threads', async () => {
    const { t3, writes, read, online } = await here();
    const quiet = listed('notes', 'notes');
    t3.hold(quiet, [said('notes-1', 'assistant', 'Two notes.', 1)]);
    writes('notes', 'Three notes.', { silent: true });
    t3.send(t3.updated(quiet));
    await later();
    expect(await read('notes')).toEqual(['Three notes.', 1]);
    expect((await read('notes'))[1]).toBe(0);
    t3.state.away = true;
    t3.drop();
    await later();
    writes('notes', 'Four notes.', { silent: true });
    t3.state.firstMessage = t3.details();
    t3.state.away = false;
    await online();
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

  it('is not asked for again when T3 changed and the link said where, and is when the link is away', async () => {
    const { t3, history, d, events, online } = await here();
    await d.sync.syncNow();
    const unnamed = () => events.filter((event) => event.dbChanged && event.threadIds.length === 0).length;
    events.length = 0;
    history.stores();
    expect(await d.sync.syncT3Fast()).toMatchObject({ dbChanged: true });
    expect(unnamed()).toBe(0);

    t3.state.away = true;
    t3.drop();
    await later();
    history.stores();
    expect(await d.sync.syncT3Fast()).toMatchObject({ dbChanged: true });
    expect(unnamed()).toBe(1);

    // What the link missed can be about any thread.
    events.length = 0;
    t3.state.away = false;
    await online();
    await vi.waitFor(() => expect(unnamed()).toBe(1), { timeout: 5000 });
  });

  it('is asked for again with every change of T3 when the link does not hold its thread', async () => {
    const { t3, history, d, read, named } = await here();
    const closed = listed('closed', 'closed', { settledAt: at(2) });
    history.hold(closed, [said('closed-1', 'assistant', 'All set.', 1)]);
    t3.send(t3.updated(closed));
    await d.sync.syncNow();
    expect(await named()).toEqual([]);
    await read();
    await read('closed');
    expect(await named()).toEqual(['closed']);
    expect(await named()).toEqual(['closed']);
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
