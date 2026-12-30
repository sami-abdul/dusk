import { describe, expect, it } from 'vitest';
import { localDateOffset } from '@/lib/api';
import type { InboxCard, NeedsOperatorItem } from '@/lib/types';
import {
  agentsTime,
  answerKey,
  answerWords,
  applyReviewLatestToDraft,
  buildRowModels,
  buildSelections,
  canTakeAllDefaults,
  choiceLabel,
  choicesFor,
  chosenAs,
  emptyDraft,
  goesAtOnce,
  hasMultipleDecisionAsksInPlay,
  inOrder,
  isDraftEmpty,
  isPending,
  isRowAskStale,
  isRowDefaultStale,
  isRowDraftStale,
  outcomeWords,
  parseStoredDraft,
  pendingRows,
  previewReply,
  proposalLine,
  readAnswered,
  readRevisions,
  reconcileDecisionDraftAfterConflict,
  remainingAfter,
  rowDraftStaleReason,
  rowDue,
  safeDefaultRows,
  saysMore,
  selectionFor,
  selectSafeDefaults,
  sendsWords,
  sendSummary,
  storedDraft,
  willResolve,
  withoutSent,
  withOpenTexts,
  type DecisionDraft,
  type RowDraft,
} from '../logic';

const item = (ask: string, extra: Partial<NeedsOperatorItem> = {}): NeedsOperatorItem => ({
  ask,
  defaultAction: 'Use three retries',
  hasDefault: true,
  reversible: true,
  deadlinePkt: null,
  ...extra,
});

type CardBits = Pick<InboxCard, 'kind' | 'askMessageId' | 'items' | 'metadata' | 'askReading'>;
const card = (items: NeedsOperatorItem[], extra: Partial<CardBits> = {}): CardBits => ({
  kind: 'decision',
  askMessageId: 'msg_1',
  items,
  metadata: {},
  ...extra,
});

const mixed = card([
  item('Pick the retry count'),
  item('Drop the old table', { defaultAction: 'Drop it tonight', reversible: false }),
  item('Which region should it run in', { defaultAction: '', hasDefault: false }),
]);

