import { askTextHash } from '@dusk/shared/decisions';
import { asWholeText } from '@dusk/shared/long-text';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as history from '../adapters/t3-history.js';
import { READER_BOUNDS } from '../adapters/t3-history.js';
import { CONVERSATION_BOUNDS } from '../t3-host/conversation.js';
import { replyIds } from '../t3-host/reply-ids.js';
import type { InboxCard, ThreadMessageItem, TimelineUpdatedEvent } from '../types.js';
import { askPlan, item } from './fixtures/asks.js';
import {
  anotherMachine, at, cleanup, cleanUp, database, dusk, later, listed, NEEDS, ownHistory, said, type Listed, type Machine, type Said,
} from './fixtures/linked-machine.js';

afterEach(cleanUp);
const usual = { ...CONVERSATION_BOUNDS };
// Each look reads, unless a test is about how often that may be.
beforeEach(() => { Object.assign(CONVERSATION_BOUNDS, { everyMs: 0, keepMs: 0 }); });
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
    const runId = `run:${id}:${i}`;
    messages.push({ ...said(`u${i}`, 'user', `Turn ${i} please.`, minute), runId });
    for (let k = 1; k <= parts; k++) messages.push({ ...said(part(i, k), 'assistant', `Turn ${i}, part ${k}.`, minute + k / 10), runId });
    runs.push({ id: runId, status: 'completed', startedAt: at(minute), completedAt: at(minute + 1), userMessageId: `u${i}` });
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
  return {
    status,
    error: body.error as string | undefined,
    messages: (body.messages ?? []) as ThreadMessageItem[],
    held: (body.held ?? []) as ThreadMessageItem[],
    activeRun: body.activeRun,
    more: body.more,
  };
}
const shownAt = (m: ThreadMessageItem) => m.begunAt ?? m.createdAt;
/** Orders a thread as the web app shows it: by begun time, with doubles dropped by ID. */
function asShown(written: readonly ThreadMessageItem[], held: readonly ThreadMessageItem[] = []): ThreadMessageItem[] {
  const byId = new Map<string, ThreadMessageItem>();
  for (const m of held) byId.set(m.id, m);
  for (const m of written) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) =>
    shownAt(a) < shownAt(b) ? -1 : shownAt(a) > shownAt(b) ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  );
}
/** Every page back to the beginning, as "Load earlier messages" reads them: a page that is not full is the last. */
async function readBack(d: Dusk, name: string) {
  let res = await read(d, name);
  const pages = [res.messages];
  const held = [...res.held];
  while (res.messages.length === 16) {
    res = await read(d, name, res.messages[0]);
    pages.unshift(res.messages);
    held.unshift(...res.held);
  }
  return { pages: pages.map((p) => p.length).reverse(), messages: pages.flat(), held };
}
/** Opens a page, and collects what it hears of conversations that changed. */
async function openPage(d: Dusk) {
  const heard: TimelineUpdatedEvent[] = [];
  d.sync.subscribeTimeline((event) => heard.push(event));
  const page = new AbortController();
  cleanup.push(() => page.abort());
  const { body } = await fetch(await d.app.listen({ port: 0, host: '127.0.0.1' }) + '/api/events', { signal: page.signal });
  await body!.getReader().read();
  await later();
  heard.length = 0;
  /** Waits until a page that shows this thread asks for its conversation again. */
  const asksFor = async (name: string) => {
    await vi.waitFor(() => expect(heard.some(({ threadIds, dbChanged }) =>
      threadIds.includes(name) || (dbChanged && !threadIds.length))).toBe(true), { timeout: 4000 });
    heard.length = 0;
  };
  return { heard, asksFor };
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

  it('shows the first message of a thread while its agent starts, and a clock that goes on', async () => {
    const t3 = await anotherMachine();
    const { runs } = hold(t3, 'launch', 1, 0, { status: 'running', activeRunId: 'run:launch:1', latestRunCompletedAt: null });
    // T3 says when a run began only once its agent works.
    Object.assign(runs[0], { status: 'starting', startedAt: null, completedAt: null });
    const d = await dusk(t3);
    await d.shows('Launch the site');

    const first = await read(d, '@studio/launch');
    expect(first).toMatchObject({ activeRun: { runId: 'run:launch:1', status: 'starting' }, messages: [{ text: 'Turn 1 please.', deliveryState: 'sent' }] });
    await later();
    expect(await read(d, '@studio/launch')).toEqual(first);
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
    messages.push({ ...said('later', 'user', 'And then this.', 14.2), runId: 'run:launch:9' });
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

  it('keeps all that was said in a long run while messages wait behind it, until the agent begins with each', async () => {
    const t3 = await anotherMachine();
    const { messages, runs } = hold(t3, 'launch', 2);
    const sent = (id: string, text: string, minute: number, run: number, status: string) => {
      messages.push({ ...said(id, 'user', text, minute), runId: `run:launch:${run}` });
      runs.push({ id: `run:launch:${run}`, status, startedAt: status === 'running' ? at(minute) : null, completedAt: null, userMessageId: id });
    };
    const says = (id: string, text: string, minute: number, run: number) => messages.push({ ...said(id, 'assistant', text, minute), runId: `run:launch:${run}` });
    sent('u3', 'The long one.', 4, 3, 'running');
    for (let k = 1; k <= 30; k++) says(part(3, k), `Long, part ${k}.`, 4 + k / 10, 3);
    sent('footer', 'Also the footer.', 4.55, 4, 'queued');
    sent('logo', 'And the logo.', 4.65, 5, 'queued');
    // With the two that wait, what T3 gives after the long run fills a page, but much is missing in between.
    t3.state.window = 15;
    const d = await dusk(t3);
    await d.shows('Launch the site');
    const again = await dusk(null, d.dbPath);
    await again.shows('Launch the site');

    /** Dusk that has read the thread all along, and one that opens it now, show the same: each message in its place. */
    const shows = async (states: string[], places: Record<string, string> = {}) => {
      const place = (m: Said) => places[m.id] ?? m.createdAt;
      const inOrder = [...messages].sort((a, b) => (place(a) < place(b) ? -1 : 1));
      const anew = await dusk(null, d.dbPath);
      await anew.shows('Launch the site');
      // Its first look, which needs no more than what T3 says of the runs that work or wait.
      expect(texts((await read(anew, '@studio/launch', undefined, 28)).messages)).toEqual(texts(inOrder.slice(-28)));
      for (const one of [d, anew]) {
        const { messages: shown } = await readBack(one, '@studio/launch');
        expect(texts(shown)).toEqual(texts(inOrder));
        expect(['footer', 'logo'].map((id) => shown.find((m) => m.id === id)!.deliveryState)).toEqual(states);
      }
    };
    await shows(['queued', 'queued']);
    // The long run ends, and most of it is no longer in T3's newest part. The next one is about to begin.
    Object.assign(runs[2], { status: 'completed', completedAt: at(7.1) });
    runs[3].status = 'starting';
    await shows(['sent', 'queued']);
    Object.assign(runs[3], { status: 'running', startedAt: at(7.2) });
    says('look', 'I look at the footer.', 7.3, 4);
    await shows(['sent', 'queued'], { footer: at(7.2) });
    expect((await readBack(d, '@studio/launch')).messages.find(({ id }) => id === 'footer')).toMatchObject({ createdAt: at(7.2), writtenAt: at(4.55) });
  });

  it('shows a message that was sent into a run that worked, also when it had waited first or began the run anew', async () => {
    const t3 = await anotherMachine();
    const { messages, runs } = hold(t3, 'launch', 3);
    messages.push(
      { ...said('blue', 'user', 'Make it blue.', 4.05), runId: 'run:launch:3' },
      { ...said('teal', 'user', 'Or teal.', 4.08), runId: 'run:launch:3' },
      { ...said('stop', 'user', 'No, green.', 4.25), runId: 'run:launch:3' }
    );
    // The run of its own that the first one waited for was over when it was sent, the second's queued run has not closed yet,
    // and T3 names the third one as what the run works on.
    runs.push(
      { id: 'run:launch:4', status: 'cancelled', startedAt: null, completedAt: at(4.15), userMessageId: 'blue' },
      { id: 'run:launch:5', status: 'queued', startedAt: null, completedAt: null, userMessageId: 'teal' }
    );
    runs[2].userMessageId = 'stop';
    t3.state.window = 8;
    const d = await dusk(t3);
    await d.shows('Launch the site');

    // The first look reads T3's parts, and the next one only its newest messages.
    for (let look = 0; look < 2; look++) {
      const { messages: shown } = await readBack(d, '@studio/launch');
      expect(texts(shown).slice(-8)).toEqual(['Turn 3 please.', 'Or teal.', 'Turn 3, part 1.', 'Make it blue.', 'Turn 3, part 2.', 'No, green.', 'Turn 3, part 3.', 'Turn 3, part 4.']);
      expect(shown.filter((m) => m.role === 'user').every((m) => m.deliveryState === 'sent')).toBe(true);
      expect(shown).toHaveLength(messages.length);
    }
  });

  it('leaves out what was rolled back, taken back before the agent began with it, or removed', async () => {
    const t3 = await anotherMachine();
    const { messages, runs } = hold(t3, 'launch', 6);
    Object.assign(t3.state, { window: 12 });
    const d = await dusk(t3);
    await d.shows('Launch the site');
    expect((await readBack(d, '@studio/launch')).messages).toHaveLength(30);

    messages.push({ ...said('never', 'user', 'Never sent.', 11), runId: 'run:launch:7' });
    runs.push({ id: 'run:launch:7', status: 'cancelled', startedAt: null, completedAt: at(12), userMessageId: 'never' });
    // A run that was stopped after it began did hear the person.
    runs[4].status = 'cancelled';
    runs[5].status = 'rolled_back';
    messages.splice(messages.findIndex((m) => m.id === part(5, 3)), 1);
    const { messages: shown } = await readBack(d, '@studio/launch');
    expect(texts(shown)).toEqual(texts(messages.filter((m) => m.id !== 'never' && !m.text.startsWith('Turn 6'))));
    expect(shown).toHaveLength(24);
  });

  it.each([
    ['a very long message and gives its whole text', 4_000],
    ['one that is too long to send and gives its start and its end', 50_000],
  ])('cuts %s when asked for it, near and far back', async (_, times) => {
    const t3 = await anotherMachine();
    const { messages } = hold(t3, 'launch', 8);
    const long = 'All of it. '.repeat(times).trim();
    const whole = new Map([[part(1, 2), long], [part(8, 4), `${long}\n\n${NEEDS('Which one?')}`]]);
    for (const [id, text] of whole) messages.find((m) => m.id === id)!.text = text;
    Object.assign(t3.state, { window: 12 });
    const d = await dusk(t3);
    await d.shows('Launch the site');

    const cut = (await readBack(d, '@studio/launch')).messages.filter((m) => m.truncated);
    expect(cut.map((m) => m.id)).toEqual([...whole.keys()]);
    expect(cut.every((m) => m.text.length < long.length)).toBe(true);
    const card = (await d.board())['Launch the site'];
    expect(card.body === cut[1].text).toBe(true);
    // Also when nothing of the conversation was read yet, as after a restart.
    const again = await dusk(null, d.dbPath);
    await again.shows('Launch the site');
    for (const one of [d, again]) {
      for (const { id } of cut) {
        const { status, body } = await one.call('GET', `/threads/${encodeURIComponent('@studio/launch')}/messages/${encodeURIComponent(id)}`);
        const { text, truncated, textHash } = body.message ?? {};
        // The page shows a question in full when it has all the words that its card stands for.
        expect({ status, text: text === asWholeText(whole.get(id)!), truncated, asked: textHash === askTextHash(card) })
          .toEqual({ status: 200, text: true, truncated: times > 4_000, asked: id === card.askMessageId });
      }
      expect((await one.call('GET', `/threads/${encodeURIComponent('@studio/launch')}/messages/nobody`)).status).toBe(404);
    }
  });

  it('hides the tokens and keys in what was said, near and far back and on the card, and leaves links and words', async () => {
    const some = 'a1B2'.repeat(10);
    const key = (what: string) => [`-----BEGIN ${what}-----`, some, `-----END ${what}-----`].join('\n');
    const hidden = ['ghp_' + some, 'sk-' + 'proj-' + some, 'xoxb-' + some, 'AKIA' + 'A1B2'.repeat(4), 'eyJ' + [some, some, some].join('.'),
      'xapp-' + '1-' + some, 'hf_' + some, ['SG', some, some].join('.'), 'whsec_' + some + '=', 'shpat_' + some.slice(8), 'dop_v1_' + some.toLowerCase(),
      'dckr_' + 'pat_' + some, 'pypi-' + some + some, 'tskey-' + 'auth-' + some, 'ntn_' + some, 'gsk_' + some, '1234567890:AA' + some,
      key('PRIVATE' + ' KEY'), key('PGP PRIVATE' + ' KEY BLOCK'), key('PRIVATE' + ' KEY').split('\n').slice(0, 2).join('\n'),
      key('PRIVATE' + ' KEY').split('\n').slice(0, 2).join('\\n')];
    const kept = [`https://files.example/report?token=${'ghp_' + some}`, `https://files.example/sign-in?scope=read,write&state=${hidden[4]}`,
      'task-list-of-2026-with-many-words', 'pk_orders_of_2026_by_customer', some.toLowerCase(), `-----BEGIN ${'PRIVATE'} KEY----- in its first line`];
    // A token next to an address is no part of it, whatever stands between them.
    const beside = (token: string) => [`{"url":"https://api.example","token":"${token}"}`, `live,https://api.example,${token}`,
      `|https://api.example|${token}|`, `[the page](https://api.example)${token}`, `https://deploy:${token}@git.example/shop.git`,
      `https://${token}@git.example/shop.git`, `https://${token}:${token}@git.example/shop.git`, 'https://dana@git.example/@1.5,2'].join('\n');
    const words = [...hidden, ...kept].map((word) => `It is "${word}" now.`).join('\n') + beside(hidden[0]);
    const shown = [...hidden.map(() => '[masked:token]'), ...kept].map((word) => `It is "${word}" now.`).join('\n') + beside('[masked:token]');
    const t3 = await anotherMachine();
    // T3 names a thread by its first words, so a token can stand in the name too.
    const { messages } = hold(t3, 'launch', 2, 4, { title: `Launch with ${hidden[0]}` });
    messages[0].text = words;
    messages.push(said('ask', 'assistant', `${words}\n\n${NEEDS('Keep them?')}`, 4));
    t3.state.window = 3;
    const d = await dusk(t3);
    await d.shows('Launch with [masked:token]');

    const { messages: all } = await readBack(d, '@studio/launch');
    expect([all[0].text, all.at(-1)!.text]).toEqual([shown, `${shown}\n\n${NEEDS('Keep them?')}`]);
    expect((await d.board())['Launch with [masked:token]'].body).toContain(shown);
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

  it('keeps what it knows after long work without a word, and looks for more once in a while', async () => {
    const t3 = await anotherMachine();
    const { messages, runs } = hold(t3, 'launch', 6);
    t3.state.work.set(messages.at(-1)!.id, 30);
    // The person stopped the run, and T3 holds back what waited behind it.
    runs[5].status = 'interrupted';
    messages.push({ ...said('later', 'user', 'And then this.', 10.5), runId: 'run:launch:7' });
    runs.push({ id: 'run:launch:7', status: 'queued', startedAt: null, completedAt: null, userMessageId: 'later' });
    Object.assign(t3.state, { window: 12 });
    const d = await dusk(t3);
    await d.shows('Launch the site');

    // T3's newest part is full of commands. What was said before them is looked for once.
    expect(texts((await read(d, '@studio/launch')).messages)).toEqual(texts(messages.slice(-16)));
    expect(t3.state.talk.slice(0, 3)).toEqual(['newest', 'bounded', 'history']);
    t3.state.talk.length = 0;
    for (let i = 0; i < 3; i++) expect(texts((await read(d, '@studio/launch')).messages)).toEqual(texts(messages.slice(-16)));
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

  it.each([true, false])('shares page reads until the followed thread changes, local %s', async (local) => {
    Object.assign(CONVERSATION_BOUNDS, usual, { everyMs: 0, spacing: 0 });
    const t3 = await anotherMachine();
    const running = { status: 'running', activeRunId: 'run:launch:1', latestRunCompletedAt: null };
    const { messages, runs } = hold(t3, 'launch', 1, 1, running);
    Object.assign(runs[0], { status: 'running', completedAt: null });
    const d = await dusk(t3, undefined, local ? { t3EnvironmentId: 'studio' } : {});
    await d.shows('Launch the site');
    const name = local ? 'launch' : '@studio/launch';
    const reader = d.environments.threadReader(name);
    const page = () => read(d, name);
    await vi.waitFor(() => expect(reader.news()?.active).toBe(true));
    expect((await page()).messages).toHaveLength(2);
    const counter = reader.counter();
    expect(counter).toBeTypeOf('number');
    t3.live('launch', 'turn-item.updated', { type: 'command_execution', status: 'completed' });
    t3.send(t3.updated({ ...t3.rows.get('launch')!, updatedAt: at(3), itemCount: 5 }));
    await later();
    expect((await page()).messages).toHaveLength(2);
    expect(t3.state.talk.filter((kind) => kind === 'newest')).toHaveLength(1);
    messages.pop();
    t3.live('launch', 'message.removed', { id: part(1, 1) });
    await vi.waitFor(async () => expect((await page()).messages).toHaveLength(1));
    expect(reader.counter()).not.toBe(counter);
    expect(t3.state.talk.filter((kind) => kind === 'newest')).toHaveLength(2);
  });

  it('checks once after T3 accepts a reply even if a poll already saw the receipt', async () => {
    Object.assign(CONVERSATION_BOUNDS, usual);
    const t3 = await anotherMachine();
    const { messages, runs } = hold(t3, 'launch', 1, 1, { status: 'running', activeRunId: 'run:launch:1', latestRunCompletedAt: null });
    Object.assign(runs[0], { status: 'running', completedAt: null });
    const d = await dusk(t3);
    await d.shows('Launch the site');
    const name = `@${t3.id}/launch`;
    await vi.waitFor(() => expect(d.environments.threadReader(name).news()?.active).toBe(true));
    const ids = replyIds('more');
    d.store.recordDispatchedReply(name, null, 'hash', at(2), ids.messageId);
    let accept!: () => void;
    t3.state.says = new Promise((resolve) => { accept = resolve; });
    const sent = d.environments.tell(t3.id, 'launch', 'One more.', ids);
    await vi.waitFor(() => expect(t3.state.commands).toHaveLength(1));
    expect((await read(d, name)).messages).toHaveLength(2);
    messages.push(said(ids.messageId, 'user', 'One more.', 2));
    accept();
    await sent;
    for (let i = 0; i < 2; i++) expect((await read(d, name)).messages.at(-1)?.text).toBe('One more.');
    expect(t3.state.talk.filter((kind) => kind === 'newest')).toHaveLength(2);
  });

  it('lets Retry restart a failed walk while automatic polls still wait', async () => {
    Object.assign(CONVERSATION_BOUNDS, usual);
    const t3 = await anotherMachine();
    const { messages } = hold(t3, 'silent', 1);
    t3.state.work.set(messages.at(-1)!.id, 10);
    Object.assign(t3.state, { window: 6, failParts: 1 });
    const d = await dusk(t3);
    await d.shows('Launch the site');
    const url = `/threads/${encodeURIComponent('@studio/silent')}/messages?limit=16`;
    expect((await d.call('GET', url)).status).toBe(502);
    expect((await d.call('GET', url)).status).toBe(502);
    expect((await d.call('GET', url + '&retry=1')).body.messages).toHaveLength(messages.length);
  });

  it('looks once for all pages of a long run that works', async () => {
    const t3 = await anotherMachine();
    const { messages, runs } = hold(t3, 'launch', 3, 19);
    Object.assign(runs[2], { status: 'running', completedAt: null });
    const d = await dusk(t3);
    await d.shows('Launch the site');

    const { messages: shown } = await readBack(d, '@studio/launch');
    expect(texts(shown)).toEqual(texts(messages));
    expect(t3.state.talk).toEqual(['newest', 'bounded']);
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

  it('shows the newest messages when T3 does not give the ones before them, and lets the page ask for those again', async () => {
    const t3 = await anotherMachine();
    const { messages } = hold(t3, 'launch', 4);
    const silent = hold(t3, 'silent', 1);
    t3.state.work.set(silent.messages.at(-1)!.id, 10);
    Object.assign(t3.state, { window: 6, failParts: 2 });
    const d = await dusk(t3);
    await d.shows('Launch the site');

    // After long work without a word there is nothing yet that could show.
    expect(await read(d, '@studio/silent')).toMatchObject({ status: 502, messages: [] });
    const page = await read(d, '@studio/launch');
    expect({ ...page, messages: texts(page.messages) }).toMatchObject({ status: 200, more: true, messages: texts(messages.slice(-6)) });
    expect(texts((await read(d, '@studio/launch', page.messages[0])).messages)).toEqual(texts(messages.slice(0, -6)));
    const whole = await read(d, '@studio/launch', undefined, 40);
    expect(texts(whole.messages)).toEqual(texts(messages));
    expect(whole.more).toBeUndefined();
  });

  it('does not hold back the newest messages for the ones before them on a slow line', async () => {
    Object.assign(CONVERSATION_BOUNDS, { newestMs: 200 });
    const t3 = await anotherMachine();
    const { messages } = hold(t3, 'launch', 4);
    t3.state.window = 6;
    let arrives = () => {};
    const line = new Promise<void>((done) => { arrives = done; });
    t3.state.parts = () => line;
    const d = await dusk(t3);
    await d.shows('Launch the site');
    const newest = async () => {
      const { more, messages: shown } = await read(d, '@studio/launch');
      return { more, shown: texts(shown) };
    };
    expect(await newest()).toEqual({ more: true, shown: texts(messages.slice(-6)) });

    // What the agent says next shows at once, and nobody waits for the slow line again.
    messages.push(said('news', 'assistant', 'It is live.', 9));
    t3.state.window = 7;
    expect(await newest()).toEqual({ more: true, shown: texts(messages.slice(-7)) });
    expect(t3.state.talk).toEqual(['newest', 'bounded', 'newest']);

    // The person asks for the earlier ones and waits for them.
    const [first] = (await read(d, '@studio/launch')).messages;
    const earlier = read(d, '@studio/launch', first);
    await later();
    arrives();
    expect(texts((await earlier).messages)).toEqual(texts(messages.slice(0, -7)));
    expect(await newest()).toEqual({ more: undefined, shown: texts(messages.slice(-16)) });
  });

  it('shows all that a run has said while what was before it does not come, also after long work without a word', async () => {
    const t3 = await anotherMachine();
    const { messages, runs } = hold(t3, 'launch', 3);
    Object.assign(runs[2], { status: 'running', completedAt: null });
    t3.state.work.set(messages.at(-1)!.id, 30);
    t3.state.window = 12;
    const d = await dusk(t3);
    await d.shows('Launch the site');
    const newest = async () => {
      const { status, more, messages: shown } = await read(d, '@studio/launch');
      return { status, more, shown: texts(shown) };
    };

    // T3's newest part holds nothing but commands. The one before it fails, and then it hangs.
    const whatTheRunSaid = { status: 200, more: true, shown: texts(messages.slice(-5)) };
    t3.state.parts = async (kind) => { if (kind === 'history') throw new Error('No answer'); };
    expect([await newest(), await newest()]).toEqual([whatTheRunSaid, whatTheRunSaid]);
    Object.assign(CONVERSATION_BOUNDS, { newestMs: 200 });
    let arrives = () => {};
    const line = new Promise<void>((done) => { arrives = done; });
    t3.state.parts = async (kind) => (kind === 'history' ? line : undefined);
    expect(await newest()).toEqual(whatTheRunSaid);

    arrives();
    Object.assign(CONVERSATION_BOUNDS, { slowMs: 0 });
    expect(await newest()).toEqual({ status: 200, more: undefined, shown: texts(messages) });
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
    // Twelve parts are before the newest one, and there is time for two or three with each try.
    Object.assign(t3.state, { window: 20, part: 15, parts: () => new Promise<void>((done) => setTimeout(done, 8)) });
    const d = await dusk(t3);
    await d.shows('Launch the site');
    const { messages: [first] } = await read(d, '@studio/launch');

    const whole = () => d.call('GET', `/threads/${encodeURIComponent('@studio/launch')}/messages/u1`);
    const tries = [await whole()];
    while (tries.at(-1)!.status === 503) tries.push(await whole());
    expect(tries[0]).toMatchObject({ status: 503, body: { error: 'T3 is still looking for the earlier messages. Try again.' } });
    expect(tries.at(-1)).toMatchObject({ status: 200, body: { message: { text: 'Turn 1 please.' } } });
    expect(t3.state.talk.filter((kind) => kind === 'history')).toHaveLength(12);
    expect(texts((await read(d, '@studio/launch', first)).messages)).toEqual(texts(messages.slice(-32, -16)));
  });

  it('is asked for again after everything it may show, also after what nobody here can read', async () => {
    const t3 = await anotherMachine();
    hold(t3, 'launch', 1, 1, { status: 'running', activeRunId: 'run:launch:1', latestRunCompletedAt: null });
    const d = await dusk(t3);
    await vi.waitFor(() => expect(t3.state.subscribed).toContain('launch'));
    const { heard, asksFor } = await openPage(d);
    t3.live('launch', 'turn-item.updated', { type: 'user_message', status: 'completed' });
    await asksFor('@studio/launch');
    t3.live('launch', 'message.removed', { id: part(1, 1) });
    await asksFor('@studio/launch');
    // A step of the agent shows in no conversation.
    t3.live('launch', 'turn-item.updated', { type: 'command_execution', status: 'completed' });
    await later();
    expect(heard).toEqual([]);
    t3.send({ kind: 'thread.rolled-back', id: 'launch' });
    await asksFor('@studio/launch');
  });

  it('is only of threads a person started, on a machine that is there', async () => {
    const t3 = await anotherMachine();
    hold(t3, 'launch', 1);
    hold(t3, 'errand', 1, 1, { createdBy: 'agent', lineage: { parentThreadId: 'launch', rootThreadId: 'launch', relationshipToParent: 'delegated' } });
    hold(t3, 'private', 1, 1, { title: 'Secret plan' });
    hold(t3, 'removed', 1, 1, { deletedAt: at(3) });
    hold(t3, 'moved', 1, 1, { handoff: { state: 'departed', environmentId: 'attic', label: 'Attic' } });
    const d = await dusk(t3, undefined, { excludeThreadTitlePatterns: ['^Secret'] });
    await d.shows('Launch the site');

    const { messages: [, last] } = await read(d, '@studio/launch');
    for (const name of ['@studio/errand', '@studio/private', '@studio/removed']) {
      for (const before of [last, undefined]) {
        expect(await read(d, name, before)).toMatchObject({ status: 403, error: 'Thread unavailable.', messages: [] });
      }
      expect((await d.call('GET', `/threads/${encodeURIComponent(name)}/messages/u1`)).status).toBe(403);
    }
    // What was said in a thread before it moved to another machine can still be read here.
    expect(texts((await read(d, '@studio/moved')).messages)).toEqual(['Turn 1 please.', 'Turn 1, part 1.']);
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
    const { messages, runs } = hold(t3, 'launch', 7);
    // Written while the turn before still worked, near and far back. One was sent into its run, and another one still waits.
    for (const turn of [2, 7]) messages.find((m) => m.id === `u${turn}`)!.createdAt = at(2 * (turn - 2) + 0.15);
    messages.splice(messages.findIndex((m) => m.id === part(5, 3)), 0, { ...said('blue', 'user', 'Make it blue.', 8.05), runId: 'run:launch:5' });
    runs.push({ id: 'run:launch:9', status: 'cancelled', startedAt: null, completedAt: at(8.25), userMessageId: 'blue' });
    messages.splice(-2, 0, { ...said('later', 'user', 'And then this.', 12.25), runId: 'run:launch:8' });
    runs.push({ id: 'run:launch:8', status: 'queued', startedAt: null, completedAt: null, userMessageId: 'later' });
    // This one began the third run anew, which T3 names it for from then on.
    messages.splice(messages.findIndex((m) => m.id === part(3, 3)), 0, { ...said('green', 'user', 'No, green.', 4.25), runId: 'run:launch:3' });
    runs[2].userMessageId = 'green';
    const long = 'All of it. '.repeat(3000).trim();
    messages.find((m) => m.id === part(7, 2))!.text = long;
    // T3 names the person for these too, and a program, another agent or T3 itself wrote them.
    const marks = { u2: { scheduledTaskId: 'daily' }, u3: { senderThreadId: 'lead' }, u5: { idleCompaction: 'onReturn' }, u6: { linkedSender: { environmentId: 'laptop', threadId: 'lead' } } };
    for (const [id, mark] of Object.entries(marks)) Object.assign(messages.find((m) => m.id === id)!, mark);
    const own = ownHistory();
    own.hold(t3.rows.get('launch')!, messages, runs);
    const d = await dusk(t3, database(), { ...own.config, excludeThreadTitlePatterns });
    await d.shows('Launch the site');
    // Each page begins with a message of the agent, whose ID the next page is asked by.
    // As the web app shows it: sorted by begunAt ?? createdAt, with doubles dropped by ID.
    const whole = async () => {
      const { messages: written, held } = await readBack(d, 'launch');
      return asShown(written, held).map(({ id, role, createdBy, byProgram, createdAt, begunAt, text, deliveryState }) =>
        ({ id, role, createdBy, byProgram, at: begunAt ?? createdAt, text, deliveryState }));
    };

    const full = async () => (await d.call('GET', `/threads/launch/messages/${encodeURIComponent(part(7, 2))}`)).body.message?.text === long;

    const read = await whole();
    expect(texts(read.filter((m) => m.id !== part(7, 2)))).toEqual(texts(messages.filter((m) => m.text !== long)));
    expect(read.filter((m) => m.byProgram).map((m) => m.id)).toEqual(Object.keys(marks));
    expect(await full()).toBe(true);
    expect(t3.state.talk).toEqual([]);
    own.breaks();
    // The first read that fails is how Dusk learns of it, and the next check of the reader looks for itself.
    for (const learn of [async () => {}, () => d.environments.checkLocal()]) {
      await learn();
      t3.state.talk.length = 0;
      expect(await full()).toBe(true);
      expect(await whole()).toEqual(read);
      expect(t3.state.talk).not.toEqual([]);
    }
    t3.state.talk.length = 0;
    own.works();
    await d.environments.checkLocal();
    expect(await whole()).toEqual(read);
    expect(t3.state.talk).toEqual([]);
  });

  it('shows what waited behind long work once and in its place on every page, and nothing without words', async () => {
    const t3 = await anotherMachine();
    const messages: Said[] = [{ ...said('u0', 'user', 'Build the site.', 0), runId: 'run:0' }];
    const runs: Run[] = [{ id: 'run:0', status: 'completed', startedAt: at(0), completedAt: at(60.5), userMessageId: 'u0' }];
    for (let k = 1; k <= 60; k++) messages.push({ ...said(part(0, k), 'assistant', `Part ${k}.`, k), runId: 'run:0' });
    // Written one right after the other in the middle of that work. The agent began with each when it was through with the one before.
    for (let i = 1; i <= 20; i++) {
      const runId = `run:${i}`;
      messages.push({ ...said(`u${i}`, 'user', i === 9 ? ' ' : `Wish ${i}.`, 30 + i / 100), runId }, { ...said(part(i, 1), 'assistant', `Wish ${i} is done.`, 60.5 + i), runId });
      runs.push({ id: runId, status: 'completed', startedAt: at(60 + i), completedAt: at(60.7 + i), userMessageId: `u${i}` });
    }
    const own = ownHistory();
    t3.hold(listed('launch', 'Launch the site'), messages);
    own.hold(t3.rows.get('launch')!, messages, runs);
    const d = await dusk(t3, database(), own.config);
    await d.shows('Launch the site');
    // Page 1 brings along the held wishes whose runs began inside its window even though they were written earlier.
    const first = await read(d, 'launch');
    expect(first.held.some((m) => m.id === 'u20' && m.begunAt === at(80))).toBe(true);
    const { messages: written, held } = await readBack(d, 'launch');
    const shown = asShown(written, held);
    expect(texts(shown)).toEqual(texts(messages.filter((m) => m.id !== 'u9')));
    expect(t3.state.talk).toEqual([]);
  });

  it('carries begunAt from workStartedAt, brings held rows, keeps written cursors without runs, and attributes legacy receipts by written time', async () => {
    const messages: Said[] = [
      { ...said('u0', 'user', 'Start.', 0), runId: 'run:0' },
      { ...said('u-early', 'user', 'resume', 1), createdBy: 'agent', runId: 'run:1' },
      { ...said('a-1', 'assistant', 'Working 1.', 2), runId: 'run:1' },
      { ...said('a-2', 'assistant', 'Working 2.', 3), runId: 'run:1' },
      { ...said('a-3', 'assistant', 'Working 3.', 4), runId: 'run:1' },
      { ...said('a-4', 'assistant', 'Working 4.', 5), runId: 'run:1' },
      { ...said('u-wait', 'user', 'resume', 1.5), createdBy: 'agent', runId: 'run:2' },
      { ...said('a-5', 'assistant', 'Reply to waited.', 22), runId: 'run:2' },
    ];
    const runs: Run[] = [
      { id: 'run:0', status: 'completed', startedAt: at(0), completedAt: at(0.5), userMessageId: 'u0' },
      { id: 'run:1', status: 'completed', startedAt: at(1), completedAt: at(19), userMessageId: 'u-early' },
      { id: 'run:2', status: 'completed', startedAt: null, workStartedAt: at(20), completedAt: at(25), userMessageId: 'u-wait' } as Run,
    ];
    const own = ownHistory();
    own.hold(listed('launch', 'Launch the site'), messages, runs);
    const d = await dusk(null, database(), own.config);
    // Legacy receipt written at minute 0.8 matches u-early (written at 1), not u-wait (written at 1.5, begun at 20).
    d.store.recordDispatchedReply(
      'launch', 'card-legacy', (await import('../collectors/t3.js')).hashReplyText('resume'), at(0.8), null
    );
    // Page 1 keeps main's exact written cut (a-2..a-5) and brings u-wait in held with begunAt = workStartedAt (20).
    const page1 = await read(d, 'launch', undefined, 4);
    expect(page1.messages.map((m) => [m.id, m.createdAt, m.begunAt ?? null])).toEqual([
      ['a-2', at(3), null],
      ['a-3', at(4), null],
      ['a-4', at(5), null],
      ['a-5', at(22), null],
    ]);
    expect(page1.held.map((m) => [m.id, m.createdAt, m.begunAt ?? null, m.sentByOperator ?? false])).toEqual([
      ['u-wait', at(1.5), at(20), false],
    ]);
    expect(asShown(page1.messages, page1.held).map((m) => m.id)).toEqual(['a-2', 'a-3', 'a-4', 'u-wait', 'a-5']);
    const page2 = await read(d, 'launch', page1.messages[0], 4);
    expect(page2.messages.find((m) => m.id === 'u-early')?.sentByOperator).toBe(true);
    expect(page2.messages.find((m) => m.id === 'u-wait')?.begunAt).toBe(at(20));
    expect(asShown([...page2.messages, ...page1.messages], [...page2.held, ...page1.held]).map((m) => m.id)).toEqual([
      'u0', 'u-early', 'a-1', 'a-2', 'a-3', 'a-4', 'u-wait', 'a-5',
    ]);
    // When runs fail on an earlier page, written cursors still work and messages stand at written time.
    own.breaks(' AS queue_held');
    const brokenPage2 = await read(d, 'launch', page1.messages[0], 4);
    expect(brokenPage2.status).toBe(200);
    expect(brokenPage2.messages.map((m) => [m.id, m.begunAt ?? null])).toEqual([
      ['u0', null], ['u-early', null], ['u-wait', null], ['a-1', null],
    ]);
    expect(brokenPage2.held).toEqual([]);
    own.works();
    // On a legacy runs schema (without run_id/payload_json), the timeline still loads cleanly instead of failing.
    own.change('DROP TABLE orchestration_v2_projection_runs; CREATE TABLE orchestration_v2_projection_runs (provider_instance_id TEXT, provider TEXT, status TEXT, requested_at TEXT, thread_id TEXT, completed_at TEXT);');
    const legacy = await read(d, 'launch', undefined, 4);
    expect(legacy.messages).toHaveLength(4);
    expect(legacy.held).toEqual([]);
  });

  it('keeps the active run and recent messages even behind hundreds of queued wishes', async () => {
    const messages: Said[] = [{ ...said('u0', 'user', 'Long build.', 0), runId: 'run:0' }];
    const runs: Run[] = [{ id: 'run:0', status: 'running', startedAt: at(0), completedAt: null, userMessageId: 'u0' }];
    for (let i = 1; i <= 420; i++) {
      const id = `q${i}`;
      messages.push({ ...said(id, 'user', `Queued wish ${i}.`, i / 10), runId: `run:q${i}` });
      runs.push({ id: `run:q${i}`, status: 'queued', startedAt: null, completedAt: null, userMessageId: id });
    }
    const own = ownHistory();
    own.hold(listed('queue', 'Busy queue'), messages, runs);
    const d = await dusk(null, database(), own.config);
    const page = await read(d, 'queue', undefined, 10);
    expect(page.activeRun?.runId).toBe('run:0');
    expect(page.messages.map((m) => m.id)).toEqual(Array.from({ length: 10 }, (_, k) => `q${411 + k}`));
  });

  it('walks back across 180 waited messages begun inside one window with nothing dropped or repeated', async () => {
    const messages: Said[] = [{ ...said('u0', 'user', 'Start.', 0), runId: 'run:0' }];
    const runs: Run[] = [{ id: 'run:0', status: 'completed', startedAt: at(0), completedAt: at(45), userMessageId: 'u0' }];
    for (let k = 1; k <= 40; k++) messages.push({ ...said(part(0, k), 'assistant', `Step ${k}.`, k), runId: 'run:0' });
    for (let i = 1; i <= 180; i++) {
      const id = `w${String(i).padStart(3, '0')}`;
      const runId = `run:w${i}`;
      messages.push({ ...said(id, 'user', `Waited ${i}.`, 0.01 + i / 1000), runId });
      runs.push({ id: runId, status: 'completed', startedAt: at(20 + i / 1000), completedAt: at(20.5 + i / 1000), userMessageId: id });
    }
    const own = ownHistory();
    own.hold(listed('burst', 'Many waited wishes'), messages, runs);
    const d = await dusk(null, database(), own.config);
    const { messages: written, held } = await readBack(d, 'burst');
    const shown = asShown(written, held);
    expect(shown).toHaveLength(messages.length);
    expect(new Set(shown.map((m) => m.id)).size).toBe(messages.length);
    const expectedOrder = [
      'u0',
      ...Array.from({ length: 20 }, (_, k) => part(0, k + 1)),
      ...Array.from({ length: 180 }, (_, k) => `w${String(k + 1).padStart(3, '0')}`),
      ...Array.from({ length: 20 }, (_, k) => part(0, k + 21)),
    ];
    expect(shown.map((m) => m.id)).toEqual(expectedOrder);
  });

  it('loads threads with malformed run JSON, and recovers across runs timeouts and two tabs without cursor conflicts', async () => {
    const messages: Said[] = [
      { ...said('u0', 'user', 'Start.', 0), runId: 'run:0' },
      { ...said('u-wait', 'user', 'Waited note.', 0.5), runId: 'run:wait' },
      { ...said('a-1', 'assistant', 'Part 1.', 1), runId: 'run:0' },
      { ...said('a-2', 'assistant', 'Part 2.', 2), runId: 'run:0' },
      { ...said('a-3', 'assistant', 'Part 3.', 3), runId: 'run:0' },
      { ...said('a-4', 'assistant', 'Part 4.', 4), runId: 'run:0' },
      { ...said('a-5', 'assistant', 'Part 5.', 5), runId: 'run:0' },
    ];
    const runs: Run[] = [
      { id: 'run:0', status: 'completed', startedAt: at(0), completedAt: at(3.5), userMessageId: 'u0' },
      { id: 'run:wait', status: 'completed', startedAt: at(4.5), completedAt: at(4.8), userMessageId: 'u-wait' },
    ];
    const own = ownHistory();
    own.hold(listed('corrupt', 'Malformed runs'), messages, runs);
    own.change("UPDATE orchestration_v2_projection_runs SET payload_json = '{not-json' WHERE run_id = 'run:wait';");
    const d = await dusk(null, database(), own.config);
    const first = await read(d, 'corrupt', undefined, 4);
    expect(first.status).toBe(200);
    expect(first.messages.map((m) => m.id)).toEqual(['a-2', 'a-3', 'a-4', 'a-5']);
    expect(first.held).toEqual([]);
    const second = await read(d, 'corrupt', first.messages[0], 4);
    expect(second.status).toBe(200);
    expect(second.messages.map((m) => m.id)).toEqual(['u0', 'u-wait', 'a-1']);

    // Runs timeout twice on page 1 -> written order without runs -> runs recover -> second tab opens page 1 WITH runs
    // (same cursor a-2!) -> tab 1 loads page 2 with cursor a-2: succeeds with 200 and brings u-wait with begunAt.
    const own2 = ownHistory();
    own2.hold(listed('timeout-fallback', 'Slow runs'), messages, runs);
    const d2 = await dusk(null, database(), own2.config);
    const realRunReader = history.runReader;
    const spy = vi.spyOn(history, 'runReader').mockImplementation((cfg, args, ms) => {
      const sql = args.at(-1) ?? '';
      if (sql.includes(' AS queue_held')) return Promise.resolve({ code: null, stdout: '', stderr: '', failure: 'timeout' as const });
      return realRunReader(cfg, args, ms);
    });
    try {
      let p1 = await read(d2, 'timeout-fallback', undefined, 4);
      for (let i = 0; i < 3 && p1.status !== 200; i++) p1 = await read(d2, 'timeout-fallback', undefined, 4);
      expect(p1.status).toBe(200);
      expect(p1.messages.map((m) => m.id)).toEqual(['a-2', 'a-3', 'a-4', 'a-5']);
      expect(p1.held).toEqual([]);
      // Runs recover and another tab loads a fresh page 1 WITH runs on the identical cursor a-2.
      spy.mockRestore();
      const fresh = await read(d2, 'timeout-fallback', undefined, 4);
      expect(fresh.status).toBe(200);
      expect(fresh.messages.map((m) => m.id)).toEqual(['a-2', 'a-3', 'a-4', 'a-5']);
      expect(fresh.held.map((m) => [m.id, m.begunAt])).toEqual([['u-wait', at(4.5)]]);
      // Tab 1 asks for page 2 with cursor a-2: 200 OK (no cursor conflict), and u-wait arrives with begunAt.
      const p2 = await read(d2, 'timeout-fallback', p1.messages[0], 4);
      expect(p2.status).toBe(200);
      expect(p2.messages.map((m) => m.id)).toEqual(['u0', 'u-wait', 'a-1']);
      expect(p2.messages.find((m) => m.id === 'u-wait')?.begunAt).toBe(at(4.5));
      expect(asShown([...p2.messages, ...p1.messages], [...p2.held, ...p1.held]).map((m) => m.id)).toEqual([
        'u0', 'a-1', 'a-2', 'a-3', 'a-4', 'u-wait', 'a-5',
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps judging on main written order and times: reopened cards stay open and unfinished lines stay withheld when a queued note is steered', async () => {
    const plan = askPlan();
    const askOnly: Said[] = [{ ...said('a0', 'assistant', NEEDS('Pick a colour'), 0), runId: 'run:0' }];
    const own = ownHistory();
    own.hold(listed('reopen-waited', 'Colour choice'), askOnly, [
      { id: 'run:0', status: 'completed', startedAt: at(0), completedAt: at(0.5), userMessageId: 'u0' },
    ]);
    const d = await dusk(null, database(), own.config, undefined, { readAsk: plan.readAsk });
    await d.sync.syncNow();
    const card = d.store.getCardByAsk('reopen-waited', 'a0')!;
    expect(card).toBeTruthy();
    // Person wrote "Both are done" at minute 1, reopened the card at minute 2, and the agent began with those words at minute 3.
    const after: Said[] = [
      ...askOnly,
      { ...said('u-ans', 'user', 'Both are done', 1), runId: 'run:1' },
      { ...said('a1', 'assistant', 'Noted.', 4), runId: 'run:1' },
    ];
    own.hold(listed('reopen-waited', 'Colour choice', { updatedAt: at(4) }), after, [
      { id: 'run:0', status: 'completed', startedAt: at(0), completedAt: at(0.5), userMessageId: 'u0' },
      { id: 'run:1', status: 'completed', startedAt: at(3), completedAt: at(4.5), userMessageId: 'u-ans' },
    ]);
    d.store.db.prepare('UPDATE cards SET status = ?, reopened_at = ? WHERE id = ?').run('open', at(2), card.id);
    d.sync.announce();
    await vi.waitFor(() => expect(plan.asked.some((a) => a.question.sentences.some((s) => s.message.id === 'u-ans'))).toBe(true), { timeout: 5000 });
    const asked = plan.asked.findLast((a) => a.question.sentences.some((s) => s.message.id === 'u-ans'))!.question;
    expect(asked.sentences.find((s) => s.message.id === 'u-ans')?.message.at).toBe(at(1));
    plan.says((line) => ({ guesses: [{ guess: 1, is: 'settled', line: line('Both are done')[0] }] }));
    await later();
    expect(d.store.getCardById(card.id)?.status).toBe('open');

    // Steered queued note during a running turn: the unfinished assistant line stays newest in written order, so isCut withholds it.
    const base = Date.now();
    const nowMin = (deltaMin: number) => new Date(base + deltaMin * 60_000).toISOString();
    const steerAskOnly: Said[] = [
      { ...said('sa0', 'assistant', NEEDS('Pick a size'), 0), createdAt: nowMin(-3), updatedAt: nowMin(-3), runId: 'run:s0' },
    ];
    own.hold(listed('steer-cut', 'Size choice', { updatedAt: nowMin(-3) }), steerAskOnly, [
      { id: 'run:s0', status: 'completed', startedAt: nowMin(-3), completedAt: nowMin(-2.5), userMessageId: 'su0' },
    ]);
    await d.sync.syncNow();
    expect(d.store.getCardByAsk('steer-cut', 'sa0')).toBeTruthy();
    const steerMsgs: Said[] = [
      ...steerAskOnly,
      { ...said('su-note', 'user', 'Also check the margin.', 1), createdAt: nowMin(-2), updatedAt: nowMin(-2), runId: 'run:s1' },
      { ...said('sa1', 'assistant', 'Both are done.', 2), createdAt: nowMin(-1), updatedAt: nowMin(-1), streaming: true, runId: 'run:s1' },
    ];
    const steerRuns: Run[] = [
      { id: 'run:s0', status: 'completed', startedAt: nowMin(-3), completedAt: nowMin(-2.5), userMessageId: 'su0' },
      { id: 'run:s1', status: 'running', startedAt: nowMin(-1.5), completedAt: null, userMessageId: 'su1' },
      { id: 'run:s-queued', status: 'cancelled', startedAt: null, completedAt: nowMin(-0.1), userMessageId: 'su-note' },
    ];
    own.hold(listed('steer-cut', 'Size choice', { updatedAt: nowMin(-0.1) }), steerMsgs, steerRuns);
    d.sync.announce();
    await vi.waitFor(() => expect(plan.asked.some((a) => a.question.sentences.some((s) => s.message.id === 'su-note'))).toBe(true), { timeout: 5000 });
    const steerAsk = plan.asked.findLast((a) => a.question.sentences.some((s) => s.message.id === 'su-note'))!.question;
    expect(steerAsk.sentences.some((s) => s.message.id === 'sa1')).toBe(false);
    // Meanwhile the page endpoint still places the steered note at its steer time.
    const steerPage = await read(d, 'steer-cut');
    expect(steerPage.messages.find((m) => m.id === 'su-note')?.begunAt).toBe(nowMin(-0.1));
  });

  it('keeps linked-thread judging in written order and times when a queued note is steered', async () => {
    const plan = askPlan();
    const t3 = await anotherMachine();
    const dbPath = database();
    const base = Date.now();
    const nowMin = (deltaMin: number) => new Date(base + deltaMin * 60_000).toISOString();

    const askTwo: Said = {
      ...said('la0', 'assistant', 'NEEDS YOU\nNeeds operator:\n1. Pick a colour\n2. Pick a size\nDefault: none', 0),
      createdAt: nowMin(-4), updatedAt: nowMin(-4), runId: 'run:l0',
    };
    const reopenAsk: Said = { ...said('ra0', 'assistant', NEEDS('Pick a font'), 0), runId: 'run:r0' };
    t3.state.runs.set('linked-steer', [
      { id: 'run:l0', status: 'completed', startedAt: nowMin(-4), completedAt: nowMin(-3.5), userMessageId: 'lu0' },
    ]);
    t3.state.runs.set('linked-reopen', [
      { id: 'run:r0', status: 'completed', startedAt: at(0), completedAt: at(0.5), userMessageId: 'ru0' },
    ]);
    t3.hold(listed('linked-steer', 'Linked steer', { updatedAt: nowMin(-4) }), [askTwo]);
    t3.hold(listed('linked-reopen', 'Linked reopen', { updatedAt: at(0.5) }), [reopenAsk]);

    // First start without a plan so both linked cards are stored unread, then reopen the second card at minute 2.
    const d0 = await dusk(t3, dbPath);
    await vi.waitFor(async () => {
      const b = await d0.board();
      expect(b['Linked steer']).toBeTruthy();
      expect(b['Linked reopen']).toBeTruthy();
    }, { timeout: 5000 });
    const reopenCard = (await d0.board())['Linked reopen']!;
    d0.store.db.prepare('UPDATE cards SET status = ?, reopened_at = ? WHERE id = ?').run('open', at(2), reopenCard.id);
    d0.store.db.prepare('UPDATE environment_asks SET reopened_at = ? WHERE native_thread_id = ?').run(at(2), 'linked-reopen');
    await d0.close();

    // Finding 1 (r2): 23 queued notes + a steered reply must not push the unfinished assistant line out of the 24-message judging window.
    const queuedNotes: Said[] = Array.from({ length: 23 }, (_, k) => ({
      ...said(`lq-${String(k + 1).padStart(2, '0')}`, 'user', '1. Blue.', 2),
      createdAt: nowMin(-0.5 + k * 0.01),
      updatedAt: nowMin(-0.5 + k * 0.01),
      runId: `run:lq-${k + 1}`,
    }));
    const queuedRuns: Run[] = Array.from({ length: 23 }, (_, k) => ({
      id: `run:lq-${k + 1}`, status: 'queued', startedAt: null, completedAt: null, userMessageId: `lq-${String(k + 1).padStart(2, '0')}`,
    }));
    const steered: Said[] = [
      askTwo,
      { ...said('lu-note', 'user', '1. Blue.', 1), createdAt: nowMin(-2), updatedAt: nowMin(-2), runId: 'run:l1' },
      { ...said('la1', 'assistant', 'Both are done.', 2), createdAt: nowMin(-1), updatedAt: nowMin(-1), runId: 'run:l1' },
      ...queuedNotes,
    ];
    t3.state.runs.set('linked-steer', [
      { id: 'run:l0', status: 'completed', startedAt: nowMin(-4), completedAt: nowMin(-3.5), userMessageId: 'lu0' },
      { id: 'run:l1', status: 'running', startedAt: nowMin(-3), completedAt: null, userMessageId: 'lu1' },
      { id: 'run:l-queued', status: 'cancelled', startedAt: null, completedAt: nowMin(-0.1), userMessageId: 'lu-note' },
      ...queuedRuns,
    ]);
    const newestQueuedAt = queuedNotes.at(-1)!.createdAt;
    t3.hold(listed('linked-steer', 'Linked steer', {
      status: 'running', activeRunId: 'run:l1', latestRunCompletedAt: null,
      latestUserMessageAt: newestQueuedAt, latestUserAuthoredMessageAt: newestQueuedAt, updatedAt: nowMin(-0.1),
    }), steered);

    // Finding 2 (r2): on the reopened linked card, a message written at minute 1 and steered at minute 3 must pass
    // its written time (minute 1) when in newest, and pass null (requiring proof after reopen) when only in an older part.
    const reopenAfter: Said[] = [
      reopenAsk,
      { ...said('ru-ans', 'user', 'Both are done', 1), runId: 'run:r1' },
      { ...said('ra1', 'assistant', 'Noted.', 4), runId: 'run:r1' },
    ];
    t3.state.runs.set('linked-reopen', [
      { id: 'run:r0', status: 'completed', startedAt: at(0), completedAt: at(0.5), userMessageId: 'ru0' },
      { id: 'run:r1', status: 'completed', startedAt: at(0.8), completedAt: at(4.5), userMessageId: 'ru1' },
      { id: 'run:r-queued', status: 'cancelled', startedAt: null, completedAt: at(3), userMessageId: 'ru-ans' },
    ]);
    t3.hold(listed('linked-reopen', 'Linked reopen', {
      latestUserMessageAt: at(1), latestUserAuthoredMessageAt: at(1), updatedAt: at(4.5),
    }), reopenAfter);

    const d = await dusk(t3, dbPath, undefined, undefined, { readAsk: plan.readAsk });
    await d.shows('Linked steer');
    await d.shows('Linked reopen');
    await d.sync.syncNow(true);
    await vi.waitFor(() => {
      const seen = plan.asked.map((a) => a.question.sentences.map((s) => s.message.id));
      expect(seen, JSON.stringify({ asks: d.asks(), seen })).toEqual(expect.arrayContaining([
        expect.arrayContaining(['lu-note']),
        expect.arrayContaining(['ru-ans']),
      ]));
    }, { timeout: 2500 });
    const steerIdx = plan.asked.findLastIndex((a) => a.question.sentences.some((s) => s.message.id === 'lu-note'));
    const steerAsked = plan.asked[steerIdx].question;
    expect(steerAsked.sentences.some((s) => s.message.id === 'la1')).toBe(false);
    expect(steerAsked.sentences.find((s) => s.message.id === 'lu-note')?.message.at).toBe(nowMin(-2));
    // Even if the plan cites the steered reply for both questions while the agent is writing, the card stays open.
    plan.says((line) => ({
      guesses: [
        { guess: 1, is: 'settled', line: line('1. Blue.')[0] },
        { guess: 2, is: 'settled', line: line('1. Blue.')[0] },
      ],
    }), steerIdx);
    await later();
    expect((await d.board())['Linked steer']?.status).toBe('open');

    const reopenIdx = plan.asked.findLastIndex((a) => a.question.sentences.some((s) => s.message.id === 'ru-ans'));
    const reopenAsked = plan.asked[reopenIdx].question;
    expect(reopenAsked.sentences.find((s) => s.message.id === 'ru-ans')?.message.at).toBe(at(1));
    plan.says((line) => ({ guesses: [{ guess: 1, is: 'settled', line: line('Both are done')[0] }] }), reopenIdx);
    await later();
    expect((await d.board())['Linked reopen']?.status).toBe('open');
    await d.close();

    // Repeat linked-reopen on a fresh reader with only the final agent line in newest (window = 1),
    // so ru-ans comes only from an older part whose startedAt is near minute 3 (no proven written time).
    const t3Older = await anotherMachine();
    t3Older.state.runs.set('linked-reopen', [
      { id: 'run:r0', status: 'completed', startedAt: at(0), completedAt: at(0.5), userMessageId: 'ru0' },
    ]);
    t3Older.hold(listed('linked-reopen', 'Linked reopen', { updatedAt: at(0.5) }), [reopenAsk]);
    const dbOlder = database();
    const dSeed = await dusk(t3Older, dbOlder);
    await vi.waitFor(async () => expect((await dSeed.board())['Linked reopen']).toBeTruthy(), { timeout: 5000 });
    const olderCard = (await dSeed.board())['Linked reopen']!;
    dSeed.store.db.prepare('UPDATE cards SET status = ?, reopened_at = ? WHERE id = ?').run('open', at(2), olderCard.id);
    dSeed.store.db.prepare('UPDATE environment_asks SET reopened_at = ? WHERE native_thread_id = ?').run(at(2), 'linked-reopen');
    await dSeed.close();

    t3Older.state.window = 1;
    t3Older.state.runs.set('linked-reopen', [
      { id: 'run:r0', status: 'completed', startedAt: at(0), completedAt: at(0.5), userMessageId: 'ru0' },
      { id: 'run:r1', status: 'completed', startedAt: at(0.8), completedAt: at(4.5), userMessageId: 'ru1' },
      { id: 'run:r-queued', status: 'cancelled', startedAt: null, completedAt: at(3), userMessageId: 'ru-ans' },
    ]);
    t3Older.hold(listed('linked-reopen', 'Linked reopen', {
      latestUserMessageAt: at(1), latestUserAuthoredMessageAt: at(1), updatedAt: at(4.5),
    }), reopenAfter);
    const planOlder = askPlan();
    const dFresh = await dusk(t3Older, dbOlder, undefined, undefined, { readAsk: planOlder.readAsk });
    await dFresh.shows('Linked reopen');
    await dFresh.sync.syncNow(true);
    await vi.waitFor(() => {
      const seen = planOlder.asked.map((a) => a.question.sentences.map((s) => s.message.id));
      expect(seen).toEqual(expect.arrayContaining([expect.arrayContaining(['ru-ans'])]));
    }, { timeout: 2500 });
    const olderIdx = planOlder.asked.findLastIndex((a) => a.question.sentences.some((s) => s.message.id === 'ru-ans'));
    expect(planOlder.asked[olderIdx].question.sentences.find((s) => s.message.id === 'ru-ans')?.message.at).toBeNull();
    planOlder.says((line) => ({ guesses: [{ guess: 1, is: 'settled', line: line('Both are done')[0] }] }), olderIdx);
    await later();
    expect((await dFresh.board())['Linked reopen']?.status).toBe('open');
  });

  it('finds held notes whose run lacks userMessageId and retains earliest start when one note has 5 completed runs', async () => {
    // Finding 3: older note with m.run_id whose run lacks userMessageId must appear in held on the first page.
    const msgsNoUmid: Said[] = [
      { ...said('u-no-umid', 'user', 'Run without userMessageId.', 0), runId: 'run:no-umid' },
      ...Array.from({ length: 40 }, (_, k) => ({ ...said(part(0, k + 1), 'assistant', `Update ${k + 1}.`, k + 1), runId: 'run:main' })),
    ];
    const runsNoUmid: Record<string, unknown>[] = [
      { id: 'run:main', status: 'completed', startedAt: at(0), completedAt: at(41), userMessageId: 'u0' },
      { id: 'run:no-umid', status: 'completed', startedAt: at(39.5), completedAt: at(39.8) },
    ];
    const own = ownHistory();
    own.hold(listed('no-umid', 'No userMessageId'), msgsNoUmid, runsNoUmid as unknown as Run[]);

    // Finding 4: thread without turn_items where one older note has 5 completed runs sharing userMessageId
    // and points at the newest run — first page and paged-back copy must both place it at the earliest start (39.1).
    const msgsFive: Said[] = [
      { ...said('u-five', 'user', 'Five retries.', 0), runId: 'run:five-5' },
      ...Array.from({ length: 40 }, (_, k) => ({ ...said(part(1, k + 1), 'assistant', `Step ${k + 1}.`, k + 1), runId: 'run:other' })),
    ];
    const runsFive: Run[] = [
      { id: 'run:other', status: 'completed', startedAt: at(0), completedAt: at(41), userMessageId: 'u-other' },
      ...Array.from({ length: 5 }, (_, k) => ({
        id: `run:five-${k + 1}`,
        status: 'completed',
        startedAt: at(39.1 + k * 0.1),
        completedAt: at(39.15 + k * 0.1),
        userMessageId: 'u-five',
      })),
    ];
    own.hold(listed('five-runs', 'Five runs'), msgsFive, runsFive);
    own.change("DELETE FROM orchestration_v2_projection_turn_items WHERE thread_id = 'five-runs';");

    const d = await dusk(null, database(), own.config);
    const { getThreadTimelineMessagesWithMeta } = await import('../collectors/t3.js');
    const { loadConfig } = await import('../config.js');
    const cfg = { ...loadConfig(), ...own.config };

    const firstNoUmid = await read(d, 'no-umid', undefined, 16);
    expect(firstNoUmid.held.map((m) => [m.id, m.begunAt])).toEqual([['u-no-umid', at(39.5)]]);
    const shownNoUmid = asShown(firstNoUmid.messages, firstNoUmid.held).map((m) => m.id);
    expect(shownNoUmid.slice(shownNoUmid.indexOf(part(0, 39)), shownNoUmid.indexOf(part(0, 40)) + 1)).toEqual([
      part(0, 39), 'u-no-umid', part(0, 40),
    ]);

    const metaFive = await getThreadTimelineMessagesWithMeta(cfg, 'five-runs', 16, undefined, undefined, { includeHeld: true });
    expect(metaFive?.partial).toBe(false);
    expect(metaFive?.held?.map((m) => [m.id, m.begunAt])).toEqual([['u-five', at(39.1)]]);
    const backFive = await readBack(d, 'five-runs');
    const writtenFive = backFive.messages.find((m) => m.id === 'u-five');
    expect(writtenFive?.begunAt).toBe(at(39.1));
  });

  it('keeps an earlier cancelled queued message hidden even with 1 working run and 119 queued runs ahead of it', async () => {
    const messages: Said[] = [
      { ...said('u-active', 'user', 'Long job.', 0), runId: 'run:active' },
      { ...said('u-cancel', 'user', 'Taken back.', 1), runId: 'run:cancel' },
    ];
    const runs: Run[] = [
      { id: 'run:active', status: 'running', startedAt: at(0), completedAt: null, userMessageId: 'u-active' },
      { id: 'run:cancel', status: 'cancelled', startedAt: null, completedAt: at(1.5), userMessageId: 'u-cancel' },
    ];
    for (let i = 1; i <= 119; i++) {
      const id = `q${String(i).padStart(3, '0')}`;
      messages.push({ ...said(id, 'user', `Queued ${i}.`, 2 + i / 100), runId: `run:q${i}` });
      runs.push({ id: `run:q${i}`, status: 'queued', startedAt: null, completedAt: null, userMessageId: id });
    }
    const own = ownHistory();
    own.hold(listed('deep-queue-cancel', 'Deep queue'), messages, runs);
    own.change("DELETE FROM orchestration_v2_projection_turn_items WHERE thread_id = 'deep-queue-cancel';");
    const d = await dusk(null, database(), own.config);
    const first = await read(d, 'deep-queue-cancel', undefined, 20);
    expect(first.activeRun?.runId).toBe('run:active');
    const back = await read(d, 'deep-queue-cancel', { ...first.messages[0], createdAt: at(2), id: 'q001' }, 20);
    expect(back.messages.map((m) => m.id)).toEqual(['u-active']);
  });

  it('pages through more than 250 waited notes started in one window and returns a complete read', async () => {
    const messages: Said[] = [{ ...said('u0', 'user', 'Start.', 0), runId: 'run:0' }];
    const runs: Run[] = [{ id: 'run:0', status: 'completed', startedAt: at(0), completedAt: at(45), userMessageId: 'u0' }];
    for (let k = 1; k <= 40; k++) messages.push({ ...said(part(0, k), 'assistant', `Step ${k}.`, k), runId: 'run:0' });
    for (let i = 1; i <= 251; i++) {
      const id = `w${String(i).padStart(3, '0')}`;
      const runId = `run:w${i}`;
      messages.push({ ...said(id, 'user', `Waited ${i}.`, 0.01 + i / 1000), runId });
      runs.push({ id: runId, status: 'completed', startedAt: at(39 + i / 1000), completedAt: at(39.5 + i / 1000), userMessageId: id });
    }
    const own = ownHistory();
    own.hold(listed('burst-251', 'Very many waited wishes'), messages, runs);
    const d = await dusk(null, database(), own.config);
    const { getThreadTimelineMessagesWithMeta } = await import('../collectors/t3.js');
    const { loadConfig } = await import('../config.js');
    const meta = await getThreadTimelineMessagesWithMeta({ ...loadConfig(), ...own.config }, 'burst-251', 16, undefined, undefined, { includeHeld: true });
    expect(meta?.partial).toBe(false);
    expect(meta?.held).toHaveLength(251);
    const page = await read(d, 'burst-251', undefined, 16);
    expect(page.held).toHaveLength(251);
    const shown = asShown(page.messages, page.held).map((m) => m.id);
    const idx39 = shown.indexOf(part(0, 39));
    const idx40 = shown.indexOf(part(0, 40));
    expect(shown.slice(idx39 + 1, idx40)).toEqual(Array.from({ length: 251 }, (_, k) => `w${String(k + 1).padStart(3, '0')}`));
  });

  it('reuses history batches across 80 held CLI replies 3s apart with 1s receipts and copies dispatched IDs onto held echoes', async () => {
    const messages: Said[] = [];
    const runs: Run[] = [
      { id: 'run:main', status: 'completed', startedAt: at(0), completedAt: at(55), userMessageId: 'a0' },
    ];
    for (let i = 1; i <= 80; i++) {
      const id = `echo-${String(i).padStart(3, '0')}`;
      // 3 seconds apart (0.05 min = 3s)
      messages.push({ ...said(id, 'user', `Reply ${i}`, 1 + i * 0.05), createdBy: 'agent', runId: `run:echo-${i}` });
      runs.push({ id: `run:echo-${i}`, status: 'completed', startedAt: at(60 + i * 0.05), completedAt: at(60.02 + i * 0.05), userMessageId: id });
    }
    for (let k = 1; k <= 40; k++) {
      messages.push({ ...said(`upd-${String(k).padStart(2, '0')}`, 'assistant', `Update ${k}.`, 15 + k), runId: 'run:main' });
    }
    messages.push({ ...said('final-a', 'assistant', 'All done.', 70), runId: 'run:echo-80' });
    const own = ownHistory();
    own.hold(listed('merged-held-receipts', 'Many legacy echoes'), messages, runs);
    const d = await dusk(null, database(), own.config);
    const { hashReplyText } = await import('../collectors/t3.js');
    for (let i = 1; i <= 80; i++) {
      // Receipt 1 second before each echo (1/60 min) — non-overlapping individual windows, plus request/card/ask IDs (Findings 5 & 6).
      d.store.recordDispatchedReply(
        'merged-held-receipts',
        `card-${i}`,
        hashReplyText(`Reply ${i}`),
        at(1 + i * 0.05 - 1 / 60),
        null,
        `ask-${i}`,
        `req-${i}`
      );
    }
    const spy = vi.spyOn(history, 'runReader');
    try {
      const page = await read(d, 'merged-held-receipts', undefined, 16);
      expect(page.held).toHaveLength(80);
      expect(page.held.every((m) => m.sentByOperator === true)).toBe(true);
      // Finding 5: held matches must preserve begunAt AND copy matched card, ask, and clientRequest IDs.
      const firstEcho = page.held.find((m) => m.id === 'echo-001');
      expect(firstEcho).toMatchObject({
        sentByOperator: true,
        dispatchedCardId: 'card-1',
        dispatchedAskMessageId: 'ask-1',
        dispatchedRequestId: 'req-1',
        begunAt: at(60.05),
      });
      const lastEcho = page.held.find((m) => m.id === 'echo-080');
      expect(lastEcho).toMatchObject({
        sentByOperator: true,
        dispatchedCardId: 'card-80',
        dispatchedAskMessageId: 'ask-80',
        dispatchedRequestId: 'req-80',
        begunAt: at(64),
      });
      // Finding 6: walking newest-first reuses 40-row batches across all 80 echoes (~2-3 batches, never 80 serial walks).
      expect(spy.mock.calls.length).toBeLessThan(20);
    } finally {
      spy.mockRestore();
    }
  });

  it('advances past a raw batch containing deleted turns and a newline-only row to find an earlier echo', async () => {
    const messages: Said[] = [{ ...said('u-echo', 'user', 'Earlier echo.', 0), runId: 'run:0' }];
    const runs: Run[] = [{ id: 'run:0', status: 'completed', startedAt: at(0), completedAt: at(60), userMessageId: 'u-echo' }];
    for (let i = 1; i <= 56; i++) {
      const text = i === 18 ? '\n' : `Msg ${i}.`;
      messages.push({ ...said(`m${String(i).padStart(2, '0')}`, 'assistant', text, i), runId: 'run:0' });
    }
    const own = ownHistory();
    own.hold(listed('newline-gap', 'Newline batch'), messages, runs);
    // Delete 17 turns from turn_items so 38 visible + 17 deleted + 1 newline-only = 56 raw written rows after u-echo.
    own.change(`DELETE FROM orchestration_v2_projection_turn_items WHERE turn_item_id IN (${Array.from({ length: 17 }, (_, k) => `'item-m${String(k + 1).padStart(2, '0')}'`).join(',')});`);
    const d = await dusk(null, database(), own.config);
    const page = await read(d, 'newline-gap', undefined, 40);
    expect(page.messages.map((m) => m.id)).toContain('u-echo');
    expect(page.messages).toHaveLength(39);
  });

  it('never spends one legacy receipt twice, and attributes a waited echo behind 200 unrelated agent-authored turns', async () => {
    const messages: Said[] = [
      { ...said('u-first', 'user', 'resume', 1), createdBy: 'agent', runId: 'run:1' },
      { ...said('u-second', 'user', 'resume', 1.5), createdBy: 'agent', runId: 'run:2' },
    ];
    for (let i = 1; i <= 15; i++) messages.push({ ...said(`a-${i}`, 'assistant', `Update ${i}.`, 2 + i), runId: 'run:2' });
    const runs: Run[] = [
      { id: 'run:1', status: 'completed', startedAt: at(20), completedAt: at(21), userMessageId: 'u-first' },
      { id: 'run:2', status: 'completed', startedAt: at(1.5), completedAt: at(19), userMessageId: 'u-second' },
    ];
    const own = ownHistory();
    own.hold(listed('short-page', 'Legacy split'), messages, runs);
    const d = await dusk(null, database(), own.config);
    const hash = (await import('../collectors/t3.js')).hashReplyText('resume');
    d.store.recordDispatchedReply('short-page', 'card-1', hash, at(0.8), null);
    const page1 = await read(d, 'short-page', undefined, 16);
    expect(page1.held.find((m) => m.id === 'u-first')?.sentByOperator).toBe(true);
    const secondOnPage1 = page1.messages.find((m) => m.id === 'u-second');
    expect(secondOnPage1).toBeTruthy();
    expect(secondOnPage1?.sentByOperator).toBeUndefined();
    const page2 = await read(d, 'short-page', page1.messages[0], 16);
    expect(page2.messages.length).toBeLessThan(16);
    expect(page2.messages.find((m) => m.id === 'u-first')?.sentByOperator).toBe(true);

    // One waited legacy CLI echo written before 205 unrelated agent-authored user messages still gets attributed as "You".
    const many: Said[] = [{ ...said('u-echo', 'user', 'resume', 1), createdBy: 'agent', runId: 'run:echo' }];
    const manyRuns: Run[] = [
      { id: 'run:bg', status: 'completed', startedAt: at(20), completedAt: at(290), userMessageId: 'bg-001' },
      { id: 'run:echo', status: 'completed', startedAt: at(300), completedAt: at(302), userMessageId: 'u-echo' },
    ];
    for (let i = 1; i <= 205; i++) {
      many.push({ ...said(`bg-${String(i).padStart(3, '0')}`, 'user', `Note ${i}`, 20 + i), createdBy: 'agent', runId: 'run:bg' });
    }
    many.push({ ...said('a-done', 'assistant', 'Handled.', 301), runId: 'run:echo' });
    own.hold(listed('many-agent-turns', 'Long wait'), many, manyRuns);
    d.store.recordDispatchedReply('many-agent-turns', 'card-many', hash, at(0.8), null);
    const newest = await read(d, 'many-agent-turns', undefined, 16);
    expect(newest.held.find((m) => m.id === 'u-echo')).toMatchObject({
      createdAt: at(1),
      begunAt: at(300),
      sentByOperator: true,
    });
  });

  it.each(['failed', 'interrupted'] as const)('leaves an unstarted %s queued message at its written time on both local and linked threads', async (status) => {
    const id = `unstarted-${status}`;
    const messages: Said[] = [
      { ...said('u0', 'user', 'Start.', 0), runId: 'run:0' },
      { ...said('u-fail', 'user', 'Queued then stopped.', 1), runId: 'run:fail' },
      { ...said('a-1', 'assistant', 'Agent reply.', 2), runId: 'run:0' },
    ];
    const runs: Run[] = [
      { id: 'run:0', status: 'completed', startedAt: at(0), completedAt: at(2.5), userMessageId: 'u0' },
      { id: 'run:fail', status, startedAt: null, completedAt: at(3), userMessageId: 'u-fail' },
    ];
    const own = ownHistory();
    own.hold(listed(id, 'Stopped queue'), messages, runs);
    // Thread without turn items: unstarted failed/interrupted run must not shift u-fail past a-1 to minute 3.
    own.change(`DELETE FROM orchestration_v2_projection_turn_items WHERE thread_id = '${id}';`);
    const t3 = await anotherMachine();
    t3.state.runs.set(id, runs);
    t3.hold(listed(id, 'Stopped queue'), messages);
    const d = await dusk(t3, database(), own.config);
    await d.shows('Stopped queue');
    const localPage = await read(d, id, undefined, 10);
    expect(localPage.messages.map((m) => [m.id, m.createdAt, m.begunAt ?? null])).toEqual([
      ['u0', at(0), null],
      ['u-fail', at(1), null],
      ['a-1', at(2), null],
    ]);
    expect(localPage.held).toEqual([]);
    const linkedPage = await read(d, `@studio/${id}`, undefined, 10);
    expect(linkedPage.messages.map((m) => [m.id, m.createdAt])).toEqual([
      ['u0', at(0)],
      ['u-fail', at(1)],
      ['a-1', at(2)],
    ]);
  });

  it('is on a card that is up to date while its history reader works, whether the link is there or not', async () => {
    const t3 = await anotherMachine();
    const ask: [Listed, Said[]] = [listed('shop', 'Colours of the shop'), [said('ask', 'assistant', NEEDS('Which blue?'), 1)]];
    t3.hold(...ask);
    const own = ownHistory();
    own.hold(...ask);
    const d = await dusk(t3, database(), own.config);
    await d.sync.syncNow();
    await d.shows('Colours of the shop');
    const stale = async () => ((await d.board())['Colours of the shop'] as InboxCard & { stale?: boolean }).stale;
    expect(await stale()).toBe(false);
    t3.state.away = true;
    t3.drop();
    await vi.waitFor(async () => expect((await d.feed()).environments).not.toMatchObject([{ status: 'online' }]));
    expect(await stale()).toBe(false);
    own.breaks();
    await d.environments.checkLocal();
    expect(await stale()).toBe(true);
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
    const { heard } = await openPage(d);
    t3.send(t3.updated(listed('launch', 'Launch the site', { updatedAt: at(3) })));
    await vi.waitFor(() => expect(new Set(heard.flatMap(({ threadIds }) => threadIds))).toEqual(new Set(['launch', '@studio/launch'])));
  });
});
