import { describe, expect, it } from 'vitest';
import { groupOf } from '@dusk/shared/groups';
import type { ChatMessage } from '@/components/chat/grouping';
import { agentState, askedOn, asksNothing, linkedCard } from '@/lib/card-request';
import type { InboxCard } from '@/lib/types';
import { withCard, withOwnWords } from '../request-chat';
import { ALONG, at, cardAtWork, dueCard, FIRST, messageCard, ORDER, ownAsk } from './request-builders';

const chat = (id: string, minute: number, text: string, more: Partial<ChatMessage> = {}): ChatMessage =>
  ({ id, side: 'in', sender: 'Agent', sentAt: at(minute), text, ...more });
const mine = (id: string, minute: number, text: string, more: Partial<ChatMessage> = {}) => chat(id, minute, text, { side: 'out', sender: 'You', ...more });
const lines = (messages: ChatMessage[]) => messages.map(({ id, side, text }) => `${side} ${id}: ${text}`);

describe('What words on a card are for', () => {
  it('is an agent on a card without a thread, and then what that agent asks', () => {
    const alert = dueCard({ kind: 'connector_alert', source: 'health' });
    const cases: [InboxCard, boolean][] = [
      [dueCard(), true], [cardAtWork(), true], [cardAtWork({ state: 'asks', ask: ownAsk() }), false], [ownAsk(), false], [messageCard(), false],
      [alert, false], [dueCard({ kind: 'auth_grant' }), false], [dueCard({ kind: 'outbound_draft' }), false],
      // A card can list what it shows. Without a thread nobody waits for an answer to it.
      [dueCard({ items: ownAsk().items }), true],
    ];
    for (const [card, expected] of cases) expect(asksNothing(card)).toBe(expected);
  });

  it('is asked under the ID of the card on the page, with nothing to pick while nothing is asked', () => {
    expect(askedOn(cardAtWork({ state: 'asks', ask: ownAsk() }))).toEqual({ ...ownAsk(), id: 'card-due' });
    // Keeps the outer card's group even when the embedded ask came from a project in another group.
    const acmeDue = cardAtWork(
      { state: 'asks', ask: ownAsk({ workspace: 'ws-nw', groupId: 'northwind' }) },
      { workspace: 'ws-acme', groupId: 'acme' }
    );
    expect(groupOf(askedOn(acmeDue))).toBe('acme');
    const acmeByWorkspace = cardAtWork(
      { state: 'asks', ask: ownAsk({ workspace: 'ws-nw', groupId: 'northwind' }) },
      { workspace: 'ws-acme', groupId: undefined }
    );
    expect(groupOf(askedOn(acmeByWorkspace))).toBe('ws-acme');
    const listed = dueCard({ items: ownAsk().items });
    expect(askedOn(listed)).toEqual({ ...listed, items: [] });
    expect(askedOn(ownAsk())).toEqual(ownAsk());
  });

  it('opens by the ID of the ask too, which stands in the card', () => {
    const [due, other] = [cardAtWork({ ask: ownAsk() }), ownAsk({ id: 'card-other' })];
    expect([linkedCard([other, due], 'card-ask'), linkedCard([other, due], 'card-other'), linkedCard([other, due], 'card-gone')]).toEqual([due, other, undefined]);
    // The ask has its own card again once this one is closed.
    expect(linkedCard([due, ownAsk()], 'card-ask')).toEqual(ownAsk());
  });

  it('says how the agent stands', () => {
    const states = ['starting', 'working', 'asks', 'answered', 'failed', 'away'] as const;
    expect(states.map((state) => agentState(cardAtWork({ state }).request!)?.words)).toEqual(
      ['An agent starts', 'An agent works on it', 'The agent asks you', 'The agent answered', 'The agent stopped with an error', undefined]);
  });
});

describe('The conversation of such a card', () => {
  it('shows the words of the person alone, with the rest of the message beside them', () => {
    expect(withOwnWords(mine('message-1', 5, FIRST))).toEqual({ ...mine('message-1', 5, ORDER), truncated: false, along: { text: ALONG, cut: false } });
    expect(withOwnWords(mine('message-1', 5, FIRST, { truncated: true })).along?.cut).toBe(true);
    // Any other message stays as it is, also one of the agent that quotes the line.
    for (const message of [mine('message-2', 6, 'Also move the third one.'), chat('message-3', 7, FIRST)]) expect(withOwnWords(message)).toBe(message);
  });

  it('begins with the card, and then with what the person asked for', () => {
    expect(withCard(dueCard(), [], true)).toEqual([
      { id: 'card:card-due', bubble: 'card:card-due', side: 'in', variant: 'card', sender: 'Linear', text: 'NOR-1 and NOR-2 are due', sentAt: at(0) },
    ]);
    const talk = [withOwnWords(mine('message-1', 5, FIRST)), chat('message-2', 6, 'I read them.')];
    expect(lines(withCard(cardAtWork(), talk, true))).toEqual(
      ['in card:card-due: NOR-1 and NOR-2 are due', `out message-1: ${ORDER}`, 'in message-2: I read them.']);
  });

  it('has the words before T3 lists them, but not when only the end of a long conversation is here', () => {
    const [, first] = withCard(cardAtWork(), [], true);
    expect(first).toEqual({ id: 'message-1', side: 'out', sender: 'You', sentAt: at(5), text: ORDER });
    const later = [chat('message-90', 20, 'Done.')];
    expect(lines(withCard(cardAtWork(), later, true)).slice(1)).toEqual([`out message-1: ${ORDER}`, 'in message-90: Done.']);
    expect(lines(withCard(cardAtWork(), later, false)).slice(1)).toEqual(['in message-90: Done.']);
  });

  it('has the words in full when the server cut the message before the line', () => {
    const long = 'Do it. '.repeat(2_000).trim();
    const cut = withOwnWords(mine('message-1', 5, long.slice(0, 4_000), { truncated: true }));
    const [, first] = withCard(cardAtWork({ words: long }), [cut], true);
    expect(first).toMatchObject({ text: long, truncated: false, along: { text: '', cut: true } });
  });

  it('names no time for a card that came after the conversation began', () => {
    const next = cardAtWork({}, { askCreatedAt: at(20) });
    expect(withCard(next, [mine('message-1', 5, ORDER)], true)[0].sentAt).toBeNull();
    expect(withCard(next, [], false)[0].sentAt).toBe(at(20));
  });
});
