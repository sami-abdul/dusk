/**
 * Waits for the next lines, does them on this Mac and leaves a picture. The lines are the file `presses` of
 * the newest commit at refs/by-hand/<session>, which only people who may write to the repository can put there.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { lookAtScreen } from '../lib/screen.mjs';
import { sleep } from '../lib/terminal.mjs';
import { press } from './presses.mjs';

const { RUNNER_TEMP: temp, SESSION, ORIGIN, GITHUB_ENV } = process.env;
const NOBODY_FOR = 25 * 60_000;
const place = path.join(temp, 'by-hand');
const now = path.join(place, 'now');
const seenFile = path.join(place, 'seen');
const git = (...args) => spawnSync('git', args, { cwd: place, encoding: 'utf8', timeout: 30_000 });
const tell = (lines) => fs.appendFileSync(GITHUB_ENV, lines);

fs.mkdirSync(place, { recursive: true });
if (!fs.existsSync(path.join(place, '.git'))) git('init', '-q');
const seen = fs.existsSync(seenFile) ? fs.readFileSync(seenFile, 'utf8') : '';

let commit = '';
for (const from = Date.now(); Date.now() - from < NOBODY_FOR; await sleep(1200)) {
  const at = git('ls-remote', ORIGIN, `refs/by-hand/${SESSION}`).stdout?.split('\t')[0] ?? '';
  if (at && at !== seen && git('fetch', '-q', ORIGIN, at).status === 0) {
    commit = at;
    break;
  }
}
const { number, lines } = commit ? JSON.parse(git('show', `${commit}:presses`).stdout) : { number: 0, lines: ['end'] };
if (lines[0] === 'end') {
  console.log(commit ? 'It is over.' : 'Nobody pressed anything for 25 minutes, so this Mac goes.');
  tell('OVER=true\n');
  process.exit(0);
}
fs.writeFileSync(seenFile, commit);
fs.rmSync(now, { recursive: true, force: true });
fs.mkdirSync(now, { recursive: true });

// What was not ready when this Mac was made is told once.
const missing = path.join(temp, 'not-ready.txt');
const said = fs.existsSync(missing) ? [`NOT READY: ${fs.readFileSync(missing, 'utf8').trim()}`] : [];
fs.rmSync(missing, { force: true });
for (const line of lines) {
  const from = Date.now();
  try {
    const words = await press(line);
    said.push(`${line.split('\n')[0]}${words ? `: ${words}` : ''}`);
  } catch (err) {
    said.push(`NOT DONE: ${line.split('\n')[0]}: ${err.message}`);
    if (line !== lines.at(-1)) said.push('What came after it was not done either.');
    break;
  } finally {
    console.log(`${said.at(-1)} (${((Date.now() - from) / 1000).toFixed(1)} s)`);
  }
}
await sleep(1500);
try {
  const { words, codes } = lookAtScreen(path.join(now, 'screen.jpg'), { temp });
  fs.writeFileSync(path.join(now, 'words.txt'), words.toSorted((a, b) => a.y - b.y || a.x - b.x).map((one) => `${Math.round(one.x)},${Math.round(one.y)}\t${one.text}`).join('\n'));
  if (codes > 0) said.push('A code to scan is covered in the picture.');
} catch (err) {
  said.push(err.message);
}
fs.writeFileSync(path.join(now, 'said.txt'), said.join('\n'));
tell(`STEP=${number}\n`);
// `open` lives until a person has answered what macOS asks about a new app, and it would hold this program too.
process.exit(0);
