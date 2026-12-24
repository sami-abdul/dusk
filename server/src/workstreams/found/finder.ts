import { BRAND } from '@dusk/shared/brand';
import type { WorkstreamsFinding } from '../../types.js';
import { foundKey } from './groups.js';
import { placeKey, type KeptWorkstream } from './kept.js';
import { listOf, looking, type FoundList, type Listed } from './look.js';
import { Planning, type Sorter } from './planning.js';
import { Memory } from './seen.js';
import { looseOf } from './shown.js';
import { inTurns } from './slices.js';
import type { WorkSource } from './source.js';
import type { FoundStore, StoredList } from './store.js';

/*
 * Decides when to look at the person's work again, and keeps the list in between, also over a restart. A look costs
 * some of the processor, so news is taken in at most every few seconds, and nothing is looked at again when nothing is new.
 */

/** News comes in bursts, such as a machine's first list. */
const SOON_MS = 1_000;
/** The least time between two looks, and how much longer than a look the pause after it is. */
const PAUSE_MS = 15_000;
const PAUSE_TIMES = 50;
/** Work gets old without any news. */
const ANYWAY_MS = 3_600_000;
/** How long the very first look waits for machines that still connect, and how long one that the person asked for does. */
const ARRIVAL_MS = 60_000;
const READ_MS = 20_000;
/** How often the list is written when only its numbers changed, and what the machines and the tools said. */
const WRITE_MS = 600_000;

export interface FinderDependencies {
  source: WorkSource;
  saved: FoundStore;
  /** Reads the tools again unless their last read still counts. */
  read: () => Promise<unknown>;
  /** Waits as long as this at most for machines that are about to send their threads. */
  settled?: (ms: number) => Promise<void>;
  /** The plan that the person picked. Without one the rules sort alone. */
  sorter?: Sorter;
  /** The list is another one, or how far the finding is. */
  changed: () => void;
  /** Something may be new that no look is needed for, such as an ask. */
  news: () => void;
  /** Each row as it is on the screen now. */
  shown: () => ReadonlyMap<string, KeptWorkstream['shown']>;
  /** The IDs of the groups on the screen. */
  groups: () => readonly string[];
  warn?: (err: unknown) => void;
}

type Finding = Omit<WorkstreamsFinding, 'missing'>;
/** How far the looking is. What the plan does of it comes after that. */
type Looked = Pick<Finding, 'state' | 'note' | 'foundAt'>;

export class Finder {
  /** The list of the last look. Null until the first one after a start, while the rows from before stand. */
  list: FoundList | null = null;
  rows: readonly Listed[];
  /** For a group that left the list, the one that all of its workstreams went to. */
  went: Readonly<Record<string, string>>;
  /** How much stands under each group that something stands in. */
  loose: ReadonlyMap<string, StoredList['groups'][string]>;
  private kept: readonly KeptWorkstream[];
  private looked: Looked = { state: 'never', note: null, foundAt: null };
  private timer?: NodeJS.Timeout;
  private wakesAt = 0;
  private startedAt = 0;
  private isAsked = false;
  /** An answer of the plan is not in the list yet. */
  private isAnswered = false;
  private isLooking = false;
  private isStopped = false;
  /** What was known at the last look, when that ended, and when the next one may begin. */
  private stamp: string | null = null;
  private lookedAt = 0;
  /** Everything had answered by then. */
  private wasRead = false;
  private nextAt = 0;
  private written = '';
  private writtenAt = 0;
  private readonly memory: Memory;
  private readonly planning: Planning;

  constructor(private readonly deps: FinderDependencies) {
    this.memory = new Memory(deps.saved, WRITE_MS);
    this.planning = new Planning({
      saved: deps.saved, sorter: deps.sorter, hidden: () => this.hidden(), warn: deps.warn, changed: () => deps.changed(),
      answered: () => {
        this.isAnswered = true;
        void this.work();
      },
    });
    const stored = deps.saved.list();
    this.kept = stored?.workstreams ?? [];
    this.rows = this.kept.filter(({ shown }) => shown).map((one) => ({ one, share: null }));
    this.went = stored?.went ?? {};
    this.loose = new Map(Object.entries(stored?.groups ?? {}));
    if (stored) this.looked = { state: 'done', note: null, foundAt: stored.finding.foundAt };
  }

  /** How far the finding is, and who sorted the list. */
  get finding(): Finding {
    const { looked: { state, note, foundAt }, planning: { finding } } = this;
    if (state === 'done') return { ...finding, foundAt };
    const { by, plan } = foundAt === null ? { by: null, plan: null } : finding;
    return { state, by, plan, reason: null, note, foundAt };
  }

