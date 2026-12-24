import { randomUUID } from 'node:crypto';
import type { ClosedByWords, StoredAnsweredDecisionsState } from '@dusk/shared/decisions';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SyncEngine } from '../sync.js';
import type { InboxCard } from '../types.js';
import { askCard, item, plan } from './fixtures/answers.js';
import { at, cleanUp, fakeT3, startInbox, type Inbox } from './fixtures/one-thread.js';

afterEach(cleanUp);

/** Dusk on the computer whose T3 asks, with a plan that can read. */
async function laptop(over: Partial<InboxCard> = {}, withPlan = true) {
  const t3 = await fakeT3('laptop', 'Accept A, B and C');
  const reads = plan();
  // The history here holds no thread, and a read of it would take the card for one of a thread that is gone.
  vi.spyOn(SyncEngine.prototype, 'weighAgain').mockReturnValue();
  const inbox = await startInbox(t3, { own: true, ...(withPlan ? { readAnswer: reads.readAnswer } : {}) });
  const { card } = inbox.store.upsertCard(askCard({ askMessageId: t3.askId, askCreatedAt: at(2), ...over }));
  return { t3, inbox, reads, ...about(inbox, card.id) };
}

function about(inbox: Inbox, id: string) {
  const url = `/api/cards/${encodeURIComponent(id)}`;
  const now = () => inbox.store.getCardById(id)!;
  const answered = () => Object.entries((now().metadata.answeredDecisions as StoredAnsweredDecisionsState | undefined)?.items ?? {})
    .map(([index, { choice, text, by }]) => [Number(index) + 1, by ?? choice, text]);
  const reply = (message: string, more: object = {}) =>
    inbox.post(`${url}/reply`, { message, clientRequestId: randomUUID(), expectedAskMessageId: now().askMessageId, ...more });
  const press = (index: number, choice: 'approve' | 'override' | 'hold', waitedMs?: number, more: object = {}) => inbox.post(`${url}/decide`, {
    decisions: [{ index, choice, expectedAsk: now().items[index].ask, ...(choice === 'override' ? { overrideText: 'no' } : {}), ...more }],
    clientRequestId: randomUUID(), expectedAskMessageId: now().askMessageId, waitedMs });
  /** Presses Defer on the first item and types this below, in one message. */
  const defersAndTypes = (note: string) => inbox.post(`${url}/decide`, { decisions: [{ index: 0, choice: 'hold', expectedAsk: now().items[0].ask }],
    note, clientRequestId: randomUUID(), expectedAskMessageId: now().askMessageId });
  /** The card as a page gets it. */
  const shown = async () => (await inbox.app.inject('/api/snapshot')).json().cards.find((card: InboxCard) => card.id === id) as InboxCard;
  /** Undo, as the page sends it. */
  const undo = () => inbox.app.inject({ method: 'POST', url: '/api/cards/batch-restore', payload: { entries: [{
    id, status: 'open', expectedStatus: 'done', expectedResolutionNote: now().resolutionNote, expectedAskMessageId: now().askMessageId }] } });
  const closedBy = () => (now().metadata.closedByWords as ClosedByWords | undefined)?.words;
  return { id, now, answered, reply, press, defersAndTypes, shown, undo, closedBy };
}
const soon = (check: () => void) => vi.waitFor(check, { timeout: 3000 });

