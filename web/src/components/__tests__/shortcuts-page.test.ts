import { expect, it } from 'vitest';
import page from '../../../../docs/shortcuts.md?raw';
import { emptyDraft } from '@/components/decision/logic';
import { draftStorageKey, writeCardDraft } from '@/lib/draft-store';
import type { InboxCard, TrackerItem } from '@/lib/types';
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

const listOn = (card: object, trackers?: TrackerItem[]) =>
  shortcutsFor({ id: 'c', status: 'open', kind: 'decision', source: 't3', items: [{}], metadata: {}, ...card } as unknown as InboxCard, trackers);

it('the list leaves out the keys that do nothing on the open card', () => {
  const keysOn = (card: object, trackers?: TrackerItem[]) =>
    listOn(card, trackers)
      .filter(({ title }) => ['Queue', 'Decisions', 'Reply'].includes(title))
      .map(({ title, items }) => `${title}: ${items.map(({ keys }) => keys.join(' ')).join(', ')}`);
  const queue = 'Queue: J ↓, K ↑, E, P, X, Z';
  const decisions = 'Decisions: 1 … 9, D, O, H, ⇧D, ⌘↵';
  const reply = 'Reply: R /, ↵, ⇧↵, ↑, Esc, Hold Space';
  expect(shortcutsFor(null)).toBe(SHORTCUT_GROUPS);
  expect(keysOn({})).toEqual([queue, decisions, reply]);
  // Below these there is no question to decide: a draft, and items that have their own rows.
  expect(keysOn({ kind: 'outbound_draft' })).toEqual([queue, reply]);
  // A question of T3 itself is answered in its form, with and without a link, and a sign-in in T3. An approval still has the reply box.
  const asked = (kind: string) => keysOn({ metadata: { t3RuntimeRequest: { kind } } });
  expect(asked('user_input_request')).toEqual([queue]);
  expect(asked('secret_request')).toEqual([queue]);
  expect(asked('approval_request')).toEqual([queue, reply]);
  expect(keysOn({ metadata: { environment: { request: true } } })).toEqual([queue]);
  const triage = { kind: 'tracker_triage', metadata: { trackerItemIds: ['item-1'] } };
  expect(keysOn(triage, [{ id: 'item-1' } as TrackerItem])).toEqual([queue, reply]);
  expect(keysOn(triage, [{ id: 'item-2' } as TrackerItem])).toEqual([queue, decisions, reply]);
  // A card that comes over a link has them all, unless it is answered in T3. What was typed before stays in reach.
  expect(keysOn({ metadata: { environment: {} } })).toEqual([queue, decisions, reply]);
  expect(keysOn({ metadata: { environment: { request: { kind: 'user_input' } } } })).toEqual([queue]);
  expect(keysOn({ metadata: { environment: { readOnly: true } } })).toEqual([queue]);
  writeCardDraft(draftStorageKey('typed'), JSON.stringify({ ...emptyDraft(null), note: 'Blue' }));
  expect(keysOn({ id: 'typed', metadata: { environment: { readOnly: true } } })).toEqual([queue, decisions, reply]);
  // An alert that closes by itself, one that a person may be done with, and a card that is closed.
  expect(keysOn({ source: 'health', metadata: { checkId: 'sub-auth:Gemini' } })).toEqual(['Queue: J ↓, K ↑, Z']);
  expect(keysOn({ source: 'health', metadata: { checkId: 'pick-tidying-plan' } })).toEqual(['Queue: J ↓, K ↑, E, Z']);
  expect(keysOn({ status: 'done' })).toEqual(['Queue: J ↓, K ↑, Z']);
});

it('the list fills both sides, whatever it leaves out', () => {
  const sides = (groups: typeof SHORTCUT_GROUPS) => inTwoStacks(groups).map((side) => side.map(({ title }) => title).join(', '));
  expect(sides(SHORTCUT_GROUPS)).toEqual(['Anywhere, Queue, Workstreams', 'Comms, Decisions, Reply, Image viewer']);
  expect(sides(listOn({ kind: 'outbound_draft' }))).toEqual(['Anywhere, Queue, Workstreams', 'Comms, Reply, Image viewer']);
  expect(sides(listOn({ source: 'health', metadata: { checkId: 'pick-tidying-plan' } }))).toEqual(['Anywhere, Queue', 'Workstreams, Comms, Image viewer']);
  expect(sides(listOn({ status: 'done' }))).toEqual(['Anywhere, Queue', 'Workstreams, Comms, Image viewer']);
});
