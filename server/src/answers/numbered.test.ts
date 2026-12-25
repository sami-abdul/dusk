import { describe, expect, it } from 'vitest';
import { doneAnswerText } from '@dusk/shared/decision-policy';
import { itemPrefix } from '@dusk/shared/decisions';
import { movesAway } from '@dusk/shared/moves';
import type { NeedsOperatorItem } from '../types.js';
import { draftWentOut, numberedAnswers, onlyAnswer } from './numbered.js';
import { itemsOf } from './question.js';

const item = (ask: string, defaultAction = ''): NeedsOperatorItem =>
  ({ ask, defaultAction, hasDefault: Boolean(defaultAction), reversible: true, deadlinePkt: null });
const card = (items: NeedsOperatorItem[]) => ({ kind: 'decision' as const, items, summary: items[0].ask, recommendedDefault: null });
const FIVE = card([item('Which colour for the button?'), item('Shall I rename the folder?'), item('Which day for the workshop?'),
  item('Remove the old logo', 'I remove it'), item('How many seats?')]);
/** What a text settles, by the numbers of the items. */
const read = (text: string, asked = FIVE) => {
  const said = numberedAnswers(asked, text);
  return said && { isWhole: said.isWhole, ...Object.fromEntries([...said.settled].map(([index, words]) => [index + 1, words])) };
};