describe('What a person writes folds what it settles, at once', () => {
  it('reads the words while they go out, folds the item they settle, and leaves the others open', async () => {
    const { t3, reads, reply, now, answered, shown } = await laptop();
    expect(await reply('accept on all', { markDone: false })).toMatchObject({ status: 200, keptOpen: true });
    expect(t3.answers()).toEqual([expect.stringMatching(/\naccept on all$/)]);
    expect(reads.asked).toHaveLength(1);
    expect(reads.asked[0].question).toMatchObject({ words: 'accept on all', before: [], items: [
      { number: 1, ask: 'Accept A, B and C', default: null }, { number: 2, default: 'I keep it.' }, { number: 3 }] });
    expect((await shown()).reading?.since).toBeTruthy();
    reads.says({ 1: 'accept on all' });
    await soon(() => expect(answered()).toEqual([[1, 'words', 'accept on all']]));
    expect(now()).toMatchObject({ status: 'open' });
    expect(await shown()).not.toHaveProperty('reading');
  });

  it('closes the card with the last item, and Undo takes back what those words settled', async () => {
    const { inbox, t3, reads, reply, now, answered, undo, closedBy } = await laptop();
    await reply('accept on all', { markDone: false });
    reads.says({ 1: 'accept on all' });
    await soon(() => expect(answered()).toHaveLength(1));
    await reply('send it, and I am signed in', { markDone: false });
    // What is settled goes along as such, so that the person can take it back.
    expect(reads.asked[1].question).toMatchObject({ before: ['accept on all'], items: [
      { number: 1, settledBy: 'accept on all' }, { number: 2, settledBy: null }, { number: 3, settledBy: null }] });
    reads.says({ 2: 'send it', 3: 'I am signed in' });
    await soon(() => expect(now().status).toBe('done'));
    expect(closedBy()).toBe('send it, and I am signed in');
    expect(answered()).toEqual([[1, 'words', 'accept on all'], [2, 'words', 'send it'], [3, 'words', 'I am signed in']]);
    expect((await undo()).json()).toMatchObject({ restoredCount: 1 });
    expect(now().status).toBe('open');
    expect(closedBy()).toBeUndefined();
    expect(answered()).toEqual([[1, 'words', 'accept on all']]);
    // The reader of T3 comes by, and the same words settle nothing once more.
    const words = t3.answerIds().map((messageId, index) => ({ messageId, text: t3.answers()[index], at: at(3 + index) }));
    const look = inbox.answers.look(now(), words);
    expect([...look.words.values()]).toEqual(['read', 'read']);
    expect(Object.keys(look.answered!.items)).toEqual(['0']);
    expect(look.closed).toBeNull();
    expect(reads.asked).toHaveLength(2);
  });

  it('takes no word for an answer that the person did not write, and none that they only quoted', async () => {
    const { reads, reply, answered, shown } = await laptop();
    await reply('> Sign in to the shop once\nnot now', { markDone: false });
    reads.says({ 1: 'accepted', 3: 'Sign in to the shop once' });
    await vi.waitFor(async () => expect(await shown()).not.toHaveProperty('reading'));
    expect(answered()).toEqual([]);
  });

  it('settles nothing when the words did not reach the agent', async () => {
    const { t3, reads, reply, answered, shown } = await laptop();
    t3.state.next = 'refused';
    expect((await reply('accept on all', { markDone: false })).status).not.toBe(200);
    expect(reads.asked[0].signal.aborted).toBe(true);
    reads.says({ 1: 'accept on all' });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(answered()).toEqual([]);
    expect(await shown()).not.toHaveProperty('reading');
  });

  it('leaves all of a card with several open items open when no plan can read, as the word rules do', async () => {
    const { inbox, reads, reply, now, answered } = await laptop({ kind: 'decision' });
    expect(await reply('accept on all')).toMatchObject({ status: 200, keptOpen: true });
    expect(inbox.answers.readingOf(now())).toBeTruthy();
    reads.asked[0].answer(null);
    await soon(() => expect(inbox.answers.readingOf(now())).toBeUndefined());
    const without = await laptop({ kind: 'decision' }, false);
    expect(await without.reply('accept on all')).toMatchObject({ status: 200, keptOpen: true });
    for (const one of [{ now, answered }, without]) expect([one.now().status, one.answered()]).toEqual(['open', []]);
  });

  it('has the word rules close a card once no plan can read, where all but one item is about a draft that went out', async () => {
    const { inbox, t3, reads, reply, now, undo, closedBy } = await laptop({ kind: 'decision', items: [item('Which colour for the button?'), item('Shall I send the draft?')] });
    inbox.store.upsertCommsItem({ id: 'draft-1', workspace: 'general', channel: 'Mail', direction: 'outbound_draft', state: 'approved', contact: 'Dana Reyes',
      subject: '', preview: 'Hello', fullText: 'Hello', sourceFile: null, sourceMessageId: t3.askId, threadId: 'thread-1', threadLink: null, createdAt: at(2), updatedAt: at(2) });
    expect(await reply('the blue one')).toMatchObject({ status: 200, keptOpen: true });
    expect(now().status).toBe('open');
    reads.asked[0].answer(null);
    // It leaves some time after the press, so the page says which words closed it, with Undo.
    await soon(() => expect(now()).toMatchObject({ status: 'done', resolutionNote: 'the blue one', metadata: {
      closedByWords: { words: 'the blue one', said: t3.answerIds()[0], at: expect.any(String) } } }));
    expect((await undo()).json()).toMatchObject({ restoredCount: 1 });
    expect(now()).toMatchObject({ status: 'open' });
    expect(closedBy()).toBeUndefined();
  });

  it('is not asked about a confirmed draft, a draft at all, or a card of no agent', async () => {
    const { reads, reply } = await laptop({ kind: 'outbound_draft', items: [] });
    await reply('Make it shorter');
    expect(reads.asked).toHaveLength(0);
  });
});

