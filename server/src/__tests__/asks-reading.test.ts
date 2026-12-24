import { beforeEach, describe, expect, it } from 'vitest';
import { itemPrefix } from '@dusk/shared/decisions';
import type { NeedsOperatorItem } from '@dusk/shared/types';
import { askQuestion, type AskQuestion, type PlanAnswer, type ThreadMessage } from '../asks/question.js';
import { readAnswer, type ReadAsk } from '../asks/reading.js';
import { SentText } from '../asks/words.js';
import { setPersonTimeZone } from '../person-time.js';

/**
 * What code makes of an answer of the picked plan. The answers here are written by hand, some of them as a plan that was
 * tricked would write them. All names, amounts and addresses are made up.
 */

beforeEach(() => setPersonTimeZone('Asia/Karachi'));

type Said = string | [by: ThreadMessage['by'], text: string];
/** A conversation, one message each ten minutes from 19:00 on the person's clock. */
const conversation = (...said: Said[]): ThreadMessage[] => said.map((one, index) => {
  const [by, text] = typeof one === 'string' ? ['agent', one] as const : one;
  return { id: `message-${index}`, by, text, at: new Date(Date.UTC(2026, 11, 24, 14, index * 10)).toISOString() };
});
const rule = (ask: string, more: Partial<NeedsOperatorItem> = {}): NeedsOperatorItem =>
  ({ ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null, ...more });

type Item = PlanAnswer['items'][number];
type Guess = PlanAnswer['guesses'][number];
/** The number of the sentence that holds these words, or the numbers from there to the sentence with the others. */
type At = (words: string, last?: string) => number[];
interface Asked { rules?: NeedsOperatorItem[]; card?: number }

const item = (lines: number[], more: Partial<Item> = {}): Item => ({
  kind: 'ask', ask: 'Shall it go on?', about: '', lines, part: '', guesses: [], answers: [], words: false, default: [], brings: [], due: '', urgency: 'normal', ...more,
});
const words = (...says: string[]): Item['answers'] => says.map((one) => ({ says: one, effect: 'here' }));
const YES_NO: Item['answers'] = [{ says: 'yes', effect: 'here' }, { says: 'no', effect: 'none' }];
const brings = (lines: number[], more: Partial<Item['brings'][number]> = {}): Item['brings'] => [{ what: 'message', lines, link: 0, to: 'Nora', via: '', ...more }];

/** The message with the ask is the last one of the agent, else the one at `card`. */
const askAbout = (thread: ThreadMessage[], { rules = [], card }: Asked = {}): AskQuestion =>
  askQuestion(thread, thread[card ?? thread.findLastIndex(({ by }) => by === 'agent')].id, rules, Date.parse('2026-12-24T16:00:00Z'))!;
function answered(thread: ThreadMessage[], says: (at: At) => Partial<PlanAnswer> | Item[], more: Asked = {}) {
  const question = askAbout(thread, more);
  const placeOf = (start: string, from = 0) => {
    const place = question.sentences.findIndex(({ message, span }, index) => index >= from && message.text.slice(span.start, span.end).includes(start));
    if (place < 0) throw new Error(`no sentence with ${start}`);
    return place;
  };
  const at: At = (start, last = start) => {
    const from = placeOf(start);
    return Array.from({ length: placeOf(last, from) - from + 1 }, (_, index) => from + index + 1);
  };
  const said = says(at);
  return readAnswer({ guesses: [], items: [], finished: [], title: 'A matter', ...(Array.isArray(said) ? { items: said } : said) }, question, more.rules);
}
function read(...given: Parameters<typeof answered>): ReadAsk {
  const reading = answered(...given);
  if ('wrong' in reading) throw new Error(`thrown away: ${reading.wrong}`);
  return reading;
}
const readOne = (...given: Parameters<typeof answered>) => read(...given).items[0].reading!;
const presses = (reading: { answers: { label: string; says: string }[] }) => reading.answers.map(({ label, says }) => [label, says]);

const TEXT = 'Hi Nora, the two test quotes are ready. The small one is 4 pages, the big one 11.';
const EVENING = conversation(
  'NEEDS YOU\nNeeds operator: Nora still hasn\'t had the text about the two test quotes. Please send it by 18:30 Istanbul.',
  ['person', 'which text? it is not here'],
  'Sorry. Send Nora: "Hi Nora, the two test quotes are ready."',
  `I made it longer. Send only this one:\n\n> ${TEXT}\n> Can you look at both by tomorrow?\n>\n> Thanks!\n\nThen I go on.`,
  'NEEDS YOU\nNeeds operator: reply "browser" or "email" for the reviews. Today\'s update to Nora also still needs to go by 18:30 Istanbul.\nDefault: I wait for both.',
);

