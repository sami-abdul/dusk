/** Reads what the parts left behind. A part without a result counts as failed: silence is not success. */
import fs from 'node:fs';
import path from 'node:path';

export function readResults(folder, expected = []) {
  const results = new Map(expected.map((name) => [name, null]));
  for (const entry of fs.existsSync(folder) ? fs.readdirSync(folder, { recursive: true }) : []) {
    if (path.basename(entry) !== 'result.json') continue;
    results.set(path.basename(path.dirname(entry)), JSON.parse(fs.readFileSync(path.join(folder, entry), 'utf8')));
  }
  const failed = [];
  let total = 0;
  for (const [name, result] of results) {
    total += result?.points.length ?? 1;
    if (!result) failed.push({ part: name, title: 'it left no result', saw: 'GitHub had no free Mac for it, or it broke off. The run says which.' });
    for (const point of result?.points ?? []) if (point.state === 'failed') failed.push({ part: name, ...point });
  }
  const line = `${failed.length === 0 ? `All ${total} points are ok` : `${failed.length} of ${total} points failed`}: ${[...results.keys()].join(', ')}`;
  return { results, failed, total, line };
}