describe('row models', () => {
  it('keep what stands beside an ask apart from its context', () => {
    const [row, plain] = buildRowModels(card([item('Pick the retry count', { context: 'For the import.', beside: ' The tests are green. ' }), item('Pick a colour', { beside: null })]));
    expect([row.context, row.beside]).toEqual(['For the import.', 'The tests are green.']);
    expect([plain.context, plain.beside]).toEqual([null, undefined]);
  });

  it('offers only the choices the server accepts for each kind of item', () => {
    const [safe, irreversible, open] = buildRowModels(mixed);
    expect(choicesFor(safe)).toEqual(['default', 'override', 'hold']);
    expect(proposalLine(safe)).toEqual({ lead: 'Agent will:', text: 'Use three retries' });

    expect(choicesFor(irreversible)).toEqual(['approve', 'done', 'override', 'hold']);
    expect(proposalLine(irreversible)).toEqual({ lead: 'Agent will, once you approve:', text: 'Drop it tonight' });

    expect(open.hasDefault).toBe(false);
    expect(choicesFor(open)).toEqual(['override', 'hold']);
    expect(proposalLine(open)).toEqual({ lead: 'The agent waits for your answer.', text: null });
  });

  const labels = (row: ReturnType<typeof buildRowModels>[number]) => choicesFor(row).map((choice) => choiceLabel(choice, row));
  /** A question whose default names no step, as the server sends it. */
  const waits = (ask: string, defaultNote: string | undefined, extra: Partial<NeedsOperatorItem> = {}) =>
    item(ask, { defaultAction: '', hasDefault: false, reversible: false, defaultNote, ...extra });

  it.each([
    'Your OK for three of the five texts',
    'Your answer on the page title',
    'Your reply, so I can go on with the app',
    'Your answer to the two questions',
    'Your answers to these',
    'Your reply to all three',
    'Your answer to the first of the three questions',
    'Your answer to why the price changed',
    'Your reply by number on the eleven Linear rows',
    'Your reply to this',
    'Your reply to both',
    'Your answer to it',
    'Your reply, so I can post it on the page',
    'Your OK to 12 of the 15 texts',
    'Your answer to the question about the client',
    'Your answer on the client question',
    'Your answer to the point about the team',
    'Your answer to the offer',
    'Your OK for two of the four texts',
    'A yes or changes on the five decisions, and the text for Saturday',
    'Your yes to the wording. Then the day for the call.',
    'Your OK on the text, plus the price',
    'Your yes to the text, and also the day for the call',
    'Your OK and the budget',
    'Confirm whether the weekly post should also go out on Thursday, and let us know when you want the older changes applied',
    'Your reply on the price',
    'Your answer about the price',
    'Your answer by Friday',
    'Your answer, so I can go on',
    'Your answer on the three desk decisions, the six on the list, and the nine rows still open',
    'Your OK on which of the two texts to send', 'Your go on one of the two drafts', 'Your yes to either draft',
    'Your yes to the wording and a date for the call', 'Your go on option 1 and your user ID', 'Your OK on the wording, the price',
    'Your yes to the wording, and your user ID', 'Your answer on the price',
    'Your OK and say how to send it', 'Your go and say the date', 'Your OK, tell me the price',
    'Your yes to what to write', 'Your go on when to start', 'Your OK on where to send it', 'Your go on who to ask',
    'Confirm points 1 and 2, or tell me what to change', 'Confirm option 1 or 2',
    'Your reply', 'Your reply on the three rows', 'Your reply to 2', 'Your reply to both questions',
    'Give me the exact day for the call', 'Give me a short name for the shop', 'The exact time of the call',
    'Your travel dates for the trip', 'Two dates for the call', 'Your two answers', 'The three decisions from the last call',
    'Set a new day for the call', 'Your reply by number.', 'Your reply by number on the eleven rows.',
    'Your reply on the three points', 'Your answer to the second question', 'The answers to both questions',
    'Your choice of the two names', 'The price you want', 'The amount for the invoice', 'A deadline for the report',
    'Set a deadline for the report', 'Your phone number', 'Your order number', 'Your email address',
    'Let me know which day', 'Let me know how many seats', 'Let me know the price',
    'Propose two times for the call', 'Suggest another day', 'Confirm Monday or Tuesday',
    "Confirm points 1 and 2, or say 'defaults'", 'A go on option 1, and whether to raise option 2.',
    'Your yes and which date to use', 'Your OK on the price and what to charge', 'A go and tell me the day',
    'Give me the day for the call', 'Give me a name for the shop', 'Send me your user ID',
    'Let me know the day of the move', 'Tell me the number', 'Could you send me the counts?',
    'A day for the test.', 'The date of the next call, so the switch can move to the day after it.',
    'A time for the call', 'Your user ID', 'Your answer on the three points.', 'Your decision on the price',
    'The counts from Friday onward.', 'Set a day for the call.', 'Suggest a time for the call',
    'Fix a day for the call', 'By 18:30, please propose a date for the test.',
    'Confirm which cards to update.', 'Confirm 9 am or 9 pm for the call.', 'Confirm whether to use red or blue.',
    'One yes for all three, or tell me which to leave off', 'Your yes to this, or a different date.',
  ])('asks for words without Done or approval for "%s"', (ask) => {
    const [row] = buildRowModels(card([waits(ask, undefined)]));
    expect(labels(row)).toEqual(['Answer', 'Not now']);
  });

  it.each([
    'Your OK to call the bank',
    'Your OK to invite the team',
    'Your OK to the plumber',
    'Your OK to the changes',
    'Your OK to the two texts',
    'Your yes to the new text',
    'A yes to the invoice',
    'Your OK to the client text',
    'Your yes to the team page',
    'Your OK to the owner\'s draft',
    'Your yes to the owner\'s draft',
    'Confirm whether to keep the old folder where it is',
    'Your go-ahead for the deploy. I start when you say so.',
    'Your go-ahead for the update when the tests pass',
    'A yes to the text, so I can post it in the app.',
    'A yes to this text, so I can give it to Dana. The prices are still open.',
    'Confirm whether you want me to pass the ticket to Dana as the first thing today, and send the reply above only if the picture needs a word',
    'A go to create the made-up records in staging',
    'Give me a yes for the text', 'Give me the go for option 1', 'The go for the deploy',
    'Your OK on the text', 'Your go-ahead for the deploy', 'Your yes to the wording, then I send it.',
    'A yes to this text, so I can send it on.', 'Your yes to the wording.', 'A go on option 1.',
    'Confirm whether to close the old ticket.',
  ])('offers Yes only on the ordinary item for "%s"', (ask) => {
    const [ordinary, sensitive] = buildRowModels(card([waits(ask, undefined), waits(ask, undefined, { sensitive: true })]));
    expect(labels(ordinary)).toEqual(['Yes', 'Answer', 'Not now']);
    expect(ordinary.presses[0]).toMatchObject({ choice: 'approve', label: 'Yes', unread: true });
    expect(labels(sensitive)).toEqual(['Answer', 'Not now']);
  });

  it('keeps the existing choices and Send step for a go-ahead to somebody else', () => {
    const [row] = buildRowModels(card([waits('Your go-ahead to Dana', undefined)]));
    expect(labels(row)).toEqual(['Done', 'Approve', 'Answer', 'Not now']);
    expect(row.presses.map(goesAtOnce)).toEqual([false, false]);
  });

  it.each([
    'Your OK to customers',
    'Your OK to her',
    'Your OK to him',
    'Your OK to them',
    'Your OK to the landlord',
    'Your OK to the new supplier',
    'Your OK to the owner, so they can start',
    'Your OK to our two biggest customers',
    'Your OK to the bosses',
    'Your OK to my colleague',
    'Your OK to the bank',
    'Your OK to the new client',
    'Your OK to Dana, so she can start', 'Your OK to the client', 'Your OK to both clients',
    'Your OK to the customer', 'Your OK to the team', 'Your yes to the invitation in the calendar',
    'Your yes in the portal', 'Your OK in the app', 'Your OK on the phone',
  ])('keeps Done for permission given elsewhere: "%s"', (ask) => {
    const [row] = buildRowModels(card([waits(ask, undefined)]));
    expect(labels(row)).toEqual(['Done', 'Answer', 'Not now']);
  });

  it.each([
    'Your reply to the plumber about Tuesday',
    'Your answer to the hotel',
    'Your reply to the email from the bank',
    'Your reply to the invitation',
    'Your reply on GitHub',
    'Your answer in Linear',
    'Your reply in Gmail',
    'Your answer on Notion',
    'Your reply to the landlord about the rent',
    'Your answer to the supplier',
    'Your answer to the owner about the price',
    'Your reply to the accountant by Friday',
    'Your reply to the agency',
    'Your answer to both families',
    'Your reply to all agencies',
    'Your answer on the pull request',
    'Your answer on Slack',
    'Your answers on the visa form',
    'Set a day for the call through Calendly',
    'Your reply on the pull request', 'Your reply by email to Dana', 'Your answer for the client about the price',
    'Your reply to both clients', 'Your name on the contract', 'Your number on the form', 'Your user ID on the sheet',
    'The date on the contract', 'Set a day for the call through the calendar', 'Set a date via the portal',
    'Set a time using the app', 'Confirm the payment in the bank app, or tell me what stops you',
    'Your answer to Dana about the price', 'The answer to Dana', 'Your answer to the client, if you have not sent it',
    'Your reply to Dana', 'Set a day for the call in the calendar', 'Set the date for the release in the calendar',
    'Set a time for the call with Dana', 'Fix the time of the backup job', 'Confirm the payment in the bank app or by phone',
    'Confirm the booking with the hotel or cancel it', 'Confirm your email address or phone number in the portal',
    'The number on the invoice, then pay it', 'The date in the contract, then sign it', 'Let me know when you have signed in',
    'Set the date on the server to UTC', 'Set a limit of 20 euros in the console',
    'Set the NPM_TOKEN secret in the repository settings', 'Book a room for the 14th',
    'Agree a time with Dana for the call on Thursday.', 'Give me write access to the repository',
    'Send me an invite to the workspace', 'Send me the signed contract', 'Send Dana the link',
    'The reply to Dana about 10:15 PM, if you have not sent it.', 'The call with Dana, then one line to me on what was said.',
    'A test mail and a sign-in at the registrar.', 'The sign-in at the registrar', 'A review of #12', 'The approval on #12',
    'Confirm the grant is approved and shows under Active access', 'Before 23 December, 12:00: file the request, and send your user ID',
  ])('keeps Done for the first step of "%s"', (ask) => {
    const [row] = buildRowModels(card([waits(ask, undefined)]));
    expect(labels(row)).toContain('Done');
  });

  it.each([
    // These do something later, so the agent goes on with its own words.
    ['wait until 18:00, then use the small plan', 'Go with your default: wait until 18:00, then use the small plan'],
    ['use the defaults above', 'Go with your default: use the defaults above'],
  ])('shows the default that names no step but does something, and lets the person agree: %s', (defaultNote, says) => {
    const [row] = buildRowModels(card([waits('Merge pull request 214?', defaultNote)]));
    expect(proposalLine(row)).toEqual({ lead: 'Default:', text: defaultNote });
    expect(labels(row)).toEqual(['Approve default', 'Go ahead', 'Something else', 'Not now']);
    const { selections } = buildSelections([row], { ...emptyDraft('msg_1'), rows: { '0': { choice: 'default', text: '' } } });
    expect(selections).toEqual([expect.objectContaining({ choice: 'default', expectedDefaultAction: defaultNote })]);
    expect([previewReply([row], selections), willResolve([row], selections)]).toEqual([says, true]);
    // The yes to the ask is another answer, and goes out in its own words.
    const yes = buildSelections([row], { ...emptyDraft('msg_1'), rows: { '0': { choice: 'approve', text: '' } } }).selections;
    expect([yes[0].expectedDefaultAction, previewReply([row], yes)]).toEqual(['', 'Approved. Please proceed.']);
  });

  it.each([
    ['wait, because a sent message cannot be taken back'], ['Wait. The domain cannot be returned.'], ['wait'], ['Nothing happens until you answer.'],
    // These are filed as a step, and only wait all the same.
    ['Keep it due today until you decide.', true], ['The page stays as it is until you decide', true], ['The repair is not built until you say so.', true],
  ])('has a line and no button for a default that only waits: %s', (words, isFiled = false) => {
    const [row, open] = buildRowModels(card(['Merge pull request 214?', 'Which day for the photos?'].map((ask) => (isFiled ? item(ask, { defaultAction: words }) : waits(ask, words)))));
    expect(proposalLine(row)).toEqual({ lead: 'Until you answer:', text: words });
    expect([labels(row), labels(open)]).toEqual([['Approve', 'Answer', 'Not now'], ['Answer', 'Not now']]);
    expect([row.safe, safeDefaultRows([row, open], emptyDraft('msg_1')), canTakeAllDefaults([row, open], emptyDraft('msg_1'))]).toEqual([false, [], false]);
    // The yes is one to the question. One to the default, from a page of before, sends nothing.
    const pick = (choice: 'default' | 'approve') => buildSelections([row], { ...emptyDraft('msg_1'), rows: { '0': { choice, text: '' } } }).selections;
    expect([pick('default'), pick('approve')[0].expectedDefaultAction, previewReply([row], pick('approve'))]).toEqual([[], '', 'Approved. Please proceed.']);
  });

  it.each([
    [undefined, 'The agent waits for your answer.'],
    ['none', 'The agent waits for your answer.'],
    ['None.', 'The agent waits for your answer.'],
    ['nothing', 'The agent waits for your answer.'],
    ['n/a', 'The agent waits for your answer.'],
    ['TBD', 'The agent waits for your answer.'],
    ['no default, because a sent message cannot be taken back', 'The agent waits for your answer: a sent message cannot be taken back.'],
    ['No default. The domain cannot be returned.', 'The agent waits for your answer. The domain cannot be returned.'],
    ['No default: I use the small plan at 18:00', 'If you do not answer: No default: I use the small plan at 18:00'],
  ])('has nothing to agree with when the text gives no default, and says why: %s', (defaultNote, line) => {
    const [row] = buildRowModels(card([waits('Merge pull request 214?', defaultNote)]));
    const { lead, text } = proposalLine(row);
    expect([lead, text].filter(Boolean).join(' ')).toBe(line);
    expect(labels(row)).toEqual(['Approve', 'Answer', 'Not now']);
  });

  it('offers no "Approve default" when an open or choice question says Default: none', () => {
    const [open, choice, yesNo] = buildRowModels(card([
      waits('What is the one thing the January newsletter should announce?', 'none'),
      waits('Keep the long page or the short one?', 'None.'),
      waits('Keep the new gallery?', 'none'),
    ]));
    expect(proposalLine(open)).toEqual({ lead: 'The agent waits for your answer.', text: null });
    expect(proposalLine(choice)).toEqual({ lead: 'The agent waits for your answer.', text: null });
    expect(proposalLine(yesNo)).toEqual({ lead: 'The agent waits for your answer.', text: null });
    expect(labels(open)).toEqual(['Answer', 'Not now']);
    expect(labels(choice)).toEqual(['Answer', 'Not now']);
    expect(labels(yesNo)).toEqual(['Approve', 'Answer', 'Not now']);
  });

  it('takes the defaults of several questions at once, and leaves out each that only waits', () => {
    const rows = buildRowModels(card([
      item('Which banner goes up?', { defaultAction: 'Use the winter one' }),
      waits('Which three texts go live?', 'wait, because a text on the page is seen at once'),
      waits('Change the price rule?', 'no change'),
      item('Which day for the photos?', { defaultAction: 'Use Monday' }),
      item('Who writes the newsletter?', { defaultAction: 'Nobody is asked until you say so' }),
    ]));
    expect(rows.map((row) => labels(row).includes('Approve default'))).toEqual([true, false, false, true, false]);
    expect(canTakeAllDefaults(rows, emptyDraft('msg_1'))).toBe(false);
    const { selections } = buildSelections(rows, selectSafeDefaults(rows, emptyDraft('msg_1')));
    expect([previewReply(rows, selections), willResolve(rows, selections)]).toEqual(['1. Default: Use the winter one\n4. Default: Use Monday', false]);
  });

  it('keeps the step of the person apart from the default to wait for it', () => {
    const plan = { sensitive: true, reversible: false };
    const [signIn, later, message] = buildRowModels(card([
      waits('Sign in to the registry.', 'none, I wait for you', plan),
      waits('Sign in to the bank.', 'wait until 18:00, then I use the old token', plan),
      item('Send the reply to Dana?', { defaultAction: 'Send it at 17:00', ...plan }),
    ], { kind: 'auth_grant' }));
    expect(labels(signIn)).toEqual(['Done', 'Answer', 'Not now']);
    expect(labels(later)).toEqual(['Approve default', 'Done', 'Something else', 'Not now']);
    expect(labels(message)).toEqual(['Approve default', 'Something else', 'Not now']);
    const pick = (row: typeof signIn, choice: 'approve') =>
      buildSelections([row], { ...emptyDraft('msg_1'), rows: { [row.index]: { choice, text: '' } } }).selections;
    // What reaches somebody or something stays open until the person did it.
    for (const row of [later, message]) {
      const staged = pick(row, 'approve');
      expect([staged[0].awaitOperator, previewReply([row], staged), willResolve([row], staged)]).toEqual([
        true, 'I approve the plan. Wait for me to complete this step.', false,
      ]);
    }
    // The page says which words of the agent it showed, and asks again when they changed since.
    const words = 'wait until 18:00, then I use the old token';
    expect([pick(later, 'approve')[0].expectedDefaultAction, pick(message, 'approve')[0].expectedDefaultAction]).toEqual([words, 'Send it at 17:00']);
    expect(['wait until Friday', words].map((baseDefaultAction) => isRowDefaultStale(later, { choice: 'approve', text: '', baseDefaultAction }))).toEqual([true, false]);
    expect(safeDefaultRows([signIn, later, message], emptyDraft('msg_1'))).toEqual([]);
  });

  it('asks for a press of its own when the default does something later, or the ask points at what the card does not show', () => {
    const rows = buildRowModels(card([
      waits('Merge pull request 214?', 'wait until Friday, then I send the email to Dana'),
      item('Approve the plan I outlined above.', { defaultAction: 'Proceed' }),
      waits('Which day for the photos?', 'wait'),
    ]));
    expect(rows.map(labels)).toEqual([
      ['Approve default', 'Go ahead', 'Something else', 'Not now'], ['Approve default', 'Something else', 'Not now'], ['Answer', 'Not now'],
    ]);
    expect(safeDefaultRows(rows, emptyDraft('msg_1'))).toEqual([]);
    expect(canTakeAllDefaults(rows, emptyDraft('msg_1'))).toBe(false);
  });

  it('asks again when the words of a default to wait changed since it was chosen', () => {
    const [row] = buildRowModels(card([waits('Merge pull request 214?', 'wait until Friday')]));
    expect(isRowDefaultStale(row, { choice: 'default', text: '', baseDefaultAction: 'wait' })).toBe(true);
    expect(isRowDefaultStale(row, { choice: 'default', text: '', baseDefaultAction: 'wait until Friday' })).toBe(false);
    expect(isRowDefaultStale(row, { choice: 'approve', text: '', baseDefaultAction: '' })).toBe(false);
  });

  it('shows a deadline as the list does, in the time of the person who looks', () => {
    const now = Date.parse('2026-12-23T14:00:00.000Z');
    const [timed, dayOnly, urgent, open, bare] = buildRowModels(card([
      item('A', { deadlinePkt: '22:05 PKT', deadlineAt: '2026-12-23T17:05:00.000Z' }),
      item('B', { deadlinePkt: 'Friday', deadlineAt: '2026-12-25T13:00:00.000Z' }),
      item('C', { deadlinePkt: 'Now', deadlineAt: null }),
      item('D'),
      item('E', { deadlinePkt: '22:05 PKT' }),
    ]));
    const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(Date.parse('2026-12-23T17:05:00.000Z'));
    expect(rowDue(timed, now)?.label).toMatch(new RegExp(`^Due \\w+ ${clock}$`));
    expect(rowDue(timed, now)?.label).not.toContain('PKT');
    expect(rowDue(timed, Date.parse('2026-12-23T19:05:00.000Z'))?.label).toBe('Overdue 2h');
    expect(rowDue(dayOnly, now)?.label).toBe('Due 25 Dec');
    expect(rowDue(urgent, now)?.label).toBe('Now');
    expect(rowDue(open, now)).toBeNull();
    expect(rowDue(bare, now)).toBeNull();

    // `needed` takes precedence over `deadlineAt`, converts to viewer zone, and never shows 00:00 or 18:00 when `at` is null.
    const [neededTimed, neededDayOnly] = buildRowModels(card([
      item('F', {
        deadlinePkt: '18:00 PKT',
        deadlineAt: '2026-12-23T13:00:00.000Z',
        needed: { day: '2026-12-29', at: '2026-12-29T05:00:00.000Z', is: 'by', quote: 'Tue 10:00 PKT', messageId: 'm1', saidBy: 'person' },
      }),
      item('G', {
        deadlinePkt: '18:00 PKT',
        deadlineAt: '2026-12-23T13:00:00.000Z',
        needed: { day: '2026-12-29', at: null, is: 'from', quote: 'Tuesday next week', messageId: 'm2', saidBy: 'person' },
      }),
    ]));
    expect(rowDue(neededTimed, now, 'Europe/Istanbul')?.label).toBe('Due Tue 08:00');
    expect(rowDue(neededDayOnly, now, 'Europe/Istanbul')?.label).toBe('From 29 Dec');
    expect(rowDue(neededDayOnly, now, 'Europe/Istanbul')?.label).not.toMatch(/00:00|18:00/);
  });

  it.each([
    'none', 'wait', 'wait for your choice', 'I will wait', 'I will wait for your answer',
    'no default proposed', 'no default', 'wait for operator', 'hold until you reply',
    'do not proceed', 'nothing', 'n/a', 'I’ll wait for you.',
  ])('takes %s for no step, even on a cached reversible row, and drops stale approvals', (defaultAction) => {
    const rows = buildRowModels(card([item('Who is on call?', { defaultAction })]));
    expect(rows[0]).toMatchObject({ hasDefault: false, reversible: false, defaultAction: '', safe: false });
    expect(choicesFor(rows[0])).toEqual(['override', 'hold']);
    expect(buildSelections(rows, { ...emptyDraft('msg_1'), rows: { '0': { choice: 'approve', text: '' } } }).selections).toEqual([]);
  });

  it.each([
    'Which branch should I use, blue or amber?', 'What is the target repository?', 'Who will review the article?',
    'Where should we store the logs?', 'When should we schedule the demo?', 'How should we name the column?', 'X or Y?',
  ])('only offers approval for %s when there is a proposal', (ask) => {
    const [open, proposed] = buildRowModels(card([
      item(ask, { hasDefault: false, defaultAction: '' }), item(ask, { defaultAction: 'Choose blue', reversible: false }),
    ]));
    expect(choicesFor(open)).toEqual(['override', 'hold']);
    expect(choicesFor(proposed)).toEqual(['approve', 'override', 'hold']);
  });

  it.each([
    'Choose blue', 'Choose A', 'Choose the blue branch', 'Can I push, yes or no?',
    'May I run the rehearsal now?', 'Can I push the hotfix?', 'Should I enable the flag?', 'Shall I delete the old branch?',
  ])('preserves approval for %s without a step to approve', (ask) => {
    const [row] = buildRowModels(card([item(ask, { defaultAction: 'Wait for your choice' })]));
    expect(choicesFor(row)).toEqual(['approve', 'override', 'hold']);
  });

  it.each(['Approve prod-db-cutover', 'Merge org/repo#42', 'Deploy to staging'])('takes "Done" as well as a yes for the order "%s"', (ask) => {
    const [row] = buildRowModels(card([item(ask, { defaultAction: 'Wait for your choice' })]));
    expect(choicesFor(row)).toEqual(['done', 'approve', 'override', 'hold']);
  });

  it('asks whether a step of the person is done, and never offers a yes to it', () => {
    const bare = { defaultAction: '', hasDefault: false, reversible: false };
    const rowOf = (ask: string, extra: Partial<NeedsOperatorItem> = {}, kind: InboxCard['kind'] = 'decision') =>
      buildRowModels(card([item(ask, { ...bare, ...extra })], { kind }))[0];
    for (const row of [
      rowOf('Sign in to the registrar', {}, 'auth_grant'),
      rowOf('Approve the reply', {}, 'outbound_draft'),
      rowOf('Send the draft to the client', { sensitive: true }),
    ]) {
      expect(labels(row)).toEqual(['Done', 'Answer', 'Not now']);
      // A page from before kept a yes for such a step. It sends nothing.
      expect(buildSelections([row], { ...emptyDraft('msg_1'), rows: { '0': { choice: 'approve', text: '' } } }).selections).toEqual([]);
    }
    const signIn = rowOf('Sign in to the registrar', {}, 'auth_grant');
    const { selections } = buildSelections([signIn], { ...emptyDraft('msg_1'), rows: { '0': { choice: 'done', text: '' } } });
    expect(previewReply([signIn], selections)).toBe('I did it.');
    expect(willResolve([signIn], selections)).toBe(true);
    // A step stays one when it is asked as a question. One that ends with words for the agent has only words as its answer.
    for (const ask of [
      'Can you sign in to the registry?',
      'Sign in to AWS?',
      'Log in to the payments portal?',
      'Approve the AWS SSO grant?',
      'Have you signed in to GitHub?',
      'Signed in to the portal?',
    ]) {
      expect(labels(rowOf(ask, { sensitive: true })), ask).toEqual(['Done', 'Answer', 'Not now']);
    }
    expect(labels(rowOf('Signed in to the portal?'))).toEqual(['Done', 'Answer', 'Not now']);
    expect(labels(rowOf('Sign in to the registry and send me the code it shows', { sensitive: true }))).toEqual(['Answer', 'Not now']);
  });

  it.each([
    'Unless you object within 2 hours, I will archive the work and delete the local copies.',
    'I will approve the change unless you object first.',
    'Unless you stop me, we’ll publish the report.',
    "I'll leave it as it is unless you tell me otherwise.",
  ])('leaves the answer to the person when the agent will act: %s', (ask) => {
    const [row] = buildRowModels(card([item(ask, { defaultAction: '', hasDefault: false })]));
    expect(labels(row)).toEqual(['Answer', 'Not now']);
  });

  it('offers Done on every row that asks the person to do something, also beside a default, and hides it on plain questions', () => {
    const bare = { defaultAction: '', hasDefault: false, reversible: false };
    // Three requests on one sign-in card where only the third row mentions a login.
    const three = buildRowModels(card([
      item('File the winter grant tonight for 25 December, 09:00 PKT: https://grants.example/apply', bare),
      item('Press Generate at https://ideas.example/draft and tell me if the ideas are any good.', bare),
      item('By 31 December: take one letter through the studio, and get me the staff login.', { ...bare, sensitive: true }),
    ], { kind: 'auth_grant' }));
    for (const row of three) expect(labels(row)).toEqual(['Done', 'Answer', 'Not now']);
    const firstOnly = buildSelections(three, { ...emptyDraft('msg_1'), rows: { '0': { choice: 'done', text: '' } } }).selections;
    expect([previewReply(three, firstOnly), willResolve(three, firstOnly), remainingAfter(three, firstOnly)]).toEqual(['1. Done.', false, 2]);
    const allDone = buildSelections(three, {
      ...emptyDraft('msg_1'),
      rows: { '0': { choice: 'done', text: '' }, '1': { choice: 'done', text: '' }, '2': { choice: 'done', text: '' } },
    }).selections;
    expect([previewReply(three, allDone), willResolve(three, allDone)]).toEqual(['1. Done.\n2. Done.\n3. Done.', true]);

    // A row with a question mark stays Answer and Not now, beside a task row that gets Done.
    const mixedQuestion = buildRowModels(card([
      item('File the winter grant tonight: https://grants.example/apply', bare),
      item('Which account should the receipt go to?', bare),
    ]));
    expect(mixedQuestion.map(labels)).toEqual([['Done', 'Answer', 'Not now'], ['Answer', 'Not now']]);

    // A task with a concrete default or a default to wait offers Approve default, Done, Something else, Not now.
    const withDefaults = buildRowModels(card([
      item('File the winter grant tonight: https://grants.example/apply', { defaultAction: 'Remind you tomorrow at 09:00', hasDefault: true, reversible: true }),
      waits('Upload the signed PDF to the portal', 'wait until Friday'),
    ]));
    for (const row of withDefaults) expect(labels(row)).toEqual(['Approve default', 'Done', 'Something else', 'Not now']);
  });

  const task = ['Done', 'Answer', 'Not now'];
  const taskOrYes = ['Done', 'Approve', 'Answer', 'Not now'];
  const words = ['Answer', 'Not now'];
  // The ask, its buttons without a default, and what "Done" tells the agent about the only question.
  it.each<[string, string[], string?]>([
    ['file the request above and reply "filed" here before 09:05 on Tuesday. Pat also has to approve it', task, 'Done: "filed"'],
    ['file the request above, then reply "approved" here once it\'s active', task, 'Done: "approved"'],
    ['save the bypass on the settings page and say "done".', task, 'Done.'],
    ['Please send this message to Sam Patel: "Hi Sam, we updated the March invoice."', task, 'I did it.'],
    ['send this to Robin by 18:30.', task, 'I did it.'],
    ['Send Robin two texts', task, 'I did it.'],
    ['send Pat the reply. Also revoke the grant if you haven\'t, though it ended at 13:00 anyway.', task, 'I did it.'],
    ['before 23 December, 12:00: file the request, and send your user ID', task, 'I did it.'],
    ['ABC-12, name a login for the benchmark', words],
    ['merge #12', taskOrYes, 'I did it.'],
    ['approve #16.', taskOrYes, 'I did it.'],
    ['open the app and send the coach one message', task, 'I did it.'],
    ['get one approval on #235 from Pat, and check two tasks today', task, 'I did it.'],
    ['OK to merge #12?', ['Approve', 'Answer', 'Not now']],
    ['Which of the two wordings do you want?', words],
    ['who creates the test accounts, you or Pat.', words],
    ['reply "merge 254" by 09:00 tomorrow', words],
    ['reply "full pace" or "ceiling 60" with any number', words],
    ['choose option 1, 2 or 3 and make it yourself or tell me to', words],
  ])('gives "%s" the buttons that fit, and "Done" the word that was asked for', (ask, buttons, says) => {
    const open = { defaultAction: '', hasDefault: false, reversible: false };
    const [bare] = buildRowModels(card([item(ask, open)]));
    expect(labels(bare)).toEqual(buttons);
    for (const more of [{ defaultAction: 'I ask again tomorrow' }, { defaultAction: 'I drop it at 22:00', reversible: false }]) {
      expect(labels(buildRowModels(card([item(ask, more)]))[0])).toEqual(['Approve default', ...(says ? ['Done'] : []), 'Something else', 'Not now']);
    }
    const press = { ...emptyDraft('msg_1'), rows: { '0': { choice: 'done' as const, text: '' } } };
    const { selections } = buildSelections([bare], press);
    if (!says) return expect(selections).toEqual([]);
    expect([previewReply([bare], selections), willResolve([bare], selections)]).toEqual([says, true]);
    // The line beside Send shows it before it goes.
    expect(sendsWords([bare], selections, { hasNote: false, files: 0, lane: null })).toBe(`Sends “${says}”`);
    const two = buildRowModels(card([item(ask, open), item('Which day for the photos?', open)]));
    const first = buildSelections(two, press).selections;
    expect([previewReply(two, first), remainingAfter(two, first)]).toEqual([says === 'I did it.' ? '1. Done.' : `1. ${says}`, 1]);
  });

  it.each(['auth_grant', 'outbound_draft'] as const)('gives a step of the person "Done" with the word that was asked for, on a card of the kind %s', (kind) => {
    const open = { defaultAction: '', hasDefault: false, reversible: false };
    const steps = buildRowModels(card([
      item('file the grant request, then reply "approved" here once it shows under Active access', open),
      item('save the bypass on the settings page and say "done".', open),
      item('send this to Robin by 18:30.', open),
      item('Sign in to the registry and send me the code it shows', open),
      item('Which of the two wordings do you want?', open),
    ], { kind }));
    expect(steps.map(labels)).toEqual([task, task, task, words, words]);
    const rows = Object.fromEntries([0, 1, 2].map((index) => [String(index), { choice: 'done' as const, text: '' }]));
    const { selections } = buildSelections(steps, { ...emptyDraft('msg_1'), rows });
    expect(previewReply(steps, selections)).toBe('1. Done: "approved"\n2. Done.\n3. Done.');
  });

  it('calls every choice by what it does on this question', () => {
    const [safe, irreversible, open] = buildRowModels(mixed);
    expect(labels(safe)).toEqual(['Approve default', 'Something else', 'Not now']);
    expect(labels(irreversible)).toEqual(['Approve default', 'Done', 'Something else', 'Not now']);
    // Nothing is proposed here, so there is nothing to do instead of it.
    expect(labels(open)).toEqual(['Answer', 'Not now']);
    // "Go ahead" is the yes to the question, so it does not read like the default beside it.
    expect(labels(buildRowModels(card([waits('Merge pull request 214?', 'use the defaults above')]))[0])).toEqual(['Approve default', 'Go ahead', 'Something else', 'Not now']);
    expect(labels(buildRowModels(card([waits('Which blue?', 'wait')]))[0])).toEqual(['Answer', 'Not now']);
  });

  it.each([
    [{}, 'yes', 'The default is: yes'],
    [{}, 'Option B, with the smaller plan', 'The default is: Option B, with the smaller plan'],
    [{}, '18:00', 'The default is: 18:00'],
    [{ reversible: false }, 'no', 'Once you approve: no'],
    [{ reversible: false }, 'yes, drop it and its backups at 22:00', 'Once you approve: yes, drop it and its backups at 22:00'],
    [{}, 'Note the size and go on', 'Agent will: Note the size and go on'],
    [{ sensitive: true }, 'Send the reply', 'Proposed step: Send the reply'],
  ])('says what the default is or what the agent will do: %s %s', (extra, defaultAction, line) => {
    const { lead, text } = proposalLine(buildRowModels(card([item('Which one?', { defaultAction, ...extra })]))[0]);
    expect(`${lead} ${text}`).toBe(line);
  });

  it('keeps the number the agent gave an item', () => {
    const rows = buildRowModels(card([item('A', { itemNumber: 4 }), item('B')]));
    expect(rows.map((r) => r.number)).toEqual([4, 2]);
  });

  it('stand in the order of the message, also those that only the plan found, which the card counts last', () => {
    const found = (ask: string, after: number) => item(ask, { after, mark: ask });
    const rows = buildRowModels(card([item('A'), item('B'), found('Below A', 0), found('Above A', -1), found('Below that', 0)]));
    expect(inOrder(rows).map(({ ask, index }) => [ask, index])).toEqual([['Above A', 3], ['A', 0], ['Below A', 2], ['Below that', 4], ['B', 1]]);
  });

  it('are named by their words in the reply where two have one number', () => {
    const rows = buildRowModels(card(['wall', 'door'].map((what) => item(`Which colour for the ${what}?`, { itemNumber: 2, sharesNumber: true }))));
    expect(rows.map(({ number }) => number)).toEqual([2, 2]);
    expect(previewReply(rows, [{ index: 0, choice: 'override', overrideText: 'red' }], { note: '2. blue' })).toBe('2, “Which colour for the wall?”: Answer: red\n\n2. blue');
  });
});

