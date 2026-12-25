/**
 * Made-up services that answer the way GitHub, GitLab, Jira, Linear, Plane, Slack, Missive and Outlook
 * do, from each company's public documentation: pages, a limit with a waiting time, a refusal in the
 * middle of a read, half an answer, and slow answers. Nothing here opens a connection.
 */

export const SERVICE_IDS = ['github', 'gitlab', 'jira', 'linear', 'plane', 'slack', 'missive', 'outlook-zoho'] as const;
export type ServiceId = (typeof SERVICE_IDS)[number];

export interface FakeRequest {
  service: ServiceId;
  method: string;
  url: URL;
  headers: Headers;
  body: string;
  /** Which request this is for the service, counted from 1. */
  count: number;
}

export interface FakeReply {
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
  /** Sends the first half of the body only, as a dropped connection does. */
  half?: boolean;
  /** Loses the connection after that half, so that reading the body fails. */
  breaks?: boolean;
}

export interface FakeService {
  /** Milliseconds before each answer. */
  slow: number;
  /** Answers in the service's place. Undefined lets the service answer. */
  instead?: (req: FakeRequest) => FakeReply | undefined | Promise<FakeReply | undefined>;
  requests: FakeRequest[];
  /** Requests waiting for an answer now, and the most there ever were at once. */
  open: number;
  mostOpen: number;
}

type Row = Record<string, unknown>;

export interface SlackMessage extends Row {
  ts: string;
  user?: string;
  text?: string;
  thread_ts?: string;
}

export interface SlackChannel {
  id: string;
  name?: string;
  is_im?: boolean;
  is_mpim?: boolean;
  is_member?: boolean;
  /** Oldest first. A reply names its thread in `thread_ts`. */
  messages: SlackMessage[];
}

export interface PlaneProject {
  id: string;
  name: string;
  identifier: string;
  /** False for a public project of others. Plane lists it, and refuses everything in it. */
  is_member?: boolean;
  states: Row[];
  issues: Row[];
  labels?: Row[];
  modules?: Row[];
}

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** Made-up items, each as its service sends it. */
export const make = {
  githubPull: (n: number, over: Row = {}): Row => ({
    html_url: `https://github.com/northwind/shop/pull/${n}`, number: n, title: `Pull request ${n}`,
    user: { login: 'dana-reyes' }, updated_at: minutesAgo(n), ...over,
  }),
  gitlabTodo: (n: number, over: Row = {}): Row => ({
    id: n, action_name: 'assigned', state: 'pending', target: { title: `To-do ${n}` },
    target_url: `https://gitlab.com/northwind/api/-/issues/${n}`, project: { path_with_namespace: 'northwind/api' },
    author: { name: 'Dana Reyes' }, updated_at: minutesAgo(n), created_at: minutesAgo(n), ...over,
  }),
  jiraIssue: (n: number, over: Row = {}): Row => ({
    key: `OPS-${n}`,
    fields: { summary: `Ticket ${n}`, duedate: null, priority: { name: 'High' }, updated: minutesAgo(n), project: { name: 'Operations' }, reporter: { displayName: 'Dana Reyes' } },
    ...over,
  }),
  linearIssue: (n: number, over: Row = {}): Row => ({
    id: `linear-issue-${n}`, identifier: `NOR-${n}`, title: `Issue ${n}`, dueDate: '2020-01-01', priority: 2,
    url: `https://linear.app/northwind/issue/NOR-${n}`, updatedAt: minutesAgo(n),
    state: { name: 'Todo', type: 'unstarted' }, assignee: { id: 'linear-me', name: 'Dana Reyes' },
    team: { id: 'team-1', key: 'NOR', name: 'Northwind' }, project: null, ...over,
  }),
  planeIssue: (n: number, over: Row = {}): Row => ({
    id: `plane-issue-${n}`, sequence_id: n, name: `Work item ${n}`, priority: 'high', state: 'state-todo',
    assignees: ['plane-me'], target_date: '2020-01-01', updated_at: minutesAgo(n), ...over,
  }),
  planeProject: (n: number, issues: Row[]): PlaneProject => ({
    id: `project-${n}`, name: `Project ${n}`, identifier: `P${n}`, issues,
    states: [
      { id: 'state-todo', name: 'Todo', group: 'unstarted', color: '#a3a3a3' }, { id: 'state-done', name: 'Done', group: 'completed', color: '#46a758' },
    ],
  }),
  missiveConversation: (n: number, over: Row = {}): Row & { message: Row } => ({
    id: `conv-${n}`, messages_count: 1,
    message: {
      id: `msg-${n}`, type: 'email', subject: `Question ${n}`, preview: `Can you answer question ${n}?`,
      from_field: { address: `sender${n}@example.test`, name: `Sender ${n}` }, to_fields: [{ address: 'dana@example.test' }],
      delivered_at: Math.floor(Date.now() / 1000) - n * 60,
    },
    ...over,
  }),
  outlookMessage: (n: number, over: Row = {}): Row => ({
    id: `mail-${n}`, conversationId: `thread-${n}`, subject: `Mail ${n}`, bodyPreview: `Could you look at mail ${n}?`,
    from: { emailAddress: { address: `writer${n}@example.test`, name: `Writer ${n}` } }, replyTo: [],
    receivedDateTime: minutesAgo(n), isRead: false, isDraft: false, ...over,
  }),
};

