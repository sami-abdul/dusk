import type { ConnectorPublicItem, ConnectorSetupResponse, ConnectorSetupService, ConnectorsOverviewResponse, RemoteMcpServer } from '@dusk/shared';
import { act, useState, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AutomationSettingsView, resetAutomationSettingsCoordinatorForTest } from '@/components/AutomationSettingsView';
import { byAttr, byType, call, click, comeBack, findAll, hasAttr, mount, settle, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import { FluidProvider } from '@/lib/fluid-provider';
import { NoAnswerError } from '@/lib/reach';
import type { DashboardSnapshot, WorkspaceDefinition } from '@/lib/types';
import { WhatsAppSetupRow } from '@/components/whatsapp/WhatsAppSetupRow';
import { ConnectorsView, type AccountsApi, type ConnectorsViewProps } from '../ConnectorsView';
import { ToolList } from '../ToolRow';
import type { Tools, ToolsApi } from '../useTools';

const WORKSPACES: WorkspaceDefinition[] = [
  { id: 'northwind', label: 'Northwind', description: 'Client work' },
  { id: 'products', label: 'Products', description: 'Our own products' },
];

const tool = (id: string, name: string, patch: Partial<ConnectorSetupService> = {}): ConnectorSetupService => ({
  id, name, blurb: `What ${name} brings`, sendPolicy: 'read_only', status: 'disconnected', authMode: null, accountLabel: null,
  methods: ['api_key'], ghLogin: null, usedBy: [], intake: null,
  apiKey: { fields: [{ id: 'apiKey', label: `${name} key`, secret: true, placeholder: '' }], helpUrl: 'https://example.com/keys', helpText: 'Make a key.' },
  ...patch,
});
const connected = (id: string, name: string, patch: Partial<ConnectorSetupService> = {}) =>
  tool(id, name, { status: 'connected', authMode: 'api_key', accountLabel: 'Dana Reyes', intake: { state: 'read', line: `3 things in ${name} wait on you` }, ...patch });

const account = (id: string, patch: Partial<ConnectorPublicItem> = {}): ConnectorPublicItem => ({
  id, name: id, category: 'code_and_trackers', description: '', scopes: [], scopeDetails: [], sendPolicy: 'read_only',
  oauthConfigured: false, clientIdEnvVar: 'X', connectable: true, readable: true, status: 'connected', accountLabel: null, grantedScopes: [],
  tokenExpiresAt: null, connectedAt: null, authMode: 'api_key',
  probe: { ok: null, checkedAt: null, latencyMs: null, error: null, label: '' },
  routing: { mode: 'all', workspaceIds: [], updatedAt: null },
  nudge: { mentionLabel: id, ctaLabel: '', keywords: [], regexSources: [] }, ...patch,
});
const chosen = (...workspaceIds: string[]) => ({ routing: { mode: 'selected' as const, workspaceIds, updatedAt: null } });

const SERVICES = [
  connected('github', 'GitHub'), connected('linear', 'Linear'),
  connected('slack', 'Slack'), tool('plane', 'Plane', { usedBy: ['Codex'] }), tool('jira', 'Jira'),
];
const ACCOUNTS = [
  account('github'), account('linear'), account('slack', { category: 'client_and_team_comms' }),
  account('plane', { status: 'disconnected' }), account('jira', { status: 'disconnected' }),
];
const OLD_SERVER = { id: 'rmcp_1', name: 'Northwind tools', endpoint: 'https://mcp.northwind.example/sse' } as RemoteMcpServer;

const overviewOf = (patch: Partial<ConnectorsOverviewResponse> = {}): ConnectorsOverviewResponse => ({
  privacy: { diskSweepEnabled: false, encryptedTokenStore: true, storageCipher: 'AES-256-GCM', confirmBeforeSendRequired: true, zeroUnattendedExternalSends: true },
  connectors: ACCOUNTS, defaultWorkspaceId: 'products', remoteMcps: [], dismissedNudges: [], healthAlerts: [],
  ...patch,
});
const setupOf = (services: ConnectorSetupService[], mac = true): ConnectorSetupResponse => ({
  services, scanAllowed: true, scanDue: false, computer: { name: 'Studio', mac },
  lastCheck: { checkedAt: '2026-12-24T09:00:00.000Z', sources: [{ source: 'gh_cli', label: 'GitHub CLI', state: 'none', summary: 'Not signed in' }] },
});

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  stubWindow({ location: { search: '', href: 'http://localhost/', origin: 'http://localhost', hostname: 'localhost' } });
});
afterEach(async () => {
  await unmountAll();
  resetAutomationSettingsCoordinatorForTest();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const saves: AccountsApi['updateRouting'] = async (connectorId, route) => ({ ok: true, connectorId, routing: { ...route, updatedAt: '2026-12-24T09:30:00.000Z' } });

async function open({ services = SERVICES, accounts = {}, mac, ...props }: Partial<ConnectorsViewProps> & { services?: ConnectorSetupService[]; accounts?: Partial<AccountsApi>; mac?: boolean } = {}) {
  const toolsApi: ToolsApi = {
    getSetup: vi.fn(async () => setupOf(services, mac)), runMachineCheck: vi.fn(), connect: vi.fn(), revoke: vi.fn(), probe: vi.fn(), startOAuth: vi.fn(),
    startNewFile: vi.fn(),
  };
  const accountsApi: AccountsApi = {
    getOverview: vi.fn(async () => overviewOf()), updateRouting: vi.fn(saves), deleteRemoteMcp: vi.fn(async () => ({}) as never),
    revoke: vi.fn(async () => ({}) as never), ...accounts,
  };
  let change!: (next: Partial<ConnectorsViewProps>) => void;
  const screen = await mount(() => {
    const [now, setNow] = useState<Partial<ConnectorsViewProps>>(props);
    change = setNow;
    return ConnectorsView({ workspaces: WORKSPACES, toolsApi, accountsApi, ...now });
  });
  await settle();
  const list = () => byType(screen.view(), ToolList);
  /** What this page adds to the row of one tool. */
  const more = (id: string) => (list().more as (service: ConnectorSetupService) => ReactNode)(services.find((s) => s.id === id)!);
  return {
    screen, toolsApi, accountsApi, tools: () => list().tools as Tools,
    /** The page around it gives it something else. */
    change: (next: Partial<ConnectorsViewProps>) => call(change, next),
    slot: () => (list().slot as { node: ReactNode }).node,
    more,
    moreHtml: (id: string) => renderToStaticMarkup(<>{more(id)}</>),
    /** The workspaces offered for one tool, with the chosen one in brackets. */
    offers: (id: string) =>
      [...renderToStaticMarkup(<>{more(id)}</>).matchAll(/<option([^>]*)>([^<]*)</g)].map(([, attrs, text]) => (attrs.includes('selected') ? `[${text}]` : text)),
    choose: (id: string, workspaceId: string) => call(byAttr(more(id), 'onChoose').onChoose, workspaceId),
  };
}

describe('Connectors in Settings', () => {
  it('shows the list of setup: every tool in its state, with its logo, and the scan', async () => {
    const { screen, slot } = await open();
    const html = screen.markup();
    expect([...html.matchAll(/data-onb-service="(\w+)"[^>]*data-state="(\w+)"/g)].map(([, id, state]) => `${id} ${state}`)).toEqual([
      'github connected', 'linear connected', 'slack connected', 'plane found', 'jira not_connected',
    ]);
    for (const { id } of SERVICES) expect(html).toContain(`data-logo="${id}"`);
    expect(html).toContain('3 things in GitHub wait on you');
    expect(html).toContain('Scan again');
    expect(html).toContain('Keys you paste are kept encrypted on this Mac.');
    expect(html).toContain('3 connected');
    await call(byType(slot(), WhatsAppSetupRow).onConnectedChange, true, true);
    expect(screen.markup()).toContain('4 connected');
  });

  it('says where WhatsApp can be connected on a computer that is no Mac, which has no row for it', async () => {
    const words = 'WhatsApp needs Dusk on a Mac. Run Dusk on the Mac where you use WhatsApp, and connect it there.';
    expect((await open({ mac: false })).screen.markup()).toContain(words);
    expect((await open()).screen.markup()).not.toContain('WhatsApp needs');
  });

  it('uses plain words and offers nothing that does nothing', async () => {
    const html = (await open()).screen.markup();
    expect(html).not.toMatch(/Tier|MCP|OAuth|T3|sweep|AES|scope|Added on an older version/i);
  });

  it('opens at the tool a suggestion named, ready to connect', async () => {
    const jira = await open({ openTool: 'jira' });
    expect(jira.tools().row('jira').open).toBe(true);
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
    // It opens once. After that the page is the person's.
    await act(async () => jira.tools().toggle('jira'));
    expect(jira.tools().row('jira').open).toBe(false);
    // A connected tool has nothing to open.
    expect((await open({ openTool: 'github' })).tools().row('github').open).toBe(false);
  });

  it('puts the keyboard on the button of that tool, or on its row while the row has none', async () => {
    const button = { focus: vi.fn() };
    const row = { scrollIntoView: vi.fn(), focus: vi.fn(), querySelector: vi.fn((): unknown => button) };
    vi.stubGlobal('document', Object.assign(new EventTarget(), { querySelector: (selector: string) => (selector.includes('jira') ? row : null) }));
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => run());
    await open({ openTool: 'jira' });
    expect([button.focus.mock.calls.length, row.focus.mock.calls.length]).toEqual([1, 0]);
    // After a sign-in that ran out, the way back is a link that comes with the answer of the company.
    row.querySelector.mockReturnValue(null);
    await open({ openTool: 'jira' });
    expect([button.focus.mock.calls.length, row.focus.mock.calls.length]).toEqual([1, 1]);
  });

  it('goes to a tool each time one is asked for while the page is open, and closes none that is open already', async () => {
    const page = await open({ openTool: 'jira', visit: 1 });
    const opened = () => ['plane', 'jira'].filter((id) => page.tools().row(id).open);
    await call(page.tools().type, 'jira', { apiKey: 'half a k' });
    await page.change({ openTool: 'plane', visit: 2 });
    expect(opened()).toEqual(['plane']);
    await page.change({ openTool: 'plane', visit: 3 });
    expect(opened()).toEqual(['plane']);
    await page.change({ openTool: 'jira', visit: 4 });
    expect([opened(), page.tools().row('jira').values]).toEqual([['jira'], { apiKey: 'half a k' }]);
    // Each time it came into view.
    expect(requestAnimationFrame).toHaveBeenCalledTimes(4);
    // The row of WhatsApp opens itself, so it begins anew when it is asked for.
    await page.change({ openTool: 'whatsapp', visit: 5 });
    const row = (page.slot() as ReactElement).key;
    await page.change({ openTool: 'whatsapp', visit: 6 });
    expect((page.slot() as ReactElement).key).not.toBe(row);
  });

  it('leads to the note about WhatsApp on a computer that is no Mac', async () => {
    const note = { scrollIntoView: vi.fn(), focus: vi.fn(), querySelector: vi.fn(() => null) };
    vi.stubGlobal('document', Object.assign(new EventTarget(), { querySelector: (selector: string) => (selector.includes('data-no-whatsapp') ? note : null) }));
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => run());
    const { screen } = await open({ openTool: 'whatsapp', mac: false });
    expect([note.scrollIntoView.mock.calls.length, note.focus.mock.calls.length]).toEqual([1, 1]);
    expect(screen.markup()).toMatch(/<p[^>]*tabindex="-1"[^>]*data-no-whatsapp|<p[^>]*data-no-whatsapp[^>]*tabindex="-1"/i);
  });

  it('waits for the row of WhatsApp, which comes after the others, and opens it', async () => {
    const row = { scrollIntoView: vi.fn(), focus: vi.fn(), querySelector: vi.fn(() => null) };
    let there = false;
    const frames: (() => void)[] = [];
    vi.stubGlobal('document', Object.assign(new EventTarget(), { querySelector: () => (there ? row : null) }));
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => frames.push(run));
    const { slot } = await open({ openTool: 'whatsapp' });
    expect(hasAttr(slot(), 'initiallyOpen', true)).toBe(true);
    frames.shift()!();
    expect(row.focus).not.toHaveBeenCalled();
    there = true;
    frames.shift()!();
    expect([row.focus.mock.calls.length, frames.length]).toEqual([1, 0]);
  });

  it('is what the Connectors tab of Settings shows, and opens at that tool once, not again after another tab', async () => {
    const snapshot = {
      syncedAt: '2026-12-24T10:00:00Z', hostName: 'local', tailscaleUrl: 'http://127.0.0.1:8470', workspaces: WORKSPACES,
      counts: { needsYou: 0, urgent: 0, buried: 0, brokenHealth: 0, healthIssues: 0, pendingDrafts: 0, dueTrackerMe: 0, waitingOnOthers: 0 },
      cards: [], workstreams: [], projects: [], comms: [], health: [], subscriptions: [], trackers: [], rules: [], recentAudit: [],
      pushStatus: { enabled: false, subscriptionCount: 0, vapidPublicKey: null, quietHoursPkt: { start: 22, end: 7 } },
      voiceStatus: { available: false, model: 'small' },
    } as DashboardSnapshot;
    const html = renderToStaticMarkup(
      <FluidProvider>
        <AutomationSettingsView snapshot={snapshot} onSnapshot={() => {}} initialSection="connectors" />
      </FluidProvider>
    );
    expect(html).toContain('data-settings-tab="connectors"');
    expect(html).toContain('What needs you in these tools shows up in your inbox.');

    vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
    const settings = await mount(() => AutomationSettingsView({ snapshot, onSnapshot: () => {}, initialSection: 'connectors', openTool: 'jira' }));
    expect(hasAttr(settings.view(), 'openTool', 'jira')).toBe(true);
    for (const tab of [0, 2]) await call(byAttr(settings.view(), 'aria-label', 'Settings sections').onSelect, tab);
    expect([hasAttr(settings.view(), 'openTool', 'jira'), hasAttr(settings.view(), 'openTool', null)]).toEqual([false, true]);
  });
});

