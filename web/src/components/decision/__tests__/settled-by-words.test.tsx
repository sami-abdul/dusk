import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadingBadge } from '@/components/inbox/ReadingBadge';
import { FluidProvider } from '@/lib/fluid-provider';
import type { InboxCard, NeedsOperatorItem } from '@/lib/types';
import { DecisionPanel } from '../DecisionPanel';
import { DecisionRow, type DecisionRowProps } from '../DecisionRow';
import {
  buildRowModels, buildSelections, emptyDraft, pendingRows, reconcileDecisionDraftAfterConflict, remainingAfter,
  rowDraftStaleReason, willResolve, type DecisionDraft, type RowDraft,
} from '../logic';
import type { DecisionDraftState } from '../useDecisionDraft';

const AT = '2026-12-24T10:00:05.000Z';
const item = (ask: string): NeedsOperatorItem => ({ ask, defaultAction: 'Use the first one', hasDefault: true, reversible: true, deadlinePkt: null });
const settled = (by?: 'words') => ({ choice: 'override', text: 'accept on all', answeredAt: AT, by });
/** Three items, and the answers that stand under some of them by now. */
const card = (items: Record<number, object> = { 0: settled('words') }) => ({
  id: 'card-1', status: 'open', kind: 'decision', askMessageId: 'ask-1', items: ['Which provider?', 'Which day?', 'Which price?'].map(item),
  metadata: { answeredDecisions: { askMessageId: 'ask-1', items, revisions: Object.fromEntries(Object.keys(items).map((index) => [index, AT])) } },
}) as unknown as InboxCard;
/** A choice for the first item, made while nothing stood under it. */
const chosen = (row: Partial<RowDraft>): DecisionDraft => ({
  ...emptyDraft('ask-1'),
  rows: { 0: { choice: null, text: '', baseAnsweredAt: null, baseDefaultAction: 'Use the first one', baseAsk: 'Which provider?', baseContext: '', ...row } },
});

describe('an item that the words of the person settled', () => {
  const rows = buildRowModels(card());

  it('is answered like one that was pressed', () => {
    expect(rows[0].answered).toEqual({ choice: 'override', text: 'accept on all', answeredAt: AT, by: 'words' });
    expect(pendingRows(rows, emptyDraft('ask-1')).map(({ number }) => number)).toEqual([2, 3]);
  });

  it.each([
    ['a choice', { choice: 'default' as const }],
    ['words that are being written', { choice: 'override' as const, text: 'the second one' }],
  ])('stays open for %s, which counts more and goes out as it is', (_, row) => {
    const draft = chosen(row);
    expect(pendingRows(rows, draft).map(({ number }) => number)).toEqual([1, 2, 3]);
    expect(rowDraftStaleReason(rows[0], draft.rows[0], false)).toBeNull();
    const { selections } = buildSelections(rows, draft);
    expect(selections).toMatchObject([{ index: 0, choice: row.choice, expectedPriorAnsweredAt: AT }]);
    expect(remainingAfter(rows, selections)).toBe(2);
    expect(willResolve(rows, selections)).toBe(false);
  });

  it('is still in question when it was answered with a button in another window', () => {
    const pressed = buildRowModels(card({ 0: settled() }));
    expect(rowDraftStaleReason(pressed[0], chosen({ choice: 'default' }).rows[0], false)).toBe('revision');
  });

  it('keeps its choice when the message with it is refused', () => {
    const draft = chosen({ choice: 'override', text: 'the second one' });
    const after = (by?: 'words') => reconcileDecisionDraftAfterConflict({ currentDraft: emptyDraft('ask-1'), previousDraft: draft, refreshedCard: card({ 0: settled(by) }) });
    expect(after('words')).toMatchObject({ rows: { 0: { choice: 'override', text: 'the second one' } }, note: '' });
    // A button counts as much as the refused choice, so what was typed goes to the note.
    expect(after()).toMatchObject({ rows: {}, note: '1. the second one' });
  });
});

describe('what a person sees of it', () => {
  const row = (props: Partial<DecisionRowProps> = {}, model = buildRowModels(card())[0]) => renderToStaticMarkup(
    <FluidProvider>
      <DecisionRow row={model} draft={{ choice: null, text: '' }} pending={false} multi active={false} disabled={false}
        onChoice={vi.fn()} onText={vi.fn()} onReopen={vi.fn()} onKeepAnswer={vi.fn()} onActivate={vi.fn()} registerInput={vi.fn()} {...props} />
    </FluidProvider>
  );

  it('folds it, with their words under it', () => {
    const page = row();
    expect(page).toContain('data-state="answered"');
    expect(page).toMatch(/data-answer-words[^>]*>“accept on all”</);
    expect(page).toContain('Item 1 answered. You said: accept on all. Change the answer');
    expect(row({}, buildRowModels(card({ 0: settled() }))[0])).not.toContain('data-answer-words');
  });

  it('puts a tick in place of its number while somebody is at the panel, and changes nothing else', () => {
    const waits = row({ pending: true, waiting: true, settled: true });
    const open = row({ pending: true }, buildRowModels(card({}))[0]);
    const chip = /<span aria-hidden="true"[^>]*>.*?<\/span>(?=<div class="min-w-0)/;
    expect(waits.match(chip)?.[0]).toContain('lucide-check');
    expect(waits.replace(chip, '').replace(' data-settled="true"', '')).toBe(open.replace(chip, ''));
  });

  it('says what stands under an item that is open again', () => {
    const page = row({ pending: true, draft: { choice: 'default', text: '' } });
    expect(page).toContain('You settled this with “accept on all”. What you send here takes its place.');
    expect(page).toContain('Keep my answer');
    expect(page).not.toContain('Updated in another tab');
  });
});

describe('the head of the panel', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { innerHeight: 844, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), addEventListener() {}, removeEventListener() {} });
  });
  afterEach(() => vi.unstubAllGlobals());

  const panel = (reading: boolean, answered: InboxCard) => {
    const rows = buildRowModels(answered);
    const draft = emptyDraft('ask-1');
    const state = { rows, draft, pending: pendingRows(rows, draft), staleRows: [], selections: [], problems: [] } as unknown as DecisionDraftState;
    return renderToStaticMarkup(
      <FluidProvider>
        <DecisionPanel cardId="card-1" state={state} reading={reading} disabled={false} sending={false} hasNote={false} fileCount={0}
          previewText="" onSend={vi.fn()} onSendSelections={vi.fn()} keysEnabled={false} />
      </FluidProvider>
    );
  };

  it('says that the answer is being read where the count stands, and then counts what is left', () => {
    expect(panel(false, card({}))).toMatch(/data-decision-count[^>]*>.*?3 open/);
    const reading = panel(true, card({}));
    expect(reading).toMatch(/data-answer-reading[^>]*>.*?Reading your answer/);
    expect(reading).not.toContain('data-decision-count');
    expect(panel(false, card())).toMatch(/data-decision-count[^>]*>.*?2 open/);
  });

  it('is as wide in the list as the count it stands for', () => {
    const badge = renderToStaticMarkup(<FluidProvider><ReadingBadge count="5 decisions" /></FluidProvider>);
    expect(badge).toMatch(/class="invisible" aria-hidden="true">5 decisions</);
    expect(badge).toMatch(/class="absolute [^>]*>.*Reading<span class="sr-only"> your answer</);
  });
});
