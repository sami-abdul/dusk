import { afterEach, describe, expect, it, vi } from 'vitest';
import { FLOW_ANSWER_STANDS_MS, FLOW_STATES, type FlowAnswer, type FlowList, type FlowPoint } from '../contracts/flow.js';
import {
  answerKey, answerPlace, answersWords, answerStands, askedFirst, askedIn, dayWords, forWords, hasGivenUp, inTurn, isAnswered, isPoint, isWholeAsk, keyOf,
  linkWords, LONG_TEXT, madeWords, namedIn, NO_REASON, numberOf, onTheWay, partOf, placeList, placeOf, pointSearch, questionOf, reasonOf, reasonsOf, sinceOf, tally, threadOf, titleOf,
  wholeOf, wordsOf, type Entry, type PlacedList,
} from '../flow.js';
import { flowAnswerRequestSchema, flowAnswerSchema, flowListSchema } from '../schemas.js';
import { flowShop, largeFlowShop } from './fixtures/flow-shop.js';

const NOW = Date.parse('2027-03-02T17:00:00.000Z');
const HOUR = 3_600_000;
const shop = placeList(flowShop(NOW));
const point = (id: string, list = shop) => list.entries.get(id)!;
const asked = (id: string, list = shop) => list.asks.get(id)!;
/** The shop, or a list as small as one can be, with something changed. */
const shopWith = (change: (list: FlowList) => void): PlacedList => {
  const list = flowShop(NOW);
  change(list);
  return placeList(list);
};
const small = (points: Partial<FlowPoint>[], over: Partial<FlowList> = {}): PlacedList => placeList({
  made: new Date(NOW).toISOString(), threads: [], products: [{ id: 'p', name: 'Post', steps: ['Planned', 'Built', 'Live'], parts: [{ id: 'a', name: 'Letters' }] }],
  points: points.map((one, at) => ({ id: `p-${at}`, title: `Point ${at}`, state: 'stuck', ...(one.product === undefined && { part: 'a' }), ...one })), questions: [], groups: [], changes: [], ...over,
});

describe('finding a point', () => {
  it('takes every word in any order across the title, number and ID, keeping punctuation', () => {
    const find = pointSearch(shop);
    expect(find('  ORDER  3.2\tCart-12 two ')).toEqual([point('cart-12')]);
    expect(find('order 3.4 cart-12 two')).toEqual([]);
    expect(find('cart12')).toEqual([]);
    expect(find('   ')).toEqual([]);
  });

  it('keeps list order within number and ID prefixes, title prefixes and the remaining matches', () => {
    const list = small([
      { title: 'Page 3.2' }, { title: '3.2 ends' }, { number: '3.2' },
      { id: '3.20' }, { number: '3.2', title: '3.2 starts' }, { title: '3.21 starts' }, { number: '13.2' },
    ]);
    expect(pointSearch(list)('3.2').map(({ id }) => id)).toEqual(['p-2', 'p-4', '3.20', 'p-1', 'p-5', 'p-0', 'p-6']);
  });

  it('ranks an exact ID ahead of its prefixes', () => {
    const list = small([{ id: 'post-100' }, { id: 'post-10' }, { id: 'post-1' }]);
    expect(pointSearch(list)('POST-1').map(({ id }) => id)).toEqual(['post-1', 'post-100', 'post-10']);
  });

  it('uses the start of the whole query to rank titles', () => {
    const list = small([{ title: 'Post a letter today' }, { title: 'Post today' }]);
    expect(pointSearch(list)('post today')).toEqual([list.points[1], list.points[0]]);
  });

  it('finds a letter or a long word past the visible part of the title', () => {
    const list = small([{ title: 'a'.repeat(2900) + 'É'.repeat(100), id: 'Straße-一' }]);
    const find = pointSearch(list);
    expect(find('é')).toEqual(list.points);
    expect(find('é'.repeat(100))).toEqual(list.points);
    expect(find('STRAßE-一')).toEqual(list.points);
  });

  it('leaves out changes, whole questions and the text of a point’s question', () => {
    const find = pointSearch(shop);
    expect(find('Show the last order on the first page')).toEqual([]);
    expect(find('Which language does the shop open in?')).toEqual([]);
    expect(find('Whose address is on the bill?')).toEqual([]);
  });

  it('leaves a point out only while its own question has an open card', () => {
    const list = small([{ id: 'cart-12', ask: asked('ask-12').ask }, { id: 'cart-120' }]);
    const find = pointSearch(list);
    expect(find('cart-12', new Set(['ask-12']))).toEqual([list.points[1]]);
    expect(find('cart-12', new Set(['ask-14']))).toEqual(list.points);
  });
});

