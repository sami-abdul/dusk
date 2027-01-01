import { afterEach, describe, expect, it, vi } from 'vitest';
import * as history from '../adapters/t3-history.js';
import { loadConfig } from '../config.js';
import { linkedThread, LinkedThreads, type LinkedThread } from '../look/linked-thread.js';
import { localThread } from '../look/local-thread.js';
import { PlaceUnread, ThreadWaits, type LookPlace } from '../look/places.js';
import { threadPlace } from '../look/thread.js';
import { RpcClient } from '../t3-host/rpc-client.js';
import { anotherMachine, cleanup, cleanUp, listed, ownHistory, said, type Said } from './fixtures/linked-machine.js';

afterEach(cleanUp);

const ORDER = 'Ask Kim what runs in production and on which terms.\nAsk Kim to confirm today that the door needs a key.';
/** An order from long ago, 3,000 messages without it, and what the agent says of it today. */
const LONG: Said[] = [
  said('hello', 'user', 'Good morning, please begin with the website.', 0),
  said('order', 'user', ORDER, 1),
  said('taken', 'assistant', 'I filed them as WEB-63 and WEB-64.', 2),
  ...Array.from({ length: 3_000 }, (_, at) => (at % 40 === 39 ? said(`user-${at}`, 'user', 'Go ahead.', at + 3)
    : said(`agent-${at}`, 'assistant', at % 3 ? `Step ${at} of the website is done, and WEB-630 is next.` : `Kim has seen step ${at} of the website.`, at + 3))),
  said('moved', 'assistant', 'I moved WEB-63 and WEB-64 to Tuesday 29 Dec.', 3_100),
  said('ask', 'assistant', 'Needs operator:\n2. Tomorrow, the WEB-63 and WEB-64 questions to Kim.', 3_101),
];
const never = new AbortController().signal;

function here(messages: Said[], receipts: Parameters<typeof localThread>[2] = []): LookPlace {
  const local = ownHistory();
  local.hold(listed('thread', 'Website'), messages);
  return threadPlace(localThread({ ...loadConfig(), ...local.config }, 'thread', receipts));
}
async function linked(messages: Said[], canSearch = true) {
  const t3 = await anotherMachine();
  t3.state.canSearch = canSearch;
  t3.hold(listed('thread', 'Website'), messages);
  let open = () => {};
  const opened = new Promise<void>((resolve) => { open = resolve; });
  const client = new RpcClient({ environmentId: t3.id, target: { origin: t3.origin, kind: 'lan' }, session: t3.session, onEvent() {}, onChange: (is) => is && open(), owner: () => 'person' });
  cleanup.push(() => client.stop());
  client.start();
  await opened;
  const place = threadPlace(linkedThread({
    allowed: async () => { if (!client.ready) throw new Error('Offline.'); },
    newest: () => client.newest('thread'), part: (cursor, ms, shown) => client.part('thread', cursor, ms, shown), marked: (lines) => lines,
  }));
  return { t3, client, place };
}
const placesOf: [string, (messages: Said[]) => Promise<LookPlace>][] = [
  ['on this computer', async (messages) => here(messages)],
  ['on a linked computer', async (messages) => (await linked(messages)).place],
  ['on a linked computer without a search', async (messages) => (await linked(messages, false)).place],
];

