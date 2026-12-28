import { expect, it } from 'vitest';
import type { InboxCard } from '../../types.js';
import { namesOfOthers, whoseIs } from './whose.js';

it('goes by the groups as they are now, also for a card whose look began before', async () => {
  const group = { northwind: 'studio', contoso: 'studio' } as Record<string, string>;
  const hidden = new Set<string>();
  const whose = whoseIs({ workspaces: ['northwind', 'contoso'].map((id) => ({ id, commsFilePatterns: [id] })) } as never,
    { groupOf: () => (id: string | null) => group[id ?? ''] ?? null, hiddenGroups: () => new Set(hidden), getState: () => ({}) } as never)({ workspace: 'northwind', groupId: 'studio' } as InboxCard)!;
  expect(whose.mayAppear(['Contoso launch'])).toBe(true);
  group.contoso = 'contoso';
  await null;
  expect([whose.mayAppear(['Contoso launch']), whose.mayAppear(['Northwind launch']), whose.mayAppear(['Lunch'])]).toEqual([false, true, true]);
  hidden.add('studio');
  await null;
  expect([whose.mayAppear(['Lunch']), whose.serves({ mode: 'automatic', workspaceIds: [] } as never)]).toEqual([false, false]);
});

const whose = whoseIs({ workspaces: [['northwind'], ['contoso'], ['studio'], ['whatsapp']].map(([id]) => ({ id, commsFilePatterns: [id] })) } as never,
  { groupOf: () => (id: string | null) => id, hiddenGroups: () => new Set(), getState: () => ({}) } as never);
/** On whose cards a conversation with these people may appear. The person has an address at a firm of their own, at a client and at a service that is open to all. */
function cardsOf(title: string, ...addresses: string[]): string[] {
  const { names, colleagues } = namesOfOthers(addresses.map((address) => ({ address, names: [] })), ['robin@studio.example', 'Robin@Contoso.example', 'robin@gmail.com']);
  return ['northwind', 'contoso', 'studio'].filter((workspace) => whose({ workspace, groupId: workspace } as InboxCard)!.mayAppear([...names, title], colleagues));
}

it.each([
  ['a client and a colleague, whose firm is a group of its own', 'Hours', ['kim@northwind.example', 'ada@studio.example', 'robin@studio.example'], ['northwind']],
  ['only people of a client where the person has an address', 'Hours', ['dana@contoso.example', 'robin@contoso.example'], ['contoso']],
  ['only colleagues, and a title that names a client', 'Contoso launch', ['ada@studio.example'], ['contoso']],
  ['people of two clients, one of them colleagues', 'Hours', ['kim@northwind.example', 'dana@contoso.example'], ['northwind']],
  ['a title of one client with somebody of another one', 'Contoso launch', ['kim@northwind.example'], []],
  ['somebody at a service that is open to all', 'Hours', ['contoso.sales@gmail.com', 'kim@northwind.example'], []],
])('knows whose a conversation is: %s', (_, title, addresses, cards) => {
  expect(cardsOf(title, ...addresses)).toEqual(cards);
});

it('says nothing about colleagues whose domain names no client', () => {
  const { names, colleagues } = namesOfOthers([{ address: 'ada@harbour.example', names: ['Ada'] }], ['robin@harbour.example']);
  expect([names, colleagues]).toEqual([[], ['ada@harbour.example', 'Ada']]);
  for (const workspace of ['northwind', 'contoso']) expect(whose({ workspace, groupId: workspace } as InboxCard)!.mayAppear([...names, 'Hours'], colleagues)).toBe(true);
});

it('lets everybody write in a chat of the card\'s client, and nobody of another client in one that names none', () => {
  const mayWrite = (chat: string, ...writer: string[]) => whose({ workspace: 'northwind', groupId: 'northwind' } as InboxCard)!.mayWrite([chat], writer);
  expect([mayWrite('northwind-shop', 'Dana Contoso'), mayWrite('shop', 'Dana Contoso'), mayWrite('shop', 'Dana Reyes', 'Dana Contoso'), mayWrite('shop', 'Dana Reyes'), mayWrite('Shop on WhatsApp', 'Kim Northwind')]).toEqual([true, false, false, true, true]);
});

it('keeps a conversation of two clients from both, and goes by the name of a tool only where nothing else says whose it is', () => {
  const on = (...names: string[]) => ['northwind', 'contoso', 'whatsapp'].filter((workspace) => whose({ workspace, groupId: workspace } as InboxCard)!.mayAppear(names));
  expect(on('northwind-contoso')).toEqual([]);
  expect(on('Northwind', 'Contoso')).toEqual([]);
  expect(on('Contoso on WhatsApp')).toEqual(['contoso']);
  expect(on('Kim on WhatsApp')).toEqual(['whatsapp']);
});
