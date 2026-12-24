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
import { useDecisionDraft, type DecisionDraftState } from '../useDecisionDraft';
import { useSteadyAsk } from '../useSteadyAsk';

const PLAIN = { effect: 'none', confirm: false } as const;
const EMAIL = { does: 'email, from tomorrow on', says: 'Go with your default: email, from tomorrow on', waits: false, ...PLAIN };
const TEXT = { what: 'message', to: 'Nora', via: 'WhatsApp', text: 'We take the matt one.', messageId: 'msg_1', writtenAt: null, commsId: 'comms-1' } as const;
const SENT = { label: 'I sent it', says: 'I sent the text to Nora.', sent: true, ...PLAIN } as const;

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
  const props = { cardId: card.id, disabled: false, hasNote: false, fileCount: 0, previewText: '', keysEnabled: false, onSend, onSendSelections: sent, ...extra };
  const panel = await mount(() => {
    state = useDecisionDraft(card);
    return DecisionPanel({ state, ...props });
  });
  const rowProps = (index: number) => findAll(panel.view(), (el) => el.type === DecisionRow)
    .map(({ props: one }) => one as unknown as ComponentProps<typeof DecisionRow>).find(({ row }) => row.index === index)!;
  type Drawn = { render: (props: ComponentProps<typeof DecisionRow>, ref: Ref<HTMLDivElement>) => ReactNode };
  /** One row of them, to press in. */
  const row = (index: number) => mount(() => (DecisionRow as unknown as Drawn).render(rowProps(index), null));
  /** Presses a button of a row by its name. */
  const press = async (index: number, name: string) => click(byAttr((await row(index)).view(), 'data-choice-button', name));
  return { panel, row, press, rowProps, sent, onSend, state: () => state, selections: () => state.selections };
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
      index: 0, choice: 'offered', offered: 0, reading: 'reading-1', expectedAsk: REVIEW.ask, expectedContext: '', expectedPriorAnsweredAt: null,
    }]]]);
    expect([selections(), hasAttr(panel.view(), 'data-decision-footer')]).toEqual([[], false]);
  });

  it('says where an answer stands that did not go out, and takes no other one while it is out', async () => {
    const { press, sent, row } = await questions(asked([REVIEW]));
    sent.mockResolvedValueOnce('Not sent');
    await press(0, 'offered:0');
    expect((await row(0)).markup()).toMatch(/data-answer-stands[^>]*>Not sent/);
    await press(0, 'hold');
    expect(sent.mock.calls[1][0]).toMatchObject([{ choice: 'hold' }]);
    const out = await row(0);
    expect(out.markup()).toMatch(/data-answer-stands[^>]*>Sent/);
    expect(byAttr(out.view(), 'data-choice-button', 'offered:0').disabled).toBe(true);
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

  it('only chooses a yes that no plan has read, and says beside Send what goes out', async () => {
    const plain = { ask: 'Shall I email the three clients about the delay?', defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null };
    const { press, sent, panel, row } = await questions(asked([plain]));
    await press(0, 'approve');
    expect(sent).not.toHaveBeenCalled();
    expect(panel.markup()).toContain('Sends “Approved. Please proceed.”');
    expect(hasAttr((await row(0)).view(), 'once')).toBe(false);
  });

  it('says what "Not now" does before the press, and stands under the message on a phone without a head', async () => {
    const { panel, row } = await questions(asked([REVIEW]));
    const beside = await row(0);
    expect(beside.markup()).toMatch(/data-not-now-does[^>]*sr-only[^>]*>Stays open here\. Tells the agent: “Not now\. Do not act on this yet\.”/);
    expect(byAttr(beside.view(), 'data-choice-button', 'hold')['aria-describedby']).toBe(byAttr(beside.view(), 'data-not-now-does').id);
    expect(panel.markup()).toContain('<header');
    await unmountAll();
    Object.assign(window, { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) });
    const phone = await questions(asked([REVIEW]), { phone: true });
    expect(phone.panel.markup()).not.toContain('<header');
    expect((await phone.row(0)).markup()).toMatch(/data-not-now-does(?:(?!sr-only)[^>])*>“Not now”: Stays open here/);
  });
});

describe('several questions', () => {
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
    const other = read('And the colour?', { default: { ...EMAIL, does: 'wait', says: 'Go with your default: wait', waits: true } });
    const all = await questions(asked([REVIEW, other]));
    const send = byAttr(all.panel.view(), 'onAction') as unknown as { onAction: () => Promise<void> };
    await act(async () => send.onAction());
    expect(all.sent.mock.calls[0][0].map(({ index, offered }) => [index, offered])).toEqual([[0, 'default'], [1, 'default']]);
    await unmountAll();
    clearAllScopedDrafts();
    const some = await questions(asked([REVIEW, other, LIVE]));
    expect(hasAttr(some.panel.view(), 'onAction')).toBe(false);
    await click(byAttr(some.panel.view(), 'data-safe-defaults'));
    expect([some.sent.mock.calls, some.selections().map(({ offered }) => offered)]).toEqual([[], ['default', 'default']]);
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

  it('lets the person change it, and "I sent it" then tells the agent that one', async () => {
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

  it('says what the agent did not give, and asks for it', async () => {
    const { row, press, sent } = await questions(asked([read('Send Nora the update', { kind: 'do', answers: [{ ...SENT, says: 'I sent it.' }], missing: { what: 'message', to: 'Nora', says: 'Give me the exact text for Nora, ready to copy.' } })]));
    const words = (await row(0)).markup();
    expect(words).toContain('The agent did not give the text.');
    expect(words).toContain('Ask with “Give me the exact text for Nora, ready to copy.”');
    expect(words).not.toContain('Change the text');
    await press(0, 'offered:missing');
    expect(sent.mock.calls[0][0]).toMatchObject([{ choice: 'offered', offered: 'missing' }]);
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
    /** One card on the page, and the next forms it takes. */
    const page = async (id: string) => {
      const waits = { askReadSince: '2026-12-24T15:00:00.000Z' };
      const seen = { card: asked([plain], { id, ...waits }) } as ReturnType<typeof useSteadyAsk> & { card: InboxCard; become: (items: NeedsOperatorItem[]) => Promise<void> };
      await mount(() => {
        const [, again] = useState(0);
        seen.become = async (items) => {
          seen.card = asked(items, { id });
          await act(async () => again((count) => count + 1));
        };
        Object.assign(seen, useSteadyAsk(seen.card, { current: () => there }));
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
  });
});
