import { describe, expect, it } from 'vitest';
import { agentsWords, isAllOf, leavesOut, type FiledAsk, type PlanRow } from './agents-words.js';

/** What a card shows of an agent's own words beside those of a plan. All of it is made up. */

const row = (ask: string, quote: string, more: Partial<PlanRow> = {}): PlanRow => ({ ask, about: '', quote, buttons: [], of: 0, ...more });
const wrote = (asks: FiledAsk[], rows: PlanRow[], hasList = true) => agentsWords(asks, rows, hasList).map((one) => one.wrote);
const REFUND = 'Shall I refund the July order, but only up to 40 euros and without the postage?';

it.each<[words: string, shown: string, isLeftOut: boolean]>([
  [REFUND, 'Shall the agent refund the July order?', true],
  [REFUND, 'Refund the July order, but only up to 40 euros, without the postage?', false],
  ['It costs 1,250.00 euros.', 'It costs 1,250 euros.', false], ['It costs 12,500 euros.', 'It costs 1,250 euros.', true],
  ['Send it to all of them?', 'Send it?', true], ['Keep it until the fair?', 'Keep it?', true], ["Don't print the back?", 'Print it?', true], ["You don't want the back?", 'You do not want the back?', false],
  ['Send it tonight?', 'Send it?', true], ['Send it on Monday?', 'Should it go out on Monday?', false], ['Is it fine now?', 'Is it fine?', false],
  ['Yes or no?', 'Print it?', false], ['Which one do you want? Just say go.', 'Which one?', false], ['Shall I print it or not?', 'Print it?', false], ['Is the green one fine?', 'Green?', false],
  ['Soll ich es löschen, aber nur die Kopien?', 'Delete it?', true], ['Je le paie sans la livraison ?', 'Pay it?', true], ['¿Lo borro excepto la copia?', 'Delete it?', true], ['Удалить только копии?', 'Delete it?', true],
])('knows a figure or a limit that a card does not say: %s | %s', (words, shown, isLeftOut) => {
  expect(leavesOut(words, shown)).toBe(isLeftOut);
});

