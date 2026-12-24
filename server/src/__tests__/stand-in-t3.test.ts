import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { asSent, ask, date, inSight, installCommand, onlyWhatT3Sends, row, rowOf, standInT3 } from './stand-in-t3.js';
import { SHELL, SHORT_LIST, WATCH, contract, onLine, type T3UnderTest } from './t3-contract.js';

/*
 * The other tests talk to a stand-in for T3. Here it answers the same list of checks as real T3
 * servers do every night, so it cannot allow what they refuse.
 */

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const f of cleanup.splice(0).reverse()) await f(); });

/** A stand-in with a finished thread, one in the archive, one that is gone, and another machine it links to. */
async function underTest(): Promise<T3UnderTest> {
  const [t3, studio] = [await standInT3('laptop', cleanup), await standInT3('studio', cleanup)];
  t3.linkTo(studio, ['https://studio.example.ts.net']);
  t3.putAway('in-the-archive', 'archived');
  t3.putAway('thrown-away', 'deleted');
  return {
    origin: t3.origin, linked: studio.id, threads: { open: row.id, archived: 'in-the-archive', deleted: 'thrown-away' },
    code: async (scopes) => t3.makeCode([...scopes], 'Contract'),
    script: async (threadId, steps) => t3.script(threadId, steps),
    answer: async (threadId, text) => t3.answer(threadId, text),
    set: async (change) => { t3.set(change); },
    goBack: async (threadId, turns) => t3.goBack(threadId, turns),
    opens: async (by) => t3.open('Count the chairs', [{ say: 'Twelve.' }], by === 'agent' ? row.id : undefined),
    readRepositories: async () => { t3.readRepositories(); },
    oldWork: async () => {
      const settledAt = (minute: number) => new Date(Date.parse(date) + minute * 60_000).toISOString();
      t3.add({ id: 'sorted', settledAt: settledAt(0) });
      t3.add({ id: 'helper', settledAt: settledAt(0), lineage: { parentThreadId: 'sorted', relationshipToParent: 'subagent', rootThreadId: 'sorted' } });
      for (let i = 1; i <= 26; i++) t3.add({ id: `settled-${i}`, settledAt: settledAt(i) });
      return { settled: 'settled-1', subagent: 'helper' };
    },
  };
}

describe('The stand-in answers as T3 does', () => {
  // Some checks let an agent work for seconds, as long as a real T3 on a busy computer needs.
  for (const { name, check } of contract) it(name, async () => check(await underTest()), 20_000);

  // The shared check also takes a T3 that leaves nothing out, as an old one does. This one has to.
  it('leaves an idle subagent and the oldest of 26 settled threads out of the short list', async () => {
    const t3 = await standInT3('laptop', cleanup);
    t3.add({ id: 'helper', lineage: { parentThreadId: row.id, relationshipToParent: 'subagent', rootThreadId: row.id } });
    for (let i = 1; i <= 26; i++) t3.add({ id: `settled-${i}`, settledAt: new Date(Date.parse(date) + i * 60_000).toISOString() });
    await onLine(t3, t3.auth.token, async (line) => {
      const listed = async (options: object): Promise<string[]> => {
        const stream = line.request(SHELL, options);
        const first = await line.until('the list', () => line.values(stream)[0]);
        return first.snapshot.threads.map((one: { id: string }) => one.id);
      };
      const [all, short] = [await listed({}), await listed(SHORT_LIST)];
      expect(all).toHaveLength(28);
      expect(all.filter((id) => !short.includes(id))).toEqual(['helper', 'settled-1']);
    });
  }, 20_000);

  it.each(['its time is up', 'the `t3` command ended it'])('closes the socket of a session once %s', async (when) => {
    const [t3, root] = [await standInT3('laptop', cleanup), mkdtempSync(path.join(os.tmpdir(), 'stand-in-'))];
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const [command, runsOut] = [path.join(root, 't3'), when === 'its time is up'];
    installCommand(t3, command, path.join(root, 'args'));
    // Long enough to open the socket and ask on it, on a busy computer too.
    const given = t3.signIn(['orchestration:read'], runsOut ? 3 : 3600);
    await onLine(t3, given.token, async (line) => {
      await line.value('server.getConfig');
      if (!runsOut) execFileSync(command, ['auth', 'session', 'revoke', given.sessionId]);
      await line.until('the end of the socket', () => line.closed);
    });
    expect(t3.knows(given)).toBe(false);
  }, 20_000);
});

/**
 * Each of these threads was built on a T3 0.1.17 and on a 0.1.18, and read there for less and by watching it. Reads for the
 * whole were made on a 0.1.18, and 0.1.17 picks the messages for those by the same rule. The shared checks only ask for what
 * this app needs of such a read, because a T3 that sent more would break nothing.
 */
