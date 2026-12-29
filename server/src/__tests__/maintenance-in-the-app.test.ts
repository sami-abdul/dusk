import { randomUUID } from 'node:crypto';
import { maintenanceChatSchema, workstreamsAnswerSchema } from '@dusk/shared/schemas';
import type { InboxCard, MaintenanceAnswer, MaintenanceChat, MaintenanceSay, MaintenanceThing } from '@dusk/shared';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Reading } from '../maintenance/question.js';
import { anotherMachine, cleanUp, dusk, listed, NEEDS, said } from './fixtures/linked-machine.js';

/* The conversation with the maintenance agent over the whole app, with the work of two clients on a linked machine. */

interface Asked {
  open: string | null;
  before: unknown[];
  groups: { id: string; name: string }[];
  workstreams: { id: string; name: string }[];
}
type Change = Reading['changes'][number];

const LEFT_OUT = 'Left out while a group is hidden.';
/** What only the work of the second client can tell. */
const HARBORS = /Harbor|Stock|Rota|boxes|shifts/i;
let inbox: Awaited<ReturnType<typeof dusk>>;
/** Stands in for the plan. `idOf` gives the short ID that the question has for a name. */
let plan: (asked: Asked & { idOf: (name: string) => string }) => Partial<Reading>;
let question = '';
const change = (what: string, ids: string[], because: string, more: Partial<Change> = {}): Change => ({ do: what, ids, to: '', text: '', at: '', because, ...more });

beforeEach(async () => {
  const t3 = await anotherMachine();
  t3.hold(listed('checkout', 'Northwind: Checkout'), [said('u1', 'user', 'Pick one', 0), said('ask-colour', 'assistant', NEEDS('pick a colour'), 1)]);
  t3.hold(listed('returns', 'Northwind: Returns'), [said('u4', 'user', 'Check them', 0)]);
  t3.hold(listed('stock', 'Harbor: Stock'), [said('u2', 'user', 'Count them', 0), said('ask-count', 'assistant', NEEDS('count the boxes'), 1)]);
  t3.hold(listed('rota', 'Harbor: Rota'), [said('u3', 'user', 'Plan it', 0)]);
  inbox = await dusk(t3, undefined, {}, undefined, {
    readMaintenance: async (prompt) => {
      question = prompt.slice(prompt.lastIndexOf('\n') + 1);
      const asked = JSON.parse(question) as Asked;
      const idOf = (name: string) => [...asked.groups, ...asked.workstreams].find((one) => one.name === name)!.id;
      return { data: { say: '', changes: [], look: [], options: [], agent: '', opens: [], ...plan({ ...asked, idOf }) } };
    },
  });
  await vi.waitFor(async () => expect([await inbox.threads(), await inbox.cards()]).toEqual([['checkout', 'returns', 'rota', 'stock'], ['checkout', 'stock']]), { timeout: 5000 });
  await inbox.call('POST', '/workstreams/find');
  await vi.waitFor(async () => expect((await work()).finding.state).toBe('done'), { timeout: 5000 });
});
afterEach(cleanUp);

const work = async () => workstreamsAnswerSchema.parse((await inbox.call('GET', '/workstreams')).body);
const chat = async () => maintenanceChatSchema.parse((await inbox.call('GET', '/maintenance')).body);
async function tell(text: string, about: MaintenanceThing | null = null): Promise<MaintenanceAnswer> {
  const id = randomUUID();
  const words: MaintenanceSay = { chat: (await chat()).id, id, text, about, timeZone: 'UTC' };
  expect(await inbox.call('POST', '/maintenance/say', words)).toMatchObject({ status: 200 });
  return vi.waitFor(async () => {
    const answer = (await chat()).messages.find((one): one is MaintenanceAnswer => one.from === 'agent' && one.to === id)!;
    expect(answer.state).toBe('ready');
    return answer;
  }, { timeout: 5000 });
}
const undo = (answer: MaintenanceAnswer) => inbox.call('POST', '/maintenance/undo', { answer: answer.id, changes: answer.done.map(({ id }) => id) });
/** The workstreams of each group by name, and the group that each open card stands under in the Inbox. */
async function shows() {
  const { groups, workstreams } = await work();
  const nameOf = (id: string | null | undefined) => groups.find((group) => group.id === id)?.name ?? null;
  return {
    list: Object.fromEntries(groups.map(({ id, name }) => [name, workstreams.filter(({ groupId }) => groupId === id).map((one) => `${one.name}, ${one.asks} asks`).sort()])),
    cards: Object.fromEntries(Object.values((await inbox.board()) as Record<string, InboxCard>).filter(({ status }) => status === 'open').map((card) => [card.threadTitle, nameOf(card.groupId)])),
  };
}
const setHidden = async (name: string, hidden: boolean) => {
  const { id } = (await work()).groups.find((group) => group.name === name)!;
  expect(await inbox.call('PATCH', '/settings/contexts', { contextId: id, hidden })).toMatchObject({ status: 200 });
};

