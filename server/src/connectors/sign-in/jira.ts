import { asRecord, ServiceError } from './http.js';
import { needList, needRecord, type AskTool, type SignedInPerson } from './reading.js';
import { itemLink, type SignInService } from './services.js';
import { cleanDay, cleanId, cleanMoment, cleanText } from './text.js';

/** Jira Cloud, read with a sign-in. The person picks one or more sites on Atlassian's page. */

const PAGE = 100;
/** As with a key. A longer list is read in part, and then closes no card. */
const MOST_PAGES = 3;
/** Read one after another. Nobody is known to need more, and each costs a request a minute. */
const MOST_SITES = 10;
const FIELDS = ['summary', 'duedate', 'priority', 'updated', 'reporter', 'project'];

export interface JiraSite {
  cloudId: string;
  /** Such as `https://northwind.atlassian.net`. */
  url: string;
  name: string;
}

export interface SignedInJiraIssue {
  key: string;
  title: string;
  due: string | null;
  where: string | null;
  from: string | null;
  updatedAt: string | null;
}

export interface JiraRead {
  /** Sites that answered, with their issues. When a site was not read `whole`, one missing here may still be open. */
  sites: { site: JiraSite; issues: SignedInJiraIssue[]; whole: boolean }[];
  /** Sites that turned the read down, or were not asked. Nothing is known of their issues. */
  unread: JiraSite[];
}

async function jiraSites(ask: AskTool, service: SignInService): Promise<JiraSite[]> {
  const answer = await ask('getAccessibleAtlassianResources', {});
  const sites: JiraSite[] = [];
  for (const raw of needList(asRecord(answer)?.resources ?? asRecord(answer)?.values ?? answer)) {
    const row = asRecord(raw);
    const cloudId = cleanId(row?.id);
    const url = itemLink(row?.url, service);
    if (!cloudId || !url || sites.some((site) => site.cloudId === cloudId)) continue;
    sites.push({ cloudId, url: new URL(url).origin, name: cleanText(row?.name, 80) ?? new URL(url).hostname });
  }
  return sites;
}

export async function jiraPerson(ask: AskTool, service: SignInService): Promise<SignedInPerson> {
  const user = needRecord(await ask('atlassianUserInfo', {}));
  const id = cleanId(user.account_id ?? user.accountId);
  if (!id) throw new ServiceError('unexpected');
  const sites = await jiraSites(ask, service);
  if (!sites.length) throw new ServiceError('no_site');
  return {
    id,
    name: cleanText(user.name ?? user.displayName, 80) ?? 'You',
    place: sites.length === 1 ? sites[0].name : `${sites.length} sites`,
    facts: {},
  };
}

async function siteIssues(ask: AskTool, site: JiraSite, jql: string): Promise<{ issues: SignedInJiraIssue[]; whole: boolean }> {
  const issues = new Map<string, SignedInJiraIssue>();
  let token: string | null = null;
  let whole = true;
  for (let page = 1; ; page++) {
    const answer: Record<string, unknown> = needRecord(await ask('searchJiraIssuesUsingJql', {
      cloudId: site.cloudId, jql, fields: FIELDS, maxResults: PAGE, ...(token ? { nextPageToken: token } : {}),
    }));
    // Either a plain list or one with its paging beside it.
    const connection = asRecord(answer.issues);
    const rows = needList(connection ? connection.nodes : answer.issues);
    for (const raw of rows) {
      const row = asRecord(raw);
      const fields = asRecord(row?.fields) ?? {};
      const key = typeof row?.key === 'string' && /^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(row.key) ? row.key : null;
      const title = cleanText(fields.summary);
      if (!key || !title) {
        // It is still open, so this read cannot say what is missing.
        whole = false;
        continue;
      }
      issues.set(key, {
        key,
        title,
        due: cleanDay(fields.duedate) ?? null,
        where: cleanText(asRecord(fields.project)?.name, 200),
        from: cleanText(asRecord(fields.reporter)?.displayName, 80),
        updatedAt: cleanMoment(fields.updated),
      });
    }
    const info = asRecord(connection?.pageInfo);
    const rawNext = answer.nextPageToken ?? info?.endCursor;
    const next: string | null = typeof rawNext === 'string' && rawNext ? rawNext : null;
    const said = typeof answer.isLast === 'boolean' ? !answer.isLast : typeof info?.hasNextPage === 'boolean' ? info.hasNextPage : null;
    const more = said ?? (next !== null || rows.length >= PAGE);
    if (!more) return { issues: [...issues.values()], whole };
    if (page >= MOST_PAGES || !next || next === token) return { issues: [...issues.values()], whole: false };
    token = next;
  }
}

/** Reads each site. One that says no is left out as long as another answers. */
export async function jiraIssues(ask: AskTool, service: SignInService, jql: string): Promise<JiraRead> {
  const all = await jiraSites(ask, service);
  if (!all.length) throw new ServiceError('no_site');
  const read: JiraRead = { sites: [], unread: all.slice(MOST_SITES) };
  let refusal: unknown = null;
  for (const site of all.slice(0, MOST_SITES)) {
    try {
      read.sites.push({ site, ...(await siteIssues(ask, site, jql)) });
    } catch (error) {
      if (!(error instanceof ServiceError) || (error.problem !== 'forbidden' && error.problem !== 'tool_failed')) throw error;
      refusal = error;
      read.unread.push(site);
    }
  }
  if (!read.sites.length) throw refusal;
  return read;
}
