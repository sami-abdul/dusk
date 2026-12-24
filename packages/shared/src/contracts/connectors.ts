/**
 * Outside accounts as the server shows them to the browser. Phase 4 owns this file.
 *
 * None of these records has a field for a credential. Tokens stay encrypted in the server's own
 * store, and the server builds each record field by field, so nothing it holds privately rides
 * along. Types that only the server uses, such as the stored token and the catalog's OAuth
 * settings, stay in `server/src/connectors/types.ts`.
 */

/**
 * Every tool Dusk connects to, by the id its connection is stored under. The server's catalog and the
 * web app's logos are both typed by this list, so a tool cannot be added without its logo.
 * `outlook-zoho` is Outlook: the id is older than the name.
 */
export const TOOL_IDS = [
  'github', 'gitlab', 'linear', 'plane', 'jira', 'slack', 'whatsapp', 'missive', 'outlook-zoho', 'gmail',
] as const;
export type ToolId = (typeof TOOL_IDS)[number];

export const CONNECTOR_CATEGORIES = ['code_and_trackers', 'client_and_team_comms'] as const;
export type ConnectorCategory = (typeof CONNECTOR_CATEGORIES)[number];

/**
 * A connector only reads, or prepares drafts that a person confirms one by one. There is no
 * policy for sending without a confirmation.
 */
export const CONNECTOR_SEND_POLICIES = ['confirm_before_send', 'read_only'] as const;
export type ConnectorSendPolicy = (typeof CONNECTOR_SEND_POLICIES)[number];

export const CONNECTOR_STATUSES = ['disconnected', 'connected', 'expired', 'error', 'disabled'] as const;
export type ConnectorConnectionStatus = (typeof CONNECTOR_STATUSES)[number];

/**
 * How a connector was connected. `api_key`: a key the user pasted, stored encrypted. `gh_cli`: the
 * GitHub CLI's own sign-in, with no token kept by Dusk. `settings_file`: a key in Dusk's own
 * `linear.env` or `plane.env`, which Dusk does not copy.
 */
export const CONNECTOR_AUTH_MODES = [
  'oauth_pkce', 'local_demo', 't3_reuse', 'remote_oauth', 'api_key', 'gh_cli', 'settings_file',
] as const;
export type ConnectorAuthMode = (typeof CONNECTOR_AUTH_MODES)[number];

/** Which workspaces a connector feeds: every one, or the listed ones. */
export const WORKSPACE_ROUTE_MODES = ['all', 'selected'] as const;
export type WorkspaceRouteMode = (typeof WORKSPACE_ROUTE_MODES)[number];

export interface WorkspaceRoute {
  mode: WorkspaceRouteMode;
  workspaceIds: string[];
  updatedAt: string | null;
}

/** One permission the operator agrees to, in words, before a connector is used. */
export interface ConnectorScopeDetail {
  scope: string;
  label: string;
  access: 'read' | 'draft' | 'send';
}

/** When a card mentions a connector that is not connected, the inbox may offer it once. */
export interface ConnectorNudgeRule {
  mentionLabel: string;
  ctaLabel: string;
  keywords: string[];
  regexSources: string[];
}

/** The promises the connectors platform makes, sent with every overview so the interface can show them. */
export interface ConnectorPrivacyPolicy {
  diskSweepEnabled: false;
  encryptedTokenStore: true;
  storageCipher: 'AES-256-GCM';
  confirmBeforeSendRequired: true;
  zeroUnattendedExternalSends: true;
}

// ---- Tier A: tools the paired T3 server already has ----

/**
 * A T3 MCP server's name as both the tools screen in setup and Settings accept it. Names may hold
 * a scope such as `@team/server`.
 */
export const T3_MCP_SERVER_NAME_PATTERN = /^[A-Za-z0-9._:@/-]{1,80}$/;

