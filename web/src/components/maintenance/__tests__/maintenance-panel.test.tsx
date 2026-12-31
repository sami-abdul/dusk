import type { ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { byAttr, byType, call, click, findAll, hasAttr, mount, settle, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import { toast } from '@/components/liquid-glass/glass-toast';
import { loadAhead } from '@/lib/chunk-recovery';
import { closeChat, forgetChatForTest, openChat, readChat, say, showsNow, startSaying, stateForTest, write } from '@/lib/maintenance-chat';
import type { MaintenanceAnswer, MaintenanceChat as Chat, MaintenanceMessage, MaintenancePlan } from '@/lib/types';
import { Answer } from '../AnswerParts';
import { ChatBox } from '../ChatBox';
import { Conversation, type ConversationProps } from '../Conversation';
import { PreviousChats, rowsOf } from '../PreviousChats';
import { MaintenanceChat, type MaintenanceChatProps } from '../MaintenanceChat';

const ready: MaintenancePlan = { state: 'ready', name: 'Studio Max', provider: 'claudeAgent', model: 'Opus 5.6', line: null };
const chat = (messages: MaintenanceMessage[] = [], rest: Partial<Chat> = {}): Chat => ({ id: 'one', revision: 1, messages, examples: [], plan: ready, previous: false, ...rest });
const mine = (id: string, text: string, about: { kind: 'card'; id: string; name: string } | null = null): MaintenanceMessage => ({ from: 'you', id, at: '2026-12-24T09:00:00.000Z', text, about });
const answer = (to: string, rest: Partial<MaintenanceAnswer> = {}): MaintenanceAnswer => ({
  from: 'agent', id: `a-${to}`, to, at: '2026-12-24T09:00:01.000Z', state: 'ready', text: '', done: [], question: null, agents: [], opens: [], ...rest,
});

let win: ReturnType<typeof stubWindow>;
let stop: () => void;
let answers: (() => Response | Promise<Response>)[];
const http = vi.fn<typeof fetch>(async () => (answers.length > 1 ? answers.shift()! : answers[0])());
const gives = (...what: (Chat | number)[]) => {
  answers = what.map((one) => () => (typeof one === 'number' ? Response.json({ error: 'Not now' }, { status: one }) : Response.json(one)));
};
const onOpen = vi.fn();
const onOpenPlan = vi.fn();
const show = async (props: Partial<MaintenanceChatProps> = {}) => {
  const page = await mount(() => MaintenanceChat({ phone: false, covered: false, onOpen, onOpenPlan, ...props }));
  await settle();
  return page;
};
const words = (html: string) => html.replace(/<style[\s\S]*?<\/style>|<[^>]+>/g, '\n').replace(/\s*\n\s*/g, '\n').trim();
const escape = async (target: object | null = null) => {
  const event = { key: 'Escape', target, defaultPrevented: false, preventDefault: vi.fn(), stopPropagation: vi.fn() };
  await call(() => win.listeners.get('keydown')?.forEach((listener) => listener(event)));
  return event;
};
/** A part of the panel by its name, as a page of its own. */
const partOf = (view: ReactNode, name: string) => {
  const [part] = findAll(view, ({ type }) => type instanceof Function && type.name === name);
  return mount(() => (part.type as (props: object) => ReactNode)(part.props));
};
/** A part of what was said, which the panel loads on demand. */
const saidOf = async (page: { view: () => ReactNode }, name: string) =>
  partOf((await mount(() => Conversation(findAll(page.view(), ({ props }) => props.examples !== undefined)[0].props as unknown as ConversationProps))).view(), name);
/** Something on the page that can have the focus. */
const place = (rest: object = {}) => Object.assign(Object.create(HTMLElement.prototype) as HTMLElement, { focus: vi.fn(), contains: () => false, isConnected: true, ...rest });
const focusOn = (what: HTMLElement | null) => Object.assign(document, { activeElement: what });

beforeAll(loadAhead);
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('Element', class {});
  vi.stubGlobal('HTMLElement', class {});
  const kept = new Map<string, string>();
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) };
  win = stubWindow({ localStorage: storage, sessionStorage: storage });
  vi.stubGlobal('document', { activeElement: null, body: { nodeType: 1 }, addEventListener() {}, removeEventListener() {}, querySelector: () => null });
  vi.stubGlobal('fetch', http);
  gives(chat());
  forgetChatForTest();
  stop = startSaying();
});
afterEach(async () => {
  await unmountAll();
  stop();
  forgetChatForTest();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the chat with the maintenance agent', () => {
  it('says what it is for while it is empty, and puts an example into the box without sending it', async () => {
    gives(chat([], { examples: ['Move Agents to Security', 'What waits for me today?'] }));
    openChat();
    const page = await show();
    expect(words(page.markup())).toContain('Tell me what is wrong or what you want changed.');
    // It is new already, and there is no other one
    expect(page.markup()).not.toMatch(/aria-label="(New chat|Previous chats)"/);
    const welcome = await saidOf(page, 'Welcome');
    await call(byAttr(welcome.view(), 'data-maintenance-example', '1').onPress);
    expect(stateForTest()).toMatchObject({ text: 'What waits for me today?', unsent: [] });
    expect(http.mock.calls.map(([url]) => url)).toEqual(['/api/maintenance']);
  });

  it('keeps the marks in a Flow name while the message waits to go out', async () => {
    const flow = { kind: 'card' as const, id: 'c1', name: 'Print `two` <labels>', exact: true };
    gives(chat());
    openChat();
    const page = await show();
    answers = [() => Promise.reject(new TypeError('Failed to fetch'))];
    await call(() => showsNow(flow));
    await call(() => say('Is this ready?'));
    await call(() => showsNow(null));
    await settle();
    expect(page.markup()).toContain('data-maintenance-was-about="card"');
    expect(page.markup()).toContain('Print `two` &lt;labels&gt;');
  });

  it('has what was said in the order it was said, each with what it was about', async () => {
    gives(chat([mine('w1', 'This is closed long ago.', { kind: 'card', id: 'c1', name: 'Approve the price list' }), answer('w1', { text: 'Two cards say the **same**.' }), mine('w2', 'Hide both.'), answer('w2', { state: 'reading' })]));
    openChat();
    const page = await show();
    const html = page.markup();
    const said = ['This is closed long ago.', 'About the card', 'Approve the price list', 'same', 'Hide both.', 'Reading'].map((text) => html.indexOf(text));
    expect([...said].sort((a, b) => a - b)).toEqual(said);
    expect(said).not.toContain(-1);
    expect(html).toContain('<strong');
  });

  it('names the plan that answers and leads to the choice of it', async () => {
    openChat();
    const head = await partOf((await show()).view(), 'Head');
    expect(words(head.markup())).toBe('Maintenance agent\nStudio Max · Opus 5.6');
    await click(byAttr(head.view(), 'data-maintenance-plan'));
    expect(onOpenPlan).toHaveBeenCalledOnce();
  });

  it('begins a new chat, and says so when that did not work', async () => {
    gives(chat([mine('w1', 'Hide both.'), answer('w1', { text: 'Done.' })]));
    openChat();
    const head = await partOf((await show()).view(), 'Head');
    gives(503);
    const said = vi.spyOn(toast, 'error').mockReturnValue('id');
    await click(byAttr(head.view(), 'data-maintenance-new'));
    await settle();
    expect(said.mock.calls).toMatchObject([['No new chat began', {}]]);
    gives(chat([], { id: 'two' }));
    await click(byAttr(head.view(), 'data-maintenance-new'));
    await settle();
    expect(http.mock.calls.at(-1)).toMatchObject(['/api/maintenance/new', { method: 'POST', body: '{"chat":"one"}' }]);
    expect(stateForTest().chat).toMatchObject({ id: 'two', messages: [] });
  });

  it('lists the previous chats from the empty one too, each with how it stands, and opens one', async () => {
    const [asks, works, rests] = [
      { id: 'a', text: 'Close all the old cards', at: '2026-12-23T09:00:00.000Z', state: 'asks' as const },
      { id: 'b', text: 'What waits for me?', at: '2026-12-22T09:00:00.000Z', state: 'works' as const },
      { id: 'c', text: 'Hide both', at: '2026-12-21T09:00:00.000Z', state: null },
    ];
    gives(chat([], { previous: true }));
    openChat();
    const page = await show();
    const head = await partOf(page.view(), 'Head');
    expect(head.markup()).toContain('aria-label="Previous chats"');
    expect(head.markup()).not.toContain('aria-label="New chat"');
    await click(byAttr(head.view(), 'data-maintenance-chats'));
    expect([hasAttr(page.view(), 'data-maintenance-foot'), words(page.markup())]).toEqual([false, expect.stringMatching(/^Previous chats/)]);

    answers = [() => Response.json({ revision: 2, chats: [asks, works, rests] })];
    const list = await mount(() => PreviousChats({ onGone: () => undefined }));
    await settle();
    expect(http.mock.calls.at(-1)![0]).toBe('/api/maintenance/chats');
    expect(words(list.markup())).toMatch(/Close all the old cards\n.*\n· Needs you\nWhat waits for me\?\n.*\n· Working\nHide both\n[^·]*$/);
    gives(chat([mine('w1', 'Hide both')], { id: 'c', revision: 3, previous: true }));
    const rows = findAll(list.view(), ({ props }) => props['data-maintenance-open'] !== undefined);
    await call(rows[2].props.onPress);
    await settle();
    expect(http.mock.calls.filter(([, init]) => init?.method === 'POST')).toMatchObject([['/api/maintenance/open', { body: '{"chat":"c"}' }]]);
    expect(stateForTest()).toMatchObject({ listing: false, chat: { id: 'c' } });
  });

  it('deletes a previous chat with Undo in the notice', async () => {
    gives(chat([], { previous: true }));
    openChat();
    await show();
    answers = [() => Response.json({ revision: 2, chats: [{ id: 'c', text: 'Hide both', at: '2026-12-21T09:00:00.000Z', state: null }] })];
    const list = await mount(() => PreviousChats({ onGone: () => undefined }));
    await settle();
    gives(chat([], { revision: 3 }));
    await click(byAttr(list.view(), 'data-maintenance-delete'));
    await settle();
    expect(http.mock.calls.filter(([, init]) => init?.method === 'POST')).toMatchObject([['/api/maintenance/delete', { body: '{"chat":"c"}' }]]);
  });

  it('does not say that a chat was not deleted when no answer came', async () => {
    const told = vi.spyOn(toast, 'error').mockReturnValue('id');
    gives(chat([], { previous: true }));
    openChat();
    await show();
    answers = [() => Response.json({ revision: 2, chats: [{ id: 'c', text: 'Hide both', at: '2026-12-21T09:00:00.000Z', state: null }] })];
    const list = await mount(() => PreviousChats({ onGone: () => undefined }));
    await settle();
    answers = [() => { throw new TypeError('Failed to fetch'); }];
    await click(byAttr(list.view(), 'data-maintenance-delete'));
    await settle();
    expect(told.mock.calls).toEqual([['No answer came', { description: 'The list shows whether the chat is gone once Dusk answers.' }]]);
  });

  it('leads from the list back to the chat with Escape, and closes with the next one', async () => {
    gives(chat([], { previous: true }));
    openChat();
    const page = await show();
    await click(byAttr((await partOf(page.view(), 'Head')).view(), 'data-maintenance-chats'));
    await escape();
    expect(stateForTest()).toMatchObject({ open: true, listing: false });
    await escape();
    expect(stateForTest().open).toBe(false);
  });

  it('finds a chat that holds nothing but words which never got through', () => {
    const unsent = { id: 'u1', text: 'Move it to Lumen.', at: Date.parse('2026-12-24T09:00:00.000Z'), about: null, stopped: true };
    const known = { id: 'c', text: 'Hide both', at: '2026-12-21T09:00:00.000Z', state: 'asks' as const };
    expect(rowsOf([known], [{ ...unsent, chat: 'new' }, { ...unsent, chat: 'c' }])).toEqual([
      { id: 'new', text: 'Move it to Lumen.', at: '2026-12-24T09:00:00.000Z', state: 'unsent' }, { ...known, state: 'unsent' },
    ]);
  });

  it('asks for a plan first where none is picked, and has no box then', async () => {
    gives(chat([], { plan: { state: 'none', name: null, provider: null, model: null, line: null } }));
    openChat();
    const page = await show();
    expect(words(page.markup())).toContain('Pick a plan first');
    expect(hasAttr(page.view(), 'data-maintenance-foot')).toBe(false);
    await click(byAttr(page.view(), 'data-maintenance-pick'));
    expect(onOpenPlan).toHaveBeenCalledOnce();
  });

  it('says above the box why the plan cannot answer now, and keeps the box', async () => {
    gives(chat([], { plan: { ...ready, state: 'room', line: 'It has room again at 18:00.' } }));
    openChat();
    const page = await show();
    expect(words(page.markup())).toMatch(/Studio Max has no room now\nIt has room again at 18:00\.\n(?:.*\n)*Pick another plan/);
    expect(byType(page.view(), ChatBox)).toBeTruthy();
  });

  it('keeps words in sight that wait for Dusk, with why, what they are about and what can be done with them', async () => {
    gives(chat([mine('w1', 'Hide both.'), answer('w1', { state: 'failed', text: 'Studio Max gave no answer. Nothing was changed.' })]));
    openChat();
    const page = await show();
    expect(page.markup()).toContain('data-maintenance-again');
    answers = [() => Promise.reject(new TypeError('Failed to fetch'))];
    await call(() => showsNow({ kind: 'card', id: 'c1', name: 'Approve the price list' }));
    await call(() => say('This is closed long ago.'));
    await call(() => say('And hide the newsletter.'));
    await settle();
    const html = words(page.markup());
    expect(html).toMatch(/This is closed long ago\.\nAbout the card\nApprove the price list\n[\d:]+\nWaiting\n.* does not answer\. It goes out again by itself, and arrives only once\.\nEdit\nRemove/);
    expect(html).toMatch(/And hide the newsletter\.\n(?:.*\n)*Waiting\nIt goes out after the one above\.\nEdit\nRemove/);
    // The person has gone on, and a second press would say the same twice
    expect(page.markup()).not.toContain('data-maintenance-again');

    const said = vi.spyOn(toast, 'info').mockReturnValue('id');
    const talk = await saidOf(page, 'Talk');
    const button = (label: string, index = 0) => findAll(talk.view(), ({ props }) => props.children === label)[index].props;
    await click(button('Remove', 1));
    expect(said.mock.calls[0]).toMatchObject(['Message removed', { action: { label: 'Undo' } }]);
    expect(stateForTest().unsent).toHaveLength(1);
    await call(said.mock.calls[0][1]!.action!.onAction);
    expect(stateForTest().unsent).toHaveLength(2);
    await click(button('Edit'));
    expect(stateForTest()).toMatchObject({ text: 'This is closed long ago.', unsent: [{ text: 'And hide the newsletter.' }] });
    expect(said.mock.calls.at(-1)).toMatchObject(['It may already have arrived', {}]);
  });

  it('keeps words in sight that Dusk refuses, and sends them once more on a press', async () => {
    openChat();
    const page = await show();
    gives(500);
    await call(() => say('Pin the price list.'));
    await settle();
    expect(words(page.markup())).toMatch(/Pin the price list\.\n(?:.*\n)*Not sent\nNot now\nSend again\nEdit\nRemove/);
    const talk = await saidOf(page, 'Talk');
    await click(findAll(talk.view(), ({ props }) => props.children === 'Send again')[0].props);
    await settle();
    expect(http.mock.calls.filter(([url]) => String(url).endsWith('/say'))).toHaveLength(2);
  });

  it('offers to ask again only under the last answer', async () => {
    const lost = { state: 'failed' as const, text: 'Studio Max gave no answer. Nothing was changed.' };
    gives(chat([mine('w1', 'Hide both.'), answer('w1', lost), mine('w2', 'Hide them.'), answer('w2', lost)]));
    openChat();
    const page = await show();
    expect(page.markup().match(/data-maintenance-again/g)).toHaveLength(1);
    expect(page.markup().indexOf('data-maintenance-again')).toBeGreaterThan(page.markup().indexOf('Hide them.'));
  });

  it('says that the conversation could not be read, and reads it once more on a press', async () => {
    http.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    openChat();
    const page = await show();
    expect(words(page.markup())).toContain('The chat could not be read');
    await click(findAll(page.view(), ({ props }) => props.children === 'Try again')[0].props);
    await settle();
    expect(words(page.markup())).toContain('Tell me what is wrong or what you want changed.');
  });

  it('has its box with the press that opens it, before the conversation is read', async () => {
    answers = [() => new Promise(() => {})];
    openChat();
    const page = await show();
    expect(page.markup()).toContain('Reading the chat');
    expect(byType(page.view(), ChatBox)).toBeTruthy();
  });

  it('takes the focus into its box, and on closing gives it back where the person came from', async () => {
    gives(chat([mine('w1', 'Hide both.'), answer('w1', { text: 'Done.' })]));
    const [row, search, box] = [place(), place(), { focus: vi.fn() }];
    focusOn(search);
    const page = await show();
    await call(() => {
      // Search closes with the same press, and hands the focus back right after it
      queueMicrotask(() => focusOn(row));
      openChat();
    });
    await settle();
    const panel = place({ contains: (one: unknown) => one === panel });
    (byAttr(page.view(), 'role', 'dialog').ref as { current: HTMLElement }).current = panel;
    focusOn(panel);
    await call(byType(page.view(), ChatBox).ref, box);
    expect(box.focus).toHaveBeenCalledTimes(1);
    // A button that goes away with its press leaves the focus in the box
    await click(byAttr((await partOf(page.view(), 'Head')).view(), 'data-maintenance-new'));
    expect(box.focus).toHaveBeenCalledTimes(2);
    await call(closeChat);
    expect([row, search].map(({ focus }) => vi.mocked(focus).mock.calls.length)).toEqual([1, 0]);
  });

  it('leaves the focus with whoever went on elsewhere meanwhile', async () => {
    openChat();
    const [page, box] = [await show(), { focus: vi.fn() }];
    focusOn(place());
    await call(byType(page.view(), ChatBox).ref, box);
    expect(box.focus).not.toHaveBeenCalled();
  });

  it('closes with Escape, also from the page beside it, but leaves a field there and a window over it their own', async () => {
    openChat();
    await show();
    const inField = { closest: (selector: string) => (selector.includes('input') ? {} : null) };
    Object.setPrototypeOf(inField, Element.prototype);
    await escape(inField);
    expect(stateForTest().open).toBe(true);
    // Nothing below takes the same key
    expect((await escape()).stopPropagation).toHaveBeenCalledOnce();
    expect(stateForTest().open).toBe(false);
    await unmountAll();

    openChat();
    await show({ covered: true });
    await escape();
    expect(stateForTest().open).toBe(true);
  });

  it('lies beside the page on a computer, and over all of it on a phone', async () => {
    openChat();
    expect(byAttr((await show()).view(), 'role', 'dialog')).toMatchObject({ 'aria-label': 'Maintenance agent', 'aria-modal': undefined, 'data-maintenance-chat': 'over' });
    expect(byAttr((await show({ phone: true })).view(), 'role', 'dialog')).toMatchObject({ 'aria-modal': true, 'data-maintenance-chat': 'page' });
    await call(closeChat);
    expect(hasAttr((await show()).view(), 'role', 'dialog')).toBe(false);
  });

  it('shows card titles in done lines without raw Markdown marks, and undoes more than 25 at once', async () => {
    const thirty = Array.from({ length: 30 }, (_, index) => ({
      id: `ch-${index + 1}`, text: 'Closed', until: null, name: index === 0 ? 'Approve `prod-db-cutover`' : `Task ${index + 1}`,
      to: { kind: 'card' as const, id: `c-${index + 1}` }, state: 'done' as const, why: null,
    }));
    gives(chat([mine('w1', 'Close all 30'), answer('w1', { done: thirty })]));
    openChat();
    const page = await show();
    const html = page.markup();
    expect(html).not.toContain('`prod-db-cutover`');
    expect(html).toContain('<code');
    expect(html).toContain('prod-db-cutover');
    expect(words(html)).toContain('Undo all 30');
    const ans = await mount(() => Answer({ answer: answer('w1', { done: thirty }), onOpen, onAskAgain: null }));
    const changes = await partOf(ans.view(), 'Changes');
    gives(chat([mine('w1', 'Close all 30'), answer('w1', { done: thirty.map((one) => ({ ...one, state: 'undone' })) })], { revision: 2 }));
    await click(byAttr(changes.view(), 'data-maintenance-undo-all', 30));
    await settle();
    expect(http.mock.calls.at(-1)).toMatchObject(['/api/maintenance/undo', {
      method: 'POST', body: JSON.stringify({ answer: 'a-w1', changes: thirty.map(({ id }) => id) }),
    }]);
  });

  it('shows an answer that has only an open button, with empty text', async () => {
    const opens = [{ label: 'Open Tidying', to: { kind: 'settings' as const, id: 'tidying' } }];
    gives(chat([mine('w1', 'Open tidying settings'), answer('w1', { text: '', opens })]));
    openChat();
    const page = await show();
    expect(words(page.markup())).toContain('Open Tidying');
    const ans = await mount(() => Answer({ answer: answer('w1', { text: '', opens }), onOpen, onAskAgain: null }));
    await click(findAll(ans.view(), ({ props }) => props.children === 'Open Tidying')[0].props);
    expect(onOpen).toHaveBeenCalledWith({ kind: 'settings', id: 'tidying' });
  });

  it('omits covered hidden-group words from Ask again and earlier recalled messages', async () => {
    const covered = 'Left out while a group is hidden.';
    gives(chat([
      mine('w1', 'Pin Billing'),
      answer('w1', { text: 'Done.' }),
      mine('w2', covered),
      answer('w2', { state: 'failed', text: covered }),
    ]));
    openChat();
    const page = await show();
    expect(byType(page.view(), ChatBox).history).toEqual(['Pin Billing']);
    expect(page.markup()).not.toContain('data-maintenance-again');
    expect(words(page.markup())).not.toContain('Ask again');

    // A normal visible failure still offers Ask again and stays in history.
    gives(chat([
      mine('w1', 'Pin Billing'),
      answer('w1', { state: 'failed', text: 'Studio Max gave no answer.' }),
    ], { revision: 2 }));
    await call(readChat);
    const visible = await show();
    expect(byType(visible.view(), ChatBox).history).toEqual(['Pin Billing']);
    expect(visible.markup()).toContain('data-maintenance-again');
  });

  it('shows why the plan cannot start in header and banner, and hides Ask again and Send again when retrying cannot help', async () => {
    const why = 'Its folder has to be inside your home folder. Pick another plan.';
    // Non-retryable failure even while plan is ready hides Ask again.
    gives(chat([
      mine('w1', 'Pin Billing'),
      answer('w1', { state: 'failed', text: why, canRetry: false }),
    ]));
    openChat();
    const nonRetryable = await show();
    expect(words(nonRetryable.markup())).toContain(why);
    expect(nonRetryable.markup()).not.toContain('data-maintenance-again');
    expect(words(nonRetryable.markup())).not.toContain('Ask again');

    // Away plan marks the header as Cannot answer (not ready), shows the reason in the banner, and hides Ask again and Send again.
    gives(chat(
      [mine('w1', 'Pin Billing'), answer('w1', { state: 'failed', text: 'Your plan gave no answer. Send it again.' })],
      { revision: 2, plan: { ...ready, state: 'away', line: why } },
    ));
    await call(readChat);
    const away = await show();
    const head = await partOf(away.view(), 'Head');
    expect(words(head.markup())).toContain('Cannot answer');
    expect(byAttr(head.view(), 'data-maintenance-plan', 'away')['aria-label']).toContain(why);
    expect(words(away.markup())).toMatch(/Studio Max cannot answer now\nIts folder has to be inside your home folder\. Pick another plan\./);
    expect(away.markup()).not.toContain('data-maintenance-again');

    // A refused unsent message while the plan is away keeps Edit and Remove without Send again.
    answers = [
      () => Response.json({ error: why }, { status: 409 }),
      () => Response.json(chat([], { revision: 3, plan: { ...ready, state: 'away', line: why } })),
    ];
    await call(() => say('Pin Shop'));
    await settle();
    const afterRefused = await show();
    expect(words(afterRefused.markup())).toContain(why);
    expect(words(afterRefused.markup())).not.toContain('Send again');
    expect(words(afterRefused.markup())).toContain('Edit');
  });
});

