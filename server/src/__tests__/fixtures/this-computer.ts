import { expect, vi } from 'vitest';
import type { ThreadMessageItem } from '../../types.js';
import { anotherMachine, cleanup, database, dusk, later, listed, ownHistory, pair, said, type Listed, type Said } from './linked-machine.js';

/** A thread whose agent is at work. */
export const atWork = (id: string): [Listed, Said[]] => [
  listed(id, id, { status: 'running', activeRunId: `run:${id}:1`, latestRunCompletedAt: null }),
  [said(`${id}-start`, 'user', 'Please begin.', 0), said(`${id}-1`, 'assistant', 'I read the pages.', 1)],
];

/** This computer, connected to its T3, with a page open. Agents work in the threads `pages` and `form`. */
export async function here(watchMs?: number) {
  const t3 = await anotherMachine();
  const history = ownHistory();
  for (const thread of [atWork('pages'), atWork('form')]) {
    t3.hold(...thread);
    history.hold(...thread);
  }
  const dbPath = database();
  pair(dbPath, { local: t3 });
  const d = await dusk(null, dbPath, history.config, watchMs);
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
  const stream = await fetch(`${await d.app.listen({ port: 0, host: '127.0.0.1' })}/api/events`, { signal: page.signal });
  // Node ends an answer that nobody holds any more, and then no page is open.
  cleanup.push(() => page.abort(stream));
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
  return { t3, history, d, page, events, leaves, returns, unnamed, writes, read, newly, quiet, named };
}