describe('which workspace shows the items of an account', () => {
  it('offers one workspace, and says where items go while none is chosen', async () => {
    const page = await open();
    // Each pull request goes to the workspace it belongs to.
    expect(page.offers('github')).toEqual(['[the workspace that fits]', 'Northwind', 'Products']);
    // All messages of an account go to one workspace, so that one is named.
    expect(page.offers('slack')).toEqual(['Northwind', '[Products]']);
    // Linear issues go to the workspace that claims their team, whatever is chosen.
    expect(page.moreHtml('linear')).toBe('');
  });

  it('offers no choice where there is none to make', async () => {
    const one = { workspaces: [WORKSPACES[0]] };
    expect((await open(one)).moreHtml('github')).toBe('');
    // Also for an account that was given one when there were more.
    const given = overviewOf({ connectors: [account('github', chosen('removed-since'))] });
    expect((await open({ ...one, accounts: { getOverview: async () => given } })).moreHtml('github')).toBe('');
    // An account that brings nothing in yet.
    expect((await open({ services: [connected('github', 'GitHub', { intake: null })] })).moreHtml('github')).toBe('');
  });

  it('saves a choice, and takes it back when it could not be saved', async () => {
    const updateRouting = vi.fn(saves);
    const page = await open({ accounts: { updateRouting } });
    await page.choose('github', 'northwind');
    expect(updateRouting).toHaveBeenLastCalledWith('github', { mode: 'selected', workspaceIds: ['northwind'] });
    expect(page.offers('github')).toEqual(['the workspace that fits', '[Northwind]', 'Products']);
    updateRouting.mockRejectedValueOnce(new Error('HTTP 500'));
    await page.choose('github', '');
    expect(updateRouting).toHaveBeenLastCalledWith('github', { mode: 'all', workspaceIds: [] });
    expect(page.offers('github')).toEqual(['the workspace that fits', '[Northwind]', 'Products']);
    expect(page.moreHtml('github')).toContain('Could not save that. Dusk answered with an error, HTTP 500.');
    await page.choose('github', 'products');
    expect(page.moreHtml('github')).not.toContain('Could not save that.');
  });

  it('shows the last of several quick choices, and saves them one after the other so that it counts', async () => {
    const calls: { to: string; fail: () => Promise<void>; save: () => Promise<void> }[] = [];
    const updateRouting: AccountsApi['updateRouting'] = (id, route) =>
      new Promise((resolve, refuse) => calls.push({
        to: [id, ...route.workspaceIds].join(' '),
        fail: () => act(async () => refuse(new Error('HTTP 500'))),
        save: () => act(async () => void saves(id, route).then(resolve)),
      }));
    const page = await open({ accounts: { updateRouting } });
    const pick = (id: string, workspaceId: string) => act(async () => void (byAttr(page.more(id), 'onChoose').onChoose as (to: string) => void)(workspaceId));
    const showsTheLast = () => {
      expect(page.offers('github')).toEqual(['the workspace that fits', 'Northwind', '[Products]']);
      expect(page.moreHtml('github')).not.toContain('Could not save that.');
    };
    for (const workspaceId of ['northwind', '', 'products']) await pick('github', workspaceId);
    // Another account's choice does not wait for these.
    await pick('slack', 'northwind');
    expect(calls.map(({ to }) => to)).toEqual(['github northwind', 'slack northwind']);
    showsTheLast();
    await calls[0].fail();
    expect(calls.slice(2).map(({ to }) => to)).toEqual(['github products']);
    showsTheLast();
    await calls[2].save();
    showsTheLast();
    await calls[1].fail();
    expect(page.offers('slack')).toEqual(['Northwind', '[Products]']);
    expect(page.moreHtml('slack')).toContain('Could not save that.');
  });

  it('keeps several workspaces chosen on an older version, and counts hidden ones instead of naming them', async () => {
    const routed = async (id: string, category: ConnectorPublicItem['category'], ...ids: string[]) =>
      open({ hiddenWorkspaceIds: ['secret-client'], accounts: { getOverview: async () => overviewOf({ connectors: [account(id, { category, ...chosen(...ids) })] }) } });
    const github = await routed('github', 'code_and_trackers', 'northwind', 'products', 'secret-client');
    expect(github.offers('github')).toEqual(['the workspace that fits', 'Northwind', 'Products', '[Northwind, Products and 1 hidden workspace]']);
    expect(github.moreHtml('github')).not.toContain('secret-client');
    // One that was removed since counts no more, as if it had not been chosen.
    expect((await routed('github', 'code_and_trackers', 'northwind', 'removed-since')).offers('github')).toEqual(['the workspace that fits', '[Northwind]', 'Products']);
    expect((await routed('github', 'code_and_trackers', 'removed-since')).offers('github')).toEqual(['[the workspace that fits]', 'Northwind', 'Products']);
    // Of several, messages go only to the first.
    expect((await routed('slack', 'client_and_team_comms', 'northwind', 'products')).offers('slack')).toEqual(['[Northwind]', 'Products']);
    expect((await routed('slack', 'client_and_team_comms', 'secret-client')).offers('slack')).toEqual(['Northwind', 'Products', '[1 hidden workspace]']);
    expect((await routed('slack', 'client_and_team_comms', 'removed-since', 'northwind')).offers('slack')).toEqual(['[Northwind]', 'Products']);
    expect((await routed('slack', 'client_and_team_comms', 'removed-since')).offers('slack')).toEqual(['Northwind', '[Products]']);
  });

  it('shows the list without the choice when the accounts could not be read, and asks for them until they come', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const down = async () => Promise.reject(new Error('HTTP 500'));
    const getOverview = vi.fn(async () => overviewOf()).mockImplementationOnce(down).mockImplementationOnce(down);
    const page = await open({ accounts: { getOverview } });
    expect(page.screen.markup()).toContain('3 things in GitHub wait on you');
    for (const asked of [1, 2]) {
      expect(getOverview).toHaveBeenCalledTimes(asked);
      expect(page.moreHtml('github')).toBe('');
      await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)));
    }
    expect(page.offers('github')).toHaveLength(3);
    await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
    expect(getOverview).toHaveBeenCalledTimes(3);
  });

  it('asks for the accounts at once when Dusk is back', async () => {
    const getOverview = vi.fn(async () => overviewOf()).mockRejectedValueOnce(new NoAnswerError(null));
    const page = await open({ accounts: { getOverview } });
    expect(page.moreHtml('github')).toBe('');
    await comeBack();
    expect(page.offers('github')).toHaveLength(3);
    expect(getOverview).toHaveBeenCalledTimes(2);
  });
});

