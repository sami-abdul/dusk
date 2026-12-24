import { act, useState, type ComponentProps, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatBubble, type ChatBubbleProps } from '@/components/chat/ChatBubble';
import type { ChatMessage } from '@/components/chat/grouping';
import { clearAllCardOutboxes, createQueuedMessageItem, markQueueItemFailed, setCardOutboxItems } from '@/components/composer/useMessageQueue';
import { AlertCard } from '@/components/inbox/AlertCard';
import { buildCardChat, CardDetail } from '@/components/inbox/CardDetail';
import { HideCardForm } from '@/components/inbox/HideCardForm';
import { clearThreadTimelineCache } from '@/components/inbox/useThreadTimeline';
import { InboxView } from '@/components/InboxView';
import * as toastModule from '@/components/liquid-glass/glass-toast';
import { byAttr, call, click, findAll, json, mount, press, stubWindow, target, unmountAll } from '@/components/onboarding/__tests__/harness';
import { PHONE_QUERY } from '@/hooks/usePhoneLayout';
import { formatLocalTime } from '@/lib/api';
import { sha256Hex } from '@/lib/draft-store';
import { FluidProvider } from '@/lib/fluid-provider';
import type { Source } from '@/lib/environments-api';
import { T3State } from '@/lib/open-in-t3';
import type { DashboardSnapshot, InboxCard, ThreadMessageItem } from '@/lib/types';
import { t3State } from '@/lib/__tests__/t3-state';

const ASK = 'The shop has two shades of blue.\n\nNEEDS YOU\nNeeds operator: Which blue do you want?\nDefault: the light one';
const at = (minute: number) => `2026-12-01T09:${String(minute).padStart(2, '0')}:00.000Z`;

/** A card of the machine "Studio" as the server sends it: its machine stands on the card and in its source. */
function linkedCard(change: Partial<InboxCard> = {}, source: Partial<Source> = {}, metadata: object = {}): InboxCard {
  const machine = { environmentId: 'studio', environmentName: 'Studio', environmentKind: 'desktop', activeRoute: 'lan', stale: false, linkOut: 'web', ...source };
  return {
    id: 'card-1', fingerprint: 'fp-1', kind: 'decision', workspace: 'work', priority: 'high', basePriority: 'high', score: 50, status: 'open',
    title: 'Which blue do you want?', summary: 'Which blue do you want?', body: ASK, dueAt: null, askMessageId: 'message-ask',
    items: [{ ask: 'Which blue do you want?', defaultAction: 'the light one', hasDefault: true, reversible: true, deadlinePkt: null }],
    threadId: '@studio/colours', threadTitle: 'Colours of the shop', threadLink: 't3-thread://v2/studio/colours', sender: 'Colours of the shop',
    channel: 'T3 Thread', buriedTurns: 0, askCreatedAt: at(10), updatedAt: at(10), snoozedUntil: null, resolvedAt: null, resolutionNote: null,
    appliedRuleIds: [], ...machine, ...change, metadata: { environment: { threadId: 'colours', askId: 'message-ask', ...machine }, ...metadata },
  } as unknown as InboxCard;
}

const said = (id: string, minute: number, text: string, role: 'user' | 'assistant' = 'assistant') =>
  ({ id, runId: 'run-1', role, createdBy: role === 'user' ? 'user' : 'agent', text, createdAt: at(minute) }) as ThreadMessageItem;
const TALK = [said('message-first', 1, 'Find a blue for the shop.', 'user'), said('message-note', 5, 'I look at the paint samples.'), said('message-ask', 10, ASK)];

const snapshotOf = (cards: InboxCard[]) => ({
  syncedAt: at(30), workspaces: [{ id: 'work', label: 'Work' }], counts: {}, pushStatus: {}, voiceStatus: { available: false, model: 'none' },
  cards, workstreams: [], projects: [], comms: [], health: [], subscriptions: [], trackers: [], rules: [], recentAudit: [],
}) as unknown as DashboardSnapshot;
const props = (card: InboxCard, extra: Partial<ComponentProps<typeof CardDetail>> = {}): ComponentProps<typeof CardDetail> => ({
  card, snapshot: snapshotOf([card]), nowMs: Date.parse(at(30)), workspaceLabel: 'Work', threadCount: 1, threadFilterActive: false,
  onToggleThreadFilter() {}, keysEnabled: true, onSnapshot() {}, onOpenHealth() {}, ...extra,
});
const markup = (card: InboxCard, extra = {}, t3 = t3State()) =>
  renderToStaticMarkup(<T3State.Provider value={t3}><FluidProvider><CardDetail {...props(card, extra)} /></FluidProvider></T3State.Provider>);
