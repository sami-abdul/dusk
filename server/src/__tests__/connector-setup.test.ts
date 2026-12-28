import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BRAND } from '@dusk/shared/brand';
import {
  OFFERED_TOOLS, toolState, type ConnectorSetupResponse, type ConnectorsOverviewResponse, type ToolIntake, type WorkspaceDefinition,
} from '@dusk/shared/types';
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentMcpFilePaths, parseCodexToml, parseJsonMcp, readAgentMcpFiles } from '../adapters/agent-mcp-files.js';
import { ghAccount, ghSignIn, type GhSignIn } from '../adapters/gh-cli.js';
import {
  CONNECTOR_CATALOG,
  ConnectorStore,
  createConnectorRuntime,
  EncryptedTokenStore,
  matchService,
  readApiKeyValues,
  registerConnectorRoutes,
  type HealthProbeTransport,
  type OAuthHttpTransport,
} from '../connectors/index.js';
import { linkedHealthCheck, linkedItemCard } from '../linked-accounts/cards.js';
import { alertCard } from '../services/alert-cards.js';
import { ruleMatchesCard } from '../services/preferences.js';
import type { RuntimeConfig } from '../types.js';
import { accountsBench, type AccountsBench } from './fakes/bench.js';
import { make, slackTs } from './fakes/services.js';

const SECRET = 'lin_api_SECRET_SHOULD_NEVER_LEAVE_1234567890';
const tmpDirs: string[] = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'connector-setup-'));
  tmpDirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function setup(opts: {
  probe?: HealthProbeTransport['probe'];
  gh?: GhSignIn;
  /** What the GitHub CLI's own settings say. Without it, the scan gets the same answer as a connect. */
  ghAccount?: () => Promise<GhSignIn>;
  files?: () => ReturnType<typeof readAgentMcpFiles>;
  settings?: (id: 'linear' | 'plane') => boolean;
  read?: (id: string) => ToolIntake | 'refused' | null;
  noSignIn?: (id: string) => string | null;
  env?: NodeJS.ProcessEnv;
  oauth?: OAuthHttpTransport['postForm'];
  now?: () => number;
} = {}) {
  const store = new ConnectorStore(':memory:');
  const probe = vi.fn(opts.probe ?? (async () => ({ status: 200, ok: true, body: '{"data":{"viewer":{"email":"me@example.test"}}}' })));
  let gh: GhSignIn = opts.gh ?? { installed: true, login: 'octocat' };
  const ghSignIn = vi.fn(async () => gh);
  const onConnected = vi.fn();
  const runtime = createConnectorRuntime({
    onConnected,
    now: opts.now,
    db: store.db,
    vaultDir: null,
    allowedOrigins: new Set(['http://127.0.0.1:8471']),
    defaultOrigin: 'http://127.0.0.1:8471',
    env: opts.env ?? {},
    probeTransport: { probe },
    oauthTransport: opts.oauth && { postForm: opts.oauth },
    defaultWorkspaceId: () => 'studio',
    setup: {
      ghSignIn,
      ghAccount: opts.ghAccount,
      readAgentFiles: opts.files ?? (() => []),
      settingsFileHasKey: opts.settings ?? (() => false),
      read: opts.read,
      noSignIn: opts.noSignIn,
      computer: () => ({ name: 'Studio', mac: true }),
    },
  });
  const app = Fastify();
  registerConnectorRoutes(app, runtime);
  const list = async (): Promise<ConnectorSetupResponse> => (await app.inject({ method: 'GET', url: '/api/connectors/setup' })).json();
  const look = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/connectors/machine-check', payload });
  /** The person presses the button that looks for tools. */
  const scan = async (): Promise<ConnectorSetupResponse> => (await look({ consent: true })).json();
  const connect = (id: string, payload: Record<string, unknown>) => app.inject({ method: 'POST', url: `/api/connectors/${id}/connect`, payload });
  return { app, runtime, probe, ghSignIn, onConnected, list, look, scan, connect, setGh: (next: typeof gh) => (gh = next) };
}

const ids = (body: ConnectorSetupResponse) => body.services.map((s) => s.id);
const tool = (body: ConnectorSetupResponse, id: string) => body.services.find((s) => s.id === id)!;
const agent = (name: 'Claude Code' | 'Codex' | 'Cursor' | 'Claude Desktop', ...servers: string[]) => ({
  agent: name, state: 'found' as const, servers: servers.map((server) => ({ name: server, host: null, hints: [] })),
});

describe('the GitHub CLI adapter', () => {
  it('asks GitHub whose sign-in it is, and tells a refusal from no connection and from nobody signed in', async () => {
    const run = vi.fn(async (_args: string[]) => ({ code: 0, stdout: 'octocat\n', stderr: '' }));
    expect(await ghSignIn(run, {})).toEqual({ installed: true, login: 'octocat' });
    expect(run.mock.calls).toEqual([[['api', 'user', '--hostname', 'github.com', '--jq', '.login']]]);
    expect(await ghSignIn(async () => null, {})).toEqual({ installed: false, login: null });
    /** How asking GitHub ends, while the CLI's settings name `user`. */
    const ends = (code: number, stderr: string, env = {}, user = 'octocat') =>
      ghSignIn(async ([command]) => (command === 'api' ? { code, stdout: '', stderr } : { code: user ? 0 : 1, stdout: user, stderr: user ? '' : 'could not find key "user"' }), env);
    expect(await ends(1, 'gh: Bad credentials (HTTP 401)')).toEqual({ installed: true, login: null, refused: { login: 'octocat', fromOutside: false } });
    // The CLI takes a token from the environment first, so that is the one GitHub turned down.
    expect(await ends(1, 'gh: Bad credentials (HTTP 401)', { GH_TOKEN: SECRET })).toEqual({ installed: true, login: null, refused: { login: null, fromOutside: true } });
    // GitHub got no token: the CLI could not read its own, or it is signed in to another host only.
    expect(await ends(1, 'gh: Requires authentication (HTTP 401)')).toEqual({ installed: true, login: null, unknown: true });
    expect(await ends(1, 'gh: Requires authentication (HTTP 401)', {}, '')).toEqual({ installed: true, login: null });
    expect(await ends(4, 'To get started with GitHub CLI, please run:  gh auth login')).toEqual({ installed: true, login: null });
    for (const [code, stderr] of [[1, 'dial tcp: lookup api.github.com: no such host'], [1, 'gh: Server Error (HTTP 502)'], [-1, '']] as const) {
      expect(await ends(code, stderr)).toEqual({ installed: true, login: null, unknown: true });
    }
  });

  it('reads whom the CLI is signed in as from its own settings, with one command that asks nobody', async () => {
    const answers = (code: number, stdout: string, stderr = '') => vi.fn(async (_args: string[]) => ({ code, stdout, stderr }));
    const run = answers(0, 'octocat\n');
    expect(await ghAccount(run, {})).toEqual({ installed: true, login: 'octocat' });
    expect(run.mock.calls).toEqual([[['config', 'get', 'user', '-h', 'github.com']]]);
    // An account a company manages has an underscore in its login.
    expect(await ghAccount(answers(0, 'dana-reyes_northwind\n'), {})).toEqual({ installed: true, login: 'dana-reyes_northwind' });
    for (const stderr of ['could not find key "user"', 'not found']) expect(await ghAccount(answers(1, '', stderr), {})).toEqual({ installed: true, login: null });
    expect(await ghAccount(answers(1, '', 'failed to read configuration'), {})).toEqual({ installed: true, login: null, unknown: true });
    expect(await ghAccount(async () => null, { GH_TOKEN: SECRET })).toEqual({ installed: false, login: null });
    // The CLI takes a token from the environment first, and its settings do not say whose that is.
    expect(await ghAccount(run, { GITHUB_TOKEN: SECRET })).toEqual({ installed: true, login: null, unnamed: true });
    // What some versions note as the account of a pasted token.
    expect(await ghAccount(answers(0, 'x-access-token\n'), {})).toEqual({ installed: true, login: null, unnamed: true });
  });
});

