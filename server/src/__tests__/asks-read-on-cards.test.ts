import { randomUUID } from 'node:crypto';
import { withoutReplyContext } from '@dusk/shared/reply-context';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import { setPersonTimeZone } from '../person-time.js';
import { forAsk, replyIds } from '../t3-host/reply-ids.js';
import type { InboxCard, NeedsOperatorItem } from '../types.js';
import { plan as answerPlan } from './fixtures/answers.js';
import { ASK, ASKS, shop, TITLE } from './fixtures/ask-shop.js';
import { askPlan, item, when, type At } from './fixtures/asks.js';
import { anotherMachine, at, cleanUp, dusk, later, listed, NEEDS, said, type Said } from './fixtures/linked-machine.js';

/** What a plan reads of an ask, on the cards of the whole app: the ones of a paired machine and those of this computer. */

beforeEach(() => setPersonTimeZone('Asia/Karachi'));
afterEach(cleanUp);

/** The same in plain words, and with a day. */
const IN_WORDS = { ...ASKS, text: `The page is ready.\n\n${ASK}` };
const FROM_TUESDAY = { ...ASKS, text: `You can do it from Tuesday on.\n\n${NEEDS(ASK)}` };
/** What another agent sends to it, and what it says then. */
const TOLD: Said = { ...said('told', 'user', 'Merge it, I looked at it.', 8), createdBy: 'agent', senderThreadId: 'the-other-one' };
const MERGED = said('merged', 'assistant', 'The branch is merged, the build is green.', 9);