describe('where each entry stands', () => {
  it('makes up a shop that the server could hand on', () => {
    for (const list of [flowShop(NOW), largeFlowShop(NOW, 20, 40)]) expect(flowListSchema.parse(list)).toEqual(list);
  });

  it('counts every point once in its product and its line', () => {
    const { points: given } = flowShop(NOW);
    expect(shop.points).toHaveLength(given.length);
    expect(shop.products.map(({ points }) => points.length).reduce((a, b) => a + b)).toBe(given.length);
    for (const { points, lines } of shop.products) expect(lines.flatMap((line) => line.points)).toHaveLength(points.length);
    expect(shop.products.map(({ lines }) => lines.map(({ name }) => name).at(-1))).toEqual(['Gift cards', 'Not linked to a part', 'Receipts']);
    expect(shop.groups.map(({ changes }) => changes.length)).toEqual([7, 3, 4]);
    expect(shop.changes.filter(hasGivenUp)).toHaveLength(7);
  });

  it('knows the step of what has one, and says so where nobody does', () => {
    const steps = (points: Partial<FlowPoint>[]) => small(points).points.map(({ step }) => step);
    expect(steps([{ at: 'Built' }, { at: 'Live' }, {}])).toEqual(['Built', null, null]);
    expect(steps([{ state: 'proven', at: 'Live' }, { state: 'proven' }, { state: 'not_started' }, { state: 'not_started', at: 'Built' }])).toEqual(['Live', null, 'Planned', 'Built']);
    expect(small([{ state: 'not_started' }], { products: [{ id: 'p', name: 'Post', steps: [], parts: [{ id: 'a', name: 'Letters' }] }] }).points[0].step).toBeNull();
  });

  it('names the place of a point, a change and a question about a whole', () => {
    const say = (one: Entry) => placeOf(one, shop);
    expect(say(point('cart-12'))).toBe('Web shop, Cart and checkout');
    expect(partOf(point('cart-12'), shop)).toBe('Cart and checkout');
    expect(say(point('job-7'))).toBe('Warehouse, not linked to a part');
    expect(say(point('141'))).toBe('Small repair');
    expect(say(asked('ask-31'))).toBe('A question about the whole part');
    expect(say(asked('ask-30'))).toBe('A question about the whole product');
    expect([asked('ask-31'), asked('ask-30')].map((one) => isWholeAsk(one) && wholeOf(one, shop))).toEqual(['Web shop, Orders and returns', 'Web shop']);
  });

  it('keeps a part, a product and a point apart that share an ID, whatever it is', () => {
    const list = small([{ id: 'constructor', part: '__proto__' }, { id: 'p', product: 'p' }, { id: 'rest:p', part: 'rest:p' }], {
      products: [{ id: 'p', name: 'Post', steps: [], parts: [{ id: '__proto__', name: 'Letters' }, { id: 'rest:p', name: 'Parcels' }] }],
    });
    expect(list.products[0].lines.map(({ name, points }) => [name, points.map(({ id }) => id)])).toEqual([['Letters', ['constructor']], ['Parcels', ['rest:p']], ['Not linked to a part', ['p']]]);
    expect(list.entries.get('toString')).toBeUndefined();
  });

  it('keeps a part without points', () => {
    expect(small([]).products[0].lines).toMatchObject([{ name: 'Letters', points: [] }]);
  });
});