describe('agent app MCP files', () => {
  it('keeps names, hosts and package words, and drops every secret value', () => {
    const json = parseJsonMcp(JSON.stringify({
      mcpServers: {
        linear: { command: 'npx', args: ['-y', 'mcp-remote', 'https://mcp.linear.app/sse', '--header', `Authorization: Bearer ${SECRET}`], env: { LINEAR_API_KEY: SECRET } },
        gh: { type: 'http', url: `https://api.githubcopilot.com/mcp/?token=${SECRET}`, headers: { Authorization: SECRET } },
      },
      projects: { '/work/app': { mcpServers: { plane: { command: '/usr/bin/plane-mcp', args: [SECRET] } } } },
    }));
    expect(JSON.stringify(json)).not.toContain('SECRET');
    expect(json.map((s) => s.name)).toEqual(['linear', 'gh', 'plane']);
    expect(json[1].host).toBe('api.githubcopilot.com');
    const toml = parseCodexToml(`
[mcp_servers.jira]
command = "npx"
args = ["-y", "@atlassian/mcp", "${SECRET}"]
[mcp_servers.jira.env]
JIRA_TOKEN = "${SECRET}"
[mcp_servers."slack-bot"]
url = "https://slack.example/mcp"
[other]
command = "ignored"
`);
    expect(JSON.stringify(toml)).not.toContain('SECRET');
    expect(toml.map((s) => [s.name, matchService(s.name, s.host, s.hints)])).toEqual([['jira', 'jira'], ['slack-bot', 'slack']]);
  });

  it('reads only the fixed paths, and reports missing and unreadable files', () => {
    const home = tmp();
    fs.mkdirSync(path.join(home, '.cursor'));
    fs.writeFileSync(path.join(home, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { linear: { url: 'https://mcp.linear.app/mcp' } } }));
    fs.writeFileSync(path.join(home, '.claude.json'), '{ not json');
    const paths = agentMcpFilePaths(home, 'linux', {});
    expect(paths.map((p) => path.relative(home, p.file))).toEqual([
      '.claude.json', path.join('.codex', 'config.toml'), path.join('.cursor', 'mcp.json'), path.join('.config', 'Claude', 'claude_desktop_config.json'),
    ]);
    expect(agentMcpFilePaths(home, 'darwin', {})[3].file).toContain(path.join('Library', 'Application Support', 'Claude'));
    expect(readAgentMcpFiles(paths).map((f) => [f.agent, f.state, f.servers.length])).toEqual([
      ['Claude Code', 'unreadable', 0], ['Codex', 'missing', 0], ['Cursor', 'found', 1], ['Claude Desktop', 'missing', 0],
    ]);
  });
});

