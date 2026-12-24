import { expect, it } from 'vitest';
import page from '../../../../docs/shortcuts.md?raw';
import { SHORTCUT_GROUPS } from '../ShortcutsModal';

it('docs/shortcuts.md lists the same keys as the app', () => {
  const listed = page.split(/^## /m).slice(1).map((section) => ({
    title: section.slice(0, section.indexOf('\n')),
    items: [...section.matchAll(/^\| (`.+`) \| (.+) \|$/gm)].map(([, keys, label]) => ({
      keys: [...keys!.matchAll(/`([^`]+)`/g)].map(([, key]) => key),
      label,
    })),
  }));
  expect(listed).toEqual(SHORTCUT_GROUPS.map(({ title, items }) => ({ title, items })));
});