const actions = (html: string) => [...html.matchAll(/data-action="(\w+)"/g)].map((match) => match[1]);
/** The text of the one bubble that is marked as the ask. */
const askOf = (html: string) => html.split('data-chat-variant="ask"').slice(1).map((part) => part.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));

let read: (url: string) => Response | Promise<Response>;
beforeEach(() => {
  clearThreadTimelineCache();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  stubWindow({ setInterval, clearInterval });
  read = () => json({ ok: true, threadId: '@studio/colours', messages: TALK, activeRun: null });
  vi.stubGlobal('fetch', async (url: string) => read(decodeURIComponent(url)));
});
afterEach(async () => {
  await unmountAll();
  clearAllCardOutboxes();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
/** Lets answers of the stubbed server arrive. */
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });
/** Opens a card and waits for its conversation. `show` puts another version of it on the page, as a later snapshot does. */
async function open(card: InboxCard, extra: Partial<ComponentProps<typeof CardDetail>> = {}) {
  let shown = props(card, extra);
  let redraw = (_: number) => {};
  const page = await mount(() => {
    [, redraw] = useState(0);
    return CardDetail(shown);
  });
  await settle();
  return { ...page, async show(next: InboxCard) {
    shown = props(next, extra);
    await act(async () => redraw(Math.random()));
    await settle();
  } };
}

