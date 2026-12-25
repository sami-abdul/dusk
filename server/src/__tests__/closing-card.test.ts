import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closingCard, readClosingAsk } from '../collectors/closing-card.js';
import { parseClosingBlock } from '../collectors/t3.js';
import { isDecisionItemSensitive, remainingDecisionSummary } from '../services/decisions.js';
import type { InboxCard } from '../types.js';

const AT = '2026-12-21T10:00:00.000Z';

/** The card that a message gives when it ends the thread "Welcome page". */
function card(text: string, threadId = 'thread-1') {
  const block = parseClosingBlock(text, AT);
  if (!block) throw new Error('This text has no closing lines');
  return closingCard(readClosingAsk(threadId, text, block), {
    threadId, threadTitle: 'Welcome page', threadLink: null, workspace: 'studio', text,
    messageId: 'message-1', createdAt: AT, buriedTurns: 0,
  });
}

describe('The card of an agent\'s closing lines', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(AT) });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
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

  it('goes by its asks alone when one default stands for them all, also once one of them is answered', () => {
    const asks = '1. Pick a colour.\n2. Pick a font.';
    for (const all of ['Default: sign in to the shop on Friday', 'Default: this is urgent, so I send the email to the client.', 'Default: Sign in to the shop on Friday, then:\n1. blue\n2. the old font']) {
      const made = card(`NEEDS YOU\nNeeds operator:\n${asks}\n${all}`);
      expect(made, all).toMatchObject({ kind: 'decision', priority: 'normal', items: [{ ask: 'Pick a colour.' }, { ask: 'Pick a font.' }] });
      const answered = { items: { 0: { choice: 'answer', text: 'green', answeredAt: AT } } };
      expect(remainingDecisionSummary({ ...made, metadata: { answeredDecisions: { askMessageId: made.askMessageId, ...answered } } } as unknown as InboxCard), all).toMatchObject({ remainingCount: 1, priority: 'normal' });
    }
    // One press would send it, so it is never offered with one.
    expect(card(`NEEDS YOU\nNeeds operator:\n${asks}\nDefault: sign in to the shop on Friday`)).toMatchObject({ reversibleDefault: false });
    // The default of a single ask is a part of it.
    expect(card('NEEDS YOU\nNeeds operator: Pick a colour.\nDefault: sign in to the shop on Friday')).toMatchObject({ kind: 'auth_grant', priority: 'urgent' });
    expect(card('NEEDS YOU\nNeeds operator:\n1. Send the email to Ann.\n2. Send the email to Ben.\nDefault: sign in to the shop on Friday')).toMatchObject({ kind: 'outbound_draft', priority: 'high' });
  });

  it('goes out with no single press when the words above its defaults say that they are sent', () => {
    const heading = 'Default: I send these by email to the customer:';
    for (const lines of [
      `\n1. Approve the letter to Anna\n2. Approve the letter to Ben\n${heading}\n1. the short one\n2. the long one`,
      ` (1) Approve the letter to Anna (2) Approve the letter to Ben\n${heading} (1) the short one (2) the long one`,
    ]) {
      const made = card(`NEEDS YOU\nNeeds operator:${lines}`);
      expect(made, lines).toMatchObject({ kind: 'decision', priority: 'normal', reversibleDefault: false, items: [{ defaultAction: 'the short one', reversible: false }, { defaultAction: 'the long one', reversible: false }] });
      expect(made.items.map(isDecisionItemSensitive), lines).toEqual([true, true]);
    }
  });

  it('is not urgent because it says that nothing is', () => {
    expect(card('NEEDS YOU\nNeeds operator: Nothing urgent. Pick a colour when you have a minute.')).toMatchObject({ kind: 'decision', priority: 'normal' });
    expect(card('NEEDS YOU\nNeeds operator: Nothing urgent.')).toMatchObject({ kind: 'decision', priority: 'normal' });
    expect(card('NEEDS YOU\nNeeds operator: Pick a colour, it is urgent.')).toMatchObject({ kind: 'decision', priority: 'urgent' });
  });

  it('calls a failed run by its name', () => {
    expect(card('FAILED\nNeeds operator: Check the build\nDefault: retry')).toMatchObject({ kind: 'failed_run', priority: 'high' });
  });

  it('heads one that asks nothing with the first words above its closing lines, or with how the agent ended', () => {
    const none = 'Needs operator: none\nDefault: none';
    const full = 'The disk is full, so nothing was built.';
    expect([
      `Oh no.\n${full}\n\nFAILED\n${none}`, `**FAILED**\n\n${full}`, `FAILED\n${none}`, 'Oh no.\n\n**FAILED**\n**Needs operator:** none', '**NEEDS YOU**',
    ].map((text) => card(text).summary)).toEqual([full, full, 'The run stopped', 'The run stopped', 'Reply requested']);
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
