import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withoutReplyContext } from '@dusk/shared/reply-context';
import type { AskRead, NeededItem } from '@dusk/shared/types';
import { hashDecisionItem } from '../services/decisions.js';
import type { InboxCard } from '../types.js';
import { lines, onALinkedMachine, onThisComputer, SIDES, talk, type Point, type Side } from './fixtures/both-sides.js';

vi.mock('../collectors/health.js', async () => (await import('./fixtures/quiet-sources.js')).quietHealth());
vi.mock('../collectors/trackers.js', async () => (await import('./fixtures/quiet-sources.js')).quietTrackers('2026-12-24'));
vi.mock('../services/push.js', async (original) => ({ ...(await original<object>()), ...(await import('./fixtures/quiet-sources.js')).quietPush() }));

const DAY = 'Pick the day for the Northwind workshop, Tuesday or Thursday.';
const DAY_AGAIN = 'Which day for the Northwind workshop: Tuesday or Thursday?';
const LIST = 'Approve the new price list before it goes to print.';
const LIST_AGAIN = 'The new price list still waits for your approval, so that we can print it.';
const LOGO = 'Say which logo the summer page gets.';
const [COLOUR, COLOUR_AGAIN] = ['Say "blue" or "green" for the header.', 'Answer with "blue" or "green", the header waits for it.'];

let side: Side;
const { all, waiting, asks, only, agent, reports, saysNext, types, request, post, decides, closes, snoozes } = talk(() => side);
/** The scenes below happen here. */
const happens = (make: () => Promise<Side>) => {
  beforeEach(async () => { side = await make(); });
  afterEach(() => side.end());
};

