import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { namedReply } from '@dusk/shared';
import { selectionFor } from '@/components/decision/logic';
import { changeDraft, useDecisionDraft, type DecisionDraftState } from '@/components/decision/useDecisionDraft';
import type { CameAs } from '@/components/inbox/card-actions';
import { cardAtWork, dueCard, ownAsk } from '@/components/request/__tests__/request-builders';
import { piece } from '@/lib/__tests__/work-builders';
import { api } from '@/lib/api';
import { askedOn } from '@/lib/card-request';
import { cardToast } from '@/lib/cardToast';
import { appendVoiceTranscriptToStoredCardDraft, fileKey, hasUnsentComposerInput, setStagedCardAttachments, sha256Hex } from '@/lib/draft-store';
import { finishedCard } from '@/lib/finished-card';
import { askOf, change, outgoing, send, take, TURN_MS, type Outgoing } from '@/lib/outgoing';
import { startSending } from '@/lib/sending';
import { buildExpectedReplyItems } from '@/lib/items-seen';
import type { InboxCard } from '@/lib/types';
import { rowsOfCard, type CardRow } from '@/lib/urgency';
import { LOOK_MS, useCardReply, type CardReplyState } from '../useCardReply';
import { badgesOf, messagesOfRow, useAnswersOnTheirWay, useOutbox, withAnswersOnTheirWay, type CardOutboxBadge, type OnCard } from '../useOutbox';
import { useSendAtOnce } from '../useSendAtOnce';
import { card } from './card-harness';