describe('answered items', () => {
  const answeredCard = card(mixed.items, {
    metadata: {
      answeredDecisions: {
        askMessageId: 'msg_1',
        items: { '0': { choice: 'default', text: 'Use three retries', answeredAt: '2026-12-19T05:00:00.000Z', itemHash: 'x', itemNumber: 1 } },
      },
    },
  });

  it('reads answers stored for the current ask and collapses those rows', () => {
    expect(readAnswered(answeredCard)[0]).toMatchObject({ choice: 'default', text: 'Use three retries' });
    const rows = buildRowModels(answeredCard);
    const draft = emptyDraft('msg_1');
    expect(pendingRows(rows, draft).map((r) => r.index)).toEqual([1, 2]);
    // Reopening an answered row puts it back in play
    expect(pendingRows(rows, { ...draft, reopened: [0] }).map((r) => r.index)).toEqual([0, 1, 2]);
  });

  it('ignores answers that were given to an older ask', () => {
    expect(readAnswered({ ...answeredCard, askMessageId: 'msg_2' })).toEqual({});
    expect(readAnswered(card(mixed.items, { metadata: { answeredDecisions: 'broken' } }))).toEqual({});
  });

  it('exposes per-item revision from revisions map or answeredAt and flags legacy drafts lacking baseAnsweredAt', () => {
    const t2 = '2026-12-20T04:00:00.000Z';
    const deferredCard = card(mixed.items, {
      metadata: {
        answeredDecisions: {
          askMessageId: 'msg_1',
          items: {},
          revisions: { '0': t2 },
        },
      },
    });
    expect(readRevisions(deferredCard)).toEqual({ 0: t2 });
    const rows = buildRowModels(deferredCard);
    expect(rows[0].answered).toBeNull();
    expect(rows[0].revision).toBe(t2);
    expect(rows[1].revision).toBeNull();

    // Legacy draft (no baseAnsweredAt) against a row with a live revision is stale and sends null
    const legacyDraft: DecisionDraft = {
      askMessageId: 'msg_1',
      rows: { '0': { choice: 'default', text: '' } },
      reopened: [0],
      note: '',
    };
    expect(isRowDraftStale(rows[0], legacyDraft.rows['0'], true)).toBe(true);
    expect(buildSelections(rows, legacyDraft).selections).toEqual([
      {
        index: 0,
        choice: 'default',
        expectedDefaultAction: 'Use three retries',
        expectedAsk: 'Pick the retry count',
        expectedContext: '',
        expectedPriorAnsweredAt: null,
      },
    ]);

    // Server [Re: ...] parity: |unansweredIndices ∪ selectedIndices| > 1
    const twoItemAnswered = card([item('A'), item('B')], {
      metadata: {
        answeredDecisions: {
          askMessageId: 'msg_1',
          items: { '0': { choice: 'default', text: 'Use three retries', answeredAt: t2 } },
        },
      },
    });
    const twoRows = buildRowModels(twoItemAnswered);
    expect(hasMultipleDecisionAsksInPlay(twoRows, [{ index: 0 }])).toBe(true);
    expect(hasMultipleDecisionAsksInPlay(twoRows, [{ index: 1 }])).toBe(false);
    expect(hasMultipleDecisionAsksInPlay(twoRows, [])).toBe(false);
  });
});

