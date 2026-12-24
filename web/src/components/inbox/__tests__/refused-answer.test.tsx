import { act, Children, isValidElement, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { card as cardOf, installSessionStorage } from '@/components/composer/__tests__/card-harness';
import { PromptComposer } from '@/components/composer/PromptComposer';
import { clearAllCardOutboxes, getCardOutboxItems, resetOutboxMemoryForTest } from '@/components/composer/useMessageQueue';
import { DecisionPanel } from '@/components/decision/DecisionPanel';
import { CardDetail } from '@/components/inbox/CardDetail';
import { api, ApiError } from '@/lib/api';
import { clearAllScopedDrafts } from '@/lib/draft-store';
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
  await leave();
  clearAllCardOutboxes();
  clearAllScopedDrafts();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const MOVED = 'The ask changed or closed before dispatch. Refresh first.';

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
    reply.mockRejectedValueOnce(new ApiError('This card updated with a newer ask.', 409, true, true));
    vi.spyOn(api, 'getSnapshot').mockResolvedValue(snapshotOf(asked('ask-a', [])));
    await act(async () => composer().retryUnconfirmed());
    expect(reply).toHaveBeenCalledTimes(2);
    expect(composer().unconfirmed).toBeNull();
    expect(composer().note).toBe('Blue, and make it bold.');
    expect(composer().askChangedLine).toBe('reply');
  });
});
