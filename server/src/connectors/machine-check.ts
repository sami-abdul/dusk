import type {
  ConnectMethod, ConnectRequest, ConnectorAuthMode, ConnectorSetupResponse, ConnectorSetupService,
  MachineCheckMcpFinding, MachineCheckPlanItem, MachineCheckResult, MachineCheckSourceResult,
} from '@dusk/shared/types';
import { BRAND } from '@dusk/shared/brand';
import { readAgentMcpFiles, type AgentMcpFile } from '../adapters/agent-mcp-files.js';
import { ghSignIn, type GhSignIn } from '../adapters/gh-cli.js';
import {
  apiKeyService, apiKeyVerdict, ApiKeyInputError, matchService, readApiKeyValues,
  SETUP_BLURBS, SETUP_SERVICE_ORDER, type ApiKeyValues,
} from './api-keys.js';
import { getConnectorCatalogEntry } from './catalog.js';
import type { HealthProbeTransport } from './health-monitor.js';
import type { OAuthPkceManager } from './oauth-pkce.js';
import { isSignInServiceId } from './sign-in/services.js';
import type { ConnectorStore } from './store.js';
import type { EncryptedTokenStore } from './token-store.js';

/**
 * Setup's tools screen: the machine check the user starts, the list of services, and connecting
 * one on the spot. The check keeps names, logins and which service each MCP server points at, in
 * memory only. Keys are checked with one read request before they are stored.
 */

/** What this device's T3 said about the MCP servers in the user's agent apps. */
export type T3AgentMcpAnswer =
  | { state: 'ok'; servers: { name: string; host: string | null; agents: string[] }[] }
  | { state: 'unpaired' | 'offline' | 'refused' };

export interface ConnectorSetupDeps {
  connectorStore: ConnectorStore;
  tokenStore: EncryptedTokenStore;
  oauthManager: OAuthPkceManager;
  probeTransport: HealthProbeTransport;
  /** This device's T3. Absent in tests and before the environments are wired. */
  t3?: { agentMcpServers(): Promise<T3AgentMcpAnswer>; online(): boolean };
  /** Whether Dusk's own `linear.env` or `plane.env` holds a key. Never the key itself. */
  settingsFileHasKey?: (serviceId: 'linear' | 'plane') => boolean;
  ghSignIn?: () => Promise<GhSignIn>;
  readAgentFiles?: () => AgentMcpFile[];
  now?: () => number;
}

export class ConnectorSetupError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
  }
}

/** Connections that keep no token in Dusk's store. */
export const TOKENLESS_AUTH_MODES: ReadonlySet<ConnectorAuthMode> = new Set(['gh_cli', 'settings_file']);

const SETTINGS_FILE_SERVICES = ['linear', 'plane'] as const;
type SettingsFileService = (typeof SETTINGS_FILE_SERVICES)[number];
const isSettingsFileService = (id: string): id is SettingsFileService => (SETTINGS_FILE_SERVICES as readonly string[]).includes(id);

const CHECK_TIMEOUT_MS = 8_000;

export const MACHINE_CHECK_PLAN: readonly MachineCheckPlanItem[] = [
  {
    source: 'gh_cli',
    label: 'GitHub CLI',
    detail: 'Runs gh auth status to see which account is signed in. The token stays where it is.',
  },
  {
    source: 't3',
    label: 'Your agents in T3',
    detail: 'Asks the T3 on this device which MCP servers your agents use.',
  },
  {
    source: 'agent_files',
    label: 'Agent app settings',
    detail: 'Reads the MCP server names in the settings of Claude Code, Codex, Cursor and Claude Desktop. Keys and tokens in them are skipped.',
  },
  {
    source: 'settings_files',
    label: 'Settings files',
    detail: 'Checks whether linear.env or plane.env has a key in it.',
  },
];

export class ConnectorSetup {
  private last: MachineCheckResult | null = null;
  private readonly now: () => number;

  constructor(private readonly deps: ConnectorSetupDeps) {
    this.now = deps.now ?? Date.now;
  }

  lastCheck() {
    return this.last;
  }

