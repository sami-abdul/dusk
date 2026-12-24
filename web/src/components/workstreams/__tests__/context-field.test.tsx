import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { find, installBrowser, mount, press, withData, wordsOf } from '@/components/comms/__tests__/harness';
import { ApiError } from '@/lib/api';
import { forgetTypedContext, typedContext } from '@/lib/work-context-typed';
import { ContextField, saveContexts, type ContextFieldProps } from '../ContextField';

const onSave = vi.fn<ContextFieldProps['onSave']>();
const [onAsked, onDone] = [vi.fn(), vi.fn()];
const field = (more: Partial<ContextFieldProps> = {}) => () =>
  ContextField({ kind: 'work', id: 'shop', name: 'Online shop', value: null, asked: false, onAsked, onSave, onDone, ...more });
type View = Awaited<ReturnType<typeof mount<ReturnType<typeof ContextField>>>>;
let view: View;

const shown = () => withData(view.now(), 'data-work-context')?.['data-work-context'];
const textarea = () => withData(view.now(), 'data-work-context-field');
const button = (words: string) => find(view.now(), (props) => props.onClick !== undefined && (props['aria-label'] ?? wordsOf(props.children)) === words);
const type = async (text: string) => press(textarea(), 'onChange', { target: { value: text } });
const leave = () => press(textarea(), 'onBlur');

beforeEach(async () => {
  installBrowser();
  // The focus went to something else on the page
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false, activeElement: {} }));
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.clearAllMocks();
  onSave.mockResolvedValue(null);
  view = await mount(field());
});
afterEach(async () => {
  await view.unmount();
  vi.unstubAllGlobals();
});

it('shows what a tool says until the person writes, and saves when they leave the field', async () => {
  await view.again(field({ about: 'The shop where people order coffee.' }));
  expect([shown(), wordsOf(view.now())]).toEqual(['empty', 'The shop where people order coffee.Add context']);
  await press(button('Add context'));
  expect(shown()).toBe('writing');
  expect(textarea()?.placeholder).toMatch(/^What is this about, and what belongs to it\? .+ reads this when it sorts your work\.$/);

  await type('  The new shop.\n\nTheo reviews.  ');
  expect(typedContext('work', 'shop')).toEqual({ text: '  The new shop.\n\nTheo reviews.  ', was: null });
  await leave();
  expect(onSave.mock.calls).toEqual([['The new shop.\n\nTheo reviews.', null]]);
  expect([typedContext('work', 'shop'), onDone.mock.calls.length]).toEqual([null, 1]);
  await view.again(field({ value: 'The new shop.\n\nTheo reviews.' }));
  expect([shown(), wordsOf(view.now())]).toEqual(['written', expect.stringContaining('The new shop.\n\nTheo reviews.')]);
});

it('sends nothing when nothing changed, and empties it on request', async () => {
  await view.again(field({ value: 'Old' }));
  await press(button('Edit context'));
  expect(textarea()?.value).toBe('Old');
  await leave();
  expect([onSave.mock.calls.length, onDone.mock.calls.length, shown()]).toEqual([0, 1, 'written']);
  await press(button('Edit context'));
  await type('   ');
  await leave();
  expect(onSave.mock.calls).toEqual([[null, 'Old']]);
});

it('keeps the words of somebody whose save failed, also after the panel or the page went away', async () => {
  onSave.mockResolvedValue(new ApiError('The server does not answer.', 502));
  await press(button('Add context'));
  await type('Mine');
  await leave();
  expect(wordsOf(withData(view.now(), 'data-work-context-failed'))).toBe('');
  expect([shown(), textarea()?.value, onDone.mock.calls.length]).toEqual(['writing', 'Mine', 0]);
  expect(find(view.now(), (props) => props.role === 'alert')).toBeTruthy();
  // Leaving it once more asks nothing again
  await leave();
  expect(onSave).toHaveBeenCalledTimes(1);

  await view.unmount();
  view = await mount(field({ value: 'Older' }));
  expect([shown(), textarea()?.value]).toEqual(['writing', 'Mine']);
  onSave.mockResolvedValue(null);
  await press(button('Save it'));
  expect(onSave.mock.calls.at(-1)).toEqual(['Mine', null]);
  expect([typedContext('work', 'shop'), onDone.mock.calls.length]).toEqual([null, 1]);
});