vi.mock('@/lib/cardToast', async (load) => ({
  ...(await load<object>()), cardToast: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const item = (ask: string, defaultAction = 'Blue') => ({ ask, defaultAction, hasDefault: Boolean(defaultAction), reversible: true, deadlinePkt: null });
const items = [item('Red or blue?'), item('Which day?', 'Monday'), item('Who tells the client?', '')];
const READ = {
  kind: 'ask', number: null, oneOfSeveral: false, about: '', quote: '', open: true, answers: [], default: null, brings: [], missing: null, priority: 'normal',
} satisfies NonNullable<InboxCard['items'][number]['reading']>;
/** A card of the machine "Studio". */
const linked = (more: Partial<InboxCard> = {}): InboxCard => ({
  ...card('card-1', 'ask-1', items), body: 'Red or blue? Which day? Who?', ...more,
  metadata: { environment: { environmentName: 'Studio', askId: 'ask-1' }, ...more.metadata } as InboxCard['metadata'],
});
const one = (more: Partial<InboxCard> = {}) => linked({ items: items.slice(0, 1), body: 'Red or blue?', ...more });
/** A card of this computer. */
const here = (more: Partial<InboxCard> = {}): InboxCard => ({ ...one(more), metadata: more.metadata ?? {} });

const kept = new Map<string, string>();
let root: Root;
/** The pane of a card, with everything it does with an answer. */
let pane: { decision: DecisionDraftState; reply: CardReplyState; edit: (id: string) => void } & ReturnType<typeof useSendAtOnce>;

function Pane({ shown: card, on, questions, came, quotes }: { shown: InboxCard; on?: OnCard; questions?: InboxCard; came?: CameAs; quotes?: boolean }) {
  const shown = askedOn(card);
  const decision = useDecisionDraft(useAnswersOnTheirWay(questions ?? shown));
  const { send, edit } = useOutbox(shown, decision, on);
  const reply = useCardReply({ card: shown, shown: questions, decision, send, lanes: true, came, problem: on && null, includeAskContext: quotes });
  pane = { decision, reply, edit: (id) => edit(id, reply), ...useSendAtOnce(shown, reply, decision.selections, (id) => edit(id, reply, true)) };
  return null;
}
/** `questions`: the card as its questions still show it. `quotes`: the agent is told which question an answer is for. */
const show = (shown: InboxCard, on?: OnCard, questions?: InboxCard, came?: CameAs, quotes?: boolean) =>
  act(async () => root.render(<Pane key={shown.id} shown={shown} on={on} questions={questions} came={came} quotes={quotes} />));
const on = <Result,>(what: () => Result) => act(async () => what());
const write = (note: string) => on(() => pane.reply.setNote(note));
const press = () => on(() => pane.reply.submit());
const edit = (message: Outgoing) => on(() => pane.edit(message.id));
/** What the box holds now. */
const box = () => {
  const { note, rows, askChanged } = pane.decision.draft;
  return { note, choices: Object.entries(rows).map(([index, { choice, text }]) => [Number(index), choice, text]), ...(askChanged && { askChanged }) };
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const storage = {
    get length() { return kept.size; },
    key: (i: number) => [...kept.keys()][i] ?? null,
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, text: string) => void kept.set(key, text),
    removeItem: (key: string) => void kept.delete(key),
  };
  vi.stubGlobal('window', {
    HTMLIFrameElement: class {}, localStorage: storage, sessionStorage: storage, setTimeout, clearTimeout,
    addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
  root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
});
afterEach(async () => {
  await write('');
  await on(() => setStagedCardAttachments('card-1', null));
  await act(async () => root.unmount());
  for (const { id } of outgoing()) take(id);
  kept.clear();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Send', () => {
  it('turns what is typed into a message and leaves the box free, also while Dusk is away', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    await show(one());
    await write('Red, and bold.');
    expect(await press()).toBe(true);
    expect(outgoing()).toMatchObject([{
      cardId: 'card-1', title: 'Pick red or blue for the synthetic banner.', machine: 'Studio',
      ask: askOf(one()), text: 'Red, and bold.', tries: 0,
      request: {
        to: 'reply', message: 'Red, and bold.',
        options: { expectedAskMessageId: 'ask-1', expectedTextHash: sha256Hex('Red or blue?'), markDone: true, expectedItems: [{ ask: 'Red or blue?' }] },
      },
    }]);
    expect([box(), pane.reply.history]).toEqual([{ note: '', choices: [] }, ['Red, and bold.']]);
    await write('And in capitals.');
    await press();
    expect(outgoing().map(({ text }) => text)).toEqual(['Red, and bold.', 'And in capitals.']);
  });

  it.each([
    ['an answer', 'decide', '[Re: Say "red" or "blue". | About: The banner of the summer sale. | From'],
    ['words', 'reply', '[Re: Pick red or blue for the synthetic banner. | From'],
  ])('shows above %s which question it is for, and what the plan says of it', async (_what, to, start) => {
    const reading = { ...READ, number: 1, quote: 'Say "red" or "blue".', about: 'The banner of the summer sale.' };
    await show(linked({ items: [{ ...items[0], reading }, items[1]] }), undefined, undefined, undefined, true);
    await (to === 'reply' ? write('Red') : on(() => { pane.decision.setChoice(0, 'override'); pane.decision.setText(0, 'Red'); }));
    const seen = pane.reply.previewText;
    expect(seen).toContain(start);
    await press();
    expect(outgoing()).toMatchObject([{ text: seen, request: { to } }]);
    // The server writes the line itself.
    expect(JSON.stringify(outgoing()[0].request)).not.toContain('[Re: ');
  });

  it('names each question that it showed in the words of a plan by its mark, and leaves out those that only the plan found', () => {
    const [first, second] = items;
    expect(buildExpectedReplyItems({ items: [{ ...first, mark: 'first' }, second, { ...second, mark: 'found', after: 0 }] })).toEqual([
      { ask: 'Red or blue?', context: null, defaultAction: 'Blue', deadlinePkt: null, mark: 'first' },
      { ask: 'Which day?', context: null, defaultAction: 'Monday', deadlinePkt: null },
    ]);
    expect(buildExpectedReplyItems({ items: [{ ...second, mark: 'found', after: -1 }] })).toBeUndefined();
  });

  it('takes a card of this computer the same way, with its lane', async () => {
    await show(here());
    await on(() => pane.reply.setLane('max'));
    await write('Red');
    await press();
    expect(outgoing()).toMatchObject([{ machine: null, text: 'max lane\n\nRed', request: { to: 'reply', message: 'Red', options: {
      expectedAskMessageId: 'ask-1', lane: 'max', markDone: true,
    } } }]);
    expect([box(), pane.reply.lane]).toEqual([{ note: '', choices: [] }, null]);
    await edit(outgoing()[0]);
    expect([outgoing(), box(), pane.reply.lane]).toEqual([[], { note: 'Red', choices: [] }, 'max']);
  });

  it('sends expectedItemHashes and expectedTextHash from raw source hashes when links were cleaned for display', async () => {
    const rawHash = 'a'.repeat(64);
    const cleaned = here({
      body: 'Approve NW-1?',
      items: [{
        ask: 'Approve NW-1?', defaultAction: 'Ship NW-1', hasDefault: true, reversible: true,
        deadlinePkt: null, sourceHash: '0123456789abcdef',
      }, { ...item('Which day?'), sourceHash: 'in these words', mark: 'of the question' }, { ...item('Who made it?'), sourceHash: 'in these words', mark: 'found', after: 0 }],
      metadata: { sourceTextHash: rawHash },
    });
    await show(cleaned);
    await write('Go ahead.');
    await press();
    expect(outgoing()).toMatchObject([{
      request: {
        to: 'reply',
        message: 'Go ahead.',
        options: {
          expectedAskMessageId: 'ask-1',
          expectedTextHash: rawHash,
          expectedItemHashes: ['0123456789abcdef', 'of the question'],
          markDone: true,
        },
      },
    }]);
    expect((outgoing()[0].request.options as Record<string, unknown>).expectedItems).toBeUndefined();
  });

  it('tells an agent what to change about its finished work, and Edit brings that back as long as nothing newer is finished', async () => {
    const flow = piece('flow', 'The booking flow', { threadId: 'thread-1', link: 't3-thread://v2/laptop/thread-1' });
    const shown = finishedCard(flow, 'north', 'studio');
    await show(shown);
    await write('Bigger buttons');
    await press();
    expect(outgoing()).toMatchObject([{
      cardId: 'finished:thread-1', title: 'The booking flow', machine: 'Studio', text: 'Bigger buttons', tries: 0,
      request: { to: 'finished', piece: 'flow', message: 'Bigger buttons', options: { expectedAskMessageId: 'flow' } },
    }]);
    await edit(outgoing()[0]);
    expect([outgoing(), box()]).toEqual([[], { note: 'Bigger buttons', choices: [] }]);
    await press();
    await show(finishedCard({ ...flow, id: 'flow-2' }, 'north', 'studio'));
    await edit(outgoing()[0]);
    expect(box()).toEqual({ note: 'Bigger buttons', choices: [], askChanged: 'text' });
  });

  it('keeps files and lane for a newer ask, and says to look at the files', async () => {
    vi.spyOn(api, 'uploadFile').mockResolvedValue({ path: '/uploads/plan.pdf' } as never);
    let now = 10_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    await show(here());
    await on(() => pane.reply.addFiles([new File(['plan'], 'plan.pdf')]));
    await on(() => pane.reply.setLane('min'));
    expect(pane.reply.askChangedLine).toBeNull();
    await show(here({ askMessageId: 'ask-2', body: 'Red or green?' }));
    expect([pane.reply.files.map(({ name }) => name), pane.reply.lane, pane.reply.askChangedLine]).toEqual([['plan.pdf'], 'min', 'files']);
    // Who picks another lane or an answer has not looked at them.
    await on(() => pane.reply.setLane('max'));
    await on(() => pane.decision.setChoice(0, 'default'));
    expect([pane.reply.lane, pane.reply.askChangedLine]).toEqual(['max', 'files']);
    await on(() => pane.decision.setChoice(0, null));
    now += LOOK_MS;
    await press();
    expect(outgoing()).toMatchObject([{ request: { options: { expectedAskMessageId: 'ask-2', lane: 'max', attachments: [{ path: '/uploads/plan.pdf' }] } } }]);
    // A lane alone has nothing to look at.
    await on(() => pane.reply.setLane('min'));
    await show(here({ askMessageId: 'ask-3', body: 'Which red?' }));
    expect([pane.reply.lane, pane.reply.askChangedLine]).toEqual(['min', null]);
  });

  it('says to look at the files also when the ask of another computer has other words now', async () => {
    vi.spyOn(api, 'uploadFile').mockResolvedValue({ path: '/uploads/plan.pdf' } as never);
    await show(one());
    await on(() => pane.reply.addFiles([new File(['plan'], 'plan.pdf')]));
    expect(pane.reply.askChangedLine).toBeNull();
    await show(one({ body: 'Red or green?' }));
    expect(pane.reply.askChangedLine).toBe('files');
    await on(() => pane.reply.setFiles([]));
  });

  it('leaves the card of a draft open, and lets the server say what becomes of the others', async () => {
    await show(here({ id: 'card-2', kind: 'outbound_draft' }));
    await write('Shorter, please');
    await press();
    await show(linked());
    await write('What do you mean?');
    await press();
    expect(outgoing().map(({ request }) => request.options.markDone)).toEqual([false, true]);
  });

  it('sends one message for a double press', async () => {
    await show(one());
    await write('Red');
    await on(() => { void pane.reply.submit(); void pane.reply.submit(); });
    expect(outgoing()).toHaveLength(1);
  });

  it('takes a long message, and a shorter one next to answers', async () => {
    await show(linked());
    await write('a'.repeat(60_001));
    expect([await press(), pane.reply.maxChars]).toEqual([false, 60_000]);
    await write('a'.repeat(60_000));
    await on(() => pane.decision.setChoice(0, 'default'));
    expect([await press(), pane.reply.maxChars, outgoing()]).toEqual([false, 8_000, []]);
    await on(() => pane.decision.setChoice(0, null));
    await press();
    expect(outgoing()[0]).toMatchObject({ request: { message: 'a'.repeat(60_000) } });
  });

  it('sends nothing right after the agent asked something else', async () => {
    let now = 10_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    await show(one());
    await write('Red');
    await show(one({ body: 'Red or green?' }));
    expect([await press(), box()]).toEqual([false, { note: 'Red', choices: [], askChanged: 'text' }]);
    now += LOOK_MS;
    await press();
    expect(outgoing()).toMatchObject([{ ask: askOf(one({ body: 'Red or green?' })) }]);
  });

  it.each<[string, CameAs, string]>([
    ['the next ask of its thread', 'along', 'The ask changed'],
    ['another card', 'instead', 'This is another card now'],
  ])('sends nothing right after %s took the place of the card on the screen', async (_what, came, says) => {
    let now = 10_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    changeDraft(one(), (draft) => ({ ...draft, note: 'Red' }));
    await show(one(), undefined, undefined, came);
    expect(await press()).toBe(false);
    expect(vi.mocked(cardToast.warning).mock.calls).toEqual([[says, expect.objectContaining({ description: 'Nothing was sent. Look at what it asks now.' })]]);
    now += LOOK_MS;
    expect([await press(), outgoing().length]).toEqual([true, 1]);
  });

  it('takes two presses at once as one, and the same defaults again once their message was removed', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    await show(here());
    await on(() => pane.decision.setChoice(0, 'default'));
    const defaults = pane.decision.selections;
    await on(() => pane.decision.setChoice(0, null));
    for (const round of ['first', 'second']) {
      expect([round, await on(() => [pane.reply.submit(defaults), pane.reply.submit(defaults)]), outgoing().length]).toEqual([round, [true, true], 1]);
      await on(() => take(outgoing()[0].id));
    }
  });

  it('sends no more files than go out at once, when those of an earlier ask joined', async () => {
    const files = Array.from({ length: 9 }, (_, i) => new File(['plan'], `${i}.pdf`));
    const uploads = Object.fromEntries(files.map((file) => [fileKey(file), { status: 'ready' as const, path: `/uploads/${file.name}` }]));
    setStagedCardAttachments('card-1', { ask: askOf(one()), files, uploads, lane: null });
    await show(one());
    expect([await press(), outgoing()]).toEqual([false, []]);
    expect(vi.mocked(cardToast.warning)).toHaveBeenCalledWith('Too many files for one reply', expect.objectContaining({ description: 'Up to 8 go out at once. Remove some first.' }));
    await on(() => pane.reply.setFiles(files.slice(1)));
    expect([await press(), outgoing()[0].request.options.attachments?.length]).toEqual([true, 8]);
  });

  it('sends nothing right after a reading came into view, however long ago the server had it', async () => {
    let now = 10_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const reading = {
      kind: 'ask', number: null, oneOfSeveral: false, about: '', quote: 'Red or blue?', open: false, default: null, brings: [], missing: null, priority: 'normal',
      answers: [{ label: 'Red', says: 'red', effect: 'here', confirm: false }],
    } as const;
    const read = here({ items: [{ ...items[0], reading: { ...reading, brings: [], answers: [...reading.answers] } }] });
    await show(here());
    // Somebody is at the questions, so these stay as they are, and an answer to them goes out.
    await show(read, undefined, here());
    await write('Red');
    expect(await press()).toBe(true);
    now += 20 * LOOK_MS;
    await show(read);
    await write('Blue');
    expect([await press(), outgoing().length]).toEqual([false, 1]);
    now += LOOK_MS;
    expect([await press(), outgoing().length]).toEqual([true, 2]);
  });

  it('sends at once after the words of the person moved an item to another day, and after Undo', async () => {
    const needed = { day: '2026-12-29', at: null, is: 'from', quote: 'on Tuesday', messageId: 'message-1', saidBy: 'person' } as const;
    const moved = one({ items: [{ ...items[0], needed, deadlineAt: '2026-12-29T18:59:59.000Z', deadlinePkt: '29 Dec' }] });
    await show(one());
    await write('And in capitals.');
    await show(moved);
    expect(await press()).toBe(true);
    await write('Red');
    await show(one());
    expect([await press(), outgoing().length]).toEqual([true, 2]);
  });

  it('sends at once on a card that was opened again, whose closed text was cut short', async () => {
    await show(one({ status: 'done', body: 'Red or' }));
    await show(one());
    await write('Red');
    expect([await press(), outgoing().length]).toEqual([true, 1]);
  });
});

describe('Words on a card for an agent', () => {
  const start = { environmentId: 'studio', projectId: 'p-far', plan: { provider: 'claude', model: 'haiku' } };

  it('take the place and the tasks of the press along, and wait in one row whatever becomes of the tasks', async () => {
    let now = 10_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const [before, after] = [dueCard(), dueCard({ body: 'NOR-2 is due', metadata: { trackerItemIds: ['linear:2'] } })];
    await show(before, { card: before, start, machine: 'Studio', tasks: ['linear:1', 'linear:2'] });
    await write('Close the first one.');
    await press();
    await show(after, { card: after, start, machine: 'Studio', tasks: ['linear:2'] });
    await write('And the other one.');
    now += LOOK_MS;
    await press();
    expect(pane.reply.askChangedLine).toBeNull();
    const [first, second] = outgoing();
    expect(first).toMatchObject({ cardId: 'card-due', title: '2 tracker items due', machine: 'Studio', text: 'Close the first one.',
      request: { to: 'reply', options: { start, tasks: ['linear:1', 'linear:2'], expectedAskMessageId: null } } });
    expect(second).toMatchObject({ request: { options: { start, tasks: ['linear:2'] } } });
    expect(second.ask).toBe(first.ask);
    expect(first).not.toHaveProperty('askCardId');
  });

  it('answer what the agent asked at the press, also when it asks something else since', async () => {
    const asks = (id: string, body: string) => cardAtWork({ state: 'asks', ask: ownAsk({ id, askMessageId: id, body, items: [] }) }, { askMessageId: id });
    const [first, next] = [asks('card-ask', 'Which one is the first?'), asks('card-next', 'And the others?')];
    await show(first, { card: first });
    await write('The one of Monday.');
    await press();
    await show(next, { card: next });
    expect(outgoing()).toMatchObject([{ cardId: 'card-due', askCardId: 'card-ask', title: '2 tracker items due', machine: null, ask: askOf(askedOn(first)),
      request: { options: { expectedAskMessageId: 'card-ask' } } }]);
    // Brought back, they are marked as words for the earlier question.
    await edit(outgoing()[0]);
    expect(box()).toEqual({ note: 'The one of Monday.', choices: [], askChanged: 'text' });
  });
});

describe('answers on their way', () => {
  it('stand as given, and what is left can be answered', async () => {
    await show(linked());
    await on(() => pane.decision.setChoice(0, 'default'));
    await on(() => { pane.decision.setChoice(1, 'override'); pane.decision.setText(1, 'Friday'); });
    await write('Thanks');
    await press();
    expect(outgoing()).toMatchObject([{ request: { to: 'decide', options: {
      decisions: [{ index: 0, choice: 'default', expectedDefaultAction: 'Blue' }, { index: 1, choice: 'override', overrideText: 'Friday' }], note: 'Thanks',
    } } }]);
    expect(pane.decision.rows.map(({ answered }) => answered && [answered.choice, answered.text, answered.onItsWay])).toEqual([
      ['default', '', true], ['override', 'Friday', true], null,
    ]);
    expect(pane.decision.pending.map(({ index }) => index)).toEqual([2]);
    // Words of their own may ask something back, so the last question stays open.
    await write('Who could?');
    await press();
    expect(outgoing()[1]).toMatchObject({ request: { to: 'reply', message: 'Who could?' } });
    expect(pane.decision.pending.map(({ index }) => index)).toEqual([2]);
  });

  it('are open again once their message stopped, or waits for one that did', () => {
    const message = (more: Partial<Outgoing>) => ({
      id: 'm', cardId: 'card-1', ask: askOf(linked()), at: 2, request: { to: 'decide', options: { decisions: [{ index: 1, choice: 'approve' }] } }, ...more,
    }) as unknown as Outgoing;
    const revisions = { 0: '2026-12-20T02:00:00.000Z' };
    const held = { 2: '2026-12-20T01:00:00.000Z' };
    const before = linked({ metadata: { answeredDecisions: { askMessageId: 'ask-1', items: { 0: { choice: 'hold', text: '', answeredAt: revisions[0] } }, revisions, held } } });
    const answered = (shown: InboxCard) => shown.metadata!.answeredDecisions;
    expect(answered(withAnswersOnTheirWay(before, [message({})]))).toEqual({
      askMessageId: 'ask-1', revisions, held,
      items: { 0: { choice: 'hold', text: '', answeredAt: revisions[0] }, 1: { choice: 'approve', text: '', answeredAt: '', onItsWay: true } },
    });
    expect(withAnswersOnTheirWay(before, [message({ stopped: true }), message({ cardId: 'card-2' })])).toBe(before);
    expect(withAnswersOnTheirWay(before, [message({ at: 1, stopped: true }), message({})])).toBe(before);
    expect(answered(withAnswersOnTheirWay(before, [message({ ask: 'ask-0/other' })]))).toMatchObject({ items: { 0: { choice: 'hold' } }, revisions });
  });
});

describe('The default, taken at one press', () => {
  const take = (expectedPriorAnsweredAt: string | null = null, expectedContext = '') => on(() =>
    pane.sendAtOnce([{ index: 0, choice: 'default', expectedDefaultAction: 'Blue', expectedAsk: 'Red or blue?', expectedContext, expectedPriorAnsweredAt }]));
  const stop = (more: Partial<Outgoing> = {}) => on(() => change(outgoing()[0].id, (message) => ({ ...message, stopped: true, ...more })));
  const row = () => pane.decision.rows[0].answered?.onItsWay;

  it('goes out again under its ID once it stopped, and never as a second message', async () => {
    await show(one());
    expect([await take(), row(), outgoing().length]).toEqual([undefined, true, 1]);
    const [{ id }] = outgoing();
    await stop();
    expect(row()).toBeUndefined();
    expect([await take(), row(), outgoing()]).toEqual([undefined, true, [expect.objectContaining({ id, stopped: false })]]);
  });

  it('is the same message as the default that was chosen first and sent with Send', async () => {
    await show(one());
    await on(() => pane.decision.setChoice(0, 'default'));
    await press();
    const [{ id }] = outgoing();
    await stop();
    expect([await take(), outgoing()]).toEqual([undefined, [expect.objectContaining({ id, stopped: false })]]);
  });

  it('is left alone where it may have arrived', async () => {
    await show(one());
    await take();
    await stop({ mayHaveArrived: true });
    expect([await take(), outgoing()]).toEqual(['Not confirmed', [expect.objectContaining({ stopped: true })]]);
    await write('And tell Dana.');
    expect([await take(), outgoing().length]).toEqual(['Not confirmed', 1]);
    expect(cardToast.warning).toHaveBeenCalledWith('Nothing was sent', expect.objectContaining({ description: expect.stringContaining('may have arrived') }));
  });

  // The server refuses it for good then, so the same message must not go out again and again.
  it('is a new message once its question was answered or changed elsewhere, unless words of the person go with the old one', async () => {
    const since = '2026-12-20T02:00:00.000Z';
    await show(one());
    await take();
    const ids = [outgoing()[0].id];
    for (const [expectedPriorAnsweredAt, expectedContext] of [[null, 'For the shop.'], [since, '']] as const) {
      await stop();
      expect(await take(expectedPriorAnsweredAt, expectedContext)).toBeUndefined();
      expect(outgoing()).toMatchObject([{ request: { options: { decisions: [{ choice: 'default', expectedPriorAnsweredAt, expectedContext }] } } }]);
      ids.push(outgoing()[0].id);
    }
    expect(new Set(ids).size).toBe(3);
    await edit(outgoing()[0]);
    await write('And tell Dana.');
    await press();
    await stop();
    const before = outgoing();
    expect([await take(since), outgoing()]).toEqual(['Not sent', before]);
    expect(cardToast.warning).toHaveBeenCalledWith('Nothing was sent', expect.objectContaining({ description: expect.stringContaining('holds more') }));
  });

  it('takes the place of a typed answer that was refused, whose words stay with it', async () => {
    await show(one());
    await on(() => { pane.decision.setChoice(0, 'override'); pane.decision.setText(0, 'Sky blue'); });
    await press();
    await stop();
    expect(await on(() => pane.sendAtOnce([{ index: 0, choice: 'hold', until: '2027-01-02' }]))).toBeUndefined();
    expect(outgoing()).toMatchObject([{ replaced: 'Sky blue', request: { options: { decisions: [{ choice: 'hold' }] } } }]);
    expect(cardToast.warning).not.toHaveBeenCalled();
  });

  it('stays back when something was written since, until both are brought together', async () => {
    await show(one());
    await take();
    await stop();
    await write('And tell Dana.');
    expect([await take(), outgoing(), box()]).toEqual(['Not sent', [expect.objectContaining({ stopped: true })], { note: 'And tell Dana.', choices: [] }]);
    expect(cardToast.warning).toHaveBeenCalledWith('Nothing was sent', expect.objectContaining({ description: expect.stringContaining('go out together') }));
    await edit(outgoing()[0]);
    await press();
    expect(outgoing()).toMatchObject([{ request: { to: 'decide', options: { note: 'And tell Dana.', decisions: [{ index: 0, choice: 'default' }] } } }]);
  });

  it('waits behind another message that stopped, and its question stays open', async () => {
    await show(one());
    await write('Which header?');
    await press();
    await stop();
    expect([await take(), row(), outgoing().map(({ request }) => request.to)]).toEqual(['Waiting', undefined, ['reply', 'decide']]);
    expect(cardToast.warning).toHaveBeenCalledWith('Waiting for an earlier message', expect.anything());
    // Its button says so until the message is gone.
    expect([pane.gone, [...pane.standing]]).toEqual([0, [[0, 'Waiting']]]);
    await edit(outgoing()[1]);
    expect([pane.gone, outgoing().length, pane.standing.size]).toEqual([1, 1, 0]);
  });

  it('gives way to another answer while it waits, so the last press counts', async () => {
    await show(one());
    await write('Which header?');
    await press();
    await stop();
    await take();
    const other = { index: 0, choice: 'override', overrideText: 'Red', expectedAsk: 'Red or blue?', expectedContext: '', expectedPriorAnsweredAt: null } as const;
    expect(await on(() => pane.sendAtOnce([other]))).toBe('Waiting');
    expect(outgoing()).toMatchObject([{ request: { to: 'reply' } }, { request: { options: { decisions: [{ overrideText: 'Red' }] } } }]);
  });

  it('is told of at its question also when T3 refuses it long after the press, and until the message is gone', async () => {
    await show(linked());
    await on(() => pane.decision.setChoice(1, 'default'));
    await on(() => pane.decision.setChoice(2, 'override'));
    await on(() => pane.decision.setText(2, 'I do'));
    await press();
    expect(pane.standing.size).toBe(0);
    await stop();
    expect([...pane.standing]).toEqual([[1, 'Not sent'], [2, 'Not sent']]);
    await stop({ mayHaveArrived: true });
    expect([...pane.standing]).toEqual([[1, 'Not confirmed'], [2, 'Not confirmed']]);
    await edit(outgoing()[0]);
    expect(pane.standing.size).toBe(0);
  });

  it('says that nothing was sent only as long as the notice that says why, where the reply box took nothing', async () => {
    let now = 10_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    await show(one());
    await show(one({ askMessageId: 'ask-2', body: 'Red or green?' }));
    vi.useFakeTimers();
    expect([await take(), outgoing(), pane.gone]).toEqual(['Not sent', [], 0]);
    await on(() => vi.advanceTimersByTime(4_000));
    vi.useRealTimers();
    expect(pane.gone).toBe(1);
    now += LOOK_MS;
    expect([await take(), outgoing().length]).toEqual([undefined, 1]);
  });
});

describe('Send, after an earlier message with the same question stopped', () => {
  const stop = (more: Partial<Outgoing> = {}) => on(() => change(outgoing()[0].id, (message) => ({ ...message, stopped: true, ...more })));
  const choose = (...indexes: number[]) => on(() => { for (const index of indexes) pane.decision.setChoice(index, 'default'); });
  const sendAll = () => on(() => pane.sendBox());
  const answersOf = (message: Outgoing) => (message.request.to === 'decide' ? message.request.options.decisions.map(({ index }) => index) : []);

  it('takes its place, as an answer at one press does, and brings along what was written since', async () => {
    await show(linked());
    await choose(0);
    expect(await sendAll()).toBe(true);
    for (const note of ['', 'And tell Dana.']) {
      const [{ id }] = outgoing();
      await stop();
      expect([...pane.standing]).toEqual([[0, 'Not sent']]);
      await choose(0);
      await write(note);
      expect(await sendAll()).toBe(true);
      // One message, which goes out, and nothing says that it waits.
      expect(outgoing().map(({ request }) => (request.to === 'decide' ? request.options.note ?? '' : null))).toEqual([note]);
      expect([outgoing()[0].id === id, outgoing()[0].stopped, pane.standing.size, box().choices]).toEqual([false, undefined, 0, []]);
    }
    expect(cardToast.warning).not.toHaveBeenCalled();
  });

  it('sends nothing where the earlier one would take an answer or words along, or may have arrived, and says why', async () => {
    await show(linked());
    await choose(0, 1);
    await sendAll();
    await stop();
    await choose(0);
    // The other question still waits for the answer in that message.
    expect([await sendAll(), outgoing().map(answersOf), box().choices.length]).toEqual([false, [[0, 1]], 1]);
    await choose(1);
    expect([await sendAll(), outgoing().map(answersOf)]).toEqual([true, [[0, 1]]]);
    await stop({ mayHaveArrived: true });
    await choose(0, 1);
    expect([await sendAll(), outgoing().length]).toEqual([false, 1]);
    expect(vi.mocked(cardToast.warning).mock.calls.map(([, more]) => more?.description)).toEqual([
      expect.stringContaining('holds more'), expect.stringContaining('may have arrived'),
    ]);
  });
});

describe('Send, after words of the person were refused', () => {
  const WHY = 'Question 1 changed meanwhile. Look at it again before you send.';
  const refuse = (more: Partial<Outgoing> = {}) => on(() => change(outgoing()[0].id, (message) => ({ ...message, tries: 1, stopped: true, reason: WHY, ...more })));
  const type = (index: number, text: string) => on(() => { pane.decision.setChoice(index, 'override'); pane.decision.setText(index, text); });
  const sendAll = () => on(() => pane.sendBox());
  const saidIn = ({ request, replaced }: Outgoing) =>
    [...(request.to === 'decide' ? request.options.decisions.map(({ index, overrideText }) => `${index}: ${overrideText}`) : []), request.options.lane, replaced].filter(Boolean);
  const warned = () => vi.mocked(cardToast.warning).mock.calls.at(-1) as unknown as [string, { description: string; action?: { label: string; onAction: () => void } }];
  const bringBack = () => on(() => warned()[1].action!.onAction());
  /** Types an answer, sends it, and has it refused. */
  async function refused(text = 'Friday', index = 0) {
    await type(index, text);
    expect(await sendAll()).toBe(true);
    await refuse();
  }

  it('sends the same answers at the second press, once', async () => {
    await show(linked());
    await refused();
    const [{ id }] = outgoing();
    await type(0, 'Friday');
    // Two presses at once.
    expect((await on(() => [pane.sendBox(), pane.sendBox()]))[0]).toBe(true);
    expect(outgoing().map(saidIn)).toEqual([['0: Friday']]);
    expect([outgoing()[0].id === id, outgoing()[0].stopped]).toEqual([false, undefined]);
  });

  it('keeps the newer one on two presses also where it waits for another message', async () => {
    await show(linked());
    await write('Which header?');
    await press();
    await refuse();
    await type(0, 'Friday');
    await on(() => [pane.sendBox(), pane.sendBox()]);
    expect(outgoing().map(({ request }) => request.to)).toEqual(['reply', 'decide']);
    await type(0, 'Monday');
    await on(() => [pane.sendBox(), pane.sendBox()]);
    expect(outgoing().map(saidIn)).toEqual([[], ['0: Monday', 'Friday']]);
  });

  it('lets the newer words count, and offers the older ones with the notice that says "sent"', async () => {
    await show(linked());
    await refused('Friday, at the counter');
    await type(0, 'Monday');
    expect(await sendAll()).toBe(true);
    expect(outgoing().map(saidIn)).toEqual([['0: Monday', 'Friday, at the counter']]);
    // That one is refused as well, and none of the older words goes with it.
    await refuse();
    await type(0, 'Tuesday');
    await sendAll();
    expect(outgoing().map(saidIn)).toEqual([['0: Tuesday', 'Friday, at the counter\n\nMonday']]);
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { onLine: true, clipboard: { writeText } });
    vi.spyOn(api, 'decideCard').mockResolvedValue({ snapshot: { cards: [] }, messageId: 'in-t3' } as never);
    const stop = startSending(() => undefined);
    await act(async () => { await new Promise((done) => { setTimeout(done, 20); }); });
    stop();
    const [title, more] = vi.mocked(cardToast.success).mock.calls[0] as unknown as [string, { description: string; action: { label: string; onAction: () => void } }];
    expect([title, more.description, more.action.label]).toEqual(['Answer sent to Studio', 'Your earlier words were not sent: “Friday, at the counter Monday”', 'Copy']);
    await act(async () => more.action.onAction());
    expect(writeText).toHaveBeenCalledWith('Friday, at the counter\n\nMonday');
  });

  it('says why the first one failed, and brings it back where it has a note that the new one has not', async () => {
    await show(linked());
    await type(0, 'Friday');
    await write('Ask Dana first.');
    await sendAll();
    await refuse();
    await type(0, 'Monday');
    expect([await sendAll(), outgoing().length]).toEqual([false, 1]);
    expect(warned()).toEqual(['Nothing was sent', expect.objectContaining({
      description: `${WHY} Your earlier message holds more than this one.`, action: expect.objectContaining({ label: 'Bring it back' }),
    })]);
    await bringBack();
    // The answer in the box counts, and the other one can be copied.
    expect([outgoing(), box()]).toEqual([[], { note: 'Ask Dana first.', choices: [[0, 'override', 'Monday']] }]);
    expect(vi.mocked(cardToast.info).mock.calls.at(-1)).toEqual(['Your newer answer stays in the box', expect.objectContaining({ description: expect.stringContaining('“Friday”') })]);
    expect(await sendAll()).toBe(true);
    expect(outgoing()).toMatchObject([{ request: { options: { note: 'Ask Dana first.', decisions: [{ overrideText: 'Monday' }] } } }]);
    // The notice can still be there. Its message is not, and the box stays as it is.
    await bringBack();
    expect([outgoing().length, box().note]).toEqual([1, '']);
  });

  it('takes its place where the new one has its note, its file and its lane', async () => {
    const plan = new File(['plan'], 'plan.pdf');
    const attach = () => on(() => setStagedCardAttachments('card-1', { ask: askOf(linked()), files: [plan], uploads: { [fileKey(plan)]: { status: 'ready', path: '/made-up/plan.pdf' } }, lane: 'max' }));
    await show(linked());
    await type(0, 'Friday');
    await write('Ask Dana first.');
    await attach();
    await sendAll();
    await refuse();
    await type(0, 'Monday');
    await write('Ask Dana first. She has the keys.');
    expect(await sendAll()).toBe(false);
    await attach();
    expect(await sendAll()).toBe(true);
    expect(outgoing().map(saidIn)).toEqual([['0: Monday', 'max', 'Friday']]);
    // The same without the lane, and without the file.
    await refuse();
    await type(0, 'Monday');
    await write('Ask Dana first. She has the keys.');
    await attach();
    await on(() => pane.reply.setLane(null));
    expect(await sendAll()).toBe(false);
    await bringBack();
    expect([pane.reply.lane, pane.reply.files.map(({ name }) => name), box().note]).toEqual(['max', ['plan.pdf'], 'Ask Dana first. She has the keys.']);
  });

  it('brings back an answer to another question that still waits, beside the one in the box', async () => {
    await show(linked());
    await type(0, 'Friday');
    await type(2, 'I tell them');
    await sendAll();
    await refuse();
    await type(0, 'Monday');
    expect(await sendAll()).toBe(false);
    await bringBack();
    expect([outgoing(), box().choices]).toEqual([[], [[0, 'override', 'Monday'], [2, 'override', 'I tell them']]]);
  });

  it('leaves out an answer to a question that somebody else answered meanwhile', async () => {
    await show(linked());
    await type(0, 'Friday');
    await type(2, 'I tell them');
    await sendAll();
    await refuse();
    await show(linked({ metadata: { answeredDecisions: { askMessageId: 'ask-1', items: { 2: { choice: 'override', text: 'Dana', answeredAt: '2026-12-20T02:00:00.000Z' } } } } as never }));
    await type(0, 'Friday');
    expect(await sendAll()).toBe(true);
    expect(outgoing().map(saidIn)).toEqual([['0: Friday', 'I tell them']]);
  });

  it('lets nothing take the place of one that may have arrived', async () => {
    await show(linked());
    await refused();
    await refuse({ mayHaveArrived: true });
    await type(0, 'Monday');
    expect([await sendAll(), outgoing().map(saidIn), box().choices]).toEqual([false, [['0: Friday']], [[0, 'override', 'Monday']]]);
    expect(warned()[1].description).toContain('may have arrived');
    expect(warned()[1].action).toBeUndefined();
  });

  it('knows a question again that a plan cut another way meanwhile', async () => {
    const [EPIC, FRAME] = ['A date for the epic', 'a date for the frame'];
    const part = (ask: string, quote: string) => ({ ...item(ask, ''), reading: { kind: 'ask', quote, open: true, answers: [], number: 1, default: null, brings: [], missing: null, about: '' } }) as never;
    const whole = linked({ items: [item(`${EPIC}, and ${FRAME}.`, '')] });
    const cut = linked({ items: [part('Which date gets the epic?', EPIC), part('Which date gets the frame?', FRAME)] });
    let now = 10_000;
    vi.spyOn(performance, 'now').mockImplementation(() => (now += LOOK_MS));
    await show(whole);
    await refused('Both on Friday');
    await show(cut);
    expect([...pane.standing.keys()]).toEqual([0, 1]);
    await type(0, 'Friday');
    // The other part still waits for what the first message says.
    expect(await sendAll()).toBe(false);
    await type(1, 'Monday');
    expect(await sendAll()).toBe(true);
    expect(outgoing().map(saidIn)).toEqual([['0: Friday', '1: Monday', 'Both on Friday']]);
    // The other way round.
    await refuse();
    await show(whole);
    await type(0, 'Both on Tuesday');
    expect(await sendAll()).toBe(true);
    expect(outgoing()).toHaveLength(1);
  });

  it('works the same after a reload, and in a second window', async () => {
    await show(linked());
    await type(0, 'Friday');
    await write('Ask Dana first.');
    await sendAll();
    await refuse();
    await type(0, 'Monday');
    // Another drawing of the page has just what the browser kept.
    await act(async () => root.render(null));
    await show(linked());
    expect([await sendAll(), warned()[1].description]).toEqual([false, `${WHY} Your earlier message holds more than this one.`]);
    // Another window took the old one out before the button was pressed.
    await on(() => take(outgoing()[0].id));
    await bringBack();
    expect([box(), vi.mocked(cardToast.info).mock.calls.length]).toEqual([{ note: '', choices: [[0, 'override', 'Monday']] }, 0]);
    expect(await sendAll()).toBe(true);
    expect(outgoing().map(saidIn)).toEqual([['0: Monday']]);
  });

  it('keeps what was typed after the card was closed and opened again, when the notice brings one back', async () => {
    await show(linked());
    await type(0, 'Friday');
    await write('Ask Dana first.');
    await sendAll();
    await refuse();
    await type(0, 'Monday');
    expect(await sendAll()).toBe(false);
    await act(async () => root.render(null));
    await show(linked());
    await type(2, 'I tell them');
    await bringBack();
    expect([outgoing(), box()]).toEqual([[], { note: 'Ask Dana first.', choices: [[0, 'override', 'Monday'], [2, 'override', 'I tell them']] }]);
  });

  it('loses no short note that is only a piece of another word in the new one', async () => {
    await show(linked());
    await type(0, 'Friday');
    await write('No');
    await sendAll();
    await refuse();
    await type(0, 'Monday');
    await write('Nothing else.');
    expect([await sendAll(), outgoing().length]).toEqual([false, 1]);
  });

  it('takes the newest of the earlier ones out first, so that another window never sends the one that waited behind', async () => {
    await show(linked());
    await type(0, 'Friday');
    await sendAll();
    await refuse();
    await type(1, 'Blue');
    await sendAll();
    const [stopped, waiting] = outgoing().map(({ id }) => id);
    const left: string[] = [];
    const { localStorage } = window;
    const remove = localStorage.removeItem.bind(localStorage);
    vi.spyOn(localStorage, 'removeItem').mockImplementation((key) => { left.push(key); remove(key); });
    await type(0, 'Monday');
    await type(1, 'Red');
    expect(await sendAll()).toBe(true);
    expect(left.filter((key) => [stopped, waiting].some((id) => key.includes(id))).map((key) => (key.includes(waiting) ? 'waiting' : 'stopped'))).toEqual(['waiting', 'stopped']);
  });

  it('sends "Not now" anew where the question has the same wording for other words of the agent by then', async () => {
    const asks = (quote: string) => linked({ items: [{ ...item('Which date?', ''), reading: { kind: 'ask', quote, open: true, answers: [], number: 1, default: null, brings: [], missing: null, about: '' } } as never] });
    const putOff = (quote: string) => on(() => pane.sendAtOnce([{ index: 0, choice: 'hold', until: null, expectedAsk: 'Which date?', expectedQuote: quote }]));
    await show(asks('A date for the epic, and a date for the frame'));
    await putOff('A date for the epic, and a date for the frame');
    await refuse();
    await show(asks('a date for the frame'));
    let now = performance.now() + 10 * LOOK_MS;
    vi.spyOn(performance, 'now').mockImplementation(() => (now += LOOK_MS));
    await putOff('a date for the frame');
    expect(outgoing()).toMatchObject([{ request: { options: { decisions: [{ expectedQuote: 'a date for the frame' }] } } }]);
  });

  it('never shows what was typed for a password in a notice, and still offers the rest', async () => {
    const asked = linked({ items: [item('Send me the password of the shop.', ''), item('Which day?', '')], body: 'Send me the password of the shop. Which day?' });
    const said = () => JSON.stringify([cardToast.success, cardToast.info, cardToast.warning].flatMap((one) => vi.mocked(one).mock.calls));
    await show(asked);
    await type(0, 'first-word');
    await type(1, 'Friday');
    await sendAll();
    await refuse();
    await type(0, 'second-word');
    await type(1, 'Monday');
    await sendAll();
    expect(outgoing().map(({ replaced }) => replaced)).toEqual(['[an answer about a password, a key or a code]\n\nFriday']);
    // The same when the notice brings one back.
    await refuse();
    await type(0, 'third-word');
    await type(1, 'Monday');
    await write('Look at the door too.');
    expect(await sendAll()).toBe(true);
    await refuse();
    await type(0, 'fourth-word');
    expect(await sendAll()).toBe(false);
    await bringBack();
    expect(box()).toEqual({ note: 'Look at the door too.', choices: [[0, 'override', 'fourth-word'], [1, 'override', 'Monday']] });
    expect(said()).not.toMatch(/(?:first|second|third|fourth)-word/);
  });

  it('never calls a word of the agent that was pressed the words of the person, and takes the same word typed for another answer', async () => {
    const fix = { index: 0, choice: 'override' as const, overrideText: 'fix it', expectedAsk: 'Red or blue?' };
    const stops = () => on(() => outgoing().forEach(({ id }) => change(id, (message) => ({ ...message, stopped: true, reason: 'Refused.' }))));
    await show(one());
    await on(() => pane.sendAtOnce([{ ...fix, quoted: true }]));
    await stops();
    const [{ id }] = outgoing();
    await on(() => pane.sendAtOnce([fix]));
    expect(outgoing()).toMatchObject([{ request: { options: { decisions: [{ overrideText: 'fix it' }] } } }]);
    expect(outgoing()[0].id).not.toBe(id);
    for (const { id: typed } of outgoing()) await on(() => take(typed));
    await on(() => pane.sendAtOnce([{ ...fix, quoted: true }]));
    await stops();
    await on(() => pane.sendAtOnce([{ index: 0, choice: 'hold', until: null, expectedAsk: 'Red or blue?' }]));
    expect(outgoing()).toMatchObject([{ request: { options: { decisions: [{ choice: 'hold' }] } } }]);
    expect(outgoing()[0].replaced).toBeUndefined();
  });

  it('takes a question with the same words at another place in the message for another one', async () => {
    const asks = (...places: [ask: string, place: number][]) => linked({ items: places.map(([ask, place]) =>
      ({ ...item(ask, ''), reading: { kind: 'ask', quote: 'Which colour?', nth: place, place, open: true, answers: [], number: null, default: null, brings: [], missing: null, about: '' } }) as never) });
    let now = 10_000;
    vi.spyOn(performance, 'now').mockImplementation(() => (now += LOOK_MS));
    await show(asks(['The hall?', 1], ['The barn?', 2], ['The shed?', 3]));
    await refused('Red', 1);
    expect(outgoing()).toMatchObject([{ request: { options: { decisions: [{ expectedQuote: 'Which colour?', expectedPlace: 2 }] } } }]);
    // The barn has another place in the list by now, and the shed has its old one.
    await show(asks(['The barn?', 2], ['The shed?', 3]));
    expect([...pane.standing.keys()]).toEqual([0]);
    await type(1, 'Blue');
    await sendAll();
    expect(outgoing().map(saidIn)).toEqual([['1: Red'], ['1: Blue']]);
    // It is about none of them once the barn has no question there.
    await show(asks(['The shed?', 3]));
    expect([...pane.standing.entries()]).toEqual([[0, 'Waiting']]);
  });

  it('never calls a button sent for a part of a question whose whole answer is on its way', async () => {
    const [EPIC, FRAME] = ['A date for the epic', 'a date for the frame'];
    const part = (ask: string, quote: string) => ({ ...item(ask, ''), reading: { kind: 'ask', quote, open: true, answers: [], number: 1, default: null, brings: [], missing: null, about: '' } }) as never;
    let now = 10_000;
    vi.spyOn(performance, 'now').mockImplementation(() => (now += LOOK_MS));
    await show(linked({ items: [item(`${EPIC}, and ${FRAME}.`, '')] }));
    await type(0, 'Both on Friday');
    expect(await sendAll()).toBe(true);
    await show(linked({ items: [part('Which date gets the epic?', EPIC), part('Which date gets the frame?', FRAME)] }));
    expect(await on(() => pane.sendAtOnce([{ index: 1, choice: 'hold', until: null }]))).toBe('Not sent');
    expect([outgoing().length, warned()[0]]).toEqual([1, 'Nothing was sent']);
  });
});

