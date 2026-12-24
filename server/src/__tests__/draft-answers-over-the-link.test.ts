import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CommsItem } from '../types.js';
import { at, cleanUp, command, fakeT3, folder, later, pair, startInbox } from './fixtures/one-thread.js';

afterEach(cleanUp);

const HELLO = 'Hi Dana, the new header is live. Shall we talk on Monday?';
const TUESDAY = 'Hi Dana, the new header is live. Shall we talk on Tuesday?';
const draft = (words: string, who = 'Dana Reyes') => `**Draft for ${who}, WhatsApp**\n\n${words}`;
const ASKS = (ask: string) => `NEEDS YOU\nNeeds operator: ${ask}\nDefault: wait`;
const asks = (words: string, ask = 'Send it') => `${draft(words)}\n\n${ASKS(ask)}`;
const ABOUT = `This is about your WhatsApp draft that reads "${HELLO}".`;
const SENT = `Sent message to Dana Reyes. ${ABOUT}`;
const CHANGE = `Revise the draft for Dana Reyes: Say Tuesday\n\n${ABOUT}`;
const DONE = 'All set.\n\nDONE\nNeeds operator: none\nDefault: none';

type Options = NonNullable<Parameters<typeof startInbox>[1]>;

/** Dusk, linked to the T3 of a thread whose agent wrote a draft, with a `t3` command that would write to this computer. */
async function written(options: Options = {}, text = asks(HELLO)) {
  const t3 = await fakeT3('studio', 'Send it', text);
  const { cli, sent: commands } = command(`echo '{"messageId":"by-the-command"}'`);
  const inbox = await startInbox(t3, { cli, rule: at(0), ...options });
  return { t3, commands, ...(await page(inbox)) };
}

/** What a person does with the draft on the page. */
async function page(inbox: Awaited<ReturnType<typeof startInbox>>) {
  const { app, store } = inbox;
  const waiting = () => store.listComms().filter((item) => item.direction === 'outbound_draft' && item.state === 'pending_review');
  const words = () => waiting().map((item) => item.fullText);
  const shows = (...drafts: string[]) => vi.waitFor(() => expect(words()).toEqual(drafts), { timeout: 5000 });
  await vi.waitFor(() => expect(waiting()).not.toHaveLength(0), { timeout: 5000 });
  const [item] = waiting();
  const post = async (url: string, payload: object) => {
    const res = await app.inject({ method: 'POST', url, payload: { clientRequestId: randomUUID(), ...payload } });
    const { snapshot: _snapshot, ...said } = res.json();
    return { status: res.statusCode, ...said };
  };
  const act = (body: object, { id }: Pick<CommsItem, 'id'> = item) => post(`/api/comms/${id}/action`, body);
  return {
    inbox, store, item, waiting, words, shows,
    /** Presses "Mark sent" in Comms. */
    confirm: (body: object = {}, one = item) => act({ action: 'approved_sent', ...body }, one),
    /** Asks for a change in Comms. */
    change: (body: object = {}) => act({ action: 'request_revision', revisionNote: 'Say Tuesday', ...body }),
    /** Presses "Mark sent" on the draft's card in the Inbox. */
    confirmCard: (body: object = {}) =>
      post(`/api/cards/${encodeURIComponent(card()!.id)}/reply`, { message: 'Confirmed sent.', confirmSent: true, ...body }),
    /** What the page hears when it opens the draft. */
    look: async () => {
      const { state, laterActivity } = (await app.inject(`/api/comms/${item.id}/later-activity`)).json();
      return laterActivity ? [state, laterActivity.reason, laterActivity.messageId] : [state];
    },
    state: () => store.getCommsById(item.id)?.state,
    card: () => card(),
  };
  function card() {
    return store.listCards().find((one) => one.metadata.draftId === item.id);
  }
}

