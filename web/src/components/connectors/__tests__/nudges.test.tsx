import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ConnectorPublicItem, T3McpReuseEntry } from '@dusk/shared';
import { CardDetail } from '@/components/inbox/CardDetail';
import { byAttr, click } from '@/components/onboarding/__tests__/harness';
import { FluidProvider } from '@/lib/fluid-provider';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';
import { ConnectorNudgeChip, detectConnectorNudge } from '../ConnectorNudgeChip';
import { nudgeRules, settledConnectorIds, type ConnectorNudges } from '../useConnectorNudges';

const item = (id: string, name: string, regexSources: string[], patch: Partial<ConnectorPublicItem> = {}): ConnectorPublicItem => ({
  id, name, category: 'code_and_trackers', description: '', scopes: [], scopeDetails: [], sendPolicy: 'read_only',
  oauthConfigured: false, clientIdEnvVar: 'X', connectable: true, status: 'disconnected', accountLabel: null, grantedScopes: [],
  tokenExpiresAt: null, connectedAt: null, authMode: null,
  probe: { ok: null, checkedAt: null, latencyMs: null, error: null, label: '' },
  routing: { mode: 'all', workspaceIds: [], updatedAt: null },
  nudge: { mentionLabel: name, ctaLabel: `Connect ${name} (read-only)`, keywords: [], regexSources }, ...patch,
});

const catalog = [
  item('github', 'GitHub', ['\\bgithub\\.com\\b', '\\bgithub\\b', '\\bPR\\s*#\\d+\\b', '(unclosed']),
  item('linear', 'Linear', ['\\blinear\\.app\\b', '\\blinear\\b']),
  item('gmail', 'Gmail', ['\\bgmail\\b'], { sendPolicy: 'confirm_before_send', category: 'client_and_team_comms' }),
];

const reuse = (name: string, enabled: boolean): T3McpReuseEntry => ({
  name, transport: 'sse', endpointSummary: '', capabilities: [], status: 'available', source: 't3_api',
  connectorKey: `t3:${name}`, enabled, routing: { mode: 'all', workspaceIds: [], updatedAt: null }, updatedAt: null,
});

describe('connector suggestions', () => {
  it('follow the server catalog, skipping a pattern that does not compile', () => {
    const rules = nudgeRules(catalog);
    expect(rules.map((rule) => [rule.connectorId, rule.accessSummary, rule.patterns.length])).toEqual([
      ['github', 'read-only', 3], ['linear', 'read-only', 2], ['gmail', 'draft-only', 1],
    ]);
    expect(detectConnectorNudge('Please review PR #42 before the release', [], [], rules)?.connectorId).toBe('github');
  });

  it('name no tool that cannot be connected on this computer', () => {
    const rules = nudgeRules([item('gmail', 'Gmail', ['\\bgmail\\b'], { connectable: false }), item('slack', 'Slack', ['\\bslack\\b'])]);
    expect(detectConnectorNudge('Draft it in Gmail and tell them on Slack', [], [], rules)?.connectorId).toBe('slack');
  });

  it('know what people call a tool, and go on to the next one named when the first is settled', () => {
    const named = (text: string, connected: string[] = [], dismissed: string[] = []) => detectConnectorNudge(text, connected, dismissed)?.connectorId ?? null;
    expect(named('Please check LIN-428 before the afternoon release.')).toBe('linear');
    expect(named('Synced LIN-428 with GitHub PR #19 for review.', ['linear'])).toBe('github');
    expect(named('Synced LIN-428 with GitHub PR #19 for review.', ['linear'], ['github'])).toBeNull();
    expect(named('Reply draft waiting in Missive thread')).toBe('missive');
    // WhatsApp has no account to connect: on the Mac it is read from the desktop app.
    expect(named('Dana pinged on WhatsApp')).toBeNull();
    expect(named('Nothing relevant here at all')).toBeNull();
  });

  it('never suggest a connector that is connected, reused from T3 or set up through its settings file', () => {
    const overview = {
      connectors: [item('github', 'GitHub', [], { status: 'expired' }), item('gmail', 'Gmail', [])],
      t3Bridge: { available: true, servers: [reuse('slack', true), reuse('jira', false)] },
    };
    const settled = settledConnectorIds(overview, [{ id: 'connector:linear' }, { id: 'vault-connector:missive' }, { id: 'host:disk' }]);
    expect([...settled].sort()).toEqual(['github', 'linear', 'missive', 'slack']);
    const rules = nudgeRules(catalog);
    expect(detectConnectorNudge('GitHub and Linear', settled, [], rules)).toBeNull();
    expect(detectConnectorNudge('Draft it in Gmail', settled, ['gmail'], rules)).toBeNull();
    expect(detectConnectorNudge('Draft it in Gmail', settled, [], rules)?.connectorId).toBe('gmail');
  });

  it('hand connect and dismiss to their callbacks', async () => {
    const onConnect = vi.fn();
    const onDismiss = vi.fn();
    const match = detectConnectorNudge('see github.com', [], [], nudgeRules(catalog))!;
    const chip = ConnectorNudgeChip({ match, onConnect, onDismiss });
    const html = renderToStaticMarkup(chip);
    expect([html.includes('GitHub mentioned'), html.includes('Connect GitHub (read-only)')]).toEqual([true, true]);
    await click(byAttr(chip, 'data-connector-nudge-connect', 'github'));
    await click(byAttr(chip, 'data-connector-nudge-dismiss', 'github'));
    expect(onConnect).toHaveBeenCalledWith('github');
    expect(onDismiss).toHaveBeenCalledWith('github');
  });
});

