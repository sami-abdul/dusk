import type { DatabaseSync, StatementSync } from 'node:sqlite';

/** How many prepared statements are kept. A query with a list of IDs in it is a new one for each length. */
const STATEMENTS_KEPT = 300;

/**
 * Keeps prepared statements by their text. Compiling a small query costs about ten times what running
 * it does, and a machine's stream runs the same few for every thread that changes. Callers run a
 * statement to its end at once, with `get`, `all` or `run`, so none is half read when it is asked for
 * again.
 */
export function keepStatements(db: DatabaseSync): void {
  const kept = new Map<string, StatementSync>();
  const prepare = db.prepare.bind(db);
  db.prepare = (sql: string) => {
    // A closed database answers for itself, as it did before.
    let statement = db.isOpen ? kept.get(sql) : undefined;
    if (statement) kept.delete(sql);
    else statement = prepare(sql);
    // The one used last goes to the end, so the first is the one to let go.
    kept.set(sql, statement);
    if (kept.size > STATEMENTS_KEPT) kept.delete(kept.keys().next().value!);
    return statement;
  };
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) freeze(inner);
  }
  return value;
}

/** Rows kept from one table before those no list named last are let go. */
const ROWS_KEPT = 3000;

/**
 * The rows of one table, read and parsed once and kept until they change. A trigger notes each write
 * on this connection, whichever function makes it, so no new one can forget to say so. A write by
 * another process shows in `PRAGMA data_version` and drops everything.
 *
 * Rows are handed out as they are kept, and frozen: whoever wants another version makes a copy. A row
 * that did not change is the same object each time, so what is worked out from it can be kept too.
 */
export class KeptRows<T extends object> {
  private readonly rows = new Map<string, T>();
  private version: unknown = null;

  constructor(
    private readonly db: DatabaseSync,
    private readonly table: string,
    private readonly parse: (row: Record<string, unknown>) => T
  ) {
    const written = `${table}_row_written`;
    db.function(written, (id) => {
      this.rows.delete(String(id));
      return null;
    });
    db.exec(`
      CREATE TEMP TRIGGER ${table}_row_added AFTER INSERT ON main.${table} BEGIN SELECT ${written}(NEW.id); END;
      CREATE TEMP TRIGGER ${table}_row_edited AFTER UPDATE ON main.${table}
        BEGIN SELECT ${written}(OLD.id), ${written}(NEW.id); END;
      CREATE TEMP TRIGGER ${table}_row_removed AFTER DELETE ON main.${table} BEGIN SELECT ${written}(OLD.id); END;
    `);
  }

  /** The rows with these IDs, in this order. An ID without a row is left out. */
  list(ids: readonly string[]): T[] {
    const { data_version: version } = this.db.prepare('PRAGMA data_version').get() as { data_version: unknown };
    if (version !== this.version) {
      this.version = version;
      this.rows.clear();
    }
    // A row read inside a transaction may be rolled back, which no trigger says, so it is not kept.
    const keep = !this.db.isTransaction;
    const read = this.db.prepare(`SELECT * FROM ${this.table} WHERE id = ?`);
    const listed: T[] = [];
    for (const id of ids) {
      let row = this.rows.get(id);
      if (!row) {
        const stored = read.get(id) as Record<string, unknown> | undefined;
        if (!stored) continue;
        row = freeze(this.parse(stored));
        if (keep) this.rows.set(id, row);
      }
      listed.push(row);
    }
    if (this.rows.size > ROWS_KEPT) {
      const last = new Set(ids);
      for (const id of this.rows.keys()) if (!last.has(id)) this.rows.delete(id);
    }
    return listed;
  }
}
