/** `scripts/keep-running.sh install` asks this first: whether a copy in another folder has the port this one will use. */
import { APP, ROOT } from './product.mjs';
import { copyAt, howToStop } from './running.mjs';
import { address } from './settings.mjs';

const { port } = address();
const other = await copyAt(port, ROOT);
if (other) {
  console.error(`${APP} already runs from ${other}, at port ${port}, so the copy in this folder could not start. Nothing was changed.\n` +
    `To use this one instead, first ${howToStop(other)}`);
  process.exitCode = 3;
}
