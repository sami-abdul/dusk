/** The whole test suite on a Mac, as `pnpm test` runs it. Every failing test is a point of its own. */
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
  const command = (name, args, options = {}) => {
    const { status, stdout, stderr } = spawnSync(name, args, { cwd: repo, env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...options });
    const text = `${stdout ?? ''}${stderr ?? ''}`;
    return { status, text };
  };
  const passes = (name, args) => {
    const { status, text } = command(name, args);
    fs.writeFileSync(path.join(out, `${args.join('-').replace(/[^a-z0-9]+/gi, '-').slice(0, 60)}.txt`), text);
    check(status === 0, `ended with ${status}\n${text.trim().split('\n').slice(-40).join('\n')}`);
  };

  await report.point('Node.js from the installer on its site', () => installNodeFromItsSite(temp));
  await report.point('pnpm and the packages', () => {
    passes('npm', ['install', '-g', '--prefix', pnpmHome, 'pnpm@10']);
    passes('pnpm', ['install', '--frozen-lockfile']);
  });
  await report.point('pnpm typecheck', () => passes('pnpm', ['typecheck']), { needs: 'pnpm and the packages' });
  for (const folder of ['packages/shared', 'server', 'web']) {
    const name = `Tests in ${folder}`;
    const file = path.join(out, `${path.basename(folder)}.json`);
    let failing = [];
    await report.point(name, () => {
      const { text } = command('./node_modules/.bin/vitest', ['run', '--reporter=default', '--reporter=json', `--outputFile.json=${file}`], {
        cwd: path.join(repo, folder),
      });
      fs.writeFileSync(path.join(out, `${path.basename(folder)}.txt`), text);
      const result = JSON.parse(fs.readFileSync(file, 'utf8'));
      failing = result.testResults.flatMap((suite) => {
        const where = path.relative(repo, suite.name);
        const tests = suite.assertionResults.filter((test) => test.status === 'failed');
        if (suite.status === 'failed' && tests.length === 0) return [{ where, name: 'the file itself', message: suite.message }];
        return tests.map((test) => ({ where, name: test.fullName, message: test.failureMessages.join('\n') }));
      });
      const summary = `${result.numPassedTests} of ${result.numTotalTests} passed, ${result.numPendingTests} skipped`;
      check(failing.length === 0 && result.success, `${summary}. Failing:\n${failing.map((test) => `${test.where}: ${test.name}`).join('\n')}`);
      return summary;
    }, { needs: 'pnpm and the packages' });
    for (const test of failing) {
      await report.point(`${test.where}: ${test.name}`, () => {
        throw new Error(test.message.split('\n').slice(0, 14).join('\n'));
      });
    }
  }
  await report.point('pnpm build', () => passes('pnpm', ['build']), { needs: 'pnpm and the packages' });
}