describe('below the words of a plan', () => {
  it('stands what they leave out, and nothing that they say', () => {
    const asks = [{ ask: `${REFUND} The customer wrote again.` }];
    expect(wrote(asks, [row('Shall the agent refund the July order?', REFUND)])).toEqual([REFUND]);
    expect(wrote(asks, [row('Refund the July order?', REFUND, { about: 'Only up to 40 euros, but without the postage.' })])).toEqual(['']);
    // Not even when they speak of something else.
    expect(wrote([{ ask: 'Shall I tidy the shelf? The report is ready.' }], [row('Is the report ready?', 'Shall I tidy the shelf?')])).toEqual(['Shall I tidy the shelf?']);
    // A button says its own words.
    const colour = 'Which colour, green or only blue?';
    expect([[], ['green', 'only blue']].map((buttons) => wrote([{ ask: colour }], [row('Which colour gets it?', colour, { buttons })]))).toEqual([[colour], ['']]);
  });

  it('stands what comes after a yes, also where the plan names it nowhere', () => {
    const asks = [{ ask: 'Shall I merge the branch? The page goes live then.' }];
    expect(wrote(asks, [row('Shall the branch be merged?', 'Shall I merge the branch?')])).toEqual(['The page goes live then.']);
    expect(wrote([{ ask: 'Shall I merge the branch? The tests are green.' }], [row('Shall the branch be merged?', 'Shall I merge the branch?')])).toEqual(['']);
  });

  it.each<[words: string, shown: string, isLeftOut: boolean]>([
    ['Shall I send the mail to Nora and delete the old list?', 'Should the agent send the mail to Nora?', true],
    ['Shall I send the mail to Nora and delete the old list?', 'Should the mail to Nora be sent and the old list deleted?', false],
    ['Pay invoice 41?', 'Should invoice 41 be paid?', false], ['Shall I drop the old copy?', 'Should the old copy be dropped?', false],
    ['Shall I tidy the folder, which deletes the old drafts?', 'Should the folder be tidied?', true], ['Shall I change the live page?', 'Should the page be changed?', true],
    ['Try the button and tell me whether it works.', 'Try the button on the test page.', false], ['Try the button and tell Nora whether it works.', 'Try the button on the test page.', true],
    ['Approve the plan, and the shop will charge us for it?', 'Should the plan be approved?', true], ['Send me the photo, and I send it to Nora.', 'Send the agent the photo.', true],
  ])('stands everything that a yes sets off, in whatever form the plan has it: %s | %s', (words, shown, isLeftOut) => {
    expect(wrote([{ ask: words }], [row(shown, words)])).toEqual([isLeftOut ? words : '']);
  });

  it('stands what the agent wrote beside the question: what a yes sets off, and a question that has no row', () => {
    const ask = 'Shall I tidy the folder? That deletes the old drafts. The folder is large. Which name shall it get?';
    const tidy = row('Should the folder be tidied?', 'Shall I tidy the folder?');
    expect(wrote([{ ask }], [tidy])).toEqual(['That deletes the old drafts. Which name shall it get?']);
    const name = row('Which name does the folder get?', 'which name shall it get', { of: null });
    expect(wrote([{ ask }], [tidy, name])).toEqual(['That deletes the old drafts.', '']);
    // Neither a question that has a row of its own, nor one that asks for the same once more.
    expect(wrote([{ ask: 'Shall I tidy the folder? For the summer fair, which name shall it get?' }], [tidy, name])).toEqual(['', '']);
    expect(wrote([{ ask: 'Shall I tidy the folder? Is a tidied folder okay for you?' }], [tidy])).toEqual(['']);
    expect(['Which one?', 'Okay for you?'].map((more) => wrote([{ ask: `Shall I tidy the folder? ${more}` }], [tidy]))).toEqual([['Which one?'], ['']]);
  });

  it('stands no question of another row for its number alone, and a date still', () => {
    const [file, invoice] = [row('Should the file be renamed?', 'Rename the file?'), row('Should invoice 41 be paid?', 'Pay invoice 41?')];
    expect(wrote([{ ask: '1. Rename the file? 2. Pay invoice 41?' }], [file, { ...invoice, of: null }])).toEqual(['', '']);
    expect(wrote([{ ask: file.quote, context: 'Question 2: Pay invoice 41?' }, { ask: invoice.quote }], [file, { ...invoice, of: 1 }])).toEqual(['', '']);
    expect(['29. December would do.', '400. So says the list.'].map((more) => wrote([{ ask: `Rename the file? ${more}` }], [file]))).toEqual([['29. December would do.'], ['400. So says the list.']]);
  });

  it('goes by what stands in the message where the rules wrote the ask anew', () => {
    const asks = [{ ask: 'Send Nora the text.' }];
    const [short, long] = ['Send Nora the text above.', 'Send Nora the text above by 18:30.'];
    expect([short, long].map((quote) => wrote(asks, [row('Send Nora the text for the printer.', quote)]))).toEqual([[''], [long]]);
    expect(wrote(asks, [row('Is the flyer ready?', short)])).toEqual([short]);
  });

  it('stands each line that the agent wrote around the question, those above the whole list once', () => {
    const above = 'Two things for the shop:';
    const asks = [
      { ask: 'Switch the shop to the new price list?', context: `${above}\nI then send it to all 400 subscribers.` },
      { ask: 'Which colour?', context: `${above}\nThe printer waits.` },
    ];
    const rows = [row('Shall the shop get the new prices?', asks[0].ask, { about: 'The list has the spring prices.' }), row('Which colour gets it?', asks[1].ask, { of: 1, about: 'The printer waits.' })];
    expect(agentsWords(asks, rows, true)).toEqual([
      { context: `The list has the spring prices.\n${above}\nI then send it to all 400 subscribers.`, wrote: `${above}\nI then send it to all 400 subscribers.` },
      { context: `The printer waits.\n${above}\nThe printer waits.`, wrote: '' },
    ]);
  });

  it('is only its own part where a plan took an ask apart, and none of it is lost', () => {
    const ask = 'Pick the photo for the door sign, and tell me the opening hours, but only those in May. I send it to the printer then.';
    const [photo, hours] = ['Pick the photo for the door sign', 'tell me the opening hours, but only those in May'];
    const rows = [row('Which photo gets the sign?', photo), row('Which opening hours stand on it?', hours, { of: null })];
    const [first, second] = agentsWords([{ ask }], rows, true);
    expect(first).toEqual({ context: expect.not.stringContaining('opening hours'), wrote: 'I send it to the printer then.' });
    expect(second).toEqual({ context: expect.stringContaining('I send it to the printer then.'), wrote: hours });
    // Once the first one has its answer it folds to one line, and the other one shows the rest.
    expect(wrote([{ ask }], [rows[1], rows[0]])).toEqual([ask, '']);
    // An ask that no plan has read stands on the card as the rules have it.
    expect(wrote([{ ask }], [rows[1]])).toEqual([hours]);
    // On a card without a list the first row stands for what the card asks.
    expect(wrote([{ ask }], rows.map((one) => ({ ...one, of: null })), false)).toEqual(['I send it to the printer then.', hours]);
  });
});