const FIVE = ['Which colour?', 'Rename the folder?', 'Which day?', 'Keep the logo?', 'How many seats?'];
const LINES = ['1. blue', '2. yes', '3. Tuesday', '4. no', '5. 12'];
const MOVED = ['1. Move to Tuesday next week.', '2. Move to Tuesday next week.', '3. Move to 31 Dec.'];

describe('Lines with the numbers of the items', () => {
  const ASKED = { kind: 'decision' as const, items: FIVE.map((ask) => item(ask)) };

  it.each([['a plan can read', true], ['none can', false]])('close the card as soon as T3 has them, where %s, and Undo brings it back', async (_plan, withPlan) => {
    const { t3, reads, reply, now, answered, closedBy, undo } = await laptop(ASKED, withPlan);
    expect(await reply(LINES.join('\n'))).toMatchObject({ status: 200, keptOpen: true });
    await soon(() => expect(now().status).toBe('done'));
    expect(answered()).toEqual([[1, 'words', 'blue'], [2, 'words', 'yes'], [3, 'words', 'Tuesday'], [4, 'words', 'no'], [5, 'words', '12']]);
    expect(closedBy()).toBe(LINES.join('\n'));
    expect(t3.answers()).toHaveLength(1);
    expect(reads.asked).toHaveLength(0);
    expect((await undo()).json()).toMatchObject({ restoredCount: 1 });
    expect([now().status, answered()]).toEqual(['open', []]);
  });

  it('settle nothing when they did not reach the agent', async () => {
    const { t3, reply, now, answered } = await laptop(ASKED);
    t3.state.next = 'refused';
    expect((await reply(LINES.join('\n'))).status).not.toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect([now().status, answered()]).toEqual(['open', []]);
  });

  it('count together with the buttons for other items, and more than one for the same item', async () => {
    const { t3, reads, defersAndTypes, now, answered } = await laptop(ASKED);
    expect(await defersAndTypes('2. yes\n3. later')).toMatchObject({ status: 200, allResolved: false });
    expect(t3.answers()).toEqual([expect.stringMatching(/\n1\. Defer for now\. Do not act on this yet\.\n\n2\. yes\n3\. later$/)]);
    expect(answered()).toEqual([[2, 'override', 'yes']]);
    expect(await defersAndTypes('1. blue\n3. Tuesday\n4. no\n5. 12')).toMatchObject({ status: 200, allResolved: true });
    expect(t3.answers()[1]).toMatch(/\n\n1\. blue\n3\. Tuesday\n4\. no\n5\. 12$/);
    expect(t3.answers()[1]).not.toContain('Defer');
    expect(now().status).toBe('done');
    expect(reads.asked).toHaveLength(0);
  });

  it('count more than a button also when they ask something or put the item off, and leave it open then', async () => {
    const { t3, inbox, id, now, answered } = await laptop(ASKED);
    const approves = (note: string) => inbox.post(`/api/cards/${encodeURIComponent(id)}/decide`, { note, clientRequestId: randomUUID(), expectedAskMessageId: now().askMessageId,
      decisions: [{ index: 0, choice: 'override', overrideText: 'red', expectedAsk: FIVE[0], expectedPriorAnsweredAt: now().metadata.answeredDecisions
        ? (now().metadata.answeredDecisions as StoredAnsweredDecisionsState).revisions?.[0] ?? null : null }] });
    expect(await approves('1. which one is cheaper?')).toMatchObject({ status: 200, allResolved: false });
    expect(await approves('1. wait, not yet')).toMatchObject({ status: 200, allResolved: false });
    expect(t3.answers()).toEqual([expect.stringMatching(/\n\n1\. which one is cheaper\?$/), expect.stringMatching(/\n\n1\. wait, not yet$/)]);
    expect(t3.answers().join()).not.toContain('red');
    expect([now().status, answered()]).toEqual(['open', []]);
    // Any other text says nothing against the button.
    expect(await approves('Take your time.\n1. blue')).toMatchObject({ status: 200, allResolved: false });
    expect(t3.answers()[2]).toMatch(/\n1\. Override: red\n\nTake your time\.\n1\. blue$/);
    expect(answered()).toEqual([[1, 'override', 'red']]);
  });
});

