import { expect, it } from 'vitest';
import page from '../../../../docs/shortcuts.md?raw';
import type { InboxCard } from '@/lib/types';
import { SHORTCUT_GROUPS, shortcutsFor } from '../ShortcutsModal';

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

it('the list leaves out the keys that do nothing on the open card', () => {
  const keysOn = (card: object) =>
    shortcutsFor({ status: 'open', kind: 'decision', source: 't3', items: [{}], metadata: {}, ...card } as unknown as InboxCard)
      .filter(({ title }) => ['Queue', 'Decisions', 'Reply'].includes(title))
      .map(({ title, items }) => `${title}: ${items.map(({ keys }) => keys.join(' ')).join(', ')}`);
  const reply = 'Reply: R /, ↵, ⇧↵, ↑, Esc, Hold Space';
  expect(shortcutsFor(null)).toBe(SHORTCUT_GROUPS);
  expect(keysOn({})).toEqual(['Queue: J ↓, K ↑, E, P, X, Z', 'Decisions: 1 … 9, D, O, H, ⇧D, ⌘↵', reply]);
  expect(keysOn({ kind: 'outbound_draft' })).toEqual(['Queue: J ↓, K ↑, E, P, X, Z', reply]);
  // A card that comes over a link, and one whose machine may only be read.
  expect(keysOn({ metadata: { environment: {} } })).toEqual(['Queue: J ↓, K ↑, E, P, X, Z', 'Reply: R /, Esc']);
  expect(keysOn({ metadata: { environment: { readOnly: true } } })).toEqual(['Queue: J ↓, K ↑, E, P, X, Z']);
  // An alert that closes by itself, one that a person may be done with, and a card that is closed.
  expect(keysOn({ source: 'health', metadata: { checkId: 'sub-auth:Gemini' } })).toEqual(['Queue: J ↓, K ↑, Z']);
  expect(keysOn({ source: 'health', metadata: { checkId: 'pick-tidying-plan' } })).toEqual(['Queue: J ↓, K ↑, E, Z']);
  expect(keysOn({ status: 'done' })).toEqual(['Queue: J ↓, K ↑, Z']);
});
