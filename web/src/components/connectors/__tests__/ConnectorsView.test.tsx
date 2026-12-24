import { BRAND } from '@dusk/shared';
import { act, Children, isValidElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AutomationSettingsView,
  resetAutomationSettingsCoordinatorForTest,
} from '@/components/AutomationSettingsView';
import {
  ConnectorNudgeChip,
  ConnectorsView,
  detectConnectorNudge,
} from '@/components/connectors';
import { toggleRoute } from '@/components/connectors/ConnectorsView';
import { toast } from '@/components/liquid-glass/glass-toast';
import type { ConnectorsOverviewResponse } from '@/lib/connectors-api';
import { FluidProvider } from '@/lib/fluid-provider';
import type { DashboardSnapshot, WorkspaceDefinition } from '@/lib/types';

const WORKSPACES: WorkspaceDefinition[] = [
  {
    id: 'workspace-a',
    label: 'Primary Client',
    description: 'Primary client workstreams',
  },
  {
    id: 'workspace-b',
    label: 'Agency & Products',
    description: 'Services and products',
  },
];

const SAMPLE_OVERVIEW: ConnectorsOverviewResponse = {
  privacy: {
    diskSweepEnabled: false,
    encryptedTokenStore: true,
    storageCipher: 'AES-256-GCM',
    confirmBeforeSendRequired: true,
    zeroUnattendedExternalSends: true,
  },
  t3Bridge: {
    available: true,
    servers: [
      {
        name: 'linear',
        connectorKey: 't3:linear',
        transport: 'sse',
        endpointSummary: 'https://mcp.linear.app/sse',
        capabilities: ['issues', 'cycles'],
        status: 'available',
        source: 't3_api',
        enabled: true,
        routing: { mode: 'selected', workspaceIds: ['workspace-b'], updatedAt: '2026-12-20T10:00:00Z' },
        updatedAt: '2026-12-20T10:00:00Z',
      },
      {
        name: 'github-mcp',
        connectorKey: 't3:github-mcp',
        transport: 'http',
        endpointSummary: 'https://api.githubcopilot.com/mcp',
        capabilities: ['prs', 'repos'],
        status: 'available',
        source: 't3_api',
        enabled: false,
        routing: { mode: 'all', workspaceIds: [], updatedAt: null },
        updatedAt: null,
      },
    ],
  },
  connectors: [
    {
      id: 'github',
      name: 'GitHub',
      category: 'code_and_trackers',
      description: 'Pull requests and notifications.',
      scopes: ['read:user', 'notifications'],
      scopeDetails: [
        { scope: 'read:user', label: 'Read profile', access: 'read' },
        { scope: 'notifications', label: 'Read notifications', access: 'read' },
      ],
      sendPolicy: 'read_only',
      oauthConfigured: true,
      clientIdEnvVar: 'DUSK_OAUTH_GITHUB_CLIENT_ID',
      status: 'connected',
      accountLabel: 'dev@example.test',
      grantedScopes: ['read:user', 'notifications'],
      tokenExpiresAt: '2026-12-21T10:00:00Z',
      connectedAt: '2026-12-20T09:00:00Z',
      authMode: 'oauth_pkce',
      probe: {
        ok: true,
        checkedAt: '2026-12-20T10:00:00Z',
        latencyMs: 38,
        error: null,
        label: 'GitHub API /user',
      },
      routing: { mode: 'all', workspaceIds: [], updatedAt: null },
      nudge: {
        mentionLabel: 'GitHub',
        ctaLabel: 'Connect GitHub (read-only)',
        keywords: ['github'],
        regexSources: ['\\bgithub\\b'],
      },
    },
    {
      id: 'linear',
      name: 'Linear',
      category: 'code_and_trackers',
      description: 'Assigned Linear issues and cycles.',
      scopes: ['read'],
      scopeDetails: [{ scope: 'read', label: 'Read issues', access: 'read' }],
      sendPolicy: 'read_only',
      oauthConfigured: false,
      clientIdEnvVar: 'DUSK_OAUTH_LINEAR_CLIENT_ID',
      status: 'disconnected',
      accountLabel: null,
      grantedScopes: [],
      tokenExpiresAt: null,
      connectedAt: null,
      authMode: null,
      probe: { ok: null, checkedAt: null, latencyMs: null, error: null, label: 'Linear GraphQL' },
      routing: { mode: 'all', workspaceIds: [], updatedAt: null },
      nudge: {
        mentionLabel: 'Linear',
        ctaLabel: 'Connect Linear (read-only)',
        keywords: ['linear'],
        regexSources: ['\\blinear\\b'],
      },
    },
    {
      id: 'gmail',
      name: 'Gmail',
      category: 'client_and_team_comms',
      description: 'Read threads and prepare drafts. Human confirmation required before send.',
      scopes: ['gmail.readonly', 'gmail.compose'],
      scopeDetails: [
        { scope: 'gmail.readonly', label: 'Read threads', access: 'read' },
        { scope: 'gmail.compose', label: 'Draft replies only', access: 'draft' },
      ],
      sendPolicy: 'confirm_before_send',
      oauthConfigured: true,
      clientIdEnvVar: 'DUSK_OAUTH_GMAIL_CLIENT_ID',
      status: 'expired',
      accountLabel: 'ops@example.test',
      grantedScopes: ['gmail.readonly'],
      tokenExpiresAt: '2026-12-19T00:00:00Z',
      connectedAt: '2026-12-18T00:00:00Z',
      authMode: 'oauth_pkce',
      probe: {
        ok: false,
        checkedAt: '2026-12-20T10:00:00Z',
        latencyMs: 120,
        error: 'Gmail session expired.',
        label: 'Gmail API /profile',
      },
      routing: { mode: 'selected', workspaceIds: ['workspace-a'], updatedAt: '2026-12-20T09:00:00Z' },
      nudge: {
        mentionLabel: 'Gmail',
        ctaLabel: 'Connect Gmail (draft-only)',
        keywords: ['gmail'],
        regexSources: ['\\bgmail\\b'],
      },
    },
  ],
  remoteMcps: [
    {
      id: 'rmcp_1',
      name: 'Acme Imported MCP',
      transport: 'sse',
      endpoint: 'https://mcp.acme.example/sse',
      source: 'imported_mcp',
      oauthIssuer: null,
      oauthAuthorizationEndpoint: null,
      oauthTokenEndpoint: null,
      oauthScopes: [],
      requiresAuth: true,
      status: 'needs_auth',
      redactedSecretsCount: 3,
      enabled: true,
      routing: { mode: 'all', workspaceIds: [], updatedAt: null },
      createdAt: '2026-12-20T10:00:00Z',
      updatedAt: '2026-12-20T10:00:00Z',
    },
  ],
  dismissedNudges: ['jira'],
  healthAlerts: [
    {
      id: 'chev_1',
      fingerprint: 'connector_auth_recovery:gmail',
      connectorId: 'gmail',
      connectorName: 'Gmail',
      kind: 'connector_alert',
      priority: 'high',
      status: 'open',
      title: 'Reconnect Gmail',
      summary: 'Gmail session expired. Sign in again to resume syncing.',
      reason: 'token_expired',
      createdAt: '2026-12-20T10:00:00Z',
      updatedAt: '2026-12-20T10:00:00Z',
      actionLabel: 'Reconnect Gmail',
      actionConnectorId: 'gmail',
    },
  ],
};

