import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CommandPalette } from '@/components/CommandPalette';
import type { DashboardSnapshot } from '@/lib/types';

const site = { id: 'p-site', title: 'Northwind site', workspace: 'work', defaultProvider: null, defaultModel: null };

function palette(projects: DashboardSnapshot['projects']) {
  const snapshot = {
    workspaces: [{ id: 'work', label: 'Work' }],
    projects, cards: [], workstreams: [], comms: [], health: [], trackers: [], recentAudit: [],
  } as unknown as DashboardSnapshot;
  const nothing = () => {};
  return renderToStaticMarkup(
    <CommandPalette
      open
      onClose={nothing}
      snapshot={snapshot}
      onNavigate={nothing}
      onSelectCard={nothing}
      onSelectComms={nothing}
      onSyncNow={nothing}
      onOpenActivity={nothing}
      onNewWorkstream={nothing}
    />
  );
}

describe('the command palette', () => {
  it('offers a new thread only where Dusk knows a project', () => {
    expect(palette([site, { ...site, id: 'p-app' }])).toContain('data-palette-result="act_new_workstream"');
    // As on a computer without T3's history reader, the only source of projects.
    const none = palette([]);
    expect(none).not.toContain('new thread');
    expect(none).toContain('data-palette-result="act_sync"');
    expect(none).toContain('data-palette-result="act_history"');
  });

  it('says how many projects there are', () => {
    expect(palette([site, { ...site, id: 'p-app' }])).toContain('In one of your 2 T3 projects');
    expect(palette([site])).toContain('In your T3 project<');
  });

  it('describes a sync without a tool that only some computers have', () => {
    expect(palette([])).not.toMatch(/wattson|vault|t3-history/i);
  });
});
