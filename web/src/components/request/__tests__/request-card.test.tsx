import { act, useState, type ComponentProps, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CardQuestion } from '@dusk/shared/t3-asks';
import { PromptComposer, type PromptComposerProps } from '@/components/composer/PromptComposer';
import { LOOK_MS } from '@/components/composer/useCardReply';
import { DecisionPanel } from '@/components/decision/DecisionPanel';
import { draftStorageKey } from '@/components/decision/logic';
import type { DecisionDraftState } from '@/components/decision/useDecisionDraft';
import { AnswerInComms } from '@/components/inbox/AnswerInComms';
import { CardDetail } from '@/components/inbox/CardDetail';
import { InboxQueue } from '@/components/inbox/InboxQueue';
import type { QuestionFormProps } from '@/components/inbox/QuestionForm';
import { T3Question } from '@/components/inbox/T3Question';
import { clearThreadTimelineCache } from '@/components/inbox/useThreadTimeline';
import { InboxView } from '@/components/InboxView';
import * as toastModule from '@/components/liquid-glass/glass-toast';
import { byAttr, byType, call, findAll, json, mount, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import { clearAllScopedDrafts } from '@/lib/draft-store';
import { FluidProvider } from '@/lib/fluid-provider';
import { T3State } from '@/lib/open-in-t3';
import { arrived, noteShown, outgoing, take } from '@/lib/outgoing';
import { pr11Api } from '@/lib/pr11-api';
import { startSending } from '@/lib/sending';
import type { DashboardSnapshot, InboxCard, ThreadMessageItem } from '@/lib/types';
import { t3State } from '@/lib/__tests__/t3-state';
import { ALONG, at, cardAtWork, dueCard, FIRST, messageCard, ORDER, ownAsk, said, snapshotOf, task } from './request-builders';

/* The card of due tasks from the box to the agent's last word, on a page that sends. */

/** What the page asked the server to do, and what the server makes of each. */
let sent: { to: string; body: Record<string, unknown> }[];
let read: string[];
let answer: (body: Record<string, unknown>) => Response | Promise<Response>;
let talk: ThreadMessageItem[];
/** The cards as the server has them. */
let now: InboxCard[];
let kept: Map<string, string>;
/** Ends the requests that a test left without an answer, because a card sends one at a time. */
let hangUp: (() => void)[];
let stop = () => {};
const onSnapshot = vi.fn<(snapshot: DashboardSnapshot) => void>();

const props = (card: InboxCard, extra: Partial<ComponentProps<typeof CardDetail>> = {}): ComponentProps<typeof CardDetail> => ({
  card, snapshot: snapshotOf([card]), nowMs: Date.parse(at(30)), workspaceLabel: 'Shop', threadCount: 1, threadFilterActive: false,
  onToggleThreadFilter() {}, keysEnabled: true, onSnapshot() {}, onOpenHealth() {}, ...extra,
});
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });
/** Opens a card on a page that sends. `show` puts another version of it on the page, as a later snapshot does, or other news. */
async function open(card: InboxCard, extra: Partial<ComponentProps<typeof CardDetail>> = {}) {
  now = [card];
  stop();
  stop = startSending(onSnapshot);
  let shown = props(card, extra);
  let redraw = (_: number) => {};
  const page = await mount(() => {
    [, redraw] = useState(0);
    return CardDetail(shown);
  });
  await settle();
  return { ...page, async show(next: InboxCard, more = extra) {
    now = [next];
    shown = props(next, more);
    await act(async () => redraw(Math.random()));
    await settle();
  } };
}
type Page = Awaited<ReturnType<typeof open>>;
const box = (page: Page) => byType(page.view(), PromptComposer) as unknown as PromptComposerProps;
const write = (page: Page, text: string) => act(async () => box(page).reply.setNote(text));
const press = async (page: Page) => {
  await act(async () => void box(page).reply.submit());
  await settle();
};
const markup = (card: InboxCard, extra = {}, t3 = t3State()) =>
  renderToStaticMarkup(<T3State.Provider value={t3}><FluidProvider><CardDetail {...props(card, extra)} /></FluidProvider></T3State.Provider>);
