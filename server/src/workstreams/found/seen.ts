import { listContexts } from '../../contexts/service.js';
import type { MachineWork } from '../../t3-host/work-list.js';
import type { TrackerPullRequest } from '../../types.js';
import type { BoardRow, WorkFacts } from './facts.js';
import { atOnce, each, inTurns, type Slices } from './slices.js';
import type { Away } from './source.js';
import type { FoundStore } from './store.js';

/*
 * What each machine and each tool last said, kept over a restart. A laptop that sleeps, or a tracker that is down while
 * Dusk starts, takes no work away: the rules go on with what was last known of it. So they always sort all of the work,
 * and nothing gets another name or another group because a half of it was missing.
 */

export interface Seen {
  machines: readonly MachineWork[];
  board: readonly BoardRow[];
  /** What GitHub calls the person. Without it, a repository of their own reads like one of a client. */
  logins: readonly string[];
  /** The account that each tool said it with. */
  accounts: ReadonlyMap<string, string>;
}

/** The pull requests that a row of the board carries. */
export const pullsOf = ({ unmatchedPrs, issues }: Pick<BoardRow, 'unmatchedPrs' | 'issues'>) => [...unmatchedPrs, ...issues.flatMap(({ pullRequests }) => pullRequests)];

/** The row with other pull requests, at each of its tasks and at none of them. */
const withPulls = (row: BoardRow, pulls: (known: TrackerPullRequest[], at: string) => TrackerPullRequest[]): BoardRow => ({
  ...row, unmatchedPrs: pulls(row.unmatchedPrs, row.id),
  issues: row.issues.map((issue) => ({ ...issue, pullRequests: pulls(issue.pullRequests, `${row.tracker}:${issue.id}`) })),
});

/** One row for each ID, with all that is in those rows. What comes first counts. */
const joined = (rows: readonly BoardRow[]): BoardRow[] => [...Map.groupBy(rows, ({ id }) => id).values()].map((same) => ({
  ...same[0], issues: same.flatMap(({ issues }) => issues),
  unmatchedPrs: same.flatMap(({ unmatchedPrs }) => unmatchedPrs).filter(({ url }, i, all) => all.findIndex((one) => one.url === url) === i),
}));

/**
 * Only GitHub knows the pull requests, and the rows of the trackers carry them. So each of them can be missing without the
 * other. A tracker can send a part of its list too. That counts, and the rest is as it was before.
 */
function boardWith({ workspaces, board }: Pick<WorkFacts, 'workspaces' | 'board'>, seen: readonly BoardRow[], away: ReadonlySet<string>): BoardRow[] {
  const contexts = listContexts(workspaces);
  // The settings file can be another one since.
  const before = seen.filter(({ workspaceId, contextId }) => contexts.some(({ id }) => id === contextId) && contexts.some(({ workspaceIds }) => workspaceIds.includes(workspaceId)));
  const came = new Set(board.flatMap(({ tracker, issues }) => issues.map(({ id }) => `${tracker}:${id}`)));
  const missing = before.filter(({ tracker }) => away.has(tracker))
    .map((row) => ({ ...row, issues: row.issues.filter(({ id }) => !came.has(`${row.tracker}:${id}`)) }));
  if (away.has('github')) {
    const last = new Map<string, TrackerPullRequest[]>();
    for (const row of before) withPulls(row, (known, at) => { last.set(at, known); return known; });
    return joined([...board.map((row) => withPulls(row, (known, at) => (known.length ? known : last.get(at) ?? []))), ...missing]);
  }
  const open = new Map(board.flatMap(pullsOf).map((one) => [one.url, one]));
  const held = new Set(missing.flatMap(pullsOf).map(({ url }) => url));
  return joined([
    ...board.map((row) => ({ ...row, unmatchedPrs: row.unmatchedPrs.filter(({ url }) => !held.has(url)) })),
    ...missing.map((row) => withPulls(row, (known) => known.flatMap(({ url }) => open.get(url) ?? []))),
  ]);
}

/** A machine that cannot be asked now. Nobody knows whether an agent is still at work there. */
export const unasked = (machine: MachineWork): MachineWork => ({ ...machine, threads: machine.threads.map((thread) => (thread.running ? { ...thread, running: false } : thread)) });

