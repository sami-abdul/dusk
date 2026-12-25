import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SIGN_IN_SERVICE_IDS, SIGN_IN_SERVICES, type SignInService, type SignInServiceId } from '../connectors/sign-in/services.js';
import { personToday } from '../person-time.js';

/**
 * Four made-up companies on this computer that follow the standards the real ones publish: resource
 * and issuer metadata, registration, PKCE, resource indicators, the issuer in the return address,
 * renewal that changes both tokens, ending a session, and tools over HTTP. They are strict, so a
 * request a real service would turn down fails here too. `odd` makes one misbehave. All people,
 * workspaces and items are invented.
 */

type Json = Record<string, unknown>;
/** The parts of a company that `odd` can make hang, flood or answer with a status. */
export type FakePart = 'resource' | 'issuer' | 'register' | 'token' | 'revoke' | 'tools';

export interface FakeOdd {
  hang?: FakePart[];
  flood?: FakePart[];
  /** Holds an answer back until this ends. */
  wait?: (part: FakePart, tool: string | null) => Promise<unknown> | undefined;
  status?: Partial<Record<FakePart, { status: number; headers?: Record<string, string>; body?: string }>>;
  /** Replaces fields of the metadata, such as the token address or the issuer's own name. */
  issuer?: Json;
  resource?: Json;
  /** Replaces or drops (`null`) the issuer named in the return address. */
  returnIssuer?: string | null;
  /** The permissions a session is given instead of those asked for. */
  grants?: string;
  /** No session can be renewed. */
  noRenewal?: boolean;
  /** Replaces fields of the answer that hands out a session, such as how long it lasts. */
  grant?: Json;
  /** Ends every session of the person with one of them, as some companies do. */
  endsAll?: boolean;
  /** Refuses every `https` return address at registration, also where the company allows them. A text is the reason it gives. */
  noHttpsReturn?: boolean | string;
  /** Registers an app with one return address only, and gives this reason when there are more. */
  oneReturn?: string;
  /** Lets the person in, and then turns every read down. */
  forbidReads?: boolean;
  /** Turns one tool down with a status. */
  toolStatus?: (tool: string, args: Json) => { status: number; headers?: Record<string, string> } | undefined;
  /** Tools answer with this instead of data. */
  toolAnswer?: (tool: string, args: Json) => Json | undefined;
  /** Fields that are missing from everything the tools answer. */
  without?: string[];
  /** What a key gets instead of the usual answer. */
  keyAnswer?: (url: URL, body: string) => Response | undefined;
  /** The most rows on a page, however many were asked for. */
  pageOf?: number;
}

interface App { name: string; secret: string | null; method: string; redirects: string[] }
interface Session { app: string; person: string; access: string; refresh: string | null; endsAt: number; scope: string; live: boolean }

export interface FakeIssue {
  /** Plane says that an item has no state any more when `state` is empty. */
  id: string; key: string; title: string; state: string; stateType: string; priority: number; due: string | null;
  mine: boolean; assignee?: string | null; updated: string; project?: string; labels?: string[];
  created?: string; started?: string; done?: string;
  /** The ID of the one that it is a step of. */
  parent?: string;
  /** What its milestone is called in Linear, and its modules in Plane. */
  milestone?: string; modules?: string[];
  archived?: boolean;
  /** Deleted in Linear, which keeps it for some weeks. */
  trashed?: boolean;
  /** The Jira site it is on. Without one it is on each. */
  site?: string;
  /** What is different on the list of everyone's issues. */
  forAll?: Partial<FakeIssue>;
}

const ME = { id: '11111111-1111-4111-8111-111111111111', name: 'Dana Reyes', email: 'dana@northwind.example' };
const TEAM = { id: '22222222-2222-4222-8222-222222222222', key: 'WEB', name: 'Website' };
const PROJECT_ID = '33333333-3333-4333-8333-333333333333';
const WORKSPACE = { id: '44444444-4444-4444-8444-444444444444', name: 'Northwind', slug: 'northwind' };
export const FAKE_SITE = { id: '55555555-5555-4555-8555-555555555555', url: 'https://northwind.atlassian.net', name: 'northwind' };
const PRIORITY_NAMES = ['No priority', 'Urgent', 'High', 'Medium', 'Low'];
const PLANE_PRIORITIES = ['none', 'urgent', 'high', 'medium', 'low'];
const JIRA_PRIORITIES = ['Medium', 'Highest', 'High', 'Medium', 'Low'];

const LIVE = (issue: FakeIssue) => !issue.archived && !issue.trashed;
/** Which issues each kind of list in Linear has. The deleted ones are archived too. */
const ARCHIVE_MODES: Record<string, (issue: FakeIssue) => boolean> = {
  active: LIVE, all: () => true, archived: (issue) => Boolean(issue.archived) && !issue.trashed, trashed: (issue) => Boolean(issue.trashed),
};
const byDay = (field: 'updated' | 'created', newestFirst: boolean) => (a: FakeIssue, b: FakeIssue) =>
  (newestFirst ? -1 : 1) * (Date.parse(a[field] ?? '2026-12-01') - Date.parse(b[field] ?? '2026-12-01'));

const token = () => crypto.randomBytes(24).toString('base64url');
export const fakeUuid = (n: number) => `99999999-0000-4999-8999-${String(n).padStart(12, '0')}`;
/** The ID of a project, a milestone or a module by its name. */
export const fakeId = (name: string) => (name === 'Website' ? PROJECT_ID : `${crypto.createHash('md5').update(name).digest('hex').slice(0, 8)}-1111-4111-8111-111111111111`);
/** The team that every issue of Linear is in. */
export const FAKE_TEAM = TEAM.id;
/** What the item is part of and when it was at work, as Plane names it. */
const planeDays = (i: FakeIssue) => ({
  parent: i.parent ?? null, created_at: i.created ?? '2026-12-01T09:00:00Z',
  // Plane writes a day for a cancelled one too, in some versions.
  completed_at: i.done ?? null, archived_at: i.archived ? '2026-12-20' : null,
});

