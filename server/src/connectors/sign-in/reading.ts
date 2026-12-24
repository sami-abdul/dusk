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
  /** Issues that came without something Dusk needs, each by its ID, or by its key when that is what it lacks. They are still open. */
  odd: string[];
  /** One came with neither, or the list moved while it was read, so an issue that is missing may still be open. */
  incomplete: boolean;
  /** How many came that could not be read. */
  missing: number;
}

/**
 * Collects issues, the first copy winning, and what was wrong with the others. An issue goes by its
 * ID, or by its key when it came without one.
 */
export class IssueCollector {
  private readonly issues = new Map<string, SignedInIssue>();
  private readonly odd = new Set<string>();
  /** Rows with neither, in this list and in the list that had the most of them. The same one may be on both. */
  private unnamed = 0;
  private mostUnnamed = 0;
  incomplete = false;

  /** `issue` is null for one that came without something Dusk needs. */
  add(name: string | null, issue: SignedInIssue | null): void {
    if (!name) {
      this.unnamed++;
      this.incomplete = true;
    } else if (this.has(name)) return;
    else if (issue) this.issues.set(name, issue);
    else this.odd.add(name);
  }

  has(name: string | null): boolean {
    return name !== null && (this.issues.has(name) || this.odd.has(name));
  }

  /** One list was read to its end. Issues came and none could be read: that must never look like an empty list. */
  endList(): void {
    this.mostUnnamed = Math.max(this.mostUnnamed, this.unnamed);
    this.unnamed = 0;
    if (this.issues.size === 0 && this.missing > 0) throw new ServiceError('unexpected');
  }

  private get missing(): number {
    return this.odd.size + this.mostUnnamed;
  }

  done(): SignedInIssues {
    return { issues: [...this.issues.values()], odd: [...this.odd], incomplete: this.incomplete, missing: this.missing };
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
 * Whether more follows on a page, by the service's own word. When it says nothing about that, a full
 * page counts as one with more behind it: what is missing from a list that ends looks finished.
 */
export const goesOn = (said: unknown, rows: number, fullPage: number): boolean => (typeof said === 'boolean' ? said : rows >= fullPage);

export function names(value: unknown): string[] {
  return (Array.isArray(value) ? value : []).slice(0, 20)
    .map((item) => cleanText(asRecord(item)?.name ?? item, 80))
    .filter((name): name is string => name !== null);
}

export const isNoSuchTool = (error: unknown) => error instanceof ServiceError && error.problem === 'no_such_tool';
