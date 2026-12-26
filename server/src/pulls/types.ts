import type { WorkReview } from '../types.js';

/*
 * What is known of a pull request. T3 follows those of its threads, the board reads the open ones of the person's
 * repositories, and GitHub itself is asked for the rest. Each says how one stands, and `KnownPulls` makes one answer of it.
 *
 * Null always means that nobody said it. Somebody else wrote the names and the titles: here they are one line, cut at a
 * length, and an address is there only when it is http or https.
 */

/** Somebody as GitHub names them. */
export interface PullPerson {
  /** Without the `@`. Null for a team, and for one whom only the settings file names. */
  login: string | null;
  /** What they call themselves, or what the team is called. */
  name: string | null;
  /** `agent` is a program with an account of its own, such as a review bot. */
  kind: 'person' | 'team' | 'agent';
}

/** Somebody who was asked for a review and has not answered since. */
export interface PullAsked extends PullPerson {
  since: string | null;
}

/** What one reviewer said last. An approval or a wish for changes counts more than a comment that came after it. */
export interface PullReview extends PullPerson {
  said: 'approved' | 'changes' | 'commented';
  at: string | null;
  url: string | null;
}

/** How a pull request stands, as one source says it. */
export interface PullStanding {
  /** As its host writes it. */
  url: string;
  /** `northwind/shop` */
  repository: string;
  number: number;
  title: string | null;
  branch: string | null;
  state: 'open' | 'merged' | 'closed' | null;
  draft: boolean | null;
  author: PullPerson | null;
  /** `none`: it is known to have no tests. */
  checks: 'passing' | 'failing' | 'running' | 'none' | null;
  conflict: boolean | null;
  /** `none`: nobody gave an opinion, and the repository wants none. T3 also says so once whoever gave one commented after it. */
  decision: 'approved' | 'changes' | 'required' | 'none' | null;
  /** When anything last happened on it. The end of a test and a new conflict do not count. */
  movedAt: string | null;
  mergedAt: string | null;
  closedAt: string | null;
}

/** How it stood when a source last looked. */
export interface PullSight extends PullStanding {
  seenAt: string;
}

/** All that is known of a pull request. It is the same object as long as nothing of it changed. */
export interface KnownPull extends PullStanding {
  /** What `pullBuild` makes of its address. */
  id: string;
  /** The ID that it goes by since its repository got another name. GitHub still answers to the old one, and T3 can list both. */
  movedTo: string | null;
  /** Null as long as GitHub was not asked, or did not answer. */
  asked: PullAsked[] | null;
  /** The newest first, one for each reviewer, and never the author's own. */
  reviews: PullReview[] | null;
  /** How often an agent looked, when it wrote that into the pull request. */
  rounds: WorkReview['rounds'];
  openedAt: string | null;
  /** Since when it can be reviewed: since it was opened, or since it is no draft any more. */
  readyAt: string | null;
}

/** Who answers for pull requests. The server has `KnownPulls`, and a test can hand in its own. */
export interface PullSource {
  /** For a thread that left T3, only use evidence still held by a connected source. */
  last?(id: string): KnownPull | null;
  /**
   * What is known of these now, by their IDs. One that nobody spoke of is not in the answer. It never waits: GitHub is asked
   * meanwhile about open ones that it has not told of since they last moved, and `KnownPulls.onNews` says when that is there.
   * `inFull` is for those that somebody looks at: GitHub is then asked about landed and closed ones too, each of them once.
   */
  known(ids: Iterable<string>, how?: { inFull?: boolean }): ReadonlyMap<string, KnownPull>;
}