  /** How many threads and projects in the list no plan has placed since they came. */
  get unsorted(): number {
    const { list, planning: { fresh } } = this;
    if (!list || !fresh.size) return 0;
    const hidden = this.deps.saved.hiddenGroups();
    const rows = list.rows.filter(({ one }) => !hidden.has(one.group)).flatMap(({ one }) => [...one.threads, ...one.places.map(placeKey)]);
    const heads = [...list.heads].filter(([, group]) => !hidden.has(group)).map(([ref]) => ref);
    return new Set([...rows, ...heads].filter((key) => fresh.has(key))).size;
  }

  /** Looks by itself from now on. Until then it only does when the person asks. */
  start(): void {
    this.startedAt = Date.now();
    // Nobody else reads the tools while no page is open.
    this.deps.read().catch(() => undefined);
    this.wake(SOON_MS);
  }

  /** To call before the store closes. */
  stop(): void {
    this.isStopped = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.planning.drop();
    if (!this.list) return;
    this.write(true);
    this.memory.storeNow();
  }

  /** To call on any news from the machines, the Inbox or the tools. */
  noticed(): void {
    this.wake(SOON_MS);
  }

  /** Looks because the person wants it. It returns at once. */
  find(): void {
    this.isAsked = true;
    this.planning.press();
    this.looked = { ...this.looked, state: 'reading', note: null };
    void this.work();
  }

  /** To call when another plan may sort than before, or none any more. */
  sorterChanged(): void {
    if (!this.isStopped) this.planning.switched();
  }

