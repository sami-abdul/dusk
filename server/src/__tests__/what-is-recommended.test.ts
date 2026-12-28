import type { InboxCard } from '@dusk/shared/types';
import { describe, expect, it } from 'vitest';
import { askQuestion, type PlanAnswer } from '../asks/question.js';
import { readAnswer } from '../asks/reading.js';
import { parseClosingBlock } from '../collectors/t3.js';
import { validateAndComposeDecisions, wordsOffered, type DecisionSelectionInput } from '../services/decisions.js';
import { answerTo, conversation, item, type At, type Said } from './fixtures/asks.js';

/** What the buttons of a question get from the server: what the agent recommends, the words it wants to hear, and what is no choice. */

const PHOTOS = `Two listings still have no photos.

My recommendation: Move this to tomorrow and set aside an hour for the remaining photos.

NEEDS YOU
Needs operator: Approve the recommendation or override it.
Default: Keep due today until you decide.`;
const REPAIR = 'Say "fix it" to have the repair built: the page loads twice as fast then.';
const PLAINLY = 'Say "fix it" to have the repair built.';
const TRIAL = 'Say "go" to start the trial with the new shelf.';
const SHOP = `Both are ready.\n\nNEEDS YOU\nNeeds operator:\n1. ${REPAIR}\n2. ${TRIAL}\nDefault: neither is built until you say so`;

const itemsOf = (text: string) => parseClosingBlock(text)!.items;
const NOW = { now: Date.parse('2026-12-24T16:00:00Z') };
type Recommends = PlanAnswer['items'][number]['recommends'];

/** The items of a card once a made-up plan has read the last message of the agent. */
function read(says: (at: At) => PlanAnswer['items'], ...said: Said[]) {
  const thread = conversation(...said);
  const { id, text } = thread.findLast(({ by }) => by === 'agent')!;
  const rules = parseClosingBlock(text)?.items ?? [];
  const question = askQuestion(thread, id, rules, NOW)!;
  const reading = readAnswer(answerTo(question, says), question, rules);
  if ('wrong' in reading) throw new Error(`thrown away: ${reading.wrong}`);
  return reading.items;
}
const buttons = ({ reading }: { reading?: { answers: { label: string; says: string; recommended?: true }[] } }) => reading!.answers.map(({ label, says, recommended }) => [label, says, Boolean(recommended)]);
const send = (items: InboxCard['items'], ...decisions: Partial<DecisionSelectionInput>[]) => validateAndComposeDecisions(
  { id: 'card', kind: 'decision', askMessageId: 'ask', items, metadata: {}, askReading: { id: 'reading-1', title: '', needsYou: true, by: 'Plan', at: '' } } as unknown as InboxCard,
  { expectedAskMessageId: 'ask', decisions: decisions.map((one, index) => ({ index, choice: 'override', ...one })) }, ''
);

describe('the message about the photos', () => {
  const YES_NO = [{ says: 'yes', effect: 'here' as const }, { says: 'no', effect: 'none' as const }];
  const ask = (recommends: (at: At) => Recommends) => (at: At) => [item(at('Approve the recommendation'), {
    answers: YES_NO, recommends: recommends(at), default: [{ lines: at('Keep due today'), effect: 'none' }],
  })];

  it('gives the rules a yes to the recommendation, and a default that only waits', () => {
    const [one] = itemsOf(PHOTOS);
    // What is filed stays, because answers are kept by it.
    expect(one).toMatchObject({ hasDefault: true, defaultAction: 'Keep due today until you decide.' });
    expect(wordsOffered(one)).toMatchObject({ words: [{ label: 'Yes', says: 'Yes, as you recommend.', recommended: true }] });
  });

  it('marks the yes that the plan names with its sentence, and the yes says what it is for', () => {
    const items = read(ask((at) => [{ answer: 1, line: at('My recommendation')[0] }]), PHOTOS);
    expect(buttons(items[0])).toEqual([['Yes', 'Yes, as you recommend.', true], ['No', 'No.', false]]);
    expect(items[0].reading!.default).toMatchObject({ does: 'Keep due today until you decide.', waits: true, confirm: false });
    expect(items[0].reading!.default).not.toHaveProperty('recommended');
    expect(send(items, { choice: 'offered', offered: 0, reading: 'reading-1', confirmed: true })).toMatchObject({ ok: true, message: 'Yes, as you recommend.' });
  });

  it.each<[string, (at: At) => Recommends]>([
    ['no answer', () => []],
    ['two answers', (at) => [{ answer: 1, line: at('My recommendation')[0] }, { answer: 2, line: at('My recommendation')[0] }]],
    ['a sentence that is not there', () => [{ answer: 1, line: 99 }]],
    ['an answer that is not there', (at) => [{ answer: 7, line: at('My recommendation')[0] }]],
    ['the line of the default, which recommends nothing', (at) => [{ answer: 1, line: at('Keep due today')[0] }]],
    ['its waiting default', (at) => [{ answer: 0, line: at('My recommendation')[0] }]],
  ])('marks nothing where the plan names %s', (_, recommends) => {
    const [one] = read(ask(recommends), PHOTOS);
    expect([buttons(one).map(([, says, marked]) => [says, marked]), one.reading!.default!.recommended]).toEqual([[['Yes.', false], ['No.', false]], undefined]);
  });

  it('takes no recommendation from a sentence of the person or of a mail that the agent cites', () => {
    const cited = 'Robin writes:\n\n> I recommend the blue one.\n\nReply "blue" or "green".';
    const words = [{ says: 'blue', effect: 'here' as const }, { says: 'green', effect: 'here' as const }];
    const marks = (say: string, ...said: Said[]) => read((at) => [item(at('Reply "blue"'), { answers: words, recommends: [{ answer: 1, line: at(say)[0] }] })], ...said)[0].reading!.answers.some(({ recommended }) => recommended);
    expect(marks('I recommend the blue', cited)).toBe(false);
    expect(marks('I would take blue', ['person', 'I would take blue.'], 'Reply "blue" or "green".')).toBe(false);
    expect(marks('I would take blue', 'I would take blue. Reply "blue" or "green".')).toBe(true);
    // The question itself recommends nothing, unless it says so.
    expect(marks('Reply "blue"', 'Both are ready. Reply "blue" or "green".')).toBe(false);
    expect(marks('Reply "blue"', 'Both are ready. Reply "blue" (recommended) or "green".')).toBe(true);
  });
});

