import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DashboardSnapshot, FlowAnswer, FlowState } from '@dusk/shared';
import { installSessionStorage } from '@/components/composer/__tests__/card-harness';

const ask = 'ask-12';
const KEY = `ask:${ask}`;
const FIELD = `${KEY}?`;
const press = { ask, answer: 'Both', words: 'Send a copy to Dana Reyes.' };

/** What the server does with a press and with an Undo. */
let onAnswer: () => Promise<Response>;
let onUndo: () => Promise<Response>;
let calls: { url: string; body: { id: string } & Record<string, unknown> }[];
const says = (status: number, body: object) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const silent = () => Promise.reject(new TypeError('Failed to fetch'));
const answersSent = () => calls.filter(({ url }) => url === '/api/flow/answers');
const undone = () => calls.filter(({ url }) => url === '/api/flow/answers/undo');
let toast: Record<'success' | 'error' | 'warning' | 'dismiss' | 'toasts', ReturnType<typeof vi.fn>>;
let opened: (readonly string[])[];

/** A page load, or another window: what it knows is only what the browser keeps. */
async function loadWindow() {
  vi.resetModules();
  vi.doMock('@/components/liquid-glass/glass-toast', () => ({ toast }));
  const sending = await import('../flow-sending');
  const { readCardDraft } = await import('../draft-store');
  sending.openQuestionsWith((fields) => opened.push(fields));
  const state = (...answers: FlowAnswer[]): FlowState => ({ made: '2027-03-02T09:00:00Z', rev: 'r', answers });
  return {
    ...sending,
    box: () => sending.draftNote(readCardDraft(sending.flowDraftKey(FIELD))),
    hears: (...answers: FlowAnswer[]) => sending.followAnswers(state(...answers)),
    now: (...answers: FlowAnswer[]) => sending.answersNow(answers).get(KEY),
  };
}
const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const kept = (id: string, state: FlowAnswer['state'], more: Partial<FlowAnswer> = {}): FlowAnswer => ({ id, ...press, at: new Date().toISOString(), state, ...more });

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2027-03-02T10:00:00Z') });
  installSessionStorage();
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  toast = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), dismiss: vi.fn(), toasts: vi.fn(() => []) };
  calls = [];
  opened = [];
  onAnswer = says(200, { taken: true });
  onUndo = says(200, { fate: 'undone' });
  vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return url.endsWith('/undo') ? onUndo() : onAnswer();
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.doUnmock('@/components/liquid-glass/glass-toast');
});

