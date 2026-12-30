import { act, type ComponentProps, type ReactNode, type Ref } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AskItem } from '@dusk/shared';
import { card as cardOf, installSessionStorage } from '@/components/composer/__tests__/card-harness';
import { byAttr, click, findAll, hasAttr, mount, press as pressKey, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import type { DecisionSelection } from '@/lib/api';
import { clearAllScopedDrafts } from '@/lib/draft-store';
import type { InboxCard, NeedsOperatorItem } from '@/lib/types';
import { askWords } from '@/components/rich/text';
import { DecisionPanel } from '../DecisionPanel';
import { DecisionRow } from '../DecisionRow';
import { DefaultLine } from '../DefaultLine';
import { answerKey, buildRowModels, buildSelections, chosenAs, choiceLabel, emptyDraft, isRowDraftStale, parseStoredDraft, previewReply, proposalLine, reconcileDecisionDraftAfterConflict, type DecisionDraft } from '../logic';
import { useDecisionDraft, type DecisionDraftState } from '../useDecisionDraft';

/** The buttons of a question: first what the agent recommends, none for a default that only waits, and one for each word that it wants to hear. */

const PLAIN = { effect: 'none', confirm: false } as const;
const KEEP = 'Keep due today until you decide.';
const NEITHER = 'neither is built until you say so';
const FIX = 'Say "fix it" to have the repair built: the page loads twice as fast then.';
const GO = 'Say "go" to start the trial with the new shelf.';

/** As the server sends it, with the words that its rules found. */
const ruled = (ask: string, more: Partial<NeedsOperatorItem> = {}): NeedsOperatorItem => ({ ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null, ...more });
const PHOTOS = ruled('Approve the recommendation or override it.', { hasDefault: true, defaultAction: KEEP, reversible: true, words: [{ label: 'Yes', says: 'Yes, as you recommend.', confirm: true, recommended: true }] });
const REPAIR = ruled(FIX, { itemNumber: 1, hasDefault: true, defaultAction: NEITHER, reversible: true, words: [{ label: 'Fix it', says: 'fix it', confirm: false }] });
const TRIAL = ruled(GO, { itemNumber: 2, hasDefault: true, defaultAction: NEITHER, reversible: true, words: [{ label: 'Go', says: 'go', confirm: true }] });
/** As a plan read it. */
const read = (ask: string, reading: Partial<AskItem> = {}, more: Partial<NeedsOperatorItem> = {}): NeedsOperatorItem => ruled(ask, {
  reading: { kind: 'ask', number: null, oneOfSeveral: false, about: '', quote: ask, open: false, answers: [], default: null, brings: [], missing: null, priority: 'normal', ...reading }, ...more,
});
const byDefault = (does: string, waits: boolean, more: Partial<NonNullable<AskItem['default']>> = {}) => ({ does, says: `Go with your default: ${does}`, waits, source: does, ...PLAIN, ...more });
const asked = (...items: NeedsOperatorItem[]): InboxCard => ({
  ...cardOf('card-1', 'msg_1', items), metadata: {}, ...(items.some(({ reading }) => reading) && { askReading: { id: 'reading-1', title: 'The shop', needsYou: true, by: 'Plan', at: '' } }),
});
const labels = (card: InboxCard) => buildRowModels(card).map(({ presses }) => presses.map(({ label, recommended }) => (recommended ? `${label}, recommended` : label)));

async function questions(given: InboxCard, keysEnabled = false) {
  let state!: DecisionDraftState;
  let card = given;
  const sent = vi.fn(async (_: DecisionSelection[]): Promise<string | undefined> => undefined);
  const panel = await mount(() => {
    state = useDecisionDraft(card);
    return DecisionPanel({ state, cardId: card.id, disabled: false, hasNote: false, fileCount: 0, previewText: '', keysEnabled, onSend: vi.fn(), onSendSelections: sent });
  });
  type Drawn = { render: (props: ComponentProps<typeof DecisionRow>, ref: Ref<HTMLDivElement>) => ReactNode };
  const row = (index: number) => {
    const props = findAll(panel.view(), (el) => el.type === DecisionRow).map((el) => el.props as unknown as ComponentProps<typeof DecisionRow>).find((one) => one.row.index === index)!;
    return mount(() => (DecisionRow as unknown as Drawn).render(props, null));
  };
  const buttons = async (index: number) => findAll((await row(index)).view(), ({ props }) => 'data-choice-button' in props).map(({ props }) => props);
  return {
    panel, sent, row, buttons, state: () => state, selections: () => state.selections,
    press: async (index: number, name: string) => click(byAttr((await row(index)).view(), 'data-choice-button', name)),
    /** The same card with other words, such as those of a reading that came. */
    becomes: async (next: InboxCard) => { card = next; await act(async () => state.setNote('Hm')); await act(async () => state.setNote('')); },
  };
}

beforeEach(() => void installSessionStorage());
afterEach(async () => {
  await unmountAll();
  clearAllScopedDrafts();
  vi.unstubAllGlobals();
});

describe('what the agent recommends', () => {
  const READ = read('Shall the photos wait until tomorrow?', {
    answers: [{ label: 'Yes', says: 'Yes, as you recommend.', recommended: true, ...PLAIN }, { label: 'No', says: 'No.', ...PLAIN }], default: byDefault(KEEP, true),
  });

  it('is the first button, before a plan has read the message and after it, and its waiting default is none', () => {
    expect([labels(asked(PHOTOS)), labels(asked(READ))]).toEqual([[['Yes, recommended']], [['Yes, recommended', 'No']]]);
    for (const item of [PHOTOS, READ]) {
      const [row] = buildRowModels(asked(item));
      expect([proposalLine(row), choiceLabel('override', row)]).toEqual([{ lead: 'Until you answer:', text: KEEP }, 'Something else']);
    }
  });

  it('is the strong one and says so, and one press sends it in its own words', async () => {
    const { buttons, row, press, sent } = await questions(asked(READ));
    expect((await buttons(0)).map(({ variant }) => variant)).toEqual(['primary', 'tertiary', 'ghost']);
    expect((await row(0)).markup().match(/data-recommended/g)).toHaveLength(1);
    expect((await row(0)).markup()).not.toMatch(/Approve default|tells the agent/);
    await press(0, 'offered:0');
    expect(sent.mock.calls[0][0]).toMatchObject([{ choice: 'offered', offered: 0, reading: 'reading-1' }]);
  });

  it('does not look chosen among several questions until it is', async () => {
    const { buttons, press } = await questions(asked(READ, read('Which colour?', { answers: [{ label: 'blue', says: 'blue', ...PLAIN }] })));
    expect((await buttons(0)).map(({ variant, 'aria-pressed': on }) => [variant, on]).slice(0, 2)).toEqual([['secondary', false], ['tertiary', false]]);
    await press(0, 'offered:0');
    expect((await buttons(0)).map(({ variant, 'aria-pressed': on }) => [variant, on])[0]).toEqual(['primary', true]);
  });

  it('stands before a default that does something else, and is one button with a default that does just that', () => {
    const answers = [{ label: 'green', says: 'green', ...PLAIN }, { label: 'blue', says: 'blue', recommended: true as const, ...PLAIN }];
    expect(labels(asked(
      read('Blue or green?', { answers, default: byDefault('I take green at 18:00.', false) }),
      read('Blue or green?', { answers, default: byDefault('blue', false) }),
      read('Blue or green?', { answers: [answers[0]], default: byDefault('I take blue at 18:00.', false, { recommended: true }) }),
      ruled('Blue or green?', { hasDefault: true, reversible: true, defaultAction: 'use blue (recommended)' }),
      ruled('Say "blue" (strongly recommended) or "green".', { hasDefault: true, reversible: true, defaultAction: 'blue (strongly recommended)', words: [{ label: 'Blue', says: 'blue', confirm: true, recommended: true }, { label: 'Green', says: 'green', confirm: true }] }),
    ))).toEqual([['Blue, recommended', 'Approve default', 'Green'], ['Approve default, recommended', 'Green'], ['Approve default, recommended', 'Green'], ['Approve default, recommended'], ['Approve default, recommended', 'Green']]);
  });

  it('is one button with a default that is just that yes', () => {
    const answers = [{ label: 'Yes', says: 'Yes, as you recommend.', recommended: true as const, ...PLAIN }, { label: 'No', says: 'No.', ...PLAIN }];
    expect(labels(asked(read('Merge it?', { answers, default: byDefault('yes.', false) })))).toEqual([['Approve default, recommended', 'No']]);
  });

  it('wraps like every other offered answer while Something else stays on one line', async () => {
    const { buttons } = await questions(asked(READ));
    expect((await buttons(0)).map((props) => (props as { wraps?: boolean }).wraps)).toEqual([true, true, false]);
  });
});

describe('a default that only waits', () => {
  it('leaves the closing lines out of the message above, because the question says all of them', () => {
    const closing = `Needs operator: ${PHOTOS.ask}\nDefault: ${KEEP}`;
    // A plan's reading files no default for it.
    const read_ = read('Shall the photos wait until tomorrow?', { quote: PHOTOS.ask, wrote: PHOTOS.ask, default: byDefault(KEEP, true) });
    expect([PHOTOS, read_].map((item) => askWords(`Two have no photos.\n\nNEEDS YOU\n${closing}`, [item]))).toEqual(['Two have no photos.', 'Two have no photos.']);
  });

  it('stands once above the questions that share it, without a button, and the D key does not take it', async () => {
    const win = stubWindow({ sessionStorage: window.sessionStorage, localStorage: window.localStorage });
    const { panel, selections, row } = await questions(asked(REPAIR, TRIAL), true);
    const [line, ...more] = findAll(panel.view(), (el) => el.type === DefaultLine).map(({ props }) => props as unknown as ComponentProps<typeof DefaultLine>);
    expect([line.shared.lead, line.shared.takes, more]).toEqual(['Until you answer, for both:', [], []]);
    const box = await mount(() => DefaultLine(line));
    expect(box.markup()).toContain(NEITHER);
    expect([hasAttr(box.view(), 'data-approve-shared'), hasAttr(panel.view(), 'data-safe-defaults'), hasAttr(panel.view(), 'onAction')]).toEqual([false, false, false]);
    expect((await row(0)).markup()).not.toContain(NEITHER);
    await act(async () => findAll(panel.view(), (el) => el.type === DecisionRow).map(({ props }) => props as unknown as ComponentProps<typeof DecisionRow>)[0].onActivate());
    await pressKey(win, 'keydown', { key: 'd' });
    expect(previewReply(buildRowModels(asked(REPAIR, TRIAL)), selections())).toBe('1. Answer: fix it');
  });
});

describe('a word that the agent wants to hear', () => {
  it('is a button beside "Something else" and "Not now", and one press sends just that word', async () => {
    const { buttons, press, sent, row } = await questions(asked({ ...REPAIR, itemNumber: undefined }));
    expect((await buttons(0)).map((one) => one['data-choice-button'])).toEqual(['offered:0', 'override']);
    expect((await row(0)).markup()).toMatch(/Fix it[\s\S]*Something else[\s\S]*Until you answer|Until you answer[\s\S]*Fix it[\s\S]*Something else/);
    await press(0, 'offered:0');
    expect(sent.mock.calls[0][0]).toEqual([{ index: 0, choice: 'override', overrideText: 'fix it', quoted: true, expectedAsk: FIX, expectedContext: '', expectedPriorAnsweredAt: null }]);
  });

  it('asks once more where nobody knows what it sets off', async () => {
    const { press, sent, row, selections } = await questions(asked({ ...TRIAL, itemNumber: undefined }));
    await press(0, 'offered:0');
    expect(sent).not.toHaveBeenCalled();
    expect(hasAttr((await row(0)).view(), 'once', 'unsure')).toBe(true);
    expect(selections()).toMatchObject([{ choice: 'override', overrideText: 'go', quoted: true, confirmed: true }]);
  });

  const AFTER = (says: string, quote = FIX) => asked(
    read('Shall the agent build the repair?', { number: 1, quote, answers: [{ label: 'later', says: 'later', ...PLAIN }, { label: says, says, ...PLAIN }], default: byDefault(NEITHER, true) }),
    read('Shall the trial start?', { number: 2, quote: GO, answers: [{ label: 'go', says: 'go', effect: 'unsure', confirm: true }], default: byDefault(NEITHER, true) }),
  );

  it('stays chosen when the reading that comes then has the same word, and goes out as that', async () => {
    const { press, becomes, selections, row } = await questions(asked(REPAIR, TRIAL));
    await press(0, 'offered:0');
    await becomes(AFTER('fix it'));
    expect(hasAttr((await row(0)).view(), 'data-decision-row-conflict')).toBe(false);
    expect(selections()).toMatchObject([{ index: 0, choice: 'offered', offered: 1, reading: 'reading-1', expectedAsk: 'Shall the agent build the repair?' }]);
    expect(previewReply(buildRowModels(AFTER('fix it')), selections())).toBe('1. fix it');
  });

  it('says which words of the agent it is for, and at which place they stand, once a reading has it', async () => {
    const { press, becomes, selections } = await questions(asked(REPAIR, TRIAL));
    await press(0, 'offered:0');
    expect(selections()[0]).not.toHaveProperty('expectedQuote');
    const after = AFTER('fix it');
    await becomes({ ...after, items: after.items.map((one, index) => (index ? one : { ...one, reading: { ...one.reading!, place: 2 } })) });
    expect(selections()).toMatchObject([{ choice: 'offered', expectedQuote: FIX, expectedPlace: 2, reading: 'reading-1' }]);
    await becomes({ ...after, items: after.items.map((one, index) => (index ? one : { ...one, reading: { ...one.reading!, place: 0, apart: '1//1' } })) });
    expect(selections()).toMatchObject([{ choice: 'offered', expectedPlace: 0, expectedApart: '1//1' }]);
  });

  it('can then be changed for another answer to the question as it stands now', async () => {
    const { press, becomes, selections, row, buttons } = await questions(asked(REPAIR, TRIAL));
    await press(0, 'offered:0');
    await becomes(AFTER('fix it'));
    expect((await buttons(0)).find((one) => one['aria-pressed'])?.['data-choice-button']).toBe('offered:1');
    await press(0, 'offered:0');
    expect(hasAttr((await row(0)).view(), 'data-decision-row-conflict')).toBe(false);
    expect(selections()).toMatchObject([{ index: 0, choice: 'offered', offered: 0, expectedAsk: 'Shall the agent build the repair?' }]);
    // Once more on the chosen one lets go of it.
    await press(0, 'offered:0');
    expect(selections()).toEqual([]);
  });

  it('is no text of the person when the server refuses it', () => {
    const refreshedCard = asked(REPAIR, TRIAL);
    const rows = buildRowModels(refreshedCard);
    const submittedDecisions = buildSelections(rows, { ...emptyDraft('msg_1'), rows: { 0: { ...chosenAs(rows[0].presses[0]), text: '', baseAnsweredAt: null, baseAsk: FIX, baseContext: '' } } }).selections;
    const after = (card: InboxCard) => reconcileDecisionDraftAfterConflict({ currentDraft: emptyDraft('msg_1'), previousDraft: emptyDraft('msg_1'), submittedDecisions, refreshedCard: { ...card, status: 'open' } });
    expect([after(refreshedCard).note, after(refreshedCard).rows[0]]).toMatchObject(['', { choice: 'offered', quoted: true, says: 'fix it', text: '' }]);
    expect(after(AFTER('build it'))).toMatchObject({ note: '', rows: {} });
  });

  it('keeps its place in the browser, and only a word from before a reading outlives a new one', () => {
    const [before] = buildRowModels(asked(REPAIR, TRIAL));
    const draft: DecisionDraft = { ...emptyDraft('msg_1'), rows: { 0: { ...chosenAs(before.presses[0]), text: '', baseAnsweredAt: null, baseAsk: FIX, baseContext: '' } } };
    expect(parseStoredDraft(JSON.stringify(draft), 'msg_1').rows[0]).toEqual(draft.rows[0]);
    // The note below the question changed between two readings, so the person looks again.
    const [now] = buildRowModels(asked(read(FIX, { answers: [{ label: 'fix it', says: 'fix it', ...PLAIN }] }, { context: 'It takes all 40 pages.' })));
    expect(isRowDraftStale(now, { choice: 'offered', offered: 0, says: 'fix it', text: '', baseAnsweredAt: null, baseAsk: FIX, baseContext: 'It takes two pages.' }, false)).toBe(true);
  });

  it('is one button with the default that is the same, also where that is marked', () => {
    const words = [{ label: 'Blue', says: 'blue', confirm: false, recommended: true as const }, { label: 'Green', says: 'green', confirm: false }];
    expect(labels(asked(ruled('Say "blue" (recommended) or "green".', { hasDefault: true, reversible: true, defaultAction: 'blue (recommended)', words })))).toEqual([['Approve default, recommended', 'Green']]);
  });

  it('is asked again when the reading has another word, or is about other words of the agent', () => {
    const [before] = buildRowModels(asked(REPAIR, TRIAL));
    const draft: DecisionDraft = { ...emptyDraft('msg_1'), rows: { 0: { ...chosenAs(before.presses[0]), text: '', baseAnsweredAt: null, baseAsk: FIX, baseContext: '' } } };
    const stale = (card: InboxCard) => isRowDraftStale(buildRowModels(card)[0], draft.rows[0], false);
    expect([stale(asked(REPAIR, TRIAL)), stale(AFTER('fix it')), stale(AFTER('build it')), stale(AFTER('fix it', 'Say "fix it" to have the old pages deleted.'))]).toEqual([false, false, true, true]);
    expect(buildSelections(buildRowModels(AFTER('build it')), draft).selections).toEqual([]);
    expect(before.presses.map(answerKey)).toEqual(['offered:0']);
  });
});
