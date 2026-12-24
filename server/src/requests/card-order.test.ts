import { describe, expect, it } from 'vitest';
import { personOffsetMs } from '../person-time.js';
import type { TrackerItem } from '../types.js';
import { cardOrderPrompt, cardOrderValidator, cardQuestion, orderOf, type CardReading } from './card-order.js';

/** Thursday morning, on the clock of the person. */
const NOW = Date.parse('2026-12-24T10:20:00Z') - personOffsetMs(Date.parse('2026-12-24T10:20:00Z'));
const wall = (iso: string | null) => (iso ? new Date(Date.parse(iso) + personOffsetMs(Date.parse(iso))).toISOString().slice(0, 16) : iso);
const REVIEW = { title: 'Review the search on the help page', channel: 'GitHub', priority: 'normal' as const };
const task = (n: number) => ({ issueKey: `NOR-${n}`, title: `Issue ${n}`, source: 'linear' }) as TrackerItem;
const read = (more: Partial<CardReading>): CardReading => ({ card: 'stays', until: '', priority: 'same', agent: false, words: '', ...more });

describe('The question about words on a card', () => {
  it('names the card, the person\'s clock and the days ahead, with what others wrote last', () => {
    const question = cardQuestion(REVIEW, [], 'defer this until Monday', NOW)!;
    expect(question).toMatchObject({ tasks: null, tool: 'GitHub', title: REVIEW.title, now: 'Thursday 2026-12-24 10:20', words: 'defer this until Monday' });
    expect(question.days.slice(0, 5)).toEqual(['Friday 2026-12-25', 'Saturday 2026-12-26', 'Sunday 2026-12-27', 'Monday 2026-12-28', 'Tuesday 2026-12-29']);
    const [rules, data] = cardOrderPrompt(question).split('\n');
    expect(rules).toContain('one thing at GitHub');
    expect(JSON.parse(data)).toEqual({ card: { title: REVIEW.title, priority: 'normal' }, now: question.now, days: question.days, person_writes: 'defer this until Monday' });
  });

  it('names the tasks of a card, and that only an agent changes them', () => {
    const question = cardQuestion({ ...REVIEW, channel: null }, [task(1), task(2)], 'mark both as done', NOW)!;
    expect(question).toMatchObject({ tasks: ['NOR-1 Issue 1', 'NOR-2 Issue 2'], tool: 'Linear' });
    expect(cardOrderPrompt(question)).toContain('They live in Linear, and only an agent can change them there.');
  });

  it('keeps links and keys here, and is not asked about long words', () => {
    const key = `sk-${'a1'.repeat(16)}`;
    expect(cardQuestion(REVIEW, [], `hide this, see https://example.test/a?b=1 and ${key}`, NOW)!.words).not.toMatch(/example\.test|sk-/);
    expect(cardQuestion(REVIEW, [], 'Read it. '.repeat(200), NOW)).toBeNull();
  });
});

describe('What an answer about words on a card comes to', () => {
  const words = 'Please “defer this” until Monday, and merge the other one';
  const order = (more: Partial<CardReading>) => orderOf({ words }, read(more), NOW);

  it('is a time by the person\'s clock', () => {
    const put = order({ card: 'put_off', until: '2026-12-28T09:00', words: '"defer this" until Monday', agent: true });
    expect(put).toMatchObject({ to: 'snoozed', priority: null, needsAgent: true });
    expect(wall(put!.until)).toBe('2026-12-28T09:00');
  });

  it('is nothing without words of the person that say so', () => {
    expect(order({ card: 'hide', words: '' })).toBeNull();
    expect(order({ card: 'hide', words: 'never show it again' })).toBeNull();
    expect(order({ card: 'close', words: '“”' })).toBeNull();
    expect(order({ card: 'close', words: 'merge the other one' })).toMatchObject({ to: 'done' });
  });

  it.each(['', 'Monday', '2026-12-24T10:00', '2026-02-30T09:00', '2028-01-01T09:00'])('is nothing when the time is %j', (until) => {
    expect(order({ card: 'put_off', until, words: 'defer this' })).toBeNull();
  });

  it('is nothing when the card stays as it is, and can be a priority alone', () => {
    expect(order({ words: 'merge the other one', agent: true })).toBeNull();
    expect(order({ priority: 'low', words: 'defer this' })).toEqual({ to: null, until: null, priority: 'low', needsAgent: false });
  });

  it('is refused when it holds anything else', () => {
    expect(cardOrderValidator.safeParse(read({})).success).toBe(true);
    expect(cardOrderValidator.safeParse({ ...read({}), card: 'delete' }).success).toBe(false);
    expect(cardOrderValidator.safeParse({ ...read({}), also: 'x' }).success).toBe(false);
  });
});