describe('Edit of a message', () => {
  it('brings back its answers and its words, next to what was typed since', async () => {
    await show(linked());
    await on(() => { pane.decision.setChoice(1, 'override'); pane.decision.setText(1, 'Friday'); });
    await write('Thanks');
    await press();
    await write('One more thing');
    await edit(outgoing()[0]);
    expect([outgoing(), box()]).toEqual([[], { note: 'Thanks\n\nOne more thing', choices: [[1, 'override', 'Friday']] }]);
    await press();
    expect(outgoing()).toMatchObject([{ request: { to: 'decide', options: { note: 'Thanks\n\nOne more thing' } } }]);
  });

  it('brings along what was written after it for the same ask, in its order', async () => {
    await show(one());
    for (const words of ['Red', 'And bold', 'By Friday']) {
      await write(words);
      await press();
    }
    await edit(outgoing()[1]);
    expect([outgoing().map(({ text }) => text), box()]).toEqual([['Red'], { note: 'And bold\n\nBy Friday', choices: [] }]);
  });

  it('says when it answered an earlier ask, or may have arrived', async () => {
    await show(linked());
    await on(() => pane.decision.setChoice(0, 'default'));
    await write('Red');
    await press();
    await on(() => change(outgoing()[0].id, (message) => ({ ...message, stopped: true, mayHaveArrived: true })));
    await edit(outgoing()[0]);
    expect([box(), pane.reply.askChangedLine]).toEqual([{ note: 'Red', choices: [[0, 'default', '']], askChanged: 'again' }, 'again']);
    await press();
    await show(linked({ body: 'All of it again, in other words?' }));
    await edit(outgoing()[0]);
    // The choice was for the words from before.
    expect(box()).toEqual({ note: 'Red', choices: [], askChanged: 'text' });
  });

  it('says that it may have arrived until its choice is changed, also when another one is brought back', async () => {
    await show(linked());
    await on(() => pane.decision.setChoice(0, 'default'));
    await press();
    await on(() => change(outgoing()[0].id, (message) => ({ ...message, stopped: true, mayHaveArrived: true })));
    await edit(outgoing()[0]);
    await on(() => pane.decision.setChoice(1, 'default'));
    expect(pane.reply.askChangedLine).toBeNull();
    await press();
    // The window that tried is gone, so nobody heard what became of it.
    await on(() => change(outgoing()[0].id, (message) => ({ ...message, since: Date.now() - TURN_MS })));
    await edit(outgoing()[0]);
    expect(pane.reply.askChangedLine).toBe('again');
    const old = { cardId: 'card-1', title: '', machine: 'Studio', ask: 'ask-0/other', text: '', draft: '{"rows":{}}',
      request: { to: 'reply' as const, message: 'Old', options: { expectedAskMessageId: 'ask-0' } } };
    await on(() => send(old));
    await edit(outgoing()[0]);
    expect(pane.reply.askChangedLine).toBe('again');
  });

  it('brings back a changed answer, unless somebody else changed that one since', async () => {
    const answeredAt = (at: string, choice = 'hold') => linked({ metadata: { answeredDecisions: {
      askMessageId: 'ask-1', items: { 0: { choice, text: '', answeredAt: at } }, revisions: { 0: at },
    } } });
    const [first, second] = ['2026-12-20T02:00:00.000Z', '2026-12-20T03:00:00.000Z'];
    await show(answeredAt(first));
    await on(() => pane.decision.reopen(0));
    await on(() => pane.decision.setChoice(0, 'default'));
    await press();
    await write('One more thing');
    await press();
    await edit(outgoing()[1]);
    await edit(outgoing()[0]);
    expect([box(), pane.decision.draft.reopened]).toEqual([{ note: 'One more thing', choices: [[0, 'default', '']] }, [0]]);
    await press();
    expect(outgoing()).toMatchObject([{ request: { options: { decisions: [{ index: 0, choice: 'default', expectedPriorAnsweredAt: first }] } } }]);
    await show(answeredAt(second, 'approve'));
    await edit(outgoing()[0]);
    expect([box(), pane.decision.draft.reopened]).toEqual([{ note: 'One more thing', choices: [] }, []]);
  });

  it('waits while a try is under way', async () => {
    await show(one());
    await write('Red');
    await press();
    await on(() => change(outgoing()[0].id, (message) => ({ ...message, since: Date.now() })));
    await edit(outgoing()[0]);
    expect([outgoing().length, box().note]).toEqual([1, '']);
    expect(vi.mocked(cardToast).info).toHaveBeenCalledWith('It is on its way right now', expect.objectContaining({ cardId: 'card-1' }));
  });

  it('stays where it is while the box has no room for its files', async () => {
    vi.spyOn(api, 'uploadFile').mockResolvedValue({ path: '/uploads/plan.pdf' } as never);
    const files = (...names: number[]) => names.map((name) => new File(['plan'], `${name}.pdf`));
    await show(one());
    await on(() => pane.reply.addFiles(files(1, 2, 3, 4, 5)));
    await press();
    await on(() => pane.reply.addFiles(files(6, 7, 8, 9)));
    await edit(outgoing()[0]);
    expect([outgoing().length, pane.reply.files.length]).toEqual([1, 4]);
    expect(vi.mocked(cardToast).info).toHaveBeenCalledWith('Too many files for one reply', expect.objectContaining({ cardId: 'card-1' }));
    await on(() => pane.reply.setFiles(pane.reply.files.slice(1)));
    await edit(outgoing()[0]);
    expect([outgoing().length, pane.reply.files.length]).toEqual([0, 8]);
    await on(() => pane.reply.setFiles([]));
  });

  it('brings its files back while the page still has them, and says so when it does not', async () => {
    vi.spyOn(api, 'uploadFile').mockResolvedValue({ path: '/uploads/plan.pdf' } as never);
    await show(one());
    const file = new File(['plan'], 'plan.pdf');
    await on(() => pane.reply.addFiles([file]));
    await press();
    expect(outgoing()).toMatchObject([{ request: { message: 'See the attached files.', options: { attachments: [{ path: '/uploads/plan.pdf' }] } } }]);
    expect(pane.reply.files).toEqual([]);
    // A page that reloads by itself would lose them.
    expect(hasUnsentComposerInput()).toBe(true);
    await edit(outgoing()[0]);
    expect([pane.reply.files, pane.reply.askChangedLine, vi.mocked(cardToast.warning).mock.calls]).toEqual([[file], null, []]);
    await press();
    await show(one({ body: 'Red or green?' }));
    await edit(outgoing()[0]);
    expect([pane.reply.files, pane.reply.askChangedLine]).toEqual([[file], 'files']);
    await on(() => pane.reply.setFiles([]));
    expect(hasUnsentComposerInput()).toBe(false);
    await show(one());
    // Sent by a page that was closed since.
    const { id: _, at, tries, nextAt, ...message } = { ...outgoing()[0], cardId: 'card-1', title: '', machine: 'Studio', ask: askOf(one()), text: '', draft: '{}',
      request: { to: 'reply' as const, message: 'See the attached files.', options: { expectedAskMessageId: 'ask-1', attachments: [{ path: '/uploads/old.pdf' }] } } };
    await on(() => send(message));
    await edit(outgoing()[0]);
    expect(vi.mocked(cardToast).warning).toHaveBeenCalledWith('Attach your files again', expect.objectContaining({ cardId: 'card-1' }));
  });
});

