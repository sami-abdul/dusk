import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { putOffWords } from '@dusk/shared/decisions';
import { numberedAnswers, withTypedAnswers } from '../answers/numbered.js';
import { classifyDefaultAction, evaluateT3ThreadAsks, isAuthFollowUp, isExplicitAuthCompletion, isGeneralFollowUp, parseClosingBlock } from '../collectors/t3.js';
import { personToday } from '../person-time.js';
import { asksOnceMore, heldUntil, validateAndComposeDecisions, wordsAskOnceMore, type DecisionSelectionInput } from '../services/decisions.js';
import type { InboxCard, NeedsOperatorItem } from '../types.js';
import { olderOpenedAgain } from './fixtures/evaluated-thread.js';
import { anotherMachine, cleanUp, database, DONE, dusk, listed, ownHistory, said } from './fixtures/linked-machine.js';

afterEach(cleanUp);

// A Dusk on another computer reads the same thread and has no record of what this one sent. There the words alone
// say whether a question is answered, so whoever changes them here has to know that they are still understood.

/** The date where the person is, so many days from now. */
const dayIn = (days: number) => personToday(new Date(Date.now() + days * 86_400_000));
const item = (ask: string): NeedsOperatorItem => ({ ask, defaultAction: 'Use two retries', hasDefault: true, reversible: true, deadlinePkt: null });
const sent = (kind: InboxCard['kind'], asks: string[], decisions: DecisionSelectionInput[]): string => {
  const card = { id: 'card', kind, askMessageId: 'ask', items: asks.map(item), metadata: {} } as unknown as InboxCard;
  const composed = validateAndComposeDecisions(card, { expectedAskMessageId: 'ask', decisions }, '');
  if (!composed.ok) throw new Error(composed.error);
  return composed.message;
};

it('names two questions with one number by their words, and gives a typed line with that number to neither', () => {
  const block = ['NEEDS YOU', '', 'Needs operator:', '2. Which colour for the wall, red or blue?', '2. Which colour for the door, red or blue?', 'Default: none'];
  const { items } = parseClosingBlock(block.join('\n'), '2026-12-25T08:00:00.000Z')!;
  const card = { id: 'card', kind: 'decision', askMessageId: 'ask', items, metadata: {} } as unknown as InboxCard;
  const payload = withTypedAnswers(card, { note: '2. blue', decisions: [{ index: 0, choice: 'override', overrideText: 'red' }] });
  expect(payload).toMatchObject({ typed: [], toRead: [1] });
  const pressed = '2, “Which colour for the wall, red or blue?”: Answer: red';
  expect(validateAndComposeDecisions(card, payload, '')).toMatchObject({ ok: true, message: `${pressed}\n\n2. blue`, allResolved: false });
  // Another computer knows the first of them from the words, and leaves the typed line to a plan.
  expect(numberedAnswers(card, pressed)).toMatchObject({ settled: new Map([[0, 'Answer: red']]), isWhole: true });
  expect(numberedAnswers(card, '2. blue')).toBeNull();
});

it('takes the default of a question that the agent changed only with all that the person saw of it', () => {
  const card = {
    id: 'card', kind: 'decision', askMessageId: 'ask', items: [{ ...item('How many retries?'), context: 'The registry is slow.' }], metadata: { changedItemIndices: [0] },
  } as unknown as InboxCard;
  const saw = { expectedDefaultAction: 'Use two retries', expectedAsk: 'How many retries?', expectedPriorAnsweredAt: null };
  const answer = (more: Partial<DecisionSelectionInput>) =>
    validateAndComposeDecisions(card, { expectedAskMessageId: 'ask', decisions: [{ index: 0, choice: 'default', ...saw, ...more }] }, '');
  expect(answer({ expectedContext: 'The registry is slow.' })).toMatchObject({ ok: true, message: 'Go with your default: Use two retries' });
  for (const stale of [{}, { expectedContext: '' }]) {
    expect(answer(stale)).toEqual({ ok: false, status: 409, error: 'Question 1 changed meanwhile. Look at it again before you send.' });
  }
});