describe('what an answer belongs to', () => {
  it('finds the question of an agent by its ID alone', () => {
    expect(answerPlace(shop, { ask: 'ask-12' })).toMatchObject({ ask: { id: 'ask-12' }, question: { question: 'Whose address is on the bill?' }, entry: { id: 'cart-12' }, about: 'cart-12 (3.2)', thread: { name: 'lead', id: 'thread-lead' } });
    expect(answerPlace(shop, { ask: 'ask-31' })).toMatchObject({ entry: null, about: 'Web shop, Orders and returns' });
    expect(answerPlace(shop, { ask: 'ask-30' })).toMatchObject({ entry: null, about: 'Web shop' });
    expect(answerPlace(shop, { ask: 'ask-20' })).toMatchObject({ entry: { id: '141' }, about: '141' });
  });

  it('finds the standard question of an entry, or nothing asked there', () => {
    expect(answerPlace(shop, { entry: 'cart-17', reason: 'Tests are red' })).toMatchObject({ ask: null, question: { reason: 'Tests are red' }, entry: { id: 'cart-17' }, about: 'cart-17' });
    expect(answerPlace(shop, { entry: 'cart-14', reason: 'Waits for another change' })).toMatchObject({ ask: null, question: null, about: 'cart-14 (3.4)' });
    expect(answerPlace(shop, { entry: '158', reason: 'Collides in two files' })).toMatchObject({ question: null, about: '158' });
  });

  it('has no place for what is gone, and none at a question that the person has not seen', () => {
    expect(answerPlace(shop, { ask: 'ask-99' })).toBeNull();
    expect(answerPlace(shop, { entry: 'cart-99' })).toBeNull();
    expect(answerPlace(shop, { ask: 'cart-12' })).toBeNull();
    expect(answerPlace(shop, { entry: 'ask-30' })).toBeNull();
    for (const reason of ['Tests are red', undefined]) expect(answerPlace(shop, { entry: 'cart-12', reason })).toBeNull();
    expect(answerPlace(shop, {})).toBeNull();
  });

  it('counts an answer to one standard question never for another that has the same answers', () => {
    const answers = [{ label: 'Try again' }, { label: 'Leave it' }];
    const list = small([{ why: { reason: 'Tests are red' } }, { why: { text: 'Nobody knows.' } }, {}], {
      questions: [{ reason: 'Tests are red', question: 'Run the tests once more?', answers }, { reason: 'Turned down', question: 'Write it anew?', answers }],
    });
    expect(answerPlace(list, { entry: 'p-0', reason: 'Tests are red' })).toMatchObject({ question: { question: 'Run the tests once more?' } });
    for (const reason of ['Turned down', undefined]) expect(answerPlace(list, { entry: 'p-0', reason })).toBeNull();
    // Both without a reason is the same one
    for (const entry of ['p-1', 'p-2']) expect(answerPlace(list, { entry })).toMatchObject({ question: null, about: entry });
    expect(answerPlace(list, { entry: 'p-2', reason: 'Tests are red' })).toBeNull();
  });

  it('keeps the reason the person saw through the press and the snapshot', () => {
    const press = { id: 'press-1', entry: 'cart-17', reason: 'Tests are red', answer: 'Try again' };
    expect(flowAnswerRequestSchema.parse(press)).toEqual(press);
    const sent = { ...press, at: new Date(NOW).toISOString(), state: 'sent' };
    expect(flowAnswerSchema.parse(sent)).toEqual(sent);
    expect(flowAnswerSchema.safeParse({ ...sent, reason: undefined }).success).toBe(true);
  });

  it('goes to the named thread, else to the first one, else to nobody', () => {
    const to = (name: string | undefined, threads = flowShop(NOW).threads) => threadOf(asked('ask-12', shopWith((list) => {
      list.threads = threads;
      list.points.find(({ id }) => id === 'cart-12')!.ask!.to = name;
    })), shopWith((list) => { list.threads = threads; }));
    expect(to('store')).toEqual({ name: 'store', id: 'thread-store' });
    expect(to(undefined)?.name).toBe('lead');
    expect(to('nobody')?.name).toBe('lead');
    expect(to('lead', [])).toBeNull();
    const none = shopWith((list) => { list.threads = []; });
    expect(answerPlace(none, { ask: 'ask-12' })).toMatchObject({ thread: null, ask: { id: 'ask-12' } });
  });

  it('keeps a question and a point with one ID apart', () => {
    const list = small([{ id: 'one' }, { id: 'two', ask: { id: 'one', question: 'Which?', answers: [] } }]);
    const [first, second] = list.points;
    expect(keyOf(first)).not.toBe(keyOf(second));
    const answered = new Set([answerKey({ ask: 'one' })]);
    expect([first, second].map((one) => isAnswered(answered, one))).toEqual([false, true]);
    expect(answerPlace(list, { entry: 'one' })?.entry?.id).toBe('one');
    expect(answerPlace(list, { ask: 'one' })?.entry?.id).toBe('two');
  });

  it('stands for a day, unless it came back', () => {
    const answer = (ms: number, state: FlowAnswer['state'] = 'sent'): FlowAnswer => ({ id: 'a', ask: 'ask-12', answer: 'Both', at: new Date(NOW - ms).toISOString(), state });
    expect(answerStands(answer(0, 'waiting'), NOW)).toBe(true);
    expect(answerStands(answer(0, 'going'), NOW)).toBe(true);
    expect(answerStands(answer(FLOW_ANSWER_STANDS_MS - 1), NOW)).toBe(true);
    expect(answerStands(answer(FLOW_ANSWER_STANDS_MS), NOW)).toBe(false);
    expect(answerStands(answer(0, 'back'), NOW)).toBe(false);
  });
});