export function fakeIssue(n: number, over: Partial<FakeIssue> = {}): FakeIssue {
  return {
    id: fakeUuid(n), key: `WEB-${n}`, title: `Issue number ${n}`, state: 'In Progress', stateType: 'started', priority: 3, due: null,
    mine: true, updated: `2026-12-${String(10 + (n % 10)).padStart(2, '0')}T09:00:00.000Z`, project: 'Website', labels: [], ...over,
  };
}

export class FakeCompany {
  readonly apps = new Map<string, App>();
  readonly codes = new Map<string, { app: string; redirect: string; challenge: string; scope: string }>();
  readonly sessions: Session[] = [];
  /** Every request it got, such as `POST /token`. */
  readonly asked: string[] = [];
  readonly calls: { tool: string; args: Json }[] = [];
  odd: FakeOdd = {};
  issues: FakeIssue[] = [];
  todos: Json[] = [];
  sites = [FAKE_SITE];
  /** Whether Plane says the modules of an item only in a list of their own, as its cloud does to a key. */
  hidesModules = false;
  /** Linear's newer tools, or the older ones some sessions still get. */
  linearStyle: 'new' | 'old' = 'new';
  /** How long a session lasts before it has to be renewed. */
  lifetimeSec = 3_600;
  me = ME;
  private greeted = new Set<string>();

  constructor(readonly id: SignInServiceId, readonly origin: string, private readonly now: () => number) {}

  get base() { return `${this.origin}/${this.id}`; }
  get resource() { return `${this.base}/mcp`; }
  get service(): SignInService {
    return { ...SIGN_IN_SERVICES[this.id], resource: this.resource, domain: '127.0.0.1' };
  }
  count(part: string) { return this.asked.filter((line) => line === part).length; }
  /** The company loses its list of apps, as a server that kept it in memory does on a restart. */
  forgetApps() { this.apps.clear(); }
  dropGreetings() { this.greeted.clear(); }
  /** Ends every session, as when the person removes the app on the company's site. */
  endSessions() { for (const session of this.sessions) session.live = false; }
  get liveSessions() { return this.sessions.filter((session) => session.live); }

  resourceMetadata(): Json {
    return { resource: this.resource, authorization_servers: [this.base], bearer_methods_supported: ['header'], ...this.odd.resource };
  }

  issuerMetadata(): Json {
    const methods = { linear: ['client_secret_basic', 'client_secret_post', 'none'], jira: ['none', 'client_secret_post', 'client_secret_basic'], plane: ['client_secret_post', 'client_secret_basic'], gitlab: ['client_secret_basic', 'client_secret_post'] };
    return {
      issuer: this.base,
      authorization_endpoint: `${this.base}/authorize`,
      token_endpoint: `${this.base}/token`,
      registration_endpoint: `${this.base}/register`,
      // Linear ends sessions at its token address. Plane has no address for it.
      ...(this.id === 'plane' ? {} : { revocation_endpoint: this.id === 'linear' ? `${this.base}/token` : `${this.base}/revoke` }),
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: methods[this.id],
      ...(this.id === 'linear' ? { authorization_response_iss_parameter_supported: true } : {}),
      ...this.odd.issuer,
    };
  }

