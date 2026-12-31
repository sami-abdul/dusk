import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DashboardSnapshot, FlowAnswer, FlowList } from '@dusk/shared';
import { placeList, type Entry } from '@dusk/shared/flow';
import { flowShop } from '../../../../../packages/shared/src/__tests__/fixtures/flow-shop';
import { installSessionStorage } from '@/components/composer/__tests__/card-harness';
import { FluidProvider } from '@/lib/fluid-provider';
import { useSettled } from '@/hooks/useSettled';
import { fieldOf, writeNote } from '@/lib/flow-sending';
import { daysAgo, FlowCard, LostCard } from '../FlowCard';
import { FlowPage } from '../FlowPage';
import { useFlowList } from '../useFlowList';

vi.mock('../useFlowList', () => ({ useFlowList: vi.fn() }));
vi.mock('@/hooks/useSettled', () => ({ useSettled: vi.fn(() => () => true) }));

const NOW = Date.parse('2027-03-02T10:00:00Z');
const HOUR = 3_600_000;
const ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString();
const own = { snapshot: { cards: [], voiceStatus: { available: true }, subscriptions: [], workstreams: [] } as unknown as DashboardSnapshot, onSnapshot: () => undefined, keysEnabled: true };
const none = () => undefined;
const current = { late: false, failed: null, loading: false, again: none };
const words = (html: string) => html.replaceAll(/<[^>]+>/g, ' ').replaceAll('&#x27;', "'").replaceAll(/\s+/g, ' ');
const render = (page: React.ReactNode) => renderToStaticMarkup(<FluidProvider>{page}</FluidProvider>);