describe('the list of tools and the scan', () => {
  it('lists every tool that can be connected here before the person said yes', async () => {
    const { list } = setup();
    const body = await list();
    // Gmail is deferred, WhatsApp has a row of its own, and Outlook has no way in without a client ID.
    expect(ids(body)).toEqual(['github', 'linear', 'plane', 'gitlab', 'jira', 'slack', 'missive', 'zoho-mail']);
    expect({ ...Object.fromEntries(body.services.map(({ id, name }) => [id, name])), whatsapp: 'WhatsApp' }).toEqual(OFFERED_TOOLS);
    expect(body.services.map(toolState)).toEqual(Array(8).fill('not_connected'));
    expect(body).toMatchObject({ lastCheck: null, scanAllowed: false, scanDue: false, computer: { name: 'Studio', mac: true } });
  });

  it('reads nothing until the person said yes, and asks once', async () => {
    const files = vi.fn(() => [agent('Codex', 'linear')]);
    const ghAccount = vi.fn(async () => ({ installed: true, login: 'octocat' }));
    const { runtime, list, look, scan } = setup({ files, ghAccount });
    const refused = await look({});
    expect([refused.statusCode, refused.json().error]).toEqual([403, 'Dusk looks for tools on this computer only after you say yes.']);
    expect((await look({ consent: false })).statusCode).toBe(400);
    await expect(runtime.setup.scan()).rejects.toThrow('only after you say yes');
    expect(await list()).toMatchObject({ lastCheck: null, scanAllowed: false, scanDue: false });
    expect([files.mock.calls.length, ghAccount.mock.calls.length]).toEqual([0, 0]);
    expect(await scan()).toMatchObject({ scanAllowed: true, scanDue: false });
    // From here a page looks again by itself, also after a restart of Dusk.
    expect((await look({})).statusCode).toBe(200);
    expect(files).toHaveBeenCalledTimes(2);
    expect(new ConnectorStore(runtime.connectorStore.db).isScanAllowed()).toBe(true);
  });

  it('looks at the settings of the GitHub CLI, and asks GitHub only when the person connects', async () => {
    const { ghSignIn, scan, connect, setGh } = setup({ ghAccount: async () => ({ installed: true, login: 'octocat' }) });
    setGh({ installed: true, login: null, refused: { login: 'octocat', fromOutside: false } });
    expect(tool(await scan(), 'github')).toMatchObject({ methods: ['gh_cli', 'api_key'], ghLogin: 'octocat' });
    expect(ghSignIn).not.toHaveBeenCalled();
    const refused = await connect('github', { method: 'gh_cli' });
    expect([refused.statusCode, refused.json().error]).toEqual([
      409, 'GitHub no longer accepts the sign-in of the GitHub CLI. Run gh auth login in a terminal, then scan again. Or connect with a token.',
    ]);
  });

  it('offers a sign-in GitHub refused again only after a press on the button, as the settings go on naming it', async () => {
    let named = 'octocat';
    const { look, scan, list, connect, setGh } = setup({ ghAccount: async () => ({ installed: true, login: named }) });
    await scan();
    setGh({ installed: true, login: null, refused: { login: 'octocat', fromOutside: false } });
    await connect('github', { method: 'gh_cli' });
    const refused = (body: ConnectorSetupResponse) => [toolState(tool(body, 'github')), tool(body, 'github').methods, body.lastCheck!.sources[0].summary];
    const said = ['not_connected', ['api_key'], 'GitHub no longer accepts its sign-in'];
    expect(refused(await list())).toEqual(said);
    // The page scans again by itself when the list is opened later.
    expect(refused((await look({})).json())).toEqual(said);
    expect(refused(await scan())).toEqual(['found', ['gh_cli', 'api_key'], 'Signed in as octocat']);
    // GitHub said nothing against another account the person signs in to after a refusal.
    await connect('github', { method: 'gh_cli' });
    named = 'dana-reyes';
    expect(refused((await look({})).json())).toEqual(['found', ['gh_cli', 'api_key'], 'Signed in as dana-reyes']);
    // Whose sign-in it was could not be read right after the refusal, so it stands for the one named now.
    setGh({ installed: true, login: null, refused: { login: null, fromOutside: false } });
    await connect('github', { method: 'gh_cli' });
    expect(refused((await look({})).json())).toEqual(said);
  });

  it('says which token to change when the refused one comes from the environment', async () => {
    const { look, scan, list, connect, setGh } = setup({ ghAccount: async () => ({ installed: true, login: null, unnamed: true }) });
    await scan();
    setGh({ installed: true, login: null, refused: { login: null, fromOutside: true } });
    expect((await connect('github', { method: 'gh_cli' })).json().error).toBe(
      'GitHub no longer accepts the token in GH_TOKEN or GITHUB_TOKEN, which the GitHub CLI uses. Connect with another token.'
    );
    expect(toolState(tool(await list(), 'github'))).toBe('not_connected');
    expect(toolState(tool((await look({})).json(), 'github'))).toBe('not_connected');
  });

  it('offers a sign-in whose account only GitHub can name', async () => {
    const { scan, connect } = setup({ ghAccount: async () => ({ installed: true, login: null, unnamed: true }) });
    const body = await scan();
    expect(tool(body, 'github')).toMatchObject({ methods: ['gh_cli', 'api_key'], ghLogin: null });
    expect([toolState(tool(body, 'github')), body.lastCheck!.sources[0].summary]).toEqual(['found', 'Signed in with a token']);
    expect((await connect('github', { method: 'gh_cli' })).json().service).toMatchObject({ status: 'connected', accountLabel: 'octocat' });
  });

  it('finds what the computer has, without secrets', async () => {
    const { scan } = setup({ files: () => [agent('Codex', 'linear'), agent('Claude Code', 'GitLab tools', 'linear')] });
    const body = await scan();
    expect(tool(body, 'github')).toMatchObject({ methods: ['gh_cli', 'api_key'], ghLogin: 'octocat' });
    expect(tool(body, 'linear')).toMatchObject({ usedBy: ['Codex', 'Claude Code'], methods: ['sign_in', 'api_key'] });
    // Found tools come before the rest, both in their usual order.
    expect(body.services.map((s) => [s.id, toolState(s)])).toEqual([
      ['github', 'found'], ['linear', 'found'], ['gitlab', 'found'],
      ['plane', 'not_connected'], ['jira', 'not_connected'], ['slack', 'not_connected'], ['missive', 'not_connected'], ['zoho-mail', 'not_connected'],
    ]);
    expect(Object.keys(body.lastCheck!).sort()).toEqual(['checkedAt', 'sources']);
    // Signing in comes first where there is no app to set up beforehand.
    for (const id of ['plane', 'gitlab', 'jira']) expect(tool(body, id).methods).toEqual(['sign_in', 'api_key']);
    for (const id of ['slack', 'missive']) expect(tool(body, id).methods).not.toContain('sign_in');
  });

  it('offers no sign-in where it could not bring in the items, and gives the reason', async () => {
    const noSignIn = (id: string) => (id === 'linear' || id === 'slack' ? 'A workspace here needs more than that' : null);
    const body = await setup({ noSignIn }).list();
    expect(tool(body, 'linear')).toMatchObject({ methods: ['api_key'], noSignIn: 'A workspace here needs more than that.' });
    expect(tool(body, 'plane')).toMatchObject({ methods: ['sign_in', 'api_key'] });
    // One tool can, one never had a sign-in, and an install with its own client ID reads another way.
    const own = await setup({ noSignIn, env: { DUSK_OAUTH_LINEAR_CLIENT_ID: 'linear-client' } }).list();
    expect(tool(own, 'linear').methods).toEqual(['api_key', 'oauth']);
    for (const service of [tool(body, 'plane'), tool(body, 'slack'), tool(own, 'linear')]) expect(service).not.toHaveProperty('noSignIn');
  });

  it('says for each place what it found, that there was nothing, or that it could not be read', async () => {
    const { scan, setGh } = setup({
      files: () => [
        agent('Claude Code', 'github', 'linear', 'plane', 'browser', 'notes'),
        agent('Codex', 'browser'),
        { agent: 'Cursor', state: 'unreadable', servers: [] },
        { agent: 'Claude Desktop', state: 'missing', servers: [] },
      ],
    });
    expect((await scan()).lastCheck!.sources).toEqual([
      { source: 'gh_cli', label: 'GitHub CLI', state: 'found', summary: 'Signed in as octocat' },
      { source: 'agent_app', label: 'Claude Code', state: 'found', summary: 'Uses GitHub, Linear, Plane and 2 more' },
      { source: 'agent_app', label: 'Codex', state: 'none', summary: 'Uses 1 tool Dusk does not connect to' },
      { source: 'agent_app', label: 'Cursor', state: 'failed', summary: 'Its settings could not be read' },
      { source: 'agent_app', label: 'Claude Desktop', state: 'none', summary: 'No tools set up' },
    ]);
    const gh = async (answer: GhSignIn) => {
      setGh(answer);
      const body = await scan();
      return [body.lastCheck!.sources[0].state, body.lastCheck!.sources[0].summary, toolState(tool(body, 'github'))];
    };
    // GitHub stays found here, because Claude Code uses it.
    expect(await gh({ installed: true, login: null, unknown: true })).toEqual(['failed', 'Did not answer', 'found']);
    expect(await gh({ installed: true, login: null })).toEqual(['none', 'Not signed in', 'found']);
    expect(await gh({ installed: false, login: null })).toEqual(['none', 'Not installed', 'found']);
  });

  it('says nothing about T3', async () => {
    const { list, scan } = setup();
    for (const body of [await list(), await scan()]) expect(JSON.stringify(body)).not.toMatch(/\bT3\b/i);
  });

  it('lists a tool without a way in only when a connection to it is stored', async () => {
    const files = () => [agent('Claude Code', 'outlook')];
    const without = setup({ files });
    const body = await without.scan();
    expect(ids(body)).not.toContain('outlook-zoho');
    expect(body.lastCheck!.sources[1]).toMatchObject({ state: 'none', summary: 'Uses 1 tool Dusk does not connect to' });
    without.runtime.connectorStore.upsertConnector({ id: 'outlook-zoho', tier: 'tier_b', status: 'expired', authMode: 'oauth_pkce' });
    expect(toolState(tool(await without.list(), 'outlook-zoho'))).toBe('sign_in_again');
    const configured = setup({ files, env: { DUSK_OAUTH_OUTLOOK_ZOHO_CLIENT_ID: 'client' } });
    expect(tool(await configured.scan(), 'outlook-zoho')).toMatchObject({ methods: ['oauth'], usedBy: ['Claude Code'] });
  });

  it('keeps a stored account of a tool Dusk does not read apart from the tools, so that it can be removed', async () => {
    const { app, runtime, list, connect } = setup();
    const stored = async () => {
      const { connectors } = (await app.inject({ method: 'GET', url: '/api/connectors' })).json() as ConnectorsOverviewResponse;
      return connectors.filter((c) => !c.readable).map((c) => `${c.id} ${c.status} ${c.accountLabel}`);
    };
    expect(await stored()).toEqual(['gmail disconnected null']);
    const account = { authMode: 'oauth_pkce', accountLabel: 'dana@northwind.example' } as const;
    runtime.tokenStore.setToken({
      connectorId: 'gmail', accessToken: 'fake', refreshToken: 'fake', tokenType: 'Bearer', scope: '', scopes: [], expiresAt: null,
      obtainedAt: '2026-12-01T09:00:00.000Z', ...account,
    });
    runtime.connectorStore.upsertConnector({ id: 'gmail', tier: 'tier_b', status: 'connected', ...account });
    expect(await stored()).toEqual(['gmail connected dana@northwind.example']);
    expect(ids(await list())).not.toContain('gmail');
    expect((await connect('gmail', { method: 'api_key', values: { apiKey: 'k' } })).statusCode).toBe(404);
    await app.inject({ method: 'POST', url: '/api/connectors/gmail/revoke', payload: {} });
    expect(await stored()).toEqual(['gmail disconnected null']);
  });

  it('says which tools can be connected here, and where the messages of an account go', async () => {
    const overview = async (env: NodeJS.ProcessEnv): Promise<ConnectorsOverviewResponse> =>
      (await setup({ env }).app.inject({ method: 'GET', url: '/api/connectors' })).json();
    const closed = async (env: NodeJS.ProcessEnv) => (await overview(env)).connectors.filter((c) => !c.connectable).map((c) => c.id).sort();
    expect(await closed({})).toEqual(['gmail', 'outlook-zoho']);
    // A client id does not help a tool that nothing reads.
    expect(await closed({ DUSK_OAUTH_OUTLOOK_ZOHO_CLIENT_ID: 'client', DUSK_OAUTH_GMAIL_CLIENT_ID: 'client' })).toEqual(['gmail']);
    expect((await overview({})).defaultWorkspaceId).toBe('studio');
  });

  it('shares one scan between pages that ask together, and is due again after five minutes', async () => {
    let now = Date.parse('2026-12-23T09:00:00.000Z');
    const files = vi.fn(() => []);
    const { runtime, list } = setup({ files, now: () => now });
    await Promise.all([runtime.setup.scan(true), runtime.setup.scan()]);
    expect(files).toHaveBeenCalledTimes(1);
    now += 4 * 60_000;
    expect((await list()).scanDue).toBe(false);
    now += 2 * 60_000;
    expect((await list()).scanDue).toBe(true);
    await runtime.setup.scan();
    expect(files).toHaveBeenCalledTimes(2);
  });
});

