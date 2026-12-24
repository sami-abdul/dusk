import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDecisionDraft, type DecisionDraftState } from '@/components/decision/useDecisionDraft';
import { api } from '@/lib/api';
import { cardToast } from '@/lib/cardToast';
import { sha256Hex } from '@/lib/draft-store';
import { askOf, change, outgoing, send, take, TURN_MS, type Outgoing } from '@/lib/outgoing';
import type { InboxCard } from '@/lib/types';
import { LOOK_MS, useCardReply, type CardReplyState } from '../useCardReply';
import type { CardOutboxBadge } from '../useMessageQueue';
import { badgesOf, useAnswersOnTheirWay, useOutbox, withAnswersOnTheirWay } from '../useOutbox';
import { useSendAtOnce } from '../useSendAtOnce';
import { card } from './card-harness';

vi.mock('@/lib/cardToast', async (load) => ({
  ...(await load<object>()), cardToast: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const item = (ask: string, defaultAction = 'Blue') => ({ ask, defaultAction, hasDefault: Boolean(defaultAction), reversible: true, deadlinePkt: null });
const items = [item('Red or blue?'), item('Which day?', 'Monday'), item('Who tells the client?', '')];
const linked = (more: Partial<InboxCard> = {}): InboxCard => ({
  ...card('card-1', 'ask-1', items), body: 'Red or blue? Which day? Who?', ...more,
  metadata: { environment: { environmentName: 'Studio', askId: 'ask-1' }, ...more.metadata } as InboxCard['metadata'],
});
const one = (more: Partial<InboxCard> = {}) => linked({ items: items.slice(0, 1), body: 'Red or blue?', ...more });

const kept = new Map<string, string>();
let root: Root;
/** The pane of a card, with everything it does with an answer. */
let pane: {
  decision: DecisionDraftState; reply: CardReplyState; edit: (id: string, attach: (files: File[]) => void) => void;
} & ReturnType<typeof useSendAtOnce>;

function Pane({ shown }: { shown: InboxCard }) {
  const decision = useDecisionDraft(useAnswersOnTheirWay(shown));
  const { queue, edit } = useOutbox(shown, decision);
  const reply = useCardReply({ card: shown, decision, onSnapshot: () => undefined, queue });
  pane = { decision, reply, edit, ...useSendAtOnce(shown, () => undefined, reply) };
  return null;
}
const show = (shown: InboxCard) => act(async () => root.render(<Pane key={shown.id} shown={shown} />));
const on = <Result,>(what: () => Result) => act(async () => what());
const write = (note: string) => on(() => pane.reply.setNote(note));
const press = () => on(() => pane.reply.submit());
const edit = (message: Outgoing) => on(() => pane.edit(message.id, pane.reply.addFiles));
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
  await act(async () => root.unmount());
  for (const { id } of outgoing()) take(id);
  kept.clear();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Send on a linked card', () => {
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
    expect([box(), pane.reply.sending, pane.reply.history]).toEqual([{ note: '', choices: [] }, false, ['Red, and bold.']]);
    await write('And in capitals.');
    await press();
    expect(outgoing().map(({ text }) => text)).toEqual(['Red, and bold.', 'And in capitals.']);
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
    expect([await press(), pane.reply.maxChars, pane.reply.canSendText]).toEqual([false, 60_000, false]);
    await write('a'.repeat(60_000));
    expect(pane.reply.canSendText).toBe(true);
    await on(() => pane.decision.setChoice(0, 'default'));
    expect([await press(), pane.reply.maxChars, outgoing()]).toEqual([false, 8_000, []]);
    await on(() => pane.decision.setChoice(0, null));
    await press();
    expect(outgoing()[0]).toMatchObject({ request: { message: 'a'.repeat(60_000), options: { markDone: false } } });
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

  it('sends at once on a card that was opened again, whose closed text was cut short', async () => {
    await show(one({ status: 'done', body: 'Red or' }));
    await show(one());
    await write('Red');
    expect([await press(), outgoing().length]).toEqual([true, 1]);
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
    // One question is left, so a plain reply answers it and closes the card.
    await write('Dana does');
    await press();
    expect(outgoing()[1]).toMatchObject({ request: { to: 'reply', options: { markDone: true } } });
    expect(pane.decision.pending).toEqual([]);
  });

  it('are open again once their message stopped', () => {
    const message = (more: Partial<Outgoing>) => ({
      id: 'm', cardId: 'card-1', ask: askOf(linked()), request: { to: 'decide', options: { decisions: [{ index: 1, choice: 'approve' }] } }, ...more,
    }) as unknown as Outgoing;
    const revisions = { 0: '2026-12-20T02:00:00.000Z' };
    const before = linked({ metadata: { answeredDecisions: { askMessageId: 'ask-1', items: { 0: { choice: 'hold', text: '', answeredAt: revisions[0] } }, revisions } } });
    const answered = (shown: InboxCard) => shown.metadata!.answeredDecisions;
    expect(answered(withAnswersOnTheirWay(before, [message({})]))).toEqual({
      askMessageId: 'ask-1', revisions,
      items: { 0: { choice: 'hold', text: '', answeredAt: revisions[0] }, 1: { choice: 'approve', text: '', answeredAt: '', onItsWay: true } },
    });
    expect(withAnswersOnTheirWay(before, [message({ stopped: true }), message({ cardId: 'card-2' })])).toBe(before);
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
    expect(cardToast.warning).toHaveBeenCalledWith('Nothing was sent', expect.objectContaining({ description: expect.stringContaining('Press Edit') }));
  });

  it('stays back when something was written since, until both are brought together', async () => {
    await show(one());
    await take();
    await stop();
    await write('And tell Dana.');
    expect([await take(), outgoing(), box()]).toEqual(['Not sent', [expect.objectContaining({ stopped: true })], { note: 'And tell Dana.', choices: [] }]);
    expect(cardToast.warning).toHaveBeenCalledWith('Nothing was sent', expect.objectContaining({ description: expect.stringContaining('Press Edit') }));
    await edit(outgoing()[0]);
    await press();
    expect(outgoing()).toMatchObject([{ request: { to: 'decide', options: { note: 'And tell Dana.', decisions: [{ index: 0, choice: 'default' }] } } }]);
  });

  it('waits behind another message that stopped, and so does its row', async () => {
    await show(one());
    await write('Which header?');
    await press();
    await stop();
    expect([await take(), row(), outgoing().map(({ request }) => request.to)]).toEqual(['Waiting', 'held', ['reply', 'decide']]);
    expect(cardToast.warning).toHaveBeenCalledWith('Waiting for an earlier message', expect.anything());
    // Its button says so until the message is gone.
    expect(pane.gone).toBe(0);
    await edit(outgoing()[1]);
    expect([pane.gone, outgoing().length]).toEqual([1, 1]);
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

  it('brings its files back while the page still has them, and says so when it does not', async () => {
    vi.spyOn(api, 'uploadFile').mockResolvedValue({ path: '/uploads/plan.pdf' } as never);
    await show(one());
    const file = new File(['plan'], 'plan.pdf');
    await on(() => pane.reply.addFiles([file]));
    await press();
    expect(outgoing()).toMatchObject([{ request: { message: 'See the attached files.', options: { attachments: [{ path: '/uploads/plan.pdf' }] } } }]);
    expect(pane.reply.files).toEqual([]);
    await edit(outgoing()[0]);
    expect([pane.reply.files, vi.mocked(cardToast.warning).mock.calls]).toEqual([[file], []]);
    await on(() => pane.reply.setFiles([]));
    // Sent by a page that was closed since.
    const { id: _, at, tries, nextAt, ...message } = { ...outgoing()[0], cardId: 'card-1', title: '', machine: 'Studio', ask: askOf(one()), text: '', draft: '{}',
      request: { to: 'reply' as const, message: 'See the attached files.', options: { expectedAskMessageId: 'ask-1', attachments: [{ path: '/uploads/old.pdf' }] } } };
    await on(() => send(message));
    await edit(outgoing()[0]);
    expect(vi.mocked(cardToast).warning).toHaveBeenCalledWith('Attach your files again', expect.objectContaining({ cardId: 'card-1' }));
  });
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