describe.each(SIDES)('the card of what an agent asks while it goes on, %s', { timeout: 60_000 }, (_where, make) => {
  happens(make);

  it('stays the same from report to report, whatever the words', async () => {
    await reports([DAY, LIST]);
    const first = only();
    expect(first).toMatchObject({ status: 'open', priority: 'normal', kind: 'decision', items: [{ ask: DAY }, { ask: LIST }] });
    await reports([DAY_AGAIN, LIST_AGAIN]);
    expect(only()).toMatchObject({ id: first.id, askCreatedAt: first.askCreatedAt, items: [{ ask: DAY_AGAIN }, { ask: LIST_AGAIN }] });
    expect(all()).toHaveLength(1);
  });

  it('changes nothing when it is read again, also after a restart', async () => {
    await reports([DAY, LIST]);
    await reports([DAY_AGAIN, LIST_AGAIN]);
    const before = all();
    await side.read();
    await side.restart();
    expect(all()).toEqual(before);
  });

  it('loses what is no longer asked, closes with nothing left, and opens again when it is asked again', async () => {
    await reports([DAY, LIST]);
    const { id } = only();
    await reports([LIST_AGAIN]);
    expect(only()).toMatchObject({ id, items: [{ ask: LIST_AGAIN }] });
    await reports([]);
    expect(all()).toMatchObject([{ id, status: 'done', resolutionNote: 'superseded_in_t3' }]);
    const again = await reports([LIST]);
    expect(only()).toMatchObject({ id, status: 'open', askMessageId: again, items: [{ ask: LIST }] });
  });

  it('stays snoozed with the same questions, and comes back with a new one', async () => {
    await reports([DAY, LIST]);
    const { id } = only();
    await snoozes(only());
    await reports([DAY_AGAIN, LIST_AGAIN]);
    expect(only()).toMatchObject({ id, status: 'snoozed', items: [{ ask: DAY_AGAIN }, { ask: LIST_AGAIN }] });
    await reports([LIST, LOGO]);
    expect(only()).toMatchObject({ id, status: 'open', items: [{ ask: LIST }, { ask: LOGO }] });
  });

  it.each(['no_operator_action_needed', 'asked_again_later', 'agent_wrote: The day is set.', 'Tuesday it is.', 'operator_confirmed'])(
    'stays closed when a plan has read its message and closed it with "%s", until a later report asks again', async (resolutionNote) => {
      await reports([DAY, LIST]);
      const { id, metadata } = only();
      const at = new Date().toISOString();
      side.dusk.store.updateCardStatus(id, 'done', { resolutionNote, resolvedAt: at });
      side.dusk.store.updateCardMetadata(id, { ...metadata, closedByReading: { at } });
      for (const again of [side.read, side.restart, side.read]) {
        await again();
        expect(all()).toMatchObject([{ id, status: 'done', resolutionNote }]);
      }
      await reports([DAY_AGAIN, LIST_AGAIN]);
      expect(asks()).toEqual([[DAY_AGAIN, LIST_AGAIN]]);
    });

  it('leaves out what was answered on it until the agent has read that and asks again', async () => {
    await reports([DAY, LIST]);
    const card = only();
    const run = side.turn();
    await decides(card, DAY, 'Tuesday.');
    const answered = side.turn();
    // The agent was in the middle of a run, and T3 gives it the answer after that.
    await reports([DAY_AGAIN, LIST_AGAIN], { to: run });
    expect(only()).toMatchObject({ id: card.id, items: [{ ask: LIST_AGAIN }] });
    // What is left takes its answer, which says what it is for, because the message asks two things.
    await post(only(), 'reply', { message: 'Not yet, two prices are wrong.', markDone: false });
    expect(withoutReplyContext(side.sent().at(-1)!)).toBe(`[Re: ${LIST_AGAIN}]\n\nNot yet, two prices are wrong.`);
    await reports([DAY, LIST], { to: run });
    expect(only()).toMatchObject({ id: card.id, items: [{ ask: LIST }] });
    await reports([DAY_AGAIN, LIST_AGAIN], { to: answered });
    expect(only()).toMatchObject({ id: card.id, items: [{ ask: DAY_AGAIN }, { ask: LIST_AGAIN }] });
  });

  it.each<[string, (card: InboxCard) => Promise<unknown>]>([
    ['one by one', async (card) => { await decides(card, LIST); await decides(card, DAY, 'Tuesday.'); }],
    ['in one go', (card) => post(card, 'decide', { decisions: ['Tuesday.', 'Print it.'].map((overrideText, index) => ({ index, choice: 'override', overrideText })) })],
    ['with its defaults', (card) => post(card, 'take-default', {})],
  ])('stays closed with what was answered %s, until the agent has read that', async (_how, answers) => {
    const points: Point[] = [[DAY, 'Tuesday.'], [LIST, 'Print it on Friday.']];
    await reports(points);
    const run = side.turn();
    const { id } = only();
    await answers(only());
    expect(all()).toMatchObject([{ id, status: 'done' }]);
    expect(side.sent().every((text) => text.startsWith('[Re: '))).toBe(true);
    const answered = side.turn();
    await reports([[DAY_AGAIN, 'Tuesday.'], [LIST_AGAIN, 'Print it on Friday.']], { to: run });
    expect(asks()).toEqual([]);
    await reports(points, { to: answered });
    expect(asks()).toEqual([[DAY, LIST]]);
  });

  it('stays closed as the person closed it, and only what is new makes another', async () => {
    await reports([DAY, LIST]);
    const card = only();
    await closes(card);
    await reports([DAY_AGAIN, LIST_AGAIN]);
    expect(asks()).toEqual([]);
    await reports([DAY, LIST, LOGO]);
    expect(only()).toMatchObject({ items: [{ ask: LOGO }] });
    expect(only().id).not.toBe(card.id);
    expect(side.dusk.store.getCardById(card.id)).toMatchObject({ status: 'done', resolutionNote: 'marked_done_in_inbox', items: [{ ask: DAY }, { ask: LIST }] });
    // The new one goes on like the first.
    const { id } = only();
    await reports([DAY_AGAIN, LIST_AGAIN, LOGO]);
    expect(only()).toMatchObject({ id, items: [{ ask: LOGO }] });
  });

  it('hides no question about another thing in nearly the same words, once it was closed', async () => {
    await reports(['Approve the production deploy.']);
    await closes(only());
    await reports(['Approve the production deploy rollback.']);
    expect(asks()).toEqual([['Approve the production deploy rollback.']]);
  });

  it('stays open beside the reports when its closing was undone, as one card', async () => {
    await reports([DAY, LIST]);
    const card = only();
    await closes(card);
    await post(all()[0], 'status', { status: 'open' });
    await side.read();
    expect(only()).toMatchObject({ id: card.id, status: 'open' });
    await reports([DAY_AGAIN, LIST_AGAIN]);
    expect(only()).toMatchObject({ id: card.id, items: [{ ask: DAY_AGAIN }, { ask: LIST_AGAIN }] });
  });

  it('closes with words typed in T3, and opens again when the agent asks once more after them', async () => {
    await reports([LIST]);
    const card = only();
    const run = side.turn();
    const typed = await types('The price list is fine, print it.');
    expect(all()).toMatchObject([{ id: card.id, status: 'done', resolutionNote: 'answered_in_t3' }]);
    await reports([LIST_AGAIN], { to: run });
    expect(asks()).toEqual([]);
    await reports([LIST], { to: typed });
    expect(only()).toMatchObject({ id: card.id, items: [{ ask: LIST }] });
  });

  it('is there however much the agent says after it, and takes any answer', async () => {
    await reports([[DAY, 'Tuesday.'], LIST]);
    const card = only();
    for (let i = 1; i <= 90; i += 1) {
      await side.say('assistant', 'agent', `Page ${i} is in.`);
      if (i % 30 === 0) await side.read();
    }
    expect(only()).toMatchObject({ id: card.id, status: 'open' });
    await decides(only(), LIST);
    expect(side.dusk.store.getCardById(card.id)?.status).toBe('open');
    await post(only(), 'decide', { decisions: [{ index: 0, choice: 'default' }] });
    expect(side.dusk.store.getCardById(card.id)?.status).toBe('done');
    expect(side.sent().map((text) => withoutReplyContext(text).split('\n')[0])).toEqual([`[Re: ${LIST}]`, `[Re: ${DAY}]`]);
  });
});