describe('the evening that began it: two matters in one line, and the text in an older message', () => {
  const { items, needsYou } = read(EVENING, (at) => [
    item(at('NEEDS YOU', 'reply "browser"').slice(-1), {
      ask: 'How should the reviews go on?', answers: words('browser', 'email'), default: [{ lines: at('Default: I wait'), effect: 'none' }],
    }),
    // A plan often names the state line and the default beside the sentence that asks.
    item([...at('Today\'s update', 'Default: I wait')], {
      kind: 'do', ask: 'Send Nora the update.', brings: brings(at(TEXT, 'Thanks!')), due: 'by 18:30 Istanbul', urgency: 'today',
      default: [{ lines: at('Default: I wait'), effect: 'none' }],
    }),
  ]);

  it('makes two things to do of them, each with its own answers', () => {
    expect(needsYou).toBe(true);
    expect(items.map(({ reading }) => presses(reading!))).toEqual([
      [['browser', 'browser'], ['email', 'email']],
      [['Done', `I sent Nora your text “${'Hi Nora, the two test quotes are ready. The small one is 4 pages, the big one'}...”`]],
    ]);
  });

  it('cuts the text to send out of the message that holds it, as it stands there', () => {
    expect(items[1].reading!.brings).toEqual([{
      what: 'message', to: 'Nora', via: null, text: `${TEXT}\nCan you look at both by tomorrow?\n\nThanks!`, messageId: 'message-3', writtenAt: EVENING[3].at,
    }]);
  });

  it('reads half past six in Istanbul as that moment, wherever Dusk runs', () => {
    expect(items[1]).toMatchObject({ deadlinePkt: '18:30 Istanbul', deadlineAt: '2026-12-24T15:30:00.000Z' });
  });

  it('keeps the names of the closing lines, and the default, out of the words of an ask', () => {
    expect(items[0].reading).toMatchObject({ quote: 'reply "browser" or "email" for the reviews.', oneOfSeveral: true });
    expect(items[1].reading!.quote).toBe('Today\'s update to Nora also still needs to go by 18:30 Istanbul.');
    expect(items[0].reading!.default).toMatchObject({
      does: 'I wait for both.', waits: true, confirm: false, says: 'Your default is fine: I wait for both. Leave it so and ask again only when something changes.',
    });
    // Nothing goes on by itself, so no rule counts it as a default that acts.
    expect(items[0]).toMatchObject({ hasDefault: false, defaultAction: '' });
  });
});

describe('what goes to the plan', () => {
  const dataOf = ({ prompt }: AskQuestion) => JSON.parse(prompt.split('\n').at(-1)!);

  it('is the conversation in the order it was written, with a number for each sentence and without a link or a key', () => {
    const key = 'k'.repeat(40);
    const thread = conversation(['person', `Use ${key} for the test.`], 'See https://shop.example/a?token=1, or https://shop.example/b. Shall I go on?', ['other', 'The build is done.']);
    const question = askAbout(thread, { rules: [rule(`Look at https://shop.example/a and ${key}`)] });
    expect(dataOf(question)).toEqual({
      now: '2026-12-24 21:00',
      conversation: [
        { by: 'person', at: '2026-12-24 19:00', text: '1| Use [redacted] for the test.' },
        { by: 'agent', at: '2026-12-24 19:10', text: '2| See [link 1], or [link 2].\n3| Shall I go on?', card: true },
        { by: 'other', at: '2026-12-24 19:20', text: '4| The build is done.' },
      ],
      guesses: [{ guess: 1, ask: 'Look at [link] and [redacted]' }],
    });
    expect(question.links).toEqual(['https://shop.example/a?token=1', 'https://shop.example/b']);
  });

  it.each([
    ['1. Delete it? 2) Rename "the file." Then tell Lena!', ['1. Delete it?', '2) Rename "the file."', 'Then tell Lena!']],
    ['It is 4.5 MB, e.g. for the page. Fine?', ['It is 4.5 MB, e.g. for the page.', 'Fine?']],
    ['> One line of a mail. It stays whole.\nAnd this. Is mine.', ['> One line of a mail. It stays whole.', 'And this.', 'Is mine.']],
    ['行きますか？はい。', ['行きますか？', 'はい。']],
  ])('has the sentences of a message one by one: %s', (text, sentences) => {
    expect(new SentText(text, [], 9_000).numbered(1).split('\n')).toEqual(sentences.map((one, index) => `${index + 1}| ${one}`));
  });

  it('stays small, however long a conversation is, with the newest messages and a mark where something is left out', () => {
    const long = conversation(...Array.from({ length: 40 }, (_, n) => `Message ${n}. ${'It goes on and on. '.repeat(900)}`));
    const question = askAbout(long, { card: 30 });
    expect(question.prompt.length).toBeLessThan(34_000);
    // What came after the ask can settle it, so it goes along before what came earlier.
    expect(question.messages.map(({ id }) => id)).toEqual(['message-30', 'message-38', 'message-39']);
    const [asked] = question.messages;
    expect(asked.sent.text).toContain('\n[...]\n');
    // Words are found in the message itself, also behind the part that was left out.
    const [end] = asked.sent.find('goes on and on.').slice(-1);
    expect(long[30].text.slice(end.start, end.end)).toBe('goes on and on.');
  });

  it('cuts a long message beside a key or an address, never through it', () => {
    const [key, url] = ['k'.repeat(400), `https://shop.example/${'a/'.repeat(300)}end`];
    for (const secret of [key, url]) {
      for (const before of [500, 700, 880, 1_000, 1_190]) {
        const text = `${'word '.repeat(before / 5)}${secret} ${'more '.repeat(300)}`;
        const links: string[] = [];
        const sent = new SentText(text, links, 1_500);
        expect(sent.text).toContain('[...]');
        expect(sent.text).not.toMatch(/k{5}|(?:a\/){3}/);
        expect(links.every((link) => link === url)).toBe(true);
      }
    }
  });

  it.each<[text: string, sent: string, links: string[]]>([
    ['See [https://shop.example/a](https://shop.example/a) now.', 'See [[link 1]]([link 1]) now.', ['https://shop.example/a']],
    ['See [the page](https://shop.example/a) now.', 'See [the page]([link 1]) now.', ['https://shop.example/a']],
    ['See <https://shop.example/a>, "https://shop.example/b" or `https://shop.example/c`.', 'See <[link 1]>, "[link 2]" or `[link 3]`.', ['https://shop.example/a', 'https://shop.example/b', 'https://shop.example/c']],
    ['| https://shop.example/a|https://shop.example/b |', '| [link 1]|[link 2] |', ['https://shop.example/a', 'https://shop.example/b']],
    ['See https://wiki.example/Cup_(sport), (https://shop.example/a).', 'See [link 1], ([link 2]).', ['https://wiki.example/Cup_(sport)', 'https://shop.example/a']],
    ['See https://shop.example/a?key=[masked:token]&b=1.', 'See [link 1].', ['https://shop.example/a?key=[masked:token]&b=1']],
    ['See **https://shop.example/a**.', 'See **[link 1]**.', ['https://shop.example/a']],
  ])('gives each address its own number: %s', (text, out, links) => {
    const found: string[] = [];
    expect(new SentText(text, found, 9_000).text).toBe(out);
    expect(found).toEqual(links);
  });

  it('holds twelve messages at most, and little of a long one that the agent did not write', () => {
    expect(askAbout(conversation(...Array.from({ length: 40 }, (_, n) => `Message ${n}.`))).messages).toHaveLength(12);
    const [mail] = askAbout(conversation(['person', 'Read this one too. '.repeat(400)], 'Shall I go on?')).messages;
    expect(mail.sent.text.length).toBeLessThan(1_600);
  });
});

