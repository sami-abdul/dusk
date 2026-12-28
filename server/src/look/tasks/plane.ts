import { stripHtmlToText } from '../../collectors/comms.js';
import { rec, str } from '../../linked-accounts/ask.js';
import { connection, id, message, origin, pages, rows, ticket, tickets, type Entry, type Reader, type Row, type Source } from './source.js';

const part = /^[\w-]{1,100}$/;
const plain = (value: unknown) => stripHtmlToText(str(value) ?? '', false);
export function plane({ credential: c, facts, get, tool, allows }: Reader): Source {
  const host = origin(c.settings.baseUrl || 'https://api.plane.so');
  const app = host.replace('//api.plane.so', '//app.plane.so');
  const workspace = facts.workspace || c.settings.workspace;
  const headers: Record<string, string> = c.via === 'oauth' ? { Authorization: 'Bearer ' + c.token } : { 'X-API-Key': c.token! };
  const api = (path: string) => {
    if (!part.test(workspace ?? '')) throw new Error('Missing workspace');
    return get(host + '/api/v1/workspaces/' + workspace + '/' + path, headers);
  };
  const viewer = async () => tool ? c.account : id(rec(await get(host + '/api/v1/users/me/', headers)).id);
  function entry(row: Row, me: string | null, requested?: string): Entry {
    const project = rec(row.project);
    const prefix = str(project.identifier ?? row.project__identifier);
    const key = prefix && row.sequence_id ? prefix + '-' + row.sequence_id : requested;
    if (!key || !ticket.test(key) || !str(row.name)) throw new Error('Invalid Plane task');
    const pid = id(project.id ?? row.project_id ?? row.project);
    const url = pid && part.test(pid) && part.test(id(row.id) ?? '') ? app + '/' + workspace + '/projects/' + pid + '/issues/' + row.id : null;
    const body = [row.name, plain(row.description_html ?? row.description)].filter(Boolean).join('\n');
    return { key, task: key, project: str(project.name ?? row.project__name), messages: [
      message('plane:' + key, key, url, me, row.created_by_detail ?? row.created_by, body, row.created_at, !!row.external_source),
    ] };
  }
  const find = async (words: string) => {
    const raw = tool ? await tool('workitem', { action: 'search', query: words })
      : await api('work-items/search/?' + new URLSearchParams({ search: words, workspace_search: 'true', limit: '100' }));
    return rows(rec(raw).issues ?? rec(raw).results ?? raw).filter((row) => !row.workspace__slug || row.workspace__slug === workspace);
  };
  return {
    named(words) {
      const found = new Set(tickets(words));
      for (const [, base, slug, project, task] of words.matchAll(/(https:\/\/[\w.:-]+)\/([\w-]+)\/projects\/([\w-]+)\/(?:issues|work-items)\/([\w-]+)/g)) {
        if (base === app && slug === workspace) found.add(project + '/' + task);
      }
      return [...found];
    },
    async *search(words) {
      const me = await viewer();
      for (const row of await find(words)) yield entry(row, me);
    },
    async open(key) {
      const ref = /^([\w-]{1,100})\/([\w-]{1,100})$/.exec(key);
      if (!ref && !ticket.test(key)) return null;
      const raw = tool ? await tool('workitem', ref ? { action: 'retrieve', project_id: ref[1], workitem_id: ref[2], expand: 'project' }
        : { action: 'retrieve_by_identifier', workitem_identifier: key, expand: 'project' })
        : await api((ref ? 'projects/' + ref[1] + '/work-items/' + ref[2] : 'work-items/' + key) + '/?expand=project');
      if (!raw) return null;
      const row = rec(raw);
      const me = await viewer();
      if (!row.project && !row.project_id && !ref) {
        const match = (await find(key)).find((one) => one.id === row.id);
        if (match) Object.assign(row, { project_id: match.project_id, project__identifier: match.project__identifier });
      }
      const found = entry(row, me, ref ? undefined : key);
      if ((!ref && found.key !== key) || !allows(found)) return null;
      const first = found.messages[0];
      const project = id(rec(row.project).id ?? row.project_id ?? row.project ?? ref?.[1]);
      const task = id(row.id);
      if (!project || !task || !part.test(project) || !part.test(task) || (ref && (task !== ref[2] || project !== ref[1]))) {
        first.incomplete = 'Plane gave no address for comments.';
        return found;
      }
      for await (const comment of pages(async (cursor) => connection(tool
        ? await tool('workitem_comment', { action: 'list', project_id: project, workitem_id: task, per_page: 100, ...(cursor && { cursor }) })
        : await api('projects/' + project + '/work-items/' + task + '/comments/?per_page=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''))))) {
        const body = plain(comment.comment_html ?? comment.comment_stripped ?? comment.comment);
        if (body && id(comment.id)) found.messages.push(message(first.id + ':' + comment.id, found.key, first.url, me,
          comment.actor_detail ?? comment.actor ?? comment.created_by, body, comment.created_at, !!comment.external_source));
      }
      return found;
    },
  };
}
