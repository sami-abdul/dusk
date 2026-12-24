import { pullBuild } from '@dusk/shared/types';
import { z } from 'zod';
import type { ThreadOrigin } from '../config.js';
import type { PullSight } from '../pulls/types.js';
import { lineOf, momentOf, webUrl } from '../pulls/words.js';
import { modelWords } from './model-words.js';
import { threadId } from './types.js';

/*
 * What a machine's T3 says of the work on it: its projects with their repositories, and who started which
 * thread for what. The inbox needs none of it and leaves it out. The finding of workstreams sorts by it.
 * It holds names and numbers, never a message and never a folder.
 */

export interface WorkRepository {
  /** `github.com/northwind/shop`, in small letters. It names one repository on every machine. */
  key: string;
  /** `northwind/shop`, as its host writes it. */
  name: string;
  url: string | null;
}

export interface WorkProject {
  id: string;
  title: string;
  /** The person gave it that name. Otherwise it is the name of its folder. */
  named: boolean;
  repository: WorkRepository | null;
}

export interface WorkPull {
  repository: WorkRepository;
  number: number;
  url: string;
  title: string | null;
  branch: string | null;
  open: boolean;
  /** When anything last happened on it, as far as T3 saw. */
  movedAt: string | null;
  /**
   * Why it is on the thread, as T3 says it. `created`: the thread opened it. `agent`: an agent named it, which one that leads
   * or reviews does too. `manual`: the person put it there. `stack`: it belongs to the stack of another one, which says
   * nothing of who built it. Null when only the thread's branch names it, and from an older T3.
   */
  source: string | null;
  /** T3 found it by the branch of the thread. */
  ofBranch: boolean;
  /** The thread was started to review it. */
  underReview: boolean;
}

export interface WorkIssue {
  /** As its tracker shows it, such as `NW-131`. */
  key: string;
  title: string | null;
}

export interface WorkThread extends ThreadOrigin {
  projectId: string | null;
  /** The thread at the top of those that agents started from one another. Its own ID when it is that one. */
  rootThreadId: string | null;
  /** The thread that handed this one its task. It can be on another machine. */
  from: { environmentId: string; threadId: string } | null;
  /** Who made it: `web` and `mobile` are a person at T3, and the others are agents and schedules. */
  source: string | null;
  branch: string | null;
  /** What the thread runs on, as a person says it, such as "Opus 5.6". */
  model: string | null;
  pulls: WorkPull[];
  issues: WorkIssue[];
  /** The group the person put it in, in T3's own sidebar. */
  group: string | null;
  pinned: boolean;
  /** An agent works in it now, or is about to. */
  running: boolean;
  /** The person is done with it. */
  settled: boolean;
  createdAt: string | null;
  /** When an agent last worked in it. */
  ranAt: string | null;
  /** When the person last wrote in it themself. Null when only agents and schedules did. */
  saidAt: string | null;
  /** T3 says for sure that they did. An older T3 tells their messages from those of a schedule nowhere. */
  wrote: boolean;
}

export interface MachineWork {
  environmentId: string;
  /** The machine's name. A project can carry it by accident, and it is never the name of a piece of work. */
  label: string;
  projects: WorkProject[];
  threads: WorkThread[];
}

/** A field of T3's that may be missing, or that a newer T3 may say in another way. It is null then. */
const maybe = <T extends z.ZodTypeAny>(shape: T) => shape.nullish().catch(null).transform((value) => (value ?? null) as z.output<T> | null);
/** The entries of a list that can be read. */
const each = <T extends z.ZodTypeAny>(shape: T) => z.array(z.unknown()).nullish().catch(null)
  .transform((all) => (all ?? []).flatMap((one) => { const read = shape.safeParse(one); return read.success ? [read.data as z.output<T>] : []; }));
const text = z.string().min(1).max(2_000);

/** `github.com/northwind/shop` as a repository, or null when it is not a path on a host. */
export function repositoryAt(key: string, url: string | null = null): WorkRepository | null {
  const [host, ...path] = key.replace(/\.git$/i, '').split('/').filter(Boolean);
  return host && path.length > 1 ? { key: [host, ...path].join('/').toLowerCase(), name: path.join('/'), url } : null;
}