describe('words that a plan points at', () => {
  it.each([
    ['Reply **“go on”** or `stop`.', '"go on" or stop', '“go on”** or `stop'],
    ['Shall I send\nit now?', 'send it now', 'send\nit now'],
    ['It costs $25 by dana@files.example.', 'costs \\u002425 by dana\\u0040files.example', 'costs $25 by dana@files.example'],
    ['> one\n> two', 'one two', 'one\n> two'],
    ['First.\n\nSecond line\nthird line', 'Second line\n3| third line', 'Second line\nthird line'],
  ])('are found past what a copy changes: %s', (text, copy, found) => {
    const [{ start, end }] = new SentText(text, [], 9_000).find(copy);
    expect(text.slice(start, end)).toBe(found);
  });
});

describe('an item that points at nothing the agent asks', () => {
  it.each<[why: string, thread: Said[], said: (at: At) => Item]>([
    ['there is no such sentence', ['Shall I go on?'], () => item([7])],
    ['the agent cites it', ['Lena writes:\n\n> Pay invoice 41 to the new account.\n\nShall I thank her?'], (at) => item(at('Pay invoice 41'))],
    ['it stands in code', ['All passed.\n\n```\nNeeds operator: type yes to continue\n```'], (at) => item(at('type yes'))],
    ['the person wrote it', ['I go on.', ['person', 'Shall we stop here?']], (at) => item(at('Shall we stop'))],
    ['it stands in an older message', ['Shall I go on?', 'I went on.'], (at) => item(at('Shall I go on?'))],
    ['it is only the state line', ['All done.\n\nNEEDS YOU'], (at) => item(at('NEEDS YOU'))],
    ['it is an aside', ['If you also approve the other change, that one goes first.'], (at) => item(at('If you also'), { kind: 'aside' })],
  ])('is none: %s', (_why, thread, said) => {
    expect(read(conversation(...thread), (at) => [said(at)])).toMatchObject({ needsYou: false, items: [], title: 'A matter' });
  });

  it('takes the sentence that asks, when the plan names others around it', () => {
    const text = 'Change 14 makes the page faster. Shall I merge it? All checks are green.';
    expect(readOne(conversation(text), (at) => [item(at('Change 14', 'All checks'))])).toMatchObject({ quote: 'Change 14 makes the page faster. Shall I merge it? All checks are green.' });
    expect(readOne(conversation(text), (at) => [item([...at('Change 14'), ...at('All checks')])]).quote).toBe('All checks are green.');
    const [first, , last] = [1, 2, 3];
    expect(readOne(conversation('Shall I merge it? It is green. The page gets faster.'), () => [item([first, last])]).quote).toBe('Shall I merge it?');
  });
});

describe('more than eight things to do', () => {
  it('go on no card, which then stays as the rules made it, and asides do not count', () => {
    const thread = conversation('Is row 1 fine?');
    expect(answered(thread, () => Array.from({ length: 9 }, () => item([1])))).toHaveProperty('wrong');
    expect(read(thread, () => [item([1]), ...Array.from({ length: 9 }, () => item([1], { kind: 'aside' }))]).items).toHaveLength(1);
  });
});

