import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installBrowser } from '@/components/comms/__tests__/harness';
import { toast } from '@/components/liquid-glass/glass-toast';
import { notifyMaintenance } from '@/lib/live-events';
import {
  aboutNothing, aboutOf, aboutShown, closeChat, deleteChat, dropUnsent, editUnsent, forgetChatForTest, goTo, isHere, listChats, openChat, openedSince, putBack, readChat, say, sayAgain, showsNow, startOver, startSaying, stateForTest, undoChanges, write,
} from '@/lib/maintenance-chat';
import { hasUnsentWork } from '@/lib/chunk-recovery';
import type { MaintenanceAbout, MaintenanceAnswer, MaintenanceChat, MaintenanceMessage } from '@/lib/types';

const shop: MaintenanceAbout = { kind: 'workstream', id: 'shop', name: 'Online shop' };
const card: MaintenanceAbout = { kind: 'card', id: 'card-1', name: 'Approve the price list' };
const chat = (messages: MaintenanceMessage[] = [], rest: Partial<MaintenanceChat> = {}): MaintenanceChat => ({
  id: 'one', revision: 1, messages, examples: [], plan: { state: 'ready', name: 'Studio Max', provider: 'claudeAgent', model: 'small', line: null }, previous: false, ...rest,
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
/** Dusk takes the words that were sent last. */
const takes = (revision: number, id = 'one') => async () => Response.json(chat([mine(sent().at(-1)!.id as string)], { revision, id }));
const silence = async () => { throw new TypeError('Failed to fetch'); };
const sent = () => http.mock.calls.filter(([url]) => String(url).endsWith('/say')).map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);
const settled = async () => { for (let turn = 0; turn < 12; turn++) await new Promise((resolve) => setImmediate(resolve)); };

let said: { type: string; title: unknown; description?: string; action?: { label: string; onAction: () => void } }[];
let stop: () => void;
/** The page is loaded anew: only what the browser keeps stays. */
const reload = () => {
  stop();
  forgetChatForTest();
  stop = startSaying();
};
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
  stop = startSaying();
});
afterEach(() => {
  stop();
  forgetChatForTest();
  vi.useRealTimers();
  http.mockReset().mockImplementation(async () => (answers.length > 1 ? answers.shift()! : answers[0])());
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
  expect(stateForTest()).toMatchObject({ text: '', unsent: [{ text: 'Merge this into the price list.', about: shop, since: expect.any(Number) }] });
  // A page that loads itself anew now would cut them off
  expect(hasUnsentWork()).toBe(true);
  expect(sent()).toEqual([{
    chat: 'one',
    id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
    text: 'Merge this into the price list.',
    about: { kind: 'workstream', id: 'shop' },
    timeZone: expect.any(String),
  }]);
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
  expect(aboutOf(stateForTest())).toEqual(shop);
  await settled();
  expect(sent()).toMatchObject([{ about: { kind: 'card', id: 'card-1' } }]);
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

describe('words that Dusk does not answer', () => {
  it('go out again by themselves, one after the other and under their own IDs', async () => {
    openChat();
    await settled();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    http.mockImplementationOnce(silence);
    say('Pin the price list.');
    say('Then hide the newsletter.');
    await settled();
    // Any try may have brought them
    expect(stateForTest().unsent).toMatchObject([{ text: 'Pin the price list.', since: undefined, mayHaveArrived: true, stopped: false }, { text: 'Then hide the newsletter.' }]);
    expect(sent()).toHaveLength(1);
    expect(hasUnsentWork()).toBe(true);

    http.mockImplementationOnce(silence);
    await vi.advanceTimersByTimeAsync(2_000);
    await settled();
    // Longer after each
    await vi.advanceTimersByTimeAsync(4_900);
    expect(sent()).toHaveLength(2);
    http.mockImplementationOnce(takes(2)).mockImplementationOnce(takes(3));
    await vi.advanceTimersByTimeAsync(100);
    await settled();
    expect(sent().map(({ text }) => text)).toEqual(['Pin the price list.', 'Pin the price list.', 'Pin the price list.', 'Then hide the newsletter.']);
    expect(new Set(sent().map(({ id }) => id)).size).toBe(2);
    expect(stateForTest().unsent).toEqual([]);
    expect(hasUnsentWork()).toBe(false);
  });

  it('go out at once when the network is back', async () => {
    openChat();
    await settled();
    vi.stubGlobal('navigator', { onLine: false });
    say('Pin the price list.');
    await settled();
    expect([sent(), stateForTest().unsent.length]).toEqual([[], 1]);
    vi.stubGlobal('navigator', { onLine: true });
    http.mockImplementationOnce(takes(2));
    window.dispatchEvent(new Event('online'));
    await settled();
    expect([sent().length, stateForTest().unsent]).toEqual([1, []]);
  });

  it('go out after a reload too, in their order and with the chat closed', async () => {
    openChat();
    await settled();
    http.mockImplementationOnce(() => new Promise(() => {}));
    say('Pin the price list.');
    say('Then hide the newsletter.');
    const ids = stateForTest().unsent.map(({ id }) => id);
    closeChat();
    http.mockClear();
    http.mockImplementationOnce(async () => Response.json(chat([], { id: 'two' }))).mockImplementationOnce(takes(2, 'two')).mockImplementationOnce(takes(3, 'two'));
    reload();
    expect(stateForTest().unsent).toMatchObject([{ id: ids[0], mayHaveArrived: true }, { id: ids[1] }]);
    await settled();
    // To the chat that they were written in
    expect(sent()).toMatchObject([{ id: ids[0], chat: 'one' }, { id: ids[1], chat: 'one' }]);
    expect(stateForTest()).toMatchObject({ open: false, unsent: [] });
    reload();
    expect(stateForTest().unsent).toEqual([]);
  });

  it('stay while nobody is let in', async () => {
    openChat();
    await settled();
    gives(401, chat());
    say('Pin the price list.');
    await settled();
    stop();
    expect(stateForTest().unsent).toEqual([expect.not.objectContaining({ reason: expect.any(String) })]);
    http.mockClear();
    sayAgain(stateForTest().unsent[0].id);
    await settled();
    expect(sent()).toEqual([]);
    http.mockImplementationOnce(takes(2));
    stop = startSaying();
    await settled();
    expect([sent().length, stateForTest().unsent]).toEqual([1, []]);
  });

  it('can be changed, or removed and brought back to their place', async () => {
    openChat();
    await settled();
    vi.stubGlobal('navigator', { onLine: false });
    showsNow(shop);
    say('Hide the newsletter.');
    showsNow(card);
    say('Never mind');
    write('And the blog');
    const [first, second] = stateForTest().unsent;
    dropUnsent(first.id);
    expect(stateForTest().unsent).toEqual([second]);
    putBack(first);
    expect(stateForTest().unsent).toEqual([first, second]);
    editUnsent(first.id);
    expect(stateForTest()).toMatchObject({ text: 'Hide the newsletter.\nAnd the blog', held: shop, unsent: [second] });
  });

  it('are let go of when another window brought them through', async () => {
    openChat();
    await settled();
    vi.stubGlobal('navigator', { onLine: false });
    say('Pin the price list.');
    say('Then hide the newsletter.');
    const [first, second] = stateForTest().unsent;
    window.dispatchEvent(Object.assign(new Event('storage'), { key: `ci.maintenance.${second.id}`, newValue: '{}' }));
    window.dispatchEvent(Object.assign(new Event('storage'), { key: `ci.maintenance.${first.id}`, newValue: null }));
    expect(stateForTest().unsent).toEqual([second]);
  });
});

it('keeps words that Dusk refuses with its reason, and brings them once more on a press', async () => {
  openChat();
  await settled();
  gives(500);
  say('Pin the price list.');
  await settled();
  const [lost] = stateForTest().unsent;
  expect(lost).toMatchObject({ text: 'Pin the price list.', stopped: true, mayHaveArrived: false, reason: 'This is another conversation now' });
  // They hold back nobody
  http.mockImplementationOnce(takes(2));
  say('Hide the newsletter.');
  await settled();
  expect(stateForTest().unsent).toEqual([lost]);
  expect(said).toEqual([]);

  // With the chat closed a notice says so
  closeChat();
  sayAgain(lost.id);
  await settled();
  expect(said).toMatchObject([{ type: 'error', title: 'Your message was not sent', description: 'This is another conversation now', action: { label: 'Open' } }]);
  expect(stateForTest().news).toBe(true);
  http.mockImplementationOnce(takes(3));
  sayAgain(lost.id);
  await settled();
  expect(sent().filter(({ id }) => id === lost.id)).toHaveLength(3);
  expect(stateForTest().unsent).toEqual([]);
});

it('says with the words which question they were typed under, and gives a second try no other one', async () => {
  gives(chat([mine('w1'), answer('w1')], { revision: 2 }));
  await readChat();
  gives(409);
  write('yes');
  say('yes');
  await settled();
  // Nothing was asked here, so this yes is for nothing.
  expect(sent()[0]).not.toHaveProperty('saw');
  expect(stateForTest().unsent).toMatchObject([{ text: 'yes', stopped: true }]);
  gives(chat([mine('w1'), answer('w1', { task: 'Close NOR-1 in Linear', question: { options: [{ id: 'yes', label: 'Yes, start it', hint: null }], picked: null, open: true } })], { revision: 3 }));
  await readChat();
  gives(409);
  sayAgain(stateForTest().unsent[0].id);
  await settled();
  expect(sent()).toHaveLength(2);
  expect(sent()[1]).not.toHaveProperty('saw');
  // Back in the box it is the same yes, until the person types under the question.
  editUnsent(stateForTest().unsent[0].id);
  expect(stateForTest().wrote).toEqual({ chat: 'one' });
  write('yes.');
  say('yes.');
  await settled();
  expect(sent().at(-1)).toMatchObject({ text: 'yes.', saw: 'a-w1' });
});

describe('words and the chat that they were written in', () => {
  const asks = (id: string, words: string, revision: number) => chat(
    [mine(words), answer(words, { question: { options: [{ id: 'yes', label: 'Yes, make all 30', hint: null }], picked: null, open: true } })], { id, revision, previous: true });
  const elsewhere = () => said.map(({ title, action }) => [title, action?.label]);

  it('stay together when another device opens another chat before they are through, also after a reload', async () => {
    gives(asks('one', 'w1', 2));
    openChat();
    await settled();
    http.mockImplementation(silence);
    write('yes');
    say('yes');
    await settled();
    // Dusk answers again, and by now the other chat is open, which asks something too.
    reload();
    http.mockReset().mockImplementation(async () => answers[0]());
    gives(asks('two', 'w2', 5));
    await readChat();
    expect(stateForTest().chat?.id).toBe('two');
    expect(stateForTest().unsent.filter((one) => isHere(one, stateForTest().chat))).toEqual([]);
    expect(elsewhere()).toEqual([['Your message goes to the chat you wrote it in', 'Open']]);
    window.dispatchEvent(new Event('online'));
    await settled();
    expect(sent().at(-1)).toMatchObject({ chat: 'one', text: 'yes', saw: 'a-w1' });
    expect(stateForTest().unsent).toEqual([]);
  });

  it('go where the last letter was typed, and say so', async () => {
    gives(asks('one', 'w1', 2));
    openChat();
    await settled();
    write('yes');
    gives(asks('two', 'w2', 5));
    await readChat();
    say('yes');
    await settled();
    expect(sent()).toMatchObject([{ chat: 'one', saw: 'a-w1' }]);
    expect(elsewhere()).toEqual([['Your message goes to the chat you wrote it in', 'Open']]);
    // Whoever goes on writing does so with the other chat in front of them.
    write('And the menu');
    say('And the menu');
    await settled();
    expect(sent().at(-1)).toMatchObject({ chat: 'two', saw: 'a-w2' });
  });

  it('come along when the person opens another chat themselves', async () => {
    gives(asks('one', 'w1', 2));
    openChat();
    await settled();
    write('Move it to Lumen.');
    listChats();
    gives(chat([], { id: 'two', revision: 5 }));
    await goTo('two');
    expect(http.mock.calls.at(-1)).toMatchObject(['/api/maintenance/open', { method: 'POST', body: '{"chat":"two"}' }]);
    expect(stateForTest()).toMatchObject({ listing: false, text: 'Move it to Lumen.' });
    say('Move it to Lumen.');
    await settled();
    expect([sent().at(-1), said]).toMatchObject([{ chat: 'two' }, []]);
  });

  it('go to the chat that the person pressed, also when another device opened a third one before it came', async () => {
    openChat();
    await settled();
    write('Move it to Lumen.');
    listChats();
    // The answer to the press is older than what another device did since.
    http.mockImplementationOnce(async () => {
      gives(chat([], { id: 'three', revision: 9 }));
      await readChat();
      return Response.json(chat([], { id: 'two', revision: 5 }));
    });
    await goTo('two');
    expect(stateForTest()).toMatchObject({ chat: { id: 'three' }, text: 'Move it to Lumen.', wrote: { chat: 'two' } });
    say('Move it to Lumen.');
    await settled();
    expect(sent()).toMatchObject([{ chat: 'two' }]);
    expect(elsewhere()).toEqual([['Your message goes to the chat you wrote it in', 'Open']]);
  });

  it.each(['yes', 'No.'])('leave a "%s" behind when the person goes to another chat', async (words) => {
    gives(asks('one', 'w1', 2));
    openChat();
    await settled();
    write(words);
    gives(asks('two', 'w2', 5));
    await goTo('two');
    expect(stateForTest()).toMatchObject({ text: '', wrote: undefined });
    write(words);
    gives(chat([], { id: 'three', revision: 6 }));
    await startOver();
    expect(stateForTest()).toMatchObject({ text: '', wrote: undefined });
  });

  it.each([
    ['New chat', 'no', () => startOver()], ['New chat', 'Keep these words here', () => startOver()], ['a row', 'no', () => goTo('two')], ['a row', 'Keep these words here', () => goTo('two')],
  ])('typed somewhere else after a press on %s stay as they are when that is answered late: %s', async (_what, words, press) => {
    gives(asks('one', 'w1', 2));
    openChat();
    await settled();
    write('Typed before');
    let through = () => {};
    http.mockImplementationOnce(() => new Promise((resolve) => { through = () => resolve(Response.json(chat([], { id: 'two', revision: 3 }))); }));
    const pressed = press();
    write('');
    gives(asks('three', 'w3', 5));
    await readChat();
    write(words);
    through();
    await pressed;
    expect(stateForTest()).toMatchObject({ chat: { id: 'three' }, text: words, wrote: { chat: 'three', saw: 'a-w3' } });
  });

  it.each([
    ['New chat', 'Move it to Lumen.', () => startOver()], ['New chat', 'no', () => startOver()], ['a row', 'Move it to Lumen.', () => goTo('two')], ['a row', 'no', () => goTo('two')],
  ])('typed into an empty box right after a press on %s belong to the chat that it opens: %s', async (_what, words, press) => {
    gives(asks('one', 'w1', 2));
    openChat();
    await settled();
    let through = () => {};
    http.mockImplementationOnce(() => new Promise((resolve) => { through = () => resolve(Response.json(chat([], { id: 'two', revision: 3 }))); }));
    const pressed = press();
    write(words);
    expect(stateForTest().wrote).toEqual({ chat: 'one', saw: 'a-w1' });
    through();
    await pressed;
    // A bare no was for the question of the chat before, and does not come along.
    expect(stateForTest()).toMatchObject(words === 'no' ? { text: '', wrote: undefined } : { text: words, wrote: { chat: 'two' } });
    expect(stateForTest().wrote?.saw).toBeUndefined();
  });

  it('keep their place when "New chat" finds that another device opened a talk', async () => {
    gives(asks('one', 'w1', 2));
    openChat();
    await settled();
    write('yes');
    gives(asks('two', 'w2', 5));
    await startOver();
    expect(stateForTest()).toMatchObject({ chat: { id: 'two' }, text: 'yes', wrote: { chat: 'one', saw: 'a-w1' } });
  });

  it('answer the question that they were typed under, also when another one waits in the same chat by then', async () => {
    gives(asks('one', 'w1', 2));
    openChat();
    await settled();
    write('yes');
    gives(asks('two', 'w2', 5));
    await readChat();
    gives(asks('one', 'w3', 7));
    await readChat();
    say('yes');
    await settled();
    expect(sent()).toMatchObject([{ chat: 'one', saw: 'a-w1' }]);
  });

  it('stay as not sent when a page from before the update left them, until the person sends them again', async () => {
    const left = { id: 'old', at: 1, text: 'Never mind', about: null };
    window.localStorage.setItem('ci.maintenance.old', JSON.stringify(left));
    window.localStorage.setItem('ci.maintenance.tried', JSON.stringify({ ...left, id: 'tried', at: 2, since: 2 }));
    reload();
    // The server has the one that was on its way.
    gives(chat([], { id: 'two', revision: 5, elsewhere: [{ chat: 'one', answer: answer('tried', { state: 'waits' }) }] }));
    await readChat();
    await settled();
    expect(http.mock.calls.some(([url]) => url === '/api/maintenance?asked=tried')).toBe(true);
    expect(sent()).toEqual([]);
    expect(stateForTest().unsent).toMatchObject([{ id: 'old', stopped: true, reason: 'Dusk was updated before it went out.' }]);
    expect(isHere(stateForTest().unsent[0], stateForTest().chat)).toBe(true);
    sayAgain('old');
    await settled();
    expect(sent()).toMatchObject([{ id: 'old', chat: 'two' }]);
  });

  it('belong to the first chat that is read when they were written before that', async () => {
    http.mockImplementation(silence);
    say('Close the invoice');
    write('And the');
    await settled();
    reload();
    expect(stateForTest().unsent).toMatchObject([{ chat: null }]);
    http.mockReset().mockImplementation(async () => answers[0]());
    gives(chat([], { id: 'one', revision: 2 }));
    await readChat();
    expect(stateForTest()).toMatchObject({ unsent: [{ chat: 'one' }], wrote: { chat: 'one' } });
  });

  it('stay as not sent when that chat was deleted, and can only be changed or removed', async () => {
    openChat();
    await settled();
    answers = [() => Response.json({ error: 'The chat that you wrote this in was deleted.' }, { status: 410 }), () => Response.json(chat([], { id: 'two', revision: 9 }))];
    say('yes');
    await settled();
    await readChat();
    const [words] = stateForTest().unsent;
    expect(sent()).toHaveLength(1);
    expect(words).toMatchObject({ stopped: true, gone: true, reason: 'The chat that you wrote this in was deleted.' });
    expect(isHere(words, stateForTest().chat)).toBe(true);
    editUnsent(words.id);
    expect(stateForTest()).toMatchObject({ unsent: [], text: 'yes', wrote: { chat: 'two' } });
  });

  it('go with a deleted chat when they were not sent, and come back with it', async () => {
    openChat();
    await settled();
    gives(409);
    say('Move it to Lumen.');
    await settled();
    gives(chat([], { id: 'two', revision: 9 }));
    const takeBack = await deleteChat('one');
    expect(stateForTest().unsent).toEqual([]);
    await takeBack();
    expect(http.mock.calls.at(-1)).toMatchObject(['/api/maintenance/bring-back', { body: '{"chat":"one"}' }]);
    expect(stateForTest().unsent).toMatchObject([{ chat: 'one', text: 'Move it to Lumen.', stopped: true }]);
  });

  it('tell of their answer when another chat is open by then, and lead there', async () => {
    openChat();
    await settled();
    gives(chat([], { id: 'two', revision: 9, previous: true }));
    say('Close the invoice');
    await settled();
    const id = sent()[0].id as string;
    expect(said).toMatchObject([{ title: 'Your message goes to the chat you wrote it in' }]);
    said = [];
    gives(chat([], { id: 'two', revision: 10, previous: true, elsewhere: [{ chat: 'one', answer: answer(id, { text: 'Which one?' }) }] }));
    await readChat();
    expect(http.mock.calls.at(-1)![0]).toBe(`/api/maintenance?asked=${id}`);
    expect(said).toMatchObject([{ title: 'The maintenance agent answered', description: 'Which one?' }]);
    await readChat();
    expect(said).toHaveLength(1);
    gives(chat([mine(id), answer(id, { text: 'Which one?' })], { revision: 11, previous: true }));
    said[0].action!.onAction();
    await settled();
    expect(stateForTest().chat).toMatchObject({ id: 'one' });
  });

  it('ask for an answer that was under way when another device opened another chat', async () => {
    openChat();
    await settled();
    http.mockImplementationOnce(takes(2));
    say('Close the invoice');
    await settled();
    const id = sent()[0].id as string;
    expect(stateForTest().chat?.messages).toMatchObject([{ id }]);
    // The answer came and the other chat was opened before this page read anything again.
    gives(chat([], { id: 'two', revision: 10, previous: true, elsewhere: [{ chat: 'one', answer: answer(id, { text: 'Closed.' }) }] }));
    await readChat();
    expect(http.mock.calls.at(-1)![0]).toBe(`/api/maintenance?asked=${id}`);
    expect(said).toMatchObject([{ description: 'Closed.' }]);
  });

  it('can be sent again once their deleted chat is back', async () => {
    openChat();
    await settled();
    gives(410);
    say('Move it to Lumen.');
    await settled();
    expect(stateForTest().unsent).toMatchObject([{ gone: true }]);
    gives(chat([], { id: 'two', revision: 9, previous: true }));
    await readChat();
    gives(chat([], { id: 'one', revision: 10 }));
    await goTo('one');
    expect(stateForTest().unsent).toMatchObject([{ chat: 'one', stopped: true, gone: undefined }]);
  });

  it('go with a deleted chat also while they wait for another try', async () => {
    openChat();
    await settled();
    http.mockImplementation(silence);
    say('Move it to Lumen.');
    await settled();
    expect(stateForTest().unsent).toMatchObject([{ stopped: false }]);
    http.mockReset().mockImplementation(async () => answers[0]());
    gives(chat([], { id: 'two', revision: 9 }));
    await deleteChat('one');
    expect(stateForTest().unsent).toEqual([]);
  });

  it('go with a deleted chat while they are on their way, and come back with it', async () => {
    openChat();
    await settled();
    let through = () => {};
    http.mockImplementationOnce(() => new Promise((resolve) => { through = () => resolve(Response.json({ error: 'Deleted' }, { status: 410 })); }));
    say('Move it to Lumen.');
    gives(chat([], { id: 'two', revision: 9 }));
    const takeBack = await deleteChat('one');
    through();
    await settled();
    expect([stateForTest().unsent, said]).toEqual([[], []]);
    await takeBack();
    await settled();
    expect(sent()).toHaveLength(2);
    expect(sent()[1]).toEqual(sent()[0]);
  });

  it('are not told that their chat is gone by a refusal from before it came back', async () => {
    openChat();
    await settled();
    let through = () => {};
    http.mockImplementationOnce(() => new Promise((resolve) => { through = () => resolve(Response.json({ error: 'Deleted' }, { status: 410 })); }));
    say('Move it to Lumen.');
    gives(chat([], { id: 'two', revision: 9 }));
    const takeBack = await deleteChat('one');
    await takeBack();
    http.mockImplementationOnce(takes(10, 'two'));
    through();
    await settled();
    expect(sent()).toHaveLength(2);
    expect([stateForTest().unsent, said]).toEqual([[], []]);
  });

  it('can be brought back when only the answer to the deletion was lost', async () => {
    openChat();
    await settled();
    gives(chat([], { id: 'two', revision: 9 }));
    http.mockImplementationOnce(silence);
    const takeBack = await deleteChat('one');
    await takeBack();
    expect(http.mock.calls.slice(-3).map(([url]) => String(url).split('/').at(-1))).toEqual(['delete', 'delete', 'bring-back']);
    // A refusal is an answer.
    http.mockClear();
    gives(409);
    await expect(deleteChat('one')).rejects.toThrow();
    expect(http).toHaveBeenCalledOnce();
  });

  it('say once more where they stand when they were refused behind a closed panel and another chat is open by then', async () => {
    openChat();
    await settled();
    gives(409);
    say('Move it to Lumen.');
    closeChat();
    await settled();
    expect(stateForTest()).toMatchObject({ news: true, unsent: [{ chat: 'one', stopped: true }] });
    gives(chat([], { id: 'two', revision: 9, previous: true }));
    await readChat();
    said = [];
    openChat();
    expect(said).toMatchObject([{ title: 'Your message was not sent', action: { label: 'Open' } }]);
  });

  it('say once more where their answer stands when the panel was closed as it came', async () => {
    openChat();
    await settled();
    gives(chat([], { id: 'two', revision: 9, previous: true }));
    say('Close the invoice');
    await settled();
    closeChat();
    const id = sent()[0].id as string;
    gives(chat([], { id: 'two', revision: 10, previous: true, elsewhere: [{ chat: 'one', answer: answer(id, { text: 'Which one?' }) }] }));
    await readChat();
    said = [];
    openChat();
    expect(said).toMatchObject([{ title: 'The maintenance agent answered', description: 'Which one?', action: { label: 'Open' } }]);
    closeChat();
    openChat();
    expect(said).toHaveLength(1);
  });

  it('are told of when they are refused while the list stands there', async () => {
    openChat();
    await settled();
    gives(409);
    say('Move it to Lumen.');
    listChats();
    await settled();
    expect(said).toMatchObject([{ title: 'Your message was not sent' }]);
  });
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

it('lets go of words that reached a chat while another one was opened', async () => {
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

it('is as it was after a reload: open, with what was typed, what that is about and what is not through', async () => {
  openChat();
  await settled();
  http.mockImplementationOnce(() => new Promise(() => {}));
  say('Pin the price list.');
  showsNow(shop);
  write('And this one');
  const { id } = stateForTest().unsent[0];
  forgetChatForTest();
  expect(stateForTest()).toMatchObject({ open: true, calls: 0, text: 'And this one', held: shop, unsent: [{ id, text: 'Pin the price list.' }] });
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