describe('the box of the chat', () => {
  type Box = (props: { reading: string | null; history: string[] }, ref: null) => ReactNode;
  const box = (reading: string | null = null) => mount(() => (ChatBox as unknown as { render: Box }).render({ reading, history: [] }, null));
  const shop = { kind: 'workstream' as const, id: 'shop', name: 'Online shop' };
  const price = { kind: 'card' as const, id: 'c1', name: 'Approve `prices.csv`' };

  it('keeps the exact name of Flow in the box, its tip and the choice of a new card', async () => {
    showsNow(shop);
    const page = await box();
    await call(() => write('Look at this'));
    const flow = { ...price, exact: true, name: 'Print `two` <labels>' };
    await call(() => showsNow(flow));
    expect(page.markup()).toContain('Print `two` &lt;labels&gt;');
    expect(byAttr(page.view(), 'data-maintenance-about-shown').title).toBe('Make it about ' + flow.name);
    await click(byAttr(page.view(), 'data-maintenance-about-shown'));
    const chip = await partOf(page.view(), 'AboutChip');
    expect(chip.markup()).toContain('Print `two` &lt;labels&gt;');
    expect(byAttr(chip.view(), 'data-maintenance-about-off')['aria-label']).toBe('Not about ' + flow.name);
  });

  it('names what the words are about, and offers what was opened since', async () => {
    showsNow(shop);
    const page = await box();
    expect(words(page.markup())).toBe('About the workstream\nOnline shop');
    await call(() => write('Merge it'));
    await call(() => showsNow(price));
    expect(words(page.markup())).toBe('Merge it\nAbout the workstream\nOnline shop\nUse Approve\nprices.csv');
    expect(byAttr(page.view(), 'data-maintenance-about-shown').title).toBe('Make it about Approve prices.csv');
    await click(byAttr(page.view(), 'data-maintenance-about-shown'));
    expect(words(page.markup())).toBe('Merge it\nAbout the card\nApprove\nprices.csv');
    const chip = await partOf(page.view(), 'AboutChip');
    expect(byAttr(chip.view(), 'data-maintenance-about-off')['aria-label']).toBe('Not about Approve prices.csv');
    // The cross goes away with its press, and the person types on
    const field = { value: 'Merge it', focus: vi.fn(), setSelectionRange: vi.fn() };
    (byAttr(page.view(), 'data-maintenance-box').ref as { current: object }).current = { querySelector: () => field };
    await click(byAttr(chip.view(), 'data-maintenance-about-off'));
    expect(hasAttr(page.view(), 'about')).toBe(false);
    expect([field.focus.mock.calls.length, field.setSelectionRange.mock.calls]).toEqual([1, [[8, 8]]]);
  });

  it('keeps words that are too long, and says how long they may be', async () => {
    const said = vi.spyOn(toast, 'error').mockReturnValue('id');
    const page = await box();
    await call(() => write('x'.repeat(4001)));
    await call(byAttr(page.view(), 'data-maintenance-box').onSend, 'x'.repeat(4001));
    expect(said.mock.calls).toEqual([['Too long to send', { description: 'Shorten it to 4,000 characters. It is kept in the box.' }]]);
    expect([stateForTest().text.length, stateForTest().unsent]).toEqual([4001, []]);
  });

  it('stops what is read only while nothing is typed', async () => {
    openChat();
    await settle();
    const page = await box('a-w1');
    const field = () => byAttr(page.view(), 'data-maintenance-box');
    expect(field().status).toBe('submitted');
    await call(field().onStop);
    await settle();
    expect(http.mock.calls.at(-1)).toMatchObject(['/api/maintenance/stop', { body: '{"answer":"a-w1"}' }]);
    await call(() => write('And the blog'));
    expect(field().status).toBe('ready');
  });
});