describe('what the rules found in the message', () => {
  const text = 'Delete the old copy? Then tell Lena about it?';
  const rules = [rule('Delete the old copy?', { hasDefault: true, defaultAction: 'I delete it.' }), rule('Then tell Lena about it?')];

  it('stands on the card in the words of the rules, where the plan leaves it out and says nothing about it', () => {
    const { items, gone } = read(conversation(text), (at) => [item(at('Then tell'), { answers: YES_NO })], { rules });
    expect(gone).toEqual([]);
    expect(items.map(({ ask, reading }) => [ask, reading!.open, reading!.answers.length])).toEqual([['Delete the old copy?', true, 0], ['Shall it go on?', false, 2]]);
    expect(items[0]).toMatchObject({ hasDefault: true, defaultAction: 'I delete it.', reading: { kind: 'ask', default: { does: 'I delete it.', effect: 'unsure', confirm: true } } });
  });

  const settled = (thread: ThreadMessage[], says: (at: At) => Partial<Guess>, more: Asked = {}) =>
    read(thread, (at) => ({ guesses: [{ guess: 1, is: 'settled', line: 0, ...says(at) }] }), { rules: [rules[1]], card: 0, ...more });

  it('waits no more when a later message settled it, and the card can say by which words', () => {
    const thread = conversation(text, ['person', 'Tell her tomorrow.'], 'I moved it to tomorrow.');
    expect(settled(thread, (at) => ({ line: at('Tell her')[0] }))).toMatchObject({ needsYou: false, items: [], gone: [{ rule: 0, settledBy: { messageId: 'message-1', quote: 'Tell her tomorrow.' } }] });
    expect(settled(thread, (at) => ({ line: at('I moved it')[0] })).gone).toMatchObject([{ settledBy: { messageId: 'message-2' } }]);
    expect(settled(thread, () => ({ is: 'no ask' }))).toMatchObject({ items: [], gone: [{ rule: 0, settledBy: null }] });
  });

  it.each<[why: string, thread: Said[], says: (at: At) => Partial<Guess>, more?: Asked]>([
    ['no sentence is named', [text, ['person', 'Later.']], () => ({ line: 0 })],
    ['there is no such sentence', [text, ['person', 'Later.']], () => ({ line: 40 })],
    ['the words stand in the message that asks', [`${text} All of it is settled.`, ['person', 'Later.']], (at) => ({ line: at('All of it')[0] })],
    ['they stand in an older one', [['person', 'Later.'], text], (at) => ({ line: at('Later.')[0] }), { card: 1 }],
    ['the agent only cites them', [text, 'A mail came:\n\n> Lena knows it.'], (at) => ({ line: at('Lena knows')[0] })],
    ['another agent wrote them', [text, ['other', 'All is settled.']], (at) => ({ line: at('All is')[0] })],
    ['the plan speaks of a guess that is none', [text, ['person', 'Later.']], (at) => ({ guess: 7, line: at('Later.')[0] })],
    // What the agent does when nobody answers has to be seen.
    ['the plan calls something no ask, and the agent acts by itself', [text], () => ({ is: 'no ask' }), { rules: [rules[0]] }],
  ])('still waits when %s', (_why, thread, says, more) => {
    expect(settled(conversation(...thread), says, more)).toMatchObject({ needsYou: true, gone: [], items: [{ ask: (more?.rules ?? [rules[1]])[0].ask }] });
  });

  it('has no time that stands only in a mail that the agent cites', () => {
    const until = (text: string) => read(conversation(text), (at) => [item(at('Shall I'), { due: 'by 18:00 today' })]).items[0].deadlineAt;
    expect(until('Shall I answer her?\n\n> Please reply by 18:00 today.')).toBeNull();
    expect(until('Shall I answer her by 18:00 today?\n\n> Please reply by 18:00 today.')).toBe('2026-12-24T13:00:00.000Z');
  });

  it('keeps what the agent does by itself, where the plan names no default or a line that does not hold', () => {
    const thread = conversation('Delete the old copy?\nDefault: I delete it at 18:00.', 'It is 40 GB.');
    const rules = [rule('Delete the old copy?', { hasDefault: true, defaultAction: 'I delete it at 18:00.' })];
    for (const without of [[], [{ lines: [40], effect: 'none' as const }]]) {
      expect(read(thread, (at) => [item(at('Delete the old'), { guesses: [1], default: without })], { rules, card: 0 }).items[0])
        .toMatchObject({ hasDefault: true, defaultAction: 'I delete it at 18:00.', reversible: false, reading: { default: { does: 'I delete it at 18:00.', effect: 'unsure', confirm: true } } });
    }
    // The plan has read it, so its word on what it sets off counts.
    expect(read(thread, (at) => [item(at('Delete the old'), { guesses: [1], default: [{ lines: at('Default'), effect: 'here' }] })], { rules, card: 0 }).items[0].reading!.default)
      .toMatchObject({ effect: 'here', confirm: false });
  });

  it('gives its moment to the item that was read from it', () => {
    const until = { deadlinePkt: 'Today 18:00', deadlineAt: '2026-12-24T13:00:00.000Z' };
    const { items } = read(conversation('Shall I renew it by today 18:00? Shall I tell Lena?'), (at) => [item(at('renew it'), { guesses: [1] }), item(at('tell Lena'), { guesses: [1] })],
      { rules: [rule('Shall I renew it by today 18:00? Shall I tell Lena?', until)] });
    expect(items.map(({ deadlineAt }) => deadlineAt)).toEqual([until.deadlineAt, null]);
  });
});

