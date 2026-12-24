import { asRecord, ServiceError, type ServiceProblem } from './http.js';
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

interface SiteIssues {
  issues: SignedInJiraIssue[];
  /** Whether everything on the list came. When not, an issue missing here may still be open. */
  whole: boolean;
  /** How many came without their key or title. */
  missing: number;
}

export interface JiraRead {
  /** Sites that answered, with their issues. */
  sites: (SiteIssues & { site: JiraSite })[];
  /** Sites that could not be read, and why, or that were not asked. Nothing is known of their issues. */
  unread: { site: JiraSite; problem: ServiceProblem | null }[];
  /** How many sites came without their ID or address, so not even which ones they are is known. */
  unnamed: number;
}

/** The sites the person let Dusk into. One comes once for each product it has. */
async function jiraSites(ask: AskTool, service: SignInService): Promise<{ sites: JiraSite[]; unnamed: number }> {
  const answer = await ask('getAccessibleAtlassianResources', {});
  const rows = needList(asRecord(answer)?.resources ?? asRecord(answer)?.values ?? answer);
  const sites = new Map<string, JiraSite>();
  let unnamed = 0;
  for (const raw of rows) {
    const row = asRecord(raw);
    const cloudId = cleanId(row?.id);
    const url = itemLink(row?.url, service);
    if (!cloudId || !url) unnamed++;
    else if (!sites.has(cloudId)) sites.set(cloudId, { cloudId, url: new URL(url).origin, name: cleanText(row?.name, 80) ?? new URL(url).hostname });
  }
  if (sites.size === 0) throw new ServiceError(unnamed > 0 ? 'unexpected' : 'no_site');
  return { sites: [...sites.values()], unnamed };
}

export async function jiraPerson(ask: AskTool, service: SignInService): Promise<SignedInPerson> {
  const user = needRecord(await ask('atlassianUserInfo', {}));
  const id = cleanId(user.account_id ?? user.accountId);
  if (!id) throw new ServiceError('unexpected');
  const { sites } = await jiraSites(ask, service);
  return {
    id,
    name: cleanText(user.name ?? user.displayName, 80) ?? 'You',
    place: sites.length === 1 ? sites[0].name : `${sites.length} sites`,
    facts: {},
  };
}

async function siteIssues(ask: AskTool, site: JiraSite, jql: string): Promise<SiteIssues> {
  const issues = new Map<string, SignedInJiraIssue>();
  let missing = 0;
  const done = (whole: boolean): SiteIssues => {
    // Issues came and none could be read: that must never look like an empty list.
    if (issues.size === 0 && missing > 0) throw new ServiceError('unexpected');
    return { issues: [...issues.values()], whole: whole && missing === 0, missing };
  };
  let token: string | null = null;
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
      const key = cleanId(row?.key);
      const title = cleanText(fields.summary);
      if (!key || !/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(key) || !title) {
        missing++;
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
    if (!more) return done(true);
    if (page >= MOST_PAGES || !next || next === token) return done(false);
    token = next;
  }
}

/** What one site says that leaves the others as they are: it says no, or its answer cannot be read. */
const OF_ONE_SITE: readonly ServiceProblem[] = ['forbidden', 'tool_failed', 'unexpected'];

/** Reads each site. One that cannot be read is left out as long as another can. */
export async function jiraIssues(ask: AskTool, service: SignInService, jql: string): Promise<JiraRead> {
  const { sites, unnamed } = await jiraSites(ask, service);
  const read: JiraRead['sites'] = [];
  const failed: { site: JiraSite; problem: ServiceProblem }[] = [];
  for (const site of sites.slice(0, MOST_SITES)) {
    try {
      read.push({ site, ...(await siteIssues(ask, site, jql)) });
    } catch (error) {
      if (!(error instanceof ServiceError) || !OF_ONE_SITE.includes(error.problem)) throw error;
      failed.push({ site, problem: error.problem });
    }
  }
  if (read.length === 0) throw new ServiceError(failed[0].problem);
  return { sites: read, unread: [...failed, ...sites.slice(MOST_SITES).map((site) => ({ site, problem: null }))], unnamed };
}
