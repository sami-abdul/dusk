import { isValidThreadId } from '../actions/t3-dispatch.js';
import type { Store } from '../db.js';

const KEY = 'flow_threads';

/** When a thread first counted as the person's. Only the first list has a quiet past. */
export class FlowThreads {
  private named: Map<string, number>;
  private first: boolean;

  static load(store: Store, configured: boolean): FlowThreads | undefined {
    const saved = store.getMeta(KEY);
    return configured || saved !== null ? new FlowThreads(saved) : undefined;
  }

  private constructor(saved: string | null) {
    this.first = saved === null;
    this.named = new Map(saved ? JSON.parse(saved) : []);
  }

  has(id: string): boolean { return this.named.has(id); }

  /** Even an empty first list counts. Later files can add threads but never take one away. */
  add(store: Store, threads: readonly { id: string }[]): string[] {
    const added = [...new Set(threads.map(({ id }) => id))].filter((id) => isValidThreadId(id) && !this.has(id));
    if (this.first || added.length) {
      const until = this.first ? Date.now() : 0;
      const next = new Map(this.named);
      for (const id of added) next.set(id, until);
      store.setMeta(KEY, JSON.stringify([...next]));
      this.named = next;
      this.first = false;
    }
    return added;
  }

  /** Only what would have stayed out without the list. A day still to come can alert on its day. */
  quietPast(id: string, asked: number, otherwiseFrom: number) {
    const until = this.named.get(id);
    return until && asked <= until && asked < otherwiseFrom ? { flowQuietUntil: until } : undefined;
  }

  get size(): number { return this.named.size; }
  ids(): Iterable<string> { return this.named.keys(); }
}
