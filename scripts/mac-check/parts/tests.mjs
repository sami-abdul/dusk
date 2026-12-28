/** The type check, every test and the build on a Mac, with each failing test by name. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pnpmFor } from '../lib/app.mjs';
import { installNodeFromItsSite } from '../lib/node.mjs';
import { check } from '../lib/report.mjs';

export const title = 'Every test of the suite';

export default async function run(report, { repo, out, temp }) {
  // The Node.js a stranger gets today, not the one this machine came with.
  const env = { ...process.env, PATH: `${path.join(temp, 'pnpm', 'bin')}:/usr/local/bin:${process.env.PATH}` };
  const command = (name, ...args) => {
    const { status, stdout, stderr } = spawnSync(name, args, { cwd: repo, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return { status, output: `${stdout ?? ''}${stderr ?? ''}`.trim() };
  };

  await report.point('Node.js from the installer on its site', () => installNodeFromItsSite(temp));
  await report.point('pnpm and the packages', () => {
    pnpmFor(temp, env);
    const { status, output } = command('pnpm', 'install', '--frozen-lockfile');
    check(status === 0, `pnpm ended with ${status}\n${output.split('\n').slice(-40).join('\n')}`);
  });
  // Run as on GitHub's Linux machines: a test that fails gets a second try, since some have a time limit.
  // A slow Mac can take over 20 minutes for the server suite. Report progress between the same three shares as Linux.
  for (const [part, name] of [
    ['types', 'pnpm typecheck'], ['packages/shared', 'Tests in packages/shared'],
    ['server:1/3', 'Tests in server, 1 of 3'], ['server:2/3', 'Tests in server, 2 of 3'], ['server:3/3', 'Tests in server, 3 of 3'],
    ['web', 'Tests in web'], ['build', 'pnpm build'],
  ]) {
    await report.point(name, () => {
      const { output } = command('node', 'scripts/ci/run-part.mjs', out, part);
      const file = path.join(out, `${part.replace(/[^a-z0-9]+/gi, '-')}.json`);
      check(fs.existsSync(file), `There is no result.\n${output.split('\n').slice(-40).join('\n')}`);
      check(JSON.parse(fs.readFileSync(file, 'utf8')).ok, output);
      return output;
    }, { needs: 'pnpm and the packages' });
  }
}