describe('an answer from Flow', () => {
  it('goes out once with the pressed answer and the words, and says only "Sent" with Undo for five seconds', async () => {
    const page = await loadWindow();
    page.writeNote(FIELD, press.words);
    page.sendAnswer(press);
    expect(page.box()).toBe('');
    // The row says so at once
    expect(page.now()).toMatchObject({ ...press, state: 'waiting' });
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Sent', expect.objectContaining({ duration: 5000, description: undefined, action: expect.objectContaining({ label: 'Undo' }) }));
    await later(60_000);
    expect(answersSent().map(({ body }) => body)).toEqual([{ ...press, id: expect.any(String) }]);
    expect(undone()).toEqual([]);
  });

  it('tries the same press again when no answer comes', async () => {
    const page = await loadWindow();
    onAnswer = silent;
    const asRead = 'f'.repeat(64);
    page.sendAnswer({ ...press, asRead });
    await later(2500);
    onAnswer = says(200, { taken: true });
    await later(60_000);
    expect(answersSent().length).toBeGreaterThan(2);
    expect(answersSent().every(({ body }) => body.asRead === asRead)).toBe(true);
    expect(new Set(answersSent().map(({ body }) => body.id)).size).toBe(1);
    expect(undone()).toEqual([]);
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('is taken back when nobody answers for long, and its words are in the box again', async () => {
    const page = await loadWindow();
    page.writeNote(FIELD, press.words);
    onAnswer = silent;
    onUndo = silent;
    page.sendAnswer(press);
    await later(20_000);
    expect(toast.warning).toHaveBeenCalledWith(expect.stringMatching(/^No answer from .+ yet$/), expect.anything());
    // Until somebody knows what became of it, it is not offered again
    expect(page.box()).toBe('');
    expect(page.now()).toBeDefined();
    onUndo = says(200, { fate: 'undone' });
    await later(20_000);
    expect(undone().at(-1)!.body.id).toBe(answersSent()[0].body.id);
    expect(page.box()).toBe(press.words);
    expect(page.now()).toBeUndefined();
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Nothing was sent', expect.anything());
  });

  it('counts as sent when it had arrived all the same', async () => {
    const page = await loadWindow();
    page.writeNote(FIELD, press.words);
    onAnswer = silent;
    onUndo = says(200, { fate: 'sent' });
    page.sendAnswer(press);
    await later(30_000);
    expect(page.box()).toBe('');
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenLastCalledWith('Sent', expect.anything());
  });

  it('says why when it is refused, and gives the words back', async () => {
    const page = await loadWindow();
    page.writeNote(FIELD, press.words);
    onAnswer = says(409, { error: 'This has changed since. Look at it again.' });
    page.sendAnswer(press);
    await later(100);
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Nothing was sent', expect.objectContaining({ description: 'This has changed since. Look at it again.', action: expect.objectContaining({ label: 'Open' }) }));
    expect(page.box()).toBe(press.words);
    expect(page.now()).toBeUndefined();
    await later(60_000);
    expect(calls).toHaveLength(1);
    toast.error.mock.calls[0][1].action.onAction();
    expect(opened).toEqual([[FIELD]]);
  });

  it('does not say that nothing was sent when it is signed out after a try that may have arrived', async () => {
    const page = await loadWindow();
    page.writeNote(FIELD, press.words);
    onAnswer = silent;
    page.sendAnswer(press);
    await later(500);
    onAnswer = says(401, { error: 'Not signed in' });
    await later(3000);
    expect(toast.error).not.toHaveBeenCalled();
    expect(page.box()).toBe('');
    onAnswer = says(200, { taken: true });
    await later(60_000);
    expect(toast.error).not.toHaveBeenCalled();
    expect(undone()).toEqual([]);
  });

  it('gives the words back at once when the server has no list any more', async () => {
    const page = await loadWindow();
    page.writeNote(FIELD, press.words);
    onAnswer = says(404, { error: 'Flow has no list yet.' });
    page.sendAnswer(press);
    await later(100);
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Nothing was sent', expect.objectContaining({ description: 'Flow has no list yet.' }));
    expect(page.box()).toBe(press.words);
  });
});

describe('Undo', () => {
  it('takes the answer back, puts the words before what was typed since and opens the question', async () => {
    const page = await loadWindow();
    page.writeNote(FIELD, press.words);
    page.sendAnswer(press);
    await later(100);
    page.writeNote(FIELD, 'And one more thing.');
    toast.success.mock.calls[0][1].action.onAction();
    await later(100);
    expect(undone().map(({ body }) => body)).toEqual([{ id: answersSent()[0].body.id }]);
    expect(page.box()).toBe(`${press.words}\n\nAnd one more thing.`);
    expect(opened).toEqual([[FIELD]]);
    expect(toast.dismiss).toHaveBeenCalled();
    // The state of the server may still show it for a moment
    expect(page.now(kept(answersSent()[0].body.id, 'waiting'))).toBeUndefined();
  });

  it.each([
    ['somebody does something else by then', async () => { document.dispatchEvent(new Event('pointerdown')); }],
    ['the server takes long', async () => { onUndo = silent; await later(4000); onUndo = says(200, { fate: 'undone' }); }],
  ])('leads nobody away when %s', async (_, meanwhile) => {
    const page = await loadWindow();
    page.hears();
    page.writeNote(FIELD, press.words);
    page.sendAnswer(press);
    await later(100);
    let undo = () => undefined as void;
    onUndo = () => new Promise((done) => { undo = () => void says(200, { fate: 'undone' })().then(done); });
    toast.success.mock.calls[0][1].action.onAction();
    await meanwhile();
    undo();
    await later(8000);
    expect(opened).toEqual([]);
    expect(page.box()).toBe(press.words);
    expect(toast.success).toHaveBeenLastCalledWith('Taken back', expect.objectContaining({ description: 'Nothing was sent.', action: expect.objectContaining({ label: 'Open' }) }));
    toast.success.mock.lastCall![1].action.onAction();
    expect(opened).toEqual([[FIELD]]);
  });

  it('that the page finds when it loads again leads nobody away', async () => {
    onUndo = () => new Promise(() => undefined);
    const closed = await loadWindow();
    closed.sendAnswer(press);
    await later(100);
    void closed.takeBack(answersSent()[0].body.id);
    vi.clearAllTimers();
    onUndo = says(200, { fate: 'undone' });
    const page = await loadWindow();
    page.hears();
    await later(35_000);
    expect(opened).toEqual([]);
    expect(toast.success).toHaveBeenLastCalledWith('Taken back', expect.anything());
  });

  it('says so when it comes too late', async () => {
    const page = await loadWindow();
    onUndo = says(200, { fate: 'sent' });
    page.hears(kept('late', 'waiting'));
    await page.takeBack('late');
    expect(toast.warning).toHaveBeenCalledWith('It went out already', expect.anything());
    expect(page.box()).toBe('');
  });

  it('goes away with its notice as soon as the answer is out, also while a pointer rests on it', async () => {
    const page = await loadWindow();
    page.sendAnswer(press);
    await later(100);
    const id = answersSent()[0].body.id;
    page.hears(kept(id, 'waiting'));
    expect(toast.dismiss).not.toHaveBeenCalled();
    page.hears(kept(id, 'going'));
    expect(toast.dismiss).toHaveBeenCalledExactlyOnceWith(`flow:${id}`);
    page.hears(kept(id, 'sent'));
    expect(toast.dismiss).toHaveBeenCalledOnce();
  });
});

describe('an answer whose window closed', () => {
  it('is settled by the next window, and no word is lost', async () => {
    onAnswer = () => new Promise(() => undefined);
    const closed = await loadWindow();
    closed.writeNote(FIELD, press.words);
    closed.sendAnswer(press);
    // The closed window does nothing any more
    vi.clearAllTimers();
    const page = await loadWindow();
    page.hears();
    expect(page.now()).toMatchObject(press);
    await later(35_000);
    expect(undone().map(({ body }) => body.id)).toEqual([answersSent()[0].body.id]);
    expect(page.box()).toBe(press.words);
    page.hears();
    await later(60_000);
    expect(undone()).toHaveLength(1);
  });

  it('is named when it went out, because the page may have been closed for a day', async () => {
    onAnswer = () => new Promise(() => undefined);
    const closed = await loadWindow();
    closed.sendAnswer(press, 'cart-12', 'The bill goes to **the buyer**');
    expect(toast.success).toHaveBeenLastCalledWith('Sent', expect.objectContaining({ description: undefined }));
    vi.clearAllTimers();
    vi.setSystemTime(Date.now() + 24 * 3_600_000);
    onUndo = says(200, { fate: 'sent' });
    const page = await loadWindow();
    page.hears();
    await later(1000);
    expect(toast.success).toHaveBeenLastCalledWith('Sent', expect.objectContaining({ description: '“The bill goes to **the buyer**”' }));
  });

  it('goes back when its Undo was cut off, also while the server shows the answer', async () => {
    onUndo = () => new Promise(() => undefined);
    const closed = await loadWindow();
    closed.sendAnswer(press);
    await later(100);
    const { id } = answersSent()[0].body;
    void closed.takeBack(id);
    vi.clearAllTimers();
    onUndo = says(200, { fate: 'undone' });
    const page = await loadWindow();
    page.hears(kept(id, 'waiting'));
    // In time, before the five seconds are over
    await later(2100);
    expect(undone()).toHaveLength(2);
    expect(page.box()).toBe(press.words);
    page.hears();
    await later(60_000);
    expect(undone()).toHaveLength(2);
  });

  it('says nothing of a press that arrived, also once its question is over', async () => {
    onAnswer = () => new Promise(() => undefined);
    (await loadWindow()).sendAnswer(press);
    vi.clearAllTimers();
    toast.success.mockClear();
    const page = await loadWindow();
    page.hears(kept(answersSent()[0].body.id, 'sent'));
    page.hears();
    await later(60_000);
    expect(undone()).toEqual([]);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('is left alone when the server has it', async () => {
    onAnswer = () => new Promise(() => undefined);
    (await loadWindow()).sendAnswer(press);
    vi.clearAllTimers();
    const page = await loadWindow();
    page.hears(kept(answersSent()[0].body.id, 'sent'));
    await later(60_000);
    expect(undone()).toEqual([]);
    expect(page.box()).toBe('');
  });
});

describe('an answer that did not get through', () => {
  const back = () => kept('gone', 'back', { why: 'T3 did not take the answer.' });
  it('brings its words back once and says so once, also with two windows', async () => {
    const one = await loadWindow();
    one.hears(back());
    expect(one.box()).toBe(press.words);
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Your answer did not get through', expect.objectContaining({ description: 'T3 did not take the answer.', action: expect.objectContaining({ label: 'Open' }) }));
    one.writeNote(FIELD, '');
    const other = await loadWindow();
    other.hears(back());
    await later(60_000);
    expect(other.box()).toBe('');
    expect(toast.error).toHaveBeenCalledOnce();
  });

  it('is told by a window that somebody looks at', async () => {
    const page = await loadWindow();
    Object.assign(document, { hidden: true });
    page.hears(back());
    expect(page.box()).toBe(press.words);
    expect(toast.error).not.toHaveBeenCalled();
    Object.assign(document, { hidden: false });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(toast.error).toHaveBeenCalledOnce();
  });

  it('brings its words back to the question that they were written for, and to no other one of that entry', async () => {
    const page = await loadWindow();
    page.hears(kept('gone', 'back', { ask: undefined, entry: 'cart-14', reason: 'Tests are red' }));
    expect(page.noteNow(page.fieldOf({ entry: 'cart-14', reason: 'Tests are red' }))).toBe(press.words);
    expect(page.noteNow(page.fieldOf({ entry: 'cart-14', reason: 'Waits for another change' }))).toBe('');
    toast.error.mock.calls[0][1].action.onAction();
    expect(opened).toEqual([['entry:cart-14?Tests%20are%20red']]);
  });

  it('is forgotten by this browser once somebody deletes it, also days later in another window', async () => {
    const page = await loadWindow();
    page.hears(back());
    page.forget(FIELD, back());
    expect([page.box(), page.now(back())]).toEqual(['', undefined]);
    vi.setSystemTime(Date.now() + 6 * 24 * 3_600_000);
    const other = await loadWindow();
    other.hears(back());
    expect([other.box(), other.now(back())]).toEqual(['', undefined]);
    expect(toast.error).toHaveBeenCalledOnce();
  });

  it.each([{ ask: 'ask-1' }, { ask: 'what?' }, { entry: 'cart-1' }, { entry: 'a?b:c', reason: 'Why? 50% : ä' }])('reads out of a field what it is for: %j', async (of) => {
    const page = await loadWindow();
    expect(page.placeOfField(page.fieldOf(of))).toEqual(of);
  });

  it('is not called lost when nobody knows whether it arrived', async () => {
    const page = await loadWindow();
    page.hears(kept('gone', 'back', { unsure: true, why: 'T3 did not say whether it has your answer.' }));
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith('Not sure it arrived', expect.objectContaining({ description: 'T3 did not say whether it has your answer.', action: expect.objectContaining({ label: 'Open' }) }));
    expect(toast.error).not.toHaveBeenCalled();
    expect(page.box()).toBe(press.words);
  });

  it('comes back once also with many others, which make one notice', async () => {
    const page = await loadWindow();
    const many = Array.from({ length: 60 }, (_, at) => kept(`gone-${at}`, 'back', { ask: `ask-${at}`, ...(at < 2 && { unsure: true as const }) }));
    page.hears(...many);
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('58 of your answers did not get through', expect.objectContaining({ description: 'Nobody knows whether 2 more arrived.' }));
    toast.error.mock.calls[0][1].action.onAction();
    expect(opened).toEqual([many.map(({ ask }) => `ask:${ask}?`)]);
    page.writeNote(FIELD, '');
    // Nearly as long as they stay
    vi.setSystemTime(Date.now() + 6 * 24 * 3_600_000);
    page.hears(...many, kept('newer', 'back', { ask: 'ask-99' }));
    await later(60_000);
    expect(page.box()).toBe('');
    expect(toast.error).toHaveBeenCalledTimes(2);
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('takes the notice of each away when several come back at once', async () => {
    const page = await loadWindow();
    for (const each of ['ask-1', 'ask-2']) page.sendAnswer({ ...press, ask: each });
    await later(100);
    const ids = answersSent().map(({ body }) => body.id);
    page.hears(...ids.map((id, at) => kept(id, 'back', { ask: `ask-${at + 1}` })));
    expect(toast.dismiss.mock.calls).toEqual(ids.map((id) => [`flow:${id}`]));
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('2 of your answers did not get through', expect.anything());
  });

  describe('and has its box in this window', () => {
    /** What the browser says of each box, by the box. */
    let sight: Map<Element, (isIntersecting: boolean) => void>;
    beforeEach(() => {
      sight = new Map();
      vi.stubGlobal('IntersectionObserver', class {
        constructor(private readonly tell: (entries: { isIntersecting: boolean }[]) => void) {}
        observe(box: Element) { sight.set(box, (isIntersecting) => this.tell([{ isIntersecting }])); }
        disconnect() {}
      });
    });
    const newBox = () => ({}) as Element;

    it('has no notice there, whether the box or the notice came first', async () => {
      const page = await loadWindow();
      const box = newBox();
      // The card is drawn before the notice is raised, and the browser says a moment later that it is in sight
      const close = page.watchBox('gone', box);
      page.hears(back());
      expect(toast.error).not.toHaveBeenCalled();
      sight.get(box)!(true);
      await later(60_000);
      close();
      await later(60_000);
      expect(toast.error).not.toHaveBeenCalled();

      page.hears(back(), kept('second', 'back', { ask: 'ask-2' }));
      expect(toast.error).toHaveBeenCalledOnce();
      toast.dismiss.mockClear();
      const opens = newBox();
      page.watchBox('second', opens);
      expect(toast.dismiss).not.toHaveBeenCalled();
      sight.get(opens)!(true);
      expect(toast.dismiss.mock.calls).toEqual([['flow:second']]);
    });

    it('has the notice in another window, and here when nobody can see the box', async () => {
      const [one, other] = [await loadWindow(), await loadWindow()];
      const box = newBox();
      one.watchBox('gone', box);
      sight.get(box)!(true);
      one.hears(back());
      expect(toast.error).not.toHaveBeenCalled();
      other.hears(back());
      expect(toast.error).toHaveBeenCalledOnce();

      const far = newBox();
      one.watchBox('second', far);
      one.hears(kept('second', 'back', { ask: 'ask-2' }));
      expect(toast.error).toHaveBeenCalledOnce();
      sight.get(far)!(false);
      expect(toast.error).toHaveBeenCalledTimes(2);
    });

    it('leaves a notice about the others', async () => {
      const page = await loadWindow();
      page.hears(...[1, 2, 3].map((at) => kept(`gone-${at}`, 'back', { ask: `ask-${at}` })));
      toast.toasts.mockReturnValue([{ id: 'flow:back' }]);
      const [first, second] = [newBox(), newBox()];
      page.watchBox('gone-1', first);
      sight.get(first)!(true);
      expect(toast.error).toHaveBeenLastCalledWith('2 of your answers did not get through', expect.objectContaining({ id: 'flow:back' }));
      expect(toast.dismiss).not.toHaveBeenCalledWith('flow:back');
      page.watchBox('gone-2', second);
      sight.get(second)!(true);
      expect(toast.dismiss).toHaveBeenLastCalledWith('flow:back');
      expect(toast.error).toHaveBeenLastCalledWith('Your answer did not get through', expect.objectContaining({ id: 'flow:gone-3' }));
    });

    it('leaves the notice about several also after one more came back alone', async () => {
      const page = await loadWindow();
      const [first, second, third] = [1, 2, 3].map((at) => kept(`gone-${at}`, 'back', { ask: `ask-${at}` }));
      page.hears(first, second);
      page.hears(first, second, third);
      expect(toast.error.mock.calls.map(([, { id }]) => id)).toEqual(['flow:back', 'flow:gone-3']);
      toast.toasts.mockReturnValue([{ id: 'flow:back' }, { id: 'flow:gone-3' }]);
      toast.dismiss.mockClear();
      const box = newBox();
      page.watchBox('gone-1', box);
      sight.get(box)!(true);
      expect(toast.dismiss.mock.calls).toEqual([['flow:gone-1'], ['flow:back']]);
      expect(toast.error).toHaveBeenLastCalledWith('Your answer did not get through', expect.objectContaining({ id: 'flow:gone-2' }));
    });
  });

  it('is not looked for when it went out and its question is over', async () => {
    const page = await loadWindow();
    page.sendAnswer(press);
    await later(100);
    page.hears(kept(answersSent()[0].body.id, 'sent'));
    page.hears();
    await later(60_000);
    expect(undone()).toEqual([]);
    expect(toast.success).toHaveBeenCalledOnce();
  });
});

describe('the cards of Needs you', () => {
  const card = (id: string, status: string, more = {}) => ({ id, status, metadata: { flowAsk: id }, resolvedAt: null, resolutionNote: null, ...more });
  const other = { id: 'other', status: 'open', metadata: {} };
  const snapshot = (...cards: object[]) => ({ cards }) as unknown as DashboardSnapshot;
  const state = (...answers: FlowAnswer[]): FlowState => ({ made: '2027-03-02T09:00:00Z', rev: 'r', answers });

  it('loses the question at the press, and has it again at Undo, before the server says so', async () => {
    const page = await loadWindow();
    const asked = snapshot(other, card(ask, 'open'), card('ask-13', 'open'));
    expect(page.withAnswers(asked, state())).toBe(asked);
    let heard = 0;
    const stop = page.subscribeAnswers(() => { heard += 1; });
    page.sendAnswer(press);
    expect(heard).toBeGreaterThan(0);
    const pressed = page.withAnswers(asked, state()).cards;
    expect(pressed.map(({ status }) => status)).toEqual(['open', 'done', 'open']);
    expect(pressed[1]).toMatchObject({ resolutionNote: 'Both\nSend a copy to Dana Reyes.', resolvedAt: new Date().toISOString() });
    await later(100);
    const sent = kept(answersSent()[0].body.id, 'waiting');
    const closed = snapshot(other, card(ask, 'done', { resolvedAt: sent.at, resolutionNote: 'Both' }), card('ask-13', 'open'));
    expect(page.withAnswers(closed, state(sent))).toBe(closed);
    toast.success.mock.calls[0][1].action.onAction();
    await later(100);
    expect(page.withAnswers(closed, state(sent)).cards[1]).toMatchObject({ status: 'open', resolutionNote: null, resolvedAt: null });
    expect(page.withAnswers(asked, state())).toBe(asked);
    stop();
  });

  it('puts a question back into Later when it was answered there', async () => {
    const page = await loadWindow();
    const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
    page.sendAnswer(press);
    await later(100);
    const sent = kept(answersSent()[0].body.id, 'waiting');
    toast.success.mock.calls[0][1].action.onAction();
    await later(100);
    const closed = (snoozedUntil: string | null) => snapshot(card(ask, 'done', { resolvedAt: sent.at, resolutionNote: 'Both', snoozedUntil }));
    const status = (until: string | null) => page.withAnswers(closed(until), state(sent)).cards[0].status;
    expect([day(2), day(-1), null].map(status)).toEqual(['snoozed', 'open', 'open']);
  });

  it('leaves alone what another window, a day or an older answer settled', async () => {
    const page = await loadWindow();
    const cards = snapshot(card(ask, 'done', { resolutionNote: 'Both' }), card('ask-13', 'open'), card('ask-14', 'snoozed'));
    // Closed and with no answer that is known here, opened again after a day, and came back
    const old = new Date(Date.now() - 25 * 3_600_000).toISOString();
    expect(page.withAnswers(cards, state(kept('two', 'sent', { ask: 'ask-13', at: old }), kept('three', 'back', { ask: 'ask-14' })))).toBe(cards);
    expect(page.withAnswers(cards, state(kept('four', 'waiting', { ask: 'ask-14' }))).cards[2]).toMatchObject({ status: 'done' });
    const none = snapshot(other);
    expect(page.withAnswers(none, state(kept('one', 'waiting')))).toBe(none);
  });
});
