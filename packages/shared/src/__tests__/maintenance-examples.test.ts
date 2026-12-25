import { describe, expect, it } from 'vitest';
import { maintenanceExamples, type ExampleList } from '../maintenance-examples.js';

type Work = ExampleList['workstreams'][number];
const repository = (name: string, rest: Partial<Work['places'][number]> = {}): Work['places'][number] =>
  ({ id: name, kind: 'repository', name, url: null, part: null, shared: false, ...rest });
const work = (id: string, groupId: string, name: string, rest: Partial<Work> = {}): Work =>
  ({ id, groupId, name, standing: 'quiet', pinned: false, places: [], ...rest });
const groups = [{ id: 'northwind', name: 'Northwind' }, { id: 'lumen', name: 'Lumen' }];
const shop = work('shop', 'northwind', 'Online shop', { standing: 'needs_you', places: [repository('northwind/shop-web'), repository('northwind/shop-api')] });
const prices = work('prices', 'northwind', 'Price list', { standing: 'needs_you' });
const billing = work('billing', 'lumen', 'Billing', { standing: 'needs_you' });

describe('examples for the maintenance agent', () => {
  it('are made from the person’s own workstreams, cards and groups', () => {
    expect(maintenanceExamples({ cards: ['Approve the release', 'Review the checkout'], workstreams: [billing, shop, prices], groups })).toEqual([
      'Move shop-api to Price list', 'Put “Review the checkout” off until tomorrow', 'What waits for me at Northwind?',
    ]);
  });

  it('move nothing that several workstreams share, and nothing into another group', () => {
    const shared = work('shop', 'northwind', 'Online shop', { places: [repository('northwind/shop-web'), repository('northwind/shop-api', { shared: true })] });
    expect(maintenanceExamples({ cards: [], workstreams: [shared, prices], groups })[0]).toBe('Pin Online shop to the top');
    expect(maintenanceExamples({ cards: [], workstreams: [shop, billing], groups })[0]).toBe('Pin Online shop to the top');
    expect(maintenanceExamples({ cards: [], workstreams: [{ ...shop, pinned: true }, billing], groups })[0]).toBe('Pin Billing to the top');
  });

  it('leave out names that are too long to read, or that hold marks', () => {
    const cards = ['Approve the release', 'A question with so many words that nobody reads the example to its end', 'Run `pnpm migrate`'];
    expect(maintenanceExamples({ cards, workstreams: [], groups })).toEqual(['Put “Approve the release” off until tomorrow', 'What should I do first?']);
  });

  it('are there on the first day too', () => {
    expect(maintenanceExamples({ cards: [], workstreams: [], groups: [] })).toEqual(['What should I do first?']);
  });
});
