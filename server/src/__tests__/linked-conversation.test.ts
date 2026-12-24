import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { READER_BOUNDS } from '../adapters/t3-history.js';
import { CONVERSATION_BOUNDS } from '../t3-host/conversation.js';
import type { ThreadMessageItem } from '../types.js';
import {
  anotherMachine, at, cleanUp, database, dusk, listed, NEEDS, ownHistory, said, type Listed, type Machine, type Said,
} from './fixtures/linked-machine.js';

afterEach(cleanUp);
const usual = { ...CONVERSATION_BOUNDS };
// Each look reads, unless a test is about how often that may be.
beforeEach(() => { Object.assign(CONVERSATION_BOUNDS, { everyMs: 0 }); });
afterEach(() => { Object.assign(CONVERSATION_BOUNDS, usual); });

type Dusk = Awaited<ReturnType<typeof dusk>>;
type Run = { id: string; status: string; startedAt: string | null; completedAt: string | null; userMessageId: string };

/** The ID T3 gives an agent's message: longer than a person's, with what the page has to encode. */
const part = (turn: number, k: number) => `message:item:codex%3A${turn}/${k}`;
/** A thread of so many turns, two minutes each: the person writes, and the agent says so many things. */
function hold(t3: Machine, id: string, turns: number, parts = 4, row: Partial<Listed> = {}) {
  const messages: Said[] = [];
  const runs: Run[] = [];
  for (let i = 1; i <= turns; i++) {
    const minute = 2 * (i - 1);
    messages.push(said(`u${i}`, 'user', `Turn ${i} please.`, minute));
    for (let k = 1; k <= parts; k++) messages.push(said(part(i, k), 'assistant', `Turn ${i}, part ${k}.`, minute + k / 10));
    runs.push({ id: `run:${id}:${i}`, status: 'completed', startedAt: at(minute), completedAt: at(minute + 1), userMessageId: `u${i}` });
  }
  t3.state.runs.set(id, runs);
  t3.hold(listed(id, 'Launch the site', row), messages);
  return { messages, runs };
}
const texts = (messages: { text: string }[]) => messages.map((m) => m.text);

/** One page of a conversation, as the page asks for it. */
async function read(d: Dusk, name: string, before?: ThreadMessageItem, limit = 16) {
  const at = before ? `&${new URLSearchParams({ before: before.createdAt, beforeId: before.id })}` : '';
  const { status, body } = await d.call('GET', `/threads/${encodeURIComponent(name)}/messages?limit=${limit}${at}`);
  return { status, error: body.error as string | undefined, messages: (body.messages ?? []) as ThreadMessageItem[], activeRun: body.activeRun };
}
/** Every page back to the beginning, as "Load earlier messages" reads them: a page that is not full is the last. */
async function readBack(d: Dusk, name: string) {
  let page = (await read(d, name)).messages;
  const pages = [page];
  while (page.length === 16) pages.unshift(page = (await read(d, name, page[0])).messages);
  return { pages: pages.map((p) => p.length).reverse(), messages: pages.flat() };
}