it('shows a limit with each of two questions that were read from the same words, or one from a part of those of the other', () => {
  const [part, both] = ['order the frame, both only up to 40 euros', 'Shall I print the sign and order the frame, both only up to 40 euros?'];
  const frame = row('Should the frame be ordered?', both, { of: null });
  expect(wrote([{ ask: both }], [row('Should the sign be printed?', both), frame])).toEqual([both, both]);
  expect(wrote([{ ask: both }], [row('Should the sign be printed?', both), { ...frame, quote: part }])).toEqual(['', part]);
});

it('gives the rules what a yes sets off for each row beside it, and a sign-in only where one row is alone with it', () => {
  const [login, sends] = ['The staff login stays as it is.', 'I send all of it to the printer then.'];
  const [files, colour] = [row('Take the files?', 'Accept these files?'), row('Which colour gets it?', 'Which colour?', { of: null })];
  const words = (asks: FiledAsk[], rows: PlanRow[], hasList = true) => agentsWords(asks, rows, hasList).map(({ context }) => context.replace(/\s+/g, ' ').trim());
  const inOne = [{ ask: `Accept these files? ${login} ${sends} Which colour?` }];
  for (const hasList of [true, false]) expect(words(inOne, [files, colour], hasList)).toEqual([sends, sends]);
  expect(words(inOne, [files])).toEqual([`${login} ${sends} Which colour?`]);
  const above = [files, colour].map(({ quote }) => ({ ask: quote, context: `Two things for the staff login:\n${sends}` }));
  expect(words(above, [files, { ...colour, of: 1 }])).toEqual([sends, sends]);
  expect(words([{ ...above[0], context: login }, above[1]], [files, { ...colour, of: 1 }])).toEqual([login, `Two things for the staff login: ${sends}`]);
});

it('knows whether a plan left an ask in one piece', () => {
  const ask = '**Which colour**, green or blue?';
  expect(isAllOf(ask, 'Which colour, green or blue?', [])).toBe(true);
  expect(isAllOf(`${ask} And which size?`, 'Which colour, green or blue?', [])).toBe(false);
  expect(isAllOf(ask, 'Which colour, green or blue?', ['Which colour, green or blue?'])).toBe(false);
  expect(isAllOf(ask, 'Which colour, green or blue?', ['Which size?'])).toBe(true);
});