  register(body: Json): { status: number; body: Json } {
    const redirects = body.redirect_uris as string[];
    const loopback = (uri: string) => /^http:\/\/(127\.0\.0\.1|localhost):\d+\//.test(uri);
    const httpsOk = (this.id === 'linear' || this.id === 'gitlab') && !this.odd.noHttpsReturn;
    if (!Array.isArray(redirects) || redirects.some((uri) => !loopback(uri) && !(httpsOk && uri.startsWith('https://')))) {
      const error = typeof this.odd.noHttpsReturn === 'string' ? this.odd.noHttpsReturn : 'invalid_redirect_uri';
      return { status: 400, body: { error, error_description: 'Not allowed.' } };
    }
    if (this.odd.oneReturn && redirects.length > 1) return { status: 400, body: { error: this.odd.oneReturn } };
    if (body.application_type !== (redirects.every(loopback) ? 'native' : 'web') || typeof body.client_name !== 'string') {
      return { status: 400, body: { error: 'invalid_client_metadata' } };
    }
    // GitLab answers `none` whatever it is asked.
    const method = this.id === 'gitlab' ? 'none' : String(body.token_endpoint_auth_method);
    const id = token();
    const secret = method === 'none' ? null : token();
    this.apps.set(id, { name: body.client_name, secret, method, redirects });
    return {
      status: 201,
      body: { client_id: id, ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}), redirect_uris: redirects, token_endpoint_auth_method: method, client_name: body.client_name },
    };
  }

  /** What the company's page does when the person presses a button on it: the address it sends them back to. */
  answerPage(url: URL, agree: boolean): { location: string } | { problem: string } {
    const q = url.searchParams;
    const app = this.apps.get(q.get('client_id') ?? '');
    const redirect = q.get('redirect_uri') ?? '';
    if (!app) return { problem: 'This app is not registered.' };
    if (!app.redirects.includes(redirect)) return { problem: 'This return address is not registered.' };
    if (q.get('response_type') !== 'code' || q.get('code_challenge_method') !== 'S256' || (q.get('code_challenge') ?? '').length < 43) return { problem: 'PKCE is required.' };
    if (q.get('resource') !== this.resource) return { problem: 'Unknown resource.' };
    if (q.get('scope') !== SIGN_IN_SERVICES[this.id].scopes.join(' ')) return { problem: 'Unknown access.' };
    if (this.id === 'jira' && q.get('prompt') !== 'consent') return { problem: 'prompt is required.' };
    const back = new URL(redirect);
    if (agree) {
      const code = token();
      this.codes.set(code, { app: q.get('client_id')!, redirect, challenge: q.get('code_challenge')!, scope: q.get('scope')! });
      back.searchParams.set('code', code);
    } else {
      back.searchParams.set('error', 'access_denied');
    }
    back.searchParams.set('state', q.get('state') ?? '');
    const iss = this.odd.returnIssuer !== undefined ? this.odd.returnIssuer : this.id === 'linear' ? this.base : null;
    if (iss) back.searchParams.set('iss', iss);
    return { location: back.href };
  }

  /** The app a form came from, checked the way it registered. */
  private appOf(form: URLSearchParams, auth: string | undefined): string | null {
    let id = form.get('client_id');
    let secret = form.get('client_secret');
    if (auth?.startsWith('Basic ')) [id, secret] = Buffer.from(auth.slice(6), 'base64').toString().split(':').map(decodeURIComponent);
    const app = this.apps.get(id ?? '');
    if (!app) return null;
    const way = auth ? 'client_secret_basic' : secret ? 'client_secret_post' : 'none';
    return way === app.method && (app.secret === null || app.secret === secret) ? id : null;
  }

  private newSession(app: string, scope: string): Json {
    const renewable = !this.odd.noRenewal && (this.id !== 'jira' || scope.includes('offline_access'));
    const session: Session = { app, person: this.me.id, access: token(), refresh: renewable ? token() : null, endsAt: this.now() + this.lifetimeSec * 1_000, scope: this.odd.grants ?? scope, live: true };
    this.sessions.push(session);
    return { access_token: session.access, token_type: 'Bearer', expires_in: this.lifetimeSec, scope: session.scope, ...(session.refresh ? { refresh_token: session.refresh } : {}), ...this.odd.grant };
  }

  tokens(form: URLSearchParams, auth: string | undefined): { status: number; body: Json } {
    const app = this.appOf(form, auth);
    if (!app) return { status: 401, body: { error: 'invalid_client' } };
    if (!form.has('grant_type') && this.id === 'linear') return this.end(form, auth);
    if (form.get('resource') !== this.resource) return { status: 400, body: { error: 'invalid_target' } };
    // Plane answers a refused grant with 401, the others with 400.
    const refused = { status: this.id === 'plane' ? 401 : 400, body: { error: 'invalid_grant', error_description: 'Not valid.' } };
    if (form.get('grant_type') === 'authorization_code') {
      const code = this.codes.get(form.get('code') ?? '');
      this.codes.delete(form.get('code') ?? '');
      const challenge = crypto.createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
      if (!code || code.app !== app || code.redirect !== form.get('redirect_uri') || code.challenge !== challenge) return refused;
      return { status: 200, body: this.newSession(app, code.scope) };
    }
    const old = this.sessions.find((session) => session.live && session.refresh !== null && session.refresh === form.get('refresh_token'));
    if (form.get('grant_type') !== 'refresh_token' || !old || old.app !== app) return refused;
    old.live = false;
    return { status: 200, body: this.newSession(app, old.scope) };
  }

  end(form: URLSearchParams, auth: string | undefined): { status: number; body: Json } {
    const app = this.appOf(form, auth);
    if (!app) return { status: 401, body: { error: 'invalid_client' } };
    const given = form.get('token');
    const ended = this.sessions.filter((session) => session.app === app && (session.access === given || session.refresh === given));
    for (const session of this.sessions) if (ended.includes(session) || (this.odd.endsAll && ended.some(({ person }) => person === session.person))) session.live = false;
    return { status: 200, body: {} };
  }

  /** One message to the tools address. Null when it has no answer. */
  tools(message: Json, headers: http.IncomingHttpHeaders): { status: number; body: Json | null; sessionId?: string } {
    const session = this.sessions.find((s) => s.live && headers.authorization === `Bearer ${s.access}`);
    if (!session || session.endsAt <= this.now()) return { status: 401, body: { error: 'invalid_token' } };
    if (this.odd.forbidReads) return { status: 403, body: { error: 'forbidden' } };
    if (!/application\/json/.test(headers.accept ?? '') || !/text\/event-stream/.test(headers.accept ?? '')) return { status: 406, body: { error: 'accept' } };
    for (const [name, value] of Object.entries(SIGN_IN_SERVICES[this.id].headers ?? {})) {
      if (headers[name.toLowerCase()] !== value) return { status: 400, body: { error: `missing ${name}` } };
    }
    const keepsSessions = this.id !== 'plane';
    if (message.method === 'initialize') {
      const params = message.params as Json;
      const id = token();
      if (keepsSessions) this.greeted.add(id);
      return { status: 200, ...(keepsSessions ? { sessionId: id } : {}), body: { jsonrpc: '2.0', id: message.id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: this.id, version: '1' } } } };
    }
    if (headers['mcp-protocol-version'] !== '2025-06-18') return { status: 400, body: { error: 'version' } };
    if (keepsSessions && !this.greeted.has(String(headers['mcp-session-id']))) return { status: 404, body: { error: 'session' } };
    if (message.method === 'notifications/initialized') return { status: 202, body: null };
    const { name, arguments: args } = message.params as { name: string; arguments: Json };
    this.calls.push({ tool: name, args });
    const answer = this.odd.toolAnswer?.(name, args) ?? this.runTool(name, args);
    return { status: 200, body: { jsonrpc: '2.0', id: message.id, ...answer } };
  }

  private runTool(name: string, args: Json): Json {
    const known: Record<string, string[]> = {
      ...(this.id === 'linear' && this.linearStyle === 'new' ? { ListIssues: ['view', 'filter', 'archiveMode', 'orderBy', 'orderDirection', 'limit', 'skip', 'select'], GetCurrentUser: ['select'] } : {}),
      ...(this.id === 'linear' && this.linearStyle === 'old' ? { list_issues: ['assignee', 'state', 'limit', 'cursor', 'orderBy', 'includeArchived'], get_user: ['query'], get_workspace: [] } : {}),
      ...(this.id === 'jira' ? { searchJiraIssuesUsingJql: ['cloudId', 'jql', 'fields', 'maxResults', 'nextPageToken', 'responseContentFormat'], atlassianUserInfo: [], getAccessibleAtlassianResources: [] } : {}),
      ...(this.id === 'plane' ? {
        workitem: ['action', 'project_id', 'pql', 'per_page', 'cursor', 'expand', 'fields', 'order_by', 'group_by'], module: ['action', 'project_id', 'module_id', 'per_page', 'cursor', 'fields', 'order_by'],
        member: ['action'], workspace: ['action'], project: ['action', 'per_page', 'cursor'],
      } : {}),
      ...(this.id === 'gitlab' ? { list_todos: ['state', 'first', 'after', 'type', 'action'], get_user: ['me', 'user_id', 'username'] } : {}),
    };
    if (!Object.hasOwn(known, name)) return { error: { code: -32602, message: `Tool ${name} not found` } };
    const extra = Object.keys(args).filter((key) => !known[name].includes(key));
    if (extra.length) return { result: { isError: true, content: [{ type: 'text', text: `Unknown field ${extra[0]}` }] } };
    const text = JSON.stringify(this.toolData(name, args), (field, value: unknown) => (this.odd.without?.includes(field) ? undefined : value));
    const data = JSON.parse(text) as Json | Json[];
    if (this.id === 'plane') return { result: { content: [{ type: 'text', text }], structuredContent: Array.isArray(data) || !('results' in data || 'first_name' in data) ? { result: data } : data } };
    return { result: { content: [{ type: 'text', text }], ...(this.linearStyle === 'new' && this.id === 'linear' ? { structuredContent: data } : {}) } };
  }

  /** What the Jira search finds on a site: due by tomorrow, or of high priority. */
  found(siteId: string, from = 0, size = 100): Json {
    const soon = personToday(new Date(this.now() + 24 * 3_600_000));
    const rows = [...this.issues].sort((a, b) => (a.updated < b.updated ? 1 : -1))
      .filter((i) => i.mine && (!i.site || i.site === siteId) && !['completed', 'canceled'].includes(i.stateType) && ((i.due && i.due <= soon) || i.priority === 1 || i.priority === 2));
    const list = rows.slice(from, from + size);
    const more = from + size < rows.length;
    return {
      issues: list.map((i) => ({ id: i.id, key: i.key, self: `https://api.atlassian.com/ex/jira/${siteId}/rest/api/3/issue/${i.id}`, fields: { summary: i.title, duedate: i.due, priority: { name: JIRA_PRIORITIES[i.priority] }, updated: i.updated.replace('Z', '+0000'), reporter: { displayName: 'Robin Okafor' }, project: { key: 'WEB', name: i.project ?? 'Website' } } })),
      isLast: !more, ...(more ? { nextPageToken: String(from + list.length) } : {}),
    };
  }

  private toolData(name: string, args: Json): Json | Json[] {
    const most = (asked: unknown) => Math.min(Number(asked), this.odd.pageOf ?? Infinity);
    const page = <T>(rows: T[], from: number, size: number) => ({ rows: rows.slice(from, from + size), more: from + size < rows.length });
    const byUpdate = [...this.issues].sort((a, b) => (a.updated < b.updated ? 1 : -1));
    /** The person's own list, or everyone's. */
    const listed = (own: boolean) => (own ? byUpdate.filter((i) => i.mine) : byUpdate.map((i) => ({ ...i, ...i.forAll })));
    const who = (issue: FakeIssue) => (issue.mine ? { id: this.me.id, name: this.me.name } : issue.assignee ? { id: fakeUuid(900), name: issue.assignee } : null);
    switch (name) {
      case 'GetCurrentUser': return { user: { id: this.me.id, name: this.me.name, displayName: 'dana', email: this.me.email, organization: { id: WORKSPACE.id, name: WORKSPACE.name, slug: WORKSPACE.slug } } };
      case 'ListIssues': {
        const filter = (args.filter ?? {}) as { assignee?: Json; statusType?: { $is: string[] }; project?: { $is: string }; team?: { $is: string } };
        const isIn = ARCHIVE_MODES[String(args.archiveMode ?? 'active')];
        if ((args.view as Json)?.type !== 'All' || Number(args.limit) > 50 || !isIn) throw new Error('bad ListIssues arguments');
        const { project, team, statusType } = filter;
        const rows = listed(Boolean(filter.assignee)).filter((i) => isIn(i) && (statusType?.$is.includes(i.stateType) ?? true)
          && (!project || project.$is === (i.project ? fakeId(i.project) : 'missing')) && (!team || team.$is === TEAM.id))
          .sort(byDay(args.orderBy === 'createdAt' ? 'created' : 'updated', args.orderDirection === 'DESC'));
        const { rows: list, more } = page(rows, Number(args.skip ?? 0), most(args.limit));
        const issues = list.map((i) => Object.fromEntries(Object.entries({
          id: i.id, identifier: i.key, title: i.title, url: `https://linear.app/northwind/issue/${i.key}/slug`, updatedAt: i.updated, dueDate: i.due,
          priority: i.priority, status: i.state, statusType: i.stateType, ...(who(i) ? { assignee: who(i) } : {}), team: TEAM,
          ...(i.project ? { project: { id: fakeId(i.project), name: i.project } } : {}), labels: (i.labels ?? []).map((label) => ({ name: label, color: '#5e6ad2' })),
          createdAt: i.created ?? '2026-12-01T09:00:00Z', ...(i.started ? { startedAt: i.started } : {}), ...(i.done ? { completedAt: i.done } : {}),
          ...(i.parent ? { parentIssue: { id: i.parent } } : {}), ...(i.milestone ? { projectMilestone: { id: fakeId(i.milestone), name: i.milestone } } : {}),
          ...(LIVE(i) ? {} : { archivedAt: '2026-12-20T09:00:00Z' }),
          trashed: Boolean(i.trashed),
        }).filter(([key]) => Object.hasOwn(args.select as Json, key))));
        return { generatedFilter: '{}', page: { offset: Number(args.skip ?? 0), count: issues.length, hasMore: more }, totalCount: null, issues };
      }
      case 'get_workspace': return { id: WORKSPACE.id, name: WORKSPACE.name, urlKey: WORKSPACE.slug };
      case 'list_issues': {
        const rows = listed(args.assignee === 'me').filter((i) => i.stateType === args.state);
        const from = Number(args.cursor ?? 0);
        const { rows: list, more } = page(rows, from, most(args.limit));
        return {
          issues: list.map((i) => ({
            id: i.key, uuid: i.id, title: i.title, priority: { value: i.priority, name: PRIORITY_NAMES[i.priority] }, url: `https://linear.app/northwind/issue/${i.key}/slug`,
            updatedAt: i.updated, dueDate: i.due, status: i.state, statusType: i.stateType, team: TEAM.name, teamId: TEAM.id,
            ...(who(i) ? { assignee: who(i)!.name, assigneeId: who(i)!.id } : {}), ...(i.project ? { project: i.project, projectId: PROJECT_ID } : {}), labels: i.labels ?? [],
          })),
          hasNextPage: more, ...(more ? { cursor: String(from + list.length) } : {}),
        };
      }
      case 'get_user': return this.id === 'gitlab' ? { id: 7, username: 'dana.reyes', name: this.me.name, state: 'active', web_url: 'https://gitlab.com/dana.reyes' } : { id: this.me.id, name: this.me.name, email: this.me.email };
      case 'atlassianUserInfo': return { account_id: `712020:${this.me.id}`, name: this.me.name, email: this.me.email };
      case 'getAccessibleAtlassianResources': return this.sites.map((site) => ({ ...site, scopes: ['search:jira:agent-interface'], avatarUrl: '' }));
      case 'searchJiraIssuesUsingJql': {
        if (!/^assignee = currentUser\(\) AND statusCategory != Done AND /.test(String(args.jql)) || Number(args.maxResults) > 100) throw new Error('bad JQL');
        if (!this.sites.some((s) => s.id === args.cloudId)) throw new Error('unknown site');
        return this.found(String(args.cloudId), Number(args.nextPageToken ?? 0), Number(args.maxResults));
      }
      case 'member': return { id: this.me.id, first_name: 'Dana', last_name: 'Reyes', display_name: 'dana', email: this.me.email };
      case 'workspace': return { slug: WORKSPACE.slug, id: WORKSPACE.id, name: WORKSPACE.name, connected_via: 'oauth' };
      case 'project': return { results: [{ id: PROJECT_ID, name: 'Website', identifier: 'WEB' }], total_count: 1, count: 1, next_cursor: '100:1:0', next_page_results: false };
      case 'module': case 'workitem': {
        const { action, project_id: project, module_id: module } = args;
        const pql = String(args.pql ?? '');
        if ((action === 'list_archived' || name === 'module') && !project) throw new Error('project_id is required');
        const inProject = listed(pql.includes('assignee = currentUser()')).filter((i) => !i.trashed && (!project || project === fakeId(i.project ?? 'Website')));
        if (action === 'count') {
          const groups = Map.groupBy(inProject.filter(LIVE), (i) => fakeId(i.project ?? 'Website'));
          return { total_count: inProject.filter(LIVE).length, grouped_counts: Object.fromEntries([...groups].map(([id, all]) => [id, { count: all.length }])) };
        }
        const isAsked = action === 'list_workitems' ? (i: FakeIssue) => (i.modules ?? []).some((one) => fakeId(one) === module) : !pql || planeSearch(pql);
        if (!isAsked) return { error: { pql: ['Invalid'] }, failed_pql: pql };
        const items = inProject.filter((i) => Boolean(i.archived) === (action === 'list_archived') && (isAsked === true || isAsked(i)))
          .sort(byDay(/created_at/.test(String(args.order_by)) ? 'created' : 'updated', String(args.order_by ?? '-').startsWith('-')));
        const rows: (FakeIssue | Json)[] = name === 'module' && action === 'list' ? planeModules(inProject) : items;
        const size = most(args.per_page);
        const at = Number(String(args.cursor ?? `${size}:0:0`).split(':')[1]);
        const { rows: list, more } = page(rows, at * size, size);
        const fields = args.fields === undefined ? null : new Set(String(args.fields).split(','));
        const expand = new Set(String(args.expand ?? '').split(','));
        const person = (id: string, first: string) => (expand.has('assignees') ? { id, first_name: first, last_name: '', display_name: first.toLowerCase() } : id);
        const shown = (i: FakeIssue): Json => ({
          id: i.id, name: i.title, sequence_id: Number(i.key.split('-')[1]), priority: PLANE_PRIORITIES[i.priority], target_date: i.due, updated_at: i.updated, ...planeDays(i),
          state: i.state === '' ? null : { id: fakeUuid(700), name: i.state, group: planeGroup(i.stateType), color: '#f59e0b' }, project: i.project === '' ? null : { id: fakeId(i.project ?? 'Website'), name: i.project ?? 'Website', identifier: 'WEB' },
          assignees: i.mine ? [person(this.me.id, 'Dana')] : i.assignee ? [person(fakeUuid(900), i.assignee)] : [],
          labels: (i.labels ?? []).map((name, at) => (expand.has('labels') ? { id: fakeUuid(800 + at), name } : fakeUuid(800 + at))),
        });
        const results = list.map((one) => Object.fromEntries(Object.entries('stateType' in one ? shown(one as FakeIssue) : one).filter(([key]) => fields?.has(key) ?? true)));
        return { results, total_count: rows.length, count: results.length, next_cursor: `${size}:${at + 1}:0`, prev_cursor: `${size}:${at - 1}:1`, next_page_results: more, prev_page_results: at > 0 };
      }
      case 'list_todos': {
        const from = Number(args.after ?? 0);
        const { rows: list, more } = page(this.todos, from, most(args.first));
        return { pageInfo: { hasNextPage: more, endCursor: String(from + list.length) }, nodes: list };
      }
      default: throw new Error(`no tool ${name}`);
    }
  }
}

