import {
  READY_METHODS, toolState, type ConnectMethod, type ConnectRequest, type ConnectorAuthMode, type ConnectorSetupResponse,
  type ConnectorSetupService, type DuskComputer, type MachineCheckResult, type MachineCheckSourceResult,
  type ToolIntake, type ToolState,
} from '@dusk/shared/types';
import { zohoConsole } from '@dusk/shared';
import { BRAND } from '@dusk/shared/brand';
import { askerStillIn, SIGNED_OUT_UNSAVED } from '../access/asker.js';
import { readAgentMcpFiles, type AgentMcpFile } from '../adapters/agent-mcp-files.js';
import { ghAccount, ghSignIn, ghTrouble, type GhSignIn } from '../adapters/gh-cli.js';
import { computerName } from '../this-computer.js';
import {
  apiKeyService, apiKeyVerdict, ApiKeyInputError, isSetupService, matchService, readApiKeyValues,
  SETUP_BLURBS, SETUP_SERVICE_ORDER, ZOHO_FORM, type ApiKeyValues,
} from './api-keys.js';
import { getConnectorCatalogEntry } from './catalog.js';
import { CLOSED_WHY, keptInFile, savedCounts, TOKENLESS_AUTH_MODES } from './closed.js';
import { waitsForFile, type HealthProbeTransport } from './health-monitor.js';
import type { OAuthPkceManager } from './oauth-pkce.js';
import { isSignInServiceId } from './sign-in/services.js';
import { LESS_OFTEN } from './sign-in/words.js';
import type { ConnectorStore } from './store.js';
import { nothingSaved, type EncryptedTokenStore } from './token-store.js';
import { ZohoRefusal, type ZohoAccount } from './zoho/account.js';
import { ZOHO_MAIL, zohoRegionOf } from './zoho/oauth.js';

/**
 * The list of tools: the scan of this computer, where each tool stands, and connecting one on the
 * spot. The scan waits for the person's yes, which is stored. It sends nothing, and it keeps names,
 * logins and which tool each MCP entry points at, in memory only. Keys are checked with one read
 * request before they are stored.
 */

export interface ConnectorSetupDeps {
  connectorStore: ConnectorStore;
  tokenStore: EncryptedTokenStore;
  oauthManager: OAuthPkceManager;
  probeTransport: HealthProbeTransport;
  /** Whether Dusk's own `linear.env` or `plane.env` holds a key. Never the key itself. */
  settingsFileHasKey?: (serviceId: 'linear' | 'plane') => boolean;
  /** Whether Dusk can read with that key as it is. Plane also needs an address and a workspace. */
  settingsFileUsable?: (serviceId: 'linear' | 'plane') => boolean;
  /** Asks GitHub whether the GitHub CLI's sign-in works. A stand-in for it stands in for `ghAccount` too. */
  ghSignIn?: () => Promise<GhSignIn>;
  /** The GitHub CLI's sign-in by its own settings, which is all the scan looks at. */
  ghAccount?: () => Promise<GhSignIn>;
  readAgentFiles?: () => AgentMcpFile[];
  /** What came in from a connected tool, or `refused` when it turned down the key Dusk reads with. */
  read?: (connectorId: string) => ToolIntake | 'refused' | null;
  /** Why a sign-in in the browser could not bring in this tool's items here, as a sentence without its dot, or null when it can. */
  noSignIn?: (connectorId: string) => string | null;
  /** What the person should know of an earlier sign-in that its service did not say it ended. */
  leftover?: (connectorId: string) => string | null;
  /** The person's Zoho mailbox, whose form begins a session instead of saving a key. */
  zoho: Pick<ZohoAccount, 'connect' | 'keptClient'>;
  computer?: () => DuskComputer;
  now?: () => number;
}

export class ConnectorSetupError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
  }
}

/**
 * The account a stored label names. Some sign-in answers name none, and the store then keeps the
 * tool's name of that day with "OAuth" behind it, which says nothing about the account.
 */
export function accountName(label: string | null, authMode: ConnectorAuthMode | null): string | null {
  return authMode === 'oauth_pkce' && label?.endsWith(' OAuth') ? null : label;
}

const SETTINGS_FILE_SERVICES = ['linear', 'plane'] as const;
type SettingsFileService = (typeof SETTINGS_FILE_SERVICES)[number];
const isSettingsFileService = (id: string): id is SettingsFileService => (SETTINGS_FILE_SERVICES as readonly string[]).includes(id);

