import { act, useState, type ComponentProps, type ReactNode, type Ref } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AskItem } from '@dusk/shared';
import { card as cardOf, installSessionStorage } from '@/components/composer/__tests__/card-harness';
import { byAttr, byType, click, findAll, hasAttr, mount, unmountAll } from '@/components/onboarding/__tests__/harness';
import type { DecisionSelection } from '@/lib/api';
import { clearAllScopedDrafts } from '@/lib/draft-store';
import type { InboxCard, NeedsOperatorItem } from '@/lib/types';
import { DecisionPanel, type DecisionPanelProps } from '../DecisionPanel';
import { DecisionRow } from '../DecisionRow';
import { previewReply } from '../logic';
import { DayField, NotNowMenu } from '../NotNow';
import { useDecisionDraft, type DecisionDraftState } from '../useDecisionDraft';
import { useSteadyAsk } from '../useSteadyAsk';

const PLAIN = { effect: 'none', confirm: false } as const;
const EMAIL = { does: 'email, from tomorrow on', says: 'Go with your default: email, from tomorrow on', waits: false, ...PLAIN };
const TEXT = { what: 'message', to: 'Nora', via: 'WhatsApp', text: 'We take the matt one.', messageId: 'msg_1', writtenAt: null, commsId: 'comms-1' } as const;
const SENT = { label: 'Done', says: 'I sent the text to Nora.', sent: true, ...PLAIN } as const;

const read = (ask: string, reading: Partial<AskItem> = {}, extra: Partial<NeedsOperatorItem> = {}): NeedsOperatorItem => ({
  ask, defaultAction: reading.default?.does ?? '', hasDefault: Boolean(reading.default), reversible: true, deadlinePkt: null,
  reading: { kind: 'ask', number: null, oneOfSeveral: false, about: '', quote: `quote of “${ask}”`, open: false, answers: [], default: null, brings: [], missing: null, priority: 'normal', ...reading },
  ...extra,
});
const REVIEW = read('Where do customers write their review?', { default: EMAIL, answers: [{ label: 'Browser', says: 'browser', ...PLAIN }] });
const LIVE = read('Which texts go live?', { answers: [{ label: 'Accept all', says: 'accept A, B and C', effect: 'outside', confirm: true }] });
const SEND = read('Send Nora the text', { kind: 'do', answers: [SENT], brings: [TEXT] });

const asked = (items: NeedsOperatorItem[], extra: Partial<InboxCard> = {}): InboxCard => ({
  ...cardOf('card-1', 'msg_1', items), metadata: {},
  ...(items.some(({ reading }) => reading) && { askReading: { id: 'reading-1', title: 'The shop', needsYou: true, by: 'Plan', at: '' } }),
  ...extra,
});

/** The questions of a card as they live on the page, with everything they send. */
async function questions(card: InboxCard, extra: Partial<DecisionPanelProps> = {}) {
  let state!: DecisionDraftState;
  const onSend = vi.fn();
  const sent = vi.fn(async (_: DecisionSelection[]): Promise<string | undefined> => undefined);
  const props = { cardId: card.id, disabled: false, hasNote: false, fileCount: 0, previewText: '', keysEnabled: false, onSend, onSendSelections: sent };
  const panel = await mount(() => {
    state = useDecisionDraft(card);
    return DecisionPanel({ state, ...props, ...extra });
  });
  const rowProps = (index: number) => findAll(panel.view(), (el) => el.type === DecisionRow)
    .map(({ props: one }) => one as unknown as ComponentProps<typeof DecisionRow>).find(({ row }) => row.index === index)!;
  type Drawn = { render: (props: ComponentProps<typeof DecisionRow>, ref: Ref<HTMLDivElement>) => ReactNode };
  /** One row of them, to press in. */
  const row = (index: number) => mount(() => (DecisionRow as unknown as Drawn).render(rowProps(index), null));
  /** One that goes on while the panel changes, as on the page. `look` draws it again. */
  const lasting = async (index: number) => {
    let again!: (count: (before: number) => number) => void;
    const shown = await mount(() => {
      [, again] = useState(0);
      return (DecisionRow as unknown as Drawn).render(rowProps(index), null);
    });
    return { look: async () => { await act(async () => again((count) => count + 1)); return shown; } };
  };
  /** Presses a button of a row by its name. */
  const press = async (index: number, name: string) => click(byAttr((await row(index)).view(), 'data-choice-button', name));
  /** The menu of "Not now" on a row, or the field for a day of one's own. */
  const part = async <Of extends typeof NotNowMenu | typeof DayField>(index: number, of: Of) =>
    findAll((await row(index)).view(), (el) => el.type === of)[0]?.props as unknown as ComponentProps<Of>;
  const putOff = async (index: number, until: string | null = null) => { const { onPick } = await part(index, NotNowMenu); await act(async () => onPick(until)); };
  return { panel, row, lasting, press, part, putOff, rowProps, sent, onSend, state: () => state, selections: () => state.selections };
}