const TEXT = 'Hi Nora, the sign is ready. Can you print it on Monday?';
/** Two questions in the list of the agent, a text for somebody, and a question that stands above that list. */
const SIGN: Said = { ...ASKS, text: `The sign is ready. Shall I order the frame too?\n\nThe text for Nora:\n\n> ${TEXT}\n\nNEEDS YOU\nNeeds operator:\n1. Which colour, red or blue?\n2. Send Nora the text above.\nDefault: wait` };
const READS = (say: At) => ({ title: 'The sign for the window', items: [
  item(say('Shall I order the frame'), { ask: 'Shall the agent order the frame?', answers: [{ says: 'yes', effect: 'here' as const }] }),
  item(say('Which colour'), { guesses: [1], ask: 'Which colour gets the sign?', about: 'It hangs in the window.', answers: [{ says: 'red', effect: 'here' as const }, { says: 'blue', effect: 'here' as const }] }),
  item(say('Send Nora'), { guesses: [2], kind: 'do', ask: 'Send Nora the text for the printer.', brings: [{ what: 'message', lines: say('Hi Nora', 'Can you print'), link: 0, to: 'Nora', via: '' }] }),
] });
describe.each(['a paired machine', 'this computer'] as const)('an ask of %s that a plan reads', { timeout: 60_000 }, (where) => {
  it('has the title, the answers and the text for somebody on its card, and what the rules missed, and each answer goes to the agent', async () => {
    const d = await shop(where, true, SIGN);
    // Until the plan has read it, or for twenty seconds, the page holds the buttons back.
    expect(await d.card()).toMatchObject({ items: [{ ask: 'Which colour, red or blue?' }, { ask: 'Send Nora the text.' }], askReadSince: expect.any(String) });
    d.says(READS);
    await vi.waitFor(async () => expect((await d.card()).askReading).toBeDefined());
    const card = await d.card();
    expect(card).toMatchObject({ status: 'open', askReading: { title: 'The sign for the window', needsYou: true, by: 'Haiku 5.5' }, items: [
      { ask: 'Which colour gets the sign?', context: 'It hangs in the window.', reading: { quote: 'Which colour, red or blue?', number: 1, answers: [{ says: 'red' }, { says: 'blue' }] } },
      { ask: 'Send Nora the text for the printer.', reading: { kind: 'do', number: 2, brings: [{ what: 'message', to: 'Nora', text: TEXT }], answers: [{ sent: true }] } },
      { ask: 'Shall the agent order the frame?', after: -1, reading: { quote: 'Shall I order the frame too?', number: null, answers: [{ says: 'Yes.' }] } },
    ] });
    expect([card.items.length, card.askReadSince, card.metadata.askReading]).toEqual([3, undefined, undefined]);
    // Every reader of T3 goes on with what the rules found, also after a start.
    await d.passes();
    await d.restarts();
    expect((await d.card()).items).toEqual(card.items);
    expect(d.asked).toHaveLength(1);

    expect(await d.decide({ index: 0, choice: 'offered', offered: 0, reading: 'another-one' })).toBe('409: Question 1 offers other answers by now. Pick one again.');
    expect(await d.decide({ index: 0, choice: 'offered', offered: 1 })).toBe('sent');
    expect(await d.decide({ index: 2, choice: 'offered', offered: 0 })).toBe('sent');
    expect((await d.card()).status).toBe('open');
    // The reader does not take the rest for new, and the answers stay with their questions.
    await d.passes();
    expect(await d.decide({ index: 1, choice: 'offered', offered: 0, confirmed: true, overrideText: `${TEXT} Thank you!` })).toBe('sent');
    expect(d.sent()).toEqual([
      expect.stringMatching(/^\[Re: Which colour, red or blue\? \| About: Which colour gets the sign\? It hangs in the window\. \| From your message of \d[^|\]\n]*\]\n\n1\. blue$/), 'On “Shall I order the frame too?”: Yes.', `2. I sent Nora this text: “${TEXT} Thank you!”`,
    ]);
    expect((await d.card()).status).toBe('done');
  });

  it('sends an answer that was read only while the message says what was read', async () => {
    const d = await shop(where, true, SIGN);
    d.says(READS);
    await vi.waitFor(async () => expect((await d.card()).askReading).toBeDefined());
    // The agent writes its message anew, and another word in it changes nothing.
    const writes = async (was: string, is: string, isHeard = true) => {
      const now = new Date().toISOString();
      const next = { ...SIGN, text: SIGN.text.replace(was, is), createdAt: now, updatedAt: now };
      await (isHeard ? d.writes(next) : d.holds(next));
    };
    await writes('The sign is ready.', 'The new sign is ready.');
    expect(await d.decide({ index: 0, choice: 'offered', offered: 0 })).toBe('sent');
    const shown = await d.card();
    // On this computer nobody has told Dusk of it yet, and T3 is asked right before the answer goes out.
    await writes('order the frame too', 'order two frames', where === 'a paired machine');
    for (const given of [{ choice: 'offered', offered: 0 }, { choice: 'override', overrideText: 'Yes, please.' }]) {
      expect(await d.decideOn(shown, { index: 2, ...given })).toMatch(/^409: (?:The agent changed (?:its questions|what it asks)|Question 3 changed)/);
    }
    expect(d.sent().map(withoutReplyContext)).toEqual(['[Re: Which colour, red or blue?]\n\n1. red']);
  });

  it('takes the words of the person from a page that still has those of the agent, and from the box below them', async () => {
    const d = await shop(where, true, SIGN);
    const before = await d.card();
    d.says(READS);
    await vi.waitFor(async () => expect((await d.card()).askReading).toBeDefined());
    expect(await d.decideOn(before, { index: 0, choice: 'override', overrideText: 'Green.' })).toBe('sent');
    // Every default at once, from a page or a phone that says at none of them what it sets off.
    const shown: InboxCard = await d.card();
    expect(await d.send(shown, 'take-default')).toBe('400: Item 1 needs a press of its own. Open the card to answer it.');
    const elsewhere = { ...shown, items: shown.items.map((one) => ({ ...one, mark: 'of another question' })) };
    expect(await d.reply(elsewhere, 'The frame can wait.')).toMatch(/^409: /);
    expect(await d.reply(shown, 'The frame can wait.')).toBe('sent');
    expect(d.sent().map(withoutReplyContext)).toEqual(['[Re: Which colour, red or blue?]\n\n1. Answer: Green.', expect.stringContaining('The frame can wait.')]);
  });

  it('rings once it is read, closes when it was settled elsewhere, and stays closed', async () => {
    const d = await shop(where);
    const { id } = await d.card();
    expect([d.asked.length, d.inbox.alerts, (await d.card()).status]).toEqual([1, [], 'open']);
    d.says((say) => [item(say(ASK))]);
    await vi.waitFor(() => expect(d.inbox.alerts).toEqual([id]));
    await d.writes(TOLD, MERGED);
    expect([d.asked.length, (await d.card()).status]).toEqual([2, 'open']);
    d.says((say) => ({ guesses: [{ guess: 1, is: 'settled', line: say('The branch is merged')[0] }] }));
    const closed = { id, status: 'done', resolutionNote: 'agent_wrote: The branch is merged, the build is green.' };
    await vi.waitFor(async () => expect(await d.card()).toMatchObject(closed));
    const { counts, workstreams } = (await d.inbox.call('GET', '/snapshot')).body;
    expect([counts.needsYou, workstreams]).toMatchObject([0, [{ title: TITLE, status: 'idle', blockedOnMeCount: 0 }]]);
    await d.passes();
    expect(d.inbox.alerts).toEqual([id]);
    await d.restarts();
    expect(await d.card()).toMatchObject(closed);
    expect([d.asked.length, d.inbox.alerts]).toEqual([2, []]);
  });

  it('stays and rings when the agent itself says that it needs the person, whatever the plan calls it', async () => {
    const d = await shop(where);
    d.says(() => ({ guesses: [{ guess: 1, is: 'no ask', line: 0 }] }));
    const { id } = await d.card();
    await vi.waitFor(() => expect(d.inbox.alerts).toEqual([id]));
    await d.passes();
    expect((await d.card()).status).toBe('open');
  });

  it('stays open for who opens it again', async () => {
    const d = await shop(where);
    d.says((say) => [item(say(ASK))]);
    await d.writes(TOLD, MERGED);
    const settled = () => d.says((say) => ({ guesses: [{ guess: 1, is: 'settled', line: say('The branch is merged')[0] }] }));
    settled();
    await vi.waitFor(async () => expect((await d.card()).status).toBe('done'));
    const { id } = await d.card();
    expect((await d.inbox.call('POST', `/cards/${encodeURIComponent(id)}/status`, { status: 'open' })).status).toBe(200);
    await d.passes();
    expect((await d.card()).status).toBe('open');
    await d.writes(said('more', 'assistant', 'I look at the header now.', 12));
    expect(d.asked).toHaveLength(3);
    settled();
    await d.passes();
    expect(await d.card()).toMatchObject({ id, status: 'open' });
  });

  it('shows the day that the conversation names, which every later pass leaves as it is', async () => {
    const d = await shop(where, true, FROM_TUESDAY);
    d.says((say) => [item(say(ASK), { needed: when(say('from Tuesday on'), 'Tue', '', 'from') })]);
    const needed = { is: 'from', saidBy: 'agent', messageId: 'asks' };
    await vi.waitFor(async () => expect(await d.card()).toMatchObject({ status: 'open', items: [{ needed }] }));
    const { items, dueAt } = await d.card();
    await d.passes();
    await d.restarts();
    expect(await d.card()).toMatchObject({ status: 'open', items, dueAt });
  });

  it('reads a message once it is whole, and takes what a schedule wrote for no word of the person', async () => {
    const d = await shop(where, false);
    const daily = { ...said('scheduled-task-message:daily:1', 'user', 'Merge what is ready.', 7), scheduledTaskId: 'daily' };
    await d.writes(daily, TOLD, { ...MERGED, text: 'The branch is', streaming: true });
    await d.restarts(true);
    const read = () => d.asked.at(-1)!.question.messages.map(({ id, by, text }) => [id, by, text]).slice(2);
    const before = [['asks', 'agent', NEEDS(ASK)], [daily.id, 'other', daily.text], ['told', 'other', TOLD.text]];
    expect([d.asked.length, read()]).toEqual([1, before]);
    d.says((say) => [item(say(ASK))]);
    await d.writes(MERGED);
    expect([d.asked.length, read()]).toEqual([2, [...before, ['merged', 'agent', MERGED.text]]]);
  });

  it('reads the newest message too when T3 holds on to a run that is long over', async () => {
    const d = await shop(where, false);
    await d.writes(TOLD, { ...MERGED, streaming: true });
    const { now } = Date;
    vi.spyOn(Date, 'now').mockImplementation(() => now() + 11 * 60_000);
    await d.restarts(true);
    expect(d.asked.at(-1)?.question.messages.at(-1)).toMatchObject({ id: 'merged', text: MERGED.text });
  });

  it('settles nothing with an answer that another inbox sent to another ask', async () => {
    const d = await shop(where);
    d.says((say) => [item(say(ASK))]);
    const { messageId } = forAsk(replyIds('reply', 'a card', 'a press', 'Yes, go on.'), 'an-ask-from-before');
    await d.writes(said(messageId, 'user', 'Yes, go on.', 8), said('goes-on', 'assistant', 'I go on with the header.', 9));
    expect(d.asked).toHaveLength(2);
    d.says((say) => ({ guesses: [{ guess: 1, is: 'settled', line: say('Yes, go on')[0] }] }));
    await d.passes();
    expect((await d.card()).status).toBe('open');
  });

  it('leaves what the person put off without a day to their own next words, whatever the agent writes', async () => {
    const answers = answerPlan();
    const d = await shop(where, true, ASKS, answers.readAnswer);
    d.says((say) => [item(say(ASK))]);
    const later = 'Not now, I will come back to it.';
    await d.writes(said('later', 'user', later, 8));
    expect(answers.asked).toHaveLength(1);
    answers.says({}, { moved: { 1: { words: later, day: '' } } });
    await d.writes(said('fine', 'assistant', 'Fine, nothing is needed until then.', 9));
    // Dusk looks at once after a start, and otherwise a minute after somebody's words were read.
    await d.restarts();
    expect(d.asked.at(-1)!.question.messages.at(-1)).toMatchObject({ id: 'fine' });
    d.says((say) => ({ guesses: [{ guess: 1, is: 'settled', line: say('Fine, nothing')[0] }] }));
    await d.passes();
    expect(await d.card()).toMatchObject({ status: 'open', items: [{ reading: { quote: ASK } }], keptBy: { quote: later } });
    await d.writes(said('go', 'user', 'Merge it now.', 10));
    answers.says({ 1: 'Merge it now.' });
    await vi.waitFor(async () => expect(await d.card()).toMatchObject({ status: 'done', resolutionNote: 'Merge it now.' }));
  });

  it('leaves the cards as the rules made them while no plan may read, and rings at once', async () => {
    const d = await shop(where, false);
    const { id } = await d.card();
    expect(await d.card()).toMatchObject({ status: 'open', items: [{ ask: ASK }] });
    expect(d.inbox.alerts).toEqual([id]);
  });
});