describe.each(placesOf)('a thread %s', (_, place) => {
  it('is searched back to its first message', async () => {
    const thread = await place(LONG);
    const tickets = await thread.search('Send Kim the WEB-63 and WEB-64 questions', never);
    expect(tickets.hits.slice(0, 3).map(({ key }) => key)).toEqual(['ask', 'moved', 'taken']);
    expect(tickets.heldBy).toMatchObject({ 'web-64': 3 });
    expect((await thread.search('Kim production', never)).hits[0]).toMatchObject({ key: 'order', by: 'person', around: expect.stringContaining('what runs in production') });
    // The agent's answer comes with the order that it is an answer to.
    expect((await thread.open('taken', never)).map(({ id, by }) => [id, by])).toEqual([['order', 'person'], ['taken', 'agent']]);
    expect(await thread.open('nothing', never)).toEqual([]);
    expect(await thread.search('nobodywrotethis', never)).toMatchObject({ hits: [], more: false });
  });

  it('keeps an answer to a question for a password to itself', async () => {
    const thread = await place([
      said('build', 'assistant', 'The build is done. Which colour?', 0), said('blue', 'user', 'Blue, and tell Kim the zebra moved.', 1),
      said('asks', 'assistant', 'Please send me the password of the zebra account.', 2), said('gives', 'user', 'zebra stripes at noon', 3),
      said('code', 'assistant', 'The zebra code for the login is 482 913.', 4),
      ...Array.from({ length: 30 }, (_, at) => said(`later-${at}`, 'assistant', `Step ${at} is done.`, at + 5)),
    ]);
    const { hits } = await thread.search('zebra', never);
    expect(hits.map(({ key }) => key).sort()).toEqual(['asks', 'blue', 'code']);
    expect(JSON.stringify(hits)).not.toMatch(/stripes|482/);
    expect(await thread.open('gives', never)).toEqual([]);
  });

  it('keeps it to itself also when its own letters are in no question before it', async () => {
    const thread = await place([
      said('begin', 'user', 'Please open the shop on Monday, and mind the zebra door.', 0), said('asks', 'assistant', 'What is the password?', 1), said('gives', 'user', 'zug 4711 zzz', 2),
      said('done', 'assistant', 'It is open, and zug is in.', 3),
    ]);
    expect((await thread.search('zug', never)).hits.map(({ key }) => key)).toEqual(['done']);
    expect(await thread.open('gives', never)).toEqual([]);
  });

  it('keeps it to itself also when the agent had worked for very long before it asked', async () => {
    const thread = await place([
      ...Array.from({ length: 130 }, (_, at) => said(`step-${at}`, 'assistant', `Step ${at} of the shop is done.`, at)),
      said('asks', 'assistant', 'What is the password of the shop?', 130), said('gives', 'user', 'zebra stripes at noon', 131), said('done', 'assistant', 'The zebra is blue.', 132),
    ]);
    expect((await thread.search('zebra', never)).hits.map(({ key }) => key)).toEqual(['done']);
    expect(await thread.open('gives', never)).toEqual([]);
  });

  it('finds words in the middle of a very long message, and says when that middle is not there', async () => {
    const more = 'One more line of it.\n';
    const thread = await place([
      said('long', 'assistant', `The report.\n${more.repeat(1_000)}The zebra is blue.\n${more.repeat(1_000)}The end.`, 0), said('longest', 'assistant', `The other report.\n${more.repeat(26_000)}The end.`, 1),
    ]);
    expect((await thread.search('zebra', never)).hits[0].around).toContain('The zebra is blue.');
    const [long] = await thread.open('long', never);
    expect([long.text.includes('The zebra is blue.'), long.incomplete]).toEqual([true, undefined]);
    expect((await thread.open('longest', never))[0].incomplete).toBe('the middle of a very long message');
  });

  it('keeps a reply to itself when nobody can say what it answers, and masks a long one', async () => {
    const long = `The orange door opens with harbour7lamp, and 4268 or 648 913 on the pad. ${'Please tell Kim about the colour of the door and of the sign. '.repeat(3)}`;
    const thread = await place([
      said('asks', 'assistant', 'What is the password of the shop?', 0), ...Array.from({ length: 121 }, (_, at) => said(`step-${at}`, 'assistant', `Step ${at} of the shop is done.`, at + 1)),
      said('short', 'user', 'The orange one, 4268.', 130), said('long', 'user', long, 131),
    ]);
    const { hits } = await thread.search('orange', never);
    expect(hits.map(({ key }) => key)).toEqual(['long']);
    expect(await thread.open('short', never)).toEqual([]);
    const [{ text }] = (await thread.open('long', never)).slice(-1);
    expect(text).toContain('Please tell Kim about the colour');
    expect(text).not.toMatch(/harbour7lamp|4268|648|913/);
  });

  it('takes what stands beside the question above a reply for none of the person\'s words, and for no reason to show a short one', async () => {
    const line = `[Re: Say go | About: ${'The harbour office is open. '.repeat(8).trim()} | From your message of 28 December, 15:37 PKT.]`;
    const known = await place([said('asks', 'assistant', 'Which colour?', 0), said('says', 'user', `${line}\n\nThe orange one.`, 1)]);
    expect((await known.open('says', never)).at(-1)).toMatchObject({ by: 'person', text: '[Re: Say go]\n\nThe orange one.' });
    expect((await known.search('harbour', never)).hits).toEqual([]);
    const unknown = await place([
      said('asks', 'assistant', 'What is the password of the shop?', 0), ...Array.from({ length: 121 }, (_, at) => said(`step-${at}`, 'assistant', `Step ${at} of the shop is done.`, at + 1)),
      said('short', 'user', `${line}\n\nzebra stripes`, 130),
    ]);
    expect((await unknown.search('zebra', never)).hits).toEqual([]);
    expect(await unknown.open('short', never)).toEqual([]);
  });

  it.each(['Needs operator: 1. The PIN of the till.\n2. Which colour?', 'NEEDS YOU\nNeeds operator:\n1. The door code.\n2. Which colour?'])('keeps the answer to an item that wants a secret to itself: %s', async (asks) => {
    const thread = await place([said('asks', 'assistant', asks, 0), said('gives', 'user', 'It is the orange one, 4672.', 1), said('done', 'assistant', 'The orange door is open.', 2)]);
    expect((await thread.search('orange', never)).hits.map(({ key }) => key)).toEqual(['done']);
    expect(await thread.open('gives', never)).toEqual([]);
  });

  it('reads on behind many longer numbers to the one that is meant', async () => {
    const thread = await place([said('meant', 'assistant', 'WEB-63: the gate opens on Friday.', 0), ...Array.from({ length: 75 }, (_, at) => said(`other-${at}`, 'assistant', 'WEB-630 waits.', at + 1))]);
    const { hits, heldBy, incomplete } = await thread.search('WEB-63', never);
    expect([hits.map(({ key }) => key), heldBy, incomplete]).toEqual([['meant'], { 'web-63': 1 }, undefined]);
  });

  it('keeps three replies after that question, also behind the checks that ran by themselves since', async () => {
    const checks = (name: string) => Array.from({ length: 20 }, (_, at): Said[] => [
      { ...said(`${name}-asks-${at}`, 'user', 'Run the check of the shop.', 0), scheduledTaskId: 'daily' }, said(`${name}-says-${at}`, 'assistant', `Check ${at} is fine.`, 0),
    ]).flat();
    const thread = await place([
      said('begin', 'user', 'Please open the shop on Monday.', 0), said('asks', 'assistant', 'What is the password of the shop?', 0), ...checks('first'),
      said('gives', 'user', 'zebra stripes at noon', 0), said('colour', 'assistant', 'It is open. Which colour shall the door have?', 0), ...checks('second'),
      said('blue', 'user', 'Blue, and tell Kim the zebra moved.', 0), said('done', 'assistant', 'The zebra is blue.', 0),
      said('third', 'user', 'Tell Lee the zebra moved, too.', 0), said('told', 'assistant', 'Lee knows of the zebra.', 0), said('fourth', 'user', 'Tell Dana that the zebra is somewhere else.', 0),
    ].map((one, at) => ({ ...one, createdAt: said('', 'user', '', at).createdAt, updatedAt: said('', 'user', '', at).createdAt })));
    expect((await thread.search('zebra', never)).hits.map(({ key }) => key).sort()).toEqual(['done', 'fourth', 'told']);
    // An answer to that check brings the order, however many of them stand between.
    expect((await thread.open('second-says-3', never)).map(({ id }) => id)).toContain('second-says-3');
    expect(await thread.open('gives', never)).toEqual([]);
  });
});