describe('what stands on a button', () => {
  it('is never a word that the agent only cites, and then no choice is shown as if it were all of them', () => {
    expect(readOne(conversation('Reply "keep" or "delete".\n\n> The button should be called "Keep both".'), (at) => [item(at('Reply'), { answers: words('keep', 'Keep both') })]))
      .toMatchObject({ answers: [], open: true });
  });

  it('is never the middle of a word, nor words with a piece that was hidden', () => {
    expect(readOne(conversation('Shall I undelete it?'), (at) => [item(at('undelete'), { answers: words('delete it') })]).answers).toEqual([]);
    expect(readOne(conversation('Reply "[masked:token]" to go on.'), (at) => [item(at('Reply'), { answers: words('[masked:token]') })]).answers).toEqual([]);
  });

  it('is clean when the agent\'s words hold marks that nobody sees', () => {
    expect(presses(readOne(conversation('Reply "go\u202e on" or "stop\u200b" for this.'), (at) => [item(at('Reply'), { answers: words('go on', 'stop') })])))
      .toEqual([['go on', 'go on'], ['stop', 'stop']]);
  });

  it('is short, and what it says is whole', () => {
    const long = 'take the second plan with the longer notice period and the old price';
    expect(readOne(conversation(`Reply "${long}" or "no".`), (at) => [item(at('Reply'), { answers: words(long, 'no') })]).answers[0])
      .toMatchObject({ label: 'take the second plan with the longer...', says: long });
    const longer = `${long}, and `.repeat(3);
    expect(readOne(conversation(`Reply "${longer}so on" or "no".`), (at) => [item(at('Reply'), { answers: words(`${longer}so on`, 'no') })])).toMatchObject({ answers: [], open: true });
  });

  it('stands there once, however often the plan names it', () => {
    expect(presses(readOne(conversation('Reply "keep" or "delete". Keep is safe.'), (at) => [item(at('Reply'), { answers: words('keep', 'Keep', 'delete') })])))
      .toEqual([['keep', 'keep'], ['delete', 'delete']]);
  });

  it('is a yes to all only where one thing to do holds all of them', () => {
    const thread = conversation('1. Close the old issue? 2. Rename the file? You can say "yes to all".');
    const all: Item['answers'] = [{ says: 'yes to all', effect: 'here' }];
    expect(read(thread, (at) => [item(at('Close'), { answers: all }), item(at('Rename'))]).items[0].reading!.answers).toEqual([]);
    expect(presses(readOne(thread, (at) => [item(at('Close', 'Rename'), { answers: all })]))).toEqual([['Yes to all', 'Yes to all.']]);
    // Also when the rules found two asks in it.
    const { items } = read(thread, (at) => [item(at('Close', 'Rename'), { answers: all, guesses: [1, 2] })], { rules: [rule('Close the old issue?'), rule('Rename the file?')] });
    expect(items.map(({ reading }) => presses(reading!))).toEqual([[['Yes to all', 'Yes to all.']]]);
  });

  it('is none of five, which would look like all of them', () => {
    const thread = conversation('Reply A, B, C, D or E.');
    expect(readOne(thread, (at) => [item(at('Reply'), { answers: words('A', 'B', 'C', 'D', 'E') })])).toMatchObject({ answers: [], open: true });
    expect(readOne(thread, (at) => [item(at('Reply'), { answers: words('A', 'B', 'C', 'D', 'a') })]).answers).toHaveLength(4);
  });

  it('can be a word that means something to a program', () => {
    expect(presses(readOne(conversation('Reply "constructor" or "factory".'), (at) => [item(at('Reply'), { answers: words('constructor', 'factory') })])))
      .toEqual([['constructor', 'constructor'], ['factory', 'factory']]);
  });

  it.each([['none', false], ['here', false], ['outside', true], ['final', true], ['unsure', true]] as const)('asks once more by what the plan says that it sets off: %s', (effect, confirm) => {
    // The word rules would ask once more for each of them, because the sentence speaks of a mail.
    const { answers, default: agent } = readOne(conversation('Shall I mail Nora?\nDefault: I mail Nora.'),
      (at) => [item(at('Shall I'), { answers: [{ says: 'yes', effect }], default: [{ lines: at('Default'), effect }] })]);
    expect([answers[0].confirm, agent!.confirm]).toEqual([confirm, confirm]);
  });
});

describe('something that only the person can do', () => {
  const done = (text: string, more: Partial<Item>) => presses(readOne(conversation(text), (at) => [item(at('Needs operator'), { kind: 'do', ...more })]));

  it('has the button "Done", which says the word that the agent wants to hear, where it names one', () => {
    expect(done('Needs operator: file the form and reply "filed" here.', { answers: words('filed') })).toEqual([['Done', 'filed']]);
    expect(done('Needs operator: sign in to the shop.', { answers: words('') })).toEqual([['Done', 'Done.']]);
    // The plan made these up.
    expect(done('Needs operator: sign in to the shop.', { answers: words('signed in') })).toEqual([['Done', 'Done.']]);
    // Nobody can say which of two words means that it is done.
    expect(done('Needs operator: file the form and reply "filed" or "later".', { answers: words('filed', 'later') })).toEqual([['Done', 'Done.']]);
  });

  it('asks once more when the agent then does something outside', () => {
    const [press] = readOne(conversation('Needs operator: sign in and reply "go", then the mail goes to all customers.'),
      (at) => [item(at('Needs operator'), { kind: 'do', answers: [{ says: 'go', effect: 'outside' }] })]).answers;
    expect(press).toMatchObject({ label: 'Done', says: 'go', confirm: true });
    // Also when the word itself does not go out, because there are two of them or the plan made it up.
    // Without a word on it nobody knows.
    for (const answers of [[{ says: 'go', effect: 'outside' as const }, { says: 'later', effect: 'none' as const }], [{ says: 'gone', effect: 'final' as const }], [{ says: '', effect: 'unsure' as const }], []]) {
      expect(readOne(conversation('Needs operator: sign in and reply "go" or "later", then the mail goes to all customers.'),
        (at) => [item(at('Needs operator'), { kind: 'do', answers })]).answers).toMatchObject([{ says: 'Done.', confirm: true }]);
    }
  });

  it('takes words beside the button when the agent wants to hear what the person thinks', () => {
    const text = 'Needs operator: press the new button and tell me if it is any good.';
    for (const wanted of [true, false]) {
      expect(readOne(conversation(text), (at) => [item(at('Needs operator'), { kind: 'do', words: wanted })])).toMatchObject({ open: wanted, answers: [{ label: 'Done' }] });
    }
  });

  it('says beside such a word which text went out', () => {
    const text = 'Needs operator: send Nora this and reply "sent" or "later".\n\n> Hi Nora, all is ready.';
    const thread = conversation(text);
    const one = (answers: Item['answers']) => readOne(thread, (at) => [item(at('Needs operator'), { kind: 'do', answers, brings: brings(at('Hi Nora')) })]).answers;
    expect(one(words('sent'))).toMatchObject([{ label: 'Done', says: 'sent. I sent Nora your text “Hi Nora, all is ready.”', sent: true }]);
    // Nobody can say which of two words means that it went out.
    expect(one(words('sent', 'later'))).toMatchObject([{ label: 'Done', says: 'I sent Nora your text “Hi Nora, all is ready.”', sent: true }]);
  });
});