it('never writes over what another window saved meanwhile without asking', async () => {
  await view.again(field({ value: 'Old' }));
  await press(button('Edit context'));
  await type('Mine');
  onSave.mockResolvedValueOnce(new ApiError('Another window changed this text while you wrote.', 409));
  await leave();
  await view.again(field({ value: 'Theirs' }));
  const changed = () => find(view.now(), (props) => props['data-work-context-changed'] !== undefined);
  expect(wordsOf(changed()?.children)).toBe('Another window changed this while you wrote. It says there:TheirsKeep mineTake the other one');
  await press(button('Keep mine'));
  expect(onSave.mock.calls.at(-1)).toEqual(['Mine', 'Theirs']);

  await view.again(field({ value: 'Mine' }));
  await press(button('Edit context'));
  await type('Mine again');
  onSave.mockResolvedValueOnce(new ApiError('Another window changed this text while you wrote.', 409));
  await leave();
  await view.again(field({ value: null }));
  expect(wordsOf(changed()?.children)).toBe('Another window emptied this while you wrote.Keep mineLeave it empty');
  await press(button('Leave it empty'));
  expect([shown(), typedContext('work', 'shop'), onSave.mock.calls.length]).toEqual(['empty', null, 3]);
});

it('sends what was typed during a save after it, on top of what the server has by then', async () => {
  const answers: ((error: unknown) => void)[] = [];
  onSave.mockImplementation(() => new Promise((done) => { answers.push(done); }));
  await view.again(field({ value: 'Old' }));
  await press(button('Edit context'));
  await type('First');
  await act(async () => void (textarea()!.onBlur as () => void)());
  await type('First and more');
  await act(async () => void (textarea()!.onBlur as () => void)());
  expect(onSave.mock.calls).toEqual([['First', 'Old']]);
  await act(async () => answers[0](null));
  expect(onSave.mock.calls.at(-1)).toEqual(['First and more', 'First']);
  // Refused, it is still in sight and goes out on top of the first one
  await act(async () => answers[1](new ApiError('The server does not answer.', 502)));
  expect([shown(), textarea()?.value, typedContext('work', 'shop')]).toEqual(['writing', 'First and more', { text: 'First and more', was: 'First' }]);
  onSave.mockResolvedValue(null);
  await press(button('Save it'));
  expect(onSave.mock.calls.at(-1)).toEqual(['First and more', 'First']);
  expect([onSave.mock.calls.length, typedContext('work', 'shop'), onDone.mock.calls.length]).toEqual([3, null, 1]);
});

it('opens when the menu or a key asks for it, and saves when the window goes out of sight', async () => {
  await view.again(field({ asked: true }));
  expect([shown(), onAsked.mock.calls.length]).toEqual(['writing', 1]);
  await view.again(field());
  // Asked once more, the caret goes behind the last word before the next key is pressed
  const drawn = { style: {}, value: 'Half', focus: vi.fn(), setSelectionRange: vi.fn() };
  (textarea()!.ref as { current: unknown }).current = drawn;
  await view.again(field({ asked: true }));
  expect([drawn.focus.mock.calls.length, drawn.setSelectionRange.mock.calls]).toEqual([1, [[4, 4]]]);
  await view.again(field());
  await type('Half a sent');
  // Another tab: the field keeps the focus and gets no blur
  const page = document as unknown as { hidden: boolean; dispatchEvent: (event: Event) => void };
  Object.assign(page, { hidden: true, activeElement: drawn });
  await act(async () => page.dispatchEvent(new Event('visibilitychange')));
  expect(onSave.mock.calls).toEqual([['Half a sent', null]]);
  expect(shown()).toBe('writing');
});

it('waits for its own text when it opens again while that is on its way', async () => {
  const answers: ((error: unknown) => void)[] = [];
  onSave.mockImplementation(() => new Promise((done) => { answers.push(done); }));
  await press(button('Add context'));
  await type('Mine');
  await act(async () => void (textarea()!.onBlur as () => void)());
  await view.unmount();
  view = await mount(field({ value: 'Mine' }));
  expect([shown(), find(view.now(), (props) => props.role === 'alert')]).toEqual(['writing', null]);
  await act(async () => answers[0](null));
  expect([shown(), typedContext('work', 'shop')]).toEqual(['written', null]);

  // Somebody who types in it by then keeps the field, and saves on top of what the server took
  await press(button('Edit context'));
  await type('Mine too');
  await act(async () => void (textarea()!.onBlur as () => void)());
  await view.unmount();
  view = await mount(field({ value: 'Mine too' }));
  await type('Mine too, and');
  Object.assign(document, { activeElement: { dataset: { workContextField: textarea()!['data-work-context-field'] } } });
  await act(async () => answers[1](null));
  expect([onSave.mock.calls.length, shown()]).toEqual([2, 'writing']);
  Object.assign(document, { activeElement: {} });
  await act(async () => void (textarea()!.onBlur as () => void)());
  expect(onSave.mock.calls.at(-1)).toEqual(['Mine too, and', 'Mine too']);
  await act(async () => answers[2](null));
});