beforeEach(() => void installSessionStorage());
afterEach(async () => {
  await unmountAll();
  clearAllScopedDrafts();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the only question', () => {
  it('sends an answer at one press, under the name of its reading, and has no row that sends beside it', async () => {
    const { press, sent, panel, selections } = await questions(asked([REVIEW]));
    await press(0, 'offered:0');
    expect(sent.mock.calls).toEqual([[[{
      index: 0, choice: 'offered', offered: 0, reading: 'reading-1', expectedAsk: REVIEW.ask, expectedContext: '', expectedQuote: REVIEW.reading!.quote, expectedPriorAnsweredAt: null,
    }]]]);
    expect([selections(), hasAttr(panel.view(), 'data-decision-footer')]).toEqual([[], false]);
  });

  it('says where an answer stands that did not go out, and takes no other one while it is out', async () => {
    const { press, putOff, sent, row } = await questions(asked([REVIEW]));
    sent.mockResolvedValueOnce('Not sent');
    await press(0, 'offered:0');
    expect((await row(0)).markup()).toMatch(/data-answer-stands[^>]*>Not sent/);
    await putOff(0);
    expect(sent.mock.calls[1][0]).toMatchObject([{ choice: 'hold', until: null }]);
    const out = await row(0);
    expect(out.markup()).toMatch(/data-answer-stands[^>]*>Sent/);
    expect(byAttr(out.view(), 'data-choice-button', 'offered:0').disabled).toBe(true);
  });

  it('says so too when T3 refused the answer long after the press, until something else is chosen', async () => {
    const { row, state } = await questions(asked([REVIEW, LIVE]), { standing: new Map([[0, 'Not sent']]) });
    expect((await row(0)).markup()).toMatch(/role="status"[^>]*data-answer-stands[^>]*>Not sent/);
    expect((await row(1)).markup()).not.toContain('data-answer-stands');
    await act(async () => state().setChoice(0, 'offered', { choice: 'offered', offered: 0, label: 'Browser', says: 'browser' }));
    expect((await row(0)).markup()).not.toContain('data-answer-stands');
  });

  it('shows what an answer does that reaches people, and sends it only with the second press', async () => {
    const { press, sent, row, onSend, selections } = await questions(asked([LIVE]), { hasNote: true, fileCount: 2, lane: 'max' });
    await press(0, 'offered:0');
    expect(sent).not.toHaveBeenCalled();
    const strip = await row(0);
    const words = strip.markup();
    for (const one of ['This reaches people outside.', 'quote of “Which texts go live?”', '“accept A, B and C”', 'your note, 2 files, max lane']) expect(words).toContain(one);
    expect(selections()).toMatchObject([{ choice: 'offered', confirmed: true }]);
    const { second } = byAttr(strip.view(), 'once', 'outside') as unknown as { second: { canSend: boolean; onSend: () => void; onBack: () => void } };
    expect(second.canSend).toBe(true);
    second.onSend();
    expect(onSend).toHaveBeenCalledTimes(1);
    await act(async () => second.onBack());
    expect([selections(), hasAttr((await row(0)).view(), 'once')]).toEqual([[], false]);
  });

  it('asks again when Done after a sign-in lets the agent deploy, without a reading', async () => {
    const ask = 'Sign in. Then I deploy to production.';
    const item = { ask, sensitive: true, confirmDone: true, defaultAction: '', reversible: false, deadlinePkt: null };
    const { press, sent, row, selections, onSend } = await questions(asked([item], { kind: 'auth_grant' }));
    await press(0, 'done');
    expect(sent).not.toHaveBeenCalled();
    const shown = await row(0);
    expect(shown.markup()).toContain(ask);
    const strip = byAttr(shown.view(), 'once', 'unsure') as unknown as { says: string; second: { onSend: () => void } };
    expect(strip.says).toBe('I did it.');
    strip.second.onSend();
    expect(onSend).toHaveBeenCalledOnce();
    expect(selections()).toMatchObject([{ choice: 'done', confirmed: true }]);
  });

  it('opens that strip for a merge that goes live too, though the plan calls it harmless', async () => {
    const merge = { does: 'merge it', says: 'Go with your default: merge it', waits: false, effect: 'here', confirm: true } as const;
    const { press, sent, row, selections } = await questions(asked([read('Merge the pull request that changes the production database?', { default: merge })]));
    await press(0, 'offered:default');
    expect(sent).not.toHaveBeenCalled();
    expect((await row(0)).markup()).toContain('This may reach people outside, or cannot be taken back.');
    expect(selections()).toMatchObject([{ offered: 'default', confirmed: true }]);
  });

  it('says so beside Send while the list with that strip is folded', async () => {
    const { press, panel } = await questions(asked([LIVE]));
    await press(0, 'offered:0');
    expect(panel.markup()).not.toContain('data-decision-footer');
    await act(async () => (byAttr(panel.view(), 'data-decision-fold') as unknown as { onClick: () => void }).onClick());
    for (const one of ['data-decision-footer', 'This reaches people outside.', 'Sends “accept A, B and C”']) expect(panel.markup()).toContain(one);
  });

  it('only chooses a yes that no plan has read, and says beside Send what goes out', async () => {
    const plain = { ask: 'Shall I email the three clients about the delay?', defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null };
    const { press, sent, panel, row } = await questions(asked([plain]));
    await press(0, 'approve');
    expect(sent).not.toHaveBeenCalled();
    expect(panel.markup()).toContain('Sends “Approved. Please proceed.”');
    expect(hasAttr((await row(0)).view(), 'once')).toBe(false);
  });

  it('stands under the message on a phone without a head', async () => {
    const { panel } = await questions(asked([REVIEW]));
    expect(panel.markup()).toContain('<header');
    await unmountAll();
    const phone = await questions(asked([REVIEW]), { phone: true });
    expect(phone.panel.markup()).not.toContain('<header');
  });

  it('omits the redundant Answer button when there is one question, and keeps it when there are several', async () => {
    const plain = (ask: string) => ({ ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null });
    const single = await questions(asked([plain('Please send this message to Sam Patel: "Your invoice is ready."')]));
    expect(hasAttr((await single.row(0)).view(), 'data-choice-button', 'override')).toBe(false);
    await unmountAll();
    const multi = await questions(asked([plain('Which colour?'), plain('Which size?')]));
    expect(hasAttr((await multi.row(0)).view(), 'data-choice-button', 'override')).toBe(true);
    expect(hasAttr((await multi.row(1)).view(), 'data-choice-button', 'override')).toBe(true);
  });
});