describe('safe defaults', () => {
  it('takes all defaults only when every pending row is reversible with a default', () => {
    const allSafe = buildRowModels(card([item('A'), item('B')]));
    expect(canTakeAllDefaults(allSafe, emptyDraft('msg_1'))).toBe(true);
    const rows = buildRowModels(mixed);
    expect(canTakeAllDefaults(rows, emptyDraft('msg_1'))).toBe(false);
    expect(safeDefaultRows(rows, emptyDraft('msg_1')).map((r) => r.index)).toEqual([0]);
    expect(canTakeAllDefaults([], emptyDraft(null))).toBe(false);
  });

  it('selects safe rows without sending and without overwriting a choice already made', () => {
    const rows = buildRowModels(card([item('A'), item('B'), item('C', { reversible: false })]));
    const draft: DecisionDraft = { ...emptyDraft('msg_1'), rows: { '1': { choice: 'hold', text: '' } } };
    const next = selectSafeDefaults(rows, draft);
    expect(next.rows['0']).toEqual({
      choice: 'default',
      text: '',
      baseAnsweredAt: null,
      baseDefaultAction: 'Use three retries',
      baseAsk: 'A',
      baseContext: '',
    });
    expect(next.rows['1']).toEqual({ choice: 'hold', text: '' });
    expect(next.rows['2']).toBeUndefined();
  });
});

