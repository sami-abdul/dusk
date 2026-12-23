/** Stands in for pnpm: "installs" nothing and "builds" by copying. A file `fails-to-build` makes the build fail. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const [action] = process.argv.slice(2);
const stamp = (step) => execFileSync(process.execPath, ['scripts/build-stamp.mjs', step], { stdio: 'inherit' });

if (action === '--version') console.log('10.0.0');
if (action === 'install') {
  if (fs.existsSync('fails-to-install')) {
    console.error('ERR_PNPM_META_FETCH_FAIL  GET https://registry.example/zod: getaddrinfo ENOTFOUND registry.example');
    process.exit(1);
  }
  for (const part of ['.', 'packages/shared', 'server', 'web']) fs.mkdirSync(`${part}/node_modules`, { recursive: true });
}
if (action === 'build') {
  stamp('begin');
  if (fs.existsSync('waits-in-the-build')) await new Promise((resolve) => setTimeout(resolve, 60_000));
  if (fs.existsSync('fails-to-build')) {
    console.error("src/index.ts(1,1): error TS1005: ';' expected.");
    process.exit(2);
  }
  fs.cpSync('server/src', 'server/dist', { recursive: true });
  fs.cpSync('web/src', 'web/dist', { recursive: true });
  fs.cpSync('packages/shared/src/brand.ts', 'packages/shared/dist/brand.js');
  stamp('done');
}