describe('Lines with the numbers of the items', () => {
  it.each([
    ['1. blue\n2. yes\n3. Tuesday\n4. ok\n5. 12'],
    ['1) blue\n2) yes\n3) Tuesday\n\n4) ok\n5) 12\n'],
    ['1: blue\n2: yes\r\n3: Tuesday\n4 - ok\n5.  12'],
    ['[Re: Which colour for the button?]\n\n1. blue\n2. yes\n3. Tuesday\n4. ok\n5. 12'],
    ['5. 12\n4. ok\n3. Tuesday\n2. yes\n1. blue'],
  ])('answers each of them: %j', (text) => {
    expect(read(text)).toEqual({ isWhole: true, 1: 'blue', 2: 'yes', 3: 'Tuesday', 4: 'ok', 5: '12' });
  });

  it('says nothing of a number that has no line', () => {
    expect(read('1. blue\n2. yes\n4. no\n5. 12')).toEqual({ isWhole: true, 1: 'blue', 2: 'yes', 4: 'no', 5: '12' });
  });

  it.each(['later', 'Later.', '?', 'which one do you mean?', 'tomorrow', 'not sure yet', 'let me think', "I'll do it tonight", 'I look at it', 'wait', 'hold', 'skip',
    'yes, but ask Dana first', 'yes, once the tests are green', 'maybe the blue one', 'see 2', 'same as 1', "I don't know", 'no idea', '...', '-', 'hmm', 'thanks',
    'explain why', 'status', 'sp\u00e4ter', 'morgen', 'demain', 'it still fails', 'not done', 'keep it open', 'the password is blue', 'default', 'Which day for the workshop',
  ])('leaves a line that is no plain answer to a plan: 3. %s', (words) => {
    expect(read(`1. blue\n3. ${words}`)).toEqual({ isWhole: false, 1: 'blue' });
  });

  it.each(['yes', 'accept on all', '1. blue\n2. yes\nthanks', 'Here you are:\n1. blue\n2. yes', '1. blue\n1. red', '1. blue\n6. yes', '1. blue 2. yes', '1 & 2: yes', '1.5 GB',
    '2 weeks', '> 1. blue\n2. yes', '1. blue\n2.', '', '1. Deploy 2. no\n3. Tuesday',
  ])('says nothing about a message that is more or less than such lines: %j', (text) => {
    expect(read(text)?.isWhole ?? false).toBe(false);
  });

  it('takes the day at the end of a line for no number', () => {
    expect(read('3. Not before Dec 31. Then the blue one.')).toEqual({ isWhole: false });
    expect(read('3. On Dec 31.')).toEqual({ isWhole: true, 3: 'On Dec 31.' });
    expect(read('3. at 10:30')).toEqual({ isWhole: true, 3: 'at 10:30' });
  });

  it('takes a bare yes for no more than a plan where the person has to do something themselves', () => {
    const asked = card([item('Sign in to the shop once'), item('Call the bank about the new card'), item('Could you upload the contract?'), item('Remove the old logo', 'I wait for you.')]);
    expect(read('1. ok\n2. yes\n3. sure\n4. ok', asked)).toEqual({ isWhole: false });
    expect(read('1. yes\n2. no', card([item('Shall I send the draft to Dana Reyes?'), item('May I sign in with the shared account?')]))).toEqual({ isWhole: true, 1: 'yes', 2: 'no' });
    expect(read('1. done\n2. done\n3. done', asked)).toEqual({ isWhole: true, 1: 'done', 2: 'done', 3: 'done' });
    expect(read('1. cancel it\n2. leave it', asked)).toEqual({ isWhole: true, 1: 'cancel it', 2: 'leave it' });
  });

  it('takes what the button "Done" writes, with the word that the agent asked for', () => {
    const asked = card([item('File the form at the tax office, then reply "filed".'), item('Sign in to the shop once and reply "done"'), item('Upload the contract, then say "it is up"')]);
    const lines = asked.items.map(({ ask }, index) => doneAnswerText(ask, `${index + 1}. `));
    expect(lines).toEqual(['1. Done: "filed"', '2. Done.', '3. Done: "it is up"']);
    expect(read(lines.join('\n'), asked)).toEqual({ isWhole: true, 1: 'Done: "filed"', 2: 'Done.', 3: 'Done: "it is up"' });
  });

  // The older words come from another computer whose Dusk was not updated yet.
  it.each(['1. Not now. Do not act on this yet.', '1. Defer for now. Do not act on this yet.'])('has a typed line win over what a button writes for the same number: %s', (defers) => {
    expect(read(`${defers}\n\n1. blue\n2. yes`)).toEqual({ isWhole: true, 1: 'blue', 2: 'yes' });
    // By itself it leaves its item open, and nobody needs to read it.
    expect(read(`${defers}\n\n2. yes`)).toEqual({ isWhole: true, 2: 'yes' });
    expect(numberedAnswers(FIVE, defers)).toMatchObject({ settled: new Map(), leftOpen: [0], held: [0], isWhole: true });
    expect(read(`1. blue\n${defers}`)).toBeNull();
  });

  it('takes "Not now" with a day for a move to that day, which nobody has to read', () => {
    const at = '2026-12-24T18:11:00.000Z';
    const until = 'Not now, I come back to this on Tuesday 29 December. Do not act on this yet.';
    const moved = { words: '', day: '2026-12-29', time: null };
    expect(numberedAnswers(FIVE, `1. blue\n3. ${until}`, at)).toEqual({ settled: new Map([[0, 'blue']]), moved: new Map([[2, moved]]), leftOpen: [2], held: [2], isWhole: true });
    // The only thing there is has no number.
    expect(numberedAnswers(card([item('Sign the lease')]), until, at)).toEqual({ settled: new Map(), moved: new Map([[0, moved]]), leftOpen: [0], held: [0], isWhole: true });
    expect(numberedAnswers(FIVE, until, at)).toBeNull();
    const withThanks = `${until}\r\n\r\nThank you!`;
    expect(numberedAnswers(card([item('Which colour?')]), withThanks, at)?.moved.get(0)).toEqual(moved);
    expect(numberedAnswers(FIVE, withThanks, at)).toBeNull();
    expect(numberedAnswers(card([item('Which colour?')]), `${withThanks}\nDo it now.`, at)).toBeNull();
    // What they typed for the same number counts more.
    expect(numberedAnswers(FIVE, `3. ${until}\n\n3. Thursday`, at)).toMatchObject({ settled: new Map([[2, 'Thursday']]), moved: new Map() });
  });

  describe('that move their item to another day', () => {
    const at = '2026-12-24T18:11:00.000Z';
    const moved = (text: string, asked = FIVE) => {
      const said = numberedAnswers(asked, text, at);
      return said && { settled: said.settled.size, leftOpen: said.leftOpen, moved: Object.fromEntries([...said.moved].map(([index, { day = null, time }]) => [index + 1, time ? `${day} ${time}` : day])) };
    };

    it('settle nothing, and count more than a button for the same item', () => {
      expect(moved('1. Move to Tuesday next week.\n2. Move to Tuesday next week.\n3. Move to 31 Dec.'))
        .toEqual({ settled: 0, leftOpen: [0, 1, 2], moved: { 1: null, 2: null, 3: '2026-12-31' } });
      expect(moved('1. blue\n2. not before Monday\n3. remind me on the 31st')).toEqual({ settled: 1, leftOpen: [1, 2], moved: {} });
    });

    it.each([['31 Dec.', '2026-12-31'], ['4 January', '2027-01-04'], ['Dec 31', '2026-12-31'], ['December 31st', '2026-12-31'], ['2027-02-01', '2027-02-01'],
      ['29 Dec at 9:30', '2026-12-29 09:30'], ['29 Dec 5 pm', '2026-12-29 17:00'],
    ])('have an exact date read by the rules: Move to %s', (date, day) => {
      expect(moved(`4. Move to ${date}`)?.moved).toEqual({ 4: day });
      expect(moved(`4. Please move it to ${date}!`)?.moved).toEqual({ 4: day });
      // The only thing there is needs no number.
      expect(moved(`Move to ${date}`, card([item('Sign the lease')]))?.moved).toEqual({ 1: day });
    });

    it('need no number for "it" where there is one item, also among other lines, and are left to a plan for anything else', () => {
      const lease = card([item('Sign the lease')]);
      expect(moved('Not this week, sorry.\n\nPlease move it to 31 Dec.', lease)).toEqual({ settled: 0, leftOpen: [0], moved: { 1: '2026-12-31' } });
      // What stands below the move can take it back.
      expect(['Move the standup to 31 Dec.', "Move the file to tomorrow's folder.", 'yes', 'Move it to 31 Dec.\nActually no, cancel it.'].filter((text) => moved(text, lease))).toEqual([]);
      expect(moved('Move it to 31 Dec.')).toBeNull();
    });

    it.each(['Tuesday', 'next week', 'Monday, 4 January, or later', '31 Dec or the day after', '24 Dec', '30 Feb'])('have no other day: Move to %s', (day) => {
      expect(moved(`4. Move to ${day}`)?.moved).toEqual({ 4: null });
    });

    it.each(['12 seats', 'the archive'])('are no move to a day: Move to %s', (place) => {
      expect(moved(`4. Move to ${place}`)?.moved).toEqual({});
    });

    it('are told from answers that begin alike', () => {
      expect(['Move to next week', 'push to Monday', 'Please reschedule it for 4 January', 'shift that to tomorrow',
        '1. Move to Tuesday next week.\n2. yes', 'All fine.\n\n2) please move it to 31 Dec'].filter((text) => !movesAway(text))).toEqual([]);
      expect(['Push it.', 'Move the folder to the archive', 'push to production', 'yes, on Monday', 'Tuesday'].filter(movesAway)).toEqual([]);
      expect(read('2. Push it.\n4. Move the folder to the archive')).toEqual({ isWhole: true, 2: 'Push it.', 4: 'Move the folder to the archive' });
    });
  });

  it('goes by the numbers that the card shows', () => {
    const asked = card([{ ...item('Which colour?'), itemNumber: 2 }, { ...item('How many seats?'), itemNumber: 4 }]);
    expect(read('2. blue\n4. 12', asked)).toEqual({ isWhole: true, 1: 'blue', 2: '12' });
    expect(read('1. blue', asked)).toBeNull();
  });

  it('takes no line for a number that two items have, and does not count them by their place', () => {
    const asked = card([item('Which colour?'), { ...item('Which finish?'), itemNumber: 3 }, { ...item('How many seats?'), itemNumber: 3 }]);
    expect(read('1. blue', asked)).toEqual({ isWhole: true, 1: 'blue' });
    for (const text of ['3. matt', '2. matt', '1. blue\n3. matt']) expect(read(text, asked)).toBeNull();
  });

  const readAs = (ask: string, number: number | null, more: object = {}) => ({ ...item(ask), reading: {
    kind: 'ask' as const, number, oneOfSeveral: true, about: '', quote: ask, open: true, answers: [], default: null, brings: [], missing: null, priority: 'normal' as const, ...more,
  } });

  it('goes by the words of the agent where an answer names its item by them, as it goes out for one without a number of its own', () => {
    const [COLOUR, DAY] = ['Which "main" colour should the hall get, now that the old paint is off and the new one is on its way to the shop?', 'Which day for the workshop?'];
    const there = [readAs('The colour of the hall', null, { quote: COLOUR }), readAs('The day', null, { quote: DAY }), readAs('The seats', 3, { sharesNumber: true, quote: 'How many?', nth: 2 })];
    const names = there.map((one, index) => itemPrefix(one, index, true));
    expect(names[0]).toMatch(/^On “Which 'main' colour should the hall get, .*\.\.\.”: $/);
    expect(names.slice(1)).toEqual(['On “Which day for the workshop?”: ', '3, “How many?” (2): ']);
    const text = `${names[0]}Not now, I come back to this on Tuesday 29 December. Do not act on this yet.\n${names[1]}Tuesday\n${names[2]}12`;
    const at = '2026-12-24T18:11:00.000Z';
    const said = { settled: new Map([[1, 'Tuesday'], [2, '12']]), moved: new Map([[0, { words: '', day: '2026-12-29', time: null }]]), leftOpen: [0], held: [0], isWhole: true };
    expect(numberedAnswers(card(there), text, at)).toEqual(said);
    // The rules read the same words on a computer without a plan.
    const rules = card([item(COLOUR), item(DAY), { ...item('How many?'), itemNumber: 3 }]);
    expect(numberedAnswers(rules, text, at)).toEqual(said);
    // A link counts by its words, because not every computer has its whole address.
    const [hidden, whole] = ['https://linear.[masked:high-entropy]', 'https://linear.app/acme/issue/SHOP-1/fix_(header)'].map((address) => `Shall I close [SHOP-1](${address}) and [[SHOP-2] the door](${address} "SHOP-2") now?`);
    const line = `${itemPrefix(readAs('The tickets', null, { quote: hidden }), 0, true)}Yes.`;
    expect(line).toBe('On “Shall I close SHOP-1 and [SHOP-2] the door now?”: Yes.');
    for (const quote of [hidden, whole]) expect(numberedAnswers(card([item(DAY), item(quote)]), line, at)?.settled).toEqual(new Map([[1, 'Yes.']]));
    // Nobody can tell which of two it is for, or it is for none here.
    for (const items of [[item(DAY), item(DAY)], [item(COLOUR), item('Which finish?')], [item(DAY.toUpperCase())]]) expect(numberedAnswers(card(items), `${names[1]}Tuesday`, at)).toBeNull();
    expect(numberedAnswers(card([{ ...item('How many?'), itemNumber: 2 }, item(DAY)]), `${names[2]}12`, at)).toBeNull();
  });

  it('goes by the numbers in the message where a plan has read it, also when an item has none there', () => {
    const asked = card([readAs('Which finish?', 2), readAs('How many seats?', 3)]);
    expect(read('2. matt\n3. 12', asked)).toEqual({ isWhole: true, 1: 'matt', 2: '12' });
    expect(read('1. matt', asked)).toBeNull();
    expect(read('1. matt', card([readAs('Which finish?', null), readAs('How many seats?', 3)]))).toBeNull();
    expect(itemsOf(asked).map(({ number }) => number)).toEqual([2, 3]);
    expect(itemsOf(card([readAs('Which finish?', null), readAs('How many seats?', 1)])).map(({ number, shown }) => [number, shown])).toEqual([[2, null], [1, 1]]);
  });
});