describe('selections sent to the server', () => {
  const rows = buildRowModels(mixed);

  it('carries the exact proposal on every default and approve', () => {
    const draft: DecisionDraft = {
      ...emptyDraft('msg_1'),
      rows: {
        '0': { choice: 'default', text: '' },
        '1': { choice: 'approve', text: '' },
        '2': { choice: 'override', text: '  eu-west  ' },
      },
    };
    const built = buildSelections(rows, draft);
    expect(built.problems).toEqual([]);
    expect(built.selections).toEqual([
      {
        index: 0,
        choice: 'default',
        expectedDefaultAction: 'Use three retries',
        expectedAsk: 'Pick the retry count',
        expectedContext: '',
        expectedPriorAnsweredAt: null,
      },
      {
        index: 1,
        choice: 'approve',
        expectedDefaultAction: 'Drop it tonight',
        expectedAsk: 'Drop the old table',
        expectedContext: '',
        expectedPriorAnsweredAt: null,
      },
      {
        index: 2,
        choice: 'override',
        overrideText: 'eu-west',
        expectedAsk: 'Which region should it run in',
        expectedContext: '',
        expectedPriorAnsweredAt: null,
      },
    ]);
    expect(willResolve(rows, built.selections)).toBe(true);
    expect(remainingAfter(rows, built.selections)).toBe(0);
  });

  it('holds back an override with no text and reports which item needs it', () => {
    const built = buildSelections(rows, { ...emptyDraft('msg_1'), rows: { '2': { choice: 'override', text: '   ' } } });
    expect(built.selections).toEqual([]);
    expect(built.problems).toEqual([{ index: 2, number: 3, message: 'Question 3 needs your answer' }]);
  });

  it('drops a stored choice the row does not offer', () => {
    const built = buildSelections(rows, {
      ...emptyDraft('msg_1'),
      rows: { '1': { choice: 'default', text: '' }, '2': { choice: 'done', text: '' } },
    });
    expect(built.selections).toEqual([]);
  });

  it('stages approval without a default and keeps it out of one-click actions', () => {
    const only = buildRowModels(card([item('Proceed?', { hasDefault: false, defaultAction: '' })]));
    const draft = emptyDraft('msg_1');
    expect(canTakeAllDefaults(only, draft)).toBe(false);
    expect(buildSelections(only, selectSafeDefaults(only, draft)).selections).toEqual([]);
    draft.rows['0'] = { choice: 'approve', text: '' };
    const { selections } = buildSelections(only, draft);
    expect(selections).toEqual([
      {
        index: 0,
        choice: 'approve',
        expectedDefaultAction: '',
        expectedAsk: 'Proceed?',
        expectedContext: '',
        expectedPriorAnsweredAt: null,
      },
    ]);
    expect(previewReply(only, selections)).toBe('Approved. Please proceed.');
    expect(willResolve(only, selections)).toBe(true);
  });

  it('keeps the card open while an item is on hold or still unanswered', () => {
    const held = buildSelections(rows, {
      ...emptyDraft('msg_1'),
      rows: { '0': { choice: 'default', text: '' }, '1': { choice: 'hold', text: '' } },
    }).selections;
    expect(willResolve(rows, held)).toBe(false);
    expect(remainingAfter(rows, held)).toBe(2);
    const partial = buildSelections(rows, { ...emptyDraft('msg_1'), rows: { '0': { choice: 'default', text: '' } } }).selections;
    expect(willResolve(rows, partial)).toBe(false);
    expect(remainingAfter(rows, partial)).toBe(2);
  });

  it('keeps an item open that the words typed on it move to another day, and shows its line as the agent gets it', () => {
    const tasks = buildRowModels(card([item('Call the bank'), item('Sign the lease')]));
    const typed = (text: string) => buildSelections(tasks, {
      ...emptyDraft('msg_1'), rows: { '0': { choice: 'done', text: '' }, '1': { choice: 'override', text } },
    }).selections;
    const moved = typed('Move to Tuesday next week');
    expect([previewReply(tasks, moved), willResolve(tasks, moved), remainingAfter(tasks, moved)]).toEqual(['1. Done.\n2. Move to Tuesday next week', false, 1]);
    const signed = typed('Signed on Tuesday');
    expect([previewReply(tasks, signed), willResolve(tasks, signed)]).toEqual(['1. Done.\n2. Answer: Signed on Tuesday', true]);
    // An answer in the first line stays one, whatever the second one moves.
    const both = typed('The blue one.\nMove the standup to Friday.');
    expect([previewReply(tasks, both), willResolve(tasks, both)]).toEqual(['1. Done.\n2. Answer: The blue one.\nMove the standup to Friday.', true]);
  });
});

describe('reply preview', () => {
  it('shows an answer that was read in the message as the server sends it, and leaves an item open whose text is asked for', () => {
    const reading = {
      kind: 'ask', number: null, oneOfSeveral: false, about: '', quote: 'reply "amend rule 9" or "no rule 9 change"', open: false,
      answers: [{ label: 'Amend rule 9', says: 'amend rule 9', effect: 'here', confirm: false }], default: null, brings: [],
      missing: { what: 'text', to: null, says: 'Give me the exact text, ready to copy.' }, priority: 'normal',
    } satisfies NonNullable<NeedsOperatorItem['reading']>;
    const rows = buildRowModels(card([item('Shall rule 9 change?', { reading }), item('Send it?', { reading: { ...reading, number: 7 } })]));
    const answered = [{ index: 0, choice: 'offered' as const, offered: 0 }, { index: 1, choice: 'offered' as const, offered: 'missing' as const }];
    expect(previewReply(rows, answered)).toBe(
      "On “reply 'amend rule 9' or 'no rule 9 change'”: amend rule 9\n7. Give me the exact text, ready to copy."
    );
    const [one] = buildRowModels(card([item('Shall rule 9 change?', { reading: { ...reading, number: 2, oneOfSeveral: true } })]));
    expect(previewReply([one], answered.slice(0, 1))).toBe('2. amend rule 9');
    // The server takes no plain approval of such an item, so the page offers none.
    const [read] = buildRowModels(card([item('Merge it?', { defaultAction: 'I merge it.', hasDefault: true, reversible: true, reading })]));
    expect(choicesFor(read)).toEqual(['offered', 'offered', 'override', 'hold']);
    expect([willResolve(rows, answered), remainingAfter(rows, answered)]).toEqual([false, 1]);
  });

  it('matches the multi-item wording the server sends', () => {
    const rows = buildRowModels(mixed);
    const text = previewReply(
      rows,
      [
        { index: 2, choice: 'override', overrideText: 'eu-west' },
        { index: 0, choice: 'default', expectedDefaultAction: 'Use three retries' },
        { index: 1, choice: 'hold' },
      ],
      { note: 'Ship it after lunch.', lane: 'max', attachments: ['plan.png'] }
    );
    expect(text).toBe(
      [
        'max lane',
        '1. Default: Use three retries\n2. Not now. Do not act on this yet.\n3. Answer: eu-west',
        'Ship it after lunch.',
        'Attached files:\n- plan.png',
      ].join('\n\n')
    );
  });

  it('matches the single-item wording the server sends', () => {
    const [one] = [buildRowModels(card([item('Pick the retry count')]))];
    expect(previewReply(one, [{ index: 0, choice: 'default' }])).toBe('Go with your default: Use three retries');
    expect(previewReply(one, [{ index: 0, choice: 'override', overrideText: 'Five' }])).toBe('Five');
    expect(previewReply(one, [{ index: 0, choice: 'hold' }])).toBe('Not now. Do not act on this yet.');
    const grant = buildRowModels(card([item('Sign in')], { kind: 'auth_grant' }));
    expect(previewReply(grant, [{ index: 0, choice: 'done' }])).toBe('I did it.');
    const steps = buildRowModels(card([item('Sign in'), item('Scan the code')], { kind: 'auth_grant' }));
    expect(previewReply(steps, [{ index: 0, choice: 'done' }])).toBe('1. Done.');
    const approve = buildRowModels(card([item('Drop it', { reversible: false, defaultAction: 'Drop it tonight' })]));
    expect(previewReply(approve, [{ index: 0, choice: 'approve' }])).toBe('Approved: Drop it tonight');
  });

  it('names what a send carries', () => {
    expect(sendSummary(3, true, 0)).toBe('Send 3 answers + note');
    expect(sendSummary(1, false, 0)).toBe('Send 1 answer');
    expect(sendSummary(0, true, 2)).toBe('Send note + 2 files');
    expect(sendSummary(0, false, 1)).toBe('Send 1 file');
    expect(sendSummary(0, false, 0)).toBe('Send');
  });

  it('shows the very words of a single answer before they go out', () => {
    const rows = buildRowModels(mixed);
    const hold = { index: 1, choice: 'hold' as const };
    const own = { index: 2, choice: 'override' as const, overrideText: 'eu-west, for $1 answer' };
    const alone = { hasNote: false, files: 0, lane: null };
    expect(sendsWords(rows, [hold], alone)).toBe('Sends “2. Not now. Do not act on this yet.”');
    expect(sendsWords(rows, [{ ...hold, until: '2026-12-29' }], alone)).toBe('Sends “2. Not now, I come back to this on Tuesday 29 December. Do not act on this yet.”');
    expect(sendsWords(rows, [own], { ...alone, hasNote: true, files: 1 })).toBe('Sends “3. Answer: eu-west, for $1 answer” + note + 1 file');
    expect(sendsWords(rows, [hold, own], { ...alone, hasNote: true, lane: 'max' })).toBe('Sends 2 answers + note + max lane');
  });

  it('says what a send does to the card, or what is missing first', () => {
    const outcome = (rows: ReturnType<typeof buildRowModels>, choices: DecisionDraft['rows'], stale: number[] = [], note = '') => {
      const draft = { ...emptyDraft('msg_1'), rows: choices, note };
      return outcomeWords(rows, draft, buildSelections(rows, draft), stale.map((index) => rows[index]));
    };
    const chosen = (choice: 'default' | 'hold' | 'override', text = '') => ({ choice, text });
    const one = buildRowModels(card([item('Pick the retry count')]));
    const three = buildRowModels(card([item('A'), item('B'), item('C')]));
    expect(outcome(one, { 0: chosen('default') })).toBe('Closes the card');
    expect(outcome(one, { 0: chosen('hold') })).toBe('The card stays open');
    expect(outcome(one, { 0: chosen('override') })).toBe('Write your answer first');
    expect(outcome(three, { 0: chosen('default'), 1: chosen('override') })).toBe('Question 2 needs your answer');
    expect(outcome(three, { 0: chosen('default'), 1: chosen('default') })).toBe('1 question stays open');
    expect(outcome(three, { 0: chosen('hold') })).toBe('3 questions stay open');
    // Words beside the presses that move something. Only a reader can tell what, unless they move the only question there is.
    const mayStay = 'Closes the card, unless your words move something';
    expect(outcome(one, { 0: chosen('default') }, [], 'Move the standup to Friday too.')).toBe(mayStay);
    expect(outcome(one, { 0: chosen('default') }, [], 'Move it to Friday.')).toBe('The card stays open');
    expect(outcome(one, { 0: chosen('override', 'Five.\nMove the standup to Friday.') })).toBe(mayStay);
    const all = { 0: chosen('default'), 1: chosen('default'), 2: chosen('default') };
    expect(outcome(three, all, [], 'Move it to Friday.')).toBe(mayStay);
    expect(outcome(three, all, [], 'Thanks!')).toBe('Closes the card');
    expect(outcome(three, { 0: chosen('default'), 1: chosen('default') }, [], 'Move the standup to Friday.')).toBe('1 question stays open');
    const old = { ...chosen('default'), baseAnsweredAt: null, baseDefaultAction: 'Use two retries' };
    expect(outcome(one, { 0: old }, [0])).toBe('The default changed. Review it first.');
    expect(outcome(three, { 1: old }, [1])).toBe('The default of question 2 changed. Review it first.');
    expect(outcome(three, { 0: old, 1: old }, [0, 1])).toBe('2 defaults changed. Review them first.');
    const moved = { ...old, baseAnsweredAt: '2026-12-19T05:00:00.000Z' };
    expect(outcome(one, { 0: moved }, [0])).toBe('This question changed meanwhile. Review it first.');
    expect(outcome(three, { 1: moved }, [1])).toBe('Question 2 changed meanwhile. Review it first.');
    expect(outcome(three, { 0: old, 1: moved }, [0, 1])).toBe('2 questions changed meanwhile. Review them first.');
  });

  it('says on the line of an answered question what the person told the agent', () => {
    expect((['default', 'approve', 'done', 'hold', 'override'] as const).map((choice) => answerWords({ choice, text: '' })))
      .toEqual(['You approved the default', 'You approved', 'You did it', 'You said not now', 'You answered']);
    expect(answerWords({ choice: 'override', text: 'Five' })).toBe('You said: Five');
  });
});

