import { asRecord, ServiceError } from './http.js';
import { cleanId, cleanText } from './text.js';

/** Asks one of a service's reading tools, with the session of one signed-in person. */
export type AskTool = (tool: string, args: Record<string, unknown>) => Promise<unknown>;

/** Who signed in, as the service says. */
export interface SignedInPerson {
  id: string;
  name: string;
  /** Where they work: a workspace or a site. Shown beside the name. */
  place: string | null;
  /** What later reads need to know about the account. Never secret. */
  facts: Record<string, string>;
}

/** A team or project an issue belongs to. */
export interface IssueGroup {
  id: string;
  name: string;
  key?: string;
  identifier?: string;
}

/** An issue of a tracker. Workspaces and due rules are worked out later, on each sync. */
export interface SignedInIssue {
  id: string;
  key: string;
  title: string;
  url: string | null;
  stateName: string;
  stateType: string;
  stateColor: string | null;
  priority: 'urgent' | 'high' | 'medium' | 'low' | 'none';
  mine: boolean;
  assigned: boolean;
  assigneeName: string | null;
  due: string | null;
  updatedAt: string;
  labels: string[];
  team: IssueGroup | null;
  project: IssueGroup | null;
  /** The ID of the issue that this one is a step of. */
  parent: string | null;
  /** Linear's milestone or Plane's module. Left out when the list does not say it. */
  milestone?: NamedPart | null;
  createdAt: string | null;
  startedAt: string | null;
  /** Null for one that was cancelled. */
  doneAt: string | null;
}

export interface NamedPart { id: string; name: string }

/** Where a task is: in a project, or in a team and in no project. */
export type TaskPlace = { project: string } | { team: string };
export type SignedInTask = SignedInIssue & { archived: boolean };

/** What changed in the whole account since a moment. */
export interface MovedTasks {
  tasks: SignedInTask[];
  /** The IDs of deleted ones, as far as the service names them. */
  gone: string[];
  /** The places of those that came without something Dusk needs. Null for one that does not even say its place. */
  odd: (TaskPlace | null)[];
  /** The newest change of all, by the service's own clock. */
  newest: string | null;
  /** How many tasks each project has, by its ID, without the archived ones. One that has none is not in it. Only where the service counts them. */
  counts?: ReadonlyMap<string, number>;
}

/** Reads the tasks of a project however they ended, so that somebody can count them. */
export interface TaskLists {
  /** All of them. Null when they are too many, or when one came without something Dusk needs. */
  all(place: TaskPlace): Promise<SignedInTask[] | null>;
  /** Without a moment it only says what is newest. Null when more changed than Dusk reads. */
  moved(since: string | null): Promise<MovedTasks | null>;
}

/** The most tasks of one place that are read, and the most that may have changed. */
export const MOST_TASKS = 5_000;
export const MOST_MOVED = 1_000;

/** An issue that came without something Dusk needs. It is still open. */
export interface OddIssue {
  /** Whether the person's own list has it. */
  mine: boolean;
}

export interface SignedInIssues {
  issues: SignedInIssue[];
  /** The odd ones, each by all the names it came with: its ID, its key or both. */
  odd: ReadonlyMap<string, OddIssue>;
  /** How many came with neither, so which stored ones they are cannot be told. */
  unnamed: number;
  /** The person's own list did not come whole, so one that is missing may still be open. */
  cutShort: boolean;
  /** How many came that could not be read. */
  missing: number;
}

/**
 * Collects the issues of two lists, the person's own and everyone's, and what was wrong with some. Two
 * copies are one issue when they share an ID or a key, and a whole copy makes up for an odd one.
 */
export class IssueCollector {
  /** The whole ones, by their ID. */
  private readonly issues = new Map<string, SignedInIssue>();
  /** The keys of those, for a copy that came without its ID. */
  private readonly keys = new Set<string>();
  private readonly odd = new Map<string, OddIssue>();
  /** Rows with neither, in this list and in the list that had the most of them. The same one may be on both. */
  private unnamed = 0;
  private mostUnnamed = 0;
  /** A list ended with issues on it and none that could be read. */
  private noneRead = false;
  cutShort = false;