it('closes without a sound what was no ask at all, sends what somebody typed there meanwhile, and lets nobody press a default unseen', async () => {
  const d = await shop('a paired machine', true, IN_WORDS);
  d.says(() => ({ guesses: [{ guess: 1, is: 'no ask', line: 0 }] }));
  await vi.waitFor(async () => expect(await d.card()).toMatchObject({ status: 'done', resolutionNote: 'no_operator_action_needed' }));
  await d.passes();
  expect(d.inbox.alerts).toEqual([]);
  const { id, askMessageId: expectedAskMessageId } = await d.card();
  const post = (what: string, body: object) => d.inbox.call('POST', `/cards/${encodeURIComponent(id)}/${what}`, { clientRequestId: randomUUID(), expectedAskMessageId, ...body });
  const decide = (...decisions: object[]) => post('decide', { decisions: decisions.map((one, index) => ({ index, expectedPriorAnsweredAt: null, ...one })) });
  for (const press of [() => post('take-default', {}), () => decide({ choice: 'default' }), () => decide({ choice: 'approve' })]) {
    expect(await press()).toMatchObject({ status: 409, body: { error: expect.stringContaining('closed because nothing on it waits for you any more') } });
  }
  expect(d.t3!.state.answers).toEqual([]);
  expect(await post('reply', { message: 'Merge it after lunch.' })).toMatchObject({ status: 200, body: { ok: true, keptOpen: false, askSuperseded: false } });
  expect(await decide({ choice: 'override', overrideText: 'Not before three.' })).toMatchObject({ status: 200, body: { ok: true } });
  // The agent does not wait for it any more, so the words say what they are about.
  const about = `shop: [Re: The page is ready. ${ASK}]`;
  expect(d.t3!.state.answers.map((text) => `shop: ${withoutReplyContext(text.replace(/^shop: /, ''))}`)).toEqual([`${about}\n\nMerge it after lunch.`, `${about}\n\nNot before three.`]);
  expect((await d.card()).status).toBe('done');
});