describe.each(SIDES)('the day on which a question is needed, once a plan has read it, %s', { timeout: 60_000 }, (_where, make) => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-01T09:00:00.000Z'), shouldAdvanceTime: true }); });
  happens(make);
  afterEach(() => { vi.useRealTimers(); });

  const [THURSDAY, WORDS] = ['2026-12-03', 'The workshop can wait until Thursday.'];
  /** A plan has read of the only card when its first question is needed. */
  const reads = (more: Partial<NeededItem> = {}, needsYou = true) => {
    const { id, askMessageId, items, metadata } = only();
    const day: NeededItem = {
      is: 'from', day: THURSDAY, at: null, quote: WORDS, messageId: askMessageId!, saidBy: 'agent', deadlinePkt: null, deadlineAt: null, itemHash: hashDecisionItem(items[0]), ...more };
    const askRead: AskRead = { askMessageId: askMessageId!, at: new Date().toISOString(), by: 'Claude', needsYou, needed: { 0: day } };
    side.dusk.store.updateCardMetadata(id, { ...metadata, askRead });
    expect(days()).toEqual([[DAY, more.takenBack ? undefined : THURSDAY], [LIST, undefined]]);
  };
  const days = () => only().items.map((item) => [item.ask, item.needed?.day]);
  const NO_DAYS = [[LIST_AGAIN, undefined], [DAY_AGAIN, undefined]];

  it('stays with the question from report to report until a plan has read the next one', async () => {
    await reports([DAY, LIST], { words: `The import goes on. ${WORDS}` });
    reads();
    await reports([LIST_AGAIN, DAY_AGAIN], { words: 'Half of it is in.\n\n**The workshop** can wait until Thursday.' });
    for (const again of [side.read, side.restart, side.read]) {
      await again();
      expect(days()).toEqual([[LIST_AGAIN, undefined], [DAY_AGAIN, THURSDAY]]);
    }
  });

  it('goes when the next report does not say it, says it on another day, or asks something else', async () => {
    for (const [words, hours, points, expected] of [
      ['Half of it is in.', 1, [LIST_AGAIN, DAY_AGAIN], NO_DAYS],
      [WORDS, 24, [LIST_AGAIN, DAY_AGAIN], NO_DAYS],
      [WORDS, 1, [LIST_AGAIN, LOGO], [[LIST_AGAIN, undefined], [LOGO, undefined]]],
    ] as const) {
      await reports([DAY, LIST], { words: WORDS });
      reads();
      side.passes(hours * 60);
      await reports([...points], { words });
      expect(days()).toEqual(expected);
    }
  });

  it('stays when another message says it, and stays away when the person took it back', async () => {
    const said = await types('Ask me about the workshop on Thursday.');
    await reports([DAY, LIST]);
    reads({ saidBy: 'person', messageId: said, quote: 'on Thursday' });
    side.passes(24 * 60);
    await reports([LIST_AGAIN, DAY_AGAIN]);
    expect(days()).toEqual([[LIST_AGAIN, undefined], [DAY_AGAIN, THURSDAY]]);
    await reports([DAY, LIST]);
    reads({ takenBack: true });
    await reports([LIST_AGAIN, DAY_AGAIN]);
    expect(days()).toEqual(NO_DAYS);
    expect(only().metadata.askRead).toMatchObject({ askMessageId: only().askMessageId, needed: { 1: { day: THURSDAY, takenBack: true } } });
  });

  it('is none where a plan read that, though the rules find one, until the agent asks in other words', async () => {
    const PRINT = (ask: string): Point => [ask, 'I print it on Friday at 18:00.'];
    const times = () => only().items.map(({ ask, deadlineAt }) => [ask, Boolean(deadlineAt)]);
    await reports([DAY, PRINT(LIST)]);
    expect(times()).toEqual([[DAY, false], [LIST, true]]);
    const { id, askMessageId, items, metadata } = only();
    const askRead: AskRead = { askMessageId: askMessageId!, at: new Date().toISOString(), by: 'Claude', needsYou: true, needed: {}, undated: { 1: hashDecisionItem(items[1]) } };
    side.dusk.store.updateCardMetadata(id, { ...metadata, askRead });
    expect(times()).toEqual([[DAY, false], [LIST, false]]);
    await reports([PRINT(LIST), DAY]);
    for (const again of [side.read, side.restart, side.read]) {
      await again();
      expect(times()).toEqual([[LIST, false], [DAY, false]]);
    }
    await reports([PRINT(LIST_AGAIN), DAY]);
    expect(times()).toEqual([[LIST_AGAIN, true], [DAY, false]]);
  });

  it('leaves a card quiet of which a plan read that nothing waits, unless a question is new', async () => {
    await reports([DAY, LIST]);
    reads({}, false);
    await reports([LIST_AGAIN, DAY_AGAIN]);
    expect(only().metadata.askRead).toMatchObject({ needsYou: false });
    await reports([LIST, DAY, LOGO]);
    expect(only().metadata.askRead).toMatchObject({ needsYou: true });
  });
});

