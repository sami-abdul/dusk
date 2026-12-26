import { pullBuild } from '@dusk/shared/types';
import { runGhApi } from '../adapters/gh-api.js';
import { USUAL_WAIT_MS } from '../connectors/sign-in/http.js';
import { LESS_OFTEN } from '../connectors/sign-in/words.js';
import { ask, ReadStopped } from '../linked-accounts/ask.js';
import type { GhApi, LinkedGitHub, LinkedHttpResponse } from '../linked-accounts/types.js';
import { isNamedRepository, reviewerByRule, type OpenPulls } from '../workstreams/github.js';
import type { TrackerConfig } from '../workstreams/sources.js';
import { boardSight } from './board.js';
import { addressOf, MOST_AT_ONCE, NoTeamNames, questionAbout, readAnswers, type PullAddress } from './github.js';
import { isOver, putTogether, type Told } from './known-pull.js';
import type { KeptPull, PullStore } from './store.js';
import type { KnownPull, PullSight, PullSource } from './types.js';

export interface KnownPullsDependencies {
  config: Pick<TrackerConfig, 'workspaces' | 'operatorNames' | 'prReviewerRules'>;
  store: Pick<PullStore, 'all' | 'keep'>;
  /** Whether the T3 of this machine looks at this pull request again and again. */
  follows: (environmentId: string, id: string) => boolean;
  /** The GitHub account of Connectors. Null when there is none, and undefined as long as nobody can tell. It may throw then too. */
  account: () => LinkedGitHub | null | undefined;
  /** The logins that GitHub knows the person by. */
  logins: () => readonly string[];
  /** Whether somebody has a page open. GitHub is asked only then. */
  listening: () => boolean;
  /** The GitHub CLI. */
  ghApi?: GhApi;
  now?: () => number;
  /** Reports that GitHub did not answer. No name is passed to it. */
  warn?: (details: { reason: string; pulls: number }) => void;
}

interface Entry {
  readonly id: string;
  /** Null for one that is not on GitHub. */
  readonly address: PullAddress | null;
  /** What the T3 of each machine saw, by the ID of the machine. */
  t3: Map<string, PullSight>;
  board: { by: string; sight: PullSight } | null;
  told: KeptPull['told'];
  /** The answer that is given out, and its text to compare the next one with. */
  known: KnownPull | null;
  text: string;
  /** Until when that answer holds. 0 as soon as something else was seen. */
  until: number;
  /** When only another look at GitHub can say more. */
  lookAt: number;
  /** Somebody asked for it, and `inFull` somebody looked at it. */
  wanted: boolean;
  inFull: boolean;
  /** When the board first left it out, though it would have it if it were open. */
  leftOutAt: string;
  /** When GitHub was asked last, and what had moved then. */
  askedAt: number;
  askedFor: string;
  notBefore: number;
  /** How often GitHub had trouble with it since it last answered, and how often it had not worked out yet whether there is a conflict. */
  failed: number;
  unsure: number;
  /** The login of the GitHub CLI may not see it. */
  isHiddenFromCli: boolean;
  /** Whether it has a row in the table, and whether that says what is known here. */
  hasRow: boolean;
  isKept: boolean;
  /** The settings file names its repository. Null until somebody looks. */
  isNamed: boolean | null;
}

/** Whom GitHub answers. */
interface Way {
  by: string;
  ask: (query: string) => Promise<LinkedHttpResponse | null>;
  /** The GitHub CLI may say what a team is called. */
  withTeams: boolean;
}
interface Pace { until: number; wait: number }

const CLI = 'cli';
const MINUTE_MS = 60_000;
/** How many go into the first question. It doubles after a fast answer up to `MOST_AT_ONCE`, and halves after a lost one. */
const FIRST_AT_ONCE = 20;
/** An answer faster than this lets the next question take twice as many. */
const FAST_MS = 8_000;
/** What comes within this time goes out as one piece of news. */
const NEWS_MS = 150;
/** And into one question. T3 tells one after the other of those that moved, and nobody sits and waits for these. */
const GATHER_MS = 300;
const GATHER_MOVED_MS = 3_000;
/** GitHub is asked about the same one no sooner than this. */
const AGAIN_MS = 20_000;
/** And about one that it does not show. */
const UNSEEN_MS = 60 * MINUTE_MS;
/** The board reads its list every two minutes. What stands on it is looked at. */
const LISTED_MS = 5 * MINUTE_MS;
const MOST_UNSURE = 3;
const FIRST_WAIT_MS = 15_000;
const MOST_WAIT_MS = 15 * MINUTE_MS;
/** T3 and the board ask with the same accounts, so this many questions are left to them. */
const LEFT_FOR_OTHERS = 500;

