/**
 * Looks at what Dusk shows twice a second. Once a thread or a card is there it must not go away, not
 * for a moment, unless something in T3 or a person changed it.
 *
 * Meanwhile T3's list is opened once a minute on every machine, as T3's own page does. T3 then reads its
 * repositories again and sends everybody a list without threads, which Dusk once took for "no threads".
 * A restart of T3 ends that, so a part with restarts goes without it.
 */
import { APP } from '../../lib/product.mjs';
import { check } from '../../mac-check/lib/report.mjs';
import { label, sleep } from '../../t3-rig/lib/rig.mjs';
import { seconds } from './scene.mjs';

/** T3 reads them at most once a minute. */
const LIST_OPENS_EVERY = 62_000;

export class Watch {
  constructor(scene) {
    this.scene = scene;
    this.looks = 0;
    this.gaps = [];
    /** What is gone now, and since when. */
    this.missing = new Map();
    /** The threads that were right since Dusk started. */
    this.right = new Set();
    this.stops = [];
    /** How often T3 told of its repositories, by machine. */
    this.lists = {};
  }

  async start({ lists = true } = {}) {
    this.from = Date.now();
    if (lists) for (const machine of this.scene.rig.machines) await this.#openLists(machine);
    this.loop = this.#look();
    return this;
  }

  async #openLists(machine) {
    const client = await this.scene.rig.client(machine);
    this.lists[machine] = 0;
    this.stops.push(client.subscribe('orchestration.subscribeShell', {}, (item) => {
      if (item.resolvedRepositoryIdentityRoots) this.lists[machine]++;
    }));
    const timer = setInterval(() => client.list().catch(() => undefined), LIST_OPENS_EVERY);
    this.stops.push(() => clearInterval(timer));
  }

  async #look() {
    const { scene } = this;
    let starts = scene.starts;
    while (!this.over) {
      const at = Date.now();
      const look = scene.running ? await scene.look().catch((error) => error) : null;
      // Dusk stopped or started during the look, so it says nothing.
      if (starts !== scene.starts) this.right.clear();
      if (look && scene.running && starts === scene.starts) this.#note(at, look);
      starts = scene.starts;
      await sleep(Math.max(50, 500 - (Date.now() - at)));
    }
  }

  #note(at, look) {
    this.looks++;
    const faults = new Set();
    if (look instanceof Error) faults.add(`${APP} does not answer: ${look.message}`);
    else {
      for (const [title, { shows }] of this.scene.threads) {
        const wrong = shows ? this.scene.wrong(title, look) : [];
        if (!shows) this.right.delete(title);
        else if (!wrong.length) this.right.add(title);
        else if (this.right.has(title)) wrong.forEach((one) => faults.add(one));
      }
    }
    for (const [fault, since] of this.missing) if (!faults.has(fault)) this.#gap(fault, since, at);
    for (const fault of faults) if (!this.missing.has(fault)) this.missing.set(fault, at);
  }

  #gap(fault, since, until) {
    this.missing.delete(fault);
    this.gaps.push(`${((since - this.from) / 1000).toFixed(0)} s after the start and for ${((until - since) / 1000).toFixed(1)} s: ${fault}`);
  }

  /** Throws with what went away since the last time this was asked. */
  nothingWentAway() {
    for (const [fault, since] of this.missing) this.#gap(fault, since, Date.now());
    const gaps = this.gaps.splice(0);
    check(!gaps.length, `${gaps.length} times something was gone:\n${gaps.slice(0, 20).join('\n')}`);
  }

  /** Ends the watch and says what it did. */
  async end() {
    this.over = true;
    await this.loop;
    this.stops.forEach((stop) => stop());
    check(seconds(this.from) < 130 || Object.values(this.lists).every(Boolean), 'T3 never told of its repositories, so this watch shows less than it says.');
    const lists = Object.entries(this.lists).map(([machine, count]) => `${count} on ${label(machine)}`).join(' and ');
    return `${this.looks} looks in ${(seconds(this.from) / 60).toFixed(1)} minutes. T3 told of its repositories ${lists}`;
  }
}
