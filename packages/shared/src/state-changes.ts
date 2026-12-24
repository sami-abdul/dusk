/**
 * What changed between two states of the app, so an open page gets only that. A state is an object of
 * fields. A field that lists rows with IDs of their own is compared row by row, any other as a whole.
 */

interface Row {
  id: string;
}

export interface ListChanges {
  /** New and changed rows, each with its place in the new list. */
  put: [at: number, row: unknown][];
  gone?: string[];
  /** Every ID in its new order, when rows that did not change themselves changed places. */
  order?: string[];
}

export interface StateChanges {
  /** The state these lead on from and the one they lead to, as `stateName` names them. */
  from: string;
  to: string;
  /** Fields that are sent whole. */
  fields?: Record<string, unknown>;
  /** Fields that the new state does not have. */
  gone?: string[];
  lists?: Record<string, ListChanges>;
}

interface Named {
  serverBootId?: string;
  snapshotSeq?: number;
}

/** What server and page call a state, or null for one that a server without names sent. */
export function stateName(state: Named): string | null {
  return state.serverBootId && typeof state.snapshotSeq === 'number' ? `${state.serverBootId}:${state.snapshotSeq}` : null;
}

/** The rows of a list by their IDs, or null for an empty list and for anything without IDs of their own. */
function byId(value: unknown): Map<string, Row> | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const rows = new Map<string, Row>();
  for (const row of value as (Row | null | undefined)[]) {
    if (typeof row?.id !== 'string' || rows.has(row.id)) return null;
    rows.set(row.id, row);
  }
  return rows;
}

const texts = new WeakMap<object, string>();

function textOf(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return JSON.stringify(value);
  let text = texts.get(value);
  if (text === undefined) texts.set(value, text = JSON.stringify(value));
  return text;
}

const sameList = (a: unknown[], b: unknown[], is: (x: unknown, y: unknown) => boolean) =>
  a.length === b.length && a.every((row, at) => is(row, b[at]));

/** Whether both read the same once they are sent. */
const same = (a: unknown, b: unknown): boolean => a === b
  || (Array.isArray(a) && Array.isArray(b) ? sameList(a, b, same) : textOf(a) === textOf(b));

/** So many rows that went are remembered for each list. */
const GONE_ROWS = 500;

/** When a field changed. Each time is the number of the state that brought the change. */
class FieldLog {
  /** Rows that changed after `whole`. */
  readonly rows = new Map<string, number>();
  /** Rows that went after `whole`, in the order they went. */
  readonly gone = new Map<string, number>();
  /** When rows that did not change themselves last changed places. */
  moved = 0;
  last: number;

  /** `whole` is when all of it changed. Whoever has an older state needs the whole field. */
  constructor(public whole: number) {
    this.last = whole;
  }

  /** What leads from the list of state `at` to `list`, which is the newest. */
  since(at: number, list: Row[]): ListChanges {
    const gone = [...this.gone].filter(([, went]) => went > at).map(([id]) => id);
    return {
      put: list.flatMap((row, place): ListChanges['put'] => ((this.rows.get(row.id) ?? 0) > at ? [[place, row]] : [])),
      ...(gone.length > 0 ? { gone } : {}),
      ...(this.moved > at ? { order: list.map(({ id }) => id) } : {}),
    };
  }
}

/**
 * The newest state, and when each part of it last changed. With that, a page is led on from whichever
 * state it has, however long ago it got that, and no older state has to be kept.
 */
export class StateLog<S extends Named> {
  /** The newest state. */
  latest: S | null = null;
  /** The number of the first state, which pages can be led on from. */
  private first = 0;
  private readonly fields = new Map<string, FieldLog>();

  forget(): void {
    this.latest = null;
    this.fields.clear();
  }

