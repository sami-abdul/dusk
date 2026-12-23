/** One command the way launchd starts a login service: no Terminal around it, and only the environment given. */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { sleep } from './terminal.mjs';

const xml = (text) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Returns what it printed and how it ended. `status` is null when it still runs after `seconds`. */
export async function fromLaunchd(command, { temp, env = {}, seconds = 30 }) {
  const label = `dusk-mac-check-${process.hrtime.bigint()}`;
  const file = path.join(temp, `${label}.plist`);
  const printed = path.join(temp, `${label}.txt`);
  const list = (items) => items.map((item) => `<string>${xml(item)}</string>`).join('');
  fs.writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${list(command)}</array>
<key>EnvironmentVariables</key><dict>${Object.entries(env).map(([key, value]) => `<key>${xml(key)}</key>${list([value])}`).join('')}</dict>
<key>RunAtLoad</key><true/><key>StandardOutPath</key><string>${xml(printed)}</string><key>StandardErrorPath</key><string>${xml(printed)}</string></dict></plist>`);
  const domain = `gui/${process.getuid()}`;
  execFileSync('launchctl', ['bootstrap', domain, file]);
  let status = null;
  for (const until = Date.now() + seconds * 1000; Date.now() < until && status === null; await sleep(200)) {
    const { stdout } = spawnSync('launchctl', ['print', `${domain}/${label}`], { encoding: 'utf8' });
    const ended = /last exit code = (\d+)/.exec(stdout);
    if (ended) status = Number(ended[1]);
  }
  spawnSync('launchctl', ['bootout', `${domain}/${label}`]);
  return { status, output: fs.existsSync(printed) ? fs.readFileSync(printed, 'utf8').trim() : '' };
}