/** The words of the page, without its markup. */
const words = (html: string) => html.replace(/<style.*?<\/style>/gs, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const cannotRead = () => json({ error: 'This machine is not connected.' }, 503);

describe('the card of a paired machine', () => {
  it('opens like every other card, with its machine named and the conversation of its thread', async () => {
    const asked: string[] = [];
    const answer = read;
    read = (url) => { asked.push(url); return answer(url); };
    const html = (await open(linkedCard())).markup();
    expect(asked).toEqual(['/api/threads/@studio/colours/messages?limit=16']);
    expect(words(html)).toContain('Colours of the shop Decision · Work · Studio · ');
    expect(actions(html)).toEqual(['done', 'snooze', 'priority', 'hide']);
    expect(markup(linkedCard())).toContain('href="https://app.t3.codes/threads/studio/colours"');
    expect(html.indexOf('Find a blue for the shop.')).toBeLessThan(html.indexOf('I look at the paint samples.'));
    expect(askOf(html)).toHaveLength(1);
    // One box takes the whole answer, so the ask still says what happens without one.
    expect(askOf(html)[0]).toContain('The shop has two shades of blue. NEEDS YOU Needs operator: Which blue do you want? Default: the light one');
    expect(html).toContain('Reply to Studio');
    expect(html).not.toContain('data-prompt-composer');
    expect(html).not.toContain('data-decision-panel');

    // The same card, read by this computer's own history reader, has its list of decisions below.
    const own = markup({ ...linkedCard(), metadata: {} });
    expect(own).toContain('data-decision-panel');
    expect(askOf(own)[0]).not.toContain('NEEDS YOU');
    expect(own).not.toContain('Reply to Studio');
  });

  it('is not the card of a machine that has to be connected again, which is an alert', async () => {
    const signIn = linkedCard({ id: '@signin/studio', kind: 'auth_grant', threadId: null, title: 'Connect Studio again' }, { signIn: true });
    const snapshot = snapshotOf([linkedCard(), signIn]);
    for (const [selectedCardId, view] of [['card-1', CardDetail], [signIn.id, AlertCard]] as const) {
      const inbox = await mount(() => InboxView({ snapshot, workspaceFilter: 'all', selectedCardId, jumpRequest: null, paletteOpen: false,
        onSelectCard() {}, onSnapshot() {}, onOpenHealth() {} }));
      expect(findAll(inbox.view(), (el) => el.type === CardDetail || el.type === AlertCard).map((el) => el.type)).toEqual([view]);
    }
  });

  it('marks the message it names, and lets what T3 said by itself stand on its own', () => {
    const lines = [...TALK, said('message-later', 11, 'The run stopped')];
    const chat = (card: InboxCard) => buildCardChat(card, lines, { linked: true })
      .map(({ id, variant, sender }) => (variant === 'ask' ? `${sender}: ${id}` : id));
    expect(chat(linkedCard())).toEqual(['message-first', 'message-note', 'Agent: message-ask', 'message-later']);
    // That a run failed is no message, also when an agent has written the same.
    const failed = linkedCard({ kind: 'failed_run', askMessageId: null, body: 'The run stopped', askCreatedAt: at(20) });
    expect(chat(failed)).toEqual(['message-first', 'message-note', 'message-ask', 'message-later', 'T3: ask:card-1']);
    // One that closed before an update has the last words of its thread, which T3 did not say.
    expect(chat({ ...failed, body: 'Find a blue for the shop.' }).at(-1)).toBe('Agent: ask:card-1');
    // What T3 asks by itself is no message either, and the nearest one is not it.
    const question = linkedCard({ askMessageId: null, body: 'Input requested in T3', askCreatedAt: at(10) });
    expect(chat(question)).toEqual(['message-first', 'message-note', 'message-ask', 'Agent: ask:card-1', 'message-later']);
  });

  it('shows a picture an agent made when that is on this computer, and else where it is', () => {
    const body = 'Both shades are in /srv/shop/blue.png';
    expect(markup(linkedCard({ body }))).not.toContain('/api/media');
    expect(markup(linkedCard({ body }))).toContain('This file is on Studio.');
    const own = markup(linkedCard({ body }, { thisDevice: true }));
    expect(own).toContain('src="/api/media?path=%2Fsrv%2Fshop%2Fblue.png"');
    expect(own).not.toContain('This file is on');
  });

  const REASON = 'The signing certificate ran out on 20 December.';

  it('says below the words of its agent that the run stopped after them, and why', () => {
    const after = (metadata: object, kind: InboxCard['kind'] = 'decision') => askOf(markup(linkedCard({ kind }, {}, metadata)))[0];
    expect(after({})).not.toContain('The run stopped');
    expect(after({ runFailed: true })).toContain(' The run stopped after this message. ');
    expect(after({ runFailed: true, failure: { reason: `${REASON}\nat upload (build.ts:12)` } })).toContain(` The run stopped after this message: ${REASON} `);
    // A report that the agent wrote itself says enough when T3 says nothing.
    expect(after({ failure: { reason: null } }, 'failed_run')).not.toContain('The run stopped');
    expect(after({ failure: { reason: REASON } }, 'failed_run')).toContain(` The run stopped after this message: ${REASON} `);
    expect(after({ failure: { reason: 'Again and again. '.repeat(40) } }, 'failed_run')).toMatch(/after this message: (Again and again\. )+Again[^.]*…/);
  });

  it('says once, as T3\'s own words, why a run without a word of its agent stopped', () => {
    const why = (link: string) => `The run stopped: ${REASON}\n    at upload (src/__tests__/upload.ts:12)\n# See ${link}. (${link})`;
    const html = markup(linkedCard({ kind: 'failed_run', askMessageId: null, items: [], summary: `The run stopped: ${REASON}`,
      body: why('https://store.example/why_not_(now)') }, {}, { failure: { reason: REASON } }));
    expect(askOf(html)[0]).toContain(`T3 The run stopped: ${REASON}`);
    // An error is no Markdown: it has each sign and each line, and its link opens.
    expect(html).toContain(why('<a href="https://store.example/why_not_(now)" target="_blank" rel="noopener noreferrer">https://store.example/why_not_(now)</a>'));
    expect(html).not.toContain('data-run-failed');
  });

  it('says when the limit that stopped a run ends, and that the agent goes on by itself then', () => {
    const ask = (failure: object) => askOf(markup(linkedCard({ kind: 'failed_run', askMessageId: null }, {}, { failure: { reason: REASON, ...failure } })))[0];
    const line = (failure: object) => ask(failure).match(/(?:The limit|T3 has).*?\./)?.[0];
    expect(line({})).toBeUndefined();
    expect(line({ limitEndsAt: at(45) })).toBe(`The limit ends on ${formatLocalTime(at(45))}.`);
    expect(line({ limitEndsAt: at(45), goesOn: true })).toBe(`T3 has the agent go on by itself on ${formatLocalTime(at(45))}, when the limit ends.`);
    expect(line({ limitEndsAt: at(20), goesOn: true })).toBe(`The limit ended on ${formatLocalTime(at(20))}.`);
    // Until then it needs nobody.
    const badge = (limitEndsAt: string, goesOn: boolean) => ask({ limitEndsAt, goesOn }).match(/Needs you|Goes on by itself/)?.[0];
    expect([badge(at(45), false), badge(at(45), true), badge(at(20), true)]).toEqual(['Needs you', 'Goes on by itself', 'Needs you']);
  });

  it('sends a question of T3 to T3, and offers no box for it', () => {
    const asked = { requestId: 'request-1', kind: 'user_input_request', questions: [{ id: 'q', question: 'Which blue?', options: ['Light', 'Dark'] }] };
    const card = linkedCard({ askMessageId: null, body: 'Input requested in T3', items: [] }, { request: true }, { t3RuntimeRequest: asked });
    const html = markup(card);
    expect(askOf(html)[0]).toContain('Input requested in T3');
    expect(html.slice(html.indexOf('data-linked-reply'))).toMatch(/Answer this one in T3\..*href="https:\/\/app\.t3\.codes\/threads\/studio\/colours".*Open in T3/s);
    expect(html).not.toContain('<textarea');
    expect(html).not.toMatch(/data-runtime-request|data-run-failed/);
    expect(actions(html)).toEqual(['done', 'snooze', 'priority', 'hide']);
    // Where nothing opens the thread, it says on which computer the answer is waited for.
    stubWindow({ location: { search: '', hostname: '127.0.0.1' } });
    const nowhere = markup(card, {}, t3State({ machines: {} }));
    expect(words(nowhere.slice(nowhere.indexOf('data-linked-reply')))).toContain('Answer this one in T3 on Studio.');
    expect(nowhere).not.toContain('Open in T3');
  });

  it('leaves a draft in the words of its agent, with the box to answer it', () => {
    const body = 'The answer is ready.\n\n**Draft for Dana Reyes, email**\nThursday works.\n\nNEEDS YOU\nNeeds operator: Send it to Dana Reyes.\nDefault: wait';
    const draft = { draftBody: 'Thursday works.', draftContact: 'Dana Reyes', draftChannel: 'email' };
    const html = markup(linkedCard({ kind: 'outbound_draft', body }, {}, draft));
    expect(askOf(html)[0]).toContain('Draft for Dana Reyes, email Thursday works.');
    expect(html).not.toMatch(/data-draft-editor|data-draft-confirm/);
    expect(html).toContain('Reply to Studio');
    expect(markup({ ...linkedCard({ kind: 'outbound_draft', body }), metadata: draft })).toMatch(/data-draft-editor.*data-draft-confirm/s);
  });

  it('says that its machine is out of reach, keeps what was read, and reads on once it is back', async () => {
    vi.useFakeTimers();
    const passes = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    /** Waits for what the page does, on the clock that only this test moves. */
    const soon = async <T,>(work: Promise<T>) => {
      let done = false;
      void work.finally(() => { done = true; });
      while (!done) await vi.advanceTimersByTimeAsync(1);
      return work;
    };
    read = cannotRead;
    const away = linkedCard({}, { stale: true });
    const page = await soon(open(away));
    expect(words(page.markup())).toContain('Studio · 01 Dec, ');
    expect(words(page.markup())).toContain(' Out of date ');
    await passes(2_500);
    expect(words(page.markup())).toContain('Studio cannot be reached right now. The current ask is still here.');
    expect(askOf(page.markup())[0]).toContain('Which blue do you want?');
    // An answer can be written until then. Sending it says that it was not sent.
    expect(page.markup()).toContain('Reply to Studio');
    expect(actions(page.markup())).toEqual(['done', 'snooze', 'priority', 'hide']);

    const show = (card: InboxCard) => soon(page.show(card));
    read = () => json({ ok: true, threadId: '@studio/colours', messages: TALK, activeRun: null });
    await show(linkedCard());
    expect(page.markup()).toContain('I look at the paint samples.');
    expect(page.markup()).not.toContain('data-thread-state="error"');
    expect(words(page.markup())).not.toContain('Out of date');

    // Away again, with nothing else going on: what was read stays, and the line above it says why there is no more.
    read = cannotRead;
    await show(away);
    await passes(2_000);
    expect(page.markup()).not.toContain('data-thread-state="error"');
    await passes(1_000);
    expect(words(page.markup())).toContain('Studio cannot be reached right now. Showing saved messages.');
    expect(page.markup()).toContain('I look at the paint samples.');

    // A connection that comes right back is worth no line.
    read = () => json({ ok: true, threadId: '@studio/colours', messages: TALK, activeRun: null });
    await show(linkedCard());
    expect(page.markup()).not.toContain('data-thread-state="error"');
    read = cannotRead;
    await show(away);
    const works = () => json({ ok: true, threadId: '@studio/colours', messages: TALK, activeRun: { runId: 'run-1', status: 'running', startedAt: at(12) } });
    read = works;
    await show(linkedCard());
    // The same while the agent works, when the page looks for news all the time.
    for (const looks of [cannotRead, works, cannotRead]) {
      read = looks;
      await passes(2_500);
      expect(page.markup()).not.toContain('data-thread-state="error"');
    }
    await passes(2_500);
    expect(words(page.markup())).toContain('Could not refresh this thread. Showing saved messages.');
  });

  it('shows its question in the words that an answer is for, whatever news of the thread the page missed', async () => {
    const page = await open(linkedCard());
    read = cannotRead;
    await page.show(linkedCard({ body: ASK.replace('The shop', 'The other shop') }));
    expect(askOf(page.markup())[0]).toContain('The other shop has two shades of blue.');
  });

  it('shows all of a very long question, and never the words it had before the agent changed it', async () => {
    // The card and the list have its start and its end, and those stay as they are.
    const cut = 'It is for the shop.\n...[truncated]...\nAnd so on.';
    const [asked, changed] = ['a door', 'no door'].map((what) => `It is for the shop. It has ${what}. And so on.`);
    const asks = (text: string) => linkedCard({ body: cut }, { textHash: sha256Hex(text) });
    const all = (text: string) => () => json({ ok: true, message: { ...said('message-ask', 10, text), textHash: sha256Hex(text) } });
    let whole = all(asked);
    read = (url) => (url.endsWith('/messages/message-ask') ? whole()
      : json({ ok: true, messages: [{ ...said('message-ask', 10, cut), truncated: true }], activeRun: null }));
    const lacks = 'The middle of this long ask was shortened and could not be loaded. Retry full message';
    const page = await open(asks(asked));
    const shows = (question: string, failed: boolean) => {
      const html = page.markup();
      expect(askOf(html)[0]).toContain(question);
      expect(words(html).includes(lacks)).toBe(failed);
    };
    shows(asked, false);

    // The card has the new question, and the thread still says the old one, or nothing.
    await page.show(asks(changed));
    shows('It is for the shop. ...[truncated]... And so on.', true);
    const retry = async () => {
      await click(byAttr(page.view(), 'data-retry-full-ask'));
      await settle();
    };
    whole = cannotRead;
    await retry();
    shows('It is for the shop. ...[truncated]... And so on.', true);
    whole = all(changed);
    await retry();
    shows(changed, false);

    // The history reader leaves out other things in a card than in its message, so its cards take what the thread has.
    const own = await open({ ...asks(asked), metadata: {} });
    expect(askOf(own.markup())[0]).toContain(changed);
  });

  it('shows a message that becomes the question in its words of now, also when all of it was read before', async () => {
    const note: ChatMessage = { id: 'message-ask', side: 'in', sender: 'Agent', sentAt: at(10), text: 'I look at both shades.\n...[truncated]...', truncated: true };
    let shown = note;
    let redraw = (_: number) => {};
    const page = await mount(() => {
      [, redraw] = useState(0);
      const { render } = ChatBubble as unknown as { render(props: ChatBubbleProps, ref: null): ReactNode };
      return render({ message: shown, first: true, last: true, onLoadFull: async () => 'I look at both shades. The first is light.' }, null);
    });
    await click(byAttr(page.view(), 'aria-expanded', false));
    expect(words(page.markup())).toContain('The first is light.');
    shown = { ...note, variant: 'ask', text: ASK };
    await act(async () => redraw(1));
    expect(askOf(page.markup())[0]).toContain('Which blue do you want?');
    expect(page.markup()).not.toContain('The first is light.');
  });

  it('says that a conversation is too long to show from its beginning, where a further try brings nothing', async () => {
    const newest = Array.from({ length: 16 }, (_, i) => said(`message-${i + 10}`, i + 1, `Shade ${i + 1}.`));
    let status = 502;
    read = (url) => (url.includes('before=') ? json({ error: 'Not given' }, status) : json({ ok: true, messages: newest, activeRun: null, more: true }));
    const page = await open(linkedCard());
    /** Asks for the earlier messages, and gives the line that says why there are none. */
    const loadEarlier = async () => {
      await click(byAttr(page.view(), 'data-load-earlier'));
      await settle();
      return words(page.markup().split('data-thread-state="error"')[1]!.split('</div>')[0]!);
    };
    expect(await loadEarlier()).toContain('Could not load earlier messages. Retry');
    status = 413;
    const tooLong = await loadEarlier();
    expect(tooLong).toContain('This conversation is too long to show from its beginning. Open the thread in T3 to read all of it.');
    expect(tooLong).not.toContain('Retry');
    // News of the thread does not hide it.
    await page.show(linkedCard({}, { stale: true }));
    await page.show(linkedCard());
    expect(words(page.markup())).toContain('This conversation is too long to show from its beginning.');
    expect(page.markup()).toContain('Shade 16.');
  });

  it('sends a reply again that failed before the link brought the card, and leaves its words out of the box', async () => {
    const reply = createQueuedMessageItem('card-1', {
      text: 'The dark one.', outgoingText: 'The dark one.', expectedAskMessageId: 'message-ask' } as Parameters<typeof createQueuedMessageItem>[1]);
    setCardOutboxItems('card-1', () => markQueueItemFailed([reply], reply.id, { message: 'T3 did not answer.', status: 503, timedOut: false }));
    const buttons = async (card: InboxCard) => {
      const html = (await open(card)).markup();
      expect(words(html)).toContain('The dark one.');
      return [...html.matchAll(/data-(retry|edit)-message/g)].map((match) => match[1]);
    };
    // The box of a linked card sends by itself. With the words in both, they could arrive twice.
    expect(await buttons(linkedCard())).toEqual(['retry']);
    expect(await buttons({ ...linkedCard(), metadata: {} })).toEqual(['retry', 'edit']);
  });

  it('says where replies are allowed when its machine can only be read', () => {
    const html = markup(linkedCard({}, { readOnly: true }));
    expect(html).toMatch(/data-read-only="true">Studio can be read, but not answered from here\. <a[^>]*href="\?view=settings&amp;tab=connections">Allow replies in Connections<\/a>/);
    expect(html).not.toContain('<textarea');
    expect(askOf(html)[0]).toContain('The shop has two shades of blue.');
  });

  it('names the machine and says that it is out of reach on a phone too', () => {
    const wide = window.matchMedia;
    window.matchMedia = ((query: string) => ({ ...wide(query), matches: query === PHONE_QUERY })) as typeof window.matchMedia;
    const head = (card: InboxCard) => words(markup(card, { onBack() {} }).split('</header>')[0]);
    expect(head(linkedCard())).toContain('Decision · Work · Studio Done');
    expect(head(linkedCard({}, { stale: true }))).toContain('Decision · Work · Studio Out of date Done');
  });

  it('is Reopen alone, with how it was dealt with and no box, once a person took it off the list', () => {
    // The person's own press needs no reason.
    for (const [status, note, says] of [['done', 'marked_done_in_inbox', 'Done'], ['hidden', 'hidden_by_operator', 'Hidden'],
      ['hidden', 'batch_hidden_in_inbox', 'Hidden']] as const) {
      const closed = markup(linkedCard({ status, resolutionNote: note }));
      expect(actions(closed)).toEqual([]);
      expect(closed).toContain(`<span>Status: ${says}</span>`);
      expect(closed).toContain('Reopen');
      expect(closed).not.toContain('data-linked-reply');
    }
  });

  it('has no Reopen once the agent no longer waits, and says why', () => {
    for (const [note, says] of Object.entries({ answered_in_t3: 'answered in T3', answered_in_dusk: 'answered here',
      t3_request_completed: 'no longer asked in T3', machine_removed: 'its machine was taken out of Connections' })) {
      const closed = markup(linkedCard({ status: 'done', resolutionNote: note }, {}, { closedByThread: { note } }));
      expect(closed).toContain('Status: Done · ' + says);
      expect(closed).not.toContain('Reopen');
      expect(closed).not.toContain('data-linked-reply');
    }
  });

  it('has the keys of every card: E is done with it, P opens its priorities and X opens Hide', async () => {
    const card = linkedCard();
    const sent: string[] = [];
    const talk = read;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return talk(url);
      sent.push((JSON.parse(String(init.body)) as { status: string }).status);
      return json({ ok: true, snapshot: snapshotOf([card]) });
    });
    vi.spyOn(toastModule, 'toast').mockReturnValue('toast-1');
    const page = await open(card);
    const type = async (key: string) => {
      await press(window as unknown as ReturnType<typeof stubWindow>, 'keydown', { key, target: target('none') });
      await settle();
    };
    const opened = () => findAll(page.view(), (el) => el.props.open === true && el.props.onOpenChange instanceof Function).length;
    await type('p');
    expect(opened()).toBe(1);
    await type('x');
    expect(findAll(page.view(), (el) => el.type === HideCardForm)).toHaveLength(1);
    await type('e');
    expect(sent).toEqual(['done']);
  });

  it('changes by its own ID as it is shown, and Undo takes Done and Snooze back', async () => {
    const card = linkedCard();
    const sent: [string, unknown][] = [];
    const after = (status: string) => ({ ...snapshotOf([{ ...card, status, resolutionNote: 'as ' + status, updatedAt: at(20) } as InboxCard]) });
    const talk = read;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return talk(url);
      const body = JSON.parse(String(init.body)) as { status?: string };
      sent.push([decodeURIComponent(url), body]);
      return json({ ok: true, snapshot: after(body.status ?? 'open') });
    });
    const told = vi.spyOn(toastModule, 'toast').mockReturnValue('toast-1');
    const shown = vi.fn();
    const page = await open(card, { onSnapshot: shown });
    const undo = async () => {
      const notice = told.mock.lastCall![1] as unknown as { action: { label: string; onAction(): Promise<void> } };
      expect(notice.action.label).toBe('Undo');
      await notice.action.onAction();
    };
    for (const [status, press] of [
      ['done', () => click(byAttr(page.view(), 'data-action', 'done'))],
      ['snoozed', () => call(byAttr(page.view(), 'label', 'In 1 hour').onSelect)],
    ] as const) {
      sent.length = 0;
      await press();
      await settle();
      expect(shown).toHaveBeenLastCalledWith(after(status));
      expect(sent).toEqual([['/api/cards/card-1/status',
        expect.objectContaining({ status, expectedStatus: 'open', expectedUpdatedAt: card.updatedAt, expectedAskMessageId: 'message-ask' })]]);
      await undo();
      // It names no ask: the agent may have asked again by now, and the card then comes back with that ask.
      expect(sent[1]).toEqual(['/api/cards/batch-restore', { entries: [{ id: card.id, status: 'open', snoozedUntil: null, resolvedAt: null, resolutionNote: null,
        expectedStatus: status, expectedSnoozedUntil: null, expectedResolutionNote: 'as ' + status }] }]);
      expect(shown).toHaveBeenLastCalledWith(after('open'));
    }
  });
});