describe('Outlook, which was once one tool with Zoho Mail', () => {
  const formerName = 'Outlook / Zoho Mail';

  it('shows a connection an earlier build stored as Outlook, still connected, with its routing and dismissed hint', async () => {
    const { app, runtime, list } = setup();
    const { connectorStore: store, tokenStore } = runtime;
    tokenStore.setToken({
      connectorId: 'outlook-zoho', accessToken: 'fake', refreshToken: 'fake', tokenType: 'Bearer',
      scope: 'Mail.Read Mail.ReadWrite', scopes: ['Mail.Read', 'Mail.ReadWrite'], expiresAt: null, accountLabel: `${formerName} OAuth`,
      authMode: 'oauth_pkce', obtainedAt: '2026-12-01T09:00:00.000Z',
    });
    store.upsertConnector({ id: 'outlook-zoho', tier: 'tier_b', status: 'connected', authMode: 'oauth_pkce', accountLabel: `${formerName} OAuth` });
    store.setWorkspaceRoute('outlook-zoho', 'selected', ['studio']);
    store.dismissNudge('outlook-zoho');
    const body = await list();
    // Nobody has to sign in again, and the stand-in for a missing account name is not shown as an account.
    expect(toolState(tool(body, 'outlook-zoho'))).toBe('connected');
    expect(tool(body, 'outlook-zoho')).toMatchObject({ name: 'Outlook', accountLabel: null });
    const settings: ConnectorsOverviewResponse = (await app.inject({ method: 'GET', url: '/api/connectors' })).json();
    expect(settings.connectors.find((c) => c.id === 'outlook-zoho')).toMatchObject({ name: 'Outlook', status: 'connected', accountLabel: null });
    expect(store.getWorkspaceRoute('outlook-zoho')).toMatchObject({ mode: 'selected', workspaceIds: ['studio'] });
    expect(store.listDismissedNudges()).toContain('outlook-zoho');
  });

  it('stands apart from Zoho Mail, and does not take a Zoho server in an agent app for Outlook', async () => {
    const outlook = CONNECTOR_CATALOG.find(({ id }) => id === 'outlook-zoho')!;
    expect([outlook.name, outlook.description, JSON.stringify(outlook.nudge)].join(' ')).not.toMatch(/zoho/i);
    expect(matchService('zoho-mail', 'mcp.zoho.example')).toBe('zoho-mail');
    expect(matchService('outlook', null)).toBe('outlook-zoho');
    const { scan } = setup({ files: () => [agent('Claude Code', 'zoho-mail', 'zoho-crm', 'linear')] });
    expect((await scan()).lastCheck!.sources[1].summary).toBe('Uses Linear, Zoho Mail and 1 more');
  });

  it('still applies the rules saved under the former name, and to nothing more than before', () => {
    const rule = (matchField: 'sender' | 'source', matchValue: string) =>
      ({ id: 'r', ruleType: 'demote', matchField, matchValue, priorityOverride: 'low', reason: '', active: true, createdAt: '' }) as const;
    const now = '2026-12-23T09:00:00.000Z';
    const signIn = (id: string) => alertCard({ workspaces: [] }, linkedHealthCheck(id, 'broken', 'Sign in again.', now));
    const alert = signIn('outlook-zoho');
    const item = (from: string | null) =>
      linkedItemCard({ connectorId: 'outlook-zoho', externalId: 'm-1', reason: 'Reply', title: 'Review date', where: null, from, url: null, updatedAt: now }, 'studio', now);
    expect(alert.sender).toBe('Outlook account');
    expect(ruleMatchesCard(rule('sender', formerName), alert)).toBe(true);
    expect(ruleMatchesCard(rule('source', formerName), item('Dana Reyes'))).toBe(true);
    expect(ruleMatchesCard(rule('source', 'outlook-zoho'), item('Dana Reyes'))).toBe(true);
    // A rule about the tool itself never reached the people who write through it.
    expect(ruleMatchesCard(rule('sender', formerName), item('dana@outlook.example'))).toBe(false);
    expect(ruleMatchesCard(rule('sender', formerName), signIn('slack'))).toBe(false);
  });
});