for (const [where, options, threadId] of [
  ['another machine', {}, '@studio/thread-1'],
  ['this computer, while nothing reads its history', { own: true, reads: false }, 'thread-1'],
] as [string, Options, string][]) {
  describe(`A draft in a thread of ${where}`, () => {
    it('is confirmed with one note in that thread, which closes its card for good', async () => {
      const { t3, commands, inbox, item, confirm, card, state, words, look } = await written(options);
      expect(item).toMatchObject({ threadId, contact: 'Dana Reyes', channel: 'WhatsApp', fullText: HELLO });
      expect(card()).toMatchObject({ kind: 'outbound_draft', status: 'open', threadId });
      expect(await look()).toEqual(['clear']);

      expect(await confirm()).toMatchObject({ status: 200, ok: true, dispatchedMessage: SENT });
      expect([t3.answers(), commands()]).toEqual([[SENT], []]);
      expect([state(), card()?.status, await inbox.linked(), await look()]).toEqual(['approved', 'done', [], ['sent']]);

      // Another window still shows the draft, and the agent thanks for the news.
      expect(await confirm()).toMatchObject({ status: 409, error: 'This draft is already confirmed. Nothing was sent to T3.' });
      t3.agent('Thanks, noted.');
      await later();
      expect([words(), await inbox.linked(), t3.answers()]).toEqual([[], [], [SENT]]);
    });

    it('is confirmed on its card in the Inbox with the same note, also from a second window', async () => {
      const { t3, commands, confirmCard, card, state } = await written(options);
      expect(await confirmCard()).toMatchObject({ status: 200, ok: true, keptOpen: false, dispatchedMessage: SENT });
      expect(await confirmCard()).toMatchObject({ status: 200, ok: true, keptOpen: false });
      expect([t3.answers(), commands()]).toEqual([[SENT], []]);
      expect([state(), card()?.status]).toEqual(['approved', 'done']);
    });

    it('is not confirmed on its card with a wish that the note would leave out', async () => {
      const { t3, confirmCard, state } = await written({ ...options, kit: folder() });
      expect(await confirmCard({ lane: 'max' })).toMatchObject({ status: 400, dispatchFailedBeforeDelivery: true });
      expect([t3.answers(), state()]).toEqual([[], 'pending_review']);
    });

    it('is changed on request, while its question stays open, until the agent writes a new one', async () => {
      const { t3, commands, inbox, item, change, look, card, words, shows, waiting } = await written(options);
      expect(await change()).toMatchObject({ status: 200, ok: true, dispatchedMessage: CHANGE });
      expect([t3.answers(), commands()]).toEqual([[CHANGE], []]);
      await later();
      expect([card()?.status, await inbox.linked(), words()]).toEqual(['open', ['Send it'], [HELLO]]);
      // The person can still send it as it is: nobody wrote after it but Dusk itself.
      expect(await look()).toEqual(['clear']);

      t3.agent(`Here it is, ready to go out.\n\n${asks(TUESDAY, 'Send the new one')}`);
      await inbox.shows('Send the new one');
      await shows(TUESDAY);
      const cards = inbox.store.listCards('open');
      expect(cards.map((one) => one.metadata.draftId)).toEqual([waiting()[0].id]);
      expect(waiting()[0].id).not.toBe(item.id);
    });

    it('takes its card along when the new one comes without a question', async () => {
      for (const asked of [true, false]) {
        const { t3, inbox, change, card, shows } = await written(options);
        if (asked) expect(await change()).toMatchObject({ status: 200 });
        t3.agent(`${asked ? 'Here it is.' : 'Use this one instead.'}\n\n${draft(TUESDAY)}`);
        await shows(TUESDAY);
        await inbox.shows();
        expect(card()).toMatchObject({ status: 'done', resolutionNote: 'superseded_in_t3' });
        t3.agent('I tidied the folder meanwhile.');
        await later();
        expect([asked, card()?.status, await inbox.linked()]).toEqual([asked, 'done', []]);
        await cleanUp();
      }
    });

    it('leaves its card open for what else that asks, when the new one comes without a question', async () => {
      for (const question of ['1. Send the draft 2. Pick a photo', 'Pick a photo']) {
        const { t3, inbox, change, shows } = await written(options, asks(HELLO, question));
        expect(await change()).toMatchObject({ status: 200 });
        t3.agent(draft(TUESDAY));
        await shows(TUESDAY);
        await later();
        expect([question, (await inbox.linked()).length]).toEqual([question, 1]);
        await cleanUp();
      }
    });

    it('gives way to the changed one also when the thread went on far past it, or past the request too', async () => {
      for (const past of ['the draft', 'the request']) {
        const { t3, inbox, change, card, shows } = await written(options);
        if (past === 'the draft') t3.goesOn(250);
        expect(await change()).toMatchObject({ status: 200 });
        if (past === 'the request') t3.goesOn(250);
        t3.otherAgent('The deploy went through.');
        t3.agent(draft(TUESDAY));
        await shows(TUESDAY);
        await inbox.shows();
        expect([past, card()?.status]).toEqual([past, 'done']);
        await cleanUp();
      }
    });

    it('leaves the question about another draft open when the agent is done with this one', async () => {
      const OMAR = 'Hi Omar, the footer is ready.';
      const forOmar = draft(OMAR, 'Omar Lindt');
      for (const oneMessage of [false, true]) {
        const { t3, inbox, confirm, words, waiting, shows } = await written(options, oneMessage ? `${draft(HELLO)}\n\n${forOmar}\n\n${ASKS('Send both')}` : asks(HELLO));
        if (!oneMessage) t3.agent(`${forOmar}\n\n${ASKS('Send the other one')}`);
        await vi.waitFor(() => expect(words().sort()).toEqual([HELLO, OMAR]), { timeout: 5000 });
        const question = oneMessage ? 'Send both' : 'Send the other one';
        await inbox.shows(question);
        // Nothing but its own card closes with a draft that is confirmed. In one message, that is the first one's.
        const [sent, left] = oneMessage ? ['Omar Lindt', HELLO] : ['Dana Reyes', OMAR];
        expect(await confirm({}, waiting().find((item) => item.contact === sent)!)).toMatchObject({ status: 200 });
        for (const state of ['RUNNING', 'DONE']) t3.agent(`Noted.\n\n${state}\nNeeds operator: none\nDefault: none`);
        // Nor when the agent is done with what another agent sent.
        t3.otherAgent('The deploy went through.');
        t3.agent(DONE);
        await later();
        expect([oneMessage, words(), await inbox.linked()]).toEqual([oneMessage, [left], [question]]);
        const [card] = inbox.store.listCards('open');
        const said = await inbox.post(`/api/cards/${encodeURIComponent(card.id)}/reply`, { message: 'Not this week.', clientRequestId: randomUUID() });
        expect(said).toMatchObject({ status: 200, ok: true, keptOpen: false });
        expect(t3.answers()).toEqual([expect.stringContaining(`Sent message to ${sent}.`), 'The deploy went through.', expect.stringContaining('Not this week.')]);
        await inbox.shows();
        await shows();
        await cleanUp();
      }
    });

    it('leaves another draft where it is when the agent is done with this one long after its note', async () => {
      const OMAR = 'Hi Omar, the footer is ready.';
      const { t3, confirm, waiting, words } = await written(options, `${draft(HELLO)}\n\n${draft(OMAR, 'Omar Lindt')}`);
      expect(await confirm({}, waiting().find((item) => item.contact === 'Dana Reyes')!)).toMatchObject({ status: 200 });
      t3.goesOn(250);
      t3.agent(DONE);
      await later();
      expect(words()).toEqual([OMAR]);
    });

    it('leaves no older version behind when both were written before anybody looked', async () => {
      const t3 = await fakeT3('studio', 'Send it', asks(HELLO));
      t3.agent(asks(TUESDAY));
      const { inbox, confirm, words } = await page(await startInbox(t3, options));
      expect(words()).toEqual([TUESDAY]);
      expect(await confirm()).toMatchObject({ status: 200 });
      t3.agent(DONE);
      await later();
      expect([words(), await inbox.linked()]).toEqual([[], []]);
    });

    it('goes with the next DONE when its card was answered in other words', async () => {
      const { t3, inbox, confirm, card, waiting, words, shows } = await written(options);
      const said = await inbox.post(`/api/cards/${encodeURIComponent(card()!.id)}/reply`, { message: 'Make it shorter.', clientRequestId: randomUUID() });
      expect(said).toMatchObject({ status: 200, keptOpen: false });
      t3.agent(asks(TUESDAY, 'Send the shorter one'));
      // Either can be sent until the agent is done.
      await vi.waitFor(() => expect(words().sort()).toEqual([HELLO, TUESDAY]), { timeout: 5000 });
      expect(await confirm({}, waiting().find((one) => one.fullText === TUESDAY)!)).toMatchObject({ status: 200 });
      t3.agent(DONE);
      await shows();
    });

    it('gives way to a newer version at once when its card got an answer after a note that did not go out', async () => {
      const { t3, inbox, confirm, card, shows } = await written(options);
      t3.state.next = 'refused';
      expect(await confirm()).toMatchObject({ dispatchFailedBeforeDelivery: true });
      const said = await inbox.post(`/api/cards/${encodeURIComponent(card()!.id)}/reply`,
        { message: 'Is Tuesday better?', markDone: false, clientRequestId: randomUUID() });
      expect(said).toMatchObject({ status: 200, keptOpen: true });
      t3.agent(asks(TUESDAY));
      await shows(TUESDAY);
    });

    it('closes once the time to answer about it is over, when a newer version came meanwhile', async () => {
      const { t3, inbox, item, confirm, waiting, words } = await written(options);
      t3.person('Make it Tuesday.');
      expect(await confirm()).toMatchObject({ status: 409, code: 'later_activity' });
      t3.agent(asks(TUESDAY));
      await vi.waitFor(() => expect(words().sort()).toEqual([HELLO, TUESDAY]), { timeout: 5000 });
      expect(await confirm({}, waiting().find((one) => one.id !== item.id)!)).toMatchObject({ status: 200 });
      t3.agent(DONE);
      await later();
      expect(words()).toEqual([HELLO]);
      // The drafts of another thread are read in between.
      inbox.store.retireSupersededThreadDrafts([], new Map(), new Set(), 'another-thread');
      const now = Date.now();
      vi.spyOn(Date, 'now').mockImplementation(() => now + 31 * 60_000);
      await inbox.turn(true);
      expect(words()).toEqual([]);
    });

    it('stays with its card for the time to press again when its note did not go out, and a newer one came', async () => {
      const { t3, inbox, confirm, card, words } = await written(options);
      t3.state.next = 'refused';
      expect(await confirm()).toMatchObject({ dispatchFailedBeforeDelivery: true });
      t3.agent(`Use this one instead.\n\n${draft(TUESDAY)}`);
      await vi.waitFor(() => expect(words().sort()).toEqual([HELLO, TUESDAY]), { timeout: 5000 });
      await later();
      expect(card()?.status).toBe('open');
      const now = Date.now();
      vi.spyOn(Date, 'now').mockImplementation(() => now + 31 * 60_000);
      await inbox.turn(true);
      expect([words(), card()?.status]).toEqual([[TUESDAY], 'done']);
    });

    it('gets its note once when the connection breaks before T3 says that it has it', async () => {
      for (const from of ['confirm', 'confirmCard', 'change'] as const) {
        const { t3, inbox, commands, ...press } = await written(options);
        t3.state.next = 'answer lost';
        const lost = await press[from]();
        expect([from, lost]).toMatchObject([from, { status: 504, dispatchFailedBeforeDelivery: false }]);
        expect(press.state()).toBe('pending_review');
        await inbox.online();
        expect([from, await press[from]()]).toMatchObject([from, { status: 200, ok: true }]);
        expect([from, t3.answers(), commands()]).toEqual([from, [from === 'change' ? CHANGE : SENT], []]);
        await cleanUp();
      }
    });

    it('goes out again after T3 never got the first note, and once in all', async () => {
      const { t3, inbox, confirm, look } = await written(options);
      t3.state.next = 'command lost';
      expect(await confirm()).toMatchObject({ status: 504 });
      expect(t3.answers()).toEqual([]);
      await inbox.online();
      expect(await look()).toEqual(['clear']);
      expect(await confirm()).toMatchObject({ status: 200 });
      expect(t3.answers()).toEqual([SENT]);
    });

    it('knows its note after a restart, also when the thread went on far past it', async () => {
      const { t3, inbox, confirm } = await written(options);
      t3.state.next = 'answer lost';
      await confirm();
      await inbox.close();
      t3.goesOn();
      t3.otherAgent('A note from the agent of another thread.');
      const again = await page(await startInbox(t3, { ...options, dbPath: inbox.dbPath }));
      expect(await again.look()).toEqual(['sent']);
      expect(await again.confirm()).toMatchObject({ status: 200, dispatchedMessage: SENT });
      expect(t3.answers()).toEqual([SENT, 'A note from the agent of another thread.']);
    });

    it('has one note also when T3 shows nothing of the first one any more', async () => {
      const { t3, inbox, confirm } = await written(options);
      t3.state.next = 'answer lost';
      await confirm();
      await inbox.close();
      t3.goesOn();
      const wrote = t3.otherAgent('A note from the agent of another thread.');
      t3.goesOn();
      const again = await page(await startInbox(t3, { ...options, dbPath: inbox.dbPath }));
      expect(await again.confirm()).toMatchObject({ status: 409, laterActivity: { reason: 'user', messageId: wrote } });
      expect(await again.confirm({ sendAnyway: wrote })).toMatchObject({ status: 200, dispatchedMessage: SENT });
      expect([t3.answers(), again.state()]).toEqual([[SENT, 'A note from the agent of another thread.'], 'approved']);
    });

    it('asks first when something came after it, and names the newest', async () => {
      const { t3, confirm, change, look, state } = await written(options);
      const wrote = t3.person('Wait, they called me.');
      expect(await look()).toEqual(['later', 'user', wrote]);
      const asked = await confirm();
      expect(asked).toMatchObject({ status: 409, code: 'later_activity', laterActivity: { reason: 'user', messageId: wrote, excerpt: 'Wait, they called me.' } });
      const newer = t3.agent(draft(TUESDAY));
      expect(await look()).toEqual(['later', 'draft', newer]);
      // The person saw only the first of the two.
      expect(await confirm({ sendAnyway: wrote })).toMatchObject({ status: 409, laterActivity: { reason: 'draft', messageId: newer } });
      expect(await change({ sendAnyway: wrote })).toMatchObject({ status: 409, laterActivity: { reason: 'draft', messageId: newer } });
      expect([t3.answers(), state()]).toEqual([['Wait, they called me.'], 'pending_review']);
      expect(await confirm({ sendAnyway: newer })).toMatchObject({ status: 200 });
      expect(t3.answers().at(-1)).toBe(`${SENT.slice(0, -1)}, not the newest one.`);
    });

    it('asks after a DONE of the agent, and after no other word of it', async () => {
      const { t3, look, confirm } = await written(options);
      t3.agent('I tidied the folder meanwhile.');
      expect(await look()).toEqual(['clear']);
      const done = t3.agent(DONE);
      expect(await look()).toEqual(['later', 'done', done]);
      expect(await confirm()).toMatchObject({ status: 409, laterActivity: { reason: 'done', messageId: done } });
      expect(t3.answers()).toEqual([]);
    });

    it.each([1, 2])('is refused once a person went back in T3 to before it, with %i runs undone', async (count) => {
      const { t3, look, confirm, state } = await written(options);
      // Nothing has told Dusk of it.
      t3.state.silent = true;
      if (count > 1) t3.otherAgent('A note.');
      t3.goesBack(count);
      expect(await look()).toEqual(['gone']);
      expect(await confirm()).toMatchObject({ status: 409, dispatchFailedBeforeDelivery: true,
        error: 'This draft was changed or removed in T3. Nothing was sent to T3. Open the thread to see the latest version.' });
      expect([t3.state.commands, state()]).toEqual([[], 'pending_review']);
    });

    it('is refused when the thread went on after that, and asked about when Dusk was away meanwhile', async () => {
      for (const away of [false, true]) {
        const { t3, inbox, look } = await written(options);
        t3.otherAgent('A note.');
        await later();
        if (away) await t3.stop();
        t3.goesBack(2);
        await later();
        // T3 no longer names what was undone once the next run begins.
        const wrote = t3.person('Write to Omar first.');
        if (away) await t3.start();
        await inbox.online();
        await later();
        expect([away, await look()]).toEqual([away, away ? ['later', 'user', wrote] : ['gone']]);
        await cleanUp();
      }
    });

    it('can be sent while T3 leaves its message out, since the agent works on for long, also after a restart', async () => {
      const { t3, inbox, look } = await written(options);
      t3.agent('I tidy the folder meanwhile.');
      t3.usesTools();
      await later();
      expect(await look()).toEqual(['clear']);
      await inbox.close();
      const next = await page(await startInbox(t3, { ...options, dbPath: inbox.dbPath }));
      await later();
      expect([await next.look(), await next.inbox.linked()]).toEqual([['clear'], ['Send it']]);
      expect(await next.confirm()).toMatchObject({ status: 200 });
      expect([t3.answers(), next.words()]).toEqual([[SENT], []]);
    });

    it('is asked about when a newer one came, also while T3 leaves both out', async () => {
      const { t3, words, look, confirm } = await written(options);
      const newer = t3.agent(`${draft(TUESDAY)}\n\n${ASKS('Send the one about Tuesday')}`);
      await vi.waitFor(() => expect(words().sort()).toEqual([HELLO, TUESDAY]), { timeout: 5000 });
      t3.agent('I tidy the folder meanwhile.');
      t3.usesTools();
      await later();
      expect(await look()).toEqual(['later', 'draft', newer]);
      expect(await confirm()).toMatchObject({ status: 409, laterActivity: { reason: 'draft', messageId: newer } });
      expect(t3.answers()).toEqual([]);
    });

    it('is asked about when a person wrote after it, however far the thread went on', async () => {
      const { t3, look, confirm } = await written(options);
      t3.goesOn();
      expect(await look()).toEqual(['clear']);
      const wrote = t3.person('Wait, they called me.');
      t3.goesOn();
      expect(await look()).toEqual(['later', 'user', wrote]);
      expect(await confirm({ sendAnyway: wrote })).toMatchObject({ status: 200 });
      expect(t3.answers()).toEqual(['Wait, they called me.', SENT]);
    });

    it('waits while T3 asks something itself, which would take the note for the answer', async () => {
      const { t3, confirm, change, state } = await written(options);
      t3.state.pending = { id: 'request-1', kind: 'command_approval', status: 'pending', createdAt: new Date().toISOString() };
      const refused = { status: 409, dispatchFailedBeforeDelivery: true, error: 'T3 waits for an answer to a question or an approval first. Answer it in T3.' };
      expect(await confirm()).toMatchObject(refused);
      expect(await change()).toMatchObject(refused);
      expect([t3.answers(), state()]).toEqual([[], 'pending_review']);
    });

    it('stays, and says so in plain words, while T3 cannot be reached', async () => {
      const { t3, commands, confirm, confirmCard, change, look, state, card } = await written(options);
      await t3.stop();
      const away = { status: 503, error: 'Studio cannot be reached right now.', dispatchFailedBeforeDelivery: true };
      expect(await confirm()).toMatchObject(away);
      expect(await change()).toMatchObject(away);
      expect(await confirmCard()).toMatchObject({ status: 503 });
      expect([commands(), state(), card()?.status, await look()]).toEqual([[], 'pending_review', 'open', ['unknown']]);
      await t3.start();
      await vi.waitFor(async () => expect(await confirm()).toMatchObject({ status: 200 }), { timeout: 8000, interval: 200 });
      expect(t3.answers()).toEqual([SENT]);
    });

    it('takes the note at the next press after T3 refused it', async () => {
      const { t3, inbox, confirm } = await written(options);
      t3.state.next = 'refused';
      expect(await confirm()).toMatchObject({ status: 502, dispatchFailedBeforeDelivery: true });
      await inbox.online();
      expect(await confirm()).toMatchObject({ status: 200 });
      expect(t3.answers()).toEqual([SENT]);
    });
  });
}