/** A Slack time stamp `minutes` ago. `n` keeps two in the same minute apart. */
export const slackTs = (minutes: number, n = 0) => `${Math.floor(Date.now() / 1000) - minutes * 60}.${String(n).padStart(6, '0')}`;

export class FakeServices {
  github = { review: [] as Row[], assigned: [] as Row[] };
  gitlab = { todos: [] as Row[] };
  jira = { issues: [] as Row[] };
  linear = { viewer: { id: 'linear-me', name: 'Dana Reyes' } as Row | null, mine: [] as unknown[], team: [] as unknown[] };
  plane = {
    me: 'plane-me',
    /** Whether it sends a state, a person and a label whole when it is asked to. Older servers send their IDs. */
    expands: true,
    members: [{ id: 'plane-me', display_name: 'Dana Reyes' }, { id: 'plane-2', display_name: 'Lee Park' }] as unknown[],
    projects: [] as PlaneProject[],
  };
  slack = {
    me: 'U0ME', users: { U0DANA: 'Dana Reyes', U0LEE: 'Lee Park' } as Record<string, string>,
    scopes: new Set(['channels:read', 'channels:history', 'im:read', 'im:history', 'users:read', 'mpim:read', 'mpim:history']),
    channels: [] as SlackChannel[],
  };
  /** Each with its newest message, and with those before it when a test needs them. */
  missive = { conversations: [] as (Row & { message: Row; earlier?: Row[] })[] };
  outlook = { messages: [] as Row[] };

  readonly services = Object.fromEntries(
    SERVICE_IDS.map((id) => [id, { slow: 0, requests: [], open: 0, mostOpen: 0 } satisfies FakeService])
  ) as unknown as Record<ServiceId, FakeService>;
  /** Addresses asked for that belong to none of the services. A test that fills this reached too far. */
  readonly strangers: string[] = [];

  /** Puts one thing that waits on the person at every service. */
  fill(): void {
    this.github.review.push(make.githubPull(1));
    this.gitlab.todos.push(make.gitlabTodo(1));
    this.jira.issues.push(make.jiraIssue(1));
    this.linear.mine.push(make.linearIssue(1));
    this.plane.projects.push(make.planeProject(1, [make.planeIssue(1)]));
    this.slack.channels.push({ id: 'D1', is_im: true, messages: [{ ts: slackTs(5), user: 'U0DANA', text: 'Can you check the offer?' }] });
    this.missive.conversations.push(make.missiveConversation(1));
    this.outlook.messages.push(make.outlookMessage(1));
  }

