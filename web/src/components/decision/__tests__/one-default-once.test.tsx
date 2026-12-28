import { act, type ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AskItem } from '@dusk/shared';
import { card as cardOf, installSessionStorage } from '@/components/composer/__tests__/card-harness';
import { byAttr, click, findAll, hasAttr, mount, press, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import type { DecisionSelection } from '@/lib/api';
import { clearAllScopedDrafts } from '@/lib/draft-store';
import type { InboxCard, NeedsOperatorItem } from '@/lib/types';
import { DecisionPanel, type DecisionPanelProps } from '../DecisionPanel';
import { DecisionRow } from '../DecisionRow';
import { DefaultLine } from '../DefaultLine';
import { useDecisionDraft, type DecisionDraftState } from '../useDecisionDraft';

const STAYS = 'Both dates stay as they are, and I review the page next.';
const none = { defaultAction: '', hasDefault: false };
/** A question as the rules file it, with the default that stands below the list. */
const ruled = (ask: string, itemNumber: number, more: Partial<NeedsOperatorItem> = {}): NeedsOperatorItem => ({
  ask, itemNumber, defaultAction: STAYS, hasDefault: true, reversible: true, deadlinePkt: null, ...more,
});
const says = (does: string, confirm = false): AskItem['default'] => ({ does, says: `Go with your default: ${does}`, waits: false, effect: confirm ? 'outside' : 'none', confirm, source: does });
/** A question as a plan read it. */
const read = (ask: string, itemNumber: number, byDefault: AskItem['default'], more: Partial<NeedsOperatorItem> = {}): NeedsOperatorItem => ruled(ask, itemNumber, {
  ...none, ...more, reading: { kind: 'ask', number: itemNumber, oneOfSeveral: false, about: '', quote: ask, open: true, answers: [], default: byDefault, brings: [], missing: null, priority: 'normal' },
});
type Line = ComponentProps<typeof DefaultLine>;
type Row = ComponentProps<typeof DecisionRow>;

/** The questions of a card as they live on the page, and what they send. */
async function questions(items: NeedsOperatorItem[], extra: Partial<DecisionPanelProps> = {}) {
  let state!: DecisionDraftState;
  const card: InboxCard = { ...cardOf('card-1', 'msg_1', items), metadata: {}, ...(items.some(({ reading }) => reading) && { askReading: { id: 'reading-1', title: 'Dates', needsYou: true, by: 'Plan', at: '' } }) };
  const sent = vi.fn(async (_: DecisionSelection[]): Promise<string | undefined> => undefined);
  const panel = await mount(() => {
    state = useDecisionDraft(card);
    return DecisionPanel({ state, cardId: card.id, disabled: false, hasNote: false, fileCount: 0, previewText: '', keysEnabled: false, onSend: vi.fn(), onSendSelections: sent, ...extra });
  });
  const lines = () => findAll(panel.view(), (el) => el.type === DefaultLine).map(({ props }) => props as unknown as Line);
  return {
    lines, sent, panel,
    rows: () => findAll(panel.view(), (el) => el.type === DecisionRow).map(({ props }) => props as unknown as Row),
    leads: () => lines().map(({ shared }) => shared.lead),
    take: () => act(async () => lines()[0].onTake()),
    /** The rows and the lines in the order in which the page, and so the Tab key, has them. */
    order: () => findAll(panel.view(), (el) => el.type === DecisionRow || el.type === DefaultLine).map(({ type, props }) => (type === DefaultLine ? 'line' : (props as unknown as Row).row.index)),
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
  it.each([[2, 'both'], [3, 'all 3'], [8, 'all 8']])('stands once for %i questions, before the first one, and one press chooses it for each', async (count, which) => {
    const { leads, order, rows, panel, take, sent, chosen } = await questions(Array.from({ length: count }, (_, at) => ruled(`Question ${at + 1}?`, at + 1)));
    expect([leads(), order(), hasAttr(panel.view(), 'data-approve-defaults')]).toEqual([[`Default for ${which}:`], ['line', ...Array(count).keys()], true]);
    for (const { row, isDefaultAbove } of rows()) expect([isDefaultAbove, row.presses]).toEqual([true, []]);
    await take();
    expect([sent.mock.calls, chosen()]).toEqual([[], rows().map((_, at) => [at, 'default'])]);
    await take();
    expect(chosen()).toEqual([]);
  });

  it('is not for the question that the plan names none for, which stays open', async () => {
    const items = [read('Which date for the poster?', 1, says(STAYS)), read('Which date for the flyer?', 1, says(STAYS), { sharesNumber: true }), read('Send Dana the questions.', 2, null)];
    const { leads, order, rows, take, chosen } = await questions(items);
    expect([leads(), order(), rows().map(({ isDefaultAbove }) => isDefaultAbove)]).toEqual([['Default for question 1:'], ['line', 0, 1, 2], [true, true, false]]);
    await take();
    expect(chosen()).toEqual([[0, 'offered'], [1, 'offered']]);
  });

  it('names its questions by their numbers, and by their first words where a number is not enough', async () => {
    const some = (numbers: number[]) => [ruled('The **blue** one?', numbers[0]), ruled('How many?', numbers[1], none), ruled('The matt one?', numbers[2])];
    expect((await questions(some([1, 2, 3]))).leads()).toEqual(['Default for questions 1 and 3:']);
    expect((await questions(some([1, 2, 2]))).leads()).toEqual(['Default for “The blue one?” and “The matt one?”:']);
  });

  it('is taken by the D key too, and leaves what is chosen for another question', async () => {
    const win = stubWindow({ sessionStorage: window.sessionStorage, localStorage: window.localStorage });
    const { state, chosen, rows, leads } = await questions([1, 2, 3].map((number) => ruled(`Question ${number}?`, number)), { keysEnabled: true });
    await change(() => state().setChoice(0, 'override'));
    await change(() => state().setText(0, 'Move it to 14 May'));
    expect(leads()).toEqual(['Default for questions 2 and 3:']);
    await change(() => rows()[1].onActivate());
    await press(win, 'keydown', { key: 'd' });
    expect([chosen(), state().draft.rows[0].text]).toEqual([[[0, 'override'], [1, 'default'], [2, 'default']], 'Move it to 14 May']);
  });

  it('leaves out one with words in a closed field and one that the reply box answers, as "Approve all defaults" does', async () => {
    const { take, state, chosen, panel } = await questions([...[1, 2, 3, 4].map((number) => ruled(`Question ${number}?`, number)), ruled('The card?', 5, { defaultAction: 'Keep the card blue.' })]);
    await change(() => state().setText(0, 'Hm'));
    await change(() => state().setNote('2. The green one'));
    await take();
    expect(chosen()).toEqual([[0, null], [2, 'default'], [3, 'default']]);
    await take();
    await click(byAttr(panel.view(), 'data-safe-defaults')!);
    expect(chosen()).toEqual([[0, null], [2, 'default'], [3, 'default'], [4, 'default']]);
  });

  it.each([
    ['a plan', [1, 2].map((number) => read(`Offer ${number}?`, number, says('I send both offers to the client.', true))), 'This reaches people outside.'],
    ['the rules', [1, 2].map((number) => ruled(`Offer ${number}?`, number, { defaultAction: 'I send both offers to the client.', reversible: false })), 'This may reach people outside, or cannot be taken back.'],
  ])('asks once more, once for all of them, where by %s it reaches somebody', async (_, items, why) => {
    const { take, sent, lines, rows } = await questions(items);
    const shown = async () => (await mount(() => <DefaultLine {...lines()[0]} />)).markup();
    expect(await shown()).not.toContain('data-once');
    await take();
    expect(sent).not.toHaveBeenCalled();
    expect((await shown()).split(why)).toHaveLength(2);
    for (const row of rows()) expect((await mount(() => <DecisionRow {...row} />)).markup()).not.toMatch(/data-once|I send both offers|Approve default/);
  });

  it('shows its words and no button while the plan still reads', async () => {
    const { lines } = await questions([ruled('The poster?', 1), ruled('The flyer?', 2)], { reads: true });
    const shown = (await mount(() => <DefaultLine {...lines()[0]} />)).markup();
    expect([shown.includes('Both dates stay'), shown.includes('Approve default')]).toEqual([true, false]);
  });
});

describe('a default stands with its question', () => {
  const delete_ = (what: string) => ({ defaultAction: `I delete ${what}.`, reversible: false });
  const needed = (saidBy: string) => ({ needed: { day: '2099-05-14', at: null, saidBy, quote: null, messageId: null } as unknown as NeedsOperatorItem['needed'] });
  const [poster, flyer] = [ruled('The poster?', 1), ruled('The flyer?', 2)];
  const { source: _, ...old } = says('I delete the report.')!;
  it.each<[string, NeedsOperatorItem[]]>([
    ['where another one differs by a mark', [ruled('One?', 1, delete_('`logs/.log`')), ruled('Two?', 2, delete_('`logs/*.log`'))]],
    ['where another one differs by a capital', [ruled('One?', 1, delete_('Dev')), ruled('Two?', 2, delete_('dev'))]],
    ['where another one links to another place', [1, 2].map((at) => ruled('Merge?', at, { defaultAction: `I merge [this one](https://example.com/pull/${at}).` }))],
    ['where a hidden link was left out', [1, 2].map((at) => ruled('Merge?', at, { sourceHash: `hash-${at}` }))],
    ['where the plan cut the same words out of others', [1, 2].map((at) => read('Which?', at, { ...says('I delete the report.')!, source: `${at}` }))],
    ['where an older reading does not say what it cut them from', [1, 2].map((at) => read('Which?', at, old))],
    ['where another one asks a second press', [poster, { ...flyer, reversible: false }]],
    ['where another one has another day', [poster, { ...flyer, ...needed('agent') }]],
    ['where the person moved both to another day', [{ ...poster, ...needed('person') }, { ...flyer, ...needed('person') }]],
    ['where no other question has it', [poster]],
    ['where the other question is from an earlier message', [poster, { ...flyer, askedBefore: { messageId: 'msg_0', at: null } }]],
  ])('%s', async (_, items) => {
    const { lines, rows } = await questions(items);
    expect([lines(), rows().every(({ row, isDefaultAbove }) => !isDefaultAbove && row.presses[0].label === 'Approve default')]).toEqual([[], true]);
  });
});