describe('the suggestion in an inbox card', () => {
  const card = (patch: Partial<InboxCard> = {}): InboxCard => ({
    id: 'card-1', fingerprint: 'fp-1', kind: 'decision', workspace: 'ws-alpha', priority: 'normal', basePriority: 'normal',
    score: 50, status: 'open', title: 'Alpha: merge the release branch', summary: 'Can I merge PR #42?',
    body: 'NEEDS YOU\nNeeds operator: Can I merge PR #42 on GitHub?', recommendedDefault: null, defaultDeadlinePkt: null,
    askMessageId: 'ask-1', reversibleDefault: false, items: [], threadId: 'th-1', threadTitle: 'Alpha', threadLink: null,
    sourceRef: 't3:th-1', sender: 'Alpha', channel: 'T3 Thread', buriedTurns: 0, askCreatedAt: '2026-12-20T02:00:00.000Z',
    snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {},
    updatedAt: '2026-12-20T02:00:00.000Z', ...patch,
  });
  const snapshot = (cards: InboxCard[]) => ({
    syncedAt: '2026-12-20T03:00:00.000Z', hostName: 'synthetic-host', tailscaleUrl: 'https://synthetic.example.invalid',
    workspaces: [{ id: 'ws-alpha', label: 'Alpha' }],
    counts: { needsYou: 1, urgent: 0, buried: 0, brokenHealth: 0, healthIssues: 0, pendingDrafts: 0, dueTrackerMe: 0, waitingOnOthers: 0 },
    cards, workstreams: [], projects: [], comms: [], health: [], subscriptions: [], trackers: [], rules: [], recentAudit: [],
    pushStatus: { enabled: false, subscriptionCount: 0, vapidPublicKey: null, quietHoursPkt: { start: 23, end: 8 } },
    voiceStatus: { available: false, model: 'none' },
  }) as unknown as DashboardSnapshot;
  const nudges: ConnectorNudges = {
    match: (text) => detectConnectorNudge(text, [], [], nudgeRules(catalog)),
    dismiss: vi.fn(async () => undefined),
    busyId: null,
  };
  const render = (c: InboxCard, extra: { connectorNudges?: ConnectorNudges | null; onOpenConnectors?: () => void }) =>
    renderToStaticMarkup(
      <FluidProvider>
        <CardDetail card={c} snapshot={snapshot([c])} nowMs={Date.parse('2026-12-20T03:00:00.000Z')} workspaceLabel={null}
          threadCount={1} threadFilterActive={false} onToggleThreadFilter={vi.fn()} keysEnabled={false} onSnapshot={vi.fn()}
          onOpenHealth={vi.fn()} {...extra} />
      </FluidProvider>
    );

  it('sits in the dock under the conversation, so the conversation stays the first region', () => {
    const html = render(card(), { connectorNudges: nudges, onOpenConnectors: vi.fn() });
    expect(html).toContain('data-connector-nudge="github"');
    expect(html.indexOf('role="region"')).toBeLessThan(html.indexOf('data-detail-dock'));
    expect(html.indexOf('data-detail-dock')).toBeLessThan(html.indexOf('data-connector-nudge="github"'));
    expect(html.match(/data-connector-nudge="/g)).toHaveLength(1);
  });

  it('shows nothing on a closed card, or before the overview has loaded', () => {
    expect(render(card({ status: 'done' }), { connectorNudges: nudges, onOpenConnectors: vi.fn() })).not.toContain('data-connector-nudge=');
    expect(render(card(), { connectorNudges: null, onOpenConnectors: vi.fn() })).not.toContain('data-connector-nudge=');
    expect(render(card({ body: 'Pick a storage engine', summary: 'Pick one', title: 'Alpha' }), {
      connectorNudges: nudges, onOpenConnectors: vi.fn(),
    })).not.toContain('data-connector-nudge=');
  });
});