  /** Stands in for the global `fetch`. */
  readonly fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const id = serviceAt(url);
    if (!id) {
      this.strangers.push(url.origin);
      throw new TypeError('fetch failed');
    }
    const service = this.services[id];
    const req: FakeRequest = {
      service: id, method: init?.method ?? 'GET', url, headers: new Headers(init?.headers), body: String(init?.body ?? ''),
      count: service.requests.length + 1,
    };
    service.requests.push(req);
    service.mostOpen = Math.max(service.mostOpen, ++service.open);
    try {
      await wait(service.slow, init?.signal);
      const reply = (await untilAborted(service.instead?.(req), init?.signal)) ?? this.answer(req);
      init?.signal?.throwIfAborted();
      const text = JSON.stringify(reply.body ?? null);
      const half = text.slice(0, Math.floor(text.length / 2));
      return new Response(reply.breaks ? breakingOff(half) : reply.half ? half : text, {
        status: reply.status ?? 200, headers: { 'content-type': 'application/json', ...reply.headers },
      });
    } finally {
      service.open--;
    }
  };

  /** What the service holds for this request now. */
  answer(req: FakeRequest): FakeReply {
    switch (req.service) {
      case 'github': return this.answerGitHub(req);
      case 'gitlab': return this.answerGitLab(req);
      case 'jira': return this.answerJira(req);
      case 'linear': return this.answerLinear(req);
      case 'plane': return this.answerPlane(req);
      case 'slack': return this.answerSlack(req);
      case 'missive': return this.answerMissive(req);
      case 'outlook-zoho': return this.answerOutlook(req);
    }
  }

  private answerGitHub({ url }: FakeRequest): FakeReply {
    if (url.pathname === '/user') return { body: { login: 'dana-reyes' } };
    if (url.pathname === '/graphql') {
      const nodes = this.github.review.map(({ html_url, number, title }) => ({
        repository: { nameWithOwner: 'northwind/shop' }, url: html_url, number, title,
        reviewRequests: { nodes: [{ requestedReviewer: { login: 'dana-reyes' } }] }, reviews: { nodes: [] }, commits: { nodes: [] },
      }));
      return { body: { data: { viewer: { login: 'dana-reyes' }, asked: { nodes }, own: { nodes: [] } } } };
    }
    if (url.pathname !== '/search/issues') return { status: 404, body: { message: 'Not Found' } };
    const all = url.searchParams.get('q')?.includes('review-requested:@me') ? this.github.review : this.github.assigned;
    const size = Math.min(100, Number(url.searchParams.get('per_page') ?? 30));
    const page = Number(url.searchParams.get('page') ?? 1);
    return { body: { total_count: all.length, incomplete_results: false, items: all.slice((page - 1) * size, page * size) } };
  }

  private answerGitLab({ url }: FakeRequest): FakeReply {
    if (url.pathname.endsWith('/api/v4/user')) return { body: { username: 'dana-reyes' } };
    if (!url.pathname.endsWith('/api/v4/todos')) return { status: 404, body: { message: '404 Not Found' } };
    const size = Math.min(100, Number(url.searchParams.get('per_page') ?? 20));
    const page = Number(url.searchParams.get('page') ?? 1);
    const all = this.gitlab.todos;
    const pages = Math.max(1, Math.ceil(all.length / size));
    return {
      body: all.slice((page - 1) * size, page * size),
      headers: { 'x-page': String(page), 'x-per-page': String(size), 'x-total': String(all.length), 'x-total-pages': String(pages), 'x-next-page': page < pages ? String(page + 1) : '' },
    };
  }

  private answerJira({ url }: FakeRequest): FakeReply {
    if (url.pathname.endsWith('/rest/api/3/myself')) return { body: { displayName: 'Dana Reyes' } };
    if (!url.pathname.endsWith('/rest/api/3/search/jql')) return { status: 404, body: { errorMessages: ['Not found'] } };
    const size = Number(url.searchParams.get('maxResults') ?? 50);
    const from = Number(url.searchParams.get('nextPageToken') ?? 0);
    const next = from + size;
    const more = next < this.jira.issues.length;
    return { body: { issues: this.jira.issues.slice(from, next), isLast: !more, ...(more ? { nextPageToken: String(next) } : {}) } };
  }

  private answerLinear({ body }: FakeRequest): FakeReply {
    const { query, variables } = JSON.parse(body) as {
      query: string; variables?: { after?: string; id?: string; input?: Row; filter?: { state: { type: { nin: string[] } } } };
    };
    // Issues in these kinds of state are left out when the query says so.
    const leftOut = variables?.filter?.state.type.nin ?? JSON.parse(/\bnin: (\[[^\]]*\])/.exec(query)?.[1] ?? '[]') as string[];
    const listed = (all: unknown[]) => all.filter((one) => !leftOut.includes(((one as Row | null)?.state as Row | null)?.type as string));
    if (/\bissue\(/.test(query)) return { body: { data: { issue: { team: { states: { nodes: [{ id: 'state-done', type: 'completed' }] } } } } } };
    if (/\bissueUpdate\(/.test(query)) {
      const { stateId, ...fields } = variables?.input ?? {};
      this.linear.mine = (this.linear.mine as Row[]).filter((issue) => !(issue.id === variables?.id && stateId))
        .map((issue) => (issue.id === variables?.id ? { ...issue, ...fields } : issue));
      return { body: { data: { issueUpdate: { success: true } } } };
    }
    const page = (all: unknown[], after?: string, size = 100) => {
      const from = after ? Number(after) : 0;
      const nodes = all.slice(from, from + size);
      return { nodes, pageInfo: { hasNextPage: from + size < all.length, endCursor: nodes.length ? String(from + nodes.length) : null } };
    };
    // Workstreams asks for everybody's issues in one list, with their labels and what their project is for.
    if (/\bquery TrackerIssues\b/.test(query)) {
      const { nodes, pageInfo } = page(listed([...this.linear.mine, ...this.linear.team]), variables?.after, 50);
      const whole = nodes.map((one) => {
        const issue = one as Row | null;
        const project = issue?.project as Row | null | undefined;
        return issue && { labels: page([]), ...issue, ...(typeof project?.id === 'string' ? { project: { initiatives: page([]), ...project } } : {}) };
      });
      return { body: { data: { issues: { nodes: whole, pageInfo } } } };
    }
    const data: Row = {};
    if (/\bviewer\b/.test(query)) data.viewer = this.linear.viewer;
    if (/\bmyIssues\b/.test(query)) data.myIssues = page(listed(this.linear.mine), variables?.after);
    if (/\bteamIssues\b/.test(query)) data.teamIssues = page(listed(this.linear.team));
    return { body: { data } };
  }

  private answerPlane({ url, method, body }: FakeRequest): FakeReply {
    if (url.pathname === '/api/v1/users/me/') return { body: { id: this.plane.me } };
    const route = /^\/api\/v1\/workspaces\/[^/]+\/(.*)$/.exec(url.pathname)?.[1] ?? '';
    const pageOf = (all: unknown[]): FakeReply => {
      const size = Math.min(100, Number(url.searchParams.get('per_page') ?? 100));
      const page = Number((url.searchParams.get('cursor') ?? `${size}:0:0`).split(':')[1]);
      const more = (page + 1) * size < all.length;
      return {
        body: {
          total_count: all.length, next_cursor: `${size}:${page + 1}:0`, prev_cursor: `${size}:${page - 1}:1`,
          next_page_results: more, prev_page_results: page > 0, results: all.slice(page * size, (page + 1) * size),
        },
      };
    };
    if (route === 'members/') return { body: this.plane.members };
    if (route === 'projects/') return pageOf(this.plane.projects.map(({ states: _states, issues: _issues, ...project }) => project));
    const [, projectId, list, issueId] = /^projects\/([^/]+)\/(states|issues|work-items|labels|modules)\/(?:([^/]+)\/)?$/.exec(route) ?? [];
    const project = this.plane.projects.find((p) => p.id === projectId);
    if (project && issueId && method === 'PATCH') {
      project.issues = project.issues.map((issue) => (issue.id === issueId ? { ...issue, ...(JSON.parse(body) as Row) } : issue));
      return { body: project.issues.find((issue) => issue.id === issueId) };
    }
    if (!project || !list) return { status: 404, body: { error: 'The required object does not exist.' } };
    if (project.is_member === false) return { status: 403, body: { detail: 'You do not have permission to perform this action.' } };
    if (list !== 'work-items') return pageOf(project[list as 'states' | 'issues' | 'labels' | 'modules'] ?? []);
    const whole = (field: string) => this.plane.expands && (url.searchParams.get('expand') ?? '').split(',').includes(field);
    const inFull = (all: unknown[], id: unknown) => (all as Row[]).find((one) => one?.id === id) ?? id;
    const allInFull = (all: unknown[], ids: unknown) => (Array.isArray(ids) ? ids.map((id) => inFull(all, id)) : ids);
    return pageOf(project.issues.map((issue) => (issue && typeof issue === 'object' ? {
      ...issue,
      ...(whole('state') ? { state: inFull(project.states, issue.state) } : {}),
      ...(whole('assignees') ? { assignees: allInFull(this.plane.members, issue.assignees) } : {}),
      ...(whole('labels') ? { labels: allInFull(project.labels ?? [], issue.labels) } : {}),
      ...(whole('module') ? { module: issue.module ?? null } : {}),
    } : issue)));
  }

  private answerSlack({ url }: FakeRequest): FakeReply {
    const q = url.searchParams;
    const method = url.pathname.replace('/api/', '');
    const ok = (body: Row): FakeReply => ({ body: { ok: true, ...body } });
    const no = (error: string, more: Row = {}): FakeReply => ({ body: { ok: false, error, ...more } });
    if (method === 'auth.test') return ok({ user_id: this.slack.me, user: 'dana', team: 'Northwind' });
    if (method === 'users.info') {
      const name = this.slack.users[q.get('user') ?? ''];
      return name ? ok({ user: { id: q.get('user'), real_name: name, profile: { display_name: name } } }) : no('user_not_found');
    }
    if (method === 'conversations.list') {
      const types = (q.get('types') ?? 'public_channel').split(',');
      const needs: Record<string, string> = { im: 'im:read', mpim: 'mpim:read', public_channel: 'channels:read', private_channel: 'groups:read' };
      const missing = types.map((type) => needs[type]).filter((scope) => !this.slack.scopes.has(scope));
      if (missing.length) return no('missing_scope', { needed: missing.join(','), provided: [...this.slack.scopes].join(',') });
      const kind = (c: SlackChannel) => (c.is_im ? 'im' : c.is_mpim ? 'mpim' : 'public_channel');
      const all = this.slack.channels.filter((c) => types.includes(kind(c)));
      const limit = Number(q.get('limit') ?? 100);
      const from = Number(q.get('cursor') || 0);
      const next = from + limit < all.length ? String(from + limit) : '';
      return ok({
        channels: all.slice(from, from + limit).map(({ messages: _messages, ...c }) => c),
        response_metadata: { next_cursor: next },
      });
    }
    const channel = this.slack.channels.find((c) => c.id === q.get('channel'));
    if (!channel) return no('channel_not_found');
    const limit = Math.min(15, Number(q.get('limit') ?? 15));
    const threadOf = (root: string) => channel.messages.filter((m) => m.thread_ts === root && m.ts !== root);
    const parent = (m: SlackMessage): SlackMessage => {
      const replies = threadOf(m.ts);
      return replies.length
        ? { ...m, thread_ts: m.ts, reply_count: replies.length, latest_reply: replies.at(-1)!.ts, reply_users: [...new Set(replies.map((r) => r.user ?? ''))] }
        : m;
    };
    const pageOf = (all: SlackMessage[], cursor: string | null) => {
      const from = Number(cursor || 0);
      const more = from + limit < all.length;
      return ok({ messages: all.slice(from, from + limit), has_more: more, ...(more ? { response_metadata: { next_cursor: String(from + limit) } } : {}) });
    };
    if (method === 'conversations.history') {
      const latest = q.get('latest');
      const roots = channel.messages.filter((m) => !m.thread_ts || m.thread_ts === m.ts || m.subtype === 'thread_broadcast');
      return pageOf(roots.filter((m) => !latest || m.ts < latest).map(parent).reverse(), q.get('cursor'));
    }
    if (method === 'conversations.replies') {
      const root = channel.messages.find((m) => m.ts === q.get('ts'));
      if (!root) return no('thread_not_found');
      return pageOf([parent(root), ...threadOf(root.ts)], q.get('cursor'));
    }
    return no('unknown_method');
  }

  private answerMissive({ url }: FakeRequest): FakeReply {
    const route = url.pathname.replace('/v1/', '');
    const all = this.missive.conversations;
    const limit = Number(url.searchParams.get('limit') ?? 25);
    const plain = ({ message: _message, earlier: _earlier, ...c }: (typeof all)[number]) =>
      ({ users: [{ id: 'missive-me', archived: false, closed: false, trashed: false, junked: false, snoozed: false }], ...c });
    const inInbox = ({ users }: Row) => !(users as Row[]).some((user) => Object.values(user).includes(true));
    if (route === 'users') return { body: { users: [{ id: 'missive-me', me: true, name: 'Dana Reyes' }] } };
    if (route === 'conversations') return { body: { conversations: all.map(plain).filter(inInbox).slice(0, limit) } };
    const [, id, messages] = /^conversations\/([^/]+)(\/messages)?$/.exec(route) ?? [];
    const found = all.find((c) => c.id === id);
    if (!found) return { status: 404, body: { error: 'Not found' } };
    return { body: messages ? { messages: [found.message, ...(found.earlier ?? [])].slice(0, limit) } : { conversations: [plain(found)] } };
  }

  private answerOutlook({ url }: FakeRequest): FakeReply {
    const all = this.outlook.messages;
    const id = /\/messages\/([^/]+)$/.exec(url.pathname)?.[1];
    if (id) {
      const found = all.find((m) => m.id === decodeURIComponent(id));
      return found ? { body: { isRead: found.isRead } } : { status: 404, body: { error: { code: 'ErrorItemNotFound' } } };
    }
    const top = Number(url.searchParams.get('$top') ?? 10);
    return {
      body: {
        value: all.slice(0, top),
        ...(all.length > top ? { '@odata.nextLink': `https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?$skip=${top}` } : {}),
      },
    };
  }
}

