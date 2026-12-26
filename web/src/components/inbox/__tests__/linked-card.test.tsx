import { asCut, CUT_MARK, type MachineHealth } from '@dusk/shared';
import { act, useState, type ComponentProps, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatBubble, type ChatBubbleProps } from '@/components/chat/ChatBubble';
import type { ChatMessage } from '@/components/chat/grouping';
import { OutgoingRows, type OutgoingRowsProps } from '@/components/chat/OutgoingRows';
import { CardDrafts } from '@/components/comms/CardDrafts';
import { PromptComposer, type PromptComposerProps } from '@/components/composer/PromptComposer';
import { DecisionPanel } from '@/components/decision/DecisionPanel';
import type { DecisionDraftState } from '@/components/decision/useDecisionDraft';
import { AlertCard } from '@/components/inbox/AlertCard';
import { hasBroughtMessage, listsDecisions } from '@/components/inbox/card-actions';
import { buildCardChat, CardDetail } from '@/components/inbox/CardDetail';
import { clearThreadTimelineCache } from '@/components/inbox/useThreadTimeline';
import { InboxView } from '@/components/InboxView';
import * as toastModule from '@/components/liquid-glass/glass-toast';
import { byAttr, byType, call, click, findAll, json, mount, press, stubWindow, target, unmountAll } from '@/components/onboarding/__tests__/harness';
import { InputMessage } from '@/components/ui/input-message';
import { PHONE_QUERY } from '@/hooks/usePhoneLayout';
import { draft as draftItem } from '@/lib/__tests__/comms-builders';
import { formatLocalTime } from '@/lib/api';
import { groupCommsPeople } from '@/lib/comms';
import { endDraft, heldDrafts, holdDraft, readHolds } from '@/lib/comms-held-drafts';
import { clearAllScopedDrafts, sha256Hex } from '@/lib/draft-store';
import { FluidProvider } from '@/lib/fluid-provider';
import type { Source } from '@/lib/environments-api';
import { T3State } from '@/lib/open-in-t3';
import { arrived, noteShown, outgoing, take } from '@/lib/outgoing';
import { startSending } from '@/lib/sending';
import type { CommsItem, DashboardSnapshot, InboxCard, ThreadMessageItem } from '@/lib/types';
import { t3State } from '@/lib/__tests__/t3-state';

const ASK = 'The shop has two shades of blue.\n\nNEEDS YOU\nNeeds operator: Which blue do you want?\nDefault: the light one';
const at = (minute: number) => `2026-12-01T09:${String(minute).padStart(2, '0')}:00.000Z`;

