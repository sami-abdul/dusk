import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closingCard, readClosingAsk, readPlainQuestion } from '../collectors/closing-card.js';
import { readPlainAsk } from '../collectors/plain-ask.js';
import { isOver, parseClosingBlock } from '../collectors/t3.js';
import { setPersonTimeZone } from '../person-time.js';
import { askDay } from '../services/alert-days.js';
import { isDecisionItemSensitive, remainingDecisionSummary } from '../services/decisions.js';
import { isTier1PushWorthy } from '../services/push.js';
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

  it.each([
    ['Unless you object within 2 hours, I will archive them to cold storage and delete the local copies automatically.', 120],
    ['I will rotate the staging API keys in 30 minutes unless you object first.', 30],
    ["I'll keep three retries at 16:00 unless you say otherwise.", 60],
    ["I'll keep monitoring the queue; unless you object within 2 hours, I will delete all stale production backups.", 120],
    ["I'll leave the draft untouched for now, and unless you object within 2 hours, I will delete the local copies automatically.", 120],
    ["I'll stay on standby, and if I hear nothing in 30 minutes, I will rotate the staging API keys.", 30],
    ["I'll be offline for an hour, so unless you object within 2 hours, I will archive them to cold storage and delete the local copies.", 120],
    ['I will keep the archive unless you object within 2 hours, and delete the local copies.', 120],
    ['Unless you object within 30 minutes, I will automatically rotate the staging API keys.', 30],
    ['I will automatically revoke the staging API keys in 30 minutes unless you object first.', 30],
    ['In 30 minutes, I will rotate the staging API keys unless you object.', 30],
    ["I'll keep monitoring the queue unless you object within 2 hours, I will delete all stale production backups.", 120],
    ["I'll keep monitoring the queue unless you object within 2 hours, I will publish the update.", 120],
    ['I will keep the archive unless you object within 2 hours and delete the local copies.', 120],
    ["I'll keep monitoring the queue unless you object within 2 hours and I'll delete all stale production backups.", 120],
    ['I will delete the local copies, unless you object within 2 hours, in which case I will keep them.', 120],
    ['I will delete all stale backups, unless you object within 2 hours; if you do, I will keep them.', 120],
    ['If there are no objections within 2 hours, I will delete the local copies.', 120],
    ['Unless you object within 2 hours, I will archive the logs and, after verification, delete them.', 120],
    ['Unless you object within 2 hours, I will go ahead.', 120, 'The next step is to delete the archive.'],
    ['Unless you object within 2 hours, I will archive ' + 'logs '.repeat(240) + 'and delete all backups.', 120],
    ['Unless you object within 2 hours, I will publish the local report online.', 120],
    ['Unless you object within 2 hours, I will archive `old__logs` and delete `old__logs`.', 120],
    ["I'll keep watching `v2.1` unless you object within 2 hours.", 120, 'I will delete the backups.'],
    ["I'll hold off for now, and unless you object within 2 hours, I will delete the backups.", 120],
    ['Unless you object within 2 hours, I will archive the logs.', 120, ('a'.repeat(900) + '.\n').repeat(5)],
    ['Unless you object within 2 hours, I will merge PR #42.', 120],
    ["I'll go if no one minds.", null, 'Found 14 logs.'],
  ] as const)('keeps the time but offers no agreement for %s', (sentence, minutes, before = '') => {
    setPersonTimeZone('Asia/Karachi');
    const text = (before + ' ' + sentence).trim();
    const plain = readPlainAsk(text)!;
    const made = closingCard(readPlainQuestion('thread-1', text, plain, undefined, AT), {
      threadId: 'thread-1', threadTitle: 'Work', threadLink: null, workspace: 'studio', text,
      messageId: 'message-1', createdAt: AT, buriedTurns: 0,
    });
    const dueAt = minutes === null ? null : new Date(Date.parse(AT) + minutes * 60_000).toISOString();
    expect(made).toMatchObject({ body: text, recommendedDefault: null, reversibleDefault: false, dueAt });
    expect(made.items).toMatchObject([{
      ask: sentence,
      objectionOnly: true, hasDefault: false, defaultAction: '', reversible: false, deadlineAt: dueAt,
    }]);
    expect(made.items[0].context).toBeUndefined();
  });

  it.each([
    ['Two updates: 1. Release plan: I will publish the patch in 30 minutes unless you object. 2. Which region should host the backup?', 30],
    ['Should I publish the report? Unless you object within 2 hours, I will archive the logs.', 120],
    ['1. I will publish in 30 minutes unless you object; 2. Which region?', 30],
    ['What city? I will publish in 30 minutes unless you object. 1. Which region? 2. Which currency?', 30],
    ['I will 1. test and 2. publish the patch in 30 minutes unless you object. Should I proceed?', 30],
    ['I will review ' + 'each draft page and '.repeat(12) + 'ship in 30 minutes unless you object. Which region?', 30],
    ['I will (1) test and (2) publish the patch in 30 minutes unless you object. Should I proceed?', 30],
    ['Which region? 1. Should I publish the report? 2. I will archive the logs in 30 minutes unless you object.', 30],
    ['I will archive the logs in 30 minutes unless you object. 1. What city? 2. Which currency?', 30],
    ['1. Should I publish the report?\n2. I will archive the logs in 30 minutes unless you object.', 30],
    ['Unless you object within 2 hours, I will archive the logs. Can you reply within 10 minutes?', 10],
    ['Can you reply by 15:10? I will archive the logs in 30 minutes unless you object.', 10],
    ['I will archive the logs at 18:00 unless you object. I will release at 16:00 unless you object.', 60],
    ['Unless you object within 2 days, I will archive the logs. I will publish in 30 minutes unless you object.', 30],
  ] as const)('keeps one answer in the person’s words for %s', (text, minutes) => {
    setPersonTimeZone('Asia/Karachi');
    const { items } = readPlainQuestion('thread-1', text, readPlainAsk(text)!, undefined, AT);
    expect(items).toMatchObject([{
      ask: text, objectionOnly: true, hasDefault: false, defaultAction: '', reversible: false,
      deadlineAt: new Date(Date.parse(AT) + minutes * 60_000).toISOString(),
    }]);
    expect(items[0].context).toBeUndefined();
    if (text.includes('?')) expect(isOver({ items }, Date.parse(AT) + 86_400_000)).toBe(false);
  });

  it('takes the earliest deadline even when it stands outside the question', () => {
    setPersonTimeZone('Asia/Karachi');
    const ask = 'Unless you object within 2 hours, I will archive the logs.';
    const text = 'The deadline is 15:15 PKT. ' + ask;
    const { items } = readPlainQuestion('thread-1', text, readPlainAsk(text)!, undefined, AT);
    expect(items).toMatchObject([{ ask, objectionOnly: true, deadlineAt: '2026-12-21T10:15:00.000Z' }]);
  });

  it('keeps the entire sentence past the usual line limit', () => {
    const text = 'Unless you object within 2 hours, I will archive ' + 'logs '.repeat(500) + 'and keep the originals. Which region?';
    expect(readPlainAsk(text)?.items).toEqual([{ itemNumber: 1, ask: text, objectionOnly: true }]);
  });

  it('keeps two closing-line instructions and their own defaults under an options heading', () => {
    const made = card('NEEDS YOU\nNeeds operator: For the export options: 1. Confirm the format; 2. Choose the retention period\nDefault: 1. Use CSV; 2. Keep 7 days');
    expect(made.items.map(({ ask, defaultAction }) => [ask, defaultAction])).toEqual([
      ['Confirm the format', 'Use CSV'], ['Choose the retention period', 'Keep 7 days'],
    ]);
  });

  it('alerts for an objection today and waits for a later day', () => {
    setPersonTimeZone('Asia/Karachi');
    const noQuiet = { enabled: false, start: '22:00', end: '08:00', timezone: 'Asia/Karachi' };
    for (const [when, later] of [['2 hours', false], ['3 days', true]] as const) {
      const text = `Unless you object within ${when}, I will archive the old reports.`;
      const made = closingCard(readPlainQuestion('thread-1', text, readPlainAsk(text)!, undefined, AT), {
        threadId: 'thread-1', threadTitle: 'Work', threadLink: null, workspace: 'studio', text,
        messageId: 'message-1', createdAt: AT, buriedTurns: 0,
      });
      const shown = { ...made, id: 'card-1', updatedAt: AT } as InboxCard;
      expect(askDay(shown, Date.parse(AT), noQuiet)).toMatchObject({ isLater: later, waits: later });
      expect(isTier1PushWorthy(shown, new Date(AT), noQuiet).shouldSend).toBe(true);
      if (later) expect(askDay(shown, Date.parse('2026-12-24T10:00:00Z'), noQuiet)).toMatchObject({ waits: false });
    }
  });

  it('builds one item per question when a plain paragraph asks several questions', () => {
    for (const [text, expectedAsks] of [
      ['Which region? Which currency?', ['Which region?', 'Which currency?']],
      [
        'Before I finish the backup job, I need two answers: 1. Should backups run at 02:00 or 04:00? 2. How many daily copies should I keep, 7 or 14?',
        ['Should backups run at 02:00 or 04:00?', 'How many daily copies should I keep, 7 or 14?'],
      ],
      [
        'I need two answers: Should the export include archived rows? Which currency should the totals use?',
        ['Should the export include archived rows?', 'Which currency should the totals use?'],
      ],
    ] as const) {
      const plain = readPlainAsk(text)!;
      const made = closingCard(readPlainQuestion('thread-1', text, plain, undefined, AT), {
        threadId: 'thread-1', threadTitle: 'Backups', threadLink: null, workspace: 'studio', text,
        messageId: 'message-1', createdAt: AT, buriedTurns: 0,
      });
      expect(made.items.map((item) => [item.itemNumber, item.ask])).toEqual([
        [1, expectedAsks[0]],
        [2, expectedAsks[1]],
      ]);
      expect(made.dueAt).toBeNull();
    }
  });
});
