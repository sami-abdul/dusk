import { rec, str } from '../../linked-accounts/ask.js';
import { SIGN_IN_SERVICES, itemLink } from '../../connectors/sign-in/services.js';
import { id, message, Missing, origin, pages, rows, ticket, tickets, type Entry, type Reader, type Row, type Source } from './source.js';

function text(value: unknown): string {
  if (typeof value === 'string') return value;
  const node = rec(value);
  if (node.type === 'text') return str(node.text) ?? '';
  if (node.type === 'hardBreak') return '\n';
  return Array.isArray(node.content) ? node.content.map(text).join(node.type === 'paragraph' ? '' : '\n') : '';
}

type Site = { host: string; cloudId?: string; base: string };
const fields = ['summary', 'description', 'project', 'creator', 'created'];

export function jira({ credential: c, tool, get, allows }: Reader): Source {
  const bearer = c.via === 'oauth';
  const headers = { Accept: 'application/json', Authorization: bearer ? 'Bearer ' + c.token
    : 'Basic ' + Buffer.from(c.settings.email + ':' + c.token).toString('base64') };
  async function sites(): Promise<Site[]> {
    if (!bearer && !tool) {
      const host = origin('https://' + c.settings.site);
      return [{ host, base: host }];
    }
    const raw = tool ? await tool('getAccessibleAtlassianResources', {}) : await get('https://api.atlassian.com/oauth/token/accessible-resources', headers);
    const found = new Map<string, Site>();
    for (const site of rows(rec(raw).resources ?? rec(raw).values ?? raw)) {
      const url = itemLink(site.url, SIGN_IN_SERVICES.jira);
      const cloudId = str(site.id);
      if (url && cloudId && /^[\w-]+$/.test(cloudId)) found.set(cloudId,
        { host: new URL(url).origin, cloudId, base: 'https://api.atlassian.com/ex/jira/' + cloudId });
    }
    if (!found.size) throw new Error('No Jira site');
    return [...found.values()];
  }
  const viewer = async (site: Site) => tool ? c.account : id(rec(await get(site.base + '/rest/api/3/myself', headers)).accountId);
  const issues = (site: Site, jql: string, opening = false) => pages(async (cursor) => {
    const wanted = opening && tool ? [...fields, 'comment'] : fields;
    const token: Record<string, string> = cursor ? { nextPageToken: cursor } : {};
    const single = opening && !cursor;
    let raw: Row;
    try {
      raw = rec(tool ? await tool('searchJiraIssuesUsingJql', { cloudId: site.cloudId, jql, fields: wanted, maxResults: 100, ...token }, single)
        : await get(site.base + '/rest/api/3/search/jql?' + new URLSearchParams({ jql, fields: wanted.join(','), maxResults: '100', ...token }), headers, undefined, single));
    } catch (error) {
      if (error instanceof Missing) return { rows: [], next: null };
      throw error;
    }
    if (raw.isLast === false && !str(raw.nextPageToken)) throw new Error('Missing Jira page');
    return { rows: rows(rec(raw.issues).nodes ?? raw.issues), next: str(raw.nextPageToken) };
  });
  function entry(site: Site, raw: Row, me: string | null): Entry | null {
    const name = str(raw.key);
    if (!name || !ticket.test(name) || !str(rec(raw.fields).summary)) return null;
    const key = new URL(site.host).host + '/' + name;
    const data = rec(raw.fields);
    const body = [str(data.summary), text(data.description)].filter(Boolean).join('\n');
    return { key, title: [name, str(data.summary)].join(' '), task: name, project: str(rec(data.project).name), messages: [
      message('jira:' + key, name, site.host + '/browse/' + name, me, data.creator, body, data.created, false, data),
    ] };
  }
  return {
    named(words) {
      const names = new Set(tickets(words));
      for (const [, host, key] of words.matchAll(/https:\/\/([\w.-]+)\/browse\/([\w]+-\d+)/gi)) {
        names.delete(key);
        names.add(host.toLowerCase() + '/' + key.toUpperCase());
      }
      return [...names];
    },
    async *search(words) {
      const terms = words.match(/[\p{L}\p{N}_]+/gu);
      if (!terms?.length) return;
      for (const site of await sites()) {
        const me = await viewer(site);
        for await (const row of issues(site, 'text ~ "' + terms.join(' ') + '"')) yield entry(site, row, me);
      }
    },
    async open(key) {
      const name = key.split('/').at(-1)!;
      if (!ticket.test(name)) return null;
      for (const site of await sites()) {
        if (key !== name && key !== new URL(site.host).host + '/' + name) continue;
        for await (const raw of issues(site, 'key = "' + name + '"', true)) {
          const me = await viewer(site);
          const found = entry(site, raw, me);
          if (!found) throw new Error('Invalid Jira issue');
          if (name !== found.task || !allows(found)) continue;
          const first = found.messages[0];
          let start = 0;
          for (;;) {
            const page = rec(tool ? rec(raw.fields).comment : await get(site.base + '/rest/api/3/issue/' + name +
              '/comment?orderBy=created&maxResults=100&startAt=' + start, headers));
            const comments = rows(page.comments ?? (tool ? [] : undefined));
            for (const row of comments) {
              if (id(row.id)) found.messages.push(message(first.id + ':' + id(row.id), name, first.url, me, row.author, text(row.body), row.created, false, row));
            }
            start += comments.length;
            const missing = Number(page.total) - start;
            if (tool) {
              if (missing > 0 || !Array.isArray(page.comments)) {
                Object.assign(first, { incomplete: missing > 0 ? missing + ' comments are missing from Jira.' : 'Jira gave no comment list.' });
              }
              break;
            }
            if (missing <= 0) break;
            if (!comments.length || !Number.isFinite(missing)) throw new Error('Short Jira comment list');
          }
          return found;
        }
      }
      return null;
    },
  };
}
