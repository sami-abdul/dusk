import { getTodayPkt } from '../collectors/trackers.js';
import { endOfPersonDay } from '../person-time.js';
import type { LinkedCredential, LinkedHttpResponse, LinkedItem, LinkedReader, LinkedReadResult } from './types.js';

/**
 * Readers for code hosts and issue trackers. Each makes one or two read requests and turns the
 * answer into items that need the user. Linear and Plane are read by the tracker collectors, which
 * take a linked account's key when no settings file holds one.
 */

const USER_AGENT = 'command-inbox-linked-account';

const rec = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const str = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** What a request to GitHub carries when the account is connected with a token. */
export const githubHeaders = (cred: LinkedCredential) => ({
  Accept: 'application/vnd.github+json',
  Authorization: `Bearer ${cred.token ?? ''}`,
  'User-Agent': USER_AGENT,
});

/** GitHub answers a spent or secondary rate limit with 403, which is not a refused sign-in. */
function rateLimited(res: LinkedHttpResponse): boolean {
  if (res.status === 429) return true;
  return res.status === 403 && /rate limit|abuse detection/i.test(str(rec(res.body).message) ?? '');
}

function refused(res: LinkedHttpResponse): boolean {
  return res.status === 401 || res.status === 403;
}

function failed(res: LinkedHttpResponse): LinkedReadResult | null {
  // A rate limit passes on its own, so the account keeps its cards and is read again next time.
  if (rateLimited(res)) return { items: [], error: 'is rate limited for now' };
  if (refused(res)) return { items: [], authFailed: true };
  if (res.status < 200 || res.status >= 300) return { items: [], error: `answered with HTTP ${res.status}` };
  return null;
}

/** A success whose body is not the expected list, such as a cut-off answer, is a failed read, never an empty one. */
const UNREADABLE: LinkedReadResult = { items: [], error: 'sent an answer that could not be read' };

/** Each read asks for up to three pages of 100. Every item read counts when cards close, shown or not. */
const PAGE_SIZE = 100;
const MAX_PAGES = 3;

/** A GitHub search: review requests and open issues or pull requests assigned to the user. */
const GITHUB_QUERIES = [
  { reason: 'Review requested', q: 'is:open is:pr review-requested:@me archived:false' },
  { reason: 'Assigned', q: 'is:open assignee:@me archived:false' },
] as const;

