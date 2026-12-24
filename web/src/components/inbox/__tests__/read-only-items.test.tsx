import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CardDetail } from '@/components/inbox/CardDetail';
import { FluidProvider } from '@/lib/fluid-provider';
import type { DashboardSnapshot, InboxCard, TrackerItem } from '@/lib/types';

const NOW = '2026-12-20T03:00:00.000Z';
const item = (n: number, patch: Partial<TrackerItem> = {}): TrackerItem => ({
  id: `linear:${n}`, source: 'linear', workspace: 'tools', issueKey: `WEB-${n}`, title: `Item ${n}`, stateName: 'Todo', stateGroup: 'unstarted',
  priority: 'normal', assigneeName: 'Dana Reyes', ownerBucket: 'me', dueDate: '2026-12-20', isOverdue: false, isDueToday: true,
  url: `https://linear.app/northwind/issue/WEB-${n}`, projectName: null, updatedAt: NOW, ...patch,
});
const card = (items: TrackerItem[]) => ({
  id: 'card-1', fingerprint: 'fp-1', kind: 'tracker_triage', workspace: 'tools', priority: 'normal', basePriority: 'normal', score: 55, status: 'open',
  title: 'Tracker items due', summary: '', body: '', recommendedDefault: null, defaultDeadlinePkt: null, askMessageId: null, reversibleDefault: false,
  items: [], threadId: null, threadTitle: null, threadLink: null, sourceRef: 'tracker:tools', sender: 'Linear', channel: 'Linear', buriedTurns: 0,
  askCreatedAt: NOW, snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [],
  metadata: { trackerItemIds: items.map(({ id }) => id) }, updatedAt: NOW,
}) as unknown as InboxCard;
const render = (items: TrackerItem[]) => {
  const c = card(items);
  const snapshot = {
    syncedAt: NOW, hostName: 'studio', tailscaleUrl: '', workspaces: [{ id: 'tools', label: 'Tools' }],
    counts: { needsYou: 1, urgent: 0, buried: 0, brokenHealth: 0, healthIssues: 0, pendingDrafts: 0, dueTrackerMe: 0, waitingOnOthers: 0 },
    cards: [c], workstreams: [], projects: [], comms: [], health: [], subscriptions: [], trackers: items, rules: [], recentAudit: [],
    pushStatus: { enabled: false, subscriptionCount: 0, vapidPublicKey: null, quietHoursPkt: { start: 23, end: 8 } },
    voiceStatus: { available: false, model: 'none' },
  } as unknown as DashboardSnapshot;
  return renderToStaticMarkup(
    <FluidProvider>
      <CardDetail card={c} snapshot={snapshot} nowMs={Date.parse(NOW)} workspaceLabel={null} threadCount={1} threadFilterActive={false}
        onToggleThreadFilter={vi.fn()} keysEnabled={false} onSnapshot={vi.fn()} onOpenHealth={vi.fn()} />
    </FluidProvider>
  );
};
const row = (html: string, key: string) => html.split('<li ').map((part) => part.split('</li>')[0]).find((part) => part.includes(`>${key}<`)) ?? '';

describe('due items on an inbox card', () => {
  it('an item read with a sign-in is opened at its tracker, and offers no change that would be refused', () => {
    const html = render([item(1, { readOnly: true }), item(2, { readOnly: true, id: 'plane:p:2', source: 'plane', url: 'https://app.plane.so/northwind/browse/WEB-2' })]);
    expect(html).toContain('Due items. Change them in Linear and Plane.');
    expect(row(html, 'WEB-1')).toMatch(/<a [^>]*href="https:\/\/linear\.app\/northwind\/issue\/WEB-1"[^>]*aria-label="Open in Linear, WEB-1"/);
    expect(row(html, 'WEB-2')).toMatch(/<a [^>]*href="https:\/\/app\.plane\.so\/northwind\/browse\/WEB-2"[^>]*aria-label="Open in Plane, WEB-2"/);
    for (const key of ['WEB-1', 'WEB-2']) expect(row(html, key)).not.toContain('<button');
  });

  it('one read with a key keeps its buttons, also next to one that is only read', () => {
    const html = render([item(1), item(2, { readOnly: true })]);
    expect(html).toContain('Due items ready for one-tap triage');
    expect(row(html, 'WEB-1').match(/<button/g)).toHaveLength(2);
    expect(row(html, 'WEB-1')).not.toContain('Open in Linear');
    expect(row(html, 'WEB-2')).toContain('Open in Linear');
  });

  it.each([null, 'javascript:alert(1)'])('one without a usable link says where to change it, and offers nothing to press (%s)', (url) => {
    const html = render([item(1, { readOnly: true, url })]);
    expect(row(html, 'WEB-1')).not.toMatch(/<a |<button/);
    expect(html).toContain('Due items. Change them in Linear.');
  });
});
