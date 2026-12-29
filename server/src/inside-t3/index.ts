import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { BRAND } from '@dusk/shared/brand';
import type { InsideT3Here, InsideT3Window } from '@dusk/shared/types';
import { usesFrontend } from '../adapters/t3-frontend.js';
import type { Store } from '../db.js';
import type { Build, Look, RunCommand, Said } from './command.js';

/** T3 loads its window again for a new build, so by itself one goes in place only this soon after the window opened. */
export const FRESH_MS = 30_000;
/** How long an answer of the command about this computer counts. */
const LOOK_MS = 10_000;
/** How often Dusk looks for a build that is missing, and for a better one. T3 brings out some four versions a day. */
const MISSING_MS = 30 * 60_000;
export const BETTER_MS = 6 * 60 * 60_000;
/** How often it looks whether T3 has gone back to its own interface, once the person wants this gone. */
const LEAVING_MS = 3_000;
/** How long it waits for another run of the command. One that builds from T3's source takes some minutes. */
const BUSY_MS = 20 * 60_000;
const META = 'inside_t3';

interface Kept {
  /** The person pressed "Set it up" and nothing is in place yet. Only then may a build go in without a press or a window that just opened. */
  wanted?: boolean;
  /** This Dusk set it up, and not another one on this computer with a database of its own. */
  own?: boolean;
  leaving?: boolean;
  /** `beside` is the version that this computer named when the window spoke last. */
  window?: Pick<InsideT3Window, 'app' | 'next' | 'interface'> & { beside: string | null };
  askedAt?: number;
}

export interface InsideT3Deps {
  run: RunCommand;
  hasApp: () => boolean;
  t3DataDir: string | undefined;
  store: Pick<Store, 'getMeta' | 'setMeta' | 'deleteMeta' | 'recordAudit'>;
  /** Whether it may look by itself. */
  timers: boolean;
  now?: () => number;
  busyWaitMs?: number;
  graceMs?: number;
  home?: string;
}

const newest = (builds: readonly Build[], version: string | null | undefined) =>
  builds.filter((one) => one.version === version).reduce<number | null>((most, { n }) => Math.max(most ?? 0, n), null);

/** Dusk in the window of T3's desktop app: sets it up, keeps it in step with T3 and takes it away. */
export class InsideT3 {
  private seen: { at: number; look: Promise<Look> } | null = null;
  private getting: InsideT3Here['getting'] = null;
  private problem: string | null = null;
  /** Nobody pressed for what failed, so nobody has to press for the words to go. */
  private problemByItself = false;
  /** One command after the other. */
  private line: Promise<unknown> = Promise.resolve();
  private setting: Promise<void> | null = null;
  private timers: NodeJS.Timeout[] = [];
  private leavingTimer: NodeJS.Timeout | null = null;
  private closed = false;
  /** The folder that T3 is given, once the command named it. */
  private folder: string | null = null;
  private readonly now: () => number;

  constructor(private readonly deps: InsideT3Deps) {
    this.now = deps.now ?? Date.now;
  }

  // ---- What is true now ----

  private kept(): Kept {
    try {
      return JSON.parse(this.deps.store.getMeta(META) ?? '{}') as Kept;
    } catch {
      return {};
    }
  }

  private keep(change: Kept): void {
    if (!this.closed) this.deps.store.setMeta(META, JSON.stringify({ ...this.kept(), ...change }));
  }

  private look(): Promise<Look> {
    if (this.seen && this.now() - this.seen.at < LOOK_MS) return this.seen.look;
    const look = this.deps.run(['--look']).then((said) => {
      if (said.look) {
        this.folder = said.look.path;
        return said.look;
      }
      throw new Error(said.stop?.words ?? 'It did not say what is here.');
    });
    const seen = { at: this.now(), look };
    this.seen = seen;
    look.catch(() => { if (this.seen === seen) this.seen = null; });
    return look;
  }

  private uses(look: Look, kept: Kept): { is: boolean; tells: boolean } {
    const said = usesFrontend(this.deps.t3DataDir, look.path);
    return { is: Boolean(look.inPlace) && (said ?? Boolean(kept.window)), tells: said !== null };
  }