describe('"Not now"', () => {
  /** The stock menu draws its rows only in a window, so they are read as they are given to it. */
  const menuOf = (props: ComponentProps<typeof NotNowMenu>) => {
    const drawn = NotNowMenu(props);
    const rows = findAll(drawn, (el) => 'data-not-now' in el.props).map(({ props: one }) => one as { label: string; hint?: string; checked?: boolean; 'data-not-now': string });
    return { rows: rows.map(({ label, 'data-not-now': day }) => [label, day]), chosen: rows.filter(({ checked }) => checked).map(({ label, hint }) => [label, hint]), drawn };
  };
  const at = (iso: string) => vi.useFakeTimers({ now: new Date(iso), toFake: ['Date'] });
  const ALWAYS = [['Pick a day', 'other'], ['Without a day', 'none']];

  it.each(['1. blue', 'On “Which colour?”: blue'])('shows both the day and the note for one question: %s', async (note) => {
    at('2026-12-25T09:00:00');
    const item = { ask: 'Which colour?', defaultAction: '', deadlinePkt: null, reversible: false };
    const { panel, state, selections, putOff } = await questions(asked([item]), { hasNote: true });
    await act(async () => state().setNote(note));
    await putOff(0, '2026-12-26');
    expect(panel.markup()).toContain('The card stays open');
    expect(previewReply(state().rows, selections(), { note: state().draft.note })).toBe(
      `Not now, I come back to this on Saturday 26 December. Do not act on this yet.\n\n${note}`
    );
  });

  it('asks until when, says before that what it does, and sends the day that was picked', async () => {
    at('2026-12-25T09:00:00');
    const { part, row, putOff, sent } = await questions(asked([REVIEW]));
    expect((await row(0)).markup()).toMatch(/<button[^>]*title="Asks until when\. It stays open here, and the agent is told not to act on it yet\."[^>]*data-choice-button="hold"|data-choice-button="hold"[^>]*title="Asks until when\./);
    const menu = menuOf(await part(0, NotNowMenu));
    expect(menu.rows).toEqual([['Tomorrow', '2026-12-26'], ['Monday', '2026-12-28'], ...ALWAYS]);
    expect(menu.chosen).toEqual([]);
    expect(JSON.stringify(findAll(menu.drawn, (el) => el.type === 'p').map(({ props }) => props.children))).toContain('It stays open here, and the agent is told not to act on it yet.');
    await putOff(0, '2026-12-28');
    expect(sent.mock.calls).toEqual([[[{ index: 0, choice: 'hold', until: '2026-12-28', expectedAsk: REVIEW.ask, expectedContext: '', expectedQuote: REVIEW.reading!.quote, expectedLabel: '', expectedPriorAnsweredAt: null }]]]);
  });

  it.each([['Sunday', '2026-12-27T09:00:00', [['Tomorrow', '2026-12-28']]], ['Monday', '2026-12-28T09:00:00', [['Tomorrow', '2026-12-29'], ['Monday', '2027-01-04']]]])(
    'names no day twice: on a %s', async (_day, now, near) => {
      at(now);
      const { part } = await questions(asked([REVIEW]));
      expect(menuOf(await part(0, NotNowMenu)).rows).toEqual([...near, ...ALWAYS]);
    });

  it('takes any other day in a field under the buttons, which sends nothing by itself', async () => {
    at('2026-12-25T09:00:00');
    const { part, sent } = await questions(asked([REVIEW]));
    const menu = await part(0, NotNowMenu);
    await act(async () => menu.onOpenChange(true));
    expect((await part(0, NotNowMenu)).open).toBe(true);
    // The menu is gone right after the press in it.
    await act(async () => { menu.onOtherDay(); menu.onOpenChange(false); });
    const field = await part(0, DayField);
    expect((await part(0, NotNowMenu)).open).toBe(false);
    const drawn = await mount(() => DayField(field));
    expect(byType(drawn.view(), 'input')).toMatchObject({ type: 'date', min: '2026-12-26', max: '2027-12-25', value: '' });
    const change = (value: string) => act(async () => (byType(drawn.view(), 'input').onChange as (event: object) => void)({ target: { value } }));
    for (const over of ['2026-12-25', '2027-12-26']) {
      await change(over);
      expect(byAttr(drawn.view(), 'data-other-day-pick')).toMatchObject({ disabled: true, children: 'Pick a day' });
    }
    await change('2027-01-12');
    expect(byAttr(drawn.view(), 'data-other-day-pick')).toMatchObject({ disabled: false, children: 'Not now, until Tue 12 Jan' });
    expect(sent).not.toHaveBeenCalled();
    await click(byAttr(drawn.view(), 'data-other-day-pick'));
    expect(sent.mock.calls[0][0]).toMatchObject([{ choice: 'hold', until: '2027-01-12' }]);
    expect(await part(0, DayField)).toBeUndefined();
  });

  it('stands on its button with the day beside other questions, until it is taken back, sent or over', async () => {
    at('2026-12-25T09:00:00');
    const { part, putOff, press, row, panel, sent, selections, state } = await questions(asked([REVIEW, SEND]), { hasNote: true });
    await putOff(1, '2026-12-29');
    expect((await row(1)).markup()).toMatch(/aria-pressed="true"[^>]*>[\s\S]*Not now · Tue 29 Dec/);
    expect(menuOf(await part(1, NotNowMenu)).chosen).toEqual([['Pick a day', 'Tue 29 Dec']]);
    expect(panel.markup()).toContain('Not now, I come back to this on Tuesday 29 December. Do not act on this yet.” + note');
    await putOff(1, '2026-12-28');
    expect(menuOf(await part(1, NotNowMenu)).chosen).toEqual([['Monday', 'Mon 28 Dec']]);
    // The same once more changes nothing.
    await putOff(1, '2026-12-28');
    expect(selections()).toMatchObject([{ index: 1, choice: 'hold', until: '2026-12-28' }]);
    vi.setSystemTime(new Date('2026-12-28T00:01:00'));
    await press(0, 'offered:default');
    expect(selections()).toMatchObject([{ index: 0 }]);
    expect(state().problems).toEqual([{ index: 1, number: 2, message: '“Send Nora the text” needs a later day' }]);
    await putOff(1);
    expect(menuOf(await part(1, NotNowMenu)).chosen).toEqual([['Without a day', undefined]]);
    const { onTakeBack } = await part(1, NotNowMenu);
    await act(async () => onTakeBack());
    expect([selections().map(({ index }) => index), sent.mock.calls]).toEqual([[0], []]);
  });

  it('keeps its place while somebody picks a day, also when the plan begins to read the message again', async () => {
    const extra = { reads: false };
    const { rowProps, part } = await questions(asked([REVIEW]), extra);
    extra.reads = true;
    for (const how of ['menu', 'day'] as const) {
      await act(async () => rowProps(0).onAsksUntil!(how));
      expect([rowProps(0).reads, (await part(0, NotNowMenu)).open]).toEqual([false, how === 'menu']);
    }
    await act(async () => rowProps(0).onAsksUntil!(null));
    expect(rowProps(0).reads).toBe(true);
  });
});

describe('a line in the reply box with the number of a question', () => {
  const plain = (ask: string) => ({ ask, defaultAction: `Leave it: ${ask}`, hasDefault: true, reversible: true, deadlinePkt: null });
  const three = () => questions(asked(['Pick the retry count', 'Which blue?', 'Pick the region'].map(plain)), { hasNote: true });

  it('gives no exact count while a typed question still needs reading', async () => {
    const { panel, press, state } = await three();
    await press(1, 'default');
    await act(async () => state().setNote('1. Why?'));
    expect(panel.markup()).toMatch(/data-decision-outcome[^>]*><\/span>/);
    await act(async () => state().setNote(''));
    expect(panel.markup()).toContain('2 questions stay open');
  });

  it('is the answer to that one at once, and lets go of the button that was chosen there', async () => {
    const { panel, row, part, press, selections, state } = await three();
    await press(1, 'default');
    await press(2, 'default');
    const note = (text: string) => act(async () => state().setNote(text));
    await note('One more thing. 2. is fine');
    expect(selections().map(({ index }) => index)).toEqual([1, 2]);
    await note('2. the matt one');
    expect(selections().map(({ index }) => index)).toEqual([2]);
    const second = await row(1);
    expect(second.markup()).toMatch(/data-in-message[^>]*>.*In your message:<\/span> “the matt one”/);
    expect([byAttr(second.view(), 'data-choice-button', 'default').disabled, (await part(1, NotNowMenu)).disabled]).toEqual([true, true]);
    expect((await row(0)).markup()).not.toContain('data-in-message');
    // Only the first one is sure to stay open. What the line settles is known once it is read.
    expect(panel.markup()).toMatch(/data-decision-outcome[^>]*><\/span>/);
    await press(0, 'default');
    expect(panel.markup()).toMatch(/data-decision-outcome[^>]*><\/span>/);
    // Nothing brings the button back but the person.
    await note('');
    expect(selections().map(({ index }) => index)).toEqual([0, 2]);
    expect((await row(1)).markup()).not.toContain('data-in-message');
  });

  it('leaves what was typed on the question in its field, and "Approve all defaults" leaves the question out', async () => {
    const { row, part, state, selections, panel } = await three();
    await act(async () => state().setChoice(0, 'override'));
    await act(async () => state().setText(0, 'Four'));
    await act(async () => state().setNote('1. five'));
    expect([selections(), state().draft.rows[0]]).toMatchObject([[], { choice: null, text: 'Four' }]);
    await click(byAttr(panel.view(), 'data-safe-defaults'));
    expect(selections().map(({ index }) => index)).toEqual([1, 2]);
    await act(async () => state().setNote(''));
    expect([(await part(0, NotNowMenu)).disabled, (await row(0)).markup().includes('data-in-message')]).toEqual([false, false]);
  });

  it('is only text where the card asks one thing, or gives two questions the same number', async () => {
    const one = await questions(asked([plain('Pick the retry count')]), { hasNote: true });
    await act(async () => one.state().setNote('1. five'));
    expect((await one.row(0)).markup()).not.toContain('data-in-message');
    await unmountAll();
    const same = await questions(asked([plain('Pick the retry count'), plain('Which blue?')].map((item) => ({ ...item, itemNumber: 3 }))), { hasNote: true });
    await act(async () => same.state().setNote('3. five'));
    for (const index of [0, 1]) expect((await same.row(index)).markup()).not.toContain('data-in-message');
  });
});

describe('several questions', () => {
  it('stand where the message has them, and an answer goes to the one that was pressed', async () => {
    const found = read('Which colour?', { answers: [{ label: 'Blue', says: 'blue', ...PLAIN }] }, { after: 0, mark: 'found' });
    const { press, panel, selections } = await questions(asked([REVIEW, LIVE, found]));
    expect(findAll(panel.view(), (el) => el.type === DecisionRow).map(({ props }) => (props as unknown as ComponentProps<typeof DecisionRow>).row.index)).toEqual([0, 2, 1]);
    await press(2, 'offered:0');
    expect(selections()).toMatchObject([{ index: 2, choice: 'offered', offered: 0, expectedAsk: 'Which colour?' }]);
  });

  it('chooses an answer in each, and sends them in one message', async () => {
    const { press, sent, panel, selections, row } = await questions(asked([REVIEW, LIVE, SEND]));
    await press(0, 'offered:default');
    await press(1, 'offered:0');
    expect(sent).not.toHaveBeenCalled();
    expect(selections().map(({ index, offered, confirmed }) => [index, offered, confirmed])).toEqual([[0, 'default', undefined], [1, 0, true]]);
    // Send is the second press, so the strip has none of its own.
    const strip = byAttr((await row(1)).view(), 'once', 'outside');
    expect([strip.second, strip.quote]).toEqual([undefined, 'quote of “Which texts go live?”']);
    expect(panel.markup()).toMatch(/Sends 2 answers[\s\S]*1 question stays open[\s\S]*Send 2 answers/);
    await press(0, 'offered:default');
    expect(selections().map(({ index }) => index)).toEqual([1]);
  });

  it('takes every default at one press only when each question has one that is safe, and else chooses those', async () => {
    const other = read('And the colour?', { default: { ...EMAIL, does: 'blue', says: 'Go with your default: blue' } });
    const all = await questions(asked([REVIEW, other]));
    const send = byAttr(all.panel.view(), 'onAction') as unknown as { onAction: () => Promise<void> };
    await act(async () => send.onAction());
    expect(all.sent.mock.calls[0][0].map(({ index, offered }) => [index, offered])).toEqual([[0, 'default'], [1, 'default']]);
    await unmountAll();
    clearAllScopedDrafts();
    // One that only waits is nothing to take, and stays open.
    const waits = read('And the size?', { default: { ...EMAIL, does: 'wait', says: 'Go with your default: wait', waits: true } });
    const some = await questions(asked([REVIEW, other, LIVE, waits]));
    expect(hasAttr(some.panel.view(), 'onAction')).toBe(false);
    await click(byAttr(some.panel.view(), 'data-safe-defaults'));
    expect([some.sent.mock.calls, some.selections().map(({ offered }) => offered)]).toEqual([[], ['default', 'default']]);
  });

  it('opens what an earlier message asks for while the reply box has a line with its number', async () => {
    const earlier = read('Which day for the workshop?', { number: 3, open: true }, { askedBefore: { messageId: 'msg_0', at: null } });
    const { panel, row, state } = await questions(asked([REVIEW, earlier]), { hasNote: true });
    const rows = () => findAll(panel.view(), (el) => el.type === DecisionRow).length;
    expect(rows()).toBe(1);
    await act(async () => state().setNote('3. Tuesday'));
    expect(rows()).toBe(2);
    expect((await row(1)).markup()).toMatch(/data-in-message[^>]*>.*In your message:<\/span> “Tuesday”/);
    await act(async () => state().setNote('3'));
    expect(rows()).toBe(1);
  });

  it('folds what only an earlier message asks for into one line, until nothing else is left', async () => {
    const earlier = { ...SEND, askedBefore: { messageId: 'msg_0', at: null } };
    const { panel, press, sent } = await questions(asked([REVIEW, earlier]));
    expect(panel.markup()).toMatch(/data-decision-count[^>]*>[\s\S]*?1 open[\s\S]*Asked before/);
    expect(findAll(panel.view(), (el) => el.type === DecisionRow)).toHaveLength(1);
    // The only question in view, so a press sends it.
    await press(0, 'offered:0');
    expect(sent).toHaveBeenCalledTimes(1);
    await click(findAll(byAttr(panel.view(), 'data-asked-before').children, (el) => el.type === 'button')[0].props);
    expect(findAll(panel.view(), (el) => el.type === DecisionRow)).toHaveLength(2);
    await unmountAll();
    clearAllScopedDrafts();
    const left = await questions(asked([earlier]));
    expect(byAttr(left.panel.view(), 'data-asked-before')['data-asked-before']).toBe('open');
  });
});

describe('what a question brings', () => {
  it('shows the text for somebody word for word, with a way to the chat', async () => {
    const onOpenComms = vi.fn();
    const { row } = await questions(asked([SEND]), { onOpenComms });
    const words = (await row(0)).markup();
    for (const one of ['To Nora', 'WhatsApp', TEXT.text, 'Copy', 'Open the chat', 'tells the agent which text went out']) expect(words).toContain(one);
    expect(words).toContain('Nothing happens until you answer.');
  });

  it('lets the person change it, and "Done" then tells the agent that one', async () => {
    const { row, press, sent, state } = await questions(asked([SEND]));
    const shown = await row(0);
    await click(byAttr(shown.view(), 'data-change-text'));
    const field = byAttr(shown.view(), 'data-changed-text') as unknown as { value: string; onChange: (words: string) => void };
    expect(field.value).toBe(TEXT.text);
    await act(async () => field.onChange(' '));
    expect(byAttr((await row(0)).view(), 'data-choice-button', 'offered:0').disabled).toBe(true);
    await click(byAttr((await row(0)).view(), 'data-take-back'));
    expect([state().draft.rows[0]?.changed, hasAttr((await row(0)).view(), 'data-changed-text')]).toEqual([undefined, false]);
    await act(async () => state().setChanged(0, 'We take both.'));
    expect((await row(0)).markup()).toContain('Sent it? The agent then reads this text, with your change.');
    await press(0, 'offered:0');
    expect(sent.mock.calls[0][0]).toMatchObject([{ offered: 0, overrideText: 'We take both.' }]);
  });

  it('closes the open text for "Not now" and for any other answer, also by a key, and keeps what was changed', async () => {
    const { row, rowProps, part, putOff, press, state } = await questions(asked([SEND, REVIEW]));
    const isOpen = async () => hasAttr((await row(0)).view(), 'data-changed-text');
    await act(async () => state().setChanged(0, 'We take both.'));
    expect([await isOpen(), await part(0, NotNowMenu)]).toEqual([true, undefined]);
    // H opens the menu where the text was, and Escape brings the text back.
    await act(async () => rowProps(0).onAsksUntil!('menu'));
    expect([await isOpen(), (await part(0, NotNowMenu)).open]).toEqual([false, true]);
    await act(async () => rowProps(0).onAsksUntil!('shut'));
    expect(await isOpen()).toBe(true);
    await act(async () => rowProps(0).onAsksUntil!('menu'));
    await putOff(0, null);
    expect([await isOpen(), (await part(0, NotNowMenu)).until, state().draft.rows[0].changed]).toEqual([false, null, 'We take both.']);
    // Whoever wants the text back gets it with a press, and "Done" takes the place of the other answer.
    const shown = await row(0);
    await click(byAttr(shown.view(), 'data-change-text'));
    expect(byAttr(shown.view(), 'data-changed-text').value).toBe('We take both.');
    await press(0, 'offered:0');
    expect([await isOpen(), state().selections]).toMatchObject([true, [{ choice: 'offered', offered: 0, overrideText: 'We take both.' }]]);
  });

  it('has the changed text in its box after "Not now", closed, and "Done" takes it along later', async () => {
    const { lasting, rowProps, putOff, sent, state } = await questions(asked([SEND]));
    const { look } = await lasting(0);
    const isOpen = async () => hasAttr((await look()).view(), 'data-changed-text');
    await act(async () => state().setChanged(0, 'We take both.'));
    expect(await isOpen()).toBe(true);
    await act(async () => rowProps(0).onAsksUntil!('menu'));
    let arrives!: () => void;
    sent.mockImplementationOnce(() => new Promise((resolve) => { arrives = () => resolve(undefined); }));
    await putOff(0, '2026-12-29');
    expect([await isOpen(), sent.mock.calls[0][0]]).toMatchObject([false, [{ choice: 'hold', until: '2026-12-29' }]]);
    // The reply box is empty once the message set out.
    await act(async () => { state().clear(sent.mock.calls[0][0]); arrives(); });
    expect([await isOpen(), state().draft.rows[0]]).toMatchObject([false, { choice: null, changed: 'We take both.' }]);
    const words = (await look()).markup();
    expect([words.includes('We take both.'), words.includes(TEXT.text), words.includes('Change the text')]).toEqual([true, false, true]);
    await unmountAll();
    const later = await questions(asked([SEND]));
    await later.press(0, 'offered:0');
    expect(later.sent.mock.calls[0][0]).toMatchObject([{ offered: 0, overrideText: 'We take both.' }]);
  });

  it('has the words of the agent that the sentence leaves out below it, and what the plan says of it once', async () => {
    const about = 'The front is worn.';
    const { row } = await questions(asked([
      // The rules for one more press get more than the card shows.
      read('Which finish should the front have?', { about, wrote: 'Shall I take the **matt** one?\nThen I order two.' }, { context: `${about}\nThen I order two.\nIt stood above the list.` }),
      read('Which colour?', { quote: 'Which colour?' }, { context: 'It stood above the list.' }),
    ]));
    const words = (await row(0)).markup();
    expect(words.replace(/<[^>]+>/g, '')).toContain('The agent wrote: “Shall I take the matt one?\nThen I order two.”');
    expect([words.split(about).length, words.split('Then I order two.').length, words.includes('above the list')]).toEqual([2, 2, false]);
    const second = await row(1);
    expect([hasAttr(second.view(), 'data-agent-wrote'), second.markup().includes('above the list')]).toEqual([false, false]);
  });

  it('shows all the words of the agent there, since the end of them can hold a limit that the sentence leaves out', async () => {
    const wrote = `${'The front is worn, and people touch it all day. '.repeat(6)}Shall I take the matt one, only for the test group?`;
    const { row } = await questions(asked([read('Which finish should the front have?', { wrote })]));
    const words = byAttr((await row(0)).view(), 'data-agent-wrote') as unknown as { className: string };
    expect((await row(0)).markup()).toContain('only for the test group?”');
    expect(words.className).not.toMatch(/clamp|truncate|overflow-hidden|max-h/);
  });

  it('says what the agent did not give, and asks for it', async () => {
    const { row, press, sent } = await questions(asked([read('Send Nora the update', { kind: 'do', answers: [{ ...SENT, says: 'I sent it.' }], missing: { what: 'message', to: 'Nora', says: 'Give me the exact text for Nora, ready to copy.' } })]));
    const words = (await row(0)).markup();
    expect(words).toContain('Dusk found no text for Nora in the messages it read.');
    expect(words).toContain('Ask with “Give me the exact text for Nora, ready to copy.”');
    expect(words).not.toContain('Change the text');
    await press(0, 'offered:missing');
    expect(sent.mock.calls[0][0]).toMatchObject([{ choice: 'offered', offered: 'missing' }]);
  });

  const MISSING = { what: 'message', to: 'Kim', says: 'Give me the exact text for Kim, ready to copy.' } as const;
  const shown = async (reading: Partial<AskItem>) => (await (await questions(asked([read('Send Kim the questions', { kind: 'do', answers: [{ ...SENT, says: 'I sent it.' }], ...reading })]))).row(0));

  it('has one quiet line while the text is looked for, and nothing to press for it yet', async () => {
    const row = await shown({ missing: { ...MISSING, isLookedFor: true } });
    expect(row.markup()).toMatch(/data-looking="message"[^>]*>Dusk is looking for the text for Kim\.</);
    expect([row.markup().includes('data-missing'), row.markup().includes('Ask with')]).toEqual([false, false]);
  });

  it('says where it was looked for in vain, and what could not be read', async () => {
    const looked = { searched: [], unread: [], incomplete: [] };
    expect((await shown({ missing: { ...MISSING, looked } })).markup()).toContain('Dusk found no text for Kim in this conversation.');
    expect((await shown({ missing: { ...MISSING, looked: { searched: ['Linear', 'Mail'], unread: ['Slack'], incomplete: [{ entry: 'WEB-63', what: '12 older comments' }] } } })).markup())
      .toContain('Dusk found no text for Kim in this conversation, Linear or Mail. Slack could not be read. In WEB-63 it could not read 12 older comments.');
  });

  it('shows what somebody is to be asked under a name of its own, and still asks for the finished text', async () => {
    const markup = (await shown({ missing: MISSING, brings: [{ what: 'text', to: 'Kim', via: null, text: 'Ask Kim what runs in production.', messageId: 'order', writtenAt: null, isNotes: true }] })).markup();
    for (const words of ['What Kim is to be asked', 'Ask Kim what runs in production.', 'Dusk found no finished text for Kim.', 'Ask with “Give me the exact text for Kim, ready to copy.”']) expect(markup).toContain(words);
    expect(markup).not.toContain('data-copy-brought');
  });

  it('says from where the words come and who wrote them, and copies nothing that somebody else said', async () => {
    const markup = (await shown({ brings: [{ what: 'text', to: null, via: null, text: 'Thirty days, no deposit.', messageId: 'c1', writtenAt: null, who: 'Dana Reyes', from: { place: 'Linear', title: 'WEB-63', url: 'https://linear.example.com/WEB-63' } }] })).markup();
    expect(markup).toContain('Dana Reyes wrote');
    expect(markup).toMatch(/From <a href="https:\/\/linear\.example\.com\/WEB-63"[^>]*>WEB-63 in Linear</);
    expect(markup).not.toContain('data-copy-brought');
  });
});

describe('a message that the plan still reads', () => {
  const plain = { ask: 'Pick the retry count', defaultAction: 'Use three', hasDefault: true, reversible: true, deadlinePkt: null };

  it('holds the place of the buttons, and offers none until then, except to somebody who answers already', async () => {
    const { panel, row, state } = await questions(asked([plain, plain]), { reads: true });
    const quiet = await row(0);
    expect(quiet.markup()).toContain('Reading what it asks. The answers come in a moment.');
    expect([hasAttr(quiet.view(), 'data-choice-button'), hasAttr(panel.view(), 'onAction'), hasAttr(panel.view(), 'data-safe-defaults')]).toEqual([false, false, false]);
    await act(async () => state().setText(0, 'Four'));
    expect(hasAttr((await row(1)).view(), 'data-choice-button')).toBe(true);
  });

  it('is waited for only a few seconds, and what comes later waits until the person has left the questions', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-24T15:00:00.000Z') });
    let there = false;
    /** Somebody answers already, and so has the buttons while a plan reads. */
    let answers = false;
    const waits = { askReadSince: '2026-12-24T15:00:00.000Z' };
    /** One card on the page, and the next forms it takes. */
    const page = async (id: string, first: Partial<InboxCard> = waits) => {
      const seen = { card: asked([plain], { id, ...first }) } as ReturnType<typeof useSteadyAsk> & {
        card: InboxCard; become: (items: NeedsOperatorItem[], more?: Partial<InboxCard>) => Promise<void>;
      };
      await mount(() => {
        const [, again] = useState(0);
        seen.become = async (items, more = {}) => {
          seen.card = asked(items, { id, ...more });
          await act(async () => again((count) => count + 1));
        };
        Object.assign(seen, useSteadyAsk(seen.card, { current: (hidden) => answers || (!hidden && there) }));
        return null;
      });
      return seen;
    };
    const late = await page('card-late');
    expect(late.reads).toBe(true);
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(late.reads).toBe(false);
    there = true;
    await late.become([REVIEW]);
    expect(late.ask.items).toEqual([plain]);
    there = false;
    await act(async () => vi.advanceTimersByTime(400));
    expect(late.ask).toBe(late.card);

    // In time: there were no buttons yet, so nothing changes under anybody.
    vi.setSystemTime(Date.parse('2026-12-24T15:00:01.000Z'));
    const inTime = await page('card-in-time');
    there = true;
    await inTime.become([REVIEW]);
    expect([inTime.reads, inTime.ask]).toEqual([false, inTime.card]);

    // Somebody who answers already has the buttons, so these stay also when the reading is quick.
    const quick = await page('card-quick');
    answers = true;
    await quick.become([REVIEW]);
    expect(quick.ask.items).toEqual([plain]);
    answers = there = false;
    await act(async () => vi.advanceTimersByTime(400));
    expect(quick.ask).toBe(quick.card);

    // A plan that begins to read takes no buttons away from somebody who is at them, also not once they have left.
    const begins = await page('card-begins', {});
    there = true;
    await begins.become([plain], waits);
    expect(begins.reads).toBe(false);
    there = false;
    await begins.become([plain], waits);
    expect(begins.reads).toBe(false);
    await begins.become([REVIEW]);
    expect(begins.ask).toBe(begins.card);
  });

  it('is waited for no longer once somebody has answered on the card, so nobody is asked twice', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-24T15:00:00.000Z') });
    const id = 'card-answered';
    const answer = (more: object) => ({ metadata: { answeredDecisions: { askMessageId: 'msg_1', items: { 1: { choice: 'override', text: 'blue', answeredAt: '2026-12-24T15:01:00.000Z', ...more } }, revisions: { 1: '2026-12-24T15:01:00.000Z' } } } });
    let card = asked([plain, plain], { id });
    let steady!: ReturnType<typeof useSteadyAsk>;
    let again!: (count: (before: number) => number) => void;
    await mount(() => {
      [, again] = useState(0);
      steady = useSteadyAsk(card, { current: () => true });
      return null;
    });
    const become = async (more: Partial<InboxCard>) => { card = asked([REVIEW, plain], { id, ...more }); await act(async () => again((count) => count + 1)); };
    await become({});
    expect(steady.ask.items).toEqual([plain, plain]);
    // What words settled waits like the reading itself, and a press does not.
    await become(answer({ by: 'words' }));
    expect(steady.ask.items).toEqual([plain, plain]);
    await become(answer({}));
    expect(steady.ask).toBe(card);
  });
});
