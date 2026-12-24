import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installBrowser } from '@/components/comms/__tests__/harness';
import { toast } from '@/components/liquid-glass/glass-toast';
import { notifyMaintenance } from '@/lib/live-events';
import {
  aboutNothing, aboutOf, aboutShown, closeChat, dropUnsent, editUnsent, forgetChatForTest, openChat, openedSince, readChat, say, sayAgain, showsNow, startOver, stateForTest, undoChanges, write,
} from '@/lib/maintenance-chat';
import { hasUnsentWork } from '@/lib/chunk-recovery';
import type { MaintenanceAbout, MaintenanceAnswer, MaintenanceChat, MaintenanceMessage } from '@/lib/types';

const shop: MaintenanceAbout = { kind: 'workstream', id: 'shop', name: 'Online shop' };
const card: MaintenanceAbout = { kind: 'card', id: 'card-1', name: 'Approve the price list' };
const chat = (messages: MaintenanceMessage[] = [], rest: Partial<MaintenanceChat> = {}): MaintenanceChat => ({
  id: 'one', revision: 1, messages, examples: [], plan: { state: 'ready', name: 'Studio Max', provider: 'claudeAgent', model: 'small', line: null }, ...rest,
});
const mine = (id: string, text = 'These belong together.'): MaintenanceMessage => ({ from: 'you', id, at: '2026-12-24T09:00:00.000Z', text, about: null });
const answer = (to: string, rest: Partial<MaintenanceAnswer> = {}): MaintenanceAnswer => ({
  from: 'agent', id: `a-${to}`, to, at: '2026-12-24T09:00:01.000Z', state: 'ready', text: '', done: [], question: null, agents: [], opens: [], ...rest,
});

/** What the server answers, one after the other. The last one stays. */
let answers: (() => Response)[];
const http = vi.fn<typeof fetch>(async () => (answers.length > 1 ? answers.shift()! : answers[0])());
const gives = (...what: (MaintenanceChat | number)[]) => {
  answers = what.map((one) => () => (typeof one === 'number' ? Response.json({ error: 'This is another conversation now' }, { status: one }) : Response.json(one)));
};
const sent = () => http.mock.calls.filter(([url]) => String(url).endsWith('/say')).map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);
const settled = async () => { for (let turn = 0; turn < 12; turn++) await new Promise((resolve) => setImmediate(resolve)); };