it('finds a name with an umlaut in each form on this computer', async () => {
  expect((await here([said('one', 'user', 'Frage Özlem nach dem Vertrag.', 0)]).search('özlem', never)).hits).toHaveLength(1);
});

it('takes what a program wrote for the words of nobody', async () => {
  const thread = here([{ ...said('task', 'user', 'Send Kim the zebra text.', 0), scheduledTaskId: 'daily' }]);
  expect((await thread.search('zebra', never)).hits[0].by).toBe('other');
});

it('says that it did not see all when too many longer numbers hide the one that is meant', async () => {
  const thread = here(Array.from({ length: 700 }, (_, at) => said(`other-${at}`, 'assistant', 'WEB-630 waits.', at)));
  expect(await thread.search('WEB-63', never)).toMatchObject({ hits: [], incomplete: 'all messages with words like these' });
});

it('keeps a short reply on a linked computer to itself when it lacks a letter that a question for an access can have', async () => {
  const { place } = await linked([
    said('asks', 'assistant', 'Which PIN?', 0), said('wait', 'user', 'One moment.', 1), said('fine', 'assistant', 'OK.', 2), said('gives', 'user', 'The orange one, 4268.', 3),
  ]);
  expect((await place.search('orange', never)).hits).toEqual([]);
  expect(await place.open('gives', never)).toEqual([]);
});