describe('a sentence that a plan names and that recommends nothing', () => {
  const marks = (text: string, line: string, says = 'yes', ask = 'Merge the branch?') => read((at) => [item(at(ask), { answers: [{ says, effect: 'here' }], recommends: [{ answer: 1, line: at(line)[0] }] })], `${text}\n\n${ask}`)[0].reading!.answers[0].recommended ?? false;
  it.each([
    ['I would recommend against it.', 'I would'], ['I do not recommend that.', 'I do not'], ['Recommended by the vendor: yes.', 'Recommended'], ['The build took ten minutes.', 'The build'],
    ['Ich empfehle das nicht.', 'Ich empfehle'], ['Ich rate davon ab.', 'Ich rate'], ['Empfohlen von der Bank: ja.', 'Empfohlen'], ['## My recommendation\n\nDo not merge it.', 'Do not merge'],
  ])('marks no yes: %s', (text, line) => expect(marks(text, line)).toBe(false));
  it.each([
    ['## My recommendation: blue', 'My recommendation', 'blue'], ['## My recommendation\n\nBlue, it is easier to read.', 'Blue, it is', 'blue'],
    ['I recommend blue, not green.', 'I recommend', 'blue'], ['I\u2019d go with blue.', 'go with blue', 'blue'], ['Ich empfehle blau.', 'Ich empfehle', 'blau'],
  ])('marks the answer: %s', (text, line, says) => expect(marks(text, line, says, `Reply "${says}" or "gelb".`)).toBe(true));
});

describe('a default that does something', () => {
  const COLOUR = 'I recommend blue. Reply "blue" or "green".\nDefault: I take green at 18:00.';
  const one = (answer: number) => read((at) => [item(at('Reply "blue"'), {
    answers: [{ says: 'blue', effect: 'here' }, { says: 'green', effect: 'here' }], recommends: [{ answer, line: at('I recommend blue')[0] }], default: [{ lines: at('I take green'), effect: 'here' }],
  })], COLOUR)[0].reading!;

  it('stays beside another answer that is recommended, and is marked itself where the agent recommends just that', () => {
    expect([one(1).answers.map(({ recommended }) => recommended), one(1).default!.recommended, one(1).default!.waits]).toEqual([[true, undefined], undefined, false]);
    expect([one(0).answers.map(({ recommended }) => recommended), one(0).default!.recommended]).toEqual([[undefined, undefined], true]);
  });
});

