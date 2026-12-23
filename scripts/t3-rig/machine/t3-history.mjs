#!/usr/bin/env node
// A small history reader for a computer that has not the kit's, such as GitHub's: the one command of it
// that Dusk uses, `t3-history sql --json <query>`. It reads the database of the real T3 on this machine.
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';

try {
  const { values, positionals: [command, query] } = parseArgs({
    allowPositionals: true,
    options: { json: { type: 'boolean' }, db: { type: 'string' }, 'max-rows': { type: 'string' }, timeout: { type: 'string' } },
  });
  if (command !== 'sql' || !query || !values.json) throw new Error('this reader knows one command: sql --json <query>');
  const db = new DatabaseSync(values.db ?? `${process.env.HOME}/.t3/userdata/statev2.sqlite`, { readOnly: true, timeout: 2000 });
  const rows = [];
  for (const row of db.prepare(query).iterate()) if (rows.push(row) === Number(values['max-rows'] ?? 200)) break;
  console.log(JSON.stringify(rows));
  // Like the kit's: 1 says that there are no rows.
  process.exitCode = rows.length ? 0 : 1;
} catch (error) {
  console.error(`t3-history: ${error.message}`);
  process.exitCode = 2;
}