describe('A card with one open item', () => {
  const ONE = { kind: 'decision' as const, items: [item('Merge the branch?', 'I leave it open.')] };

  it('closes at once by the word rules, and opens again only when the plan is sure that nothing was settled', async () => {
    const { reads, reply, now, closedBy } = await laptop(ONE);
    expect(await reply('I look at it tonight')).toMatchObject({ status: 200, keptOpen: false });
    expect(now().status).toBe('done');
    reads.says({});
    await soon(() => expect(now().status).toBe('open'));
    // Nothing tells what is meant, so it is as it was without a plan.
    expect(await reply('hm')).toMatchObject({ keptOpen: false });
    reads.says({}, { rest: 'unsure' });
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(now().status).toBe('done');
    expect(closedBy()).toBeUndefined();
  });

  it('closes for a question that comes with an answer, which the word rules would keep open', async () => {
    const { reads, reply, now, closedBy } = await laptop(ONE);
    expect(await reply('what did it cost? fine by me either way')).toMatchObject({ status: 200, keptOpen: true });
    expect(now().status).toBe('open');
    reads.says({ 1: 'fine by me either way' }, { asksBack: true });
    await soon(() => expect(now().status).toBe('done'));
    expect(closedBy()).toBe('what did it cost? fine by me either way');
  });
});