describe('A draft beside a question in plain words', () => {
  const PICK = 'Shall I send this one, or wait for the photos?';
  const asked = `The new header is live. ${PICK}\n\n${draft(HELLO)}`;

  it('is on the card of that question, which closes once it is confirmed', async () => {
    const { t3, inbox, confirm, card, state } = await written({}, asked);
    await inbox.shows(PICK);
    expect(card()).toMatchObject({ kind: 'outbound_draft', status: 'open', metadata: { draftBody: HELLO, draftContact: 'Dana Reyes' } });
    expect(await confirm()).toMatchObject({ status: 200, ok: true, dispatchedMessage: SENT });
    t3.agent('Thanks, noted.');
    await later();
    expect([state(), card()?.status, await inbox.linked()]).toEqual(['approved', 'done', []]);
  });

  it('keeps that card while the agent changes it, until the new one is there', async () => {
    const { t3, inbox, change, card, words, shows } = await written({}, asked);
    await inbox.shows(PICK);
    expect(await change()).toMatchObject({ status: 200, dispatchedMessage: CHANGE });
    await later();
    expect([card()?.status, await inbox.linked(), words()]).toEqual(['open', [PICK], [HELLO]]);
    t3.agent(`Here it is.\n\n${draft(TUESDAY)}`);
    await shows(TUESDAY);
    await inbox.shows();
    expect(card()).toMatchObject({ status: 'done', resolutionNote: 'superseded_in_t3' });
  });

  it('waits with it when the agent is done with something else, also before Dusk first looks', async () => {
    for (const early of [false, true]) {
      const t3 = await fakeT3('studio', 'Send it', asked);
      const goOn = () => { t3.scheduled('Tidy the folder.'); return t3.agent(DONE); };
      let done = early ? goOn() : '';
      const { inbox, confirm, words } = await page(await startInbox(t3, { rule: at(0) }));
      await inbox.shows(PICK);
      done ||= goOn();
      await later();
      expect([early, words(), await inbox.linked()]).toEqual([early, [HELLO], [PICK]]);
      expect(await confirm({ sendAnyway: done })).toMatchObject({ status: 200, ok: true });
      await later();
      expect([early, words(), await inbox.linked()]).toEqual([early, [], []]);
      await cleanUp();
    }
  });

  it('leaves that question open when it asks for something else', async () => {
    const LOGO = 'Which logo do you want at the top of the page?';
    const { t3, inbox, change, shows } = await written({}, `The new header is live. ${LOGO}\n\n${draft(HELLO)}`);
    await inbox.shows(LOGO);
    expect(await change()).toMatchObject({ status: 200 });
    t3.agent(`Here it is.\n\n${draft(TUESDAY)}`);
    await shows(TUESDAY);
    await later();
    expect(await inbox.linked()).toEqual([LOGO]);
  });

  it('asks the one it is for, and not the person, also when only a part of it was read', async () => {
    for (const text of [draft(HELLO), draft(`Hi Dana, here is the list. ${'One more thing, and then the next. '.repeat(4000)} Shall we talk on Monday?`)]) {
      const { inbox, waiting } = await written({}, `The header is live, and the text for Dana is below.\n\n${text}`);
      await later();
      expect([waiting().length, await inbox.linked()]).toEqual([1, []]);
      await cleanUp();
    }
  });
});

