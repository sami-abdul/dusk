/** Tries a version while the other one still runs, on a copy of the inbox. */
import fs from 'node:fs';
import path from 'node:path';
import { run, tail } from './shell.mjs';
import { step, Stop } from './talk.mjs';
import { currentVersion, removeFolder } from './versions.mjs';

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
      if (copy) await copyInbox(p.inbox, copy);
      if (first) fs.mkdirSync(p.data, { recursive: true, mode: 0o700 });
      const env = { ...process.env, ...(first?.port && { COMMAND_INBOX_PORT: String(first.port) }) };
      const out = await run(process.execPath, [path.join(folder, 'scripts', 'lib', 'try-version.mjs'), copy, first ? 'to-start' : ''], { cwd: folder, env });
      return JSON.parse(out.trim().split('\n').at(-1));
    });
  } catch (err) {
    // An install that is run again tries the version in place, and that one has to stay.
    if (path.basename(folder) !== currentVersion(p)) removeFolder(folder);
    throw err instanceof Stop ? err : new Stop(`This version does not work here, so nothing was changed. The last lines were:\n${tail(err.output ?? err.message)}`);
  } finally {
    fs.rmSync(trial, { recursive: true, force: true });
  }
}
