import { getTodayPkt } from '../collectors/trackers.js';
import { CUT_SHORT_WORDS, missingWords } from '../connectors/sign-in/words.js';
import { endOfPersonDay } from '../person-time.js';
import { ask, list, ReadStopped, rec, str, UNREADABLE } from './ask.js';
import type { LinkedCredential, LinkedItem, LinkedReader } from './types.js';

/**
 * Readers for code hosts and issue trackers. Each makes one or two read requests and turns the
 * answer into items that need the user. Linear and Plane are read by the tracker collectors, which
 * take a linked account's key when no settings file holds one.
 */

const USER_AGENT = 'command-inbox-linked-account';

/** What a request to GitHub carries when the account is connected with a token. */
export const githubHeaders = (cred: LinkedCredential) => ({
  Accept: 'application/vnd.github+json',
  Authorization: `Bearer ${cred.token ?? ''}`,
  'User-Agent': USER_AGENT,
});

/** Each read asks for up to three pages of 100. Every item read counts when cards close, shown or not. */
const PAGE_SIZE = 100;
const MAX_PAGES = 3;

/** What a read has so far. Items are checked one by one, so an odd one costs no other its place. */
interface Found {
  /** By external ID. */
  items: Map<string, LinkedItem>;
  /** The external IDs of items that came without what a card needs. */
  odd: Set<string>;
  /** Items that do not even say which one they are. */
  unnamed: number;
  /** How many pages came. */
  pages: number;
  /** The list may lack items, as when it changed while it was read. */
  truncated: boolean;
  /** The list goes on after the last page that is read. */
  longer: boolean;
  /** The start every item ID shares, when the service has more than one site. */
  scope?: string;
}

/** A reader that keeps the pages it has when a later one fails, and says what is missing. `one` is what an item is called. */
const collect = (one: string, read: (found: Found, ...asked: Parameters<LinkedReader>) => Promise<void>): LinkedReader => async (cred, ctx) => {
  const found: Found = { items: new Map(), odd: new Set(), unnamed: 0, pages: 0, truncated: false, longer: false };
  let stopped: ReadStopped | null = null;
  try {
    await read(found, cred, ctx);
  } catch (err) {
    if (!(err instanceof ReadStopped)) throw err;
    if (err.kind === 'missing') return { items: [], unavailable: true };
    if (err.kind === 'refused') return { items: [], authFailed: true };
    if (found.pages === 0) return { items: [], error: err.message, waitMs: err.waitMs };
    stopped = err;
  }
  const { items, unnamed, truncated, longer, scope } = found;
  const keepIds = [...found.odd].filter((id) => !items.has(id));
  const notes = [missingWords(keepIds.length + unnamed, one), stopped ? CUT_SHORT_WORDS : null].filter((note) => note !== null);
  return {
    items: [...items.values()], keepIds, scope,
    truncated: truncated || stopped !== null, waitMs: stopped?.waitMs,
    // An item with no name can be any of those that did not come.
    unsure: longer || unnamed > 0,
    ...(notes.length > 0 ? { note: notes.join(' '), partial: true } : {}),
  };
};

/** A GitHub search: review requests and open issues or pull requests assigned to the user. */
const GITHUB_QUERIES = [
  { reason: 'Review requested', q: 'is:open is:pr review-requested:@me archived:false' },
  { reason: 'Assigned', q: 'is:open assignee:@me archived:false' },
] as const;