describe('A draft whose machine may only be read', () => {
  it('is looked at, and takes no note over the link', async () => {
    const { t3, commands, look, confirm, change, confirmCard, state } = await written({ scopes: ['orchestration:read'] });
    expect(await look()).toEqual(['clear']);
    const refused = { status: 403, error: 'Studio can be read, but not answered. Open Settings, Connections to allow replies.' };
    expect(await confirm()).toMatchObject(refused);
    expect(await change()).toMatchObject(refused);
    expect(await confirmCard()).toMatchObject({ status: 403 });
    expect([t3.answers(), commands(), state()]).toEqual([[], [], 'pending_review']);
  });

  it('takes it through the `t3` command when it is on this computer', async () => {
    const { t3, commands, confirm, state } = await written({ own: true, reads: false, scopes: ['orchestration:read'] });
    expect(await confirm()).toMatchObject({ status: 200, ok: true });
    expect([t3.answers(), commands(), state()]).toEqual([[], [SENT], 'approved']);
  });
});

describe('A draft of a machine that is no longer there', () => {
  it('stays confirmed when the machine is turned off while the note is on its way', async () => {
    const go = path.join(folder(), 'go');
    const { cli, sent } = command(`while [ ! -e '${go}' ]; do sleep 0.05; done; echo '{"messageId":"by-the-command"}'`);
    const { inbox, confirm, words, state, card } = await written({ own: true, reads: false, scopes: ['orchestration:read'], cli });
    const confirmed = confirm();
    await vi.waitFor(() => expect(sent()).toEqual([SENT]), { timeout: 5000 });
    await inbox.turn(false);
    expect(words()).toEqual([]);
    writeFileSync(go, '');
    expect(await confirmed).toMatchObject({ status: 200, ok: true });
    await inbox.turn(true);
    await inbox.online();
    await later();
    expect([words(), state(), card()?.status, await inbox.linked()]).toEqual([[], 'approved', 'done', []]);
  });

  it('takes no note once the machine is taken out of Connections', async () => {
    const { t3, commands, inbox, confirm, words } = await written();
    // The page still shows the draft for a moment.
    expect((await inbox.app.inject({ method: 'DELETE', url: '/api/environments/studio' })).statusCode).toBe(200);
    expect(words()).toEqual([]);
    expect(await confirm()).toMatchObject({ status: 404 });
    expect([t3.answers(), commands()]).toEqual([[], []]);
  });

  it('still has its card after the machine was off, also when the other draft of the message was sent before', async () => {
    const { t3, inbox, confirm, words, waiting } = await written({}, `${draft(HELLO)}\n\n${draft('Hi Omar, the footer is ready.', 'Omar Lindt')}\n\n${ASKS('Send both')}`);
    expect(await confirm({}, waiting().find((item) => item.contact === 'Omar Lindt')!)).toMatchObject({ status: 200 });
    t3.agent(DONE);
    await later();
    expect([words(), await inbox.linked()]).toEqual([[HELLO], ['Send both']]);
    await inbox.turn(false);
    expect([words(), await inbox.linked()]).toEqual([[], []]);
    await inbox.turn(true);
    await inbox.online();
    await later();
    expect([words(), await inbox.linked()]).toEqual([[HELLO], ['Send both']]);
  });

  it('is there again, once, when it is paired again', async () => {
    const { t3, inbox, item } = await written();
    await inbox.app.inject({ method: 'DELETE', url: '/api/environments/studio' });
    await inbox.close();
    pair(t3, inbox.dbPath);
    const again = await page(await startInbox(t3, { dbPath: inbox.dbPath }));
    expect(again.words()).toEqual([HELLO]);
    expect(again.item.id).toBe(item.id);
  });
});