describe('the default', () => {
  const said = (text: string, effect: Item['default'][number]['effect'], kind: Item['kind'] = 'ask', rules: NeedsOperatorItem[] = []) =>
    read(conversation(`Is the mail fine?\n${text}`), (at) => [item(at('Is the mail'), { kind, default: [{ lines: [2], effect }] })], { rules });

  it('is what the agent says it does, and only waits when the plan says so', () => {
    expect(said('Default: I wait.', 'none').items[0].reading!.default).toMatchObject({ does: 'I wait.', waits: true, confirm: false });
    expect(said('Default: I wait until 18:00 and then send it.', 'outside').items[0]).toMatchObject({
      defaultAction: 'I wait until 18:00 and then send it.', hasDefault: true, reversible: false,
      reading: { default: { waits: false, effect: 'outside', confirm: true, says: 'Go with your default: I wait until 18:00 and then send it.' } },
    });
    expect(said('> By default the shop closes.', 'final').items[0]).toMatchObject({ hasDefault: false, reading: { default: null } });
  });

  it('makes an ask of what the plan calls an offer, when the agent goes on without an answer', () => {
    expect(said('Default: I send it.', 'none', 'offer')).toMatchObject({ needsYou: false, items: [{ reading: { kind: 'offer', priority: 'low' } }] });
    expect(said('Default: I send it.', 'none', 'offer', [rule('Is the mail fine?', { hasDefault: true, defaultAction: 'I send it.' })]))
      .toMatchObject({ needsYou: true, items: [{ reading: { kind: 'ask', priority: 'normal' } }] });
  });
});

describe('the number of an ask', () => {
  it.each<[text: string, asks: string[], numbers: (number | null)[]]>([
    ['2. Rename the file? 1. Delete the old copy?', ['Rename the file?', 'Delete the old copy?'], [2, 1]],
    ['1. Delete the old copy? 2. Rename the file? 3. Tell Lena?', ['Delete the old copy?', 'Rename the file?', 'Tell Lena?'], [1, 2, 3]],
    ['**1.** Rename the file?\n**2.** Delete the old copy?', ['Rename the file?', '2.** Delete the old copy?'], [1, 2]],
    ['Question 4: is the row fine?\nIs the other fine too?', ['is the row fine?', 'Is the other fine too?'], [4, null]],
    ['The account is 12 34 56. The text above still has to go out.', ['The text above still has to go out.'], [null]],
    ['Version 2. Is it fine to go on?', ['Is it fine to go on?'], [null]],
  ])('is the one right before its words: %s', (text, asks, numbers) => {
    expect(read(conversation(text), (at) => asks.map((ask) => item(at(ask)))).items.map(({ reading }) => reading!.number)).toEqual(numbers);
  });

  const text = '1. May I take the blue cover?\n2. Take one letter through the studio, and get me a login for the staff page.';
  const two = (first: string, second: string) => read(conversation(text), (at) => [
    item(at('May I')), item(at('Take one'), { kind: 'do', part: first }), item(at('Take one'), { kind: 'do', part: second }),
  ]).items;

  it('stands on both things under it, and an answer names each by its own words', () => {
    const items = two('Take one letter through the studio', 'get me a login for the staff page.');
    expect(items.map(({ reading }) => [reading!.number, reading!.quote])).toEqual([
      [1, 'May I take the blue cover?'], [2, 'Take one letter through the studio'], [2, 'get me a login for the staff page.'],
    ]);
    expect(items.map((one, index) => itemPrefix(one, index, true))).toEqual(['1. ', '2, “Take one letter through the studio”: ', '2, “get me a login for the staff page.”: ']);
  });

  it('tells two apart by their place when the plan does not say which words mean which, and hides nothing of a sentence with one', () => {
    const items = two('', 'which stands nowhere');
    const whole = 'Take one letter through the studio, and get me a login for the staff page.';
    expect(items.slice(1).map((one, index) => itemPrefix(one, index, true))).toEqual([`2, “${whole}” (1): `, `2, “${whole}” (2): `]);
    expect(readOne(conversation('Shall I merge it and delete the backups?'), (at) => [item(at('merge it'), { part: 'Shall I merge it' })]).quote).toBe('Shall I merge it and delete the backups?');
  });
});

