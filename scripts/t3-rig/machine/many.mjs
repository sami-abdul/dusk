// Fills a machine's list with thousands of threads, as T3 has after months of work. T3 itself makes
// one family of each kind first: a thread with its subagents, runs and messages. This copies their
// rows in the machine's own data while T3 is stopped, with new IDs, older dates and other titles.
// T3's own triggers keep its counts and its search in step.
import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const { count, families, titles } = JSON.parse(process.argv[2]);
const db = new DatabaseSync(`${process.env.HOME}/.t3/userdata/statev2.sqlite`);
const PREFIX = 'orchestration_v2_projection_';
const FIRST = ['threads', 'runs', 'run_attempts', 'nodes', 'messages', 'turn_items'].map((name) => PREFIX + name);
const tables = db.prepare(`select name from sqlite_master where type = 'table' and name like '${PREFIX}%'`).all().map((row) => row.name)
  .concat('orchestration_v2_turn_item_positions')
  // T3's triggers fill these.
  .filter((name) => !/_(counts|buckets)$/.test(name))
  .map((name) => ({ name, columns: db.prepare(`pragma table_info("${name}")`).all().map((column) => column.name) }))
  // What passes from a subagent to its parent names two threads.
  .map((table) => ({ ...table, owner: ['thread_id', 'source_thread_id'].find((column) => table.columns.includes(column)) }))
  .filter(({ owner }) => owner)
  .sort((a, b) => (FIRST.indexOf(a.name) + 1 || 99) - (FIRST.indexOf(b.name) + 1 || 99));

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** The other kind of ID T3 makes: 16 random bytes in base64, such as jl34AtysC20n59iJH3PFKP. */
const SHORT = /^(?=.*[A-Z0-9])[\w-]{22}$/;
const DATE = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g;
const KEEP = new Set(['project_id', 'provider_instance_id']);

/** Every row of a family as one text, cut where an ID, a date or the title stands. */
function template(root) {
  const ids = db.prepare(`select thread_id from ${PREFIX}threads where thread_id = ? or json_extract(payload_json, '$.lineage.rootThreadId') = ?`).all(root, root).map((row) => row.thread_id);
  const rows = tables.flatMap(({ name, owner }) => ids.flatMap((id) => db.prepare(`select * from "${name}" where ${owner} = ?`).all(id).map((row) => ({ name, row }))));
  const known = new Set();
  for (const { row } of rows) {
    for (const [column, value] of Object.entries(row)) {
      if (!column.endsWith('_id') || KEEP.has(column) || typeof value !== 'string') continue;
      // T3 puts IDs into IDs, encoded once for each level.
      for (const part of value.split(/:|%(?:25)*3A/)) if (UUID.test(part) || SHORT.test(part)) known.add(part);
    }
  }
  const { title, project_id: project } = db.prepare(`select title, project_id from ${PREFIX}threads where thread_id = ?`).get(root);
  known.delete(project);
  const text = JSON.stringify(rows.map(({ name, row }) => [name, row]));
  const cut = new RegExp([...known, DATE.source, title.replace(/[^\w ]/g, '\\$&')].join('|'), 'g');
  const parts = [];
  let at = 0;
  for (const found of text.matchAll(cut)) {
    parts.push(text.slice(at, found.index), found[0]);
    at = found.index + found[0].length;
  }
  return { parts, end: text.slice(at), known, title, size: ids.length };
}

function copy({ parts, end, known, title }, name, back) {
  const fresh = new Map([...known].map((id) => [id, UUID.test(id) ? randomUUID() : randomBytes(16).toString('base64url')]));
  let text = '';
  for (let i = 0; i < parts.length; i += 2) {
    const found = parts[i + 1];
    text += parts[i] + (fresh.get(found) ?? (found === title ? name : new Date(Date.parse(found) - back).toISOString()));
  }
  return JSON.parse(text + end);
}

const insert = new Map(tables.map(({ name, columns }) => [name, db.prepare(`insert into "${name}" (${columns.map((column) => `"${column}"`).join(', ')}) values (${columns.map(() => '?').join(', ')})`)]));
const columnsOf = new Map(tables.map(({ name, columns }) => [name, columns]));
const HOUR = 3_600_000;
db.exec('pragma synchronous = off');
// Room for all of it. With SQLite's own two megabytes the disk does most of the work.
db.exec('pragma cache_size = -600000');
db.exec('begin');
let made = 0;
for (const { root, share, days } of families) {
  const one = template(root);
  const until = Math.round(count * share);
  for (let own = 0; own + one.size <= until; own += one.size) {
    const n = made + own;
    const rows = copy(one, `${titles[n % titles.length]} ${n + 1}`, HOUR + Math.floor(Math.random() * days * 24 * HOUR));
    for (const [name, row] of rows) insert.get(name).run(...columnsOf.get(name).map((column) => row[column]));
  }
  made += until;
}
db.exec('commit');
db.exec('pragma wal_checkpoint(truncate)');
console.log(db.prepare(`select count(*) as n from ${PREFIX}threads`).get().n);