it('saves what the person was still typing when the field goes away', async () => {
  const answers: ((error: unknown) => void)[] = [];
  onSave.mockImplementation(() => new Promise((done) => { answers.push(done); }));
  await press(button('Add context'));
  await type('Half a sent');
  // As a window gets narrow, the panel stands in another place at once
  await view.again(field(), 'over the page');
  expect(onSave.mock.calls).toEqual([['Half a sent', null]]);
  expect([shown(), textarea()?.value, find(view.now(), (props) => props.role === 'alert')]).toEqual(['writing', 'Half a sent', null]);
  await act(async () => answers[0](null));
  await view.again(field({ value: 'Half a sent' }), 'over the page');
  expect([shown(), typedContext('work', 'shop')]).toEqual(['written', null]);

  // A field that says what it said before sends nothing, and keeps nothing as unsaved
  await press(button('Edit context'));
  await type('Half a sentence');
  await type('Half a sent');
  expect(typedContext('work', 'shop')).toBeNull();
  await view.unmount();
  expect(onSave).toHaveBeenCalledTimes(1);
});

it('says that it is saved when the field before it leaves the page only later', async () => {
  const answers: ((error: unknown) => void)[] = [];
  onSave.mockImplementation(() => new Promise((done) => { answers.push(done); }));
  await press(button('Add context'));
  await type('Half a sent');
  // As a window gets wide, the panel slides away while the one beside the list is there already
  const before = view;
  view = await mount(field());
  expect(find(view.now(), (props) => props.role === 'alert')).toBeTruthy();
  await before.unmount();
  expect(onSave.mock.calls).toEqual([['Half a sent', null]]);
  expect(find(view.now(), (props) => props.role === 'alert')).toBeNull();
  await act(async () => answers[0](null));
  await view.again(field({ value: 'Half a sent' }));
  expect([shown(), typedContext('work', 'shop')]).toEqual(['written', null]);
});

it('shows the last words of the field before it when these could not be saved', async () => {
  const answers: ((error: unknown) => void)[] = [];
  onSave.mockImplementation(() => new Promise((done) => { answers.push(done); }));
  await press(button('Add context'));
  await type('Half');
  const before = view;
  view = await mount(field());
  // Typed while the panel slides away, after the one beside the list was drawn
  await press(withData(before.now(), 'data-work-context-field'), 'onChange', { target: { value: 'Half a sentence' } });
  expect(textarea()?.value).toBe('Half');
  await before.unmount();
  expect(onSave.mock.calls).toEqual([['Half a sentence', null]]);
  await act(async () => answers[0](new ApiError('The server does not answer.', 502)));
  expect([textarea()?.value, find(view.now(), (props) => props.role === 'alert') !== null]).toEqual(['Half a sentence', true]);
  onSave.mockResolvedValue(null);
  await press(button('Save it'));
  expect(onSave.mock.calls.at(-1)).toEqual(['Half a sentence', null]);
});

it('saves what stands unsaved in it for somebody who leaves the page, and says what was refused', async () => {
  const answers: ((error: unknown) => void)[] = [];
  onSave.mockImplementation(() => new Promise((done) => { answers.push(done); }));
  /** Asks for it, answers with the next error and tells what came out. */
  const leaving = async (...errors: unknown[]) => {
    let refused: [string, unknown][] | 'still waits' = 'still waits';
    await act(async () => void saveContexts().then((all) => { refused = [...all]; }));
    for (const error of errors) {
      expect(refused).toBe('still waits');
      await act(async () => answers.at(-1)!(error));
    }
    return refused;
  };
  // Nothing is typed, so there is nothing to wait for
  expect([await leaving(), onSave.mock.calls.length]).toEqual([[], 0]);
  await press(button('Add context'));
  await type('Mine');
  await leave();
  // One that is on its way is not sent twice
  const [lost, changed] = [new ApiError('The server does not answer.', 502), new ApiError('Another window changed this text while you wrote.', 409)];
  expect([await leaving(lost), onSave.mock.calls.length]).toEqual([[['work:shop', lost]], 1]);
  // One that was refused goes out again
  expect([await leaving(lost), onSave.mock.calls.length, textarea()?.value]).toEqual([[['work:shop', lost]], 2, 'Mine']);
  expect([await leaving(changed), onSave.mock.calls.length]).toEqual([[['work:shop', changed]], 3]);
  // Which of two texts stays is for the person to say
  expect([await leaving(), onSave.mock.calls.length, typedContext('work', 'shop')?.text]).toEqual([[], 3, 'Mine']);
  await act(async () => void (button('Keep mine')!.onClick as () => void)());
  await act(async () => answers.at(-1)!(null));
  expect([await leaving(), onSave.mock.calls.length, typedContext('work', 'shop'), shown()]).toEqual([[], 4, null, 'empty']);

  // Also a text whose field is closed by now
  await press(button('Add context'));
  await type('More');
  await act(async () => void (textarea()!.onBlur as () => void)());
  await view.unmount();
  expect([await leaving(lost), onSave.mock.calls.length]).toEqual([[['work:shop', lost]], 5]);
  expect([await leaving(), onSave.mock.calls.length]).toEqual([[], 5]);
  forgetTypedContext('work', 'shop');
  view = await mount(field());
});
