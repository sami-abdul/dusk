import { THREAD_STATES } from '@dusk/shared';
import { commsFullName, spelledForNames, withoutNumbers } from '@dusk/shared/comms-people';
import { isHidden } from '../contexts/service.js';
import type { Store } from '../db.js';
import type { LiveThread } from '../t3-host/aggregator.js';
import type { CommsLinkedWork, OpenPullRequest, Workstream } from '../types.js';
import type { PersonDetails, StoredRow } from './people.js';

/** Of each kind of work, newest first. */
const LISTED = 5;
const KEPT_TEXTS = 50_000;

/** The live threads of the machines Dusk is paired with, this device among them, held in memory. */
export type LiveThreads = (passes: (thread: { key: string; title: string }) => boolean) => LiveThread[];

/** How to recognise one person where somebody else wrote their name. */
export interface PersonNames {
  /** Their full names, as `commsFullName` spells them. */
  full: ReadonlySet<string>;
  /** Whether a title in the spelling of names holds theirs, and not a longer name of someone else. */
  isIn: (spelledTitle: string) => boolean;
}

/** A stored thread or issue, with the thread's ID or the full name of who does it, and its group. */
type Titled = [rowid: number, owner: string, spelledTitle: string, groupId: string | null];

const newestFirst = (a: CommsLinkedWork, b: CommsLinkedWork) => (Date.parse(b.at ?? '') || 0) - (Date.parse(a.at ?? '') || 0);

/** The newest of each link. */
function once(work: CommsLinkedWork[]): CommsLinkedWork[] {
  const seen = new Set<string>();
  return work.sort(newestFirst).filter(({ link, title }) => !seen.has(link ?? title) && seen.add(link ?? title)).slice(0, LISTED);
}

/** Keeps what was made of a text. The same titles and names come back on every read. */
function kept(make: (text: string) => string): (text: string) => string {
  const known = new Map<string, string>();
  return (text) => {
    let made = known.get(text);
    if (made === undefined) {
      if (known.size >= KEPT_TEXTS) known.clear();
      known.set(text, made = make(text));
    }
    return made;
  };
}

/** The threads, issues, pull requests and calls that clearly belong to a person. Another workspace's never do. */
export class LinkedWork {
  /** By workspace, until something is written. Reading 5,000 titles on every click takes longer than all the rest. */
  private readonly titles = new Map<string, { mark: string; threads: Titled[]; issues: Titled[] }>();
  private readonly spell = kept(spelledForNames);
  private readonly fullName = kept((name) => commsFullName(name) ?? '');

  constructor(private readonly store: Store, private readonly liveThreads: LiveThreads = () => []) {}

  private titlesOf(workspace: string): { threads: Titled[]; issues: Titled[] } {
    const mark = this.store.writeMark();
    const known = this.titles.get(workspace);
    if (known?.mark === mark) return known;
    const read = (sql: string, ownerOf: (owner: string) => string): Titled[] => {
      const statement = this.store.db.prepare(sql);
      statement.setReturnArrays(true);
      return (statement.all(workspace) as unknown as Titled[])
        .map(([rowid, owner, title, groupId]) => [rowid, ownerOf(owner), this.spell(title), groupId]);
    };
    const titles = {
      mark,
      threads: read('SELECT rowid, thread_id, title, group_id FROM workstreams WHERE workspace = ?', (threadId) => threadId),
      issues: read("SELECT rowid, COALESCE(assignee_name, ''), title, group_id FROM tracker_items WHERE workspace = ?", this.fullName),
    };
    this.titles.set(workspace, titles);
    return titles;
  }

  /**
   * "Dana" alone names nobody for certain. A longer name in a title, "Dana Reyes Lopez", is someone else
   * when it is one of the `known` names.
   */
  namesOf(own: readonly StoredRow[], known: ReadonlySet<string>): PersonNames {
    const named = own.filter(({ row }) => !row.group && row.fullName);
    const full = new Set(named.map(({ row }) => row.fullName!));
    // The number in the title of a call can be the meeting's own, as in "Dana Reyes #3".
    if (named.every(({ row }) => row.kind === 'call')) for (const name of [...full]) full.add(withoutNumbers(name));
    // A title can also hold the name as it is written there: "Building Site (North) (12): roof" and "Invoice Reyes, Dana".
    const mine = [...[...full].map((name) => ` ${name} `), ...named.map(({ row }) => this.spell(row.name))];
    const longer = [...known].filter((name) => !full.has(name)).map((name) => ` ${name} `).filter((name) => mine.some((part) => name.includes(part)));
    return { full, isIn: (title) => mine.some((name) => title.includes(name)) && !longer.some((name) => title.includes(name)) };
  }

  /** Whether a title names them. */
  isNamedIn(title: string, names: PersonNames): boolean {
    return names.full.size > 0 && names.isIn(this.spell(title));
  }

