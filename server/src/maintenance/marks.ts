import { withoutLinksAndKeys } from '../services/automation-llm.js';
import type { Mark, Named, Thing } from './hand.js';

/** A longer name is known by how it begins, because a plan may cut it. */
const NAME_CHARS = 60;
const plain = (text: string) => withoutLinksAndKeys(text).replace(/\s+/g, ' ').trim().toLowerCase();

/** Text that others wrote cannot make up an ID, because each question counts anew and the server knows what it gave out. */
export class Marks {
  private readonly byThing = new Map<string, string>();
  private readonly byId = new Map<string, Named>();
  private readonly counts = new Map<string, number>();

  readonly mark: Mark = (thing) => {
    const key = JSON.stringify([thing.kind, thing.within ?? null, thing.id]);
    const known = this.byThing.get(key);
    if (known) return known;
    const letter = thing.kind[0];
    const count = (this.counts.get(letter) ?? 0) + 1;
    this.counts.set(letter, count);
    this.byThing.set(key, `${letter}${count}`);
    this.byId.set(`${letter}${count}`, thing);
    return `${letter}${count}`;
  };

  /** What a short ID stands for, or null for one that this question did not show. */
  of(id: string): Named | null {
    return this.byId.get(id.trim().toLowerCase()) ?? null;
  }

  /** The short ID of a thing that the question showed already. Null for one that is gone, or that no plan may read. */
  has({ kind, id, within }: Thing): string | null {
    return this.byThing.get(JSON.stringify([kind, within ?? null, id])) ?? null;
  }

  /** The things of the question whose names stand in a text. */
  named(text: string): Named[] {
    const all = plain(text);
    return [...this.byId.values()].flatMap(({ kind, id, within, name }) => {
      const start = plain(name).slice(0, NAME_CHARS).trim();
      return start && all.includes(start) ? [{ kind, id, ...(within && { within }), name }] : [];
    });
  }
}
