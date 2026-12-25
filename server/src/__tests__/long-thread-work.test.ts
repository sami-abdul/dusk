import { afterEach, describe, expect, it, vi } from 'vitest';
import { classifyStoredCommsItem, openMessages } from '../collectors/comms.js';
import {
  collectFromT3,
  evaluateT3ThreadAsks,
  evaluateT3ThreadAsksAsync,
  type ThreadEvalMessage,
} from '../collectors/t3.js';
import { cardResolutions } from '../services/card-dedup.js';
import type { CommsItem, InboxCard } from '../types.js';
import { olderOpenedAgain } from './fixtures/evaluated-thread.js';
import { createHarness, minsAgo } from './fixtures/inbox-harness.js';
import { textRead, textReadInTurns } from './fixtures/text-read.js';

vi.mock('../collectors/health.js', async () => (await import('./fixtures/quiet-sources.js')).quietHealth());
vi.mock('../collectors/trackers.js', async () => (await import('./fixtures/quiet-sources.js')).quietTrackers('2026-12-20'));
vi.mock('../services/push.js', async () => (await import('./fixtures/quiet-sources.js')).quietPush());

afterEach(() => {
  vi.restoreAllMocks();
});

// `textRead` leaves patterns slow for the rest of the process, so its tests have this file to themselves.
describe('A long thread does not hold up the page', () => {
  const LONG_TEXT =
    'Checking the backend refactor, reviewing migration logs and inspecting test output across multiple services right now. '.repeat(
      75
    );
  const ASK = 'NEEDS YOU\nNeeds operator: Pick PostgreSQL or SQLite for the event store?\nDefault: Wait.\n';
  const message = (id: string, role: 'user' | 'assistant', second: number, text: string): ThreadEvalMessage => ({
    message_id: id,
    role,
    created_by: role === 'user' ? 'user' : 'agent',
    created_at: new Date(Date.parse('2026-12-20T00:00:00.000Z') + second * 1000).toISOString(),
    text,
  });
  /**
   * The asks a thread leaves open, and how many times over its whole text was read to find them. A person opened those of
   * the first `openedAgain` messages again, so all of them wait side by side.
   */
  const evaluate = (messages: ThreadEvalMessage[], openedAgain?: number) => {
    const cardMarks = openedAgain ? olderOpenedAgain('th-long', messages, openedAgain) : [];
    const { result, characters } = textRead(() =>
      evaluateT3ThreadAsks({ threadId: 'th-long', messages, dispatches: new Map(), cardMarks })
    );
    const length = messages.reduce((sum, m) => sum + (m.text?.length ?? 0), 0);
    return { open: result.unresolvedAsks, timesOver: characters / length };
  };

  it('finds the ask that ends a thread of 100 long messages, reading the thread fewer than 8 times over', () => {
    const messages: ThreadEvalMessage[] = [];
    for (let i = 0; i < 200; i += 2) {
      messages.push(message(`m-${i}`, 'user', i, LONG_TEXT));
      messages.push(message(`m-${i + 1}`, 'assistant', i + 1, `Completed step ${i}.\n\nRUNNING\n`));
    }
    messages.push(message('ask-last', 'assistant', 200, ASK));
    const { open, timesOver } = evaluate(messages);
    expect(open.map((a) => a.messageId)).toEqual(['ask-last']);
    // 4 times today. It was 23 when each message was judged although no ask was open yet.
    expect(timesOver).toBeLessThan(8);
  });

  it('keeps an ask open through 100 long put-offs, reading the thread fewer than 20 times over', () => {
    const messages = [message('ask-first', 'assistant', 0, ASK)];
    for (let i = 1; i < 200; i += 2) {
      messages.push(
        message(`m-${i}`, 'user', i, `${LONG_TEXT}\nAny update on the migration? Hold off for now, let us review tomorrow.`)
      );
      messages.push(message(`m-${i + 1}`, 'assistant', i + 1, `Working on step ${i}.\n\nRUNNING\n`));
    }
    const { open, timesOver } = evaluate(messages);
    expect(open.map((a) => a.messageId)).toEqual(['ask-first']);
    // 18 times today, and each new pattern adds one. It is 43 when every step judges each message again.
    expect(timesOver).toBeLessThan(20);
  });

  it('closes only the three asks a person answered out of 50 long ones, reading the thread fewer than 40 times over', () => {
    const messages: ThreadEvalMessage[] = [];
    const say = (role: 'user' | 'assistant', text: string) =>
      messages.push(message(`m-${messages.length}`, role, messages.length, text));
    const notes = Array.from(
      { length: 70 },
      (_, i) => `Context paragraph ${i} covering deployment telemetry, rollout notes, and staging verification.`
    ).join('\n');
    const ask = (about: string, question: string) =>
      say('assistant', `${about}\n${notes}\n\nNEEDS YOU\nNeeds operator: ${question}\nDefault: Wait.`);

    // Two asks in the same words, so only the text above them tells them apart.
    ask('Service alpha-gateway details.', 'Confirm rollout window.');
    ask('Service beta-worker details.', 'Confirm rollout window.');
    // One name that is the start of another.
    ask('Account details for Copper.', 'Sign in to Copper.');
    ask('Account details for Copper East.', 'Sign in to Copper East.');
    for (let i = 1; i <= 46; i++) {
      ask(`Component module_${i} analysis.`, `Approve module_${i} release?`);
      for (let k = 0; k < 4; k++) {
        say('user', 'Status?');
        say('assistant', `Still processing batch ${i}-${k}. ${notes.slice(0, 600)}`);
      }
    }
    say('user', 'Go ahead for alpha-gateway.');
    say('user', 'Signed in to Copper.');
    say('user', 'Approved module_12.');

    const { open, timesOver } = evaluate(messages, messages.length - 3);
    const asks = open.map((a) => `${a.askText} :: ${a.bodyText.slice(0, 40)}`);
    expect(asks).toHaveLength(47);
    expect(asks.some((s) => s.includes('alpha-gateway'))).toBe(false);
    expect(asks.some((s) => s.includes('beta-worker'))).toBe(true);
    expect(asks.some((s) => s.startsWith('Sign in to Copper.'))).toBe(false);
    expect(asks.some((s) => s.startsWith('Sign in to Copper East.'))).toBe(true);
    expect(asks.some((s) => s.includes('module_12'))).toBe(false);
    expect(asks.some((s) => s.includes('module_13'))).toBe(true);
    // 24 times today, and each new pattern adds one. It is 259 when the words that tell the asks apart
    // are worked out again for each message.
    expect(timesOver).toBeLessThan(40);
  });

  it('shows the newest of 100 different sign-ins, reading the thread fewer than 60 times over', () => {
    const messages = Array.from({ length: 100 }, (_, i) => message(`m-${i}`, 'assistant', i,
      `${LONG_TEXT.slice(0, 2_000)}\nNEEDS YOU\nNeeds operator: Sign in to shop ${i}: https://shop-${i}.example/device\nDefault: Wait.`));
    const { open, timesOver } = evaluate(messages);
    expect(open.map((ask) => ask.messageId)).toEqual(['m-99']);
    // 27 times today. It was 1,070 when each new sign-in was compared with the whole text of each open one.
    expect(timesOver).toBeLessThan(60);
  });

  it('reads 10 long messages beside 99 questions that a person opened again, each fewer than 100 times over', () => {
    const messages: ThreadEvalMessage[] = [];
    const say = (role: 'user' | 'assistant', by: string, text: string) =>
      messages.push({ ...message(`m-${messages.length}`, role, messages.length, text), created_by: by, run_id: `r-${messages.length >> 1}` });
    for (let i = 0; i < 100; i++) {
      say('user', 'agent', 'Go on.');
      say('assistant', 'agent', `NEEDS YOU\nNeeds operator: Which paper for poster number ${i}, matt or glossy?\nDefault: Wait.`);
    }
    for (let i = 0; i < 10; i++) {
      say('user', 'user', `Please repair the lift in building ${i}. ${LONG_TEXT}`);
      say('assistant', 'agent', 'It works again.\n\nDONE');
    }
    const cardMarks = olderOpenedAgain('th-long', messages, 200);
    const { result, characters } = textRead(() =>
      evaluateT3ThreadAsks({ threadId: 'th-long', messages, dispatches: new Map(), doneRuleFrom: 0, cardMarks }));
    expect(result.unresolvedAsks).toHaveLength(99);
    // 28 times today. It was 346 when a message was read again for each of the questions.
    expect(characters / messages.reduce((sum, m) => sum + m.text!.length, 0)).toBeLessThan(100);
  });

  /** A hundred open cards of one thread, and how often over their texts are read to compare them with each other. */
  function compared(kind: InboxCard['kind'], askOf: (i: number) => string, message = '') {
    const cards = Array.from({ length: 100 }, (_, i) => {
      const ask = askOf(i);
      return {
        id: `card-${i}`, threadId: 'th-long', workspace: 'studio', kind, status: 'open', priority: 'normal', metadata: {},
        askMessageId: `m-${i}`, askCreatedAt: minsAgo(100 - i), title: ask, summary: ask, body: `${message}${ask}`,
        items: [{ ask, rawDefault: null, defaultAction: null, hasDefault: false, reversible: true }],
      } as unknown as InboxCard;
    });
    const { result, characters } = textRead(() => cardResolutions(cards));
    return { closed: result.size, timesOver: characters / cards.reduce((sum, { body }) => sum + body.length, 0) };
  }

  it('compares 100 open questions of a thread with each other, reading each fewer than 100 times over', () => {
    const { closed, timesOver } = compared('decision', (i) =>
      `Choose the paper for poster number ${i}, the one for the shelf on the left side of the shop?`);
    expect(closed).toBe(0);
    // 27 times today. It was 2,573 when both cards of each pair were read again.
    expect(timesOver).toBeLessThan(100);
  });

  it('compares 100 open sign-ins with the longest messages, reading each fewer than 5 times over', () => {
    const { closed, timesOver } = compared('auth_grant', (i) => `Sign in to shop ${i}: https://shop-${i}.example/device`, 'x '.repeat(11_500));
    expect(closed).toBe(0);
    // Once today. It was 101 times when the message of each card was read again for each newer card.
    expect(timesOver).toBeLessThan(5);
  });

  it('reads 20 open long mails fast, and settles immediately once the operator replies', () => {
    const lines = (line: (n: number) => string) => Array.from({ length: 30 }, (_, n) => line(n)).join(' ');
    const inboundOnly = Array.from({ length: 20 }, (_, i) => ({
      id: `m-${i}`, sender: 'Dana Reyes', isOperator: false, sentAt: message('m', 'user', i, '').created_at,
      text: `${lines((n) => `Shelf ${n} of shop ${i} holds the paper and the frames.`)} Can you send poster ${i}?`,
    }));
    const openChat = {
      id: 'chat', workspace: 'studio', channel: 'Email', contact: 'Dana Reyes', subject: 'Posters', direction: 'inbound', state: 'needs_reply',
      preview: '', fullText: '', conversationKey: 'chat', updatedAt: message('m', 'user', 40, '').created_at,
      messages: inboundOnly,
    } as unknown as CommsItem;
    const { result, characters } = textRead(() => ({ row: classifyStoredCommsItem(openChat, ['Operator'], []), open: openMessages(openChat, ['Operator']) }));
    expect(result.row.state).toBe('needs_reply');
    expect(result.open).toHaveLength(20);
    expect(characters / inboundOnly.reduce((sum, { text }) => sum + text.length, 0)).toBeLessThan(100);

    const repliedChat = {
      ...openChat,
      messages: [
        ...inboundOnly,
        ...Array.from({ length: 20 }, (_, i) => ({
          id: `r-${i}`, sender: 'Operator', isOperator: true, sentAt: message('m', 'user', 20 + i, '').created_at,
          text: lines((n) => `Lift ${n} in building ${i} stopped and the mechanic came.`),
        })),
      ],
    } as unknown as CommsItem;
    const settled = textRead(() => ({ row: classifyStoredCommsItem(repliedChat, ['Operator'], []), open: openMessages(repliedChat, ['Operator']) }));
    expect(settled.result.row.state).toBe('waiting');
    expect(settled.result.open).toHaveLength(0);
  });

  it('lets other work in at least 20 times while it reads a thread of 500 long put-offs', async () => {
    const choice = (id: string, second: number, question: string) =>
      message(id, 'assistant', second, `NEEDS YOU\nNeeds operator: ${question}\nDefault: Wait.`);
    const messages = [
      choice('ask-1', 0, 'Choose alpha or beta for deployment.'),
      choice('ask-2', 60, 'Choose gamma or delta for monitoring.'),
      // 1,200 characters each. Dusk treats a message as long from 256, and more only takes more time.
      ...Array.from({ length: 500 }, (_, i) =>
        message(`m-${i}`, 'user', 3600 + i, `Turn ${i}: ` + `We will hold off on step ${i} for alpha beta gamma delta. `.repeat(20))
      ),
    ];
    // A slow computer: each look at the clock finds the 8 ms gone that one stretch of work may take.
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 8));
    const { result, characters, mostAtOnce } = await textReadInTurns(() =>
      evaluateT3ThreadAsksAsync({ threadId: 'th-long', messages, dispatches: new Map(), cardMarks: olderOpenedAgain('th-long', messages) })
    );
    expect(result.unresolvedAsks.length).toBe(2);
    expect(mostAtOnce / characters).toBeLessThan(1 / 20);
  });

  it('lets other work in between the threads of a sync, also when nothing has changed', async () => {
    const h = createHarness();
    try {
      for (let t = 0; t < 6; t++) {
        const id = `th-turn-${t}`;
        h.seedThread(id, 10 + t);
        for (let i = 0; i < 5; i++) h.seedMessage(`${id}-m-${i}`, id, 'user', LONG_TEXT, minsAgo(120 + t - i));
        h.seedMessage(`${id}-ask`, id, 'assistant', `NEEDS YOU\nNeeds operator: Pick option A or B for stream ${t}?\nDefault: Wait.`, minsAgo(60 + t));
      }
      // A fast computer: no thread takes the 8 ms after which it lets other work in by itself.
      vi.spyOn(performance, 'now').mockReturnValue(0);
      const read = await textReadInTurns(() => collectFromT3(h.config));
      expect(read.result.cards).toHaveLength(6);
      expect(read.mostAtOnce / read.characters).toBeLessThan(1 / 3);

      await h.syncEngine.syncNow(false);
      const again = await textReadInTurns(() => h.syncEngine.syncNow(false));
      expect(again.mostAtOnce / again.characters).toBeLessThan(1 / 3);
      expect(h.store.listCards('open')).toHaveLength(6);
    } finally {
      h.cleanup();
    }
  });
});