describe.each(SIDES)('a question that the agent stops for, %s', { timeout: 60_000 }, (_where, make) => {
  happens(make);

  it('takes over the card of the report, also a snoozed one, and is no quiet one', async () => {
    await reports([DAY, LIST]);
    const card = only();
    await snoozes(card);
    await agent('NEEDS YOU', [DAY_AGAIN]);
    expect(only()).toMatchObject({ id: card.id, status: 'open', items: [{ ask: DAY_AGAIN }] });
    expect(only().metadata.closingState).not.toBe('RUNNING');
    expect(all()).toHaveLength(1);
  });

  it('is not asked a second time by the reports after it', async () => {
    await agent('NEEDS YOU', [DAY]);
    const card = only();
    const run = side.turn();
    await reports([DAY_AGAIN]);
    await reports([DAY, LOGO]);
    expect(asks()).toEqual([[DAY], [LOGO]]);
    expect(waiting()[0].id).toBe(card.id);
    await decides(card, DAY, 'Tuesday.');
    const answered = side.turn();
    await reports([DAY_AGAIN, LOGO], { to: run });
    expect(asks()).toEqual([[LOGO]]);
    await reports([DAY_AGAIN, LOGO], { to: answered });
    expect(asks()).toEqual([[DAY_AGAIN, LOGO]]);
  });

  it('takes the place of a report that names nothing of it, and leaves its card as it was', async () => {
    await reports([DAY, LIST]);
    const { id } = only();
    await agent('NEEDS YOU', [LOGO]);
    expect(asks()).toEqual([[LOGO]]);
    expect(only().id).not.toBe(id);
    expect(side.dusk.store.getCardById(id)).toMatchObject({ status: 'done', resolutionNote: 'asked_again_later', items: [{ ask: DAY }, { ask: LIST }] });
  });

  it('comes on a card of its own when a run failed, and the report stays', async () => {
    await reports([DAY, LIST]);
    const { id } = only();
    await saysNext('The import stopped.\n\nFAILED');
    expect(waiting().map((card) => [card.id === id, card.kind])).toEqual([[true, 'decision'], [false, 'failed_run']]);
  });

  it('stays when the agent ends that very run with it, as one card, and goes once it is done without it', async () => {
    const run = await side.say('user', 'agent', 'Go on.');
    await agent('NEEDS YOU', [DAY], { to: run });
    const card = only();
    await agent('DONE', [DAY_AGAIN], { to: run });
    expect(all()).toMatchObject([{ id: card.id, status: 'open', priority: card.priority, items: [{ ask: DAY }] }]);
    await agent('DONE', [], { to: run });
    expect(asks()).toEqual([]);
  });

  it.each<[string, string, () => Promise<unknown>]>([
    ['the person answered in T3', 'answered_in_t3', () => types('Green, please.')],
    ['a newer message of the agent asks the same', 'asked_again_later', () => agent('NEEDS YOU', [COLOUR_AGAIN, LOGO])],
    ['a newer message of the agent asks something else', 'asked_again_later', () => agent('NEEDS YOU', [LOGO])],
    ['the agent is done without it', 'superseded_in_t3', () => agent('DONE', [], { to: side.turn() })],
  ])('says why it closed: %s', async (_why, resolutionNote, goesOn) => {
    await agent('NEEDS YOU', [COLOUR]);
    const { id } = only();
    await goesOn();
    expect(side.dusk.store.getCardById(id)).toMatchObject({ status: 'done', resolutionNote });
  });

  it('stays when a question of the report beside it is answered', async () => {
    await agent('NEEDS YOU', [DAY]);
    await reports([LOGO, LIST]);
    const run = side.turn();
    await decides(waiting()[1], LOGO, 'The new one.');
    await reports([LIST_AGAIN], { to: run });
    expect(asks()).toEqual([[DAY], [LIST_AGAIN]]);
  });
});

