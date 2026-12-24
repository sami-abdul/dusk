import { act, type ComponentProps, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRAND, type T3Health } from '@dusk/shared';
import { questionsMark, readQuestions, type CardQuestion } from '@dusk/shared/t3-asks';
import { CardDetail } from '@/components/inbox/CardDetail';
import type { QuestionFormProps } from '@/components/inbox/QuestionForm';
import { T3Question } from '@/components/inbox/T3Question';
import { clearThreadTimelineCache } from '@/components/inbox/useThreadTimeline';
import * as toastModule from '@/components/liquid-glass/glass-toast';
import { json, mount, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import { PHONE_QUERY } from '@/hooks/usePhoneLayout';
import type { Source } from '@/lib/environments-api';
import { FluidProvider } from '@/lib/fluid-provider';
import { T3State } from '@/lib/open-in-t3';
import type { DashboardSnapshot, InboxCard, ThreadMessageItem } from '@/lib/types';
import { t3State } from '@/lib/__tests__/t3-state';

const at = (minute: number) => `2026-12-01T09:${String(minute).padStart(2, '0')}:00.000Z`;
const questions = readQuestions([
  { id: 'colour', header: 'Colour', question: 'Which blue for the shop?', options: [{ label: 'Light', description: 'Like the sky' }, { label: 'Dark', description: '' }] },
  { id: 'words', question: 'What should the sign say?', options: [] },
])!;
const ASKED: CardQuestion = { requestId: 'request-1', mark: questionsMark('request-1', questions), questions };
const CHOSEN = { colour: { picks: [1], own: null }, words: { picks: [], own: 'Open' } };

/** The card of a question as the server sends it: read over the link to "Studio", or by this computer's own history reader. */
function askCard(where: 'link' | 'reader', change: Partial<InboxCard> = {}, { question = ASKED as CardQuestion | null, source = {} as Partial<Source> } = {}): InboxCard {
  const machine = { environmentId: 'studio', environmentName: 'Studio', environmentKind: 'desktop', activeRoute: 'lan', stale: false, linkOut: 'web', ...source };
  return {
    id: 'card-1', fingerprint: 'fp-1', kind: 'decision', workspace: 'work', priority: 'high', basePriority: 'high', score: 85, status: 'open',
    title: 'Colours of the shop: Which blue for the shop?', summary: 'Which blue for the shop?', body: 'Colour\nWhich blue for the shop?\n- Light: Like the sky\n- Dark',
    dueAt: null, askMessageId: null, items: [{ ask: 'Which blue for the shop?', defaultAction: '', hasDefault: false, reversible: false }],
    threadId: where === 'link' ? '@studio/colours' : 'colours', threadTitle: 'Colours of the shop', threadLink: 't3-thread://v2/studio/colours',
    sender: 'Colours of the shop', channel: 'T3 Thread', buriedTurns: 0, askCreatedAt: at(10), updatedAt: at(10), snoozedUntil: null, resolvedAt: null,
    resolutionNote: null, appliedRuleIds: [], ...(where === 'link' ? machine : {}), ...change,
    metadata: {
      ...(question && { t3Question: question }),
      ...(where === 'link' ? { environment: { threadId: 'colours', askId: 'request-1', request: true, ...machine } }
        : { t3RuntimeRequest: { type: 'user_input_request', requestId: 'request-1', turnItemId: 'item-1', questions: [], status: 'waiting' } }),
      ...change.metadata,
    },
  } as unknown as InboxCard;
}

const said = (id: string, minute: number, text: string, role: 'user' | 'assistant' = 'assistant') =>
  ({ id, runId: 'run-1', role, createdBy: role === 'user' ? 'user' : 'agent', text, createdAt: at(minute) }) as ThreadMessageItem;
const TALK = [said('message-first', 1, 'Find a blue for the shop.', 'user'), said('message-note', 10, 'I look at the paint samples.')];
const snapshotOf = (cards: InboxCard[]) => ({
  syncedAt: at(30), workspaces: [{ id: 'work', label: 'Work' }], counts: {}, pushStatus: {}, voiceStatus: { available: false, model: 'none' },
  cards, workstreams: [], projects: [], comms: [], health: [], subscriptions: [], trackers: [], rules: [], recentAudit: [],
}) as unknown as DashboardSnapshot;
const props = (card: InboxCard): ComponentProps<typeof CardDetail> => ({
  card, snapshot: snapshotOf([card]), nowMs: Date.parse(at(30)), workspaceLabel: 'Work', threadCount: 1, threadFilterActive: false,
  onToggleThreadFilter() {}, keysEnabled: true, onSnapshot() {}, onOpenHealth() {},
});

/** What the server says to each request that changes something, in turn, and what it was asked. */
let answers: Response[];
let sent: [string, unknown][];
let talk: ThreadMessageItem[];
beforeEach(() => {
  clearThreadTimelineCache();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  stubWindow({ setInterval, clearInterval });
  answers = [];
  sent = [];
  talk = TALK;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const path = decodeURIComponent(url);
    if (path.includes('/messages')) return json({ ok: true, messages: talk, activeRun: { runId: 'run-1', status: 'running', startedAt: at(12) } });
    sent.push([path, init?.body ? JSON.parse(String(init.body)) : null]);
    return answers.shift()!;
  });
});
afterEach(async () => {
  await unmountAll();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The page of an open card, once its conversation is there. */
async function page(card: InboxCard): Promise<string> {
  const { view } = await mount(() => CardDetail(props(card)));
  await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
  return renderToStaticMarkup(<T3State.Provider value={t3State()}><FluidProvider>{view()}</FluidProvider></T3State.Provider>);
}
const words = (html: string) => html.replace(/<style.*?<\/style>/gs, '').replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');
/** The bubble of what is asked, and what stands below the conversation. */
const bubble = (html: string) => html.split('data-chat-variant="ask"')[1]!.split('data-chat-variant=')[0]!;
const dock = (html: string) => html.split('data-detail-dock')[1]!;
/** The form of a card with what it may do now. */
function form(card: InboxCard, { t3 = t3State(), ...extra }: { online?: boolean; t3?: T3Health; onSnapshot?(snapshot: DashboardSnapshot): void } = {}): QuestionFormProps {
  let shown!: QuestionFormProps;
  function Look() {
    shown = (T3Question({ card, question: ASKED, online: true, onSnapshot() {}, ...extra }) as ReactElement<QuestionFormProps>).props;
    return null;
  }
  renderToStaticMarkup(<T3State.Provider value={t3}><Look /></T3State.Provider>);
  return shown;
}

describe.each(['link', 'reader'] as const)('the card of a question that T3 waits on, by the %s', (where) => {
  it('has the form where the question stands, by itself, and no other way to answer', async () => {
    const html = await page(askCard(where));
    expect(words(bubble(html))).toMatch(/Colour Which blue for the shop\? .*Light Like the sky .*Dark .*What should the sign say\? .*Send answers/);
    expect(bubble(html)).toContain('data-send-answers');
    // The message next to it stays what it is.
    expect(words(html.split('data-chat-variant="ask"')[0]!)).toContain('I look at the paint samples.');
    expect(html).not.toMatch(/data-prompt-composer|data-decision-panel|data-runtime-request|data-answer-in-t3/);
    // Nothing stands below, so there is no empty bar either.
    expect(dock(html)).toMatch(/^="true" class="[^"]*has-\[&gt;div:empty\]:hidden[^"]*"><div class="[^"]*"><\/div>/);
    expect([...html.matchAll(/data-action="(\w+)"/g)].map((match) => match[1])).toEqual(['done', 'snooze', 'priority', 'hide']);
  });

  it('says nowhere that the agent works while it waits', async () => {
    expect(words(await page(askCard(where)))).not.toMatch(/is working|working for/i);
    // Once that is over, it does.
    const over = askCard(where, { status: 'done', resolutionNote: 'answered_in_t3' }, { question: { ...ASKED, told: [{ question: 'Which blue for the shop?', answer: ['Dark'] }] } });
    expect(words(await page(over))).toMatch(/Agent is working/);
  });

  it('has the form on a phone too, with nothing below it', async () => {
    const wide = window.matchMedia;
    window.matchMedia = ((query: string) => ({ ...wide(query), matches: query === PHONE_QUERY })) as typeof window.matchMedia;
    const html = await page(askCard(where));
    expect(bubble(html)).toContain('data-send-answers');
    expect(dock(html)).toMatch(/^="true" class="[^"]*has-\[&gt;div:empty\]:hidden[^"]*"><div class="[^"]*"><\/div>/);
  });

  it('leads to T3 when the question cannot be shown, and takes no message for it', async () => {
    const html = await page(askCard(where, { summary: 'The agent asks something in T3', body: 'The agent asks something in T3' }, { question: null }));
    expect(words(bubble(html))).toContain('The agent asks something in T3');
    expect(words(dock(html))).toContain(`${where === 'link' ? 'Answer this one' : 'This cannot be shown here. Answer it'} in T3. Open in T3`);
    expect(dock(html)).toMatch(/data-answer-in-t3.*href="https:\/\/app\.t3\.codes\/threads\/studio\/colours"/s);
    expect(html).not.toMatch(/data-prompt-composer|data-decision-panel|<textarea|data-send-answers/);
  });
});

describe('the end of a question', () => {
  const closed = (note: string, told: CardQuestion['told'] = []) =>
    page(askCard('link', { status: 'done', resolutionNote: note, metadata: { closedByThread: { note } } }, { question: { ...ASKED, told } }));

  it('is what was answered, and where', async () => {
    const html = await closed('answered_in_t3', [{ question: 'Which blue for the shop?', answer: ['Dark'] }, { question: 'What should the sign say?', answer: ['Open'] }]);
    expect(words(bubble(html))).toMatch(/Done .*Which blue for the shop\? Dark What should the sign say\? Open/);
    expect(words(html)).toContain('Status: Done · answered in T3');
    expect(html).not.toMatch(/data-question-form|data-send-answers/);
  });

  it('stands once, though T3 keeps the answer as a message of the person too', async () => {
    talk = [...TALK, said('async-answer:request-1', 12, 'Which blue for the shop?\nDark', 'user'), said('message-next', 13, 'Dark it is.')];
    const html = words(await closed('answered_in_t3', [{ question: 'Which blue for the shop?', answer: ['Dark'] }]));
    expect(html.match(/Which blue for the shop\? Dark/g)).toHaveLength(1);
    expect(html).toContain('Dark it is.');
    // Where the card does not know the answer, the message says it.
    clearThreadTimelineCache();
    expect(words(await closed('t3_request_completed'))).toContain('Which blue for the shop? Dark');
  });

  it('is never "Done" when nobody answered', async () => {
    for (const [note, why] of [
      ['t3_request_cancelled', 'the agent was stopped before it got an answer'],
      ['t3_request_expired', "the agent's session ended before it got an answer"],
      ['t3_request_completed', 'no longer asked in T3'],
      ['machine_removed', 'its machine was taken out of Connections'],
    ] as const) {
      const html = await closed(note);
      expect(words(html)).toContain(`Status: Closed · ${why}`);
      expect(words(html)).not.toContain('Done');
      // The question is still there to read, and nothing to press for it.
      expect(words(bubble(html))).toContain('Which blue for the shop?');
      expect(html).not.toMatch(/data-question-form|data-send-answers|Reopen/);
    }
  });
});

describe('an answer from the card', () => {
  it('goes to this very question, and says that it was sent', async () => {
    const after = { ...snapshotOf([askCard('link', { status: 'done' })]) };
    answers = [json({ ok: true, snapshot: after })];
    const told = vi.spyOn(toastModule.toast, 'success').mockReturnValue('toast-1');
    const shown = vi.fn();
    await form(askCard('link'), { onSnapshot: shown }).onSend(CHOSEN);
    expect(sent).toEqual([['/api/cards/card-1/answer', { requestId: 'request-1', mark: ASKED.mark, answers: CHOSEN }]]);
    expect(told.mock.calls.map(([title]) => title)).toEqual(['Answer sent to Studio']);
    expect(shown).toHaveBeenCalledExactlyOnceWith(after);
  });

  it('that T3 took and still lists stays on its card, which says so', async () => {
    const after = snapshotOf([askCard('reader', {}, { question: { ...ASKED, tried: CHOSEN, taken: true } })]);
    answers = [json({ ok: true, snapshot: after })];
    const told = vi.spyOn(toastModule.toast, 'success').mockReturnValue('toast-1');
    const shown = vi.fn();
    await form(askCard('reader'), { onSnapshot: shown }).onSend(CHOSEN);
    expect(told.mock.calls.map(([title]) => title)).toEqual(['Answer sent']);
    expect(shown).toHaveBeenCalledExactlyOnceWith(after);
    expect(words(bubble(await page(after.cards[0])))).toContain('T3 took your answer');
  });

  it('that comes too late, or may have arrived, shows how the card stands now', async () => {
    for (const refusal of [json({ error: 'This was already answered in T3.' }, 409), json({ error: 'T3 did not answer.', mayHaveArrived: true }, 503)]) {
      const now = snapshotOf([askCard('link', { status: 'done' })]);
      answers = [refusal, json(now)];
      const shown = vi.fn();
      await expect(form(askCard('link'), { onSnapshot: shown }).onSend(CHOSEN)).rejects.toThrow();
      await vi.waitFor(() => expect(shown).toHaveBeenCalledExactlyOnceWith(now));
    }
  });

  it('stays here while it cannot leave, and says why', () => {
    const line = (props: QuestionFormProps) => words(renderToStaticMarkup(<FluidProvider>{props.blocked}</FluidProvider>));
    const readOnly = form(askCard('link', {}, { source: { readOnly: true } }));
    expect(line(readOnly)).toContain('Studio can be read, but not answered from here. Allow answers in Connections');
    // Nothing there will ever leave, so there is nothing to choose either.
    expect(readOnly.waits).toBe(false);
    const asleep = form(askCard('link', { stale: true } as Partial<InboxCard>, { source: { stale: true } }));
    expect(line(asleep)).toBe('Studio cannot be reached right now. What you choose is kept, and you can send it once it is back.');
    expect(asleep.waits).toBe(true);
    for (const where of ['link', 'reader'] as const) {
      expect(line(form(askCard(where), { online: false }))).toBe(`${BRAND.name} cannot be reached right now. What you choose is kept, and you can send it once it is back.`);
      expect(form(askCard(where)).blocked).toBeNull();
    }
    // T3 on this computer, for a card that its own history reader filed. One that is in no connection may run all the same.
    const closed = t3State();
    closed.machines[0]!.state = 'history';
    expect(line(form(askCard('reader'), { t3: closed }))).toBe('T3 cannot be reached right now. What you choose is kept, and you can send it once it is back.');
    expect(form(askCard('link'), { t3: closed }).blocked).toBeNull();
    expect(form(askCard('reader'), { t3: { ...closed, machines: closed.machines.slice(1) } }).blocked).toBeNull();
  });
});