/** What tells one state of a pull request from the next, for the question that it is worth. */
const moveOf = ({ known }: Entry) => `${known?.state} ${known?.movedAt}`;
const nameOf = ({ generation }: LinkedGitHub) => `linked:${generation}`;

/**
 * What is known of each pull request: from the T3 of every machine, from the board's list of open ones and from GitHub
 * itself. GitHub is asked as seldom as it can be: once about what is over, and about an open one when somebody saw it
 * move. One that nobody else looks at is asked about again after a quarter of an hour. Up to 50 go into one question, and
 * nobody waits for the answer.
 */
export class KnownPulls implements PullSource {
  /** Called with the IDs of those that somebody asked for and that have another answer now. */
  onNews?: (ids: ReadonlySet<string>) => void;
  private readonly entries = new Map<string, Entry>();
  private readonly paces = new Map<string, Pace>();
  /** How many pull requests go into the next question. */
  private batchSize = FIRST_AT_ONCE;
  private news = new Set<string>();
  private telling?: NodeJS.Timeout;
  /** The clock of the next question, and when it rings. */
  private asking?: NodeJS.Timeout;
  private asksAt = Infinity;
  private isAsking = false;
  private isClosed = false;
  /** The GitHub CLI is not on this computer, or it has no login. It is tried again after this. */
  private noCliUntil = 0;
  /** That login may not say what a team is called. */
  private noTeamsUntil = 0;
  /** The account that is connected. Undefined as long as nobody could tell. */
  private accountName: string | null | undefined;
  /** The login of each way to GitHub, and all that the person has there. */
  private readonly viewers = new Map<string, string>();
  private logins: readonly string[] = [];
  /** What of the settings file counts here, as it was at the last look. */
  private rules = '';
  private readonly now: () => number;

  constructor(private readonly deps: KnownPullsDependencies) {
    this.now = deps.now ?? Date.now;
    for (const { id, t3, told } of deps.store.all()) {
      Object.assign(this.entry(id), { t3: new Map(Object.entries(t3)), told, hasRow: true });
      if (told?.viewer) this.viewers.set(told.by, told.viewer);
    }
    this.logins = [...new Set(this.viewers.values())];
  }

  last(id: string): KnownPull | null {
    const one = this.entries.get(id);
    if (!one) return null;
    this.renew(one, this.now());
    return one.known;
  }

  known(ids: Iterable<string>, { inFull = false } = {}): ReadonlyMap<string, KnownPull> {
    const now = this.now();
    const answer = new Map<string, KnownPull>();
    for (const id of ids) {
      const one = this.entry(id);
      if (!one.wanted && !one.isKept) this.tellSoon();
      one.wanted = true;
      one.inFull ||= inFull;
      this.renew(one, now);
      if (one.known) answer.set(id, one.known);
    }
    this.plan();
    return answer;
  }

  /** Takes how a machine's T3 saw some of them. */
  hear(environmentId: string, sights: ReadonlyMap<string, PullSight>): void {
    const changed: Entry[] = [];
    for (const [id, sight] of sights) {
      const one = this.entry(id);
      const before = one.t3.get(environmentId);
      // Each thread has a look of its own, and an old thread has an old one.
      if (before && (before.seenAt > sight.seenAt || JSON.stringify(before) === JSON.stringify(sight))) {
        if (before.seenAt <= sight.seenAt && one.wanted && one.lookAt < Infinity && this.deps.follows(environmentId, id)) changed.push(one);
        continue;
      }
      one.t3.set(environmentId, sight);
      one.isKept = false;
      changed.push(one);
    }
    this.changed(changed);
  }

  /** Forgets what the T3 of a machine said that the person took out of Connections. */
  forget(environmentId: string): void {
    const changed = [...this.entries.values()].filter(({ t3 }) => t3.delete(environmentId));
    for (const one of changed) one.isKept = false;
    this.changed(changed);
  }