it('tells of all that a machine brings with one alert, once each ask of it is read', async () => {
  const t3 = await anotherMachine();
  const plan = askPlan();
  const pages = ['One', 'Two', 'Three'];
  for (const page of pages) {
    t3.hold(listed(page, `Page ${page}`, { latestRunCompletedAt: at(3), updatedAt: at(3) }), [said(`task-${page}`, 'user', 'Do the page.', 0), said(`asks-${page}`, 'assistant', `It is ready.\n\nShall I publish page ${page}?`, 3)]);
  }
  const d = await dusk(t3, undefined, {}, undefined, { readAsk: plan.readAsk });
  const read = async (count: number) => vi.waitFor(() => expect(plan.asked).toHaveLength(count), { timeout: 5000 });
  await read(2);
  plan.says((say) => [item(say('Shall I publish'))], 0);
  await read(3);
  plan.says(() => ({ guesses: [{ guess: 1, is: 'no ask', line: 0 }] }), 1);
  await d.sync.syncNow(true);
  await later();
  expect(d.alerts).toEqual([]);
  plan.says((say) => [item(say('Shall I publish'))], 2);
  await vi.waitFor(() => expect(d.alerts).toHaveLength(1), { timeout: 5000 });
  await d.sync.syncNow(true);
  await later();
  expect(d.alerts).toHaveLength(1);
  expect(JSON.parse(String(vi.mocked(webpush.sendNotification).mock.lastCall![1])).title).toBe('Studio: 2 cards need you');
});