type Props = Record<string, unknown> & {
  children?: ReactNode;
  onClick?: () => void;
  onChange?: (e: { target: { value?: string; checked?: boolean } }) => void;
};

function findPropNode(key: string, value: unknown, node: ReactNode): Props | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<Props>(child)) continue;
    if (child.props[key] === value) return child.props;
    const hit = findPropNode(key, value, child.props.children);
    if (hit) return hit;
  }
  return undefined;
}

describe('ConnectorNudgeChip and detectConnectorNudge', () => {
  it('detects contextual tool mentions while skipping connected and dismissed connectors', () => {
    const linearHit = detectConnectorNudge(
      'Please check LIN-428 before the afternoon release.',
      [],
      []
    );
    expect(linearHit).not.toBeNull();
    expect(linearHit?.connectorId).toBe('linear');
    expect(linearHit?.chipLabel).toBe('Linear mentioned · Connect Linear (read-only)');

    // Skips already-connected connector and falls through to next mention
    const fallbackHit = detectConnectorNudge(
      'Synced LIN-428 with GitHub PR #19 for review.',
      ['linear'],
      []
    );
    expect(fallbackHit?.connectorId).toBe('github');

    // Skips dismissed connector
    const dismissedHit = detectConnectorNudge(
      'Synced LIN-428 with GitHub PR #19 for review.',
      ['linear'],
      ['github']
    );
    expect(dismissedHit).toBeNull();

    // Detects Comms mentions
    expect(detectConnectorNudge('Reply draft waiting in Missive thread', [], [])?.connectorId).toBe(
      'missive'
    );
    expect(detectConnectorNudge('Check the Gmail inbox for invoice', [], [])?.connectorId).toBe(
      'gmail'
    );
    // WhatsApp has no account to connect: on the Mac it is read from the desktop app.
    expect(detectConnectorNudge('Client pinged on WhatsApp', [], [])).toBeNull();
    expect(detectConnectorNudge('Nothing relevant here at all', [], [])).toBeNull();
  });

  it('renders subtle dismissible chip and invokes onConnect and onDismiss', () => {
    const match = detectConnectorNudge('Linear issue LIN-99 is blocked', [], [])!;
    const onConnect = vi.fn();
    const onDismiss = vi.fn();

    const tree = ConnectorNudgeChip({ match, onConnect, onDismiss });
    const html = renderToStaticMarkup(tree);
    expect(html).toContain('data-connector-nudge="linear"');
    expect(html).toContain('Linear mentioned');
    expect(html).toContain('Connect Linear (read-only)');

    const connectBtn = findPropNode('data-connector-nudge-connect', 'linear', tree);
    const dismissBtn = findPropNode('data-connector-nudge-dismiss', 'linear', tree);
    expect(connectBtn).toBeDefined();
    expect(dismissBtn).toBeDefined();

    connectBtn?.onClick?.();
    dismissBtn?.onClick?.();
    expect(onConnect).toHaveBeenCalledWith('linear');
    expect(onDismiss).toHaveBeenCalledWith('linear');
  });
});

