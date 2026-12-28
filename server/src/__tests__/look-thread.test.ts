import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { linkedThread } from '../look/linked-thread.js';
import { localThread } from '../look/local-thread.js';
import type { LookPlace } from '../look/places.js';
import { threadPlace } from '../look/thread.js';
import { partLines } from '../t3-host/conversation.js';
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
    newest: () => client.newest('thread'), part: (cursor, ms) => client.part('thread', cursor, ms), find: (query, at) => client.find('thread', query, at),
    said: async (id) => partLines(await client.said('thread', id))[0] ?? null, marked: (lines) => lines,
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

  it('says when the middle of a very long message is not there', async () => {
    const thread = await place([said('long', 'assistant', `The zebra report.\n${'One more line of it.\n'.repeat(2_000)}The end.`, 0), said('short', 'assistant', 'The zebra is blue.', 1)]);
    expect((await thread.open('long', never))[0].incomplete).toBe('the middle of a very long message');
    expect((await thread.open('short', never))[0].incomplete).toBeUndefined();
  });

  it('keeps three replies after that question, also behind the checks that ran by themselves since', async () => {
    const checks = (name: string) => Array.from({ length: 20 }, (_, at): Said[] => [
      { ...said(`${name}-asks-${at}`, 'user', 'Run the check of the shop.', 0), scheduledTaskId: 'daily' }, said(`${name}-says-${at}`, 'assistant', `Check ${at} is fine.`, 0),
    ]).flat();
    const thread = await place([
      said('begin', 'user', 'Please open the shop on Monday.', 0), said('asks', 'assistant', 'What is the password of the shop?', 0), ...checks('first'),
      said('gives', 'user', 'zebra stripes at noon', 0), said('colour', 'assistant', 'It is open. Which colour shall the door have?', 0), ...checks('second'),
      said('blue', 'user', 'Blue, and tell Kim the zebra moved.', 0), said('done', 'assistant', 'The zebra is blue.', 0),
      said('third', 'user', 'Tell Lee the zebra moved, too.', 0), said('told', 'assistant', 'Lee knows of the zebra.', 0), said('fourth', 'user', 'Tell Dana that the zebra moved as well.', 0),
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

it('leaves out what looks like a secret in the words of a program when nobody can say what the agent had asked', async () => {
  const thread = here([
    ...Array.from({ length: 130 }, (_, at) => said(`step-${at}`, 'assistant', `Step ${at} of the shop is done.`, at)),
    { ...said('task', 'user', 'The zebra door opens with harbour7lamp now.', 131), scheduledTaskId: 'daily' },
  ]);
  expect((await thread.search('zebra', never)).hits[0].around).not.toContain('harbour7lamp');
  expect((await thread.open('task', never)).at(-1)!.text).toBe('The zebra door opens with [redacted] now.');
});

it('asks a T3 without a search only once on a connection', async () => {
  const { t3, client, place } = await linked(LONG, false);
  await place.search('Kim production', never);
  await place.search('WEB-63', never);
  await expect(client.find('thread', 'Kim', { index: 0 })).rejects.toThrow();
  expect(t3.state.finds).toHaveLength(1);
  expect(client.ready).toBe(true);
});

it('answers nothing for a linked thread while its line is broken', async () => {
  const { client, place } = await linked(LONG);
  client.stop();
  await expect(place.search('Kim', never)).rejects.toThrow();
});