/** What Plane calls the kind of a state. */
const planeGroup = (stateType: string) => (stateType === 'canceled' ? 'cancelled' : stateType);

/** Which items a search in Plane finds, for the few that Dusk asks. Null for any other one. */
function planeSearch(pql: string): ((issue: FakeIssue) => boolean) | null {
  if (/stateGroup IN openStates\(\)/.test(pql)) return (i) => !['completed', 'canceled'].includes(i.stateType);
  if (/^module IS (NOT )?NULL$/.test(pql)) return (i) => Boolean(i.modules?.length) === pql.includes('NOT');
  const id = /^module = "([^"]+)"$/.exec(pql)?.[1];
  return id ? (i) => (i.modules ?? []).some((name) => fakeId(name) === id) : null;
}

/** The modules that these items name. Plane counts only what is not archived in each. */
const planeModules = (issues: readonly FakeIssue[]): Json[] => [...new Set(issues.flatMap((i) => i.modules ?? []))]
  .map((name) => ({ id: fakeId(name), name, total_issues: issues.filter((i) => LIVE(i) && i.modules?.includes(name)).length }));

export function fakeTodo(n: number, over: Json = {}): Json {
  return {
    id: String(5_000 + n), action: 'assigned', state: 'pending', body: `Merge request ${n}`, createdAt: '2026-12-20T08:00:00Z', targetType: 'MERGEREQUEST',
    targetUrl: `https://gitlab.com/northwind/website/-/merge_requests/${n}`, targetEntity: { name: `Merge request ${n}`, iid: String(n) },
    author: { id: '9', username: 'robin.okafor' }, project: { id: '3', fullPath: 'northwind/website' }, group: null, ...over,
  };
}

