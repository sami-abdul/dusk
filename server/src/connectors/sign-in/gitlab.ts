import { needList, needRecord, type AskTool, type SignedInPerson } from './reading.js';
import { asRecord, ServiceError } from './http.js';
import { itemLink, type SignInService } from './services.js';
import { cleanId, cleanMoment, cleanText } from './text.js';

/** GitLab.com, read with a sign-in: the person's to-do list, which is what waits on them there. */

const PAGE = 100;
/** As with a key. A longer list is read in part, and then closes no card. */
const MOST_PAGES = 3;

export interface SignedInTodo {
  id: string;
  action: string;
  title: string;
  where: string | null;
  url: string | null;
  from: string | null;
  updatedAt: string | null;
}

export interface GitlabRead {
  todos: SignedInTodo[];
  /** The list went on, or an item came without its number, so what is missing may still wait. */
  truncated: boolean;
}

export async function gitlabPerson(ask: AskTool): Promise<SignedInPerson> {
  const user = needRecord(await ask('get_user', { me: true }));
  const username = cleanText(user.username, 80);
  const id = cleanId(user.id) ?? username;
  if (!id) throw new ServiceError('unexpected');
  return { id, name: cleanText(user.name, 80) ?? username ?? 'You', place: null, facts: {} };
}

export async function gitlabTodos(ask: AskTool, service: SignInService): Promise<GitlabRead> {
  const todos = new Map<string, SignedInTodo>();
  let odd = false;
  let after: string | null = null;
  for (let page = 1; ; page++) {
    const answer: Record<string, unknown> = needRecord(await ask('list_todos', { state: 'pending', first: PAGE, ...(after ? { after } : {}) }));
    for (const raw of needList(answer.nodes)) {
      const row = asRecord(raw);
      // The number at the end, also when the ID is written as an address inside GitLab.
      const id = /(\d+)$/.exec(String(row?.id ?? ''))?.[1];
      if (!row || !id) {
        // It still waits, so this read cannot say what is missing.
        odd = true;
        continue;
      }
      const author = asRecord(row.author);
      todos.set(id, {
        id,
        title: cleanText(asRecord(row.targetEntity)?.name) ?? cleanText(row.body) ?? 'To do',
        action: cleanText(row.action, 40)?.toLowerCase() ?? 'marked',
        where: cleanText(asRecord(row.project)?.fullPath, 200) ?? cleanText(asRecord(row.group)?.fullPath, 200),
        url: itemLink(row.targetUrl, service),
        from: cleanText(author?.name, 80) ?? cleanText(author?.username, 80),
        updatedAt: cleanMoment(row.createdAt),
      });
    }
    const info = asRecord(answer.pageInfo);
    if (info?.hasNextPage !== true) return { todos: [...todos.values()], truncated: odd };
    const next: string | null = typeof info.endCursor === 'string' ? info.endCursor : null;
    if (page >= MOST_PAGES || !next || next === after) return { todos: [...todos.values()], truncated: true };
    after = next;
  }
}