const CHECK_TIMEOUT_MS = 8_000;
/** A page that lists tools asks for a new scan once the last one is older than this. */
const SCAN_FRESH_MS = 5 * 60_000;

/** The last scan. The login and the apps reach a page only through the tools they belong to. */
interface Scan extends MachineCheckResult {
  gh: GhSignIn;
  /** The agent apps that use each tool, by its id. */
  usedBy: ReadonlyMap<string, readonly string[]>;
}

const thisComputer = (): DuskComputer => ({ name: computerName(), mac: process.platform === 'darwin' });

function ghResult(gh: GhSignIn): MachineCheckSourceResult {
  const place = { source: 'gh_cli', label: 'GitHub CLI' } as const;
  if (gh.login) return { ...place, state: 'found', summary: `Signed in as ${gh.login}` };
  if (gh.unnamed) return { ...place, state: 'found', summary: 'Signed in with a token' };
  if (gh.unknown) return { ...place, state: 'failed', summary: 'Did not answer' };
  if (gh.refused) return { ...place, state: 'none', summary: 'GitHub no longer accepts its sign-in' };
  return { ...place, state: 'none', summary: gh.installed ? 'Not signed in' : 'Not installed' };
}

/** An answer that cannot be read is not a sign-out. */
const NO_ANSWER: GhSignIn = { installed: true, login: null, unknown: true };

const toolName = (id: string) => getConnectorCatalogEntry(id)?.name ?? id;