const PAGE = (company: string, url: string, app: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${company} (made up)</title>
<style>body{font:16px system-ui;margin:12vh auto;max-width:420px;padding:0 20px}button{font:inherit;padding:10px 18px;border-radius:8px;border:1px solid #888;margin-right:8px}</style></head>
<body><h1>${company}, a made-up company</h1><p>${app} asks to read your items as Dana Reyes in Northwind.</p>
<form method="post" action="${url.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"><button name="answer" value="yes">Agree</button><button name="answer" value="no">Refuse</button></form></body></html>`;

/** The four companies on one address of this computer. */
export class FakeCompanies {
  readonly linear!: FakeCompany;
  readonly jira!: FakeCompany;
  readonly plane!: FakeCompany;
  readonly gitlab!: FakeCompany;
  origin = '';
  private readonly server: http.Server;

  private constructor(private readonly now: () => number) {
    this.server = http.createServer((req, res) => {
      this.answer(req, res).catch((error: unknown) => {
        res.writeHead(500, { 'content-type': 'text/plain' }).end(String(error));
      });
    });
  }

  static async start(options: { now?: () => number; port?: number } = {}): Promise<FakeCompanies> {
    const companies = new FakeCompanies(options.now ?? Date.now);
    await new Promise<void>((resolve) => companies.server.listen(options.port ?? 0, '127.0.0.1', resolve));
    companies.origin = `http://127.0.0.1:${(companies.server.address() as AddressInfo).port}`;
    for (const id of SIGN_IN_SERVICE_IDS) Object.assign(companies, { [id]: new FakeCompany(id, companies.origin, companies.now) });
    return companies;
  }

  /** What Dusk is given in place of the real services. */
  get services(): Record<SignInServiceId, SignInService> {
    return { linear: this.linear.service, jira: this.jira.service, plane: this.plane.service, gitlab: this.gitlab.service };
  }

  async close() {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private async answer(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? '/', this.origin);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString();
    const known = /^\/\.well-known\/oauth-(protected-resource|authorization-server)\/([a-z]+)(\/mcp)?$/.exec(url.pathname);
    const direct = /^\/([a-z]+)\/(register|authorize|token|revoke|mcp)$/.exec(url.pathname);
    const company = (this as unknown as Record<string, FakeCompany | undefined>)[known?.[2] ?? direct?.[1] ?? ''];
    if (!(company instanceof FakeCompany)) return void res.writeHead(404).end();
    const part: FakePart | 'authorize' = known ? (known[1] === 'protected-resource' ? 'resource' : 'issuer') : direct![2] === 'mcp' ? 'tools' : (direct![2] as FakePart | 'authorize');
    company.asked.push(`${req.method} /${known ? part : direct![2]}`);
    const { odd } = company;
    const params = part === 'tools' ? ((JSON.parse(body) as Json).params as { name?: string; arguments?: Json } | undefined) : undefined;
    if (part !== 'authorize') {
      await odd.wait?.(part, params?.name ?? null);
      if (odd.hang?.includes(part)) return;
      if (odd.flood?.includes(part)) {
        res.writeHead(200, { 'content-type': 'application/json' });
        const pour = () => { while (!res.destroyed && res.write('x'.repeat(65_536))); };
        res.on('drain', pour);
        return pour();
      }
      const status = odd.status?.[part] ?? (params?.name ? odd.toolStatus?.(params.name, params.arguments ?? {}) : undefined);
      if (status) return void res.writeHead(status.status, { 'content-type': 'application/json', ...status.headers }).end('body' in status ? status.body : '{}');
    }
    const json = (status: number, value: unknown, headers: Record<string, string> = {}) => res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(value === null ? '' : JSON.stringify(value));
    const auth = req.headers.authorization;
    if (part === 'resource') return void json(known?.[3] ? 200 : 404, company.resourceMetadata());
    if (part === 'issuer') return void json(200, company.issuerMetadata());
    if (part === 'register') { const answer = company.register(JSON.parse(body) as Json); return void json(answer.status, answer.body); }
    if (part === 'token') { const answer = company.tokens(new URLSearchParams(body), auth); return void json(answer.status, answer.body); }
    if (part === 'revoke') { const answer = company.end(new URLSearchParams(body), auth); return void json(answer.status, answer.body); }
    if (part === 'authorize') {
      if (req.method === 'POST') {
        const answer = company.answerPage(url, new URLSearchParams(body).get('answer') === 'yes');
        return void ('location' in answer ? res.writeHead(302, { location: answer.location }).end() : res.writeHead(400, { 'content-type': 'text/plain' }).end(answer.problem));
      }
      const problem = company.answerPage(url, false);
      if ('problem' in problem) return void res.writeHead(400, { 'content-type': 'text/plain' }).end(problem.problem);
      return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE(company.id[0].toUpperCase() + company.id.slice(1), url.pathname + url.search, company.apps.get(url.searchParams.get('client_id') ?? '')?.name ?? ''));
    }
    const message = JSON.parse(body) as Json;
    const answer = company.tools(message, req.headers);
    const headers: Record<string, string> = answer.sessionId ? { 'mcp-session-id': answer.sessionId } : {};
    // Linear and Plane answer as a stream. Linear's stays open after the answer, as streams may.
    if (answer.status === 200 && answer.body && (company.id === 'linear' || company.id === 'plane')) {
      res.writeHead(200, { 'content-type': 'text/event-stream', ...headers });
      res.write(': hello\n\n');
      const text = JSON.stringify(answer.body);
      const half = Math.floor(text.length / 2);
      res.write(`event: message\ndata: ${text.slice(0, half)}`);
      res.write(`${text.slice(half)}\n\n`);
      if (company.id === 'plane') res.end();
      return;
    }
    json(answer.status, answer.body, headers);
  }
}