  /** Takes the open ones that the board just read. */
  takeBoard(reads: readonly OpenPulls[]): void {
    this.accountChanged();
    const now = this.now();
    const seenAt = new Date(now).toISOString();
    for (const { by, viewer } of reads) if (viewer) this.viewers.set(by === 'cli' ? CLI : this.accountName ?? '', viewer);
    const changed = new Set(this.newRules());
    const listed = new Set<Entry>();
    for (const { by, prs } of reads) {
      for (const pr of prs) {
        const sight = boardSight(pr, seenAt);
        if (!sight) continue;
        const one = this.entry(pullBuild(sight.url));
        one.board = { by: by === 'cli' ? CLI : this.accountName ?? '', sight };
        one.leftOutAt = '';
        listed.add(one);
        changed.add(one);
      }
    }
    this.changed(changed);
    for (const one of this.entries.values()) {
      if (this.renew(one, now) && one.wanted) this.news.add(one.id);
      const { state, repository, author, movedAt } = one.known ?? {};
      if (state !== 'open' || listed.has(one) || one.leftOutAt) continue;
      if (reads.some((read) => read.wouldHave({ repository: repository!, author: author?.login ?? null, movedAt: movedAt ?? null }))) one.leftOutAt = seenAt;
    }
    if (this.news.size) this.tellSoon();
    this.plan();
  }

  /** What a connected account said is its own. Once that account is gone, nothing of it stays. */
  accountChanged(): void {
    const account = this.linked();
    const name = account && nameOf(account);
    if (name === undefined || name === this.accountName) return;
    this.accountName = name;
    const isGone = (by?: string) => by !== undefined && by !== CLI && by !== name;
    for (const by of this.viewers.keys()) if (isGone(by)) this.viewers.delete(by);
    const changed = [...this.entries.values()].filter((one) => {
      one.notBefore = 0;
      if (!isGone(one.told?.by) && !isGone(one.board?.by)) return false;
      if (isGone(one.told?.by)) Object.assign(one, { told: null, isKept: false });
      if (isGone(one.board?.by)) one.board = null;
      return true;
    });
    this.changed(changed);
  }

  close(): void {
    this.isClosed = true;
    clearTimeout(this.telling);
    clearTimeout(this.asking);
    this.save();
  }

  /** Takes the settings file and the logins as they are now. Gives back all when something of it is new. */
  private newRules(): Iterable<Entry> {
    const { workspaces, prReviewerRules, operatorNames } = this.deps.config;
    this.logins = [...new Set([this.viewers.get(this.accountName ?? ''), this.viewers.get(CLI), ...this.deps.logins()].filter((login) => login !== undefined))];
    const rules = JSON.stringify([workspaces.map(({ githubRepos, githubOrgs }) => [githubRepos, githubOrgs]), prReviewerRules, operatorNames, this.logins]);
    if (rules === this.rules) return [];
    this.rules = rules;
    for (const one of this.entries.values()) one.isNamed = null;
    return this.entries.values();
  }

  private entry(id: string): Entry {
    let one = this.entries.get(id);
    if (!one) {
      one = {
        id, address: addressOf(id), t3: new Map(), board: null, told: null, known: null, text: '', until: 0, lookAt: Infinity, wanted: false, inFull: false,
        leftOutAt: '', askedAt: 0, askedFor: '', notBefore: 0, failed: 0, unsure: 0, isHiddenFromCli: false, hasRow: false, isKept: true, isNamed: null,
      };
      this.entries.set(id, one);
    }
    return one;
  }

  /** Makes the answer again when something else was seen. Whether it is another one. */
  private renew(one: Entry, now: number): boolean {
    if (now < one.until) return false;
    const t3 = [...one.t3].map(([machine, sight]) => ({ sight, follows: this.deps.follows(machine, one.id) }));
    const made = putTogether(one.id, { t3, board: one.board && one.board.sight, told: one.told },
      (repository, author) => reviewerByRule(repository, author, this.deps.config, this.logins), now);
    one.until = made?.until ?? Infinity;
    one.lookAt = made?.lookAt ?? Infinity;
    const text = made ? JSON.stringify(made.known) : '';
    if (text === one.text) return false;
    one.text = text;
    one.known = made && made.known;
    return true;
  }

  /** Something else was seen of these. */
  private changed(some: Iterable<Entry>): void {
    const now = this.now();
    let counts = false;
    for (const one of some) {
      one.until = 0;
      counts ||= one.wanted || one.hasRow;
      if (one.wanted && this.renew(one, now)) this.news.add(one.id);
    }
    if (!counts) return;
    this.tellSoon();
    this.plan();
  }

  private tellSoon(): void {
    if (this.isClosed) return;
    this.telling ??= setTimeout(() => {
      this.telling = undefined;
      const news = this.news;
      this.news = new Set();
      this.save();
      if (news.size) this.onNews?.(news);
    }, NEWS_MS).unref();
  }