it('lets the person decide about what an earlier version of the page had not sent, once', async () => {
  const old = (id: string, delivery: string, more: object) => ({
    id, createdAt: '2026-12-20T02:00:00.000Z', delivery, timedOut: false, outgoingText: 'As the agent gets it',
    payload: { expectedAskMessageId: 'ask-1', lane: null, attachments: [], text: '', itemNumbers: [4, 5, 6], clientRequestId: id, ...more },
  });
  const choice = (index: number, expectedAsk: string, more: object) => ({ index, expectedAsk, expectedContext: '', expectedPriorAnsweredAt: null, ...more });
  kept.set('command-inbox:outbox:v1', JSON.stringify({ pausedCards: [], itemsByCard: { 'card-1': [
    old('opt-1', 'sending', { kind: 'reply', text: 'Red' }),
    // Entries that cannot be read keep none of the others back.
    null, { id: 'opt-3' },
    old('opt-2', 'queued', { kind: 'decide', text: 'Thanks', decisions: [choice(1, 'What day?', { choice: 'override', overrideText: 'Friday' })] }),
    old('opt-4', 'sending', { kind: 'decide', decisions: [choice(0, 'Red or blue?', { choice: 'default', expectedDefaultAction: 'Blue' })] }),
  ], 'card-2': null } }));
  startSending(() => undefined)();
  expect(outgoing()).toMatchObject([
    { id: 'opt-1', cardId: 'card-1', stopped: true, mayHaveArrived: true, reason: 'Dusk was updated before T3 confirmed it.' },
    { id: 'opt-2', cardId: 'card-1', stopped: true, mayHaveArrived: false, reason: 'Dusk was updated before it went out.' },
    { id: 'opt-4', cardId: 'card-1', stopped: true, mayHaveArrived: true },
  ]);
  expect(outgoing()[1].at).toBeGreaterThan(outgoing()[0].at);
  // Its time gives its place, and each says when the person pressed Send.
  expect(outgoing().map(({ at, pressedAt = at }) => new Date(pressedAt).toISOString())).toEqual(Array(3).fill('2026-12-20T02:00:00.000Z'));
  expect(kept.has('command-inbox:outbox:v1')).toBe(false);
  await show(here({ items }));
  await edit(outgoing()[0]);
  // A question that has other words now gets its answer back as text.
  expect([outgoing(), box()]).toEqual([[], { note: 'Red\n\n5. Friday\nThanks', choices: [[0, 'default', '']], askChanged: 'again' }]);
});