describe('The person goes on while their words are read, or after they closed the card', () => {
  it('lets a press win over the words before it, and never over later ones', async () => {
    const { t3, reads, reply, press, answered, now, closedBy } = await laptop();
    await reply('all of it, I am signed in too', { markDone: false });
    reads.says({ 1: 'all of it', 2: 'all of it', 3: 'I am signed in too' });
    await soon(() => expect(now().status).toBe('done'));
    const refused = { status: 409, error: expect.stringContaining('You wrote “all of it” about item 2') };
    // It waited on a phone since before they wrote, or nobody knows since when.
    expect(await press(1, 'override', 30_000)).toMatchObject(refused);
    expect(await press(1, 'override')).toMatchObject(refused);
    // The agent may have gone on with the words in the meantime.
    const revision = (now().metadata.answeredDecisions as StoredAnsweredDecisionsState).revisions![1];
    expect(await press(1, 'override', 90_000, { expectedPriorAnsweredAt: revision }))
      .toMatchObject({ status: 409, error: expect.stringContaining('You wrote “all of it, I am signed in too” meanwhile') });
    expect(t3.answers()).toHaveLength(1);

    // Pressed right after them, on a page that had not heard of it yet.
    expect(await press(1, 'override', 0)).toMatchObject({ status: 200, allResolved: true });
    expect(answered()).toEqual([[1, 'words', 'all of it'], [2, 'override', 'no'], [3, 'words', 'I am signed in too']]);
    expect(now().status).toBe('done');
    expect(closedBy()).toBeUndefined();
  });

  it('sends no older answer after newer words, whatever a plan made of those', async () => {
    const { inbox, t3, reads, reply, press, now } = await laptop();
    await reply('wait with everything until tomorrow', { markDone: false });
    reads.says({});
    const waited = { waitedMs: 20 * 60_000, markDone: false };
    const refused = (words: string) => ({ status: 409, dispatchFailedBeforeDelivery: true, error: expect.stringContaining(`You wrote “${words}” meanwhile`) });
    expect(await reply('yes, send it', waited)).toMatchObject(refused('wait with everything until tomorrow'));
    expect(await press(1, 'approve', waited.waitedMs)).toMatchObject(refused('wait with everything until tomorrow'));
    // The same for words that were typed in T3.
    inbox.answers.look(now(), [{ messageId: 'typed', text: 'no, keep it', at: new Date().toISOString() }]);
    expect(await reply('yes, send it', waited)).toMatchObject(refused('no, keep it'));
    expect(t3.answers()).toHaveLength(1);
    expect(await reply('yes, send it now', { markDone: false, waitedMs: 0 })).toMatchObject({ status: 200 });
  });

  it('takes an answer from a page whose clock stood wrong', async () => {
    const { t3, press, reply } = await laptop();
    expect(await press(1, 'override', Number.MAX_SAFE_INTEGER)).toMatchObject({ status: 200 });
    expect(await reply('accept on all', { waitedMs: Number.MAX_SAFE_INTEGER, markDone: false })).toMatchObject({ status: 200 });
    expect(t3.answers()).toHaveLength(2);
  });

  it('sends what waited together in its order, and older words not after a newer press', async () => {
    const { t3, reply, press } = await laptop();
    const ago = (seconds: number) => 20 * 60_000 - seconds * 1000;
    expect(await reply('accept on all', { waitedMs: ago(0), markDone: false })).toMatchObject({ status: 200 });
    expect(await reply('and take Friday', { waitedMs: ago(2), markDone: false })).toMatchObject({ status: 200 });
    expect(await press(1, 'override', ago(4))).toMatchObject({ status: 200 });
    expect(await press(2, 'override', 0)).toMatchObject({ status: 200 });
    // One press says nothing of the item of another. Written words may.
    expect(await reply('do not sign in there', { waitedMs: ago(6), markDone: false })).toMatchObject({ status: 409 });
    expect(t3.answers()).toHaveLength(4);
  });

  it('takes a second message on a card that the first one closed, and opens it for a question back', async () => {
    const { inbox, t3, reads, reply, answered, now, shown } = await laptop();
    await reply('all of it, I am signed in too', { markDone: false });
    reads.says({ 1: 'all of it', 2: 'all of it', 3: 'I am signed in too' });
    await soon(() => expect(now().status).toBe('done'));
    expect(await reply('thanks')).toMatchObject({ status: 200, keptOpen: false });
    expect(now().status).toBe('done');
    reads.says({}, { rest: 'unsure' });
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(now().status).toBe('done');

    expect(await reply('wait, what does B cost?')).toMatchObject({ status: 200, keptOpen: false });
    expect(reads.asked.at(-1)!.question.items.map(({ settledBy }) => settledBy)).toEqual(['all of it', 'all of it', 'I am signed in too']);
    // The page keeps the card while they are read.
    expect((await shown()).reading?.since).toBeTruthy();
    reads.says({}, { again: [1] });
    await soon(() => expect(now().status).toBe('open'));
    expect(await shown()).not.toHaveProperty('reading');
    expect(answered().map(([number]) => number)).toEqual([2, 3]);
    // What the first message had settled stays open for the reader of T3 too.
    const words = t3.answerIds().map((messageId, index) => ({ messageId, text: t3.answers()[index], at: at(3 + index) }));
    expect(inbox.answers.look(now(), words)).toMatchObject({ closed: null, answered: { items: { 1: {}, 2: {} } } });
    expect(t3.answers()).toHaveLength(3);
  });

  it('opens a card that words have just closed when an item goes on Hold', async () => {
    const { inbox, t3, reads, reply, press, answered, now, shown, closedBy } = await laptop();
    await reply('all of it, I am signed in too', { markDone: false });
    reads.says({ 1: 'all of it', 2: 'all of it', 3: 'I am signed in too' });
    await soon(() => expect(now().status).toBe('done'));
    // The page had not heard of it yet.
    expect(await press(1, 'hold', 0)).toMatchObject({ status: 200, allResolved: false });
    expect(await shown()).toMatchObject({ status: 'open', resolutionNote: null });
    expect(closedBy()).toBeUndefined();
    expect(answered()).toEqual([[1, 'words', 'all of it'], [3, 'words', 'I am signed in too']]);
    expect(t3.answers()).toHaveLength(2);
    // The same words settle it no more for the reader of T3, which may date them later.
    const look = inbox.answers.look(now(), [{ messageId: t3.answerIds()[0], text: t3.answers()[0], at: new Date().toISOString() }]);
    expect(look.closed).toBeNull();
    expect(Object.keys(look.answered!.items)).toEqual(['0', '2']);
    // It counts as soon as they say more.
    await reply('fine, send it', { markDone: false });
    reads.says({ 2: 'send it' });
    await soon(() => expect(now().status).toBe('done'));
  });

  it('keeps an item on Hold that was pressed while the words before it were read', async () => {
    const { reads, reply, press, answered, now } = await laptop();
    await reply('all of it, I am signed in too', { markDone: false });
    expect(await press(1, 'hold', 0)).toMatchObject({ status: 200 });
    reads.says({ 1: 'all of it', 2: 'all of it', 3: 'I am signed in too' });
    await soon(() => expect(answered()).toEqual([[1, 'words', 'all of it'], [3, 'words', 'I am signed in too']]));
    expect(now().status).toBe('open');
  });
});

