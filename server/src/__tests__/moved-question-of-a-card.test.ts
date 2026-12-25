import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../db.js';
import { personToday } from '../person-time.js';
import { RequestStore } from '../requests/store.js';
import { moreWords } from '../requests/words.js';
import { askOfReply } from '../t3-host/reply-ids.js';
import type { InboxCard, TrackerItem } from '../types.js';
import { askCard, plan } from './fixtures/answers.js';
import { at, cleanUp, fakeT3, folder, later, NEEDS, pair, startInbox } from './fixtures/one-thread.js';

/*
 * What the agent of a card asks stands in that card. Once the person has moved all of it to a later day it stands under that
 * day by itself, and what they write on the card is another order for the same agent.
 */

// All of it was written in the last hour. A plan reads no older words.
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(at(60)) }); });
afterEach(async () => {
  await cleanUp();
  vi.useRealTimers();
});

const DAY = personToday(new Date(Date.parse(at(60)) + 5 * 86_400_000));
const PATIENT = { timeout: 5000 };

/** A review whose agent asks something, in the T3 of this computer or of another one. A plan reads the answers when the test says so. */
async function review({ own = false, text = NEEDS('Pick a colour') } = {}) {
  const t3 = await fakeT3('studio', '', text);
  const dbPath = path.join(folder(), 'inbox.sqlite');
  pair(t3, dbPath, { history: own, rule: at(0) });
  const store = new Store(dbPath);
  store.setMeta('answers_read_since', at(0));
  store.upsertCard(askCard({ fingerprint: 'review-1', kind: 'linked_item', title: 'Review the header', summary: 'Review the header', body: '', items: [], threadId: null,
    threadTitle: null, sourceRef: 'github:1', channel: 'GitHub', askMessageId: null, askCreatedAt: at(0) }));
  const { id } = store.getCardByFingerprint('review-1')!;
  new RequestStore(store).keep({ cardIds: [id], press: 'press', words: 'Look at it.', text: '', environmentId: 'studio', machine: 'Studio', projectId: 'project-1', project: 'website',
    plan: null, worktree: false, threadId: 'thread-1', messageId: 'first', told: [], askedAt: at(0), startedAt: at(0), run: null, runId: null, runAt: null });
  store.close();
  const reads = plan();
  const inbox = await startInbox(t3, { dbPath, own, reads: !own, readAnswer: reads.readAnswer });
  /** The open cards as a page gets them, the review first. */
  const open = async () => ((await inbox.app.inject('/api/snapshot')).json().cards as InboxCard[]).filter(({ status }) => status === 'open')
    .sort((a, b) => Number(b.id === id) - Number(a.id === id));
  await vi.waitFor(async () => expect((await open())[0].request?.ask).toBeTruthy(), PATIENT);
  const ask = (await open())[0].request!.ask!;
  /** The person writes on the card. It goes to what the agent asks there, or else to the card. */
  const write = async (message: string) => {
    const [card] = await open();
    const { id: to, askMessageId } = card.request?.ask ?? card;
    return inbox.post(`/api/cards/${encodeURIComponent(to)}/reply`, { message, clientRequestId: randomUUID(), expectedAskMessageId: askMessageId });
  };
  /** The person moves items of the question to that day, by words that the plan reads. */
  const move = async (...numbers: number[]) => {
    const words = 'Ask me that again in five days.';
    expect(await write(words)).toMatchObject({ status: 200 });
    await vi.waitFor(() => expect(reads.asked).toHaveLength(1), PATIENT);
    reads.says({}, { moved: Object.fromEntries(numbers.map((number) => [number, { words, day: DAY }])) });
    await vi.waitFor(() => expect(inbox.store.getCardById(ask.id)?.items[numbers[0] - 1].needed).toMatchObject({ day: DAY, saidBy: 'person' }), PATIENT);
  };
  return { t3, inbox, reads, ask, id, open, write, move };
}

describe.each([['another computer', false], ['this computer', true]])('A question on a card, from an agent on %s', (_, own) => {
  it('stands under the later day that the person gave it, and more words on the card are another order', async () => {
    const { t3, inbox, reads, ask, id, open, write, move } = await review({ own });
    await move(1);
    const [card, alone] = await open();
    expect([card.id, card.request?.ask, card.request?.state, alone.id, alone.items[0].needed?.day]).toEqual([id, undefined, 'answered', ask.id, DAY]);
    expect(await write('Close the old one too.')).toMatchObject({ status: 200, keptOpen: true });
    expect(t3.answers()).toEqual(['Ask me that again in five days.', 'Close the old one too.']);
    expect(t3.answerIds().map((one) => askOfReply(one, [t3.askId]))).toEqual([t3.askId, undefined]);
    t3.agent('Closed it.\n\nDONE');
    await later();
    await later();
    // Nobody read those words for the question, and it still waits for its day.
    expect(reads.asked).toHaveLength(1);
    expect(inbox.store.getCardById(ask.id)).toMatchObject({ status: 'open', items: [{ needed: { day: DAY } }] });
    expect((await open()).map((one) => [one.id, one.request?.ask])).toEqual([[id, undefined], [ask.id, undefined]]);
  });

  it('is back in the card once the person takes that day off it', async () => {
    const { inbox, ask, id, open, move } = await review({ own });
    await move(1);
    const { day, messageId } = inbox.store.getCardById(ask.id)!.items[0].needed!;
    expect(await inbox.post(`/api/cards/${encodeURIComponent(ask.id)}/undo-move`, { index: 0, day, messageId })).toMatchObject({ status: 200 });
    expect((await open()).map((one) => [one.id, one.request?.ask?.id])).toEqual([[id, ask.id]]);
  });

  it('stays in the card as long as one of its items waits now', async () => {
    const { ask, id, open, write, move } = await review({ own, text: NEEDS('1. Pick a colour 2. Pick a size') });
    await move(2);
    const all = await open();
    expect(all.map((one) => [one.id, one.request?.ask?.id])).toEqual([[id, ask.id]]);
    expect(all[0].request!.ask!.items.map(({ needed }) => needed?.day)).toEqual([undefined, DAY]);
    expect(await write('Blue.')).toMatchObject({ status: 200 });
  });

  it('is never answered by the title of a task that an agent got from another card', async () => {
    const { t3, inbox, reads, ask, open } = await review({ own });
    const task = { issueKey: 'NOR-7', title: 'Yes to all defaults', stateName: 'Todo', source: 'linear' } as TrackerItem;
    // Another inbox sent it to the same thread, so here it counts as written in T3.
    t3.person(moreWords('Look at this one too.', (await open())[0], [task]));
    await vi.waitFor(() => expect(reads.asked).toHaveLength(1), PATIENT);
    expect(reads.asked[0].question.words).toBe('Look at this one too.');
    reads.says({});
    await later();
    expect(inbox.store.getCardById(ask.id)?.status).toBe('open');
  });
});