  /** The version of T3 that counts: the one of the window that shows it, else the one on this computer. */
  private versionNow(look: Look, kept: Kept, used: boolean): string | null {
    const here = this.versionHere(look);
    // Another one here since then, and the window did not say so: it cannot tell Dusk any more.
    return used && kept.window?.app && (!here || here === kept.window.beside) ? kept.window.app : here;
  }

  private versionHere(look: Look): string | null {
    const open = look.apps.filter((one) => one.open);
    const apps = open.length ? open : look.apps;
    return look.runs ?? (apps.length === 1 ? apps[0].version : null);
  }

  private better(look: Look, version: string | null): InsideT3Here['better'] {
    if (!look.inPlace?.key || !version) return null;
    const best = newest(look.newest, version);
    if (look.inPlace.version === version && (best === null || look.inPlace.n === null || look.inPlace.n >= best)) return null;
    if (best !== null && look.fetched.some((one) => one.version === version && one.n === best)) return { version, is: 'here', why: null };
    const why = look.unfit.find((one) => one.version === version)?.why ?? null;
    return { version, is: best === null && why ? 'unfit' : 'coming', why };
  }

  async state(): Promise<InsideT3Here> {
    let look = await this.look();
    let kept = this.kept();
    let used = this.uses(look, kept);
    // T3 went back to its own interface, as this waits for, or never had this one.
    if (this.kept().leaving && (!look.inPlace || (used.tells && !used.is)) && !this.problem) {
      await this.takeAwaySoon();
      look = await this.look();
      kept = this.kept();
      used = this.uses(look, kept);
    }
    const t3 = this.versionNow(look, kept, used.is);
    // One from the trial has no word of its own, so nothing keeps it in step: the button takes it over.
    const inPlace = look.inPlace?.key ? look.inPlace : null;
    return {
      here: true, listing: look.listing,
      // An AppImage that nobody put into the menu of a Linux computer is only known while it runs.
      app: look.openApps > 0 || this.deps.hasApp(),
      phase: kept.leaving && inPlace ? 'leaving' : inPlace ? (used.is ? 'used' : 'ready') : this.setting ? 'getting' : kept.wanted && !this.problem ? 'waiting' : 'none',
      path: inPlace && look.path, version: inPlace?.version ?? null, t3, getting: this.getting,
      better: used.is ? this.better(look, t3) : null, busy: this.setting !== null || this.going !== null,
      problem: this.problem, tells: used.tells, menuHides: process.platform !== 'darwin',
    };
  }

  /** The address of the listing, for a computer that Dusk does not run on. */
  listing = async (): Promise<string> => (await this.look()).listing;

  private fail(words: string | null, byItself = false): void {
    this.problem = words;
    this.problemByItself = byItself;
  }

  // ---- The command ----

  /** Runs the command after the one that runs, and looks at this computer anew after it. Before each try it asks `still`. */
  private do(args: readonly string[], still = () => true): Promise<{ why: string; words: string } | null> {
    const own = this.line.then(async () => {
      if (this.closed || !still()) return null;
      const hear = ({ getting, done, of }: Said) => {
        if (getting && typeof done === 'number' && of) this.getting = { version: getting, done, of };
      };
      let said = await this.deps.run(args, hear);
      // Somebody runs it in a terminal, or it goes on from before Dusk ended without a warning. That one ends by itself.
      for (const since = this.now(); said.stop?.why === 'busy' && !this.closed && this.now() - since < BUSY_MS;) {
        await sleep(this.deps.busyWaitMs ?? 2_000);
        if (!still()) return null;
        said = await this.deps.run(args, hear);
      }
      this.getting = null;
      this.seen = null;
      return said.stop ?? null;
    });
    this.line = own.catch(() => {});
    return own;
  }

