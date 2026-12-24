import { afterEach, describe, expect, it } from 'vitest';
import { date, row, standInT3 } from './stand-in-t3.js';
import { SHELL, WATCH, contract, type T3UnderTest } from './t3-contract.js';

/*
 * The other tests talk to a stand-in for T3. Here it answers the same list of checks as real T3
 * servers do in `scripts/t3-check`, so it cannot allow what they refuse.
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
    code: async (scopes) => t3.makeCode([...scopes]),
    // Nothing else runs in here, so its agent need not take as long.
    script: async (threadId, steps) => t3.script(threadId, steps.map((step) => ('wait' in step ? { wait: step.wait / 3 } : step))),
    answer: async (threadId, text) => t3.answer(threadId, text),
    readRepositories: async () => { t3.readRepositories(); },
  };
}

describe('The stand-in answers as T3 does', () => {
  for (const { name, check } of contract) it(name, async () => check(await underTest()));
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

  it('nothing at all to nobody', async () => {
    const t3 = await standInT3('laptop', cleanup);
    expect(() => t3.update(SHELL, { kind: 'thread.updated', thread: row })).toThrow('Nobody follows');
  });
});