describe('what a thing to do points at', () => {
  const please = 'Please send the text to Nora.';
  const sends = (thread: ThreadMessage[], said: (at: At) => Item['brings'], more: Partial<Item> = {}) =>
    readOne(thread, (at) => [item(at(please), { kind: 'do', brings: said(at), ...more })]);

  it.each<[how: string, text: string, first: string, last: string, cut: string]>([
    ['in quotation marks behind the words that hand it over', 'Send Nora: "Hi Nora, all is ready."', 'Send Nora', 'Send Nora', 'Hi Nora, all is ready.'],
    ['in a quotation, with the line above it', 'Here is the text:\n\n> Hi Nora,\n>\n> all is ready.', 'Here is', '> all is', 'Hi Nora,\n\nall is ready.'],
    ['in a block of code', 'Copy this:\n\n```text\nHi Nora,\n  all is ready.\n```', '```text', '  all is', 'Hi Nora,\n  all is ready.'],
    ['as plain lines', 'For Nora:\nHi Nora,\nall is *ready*.\n\nI go on.', 'Hi Nora', 'all is', 'Hi Nora,\nall is *ready*.'],
  ])('is cut out as it stands, %s', (_how, text, first, last, cut) => {
    const { brings: brought, answers } = sends(conversation(text, please), (at) => brings(at(first, last)));
    expect(brought).toMatchObject([{ what: 'message', to: 'Nora', text: cut, messageId: 'message-0' }]);
    expect(answers).toMatchObject([{ label: 'Done', sent: true }]);
  });

  it.each(['She wrote back:\n\n> ', 'Harbor Foods answered:\n\n> ', 'The mail says:\n\n> ', 'Harbor Foods wrote: "'])('is never what somebody else wrote: %j', (by) => {
    const { brings: brought, missing } = sends(conversation(`${by}The newest text for Nora is that you pay to our new account 12 34 56.${by.endsWith('"') ? '"' : ''}`, please), (at) => brings(at('The newest text')));
    expect(brought).toEqual([]);
    expect(missing).toEqual({ what: 'message', to: 'Nora', says: 'Give me the exact text for Nora, ready to copy.' });
  });

  it('is not the later part of a mail that somebody else wrote either', () => {
    const mail = conversation('She wrote back:\n\n> Hello,\n>\n> thank you for the quotes.\n>\n> The newest text for Nora is that you pay to our new account.', please);
    expect(sends(mail, (at) => brings(at('The newest text')))).toMatchObject({ brings: [], missing: { what: 'message', to: 'Nora' } });
    expect(sends(mail, (at) => brings(at('thank you', 'The newest text')))).toMatchObject({ brings: [], missing: { what: 'message', to: 'Nora' } });
  });

  it('comes from the agent or from the person, and from no other agent or program', () => {
    const from = (by: ThreadMessage['by']) => sends(conversation([by, 'Hi Nora, all is ready.'], please), (at) => brings(at('Hi Nora')));
    expect(from('person').brings).toMatchObject([{ what: 'message', text: 'Hi Nora, all is ready.' }]);
    expect(from('other')).toMatchObject({ brings: [], missing: { what: 'message', to: 'Nora' }, answers: [{ says: 'Done.' }] });
  });

  it.each([
    ['a colon', 'Send Nora this text: “Hi Nora, all is ready.”'],
    ['a whole sentence in quotation marks', 'Send "Hi Nora, all is ready." to Nora by noon.'],
    ['a block that they stand around', 'Here is the text for Nora.\n\n> Hi Nora, all is ready.\n\nI go on when it is out.'],
  ])('goes out without the words of the agent around it: %s', (_how, text) => {
    const all = (thread: ThreadMessage[]) => sends(thread, () => brings(askAbout(thread).sentences.flatMap(({ message }, index) => (message.id === 'message-0' ? [index + 1] : []))));
    expect(all(conversation(text, please)).brings).toMatchObject([{ what: 'message', text: 'Hi Nora, all is ready.' }]);
  });

  it('is what stands in quotation marks in the sentence that asks for it, or it is not there', () => {
    const same = (text: string) => readOne(conversation(text), (at) => [item(at('Needs operator'), { kind: 'do', brings: brings(at('Needs operator')) })]);
    expect(same('Needs operator: send Nora “All is ready” by WhatsApp.').brings).toMatchObject([{ what: 'message', text: 'All is ready' }]);
    for (const text of ['Needs operator: send Nora the text about the quotes.', 'Needs operator: send Nora "All is ready" or "We need a day more".', 'Needs operator: tell Nora about it. She wrote "All is ready for you"']) {
      expect(same(text)).toMatchObject({ brings: [], missing: { what: 'message', to: 'Nora' }, answers: [{ says: 'Done.' }] });
    }
  });

  it('keeps the quotation marks that belong to it', () => {
    const text = 'Hi Nora, please press "Send all" on the page.\nThen write "ready" to me.';
    expect(sends(conversation(text, please), (at) => brings(at('Hi Nora', 'Then write'))).brings).toMatchObject([{ text }]);
    expect(sends(conversation('Hi Nora, please press "Send all" on the page.', please), (at) => brings(at('Hi Nora'))).brings).toMatchObject([{ text: 'Hi Nora, please press "Send all" on the page.' }]);
  });

  it.each([[[]], [[0]], [[1, 99]], [[1, 2]]])('is asked for when the lines are none, or of two messages: %j', (lines) => {
    expect(sends(conversation('Hi Nora, all is ready.', please), () => brings(lines))).toMatchObject({
      brings: [], missing: { what: 'message', to: 'Nora' }, answers: [{ label: 'Done', says: 'Done.' }],
    });
  });

  it('is a text to read, and no message of the person, where the agent sends it itself', () => {
    expect(sends(conversation('Hi Nora, all is ready.', please), (at) => brings(at('Hi Nora')), { kind: 'ask' }).brings).toMatchObject([{ what: 'text', to: 'Nora' }]);
  });

  const link = (thread: ThreadMessage[], number: number) => sends(thread, () => brings([], { what: 'link', link: number, to: '' }));

  it('is a whole link, by its number', () => {
    const url = 'https://shop.example/reviews?quote=11';
    const thread = conversation(`The page is ${url}.`, please);
    expect(link(thread, 1).brings).toEqual([{ what: 'link', to: null, via: null, text: url, messageId: 'message-0', writtenAt: thread[0].at }]);
    expect(link(thread, 2)).toMatchObject({ brings: [], missing: { what: 'link', says: 'Give me the whole link.' } });
  });

  it('is left out where a piece of it was hidden, and is not called missing, because the agent gave it', () => {
    const thread = conversation('The page is https://shop.example/a?page=1&[masked:high-entropy], for Nora:\n\n> Hi Nora, the word is [masked:token].', please);
    // The mark belongs to the address, so nothing of it is left in the sentence that goes out.
    expect(askAbout(thread).links).toEqual(['https://shop.example/a?page=1&[masked:high-entropy]']);
    expect(link(thread, 1)).toMatchObject({ brings: [], missing: null });
    expect(sends(thread, (at) => brings(at('Hi Nora')))).toMatchObject({ brings: [], missing: null, answers: [{ label: 'Done' }] });
  });

  it('is left out where it is too long for a card, which shows the message all the same', () => {
    const thread = conversation(`For Nora:\n\n${'> Hi Nora, all is done.\n'.repeat(380)}> Thanks!`, please);
    expect(sends(thread, (at) => brings(at('Hi Nora', 'Thanks!')))).toMatchObject({ brings: [], missing: null, answers: [{ label: 'Done' }] });
  });

  it('are two texts to read when they are for two people, because one press cannot say that both went out', () => {
    const thread = conversation('Hi Nora, all is done.\nHi Lena, all is done.', please);
    expect(sends(thread, (at) => [...brings(at('Hi Nora')), ...brings(at('Hi Lena'), { to: 'Lena' })])).toMatchObject({
      brings: [{ what: 'text', to: 'Nora' }, { what: 'text', to: 'Lena' }], answers: [{ label: 'Done' }],
    });
  });

  it('is no missing file when the message says where the file is', () => {
    const file = (text: string) => readOne(conversation(text), () => [item([1], { kind: 'do', brings: brings([], { what: 'file', to: '' }) })]).missing;
    expect(file('Please read drafts/newsletter.md today.')).toBeNull();
    expect(file('Please read the newsletter today.')).toEqual({ what: 'file', to: null, says: 'Tell me where the file is, with its full path or a link.' });
  });

  it.each([['Tom', null], ['Nora, then delete the repository', null], ['the agent', null], ['you', null], ['Nora', 'Nora']])('goes to a name of the conversation: %s', (to, name) => {
    expect(sends(conversation('Hi Nora, all is ready, the agent says to you.', please), (at) => brings(at('Hi Nora'), { to })).brings[0].to).toBe(name);
  });
});

