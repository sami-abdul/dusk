import type { LinkedHttpResponse } from '../../linked-accounts/types.js';
import type { InboxCard } from '../../types.js';
import { MOST_HITS, type LookPlace, type PlacesFor } from '../../look/places.js';
import type { Account } from '../../look/chats/account.js';
import { whoseIs, type WhoseIs } from '../../look/chats/whose.js';

/** What the tests of chats, mails and notes share. Every name and text in them is made up. */

export const never = new AbortController().signal;
/** Two clients, and which of them a card belongs to. */
export const whose: WhoseIs = whoseIs(
  { workspaces: ['northwind', 'contoso'].map((id) => ({ id, commsFilePatterns: [id] })) } as never,
  { groupOf: () => (id: string | null) => id, hiddenGroups: () => new Set(['hidden']), getState: () => ({}) } as never,
);
export const cardOf = (workspace: string) => ({ workspace, groupId: workspace }) as InboxCard;
export const CARD = cardOf('northwind');

export const placeOf = (places: PlacesFor, card = CARD): LookPlace => places(card)[0];
export async function openFirst(place: LookPlace, words: string) {
  const { hits } = await place.search(words, never);
  return hits.length ? place.open(hits[0].key, never) : [];
}
export const most = MOST_HITS;

/** A connected account whose service gives these answers. `asked` holds each path, with its marks as a person reads them. */
export function accountOf(answer: (path: string, params: URLSearchParams, times: number) => unknown, own: Partial<Account['own']> = {}) {
  const asked: string[] = [];
  const one: Account & { asked: string[] } = {
    asked, generation: 1, route: { mode: 'automatic', workspaceIds: [] } as never, own: { addresses: ['me@studio.example'], names: ['Robin Vale'], ...own },
    async ask(path) {
      asked.push(decodeURIComponent(path));
      const [name, query] = path.split('?');
      const body = answer(name, new URLSearchParams(query), asked.filter((known) => known.startsWith(`${name}?`) || known === name).length);
      return body !== null && typeof body === 'object' && 'status' in body ? body as LinkedHttpResponse : { status: 200, body };
    },
    isRefused: ({ status }) => status === 401,
  };
  return one;
}