  /** Runs the check. Only a request that carries the user's consent reaches this. */
  async runCheck(): Promise<MachineCheckResult> {
    const sources: MachineCheckSourceResult[] = [];
    const mcp = new Map<string, MachineCheckMcpFinding>();
    const add = (name: string, serviceId: string | null, agents: string[]) => {
      const key = name.toLowerCase();
      const found = mcp.get(key) ?? { name, serviceId, usedBy: [] };
      found.serviceId ??= serviceId;
      found.usedBy = [...new Set([...found.usedBy, ...agents])].slice(0, 8);
      mcp.set(key, found);
    };

    // GitHub CLI
    const gh = await (this.deps.ghSignIn ?? (() => ghSignIn()))().catch(() => ({ installed: false, login: null }));
    sources.push({
      source: 'gh_cli',
      label: 'GitHub CLI',
      state: gh.login ? 'found' : gh.installed ? 'none' : 'unavailable',
      summary: gh.login
        ? `Signed in as ${gh.login}.`
        : gh.installed
          ? 'Installed, but not signed in.'
          : 'Not installed on this machine.',
    });

    // T3
    const t3 = this.deps.t3
      ? await Promise.race([
          this.deps.t3.agentMcpServers().catch((): T3AgentMcpAnswer => ({ state: 'refused' })),
          new Promise<T3AgentMcpAnswer>((resolve) => setTimeout(() => resolve({ state: 'offline' }), CHECK_TIMEOUT_MS).unref()),
        ])
      : ({ state: 'unpaired' } as const);
    if (t3.state === 'ok') {
      for (const server of t3.servers) add(server.name, matchService(server.name, server.host), server.agents);
      sources.push({
        source: 't3',
        label: 'Your agents in T3',
        state: t3.servers.length > 0 ? 'found' : 'none',
        summary: t3.servers.length > 0
          ? `T3 lists ${t3.servers.length} MCP ${t3.servers.length === 1 ? 'server' : 'servers'} in your agents.`
          : 'T3 lists no MCP servers in your agents.',
      });
    } else {
      sources.push({
        source: 't3',
        label: 'Your agents in T3',
        state: 'unavailable',
        summary:
          t3.state === 'unpaired'
            ? `${BRAND.name} is not paired with T3 on this machine yet, so it could not ask. Pair on the Connect your T3 step.`
            : t3.state === 'offline'
              ? `T3 on this machine did not answer, so ${BRAND.name} could not ask.`
              : `T3 did not let ${BRAND.name} read this list.`,
      });
    }

    // Agent app files
    let files: AgentMcpFile[] = [];
    try {
      files = (this.deps.readAgentFiles ?? (() => readAgentMcpFiles()))();
    } catch {
      files = [];
    }
    const readFiles = files.filter((file) => file.state === 'found');
    for (const file of readFiles) {
      for (const server of file.servers) add(server.name, matchService(server.name, server.host, server.hints), [file.agent]);
    }
    const fileServers = readFiles.reduce((sum, file) => sum + file.servers.length, 0);
    sources.push({
      source: 'agent_files',
      label: 'Agent app settings',
      state: fileServers > 0 ? 'found' : readFiles.length > 0 ? 'none' : 'unavailable',
      summary:
        readFiles.length === 0
          ? 'None of these apps has MCP settings on this machine.'
          : `Read ${readFiles.map((file) => file.agent).join(', ')}: ${fileServers} MCP ${fileServers === 1 ? 'server' : 'servers'}.`,
    });

    // Dusk's own settings files
    const settingsFileServices = SETTINGS_FILE_SERVICES.filter((id) => this.settingsFileHasKey(id));
    sources.push({
      source: 'settings_files',
      label: 'Settings files',
      state: settingsFileServices.length > 0 ? 'found' : 'none',
      summary:
        settingsFileServices.length > 0
          ? `Found a key for ${settingsFileServices.map((id) => getConnectorCatalogEntry(id)?.name ?? id).join(' and ')}.`
          : 'No key in linear.env or plane.env.',
    });

    this.last = {
      checkedAt: new Date(this.now()).toISOString(),
      sources,
      ghLogin: gh.login,
      mcpServers: [...mcp.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 200),
      settingsFileServices: [...settingsFileServices],
    };
    return this.last;
  }