describe('what an older version added and Dusk does not read', () => {
  const gmail = (patch: Partial<ConnectorPublicItem> = {}) =>
    account('gmail', { name: 'Gmail', readable: false, connectable: false, status: 'expired', accountLabel: 'dana@northwind.example', ...patch });

  it('is listed only when there is any, with the one thing left to do', async () => {
    const deleteRemoteMcp = vi.fn<AccountsApi['deleteRemoteMcp']>(async () => Promise.reject(new Error('HTTP 500')));
    const getOverview = async () => overviewOf({ connectors: [...ACCOUNTS, gmail()], remoteMcps: [OLD_SERVER] });
    const { screen, accountsApi } = await open({ accounts: { getOverview, deleteRemoteMcp } });
    expect(screen.markup()).toContain('Dusk does not read these, so you can remove them.');
    expect(screen.markup()).toContain('dana@northwind.example');
    const remove = (id: string) => click(findAll(byAttr(screen.view(), 'data-tool-leftover', id).children, (el) => el.type === 'button')[0].props);
    await remove('rmcp_1');
    expect(screen.markup()).toContain('Could not remove Northwind tools. Dusk answered with an error, HTTP 500.');
    deleteRemoteMcp.mockResolvedValueOnce({} as never);
    await remove('rmcp_1');
    expect(deleteRemoteMcp).toHaveBeenLastCalledWith('rmcp_1');
    expect(accountsApi.revoke).not.toHaveBeenCalled();
    await remove('gmail');
    expect(accountsApi.revoke).toHaveBeenCalledWith('gmail');
    expect(hasAttr(screen.view(), 'data-tool-leftover')).toBe(false);
    expect(screen.markup()).not.toContain('Added on an older version');
  });

  it('leaves out a tool Dusk does not read when no account of it is stored', async () => {
    const getOverview = async () => overviewOf({ connectors: [...ACCOUNTS, gmail({ status: 'disconnected', accountLabel: null })] });
    expect((await open({ accounts: { getOverview } })).screen.markup()).not.toContain('Gmail');
  });
});