it.each([
  ['Deploy it to production?', '', true],
  ['Shall I merge it to production?', '', true],
  ['Production goes live with this. Shall I merge it?', 'Merge it', true],
  ['Delete the old backups?', '', true],
  ['Send Nora the invoice?', '', true],
  ['Which texts?', 'I publish the first one', true],
  // The verb stands behind the words that ask for leave, or at the start of the question.
  ['Shall I publish the page?', 'Go ahead', true],
  ['The page is ready. Tell me if I may delete the old one.', 'Go ahead', true],
  ['All is ready. Send it?', 'Go ahead', true],
  ['Shall I go on? The page is published then.', 'Go on', true],
  ['Shall I go on? The page goes live then.', 'Go on', true],
  ['Merge PR 41 into main? The site deploys from there by itself.', 'Merge it', true],
  ['Shall I merge it? The customers get it a minute later.', 'Merge it', true],
  ['Shall I take option A or option B? Option A: rename it. Option B: delete all.', 'Option B', true],
  // A default can leave things as they are, or name the harmless one of two.
  ['Shall I publish the page?', 'Keep it as a draft', false],
  ['Shall I take option A or option B? Option A: rename it. Option B: delete all.', 'Option A', false],
  ['It is deployed to staging. Shall I run the tests?', 'Run them', false],
  // Another merge takes it back.
  ['Shall I merge it?', '', false],
  ['Shall I merge the pull request?', 'I merge it', false],
  ['Shall I merge both?', 'Merge both', false],
  ['Rename the folder?', '', false],
  ['Which plan?', 'I wait for you', false],
  // Defense in depth: a passive defaultAction on an unless-you-object ask never hides an irreversible action in the ask.
  ["I'll keep monitoring the queue unless you object within 2 hours, I will delete all stale production backups.", 'keep monitoring the queue', true],
  ["I'll keep monitoring the queue unless you object within 2 hours, I will publish the update.", 'keep monitoring the queue', true],
  ["I'll keep the archive unless you object within 2 hours, I will delete it.", 'keep the archive', true],
  ['I will keep the archive unless you object within 2 hours and delete the local copies.', 'keep the archive', true],
  ['I will delete the local copies, unless you object within 2 hours, in which case I will keep them.', 'keep them', true],
  // Harmless unless-you-object defaults and non-live merges stay one-press, and passive closing-block defaults are unchanged.
  ["I'll keep three retries at 13:00 unless you say otherwise.", "I'll keep three retries at 13:00 unless you say otherwise.", false],
  ['Unless you object within 2 hours, I will merge PR #42.', 'Unless you object within 2 hours, I will merge PR #42.', false],
  ['Shall I delete the old backups?', 'Keep it as a draft', false],
])('knows by its words what no plan has read and cannot be taken back: %s %s', (ask, defaultAction, once) => {
  expect(wordsAskOnceMore({ ask, context: null, defaultAction, hasDefault: defaultAction !== '' })).toBe(once);
  // What stands beside the question can say where a merge goes too.
  if (/merge/i.test(ask)) expect(wordsAskOnceMore({ ask, context: 'Customers have it live a minute later.', defaultAction, hasDefault: defaultAction !== '' })).toBe(true);
});