  /** The calls filed under their name, or with a title that names them. */
  callsOf({ person, own, calls, fullNames }: PersonDetails): StoredRow[] {
    const names = this.namesOf(person.kind === 'group' ? [] : own, fullNames);
    return [...own.filter(({ row }) => row.kind === 'call'), ...calls.filter(({ row }) => this.isNamedIn(row.name, names))];
  }

  /** What wrote them a draft, or names them in full. Never what stands in a hidden group. */
  of(workspace: string, own: readonly StoredRow[], names: PersonNames, hiddenGroups: ReadonlySet<string>): CommsLinkedWork[] {
    const { db } = this.store;
    const isShown = (groupId: string | null) => !isHidden({ groupId }, hiddenGroups);
    const titles = this.titlesOf(workspace);
    const wrote = new Set(own.flatMap(({ threadId }) => threadId ?? []));
    const live = this.liveThreads(({ key, title }) => wrote.has(key) || names.isIn(this.spell(title)));
    const here = new Map(live.filter((thread) => thread.isThisDevice).map((thread) => [thread.nativeThreadId, thread]));
    const pulls: CommsLinkedWork[] = [];
    const threads: CommsLinkedWork[] = [];
    for (const [rowid, threadId, spelledTitle, groupId] of titles.threads) {
      const isNamed = names.isIn(spelledTitle);
      if ((!isNamed && !wrote.has(threadId)) || !isShown(groupId)) continue;
      type Row = { title: string; status: Workstream['status']; thread_link: string; last_activity_at: string; open_prs_json: string; asks: number };
      const row = db.prepare(`SELECT title, status, thread_link, last_activity_at, open_prs_json, blocked_on_me_count AS asks
        FROM workstreams WHERE rowid = ?`).get(rowid) as Row;
      // Stored threads are read every so often. A connected T3 says at once how they are, as in the list of threads.
      const now = here.get(threadId);
      const current = now && !now.offline ? now : null;
      threads.push({
        kind: 'thread', title: row.title, state: THREAD_STATES[current && row.asks === 0 ? current.status : row.status] ?? '',
        link: row.thread_link, at: current?.lastActivityAt ?? row.last_activity_at, threadId,
      });
      // A thread that only wrote them a draft may work on anything. One named after them works for them.
      for (const pull of isNamed ? JSON.parse(row.open_prs_json) as OpenPullRequest[] : []) {
        pulls.push({
          kind: 'pull_request', title: pull.title || `${pull.repository} #${pull.number}`, state: pull.isDraft ? 'Draft' : 'Open',
          link: pull.url, at: pull.updatedAt ?? row.last_activity_at,
        });
      }
    }

    // The database holds this device's threads, when something reads its history. Every other one is live only.
    for (const thread of live) {
      if (thread.workspace !== workspace || !isShown(thread.groupId) || (thread.isThisDevice && titles.threads.some(([, threadId]) => threadId === thread.nativeThreadId))) continue;
      const state = thread.offline ? `${thread.offline} is offline` : THREAD_STATES[thread.status];
      threads.push({ kind: 'thread', title: thread.title, state, link: thread.threadLink, at: thread.lastActivityAt, threadId: thread.threadId });
    }

    const issues: CommsLinkedWork[] = [];
    for (const [rowid, assignee, spelledTitle, groupId] of titles.issues) {
      if ((!names.full.has(assignee) && !names.isIn(spelledTitle)) || !isShown(groupId)) continue;
      type Row = { issue_key: string; title: string; state_name: string; url: string | null; updated_at: string };
      const row = db.prepare('SELECT issue_key, title, state_name, url, updated_at FROM tracker_items WHERE rowid = ?').get(rowid) as Row;
      issues.push({ kind: 'issue', title: `${row.issue_key} ${row.title}`, state: row.state_name, link: row.url, at: row.updated_at });
    }

    type Card = { title: string; thread_link: string; sender: string | null; ask_created_at: string; group_id: string | null };
    const cards = db.prepare(`SELECT title, thread_link, sender, ask_created_at, group_id FROM cards
      WHERE status IN ('open', 'snoozed') AND kind = 'linked_item' AND workspace = ? AND thread_link LIKE 'http%'`).all(workspace) as unknown as Card[];
    for (const card of cards.filter((one) => isShown(one.group_id))) {
      // "Review requested: Add the landing page"
      const [, state = '', title = card.title] = /^([^:]{1,40}): (.+)$/.exec(card.title) ?? [];
      if (!names.full.has(this.fullName(card.sender ?? '')) && !this.isNamedIn(title, names)) continue;
      const kind = /\/(?:pull|merge_requests)\/\d+/.test(card.thread_link) ? 'pull_request' : 'issue';
      (kind === 'issue' ? issues : pulls).push({ kind, title, state, link: card.thread_link, at: card.ask_created_at });
    }
    return [...threads.sort(newestFirst).slice(0, LISTED), ...once(issues), ...once(pulls)];
  }
}