  private settingsFileHasKey(id: SettingsFileService) {
    try {
      return this.deps.settingsFileHasKey?.(id) ?? false;
    } catch {
      return false;
    }
  }

  /** The methods a service can be connected with on this host now, best first. */
  methods(id: string): ConnectMethod[] {
    const methods: ConnectMethod[] = [];
    const oauth = this.deps.oauthManager.isOAuthConfigured(id);
    // An install with its own client ID keeps using it for the one sign-in button.
    if (isSignInServiceId(id) && !oauth) methods.push('sign_in');
    if (id === 'github' && this.last?.ghLogin) methods.push('gh_cli');
    // Only what the check the user started found: the settings files are not read before it.
    if (isSettingsFileService(id) && this.last?.settingsFileServices.includes(id)) methods.push('settings_file');
    if (apiKeyService(id)) methods.push('api_key');
    if (oauth) methods.push('oauth');
    return methods;
  }

  service(id: string): ConnectorSetupService {
    const entry = getConnectorCatalogEntry(id);
    if (!entry) throw new ConnectorSetupError(404, 'Unknown service.');
    const state = this.deps.connectorStore.getConnector(id);
    const meta = this.deps.tokenStore.getTokenMetadata(id, this.now());
    const authMode = meta.authMode ?? state?.authMode ?? null;
    const tokenless = authMode !== null && TOKENLESS_AUTH_MODES.has(authMode);
    let status = state?.status ?? 'disconnected';
    if (meta.hasToken && meta.isExpired) status = 'expired';
    else if (!meta.hasToken && !tokenless && status === 'connected') status = 'expired';
    // A local demo stand-in is not an account.
    if (authMode === 'local_demo') status = 'disconnected';
    const usedBy = [...new Set((this.last?.mcpServers ?? []).filter((s) => s.serviceId === id).flatMap((s) => s.usedBy))];
    return {
      id,
      name: entry.name,
      blurb: SETUP_BLURBS[id] ?? entry.description,
      sendPolicy: entry.sendPolicy,
      status,
      authMode: authMode === 'local_demo' ? null : authMode,
      accountLabel: authMode === 'local_demo' ? null : (meta.accountLabel ?? state?.accountLabel ?? null),
      methods: this.methods(id),
      apiKey: apiKeyService(id)?.form ?? null,
      ghLogin: id === 'github' ? (this.last?.ghLogin ?? null) : null,
      usedBy,
    };
  }

  overview(): ConnectorSetupResponse {
    const listed = SETUP_SERVICE_ORDER.filter((id) => getConnectorCatalogEntry(id));
    const services = listed.map((id) => this.service(id));
    // Services the check found on this machine come first, in their usual order.
    const found = (s: ConnectorSetupService) =>
      s.usedBy.length > 0 || s.methods.includes('gh_cli') || s.methods.includes('settings_file');
    services.sort((a, b) => Number(found(b)) - Number(found(a)));
    return {
      services,
      plan: MACHINE_CHECK_PLAN.map((item) => ({ ...item })),
      lastCheck: this.last,
      t3Reachable: this.deps.t3?.online() ?? false,
    };
  }

