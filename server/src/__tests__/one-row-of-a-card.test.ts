import { randomUUID } from 'node:crypto';
import type { StoredAnsweredDecisionsState } from '@dusk/shared/decisions';
import { askAnswered, namedReply } from '@dusk/shared/reply-context';
import { openPlacesOf, rowsOfCard } from '@dusk/shared/when-needed';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { askQuestion } from '../asks/question.js';
import { extractDecisionProgress } from '../services/decisions.js';
import { SyncEngine } from '../sync.js';
import type { InboxCard, NeedsOperatorItem } from '../types.js';
import { askCard, dayIn, item, plan } from './fixtures/answers.js';
import { at, cleanUp, fakeT3, startInbox } from './fixtures/one-thread.js';

afterEach(cleanUp);

const on = (ask: string, day: string, defaultAction = '') =>
  ({ ...item(ask, defaultAction), needed: { day, at: null, is: 'by', quote: day, messageId: 'm', saidBy: 'agent' } }) as unknown as NeedsOperatorItem;
const [COLOUR, SIZE, PRINT, POST] = ['Which colour should the poster have?', 'Which size should the poster have?', 'Shall I print the poster?', 'Shall I post the poster?'];

/** A card with two questions for now, one for the day after tomorrow and one for a later day, or with one for now and one for later. */
async function poster(which: 'four' | 'two' | NeedsOperatorItem[] = 'four', readable = true) {
  const t3 = await fakeT3('laptop', COLOUR);
  const reads = plan();
  // The history here holds no thread, and a read of it would take the card for one of a thread that is gone.
  vi.spyOn(SyncEngine.prototype, 'weighAgain').mockReturnValue();
  const inbox = await startInbox(t3, { own: true, ...(readable && { readAnswer: reads.readAnswer }) });
  const print = on(PRINT, dayIn(2), 'I print it.');
  const items = (typeof which !== 'string' ? which : which === 'two' ? [item(COLOUR), print] : [item(COLOUR), item(SIZE), print, on(POST, dayIn(5))]) as NeedsOperatorItem[];
  const { card: { id } } = inbox.store.upsertCard(askCard({ kind: 'decision', askMessageId: t3.askId, askCreatedAt: at(2), items }));
  const url = `/api/cards/${encodeURIComponent(id)}`;
  const now = () => inbox.store.getCardById(id)!;
  const state = () => (now().metadata.answeredDecisions as StoredAnsweredDecisionsState | undefined);
  const answered = () => Object.keys(state()?.items ?? {}).map(Number);
  const sends = (path: string, body: object) => inbox.post(`${url}/${path}`, { clientRequestId: randomUUID(), expectedAskMessageId: now().askMessageId, ...body });
  const close = async (questions: number[], more: object = {}) => {
    const { statusCode, ...res } = await inbox.app.inject({ method: 'POST', url: `${url}/close-questions`, payload: {
      questions: questions.map((index) => ({ index, revision: state()?.revisions?.[index] ?? null })), expectedAskMessageId: now().askMessageId, ...more } });
    return { status: statusCode, body: res.json() };
  };
  return { t3, reads, inbox, id, now, state, answered, sends, close };
}
const soon = (check: () => void) => vi.waitFor(check, { timeout: 3000 });

describe('words that were typed on one row of a card', () => {
  it('name its question to the agent, and are read for its questions alone', async () => {
    const { t3, reads, now, answered, sends } = await poster();
    expect(await sends('reply', { message: 'Yes, go ahead', questions: [2], markDone: false })).toMatchObject({ status: 200, keptOpen: true });
    expect(t3.answers()).toHaveLength(1);
    expect(t3.answers()[0]).toContain(PRINT);
    expect(t3.answers()[0]).not.toContain(COLOUR);
    const { items } = reads.asked[0].question;
    expect(items.map(({ ask }) => ask)).toEqual([PRINT]);
    // A plan that answers for another question all the same settles nothing there.
    reads.says({ [items[0].number]: 'Yes, go ahead' });
    await soon(() => expect(answered()).toEqual([2]));
    expect(now().status).toBe('open');
  });

  it('can move a question of the row that was answered before, and none of another row', async () => {
    const { reads, answered, sends } = await poster();
    const press = { index: 0, choice: 'override', overrideText: 'Red', expectedAsk: COLOUR };
    expect(await sends('decide', { decisions: [press], questions: [0, 1], waitedMs: 0 })).toMatchObject({ status: 200 });
    expect(answered()).toEqual([0]);
    await sends('reply', { message: 'Move the colour to next Tuesday', questions: [0, 1], markDone: false });
    expect(reads.asked.at(-1)!.question.items.map(({ ask }) => ask)).toEqual([COLOUR, SIZE]);
  });

  it('are about all open questions of a row that has several', async () => {
    const { reads, answered, sends } = await poster();
    await sends('reply', { message: 'Red and large', questions: [0, 1], markDone: false });
    expect(reads.asked[0].question.items.map(({ ask }) => ask)).toEqual([COLOUR, SIZE]);
    reads.says({ 1: 'Red', 2: 'large' });
    await soon(() => expect(answered()).toEqual([0, 1]));
  });

  it('go along with a press on that row, and settle nothing on another one', async () => {
    const { reads, now, answered, sends } = await poster();
    const press = { index: 0, choice: 'override', overrideText: 'Red', expectedAsk: COLOUR };
    expect(await sends('decide', { decisions: [press], note: 'Large, and yes to the rest', questions: [0, 1], waitedMs: 0 })).toMatchObject({ status: 200 });
    expect(reads.asked[0].question.items.map(({ ask }) => ask)).not.toContain(PRINT);
    expect(reads.asked[0].question.items.map(({ ask }) => ask)).toContain(SIZE);
    expect([answered(), now().status]).toEqual([[0], 'open']);
  });
});