/** The service an address belongs to, or null for any other address. */
export function serviceAt(url: URL): ServiceId | null {
  if (url.hostname === 'api.github.com') return 'github';
  if (url.hostname === 'api.linear.app') return 'linear';
  if (url.hostname === 'api.plane.so') return 'plane';
  if (url.hostname === 'slack.com') return 'slack';
  if (url.hostname === 'public.missiveapp.com') return 'missive';
  if (url.hostname === 'graph.microsoft.com') return 'outlook-zoho';
  if (url.hostname === 'api.atlassian.com' || url.hostname.endsWith('.atlassian.net')) return 'jira';
  if (url.pathname.includes('/api/v4/')) return 'gitlab';
  return null;
}

/** A body whose connection is lost after `text`. */
const breakingOff = (text: string) => new ReadableStream({
  start: (body) => body.enqueue(new TextEncoder().encode(text)),
  pull: (body) => body.error(new TypeError('terminated')),
});

/** Waits, and gives up like a real request when its signal is aborted. */
function wait(ms: number, signal?: AbortSignal | null): Promise<void> {
  signal?.throwIfAborted();
  if (ms <= 0) return Promise.resolve();
  let timer: NodeJS.Timeout;
  return untilAborted(new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); }), signal).finally(() => clearTimeout(timer));
}

/** Settles with `answer`, or fails like a real request as soon as its signal is aborted. */
async function untilAborted<T>(answer: T | Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal || !(answer instanceof Promise)) return answer;
  signal.throwIfAborted();
  const aborted = Promise.withResolvers<never>();
  const abort = () => aborted.reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try {
    return await Promise.race([answer, aborted.promise]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