describe.each(SIDES)('what an agent asks when it is done, %s', { timeout: 60_000 }, (_where, make) => {
  happens(make);

  it('waits quietly, and goes on in other words, also with what a report asks', async () => {
    await agent('DONE', [LIST]);
    const card = only();
    expect(card).toMatchObject({ status: 'open', priority: 'low' });
    await agent('DONE', [LIST_AGAIN, DAY]);
    expect(only()).toMatchObject({ id: card.id, priority: 'low', items: [{ ask: LIST_AGAIN }, { ask: DAY }] });
    await reports([LIST, LOGO]);
    expect(only()).toMatchObject({ id: card.id, priority: 'normal', items: [{ ask: LIST }, { ask: LOGO }] });
    await agent('DONE', [LOGO]);
    expect(only()).toMatchObject({ id: card.id, priority: 'low', items: [{ ask: LOGO }] });
    await agent('NEEDS YOU', [LOGO, DAY_AGAIN]);
    expect(only()).toMatchObject({ id: card.id, items: [{ ask: LOGO }, { ask: DAY_AGAIN }] });
    expect(only().priority).not.toBe('low');
    expect(all()).toHaveLength(1);
  });

  it('does not leave with a report that needs nothing', async () => {
    await agent('DONE', [LIST]);
    const { id } = only();
    await reports([]);
    expect(only().id).toBe(id);
  });
});