describe('counting and ordering', () => {
  it('counts the states in the order of the bar and leaves out those without a point', () => {
    const own = tally(shop.points);
    expect(own.map(({ state }) => state)).toEqual([...FLOW_STATES]);
    expect(own.find(({ state }) => state === 'stuck')!.points).toHaveLength(11);
    expect(tally(shop.products[1].lines[2].points).map(({ state, points }) => [state, points.length])).toEqual([['proven', 12], ['waiting', 1]]);
  });

  it('puts the longest asked first, by the time of the question and never of its point', () => {
    expect(askedFirst(shop.asks.values()).map(({ ask }) => ask!.id)).toEqual(['ask-14', 'ask-12', 'ask-20', 'ask-31', 'ask-16', 'ask-30']);
    expect(sinceOf(point('cart-12'))).not.toBe(point('cart-12').since);
    const without = small([{ since: '2020-01-01T00:00:00Z', ask: { id: 'ask-10', question: 'A?', answers: [] } }, { ask: { id: 'ask-9', question: 'B?', answers: [] } }]);
    expect(sinceOf(without.points[0])).toBeUndefined();
    expect(askedFirst(without.asks.values()).map(({ ask }) => ask!.id)).toEqual(['ask-9', 'ask-10']);
  });

  it('lists the whole first, then questions, then the oldest, then what has no date', () => {
    const { questions, points } = shop.lines.get('part:orders')!.line;
    const open = points.filter(({ state }) => state === 'stuck');
    expect(inTurn<Entry>([...open, ...questions]).map(({ id }) => id)).toEqual(['ask-31', 'orders-23', 'orders-26']);
    expect(inTurn(small([{}, { since: '2027-02-01T00:00:00Z' }, { since: '2027-01-01T00:00:00Z' }, {}]).points).map(({ id }) => id)).toEqual(['p-2', 'p-1', 'p-0', 'p-3']);
  });

  it('gives the reasons that need the person first, and counts an answered question no more', () => {
    const own = [...shop.lines.get('part:cart')!.line.points.filter(({ state }) => state === 'stuck'), ...small([{}]).points];
    const [needs, ...rest] = reasonsOf(own, new Set());
    expect(needs).toEqual({ reason: 'Needs your answer', count: 1 });
    expect(rest).toEqual([{ reason: 'Waits for another change', count: 1 }, { reason: 'Tests are red', count: 1 }, { reason: NO_REASON, count: 1 }]);
    expect(reasonsOf(own, new Set(['ask:ask-12']))[0].count).toBe(0);
    expect(reasonOf(point('141'))).toBe('Collides in one file');
  });

  it('gives the same questions, titles, times and answers when the texts got shorter', () => {
    const later = shopWith((list) => {
      for (const one of list.products[0].parts) for (const ask of one.asks ?? []) ask.question = 'Go on with these points or leave them as they are? 1 is left: orders-23.';
    });
    const look = (list: PlacedList) => askedFirst(list.asks.values()).map((one) => [keyOf(one), sinceOf(one), titleOf(one), placeOf(one, list), answersWords(one)]);
    expect(look(later)).toEqual(look(shop));
    expect(titleOf(asked('ask-31', later))).toBe('Go on with these points or leave them as they are?');
    expect(answerPlace(later, { ask: 'ask-31' })).toMatchObject({ ask: { id: 'ask-31' } });
  });
});

