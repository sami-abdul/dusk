import type { FlowAsk, FlowChange, FlowList, FlowPoint, FlowPointState, FlowProduct } from '../../contracts/flow.js';

/** A made-up shop as the program that writes the list would hand it on. Every name and number here is invented. */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WAY = ['Planned', 'Designed', 'Built', 'Waiting for review', 'Reviewed', 'In the test version', 'Live'];
const SHORT_WAY = ['Planned', 'Built', 'Ready to try', 'Tried', 'Live'];

/** Proven, built, being built, waiting and not started. What is stuck is written out below. */
type Part = [id: string, name: string, counts: [number, number, number, number, number]];
const SHOP: Part[] = [
  ['cart', 'Cart and checkout', [17, 6, 3, 2, 7]], ['prices', 'Products and prices', [31, 4, 2, 1, 3]], ['find', 'Search', [8, 5, 2, 3, 4]],
  ['orders', 'Orders and returns', [22, 9, 4, 2, 10]], ['accounts', 'Customer accounts', [13, 2, 1, 4, 2]], ['gifts', 'Gift cards', [0, 0, 2, 1, 12]],
];
const STORE: Part[] = [['stock', 'Stock', [19, 3, 2, 0, 5]], ['packing', 'Packing', [9, 4, 1, 2, 3]], ['labels', 'Shipping labels', [12, 0, 0, 1, 0]]];
const TILL: Part[] = [['pay', 'Payments at the counter', [6, 3, 2, 1, 9]], ['receipts', 'Receipts', [5, 1, 0, 0, 2]]];

const PLACES: Record<Exclude<FlowPointState, 'stuck'>, (steps: readonly string[], nth: number) => string | undefined> = {
  proven: (steps) => steps.at(-1), built: (steps, nth) => steps[2 + (nth % (steps.length - 3))], being_built: (steps, nth) => steps[nth % 2],
  waiting: (steps, nth) => steps[(nth * 2) % (steps.length - 1)], not_started: () => undefined,
};

function partOf([id, name, counts]: Part, steps: readonly string[], since: string): FlowPoint[] {
  const states = ['proven', 'built', 'being_built', 'waiting', 'not_started'] as const;
  let number = 100;
  return states.flatMap((state, at) => Array.from({ length: counts[at] }, (_, nth): FlowPoint => {
    const step = PLACES[state](steps, nth);
    return { id: `${id}-${number += 1}`, part: id, title: `${name}, point ${nth + 1} of ${counts[at]}`, state, ...(step && { at: step }), since };
  }));
}