export const readGitHub: LinkedReader = async (cred, ctx) => {
  const items = new Map<string, LinkedItem>();
  let truncated = false;
  for (const { reason, q } of GITHUB_QUERIES) {
    let read = 0;
    // Pages are read one after another, sorted by last update. A list that changed between two pages
    // can skip an item, so a repeat or a new total marks the read as cut short.
    const inQuery = new Set<string>();
    let firstTotal: number | null = null;
    for (let page = 1; page <= MAX_PAGES; page++) {
      const path = `search/issues?q=${encodeURIComponent(q)}&sort=updated&order=desc&per_page=${PAGE_SIZE}&page=${page}`;
      let res: LinkedHttpResponse | null;
      if (cred.via === 'gh_cli') {
        res = await ctx.ghApi(path);
        if (!res) return { items: [], unavailable: true };
      } else {
        res = await ctx.http({
          url: `https://api.github.com/${path}`,
          method: 'GET',
          headers: githubHeaders(cred),
        });
      }
      const bad = failed(res);
      if (bad) return bad;
      const body = rec(res.body);
      if (!Array.isArray(body.items)) return UNREADABLE;
      const total = typeof body.total_count === 'number' ? body.total_count : body.items.length;
      read += body.items.length;
      if (body.incomplete_results === true) truncated = true;
      if (firstTotal === null) firstTotal = total;
      else if (total !== firstTotal) truncated = true;
      for (const raw of body.items) {
        const row = rec(raw);
        const url = str(row.html_url);
        const title = str(row.title);
        if (!url || !title) continue;
        if (inQuery.has(url)) truncated = true;
        inQuery.add(url);
        // The review request wins when both searches find one pull request.
        if (items.has(url)) continue;
        const repo = /github\.com\/([^/]+\/[^/]+)\//.exec(url)?.[1] ?? null;
        items.set(url, {
          connectorId: 'github',
          externalId: url.replace(/^https:\/\/github\.com\//, ''),
          reason,
          title,
          where: repo,
          url,
          from: str(rec(row.user).login),
          updatedAt: str(row.updated_at),
        });
      }
      const more = body.items.length >= PAGE_SIZE && total > read;
      if (!more) break;
      if (page === MAX_PAGES) truncated = true;
    }
  }
  return { items: [...items.values()], truncated };
};

const GITLAB_ACTIONS: Record<string, string> = {
  assigned: 'Assigned',
  review_requested: 'Review requested',
  mentioned: 'Mentioned',
  directly_addressed: 'Mentioned',
  approval_required: 'Approval needed',
  build_failed: 'Pipeline failed',
  unmergeable: 'Cannot merge',
  marked: 'To do',
};

/** What a to-do asks for, in the words of its card. */
export const gitlabReason = (action: string) => (Object.hasOwn(GITLAB_ACTIONS, action) ? GITLAB_ACTIONS[action] : 'To do');

/**
 * The host, lower case, and the path a site's address names, or the address itself when it does not
 * parse. A path keeps its case: GitLab paths are case sensitive, so /A and /a are two servers.
 */
export function siteOf(address: string): string {
  try {
    const url = new URL(address);
    return url.host.toLowerCase() + url.pathname.replace(/\/+$/, '');
  } catch {
    return address.toLowerCase();
  }
}

/** The site as the version before this one named it, all lower case, so its cards carry over. */
function lowerSiteOf(address: string): string {
  return siteOf(address).toLowerCase();
}

/** GitLab's to-do list is exactly what waits on the user there. */
export const readGitLab: LinkedReader = async (cred, ctx) => {
  const base = (cred.settings.baseUrl ?? 'https://gitlab.com').replace(/\/+$/, '');
  // Ids are per server, so the server is part of each item's id.
  const server = siteOf(base);
  const scope = `${server}/`;
  const headers: Record<string, string> =
    cred.via === 'oauth' ? { Authorization: `Bearer ${cred.token ?? ''}` } : { 'PRIVATE-TOKEN': cred.token ?? '' };
  const items: LinkedItem[] = [];
  let truncated = false;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await ctx.http({
      url: `${base}/api/v4/todos?state=pending&per_page=${PAGE_SIZE}&page=${page}`,
      method: 'GET',
      headers,
    });
    const bad = failed(res);
    if (bad) return bad;
    if (!Array.isArray(res.body)) return UNREADABLE;
    for (const raw of res.body) {
      const row = rec(raw);
      const id = row.id;
      const target = rec(row.target);
      const title = str(target.title) ?? str(row.body);
      if ((typeof id !== 'number' && typeof id !== 'string') || !title) continue;
      const action = str(row.action_name) ?? 'marked';
      items.push({
        connectorId: 'gitlab',
        externalId: `${server}/todo-${id}`,
        legacyExternalId: `todo-${id}`,
        legacyExternalIds: [`${lowerSiteOf(base)}/todo-${id}`],
        reason: gitlabReason(action),
        title,
        where: str(rec(row.project).path_with_namespace),
        url: str(row.target_url),
        from: str(rec(row.author).name),
        updatedAt: str(row.updated_at) ?? str(row.created_at),
        urgent: action === 'build_failed' || action === 'unmergeable',
      });
    }
    // A full page may have more behind it.
    if (res.body.length < PAGE_SIZE) break;
    if (page === MAX_PAGES) truncated = true;
  }
  return { items, truncated, scope };
};