  async connect(id: string, request: ConnectRequest): Promise<ConnectorSetupService> {
    const entry = getConnectorCatalogEntry(id);
    if (!entry || !(SETUP_SERVICE_ORDER as readonly string[]).includes(id)) throw new ConnectorSetupError(404, 'Unknown service.');
    const nowIso = new Date(this.now()).toISOString();
    // Taken before anything is awaited. A Disconnect or another account connected while the check
    // runs moves it on, and then this check's account is not saved over the one there now.
    const generation = this.deps.connectorStore.getGeneration(id);
    const assertSameAccount = () => {
      if (this.deps.connectorStore.getGeneration(id) !== generation) {
        throw new ConnectorSetupError(409, `${entry.name} was disconnected or connected again while this was checked, so nothing was saved. Try again.`);
      }
    };

    if (request.method === 'gh_cli') {
      if (id !== 'github') throw new ConnectorSetupError(400, 'Only GitHub connects through the GitHub CLI.');
      const gh = await (this.deps.ghSignIn ?? (() => ghSignIn()))().catch(() => ({ installed: false, login: null }));
      if (!gh.login) {
        throw new ConnectorSetupError(409, gh.installed
          ? 'The GitHub CLI is not signed in. Run gh auth login, then try again.'
          : 'The GitHub CLI is not installed on this machine.');
      }
      assertSameAccount();
      this.saveTokenless(id, 'gh_cli', gh.login, nowIso);
      if (this.last) this.last = { ...this.last, ghLogin: gh.login };
      return this.service(id);
    }

    if (request.method === 'settings_file') {
      if (!isSettingsFileService(id) || !this.settingsFileHasKey(id)) {
        throw new ConnectorSetupError(409, `There is no ${entry.name} key in ${id}.env.`);
      }
      this.saveTokenless(id, 'settings_file', `${id}.env`, nowIso);
      return this.service(id);
    }

    let parsed: ReturnType<typeof readApiKeyValues>;
    try {
      parsed = readApiKeyValues(id, request.values as ApiKeyValues);
    } catch (error) {
      if (error instanceof ApiKeyInputError) throw new ConnectorSetupError(400, error.message);
      throw error;
    }
    const { key, settings } = parsed;
    const service = apiKeyService(id)!;
    let response: { status: number; body?: string };
    try {
      response = await this.deps.probeTransport.probe({ ...service.request(key, settings), timeoutMs: CHECK_TIMEOUT_MS });
    } catch {
      throw new ConnectorSetupError(502, `${entry.name} did not answer. Check the address and your connection, then try again.`);
    }
    const verdict = apiKeyVerdict(id, response, settings);
    if (!verdict.ok) {
      throw new ConnectorSetupError(400, verdict.refused
        ? `${entry.name} did not accept that key. Check it and try again.`
        : `${entry.name} answered with an error (HTTP ${response.status}). Check the details and try again.`);
    }
    assertSameAccount();
    this.deps.connectorStore.bumpGeneration(id, nowIso);
    this.deps.tokenStore.setToken({
      connectorId: id,
      accessToken: key,
      refreshToken: null,
      tokenType: 'api_key',
      scope: '',
      scopes: [],
      expiresAt: null,
      obtainedAt: nowIso,
      accountLabel: verdict.account,
      authMode: 'api_key',
      settings: { ...settings } as Record<string, string>,
    });
    this.deps.connectorStore.upsertConnector({
      id,
      tier: 'tier_b',
      status: 'connected',
      accountLabel: verdict.account,
      grantedScopes: [],
      tokenExpiresAt: null,
      connectedAt: nowIso,
      lastProbeAt: nowIso,
      lastProbeOk: true,
      lastProbeLatencyMs: null,
      lastProbeError: null,
      authMode: 'api_key',
      metadata: {},
      updatedAt: nowIso,
    });
    this.deps.connectorStore.recordHealthEvent({
      connectorId: id,
      eventType: 'reauthenticated',
      status: 'ok',
      summary: `${entry.name} connected with a key.`,
      createdAt: nowIso,
    });
    return this.service(id);
  }

  private saveTokenless(id: string, authMode: 'gh_cli' | 'settings_file', account: string, nowIso: string) {
    const entry = getConnectorCatalogEntry(id)!;
    this.deps.connectorStore.bumpGeneration(id, nowIso);
    // A key stored earlier for this service is replaced by the new way in.
    this.deps.tokenStore.deleteToken(id);
    this.deps.connectorStore.upsertConnector({
      id,
      tier: 'tier_b',
      status: 'connected',
      accountLabel: account,
      grantedScopes: [],
      tokenExpiresAt: null,
      connectedAt: nowIso,
      lastProbeAt: nowIso,
      lastProbeOk: true,
      lastProbeLatencyMs: null,
      lastProbeError: null,
      authMode,
      metadata: {},
      updatedAt: nowIso,
    });
    this.deps.connectorStore.recordHealthEvent({
      connectorId: id,
      eventType: 'reauthenticated',
      status: 'ok',
      summary: authMode === 'gh_cli' ? `${entry.name} connected through the GitHub CLI.` : `${entry.name} connected with the key in ${id}.env.`,
      createdAt: nowIso,
    });
  }
}