describe('A card of a linked computer', () => {
  const ASKS = ['The contract is ready.', '', 'NEEDS YOU', 'Needs operator: 1. Accept A, B and C 2. Send it to Dana Reyes? 3. Sign in to the shop once',
    'Default: 1. none 2. I keep it 3. none'].join('\n');
  async function studio(asks = ASKS, count = 3) {
    const t3 = await fakeT3('studio', '', asks);
    const reads = plan();
    const inbox = await startInbox(t3, { readAnswer: reads.readAnswer });
    const card = await vi.waitFor(() => {
      const found = inbox.store.getCardByAsk('@studio/thread-1', t3.askId);
      expect(found?.items).toHaveLength(count);
      return found!;
    }, { timeout: 5000 });
    return { t3, inbox, reads, ...about(inbox, card.id) };
  }

  it('folds what the words settle, closes with the last of it on the link too, and Undo brings both back', async () => {
    const { t3, inbox, reads, reply, now, answered, closedBy, undo } = await studio();
    await inbox.shows('Accept A, B and C');
    expect(await reply('accept on all', { markDone: false })).toMatchObject({ status: 200, keptOpen: true });
    expect(t3.answers()).toEqual([expect.stringMatching(/accept on all$/)]);
    reads.says({ 1: 'accept on all' });
    await soon(() => expect(answered()).toEqual([[1, 'words', 'accept on all']]));
    await inbox.shows('Send it to Dana Reyes?');

    await reply('send it, and I am signed in', { markDone: false });
    reads.says({ 2: 'send it', 3: 'I am signed in' });
    await soon(() => expect(now().status).toBe('done'));
    expect(closedBy()).toBe('send it, and I am signed in');
    await inbox.shows();
    t3.agent('Thank you, I go on with that.');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(now().status).toBe('done');
    expect(closedBy()).toBe('send it, and I am signed in');

    expect((await undo()).json()).toMatchObject({ restoredCount: 1 });
    await inbox.shows('Send it to Dana Reyes?');
    expect(answered()).toEqual([[1, 'words', 'accept on all']]);
  });

  const numbered = (asks: string[]) => ['Here is where it stands.', '', 'NEEDS YOU', `Needs operator: ${asks.map((ask, index) => `${index + 1}. ${ask}`).join(' ')}`,
    `Default: ${asks.map((_, index) => `${index + 1}. none`).join(' ')}`].join('\n');

  it('closes it for lines with the numbers of the items, on the link too, while the message waits there', async () => {
    const { t3, inbox, reads, reply, now, answered } = await studio(numbered(FIVE), 5);
    await inbox.shows(FIVE[0]);
    expect(await reply(LINES.filter((line) => !line.startsWith('4')).join('\n'))).toMatchObject({ status: 200, keptOpen: true });
    await soon(() => expect(answered().map(([number]) => number)).toEqual([1, 2, 3, 5]));
    await inbox.shows(FIVE[3]);
    expect(now().status).toBe('open');
    expect(await reply('4. no')).toMatchObject({ status: 200 });
    await soon(() => expect(now().status).toBe('done'));
    await inbox.shows();
    expect(t3.answers()).toHaveLength(2);
    expect(reads.asked).toHaveLength(0);
  });

  it('closes it for such lines that were typed beside Defer', async () => {
    const TASKS = ['Call the bank about the new card', 'Sign the lease of the hall', 'Pay the deposit for the band'];
    const { t3, inbox, defersAndTypes, now } = await studio(numbered(TASKS), 3);
    await inbox.shows(TASKS[0]);
    expect(await defersAndTypes(MOVED.join('\n'))).toMatchObject({ status: 200, allResolved: true });
    expect(now().status).toBe('done');
    await inbox.shows();
    expect(t3.answers()).toEqual([expect.stringMatching(/1\. Move to Tuesday next week\.\n2\. Move to Tuesday next week\.\n3\. Move to 31 Dec\.$/)]);
    expect(t3.answers()[0]).not.toContain('Defer');
  });

  it('opens it again, on the link too, for a question back after the words that closed it', async () => {
    const { t3, inbox, reads, reply, now, answered } = await studio();
    await reply('all of it, I am signed in too', { markDone: false });
    reads.says({ 1: 'all of it', 2: 'all of it', 3: 'I am signed in too' });
    await soon(() => expect(now().status).toBe('done'));
    await inbox.shows();
    await reply('wait, what does B cost?');
    reads.says({}, { again: [1] });
    await soon(() => expect(now().status).toBe('open'));
    await inbox.shows('Accept A, B and C');
    expect(answered().map(([number]) => number)).toEqual([2, 3]);
    // T3 shows both messages by now, and neither answers it.
    t3.agent('One moment.');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(now().status).toBe('open');
    expect(await reply('fine, accept on all')).toMatchObject({ status: 200 });
    reads.says({ 1: 'accept on all' });
    await soon(() => expect(now().status).toBe('done'));
    await inbox.shows();
  });

  it('opens it again, on the link too, when an item goes on Hold', async () => {
    const { t3, inbox, reads, reply, press, now, answered } = await studio();
    await reply('all of it, I am signed in too', { markDone: false });
    reads.says({ 1: 'all of it', 2: 'all of it', 3: 'I am signed in too' });
    await soon(() => expect(now().status).toBe('done'));
    await inbox.shows();
    expect(await press(1, 'hold', 0)).toMatchObject({ status: 200 });
    await inbox.shows('Send it to Dana Reyes?');
    expect(answered().map(([number]) => number)).toEqual([1, 3]);
    t3.agent('One moment.');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(now().status).toBe('open');
  });

  it('opens one with a single item again when the plan is sure that nothing was settled', async () => {
    const { t3, inbox, reads, reply, now } = await studio('Done.\n\nNEEDS YOU\nNeeds operator: Merge the branch?\nDefault: I leave it open', 1);
    await inbox.shows('Merge the branch?');
    expect(await reply('I look at it tonight')).toMatchObject({ status: 200, keptOpen: false });
    expect(now().status).toBe('done');
    await inbox.shows();
    reads.says({});
    await soon(() => expect(now().status).toBe('open'));
    await inbox.shows('Merge the branch?');
    t3.agent('Fine.');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(now().status).toBe('open');
  });

  it('reads an answer that T3 had when the connection broke', async () => {
    const { t3, inbox, reads, reply, answered } = await studio();
    const again = { markDone: false, clientRequestId: randomUUID() };
    t3.state.next = 'answer lost';
    expect(await reply('accept on all', again)).toMatchObject({ status: 503, mayHaveArrived: true });
    await inbox.online();
    expect(await reply('accept on all', again)).toMatchObject({ status: 200 });
    expect(t3.answers()).toHaveLength(1);
    reads.says({ 1: 'accept on all' });
    await soon(() => expect(answered()).toEqual([[1, 'words', 'accept on all']]));
  });

  it('sends no answer that waited after newer words', async () => {
    const { t3, reply, press } = await studio();
    await reply('wait with everything until tomorrow', { markDone: false });
    const refused = { status: 409, dispatchFailedBeforeDelivery: true, error: expect.stringContaining('You wrote “wait with everything until tomorrow” meanwhile') };
    expect(await reply('yes, send it', { waitedMs: 20 * 60_000, markDone: false })).toMatchObject(refused);
    expect(await press(1, 'override', 20 * 60_000)).toMatchObject(refused);
    expect(t3.answers()).toHaveLength(1);
  });
});