describe('the message with the two words', () => {
  it('has a button for each, and asks once more where the rules cannot tell what it sets off', () => {
    const [repair, trial] = itemsOf(SHOP);
    // What the page does then is a second thing that it says, and only a plan can tell that it reaches nobody.
    expect(wordsOffered(repair)).toEqual({ words: [{ label: 'Fix it', says: 'fix it', confirm: true }] });
    expect(wordsOffered(itemsOf(SHOP.replace(REPAIR, PLAINLY))[0])).toEqual({ words: [{ label: 'Fix it', says: 'fix it', confirm: false }] });
    expect(wordsOffered(trial)).toEqual({ words: [{ label: 'Go', says: 'go', confirm: true }] });
    expect(send([repair, trial], { overrideText: 'fix it' }, { overrideText: 'go' })).toMatchObject({ ok: true, message: '1. Answer: fix it\n2. Answer: go' });
  });

  it.each([
    'Say "send it" to have the three mails sent.', 'Say "drop it" to have the old backups deleted.', 'Say "fix it" to have the repair built and published.',
    'Say "ship it" and I publish the page.', 'Say "yes" to buy the frame.', 'Say "fix it".', 'Say "fix it" to have the repair built, it goes live at once.',
    'Say "go" and I write to Dana.', 'Say "go" to prepare and order the frames.', 'Say "go" to review it with Dana.', 'Say "go" to check it with the supplier.', 'Say "go" to draft a letter to your accountant.',
    'Say "go" to draft the mail, send it.', 'Say "go" to draft a mail which goes to every member.', 'Say "go" to have the repair built: the page is sent to all buyers.',
    'Say "go" to have the repair built. The new page is sent to all buyers.', 'Say "go" to have the roof repaired for 400 euros.', 'Say "go" to repair the lift, which costs 900.',
    'Say "go" to review the bill, pay it.', 'Say "go" to test the payment with a real card.', 'Say "go" to test the text message on all parents.', 'Say "go" to refactor the store. The old table is dropped.',
    'Say "go" to have the repair built. It costs 400 euros.', 'Say "go" to rename the shop on the map listing.', 'Say "go" to fix the lift (900 euros).', 'Say "go" to fix the lift - the bill is paid.', 'Say "go" and I go on.',
  ])('asks once more: %s', (ask) => {
    expect(wordsOffered({ ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }).words?.map(({ confirm }) => confirm)).toEqual([true]);
  });

  it.each(['Say "fix it" to have the repair built.', 'Say "fix it" and I fix it.', 'Say "test it" to test the new page again', 'The plan is ready. Say "go" and I\u2019ll draft the text.'])('needs one press: %s', (ask) => {
    expect(wordsOffered({ ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }).words?.map(({ confirm }) => confirm)).toEqual([false]);
  });

  it('does not take the way to the next word for more work', () => {
    const ask = 'Say "fix it" to have the repair built, and say "check it" to have it tested.';
    expect(wordsOffered({ ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }).words?.map(({ confirm }) => confirm)).toEqual([false, false]);
  });

  it('has the same words once a plan has read it', () => {
    const items = read((at) => [
      item(at('Say "fix it"'), { guesses: [1], answers: [{ says: 'fix it', effect: 'here' }], default: [{ lines: at('neither is built'), effect: 'none' }] }),
      item(at('Say "go"'), { guesses: [2], answers: [{ says: 'go', effect: 'unsure' }], default: [{ lines: at('neither is built'), effect: 'none' }] }),
    ], SHOP);
    expect(items.map(({ reading }) => [reading!.answers.map(({ says, confirm }) => [says, confirm]), reading!.default!.waits])).toEqual([[[['fix it', false]], true], [[['go', true]], true]]);
  });
});

describe('a press on a quoted word', () => {
  const press = (items: InboxCard['items'], overrideText: string, more: Partial<DecisionSelectionInput> = {}) => send(items, { overrideText, quoted: true, ...more });
  const [repair, trial] = itemsOf(SHOP.replace(REPAIR, PLAINLY));
  const readAs = (says: string, confirm: boolean) => read((at) => [
    item(at('Say "fix it"'), { guesses: [1], answers: [{ says, effect: confirm ? 'outside' : 'here' }] }), item(at('Say "go"'), { guesses: [2], answers: [{ says: 'go', effect: 'here' }] }),
  ], SHOP);

  it('goes out where the card still has that word, and the second press was made where it needs one', () => {
    expect(press([repair], 'fix it')).toMatchObject({ ok: true, message: 'fix it' });
    expect(press([repair], 'build it')).toMatchObject({ ok: false, status: 409 });
    expect([press([trial], 'go'), press([trial], 'go', { confirmed: true })]).toMatchObject([{ ok: false, status: 409 }, { ok: true }]);
  });

  it('goes by what a plan has read since', () => {
    expect(press(readAs('fix it', false), 'fix it')).toMatchObject({ ok: true, message: '1. Answer: fix it' });
    expect(press(readAs('fix it', true), 'fix it')).toMatchObject({ ok: false, status: 409 });
    expect(press([{ ...repair, reading: { ...readAs('fix it', false)[0].reading!, answers: [] } }], 'fix it')).toMatchObject({ ok: false, status: 409 });
    // What somebody typed is their own answer.
    expect(send(readAs('fix it', true), { overrideText: 'fix it' })).toMatchObject({ ok: true });
  });
});

describe('a yes to a question whose default only waits', () => {
  it('goes out as a yes, and never as one to that default', () => {
    const items = itemsOf('NEEDS YOU\nNeeds operator: Merge the branch?\nDefault: Keep it as it is until you decide.');
    expect(send(items, { choice: 'approve', expectedDefaultAction: '' })).toMatchObject({ ok: true, message: 'Approved. Please proceed.' });
    expect(send(items, { choice: 'approve', expectedDefaultAction: 'Keep it as it is until you decide.' })).toMatchObject({ ok: false, status: 409 });
    // A page from before still has that button.
    expect(send(items, { choice: 'default', expectedDefaultAction: 'Keep it as it is until you decide.' })).toMatchObject({ ok: true, message: expect.stringMatching(/^Your default is fine/) });
  });
});