/** A card of the machine "Studio" as the server sends it: its machine stands on the card and in its source. */
function linkedCard(change: Partial<InboxCard> = {}, source: Partial<Source> = {}, metadata: object = {}): InboxCard {
  const machine = { environmentId: 'studio', environmentName: 'Studio', environmentKind: 'desktop', activeRoute: 'lan', stale: false, linkOut: 'web', ...source };
  // That T3 itself waits for the answer stands in the source alone.
  const { request: _, ...onCard } = machine as Partial<Source>;
  return {
    id: 'card-1', fingerprint: 'fp-1', kind: 'decision', workspace: 'work', priority: 'high', basePriority: 'high', score: 50, status: 'open',
    title: 'Which blue do you want?', summary: 'Which blue do you want?', body: ASK, dueAt: null, askMessageId: 'message-ask',
    items: [{ ask: 'Which blue do you want?', defaultAction: 'the light one', hasDefault: true, reversible: true, deadlinePkt: null }],
    threadId: '@studio/colours', threadTitle: 'Colours of the shop', threadLink: 't3-thread://v2/studio/colours', sender: 'Colours of the shop',
    channel: 'T3 Thread', buriedTurns: 0, askCreatedAt: at(10), updatedAt: at(10), snoozedUntil: null, resolvedAt: null, resolutionNote: null,
    appliedRuleIds: [], ...onCard, ...change, metadata: { environment: { threadId: 'colours', askId: 'message-ask', ...machine }, ...metadata },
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
    expect(words(html)).toContain('Colours of the shop Question · Work · Studio · ');
    expect(actions(html)).toEqual(['done', 'snooze', 'priority', 'hide']);
    expect(markup(linkedCard())).toContain('href="https://app.t3.codes/threads/studio/colours"');
    expect(html.indexOf('Find a blue for the shop.')).toBeLessThan(html.indexOf('I look at the paint samples.'));
    expect(askOf(html)).toHaveLength(1);
    expect(askOf(html)[0]).toContain('The shop has two shades of blue.');

    // Its decisions stand in their list, as on the same card read by this computer's own history reader.
    for (const page of [html, markup({ ...linkedCard(), metadata: {} })]) {
      expect(page).toContain('data-decision-panel');
      expect(askOf(page)[0]).not.toContain('NEEDS YOU');
      expect(page).toContain('Add a note, or answer in your own words');
    }
  });

  it('has a box that names its machine, without what works on this computer alone', () => {
    const workstreams = [{ threadId: '@studio/colours', activeProvider: 'plan-1', activeModel: 'model-1', lane: 'max' }];
    const subscriptions = [{ providerId: 'plan-1', name: 'Plan', status: 'signed_out', models: ['model-1'] }];
    const box = (card: InboxCard) => markup(card, { snapshot: { ...snapshotOf([card]), lanes: true, workstreams, subscriptions } as unknown as DashboardSnapshot })
      .split('data-prompt-composer')[1];
    const here = 'the plan, the lane and the files of this computer';
    const what = (html: string) => (/aria-label="Attach files"/.test(html) && /data-lane-pill/.test(html) && /data-edge-banner="signed_out"/.test(html) ? here
      : /Attach files|data-lane-pill|data-edge-banner/.exec(html)?.[0]);
    const asks = linkedCard({ items: [] });
    expect([/placeholder="([^"]*)"/.exec(box(asks))![1], what(box(asks))]).toEqual(['Reply to Studio', undefined]);
    // Files can go to a thread of this computer, also over a link of its own.
    const own = box(linkedCard({ items: [] }, { thisDevice: true }));
    expect([/placeholder="([^"]*)"/.exec(own)![1], what(own)]).toEqual(['Reply to the agent', 'Attach files']);
    expect(what(box({ ...asks, metadata: {} }))).toBe(here);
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

  it('says in the box of a run that stopped that a reply starts the agent again, unless a limit would stop it too', () => {
    const box = (failure: object = {}, change: Partial<InboxCard> = {}) => {
      const card = linkedCard({ kind: 'failed_run', askMessageId: null, items: [], ...change }, {}, { failure: { reason: REASON, ...failure } });
      return /placeholder="([^"]*)"/.exec(markup(card))?.[1];
    };
    expect([box(), box({ limitEndsAt: at(20) })]).toEqual(Array(2).fill('A reply starts the agent again'));
    expect(box({ limitEndsAt: at(45) })).toBe('Reply to Studio');
    // What its agent asks for comes first, and a question whose run failed is answered as any other.
    expect(box({}, { items: linkedCard().items })).toBe('Add a note, or answer in your own words');
    expect(box({}, { kind: 'decision' })).toBe('Reply to Studio');
  });

  it('sends an approval that T3 waits for to T3, and offers no box for it', () => {
    const asked = { requestId: 'request-1', type: 'approval_request', prompt: 'rm -r old-paint' };
    const card = linkedCard({ kind: 'auth_grant', askMessageId: null, body: 'rm -r old-paint', items: [] }, { request: true }, { t3RuntimeRequest: asked });
    const html = markup(card);
    expect(askOf(html)[0]).toContain('rm -r old-paint');
    expect(html.slice(html.indexOf('data-answer-in-t3'))).toMatch(/Answer this one in T3\..*href="https:\/\/app\.t3\.codes\/threads\/studio\/colours".*Open in T3/s);
    expect(html).not.toContain('<textarea');
    expect(html).not.toMatch(/data-linked-reply|data-prompt-composer|data-runtime-request|data-run-failed/);
    expect(actions(html)).toEqual(['done', 'snooze', 'priority', 'hide']);
    // Where nothing opens the thread, it says on which computer the answer is waited for.
    stubWindow({ location: { search: '', hostname: '127.0.0.1' } });
    const nowhere = markup(card, {}, t3State({ machines: {} }));
    expect(words(nowhere.slice(nowhere.indexOf('data-answer-in-t3')))).toContain('Answer this one in T3 on Studio.');
    expect(nowhere).not.toContain('Open in T3');
  });

  it('leaves a draft that does not wait in Comms in the words of its agent, with the box to answer it', () => {
    const body = 'The answer is ready.\n\n**Draft for Dana Reyes, email**\nThursday works.\n\nNEEDS YOU\nNeeds operator: Send it to Dana Reyes.\nDefault: wait';
    const draft = { draftBody: 'Thursday works.', draftContact: 'Dana Reyes', draftChannel: 'email' };
    const html = markup(linkedCard({ kind: 'outbound_draft', body }, {}, draft));
    expect(askOf(html)[0]).toContain('Draft for Dana Reyes, email Thursday works.');
    expect(html).not.toMatch(/data-draft-editor|data-draft-confirm|data-decision-panel/);
    expect(html).toContain('placeholder="Reply to Studio"');
    // On this computer it has its own bubble and a bar to send it.
    const own = markup({ ...linkedCard({ kind: 'outbound_draft', body }), metadata: draft });
    expect(own).toMatch(/data-draft-editor.*data-draft-confirm/s);
    for (const page of [html, own]) {
      expect(askOf(page)[0]).toMatch(/The answer is ready\. .*Send it to Dana Reyes\./);
      expect(askOf(page)[0]).not.toMatch(/NEEDS YOU|Needs operator:|Default:|wait/);
    }
    expect(askOf(own)[0]).not.toContain('Draft for Dana Reyes, email Thursday works.');
  });

  it('keeps every request as an item beside the draft, including one absent from the decision list', () => {
    const body = 'Here is the note.\n\n**Draft for Sam, email**\nThursday works.\n\n**NEEDS YOU**\n**Needs operator:** Check the address.\nDefault: leave it\nNeeds operator: Pick a day.\nDefault: Friday\n\nI checked the figures.';
    const html = markup({ ...linkedCard({ kind: 'outbound_draft', body }), metadata: { draftBody: 'Thursday works.' } });
    const ask = askOf(html)[0];
    expect(ask).toMatch(/Here is the note\. .*Check the address\. .*Pick a day\. .*I checked the figures\./);
    expect(ask).not.toMatch(/NEEDS YOU|Needs operator|Default|Friday|leave it/);
    expect(html).toMatch(/<li\b[^>]*>[^<]*Check the address\./);
  });

  it('shows the closing lines of its agent whenever its list does not say all of them', () => {
    const says = (html: string) => askOf(html)[0].split('data-chat-variant')[0].includes('Needs operator: Which blue do you want?');
    const [blue] = linkedCard().items;
    for (const card of [linkedCard(), { ...linkedCard(), metadata: {} }]) {
      expect(says(markup(card))).toBe(false);
      expect(says(markup({ ...card, status: 'done' }))).toBe(true);
      expect(says(markup({ ...card, items: [{ ...blue, defaultAction: 'the dark one' }] }))).toBe(true);
    }
  });

  describe('that asks for a draft', () => {
    const first = draftItem({ id: 'dana-draft', contact: 'Dana Reyes', threadId: '@studio/colours', text: 'Hi Dana, the shop is ready.' });
    const second = { ...first, id: 'dana-second', fullText: 'Hi Dana, want to see the shop?' };
    const drafted = (...drafts: CommsItem[]) => linkedCard({ kind: 'outbound_draft', askMessageId: 'message-draft', body: ['I wrote to Dana.',
      ...drafts.map((one) => `**Draft for Dana Reyes, WhatsApp**\n\n${one.fullText}`), 'NEEDS YOU\nNeeds operator: Shall I send it?'].join('\n\n'),
    }, {}, { draftId: drafts[0].id, draftBody: drafts[0].fullText, ...(drafts.length > 1 ? { draftIds: drafts.map(({ id }) => id) } : {}) });
    const page = (card: InboxCard, comms: CommsItem[], t3?: ReturnType<typeof t3State>) =>
      markup(card, { snapshot: { ...snapshotOf([card]), comms, people: groupCommsPeople(comms) } }, t3);
    const fields = (html: string) => [...html.matchAll(/<textarea[^>]*data-draft-editor[^>]*>([^<]*)</g)].map((match) => match[1]);

    it('shows a reading brought message in DecisionPanel without duplicating the draft editor or bar', () => {
      const readDraft = draftItem({ id: 'draft_read_dana', contact: 'Dana Reyes', threadId: '@studio/colours', text: 'Hi Dana, the shop is ready.' });
      const card = {
        ...drafted(readDraft),
        askReading: { id: 'reading-1', title: 'Send message to Dana', needsYou: true, by: 'Studio', at: at(10) },
        items: [{
          ask: 'Send message to Dana.',
          defaultAction: '',
          hasDefault: false,
          reversible: true,
          deadlinePkt: null,
          reading: {
            kind: 'do' as const,
            number: null,
            oneOfSeveral: false,
            about: '',
            quote: 'Send message to Dana.',
            open: false,
            answers: [{ label: 'I sent it', says: 'I sent Dana your text.', effect: 'none' as const, confirm: false, sent: true as const }],
            default: null,
            brings: [{
              what: 'message' as const,
              to: 'Dana Reyes',
              via: 'WhatsApp',
              text: readDraft.fullText,
              messageId: 'message-draft',
              writtenAt: at(10),
              draftId: readDraft.id,
              commsId: null,
            }],
            missing: null,
            priority: 'normal' as const,
          },
        }],
      };
      expect(hasBroughtMessage(card)).toBe(true);
      expect(listsDecisions(card)).toBe(true);
      const html = page(card, [readDraft]);
      expect(html).toContain('data-decision-panel');
      expect(html).not.toMatch(/data-draft-editor|data-draft-confirm/);
      // The ask bubble strips the formatted draft block because DecisionPanel already shows it.
      expect(askOf(html)[0]).not.toContain('Draft for Dana Reyes');

      // When a multi-draft outbound_draft card brings only the first draft in its reading, the second still renders its confirm box.
      const secondDraft = draftItem({ id: 'draft_omar_other', contact: 'Omar Lindt', threadId: '@studio/colours', text: 'Hi Omar, shipping is booked.' });
      const multiCard = {
        ...card,
        metadata: { ...card.metadata, draftId: readDraft.id, draftIds: [readDraft.id, secondDraft.id] },
      };
      const multiHtml = page(multiCard, [readDraft, secondDraft]);
      expect(multiHtml).toContain('data-decision-panel');
      expect(multiHtml).toContain('Hi Omar, shipping is booked.');
      expect(fields(multiHtml)).toEqual(['Hi Omar, shipping is booked.']);

      // On a read-only paired machine where DecisionPanel is hidden by AnswerElsewhere, the draft still renders in CardDrafts.
      const readOnlyCard = {
        ...card,
        metadata: {
          ...card.metadata,
          environment: { ...(card.metadata.environment as Record<string, unknown>), readOnly: true },
        },
      };
      const readOnlyHtml = page(readOnlyCard, [readDraft]);
      expect(readOnlyHtml).not.toContain('data-decision-panel');
      expect(fields(readOnlyHtml)).toEqual(['Hi Dana, the shop is ready.']);

      // An unformatted outbound_draft card (no draftId/draftBody) with a plan reading renders DecisionPanel even when missing text or asking a choice.
      const unformattedCard = {
        ...card,
        metadata: { environment: card.metadata.environment },
        items: [{
          ...card.items[0]!,
          reading: {
            ...card.items[0]!.reading!,
            brings: [],
            missing: { what: 'message' as const, to: 'Dana Reyes', says: 'Give me the exact text for Dana Reyes, ready to copy.' },
          },
        }],
      };
      expect(listsDecisions(unformattedCard)).toBe(true);
      const unformattedHtml = page(unformattedCard, []);
      expect(unformattedHtml).toContain('data-decision-panel');
      expect(unformattedHtml).not.toMatch(/data-draft-editor|data-draft-confirm/);
    });

    it('has what Comms has for it, beside the box for an answer', () => {
      const card = drafted(first);
      const html = page(card, [first]);
      expect(fields(html)).toEqual([first.fullText]);
      for (const part of ['For Dana Reyes · WhatsApp', 'data-copy-draft', 'data-ask-changes', 'data-confirm-slider',
        'placeholder="Ask the agent to revise the draft"']) expect(html).toContain(part);
      expect(askOf(html)[0]).toContain('I wrote to Dana. Shall I send it?');
      expect(askOf(html)[0]).not.toMatch(/NEEDS YOU|Needs operator:/);
      // Confirmed in another window, the draft of another card, or a card that is dealt with. The agent's words stay.
      for (const [shown, comms] of [[card, [{ ...first, state: 'approved' }]], [card, [{ ...first, id: 'other-draft' }]], [{ ...card, status: 'done' }, [first]]]) {
        const without = page(shown as InboxCard, comms as CommsItem[]);
        expect(without).not.toContain('data-draft-composer');
        expect(askOf(without)[0]).toContain(first.fullText);
      }
    });

    it('has every draft of its message, as they were written, until each is dealt with, as the card of this computer has them', () => {
      const card = drafted(first, second);
      for (const shown of [card, { ...card, metadata: { ...card.metadata, environment: undefined } }]) {
        const both = page(shown, [second, first]);
        expect(fields(both)).toEqual([first.fullText, second.fullText]);
        expect(both.match(/data-confirm-slider/g)).toHaveLength(2);
        expect(both).toContain('aria-label="Draft 2 of 2"');
        // The question stands above them once, without their words.
        expect(both.split(first.fullText)).toHaveLength(2);
        expect(askOf(both)[0]).toContain('I wrote to Dana.');
        const last = page(shown, [second, { ...first, state: 'approved' }]);
        expect(fields(last)).toEqual([second.fullText]);
        expect(last).not.toContain('aria-label="Draft 1 of');
      }
    });

    it('only shows what is known of a draft that is cut off, and leads to the rest, as the card of this computer does', () => {
      const cut = { ...first, threadLink: 't3-thread://v2/studio/colours', fullText: asCut(first.fullText) };
      const card = drafted(cut);
      for (const shown of [card, { ...card, metadata: { ...card.metadata, environment: undefined } }]) {
        const html = page(shown, [cut]);
        const draft = html.slice(html.indexOf('data-draft-cut'));
        expect(draft).toMatch(/Draft, cut off.*Open the thread in T3 to read and copy all of it\./s);
        expect(draft).toMatch(new RegExp(`<p[^>]*>${first.fullText}</p>`));
        expect(draft).toMatch(/href="https:\/\/app\.t3\.codes\/threads\/studio\/colours"[^>]*>.*Open thread/s);
        expect(html).not.toContain(CUT_MARK);
        expect(html).not.toMatch(/data-draft-editor|data-copy-draft|data-ask-changes|data-confirm-slider|data-draft-confirm/);
        expect(html).toContain('<textarea');
      }
      // Beside a whole one, which can be sent.
      const both = page(drafted(cut, second), [cut, second]);
      expect([fields(both), both.match(/data-draft-cut/g), both.match(/data-confirm-slider/g)]).toMatchObject([[second.fullText], { length: 1 }, { length: 1 }]);
      // None of its words are known: it is still there.
      expect(page(drafted({ ...cut, fullText: CUT_MARK }), [{ ...cut, fullText: CUT_MARK }])).toContain('Draft, cut off');
      // Where nothing opens the thread, it says on which computer the rest is.
      stubWindow({ location: { search: '', hostname: '127.0.0.1' } });
      const nowhere = page(card, [cut], t3State({ machines: {} }));
      expect(words(nowhere.slice(nowhere.indexOf('data-draft-cut')))).toContain('It is in T3 on Studio.');
      expect(nowhere).not.toContain('Open thread');
    });

    it('leaves a draft that was copied here to Comms, which asks whether it was sent once the card closed', async () => {
      const card = drafted(first);
      const { view } = await open(card, { snapshot: { ...snapshotOf([card]), comms: [first], people: groupCommsPeople([first]) } });
      const drafts = findAll(view(), (el) => el.type === CardDrafts)[0].props as unknown as ComponentProps<typeof CardDrafts>;
      await mount(() => CardDrafts(drafts));
      expect(heldDrafts(readHolds())).toEqual([]);
      holdDraft(first.id, { mayBeOut: true });
      expect(heldDrafts(readHolds())).toMatchObject([{ item: first, person: { name: 'Dana Reyes' } }]);
      endDraft(first.id);
    });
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
    await passes(2_500);
    // One line for the machine and for the conversation, with nothing to press: the page reads on by itself.
    expect(words(page.markup())).toContain('Studio cannot be reached right now. An answer waits here and goes out by itself once it is back.');
    expect(page.markup()).not.toContain('data-thread-state="error"');
    expect(askOf(page.markup())[0]).toContain('Which blue do you want?');
    // It takes an answer all the same, which goes out once Studio is back.
    expect(page.markup()).toContain('data-prompt-composer');
    expect(actions(page.markup())).toEqual(['done', 'snooze', 'priority', 'hide']);

    const show = (card: InboxCard) => soon(page.show(card));
    read = () => json({ ok: true, threadId: '@studio/colours', messages: TALK, activeRun: null });
    await show(linkedCard());
    expect(page.markup()).toContain('I look at the paint samples.');
    expect(page.markup()).not.toMatch(/data-machine-away|data-thread-state="error"/);

    // Away again, with nothing else going on: what was read stays, and the line above it says why there is no more.
    read = cannotRead;
    await show(away);
    await passes(3_000);
    expect(words(page.markup())).toContain('Studio cannot be reached right now. An answer waits here');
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

  it('says where replies are allowed when its machine can only be read', () => {
    const html = markup(linkedCard({}, { readOnly: true }));
    expect(html).toMatch(/data-read-only="true"[^>]*>Studio can be read, but not answered from here\. <a[^>]*href="\?view=settings&amp;tab=connections">Allow replies in Machines<\/a>/);
    expect(html).not.toContain('<textarea');
    expect(askOf(html)[0]).toContain('The shop has two shades of blue.');
  });

  it('says since when its machine is out of reach only once it has been away for a full minute', () => {
    const wide = window.matchMedia;
    const t3 = t3State();
    const notice = (change: Partial<MachineHealth>, source: Partial<Source> = {}, card: Partial<InboxCard> = {}) => {
      const machines = t3.machines.map((machine) => (machine.id === 'studio' ? { ...machine, ...change } : machine));
      const [head, page] = markup(linkedCard(card, { stale: true, ...source }), { onBack() {} }, { ...t3, machines }).split('</header>');
      expect(words(head)).toContain(card.kind ? 'Work · Studio' : 'Question · Work · Studio');
      return page.includes('data-machine-away') ? words(page.split('data-machine-away="true"')[1].split('</p>')[0]).replace(/^[^>]*>/, '').trim() : null;
    };
    for (const phone of [false, true]) {
      window.matchMedia = ((query: string) => ({ ...wide(query), matches: phone && query === PHONE_QUERY })) as typeof window.matchMedia;
      // Under a full minute (silent: false), no out-of-reach line appears on the card.
      expect(notice({ silent: false, lastSuccessAt: at(12) })).toBeNull();
      expect(notice({ silent: true, lastSuccessAt: at(12) })).toMatch(/^Studio has been out of reach since \d\d:12\. An answer waits here and goes out by itself once it is back\.$/);
      expect(notice({ silent: true })).toBe('Studio cannot be reached right now. An answer waits here and goes out by itself once it is back.');
      // Turned off in Machines still shows at once.
      expect(notice({ state: 'off', silent: false })).toBe('Studio is turned off in Machines.');
      // That a draft was sent is said to its T3 at once, or not at all.
      expect(notice({ silent: true }, {}, { kind: 'outbound_draft' })).toBe('Studio cannot be reached right now. Confirm a sent draft once it is back. What you write to the agent waits here and goes out by itself then.');
      // No answer is taken here for a machine that may only be read, and none can go out before the person signs in again.
      expect(notice({ silent: true }, { readOnly: true })).toBe('Studio cannot be reached right now.');
      const again = 'Studio has to be connected again before it takes an answer. Connect it again';
      expect(notice({ state: 'refused', silent: true })).toBe(again);
      expect(notice({ state: 'refused', silent: false, thisDevice: false })).toBe(again);
      // T3 on this computer, whose threads show all the same, lets the app in again by itself for a while.
      const history = { state: 'history', refused: true, thisDevice: true } as const;
      expect([notice({ ...history, silent: true }), notice({ ...history, silent: false })]).toEqual([again, null]);
      // Nothing is asked on a closed card, so nobody has to know.
      expect(markup(linkedCard({ status: 'done' }, { stale: true }), { onBack() {} })).not.toContain('data-machine-away');
    }
  });

  it('names the machine on a phone too, and labels the top Close button with whether an agent is told', () => {
    const wide = window.matchMedia;
    window.matchMedia = ((query: string) => ({ ...wide(query), matches: query === PHONE_QUERY })) as typeof window.matchMedia;
    expect(words(markup(linkedCard(), { onBack() {} }).split('</header>')[0])).toContain('Question · Work · Studio Close');
    window.matchMedia = wide;
    expect(markup(linkedCard())).toContain('title="Close this card. The agent is not told."');
    expect(markup(linkedCard({ kind: 'linked_item', threadId: null, metadata: {} }))).toContain('title="Close this card."');
  });

  it('keeps closed-card and tooLong thread errors visible during the first minute while suppressing transient open-card errors', async () => {
    vi.useFakeTimers();
    const passes = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const t3 = t3State();
    const brief = { ...t3, machines: t3.machines.map((m) => (m.id === 'studio' ? { ...m, silent: false } : m)) };
    const roots: ReturnType<typeof createRoot>[] = [];
    const mountWithT3 = async (card: InboxCard) => {
      let inner: ReactNode;
      function Probe() {
        inner = CardDetail(props(card));
        return null;
      }
      const root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
      roots.push(root);
      await act(async () => root.render(<T3State.Provider value={brief}><Probe /></T3State.Provider>));
      await passes(10);
      return {
        inner: () => inner,
        markup: () => renderToStaticMarkup(<T3State.Provider value={brief}><FluidProvider>{inner}</FluidProvider></T3State.Provider>),
        unmount: async () => { await act(async () => root.unmount()); },
      };
    };

    try {
      // Open card under 60s with transient 503 stays quiet (neither MachineAway nor thread error).
      read = cannotRead;
      const openBrief = await mountWithT3(linkedCard({}, { stale: true }));
      await passes(3_000);
      expect(openBrief.markup()).not.toContain('data-machine-away');
      expect(openBrief.markup()).not.toContain('data-thread-state="error"');
      await openBrief.unmount();
      clearThreadTimelineCache();

      // Closed card under 60s with 503 still shows its thread error + Retry.
      read = cannotRead;
      const closedBrief = await mountWithT3(linkedCard({ status: 'done' }, { stale: true }));
      await passes(3_000);
      expect(closedBrief.markup()).not.toContain('data-machine-away');
      expect(closedBrief.markup()).toContain('data-thread-state="error"');
      await closedBrief.unmount();
      clearThreadTimelineCache();

      // Open card under 60s with tooLong (413 on earlier page) still shows the tooLong notice.
      const fullPage = Array.from({ length: 16 }, (_, i) => said(`m-${i}`, i + 1, `Line ${i}`));
      read = (url) => (url.includes('before=') ? json({ error: 'Too long' }, 413) : json({ ok: true, threadId: '@studio/colours', messages: fullPage, activeRun: null, more: true }));
      const tooLongPage = await mountWithT3(linkedCard({}, { stale: true }));
      await click(byAttr(tooLongPage.inner(), 'data-load-earlier'));
      await passes(10);
      expect(tooLongPage.markup()).toContain('This conversation is too long to show from its beginning.');
      await tooLongPage.unmount();
    } finally {
      for (const root of roots) await act(async () => root.unmount());
    }
  });

  it('is Reopen alone, with how it was dealt with, once a person took it off the list', () => {
    // The person's own press needs no reason.
    for (const [status, note, says] of [['done', 'marked_done_in_inbox', 'Done'], ['hidden', 'hidden_by_operator', 'Hidden'],
      ['hidden', 'batch_hidden_in_inbox', 'Hidden']] as const) {
      const closed = markup(linkedCard({ status, resolutionNote: note }));
      expect(actions(closed)).toEqual([]);
      expect(closed).toContain(`<span>Status: ${says}</span>`);
      expect(closed).toMatch(/>Reopen</);
      expect(closed).toMatch(/<textarea[^>]*placeholder="Reopen this card to reply"[^>]*disabled=""/);
      // Nothing else on the page says what was asked, and no list of decisions does.
      expect(askOf(closed)[0]).toContain('Needs operator: Which blue do you want?');
    }
  });

  it('has no Reopen once the agent no longer waits, and says why', () => {
    for (const [note, says] of Object.entries({ answered_in_t3: 'Done · answered in T3', answered_in_dusk: 'Done · answered here',
      superseded_in_t3: 'Closed · the agent went on', behind_another_ask: 'Closed · the thread waits for something else first',
      machine_removed: 'Closed · its machine was taken out of Machines' })) {
      const closed = markup(linkedCard({ status: 'done', resolutionNote: note }, {}, { closedByThread: { note } }));
      expect(closed).toContain('Status: ' + says);
      expect(closed).not.toContain('Reopen');
      expect(closed).toMatch(/<textarea[^>]*placeholder="This card is closed"[^>]*disabled=""/);
    }
  });

  it('is not "Done" when another card took its place', () => {
    for (const [note, says] of Object.entries({ superseded_duplicate: 'another card has the same', asked_again_later: 'the agent asked again, on a newer card' })) {
      expect(markup(linkedCard({ status: 'done', resolutionNote: note }))).toContain('Status: Closed · ' + says);
    }
  });

  it('has the keys of every card: E is done with it, P opens its priorities and X hides it', async () => {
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
    await type('e');
    expect(sent).toEqual(['hidden', 'done']);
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

describe('an answer to the card of a paired machine', () => {
  const plain = (change: Partial<InboxCard> = {}, source: Partial<Source> = {}) => linkedCard({ items: [], ...change }, source);
  /** What the page asked the server to do, and what the server makes of each. */
  let sent: { to: string; body: Record<string, unknown> }[];
  let answer: () => Response | Promise<Response>;
  /** The card as the server has it. */
  let now: InboxCard;
  let stop = () => {};
  const shown = vi.fn<(snapshot: DashboardSnapshot) => void>();
  const taken = (card: InboxCard) => json({ ok: true, messageId: 't3-answer', askSuperseded: false, snapshot: snapshotOf([card]) });
  const refused = (error: string, repeat: boolean) => json({ error, repeat, mayHaveArrived: false }, repeat ? 503 : 409);
  const AWAY = 'Studio cannot be reached right now.';

  beforeEach(() => {
    const kept = new Map<string, string>();
    const storage = {
      get length() { return kept.size; }, key: (i: number) => [...kept.keys()][i] ?? null, getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, text: string) => void kept.set(key, text), removeItem: (key: string) => void kept.delete(key),
    };
    stubWindow({ setInterval, clearInterval, localStorage: storage, sessionStorage: storage });
    sent = [];
    const talk = read;
    read = (url) => (url === '/api/snapshot' ? json(snapshotOf([now])) : talk(url));
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const to = decodeURIComponent(url);
      if (init?.method !== 'POST') return read(to);
      sent.push({ to, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      return answer();
    });
  });
  afterEach(async () => {
    stop();
    await unmountAll();
    for (const { id } of outgoing()) take(id);
    noteShown(new Set(arrived().map(({ messageId }) => messageId)));
    clearAllScopedDrafts();
    shown.mockClear();
  });

  type Page = Awaited<ReturnType<typeof open>>;
  /** Opens the card on a page that sends. */
  const openPage = async (card: InboxCard, comms: CommsItem[] = []) => {
    now = card;
    stop = startSending(shown);
    return open(card, { snapshot: { ...snapshotOf([card]), comms } });
  };
  const box = (page: Page) => byType(page.view(), PromptComposer) as unknown as PromptComposerProps;
  const write = (page: Page, text: string) => act(async () => box(page).reply.setNote(text));
  const press = async (page: Page) => {
    await act(async () => void box(page).reply.submit());
    await settle();
  };
  /** Presses Edit at the first message on its way. */
  const edit = (page: Page) => act(async () => (byType(page.view(), OutgoingRows) as unknown as OutgoingRowsProps).onEdit!(outgoing()[0].id));
  /** The messages on their way under the conversation, each with what became of it and what can be done. */
  const rows = (page: Page) => page.markup().split('data-outgoing-rows')[1].split('data-optimistic-id').slice(1)
    .map((row) => words(`<${row}`).replace(/ \d\d:\d\d /, ' ').replace(/(Sending|Sent|Remove) .*/, '$1').trim());

  it('goes out for the ask the card shows, and stands under the conversation until that has it', async () => {
    const told = vi.spyOn(toastModule.toast, 'success').mockReturnValue('toast-1');
    let arrives!: (response: Response) => void;
    answer = () => new Promise((done) => { arrives = done; });
    const page = await openPage(plain());
    await write(page, ' The dark one. ');
    await press(page);
    expect(sent).toEqual([{ to: '/api/cards/card-1/reply', body: expect.objectContaining({
      message: 'The dark one.', expectedAskMessageId: 'message-ask', expectedTextHash: sha256Hex(ASK), markDone: true, clientRequestId: expect.any(String),
    }) }]);
    expect([rows(page), box(page).reply.note]).toEqual([['The dark one. Sending'], '']);

    // T3 has it, so the page looks for it in the conversation at once.
    read = () => json({ ok: true, messages: [...TALK, said('t3-answer', 12, 'The dark one.', 'user')], activeRun: null });
    const closed = plain({ status: 'done' });
    await act(async () => arrives(taken(closed)));
    await settle();
    expect([rows(page), page.markup().split('The dark one.').length]).toEqual([[], 2]);
    expect(shown).toHaveBeenCalledWith(snapshotOf([closed]));
    // The card closes and the next one opens, so the notice is what the person sees.
    expect(told.mock.calls).toEqual([['Reply sent to Studio', { data: { cardId: 'card-1', cardTitle: 'Which blue do you want?' } }]]);
  });

  it('shows below an ask what belongs to it, then what stands beside it in the message, and the default at the buttons', () => {
    const ask = { ask: 'Which day?', context: 'For the party.', beside: 'The tests are green.', defaultAction: 'Monday', hasDefault: true, reversible: true, deadlinePkt: null };
    expect(markup(linkedCard({ items: [ask] })).replace(/<[^>]+>/g, ' ')).toMatch(/Which day\?.*For the party\..*The tests are green\..*Monday.*Approve default/s);
  });

  it('is chosen in its list of decisions, and stands as given while it is on its way', async () => {
    const told = vi.spyOn(toastModule.toast, 'success').mockReturnValue('toast-1');
    let arrives!: (response: Response) => void;
    answer = () => new Promise((done) => { arrives = done; });
    const item = (ask: string, defaultAction: string) => ({ ask, defaultAction, hasDefault: true, reversible: true, deadlinePkt: null });
    const card = linkedCard({ items: [item('Which blue do you want?', 'the light one'), item('Which day?', 'Monday')] });
    const page = await openPage(card);
    const list = () => byType(page.view(), DecisionPanel).state as DecisionDraftState;
    await act(async () => list().setChoice(0, 'default'));
    await press(page);
    expect(sent).toEqual([{ to: '/api/cards/card-1/decide', body: expect.objectContaining({
      expectedAskMessageId: 'message-ask', expectedTextHash: sha256Hex(ASK), decisions: [expect.objectContaining({ index: 0, choice: 'default', expectedDefaultAction: 'the light one' })],
    }) }]);
    expect(list().rows.map(({ answered }) => answered?.onItsWay)).toEqual([true, undefined]);
    expect(page.markup()).toContain('On its way');
    // What is left can be answered meanwhile.
    expect(list().pending.map(({ index }) => index)).toEqual([1]);
    const answeredDecisions = { askMessageId: 'message-ask', items: { 0: { choice: 'default', text: '', answeredAt: at(12) } }, revisions: { 0: at(12) } };
    const half = linkedCard({ items: card.items }, {}, { answeredDecisions });
    await act(async () => arrives(taken(half)));
    await settle();
    await page.show(half);
    expect(list().rows.map(({ answered }) => answered?.onItsWay)).toEqual([undefined, undefined]);
    expect(told.mock.calls).toEqual([['Answer sent to Studio', expect.objectContaining({ description: '1 question is still open on this card.' })]]);
  });

  it('says that it waits, and leaves its question open, while a message before it was not sent', async () => {
    for (const kind of ['error', 'warning'] as const) vi.spyOn(toastModule.toast, kind).mockReturnValue('toast-1');
    answer = () => refused('T3 has no such thread.', false);
    const page = await openPage(linkedCard());
    await write(page, 'Which wall?');
    await press(page);
    const { onSendSelections } = byType(page.view(), DecisionPanel) as unknown as ComponentProps<typeof DecisionPanel>;
    await act(async () => expect(await onSendSelections([{ index: 0, choice: 'default' }])).toBe('Waiting'));
    expect((byType(page.view(), DecisionPanel).state as DecisionDraftState).pending).toHaveLength(1);
    expect(rows(page)[1]).toContain('Waiting It waits for the one above.');
  });

  it('lets nobody confirm a draft of its card until the agent has it, because that can close the card', async () => {
    vi.spyOn(toastModule.toast, 'success').mockReturnValue('toast-1');
    let arrives!: (response: Response) => void;
    answer = () => new Promise((done) => { arrives = done; });
    const draft = draftItem({ id: 'dana-draft', contact: 'Dana Reyes', threadId: '@studio/colours', text: 'Hi Dana, the shop is ready.' });
    const card = linkedCard({ kind: 'outbound_draft' }, {}, { draftId: draft.id, draftBody: draft.fullText });
    const page = await openPage(card, [draft]);
    /** Whether the slider is off, and whether the draft says why. */
    const held = () => {
      const [, composer] = page.markup().split('data-draft-composer');
      return [/data-confirm-slider[^>]*><[^>]* data-disabled/.test(composer), composer.includes('Your reply is on its way.')];
    };
    expect(held()).toEqual([false, false]);
    await write(page, 'Say Friday.');
    await press(page);
    expect(held()).toEqual([true, true]);
    await act(async () => arrives(taken(card)));
    await settle();
    expect(held()).toEqual([false, false]);
  });

  it('waits while its machine is away, and can be changed until it goes', async () => {
    answer = () => refused(AWAY, true);
    const page = await openPage(plain({}, { stale: true }));
    await write(page, 'The dark one.');
    await press(page);
    expect(rows(page)).toEqual([`The dark one. Waiting ${AWAY} It goes out by itself. Edit Remove`]);
    await write(page, 'By Friday.');
    await edit(page);
    expect([rows(page), box(page).reply.note]).toEqual([[], 'The dark one.\n\nBy Friday.']);
    answer = () => taken(plain({ status: 'done' }));
    await press(page);
    expect(sent.map(({ body }) => body.message)).toEqual(['The dark one.', 'The dark one.\n\nBy Friday.']);
    expect(sent[1].body.clientRequestId).not.toBe(sent[0].body.clientRequestId);
  });

  it('comes back into the box where the card has one, and can be copied elsewhere', async () => {
    answer = () => refused(AWAY, true);
    const page = await openPage(plain());
    await write(page, 'The dark one.');
    await press(page);
    const says = `The dark one. Waiting ${AWAY} It goes out by itself.`;
    for (const card of [plain({}, { request: true }), plain({ status: 'done' })]) {
      await page.show(card);
      expect(rows(page)).toEqual([`${says} Copy Remove`]);
    }
    // The box of a machine that may only be read is there as long as it holds words.
    await page.show(plain({}, { readOnly: true }));
    expect([rows(page), page.markup().includes('data-prompt-composer')]).toEqual([[`${says} Edit Remove`], false]);
    await edit(page);
    expect([rows(page), box(page).reply.note]).toEqual([[], 'The dark one.']);
  });

  it.each<[string, (about: string) => InboxCard]>([
    ['', (about) => plain({ body: `${about}\n\nWhich blue do you want?` })],
    [' in the middle, which its card leaves out', (about) => plain({}, { textHash: sha256Hex(about) })],
  ])('is kept when the server says that the question changed%s, and goes out for what is read then', async (_, asks) => {
    vi.spyOn(toastModule.toast, 'error').mockReturnValue('toast-1');
    const [before, after] = [asks('It is for the shop.'), asks('It is for the other shop.')];
    const says = 'The agent changed what it asks. Read it again, then answer.';
    answer = () => { now = after; return refused(says, false); };
    const page = await openPage(before);
    await write(page, 'The dark one.');
    await press(page);
    expect(shown).toHaveBeenCalledWith(snapshotOf([after]));
    await page.show(after);
    expect(rows(page)).toEqual([`The dark one. Not sent ${says} Edit Remove`]);
    await edit(page);
    expect(words(page.markup())).toContain('The ask changed. Check your text before you send it.');
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 60_000);
    answer = () => taken(plain({ status: 'done' }));
    await press(page);
    expect(sent.map(({ body }) => [body.message, body.expectedTextHash])).toEqual([before, after].map((card) =>
      ['The dark one.', (card.metadata.environment as Source).textHash ?? sha256Hex(card.body)]));
  });

  it('stays in reach when its machine takes no more answers from here', async () => {
    const page = await openPage(plain());
    await write(page, 'The dark');
    await page.show(plain({}, { readOnly: true }));
    expect(box(page).reply.note).toBe('The dark');
    // Nothing goes out from here, also not later.
    await page.show(plain({}, { readOnly: true, stale: true }));
    expect(words(page.markup())).toContain('Studio cannot be reached right now.');
    expect(words(page.markup())).not.toContain('An answer waits here');
    await page.show(plain({}, { readOnly: true }));
    await write(page, '');
    expect(page.markup()).toContain('Studio can be read, but not answered from here.');
    expect(page.markup()).not.toContain('data-prompt-composer');
  });

  it('can be long, and takes no file to another computer', async () => {
    const told = vi.spyOn(toastModule.toast, 'info').mockReturnValue('toast-1');
    const page = await openPage(plain());
    await write(page, 'x'.repeat(60_001));
    expect(words(page.markup())).toContain(`${(60_001).toLocaleString()} / ${(60_000).toLocaleString()} characters (too long to send)`);
    await write(page, 'x'.repeat(60_000));
    expect(page.markup()).not.toContain('too long to send');

    const { render } = PromptComposer as unknown as { render(props: PromptComposerProps, ref: null): ReactNode };
    const composer = await mount(() => render(box(page), null));
    const files = [new File(['blue'], 'blue.png', { type: 'image/png' })];
    const paste = (byType(composer.view(), InputMessage).textareaProps as { onPaste(event: unknown): void }).onPaste;
    const stopped = vi.fn();
    await call(paste, { clipboardData: { files, getData: () => '' }, preventDefault: stopped });
    const field = byAttr(composer.view(), 'data-prompt-composer');
    await call(field.onDragOver, { dataTransfer: { types: ['Files'] }, preventDefault: stopped });
    await call(field.onDrop, { dataTransfer: { files }, preventDefault: stopped });
    expect([told.mock.calls, stopped.mock.calls.length]).toEqual([Array(2).fill(
      ['Files stay on this computer', expect.objectContaining({ description: 'Send your answer to Studio without them.' })]), 3]);
    expect(box(page).reply.files).toEqual([]);
  });
});