describe.each(SIDES)('what an agent stopped for and asks again when it is done, %s', { timeout: 60_000 }, (_where, make) => {
  happens(make);

  it('is on the list once, until the agent stops for something else', async () => {
    await agent('NEEDS YOU', [LIST]);
    const { id, priority } = only();
    expect(priority).not.toBe('low');
    await agent('DONE', [LIST]);
    expect(only()).toMatchObject({ id, priority });
    await agent('NEEDS YOU', [LOGO]);
    expect(asks()).toEqual([[LOGO]]);
    expect(side.dusk.store.getCardById(id)).toMatchObject({ status: 'done', resolutionNote: 'asked_again_later' });
    await side.restart();
    expect(asks()).toEqual([[LOGO]]);
  });

  it.each<[string, (card: InboxCard) => Promise<unknown>]>([
    ['answered on its card', (card) => decides(card, LIST)],
    ['closed by hand', closes],
    ['answered in T3', () => types('Yes, print it.')],
  ])('does not come back once it was %s', async (_how, deals) => {
    await agent('NEEDS YOU', [LIST]);
    await agent('DONE', [LIST]);
    await deals(only());
    await agent('NEEDS YOU', [LOGO]);
    expect(asks()).toEqual([[LOGO]]);
  });
});

describe.each(SIDES)('a draft that an agent hands over without stopping, %s', { timeout: 60_000 }, (_where, make) => {
  happens(make);

  const [YES, YES_AGAIN] = ['Approve the draft for Dana Reyes above.', 'Say whether the shorter text can go out.'];
  const [LONG, SHORT] = ['Dear Dana,\n\nthe price list is ready, and so is the letter that goes with it.', 'Hi Dana, the price list is ready.'];
  const hands = (state: string, text: string, ask = YES, to = '') => agent(state, [ask], { to, words: `**Draft for Dana Reyes, email**\n${text}` });
  const texts = () => waiting().map((card) => card.metadata.draftBody ?? null);

  it.each([['RUNNING', 'normal'], ['DONE', 'low']])('has a card with its text under %s, which later messages leave alone', async (state, priority) => {
    await hands(state, LONG);
    const { id } = only();
    expect(only()).toMatchObject({ kind: 'outbound_draft', priority, items: [{ ask: YES }], metadata: { draftBody: LONG, draftContact: 'Dana Reyes' } });
    await reports([DAY]);
    await reports([]);
    await agent('DONE', [LIST]);
    expect(waiting().map((card) => [card.id === id, card.metadata.draftBody ?? null])).toEqual([[true, LONG], [false, null]]);
  });

  it.each(['NEEDS YOU', 'RUNNING', 'DONE'].flatMap((state) => [YES, YES_AGAIN].map((ask) => [state, ask])))(
    'gives way to its newer text, first under %s and then with "%s"', async (state, ask) => {
      await hands(state, LONG);
      for (const [next, text] of [['DONE', SHORT], ['RUNNING', LONG]]) {
        await hands(next, text, ask);
        expect(texts()).toEqual([text]);
      }
      const typed = await types('Can you make it shorter?');
      await hands('DONE', SHORT, YES, typed);
      expect(texts()).toEqual([SHORT]);
      await side.restart();
      expect(texts()).toEqual([SHORT]);
    });

  it('gives way to the text that the person asked for when the agent stopped with the first one', async () => {
    await hands('NEEDS YOU', LONG);
    const typed = await types('Can you make it shorter?');
    await hands('DONE', SHORT, YES, typed);
    expect(texts()).toEqual([SHORT]);
  });

  it.each(['NEEDS YOU', 'RUNNING', 'DONE'])('keeps its text when the agent asks for the yes again without it, first under %s', async (state) => {
    await hands(state, LONG);
    const { id } = only();
    await agent('DONE', [YES]);
    expect(only()).toMatchObject({ id, metadata: { draftBody: LONG } });
    await agent('DONE', [YES, LIST]);
    expect(waiting().map((card) => [card.items.map((item) => item.ask), card.metadata.draftBody ?? null])).toEqual([[[YES], LONG], [[LIST], null]]);
  });
});