  private save(): void {
    const some = [...this.entries.values()].filter(({ wanted, hasRow, isKept }) => !isKept && (wanted || hasRow));
    try {
      this.deps.store.keep(some.map(({ id, t3, told }) => ({ id, t3: Object.fromEntries(t3), told })));
      for (const one of some) Object.assign(one, { hasRow: true, isKept: true });
    } catch (err) {
      this.deps.warn?.({ reason: `not kept: ${(err as Error).name}`, pulls: some.length });
    }
  }

  // ---- What GitHub is asked ----

  private linked(): LinkedGitHub | null | undefined {
    try {
      return this.deps.account();
    } catch {
      return undefined;
    }
  }

  private account(): Way | null {
    const linked = this.linked();
    return linked?.ask ? { by: nameOf(linked), ask: (query) => linked.ask!(query), withTeams: false } : null;
  }

  /** The GitHub CLI for what the settings file names, as the board does it, and the connected account for everything else. */
  private wayOf(one: Entry, account: Way | null): Way | null {
    one.isNamed ??= isNamedRepository(`${one.address!.owner}/${one.address!.name}`, this.deps.config);
    return one.isNamed && this.noCliUntil <= this.now() && !(one.isHiddenFromCli && account) ? { by: CLI, ask: (query) => (this.deps.ghApi ?? runGhApi)('graphql', undefined, query), withTeams: this.noTeamsUntil <= this.now() } : account;
  }

  private paceOf(by: string): Pace {
    const pace = this.paces.get(by) ?? { until: 0, wait: FIRST_WAIT_MS };
    this.paces.set(by, pace);
    return pace;
  }

  /** GitHub had trouble with this one alone, and is left alone with it for longer each time. */
  private failed(one: Entry, now: number): void {
    one.notBefore = now + Math.min(FIRST_WAIT_MS * 2 ** one.failed++, MOST_WAIT_MS);
  }

  /** From when on a question about it is worth asking. */
  private dueAt(one: Entry): number {
    const { known, told } = one;
    if (!one.wanted || !one.address || told?.state === 'merged') return Infinity;
    const soonest = Math.max(one.notBefore, one.askedAt + AGAIN_MS);
    const over = known !== null && isOver(known);
    if (!told || !known) return over && !one.inFull ? Infinity : soonest;
    if (one.askedFor !== moveOf(one) && (known.state !== told.state || (known.movedAt ?? '') > (told.movedAt ?? ''))) return soonest;
    if (over) return Infinity;
    if (one.leftOutAt > told.seenAt) return soonest;
    // GitHub works out whether there is a conflict only once somebody asks, and says so to the next one who does.
    if (known.conflict === null && one.unsure > 0 && one.unsure <= MOST_UNSURE) return soonest;
    if (one.lookAt < Infinity && Date.parse(told.seenAt) < one.lookAt) return Math.max(soonest, one.lookAt);
    // T3 says nothing when its own login at GitHub has ended, so its word is not taken for good.
    const isLookedAt = [...one.t3.keys()].some((machine) => this.deps.follows(machine, one.id)) || (one.board !== null && Date.parse(one.board.sight.seenAt) + LISTED_MS > this.now());
    const minutes = known.checks === 'running' ? (isLookedAt ? 15 : 2) : isLookedAt ? 60 : 15;
    return Math.max(soonest, Date.parse(told.seenAt) + minutes * MINUTE_MS);
  }

  /** Those that a question is worth, each with who can ask it and from when on. */
  private due(): { one: Entry; way: Way; at: number }[] {
    const worth = [...this.entries.values()].map((one) => ({ one, at: this.dueAt(one) })).filter(({ at }) => at < Infinity);
    if (!worth.length) return [];
    const account = this.account();
    return worth.flatMap(({ one, at }) => {
      const way = this.wayOf(one, account);
      return way ? [{ one, way, at: Math.max(at, this.paceOf(way.by).until) }] : [];
    });
  }

  private plan(): void {
    if (this.isClosed || this.isAsking || !this.deps.listening()) return;
    const now = this.now();
    const at = this.due().reduce((first, { one, at: due }) => Math.min(first, Math.max(due, now + (one.told ? GATHER_MOVED_MS : GATHER_MS))), Infinity);
    // One that rings too early only looks again.
    if (at >= this.asksAt) return;
    clearTimeout(this.asking);
    this.asksAt = at;
    this.asking = setTimeout(() => {
      this.asksAt = Infinity;
      void this.askNext();
    }, Math.min(at - now, UNSEEN_MS)).unref();
  }