let said: { type: string; title: unknown; description?: string; action?: { label: string; onAction: () => void } }[];
beforeEach(async () => {
  installBrowser();
  vi.stubGlobal('fetch', http);
  said = [];
  for (const type of ['success', 'info', 'warning', 'error'] as const) {
    vi.spyOn(toast, type).mockImplementation(((title: unknown, options?: object) => {
      said.push({ type, title, ...options });
      return 'id';
    }) as typeof toast.success);
  }
  gives(chat());
  forgetChatForTest();
});
afterEach(() => {
  forgetChatForTest();
  http.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('sends what is in the box with what is open, and keeps the words in sight until the server has them', async () => {
  openChat();
  await settled();
  showsNow(shop);
  write('Merge this into the price list.');
  let through = () => {};
  http.mockImplementationOnce(() => new Promise((resolve) => { through = () => resolve(Response.json(chat([mine(sent()[0].id as string)], { revision: 2 }))); }));
  say('Merge this into the price list.');
  expect(stateForTest()).toMatchObject({ text: '', unsent: [{ text: 'Merge this into the price list.', about: shop, failed: null }] });
  // A page that loads itself anew now would cut them off
  expect(hasUnsentWork()).toBe(true);
  expect(sent()).toEqual([{ chat: 'one', id: expect.any(String), text: 'Merge this into the price list.', about: { kind: 'workstream', id: 'shop' }, timeZone: expect.any(String) }]);
  through();
  await settled();
  expect(stateForTest()).toMatchObject({ unsent: [], chat: { revision: 2 } });
  expect(hasUnsentWork()).toBe(false);
});

it('settles what the words are about with the first letter, and offers what was opened since', () => {
  showsNow(shop);
  expect(aboutOf(stateForTest())).toEqual(shop);
  write('T');
  showsNow(card);
  expect(aboutOf(stateForTest())).toEqual(shop);
  expect(openedSince(stateForTest())).toEqual(card);
  aboutShown();
  expect([aboutOf(stateForTest()), openedSince(stateForTest())]).toEqual([card, null]);
  // With the box empty it follows the page again
  write('');
  showsNow(shop);
  expect(aboutOf(stateForTest())).toEqual(shop);
});

it('forgets with the cross what is open, until something else is opened', () => {
  showsNow(shop);
  aboutNothing();
  expect(aboutOf(stateForTest())).toBeNull();
  write('Tidy the newsletter.');
  expect([aboutOf(stateForTest()), openedSince(stateForTest())]).toEqual([null, null]);
  write('');
  showsNow(card);
  expect(aboutOf(stateForTest())).toEqual(card);
});

it('names what "Tell the maintenance agent" was pressed on, until that is sent', async () => {
  showsNow(shop);
  write('Halfway');
  openChat(card);
  expect(aboutOf(stateForTest())).toEqual(card);
  // Closed, or loaded anew: these words stay about it
  closeChat();
  openChat();
  expect(aboutOf(stateForTest())).toEqual(card);
  forgetChatForTest();
  showsNow(shop);
  expect([stateForTest().text, aboutOf(stateForTest())]).toEqual(['Halfway', card]);
  say('It is closed long ago.');
  expect(sent()).toMatchObject([{ about: { kind: 'card', id: 'card-1' } }]);
  expect(aboutOf(stateForTest())).toEqual(shop);
  await settled();
});

it('names what is open when it is opened again with an empty box', async () => {
  showsNow(shop);
  openChat(card);
  // The key again while it is open only takes the caret back
  openChat();
  expect(aboutOf(stateForTest())).toEqual(card);
  closeChat();
  openChat();
  expect(aboutOf(stateForTest())).toEqual(shop);
  await settled();
});

it('keeps words that did not get through, to send once more under their own ID, to change or to remove', async () => {
  openChat();
  await settled();
  http.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  say('Pin the price list.');
  await settled();
  const [lost] = stateForTest().unsent;
  expect(lost).toMatchObject({ text: 'Pin the price list.', failed: expect.any(String) });

  http.mockImplementationOnce(async () => Response.json(chat([mine(lost.id)], { revision: 2 })));
  sayAgain(lost.id);
  await settled();
  expect(sent().map(({ id }) => id)).toEqual([lost.id, lost.id]);
  expect(stateForTest().unsent).toEqual([]);

  http.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  say('Hide the newsletter.');
  await settled();
  write('And the blog');
  editUnsent(stateForTest().unsent[0].id);
  expect(stateForTest()).toMatchObject({ text: 'Hide the newsletter.\nAnd the blog', unsent: [] });

  http.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  say('Never mind');
  await settled();
  dropUnsent(stateForTest().unsent[0].id);
  expect(stateForTest().unsent).toEqual([]);
});

it('takes its words along into a conversation that another device began, once', async () => {
  openChat();
  await settled();
  const second = chat([], { id: 'two', revision: 9 });
  answers = [
    () => Response.json({ error: 'This is another conversation now' }, { status: 409 }),
    () => Response.json(second),
    () => Response.json({ ...second, revision: 10, messages: [mine(sent()[1].id as string)] }),
  ];
  say('Move it to Lumen.');
  await settled();
  expect(sent().map((one) => one.chat)).toEqual(['one', 'two']);
  expect(stateForTest()).toMatchObject({ unsent: [], chat: { id: 'two', revision: 10 } });

  // The same conversation and still no: the person decides
  gives(409, second);
  say('And the menu.');
  await settled();
  expect(sent()).toHaveLength(3);
  expect(stateForTest().unsent).toMatchObject([{ text: 'And the menu.', failed: expect.any(String) }]);
});

it('never lets an older answer replace a newer one', async () => {
  openChat();
  gives(chat([], { revision: 5 }));
  await readChat();
  gives(chat([mine('old')], { revision: 4 }));
  await readChat();
  expect(stateForTest().chat).toMatchObject({ revision: 5, messages: [] });
  gives(chat([], { id: 'two', revision: 6 }));
  await startOver();
  gives(chat([mine('old')], { revision: 5 }));
  await readChat();
  expect(stateForTest().chat).toMatchObject({ id: 'two', messages: [] });
});

it('lets go of words that reached a conversation which was emptied in the same moment', async () => {
  openChat();
  await settled();
  let through = () => {};
  http.mockImplementationOnce(() => new Promise((resolve) => { through = () => resolve(Response.json(chat([mine(sent()[0].id as string)], { revision: 2 }))); }));
  say('Pin the price list.');
  gives(chat([], { id: 'two', revision: 3 }));
  await readChat();
  through();
  await settled();
  expect(stateForTest()).toMatchObject({ chat: { id: 'two', messages: [] }, unsent: [] });
  expect(hasUnsentWork()).toBe(false);
});

it('reads the conversation again whenever it changed anywhere, and says when it could not', async () => {
  openChat();
  await settled();
  gives(chat([mine('w1')], { revision: 2 }));
  notifyMaintenance();
  await settled();
  expect(stateForTest()).toMatchObject({ lost: false, chat: { messages: [{ id: 'w1' }] } });
  http.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  notifyMaintenance();
  await settled();
  // What was read stays in sight
  expect(stateForTest()).toMatchObject({ lost: true, chat: { messages: [{ id: 'w1' }] } });
});

it('reads once more for many changes that come while it reads', async () => {
  openChat();
  await settled();
  http.mockClear();
  for (let one = 0; one < 25; one++) notifyMaintenance();
  await settled();
  expect(http).toHaveBeenCalledTimes(2);
});

it('is as it was after a reload: open, with what was typed, what that is about and what did not get through', async () => {
  openChat();
  await settled();
  http.mockImplementationOnce(() => new Promise(() => {}));
  say('Pin the price list.');
  showsNow(shop);
  write('And this one');
  const { id } = stateForTest().unsent[0];
  forgetChatForTest();
  expect(stateForTest()).toMatchObject({
    open: true, calls: 0, text: 'And this one', held: shop, unsent: [{ id, text: 'Pin the price list.', failed: 'The page was closed before it got through.' }],
  });
  closeChat();
  forgetChatForTest();
  expect(stateForTest().open).toBe(false);
});

it('tells somebody who closed the chat what came of their words, and nobody else', async () => {
  const ask = async (rest: Partial<MaintenanceAnswer>, meanwhile = closeChat) => {
    openChat();
    await settled();
    const revision = (stateForTest().chat?.revision ?? 0) + 1;
    http.mockImplementationOnce(async () => {
      const { id } = sent().at(-1)!;
      return Response.json(chat([mine(id as string), answer(id as string, { state: 'reading' })], { revision }));
    });
    say('Please.');
    await settled();
    meanwhile();
    said = [];
    const { id } = sent().at(-1)!;
    gives(chat([mine(id as string), answer(id as string, rest)], { revision: revision + 1 }));
    notifyMaintenance();
    await settled();
    return said;
  };
  const line = (id: string, text: string) => ({ id, text, until: null, name: null, to: null, state: 'done' as const, why: null });
  expect(await ask({ done: [line('c1', 'Merged Subscriptions into Online shop'), line('c2', 'Pinned Price list')] }))
    .toMatchObject([{ type: 'success', title: 'The maintenance agent is done', description: 'Merged Subscriptions into Online shop, and 1 more', action: { label: 'Open' } }]);
  expect(stateForTest()).toMatchObject({ open: false, news: true });
  said[0].action!.onAction();
  expect(stateForTest()).toMatchObject({ open: true, news: false });

  expect(await ask({ text: 'Where do they belong?', question: { options: [{ id: 'o1', label: 'Online shop', hint: null }], picked: null, open: true } }))
    .toMatchObject([{ title: 'The maintenance agent asks you something', description: 'Where do they belong?', action: { label: 'Answer' } }]);
  expect(await ask({ state: 'failed', text: 'Studio Max gave no answer. Nothing was changed.' }))
    .toMatchObject([{ type: 'warning', title: 'No answer from the maintenance agent', description: 'Studio Max gave no answer. Nothing was changed.' }]);
  expect(await ask({ text: 'Two of them wait for `Dana`.' })).toMatchObject([{ title: 'The maintenance agent answered', description: 'Two of them wait for Dana.' }]);
  expect(await ask({ state: 'stopped' })).toEqual([]);
  // It is on the screen
  expect(await ask({ text: 'Done.' }, () => {})).toEqual([]);

  closeChat();
  said = [];
  gives(chat([mine('elsewhere'), answer('elsewhere', { text: 'From another device.' })], { revision: 99 }));
  notifyMaintenance();
  await settled();
  expect([said, stateForTest().news]).toEqual([[], false]);
});

it('lets a refused Undo be told where it was pressed', async () => {
  openChat();
  await settled();
  gives(500);
  await expect(undoChanges('a1', ['c1'])).rejects.toThrow();
  expect(stateForTest().lost).toBe(false);
});
