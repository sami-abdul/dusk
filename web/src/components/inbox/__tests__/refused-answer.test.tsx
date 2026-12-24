import { act, Children, isValidElement, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { card as cardOf, installSessionStorage } from '@/components/composer/__tests__/card-harness';
import { OutgoingRows } from '@/components/chat/OutgoingRows';
import { DraftConfirmBar } from '@/components/composer/DraftConfirmBar';
import { LaterActivityNotice } from '@/components/composer/LaterActivityNotice';
import { PromptComposer } from '@/components/composer/PromptComposer';
import { DecisionPanel } from '@/components/decision/DecisionPanel';
import { hasDraft } from '@/components/decision/useDecisionDraft';
import { CardDetail } from '@/components/inbox/CardDetail';
import { byAttr, findAll, hasAttr } from '@/components/onboarding/__tests__/harness';
import { toast } from '@/components/liquid-glass/glass-toast';
import { CopyAction } from '@/components/rich/CopyAction';
import { api, ApiError } from '@/lib/api';
import { cardToast } from '@/lib/cardToast';
import { clearAllScopedDrafts, scopedDraftKey, setStagedCardAttachments, writeScopedDraft } from '@/lib/draft-store';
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
    expect(toast.toasts()[0]).toMatchObject({ title: 'Marked done', description: 'What you wrote is kept under “Not sent”.' });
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