describe('stored drafts', () => {
  it('restores a draft for the same ask, and keeps what was typed as the note, marked, for a newer ask', () => {
    const stored = JSON.stringify({
      askMessageId: 'msg_1',
      rows: { '0': { choice: 'override', text: 'Five' }, bad: { choice: 'default' }, '1': { choice: 'nonsense', text: 7 } },
      reopened: [0, -1, 'x'],
      note: 'half a thought',
    });
    expect(parseStoredDraft(stored, 'msg_1')).toEqual({
      askMessageId: 'msg_1',
      rows: { '0': { choice: 'override', text: 'Five' }, '1': { choice: null, text: '' } },
      reopened: [0],
      note: 'half a thought',
    });
    expect(parseStoredDraft(stored, 'msg_2')).toEqual({ ...emptyDraft('msg_2'), note: 'Five\nhalf a thought', askChanged: 'text' });
    expect(parseStoredDraft('{not json', 'msg_1')).toEqual(emptyDraft('msg_1'));
    expect(parseStoredDraft(null, null)).toEqual(emptyDraft(null));
  });

  it('restores the choices of a question only while it has the same words', () => {
    const draft: DecisionDraft = { ...emptyDraft('msg_1'), rows: { 0: { choice: 'override', text: 'Blue' } }, note: 'Thanks', question: 'words' };
    const stored = storedDraft(draft, [item('Pick a colour')]);
    expect(parseStoredDraft(stored, 'msg_1', 'words')).toEqual(draft);
    expect(parseStoredDraft(stored, 'msg_1', 'other words')).toEqual({ ...emptyDraft('msg_1'), note: 'Blue\nThanks', askChanged: 'text' });
    // A closed card has no words to compare, and an older draft names none.
    expect(parseStoredDraft(stored, 'msg_1')).toEqual(draft);
    const { question: _, ...older } = draft;
    expect(parseStoredDraft(storedDraft(older, []), 'msg_1', 'words')).toEqual(older);
  });

  it('keeps the mark that it may have reached the agent already, also for a choice alone', () => {
    const chosen: DecisionDraft = { ...emptyDraft('msg_1'), rows: { 0: { choice: 'default', text: '' } }, askChanged: 'again' };
    expect(parseStoredDraft(storedDraft(chosen, []), 'msg_1')).toEqual(chosen);
    // For a newer ask it is an earlier reply, and a choice is for the ask it was made for.
    expect(parseStoredDraft(storedDraft({ ...chosen, note: 'Thanks' }, []), 'msg_2')).toEqual({ ...emptyDraft('msg_2'), note: 'Thanks', askChanged: 'reply' });
    expect(parseStoredDraft(storedDraft(chosen, []), 'msg_2')).toEqual(emptyDraft('msg_2'));
  });

  describe('text typed for a question of an older ask', () => {
    const draftOf = (rows: DecisionDraft['rows'], note = ''): DecisionDraft => ({ ...emptyDraft('msg_1'), rows, note });
    const reopened = (draft: DecisionDraft, items: InboxCard['items']) => parseStoredDraft(storedDraft(draft, items), 'msg_2');

    it('moves to the note with the number its question had in the message', () => {
      // The second and third question of the message are left on the card.
      const items = [item('Pick a colour', { itemNumber: 2 }), item('Pick a font', { itemNumber: 3 })];
      expect(reopened(draftOf({ 0: { choice: 'override', text: 'Blue' }, 1: { choice: 'override', text: 'A plain one' } }, 'Thank you'), items))
        .toEqual({ ...emptyDraft('msg_2'), note: '2. Blue\n3. A plain one\nThank you', askChanged: 'text' });
    });

    it('counts from one when the message numbered nothing, and needs no number for the only question', () => {
      const typed = draftOf({ 1: { choice: 'override', text: 'A plain one' } });
      expect(reopened(typed, [item('Pick a colour'), item('Pick a font')]).note).toBe('2. A plain one');
      expect(reopened(draftOf({ 0: { choice: 'override', text: 'Blue' } }), [item('Pick a colour')]).note).toBe('Blue');
    });

    it('stays when no choice was made yet, and goes when another choice took its place', () => {
      const items = [item('Pick a colour'), item('Pick a font')];
      expect(reopened(draftOf({ 0: { choice: null, text: 'Bl' }, 1: { choice: 'default', text: 'Not this one' } }), items).note).toBe('1. Bl');
      expect(reopened(draftOf({ 1: { choice: 'default', text: 'Not this one' } }), items)).toEqual(emptyDraft('msg_2'));
    });

    it('keeps the mark that an earlier reply may have arrived, through more than one newer ask', () => {
      const first = parseStoredDraft(storedDraft({ ...draftOf({ 0: { choice: 'override', text: 'Blue' } }, 'And hurry'), askChanged: 'reply' },
        [item('Pick a colour'), item('Pick a font')]), 'msg_2');
      expect(first).toEqual({ ...emptyDraft('msg_2'), note: '1. Blue\nAnd hurry', askChanged: 'reply' });
      expect(parseStoredDraft(storedDraft(first, [item('Something else')]), 'msg_3')).toEqual({ ...first, askMessageId: 'msg_3' });
    });

    it('is not lost to numbers that make no sense', () => {
      const stored = JSON.stringify({ ...draftOf({ 1: { choice: 'override', text: 'Five' } }), numbers: ['x', 'y'] });
      expect(parseStoredDraft(stored, 'msg_2').note).toBe('2. Five');
    });
  });

  it('knows an untouched draft from one worth keeping', () => {
    expect(isDraftEmpty(emptyDraft('msg_1'))).toBe(true);
    expect(isDraftEmpty({ ...emptyDraft('msg_1'), rows: { '0': { choice: null, text: '  ' } } })).toBe(true);
    expect(isDraftEmpty({ ...emptyDraft('msg_1'), rows: { '0': { choice: 'hold', text: '' } } })).toBe(false);
    expect(isDraftEmpty({ ...emptyDraft('msg_1'), note: 'typed, not sent' })).toBe(false);
  });

  it('persists baseDefaultAction, flags changed or legacy defaults as stale, and never adopts a newer proposal', () => {
    const stored = JSON.stringify({
      askMessageId: 'msg_1',
      rows: {
        '0': {
          choice: 'approve',
          text: '',
          baseAnsweredAt: null,
          baseDefaultAction: '',
          baseAsk: 'Approve prod cutover',
        },
        '1': {
          choice: 'default',
          text: '',
          baseAnsweredAt: null,
          baseDefaultAction: 'Use three retries',
          baseAsk: 'Pick retry count',
        },
      },
      reopened: [],
      note: '',
    });
    const parsed = parseStoredDraft(stored, 'msg_1');
    expect(parsed.rows['0']).toEqual({
      choice: 'approve',
      text: '',
      baseAnsweredAt: null,
      baseDefaultAction: '',
      baseAsk: 'Approve prod cutover',
    });
    expect(parsed.rows['1']).toEqual({
      choice: 'default',
      text: '',
      baseAnsweredAt: null,
      baseDefaultAction: 'Use three retries',
      baseAsk: 'Pick retry count',
    });

    // Unchanged proposals are NOT stale and keep Send enabled
    const originalRows = buildRowModels(
      card([
        item('Approve prod cutover', { hasDefault: false, defaultAction: '', reversible: false }),
        item('Pick retry count', { hasDefault: true, defaultAction: 'Use three retries', reversible: true }),
      ])
    );
    expect(isRowDraftStale(originalRows[0], parsed.rows['0'], false)).toBe(false);
    expect(isRowDraftStale(originalRows[1], parsed.rows['1'], false)).toBe(false);
    expect(buildSelections(originalRows, parsed).selections).toEqual([
      {
        index: 0,
        choice: 'approve',
        expectedDefaultAction: '',
        expectedAsk: 'Approve prod cutover',
        expectedContext: '',
        expectedPriorAnsweredAt: null,
      },
      {
        index: 1,
        choice: 'default',
        expectedDefaultAction: 'Use three retries',
        expectedAsk: 'Pick retry count',
        expectedContext: '',
        expectedPriorAnsweredAt: null,
      },
    ]);

    // Sync updates row 0 from no default -> "Deploy v2 to production" and row 1 to "Use five retries"
    const updatedCard = card([
      item('Approve prod cutover', { hasDefault: true, defaultAction: 'Deploy v2 to production', reversible: false }),
      item('Pick retry count', { hasDefault: true, defaultAction: 'Use five retries', reversible: true }),
    ]);
    const updatedRows = buildRowModels(updatedCard);
    expect(isRowDefaultStale(updatedRows[0], parsed.rows['0'])).toBe(true);
    expect(rowDraftStaleReason(updatedRows[0], parsed.rows['0'], false)).toBe('default_changed');
    expect(isRowDraftStale(updatedRows[0], parsed.rows['0'], false)).toBe(true);
    expect(rowDraftStaleReason(updatedRows[1], parsed.rows['1'], false)).toBe('default_changed');

    // buildSelections still emits the originally staged baseDefaultAction (never silently adopting new proposals)
    expect(buildSelections(updatedRows, parsed).selections).toEqual([
      {
        index: 0,
        choice: 'approve',
        expectedDefaultAction: '',
        expectedAsk: 'Approve prod cutover',
        expectedContext: '',
        expectedPriorAnsweredAt: null,
      },
      {
        index: 1,
        choice: 'default',
        expectedDefaultAction: 'Use three retries',
        expectedAsk: 'Pick retry count',
        expectedContext: '',
        expectedPriorAnsweredAt: null,
      },
    ]);

    // Legacy stored draft lacking baseDefaultAction (with matching baseAsk) is conservatively stale when row.hasDefault is true
    const legacyApprove = { choice: 'approve' as const, text: '', baseAnsweredAt: null, baseAsk: 'Approve prod cutover' };
    expect(isRowDraftStale(updatedRows[0], legacyApprove, false)).toBe(true);
    expect(rowDraftStaleReason(updatedRows[0], legacyApprove, false)).toBe('default_changed');
    expect(isRowDraftStale(originalRows[0], legacyApprove, false)).toBe(false);
    // Legacy stored draft lacking baseAsk altogether is conservatively stale ('ask_changed') even when defaults match
    const legacyNoAsk = { choice: 'approve' as const, text: '', baseAnsweredAt: null };
    expect(isRowDraftStale(originalRows[0], legacyNoAsk, false)).toBe(true);
    expect(rowDraftStaleReason(originalRows[0], legacyNoAsk, false)).toBe('ask_changed');

    // Review latest clears the stale choice so the operator consciously re-selects against the new proposal
    const reviewed = applyReviewLatestToDraft(updatedRows[0], parsed);
    expect(reviewed.rows['0']).toBeUndefined();
    expect(reviewed.rows['1']).toEqual(parsed.rows['1']);
    expect(isRowDraftStale(updatedRows[0], reviewed.rows['0'], false)).toBe(false);

    // 409 reconciliation drops the changed-default approval while keeping untouched defaults with baseDefaultAction
    const reconciled = reconcileDecisionDraftAfterConflict({
      currentDraft: emptyDraft('msg_1'),
      previousDraft: parsed,
      submittedDecisions: buildSelections(updatedRows, parsed).selections,
      refreshedCard: {
        ...updatedCard,
        status: 'open',
        items: [
          updatedCard.items[0],
          item('Pick retry count', { hasDefault: true, defaultAction: 'Use three retries', reversible: true }),
        ],
      },
    });
    expect(reconciled.rows['0']).toBeUndefined();
    expect(reconciled.rows['1']).toEqual({
      choice: 'default',
      text: '',
      baseAnsweredAt: null,
      baseDefaultAction: 'Use three retries',
      baseAsk: 'Pick retry count',
      baseContext: '',
    });
  });
});

