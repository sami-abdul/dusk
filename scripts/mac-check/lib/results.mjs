/** What the parts left behind, and the one line about it on the commit. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { APP } from '../../lib/product.mjs';
import { BY_ITSELF, PARTS } from './machines.mjs';

/**
 * Reads the results in a folder. Silence is not success: a part without a result, or one that was cut
 * off halfway, counts as failed. When the whole run was `stopped`, such a part has no answer yet, since
 * nobody saw it fail. Of two results of a part, the later round's counts. With `attempt`, only what that
 * attempt of the run left counts.
 */
export function readResults(folder, expected, { attempt, stopped = false } = {}) {
  const results = new Map(expected.map((name) => [name, { finished: false, points: [] }]));
  const files = fs.existsSync(folder) ? fs.readdirSync(folder, { recursive: true }) : [];
  for (const file of files.filter((name) => path.basename(name) === 'result.json').sort()) {
    try {
      const result = JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8'));
      if (attempt === undefined || result.attempt === attempt) results.set(path.basename(path.dirname(file)), result);
    } catch {
      // Cut off while it was written, so what is known without it stands.
    }
  }
  const failed = [];
  const unfinished = [];
  for (const [part, { finished, points }] of results) {
    for (const point of points) if (point.state === 'failed') failed.push({ part, ...point });
    if (finished) continue;
    unfinished.push(part);
    if (!stopped) failed.push({ part, title: points.length > 0 ? `it broke off after ${points.length} points` : 'it left no result', saw: 'Its time was up, its machine went away, or the run could not be planned. The page of the run says which.' });
  }
  const points = [...results.values()].flatMap((result) => result.points);
  const ok = points.filter((point) => point.state === 'ok').length;
  const untried = points.filter((point) => point.state === 'skipped' || point.state === 'not reached').length;
  const open = stopped && unfinished.length > 0;
  const line = open ? cutShort(ok, failed.length, `${unfinished.length} of ${results.size} parts`)
    : `${failed.length > 0 ? `${failed.length} of ${points.length + unfinished.length} points failed`
      : untried > 0 ? `${ok} points are ok, ${untried} could not be tried` : `All ${ok} points are ok`}: ${[...results.keys()].join(', ')}`;
  return { results, failed, unfinished, line, open, state: failed.length > 0 ? 'failure' : open ? 'pending' : 'success' };
}

/** The line of a run that was stopped. The rest did not fail, and has no answer yet. */
export const cutShort = (ok, failed, rest) => `Stopped before its end, with ${ok} points ok and ${failed || 'none'} failed. No answer for ${rest}`;

/** The status a run of these parts has. Only a run of every part speaks for the commit as a whole. */
export function statusName(parts) {
  const name = `${APP.toLowerCase()}/mac`;
  const are = (list) => list.length === parts.length && list.every((part) => parts.includes(part));
  return are(PARTS) ? name : `${name} (${are(BY_ITSELF) ? 'by itself' : parts.join(', ')})`;
}

const cell = (text) => text.replace(/\|/g, '\\|').replace(/[<>]/g, (c) => (c === '<' ? '&lt;' : '&gt;')).replace(/\n/g, '<br>');
export const mark = { ok: '✅', failed: '❌', skipped: '➖', 'not reached': '⬜' };

/** The page of a run: what failed, or the lines in `top`, then every point of every part. */
export function page(where, { results, failed, line }, top = failed.map(({ part, title }) => `- ❌ ${part}: ${cell(title)}`)) {
  const lines = [`# ${where}. ${line}`, '', ...top, ''];
  for (const [name, { part, points, finished }] of results) {
    lines.push(`## ${part ?? name}`, '', ...(finished ? [] : ['It did not come to its end.', '']));
    if (points.length > 0) lines.push('| | Point | What was seen | Time |', '|---|---|---|---|');
    for (const point of points) {
      lines.push(`| ${mark[point.state]} | ${cell(point.title)} | ${cell(point.saw.slice(0, 1500))} | ${point.seconds} s |`);
    }
    lines.push('');
  }
  return lines.join('\n').slice(0, 900_000);
}

/**
 * Puts the outcome on the commit, as the status named `context` or as the Mac check's own. One bad
 * moment at GitHub must not lose it, so it is tried five times.
 */
export async function publish({ repository, commit, url, context }, { results, state, line }, tries = 5) {
  try {
    execFileSync('gh', [
      'api', `repos/${repository}/statuses/${commit}`, '--silent',
      '-f', `state=${state}`, '-f', `context=${context ?? statusName([...results.keys()])}`,
      '-f', `description=${line.slice(0, 140)}`, '-f', `target_url=${url}`,
    ], { stdio: 'inherit', timeout: 30_000 });
  } catch (err) {
    if (tries <= 1) throw err;
    await new Promise((resolve) => setTimeout(resolve, 5000));
    await publish({ repository, commit, url, context }, { results, state, line }, tries - 1);
  }
}
