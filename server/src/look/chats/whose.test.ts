import { expect, it } from 'vitest';
import type { InboxCard } from '../../types.js';
import { whoseIs } from './whose.js';

it('goes by the groups as they are now, also for a card whose look began before', async () => {
  const group = { northwind: 'studio', contoso: 'studio' } as Record<string, string>;
  const hidden = new Set<string>();
  const whose = whoseIs({ workspaces: ['northwind', 'contoso'].map((id) => ({ id, commsFilePatterns: [id] })) } as never,
    { groupOf: () => (id: string | null) => group[id ?? ''] ?? null, hiddenGroups: () => new Set(hidden), getState: () => ({}) } as never)({ workspace: 'northwind', groupId: 'studio' } as InboxCard)!;
  expect(whose.mayAppear('Contoso launch')).toBe(true);
  group.contoso = 'contoso';
  await null;
  expect([whose.mayAppear('Contoso launch'), whose.mayAppear('Northwind launch'), whose.mayAppear('Lunch')]).toEqual([false, true, true]);
  hidden.add('studio');
  await null;
  expect([whose.mayAppear('Lunch'), whose.serves({ mode: 'automatic', workspaceIds: [] } as never)]).toEqual([false, false]);
});