describe('a question that the plan read', () => {
  type Read = NonNullable<NeedsOperatorItem['reading']>;
  const ANSWERS = { effect: 'none', confirm: false } as const;
  const TEXT = { what: 'message', to: 'Nora', via: 'WhatsApp', text: 'We take the matt one.', messageId: 'msg_1', writtenAt: null } as const;
  const SENT = { label: 'Done', says: 'I sent the text to Nora.', sent: true, ...ANSWERS } as const;
  const read = (ask: string, reading: Partial<Read> = {}, extra: Partial<NeedsOperatorItem> = {}) => item(ask, {
    defaultAction: reading.default?.does ?? '',
    hasDefault: Boolean(reading.default),
    reading: { kind: 'ask', number: 1, oneOfSeveral: false, about: '', quote: ask, open: false, answers: [], default: null, brings: [], missing: null, priority: 'normal', ...reading },
    ...extra,
  });
  const rowsOf = (items: NeedsOperatorItem[], id = 'reading-1') =>
    buildRowModels(card(items, { askReading: { id, title: '', needsYou: true, by: 'Plan', at: '' } }));
  const names = (row: ReturnType<typeof buildRowModels>[number]) => row.presses.map(({ label }) => label);
  const EMAIL = { does: 'email, from tomorrow on', says: 'Go with your default: email, from tomorrow on', waits: false, ...ANSWERS };

  it('has the default first, then each answer of the message, and one button for two that say the same', () => {
    const [byWord, byPlan, apart, none] = rowsOf([
      read('Where do customers write their review?', { default: { ...EMAIL, does: 'email' }, answers: [{ label: 'Browser', says: 'browser', ...ANSWERS }, { label: 'Email', says: 'Email.', ...ANSWERS }] }),
      read('And the next ones?', { default: EMAIL, answers: [{ label: 'email', says: 'email', asDefault: true, ...ANSWERS }, { label: 'Browser', says: 'browser', ...ANSWERS }] }),
      // One of the two asks for a second press, so they are not the same.
      read('And in the shop?', { default: { ...EMAIL, does: 'email' }, answers: [{ label: 'email', says: 'email', effect: 'outside', confirm: true }] }),
      read('Which colour?', { open: true }),
    ]);
    expect([byWord, byPlan, apart, none].map(names)).toEqual([
      ['Approve default', 'Browser'], ['Approve default', 'Browser'], ['Approve default', 'Email'], [],
    ]);
    expect(proposalLine(byPlan)).toEqual({ lead: 'Default:', text: 'email, from tomorrow on' });
    expect(proposalLine(none)).toEqual({ lead: 'Nothing happens until you answer.', text: null });
    expect([byWord, none].map((row) => choiceLabel('override', row))).toEqual(['Something else', 'Answer']);
    expect(byWord.presses.map(answerKey)).toEqual(['offered:default', 'offered:0']);
  });

  it('waits for nothing on an offer, so there is nothing to put off', () => {
    const [offer] = rowsOf([read('Translate them as well?', { kind: 'offer', answers: [{ label: 'Yes', says: 'Yes.', ...ANSWERS }] })]);
    expect([choicesFor(offer), proposalLine(offer).lead]).toEqual([['offered', 'override'], 'An offer of the agent. Nothing waits for it.']);
  });

  it('leaves the answer "not now" to the button of that name, and keeps it on an offer, which has no such button', () => {
    const answers = [{ label: 'now', says: 'now', ...ANSWERS }, { label: 'not now', says: '"Not now."', ...ANSWERS }, { label: 'on Friday', says: 'not now, on Friday', ...ANSWERS }];
    const [asks, offers] = rowsOf([read('Shall I send the texts now?', { answers }), read('Translate them as well?', { kind: 'offer', answers })]);
    expect([asks, offers].map((row) => [names(row), choicesFor(row).includes('hold')])).toEqual([[['Now', 'On Friday'], true], [['Now', 'Not now', 'On Friday'], false]]);
    // The server goes by the place of an answer in the message.
    expect(asks.presses.map(answerKey)).toEqual(['offered:0', 'offered:2']);
  });

  it('asks once more where the plan or the rules say so, and for a yes that no plan has read', () => {
    const [outside, unsure, here] = rowsOf([
      read('Do the texts go live?', { answers: [{ label: 'Accept all', says: 'accept all', effect: 'outside', confirm: true }] }),
      read('Buy it?', { answers: [{ label: 'Yes', says: 'Yes.', effect: 'unsure', confirm: true }] }),
      read('Rename it?', { answers: [{ label: 'Yes', says: 'Yes.', effect: 'here', confirm: false }] }),
    ]);
    expect([outside, unsure, here].map(({ presses: [press] }) => [press.once, goesAtOnce(press)])).toEqual([['outside', false], ['unsure', false], [undefined, true]]);
    const [plain, wordy, safe] = buildRowModels(card([
      item('Shall I email the three clients about the delay?', { hasDefault: false, defaultAction: '' }),
      item('Deploy it?', { hasDefault: false, defaultAction: '', onceMore: true }),
      item('Pick the retry count'),
    ]));
    expect([plain, wordy, safe].map(({ presses: [press] }) => [press.once, press.unread, goesAtOnce(press)])).toEqual([
      [undefined, true, false], ['unsure', undefined, false], [undefined, undefined, true],
    ]);
  });

  it('is no step of the person because another question of its card names a sign-in', () => {
    const files = read('Shall the page get these files?', { default: { ...EMAIL, does: 'take them', says: 'Go with your default: take them' } }, { reversible: true });
    const letter = read('Shall the agent print the letter?', { number: 2 });
    const rows = (kind: InboxCard['kind']) => buildRowModels(card([files, letter], { kind, askReading: { id: 'reading-1', title: '', needsYou: true, by: 'Plan', at: '' } }));
    expect([rows('decision'), rows('auth_grant'), rows('outbound_draft')].map(([{ sensitive, proposal }]) => [sensitive, proposal])).toEqual([[false, 'will'], [false, 'will'], [true, 'needs_approval']]);
  });

  it('takes the word of the rules over a plan that calls an answer harmless, also for all defaults together', () => {
    const merge = { does: 'merge it', says: 'Go with your default: merge it', waits: false, effect: 'here', confirm: true } as const;
    const [known] = rowsOf([read('Merge the pull request that changes the production database?', {
      default: merge, answers: [{ label: 'Merge it', says: 'merge it', effect: 'here', confirm: true }, { label: 'No', says: 'No.', ...ANSWERS }],
    })]);
    expect(known.presses.map((press) => [press.label, press.once, goesAtOnce(press)])).toEqual([['Approve default', 'unsure', false], ['No', undefined, true]]);
    // Without a plan the default goes the same way, though it could be undone by its own words.
    const [unread] = buildRowModels(card([item('Shall I publish the page?', { defaultAction: 'Go ahead', onceMore: true })]));
    expect(unread.presses.map((press) => [press.label, press.once])).toEqual([['Approve default', 'unsure']]);
    expect([known, unread].map(({ safe }) => safe)).toEqual([false, false]);
    // A default that only waits is not what the rules mean.
    const [waits] = buildRowModels(card([item('Delete the old backups?', { hasDefault: false, defaultAction: '', defaultNote: 'wait', reversible: false, onceMore: true })]));
    expect([names(waits), waits.safe]).toEqual([['Approve'], false]);
  });

  it('sends the answer under the name of its reading, confirmed when the card asked once more, with the text as it was changed', () => {
    const rows = rowsOf([
      read('Do the texts go live?', { answers: [{ label: 'Accept all', says: 'accept all', effect: 'outside', confirm: true }] }),
      read('Send Nora the text', { kind: 'do', number: 2, answers: [SENT], brings: [TEXT] }),
    ]);
    const draft: DecisionDraft = { ...emptyDraft('msg_1'), rows: {
      0: { ...chosenAs(rows[0].presses[0]), text: '', baseAnsweredAt: null },
      1: { ...chosenAs(rows[1].presses[0]), text: '', changed: ' We take both. ', baseAnsweredAt: null },
    } };
    expect(buildSelections(rows, draft)).toEqual({ problems: [], selections: [
      { index: 0, choice: 'offered', offered: 0, reading: 'reading-1', confirmed: true, expectedAsk: 'Do the texts go live?', expectedContext: '', expectedQuote: 'Do the texts go live?', expectedPriorAnsweredAt: null },
      { index: 1, choice: 'offered', offered: 0, reading: 'reading-1', overrideText: 'We take both.', expectedAsk: 'Send Nora the text', expectedContext: '', expectedQuote: 'Send Nora the text', expectedPriorAnsweredAt: null },
    ] });
    expect(previewReply(rows, buildSelections(rows, draft).selections)).toContain('We take both.');
    draft.rows[1].changed = ' ';
    expect(buildSelections(rows, draft).problems).toEqual([{ index: 1, number: 2, message: 'Question 2 needs the text that you sent' }]);
  });

  it('keeps a chosen answer under another reading that has it too, and asks again when it says something else', () => {
    const answers = [{ label: 'Browser', says: 'browser', ...ANSWERS }];
    const [before] = rowsOf([read('Where?', { answers })]);
    const entry = { ...chosenAs(before.presses[0]), text: '', baseAsk: 'Where?', baseContext: '', baseAnsweredAt: null };
    const [same] = rowsOf([read('Where?', { answers })], 'reading-2');
    const [other] = rowsOf([read('Where?', { answers: [{ ...answers[0], says: 'the browser of the shop' }] })], 'reading-2');
    expect([same, other].map((row) => rowDraftStaleReason(row, entry, false))).toEqual([null, 'answers_changed']);
    expect(selectionFor(same, same.presses[0], { ...emptyDraft('msg_1'), rows: { 0: entry } }).reading).toBe('reading-2');
    const again = applyReviewLatestToDraft(other, { ...emptyDraft('msg_1'), rows: { 0: { ...entry, text: 'Or a letter' } } });
    expect(again.rows[0]).toMatchObject({ choice: null, text: 'Or a letter' });
  });

  it('loses no text that the person changed: with other answers sent, after a refusal, and in storage', () => {
    const items = [read('Rename it?', { answers: [{ label: 'Yes', says: 'Yes.', ...ANSWERS }] }), read('Send Nora the text', { number: 4, answers: [SENT], brings: [TEXT] })];
    const rows = rowsOf(items);
    const draft: DecisionDraft = { ...emptyDraft('msg_1'), note: 'thanks', rows: {
      0: { ...chosenAs(rows[0].presses[0]), text: '' }, 1: { ...chosenAs(rows[1].presses[0]), text: '', changed: 'We take both.' },
    } };
    const [yes, done] = [0, 1].map((index) => selectionFor(rows[index], rows[index].presses[0], draft));
    expect(withoutSent(draft, [yes], 'msg_1')).toEqual({ ...emptyDraft('msg_1'), rows: { 1: draft.rows[1] } });
    expect(isDraftEmpty(withoutSent(draft, [yes, done], 'msg_1'))).toBe(true);
    expect(parseStoredDraft(storedDraft(draft, items), 'msg_1').rows[1]).toMatchObject({ choice: 'offered', offered: 0, says: SENT.says, changed: 'We take both.' });

    const refused = (now: NeedsOperatorItem[], id: string) => reconcileDecisionDraftAfterConflict({
      currentDraft: emptyDraft('msg_1'), submittedDecisions: [selectionFor(rows[1], rows[1].presses[0], draft)],
      refreshedCard: { ...card(now, { askReading: { id, title: '', needsYou: true, by: 'Plan', at: '' } }), status: 'open' },
    });
    expect(refused(items, 'reading-1').rows[1]).toMatchObject({ choice: 'offered', offered: 0, changed: 'We take both.' });
    // Another reading: chosen anew, with the text still in its place, or in the reply box when that is gone.
    expect(refused(items, 'reading-2').rows[1]).toMatchObject({ choice: null, changed: 'We take both.' });
    expect(refused([items[0], read('Send Nora the text', { number: 4 })], 'reading-2')).toMatchObject({ rows: {}, note: '4. We take both.' });
    // The agent gave it no number, so it knows none.
    expect(refused([items[0], read('Send Nora the text', { number: null })], 'reading-2')).toMatchObject({ rows: {}, note: 'We take both.' });
    // Another answer went out than the one that has the text, and the question is another one by now.
    const [skip] = rowsOf([read('Send Nora the text', { number: 4, answers: [SENT, { label: 'Skip it', says: 'skip it', ...ANSWERS }], brings: [TEXT] })]);
    const instead: DecisionDraft = { ...emptyDraft('msg_1'), rows: { 0: { ...chosenAs(skip.presses[1]), text: '', changed: 'We take both.' } } };
    expect(reconcileDecisionDraftAfterConflict({
      currentDraft: emptyDraft('msg_1'), previousDraft: instead, submittedDecisions: [selectionFor(skip, skip.presses[1], instead)],
      refreshedCard: { ...card([read('Send Dana the text', { number: 4 })]), status: 'open' },
    })).toMatchObject({ rows: {}, note: 'We take both.' });
    const later = (now: NeedsOperatorItem[]) => parseStoredDraft(storedDraft({ ...draft, note: '' }, now), 'msg_2').note;
    expect([later(items), later([items[0], read('Send Nora the text', { number: null })])]).toEqual(['4. We take both.', 'We take both.']);
  });

  it('keeps a text that the person changed while its question stays open, also after "Not now", and "Done" then takes it along', () => {
    const items = [read('Rename it?', { answers: [{ label: 'Yes', says: 'Yes.', ...ANSWERS }] }), read('Send Nora the text', { answers: [SENT, { label: 'Skip it', says: 'skip it', ...ANSWERS }], brings: [TEXT] })];
    const rows = rowsOf(items);
    const draft: DecisionDraft = { ...emptyDraft('msg_1'), rows: {
      1: { choice: 'hold', until: '2026-12-29', text: '', changed: 'We take both.', baseAnsweredAt: null, baseAsk: 'Send Nora the text', baseContext: '' },
    } };
    const left = withoutSent(draft, [selectionFor(rows[1], { choice: 'hold', until: '2026-12-29' }, draft)], 'msg_1');
    expect(left.rows).toEqual({ 1: { choice: null, text: '', changed: 'We take both.', baseAnsweredAt: null, baseAsk: 'Send Nora the text', baseContext: '' } });
    // The question is over with any other answer, and so is its text.
    expect(isDraftEmpty(withoutSent(draft, [selectionFor(rows[1], rows[1].presses[1], draft)], 'msg_1'))).toBe(true);

    // While that answer is on its way the question folds like any other, and the text is no conflict with it.
    const asTheyGo = (one: object) => buildRowModels(card(items, { metadata: { answeredDecisions: { askMessageId: 'msg_1', items: { 1: one }, revisions: {}, held: {} } } }))[1];
    const going = asTheyGo({ choice: 'hold', text: '', answeredAt: '', onItsWay: true });
    expect([isPending(going, left), rowDraftStaleReason(going, left.rows[1], false)]).toEqual([false, null]);
    expect(rowDraftStaleReason(going, draft.rows[1], false)).toBe('revision');

    // The question has another time now, by the person's own press.
    const at = '2026-12-24T19:00:00.000Z';
    const [, held] = buildRowModels(card(items, { askReading: { id: 'reading-1', title: '', needsYou: true, by: 'Plan', at: '' },
      metadata: { answeredDecisions: { askMessageId: 'msg_1', items: {}, revisions: { 1: at }, held: { 1: at } } } }));
    expect([held.heldAt, rowDraftStaleReason(held, left.rows[1], false)]).toEqual([at, 'revision']);
    const now = withOpenTexts(left, [held]);
    expect(rowDraftStaleReason(held, now.rows[1], false)).toBeNull();
    expect(selectionFor(held, held.presses[0], now)).toMatchObject({ offered: 0, overrideText: 'We take both.', expectedPriorAnsweredAt: at });
    expect(withOpenTexts(now, [held])).toBe(now);
    // What is chosen, or answered in another window, has to be looked at.
    const chosen = { ...left, rows: { 1: { ...left.rows[1], ...chosenAs(held.presses[0]) } } };
    expect(withOpenTexts(chosen, [held])).toBe(chosen);
    const answered = { ...held, answered: { choice: 'override' as const, text: 'No.', answeredAt: at } };
    expect(withOpenTexts(left, [answered])).toBe(left);
  });

  it('says the time of the agent beside the own one, only where the two clocks differ', () => {
    const at = new Date(2026, 11, 24, 20, 30).toISOString();
    const said = (deadlinePkt: string) => agentsTime({ deadline: { deadlineAt: at, deadlinePkt } });
    expect(['18:30 Istanbul', 'today 18:30 in Istanbul', '6:30 pm New York time', '18:30 PKT', '18:30 Amsterdam', 'Friday 7pm'].map(said)).toEqual([
      '18:30 in Istanbul', '18:30 in Istanbul', '6:30 pm in New York', '18:30 PKT', '18:30 in Amsterdam', 'Friday 7pm',
    ]);
    // The last one is written by Dusk, where the rules cannot read the words of the agent.
    expect(['20:30 PKT', '8:30 pm', 'Friday', '24 Dec', '2026-12-24 18:30'].map(said)).toEqual([null, null, null, null, null]);
    // The words of the agent name the time that it had before somebody moved it.
    const moved = (day: string | null) => agentsTime({ deadline: { deadlineAt: at, deadlinePkt: '18:30 Istanbul', needed: { day: '2026-12-29', at: day, is: 'by', quote: '', messageId: null, saidBy: 'person' } } });
    expect([moved(at), moved(null), moved('2026-12-29T09:00:00.000Z')]).toEqual(['18:30 in Istanbul', null, null]);
  });

  it('spells an answer out when its button does not hold all of it', () => {
    const [row] = rowsOf([read('Which?', { answers: [{ label: 'Yes', says: 'Yes.', ...ANSWERS }, { label: 'The blue one', says: 'the blue one, with the old frame', ...ANSWERS }, SENT], brings: [TEXT] })]);
    expect(row.presses.map(saysMore)).toEqual([false, true, false]);
    // "Done" does so only where the agent asked for a word of its own.
    expect(['Done: "filed"', 'I did it.', '2. Done.'].map((says) => saysMore({ choice: 'done', label: 'Done', says }))).toEqual([true, false, false]);
  });

  it('keeps the day of a "Not now" that is not sent yet, in storage and after a refusal', () => {
    const items = [item('Rename it?'), item('Which blue?')];
    const until = localDateOffset(3);
    const put = (day: string | null): DecisionDraft => ({
      ...emptyDraft('msg_1'), rows: { 1: { ...chosenAs({ choice: 'hold', until: day }), text: '', baseAsk: 'Which blue?', baseContext: '', baseAnsweredAt: null } },
    });
    const kept = (draft: DecisionDraft) => parseStoredDraft(storedDraft(draft, items), 'msg_1');
    expect([kept(put(until)), kept(put(null))]).toEqual([put(until), put(null)]);
    expect(kept(put('next week')).rows[1]).toMatchObject({ choice: 'hold' });
    expect(kept(put('next week')).rows[1].until).toBeUndefined();

    const { selections } = buildSelections(buildRowModels(card(items)), put(until));
    expect(selections).toMatchObject([{ index: 1, choice: 'hold', until }]);
    const refused = reconcileDecisionDraftAfterConflict({ currentDraft: emptyDraft('msg_1'), submittedDecisions: selections, refreshedCard: { ...card(items), status: 'open' } });
    expect(refused.rows[1]).toMatchObject({ choice: 'hold', until });
  });

  it('keeps a typed answer or chosen default unstale when display links toggle while sourceHash matches, and marks stale when sourceHash changes', () => {
    const hash1 = 'raw-item-hash-1';
    const hash2 = 'raw-item-hash-2';
    const restoredItem = {
      ...item('Review [NW-2](https://linear.app/acme/issue/NW-2/align-footer)?', {
        defaultAction: 'Ship [NW-2](https://linear.app/acme/issue/NW-2/align-footer)',
      }),
      hasDefault: true,
      reversible: true,
      sourceHash: hash1,
    };
    const fallbackItem = {
      ...item('Review NW-2?', { defaultAction: 'Ship NW-2' }),
      hasDefault: true,
      reversible: true,
      sourceHash: hash1,
    };
    const [restoredRow] = buildRowModels(card([restoredItem]));
    const [fallbackRow] = buildRowModels(card([fallbackItem]));

    const typedEntry: RowDraft = {
      choice: 'override',
      text: 'Hold until Friday',
      baseAnsweredAt: null,
      baseAsk: restoredRow.ask,
      baseContext: '',
      baseSourceHash: hash1,
    };
    expect(rowDraftStaleReason(fallbackRow, typedEntry, false)).toBeNull();
    expect(isRowAskStale(fallbackRow, typedEntry, false)).toBe(false);

    const defaultEntry: RowDraft = {
      choice: 'default',
      text: '',
      baseAnsweredAt: null,
      baseAsk: restoredRow.ask,
      baseContext: '',
      baseDefaultAction: restoredRow.defaultAction,
      baseSourceHash: hash1,
    };
    expect(rowDraftStaleReason(fallbackRow, defaultEntry, false)).toBeNull();
    expect(isRowDefaultStale(fallbackRow, defaultEntry)).toBe(false);

    // Persisting and reloading keeps baseSourceHash intact.
    const stored = parseStoredDraft(storedDraft({ ...emptyDraft('msg_1'), rows: { 0: typedEntry } }, [restoredItem]), 'msg_1');
    expect(stored.rows['0']?.baseSourceHash).toBe(hash1);

    // A genuine item edit changes sourceHash and marks the draft stale.
    const [changedRow] = buildRowModels(card([{ ...fallbackItem, sourceHash: hash2 }]));
    expect(rowDraftStaleReason(changedRow, typedEntry, false)).toBe('ask_changed');
    expect(selectionFor(changedRow, 'override', { ...emptyDraft('msg_1'), rows: { 0: typedEntry } }).expectedItemHash).toBe(hash1);
  });
});