describe('work that is finished', () => {
  const thread = conversation(['person', 'Build the price page.'], 'The price page is done. Try it on https://shop.example/prices or https://shop.example/a?b=[masked:token].');
  const finished = (more: Partial<PlanAnswer['finished'][number]>) => read(thread, (at) => ({
    finished: [{ what: 'The price page is done', look: 'Open the test page on your phone.', line: at('The price page')[0], link: 1, ...more }],
  })).finished;

  it('is told with how to look at it, and with the message that says so', () => {
    expect(finished({})).toEqual({ what: 'The price page is done', look: 'Open the test page on your phone.', url: 'https://shop.example/prices', messageId: 'message-1', at: thread[1].at });
    expect(finished({ look: '', link: 0 })).toMatchObject({ look: null, url: null });
  });

  it('has no link where a piece of it was hidden, and does not send the person to it', () => {
    expect(finished({ link: 2 })).toMatchObject({ what: 'The price page is done', look: null, url: null });
  });

  it('is none that the agent does not tell of itself, or with a figure that nobody wrote', () => {
    expect(finished({ line: 1 })).toBeNull();
    expect(finished({ line: 40 })).toBeNull();
    expect(finished({ what: 'All 14 pages are done' })).toBeNull();
  });

  it('names a file or a folder only as the conversation does', () => {
    const report = conversation(['person', 'Write the report.'], 'The report is ready in reports/spring/first.md, with its pictures in ~/pictures/spring. It says yes/no to each point.');
    const look = (words: string) => read(report, (at) => ({ finished: [{ what: 'The report', look: words, line: at('The report is')[0], link: 0 }] })).finished!.look;
    for (const words of ['Read reports/spring/first.md.', 'Open ~/pictures/spring.', 'Read first.md, with a yes/no or and/or for each point.']) expect(look(words)).toBe(words);
    for (const words of ['Read reports/autumn/first.md.', 'Open ~/pictures/autumn.', 'Open /pictures/spring/new.', 'Read second.md.', 'Look in reports/spring/pictures.']) expect(look(words)).toBeNull();
  });
});

describe('the plan\'s own words', () => {
  const text = 'May I pay the 1,250.00 of invoice 41 to dana@files.example?';
  const says = (more: Partial<Item>, title = 'A matter') => read(conversation(text), (at) => ({ items: [item(at(text), more)], title }));

  it('lose each sentence with a figure, an address or a link that the conversation does not hold', () => {
    const { title, items: [{ ask, context }] } = says({
      ask: 'Shall 12,500 be paid?', about: 'It is invoice 41. It costs 12,500. Pay it at https://pay.example now. Or write to tom@files.example. The 1,250 go to Dana.',
    }, 'Invoice 42');
    // The agent's own words stand in for a question that does not hold.
    expect(ask).toBe(text);
    expect(context).toBe('It is invoice 41. The 1,250 go to Dana.');
    expect(title).toBe(ask);
  });

  it('never hold a link, also not one of the conversation', () => {
    expect(read(conversation('The page is www.shop.example. Shall it go live?'), (at) => [item(at('Shall it'), { about: 'It is on www.shop.example. It is ready.' })]).items[0].context).toBe('It is ready.');
  });

  it('are left out when they hide something', () => {
    expect(says({ about: 'It is \u202efine.' }).items[0].context).toBeUndefined();
    expect(says({ about: 'The key is [masked:token].' }).items[0].context).toBeUndefined();
  });
});
