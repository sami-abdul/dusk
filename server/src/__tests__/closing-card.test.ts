import { describe, expect, it } from 'vitest';
import { closingCard, readClosingAsk } from '../collectors/closing-card.js';
import { parseClosingBlock } from '../collectors/t3.js';

const AT = '2026-12-21T10:00:00.000Z';

/** The card that a message gives when it ends the thread "Welcome page". */
function card(text: string, threadId = 'thread-1') {
  const block = parseClosingBlock(text, AT);
  if (!block) throw new Error('This text has no closing lines');
  return closingCard(readClosingAsk(threadId, 'Welcome page', text, block), {
    threadId, threadTitle: 'Welcome page', threadLink: null, workspace: 'studio', text,
    messageId: 'message-1', createdAt: AT, buriedTurns: 0,
  });
}

describe('The card of an agent\'s closing lines', () => {
  it('heads the card with the ask and offers its default', () => {
    const made = card('Both layouts are ready.\n\nNEEDS YOU\nNeeds operator: Pick layout A or B\nDefault: use layout A');
    expect(made).toMatchObject({
      kind: 'decision', priority: 'normal', status: 'open', title: 'Welcome page: Pick layout A or B',
      summary: 'Pick layout A or B', recommendedDefault: 'use layout A', reversibleDefault: true,
      threadId: 'thread-1', askMessageId: 'message-1', askCreatedAt: AT,
    });
    expect(made.items).toMatchObject([{ itemNumber: 1, ask: 'Pick layout A or B', defaultAction: 'use layout A' }]);
  });

  it('numbers several asks and joins their defaults', () => {
    const made = card('NEEDS YOU\nNeeds operator: 1. Pick a colour 2. Pick a font\nDefault: 1. blue 2. the current font');
    expect(made.items.map((item) => [item.itemNumber, item.ask])).toEqual([[1, 'Pick a colour'], [2, 'Pick a font']]);
    expect(made.recommendedDefault).toBe('1. blue | 2. the current font');
    expect(made.reversibleDefault).toBe(true);
  });

  it('lets a sensitive second ask decide the kind, and never offers that one with one tap', () => {
    const made = card('NEEDS YOU\nNeeds operator: 1. Pick a colour 2. Sign in to the cloud console\nDefault: 1. blue 2. blue');
    expect(made).toMatchObject({ kind: 'auth_grant', priority: 'urgent', reversibleDefault: false });
    expect(made.items.map((item) => item.reversible)).toEqual([true, false]);
  });

  it('goes by its asks alone, and not by what stands beside them', () => {
    const text = 'NEEDS YOU\nNeeds operator: Pick layout A or B\nDefault: use layout A';
    for (const words of ['I log in to the shop tomorrow and look at it.', 'Next I send the email to Alex.', 'The token expires on Friday.', 'Production was deleted and set up again at 18:00.']) {
      const made = card(`${text}\n\n${words}`);
      expect(made, words).toMatchObject({ kind: 'decision', priority: 'normal', reversibleDefault: true, items: [{ ask: 'Pick layout A or B', deadlineAt: null, beside: words }] });
      expect(made.fingerprint).toBe(card(text).fingerprint);
    }
  });

  it('calls a failed run by its name', () => {
    expect(card('FAILED\nNeeds operator: Check the build\nDefault: retry')).toMatchObject({ kind: 'failed_run', priority: 'high' });
  });

  it('never offers a sign-in or a message with one tap when the run failed', () => {
    for (const ask of ['Sign in to the cloud console', 'Send the draft to the client']) {
      expect(card(`FAILED\nNeeds operator: ${ask}\nDefault: try again`)).toMatchObject({
        kind: 'failed_run', reversibleDefault: false, items: [{ ask, reversible: false }],
      });
    }
    expect(card('FAILED\nNeeds operator: Check the build\nDefault: try again')).toMatchObject({ reversibleDefault: true, items: [{ reversible: true }] });
    // Nor when the message to somebody is a draft that stands above the closing lines.
    const draft = '**Draft for Alex, WhatsApp**\n\nThe build is late, sorry.\n\nFAILED\nNeeds operator: Pick version A or B\nDefault: use version A';
    expect(card(draft)).toMatchObject({ kind: 'failed_run', reversibleDefault: false, items: [{ reversible: false }] });
  });

  it('gives the same words the same fingerprint in one thread only', () => {
    const text = 'NEEDS YOU\nNeeds operator: Pick layout A or B\nDefault: use layout A';
    expect(card(text + '\n').fingerprint).toBe(card('Other words first.\n\n' + text).fingerprint);
    expect(card(text, 'thread-2').fingerprint).not.toBe(card(text).fingerprint);
  });

  it('tells long asks apart that begin with the same words', () => {
    const ask = (end: string) => `NEEDS YOU\nNeeds operator: ${'Pick one of the layouts for the welcome page '.repeat(5)}${end}\nDefault: none`;
    expect(card(ask('A')).fingerprint).not.toBe(card(ask('B')).fingerprint);
  });
});