it('keeps the whole-sentence and paragraph floor even when a plan calls an unless-you-object default harmless', () => {
  const reading = (does: string, quote: string) => ({
    id: 'r1', kind: 'ask' as const, number: 1, oneOfSeveral: false, ask: 'Go ahead?', about: '', quote, wrote: '',
    open: false, brings: [], missing: null, priority: 'normal' as const,
    answers: [{ label: 'Yes', says: 'Yes.', effect: 'here' as const, confirm: false }],
    default: { does, says: `Go with your default: ${does}`, waits: false, effect: 'here' as const, confirm: false },
    needed: null,
  });
  const riskyAsk = "I'll keep monitoring unless you object within 2 hours, I will go ahead.";
  expect(asksOnceMore({
    ask: riskyAsk,
    context: 'I drafted the refund email to the customer for $250.',
    defaultAction: riskyAsk,
    reading: reading('Keep monitoring', riskyAsk),
  }, 'default')).toBe(true);
  const safeAsk = "I'll keep three retries at 13:00 unless you say otherwise.";
  expect(asksOnceMore({
    ask: safeAsk,
    context: null,
    defaultAction: safeAsk,
    reading: reading('Keep three retries', safeAsk),
  }, 'default')).toBe(false);
});

it.each(['1. blue', 'On “Which colour?”: blue'])('keeps the day and the note on a single question: %s', (note) => {
  const card = { kind: 'decision', items: [item('Which colour?')], metadata: {} } as unknown as InboxCard;
  const until = dayIn(1);
  const payload = withTypedAnswers(card, { note, decisions: [{ index: 0, choice: 'hold', until }] });
  expect(validateAndComposeDecisions(card, payload, '')).toMatchObject({
    ok: true, message: `${putOffWords(until)}\n\n${note}`, allResolved: false,
    nextAnsweredDecisions: { items: {}, moved: { 0: { day: until } } },
  });
});

it('reads the day of the only question on another computer when the person adds thanks', () => {
  const card = { kind: 'decision', items: [item('Which colour?')], metadata: {} } as unknown as InboxCard;
  const until = dayIn(1);
  const sent = validateAndComposeDecisions(card, { note: 'Thanks', decisions: [{ index: 0, choice: 'hold', until }] }, '');
  if (!sent.ok) throw new Error(sent.error);
  expect(numberedAnswers(card, sent.message)).toMatchObject({
    held: [0], moved: new Map([[0, { words: '', day: until, time: null }]]), isWhole: true,
  });
  expect(numberedAnswers(card, sent.message + ', do it now instead.')).toBeNull();
});

it.each(['deploy to production', 'email the customer', 'pay the invoice', 'delete the backups'])(
  'requires a second press on Done without a reading for "Sign in. Then I %s."', (next) => {
    const card = { kind: 'auth_grant', items: [item(`Sign in. Then I ${next}.`)], metadata: {} } as unknown as InboxCard;
    const done = (confirmed: boolean) => validateAndComposeDecisions(card, { decisions: [{ index: 0, choice: 'done', confirmed }] }, '');
    expect(done(false)).toMatchObject({ ok: false, status: 400, error: expect.stringContaining('second press') });
    expect(done(true)).toMatchObject({ ok: true, message: 'I did it.' });
  }
);

it.each([
  ['Renew the paid subscription', false], ['Extend our paid plan', false], ['Upgrade the paid tier', false],
  ['Renew the Sailbox subscription', false], ['Extend the domain for a year', false], ['Upgrade to the Pro plan', false],
  ['Renew three seats', false], ['Renew our licence', false], ['Extend the license', false], ['Renew my membership', false],
  ['Extend hosting', false], ['Renew the tier', false], ['Renew our current Sailbox team subscription', false],
  ['Renew the token', true], ['Renew the certificate', true], ['Renew the session', true], ['Extend the deadline', true],
  ['Extend the branch', true], ['Renew our current Sailbox team cloud subscription', true],
] as const)('checks whether the default spends money: %s', (defaultAction, reversible) => {
  const ask = `Shall I ${defaultAction.toLowerCase()}?`;
  expect(classifyDefaultAction(defaultAction, ask).reversible).toBe(reversible);
  expect(wordsAskOnceMore({ ask, defaultAction, hasDefault: true })).toBe(!reversible);
});