it('puts the card of another client where the person says that it belongs, in the list and in the Inbox, and takes that back', async () => {
  const before = await shows();
  expect(before).toEqual({
    list: { Northwind: ['Checkout, 1 asks', 'Returns, 0 asks'], Harbor: ['Rota, 0 asks', 'Stock, 1 asks'] },
    cards: { 'Northwind: Checkout': 'Northwind', 'Harbor: Stock': 'Harbor' },
  });
  const about = { kind: 'card', id: (await inbox.board())['Harbor: Stock'].id } as const;

  // No workstream of that client fits it.
  plan = ({ open, idOf }) => ({ changes: [change('new_workstream', [open!], 'this belongs to Northwind', { text: 'Boxes', to: idOf('Northwind') })] });
  const made = await tell('this belongs to Northwind', about);
  expect(made.done).toMatchObject([{ text: 'Created workstream', name: 'Boxes', state: 'done', to: { kind: 'workstream' } }]);
  expect(await shows()).toEqual({
    list: { Northwind: ['Boxes, 1 asks', 'Checkout, 1 asks', 'Returns, 0 asks'], Harbor: ['Rota, 0 asks'] },
    cards: { 'Northwind: Checkout': 'Northwind', 'Harbor: Stock': 'Northwind' },
  });
  await undo(made);
  expect(await shows()).toEqual(before);

  // One fits it. It stays there when the work is found again.
  plan = ({ open, idOf }) => ({ changes: [change('move_into_workstream', [open!], 'this belongs to Checkout of Northwind', { to: idOf('Checkout') })] });
  const moved = await tell('this belongs to Checkout of Northwind', about);
  expect(moved.done).toMatchObject([{ text: 'Moved to Checkout', state: 'done' }]);
  const there = { list: { Northwind: ['Checkout, 2 asks', 'Returns, 0 asks'], Harbor: ['Rota, 0 asks'] }, cards: { 'Northwind: Checkout': 'Northwind', 'Harbor: Stock': 'Northwind' } };
  expect(await shows()).toEqual(there);
  await inbox.call('POST', '/workstreams/find');
  await vi.waitFor(async () => expect((await work()).finding.state).toBe('done'), { timeout: 5000 });
  expect(await shows()).toEqual(there);
  await undo(moved);
  expect(await shows()).toEqual(before);
}, 20_000);

