import { ServiceError } from '../../connectors/sign-in/http.js';
import { isNoSuchTool } from '../../connectors/sign-in/reading.js';
import { rec, str } from '../../linked-accounts/ask.js';
import { linearAuthorization } from '../../linked-accounts/readers.js';
import { connection, id, link, message, pages, rows, ticket, tickets, type Entry, type Reader, type Row, type Source } from './source.js';

const fields = 'id identifier title description createdAt url creator { id name } botActor { id } project { id name } team { id name key }';
const search = `query Search($term: String!, $after: String) {
  viewer { id }
  searchIssues(term: $term, first: 50, after: $after, includeArchived: true, includeComments: true) {
    nodes { ${fields} } pageInfo { hasNextPage endCursor }
  }
}`;
const open = `query Open($id: String!, $after: String) {
  viewer { id }
  issue(id: $id) { ${fields}
    comments(first: 100, after: $after) {
      nodes { id body createdAt user { id name } botActor { id } } pageInfo { hasNextPage endCursor }
    }
  }
}`;

export function linear({ credential: c, get, tool, allows }: Reader): Source {
  async function query(document: string, variables: Row) {
    const raw = rec(await get('https://api.linear.app/graphql', {
      'Content-Type': 'application/json', Authorization: linearAuthorization(c)!,
    }, JSON.stringify({ query: document, variables }), document === open && !variables.after));
    if (Array.isArray(raw.errors) && raw.errors.length) {
      const errors = raw.errors.map(rec);
      const codes = errors.map((error) => rec(error.extensions).code);
      if (codes.includes('RATELIMITED')) throw new ServiceError('busy');
      if (codes.includes('AUTHENTICATION_ERROR')) throw new ServiceError('signed_out');
      if (document === open && codes.every((code, i) => code === 'ENTITY_NOT_FOUND' ||
        (code === 'INPUT_ERROR' && str(errors[i].message)?.startsWith('Entity not found')))) return { issue: null };
      throw new Error('Invalid issue response');
    }
    return rec(raw.data);
  }
  function entry(row: Row, me: string | null): Entry | null {
    const key = str(row.identifier ?? row.id);
    if (!key || !ticket.test(key) || !str(row.title)) return null;
    const text = [row.title, str(row.description)].filter(Boolean).join('\n');
    const author = row.creator ?? { id: row.createdById, name: row.createdBy };
    const project = str(rec(row.project).name ?? row.project);
    const team = rec(row.team);
    return { key, task: key, project, groups: [
      { scope: 'linearTeams', entity: { id: id(team.id ?? row.teamId) ?? '', name: str(team.name ?? row.team) ?? '', key: str(team.key) ?? key.split('-')[0] } },
      { scope: 'linearProjects', entity: { id: id(rec(row.project).id ?? row.projectId) ?? '', name: project ?? '' } },
    ], messages: [
      message('linear:' + key, key, link(row.url, 'https://linear.app'), me, author, text, row.createdAt, !!row.botActor, row),
    ] };
  }

  // Newer Linear sessions have ListIssues instead of the older issue tools.
  async function* listed(words: string, exact = false) {
    if (!tool) return;
    try {
      if (exact) {
        const issue = await tool('get_issue', { id: words }, true);
        if (issue) yield rec(rec(issue).issue ?? issue);
      } else {
        yield* pages(async (cursor) => {
          const result = rec(await tool('list_issues', { query: words, includeArchived: true, limit: 100, ...(cursor && { cursor }) }));
          return connection({ ...result, nodes: result.issues });
        });
      }
    } catch (error) {
      if (!isNoSuchTool(error)) throw error;
      const select = { id: true, identifier: true, title: true, description: true, createdAt: true, url: true,
        creator: { select: { id: true, name: true } }, project: { select: { id: true, name: true } }, team: { select: { id: true, name: true, key: true } } };
      for (let skip = 0; ;) {
        const result = rec(await tool('ListIssues', { view: { type: 'All' }, select, archiveMode: 'all', limit: 50, skip,
          ...(exact ? { filter: { identifier: { $is: words } } } : { query: words }) }, exact && !skip));
        const list = rows(result.issues);
        yield* list;
        if (!list.length && rec(result.page).hasMore) throw new Error('Missing Linear results');
        if (!(rec(result.page).hasMore ?? list.length === 50)) return;
        skip += list.length;
      }
    }
  }
  return {
    named(words) {
      const named = new Set(tickets(words));
      for (const [, key] of words.matchAll(/https:\/\/linear\.app\/[\w-]+\/issue\/([\w]+-\d+)\b/gi)) named.add(key.toUpperCase());
      return [...named];
    },
    async *search(words) {
      if (tool) {
        for await (const row of listed(words)) yield entry(row, c.account);
      } else {
        let me: string | null = null;
        for await (const row of pages(async (after) => {
          const data = await query(search, { term: words, after });
          me = id(rec(data.viewer).id);
          return connection(data.searchIssues);
        })) yield entry(row, me);
      }
    },
    async open(key) {
      if (!ticket.test(key)) return null;
      let me = c.account;
      let issue: Row;
      if (tool) {
        const first = await listed(key, true).next();
        if (first.done) return null;
        issue = first.value;
      } else {
        const data = await query(open, { id: key, after: null });
        if (data.issue === null) return null;
        issue = rec(data.issue);
        me = id(rec(data.viewer).id);
      }
      const found = entry(issue, me);
      if (!found) throw new Error('Invalid Linear issue');
      if (found.key !== key || !allows(found)) return null;
      const first = found.messages[0];
      try {
        for await (const row of pages(async (cursor) => {
          if (!tool) return connection(cursor ? rec((await query(open, { id: key, after: cursor })).issue).comments : issue.comments);
          const raw = await tool('list_comments', { issueId: id(issue.uuid ?? issue.id), ...(cursor && { cursor }) });
          return connection({ ...rec(raw), nodes: rec(raw).comments ?? raw });
        })) {
          const author = row.user ?? row.author;
          if (id(row.id) && str(row.body)) found.messages.push(message(first.id + ':' + row.id, key, first.url, me, author, String(row.body), row.createdAt, !!row.botActor, row));
        }
      } catch (error) {
        if (!isNoSuchTool(error)) throw error;
        first.incomplete = 'Linear gave no comment list.';
      }
      return found;
    },
  };
}