/** Issues assigned to the user that are due by tomorrow or marked highest or high. */
export const JIRA_JQL =
  'assignee = currentUser() AND statusCategory != Done AND (duedate <= endOfDay("+1d") OR priority in (Highest, High)) ORDER BY updated DESC';

export const readJira: LinkedReader = async (cred, ctx) => {
  let base: string;
  let site: string;
  let auth: string;
  if (cred.via === 'oauth') {
    // An Atlassian sign-in reaches a site through its cloud id.
    const sites = await ctx.http({
      url: 'https://api.atlassian.com/oauth/token/accessible-resources',
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: `Bearer ${cred.token ?? ''}` },
    });
    const bad = failed(sites);
    if (bad) return bad;
    const first = rec(list(sites.body)[0]);
    const cloudId = str(first.id);
    if (!cloudId) return { items: [], error: 'has no Jira site this sign-in can reach' };
    base = `https://api.atlassian.com/ex/jira/${encodeURIComponent(cloudId)}`;
    site = str(first.url) ?? base;
    auth = `Bearer ${cred.token ?? ''}`;
  } else {
    const host = cred.settings.site;
    if (!host || !cred.settings.email) return { items: [], error: 'has no site or email saved with its key' };
    base = `https://${host}`;
    site = base;
    auth = `Basic ${Buffer.from(`${cred.settings.email}:${cred.token ?? ''}`).toString('base64')}`;
  }
  // Due dates are days where the person is, as the tracker collectors read them.
  const today = getTodayPkt();
  const items: LinkedItem[] = [];
  let truncated = false;
  let pageToken: string | null = null;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const query = new URLSearchParams({
      jql: JIRA_JQL,
      fields: 'summary,duedate,priority,updated,reporter,project',
      maxResults: String(PAGE_SIZE),
    });
    if (pageToken) query.set('nextPageToken', pageToken);
    const res = await ctx.http({
      url: `${base}/rest/api/3/search/jql?${query}`,
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: auth },
    });
    const bad = failed(res);
    if (bad) return bad;
    const body = rec(res.body);
    if (!Array.isArray(body.issues)) return UNREADABLE;
    for (const raw of body.issues) {
      const row = rec(raw);
      const key = str(row.key);
      const fields = rec(row.fields);
      const title = str(fields.summary);
      if (!key || !title) continue;
      const due = str(fields.duedate);
      const overdue = Boolean(due && due < today);
      items.push({
        connectorId: 'jira',
        // Keys repeat across sites, so the site is part of each item's id.
        externalId: `${siteOf(site)}/${key}`,
        legacyExternalId: key,
        reason: overdue ? 'Overdue' : due ? 'Due' : 'High priority',
        title: `${key} ${title}`,
        where: str(rec(fields.project).name),
        url: `${site.replace(/\/+$/, '')}/browse/${encodeURIComponent(key)}`,
        from: str(rec(fields.reporter).displayName),
        updatedAt: str(fields.updated),
        dueAt: endOfPersonDay(due),
        urgent: overdue,
      });
    }
    // The search answers a next page token while more issues match.
    pageToken = str(body.nextPageToken);
    if (!pageToken) {
      if (body.isLast === false) truncated = true;
      break;
    }
    if (page === MAX_PAGES) truncated = true;
  }
  return { items, truncated, scope: `${siteOf(site)}/` };
};

/** The readers this module provides, by connector id. */
export const CODE_HOST_READERS: Readonly<Record<string, LinkedReader>> = {
  github: readGitHub,
  gitlab: readGitLab,
  jira: readJira,
};

/** The key a tracker collector sends for a linked Linear account: a pasted key as is, an OAuth token as a bearer. */
export function linearAuthorization(cred: LinkedCredential | undefined): string | null {
  if (!cred?.token) return null;
  return cred.via === 'oauth' ? `Bearer ${cred.token}` : cred.token;
}