describe('a day alone', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it.each(['America/Los_Angeles', 'UTC', 'Asia/Karachi'])('begins at midnight in %s', (zone) => {
    vi.stubEnv('TZ', zone);
    const [midnight, noon] = [new Date(2027, 2, 2), new Date(2027, 2, 2, 12)];
    expect(dayWords('2027-03-02')).toBe('March 2');
    expect(forWords('2027-03-02', noon.getTime())).toBe('12 hours');
    expect(madeWords('2027-03-02', noon.getTime())).toBe('12 hours ago');
    // The day has begun an hour after the first and an hour before the last
    const beside = [-3_600_000, 3_600_000].map((ms) => new Date(midnight.getTime() + ms).toISOString());
    expect(inTurn(small([{ since: beside[1] }, { since: '2027-03-02' }, { since: beside[0] }]).points).map(({ id }) => id)).toEqual(['p-2', 'p-1', 'p-0']);
  });
});

describe('the words', () => {
  it('says how long and when', () => {
    const at = (ms: number) => new Date(NOW - ms).toISOString();
    expect([-HOUR, 0, 90 * 60_000, 23.9 * HOUR, 24 * HOUR, 72 * HOUR].map((ms) => forWords(at(ms), NOW))).toEqual(['1 hour', '1 hour', '1 hour', '23 hours', '1 day', '3 days']);
    expect([-HOUR, 30_000, 60_000, 59 * 60_000, HOUR, 49 * HOUR].map((ms) => madeWords(at(ms), NOW))).toEqual(['just now', 'just now', '1 minute ago', '59 minutes ago', '1 hour ago', '2 days ago']);
    expect(dayWords('2027-03-01T12:00:00Z')).toBe('March 1');
  });

  it('says where something is stuck with any name of a step', () => {
    const { steps } = shop.products[0];
    expect(onTheWay(steps, 'Waiting for review')).toBe('on the way to “Reviewed”');
    expect(onTheWay(steps, 'Reviewed')).toBe('on the way to “In the test version”');
  });

  it('names a link by what it leads to, and a number only where the title does not', () => {
    expect(['https://github.com/northwind/shop/pull/12', 'https://github.com/northwind/shop/issues/3#top', 'https://tasks.example.com/9'].map(linkWords)).toEqual(['Pull request 12', 'Issue 3', 'Open its page']);
    expect(numberOf(point('cart-12'))).toBe('3.2');
    expect(numberOf(small([{ number: '3.2', title: '3.2 Two can pay' }]).points[0])).toBeUndefined();
    for (const title of ['3 days to pay', '3,000 articles load at once', '3-day returns', '3% off']) expect(numberOf(small([{ number: '3', title }]).points[0])).toBe('3');
    expect(small([{ number: '3', title: '30 days to pay' }, { number: '3.2', title: '3.2.1 Two can pay' }, { number: '3', title: '3. Pay' }]).points.map(numberOf)).toEqual(['3', '3.2', undefined]);
  });

  it('puts what a long question asks on top and loses no letter of the rest', () => {
    const long = `The bill needs one address. ${'Both buyers gave one, and they differ. '.repeat(4)}Whose address is on the bill? It cannot be changed later.`;
    expect(askedIn('Which of the two?')).toEqual({ asks: 'Which of the two?', rest: '' });
    const { asks, rest } = askedIn(long);
    expect(asks).toBe('Whose address is on the bill?');
    expect(rest).toBe(long.replace(`${asks} `, ''));
    const names = `5 of them read an address: ${'orders-101, '.repeat(14)}orders-115.`;
    expect(askedIn(`Go on or stop? ${names}`)).toEqual({ asks: 'Go on or stop?', rest: names });
    expect(askedIn(`${'Es geht um die Rechnung. '.repeat(7)}Änderst du sie? Danach nicht mehr.`).asks).toBe('Änderst du sie?');
    expect(askedIn(`${'Both gave an address. '.repeat(8)}Does it go to Dr. Reyes, i.e. The first payer? Or not.`).asks).toBe('Does it go to Dr. Reyes, i.e. The first payer?');
    const options = `${'Both gave an address. '.repeat(8).trim()}\n\n`;
    for (const gap of [' ', '\n\n']) expect(askedIn(`${options}Which one?${gap}The first\n\n- The second`).rest).toBe(`${options}The first\n\n- The second`);
    expect(askedIn(`${options.trim()} Which one?\n\n- The first`).rest).toBe(`${options}- The first`);
    const none = 'a'.repeat(LONG_TEXT + 1);
    expect(askedIn(none)).toEqual({ asks: none, rest: '' });
    expect(wordsOf(point('cart-12'), { question: 'Whose address (Two people can pay for one order) is on the bill?', answers: [] }).asks).toBe('Whose address is on the bill?');
  });
});