it('sends no answer that was read before when the plan has read the message anew', { timeout: 60_000 }, async () => {
  const d = await shop('a paired machine', true, SIGN);
  d.says(READS);
  await vi.waitFor(async () => expect((await d.card()).askReading).toBeDefined());
  const shown = await d.card();
  await d.writes({ ...TOLD, text: 'The printer is back on Monday.' }, said('noted', 'assistant', 'Good to know.', 9));
  expect(d.asked).toHaveLength(2);
  // This time the plan leaves the first colour out, so the first button says another one.
  d.says((say) => ({ title: 'The sign for the window', items: READS(say).items.map((one) => ({ ...one, answers: one.answers.slice(-1) })) }));
  await vi.waitFor(async () => expect((await d.card()).items[0].reading!.answers).toMatchObject([{ says: 'blue' }]));
  expect(await d.decideOn(shown, { index: 0, choice: 'offered', offered: 0 })).toBe('409: Question 1 offers other answers by now. Pick one again.');
  expect(d.sent()).toEqual([]);
  expect(await d.decide({ index: 0, choice: 'offered', offered: 0 })).toBe('sent');
  expect(d.sent().map(withoutReplyContext)).toEqual(['[Re: Which colour, red or blue?]\n\n1. blue']);
});

describe('a list of which the plan reads each question', { timeout: 60_000 }, () => {
  const YES_NO = [{ says: 'yes', effect: 'here' as const }, { says: 'no', effect: 'here' as const }];
  const LIST = (first: string, second = 'Which colour, red or blue?'): Said => ({ ...ASKS, text: `NEEDS YOU\nNeeds operator:\n1. ${first}\n2. ${second}\nDefault: wait` });
  const RED_BLUE = ['red', 'blue'].map((says) => ({ says, effect: 'here' as const }));
  const colour = (say: At) => item(say('Which colour'), { guesses: [2], ask: 'Which colour gets the sign?', answers: RED_BLUE });
  const readsIt = async (list: Said, reads: (say: At) => ReturnType<typeof item>[]) => {
    const d = await shop('a paired machine', true, list);
    const before = await d.card();
    d.says(reads);
    await vi.waitFor(async () => expect((await d.card()).askReading).toBeDefined());
    return { d, before };
  };

  it('sends what was typed to all of one with its words when the card shows its parts by then', async () => {
    const SIGN = 'Pick the photo for the door sign, and tell me the opening hours for it.';
    const { d, before } = await readsIt(LIST(SIGN), (say) => [
      item(say(SIGN), { guesses: [1], part: 'Pick the photo for the door sign', ask: 'Which photo gets the sign?' }),
      item(say(SIGN), { part: 'tell me the opening hours for it', ask: 'Which opening hours stand on it?' }), colour(say),
    ]);
    expect(await d.decideOn(before, { index: 0, choice: 'override', overrideText: 'The one with the door, and 9 to 18.' })).toBe('sent');
    expect(await d.decideOn(before, { index: 1, choice: 'override', overrideText: 'Red.' })).toBe('sent');
    expect(d.sent().map((text) => text.split('\n').at(-1))).toEqual([`1, “${SIGN}”: Answer: The one with the door, and 9 to 18.`, '2. Answer: Red.']);
  });

  it('asks once more before a yes sets off what the agent wrote below its question and the plan left out', async () => {
    const { d } = await readsIt(LIST('Switch the shop to the new price list?\n   I then send it to all 400 subscribers.'), (say) => [
      item(say('Switch the shop'), { guesses: [1], ask: 'Shall the shop get the new prices?', about: 'The list has the spring prices.', answers: YES_NO }), colour(say),
    ]);
    const { reading }: NeedsOperatorItem = (await d.card()).items[0];
    expect(reading).toMatchObject({ about: 'The list has the spring prices.', wrote: 'I then send it to all 400 subscribers.' });
    expect(reading!.answers.map(({ confirm }) => confirm)).toEqual([true, false]);
    expect(await d.decide({ index: 0, choice: 'offered', offered: 0 })).toMatch(/^400: .*second press/);
    expect(d.sent()).toEqual([]);
    expect(await d.decide({ index: 0, choice: 'offered', offered: 0, confirmed: true })).toBe('sent');
  });

  const FILES = 'Accept these files for the new page?';
  it.each([
    ['above their list', LIST(FILES).text.replace('operator:', 'operator: Two things for the staff login:')],
    ['between them', `NEEDS YOU\nNeeds operator: ${FILES} The staff login stays as it is. And which colour, red or blue?\nDefault: wait`],
  ])('takes one press for each when a sign-in is only named %s', async (where, text) => {
    const { d, before } = await readsIt({ ...ASKS, text }, (say) => [
      item(say(FILES), { guesses: [1], answers: YES_NO }), item(say('colour, red'), { guesses: [where === 'between them' ? 1 : 2], answers: RED_BLUE }),
    ]);
    // The rules take the whole card for an access then.
    expect(before.kind).toBe('auth_grant');
    const { items }: InboxCard = await d.card();
    expect(items.map(({ reading }) => reading!.answers.map(({ confirm }) => confirm))).toEqual([[false, false], [false, false]]);
    expect(await d.decide({ index: 0, choice: 'offered', offered: 0 })).toBe('sent');
  });
});