describe.each(SIDES)('a day of reports, one an hour, %s', { timeout: 60_000 }, (_where, make) => {
  // T3 and Dusk go by one clock here, which starts at 14:00 PKT.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-01T09:00:00.000Z'), shouldAdvanceTime: true }); });
  happens(make);
  afterEach(() => { vi.useRealTimers(); });

  /** Four questions, each in words that change from hour to hour, with a default. Two of the defaults move on with the time. */
  const inTwoHours = (hour: number) => `${String((14 + hour + 2) % 24).padStart(2, '0')}:00 PKT`;
  const QUESTIONS: Record<string, { words: string[]; byDefault: (hour: number) => string }> = {
    day: { words: [DAY, DAY_AGAIN, 'The Northwind workshop still has no day. Tuesday or Thursday?'], byDefault: (hour) => `Tuesday at ${inTwoHours(hour)}.` },
    list: { words: [LIST, LIST_AGAIN, 'Price list: approve the new one, so that it can go to print.'], byDefault: () => 'Keep the old list.' },
    logo: { words: [LOGO, 'Which logo does the summer page get?'], byDefault: (hour) => `Take the old logo at ${inTwoHours(hour)}.` },
    tone: { words: ['Pick the tone of the April newsletter.', 'April newsletter: which tone?', 'The tone of the April newsletter is open. Please pick one.'], byDefault: () => 'Friendly.' },
  };

  it('stays one card at every hour, without what was answered or is no longer asked', async () => {
    const counted: [open: number, everFiled: number, questions: number][] = [];
    let id = '';
    let run = '';
    for (let hour = 0; hour < 24; hour += 1) {
      // The report of the ninth hour comes from the run that the answer waits for. From the tenth on the agent has read it.
      const asked = Object.keys(QUESTIONS).filter((name) => (name !== 'tone' || hour < 12) && (name !== 'list' || hour < 10));
      const points = asked.map((name): Point => [QUESTIONS[name].words[hour % QUESTIONS[name].words.length], QUESTIONS[name].byDefault(hour)]);
      await reports(points, hour === 9 ? { to: run } : {});
      const card = only();
      id ||= card.id;
      counted.push([waiting().filter((one) => one.id === id && one.status === 'open').length, all().length, card.items.length]);
      expect(card.items).toMatchObject(points.filter((_, i) => asked[i] !== 'list' || hour < 9).map(([ask, defaultAction]) => ({ ask, defaultAction })));
      // Each question has the time of its own default.
      expect(card.items.map((item) => Boolean(item.deadlineAt))).toEqual(card.items.map((item) => item.defaultAction.includes('PKT')));
      if (hour === 8) {
        run = side.turn();
        await decides(card, points[1][0], 'Print it.');
      }
      side.passes(60);
    }
    expect(counted).toEqual(Array.from({ length: 24 }, (_, hour) => [1, 1, hour < 9 ? 4 : hour < 12 ? 3 : 2]));
    expect(side.sent()).toHaveLength(1);
    await agent('DONE', []);
    expect(all()).toMatchObject([{ id, status: 'done' }]);
  });
});

describe('only on a linked machine', { timeout: 60_000 }, () => {
  let there: Awaited<ReturnType<typeof onALinkedMachine>>;
  happens(async () => (there = await onALinkedMachine()));

  it('takes no answer to a report that a newer one replaced meanwhile, and shows the newer one at once', async () => {
    await reports([DAY, LIST]);
    const card = only();
    there.t3.state.silent = true;
    await side.say('user', 'agent', 'Go on.');
    await side.say('assistant', 'agent', `Page 4 is in.\n\n${lines('RUNNING', [DAY_AGAIN, LIST])}`);
    const refused = await request(card, 'decide', { decisions: [{ index: 0, choice: 'override', overrideText: 'Tuesday.' }] });
    expect([refused.statusCode, refused.json().dispatchFailedBeforeDelivery]).toEqual([409, true]);
    expect(side.sent()).toEqual([]);
    expect(only()).toMatchObject({ id: card.id, items: [{ ask: DAY_AGAIN }, { ask: LIST }] });
    await decides(only(), DAY_AGAIN, 'Tuesday.');
    expect(side.sent().map(withoutReplyContext)).toEqual([`[Re: ${DAY_AGAIN}]\n\n1. Answer: Tuesday.`]);
  });

  it('takes an answer in words, but no plain yes, once the agent said more than T3 shows while the machine was away', async () => {
    await reports([[DAY, 'Tuesday.']]);
    await there.t3.stop();
    there.t3.goesOn(90);
    await there.t3.start();
    await there.dusk.online();
    await vi.waitFor(() => expect(only().buriedTurns).toBeGreaterThan(0), { timeout: 5000 });
    const refused = await request(only(), 'take-default', {});
    expect([refused.statusCode, refused.json().error]).toEqual([409, expect.stringContaining('answer in your own words')]);
    await decides(only(), DAY, 'Tuesday.');
    expect(side.sent().map(withoutReplyContext)).toEqual([`[Re: ${DAY}]\n\nTuesday.`]);
  });
});