/** What an agent app's settings name: the tools Dusk can connect, and how many others. */
function agentWords(file: AgentMcpFile, tools: string[], others: number): Pick<MachineCheckSourceResult, 'state' | 'summary'> {
  if (file.state === 'unreadable') return { state: 'failed', summary: 'Its settings could not be read' };
  if (tools.length === 0) {
    return { state: 'none', summary: others > 0 ? `Uses ${others} ${others === 1 ? 'tool' : 'tools'} ${BRAND.name} does not connect to` : 'No tools set up' };
  }
  const names = others > 0 ? [...tools, `${others} more`] : tools;
  return { state: 'found', summary: `Uses ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ` : ''}${names[names.length - 1]}` };
}

/** Tools the person connected come first, then found ones, then the rest. */
const RANK: Readonly<Record<ToolState, number>> = { connected: 0, locked: 0, sign_in_again: 0, found: 1, not_connected: 2 };

export class ConnectorSetup {
  private last: Scan | null = null;
  /** The answer when GitHub last refused the GitHub CLI's sign-in. It counts for that account until GitHub takes it or the person presses the scan button. */
  private refused: GhSignIn | null = null;
  private scanning: Promise<void> | null = null;
  private readonly now: () => number;

  constructor(private readonly deps: ConnectorSetupDeps) {
    this.now = deps.now ?? Date.now;
  }

  /**
   * Looks for tools on this computer, once the person said yes. The first yes is kept, so later
   * scans need none. Pages that ask at the same time share one scan.
   */
  async scan(yes = false): Promise<void> {
    if (yes) {
      this.deps.connectorStore.allowScan(new Date(this.now()).toISOString());
      this.refused = null;
    }
    if (!this.deps.connectorStore.isScanAllowed()) {
      throw new ConnectorSetupError(403, `${BRAND.name} looks for tools on this computer only after you say yes.`);
    }
    this.scanning ??= this.look().finally(() => {
      this.scanning = null;
    });
    return this.scanning;
  }

  private async look(): Promise<void> {
    let answer = await (this.deps.ghAccount ?? this.deps.ghSignIn ?? (() => ghAccount()))().catch(() => NO_ANSWER);
    // The settings go on naming an account whose sign-in GitHub refused.
    const was = this.refused;
    if (was && (answer.login || answer.unnamed) && (was.refused?.login ?? answer.login) === answer.login) answer = was;
    let files: AgentMcpFile[] = [];
    try {
      files = (this.deps.readAgentFiles ?? (() => readAgentMcpFiles()))();
    } catch {
      files = [];
    }
    const usedBy = new Map<string, string[]>();
    const sources = [ghResult(answer)];
    for (const file of files) {
      const ids = file.servers.map((server) => matchService(server.name, server.host, server.hints));
      // A tool this install cannot connect is not on the list, so it is not named here either.
      const tools = SETUP_SERVICE_ORDER.filter((id) => ids.includes(id) && this.offered(id));
      for (const id of tools) usedBy.set(id, [...(usedBy.get(id) ?? []), file.agent]);
      const others = ids.filter((id) => !id || !(tools as readonly string[]).includes(id)).length;
      sources.push({ source: 'agent_app', label: file.agent, ...agentWords(file, tools.map(toolName), others) });
    }
    // No answer is not a sign-out, so the sign-in the scan before found is still offered.
    const gh = answer.unknown ? (this.last?.gh ?? answer) : answer;
    this.last = { checkedAt: new Date(this.now()).toISOString(), sources, gh, usedBy };
  }

  /**
   * Asks GitHub whether the GitHub CLI's sign-in works, for a connect and for the health checks. The
   * rows and the scan's result follow the answer, so a sign-in that is gone is not offered again.
   */
  async ghSignIn(): Promise<GhSignIn> {
    const gh = await (this.deps.ghSignIn ?? (() => ghSignIn()))().catch(() => NO_ANSWER);
    if (gh.unknown) return gh;
    this.refused = gh.refused ? gh : null;
    if (this.last) {
      this.last = { ...this.last, gh, sources: this.last.sources.map((s) => (s.source === 'gh_cli' ? ghResult(gh) : s)) };
    }
    return gh;
  }

  private settingsFileHasKey(id: SettingsFileService) {
    try {
      return this.deps.settingsFileHasKey?.(id) ?? false;
    } catch {
      return false;
    }
  }

  private settingsFileReady(id: SettingsFileService) {
    return this.settingsFileHasKey(id) && (this.deps.settingsFileUsable?.(id) ?? true);
  }

  /**
   * The ways a tool can be connected on this computer now, best first. While the saved keys and
   * sign-ins cannot be opened, only those that save none are left, and none for a tool that has one
   * there: it could not be taken away, and would be back with the file.
   */
  methods(id: string): ConnectMethod[] {
    const ways = this.ways(id);
    if (ways.length === 0 || !this.deps.tokenStore.closed()) return ways;
    if (keptInFile(this.deps.connectorStore.getConnector(id))) return [];
    return ways.filter((way) => (READY_METHODS as readonly ConnectMethod[]).includes(way));
  }

  /** Every way this computer has to connect a tool. None for a tool Dusk does not read yet. */
  private ways(id: string): ConnectMethod[] {
    const methods: ConnectMethod[] = [];
    if (!isSetupService(id)) return methods;
    const oauth = this.deps.oauthManager.isOAuthConfigured(id);
    // An install with its own client ID keeps using it for the one sign-in button.
    if (isSignInServiceId(id) && !oauth && !this.deps.noSignIn?.(id)) methods.push('sign_in');
    if (id === 'github' && (this.last?.gh.login || this.last?.gh.unnamed)) methods.push('gh_cli');
    if (isSettingsFileService(id) && this.settingsFileReady(id)) methods.push('settings_file');
    if (apiKeyService(id) || id === ZOHO_MAIL) methods.push('api_key');
    if (oauth) methods.push('oauth');
    return methods;
  }

  /** Whether the list shows this tool: there is a way to connect it here, or a connection is stored. */
  private offered(id: string): boolean {
    return this.ways(id).length > 0 || RANK[toolState(this.service(id))] === 0;
  }

  /** Whether any tool is connected, or was and has to be connected again. */
  anyConnected(): boolean {
    return SETUP_SERVICE_ORDER.some((id) => getConnectorCatalogEntry(id) && RANK[toolState(this.service(id))] === 0);
  }

  service(id: string): ConnectorSetupService {
    const entry = getConnectorCatalogEntry(id);
    if (!entry) throw new ConnectorSetupError(404, 'Unknown service.');
    const state = this.deps.connectorStore.getConnector(id);
    // Null while nobody can look at what is saved. The tool then stays as it was.
    const saved = savedCounts(state) ? this.deps.tokenStore.lookUp(id, this.now()) : nothingSaved();
    const meta = saved ?? nothingSaved();
    let authMode = meta.authMode ?? state?.authMode ?? null;
    let accountLabel = meta.accountLabel ?? state?.accountLabel ?? null;
    let status = state?.status ?? 'disconnected';
    const tokenless = authMode !== null && TOKENLESS_AUTH_MODES.has(authMode);
    if (meta.hasToken && meta.isExpired) status = 'expired';
    else if (meta.hasToken && waitsForFile(state)) status = 'connected';
    else if (saved && !meta.hasToken && !tokenless && (status === 'connected' || status === 'error')) status = 'expired';
    // A key that lacks what it needs to be read with, such as Plane's address, connects nothing.
    if (authMode === 'settings_file' && isSettingsFileService(id) && this.settingsFileHasKey(id) && !this.settingsFileReady(id)) {
      [status, authMode, accountLabel] = ['disconnected', null, null];
    }
    // The key in linear.env or plane.env wins over any other way in, so while Dusk reads with it,
    // it is the connection, also when nobody pressed Connect.
    if (isSettingsFileService(id) && this.fileKeyInUse(id) && !(authMode === 'settings_file' && status === 'expired')) {
      [status, authMode, accountLabel] = ['connected', 'settings_file', `${id}.env`];
    }
    accountLabel = accountName(accountLabel, authMode);
    const kept = keptInFile(state) && authMode !== 'settings_file' && !meta.hasToken;
    const locked = kept && !saved;
    let intake: ToolIntake | null = null;
    if (!locked && (status === 'connected' || status === 'error')) {
      const read = this.deps.read?.(id) ?? null;
      if (read === 'refused') status = 'expired';
      else intake = read;
    }
    const methods = this.methods(id);
    const noSignIn = isSignInServiceId(id) && !methods.includes('oauth') ? this.deps.noSignIn?.(id) : null;
    const leftover = this.deps.leftover?.(id);
    const client = id === ZOHO_MAIL && status === 'expired' ? this.deps.zoho.keptClient() : null;
    const region = client && zohoRegionOf(client);
    return {
      id,
      name: entry.name,
      blurb: SETUP_BLURBS[id] ?? entry.description,
      sendPolicy: entry.sendPolicy,
      status,
      authMode,
      accountLabel,
      methods,
      ...(noSignIn ? { noSignIn: `${noSignIn}.` } : {}),
      apiKey: id === ZOHO_MAIL ? { ...ZOHO_FORM, ...(region && { helpUrl: zohoConsole(region) }) } : apiKeyService(id)?.form ?? null,
      ghLogin: id === 'github' ? (this.last?.gh.login ?? null) : null,
      usedBy: [...(this.last?.usedBy.get(id) ?? [])],
      intake,
      ...(region ? { needsOnlyCode: true as const } : {}),
      ...(leftover ? { leftover } : {}),
      ...(locked ? { locked } : {}),
      ...(kept && saved ? { gone: true } : {}),
    };
  }

  /** Whether Dusk reads this tracker with the key in its own settings file now. */
  private fileKeyInUse(id: SettingsFileService): boolean {
    return this.settingsFileReady(id) && !this.deps.connectorStore.isFileKeyIgnored(id);
  }

  /** The same for one that was connected another way, whose own key or sign-in then does not matter. */
  fileKeyWins(id: string): boolean {
    return isSettingsFileService(id) && this.deps.connectorStore.getConnector(id)?.authMode !== 'settings_file' && this.fileKeyInUse(id);
  }

  /**
   * The person chose an account by hand, so a key in linear.env or plane.env no longer wins over it.
   * With no key there, nothing is noted: to the readers that note alone means a Disconnect.
   */
  holdFileKey(id: string): void {
    if (isSettingsFileService(id) && this.settingsFileHasKey(id)) {
      this.deps.connectorStore.setFileKeyIgnored(id, new Date(this.now()).toISOString());
    }
  }

  overview(): ConnectorSetupResponse {
    const services = SETUP_SERVICE_ORDER.filter((id) => getConnectorCatalogEntry(id) && this.offered(id)).map((id) => this.service(id));
    services.sort((a, b) => RANK[toolState(a)] - RANK[toolState(b)]);
    const { last } = this;
    const { closed, folder } = this.saved();
    const scanAllowed = this.deps.connectorStore.isScanAllowed();
    return {
      services,
      ...(closed ? { closed: { reason: closed.reason, why: CLOSED_WHY[closed.reason], folder } } : {}),
      lastCheck: last && { checkedAt: last.checkedAt, sources: last.sources },
      scanAllowed,
      scanDue: scanAllowed && (!last || this.now() - Date.parse(last.checkedAt) > SCAN_FRESH_MS),
      computer: (this.deps.computer ?? thisComputer)(),
    };
  }

  private saved() {
    const { tokenStore } = this.deps;
    return { closed: tokenStore.closed(), folder: tokenStore.vaultDir ?? '' };
  }

  /** Puts a new file in the place of the saved keys and sign-ins that cannot be opened. The old one stays beside it. */
  startNewFile(): void {
    try {
      this.deps.tokenStore.startNewFile(this.now());
    } catch (err) {
      console.warn('[connectors] a new file for keys and sign-ins could not be started:', err);
      throw new ConnectorSetupError(409, `${BRAND.name} could not start a new file in ${this.saved().folder}. Check that it may write there, then try again.`);
    }
  }

  async connect(id: string, request: ConnectRequest): Promise<ConnectorSetupService> {
    const entry = getConnectorCatalogEntry(id);
    if (!entry || !isSetupService(id)) throw new ConnectorSetupError(404, 'Unknown service.');
    // Said before anybody is asked: a key could not be saved, and one that is there could not be replaced.
    const replaces = keptInFile(this.deps.connectorStore.getConnector(id));
    if (request.method === 'api_key' || replaces) this.deps.tokenStore.assertOpen();
    // Taken before anything is awaited. A Disconnect or another account connected while the check
    // runs moves it on, and then this check's account is not saved over the one there now.
    const generation = this.deps.connectorStore.getGeneration(id);
    const assertMayStillSave = () => {
      if (!askerStillIn()) throw new ConnectorSetupError(409, SIGNED_OUT_UNSAVED);
      if (this.deps.connectorStore.getGeneration(id) !== generation) {
        throw new ConnectorSetupError(409, `${entry.name} was disconnected or connected again while this was checked, so nothing was saved. Try again.`);
      }
    };

    if (request.method === 'gh_cli') {
      if (id !== 'github') throw new ConnectorSetupError(400, 'Only GitHub connects through the GitHub CLI.');
      const gh = await this.ghSignIn();
      if (gh.unknown) throw new ConnectorSetupError(502, 'GitHub could not check this sign-in. Check the internet connection, then try again. Or connect with a token.');
      if (!gh.login) {
        const next = !gh.installed ? 'Connect with a token.'
          : gh.refused?.fromOutside ? 'Connect with another token.'
          : 'Run gh auth login in a terminal, then scan again. Or connect with a token.';
        throw new ConnectorSetupError(409, `${ghTrouble(gh)} ${next}`);
      }
      assertMayStillSave();
      this.saveTokenless(id, 'gh_cli', gh.login);
      return this.service(id);
    }

    if (request.method === 'settings_file') {
      if (!isSettingsFileService(id) || !this.settingsFileHasKey(id)) {
        throw new ConnectorSetupError(409, `There is no ${entry.name} key in ${id}.env.`);
      }
      if (!this.settingsFileReady(id)) {
        throw new ConnectorSetupError(409, `The key in ${id}.env needs an address and a workspace in ${BRAND.name}'s settings. Or connect with a key here.`);
      }
      this.saveTokenless(id, 'settings_file', `${id}.env`);
      return this.service(id);
    }

    let parsed: ReturnType<typeof readApiKeyValues>;
    try {
      if (id === ZOHO_MAIL) {
        await this.deps.zoho.connect(request.values as ApiKeyValues, assertMayStillSave);
        return this.service(id);
      }
      parsed = readApiKeyValues(id, request.values as ApiKeyValues);
    } catch (error) {
      if (error instanceof ApiKeyInputError) throw new ConnectorSetupError(400, error.message);
      if (error instanceof ZohoRefusal) throw new ConnectorSetupError(error.statusCode, error.message);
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
      throw new ConnectorSetupError(400, verdict.refused ? `${entry.name} did not accept that key. Check it and try again.`
        : verdict.tooMany ? `${entry.name} ${LESS_OFTEN}. Try again later.`
        : `${entry.name} answered with an error (HTTP ${response.status}). Check the details and try again.`);
    }
    assertMayStillSave();
    const nowIso = new Date(this.now()).toISOString();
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
      metadata: verdict.me ? { me: verdict.me } : {},
      updatedAt: nowIso,
    });
    // Only once the key is stored: if that fails, the settings file is still read.
    this.holdFileKey(id);
    this.deps.connectorStore.recordHealthEvent({
      connectorId: id,
      eventType: 'reauthenticated',
      status: 'ok',
      summary: `${entry.name} connected with a key.`,
      createdAt: nowIso,
    });
    return this.service(id);
  }

  private saveTokenless(id: string, authMode: 'gh_cli' | 'settings_file', account: string) {
    const entry = getConnectorCatalogEntry(id)!;
    const nowIso = new Date(this.now()).toISOString();
    this.deps.connectorStore.bumpGeneration(id, nowIso);
    // A key stored earlier for this service is replaced by the new way in. `connect` made sure that
    // none is in a file that cannot be opened.
    if (!this.deps.tokenStore.closed()) this.deps.tokenStore.deleteToken(id);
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
