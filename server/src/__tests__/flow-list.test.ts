import { describe, expect, it } from 'vitest';
import { flowReadingSchema } from '@dusk/shared/schemas';
import { FLOW_STATES } from '@dusk/shared/types';
import { checkFlow } from '../flow/check.js';

const made = '2027-03-02T09:00:00-08:00';
const base = { version: 1, made };
const product = { id: 'p', name: 'Shop', steps: ['Live'], parts: [{ id: 'a', name: 'Cart' }] };
const point = { id: 1, part: 'a', title: 'Postage', state: 'built' };
const ask = { id: 'why', question: 'Which address?' };
const group = { id: 'g', name: 'Small' };
const change = { id: 2, group: 'g', title: 'Orders' };

function read(extra: object = {}) {
  const result = checkFlow({ ...base, ...extra });
  if (typeof result === 'string') throw new Error(result);
  expect(flowReadingSchema.parse(result)).toEqual(result);
  return result;
}

describe('the list a program writes', () => {
  it.each([null, 1, [], {}, { ...base, version: '1' }, { version: 1 }, { ...base, made: 'yesterday' },
    { ...base, made: '2027-02-30' }])('refuses an unreadable header %#', value => {
    expect(typeof checkFlow(value)).toBe('string');
  });

  it('treats missing lists as empty, drops extra fields and changes revision for everything except made', () => {
    const empty = read();
    expect(empty.list).toEqual({ made, products: [], points: [], groups: [], changes: [], questions: [], threads: [] });
    expect(read({ made: '2027-03-03', extra: 'secret' }).rev).toBe(empty.rev);
    expect(read({ changesMade: made }).rev).not.toBe(empty.rev);
    expect(read({ points: [null] }).rev).not.toBe(empty.rev);
    expect(read({ from: 'Shop' }).rev).not.toBe(empty.rev);
    expect(read({ from: 'Shop' }).rev).toBe(read({ from: 'Shop' }).rev);
  });

  it.each([
    [{ ...point, id: null }, 'Postage'], [{ ...point, title: ' ' }, '1'], [{ ...point, state: 'new' }, '1'],
    [{ ...point, part: 'absent' }, '1'], [null, '?'],
  ] as const)('names one unread point %#', (bad, id) => {
    const result = read({ products: [product], points: [bad, point] });
    expect(result.unread.map(row => row.id)).toEqual([id]);
    expect(result.list.points).toHaveLength(1);
  });

  it.each([{ ...change, group: 'absent' }, { ...change, id: null }, { ...change, title: null }])(
    'keeps the next change after a bad one %#', bad => {
      const result = read({ groups: [group], changes: [bad, change] });
      expect(result.unread.map(row => row.id)).toEqual([bad.id ? '2' : 'Orders']);
      expect(result.list.changes).toHaveLength(1);
    });

  it('reads a text that was cut in the middle of an emoji', () => {
    const { points } = read({ products: [product], points: [{ ...point, title: 'Postage \ud83d', why: { reason: 'Red \ud83d' } }] }).list;
    expect(points[0]).toMatchObject({ title: 'Postage \ufffd', why: { reason: 'Red \ufffd' } });
    expect(() => encodeURIComponent(points[0].why!.reason!)).not.toThrow();
  });

  it('uses the part first and the product second, keeps all six states and checks the step at the right place', () => {
    const result = read({ products: [product, { id: 7 }], points: FLOW_STATES.map((state, id) => ({
      ...point, id, part: id ? 'a' : 'absent', product: 7, at: 'Live', state, number: 3.2,
    })) });
    expect(result.unreadCount).toBe(0);
    expect(result.list.points.map(p => p.state)).toEqual(FLOW_STATES);
    expect(result.list.points[0]).toEqual({ id: '0', product: '7', title: 'Postage', state: 'proven', number: '3.2' });
    expect(result.list.points[1]).toEqual({ ...point, id: '1', number: '3.2', at: 'Live' });
  });

  it('drops bad fields without losing entries or sending unknown fields to the page', () => {
    const answers = [null, {}, { label: 'A', recommended: true }, { label: 'A' }, { label: 'B', recommended: true }];
    const result = read({
      threads: JSON.parse('{" constructor ":"thread-1","__proto__":12,"bad":"two words","none":null}'),
      products: [{ ...product, steps: ['Live', 'Live', 4], secret: 1 }],
      points: [{ ...point, at: 'Other', since: 'no', link: 'http://example.test', why: { text: 'Wait', secret: 1 },
        ask: { ...ask, answers, since: 'no', to: ' constructor ', secret: 1 }, secret: 1 }],
      questions: [{ reason: 'Wait', question: 'Retry?', answers }], changesMade: 'later',
      groups: [group], changes: [{ ...change, gaveUp: true, link: 'https://example.test', since: made }],
    });
    expect(result.unreadCount).toBe(0);
    expect(result.list.threads).toEqual([{ name: 'constructor', id: 'thread-1' }, { name: '__proto__', id: '12' }]);
    expect(result.list.products).toEqual([product]);
    const kept = [{ label: 'A', recommended: true }, { label: 'B' }];
    expect(result.list.points).toEqual([{ ...point, id: '1', why: { text: 'Wait' }, ask: { ...ask, to: 'constructor', answers: kept } }]);
    expect(result.list.questions).toEqual([{ reason: 'Wait', question: 'Retry?', answers: kept }]);
    expect(result.list.changesMade).toBeUndefined();
    expect(result.list.changes).toEqual([{ ...change, id: '2', gaveUp: true, link: 'https://example.test', since: made }]);
  });

  it('counts each duplicate in its own list, sharing IDs across entries and across asks', () => {
    const result = read({
      products: [{ ...product, asks: [ask], parts: [{ id: 'a', asks: [ask] }] }, product, { id: 'constructor', parts: [{ id: 'a' }] }],
      groups: [group, group, { id: '__proto__' }],
      points: [{ ...point, ask }, { ...point, id: '1' }, { ...point, id: 'b', ask: { question: 'When?' } }],
      changes: [{ ...change, ask: { id: 'empty' } }, { ...change, id: 1 }, { ...change, id: 3, ask }],
    });
    expect(result.unread.map(row => row.id)).toEqual(['why', 'p', 'a', 'g', 'why', '1', '?', 'empty', '1', 'why']);
    expect(result.unreadCount).toBe(10);
    expect(result.list.products[0].asks).toHaveLength(1);
    expect(result.list.products[1].parts).toEqual([]);
    expect(result.list.points.map(p => p.id)).toEqual(['1', 'b']);
    expect(result.list.changes.map(c => c.id)).toEqual(['2', '3']);
    expect([...result.list.points, ...result.list.changes].every(row => !row.ask)).toBe(true);
  });

  it('limits the report without losing the total', () => {
    const result = read({ points: Array.from({ length: 500 }, (_, id) => ({ id })) });
    expect(result.unreadCount).toBe(500);
    expect(result.unread).toHaveLength(50);
    expect(result.unread.at(-1)?.id).toBe('49');
  });
});

it('accepts the documented example without omissions', async () => {
  const { readFile } = await import('node:fs/promises');
  const page = await readFile(new URL('../../../docs/flow.md', import.meta.url), 'utf8');
  const [settings, example] = page.split('```json').slice(1).map(block => JSON.parse(block.split('```')[0]));
  expect(settings).toEqual({ flowFile: '~/plans/flow.json' });
  const result = read(example);
  expect(result.unreadCount).toBe(0);
  expect(result.list.points).toHaveLength(3);
  expect(result.list.changes).toHaveLength(1);
  expect(result.list.threads).toEqual([{ name: 'lead', id: 'thread-shop' }]);
});
