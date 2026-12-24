/** `scripts/keep-running.sh install` asks this first: whether a copy in another folder has the port this one will use. */
import { ROOT } from './product.mjs';
import { otherCopyAt } from './running.mjs';
import { address } from './settings.mjs';

const other = await otherCopyAt(address().port, ROOT);
if (other) {
  console.error(other);
  process.exitCode = 3;
}
