import type { TrackerGroup } from '../../collectors/tracker-ownership.js';
import { withoutSecrets } from '../../answers/question.js';
import { asksForAccess } from '../../asks/reading.js';
import { withoutLinksAndKeys } from '../../services/automation-llm.js';
import { rec, str } from '../../linked-accounts/ask.js';
import type { LinkedCredential } from '../../linked-accounts/types.js';
import type { LookMessage } from '../places.js';
import { cleanOf, searchWords } from '../words.js';

export type Row = Record<string, unknown>;
export type Service = 'github' | 'gitlab' | 'jira' | 'linear' | 'plane';
export type Entry = {
  key: string;
  repository?: string;
  title?: string;
  groups?: TrackerGroup[];
  project?: string | null;
  task?: string;
  messages: LookMessage[];
};

/** A refusal or absence of one entry. Other entries on this account can still be read. */
export class Missing extends Error {}

export interface Source {
  named(text: string, repository: string | null): string[];
  /** A null row leaves the rest of the page readable. */
  search(words: string): AsyncIterable<Entry | null>;
  open(key: string): Promise<Entry | null>;
}

export interface Reader {
  credential: LinkedCredential;
  facts: Record<string, string>;
  /** Only the initial request for one entry can treat an access failure as absence. */
  tool?(name: string, args: Row, single?: boolean): Promise<unknown>;
  get(url: string, headers: Record<string, string>, body?: string, single?: boolean): Promise<unknown>;
  allows(entry: Entry): boolean;
  incomplete(): void;
  viewer(load: () => Promise<string | null>): Promise<string | null>;
  projects(load: () => Promise<Map<string, string>>): Promise<Map<string, string>>;
}

export const id = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : str(value);
export function strongest(words: string) {
  const terms = searchWords(words);
  return terms.length ? terms.sort((a, b) => b.length - a.length) : words.match(/[\p{L}\p{N}]/u)?.slice(0, 1) ?? [];
}
export const ticket = /^[a-z][a-z0-9_]{0,60}-[1-9]\d{0,12}$/i;
export function tickets(words: string, pattern = /\b[A-Z][A-Z0-9_]{0,60}-[1-9]\d{0,12}\b/g) {
  words = words.replace(/https?:\/\/[^\s<>"]+/gi, ' ');
  return [...new Set([...words.matchAll(pattern)].map(([key]) => key))];
}

export function rows(value: unknown): Row[] {
  if (!Array.isArray(value)) throw new Error('Unreadable list');
  return value.map(rec);
}

/** A leading slash, a query, or another host in an entry can never change a request address. */
export function origin(value: string) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Unknown host');
  return url.origin;
}

export function link(value: unknown, host: string): string | null {
  try {
    const url = new URL(String(value));
    return url.origin === host && !url.username && !url.password && !url.search && !url.hash ? url.href : null;
  } catch { return null; }
}

const safe = (text: string) => withoutLinksAndKeys(withoutSecrets(text, false));

function writer(author: unknown) {
  const user = rec(author);
  return id(user.id ?? user.accountId ?? user.account_id ?? author)?.replace(/^gid:\/\/gitlab\/User\//, '');
}

export function message(key: string, title: string, url: string | null, me: string | null, author: unknown,
  text: string, at: unknown, program = false, row: Row = {}): LookMessage {
  const user = rec(author);
  const who = str(user.name) ?? str(user.displayName) ?? str(user.display_name) ?? str(user.login) ?? str(user.username);
  const uid = writer(author);
  const editor = row.updateAuthor ?? row.updated_by ?? row.updated_by_detail ?? row.updatedBy ?? row.last_edited_by ?? row.lastEditedBy ?? row.editor;
  if (editor != null && writer(editor) !== uid) me = null;
  const bot = program || user.bot || user.is_bot || user.isBot || user.accountType === 'app' || user.type === 'Bot' || who?.endsWith('[bot]');
  return { id: key, title, url, who: who ? safe(who) : null, by: !bot && uid && uid === me?.replace(/^gid:\/\/gitlab\/User\//, '') ? 'person' : 'other', at: str(at), text };
}

/** Redact before caching or extracting a snippet. Comments come in several lists, sometimes newest first. */
export function clean(entry: Entry): Entry {
  const [first, ...rest] = entry.messages;
  const ordered = [first, ...rest.sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''))];
  let privateReplies = 0;
  const messages: LookMessage[] = [];
  for (const row of ordered) {
    if (row.by === 'person' && row !== first && (privateReplies || first.incomplete)) {
      if (privateReplies) privateReplies--;
      continue;
    }
    if (asksForAccess(row.text)) privateReplies = 3;
    const text = safe(cleanOf(row.text, 'other'));
    if (text.trim()) messages.push({ ...row, text });
  }
  return { ...entry, messages };
}

/** Stop if a service hands back the same cursor twice. */
export async function* pages(load: (cursor: string | null) => Promise<{ rows: Row[]; next: string | null }>) {
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const page = await load(cursor);
    yield* page.rows;
    cursor = page.next;
    if (cursor && (seen.has(cursor) || !page.rows.length)) throw new Error('Invalid cursor');
    if (cursor) seen.add(cursor);
  } while (cursor);
}

export function connection(value: unknown) {
  const page = rec(value);
  const info = rec(page.pageInfo ?? page.page_info ?? page.metadata ?? page);
  const more = info.hasNextPage ?? info.has_next_page ?? info.next_page_results;
  const next = str(info.endCursor ?? info.end_cursor ?? info.next_cursor ?? info.cursor);
  if (more && !next) throw new Error('Missing cursor');
  return { rows: rows(page.nodes ?? page.results ?? value), next: more ? next : null };
}
