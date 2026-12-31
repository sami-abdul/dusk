import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlowAnswer, FlowState } from '@dusk/shared';
import { installSessionStorage } from '@/components/composer/__tests__/card-harness';

const ask = 'ask-12';
const KEY = `ask:${ask}`;
const press = { ask, answer: 'Both', words: 'Send a copy to Dana Reyes.' };

/** What the server does with a press and with an Undo. */
let onAnswer: () => Promise<Response>;
let onUndo: () => Promise<Response>;
let calls: { url: string; body: { id: string } & Record<string, unknown> }[];
const says = (status: number, body: object) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const silent = () => Promise.reject(new TypeError('Failed to fetch'));
const answersSent = () => calls.filter(({ url }) => url === '/api/flow/answers');
const undone = () => calls.filter(({ url }) => url === '/api/flow/answers/undo');
let toast: Record<'success' | 'error' | 'warning' | 'dismiss', ReturnType<typeof vi.fn>>;
let opened: string[];

/** A page load, or another window: what it knows is only what the browser keeps. */
async function loadWindow() {
  vi.resetModules();
  vi.doMock('@/components/liquid-glass/glass-toast', () => ({ toast }));
  const sending = await import('../flow-sending');
  const { readCardDraft } = await import('../draft-store');
  sending.openQuestionsWith((key) => opened.push(key));
  const state = (...answers: FlowAnswer[]): FlowState => ({ made: '2027-03-02T09:00:00Z', rev: 'r', answers });
  return {
    ...sending,
    box: () => sending.draftNote(readCardDraft(sending.flowDraftKey(KEY))),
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
  toast = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() };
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
    page.writeNote(KEY, press.words);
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
    page.sendAnswer(press);
    await later(2500);
    onAnswer = says(200, { taken: true });
    await later(60_000);
    expect(answersSent().length).toBeGreaterThan(2);
    expect(new Set(answersSent().map(({ body }) => body.id)).size).toBe(1);
    expect(undone()).toEqual([]);
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('is taken back when nobody answers for long, and its words are in the box again', async () => {
    const page = await loadWindow();
    page.writeNote(KEY, press.words);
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
    page.writeNote(KEY, press.words);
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
    page.writeNote(KEY, press.words);
    onAnswer = says(409, { error: 'This has changed since. Look at it again.' });
    page.sendAnswer(press);
    await later(100);
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Nothing was sent', expect.objectContaining({ description: 'This has changed since. Look at it again.', action: expect.objectContaining({ label: 'Open' }) }));
    expect(page.box()).toBe(press.words);
    expect(page.now()).toBeUndefined();
    await later(60_000);
    expect(calls).toHaveLength(1);
    toast.error.mock.calls[0][1].action.onAction();
    expect(opened).toEqual([KEY]);
  });

  it('does not say that nothing was sent when it is signed out after a try that may have arrived', async () => {
    const page = await loadWindow();
    page.writeNote(KEY, press.words);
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
    page.writeNote(KEY, press.words);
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
    page.writeNote(KEY, press.words);
    page.sendAnswer(press);
    await later(100);
    page.writeNote(KEY, 'And one more thing.');
    toast.success.mock.calls[0][1].action.onAction();
    await later(100);
    expect(undone().map(({ body }) => body)).toEqual([{ id: answersSent()[0].body.id }]);
    expect(page.box()).toBe(`${press.words}\n\nAnd one more thing.`);
    expect(opened).toEqual([KEY]);
    expect(toast.dismiss).toHaveBeenCalled();
    // The state of the server may still show it for a moment
    expect(page.now(kept(answersSent()[0].body.id, 'waiting'))).toBeUndefined();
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
    closed.writeNote(KEY, press.words);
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
    one.writeNote(KEY, '');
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

  // The server shows no answer to a question that has changed since
  it('brings its words back also when its question changed before it went out', async () => {
    const page = await loadWindow();
    page.writeNote(KEY, press.words);
    page.sendAnswer(press);
    await later(100);
    page.hears(kept(answersSent()[0].body.id, 'waiting'));
    onUndo = says(200, { fate: 'back' });
    page.hears();
    await later(35_000);
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Your answer did not get through', expect.objectContaining({ description: 'This has changed since. Look at it again.' }));
    expect(page.box()).toBe(press.words);
    expect(page.now()).toBeUndefined();
    await later(60_000);
    expect(undone()).toHaveLength(1);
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
