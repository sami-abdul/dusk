import { asRecord, ServiceError } from './http.js';
import { cleanText } from './text.js';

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

/** An open issue of a tracker. Workspaces and due rules are worked out later, on each sync. */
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
}

export interface SignedInIssues {
  issues: SignedInIssue[];
  /**
   * Issues that came without something Dusk needs, each by its ID, or by its key when that is what it
   * lacks, and whether the person's own list has it. They are still open.
   */
  odd: ReadonlyMap<string, { mine: boolean }>;
  /** One came with neither, or the list is not whole, so an issue that is missing may still be open. */
  incomplete: boolean;
  /** How many came that could not be read. */
  missing: number;
}

/**
 * Collects the issues of two lists, the person's own and everyone's, and what was wrong with some. An
 * issue goes by its ID, or by its key when it came without one. A whole copy makes up for an odd one.
 */
export class IssueCollector {
  private readonly issues = new Map<string, SignedInIssue>();
  /** The keys of all that came, so one that lacks its ID on one list is known on the other. */
  private readonly keys = new Set<string>();
  private readonly odd = new Map<string, { mine: boolean }>();
  /** Rows with neither, in this list and in the list that had the most of them. The same one may be on both. */
  private unnamed = 0;
  private mostUnnamed = 0;
  /** A list ended with issues on it and none that could be read. */
  private noneRead = false;
  incomplete = false;

  /** `issue` is null for one that came without something Dusk needs. `mine` says which list it is on. */
  add(id: string | null, key: string | null, issue: SignedInIssue | null, mine: boolean): void {
    const name = id ?? key;
    if (!name) {
      this.unnamed++;
      this.incomplete = true;
      return;
    }
    if (!issue) {
      if (!this.has(id) && !this.has(key)) this.odd.set(name, { mine });
    } else if (!this.issues.has(name)) {
      // The odd copy on the person's own list says that it is theirs, also when the whole one does not.
      const own = (this.odd.get(name) ?? this.odd.get(issue.key))?.mine;
      this.issues.set(name, own ? { ...issue, mine: true, assigned: true } : issue);
      this.odd.delete(name);
      this.odd.delete(issue.key);
    }
    if (key) this.keys.add(key);
  }

  has(name: string | null): boolean {
    return name !== null && (this.issues.has(name) || this.keys.has(name) || this.odd.has(name));
  }

  /** One list was read to its end. */
  endList(): void {
    this.mostUnnamed = Math.max(this.mostUnnamed, this.unnamed);
    this.unnamed = 0;
    if (this.issues.size === 0 && this.missing > 0) this.noneRead = true;
  }

  private get missing(): number {
    return this.odd.size + this.mostUnnamed;
  }

  /**
   * What both lists gave. Issues came and none could be read: that must never look like an empty list.
   * Everyone's list makes up for the person's own only when it has one of theirs whole.
   */
  done(): SignedInIssues {
    if (this.noneRead && ![...this.issues.values()].some((issue) => issue.mine)) throw new ServiceError('unexpected');
    return { issues: [...this.issues.values()], odd: this.odd, incomplete: this.incomplete, missing: this.missing };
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

export const isNoSuchTool = (error: unknown) => error instanceof ServiceError && error.problem === 'no_such_tool';