  /** `issue` is null for one that came without something Dusk needs. `mine` says which list it is on. */
  add(id: string | null, key: string | null, issue: SignedInIssue | null, mine: boolean): void {
    const names = [id, key].flatMap((name) => name ?? []);
    if (names.length === 0) {
      this.unnamed++;
      return;
    }
    const before = names.flatMap((name) => this.odd.get(name) ?? []);
    if (issue) {
      // The odd copy on the person's own list says that it is theirs, also when the whole one does not.
      const own = before.some((odd) => odd.mine);
      if (!this.issues.has(issue.id)) this.issues.set(issue.id, own ? { ...issue, mine: true, assigned: true } : issue);
      this.keys.add(issue.key);
      for (const name of names) this.odd.delete(name);
    } else if (!names.some((name) => this.isWhole(name))) {
      // What one copy lacks another may have, so the issue goes by the names of both.
      const odd = before[0] ?? { mine };
      for (const name of names) this.odd.set(name, odd);
    }
  }

  private isWhole(name: string): boolean {
    return this.issues.has(name) || this.keys.has(name);
  }

  /** Whether one with this ID or this key came before. */
  has(id: string | null, key: string | null): boolean {
    return [id, key].some((name) => name !== null && (this.isWhole(name) || this.odd.has(name)));
  }

  /** One list was read to its end. */
  endList(): void {
    this.mostUnnamed = Math.max(this.mostUnnamed, this.unnamed);
    this.unnamed = 0;
    if (this.issues.size === 0 && this.missing > 0) this.noneRead = true;
  }

  private get missing(): number {
    return new Set(this.odd.values()).size + this.mostUnnamed;
  }

  /**
   * What both lists gave. Issues came and none could be read: that must never look like an empty list.
   * Everyone's list makes up for the person's own only when it has one of theirs whole.
   */
  done(): SignedInIssues {
    if (this.noneRead && ![...this.issues.values()].some((issue) => issue.mine)) throw new ServiceError('unexpected');
    return { issues: [...this.issues.values()], odd: this.odd, unnamed: this.mostUnnamed, cutShort: this.cutShort, missing: this.missing };
  }
}

/** A record the service must have sent, or a failed read. */
export function needRecord(value: unknown): Record<string, unknown> {
  const record = asRecord(value);
  if (!record) throw new ServiceError('unexpected');
  return record;
}

/** A list the service must have sent. Anything else is a failed read, never an empty one. */
export function needList(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new ServiceError('unexpected');
  return value;
}

/**
 * Whether more follows on a page, by the service's own word. When it says nothing about that, a page
 * that is full or names a next one counts as one with more behind it, because what is missing from a
 * list that ended looks finished.
 */
export const goesOn = (said: unknown, rows: number, fullPage: number, next: string | null): boolean =>
  typeof said === 'boolean' ? said : rows >= fullPage || (rows > 0 && next !== null);

export function names(value: unknown): string[] {
  return (Array.isArray(value) ? value : []).slice(0, 20)
    .map((item) => cleanText(asRecord(item)?.name ?? item, 80))
    .filter((name): name is string => name !== null);
}

/** A milestone or a module, when it came with its ID and its name. */
export function namedPart(raw: unknown): NamedPart | null {
  const record = asRecord(raw);
  const [id, name] = [cleanId(record?.id), cleanText(record?.name, 200)];
  return id && name ? { id, name } : null;
}

export const isNoSuchTool = (error: unknown) => error instanceof ServiceError && error.problem === 'no_such_tool';

/** A list changed while its pages were read, so one of it may have slipped between two of them. */
class ListMoved extends Error {}

/** Reads a list page by page. When it changed meanwhile, it is read once more from the start. */
export async function steadily<T>(read: (moved: () => never) => Promise<T>): Promise<T> {
  for (let turn = 1; ; turn++) {
    try {
      return await read(() => { throw new ListMoved(); });
    } catch (error) {
      if (!(error instanceof ListMoved)) throw error;
      if (turn > 1) throw new ServiceError('unexpected');
    }
  }
}

/** Whether the service said no to one thing it was asked for. It may well answer the next one. */
export const isRefusal = (error: unknown) => error instanceof ServiceError && ['tool_failed', 'forbidden', 'unexpected'].includes(error.problem);

/** What the service says to something that Dusk can do without, or null when it says no. */
export const unlessRefused = <T>(read: Promise<T>): Promise<T | null> => read.catch((error: unknown) => {
  if (isRefusal(error)) return null;
  throw error;
});