describe('Words without a number from the card of an only item', () => {
  const ONLY = card([item('Publish the page now?', 'I wait for your word.')]);

  it.each(['Yes, publish it.', 'no', 'Approved. Please proceed.', 'Go with your default: I wait for your word.', 'Approved: I wait for your word.', 'I wait for your word.',
    'Your default is fine: I wait for your word. Leave it so and ask again only when something changes.', '[Re: Publish the page now?]\n\nYes, publish it.',
  ])('answer it: %j', (text) => {
    expect(onlyAnswer(ONLY, text, false)).toMatchObject({ settled: new Map([[0, text.split('\n').at(-1)]]), isWhole: true });
  });

  it.each(['Not yet', 'What does it cost?', 'Thanks.', 'I look at it tonight', 'Move it to Friday next week.', 'Not now. Do not act on this yet.',
    'I approve the plan. Wait for me to complete this step.', '',
    'Approved. But ask me again before you publish it.', 'Approved: but ask me first.', 'Go with your default: only when it is free.', 'Sent message to Dana, who wants to look at it.',
  ])('are left open when they are no plain answer: %j', (text) => {
    expect(onlyAnswer(ONLY, text, false)).toBeNull();
  });

  it('are left to a plan that can read, all but what a button writes', () => {
    expect(['Yes, publish it.', 'no'].map((text) => onlyAnswer(ONLY, text, true))).toEqual([null, null]);
    for (const text of ['Approved. Please proceed.', 'Go with your default: I wait for your word.', 'Go with your default.']) expect(onlyAnswer(ONLY, text, true)).toMatchObject({ isWhole: true });
    // The agent named its default in the item itself.
    expect(onlyAnswer(card([item('Pick a colour, I take blue')]), 'Go with your default: I take blue', true)).toMatchObject({ isWhole: true });
  });

  it('are no more than a plan for something that the person has to do themselves', () => {
    const theirs = card([item('Sign in to the shop once')]);
    expect(onlyAnswer(theirs, 'ok', false)).toBeNull();
    expect(onlyAnswer(theirs, 'Done.', false)).toMatchObject({ settled: new Map([[0, 'Done.']]) });
  });

  it('are no answer when they are a wish for another text of a draft', () => {
    for (const ask of ['Send it', 'Shall I send it?']) {
      expect(onlyAnswer({ ...card([item(ask)]), kind: 'outbound_draft' }, 'Revise the draft for Dana Reyes: Say Tuesday\n\nThis is about your Mail draft that reads "Hi Dana.".', false)).toBeNull();
    }
  });

  it('say nothing of several items', () => {
    expect(onlyAnswer(FIVE, 'Yes, all of it.', false)).toBeNull();
  });
});

it('takes the note that a draft went out for the answer to all that its ask still asks, and no words that only begin like it', () => {
  const NOTE = 'Sent message to Dana Reyes. This is about your Mail draft that reads "Shall we talk on Monday?".';
  const draft = { ...card([item('Send it'), item('Pick a colour')]), kind: 'outbound_draft' as const };
  expect(draftWentOut(draft, NOTE)).toMatchObject({ settled: new Map([[0, NOTE], [1, NOTE]]), isWhole: true });
  expect(draftWentOut(draft, 'Sent message to Dana, who decides on Friday.')).toBeNull();
  expect(draftWentOut(card([item('Send it')]), NOTE)).toBeNull();
});
