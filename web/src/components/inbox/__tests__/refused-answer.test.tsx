import { act, Children, isValidElement, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { card as cardOf, installSessionStorage } from '@/components/composer/__tests__/card-harness';
import { OutgoingRows } from '@/components/chat/OutgoingRows';
import { DraftConfirmBar } from '@/components/composer/DraftConfirmBar';
import { LaterActivityNotice } from '@/components/composer/LaterActivityNotice';
import { PromptComposer } from '@/components/composer/PromptComposer';
import { DecisionPanel } from '@/components/decision/DecisionPanel';
import { DecisionRow } from '@/components/decision/DecisionRow';
import { hasDraft } from '@/components/decision/useDecisionDraft';
import { CardDetail } from '@/components/inbox/CardDetail';
import { byAttr, byType, click, findAll, hasAttr, mount, unmountAll } from '@/components/onboarding/__tests__/harness';
import { toast } from '@/components/liquid-glass/glass-toast';
import { CopyAction } from '@/components/rich/CopyAction';
import { api, ApiError } from '@/lib/api';
import { cardToast } from '@/lib/cardToast';
import { speaksAt } from '@/lib/dictation';
import { clearAllScopedDrafts, scopedDraftKey, setStagedCardAttachments, writeScopedDraft } from '@/lib/draft-store';
import { FluidProvider } from '@/lib/fluid-provider';
import { change, outgoing, take } from '@/lib/outgoing';
import { startSending } from '@/lib/sending';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';

// As in open-card.test.tsx: the suite runs under Node, so the pane runs with all its hooks and effects on a
// root with no host children, and the elements it returns are kept to read and to press.

const question = (ask: string, itemNumber: number): InboxCard['items'][number] =>
  ({ ask, defaultAction: 'Keep it', reversible: true, hasDefault: true, deadlinePkt: null, itemNumber }) as InboxCard['items'][number];

const asked = (ask: string, items = [question('Which colour for the header?', 1), question('Which logo?', 2)], extra: Partial<InboxCard> = {}) =>
  ({ ...cardOf('card-1', ask, items), metadata: {}, updatedAt: '2026-12-20T02:00:00.000Z', ...extra }) as InboxCard;

const snapshotOf = (card: InboxCard) => ({
  syncedAt: '2026-12-20T03:00:00.000Z', workspaces: [], cards: [card], trackers: [], workstreams: [], comms: [], health: [],
  subscriptions: [], projects: [], rules: [],
}) as unknown as DashboardSnapshot;

let root: Root | undefined;
let stop = () => {};
let view: ReactNode;
let show: (snapshot: DashboardSnapshot) => void;

function Pane({ first }: { first: InboxCard }) {
  const [snapshot, setSnapshot] = useState(() => snapshotOf(first));
  show = setSnapshot;
  view = CardDetail({
    card: snapshot.cards[0], snapshot, nowMs: Date.parse('2026-12-20T03:00:00.000Z'), workspaceLabel: null, threadCount: 1,
    threadFilterActive: false, onToggleThreadFilter: () => undefined, keysEnabled: false, onSnapshot: setSnapshot, onOpenHealth: () => undefined,
  });
  return null;
}

async function open(card: InboxCard) {
  root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
  await act(async () => root!.render(<Pane first={card} />));
  stop = startSending(show);
}

/** What the browser stored is all that a reload keeps. */
async function leave() {
  stop();
  if (root) await act(async () => root?.unmount());
  root = undefined;
  clearAllScopedDrafts();
}

function find<P>(type: unknown, node: ReactNode): P | null {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<{ children?: ReactNode }>(child)) continue;
    if ((child as ReactElement).type === type) return child.props as P;
    const found = find<P>(type, child.props.children);
    if (found) return found;
  }
  return null;
}

const questions = () => find<ComponentProps<typeof DecisionPanel>>(DecisionPanel, view)!;
const composer = () => find<ComponentProps<typeof PromptComposer>>(PromptComposer, view)!.reply;

async function type(index: number, text: string, note = '') {
  await act(async () => questions().state.setChoice(index, 'override'));
  await act(async () => questions().state.setText(index, text));
  if (note) await act(async () => composer().setNote(note));
}

/** What the server says to a message that it does not take. */
const refusal = (says: string, more: Partial<ApiError> = {}) =>
  Object.assign(new ApiError(says, 409), { outcome: { repeat: false, mayHaveArrived: false } }, more);