describe('what came in from a connected tool', () => {
  it('is shown only for a connected tool, and a refused key asks for a new sign-in', async () => {
    const read = vi.fn((id: string): ToolIntake | 'refused' | null =>
      id === 'plane' ? 'refused' : id === 'github' ? { state: 'read', line: '4 pull requests wait on you' } : null);
    const { list, connect } = setup({ read, settings: (id) => id === 'plane' });
    expect(tool(await list(), 'github').intake).toBeNull();
    expect(read).not.toHaveBeenCalledWith('github');
    await connect('github', { method: 'gh_cli' });
    const body = await list();
    expect(tool(body, 'github').intake).toEqual({ state: 'read', line: '4 pull requests wait on you' });
    expect(tool(body, 'plane')).toMatchObject({ status: 'expired', authMode: 'settings_file', intake: null });
  });

  it('starts a read after a sign-in, and not when that sign-in is renewed later', async () => {
    const { app, runtime, list, onConnected } = setup({
      settings: (id) => id === 'linear',
      env: { DUSK_OAUTH_LINEAR_CLIENT_ID: 'linear-client' },
      oauth: async () => ({ status: 200, body: JSON.stringify({ access_token: SECRET, refresh_token: `${SECRET}-refresh`, scope: 'read', expires_in: 3600 }) }),
    });
    const { state } = (await app.inject({ method: 'POST', url: '/api/connectors/linear/oauth/start', payload: {} })).json();
    expect(onConnected).not.toHaveBeenCalled();
    const back = await app.inject({ method: 'GET', url: `/api/connectors/linear/oauth/callback?code=c&state=${encodeURIComponent(state)}&format=json` });
    expect([back.statusCode, onConnected.mock.calls]).toEqual([200, [['linear']]]);
    // Linear named no account, so the row names none. The chosen account is read, not the settings file.
    expect(tool(await list(), 'linear')).toMatchObject({ status: 'connected', authMode: 'oauth_pkce', accountLabel: null });
    expect(runtime.connectorStore.isFileKeyIgnored('linear')).toBe(true);
    await runtime.oauthManager.refreshToken('linear');
    expect(onConnected).toHaveBeenCalledTimes(1);
  });

  it('starts a read once an account is stored, and not when a key is refused', async () => {
    let status = 401;
    const { connect, onConnected } = setup({ probe: async () => ({ status, ok: status === 200, body: '{"data":{"viewer":{"name":"Me"}}}' }) });
    await connect('linear', { method: 'api_key', values: { apiKey: SECRET } });
    expect(onConnected).not.toHaveBeenCalled();
    status = 200;
    await connect('linear', { method: 'api_key', values: { apiKey: SECRET } });
    await connect('github', { method: 'gh_cli' });
    expect(onConnected.mock.calls).toEqual([['linear'], ['github']]);
  });

});

