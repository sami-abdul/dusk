/** Install, update, a failed update, back, move and remove, all under this Mac's launchd. */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { installNodeFromItsSite } from '../lib/node.mjs';
import { check } from '../lib/report.mjs';

export const title = 'The commands for installing, updating, moving and removing';

export default async function run(report, { repo, out, temp }) {
  const node = 'Node.js from the installer on its site';
  await report.point(node, () => installNodeFromItsSite(temp));
  await report.point('Every step of scripts/ci/try-commands.mjs', () => {
    const { status, stdout, stderr } = spawnSync('node', ['scripts/ci/try-commands.mjs', path.join(out, 'commands')], {
      cwd: repo, encoding: 'utf8', env: { ...process.env, PATH: `/usr/local/bin:${process.env.PATH}` },
    });
    check(status === 0, `${stdout}${stderr}`);
    return stdout;
  }, { needs: node });
}
