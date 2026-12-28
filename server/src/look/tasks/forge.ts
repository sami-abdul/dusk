import { rec, str } from '../../linked-accounts/ask.js';
import { githubHeaders } from '../../linked-accounts/readers.js';
import { connection, id, link, message, origin, pages, rows, strongest, type Entry, type Reader, type Row, type Source } from './source.js';

const validRepo = (name: string, lab: boolean) => name.length <= 500 && (lab || name.split('/').length === 2)
  && name.includes('/') && name.split('/').every((part) => /^[a-z0-9_-][\w.-]*$/i.test(part));

/** Keep the project and the kind in the key. GitLab can have both #15 and !15. */
export function forge({ credential: c, get, tool, allows, incomplete }: Reader): Source {
  const lab = c.connectorId === 'gitlab';
  const host = lab ? origin(c.settings.baseUrl ?? 'https://gitlab.com') : 'https://github.com';
  const domain = new URL(host).host;
  const api = (path: string, single = false) => lab ? get(host + '/api/v4/' + path, c.via === 'oauth'
    ? { Authorization: 'Bearer ' + c.token } : { 'PRIVATE-TOKEN': c.token! }, undefined, single)
    : get('https://api.github.com/' + path, githubHeaders(c), undefined, single);
  let mine: Promise<string | null> | undefined;
  const viewer = () => mine ??= tool ? Promise.resolve(c.account) : api('user').then((row) => id(rec(row).id));
  function keyOf(url: string) {
    const parsed = url.startsWith(host + '/') && (lab
      ? /^(.+?)\/-\/(issues|work_items|merge_requests)\/(\d+)\/?$/
      : /^(.+?)\/(issues|pull)\/(\d+)\/?$/).exec(url.slice(host.length + 1));
    if (!parsed || !validRepo(parsed[1], lab)) return null;
    return parsed[1] + (parsed[2] === 'merge_requests' ? '!' : '#') + parsed[3];
  }
  const named = (words: string, repository: string | null) => {
    const keys = new Set<string>();
    for (const [url] of words.matchAll(/https:\/\/[^\s<>"?#)]+/gi)) {
      const key = keyOf(url.replace(/[.,;:]$/, ''));
      if (key) keys.add(key);
    }
    for (const [, explicit, sign, n] of words.matchAll(/(?:^|[\s(])([\w.-]+(?:\/[\w.-]+)+)?([#!])([1-9]\d{0,10})\b/g)) {
      const repo = explicit ?? (repository?.startsWith(domain + '/') ? repository.slice(domain.length + 1) : null);
      if (repo && validRepo(repo, lab) && (lab || sign === '#')) keys.add(repo + sign + n);
    }
    return [...keys];
  };
  function entry(raw: Row, me: string | null, wanted?: string): Entry | null {
    const url = link(raw.web_url ?? raw.webUrl ?? raw.html_url, host);
    const key = url && keyOf(url);
    if (!key || (wanted && key.toLowerCase() !== wanted.toLowerCase())) return null;
    const title = str(raw.title);
    if (!title) return null;
    const text = [title, str(raw.body ?? raw.description)].filter(Boolean).join('\n');
    const first = message(c.connectorId + ':' + key, key, url, me, raw.user ?? raw.author, text, raw.created_at ?? raw.createdAt, !!raw.performed_via_github_app, raw);
    return { key, title, repository: domain + '/' + key.split(/[#!]/)[0].toLowerCase(), messages: [first] };
  }
  async function* byPage(path: string) {
    for (let page = 1; ; page++) {
      const body = await api(path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + page);
      const items = rows(rec(body).items ?? body);
      const count = Number(rec(body).total_count);
      const windowEnd = !lab && path.startsWith('search/') && page === 10;
      if (rec(body).incomplete_results || (windowEnd && items.length === 100) ||
        (items.length < 100 && (page - 1) * 100 + items.length < count)) incomplete();
      yield* items;
      if (items.length < 100 || page * 100 >= count || windowEnd) return;
    }
  }
  function byTool(name: string, args: Row, field: string) {
    return pages(async (after) => {
      const answer = await tool!(name, { ...args, first: 100, ...(after && { after }) });
      return connection(rec(answer)[field] ?? answer);
    });
  }
  async function* matches(words: string) {
    if (!lab) {
      // With query syntax, keep only the strongest literal. Never pass an operator through.
      const terms = strongest(words).slice(0, /["=\\]|(?:^|\s)-/.test(words) ? 1 : 5);
      const search = (take: string[]) => byPage('search/issues?q=' +
        encodeURIComponent(take.map((term) => '"' + term + '"').join(' ') + ' in:title,body,comments'));
      if (!terms.length) return;
      let found = false;
      for await (const row of search(terms)) {
        found = true;
        yield row;
      }
      if (!found && terms.length > 2) yield* search(terms.slice(0, 2));
    } else if (!tool) {
      for (const kind of ['issues', 'merge_requests']) yield* byPage(kind + '?scope=all&state=all&search=' + encodeURIComponent(words));
    } else {
      for await (const project of byTool('list_projects', { archived: 'include' }, 'projects')) {
        const repo = str(project.fullPath ?? project.path_with_namespace);
        if (!repo || !validRepo(repo, true)) { incomplete(); continue; }
        if (!allows({ key: '', repository: domain + '/' + repo.toLowerCase(), messages: [] })) continue;
        const args = { project_id: repo, search: words, state: 'all' };
        yield* byTool('list_work_items', args, 'workItems');
        yield* byTool('list_merge_requests', args, 'mergeRequests');
      }
    }
  }
  return {
    named,
    async *search(words) {
      const me = await viewer();
      for await (const item of matches(words)) yield entry(item, me);
    },
    async open(key) {
      const match = /^([^#!]+)([#!])([1-9]\d{0,10})$/.exec(key);
      if (!match || !validRepo(match[1], lab) || (!lab && match[2] === '!')) return null;
      const [, repo, sign, number] = match;
      if (!allows({ key, repository: domain + '/' + repo.toLowerCase(), messages: [] })) return null;
      const mr = sign === '!';
      const path = lab ? 'projects/' + encodeURIComponent(repo) + (mr ? '/merge_requests/' : '/issues/') + number : 'repos/' + repo + '/issues/' + number;
      const read = async (after?: string) => {
        if (!tool) return rec(await api(path, true));
        const raw = rec(await tool(mr ? 'get_merge_request' : 'get_work_item', {
          project_id: repo, [mr ? 'merge_request_iid' : 'work_item_iid']: Number(number), include: ['notes'], notes_first: 100,
          ...(after && { notes_after: after }),
        }, !after));
        return rec((mr ? raw.mergeRequest : raw.workItem) ?? raw);
      };
      const raw = await read();
      const me = await viewer();
      const found = entry(raw, me, key);
      if (!found || !allows(found)) return null;
      function append(row: Row, kind: string) {
        const body = str(row.body);
        if (!body || !id(row.id) || row.system) return;
        const first = found!.messages[0];
        found!.messages.push(message(first.id + ':' + kind + ':' + id(row.id), key, first.url, me, row.author ?? row.user,
          body, row.submitted_at ?? row.created_at ?? row.createdAt, !!row.performed_via_github_app, row));
      }
      if (tool) {
        for await (const note of pages(async (after) => connection((after ? await read(after) : raw).notes))) append(note, 'note');
      } else {
        for await (const row of byPage(path + (lab ? '/notes?sort=asc&order_by=created_at' : '/comments'))) append(row, 'note');
        if (!lab && raw.pull_request) {
          const pr = 'repos/' + repo + '/pulls/' + number;
          for (const kind of ['reviews', 'comments']) for await (const row of byPage(pr + '/' + kind)) append(row, kind);
        }
      }
      return found;
    },
  };
}
