/** The type check, every test and the build on a Mac. Every failing test is a point of its own. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { installNodeFromItsSite } from '../lib/node.mjs';
import { check } from '../lib/report.mjs';

export const title = 'Every test of the suite';

export default async function run(report, { repo, out, temp }) {
  const pnpmHome = path.join(temp, 'pnpm');
  // The Node.js a stranger gets today, not the one this machine came with.
  const env = { ...process.env, PATH: `${path.join(pnpmHome, 'bin')}:/usr/local/bin:${process.env.PATH}` };
  const command = (name, ...args) => {
    const { status, stdout, stderr } = spawnSync(name, args, { cwd: repo, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return { status, output: `${stdout ?? ''}${stderr ?? ''}`.trim() };
  };

  await report.point('Node.js from the installer on its site', () => installNodeFromItsSite(temp));
  await report.point('pnpm and the packages', () => {
    for (const args of [['npm', 'install', '-g', '--prefix', pnpmHome, 'pnpm@10'], ['pnpm', 'install', '--frozen-lockfile']]) {
      const { status, output } = command(...args);
      check(status === 0, `${args[0]} ended with ${status}\n${output.split('\n').slice(-40).join('\n')}`);
    }
  });
  // Run as on GitHub's Linux machines: a test that fails gets a second try, since some have a time limit.
  for (const [part, name] of [['types', 'pnpm typecheck'], ['packages/shared', 'Tests in packages/shared'], ['server', 'Tests in server'], ['web', 'Tests in web'], ['build', 'pnpm build']]) {
    let failed = [];
    await report.point(name, () => {
      const { output } = command('node', 'scripts/ci/run-part.mjs', out, part);
      const file = path.join(out, `${part.replace(/[^a-z]+/g, '-')}.json`);
      check(fs.existsSync(file), `There is no result.\n${output.split('\n').slice(-40).join('\n')}`);
      const result = JSON.parse(fs.readFileSync(file, 'utf8'));
      failed = result.failed ?? [];
      check(result.ok, output);
      return output;
    }, { needs: 'pnpm and the packages' });
    for (const test of failed) {
      await report.point(`${test.where}: ${test.name}`, () => {
        throw new Error(test.message);
      });
    }
  }
}
