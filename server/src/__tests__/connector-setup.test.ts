import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentMcpFilePaths, parseCodexToml, parseJsonMcp, readAgentMcpFiles } from '../adapters/agent-mcp-files.js';
import { ghSignIn, parseGhAuthStatus } from '../adapters/gh-cli.js';
import {
  ConnectorStore,
  createConnectorRuntime,
  matchService,
  readApiKeyValues,
  registerConnectorRoutes,
  type HealthProbeTransport,
} from '../connectors/index.js';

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
  gh?: { installed: boolean; login: string | null; unknown?: boolean };
  files?: () => ReturnType<typeof readAgentMcpFiles>;
  settings?: (id: 'linear' | 'plane') => boolean;
  t3?: { state: 'ok'; servers: { name: string; host: string | null; agents: string[] }[] } | { state: 'unpaired' };
} = {}) {
  const store = new ConnectorStore(':memory:');
  const probe = vi.fn(opts.probe ?? (async () => ({ status: 200, ok: true, body: '{"data":{"viewer":{"email":"me@example.test"}}}' })));
  let gh = opts.gh ?? { installed: true, login: 'octocat' };
  const runtime = createConnectorRuntime({
    db: store.db,
    vaultDir: null,
    allowedOrigins: new Set(['http://127.0.0.1:8471']),
    defaultOrigin: 'http://127.0.0.1:8471',
    env: {},
    probeTransport: { probe },
    setup: {
      ghSignIn: async () => gh,
      readAgentFiles: opts.files ?? (() => []),
      settingsFileHasKey: opts.settings ?? (() => false),
      t3: { agentMcpServers: async () => opts.t3 ?? { state: 'unpaired' }, online: () => opts.t3?.state === 'ok' },
    },
  });
  const app = Fastify();
  registerConnectorRoutes(app, runtime);
  return { app, runtime, probe, setGh: (next: typeof gh) => (gh = next) };
}