describe('The conversation of a thread on another machine', () => {
  it('shows who said what, in order, and the run that works', async () => {
    const t3 = await anotherMachine();
    const { messages, runs } = hold(t3, 'launch', 3, 2, { status: 'running', activeRunId: 'run:launch:3', latestRunCompletedAt: null });
    messages.push(said('blank', 'assistant', '  \n', 4.3));
    Object.assign(runs[2], { status: 'running', completedAt: null, providerInstanceId: 'claudeAgent' });
    const d = await dusk(t3);
    await d.shows('Launch the site');

    const page = await read(d, '@studio/launch');
    expect(page).toMatchObject({ status: 200, activeRun: { runId: 'run:launch:3', status: 'running', startedAt: at(4), provider: 'claudeAgent' } });
    expect(page.messages.map(({ role, createdBy, deliveryState, createdAt, text }) => ({ role, createdBy, deliveryState, createdAt, text }))).toEqual(
      messages.slice(0, -1).map(({ role, createdBy, createdAt, text }) => ({ role, createdBy, deliveryState: role === 'user' ? 'sent' : undefined, createdAt, text })));

    const working = async () => Object.keys((await d.call('GET', '/snapshot')).body.activeRunsByThread);
    expect(await working()).toEqual(['@studio/launch']);

    // A run that waits for the person does not work.
    const asked = { id: 'request-1', kind: 'user_input', status: 'pending', createdAt: at(5) };
    t3.hold({ ...t3.rows.get('launch')!, status: 'waiting', pendingRuntimeRequest: asked, updatedAt: at(5) }, messages, [asked]);
    t3.send(t3.updated(t3.rows.get('launch')!));
    expect((await read(d, '@studio/launch')).activeRun).toBeNull();
    await vi.waitFor(async () => expect(await working()).toEqual([]));
  });

  it('goes back to the first message with nothing missing, nothing twice and no page that is short too early', async () => {
    const t3 = await anotherMachine();
    const { messages } = hold(t3, 'launch', 20);
    // A long piece of work in the middle: whole parts of T3's history hold no message at all.
    t3.state.work.set(part(9, 2), 60);
    Object.assign(t3.state, { window: 12, part: 9 });
    const d = await dusk(t3);
    await d.shows('Launch the site');

    const back = await readBack(d, '@studio/launch');
    expect(texts(back.messages)).toEqual(texts(messages));
    expect(back.pages).toEqual([16, 16, 16, 16, 16, 16, 4]);
    // The page that shows a hundred messages reads them again in pages of forty. T3 is only asked for what is new.
    const asked = t3.state.talk.length;
    const newest = await read(d, '@studio/launch', undefined, 40);
    const older = await read(d, '@studio/launch', newest.messages[0], 40);
    expect(texts([...older.messages, ...newest.messages])).toEqual(texts(messages.slice(-80)));
    expect(t3.state.talk.slice(asked)).toEqual(['newest']);
  });

  it('puts a message that waited where the agent began with it, near and far back', async () => {
    const t3 = await anotherMachine();
    const { messages, runs } = hold(t3, 'launch', 8);
    // Written while the turn before still worked. The first is far back, the last still waits.
    for (const turn of [2, 7]) messages.find((m) => m.id === `u${turn}`)!.createdAt = at(2 * (turn - 2) + 0.15);
    messages.push(said('later', 'user', 'And then this.', 14.2));
    runs.push({ id: 'run:launch:9', status: 'queued', startedAt: null, completedAt: null, userMessageId: 'later' });
    Object.assign(t3.state, { window: 12 });
    const d = await dusk(t3);
    await d.shows('Launch the site');

    const { messages: shown } = await readBack(d, '@studio/launch');
    const turns = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => [`Turn ${from + i} please.`,
      ...[1, 2, 3, 4].map((k) => `Turn ${from + i}, part ${k}.`)]).flat();
    // The one that waits stands where it was written, as nothing was begun with it.
    const waiting = texts(shown).indexOf('And then this.');
    expect(texts(shown).filter((_, i) => i !== waiting)).toEqual(turns(1, 8));
    expect(shown[waiting]).toMatchObject({ deliveryState: 'queued' });
    expect(shown.filter((m) => m.deliveryState === 'queued')).toHaveLength(1);
  });

  it('leaves out what was rolled back, taken back before the agent began with it, or removed', async () => {
    const t3 = await anotherMachine();
    const { messages, runs } = hold(t3, 'launch', 6);
    Object.assign(t3.state, { window: 12 });
    const d = await dusk(t3);
    await d.shows('Launch the site');
    expect((await readBack(d, '@studio/launch')).messages).toHaveLength(30);

    messages.push(said('never', 'user', 'Never sent.', 11));
    runs.push({ id: 'run:launch:7', status: 'cancelled', startedAt: null, completedAt: at(12), userMessageId: 'never' });
    // A run that was stopped after it began did hear the person.
    runs[4].status = 'cancelled';
    for (const m of messages.filter((m) => m.text.startsWith('Turn 6'))) Object.assign(m, { runId: 'run:launch:6' });
    runs[5].status = 'rolled_back';
    messages.splice(messages.findIndex((m) => m.id === part(5, 3)), 1);
    const { messages: shown } = await readBack(d, '@studio/launch');
    expect(texts(shown)).toEqual(texts(messages.filter((m) => m.id !== 'never' && !m.text.startsWith('Turn 6'))));
    expect(shown).toHaveLength(24);
  });

  it('cuts a very long message and gives its whole text when asked for it, near and far back', async () => {
    const t3 = await anotherMachine();
    const { messages } = hold(t3, 'launch', 8);
    const long = 'All of it. '.repeat(4000).trim();
    for (const id of [part(1, 2), part(8, 2)]) messages.find((m) => m.id === id)!.text = long;
    Object.assign(t3.state, { window: 12 });
    const d = await dusk(t3);
    await d.shows('Launch the site');

    const cut = (await readBack(d, '@studio/launch')).messages.filter((m) => m.truncated);
    expect(cut.map((m) => m.id)).toEqual([part(1, 2), part(8, 2)]);
    expect(cut.every((m) => m.text.length < long.length)).toBe(true);
    // Also when nothing of the conversation was read yet, as after a restart.
    const again = await dusk(null, d.dbPath);
    await again.shows('Launch the site');
    for (const one of [d, again]) {
      for (const { id } of cut) {
        const { status, body } = await one.call('GET', `/threads/${encodeURIComponent('@studio/launch')}/messages/${encodeURIComponent(id)}`);
        expect({ status, text: body.message?.text === long, truncated: body.message?.truncated }).toEqual({ status: 200, text: true, truncated: false });
      }
      expect((await one.call('GET', `/threads/${encodeURIComponent('@studio/launch')}/messages/nobody`)).status).toBe(404);
    }
  });

  it('hides the tokens and keys in what was said, near and far back and on the card, and leaves links and words', async () => {
    const some = 'a1B2'.repeat(10);
    const hidden = ['ghp_' + some, 'sk-' + 'proj-' + some, 'xoxb-' + some, 'AKIA' + 'A1B2'.repeat(4), 'eyJ' + [some, some, some].join('.'),
      `-----BEGIN ${'PRIVATE'} KEY-----\n${some}\n-----END ${'PRIVATE'} KEY-----`];
    const kept = [`https://files.example/report?token=${'ghp_' + some}`, 'task-list-of-2026-with-many-words', 'pk_orders_of_2026_by_customer', some.toLowerCase()];
    const words = [...hidden, ...kept].map((word) => `It is "${word}" now.`).join('\n');
    const shown = [...hidden.map(() => '[masked:token]'), ...kept].map((word) => `It is "${word}" now.`).join('\n');
    const t3 = await anotherMachine();
    const { messages } = hold(t3, 'launch', 2);
    messages[0].text = words;
    messages.push(said('ask', 'assistant', `${words}\n\n${NEEDS('Keep them?')}`, 4));
    t3.state.window = 3;
    const d = await dusk(t3);
    await d.shows('Launch the site');

    const { messages: all } = await readBack(d, '@studio/launch');
    expect([all[0].text, all.at(-1)!.text]).toEqual([shown, `${shown}\n\n${NEEDS('Keep them?')}`]);
    expect((await d.board())['Launch the site'].body).toContain(shown);
  });

  it('has no gap when much was said since the last look', async () => {
    const t3 = await anotherMachine();
    const { messages: before } = hold(t3, 'launch', 4);
    Object.assign(t3.state, { window: 12 });
    const d = await dusk(t3);
    await d.shows('Launch the site');
    expect(texts((await read(d, '@studio/launch', undefined, 20)).messages)).toEqual(texts(before));

    const { messages } = hold(t3, 'launch', 12);
    expect(texts((await read(d, '@studio/launch', undefined, 40)).messages)).toEqual(texts(messages.slice(-40)));
    expect(texts((await readBack(d, '@studio/launch')).messages)).toEqual(texts(messages));
  });

  it('keeps what it knows while a run works without a word, and looks for more once in a while', async () => {
    const t3 = await anotherMachine();
    const { messages, runs } = hold(t3, 'launch', 6);
    Object.assign(runs[5], { status: 'running', completedAt: null });
    t3.state.work.set(messages.at(-1)!.id, 30);
    Object.assign(t3.state, { window: 12 });
    const d = await dusk(t3);
    await d.shows('Launch the site');

    // T3's newest part is full of commands. What was said before them is looked for once.
    expect(texts((await read(d, '@studio/launch')).messages)).toEqual(texts(messages.slice(-16)));
    expect(t3.state.talk.slice(0, 3)).toEqual(['newest', 'bounded', 'history']);
    t3.state.talk.length = 0;
    for (let i = 0; i < 3; i++) {
      const page = await read(d, '@studio/launch');
      expect(texts(page.messages)).toEqual(texts(messages.slice(-16)));
      expect(page.activeRun).toMatchObject({ runId: 'run:launch:6' });
    }
    expect(t3.state.talk).toEqual(['newest', 'newest', 'newest']);

    // The next word stands beyond the work, so what is before it is looked for again.
    messages.push(said('word', 'assistant', 'Half of it is done.', 11));
    expect(texts((await read(d, '@studio/launch')).messages)).toEqual(texts(messages.slice(-16)));
    // And one with much work after it, which came and went between two looks, is found with the next search.
    messages.push(said('missed', 'assistant', 'Most of it is done.', 11.5));
    t3.state.work.set('word', 30).set('missed', 30);
    expect(texts((await read(d, '@studio/launch')).messages).at(-1)).toBe('Half of it is done.');
    Object.assign(CONVERSATION_BOUNDS, { silentMs: 0 });
    expect(texts((await read(d, '@studio/launch')).messages)).toEqual(texts(messages.slice(-16)));
  });

  it('asks T3 once for all who look at the same time, and an answer after news holds the news', async () => {
    Object.assign(CONVERSATION_BOUNDS, { everyMs: 400 });
    const t3 = await anotherMachine();
    const { messages } = hold(t3, 'launch', 6);
    const d = await dusk(t3);
    await d.shows('Launch the site');

    const from = performance.now();
    const pages = await Promise.all(Array.from({ length: 6 }, () => read(d, '@studio/launch')));
    expect(new Set(pages.map((p) => p.messages.length))).toEqual(new Set([16]));
    expect(t3.state.talk).toEqual(['newest']);

    messages.push(said('news', 'assistant', 'There is more.', 11));
    const [news] = await Promise.all([read(d, '@studio/launch'), read(d, '@studio/launch')]);
    expect(news.messages.at(-1)!.text).toBe('There is more.');
    expect(t3.state.talk).toEqual(['newest', 'newest']);
    expect(performance.now() - from).toBeGreaterThanOrEqual(400);
  });

  it('goes on when T3 did not give a part, or has forgotten the place it named', async () => {
    const t3 = await anotherMachine();
    const { messages, runs } = hold(t3, 'launch', 12);
    Object.assign(t3.state, { window: 12, part: 10 });
    const d = await dusk(t3);
    await d.shows('Launch the site');

    const { messages: [first] } = await read(d, '@studio/launch');
    t3.state.failParts = 1;
    expect(await read(d, '@studio/launch', first)).toMatchObject({ status: 502, error: 'T3 did not give the earlier messages.' });
    const second = await read(d, '@studio/launch', first);
    expect(texts(second.messages)).toEqual(texts(messages.slice(-32, -16)));

    // The person takes the thread back to its fourth turn in T3, so the place at which the next part ends is gone.
    messages.splice(20);
    runs.splice(4);
    expect((await read(d, '@studio/launch', second.messages[0])).status).toBe(502);
    expect(texts((await read(d, '@studio/launch', second.messages[0])).messages)).toEqual(texts(messages.slice(-16)));
    expect(texts((await readBack(d, '@studio/launch')).messages)).toEqual(texts(messages));
  });

  it('has no gap when a part failed and more was said since, in the middle of long work', async () => {
    const t3 = await anotherMachine();
    const { messages } = hold(t3, 'launch', 6);
    Object.assign(t3.state, { window: 12, part: 9 });
    const d = await dusk(t3);
    await d.shows('Launch the site');
    const { messages: [first] } = await read(d, '@studio/launch');
    t3.state.failParts = 1;
    expect((await read(d, '@studio/launch', first)).status).toBe(502);

    for (const k of [1, 2, 3]) {
      messages.push(said(`more${k}`, 'assistant', `More ${k}.`, 11 + k / 10));
      t3.state.work.set(`more${k}`, 20);
    }
    // One more than what is known, so the first new message alone would fill the page.
    expect(texts((await read(d, '@studio/launch', undefined, 23)).messages)).toEqual(texts(messages.slice(-23)));
  });

  it('says after a while that T3 is still looking, and goes on from there with the next try', async () => {
    Object.assign(CONVERSATION_BOUNDS, { readBackMs: 20 });
    const t3 = await anotherMachine();
    const { messages } = hold(t3, 'launch', 40);
    Object.assign(t3.state, { window: 20, part: 1 });
    const d = await dusk(t3);
    await d.shows('Launch the site');
    const { messages: [first] } = await read(d, '@studio/launch');

    const whole = () => d.call('GET', `/threads/${encodeURIComponent('@studio/launch')}/messages/u1`);
    const tries = [await whole()];
    while (tries.at(-1)!.status === 503) tries.push(await whole());
    expect(tries[0]).toMatchObject({ status: 503, body: { error: 'T3 is still looking for the earlier messages. Try again.' } });
    expect(tries.at(-1)).toMatchObject({ status: 200, body: { message: { text: 'Turn 1 please.' } } });
    expect(t3.state.talk.filter((kind) => kind === 'history')).toHaveLength(180);
    expect(texts((await read(d, '@studio/launch', first)).messages)).toEqual(texts(messages.slice(-32, -16)));
  });

  it('is only of threads a person started, on a machine that is there', async () => {
    const t3 = await anotherMachine();
    hold(t3, 'launch', 1);
    hold(t3, 'errand', 1, 1, { createdBy: 'agent', lineage: { parentThreadId: 'launch', rootThreadId: 'launch', relationshipToParent: 'delegated' } });
    hold(t3, 'private', 1, 1, { title: 'Secret plan' });
    hold(t3, 'removed', 1, 1, { deletedAt: at(3) });
    const d = await dusk(t3, undefined, { excludeThreadTitlePatterns: ['^Secret'] });
    await d.shows('Launch the site');

    for (const name of ['@studio/errand', '@studio/private', '@studio/removed']) {
      expect(await read(d, name)).toMatchObject({ status: 403, error: 'Thread unavailable.', messages: [] });
      expect((await d.call('GET', `/threads/${encodeURIComponent(name)}/messages/u1`)).status).toBe(403);
    }
    expect(await read(d, '@elsewhere/launch')).toMatchObject({ status: 404, error: 'This machine is not connected.' });
    expect((await read(d, '@studio/')).status).toBe(404);
    expect((await read(d, '@studio/../../secret')).status).toBe(400);

    expect((await read(d, '@studio/launch')).status).toBe(200);
    t3.state.away = true;
    t3.drop();
    await vi.waitFor(async () => expect((await read(d, '@studio/launch')).status).toBe(503));
  });
});