  /** Puts the build in place that T3 needs now. The first press sets it up, and a later one is for a build that waits. */
  setUp(byItself = false): Promise<void> {
    this.setting ??= (async () => {
      this.fail(null);
      this.keep({ leaving: false });
      const look = await this.look();
      if (!look.inPlace) this.keep({ wanted: true });
      const kept = this.kept();
      const used = this.uses(look, kept).is;
      const version = used ? this.versionNow(look, kept, true) : null;
      const isHere = this.better(look, version)?.is === 'here';
      let stop = await this.do(version ? ['--version', version, ...(isHere ? ['--saved'] : [])] : []);
      // What was fetched is damaged, and the command has removed it.
      if (version && isHere && stop?.why === 'none') stop = await this.do(['--version', version]);
      this.keep({ askedAt: this.now() });
      if (!stop) {
        this.keep({ wanted: false, own: true });
        if (!look.inPlace?.key) this.audit('inside_t3_set_up', `${BRAND.name} was set up for T3's window`);
      } else if (byItself ? ['disk', 'bad'].includes(stop.why) : !['none', 'unfit'].includes(stop.why) || (look.inPlace && !look.inPlace.key)) {
        // The person sees why, and it goes on when they press again.
        this.fail(stop.words);
        this.keep({ wanted: false });
      }
    })().catch((err: Error) => this.fail(err.message)).finally(() => { this.setting = null; });
    return this.setting;
  }

  /** What T3's window says of itself. Only one that shows Dusk's own folder is believed. */
  async heard(window: InsideT3Window): Promise<void> {
    const openedAt = window.opened === null ? -Infinity : this.now() - window.opened;
    const isFresh = () => this.now() - openedAt < FRESH_MS;
    // Only now can it go in by itself, so what was true some seconds ago is not enough.
    if (isFresh()) this.seen = null;
    let look = await this.look();
    if (look.inPlace?.key !== window.key) {
      // Somebody can have run the command in a terminal a moment ago.
      this.seen = null;
      look = await this.look();
    }
    if (!look.inPlace?.key || look.inPlace.key !== window.key) return;
    this.keep({ wanted: false, window: { app: window.app, next: window.next, interface: window.interface, beside: this.versionHere(look) } });
    if (this.problemByItself) this.fail(null);
    if (this.kept().leaving) return;
    // The one it needs now goes first: the window has only just opened.
    if (isFresh()) await this.putFetched(window.app, openedAt + FRESH_MS);
    await this.fetchMissing();
    if (isFresh()) await this.putFetched(window.app, openedAt + FRESH_MS);
  }

  /** Puts a fetched build in place before `until`. The command looks at the time once more, since a busy disk can hold it up. */
  private async putFetched(version: string | null, until: number): Promise<void> {
    if (this.better(await this.look(), version)?.is !== 'here') return;
    const stop = await this.do(['--saved', '--version', version!, '--until', String(until)], () => this.now() < until && !this.kept().leaving);
    // One that turned out damaged is fetched again, and one that came too late waits for the next start of T3.
    if (stop && !['none', 'late'].includes(stop.why)) this.fail(stop.words, true);
  }

  /** Fetches the builds for the version that runs and the next one. Says nothing when that fails: it tries again. */
  private async fetchMissing(always = false): Promise<void> {
    const look = await this.look();
    const kept = this.kept();
    // A window that cannot tell Dusk, such as one without a sign-in, leaves the version that this computer names.
    const versions = [...new Set([this.versionNow(look, kept, true), kept.window?.next].filter((one) => one != null))];
    const has = (builds: readonly Build[], version: string) => (newest(builds, version) ?? 0) >= (newest(look.newest, version) ?? 1);
    const isMissing = versions.some((version) => !has(look.fetched, version)
      && !(look.inPlace?.version === version && (look.inPlace.n === null || has([{ version, n: look.inPlace.n }], version))));
    // Fetched, and cut off before it was unpacked: that would take its time once T3 opens.
    const waits = look.fetched.filter((one) => versions.includes(one.version) && this.better(look, one.version)?.is === 'here');
    const isStillPacked = waits.length > 0 && !waits.some((one) => one.version === look.prepared?.version && one.n === look.prepared.n);
    if (!versions.length || (!isMissing && !isStillPacked && !always)) return;
    // Two reloads of T3's window ask once. A version that T3 only just named is asked for at once.
    const { askedAt = -Infinity } = this.kept();
    const named = versions.join();
    if (!always && this.askedFor === named && this.now() - askedAt < 60_000) return;
    this.askedFor = named;
    this.keep({ askedAt: this.now() });
    await this.do(['--ahead', versions.join(',')]);
  }
  private askedFor = '';

