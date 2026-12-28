import { randomUUID } from 'node:crypto';
import type { StoredAnsweredDecisionsState } from '@dusk/shared/decisions';
import { rowsOfCard } from '@dusk/shared/when-needed';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SyncEngine } from '../sync.js';
import type { InboxCard, NeedsOperatorItem } from '../types.js';
import { askCard, dayIn, item, plan } from './fixtures/answers.js';
import { at, cleanUp, fakeT3, startInbox } from './fixtures/one-thread.js';

afterEach(cleanUp);

const on = (ask: string, day: string, defaultAction = '') =>
  ({ ...item(ask, defaultAction), needed: { day, at: null, is: 'by', quote: day, messageId: 'm', saidBy: 'agent' } }) as unknown as NeedsOperatorItem;
const [COLOUR, SIZE, PRINT, POST] = ['Which colour should the poster have?', 'Which size should the poster have?', 'Shall I print the poster?', 'Shall I post the poster?'];

/** A card with two questions for now, one for the day after tomorrow and one for a later day. */
async function poster() {
  const t3 = await fakeT3('laptop', COLOUR);
  const reads = plan();
  // The history here holds no thread, and a read of it would take the card for one of a thread that is gone.
  vi.spyOn(SyncEngine.prototype, 'weighAgain').mockReturnValue();
  const inbox = await startInbox(t3, { own: true, readAnswer: reads.readAnswer });
  const items = [item(COLOUR), item(SIZE), on(PRINT, dayIn(2), 'I print it.'), on(POST, dayIn(5))] as NeedsOperatorItem[];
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