const words = (html: string) => html.replace(/<style.*?<\/style>/gs, '').replace(/<select.*?<\/select>/gs, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
/** Each bubble of the conversation: its look, its side and its words. */
const bubbles = (page: Page | string) => (typeof page === 'string' ? page : page.markup()).split('data-composer-dock')[0].split('data-chat-row').slice(1)
  .map((row) => [/data-chat-variant="(\w+)"/.exec(row)?.[1] ?? 'on its way', /data-chat-side="(\w+)"/.exec(row)?.[1], words(`<i ${row}`)] as const);
const placeholder = (html: string) => /<textarea[^>]*placeholder="([^"]*)"/.exec(html)?.[1];
const taken = (card: InboxCard, messageId = 'message-1') => json({ ok: true, messageId, askSuperseded: false, keptOpen: true, snapshot: snapshotOf([card]) });

beforeEach(() => {
  clearThreadTimelineCache();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  kept = new Map();
  const storage = {
    get length() { return kept.size; }, key: (i: number) => [...kept.keys()][i] ?? null, getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, text: string) => void kept.set(key, text), removeItem: (key: string) => void kept.delete(key),
  };
  stubWindow({ setInterval, clearInterval, localStorage: storage, sessionStorage: storage });
  [sent, read, talk, now, hangUp] = [[], [], [], [], []];
  answer = () => new Promise((done) => hangUp.push(() => done(json({ error: 'The test is over.' }, 409))));
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const to = decodeURIComponent(url);
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      sent.push({ to, body });
      return answer(body);
    }
    if (to.includes('/messages')) read.push(to);
    if (to.endsWith('/messages/message-1')) return json({ ok: true, message: said('message-1', 5, FIRST, 'user') });
    return to === '/api/snapshot' ? json(snapshotOf(now)) : json({ ok: true, messages: talk, activeRun: null });
  });
  vi.spyOn(pr11Api, 'getProviderCatalog').mockResolvedValue([]);
  for (const kind of ['success', 'warning', 'error', 'info'] as const) vi.spyOn(toastModule.toast, kind).mockReturnValue('toast-1');
});
afterEach(async () => {
  await act(async () => hangUp.forEach((end) => end()));
  await settle();
  stop();
  await unmountAll();
  for (const { id } of outgoing()) take(id);
  noteShown(new Set(arrived().map(({ messageId }) => messageId)));
  clearAllScopedDrafts();
  onSnapshot.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const told = (kind: 'success' | 'warning' | 'error') => vi.mocked(toastModule.toast[kind]).mock.calls.map(([title, more]) => [title, (more as { description?: string }).description]);

describe('A card of due tasks', () => {
  it('shows the tasks and says where words on it start an agent', async () => {
    const page = await open(dueCard());
    const html = page.markup();
    expect(bubbles(html)).toEqual([['card', 'in', expect.stringMatching(/ Linear NOR-1 and NOR-2 are due .*NOR-1 Issue 1 .*NOR-2 Issue 2 /)]]);
    expect(words(html)).toContain('Starts an agent on Laptop in Shop');
    expect(placeholder(html)).toBe('Tell an agent what to do with these tasks');
    expect(html).not.toMatch(/data-decision-panel|data-agent-working|No T3 thread/);
    // There is no thread to read yet.
    expect(read).toEqual([]);
    expect(placeholder(markup(dueCard({ metadata: { trackerItemIds: ['linear:1'] } })))).toBe('Tell an agent what to do with this task');
    expect(placeholder(markup(dueCard({ kind: 'linked_item', metadata: {}, channel: 'GitHub' })))).toBe('Tell an agent what to do with this');
  });

  it('sends the words once, with the place and the tasks on the screen, and is free for more at once', async () => {
    const page = await open(dueCard());
    await write(page, ` ${ORDER} `);
    await act(async () => { void box(page).reply.submit(); void box(page).reply.submit(); });
    await settle();
    expect(sent).toEqual([{ to: '/api/cards/card-due/reply', body: expect.objectContaining({
      message: ORDER, start: { environmentId: 'laptop', projectId: 'p-shop' }, tasks: ['linear:1', 'linear:2'], expectedAskMessageId: null, clientRequestId: outgoing()[0].id,
    }) }]);
    const html = page.markup();
    expect(bubbles(html).slice(1)).toEqual([['on its way', 'out', expect.stringMatching(new RegExp(`^${ORDER} .*Sending`))]]);
    expect([placeholder(html), box(page).reply.note, html.includes('data-agent-start')]).toEqual(['Write more to the agent', '', false]);
  });

  it('keeps the target bar and sends start on a queued second message while readsCardWords is reading the first (Finding 3)', async () => {
    const card = dueCard();
    const page = await open(card, { snapshot: snapshotOf([card], { readsCardWords: true }) });
    await write(page, 'make this urgent');
    await press(page);
    // While message 1 is in flight on readsCardWords, the agent target bar stays visible and the bubble says Reading.
    const readingHtml = page.markup();
    expect(readingHtml).toContain('data-agent-start');
    expect(bubbles(readingHtml).slice(1)).toEqual([['on its way', 'out', expect.stringMatching(/^make this urgent .*Reading\b/)]]);
    await write(page, 'fix NOR-1');
    await press(page);
    const queued = outgoing();
    expect(queued).toHaveLength(2);
    expect(queued[1].request).toMatchObject({
      to: 'reply',
      message: 'fix NOR-1',
      options: { start: { environmentId: 'laptop', projectId: 'p-shop' } },
    });
  });

  it('is the card of its agent once that starts, and shows the words once from the press on', async () => {
    let arrives!: (response: Response) => void;
    answer = () => new Promise((done) => { arrives = done; hangUp.push(() => done(json({}, 409))); });
    const page = await open(dueCard());
    await write(page, ORDER);
    await press(page);
    const [{ id: pressId }] = outgoing();
    const mine = () => bubbles(page).filter(([, side]) => side === 'out').map(([, , text]) => text.replace(/ \d\d:\d\d.*/, ''));
    // The server keeps the request before T3 has it, and another page's news can bring that here.
    const starting = cardAtWork({ state: 'starting', press: pressId });
    await page.show(starting);
    expect([mine(), read]).toEqual([[ORDER], []]);
    expect(page.markup()).toContain('Agent is starting');
    await act(async () => arrives(taken(starting)));
    await settle();
    expect(told('success')).toEqual([['An agent works on it', 'On Laptop, in Shop.']]);
    expect([mine(), outgoing()]).toEqual([[ORDER], []]);

    talk = [said('message-1', 5, FIRST, 'user'), said('message-2', 6, 'I read both tasks.')];
    await page.show(cardAtWork({ press: pressId }));
    expect(read[0]).toBe('/api/threads/thread-1/messages?limit=16');
    expect(bubbles(page).map(([look, side, text]) => [look, side, text.slice(0, 60)])).toEqual([
      ['card', 'in', expect.stringContaining('NOR-1 and NOR-2 are due')], ['message', 'out', expect.stringContaining(ORDER)], ['message', 'in', expect.stringContaining('I read both tasks.')],
    ]);
    expect(page.markup().split('What else the agent got')).toHaveLength(2);
    expect(words(page.markup())).toContain('An agent works on it · ');
  });

  it('keeps the words and says why when no agent started', async () => {
    answer = () => json({ error: 'Laptop has no room for it now.', dispatchFailedBeforeDelivery: true }, 409);
    const page = await open(dueCard());
    await write(page, ORDER);
    await press(page);
    expect(told('error')).toEqual([['Your words were not sent', 'Laptop has no room for it now.']]);
    expect(outgoing()).toMatchObject([{ text: ORDER, stopped: true }]);
    // The place can be changed again, and more words start an agent of their own.
    expect(words(page.markup())).toContain('Starts an agent on Laptop in Shop');
  });

  it('sends nothing where no agent can start, and keeps what was typed', async () => {
    const page = await open(dueCard({ start: { environmentId: 'laptop', projectId: null } }));
    await write(page, ORDER);
    await press(page);
    expect([sent, outgoing(), box(page).reply.note]).toEqual([[], [], ORDER]);
    expect(told('error')).toEqual([['Pick a project first', 'The agent starts in it. What you typed is kept.']]);
  });

  it('offers no second try of words that would be refused again, only to change them, also when a task of theirs is due again', async () => {
    answer = () => json({ error: 'The tasks on this card changed meanwhile.', dispatchFailedBeforeDelivery: true, needsEdit: true }, 409);
    const page = await open(dueCard());
    await write(page, ORDER);
    await press(page);
    const offers = () => ['data-retry-message', 'data-edit-message'].map((what) => page.markup().includes(what));
    for (const ids of [['linear:3'], ['linear:1', 'linear:3']]) {
      await page.show(dueCard({ metadata: { trackerItemIds: ids } }));
      expect(offers()).toEqual([false, true]);
    }
    expect(words(page.markup())).toContain('Not sent The tasks on this card changed meanwhile.');
  });

  it('sends more words to the agent that is about to start, wherever another one would start by then', async () => {
    const page = await open(dueCard());
    await write(page, ORDER);
    await press(page);
    for (const start of [{ environmentId: 'studio', projectId: 'p-far' }, { environmentId: 'laptop', projectId: null }]) {
      await page.show(dueCard({ start }));
      await write(page, 'And tell me which.');
      await press(page);
    }
    expect(outgoing().map(({ request }) => (request.options as { start?: unknown }).start)).toEqual([{ environmentId: 'laptop', projectId: 'p-shop' }, undefined, undefined]);
    expect(told('error')).toEqual([]);
  });

  it('asks for a second press when the plan changed by itself just before the first one', async () => {
    const card = dueCard();
    const page = await open(card, { snapshot: snapshotOf([card], { cardPlans: { laptop: { provider: 'claude', model: 'haiku' } } }) });
    await write(page, ORDER);
    await page.show(card, { snapshot: snapshotOf([card]) });
    await press(page);
    expect([sent, box(page).reply.note]).toEqual([[], ORDER]);
    expect(told('warning')).toEqual([['The place or the plan changed', 'Nothing was sent. Look at where the agent starts now, and with which plan.']]);
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + LOOK_MS);
    await press(page);
    expect(sent.map(({ body }) => body.start)).toEqual([{ environmentId: 'laptop', projectId: 'p-shop' }]);
  });

  it('says that its agent works also when the tasks are on the card of the next day by then', async () => {
    answer = ({ clientRequestId }) => json({ ok: true, messageId: 'message-1', askSuperseded: false, keptOpen: true,
      snapshot: snapshotOf([dueCard({ status: 'done' }), cardAtWork({ state: 'starting', press: String(clientRequestId) }, { id: 'card-tomorrow' })]) });
    const page = await open(dueCard());
    await write(page, ORDER);
    await press(page);
    expect(told('success')).toEqual([['An agent works on it', 'On Laptop, in Shop.']]);
  });

  it('takes a press only for what was on the screen for a moment', async () => {
    const page = await open(dueCard());
    await write(page, ORDER);
    await page.show(dueCard({ body: 'NOR-1, NOR-2 and NOR-3 are due', metadata: { trackerItemIds: ['linear:1', 'linear:2', 'linear:3'] } }));
    await press(page);
    expect([sent, box(page).reply.note]).toEqual([[], ORDER]);
    expect(told('warning')).toEqual([['The card changed', 'Nothing was sent. Look at what it shows now.']]);
    // The words are for the card, whatever is on it, so nothing asks to look at them again.
    expect(box(page).reply.askChangedLine).toBeNull();
  });
});

describe('The card of an agent', () => {
  it('sends more words to the same thread, with the tasks of now', async () => {
    const page = await open(cardAtWork({ state: 'answered' }, { metadata: { trackerItemIds: ['linear:2'] } }), { snapshot: snapshotOf([], { trackers: [task(2)] }) });
    expect([placeholder(page.markup()), page.markup().includes('data-agent-start')]).toEqual(['Reply to the agent', false]);
    await write(page, 'Also the second one.');
    await press(page);
    expect(sent[0]).toMatchObject({ to: '/api/cards/card-due/reply', body: { message: 'Also the second one.', tasks: ['linear:2'] } });
    expect(sent[0].body).not.toHaveProperty('start');
  });

  it('shows what the agent asks in itself, and sends the answer to the ask', async () => {
    talk = [said('message-1', 5, FIRST, 'user'), said('message-ask', 9, ownAsk().body)];
    const page = await open(cardAtWork({ state: 'asks', ask: ownAsk() }, { askMessageId: 'message-ask' }));
    expect(bubbles(page).map(([look, , text]) => [look, text.includes('Needs you')])).toEqual([['card', false], ['message', false], ['ask', true]]);
    expect(words(page.markup())).toContain('The agent asks you · ');
    // The tasks stand on the bubble of the card, not on the question.
    expect(page.markup().split('data-tracker-triage')).toHaveLength(2);
    const panel = byType(page.view(), DecisionPanel) as unknown as { state: DecisionDraftState };
    await act(async () => panel.state.setChoice(0, 'default'));
    answer = (body) => taken(cardAtWork({ state: 'working' }), String(body.clientRequestId));
    await press(page);
    expect(sent).toEqual([{ to: '/api/cards/card-ask/decide', body: expect.objectContaining({ expectedAskMessageId: 'message-ask', decisions: [expect.objectContaining({ choice: 'default' })] }) }]);
    expect(sent[0].body).not.toHaveProperty('tasks');
    // The card stays until its tasks are done, and says itself how its agent stands.
    expect(told('success')).toEqual([['Answer sent', undefined]]);
  });

  it('takes the day off its question at "Undo", not off the card', async () => {
    const needed = { day: '2026-12-08', at: null, is: 'from', quote: '', messageId: 'message-3', saidBy: 'person' } as const;
    const ask = ownAsk({ items: [{ ...ownAsk().items[0], needed }] });
    const page = await open(cardAtWork({ state: 'asks', ask }, { askMessageId: 'message-ask' }));
    const panel = byType(page.view(), DecisionPanel) as unknown as ComponentProps<typeof DecisionPanel>;
    await act(async () => panel.onUndoMove!(0, needed));
    expect(sent).toEqual([{ to: '/api/cards/card-ask/undo-move', body: { index: 0, day: '2026-12-08', messageId: 'message-3' } }]);
  });

  it('takes an answer in own words the same way', async () => {
    const page = await open(cardAtWork({ state: 'asks', ask: ownAsk({ items: [] }) }, { askMessageId: 'message-ask' }));
    await write(page, 'The one of Monday.');
    await press(page);
    expect(sent).toMatchObject([{ to: '/api/cards/card-ask/reply', body: { message: 'The one of Monday.', expectedAskMessageId: 'message-ask' } }]);
    expect(sent[0].body).not.toHaveProperty('tasks');
  });

  it('says why the ask stays open for words that move something, and takes them back on the ask', async () => {
    const kept = { messageId: 'message-2', quote: 'Move the first one to Friday.' };
    const page = await open(cardAtWork({ state: 'asks', ask: ownAsk({ keptBy: kept }) }, { askMessageId: 'message-ask' }));
    expect(words(page.markup())).toContain('Kept open, because you moved something');
    const panel = byType(page.view(), DecisionPanel) as unknown as ComponentProps<typeof DecisionPanel>;
    const refused = vi.fn();
    answer = () => json({ error: 'These words do not keep the card open any more.' }, 409);
    await act(async () => panel.onUndoMove!(null, kept, refused));
    await settle();
    expect(refused).toHaveBeenCalledTimes(1);
    const accepted = vi.fn();
    answer = () => taken(cardAtWork());
    await act(async () => panel.onUndoMove!(null, kept, accepted));
    await settle();
    expect(accepted).not.toHaveBeenCalled();
    await act(async () => panel.onUndoMove!(0, { day: '2026-12-04', messageId: 'message-2' } as Parameters<NonNullable<typeof panel.onUndoMove>>[1]));
    expect(sent).toEqual([
      { to: '/api/cards/card-ask/undo-move', body: { messageId: 'message-2' } },
      { to: '/api/cards/card-ask/undo-move', body: { messageId: 'message-2' } },
      { to: '/api/cards/card-ask/undo-move', body: { index: 0, day: '2026-12-04', messageId: 'message-2' } },
    ]);
    // Without a list of questions the line stands above the box.
    expect(markup(cardAtWork({ state: 'asks', ask: ownAsk({ items: [], keptBy: kept }) }))).toContain('data-kept-open');
  });

  it('sends the answer to a question of T3 to the ask too, and its notice leads to the card', async () => {
    const question = { requestId: 'request-1', mark: 'mark-1', questions: [{ id: 'q', question: 'Which branch?', options: [{ label: 'main' }], picksMany: false }] } as unknown as CardQuestion;
    const page = await open(cardAtWork({ state: 'asks', ask: ownAsk({ items: [], askMessageId: null, metadata: { t3Question: question } }) }));
    const [chat] = findAll(page.view(), (el) => typeof el.props.renderBody === 'function');
    const body = (chat.props.renderBody as (message: object) => ReactElement<ComponentProps<typeof T3Question>>)({ id: 'ask', variant: 'ask' });
    let form!: QuestionFormProps;
    function Look() {
      form = (T3Question(body.props) as ReactElement<QuestionFormProps>).props;
      return null;
    }
    renderToStaticMarkup(<Look />);
    expect(form.draftKey).toContain('card-ask');
    answer = () => taken(cardAtWork());
    await act(async () => form.onSend({ q: { picks: [0], own: null } }));
    expect(sent).toEqual([{ to: '/api/cards/card-ask/answer', body: expect.objectContaining({ requestId: 'request-1', mark: 'mark-1' }) }]);
    expect(vi.mocked(toastModule.toast.success).mock.calls).toMatchObject([['Answer sent', { data: { cardId: 'card-due' } }]]);
  });

  it('loads all that the agent got when somebody opens it', async () => {
    talk = [{ ...said('message-1', 5, FIRST.slice(0, 90), 'user'), truncated: true }];
    const page = await open(cardAtWork());
    const [first] = findAll(page.view(), (el) => typeof el.props.renderFooter === 'function');
    const footer = (first.props.renderFooter as (message: object) => { props: { load: (id: string) => Promise<string>; message: { along: object } } })({ id: 'message-1', along: { text: '', cut: true } });
    expect(await footer.props.load('message-1')).toBe(FIRST);
    expect(ALONG.startsWith('The words above the line ')).toBe(true);
  });

  it('says in the card and in the list how the agent stands', async () => {
    const none = () => {};
    const list = (card: InboxCard) => renderToStaticMarkup(<FluidProvider><InboxQueue hiddenOnMobile={false} placeKey="open|all" statusTab="open" onStatusTab={none} query="" onQuery={none}
      threadFilter={null} onClearThreadFilter={none} cards={[card]} sections={null} activeCardId={null} nowMs={Date.parse(at(30))} workspaceLabelFor={null} selectMode={false} selectedIds={new Set()}
      selectedCount={0} batchBusy={false} onToggleSelectMode={none} onToggleSelected={none} onSelectAll={none} onBatch={none} onOpenCard={none} /></FluidProvider>);
    for (const [card, says] of [[cardAtWork(), 'An agent works on it'], [cardAtWork({ state: 'asks', ask: ownAsk() }), 'The agent asks you'],
      [cardAtWork({ state: 'answered' }), 'The agent answered'], [cardAtWork({ state: 'failed' }), 'The agent stopped with an error']] as const) {
      expect(words(list(card))).toContain(says);
      expect(words(markup(card))).toContain(`${says} · `);
    }
    expect(list(dueCard())).not.toContain('data-queue-agent');
    // Nobody knows how it stands while its machine is away. The card and the list say that once it has been silent for a minute.
    const away = cardAtWork({ state: 'away' }, { environmentId: 'laptop', environmentName: 'Laptop', stale: true } as object);
    const t3 = t3State();
    const silentLaptop = { ...t3, machines: t3.machines.map((m) => (m.id === 'laptop' ? { ...m, silent: true } : m)) };
    expect(list(away)).not.toContain('data-queue-agent');
    expect(words(list(away))).toContain('Laptop is out of reach');
    expect(words(markup(away))).not.toContain('Laptop cannot be reached right now.');
    expect(words(markup(away, {}, silentLaptop))).toContain('Laptop cannot be reached right now.');
    // A closed card is dealt with, whatever became of its agent.
    expect(list(cardAtWork({ state: 'failed' }, { status: 'done' }))).not.toContain('data-queue-agent');
  });

  it('opens by a link to what its agent asks', async () => {
    const card = cardAtWork({ state: 'asks', ask: ownAsk() });
    const inbox = await mount(() => InboxView({ snapshot: snapshotOf([messageCard(), card]), workspaceFilter: 'all', selectedCardId: null, jumpRequest: { cardId: 'card-ask', nonce: 1 },
      paletteOpen: false, onSelectCard() {}, onSnapshot() {}, onOpenHealth() {} } as unknown as ComponentProps<typeof InboxView>));
    expect((byType(inbox.view(), CardDetail) as unknown as ComponentProps<typeof CardDetail>).card.id).toBe('card-due');
  });
});

describe('A card with somebody\'s message', () => {
  it('has no box, says who gets the answer and leads to Comms', async () => {
    const onOpenComms = vi.fn();
    const page = await open(messageCard(), { onOpenComms });
    const html = page.markup();
    expect(html).not.toMatch(/<textarea|data-prompt-composer|data-agent-start/);
    expect(words(html)).toContain('Your answer goes to Dana Reyes in Slack. Reply in Comms');
    const bar = byType(page.view(), AnswerInComms) as unknown as ComponentProps<typeof AnswerInComms>;
    await call((byAttr(AnswerInComms(bar), 'onClick') as { onClick: () => void }).onClick);
    expect(onOpenComms).toHaveBeenCalledWith('slack:1');
  });

  it('gives back what was typed on it when it had one', async () => {
    kept.set(draftStorageKey('card-message'), JSON.stringify({ askMessageId: null, note: 'Thursday works.', rows: {}, reopened: [] }));
    const page = await open(messageCard());
    expect(words(page.markup())).toContain('You typed here before: Thursday works.');
    await act(async () => (byType(page.view(), AnswerInComms) as unknown as ComponentProps<typeof AnswerInComms>).onForget());
    expect(words(page.markup())).not.toContain('You typed here before');
  });
});