export interface DiscoveredT3McpServer {
  name: string;
  transport: 'http' | 'sse' | 'stdio' | 'unknown';
  endpointSummary: string;
  capabilities: string[];
  status: 'available' | 'degraded' | 'unavailable';
  source: 't3_api';
}

export interface T3McpReuseEntry extends DiscoveredT3McpServer {
  connectorKey: string;
  enabled: boolean;
  routing: WorkspaceRoute;
  updatedAt: string | null;
}

export interface T3McpBridge {
  available: boolean;
  error?: string;
  servers: T3McpReuseEntry[];
}

// ---- Tier C: remote and imported MCP servers ----

export const REMOTE_MCP_TRANSPORTS = ['http', 'sse', 'stdio'] as const;
export type RemoteMcpTransport = (typeof REMOTE_MCP_TRANSPORTS)[number];

/** A remote or imported MCP server. Secrets found in an imported file are removed and only counted. */
export interface RemoteMcpServer {
  id: string;
  name: string;
  transport: RemoteMcpTransport;
  endpoint: string;
  source: 'remote_oauth' | 'imported_mcp';
  oauthIssuer: string | null;
  oauthAuthorizationEndpoint: string | null;
  oauthTokenEndpoint: string | null;
  oauthScopes: string[];
  requiresAuth: boolean;
  status: 'needs_auth' | 'connected' | 'error' | 'disabled';
  redactedSecretsCount: number;
  enabled: boolean;
  routing: WorkspaceRoute;
  createdAt: string;
  updatedAt: string;
}

export interface McpImportPreviewServer {
  name: string;
  transport: RemoteMcpTransport;
  endpoint: string;
  redactedSecretsCount: number;
  redactedCategories: string[];
  requiresAuth: true;
  authGuidance: string;
}

export interface McpImportPreviewResult {
  servers: McpImportPreviewServer[];
  redactedSecretsCount: number;
  redactedCategories: string[];
  notice: string;
  warnings: string[];
}

export type McpImportPreviewResponse = { ok: true } & McpImportPreviewResult;

// ---- Tier B: accounts connected with OAuth ----

/** A card in the inbox that asks the operator to sign in again. */
export interface ConnectorRecoveryAlertCard {
  id: string;
  fingerprint: string;
  connectorId: string;
  connectorName: string;
  kind: 'connector_alert';
  priority: 'high';
  status: 'open';
  title: string;
  summary: string;
  reason: 'token_expired' | 'token_revoked' | 'probe_auth_failed';
  createdAt: string;
  updatedAt: string;
  actionLabel: string;
  actionConnectorId: string;
}

export interface ConnectorProbeSummary {
  ok: boolean | null;
  checkedAt: string | null;
  latencyMs: number | null;
  error: string | null;
  label: string;
}

export interface ConnectorPublicItem {
  id: string;
  name: string;
  category: ConnectorCategory;
  description: string;
  scopes: string[];
  scopeDetails: ConnectorScopeDetail[];
  sendPolicy: ConnectorSendPolicy;
  oauthConfigured: boolean;
  /** The name of the setting that holds the OAuth client id, never its value. */
  clientIdEnvVar: string;
  status: ConnectorConnectionStatus;
  accountLabel: string | null;
  grantedScopes: string[];
  tokenExpiresAt: string | null;
  connectedAt: string | null;
  authMode: ConnectorAuthMode | null;
  probe: ConnectorProbeSummary;
  routing: WorkspaceRoute;
  nudge: ConnectorNudgeRule;
}

/** `GET /api/connectors`. */
export interface ConnectorsOverviewResponse {
  privacy: ConnectorPrivacyPolicy;
  t3Bridge: T3McpBridge;
  connectors: ConnectorPublicItem[];
  remoteMcps: RemoteMcpServer[];
  dismissedNudges: string[];
  healthAlerts: ConnectorRecoveryAlertCard[];
}

export interface OAuthStartResult {
  connectorId: string;
  authorizationUrl: string;
  state: string;
  codeChallengeMethod: 'S256';
  redirectUri: string;
  scopes: string[];
  expiresAt: string;
  oauthConfigured: boolean;
  demoMode: boolean;
  warning: string | null;
}