const identity = z.object({ canonicalKey: text, webUrl: maybe(text), displayName: maybe(text) });
const project = z.object({
  id: text, title: z.string().max(2_000), hasCustomTitle: maybe(z.boolean()), archivedAt: maybe(text), repositoryIdentity: maybe(identity),
});
const pull = z.object({
  host: maybe(text), repository: text, number: z.number().int().positive(), url: text, repositoryWebUrl: maybe(text),
  source: maybe(text), reviewTarget: maybe(z.boolean()), snapshot: z.unknown(),
});
type LinkedPull = z.output<typeof pull>;
const issue = z.object({ key: maybe(text), displayKey: maybe(text), title: maybe(text) });
const lineage = z.object({ parentThreadId: maybe(text), relationshipToParent: maybe(text), rootThreadId: maybe(text) });
const thread = z.object({
  id: threadId, title: z.string().max(2_000), projectId: maybe(text), createdBy: maybe(text), creationSource: maybe(text),
  parentThreadId: maybe(text), lineage: maybe(lineage), delegatedFrom: maybe(z.object({ environmentId: text, threadId: text })),
  modelSelection: maybe(z.object({ model: text })),
  branch: maybe(text), linkedPullRequest: maybe(pull), branchPullRequest: maybe(pull), pullRequests: each(pull), issues: each(issue),
  group: maybe(z.object({ name: text })), pinnedAt: maybe(text), status: maybe(text), activeRunId: maybe(text),
  latestUserAuthoredMessageAt: maybe(text), latestUserMessageAt: maybe(text), latestRunRequestedAt: maybe(text), latestRunCompletedAt: maybe(text),
  settledAt: maybe(text), archivedAt: maybe(text), deletedAt: maybe(text), handoff: maybe(z.object({ state: maybe(text) })), createdAt: maybe(text),
});
const item = z.object({
  kind: z.string(), location: maybe(text), threadId: maybe(text), projectId: maybe(text), thread: z.unknown(), project: z.unknown(),
  snapshot: maybe(z.object({ projects: each(z.unknown()), threads: each(z.unknown()) })), resolvedRepositoryIdentityRoots: z.unknown(),
});

/** A project as T3 sends or stores it. Null for one that is put away or cannot be read. */
export function readWorkProject(raw: unknown): WorkProject | null {
  const read = project.safeParse(raw);
  if (!read.success || read.data.archivedAt) return null;
  const { id, title, hasCustomTitle, repositoryIdentity: at } = read.data;
  return { id, title: title.trim(), named: hasCustomTitle === true, repository: at && repositoryAt(at.canonicalKey, at.webUrl) };
}