describe('the points that a question names', () => {
  const list = small(['s-1', 's-2', 's-3', 's-4', 's-5', 's-6.1', 's-7'].map((id) => ({ id })));
  const read = (text: string, of: Entry = list.points[6]) => {
    const named = namedIn(text, of, list);
    return [named.text.replaceAll('\u2060', ''), ...named.groups.map(({ words, points }) => `${words}: ${points.map(({ id }) => id).join(' ')}`)];
  };

  it('keeps the groups of a text apart under their own words', () => {
    expect(read('Go on? 5 of them touch data: s-1, s-2, s-3, s-4 and s-5. The other 2: s-6.1, s-7.')).toEqual([
      'Go on? 5 of them touch data:\u00a0… The other 2: s-6.1, s-7.', '5 of them touch data: s-1 s-2 s-3 s-4 s-5', 'The other 2: s-6.1 s-7',
    ]);
  });

  it('keeps the words over all of a sentence, also behind something that is no point', () => {
    expect(read('5 of them read an address: s-1, s-99, s-3 (small) & s-4. Then s-5.')).toEqual([
      '5 of them read an address: s-1, s-99, s-3 (small) & s-4. Then s-5.', '5 of them read an address: s-1 s-3 s-4', ': s-5',
    ]);
    expect(read('Go on? Without s-1 these cannot start: s-2, s-3.').slice(1)).toEqual(['Without s-1 these cannot start: s-2 s-3', ': s-1']);
    expect(read('First: s-1, then: s-2.').slice(1)).toEqual(['First: s-1', 'then: s-2']);
  });

  it('lists an ID in a sentence once, and never the point of the card itself', () => {
    expect(read('Look at s-1. Is s-2 the same as s-1 or (s-7)?')).toEqual(['Look at s-1. Is s-2 the same as s-1 or (s-7)?', ': s-1 s-2']);
  });

  it('shortens more than three in a row, and not three', () => {
    expect(read('These: s-1, s-2, s-3.')[0]).toBe('These: s-1, s-2, s-3.');
    expect(read('These: s-1, s-2, s-3, s-4 and one more.')[0]).toBe('These:\u00a0… and one more.');
  });

  it('takes no other number for a point', () => {
    expect(read('On 2027-03-02 s-99, xs-1 and s-10 came, and a point.')).toEqual(['On 2027-03-02 s-99, xs-1 and s-10 came, and a point.']);
  });

  it('never lets a line break inside an ID', () => {
    expect(namedIn('Is s-1 done?', list.points[6], list).text).toBe('Is s-\u20601 done?');
    expect(namedIn('Is cart-item-1 done?', list.points[6], small([{ id: 'cart-item-1' }])).text).toBe('Is cart-\u2060item-\u20601 done?');
  });

  it('leaves an address as it is, and finds an ID in marks of code', () => {
    const address = 'See https://example.com/s-1 for it.';
    expect(namedIn(address, list.points[6], list).text).toBe(address);
    for (const marked of ['`s-1`', '**s-1**', "'s-1'", '„s-1“', '«s-1»']) expect(read(`Is ${marked} done?`)).toEqual([`Is ${marked} done?`, ': s-1']);
  });
});

it('places and orders several thousand points without a wait', () => {
  const large = largeFlowShop(NOW);
  expect(large.points).toHaveLength(2500);
  expect(Math.max(...large.points.map(({ title }) => title.length))).toBeGreaterThan(2900);
  const list = placeList(large);
  expect(new Set(inTurn(list.points).map(({ id }) => id)).size).toBe(2500);
  expect(list.points.every(isPoint)).toBe(true);
  expect(list.points.every((one) => questionOf(one, list) !== undefined)).toBe(true);
});
