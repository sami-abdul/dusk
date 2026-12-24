import { act, Children, isValidElement, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { card as cardOf, installSessionStorage } from '@/components/composer/__tests__/card-harness';
import { OptimisticChatRows } from '@/components/chat/OptimisticChatRows';
import { PromptComposer } from '@/components/composer/PromptComposer';
import { clearAllCardOutboxes, getCardOutboxItems, resetOutboxMemoryForTest } from '@/components/composer/useMessageQueue';
import { DecisionPanel } from '@/components/decision/DecisionPanel';
import { DecisionRow } from '@/components/decision/DecisionRow';
import { CardDetail } from '@/components/inbox/CardDetail';
import { toast } from '@/components/liquid-glass/glass-toast';
import { byType, mount, unmountAll } from '@/components/onboarding/__tests__/harness';
import { api, ApiError } from '@/lib/api';
import { clearAllScopedDrafts } from '@/lib/draft-store';
import { FluidProvider } from '@/lib/fluid-provider';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';

// As in open-card.test.tsx: the suite runs under Node, so the pane runs with all its hooks and effects on a
// root with no host children, and the elements it returns are kept to read and to press.

const question = (ask: string, itemNumber: number): InboxCard['items'][number] =>
  ({ ask, defaultAction: 'Keep it', reversible: true, hasDefault: true, deadlinePkt: null, itemNumber }) as InboxCard['items'][number];

const asked = (ask: string, items = [question('Which colour for the header?', 1), question('Which logo?', 2)], extra: Partial<InboxCard> = {}) =>
  ({ ...cardOf('card-1', ask, items), metadata: {}, updatedAt: '2026-12-20T02:00:00.000Z', ...extra }) as InboxCard;

const snapshotOf = (card: InboxCard) => ({
  syncedAt: '2026-12-20T03:00:00.000Z', workspaces: [], cards: [card], trackers: [], workstreams: [], comms: [], health: [],
  subscriptions: [], projects: [], rules: [], lanes: true,
}) as unknown as DashboardSnapshot;

let root: Root | undefined;
let view: ReactNode;
let receive: (card: InboxCard) => void;

function Pane({ first }: { first: InboxCard }) {
  const [snapshot, setSnapshot] = useState(() => snapshotOf(first));
  receive = (card) => setSnapshot(snapshotOf(card));
  view = CardDetail({
    card: snapshot.cards[0], snapshot, nowMs: Date.parse('2026-12-20T03:00:00.000Z'), workspaceLabel: null, threadCount: 1,
    threadFilterActive: false, onToggleThreadFilter: () => undefined, keysEnabled: false, onSnapshot: setSnapshot, onOpenHealth: () => undefined,
  });
  return null;
}

async function open(card: InboxCard) {
  root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
  await act(async () => root!.render(<Pane first={card} />));
}

async function leave() {
  if (root) await act(async () => root?.unmount());
  root = undefined;
}

/** A reload keeps the browser's session storage and nothing else. */
async function reload(card: InboxCard) {
  await leave();
  resetOutboxMemoryForTest();
  await open(card);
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

const refuse = (message: string) => vi.spyOn(api, 'decideCard').mockRejectedValue(new ApiError(message, 409, true, true));

/** After a refusal the page looks at the card again. That look ends when the test says so. */
function look() {
  const looks: { sees: (snapshot: DashboardSnapshot) => void; fails: (reason: Error) => void }[] = [];
  vi.spyOn(api, 'getSnapshot').mockImplementation(() => new Promise((sees, fails) => void looks.push({ sees, fails })));
  return {
    shows: (card: InboxCard) => act(async () => looks.forEach(({ sees }) => sees(snapshotOf(card)))),
    breaks: () => act(async () => looks.forEach(({ fails }) => fails(new Error('No answer')))),
  };
}
const send = () => act(async () => questions().onSend());

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  installSessionStorage();
  vi.spyOn(api, 'getThreadMessages').mockResolvedValue({ messages: [] } as never);
});

