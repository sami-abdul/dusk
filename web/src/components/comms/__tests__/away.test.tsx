import { act, type ComponentProps } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CommsView } from '@/components/CommsView';
import { Nobody } from '@/components/comms/states';
import { forgetAboutForTest } from '@/components/comms/useCommsAbout';
import { useStoredItems } from '@/components/comms/useStoredItems';
import { useWholePeople } from '@/components/comms/useWholePeople';
import { comeBack } from '@/components/onboarding/__tests__/harness';
import { ago, chat, DAY, NOW, snapshotOf } from '@/lib/__tests__/comms-builders';
import { errorWords } from '@/lib/comms-words';
import { reach } from '@/lib/reach';
import { installBrowser, mount } from './harness';

/** Dusk is stopped while Comms is open. What it could not read comes by itself once Dusk answers. */

const known = snapshotOf([chat({ id: 'dana', contact: 'Dana Reyes', channel: 'Slack', lines: [[30, 'them', 'Does Thursday work?']] })]);
const [dana] = known.people!;
// The page knows of an older conversation, and its messages are still to be read.
const older = { ...dana!.conversations[0]!, itemId: 'older', lastActivityAt: ago(4 * DAY), next: 'them' as const };
const snapshot = { ...known, people: [{ ...dana!, conversations: [...dana!.conversations, older] }] };
const about = `/api/comms/people/${encodeURIComponent(dana!.id)}/about`;

const http = vi.fn<typeof fetch>();
const reads = (path: string) => http.mock.calls.filter(([url]) => String(url) === path).length;
const screen = (more: Partial<ComponentProps<typeof CommsView>> = {}) => () =>
  CommsView({ snapshot, workspaceFilter: 'all', onSnapshot: () => {}, nowMs: NOW, ...more });
const empty = () =>
  Nobody({ tab: 'all', counts: { waiting_on_you: 0, drafts: 0, all: 0 }, anyone: false, workspaceLabel: null, inNeedsYou: 0, syncing: false, onTab: () => {} });

beforeEach(() => {
  vi.useFakeTimers();
  installBrowser();
  forgetAboutForTest();
  vi.stubGlobal('fetch', http);
  http.mockReset().mockRejectedValue(new TypeError('Failed to fetch'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each<[string, string, () => unknown]>([
  ['older messages', '/api/comms/items/older', screen()],
  ['what is known about the person', about, screen()],
  ['a conversation that a card named', '/api/comms/items/elsewhere', screen({ jumpRequest: { commsId: 'elsewhere', nonce: 1 } })],
  ['whether an account is connected', '/api/connectors/setup', empty],
])('reads %s again without a press', async (_, path, view) => {
  const page = await mount(view);
  await act(async () => vi.advanceTimersByTime(100));
  const before = reads(path);
  await comeBack();
  await act(async () => vi.advanceTimersByTime(100));
  await page.unmount();
  expect([before, reads(path)]).toEqual([1, 2]);
});

it('forgets that a conversation failed also when somebody else is open by then', async () => {
  const [conversation, person] = [older, { ...dana!, olderConversations: 1 }];
  const items = await mount(() => useStoredItems(new Map()));
  const people = await mount(() => useWholePeople([]));
  await act(async () => {
    items.now().read([conversation]);
    people.now().readAll(person);
  });
  const states = () => [items.now().stateOf([conversation.itemId]), people.now().stateOf(person)];
  expect(states()).toEqual(['failed', 'failed']);
  await comeBack();
  expect(states()).toEqual(['loading', 'loading']);
  await items.unmount();
  await people.unmount();
});

it('reads each conversation again that hung while Dusk came back', async () => {
  const drops: (() => void)[] = [];
  http.mockImplementation((url) => new Promise((_, lose) => {
    if (String(url).startsWith('/api/comms/')) drops.push(() => lose(new TypeError('Failed to fetch')));
  }));
  const conversations = ['older', 'oldest'].map((itemId) => ({ ...older, itemId }));
  const persons = ['dana', 'kim'].map((id) => ({ ...dana!, id, olderConversations: 1 }));
  const items = await mount(() => useStoredItems(new Map()));
  const people = await mount(() => useWholePeople([]));
  await act(async () => {
    items.now().read(conversations);
    for (const person of persons) people.now().readAll(person);
  });
  await comeBack();
  for (const drop of drops) await act(async () => drop());
  expect(drops).toHaveLength(4);
  expect([items.now().stateOf(['older', 'oldest']), ...persons.map((person) => people.now().stateOf(person))]).toEqual(['loading', 'loading', 'loading']);
  await items.unmount();
  await people.unmount();
});

it('says why a request got no answer', async () => {
  vi.stubGlobal('window', { location: { hostname: '127.0.0.1' } });
  const lost = await reach('/api/comms/items/dana').catch((error: unknown) => error);
  expect(errorWords(lost, '')).toMatch(/is not running\.$/);
  expect(errorWords(new TypeError('Failed to fetch'), '')).toMatch(/did not answer\.$/);
});