/** A linked thread by what its T3 answers. */
const answers = (over: Partial<LinkedThread>) => threadPlace(linkedThread({
  allowed: async () => {}, newest: async () => ({}) as never, part: async () => ({ entries: [], cursor: null }), marked: (lines) => lines, ...over,
}));

it('rejects a cursor that leads back to the same part', async () => {
  const thread = answers({ part: async () => ({ entries: [], cursor: 'again' }) });
  await expect(thread.search('zebra', never)).rejects.toThrow(PlaceUnread);
  await new Promise((resolve) => setTimeout(resolve, 25));
  await expect(thread.search('zebra', never)).rejects.toThrow('T3 did not give the earlier messages.');
});

it('asks before each read whether the person left the thread out', async () => {
  let isLeftOut = false;
  const part = vi.fn(async () => ({ entries: [], cursor: null }));
  const thread = answers({ part, allowed: async () => { if (isLeftOut) throw new Error('Thread unavailable.'); } });
  await thread.search('zebra', never);
  isLeftOut = true;
  await expect(thread.search('garden', never)).rejects.toThrow();
  expect(part).toHaveBeenCalledTimes(1);

  const local = ownHistory();
  local.hold(listed('thread', 'Hidden'), [said('one', 'assistant', 'The zebra is blue.', 0)]);
  const asked = vi.spyOn(history, 'runReader');
  await expect(threadPlace(localThread({ ...loadConfig(), ...local.config, excludeThreadTitlePatterns: ['^Hidden$'] }, 'thread', [])).search('zebra', never)).rejects.toThrow();
  expect(asked.mock.calls.length).toBeGreaterThan(0);
  expect(JSON.stringify(asked.mock.calls)).not.toContain('WITH held AS');
  asked.mockRestore();
});

it('leaves out what looks like a secret in the words of a program when nobody can say what the agent had asked', async () => {
  const thread = here([
    ...Array.from({ length: 130 }, (_, at) => said(`step-${at}`, 'assistant', `Step ${at} of the shop is done.`, at)),
    { ...said('task', 'user', `The zebra door opens with harbour7lamp now. ${'Look at each door of the shop. '.repeat(6)}`, 131), scheduledTaskId: 'daily' },
  ]);
  expect((await thread.search('zebra', never)).hits[0].around).not.toContain('harbour7lamp');
  expect((await thread.open('task', never)).at(-1)!.text).toContain('The zebra door opens with [redacted] now.');
});

it.each([true, false])('never asks T3 to search even when it can: %s', async (canSearch) => {
  // T3 would spend one of these failures on any request for an individual message.
  const { t3, client, place } = await linked(LONG, canSearch);
  t3.state.failEntries = 1;
  await place.search('Kim production', never);
  await place.search('WEB-63', never);
  expect(t3.state.finds).toEqual([]);
  expect(t3.state.failEntries).toBe(1);
  expect(t3.state.talk).toEqual(['bounded']);
  expect(client.ready).toBe(true);
});

it('answers nothing for a linked thread while its line is broken', async () => {
  const { client, place } = await linked(LONG);
  client.stop();
  await expect(place.search('Kim', never)).rejects.toThrow();
});

it('asks for steps only in the first four parts of each linked walk', async () => {
  const cache = new LinkedThreads();
  const link = {};
  const modes: boolean[] = [];
  const read = () => answers({
    shared: { cache, name: 'thread', link },
    part: async (cursor, _ms, shown) => {
      modes.push(!!shown);
      const n = Number(cursor ?? 0);
      return { entries: [], cursor: n < 5 ? String(n + 1) : null };
    },
  });
  try {
    for (const thread of [read(), read()]) {
      for (let i = 0; i < 12; i++) {
        try {
          expect((await thread.search('lantern', never)).incomplete).toBeUndefined();
          break;
        } catch (error) {
          if (!(error instanceof ThreadWaits)) throw error;
          await new Promise((resolve) => setTimeout(resolve, error.againMs));
        }
      }
    }
    const walk = [true, true, true, true, false, false];
    expect(modes).toEqual([...walk, ...walk]);
  } finally { cache.close(); }
});