it('names nothing of a hidden group in the chat, to the plan or in Recent activity, and says all of it again once the group shows', async () => {
  const board = await inbox.board();
  const [stock, checkout] = [board['Harbor: Stock'], board['Northwind: Checkout']];
  plan = ({ open }) => ({ say: 'Harbor counts them again on Monday.', agent: 'Count the boxes\n- of Harbor', changes: [change('close', [open!], 'close this')], opens: [{ id: open!, label: 'Harbor: Stock' }] });
  const closed = await tell('close this', { kind: 'card', id: stock.id });
  plan = ({ open }) => ({ changes: [change('priority', [open!], 'this is urgent', { text: 'urgent' })], say: 'Which one next? The boxes can wait.', options: [{ label: 'The boxes', hint: '' }, { label: 'The shifts', hint: '' }] });
  const asked = await tell('this is urgent', { kind: 'card', id: checkout.id });
  expect(asked.question).toMatchObject({ open: true });
  const whole = (await chat()).messages;
  expect(whole[1]).toMatchObject({ task: 'Count the boxes\n- of Harbor' });

  await setHidden('Harbor', true);
  const { messages } = await chat();
  expect(JSON.stringify(messages)).not.toMatch(HARBORS);
  expect(messages[1]).not.toHaveProperty('task');
  expect(messages).toMatchObject([
    { text: LEFT_OUT, about: null },
    { text: LEFT_OUT, done: [{ id: closed.done[0].id, text: 'A change in a hidden group', name: null, to: null, state: 'done' }], question: null, opens: [] },
    // The person's own words stay, as they name nothing hidden. What the plan wrote while it could see that group does not.
    { text: 'this is urgent', about: { id: checkout.id } },
    { text: LEFT_OUT, done: [{ text: 'Set to urgent priority', state: 'done' }], question: null },
  ]);
  const pressed = { chat: (await chat()).id, id: randomUUID(), text: 'The shifts', about: null, timeZone: 'UTC', picks: { answer: asked.id, option: asked.question!.options[1].id } };
  expect(await inbox.call('POST', '/maintenance/say', pressed)).toMatchObject({ status: 409 });
  expect(JSON.stringify((await inbox.call('GET', '/snapshot')).body.recentAudit)).not.toMatch(HARBORS);

  plan = ({ before }) => ({ say: `${before.length} before` });
  expect((await tell('What is open?')).text).toBe('0 before');
  expect(question).not.toMatch(HARBORS);
  // What was written while it was hidden goes along, and what stands behind the line in the chat can still be taken back.
  expect((await tell('And now?')).text).toBe('1 before');
  await undo(closed);
  expect((await chat()).messages[1]).toMatchObject({ done: [{ text: 'A change in a hidden group', state: 'undone' }] });

  await setHidden('Harbor', false);
  expect((await chat()).messages.slice(0, 4)).toEqual([whole[0], { ...whole[1], done: [{ ...closed.done[0], state: 'undone' }] }, whole[2], { ...whole[3], question: { ...asked.question, open: false } }]);
  expect((await inbox.board())['Harbor: Stock'].status).toBe('open');
}, 20_000);

it('names nothing of a hidden group in the list of the previous chats, nor in what it tells of another chat', async () => {
  const { id: stock } = (await inbox.board())['Harbor: Stock'];
  plan = () => ({ say: 'Harbor or the shop?', options: [{ label: 'Harbor', hint: '' }, { label: 'The shop', hint: '' }] });
  const asked = await tell('Close Harbor: Stock', { kind: 'card', id: stock });
  const { id } = await chat();
  await inbox.call('POST', '/maintenance/new', { chat: id });
  const all = async () => [
    (await inbox.call('GET', '/maintenance/chats')).body.chats,
    ((await inbox.call('GET', `/maintenance?asked=${asked.to}`)).body as MaintenanceChat).elsewhere,
  ];
  const whole = await all();
  expect(whole).toMatchObject([[{ id, text: 'Close Harbor: Stock', state: 'asks' }], [{ chat: id, answer: { text: 'Harbor or the shop?' } }]]);
  await setHidden('Harbor', true);
  // Nobody can answer a question that is left out.
  expect(await all()).toMatchObject([[{ id, text: LEFT_OUT, state: null }], [{ chat: id, answer: { text: LEFT_OUT, question: null } }]]);
  expect(JSON.stringify(await all())).not.toMatch(HARBORS);
  await setHidden('Harbor', false);
  expect(await all()).toEqual(whole);
}, 20_000);