  private wake(inMs: number): void {
    const at = Date.now() + inMs;
    if (this.isStopped || (this.timer && this.wakesAt <= at)) return;
    clearTimeout(this.timer);
    this.wakesAt = at;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.deps.news();
      this.check();
    }, inMs).unref();
  }

  /** Looks when something is new and the last look is long enough ago. */
  private check(): void {
    if (!this.startedAt || this.isLooking || this.isStopped) return;
    const { source } = this.deps;
    const now = Date.now();
    const waitsUntil = this.startedAt + ARRIVAL_MS;
    if (!source.isThere() && !this.rows.length) return;
    // Without a list there is nothing to go on with, and names that half of the work gave would stay.
    if (this.looked.foundAt === null && !source.isRead() && now < waitsUntil) return this.wake(waitsUntil - now);
    if (this.stampNow() === this.stamp && now < this.lookedAt + ANYWAY_MS) return this.wake(this.lookedAt + ANYWAY_MS - now);
    // The first look after a start goes by what was known before it. When all have answered, the next one follows at once.
    if (now < this.nextAt && (this.wasRead || !source.isRead())) return this.wake(this.nextAt - now);
    void this.work();
  }

  private async work(): Promise<void> {
    if (this.isLooking) return;
    this.isLooking = true;
    do {
      await this.look();
      await this.memory.store(() => this.isStopped).catch((err: unknown) => this.deps.warn?.(err));
    } while ((this.isAsked || this.isAnswered) && !this.isStopped);
    this.isLooking = false;
    this.check();
  }

  /**
   * The keys of the groups that the person hid. One of the settings file has its ID for a key. Each takes in what is found
   * under the name that they read of it, which can be one that they gave or that a plan did.
   */
  private hidden(): Set<string> {
    const hidden = this.deps.saved.hiddenGroups();
    const stored = this.deps.saved.groups().filter(({ id }) => hidden.has(id));
    return new Set([...hidden, ...stored.flatMap(({ key, foundName, givenName }) => [...(key ? [key] : []), ...[foundName, givenName].flatMap((name) => (name ? [foundKey(name)] : []))])]);
  }

  /** All that a look goes by. Whether a plan can be asked is thought over after each one, so that is in it too. */
  private stampNow(): string {
    const { source, sorter } = this.deps;
    return JSON.stringify([source.stamp(), [...this.hidden()].sort(), sorter?.picked(), sorter?.byItself()]);
  }

  private async look(): Promise<void> {
    const { source, saved } = this.deps;
    const [asked, answered] = [this.isAsked, this.isAnswered];
    this.isAsked = this.isAnswered = false;
    const isFirst = this.looked.foundAt === null;
    if (isFirst) this.tell({ state: 'reading' });
    if (asked) await this.readAgain();
    if (this.isStopped) return;
    const began = performance.now();
    try {
      [this.stamp, this.wasRead] = [this.stampNow(), source.isRead()];
      const away = source.away();
      const found = await inTurns(looking(this.memory.complete({ ...source.facts(), hidden: this.hidden() }, away)));
      const sight = await inTurns(this.planning.laying(found));
      if (this.isStopped) return;
      const list = listOf(sight, { kept: this.kept, groups: saved.groups(), away, asked: asked || isFirst });
      this.keepGroups(list, asked);
      this.take(list);
      if (!this.isAsked) {
        this.looked = { state: 'done', note: null, foundAt: asked || isFirst || answered ? new Date().toISOString() : this.looked.foundAt };
        this.planning.consider(found, { asked, readyAt: asked || this.wasRead ? 0 : this.startedAt + ARRIVAL_MS, unsorted: this.unsorted, rows: list.rows.length });
      }
      this.write(false);
    } catch (err) {
      this.deps.warn?.(err);
      if (!this.isAsked) this.looked = { ...this.looked, state: 'failed', note: failedNote(this.looked.foundAt !== null) };
    }
    // The store can be closed by now, and telling the windows reads it.
    if (this.isStopped) return;
    this.lookedAt = Date.now();
    this.nextAt = this.lookedAt + Math.max(PAUSE_MS, PAUSE_TIMES * (performance.now() - began));
    this.deps.changed();
  }

  /** Has the tools read again and waits for machines that are about to send, but not for ever. */
  private async readAgain(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const enough = new Promise((resolve) => { timer = setTimeout(resolve, READ_MS).unref(); });
    await Promise.race([enough, Promise.allSettled([this.deps.read(), this.deps.settled?.(READ_MS)])]);
    clearTimeout(timer);
  }

  /** Keeps the found groups. The name that the person knows stays, unless they asked, a plan gave another one, or the group goes by another one now. */
  private keepGroups({ groups }: FoundList, asked: boolean): void {
    const known = new Map(this.deps.saved.groups().map((group) => [group.id, group]));
    const news = groups.map(({ id, key, name }) => {
      const before = known.get(id);
      return { id, key, name: !asked && before?.key === key && before.foundName && !this.planning.hasGroup(key) ? before.foundName : name };
    }).filter(({ id, key, name }) => known.get(id)?.key !== key || known.get(id)?.foundName !== name);
    if (news.length) this.deps.saved.keepGroups(news);
  }

  private take(list: FoundList): void {
    this.list = list;
    this.rows = list.rows;
    this.kept = [...list.rows.map(({ one }) => one), ...list.gone];
    const counts = [...list.loose.keys()].map((id) => [id, looseOf(list, id)] as const).filter(([, { tasks, pulls }]) => tasks.length + pulls.length)
      .map(([id, { tasks, pulls }]) => [id, { tasks: tasks.length, pullRequests: pulls.length }] as const);
    const filled = [...list.rows.map(({ one }) => one.group), ...list.heads.values()];
    this.loose = new Map([...filled.map((id) => [id, { tasks: 0, pullRequests: 0 }] as const), ...counts]);
    this.went = this.follow(list);
  }

  /** Where a group's workstreams went when it is not in the list any more. One that went to several says nothing. */
  private follow({ moved }: FoundList): Record<string, string> {
    const there = new Set(this.deps.groups());
    const went = new Map(Object.entries(this.went));
    for (const [from, to] of moved) if (!there.has(from)) to.size === 1 ? went.set(from, [...to][0]) : went.delete(from);
    const endOf = (id: string) => {
      const seen = new Set<string>();
      let at: string | undefined = id;
      while (at !== undefined && !there.has(at) && !seen.has(at)) {
        seen.add(at);
        at = went.get(at);
      }
      return at !== undefined && there.has(at) ? at : null;
    };
    return Object.fromEntries([...went.keys()].flatMap((from) => {
      const to = there.has(from) ? null : endOf(from);
      return to ? [[from, to]] : [];
    }));
  }

  private tell(more: Partial<Looked>): void {
    this.looked = { ...this.looked, ...more };
    this.deps.changed();
  }

  /** Writes the list when it is another one, and now and then when only its numbers are others. */
  private write(isLast: boolean): void {
    const { state, ...last } = this.finding;
    // After a restart the list stands as found, and no longer speaks of a look that failed before it.
    const finding = { ...last, note: state === 'failed' ? null : last.note };
    const plain = ({ shown: _shown, seenAt: _day, ...one }: KeptWorkstream) => one;
    const said = JSON.stringify([this.rows.map(({ one }) => plain(one)), this.list?.gone.map(plain), this.went, finding]);
    if (said === this.written && !isLast && Date.now() < this.writtenAt + WRITE_MS) return;
    const shown = this.deps.shown();
    this.kept = this.kept.map((one) => ({ ...one, shown: shown.get(one.id) ?? null }));
    this.deps.saved.keepList({ version: 1, workstreams: [...this.kept], groups: Object.fromEntries(this.loose), went: { ...this.went }, finding });
    [this.written, this.writtenAt] = [said, Date.now()];
  }
}

const failedNote = (hasList: boolean) => `Something went wrong while ${BRAND.name} sorted your work.${hasList ? ' This is the list from before.' : ''} Try again in a moment.`;
