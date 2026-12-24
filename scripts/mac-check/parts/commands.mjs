/** Install, update, a failed update, back, move and remove, all under this Mac's launchd. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { installNodeFromItsSite } from '../lib/node.mjs';
import { check } from '../lib/report.mjs';

export const title = 'The commands for installing, updating, moving and removing';

export default async function run(report, { repo, out, home, temp }) {
  const node = 'Node.js from the installer on its site';
  await report.point(node, () => installNodeFromItsSite(temp));
  const env = { ...process.env, PATH: `/usr/local/bin:${process.env.PATH}` };
  await report.point('Every step of scripts/ci/try-commands.mjs', () => {
    // A copy that the README part could not remove has the port, and a second install refuses next to it.
    for (const name of ['dusk', 'dusk-moved']) {
      const remove = path.join(home, name, 'scripts', 'remove.sh');
      if (fs.existsSync(remove)) spawnSync('sh', [remove, '--yes', '--keep-nothing'], { cwd: home, env });
    }
    const { status, stdout, stderr } = spawnSync('node', ['scripts/ci/try-commands.mjs', path.join(out, 'commands')], {
      cwd: repo, encoding: 'utf8', env,
    });
    check(status === 0, `${stdout}${stderr}`);
    return stdout;
  }, { needs: node });
}
