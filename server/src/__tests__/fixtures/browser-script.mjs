/*
 * A script with a browser, for temp-folder.test.ts to end. Its arguments say what else it does: open a
 * `folder` as the made-up inbox has one, with a `server` that works there, `break` or `close` everything.
 * Otherwise it waits.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { openBrowser } from '../../../../scripts/lib/synthetic-app.mjs';
import { tempFolder } from '../../../../scripts/lib/temp-folder.mjs';

const does = (word) => process.argv.includes(word);

const folder = does('folder') && tempFolder('ci-e2e-');
const browser = await openBrowser();
// A server that is busy when the script goes, and writes to the folder half a second later.
const busy = `process.on('disconnect', () => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  require('fs').mkdirSync(process.argv[1] + '/data', { recursive: true });
  process.exit();
})`;
const server = does('server') && spawn(process.execPath, ['-e', busy, folder.dir], { stdio: ['ignore', 'ignore', 'inherit', 'ipc', folder.line] });
console.log('open');

if (does('break')) throw new Error('broken on purpose');
if (does('close')) {
  if (server) server.kill();
  await browser.close();
  await folder.remove();
  console.log(`left: ${fs.readdirSync(os.tmpdir()).join(' ')}`);
} else {
  setInterval(() => {}, 1000);
}
