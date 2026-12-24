/** Tries a version while the other one still runs, on a copy of the inbox. */
import fs from 'node:fs';
import path from 'node:path';
import { command } from './product.mjs';
import { run, tail } from './shell.mjs';
import { step, Stop } from './talk.mjs';
import { currentVersion, readState, removeFolder } from './versions.mjs';

/** Copies an inbox while a server writes to it. In one step, because in several a write starts the copy over. */
export async function copyInbox(from, to) {
  const { backup, DatabaseSync } = await import('node:sqlite');
  const inbox = new DatabaseSync(from, { readOnly: true });
  try {
    await backup(inbox, to, { rate: 2 ** 31 - 1 });
  } finally {
    inbox.close();
  }
}

/** SQLite's codes for a file with faults in it, and for one that is no inbox at all. */
function explainDamage(err, p) {
  if (![11, 26].includes(err.errcode & 0xff)) throw err;
  throw new Stop(`Your inbox in ${p.data} is damaged. Nothing was changed. To begin with an empty one, or with a kept copy, run: ${command(p.root, 'start-over.sh')}`);
}

/**
 * Loads a version and opens a copy of the inbox with it. Says where it will listen. For one that is about
 * to start while no other one runs, `first` holds the port that is not in the settings yet, and the answer
 * also says what stands in the way of that start.
 */
export async function tryVersion(p, folder, first) {
  const trial = path.join(p.versions, 'trial');
  fs.rmSync(trial, { recursive: true, force: true });
  fs.mkdirSync(trial, { mode: 0o700 });
  try {
    const copy = fs.existsSync(p.inbox) ? path.join(trial, 'inbox.sqlite') : '';
    return await step(copy ? 'Trying it on a copy of your inbox' : 'Trying it', async () => {
      if (copy) await copyInbox(p.inbox, copy).catch((err) => explainDamage(err, p));
      if (first) fs.mkdirSync(p.data, { recursive: true, mode: 0o700 });
      const env = { ...process.env, ...(first?.port && { COMMAND_INBOX_PORT: String(first.port) }) };
      const out = await run(process.execPath, [path.join(folder, 'scripts', 'lib', 'try-version.mjs'), copy, first ? 'to-start' : ''], { cwd: folder, env });
      return JSON.parse(out.trim().split('\n').at(-1));
    });
  } catch (err) {
    // The version in place, which an install that is run again tries, has to stay, and so has the one to go back to.
    if (![currentVersion(p), readState(p).previous?.version].includes(path.basename(folder))) removeFolder(folder);
    throw err instanceof Stop ? err : new Stop(`This version does not work here, so nothing was changed. The last lines were:\n${tail(err.output ?? err.message)}`);
  } finally {
    fs.rmSync(trial, { recursive: true, force: true });
  }
}