describe('The conversation of a thread on this computer', () => {
  const bounds = { ...READER_BOUNDS };
  beforeEach(() => { Object.assign(READER_BOUNDS, { handOverMs: 0 }); });
  afterEach(() => { Object.assign(READER_BOUNDS, bounds); });

  it('comes over the link when nothing here reads T3\'s history, by either name a page has for the thread', async () => {
    const t3 = await anotherMachine();
    const { messages } = hold(t3, 'launch', 6);
    // Sent from the inbox with T3's command, which T3 writes down as an agent's.
    Object.assign(messages.find((m) => m.id === 'u6')!, { createdBy: 'agent' });
    const d = await dusk(t3, undefined, { t3EnvironmentId: 'studio' });
    await d.shows('Launch the site');
    d.store.recordDispatchedReply('launch', 'card-1', 'hash', at(10), 'u6');

    for (const name of ['launch', '@studio/launch']) {
      const { messages: shown } = await readBack(d, name);
      expect(texts(shown)).toEqual(texts(messages));
      expect(shown.filter((m) => m.sentByOperator).map((m) => m.id)).toEqual(['u6']);
      const { body } = await d.call('GET', `/threads/${encodeURIComponent(name)}/messages/${encodeURIComponent(part(1, 1))}`);
      expect(body.message.text).toBe('Turn 1, part 1.');
    }
  });

  // With a rule for titles, Dusk first asks the reader whether it may show the thread.
  it.each([
    ['', []], [', also with threads that a rule keeps out', ['^Secret']],
  ])('is the same from its history reader and over the link, when the reader stops and when it works again%s', async (_, excludeThreadTitlePatterns) => {
    const t3 = await anotherMachine();
    const { messages } = hold(t3, 'launch', 7);
    const own = ownHistory();
    own.hold(t3.rows.get('launch')!, messages);
    const d = await dusk(t3, database(), { ...own.config, excludeThreadTitlePatterns });
    await d.shows('Launch the site');
    // Each page begins with a message of the agent, whose ID the next page is asked by.
    const whole = async () => (await readBack(d, 'launch')).messages.map(({ id, role, createdBy, createdAt, text, deliveryState }) =>
      ({ id, role, createdBy, createdAt, text, deliveryState }));

    const read = await whole();
    expect(texts(read)).toEqual(texts(messages));
    expect(t3.state.talk).toEqual([]);
    own.breaks();
    // The first read that fails is how Dusk learns of it, and the next check of the reader looks for itself.
    for (const learn of [async () => {}, () => d.environments.checkLocal()]) {
      await learn();
      t3.state.talk.length = 0;
      expect(await whole()).toEqual(read);
      expect(t3.state.talk).not.toEqual([]);
    }
    t3.state.talk.length = 0;
    own.works();
    await d.environments.checkLocal();
    expect(await whole()).toEqual(read);
    expect(t3.state.talk).toEqual([]);
  });

  it('says on its card that the files it names are here, as no card of another machine does', async () => {
    for (const [t3EnvironmentId, thisDevice] of [['studio', true], ['laptop', false]] as const) {
      const t3 = await anotherMachine();
      t3.hold(listed('shop', 'Colours of the shop'), [said('ask', 'assistant', NEEDS('Which blue?'), 1)]);
      const d = await dusk(t3, undefined, { t3EnvironmentId });
      await vi.waitFor(async () => expect((await d.board())['Colours of the shop']?.metadata.environment).toMatchObject({ thisDevice }));
    }
  });

  it('tells the page of news under the name the page has for the thread', async () => {
    const t3 = await anotherMachine();
    hold(t3, 'launch', 1);
    const d = await dusk(t3, undefined, { t3EnvironmentId: 'studio' });
    await d.shows('Launch the site');
    const seen: string[][] = [];
    d.sync.subscribeTimeline((event) => seen.push(event.threadIds));
    const page = new AbortController();
    const { body } = await fetch(await d.app.listen({ port: 0, host: '127.0.0.1' }) + '/api/events', { signal: page.signal });
    await body!.getReader().read();

    t3.send(t3.updated(listed('launch', 'Launch the site', { updatedAt: at(3) })));
    await vi.waitFor(() => expect(new Set(seen.flat())).toEqual(new Set(['launch', '@studio/launch'])));
    page.abort();
  });
});