describe('The stand-in leaves out of a long thread what T3 was seen to leave out', () => {
  interface Turn { by?: 'user' | 'agent'; says: string[]; tools?: number; status?: string }
  /** What T3 sends, each message with the number of its turn, to somebody who asks once, for less or for the whole, or who begins to watch. */
  const sends = (turns: Turn[], asks: { watched?: boolean; whole?: boolean }) => {
    const tools = new Map<string, number>();
    let minute = 0;
    const messages = turns.flatMap(({ by = 'user', says, tools: used = 0 }, turn) => ['begins', ...says].map((text, i) => {
      const at = new Date(Date.parse(date) + ++minute * 60_000).toISOString();
      const message = { id: `${turn + 1}:${text}`, role: i ? 'assistant' : 'user', createdBy: i ? 'agent' : by, runId: `run-${turn + 1}`, createdAt: at, updatedAt: at };
      if (i === says.length) tools.set(message.id, used);
      return message;
    }));
    const runs = turns.map(({ status = 'completed' }, turn) => ({ id: `run-${turn + 1}`, status, userMessageId: `${turn + 1}:begins` }));
    return inSight(messages, runs, tools, asks).messages.map(({ id }) => id).join(' ');
  };
  const long = { says: ['asks', 'adds'], tools: 80 };
  const longer = { says: ['asks', 'adds'], tools: 520 };
  const fourteen = (by: 'user' | 'agent'): Turn[] => Array.from({ length: 14 }, (_, turn) => ({ by: turn ? by : 'user', says: ['steps', 'ends'] }));
  const from = (first: number) => Array.from({ length: 15 - first }, (_, i) => ['begins', 'steps', 'ends'].map((text) => `${first + i}:${text}`).join(' ')).join(' ');

  it.each<[string, Turn[], { once: string; whole: string; watched: string }]>([
    ['80 tools after the last word, while the turn runs', [{ ...long, status: 'running' }],
      { once: '1:begins 1:adds', whole: '1:begins 1:asks 1:adds', watched: '1:begins 1:asks 1:adds' }],
    ['a message that waits for the end of that', [{ ...long, status: 'running' }, { says: [], status: 'queued' }],
      { once: '1:begins 1:adds 2:begins', whole: '1:begins 1:asks 1:adds 2:begins', watched: '1:begins 1:asks 1:adds 2:begins' }],
    ['the turn of that message is over too', [long, { says: ['answers'] }],
      { once: '2:begins 2:answers 1:begins 1:adds', whole: '2:begins 2:answers', watched: '1:begins 1:asks 1:adds 2:begins 2:answers' }],
    ['520 tools, while the turn runs', [{ ...longer, status: 'running' }],
      { once: '1:begins 1:adds', whole: '1:begins 1:asks 1:adds', watched: '1:begins 1:asks 1:adds' }],
    ['520 tools, once it is over', [longer], { once: '1:begins 1:adds', whole: '', watched: '' }],
    ['fourteen short turns, all but the first started by another agent', fourteen('agent'), { once: from(1), whole: from(1), watched: from(1) }],
    ['fourteen short turns that a person started', fourteen('user'),
      { once: `${[1, 2, 3, 4].map((turn) => `${turn}:begins ${turn}:ends`).join(' ')} ${from(5)}`, whole: from(5), watched: from(5) }],
  ])('%s', (_what, turns, { once, whole, watched }) => {
    expect([sends(turns, {}), sends(turns, { whole: true }), sends(turns, { watched: true })]).toEqual([once, whole, watched]);
  });
});

describe('The stand-in sends nothing that T3 never sends', () => {
  const wrong: [string, string, object][] = [
    ['a row that names no turn although it failed', SHELL, { kind: 'thread.updated', thread: { ...row, status: 'failed', latestRunId: null } }],
    ['a row whose turn runs and is over', SHELL, { kind: 'thread.updated', thread: { ...row, status: 'completed', activeRunId: 'run-1' } }],
    ['a state no turn has', SHELL, { kind: 'thread.updated', thread: { ...row, status: 'thinking' } }],
    ['a message of nobody T3 knows', WATCH, { kind: 'event', event: { type: 'message.updated', payload: { id: 'm', role: 'agent', text: '', updatedAt: date } } }],
    ['an event T3 does not have', WATCH, { kind: 'event', event: { type: 'message.created', payload: {} } }],
  ];
  it.each(wrong)('%s', async (_what, stream, value) => {
    const t3 = await standInT3('laptop', cleanup);
    expect(() => t3.update(stream, value)).toThrow();
    expect(() => t3.update(stream, value)).not.toThrow('Nobody follows');
  });

  it('messages in another order than before, also after a read that held fewer', async () => {
    const t3 = await standInT3('laptop', cleanup);
    const later = { ...ask, id: 'later', updatedAt: '2026-01-01T00:01:00.000Z' };
    t3.state.messages = [ask, later];
    t3.state.messages = [later];
    expect(() => { t3.state.messages = [later, ask]; }).toThrow('the other way round');
  });

  it('nothing at all to nobody', async () => {
    const t3 = await standInT3('laptop', cleanup);
    expect(() => t3.update(SHELL, { kind: 'thread.updated', thread: row })).toThrow('Nobody follows');
  });

  it('nor may the smaller ones: the test in which one did fails once it is over', () => {
    const thinking = { kind: 'thread.updated', sequence: 1, location: 'active', thread: { ...rowOf({ told: row, runs: [] }), status: 'thinking' } };
    expect(asSent(SHELL, thinking)).toBe(thinking);
    expect(onlyWhatT3Sends).toThrow('a change of the list: thread.status');
    // The next test begins with nothing against it.
    expect(onlyWhatT3Sends).not.toThrow();
  });
});