describe('Close on one row of a card', () => {
  it('closes its questions without a word to the agent, and Undo opens them again', async () => {
    const { t3, now, state, answered, close } = await poster();
    const rows = () => rowsOfCard(now() as InboxCard).map(({ part }) => part?.shows);
    expect(rows()).toEqual([[0, 1], [2], [3]]);
    expect((await close([2])).status).toBe(200);
    expect([answered(), now().status, t3.answers()]).toEqual([[2], 'open', []]);
    expect(rows()).toEqual([[0, 1, 2], [3]]);
    expect((await close([2], { undo: true })).status).toBe(200);
    expect([answered(), Object.keys(state()!.revisions ?? {})]).toEqual([[], ['2']]);
    expect(rows()).toEqual([[0, 1], [2], [3]]);
  });

  it('gives a question back what stood on it before', async () => {
    const { inbox, id, now, state, close } = await poster();
    const held = '2026-12-01T10:00:00.000Z';
    inbox.store.updateCardMetadata(id, { ...now().metadata, answeredDecisions: { askMessageId: now().askMessageId, items: {}, revisions: { 1: held }, held: { 1: held } } });
    await close([1]);
    expect(state()!.held).toEqual({});
    await close([1], { undo: true });
    expect(Object.keys(state()!.held!)).toEqual(['1']);
  });

  it('waits for an answer to the same question that is on its way, and for no other', async () => {
    const { answered, sends, close } = await poster();
    const press = { index: 0, choice: 'override', overrideText: 'Red', expectedAsk: COLOUR };
    const [sent, same, other] = await Promise.all([sends('decide', { decisions: [press], questions: [0, 1], waitedMs: 0 }), close([0]), close([3])]);
    expect([sent.status, same.status, other.status]).toEqual([200, 409, 200]);
    expect(same.body.error).toContain('on its way');
    expect(answered()).toEqual([0, 3]);
  });

  it('lets the answer that is on its way close the card, once all else on it was closed meanwhile', async () => {
    const { inbox, now, sends, close } = await poster();
    const press = { index: 0, choice: 'override', overrideText: 'Red', expectedAsk: COLOUR };
    const { localReply } = inbox.environments;
    let others = 0;
    vi.spyOn(inbox.environments, 'localReply').mockImplementation(async (...reply) => {
      others = (await close([1, 2, 3])).status;
      return localReply(...reply);
    });
    const sent = await sends('decide', { decisions: [press], questions: [0, 1], waitedMs: 0 });
    expect([sent.status, others, now().status]).toEqual([200, 200, 'done']);
    // The next reading of the thread does not take the ask for one that is still open.
    expect(inbox.store.everyReplyLeftOpen(now().threadId!, now().askMessageId!)).toBe(false);
  });

  it('refuses what is no longer as the page showed it, and what would leave nothing open', async () => {
    const { answered, close } = await poster();
    expect((await close([2], { expectedAskMessageId: 'another' })).status).toBe(409);
    expect((await close([2], { undo: true })).status).toBe(409);
    expect((await close([9])).status).toBe(409);
    expect((await close([0, 1, 2, 3])).status).toBe(409);
    expect((await close([2], { questions: [{ index: 2, revision: '2026-12-01T10:00:00.000Z' }] })).status).toBe(409);
    expect((await close([], {})).status).toBe(400);
    expect(answered()).toEqual([]);
    expect((await close([2])).status).toBe(200);
    // It is closed already.
    expect((await close([2])).status).toBe(409);
  });
});

const PLANS: [string, boolean][] = [['with a plan', true], ['without a plan', false]];
const yes = (index: number, expectedAsk: string) => ({ index, choice: 'override', overrideText: 'Yes, print it', expectedAsk });

