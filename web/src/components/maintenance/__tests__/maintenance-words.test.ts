import { afterEach, expect, it, vi } from 'vitest';
import type { MaintenanceAnswer, MaintenanceChange, MaintenancePlan } from '@/lib/types';
import { changeWords, newsWords, planTrouble } from '../maintenance-words';

const change = (rest: Partial<MaintenanceChange>): MaintenanceChange => ({ id: 'c1', text: 'Put off until', until: null, name: null, to: null, state: 'done', why: null, ...rest });
const at = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString();

afterEach(() => vi.useRealTimers());

it('says until when in the time of the reader, and names the card after that', () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 24, 10) });
  const name = 'Review the checkout';
  expect(changeWords(change({ until: at(25, 9), name }))).toBe('Put off until tomorrow at 09:00: Review the checkout');
  // "Until today at 18:00" is no way to say it
  expect(changeWords(change({ until: at(24, 18), name }))).toBe('Put off until 18:00: Review the checkout');
  expect(changeWords(change({ text: 'Moved Agents to Security' }))).toBe('Moved Agents to Security');
  expect(changeWords(change({ text: 'Closed', name }))).toBe('Closed: Review the checkout');
});

it('says why nothing can be answered now and what helps, in the words of the server where it has some', () => {
  const plan = (state: MaintenancePlan['state'], line: string | null = null): MaintenancePlan => ({ state, name: state === 'none' ? null : 'Studio Max', provider: null, model: null, line });
  expect(planTrouble(plan('ready'))).toBeNull();
  expect(planTrouble(plan('none'))).toEqual({ title: 'Pick a plan first', line: 'One of your plans reads what you write here, and does it.', press: 'Pick a plan' });
  expect(planTrouble(plan('room', 'It has room again at 18:00.'))).toEqual({ title: 'Studio Max has no room now', line: 'It has room again at 18:00.', press: 'Pick another plan' });
  expect(planTrouble(plan('away', 'Tidying is off.'))).toEqual({ title: 'Studio Max cannot answer now', line: 'Tidying is off.', press: 'Open Settings' });
});

it('says in the notice that a task waits to be read, since the notice does not show it', () => {
  const asks: MaintenanceAnswer = {
    from: 'agent', id: 'a1', to: 'w1', at: '2026-12-24T09:00:00.000Z', state: 'ready', text: 'An agent in T3 would get your words and the task below. Shall it start?',
    task: 'Close NOR-1', done: [], agents: [], opens: [], question: { options: [{ id: 'yes', label: 'Yes, start it', hint: null }], picked: null, open: true },
  };
  expect(newsWords(asks)).toMatchObject({ line: 'An agent in T3 can start for you. Read its task first.', press: 'Answer' });
});