/** The shop with 11 stuck points, 6 questions of agents and 14 open changes. */
export function flowShop(nowMs: number): FlowList {
  const ago = (days: number, hours = 2) => new Date(nowMs - days * DAY - hours * HOUR).toISOString();
  const pull = (number: number) => `https://github.com/northwind/shop/pull/${number}`;
  const ask = (id: string, days: number, question: string, advice: string, ...labels: string[]): FlowAsk => ({
    id, question, advice, since: ago(days), to: 'lead', answers: labels.map((label, index) => ({ label, ...(index === 0 && { recommended: true as const }) })),
  });
  const stuck = (id: string, part: string, title: string, at: string | undefined, days: number, reason: string, text: string, more: Partial<FlowPoint> = {}): FlowPoint =>
    ({ id, part, title, state: 'stuck', ...(at && { at }), since: ago(days), why: { reason, text }, link: pull(Number(id.split('-')[1])), ...more });

  const products: FlowProduct[] = [
    {
      id: 'shop', name: 'Web shop', steps: WAY,
      parts: SHOP.map(([id, name]) => ({
        id, name,
        ...(id === 'orders' && {
          asks: [ask('ask-31', 3, 'Go on with these points or leave them as they are? 5 of them read an address: orders-101, orders-102, orders-103, orders-104 and orders-105. The other 2 may cost money: orders-23, orders-106.',
            'Go on. Each reads only the address of its own order.', 'Go on', 'Leave them')],
        }),
      })),
      asks: [{ id: 'ask-30', question: 'Which language does the shop open in?', answers: [{ label: 'The language of the browser' }, { label: 'English for everybody' }] }],
    },
    { id: 'store', name: 'Warehouse', steps: WAY.filter((step) => step !== 'Designed'), parts: STORE.map(([id, name]) => ({ id, name })) },
    { id: 'till', name: 'Counter app', steps: SHORT_WAY, parts: TILL.map(([id, name]) => ({ id, name })) },
  ];
  const points: FlowPoint[] = [
    ...SHOP.flatMap((part) => partOf(part, WAY, ago(1))),
    ...STORE.flatMap((part) => partOf(part, products[1].steps, ago(2))),
    ...TILL.flatMap((part) => partOf(part, SHORT_WAY, ago(4))),
    stuck('cart-12', 'cart', 'Two people can pay for one order', 'Waiting for review', 8, 'Tests are red', 'The test with two cards failed three times.', {
      number: '3.2', ask: ask('ask-12', 5, 'Whose address is on the bill?', "The first payer's. The tax office wants one address.", "The first payer's", 'Both', 'The buyer picks one at the last step, with the address of the first payer filled in already'),
    }),
    stuck('cart-14', 'cart', 'The cart shows the postage before the last step', 'Reviewed', 7, 'Waits for another change', 'The new table of postage has to be in first.', { number: '3.4' }),
    stuck('cart-17', 'cart', 'A cart is kept for a week', 'Waiting for review', 2, 'Tests are red', 'It is empty after a sign-out in two of five tries.'),
    stuck('prices-9', 'prices', 'A sale ends at midnight of the buyer', 'Waiting for review', 6, 'Tests are red', 'It ends an hour early where the clocks changed.'),
    stuck('find-5', 'find', 'Search forgives one wrong letter', 'Built', 4, 'Collides with a newer one', 'A newer change replaced the word list.'),
    stuck('orders-23', 'orders', 'A return is paid back in one day', 'Waiting for review', 11, 'Needs your answer', 'Nobody has said who pays the postage.', {
      ask: ask('ask-14', 9, 'Who pays the postage of a return?', 'The shop, up to a fixed sum. Nearly every return is small.', 'The shop', 'The buyer'),
    }),
    stuck('orders-26', 'orders', 'An order can be split into two parcels', undefined, 3, 'Tests are red', 'The second parcel has no number.'),
    stuck('accounts-3', 'accounts', 'An account can be closed for good', 'Waiting for review', 13, 'Tests are red', 'Old invoices lose their name.'),
    stuck('stock-8', 'stock', 'Two shelves can hold one article', 'Reviewed', 5, 'Tests are red', 'The count of the second shelf is left out.', { link: 'https://tasks.example.com/stock-8' }),
    stuck('pay-4', 'pay', 'A payment without a network goes out later', 'Ready to try', 9, 'Needs your answer', 'The money is not certain until then.', {
      ask: ask('ask-16', 2, 'Up to which sum may a payment wait for the network?', '50. That is what most people buy at the counter.', '50', '100', 'Never'),
    }),
    { id: 'job-7', product: 'store', title: 'Move the pictures to the new store', state: 'being_built' },
    { id: 'job-9', product: 'store', title: 'Count everything once more by hand', state: 'stuck' },
    { id: 'orders-30', part: 'orders', title: 'Letters with a return go out by themselves', state: 'proven', at: 'Live', since: ago(1), why: { reason: 'Waits for the shop lead', text: 'Shall orders-23 use the same letter?' } },
  ];

  const groups = [
    { id: 'done', name: 'Close now', advice: 'A newer change does the same. Close these and keep nothing.' },
    { id: 'small', name: 'Small repair', advice: 'Fix one or two files and test again.' },
    { id: 'again', name: 'Start again', advice: 'Too much has changed since. Write the job anew.' },
  ];
  const named: FlowChange[] = [
    { id: '141', group: 'small', title: 'Show the last order on the first page', since: ago(10), why: { reason: 'Collides in one file', text: 'The first page has a new head.' }, link: pull(141), gaveUp: true,
      ask: ask('ask-20', 4, 'Shall an agent try this once more?', 'Yes. Only one file is in the way.', 'Try again', 'Close it') },
    { id: '158', group: 'small', title: 'Sort the articles by how new they are', since: ago(9), why: { reason: 'Collides in two files' }, link: pull(158), gaveUp: true },
    { id: '163', group: 'small', title: 'A larger picture on a press', since: ago(6), why: { reason: 'Collides in one file' }, link: pull(163) },
  ];
  const others = ([['done', 7, 1], ['again', 4, 4]] as const).flatMap(([group, count, gaveUp]) => Array.from({ length: count }, (_, at): FlowChange => (
    { id: `${group === 'done' ? 200 + at : 300 + at}`, group, title: `Old change ${at + 1} of ${count}`, since: ago(20 + at), why: { reason: at % 2 ? 'Tests are red' : 'Tests stopped halfway' }, ...(at < gaveUp && { gaveUp: true as const }) }
  )));

  return {
    made: new Date(nowMs - 4 * 60_000).toISOString(), from: 'Shop planner', threads: [{ name: 'lead', id: 'thread-lead' }, { name: 'store', id: 'thread-store' }], products, points,
    questions: [{ reason: 'Tests are red', question: 'Shall the agent repair what is red and test again?', answers: [{ label: 'Repair and test again', recommended: true }, { label: 'Leave it for now' }] }],
    changesMade: new Date(nowMs - 16 * HOUR).toISOString(), groups, changes: [...named, ...others],
  };
}

/** The shop with as many points as a real list has, some with titles as long as they get there. */
export function largeFlowShop(nowMs: number, count = 2500, letters = 3000): FlowList {
  const small = flowShop(nowMs);
  const long = 'The shop keeps what the buyer typed when a page is loaded again. '.repeat(Math.ceil(letters / 65)).slice(0, letters - 1).trimEnd();
  const parts = [...SHOP, ...STORE, ...TILL];
  const states = ['proven', 'proven', 'built', 'being_built', 'waiting', 'stuck', 'not_started'] as const;
  const more = Array.from({ length: Math.max(0, count - small.points.length) }, (_, nth): FlowPoint => {
    // Half of them stand in one part, so that its list is a long one
    const [part, name] = parts[nth % 2 ? 0 : nth % parts.length];
    const state = states[(nth >> 1) % states.length];
    const { steps } = small.products.find((product) => product.parts.some(({ id }) => id === part))!;
    return {
      id: `${part}-${1000 + nth}`, part, title: nth % 5 === 0 ? `${nth + 1}. ${long}` : `${name}, further point ${nth + 1}`, state, since: new Date(nowMs - (nth % 40) * DAY - HOUR).toISOString(),
      ...(state !== 'not_started' && { at: steps[nth % (steps.length - 1)] }), ...(state === 'stuck' && { why: { reason: nth % 3 ? 'Tests are red' : 'Waits for another change', text: long.slice(0, 700) } }),
    };
  });
  return { ...small, points: [...small.points, ...more] };
}