describe('an account in the running app', () => {
  let bench: AccountsBench;
  afterEach(async () => {
    await bench.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const row = async (id: string) => tool((await bench.app.inject({ method: 'GET', url: '/api/connectors/setup' })).json(), id);
  const post = (url: string) => bench.app.inject({ method: 'POST', url, payload: {} });
  const showIn = async (id: string, workspace: string) => {
    const res = await bench.app.inject({
      method: 'PATCH', url: `/api/connectors/${id}/routing`, payload: { mode: 'selected', workspaceIds: [workspace] },
    });
    expect(res.statusCode).toBe(200);
  };
  const places = () => bench.store.listCards('open').map((card) => card.workspace);
  const elsewhere = () => bench.config.workspaces.map((ws) => ws.id).find((id) => id !== places()[0])!;
  const direct = (id: string, text: string) => ({ id, is_im: true, messages: [{ ts: slackTs(5), user: 'U0DANA', text }] });

  it('moves its items to the workspace the person picks, without waiting for the next timed read', async () => {
    bench = await accountsBench();
    bench.services.github.review = [make.githubPull(7)];
    await bench.connect('github');
    expect(await bench.until(() => places().length === 1)).toBe(true);
    const other = elsewhere();
    await showIn('github', other);
    expect(await bench.until(() => places()[0] === other)).toBe(true);
    expect(places()).toEqual([other]);
  });

  it('moves every stored message at once, also when no read brings it again, and keeps settled ones settled', async () => {
    bench = await accountsBench();
    bench.services.slack.channels = [direct('D1', 'Can you check the offer?'), direct('D2', 'Can you call me back?')];
    await bench.connect('slack');
    expect(await bench.until(() => bench.openCards().length === 2)).toBe(true);
    const answered = bench.store.listComms().find((item) => item.preview.includes('call me'))!;
    expect(bench.store.resolveCommsEvent(answered, 'resolved_by_reconciler')).toBe(true);
    const other = elsewhere();
    bench.services.services.slack.instead = () => ({ status: 503 });
    await showIn('slack', other);
    expect([places(), bench.store.listComms().map((item) => item.workspace)]).toEqual([[other], [other, other]]);
    bench.services.services.slack.instead = undefined;
    await bench.tick();
    await bench.tick();
    expect([places(), bench.store.getCommsById(answered.id)]).toMatchObject([[other], { state: 'waiting', workspace: other }]);
  });

  it('takes a choice that was saved, also when the messages could not move with it, and moves them with the next read', async () => {
    bench = await accountsBench();
    const again = direct('D2', 'Can you call me back?');
    bench.services.slack.channels = [direct('D1', 'Can you check the offer?'), again];
    await bench.connect('slack');
    expect(await bench.until(() => places().length === 2)).toBe(true);
    // Both were answered somewhere else, and the next read brings one of them again.
    const items = bench.store.listComms();
    for (const item of items) expect(bench.store.resolveCommsEvent(item, 'resolved_by_reconciler')).toBe(true);
    bench.services.slack.channels = [again];
    const other = bench.config.workspaces.map((ws) => ws.id).find((id) => id !== items[0].workspace)!;
    vi.spyOn(bench.store, 'moveLinkedComms').mockImplementationOnce(() => {
      throw new Error('database is locked');
    });
    await showIn('slack', other);
    const now = () => items.map(({ id }) => bench.store.getCommsById(id)!);
    expect(await bench.until(() => now().every((item) => item.workspace === other))).toBe(true);
    expect(now().map((item) => item.state)).toEqual(['waiting', 'waiting']);
  });

  it('goes where nothing is chosen once its workspace is removed, and stays there', async () => {
    const place = (id: string, patch: Partial<WorkspaceDefinition> = {}): WorkspaceDefinition =>
      ({ id, label: id, description: '', threadTitlePatterns: [], commsFilePatterns: [], trackerSources: [], ...patch });
    // The title of a message's card would file the card here.
    const left = [place('care', { threadTitlePatterns: ['direct message'] }), place('main', { fallback: true })];
    const configOverride: Partial<RuntimeConfig> = { workspaces: [...left, place('launch')] };
    bench = await accountsBench({ configOverride });
    bench.services.slack.channels = [
      direct('D1', 'Can you check the offer?'), direct('D2', 'Can you call me back?'), direct('D3', 'Can you send the invoice?'),
    ];
    bench.services.github.review = [make.githubPull(7)];
    for (const id of ['slack', 'github'] as const) {
      await bench.connect(id);
      await showIn(id, 'launch');
    }
    expect(await bench.until(() => places().length === 4 && places().every((id) => id === 'launch'))).toBe(true);
    const answered = bench.store.listComms().find((item) => item.preview.includes('call me'))!;
    expect(bench.store.resolveCommsEvent(answered, 'resolved_by_reconciler')).toBe(true);

    configOverride.workspaces = left;
    await bench.restart();
    // First no read brings a message, and then every read brings all of them again.
    for (const instead of [() => ({ status: 503 }), undefined, undefined]) {
      bench.services.services.slack.instead = instead;
      await bench.tick();
      expect(bench.store.listComms().map((item) => item.workspace)).toEqual(['main', 'main', 'main']);
      expect(places()).toEqual(['main', 'main', 'main']);
    }
    expect(bench.store.getCommsById(answered.id)).toMatchObject({ state: 'waiting' });

    // A card that stands elsewhere than its message counts as a change, so open pages hear when it moves.
    const settled = bench.store.linkedAccountState('slack');
    bench.store.db.prepare("UPDATE cards SET workspace = 'care' WHERE channel = 'Slack'").run();
    expect(bench.store.linkedAccountState('slack')).not.toBe(settled);
    expect(bench.store.moveLinkedComms('slack', 'main')).toBe(true);
    expect(bench.store.linkedAccountState('slack')).toBe(settled);
    expect(bench.store.moveLinkedComms('slack', 'main')).toBe(false);
  });

  it('is read again after a check its service answered, and a good read ends a check that failed', async () => {
    bench = await accountsBench();
    const github = bench.services.services.github;
    bench.services.github.review = [make.githubPull(7)];
    github.instead = ({ url }) => (url.pathname === '/user' ? undefined : { status: 502 });
    await bench.connect('github');
    const intake = async () => (await row('github')).intake?.state;
    await vi.waitFor(async () => expect(await intake()).toBe('failed'));
    github.instead = undefined;
    expect((await post('/api/connectors/github/probe')).json().probe.status).toBe('connected');
    await vi.waitFor(async () => expect(await row('github')).toMatchObject({ intake: { state: 'read', line: '1 pull request waits on you' } }));

    github.instead = () => ({ status: 502 });
    expect((await post('/api/connectors/github/probe')).json().probe.status).toBe('error');
    expect((await row('github')).status).toBe('error');
    await bench.tick();
    expect((await row('github')).status).toBe('error');
    github.instead = undefined;
    await bench.tick();
    expect((await row('github')).status).toBe('connected');
  });

  it('stays, with its cards, when a sign-in is started that this computer has no client ID for', async () => {
    bench = await accountsBench();
    bench.services.slack.channels = [direct('D1', 'Can you check the offer?')];
    await bench.connect('slack');
    expect(await bench.until(() => bench.openCards().length === 1)).toBe(true);
    for (const id of ['slack', 'linear']) {
      const started = await post(`/api/connectors/${id}/oauth/start`);
      expect([started.statusCode, started.json()]).toMatchObject([503, { code: 'OAUTH_NOT_CONFIGURED' }]);
      expect(started.json().error).toMatch(new RegExp(`^${BRAND.name} cannot sign in to (Slack|Linear) on this computer, because DUSK_OAUTH_\\w+ is not set\\.$`));
    }
    await bench.tick();
    expect(await row('slack')).toMatchObject({ status: 'connected', authMode: 'api_key' });
    expect(await row('linear')).toMatchObject({ status: 'disconnected', authMode: null });
    expect(bench.openCards()).toHaveLength(1);
  });

  const madeUp = 'local_demo' as never;

  it('is removed at the start when an older version made it up, and nothing else is', async () => {
    const linearEnvFile = path.join(tmp(), 'linear.env');
    fs.writeFileSync(linearEnvFile, 'LINEAR_API_KEY=key-linear\n');
    bench = await accountsBench({ configOverride: { linearEnvFile } });
    bench.services.fill();
    await bench.connect('github');
    await bench.tick();
    const cards = bench.openCards().sort();
    expect(cards).toHaveLength(2);
    // What those versions stored for a tool they could not sign in to.
    const vault = new EncryptedTokenStore({ vaultDir: path.join(bench.root, 'connectors') });
    const accounts = new ConnectorStore(bench.store.db);
    for (const id of ['linear', 'slack']) {
      vault.setToken({
        connectorId: id, accessToken: 'dusk_demo_tok_1', refreshToken: 'dusk_demo_ref_1', tokenType: 'Bearer', scope: 'read', scopes: ['read'],
        expiresAt: null, obtainedAt: '2026-12-01T09:00:00Z', accountLabel: 'Local demo', authMode: madeUp,
      });
      accounts.upsertConnector({ id, tier: 'tier_b', status: 'connected', accountLabel: 'Local demo', authMode: madeUp });
    }
    accounts.setWorkspaceRoute('slack', 'selected', ['work']);

    await bench.restart();
    expect(await row('slack')).toMatchObject({ status: 'disconnected', authMode: null, accountLabel: null, methods: ['api_key'] });
    expect(await row('linear')).toMatchObject({ status: 'connected', authMode: 'settings_file', accountLabel: 'linear.env' });
    expect(await row('github')).toMatchObject({ status: 'connected', authMode: 'api_key' });
    expect(vault.listConnectorIds()).toEqual(['github']);
    await bench.tick();
    expect(bench.openCards().sort()).toEqual(cards);
    expect(new ConnectorStore(bench.store.db).getWorkspaceRoute('slack')).toMatchObject({ mode: 'selected', workspaceIds: ['work'] });
  });

  it('is removed at the start also when the saved keys cannot be opened', async () => {
    bench = await accountsBench();
    await bench.connect('github');
    new ConnectorStore(bench.store.db).upsertConnector({ id: 'slack', tier: 'tier_b', status: 'connected', accountLabel: 'Local demo', authMode: madeUp });
    fs.rmSync(path.join(bench.root, 'connectors', 'connectors.key'));
    await bench.restart();
    expect((await bench.app.inject({ method: 'GET', url: '/api/snapshot' })).statusCode).toBe(200);
    expect(new ConnectorStore(bench.store.db).getConnector('slack')).toMatchObject({ status: 'disconnected', authMode: null });
  });
});

describe('connecting on the spot', () => {
  it('checks a pasted key once, stores it encrypted, and never returns it', async () => {
    const { app, runtime, probe } = setup();
    const res = await app.inject({ method: 'POST', url: '/api/connectors/linear/connect', payload: { method: 'api_key', values: { apiKey: SECRET } } });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(SECRET);
    expect(res.json().service).toMatchObject({ status: 'connected', authMode: 'api_key', accountLabel: 'me@example.test' });
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe.mock.calls[0][0].headers.Authorization).toBe(SECRET);
    expect(runtime.tokenStore.getToken('linear')?.authMode).toBe('api_key');
    const overview = await app.inject({ method: 'GET', url: '/api/connectors' });
    expect(overview.body).not.toContain(SECRET);
    expect(overview.json().connectors.find((c: { id: string }) => c.id === 'linear')).toMatchObject({ status: 'connected', authMode: 'api_key' });
  });

  it('stores nothing when the service refuses the key, and names no key in the error', async () => {
    const { app, runtime } = setup({ probe: async () => ({ status: 401, ok: false, body: '' }) });
    const res = await app.inject({ method: 'POST', url: '/api/connectors/linear/connect', payload: { method: 'api_key', values: { apiKey: SECRET } } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('Linear did not accept that key. Check it and try again.');
    expect(res.body).not.toContain(SECRET);
    expect(runtime.tokenStore.hasToken('linear')).toBe(false);
  });

  it('does not blame the key when the service has had too many requests', async () => {
    const body = JSON.stringify({ message: 'API rate limit exceeded for user ID 1.' });
    const { app, runtime } = setup({ probe: async () => ({ status: 403, ok: false, body }) });
    const res = await app.inject({ method: 'POST', url: '/api/connectors/github/connect', payload: { method: 'api_key', values: { apiKey: SECRET } } });
    expect([res.statusCode, res.json().error]).toEqual([400, 'GitHub asks to be read less often for a while. Try again later.']);
    expect(runtime.tokenStore.hasToken('github')).toBe(false);
  });

  it('checks typed fields before any request', () => {
    expect(() => readApiKeyValues('plane', { apiKey: 'k' })).toThrow('Enter the workspace slug.');
    expect(() => readApiKeyValues('gitlab', { apiKey: 'k', baseUrl: 'http://gitlab.example' })).toThrow('https://');
    expect(readApiKeyValues('gitlab', { apiKey: 'k' }).settings.baseUrl).toBe('https://gitlab.com');
    expect(readApiKeyValues('jira', { apiKey: 'k', site: 'https://team.atlassian.net/', email: 'me@x.test' }).settings.site).toBe('team.atlassian.net');
  });

  it('reuses the GitHub CLI sign-in with no token, checks it, and alerts once when it signs out', async () => {
    const { app, runtime, setGh } = setup();
    const res = await app.inject({ method: 'POST', url: '/api/connectors/github/connect', payload: { method: 'gh_cli' } });
    expect(res.json().service).toMatchObject({ status: 'connected', authMode: 'gh_cli', accountLabel: 'octocat' });
    expect(runtime.tokenStore.hasToken('github')).toBe(false);
    expect(runtime.healthMonitor.scanAllConnectors().alerts).toEqual([]);
    const overview = (await app.inject({ method: 'GET', url: '/api/connectors' })).json();
    expect(overview.connectors.find((c: { id: string }) => c.id === 'github').status).toBe('connected');
    // No answer from gh, or no gh at all, files no alert.
    setGh({ installed: true, login: null, unknown: true });
    expect(await runtime.healthMonitor.probeConnector('github')).toMatchObject({ status: 'connected', needsReconnect: false, alertCard: null });
    setGh({ installed: false, login: null });
    expect(await runtime.healthMonitor.probeConnector('github')).toMatchObject({ status: 'connected', needsReconnect: false, alertCard: null });
    expect(runtime.healthMonitor.listRecoveryAlertCards()).toEqual([]);
    setGh({ installed: true, login: null });
    const probe = await runtime.healthMonitor.probeConnector('github');
    expect(probe).toMatchObject({ ok: false, status: 'expired', needsReconnect: true });
    expect(runtime.healthMonitor.listRecoveryAlertCards().map((c) => c.connectorId)).toEqual(['github']);
    // Disconnecting forgets the connection and leaves the CLI alone.
    await app.inject({ method: 'POST', url: '/api/connectors/github/revoke' });
    expect((await app.inject({ method: 'GET', url: '/api/connectors/setup' })).json().services[0].status).toBe('disconnected');
  });

  it('says in the alert whether the CLI signed out or GitHub refused its token, and what to change', async () => {
    const alert = async (refused?: GhSignIn['refused']) => {
      const { runtime, connect, setGh } = setup();
      await connect('github', { method: 'gh_cli' });
      setGh({ installed: true, login: null, ...(refused && { refused }) });
      return (await runtime.healthMonitor.probeConnector('github')).alertCard?.summary;
    };
    expect(await alert()).toBe('The GitHub CLI is not signed in to github.com. Run gh auth login, or connect GitHub with a token.');
    expect(await alert({ login: 'octocat', fromOutside: false })).toBe('GitHub no longer accepts the sign-in of the GitHub CLI. Run gh auth login, or connect GitHub with a token.');
    expect(await alert({ login: null, fromOutside: true })).toBe(
      'GitHub no longer accepts the token in GH_TOKEN or GITHUB_TOKEN, which the GitHub CLI uses. Put in a new one and start Dusk again, or connect GitHub with a token.'
    );
  });

  it('stops offering the GitHub CLI once it is signed out, and refuses a settings file without a key', async () => {
    const { list, scan, connect, setGh } = setup();
    expect(toolState(tool(await scan(), 'github'))).toBe('found');
    setGh({ installed: true, login: null, unknown: true });
    const unsure = await connect('github', { method: 'gh_cli' });
    expect([unsure.statusCode, unsure.json().error]).toEqual([502, 'GitHub could not check this sign-in. Check the internet connection, then try again. Or connect with a token.']);
    // No answer is not a sign-out, so the sign-in is still offered, also after another scan.
    expect(toolState(tool(await list(), 'github'))).toBe('found');
    expect(tool(await scan(), 'github')).toMatchObject({ methods: ['gh_cli', 'api_key'], ghLogin: 'octocat' });
    setGh({ installed: true, login: null });
    const gone = await connect('github', { method: 'gh_cli' });
    expect(gone.statusCode).toBe(409);
    expect(gone.json().error).toContain('gh auth login');
    const body = await list();
    expect(tool(body, 'github')).toMatchObject({ methods: ['api_key'], ghLogin: null });
    expect(body.lastCheck!.sources[0]).toMatchObject({ state: 'none', summary: 'Not signed in' });
    expect((await connect('linear', { method: 'settings_file' })).statusCode).toBe(409);
  });

  it('says nothing of an older scan once a health check finds the GitHub CLI signed out', async () => {
    const { runtime, list, scan, connect, setGh } = setup();
    await scan();
    await connect('github', { method: 'gh_cli' });
    setGh({ installed: true, login: null });
    await runtime.healthMonitor.probeConnector('github');
    expect(tool(await list(), 'github')).toMatchObject({ status: 'expired', authMode: 'gh_cli', accountLabel: 'octocat', ghLogin: null });
  });

  it('counts a key in the settings file as connected while Dusk reads with it, before any scan', async () => {
    const { app, list, connect } = setup({ settings: (id) => id === 'linear' });
    const before = await list();
    expect(ids(before)[0]).toBe('linear');
    expect(tool(before, 'linear')).toMatchObject({ status: 'connected', authMode: 'settings_file', accountLabel: 'linear.env' });
    // Disconnect leaves the file alone and stops reading it, so the key is found and one press takes it again.
    await app.inject({ method: 'POST', url: '/api/connectors/linear/revoke' });
    const off = tool(await list(), 'linear');
    expect([toolState(off), off.methods]).toEqual(['found', ['sign_in', 'settings_file', 'api_key']]);
    expect((await connect('linear', { method: 'settings_file' })).json().service).toMatchObject({ status: 'connected', authMode: 'settings_file' });
  });

  it('reads with the key the person pasted, not with the one in the settings file', async () => {
    const { runtime, connect, list } = setup({ settings: () => true });
    await connect('linear', { method: 'api_key', values: { apiKey: SECRET } });
    expect(tool(await list(), 'linear')).toMatchObject({ status: 'connected', authMode: 'api_key', accountLabel: 'me@example.test' });
    expect(runtime.connectorStore.isFileKeyIgnored('linear')).toBe(true);
    // The other tracker's file is still in use.
    expect(tool(await list(), 'plane')).toMatchObject({ status: 'connected', authMode: 'settings_file' });
  });

  it('goes on reading with the settings file when the pasted key cannot be stored', async () => {
    const { runtime, connect, list } = setup({ settings: (id) => id === 'linear' });
    vi.spyOn(runtime.tokenStore, 'setToken').mockImplementation(() => { throw new Error('disk full'); });
    expect((await connect('linear', { method: 'api_key', values: { apiKey: SECRET } })).statusCode).toBe(500);
    expect(runtime.connectorStore.isFileKeyIgnored('linear')).toBe(false);
    expect(tool(await list(), 'linear')).toMatchObject({ status: 'connected', authMode: 'settings_file' });
  });

  it('notes nothing about a settings file that holds no key, since that would read as a Disconnect', async () => {
    const { runtime, connect } = setup();
    await connect('linear', { method: 'api_key', values: { apiKey: SECRET } });
    expect(runtime.connectorStore.isFileKeyIgnored('linear')).toBe(false);
  });

  it('keeps the settings file path for Linear and Plane, and alerts when the key goes', async () => {
    let present = true;
    const { app, runtime } = setup({ settings: () => present });
    const res = await app.inject({ method: 'POST', url: '/api/connectors/plane/connect', payload: { method: 'settings_file' } });
    expect(res.json().service).toMatchObject({ status: 'connected', authMode: 'settings_file' });
    expect(runtime.healthMonitor.scanAllConnectors().alerts).toEqual([]);
    present = false;
    expect(runtime.healthMonitor.scanAllConnectors().alerts.map((a) => a.connectorId)).toEqual(['plane']);
  });

  it('refuses a send that answers no message with the true reason', async () => {
    const { app, runtime } = setup({ probe: async () => ({ status: 200, ok: true, body: '{"ok":true,"user":"me","team":"Team"}' }) });
    const res = await app.inject({ method: 'POST', url: '/api/connectors/slack/connect', payload: { method: 'api_key', values: { apiKey: SECRET } } });
    expect(res.statusCode).toBe(200);
    expect(() => runtime.sendGuard.issueConfirmationToken({ connectorId: 'slack', recipient: '#general', body: 'hi' } as never)).toThrow(
      /sends only replies/
    );
  });

  it('says in both lists that a new sign-in is needed once the stored key is gone, also after a check that failed', async () => {
    const { app, runtime, connect, list } = setup({ probe: async () => ({ status: 200, ok: true, body: '{"ok":true,"user":"me","team":"Team"}' }) });
    expect((await connect('slack', { method: 'api_key', values: { apiKey: SECRET } })).statusCode).toBe(200);
    runtime.tokenStore.deleteToken('slack');
    for (const status of ['connected', 'error'] as const) {
      runtime.connectorStore.upsertConnector({ id: 'slack', tier: 'tier_b', status, authMode: 'api_key' });
      const overview: ConnectorsOverviewResponse = (await app.inject({ method: 'GET', url: '/api/connectors' })).json();
      expect([tool(await list(), 'slack').status, overview.connectors.find((c) => c.id === 'slack')?.status]).toEqual(['expired', 'expired']);
    }
  });

  it('probes a stored key the same way it was checked, and alerts when the key is refused', async () => {
    let status = 200;
    const { app, runtime } = setup({ probe: async () => ({ status, ok: status === 200, body: '{"data":{"viewer":{"name":"Me"}}}' }) });
    await app.inject({ method: 'POST', url: '/api/connectors/linear/connect', payload: { method: 'api_key', values: { apiKey: SECRET } } });
    expect((await runtime.healthMonitor.probeConnector('linear')).ok).toBe(true);
    status = 401;
    const probe = await runtime.healthMonitor.probeConnector('linear');
    expect(probe).toMatchObject({ ok: false, status: 'expired' });
    expect(probe.summary).toBe('Linear no longer accepts the key. Connect it again with a new key.');
  });
});