const stopped = (reason: string) =>
  act(async () => vi.waitFor(() => expect(outgoing()).toMatchObject([{ stopped: true, reason }]), { interval: 1 }));

/** Sends what is in the box. The server refuses it, and has the card as it is `now`. */
async function sendTo(now: InboxCard, says: string) {
  vi.spyOn(api, 'decideCard').mockRejectedValue(refusal(says));
  vi.spyOn(api, 'getSnapshot').mockResolvedValue(snapshotOf(now));
  await act(async () => questions().onSend());
  await stopped(says);
}
const edit = () => act(async () => find<ComponentProps<typeof OutgoingRows>>(OutgoingRows, view)!.onEdit!(outgoing()[0].id));
const box = () => ({ note: composer().note, rows: questions().state.draft.rows, line: composer().askChangedLine });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  installSessionStorage();
  vi.spyOn(api, 'getThreadMessages').mockResolvedValue({ messages: [] } as never);
  vi.spyOn(cardToast, 'error').mockReturnValue('error');
});

afterEach(async () => {
  await unmountAll();
  await leave();
  for (const { id } of outgoing()) take(id);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const MOVED = 'The ask changed or closed before dispatch. Refresh first.';

describe('an answer that the server refuses', () => {
  it('waits under its conversation when the agent asked again meanwhile, and Edit brings its words back', async () => {
    await open(asked('ask-a'));
    await type(1, 'Keep the old logo.', 'And tell Dana.');
    await sendTo(asked('ask-b', [question('Which font?', 1)]), MOVED);
    expect(box()).toEqual({ note: '', rows: {}, line: null });
    await act(async () => composer().setNote('The font can stay.'));
    await edit();
    expect(box()).toEqual({ note: '2. Keep the old logo.\nAnd tell Dana.\n\nThe font can stay.', rows: {}, line: 'text' });
    expect([outgoing(), vi.mocked(api.decideCard).mock.calls.length]).toEqual([[], 1]);
  });

  it('is still there after a reload, with the number of its question', async () => {
    await open(asked('ask-a'));
    await type(1, 'Keep the old logo.');
    const next = asked('ask-b', [question('Which font?', 1)]);
    await sendTo(next, MOVED);
    await leave();
    await open(next);
    await edit();
    expect(box()).toEqual({ note: '2. Keep the old logo.', rows: {}, line: 'text' });
    expect(api.decideCard).toHaveBeenCalledTimes(1);
  });

  it('goes back to the questions that still wait, and leaves the answer of another window alone', async () => {
    await open(asked('ask-a'));
    await type(0, 'Dark green.');
    await type(1, 'Keep the old logo.');
    const at = '2026-12-20T02:30:00.000Z';
    await sendTo(asked('ask-a', undefined, {
      metadata: { answeredDecisions: { askMessageId: 'ask-a', items: { 0: { choice: 'default', text: '', answeredAt: at } }, revisions: { 0: at } } },
    }), 'Item 1 was already answered in another tab.');
    await edit();
    // The ask is the same, so no line says that it changed.
    expect(box()).toEqual({ note: '1. Dark green.', rows: { 1: expect.objectContaining({ choice: 'override', text: 'Keep the old logo.' }) }, line: null });
  });

  it('gives way to a "Not now" with another day, which goes out with the day that was picked last', async () => {
    const one = asked('ask-day', [question('Which colour for the header?', 1)]);
    const put = (until: string) => [{
      index: 0, choice: 'hold' as const, until, expectedAsk: 'Which colour for the header?', expectedContext: '', expectedPriorAnsweredAt: null,
    }];
    const decide = vi.spyOn(api, 'decideCard').mockRejectedValueOnce(refusal(MOVED));
    vi.spyOn(api, 'getSnapshot').mockResolvedValue(snapshotOf(one));
    await open(one);
    await act(async () => void questions().onSendSelections(put('2026-12-28')));
    await stopped(MOVED);
    decide.mockResolvedValueOnce({ ok: true, messageId: 'm2', askSuperseded: false, allResolved: false, dispatchedMessage: '', snapshot: snapshotOf(one) });
    await act(async () => void questions().onSendSelections(put('2026-12-29')));
    await act(async () => vi.waitFor(() => expect(decide).toHaveBeenCalledTimes(2), { interval: 1 }));
    expect(decide.mock.calls.map(([, { decisions }]) => decisions)).toEqual([put('2026-12-28'), put('2026-12-29')]);
    await act(async () => vi.waitFor(() => expect(outgoing()).toEqual([]), { interval: 1 }));
  });
});

describe('the defaults, taken at one press', () => {
  // The server refuses one without the words that were on the page, once the agent has changed them.
  it('go out with all that the person saw of the question, and its row says that the answer is on its way', async () => {
    let refuse = () => {};
    const decide = vi.spyOn(api, 'decideCard').mockImplementation(() => new Promise((_, reject) => { refuse = () => reject(refusal(MOVED)); }));
    const first = asked('ask-a', [{ ...question('Which colour for the header?', 1), context: 'The shop opens in spring.' }]);
    vi.spyOn(api, 'getSnapshot').mockResolvedValue(snapshotOf(first));
    await open(first);
    const panel = await mount(() => DecisionPanel(questions()));
    const { row, onAnswer } = byType(panel.view(), DecisionRow) as unknown as ComponentProps<typeof DecisionRow>;
    await act(async () => onAnswer(row.presses[0]));
    await act(async () => vi.waitFor(() => expect(decide).toHaveBeenCalledTimes(1), { interval: 1 }));
    expect(decide.mock.calls[0][1].decisions).toEqual([{
      index: 0, choice: 'default', expectedDefaultAction: 'Keep it', expectedAsk: 'Which colour for the header?',
      expectedContext: 'The shop opens in spring.', expectedPriorAnsweredAt: null,
    }]);
    expect(questions().state.rows[0].answered).toMatchObject({ choice: 'default', onItsWay: true });
    refuse();
    await stopped(MOVED);
    expect(questions().state.rows[0].answered).toBeNull();
  });

  it('go out for all questions only while no answer of the person stands in one of them', async () => {
    const panel = () => renderToStaticMarkup(<FluidProvider><DecisionPanel {...questions()} /></FluidProvider>);
    await open(asked('ask-a', ['Which colour for the header?', 'Which logo?', 'Which font?'].map((ask, at) => question(ask, at + 1))));
    expect(panel()).toContain('data-approve-defaults');
    await type(1, 'Keep the old logo.');
    // Another press closes the field and keeps what stands in it.
    await act(async () => questions().state.setChoice(1, 'override'));
    expect(questions().state.draft.rows['1']).toMatchObject({ choice: null, text: 'Keep the old logo.' });
    expect(panel()).not.toContain('data-approve-defaults');
    // The button is still there, and only chooses the others.
    expect(panel()).toMatch(/data-safe-defaults[^>]*>.*Approve all defaults/);
    const mounted = await mount(() => DecisionPanel(questions()));
    await click(byAttr(mounted.view(), 'data-safe-defaults')!);
    expect(Object.entries(questions().state.draft.rows).map(([index, { choice }]) => [index, choice])).toEqual([['0', 'default'], ['1', null], ['2', 'default']]);
  });

  it('stages instead of sending at once when a note, file, or lane is in the composer', async () => {
    const one = asked('ask-dirty-1', [question('Which colour for the header?', 1)]);
    await open(one);
    for (const extra of [{ hasNote: true }, { fileCount: 1 }, { lane: 'max' as const }]) {
      const mounted = await mount(() => DecisionPanel({ ...questions(), ...extra }));
      expect(byType(mounted.view(), DecisionRow).atOnce).toBe(false);
      await unmountAll();
    }
    await leave();
    const two = asked('ask-dirty-2');
    await open(two);
    for (const extra of [{ hasNote: true }, { fileCount: 1 }, { lane: 'max' as const }]) {
      const html = renderToStaticMarkup(<FluidProvider><DecisionPanel {...questions()} {...extra} /></FluidProvider>);
      expect(html).not.toContain('data-approve-defaults');
      expect(html).toContain('data-safe-defaults');
    }
  });

  it('stages it too while the person dictates for the reply box, and Send waits for the words and takes them along', async () => {
    const warn = vi.spyOn(cardToast, 'warning').mockReturnValue('warn');
    const one = asked('ask-voice', [question('Which colour for the header?', 1)]);
    const decide = vi.spyOn(api, 'decideCard').mockResolvedValue({ ok: true, messageId: 'm1', askSuperseded: false, allResolved: true, dispatchedMessage: '', snapshot: snapshotOf(one) });
    await open(one);
    const goesAtOnce = async () => {
      const { atOnce } = byType((await mount(() => DecisionPanel(questions()))).view(), DecisionRow);
      await unmountAll();
      return atOnce;
    };
    expect(await goesAtOnce()).toBe(true);
    let written = () => {};
    await act(async () => { written = speaksAt(one.id); });
    expect(await goesAtOnce()).toBe(false);
    await act(async () => questions().state.setChoice(0, 'default'));
    await act(async () => questions().onSend());
    expect([warn.mock.calls.map(([title]) => title), outgoing()]).toEqual([['Your recording is not text yet'], []]);
    await act(async () => {
      written();
      composer().setNote('And tell Dana.');
    });
    await act(async () => questions().onSend());
    await act(async () => vi.waitFor(() => expect(decide).toHaveBeenCalledTimes(1), { interval: 1 }));
    expect(decide.mock.calls[0][1]).toMatchObject({ note: 'And tell Dana.', decisions: [{ index: 0, choice: 'default' }] });
  });

  it('drops a stopped multi-question default once another question is answered elsewhere, and never bypasses Not confirmed or a lane', async () => {
    const decide = vi.spyOn(api, 'decideCard').mockRejectedValueOnce(refusal(MOVED));
    const two = asked('ask-two');
    const at = '2026-12-20T02:30:00.000Z';
    const oneLeft = asked('ask-two', undefined, {
      metadata: {
        answeredDecisions: {
          askMessageId: 'ask-two',
          items: { 0: { choice: 'default', text: 'Keep it', answeredAt: at } },
          revisions: { 0: at },
        },
      },
    });
    vi.spyOn(api, 'getSnapshot').mockResolvedValue(snapshotOf(oneLeft));
    await open(two);
    // Queue M1 ([0, 1]) via Approve all defaults; it fails with 409 and stops, and question 0 is now answered.
    const first = [0, 1].map((index) => ({
      index, choice: 'default' as const, expectedDefaultAction: 'Keep it',
      expectedAsk: two.items[index].ask, expectedContext: '', expectedPriorAnsweredAt: null,
    }));
    await act(async () => void questions().onSendSelections(first));
    await stopped(MOVED);
    await act(async () => show(snapshotOf(oneLeft)));

    // Now only question 1 is open; pressing Approve default drops dead M1 and sends M2 ([1]) right away.
    decide.mockResolvedValueOnce({ ok: true, messageId: 'm2', askSuperseded: false, allResolved: true, dispatchedMessage: '', snapshot: snapshotOf(oneLeft) });
    const remaining = [{
      index: 1, choice: 'default' as const, expectedDefaultAction: 'Keep it',
      expectedAsk: two.items[1].ask, expectedContext: '', expectedPriorAnsweredAt: null,
    }];
    let stands: string | undefined;
    await act(async () => { stands = await questions().onSendSelections(remaining); });
    expect(stands).toBeUndefined();
    await act(async () => vi.waitFor(() => expect(decide).toHaveBeenCalledTimes(2), { interval: 1 }));
    expect(decide.mock.calls[1][1].decisions).toEqual(remaining);
    expect(outgoing()).toEqual([]);

    // When M1 stopped with mayHaveArrived, pressing Approve default on question 1 warns and returns Not confirmed.
    await leave();
    const warn = vi.spyOn(cardToast, 'warning').mockReturnValue('warn');
    const uncertain = Object.assign(new ApiError('Timed out', 504), { outcome: { repeat: false, mayHaveArrived: true } });
    decide.mockRejectedValueOnce(uncertain);
    await open(two);
    await act(async () => void questions().onSendSelections(first));
    await stopped('Timed out');
    await act(async () => show(snapshotOf(oneLeft)));
    await act(async () => { stands = await questions().onSendSelections(remaining); });
    expect(stands).toBe('Not confirmed');
    expect(warn).toHaveBeenCalled();
    expect(outgoing()).toHaveLength(1);
    expect(decide).toHaveBeenCalledTimes(3);
  });

  it('chooses Done with the D key on a task row, and chooses nothing on a plain question', async () => {
    vi.stubGlobal('requestAnimationFrame', () => 0);
    const events = new EventTarget();
    Object.assign(window, {
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
      dispatchEvent: events.dispatchEvent.bind(events),
    });
    const bare = { defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null };
    const tasks = asked('ask-tasks', [
      { ...bare, ask: 'File the winter grant tonight: https://grants.example/apply', itemNumber: 1 },
      { ...bare, ask: 'Which account should the receipt go to?', itemNumber: 2 },
    ]);
    await open(tasks);
    await mount(() => DecisionPanel({ ...questions(), keysEnabled: true }));
    await act(async () => {
      events.dispatchEvent(Object.assign(new Event('keydown'), { key: '1', preventDefault() {} }));
    });
    await act(async () => {
      events.dispatchEvent(Object.assign(new Event('keydown'), { key: 'd', preventDefault() {} }));
    });
    expect(questions().state.draft.rows['0']?.choice).toBe('done');
    await act(async () => {
      events.dispatchEvent(Object.assign(new Event('keydown'), { key: '2', preventDefault() {} }));
    });
    await act(async () => {
      events.dispatchEvent(Object.assign(new Event('keydown'), { key: 'd', preventDefault() {} }));
    });
    expect(questions().state.draft.rows['1']?.choice ?? null).toBeNull();
  });
});

describe('a card that closed before its text was sent', () => {
  const closed = (more: Partial<InboxCard> = {}) => snapshotOf(asked('ask-a', undefined, { status: 'done', resolutionNote: 'answered_in_t3', ...more }));
  /** What the bar of a card that is not open says of the box, and the text that it gives for copying. */
  const bar = () => {
    const { children } = byAttr(view, 'data-reopen-bar');
    const [copy] = findAll(children, (el) => el.type === CopyAction);
    return [hasAttr(children, 'data-not-sent-here') ? byAttr(children, 'data-not-sent-here').children : null, copy ? (copy.props.getText as () => string)() : null];
  };

  it('says so, and gives the text for copying', async () => {
    await open(asked('ask-a'));
    await type(1, 'Keep the old logo.', 'And tell Dana.');
    expect(hasAttr(view, 'data-reopen-bar')).toBe(false);
    await act(async () => show(closed()));
    expect(bar()).toEqual(['Your text was not sent.', '2. Keep the old logo.\nAnd tell Dana.']);
    // A card that is put off keeps its choices and note, also when the note is edited while snoozed.
    const snoozed = asked('ask-a', undefined, { status: 'snoozed', resolutionNote: null });
    await act(async () => show(snapshotOf(snoozed)));
    expect(bar()).toEqual([null, null]);
    expect([composer().askChangedLine, hasDraft(snoozed)]).toEqual([null, true]);
    await act(async () => composer().setNote('And tell Dana today.'));
    // Its answers stand by their questions again when it is opened, without claiming the ask changed.
    await act(async () => show(snapshotOf(asked('ask-a'))));
    expect(box()).toEqual({ note: 'And tell Dana today.', rows: { 1: expect.objectContaining({ text: 'Keep the old logo.' }) }, line: null });
  });

  it('says so and offers Copy when an outbound draft was edited before closing', async () => {
    const draftCard = asked('ask-a', [], { kind: 'outbound_draft', metadata: { draftBody: 'Thursday works.', draftContact: 'Dana Reyes', draftChannel: 'email' } });
    writeScopedDraft(scopedDraftKey(draftCard.workspace, 'card-draft', draftCard.id), 'Friday works instead.', 'old');
    await open({ ...draftCard, status: 'done', resolutionNote: 'comms_closed' });
    expect(bar()).toEqual(['Your changes to this draft are still here.', 'Friday works instead.']);
  });

  it('says when it may have arrived all the same, and names files', async () => {
    await open(asked('ask-a'));
    await type(1, 'Keep the old logo.');
    await sendTo(asked('ask-a'), MOVED);
    await act(async () => void change(outgoing()[0].id, (message) => ({ ...message, mayHaveArrived: true })));
    await act(async () => show(snapshotOf(asked('ask-b'))));
    await edit();
    await act(async () => show(closed({ askMessageId: 'ask-b' })));
    expect(bar()).toEqual(['Your text may already have reached the agent.', '2. Keep the old logo.']);
    await act(async () => composer().setNote(''));
    await act(async () => setStagedCardAttachments('card-1', { ask: null, files: [new File([''], 'a.png'), new File([''], 'b.png')], uploads: {}, lane: null }));
    expect(bar()).toEqual(['Your files were not sent.', null]);
    await act(async () => setStagedCardAttachments('card-1', { ask: null, files: [], uploads: {}, lane: 'max' }));
    expect(bar()).toEqual([null, null]);
  });
});

describe('Done with text in the box', () => {
  it('says where the text is', async () => {
    vi.spyOn(api, 'setCardStatus').mockResolvedValue({ snapshot: snapshotOf(asked('ask-a', undefined, { status: 'done', resolutionNote: 'marked_done_in_inbox' })) } as never);
    await open(asked('ask-a'));
    await act(async () => composer().setNote('And tell Dana.'));
    await act(async () => (byAttr(view, 'data-action', 'done').onClick as () => void)());
    expect(toast.toasts()[0]).toMatchObject({ title: 'Closed', description: 'What you wrote is kept under “Not sent”.' });
  });
});

describe('a change to a draft that something came after', () => {
  const draft = asked('ask-a', [], { kind: 'outbound_draft', metadata: { draftBody: 'Thursday works.', draftContact: 'Dana Reyes', draftChannel: 'email' } });
  const laterActivity = { reason: 'user' as const, messageId: 't3-later', excerpt: 'Any news?', at: null };
  const says = 'Something happened in this thread after this draft. Nothing was sent to T3.';
  const notice = () => find<ComponentProps<typeof LaterActivityNotice>>(LaterActivityNotice, view);
  const bar = () => find<ComponentProps<typeof DraftConfirmBar>>(DraftConfirmBar, view)!;

  it('waits on its card, which cannot be confirmed before it is through', async () => {
    let refuse = () => {};
    const reply = vi.spyOn(api, 'replyCard').mockImplementation(() =>
      new Promise((_, reject) => { refuse = () => reject(refusal(says, { laterActivity })); }));
    vi.spyOn(api, 'getSnapshot').mockResolvedValue(snapshotOf(draft));
    vi.spyOn(cardToast, 'success').mockReturnValue('success');
    const confirmable = () => !bar().disabled;
    await open(draft);
    await act(async () => composer().setNote('Shorter, please.'));
    expect([confirmable(), notice()]).toEqual([true, null]);

    await act(async () => void composer().submit());
    expect([confirmable(), notice()]).toEqual([false, null]);
    refuse();
    await stopped(says);
    expect([confirmable(), notice()?.activity]).toEqual([true, laterActivity]);
    // One that was written after it waits for the person too.
    await act(async () => composer().setNote('And warmer.'));
    await act(async () => void composer().submit());
    expect([outgoing().length, confirmable()]).toEqual([2, true]);
    await act(async () => void take(outgoing()[1].id));
    await act(async () => void notice()!.onDontSend());
    expect([composer().note, outgoing(), notice()]).toEqual(['Shorter, please.', [], null]);

    await act(async () => void composer().submit());
    refuse();
    await stopped(says);
    reply.mockResolvedValue({ ok: true, messageId: 't3-reply', askSuperseded: false, dispatchedMessage: '', snapshot: snapshotOf(draft) });
    await act(async () => void notice()!.onSendAnyway());
    await act(async () => vi.waitFor(() => expect(outgoing()).toEqual([]), { interval: 1 }));
    expect(reply.mock.calls.map(([, message, { sendAnyway }]) => [message, sendAnyway])).toEqual([
      ['Shorter, please.', undefined], ['Shorter, please.', undefined], ['Shorter, please.', 't3-later'],
    ]);
    expect(notice()).toBeNull();
  });

  it('also keeps the person from saying that they sent the draft', async () => {
    const reply = vi.spyOn(api, 'replyCard').mockRejectedValue(refusal(says, { laterActivity }));
    vi.spyOn(api, 'getSnapshot').mockResolvedValue(snapshotOf(draft));
    await open(draft);
    await act(async () => { await Promise.resolve(bar().onConfirm()).catch(() => undefined); });
    expect(notice()).toMatchObject({ mode: 'send', activity: laterActivity, sendDisabled: false });
    reply.mockReturnValue(new Promise(() => {}));
    await act(async () => composer().setNote('Shorter, please.'));
    await act(async () => void composer().submit());
    expect(notice()).toMatchObject({ mode: 'send', sendDisabled: true });
    await act(async () => void notice()!.onSendAnyway());
    expect(reply.mock.calls.map(([, message]) => message)).toEqual(['Confirmed sent.', 'Shorter, please.']);
  });
});
