import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closingCard, readClosingAsk, readPlainQuestion } from '../collectors/closing-card.js';
import { readPlainAsk } from '../collectors/plain-ask.js';
import { parseClosingBlock } from '../collectors/t3.js';
import { setPersonTimeZone } from '../person-time.js';
import { askDay } from '../services/alert-days.js';
import { isDecisionItemSensitive, remainingDecisionSummary, wordsAskOnceMore } from '../services/decisions.js';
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

  it('builds a default-action card with its second press and deadline for an unless-you-object plain ask', () => {
    setPersonTimeZone('Asia/Karachi');
    const plainCard = (text: string, finishedAt = AT) => {
      const plain = readPlainAsk(text);
      if (!plain) throw new Error(`Expected plain ask for: ${text}`);
      const said = readPlainQuestion('thread-1', text, plain, undefined, finishedAt);
      return {
        ...closingCard(said, {
          threadId: 'thread-1', threadTitle: 'Ops', threadLink: null, workspace: 'studio', text,
          messageId: 'message-1', createdAt: finishedAt, buriedTurns: 0,
        }),
        id: 'card-1',
        updatedAt: finishedAt,
        metadata: { closingState: said.state },
      } as InboxCard;
    };

    const archiveSentence = 'Unless you object within 2 hours, I will archive them to cold storage and delete the local copies automatically.';
    const archive = plainCard(`I found 14 log files older than 30 days. ${archiveSentence}`);
    expect(archive).toMatchObject({ recommendedDefault: archiveSentence, reversibleDefault: false, dueAt: '2026-12-21T12:00:00.000Z', defaultDeadlinePkt: '2026-12-21 17:00' });
    expect(archive.items).toMatchObject([{
      itemNumber: 1, hasDefault: true, context: 'I found 14 log files older than 30 days.', defaultAction: archiveSentence,
      reversible: false, deadlineAt: '2026-12-21T12:00:00.000Z', deadlinePkt: '2026-12-21 17:00',
    }]);
    expect(wordsAskOnceMore(archive.items[0])).toBe(true);
    const noQuiet = { enabled: false, start: '22:00', end: '08:00', timezone: 'Asia/Karachi' };
    expect(askDay(archive, Date.parse(AT), noQuiet)).toMatchObject({ isLater: false, waits: false });
    expect(isTier1PushWorthy(archive, new Date(AT), noQuiet).shouldSend).toBe(true);

    const rotateSentence = 'I will rotate the staging API keys in 30 minutes unless you object first.';
    const rotate = plainCard(rotateSentence);
    expect(rotate).toMatchObject({ recommendedDefault: rotateSentence, reversibleDefault: false, dueAt: '2026-12-21T10:30:00.000Z', defaultDeadlinePkt: '2026-12-21 15:30' });
    expect(rotate.items[0]).toMatchObject({ hasDefault: true, reversible: false });
    expect(wordsAskOnceMore(rotate.items[0])).toBe(true);

    const safeSentence = "I'll keep three retries at 13:00 unless you say otherwise.";
    const safe = plainCard(safeSentence, '2026-12-21T05:00:00.000Z');
    expect(safe).toMatchObject({ recommendedDefault: safeSentence, reversibleDefault: true, dueAt: '2026-12-21T08:00:00.000Z' });
    expect(wordsAskOnceMore(safe.items[0])).toBe(false);

    // Deleting, sending, publishing, paying, or changing access anywhere in the sentence or paragraph keeps the second press.
    for (const risky of [
      'Unless you object within 2 hours, I will upgrade the account to the annual Pro plan for $99 per month.',
      'I will deploy to production in 30 minutes unless you object.',
      'Unless you tell me not to within 2 hours, I will email the customer the revised quote.',
      'I found 14 log files older than 30 days. Unless you object within 2 hours, I will automatically delete the local copies.',
      'Unless you object within 30 minutes, I will automatically rotate the staging API keys.',
      'I will automatically revoke the staging API keys in 30 minutes unless you object first.',
      'Unless you object, I will proceed to rotate the staging API keys.',
      "I'll keep monitoring the queue; unless you object within 2 hours, I will delete all stale production backups.",
      "I'll leave the draft untouched for now, and unless you object within 2 hours, I will delete the local copies automatically.",
      "I'll stay on standby, and if I hear nothing in 30 minutes, I will rotate the staging API keys.",
      'I will keep the archive unless you object within 2 hours, and delete the local copies.',
      "I'll keep monitoring the queue unless you object within 2 hours, I will delete all stale production backups.",
      "I'll keep monitoring the queue unless you object within 2 hours, I will publish the update.",
      "I'll keep the archive unless you object within 2 hours, I will delete it.",
      'Unless you object within 2 hours, I will send it.',
      'Unless you object within 2 hours, I will pay it.',
      'Unless you object within 2 hours, I will grant them access.',
      'I will keep the archive unless you object within 2 hours and delete the local copies.',
      "I'll keep monitoring the queue unless you object within 2 hours and I'll delete all stale production backups.",
      'I will delete the local copies, unless you object within 2 hours, in which case I will keep them.',
      'I will delete all stale backups, unless you object within 2 hours; if you do, I will keep them.',
      'I will rotate the staging API keys in 30 minutes, unless you object — if you object, I will leave them as is.',
      'I will delete the local copies unless you object within 2 hours, otherwise I will keep them.',
      "I drafted the refund email to the customer for $250. I'll keep monitoring unless you object within 2 hours, I will go ahead.",
    ]) {
      const made = plainCard(risky);
      expect(made.reversibleDefault, risky).toBe(false);
      expect(wordsAskOnceMore(made.items[0]), risky).toBe(true);
    }

    // Harmless non-live merges stay wordsAskOnceMore === false while live merges ask once more.
    expect(wordsAskOnceMore(plainCard('Unless you object within 2 hours, I will merge PR #42.').items[0])).toBe(false);
    expect(wordsAskOnceMore(plainCard('Unless you object within 2 hours, I will merge PR #42 into production.').items[0])).toBe(true);

    // "If there are no objections within 2 hours..." keeps its whole sentence as default and its relative deadline.
    const noObjectionsSentence = 'If there are no objections within 2 hours, I will delete the local copies.';
    const noObjections = plainCard(noObjectionsSentence);
    expect(noObjections).toMatchObject({ recommendedDefault: noObjectionsSentence, reversibleDefault: false, dueAt: '2026-12-21T12:00:00.000Z' });
    expect(wordsAskOnceMore(noObjections.items[0])).toBe(true);

    // A future day waits for its day to alert, like every ask needed by a time.
    const future = plainCard('Unless you object within 3 days, I will archive the old reports.');
    expect(future.dueAt).toBe('2026-12-24T18:59:00.000Z');
    expect(askDay(future, Date.parse(AT), noQuiet)).toMatchObject({ names: '2026-12-24', isLater: true, waits: true });
  });

  it('builds one item per question when a plain paragraph asks several questions', () => {
    for (const [text, expectedAsks] of [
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