it('says which question changed when the agent gave it no number', { timeout: 60_000 }, async () => {
  const d = await shop('this computer');
  d.says((say) => [item(say(ASK), { guesses: [1], ask: 'Merge it?', answers: [{ says: 'yes', effect: 'here' }] })]);
  await vi.waitFor(async () => expect((await d.card()).askReading).toBeDefined());
  const now = new Date().toISOString();
  d.holds({ ...ASKS, text: NEEDS('Merge both branches?'), createdAt: now, updatedAt: now });
  expect(await d.decide({ index: 0, choice: 'offered', offered: 0 })).toBe('409: Question 1 changed meanwhile. Look at it again before you send.');
  expect(d.sent()).toEqual([]);
});

it('shows and sends a link by its words where the history reader hides its address', { timeout: 60_000 }, async () => {
  const LINK = '[SHOP-1](https://linear.[masked:high-entropy])';
  const d = await shop('this computer', true, { ...ASKS, text: `The shop is ready. Shall I close ${LINK} too?\n\nNEEDS YOU\nNeeds operator:\n1. Shall I merge ${LINK} at noon?\n2. Shall I order the frame of ${LINK}?\nDefault: I leave ${LINK} open` });
  const before: InboxCard = await d.card();
  const YES = [{ says: 'yes', effect: 'here' as const }];
  d.says((say) => [
    item(say('Shall I close'), { ask: 'Shall the agent close the ticket of the shop?', answers: YES }),
    item(say('Shall I merge'), { guesses: [1], ask: 'Shall the branch of the shop go in at noon?', answers: YES }),
    item(say('Shall I order'), { guesses: [2], ask: 'Shall the agent order the frame?', answers: YES, default: [{ lines: say('I leave'), effect: 'here' }] }),
  ]);
  await vi.waitFor(async () => expect((await d.card()).askReading).toBeDefined());
  const shown: InboxCard = await d.card();
  expect(JSON.stringify([before, shown])).not.toContain('[masked:');
  expect(shown.items.map(({ reading }) => reading!.quote)).toEqual(['Shall I merge SHOP-1 at noon?', 'Shall I order the frame of SHOP-1?', 'Shall I close SHOP-1 too?']);
  expect(shown.items[1].reading!.default).toMatchObject({ does: 'I leave SHOP-1 open', says: 'Go with your default: I leave SHOP-1 open' });
  // What is stored has the words as the history reader gave them, and a page can tell those of the plan from those of the agent.
  expect(d.inbox.store.getCardById(shown.id)!.items[0].ask).toContain(LINK);
  expect(shown.items[0].sourceHash).not.toBe(before.items[0].sourceHash);

  // Words beside the questions name these by their marks. An older page or a phone has only the words that it shows.
  const inWords = ({ ask, context, defaultAction, hasDefault, reversible, deadlinePkt }: NeedsOperatorItem): NeedsOperatorItem => ({ ask, context, defaultAction, hasDefault, reversible, deadlinePkt });
  expect(await d.reply({ ...before, items: before.items.map((one) => ({ ...inWords(one), ask: one.ask.replace('SHOP-1', 'SHOP-2') })) }, 'Which branch is it?')).toMatch(/^409: /);
  expect(await d.reply({ ...before, items: before.items.map(inWords) }, 'Which branch is it?')).toBe('sent');
  expect(await d.reply(shown, 'And who made it?')).toBe('sent');
  expect(await d.decideOn(before, { index: 0, choice: 'override', overrideText: 'Yes, at noon.' })).toBe('sent');
  expect(await d.decideOn(shown, { index: 1, choice: 'offered', offered: 'default', confirmed: true, expectedItemHash: 'other words' })).toMatch(/^409: /);
  expect(await d.decideOn(shown, { index: 1, choice: 'offered', offered: 'default', confirmed: true })).toBe('sent');
  expect(await d.decideOn(shown, { index: 2, choice: 'offered', offered: 0 })).toBe('sent');
  expect(d.sent().map(withoutReplyContext)).toEqual([
    expect.stringMatching(/Which branch is it\?$/), expect.stringMatching(/And who made it\?$/), expect.stringMatching(/^1\. Answer: Yes, at noon\.$/m),
    '[Re: Shall I order the frame of SHOP-1?]\n\n2. Go with your default: I leave SHOP-1 open', 'On “Shall I close SHOP-1 too?”: Yes.',
  ]);
  expect(d.sent().join()).not.toContain('masked');
});