describe('A card in the list', () => {
  const message = (cardId: string, more: Partial<Outgoing> = {}) => ({ cardId, tries: 0, ...more }) as Outgoing;

  it.each<[string, Partial<Outgoing>[], boolean, CardOutboxBadge]>([
    ['is sending its first try', [{}, {}], true, { status: 'sending', count: 2 }],
    ['waits while Dusk is away', [{}], false, { status: 'queued', count: 1 }],
    ['waits after a try that did not get through', [{ tries: 1 }, {}], true, { status: 'queued', count: 2 }],
    ['has a message that was refused, also next to one that goes out', [{ stopped: true }, {}], true, { status: 'failed', count: 1 }],
    ['has a message that may have arrived', [{ stopped: true }, { stopped: true, mayHaveArrived: true }], true, { status: 'unconfirmed', count: 0 }],
  ])('says that it %s', (_what, messages, online, badge) => {
    const others = [message('card-2'), message('card-2', { stopped: true, mayHaveArrived: true })];
    const badges = badgesOf([others[0], ...messages.map((more) => message('card-1', more)), others[1]], online);
    expect([badges.get('card-1'), badges.get('card-3'), badges.size]).toEqual([badge, undefined, 2]);
  });
});

describe('a row with the questions of one day', () => {
  const needed = (day: string) => ({ needed: { day, at: null, is: 'by', quote: day, messageId: 'm', saidBy: 'agent' } }) as object;
  const [now, soon, late] = [item('Red or blue?'), { ...item('Which size?', 'Small'), ...needed('2099-01-05') }, { ...item('Print it?', 'Yes'), ...needed('2099-02-05') }];
  const size = item('Which size?', 'Small');
  const poster = (items: InboxCard['items'] = [now, soon, late] as InboxCard['items'], more: Partial<InboxCard> = {}) => linked({ items, body: 'Three things', ...more });
  /** Its rows, from the first to the last. */
  const rows = (card = poster()) => rowsOfCard(card) as CardRow[];
  /** Opens a row, as the list does it: another one starts anew. */
  let opened = 0;
  const open = (row: CardRow, anew = true) => act(async () => root.render(<Pane key={anew ? ++opened : opened} shown={row} />));
  /** What the agent gets of it. */
  const goes = () => outgoing().map(({ questions, request }) => [questions, request.options.questions, request.to]);

  it('keeps what is typed and pressed on it, and sends it alone', async () => {
    const [today, january, february] = rows();
    await open(today);
    await write('Red, please.');
    await open(january);
    expect(box()).toEqual({ note: '', choices: [] });
    await on(() => pane.decision.setChoice(1, 'default'));
    await write('Two of them.');
    await open(february);
    expect(box()).toEqual({ note: '', choices: [] });
    await open(january);
    expect(box()).toEqual({ note: 'Two of them.', choices: [[1, 'default', '']] });
    await press();
    expect(goes()).toEqual([[[1], [1], 'decide']]);
    expect(outgoing()[0].request.options).toMatchObject({ decisions: [{ index: 1 }], note: 'Two of them.', questionsQuoted: ['Which size?'] });
    expect(box()).toEqual({ note: '', choices: [] });
    await open(today);
    expect(box()).toEqual({ note: 'Red, please.', choices: [] });
    await press();
    expect(goes()[1]).toEqual([[0], [0], 'reply']);
    expect(outgoing()[1].text).toContain('Red or blue?');
  });

  it('keeps its files, and the words that were spoken on it', async () => {
    vi.spyOn(api, 'uploadFile').mockResolvedValue({ path: '/files/a.png' } as Awaited<ReturnType<typeof api.uploadFile>>);
    const [today, january] = rows();
    await open(january);
    await on(() => pane.reply.addFiles([new File(['x'], 'a.png')]));
    await on(() => appendVoiceTranscriptToStoredCardDraft('card-1', 'ask-1', 'Medium is better', undefined, undefined, undefined, january.part!.first));
    await open(today);
    expect([pane.reply.files, box().note]).toEqual([[], '']);
    await open(january);
    expect([pane.reply.files.map(({ name }) => name), pane.reply.askChangedLine, box().note]).toEqual([['a.png'], null, 'Medium is better']);
    await press();
    expect(goes()).toEqual([[[1], [1], 'reply']]);
    expect([pane.reply.files, box().note]).toEqual([[], '']);
  });

  it('takes its text and files along when its question moves, or its row joins another', async () => {
    vi.spyOn(api, 'uploadFile').mockResolvedValue({ path: '/files/a.png' } as Awaited<ReturnType<typeof api.uploadFile>>);
    const [today, january] = rows();
    await open(today);
    await write('Red.');
    await open(january);
    await write('Medium.');
    await on(() => pane.reply.addFiles([new File(['x'], 'a.png')]));
    // The plan reads the card again, and both are for the same day now.
    const joined = rows(poster([now, item('Which size?', 'Small'), late] as InboxCard['items']))[0];
    expect(joined.part!.shows).toEqual([0, 1]);
    await open(joined, false);
    expect([box(), pane.reply.files.length]).toEqual([{ note: 'Medium.\n\nRed.', choices: [] }, 1]);
    // And apart again, with the first question on another row.
    // It was typed for more than what stands here now, so it says that and a press right then sends nothing.
    await open(rows()[1], false);
    expect([box(), pane.reply.files.length]).toEqual([{ note: 'Medium.\n\nRed.', choices: [], askChanged: 'text' }, 1]);
    await press();
    expect(outgoing()).toEqual([]);
    expect(vi.mocked(cardToast.warning).mock.lastCall![1]!.description).toMatch(/^Nothing was sent\. Look at/);
    await open(rows()[0]);
    expect([box().note, pane.reply.files]).toEqual(['', []]);
  });

  it('says that its text was for more when one of its questions gets a later day, and sends it after a look', async () => {
    const both = poster([item('Red or blue?'), item('Who prints it?'), late] as InboxCard['items']);
    await open(rows(both)[0]);
    await write('Red.');
    const apart = rows(poster([{ ...item('Red or blue?'), ...needed('2099-01-05') }, item('Who prints it?'), late] as InboxCard['items']));
    await open(apart.find((row) => row.part!.shows.includes(1))!, false);
    expect(box()).toEqual({ note: 'Red.', choices: [], askChanged: 'text' });
    await press();
    expect(outgoing()).toEqual([]);
    const later = performance.now() + LOOK_MS;
    vi.spyOn(performance, 'now').mockReturnValue(later);
    await press();
    expect(goes()).toEqual([[[1], [1], 'reply']]);
  });

  it('shows and sends the line above its words with its own question, and never with the title of the card', async () => {
    const summary = 'Three things for the poster';
    for (const [row, question] of [[rows(poster(undefined, { title: summary, summary }))[1], 'Which size?'], [rows(poster([now, size, late] as InboxCard['items'], { title: summary, summary }))[0], 'Red or blue?']] as const) {
      await open(row);
      await write('Ask Dana first.');
      const { previewText } = pane.reply;
      expect(namedReply(previewText)).toMatchObject({ question, about: null, words: 'Ask Dana first.' });
      expect(previewText).not.toMatch(/Three things|Print it/);
      await press();
      expect(outgoing().at(-1)!.text).toBe(previewText);
    }
  });

  describe('that loses its second question', () => {
    const together = rows(poster([now, item('Which size?', 'Small'), late] as InboxCard['items']))[0];
    beforeEach(() => {
      setStagedCardAttachments('card-1', null);
      vi.spyOn(api, 'uploadFile').mockResolvedValue({ path: '/files/a.png' } as Awaited<ReturnType<typeof api.uploadFile>>);
    });
    const attach = (name = 'a.png') => on(() => pane.reply.addFiles([new File(['x'], name)]));
    const speak = () => on(() => appendVoiceTranscriptToStoredCardDraft('card-1', 'ask-1', 'Medium.', undefined, undefined, undefined, 0));

    it.each<[string, () => Promise<void>, string]>([['typed', () => write('Medium.'), 'text'], ['spoken', speak, 'text'], ['attached', attach, 'files']])(
      'says that what was %s there was for something else until it has it again', async (_how, put, mark) => {
        await open(together);
        await put();
        expect(pane.reply.askChangedLine).toBeNull();
        await open(rows()[0], false);
        expect(pane.reply.askChangedLine).toBe(mark);
        await press();
        expect(outgoing()).toEqual([]);
        // Another row in between, and back.
        await open(rows()[1]);
        expect([box().note, pane.reply.files.length, pane.reply.askChangedLine]).toEqual(['', 0, null]);
        await open(rows()[0]);
        expect(pane.reply.askChangedLine).toBe(mark);
        await open(together, false);
        expect(pane.reply.askChangedLine).toBeNull();
        await press();
        expect(goes()).toEqual([[[0, 1], [0, 1], 'reply']]);
      }
    );

    it('takes the mark away where the question comes back on the other row', async () => {
      await open(together);
      await write('Medium.');
      await attach();
      await open(rows()[0], false);
      await open(rows()[1]);
      await open(together, false);
      expect([box(), pane.reply.files.length, pane.reply.askChangedLine]).toEqual([{ note: 'Medium.', choices: [] }, 1, null]);
    });

    it('goes by what is typed and attached since', async () => {
      await open(together);
      await write('Medium.');
      await attach();
      await open(rows()[0], false);
      await write('Red.');
      await attach('b.png');
      expect(pane.reply.askChangedLine).toBeNull();
      await press();
      expect(goes()).toEqual([[[0], [0], 'reply']]);
    });

    it('also after two rows had joined there', async () => {
      await open(rows()[1]);
      await write('Medium.');
      await open(together, false);
      await write('Medium for the size.');
      await open(rows()[0], false);
      expect(box()).toEqual({ note: 'Medium for the size.', choices: [], askChanged: 'text' });
      await press();
      expect(outgoing()).toEqual([]);
    });
  });

  it('sends a pressed word for its own question, and leaves the words and the button of the other row', async () => {
    const says = (word: string, does: string, more: object = {}) => ({ ...item(`Say "${word}" to have ${does}.`, ''), words: [{ label: word, says: word, confirm: false }], ...more });
    const two = poster([says('fix it', 'the repair built'), says('check it', 'the page tested', needed('2099-01-05'))] as InboxCard['items']);
    const [today, january] = rows(two);
    await open(today);
    await write('Ask Dana first.');
    await open(january);
    expect(pane.decision.rows.map(({ index, presses }) => [index, presses.map(({ label }) => label)])).toEqual([[1, ['check it']]]);
    const [asked] = pane.decision.rows;
    await act(async () => void (await pane.sendAtOnce([selectionFor(asked, asked.presses[0], pane.decision.draft)])));
    expect(goes()).toEqual([[[1], [1], 'decide']]);
    expect(outgoing()[0].request.options).toMatchObject({ decisions: [{ index: 1, choice: 'override', overrideText: 'check it', quoted: true }] });
    expect(outgoing()[0].text).not.toMatch(/fix it|Dana/);
    await open(today);
    expect(box()).toEqual({ note: 'Ask Dana first.', choices: [] });
    expect(pane.decision.pending.map(({ index, presses }) => [index, presses.map(({ label }) => label)])).toEqual([[0, ['fix it']]]);
  });

  it('sends at once what is typed after its questions changed', async () => {
    const [today] = rows();
    await open(today);
    await open(rows(poster([now, item('Which size?', 'Small'), late] as InboxCard['items']))[0], false);
    await write('Red and medium.');
    await press();
    await open(today, false);
    await write('Red.');
    await press();
    expect(goes()).toEqual([[[0, 1], [0, 1], 'reply'], [[0], [0], 'reply']]);
  });

  it('still sends for its own question once words have settled that', async () => {
    const two = [now, soon] as InboxCard['items'];
    const row = rows(poster(two))[1];
    await open(row);
    await write('Medium.');
    const answered = { choice: 'override', text: 'Medium', by: 'words', answeredAt: '2026-12-24T09:00:00.000Z' };
    const metadata = { ...poster().metadata, answeredDecisions: { askMessageId: 'ask-1', items: { 1: answered } } } as unknown as InboxCard['metadata'];
    await open({ ...poster(two, { metadata }), part: row.part } as CardRow, false);
    expect(box().note).toBe('Medium.');
    await press();
    expect(goes()).toEqual([[[1], [1], 'reply']]);
  });

  it('keeps the files of both rows when they join', async () => {
    vi.spyOn(api, 'uploadFile').mockResolvedValue({ path: '/files/a.png' } as Awaited<ReturnType<typeof api.uploadFile>>);
    setStagedCardAttachments('card-1', null);
    const [today, january] = rows();
    await open(today);
    await on(() => pane.reply.addFiles([new File(['x'], 'today.png')]));
    await open(january);
    await on(() => pane.reply.addFiles([new File(['x'], 'january.png')]));
    await open(rows(poster([now, item('Which size?', 'Small'), late] as InboxCard['items']))[0], false);
    expect(pane.reply.files.map(({ name }) => name).sort()).toEqual(['january.png', 'today.png']);
  });

  it('loses no text when its questions are dealt with elsewhere, and says that it was for something else', async () => {
    await open(rows()[1]);
    await write('Medium.');
    const metadata = { answeredDecisions: { askMessageId: 'ask-1', items: { 1: { choice: 'default', text: '', answeredAt: '2026-12-24T09:00:00.000Z' } } } } as unknown as InboxCard['metadata'];
    await open(rows(poster(undefined, { metadata: { ...poster().metadata, ...metadata } }))[0]);
    expect(box()).toEqual({ note: 'Medium.', choices: [], askChanged: 'text' });
  });

  it('keeps its text in the open box when the agent asks in other words, and says so', async () => {
    const asked = (body: string) => rows(poster(undefined, { body }));
    await open(asked('Three things')[0]);
    await write('Red.');
    await open(asked('Three things')[1]);
    await write('Medium.');
    await open(asked('Three things, once more')[1], false);
    expect(box()).toEqual({ note: 'Red.\nMedium.', choices: [], askChanged: 'text' });
    await open(asked('Three things, once more')[0]);
    expect(box().note).toBe('');
  });

  it('holds nothing back on another row, and Edit takes only what was written there', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const [today, january] = rows();
    await open(today);
    await write('Red.');
    await press();
    await open(january);
    await write('Medium.');
    await press();
    const [first, second] = outgoing();
    change(first.id, (one) => ({ ...one, stopped: true }));
    expect(badgesOf(messagesOfRow(outgoing(), january, rows()), true).get('card-1')?.status).toBe('sending');
    expect(badgesOf(messagesOfRow(outgoing(), today, rows()), true).get('card-1')?.status).toBe('failed');
    await open(today);
    await edit(first);
    expect([box().note, outgoing().map(({ id }) => id)]).toEqual(['Red.', [second.id]]);
  });
});
