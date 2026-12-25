import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../db.js';
import { extractDecisionProgress } from '../services/decisions.js';
import { at, cleanUp, fakeT3, folder, pair, startInbox, type FakeT3, type Inbox } from './fixtures/one-thread.js';

afterEach(cleanUp);

const [BANK, LEASE, BAND, COLOUR] = ['Call the bank', 'Sign the lease', 'Write to the band', 'Pick a colour'];
const asking = (...asks: string[]) =>
  `Ready for you.\n\nNEEDS YOU\nNeeds operator: ${asks.length > 1 ? asks.map((ask, i) => `${i + 1}. ${ask}`).join(' ') : asks[0]}\nDefault: wait`;

/** An inbox that reads the thread over a link, without a plan. */
async function computer(t3: FakeT3): Promise<Inbox> {
  const dbPath = path.join(folder(), 'inbox.sqlite');
  pair(t3, dbPath, { rule: at(0) });
  const store = new Store(dbPath);
  store.setMeta('answers_read_since', at(0));
  store.close();
  return startInbox(t3, { dbPath });
}
/** The cards on the list of an inbox, with the items that are still open on each, the older one first. */
const listed = ({ store }: Inbox) => store.listCards('open').sort((a, b) => a.askCreatedAt.localeCompare(b.askCreatedAt)).map((card) => {
  const { items } = extractDecisionProgress(card);
  return card.items.filter((_, i) => !items[i]).map(({ ask }) => ask);
});
const soon = (inbox: Inbox, ...cards: string[][]) => vi.waitFor(() => expect(listed(inbox)).toEqual(cards), { timeout: 5000 });

/** Presses this for each of these items on the card of the ask that has them, or types it, on that computer. */
async function answers({ store, post }: Inbox, askMessageId: string, asks: string[], typed?: string) {
  const card = store.getCardByAsk('@studio/thread-1', askMessageId)!;
  const how = { clientRequestId: randomUUID(), expectedAskMessageId: askMessageId };
  const sent = await (typed ? post(`/api/cards/${encodeURIComponent(card.id)}/reply`, { message: typed, ...how })
    : post(`/api/cards/${encodeURIComponent(card.id)}/decide`, { ...how,
      decisions: asks.map((ask) => ({ index: card.items.findIndex((item) => item.ask === ask), choice: 'override', overrideText: 'Done', expectedAsk: ask })) }));
  expect(sent).toMatchObject({ status: 200, ok: true });
}

it.each([['with buttons', undefined], ['in lines', '1. Done.\n2. Done.']])('counts on every computer for its own ask alone: given %s', async (_how, typed) => {
  const t3 = await fakeT3('studio', '', asking(BANK, LEASE, BAND));
  // T3 tells the one that came last what happens. The other one looks when it sends something.
  const [desk, laptop] = [await computer(t3), await computer(t3)];
  for (const one of [desk, laptop]) await soon(one, [BANK, LEASE, BAND]);
  // The band waits for its day, so its ask stands beside a newer one that has nothing but two items of it.
  t3.person('3. Move to Tuesday next week.');
  const newer = t3.agent(asking(BANK, LEASE));
  await soon(laptop, [BANK, LEASE, BAND], [BANK, LEASE]);
  await answers(desk, t3.askId, [BANK, LEASE], typed);
  await soon(laptop, [BAND], [BANK, LEASE]);
  await answers(laptop, newer, [BANK, LEASE], typed);
  await soon(laptop, [BAND]);
});

it('counts for no newer ask when the person closed its own one by hand on this computer', async () => {
  const t3 = await fakeT3('studio', '', asking(BANK, LEASE, BAND));
  const [desk, laptop] = [await computer(t3), await computer(t3)];
  for (const one of [desk, laptop]) await soon(one, [BANK, LEASE, BAND]);
  await laptop.post(`/api/cards/${encodeURIComponent(laptop.store.listCards('open')[0].id)}/status`, { status: 'done' });
  t3.person('3. Move to Tuesday next week.');
  t3.agent(asking(BANK, COLOUR));
  await soon(laptop, [BANK, COLOUR]);
  await answers(desk, t3.askId, [BANK, LEASE]);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(listed(laptop)).toEqual([[BANK, COLOUR]]);
});