describe('only on this computer', { timeout: 60_000 }, () => {
  let here: Awaited<ReturnType<typeof onThisComputer>>;
  happens(async () => (here = await onThisComputer()));

  it('takes no answer to words that the agent changed meanwhile, and none is lost', async () => {
    await reports([DAY, LIST]);
    const card = only();
    await side.say('user', 'agent', 'Go on.');
    await side.say('assistant', 'agent', `Page 4 is in.\n\n${lines('RUNNING', [DAY_AGAIN, LIST])}`);
    const refused = await request(card, 'decide', { decisions: [{ index: 0, choice: 'override', overrideText: 'Tuesday.' }] });
    expect([refused.statusCode, refused.json().dispatchFailedBeforeDelivery]).toEqual([409, true]);
    expect(side.sent()).toEqual([]);
    // What it asks in the same words still takes one.
    await decides(card, LIST);
    await side.read();
    expect(only()).toMatchObject({ id: card.id, items: [{ ask: DAY_AGAIN }] });
  });

  it('needs its thread read back no further than to its last report', async () => {
    await reports([DAY, LIST]);
    const { askCreatedAt } = only();
    await reports([DAY_AGAIN, LIST_AGAIN]);
    const { reportedAt } = only().metadata as { reportedAt: string };
    expect(only().askCreatedAt).toBe(askCreatedAt);
    expect(reportedAt > askCreatedAt).toBe(true);
    expect(here.dusk.store.oldestOpenT3Asks()).toEqual(new Map([['th-1', Date.parse(reportedAt)]]));
  });

  it('closes with a merged pull request, also when the next report has not heard of that', async () => {
    const MERGE = 'Please review and merge northwind/shop#12.';
    const tracks = (state: string) => here.t3.seedThread('th-1', 0, 'Alpha th-1', {
      extraPayload: { pullRequests: [{ repository: 'northwind/shop', number: 12, snapshot: { state } }] } });
    tracks('OPEN');
    await reports([MERGE]);
    const { id } = only();
    tracks('MERGED');
    await reports([MERGE]);
    await reports(['Merge northwind/shop#12.']);
    expect(all()).toMatchObject([{ id, status: 'done', resolutionNote: 'pr_merged' }]);
    // What is asked besides that shows.
    await reports([MERGE, LIST]);
    expect(only()).toMatchObject({ items: [{ ask: MERGE }, { ask: LIST }] });
  });

  const LISTED = ['NEEDS YOU', 'Needs operator:', `1. ${DAY}`, `2. ${LIST}`, 'Default: 1. Tuesday. 2. Print it on Friday.'].join('\n');
  it.each([['open', null, 1], ['done', 'Tuesday, and print it.', 0]])(
    'keeps one card for a message in which an earlier version read less, when that is %s', async (status, note, left) => {
      await side.say('assistant', 'agent', `Two things are open.\n\n${LISTED}`);
      await side.read();
      const { id } = only();
      here.dusk.store.db.prepare(`UPDATE cards SET fingerprint = 'an earlier one', items_json = '[]', title = 'x', summary = 'x', status = ?,
        resolution_note = ?, resolved_at = ? WHERE id = ?`).run(status, note, note && new Date().toISOString(), id);
      await side.restart();
      // One that is done is left as it was, whatever it said.
      expect(all()).toMatchObject([{ id, status, items: left ? [{ ask: DAY, defaultAction: 'Tuesday.' }, { ask: LIST, defaultAction: 'Print it on Friday.' }] : [] }]);
      expect(waiting()).toHaveLength(left);
    });
});

describe('in the quick reading of this computer', { timeout: 60_000 }, () => {
  happens(() => onThisComputer({ quick: true }));

  it('the card of the reports stays the same as well', async () => {
    await reports([DAY, LIST]);
    const { id } = only();
    await reports([DAY_AGAIN, LIST_AGAIN]);
    expect(all()).toMatchObject([{ id, status: 'open', items: [{ ask: DAY_AGAIN }, { ask: LIST_AGAIN }] }]);
  });
});