  // ---- By itself ----

  start(): void {
    if (!this.deps.timers) return;
    this.timers.push(setInterval(() => void this.lookAgain().catch(() => {}), MISSING_MS).unref());
    if (this.kept().leaving) this.waitForLeaving();
    // One that was cut off by a restart goes on.
    void (this.kept().wanted ? this.lookAgain() : this.nameAddress()).catch(() => {});
  }

  private hasFolder = () => fs.existsSync(path.join(this.deps.home ?? os.homedir(), `.${BRAND.name.toLowerCase()}-inside-t3`));

  /** This Dusk can listen at another address since it last ran, and T3's window would ask at the old one. */
  async nameAddress(): Promise<void> {
    const { own, window } = this.kept();
    if ((own || window) && this.hasFolder() && (await this.look()).inPlace?.key) await this.do(['--address']);
  }

  /** Asks GitHub only while a person has set this up and T3 uses it, or waits for the first build. */
  async lookAgain(): Promise<void> {
    const kept = this.kept();
    if (kept.leaving || this.setting) return;
    if (!kept.wanted && !this.hasFolder()) return;
    const look = await this.look();
    if (kept.wanted) {
      if (!look.inPlace) return this.setUp(true);
      // Somebody ran the command in a terminal meanwhile.
      this.keep({ wanted: false });
    }
    if (!look.inPlace?.key || !this.uses(look, kept).is) return;
    await this.fetchMissing(this.now() - (kept.askedAt ?? 0) >= BETTER_MS);
  }

  // ---- Taking it away ----

  /** Notes that the person wants it gone. It goes once T3 no longer uses it. */
  async leave(leaving: boolean): Promise<void> {
    this.fail(null);
    this.keep({ leaving, wanted: false });
    const look = await this.look();
    if (!leaving) return;
    const { is, tells } = this.uses(look, this.kept());
    if (!look.inPlace || (tells && !is)) await this.takeAwaySoon();
    else if (tells) this.waitForLeaving();
  }

  private waitForLeaving(): void {
    if (!this.deps.timers || this.leavingTimer) return;
    this.leavingTimer = setInterval(() => {
      if (!this.kept().leaving || this.problem) this.stopWaiting();
      // T3's own file says it. The command is only asked once there is something to do.
      else if (!this.folder || usesFrontend(this.deps.t3DataDir, this.folder) === false) void this.state().catch(() => {});
    }, LEAVING_MS).unref();
  }
  private stopWaiting(): void {
    if (this.leavingTimer) clearInterval(this.leavingTimer);
    this.leavingTimer = null;
  }

  /** The files only go once the person has read what to do in T3 first. */
  isLeaving = (): boolean => Boolean(this.kept().leaving);

  /** Takes it away, and answers before it is done when another run of the command is in the way. */
  async takeAwaySoon(): Promise<void> {
    await Promise.race([this.takeAway(), sleep(this.deps.graceMs ?? 3_000, undefined, { ref: false })]);
  }

  private going: Promise<void> | null = null;
  takeAway(): Promise<void> {
    this.going ??= (async () => {
      let isWanted = true;
      const stop = await this.do(['--take-away'], () => (isWanted = Boolean(this.kept().leaving)));
      // The person chose "Keep it" while this waited.
      if (!isWanted || this.closed) return;
      this.fail(stop?.words ?? null);
      if (stop) return;
      this.deps.store.deleteMeta(META);
      this.askedFor = '';
      this.stopWaiting();
      this.audit('inside_t3_removed', `${BRAND.name} was taken out of T3's window`);
    })().catch((err: Error) => this.fail(err.message)).finally(() => { this.going = null; });
    return this.going;
  }

  private audit(action: string, summary: string): void {
    if (!this.closed) this.deps.store.recordAudit({ action, targetType: 'inside_t3', targetId: 'interface', summary, detail: null });
  }

  close(): void {
    this.closed = true;
    for (const timer of this.timers) clearInterval(timer);
    this.stopWaiting();
  }
}
