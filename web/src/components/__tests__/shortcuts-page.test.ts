import { expect, it } from 'vitest';
import page from '../../../../docs/shortcuts.md?raw';
import { emptyDraft } from '@/components/decision/logic';
import { draftStorageKey, writeCardDraft } from '@/lib/draft-store';
import type { InboxCard } from '@/lib/types';
import { SHORTCUT_GROUPS, inTwoStacks, shortcutsFor } from '../ShortcutsModal';

it('docs/shortcuts.md lists the same keys as the app', () => {
  const listed = page.split(/^## /m).slice(1).map((section) => ({
    title: section.slice(0, section.indexOf('\n')),
    items: [...section.matchAll(/^\| (`.+`) \| (.+) \|$/gm)].map(([, keys, label]) => ({
      keys: [...keys!.matchAll(/`([^`]+)`/g)].map(([, key]) => key),
      label,
    })),
  }));
  expect(listed).toEqual(SHORTCUT_GROUPS.map(({ title, items }) => ({ title, items: items.map(({ keys, label }) => ({ keys, label })) })));
});

const listOn = (card: object) =>
  shortcutsFor({ id: 'c', status: 'open', kind: 'decision', source: 't3', threadId: 't', items: [{}], metadata: {}, ...card } as unknown as InboxCard);

it('the list leaves out the keys that do nothing on the open card', () => {
  const keysOn = (card: object) =>
    listOn(card)
      .filter(({ title }) => ['Queue', 'Questions', 'Reply'].includes(title))
      .map(({ title, items }) => `${title}: ${items.map(({ keys }) => keys.join(' ')).join(', ')}`);
  const queue = 'Queue: J ↓, K ↑, E, P, X, Z';
  const questions = 'Questions: 1 … 9, D, O, H, ⇧D, ⌘↵';
  const reply = 'Reply: R /, ↵, ⇧↵, ↑, Esc, Hold Space';
  expect(shortcutsFor(null, true)).toEqual(SHORTCUT_GROUPS);
  const anywhere = (hasFlow: boolean) => shortcutsFor(null, hasFlow)[0]!.items.map(({ keys }) => keys.join(' '));
  expect(anywhere(true)).toEqual(['⌘K', '1 2 3 4 5', '6', 'T', '?', 'Esc']);
  expect(anywhere(false)).toEqual(['⌘K', '1 2 3 4 5', 'T', '?', 'Esc']);
  expect(keysOn({})).toEqual([queue, questions, reply]);
  // A question of Flow is answered with its buttons, and never closed or ranked
  expect(keysOn({ metadata: { flowAsk: 'ask-12' } })).toEqual(['Queue: J ↓, K ↑, Z', reply]);
  // Below a draft there is no question to decide.
  expect(keysOn({ kind: 'outbound_draft' })).toEqual([queue, reply]);
  // What T3 itself asks is answered in its form, with and without a link, or in T3.
  const asked = (kind: string) => keysOn({ metadata: { t3RuntimeRequest: { kind } } });
  expect(asked('user_input_request')).toEqual([queue]);
  expect(asked('secret_request')).toEqual([queue]);
  expect(asked('approval_request')).toEqual([queue]);
  expect(keysOn({ metadata: { environment: { request: true } } })).toEqual([queue]);
  // Nobody asks here, and what is typed starts an agent. Somebody's message is answered in Comms.
  const due = { kind: 'tracker_triage', source: undefined, metadata: { trackerItemIds: ['item-1'] } };
  expect(keysOn({ ...due, threadId: null })).toEqual([queue, reply]);
  expect(keysOn({ kind: 'linked_item', source: undefined, threadId: null, channel: 'GitHub' })).toEqual([queue, reply]);
  expect(keysOn({ kind: 'linked_item', source: undefined, threadId: null, channel: 'Slack', metadata: { commsId: 'comm-1' } })).toEqual([queue]);
  // From then on the card has what that agent asks.
  expect(keysOn({ ...due, request: {} })).toEqual([queue, reply]);
  expect(keysOn({ ...due, request: { ask: { kind: 'decision', status: 'open', threadId: 't', items: [{}], metadata: {} } } })).toEqual([queue, questions, reply]);
  // A card that comes over a link has them all, unless it is answered in T3. What was typed before stays in reach.
  expect(keysOn({ metadata: { environment: {} } })).toEqual([queue, questions, reply]);
  expect(keysOn({ metadata: { environment: { request: { kind: 'user_input' } } } })).toEqual([queue]);
  expect(keysOn({ metadata: { environment: { readOnly: true } } })).toEqual([queue]);
  writeCardDraft(draftStorageKey('typed'), JSON.stringify({ ...emptyDraft(null), note: 'Blue' }));
  expect(keysOn({ id: 'typed', metadata: { environment: { readOnly: true } } })).toEqual([queue, questions, reply]);
  // An alert that closes by itself, one that a person may be done with, and a card that is closed.
  expect(keysOn({ source: 'health', metadata: { checkId: 'sub-auth:Gemini' } })).toEqual(['Queue: J ↓, K ↑, Z']);
  expect(keysOn({ source: 'health', metadata: { checkId: 'pick-tidying-plan' } })).toEqual(['Queue: J ↓, K ↑, E, Z']);
  expect(keysOn({ status: 'done' })).toEqual(['Queue: J ↓, K ↑, Z']);
});

it('the list fills both sides, whatever it leaves out', () => {
  const sides = (groups: typeof SHORTCUT_GROUPS) => inTwoStacks(groups).map((side) => side.map(({ title }) => title).join(', '));
  expect(sides(SHORTCUT_GROUPS)).toEqual(['Anywhere, Queue, Workstreams', 'Comms, Questions, Reply, Image viewer']);
  expect(sides(listOn({ kind: 'outbound_draft' }))).toEqual(['Anywhere, Queue, Workstreams', 'Comms, Reply, Image viewer']);
  expect(sides(listOn({ source: 'health', metadata: { checkId: 'pick-tidying-plan' } }))).toEqual(['Anywhere, Queue', 'Workstreams, Comms, Image viewer']);
  expect(sides(listOn({ status: 'done' }))).toEqual(['Anywhere, Queue', 'Workstreams, Comms, Image viewer']);
});