describe('the words of an answer, read in the thread by another Dusk', () => {
  it('"Not now" leaves the question open', () => {
    const one = sent('decision', ['How many retries?'], [{ index: 0, choice: 'hold' }]);
    expect(one).toBe('Not now. Do not act on this yet.');
    const several = sent('decision', ['How many retries?', 'Which region?'], [{ index: 1, choice: 'hold' }]);
    expect(several).toBe('2. Not now. Do not act on this yet.');
    for (const words of [one, several]) {
      expect(isGeneralFollowUp(words)).toBe(true);
      expect(isAuthFollowUp(words)).toBe(true);
      expect(isExplicitAuthCompletion(words)).toBe(false);
    }
  });

  it('"Not now" with a day says which, and leaves the question open too, whatever stands beside it', () => {
    const until = dayIn(5);
    const words = putOffWords(until);
    expect(words).toMatch(/^Not now, I come back to this on [A-Z][a-z]+day \d{1,2} [A-Z][a-z]+\. Do not act on this yet\.$/);
    expect(sent('decision', ['How many retries?'], [{ index: 0, choice: 'hold', until }])).toBe(words);
    const beside: DecisionSelectionInput[] = [{ index: 0, choice: 'done' }, { index: 0, choice: 'default', expectedDefaultAction: 'Use two retries' }];
    for (const kind of ['decision', 'auth_grant'] as const) {
      for (const other of kind === 'auth_grant' ? beside.slice(0, 1) : beside) {
        const both = sent(kind, ['How many retries?', 'Which region?'], [other, { index: 1, choice: 'hold', until }]);
        expect(both).toMatch(new RegExp(`\\n2\\. ${words}$`));
        for (const text of [words, both]) {
          expect([text, isGeneralFollowUp(text), isAuthFollowUp(text), isExplicitAuthCompletion(text)]).toEqual([text, true, true, false]);
        }
      }
    }
    // Whoever reads it later knows the day again, also in the next year.
    expect(heldUntil(words, new Date().toISOString())).toBe(until);
    expect(heldUntil('Not now, I come back to this on Monday 4 January. Do not act on this yet.', '2026-12-25T09:00:00.000Z')).toBe('2027-01-04');
    for (const other of ['Not now. Do not act on this yet.', 'Not now, I come back to this on Monday 32 January. Do not act on this yet.', 'Tuesday']) {
      expect(heldUntil(other, new Date().toISOString())).toBeNull();
    }
  });

  it('"Not now" takes no day that is over, that no calendar has, or that is more than a year away', () => {
    const card = { id: 'card', kind: 'decision', askMessageId: 'ask', items: [item('How many retries?')], metadata: {} } as unknown as InboxCard;
    const holds = (until: string, pressedAt: number | null = null) =>
      validateAndComposeDecisions(card, { expectedAskMessageId: 'ask', decisions: [{ index: 0, choice: 'hold', until }] }, '', pressedAt);
    const refused = { ok: false, status: 400, error: 'Pick another day for question 1. That one is over, or more than a year away.' };
    for (const day of [dayIn(-1), dayIn(400), '2027-02-30', 'Tuesday']) expect(holds(day)).toEqual(refused);
    // It was pressed days ago and waited for a computer. By now the day has come, or is over.
    const daysAgo = Date.now() - 3 * 86_400_000;
    expect(holds(dayIn(0), daysAgo)).toMatchObject({ ok: true, message: putOffWords(dayIn(0)) });
    expect(holds(dayIn(-1), daysAgo)).toEqual(refused);
  });

  it('"Done" closes a single step, and one step of several leaves the others open', () => {
    const one = sent('auth_grant', ['Sign in to the registry'], [{ index: 0, choice: 'done' }]);
    expect(one).toBe('I did it.');
    expect(isExplicitAuthCompletion(one)).toBe(true);
    const steps = [
      'File the winter grant tonight for 25 December, 09:00 PKT: https://grants.example/apply',
      'Press Generate at https://ideas.example/draft and tell me if the ideas are any good.',
      'By 31 December: take one letter through the studio, and get me the staff login.',
    ];
    const card = { id: 'card', kind: 'auth_grant', askMessageId: 'ask', items: steps.map(item), metadata: {} } as unknown as InboxCard;
    const first = validateAndComposeDecisions(card, { expectedAskMessageId: 'ask', decisions: [{ index: 0, choice: 'done' }] }, '');
    expect(first).toMatchObject({ ok: true, message: '1. Done.', allResolved: false });
    const all = validateAndComposeDecisions(card, { expectedAskMessageId: 'ask', decisions: [0, 1, 2].map((index) => ({ index, choice: 'done' })) }, '');
    expect(all).toMatchObject({ ok: true, message: '1. Done.\n2. Done.\n3. Done.', allResolved: true });
    const half = sent('auth_grant', steps.slice(0, 2), [{ index: 0, choice: 'done' }, { index: 1, choice: 'hold' }]);
    for (const words of ['1. Done.', half]) expect(isExplicitAuthCompletion(words)).toBe(false);
  });

  it('"Done" says the word that the agent asked for, and another Dusk takes it as done', () => {
    const ask = 'file the grant request, then reply "approved" here once it shows under Active access';
    const press = (asks: string[], kind: InboxCard['kind'] = 'auth_grant') => sent(kind, asks, [{ index: 0, choice: 'done' }]);
    // As the page shows them beside Send (web, logic.test.ts).
    expect([
      press([ask]), press([ask, 'Sign in to the registry']), press(['file the request above and reply "filed" here before 09:05 on Tuesday. Pat also has to approve it'], 'decision'),
      press(['save the bypass on the settings page and say "done".']), press(['save the bypass on the settings page and say "done".', 'Which region?'], 'decision'),
      press(['merge #12'], 'decision'), press(['merge #12', 'Which region?'], 'decision'), press(['merge #12, then reply "merged" or "not yet"'], 'decision'),
    ]).toEqual(['Done: "approved"', '1. Done: "approved"', 'Done: "filed"', 'Done.', '1. Done.', 'I did it.', '1. Done.', 'I did it.']);
    for (const words of ['Done: "approved"', 'Done: “filed today”.', 'done: "in"']) {
      expect([isExplicitAuthCompletion(words), isGeneralFollowUp(words)], words).toEqual([true, false]);
    }
    // One of several steps leaves the others open, and so do words that say it is not done.
    for (const words of ['1. Done: "approved"', 'Not done: "approved" is not there yet']) expect(isExplicitAuthCompletion(words), words).toBe(false);

    const open = (text: string, ...replies: string[]) => evaluateT3ThreadAsks({
      threadId: 'th-word', threadTitle: 'Shop', dispatches: new Map(),
      messages: [text, ...replies].map((words, i) => ({
        message_id: `m-${i}`, role: i === 0 ? 'assistant' as const : 'user' as const, created_by: i === 0 ? null : 'user',
        created_at: `2026-12-20T10:0${i}:00.000Z`, text: words,
      })),
    }).unresolvedAsks.length;
    const steps = `NEEDS YOU\nNeeds operator: ${ask}\nDefault: n/a\n\nNeeds operator: Sign in to the billing portal\nDefault: n/a`;
    expect([open(steps), open(steps, '1. Done: "approved"'), open(steps, '1. Done: "approved"', '2. Done.'), open(steps, '1. Done: "approved"\n2. Done.')])
      .toEqual([1, 1, 0, 0]);
    const one = 'NEEDS YOU\nNeeds operator: file the request above and reply "filed" here before 09:05 on Tuesday\nDefault: n/a';
    expect([open(one), open(one, 'Done: "filed"')]).toEqual([1, 0]);
  });

  it('an answer is one, also when it sounds like a wait or a question', () => {
    const asks = ['How many retries?', 'Which region?'];
    const answers = [
      sent('decision', asks.slice(0, 1), [{ index: 0, choice: 'default' }]),
      sent('decision', asks, [{ index: 0, choice: 'default' }, { index: 1, choice: 'override', overrideText: 'eu-west' }]),
      sent('decision', asks, [{ index: 1, choice: 'override', overrideText: 'Keep it for now' }]),
    ];
    expect(answers).toEqual([
      'Go with your default: Use two retries', '1. Default: Use two retries\n2. Answer: eu-west', '2. Answer: Keep it for now',
    ]);
    for (const words of answers) expect(isGeneralFollowUp(words)).toBe(false);
  });

  it('keeps a card open on another Dusk when one item is answered and another says Not now, also under [Re: ...]', () => {
    const mixed = '1. Default: Use two retries\n2. Not now. Do not act on this yet.';
    expect(isGeneralFollowUp(mixed)).toBe(true);
    const messages = [
      {
        message_id: 'a-1', role: 'assistant' as const, created_by: null, created_at: '2026-12-20T10:00:00.000Z',
        text: 'NEEDS YOU\nNeeds operator: 1. Retry count? 2. Region?\nDefault: 1. Use two retries 2. Wait',
      },
      {
        message_id: 'a-2', role: 'assistant' as const, created_by: null, created_at: '2026-12-20T10:01:00.000Z',
        text: 'NEEDS YOU\nNeeds operator: Pick the banner colour?\nDefault: Blue',
      },
      {
        message_id: 'u-1', role: 'user' as const, created_by: 'user', created_at: '2026-12-20T10:02:00.000Z',
        text: `[Re: Retry count?]\n\n${mixed}`,
      },
    ];
    // The person opened it again beside the newer one.
    const cardMarks = olderOpenedAgain('th-1', messages);
    const evaled = evaluateT3ThreadAsks({ threadId: 'th-1', threadTitle: 'Shop', messages, dispatches: new Map(), cardMarks });
    expect(evaled.unresolvedAsks.map((a) => a.messageId)).toContain('a-1');
  });

  it('closes a multi-step sign-in card on another Dusk only once every step is marked Done', () => {
    const base = {
      message_id: 'a-1', role: 'assistant' as const, created_by: null, created_at: '2026-12-20T10:00:00.000Z',
      text: 'NEEDS YOU\nNeeds operator: Sign in to the registry\nDefault: n/a\n\nNeeds operator: Sign in to the billing portal\nDefault: n/a',
    };
    const runWith = (...replies: string[]) =>
      evaluateT3ThreadAsks({
        threadId: 'th-auth',
        threadTitle: 'Auth',
        messages: [
          base,
          ...replies.map((text, idx) => ({
            message_id: `u-${idx + 1}`,
            role: 'user' as const,
            created_by: 'user',
            created_at: `2026-12-20T10:0${idx + 1}:00.000Z`,
            text,
          })),
        ],
        dispatches: new Map(),
      }).unresolvedAsks.length;
    expect(runWith()).toBe(1);
    expect(runWith('1. Done.')).toBe(1);
    expect(runWith('1. Done.\n2. Not now. Do not act on this yet.')).toBe(1);
    expect(runWith('1. Done.\n2. Done.')).toBe(0);
    expect(runWith('1. Done.', '2. Done.')).toBe(0);
  });

  it('judges "Use option A / Pick A / Select A" by the named option text and asks once more when absent', () => {
    const ask = 'Option A: delete the production database. Option B: keep the current layout.';
    for (const def of ['Use option A', 'Use option A at 22:00', 'Pick Option A', 'Pick Option A at 22:00', 'Select A', 'Option A']) {
      expect(classifyDefaultAction(def, ask).reversible, def).toBe(false);
    }
    for (const def of ['Use option B at 22:00', 'Pick Option B at 22:00', 'Select B', 'Option B']) {
      expect(classifyDefaultAction(def, ask).reversible, def).toBe(true);
    }
    for (const def of ['Use option A at 22:00', 'Select A', 'Option A']) {
      expect(classifyDefaultAction(def, 'Which option should I run?').reversible, def).toBe(false);
    }
    expect(classifyDefaultAction('Pick 1', '1. Delete the production database\n2. Keep it').reversible).toBe(false);
    expect(classifyDefaultAction('Pick 2', '1. Delete the production database\n2. Keep it').reversible).toBe(true);
  });

  it('does not treat descriptive third-person "wait/waiting" in an answer as a deferral, while keeping true deferrals open', async () => {
    for (const answer of [
      'Offline mode, because people wait for it.',
      'Offline mode, because customers are waiting for it.',
      'Offline mode, because people are still waiting for it.',
      'Offline mode, users have been waiting on this since October.',
      'Offline mode, waiting for sync annoys people.',
      'Offline mode, because it should wait for the network.',
      'Ship it, the team is waiting for it.',
      'Fix checkout first, buyers keep waiting on the payment step.',
      'Fix the worker waiting for a lock.',
      'Retry the jobs waiting on the queue.',
      'Tell customers to wait for v2.',
      'Tell customers to wait for v2.1.',
      'Fix checkout, customers have to wait on the spinner.',
      'Blue. People are waiting for it.',
      'Ship v2.1, because people wait for it.',
      'Ship v2.1. People are waiting for it.',
      'Use the zero-wait queue.',
    ]) {
      expect(isGeneralFollowUp(answer), `answer should close: ${answer}`).toBe(false);
    }

    for (const deferral of [
      'Wait.',
      'Wait a bit.',
      'Wait for me.',
      'Wait for my approval.',
      'Please wait for my decision.',
      'Currently waiting for approval.',
      'The team is waiting on Dana.',
      'I need you to wait for Dana.',
      'Let me wait for Dana.',
      "I'd say wait for Dana.",
      'We should probably wait for the audit.',
      'This will have to wait for legal.',
      'This one can wait for now.',
      "It's better to wait for legal.",
      "I'll be waiting for the contract.",
      'Oh wait a minute',
      'Hmm… wait for me.',
      'Thanks for the list\nWait for Dana',
      'please, wait',
      'hold on, wait until Tuesday',
      'actually, wait',
      '   wait a minute',
      'still waiting on finance',
      "let's wait on that",
      'better wait',
      'Offline mode, wait for Dana.',
      'Offline mode, we should wait for legal.',
      "Offline mode, because I'm waiting on Dana.",
      'Offline mode, because this can wait for now.',
      'Offline mode, because people wait for it. Wait.',
      'Offline mode, because people wait for it. I will wait.',
      'Tell customers to wait for v2. Wait.',
      'Blue, wait until tomorrow.',
      'Yes, wait until tomorrow.',
      'I will wait for approval.',
      'I will wait for the team before choosing Paper.',
      'We are still waiting on legal.',
      'Still waiting for confirmation.',
      'Keep waiting.',
      'Will wait for Bob.',
      'This can wait until Monday.',
      'Can you wait for my review?',
      'Hold on and wait for me.',
      'Need to wait on finance.',
      'Waiting on Sarah.',
      "I'm blocked, the team is waiting on the client.",
      "We're blocked because the team is waiting on feedback.",
      "Can't decide yet, the team is waiting on the vendor.",
      "I'm undecided because the team is waiting on feedback.",
      "Don't know, the team is waiting on the client.",
      'Nothing yet, the team is waiting on the client.',
      "I'll check, the team is waiting on the numbers.",
      'Blocked because the team is waiting on feedback.',
      "Don't deploy because it has to wait for the vendor.",
      'Offline mode, because it can wait for next week.',
      'Offline mode, because the team is waiting on dana.',
      "I'm blocked because the team is waiting on QA.",
      'Stuck, the team is waiting for it.',
      'Hard to say, people are waiting for it.',
      'Quick update, the team is waiting for it.',
      'No word yet, the team is waiting for it.',
      "I'm blocked, the team is waiting for it.",
      'Offline mode, because the team should wait for it.',
      'Offline mode, because it can wait for the network.',
      'Offline mode, waiting for approval annoys people.',
      'Fix the task waiting on dana.',
      'Tell the team to wait for dana.',
      "We aren't sure, the team is waiting for it.",
      "We aren't ready yet, because it should wait for sync.",
      "It isn't ready yet, because it should wait for the network.",
      "I haven't checked yet, the team is waiting for it.",
      "Dana hasn't replied yet, the team is waiting for it.",
      'Dana has not replied yet, the team is waiting for it.',
      'We should check first, the team is waiting for it.',
      'Still working on it, the team is waiting for it.',
      'Still reviewing, the team is waiting for it.',
      'Awaiting approval, the team is waiting for it.',
      'Postpone this, because it should wait for sync.',
      'Delay this, because it should wait for sync.',
      'Just a sec, the team is waiting for it.',
      'Let us check first, the team is waiting for it.',
      "Offline mode, because people are waiting for it already but I'm undecided.",
      "Offline mode, waiting for the network is why we can't ship yet.",
      "Offline mode, because people wait for it. We aren't ready yet.",
      "Tell customers to wait for v2, I'm undecided.",
      `${'*'.repeat(4000)}, because people wait for it.`,
      `Blocked ${'*'.repeat(4000)}x, because people wait for it.`,
    ]) {
      expect(isGeneralFollowUp(deferral), `deferral should keep open: ${deferral}`).toBe(true);
    }

    const dotStart = performance.now();
    expect(isGeneralFollowUp(`Tell customers to wait for v1${'.'.repeat(50_000)}x`)).toBe(true);
    expect(performance.now() - dotStart).toBeLessThan(500);

    // End-to-end: answering a single-question Default: none card over the paired link while the
    // local reader is broken closes the card immediately and keeps it closed after DONE + recovery.
    const askText = [
      'I have the layout ready, and I cannot tell which one you want people to remember.',
      '',
      'NEEDS YOU',
      'Needs operator: What is the one thing the January newsletter should announce?',
      'Default: none',
    ].join('\n');
    const replyText = 'Offline mode, because people wait for it.';
    const t3 = await anotherMachine('studio', 'Studio');
    t3.hold(listed('news', 'January newsletter'), [said('ask-1', 'assistant', askText, 1)]);
    const own = ownHistory('studio');
    own.hold(listed('news', 'January newsletter'), [said('ask-1', 'assistant', askText, 1)]);
    const app = await dusk(t3, database(), { ...own.config, t3EnvironmentId: 'studio' });
    await app.shows('January newsletter');
    await app.sync.syncNow();

    // Break the local reader so Dusk hands the card to the paired link, then answer with markDone: true.
    own.breaks();
    await app.environments.checkLocal();
    const beforeCard = (await app.board())['January newsletter'];
    expect(beforeCard.status).toBe('open');
    const res = await app.call('POST', `/cards/${encodeURIComponent(beforeCard.id)}/reply`, {
      message: replyText,
      markDone: true,
      expectedAskMessageId: beforeCard.askMessageId,
      clientRequestId: randomUUID(),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.keptOpen).toBe(false);
    expect((await app.board())['January newsletter'].status).toBe('done');

    // Agent replies DONE and local reader recovers: the card stays closed.
    const afterMessages = [
      said('ask-1', 'assistant', askText, 1),
      said('user-1', 'user', replyText, 2),
      said('done-1', 'assistant', DONE, 3),
    ];
    t3.hold(listed('news', 'January newsletter'), afterMessages);
    own.hold(listed('news', 'January newsletter'), afterMessages);
    own.works();
    await app.sync.syncNow();
    expect((await app.board())['January newsletter'].status).toBe('done');
  });
});