describe('more words on a row that is dealt with', () => {
  it.each(PLANS)('leave the card open for the question of another row after an answer, %s', async (_, readable) => {
    const { now, answered, sends } = await poster('two', readable);
    expect(await sends('decide', { decisions: [yes(1, PRINT)], questions: [1], waitedMs: 0 })).toMatchObject({ status: 200 });
    expect(await sends('reply', { message: 'Use the matte paper for it', questions: [1] })).toMatchObject({ status: 200 });
    expect([answered(), now().status]).toEqual([[1], 'open']);
  });

  it('leave it open when the words before them were read as the answer', async () => {
    const { reads, now, answered, sends } = await poster('two');
    await sends('reply', { message: 'Yes, print it', questions: [1] });
    reads.says({ [reads.asked[0].question.items[0].number]: 'Yes, print it' });
    await soon(() => expect(answered()).toEqual([1]));
    await sends('reply', { message: 'Use the matte paper for it', questions: [1] });
    expect(now().status).toBe('open');
  });

  it.each(['Thanks, great', 'In matte', 'Use the matte paper for it'])('leave it open when the row was closed in another window: "%s"', async (message) => {
    const { now, sends, close } = await poster('two');
    expect((await close([1])).status).toBe(200);
    await sends('reply', { message, questions: [1] });
    expect(now().status).toBe('open');
  });

  it('leave it open for two more rows', async () => {
    const { now, sends, answered } = await poster();
    await sends('decide', { decisions: [yes(0, COLOUR), yes(1, SIZE)], questions: [0, 1], waitedMs: 0 });
    await sends('reply', { message: 'And make it glossy', questions: [0, 1] });
    expect([answered(), now().status]).toEqual([[0, 1], 'open']);
  });
});

describe('a list with numbers on a row that shows none', () => {
  /** The plan is done with the words. */
  const settled = async (reads: ReturnType<typeof plan>) => {
    if (reads.asked.length > 0) reads.says({});
    await new Promise((done) => setTimeout(done, 300));
  };

  it.each(PLANS)('answers no question of another row, %s', async (_, readable) => {
    const { reads, now, answered, sends } = await poster('four', readable);
    await sends('reply', { message: '1. Monday\n2. no', questions: [2] });
    await settled(reads);
    expect(answered().filter((index) => index !== 2)).toEqual([]);
    expect(now().status).toBe('open');
  });

  it('answers none as a note beside a press', async () => {
    const { reads, answered, sends } = await poster();
    await sends('decide', { decisions: [yes(2, PRINT)], note: '1. Monday\n2. no', questions: [2], waitedMs: 0 });
    await settled(reads);
    expect(answered()).toEqual([2]);
  });

  it('moves none', async () => {
    const { reads, state, sends } = await poster();
    await sends('decide', { decisions: [yes(2, PRINT)], note: '1. Move to 31 Dec.', questions: [2], waitedMs: 0 });
    await settled(reads);
    expect(state()?.moved ?? {}).toEqual({});
  });
});

describe('a question that was closed on its row', () => {
  it('stays closed when the same ask is filed again, and Undo opens it', async () => {
    const { inbox, t3, now, answered, close, state } = await poster();
    await close([2]);
    inbox.store.upsertCard(askCard({ kind: 'decision', askMessageId: t3.askId, askCreatedAt: at(2), items: structuredClone(now().items) }));
    expect(answered()).toEqual([2]);
    expect(state()!.items[2].closed).toBeDefined();
    expect((await close([2], { undo: true })).status).toBe(200);
    expect(answered()).toEqual([]);
  });

  it('is no answer in what the agent gets with the last one', async () => {
    const { t3, now, sends, close } = await poster('two');
    await close([1]);
    expect(await sends('decide', { decisions: [{ ...yes(0, COLOUR), overrideText: 'Red' }], waitedMs: 0 })).toMatchObject({ status: 200 });
    expect(now().status).toBe('done');
    expect(t3.answers().join()).not.toContain('Closed without');
  });

  it.each(['Move the print to next Friday', 'Red and large, and move the print to Friday'])('is no answer in what the plan reads with "%s"', async (message) => {
    const { reads, sends, close } = await poster();
    await close([2]);
    await sends('reply', { message });
    expect(reads.asked).not.toEqual([]);
    expect(JSON.stringify(reads.asked.at(-1)!.question)).not.toContain('Closed without');
  });

  it('is closed and not answered when the plan reads the ask again', async () => {
    const { now, close } = await poster();
    await close([2]);
    const thread = [{ id: 'm1', by: 'agent', at: at(2), text: `NEEDS YOU\n1. ${COLOUR}\n2. ${SIZE}\n3. ${PRINT}\n4. ${POST}` }];
    const { prompt } = askQuestion(thread as never, 'm1', now().items, { answers: extractDecisionProgress(now()).items } as never)!;
    const guesses = prompt.slice(prompt.lastIndexOf('"guesses"'));
    expect(guesses).not.toContain('"answered"');
    expect(guesses).toMatch(/"closed":\s*true/);
  });
});

