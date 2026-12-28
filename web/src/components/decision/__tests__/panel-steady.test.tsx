import { act, useState, type ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { card as cardOf, installSessionStorage } from '@/components/composer/__tests__/card-harness';
import { byAttr, findAll, hasAttr, mount, unmountAll } from '@/components/onboarding/__tests__/harness';
import { clearAllScopedDrafts } from '@/lib/draft-store';
import type { NeedsOperatorItem } from '@/lib/types';
import { DecisionPanel, type DecisionPanelProps } from '../DecisionPanel';
import { DecisionRow } from '../DecisionRow';
import { DefaultLine } from '../DefaultLine';
import type { RowModel } from '../logic';
import { useDecisionDraft } from '../useDecisionDraft';
import type { WaitingRows } from '../useWaitingRows';

/** Whether somebody is at the panel, so that what words settled still stands there. */
const hand = vi.hoisted(() => ({ isThere: false }));
vi.mock('../useWaitingRows', () => ({
  useWaitingRows: (_card: string, rows: RowModel[]): WaitingRows => ({
    settled: new Set(hand.isThere ? rows.filter(({ answered }) => answered?.by === 'words').map(({ index }) => index) : []),
    opened: new Map(), open: () => undefined, moves: new Set(), shown: (row) => row, kept: undefined, movesNow: () => () => undefined, isThere: () => hand.isThere,
  }),
}));

const AT = '2026-12-24T10:00:05.000Z';
const item = (ask: string): NeedsOperatorItem => ({ ask, defaultAction: `Use the first one for “${ask}”`, hasDefault: true, reversible: true, deadlinePkt: null });
const open = (ask: string): NeedsOperatorItem => ({ ...item(ask), defaultAction: '', hasDefault: false });
const settled = (whose?: 'agent') => ({ choice: 'override', text: 'the second one', answeredAt: AT, by: 'words', ...(whose && { whose }) });

/** The questions of one card, of which words settle some while it stands on the page. */
async function questions(items: NeedsOperatorItem[], props: Partial<DecisionPanelProps> = {}) {
  const after = (answers: Record<number, object>) => ({
    ...cardOf('card-1', 'msg_1', items),
    metadata: { answeredDecisions: { askMessageId: 'msg_1', items: answers, revisions: Object.fromEntries(Object.keys(answers).map((index) => [index, AT])) } },
  });
  let card = after({});
  let again!: (count: (before: number) => number) => void;
  const panel = await mount(() => {
    [, again] = useState(0);
    const state = useDecisionDraft(card);
    return DecisionPanel({
      cardId: card.id, state, disabled: false, hasNote: false, fileCount: 0, previewText: '', keysEnabled: false, onSend: vi.fn(), onSendSelections: vi.fn(), ...props,
    });
  });
  const rows = () => findAll(panel.view(), (el) => el.type === DecisionRow).map(({ props: one }) => one as unknown as ComponentProps<typeof DecisionRow>);
  const row = (index: number) => rows().find((one) => one.row.index === index)!;
  const look = () => act(async () => again((count) => count + 1));
  return {
    row, look,
    settle: (answers: Record<number, object>) => { card = after(answers); return look(); },
    allButton: () => byAttr(panel.view(), 'onAction') as unknown as { onAction: () => Promise<void>; disabled: boolean; errorLabel: string },
    shared: () => findAll(panel.view(), (el) => el.type === DefaultLine)[0]?.props as unknown as ComponentProps<typeof DefaultLine> | undefined,
    /** What the button for all defaults does, or null where there is none. */
    all: () => (hasAttr(panel.view(), 'data-approve-defaults') ? 'sends' : hasAttr(panel.view(), 'data-safe-defaults') ? 'chooses' : null),
  };
}

beforeEach(() => {
  installSessionStorage();
  hand.isThere = false;
});
afterEach(async () => {
  await unmountAll();
  clearAllScopedDrafts();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('while somebody is at the questions', () => {
  it('no press turns from choosing into sending, and none does once they have left', async () => {
    const { row, look, settle } = await questions([item('Which colour?'), item('Which finish?')]);
    expect(row(1).atOnce).toBe(false);
    hand.isThere = true;
    await settle({ 0: settled() });
    // It is the only one now, and a press that only chose a moment ago does not send.
    expect([row(0).waiting, row(1).atOnce]).toEqual([true, false]);
    hand.isThere = false;
    await look();
    expect([row(0).pending, row(1).atOnce]).toEqual([false, true]);
  });

  it('a press goes on choosing when a button answered the other question, here or elsewhere, until they have left', async () => {
    vi.useFakeTimers();
    const pressed = { choice: 'default', text: 'Use the first one', answeredAt: AT };
    const { row, look, settle } = await questions([item('Which colour?'), item('Which finish?')]);
    hand.isThere = true;
    await settle({ 0: pressed });
    expect([row(0).pending, row(1).atOnce]).toEqual([false, false]);
    await look();
    expect(row(1).atOnce).toBe(false);
    // Nobody has to press or move anything for that: the card looks again by itself.
    hand.isThere = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(row(1).atOnce).toBe(true);
  });

  it('a press on the only question sends all the same, also once its answer is opened again', async () => {
    const pressed = { choice: 'default', text: 'Use the first one', answeredAt: AT };
    hand.isThere = true;
    const { row, look, settle } = await questions([item('Which colour?')]);
    expect(row(0).atOnce).toBe(true);
    await settle({ 0: pressed });
    await act(async () => row(0).onReopen());
    await look();
    expect([row(0).pending, row(0).atOnce]).toEqual([true, true]);
  });

  it('the button for all defaults stays where it stands, and does what it did', async () => {
    const two = await questions([item('Which colour?'), item('Which finish?')]);
    expect(two.all()).toBe('sends');
    hand.isThere = true;
    await two.settle({ 0: settled() });
    expect(two.all()).toBe('sends');
    hand.isThere = false;
    await two.look();
    expect(two.all()).toBeNull();

    const three = await questions([open('How many seats?'), item('Which colour?'), item('Which finish?')]);
    expect(three.all()).toBe('chooses');
    hand.isThere = true;
    await three.settle({ 0: settled() });
    expect(three.all()).toBe('chooses');
    hand.isThere = false;
    await three.look();
    expect(three.all()).toBe('sends');

    // The same when a button answered the one without a default.
    const again = await questions([open('How many seats?'), item('Which colour?'), item('Which finish?')]);
    hand.isThere = true;
    await again.settle({ 0: { choice: 'override', text: '12', answeredAt: AT } });
    expect(again.all()).toBe('chooses');
    hand.isThere = false;
    await again.look();
    expect(again.all()).toBe('sends');
  });

  it('the button for all defaults takes no press that would take something else along, also after one that was not sent', async () => {
    const props = { hasNote: false, onSendSelections: vi.fn(async (): Promise<string | undefined> => 'Not sent') };
    const { settle, look, all, allButton } = await questions([item('Which colour?'), item('Which finish?'), item('Which day?')], props);
    hand.isThere = true;
    await settle({ 0: settled() });
    await act(async () => { await allButton().onAction().catch(() => undefined); });
    expect(allButton()).toMatchObject({ errorLabel: 'Not sent', disabled: false });
    props.hasNote = true;
    await look();
    expect([all(), allButton().disabled]).toEqual(['sends', true]);
    // Once it is out, the button says so, and nothing lies over its words.
    props.hasNote = false;
    props.onSendSelections.mockResolvedValue(undefined);
    await look();
    await act(async () => allButton().onAction());
    props.hasNote = true;
    await look();
    expect(allButton().disabled).toBe(false);
  });
});

describe('while somebody is at a default that questions share', () => {
  const same = (ask: string): NeedsOperatorItem => ({ ...item(ask), defaultAction: 'Use the first one' });

  it('stays in its place with its button, and takes no press that would send something else, also when words settled all but one of them', async () => {
    const onSendSelections = vi.fn();
    const two = await questions([same('Which colour?'), same('Which finish?')], { onSendSelections });
    expect(two.shared()).toMatchObject({ atOnce: true, disabled: false });
    hand.isThere = true;
    await two.settle({ 0: settled() });
    expect(two.shared()).toMatchObject({ atOnce: true, disabled: true, shared: { takes: [{ index: 1 }] } });
    expect(two.row(1).defaultIs).toBe('below');
    hand.isThere = false;
    await two.look();
    expect([two.shared(), two.row(1).defaultIs, two.row(1).atOnce]).toEqual([undefined, undefined, true]);
  });

  it('brings no other button for all defaults in its place', async () => {
    const three = await questions([same('Which colour?'), same('Which finish?'), open('How many seats?')]);
    hand.isThere = true;
    await three.settle({ 2: settled() });
    expect([three.all(), three.shared()?.atOnce]).toEqual([null, false]);
    hand.isThere = false;
    await three.look();
    expect([three.all(), three.shared()?.atOnce]).toEqual([null, true]);
  });
});

describe('the only question in the conversation, which has no head', () => {
  it.each([[undefined, 'Answered'], ['agent' as const, 'Settled']])('says beside its buttons what became of it, by %s words', async (whose, words) => {
    const { row, settle } = await questions([item('Which colour?')], { inTalk: true });
    expect(row(0).stands).toBeNull();
    hand.isThere = true;
    await settle({ 0: settled(whose) });
    expect([row(0).pending, row(0).stands]).toEqual([true, words]);
  });

  it('says that its answer is being read, which the head says elsewhere', async () => {
    expect((await questions([item('Which colour?')], { inTalk: true, reading: true })).row(0).stands).toBe('Reading your answer');
    await unmountAll();
    expect((await questions([item('Which colour?')], { reading: true })).row(0).stands).toBeNull();
  });
});