it('leaves a line out as well when what it is about went to a hidden group later', async () => {
  const { id } = (await inbox.board())['Northwind: Checkout'];
  const [harbor, checkout] = [(await work()).groups.find(({ name }) => name === 'Harbor')!, (await work()).workstreams.find(({ name }) => name === 'Checkout')!];
  await setHidden('Harbor', true);
  plan = ({ open }) => ({ changes: [change('priority', [open!], 'this is urgent', { text: 'urgent' })] });
  await tell('this is urgent', { kind: 'card', id });
  plan = () => ({ say: 'Checkout waits for a colour.' });
  await tell('What waits?');
  expect((await chat()).messages).toMatchObject([{ text: 'this is urgent' }, { done: [{ text: 'Set to urgent priority' }] }, { text: 'What waits?' }, { text: 'Checkout waits for a colour.' }]);

  await setHidden('Harbor', false);
  expect((await inbox.call('PATCH', `/workstreams/${checkout.id}`, { groupId: harbor.id })).status).toBe(200);
  await setHidden('Harbor', true);
  expect((await chat()).messages).toMatchObject([
    { text: LEFT_OUT, about: null }, { text: '', done: [{ text: 'A change in a hidden group', name: null, to: null }] }, { text: 'What waits?' }, { text: LEFT_OUT },
  ]);
  plan = ({ before }) => ({ say: `${before.length} before` });
  expect((await tell('What is open?')).text).toBe('0 before');
  expect(question).not.toMatch(/Harbor|Checkout|colour/i);
}, 20_000);

it('keeps a sentence that names a hidden group away from the plan, and shows it to the person in Settings alone', async () => {
  plan = () => ({ changes: ['Harbor pays at the end of the month', 'I read harbors on Fridays'].map((text) => change('remember', [], text, { text })) });
  await tell('Harbor pays at the end of the month. I read harbors on Fridays');
  await setHidden('Harbor', true);
  expect((await chat()).messages[1]).toMatchObject({ done: [{ text: 'A change in a hidden group', name: null }, { text: 'Remembered', name: 'I read harbors on Fridays' }] });
  let known: string[] = [];
  plan = (asked) => {
    known = (asked as unknown as { remembered: { text: string }[] }).remembered.map(({ text }) => text);
    return { say: 'Fine.' };
  };
  await tell('What do you know?');
  expect(known).toEqual(['I read harbors on Fridays']);
  expect((await inbox.call('GET', '/maintenance/remembered')).body.sentences).toHaveLength(2);
  await setHidden('Harbor', false);
  await tell('And now?');
  expect(known).toHaveLength(2);
}, 20_000);

it('goes on naming the group that a message hid, where its Undo stands, and leaves that message out for the plan', async () => {
  plan = ({ idOf }) => ({ changes: [change('hide_group', [idOf('Harbor')], 'hide Harbor')] });
  const hid = await tell('hide Harbor');
  expect(hid.done).toMatchObject([{ text: 'Hidden group', name: 'Harbor', state: 'done' }]);
  expect((await chat()).messages[0]).toMatchObject({ text: 'hide Harbor' });
  expect((await shows()).cards).toEqual({ 'Northwind: Checkout': 'Northwind' });
  plan = ({ before }) => ({ say: `${before.length} before` });
  expect((await tell('What is open?')).text).toBe('0 before');
  expect(question).not.toMatch(HARBORS);

  await undo(hid);
  expect((await shows()).cards).toEqual({ 'Northwind: Checkout': 'Northwind', 'Harbor: Stock': 'Harbor' });
  // To take back that a group shows again hides it once more, and that line has to say of which group.
  await setHidden('Harbor', true);
  plan = () => ({ changes: [change('show_group', [], 'show Harbor again', { text: 'Harbor' })] });
  const shown = await tell('show Harbor again');
  expect(shown.done).toMatchObject([{ name: 'Harbor', state: 'done' }]);
  await setHidden('Harbor', true);
  expect((await chat()).messages.slice(-2)).toMatchObject([{ text: LEFT_OUT }, { done: [{ text: 'A change in a hidden group', name: null, to: null }] }]);
  plan = ({ before }) => ({ say: `${before.length} before` });
  expect((await tell('What is open?')).text).toBe('1 before');
  expect(question).not.toMatch(HARBORS);

  await setHidden('Harbor', false);
  await undo(shown);
  expect((await chat()).messages.at(-3)).toMatchObject({ done: [{ name: 'Harbor', state: 'undone' }] });
}, 20_000);