const fieldsOf = (value: unknown) => (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
const textOf = (value: unknown) => (typeof value === 'string' && value.length > 0 && value.length <= 2_000 ? value : null);

/**
 * What T3 saw of a pull request, with null for what cannot be read. A long list has thousands of these with many fields each.
 * Read by hand they cost next to nothing.
 */
function snapshotOf(raw: unknown) {
  const { author, isDraft, checksState, reviewDecision, ...said } = fieldsOf(raw);
  const { login, name, isBot } = fieldsOf(author);
  const by = textOf(login);
  return {
    state: textOf(said.state), title: textOf(said.title), branch: textOf(said.headBranch), draft: typeof isDraft === 'boolean' ? isDraft : null,
    author: by === null ? null : { login: by, name: textOf(name), isBot: isBot === true }, mergeability: said.mergeability,
    // Null says that it has none, and an older T3 leaves them out.
    checksState, reviewDecision,
    updatedAt: textOf(said.updatedAt), mergedAt: textOf(said.mergedAt), closedAt: textOf(said.closedAt), syncedAt: textOf(said.syncedAt),
  };
}

const STATES = { open: 'open', merged: 'merged', closed: 'closed' } as const;
const CHECKS = { passing: 'passing', failing: 'failing', pending: 'running' } as const;
const DECISIONS = { approved: 'approved', 'changes-requested': 'changes', 'review-required': 'required' } as const;
/** T3's word in ours. Null for one that it did not send, or that only a newer T3 knows. */
const wordOf = <W extends string>(words: Readonly<Record<string, W>>, said: unknown): W | null => (typeof said === 'string' && Object.hasOwn(words, said) ? words[said] : null);

/** How T3 saw a pull request when it last looked. Null when it never did, and for an address that may not open from here. */
function sightOf({ url, repository, number }: LinkedPull, seen: ReturnType<typeof snapshotOf>): PullSight | null {
  const seenAt = momentOf(seen.syncedAt);
  if (!seenAt || !webUrl(url)) return null;
  const { author, checksState, reviewDecision, mergeability } = seen;
  return {
    url, repository, number, title: lineOf(seen.title), branch: seen.branch, state: wordOf(STATES, seen.state), draft: seen.draft,
    author: author && { login: author.login, name: lineOf(author.name), kind: author.isBot ? 'agent' : 'person' },
    checks: checksState === null ? 'none' : wordOf(CHECKS, checksState), decision: reviewDecision === null ? 'none' : wordOf(DECISIONS, reviewDecision),
    conflict: mergeability === 'conflicting' ? true : mergeability === 'mergeable' ? false : null,
    movedAt: momentOf(seen.updatedAt), mergedAt: momentOf(seen.mergedAt), closedAt: momentOf(seen.closedAt), seenAt,
  };
}

/** What T3 says of a thread, with how it saw the pull requests on it, by their IDs. */
function readThread(raw: unknown): { thread: WorkThread; sights: Map<string, PullSight> } | null {
  const read = thread.safeParse(raw);
  if (!read.success || read.data.archivedAt || read.data.deletedAt || read.data.handoff?.state === 'departed') return null;
  const { id, title, projectId, createdBy, parentThreadId, creationSource, branch, modelSelection, group, status, activeRunId, createdAt, ...more } = read.data;
  const pulls = new Map<string, WorkPull>();
  const sights = new Map<string, PullSight>();
  // One that the person took off the thread stays in T3's list with this mark, and its branch can still name it.
  const dismissed = new Set(more.pullRequests.filter(({ source }) => source === 'stack-dismissed').map(({ url }) => url));
  for (const one of [...more.pullRequests, more.linkedPullRequest, more.branchPullRequest]) {
    const repository = one && URL.canParse(one.url) ? repositoryAt(`${one.host ?? new URL(one.url).host}/${one.repository}`, one.repositoryWebUrl) : null;
    if (!one || !repository || dismissed.has(one.url) || pulls.has(one.url)) continue;
    const seen = snapshotOf(one.snapshot);
    pulls.set(one.url, {
      repository, number: one.number, url: one.url, title: seen.title, branch: seen.branch, open: seen.state === null || seen.state === 'open',
      movedAt: seen.updatedAt ?? seen.mergedAt ?? seen.closedAt,
      source: one.source, ofBranch: one.url === more.branchPullRequest?.url, underReview: one.reviewTarget === true,
    });
    const sight = sightOf(one, seen);
    if (sight) sights.set(pullBuild(one.url), sight);
  }
  return {
    sights,
    thread: {
      id, title: title.trim(), projectId, createdBy, parentThreadId, branch, createdAt, ranAt: more.latestRunCompletedAt ?? more.latestRunRequestedAt,
      lineage: more.lineage, rootThreadId: more.lineage?.rootThreadId ?? null, model: modelSelection && modelWords(modelSelection.model),
      delegatedFrom: more.delegatedFrom ?? undefined, from: more.delegatedFrom, source: creationSource, pulls: [...pulls.values()],
      issues: more.issues.flatMap(({ key, displayKey, title: name }) => (displayKey ?? key ? { key: (displayKey ?? key)!, title: name } : [])),
      group: group?.name.trim() || null, pinned: more.pinnedAt !== null, settled: more.settledAt !== null,
      running: activeRunId !== null || status === 'queued',
      // An older T3 names only the last message, which can be an agent's in a thread that the person did not start.
      saidAt: more.latestUserAuthoredMessageAt ?? (createdBy === 'user' ? more.latestUserMessageAt : null), wrote: more.latestUserAuthoredMessageAt !== null,
    },
  };
}

/** A thread as T3 sends or stores it. Null for one that is put away, that moved to another machine or that cannot be read. */
export const readWorkThread = (raw: unknown): WorkThread | null => readThread(raw)?.thread ?? null;

/** One machine's work, kept up to date by what its T3 sends to everybody who has the thread list open. */
export class WorkList {
  /** Another number as soon as the list says something else. T3 sends a thread again for many things that nobody here asks about. */
  revision = 0;
  /**
   * Called with how T3 saw the pull requests of a message, by their IDs. It is no part of `revision`: their tests begin and
   * end all day, and nothing is sorted by that.
   */
  onPulls?: (sights: ReadonlyMap<string, PullSight>) => void;
  private readonly projects = new Map<string, WorkProject>();
  private readonly threads = new Map<string, WorkThread>();
  /** On how many threads that the person is not done with each pull request is. */
  private readonly followed = new Map<string, number>();
  /** How T3 saw those of the message that is read. */
  private sights = new Map<string, PullSight>();

  /** Takes one message of that stream, the `first` of its connection or a later one. What cannot be read changes nothing. */
  take(raw: unknown, first = false): void {
    this.sights = new Map();
    this.read(raw, first);
    if (this.sights.size) this.onPulls?.(this.sights);
  }

  private read(raw: unknown, first: boolean): void {
    const read = item.safeParse(raw);
    if (!read.success) return;
    const { kind, snapshot, location } = read.data;
    if (kind === 'snapshot' && snapshot) {
      // T3 sends its whole list once for each connection. Later it says what it learned of repositories, and names no threads.
      // The whole list can come with those details too, but only as the first message.
      if (read.data.resolvedRepositoryIdentityRoots === undefined || (first && snapshot.threads.length > 0)) {
        this.projects.clear();
        this.threads.clear();
        this.followed.clear();
        this.revision++;
      }
      for (const one of snapshot.projects) this.keepProject(one);
      for (const one of snapshot.threads) this.keepThread(one);
    } else if (kind === 'project.updated') this.keepProject(read.data.project);
    else if (kind === 'thread.updated') this.keepThread(read.data.thread, location === 'archive');
    else if (kind === 'project.removed' && read.data.projectId) this.drop(this.projects, read.data.projectId);
    else if (kind === 'thread.removed' && read.data.threadId) this.dropThread(read.data.threadId);
  }

  /** Goes on from what an earlier connection to the same machine heard, until T3 sends its whole list again. */
  goOnFrom(earlier: WorkList): void {
    for (const [id, one] of earlier.projects) this.projects.set(id, one);
    for (const [id, one] of earlier.threads) this.threads.set(id, one);
    for (const [id, times] of earlier.followed) this.followed.set(id, times);
    this.revision = earlier.revision;
  }

  /** Whether T3 looks at this pull request again and again. It does so for a thread that the person is not done with. */
  follows(id: string): boolean {
    return this.followed.has(id);
  }

  thread(id: string): WorkThread | null {
    return this.threads.get(id) ?? null;
  }

  /** The repository that a project is in now. */
  repositoryNow(projectId: string): WorkRepository | null {
    return this.projects.get(projectId)?.repository ?? null;
  }

  /** What a thread is called now, and the project that it is in. */
  threadNow(id: string): { title: string; project: WorkProject | null } | null {
    const known = this.threads.get(id);
    return known ? { title: known.title, project: this.projects.get(known.projectId ?? '') ?? null } : null;
  }

  get all(): Pick<MachineWork, 'projects' | 'threads'> {
    return { projects: [...this.projects.values()], threads: [...this.threads.values()] };
  }

  private keepProject(raw: unknown) {
    this.keep(this.projects, raw, readWorkProject(raw));
  }

  private keepThread(raw: unknown, gone = false) {
    const read = gone ? null : readThread(raw);
    for (const [id, sight] of read?.sights ?? []) {
      // Each thread has a look of its own, and that of one the person is done with is an old one.
      const other = this.sights.get(id);
      if (!other || other.seenAt < sight.seenAt) this.sights.set(id, sight);
    }
    const id = read?.thread.id ?? idOf(raw);
    const before = id === null ? undefined : this.threads.get(id);
    this.keep(this.threads, raw, read && read.thread);
    const now = id === null ? undefined : this.threads.get(id);
    if (before !== now) this.follow(before, now);
  }

  private dropThread(id: string) {
    this.follow(this.threads.get(id));
    this.drop(this.threads, id);
  }

  /** Counts the pull requests of a thread anew after it changed. */
  private follow(before?: WorkThread, now?: WorkThread) {
    for (const [one, step] of [[now, 1], [before, -1]] as const) {
      for (const { url } of !one || one.settled ? [] : one.pulls) {
        const id = pullBuild(url);
        const times = (this.followed.get(id) ?? 0) + step;
        if (times > 0) this.followed.set(id, times);
        else this.followed.delete(id);
      }
    }
  }

  private keep<T extends { id: string }>(all: Map<string, T>, raw: unknown, read: T | null) {
    if (read) {
      const known = all.get(read.id);
      if (known && JSON.stringify(known) === JSON.stringify(read)) return;
      all.set(read.id, read);
      this.revision++;
      return;
    }
    const id = idOf(raw);
    if (id !== null) this.drop(all, id);
  }

  private drop(all: Map<string, unknown>, id: string) {
    if (all.delete(id)) this.revision++;
  }
}

/** The ID of something that T3 sent, also when nothing else of it can be read. */
function idOf(raw: unknown): string | null {
  const { id } = (raw ?? {}) as { id?: unknown };
  return typeof id === 'string' ? id : null;
}