afterEach(async () => {
  await unmountAll();
  await leave();
  clearAllCardOutboxes();
  clearAllScopedDrafts();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const MOVED = 'This question changed or was closed meanwhile. Look at it again before you send.';

describe('an answer that the server refuses', () => {
  it('stays with the person when the agent asked again meanwhile', async () => {
    await open(asked('ask-a'));
    await type(1, 'Keep the old logo.', 'And tell Dana.');
    refuse(MOVED);
    const seen = look();
    await send();
    expect(api.decideCard).toHaveBeenCalledTimes(1);
    await seen.shows(asked('ask-b'));
    expect(composer().note).toBe('2. Keep the old logo.\nAnd tell Dana.');
    expect(composer().askChangedLine).toBe('text');
    expect(questions().state.draft.rows).toEqual({});
    expect(getCardOutboxItems('card-1')).toEqual([]);
  });

  it('stays too when the page shows the newer ask before it has looked again', async () => {
    await open(asked('ask-a'));
    await type(1, 'Keep the old logo.', 'And tell Dana.');
    refuse(MOVED);
    const seen = look();
    await send();
    await act(async () => receive(asked('ask-b', [question('Which font?', 1)])));
    await act(async () => composer().setNote('The font can stay.'));
    await seen.shows(asked('ask-b', [question('Which font?', 1)]));
    expect(composer().note).toBe('2. Keep the old logo.\nAnd tell Dana.\n\nThe font can stay.');
    expect(composer().askChangedLine).toBe('text');
  });

  it('stays on a card that was closed meanwhile', async () => {
    await open(asked('ask-a'));
    await type(1, 'Keep the old logo.', 'And tell Dana.');
    refuse('Card is already done');
    const seen = look();
    await send();
    await seen.shows(asked('ask-a', undefined, { status: 'done' }));
    expect(composer().note).toBe('2. Keep the old logo.\nAnd tell Dana.');
  });

  it('keeps the words for a question that another window answered, and says where they are', async () => {
    await open(asked('ask-a'));
    await type(0, 'Dark green.');
    await type(1, 'Keep the old logo.');
    refuse('Item 1 was already answered in another tab.');
    const seen = look();
    await send();
    const at = '2026-12-20T02:30:00.000Z';
    await seen.shows(asked('ask-a', undefined, {
      metadata: { answeredDecisions: { askMessageId: 'ask-a', items: { 0: { choice: 'default', text: '', answeredAt: at } }, revisions: { 0: at } } },
    }));
    expect(composer().note).toBe('1. Dark green.');
    expect(questions().state.draft.rows['1']).toMatchObject({ choice: 'override', text: 'Keep the old logo.' });
    // The ask is the same, so no line says that it changed. The notice names the reply box.
    expect(composer().askChangedLine).toBeNull();
    expect(JSON.stringify(view, (key, value) => (/^_|^type$/.test(key) ? undefined : value))).toContain('What you wrote is in the reply box.');
  });

  it('survives a reload before the page has looked again', async () => {
    await open(asked('ask-a'));
    await type(1, 'Keep the old logo.', 'And tell Dana.');
    const decide = refuse(MOVED);
    look();
    await send();
    const seen = look();
    await reload(asked('ask-a'));
    await seen.shows(asked('ask-b'));
    expect(composer().note).toBe('2. Keep the old logo.\nAnd tell Dana.');
    expect(decide).toHaveBeenCalledTimes(1);
  });

  it('keeps the number of its question when the page is loaded again once the agent has asked something else', async () => {
    await open(asked('ask-a'));
    await type(1, 'Keep the old logo.');
    refuse(MOVED);
    look();
    await send();
    const seen = look();
    const next = asked('ask-b', [question('Which font?', 1)]);
    await reload(next);
    await seen.shows(next);
    expect(composer().note).toBe('2. Keep the old logo.');
  });

  it('is back in its place when the page cannot look again', async () => {
    await open(asked('ask-a'));
    await type(1, 'Keep the old logo.', 'And tell Dana.');
    refuse(MOVED);
    const seen = look();
    await send();
    await seen.breaks();
    expect(questions().state.draft.rows['1']).toMatchObject({ choice: 'override', text: 'Keep the old logo.' });
    expect(composer().note).toBe('And tell Dana.');
    expect(getCardOutboxItems('card-1')).toEqual([]);
  });

  it('comes back from a reply that was sent again after it was not confirmed', async () => {
    await open(asked('ask-a', []));
    await act(async () => composer().setNote('Blue, and make it bold.'));
    const reply = vi.spyOn(api, 'replyCard').mockRejectedValueOnce(new ApiError('T3 did not answer in time', 504, true));
    await act(async () => void (await composer().submit()));
    expect(composer().unconfirmed).not.toBeNull();
    expect(composer().note).toBe('');
    reply.mockRejectedValueOnce(new ApiError('The agent asks something new on this card. Look at it before you send.', 409, true, true));
    vi.spyOn(api, 'getSnapshot').mockResolvedValue(snapshotOf(asked('ask-a', [])));
    await act(async () => composer().retryUnconfirmed());
    expect(reply).toHaveBeenCalledTimes(2);
    expect(composer().unconfirmed).toBeNull();
    expect(composer().note).toBe('Blue, and make it bold.');
    expect(composer().askChangedLine).toBe('reply');
  });
});

describe('the default of the only question, taken at one press', () => {
  // The dock counts how long a send takes.
  beforeEach(() => void Object.assign(window, { setInterval, clearInterval }));

  const one = asked('ask-a', [question('Which colour for the header?', 1)]);
  const TAKES = [{
    index: 0, choice: 'default' as const, expectedDefaultAction: 'Keep it', expectedAsk: 'Which colour for the header?', expectedContext: '',
    expectedPriorAnsweredAt: null,
  }];
  /** Presses the button. What it says at the end stands in `says`, and is empty as long as the answer is on its way. */
  async function take() {
    const press = { says: '' };
    await act(async () => void questions().onSendSelections(TAKES).then((stands) => { press.says = stands ?? 'Sent'; }));
    return press;
  }
  const queue = () => getCardOutboxItems('card-1').map(({ delivery, payload }) => [delivery, payload.kind]);
  const down = new ApiError('T3 is not running', 503, true, true);
  /** Edit, Retry or the cross on a message under the conversation. */
  const rows = () => find<ComponentProps<typeof OptimisticChatRows>>(OptimisticChatRows, view)!;
  /** Answers of the server, each given when the test says so. */
  function server() {
    const answers: { takes: () => Promise<void>; refuses: (reason: Error) => Promise<void> }[] = [];
    const decide = vi.spyOn(api, 'decideCard').mockImplementation(() => new Promise((done, fails) => void answers.push({
      takes: () => act(async () => done({ allResolved: true, snapshot: snapshotOf(one), messageId: 'message-1', dispatchedMessage: 'Go with your default: Keep it' } as never)),
      refuses: (reason) => act(async () => fails(reason)),
    })));
    return { answers, ids: () => decide.mock.calls.map(([, { clientRequestId }]) => clientRequestId) };
  }

  it('says that it is sent once it is out, and not when it only stands in the queue', async () => {
    const { answers, ids } = server();
    await open(one);
    const press = await take();
    expect([press.says, getCardOutboxItems('card-1').map(({ delivery }) => delivery)]).toEqual(['', ['sending']]);
    await answers[0].takes();
    expect([press.says, ids().length]).toEqual(['Sent', 1]);
  });

  it('names all that the person saw of the question, since the server refuses it without that once the agent changed the words', async () => {
    server();
    await open({ ...one, items: [{ ...one.items[0], context: 'The shop opens in spring.' }] });
    const panel = await mount(() => DecisionPanel(questions()));
    const { row, onAnswer } = byType(panel.view(), DecisionRow) as unknown as ComponentProps<typeof DecisionRow>;
    await act(async () => onAnswer(row.presses[0]));
    expect(vi.mocked(api.decideCard).mock.calls[0][1].decisions).toEqual([{ ...TAKES[0], expectedContext: 'The shop opens in spring.' }]);
  });

  it('goes out once however often it is pressed after it failed', async () => {
    const { answers, ids } = server();
    await open(one);
    for (const attempt of [0, 1]) {
      const press = await take();
      await answers[attempt].refuses(down);
      expect(press.says).toBe('Not sent');
      expect(getCardOutboxItems('card-1').map(({ delivery }) => delivery)).toEqual(['failed']);
    }
    const last = await take();
    await answers[2].takes();
    expect(last.says).toBe('Sent');
    // One message under one ID, so the server can never take it for two.
    expect([ids().length, new Set(ids()).size]).toEqual([3, 1]);
    expect(getCardOutboxItems('card-1').filter(({ delivery }) => delivery !== 'sent')).toEqual([]);
  });

  it('does not say that it was not sent when it may have arrived, and sends nothing again by itself', async () => {
    const { answers, ids } = server();
    // On a card of its own, since the page remembers such an answer for as long as it is open.
    await open({ ...one, id: 'card-late' });
    const first = await take();
    await answers[0].refuses(new ApiError('T3 did not answer in time', 504, true));
    expect(first.says).toBe('Not confirmed');
    const second = await take();
    expect([second.says, ids().length]).toEqual(['Not confirmed', 1]);
  });

  it('is back in its row, chosen, when the server refuses it, and so is the lane that went with it', async () => {
    const { answers } = server();
    const seen = look();
    await open(one);
    await act(async () => composer().setLane('max'));
    const press = await take();
    expect(composer().lane).toBeNull();
    await answers[0].refuses(new ApiError('Question 1 was answered or changed meanwhile.', 409, true, true));
    await seen.shows(one);
    expect(press.says).toBe('Not sent');
    expect(questions().state.draft.rows['0']).toMatchObject({ choice: 'default', baseDefaultAction: 'Keep it' });
    expect([getCardOutboxItems('card-1'), composer().lane]).toEqual([[], 'max']);
  });

  it('is no longer called not sent once the person took it out of the queue', async () => {
    const { answers } = server();
    await open(one);
    const press = await take();
    await answers[0].refuses(down);
    expect([press.says, questions().gone]).toEqual(['Not sent', 0]);
    await act(async () => rows().onCancelQueued(rows().items[0].id));
    expect([queue(), questions().gone]).toEqual([[], 1]);
  });

  it('waits behind an earlier message that was not sent, says so, and goes out after that one', async () => {
    const { answers, ids } = server();
    const told = vi.spyOn(toast, 'warning').mockReturnValue('toast-1');
    await open(one);
    await act(async () => composer().setNote('Which header do you mean?'));
    const reply = vi.spyOn(api, 'replyCard').mockRejectedValueOnce(down);
    await act(async () => void (await composer().submit()));
    for (const press of [await take(), await take()]) expect(press.says).toBe('Waiting');
    expect([queue(), ids()]).toEqual([[['failed', 'reply'], ['queued', 'decide']], []]);
    expect(told.mock.calls.map(([title]) => title)).toEqual(Array(2).fill('Waiting for an earlier message'));
    reply.mockResolvedValue({ snapshot: snapshotOf(one), messageId: 'message-0', dispatchedMessage: 'Which header do you mean?' } as never);
    await act(async () => rows().onRetry(rows().items[0].id));
    expect([reply.mock.calls.length, ids().length]).toEqual([2, 1]);
    await answers[0].takes();
    expect(queue()).toEqual([['sent', 'reply'], ['sent', 'decide']]);
  });

  it('does not go out without what was added to it after it failed, and does with it once they are brought together', async () => {
    const { answers, ids } = server();
    const told = vi.spyOn(toast, 'warning').mockReturnValue('toast-1');
    await open(one);
    await take();
    await answers[0].refuses(down);
    const logo = new File(['logo'], 'logo.png', { type: 'image/png' });
    vi.spyOn(api, 'uploadFile').mockResolvedValue({ path: '/files/logo.png' } as never);
    await act(async () => { composer().setNote('And tell Dana.'); composer().setLane('max'); composer().setFiles([logo]); });
    const press = await take();
    expect([press.says, ids().length, queue(), composer().note]).toEqual(['Not sent', 1, [['failed', 'decide']], 'And tell Dana.']);
    expect(told).toHaveBeenCalledWith('Nothing was sent', expect.objectContaining({ description: expect.stringContaining('Press Edit') }));
    await act(async () => rows().onEdit!(rows().items[0].id));
    expect([questions().state.draft.rows['0'].choice, composer().note, composer().lane, composer().files]).toEqual(['default', 'And tell Dana.', 'max', [logo]]);
    await send();
    expect(vi.mocked(api.decideCard).mock.calls.at(-1)![1]).toMatchObject({ note: 'And tell Dana.', lane: 'max', attachments: [{ path: '/files/logo.png' }] });
    await answers[1].takes();
    expect(queue()).toEqual([['sent', 'decide']]);
  });

  it('is not sent when the person takes it back before its turn', async () => {
    const { ids } = server();
    await open(one);
    await act(async () => composer().setNote('Which header do you mean?'));
    vi.spyOn(api, 'replyCard').mockImplementation(() => new Promise(() => undefined));
    await act(async () => void composer().submit());
    const press = await take();
    expect([press.says, queue()]).toEqual(['', [['sending', 'reply'], ['queued', 'decide']]]);
    await act(async () => rows().onCancelQueued(rows().items[1].id));
    expect([press.says, queue(), ids()]).toEqual(['Not sent', [['sending', 'reply']], []]);
  });

  it('goes out for all questions at one press only while no answer of the person stands in one of them', async () => {
    const panel = () => renderToStaticMarkup(<FluidProvider><DecisionPanel {...questions()} /></FluidProvider>);
    await open(asked('ask-a'));
    expect(panel()).toContain('data-approve-defaults');
    await type(1, 'Keep the old logo.');
    // Another press closes the field and keeps what stands in it.
    await act(async () => questions().state.setChoice(1, 'override'));
    expect(questions().state.draft.rows['1']).toMatchObject({ choice: null, text: 'Keep the old logo.' });
    expect(panel()).not.toContain('data-approve-defaults');
    // The button is still there, and only chooses them.
    expect(panel()).toMatch(/data-safe-defaults[^>]*>.*Approve all defaults/);
  });

  it('is the same message as the default that was chosen first and sent with Send', async () => {
    const { answers, ids } = server();
    await open(one);
    await act(async () => questions().state.setChoice(0, 'default'));
    await send();
    await answers[0].refuses(down);
    const press = await take();
    await answers[1].takes();
    expect([press.says, ids().length, new Set(ids()).size, queue()]).toEqual(['Sent', 2, 1, [['sent', 'decide']]]);
  });
});