describe('the GitHub CLI adapter', () => {
  it('reads the active login from old and new output, and never asks for the token', async () => {
    expect(parseGhAuthStatus('github.com\n  ✓ Logged in to github.com as octocat (oauth_token)\n')).toBe('octocat');
    expect(
      parseGhAuthStatus(
        'github.com\n  ✓ Logged in to github.com account other (keyring)\n  - Active account: false\n' +
          '  ✓ Logged in to github.com account octocat (keyring)\n  - Active account: true\n  - Token: gho_****\n'
      )
    ).toBe('octocat');
    const run = vi.fn(async (_args: string[]) => ({ code: 0, stdout: '', stderr: 'Logged in to github.com account octocat (keyring)' }));
    expect(await ghSignIn(run)).toEqual({ installed: true, login: 'octocat' });
    expect(run.mock.calls[0][0]).not.toContain('--show-token');
    expect(await ghSignIn(async () => null)).toEqual({ installed: false, login: null });
    expect(await ghSignIn(async () => ({ code: 1, stdout: '', stderr: 'not logged in' }))).toEqual({ installed: true, login: null });
    // A timeout or network error is not a sign-out, and a bad token on another account does not hide the login.
    expect(await ghSignIn(async () => ({ code: -1, stdout: '', stderr: '' }))).toEqual({ installed: true, login: null, unknown: true });
    expect(
      await ghSignIn(async () => ({ code: 1, stdout: 'github.com\n  ✓ Logged in to github.com account octocat (keyring)\n  - Active account: true\n', stderr: '' }))
    ).toEqual({ installed: true, login: 'octocat' });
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

describe('setup tools list and machine check', () => {
  it('lists every setup service but Gmail and the WhatsApp bridge, and plans the check without running it', async () => {
    const files = vi.fn(() => []);
    const { app } = setup({ files });
    const res = await app.inject({ method: 'GET', url: '/api/connectors/setup' });
    const body = res.json();
    expect(body.services.map((s: { id: string }) => s.id)).toEqual(['github', 'linear', 'plane', 'gitlab', 'jira', 'slack', 'missive', 'outlook-zoho']);
    expect(body.plan.map((p: { source: string }) => p.source)).toEqual(['gh_cli', 't3', 'agent_files', 'settings_files']);
    expect(body.lastCheck).toBeNull();
    expect(body.t3Reachable).toBe(false);
    expect(body.services.find((s: { id: string }) => s.id === 'outlook-zoho').methods).toEqual([]);
    expect(files).not.toHaveBeenCalled();
  });

  it('refuses the check without consent, and with it finds what the machine has without secrets', async () => {
    const files = vi.fn(() => [{ agent: 'Codex' as const, state: 'found' as const, servers: [{ name: 'linear', host: 'mcp.linear.app', hints: [] }] }]);
    const { app } = setup({ files, settings: (id) => id === 'plane', t3: { state: 'ok', servers: [{ name: 'GitLab tools', host: null, agents: ['Claude Code'] }] } });
    expect((await app.inject({ method: 'POST', url: '/api/connectors/machine-check', payload: {} })).statusCode).toBe(400);
    expect(files).not.toHaveBeenCalled();
    const res = await app.inject({ method: 'POST', url: '/api/connectors/machine-check', payload: { consent: true } });
    const body = res.json();
    expect(body.lastCheck.ghLogin).toBe('octocat');
    expect(body.lastCheck.settingsFileServices).toEqual(['plane']);
    const byId = Object.fromEntries(body.services.map((s: { id: string }) => [s.id, s]));
    expect(byId.github.methods).toEqual(['gh_cli', 'api_key']);
    // A key that is already here needs no trip to the browser. Without one, signing in comes first.
    expect(byId.plane.methods).toEqual(['settings_file', 'sign_in', 'api_key']);
    for (const id of ['linear', 'gitlab', 'jira']) expect(byId[id].methods).toEqual(['sign_in', 'api_key']);
    expect(byId.slack.methods).not.toContain('sign_in');
    expect(byId.linear.usedBy).toEqual(['Codex']);
    expect(byId.gitlab.usedBy).toEqual(['Claude Code']);
    // Found services come first.
    expect(body.services.slice(0, 4).map((s: { id: string }) => s.id).sort()).toEqual(['github', 'gitlab', 'linear', 'plane']);
  });

  it('says it could not ask T3 when this device is not paired', async () => {
    const { app } = setup();
    const body = (await app.inject({ method: 'POST', url: '/api/connectors/machine-check', payload: { consent: true } })).json();
    const t3 = body.lastCheck.sources.find((s: { source: string }) => s.source === 't3');
    expect(t3.state).toBe('unavailable');
    expect(t3.summary).toContain('is not paired with T3 on this machine yet');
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

  it('refuses the GitHub CLI when it is not signed in, and a settings file without a key', async () => {
    const { app } = setup({ gh: { installed: true, login: null } });
    const gh = await app.inject({ method: 'POST', url: '/api/connectors/github/connect', payload: { method: 'gh_cli' } });
    expect(gh.statusCode).toBe(409);
    expect(gh.json().error).toContain('gh auth login');
    const file = await app.inject({ method: 'POST', url: '/api/connectors/linear/connect', payload: { method: 'settings_file' } });
    expect(file.statusCode).toBe(409);
  });

  it('does not read the settings files before the check the user starts', async () => {
    const settings = vi.fn(() => true);
    const { app } = setup({ settings });
    const before = (await app.inject({ method: 'GET', url: '/api/connectors/setup' })).json();
    expect(settings).not.toHaveBeenCalled();
    expect(before.services.find((s: { id: string }) => s.id === 'linear').methods).not.toContain('settings_file');
    await app.inject({ method: 'POST', url: '/api/connectors/machine-check', payload: { consent: true } });
    const after = (await app.inject({ method: 'GET', url: '/api/connectors/setup' })).json();
    expect(after.services.find((s: { id: string }) => s.id === 'linear').methods).toContain('settings_file');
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

  it('refuses a send through a key connection with the true reason', async () => {
    const { app, runtime } = setup({ probe: async () => ({ status: 200, ok: true, body: '{"ok":true,"user":"me","team":"Team"}' }) });
    const res = await app.inject({ method: 'POST', url: '/api/connectors/slack/connect', payload: { method: 'api_key', values: { apiKey: SECRET } } });
    expect(res.statusCode).toBe(200);
    expect(() => runtime.sendGuard.issueConfirmationToken({ connectorId: 'slack', recipient: '#general', body: 'hi' } as never)).toThrow(
      /connected with a key/
    );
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