/** The facts, with what was last known of all that sent nothing since the start, or only a part. */
function withSeen(facts: WorkFacts, { machines, tools, accounts, isNameless }: Away, seen: Seen): WorkFacts {
  const before = new Map(seen.machines.map((one) => [one.environmentId, one]));
  // The rows of another account go as soon as the new one was asked. Until then nobody knows: the person may have signed in to the same one again.
  const same = new Set([...tools].filter((tool) => !accounts.has(tool) || accounts.get(tool) === seen.accounts.get(tool)));
  const logins = tools.has('github') || isNameless ? [...new Set([...facts.me.logins, ...seen.logins])] : facts.me.logins;
  const isUnsure = !logins.length && tools.has('github') && !accounts.has('github') && !seen.accounts.has('github');
  return {
    ...facts,
    me: { names: facts.me.names, logins, ...(isUnsure ? { isUnsure } : {}) },
    machines: facts.machines.map((one) => {
      const last = machines.has(one.environmentId) ? before.get(one.environmentId) : undefined;
      return last ? { ...unasked(last), label: one.label } : one;
    }),
    board: tools.size ? boardWith(facts, seen.board, same) : facts.board,
  };
}

const MACHINE = 'machine:';
/** A machine before its threads. A title that the settings file keeps out of Dusk is never stored. */
function* linesOf({ threads, ...machine }: MachineWork, leftOut: WorkFacts['leftOut']): Generator<unknown> {
  yield machine;
  for (const thread of threads) if (!leftOut(thread.title)) yield thread;
}

/** Each part by the name that it is stored under. */
const partsOf = ({ machines, board, logins, accounts }: Seen, leftOut: WorkFacts['leftOut']): (readonly [source: string, list: Iterable<unknown>])[] => [
  ['board', board], ['logins', logins], ['accounts', accounts], ...machines.map((machine) => [`${MACHINE}${machine.environmentId}`, linesOf(machine, leftOut)] as const),
];

function read(stored: ReadonlyMap<string, unknown[]>): Seen {
  const machines = [...stored].filter(([source]) => source.startsWith(MACHINE)).map(([, list]) => {
    const [machine, ...threads] = list as [Omit<MachineWork, 'threads'>, ...MachineWork['threads']];
    return { ...machine, threads };
  });
  const [board, logins, accounts] = ['board', 'logins', 'accounts'].map((source) => stored.get(source) ?? []);
  return { machines, board: board as BoardRow[], logins: logins as string[], accounts: new Map(accounts as [string, string][]) };
}

/** A long list as text, a piece at a time: one machine can have thousands of threads. */
function* asText(all: Iterable<unknown>): Slices<string> {
  const lines: string[] = [];
  yield* each(all, (one) => { lines.push(JSON.stringify(one)); }, 100);
  return `[${lines.join(',')}]`;
}

/** Remembers what the last look knew, and stores it now and then. */
export class Memory {
  private seen?: Seen;
  private leftOut: WorkFacts['leftOut'] = () => false;
  private sources = '';
  private storedAt = 0;

  constructor(private readonly saved: FoundStore, private readonly everyMs: number) {}

  /** The facts of a look, with all that is missing in them. They are remembered for the next one. */
  complete(facts: WorkFacts, away: Away): WorkFacts {
    const isWhole = away.machines.size + away.tools.size === 0 && !away.isNameless;
    const before = isWhole ? null : this.seen ?? read(this.saved.seen());
    const all = before ? withSeen(facts, away, before) : facts;
    this.leftOut = facts.leftOut;
    this.seen = { machines: all.machines, board: all.board, logins: all.me.logins, accounts: new Map([...before?.accounts ?? [], ...away.accounts]) };
    return all;
  }

  /** Stores it when that is long ago, and at once when a machine, a tool or an account came or went, since nothing is kept of one that went. */
  async store(isOver: () => boolean): Promise<void> {
    if (!this.seen) return;
    const parts = partsOf(this.seen, this.leftOut);
    const sources = JSON.stringify([...parts.map(([source]) => source), ...new Set(this.seen.board.map(({ tracker }) => tracker)), ...this.seen.accounts]);
    if (sources === this.sources && Date.now() < this.storedAt + this.everyMs) return;
    [this.sources, this.storedAt] = [sources, Date.now()];
    for (const [source, list] of parts) {
      const text = await inTurns(asText(list));
      if (isOver()) return;
      this.saved.keepSeen(source, text);
    }
    this.saved.forgetSeen(parts.map(([source]) => source));
  }

  /** The same at once, before the store closes. */
  storeNow(): void {
    if (!this.seen) return;
    const parts = partsOf(this.seen, this.leftOut);
    for (const [source, list] of parts) this.saved.keepSeen(source, atOnce(asText(list)));
    this.saved.forgetSeen(parts.map(([source]) => source));
  }
}
