import { describe, expect, it } from 'vitest';
import type { InboxCard, NeedsOperatorItem } from '@/lib/types';
import {
  buildRowModels,
  buildSelections,
  canTakeAllDefaults,
  choicesFor,
  draftStorageKey,
  emptyDraft,
  isDraftEmpty,
  parseStoredDraft,
  pendingRows,
  previewReply,
  proposalLead,
  readAnswered,
  remainingAfter,
  safeDefaultRows,
  selectSafeDefaults,
  sendSummary,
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
    expect(proposalLead(safe)).toBe('Agent will:');

    expect(irreversible.accept).toBe('approve');
    expect(choicesFor(irreversible)).toEqual(['approve', 'override', 'hold']);
    expect(proposalLead(irreversible)).toBe('Agent will, once you approve:');

    expect(open.accept).toBeNull();
    expect(open.hasDefault).toBe(false);
    expect(choicesFor(open)).toEqual(['override', 'hold']);
    expect(proposalLead(open)).toBe('No default. Agent waits.');
  });

  it('never offers a one-click accept on a sensitive item, a draft card or a sign-in card', () => {
    const [sensitive] = buildRowModels(card([item('Send the draft to the client', { sensitive: true })]));
    expect(sensitive.accept).toBeNull();
    expect(choicesFor(sensitive)).toEqual(['override', 'hold', 'done']);

    const [grant] = buildRowModels(card([item('Sign in to the registrar')], { kind: 'auth_grant' }));
    expect(grant.accept).toBeNull();
    expect(choicesFor(grant)).toEqual(['override', 'hold', 'done']);

    const [draft] = buildRowModels(card([item('Approve the reply')], { kind: 'outbound_draft' }));
    expect(draft.accept).toBeNull();
    expect(choicesFor(draft)).toEqual(['override', 'hold']);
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
    expect(next.rows['0']).toEqual({ choice: 'default', text: '' });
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
      { index: 0, choice: 'default', expectedDefaultAction: 'Use three retries' },
      { index: 1, choice: 'approve', expectedDefaultAction: 'Drop it tonight' },
      { index: 2, choice: 'override', overrideText: 'eu-west' },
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
      rows: { '1': { choice: 'default', text: '' }, '2': { choice: 'approve', text: '' } },
    });
    expect(built.selections).toEqual([]);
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
        '1. Default: Use three retries\n2. Hold. Do not act on this yet.\n3. Override: eu-west',
        'Ship it after lunch.',
        'Attached files:\n- plan.png',
      ].join('\n\n')
    );
  });

  it('matches the single-item wording the server sends', () => {
    const [one] = [buildRowModels(card([item('Pick the retry count')]))];
    expect(previewReply(one, [{ index: 0, choice: 'default' }])).toBe('Go with your default: Use three retries');
    expect(previewReply(one, [{ index: 0, choice: 'override', overrideText: 'Five' }])).toBe('Five');
    expect(previewReply(one, [{ index: 0, choice: 'hold' }])).toBe('Hold on this for now.');
    const grant = buildRowModels(card([item('Sign in')], { kind: 'auth_grant' }));
    expect(previewReply(grant, [{ index: 0, choice: 'done' }])).toBe('Done on my side.');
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
  it('restores a draft for the same ask and throws away one for an older ask', () => {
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
    expect(parseStoredDraft(stored, 'msg_2')).toEqual(emptyDraft('msg_2'));
    expect(parseStoredDraft('{not json', 'msg_1')).toEqual(emptyDraft('msg_1'));
    expect(parseStoredDraft(null, null)).toEqual(emptyDraft(null));
  });

  it('knows an untouched draft from one worth keeping', () => {
    expect(isDraftEmpty(emptyDraft('msg_1'))).toBe(true);
    expect(isDraftEmpty({ ...emptyDraft('msg_1'), rows: { '0': { choice: null, text: '  ' } } })).toBe(true);
    expect(isDraftEmpty({ ...emptyDraft('msg_1'), rows: { '0': { choice: 'hold', text: '' } } })).toBe(false);
    expect(isDraftEmpty({ ...emptyDraft('msg_1'), note: 'typed, not sent' })).toBe(false);
    expect(draftStorageKey('card_9')).toBe('ci.draft.card_9');
  });
});
