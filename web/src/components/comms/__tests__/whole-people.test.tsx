import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useWholePeople } from '@/components/comms/useWholePeople';
import { commsApi } from '@/lib/comms-api';
import type { CommsPerson, CommsPersonConversation } from '@/lib/comms-people';
import { ago } from '@/lib/__tests__/comms-builders';
import type { CommsItem } from '@/lib/types';
import { installBrowser, mount } from './harness';

beforeEach(() => void installBrowser());
afterEach(() => vi.restoreAllMocks());

/** Mira wrote three times and was answered. The list carries the newest two. */
const mira = (count: number, away: boolean, olderConversations = 0): CommsPerson => ({
  id: 'person_mira', kind: 'person', name: 'Mira Holt', workspace: 'studio', lastActivityAt: ago(1), lastLine: null, next: 'them', waitingSince: ago(1), olderConversations,
  conversations: [1, 2, 3].slice(0, count).map((n): CommsPersonConversation => ({
    itemId: `mira-${n}`, kind: 'chat', channel: 'Slack', channelGroup: 'Slack', subject: null, account: null, lastActivityAt: ago(n), next: 'them', canSend: 'read_only',
    ...(away && { archived: true as const }),
  })),
});

it('reads the older conversations of someone again once their chat was put away', async () => {
  const item = {} as CommsItem;
  const read = vi.spyOn(commsApi, 'item').mockResolvedValue({ item, person: mira(3, false) });
  const listed = (away: boolean) => () => useWholePeople([mira(2, away, 1)]);
  const view = await mount(listed(false));
  const readAll = () => act(async () => view.now().readAll(view.now().everyone[0]!));
  const archived = () => view.now().everyone[0]!.conversations.map((conversation) => conversation.archived ?? false);
  await readAll();
  await readAll();
  expect([archived(), read.mock.calls.length]).toEqual([[false, false, false], 1]);

  // The server does not answer once. What was read before still shows, and nothing says that it failed
  await view.again(listed(true));
  read.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await readAll();
  expect([archived(), view.now().stateOf(view.now().everyone[0]!)]).toEqual([[true, true, false], 'ready']);

  read.mockResolvedValue({ item, person: mira(3, true) });
  await readAll();
  await readAll();
  expect([archived(), read.mock.calls.length]).toEqual([[true, true, true], 3]);
});