describe('ConnectorsView', () => {
  const http = vi.fn<typeof fetch>();
  let root: Root | undefined;
  let capturedView: ReactNode;

  beforeEach(() => {
    vi.stubGlobal('fetch', http);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', {
      HTMLIFrameElement: class {},
      location: { origin: 'http://127.0.0.1:8470' },
      addEventListener() {},
      removeEventListener() {},
      open: vi.fn(),
    });
    vi.spyOn(toast, 'success').mockReturnValue('ok');
    vi.spyOn(toast, 'error').mockReturnValue('err');
  });

  afterEach(async () => {
    if (root) await act(async () => root?.unmount());
    root = undefined;
    resetAutomationSettingsCoordinatorForTest();
    http.mockReset();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function mountView(initialOverview: ConnectorsOverviewResponse | null = SAMPLE_OVERVIEW) {
    function Capture() {
      capturedView = ConnectorsView({ workspaces: WORKSPACES, initialOverview });
      return null;
    }
    root = createRoot({
      nodeType: 1,
      tagName: 'DIV',
      ownerDocument: new EventTarget(),
      addEventListener() {},
    } as unknown as HTMLElement);
    await act(async () => root!.render(<Capture />));
  }

  it('shows each service logo and how a connected account was connected', () => {
    const overview = {
      ...SAMPLE_OVERVIEW,
      connectors: SAMPLE_OVERVIEW.connectors.map((c) =>
        c.id === 'github' ? { ...c, authMode: 'gh_cli' as const, accountLabel: 'octocat' } : c
      ),
    };
    const html = renderToStaticMarkup(
      <FluidProvider>
        <ConnectorsView workspaces={WORKSPACES} initialOverview={overview} />
      </FluidProvider>
    );
    expect(html).toContain('data-logo="github"');
    expect(html).toContain('through the GitHub CLI');
    expect(html).not.toContain('Picked in setup');
  });

  it('labels a local demo connection so it never passes for a linked account', () => {
    const overview: ConnectorsOverviewResponse = {
      ...SAMPLE_OVERVIEW,
      connectors: SAMPLE_OVERVIEW.connectors.map((c) =>
        c.id === 'github' ? { ...c, authMode: 'local_demo' as const } : c
      ),
    };
    const html = renderToStaticMarkup(
      <FluidProvider>
        <ConnectorsView workspaces={WORKSPACES} initialOverview={overview} />
      </FluidProvider>
    );
    expect(html).toContain('data-local-demo="github"');
    expect(html).toContain('Local demo, not linked to GitHub');
    expect(html.match(/data-local-demo=/g)).toHaveLength(1);
  });

  it('renders Privacy Trust Banner, Tier A T3 MCP reuse, Tier B Code & Comms cards, expired recovery alert, and Tier C MCPs', () => {
    const html = renderToStaticMarkup(
      <FluidProvider>
        <ConnectorsView workspaces={WORKSPACES} initialOverview={SAMPLE_OVERVIEW} />
      </FluidProvider>
    );

    // Privacy Trust Banner
    expect(html).toContain('data-connectors-privacy-banner');
    expect(html).toContain('Zero silent disk sweeps');
    expect(html).toContain('Encrypted local vault (AES-256-GCM)');
    expect(html).toContain('Confirm before send');

    // Deduplicated expired-token recovery alert
    expect(html).toContain('data-connector-recovery-alert="gmail"');
    expect(html).toContain('Reconnect Gmail');

    // Section 1: Tier A
    expect(html).toContain('Already in your T3');
    expect(html).toContain('data-t3-mcp-row="linear"');
    expect(html).toContain('data-t3-mcp-row="github-mcp"');
    expect(html).toContain('https://mcp.linear.app/sse');

    // Section 2: Tier B Code & Trackers and Client & Team Comms
    expect(html).toContain('Code &amp; Trackers');
    expect(html).toContain('Client &amp; Team Comms');
    expect(html).toContain('data-connector-row="github"');
    expect(html).toContain('Live · 38ms');
    expect(html).toContain('data-send-policy-pill="read_only"');
    expect(html).toContain('data-send-policy-pill="confirm_before_send"');
    expect(html).toContain('data-connector-row="gmail"');
    expect(html).toContain('Sign-in expired');

    // Section 3: Tier C Remote & Imported MCPs
    expect(html).toContain('Remote &amp; Imported MCPs');
    expect(html).toContain('Acme Imported MCP');
    expect(html).toContain('3 secrets stripped');
    expect(html).toContain('Needs OAuth sign-in');
  });

  it('handles Tier A 1-tap toggle and Tier C Import MCP preview -> redaction notice -> consent confirm flow', async () => {
    await mountView(SAMPLE_OVERVIEW);

    // Toggle Tier A github-mcp ON
    http
      .mockResolvedValueOnce(
        Response.json({
          ok: true,
          server: { ...SAMPLE_OVERVIEW.t3Bridge.servers[1], enabled: true },
        })
      )
      .mockResolvedValueOnce(Response.json(SAMPLE_OVERVIEW));

    const toggleBtn = findPropNode('data-t3-mcp-toggle', 'github-mcp', capturedView);
    expect(toggleBtn).toBeDefined();
    await act(async () => {
      toggleBtn?.onClick?.();
    });
    expect(http).toHaveBeenCalledWith(
      '/api/connectors/t3-mcp/github-mcp/toggle',
      expect.objectContaining({ method: 'POST' })
    );

    // Open Import MCP file modal
    const openImportBtn = findPropNode('data-open-import-mcp', true, capturedView);
    expect(openImportBtn).toBeDefined();
    await act(async () => {
      openImportBtn?.onClick?.();
    });

    const modalHtml = renderToStaticMarkup(<FluidProvider>{capturedView}</FluidProvider>);
    expect(modalHtml).toContain('data-import-mcp-modal');
    expect(modalHtml).toContain('Import MCP file (names &amp; endpoints only)');

    // Paste JSON and trigger preview
    const textarea = findPropNode('id', 'mcp-import-json', capturedView);
    await act(async () => {
      textarea?.onChange?.({
        target: {
          value: JSON.stringify({
            mcpServers: {
              plane: { url: 'https://mcp.plane.so/sse', headers: { Authorization: 'Bearer secret' } },
            },
          }),
        },
      });
    });

    http.mockResolvedValueOnce(
      Response.json({
        ok: true,
        servers: [
          {
            name: 'plane',
            transport: 'sse',
            endpoint: 'https://mcp.plane.so/sse',
            redactedSecretsCount: 1,
            redactedCategories: ['HTTP headers'],
            requiresAuth: true,
            authGuidance: 'Endpoint imported without credentials.',
          },
        ],
        redactedSecretsCount: 1,
        redactedCategories: ['HTTP headers'],
        notice: `${BRAND.name} stripped 1 credential/env/header field.`,
        warnings: [],
      })
    );

    const previewBtn = findPropNode('data-import-preview-btn', true, capturedView);
    await act(async () => {
      previewBtn?.onClick?.();
    });

    const previewHtml = renderToStaticMarkup(<FluidProvider>{capturedView}</FluidProvider>);
    expect(previewHtml).toContain('data-import-preview-results');
    expect(previewHtml).toContain('1 credential field stripped');
    expect(previewHtml).toContain('https://mcp.plane.so/sse');

    // Check explicit consent checkbox and confirm import
    const consentBox = findPropNode('data-import-consent-checkbox', true, capturedView);
    await act(async () => {
      consentBox?.onChange?.({ target: { checked: true } });
    });

    http
      .mockResolvedValueOnce(Response.json({ ok: true, imported: [SAMPLE_OVERVIEW.remoteMcps[0]] }))
      .mockResolvedValueOnce(Response.json(SAMPLE_OVERVIEW));

    const confirmBtn = findPropNode('data-import-confirm-btn', true, capturedView);
    await act(async () => {
      confirmBtn?.onClick?.();
    });

    expect(http).toHaveBeenCalledWith(
      '/api/connectors/mcp/import-confirm',
      expect.objectContaining({ method: 'POST' })
    );
  });

  it('never routes an account to a hidden workspace by picking every visible one', () => {
    const route = (...workspaceIds: string[]) => ({ mode: 'selected' as const, workspaceIds, updatedAt: null });
    const visible = ['a', 'b'];
    expect(toggleRoute(route('a'), 'b', visible)).toEqual({ mode: 'all', workspaceIds: [] });
    expect(toggleRoute(route('a'), 'b', [...visible, 'hidden'])).toEqual({ mode: 'selected', workspaceIds: ['a', 'b'] });
    // A hidden pick does not stand in for a visible one that nobody picked.
    expect(toggleRoute(route('hidden'), 'a', [...visible, 'hidden'])).toEqual({ mode: 'selected', workspaceIds: ['hidden', 'a'] });
    expect(toggleRoute(route('a', 'hidden'), 'a', [...visible, 'hidden'])).toEqual({ mode: 'selected', workspaceIds: ['hidden'] });
  });

  it('counts the hidden workspaces of a route instead of naming them', () => {
    const overview: ConnectorsOverviewResponse = {
      ...SAMPLE_OVERVIEW,
      connectors: SAMPLE_OVERVIEW.connectors.map((c) => ({
        ...c, routing: { mode: 'selected' as const, workspaceIds: ['workspace-a', 'workspace-hidden'], updatedAt: null },
      })),
    };
    const html = (workspaces: WorkspaceDefinition[]) => renderToStaticMarkup(
      <FluidProvider>
        <ConnectorsView workspaces={workspaces} hiddenWorkspaceIds={['workspace-hidden']} initialOverview={overview} />
      </FluidProvider>
    );
    expect(html(WORKSPACES)).toContain('Primary Client, 1 hidden');
    expect(html(WORKSPACES)).not.toContain('workspace-hidden');
  });

  it('exposes the Connectors navigation tab inside Settings without disrupting default Automation rendering', () => {
    const emptySnapshot: DashboardSnapshot = {
      syncedAt: '2026-12-20T10:00:00Z',
      hostName: 'local',
      tailscaleUrl: 'http://127.0.0.1:8470',
      workspaces: WORKSPACES,
      counts: {
        needsYou: 0,
        urgent: 0,
        buried: 0,
        brokenHealth: 0,
        healthIssues: 0,
        pendingDrafts: 0,
        dueTrackerMe: 0,
        waitingOnOthers: 0,
      },
      cards: [],
      workstreams: [],
      projects: [],
      comms: [],
      health: [],
      subscriptions: [],
      trackers: [],
      rules: [],
      recentAudit: [],
      pushStatus: {
        enabled: false,
        subscriptionCount: 0,
        vapidPublicKey: null,
        quietHoursPkt: { start: 22, end: 7 },
      },
      voiceStatus: { available: false, model: 'small' },
    };

    const html = renderToStaticMarkup(
      <FluidProvider>
        <AutomationSettingsView snapshot={emptySnapshot} onSnapshot={() => {}} />
      </FluidProvider>
    );
    expect(html).toContain('data-settings-tab="general"');
    expect(html).toContain('data-settings-tab="connectors"');
    expect(html).toContain('Connectors');
    expect(html).toContain('Automation &amp; Rules');
  });

  describe('a tool whose sign-in ran out', () => {
    const alert = { ...SAMPLE_OVERVIEW.healthAlerts[0], connectorId: 'jira', connectorName: 'Jira', title: 'Reconnect Jira', actionLabel: 'Reconnect Jira' };
    const overview: ConnectorsOverviewResponse = {
      ...SAMPLE_OVERVIEW,
      connectors: [{ ...SAMPLE_OVERVIEW.connectors[1], id: 'jira', name: 'Jira', status: 'expired', authMode: 'remote_oauth', accountLabel: 'Dana Reyes, Northwind' }],
      healthAlerts: [alert],
    };
    const jira = { id: 'jira', name: 'Jira', status: 'expired', authMode: 'remote_oauth', methods: ['sign_in', 'api_key'], usedBy: [], intake: null };
    const reconnect = () => findPropNode('variant', 'primary', findPropNode('data-connector-recovery-alert', 'jira', capturedView)?.children);
    const panel = () => findPropNode('id', 'connect-panel-jira', capturedView);
    const asked = () => http.mock.calls.map(([url]) => String(url));

    it('is connected again in its own row, never by the older way', async () => {
      const row = { scrollIntoView: vi.fn(), focus: vi.fn() };
      const querySelector = vi.fn(() => row);
      vi.stubGlobal('document', { querySelector });
      http.mockImplementation(async () => Response.json({ services: [jira] }));
      await mountView(overview);
      expect(panel()).toBeUndefined();
      await act(async () => reconnect()?.onClick?.());
      expect(panel()?.service).toMatchObject({ id: 'jira', methods: ['sign_in', 'api_key'] });
      expect(querySelector).toHaveBeenCalledWith('[data-connector-row="jira"]');
      expect([row.scrollIntoView, row.focus].map((call) => call.mock.calls.length)).toEqual([1, 1]);
      expect(asked()).toEqual(['/api/connectors/setup']);
    });

    it('is left as it is when Dusk does not answer', async () => {
      http.mockImplementation(async () => new Response('', { status: 503 }));
      await mountView(overview);
      await act(async () => reconnect()?.onClick?.());
      await act(async () => findPropNode('data-connect-connector', 'jira', capturedView)?.onClick?.());
      expect(toast.error).toHaveBeenCalledTimes(2);
      expect(toast.error).toHaveBeenLastCalledWith('Could not open Jira', { description: 'Dusk does not answer.' });
      expect(asked()).toEqual(['/api/connectors/setup', '/api/connectors/setup']);
    });
  });

  it('shows what came of a connected tool, and what an earlier sign-in left at its company', async () => {
    const linear = {
      id: 'linear', name: 'Linear', status: 'connected', authMode: 'remote_oauth', methods: ['sign_in'], usedBy: [],
      intake: { state: 'failed', line: 'Linear sent an answer that could not be read.' }, leftover: 'Linear did not say that it ended your earlier sign-in.',
    };
    const text = () => renderToStaticMarkup(<FluidProvider>{capturedView}</FluidProvider>);
    http.mockImplementation(async (url) => Response.json(String(url).endsWith('/setup') ? { services: [linear] } : SAMPLE_OVERVIEW));
    await mountView();
    await act(async () => findPropNode('data-connectors-refresh', true, capturedView)?.onClick?.());
    expect(text()).toContain(linear.intake.line);
    expect(text()).toContain(linear.leftover);
    // This page does not ask again by itself, so it would say so for ever.
    linear.intake = { state: 'reading', line: 'Reading what waits on you…' };
    await act(async () => findPropNode('data-connectors-refresh', true, capturedView)?.onClick?.());
    expect(text()).not.toContain(linear.intake.line);
  });

  it('handles Tier B Connect (local demo flow), live probe, Disconnect, and Add Remote MCP modal', async () => {
    await mountView(SAMPLE_OVERVIEW);

    // Connect Gmail, which is not on the list of tools with a way in here, via the local demo OAuth flow
    http
      .mockResolvedValueOnce(Response.json({ services: [] }))
      .mockResolvedValueOnce(
        Response.json({
          ok: true,
          connectorId: 'gmail',
          authorizationUrl: 'http://127.0.0.1:8470/api/connectors/gmail/oauth/callback?code=demo&state=s1',
          state: 's1',
          codeChallengeMethod: 'S256',
          redirectUri: 'http://127.0.0.1:8470/api/connectors/gmail/oauth/callback',
          scopes: ['gmail.readonly'],
          expiresAt: '2026-12-20T11:00:00Z',
          oauthConfigured: false,
          demoMode: true,
          warning: 'DUSK_OAUTH_GMAIL_CLIENT_ID is not configured on this host.',
        })
      )
      .mockResolvedValueOnce(Response.json({ ok: true, connectorId: 'gmail', status: 'connected' }))
      .mockResolvedValueOnce(Response.json(SAMPLE_OVERVIEW))
      .mockResolvedValueOnce(Response.json({ services: [] }));

    const connectGmail = findPropNode('data-connect-connector', 'gmail', capturedView);
    expect(connectGmail).toBeDefined();
    await act(async () => {
      connectGmail?.onClick?.();
    });

    expect(http).toHaveBeenCalledWith(
      '/api/connectors/gmail/oauth/start',
      expect.objectContaining({ method: 'POST' })
    );
    const afterConnectHtml = renderToStaticMarkup(<FluidProvider>{capturedView}</FluidProvider>);
    expect(afterConnectHtml).toContain('data-oauth-notice');
    expect(afterConnectHtml).toContain('DUSK_OAUTH_GMAIL_CLIENT_ID');

    // Run live probe on GitHub
    http
      .mockResolvedValueOnce(
        Response.json({
          ok: true,
          probe: {
            connectorId: 'github',
            ok: true,
            status: 'connected',
            latencyMs: 24,
            checkedAt: '2026-12-20T10:05:00Z',
            summary: 'GitHub API /user healthy (24ms).',
            needsReconnect: false,
            alertCard: null,
          },
        })
      )
      .mockResolvedValueOnce(Response.json(SAMPLE_OVERVIEW));

    const probeGithub = findPropNode('data-probe-connector', 'github', capturedView);
    expect(probeGithub).toBeDefined();
    await act(async () => {
      probeGithub?.onClick?.();
    });
    expect(http).toHaveBeenCalledWith(
      '/api/connectors/github/probe',
      expect.objectContaining({ method: 'POST' })
    );

    // Open Add Remote MCP modal
    const openRemote = findPropNode('data-open-add-remote-mcp', true, capturedView);
    await act(async () => {
      openRemote?.onClick?.();
    });
    const remoteModalHtml = renderToStaticMarkup(<FluidProvider>{capturedView}</FluidProvider>);
    expect(remoteModalHtml).toContain('data-add-remote-mcp-modal');
    expect(remoteModalHtml).toContain('Add Remote OAuth MCP');
  });
});
