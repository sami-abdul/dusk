/*
 * A script with a browser, for temp-folder.test.ts to end. Its arguments say what else it does: open a
 * `folder` as the made-up inbox has one, `break` or `close` everything. Otherwise it waits.
 */
import fs from 'node:fs';
import os from 'node:os';
import { openBrowser } from '../../../../scripts/lib/synthetic-app.mjs';
import { tempFolder } from '../../../../scripts/lib/temp-folder.mjs';

const does = (word) => process.argv.includes(word);

const folder = does('folder') && tempFolder('ci-e2e-');
const browser = await openBrowser();
console.log('open');

if (does('break')) throw new Error('broken on purpose');
if (does('close')) {
  await browser.close();
  await folder.remove();
  console.log(`left: ${fs.readdirSync(os.tmpdir()).join(' ')}`);
} else {
  setInterval(() => {}, 1000);
}
