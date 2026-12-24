import { describe, expect, it } from 'vitest';
import type { InboxCard, NeedsOperatorItem } from '@/lib/types';
import {
  applyReviewLatestToDraft,
  buildRowModels,
  buildSelections,
  canTakeAllDefaults,
  choicesFor,
  CHOICE_LABELS,
  draftStorageKey,
  emptyDraft,
  hasMultipleDecisionAsksInPlay,
  isDraftEmpty,
  isRowDefaultStale,
  isRowDraftStale,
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
  selectSafeDefaults,
  sendSummary,
  storedDraft,
  willResolve,
  type DecisionDraft,
} from '../logic';

const item = (ask: string, extra: Partial<NeedsOperatorItem> = {}): NeedsOperatorItem => ({
  ask,
  defaultAction: 'Use three retries',
  hasDefault: true,
  reversible: true,
  deadlinePkt: null,
  ...extra,
});

type CardBits = Pick<InboxCard, 'kind' | 'askMessageId' | 'items' | 'metadata'>;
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
  it('offers only the choices the server accepts for each kind of item', () => {
    const [safe, irreversible, open] = buildRowModels(mixed);
    expect(safe.accept).toBe('default');
    expect(choicesFor(safe)).toEqual(['default', 'override', 'hold']);
    expect(proposalLine(safe)).toEqual({ lead: 'Agent will:', text: 'Use three retries' });

    expect(irreversible.accept).toBe('approve');
    expect(choicesFor(irreversible)).toEqual(['approve', 'override', 'hold']);
    expect(proposalLine(irreversible)).toEqual({ lead: 'Agent will, once you approve:', text: 'Drop it tonight' });

    expect(open.accept).toBeNull();
    expect(open.hasDefault).toBe(false);
    expect(choicesFor(open)).toEqual(['override', 'hold']);
    expect(choicesFor(open).map((choice) => CHOICE_LABELS[choice])).toEqual(['Override', 'Defer']);
    expect(CHOICE_LABELS.default).toBe('Approve default');
    expect(proposalLine(open)).toEqual({ lead: 'The agent waits for your answer.', text: null });
  });

  it.each([
    ['wait, because a sent message cannot be taken back', 'The agent waits for your answer: a sent message cannot be taken back.'],
    ['Wait. The domain cannot be returned.', 'The agent waits for your answer. The domain cannot be returned.'],
    ['wait until 18:00, then use the small plan', 'If you do not answer: wait until 18:00, then use the small plan'],
    ['wait', 'The agent waits for your answer.'],
    [undefined, 'The agent waits for your answer.'],
  ])('says why the agent waits: %s', (defaultNote, line) => {
    const [row] = buildRowModels(card([item('Merge pull request 214?', { defaultAction: '', hasDefault: false, defaultNote })]));
    const { lead, text } = proposalLine(row);
    expect([lead, text].filter(Boolean).join(' ')).toBe(line);
    expect(choicesFor(row)).toEqual(['approve', 'override', 'hold']);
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
  });

  it.each([
    'none', 'wait', 'wait for your choice', 'I will wait', 'I will wait for your answer',
    'no default proposed', 'no default', 'wait for operator', 'hold until you reply',
    'do not proceed', 'nothing', 'n/a', 'I’ll wait for you.',
  ])('excludes %s even on a cached reversible row and drops stale approvals', (defaultAction) => {
    const rows = buildRowModels(card([item('Who is on call?', { defaultAction })]));
    expect(rows[0]).toMatchObject({ hasDefault: false, reversible: false, defaultAction: '', accept: null });
    expect(choicesFor(rows[0])).toEqual(['override', 'hold']);
    expect(safeDefaultRows(rows, emptyDraft('msg_1'))).toEqual([]);
    for (const choice of ['default', 'approve'] as const) {
      expect(buildSelections(rows, { ...emptyDraft('msg_1'), rows: { '0': { choice, text: '' } } }).selections).toEqual([]);
    }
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
    'Approve prod-db-cutover', 'Merge org/repo#42', 'Deploy to staging',
    'May I run the rehearsal now?', 'Can I push the hotfix?', 'Should I enable the flag?', 'Shall I delete the old branch?',
  ])('preserves approval for %s without a default', (ask) => {
    const [row] = buildRowModels(card([item(ask, { defaultAction: 'Wait for your choice' })]));
    expect(choicesFor(row)).toEqual(['approve', 'override', 'hold']);
    expect(row.accept).toBe('approve');
  });

  it('never offers a one-click accept on a sensitive item, a draft card or a sign-in card', () => {
    const [sensitive] = buildRowModels(card([item('Send the draft to the client', { sensitive: true })]));
    expect(sensitive.accept).toBeNull();
    expect(choicesFor(sensitive)).toEqual(['approve', 'override', 'hold']);

    const [grant] = buildRowModels(card([item('Sign in to the registrar')], { kind: 'auth_grant' }));
    expect(grant.accept).toBeNull();
    expect(choicesFor(grant)).toEqual(['approve', 'override', 'hold', 'done']);
    const staged = buildSelections([grant], {
      ...emptyDraft('msg_1'), rows: { '0': { choice: 'approve', text: '' } },
    }).selections;
    expect(staged).toEqual([
      {
        index: 0,
        choice: 'approve',
        awaitOperator: true,
        expectedDefaultAction: '',
        expectedAsk: 'Sign in to the registrar',
        expectedContext: '',
        expectedPriorAnsweredAt: null,
      },
    ]);
    expect(previewReply([grant], staged)).toBe('I approve the plan. Wait for me to complete this step.');
    expect(willResolve([grant], staged)).toBe(false);
    expect(remainingAfter([grant], staged)).toBe(1);

    const [draft] = buildRowModels(card([item('Approve the reply')], { kind: 'outbound_draft' }));
    expect(draft.accept).toBeNull();
    expect(choicesFor(draft)).toEqual(['approve', 'override', 'hold']);
  });

  it('keeps the number the agent gave an item', () => {
    const rows = buildRowModels(card([item('A', { itemNumber: 4 }), item('B')]));
    expect(rows.map((r) => r.number)).toEqual([4, 2]);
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
    expect(built.problems).toEqual([{ index: 2, number: 3, message: 'Item 3 needs your answer' }]);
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
    expect([read.accept, read.proposal, choicesFor(read)]).toEqual([null, 'will', ['override', 'hold']]);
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
        '1. Default: Use three retries\n2. Defer for now. Do not act on this yet.\n3. Override: eu-west',
        'Ship it after lunch.',
        'Attached files:\n- plan.png',
      ].join('\n\n')
    );
  });

  it('matches the single-item wording the server sends', () => {
    const [one] = [buildRowModels(card([item('Pick the retry count')]))];
    expect(previewReply(one, [{ index: 0, choice: 'default' }])).toBe('Go with your default: Use three retries');
    expect(previewReply(one, [{ index: 0, choice: 'override', overrideText: 'Five' }])).toBe('Five');
    expect(previewReply(one, [{ index: 0, choice: 'hold' }])).toBe('Defer for now. Do not act on this yet.');
    const grant = buildRowModels(card([item('Sign in')], { kind: 'auth_grant' }));
    expect(previewReply(grant, [{ index: 0, choice: 'done' }])).toBe('Completed.');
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
      const stored = JSON.stringify({ ...draftOf({ 1: { choice: 'override', text: 'Five' } }), numbers: ['x', null] });
      expect(parseStoredDraft(stored, 'msg_2').note).toBe('2. Five');
    });
  });

  it('knows an untouched draft from one worth keeping', () => {
    expect(isDraftEmpty(emptyDraft('msg_1'))).toBe(true);
    expect(isDraftEmpty({ ...emptyDraft('msg_1'), rows: { '0': { choice: null, text: '  ' } } })).toBe(true);
    expect(isDraftEmpty({ ...emptyDraft('msg_1'), rows: { '0': { choice: 'hold', text: '' } } })).toBe(false);
    expect(isDraftEmpty({ ...emptyDraft('msg_1'), note: 'typed, not sent' })).toBe(false);
    expect(draftStorageKey('card_9')).toBe('ci.draft.card_9');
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