beforeEach(() => { installSessionStorage(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('the page', () => {
  function page(change: (list: FlowList) => FlowList = (list) => list, { made = ago(0.1), answers = [] as FlowAnswer[], failed = null as string | null, shown = true, unread = [] as { id: string; why: string }[] } = {}) {
    vi.mocked(useFlowList).mockReturnValue({ shown: shown ? { rev: 'r', list: placeList(change(flowShop(NOW))), unread, unreadCount: unread.length && 12 } : null, late: false, failed, loading: false, again: none });
    return render(<FlowPage state={{ made, rev: 'r', answers }} nowMs={NOW} own={own} />);
  }
  const tabs = (html: string) => ['Master documents', 'Planned to live', 'Open changes'].filter((name) => html.includes(name));

  it('says what is stuck and what waits for the person, and counts every point once', () => {
    const said = words(page());
    expect(said).toContain('11 points are stuck. 6 questions wait for you, the oldest for 9 days in Orders and returns .');
    expect(tabs(page())).toEqual(['Master documents', 'Planned to live', 'Open changes']);
  });

  it('has no tab for a view with nothing in it', () => {
    expect(tabs(page((list) => ({ ...list, changes: [] })))).toEqual(['Master documents', 'Planned to live']);
    expect(tabs(page((list) => ({ ...list, points: [], products: list.products.map(({ asks: _, ...product }) => ({ ...product, parts: [] })) })))).toEqual([]);
    expect(words(page((list) => ({ ...list, points: [], products: [], changes: [], groups: [] })))).toContain('The list has nothing in it.');
  });

  it.each([[0.9, false], [1.1, true], [-0.05, false], [-0.2, true]])('lets the time stand out for a list that is %s hours old: %s', (hours, late) => {
    expect(page(undefined, { made: ago(hours) }).includes('data-late')).toBe(late);
  });

  it('takes a day without an hour for that day', () => {
    expect(page(undefined, { made: '2027-03-02' })).not.toContain('data-late');
    expect(page(undefined, { made: '2027-02-28' })).toContain('data-late');
  });

  it('says that the list could not be read, with another try, and shows the one before', () => {
    const failed = 'Dusk does not answer.';
    const before = words(page(undefined, { failed }));
    expect(before).toContain('The newest list could not be read. Dusk does not answer. You see the one before. Try again');
    expect(before).toContain('points are stuck');
    expect(words(page(undefined, { failed, shown: false }))).toContain('The list could not be read. Dusk does not answer. Try again');
  });

  it('names the entries that were left out, each with its reason', () => {
    const html = page(undefined, { unread: [{ id: 'cart-99', why: 'It has no title.' }] });
    expect(words(html)).toContain('12 entries of the list could not be read:');
    expect(html).toContain('aria-label="cart-99: It has no title."');
  });

  it('has a line for what came back or was typed for something that is not asked any more, in every view and without one', () => {
    const back = (of: Partial<FlowAnswer>): FlowAnswer => ({ id: 'one', answer: 'Yes', at: ago(30), state: 'back', why: 'Nothing went out.', ...of });
    const lineOf = (html: string) => /data-flow-left[^>]*>(.*?)<\/p>/.exec(html)?.[1].replaceAll(/<[^>]+>/g, '').replaceAll(/\s+/g, ' ').trim();
    const nothing = (list: FlowList) => ({ ...list, points: [], products: [], changes: [], groups: [] });
    // What is still asked needs none
    writeNote('ask:ask-12?', 'Send a copy.');
    writeNote('entry:cart-17?Tests%20are%20red', 'Leave it.');
    expect(lineOf(page(undefined, { answers: [back({ ask: 'ask-14' }), back({ id: 'two', entry: 'cart-17', reason: 'Tests are red' })] }))).toBeUndefined();
    const gone = [back({ ask: 'ask-99' })];
    for (const change of [undefined, nothing, (list: FlowList) => ({ ...list, products: [], points: [] })]) {
      expect(lineOf(page(change, { answers: gone }))).toContain('Your answer did not get through. Its question is not in the list any more.');
    }
    expect(lineOf(page(undefined, { answers: [back({ ask: 'ask-99', unsure: true })] }))).toBe('Not sure it arrived. Its question is not in the list any more. See it');
    // One field that is fine, and one for a reason that is gone. The words that came back count once
    writeNote('entry:cart-17?Nobody%20has%20looked', 'Look at it.');
    writeNote('ask:ask-99?', 'Send Dana Reyes a copy.');
    expect(lineOf(page(undefined, { answers: gone }))).toBe('Your answer did not get through. Its question is not in the list any more. You wrote something for a question that is not in the list any more. See them');
    writeNote('ask:ask-98?', 'Ask Harbour Lane.', 'cart-17');
    expect(lineOf(page(undefined))).toBe('You wrote something for 3 questions that are not in the list any more. See them');
  });

  it('takes an answer that somebody gave in any window off what waits, and brings it back a day later', () => {
    const answer = (hours: number): FlowAnswer => ({ id: 'one', ask: 'ask-14', answer: 'The shop', at: ago(hours), state: 'sent' });
    expect(words(page(undefined, { answers: [answer(1)] }))).toContain('5 questions wait for you');
    expect(words(page(undefined, { answers: [answer(25)] }))).toContain('6 questions wait for you');
    expect(words(page(undefined, { answers: [{ ...answer(1), state: 'back', why: 'T3 did not take the answer.' }] }))).toContain('6 questions wait for you');
  });
});

describe('the card', () => {
  const list = placeList({ ...flowShop(NOW), threads: [{ name: 'lead', id: 'one' }] });
  const card = (entry: Entry, answer?: FlowAnswer, more: Partial<Parameters<typeof FlowCard>[0]> = {}) =>
    render(<FlowCard entry={entry} list={list} newest={list} reading={current} held={null} answer={answer} nowMs={NOW} own={own} phone={false} onClose={none} onAnswered={none} answerOf={none} {...more} />);
  const asked = list.entries.get('cart-12')!;
  const answers = (html: string) => [...html.matchAll(/data-flow-answer="([^"]+)"/g)].map(([, label]) => label.replaceAll('&#x27;', "'"));
  const given: FlowAnswer = { id: 'one', ask: 'ask-12', answer: 'Both', words: 'Send a copy.', at: ago(1), state: 'sent' };

  it('shows the question with its answers, what is wrong, where it is stuck and who gets the answer', () => {
    const html = card(asked);
    expect(answers(html)).toEqual(["The first payer's", 'Both', 'The buyer picks one at the last step, with the address of the first payer filled in already']);
    const said = words(html);
    expect(said).toContain('Whose address is on the bill?');
    expect(said).toContain('The test with two cards failed three times.');
    expect(said).toContain('Stuck for 8 days on the way to “Reviewed”.');
    expect(said).toContain('Your answer goes to the thread “lead”.');
    expect(html).toContain('Record a voice note');
    expect(html).not.toContain('Attach files');
  });

  it('shows what was answered in place of the buttons, and Undo until it is out', () => {
    const [sent, waiting] = [card(asked, given), card(asked, { ...given, state: 'waiting' })];
    for (const html of [sent, waiting]) {
      expect(answers(html)).toEqual([]);
      expect(words(html)).toContain('Your answer Both “Send a copy.”');
    }
    expect(sent).not.toContain('Undo');
    expect(waiting).toContain('Undo');
  });

  it('opens the question again when an answer came back, and says why', () => {
    const html = card(asked, { ...given, state: 'back', why: 'T3 did not take the answer.' });
    expect(answers(html)).toHaveLength(3);
    expect(words(html)).toContain('Your answer did not get through. T3 did not take the answer. Both “Send a copy.”');
  });

  it('opens the question again a day later, with what was answered', () => {
    const html = card(asked, { ...given, at: ago(25) });
    expect(answers(html)).toHaveLength(3);
    expect(words(html)).toContain('You answered this yesterday. It is still in the list. Both “Send a copy.”');
    expect(daysAgo(ago(72), NOW)).toBe('3 days ago');
  });

  it('says that an answer has nowhere to go where the list names no thread, without a button or a field', () => {
    const html = card(asked, undefined, { list: placeList({ ...flowShop(NOW), threads: [] }) });
    expect(words(html)).toContain('An answer has nowhere to go. The list names no thread for it.');
    expect(words(html)).toContain('Whose address is on the bill?');
    expect(answers(html)).toEqual([]);
    expect(html).not.toContain('<textarea');
  });

  it.each([
    ['gone', 'This is not in the list any more, so nothing can be sent. Your words stay here.', true],
    ['changed', 'This has changed in the list since you began to write. Show it as it is now', false],
  ] as const)('keeps the question and the field of somebody who types, and says what the list did: %s', (held, says, off) => {
    writeNote('ask:ask-12?', 'Send a copy.');
    const html = card(asked, undefined, { held });
    expect(words(html)).toContain(says);
    expect(words(html)).toContain('Whose address is on the bill?');
    expect(html).toMatch(/<textarea[^>]*>Send a copy\.<\/textarea>/);
    expect(/data-flow-answer="Both"[^>]* disabled|disabled=""[^>]*data-flow-answer="Both"/.test(html)).toBe(off);
  });

  it('keeps the field with its words also when the list names no thread any more', () => {
    writeNote('ask:ask-12?', 'Send a copy.');
    const html = card(asked, undefined, { list: placeList({ ...flowShop(NOW), threads: [] }) });
    expect(words(html)).toContain('The list names no thread for it, so nothing can be sent. Your words stay here.');
    expect(html).toMatch(/<textarea[^>]*>Send a copy\.<\/textarea>/);
    expect(answers(html)).toEqual([]);
  });

  it('keeps the field also when another computer answers meanwhile', () => {
    writeNote('ask:ask-12?', 'Send a copy.');
    const html = card(asked, given);
    expect(words(html)).toContain('This has an answer by now, so nothing can be sent. Your words stay here.');
    expect(html).toMatch(/<textarea[^>]*>Send a copy\.<\/textarea>/);
  });

  it('says that nobody knows whether an answer arrived, and not that it did not', () => {
    const html = card(asked, { ...given, state: 'back', unsure: true, why: 'T3 did not say whether it has your answer.' });
    expect(words(html)).toContain('Not sure it arrived. T3 did not say whether it has your answer. Both “Send a copy.”');
    expect(html).not.toContain('did not get through');
  });

  it('shows what came back where the list does not ask it any more', () => {
    const back = (of: Partial<FlowAnswer>): FlowAnswer => ({ id: 'one', answer: 'Both', at: ago(30), state: 'back', why: 'Nothing went out.', ...of });
    const answers = new Map([['ask:ask-99', back({ ask: 'ask-99', words: 'Send Dana Reyes a copy.' })], ['ask:ask-14', back({ ask: 'ask-14', answer: 'The shop' })]]);
    const said = words(render(<LostCard fields={['ask:ask-99?', 'ask:ask-14?']} list={list} answers={answers} phone={false} onShow={none} onDelete={none} onClose={none} />));
    expect(said).toContain('ask-99 is not in the list any more Your answer did not get through. Nothing went out. Both “Send Dana Reyes a copy.”');
    expect(said).toContain('A return is paid back in one day Your answer did not get through. Nothing went out. The shop Open the question');
    // Answered again from there
    const since = words(render(<LostCard fields={['ask:ask-14?']} list={list} answers={new Map([['ask:ask-14', back({ ask: 'ask-14', answer: 'The buyer', state: 'waiting' })]])} phone={false} onShow={none} onDelete={none} onClose={none} />));
    expect(since).toContain('You have answered it since. The buyer');
    // Nothing is left to delete
    expect(since).not.toContain('Delete');
  });

  it('shows all that its Delete takes, and says that nothing brings it back', () => {
    writeNote('ask:ask-14?', 'Harbour Lane pays its own.');
    const since: FlowAnswer = { id: 'two', ask: 'ask-14', answer: 'The buyer', at: ago(1), state: 'sent' };
    const said = words(render(<LostCard fields={['ask:ask-14?']} list={list} answers={new Map([['ask:ask-14', since]])} phone={false} onShow={none} onDelete={none} onClose={none} />));
    expect(said).toContain('You have answered it since. The buyer This is still in its field in this browser. “Harbour Lane pays its own.” Open the question Delete Only in this browser, and for good.');
  });

  it('gives a press on its buttons a moment again when a new list names another thread for them', () => {
    const stoodFor = (name: string, id = name) => {
      vi.mocked(useSettled).mockClear();
      const now = placeList({ ...flowShop(NOW), threads: [{ name, id }] });
      render(<FlowCard entry={now.entries.get('cart-12')!} list={now} newest={now} reading={current} held={null} answer={undefined} nowMs={NOW} own={own} phone={false} onClose={none} onAnswered={none} answerOf={none} />);
      return vi.mocked(useSettled).mock.calls[0][0];
    };
    expect(stoodFor('lead')).toBe(stoodFor('lead', 'next'));
    expect(stoodFor('lead')).not.toBe(stoodFor('night'));
  });

  it.each([
    ['another reason', list.entries.get('cart-14')!, 'What you write goes to the thread'],
    ['a question of an agent', asked, 'Whose address is on the bill?'],
  ])('keeps words for what stood there before out of the field, where there is now %s', (_, entry, now) => {
    const field = fieldOf({ entry: entry.id, reason: 'The bill is late' });
    writeNote(field, 'Ask Dana Reyes.');
    const back: FlowAnswer = { id: 'one', entry: entry.id, reason: 'The bill is late', answer: 'Yes', words: 'Ask Dana Reyes.', at: ago(1), state: 'back', why: 'This has changed since.' };
    const html = card(entry, entry.ask ? undefined : back, { answerOf: ({ ask }) => (ask ? undefined : back) });
    expect(words(html)).toContain('Your answer did not get through. This has changed since. It was for what stood here before. Yes “Ask Dana Reyes.”');
    expect(words(html)).toContain(now);
    expect(html).toMatch(/<textarea[^>]*><\/textarea>/);
    // The same for words that a refusal brought back, which no answer of the server shows
    expect(words(card(entry))).toContain('You wrote this for what stood here before. “Ask Dana Reyes.” Delete');
    // And for words that were typed for a question of an agent that is gone
    writeNote(field, '');
    writeNote('ask:ask-98?', 'Ask Harbour Lane.', entry.id);
    expect(words(card(entry))).toContain('You wrote this for what stood here before. “Ask Harbour Lane.” Delete');
  });

  it('offers the standard question of its reason, and words of the person for anything else', () => {
    expect(answers(card(list.entries.get('cart-17')!))).toEqual(['Repair and test again', 'Leave it for now']);
    const other = card(list.entries.get('cart-14')!);
    expect(answers(other)).toEqual([]);
    expect(words(other)).toContain('What you write goes to the thread “lead”.');
  });
});