describe('The note that a draft went out', () => {
  const [DRAFT, SEND] = ['**Draft for Dana Reyes, WhatsApp**\n\nHi Dana, the new header is live. Shall we talk on Monday?', 'Send it'];
  const LEES = DRAFT.replaceAll('Dana', 'Lee').replace('Reyes', 'Marsh');
  const WHERE = ['in Comms', 'on its card'] as const;

  /** Two computers with the draft on a card that asks these. */
  async function written(...asks: string[]) {
    const t3 = await fakeT3('studio', '', asking(...asks).replace('NEEDS YOU', `${DRAFT}\n\nNEEDS YOU`));
    const [desk, laptop] = [await computer(t3), await computer(t3)];
    for (const one of [desk, laptop]) await soon(one, asks);
    return { t3, desk, laptop };
  }
  async function saysItWent({ store, post }: Inbox, where: (typeof WHERE)[number], sendAnyway?: string) {
    const [draft] = store.listComms().filter(({ direction, contact }) => direction === 'outbound_draft' && contact === 'Dana Reyes');
    const card = store.listCards('open').find(({ metadata }) => metadata.draftId === draft.id);
    const how = { clientRequestId: randomUUID(), sendAnyway };
    expect(await (where === 'in Comms' ? post(`/api/comms/${draft.id}/action`, { action: 'approved_sent', ...how })
      : post(`/api/cards/${encodeURIComponent(card!.id)}/reply`, { message: 'Confirmed sent.', confirmSent: true, ...how }))).toMatchObject({ status: 200, ok: true });
  }
  const rest = () => new Promise((resolve) => setTimeout(resolve, 300));

  it.each(WHERE.flatMap((where) => [[where, 'at once'], [where, 'after it was moved to another day']] as const))(
    'takes the draft from the list of the other computer too: said %s, %s', async (where, when) => {
      const { t3, desk, laptop } = await written(SEND);
      let newest: string | undefined;
      if (when !== 'at once') {
        t3.person('Move it to Tuesday next week.');
        newest = t3.agent('It is moved.\n\nDONE\nNeeds operator: nothing until Tuesday\nDefault: none');
        await rest();
        expect([desk, laptop].map(listed)).toEqual([[[SEND]], [[SEND]]]);
      }
      await saysItWent(desk, where, newest);
      await soon(laptop);
      expect([listed(desk), t3.answers().at(-1)]).toEqual([[], expect.stringContaining('Sent message to Dana Reyes.')]);
    });

  it('leaves a newer question open there', async () => {
    const { t3, desk, laptop } = await written(SEND);
    const newer = t3.agent(asking(COLOUR));
    await soon(laptop, [COLOUR]);
    await saysItWent(desk, 'in Comms', newer);
    await rest();
    expect([listed(laptop), t3.answers()]).toEqual([[[COLOUR]], [expect.stringContaining('Sent message to Dana Reyes.')]]);
  });

  it('leaves the next draft open there, though its row has the same words', async () => {
    const { t3, desk, laptop } = await written(SEND);
    const newer = t3.agent(asking(SEND).replace('NEEDS YOU', `${LEES}\n\nNEEDS YOU`));
    const next = () => laptop.store.getCardByAsk('@studio/thread-1', newer)?.status;
    await vi.waitFor(() => expect(next()).toBe('open'), { timeout: 5000 });
    await saysItWent(desk, 'in Comms', newer);
    await rest();
    expect([next(), t3.answers()]).toEqual(['open', [expect.stringContaining('Sent message to Dana Reyes.')]]);
  });

  it.each(WHERE)('leaves open there what else the card of the draft asks: said %s', async (where) => {
    const { desk, laptop } = await written(SEND, COLOUR);
    await saysItWent(desk, where);
    await rest();
    expect(listed(laptop)).toEqual([[SEND, COLOUR]]);
  });

  it('closes the card of the draft there once the rest was answered', async () => {
    const MAIL = 'Send the email to Dana Reyes';
    const { t3, desk, laptop } = await written(MAIL, COLOUR);
    await answers(desk, t3.askId, [COLOUR]);
    for (const one of [desk, laptop]) await soon(one, [MAIL]);
    await saysItWent(desk, 'in Comms');
    for (const one of [desk, laptop]) await soon(one);
  });

  it.each([
    ['another draft of it waits', ['Send both'], []],
    ['a question about one more draft waits', ['Send both drafts', 'Shall I draft one for Kim too?'], [['Send both drafts', 'Shall I draft one for Kim too?']]],
  ])('leaves the card there while %s', async (_what, asks, end) => {
    const t3 = await fakeT3('studio', '', asking(...asks).replace('NEEDS YOU', `${DRAFT}\n\n${LEES}\n\nNEEDS YOU`));
    const [desk, laptop] = [await computer(t3), await computer(t3)];
    for (const one of [desk, laptop]) await soon(one, asks);
    for (const left of [[asks], end]) {
      const [draft] = desk.store.listComms().filter(({ direction, state }) => direction === 'outbound_draft' && state === 'pending_review');
      expect(await desk.post(`/api/comms/${draft.id}/action`, { action: 'approved_sent', clientRequestId: randomUUID() })).toMatchObject({ status: 200, ok: true });
      await rest();
      expect([desk, laptop].map(listed)).toEqual([left, left]);
    }
  });

  it('stays there under its day when the person asks for another text', async () => {
    const { t3, desk, laptop } = await written(SEND);
    t3.person('Move it to Tuesday next week.');
    const newest = t3.agent('It is moved.\n\nDONE\nNeeds operator: nothing until Tuesday\nDefault: none');
    await rest();
    const [draft] = desk.store.listComms().filter(({ direction }) => direction === 'outbound_draft');
    expect(await desk.post(`/api/comms/${draft.id}/action`, { action: 'request_revision', revisionNote: 'Make it shorter', sendAnyway: newest, clientRequestId: randomUUID() }))
      .toMatchObject({ status: 200, ok: true });
    await rest();
    expect(listed(laptop)).toEqual([[SEND]]);
  });
});