  /**
   * Takes the next state. It comes back as pages get it, with the rows and fields of the one before
   * wherever they say the same. A state older than the newest gives the newest, which says all it does.
   */
  settle(state: S): S {
    const before = this.latest;
    const seq = state.snapshotSeq ?? 0;
    if (!before || !stateName(state) || state.serverBootId !== before.serverBootId) {
      this.forget();
      this.first = seq;
      return this.latest = state;
    }
    if (seq <= (before.snapshotSeq ?? 0)) return before;
    const [old, next] = [before, state] as Record<string, unknown>[];
    const kept: Record<string, unknown> = {};
    for (const name of Object.keys({ ...old, ...next })) {
      const value = this.settleField(name, old[name], next[name], seq);
      if (value !== undefined) kept[name] = value;
    }
    return this.latest = kept as S;
  }

  /** What changed since the state of this name, or null when nothing can lead on from there. */
  since(name: unknown): StateChanges | null {
    const to = this.latest && stateName(this.latest);
    if (!to || typeof name !== 'string') return null;
    const { serverBootId, snapshotSeq = 0 } = this.latest!;
    const at = Number(name.slice(serverBootId!.length + 1));
    if (name !== `${serverBootId}:${at}` || !(at >= this.first && at <= snapshotSeq)) return null;
    const changes = { from: name, to, fields: {} as Record<string, unknown>, lists: {} as Record<string, ListChanges> };
    const gone: string[] = [];
    for (const [field, log] of this.fields) {
      if (log.last <= at) continue;
      const value = (this.latest as Record<string, unknown>)[field];
      if (log.whole <= at) changes.lists[field] = log.since(at, value as Row[]);
      else if (value === undefined) gone.push(field);
      else changes.fields[field] = value;
    }
    return { ...changes, ...(gone.length > 0 ? { gone } : {}) };
  }

  private settleField(name: string, was: unknown, is: unknown, seq: number): unknown {
    if (same(was, is)) return was;
    const [before, after] = [byId(was), byId(is)];
    if (!before || !after) {
      this.fields.set(name, new FieldLog(seq));
      return is;
    }
    let log = this.fields.get(name);
    if (!log) this.fields.set(name, log = new FieldLog(0));
    log.last = seq;
    const stayed = new Set<string>();
    const list = [...after.values()].map((row) => {
      const old = before.get(row.id);
      if (old && same(old, row)) {
        stayed.add(row.id);
        return old;
      }
      log.rows.set(row.id, seq);
      log.gone.delete(row.id);
      return row;
    });
    if (!sameList([...before.keys()].filter((id) => stayed.has(id)), [...stayed], Object.is)) log.moved = seq;
    for (const id of before.keys()) {
      if (after.has(id)) continue;
      log.rows.delete(id);
      log.gone.set(id, seq);
    }
    // Whoever has a state from before the ones let go gets the list whole.
    for (const [id, went] of log.gone) {
      if (log.gone.size <= GONE_ROWS) break;
      log.gone.delete(id);
      log.whole = went;
    }
    return list;
  }
}

function withListChanges(before: Row[], { put, gone, order }: ListChanges): Row[] {
  const placed = new Map(put as [number, Row][]);
  const rows = new Map([...placed.values()].map((row) => [row.id, row]));
  if (order) {
    const old = byId(before);
    return order.flatMap((id) => rows.get(id) ?? old?.get(id) ?? []);
  }
  const left = new Set(gone);
  const stayed = before.filter((row) => !left.has(row.id) && !rows.has(row.id));
  const after: Row[] = [];
  for (let at = 0, next = 0; at < stayed.length + placed.size; at++) after.push(placed.get(at) ?? stayed[next++]);
  return after;
}

/**
 * The state that `changes` lead to. Every row and field that did not change is the same object as in
 * `before`. The caller checks that `before` is the state they lead on from.
 */
export function withChanges<S extends object>(before: S, changes: StateChanges): S {
  const after = { ...before, ...changes.fields } as Record<string, unknown>;
  for (const name of changes.gone ?? []) delete after[name];
  for (const [name, list] of Object.entries(changes.lists ?? {})) after[name] = withListChanges(after[name] as Row[], list);
  return after as S;
}

export function isStateChanges(value: unknown): value is StateChanges {
  const changes = value as StateChanges | null;
  return typeof changes === 'object' && changes !== null && typeof changes.from === 'string' && typeof changes.to === 'string';
}