describe('a press on a word that the agent asks for', () => {
  const FIX = 'Say "fix it" to have the repair built.';
  const GO = 'Say "check it" to have the new page tested.';
  const RECOMMENDED = 'Approve the recommendation or override it.';
  const quoted = (index: number, expectedAsk: string, overrideText: string, more: object = {}) => ({ index, choice: 'override', quoted: true, overrideText, expectedAsk, ...more });
  const rowsNow = (card: InboxCard) => rowsOfCard(card, Date.now(), 'Asia/Karachi').map(({ part }) => part?.shows ?? 'all');

  it.each(PLANS)('answers its own question on either row, and closes the card with the last one, %s', async (_, readable) => {
    for (const [first, second] of [[0, 1], [1, 0]]) {
      const asks = [FIX, GO];
      const { t3, now, answered, sends } = await poster([item(FIX), on(GO, dayIn(2))] as NeedsOperatorItem[], readable);
      const says = ['fix it', 'check it'];
      expect(rowsNow(now())).toEqual([[0], [1]]);
      expect(await sends('decide', { decisions: [quoted(first, asks[first], says[first])], questions: [first], waitedMs: 0 })).toMatchObject({ status: 200 });
      expect([answered(), now().status]).toEqual([[first], 'open']);
      expect(t3.answers().at(-1)).toContain(says[first]);
      expect(t3.answers().at(-1)).not.toContain(says[second]);
      // The other one still has its place, its number and its word.
      expect(openPlacesOf(now())).toEqual([second]);
      expect(await sends('decide', { decisions: [quoted(second, asks[second], says[second])], questions: [second], waitedMs: 0 })).toMatchObject({ status: 200 });
      expect(t3.answers().at(-1)).toContain(says[second]);
      expect(now().status).toBe('done');
    }
  });

  it('counts for its own question with a list beside it, and is a yes to what the agent recommends', async () => {
    const { now, answered, sends } = await poster([item(FIX), on(RECOMMENDED, dayIn(2), 'Keep it as it is until you decide.'), item(COLOUR)] as NeedsOperatorItem[]);
    const press = quoted(1, RECOMMENDED, 'Yes, as you recommend.', { confirmed: true });
    expect(await sends('decide', { decisions: [press], note: '1. Monday\n3. Red', questions: [1], waitedMs: 0 })).toMatchObject({ status: 200 });
    expect([answered(), now().status, openPlacesOf(now())]).toEqual([[1], 'open', [0, 2]]);
    // Both that are left are for today, with the numbers that they had.
    await sends('reply', { message: '3. Red' });
    await soon(() => expect([answered(), now().status]).toEqual([[1, 2], 'open']));
  });
});

describe('the line above words from one row', () => {
  const lineOf = (message: string) => namedReply(message)!;

  it('names a question of that row with when it was asked, and neither the card nor another row', async () => {
    const { t3, inbox, id, now, sends } = await poster();
    const { askMessageId, metadata } = now();
    // A plan has read the card and called it by something else.
    inbox.store.updateCardMetadata(id, { ...metadata, askReading: { id: 'one', askMessageId, at: at(2), by: 'Plan', title: 'Everything for the fair', items: {}, more: [] } });
    for (const [questions, asked] of [[[2], PRINT], [[3], POST], [[0, 1], COLOUR]] as const) {
      expect(await sends('reply', { message: 'Ask Dana first', questions, timeZone: 'Asia/Karachi' })).toMatchObject({ status: 200 });
      const line = lineOf(t3.answers().at(-1)!);
      expect([line.question, line.words]).toEqual([asked, 'Ask Dana first']);
      expect(line.from).toMatch(/^\d+ \w+, \d\d:\d\d PKT$/);
      if (questions.length === 1) expect(line.about).toBeNull();
      // The page writes the same from the row that it shows.
      const row = rowsOfCard(inbox.store.getCardById(id)!, Date.now(), 'Asia/Karachi').find(({ part }) => part!.shows.includes(questions[0]))!;
      expect(askAnswered(row, questions).summary).toBe(line.question);
    }
  });

  it('names the open question of a row whose first one is answered', async () => {
    const { t3, sends } = await poster();
    await sends('decide', { decisions: [yes(0, COLOUR)], questions: [0, 1], waitedMs: 0 });
    await sends('reply', { message: 'Ask Dana first', questions: [0, 1] });
    expect(lineOf(t3.answers().at(-1)!).question).toBe(SIZE);
  });
});