/** The same items as the ordinary web addresses of the four companies give them to a key. Null for an address not used here. */
function answerWithKey(companies: FakeCompanies, url: URL, body: string): unknown {
  const all = { hasNextPage: false, endCursor: null };
  switch (url.hostname) {
    case 'api.linear.app': {
      const { issues, me } = companies.linear;
      const node = (i: FakeIssue) => ({
        id: i.id, identifier: i.key, title: i.title, dueDate: i.due, priority: i.priority, priorityLabel: PRIORITY_NAMES[i.priority], url: `https://linear.app/northwind/issue/${i.key}/slug`,
        updatedAt: i.updated, state: { name: i.state, type: i.stateType, color: '#f59e0b' }, team: TEAM,
        assignee: i.mine ? { id: me.id, name: me.name } : i.assignee ? { id: fakeUuid(900), name: i.assignee } : null,
        project: i.project ? { id: fakeId(i.project), name: i.project, initiatives: { nodes: [], pageInfo: all } } : null,
        labels: { nodes: (i.labels ?? []).map((name, at) => ({ id: fakeUuid(800 + at), name })), pageInfo: all },
        createdAt: i.created ?? '2026-12-01T09:00:00Z', startedAt: i.started ?? null, completedAt: i.done ?? null, archivedAt: LIVE(i) ? null : '2026-12-20T09:00:00Z', trashed: i.trashed ?? null,
        parent: i.parent ? { id: i.parent } : null, projectMilestone: i.milestone ? { id: fakeId(i.milestone), name: i.milestone } : null,
      });
      if (/query Tasks\b/.test(body)) {
        // Every one that is there or was, the archived and the deleted ones too.
        const { first, after, orderBy, filter = {} } = (JSON.parse(body) as { variables: Json }).variables as { first: number; after?: string; orderBy: string; filter?: Record<string, Json> };
        const [project, team, since] = [filter.project, filter.team, filter.updatedAt?.gte];
        const rows = issues.filter((i) => (!project || (project.null ? !i.project : (project.id as Json).eq === fakeId(i.project ?? '')))
          && (!team || (team.id as Json).eq === TEAM.id) && (!since || Date.parse(i.updated) >= Date.parse(String(since)))).sort(byDay(orderBy === 'createdAt' ? 'created' : 'updated', true));
        const from = Number(after ?? 0);
        const size = Math.min(first, companies.linear.odd.pageOf ?? Infinity);
        const more = from + size < rows.length;
        return { data: { issues: { nodes: rows.slice(from, from + size).map(node), pageInfo: { hasNextPage: more, endCursor: more ? String(from + size) : null } } } };
      }
      const open = issues.filter(LIVE).sort((a, b) => (a.updated < b.updated ? 1 : -1)).filter((i) => !['completed', 'canceled'].includes(i.stateType));
      if (/query TrackerIssues/.test(body)) return { data: { issues: { nodes: open.map(node), pageInfo: all } } };
      return { data: { viewer: { id: me.id, name: me.name }, myIssues: { nodes: open.filter((i) => i.mine).map(node), pageInfo: all }, teamIssues: { nodes: open.slice(0, 100).map(node), pageInfo: all } } };
    }
    case 'api.plane.so': {
      const { me, hidesModules } = companies.plane;
      const list = (results: Json[]) => ({ results, next_page_results: false, total_results: results.length });
      const [, project, module, part] = /^\/api\/v1\/(?:workspaces\/northwind\/)?(?:projects\/([0-9a-f-]+)\/)?(?:modules\/([0-9a-f-]+)\/)?([a-z-]+)(?:\/me)?\/$/.exec(url.pathname) ?? [];
      const issues = companies.plane.issues.filter((i) => !i.trashed && (!project || project === fakeId(i.project ?? 'Website')));
      const names = new Set(['Website', ...issues.flatMap((i) => i.project || [])]);
      const pql = url.searchParams.get('pql');
      const items = (isArchived: boolean) => list(issues.filter((i) => Boolean(i.archived) === isArchived && (!pql || planeSearch(pql)!(i))).map((i) => ({
        id: i.id, sequence_id: Number(i.key.split('-')[1]), name: i.title, priority: PLANE_PRIORITIES[i.priority], state: i.state === '' ? null : `state-${i.state}`,
        assignees: i.mine ? [me.id] : i.assignee ? [fakeUuid(900)] : [], target_date: i.due, updated_at: i.updated, labels: (i.labels ?? []).map((name) => `label-${name}`),
        ...(hidesModules ? {} : { module_ids: (i.modules ?? []).map(fakeId) }), ...planeDays(i),
      })));
      const people = [{ id: me.id, display_name: 'dana', first_name: 'Dana' }, { id: fakeUuid(900), display_name: 'robin', first_name: 'Robin' }];
      switch (part) {
        case 'users': return { id: me.id, display_name: 'dana' };
        case 'members': return people;
        case 'projects': return list([...names].map((name) => ({ id: fakeId(name), name, identifier: 'WEB', archive_in: 0 })));
        case 'states': return list([...new Map(issues.map((i) => [i.state, { id: `state-${i.state}`, name: i.state, group: planeGroup(i.stateType), color: '#f59e0b' }])).values()]);
        case 'labels': return list([...new Set(issues.flatMap((i) => i.labels ?? []))].map((name) => ({ id: `label-${name}`, name })));
        case 'modules': return list(planeModules(issues));
        case 'module-issues': return list(issues.filter((i) => LIVE(i) && i.modules?.some((name) => fakeId(name) === module)).map((i) => ({ id: `link-${i.id}`, issue: i.id })));
        case 'issues': case 'work-items': return items(false);
        case 'archived-work-items': return items(true);
        default: return null;
      }
    }
    case 'northwind.atlassian.net':
      return companies.jira.found(FAKE_SITE.id);
    case 'gitlab.com':
      return companies.gitlab.todos.map((todo) => ({
        id: Number(todo.id), action_name: todo.action, target: { title: (todo.targetEntity as Json).name }, target_url: todo.targetUrl,
        project: { path_with_namespace: (todo.project as Json).fullPath }, author: { name: 'Robin Okafor' }, updated_at: todo.createdAt,
      }));
    default: return null;
  }
}

/** A `fetch` that answers the four companies' ordinary addresses, and nothing else outside this computer. */
export function fetchWithKeys(companies: FakeCompanies, asked: string[] = []): typeof fetch {
  const real = globalThis.fetch;
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === '127.0.0.1') return real(input, init);
    asked.push(url.hostname);
    const company = { 'api.linear.app': companies.linear, 'api.plane.so': companies.plane }[url.hostname];
    const odd = company?.odd.keyAnswer?.(url, String(init?.body ?? ''));
    if (odd) return odd;
    const answer = answerWithKey(companies, url, String(init?.body ?? ''));
    if (answer === null) throw new Error(`No made-up answer for ${url.origin}${url.pathname}`);
    return Response.json(answer);
  };
}

/** Presses a button on a company's page, without a browser, and returns where it sends the person. */
export async function pressOnPage(authorizeUrl: string, agree = true): Promise<string> {
  const page = await fetch(authorizeUrl, { redirect: 'manual' });
  if (page.status !== 200) throw new Error(`The company's page said: ${await page.text()}`);
  await page.text();
  const answer = await fetch(authorizeUrl, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ answer: agree ? 'yes' : 'no' }) });
  await answer.text();
  return answer.headers.get('location') ?? '';
}
