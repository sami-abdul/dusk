import { describe, expect, it } from 'vitest';
import { evaluateT3ThreadAsks, type ThreadEvalMessage } from '../collectors/t3.js';
import { textRead } from './fixtures/text-read.js';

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
  /** The asks a thread leaves open, and how many times over its whole text was read to find them. */
  const evaluate = (messages: ThreadEvalMessage[]) => {
    const { result, characters } = textRead(() =>
      evaluateT3ThreadAsks({ threadId: 'th-long', messages, dispatches: new Map() })
    );
    const length = messages.reduce((sum, m) => sum + (m.text?.length ?? 0), 0);
    return { open: result.unresolvedAsks.map((a) => a.messageId), timesOver: characters / length };
  };

  it('finds the ask that ends a thread of 100 long messages, reading the thread fewer than 8 times over', () => {
    const messages: ThreadEvalMessage[] = [];
    for (let i = 0; i < 200; i += 2) {
      messages.push(message(`m-${i}`, 'user', i, LONG_TEXT));
      messages.push(message(`m-${i + 1}`, 'assistant', i + 1, `Completed step ${i}.\n\nRUNNING\n`));
    }
    messages.push(message('ask-last', 'assistant', 200, ASK));
    const { open, timesOver } = evaluate(messages);
    expect(open).toEqual(['ask-last']);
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
    expect(open).toEqual(['ask-first']);
    // 15 times today, and each new pattern adds one. It is 43 when every step judges each message again.
    expect(timesOver).toBeLessThan(20);
  });
});