  /** One question about as many as fit, those that somebody looks at first. */
  private async askNext(): Promise<void> {
    const now = this.now();
    if (this.isClosed || this.isAsking || !this.deps.listening()) return;
    const due = this.due().filter(({ at }) => at <= now)
      .sort(({ one: a }, { one: b }) => a.failed - b.failed || Number(b.inFull) - Number(a.inFull) || (b.known?.movedAt ?? '~').localeCompare(a.known?.movedAt ?? '~'));
    if (!due.length) return this.plan();
    const { way } = due[0];
    const pace = this.paceOf(way.by);
    const some = due.filter((other) => other.way.by === way.by).slice(0, this.batchSize).map(({ one }) => ({ one, move: moveOf(one) }));
    const addresses = some.map(({ one }) => one.address!);
    this.isAsking = true;
    for (const { one } of some) one.askedAt = now;
    let retryAfterMs = 0;
    try {
      const answer = await ask(() => way.ask(questionAbout(addresses, way.withTeams)));
      const doneAt = this.now();
      const took = doneAt - now;
      retryAfterMs = answer.retryAfterMs ?? 0;
      const { body } = answer;
      // What the account said goes with the account, also when that went meanwhile.
      this.accountChanged();
      if (this.isClosed || (way.by !== CLI && way.by !== this.accountName)) return;
      const { found, missing, viewer, left } = readAnswers(body, addresses, new Date(now).toISOString());
      if (viewer) this.viewers.set(way.by, viewer);
      for (const { one, move } of some) {
        const told = found.get(one.id);
        if (told) {
          const isSame = told.commit !== null && told.commit === one.told?.commit;
          one.told = { ...told, by: way.by, viewer, commitBy: isSame ? one.told!.commitBy : told.movedAt };
          one.unsure = told.conflict === null ? (isSame ? one.unsure : 0) + 1 : 0;
          Object.assign(one, { askedFor: move, failed: 0, isKept: false });
        } else if (missing.includes(one.id)) {
          // The connected account may be another one, and is asked next.
          if (way.by === CLI && this.linked()?.ask) Object.assign(one, { isHiddenFromCli: true, askedAt: 0 });
          else Object.assign(one, { isHiddenFromCli: false, notBefore: doneAt + UNSEEN_MS });
        } else this.failed(one, doneAt);
      }
      const isShort = left !== null && left.remaining < LEFT_FOR_OTHERS;
      pace.until = doneAt + Math.max(retryAfterMs, isShort ? Math.min(Date.parse(left.resetAt) - doneAt || 0, 60 * MINUTE_MS) : 0);
      pace.wait = FIRST_WAIT_MS;
      if (some.length >= this.batchSize && took >= 0 && took < FAST_MS) this.batchSize = Math.min(this.batchSize * 2, MOST_AT_ONCE);
      this.changed(new Set([...this.newRules(), ...some.map(({ one }) => one).filter(({ id }) => found.has(id))]));
    } catch (err) {
      const doneAt = this.now();
      if (err instanceof NoTeamNames && way.withTeams) {
        this.noTeamsUntil = doneAt + UNSEEN_MS;
        for (const { one } of some) one.askedAt = 0;
        return;
      }
      const { message, kind = null, waitMs = 0 } = err as ReadStopped;
      // Without that program, or without its login, the connected account answers for its repositories too.
      if (kind && way.by === CLI) {
        this.noCliUntil = doneAt + UNSEEN_MS;
        if (kind !== 'missing') this.deps.warn?.({ reason: message, pulls: some.length });
        for (const { one } of some) one.askedAt = 0;
        return;
      }
      const reason = err instanceof ReadStopped ? (message === 'timed out' ? 'took longer than 20 seconds' : message) : (err as Error).name;
      if (kind !== 'missing') this.deps.warn?.({ reason, pulls: some.length });
      const wait = Math.max(waitMs, retryAfterMs);
      if (err instanceof ReadStopped && message === LESS_OFTEN) {
        pace.until = doneAt + Math.max(pace.wait, wait);
        if (wait <= USUAL_WAIT_MS) pace.wait = Math.min(pace.wait * 2, MOST_WAIT_MS);
        return;
      }
      if (some.length === 1) this.failed(some[0].one, doneAt);
      else for (const { one } of some) one.failed++;
      pace.until = doneAt + Math.max(pace.wait, wait);
      pace.wait = Math.min(pace.wait * 2, MOST_WAIT_MS);
      if (some.length > 1) this.batchSize = Math.max(1, some.length >> 1);
    } finally {
      this.isAsking = false;
      this.plan();
    }
  }
}