export type OAuthStartResponse = { ok: true } & OAuthStartResult;

/**
 * The OAuth callback page announces a finished sign-in on this same-origin `BroadcastChannel`, and
 * also posts it to the page that opened the popup, when the popup kept that link. The Connectors
 * view listens on both, and takes a posted message only from its own origin.
 */
export const OAUTH_COMPLETE_CHANNEL = 'command-inbox:oauth-complete';
export const OAUTH_COMPLETE_MESSAGE_TYPE = 'command-inbox:oauth-complete';

export interface OAuthCompleteMessage {
  type: typeof OAUTH_COMPLETE_MESSAGE_TYPE;
  connectorId: string;
  status: 'connected';
  /** Differs per callback page, so a view that hears both announcements reacts once. */
  nonce: string;
}

export interface ConnectorProbeResult {
  connectorId: string;
  ok: boolean;
  status: 'connected' | 'disconnected' | 'expired' | 'error';
  latencyMs: number;
  checkedAt: string;
  summary: string;
  needsReconnect: boolean;
  alertCard: ConnectorRecoveryAlertCard | null;
}

export interface ConnectorProbeResponse {
  ok: boolean;
  probe: ConnectorProbeResult;
}

export interface ConnectorHealthEvent {
  id: string;
  connectorId: string;
  eventType: 'probe_ok' | 'probe_failed' | 'token_expired' | 'token_revoked' | 'reauthenticated';
  status: 'ok' | 'degraded' | 'expired' | 'broken';
  summary: string;
  latencyMs: number | null;
  alertFingerprint: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export type ConnectorHealthSummary = Pick<
  ConnectorPublicItem,
  'id' | 'name' | 'category' | 'status' | 'sendPolicy' | 'tokenExpiresAt' | 'probe'
>;

/** `GET /api/connectors/health`. */
export interface ConnectorHealthResponse {
  ok: boolean;
  privacy: ConnectorPrivacyPolicy;
  checkedCount: number;
  expiredConnectorIds: string[];
  connectors: ConnectorHealthSummary[];
  alerts: ConnectorRecoveryAlertCard[];
  recentEvents: ConnectorHealthEvent[];
}

/** `POST /api/connectors/nudges/dismiss`. */
export interface DismissNudgeResponse {
  ok: true;
  connectorId: string;
  dismissedAt: string;
  dismissedNudges: string[];
}

// ---- Setup: connecting tools on the spot ----

/**
 * The ways a service can be connected, in the order they are offered. `sign_in` needs nothing
 * prepared: Dusk registers itself with the service. `oauth` needs this install's own client ID.
 */
export const CONNECT_METHODS = ['sign_in', 'gh_cli', 'settings_file', 'api_key', 'oauth'] as const;
export type ConnectMethod = (typeof CONNECT_METHODS)[number];

/** Sign-ins already on the computer that Dusk can use as they are, so one press connects them. */
export const READY_METHODS = ['gh_cli', 'settings_file'] as const satisfies readonly ConnectMethod[];
export type ReadyConnectMethod = (typeof READY_METHODS)[number];

/** One field of a key form. Only `apiKey` is secret; the others are stored beside it in the clear. */
export interface ApiKeyField {
  id: 'apiKey' | 'baseUrl' | 'workspace' | 'site' | 'email';
  label: string;
  secret: boolean;
  placeholder: string;
  /** Used when the field is left empty. */
  defaultValue?: string;
  optional?: boolean;
}

export interface ApiKeyForm {
  fields: ApiKeyField[];
  /** Where the user makes a key, in the service's own settings. */
  helpUrl: string;
  /** One line on what to pick when making the key. */
  helpText: string;
}

/** How far Dusk has read a connected tool, in words for the person. */
export interface ToolIntake {
  /**
   * `reading`: no read that began after the connect has stored its items yet. `read`: the line says
   * how much waits there. `failed`: the last read did not work, and the line holds no count.
   */
  state: 'reading' | 'read' | 'failed';
  /** Such as `4 pull requests wait on you`. */
  line: string;
}

/** A tool as setup's tools screen shows it. */
export interface ConnectorSetupService {
  id: string;
  name: string;
  /** What the service brings to the inbox, in a few words. */
  blurb: string;
  sendPolicy: ConnectorSendPolicy;
  status: ConnectorConnectionStatus;
  authMode: ConnectorAuthMode | null;
  accountLabel: string | null;
  /** The methods this host can offer now, best first. Empty when none works yet. */
  methods: ConnectMethod[];
  /** Why this tool has no sign-in in the browser here although it could have one, in a sentence for the person. */
  noSignIn?: string;
  apiKey: ApiKeyForm | null;
  /** The GitHub CLI login the last scan found, for the `gh_cli` method. */
  ghLogin: string | null;
  /** The agent apps the last scan saw using this tool, such as `Claude Code`. */
  usedBy: string[];
  /** What came in since it was connected. Null while it is not connected, or when Dusk reads nothing from it. */
  intake: ToolIntake | null;
  /** What is left of an earlier sign-in at the service, and what to do about it. */
  leftover?: string;
}

/**
 * Where a tool stands. Every screen that lists tools takes it from `toolState`, so one tool cannot
 * say two things.
 */
export const TOOL_STATES = ['connected', 'sign_in_again', 'found', 'not_connected'] as const;
export type ToolState = (typeof TOOL_STATES)[number];

/** The sign-in on the computer that one press connects a tool with, or null when there is none. */
export function readyMethod(service: Pick<ConnectorSetupService, 'methods'>): ReadyConnectMethod | null {
  return READY_METHODS.find((method) => service.methods.includes(method)) ?? null;
}

/**
 * `error` means the last check of the account failed, such as on a timeout. The account is still
 * connected, and `intake` says whether it can be read. `expired` covers a sign-in that ran out and
 * one the service refused.
 */
export function toolState(service: Pick<ConnectorSetupService, 'status' | 'methods' | 'usedBy'>): ToolState {
  if (service.status === 'connected' || service.status === 'error') return 'connected';
  if (service.status === 'expired') return 'sign_in_again';
  return readyMethod(service) || service.usedBy.length > 0 ? 'found' : 'not_connected';
}

/** One place the scan looked at, and how that went. */
export interface MachineCheckSourceResult {
  source: 'gh_cli' | 'agent_app';
  /** The program or app, such as `GitHub CLI` or `Claude Code`. */
  label: string;
  /** `none`: nothing there, also when the app is not on the computer. `failed`: it is there and could not be read. */
  state: 'found' | 'none' | 'failed';
  summary: string;
}

export interface MachineCheckResult {
  checkedAt: string;
  sources: MachineCheckSourceResult[];
}

/** The computer Dusk runs on, for a page that is open on another one. */
export interface DuskComputer {
  name: string;
  mac: boolean;
}

/** `GET /api/connectors/setup`. */
export interface ConnectorSetupResponse {
  /** Connected tools first, then found ones, then the rest. */
  services: ConnectorSetupService[];
  /** The last scan for tools, or null when Dusk has not looked since it started. */
  lastCheck: MachineCheckResult | null;
  /** Whether the person said yes to the scan. Until then Dusk looks at no other app, and the page asks. */
  scanAllowed: boolean;
  /** Whether the last scan is missing or old, so a page that lists tools asks for a new one. Never before the yes. */
  scanDue: boolean;
  computer: DuskComputer;
}

/** `POST /api/connectors/:id/connect`. */
export type ConnectRequest =
  | { method: 'gh_cli' }
  | { method: 'settings_file' }
  | { method: 'api_key'; values: Partial<Record<ApiKeyField['id'], string>> };

export interface ConnectResponse {
  ok: true;
  service: ConnectorSetupService;
}
