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

/** The rows of a list by their IDs, or null for anything that is not a list of rows with IDs of their own. */
function byId(value: unknown): Map<string, Row> | null {
  if (!Array.isArray(value)) return null;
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

/** Whether both read the same once they are sent. */
const same = (a: unknown, b: unknown) => a === b || textOf(a) === textOf(b);

function sameList(before: unknown[], after: unknown[]): boolean {
  return before.length === after.length && after.every((row, at) => row === before[at]);
}

/**
 * `after` with the rows and fields of `before` wherever they say the same. What did not change is
 * then the same object in both, and `changesBetween` has nothing left to compare.
 */
export function keepUnchanged<S extends object>(before: S, after: S): S {
  const old = before as Record<string, unknown>;
  const kept: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(after)) {
    const rows = byId(value) && byId(old[name]);
    if (!rows) {
      kept[name] = same(old[name], value) ? old[name] : value;
      continue;
    }
    const list = (value as Row[]).map((row) => {
      const was = rows.get(row.id);
      return was && same(was, row) ? was : row;
    });
    kept[name] = sameList(old[name] as unknown[], list) ? old[name] : list;
  }
  return kept as S;
}

function listChanges(before: Map<string, Row>, after: Map<string, Row>): ListChanges {
  const put: ListChanges['put'] = [];
  const stayed: string[] = [];
  let at = 0;
  for (const [id, row] of after) {
    if (before.get(id) === row) stayed.push(id);
    else put.push([at, row]);
    at += 1;
  }
  const gone = [...before.keys()].filter((id) => !after.has(id));
  const left = [...before].filter(([id, row]) => after.get(id) === row).map(([id]) => id);
  return {
    put,
    ...(gone.length > 0 ? { gone } : {}),
    ...(sameList(left, stayed) ? {} : { order: [...after.keys()] }),
  };
}

/** What leads from `before` to `after`, which came from `keepUnchanged`. Null when either has no name. */
export function changesBetween<S extends Named>(before: S, after: S): StateChanges | null {
  const from = stateName(before);
  const to = stateName(after);
  if (!from || !to) return null;
  const old = before as Record<string, unknown>;
  const fields: Record<string, unknown> = {};
  const lists: Record<string, ListChanges> = {};
  for (const [name, value] of Object.entries(after)) {
    if (value === old[name]) continue;
    const [was, is] = [byId(old[name]), byId(value)];
    if (was && is && was.size > 0 && is.size > 0) lists[name] = listChanges(was, is);
    else fields[name] = value;
  }
  const gone = Object.keys(old).filter((name) => old[name] !== undefined && (after as Record<string, unknown>)[name] === undefined);
  return { from, to, fields, lists, ...(gone.length > 0 ? { gone } : {}) };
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