export const readGitHub = collect('item', async (found, cred, ctx) => {
  const search = (path: string) => cred.via === 'gh_cli'
    ? ctx.ghApi(path)
    : ctx.http({ url: `https://api.github.com/${path}`, method: 'GET', headers: githubHeaders(cred) });
  for (const { reason, q } of GITHUB_QUERIES) {
    let read = 0;
    // Pages are read one after another, sorted by last update. A list that changed between two pages
    // can skip an item, so a repeat or a new total marks the read as cut short.
    const inQuery = new Set<string>();
    let firstTotal: number | null = null;
    for (let page = 1; page <= MAX_PAGES; page++) {
      const path = `search/issues?q=${encodeURIComponent(q)}&sort=updated&order=desc&per_page=${PAGE_SIZE}&page=${page}`;
      const body = rec((await ask(() => search(path))).body);
      if (!Array.isArray(body.items)) throw new ReadStopped(UNREADABLE);
      found.pages++;
      const total = typeof body.total_count === 'number' ? body.total_count : body.items.length;
      read += body.items.length;
      if (body.incomplete_results === true) found.truncated = true;
      if (firstTotal === null) firstTotal = total;
      else if (total !== firstTotal) found.truncated = true;
      for (const raw of body.items) {
        const row = rec(raw);
        const url = str(row.html_url);
        if (!url) {
          found.unnamed++;
          continue;
        }
        if (inQuery.has(url)) found.truncated = true;
        inQuery.add(url);
        const externalId = url.replace(/^https:\/\/github\.com\//, '');
        // The review request wins when both searches find one pull request.
        if (found.items.has(externalId)) continue;
        const title = str(row.title);
        if (!title) {
          found.odd.add(externalId);
          continue;
        }
        found.items.set(externalId, {
          connectorId: 'github',
          externalId,
          reason,
          title,
          where: /github\.com\/([^/]+\/[^/]+)\//.exec(url)?.[1] ?? null,
          url,
          from: str(rec(row.user).login),
          updatedAt: str(row.updated_at),
        });
      }
      const more = body.items.length >= PAGE_SIZE && total > read;
      if (!more) break;
      if (page === MAX_PAGES) found.longer = true;
    }
  }
});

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
export const readGitLab = collect('to-do', async (found, cred, ctx) => {
  const base = (cred.settings.baseUrl ?? 'https://gitlab.com').replace(/\/+$/, '');
  // Ids are per server, so the server is part of each item's id.
  const server = siteOf(base);
  found.scope = `${server}/`;
  const headers: Record<string, string> =
    cred.via === 'oauth' ? { Authorization: `Bearer ${cred.token ?? ''}` } : { 'PRIVATE-TOKEN': cred.token ?? '' };
  let firstTotal: number | undefined;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const { body, total } = await ask(() => ctx.http({
      url: `${base}/api/v4/todos?state=pending&per_page=${PAGE_SIZE}&page=${page}`,
      method: 'GET',
      headers,
    }));
    if (!Array.isArray(body)) throw new ReadStopped(UNREADABLE);
    found.pages++;
    // A to-do done between two requests moves the next page's first one onto the page already read.
    if (firstTotal !== undefined && total !== firstTotal) found.truncated = true;
    firstTotal ??= total;
    for (const raw of body) {
      const row = rec(raw);
      const id = typeof row.id === 'number' ? String(row.id) : str(row.id);
      if (!id) {
        found.unnamed++;
        continue;
      }
      const externalId = `${server}/todo-${id}`;
      const title = str(rec(row.target).title) ?? str(row.body);
      if (!title) {
        found.odd.add(externalId);
        continue;
      }
      const action = str(row.action_name) ?? 'marked';
      found.items.set(externalId, {
        connectorId: 'gitlab',
        externalId,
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
    if (body.length < PAGE_SIZE) break;
    if (page === MAX_PAGES) found.longer = true;
  }
});

/** Issues assigned to the user that are due by tomorrow or marked highest or high. */
export const JIRA_JQL =
  'assignee = currentUser() AND statusCategory != Done AND (duedate <= endOfDay("+1d") OR priority in (Highest, High)) ORDER BY updated DESC';

export const readJira = collect('ticket', async (found, cred, ctx) => {
  let base: string;
  let site: string;
  let auth: string;
  if (cred.via === 'oauth') {
    // An Atlassian sign-in reaches a site through its cloud id.
    const sites = await ask(() => ctx.http({
      url: 'https://api.atlassian.com/oauth/token/accessible-resources',
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: `Bearer ${cred.token ?? ''}` },
    }));
    const first = rec(list(sites.body)[0]);
    const cloudId = str(first.id);
    if (!cloudId) throw new ReadStopped('has no Jira site this sign-in can reach');
    base = `https://api.atlassian.com/ex/jira/${encodeURIComponent(cloudId)}`;
    site = str(first.url) ?? base;
    auth = `Bearer ${cred.token ?? ''}`;
  } else {
    const host = cred.settings.site;
    if (!host || !cred.settings.email) throw new ReadStopped('has no site or email saved with its key');
    base = `https://${host}`;
    site = base;
    auth = `Basic ${Buffer.from(`${cred.settings.email}:${cred.token ?? ''}`).toString('base64')}`;
  }
  // Keys repeat across sites, so the site is part of each item's id.
  found.scope = `${siteOf(site)}/`;
  // Due dates are days where the person is, as the tracker collectors read them.
  const today = getTodayPkt();
  let pageToken: string | null = null;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const query = new URLSearchParams({
      jql: JIRA_JQL,
      fields: 'summary,duedate,priority,updated,reporter,project',
      maxResults: String(PAGE_SIZE),
    });
    if (pageToken) query.set('nextPageToken', pageToken);
    const body = rec((await ask(() => ctx.http({
      url: `${base}/rest/api/3/search/jql?${query}`,
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: auth },
    }))).body);
    if (!Array.isArray(body.issues)) throw new ReadStopped(UNREADABLE);
    found.pages++;
    for (const raw of body.issues) {
      const row = rec(raw);
      const key = str(row.key);
      if (!key) {
        found.unnamed++;
        continue;
      }
      const externalId = `${found.scope}${key}`;
      const fields = rec(row.fields);
      const title = str(fields.summary);
      const due = str(fields.duedate);
      if (!title || (fields.duedate != null && !due)) {
        found.odd.add(externalId);
        continue;
      }
      const overdue = Boolean(due && due < today);
      found.items.set(externalId, {
        connectorId: 'jira',
        externalId,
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
      if (body.isLast === false) found.truncated = true;
      break;
    }
    if (page === MAX_PAGES) found.longer = true;
  }
});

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
