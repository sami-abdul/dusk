/**
 * The services a person signs in to with no key and no app registered beforehand. Each lets an app
 * register itself and then signs the person in through the browser. Dusk starts from the one address
 * here, and its public metadata names every other address used.
 */
export const SIGN_IN_SERVICE_IDS = ['linear', 'jira', 'plane', 'gitlab'] as const;
export type SignInServiceId = (typeof SIGN_IN_SERVICE_IDS)[number];

export interface SignInService {
  /** The address Dusk reads from, exactly as the service names itself. */
  resource: string;
  /** The company's own domain. No request goes anywhere else. */
  domain: string;
  /** Domains a link to an item may lead to. */
  linkDomains: readonly string[];
  /** The least access with which the person's items can be read. */
  scopes: readonly string[];
  /** Whether the service may accept an `https` return address. The others return only to this computer. */
  httpsReturn: boolean;
  /** Added to the address of the company's sign-in page. */
  authorizeParams?: Readonly<Record<string, string>>;
  /** Added to every read. */
  headers?: Readonly<Record<string, string>>;
  /** The only tools ever called here, with the `action` each may be asked for when it takes one. All of them read. */
  tools: Readonly<Record<string, readonly string[] | null>>;
  /** Where the person can remove an app they let in, for a Disconnect that the service did not confirm. */
  appsPlace: string | null;
}

export const SIGN_IN_SERVICES: Readonly<Record<SignInServiceId, SignInService>> = {
  linear: {
    // Linear's address for reading only: a session made for it can reach nothing that writes.
    resource: 'https://mcp.linear.app/mcp/readonly',
    domain: 'linear.app',
    linkDomains: ['linear.app'],
    scopes: ['read'],
    httpsReturn: true,
    tools: { ListIssues: null, GetCurrentUser: null, list_issues: null, get_issue: null, list_comments: null, get_user: null, get_workspace: null },
    appsPlace: 'in Linear, under Settings, Security & access',
  },
  jira: {
    resource: 'https://mcp.atlassian.com/v2/mcp',
    domain: 'atlassian.com',
    linkDomains: ['atlassian.net', 'atlassian.com', 'jira.com'],
    scopes: ['search:jira:agent-interface', 'read:me', 'read:account', 'offline_access'],
    httpsReturn: false,
    // Atlassian then shows its page every time, so every sign-in gets a session that can be renewed.
    authorizeParams: { prompt: 'consent' },
    tools: { searchJiraIssuesUsingJql: null, atlassianUserInfo: null, getAccessibleAtlassianResources: null },
    appsPlace: 'at id.atlassian.com/manage-profile/apps',
  },
  plane: {
    resource: 'https://mcp.plane.so/http/mcp',
    domain: 'plane.so',
    linkDomains: ['plane.so'],
    scopes: ['read'],
    httpsReturn: false,
    // These tools also write with other actions, so only the reading ones are ever sent.
    tools: { workitem: ['list', 'list_archived', 'count', 'retrieve', 'retrieve_by_identifier', 'search'], workitem_comment: ['list'], module: ['list', 'list_workitems'], member: ['me'], workspace: ['retrieve'], project: ['list'] },
    appsPlace: null,
  },
  gitlab: {
    resource: 'https://gitlab.com/api/v4/mcp',
    domain: 'gitlab.com',
    linkDomains: ['gitlab.com'],
    // The only access GitLab gives an app that registered itself.
    scopes: ['mcp'],
    httpsReturn: true,
    headers: { 'X-Gitlab-Mcp-Server-Read-Only': 'true', 'X-Gitlab-Enabled-Mcp-Server-Toolsets': 'core,work_items,merge_requests' },
    tools: { list_todos: null, get_user: null, list_projects: null, list_work_items: null, get_work_item: null, list_merge_requests: null, get_merge_request: null },
    appsPlace: 'at gitlab.com/-/user_settings/applications',
  },
};

export function isSignInServiceId(id: string): id is SignInServiceId {
  return (SIGN_IN_SERVICE_IDS as readonly string[]).includes(id);
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function isLoopbackUrl(url: URL): boolean {
  return LOOPBACK.has(url.hostname);
}

function onDomain(host: string, domains: readonly string[]): boolean {
  return domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

function parseUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string' || raw.length > 2_048) return null;
  try {
    const url = new URL(raw);
    return url.username || url.password ? null : url;
  } catch {
    return null;
  }
}

/**
 * An address the service's metadata names, when Dusk may call it: `https` on the company's own
 * domain. Only a stand-in service on this computer, as tests use, may name plain `http` here.
 */
export function serviceAddress(raw: unknown, service: SignInService): string | null {
  const url = parseUrl(raw);
  if (!url || url.hash) return null;
  const home = new URL(service.resource);
  if (home.protocol === 'http:' && isLoopbackUrl(home)) return url.protocol === 'http:' && isLoopbackUrl(url) ? url.href : null;
  return url.protocol === 'https:' && !url.port && onDomain(url.hostname, [service.domain]) ? url.href : null;
}

/** A link to an item, when it is `https` on the service's own domain. Anything else is no link. */
export function itemLink(raw: unknown, service: SignInService): string | null {
  const url = parseUrl(raw);
  return url && url.protocol === 'https:' && !url.port && onDomain(url.hostname, service.linkDomains) ? url.href : null;
}

/** Whether Dusk may make this call: a tool on the list, asked only to read. */
export function isReadingCall(service: SignInService, tool: string, args: Record<string, unknown>): boolean {
  if (!Object.hasOwn(service.tools, tool)) return false;
  const actions = service.tools[tool];
  return actions === null ? !('action' in args) : typeof args.action === 'string' && actions.includes(args.action);
}
