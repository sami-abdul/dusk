import { act, type ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AskItem } from '@dusk/shared';
import { card as cardOf, installSessionStorage } from '@/components/composer/__tests__/card-harness';
import { findAll, hasAttr, mount, press, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import type { DecisionSelection } from '@/lib/api';
import { clearAllScopedDrafts } from '@/lib/draft-store';
import type { InboxCard, NeedsOperatorItem } from '@/lib/types';
import { DecisionPanel, type DecisionPanelProps } from '../DecisionPanel';
import { DecisionRow } from '../DecisionRow';
import { DefaultLine } from '../DefaultLine';
import { previewReply } from '../logic';
import { useDecisionDraft, type DecisionDraftState } from '../useDecisionDraft';

const STAYS = 'Both dates stay as they are, and I review the page next.';

/** A question as the rules file it, with its number and the default that stands below the list. */
const ruled = (ask: string, itemNumber: number, more: Partial<NeedsOperatorItem> = {}): NeedsOperatorItem => ({
  ask, itemNumber, defaultAction: STAYS, hasDefault: true, reversible: true, deadlinePkt: null, ...more,
});
const none = { defaultAction: '', hasDefault: false };
const says = (does: string, confirm = false): AskItem['default'] => ({ does, says: `Go with your default: ${does}`, waits: false, effect: confirm ? 'outside' : 'none', confirm });
/** A question as a plan read it. */
const read = (ask: string, itemNumber: number, byDefault: AskItem['default'], more: Partial<NeedsOperatorItem> = {}): NeedsOperatorItem => ({
  ...ruled(ask, itemNumber, { defaultAction: byDefault?.does ?? '', hasDefault: Boolean(byDefault) }),
  reading: {
    kind: 'ask', number: itemNumber, oneOfSeveral: false, about: '', quote: `quote of “${ask}”`, open: true, answers: [], default: byDefault, brings: [], missing: null, priority: 'normal',
  },
  ...more,
});
const asked = (items: NeedsOperatorItem[]): InboxCard => ({
  ...cardOf('card-1', 'msg_1', items), metadata: {},
  ...(items.some(({ reading }) => reading) && { askReading: { id: 'reading-1', title: 'Dates', needsYou: true, by: 'Plan', at: '' } }),
});

/** The questions of a card as they live on the page, and what they send. */
async function questions(items: NeedsOperatorItem[], extra: Partial<DecisionPanelProps> = {}) {
  let state!: DecisionDraftState;
  const card = asked(items);
  const sent = vi.fn(async (_: DecisionSelection[]): Promise<string | undefined> => undefined);
  const panel = await mount(() => {
    state = useDecisionDraft(card);
    return DecisionPanel({ state, cardId: card.id, disabled: false, hasNote: false, fileCount: 0, previewText: '', keysEnabled: false, onSend: vi.fn(), onSendSelections: sent, ...extra });
  });
  const lines = () => findAll(panel.view(), (el) => el.type === DefaultLine).map(({ props }) => props as unknown as ComponentProps<typeof DefaultLine>);
  const rows = () => findAll(panel.view(), (el) => el.type === DecisionRow).map(({ props }) => props as unknown as ComponentProps<typeof DecisionRow>);
  return {
    lines, rows, sent,
    leads: () => lines().map(({ shared }) => shared.lead),
    take: (at = 0) => act(async () => lines()[at].onTake()),
    /** The rows and the lines in the order in which the page, and so the Tab key, has them. */
    order: () => findAll(panel.view(), (el) => el.type === DecisionRow || el.type === DefaultLine).map((el) => (el.type === DefaultLine ? 'line' : (el.props as unknown as ComponentProps<typeof DecisionRow>).row.index)),
    all: () => ['data-approve-defaults', 'data-safe-defaults'].filter((name) => hasAttr(panel.view(), name)),
    chosen: () => Object.entries(state.draft.rows).map(([index, { choice }]) => [Number(index), choice]),
    state: () => state,
  };
}
const change = (to: () => void) => act(async () => to());

beforeEach(() => void installSessionStorage());
afterEach(async () => {
  await unmountAll();
  clearAllScopedDrafts();
  vi.unstubAllGlobals();
});

describe('a default that several questions share', () => {
  it.each([[2, 'both'], [3, 'all 3'], [8, 'all 8']])('stands once for %i questions, behind the last one, and sends at one press', async (count, which) => {
    const { leads, order, rows, all, take, sent, chosen } = await questions(Array.from({ length: count }, (_, at) => ruled(`Question ${at + 1}?`, at + 1)));
    expect([leads(), order().at(-1), order().filter((one) => one === 'line').length, all()]).toEqual([[`Default for ${which}:`], 'line', 1, []]);
    for (const { row, defaultIs } of rows()) expect([defaultIs, row.presses.map(({ label }) => label)]).toEqual(['below', []]);
    await take();
    expect(sent.mock.calls[0][0].map(({ index, choice, expectedDefaultAction }) => [index, choice, expectedDefaultAction])).toEqual(rows().map((_, at) => [at, 'default', STAYS]));
    expect(chosen()).toEqual([]);
  });

  it('is not for the question that the plan names none for, which keeps its own words and stays open', async () => {
    const items = [read('Which date for the poster?', 1, says(STAYS)), read('Which date for the flyer?', 1, says(STAYS), { sharesNumber: true }), read('Send Dana the questions.', 2, null)];
    const { leads, order, rows, take, sent, chosen, all } = await questions(items);
    expect([leads(), order(), all()]).toEqual([['Default for question 1:'], [0, 1, 'line', 2], []]);
    expect(rows().map(({ defaultIs }) => defaultIs)).toEqual(['below', 'below', undefined]);
    await take();
    expect([sent.mock.calls, chosen()]).toEqual([[], [[0, 'offered'], [1, 'offered']]]);
    await take();
    expect(chosen()).toEqual([]);
  });

  it('names its questions by their numbers, and by their first words where a number is not enough', async () => {
    const some = (numbers: number[]) => [ruled('The blue one?', numbers[0]), ruled('How many?', numbers[1], none), ruled('The matt one?', numbers[2])];
    expect((await questions(some([1, 2, 3]))).leads()).toEqual(['Default for questions 1 and 3:']);
    expect((await questions(some([1, 2, 2]))).leads()).toEqual(['Default for “The blue one?” and “The matt one?”:']);
  });

  it('is taken for the one that has no answer yet, and what is typed for the other stays', async () => {
    const { leads, take, state, sent } = await questions([ruled('The poster?', 1), ruled('The flyer?', 2)]);
    await change(() => state().setChoice(0, 'override'));
    await change(() => state().setText(0, 'Move it to 14 May'));
    expect(leads()).toEqual(['Default for question 2:']);
    await take();
    expect([sent.mock.calls, state().draft.rows[0], state().draft.rows[1].choice]).toMatchObject([[], { choice: 'override', text: 'Move it to 14 May' }, 'default']);
  });

  it('is taken by the D key for a question with another answer alone, and leaves what is chosen for the others', async () => {
    const win = stubWindow({ sessionStorage: window.sessionStorage, localStorage: window.localStorage });
    const { take, state, chosen, rows } = await questions([ruled('The poster?', 1), ruled('The flyer?', 2)], { keysEnabled: true });
    await change(() => state().setChoice(0, 'override'));
    await take();
    expect(chosen()).toEqual([[0, 'override'], [1, 'default']]);
    await change(() => rows()[0].onActivate());
    await press(win, 'keydown', { key: 'd' });
    expect(chosen()).toEqual([[0, 'default'], [1, 'default']]);
  });

  it('says "both" only where no question of an earlier message is in view beside them', async () => {
    const before = ruled('The card?', 3, { defaultAction: 'Keep the card blue.', askedBefore: { at: '2026-12-20T10:00:00.000Z' } as never });
    const { leads, state } = await questions([ruled('The poster?', 1), ruled('The flyer?', 2), before]);
    expect(leads()).toEqual(['Default for both:']);
    await change(() => state().setChoice(2, 'override'));
    expect(leads()).toEqual(['Default for questions 1 and 2:']);
  });

  it('leaves out one with words in a closed field, and one that the reply box answers', async () => {
    const { take, state, chosen, lines } = await questions([ruled('The poster?', 1), ruled('The flyer?', 2), ruled('The card?', 3)]);
    await change(() => state().setText(0, 'Hm'));
    await change(() => state().setNote('2. The green one'));
    await take();
    expect(chosen()).toEqual([[0, null], [2, 'default']]);
    await change(() => state().setNote('2. The green one\n3. The red one'));
    expect(lines()[0].shared.takes).toEqual([]);
  });

  it.each([
    ['a plan', [read('The poster offer?', 1, says('I send both offers to the client.', true)), read('The flyer offer?', 2, says('I send both offers to the client.', true))], 'This reaches people outside.'],
    ['the rules', ['The poster offer?', 'The flyer offer?'].map((ask, at) => ruled(ask, at + 1, { defaultAction: 'I send both offers to the client.', reversible: false })), 'This may reach people outside, or cannot be taken back.'],
  ])('asks once more, once for all of them, where by %s it reaches somebody', async (_, items, why) => {
    const { take, sent, lines, rows } = await questions(items);
    await take();
    expect(sent).not.toHaveBeenCalled();
    const [line] = lines();
    const shown = (await mount(() => <DefaultLine {...line} />)).markup();
    expect(shown.split(why)).toHaveLength(2);
    for (const row of rows()) expect((await mount(() => <DecisionRow {...row} />)).markup()).not.toMatch(/data-once|I send both offers|Approve default/);
  });

  it('still says why it asks once more where it is chosen for one of them only', async () => {
    const outside = { defaultAction: 'I send both offers to the client.', reversible: false };
    const { take, state, chosen, lines } = await questions([ruled('The poster offer?', 1, outside), ruled('The flyer offer?', 2, outside)]);
    await take();
    await change(() => state().setChoice(1, 'override'));
    await change(() => state().setChoice(1, 'override'));
    expect([chosen(), lines()[0].shared.picked]).toEqual([[[0, 'approve']], false]);
    const shown = (await mount(() => <DefaultLine {...lines()[0]} />)).markup();
    expect(shown).toContain('Chosen for question 1.');
    expect(shown).toContain('This may reach people outside, or cannot be taken back.');
  });

  it('asks once more only for what is chosen', async () => {
    const { take, state, lines } = await questions([ruled('The poster?', 1), ruled('The flyer?', 2, { reversible: false })]);
    await take();
    await change(() => state().setChoice(1, null));
    expect(lines()[0].shared.pickedFor).toBe('question 1');
    expect((await mount(() => <DefaultLine {...lines()[0]} />)).markup()).not.toContain('data-once');
  });

  it('only chooses while something stands in the reply box', async () => {
    const { take, sent, chosen, all } = await questions([ruled('The poster?', 1), ruled('The flyer?', 2)], { hasNote: true });
    expect(all()).toEqual([]);
    await take();
    expect([sent.mock.calls, chosen()]).toEqual([[], [[0, 'default'], [1, 'default']]]);
  });

  it('stands beside "Approve all defaults" where that takes more', async () => {
    const { leads, all } = await questions([ruled('The poster?', 1), ruled('The flyer?', 2), ruled('The card?', 3, { defaultAction: 'Keep the card blue.' })]);
    expect([leads(), all()]).toEqual([['Default for questions 1 and 2:'], ['data-approve-defaults']]);
  });

  it('leaves out a question that was moved to another day, which names the others', async () => {
    const needed = { day: '2099-05-14', at: null, saidBy: 'person', quote: null, messageId: null } as unknown as NeedsOperatorItem['needed'];
    const { leads, rows, take, chosen } = await questions([ruled('The poster?', 1), ruled('The flyer?', 2), ruled('The card?', 3, { needed })]);
    expect(leads()).toEqual(['Default for questions 1 and 2:']);
    expect([rows()[2].defaultIs, rows()[2].row.presses[0].label]).toEqual([{ sameAs: 'the same as for questions 1 and 2' }, 'Approve default']);
    await take();
    expect(chosen()).toEqual([[0, 'default'], [1, 'default']]);
  });

  it('shows its words and no button while the plan still reads', async () => {
    const { lines } = await questions([ruled('The poster?', 1), ruled('The flyer?', 2)], { reads: true });
    const shown = (await mount(() => <DefaultLine {...lines()[0]} />)).markup();
    expect([shown.includes('Both dates stay'), shown.includes('Approve default')]).toEqual([true, false]);
  });

  it('is previewed as it goes out: its words once, and a line for each further question', async () => {
    const { take, state } = await questions([ruled('The poster?', 1), ruled('The flyer?', 2)], { hasNote: true });
    await take();
    expect(previewReply(state().rows, state().selections)).toBe(`1. Take your proposal: ${STAYS}\n2. Take this proposal too.`);
  });
});

describe('defaults that no other question shares', () => {
  it.each([['logs/.log', 'logs/*.log'], ['blue_sky', 'bluesky'], ['Dev', 'dev']])('are any two that differ in a letter: %s and %s', async (one, other) => {
    const words = [one, other].map((name) => `I delete \`${name}\`.`);
    for (const items of [
      words.map((defaultAction, at) => ruled(`Question ${at + 1}?`, at + 1, { defaultAction, reversible: false })), words.map((does, at) => read(`Question ${at + 1}?`, at + 1, says(does, true))),
    ]) {
      const { lines, rows } = await questions(items);
      expect(lines()).toEqual([]);
      expect(rows().map(({ defaultIs, row }) => [defaultIs, row.presses.map(({ label }) => label)])).toEqual([[undefined, ['Approve default']], [undefined, ['Approve default']]]);
    }
  });

  it('are the same with other blanks or without the last full stop', async () => {
    expect((await questions([ruled('One?', 1, { defaultAction: 'I take  blue.' }), ruled('Two?', 2, { defaultAction: 'I take blue' })])).leads()).toEqual(['Default for both:']);
  });

  it('stand with their questions', async () => {
    const { lines, rows, all } = await questions([ruled('The poster?', 1), ruled('The flyer?', 2, { defaultAction: 'Print it on Monday.' })]);
    expect([lines(), rows().map(({ row, defaultIs }) => [defaultIs, row.presses[0].label]), all()]).toEqual([[], [[undefined, 'Approve default'], [undefined, 'Approve default']], ['data-approve-defaults']]);
  });

  it('stand with their questions also where the same words link to different places', async () => {
    const merge = (at: number) => ({ defaultAction: `I merge [this one](https://example.com/pull/${at}).` });
    expect((await questions([ruled('The poster?', 1, merge(1)), ruled('The flyer?', 2, merge(2))])).lines()).toEqual([]);
    expect((await questions([ruled('The poster?', 1, merge(1)), ruled('The flyer?', 2, merge(1))])).lines()).toHaveLength(1);
  });

  it('go back to the question once the other one is answered', async () => {
    const { lines, rows } = await questions([ruled('The poster?', 1)]);
    expect([lines(), rows()[0].row.defaultAction]).toEqual([[], STAYS]);
  });
});
